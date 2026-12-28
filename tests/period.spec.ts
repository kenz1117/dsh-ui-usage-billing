import { describe, expect, it } from 'vitest'
import { billingClock, billingDay, billingDayStartMs, calendarDays, kpiHistory, relativeChange, shiftDay } from '../src/client/domain/period.ts'

const yesterday = { calls: 40, cost: 6.102, input: 100, output: 40, cacheHit: 70, cacheMiss: 30 }
const today = { calls: 80, cost: 7.3224, input: 200, output: 80, cacheHit: 160, cacheMiss: 40 }
const days = { '2026-11-30': yesterday, '2026-12-01': today }

describe('calendar-aligned costs and comparisons', () => {
  it('compares per-call averages, not daily spend, across a month boundary', () => {
    const history = kpiHistory(days, '2026-12-01', 'today', today)
    expect(relativeChange(today.cost, yesterday.cost)).toBeCloseTo(20)
    expect(history.delta.avg).toBeCloseTo(-40)
    expect(history.delta.hit).toBeCloseTo(10)
    expect(history.delta.calls).toBeCloseTo(100)
    expect(history.series.slice(-2).map(s => s.avg)).toEqual([yesterday.cost / 40, today.cost / 80])
    expect(history.value).toEqual(history.series.at(-1))
  })
  it('keeps idle days and never silently substitutes the last active day', () => {
    const history = kpiHistory({ '2026-11-29': yesterday }, '2026-12-01', 'today', today)
    expect(history.series).toHaveLength(7)
    expect(history.series.at(-2)).toMatchObject({ calls: 0, avg: undefined, hit: undefined })
    expect(history.delta.avg).toBeUndefined()
    expect(history.delta.calls).toBeUndefined()
    expect(relativeChange(4, 0)).toBeUndefined()
  })
  it('compares two disjoint seven-day windows with weighted averages and no unrelated daily changes', () => {
    const series = { ...days, '2026-11-24': yesterday, '2026-11-18': today, '2026-11-17': { ...today, cost: 400 } }
    const compare = kpiHistory(series, '2026-12-01', '7d', { ...today, calls: 120, cost: today.cost + yesterday.cost })
    expect(compare.delta.avg).toBeCloseTo(0)
    for (const range of ['month', 'all', 'week', 'custom'] as const) {
      const result = kpiHistory(series, '2026-12-01', range, today)
      expect(result.delta.hit).toBeUndefined()
      expect(result.series).toEqual([])
    }
  })
  it('uses host timezone and calendar arithmetic across DST and year boundaries', () => {
    const time = Date.parse('2026-12-31T18:00Z')
    expect(billingDay({ name: 'Asia/Shanghai', offset: 'UTC+08:00' }, time)).toBe('2027-01-01')
    expect(billingDay({ name: 'unknown-zone', offset: 'UTC+08:00' }, time)).toBe('2027-01-01')
    expect(billingClock({ name: 'Asia/Shanghai', offset: 'UTC+08:00' }, time)).toBe('02:00:00')
    expect(billingClock({ name: 'unknown-zone', offset: 'UTC+08:00' }, time)).toBe('02:00:00')
    expect(calendarDays('2026-03-09', 3)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09'])
  })
  it('starts a day key in the host timezone, not in the browser timezone (across DST too)', () => {
    // 日键属于宿主：同一天 00:00 对应的时刻只由宿主时区决定，与运行用例的机器时区无关。
    expect(billingDayStartMs({ name: 'Asia/Shanghai', offset: 'UTC+08:00' }, '2026-12-15')).toBe(Date.parse('2026-12-15T00:00:00+08:00'))
    expect(billingDayStartMs({ name: 'America/New_York', offset: 'UTC-05:00' }, '2026-12-15')).toBe(Date.parse('2026-12-15T00:00:00-05:00'))
    // 夏令时：纽约 2026-03-08 凌晨 02:00 拨快到 03:00（当天 00:00 仍是 EST），伦敦 03-29 01:00 切到 BST。
    expect(billingDayStartMs({ name: 'America/New_York', offset: 'UTC-05:00' }, '2026-03-08')).toBe(Date.parse('2026-03-08T00:00:00-05:00'))
    expect(billingDayStartMs({ name: 'America/New_York', offset: 'UTC-05:00' }, '2026-03-09')).toBe(Date.parse('2026-03-09T00:00:00-04:00'))
    expect(billingDayStartMs({ name: 'Europe/London', offset: 'UTC+00:00' }, '2026-03-29')).toBe(Date.parse('2026-03-29T00:00:00Z'))
    expect(billingDayStartMs({ name: 'Europe/London', offset: 'UTC+00:00' }, '2026-03-30')).toBe(Date.parse('2026-03-30T00:00:00+01:00'))
    // 与 billingDay 互为逆运算：起点与次日起点的前一毫秒都落回同一个日键（夏令时切换日不是 24 小时，不能按固定时长推）。
    for (const zone of [{ name: 'America/New_York', offset: 'UTC-05:00' }, { name: 'Pacific/Auckland', offset: 'UTC+13:00' }, { name: 'Asia/Kolkata', offset: 'UTC+05:30' }]) {
      for (const day of ['2026-12-15', '2026-03-08', '2026-06-30']) {
        expect(billingDay(zone, billingDayStartMs(zone, day))).toBe(day)
        expect(billingDay(zone, billingDayStartMs(zone, shiftDay(day, 1)) - 1)).toBe(day)
      }
    }
    // 回落顺序与 billingDay 一致：ICU 不认识的时区名 → 偏移量；没有时区 → 浏览器本地时区；无效日期 → NaN。
    expect(billingDayStartMs({ name: 'unknown-zone', offset: 'UTC+08:00' }, '2026-12-15')).toBe(Date.parse('2026-12-15T00:00:00+08:00'))
    expect(billingDayStartMs(undefined, '2026-12-15')).toBe(new Date('2026-12-15T00:00:00').getTime())
    expect(billingDayStartMs({ name: 'Asia/Shanghai', offset: 'UTC+08:00' }, 'not-a-day')).toBeNaN()
  })
})
