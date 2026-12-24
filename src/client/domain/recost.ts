/**
 * 用户自定义单价显示重估：聚合发生在宿主进程（按内置目录计价），用户价只在
 * 客户端显示层生效。对 byDayModels（day×model 完整二维）中命中用户价的模型
 * 逐格平价重算 cost，并派生 byDay / byModel / total 的 cost；byTurn（每轮明细）
 * 逐行按同一规则重估（issue #157：输入框旁的即时代费条与仪表盘逐轮图共用）。
 * bySession / bySite / byTier 保持宿主原值——会话明细列表不带 token 桶，口径
 * 差异在设置面板注明；单个会话的累计另走单会话切片（{@link recostSliceCost}）。
 * 导出供测试：纯函数。
 */

import {
  DEFAULT_PEAK_SHARE,
  getRateInfo,
  getUserPrices,
  userOriginPriceEntriesOf,
  userPriceEntryOf,
  computeCost,
  modelOf,
  type TokenUsageBuckets,
} from '../pricing.ts'
import { hasTokenUsage, storedNonTokenCost } from '../../search-cost.ts'
import { siteKeyParts } from '../../pricing-shared.ts'
import type { UsageSlice, UsageStats } from './types.ts'

/** 一格 token 桶里重估用到的三个维度（byDayModels / byTurn / 单会话切片的桶都满足）。 */
interface RecostCell {
  cacheHit: number
  cacheMiss: number
  output: number
}

/** 重估用的用户价条目（含可选低谷档与来源绑定）。 */
type RecostPrice = NonNullable<ReturnType<typeof userPriceEntryOf>>

/**
 * 一格 token 桶按用户价折算费用（人民币元）：用户价 = 用户填的实付单价（促销不
 * 叠加）；USD 计价按当前汇率折算。
 * @param price - 命中的用户价；undefined 时原样回落。
 * @param cell - 该格的 token 桶。
 * @param fallback - 没有用户价时保留的宿主原值。
 * @param rate - 当前汇率（USD → CNY）。
 * @param tier - 该格已知的档位（每轮明细带 `scheduleTier`）：`peak` 用标准价、
 *  `offPeak` 用低谷价；缺省（格内混档、无逐笔时刻）按 {@link DEFAULT_PEAK_SHARE} 混合。
 * @returns 该格重估后的费用。
 */
function costFromPrice(
  price: RecostPrice | undefined,
  cell: RecostCell,
  fallback: number,
  rate: number,
  tier?: 'peak' | 'offPeak',
): number {
  if (price === undefined) return fallback
  const hit = Math.min(cell.cacheHit, cell.cacheMiss + cell.cacheHit)
  const flat = (band: { input: number; cacheHit: number; output: number }): number => {
    const raw = (cell.cacheMiss * band.input + hit * band.cacheHit + cell.output * band.output) / 1_000_000
    return price.currency === 'USD' ? raw * rate : raw
  }
  // 用户价带低谷档：峰/谷两档按固定比例混合（格内无时刻，与宿主逐笔分档口径近似）；
  // 档位已知时直接取对应档。
  if (price.offPeak === undefined) return flat(price)
  if (tier === 'peak') return flat(price)
  if (tier === 'offPeak') return flat(price.offPeak)
  return flat(price) * DEFAULT_PEAK_SHARE + flat(price.offPeak) * (1 - DEFAULT_PEAK_SHARE)
}

/**
 * 不带来源信息的桶（每轮明细、没有三维数据的 day×model 格）该用哪条用户价：
 * 默认价优先；没有默认价且恰好只配了一条来源价时用它（`soleSource` 标记「按来源
 * 估算」）。配了多条来源价又没有默认价时不猜——保持宿主原值。
 * @param key - 模型目录键。
 */
function priceWithoutSite(key: string): { price: RecostPrice | undefined; soleSource: boolean } {
  const defaultPrice = userPriceEntryOf(key)
  if (defaultPrice !== undefined) return { price: defaultPrice, soleSource: false }
  const sources = userOriginPriceEntriesOf(key)
  return sources.length === 1 ? { price: sources[0], soleSource: true } : { price: undefined, soleSource: false }
}

/** 每轮明细里重估用到的字段（`byTurn` 行的子集）。 */
export interface TurnCostInput extends RecostCell {
  /** 归因模型键。 */
  model: string
  /** 宿主按内置目录算出的该轮费用（回落值）。 */
  cost: number
  /** 该轮的峰谷档（服务端逐调用判档后写入）；旧快照缺省。 */
  scheduleTier?: 'peak' | 'offPeak'
}

