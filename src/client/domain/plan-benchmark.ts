/**
 * Subscription plan benchmark estimation: calculates parallel equivalent pay-as-you-go
 * API costs for subscription-plan usage (such as OpenCode Go) across four selectable
 * benchmarks — Official API (time-of-day peak/off-peak), OpenCode Go, OpenCode Console
 * (PAYG), and Alibaba Cloud Bailian — sourced solely from the catalog and live models.dev
 * pricing (`LivePricing.benchmarkPrices`, never hardcoded in the client bundle).
 * Display-only: never alters real billed `cost`, anomalies, or deltas.
 */

import {
  siteKeyParts,
  type LivePrice,
  type PlanBenchmarkId,
  type PlanTierPrecision,
  type PlanTierTokens,
  type PlanTokenBuckets,
  type ProviderBenchmarkId,
} from '../../pricing-shared.ts'
import {
  DEFAULT_PEAK_SHARE,
  canonModelId,
  computeCostAt,
  dayProbeMs,
  effectiveTierAt,
  getLiveBenchmarkPrices,
  isPriced,
  modelOf,
  priceBandCost,
  resolveCatalogKey,
} from '../pricing.ts'
import type { PlanEstimatePrefs } from '../usage-billing-settings.ts'
import { billingDay, billingDayStartMs, shiftDay } from './period.ts'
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
  /**
   * 所选通道内**已识别的订阅调用数（今日）**，与价目是否可用、折算额是否为 0 无关
   * （issue #171 建议①）：为 0 而今日仍有调用时，界面提示「暂无已识别的订阅用量」——
   * 用户分不清「今天没用订阅」与「通道没被识别为订阅」（provider 名不在识别表里）。
   */
  todayPlanCalls: number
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
    todayPlanCalls: 0,
    fallbackModels: [],
    unavailable: !isBenchmarkAvailable(benchmark),
    hasTierSplit: benchmark === 'official',
    hasEstimatedCacheHit: false,
  }
}

/**
 * 折算探针：日键 `day` 内北京时间 `beijingHour`:00 的时刻。日键属于**宿主时区**，起点必须按宿主
 * 时区取——按浏览器本地时区取会让同一份文档在不同时区的浏览器里算出不同的折算额。
 */
export type DayProbe = (day: string, beijingHour: number) => number

/**
 * 按宿主时区取探针。文档没带时区（老宿主）时 `billingDayStartMs` 退回浏览器本地时区，与
 * `billingDay` 的回落顺序一致。日键无效时退回当前时刻（与原 `safeDayProbeMs` 相同）。
 */
