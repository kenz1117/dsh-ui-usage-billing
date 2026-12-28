/**
 * LiveCostBar: the session-scope cost ticker mounted beside the composer,
 * showing the current session's accumulated spend and the latest turn's cost.
 *
 * It is registered on two host seats and renders in exactly one of them per the
 * position preference: `conversation.composer.dock` (the stats-line family seat
 * under the composer card, same posture as ui-conversation's own StatsLine) for
 * 「下方」, and `conversation.input.dock` (the full-width seat above the composer
 * card, where the host's todo panel and queue dock live) for 「上方」. Either way
 * it stays visible while working without opening the full dashboard. Data comes
 * from the same `/api/billing/usage-stats` endpoint the dashboard polls; the bar
 * reads the current session id from the session-scope standard kit and matches
 * `bySession` (session total) and `byTurn` (latest turn cost). Rendering is a
 * pure function of props and polled data, never a side effect.
 *
 * The bar also carries two ambient signals: the current peak/off-peak pricing
 * tier with a switch countdown (DeepSeek time-of-day pricing), and quota chips
 * for subscription plans running low (≤20% remaining), so cost pressure is
 * visible without opening the dashboard.
 *
 * 自定义单价（issue #157）：会话 / 本轮两笔费用按用户在设置里填的自定义单价重估，
 * 与仪表盘用同一个重估函数。聚合文档的 `bySession` 只有宿主按内置目录算的 cost，
 * 且按费用封顶 100 行——所以会话累计走单会话端点按会话 id 现取 token 桶
 * （`sessionCostOfSlice`），本轮费用用 `byTurn` 自带的 token 桶重估。
 */

import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { applyUserPrices, convertFromCny, formatMoney, formatSwitchCountdown, getUserPrices, rateChannelOf, type tierCountdown, type CostCurrency } from './pricing.ts'
import type { PeakSchedule } from '../peak-schedule.ts'
import { modelBand, ruleForTurn, scheduleFields, scheduledCountdown, type ScheduledTurn } from './scheduled-band.ts'
import { useReading, subscriptionsReading } from './api/use-billing-data.ts'
import { USAGE_STATS_PATH } from './api/usage-stats.ts'
import { fetchBilling } from './api/http.ts'
import { loadSessionUsage } from './api/session-usage.ts'
import { recostSliceCost, repriceTurnCost } from './domain/recost.ts'
import type { SessionUsageSlice } from './domain/types.ts'
import { bandStateOf } from './band-dot.ts'
import { subscriptionWindowLabel } from './domain/kpi.ts'
import type { SubscriptionQuota } from './domain/types.ts'
import { loadPeakAlertConfig } from './peak-alert.ts'
import {
  CURRENCY_PREF_EVENT,
  LIVE_COST_BAR_PREF_EVENT,
  PINNED_MODELS_EVENT,
  USER_PRICES_EVENT,
  USER_PRICES_STORAGE_KEY,
  loadCurrency,
  loadLiveCostBarPrefs,
  loadPinnedModels,
  loadUserPrices,
} from './usage-billing-settings.ts'
import type { LiveCostBarPrefs } from './usage-billing-settings.ts'
import type { UsageBillingKey } from './locales.ts'
import { BILLING_ROOT_CLASS } from './constants.ts'
import css from './UsageBilling.module.css'

/** The usage-stats shape the composer bar needs (a thin slice, not the whole doc). */
export interface LiveStats {
  updatedAt?: number
  bySession?: readonly { id: string; cost: number; subCost?: number }[]
  /** 每轮明细：带 token 桶，「本轮」费用据此按自定义单价重估（issue #157）。 */
  byTurn?: readonly (ScheduledTurn & TurnCostRow)[]
  /** 本期全部走订阅通道（不计费）的模型键：这些模型的轮次不按用户价重估。 */
  planModels?: readonly string[]
  peakSchedule?: PeakSchedule
}

