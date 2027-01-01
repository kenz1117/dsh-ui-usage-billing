/**
 * Billing-engine unit tests: catalog lookup, native-currency pricing
 * (domestic CNY / overseas USD), peak/off-peak and cache-bucket cost,
 * time-limited launch promos, and the display formatters.
 */

import { describe, expect, it, afterEach } from 'vitest'
import {
  applyBuiltinCatalog, applyLiveCatalogModels, applyLivePricing, applyPromo, canonModelId, catalogEntries, cnyToUsd, computeCost,
  computeCostAt, convertUnitPrice, formatMoney, formatPercent, formatTokens, formatUnitPrice,
  applyUserModelAliases,
  getRateInfo, isPeakHour, isPriced, isPromoActive, modelOf, resolveCatalogKey, tierAt, tierCountdown,
} from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { PROVIDER_ALIASES } from '../src/client/domain/provider-aliases.ts'

// 目录与别名表改为宿主注入后，测试套件自身承担宿主角色：全量注入一次，
// 与宿主 activate 的注入点同一入口（applyBuiltinCatalog）。
applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

describe('provider alias completeness', () => {
  it('maps every catalog provider display name to aliases (Custom exempt)', () => {
    // 一致性守卫：健康绿灯按 display name → 别名 → 实际 provider id 匹配。
    // 任何 catalog 厂商漏配别名都会让该厂商的模型行圆点永远落回灰色未连接。
    const displayNames = [...new Set(BUILTIN_MODEL_CATALOG.map(entry => entry.provider))]
    for (const name of displayNames) {
      if (name === 'Custom') continue
      const aliases = PROVIDER_ALIASES[name]
      expect(aliases, `catalog provider "${name}" missing PROVIDER_ALIASES entry`).toBeDefined()
      expect(aliases?.length ?? 0).toBeGreaterThan(0)
    }
  })

  it('matches the xiaomi token-plan channel id to the 小米 dot', () => {
    // 订阅通道的 provider id 是 xiaomi-token-plan-cn 等变体：经别名前缀子串匹配。
    const aliases = PROVIDER_ALIASES['小米'] ?? []
    expect(aliases.some(alias => 'xiaomitokenplancn'.includes(alias))).toBe(true)
  })
})

describe('canonModelId / resolveCatalogKey', () => {
  it.each(['constructor', '__proto__', 'toString'])('preserves uncatalogued model ID %s', key => {
    expect(resolveCatalogKey(key)).toBe(key)
    expect(isPriced(key)).toBe(false)
  })

  it('canonicalizes case, separators, and parenthetical annotations', () => {
    expect(canonModelId('DeepSeek V4 PRO')).toBe('deepseekv4pro')
    expect(canonModelId('glm-5.2')).toBe('glm52')
    expect(canonModelId('gpt5.6 luna(go)')).toBe('gpt56luna')
    expect(canonModelId('deepseek.v4.flash')).toBe('deepseekv4flash')
  })

  it('resolves a normalized-but-not-exactly-aliased id to the catalog key', () => {
    // 'DeepSeek V4 PRO' 归一化后命中 'deepseek-v4-pro' → 'pro'（此前未收录）。
    expect(resolveCatalogKey('DeepSeek V4 PRO')).toBe('pro')
    // 已在内置目录的键原样返回。
    expect(resolveCatalogKey('glm')).toBe('glm')
    // 已知别名仍走原逻辑。
    expect(resolveCatalogKey('k3')).toBe('kimi-k3')
    // 完全未知 id 原样返回（回退 other，不计费）。
    expect(resolveCatalogKey('no-such-model')).toBe('no-such-model')
  })
})

describe('issue #125：中转站路由前缀 / 变体后缀的模型 id 归一', () => {
  it('strips a relay route prefix so a known model is priced again', () => {
    // 报告者形态：自定义模型 id `cn:deepseek v4.1`（中转站按线路加前缀）。
    // 此前整个 id 落「未收录」→ 费用恒为 0（token 照常统计）。
    expect(resolveCatalogKey('cn:deepseek v4.1')).toBe('flash')
    expect(isPriced('cn:deepseek v4.1')).toBe(true)
    // 全角冒号等价（手输 id 常见）。
    expect(resolveCatalogKey('cn：deepseek v4.1')).toBe('flash')
    // 前缀形态的已知模型同样归位（不只 DeepSeek 一家）。
    expect(resolveCatalogKey('cn:deepseek-v4.1-flash')).toBe('flash')
    expect(resolveCatalogKey('us:gpt-5.6-sol')).toBe('gpt-5.6-sol')
  })

  it('strips a variant suffix so the base model is priced', () => {
    // 网关变体后缀（:free / :1017 一类）：去掉后按同模型计价。
    expect(resolveCatalogKey('deepseek-v4.1-flash:fast')).toBe('flash')
    expect(resolveCatalogKey('cn:deepseek-v4.1-flash:fast')).toBe('flash')
  })

  it('maps the bare V4.1 generation name onto the V4.1 Flash catalog key', () => {
    // DeepSeek 的 V4.1 代即 V4.1 Flash（官方价目页规范名 deepseek-flash）。
    expect(resolveCatalogKey('deepseek-v4.1')).toBe('flash')
    expect(resolveCatalogKey('deepseek v4.1')).toBe('flash')
    expect(modelOf('deepseek v4.1')).toMatchObject({ key: 'flash', name: 'DeepSeek V4.1 Flash' })
    expect(modelOf('deepseek v4.1').price).toMatchObject({ currency: 'CNY', input: 2, cacheHit: 0.04, output: 8 })
  })

  it('never guesses: an unknown id stays unknown (no pricing by another model)', () => {
    // 剥段只是找同一模型的另一种写法：剥完仍不命中就保持原样（回退 other）。
    expect(resolveCatalogKey('cn:totally-unknown-xyz')).toBe('cn:totally-unknown-xyz')
    expect(isPriced('cn:totally-unknown-xyz')).toBe(false)
    expect(modelOf('cn:totally-unknown-xyz').key).toBe('other')
  })
})

describe('modelOf', () => {
  it('resolves a known stats key to its catalog entry', () => {
    expect(modelOf('flash').name).toBe('DeepSeek V4.1 Flash')
    expect(modelOf('gemini-pro').provider).toBe('Google')
  })

  it('falls back to the generic other entry for an unknown key', () => {
    expect(modelOf('totally-unknown-model').key).toBe('other')
  })

  it('normalises MiniMax model ids so MiniMax-M3 resolves to the catalog entry', () => {
    // 真实日志 id `MiniMax-M3`（大小写各异）应归一化到目录键 `minimax`，而非标未收录。
    expect(resolveCatalogKey('MiniMax-M3')).toBe('minimax')
    expect(resolveCatalogKey('minimax-m3')).toBe('minimax')
    expect(resolveCatalogKey('MINIMAX-M2')).toBe('minimax')
    expect(modelOf('MiniMax-M3')).toMatchObject({ key: 'minimax', name: 'MiniMax-M3', provider: 'MiniMax' })
    expect(modelOf('MiniMax-M3').uncatalogued).toBeUndefined()
  })

  it('prices MiniMax-M3.1-Flash at its own launch rate, preview stays at its event-time rate (issue #97)', () => {
    // 正式版独立刊例价（元/百万 token）：输入 1.00 / 缓存读取 0.10 / 输出 4.00——
    // 不再沿用 #86 时代「随 M3 计费」的 2.1/0.42/8.4。
    expect(resolveCatalogKey('MiniMax-M3.1-Flash')).toBe('minimax-m3.1-flash')
    expect(resolveCatalogKey('minimax-m3-1-flash')).toBe('minimax-m3.1-flash')
    expect(modelOf('MiniMax-M3.1-Flash').price).toMatchObject({ currency: 'CNY', input: 1, cacheHit: 0.1, output: 4 })
    // 计费红线：Preview 存续期内的调用按当时生效的 M3 规则计费，不追溯改写；
    // 转发后残留旧 id 调用的高估偏差被有意接受（新调用日志 id 已是正式版）。
    expect(modelOf('MiniMax-M3.1-Flash-Preview').price).toMatchObject({ currency: 'CNY', input: 2.1, cacheHit: 0.42, output: 8.4 })
  })
})

describe('estimated-price marker', () => {
  it('flags catalog entries whose price is an estimate rather than official', () => {
    // 讯飞/商汤未公布官方按量单价（公测/套餐制），表内为估算价：应带 estimated 标记。
    expect(modelOf('spark').estimated).toBe(true)
    expect(modelOf('sensenova').estimated).toBe(true)
  })

  it('leaves officially priced models unflagged', () => {
    expect(modelOf('flash').estimated).toBeUndefined()
    expect(modelOf('glm').estimated).toBeUndefined()
    // 小米 MiMo 2026-08 官方公布按量价：不再标估算。
    expect(modelOf('mimo-v2.5').estimated).toBeUndefined()
    expect(modelOf('mimo-v2.5-pro').estimated).toBeUndefined()
  })
})

