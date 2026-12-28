/**
 * GET /api/billing/usage-stats：服务端聚合文档（含 byDay/byModel/bySession/...）。
 * 旧快照可能缺字段（聚合升级前落盘），解析时按字段白名单接受并兜底——避免
 * 渲染路径读 undefined 抛错导致整个插件 surface 被卸载。
 *
 * 取数失败不再吞成空文档（issue #119）：此前任何失败（非 2xx / 非 JSON /
 * 超时）都返回 null，面板于是把「没取到」渲染成「用量是 0」——用户看到一片
 * ¥0 却无从判断是没用还是没读到。现在失败带着原因（服务端错误文案 / HTTP
 * 状态 / 异常信息）返回，由界面显示成错误态。
 */

import { scheduleFields } from '../scheduled-band.ts'
import { hasCoreNumbers } from './session-usage.ts'
import type { ClientPerf } from '../PerfPanel.tsx'
import type { UsageStats } from '../domain/types.ts'
import { fetchBilling } from './http.ts'

/** Path to the usage-stats endpoint served by this plugin's node half. */
export const USAGE_STATS_PATH = '/api/billing/usage-stats'

/** 取数结果：成功带文档；失败带可展示的原因。 */
export type UsageStatsLoad =
  | { ok: true; stats: UsageStats }
  | { ok: false; reason: string; status?: number }

/** 失败响应体里的原因：优先 sessionListError（会话列表读不到的具体原因，
 *  issue #119），其次 error（回环守卫的 403 提示、聚合不可用等）。 */
function failureTextOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    for (const key of ['sessionListError', 'error']) {
      const message = record[key]
      if (typeof message === 'string' && message !== '') return message
    }
    return undefined
  } catch {
    return undefined
  }
}

function validBuckets(value: unknown, depth: number, valid = hasCoreNumbers): boolean {
  if (!depth) return valid(value)
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(child => validBuckets(child, depth - 1, valid))
}