/** 每轮明细里代费条读的字段（`repriceTurnCost` 的输入形状）。 */
interface TurnCostRow {
  sessionId: string
  turn: number
  model: string
  cost: number
  cacheHit: number
  cacheMiss: number
  output: number
  scheduleTier?: 'peak' | 'offPeak'
}

/** 订阅额度的薄切片（/api/billing/subscriptions 响应的行）。 */
export interface QuotaSlice {
  displayName: string
  status: string
  windows: readonly { kind: string; remainingPercent: number }[]
}

/**
 * 当前会话累计费用：bySession 里会话 id 匹配的那行（含后代子智能体费用
 * subCost——子智能体是宿主的独立会话，其消耗按父链并入本对话的口径）；
 * 缺省为 0。导出供测试：纯函数。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 * @returns 该会话累计费用（人民币元，含子智能体）。
 */
export function sessionCostOf(stats: LiveStats | null, sessionId: string | undefined): number {
  if (sessionId === undefined || stats?.bySession === undefined) return 0
  const row = stats.bySession.find(item => item.id === sessionId)
  return (row?.cost ?? 0) + (row?.subCost ?? 0)
}

/**
 * 当前会话的后代子智能体费用（bySession 行的 subCost）：供「含子」拆分展示，
 * 让胶囊上的总额与本体会话费用对得上账。导出供测试：纯函数。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 * @returns 后代子会话费用合计（人民币元）；无则 0。
 */
export function sessionSubCostOf(stats: LiveStats | null, sessionId: string | undefined): number {
  if (sessionId === undefined || stats?.bySession === undefined) return 0
  const row = stats.bySession.find(item => item.id === sessionId)
  return row?.subCost ?? 0
}

/**
 * 当前轮费用：byTurn 里该会话最新一轮的 cost，按自定义单价重估（issue #157）；
 * 缺省为 0。byTurn 服务端按起始时间倒序下发，但求 max(turn) 更稳健（不依赖顺序）。
 * 导出供测试：纯函数。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 * @returns 最新一轮费用（人民币元）。
 */
export function turnCostOf(stats: LiveStats | null, sessionId: string | undefined): number {
  const latest = sessionTurnOf(stats, sessionId)
  if (latest === undefined) return 0
  // 与仪表盘逐轮图同一个 repriceTurnCost；订阅通道的模型不计费，不重估。
  return repriceTurnCost(latest, stats?.planModels?.includes(latest.model) === true).cost
}

/**
 * 会话累计（本体 + 后代子智能体）按自定义单价重估（issue #157）。
 * 有单会话切片时走切片——`recostWithUserPrices` 与仪表盘总览 / 日趋势同一个重估
 * 函数，且切片按会话 id 现取、不受 bySession 封顶影响；端点不可达时回落聚合文档
 * 的 bySession 行（宿主目录价，即本端点出现之前的数字）。
 * 导出供测试：纯函数。
 * @param slice - 单会话端点的切片（须属于当前会话）；null = 未取到，走回落。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 * @returns 会话累计费用与其中后代子智能体的部分（人民币元）。
 */
export function sessionCostOfSlice(
  slice: SessionUsageSlice | null,
  stats: LiveStats | null,
  sessionId: string | undefined,
): { cost: number; subCost: number } {
  if (slice === null) return { cost: sessionCostOf(stats, sessionId), subCost: sessionSubCostOf(stats, sessionId) }
  const subCost = slice.family === undefined ? 0 : recostSliceCost(slice.family)
  return { cost: recostSliceCost(slice.own) + subCost, subCost }
}

/**
 * 是否要按会话 id 现取单会话切片：配了自定义单价（bySession 行只有宿主目录价），
 * 或该会话的行被挤出聚合文档的前 100 行（否则会话费用只能显示 0）。
 * 导出供测试：纯函数（读取当前注入的用户价）。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 */
export function needSessionSlice(stats: LiveStats | null, sessionId: string | undefined): boolean {
  if (getUserPrices() !== undefined) return true
  if (sessionId === undefined || stats === null) return false
  return stats.bySession?.some(item => item.id === sessionId) !== true
}

