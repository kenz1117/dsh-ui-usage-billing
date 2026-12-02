import { useEffect, useState } from 'react'
import { DEEPSEEK_LOGIN_ROUTE, DEEPSEEK_PLATFORM_ROUTE, safeRouteId, safeSiteKey, safeSiteOrigin, siteKeyParts, type PricingModel } from '../pricing-shared.ts'
import { fetchBilling } from './api/http.ts'
import type { UsageStats } from './domain/types.ts'
import { normalizeOriginInput, resolveCatalogKey } from './pricing.ts'

interface PriceInventory {
  models: PricingModel[]
  unlistedSources: string[]
  pending: boolean
  partial: boolean
  stale: boolean
}

function isPricingModel(value: unknown): value is PricingModel {
  if (value === null || typeof value !== 'object') return false
  const row = value as Partial<PricingModel>
  return typeof row.key === 'string' && row.key.trim() !== ''
    && (row.statsKey === undefined || (typeof row.statsKey === 'string' && row.statsKey.trim() !== ''))
    && typeof row.route === 'string' && Boolean(safeRouteId(row.route))
    && typeof row.name === 'string' && typeof row.channel === 'string' && typeof row.origin === 'string'
    && (!row.origin || Boolean(safeSiteOrigin(row.origin)))
}