describe('computeCost', () => {
  const MILLION = 1_000_000

  it('prices domestic CNY models in yuan without any exchange-rate step', () => {
    // DeepSeek 本身是人民币计价：¥2/1M 输入、¥0.04/1M 缓存命中（2026-09-10 调价后）。
    const cost = computeCost(modelOf('flash'), {
      input: MILLION, cacheHit: 500_000, cacheMiss: 500_000, output: 0,
    }, 1) // peakShare=1：只看高峰档。
    const expected = (500_000 * 2 + 500_000 * 0.04) / MILLION
    expect(cost).toBeCloseTo(expected, 10)
  })

  it('applies the exchange rate only to overseas USD models', () => {
    // Gemini 是美元计价：标准档 ¥→$ 后按汇率 6.79 换算成人民币。
    const cost = computeCost(modelOf('gemini-pro'), {
      input: MILLION, cacheHit: MILLION, cacheMiss: 0, output: 0,
    }, 1)
    const expected = (1_000_000 * 0.2) / MILLION * 6.79
    expect(cost).toBeCloseTo(expected, 10)
  })

  it('mixes peak and off-peak bands by the peak share for two-band models', () => {
    const buckets = { input: MILLION, cacheHit: MILLION, cacheMiss: 0, output: MILLION }
    const peakOnly = computeCost(modelOf('flash'), buckets, 1)
    const offOnly = computeCost(modelOf('flash'), buckets, 0)
    const half = computeCost(modelOf('flash'), buckets, 0.5)
    expect(peakOnly).toBeCloseTo((1_000_000 * 0.04 + 1_000_000 * 8) / MILLION, 10)
    expect(offOnly).toBeLessThan(peakOnly) // 低谷档更便宜（官方减半）。
    expect(half).toBeCloseTo((peakOnly + offOnly) / 2, 10)
  })

  it('prices flat models identically in both bands', () => {
    const buckets = { input: MILLION, cacheHit: 0, cacheMiss: MILLION, output: MILLION }
    expect(computeCost(modelOf('glm'), buckets, 1)).toBeCloseTo(computeCost(modelOf('glm'), buckets, 0), 10)
  })

  it('crosses cache-hit pricing with peak/off-peak bands', () => {
    // 缓存 × 时段多维交叉：高峰档内用高峰缓存价，低谷档内用低谷缓存价，
    // 再按时段占比混合（DeepSeek V4 高峰 09:00-12:00 / 14:00-18:00，北京时间）。
    const buckets = { input: 2 * MILLION, cacheHit: MILLION, cacheMiss: MILLION, output: MILLION }
    const peakOnly = computeCost(modelOf('flash'), buckets, 1)
    const offOnly = computeCost(modelOf('flash'), buckets, 0)
    // 高峰：缓存命中 ¥0.04、未命中 ¥2、输出 ¥8（每 1M，2026-09-10 调价后）。
    const expectedPeak = (MILLION * 0.04 + MILLION * 2 + MILLION * 8) / MILLION
    expect(peakOnly).toBeCloseTo(expectedPeak, 10)
    // 低谷：缓存命中 ¥0.02、未命中 ¥1、输出 ¥4（每 1M）。
    const expectedOff = (MILLION * 0.02 + MILLION * 1 + MILLION * 4) / MILLION
    expect(offOnly).toBeCloseTo(expectedOff, 10)
    // 各半混合：两个档位各贡献一半。
    expect(computeCost(modelOf('flash'), buckets, 0.5)).toBeCloseTo((expectedPeak + expectedOff) / 2, 10)
  })

  it('resolves catalog rows for plan-channel models with a metered estimate', () => {
    // 订阅判定在服务端按通道（provider）进行，前端不做「模型 = 订阅」假设：
    // kimi-k3 / mimo-v2.5 走按量通道时按目录价估算，走订阅通道时由服务端记 0。
    expect(modelOf('kimi-k3').name).toBe('Kimi K3')
    expect(modelOf('mimo-v2.5').name).toBe('MiMo V2.5')
    expect(computeCost(modelOf('kimi-k3'), { input: MILLION, cacheHit: 0, cacheMiss: MILLION, output: MILLION })).toBeGreaterThan(0)
    expect(computeCost(modelOf('mimo-v2.5'), { input: MILLION, cacheHit: 0, cacheMiss: MILLION, output: MILLION })).toBeGreaterThan(0)
  })
})

describe('live pricing overrides', () => {
  const MILLION = 1_000_000

  afterEach(() => {
    // 清掉实时覆盖（模块级状态），避免影响后续用例；缺省字段即回退内置值。
    applyLivePricing({ source: 'builtin' })
  })

  it('uses the live exchange rate for USD models when provided', () => {
    applyLivePricing({ source: 'live', rate: 7.5 })
    const cost = computeCost(modelOf('gemini-pro'), { input: MILLION, cacheHit: MILLION, cacheMiss: 0, output: 0 }, 1)
    // 标准档缓存命中 $0.2/1M，按 live 汇率 7.5 换算。
    expect(cost).toBeCloseTo((1_000_000 * 0.2) / MILLION * 7.5, 10)
  })

  it('overrides a matched model price with the live USD table', () => {
    // 平档模型（无峰谷分档）才整表替换：路由器单价本身无时段区分，语义一致。
    applyLivePricing({ source: 'live', prices: { kimi: { input: 2, cacheHit: 0.2, output: 8 } } })
    const row = modelOf('kimi')
    expect(row.price.currency).toBe('USD')
    const cost = computeCost(row, { input: MILLION, cacheHit: 0, cacheMiss: MILLION, output: MILLION }, 1)
    // 美元单价 × 内置汇率 6.79（未给 rate 时）。
    expect(cost).toBeCloseTo((1_000_000 * 2 + 1_000_000 * 8) / MILLION * 6.79, 10)
  })

  it('keeps the official peak/off-peak bands when a live price matches a tiered model', () => {
    // 分档条目（flash 峰 = 谷 × 2）不套实时平档：整表替换会把官方峰谷口径抹平，
    // 高峰时段的事件会被少算一半。实时价只对平档条目生效。
    applyLivePricing({ source: 'live', prices: { flash: { input: 2, cacheHit: 0.2, output: 8 } } })
    const row = modelOf('flash')
    expect(row.price.currency).toBe('CNY')
    expect(row.price.offPeak).toBeDefined()
  })

  it('keeps the built-in catalog when no live data applies', () => {
    applyLivePricing({ source: 'builtin' })
    expect(modelOf('flash').price.currency).toBe('CNY')
    expect(modelOf('flash').name).toBe('DeepSeek V4.1 Flash')
    expect(modelOf('gemini-pro').price.currency).toBe('USD')
  })

  it('reports the built-in rate and source when no live rate is applied', () => {
    applyLivePricing({ source: 'builtin' })
    expect(getRateInfo()).toEqual({ rate: 6.79, live: false })
  })

  it('reports the live rate and source once applied', () => {
    applyLivePricing({ source: 'live', rate: 7.5 })
    expect(getRateInfo()).toEqual({ rate: 7.5, live: true })
  })
})

describe('display formatters', () => {
  it('labels a zero unit price as free', () => {
    // 0 价由调用方用 t('free') 兜住（UsageBilling.tsx），此处只做纯格式化。
    expect(formatUnitPrice(0)).toBe('¥0.00')
  })

  it('formats prices in their native currency', () => {
    expect(formatUnitPrice(3, 'CNY')).toBe('¥3.00')
    expect(formatUnitPrice(2, 'USD')).toBe('$2.00')
    expect(formatUnitPrice(12, 'USD')).toBe('$12.0')
  })

  it('formats money with adaptive precision', () => {
    expect(formatMoney(0.3395)).toBe('¥0.34')
    expect(formatMoney(6.79)).toBe('¥6.79')
    expect(formatMoney(1018.5)).toBe('¥1019') // ≥1000 → 整数元
  })

  it('formats token counts and percentages', () => {
    expect(formatTokens(255_884_353)).toBe('255.9M')
    expect(formatTokens(414_102)).toBe('414K')
    expect(formatPercent(99.9)).toBe('99.9%')
  })
})

describe('peak/off-peak tier (P0-1)', () => {
  it('flags the official Beijing peak windows (09-12 / 14-18)', () => {
    expect(isPeakHour(9)).toBe(true)
    expect(isPeakHour(10)).toBe(true)
    expect(isPeakHour(11)).toBe(true)
    expect(isPeakHour(12)).toBe(false)
    expect(isPeakHour(13)).toBe(false)
    expect(isPeakHour(14)).toBe(true)
    expect(isPeakHour(17)).toBe(true)
    expect(isPeakHour(18)).toBe(false)
  })

  it('derives the tier from a wall-clock epoch in Beijing time', () => {
    // 北京时间 = UTC+8：北京时间 10 点 = UTC 02 点。
    const at = (beijingHour: number): number => Date.UTC(2026, 7, 21, (beijingHour + 24 - 8) % 24)
    expect(tierAt(at(10))).toBe('peak')
    expect(tierAt(at(13))).toBe('offPeak')
    expect(tierAt(at(15))).toBe('peak')
    expect(tierAt(at(20))).toBe('offPeak')
    expect(tierAt(null)).toBe('peak') // 未知时刻保守按高峰
  })

  it('charges the off-peak tier all day on Beijing weekends (Sat/Sun)', () => {
    // 2026-08-22 = 周六、2026-08-23 = 周日；周末即使落工作日的峰时窗口也按低谷。
    expect(tierAt(Date.UTC(2026, 7, 22, 4, 0))).toBe('offPeak') // 周六北京 12:00
    expect(tierAt(Date.UTC(2026, 7, 23, 7, 0))).toBe('offPeak') // 周日北京 15:00
    expect(tierAt(Date.UTC(2026, 7, 24, 2, 0))).toBe('peak')    // 周一北京 10:00（工作日峰时）
  })

  it('counts down to the next weekday peak on weekends', () => {
    // 周六北京 12:00：全天低谷，下一档是周一 09:00 峰时（45 小时后）。
    const sat = tierCountdown(Date.UTC(2026, 7, 22, 4, 0))
    expect(sat.tier).toBe('offPeak')
    expect(sat.nextSwitchInMs).toBe(45 * 3_600_000)
    // 工作日照常：周一北京 10:00 → 2 小时后进入 12:00 平价边界。
    const mon = tierCountdown(Date.UTC(2026, 7, 24, 2, 0))
    expect(mon.tier).toBe('peak')
    expect(mon.nextSwitchInMs).toBe(2 * 3_600_000)
  })
})