/**
 * 低额度预警 chips：查询成功（ok）且任一窗口剩余 ≤ threshold 的套餐，
 * 按剩余升序、最多 3 枚。导出供测试：纯函数。
 * @param quotas - 订阅额度行切片。
 * @param threshold - 剩余百分比阈值（默认 20%）。
 */
export function lowQuotaChips(
  quotas: readonly QuotaSlice[],
  threshold = 20,
): readonly { name: string; kind: string; pct: number }[] {
  const chips: { name: string; kind: string; pct: number }[] = []
  for (const quota of quotas) {
    if (quota.status !== 'ok') continue
    for (const win of quota.windows) {
      if (win.remainingPercent > threshold) continue
      chips.push({ name: quota.displayName, kind: win.kind, pct: win.remainingPercent })
    }
  }
  return chips.sort((a, b) => a.pct - b.pct).slice(0, 3)
}

/**
 * 当前会话最近一轮的模型（峰谷窗口跟随它）：byTurn 里该会话轮次号最大的 model。
 * 导出供测试：纯函数。
 * @param stats - 薄统计切片。
 * @param sessionId - 当前会话 id。
 * @returns 该会话最近一轮的归因模型键；无轮次或轮行未带模型时 undefined。
 */
export function sessionModelOf(stats: LiveStats | null, sessionId: string | undefined): string | undefined {
  return sessionTurnOf(stats, sessionId)?.model
}

export function sessionTurnOf(stats: LiveStats | null, sessionId: string | undefined) {
  let latest: NonNullable<LiveStats['byTurn']>[number] | undefined
  for (const row of stats?.byTurn ?? []) {
    if (row.sessionId === sessionId && (!latest || row.turn > latest.turn)) latest = row
  }
  return latest
}

/** Refresh cadence (ms): matching the dashboard so the bar stays current. */
const REFRESH_INTERVAL_MS = 30_000

const liveTimestamp = (doc: LiveStats) => doc.updatedAt

/** The composer only needs session and turn rows. Older hosts may omit the other maps. */
async function loadLiveStats(signal: AbortSignal) {
  const response = await fetchBilling(USAGE_STATS_PATH, { signal })
  if (!response.ok) throw new Error('Usage unavailable')
  const doc = JSON.parse(await response.text()) as LiveStats & {
    byModel?: Record<string, { plan?: boolean }>; staleSnapshot?: boolean; sessionListError?: string
  }
  if ((!Array.isArray(doc.bySession) && !Array.isArray(doc.byTurn))
    || (doc.bySession !== undefined && (!Array.isArray(doc.bySession) || doc.bySession.some(row =>
      !row || typeof row.id !== 'string' || !Number.isFinite(row.cost) || !Number.isFinite(row.subCost ?? 0))))
    || (doc.byTurn !== undefined && (!Array.isArray(doc.byTurn) || doc.byTurn.some(row =>
      !row || typeof row.sessionId !== 'string' || !Number.isFinite(row.cost))))) throw new Error('Invalid session data')
  const planModels = Object.entries(doc.byModel ?? {}).filter(([, cell]) => cell?.plan === true).map(([key]) => key)
  const data: LiveStats = {
    ...scheduleFields(doc.peakSchedule),
    ...(doc.updatedAt !== undefined && Number.isFinite(doc.updatedAt) ? { updatedAt: doc.updatedAt } : {}),
    ...(doc.bySession && { bySession: doc.bySession }),
    ...(doc.byTurn && { byTurn: doc.byTurn }),
    planModels,
  }
  return { data, stale: !!(doc.staleSnapshot || doc.sessionListError) }
}

/** 额度提示上的窗口名（本次 / 今日 / 本周 / 本月 / 计费周期）：与仪表盘订阅卡共用一份映射，不另写一套。 */
function chipLabel(chip: { kind: string }, t: (key: UsageBillingKey) => string): string {
  // 线上的 kind 未收窄；未知种类由 subscriptionWindowLabel 兜底成「计费周期」。
  return subscriptionWindowLabel(chip.kind as SubscriptionQuota['windows'][number]['kind'], t)
}