/**
 * 一轮明细按用户价重估（issue #157）：输入框旁的即时代费条「本轮」与仪表盘逐轮图
 * 共用——两处不许各算一套。每轮行不带来源，按「默认价 → 唯一来源价」取价；该轮
 * 已判出的档位直接选对应价（比格内混合更准）。没有命中用户价、订阅通道的调用
 * （不计费）、或行缺 token 字段（旧快照）时原样返回。导出供测试：纯函数。
 * @param turn - 每轮明细行。
 * @param plan - 该轮的模型本期是否全部走订阅通道（`byModel[key].plan`）。
 * @returns 重估后的行（费用变了才是新对象）。
 */
export function repriceTurnCost<T extends TurnCostInput>(turn: T, plan = false): T {
  if (plan) return turn
  // 旧快照的轮行可能不带模型键 / token 字段：查价会抛错或算出 NaN，原样回落。
  if (typeof turn.model !== 'string' || turn.model === '') return turn
  if (![turn.cacheHit, turn.cacheMiss, turn.output, turn.cost].every(Number.isFinite)) return turn
  const { price } = priceWithoutSite(turn.model)
  if (price === undefined) return turn
  const cost = costFromPrice(price, turn, turn.cost, getRateInfo().rate, turn.scheduleTier)
  return cost === turn.cost ? turn : { ...turn, cost }
}

/**
 * 单会话用量切片按用户价重估后的费用合计（人民币元）：把切片当一份最小统计文档
 * 喂给 {@link recostWithUserPrices}——与仪表盘总览 / 日趋势同一个重估函数。
 * 没有用户价时即切片自带的宿主目录价。导出供测试：纯函数。
 * @param slice - 单会话端点下发的一片用量（本体或后代合计）。
 * @returns 重估后的费用合计。
 */
export function recostSliceCost(slice: UsageSlice): number {
  return recostWithUserPrices({ ...slice, byDay: slice.byDay ?? {} }).total.cost
}