/** 取统计文档；失败时带原因（不再静默返回 null）。仅 `includePlan` 为真时请求 `plan=1` 携带订阅折算明细。 */
export async function loadUsageStats(signal?: AbortSignal, options?: { includePlan?: boolean }): Promise<UsageStatsLoad> {
  try {
    const url = options?.includePlan === true ? `${USAGE_STATS_PATH}?plan=1` : USAGE_STATS_PATH
    const response = await fetchBilling(url, { signal: signal ?? null })
    // The web server's SPA fallback answers unknown paths with HTML, so a
    // 200 is not proof of JSON; parse the text and only accept objects.
    const text = await response.text()
    if (!response.ok) {
      return { ok: false, reason: failureTextOf(text) ?? `HTTP ${response.status}`, status: response.status }
    }
    const parsed = JSON.parse(text) as unknown
    if (parsed === null || typeof parsed !== 'object') {
      return { ok: false, reason: '响应不是统计文档' }
    }
    if (!('total' in parsed)) {
      const failure = failureTextOf(text)
      return { ok: false, reason: failure ?? '响应不是统计文档' }
    }
    // 缺字段快照兜底：聚合升级前的旧文件可能缺 byDay/byModel，按空统计渲染，
    // 避免渲染路径读 undefined 抛错导致整个插件 surface 被卸载。
    const candidate = parsed as Partial<UsageStats>
    const isObj = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v)
    const isPerf = (cell: unknown) => isObj(cell) && Object.values(cell as object).every(Number.isFinite)
    if (!candidate.total || !hasCoreNumbers(candidate.total)
      || (candidate.updatedAt !== undefined && !Number.isFinite(candidate.updatedAt))
      || !validBuckets(candidate.byDay, 1) || !validBuckets(candidate.byModel, 1)
      || !validBuckets(candidate.byDayModels, 2) || !validBuckets(candidate.byDayModelsSite, 3)
      || !validBuckets(candidate.bySite ?? {}, 1)
      || (candidate.byTier !== undefined && [candidate.byTier?.peak, candidate.byTier?.offPeak].some(
        band => !Number.isFinite(band?.cost) || !Number.isFinite(band?.calls)))
      || (candidate.byWorkspace !== undefined && (!Array.isArray(candidate.byWorkspace) || candidate.byWorkspace.some(
        row => !row || typeof row.name !== 'string' || !Number.isFinite(row.cost))))
      || (candidate.unpricedModels !== undefined && (!Array.isArray(candidate.unpricedModels)
        || candidate.unpricedModels.some(key => typeof key !== 'string')))
      || (candidate.bySession !== undefined && (!Array.isArray(candidate.bySession) || candidate.bySession.some(row =>
        !row || typeof row.id !== 'string' || [row.title, row.cwd, row.parentId].some(v => v !== undefined && typeof v !== 'string')
        || !Number.isFinite(row.subCost ?? 0) || !Number.isFinite(row.calls) || !Number.isFinite(row.cost))))
      || (candidate.byTurn !== undefined && (!Array.isArray(candidate.byTurn) || candidate.byTurn.some(row =>
        !row || typeof row.model !== 'string' || !Number.isFinite(row.cost))))) {
      return { ok: false, reason: '统计文档字段异常 / Invalid usage data' }
    }
    return { ok: true, stats: {
      ...scheduleFields(candidate.peakSchedule),
      total: { ...candidate.total, reasoning: candidate.total.reasoning ?? 0 },
      ...(typeof candidate.timezone?.name === 'string' && typeof candidate.timezone.offset === 'string'
        ? { timezone: { name: candidate.timezone.name, offset: candidate.timezone.offset } } : {}),
      byModel: candidate.byModel ?? {},
      byDay: candidate.byDay ?? {},
      ...(candidate.byDayModels !== undefined ? { byDayModels: candidate.byDayModels } : {}),
      // 模型×日期×站点三维（issue #16）：旧快照缺失；透传供按 origin 重估。
      ...(isObj(candidate.byDayModelsSite) ? { byDayModelsSite: candidate.byDayModelsSite } : {}),
      ...(candidate.updatedAt !== undefined ? { updatedAt: candidate.updatedAt } : {}),
      // 回落下发（聚合超预算/失败）：面板据此提示「数据来自上次计算」。
      ...(candidate.staleSnapshot === true ? { staleSnapshot: true } : {}),
      ...(candidate.snapshotSourceIncomplete === true ? { snapshotSourceIncomplete: true } : {}),
      ...(typeof candidate.budget === 'number' ? { budget: candidate.budget } : {}),
      ...(typeof candidate.lowBalanceThreshold === 'number' ? { lowBalanceThreshold: candidate.lowBalanceThreshold } : {}),
      ...(Array.isArray(candidate.bySession) ? { bySession: candidate.bySession } : {}),
      // 会话真实总数（未封顶）：bySession 只带花费前 N 行，总数另下发（1.8.7）。
      ...(typeof candidate.bySessionTotal === 'number' ? { bySessionTotal: candidate.bySessionTotal } : {}),
      ...(Array.isArray(candidate.byTurn) ? { byTurn: candidate.byTurn } : {}),
      ...(Array.isArray(candidate.byWorkspace) ? { byWorkspace: candidate.byWorkspace } : {}),
      // 可选聚合维度：旧快照缺失。此前白名单漏掉 bySite / unpricedModels /
      // staleLedgerSessions，导致中转站面板与旧账本提示从未收到数据，一并补上。
      ...(isObj(candidate.channelStatus) ? { channelStatus: candidate.channelStatus } : {}),
      ...(isObj(candidate.bySite) ? { bySite: candidate.bySite } : {}),
      ...(isObj(candidate.byTier) ? { byTier: candidate.byTier } : {}),
      ...(isObj(candidate.byTool) ? { byTool: candidate.byTool } : {}),
      ...(Array.isArray(candidate.unpricedModels) ? { unpricedModels: candidate.unpricedModels } : {}),
      ...(typeof candidate.staleLedgerSessions === 'number' ? { staleLedgerSessions: candidate.staleLedgerSessions } : {}),
      ...(typeof candidate.unreadableSessions === 'number' ? { unreadableSessions: candidate.unreadableSessions } : {}),
      ...(typeof candidate.unreadableFormatSessions === 'number' ? { unreadableFormatSessions: candidate.unreadableFormatSessions } : {}),
      ...(typeof candidate.unreadableNoLedgerSessions === 'number' ? { unreadableNoLedgerSessions: candidate.unreadableNoLedgerSessions } : {}),
      // 联网搜索估算：旧快照缺失；数值存在才透传（渲染处据 searchCalls 判定显示）。
      ...(typeof candidate.searchCallEstimateCny === 'number' ? { searchCallEstimateCny: candidate.searchCallEstimateCny } : {}),
      // 角色归因：旧快照缺失；仅接受对象形状（durable 边界，字段值由渲染处数值化兜底）。
      ...(candidate.byRole !== null && typeof candidate.byRole === 'object'
        ? { byRole: candidate.byRole as { user: number; assistant: number; tool: number } }
        : {}),
      // 性能指标：旧快照缺失；仅接受含 byModel/byHourModel 的对象形状。
      ...(candidate.perf !== null && typeof candidate.perf === 'object'
        && isObj(candidate.perf.byModel) && isObj(candidate.perf.byHourModel)
        && validBuckets(candidate.perf.byModel, 1, isPerf) && validBuckets(candidate.perf.byHourModel, 2, isPerf)
        ? { perf: candidate.perf as ClientPerf }
        : {}),
      ...(typeof candidate.pluginVersion === 'string' ? { pluginVersion: candidate.pluginVersion } : {}),
      // 会话列表读不到（issue #119）：数字全部来自账本，可能是空——透传原因，
      // 界面据此显示「读取失败」而不是一片 0。
      ...(typeof candidate.sessionListError === 'string' ? { sessionListError: candidate.sessionListError } : {}),
    } }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