/** 胶囊位置偏好（设置 Tab 三选）。 */
type CapsulePosition = LiveCostBarPrefs['position']

/** 胶囊条的宿主座位：above=input.dock（卡片上方）；below=composer.dock（卡片下方）。 */
export type CapsuleSeat = Exclude<CapsulePosition, 'toolbar'>

/**
 * 宿主 SessionSnapshot 里决定 hero（空白新会话）态的字段薄切片。input.dock 座位
 * 的 owner 快照（InputZone.session）按此结构读取。
 */
export interface SessionPhaseSlice {
  readonly blank: boolean
  readonly running: boolean
  readonly promptAttempted: boolean
  readonly awaitingFirstTurn: boolean
}

/**
 * 会话是否处于宿主的 hero（空白）阶段：复刻 ui-conversation `conversationPhase`
 * 的 blank 分支——无正在运行的轮次、用户尚未尝试提交、且会话仍空白或等待首轮。
 * 宿主在 hero 态不渲染 composer.dock（输入框下方座位），但 input.dock 会渲染；
 * 「上方」座位借此与「下方」保持同样的显隐语义，空白会话页不浮一只空壳药丸。
 * 导出供测试：纯函数。
 * @param session - 会话快照薄切片。
 */
export function isBlankPhase(session: SessionPhaseSlice): boolean {
  return !session.running && !session.promptAttempted && (session.blank || session.awaitingFirstTurn)
}

/** Props: the framework's session identity plus the owning seat's locale and identity. */
export interface LiveCostBarProps {
  /** Current Session identity supplied by the session-scope standard kit. */
  sessionId: SessionId
  /** The owning seat's locale seat (bound to the billing NS). */
  t: (key: UsageBillingKey) => string
  /** Which host seat this instance occupies; it renders only when the position pref matches. */
  seat: CapsuleSeat
  /** Owner snapshot the input.dock seat receives (InputZone.session); absent on composer.dock. */
  session?: SessionPhaseSlice
}

/**
 * 被固定模型的峰谷指示点：在输入框旁常驻，不用打开仪表盘就能看到当前档位。
 * 没有固定项（默认）时渲染 null，对未使用该功能的用户零开销。
 */
function PinnedBandDots({ hasBandPlan, current, schedule }: { hasBandPlan: boolean; current?: ScheduledTurn | undefined; schedule?: PeakSchedule | undefined }): React.ReactNode {
  const [keys, setKeys] = useState<readonly string[]>(() => loadPinnedModels())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const reread = (): void => { setKeys(loadPinnedModels()) }
    window.addEventListener(PINNED_MODELS_EVENT, reread)
    window.addEventListener('storage', reread)
    const timer = setInterval(() => { setNow(Date.now()) }, 30_000)
    return () => {
      window.removeEventListener(PINNED_MODELS_EVENT, reread)
      window.removeEventListener('storage', reread)
      clearInterval(timer)
    }
  }, [])
  if (keys.length === 0) return null
  const leadMs = loadPeakAlertConfig().leadMin * 60_000
  const dots = keys
    .map(key => ({ key, state: bandStateOf(modelBand(now, key, hasBandPlan, current, schedule), leadMs) }))
    .filter((d): d is { key: string; state: NonNullable<ReturnType<typeof bandStateOf>> } => d.state !== null)
  if (dots.length === 0) return null
  return (
    <span className={css.bandDots} data-testid="billing-pinned-dots">
      {dots.map(d => (
        <span key={d.key} className={clsx(css.bandDot, css.bandDotOn, css[d.state])} role="img" aria-label={d.key} title={d.key} />
      ))}
    </span>
  )
}

