import { localDayStamp } from '../pricing.ts'
import { dayTokensOf } from './streak.ts'
import type { AvgCostRange, KpiDayRow, UsageStats } from './types.ts'
import { sumByDayCustomRange } from './week.ts'

function offsetTime(offset: string, time: number): string | undefined {
  const match = /^UTC([+-])(\d{2}):(\d{2})$/.exec(offset)
  if (!match) return undefined
  const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1)
  return new Date(time + minutes * 60_000).toISOString()
}

/** Day keys belong to the aggregation host. Do calendar arithmetic on dates, not elapsed hours. */
export function billingDay(zone: UsageStats['timezone'], now = Date.now()): string {
  if (zone?.name) {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone: zone.name, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
    } catch {
      // Older hosts may supply a zone unknown to the browser's ICU.
      return offsetTime(zone.offset, now)?.slice(0, 10) ?? localDayStamp(now)
    }
  }
  return localDayStamp(now)
}

export function billingClock(zone: UsageStats['timezone'], time: number): string {
  if (zone?.name) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: zone.name, timeStyle: 'medium', hourCycle: 'h23' }).format(time)
    } catch {
      const local = offsetTime(zone.offset, time)
      if (local) return local.slice(11, 19)
    }
  }
  return new Date(time).toTimeString().slice(0, 8)
}

export function shiftDay(date: string, offset: number): string {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

export function calendarDays(end: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftDay(end, i + 1 - count))
}

export function relativeChange(current?: number, previous?: number): number | undefined {
  return current === undefined || !previous ? undefined : 100 * (current - previous) / previous
}

function metrics(row?: KpiDayRow) {
  const tokens = row ? row.cacheHit + row.cacheMiss : 0
  return {
    avg: row?.calls ? row.cost / row.calls : undefined,
    hit: row && tokens ? row.cacheHit / tokens * 100 : undefined,
    calls: row?.calls ?? 0,
    tokens: row ? dayTokensOf(row) : 0,
  }
}

/** No implicit "last active day". Compare only complete, explicitly named periods. */
export function kpiHistory(byDay: Record<string, KpiDayRow>, today: string, range: AvgCostRange, current: KpiDayRow) {
  const value = metrics(current)
  const days = range === 'today' || range === '7d' ? calendarDays(today, 7) : []
  const series = days.map(day => metrics(byDay[day]))
  const previous = range === 'today' ? byDay[shiftDay(today, -1)]
    : range === '7d' ? sumByDayCustomRange(byDay, shiftDay(today, -13), shiftDay(today, -7))
    : undefined
  const prior = metrics(previous)
  const delta = {
    avg: relativeChange(value.avg, prior.avg),
    calls: relativeChange(value.calls, prior.calls),
    tokens: relativeChange(value.tokens, prior.tokens),
    hit: value.hit === undefined || prior.hit === undefined ? undefined : value.hit - prior.hit,
  }
  return { value, delta, series }
}