export function recostWithUserPrices(stats: UsageStats): UsageStats {
  const entries = getUserPrices()
  if (entries === undefined || stats.byDayModels === undefined || Object.keys(stats.byDayModels).length === 0) return stats
  // 逐 day×model 重算：用户价 = 用户填的实付单价（促销不叠加）；带低谷档时按
  // DEFAULT_PEAK_SHARE 比例混合（格内无调用时刻，无法逐笔分档）。
  const rate = getRateInfo().rate
  const byDay: UsageStats['byDay'] = {}
  const byDayModels: UsageStats['byDayModels'] = {}
  const modelCost = new Map<string, number>()
  const repriced = new Set<string>()
  const stillUnpriced = new Set<string>()
  const sourceEstimates = new Set<string>()
  const modelPrices = new Map<string, { defaultPrice: ReturnType<typeof userPriceEntryOf>; sourcePrices: ReturnType<typeof userOriginPriceEntriesOf> }>()
  let totalCost = 0
  // Keep the original model totals for fallback, subtracting only usage actually repriced.
  const uncovered = new Map<string, TokenUsageBuckets>()
  const subtractFromEstimate = (key: string, usage: TokenUsageBuckets): void => {
    const remaining = uncovered.get(key) ?? stats.byModel[key]
    if (remaining === undefined) return
    uncovered.set(key, {
      input: Math.max(0, remaining.input - usage.input),
      output: Math.max(0, remaining.output - usage.output),
      cacheHit: Math.max(0, remaining.cacheHit - usage.cacheHit),
      cacheMiss: Math.max(0, remaining.cacheMiss - usage.cacheMiss),
      cacheWrite: Math.max(0, (remaining.cacheWrite ?? 0) - (usage.cacheWrite ?? 0)),
    })
  }
  for (const [date, models] of Object.entries(stats.byDayModels)) {
    let dayCost = 0
    const dayModels: Record<string, { calls: number; input: number; output: number; cacheHit: number; cacheMiss: number; cost: number }> = {}
    for (const [key, cell] of Object.entries(models)) {
      let prices = modelPrices.get(key)
      if (prices === undefined) {
        prices = { defaultPrice: userPriceEntryOf(key), sourcePrices: userOriginPriceEntriesOf(key) }
        modelPrices.set(key, prices)
      }
      const { defaultPrice, sourcePrices } = prices
      const sites = stats.byDayModelsSite?.[date]?.[key]
      const applyPrice = (price: typeof defaultPrice, usage: typeof cell, estimatedSource = false): number => {
        if (!usage.calls || !hasTokenUsage(usage)) return usage.cost
        if (!price) { stillUnpriced.add(key); return usage.cost }
        // The host resolves ledger rates per row before adding fees to this cell.
        // The snapshot's configured rate cannot establish an old cell's subtotal.
        const fee = storedNonTokenCost(usage)
        subtractFromEstimate(key, usage)
        if (fee === null) { stillUnpriced.add(key); return usage.cost }
        repriced.add(key)
        if (estimatedSource) sourceEstimates.add(key)
        return fee + costFromPrice(price, usage, usage.cost, rate)
      }
      let cost = cell.cost
      if (stats.byModel[key]?.plan !== true) {
        if (sites === undefined) {
          // This day/model has no site data, even if other cells in the snapshot do.
          const soleSource = defaultPrice === undefined && sourcePrices.length === 1 ? sourcePrices[0] : undefined
          cost = applyPrice(defaultPrice ?? soleSource, cell, !!soleSource)
        } else {
          // Subtract cells whose actual or ambiguous outcome is known. A source-bound
          // price never leaks to another origin, while account charges are already real.
          let remainingCalls = cell.calls
          for (const [siteKey, siteCell] of Object.entries(sites)) {
            remainingCalls -= siteCell.calls
            if (siteKeyParts(siteKey).kind === 'unknown') {
              subtractFromEstimate(key, siteCell)
              stillUnpriced.add(key)
              continue
            }
            if (siteKey === 'direct:deepseek-account') {
              subtractFromEstimate(key, siteCell)
              continue
            }
            if (siteCell.plan) continue
            if ((siteCell.planCalls ?? 0) > 0) {
              subtractFromEstimate(key, siteCell)
              stillUnpriced.add(key)
              continue
            }
            const origin = siteKey.startsWith('site:') ? siteKey.slice('site:'.length) : undefined
            const price = (origin === undefined ? undefined : userPriceEntryOf(key, origin)) ?? defaultPrice
            if (price === undefined) {
              if (sourcePrices.length > 0) {
                subtractFromEstimate(key, siteCell)
                stillUnpriced.add(key)
              }
              continue
            }
            cost += applyPrice(price, siteCell) - siteCell.cost
          }
          if (remainingCalls > 0) stillUnpriced.add(key)
        }
      }
      dayCost += cost
      dayModels[key] = { ...cell, cost }
      modelCost.set(key, (modelCost.get(key) ?? 0) + cost)
    }
    // byDayModels 与 byDay 同源同键：缺日时按无前置数据跳过（渲染已有缺日兜底）。
    const prevDay = stats.byDay[date]
    if (prevDay !== undefined) byDay[date] = { ...prevDay, cost: dayCost }
    byDayModels[date] = dayModels
    totalCost += dayCost
  }
  const estimatedUnpricedTotal = Object.entries(stats.byModel).reduce((sum, [key, model]) =>
    model.calls > 0 ? sum + computeCost(modelOf(key, { includeUserPrice: false }), uncovered.get(key) ?? model) : sum, 0)
  return {
    ...stats,
    estimatedUnpricedTotal,
    total: { ...stats.total, cost: totalCost },
    byDay,
    byDayModels,
    byModel: Object.fromEntries(Object.entries(stats.byModel).map(([key, cell]) => {
      const cost = modelCost.get(key)
      return [key, cost === undefined ? cell : { ...cell, cost }]
    })),
    // 仅当本期实际用量均已覆盖时才撤掉提示（issue #43）；不能只看配置里有没有价。
    unpricedModels: (stats.unpricedModels ?? []).filter(key => !repriced.has(key) || stillUnpriced.has(key)),
    sourceEstimatedModels: [...sourceEstimates],
    // 每轮明细（issue #157）：与输入框旁即时代费条的「本轮」同一个 repriceTurnCost；
    // 订阅通道的模型不计费，与上方模型级 plan 守卫同口径。
    ...(stats.byTurn === undefined ? {} : { byTurn: stats.byTurn.map(turn => repriceTurnCost(turn, stats.byModel[turn.model]?.plan === true)) }),
  }
}
