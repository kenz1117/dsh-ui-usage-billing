import { localDayStamp } from '../pricing.ts'
import { dayTokensOf } from './streak.ts'
import type { AvgCostRange, KpiDayRow, UsageStats } from './types.ts'
import { sumByDayCustomRange } from './week.ts'

function offsetMinutesOf(offset: string): number | undefined {
  const match = /^UTC([+-])(\d{2}):(\d{2})$/.exec(offset)
  if (!match) return undefined
  return (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1)
}

function offsetTime(offset: string, time: number): string | undefined {
  const minutes = offsetMinutesOf(offset)
  return minutes === undefined ? undefined : new Date(time + minutes * 60_000).toISOString()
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

/**
 * 宿主时区里日期键 `day` 的 00:00（毫秒；无效日期返回 NaN）。日键属于聚合宿主，起点必须按
 * 宿主时区取——`new Date(day + 'T00:00:00')` 按**浏览器本地时区**解析，远程访问（两边时区不同）
 * 时会差出若干小时、甚至落到别的日子（订阅折算的峰谷探针在 `1.8.17-alpha.2` 上即此问题）。
 * 回落顺序与 {@link billingDay} 一致：时区名 → 偏移量 → 浏览器本地时区。
 */
export function billingDayStartMs(zone: UsageStats['timezone'], day: string): number {
  const wallMidnight = Date.parse(`${day}T00:00:00Z`)
  if (!Number.isFinite(wallMidnight)) return Number.NaN
  if (zone?.name) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone.name, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      })
      const asUtc = (time: number): number => {
        const p = Object.fromEntries(parts.formatToParts(time).map((part) => [part.type, part.value]))
        return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second))
      }
      // 偏移量随时刻变（夏令时）：先用估算时刻的偏移量求一次，再用求出的时刻重取一次。
      let start = wallMidnight - (asUtc(wallMidnight) - wallMidnight)
      start = wallMidnight - (asUtc(start) - start)
      return start
    } catch {
      // Older hosts may supply a zone unknown to the browser's ICU.
    }
  }
  const minutes = zone === undefined ? undefined : offsetMinutesOf(zone.offset)
  return minutes === undefined ? new Date(`${day}T00:00:00`).getTime() : wallMidnight - minutes * 60_000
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
