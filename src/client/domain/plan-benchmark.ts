/**
 * Subscription plan benchmark estimation: calculates equivalent pay-as-you-go API
 * costs for subscription-plan usage (such as OpenCode Go) across four selectable
 * benchmarks — Official API (peak/off-peak), OpenCode Go, OpenCode Console (PAYG),
 * and Alibaba Cloud Bailian — using exact call-time peak/off-peak token buckets when
 * available (`planTierTokens`). Display-only: never alters real billed `cost`.
 */

import type { LivePrice, PlanBenchmarkId, PlanTierTokens, PlanTokenBuckets, ProviderBenchmarkId } from '../../pricing-shared.ts'
import {
  DEFAULT_PEAK_SHARE,
  canonModelId,
  computeCostAt,
  effectiveTierAt,
  getLiveBenchmarkPrices,
  isPriced,
  localDayStamp,
  modelOf,
  priceBandCost,
  resolveCatalogKey,
} from '../pricing.ts'
import type { PlanEstimatePrefs } from '../usage-billing-settings.ts'
import type { AvgCostRange, UsageStats } from './types.ts'
import { sinceMondayOf } from './week.ts'

/** 内置基准价兜底（models.dev 2026-12 实测单价，USD / 1M tokens）；服务端拉取 live 后优先用 live。 */
export const BUILTIN_BENCHMARK_PRICES: Readonly<Record<ProviderBenchmarkId, Readonly<Record<string, LivePrice>>>> = {
  'opencode-go': {
    flash: { input: 0.15, cacheHit: 0.003, output: 0.6 },
    pro: { input: 0.66, cacheHit: 0.022, output: 1.98 },
    'glm-5.3-flash': { input: 0.15, cacheHit: 0.03, output: 0.5 },
    'glm-5.3': { input: 1.4, cacheHit: 0.26, output: 4.4 },
    'mimo-v2.6-flash': { input: 0.14, cacheHit: 0.0028, output: 0.28 },
    'mimo-v2.6-pro': { input: 0.435, cacheHit: 0.003625, output: 0.87 },
    'minimax-m3.1-flash': { input: 0.15, cacheHit: 0.015, output: 0.6 },
    'muse-spark-1.2-contributor': { input: 0.1, cacheHit: 0.002, output: 0.2 },
    'muse-spark-1.3-contributor': { input: 0.1, cacheHit: 0.002, output: 0.2 },
  },
  opencode: {
    flash: { input: 0.12, cacheHit: 0.0024, output: 0.48 },
    pro: { input: 1.74, cacheHit: 0.145, output: 3.48 },
    'glm-5.3-flash': { input: 0.15, cacheHit: 0.03, output: 0.5 },
    'glm-5.3': { input: 0.56, cacheHit: 0.104, output: 1.76 },
    'muse-spark-1.2': { input: 1.25, cacheHit: 0.15, output: 4.25 },
    'muse-spark-1.3': { input: 1.25, cacheHit: 0.15, output: 4.25 },
  },
  'alibaba-cn': {
    flash: { input: 0.29754, cacheHit: 0.01488, output: 1.19015 },
    pro: { input: 1.65, cacheHit: 0.165, output: 3.301 },
    'glm-5.3-flash': { input: 0.11985, cacheHit: 0.034457, output: 0.419476 },
    'glm-5.3': { input: 1.197492, cacheHit: 0.299373, output: 4.191221 },
  },
}

export interface PlanCellInput {
  calls: number
  input: number
  output: number
  cacheHit: number
  cacheMiss: number
  cacheWrite?: number
  cost: number
  plan?: boolean
  planCalls?: number
  planTierTokens?: PlanTierTokens
}

export interface PlanCostBreakdown {
  total: number
  peak: number
  offPeak: number
  peakSavings: number
  fellBackToOfficial: boolean
}

export interface PlanPeriodSummary {
  total: number
  peak: number
  offPeak: number
  peakSavings: number
  calls: number
}

export interface PlanSiteModelCost {
  total: number
  peak: number
  offPeak: number
}

