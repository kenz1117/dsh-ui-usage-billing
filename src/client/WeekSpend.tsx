import { useId, useState } from 'react'
import type { TrendPoint } from './TrendChart.tsx'
import css from './UsageBilling.module.css'

/** Reuse the trend tab's calendar days, including idle days, regardless of the KPI range. */
export function WeekSpend({ trend, label, money, open }: {
  trend: readonly TrendPoint[]
  label: string
  money: (value: number) => string
  open: () => void
}) {
  const fill = useId()
  const [index, select] = useState<number>()
  const week = trend.slice(-7)
  const last = week.length - 1
  if (last < 1) return null
  const max = Math.max(...week.map(day => day.cost))

  // A valid week with no spend still has seven readings on the zero baseline.
  const points = week.map(({ cost }, i) => ({ x: i * 50, y: max > 0 ? 60 - cost / max * 52 : 60 }))
  const line = points.map(({ x, y }, i) => i
    ? `C${x - 30} ${points[i - 1]!.y} ${x - 20} ${y} ${x} ${y}`
    : `M0 ${y}`).join(' ')
  const focus = Math.min(index ?? last, last)
  const date = (i: number) => week[i]!.date.slice(5).replace('-', '/')
  return (
    <button type="button" className={css.weekSpend} data-testid="billing-week-spend"
      aria-label={label} aria-keyshortcuts="ArrowLeft ArrowRight" aria-describedby={fill + '-value'} onClick={open}
      onPointerLeave={() => select(undefined)} onBlur={() => select(undefined)}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        select((focus + week.length + (event.key === 'ArrowRight' ? 1 : -1)) % week.length)
      }}
    >
      <span className={css.weekCaption}>
        <span>{label} <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M2 10 10 2M3 2h7v7" /></svg></span>
        <span id={fill + '-value'} aria-live="polite">
          {index === undefined ? date(0) + ' – ' + date(last) : date(focus) + ' · ' + money(week[focus]!.cost)}
        </span>
      </span>
      <span className={css.weekPlot} aria-hidden="true"
        onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect()
          if (!box.width) return
          const x = (event.clientX - box.left) / box.width
          select(Math.round(Math.max(0, Math.min(1, x)) * last))
        }}>
        <svg viewBox={`0 0 ${last * 50} 64`} preserveAspectRatio="none">
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".38" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[8, 34, 60].map(y => <path key={y} d={`M0 ${y}h${last * 50}`} stroke="white" strokeOpacity=".17" strokeDasharray="3 4" />)}
          <path d={line + `V64H0Z`} fill={`url(#${fill})`} />
          <path d={line} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </svg>
        {max === 0 && <span className={css.weekZero}>{money(0)}</span>}
        {points.map(({ y }, i) => (i === focus || max === 0) && (
          <i key={i} className={i === focus ? undefined : css.weekTick}
            style={{ left: i / last * 100 + '%', top: y / 64 * 100 + '%' }} />
        ))}
      </span>
    </button>
  )
}
