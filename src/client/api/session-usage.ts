/**
 * GET /api/billing/session-usage?session=<id>：单会话用量切片（issue #157）。
 *
 * 输入框旁的即时代费条按它取当前会话（含后代子会话）的 token 桶，再按用户在
 * 设置里填的自定义单价重估。为什么不用聚合文档：`bySession` 只有宿主按内置
 * 目录算好的 cost，且按费用倒序只下发前 100 行——自定义价模型的会话在宿主侧
 * 费用为 0，会话数一多连行都被挤掉。
 *
 * 失败（非 2xx / 非 JSON / 形状不对 / 超时）返回 null：调用方回落到聚合文档的
 * `bySession` 行，即本端点出现之前的数字。切片按字段 typeof 逐桶校验——坏格会让
 * 重估算出 NaN，宁可整片弃用。
 */

import type { SessionUsageSlice, UsageSlice, UsageStats } from '../domain/types.ts'
import { fetchBilling } from './http.ts'

/** Path to the session-usage endpoint served by this plugin's node half. */
export const SESSION_USAGE_PATH = '/api/billing/session-usage'

type TotalCell = UsageStats['total']
type ModelCell = UsageStats['byModel'][string]
type DayCell = UsageStats['byDay'][string]
type DayModelCell = NonNullable<UsageStats['byDayModels']>[string][string]
type SiteCell = NonNullable<UsageStats['byDayModelsSite']>[string][string][string]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 一格 token 桶的六个核心数字字段（与聚合文档形状金丝雀的同款检查）。 */
export function hasCoreNumbers(value: unknown): boolean {
  if (!isRecord(value)) return false
  for (const key of ['calls', 'input', 'output', 'cacheHit', 'cacheMiss', 'cost']) {
    if (!Number.isFinite(value[key])) return false
  }
  return ['reasoning', 'cacheWrite', 'officialCost', 'officialCalls', 'planCalls', 'searchCalls'].every(key =>
    value[key] === undefined || Number.isFinite(value[key]))
}

/** total / byModel / byDay 的桶另带 reasoning（与 byDayModels 的格的区别所在）。 */
function hasReasoning(value: unknown): boolean {
  return isRecord(value) && typeof value.reasoning === 'number'
}

function isTotal(value: unknown): value is TotalCell {
  return hasCoreNumbers(value) && hasReasoning(value)
}

function isModelCell(value: unknown): value is ModelCell {
  return hasCoreNumbers(value) && hasReasoning(value)
}

function isDayCell(value: unknown): value is DayCell {
  return hasCoreNumbers(value) && hasReasoning(value)
}

function isDayModelCell(value: unknown): value is DayModelCell {
  return hasCoreNumbers(value)
}

function isSiteCell(value: unknown): value is SiteCell {
  return hasCoreNumbers(value)
}

/** `{键: 桶}` 一层：每个值都过同一道格校验。 */
function isCellMap<T>(value: unknown, isCell: (cell: unknown) => cell is T): value is Record<string, T> {
  if (!isRecord(value)) return false
  for (const cell of Object.values(value)) {
    if (!isCell(cell)) return false
  }
  return true
}

/** 校验并收窄一片用量；任一桶形状不对即整片弃用（undefined）。 */
function sliceOf(value: unknown): UsageSlice | undefined {
  if (!isRecord(value)) return undefined
  const { total, byModel, byDay, byDayModels, byDayModelsSite } = value
  if (!isTotal(total) || !isCellMap(byModel, isModelCell) || !isCellMap(byDay, isDayCell)) return undefined
  if (!isCellMap(byDayModels, (cell): cell is Record<string, DayModelCell> => isCellMap(cell, isDayModelCell))) return undefined
  let sites: NonNullable<UsageSlice['byDayModelsSite']> | undefined
  if (byDayModelsSite !== undefined) {
    const isDaySite = (cell: unknown): cell is Record<string, Record<string, SiteCell>> =>
      isCellMap(cell, (inner): inner is Record<string, SiteCell> => isCellMap(inner, isSiteCell))
    if (!isCellMap(byDayModelsSite, isDaySite)) return undefined
    sites = byDayModelsSite
  }
  return {
    total,
    byModel,
    byDay,
    byDayModels,
    // exactOptionalPropertyTypes：没有三维桶时不带 key。
    ...(sites === undefined ? {} : { byDayModelsSite: sites }),
  }
}

/**
 * 取一个会话的用量切片；失败返回 null（调用方回落聚合文档的 bySession 行）。
 * @param sessionId - 当前会话 id。
 * @returns 本体（必带）与后代合计（无后代时缺省）的切片。
 */
export async function loadSessionUsage(sessionId: string, signal?: AbortSignal): Promise<SessionUsageSlice | null> {
  try {
    const response = await fetchBilling(`${SESSION_USAGE_PATH}?session=${encodeURIComponent(sessionId)}`, { signal: signal ?? null })
    if (!response.ok) return null
    const parsed = JSON.parse(await response.text()) as unknown
    if (!isRecord(parsed)) return null
    const own = sliceOf(parsed.own)
    if (own === undefined) return null
    const family = sliceOf(parsed.family)
    // exactOptionalPropertyTypes：没有后代切片时不带 family 键。
    return { own, ...(family === undefined ? {} : { family }) }
  } catch {
    // 取数失败（超时 / 网络故障 / 响应不是 JSON）：回落聚合文档，不在这里报错误态。
    return null
  }
}
