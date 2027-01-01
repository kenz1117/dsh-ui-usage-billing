/**
 * 内置价格目录与别名表的纯数据模块：只随 node 半构建发布（宿主聚合计价使用），
 * 并经 /api/billing/pricing 下发给客户端注入——client bundle 不携带这份数据
 * （瘦身：lib/client.js 约 -30 KiB）。条目结构与消费逻辑见 ./client/pricing.ts。
 */
import type { ModelEntry } from './client/pricing.ts'

/**
 * Built-in catalog of mainstream models, priced from official price pages
 * and first-party listings on models.dev. Domestic providers are OpenAI-API
 * compatible and publish RMB prices directly; overseas providers publish USD
 * and convert through the exchange rate at estimate time. Retired models
 * (GPT-4o family, GLM-4.x-lite, older Qwen) are deliberately absent. DeepSeek
 * keys match the harness stats file so real usage prices from the catalog;
 * unknown keys fall back to `other`.
 *
 * 2026-10-23 扩容：补录一手厂商当前在售模型 129 条（OpenAI GPT-5.x / 4.1 /
 * o 系列 / Daybreak、Anthropic 4.5 代、Google Gemini 2.5-4 代、xAI Grok 4.20、
 * Meta Muse、Mistral 全系、Cohere Command 变体、智谱 4.5/4.5V/4.6V/4.7-FlashX、
 * 阿里 Qwen3.x、月之暗面 Kimi K2 代、MiniMax M2 代、小米 MiMo 2.5 UltraSpeed、
 * 字节豆包 1.8/1.6 系、阶跃 Step 5）。补录条目的价取 models.dev 实时目录
 * （2026-10-23 快照）：海外厂商取原生 USD；国内厂商优先取官方 CN 价
 * （models.dev 的 -cn 目录），该目录缺项时按 USD 价 × 汇率折算。既有条目一律
 * 不动——存量价格的更正走独立的调价节点，不与扩容混在一起。
 *
 * 2026-11-04 扩容：补录腾讯混元 TokenHub 官方在售的 6 条新条目——Hy4 正式版
 * （2026-11-03 上线，刊例价 ¥6/¥0.3/¥18，与 Preview 同价；官方同期公布「按
 * 目录价格 5 折结算至 2026-12-31 23:59:59（北京时间）」的限时折扣，按 promo
 * 建模：刊例价留在 price 表，折扣只在计价/显示出口折算）与混元 MT2-Pro/Plus/
 * Lite、Role-Latest/Role 两个系列（翻译与角色扮演专用模型，无缓存命中档）。
 * 价源 = 腾讯云 TokenHub「模型价格」页（2026-11-04 更新）的官方 CN 价。
 * Hy4 preview 条目与其价格一律不动——同 id 不同模型的收录不构成调价。
 *
 * 2026-11-16 扩容：补录腾讯混元 TokenHub 新上架的 **Hy4 flash**（官方 id
 * `hy4-flash`，刊例价 ¥0.5 / ¥0.02（缓存命中）/ ¥2 每百万 token；官方价目页
 * 2026-11-16 更新）。价源 = 腾讯云 TokenHub「模型价格」页的官方 CN 价
 * （models.dev 实时目录尚无该模型条目，国内厂商按官方 CN 价优先的价源口径取
 * 官方价，不做 USD 折算）。官方同期挂出限时折扣：**自该说明发布之日起至
 * 2026-11-30 12:00:00（北京时间）按目录价格的 50% 结算** —— 刊例价留在 price
 * 表，折扣按 promo 建模（只在计价/显示出口折算）。折扣起点取官方价目页
 * 「最近更新时间」2026-11-16 12:15:30（北京时间）——这是本仓能取证的该说明上线
 * 时刻，官方未给出更早的明确日期，故不向前追溯（promo 起点规则同 Hy4）。
 * 本批只加新条目：既有 Hy4 / Hy4 preview 条目的价格与折扣窗口一律不动
 * （本次官方价目页上 Hy4 仍是 ¥6/¥0.3/¥18，与目录现状逐字一致，不构成调价）。
 *
 * Time-of-day billing (peak/off-peak) is now real: DeepSeek V4 officially
 * splits peak (09:00-12:00 / 14:00-18:00 Beijing) at 2x the off-peak rate
 * from 2026-08-17, and Gemini's Flex tier discounts spare-capacity traffic.
 */
/** DeepSeek 官方高峰时段说明（峰谷分时计费目录条目共用）。 */
const DEEPSEEK_PEAK_HOURS = '09:00-12:00 / 14:00-18:00'
const GEMINI_PEAK_HOURS = 'Standard / Flex'

/**
 * 厂商「缓存写入」加价系数（issue #123）：厂商对「把内容写入缓存」按输入价的
 * 倍数单独计费，models.dev 原生字段 `cache_write` 即该倍率。
 * 2026-11-14 核对 models.dev 实时目录：OpenAI 11/11 恒为 125%、Anthropic 18/18
 * 恒为 125%、百炼（阿里通义）约 125%（`qwen3.8-flash` 例外 156%）。
 * 未列的厂商不落数值 → 缓存写入按输入价计（DeepSeek、月之暗面等本就不单列
 * 缓存写入费，与旧口径逐字一致；MiniMax 高速档倍率不恒定，故不给规则）。
 */
const CACHE_WRITE_FACTORS: Readonly<Record<string, number>> = {
  'OpenAI': 1.25,
  'Anthropic': 1.25,
  '阿里通义': 1.25,
}

/** 条目内官方「显式缓存创建」价（extraRows 行标签）——厂商公布的缓存写入单价。 */
const CACHE_WRITE_ROW_LABEL = '显式缓存创建'

/** 单价取整到 6 位小数：消除浮点乘法的尾数噪声（0.3 × 1.25 = 0.375 而非 0.37499…）。 */
function roundUnitPrice(value: number): number {
  return Number(value.toFixed(6))
}

/**
 * 给目录条目补出缓存写入单价（issue #123）：条目自带官方「显式缓存创建」价时
 * 以官方值为准（百炼各档比例不恒定），否则按厂商加价系数从输入价派生；
 * 两者皆无 → 不落该字段，计价回退按输入价（与旧口径一致）。
 * 只动主档：分时计价（offPeak）目前只有 DeepSeek，其缓存写入本就按输入价。
 */
function withCacheWritePrice(entry: ModelEntry): ModelEntry {
  if (entry.price.cacheWrite !== undefined) return entry
  const official = entry.extraRows?.find(row => row.label === CACHE_WRITE_ROW_LABEL)?.input
  if (official !== undefined && official > 0) {
    return { ...entry, price: { ...entry.price, cacheWrite: official } }
  }
  const factor = CACHE_WRITE_FACTORS[entry.provider]
  if (factor === undefined || !(entry.price.input > 0)) return entry
  return { ...entry, price: { ...entry.price, cacheWrite: roundUnitPrice(entry.price.input * factor) } }
}

