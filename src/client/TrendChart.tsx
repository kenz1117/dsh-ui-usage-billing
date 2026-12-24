/**
 * TrendChart: dependency-free SVG chart of daily cost + calls.
 *
 * The columns are STACKED per day — one bar per day, with each model's cost
 * as a colored segment inside the bar, so the daily total reads at a glance
 * and the model mix stays visible. The dashed line is the total call volume
 * across all models, plotted on its own right-hand axis.
 * A hover crosshair shows the day's model breakdown. No chart library — the
 * surface stays self-contained and offline.
 */

import { useMemo, useState } from 'react'
import { dateTicks, useChartWidth } from './chart-layout.ts'
import css from './UsageBilling.module.css'
import { zh } from './locales.ts'
import { convertFromCny, formatMoney, localDayStamp, type CostCurrency } from './pricing.ts'
import { shortNumber } from './TokenPanel.tsx'

/** One model's legend identity: key, display name, and brand color. */
export interface TrendSeriesModel {
  /** Stats key (`byModel` key), also the `byModel` map key. */
  key: string
  /** Human-readable model name. */
  name: string
  /** Resolved brand color for the bar and legend swatch (empty = single-color fallback). */
  color: string
}

/** One day row fed to the chart. */
export interface TrendPoint {
  /** ISO date `YYYY-MM-DD`. */
  date: string
  /** Total cost that day (strictly real billed spend in CNY). */
  cost: number
  /** API calls that day (total across models). */
  calls: number
  /** Total tokens that day (input+output — stats.input already includes cache hit/miss); used by the `tokens` metric. */
  tokens?: number
  /** Per-model real cost that day (stats key → CNY); absent entries plot zero. */
  byModel?: Readonly<Record<string, number>>
  /** 并列展示的套餐内折算当日总金额（独立柱层与悬停行，不混入实付 `cost`）。 */
  planEquivalent?: number
  /** 各模型当日套餐内折算金额，用于悬停明细独立列出。 */
  planByModel?: Readonly<Record<string, number>>
}

const H = 220
const PAD = { top: 22, right: 52, bottom: 26, left: 54 }

/** Split a date into `M/D` for axis labels. */
function shortDate(iso: string): string {
  const [, month, day] = iso.split('-')
  return `${Number(month)}/${Number(day)}`
}

/* shortNumber 复用 TokenPanel 的实现（同一 bundle，避免两份重复定义）。 */

/** Single-color fallback identity used when the stats carry no per-model detail. */
const TOTAL_MODEL: TrendSeriesModel = { key: '__total__', name: '', color: '' }

/** One stacked segment: one model's cost inside one day's bar. */
interface Bar {
  date: string
  model: TrendSeriesModel
  /** Bar left edge x. */
  x: number
  /** Cumulative cost of the segments below this one (stack base). */
  base: number
  /** Cost value this model contributed that day. */
  value: number
  /** Whether this segment is the day's top one (gets the rounded cap). */
  topRounded: boolean
}

/** Metric rendered by the chart columns: daily cost (stacked by model) or total tokens. */
export type TrendMetric = 'cost' | 'tokens'

/**
 * Render the daily bars plus the total-calls line.
 * @param props.data - sorted daily rows (ascending date).
 * @param props.models - the model legend, in bar order (used by the `cost` metric).
 * @param props.currency - display currency for the cost labels.
 * @param props.metric - `cost` (stacked per-model CNY, default) or `tokens` (single-color total tokens).
 */
