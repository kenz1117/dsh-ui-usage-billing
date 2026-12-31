import { useCallback, useEffect, useRef, useState } from 'react'
import type { UsageStats } from '../domain/types.ts'
import { loadUsageStats } from './usage-stats.ts'
import { fetchBalanceDoc } from './balance.ts'
import { fetchSubscriptions } from './subscriptions.ts'
import { fetchRelayQuotas } from './relay.ts'

type Reading<T> = {
  data?: T
  stale: boolean
  receivedAt?: number
  error?: string
}
type Result<T> = { data?: T; stale?: boolean; error?: string }

/** One gate per endpoint. A superseded request cannot commit or unlock its successor. */
export function useReading<T>(load: (signal: AbortSignal) => Promise<Result<T>>, timestamp?: (data: T) => number | undefined) {
  const [reading, setReading] = useState<Reading<T>>({ stale: false })
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [])
  const refresh = useCallback((force = false) => {
    if (pending.current && !force) return
    pending.current?.abort()
    const current = new AbortController()
    pending.current = current
    const commit = (result: Result<T>): void => {
      if (pending.current !== current) return
      pending.current = null
      const receivedAt = Date.now()
      setReading(prev => {
        const { data, error } = result
        const last = prev.data && timestamp?.(prev.data)
        const next = data && timestamp?.(data)
        if (typeof last === 'number' && typeof next === 'number' && next < last) {
          return { ...prev, stale: true, ...(error && { error }) }
        }
        // A stale snapshot still replaces older data when its timestamp is newer
        // (issue #174): a slow host aggregation can serve only stale snapshots,
        // and dropping every stale response froze the sidebar at startup values.
        // Only non-newer stale snapshots (or endpoints without timestamps) are rejected.
        const incomingIsNewer = typeof last === 'number' && typeof next === 'number' && next > last
        if (data === undefined || (result.stale && prev.data !== undefined && !incomingIsNewer)) {
          return { ...prev, stale: true, ...(error && { error }) }
        }
        return { data, stale: !!result.stale, ...(result.stale ? {} : { receivedAt }), ...(error && { error }) }
      })
    }
    void load(current.signal).then(commit, () => commit({ stale: true }))
  }, [load, timestamp])
  return [reading, refresh] as const
}

async function statsReading(signal: AbortSignal, includePlan = false): Promise<Result<UsageStats>> {
  const result = await loadUsageStats(signal, includePlan ? { includePlan: true } : undefined)
  if (!result.ok) return { error: result.reason }
  const { stats } = result
  const error = stats.sessionListError
  if (error && !stats.total.calls) return { error }
  return { data: stats, stale: !!(stats.staleSnapshot || error), ...(error && { error }) }
}

const updatedAt = (stats: UsageStats): number | undefined => stats.updatedAt
async function balancesReading(signal: AbortSignal) {
  const data = await fetchBalanceDoc(signal)
  return { data, stale: !!data.stale }
}
export async function subscriptionsReading(signal: AbortSignal) {
  const doc = await fetchSubscriptions(signal)
  return { data: doc.quotas, stale: !!doc.stale }
}
async function relayReading(signal: AbortSignal) {
  const doc = await fetchRelayQuotas(signal)
  return { data: doc, stale: doc.stale }
}

export function useBillingData(options?: { includePlan?: boolean }) {
  const includePlan = options?.includePlan === true
  const statsLoader = useCallback((signal: AbortSignal) => statsReading(signal, includePlan), [includePlan])
  const [usage, load] = useReading(statsLoader, updatedAt)
  const prevIncludePlan = useRef(includePlan)
  useEffect(() => {
    if (prevIncludePlan.current === includePlan) return
    prevIncludePlan.current = includePlan
    load(true)
  }, [includePlan, load])
  const [balance, loadBalance] = useReading(balancesReading)
  const [subscriptions, loadSubscriptions] = useReading(subscriptionsReading)
  const [relay, loadRelay] = useReading(relayReading)
  const reloadStats = useCallback((force = false) => {
    load(force)
    loadBalance(force)
    loadSubscriptions(force)
    loadRelay(force)
  }, [load, loadBalance, loadSubscriptions, loadRelay])
  return { usage, balance, subscriptions, relay, reloadStats }
}
