// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { zh } from '../src/client/locales.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { applyBuiltinCatalog, applyLivePricing, localDayStamp } from '../src/client/pricing.ts'
import { savePlanEstimatePrefs } from '../src/client/usage-billing-settings.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

function makeStatsFixture() {
  const today = localDayStamp()
  const yesterday = localDayStamp(Date.now() - 86_400_000)
  // 固定使用北京时间 20:00（低谷档，即使运行测试当日是工作日也恒为低谷：1/0.02/4 CNY/1M）
  const offPeakTodayMs = Date.parse(`${today}T12:00:00Z`)
  return {
    today,
    yesterday,
    stats: {
      total: { calls: 12, input: 10_000_000, output: 2_000_000, cacheHit: 5_000_000, cacheMiss: 5_000_000, cost: 15, reasoning: 0 },
      byModel: {
        flash: { calls: 12, input: 10_000_000, output: 2_000_000, cacheHit: 5_000_000, cacheMiss: 5_000_000, cost: 15, reasoning: 0 },
      },
      byDay: {
        [yesterday]: { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5, reasoning: 0 },
        [today]: { calls: 8, input: 8_000_000, output: 1_600_000, cacheHit: 4_000_000, cacheMiss: 4_000_000, cost: 10, reasoning: 0 },
      },
      byDayModels: {
        [yesterday]: {
          flash: { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5 },
        },
        [today]: {
          flash: { calls: 8, input: 8_000_000, output: 1_600_000, cacheHit: 4_000_000, cacheMiss: 4_000_000, cost: 10 },
        },
      },
      byDayModelsSite: {
        [yesterday]: {
          flash: {
            'direct:deepseek-official': { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5 },
          },
        },
        [today]: {
          flash: {
            'direct:deepseek-official': { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 10 },
            'direct:opencode-go': {
              calls: 4,
              input: 20_000_000,
              output: 5_000_000,
              cacheHit: 0,
              cacheMiss: 20_000_000,
              cost: 0,
              plan: true,
              planTierTokens: {
                // 20M*1 + 5M*4 = 40.0 CNY（确定低谷桶，不受周几/节假日影响）
                offPeak: { input: 20_000_000, output: 5_000_000, cacheHit: 0, cacheMiss: 20_000_000 },
              },
            },
          },
        },
      },
      byTier: {
        peak: { cost: 6, calls: 2 },
        offPeak: { cost: 9, calls: 6 },
      },
      byTurn: [
        // 高消耗纯订阅轮（最新，cost: 0）：绝不触发成本突增异常标记
        {
          sessionId: 's-sub',
          turn: 3,
          model: 'flash',
          input: 20_000_000,
          output: 5_000_000,
          cacheHit: 0,
          cacheMiss: 20_000_000,
          cost: 0,
          startedAt: offPeakTodayMs,
          planSite: 'direct:opencode-go',
        },
        {
          sessionId: 's-cash',
          turn: 2,
          model: 'flash',
          input: 1_000_000,
          output: 200_000,
          cacheHit: 0,
          cacheMiss: 1_000_000,
          cost: 5,
          startedAt: offPeakTodayMs - 60_000,
        },
        {
          sessionId: 's-cash',
          turn: 1,
          model: 'flash',
          input: 1_000_000,
          output: 200_000,
          cacheHit: 0,
          cacheMiss: 1_000_000,
          cost: 5,
          startedAt: offPeakTodayMs - 120_000,
        },
      ],
    },
  }
}