/** 内置目录原始条目（缓存写入单价由 {@link withCacheWritePrice} 派生后导出）。 */
const RAW_MODEL_CATALOG: readonly ModelEntry[] = [
  // DeepSeek — V4 peak/off-peak rates (cloud.tencent.com TokenHub 2026-08-14),
  // RMB per 1M tokens: peak / off-peak (50%).
  {
    key: 'flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'DeepSeek',
    colorVar: 'ds-blue',
    // 2026-09-10 12:00（北京）起官方调价：谷 1.5/0.05/4.5 → 1/0.02/4（峰 = 谷 × 2）。
    // 此处写现行价；分界前的历史事件由 computeCostAt 按 FLASH_REPRICE_MS 回算旧价。
    // 型号名对齐官方价目页现行版本：旧 V4 Flash / Vision (Exp) 已下线，flash 流量
    // 全部由 DeepSeek-V4.1-Flash 服务（价目页新规范名 deepseek-flash，图像理解并入）。
    price: {
      currency: 'CNY',
      input: 2,
      cacheHit: 0.04,
      output: 8,
      offPeak: { input: 1, cacheHit: 0.02, output: 4 },
    },
    peakHours: DEEPSEEK_PEAK_HOURS,
  },
  {
    key: 'flash-vision-exp',
    name: 'DeepSeek V4 Flash Vision (Exp)',
    provider: 'DeepSeek',
    colorVar: 'ds-blue',
    // 官方已下线（价目页注释：旧名仍可调用，请求由 V4.1 Flash 服务并按 Flash
    // 价计）；与 flash 同价、同步调价（2026-09-10 12:00 起），历史回算同
    // FLASH_REPRICE_MS。retired = 不进费率表面板，目录与历史回算保留。
    retired: true,
    price: {
      currency: 'CNY',
      input: 2,
      cacheHit: 0.04,
      output: 8,
      offPeak: { input: 1, cacheHit: 0.02, output: 4 },
    },
    peakHours: DEEPSEEK_PEAK_HOURS,
  },
  {
    key: 'pro',
    name: 'DeepSeek V4 Pro',
    provider: 'DeepSeek',
    colorVar: 'dsw-static-deepseek-500',
    // V4 Pro 峰谷刊例（谷 4.5 / 0.15 / 13.5，峰 = 谷 × 2）即长期现行价。官方原定
    // 2026-09-14 12:00 起把 V4 Pro 请求路由至 V4.1 Flash 计费，随后公告改为
    // 「09-14 之后继续提供 V4 Pro，计费方式保持不变」（价目页注释 (2)）——
    // 路由分界取消，历史与未来事件同口径，不再需要运行时切换。
    price: {
      currency: 'CNY',
      input: 9,
      cacheHit: 0.3,
      output: 27,
      offPeak: { input: 4.5, cacheHit: 0.15, output: 13.5 },
    },
    peakHours: DEEPSEEK_PEAK_HOURS,
  },
  // 智谱 GLM (OpenAI-compatible, 腾讯云 TokenHub 官方价 2026-09).
  {
    key: 'glm',
    name: 'GLM-5.2',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'CNY', input: 8, cacheHit: 2, output: 28 },
  },
  {
    key: 'glm-5.3',
    name: 'GLM-5.3',
    provider: '智谱 AI',
    colorVar: 'ds-blue',
    price: { currency: 'CNY', input: 8, cacheHit: 2, output: 28 },
  },
  {
    key: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    // 官方刊例价（元 / 每百万 token）：输入 ¥0.8（未命中）/ ¥0.23（命中）/ 输出 ¥2.8。
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.23, output: 2.8 },
    // 上线限时 5 折，至北京时间 2026-09-09 00:00（= 2026-09-08T16:00Z）；到期自动恢复刊例价。
    promo: { factor: 0.5, endsAtMs: Date.UTC(2026, 8, 8, 16, 0, 0), note: '限时 5 折' },
  },
  {
    key: 'glm-5.3-flashx',
    name: 'GLM-5.3-FlashX',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    // 官方刊例价（元 / 每百万 token）：输入 ¥2（未命中）/ ¥0.57（命中）/ 输出 ¥7（腾讯云 TokenHub 价目 2026-09）。
    price: { currency: 'CNY', input: 2, cacheHit: 0.57, output: 7 },
  },
  {
    key: 'glm-5.3-flashx-legal',
    name: 'GLM-5.3-FlashX-Legal',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    // 2026-11-02 上线的法律垂类版（官方 id glm-5.3-flashx-legal）。官方价目页
    // （bigmodel「API 定价」）列的刊例与 GLM-5.3-FlashX 同档：输入 ¥2 /
    // 缓存命中 ¥0.57 / 输出 ¥7，缓存存储限时免费。
    price: { currency: 'CNY', input: 2, cacheHit: 0.57, output: 7 },
  },
  {
    key: 'glm-4.6',
    name: 'GLM-4.6',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 4, cacheHit: 0.8, output: 16 },
  },
  // 智谱 GLM 其余按量价（元 / 每百万 token，≤32K 档，官方 open.bigmodel.cn / 百炼）。
  {
    key: 'glm-4.5-air',
    name: 'GLM-4.5-Air',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.16, output: 2 },
  },
  {
    key: 'glm-4.7',
    name: 'GLM-4.7',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 4, cacheHit: 1, output: 16 },
    // GLM-4.7 无公开按量价：按其在 coding-plan 的抵扣系数相对 GLM-5-Turbo 的比例估算。
    estimated: true,
  },
  {
    key: 'glm-5-turbo',
    name: 'GLM-5-Turbo',
    provider: '智谱 AI',
    colorVar: 'ds-blue',
    price: { currency: 'CNY', input: 5, cacheHit: 1.2, output: 22 },
  },
  {
    key: 'glm-5.1',
    name: 'GLM-5.1',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-600',
    // 腾讯云 TokenHub 价目 2026-09-24（≤32K 档）：输入 ¥6 / 命中 ¥1.3 / 输出 ¥24。
    price: { currency: 'CNY', input: 6, cacheHit: 1.3, output: 24 },
  },
  {
    key: 'glm-5v-turbo',
    name: 'GLM-5V-Turbo',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    price: { currency: 'CNY', input: 5, cacheHit: 1.2, output: 22 },
  },
  // 阿里通义千问 (OpenAI-compatible, 百炼 2026-08).
  {
    key: 'qwen4-max',
    name: 'Qwen4 Max',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-600',
    // 2026-11-16 上线（官方 id qwen4-max）。官方 CN 价（百炼「qwen4-max」模型页
    // 2026-11-16 更新，0<Token≤1M 档）：输入 ¥10 / 缓存命中 ¥0.5 / 输出 ¥30
    // （思考与非思考模式同价）；缓存写入按百炼规则取输入价 125%（¥12.5，
    // 由目录侧的厂商系数派生）。
    price: { currency: 'CNY', input: 10, cacheHit: 0.5, output: 30 },
  },
  {
    key: 'qwen-3.8-max',
    name: 'Qwen3.8 Max',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-600',
    // 2026-08-06 发布；人民币刊例：输入 12 / 缓存命中 1.5 / 输出 36。
    price: { currency: 'CNY', input: 12, cacheHit: 1.5, output: 36 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶）：
    // Batch File 为长期半价档；Batch Chat 原价与标准价一致（其限时活动按需求忽略）。
    extraRows: [
      { label: '显式缓存创建', input: 15 },
      { label: '显式缓存命中', input: 1 },
      { label: 'Batch File', input: 6, output: 18, note: '长期半价' },
      { label: 'Batch Chat', input: 12, output: 36, note: '与标准价一致' },
    ],
  },
  {
    key: 'qwen-3.8-flash',
    name: 'Qwen3.8 Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-400',
    // 人民币刊例（官方价目页 2026-09-08 更新）：输入 0.8 / 缓存命中 0.1 / 输出 2.7。
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.1, output: 2.7 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶）：显式缓存创建 1.25 / 命中 0.1。
    // 官方能力表标注「批量推理 不支持」，无 Batch 档可列。
    extraRows: [
      { label: '显式缓存创建', input: 1.25 },
      { label: '显式缓存命中', input: 0.1 },
    ],
  },
  {
    key: 'qwen-3.8-27b',
    name: 'Qwen3.8 27B',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-300',
    // 27B dense 视觉语言开源模型（官方价目 2026-09）。
    price: { currency: 'CNY', input: 3, cacheHit: 0.6, output: 12 },
  },
  {
    key: 'qwen-max',
    name: 'Qwen3.7-Max',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-300',
    // 官方刊例价（元 / 每百万 token，0-1M 单一档）：输入 ¥12 / 命中 ¥1.2 / 输出 ¥36。
    price: { currency: 'CNY', input: 12, cacheHit: 1.2, output: 36 },
    // 整单限时 5 折（输入 6 / 输出 18），官方未公布截止日；长期生效直至公告后补填。
    promo: { factor: 0.5, note: '限时 5 折' },
    // 附加计价维度（纯展示，估算计费仍走主价三桶）：Batch File 为长期半价档；
    // Batch Chat 原价与标准价一致（其限时活动按惯例忽略）。
    extraRows: [
      { label: '显式缓存创建', input: 15 },
      { label: '显式缓存命中', input: 1.2 },
      { label: 'Batch File', input: 6, output: 18, note: '长期半价' },
      { label: 'Batch Chat', input: 12, output: 36, note: '与标准价一致' },
    ],
  },
  {
    key: 'qwen-plus',
    name: 'Qwen3.5-Plus',
    provider: '阿里通义',
    colorVar: 'ds-blue',
    // 官方刊例价（元 / 每百万 token，≤128K 档）：输入 ¥0.8 / 命中 ¥0.08 / 输出 ¥4.8。
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.08, output: 4.8 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶；≤128K 档官方价目）：
    // Batch File 为长期半价档；Batch Chat 原价与标准价一致。
    extraRows: [
      { label: '显式缓存创建', input: 1 },
      { label: '显式缓存命中', input: 0.08 },
      { label: 'Batch File', input: 0.4, output: 2.4, note: '长期半价' },
      { label: 'Batch Chat', input: 0.8, output: 4.8, note: '与标准价一致' },
    ],
  },
  {
    key: 'qwen-flash',
    name: 'Qwen3.5-Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-blue-400',
    // 官方刊例价（元 / 每百万 token）：输入 ¥0.2 / 命中 ¥0.02 / 输出 ¥2。
    price: { currency: 'CNY', input: 0.2, cacheHit: 0.02, output: 2 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶）：显式缓存按百炼统一惯例
    // 创建 = 输入价 125%、命中 = 10%；批量推理支持情况未核实到官方依据，暂不列示。
    extraRows: [
      { label: '显式缓存创建', input: 0.25 },
      { label: '显式缓存命中', input: 0.02 },
    ],
  },
  // 字节豆包 (OpenAI-compatible, 火山方舟 2026).
  {
    key: 'doubao',
    name: 'Doubao Seed-2.0 Pro',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 3.2, cacheHit: 0.64, output: 16 },
  },
  {
    key: 'doubao-mini',
    name: 'Doubao Seed-2.0 Mini',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-300',
    // 官方 2.0-mini 价目（2026-09 核对）：缓存命中 ¥0.04（旧值 0.02 已过时）。
    price: { currency: 'CNY', input: 0.2, cacheHit: 0.04, output: 2 },
  },
  {
    key: 'doubao-1.6',
    name: 'Doubao Seed-1.6',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'CNY', input: 0.8, cacheHit: 0, output: 8 },
  },
  // 火山方舟 2026 新模型（官方 CNY 价 / 每百万 token）。
  {
    key: 'doubao-seed-evolving',
    name: 'Doubao-Seed-Evolving',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 6, cacheHit: 1.2, output: 30 },
  },
  {
    key: 'doubao-seed-2.1-pro',
    name: 'Doubao Seed-2.1 Pro',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'CNY', input: 6, cacheHit: 1.2, output: 30 },
  },
  {
    key: 'doubao-seed-2.1-turbo',
    name: 'Doubao Seed-2.1 Turbo',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-300',
    price: { currency: 'CNY', input: 3, cacheHit: 0.6, output: 15 },
  },
  {
    key: 'doubao-seed-2.1-lite',
    name: 'Doubao Seed-2.1 Lite',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-300',
    // 1M 上下文三模态（火山方舟官方价目 2026-09）。
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.16, output: 2.7 },
  },
  // 月之暗面 Kimi (OpenAI-compatible, 腾讯云 TokenHub 官方价 2026-08-14).
  // K2 系列退役预告（官方定价页 2026-10-24）：2026-10-31 起 K2 系列不再向新注册
  // 用户开放，计划 2026 年 12 月底下线全部 K2 系列——K2 条目保留用于历史回算。
  {
    key: 'kimi',
    name: 'Kimi K2.7 Code',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.3, output: 27 },
  },
  {
    key: 'kimi-k2.7-hs',
    name: 'Kimi K2.7 Code HighSpeed',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 13, cacheHit: 2.6, output: 54 },
  },
  {
    key: 'kimi-k2.6',
    name: 'Kimi K2.6',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-500',
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.1, output: 27 },
  },
  {
    key: 'kimi-k3',
    name: 'Kimi K3',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-500',
    price: { currency: 'CNY', input: 20, cacheHit: 2, output: 100 },
  },
  // K3.1 系列首发（2026-10-24 发布）：官方中文定价页 platform.kimi.com —— 输入
  // ¥13（未命中缓存）/ ¥1.3（命中）/ 输出 ¥68；高速版整体 2 倍（缓存命中价不变）。
  // 缓存写入按 TTL 单独计费（5min = 输入价 / 1h = 2×输入价），与「写入按输入价」
  // 的折算口径一致，无需单独建模。models.dev 的 moonshotai-cn 条目是美元价
  // （折算后约差 6.7 倍），内置目录收录后实时价目表自动跳过本键，不会覆盖官方 CN 价。
  {
    key: 'kimi-k3.1-pro',
    name: 'Kimi K3.1 Pro',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'CNY', input: 13, cacheHit: 1.3, output: 68 },
  },
  {
    key: 'kimi-k3.1-pro-highspeed',
    name: 'Kimi K3.1 Pro Highspeed',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 26, cacheHit: 1.3, output: 136 },
  },
  // 小米 MiMo (OpenAI-compatible; token plan 通道 model id 为 mimo-v2.5，
  // 按订阅豁免计费；按量单价 2026-08 官方公布：命中缓存 / 未命中 / 输出).
  // V2.6 系列 2026-09-22 发布（同价延续 V2.5 官方定价）；V2.5 将于 2026-10-21 下线，过渡期保留.
  {
    key: 'mimo-v2.6-pro',
    name: 'MiMo V2.6 Pro',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 3, cacheHit: 0.025, output: 6 },
  },
  {
    key: 'mimo-v2.6-flash',
    name: 'MiMo V2.6 Flash',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 1, cacheHit: 0.02, output: 2 },
  },
  {
    key: 'mimo-v2.6-pro-ultraspeed',
    name: 'MiMo V2.6 Pro UltraSpeed',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 30, cacheHit: 0.25, output: 60 },
  },
  {
    key: 'mimo-v2.5',
    name: 'MiMo V2.5',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 1, cacheHit: 0.02, output: 2 },
  },
  {
    key: 'mimo-v2.5-pro',
    name: 'MiMo V2.5 Pro',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 3, cacheHit: 0.025, output: 6 },
  },

  // 小米 —— MiMo 2.5 Pro UltraSpeed 档。CNY 价 = models.dev 官方美元价 × 6.79 折算。
  {
    key: 'mimo-v2.5-pro-ultraspeed',
    name: 'MiMo V2.5 Pro UltraSpeed',
    provider: '小米',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 8.86, cacheHit: 0.073, output: 17.72 },
  },

  // MiniMax (OpenAI-compatible, TokenHub 2026-08-14).
  {
    key: 'minimax',
    name: 'MiniMax-M3',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 2.1, cacheHit: 0.42, output: 8.4 },
  },
  // MiniMax-M2.7 / M2.7-highspeed：官方按量价（元 / 每百万 token，2026-08）。
  {
    key: 'minimax-m2.7',
    name: 'MiniMax-M2.7',
    provider: 'MiniMax',
    colorVar: 'dsw-static-amber-400',
    price: { currency: 'CNY', input: 2.1, cacheHit: 0.42, output: 8.4 },
  },
  {
    key: 'minimax-m2.7-highspeed',
    name: 'MiniMax-M2.7-highspeed',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 4.2, cacheHit: 0.42, output: 16.8 },
  },
  // MiniMax-M3.1 Flash：2026-10-19 正式发布，独立刊例价（issue #97，元/百万 token：
  // 输入 1.00 / 缓存读取 0.10 / 输出 4.00）。国际站 $0.15/$0.015/$0.60 同结构。
  {
    key: 'minimax-m3.1-flash',
    name: 'MiniMax-M3.1-Flash',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 1, cacheHit: 0.1, output: 4 },
  },
  // MiniMax-M3.1 Flash Preview：会员侧预览模型（已下线，官方称旧 id 请求由
  // MiniMax-M3.1-Flash 提供服务）。价格保留 M3 口径（issue #86）：其存续期内
  // 的调用 MiniMax 按 M3 计费，计费红线要求历史事件按事件时点规则计价，故
  // 不随正式版新价改写；转发后仍发旧 id 的残留调用按 M3 估算属可接受的
  // 高估偏差（新调用日志 id 已是 minimax-m3.1-flash，见上条）。
  {
    key: 'minimax-m3.1-flash-preview',
    name: 'MiniMax M3.1 Flash Preview',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 2.1, cacheHit: 0.42, output: 8.4 },
  },

  // MiniMax —— M2 代补充档。CNY 价取 models.dev 的 minimax-cn 目录（= 官方 CN 价 ÷ 汇率）。
  {
    key: 'minimax-m2.1',
    name: 'MiniMax-M2.1',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 2.13, cacheHit: 0.21, output: 8.52 },
  },
  {
    key: 'minimax-m2.5',
    name: 'MiniMax-M2.5',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 2.13, cacheHit: 0.21, output: 8.52 },
  },
  {
    key: 'minimax-m2.5-highspeed',
    name: 'MiniMax-M2.5-highspeed',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 4.26, cacheHit: 0.21, output: 17.04 },
  },

  // 云知声 U2 系列（OpenAI-compatible，云知声 MaaS，2026-10）。价格取 issue #86
  // 报告的用户侧计费口径（元/百万 token），官方 MaaS 平台价如有出入以后者为准。
  // U2 Flash 限时免费（2026-09-30 ~ 10-31）用 promo factor=0 表达：活动期计 0 元，
  // 到期自动恢复刊例价，不把目录价写成 0。
  {
    key: 'u2-flash',
    name: 'U2 Flash',
    provider: '云知声',
    colorVar: 'dsw-static-violet-400',
    price: { currency: 'CNY', input: 1, cacheHit: 0.2, output: 2 },
    promo: { factor: 0, endsAtMs: Date.UTC(2026, 9, 31, 16, 0, 0), note: '限时免费至 2026-10-31' },
  },
  {
    key: 'u2',
    name: 'Unisound U2',
    provider: '云知声',
    colorVar: 'dsw-static-violet-400',
    price: { currency: 'CNY', input: 1, cacheHit: 0.2, output: 2 },
  },
  {
    key: 'u2-med',
    name: 'U2-Med',
    provider: '云知声',
    colorVar: 'dsw-static-violet-400',
    price: { currency: 'CNY', input: 8, cacheHit: 2, output: 28 },
  },
  // 百度文心 (OpenAI-compatible, 千帆 2026-08).
  {
    key: 'ernie',
    name: 'ERNIE-5.1',
    provider: '百度文心',
    colorVar: 'dsw-static-blue-300',
    price: { currency: 'CNY', input: 4, cacheHit: 0.4, output: 18 },
  },
  // 腾讯混元 (OpenAI-compatible, TokenHub 2026-08-14).
  {
    key: 'hunyuan',
    name: '混元 Hy3',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-400',
    price: { currency: 'CNY', input: 1, cacheHit: 0.25, output: 4 },
  },
  {
    key: 'hunyuan-hy4-preview',
    name: '混元 Hy4 Preview',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-400',
    // 官方刊例价（元 / 每百万 token）：输入 ¥6（未命中）/ ¥0.3（命中）/ 输出 ¥18（TokenHub 价目与新华网发布稿 2026-08-28）。
    price: { currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 },
  },
  {
    key: 'hunyuan-hy4',
    name: '混元 Hy4',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-400',
    // 官方刊例价（元 / 每百万 token）：输入 ¥6（未命中）/ ¥0.3（命中）/ 输出 ¥18
    // （腾讯云 TokenHub「模型价格」页 2026-11-04 更新，与 Hy4 preview 同价）。
    // 官方同期挂出限时折扣：自说明发布之日起至 2026-12-31 23:59:59（北京时间），
    // Hy4 调用费用按目录价格的 50% 结算——活动期内按 ¥3 / ¥0.15 / ¥9 计
    // （与 models.dev / OpenRouter 的 tencent/hy4 实时美元价 0.417/1.2505/0.021 折算一致）。
    // 促销起点取正式版上线日（北京时间 2026-11-03），此前不存在的流量不受折扣影响。
    price: { currency: 'CNY', input: 6, cacheHit: 0.3, output: 18 },
    promo: {
      factor: 0.5,
      startsAtMs: Date.UTC(2026, 10, 2, 16, 0, 0),
      endsAtMs: Date.UTC(2026, 11, 31, 15, 59, 59),
      note: '限时 5 折至 2026-12-31',
    },
  },
  {
    key: 'hunyuan-hy4-flash',
    name: '混元 Hy4 flash',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-400',
    // 官方刊例价（元 / 每百万 token）：输入 ¥0.5（未命中）/ ¥0.02（命中）/ 输出 ¥2
    // （腾讯云 TokenHub「模型价格」页 2026-11-16 更新；models.dev 实时目录尚无该模型，
    //  国内厂商按「官方 CN 价优先」的价源口径取官方价，不做 USD 折算）。
    price: { currency: 'CNY', input: 0.5, cacheHit: 0.02, output: 2 },
    // 官方同期挂出限时折扣：自该说明发布之日起至 2026-11-30 12:00:00（北京时间），
    // Hy4 flash 调用费用按目录价格的 50% 结算——活动期内按 ¥0.25 / ¥0.01 / ¥1 计。
    // 起点取官方价目页「最近更新时间」2026-11-16 12:15:30（北京时间）：这是本仓
    // 能取证的该说明上线时刻，官方未给出更早的明确日期，故不向前追溯。
    promo: {
      factor: 0.5,
      startsAtMs: Date.UTC(2026, 10, 16, 4, 15, 30),
      endsAtMs: Date.UTC(2026, 10, 30, 4, 0, 0),
      note: '限时 5 折至 2026-11-30 12:00',
    },
  },
  // 腾讯混元 TokenHub 在售补充档（官方价目页 2026-11-04；翻译 / 角色扮演专用模型，
  // 无缓存命中档——模型清单未标注 Cache 能力，缓存命中价记 0）。
  {
    key: 'hy-mt2-pro',
    name: '混元 MT2-Pro',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 0.5, cacheHit: 0, output: 2 },
  },
  {
    key: 'hy-mt2-plus',
    name: '混元 MT2-Plus',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 0.5, cacheHit: 0, output: 2 },
  },
  {
    key: 'hy-mt2-lite',
    name: '混元 MT2-Lite',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 0.3, cacheHit: 0, output: 1.2 },
  },
  {
    key: 'hunyuan-role-latest',
    name: '混元 Role-Latest',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 2.4, cacheHit: 0, output: 9.6 },
  },
  {
    key: 'hy-role',
    name: '混元 Role',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 2.4, cacheHit: 0, output: 9.6 },
  },
  {
    key: 'hunyuan-t1',
    name: '混元 T1',
    provider: '腾讯混元',
    colorVar: 'dsw-static-amber-300',
    price: { currency: 'CNY', input: 1, cacheHit: 0.1, output: 4 },
  },
  // 零一万物 (OpenAI-compatible, 2026-08).
  {
    key: 'yi',
    name: 'Yi-Lightning',
    provider: '零一万物',
    colorVar: 'ds-green',
    price: { currency: 'CNY', input: 0.99, cacheHit: 0.1, output: 0.99 },
  },
  // 阶跃星辰 Step (OpenAI-compatible, platform.stepfun.com 2026-08; 缓存命中 ¥0.27).
  {
    key: 'step',
    name: 'Step 3.7 Flash',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 1.35, cacheHit: 0.27, output: 8.1 },
  },

  // 阶跃星辰 —— 在售补充档（Step 5 / 3.5）。CNY 价 = models.dev 官方美元价 × 6.79 折算。
  {
    key: 'step-5-preview',
    name: 'Step 5 Preview',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 6.79, cacheHit: 0.68, output: 18.33 },
  },
  {
    key: 'step-3.5-flash',
    name: 'Step 3.5 Flash',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 0.68, cacheHit: 0.14, output: 2.04 },
  },

  // 科大讯飞星火 (OpenAI-compatible, 2026-07 汇总; 套餐制，价格约)。
  {
    key: 'spark',
    name: 'Spark 4.0 Ultra',
    provider: '科大讯飞',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'CNY', input: 5, cacheHit: 0.5, output: 10 },
    estimated: true,
  },
  // 商汤日日新 (OpenAI-compatible, 2026-07 汇总; 公测中，价格约)。
  {
    key: 'sensenova',
    name: 'SenseNova 6.5',
    provider: '商汤',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'CNY', input: 4.5, cacheHit: 0.45, output: 9 },
    estimated: true,
  },
  // 百川智能 (OpenAI-compatible, 2026-07 汇总)。
  {
    key: 'baichuan',
    name: 'Baichuan M3-Plus',
    provider: '百川智能',
    colorVar: 'dsw-static-neutral-bluish-500',
    price: { currency: 'CNY', input: 5, cacheHit: 0.5, output: 9 },
  },
  // OpenAI — GPT-6 / GPT-5.6 family (developers.openai.com/api/docs/pricing 2026-09).
  {
    key: 'gpt-6-astra',
    name: 'GPT-6 Astra',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 标准档（输入 ≤272K）：缓存输入 $1 / 输入 $10 / 输出 $50。官方另有超长上下文
    // 加价（单请求输入 >272K 时整笔输入 ×2、输出 ×1.5）与 Fast 模式 ×2、Batch ×0.5，
    // 目录只记标准档，费率表按刊例展示。
    price: { currency: 'USD', input: 10, cacheHit: 1, output: 50 },
  },
  {
    key: 'gpt-6-sol',
    name: 'GPT-6 Sol',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-09-22 发布（官方 id gpt-6-sol）：标准档 $2 / $0.2 / $10。
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 10 },
  },
  {
    key: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    provider: 'OpenAI',
    colorVar: 'dsw-static-green-400',
    // 2026-09-22 发布（官方 id gpt-6-luna）：$0.1 / $0.01 / $0.5，官方明确缓存输入按 0.1× 计价。
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 },
  },
  {
    key: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-17 发布（官方 id gpt-6.2-sol）：标准档（输入 ≤272K）$2 / $0.1 / $10。
    // 官方另有超长上下文加价（单请求输入 >272K 时整笔输入 ×2、输出 ×1.5），
    // 目录只记标准档，费率表按刊例展示（与 GPT-6 Astra 同口径）。
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gpt-6.2-astra',
    name: 'GPT-6.2 Astra',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-17 发布（官方 id gpt-6.2-astra）：标准档 $8 / $0.4 / $40。
    price: { currency: 'USD', input: 8, cacheHit: 0.4, output: 40 },
  },
  {
    key: 'gpt-6.2-astra-healthcare',
    name: 'GPT-6.2 Astra Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-24 发布（官方 id gpt-6.2-astra-healthcare）：医疗垂类档，
    // 标准档与 GPT-6.2 Astra 同价（$8 / $0.4 / $40）。
    price: { currency: 'USD', input: 8, cacheHit: 0.4, output: 40 },
  },
  {
    key: 'gpt-6-astra-healthcare',
    name: 'GPT-6 Astra Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-24 发布（官方 id gpt-6-astra-healthcare）：$10 / $1 / $50，
    // 与 GPT-6 Astra 同档。
    price: { currency: 'USD', input: 10, cacheHit: 1, output: 50 },
  },
  {
    key: 'gpt-6.2-sol-healthcare',
    name: 'GPT-6.2 Sol Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-24 发布（官方 id gpt-6.2-sol-healthcare）：$2 / $0.1 / $10。
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gpt-6.1-sol-healthcare',
    name: 'GPT-6.1 Sol Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-11-24 发布（官方 id gpt-6.1-sol-healthcare）：$2 / $0.1 / $10。
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gpt-5.6-sol',
    name: 'GPT-5.6 Sol',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 30 },
    // 官方促销（至少持续至 2026-11-21）：缓存输入 $0.4 / 输入 $4 / 输出 $20。
    // 三档折扣并不同比（0.8 / 0.8 / 2/3），用 factors 逐档覆盖。
    promo: {
      factor: 0.8,
      factors: { output: 2 / 3 },
      endsAtMs: Date.UTC(2026, 10, 21, 16, 0, 0),
      note: '限时促销至 2026-11-21',
    },
  },
  {
    key: 'gpt-5.6-terra',
    name: 'GPT-5.6 Terra',
    provider: 'OpenAI',
    colorVar: 'dsw-static-green-400',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 12 },
  },
  {
    key: 'gpt-5.6-luna',
    name: 'GPT-5.6 Luna',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.02, output: 1.2 },
  },
  {
    key: 'gpt-5.5',
    name: 'GPT-5.5',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 标准档（单请求输入 ≤272K）：$5 / $0.5 / $30；>272K 官方整笔输入 ×2、
    // 输出 ×1.5（$10 / $1 / $45），口径同 GPT-6 Astra，只记标准档。
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 30 },
  },
  {
    key: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 标准档（单请求输入 ≤272K）：$2 / $0.1 / $10；>272K 加价档 $4 / $0.2 / $15，
    // 同 GPT-6 Astra 口径只记标准档。
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gpt-6.1-terra',
    name: 'GPT-6.1 Terra',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    // 2026-10-26 发布（官方 id gpt-6.1-terra）：标准档（单请求输入 ≤272K）
    // $1 / $0.05 / $5；>272K 加价档 $2 / $0.1 / $7.5，同家族口径只记标准档。
    // 价源 models.dev 原生 USD——18 家转售目录（openrouter / azure / requesty
    // 等）与官方完全一致；Fast 变体 ×2 是第三方包装价，不收录。
    price: { currency: 'USD', input: 1, cacheHit: 0.05, output: 5 },
  },

  // OpenAI —— 当前在售模型（2026-10-23 补录）：gpt-5.x 家族 / 4.1 家族 / o 系列推理 /
  // Daybreak。价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'gpt-5',
    name: 'GPT-5',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.125, output: 10 },
  },
  {
    key: 'gpt-5-mini',
    name: 'GPT-5 Mini',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.25, cacheHit: 0.025, output: 2 },
  },
  {
    key: 'gpt-5-nano',
    name: 'GPT-5 Nano',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.05, cacheHit: 0.005, output: 0.4 },
  },
  {
    key: 'gpt-5-pro',
    name: 'GPT-5 Pro',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 15, cacheHit: 0, output: 120 },
  },
  {
    key: 'gpt-5.1',
    name: 'GPT-5.1',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.125, output: 10 },
  },
  {
    key: 'gpt-5.2',
    name: 'GPT-5.2',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.75, cacheHit: 0.175, output: 14 },
  },
  {
    key: 'gpt-5.2-pro',
    name: 'GPT-5.2 Pro',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 21, cacheHit: 0, output: 168 },
  },
  {
    key: 'gpt-5.3-codex',
    name: 'GPT-5.3 Codex',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.75, cacheHit: 0.175, output: 14 },
  },
  {
    key: 'gpt-5.3-codex-spark',
    name: 'GPT-5.3 Codex Spark',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.75, cacheHit: 0.175, output: 14 },
  },
  {
    key: 'gpt-5.4',
    name: 'GPT-5.4',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 2.5, cacheHit: 0.25, output: 15 },
  },
  {
    key: 'gpt-5.4-mini',
    name: 'GPT-5.4 mini',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.75, cacheHit: 0.075, output: 4.5 },
  },
  {
    key: 'gpt-5.4-nano',
    name: 'GPT-5.4 nano',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.02, output: 1.25 },
  },
  {
    key: 'gpt-5.4-pro',
    name: 'GPT-5.4 Pro',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 30, cacheHit: 0, output: 180 },
  },
  {
    key: 'gpt-5.5-pro',
    name: 'GPT-5.5 Pro',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 30, cacheHit: 0, output: 180 },
  },
  {
    key: 'gpt-5.6',
    name: 'GPT-5.6',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 4, cacheHit: 0.4, output: 20 },
  },
  {
    key: 'gpt-daybreak-blue-latest',
    name: 'Daybreak Blue',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 4, cacheHit: 0.4, output: 20 },
  },
  {
    key: 'gpt-daybreak-red-latest',
    name: 'Daybreak Red',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 12.5, cacheHit: 1.25, output: 75 },
  },
  {
    key: 'gpt-4.1',
    name: 'GPT-4.1',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 2, cacheHit: 0.5, output: 8 },
  },
  {
    key: 'gpt-4.1-mini',
    name: 'GPT-4.1 mini',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.4, cacheHit: 0.1, output: 1.6 },
  },
  {
    key: 'gpt-4.1-nano',
    name: 'GPT-4.1 nano',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.025, output: 0.4 },
  },
  {
    key: 'o3',
    name: 'o3',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 2, cacheHit: 0.5, output: 8 },
  },
  {
    key: 'o3-mini',
    name: 'o3-mini',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.1, cacheHit: 0.55, output: 4.4 },
  },
  {
    key: 'o3-pro',
    name: 'o3-pro',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 20, cacheHit: 0, output: 80 },
  },
  {
    key: 'o4-mini',
    name: 'o4-mini',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.1, cacheHit: 0.275, output: 4.4 },
  },
  {
    key: 'gpt-realtime-2.1',
    name: 'GPT-Realtime-2.1',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 4, cacheHit: 0.4, output: 24 },
  },

  // OpenAI —— chat-latest 指针档（官方 id 即 chat-latest）。价取 models.dev 目录（实时或宿主预制快照）原生 USD。
  {
    key: 'gpt-5-chat-latest',
    name: 'GPT-5 Chat Latest',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.25, cacheHit: 0, output: 10 },
  },
  {
    key: 'gpt-5.2-chat-latest',
    name: 'GPT-5.2 Chat Latest',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.75, cacheHit: 0, output: 14 },
  },
  {
    key: 'gpt-5.3-chat-latest',
    name: 'GPT-5.3 Chat Latest',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1.75, cacheHit: 0, output: 14 },
  },

  // OpenAI 绘图模型（gpt-image 系列）：由经营业者提供的实付人民币单价——
  // 输入 ¥14 / 缓存读 ¥5.6 / 输出 ¥84 per 1M（两个型号同价）。它们经 4Router 的
  // 绘图通道暴露，models.dev 无同 id 的一手收录，故按实付价直接记 CNY 刊例价。
  // 注意：图像生成目前多为脚本直连 `/v1/images/*`，不经宿主模型层时不会产生账本用量；
  // 收录只保证「若经 DSH 调用则能被计价」，不凭空产生费用。
  {
    key: 'gpt-image-2',
    name: 'GPT Image 2',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'CNY', input: 14, cacheHit: 5.6, output: 84 },
  },
  {
    key: 'gpt-image-2.5-sunburst',
    name: 'GPT Image 2.5 Sunburst',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'CNY', input: 14, cacheHit: 5.6, output: 84 },
  },
  // Google — Gemini 3.x (ai.google.dev/gemini-api/docs/pricing 2026-09).
  // Google does NOT bill by time of day: Standard is the real-time full
  // price, while the Flex tier prices spare-capacity traffic at exactly -50%
  // (1-15 min latency). The estimator treats Standard as the peak band and
  // Flex as the off-peak band, mixed by the configured peak share.
  {
    key: 'gemini-pro',
    name: 'Gemini 3.1 Pro',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: {
      currency: 'USD',
      input: 2,
      cacheHit: 0.2,
      output: 12,
      offPeak: { input: 1, cacheHit: 0.1, output: 6 },
    },
    peakHours: GEMINI_PEAK_HOURS,
    tierSemantics: 'latency',
  },
  {
    key: 'gemini-3.8-flash',
    name: 'Gemini 3.8 Flash',
    provider: 'Google',
    colorVar: 'ds-blue',
    price: {
      currency: 'USD',
      input: 1.5,
      cacheHit: 0.15,
      output: 7.5,
      offPeak: { input: 0.75, cacheHit: 0.075, output: 3.75 },
    },
    // 3.6 / 3.7 / 3.8 Flash 均享官方 introductory 促销（整单 5 折，含 Flex 档），
    // 至 2026-12-31（UTC 收尾 = 北京 2027-01-01 00:00），到期自动恢复刊例价。
    promo: { factor: 0.5, endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0), note: 'introductory 促销至 2026-12-31' },
    peakHours: GEMINI_PEAK_HOURS,
    tierSemantics: 'latency',
  },
  {
    key: 'gemini-3.7-flash',
    name: 'Gemini 3.7 Flash',
    provider: 'Google',
    colorVar: 'dsw-static-blue-300',
    // 与 3.8 Flash 完全同价同促销结构。
    price: {
      currency: 'USD',
      input: 1.5,
      cacheHit: 0.15,
      output: 7.5,
      offPeak: { input: 0.75, cacheHit: 0.075, output: 3.75 },
    },
    promo: { factor: 0.5, endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0), note: 'introductory 促销至 2026-12-31' },
    peakHours: GEMINI_PEAK_HOURS,
    tierSemantics: 'latency',
  },
  {
    key: 'gemini-flash',
    name: 'Gemini 3.6 Flash',
    provider: 'Google',
    colorVar: 'dsw-static-blue-400',
    price: {
      currency: 'USD',
      input: 1.5,
      cacheHit: 0.15,
      output: 7.5,
      offPeak: { input: 0.75, cacheHit: 0.075, output: 3.75 },
    },
    promo: { factor: 0.5, endsAtMs: Date.UTC(2026, 11, 31, 16, 0, 0), note: 'introductory 促销至 2026-12-31' },
    peakHours: GEMINI_PEAK_HOURS,
    tierSemantics: 'latency',
  },

  // Google —— Gemini 当前在售：2.5 代 / 3.x 预览与正式 / 3.5 / 4 代 + 图像与 Deep Research 档。
  // 价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.125, output: 10 },
  },
  {
    key: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.03, output: 2.5 },
  },
  {
    key: 'gemini-2.5-flash-lite',
    name: 'Gemini 2.5 Flash-Lite',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.4 },
  },
  {
    key: 'gemini-3-flash-preview',
    name: 'Gemini 3 Flash Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.5, cacheHit: 0.05, output: 3 },
  },
  {
    key: 'gemini-3.1-pro-preview',
    name: 'Gemini 3.1 Pro Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 12 },
  },
  {
    key: 'gemini-3.1-pro-preview-customtools',
    name: 'Gemini 3.1 Pro Preview (Custom Tools)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 12 },
  },
  {
    key: 'gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.25, cacheHit: 0.025, output: 1.5 },
  },
  {
    key: 'gemini-3.1-flash-lite-preview',
    name: 'Gemini 3.1 Flash Lite Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.25, cacheHit: 0.025, output: 1.5 },
  },
  {
    key: 'gemini-3.5-flash',
    name: 'Gemini 3.5 Flash',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1.5, cacheHit: 0.15, output: 9 },
  },
  {
    key: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash Lite',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.03, output: 2.5 },
  },
  {
    key: 'gemini-4-argon',
    name: 'Gemini 4 Argon',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    // 2026-11-18 发布（官方 id gemini-4-neon）：$3 / $0.15 / $15。
    price: { currency: 'USD', input: 3, cacheHit: 0.15, output: 15 },
  },
  {
    key: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    // 2026-11-12 发布（官方 id gemini-4-hydrogen）：$1.5 / $0.075 / $7.5。
    price: { currency: 'USD', input: 1.5, cacheHit: 0.075, output: 7.5 },
  },
  {
    key: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    // 2026-11-10 发布（官方 id gemini-4-carbon）：$2 / $0.1 / $10。
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gemini-flash-latest',
    name: 'Gemini Flash Latest',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.75, cacheHit: 0.075, output: 3.75 },
  },
  {
    key: 'gemini-flash-lite-latest',
    name: 'Gemini Flash-Lite Latest',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.03, output: 2.5 },
  },
  {
    key: 'deep-research-preview-04-2026',
    name: 'Deep Research Preview (2026-04)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 12 },
  },
  {
    key: 'deep-research-max-preview-04-2026',
    name: 'Deep Research Max Preview (2026-04)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 12 },
  },
  {
    key: 'gemini-2.5-flash-image',
    name: 'Nano Banana (Gemini 2.5 Flash Image)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.075, output: 30 },
  },
  {
    key: 'gemini-3-pro-image-preview',
    name: 'Nano Banana Pro (Gemini 3 Pro Image Preview)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 2, cacheHit: 0, output: 120 },
  },
  {
    key: 'gemini-3.1-flash-image-preview',
    name: 'Nano Banana 2 (Gemini 3.1 Flash Image Preview)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.5, cacheHit: 0, output: 60 },
  },
  {
    key: 'gemini-3.1-flash-lite-image',
    name: 'Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.25, cacheHit: 0, output: 30 },
  },

  // Google —— 补录 live / computer-use 档。价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'gemini-3.1-flash-live-preview',
    name: 'Gemini 3.1 Flash Live Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.75, cacheHit: 0, output: 4.5 },
  },
  {
    key: 'gemini-2.5-computer-use-preview-10-2025',
    name: 'Gemini 2.5 Computer Use Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1.25, cacheHit: 0, output: 10 },
  },

  // xAI — current Grok family (docs.x.ai 2026-09; Grok 4.7 2026-09-21 与 4.6 同价).
  {
    key: 'grok-4.7',
    name: 'Grok 4.7',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'USD', input: 2, cacheHit: 0.5, output: 6 },
  },
  {
    key: 'grok',
    name: 'Grok 4.6',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'USD', input: 2, cacheHit: 0.5, output: 6 },
  },
  {
    key: 'grok-4.5',
    name: 'Grok 4.5',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    // $2 / $0.3 / $6（缓存读按输入 15%）；>200K 加价档 $4 / $0.6 / $12，只记标准档。
    price: { currency: 'USD', input: 2, cacheHit: 0.3, output: 6 },
  },
  {
    key: 'grok-4.3',
    name: 'Grok 4.3',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-500',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.2, output: 2.5 },
  },
  {
    key: 'grok-build-0.1',
    name: 'Grok Build 0.1',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-500',
    // 256K 上下文编码专用（docs.x.ai 2026-09）。
    price: { currency: 'USD', input: 1, cacheHit: 0.2, output: 2 },
  },

  // xAI —— Grok 4.20 系列（推理 / 非推理 / 多智能体三个独立 id，同价）。价取 models.dev
  // 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'grok-4.20-0309-reasoning',
    name: 'Grok 4.20 (Reasoning)',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.2, output: 2.5 },
  },
  {
    key: 'grok-4.20-0309-non-reasoning',
    name: 'Grok 4.20 (Non-Reasoning)',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.2, output: 2.5 },
  },
  {
    key: 'grok-4.20-multi-agent-0309',
    name: 'Grok 4.20 Multi-Agent',
    provider: 'xAI',
    colorVar: 'dsw-static-neutral-bluish-700',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.2, output: 2.5 },
  },

  // Meta — Llama 4 (Together/OpenRouter list rates 2026-08).
  {
    key: 'llama',
    name: 'Llama 4 Maverick',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.05, output: 0.6 },
  },
  {
    key: 'llama-scout',
    name: 'Llama 4 Scout',
    provider: 'Meta',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.025, output: 0.3 },
  },

  // Meta —— Muse 系列（主力 + Contributor 档）。价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'muse-spark-1.3',
    name: 'Muse Spark 1.3',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.15, output: 4.25 },
  },
  {
    key: 'muse-ember-1.0',
    name: 'Muse Ember 1.0',
    provider: 'Meta',
    colorVar: 'ds-red',
    // 2026-11-09 发布（官方 id muse-ember-1.0）：$0.1 / $0.004 / $0.5。
    price: { currency: 'USD', input: 0.1, cacheHit: 0.004, output: 0.5 },
  },
  {
    key: 'muse-spark-1.2',
    name: 'Muse Spark 1.2',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.15, output: 4.25 },
  },
  {
    key: 'muse-spark-1.1',
    name: 'Muse Spark 1.1',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 1.25, cacheHit: 0.15, output: 4.25 },
  },
  {
    key: 'muse-wonder-1.0',
    name: 'Muse Wonder 1.0',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 4, cacheHit: 0.2, output: 20 },
  },
  {
    key: 'muse-spark-1.3-contributor',
    name: 'Muse Spark 1.3 Contributor',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.002, output: 0.2 },
  },
  {
    key: 'muse-spark-1.2-contributor',
    name: 'Muse Spark 1.2 Contributor',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.002, output: 0.2 },
  },

  // Anthropic Claude（platform.claude.com 官方价目 2026-09）/ Mistral / Cohere：
  // models.dev 公开美元价（USD / 每百万 token）。
  {
    key: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 25 },
  },
  {
    key: 'claude-opus-4-7',
    name: 'Claude Opus 4.7',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    // 与 Opus 4.6 / 5 同价目：$5 / $0.5 / $25。
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 25 },
  },
  {
    key: 'claude-opus-4-8',
    name: 'Claude Opus 4.8',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    // 同价目：$5 / $0.5 / $25。
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 25 },
  },
  {
    key: 'claude-sonnet-4-6',
    name: 'Claude Sonnet 4.6',
    provider: 'Anthropic',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'USD', input: 3, cacheHit: 0.3, output: 15 },
  },
  {
    key: 'claude-haiku-4-5',
    name: 'Claude Haiku 4.5',
    provider: 'Anthropic',
    colorVar: 'dsw-static-red-300',
    price: { currency: 'USD', input: 1, cacheHit: 0.1, output: 5 },
  },
  {
    key: 'claude-opus-5',
    name: 'Claude Opus 5',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 25 },
  },
  {
    key: 'claude-sonnet-5',
    name: 'Claude Sonnet 5',
    provider: 'Anthropic',
    colorVar: 'dsw-static-red-400',
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 10 },
  },
  {
    key: 'claude-fable-5-1',
    name: 'Claude Fable 5.1',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    // 2026-09 新旗舰；同期同价发布的 Mythos 5.1（$10 / $0.25 / $50）不单列。
    price: { currency: 'USD', input: 10, cacheHit: 0.25, output: 50 },
  },
  {
    key: 'claude-fable-5-2',
    name: 'Claude Fable 5.2',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    // 2026-11-09 发布（官方 id claude-fable-5-2）：$8 / $0.2 / $40
    // （缓存写入按 Anthropic 规则取输入价 125% = $10）。
    price: { currency: 'USD', input: 8, cacheHit: 0.2, output: 40 },
  },
  {
    key: 'claude-fable-5',
    name: 'Claude Fable 5',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    // Fable 5 与 Fable 5.1 是两个独立 id（models.dev anthropic 分别收录，同刊例
    // $10 / $50）；差别在缓存读：Fable 5 为 $1（输入的 10%），5.1 为 $0.25。
    price: { currency: 'USD', input: 10, cacheHit: 1, output: 50 },
  },
  {
    key: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 4, cacheHit: 0.2, output: 20 },
  },
  {
    key: 'claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    provider: 'Anthropic',
    colorVar: 'dsw-static-red-400',
    // 约 2026-09-28 发布；缓存读官方价存疑（目录 0.2 = 输入 10%，OpenRouter 实时
    // 报 0.1 = 5%，待控制台核实后定）。Haiku 5.5 已于 2026-10-07 上架补录。
    price: { currency: 'USD', input: 2, cacheHit: 0.2, output: 10 },
  },
  {
    key: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    provider: 'Anthropic',
    colorVar: 'dsw-static-red-300',
    // 2026-10-07 发布（官方 id claude-haiku-5.5）：≤100K 标准档 $0.1 / $0.01 / $0.5；
    // 长上下文加价（≥100K 输入 $0.5 / 缓存读 $0.05 / 输出 $2.5）不单列，对齐
    // gpt-6-astra 只记标准档的先例。价源：OpenRouter 实时价（2026-10-08）。
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 },
  },

  // Anthropic —— 4.5 代（4.6/4.7/4.8 已在目录）：官方 id 与点/横杠变体归一到目录键。
  // 价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'claude-opus-4-5',
    name: 'Claude Opus 4.5',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 5, cacheHit: 0.5, output: 25 },
  },
  {
    key: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 3, cacheHit: 0.3, output: 15 },
  },

  {
    key: 'mistral-large-2512',
    name: 'Mistral Large 3',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.5, cacheHit: 0.05, output: 1.5 },
  },
  {
    key: 'mistral-small-2603',
    name: 'Mistral Small 4',
    provider: 'Mistral AI',
    colorVar: 'dsw-static-violet-400',
    price: { currency: 'USD', input: 0.15, cacheHit: 0.015, output: 0.6 },
  },
  {
    key: 'ministral-8b-latest',
    name: 'Ministral 8B',
    provider: 'Mistral AI',
    colorVar: 'dsw-static-violet-300',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.1 },
  },

  // Mistral AI —— 当前在售全系（Large / Medium / Small / Codestral / Devstral / Magistral /
  // Voxtral / Ministral）。价取 models.dev 实时目录（2026-10-23 快照）原生 USD。
  {
    key: 'mistral-large-latest',
    name: 'Mistral Large (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.5, cacheHit: 0.05, output: 1.5 },
  },
  {
    key: 'mistral-large-4',
    name: 'Mistral Large 4',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 1.36, cacheHit: 0.14, output: 4.18 },
  },
  {
    key: 'mistral-medium-latest',
    name: 'Mistral Medium (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 1.5, cacheHit: 0.15, output: 7.5 },
  },
  {
    key: 'mistral-medium-2604',
    name: 'Mistral Medium 3.5',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 1.5, cacheHit: 0.15, output: 7.5 },
  },
  {
    key: 'mistral-medium-2508',
    name: 'Mistral Medium 3.1',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.4, cacheHit: 0, output: 2 },
  },
  {
    key: 'mistral-small-latest',
    name: 'Mistral Small (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.15, cacheHit: 0.015, output: 0.6 },
  },
  {
    key: 'mistral-small-2506',
    name: 'Mistral Small 3.2',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0, output: 0.3 },
  },
  {
    key: 'codestral-latest',
    name: 'Codestral (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.03, output: 0.9 },
  },
  {
    key: 'devstral-latest',
    name: 'Devstral 2 (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.4, cacheHit: 0, output: 2 },
  },
  {
    key: 'devstral-2512',
    name: 'Devstral 2',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.4, cacheHit: 0, output: 2 },
  },
  {
    key: 'devstral-medium-latest',
    name: 'Devstral Medium (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.4, cacheHit: 0, output: 2 },
  },
  {
    key: 'magistral-medium-latest',
    name: 'Magistral Medium (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 2, cacheHit: 0, output: 5 },
  },
  {
    key: 'voxtral-small-latest',
    name: 'Voxtral Small (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0, output: 0.4 },
  },
  {
    key: 'ministral-3b-2512',
    name: 'Ministral 3 3B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.1 },
  },
  {
    key: 'ministral-8b-2512',
    name: 'Ministral 3 8B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.15, cacheHit: 0.015, output: 0.15 },
  },
  {
    key: 'ministral-14b-2512',
    name: 'Ministral 3 14B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.02, output: 0.2 },
  },

  // Mistral AI —— 补录剩余在售档（Magistral / 开放权重 Mistral 与 Mixtral / Pixtral / Nemo）。价取 models.dev 目录（实时或宿主预制快照）原生 USD。
  {
    key: 'magistral-small',
    name: 'Magistral Small',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.5, cacheHit: 0, output: 1.5 },
  },
  {
    key: 'ministral-3b-latest',
    name: 'Ministral 3B (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.1 },
  },
  {
    key: 'voxtral-small-2507',
    name: 'Voxtral Small 2507',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0, output: 0.4 },
  },
  {
    key: 'devstral-small-2507',
    name: 'Devstral Small 2507',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0, output: 0.3 },
  },
  {
    key: 'mistral-medium-2505',
    name: 'Mistral Medium 3',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.4, cacheHit: 0, output: 2 },
  },
  {
    key: 'open-mistral-7b',
    name: 'Open Mistral 7B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.25, cacheHit: 0, output: 0.25 },
  },
  {
    key: 'open-mixtral-8x7b',
    name: 'Open Mixtral 8x7B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.7, cacheHit: 0, output: 0.7 },
  },
  {
    key: 'open-mixtral-8x22b',
    name: 'Open Mixtral 8x22B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 2, cacheHit: 0, output: 6 },
  },
  {
    key: 'pixtral-12b',
    name: 'Pixtral 12B',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.15, cacheHit: 0, output: 0.15 },
  },
  {
    key: 'pixtral-large-latest',
    name: 'Pixtral Large (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 2, cacheHit: 0, output: 6 },
  },
  {
    key: 'mistral-nemo',
    name: 'Mistral Nemo',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.15, cacheHit: 0, output: 0.15 },
  },

  {
    key: 'command-a-03-2025',
    name: 'Command A',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0.25, output: 10 },
  },
  {
    key: 'command-r-08-2024',
    name: 'Command R',
    provider: 'Cohere',
    colorVar: 'dsw-static-cyan-400',
    price: { currency: 'USD', input: 0.15, cacheHit: 0.015, output: 0.6 },
  },

  // Cohere —— 当前在售：Command A 变体 / R+ / R7B / Aya Expanse。价取 models.dev 实时目录
  // （2026-10-23 快照）原生 USD。
  {
    key: 'command-a-plus-05-2026',
    name: 'Command A Plus',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0, output: 10 },
  },
  {
    key: 'command-a-reasoning-08-2025',
    name: 'Command A Reasoning',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0, output: 10 },
  },
  {
    key: 'command-r-plus-08-2024',
    name: 'Command R+',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0, output: 10 },
  },
  {
    key: 'command-r7b-12-2024',
    name: 'Command R7B',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 0.0375, cacheHit: 0, output: 0.15 },
  },
  {
    key: 'c4ai-aya-expanse-32b',
    name: 'Aya Expanse 32B',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 0.5, cacheHit: 0, output: 1.5 },
  },

  // 国产新兴/开源模型：无官方公开价，按家族口径估算 CNY（标记 estimated）。
  {
    key: 'longcat-2.0',
    name: 'LongCat 2.0',
    provider: '美团',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 4, cacheHit: 0.8, output: 16 },
    estimated: true,
  },
  {
    key: 'minicpm-v-4.5',
    name: 'MiniCPM-V 4.5',
    provider: '面壁智能',
    colorVar: 'ds-green',
    price: { currency: 'CNY', input: 1, cacheHit: 0.2, output: 4 },
    estimated: true,
  },
  {
    key: 'ernie-4.5',
    name: 'ERNIE-4.5 300B',
    provider: '百度文心',
    colorVar: 'dsw-static-blue-300',
    price: { currency: 'CNY', input: 2, cacheHit: 0.4, output: 8 },
    estimated: true,
  },
  {
    key: 'dots-3-note-preview',
    name: 'Dots3-Note Preview',
    provider: '小红书',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 2, cacheHit: 0.4, output: 8 },
    estimated: true,
  },
  // 主流厂商缺失/新增模型：国内统一按官方 CNY 价；无公开价的按家族口径估算并标记 estimated。
  {
    key: 'qwen3.7-plus',
    name: 'Qwen3.7 Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-500',
    // 2026-05-26 发布；官方刊例价（元 / 每百万 token，≤256K 档）：输入 ¥2 / 命中 ¥0.4 / 输出 ¥8（256K-1M 档 6 / 1.2 / 24）。
    price: { currency: 'CNY', input: 2, cacheHit: 0.4, output: 8 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶；≤256K 档官方价目，help.aliyun.com 2026-09-20）：
    // 显式缓存创建 ¥2.5 / 命中 ¥0.2；Batch File 长期半价；Batch Chat 与标准价一致。
    extraRows: [
      { label: '显式缓存创建', input: 2.5 },
      { label: '显式缓存命中', input: 0.2 },
      { label: 'Batch File', input: 1, output: 4, note: '长期半价' },
    ],
  },
  {
    key: 'qwen3.7-flash',
    name: 'Qwen3.7 Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    // 2026-07-15 发布；官方刊例价（元 / 每百万 token，≤32K 档）：输入 ¥0.2 / 命中 ¥0.02 / 输出 ¥0.8（32K-256K 档 0.6 / 0.06 / 2.4）。
    price: { currency: 'CNY', input: 0.2, cacheHit: 0.02, output: 0.8 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶；≤32K 档官方价目，help.aliyun.com 2026-09-14）：
    // 显式缓存创建 ¥0.25 / 命中 ¥0.02；Batch File 长期半价；Batch Chat 与标准价一致。
    extraRows: [
      { label: '显式缓存创建', input: 0.25 },
      { label: '显式缓存命中', input: 0.02 },
      { label: 'Batch File', input: 0.1, output: 0.4, note: '长期半价' },
    ],
  },
  {
    key: 'qwen3.6-max',
    name: 'Qwen3.6 Max',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-500',
    // 官方刊例价（元 / 每百万 token，0-128K 档）：输入 ¥9 / 命中 ¥0.9 / 输出 ¥54。
    price: { currency: 'CNY', input: 9, cacheHit: 0.9, output: 54 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶；128K-256K 档为 15/90）：
    // 显式缓存按百炼统一惯例 创建 = 输入价 125%、命中 = 10%；官方未标 Batch 调用。
    extraRows: [
      { label: '显式缓存创建', input: 11.25 },
      { label: '显式缓存命中', input: 0.9 },
    ],
  },
  {
    key: 'qwen3-coder-plus',
    name: 'Qwen3-Coder Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    // 官方刊例价（元 / 每百万 token，0-32K 档）：输入 ¥4 / 命中 ¥0.8 / 输出 ¥16。
    price: { currency: 'CNY', input: 4, cacheHit: 0.8, output: 16 },
    // 附加计价维度（纯展示，估算计费仍走主价三桶；0-32K 档官方价目）：
    // 该模型不支持批量推理，无 Batch 档可列。
    extraRows: [
      { label: '显式缓存创建', input: 5 },
      { label: '显式缓存命中', input: 0.4 },
    ],
  },
  {
    key: 'qwen3-coder',
    name: 'Qwen3-Coder 480B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-300',
    price: { currency: 'CNY', input: 4, cacheHit: 0.8, output: 16 },
    estimated: true,
  },

  // 阿里通义 —— Qwen3.x 在售补充档。CNY 价取 models.dev 的 alibaba-cn 目录（= 官方 CN 价
  // ÷ 汇率），该目录缺项时取 alibaba 目录折算。
  {
    key: 'qwen3-max',
    name: 'Qwen3 Max',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 2.44, cacheHit: 0, output: 9.74 },
  },
  {
    key: 'qwen3.6-flash',
    name: 'Qwen3.6 Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.12, cacheHit: 0.11, output: 6.72 },
  },
  {
    key: 'qwen3.6-plus',
    name: 'Qwen3.6 Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.87, cacheHit: 0.19, output: 11.21 },
  },
  {
    key: 'qwen3.6-27b',
    name: 'Qwen3.6 27B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0, output: 24.44 },
  },
  {
    key: 'qwen3.6-35b-a3b',
    name: 'Qwen3.6 35B-A3B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 2.55, cacheHit: 0, output: 15.28 },
  },
  {
    key: 'qwen3-coder-flash',
    name: 'Qwen3-Coder Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.98, cacheHit: 0.2, output: 3.9 },
  },
  {
    key: 'qwen3-coder-30b-a3b-instruct',
    name: 'Qwen3-Coder 30B-A3B Instruct',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.47, cacheHit: 0, output: 5.85 },
  },
  {
    key: 'qwen3-next-80b-a3b-instruct',
    name: 'Qwen3-Next 80B-A3B Instruct',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.98, cacheHit: 0, output: 3.9 },
  },
  {
    key: 'qwen3-next-80b-a3b-thinking',
    name: 'Qwen3-Next 80B-A3B (Thinking)',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.98, cacheHit: 0, output: 9.74 },
  },
  {
    key: 'qwen3-vl-235b-a22b',
    name: 'Qwen3-VL 235B-A22B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.95, cacheHit: 0, output: 7.79 },
  },
  {
    key: 'qwen3-vl-30b-a3b',
    name: 'Qwen3-VL 30B-A3B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.73, cacheHit: 0, output: 2.93 },
  },
  {
    key: 'qwen3-vl-plus',
    name: 'Qwen3-VL Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.97, cacheHit: 0.19, output: 9.73 },
  },
  {
    key: 'qwen3-omni-flash',
    name: 'Qwen3-Omni Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.75, cacheHit: 0, output: 6.72 },
  },
  {
    key: 'qwen3.8-omni-flash',
    name: 'Qwen3.8 Omni Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.77, cacheHit: 0.095, output: 2.59 },
  },
  {
    key: 'qwen-deep-research',
    name: 'Qwen Deep Research',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 52.57, cacheHit: 0, output: 158.66 },
  },
  {
    key: 'qwq-plus',
    name: 'QwQ Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.56, cacheHit: 0, output: 3.9 },
  },

  {
    key: 'glm-4.5-x',
    name: 'GLM-4.5-X',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 4, cacheHit: 1, output: 16 },
    estimated: true,
  },
  {
    key: 'glm-5',
    name: 'GLM-5',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    // 官方刊例价（元 / 每百万 token，≤32K 档，腾讯云 TokenHub 代销价目 2026-09）：输入 ¥4 / 命中 ¥1 / 输出 ¥18（32K+ 档 6 / 1.5 / 22）。
    // GLM-5 将于 2026-10-09 从 TokenHub 下线；bigmodel 开放平台未见独立按量条目，过渡期日志仍会出现该 id。
    price: { currency: 'CNY', input: 4, cacheHit: 1, output: 18 },
  },
  {
    key: 'glm-5.2-fast',
    name: 'GLM-5.2 Fast',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-300',
    // 阿里百炼代销官方价（元 / 每百万 token，北京档，help.aliyun.com 2026-09-14）：输入 ¥16 / 隐式缓存 ¥4 / 输出 ¥56。
    price: { currency: 'CNY', input: 16, cacheHit: 4, output: 56 },
  },

  // 智谱 AI —— 当前在售补充档（4.5 / 4.5V / 4.6V / 4.7-FlashX）。models.dev 无 -cn 目录，
  // CNY 价 = 官方美元价 × 6.79 折算。
  {
    key: 'glm-4.5',
    name: 'GLM-4.5',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0.75, output: 14.94 },
  },
  {
    key: 'glm-4.5v',
    name: 'GLM-4.5V',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0.75, output: 12.22 },
  },
  {
    key: 'glm-4.6v',
    name: 'GLM-4.6V',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 2.04, cacheHit: 0.34, output: 6.11 },
  },
  {
    key: 'glm-4.7-flashx',
    name: 'GLM-4.7-FlashX',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 0.48, cacheHit: 0.068, output: 2.72 },
  },

  {
    key: 'kimi-k3-fast',
    name: 'Kimi K3 Fast',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-400',
    price: { currency: 'CNY', input: 20, cacheHit: 2, output: 100 },
    estimated: true,
  },
  {
    key: 'kimi-k2.7-code-fast',
    name: 'Kimi K2.7 Code Fast',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-400',
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.3, output: 27 },
    estimated: true,
  },
  {
    key: 'kimi-k2.8-preview',
    name: 'Kimi K2.8 Preview',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-400',
    // 官方按量价（元 / 每百万 token，TokenHub 已上架按量条目 2026-09）：
    // 输入 ¥6.5（未命中）/ ¥1.7（命中）/ 输出 ¥27。
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.7, output: 27 },
  },
  {
    key: 'kimi-k2.6-fast',
    name: 'Kimi K2.6 Fast',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-300',
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.1, output: 27 },
    estimated: true,
  },
  {
    key: 'kimi-k2.6-turbo',
    name: 'Kimi K2.6 Turbo',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-300',
    price: { currency: 'CNY', input: 6.5, cacheHit: 1.1, output: 27 },
    estimated: true,
  },
  {
    key: 'kimi-k2-thinking-turbo',
    name: 'Kimi K2 Thinking Turbo',
    provider: '月之暗面',
    colorVar: 'dsw-static-cyan-300',
    // 官方：输入 ¥8（未命中）/ ¥1（命中）/ 输出 ¥58。
    price: { currency: 'CNY', input: 8, cacheHit: 1, output: 58 },
  },

  // 月之暗面 —— Kimi K2 代补充档。CNY 价取 models.dev 的 moonshotai-cn 目录，
  // 该目录缺项时取 moonshotai 目录折算。
  {
    key: 'kimi-k2.5',
    name: 'Kimi K2.5',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0, output: 20.37 },
  },
  {
    key: 'kimi-k2-thinking',
    name: 'Kimi K2 Thinking',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0, output: 16.98 },
  },
  {
    key: 'kimi-k2-turbo-preview',
    name: 'Kimi K2 Turbo Preview',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 16.3, cacheHit: 0, output: 67.9 },
  },
  {
    key: 'kimi-k2-0711-preview',
    name: 'Kimi K2 0711 Preview',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0, output: 16.98 },
  },
  {
    key: 'kimi-k2-0905-preview',
    name: 'Kimi K2 0905 Preview',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 4.07, cacheHit: 0, output: 16.98 },
  },
  {
    key: 'kimi-k2.7-code-highspeed',
    name: 'Kimi K2.7 Code HighSpeed',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 13.19, cacheHit: 2.64, output: 54.78 },
  },

  {
    key: 'doubao-seed-2.0-code',
    name: 'Doubao Seed-2.0 Code',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 3.2, cacheHit: 0.64, output: 16 },
  },
  {
    key: 'doubao-seed-2.0-lite',
    name: 'Doubao Seed-2.0 Lite',
    provider: '字节豆包',
    colorVar: 'dsw-static-red-300',
    price: { currency: 'CNY', input: 0.6, cacheHit: 0.12, output: 3.6 },
  },

  // 字节豆包 —— 在售补充档（1.8 / 1.6 系）。CNY 价 = models.dev 官方美元价 × 6.79 折算。
  {
    key: 'doubao-seed-1.8',
    name: 'Doubao Seed-1.8',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 0.81, cacheHit: 0.16, output: 8.06 },
  },
  {
    key: 'doubao-seed-1.6-flash',
    name: 'Doubao Seed-1.6 Flash',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 0.15, cacheHit: 0.03, output: 1.51 },
  },
  {
    key: 'doubao-seed-1.6-vision',
    name: 'Doubao Seed-1.6 Vision',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 0.81, cacheHit: 0.16, output: 8.06 },
  },
  {
    key: 'doubao-seed-character',
    name: 'Doubao Seed Character',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 0.81, cacheHit: 0.16, output: 2.02 },
  },

  // 2027-01-01 补录。国内厂商按官方人民币价（每百万 token），分档取标准首档。
  // docs.bigmodel.cn/cn/guide/start/pricing。
  {
    key: 'glm-5.4',
    name: 'GLM-5.4',
    provider: '智谱 AI',
    colorVar: 'dsw-static-blue-400',
    price: { currency: 'CNY', input: 8, cacheHit: 2, output: 28 },
  },
  // platform.kimi.com/docs/pricing/chat，缓存写入取 5 分钟档。
  {
    key: 'kimi-k3.2-flash',
    name: 'Kimi K3.2 Flash',
    provider: '月之暗面',
    colorVar: 'dsw-static-neutral-bluish-600',
    price: { currency: 'CNY', input: 2, cacheHit: 0.04, cacheWrite: 2, output: 8 },
  },
  // platform.minimaxi.com/docs/guides/pricing-paygo。
  {
    key: 'minimax-m4',
    name: 'MiniMax-M4',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 5, cacheHit: 0.3, output: 20 },
  },
  {
    key: 'minimax-m4-highspeed',
    name: 'MiniMax-M4-Highspeed',
    provider: 'MiniMax',
    colorVar: 'ds-amber',
    price: { currency: 'CNY', input: 10, cacheHit: 0.6, output: 40 },
  },
  // platform.stepfun.com/docs/zh/pricing/details。
  {
    key: 'step-5',
    name: 'Step 5',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 7, cacheHit: 0.7, output: 20 },
  },
  {
    key: 'step-1o-turbo-vision',
    name: 'Step 1o Turbo Vision',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 2.5, cacheHit: 0.5, output: 8 },
  },
  {
    key: 'stepaudio-3-chat',
    name: 'StepAudio 3 Chat',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 2.7, cacheHit: 0.7, output: 22 },
  },
  {
    key: 'stepaudio-2.5-chat',
    name: 'StepAudio 2.5 Chat',
    provider: '阶跃星辰',
    colorVar: 'dsw-static-neutral-bluish-400',
    price: { currency: 'CNY', input: 13, cacheHit: 3, output: 32 },
  },
  // www.volcengine.com/docs/82379/1544106，在线推理文本首档。
  {
    key: 'doubao-seed-2.2-turbo',
    name: 'Doubao Seed 2.2 Turbo',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 3, cacheHit: 0.15, output: 15 },
  },
  {
    key: 'coze-2.2-turbo',
    name: 'Coze 2.2 Turbo',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 3, cacheHit: 0.15, output: 15 },
  },
  {
    key: 'doubao-seed-2.0-mini',
    name: 'Doubao Seed 2.0 Mini',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 0.2, cacheHit: 0.04, output: 2 },
  },
  {
    key: 'doubao-seed-translation',
    name: 'Doubao Seed Translation',
    provider: '字节豆包',
    colorVar: 'ds-red',
    price: { currency: 'CNY', input: 1.2, cacheHit: 0, output: 3.6 },
  },
  // help.aliyun.com/zh/model-studio/model-pricing，北京地域文本首档。Qwen4 缓存读写比例取 models.dev alibaba-cn。
  {
    key: 'qwen4-35b-a3b',
    name: 'Qwen4 35B A3B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.4, cacheHit: 0.02, output: 2.4 },
  },
  {
    key: 'qwen3.5-397b-a17b',
    name: 'Qwen3.5 397B A17B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.2, cacheHit: 0, output: 7.2 },
  },
  {
    key: 'qwen3.5-122b-a10b',
    name: 'Qwen3.5 122B A10B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.8, cacheHit: 0, output: 6.4 },
  },
  {
    key: 'qwen3.5-35b-a3b',
    name: 'Qwen3.5 35B A3B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.4, cacheHit: 0, output: 3.2 },
  },
  {
    key: 'qwen3.5-27b',
    name: 'Qwen3.5 27B',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.6, cacheHit: 0, output: 4.8 },
  },
  {
    key: 'qwen3.5-omni-flash',
    name: 'Qwen3.5 Omni Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 2.2, cacheHit: 0, output: 13.3 },
  },
  {
    key: 'qwen3.5-omni-plus',
    name: 'Qwen3.5 Omni Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 7, cacheHit: 0, output: 40 },
  },
  {
    key: 'qwen-doc-turbo',
    name: 'Qwen Doc Turbo',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.6, cacheHit: 0, output: 1 },
  },
  {
    key: 'qwen-long',
    name: 'Qwen Long',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.5, cacheHit: 0, output: 2 },
  },
  {
    key: 'qwen-vl-ocr',
    name: 'Qwen VL OCR',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.3, cacheHit: 0, output: 0.5 },
  },
  {
    key: 'qwen-mt-plus',
    name: 'Qwen MT Plus',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 1.8, cacheHit: 0, output: 5.4 },
  },
  {
    key: 'qwen-mt-flash',
    name: 'Qwen MT Flash',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.7, cacheHit: 0, output: 1.95 },
  },
  {
    key: 'qwen-mt-lite',
    name: 'Qwen MT Lite',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.6, cacheHit: 0, output: 1.6 },
  },
  {
    key: 'tongyi-intent-detect-v3',
    name: 'Tongyi Intent Detect V3',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.4, cacheHit: 0, output: 1 },
  },
  {
    key: 'qwen-plus-character',
    name: 'Qwen Plus Character',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.8, cacheHit: 0.16, output: 2 },
  },
  {
    key: 'qwen-flash-character',
    name: 'Qwen Flash Character',
    provider: '阿里通义',
    colorVar: 'dsw-static-orange-400',
    price: { currency: 'CNY', input: 0.25, cacheHit: 0.05, output: 1.5 },
  },

  // 2027-01-01 models.dev 一手厂商目录，USD / 每百万 token，标准档。
  {
    key: 'claude-opus-5-6',
    name: 'Claude Opus 5.6',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 4, cacheHit: 0.2, output: 20 },
  },
  {
    key: 'claude-sonnet-5-6',
    name: 'Claude Sonnet 5.6',
    provider: 'Anthropic',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 2, cacheHit: 0.1, output: 10 },
  },
  {
    key: 'gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 8, cacheHit: 0.4, output: 40 },
  },
  {
    key: 'gpt-6.3-astra-healthcare',
    name: 'GPT-6.3 Astra Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 8, cacheHit: 0.4, output: 40 },
  },
  {
    key: 'gpt-6.1-terra-healthcare',
    name: 'GPT-6.1 Terra Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 1, cacheHit: 0.05, output: 5 },
  },
  {
    key: 'gpt-6-luna-healthcare',
    name: 'GPT-6 Luna Healthcare',
    provider: 'OpenAI',
    colorVar: 'ds-green',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 },
  },
  {
    key: 'gemini-helium',
    name: 'Gemini Helium',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1.5, cacheHit: 0.075, output: 7.5 },
  },
  {
    key: 'gemini-3.5-live-translate-preview',
    name: 'Gemini 3.5 Live Translate Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 3.5, cacheHit: 0, output: 21 },
  },
  {
    key: 'gemini-3.1-flash-tts-preview',
    name: 'Gemini 3.1 Flash TTS Preview',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1, cacheHit: 0, output: 20 },
  },
  {
    key: 'gemini-2.5-flash-preview-tts',
    name: 'Gemini 2.5 Flash Preview TTS',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 0.5, cacheHit: 0, output: 10 },
  },
  {
    key: 'gemini-2.5-pro-preview-tts',
    name: 'Gemini 2.5 Pro Preview TTS',
    provider: 'Google',
    colorVar: 'dsw-static-blue-600',
    price: { currency: 'USD', input: 1, cacheHit: 0, output: 20 },
  },
  {
    key: 'muse-ember-1.1',
    name: 'Muse Ember 1.1',
    provider: 'Meta',
    colorVar: 'ds-red',
    price: { currency: 'USD', input: 0.07, cacheHit: 0.002, output: 0.35 },
  },
  {
    key: 'mistral-5-flash',
    name: 'Mistral 5 Flash',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.21, cacheHit: 0.025, output: 0.6 },
  },
  {
    key: 'mistral-5-nano',
    name: 'Mistral 5 Nano',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.105, cacheHit: 0.0125, output: 0.3 },
  },
  {
    key: 'ministral-14b-latest',
    name: 'Ministral 3 14B (latest)',
    provider: 'Mistral AI',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.02, output: 0.2 },
  },
  {
    key: 'solar-mini-4-5',
    name: 'Solar Mini 4.5',
    provider: 'Upstage',
    colorVar: 'ds-amber',
    price: { currency: 'USD', input: 0.03, cacheHit: 0.003, output: 0.12 },
  },
  {
    key: 'solar-mini4',
    name: 'Solar Mini 4',
    provider: 'Upstage',
    colorVar: 'ds-amber',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.4 },
  },
  {
    key: 'solar-pro4',
    name: 'Solar Pro 4',
    provider: 'Upstage',
    colorVar: 'ds-amber',
    price: { currency: 'USD', input: 0.3, cacheHit: 0.06, output: 1.2 },
  },
  {
    key: 'subq-savant-1.4',
    name: 'SubQ Savant 1.4',
    provider: 'SubQ',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 },
  },
  {
    key: 'subq-savant-1.5',
    name: 'SubQ Savant 1.5',
    provider: 'SubQ',
    colorVar: 'ds-violet',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.5 },
  },
  {
    key: 'mercury-3',
    name: 'Mercury 3',
    provider: 'Inception',
    colorVar: 'ds-blue',
    price: { currency: 'USD', input: 0.1, cacheHit: 0.01, output: 0.35 },
  },
  {
    key: 'mercury-2.5',
    name: 'Mercury 2.5',
    provider: 'Inception',
    colorVar: 'ds-blue',
    price: { currency: 'USD', input: 0.2, cacheHit: 0.02, output: 0.75 },
  },
  {
    key: 'mercury-2',
    name: 'Mercury 2',
    provider: 'Inception',
    colorVar: 'ds-blue',
    price: { currency: 'USD', input: 0.25, cacheHit: 0.025, output: 0.75 },
  },
  {
    key: 'mercury-edit-2',
    name: 'Mercury Edit 2',
    provider: 'Inception',
    colorVar: 'ds-blue',
    price: { currency: 'USD', input: 0.25, cacheHit: 0.025, output: 0.75 },
  },
  {
    key: 'command-a-translate-08-2025',
    name: 'Command A Translate',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0, output: 10 },
  },
  {
    key: 'command-r7b-arabic-02-2025',
    name: 'Command R7B Arabic',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 0.0375, cacheHit: 0, output: 0.15 },
  },
  {
    key: 'command-a-vision-07-2025',
    name: 'Command A Vision',
    provider: 'Cohere',
    colorVar: 'ds-cyan',
    price: { currency: 'USD', input: 2.5, cacheHit: 0, output: 10 },
  },

  {
    key: 'other',
    name: '其他模型',
    provider: 'Custom',
    colorVar: 'dsw-static-neutral-bluish-500',
    // Fallback for any stats key absent from the catalog: unknown models carry no price.
    // 未知模型不估算费用：价格全部为 0，费率表显示「—」，计费引擎产出 0。
    price: { currency: 'CNY', input: 0, cacheHit: 0, cacheMiss: 0, output: 0 },
  },
]