describe('computeCostAt (P0-1)', () => {
  const MILLION = 1_000_000
  const buckets = { input: 2 * MILLION, cacheHit: MILLION, cacheMiss: MILLION, output: MILLION }
  // 2026-09-10 12:00（北京）flash 系调价分界：分界前旧价（谷 1.5/0.05/4.5，
  // 峰 = 谷 × 2 = 3/0.1/9），分界后新价（谷 1/0.02/4，峰 2/0.04/8）。
  const preAt = (beijingHour: number): number => Date.UTC(2026, 8, 9, (beijingHour + 24 - 8) % 24) // 9-09 周三
  const postAt = (beijingHour: number): number => Date.UTC(2026, 8, 11, (beijingHour + 24 - 8) % 24) // 9-11 周五

  it('prices the pre-reprice peak band with the old official rate', () => {
    // 调价前高峰：缓存命中 ¥0.1、未命中 ¥3、输出 ¥9（每 1M）。
    expect(computeCostAt(modelOf('flash'), buckets, preAt(10)))
      .toBeCloseTo((MILLION * 0.1 + MILLION * 3 + MILLION * 9) / MILLION, 10)
  })

  it('prices the post-reprice peak band with the new official rate', () => {
    // 调价后高峰：缓存命中 ¥0.04、未命中 ¥2、输出 ¥8（每 1M）。
    expect(computeCostAt(modelOf('flash'), buckets, postAt(10)))
      .toBeCloseTo((MILLION * 0.04 + MILLION * 2 + MILLION * 8) / MILLION, 10)
  })

  it('prices the post-reprice off-peak band with the new official rate', () => {
    // 调价后低谷：缓存命中 ¥0.02、未命中 ¥1、输出 ¥4（每 1M）。
    expect(computeCostAt(modelOf('flash'), buckets, postAt(13)))
      .toBeCloseTo((MILLION * 0.02 + MILLION * 1 + MILLION * 4) / MILLION, 10)
  })

  it('switches rates within the reprice day at the 12:00 boundary', () => {
    // 分界当天（9-10 周四）：10:00 仍是旧峰价，14:00 已是新峰价——同一天跨分界。
    const tenAm = Date.UTC(2026, 8, 10, 2) // 北京 10:00（分界前）
    const twoPm = Date.UTC(2026, 8, 10, 6) // 北京 14:00（分界后）
    expect(computeCostAt(modelOf('flash'), buckets, tenAm))
      .toBeCloseTo((MILLION * 0.1 + MILLION * 3 + MILLION * 9) / MILLION, 10)
    expect(computeCostAt(modelOf('flash'), buckets, twoPm))
      .toBeCloseTo((MILLION * 0.04 + MILLION * 2 + MILLION * 8) / MILLION, 10)
  })

  it('reprices flash-vision-exp identically to flash', () => {
    expect(computeCostAt(modelOf('flash-vision-exp'), buckets, postAt(13)))
      .toBe(computeCostAt(modelOf('flash'), buckets, postAt(13)))
  })

  it('mixes latency-tier models (Gemini Standard/Flex) by share, not by Beijing windows', () => {
    // 延迟档语义与时刻无关：北京高峰与低谷时刻的费用必须一致，且等于 50/50 混合
    // （此前错误套用 DeepSeek 的北京峰谷窗口，高峰时段 Gemini 被计成 2 倍价）。
    const entry = modelOf('gemini-pro')
    expect(entry.tierSemantics).toBe('latency')
    const atPeak = computeCostAt(entry, buckets, postAt(10))
    const atOff = computeCostAt(entry, buckets, postAt(13))
    expect(atPeak).toBeCloseTo(atOff, 10)
    expect(atPeak).toBeCloseTo(computeCost(entry, buckets, 0.5, postAt(10)), 10)
  })

  it('prices V4 Pro at its own peak list rate', () => {
    // 官方公告（价目页注释 (2)）取消 09-14 路由计划，pro 长期按 V4 Pro 刊例：
    // 高峰缓存命中 ¥0.3、未命中 ¥9、输出 ¥27（每 1M）。
    expect(computeCostAt(modelOf('pro'), buckets, preAt(10)))
      .toBeCloseTo((MILLION * 0.3 + MILLION * 9 + MILLION * 27) / MILLION, 10)
  })

  it('prices V4 Pro at its own off-peak list rate', () => {
    // 空闲档 0.15/4.5/13.5（每 1M）；峰谷分时对 pro 照常生效。
    expect(computeCostAt(modelOf('pro'), buckets, postAt(13)))
      .toBeCloseTo((MILLION * 0.15 + MILLION * 4.5 + MILLION * 13.5) / MILLION, 10)
  })

  it('keeps V4 Pro at its own rates after the cancelled 09-14 routing date', () => {
    // 「09-14 之后继续提供 V4 Pro，计费方式保持不变」——此后 pro 仍按 V4 Pro
    // 刊例计费，不再与 flash 同价（v14 及更早把这段按 Flash 价折算，低估）。
    const afterAt = (beijingHour: number): number => Date.UTC(2026, 8, 15, (beijingHour + 24 - 8) % 24) // 9-15 周二
    expect(computeCostAt(modelOf('pro'), buckets, afterAt(10)))
      .toBeCloseTo((MILLION * 0.3 + MILLION * 9 + MILLION * 27) / MILLION, 10)
    expect(computeCostAt(modelOf('pro'), buckets, afterAt(13)))
      .toBeCloseTo((MILLION * 0.15 + MILLION * 4.5 + MILLION * 13.5) / MILLION, 10)
    expect(computeCostAt(modelOf('pro'), buckets, afterAt(13)))
      .toBeGreaterThan(computeCostAt(modelOf('flash'), buckets, afterAt(13)))
  })

  it('resolves the official deepseek-flash id to the flash catalog key', () => {
    // 官方价目页 09-10 更新的新规范名（模型版本 V4.1-Flash，vision 并入主线）。
    expect(modelOf('deepseek-flash').key).toBe('flash')
  })

  it('hides retired models from the catalog table but keeps them priced', () => {
    // 官方已下线的 Vision (Exp) 不进费率表面板（用户可见面只留现行型号）；
    // 目录条目与历史回算保留——存量用量仍按原键计价。
    expect(catalogEntries().some(entry => entry.key === 'flash-vision-exp')).toBe(false)
    expect(modelOf('flash-vision-exp').key).toBe('flash-vision-exp')
  })

  it('shows V4 Pro at its list rates at any date (display = billing)', () => {
    // 路由计划取消后显示层不再按时刻覆盖：任何时刻都是 V4 Pro 峰谷刊例
    // （峰 9/0.3/27、谷 4.5/0.15/13.5），与计价同口径。
    for (const atMs of [Date.UTC(2026, 8, 12, 4), Date.UTC(2026, 8, 15, 4)]) {
      const pro = catalogEntries(atMs).find(entry => entry.key === 'pro')
      expect(pro?.price).toMatchObject({ input: 9, cacheHit: 0.3, output: 27 })
      expect(pro?.price.offPeak).toMatchObject({ input: 4.5, cacheHit: 0.15, output: 13.5 })
    }
  })

  it('resolves the upcoming V4.1 Flash id to the flash catalog key', () => {
    expect(modelOf('deepseek-v4.1-flash').key).toBe('flash')
  })

  it('recognizes Kimi K2.8 Preview id variants as one catalog entry', () => {
    // 会员侧预览模型，日志里的 id 形态因通道而异；2026-09 起 TokenHub 已上架
    // 按量条目（6.5 / 1.7 / 27），费率表按官方价展示，不再标 estimated。
    for (const id of ['kimi-k2.8-preview', 'kimi-k2.8', 'kimi-k2-8-preview', 'k2.8-preview', 'k2.8']) {
      expect(resolveCatalogKey(id)).toBe('kimi-k2.8-preview')
    }
    const entry = modelOf('k2.8')
    expect(entry.name).toBe('Kimi K2.8 Preview')
    expect(entry.estimated).toBeUndefined()
    expect(entry.price).toMatchObject({ input: 6.5, cacheHit: 1.7, output: 27 })
  })

  it('recognizes GPT-6 Astra and prices it at the official USD standard rates', () => {
    // 官方 2026-09-03 发布，id `gpt-6-astra`；目录记标准档（输入 ≤272K）的刊例价。
    for (const id of ['gpt-6-astra', 'gpt-6']) {
      expect(resolveCatalogKey(id)).toBe('gpt-6-astra')
    }
    const entry = modelOf('gpt-6-astra')
    expect(entry.name).toBe('GPT-6 Astra')
    expect(entry.estimated).toBeUndefined()
    expect(entry.price).toMatchObject({ currency: 'USD', input: 10, cacheHit: 1, output: 50 })
  })

  it('folds GPT-5.6 Sol per-tier promo factors and restores list price after expiry', () => {
    // 官方促销：缓存 $0.4 / 输入 $4 / 输出 $20——缓存与输入 0.8、输出 2/3。
    // 三档折扣不同比，这正是单一 factor 盖不住、需要 factors 逐档覆盖的场景。
    const during = catalogEntries(Date.UTC(2026, 9, 1)).find(item => item.key === 'gpt-5.6-sol')
    expect(during?.price.input).toBeCloseTo(4)
    expect(during?.price.cacheHit).toBeCloseTo(0.4)
    expect(during?.price.output).toBeCloseTo(20)
    // 到期（北京 2026-11-22 00:00）后恢复刊例价 $5 / $0.5 / $30。
    const after = catalogEntries(Date.UTC(2026, 11, 1)).find(item => item.key === 'gpt-5.6-sol')
    expect(after?.price).toMatchObject({ input: 5, cacheHit: 0.5, output: 30 })
  })

  it('resolves the expired V4.1 Flash beta id to the flash catalog key', () => {
    // 内测端点（09-10 过期）的存量用量按 flash 时间线正确归并计费（issue #40 反馈）。
    expect(modelOf('deepseek-v4.1-flash-expires-on-0910').key).toBe('flash')
  })

  it('prices the relay-visible Grok / GPT / Claude ids that were previously uncatalogued', () => {
    // 中转站（如 4Router）把上游模型按裸 id 暴露在会话日志里。这些 id 此前既不在
    // 目录也无别名 → isPriced 为假、费用记 0，输入框费用条因 sessionCost 为 0 不显示金额。
    // 两条别名：Grok 4.6 的目录键是既有 `grok`；Anthropic 日期快照 id 归一为无日期键。
    expect(resolveCatalogKey('grok-4.6')).toBe('grok')
    expect(resolveCatalogKey('grok-4-6')).toBe('grok')
    expect(resolveCatalogKey('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5')
    // 新增目录条目：官方刊例价标准档（与 GPT-6 Astra 同口径，长上下文加价不单列）。
    const expected: Array<[string, string, { input: number; cacheHit: number; output: number }]> = [
      ['gpt-5.5', 'GPT-5.5', { input: 5, cacheHit: 0.5, output: 30 }],
      ['gpt-6.1-sol', 'GPT-6.1 Sol', { input: 2, cacheHit: 0.1, output: 10 }],
      ['grok-4.5', 'Grok 4.5', { input: 2, cacheHit: 0.3, output: 6 }],
      ['claude-opus-4-7', 'Claude Opus 4.7', { input: 5, cacheHit: 0.5, output: 25 }],
      ['claude-opus-4-8', 'Claude Opus 4.8', { input: 5, cacheHit: 0.5, output: 25 }],
      ['claude-fable-5', 'Claude Fable 5', { input: 10, cacheHit: 1, output: 50 }],
    ]
    for (const [id, name, price] of expected) {
      expect(resolveCatalogKey(id)).toBe(id)
      const entry = modelOf(id)
      expect(entry.name).toBe(name)
      expect(entry.estimated).toBeUndefined()
      expect(entry.price).toMatchObject({ currency: 'USD', ...price })
    }
  })

  it('prices the OpenAI image model ids exposed by the relay imaging channel', () => {
    // 绘图模型（gpt-image 系列）经中转站的绘图通道暴露，models.dev 无同 id 的一手收录，
    // 故按经营业者给出的实付人民币单价收录。两个型号同价：输入 ¥14 / 缓存读 ¥5.6 / 输出 ¥84。
    const expected: Array<[string, string]> = [
      ['gpt-image-2', 'GPT Image 2'],
      ['gpt-image-2.5-sunburst', 'GPT Image 2.5 Sunburst'],
    ]
    for (const [id, name] of expected) {
      expect(resolveCatalogKey(id)).toBe(id)
      const entry = modelOf(id)
      expect(entry.name).toBe(name)
      expect(entry.estimated).toBeUndefined()
      expect(entry.price).toMatchObject({ currency: 'CNY', input: 14, cacheHit: 5.6, output: 84 })
    }
    // 点/横杠变体归一。
    expect(resolveCatalogKey('gpt-image-2-5-sunburst')).toBe('gpt-image-2.5-sunburst')
  })

  it('keeps user prices authoritative across the reprice boundary', () => {
    // 用户价 = 实付价：分界前也不套内置旧价口径。
    const priced = { ...modelOf('flash'), userPriced: true as const, price: { currency: 'CNY' as const, input: 9, cacheHit: 0.3, output: 27 } }
    expect(computeCostAt(priced, buckets, preAt(10)))
      .toBeCloseTo((MILLION * 0.3 + MILLION * 9 + MILLION * 27) / MILLION, 10)
  })

  it('falls back to the peak-share mix when the time is missing', () => {
    expect(computeCostAt(modelOf('flash'), buckets, null)).toBeCloseTo(computeCost(modelOf('flash'), buckets, 0.5), 10)
  })

  it('prices flat models identically at any time', () => {
    expect(computeCostAt(modelOf('glm'), buckets, preAt(10))).toBeCloseTo(computeCostAt(modelOf('glm'), buckets, postAt(13)), 10)
  })
})

describe('legacy base prices (pre peak-era)', () => {
  const MILLION = 1_000_000
  // buckets：2M 输入（1M 命中 + 1M 未命中）+ 1M 输出，与峰谷组同构便于对照。
  const buckets = { input: 2 * MILLION, cacheHit: MILLION, cacheMiss: MILLION, output: MILLION }
  // 分界 = UTC 2026-08-16T16:00Z（北京 2026-08-17 周一 00:00）。
  const before = Date.UTC(2026, 7, 15, 10) // 北京 8-15 周六 18:00（峰谷时代前）
  const boundary = Date.parse('2026-08-16T16:00:00Z') // 分界整点：北京 00:00 谷档

  it('charges the official pre-peak base price for flash', () => {
    // 基础价：缓存命中 ¥0.02、未命中 ¥1、输出 ¥2（每 1M）。
    expect(computeCostAt(modelOf('flash'), buckets, before))
      .toBeCloseTo((MILLION * 0.02 + MILLION * 1 + MILLION * 2) / MILLION, 10)
  })

  it('charges the official pre-peak base price for pro', () => {
    // 基础价：缓存命中 ¥0.025、未命中 ¥3、输出 ¥6（每 1M）。
    expect(computeCostAt(modelOf('pro'), buckets, before))
      .toBeCloseTo((MILLION * 0.025 + MILLION * 3 + MILLION * 6) / MILLION, 10)
  })

  it('prices flash-vision-exp at the flash legacy base', () => {
    expect(computeCostAt(modelOf('flash-vision-exp'), buckets, before))
      .toBe(computeCostAt(modelOf('flash'), buckets, before))
  })

  it('switches to peak/off-peak bands at the boundary instant', () => {
    // 分界整点（北京周一 00:00）起按谷档：¥0.05 + ¥1.5 + ¥4.5 = ¥6.05，不再是基础价 ¥3.02。
    expect(computeCostAt(modelOf('flash'), buckets, boundary))
      .toBeCloseTo((MILLION * 0.05 + MILLION * 1.5 + MILLION * 4.5) / MILLION, 10)
  })

  it('keeps user prices authoritative over the legacy band', () => {
    // 用户价 = 实付价：即使事件在峰谷时代之前，也不套内置 legacy 口径。
    const priced = { ...modelOf('flash'), userPriced: true as const, price: { currency: 'CNY' as const, input: 9, cacheHit: 0.3, output: 27 } }
    expect(computeCostAt(priced, buckets, before))
      .toBeCloseTo((MILLION * 0.3 + MILLION * 9 + MILLION * 27) / MILLION, 10)
  })

  it('leaves non-DeepSeek models untouched by the legacy band', () => {
    expect(computeCostAt(modelOf('glm'), buckets, before))
      .toBe(computeCostAt(modelOf('glm'), buckets, boundary))
  })

  it('charges weekend peak hours in the v1 window (before the weekend off-peak boundary)', () => {
    // v1 规则（北京 8-17 00:00 ~ 8-23 00:00）：周末不豁免，周六 10:00 计峰。
    const satV1 = Date.UTC(2026, 7, 22, 2) // 北京 8-22（周六）10:00
    expect(computeCostAt(modelOf('flash'), buckets, satV1))
      .toBeCloseTo((MILLION * 0.1 + MILLION * 3 + MILLION * 9) / MILLION, 10)
  })

  it('charges weekend off-peak all day from the 08-23 boundary onward', () => {
    // 分界整点（北京 8-23 00:00 周日）起周末全天低谷；再下一个周六同样。
    const sunNew = Date.parse('2026-08-22T16:00:00Z') // 北京 8-23（周日）00:00 整
    const satAfter = Date.UTC(2026, 7, 29, 2) // 北京 8-29（周六）10:00
    const offPeakCost = (MILLION * 0.05 + MILLION * 1.5 + MILLION * 4.5) / MILLION
    expect(computeCostAt(modelOf('flash'), buckets, sunNew)).toBeCloseTo(offPeakCost, 10)
    expect(computeCostAt(modelOf('flash'), buckets, satAfter)).toBeCloseTo(offPeakCost, 10)
  })

  it('keeps weekday peaks unaffected by the weekend-boundary change', () => {
    // 周一 10:00 在分界前后都是峰时（周末规则变更不波及工作日）。
    const monBefore = Date.UTC(2026, 7, 17, 2) // 北京 8-17（周一）10:00
    const monAfter = Date.UTC(2026, 7, 24, 2) // 北京 8-24（周一）10:00
    const peakCost = (MILLION * 0.1 + MILLION * 3 + MILLION * 9) / MILLION
    expect(computeCostAt(modelOf('flash'), buckets, monBefore)).toBeCloseTo(peakCost, 10)
    expect(computeCostAt(modelOf('flash'), buckets, monAfter)).toBeCloseTo(peakCost, 10)
  })
})

describe('currency display (P2-3)', () => {
  it('converts CNY to USD by the built-in rate', () => {
    expect(cnyToUsd(6.79)).toBeCloseTo(1, 10)
    expect(cnyToUsd(0)).toBe(0)
  })

  it('formats money in the requested currency', () => {
    // formatMoney 只负责符号与精度；汇率换算是调用方 cnyToUsd 的事。
    expect(formatMoney(6.79, 'usd')).toBe('$6.79')
    expect(formatMoney(cnyToUsd(6.79), 'usd')).toBe('$1.00')
    expect(formatMoney(10, 'usd')).toBe('$10.0')
    expect(formatMoney(0, 'usd')).toBe('$0')
    expect(formatMoney(Number.NaN, 'usd')).toBe('$0')
    expect(formatMoney(6.79)).toBe('¥6.79') // 默认仍是人民币
  })
})

describe('convertUnitPrice (rate table follows display currency)', () => {
  const RATE = 6.79

  it('keeps the value when native and target currencies match', () => {
    expect(convertUnitPrice(2, 'CNY', 'cny', RATE)).toBe(2)
    expect(convertUnitPrice(0.5, 'USD', 'usd', RATE)).toBe(0.5)
  })

  it('converts CNY to USD by dividing the rate', () => {
    expect(convertUnitPrice(6.79, 'CNY', 'usd', RATE)).toBeCloseTo(1, 10)
  })

  it('converts USD to CNY by multiplying the rate', () => {
    expect(convertUnitPrice(1, 'USD', 'cny', RATE)).toBeCloseTo(6.79, 10)
  })

  it('falls back to the native value when the rate is missing or invalid', () => {
    expect(convertUnitPrice(6.79, 'CNY', 'usd', 0)).toBe(6.79)
    expect(convertUnitPrice(6.79, 'CNY', 'usd', Number.NaN)).toBe(6.79)
  })
})

describe('catalogEntries (model health parity)', () => {
  it('merges probed config models, pricing the known ones and flagging unknown ones', () => {
    // 重置状态后再注入探活模型，避免污染其他用例（applyLivePricing 覆盖为 undefined）。
    applyLivePricing({ source: 'builtin' })
    applyLiveCatalogModels([
      // 内置目录已有（flash）→ 去重不重复。
      { id: 'deepseek-v4-flash', name: 'V4 Flash', provider: 'DeepSeek' },
      // models.dev 补充已有 → 用补充价，不重复。
      { id: 'kimi-k3', name: 'Kimi K3', provider: '月之暗面' },
      // 两者皆无 → 保留并标记未收录。
      { id: 'acme-model-x', name: 'Acme X', provider: 'Acme' },
    ])
    const entries = catalogEntries()
    const keys = entries.map(entry => entry.key)
    // 内置目录 + 补充外，追加探活未收录模型。
    expect(keys).toContain('acme-model-x')
    // 探活的 flash / kimi-k3 去重：不产生重复行。
    expect(keys.filter(k => k === 'flash')).toHaveLength(1)
    expect(keys.filter(k => k === 'kimi-k3')).toHaveLength(1)
    const acme = entries.find(entry => entry.key === 'acme-model-x')
    expect(acme).toMatchObject({ provider: 'Acme', uncatalogued: true })
  })

  it('keeps the full models.dev supplement out of the table while still pricing probed models from it', () => {
    // models.dev 补充是数千行全量清单：只允许通过探活匹配进入费率表，
    // 否则表格被网关厂商的全量模型撑爆。
    applyLivePricing({
      source: 'live',
      rate: 7.5,
      extraModels: [
        { key: 'acme-model-x', name: 'Acme X', provider: 'Acme', price: { input: 4, cacheHit: 0.8, output: 16 } },
        { key: 'nano-gpt-some-model', name: 'Nano GPT Some Model', provider: 'nano-gpt', price: { input: 1, cacheHit: 0.1, output: 2 } },
      ],
    })
    applyLiveCatalogModels([
      // 目录外但补充条目有价 → 复用其 USD 价渲染一行。
      { id: 'acme-model-x', name: 'Acme X', provider: 'Acme' },
    ])
    const entries = catalogEntries()
    // 未探活的补充模型不进表；探活命中的复用补充价（extraEntryOf 走 USD 直价，
    // 条目带 currency: 'USD'，费率表渲染时按 displayCurrency 汇率折算）。
    expect(entries.map(entry => entry.key)).not.toContain('nano-gpt-some-model')
    const acme = entries.find(entry => entry.key === 'acme-model-x')
    expect(acme).toMatchObject({ price: { currency: 'USD', input: 4, cacheHit: 0.8, output: 16 } })
    expect(acme?.uncatalogued).toBeUndefined()
  })
})

describe('time-limited promo (GLM-5.3-Flash)', () => {
  const MILLION = 1_000_000
  // 每档各 1M token：成本数值 = 未命中 + 命中 + 输出三个单价之和（元/百万口径）。
  const buckets = { input: MILLION, cacheHit: MILLION, cacheMiss: MILLION, output: MILLION }
  const entry = modelOf('glm-5.3-flash')
  // 判定时刻一律从 promo 元数据推导，不依赖真实时钟：促销过期后测试依旧稳定。
  const endsAtMs = entry.promo?.endsAtMs ?? 0

  it('lists the model with list price and the half-price window metadata', () => {
    expect(entry.name).toBe('GLM-5.3-Flash')
    expect(resolveCatalogKey('glm-5.3-flash')).toBe('glm-5.3-flash')
    // 归一化变体（大小写/分隔符/括号附注）落到同一目录键。
    expect(resolveCatalogKey('GLM.5.3 Flash(v2)')).toBe('glm-5.3-flash')
    // 目录永远保存刊例价（0.8 / 0.23 / 2.8），促销只是元数据不回写价格。
    expect(entry.price).toMatchObject({ currency: 'CNY', input: 0.8, cacheHit: 0.23, output: 2.8 })
    expect(entry.promo?.factor).toBe(0.5)
    expect(endsAtMs).toBeGreaterThan(0)
  })

  it('halves all bands for in-window events via computeCostAt', () => {
    const inside = endsAtMs - 3_600_000
    // 折后单价合计：(0.4 + 0.115 + 1.4) 元/百万 token。
    expect(computeCostAt(entry, buckets, inside)).toBeCloseTo(1.915, 10)
  })

  it('reverts to list price at and after the deadline', () => {
    const listTotal = 0.8 + 0.23 + 2.8
    expect(computeCostAt(entry, buckets, endsAtMs)).toBeCloseTo(listTotal, 10)
    expect(computeCostAt(entry, buckets, endsAtMs + 86_400_000)).toBeCloseTo(listTotal, 10)
  })

  it('follows the event time so past usage keeps its historical price', () => {
    // 同一批用量，事件落在促销期内按五折、过期后按刊例价：计价随事件时刻而非墙钟。
    const during = computeCostAt(entry, buckets, endsAtMs - 86_400_000)
    const after = computeCostAt(entry, buckets, endsAtMs + 86_400_000)
    expect(during).toBeCloseTo(after * 0.5, 10)
  })

  it('respects the explicit nowMs passed to computeCost', () => {
    const inside = endsAtMs - 3_600_000
    expect(computeCost(entry, buckets, 1, inside)).toBeCloseTo(1.915, 10)
    expect(computeCost(entry, buckets, 1, endsAtMs)).toBeCloseTo(3.83, 10)
  })

  it('scales every band including offPeak while active', () => {
    // DeepSeek V4 Flash 带 offPeak 分档：促销把主档与低谷档一起打折。
    const deepseekWithPromo = { ...modelOf('flash'), promo: { factor: 0.5, endsAtMs } }
    const priced = applyPromo(deepseekWithPromo, endsAtMs - 1000)
    expect(priced.price.input).toBeCloseTo(1, 10) // 主档 ¥2 → ¥1
    expect(priced.price.offPeak?.input).toBeCloseTo(0.5, 10) // 低谷 ¥1 → ¥0.5
  })

  it('returns the entry untouched outside the window or with an invalid factor', () => {
    const glm = modelOf('glm')
    // 无促销 / 已过期 / factor 非法：原样返回（引用相等，不改写任何字段）。
    expect(applyPromo(glm, endsAtMs - 1000)).toBe(glm)
    expect(applyPromo(entry, endsAtMs)).toBe(entry)
    const badFactor = { ...entry, promo: { factor: 1, endsAtMs } }
    expect(applyPromo(badFactor, endsAtMs - 1000)).toBe(badFactor)
    // 纯判定函数与 applyPromo 口径一致。
    expect(isPromoActive({ factor: 0.5, endsAtMs }, endsAtMs - 1000)).toBe(true)
    expect(isPromoActive({ factor: 0.5, endsAtMs }, endsAtMs)).toBe(false)
  })

  it('shows discounted unit prices in the rate table while active', () => {
    // 费率表行与计价同源（catalogEntries 折算）：生效中显示折后价，过期自动恢复刊例价。
    const rowDuring = catalogEntries(endsAtMs - 86_400_000).find(item => item.key === 'glm-5.3-flash')
    expect(rowDuring?.price.input).toBeCloseTo(0.4, 10)
    expect(rowDuring?.price.cacheHit).toBeCloseTo(0.115, 10)
    const rowAfter = catalogEntries(endsAtMs).find(item => item.key === 'glm-5.3-flash')
    expect(rowAfter?.price.input).toBeCloseTo(0.8, 10)
  })
})

describe('free-window promo factor=0 (U2 Flash, issue #86)', () => {
  const MILLION = 1_000_000
  const buckets = { input: MILLION, cacheHit: MILLION, cacheMiss: MILLION, output: MILLION }
  const entry = modelOf('u2-flash')
  // 判定时刻从 promo 元数据推导，不依赖真实时钟：免费期过后测试依旧稳定。
  const endsAtMs = entry.promo?.endsAtMs ?? 0

  it('ships list price plus the free-window metadata', () => {
    // 目录保存刊例价（1 / 0.2 / 2），免费期是 promo 元数据，不把目录价写成 0。
    expect(entry.price).toMatchObject({ currency: 'CNY', input: 1, cacheHit: 0.2, output: 2 })
    expect(entry.promo?.factor).toBe(0)
    expect(endsAtMs).toBe(Date.UTC(2026, 9, 31, 16, 0, 0))
  })

  it('prices in-window events at zero and restores list price after expiry', () => {
    // factor=0 是合法促销（活动期免费）：窗口内全档 0 元，到期自动恢复刊例价。
    expect(isPromoActive(entry.promo!, endsAtMs - 1000)).toBe(true)
    expect(computeCostAt(entry, buckets, endsAtMs - 1000)).toBe(0)
    expect(computeCostAt(entry, buckets, endsAtMs)).toBeCloseTo(1 + 0.2 + 2, 10)
  })

  it('falls back to factor for out-of-range per-band overrides', () => {
    // 分档覆盖超出 [0,1)（如 1.5）回落 factor：仍按半价，绝不按 1.5 倍加价。
    const perBand = { ...modelOf('flash'), promo: { factor: 0.5, factors: { input: 1.5 }, endsAtMs } }
    const priced = applyPromo(perBand, endsAtMs - 1000)
    expect(priced.price.input).toBeCloseTo(1, 10) // 回落 factor：¥2 → ¥1
    expect(priced.price.output).toBeCloseTo(4, 10) // V4 Flash 输出 ¥8 → ¥4
  })

  it('honours a per-band free override alongside a discounted factor', () => {
    // 反向：factor 0.5 + 单档 0 → 该档免费、其余半价（[0,1) 窗口对分档生效）。
    const mixed = { ...modelOf('flash'), promo: { factor: 0.5, factors: { output: 0 }, endsAtMs } }
    const priced = applyPromo(mixed, endsAtMs - 1000)
    expect(priced.price.input).toBeCloseTo(1, 10)
    expect(priced.price.output).toBe(0)
  })
})

describe('catalog additions for issue #86 (U2 family, M3.1 Flash Preview)', () => {
  it('resolves official ids and separator variants to the new keys', () => {
    expect(resolveCatalogKey('u2-flash')).toBe('u2-flash')
    expect(resolveCatalogKey('u2')).toBe('u2')
    expect(resolveCatalogKey('u2-med')).toBe('u2-med')
    // 官方大小写形态与横杠变体都落到 M3.1 键。
    expect(resolveCatalogKey('MiniMax-M3.1-Flash-Preview')).toBe('minimax-m3.1-flash-preview')
    expect(resolveCatalogKey('minimax-m3-1-flash-preview')).toBe('minimax-m3.1-flash-preview')
  })

  it('carries the reported user-side CNY prices', () => {
    expect(modelOf('u2').price).toMatchObject({ currency: 'CNY', input: 1, cacheHit: 0.2, output: 2 })
    expect(modelOf('u2-med').price).toMatchObject({ currency: 'CNY', input: 8, cacheHit: 2, output: 28 })
    // Preview 条目按其存续期生效的 M3 口径保留（issue #97 未推翻历史计价，只新增
    // 正式版条目；正式版断言在 modelOf 组）。
    expect(modelOf('minimax-m3.1-flash-preview').price).toMatchObject({ currency: 'CNY', input: 2.1, cacheHit: 0.42, output: 8.4 })
  })
})

describe('catalog additions for 2026-10 sweep (Haiku 5.5, Mythos 5.1)', () => {
  it('adds Claude Haiku 5.5 with standard-tier pricing (2026-10-07 release)', () => {
    // 官方 id 与点号变体归一；≤100K 标准档，长上下文加价不单列。
    expect(resolveCatalogKey('claude-haiku-5.5')).toBe('claude-haiku-5-5')
    expect(resolveCatalogKey('claude-haiku-5-5')).toBe('claude-haiku-5-5')
    expect(modelOf('claude-haiku-5-5').price).toMatchObject({ currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 })
  })

  it('folds Mythos 5.1 into the same-price Fable 5.1 key', () => {
    // fable 条目注释「同期同价发布的 Mythos 5.1 不单列」——别名归一补上，
    // 日志里的 mythos 用量不再落「未收录」。
    expect(resolveCatalogKey('claude-mythos-5-1')).toBe('claude-fable-5-1')
    expect(resolveCatalogKey('claude-mythos-5.1')).toBe('claude-fable-5-1')
  })

  it('homes relay vendor-prefixed deepseek ids to the official keys (issue #91)', () => {
    // CommandCode 等 OpenRouter 式中转不改写上游 id、只加 `deepseek/` 命名空间
    // 前缀——canon 去分隔符后无法命中既有键，需显式别名归一。
    expect(resolveCatalogKey('deepseek/deepseek-v4.1-flash')).toBe('flash')
    expect(resolveCatalogKey('deepseek/deepseek-flash')).toBe('flash')
    expect(resolveCatalogKey('deepseek/deepseek-v4-pro')).toBe('pro')
  })
})

describe('Qwen3.8 Max list price with extra pricing rows', () => {
  const entry = modelOf('qwen3.8-max')

  it('uses the official CNY list price', () => {
    // 人民币刊例：输入 12 / 缓存命中 1.5 / 输出 36（替换旧美元换算价）。
    expect(entry.key).toBe('qwen-3.8-max')
    expect(entry.price).toMatchObject({ currency: 'CNY', input: 12, cacheHit: 1.5, output: 36 })
  })

  it('carries batch and explicit-cache rows as display-only reference prices', () => {
    const rows = entry.extraRows ?? []
    // 四个附加维度齐全：显式缓存创建/命中 + Batch File + Batch Chat。
    expect(rows.map(row => row.label)).toEqual(['显式缓存创建', '显式缓存命中', 'Batch File', 'Batch Chat'])
    const batchFile = rows.find(row => row.label === 'Batch File')
    // Batch File 长期半价档：输入 6 / 输出 18。
    expect(batchFile).toMatchObject({ input: 6, output: 18 })
    // Batch Chat 原价与标准价一致；条目无促销元数据（限时活动按需求忽略）。
    expect(rows.find(row => row.label === 'Batch Chat')).toMatchObject({ input: 12, output: 36 })
    expect(entry.promo).toBeUndefined()
  })

  it('keeps extra rows untouched by the promo pipeline in catalogEntries', () => {
    // 促销折算只作用 price 桶，附加参考价在任何时刻都保持原值。
    const folded = catalogEntries(Date.now()).find(item => item.key === 'qwen-3.8-max')
    expect(folded?.extraRows?.find(row => row.label === 'Batch File')?.input).toBe(6)
  })
})

describe('Qwen3.8 Flash list price with extra pricing rows', () => {
  const entry = modelOf('qwen3.8-flash')

  it('uses the official CNY list price', () => {
    // 人民币刊例（官方价目页 2026-09-08 更新）：输入 0.8 / 缓存命中 0.1 / 输出 2.7。
    expect(entry.key).toBe('qwen-3.8-flash')
    expect(entry.price).toMatchObject({ currency: 'CNY', input: 0.8, cacheHit: 0.1, output: 2.7 })
  })

  it('carries batch and explicit-cache rows as display-only reference prices', () => {
    const rows = entry.extraRows ?? []
    // 官方能力表标注「批量推理 不支持」：只保留显式缓存创建/命中两行。
    expect(rows.map(row => row.label)).toEqual(['显式缓存创建', '显式缓存命中'])
    expect(rows.find(row => row.label === '显式缓存创建')).toMatchObject({ input: 1.25 })
    expect(rows.find(row => row.label === '显式缓存命中')).toMatchObject({ input: 0.1 })
    expect(entry.promo).toBeUndefined()
  })
})

describe('Qwen3.7-Max list price with open-ended promo', () => {
  const entry = modelOf('qwen-max')

  it('uses the official CNY list price with the 50% promo folded by catalogEntries', () => {
    // 刊例：输入 12 / 缓存命中 1.2 / 输出 36；整单限时 5 折（折后 6/0.6/18）。
    expect(entry.key).toBe('qwen-max')
    expect(entry.price).toMatchObject({ currency: 'CNY', input: 12, cacheHit: 1.2, output: 36 })
    // 厂商未公布截止日：promo 无 endsAtMs，表示长期生效直至公告。
    expect(entry.promo).toMatchObject({ factor: 0.5, note: '限时 5 折' })
    const folded = catalogEntries(Date.now()).find(item => item.key === 'qwen-max')
    // 费率表显示折后单价。
    expect(folded?.price).toMatchObject({ input: 6, cacheHit: 0.6, output: 18 })
    // 远期时刻不设截止自动恢复——无限期促销在任意远期时刻仍生效。
    expect(catalogEntries(Date.UTC(2027, 0, 1)).find(item => item.key === 'qwen-max')?.price.input).toBe(6)
  })

  it('carries batch and explicit-cache rows as display-only reference prices', () => {
    const rows = entry.extraRows ?? []
    // 四个附加维度齐全；Batch File 长期半价档：输入 6 / 输出 18（= 折后标准价）。
    expect(rows.map(row => row.label)).toEqual(['显式缓存创建', '显式缓存命中', 'Batch File', 'Batch Chat'])
    expect(rows.find(row => row.label === 'Batch File')).toMatchObject({ input: 6, output: 18 })
    expect(rows.find(row => row.label === 'Batch Chat')).toMatchObject({ input: 12, output: 36 })
    // 促销管线不折算附加参考价。
    const folded = catalogEntries(Date.now()).find(item => item.key === 'qwen-max')
    expect(folded?.extraRows?.find(row => row.label === 'Batch File')?.input).toBe(6)
  })
})

describe('resolveCatalogKey derived variants (Tencent TokenHub gateway ids)', () => {
  it('resolves date-stamped snapshot ids via trailing-digit stripping', () => {
    // TokenHub / 官方按日期滚动的快照 id：-202605 / -0731 一律落到目录键。
    expect(resolveCatalogKey('deepseek-v4-flash-202605')).toBe('flash')
    expect(resolveCatalogKey('deepseek-v4-pro-202606')).toBe('pro')
    expect(resolveCatalogKey('deepseek-v4-flash-0731')).toBe('flash')
  })

  it('resolves org-prefixed ids (openrouter style) after stripping the prefix', () => {
    expect(resolveCatalogKey('deepseek/deepseek-v4-flash')).toBe('flash')
    expect(resolveCatalogKey('deepseek/deepseek-v4-flash-vision-exp')).toBe('flash-vision-exp')
  })

  it('resolves TokenHub short ids via aliases', () => {
    expect(resolveCatalogKey('hy3')).toBe('hunyuan')
  })

  it('keeps genuine catalog keys with digit tails intact', () => {
    // 目录键本身以数字段结尾（版本号）：直接查命中，永不进入派生分支。
    expect(resolveCatalogKey('mistral-large-2512')).toBe('mistral-large-2512')
    expect(resolveCatalogKey('command-a-03-2025')).toBe('command-a-03-2025')
  })

  it('keeps unknown models unresolved (never silently priced as another model)', () => {
    expect(resolveCatalogKey('totally-new-model-x')).toBe('totally-new-model-x')
  })
})

describe('applyUserModelAliases (config seam)', () => {
  afterEach(() => {
    applyUserModelAliases(undefined)
  })

  it('lets user aliases bind uncatalogued ids to catalog keys', () => {
    // hy4-preview 已内置收录（hunyuan-hy4-preview），这里改用虚构占位 id 验证机制。
    applyUserModelAliases({ 'totally-new-model-y': 'hunyuan' })
    expect(resolveCatalogKey('totally-new-model-y')).toBe('hunyuan')
    // 清除后回退原样（未收录）。
    applyUserModelAliases(undefined)
    expect(resolveCatalogKey('totally-new-model-y')).toBe('totally-new-model-y')
  })

  it('hy4-preview 与 hy4 正式版各自归一到独立目录键，不依赖用户别名', () => {
    expect(resolveCatalogKey('hy4-preview')).toBe('hunyuan-hy4-preview')
    // 2026-11-03 正式版上线后 `hy4` 是官方正式版 id，不再归一到 preview 条目。
    expect(resolveCatalogKey('hy4')).toBe('hunyuan-hy4')
    expect(resolveCatalogKey('hunyuan-hy4')).toBe('hunyuan-hy4')
    expect(modelOf('glm-5.3-flashx')?.key).toBe('glm-5.3-flashx')
    expect(modelOf('glm-5.3-flashx')?.price).toEqual({ currency: 'CNY', input: 2, cacheHit: 0.57, output: 7 })
  })
})

describe('混元 Hy4 正式版定价（2026-11-04 扩容）', () => {
  // 官方价目页：Hy4 刊例价 ¥6/¥0.3/¥18，自说明发布之日起至 2026-12-31 23:59:59
  // （北京时间）按目录价格的 50% 结算。
  const PROMO_START = Date.UTC(2026, 10, 2, 16, 0, 0)
  const PROMO_END = Date.UTC(2026, 11, 31, 15, 59, 59)

  it('目录条目保存刊例价，折扣只存在于 promo 窗口', () => {
    const entry = modelOf('hy4')
    expect(entry.key).toBe('hunyuan-hy4')
    expect(entry.price).toEqual({ currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 })
    expect(entry.promo?.factor).toBe(0.5)
    expect(entry.promo?.startsAtMs).toBe(PROMO_START)
    expect(entry.promo?.endsAtMs).toBe(PROMO_END)
  })

  it('促销期内按目录价的 5 折计费（¥3 / ¥0.15 / ¥9）', () => {
    const priced = applyPromo(modelOf('hy4'), Date.UTC(2026, 10, 10))
    expect(priced.price.input).toBe(3)
    expect(priced.price.cacheHit).toBe(0.15)
    expect(priced.price.output).toBe(9)
  })

  it('促销起止边界：起点前按刊例价，截止时刻起恢复刊例价', () => {
    const entry = modelOf('hy4')
    expect(applyPromo(entry, PROMO_START - 1).price.input).toBe(6)
    expect(applyPromo(entry, PROMO_START).price.input).toBe(3)
    expect(applyPromo(entry, PROMO_END - 1).price.input).toBe(3)
    expect(applyPromo(entry, PROMO_END).price.input).toBe(6)
  })

  it('按事件时刻计价：促销起点前的事件按刊例价，不被折扣追溯', () => {
    const entry = modelOf('hy4')
    const buckets = { input: 1_000_000, cacheHit: 0, cacheMiss: 0, output: 0 }
    expect(computeCostAt(entry, buckets, PROMO_START - 1)).toBeCloseTo(6, 6)
    expect(computeCostAt(entry, buckets, PROMO_START + 3_600_000)).toBeCloseTo(3, 6)
  })

  it('Hy4 preview 条目不受正式版折扣影响（不同 id 的独立收录）', () => {
    const preview = modelOf('hy4-preview')
    expect(preview.key).toBe('hunyuan-hy4-preview')
    expect(preview.promo).toBeUndefined()
    expect(preview.price).toEqual({ currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 })
  })
})

describe('混元 Hy4 flash 定价（2026-11-16 扩容）', () => {
  // 官方价目页（2026-11-16 更新）：Hy4 flash 刊例价 ¥0.5/¥0.02/¥2，自该说明发布
  // 之日起至 2026-11-30 12:00:00（北京时间）按目录价格的 50% 结算。起点取官方
  // 价目页「最近更新时间」——本仓能取证的上线时刻，官方未给更早日期，不向前追溯。
  const PROMO_START = Date.UTC(2026, 10, 16, 4, 15, 30)
  const PROMO_END = Date.UTC(2026, 10, 30, 4, 0, 0)

  it('官方 id hy4-flash 归一到独立目录键（不与 Hy4 / preview 打架）', () => {
    expect(resolveCatalogKey('hy4-flash')).toBe('hunyuan-hy4-flash')
    expect(resolveCatalogKey('hunyuan-hy4-flash')).toBe('hunyuan-hy4-flash')
    // 同族三个模型各自独立（扩容不是改价，也不是让 Hy4 flash 蹭 Hy4 的价）。
    expect(resolveCatalogKey('hy4')).toBe('hunyuan-hy4')
    expect(resolveCatalogKey('hy4-preview')).toBe('hunyuan-hy4-preview')
  })

  it('目录条目保存刊例价，折扣只存在于 promo 窗口', () => {
    const entry = modelOf('hy4-flash')
    expect(entry.key).toBe('hunyuan-hy4-flash')
    expect(entry.price).toEqual({ currency: 'CNY', input: 0.5, cacheHit: 0.02, output: 2 })
    expect(entry.promo?.factor).toBe(0.5)
    expect(entry.promo?.startsAtMs).toBe(PROMO_START)
    expect(entry.promo?.endsAtMs).toBe(PROMO_END)
  })

  it('促销期内按目录价的 5 折计费（¥0.25 / ¥0.01 / ¥1）', () => {
    const priced = applyPromo(modelOf('hy4-flash'), Date.UTC(2026, 10, 16, 12, 0, 0))
    expect(priced.price.input).toBe(0.25)
    expect(priced.price.cacheHit).toBe(0.01)
    expect(priced.price.output).toBe(1)
  })

  it('促销起止边界：起点前按刊例价，截止时刻起恢复刊例价', () => {
    const entry = modelOf('hy4-flash')
    expect(applyPromo(entry, PROMO_START - 1).price.input).toBe(0.5)
    expect(applyPromo(entry, PROMO_START).price.input).toBe(0.25)
    expect(applyPromo(entry, PROMO_END - 1).price.input).toBe(0.25)
    expect(applyPromo(entry, PROMO_END).price.input).toBe(0.5)
  })

  it('按事件时刻计价：促销起点前的事件按刊例价，不被折扣追溯', () => {
    const entry = modelOf('hy4-flash')
    const buckets = { input: 1_000_000, cacheHit: 0, cacheMiss: 0, output: 0 }
    expect(computeCostAt(entry, buckets, PROMO_START - 1)).toBeCloseTo(0.5, 6)
    expect(computeCostAt(entry, buckets, PROMO_START + 3_600_000)).toBeCloseTo(0.25, 6)
  })

  it('扩容只加新条目：Hy4 / Hy4 preview 的价格与折扣窗口一律不动', () => {
    expect(modelOf('hy4').price).toEqual({ currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 })
    expect(modelOf('hy4-preview').price).toEqual({ currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 })
    expect(modelOf('hy4-preview').promo).toBeUndefined()
    expect(modelOf('hy4').promo?.endsAtMs).toBe(Date.UTC(2026, 11, 31, 15, 59, 59))
  })

  it('费率表面板能列出该条目（补录要真的出现在面板行里）', () => {
    const row = catalogEntries().find(entry => entry.key === 'hunyuan-hy4-flash')
    expect(row).toBeDefined()
    expect(row?.provider).toBe('腾讯混元')
    // 面板价随 promo 窗口变动（窗口内是 5 折，窗口外回刊例价）——按「此刻」的
    // 折算结果断言，不写死某一档，免得促销结束后用例假失败。
    expect(row?.price).toMatchObject(applyPromo(modelOf('hy4-flash'), Date.now()).price)
  })
})

describe('unseeded client catalog degradation', () => {
  afterEach(() => {
    // 用例结束还原全量注入，避免模块级状态泄漏给后续 describe。
    applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)
  })

  it('modelOf falls back to the zero-price other entry when the catalog is unseeded', () => {
    // 客户端在首个 pricing 响应前目录为空：未知模型不炸、不计费（零价兜底），
    // 已知键也查不到内置条目（走零价 other），费率表渲染空列表而非抛错。
    applyBuiltinCatalog([], {})
    const entry = modelOf('glm-5.3-flashx')
    expect(entry.key).toBe('other')
    expect(entry.price.input).toBe(0)
    expect(entry.price.output).toBe(0)
    // 内置条目不出现（探活注入的 liveCatalogModels 条目仍会列出，属预期）。
    expect(catalogEntries().some(e => e.key === 'glm-5.3-flashx')).toBe(false)
  })

  it('re-seeding rebuilds the canon index so normalized lookups work again', () => {
    // 注入后重建归一化索引：归一化 id（大小写/分隔符差异）重新可解析。
    applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)
    expect(resolveCatalogKey('DeepSeek_V4-Flash')).toBe('flash')
    expect(modelOf('glm-5.3-flashx')?.price.input).toBe(2)
  })
})