export function TrendChart({ data, models = [], currency = 'cny', metric = 'cost', today = localDayStamp(), label, t, planLabels }: { today?: string; label?: string; data: readonly TrendPoint[]; models?: readonly TrendSeriesModel[]; currency?: CostCurrency; metric?: TrendMetric; t?: (key: 'trendEmpty' | 'trendTotal' | 'calls') => string; planLabels: { equivRow: string; legend: string } }): React.ReactNode {
  // 省略 t 时回落到中文词典，保持既有调用方（含测试）行为不变。
  const tr = t ?? ((key: 'trendEmpty' | 'trendTotal' | 'calls'): string => zh[key])
  const [hover, setHover] = useState<number | null>(null)
  const money = (cny: number): string => formatMoney(convertFromCny(cny, currency), currency)
  const axisOf = (value: number): string => metric === 'tokens' ? shortNumber(value) : money(value)
  // Column value source by metric: cost (stacked) vs total tokens (single color).
  const valueOf = (d: TrendPoint): number => metric === 'tokens' ? (d.tokens ?? 0) : d.cost
  const hasPlan = metric === 'cost' && data.some(d => (d.planEquivalent ?? 0) > 0)

  const { width: W, measure } = useChartWidth()
  const layout = useMemo(() => {
    const n = data.length
    if (n === 0) return null
    const plotW = W - PAD.left - PAD.right
    const plotH = H - PAD.top - PAD.bottom
    const inner = (i: number): number => PAD.left + plotW * (i + 0.5) / n
    // 刻度按当前指标的最大值：费用取「实付堆叠」与「并列套餐折算独立柱」的较大者，互不叠加。
    const maxCost = metric === 'tokens'
      ? Math.max(...data.map(d => d.tokens ?? 0), 0.0001)
      : Math.max(
          ...data.map(d => Math.max(d.cost, Object.values(d.byModel ?? {}).reduce((sum, v) => sum + v, 0), d.planEquivalent ?? 0)),
          0.0001,
        )
    const yCost = (value: number): number => PAD.top + plotH - (value / maxCost) * plotH
    // 调用量比例尺：独立右轴，柱（费用）与线（调用）各用各的刻度。
    const maxCalls = Math.max(...data.map(d => d.calls), 1)
    const yCalls = (value: number): number => PAD.top + plotH - (value / maxCalls) * plotH

    const groupW = plotW / n
    const barW = hasPlan ? Math.min(13, groupW * 0.3) : Math.min(26, groupW * 0.6)

    // 堆叠柱：每天一根实付柱（开启并列套餐折算时左实付、右折算独立柱，永不堆入同一柱数值）。
    const bars: Bar[] = data.flatMap((d, i) => {
      const x = hasPlan ? inner(i) - barW - 1 : inner(i) - barW / 2
      if (models.length === 0 || metric === 'tokens') {
        // 无模型明细或 Token 指标：单色总费用/总量柱兜底。
        //（柱体只读 model.color/key；name 从不渲染，不再按 locale 生成。）
        return [{ date: d.date, model: TOTAL_MODEL, x, base: 0, value: valueOf(d), topRounded: true }]
      }
      // 顶部圆角给当天最后一个有量的模型段。
      let topKey: string | null = null
      for (const model of models) {
        if ((d.byModel?.[model.key] ?? 0) > 0) topKey = model.key
      }
      let acc = 0
      return models.map((model) => {
        const value = d.byModel?.[model.key] ?? 0
        const bar: Bar = { date: d.date, model, x, base: acc, value, topRounded: model.key === topKey }
        acc += value
        return bar
      })
    })
    const planBars = hasPlan
      ? data.flatMap((d, i) => {
        const equiv = d.planEquivalent ?? 0
        return equiv > 0 ? [{ date: d.date, x: inner(i) + 1, value: equiv }] : []
      })
      : []

    const costTicks = [0, 0.25, 0.5, 0.75, 1].map(f => maxCost * f).reverse()
    const callsTicks = [0, 0.25, 0.5, 0.75, 1].map(f => maxCalls * f).reverse()
    // 调用量折线路径：柱 = 每日分模型费用，线 = 每日总调用次数。
    const linePath = data.map((d, i) => {
      const y = yCalls(d.calls)
      return `${i === 0 ? 'M' : 'L'}${inner(i)} ${y}`
    }).join(' ')
    return { n, plotW, plotH, inner, yCost, yCalls, barW, bars, planBars, costTicks, callsTicks, linePath }
  }, [data, models, metric, W, hasPlan])

  if (layout === null) {
    return <div className={css.chartEmpty}>{tr('trendEmpty')}</div>
  }

  const { n, plotW, plotH, inner, yCost, yCalls, barW, bars, planBars, costTicks, callsTicks, linePath } = layout
  const activePoint = hover === null ? undefined : data[hover]
  const compact = W < 440
  const indices = dateTicks(n, plotW)

  return (
    <div ref={measure} className={css.chartWrap}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={css.chartSvg}
        role="img"
        aria-label={label ?? 'Daily cost by model and total calls'}
        tabIndex={0}
        onFocus={() => { setHover(n - 1) }}
        onBlur={() => { setHover(null) }}
        onKeyDown={event => {
          const i = hover ?? n - 1
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1
            : event.key === 'ArrowLeft' ? Math.max(i - 1, 0)
            : event.key === 'ArrowRight' ? Math.min(i + 1, n - 1) : undefined
          if (next === undefined) return
          event.preventDefault()
          setHover(next)
        }}
        onMouseLeave={() => { setHover(null) }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const x = ((e.clientX - rect.left) / rect.width) * W
          const ratio = (x - PAD.left) / plotW
          const index = Math.floor(ratio * n)
          setHover(Math.min(Math.max(index, 0), n - 1))
        }}
      >
        {/* Horizontal grid lines with cost labels (left axis). */}
        {costTicks.map((value, idx) => {
          const y = yCost(value)
          return (
            <g key={`cost-${idx}`}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className={css.chartGrid} />
              <text x={PAD.left - 8} y={y + 3} textAnchor="end" className={css.chartAxisLabel}>
                {axisOf(value)}
              </text>
            </g>
          )
        })}

        {/* Stacked per-day cost bars: one bar per day, per-model segments. */}
      {bars.map(bar => {
        // 费用=0 但调用>0 的当天，画一个 1px 高的占位空柱，避免「没柱=没调用」的误解。
        if (bar.value > 0) {
          return (
            <rect
              key={`${bar.date}-${bar.model.key}`}
              x={bar.x}
              y={yCost(bar.base + bar.value)}
              width={barW}
              height={yCost(bar.base) - yCost(bar.base + bar.value)}
              rx={bar.topRounded ? 2 : 0}
              className={bar.model.color === '' ? css.chartBar : css.chartStack}
              style={bar.model.color === '' ? undefined : { fill: bar.model.color }}
            />
          )
        }
        // 占位空柱：当天有调用但费用为 0 时，画一个 1px 高的灰柱提示「有调用但免费」。
        // key 含 model.key 保证唯一（同一天多模型段共享同一 date，占位柱 key 不能只用 date）。
        const day = data.find(d => d.date === bar.date)
        if (day !== undefined && day.calls > 0 && bar.base === 0) {
          return (
            <rect
              key={`${bar.date}-${bar.model.key}-placeholder`}
              x={bar.x}
              y={yCost(0) - 1}
              width={barW}
              height={1}
              rx={0}
              className={css.chartBarPlaceholder}
            />
          )
        }
        return null
      })}

        {/* 独立并列套餐折算柱层：与实付柱并排显示，永不混入实付总额与色段。 */}
        {planBars.map(bar => (
          <rect
            key={`${bar.date}-plan`}
            x={bar.x}
            y={yCost(bar.value)}
            width={barW}
            height={yCost(0) - yCost(bar.value)}
            rx={2}
            className={css.chartBarPlan}
            data-testid="trend-plan-bar"
          />
        ))}

        {/* Calls line (right axis): the daily call volume trend. */}
        <path d={linePath} fill="none" className={css.chartLine} />
        {data.map((d, i) => <circle key={d.date} cx={inner(i)} cy={yCalls(d.calls)} r="3" className={css.chartPoint} />)}
        <text x={PAD.left - 8} y={12} textAnchor="end" className={css.chartAxisLabel}>{metric === 'tokens' ? 'Token' : currency.toUpperCase()}</text>
        <text x={W - PAD.right + 8} y={12} className={css.chartAxisLabel}>{tr('calls')}</text>
        {(() => {
          const todayKey = today
          const todayIdx = data.findIndex(d => d.date === todayKey)
          return todayIdx >= 0 ? (
            <>
              {/* 今日竖虚线 + 顶部标记 */}
              <line
                x1={inner(todayIdx)} x2={inner(todayIdx)}
                y1={PAD.top} y2={PAD.top + plotH}
                stroke="var(--ds-amber)"
                strokeWidth="1"
                strokeDasharray="3 3"
                opacity="0.6"
              />
              <text
                x={Math.min(inner(todayIdx), W - PAD.right - 12)} textAnchor="middle"
                y={PAD.top - 6}
                fill="var(--ds-amber)"
                fontSize="10"
                fontFamily="var(--font-num)"
              >
                {shortDate(todayKey)}
              </text>
            </>
          ) : null
        })()}
        {/* Right-axis call labels. */}
        {callsTicks.map((value, idx) => {
          const y = yCalls(value)
          return (
            <text key={`calls-${idx}`} x={W - PAD.right + 8} y={y + 3} textAnchor="start" className={css.chartAxisLabel}>
              {shortNumber(value)}
            </text>
          )
        })}

        {/* X-axis date labels. */}
        {indices.map((i) => {
          const point = data[i]
          if (point === undefined) return null
          return (
            <text key={point.date} x={inner(i)} y={H - 6} textAnchor="middle" className={css.chartAxisLabel}>
              {shortDate(point.date)}
            </text>
          )
        })}

        {/* Hover crosshair. */}
        {hover !== null && (
          <line x1={inner(hover)} x2={inner(hover)} y1={PAD.top} y2={PAD.top + plotH} className={css.chartCrosshair} />
        )}
      </svg>

      {/* Hover tooltip: the day's model breakdown. */}
      {activePoint !== undefined && hover !== null && (
        <div
          role="status"
          className={[css.chartTooltip, compact ? css.chartTooltipCompact : hover < n / 3 ? css.chartTooltipAlignLeft : hover >= n * 2 / 3 ? css.chartTooltipAlignRight : ''].join(' ')}
          style={compact ? undefined : { left: `${(inner(hover) / W) * 100}%`, top: '74%' }}
        >
          <div className={css.chartTooltipDate}>{activePoint.date}</div>
          {metric !== 'tokens' && models.filter(model => (activePoint.byModel?.[model.key] ?? 0) > 0).map(model => (
            <div key={model.key} className={css.chartTooltipRow}>
              <span className={css.chartTooltipSwatch} style={{ background: model.color }} />
              {model.name} <strong>{money(activePoint.byModel?.[model.key] ?? 0)}</strong>
            </div>
          ))}
          <div className={css.chartTooltipRow}>
            <span className={css.chartLegendBar} />
            {tr('trendTotal')} <strong>{metric === 'tokens' ? shortNumber(activePoint.tokens ?? 0) : money(activePoint.cost)}</strong>
          </div>
          {metric !== 'tokens' && (activePoint.planEquivalent ?? 0) > 0 && (
            <div className={css.chartTooltipRow} data-testid="trend-tooltip-plan">
              <span className={css.chartLegendPlan} />
              <span className={css.chartTooltipPlan}>
                {planLabels.equivRow.replace('{plan}', money(activePoint.planEquivalent ?? 0))}
              </span>
            </div>
          )}
          <div className={css.chartTooltipRow}>
            <span className={css.chartLegendLine} />
            {tr('calls')} <strong>{activePoint.calls.toLocaleString()}</strong>
          </div>
        </div>
      )}

      {/* Model legend: colored squares are per-model cost, dashed blue is plan equivalent, the line is calls. */}
      {((metric !== 'tokens' && models.length > 0) || hasPlan) && (
        <div className={css.chartLegend}>
          {models.map(model => (
            <span key={model.key}>
              <span className={css.chartTooltipSwatch} style={{ background: model.color }} />
              {model.name}
            </span>
          ))}
          {hasPlan && (
            <span data-testid="trend-plan-legend">
              <span className={css.chartLegendPlan} />
              {planLabels.legend}
            </span>
          )}
          <span>
            <span className={css.chartLegendLine} />
            {tr('calls')}
          </span>
        </div>
      )}
    </div>
  )
}