export interface PlanEstimateSummary {
  today: PlanPeriodSummary
  yesterday: PlanPeriodSummary
  week: PlanPeriodSummary
  month: PlanPeriodSummary
  year: PlanPeriodSummary
  all: PlanPeriodSummary
  byDay: Readonly<Record<string, PlanSiteModelCost>>
  byDayModel: Readonly<Record<string, Readonly<Record<string, number>>>>
  bySiteModel: Readonly<Record<string, Readonly<Record<string, PlanSiteModelCost>>>>
  todayBySiteModel: Readonly<Record<string, Readonly<Record<string, PlanSiteModelCost>>>>
  availableSites: readonly string[]
  fallbackModels: readonly string[]
}

const emptyPeriod = (): PlanPeriodSummary => ({ total: 0, peak: 0, offPeak: 0, peakSavings: 0, calls: 0 })

/** 取宿主本地日期戳内北京时间 `beijingHour`:00 的毫秒时间戳（与 peak-ledger.ts 同口径）。 */
function dayProbeMs(day: string, beijingHour: number): number {
  const start = new Date(`${day}T00:00:00`).getTime()
  if (!Number.isFinite(start)) return Date.now()
  const period = 86_400_000
  const phase = (beijingHour - 8) * 3_600_000
  return phase + Math.ceil((start - phase) / period) * period
}

function lookupPriceInTable(table: Readonly<Record<string, LivePrice>> | undefined, modelKey: string): LivePrice | undefined {
  if (table === undefined) return undefined
  const resolved = resolveCatalogKey(modelKey).toLowerCase()
  const rawLower = modelKey.toLowerCase()
  const canon = canonModelId(modelKey)
  return table[resolved] ?? table[rawLower] ?? (canon !== '' ? table[canon] : undefined)
}

/** 查外部平台基准（OpenCode Go / OpenCode 按量 / 阿里云百炼）的 USD/1M 单价；live 优先于内置兜底。 */
export function providerBenchmarkPrice(benchmark: ProviderBenchmarkId, modelKey: string): LivePrice | undefined {
  return lookupPriceInTable(getLiveBenchmarkPrices(benchmark), modelKey)
    ?? lookupPriceInTable(BUILTIN_BENCHMARK_PRICES[benchmark], modelKey)
}

function hasTokens(buckets: PlanTokenBuckets | undefined): buckets is PlanTokenBuckets {
  return buckets !== undefined && (buckets.input > 0 || buckets.output > 0 || buckets.cacheHit > 0 || buckets.cacheMiss > 0 || buckets.cacheWrite > 0)
}

function resolveTierBuckets(cell: PlanCellInput, day: string, latencyOnly: boolean): {
  peak?: PlanTokenBuckets
  offPeak?: PlanTokenBuckets
  latencyBuckets?: PlanTokenBuckets
} {
  if (cell.planTierTokens !== undefined && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))) {
    return {
      ...(hasTokens(cell.planTierTokens.peak) ? { peak: cell.planTierTokens.peak } : {}),
      ...(hasTokens(cell.planTierTokens.offPeak) ? { offPeak: cell.planTierTokens.offPeak } : {}),
    }
  }
  const write = cell.cacheWrite ?? 0
  const full: PlanTokenBuckets = {
    input: cell.input,
    output: cell.output,
    cacheHit: cell.cacheHit,
    cacheMiss: cell.cacheMiss,
    cacheWrite: write,
  }
  if (!hasTokens(full)) return {}
  if (latencyOnly) return { latencyBuckets: full }
  // 旧快照无 planTierTokens：节假日/周末整日低谷全计入 offPeak，工作日按 DEFAULT_PEAK_SHARE 近似拆分。
  const probePeakMs = dayProbeMs(day, 10)
  if (effectiveTierAt(probePeakMs) === 'offPeak') return { offPeak: full }
  const scale = (ratio: number): PlanTokenBuckets => ({
    input: full.input * ratio,
    output: full.output * ratio,
    cacheHit: full.cacheHit * ratio,
    cacheMiss: full.cacheMiss * ratio,
    cacheWrite: full.cacheWrite * ratio,
  })
  return {
    peak: scale(DEFAULT_PEAK_SHARE),
    offPeak: scale(1 - DEFAULT_PEAK_SHARE),
  }
}