describe('catalog expansion 2026-10-23 (first-party vendors)', () => {
  it('keeps catalog keys unique and free of normalized-key collisions', () => {
    // 归一化索引是「首个命中即用」：两个键归一后同形会让其中一个永远解析不到，
    // 扩容后必须守住这条不变量。
    const keys = BUILTIN_MODEL_CATALOG.map(entry => entry.key)
    expect(new Set(keys).size).toBe(keys.length)
    const canonSeen = new Map<string, string>()
    for (const key of keys) {
      const canon = canonModelId(key)
      const prev = canonSeen.get(canon)
      expect(prev, `normalized collision: ${prev} vs ${key}`).toBeUndefined()
      canonSeen.set(canon, key)
    }
  })

  it('points every alias at an existing catalog key', () => {
    for (const [alias, target] of Object.entries(BUILTIN_MODEL_KEY_ALIASES)) {
      expect(BUILTIN_MODEL_CATALOG.some(entry => entry.key === target), `alias ${alias} → ${target}`).toBe(true)
    }
  })

  it('prices every catalog entry with positive input and output rates', () => {
    for (const entry of BUILTIN_MODEL_CATALOG) {
      // 'other' 是未知模型的零价兜底（不产生费用），不参与正价断言。
      if (entry.key === 'other') continue
      expect(entry.price.input, entry.key).toBeGreaterThan(0)
      expect(entry.price.output, entry.key).toBeGreaterThan(0)
      expect(entry.price.cacheHit, entry.key).toBeGreaterThanOrEqual(0)
    }
  })

  it('resolves the newly covered official ids', () => {
    // 一批此前落「未收录」的官方 id：补录后应各自命中对应目录键。
    expect(resolveCatalogKey('kimi-k2.7-code')).toBe('kimi')
    expect(resolveCatalogKey('doubao-seed-2.0-pro')).toBe('doubao')
    expect(resolveCatalogKey('doubao-seed-1.6')).toBe('doubao-1.6')
    expect(resolveCatalogKey('gemini-3.6-flash')).toBe('gemini-flash')
    expect(resolveCatalogKey('gemini-pro-latest')).toBe('gemini-pro')
    expect(resolveCatalogKey('qwen3.5-plus')).toBe('qwen-plus')
    expect(resolveCatalogKey('zai-glm-5-3')).toBe('glm-5.3')
    expect(resolveCatalogKey('MiniMax-M2.1')).toBe('minimax-m2.1')
    expect(resolveCatalogKey('kimi-k2.5')).toBe('kimi-k2.5')
    expect(resolveCatalogKey('gpt-5.4-mini')).toBe('gpt-5.4-mini')
    expect(resolveCatalogKey('muse-spark-1.3')).toBe('muse-spark-1.3')
    expect(resolveCatalogKey('mimo-v2.5-pro-ultraspeed')).toBe('mimo-v2.5-pro-ultraspeed')
  })

  it('surfaces the newly covered models in the rate table rows', () => {
    // 费率表面板的数据源是 catalogEntries()：补录条目必须真的出现在面板行里，
    // 而不只是躺在目录里（面板过滤 retired 条目）。
    const rows = catalogEntries()
    const byKey = new Map(rows.map(row => [row.key, row]))
    expect(byKey.get('gpt-5.4')?.price).toMatchObject({ currency: 'USD', input: 2.5, output: 15 })
    expect(byKey.get('kimi-k2.5')?.price).toMatchObject({ currency: 'CNY', input: 4.07 })
    expect(byKey.get('muse-spark-1.3')?.provider).toBe('Meta')
  })

  it('carries the new entries at the catalog prices', () => {
    // 抽样：海外取 models.dev 原生 USD，国内取官方 CN 价（-cn 目录）或折算值。
    expect(modelOf('gpt-5.4').price).toMatchObject({ currency: 'USD', input: 2.5, cacheHit: 0.25, output: 15 })
    expect(modelOf('claude-opus-4-5').price).toMatchObject({ currency: 'USD', input: 5, cacheHit: 0.5, output: 25 })
    expect(modelOf('glm-4.5').price).toMatchObject({ currency: 'CNY', input: 4.07, cacheHit: 0.75, output: 14.94 })
    expect(modelOf('kimi-k2.5').price).toMatchObject({ currency: 'CNY', input: 4.07, cacheHit: 0, output: 20.37 })
    expect(modelOf('minimax-m2.1').price).toMatchObject({ currency: 'CNY', input: 2.13, cacheHit: 0.21, output: 8.52 })
  })
})

