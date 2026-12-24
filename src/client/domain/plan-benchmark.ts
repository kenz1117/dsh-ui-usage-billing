/**
 * Subscription plan benchmark estimation: calculates parallel equivalent pay-as-you-go
 * API costs for subscription-plan usage (such as OpenCode Go) across four selectable
 * benchmarks — Official API (time-of-day peak/off-peak), OpenCode Go, OpenCode Console
 * (PAYG), and Alibaba Cloud Bailian — sourced solely from the catalog and live models.dev
 * pricing (`LivePricing.benchmarkPrices`, never hardcoded in the client bundle).
 * Display-only: never alters real billed `cost`, anomalies, or deltas.
 */

import type {
  LivePrice,
  PlanBenchmarkId,
  PlanTierPrecision,
  PlanTierTokens,
  PlanTokenBuckets,
  ProviderBenchmarkId,
} from '../../pricing-shared.ts'
import {
  DEFAULT_PEAK_SHARE,
  canonModelId,
  computeCostAt,
  dayProbeMs,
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
  /** 第三方平台实时价目尚未拉取到时为 true，前端据此显示「基准价暂不可用」。 */
  unavailable: boolean
  /** true = 命中 models.dev 未声明 `cache_read` 的基准条目（缓存命中按输入价 10% 估算）。 */
  cacheHitEstimated?: boolean
  /** 峰/谷分档计算精度：逐调用实测 / 按会话占比估算 / 工作日默认占比近似。 */
  precision: PlanTierPrecision
}

export interface PlanPeriodSummary {
  total: number
  peak: number
  offPeak: number
  peakSavings: number
  calls: number
  precision: PlanTierPrecision
}

export interface PlanSiteModelCost {
  total: number
  peak: number
  offPeak: number
  precision?: PlanTierPrecision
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
  /** 所选第三方平台暂无 live models.dev 价目时为 true（官方基准恒可用）。 */
  unavailable: boolean
  /** 所选基准是否适用 DeepSeek 峰/谷分时定价（仅官方基准为 true；外部平台为全天统一口径）。 */
  hasTierSplit: boolean
  /** 所选汇总中是否包含按输入价 10% 估算缓存命中价的 models.dev 条目。 */
  hasEstimatedCacheHit: boolean
}

const PRECISION_RANK: Record<PlanTierPrecision, number> = {
  exact: 0,
  'session-ratio': 1,
  approx: 2,
}

function mergePrecision(a: PlanTierPrecision, b: PlanTierPrecision): PlanTierPrecision {
  return PRECISION_RANK[b] > PRECISION_RANK[a] ? b : a
}

const emptyPeriod = (): PlanPeriodSummary => ({
  total: 0,
  peak: 0,
  offPeak: 0,
  peakSavings: 0,
  calls: 0,
  precision: 'exact',
})

/** 该基准在当前客户端是否具备可用价目（官方恒可用；外部平台仅认服务端下发的 live models.dev 价目）。 */
export function isBenchmarkAvailable(benchmark: PlanBenchmarkId): boolean {
  if (benchmark === 'official') return true
  const table = getLiveBenchmarkPrices(benchmark)
  return table !== undefined && Object.keys(table).length > 0
}

/** 构造空汇总（功能关闭或第三方基准暂不可用时短路返回）。 */
export function emptyPlanEstimateSummary(benchmark: PlanBenchmarkId = 'official'): PlanEstimateSummary {
  return {
    today: emptyPeriod(),
    yesterday: emptyPeriod(),
    week: emptyPeriod(),
    month: emptyPeriod(),
    year: emptyPeriod(),
    all: emptyPeriod(),
    byDay: {},
    byDayModel: {},
    bySiteModel: {},
    todayBySiteModel: {},
    availableSites: [],
    fallbackModels: [],
    unavailable: !isBenchmarkAvailable(benchmark),
    hasTierSplit: benchmark === 'official',
    hasEstimatedCacheHit: false,
  }
}

function safeDayProbeMs(day: string, beijingHour: number): number {
  const ms = dayProbeMs(day, beijingHour)
  return Number.isFinite(ms) ? ms : Date.now()
}