/** 按指定基准计算一个订阅格（模型×日×站点）的折算费用及峰/谷明细（CNY）。 */
export function pricePlanCell(
  modelKey: string,
  cell: PlanCellInput,
  day: string,
  benchmark: PlanBenchmarkId,
): PlanCostBreakdown {
  if (benchmark !== 'official') {
    const providerPrice = providerBenchmarkPrice(benchmark, modelKey)
    if (providerPrice === undefined) {
      const fallback = pricePlanCell(modelKey, cell, day, 'official')
      return { ...fallback, fellBackToOfficial: fallback.total > 0 }
    }
    const resolved = resolveCatalogKey(modelKey)
    const entry = modelOf(resolved, { includeUserPrice: false })
    const { peak, offPeak, latencyBuckets } = resolveTierBuckets(cell, day, entry.tierSemantics === 'latency')
    const peakCost = peak === undefined ? 0 : priceBandCost(providerPrice, peak, 'USD')
    const offPeakCost = offPeak === undefined ? 0 : priceBandCost(providerPrice, offPeak, 'USD')
    const latencyCost = latencyBuckets === undefined ? 0 : priceBandCost(providerPrice, latencyBuckets, 'USD')
    return {
      total: peakCost + offPeakCost + latencyCost,
      peak: peakCost,
      offPeak: offPeakCost,
      peakSavings: 0,
      fellBackToOfficial: false,
    }
  }

  const resolved = resolveCatalogKey(modelKey)
  if (!isPriced(resolved)) return { total: 0, peak: 0, offPeak: 0, peakSavings: 0, fellBackToOfficial: false }
  const entry = modelOf(resolved, { includeUserPrice: false })
  const { peak, offPeak, latencyBuckets } = resolveTierBuckets(cell, day, entry.tierSemantics === 'latency')
  const probePeak = dayProbeMs(day, 10)
  const probeOff = dayProbeMs(day, 20)
  if (latencyBuckets !== undefined) {
    const latencyCost = computeCostAt(entry, latencyBuckets, dayProbeMs(day, 12))
    return { total: latencyCost, peak: 0, offPeak: 0, peakSavings: 0, fellBackToOfficial: false }
  }
  const peakCost = peak === undefined ? 0 : computeCostAt(entry, peak, probePeak, undefined, 'peak')
  const offPeakCost = offPeak === undefined ? 0 : computeCostAt(entry, offPeak, probeOff, undefined, 'offPeak')
  const peakAtOffRate = peak === undefined ? 0 : computeCostAt(entry, peak, probeOff, undefined, 'offPeak')
  return {
    total: peakCost + offPeakCost,
    peak: peakCost,
    offPeak: offPeakCost,
    peakSavings: Math.max(0, peakCost - peakAtOffRate),
    fellBackToOfficial: false,
  }
}

function yesterdayStampOf(today: string): string {
  const d = new Date(`${today}T00:00:00`)
  if (!Number.isFinite(d.getTime())) return ''
  d.setDate(d.getDate() - 1)
  return localDayStamp(d.getTime())
}

function addPeriod(target: PlanPeriodSummary, delta: PlanCostBreakdown, calls: number): void {
  target.total += delta.total
  target.peak += delta.peak
  target.offPeak += delta.offPeak
  target.peakSavings += delta.peakSavings
  target.calls += calls
}

function addSiteModel(
  target: Record<string, Record<string, PlanSiteModelCost>>,
  siteKey: string,
  modelKey: string,
  delta: PlanCostBreakdown,
): void {
  const byModel = target[siteKey] ??= {}
  const prev = byModel[modelKey] ??= { total: 0, peak: 0, offPeak: 0 }
  prev.total += delta.total
  prev.peak += delta.peak
  prev.offPeak += delta.offPeak
}

/**
 * 汇总全量账本/折叠统计中的订阅套餐折算费用（按日、本日/本周/本月/全量、按通道×模型）。
 * 只认 `byDayModelsSite` 中明确标为订阅的格（或混合格中 `planTierTokens` 专存的订阅增量）。
 */
