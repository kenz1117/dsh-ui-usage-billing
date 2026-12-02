/**
 * 用户自定义单价显示重估：聚合发生在宿主进程（按内置目录计价），用户价只在
 * 客户端显示层生效。对 byDayModels（day×model 完整二维）中命中用户价的模型
 * 逐格平价重算 cost，并派生 byDay / byModel / total 的 cost。其余视图
 * （bySite / byTier / bySession / byTurn）保持宿主原值——逐格时刻或行级归属
 * 在客户端不可得，口径差异在设置面板注明。导出供测试：纯函数。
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
import type { UsageStats } from './types.ts'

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
  const tokenCostFromPrice = (price: NonNullable<ReturnType<typeof userPriceEntryOf>>,
    cell: { cacheHit: number; cacheMiss: number; output: number }): number => {
    const hit = Math.min(cell.cacheHit, cell.cacheMiss + cell.cacheHit)
    const flat = (band: { input: number; cacheHit: number; output: number }): number => {
      const raw = (cell.cacheMiss * band.input + hit * band.cacheHit + cell.output * band.output) / 1_000_000
      return price.currency === 'USD' ? raw * rate : raw
    }
    // 用户价带低谷档：峰/谷两档按固定比例混合（格内无时刻，与宿主逐笔分档口径近似）。
    if (price.offPeak === undefined) return flat(price)
    return flat(price) * DEFAULT_PEAK_SHARE + flat(price.offPeak) * (1 - DEFAULT_PEAK_SHARE)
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
        // Old reports echoed the host rate; stale ledger rows may have been
        // folded at other rates. Never guess a split or count that cost twice.
        const historicalRate = stats.staleLedgerSessions ? undefined : stats.searchCallEstimateCny
        const fee = storedNonTokenCost(usage, historicalRate)
        subtractFromEstimate(key, usage)
        if (fee === null) { stillUnpriced.add(key); return usage.cost }
        repriced.add(key)
        if (estimatedSource) sourceEstimates.add(key)
        return fee + tokenCostFromPrice(price, usage)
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
  }
}