describe('catalog expansion 2027-01-01', () => {
  it.each([
    ['ZHIPU/GLM-5.4', 'glm-5.4', 8, 2, 28],
    ['k3.2-flash', 'kimi-k3.2-flash', 2, 0.04, 8],
    ['kimi-k3-2-flash-261221', 'kimi-k3.2-flash', 2, 0.04, 8],
    ['MiniMax/MiniMax-M4', 'minimax-m4', 5, 0.3, 20],
    ['MiniMax-M4-Highspeed', 'minimax-m4-highspeed', 10, 0.6, 40],
    ['stepfun/step-5', 'step-5', 7, 0.7, 20],
    ['doubao-seed-2-2-turbo-261215', 'doubao-seed-2.2-turbo', 3, 0.15, 15],
    ['qwen4-35b-a3b', 'qwen4-35b-a3b', 0.4, 0.02, 2.4],
  ] as const)('prices %s in CNY without a live catalog', (id, key, input, cacheHit, output) => {
    const entry = modelOf(id)
    expect(entry.key).toBe(key)
    expect(entry.price).toMatchObject({ currency: 'CNY', input, cacheHit, output })
    expect(computeCostAt(entry, { input: 2e6, cacheMiss: 1e6, cacheHit: 1e6, output: 1e6 },
      Date.parse('2027-01-01T02:00Z'))).toBeCloseTo(input + cacheHit + output)
  })

  it('displays standard USD prices and charges cache writes separately', () => {
    const rows = new Map(catalogEntries().map(row => [row.key, row.price]))
    expect(rows.get('gpt-6.3-astra')).toMatchObject({ currency: 'USD', input: 8, cacheHit: 0.4, cacheWrite: 10, output: 40 })
    expect(rows.get('claude-opus-5-6')).toMatchObject({ currency: 'USD', input: 4, cacheHit: 0.2, cacheWrite: 5, output: 20 })
    expect(rows.get('claude-sonnet-5-6')?.cacheWrite).toBe(2.5)
    expect(rows.get('qwen4-35b-a3b')?.cacheWrite).toBe(0.5)
    expect(rows.get('gemini-helium')).toMatchObject({ currency: 'USD', input: 1.5, cacheHit: 0.075, output: 7.5 })
    expect(resolveCatalogKey('deepseek-v4.1-flash-1214')).toBe('flash')
  })
})

