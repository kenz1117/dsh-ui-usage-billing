/**
 * UsageHeatmap: dependency-free month calendar heatmap of daily cost.
 *
 * Styled after an "activity map": one large rounded cell per day with the
 * date number printed inside, laid out in a 7-column grid (Sunday-first).
 * Week-first data layout: each week is one array element of 7 cells, so the
 * grid auto-rows place them correctly without per-cell gridColumnStart hacks.
 * Cell intensity is the day's cost quantized to five levels against the month
 * maximum (mint-green gradient, like the reference activity map). Leading
 * slots before the 1st and trailing slots after the last day carry the
 * cross-month dates as gray placeholders; future days of this month render as
 * gray placeholders too. Hover shows the exact date and amount.
 */

import { useMemo, useState } from 'react'
import css from './UsageBilling.module.css'
import { zh } from './locales.ts'
import { convertFromCny, formatMoney, formatTokens, localDayStamp, type CostCurrency } from './pricing.ts'

/** One heatmap day. */
export interface HeatmapDay {
  /** ISO date `YYYY-MM-DD` (local calendar). */
  date: string
  /** Value to intensity-map (daily cost in CNY). */
  value: number
  /** 套餐外（实付按量）当日金额（仅开启订阅折算且含套餐额度时携带）。 */
  cashValue?: number
  /** 套餐内（折算额度）当日金额（仅开启订阅折算且含套餐额度时携带）。 */
  planValue?: number
}

/** A grid cell (placeholder = non-interactive gray slot, cross-month or future). */
interface Cell {
  date: string
  /** Printed date number (previous/next-month days keep their own number). */
  dayNum: number
  value: number
  cashValue?: number
  planValue?: number
  level: 0 | 1 | 2 | 3 | 4
  /** true = gray placeholder (leading previous month, future days, trailing next month). */
  placeholder: boolean
}

/* v1.5 光谱：青(轻)→蓝(中)→蓝实(高)→琥珀(爆量)。
   level 0 = 无活动（浅灰占位 / 未来日）。
   与 hero 渐变弧、subscription 蓝底卡形成「数据光谱」统一设计语言。 */
const LEVEL_COLORS: readonly string[] = [
  'color-mix(in srgb, var(--dsb-3) 70%, transparent)',
  'color-mix(in srgb, var(--ds-cyan) 30%, var(--dsb-3))',
  'color-mix(in srgb, var(--ds-blue) 60%, var(--dsb-3))',
  'var(--ds-blue)',
  'var(--ds-amber)',
]