/** 币种订阅：仪表盘（另一棵 React 树）切换后经 CustomEvent/storage 事件驱动重读；
 *  胶囊渲染在弹窗之外，弹窗关闭后仍须跟随选择（issue #58）。 */
function useCurrencyPref(): CostCurrency {
  const [currency, setCurrency] = useState<CostCurrency>(() => loadCurrency())
  useEffect(() => {
    const reread = (): void => { setCurrency(loadCurrency()) }
    window.addEventListener(CURRENCY_PREF_EVENT, reread)
    window.addEventListener('storage', reread)
    return () => {
      window.removeEventListener(CURRENCY_PREF_EVENT, reread)
      window.removeEventListener('storage', reread)
    }
  }, [])
  return currency
}

/** 偏好订阅：显隐 + 位置。设置 Tab（另一棵 React 树）改动经 CustomEvent/storage 事件驱动重读。 */
function useLiveCostPrefs(): { visible: boolean; position: CapsulePosition } {
  const [visible, setVisible] = useState(() => loadLiveCostBarPrefs().show)
  const [position, setPosition] = useState(() => loadLiveCostBarPrefs().position)
  useEffect(() => {
    const reread = (): void => {
      setVisible(loadLiveCostBarPrefs().show)
      setPosition(loadLiveCostBarPrefs().position)
    }
    window.addEventListener(LIVE_COST_BAR_PREF_EVENT, reread)
    window.addEventListener('storage', reread)
    return () => {
      window.removeEventListener(LIVE_COST_BAR_PREF_EVENT, reread)
      window.removeEventListener('storage', reread)
    }
  }, [])
  return { visible, position }
}

/**
 * 自定义单价订阅（issue #157）：价表存在 localStorage，此前只有仪表盘挂载时才注入
 * 计价层——代费条渲染在弹窗之外，必须自己注入，并跟随设置页的保存动作（同文档
 * CustomEvent）与其它标签页的改动（storage 事件）重读。返回值只是个版本号：
 * 重估函数读的是计价层的模块状态，版本号变化才触发重新派生与重新取数。
 */
function useUserPrices(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    // 首次只注入、不升版本：紧随其后的取数 effect 直接带着价表启动。
    applyUserPrices(loadUserPrices())
    const reread = (): void => {
      applyUserPrices(loadUserPrices())
      setTick(value => value + 1)
    }
    // 只认价表自己的键：别的偏好的 storage 事件不该触发一次重新取数。
    const onStorage = (event: StorageEvent): void => {
      if (event.key === USER_PRICES_STORAGE_KEY || event.key === null) reread()
    }
    window.addEventListener(USER_PRICES_EVENT, reread)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(USER_PRICES_EVENT, reread)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return tick
}

/** 即时代费数据：挂载/会话切换时拉取 + 周期刷新，派生会话/本轮费用、峰谷档与额度预警。
 *  @param active - 调用方实际渲染与否：dock 条与工具行 chip 按位置互斥，
 *  不渲染的座位（渲染 null）不应各跑一条 30s 双端点轮询。 */
