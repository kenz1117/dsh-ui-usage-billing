import type { Context } from '@deepseek-ai/cordis'
import { ANONYMOUS_ROUTE_AUTH, guardLoopback } from '../guard.ts'
import { isOfficialBaseUrl } from '../relay.ts'
import { safeRouteId, safeSiteOrigin, type PricingModel } from '../pricing-shared.ts'
import { resolveCatalogKey } from '../client/pricing.ts'

interface Registry {
  listProviders(): readonly { id: string; name?: string }[]
  listModels(route: string): Promise<readonly { id: string; name?: string }[]>
}
interface Profile { models?: unknown; displayName?: string; baseURL?: string }

type PricingModelsResult = { models: PricingModel[]; partial: boolean; unlistedSources: string[] }
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const MODEL_CACHE_MS = 60_000
const PARTIAL_MODEL_CACHE_MS = 15_000

/** Display names are user/adapter supplied and may contain a pasted endpoint. */
function channelLabel(name: unknown, fallback: string): string {
  if (typeof name !== 'string' || !name.trim()) return fallback
  if (/https?:\/\/|[?&](?:key|token|secret)=|\b(?:sk[-_]|AIza|gh[pousr]_|AKIA|Bearer\s)/i.test(name)) return fallback
  return name
}

// Bound each provider separately: one stalled discovery must not hide static rows.
async function discover(registry: Registry, route: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([registry.listModels(route), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Model discovery timed out')), 5000)
    })])
  } finally { clearTimeout(timer) }
}

/** Static settings remain authoritative even when the registry is unavailable. */
export async function configuredPricingModels(ctx: Context): Promise<PricingModelsResult> {
  const routes = new Map<string, string>()
  let partial = false
  let registry: Registry | undefined
  const profiles = new Map<string, Profile>()
  try {
    const value = ctx.settings.describe({ redactSecrets: true }).find(item => item.ns === 'llm-pi-ai')?.value as { providers?: Record<string, Profile> } | undefined
    if (!value?.providers || typeof value.providers !== 'object' || Array.isArray(value.providers)) partial = true
    for (const [id, profile] of Object.entries(partial ? {} : value!.providers!)) {
      if (!safeRouteId(id) || !profile || typeof profile !== 'object' || Array.isArray(profile)) { partial = true; continue }
      profiles.set(id, profile)
      routes.set(id, channelLabel(profile.displayName, id))
    }
  } catch { partial = true }
  try {
    registry = ctx.get('llm') as Registry | undefined
    const providers = registry?.listProviders()
    if (!Array.isArray(providers)) partial = true
    for (const p of Array.isArray(providers) ? providers : []) {
      if (!safeRouteId(p?.id)) { partial = true; continue }
      const displayName = profiles.get(p.id)?.displayName
      routes.set(p.id, channelLabel(displayName, channelLabel(p.name, p.id)))
    }
  } catch { partial = true }
  const unlistedSources = new Set<string>()
  const groups = await Promise.all([...routes].map(async ([route, channel]) => {
    if (route === 'deepseek-account') {
      unlistedSources.add('direct:deepseek-account')
      return []
    }
    const profile = profiles.get(route)
    const endpoint = safeSiteOrigin(profile?.baseURL ?? '')
    if (profile?.baseURL !== undefined && profile.baseURL !== '' && !endpoint) {
      partial = true
      return []
    }
    const origin = endpoint && !isOfficialBaseUrl(endpoint) ? endpoint : ''
    function parse(list: unknown): PricingModel[] {
      if (!Array.isArray(list)) { partial = true; return [] }
      const models: PricingModel[] = []
      for (const m of list) {
        if (typeof m?.id !== 'string' || !m.id.trim() || (m.name !== undefined && typeof m.name !== 'string')) {
          partial = true
          continue
        }
        const statsKey = resolveCatalogKey(m.id)
        models.push({ key: m.id, ...(statsKey !== m.id && { statsKey }), name: m.name ?? m.id, route, channel, origin })
      }
      return models
    }
    const declared = parse(profile?.models === undefined ? [] : profile.models)
    if (declared.length) return declared
    const source = origin ? `site:${origin}` : `direct:${route}`
    if (!registry) { unlistedSources.add(source); return [] }
    try {
      const models = parse(await discover(registry, route))
      if (!models.length) unlistedSources.add(source)
      return models
    } catch (error) {
      // NO_ADAPTER is a normal configured-but-unregistered route. Older hosts
      // may expose just the registration error message instead of its machine code.
      if ((error && typeof error === 'object' && 'code' in error && error.code === 'NO_ADAPTER') ||
          (error instanceof Error && error.message === `no adapter registered for provider "${route}"`)) {
        unlistedSources.add(origin ? `site:${origin}` : `direct:${route}`)
      } else partial = true
      return []
    }
  }))
  return { models: groups.flat(), partial, unlistedSources: [...unlistedSources].sort() }
}

export function registerPricingModelsRoute(ctx: Context, trustedHosts: ReadonlySet<string>): void {
  ctx.effect(() => {
    let cached: PricingModelsResult | undefined
    let expiresAt = 0
    let inFlight: Promise<PricingModelsResult> | undefined
    function load(): Promise<PricingModelsResult> {
      if (cached && Date.now() < expiresAt) return Promise.resolve(cached)
      return inFlight ??= configuredPricingModels(ctx).then(result => {
        cached = result
        expiresAt = Date.now() + (result.partial ? PARTIAL_MODEL_CACHE_MS : MODEL_CACHE_MS)
        return result
      }).finally(() => { inFlight = undefined })
    }
    return ctx.webServer.register({
      kind: 'exact', path: '/api/billing/pricing-models', ...ANONYMOUS_ROUTE_AUTH,
      async handler(req, res) {
        if (!guardLoopback(req, res, trustedHosts)) return
        if (req.method !== 'GET') {
          res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' })
          res.end(JSON.stringify({ error: 'method not allowed' }))
          return
        }
        const body = await load()
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(body))
      },
    })
  }, 'usage-billing: pricing models route')
}
