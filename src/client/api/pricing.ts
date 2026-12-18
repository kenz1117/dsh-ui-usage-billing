import { useSyncExternalStore } from 'react'
import { applyBuiltinCatalog, applyLivePricing, type ModelEntry } from '../pricing.ts'
import type { LivePrice, LivePricing } from '../../pricing-shared.ts'
import { fetchBilling } from './http.ts'

export const PRICING_PATH = '/api/billing/pricing'
export const PRICING_REFRESH_PATH = '/api/billing/pricing/refresh'

type PricingDocument = LivePricing & { catalog: ModelEntry[]; aliases: Record<string, string> }
type PricingStatus = 'loading' | 'failed' | 'builtin' | 'live'

// The catalog is shared by the sidebar, settings and main panel. All consumers
// must re-render after it changes, even if usage arrived before the prices.
let snapshot = { status: 'loading' as PricingStatus, syncedAt: 0 }
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function usePricing() {
  return useSyncExternalStore(subscribe, () => snapshot)
}

function publish(status: PricingStatus, syncedAt = snapshot.syncedAt): void {
  snapshot = { status, syncedAt }
  listeners.forEach(fn => fn())
}

let pending: Promise<boolean> | undefined
let manual: Promise<boolean> | undefined
let retry: ReturnType<typeof setTimeout> | undefined
let sequence = 0

function isPrice(price: LivePrice): boolean {
  return !!price && [price.input, price.output, price.cacheHit].every(n => Number.isFinite(n) && n >= 0)
    && (price.cacheWrite === undefined || Number.isFinite(price.cacheWrite))
}

function isRow(row: Pick<ModelEntry, 'key' | 'name' | 'provider'> & { price: LivePrice }): boolean {
  return !!row && typeof row.key === 'string' && typeof row.name === 'string' && typeof row.provider === 'string'
    && isPrice(row.price)
}

async function requestPricing(refresh: boolean, attempt: number): Promise<boolean> {
  const id = ++sequence
  clearTimeout(retry)
  try {
    const response = await fetchBilling(refresh ? PRICING_REFRESH_PATH : PRICING_PATH, refresh
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', timeoutMs: 30_000 }
      : {})
    if (!response.ok) throw new Error('Pricing unavailable')
    const doc = JSON.parse(await response.text()) as PricingDocument
    if (id !== sequence) return false
    if (!['live', 'builtin'].includes(doc.source) || !Array.isArray(doc.catalog) || !doc.catalog.length
      || !doc.aliases || typeof doc.aliases !== 'object' || Array.isArray(doc.aliases)
      || Object.values(doc.aliases).some(key => typeof key !== 'string')
      || (doc.syncedAt !== undefined && !Number.isFinite(doc.syncedAt))
      || (doc.extraModels !== undefined && (!Array.isArray(doc.extraModels) || !doc.extraModels.every(isRow)))
      || (doc.prices !== undefined && (!doc.prices || typeof doc.prices !== 'object' || Array.isArray(doc.prices)
        || !Object.values(doc.prices).every(isPrice)))
      || doc.catalog.some(row => !isRow(row) || (row.price.offPeak !== undefined && !isPrice(row.price.offPeak)))) {
      throw new Error('Invalid pricing')
    }
    // The POST returns the same document as GET. Apply it directly.
    applyBuiltinCatalog(doc.catalog, doc.aliases)
    applyLivePricing(doc)
    publish(doc.source, doc.syncedAt ?? 0)
    if (!refresh && doc.source === 'builtin' && attempt < 3) {
      retry = setTimeout(() => { if (listeners.size && id === sequence) void loadLivePricing(attempt + 1) }, 2_000)
    }
    return true
  } catch {
    if (id === sequence) publish('failed')
    return false
  }
}

export function loadLivePricing(attempt = 0): Promise<boolean> {
  if (manual) return manual
  pending ??= requestPricing(false, attempt).finally(() => { pending = undefined })
  return pending
}

export function syncPricingNow(): Promise<boolean> {
  manual ??= requestPricing(true, 0).finally(() => { manual = undefined })
  return manual
}