function lookupPriceInTable(table: Readonly<Record<string, LivePrice>> | undefined, modelKey: string): LivePrice | undefined {
  if (table === undefined) return undefined
  const resolved = resolveCatalogKey(modelKey).toLowerCase()
  const rawLower = modelKey.toLowerCase()
  const canon = canonModelId(modelKey)
  return table[resolved] ?? table[rawLower] ?? (canon !== '' ? table[canon] : undefined)
}

/** 查外部平台基准（OpenCode Go / OpenCode 按量 / 阿里云百炼）的 USD/1M 实时单价（无客户端硬编码兜底）。 */
export function providerBenchmarkPrice(benchmark: ProviderBenchmarkId, modelKey: string): LivePrice | undefined {
  return lookupPriceInTable(getLiveBenchmarkPrices(benchmark), modelKey)
}

/** 阿里云百炼内置官方 CN 目录匹配（仅认无峰谷分档的 CNY 阿里通义条目，符合「国内厂商优先官方 CN 价」口径）。 */
function alibabaCnCatalogEntry(modelKey: string) {
  const resolved = resolveCatalogKey(modelKey)
  if (!isPriced(resolved)) return undefined
  const entry = modelOf(resolved, { includeUserPrice: false })
  if (entry.provider === '阿里通义' && entry.price.currency === 'CNY' && entry.price.offPeak === undefined) {
    return entry
  }
  return undefined
}

function hasTokens(buckets: PlanTokenBuckets | undefined): buckets is PlanTokenBuckets {
  return buckets !== undefined && (buckets.input > 0 || buckets.output > 0 || buckets.cacheHit > 0 || buckets.cacheMiss > 0 || (buckets.cacheWrite ?? 0) > 0)
}

function fullBucketsOf(cell: PlanCellInput): PlanTokenBuckets {
  const write = cell.cacheWrite ?? 0
  return {
    input: cell.input,
    output: cell.output,
    cacheHit: cell.cacheHit,
    cacheMiss: cell.cacheMiss,
    ...(write > 0 ? { cacheWrite: write } : {}),
  }
}

function resolveTierBuckets(cell: PlanCellInput, day: string, latencyOnly: boolean): {
  peak?: PlanTokenBuckets
  offPeak?: PlanTokenBuckets
  latencyBuckets?: PlanTokenBuckets
  precision: PlanTierPrecision
} {
  if (cell.planTierTokens !== undefined && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))) {
    return {
      ...(hasTokens(cell.planTierTokens.peak) ? { peak: cell.planTierTokens.peak } : {}),
      ...(hasTokens(cell.planTierTokens.offPeak) ? { offPeak: cell.planTierTokens.offPeak } : {}),
      precision: cell.planTierTokens.source === 'session-ratio' ? 'session-ratio' : 'exact',
    }
  }
  const full = fullBucketsOf(cell)
  if (!hasTokens(full)) return { precision: 'exact' }
  if (latencyOnly) return { latencyBuckets: full, precision: 'exact' }
  // 旧快照无 planTierTokens：节假日/周末整日低谷全计入 offPeak，工作日按 DEFAULT_PEAK_SHARE 近似拆分。
  const probePeakMs = safeDayProbeMs(day, 10)
  if (effectiveTierAt(probePeakMs) === 'offPeak') return { offPeak: full, precision: 'exact' }
  const scale = (ratio: number): PlanTokenBuckets => {
    const write = (full.cacheWrite ?? 0) * ratio
    return {
      input: full.input * ratio,
      output: full.output * ratio,
      cacheHit: full.cacheHit * ratio,
      cacheMiss: full.cacheMiss * ratio,
      ...(write > 0 ? { cacheWrite: write } : {}),
    }
  }
  return {
    peak: scale(DEFAULT_PEAK_SHARE),
    offPeak: scale(1 - DEFAULT_PEAK_SHARE),
    precision: 'approx',
  }
}

/** 按指定基准计算一个订阅格（模型×日×站点）的折算费用及精度标记（CNY）。
 *  第三方平台基准按全天统一费率折算（不套用 DeepSeek 中国节假日/峰谷时段），
 *  并优先使用 `planTierTokens` 中纯订阅部分 token，避免混合格重复计入按量花费。 */