export function dayProbeOf(zone: UsageStats['timezone']): DayProbe {
  const starts = new Map<string, number>()
  return (day, beijingHour) => {
    let start = starts.get(day)
    if (start === undefined) {
      start = billingDayStartMs(zone, day)
      starts.set(day, start)
    }
    const ms = dayProbeMs(start, beijingHour)
    return Number.isFinite(ms) ? ms : Date.now()
  }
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

function resolveTierBuckets(cell: PlanCellInput, day: string, latencyOnly: boolean, probe: DayProbe): {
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
  const probePeakMs = probe(day, 10)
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

function sumTierBuckets(cell: PlanCellInput, priceFn: (buckets: PlanTokenBuckets) => number): number {
  const p = cell.planTierTokens
  if (p !== undefined && (hasTokens(p.peak) || hasTokens(p.offPeak))) {
    return (hasTokens(p.peak) ? priceFn(p.peak) : 0) + (hasTokens(p.offPeak) ? priceFn(p.offPeak) : 0)
  }
  const full = fullBucketsOf(cell)
  return hasTokens(full) ? priceFn(full) : 0
}

const zeroBreakdown = (extra?: Partial<PlanCostBreakdown>): PlanCostBreakdown => ({
  total: 0,
  peak: 0,
  offPeak: 0,
  peakSavings: 0,
  fellBackToOfficial: false,
  unavailable: false,
  precision: 'exact',
  ...extra,
})
export function pricePlanCell(
  modelKey: string,
  cell: PlanCellInput,
  day: string,
  benchmark: PlanBenchmarkId,
  // 必填：没有「默认探针」——缺省只能按浏览器本地时区取起点，正是跨时区出错的那个口子。
  probe: DayProbe,
): PlanCostBreakdown {
  if (benchmark !== 'official') {
    if (benchmark === 'alibaba-cn') {
      const cnEntry = alibabaCnCatalogEntry(modelKey)
      if (cnEntry !== undefined) {
        const probeMs = probe(day, 12)
        return zeroBreakdown({
          total: sumTierBuckets(cell, b => computeCostAt(cnEntry, b, probeMs)),
          cacheHitEstimated: false,
        })
      }
    }
    if (!isBenchmarkAvailable(benchmark)) return zeroBreakdown({ unavailable: true })
    const providerPrice = providerBenchmarkPrice(benchmark, modelKey)
    if (providerPrice === undefined) {
      const fallback = pricePlanCell(modelKey, cell, day, 'official', probe)
      return { ...fallback, fellBackToOfficial: fallback.total > 0 }
    }
    return zeroBreakdown({
      total: sumTierBuckets(cell, b => priceBandCost(providerPrice, b, 'USD')),
      cacheHitEstimated: providerPrice.cacheHitEstimated === true,
    })
  }

  const resolved = resolveCatalogKey(modelKey)
  if (!isPriced(resolved)) return zeroBreakdown()
  const entry = modelOf(resolved, { includeUserPrice: false })
  const { peak, offPeak, latencyBuckets, precision } = resolveTierBuckets(cell, day, entry.tierSemantics === 'latency', probe)
  if (latencyBuckets !== undefined) {
    return zeroBreakdown({ total: computeCostAt(entry, latencyBuckets, probe(day, 12)), precision })
  }
  const probePeak = probe(day, 10)
  const probeOff = probe(day, 20)
  const peakCost = peak === undefined ? 0 : computeCostAt(entry, peak, probePeak, undefined, 'peak')
  const offPeakCost = offPeak === undefined ? 0 : computeCostAt(entry, offPeak, probeOff, undefined, 'offPeak')
  const peakAtOffRate = peak === undefined ? 0 : computeCostAt(entry, peak, probeOff, undefined, 'offPeak')
  return zeroBreakdown({
    total: peakCost + offPeakCost,
    peak: peakCost,
    offPeak: offPeakCost,
    peakSavings: Math.max(0, peakCost - peakAtOffRate),
    precision,
  })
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

export function summarizePlanEstimates(
  stats: UsageStats,
  prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>,
  today: string = billingDay(stats.timezone),
): PlanEstimateSummary {
  const availableSiteSet = new Set<string>()
  const siteFilter = prefs.sites.length > 0 ? new Set(prefs.sites) : undefined
  const probe = dayProbeOf(stats.timezone)
  const benchmarkAvailable = isBenchmarkAvailable(prefs.benchmark)
  const byDay: Record<string, PlanSiteModelCost> = {}
  const byDayModel: Record<string, Record<string, number>> = {}
  const bySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const todayBySiteModel: Record<string, Record<string, PlanSiteModelCost>> = {}
  const fallbackSet = new Set<string>()
  let hasEstimatedCacheHit = false
  let anyUnavailable = false
  let todayPlanCalls = 0
  const monthPrefix = today.slice(0, 7)
  const yearPrefix = today.slice(0, 4)
  const monthSummary = emptyPeriod()
  const yearSummary = emptyPeriod()
  const allSummary = emptyPeriod()
  const dayPeriods: Record<string, PlanPeriodSummary> = {}

  for (const [day, models] of Object.entries(stats.byDayModelsSite ?? {})) {
    for (const [modelKey, sites] of Object.entries(models)) {
      for (const [siteKey, cell] of Object.entries(sites)) {
        if (siteKeyParts(siteKey).kind === 'unknown' || cell.calls <= 0) continue
        const hasPlanTokens = cell.planTierTokens !== undefined
          && (hasTokens(cell.planTierTokens.peak) || hasTokens(cell.planTierTokens.offPeak))
        const isPurePlan = cell.plan === true || (cell.plan === undefined && cell.cost === 0 && stats.byModel?.[modelKey]?.plan === true)
        const isMixedPlan = (cell.planCalls ?? 0) > 0 && hasPlanTokens
        if (!isPurePlan && !isMixedPlan) continue

        availableSiteSet.add(siteKey)
        if (siteFilter !== undefined && !siteFilter.has(siteKey)) continue
        const billedCalls = cell.planCalls !== undefined && cell.planCalls > 0 ? cell.planCalls : cell.calls
        // 识别计数与价目可用性、折算额是否为 0 无关（issue #171 建议①）。
        if (day === today) todayPlanCalls += billedCalls
        const allowBailianCatalog = prefs.benchmark === 'alibaba-cn' && alibabaCnCatalogEntry(modelKey) !== undefined
        if (!benchmarkAvailable && !allowBailianCatalog) {
          anyUnavailable = true
          continue
        }

        const priced = pricePlanCell(modelKey, cell, day, prefs.benchmark, probe)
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

        addPeriod(dayPeriods[day] ??= emptyPeriod(), priced, billedCalls)
        addPeriod(allSummary, priced, billedCalls)
        if (day.startsWith(monthPrefix)) addPeriod(monthSummary, priced, billedCalls)
        if (day.startsWith(yearPrefix)) addPeriod(yearSummary, priced, billedCalls)

        addSiteModel(bySiteModel, siteKey, modelKey, priced)
        if (day === today) addSiteModel(todayBySiteModel, siteKey, modelKey, priced)
      }
    }
  }

  const weekSummary = emptyPeriod()
  weekSummary.total = sinceMondayOf(dayPeriods, today, row => {
    weekSummary.peak += row.peak
    weekSummary.offPeak += row.offPeak
    weekSummary.peakSavings += row.peakSavings
    weekSummary.calls += row.calls
    if (row.total > 0) weekSummary.precision = mergePrecision(weekSummary.precision, row.precision)
    return row.total
  })

  return {
    today: dayPeriods[today] ?? emptyPeriod(),
    yesterday: dayPeriods[shiftDay(today, -1)] ?? emptyPeriod(),
    week: weekSummary,
    month: monthSummary,
    year: yearSummary,
    all: allSummary,
    byDay,
    byDayModel,
    bySiteModel,
    todayBySiteModel,
    availableSites: [...availableSiteSet].sort(),
    todayPlanCalls,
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
  const fixed = range === 'today' ? summary.today
    : range === 'week' ? summary.week
      : range === 'month' ? summary.month
        : range === 'all' ? summary.all
          : undefined
  if (fixed !== undefined) return fixed
  const start = range === '7d' ? shiftDay(today, -6) : custom?.start ?? ''
  const end = range === '7d' ? today : custom?.end ?? ''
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
  const day = billingDay(stats.timezone, turn.startedAt)
  let site = turn.planSite !== undefined && siteKeyParts(turn.planSite).kind !== 'unknown' ? turn.planSite : undefined
  let isPlan = site !== undefined
  if (!isPlan) {
    const resolvedKey = resolveCatalogKey(turn.model)
    const sites = stats.byDayModelsSite?.[day]?.[turn.model] ?? stats.byDayModelsSite?.[day]?.[resolvedKey]
    if (sites !== undefined) {
      const subSites: string[] = []
      let hasCash = false
      for (const [siteKey, cell] of Object.entries(sites)) {
        if (siteKeyParts(siteKey).kind === 'unknown' || cell.calls <= 0) continue
        if (cell.cost > 0) {
          hasCash = true
          break
        }
        const modelPlan = cell.plan === true || (cell.plan === undefined && (stats.byModel?.[turn.model]?.plan === true || stats.byModel?.[resolvedKey]?.plan === true))
        if (modelPlan) subSites.push(siteKey)
      }
      if (!hasCash && subSites.length === 1) {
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
  const priced = pricePlanCell(turn.model, syntheticCell, day, prefs.benchmark, dayProbeOf(stats.timezone))
  return { planCost: priced.total, isPlan: priced.total > 0 }
}
