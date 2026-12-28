/**
 * GET /api/billing/relay-quotas：中转站额度（New API / Sub2API）。
 * 失败抛出（调用方据此保留旧快照）。
 */

import type { RelayResponse } from '../../pricing-shared.ts'
import { validWindows } from './subscriptions.ts'
import { fetchBilling } from './http.ts'

/** Path to the relay-site quota endpoint served by this plugin's node half. */
export const RELAY_PATH = '/api/billing/relay-quotas'

/**
 * 拉取中转站额度（New API / Sub2API 的余额与滚动窗口）；失败抛出（调用方据此保留旧快照）。
 * @returns the relay-site quota rows（成功但无中转配置时为空数组）。
 */
export async function fetchRelayQuotas(signal?: AbortSignal): Promise<RelayResponse & { stale: boolean }> {
  const response = await fetchBilling(RELAY_PATH, { signal: signal ?? null })
  if (!response.ok) throw new Error(`relay-quotas HTTP ${String(response.status)}`)
  const text = await response.text()
  const parsed = JSON.parse(text) as unknown
  if (parsed !== null && typeof parsed === 'object' && 'quotas' in parsed) {
    const doc = parsed as RelayResponse & { stale?: boolean }
    if (!Array.isArray(doc.quotas) || doc.quotas.some(row => !row || typeof row.route !== 'string'
      || typeof row.origin !== 'string' || typeof row.displayName !== 'string'
      || (row.unsupported !== undefined && row.unsupported !== true)
      || (row.balance !== undefined && !Number.isFinite(row.balance))
      || (row.windows !== undefined && !validWindows(row.windows)))) throw new Error('Invalid relay quotas')
    if (doc.exclusions !== undefined && (!Array.isArray(doc.exclusions) || doc.exclusions.some(row =>
      !row || typeof row.label !== 'string' || !Number.isSafeInteger(row.matches) || row.matches < 0))) {
      throw new Error('Invalid relay exclusions')
    }
    return { ...doc, stale: doc.stale === true }
  }
  throw new Error('relay-quotas: invalid response')
}