function useLiveCostData(sessionId: SessionId, active: boolean): {
  sessionCost: number
  /** 会话累计里的后代子智能体费用（sessionCost - 本体）；「含子」拆分展示用。 */
  subCost: number
  turnCost: number
  tier: ReturnType<typeof tierCountdown> | null
  chips: ReturnType<typeof lowQuotaChips>
  /** 是否持有 Z.ai Coding Plan（决定智谱模型是否适用积分分时）。 */
  hasBandPlan: boolean
  current: ScheduledTurn | undefined
  schedule: PeakSchedule | undefined
  /** 会话累计的数据来源：`slice` = 单会话端点（按自定义价重估）/ `doc` = 聚合文档的
   *  bySession 行（宿主目录价）。只作诊断标识，界面不展示。 */
  status: 'loading' | 'failed' | 'cached' | 'fresh'
  sessionSource: 'slice' | 'doc'
} {
  const pricesTick = useUserPrices()
  const [usage, refreshUsage] = useReading(loadLiveStats, liveTimestamp)
  const [quota, refreshQuotas] = useReading(subscriptionsReading)
  const stats = usage.data ?? null
  const quotas = quota.data ?? []
  // 单会话切片连同它所属的会话 id 一起存：会话切换后旧会话的切片不得被新会话读到。
  const [sliceState, setSliceState] = useState<{ sessionId: SessionId; slice: SessionUsageSlice | null } | null>(null)
  // 峰谷倒计时独立跳动（30 秒粒度足够，与数据轮询同频但无数据时也刷新）。
  const [nowMs, setNowMs] = useState(() => Date.now())
  // 审计 S3：后台标签页暂停轮询（与主面板同一策略），可见时立即补一次再回节拍。
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVisibility = (): void => { setVisible(!document.hidden) }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { document.removeEventListener('visibilitychange', onVisibility) }
  }, [])
  useEffect(() => {
    if (!visible || !active) return
    const load = (force = false): void => {
      setNowMs(Date.now())
      refreshUsage(force)
      refreshQuotas(force)
    }
    load(true)
    const timer = setInterval(() => load(), REFRESH_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [sessionId, visible, active, pricesTick, refreshUsage, refreshQuotas])

  useEffect(() => {
    if (!active || !visible || !stats || usage.stale) return
    const controller = new AbortController()
    const data = stats
    const load = async () => {
      const slice = needSessionSlice(data, sessionId) ? await loadSessionUsage(sessionId, controller.signal) : null
      if (!controller.signal.aborted) setSliceState({ sessionId, slice })
    }
    void load()
    return () => controller.abort()
  }, [stats, usage.stale, sessionId, active, visible, pricesTick])
  // 当前会话累计费用与当前轮费用：由纯函数派生，便于测试。
  const slice = sliceState?.sessionId === sessionId ? sliceState.slice : null
  // 重估读的是计价层的模块状态（用户价），pricesTick 变化必须重新派生。
  const { cost: sessionCost, subCost } = useMemo(
    () => sessionCostOfSlice(slice, stats, sessionId),
    [slice, stats, sessionId, pricesTick],
  )
  const turnCost = useMemo(() => turnCostOf(stats, sessionId), [stats, sessionId, pricesTick])
  // 峰谷窗口跟随当前会话最近一轮的模型：DeepSeek 按量分时；智谱模型在持有
  // Z.ai Coding Plan（status ok）时走积分分时；其余模型 null——档位 UI 整段隐藏。
  const chips = useMemo(() => lowQuotaChips(quotas), [quotas])
  const current = useMemo(() => sessionTurnOf(stats, sessionId), [stats, sessionId])
  const schedule = stats?.peakSchedule
  const hasBandPlan = quotas.some(q => q.displayName === 'Z.ai Coding Plan' && q.status === 'ok')
  const channel = rateChannelOf(current?.model, hasBandPlan)
  const tier = useMemo(() => scheduledCountdown(nowMs, channel, ruleForTurn(current, schedule)), [nowMs, channel, current, schedule])
  const status = !stats ? (usage.stale ? 'failed' : 'loading') : usage.stale ? 'cached' : 'fresh'
  return { sessionCost, subCost, turnCost, tier, chips: quota.stale ? [] : chips, hasBandPlan, current, schedule, status, sessionSource: slice === null ? 'doc' : 'slice' }
}

/**
 * Render the live cost ticker for the current session in one host seat.
 * @param props - framework session identity, locale, the seat occupied, and
 * (input.dock only) the owner session snapshot.
 */
export function LiveCostBar({ sessionId, t, seat, session }: LiveCostBarProps): React.ReactNode {
  const { visible, position } = useLiveCostPrefs()
  // 座位与位置偏好互斥：另一座位（以及工具行 chip）此时渲染 null，不各跑轮询。
  // 「上方」座位额外复刻宿主 hero 门控——空白新会话页宿主不出下方 dock，上方同样不出。
  const active = visible && position === seat && !(seat === 'above' && session !== undefined && isBlankPhase(session))
  const { status, sessionCost, subCost, turnCost, tier, chips, hasBandPlan, current, schedule, sessionSource } = useLiveCostData(sessionId, active)

  const currency = useCurrencyPref()
  const money = (cny: number): string => formatMoney(convertFromCny(cny, currency), currency)

  const hasCost = sessionCost > 0 || turnCost > 0
  // 档位 chip 仅在当前会话模型涉及峰谷时渲染（tier 非 null）；倒计时随之隐藏。
  const isPeak = tier?.tier === 'peak'
  // 设置 Tab 里关闭「平价消耗胶囊」、切到其它座位或处于 hero 态时整条不渲染
  // （槽位对 null 子元素安全，纯显隐门控：数据轮询与统计口径不受影响）。
  if (!active) return null
  // 设计 fee-bar：档位 chip → 倒计时 → 档位说明 → 本轮/会话 → 额度预警 chips。
  // above 座位：input.dock 条目经 display:contents 锚点直排进宿主 composerStack
  //（flex column），feeBarAbove 只负责在整行座位里居中，不再借 CSS order 挪位。
  return (
    <span
      className={seat === 'above' ? clsx(css.feeBar, css.feeBarAbove, BILLING_ROOT_CLASS) : clsx(css.feeBar, BILLING_ROOT_CLASS)}
      data-testid="billing-live-cost-bar"
      data-seat={seat}
      data-session-source={sessionSource}
    >
      <PinnedBandDots hasBandPlan={hasBandPlan} current={current} schedule={schedule} />
      {tier !== null && (
        <>
          <span className={isPeak ? css.feeChipPrimary : css.feeChipOff} data-testid="billing-live-tier">
            {isPeak ? t('tierPeak') : t('tierOff')}
          </span>
          {Number.isFinite(tier.nextSwitchInMs) && <>
            <span className={css.feeCount}>{formatSwitchCountdown(tier.nextSwitchInMs)}</span>
            <span className={css.feeSuffix}>{isPeak ? t('tierToOff') : t('tierToPeak')}</span>
          </>}
        </>
      )}
      {status === 'failed' && <span>{t('usageUnavailable')}</span>}
      {status === 'cached' && <span>{t('staleShort')}</span>}
      {hasCost && (
        <>
          <span className={css.feeSep} aria-hidden="true">·</span>
          <span className={css.feeItem} data-testid="billing-live-turn">
            {t('liveTurn')} <span className={css.feeNum} data-tick="turn">{money(turnCost)}</span>
          </span>
          <span className={css.feeSep} aria-hidden="true">·</span>
          <span className={css.feeItem} data-testid="billing-live-session">
            {t('liveSession')} <span className={css.feeNum} data-tick="session">{money(sessionCost)}</span>
            {/* 子智能体消耗并入会话口径后的拆分标注：总额可对本到账单的本体+子会话。 */}
            {subCost > 0 && (
              <span className={css.feeSuffix} data-testid="billing-live-session-sub">
                {t('liveSessionSub').replace('{cost}', money(subCost))}
              </span>
            )}
          </span>
        </>
      )}
      {/* 额度预警 chips：套餐窗口剩余 ≤20% 时浮现（剩余最少者优先，最多 3 枚）。 */}
      {chips.map(chip => (
        <span key={`${chip.name}:${chip.kind}`}>
          <span className={css.feeSep} aria-hidden="true">·</span>
          <span className={chip.pct <= 10 ? css.feeChipError : css.feeChipAlert} data-testid="billing-live-quota">
            {chip.name} {chipLabel(chip, t)} {chip.pct}%
          </span>
        </span>
      ))}
    </span>
  )
}

/** Props of the tool-row chip: session identity and locale only (its seat is fixed to input.right). */
export type LiveCostChipProps = Pick<LiveCostBarProps, 'sessionId' | 't'>

/**
 * Render the compact inline chip for the composer tool row (position
 * 「模型选择前」). Occupies a fixed minimal footprint — tier glyph + session
 * spend — so it never crowds the model picker; the full breakdown (switch
 * countdown, turn cost, quota alerts) rides the host Tooltip primitive (the
 * native title never renders in the webview), and a low quota tints the chip
 * amber/red instead of growing it.
 * @param props - framework session identity and locale.
 */
export function LiveCostChip({ sessionId, t }: LiveCostChipProps): React.ReactNode {
  const currency = useCurrencyPref()
  const money = (cny: number): string => formatMoney(convertFromCny(cny, currency), currency)
  const { visible, position } = useLiveCostPrefs()
  const { status, sessionCost, subCost, turnCost, tier, chips, hasBandPlan, current, schedule } = useLiveCostData(sessionId, visible && position === 'toolbar')
  // 非工具行位置时 chip 让位给 bar（同 id 双槽互斥由位置偏好门控）。
  if (!visible || position !== 'toolbar') return null
  // 档位小徽章仅在当前会话模型涉及峰谷时渲染；额度预警压到 chip 上：
  // 最紧张的一档决定颜色（error > alert > normal）。告警色是**修饰类**，必须叠在
  // 基础类 feeInline 之上——此前三元表达式用修饰类替换了基础类，inline-flex /
  // 999px 圆角 / 高度 / 内距随之丢失，红底退化成紧贴文字、与档位 chip 不对齐的
  // 矩形并溢出 chip 轮廓；正常态走基础类所以一直没暴露，首次有额度 ≤10% 才现形。
  const isPeak = tier?.tier === 'peak'
  const worst = chips.reduce<number>((min, c) => Math.min(min, c.pct), 100)
  const tint = worst <= 10 ? css.feeInlineError : worst <= 20 ? css.feeInlineAlert : undefined
  const cls = clsx(css.feeInline, tint)
  const title = [
    ...(tier !== null && Number.isFinite(tier.nextSwitchInMs)
      ? [`${formatSwitchCountdown(tier.nextSwitchInMs)} ${isPeak ? t('tierToOff') : t('tierToPeak')}`]
      : []),
    ...(status === 'cached' ? [t('staleShort')] : []),
    ...(status === 'loading' || status === 'failed' ? [t('liveSession'), t(status === 'failed' ? 'usageUnavailable' : 'readingData')] : [
      `${t('liveTurn')} ${money(turnCost)}`, `${t('liveSession')} ${money(sessionCost)}`,
    ]),
    ...(subCost > 0 ? [t('liveSessionSub').replace('{cost}', money(subCost))] : []),
    ...chips.map(chip => `${chip.name} ${chipLabel(chip, t)} ${chip.pct}%`),
  ].join(' · ')
  return (
    // portal：宿主 conversation.input.right 槽位契约明写「fixed 浮层必须 portal 到
    // body」——composerSeat 带 will-change:transform，会成为 fixed 后代的包含块。
    // 不 portal 时气泡按视口坐标写进 seat 之下，既错位又把会话滚动区撑开，
    // 消息列表随之塌陷成 0 高（输入框跳到顶部、画面闪一下即回，issue #117）。
    <Tooltip label={title} side="top" delayMs={500} portal>
      <span className={clsx(cls, BILLING_ROOT_CLASS)} data-testid="billing-live-cost-chip" role="note" aria-label={title}>
        <PinnedBandDots hasBandPlan={hasBandPlan} current={current} schedule={schedule} />
        {tier !== null && (
          <span className={isPeak ? css.feeChipPrimary : css.feeChipOff} data-testid="billing-live-tier">
            {isPeak ? t('tierPeak') : t('tierOff')}
          </span>
        )}
        {status === 'cached' && <span>{t('staleShort')}</span>}
        {status === 'failed' && <span>—</span>}
        {sessionCost > 0 && <span className={css.feeInlineNum}>{money(sessionCost)}</span>}
      </span>
    </Tooltip>
  )
}
