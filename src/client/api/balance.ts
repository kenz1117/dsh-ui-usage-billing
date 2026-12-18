/**
 * GET /api/billing/balance：余额 + 对账提示（同一响应体）。30s 轮询单端点
 * 比拆成两个端点更省（余额查询本身已有熔断与重试），失败回退空值。
 */

import { BALANCE_CLIENT_HEADERS, type BalanceResponse, type ProviderBalance, type ReconcileNotice } from '../../pricing-shared.ts'
import { validWindows } from './subscriptions.ts'
import { fetchBilling } from './http.ts'

/** Path to the account-balance endpoint served by this plugin's node half. */
export const BALANCE_PATH = '/api/billing/balance'

/** 余额文档（服务端响应体的白名单切片）。 */
export interface BalanceDocSlice {
  balances: readonly ProviderBalance[]
  reconcile?: ReconcileNotice
  /** 服务端刷新超预算：本次余额来自上一次成功的查询（issue #104）。 */
  stale?: boolean
}

/**
 * 一次拉取 `/api/billing/balance` 的完整响应（余额行 + 对账提示）。余额与对账
 * 提示来自同一响应体，拆成两个函数会导致每 30 秒对同一端点发两次请求，故合并
 * 为单次 fetch；失败返回空值（余额 []、对账 undefined），由调用方降级。
 * @returns the balances and reconcile notice (both degraded on any failure).
 */
export async function fetchBalanceDoc(signal?: AbortSignal): Promise<BalanceDocSlice> {
  try {
    // The host publishes its release in the boot graph and keeps <html lang>
    // in sync with the active UI locale. Use the UI's timezone (not the node host's).
    const boot = Reflect.get(globalThis, '__DSH_BOOT__') as { release?: { version?: unknown } } | undefined
    const version = boot?.release?.version
    const locale = typeof document === 'undefined' ? '' : document.documentElement.lang
    const headers = typeof version === 'string' && version !== '' && locale !== '' ? {
      [BALANCE_CLIENT_HEADERS.version]: version,
      [BALANCE_CLIENT_HEADERS.locale]: locale,
      [BALANCE_CLIENT_HEADERS.timezone]: String(-new Date().getTimezoneOffset() * 60),
    } : undefined
    const response = await fetchBilling(BALANCE_PATH, { signal: signal ?? null, ...(headers && { headers }) })
    if (!response.ok) return { balances: [], stale: true }
    const text = await response.text()
    const parsed = JSON.parse(text) as unknown
    if (parsed === null || typeof parsed !== 'object') return { balances: [], stale: true }
    const doc = parsed as Partial<BalanceResponse>
    if (!Array.isArray(doc.balances) || doc.balances.some(row =>
      !row || typeof row.provider !== 'string' || typeof row.displayName !== 'string'
      || (row.windows !== undefined && !validWindows(row.windows))
      || (row.otherBalances !== undefined && (!Array.isArray(row.otherBalances) || row.otherBalances.some((b: NonNullable<ProviderBalance['otherBalances']>[number]) =>
        !b || typeof b.currency !== 'string' || !Number.isFinite(b.totalBalance))))
      || [row.attributedRoutes, row.sourceRouteAliases].some(v => v !== undefined && (!Array.isArray(v) || v.some(id => typeof id !== 'string')))
      || [row.totalBalance, row.grantedBalance, row.toppedUpBalance].some(v => v !== undefined && !Number.isFinite(v)))) return { balances: [], stale: true }
    return {
      balances: doc.balances,
      ...(doc.reconcile && (doc.reconcile.kind !== 'drift' || Number.isFinite(doc.reconcile.spent)) ? { reconcile: doc.reconcile } : {}),
      ...(doc.stale === true ? { stale: true } : {}),
    }
  } catch {
    return { balances: [], stale: true }
  }
}

/**
 * 拉取官方余额差对账提示（drift 时非空），供余额面板展示；失败返回 undefined。
 * 复用 {@link fetchBalanceDoc} 的同一响应，导出供对账提示渲染测试单独解析。
 * @returns the reconcile notice, or undefined on any failure / no drift.
 */
export async function fetchReconcile(): Promise<ReconcileNotice | undefined> {
  return (await fetchBalanceDoc()).reconcile
}