/** Only the editor polls discovery. Keep stale candidates selectable without claiming they are current. */
export function useConfiguredPrices(active: boolean) {
  const [state, setState] = useState<PriceInventory>({ models: [], unlistedSources: [], partial: false, pending: true, stale: false })
  useEffect(() => {
    if (!active) return
    const ctl = new AbortController()
    let busy = false
    async function load() {
      if (busy || document.visibilityState === 'hidden') return
      busy = true
      setState(old => old.pending ? old : { ...old, pending: true })
      try {
        const res = await fetchBilling('/api/billing/pricing-models', { signal: ctl.signal })
        if (!res.ok) throw new Error('Model discovery failed')
        const doc = await res.json()
        if (!Array.isArray(doc?.models) || typeof doc.partial !== 'boolean') throw new Error('Invalid model list')
        const rows = doc.models.filter(isPricingModel) as PricingModel[]
        const models = rows.map(row => ({ ...row, origin: safeSiteOrigin(row.origin), channel: /[:/?#@]/.test(row.channel) ? row.route : row.channel }))
        // Older endpoints did not report routes intentionally omitted from discovery.
        const coverageKnown = Array.isArray(doc.unlistedSources) && doc.unlistedSources.every((key: unknown) =>
          typeof key === 'string' && /^(site|direct):/.test(key) && safeSiteKey(key) === key)
        const partial = doc.partial || rows.length !== doc.models.length || !coverageKnown
        if (!ctl.signal.aborted) setState({ models, unlistedSources: coverageKnown ? doc.unlistedSources : [], partial, pending: false, stale: false })
      } catch {
        if (!ctl.signal.aborted) setState(old => ({ ...old, partial: true, pending: false, stale: true }))
      } finally { busy = false }
    }
    void load()
    const timer = window.setInterval(load, 60_000)
    window.addEventListener('focus', load)
    document.addEventListener('visibilitychange', load)
    return () => {
      ctl.abort(); window.clearInterval(timer)
      window.removeEventListener('focus', load)
      document.removeEventListener('visibilitychange', load)
    }
  }, [active])
  return state
}

export function priceIdentity(key: string, origin = ''): string {
  return JSON.stringify([resolveCatalogKey(key.trim()), origin.trim() ? normalizeOriginInput(origin.trim()) : ''])
}

type ConfigStatus = 'configured' | 'unconfigured' | 'unknown'
interface PriceOption {
  id: string
  key: string
  name: string
  channel: string
  origin: string
  site: string
  configStatus: ConfigStatus
  modelStatus: ConfigStatus
  catalogOnly?: boolean
  history?: boolean
  confirmModelWide?: boolean
  calls: number
  searches: number
}

type CatalogOption = { key: string; name: string; provider: string }

/** Option identity includes the direct route. Saving a price still uses model + origin. */
export function priceOptions(inventory: PriceInventory, stats: UsageStats, catalog: readonly CatalogOption[] = []): PriceOption[] {
  const options = new Map<string, PriceOption>()
  const configuredKeys = new Set<string>()
  const protectedHistoryKeys = new Set<string>()
  const unlisted = new Set(inventory.unlistedSources)
  const incomplete = inventory.partial || inventory.pending || inventory.stale
  function add(key: string, site: string, name = '', channel = ''): PriceOption {
    const parts = siteKeyParts(site)
    const origin = parts.kind === 'site' ? parts.origin : ''
    const id = JSON.stringify(site && !origin ? [key, '', site] : [key, origin])
    const existing = options.get(id)
    if (existing) return existing
    const option: PriceOption = { id, key, name, site, origin, channel, configStatus: 'unknown', modelStatus: 'unknown', calls: 0, searches: 0 }
    options.set(id, option)
    return option
  }

  // The server's statsKey includes host-configured aliases unavailable to the browser.
  // Keep the configured ID visible but edit the same canonical key as the recorded usage.
  for (const m of inventory.models) {
    if (m.route === DEEPSEEK_LOGIN_ROUTE) continue
    const key = m.statsKey ?? m.key
    const site = m.origin ? `site:${m.origin}` : `direct:${m.route}`
    const channel = !m.origin && m.channel !== m.route ? `${m.channel} (${m.route})` : m.channel
    const option = add(key, site, m.key !== key ? m.key : m.name, channel)
    if (!inventory.stale && !inventory.pending) {
      configuredKeys.add(key)
      option.configStatus = 'configured'
    }
  }
  const located = new Set<string>()
  for (const day of Object.values(stats.byDayModelsSite ?? {})) {
    for (const [key, sites] of Object.entries(day)) {
      for (const [raw, cell] of Object.entries(sites)) {
        if (cell.calls <= 0) continue
        located.add(key)
        const site = safeSiteKey(raw)
        if (site === 'direct:deepseek' || site === `direct:${DEEPSEEK_PLATFORM_ROUTE}` || site === `direct:${DEEPSEEK_LOGIN_ROUTE}`) protectedHistoryKeys.add(key)
        if (site === `direct:${DEEPSEEK_LOGIN_ROUTE}`) continue
        const parts = siteKeyParts(site)
        const option = add(key, site, '', parts.kind === 'site' ? '' : parts.route)
        option.history = true
        option.calls += cell.calls
        const searches = cell.searchCalls ?? 0
        if (site === 'direct:deepseek' && searches > 0 && searches <= cell.calls) option.searches += searches
        if (!option.origin && (parts.kind === 'unknown' || stats.channelStatus?.[site])) option.confirmModelWide = true
      }
    }
  }
  // Legacy totals and unpricedModels describe the same history, both lack a source.
  for (const key of new Set([...Object.keys(stats.byModel).filter(key => stats.byModel[key]!.calls > 0), ...stats.unpricedModels ?? []])) {
    if (located.has(key)) continue
    const option = add(key, 'unknown')
    option.history = true
    option.confirmModelWide = true
  }
  for (const entry of catalog) {
    const option = add(entry.key, '', entry.name, entry.provider)
    option.catalogOnly = true
  }

  for (const option of options.values()) {
    if (configuredKeys.has(option.key)) option.modelStatus = 'configured'
    else if (!incomplete && !unlisted.size && !protectedHistoryKeys.has(option.key)) option.modelStatus = 'unconfigured'
    if (!option.site) { option.configStatus = option.modelStatus; continue }
    if (option.configStatus === 'configured' || incomplete || unlisted.has(option.site)) continue
    const parts = siteKeyParts(option.site)
    if (parts.kind === 'unknown') {
      // Without an origin, route absence requires explicit current channel evidence.
      if (parts.route && !unlisted.size && stats.channelStatus?.[option.site] === 'missing'
          && !inventory.models.some(m => m.route === parts.route)) option.configStatus = 'unconfigured'
      continue
    }
    // Built-in routes and synthetic search history can exist outside provider discovery.
    if (parts.kind === 'direct' && (parts.route === 'deepseek' || parts.route === DEEPSEEK_PLATFORM_ROUTE)) continue
    option.configStatus = 'unconfigured'
  }
  return [...options.values()].sort((a, b) => a.channel.localeCompare(b.channel) || a.key.localeCompare(b.key) || a.site.localeCompare(b.site))
}