describe('catalog expansion 2026-11-25 (近两周一手厂商新模型)', () => {
  it('resolves the newly covered official ids', () => {
    // 一批此前落「未收录」的官方 id：补录后应各自命中对应目录键。
    expect(resolveCatalogKey('qwen4-max')).toBe('qwen4-max')
    expect(resolveCatalogKey('gpt-6.2-sol')).toBe('gpt-6.2-sol')
    expect(resolveCatalogKey('gpt-6.2-astra')).toBe('gpt-6.2-astra')
    expect(resolveCatalogKey('gpt-6.2-astra-healthcare')).toBe('gpt-6.2-astra-healthcare')
    expect(resolveCatalogKey('gpt-6-astra-healthcare')).toBe('gpt-6-astra-healthcare')
    expect(resolveCatalogKey('gpt-6.2-sol-healthcare')).toBe('gpt-6.2-sol-healthcare')
    expect(resolveCatalogKey('gpt-6.1-sol-healthcare')).toBe('gpt-6.1-sol-healthcare')
    expect(resolveCatalogKey('gemini-4-neon')).toBe('gemini-4-neon')
    expect(resolveCatalogKey('gemini-4-hydrogen')).toBe('gemini-4-hydrogen')
    expect(resolveCatalogKey('gemini-4-carbon')).toBe('gemini-4-carbon')
    expect(resolveCatalogKey('claude-fable-5-2')).toBe('claude-fable-5-2')
    expect(resolveCatalogKey('glm-5.3-flashx-legal')).toBe('glm-5.3-flashx-legal')
    expect(resolveCatalogKey('muse-ember-1.0')).toBe('muse-ember-1.0')
    // 中转站/聚合站的带厂商前缀写法：剥前缀后命中同一键。
    expect(resolveCatalogKey('openai/gpt-6.2-astra-healthcare')).toBe('gpt-6.2-astra-healthcare')
    expect(resolveCatalogKey('google/gemini-4-neon')).toBe('gemini-4-neon')
    expect(resolveCatalogKey('z-ai/glm-5.3-flashx-legal')).toBe('glm-5.3-flashx-legal')
  })

  it('carries the new entries at the official prices', () => {
    // 海外厂商取 models.dev 实时目录原生 USD；国内厂商取官方 CN 价
    // （Qwen4 Max 取百炼官方价目页，GLM-5.3-FlashX-Legal 取 bigmodel 定价页）。
    expect(modelOf('gpt-6.2-sol').price).toMatchObject({ currency: 'USD', input: 2, cacheHit: 0.1, output: 10 })
    expect(modelOf('gpt-6.2-astra').price).toMatchObject({ currency: 'USD', input: 8, cacheHit: 0.4, output: 40 })
    expect(modelOf('gpt-6-astra-healthcare').price).toMatchObject({ currency: 'USD', input: 10, cacheHit: 1, output: 50 })
    expect(modelOf('gemini-4-neon').price).toMatchObject({ currency: 'USD', input: 3, cacheHit: 0.15, output: 15 })
    expect(modelOf('gemini-4-hydrogen').price).toMatchObject({ currency: 'USD', input: 1.5, cacheHit: 0.075, output: 7.5 })
    expect(modelOf('gemini-4-carbon').price).toMatchObject({ currency: 'USD', input: 2, cacheHit: 0.1, output: 10 })
    expect(modelOf('claude-fable-5-2').price).toMatchObject({ currency: 'USD', input: 8, cacheHit: 0.2, output: 40 })
    expect(modelOf('muse-ember-1.0').price).toMatchObject({ currency: 'USD', input: 0.1, cacheHit: 0.004, output: 0.5 })
    expect(modelOf('qwen4-max').price).toMatchObject({ currency: 'CNY', input: 10, cacheHit: 0.5, output: 30 })
    expect(modelOf('glm-5.3-flashx-legal').price).toMatchObject({ currency: 'CNY', input: 2, cacheHit: 0.57, output: 7 })
  })

  it('derives the cache-write price by the vendor rule', () => {
    // 缓存写入是独立计价维度（issue #123）：OpenAI / Anthropic / 百炼按输入价
    // 125% 派生，其余厂商按输入价计（不落该字段）。
    expect(modelOf('gpt-6.2-sol').price.cacheWrite).toBe(2.5)
    expect(modelOf('gpt-6.2-astra').price.cacheWrite).toBe(10)
    expect(modelOf('claude-fable-5-2').price.cacheWrite).toBe(10)
    expect(modelOf('qwen4-max').price.cacheWrite).toBe(12.5)
    expect(modelOf('gemini-4-neon').price.cacheWrite).toBeUndefined()
  })

  it('surfaces the newly covered models in the rate table rows', () => {
    const rows = catalogEntries()
    const byKey = new Map(rows.map(row => [row.key, row]))
    expect(byKey.get('gpt-6.2-astra')?.price).toMatchObject({ currency: 'USD', input: 8, output: 40 })
    expect(byKey.get('gemini-4-neon')?.provider).toBe('Google')
    expect(byKey.get('qwen4-max')?.provider).toBe('阿里通义')
    expect(byKey.get('glm-5.3-flashx-legal')?.price).toMatchObject({ currency: 'CNY', input: 2, output: 7 })
  })
})
