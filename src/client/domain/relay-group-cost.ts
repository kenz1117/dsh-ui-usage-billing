import { isOfficialApiHostname, siteKeyParts } from '../../pricing-shared.ts'
import type { UsageStats } from './types.ts'

export const RELAY_GROUP_STORAGE_KEY = 'dsh.ui-usage-billing.relay-group-history'

/** One user-declared tariff for this exact site and stats model key, in host calendar days. */
export interface RelayGroupPeriod {
  origin: string
  model: string
  group: string
  effectiveDay: string
  /** The group changed during this day. Only later days can use this tariff. */
  startsMidday?: boolean
  multiplier: number
  cnyPerSiteUsd: number
  baseUsdPerMillion: { input: number; output: number; cacheHit?: number; cacheWrite?: number }
}

export interface RelayGroupScope { origin: string; model?: string; fromDay?: string; toDay?: string }
export interface RelayGroupEstimate {
  /** Covered subtotals only. Null means there were no priced calls. */
  estimatedCny: number | null
  faceUsd: number | null
  pricedCalls: number
  /** Calls definitely at this site, with insufficient pricing or mixed token buckets. */
  missingCalls: number
  /** Calls whose origin is absent/unknown and might be in scope. */
  unattributedCalls: number
  planCalls: number
  partial: boolean
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
function own<T>(map: Record<string, T> | undefined, key: string): T | undefined {
  return record(map) && Object.hasOwn(map, key) ? map[key] : undefined
}
const label = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '' && s === s.trim()
function dayStamp(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s)) return false
  const ms = Date.parse(s + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s
}
function canonicalOrigin(s: unknown): URL | undefined {
  if (typeof s !== 'string' || !/^https?:\/\//.test(s)) return
  try {
    const url = new URL(s)
    // Persist/render only the wire-format origin. Never echo a path, query or credentials.
    if (url.origin === s) return url
  } catch { /* Malformed legacy source. */ }
}
export function isRelayGroupOrigin(s: unknown): s is string {
  const url = canonicalOrigin(s)
  return !!url && !isOfficialApiHostname(url.hostname)
}

function isPeriod(v: unknown): v is RelayGroupPeriod {
  if (!record(v) || !isRelayGroupOrigin(v.origin) || !label(v.model) || !label(v.group) || !dayStamp(v.effectiveDay)
    || (v.startsMidday !== undefined && typeof v.startsMidday !== 'boolean')
    || !nonnegative(v.multiplier) || !nonnegative(v.cnyPerSiteUsd)) return false
  const p = v.baseUsdPerMillion
  return record(p) && nonnegative(p.input) && nonnegative(p.output)
    && (p.cacheHit === undefined || nonnegative(p.cacheHit)) && (p.cacheWrite === undefined || nonnegative(p.cacheWrite))
    && Object.keys(p).every(k => ['input', 'output', 'cacheHit', 'cacheWrite'].includes(k))
    && Object.keys(v).every(k => ['origin', 'model', 'group', 'effectiveDay', 'startsMidday', 'multiplier', 'cnyPerSiteUsd', 'baseUsdPerMillion'].includes(k))
}
function validHistory(v: unknown): v is RelayGroupPeriod[] {
  if (!Array.isArray(v)) return false
  const keys = new Set<string>()
  for (const period of v) {
    if (!isPeriod(period)) return false
    const key = JSON.stringify([period.origin, period.model, period.effectiveDay])
    if (keys.has(key)) return false
    keys.add(key)
  }
  return true
}

/** Pure localStorage codec. A corrupt or newer document stays distinguishable from no settings. */
export function parseRelayGroupHistory(raw: string | null): RelayGroupPeriod[] | null {
  if (raw === null) return []
  try {
    const doc: unknown = JSON.parse(raw)
    return record(doc) && doc.version === 1 && Object.keys(doc).every(k => k === 'version' || k === 'periods')
      && validHistory(doc.periods) ? doc.periods : null
  } catch { return null }
}
export function serializeRelayGroupHistory(periods: readonly RelayGroupPeriod[]): string | null {
  return validHistory(periods) ? JSON.stringify({ version: 1, periods }) : null
}

type SiteCell = NonNullable<UsageStats['byDayModelsSite']>[string][string][string]
const tokenFields = ['input', 'output', 'cacheHit', 'cacheMiss', 'cacheWrite'] as const
function validTokens(cell: SiteCell): boolean {
  const { input, output, cacheMiss, cacheHit, cacheWrite = 0 } = cell
  return [input, output, cacheMiss, cacheHit, cacheWrite].every(count) && input === cacheHit + cacheMiss && cacheWrite <= cacheMiss
    && (cell.calls > 0 || (input === 0 && output === 0))
}
function searchCount(cell: { calls: number }): number {
  const searches = 'searchCalls' in cell ? cell.searchCalls : undefined
  return count(searches) && searches <= cell.calls ? searches : 0
}
function faceValue(cell: SiteCell, tariff: RelayGroupPeriod): number | undefined {
  const { output, cacheMiss, cacheHit, cacheWrite = 0 } = cell
  if (!validTokens(cell)) return
  if (tariff.multiplier === 0) return 0
  const price = tariff.baseUsdPerMillion
  if ((cacheHit > 0 && price.cacheHit === undefined) || (cacheWrite > 0 && price.cacheWrite === undefined)) return
  // input includes hits, while cacheMiss includes writes. Each token gets exactly one price.
  return ((cacheMiss - cacheWrite) * price.input + cacheWrite * (price.cacheWrite ?? 0)
    + cacheHit * (price.cacheHit ?? 0) + output * price.output) / 1_000_000 * tariff.multiplier
}

/** byTurn sums multiple calls using their last model/source, omits compaction and is capped.
 * Only the day × model × site cube has attributable usage. Its cost is CNY, never site USD. */
export function estimateRelayGroupCost(stats: UsageStats, periods: readonly RelayGroupPeriod[], scope: RelayGroupScope): RelayGroupEstimate {
  const result: RelayGroupEstimate = { faceUsd: null, estimatedCny: null, pricedCalls: 0, missingCalls: 0, unattributedCalls: 0, planCalls: 0,
    partial: !!stats.sessionListError || !!stats.unreadableSessions || !!stats.staleSnapshot }
  if (!isRelayGroupOrigin(scope.origin) || (scope.fromDay !== undefined && !dayStamp(scope.fromDay)) || (scope.toDay !== undefined && !dayStamp(scope.toDay))
    || (scope.fromDay && scope.toDay && scope.fromDay > scope.toDay) || !validHistory(periods)) return { ...result, partial: true }

  const timelines = new Map<string, RelayGroupPeriod[]>()
  for (const p of periods) {
    if (p.origin !== scope.origin || (scope.model !== undefined && scope.model !== p.model)) continue
    const list = timelines.get(p.model) ?? []
    list.push(p)
    timelines.set(p.model, list)
  }
  for (const list of timelines.values()) list.sort((a, b) => b.effectiveDay.localeCompare(a.effectiveDay))
  const siteKey = `site:${scope.origin}`
  let datedCalls = 0
  const days = new Set([...Object.keys(stats.byDay), ...Object.keys(stats.byDayModels ?? {}), ...Object.keys(stats.byDayModelsSite ?? {})])
  for (const day of days) {
    const parent = own(stats.byDayModels, day)
    const cube = own(stats.byDayModelsSite, day)
    if ((parent !== undefined && !record(parent)) || (cube !== undefined && !record(cube)) || !dayStamp(day)) {
      result.partial = true
      continue
    }
    const models = new Set([...Object.keys(parent ?? {}), ...Object.keys(cube ?? {})])
    const inWindow = dayStamp(day) && (!scope.fromDay || day >= scope.fromDay) && (!scope.toDay || day <= scope.toDay)
    let dayCalls = 0
    for (const model of models) {
      if (scope.model !== undefined && model !== scope.model) continue
      const sites = own(cube, model)
      const whole = own(parent, model)
      const cells = Object.values(sites ?? {})
      if ((sites !== undefined && !record(sites)) || (whole !== undefined && !count(whole?.calls))
        || cells.some(c => !count(c?.calls))) {
        result.partial = true
        if (count(whole?.calls)) {
          dayCalls += whole.calls
          if (inWindow) result.unattributedCalls += whole.calls
        }
        continue
      }
      const siteCalls = cells.reduce((sum, c) => sum + c.calls, 0)
      dayCalls += whole?.calls ?? siteCalls
      if (!inWindow) continue
      // Legacy ledger rows can lack site detail. Never assign the residual to the selected site.
      if (whole && (siteCalls > whole.calls || !validTokens(whole) || cells.some(c => !validTokens(c)) || tokenFields.some(key => {
        const subtotal = cells.reduce((sum, c) => sum + (c[key] ?? 0), 0)
        const total = whole[key] ?? 0
        return subtotal > total || (siteCalls === whole.calls && subtotal !== total)
      }))) {
        result.unattributedCalls += whole.calls
        result.partial = true
        continue
      }
      const unknownCalls = Object.entries(sites ?? {}).reduce((sum, [key, c]) => {
        const source = siteKeyParts(key)
        return source.kind === 'unknown' || (source.kind === 'site' && key !== `site:${source.origin}`)
          ? sum + c.calls - searchCount(c) : sum
      }, 0)
      // Search requests go straight to DeepSeek. Even legacy rows without site detail
      // can prove these particular calls are outside every relay tariff.
      const residual = whole ? whole.calls - siteCalls : 0
      const residualSearches = whole ? Math.max(0, searchCount(whole) - cells.reduce((sum, c) => sum + searchCount(c), 0)) : 0
      result.unattributedCalls += Math.max(0, residual - residualSearches) + unknownCalls
      const cell = own(sites, siteKey)
      if (!cell || !cell.calls) continue
      const globalPlan = own(stats.byModel, model)?.plan === true
      const plans = cell.planCalls ?? ((cell.plan ?? globalPlan) === true ? cell.calls : 0)
      const searches = cell.searchCalls === undefined ? 0 : cell.searchCalls
      if (!count(plans) || !count(searches) || plans + searches > cell.calls
        || (cell.plan !== undefined && typeof cell.plan !== 'boolean') || cell.planCalls === null
        || ((cell.plan === true || globalPlan) && plans !== cell.calls)) { result.missingCalls += cell.calls; continue }
      result.planCalls += plans
      const billable = cell.calls - plans - searches
      if (!billable) continue
      const p = timelines.get(model)?.find(t => t.effectiveDay <= day)
      const usd = plans === 0 && p && !(p.startsMidday && p.effectiveDay === day) ? faceValue(cell, p) : undefined
      const newUsd = (result.faceUsd ?? 0) + (usd ?? NaN)
      const newCny = (result.estimatedCny ?? 0) + (usd ?? NaN) * (p?.cnyPerSiteUsd ?? NaN)
      if (!Number.isFinite(newUsd) || !Number.isFinite(newCny)) { result.missingCalls += billable; continue }
      result.pricedCalls += billable
      result.faceUsd = newUsd
      result.estimatedCny = newCny
    }
    const dayTotal = own(stats.byDay, day)
    if (scope.model === undefined && dayTotal && count(dayTotal.calls)) {
      const gap = Math.max(0, dayTotal.calls - dayCalls)
      if (inWindow) result.unattributedCalls += gap
      dayCalls += gap
    }
    if (dayStamp(day)) datedCalls += dayCalls
  }
  // Old snapshots without enough dated rows cannot substantiate even an empty date filter.
  const modelTotal = scope.model === undefined ? undefined : own(stats.byModel, scope.model)
  const totalCalls = scope.model === undefined ? stats.total?.calls : modelTotal?.calls
  if (scope.model !== undefined && !modelTotal && stats.total?.calls > 0 && !Object.keys(stats.byModel ?? {}).length) result.partial = true
  if (count(totalCalls) && totalCalls > datedCalls) {
    result.partial = true
    if (!scope.fromDay && !scope.toDay) result.unattributedCalls += totalCalls - datedCalls
  }
  result.partial ||= result.missingCalls + result.unattributedCalls > 0
  return result
}
