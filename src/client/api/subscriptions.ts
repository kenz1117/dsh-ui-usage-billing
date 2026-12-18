/**
 * GET /api/billing/subscriptions：订阅套餐剩余额度（供订阅面板）。
 * 失败抛出（调用方据此保留旧快照）。
 */

import type { SubscriptionQuota, SubscriptionResponse, SubscriptionWindow } from '../../pricing-shared.ts'
import { fetchBilling } from './http.ts'

/** Path to the subscription-plan quota endpoint served by this plugin's node half. */
export const SUBSCRIPTIONS_PATH = '/api/billing/subscriptions'

export function validWindows(value: unknown): boolean {
  return Array.isArray(value) && value.every((win: SubscriptionWindow) =>
    win && typeof win.kind === 'string' && Number.isFinite(win.remainingPercent)
    && (win.usedPercent === undefined || Number.isFinite(win.usedPercent))
    && (win.resetsAt === undefined || typeof win.resetsAt === 'string'))
}

/** 订阅额度响应（白名单切片）。 */
export interface SubscriptionsDoc {
  quotas: readonly SubscriptionQuota[]
  /** 服务端刷新超预算：额度来自上一次成功的查询（issue #104）。 */
  stale?: boolean
}

/**
 * 拉取订阅套餐剩余额度（供订阅面板）；失败抛出，成功的空列表用于清除旧值。
 * @returns validated quota rows.
 */
export async function fetchSubscriptions(signal?: AbortSignal): Promise<SubscriptionsDoc> {
  const response = await fetchBilling(SUBSCRIPTIONS_PATH, { signal: signal ?? null })
  if (!response.ok) throw new Error(`subscriptions HTTP ${String(response.status)}`)
  const text = await response.text()
  const parsed = JSON.parse(text) as unknown
  if (parsed !== null && typeof parsed === 'object' && 'quotas' in parsed) {
    const doc = parsed as SubscriptionResponse & { stale?: unknown }
    if (!Array.isArray(doc.quotas) || doc.quotas.some(row => !row || typeof row.displayName !== 'string'
      || !validWindows(row.windows))) throw new Error('Invalid subscriptions')
    return {
      quotas: doc.quotas,
      ...(doc.stale === true ? { stale: true } : {}),
    }
  }
  throw new Error('subscriptions: invalid response')
}