export function summarizePlanEstimates(
  stats: UsageStats,
  prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>,
  today: string = localDayStamp(),
): PlanEstimateSummary {
  const availableSiteSet = new Set<string>()
  const siteFilter = prefs.sites.length > 0 ? new Set(prefs.sites) : undefined
  const byDay: Record<string, PlanSiteModelCost> = {}
  const byDayModel: Record<string, Record<string, number>> = {}
  const bySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const todayBySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const fallbackSet = new Set<string>()
  const yesterday = yesterdayStampOf(today)
  const monthPrefix = today.slice(0, 7)
  const yearPrefix = today.slice(0, 4)

  const todaySummary = emptyPeriod()
  const yesterdaySummary = emptyPeriod()
  const monthSummary = emptyPeriod()
  const yearSummary = emptyPeriod()
  const allSummary = emptyPeriod()
  const dayPeriods: Record<string, PlanPeriodSummary> = {}

  for (const [day, models] of Object.entries(stats.byDayModelsSite ?? {})) {
    for (const [modelKey, sites] of Object.entries(models)) {
      for (const [siteKey, cell] of Object.entries(sites)) {
        if (siteKey === 'unknown' || cell.calls <= 0) continue
        const hasPlanTokens = cell.planTierTokens !== undefined
          && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))
        const isPurePlan = cell.plan === true || (cell.plan === undefined && cell.cost === 0 && stats.byModel?.[modelKey]?.plan === true)
        const isMixedPlan = (cell.planCalls ?? 0) > 0 && hasPlanTokens
        if (!isPurePlan && !isMixedPlan) continue

        availableSiteSet.add(siteKey)
        if (siteFilter !== undefined && !siteFilter.has(siteKey)) continue

        const billedCalls = cell.planCalls !== undefined && cell.planCalls > 0 ? cell.planCalls : cell.calls
        const priced = pricePlanCell(modelKey, cell, day, prefs.benchmark)
        if (priced.fellBackToOfficial) {
          const entry = modelOf(modelKey, { includeUserPrice: false })
          fallbackSet.add(entry.key === 'other' ? modelKey : entry.name)
        }
        if (priced.total <= 0) continue

        const dayRow = byDay[day] ??= { total: 0, peak: 0, offPeak: 0 }
        dayRow.total += priced.total
        dayRow.peak += priced.peak
        dayRow.offPeak += priced.offPeak

        const dayModelRow = byDayModel[day] ??= {}
        dayModelRow[modelKey] = (dayModelRow[modelKey] ?? 0) + priced.total

        const dayPeriod = dayPeriods[day] ??= emptyPeriod()
        addPeriod(dayPeriod, priced, billedCalls)

        addPeriod(allSummary, priced, billedCalls)
        if (day === today) addPeriod(todaySummary, priced, billedCalls)
        if (day === yesterday) addPeriod(yesterdaySummary, priced, billedCalls)
        if (day.startsWith(monthPrefix)) addPeriod(monthSummary, priced, billedCalls)
        if (day.startsWith(yearPrefix)) addPeriod(yearSummary, priced, billedCalls)

        addSiteModel(bySiteModel, siteKey, modelKey, priced)
        if (day === today) addSiteModel(todayBySiteModel, siteKey, modelKey, priced)
      }
    }
  }

  const weekSummary = emptyPeriod()
  const weekTotal = sinceMondayOf(dayPeriods, today, row => {
    weekSummary.peak += row.peak
    weekSummary.offPeak += row.offPeak
    weekSummary.peakSavings += row.peakSavings
    weekSummary.calls += row.calls
    return row.total
  })
  weekSummary.total = weekTotal

  return {
    today: todaySummary,
    yesterday: yesterdaySummary,
    week: weekSummary,
    month: monthSummary,
    year: yearSummary,
    all: allSummary,
    byDay,
    byDayModel,
    bySiteModel,
    todayBySiteModel,
    availableSites: [...availableSiteSet].sort(),
    fallbackModels: [...fallbackSet].sort(),
  }
}