/** 月份缩写（年度热力图横轴标签，GitHub 风格）。 */
const MONTH_ABBR: readonly string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Local-time `YYYY-MM-DD` stamp (matches the dashboard's day keys). */
const dayStamp = (date: Date): string => localDayStamp(date.getTime())

/**
 * Build the current-month cells arranged in week rows (Sunday-first).
 * The grid is a complete calendar month view: leading slots before the 1st
 * carry the previous month's date number, trailing slots after the last day
 * carry the next month's date number, and every future day of this month is a
 * gray placeholder — so the rectangle always fills whole weeks, like the
 * reference activity map.
 */
function buildMonthWeeks(days: readonly HeatmapDay[], now: Date): Cell[][] {
  const byDate = new Map<string, HeatmapDay>()
  for (const day of days) byDate.set(day.date, day)
  let max = 0
  for (const day of byDate.values()) if (day.value > max) max = day.value

  const year = now.getFullYear()
  const month = now.getMonth()
  const today = now.getDate()
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  // The 1st of this month falls on which Sunday-first weekday?
  const firstDow = new Date(year, month, 1).getDay()
  // Full month view: leading previous month + all current-month days.
  const totalCells = firstDow + daysInMonth
  const totalWeeks = Math.ceil(totalCells / 7)
  const weeks: Cell[][] = []

  for (let week = 0; week < totalWeeks; week += 1) {
    const row: Cell[] = []
    for (let col = 0; col < 7; col += 1) {
      const cellIndex = week * 7 + col
      const dayNum = cellIndex - firstDow + 1
      if (dayNum < 1) {
        // 上月补位：灰色卡片，显示其自身日期数字（与参考图首行一致）。
        const d = new Date(year, month, dayNum)
        row.push({ date: dayStamp(d), dayNum: d.getDate(), value: 0, level: 0, placeholder: true })
        continue
      }
      if (dayNum > daysInMonth) {
        // 下月补位：灰色卡片，显示其自身日期数字，凑满最后一行。
        const d = new Date(year, month + 1, dayNum - daysInMonth)
        row.push({ date: dayStamp(d), dayNum: d.getDate(), value: 0, level: 0, placeholder: true })
        continue
      }
      const date = new Date(year, month, dayNum)
      const iso = dayStamp(date)
      const dayEntry = byDate.get(iso)
      const value = dayEntry?.value ?? 0
      let level: 0 | 1 | 2 | 3 | 4 = 0
      if (value > 0 && max > 0) {
        const scaled = Math.ceil((value / max) * 4)
        level = (Math.min(4, Math.max(1, scaled)) as 1 | 2 | 3 | 4)
      }
      // 未来日期（> today）无花费，按灰色占位处理。
      const isFuture = dayNum > today
      row.push({
        date: iso,
        dayNum,
        value: isFuture ? 0 : value,
        ...(!isFuture && dayEntry?.cashValue !== undefined ? { cashValue: dayEntry.cashValue } : {}),
        ...(!isFuture && dayEntry?.planValue !== undefined ? { planValue: dayEntry.planValue } : {}),
        level: isFuture ? 0 : level,
        placeholder: isFuture,
      })
    }
    weeks.push(row)
  }
  return weeks
}

/**
 * Build the GitHub-style year cells (column = week, row = Sunday..Saturday),
 * covering the last `weekCount` weeks up to the current week. Future days
 * render as level-0 gray; the column-flow grid lays each week's 7 cells
 * vertically. The half-year view (Codex-style shareable image) reuses this
 * with `weekCount = 26`.
 */
function buildYearWeeks(days: readonly HeatmapDay[], now: Date, weekCount = 52): Cell[][] {
  const byDate = new Map<string, HeatmapDay>()
  for (const day of days) byDate.set(day.date, day)
  let max = 0
  for (const day of byDate.values()) if (day.value > max) max = day.value

  const today = dayStamp(now)
  const thisSunday = new Date(now)
  thisSunday.setHours(0, 0, 0, 0)
  thisSunday.setDate(thisSunday.getDate() - thisSunday.getDay())
  const firstSunday = new Date(thisSunday)
  firstSunday.setDate(thisSunday.getDate() - (weekCount - 1) * 7)

  const weeks: Cell[][] = []
  for (let week = 0; week < weekCount; week += 1) {
    const row: Cell[] = []
    for (let dow = 0; dow < 7; dow += 1) {
      const date = new Date(firstSunday)
      date.setDate(firstSunday.getDate() + week * 7 + dow)
      const iso = dayStamp(date)
      const future = iso > today
      const dayEntry = byDate.get(iso)
      const value = future ? 0 : (dayEntry?.value ?? 0)
      let level: 0 | 1 | 2 | 3 | 4 = 0
      if (!future && value > 0 && max > 0) {
        const scaled = Math.ceil((value / max) * 4)
        level = (Math.min(4, Math.max(1, scaled)) as 1 | 2 | 3 | 4)
      }
      row.push({
        date: iso,
        dayNum: date.getDate(),
        value,
        ...(!future && dayEntry?.cashValue !== undefined ? { cashValue: dayEntry.cashValue } : {}),
        ...(!future && dayEntry?.planValue !== undefined ? { planValue: dayEntry.planValue } : {}),
        level,
        placeholder: future,
      })
    }
    weeks.push(row)
  }
  return weeks
}

/**
 * Render the month or week-column heatmap.
 * @param props.days - daily value rows (keys are `YYYY-MM-DD`); the value's
 *   meaning follows `props.unit` (CNY cost or raw token count).
 * @param props.currency - display currency for the hover amount (cost unit).
 * @param props.now - anchor date (defaults to today); injectable for tests.
 * @param props.t - locale function (used for the legend labels).
 * @param props.range - `month` (calendar month), `half` (last 26 weeks, large
 *   cells — the screenshot-friendly Codex-style view) or `year` (last 52
 *   weeks, GitHub style).
 * @param props.unit - value metric: `cost` (default, money formatting) or
 *   `tokens` (compact token formatting).
 */
export function UsageHeatmap({ days, currency, now, t, range = 'month', unit = 'cost', planLabels }: { days: readonly HeatmapDay[]; currency: CostCurrency; now?: Date; range?: 'month' | 'half' | 'year'; unit?: 'cost' | 'tokens'; planLabels?: { parenBoth: string; parenOnly: string }; t: (key: 'costAbbr' | 'noData' | 'heatmapLess' | 'heatmapMore') => string }): React.ReactNode {
  const [hover, setHover] = useState<Cell | null>(null)
  const money = (cny: number): string => formatMoney(convertFromCny(cny, currency), currency)
  const labels = planLabels ?? { parenBoth: zh.planSplitParenBoth, parenOnly: zh.planSplitParenOnly }
  const fmt = (value: number): string => (unit === 'tokens' ? formatTokens(value) : money(value))
  const fmtCell = (cell: Cell): string => {
    if (unit !== 'cost' || cell.planValue === undefined || cell.planValue <= 0) return fmt(cell.value)
    const cash = cell.cashValue ?? 0
    return cash > 0
      ? `${money(cell.value)}${labels.parenBoth.replace('{cash}', money(cash)).replace('{plan}', money(cell.planValue))}`
      : `${money(cell.value)}${labels.parenOnly}`
  }
  // monthWeeks 无条件计算，保证跨 range 切换时 hooks 顺序稳定。
  const monthWeeks = useMemo(() => buildMonthWeeks(days, now ?? new Date()), [days, now])
  /* v1.5：当日格子加琥珀描边。提前 dayStamp(now) 一次，渲染时字符串相等
     比对；跨日刷新（轮询 30s）会自然重算，cell 重新挂载 data-today。 */
  const todayKey = dayStamp(now ?? new Date())

  if (range !== 'month') {
    // Week-column views (half/year): compact per-week column grid; the half
    // view enlarges cells via the CSS `.heatmapHalf` overrides.
    const weekCount = range === 'half' ? 26 : 52
    const yearWeeks = buildYearWeeks(days, now ?? new Date(), weekCount)
    // 月份标签：每列一周，月初列标注月份缩写（与参考图的横轴月份一致）。
    const monthLabels: { index: number; label: string }[] = []
    let lastMonth = -1
    yearWeeks.forEach((week, i) => {
      const m = Number(week[0]?.date.slice(5, 7) ?? 0)
      if (m !== lastMonth) {
        monthLabels.push({ index: i, label: MONTH_ABBR[m - 1] ?? '' })
        lastMonth = m
      }
    })
    // 左侧周几标注：参考图只标 Mon / Wed / Fri（周日起始，行号 1 / 3 / 5）。
    const weekdayRows: readonly { label: string; row: number }[] = [
      { label: 'Mon', row: 1 },
      { label: 'Wed', row: 3 },
      { label: 'Fri', row: 5 },
    ]
    return (
      <div
        className={css.heatmapYear + (range === 'half' ? ' ' + css.heatmapHalf : '')}
        data-testid={range === 'half' ? 'heatmap-half' : 'heatmap-year'}
      >
        <div className={css.heatmapYearBody}>
          <div className={css.heatmapYearWeekdays} aria-hidden="true">
            {weekdayRows.map(item => (
              <span key={item.label} className={css.heatmapYearWeekday} style={{ gridRow: item.row }}>{item.label}</span>
            ))}
          </div>
          <div className={css.heatmapYearScroll}>
            <div className={css.heatmapYearMonths} aria-hidden="true" data-testid="heatmap-year-months">
              {monthLabels.map(m => (
                <span key={m.index} className={css.heatmapYearMonth} style={{ gridColumn: m.index + 1 }}>{m.label}</span>
              ))}
            </div>
            <div className={css.heatmapYearGrid} role="img" aria-label="yearly cost heatmap" data-testid="heatmap-year-grid">
              {yearWeeks.flat().map(cell => (
                <button
                  key={cell.date}
                  type="button"
                  className={css.heatmapYearCell}
                  data-testid="heatmap-year-cell"
                  data-level={cell.level}
                  data-today={cell.date === todayKey ? 'true' : undefined}
                  style={{ background: LEVEL_COLORS[cell.level] }}
                  title={`${cell.date} · ${fmtCell(cell)}`}
                  aria-label={`${cell.date}: ${fmtCell(cell)}`}
                  /* 无 onClick 的纯展示格：移出 Tab 序列（半年/年视图 371 个格子，
                  否则逐格都是无操作停留点）；屏幕阅读器经 role=img 容器读汇总。 */
                  tabIndex={-1}
                />
              ))}
            </div>
          </div>
        </div>
        <div className={css.heatmapFooter}>
          <span>{t('heatmapLess')}</span>
          <span className={css.heatmapLegend}>
            {LEVEL_COLORS.map((color, level) => <i key={level} style={{ background: color }} />)}
          </span>
          <span>{t('heatmapMore')}</span>
        </div>
      </div>
    )
  }

  return (
    <div className={css.heatmap}>
      <div className={css.heatmapGrid} role="img" aria-label="daily cost heatmap">
        {monthWeeks.map(week =>
          week.map((cell) => {
            if (cell.placeholder) return <div key={cell.date} className={css.heatmapCellEmpty}>{cell.dayNum}</div>
            return (
              <button
                key={cell.date}
                type="button"
                className={css.heatmapCell}
                data-testid="heatmap-cell"
                data-level={cell.level}
                data-today={cell.date === todayKey ? 'true' : undefined}
                style={{ background: LEVEL_COLORS[cell.level] }}
                title={`${cell.date} · ${fmtCell(cell)}`}
                aria-label={`${cell.date}: ${fmtCell(cell)}`}
                onMouseEnter={() => { setHover(cell) }}
                onMouseLeave={() => { setHover(null) }}
                onFocus={() => { setHover(cell) }}
                onBlur={() => { setHover(null) }}
              >
                {cell.dayNum}
              </button>
            )
          }),
        )}
      </div>
      <div className={css.heatmapFooter}>
        <span>{t('heatmapLess')}</span>
        <span className={css.heatmapLegend}>
          {LEVEL_COLORS.map((color, level) => <i key={level} style={{ background: color }} />)}
        </span>
        <span>{t('heatmapMore')}</span>
        {hover !== null && (
          <span className={css.heatmapHover} data-testid="heatmap-hover">
            {hover.date} · {fmtCell(hover)}
          </span>
        )}
      </div>
    </div>
  )
}