/**
 * 内置计费目录（导出态）：在原始条目上派生缓存写入单价（issue #123），
 * 使「缓存写入」成为独立计价维度——厂商对写入缓存单独计价时（OpenAI/
 * Anthropic/百炼），缓存写入 token 不再按普通输入价估算。
 */
export const BUILTIN_MODEL_CATALOG: readonly ModelEntry[] = RAW_MODEL_CATALOG.map(withCacheWritePrice)

/**
 * 真实 provider model id → 计费目录键（`MODEL_CATALOG[].key`）的映射。未知 id
 * 原样保留并落回 `other`（未知模型不估算费用）。聚合层（aggregate.ts）在折叠时
 * 用同一张表把日志里的 model id 归并为目录键，客户端渲染（`modelOf`）也按它
 * 解析，两侧共用一份映射，避免同一模型两侧不一致导致「未收录」。
 */
export const BUILTIN_MODEL_KEY_ALIASES: Readonly<Record<string, string>> = {
  'claude-opus-4-5-20251101': 'claude-opus-4-5',
  'claude-sonnet-4-5-20250929': 'claude-sonnet-4-5',
  'gemini-3.6-flash': 'gemini-flash',
  'gemini-3-6-flash': 'gemini-flash',
  'gemini-pro-latest': 'gemini-pro',
  'gemini-3-pro-image': 'gemini-3-pro-image-preview',
  'gemini-3.1-flash-image': 'gemini-3.1-flash-image-preview',
  'qwen3.5-plus': 'qwen-plus',
  'qwen3.5-flash': 'qwen-flash',
  'qwen3-vl-235b-a22b-instruct': 'qwen3-vl-235b-a22b',
  'kimi-k2.7-code': 'kimi',
  'doubao-seed-2.0-pro': 'doubao',
  'doubao-seed-2-0-pro': 'doubao',
  'doubao-seed-1.6': 'doubao-1.6',
  'doubao-seed-1-8': 'doubao-seed-1.8',
  'doubao-seed-1-6-flash': 'doubao-seed-1.6-flash',
  'doubao-seed-1-6-vision': 'doubao-seed-1.6-vision',
  'zai-glm-5-2': 'glm',
  'zai-glm-5-3': 'glm-5.3',
  'zai-glm-5-3-flash': 'glm-5.3-flash',
  'deepseek-v4-flash': 'flash',
  'deepseek-v4-flash-vision-exp': 'flash-vision-exp',
  // V4.1 Flash 正式版 id（官方公告 2026-09-10 前后发布）：计费同 flash 系时间线。
  'deepseek-v4.1-flash': 'flash',
  // 裸 V4.1 代名（issue #125）：中转站有时把模型写成 `deepseek v4.1`（代名不带
  // 档位后缀），归一到 flash。DeepSeek 的 V4.1 代就是 V4.1 Flash（官方价目页
  // 规范名 deepseek-flash，目录键 flash）——models.dev 的 deepseek 厂商条目里也
  // 没有独立的 V4.1，故按 V4.1 Flash 价与峰谷时间线计。
  // 说明：issue #125 报告者的真实 id 是 `cn:deepseek-v4.1-flash`（带路由前缀 +
  // 档位后缀），那条由「冒号分段归一」单独解决（剥前缀即上面的
  // `deepseek-v4.1-flash`）；本键是为「代名不带档位」的写法补的归一。
  'deepseek-v4.1': 'flash',
  // V4.1 Flash 限时内测端点（expires-on-0910，09-10 过期）：内测价 = flash 同价，
  // 收录它让存量账单的内测用量按 flash 时间线正确归并计费（issue #40 反馈）。
  'deepseek-v4.1-flash-expires-on-0910': 'flash',
  // 官方价目页 09-10 更新后的新规范名 deepseek-flash（模型版本 V4.1-Flash，
  // 含图像理解——vision 并入 flash 主线）：计费同 flash 时间线。
  'deepseek-flash': 'flash',
  // V4.1-Flash-1017（宿主 0.2.1-rc.2 起适配的 2026-10-17 快照版）：官方公告
  // 明确按 Flash 价计费、无新调价节点（旧 v4-flash 名请求也由它服务），
  // 归一 flash 键沿用现行价与峰谷时间线。
  'deepseek-v4.1-flash-1017': 'flash',
  // 中转站厂商前缀形态（CommandCode 等 OpenRouter 式 `deepseek/<id>` 命名，
  // issue #91）：上游 id 不改写，仅加命名空间前缀，归一到既有键按官方价计。
  'deepseek/deepseek-v4.1-flash': 'flash',
  'deepseek/deepseek-v4.1-flash-1017': 'flash',
  'deepseek/deepseek-flash': 'flash',
  'deepseek/deepseek-v4-pro': 'pro',
  'deepseek-v4-pro': 'pro',
  'glm-5.2': 'glm',
  // 智谱 GLM 其余按量变体：独立目录键（点/横杠/大小写变体归一）。
  'glm-4.5-air': 'glm-4.5-air',
  'glm-4.5air': 'glm-4.5-air',
  'glm-4.7': 'glm-4.7',
  'glm-5-turbo': 'glm-5-turbo',
  'glm-5.1': 'glm-5.1',
  'glm-5.3-flash': 'glm-5.3-flash',
  'glm-5.3-flashx': 'glm-5.3-flashx',
  'glm-5.3-flash-x': 'glm-5.3-flashx',
  'glm-5v-turbo': 'glm-5v-turbo',
  'glm-5v.1': 'glm-5v-turbo',
  // Mistral 同一模型的 id 变体（宿主预制快照里 Medium 3.5 = Medium 3.5 档；Nemo 另有开放权重别名形态）。
  'mistral-medium-3.5': 'mistral-medium-2604',
  'open-mistral-nemo': 'mistral-nemo',
  // Anthropic Claude / Mistral / Cohere：id 变体归一（点/横杠/短名）。
  'claude-opus-4-6': 'claude-opus-4-6',
  'claude-opus-4.6': 'claude-opus-4-6',
  'claude-sonnet-4-6': 'claude-sonnet-4-6',
  'claude-sonnet-4.6': 'claude-sonnet-4-6',
  'claude-haiku-4-5': 'claude-haiku-4-5',
  'claude-haiku-4.5': 'claude-haiku-4-5',
  'claude-opus-5': 'claude-opus-5',
  'claude-sonnet-5': 'claude-sonnet-5',
  // Claude 5.x 新模型（2026-09）：点/横杠/短名变体归一。
  'claude-fable-5-1': 'claude-fable-5-1',
  'claude-fable-5.1': 'claude-fable-5-1',
  'claude-fable': 'claude-fable-5-1',
  // Mythos 5.1 与 Fable 5.1 同价发布（fable 条目注释「不单列」），归一到 fable 键计价。
  'claude-mythos-5-1': 'claude-fable-5-1',
  'claude-mythos-5.1': 'claude-fable-5-1',
  // Claude Haiku 5.5（2026-10-07 发布）：官方 id 与点号变体归一。
  'claude-haiku-5-5': 'claude-haiku-5-5',
  'claude-haiku-5.5': 'claude-haiku-5-5',
  'claude-opus-5-5': 'claude-opus-5-5',
  'claude-opus-5.5': 'claude-opus-5-5',
  'claude-sonnet-5-5': 'claude-sonnet-5-5',
  'claude-sonnet-5.5': 'claude-sonnet-5-5',
  // Claude Opus 4.7 / 4.8：与 4.6 / 5 同价目，官方 id 与目录键一致（点/横杠变体归一）。
  'claude-opus-4-7': 'claude-opus-4-7',
  'claude-opus-4.7': 'claude-opus-4-7',
  'claude-opus-4-8': 'claude-opus-4-8',
  'claude-opus-4.8': 'claude-opus-4-8',
  // Claude Fable 5：与 Fable 5.1 是两个独立 id（缓存读 $1 vs $0.25），独立目录键。
  'claude-fable-5': 'claude-fable-5',
  // Anthropic 的带日期快照 id（API versioned id，网关原样透传）：等价于无日期别名。
  'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
  'mistral-large-2512': 'mistral-large-2512',
  'mistral-large-3': 'mistral-large-2512',
  'mistral-small-2603': 'mistral-small-2603',
  'mistral-small-4': 'mistral-small-2603',
  'ministral-8b-latest': 'ministral-8b-latest',
  'ministral-8b': 'ministral-8b-latest',
  'command-a-03-2025': 'command-a-03-2025',
  'command-a': 'command-a-03-2025',
  'command-r-08-2024': 'command-r-08-2024',
  'command-r': 'command-r-08-2024',
  // 国产新兴/开源模型 id 变体。
  // 腾讯混元 TokenHub 短 id（控制台/网关常用形态；价格口径 = hunyuan 条目）。
  'hy3': 'hunyuan',
  // Hy4 正式版（2026-11-03）与 Hy4 preview（2026-08-28）各自独立目录键：
  // 官方 id 分别是 `hy4` / `hy4-preview`，短名与带前缀形态归一到对应键。
  'hy4': 'hunyuan-hy4',
  'hunyuan-hy4': 'hunyuan-hy4',
  'hy4-preview': 'hunyuan-hy4-preview',
  'hunyuan-hy4-preview': 'hunyuan-hy4-preview',
  // Hy4 flash（2026-11-16 上架）：官方 id `hy4-flash`，与 Hy4 / Hy4 preview 各自
  // 独立目录键——同族不同模型各记各的价与折扣窗口。
  'hy4-flash': 'hunyuan-hy4-flash',
  'hunyuan-hy4-flash': 'hunyuan-hy4-flash',
  'longcat-2.0': 'longcat-2.0',
  'longcat-2': 'longcat-2.0',
  'minicpm-v-4.5': 'minicpm-v-4.5',
  'minicpm-v-4.5-thinking': 'minicpm-v-4.5',
  'ernie-4.5': 'ernie-4.5',
  'ernie-4.5-300b': 'ernie-4.5',
  'dots-3-note-preview': 'dots-3-note-preview',
  'dots-3-note': 'dots-3-note-preview',
  'dots3-note-preview': 'dots-3-note-preview',
  'rednote-dots3': 'dots-3-note-preview',
  // 字节豆包新模型 id 变体（点/横杠/短名）。
  'doubao-seed-evolving': 'doubao-seed-evolving',
  'doubao-seed-evolve': 'doubao-seed-evolving',
  'doubao-seed-2.1-pro': 'doubao-seed-2.1-pro',
  'doubao-seed-2.1-pro-290000': 'doubao-seed-2.1-pro',
  'doubao-seed-2.1-turbo': 'doubao-seed-2.1-turbo',
  'doubao-seed-2-1-turbo': 'doubao-seed-2.1-turbo',
  'doubao-seed-2.1-lite': 'doubao-seed-2.1-lite',
  'doubao-seed-2-1-lite': 'doubao-seed-2.1-lite',
  'qwen3.8-max': 'qwen-3.8-max',
  'qwen3.8-flash': 'qwen-3.8-flash',
  'qwen3.8-27b': 'qwen-3.8-27b',
  'qwen-3.8-27b': 'qwen-3.8-27b',
  'qwen3.7-max': 'qwen-max',
  // 主流缺失/新增模型别名（点/横杠/短名）。
  'qwen3.6-max': 'qwen3.6-max',
  'qwen3.6-max-preview': 'qwen3.6-max',
  'qwen3-coder-plus': 'qwen3-coder-plus',
  'qwen3-coder': 'qwen3-coder',
  'qwen3-coder-480b': 'qwen3-coder',
  'glm-4.5-x': 'glm-4.5-x',
  'glm-4.5x': 'glm-4.5-x',
  'glm-5.2-fast': 'glm-5.2-fast',
  'glm-5.2f': 'glm-5.2-fast',
  'kimi-k3-fast': 'kimi-k3-fast',
  'kimi-k3f': 'kimi-k3-fast',
  // Kimi Code 订阅通道的模型 ID 固定为 kimi-for-coding：2026-09-11 起该 ID
  // 背后是 K2.8 Preview（此前是 K2.7 Code），日志里只会出现这个 ID。
  'kimi-for-coding': 'kimi-k2.8-preview',
  'kimi-k2.7-code-fast': 'kimi-k2.7-code-fast',
  'kimi-k2.7-code-f': 'kimi-k2.7-code-fast',
  'kimi-k2.6-fast': 'kimi-k2.6-fast',
  'kimi-k2.6-turbo': 'kimi-k2.6-turbo',
  'kimi-k2-thinking-turbo': 'kimi-k2-thinking-turbo',
  'doubao-seed-2.0-code': 'doubao-seed-2.0-code',
  'doubao-seed-2-0-code': 'doubao-seed-2.0-code',
  'doubao-seed-2.0-lite': 'doubao-seed-2.0-lite',
  'doubao-seed-2-0-lite': 'doubao-seed-2.0-lite',
  'qwen-max': 'qwen-max',
  'hunyuan-t1': 'hunyuan-t1',
  'step-3.7-flash': 'step',
  'seed-2.0-mini': 'doubao-mini',
  // 月之暗面 Kimi：coding plan 通道的 model id 是短名 k3。
  'k3': 'kimi-k3',
  'kimi-k3': 'kimi-k3',
  // Kimi K3.1 系列（2026-10-24 发布）：按量通道用长名，Kimi Code 订阅通道用短名
  // （k3.1-pro / k3.1-pro-highspeed / k3-256k），两种形态都归一化到同一目录键。
  'kimi-k3.1-pro': 'kimi-k3.1-pro',
  'kimi-k3.1-pro-highspeed': 'kimi-k3.1-pro-highspeed',
  'k3.2-flash': 'kimi-k3.2-flash',
  'k3.1-pro': 'kimi-k3.1-pro',
  'k3.1-pro-highspeed': 'kimi-k3.1-pro-highspeed',
  // K3-256K：Kimi Code 通道的 K3 上下文档（同模型，订阅通道计 0 费）。
  'k3-256k': 'kimi-k3',
  // Kimi K2.8 Preview：会员侧预览模型，日志里的 id 形态因通道而异，统一归一化。
  'kimi-k2.8-preview': 'kimi-k2.8-preview',
  'kimi-k2.8': 'kimi-k2.8-preview',
  'kimi-k2-8-preview': 'kimi-k2.8-preview',
  'kimi-k2-8': 'kimi-k2.8-preview',
  'k2.8-preview': 'kimi-k2.8-preview',
  'k2.8': 'kimi-k2.8-preview',
  // MiniMax：官方 OpenAI 兼容 id 为 `MiniMax-M3`（目录键 `minimax`）。日志里大小写/型号后缀
  // 各异，统一归一化到目录键，避免「厂商计费与订阅」把 MiniMax-M3 标成未收录。
  'minimax-m1': 'minimax',
  'minimax-m2': 'minimax',
  'minimax-m3': 'minimax',
  // MiniMax-M2.7 / M2.7-highspeed：按量通道的独立目录键（点/横杠/大小写变体归一）。
  'minimax-m2.7': 'minimax-m2.7',
  'minimax-m2.7-highspeed': 'minimax-m2.7-highspeed',
  'minimax-m2.7-high-speed': 'minimax-m2.7-highspeed',
  'minimax-m2-7': 'minimax-m2.7',
  'minimax-m2-7-highspeed': 'minimax-m2.7-highspeed',
  'minimax-m2-7-high-speed': 'minimax-m2.7-highspeed',
  // MiniMax-M3.1 Flash：2026-10-19 正式版，官方 id 即目录键（点/横杠变体归一，issue #97）。
  'minimax-m3.1-flash': 'minimax-m3.1-flash',
  'minimax-m3-1-flash': 'minimax-m3.1-flash',
  // Preview 旧 id：保留独立条目（历史日志按事件时点的 M3 口径计价，issue #97）。
  'minimax-m3.1-flash-preview': 'minimax-m3.1-flash-preview',
  'minimax-m3-1-flash-preview': 'minimax-m3.1-flash-preview',
  // 云知声 U2 系列：官方 id 即目录键，收录即覆盖归一（issue #86）。
  'u2-flash': 'u2-flash',
  'u2': 'u2',
  'u2-med': 'u2-med',
  // OpenAI GPT-6 Astra：官方 id 为 `gpt-6-astra`（2026-09-03 发布），短名形态一并归一。
  'gpt-6': 'gpt-6-astra',
  'gpt-6-astra': 'gpt-6-astra',
  // GPT-6 Sol / Luna（2026-09-22 发布）：官方 id 与目录键一致，收录即覆盖归一。
  'gpt-6-sol': 'gpt-6-sol',
  'gpt-6-luna': 'gpt-6-luna',
  // GPT-5.5 / GPT-6.1 Sol：官方 id 与目录键一致（点/横杠变体归一）。
  'gpt-5.5': 'gpt-5.5',
  'gpt-6.1-sol': 'gpt-6.1-sol',
  'gpt-6-1-sol': 'gpt-6.1-sol',
  // Google Gemini 3.7 / 3.8 Flash：点/横杠变体归一。
  'gemini-3.8-flash': 'gemini-3.8-flash',
  'gemini-3-8-flash': 'gemini-3.8-flash',
  'gemini-3.7-flash': 'gemini-3.7-flash',
  'gemini-3-7-flash': 'gemini-3.7-flash',
  // xAI Grok Build：短名归一。
  'grok-build-0.1': 'grok-build-0.1',
  'grok-build': 'grok-build-0.1',
  // xAI Grok 4.5 / 4.6：4.6 的目录键为 `grok`（该条目 name 即「Grok 4.6」），
  // 日志里以带版本号的 id 出现，须别名归一到既有键，否则落「未收录」；
  // 4.5 为独立目录键（缓存读 $0.3，与 4.6 的 $0.5 不同）。
  'grok-4.5': 'grok-4.5',
  'grok-4-5': 'grok-4.5',
  'grok-4.6': 'grok',
  'grok-4-6': 'grok',
  // OpenAI 绘图模型：官方 id 即目录键，点/横杠变体一并归一。
  'gpt-image-2': 'gpt-image-2',
  'gpt-image-2.5-sunburst': 'gpt-image-2.5-sunburst',
  'gpt-image-2-5-sunburst': 'gpt-image-2.5-sunburst',
  // ── 目录扩容批 2026-11-25（近两周一手厂商新模型）─────────────────────────
  // 官方 id 与目录键一致，逐条显式列出：别名表是人读的映射，改键时不会漏。
  // 中转站/聚合站的带厂商前缀写法（openai/…、google/…、z-ai/…）由派生候选
  // 剥前缀后命中，无需另列。
  'qwen4-max': 'qwen4-max',
  'gpt-6.2-sol': 'gpt-6.2-sol',
  'gpt-6.2-astra': 'gpt-6.2-astra',
  'gpt-6.2-astra-healthcare': 'gpt-6.2-astra-healthcare',
  'gpt-6-astra-healthcare': 'gpt-6-astra-healthcare',
  'gpt-6.2-sol-healthcare': 'gpt-6.2-sol-healthcare',
  'gpt-6.1-sol-healthcare': 'gpt-6.1-sol-healthcare',
  'gemini-4-neon': 'gemini-4-neon',
  'gemini-4-hydrogen': 'gemini-4-hydrogen',
  'gemini-4-carbon': 'gemini-4-carbon',
  'claude-fable-5-2': 'claude-fable-5-2',
  'glm-5.3-flashx-legal': 'glm-5.3-flashx-legal',
  'muse-ember-1.0': 'muse-ember-1.0',
}