export function pricePlanCell(
  modelKey: string,
  cell: PlanCellInput,
  day: string,
  benchmark: PlanBenchmarkId,
): PlanCostBreakdown {
  if (benchmark !== 'official') {
    // 阿里云百炼优先取内置目录中的官方 CN 人民币价，未收录再走 models.dev (USD × 实时汇率)。
    if (benchmark === 'alibaba-cn') {
      const cnEntry = alibabaCnCatalogEntry(modelKey)
      if (cnEntry !== undefined) {
        const probe = safeDayProbeMs(day, 12)
        let total = 0
        if (cell.planTierTokens !== undefined && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))) {
          if (hasTokens(cell.planTierTokens.peak)) total += computeCostAt(cnEntry, cell.planTierTokens.peak, probe)
          if (hasTokens(cell.planTierTokens.offPeak)) total += computeCostAt(cnEntry, cell.planTierTokens.offPeak, probe)
        } else {
          const full = fullBucketsOf(cell)
          if (hasTokens(full)) total = computeCostAt(cnEntry, full, probe)
        }
        return {
          total,
          peak: 0,
          offPeak: 0,
          peakSavings: 0,
          fellBackToOfficial: false,
          unavailable: false,
          cacheHitEstimated: false,
          precision: 'exact',
        }
      }
    }
    if (!isBenchmarkAvailable(benchmark)) {
      return { total: 0, peak: 0, offPeak: 0, peakSavings: 0, fellBackToOfficial: false, unavailable: true, precision: 'exact' }
    }
    const providerPrice = providerBenchmarkPrice(benchmark, modelKey)
    if (providerPrice === undefined) {
      const fallback = pricePlanCell(modelKey, cell, day, 'official')
      return { ...fallback, fellBackToOfficial: fallback.total > 0 }
    }
    let total = 0
    if (cell.planTierTokens !== undefined && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))) {
      if (hasTokens(cell.planTierTokens.peak)) total += priceBandCost(providerPrice, cell.planTierTokens.peak, 'USD')
      if (hasTokens(cell.planTierTokens.offPeak)) total += priceBandCost(providerPrice, cell.planTierTokens.offPeak, 'USD')
    } else {
      const full = fullBucketsOf(cell)
      if (hasTokens(full)) total = priceBandCost(providerPrice, full, 'USD')
    }
    return {
      total,
      peak: 0,
      offPeak: 0,
      peakSavings: 0,
      fellBackToOfficial: false,
      unavailable: false,
      cacheHitEstimated: providerPrice.cacheHitEstimated === true,
      precision: 'exact',
    }
  }

  const resolved = resolveCatalogKey(modelKey)
  if (!isPriced(resolved)) {
    return { total: 0, peak: 0, offPeak: 0, peakSavings: 0, fellBackToOfficial: false, unavailable: false, precision: 'exact' }
  }
  const entry = modelOf(resolved, { includeUserPrice: false })
  const { peak, offPeak, latencyBuckets, precision } = resolveTierBuckets(cell, day, entry.tierSemantics === 'latency')
  const probePeak = safeDayProbeMs(day, 10)
  const probeOff = safeDayProbeMs(day, 20)
  if (latencyBuckets !== undefined) {
    const latencyCost = computeCostAt(entry, latencyBuckets, safeDayProbeMs(day, 12))
    return { total: latencyCost, peak: 0, offPeak: 0, peakSavings: 0, fellBackToOfficial: false, unavailable: false, precision }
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
    unavailable: false,
    precision,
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
  if (delta.total > 0) target.precision = mergePrecision(target.precision, delta.precision)
}