function stubFetch(
  stats: ReturnType<typeof makeStatsFixture>['stats'],
  options?: {
    usageUrls?: string[]
    benchmarkPrices?: Record<string, Record<string, { input: number; cacheHit: number; output: number; cacheHitEstimated?: boolean }>>
  },
) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/billing/usage-stats')) {
      options?.usageUrls?.push(url)
      return new Response(JSON.stringify(stats), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/pricing')) {
      return new Response(JSON.stringify({
        source: 'live',
        rate: 7.0,
        rateEur: 8.0,
        catalog: BUILTIN_MODEL_CATALOG,
        aliases: BUILTIN_MODEL_KEY_ALIASES,
        ...(options?.benchmarkPrices !== undefined ? { benchmarkPrices: options.benchmarkPrices } : {}),
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/balance')) {
      return new Response(JSON.stringify({ balances: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/subscriptions')) {
      return new Response(JSON.stringify({ quotas: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/relay-quotas')) {
      return new Response(JSON.stringify({ quotas: [], diagnostics: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch)
}

function makeProps() {
  const budgetStore = createBillingBudgetStore().create()
  return {
    wide: true,
    t,
    checkModels: async () => ({
      checked: true, available: true, models: 0, failures: 0, okProviders: [], badProviders: [],
    }),
    publishCosts: () => {},
    registerOpen: () => () => {},
    renderSlot: () => null,
    useStore: bindSnapshotSelector(budgetStore),
    actions: budgetStore.actions,
  } as unknown as Parameters<typeof UsageBilling>[0]
}

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
  applyLivePricing({ source: 'builtin' })
})

afterEach(() => {
  cleanup()
  applyLivePricing({ source: 'builtin' })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UsageBilling subscription benchmark component behavior', () => {
  it('keeps sidebar card and Hero DOM identical to real spend when disabled by default, and sends ?plan=1 only after opting in', async () => {
    const { stats } = makeStatsFixture()
    const usageUrls: string[] = []
    stubFetch(stats, { usageUrls })

    const { getByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)
    await waitFor(() => {
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('10.0')
    })

    // B3: 关闭态请求不带 ?plan=1
    expect(usageUrls.length).toBeGreaterThanOrEqual(1)
    expect(usageUrls.every(u => !u.includes('plan=1'))).toBe(true)

    // 关闭态：绝不渲染折算括号、徽标与副行
    expect(queryByTestId('billing-trigger-plan-equiv')).toBeNull()
    expect(queryByTestId('billing-trigger-plan-badge')).toBeNull()
    expect(queryByTestId('billing-trigger-plan-sub')).toBeNull()
    // 环比 strictly based on real spend (10 vs 5 = +100.0%)
    expect(getByTestId('billing-trigger-delta').textContent).toContain('100.0%')

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(getByTestId('billing-hero-range-value').textContent).toBe('15.0')
    })
    expect(queryByTestId('billing-hero-plan-split')).toBeNull()
    expect(queryByTestId('billing-year-plan-sub')).toBeNull()
    expect(queryByTestId('billing-hero-plan-sub')).toBeNull()

    // B3: 开启开关后立即重拉 /api/billing/usage-stats?plan=1
    fireEvent.click(getByTestId('billing-tab-settings'))
    fireEvent.click(getByTestId('billing-plan-estimate-on'))
    await waitFor(() => {
      expect(usageUrls.some(u => u.includes('plan=1'))).toBe(true)
    })
  })

  it('displays parallel parenthesized equivalent, converts currencies, isolates anomalies/deltas/Bills column, and labels sources', async () => {
    savePlanEstimatePrefs({ enabled: true, benchmark: 'official', sites: [] })
    const { stats } = makeStatsFixture()
    // 增加一笔峰时订阅格以验证独立峰谷块省钱文案（Minor 4）
    stats.byDayModelsSite[localDayStamp()]!.flash!['direct:opencode-go']!.planTierTokens = {
      peak: { input: 5_000_000, output: 1_000_000, cacheHit: 0, cacheMiss: 5_000_000 },
      offPeak: { input: 15_000_000, output: 4_000_000, cacheHit: 0, cacheMiss: 15_000_000 },
    }
    const usageUrls: string[] = []
    stubFetch(stats, {
      usageUrls,
      benchmarkPrices: {
        'opencode-go': {
          // 刻意设为与官网价明显不同的单价且未声明 cache_read（B1 + B2.3）
          flash: { input: 2.0, cacheHit: 0.2, output: 8.0, cacheHitEstimated: true },
        },
      },
    })

    const { getByTestId, getAllByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)

    await waitFor(() => {
      // 峰: 5M*2 + 1M*8 = 18; 谷: 15M*1 + 4M*4 = 31; 合计 49.0
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 ¥49.0）')
    })
    expect(usageUrls.some(u => u.includes('plan=1'))).toBe(true)
    // 侧栏主数字与环比严格保持实付（¥10.0 与 ▲ 100.0%），不混入 ¥49.0
    expect(getByTestId('billing-trigger-span-money').textContent).toBe('10.0')
    expect(getByTestId('billing-trigger-delta').textContent).toContain('100.0%')
    // Minor 3: 侧栏副行只保留基准名，不放峰谷拆分
    expect(getByTestId('billing-trigger-plan-sub').textContent).toBe('官网价')
    expect(getByTestId('billing-trigger-plan-sub').textContent).not.toContain('峰')
    // Minor 4: 徽标文案为「含套餐折算」
    expect(getByTestId('billing-trigger-plan-badge').textContent).toBe('含套餐折算')

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(getByTestId('billing-hero-range-value').textContent).toBe('15.0')
    })
    expect(getByTestId('billing-hero-plan-split').textContent).toContain('套餐折算 ¥49.0')
    expect(getByTestId('billing-year-plan-sub').textContent).toContain('套餐折算 ¥49.0')
    // Minor 2: KPI「平均成本」徽标不在 .kpiLabelRow 内（不挤折标签）
    const kpiAvg = getByTestId('billing-kpi-avg')
    const kpiBadge = getByTestId('billing-kpi-avg-plan-badge')
    expect(kpiBadge.textContent).toBe('含套餐折算')
    expect(kpiBadge.parentElement).toBe(kpiAvg)

    // 切换 USD（rate=7.0）与 EUR（rateEur=8.0）：侧栏括号折算同步按汇率换算
    fireEvent.click(getByTestId('billing-currency-usd'))
    await waitFor(() => {
      // 10 / 7 = 1.43；49 / 7 = 7.00
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('1.43')
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 $7.00）')
    })
    fireEvent.click(getByTestId('billing-currency-eur'))
    await waitFor(() => {
      // 10 / 8 = 1.25；49 / 8 = 6.13
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('1.25')
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 €6.13）')
    })
    fireEvent.click(getByTestId('billing-currency-cny'))

    // 趋势 Tab：高折算订阅轮绝不触发异常标记；并列独立柱、独立峰谷块与新文案
    fireEvent.click(getByTestId('billing-tab-trends'))
    await waitFor(() => {
      expect(getByTestId('billing-panel-rounds')).toBeTruthy()
    })
    expect(queryByTestId('billing-rounds-flag-count')).toBeNull()
    expect(getAllByTestId('round-bar-plan')).toHaveLength(1)
    expect(getAllByTestId('trend-plan-bar').length).toBeGreaterThanOrEqual(1)
    expect(getByTestId('billing-share-plan')).toBeTruthy()
    expect(getByTestId('billing-share-plan-savings').textContent).toContain('这些峰时用量若挪到低谷，按官网价折算约少')

    // B1: 账单页「实际」列订阅行 ≈ 值不随基准切换而改变
    const readOpenCodeSubCell = async () => {
      fireEvent.click(getByTestId('billing-tab-providers'))
      await waitFor(() => {
        expect(getByTestId('billing-provider-groups')).toBeTruthy()
      })
      const heads = getAllByTestId('billing-provider-group-head')
      const goHead = heads.find(h => h.textContent?.toLowerCase().includes('opencode-go'))!
      expect(goHead).toBeTruthy()
      if (goHead.getAttribute('aria-expanded') !== 'true') {
        fireEvent.click(goHead)
      }
      const group = goHead.closest('[data-testid="billing-provider-group"]')!
      const badge = group.querySelector('[data-testid="billing-plan-badge"]')!
      return badge.parentElement?.textContent ?? ''
    }
    const cellOfficial = await readOpenCodeSubCell()
    expect(cellOfficial).toContain('≈')

    // 设置 Tab：验证名称写明是哪套价目（B2.1 + issue #171 建议②）、价源说明（B2.2）、不可用标注与 cache_read 估算提示（B2.3）
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => {
      expect(getByTestId('billing-plan-benchmark-opencode-go').textContent).toBe('OpenCode Go（订阅价目）')
      expect(getByTestId('billing-plan-source-note')).toBeTruthy()
      expect(getByTestId('billing-plan-compare-opencode-unavail').textContent).toBe('基准价暂不可用')
    })
    // 对比卡同样写明价目，且选择器与对比卡都带「适用对象」悬浮说明（issue #171 建议②）。
    expect(getByTestId('billing-plan-compare-opencode-go').querySelector('b')?.textContent).toBe('OpenCode Go（订阅价目）')
    expect(getByTestId('billing-plan-compare-opencode').querySelector('b')?.textContent).toBe('OpenCode 按量（API 价目）')
    expect(getByTestId('billing-plan-benchmark-opencode-go').getAttribute('title')).toBe(t('planBenchmarkOpencodeGoDesc'))
    expect(getByTestId('billing-plan-compare-opencode-go').getAttribute('title')).toBe(t('planBenchmarkOpencodeGoDesc'))
    // 今日有已识别的订阅调用（direct:opencode-go），不出「暂无已识别的订阅用量」提示。
    expect(queryByTestId('billing-plan-no-plan-today-hint')).toBeNull()
    fireEvent.click(getByTestId('billing-plan-benchmark-opencode-go'))
    await waitFor(() => {
      expect(getByTestId('billing-plan-cache-est-hint')).toBeTruthy()
    })
    const cellOpencodeGo = await readOpenCodeSubCell()
    expect(cellOpencodeGo).toBe(cellOfficial)
  })
})

describe('issue #171 体验建议：名称与「暂无已识别的订阅用量」提示', () => {
  it('今日有用量但没有任何已识别的订阅调用时，提示给出下一步（查 provider 名）', async () => {
    savePlanEstimatePrefs({ enabled: true, benchmark: 'official', sites: [] })
    const { stats, today } = makeStatsFixture()
    // 报告者的现场：订阅调用没被识别成订阅（今天全是按量调用）。
    delete stats.byDayModelsSite[today]!.flash!['direct:opencode-go']
    stubFetch(stats)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => { expect(getByTestId('billing-tab-settings')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => {
      expect(getByTestId('billing-plan-no-plan-today-hint').textContent).toBe(t('planNoPlanTodayHint'))
    })
    expect(getByTestId('billing-plan-no-plan-today-hint').textContent).toContain('subscriptionProviders')
    // 短名仍用于紧凑处（不套带括号的长名），长名只出现在选择器与对比卡上。
    expect(getByTestId('billing-plan-benchmark-opencode').textContent).toBe('OpenCode 按量（API 价目）')
    expect(getByTestId('billing-plan-benchmark-opencode').getAttribute('title')).toBe(t('planBenchmarkOpencodeDesc'))
    expect(queryByTestId('billing-plan-benchmark-official').getAttribute('title')).toBeNull()
  })

  it('今日没有任何调用时不提示（¥0 自明，不添噪）', async () => {
    savePlanEstimatePrefs({ enabled: true, benchmark: 'official', sites: [] })
    const { stats, today } = makeStatsFixture()
    delete stats.byDayModelsSite[today]!.flash!['direct:opencode-go']
    stats.byDay[today]!.calls = 0
    stubFetch(stats)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => { expect(getByTestId('billing-tab-settings')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => {
      expect(getByTestId('billing-plan-source-note')).toBeTruthy()
    })
    expect(queryByTestId('billing-plan-no-plan-today-hint')).toBeNull()
  })

  it('summarizePlanEstimates 的 todayPlanCalls 只数已识别的订阅调用，与价目可用性无关', async () => {
    const { summarizePlanEstimates } = await import('../src/client/domain/plan-benchmark.ts')
    const { stats, today } = makeStatsFixture()
    // 全部通道：今日那笔 direct:opencode-go 订阅格（4 次调用）被识别。
    expect(summarizePlanEstimates(stats as never, { benchmark: 'official', sites: [] }, today).todayPlanCalls).toBe(4)
    // 只选官方直连：没有任何订阅调用被识别。
    expect(summarizePlanEstimates(stats as never, { benchmark: 'official', sites: ['direct:deepseek-official'] }, today).todayPlanCalls).toBe(0)
    // 第三方基准不可用（没有 live 价目）也不影响识别计数。
    expect(summarizePlanEstimates(stats as never, { benchmark: 'opencode', sites: [] }, today).todayPlanCalls).toBe(4)
  })
})
