/**
 * RoundCostChart: dependency-free per-turn cost bars with spike markers.
 *
 * One bar per turn (most recent N, newest last), height scaled to the window
 * maximum. Turns flagged by {@link flagAnomalies} get a warning outline and a
 * corner marker; hover shows the turn's model, cost, and window time. Styling
 * lives in the billing CSS module (`.rounds*`).
 *
 * 入参按服务端口径是**倒序**（`byTurn` 按 startedAt 倒序下发，最新在前），
 * 组件内部排成升序再取末尾 N 轮——展示的是「最新 N 轮、最新在右」。
 */

import { useMemo } from 'react'
import clsx from 'clsx'
import type { AnomalyFlag } from './anomaly.ts'
import css from './UsageBilling.module.css'
import { zh } from './locales.ts'
import { convertFromCny, formatMoney, rateChannelOf, tierAt, type CostCurrency } from './pricing.ts'

/** 每轮费用图的一行（TurnUsageRow 的展示子集）。 */
export interface RoundChartRow {
  scheduleTier?: 'peak' | 'offPeak'
  sessionId: string
  turn: number
  model: string
  cost: number
  input: number
  output: number
  cacheHit: number
  cacheMiss: number
  startedAt: number
  endedAt?: number
  /** 套餐外实付金额（当 `planCost > 0` 时与套餐内拆开展示）。 */
  cashCost?: number
  /** 套餐内折算金额。 */
  planCost?: number
  /** 该轮包含订阅套餐通道调用。 */
  plan?: boolean
  /** 订阅通道桶 key。 */
  planSite?: string
}

/** 每轮图最多渲染的轮数（服务端已封顶，这里再收敛渲染宽度）。 */
const DISPLAY_LIMIT = 40

/** Local time `HH:MM`. */
function clock(time: number): string {
  const date = new Date(time)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Local date + time for the hover line. */
function dateTime(time: number): string {
  const date = new Date(time)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 轮时长短格式：`45s` / `3m12s`；用于 tooltip 展示轮耗时。 */
function duration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

/**
 * Render the per-turn cost bars.
 * @param props.rounds - 逐轮行（服务端按 startedAt 倒序下发；组件内部排升序后取最新 N 轮）。
 * @param props.flags - spike flags matched by sessionId+turn.
 * @param props.currency - display currency for the amount labels.
 * @param props.t - locale function for the model label.
 */
export function RoundCostChart({ rounds, flags, currency, t, planLabels }: {
  rounds: readonly RoundChartRow[]
  flags: readonly AnomalyFlag[]
  currency: CostCurrency
  t: (key: 'model' | 'costAbbr' | 'roundsUnit') => string
  planLabels?: { parenBoth: string; parenOnly: string; legend?: string }
}): React.ReactNode {
  // 窗口口径：展示**最新** N 轮、且最新的在右边（升序）。
  // 服务端 byTurn 是倒序（最新在前）——此前直接 slice(-N) 取到的是「最近 200 轮里
  // 最旧的 40 轮」，左右顺序也是反的（看图等于看错轮次）。这里排升序再取末尾 N 轮。
  const visible = useMemo(() => {
    const ascending = [...rounds].sort((a, b) => a.startedAt - b.startedAt)
    return ascending.slice(-DISPLAY_LIMIT)
  }, [rounds])
  const flagKey = useMemo(() => new Set(flags.map(flag => `${flag.sessionId}:${flag.turn}`)), [flags])
  const maxCost = useMemo(() => Math.max(0.0001, ...visible.map(round => round.cost)), [visible])
  const hasAnyPlan = useMemo(() => visible.some(round => (round.planCost ?? 0) > 0), [visible])
  if (visible.length === 0) return <div className={css.roundsEmpty}>{t('model')} —</div>
  const money = (cny: number): string => formatMoney(convertFromCny(cny, currency), currency)
  const pLabels = planLabels ?? { parenBoth: zh.planSplitParenBoth, parenOnly: zh.planSplitParenOnly }

  return (
    <div className={css.rounds}>
      <div className={css.roundsBars} role="img" aria-label="cost per turn">
        {visible.map((round) => {
          const flagged = flagKey.has(`${round.sessionId}:${round.turn}`)
          const isPlan = (round.planCost ?? 0) > 0
          const cash = round.cashCost ?? 0
          const height = Math.max(1, (round.cost / maxCost) * 100)
          // 该轮起始时刻落在峰时/平价的背景色带（峰=琥珀、平价=中性）。峰谷窗
          // 只对 DeepSeek 按量模型有意义——延迟档（Gemini）与平价模型的轮次
          // 不套北京窗口着色，避免暗示不存在的时间窗计费（与 rateChannelOf
          // 「峰谷提示严格跟随实际计费通道」同口径）。
          const peak = rateChannelOf(round.model, false) === 'deepseek-metered' && (round.scheduleTier ?? tierAt(round.startedAt)) === 'peak'
          const planNote = isPlan
            ? (cash > 0
              ? pLabels.parenBoth.replace('{cash}', money(cash)).replace('{plan}', money(round.planCost ?? 0))
              : pLabels.parenOnly)
            : ''
          return (
            <div key={`${round.sessionId}:${round.turn}`} className={clsx(css.roundsBarCol, peak ? css.roundsBarColPeak : css.roundsBarColOff)}>
              {/* 每根柱子顶部的费用数字：随柱高定位（bottom = height%），紧贴各自柱顶上方。 */}
              <span className={clsx(css.roundsBarLabel, isPlan && css.roundsBarLabelPlan)} style={{ bottom: `${height}%` }}>{money(round.cost)}</span>
              <div className={css.roundsBarWrap}>
                <div
                  className={flagged ? css.roundsBarFlagged : (isPlan && cash <= 0 ? css.roundsBarPlan : css.roundsBar)}
                  style={{ height: `${height}%` }}
                  data-testid="round-bar"
                  title={`${t('model')} ${round.model} · ${money(round.cost)}${planNote} · ${dateTime(round.startedAt)}${round.endedAt !== undefined ? ` → ${clock(round.endedAt)} (${duration(round.endedAt - round.startedAt)})` : ''}`}
                >
                  {flagged && <span className={css.roundsFlagMark} aria-hidden="true" />}
                </div>
              </div>
            </div>
          )
        })}
      </div>
      <div className={css.roundsAxis}>
        <span>{t('costAbbr')} {money(maxCost)}</span>
        {hasAnyPlan && pLabels.legend !== undefined && (
          <span className={css.roundsPlanLegend} data-testid="rounds-plan-legend">{pLabels.legend}</span>
        )}
        <span>{visible.length} {t('roundsUnit')}</span>
      </div>
    </div>
  )
}