/** 按概览 Hero / KPI 选定范围（今日/近7天/本周/本月/累计/自定义）提取订阅套餐折算合计。 */
export function sumPlanRange(
  summary: PlanEstimateSummary,
  today: string,
  range: AvgCostRange,
  custom?: { start: string; end: string },
): PlanSiteModelCost {
  if (range === 'today') return { total: summary.today.total, peak: summary.today.peak, offPeak: summary.today.offPeak }
  if (range === 'week') return { total: summary.week.total, peak: summary.week.peak, offPeak: summary.week.offPeak }
  if (range === 'month') return { total: summary.month.total, peak: summary.month.peak, offPeak: summary.month.offPeak }
  if (range === 'all') return { total: summary.all.total, peak: summary.all.peak, offPeak: summary.all.offPeak }
  let start = ''
  let end = today
  if (range === '7d') {
    const d = new Date(`${today}T00:00:00`)
    if (Number.isFinite(d.getTime())) {
      d.setDate(d.getDate() - 6)
      start = localDayStamp(d.getTime())
    }
  } else if (custom !== undefined) {
    start = custom.start
    end = custom.end
  }
  if (start === '' || end === '') return { total: 0, peak: 0, offPeak: 0 }
  let total = 0
  let peak = 0
  let offPeak = 0
  for (const [date, row] of Object.entries(summary.byDay)) {
    if (date >= start && date <= end) {
      total += row.total
      peak += row.peak
      offPeak += row.offPeak
    }
  }
  return { total, peak, offPeak }
}

/** 逐轮折算入参（`byTurn` 行的结构子集）。 */
export interface PlanTurnInput {
  model: string
  cost: number
  input: number
  output: number
  cacheHit: number
  cacheMiss: number
  startedAt: number
  plan?: boolean
  planSite?: string
}

/**
 * 按选定基准折算单轮订阅调用的等价按量花费（精确使用该轮 `startedAt` 判定峰/谷）。
 * 仅对 `cost === 0` 的订阅轮生效；实际按量付费的轮次返回 `{ planCost: 0, isPlan: false }`。
 */
export function pricePlanTurn(
  turn: PlanTurnInput,
  stats: UsageStats,
  prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>,
): { planCost: number; isPlan: boolean } {
  if (turn.cost > 0) return { planCost: 0, isPlan: false }
  const day = localDayStamp(turn.startedAt)
  let isPlan = turn.plan === true
  let site = turn.planSite
  if (!isPlan) {
    const resolvedKey = resolveCatalogKey(turn.model)
    const sites = stats.byDayModelsSite?.[day]?.[turn.model] ?? stats.byDayModelsSite?.[day]?.[resolvedKey]
    if (sites !== undefined) {
      const subSites: string[] = []
      let hasCash = false
      for (const [siteKey, cell] of Object.entries(sites)) {
        if (siteKey === 'unknown' || cell.calls <= 0) continue
        if (cell.cost > 0) {
          hasCash = true
          break
        }
        const modelPlan = cell.plan === true || (cell.plan === undefined && (stats.byModel?.[turn.model]?.plan === true || stats.byModel?.[resolvedKey]?.plan === true))
        if (modelPlan) subSites.push(siteKey)
      }
      if (!hasCash && subSites.length > 0) {
        isPlan = true
        site = subSites[0]
      }
    }
  }
  if (!isPlan) return { planCost: 0, isPlan: false }
  if (prefs.sites.length > 0 && site !== undefined && !prefs.sites.includes(site)) {
    return { planCost: 0, isPlan: false }
  }
  const resolved = resolveCatalogKey(turn.model)
  const latencyOnly = modelOf(resolved, { includeUserPrice: false }).tierSemantics === 'latency'
  const buckets: PlanTokenBuckets = {
    input: turn.input,
    output: turn.output,
    cacheHit: turn.cacheHit,
    cacheMiss: turn.cacheMiss,
    cacheWrite: 0,
  }
  const tier = effectiveTierAt(turn.startedAt)
  const syntheticCell: PlanCellInput = {
    calls: 1,
    input: turn.input,
    output: turn.output,
    cacheHit: turn.cacheHit,
    cacheMiss: turn.cacheMiss,
    cost: 0,
    plan: true,
    ...(latencyOnly ? {} : { planTierTokens: tier === 'peak' ? { peak: buckets } : { offPeak: buckets } }),
  }
  const priced = pricePlanCell(turn.model, syntheticCell, day, prefs.benchmark)
  return { planCost: priced.total, isPlan: priced.total > 0 }
}