function addSiteModel(
  target: Record<string, Record<string, PlanSiteModelCost>>,
  siteKey: string,
  modelKey: string,
  delta: PlanCostBreakdown,
): void {
  const byModel = target[siteKey] ??= {}
  const prev = byModel[modelKey] ??= { total: 0, peak: 0, offPeak: 0, precision: delta.precision }
  prev.total += delta.total
  prev.peak += delta.peak
  prev.offPeak += delta.offPeak
  prev.precision = mergePrecision(prev.precision ?? 'exact', delta.precision)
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
  const benchmarkAvailable = isBenchmarkAvailable(prefs.benchmark)
  const byDay: Record<string, PlanSiteModelCost> = {}
  const byDayModel: Record<string, Record<string, number>> = {}
  const bySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const todayBySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const fallbackSet = new Set<string>()
  let hasEstimatedCacheHit = false
  let anyUnavailable = false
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
        const allowBailianCatalog = prefs.benchmark === 'alibaba-cn' && alibabaCnCatalogEntry(modelKey) !== undefined
        if (!benchmarkAvailable && !allowBailianCatalog) {
          anyUnavailable = true
          continue
        }

        const billedCalls = cell.planCalls !== undefined && cell.planCalls > 0 ? cell.planCalls : cell.calls
        const priced = pricePlanCell(modelKey, cell, day, prefs.benchmark)
        if (priced.unavailable) {
          anyUnavailable = true
          continue
        }
        if (priced.cacheHitEstimated === true && priced.total > 0) hasEstimatedCacheHit = true
        if (priced.fellBackToOfficial) {
          const entry = modelOf(modelKey, { includeUserPrice: false })
          fallbackSet.add(entry.key === 'other' ? modelKey : entry.name)
        }
        if (priced.total <= 0) continue

        const dayRow = byDay[day] ??= { total: 0, peak: 0, offPeak: 0, precision: priced.precision }
        dayRow.total += priced.total
        dayRow.peak += priced.peak
        dayRow.offPeak += priced.offPeak
        dayRow.precision = mergePrecision(dayRow.precision ?? 'exact', priced.precision)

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
    if (row.total > 0) weekSummary.precision = mergePrecision(weekSummary.precision, row.precision)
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
    unavailable: !benchmarkAvailable && (allSummary.total === 0 || anyUnavailable),
    hasTierSplit: prefs.benchmark === 'official',
    hasEstimatedCacheHit,
  }
}

/** 按概览 Hero / KPI 选定范围（今日/近7天/本周/本月/累计/自定义）提取订阅套餐折算合计与分档精度。 */
export function sumPlanRange(
  summary: PlanEstimateSummary,
  today: string,
  range: AvgCostRange,
  custom?: { start: string; end: string },
): PlanSiteModelCost & { precision: PlanTierPrecision } {
  if (range === 'today') return { total: summary.today.total, peak: summary.today.peak, offPeak: summary.today.offPeak, precision: summary.today.precision }
  if (range === 'week') return { total: summary.week.total, peak: summary.week.peak, offPeak: summary.week.offPeak, precision: summary.week.precision }
  if (range === 'month') return { total: summary.month.total, peak: summary.month.peak, offPeak: summary.month.offPeak, precision: summary.month.precision }
  if (range === 'all') return { total: summary.all.total, peak: summary.all.peak, offPeak: summary.all.offPeak, precision: summary.all.precision }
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
  if (start === '' || end === '') return { total: 0, peak: 0, offPeak: 0, precision: 'exact' }
  let total = 0
  let peak = 0
  let offPeak = 0
  let precision: PlanTierPrecision = 'exact'
  for (const [date, row] of Object.entries(summary.byDay)) {
    if (date >= start && date <= end) {
      total += row.total
      peak += row.peak
      offPeak += row.offPeak
      if (row.total > 0 && row.precision !== undefined) precision = mergePrecision(precision, row.precision)
    }
  }
  return { total, peak, offPeak, precision }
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
  planSite?: string
}

/**
 * 按选定基准折算单轮订阅调用的等价按量花费：
 * - 仅对 `cost === 0` 的纯订阅轮生效；同一轮混有按量与订阅调用（`cost > 0`）因轮级行不拆
 *   订阅 token 增量，直接跳过返回 `{ planCost: 0, isPlan: false }`（格级汇总仍按 `planTierTokens` 计入）。
 * - 轮级限制：整轮按 `startedAt` 判峰/谷（跨档轮次按起始时刻单档算），且轮行不含 `cacheWrite` 桶
 *   （因此按 `cacheWrite: 0` 计，对单列缓存写入加价的 OpenAI / Anthropic 模型精度低于格级）。
 */
export function pricePlanTurn(
  turn: PlanTurnInput,
  stats: UsageStats,
  prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>,
): { planCost: number; isPlan: boolean } {
  if (turn.cost > 0) return { planCost: 0, isPlan: false }
  const day = localDayStamp(turn.startedAt)
  let isPlan = turn.planSite !== undefined && turn.planSite !== ''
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
