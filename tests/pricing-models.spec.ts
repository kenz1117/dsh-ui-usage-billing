import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { configuredPricingModels, registerPricingModelsRoute } from '../src/routes/pricing-models.ts'
import { priceOptions } from '../src/client/price-picker.ts'
import { applyUserModelAliases } from '../src/client/pricing.ts'

describe('pricing picker discovery', () => {
  it('retains static routes, excludes accounts, and isolates discovery failures', async () => {
    const listModels = vi.fn(async (route: string) => {
      if (route === 'broken') throw new Error('offline')
      return [{ id: 'found' }]
    })
    const providers = { static: { models: [{ id: 'route：未用' }], baseURL: 'https://user:pass@relay.test/v1?token=hidden' }, empty: { models: [] }, 'deepseek-account': { models: [{ id: 'account' }] } }
    const describeSettings = vi.fn(() => [{ ns: 'llm-pi-ai', value: { providers } }])
    const doc = await configuredPricingModels({ settings: { describe: describeSettings }, get: () => ({ listProviders: () => ['broken', 'dynamic', 'deepseek-account'].map(id => ({ id })), listModels }) } as never)
    expect(describeSettings).toHaveBeenCalledWith({ redactSecrets: true })
    expect(listModels.mock.calls.flat().sort()).toEqual(['broken', 'dynamic', 'empty'])
    expect(doc.partial).toBe(true)
    expect(doc.unlistedSources).toEqual(['direct:deepseek-account'])
    expect(doc.models.map(m => [m.route, m.key, m.origin])).toEqual([
      ['static', 'route：未用', 'https://relay.test'], ['empty', 'found', ''], ['dynamic', 'found', ''],
    ])
    expect(JSON.stringify(doc)).not.toContain('pass')
  })

  it('excludes malformed endpoint sources and redacts credential-bearing channel labels', async () => {
    const providers = {
      malformed: { baseURL: 'bad/path?token=SECRET', models: [{ id: 'invalid-route-model' }] },
      'sk-SECRET': { models: [{ id: 'private-route-model' }] },
      safe: { displayName: 'https://user:SECRET@relay.test/path', models: [{ id: 'valid' }] },
    }
    const result = await configuredPricingModels({ settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }, get: () => ({ listProviders: () => [] }) } as never)
    expect(result.partial).toBe(true)
    expect(result.models).toMatchObject([{ key: 'valid', route: 'safe', channel: 'safe' }])
    expect(JSON.stringify(result)).not.toContain('SECRET')
  })

  it('keeps empty inventories source-local and safely discovers unusual route IDs', async () => {
    const providers = { '中转/1': { baseURL: 'https://u:SECRET@relay.test/v1?token=SECRET' }, 'Board + 2': {}, '中转 2': {} }
    const registered = [...Object.keys(providers), '../1', 'Bearer SECRET', 'https://user:SECRET@host', 'sk-SECRET'].map(id => ({ id }))
    const listModels = vi.fn(async (id: string) => id === '中转 2' ? [{ id: 'flash' }] : [])
    const doc = await configuredPricingModels({ settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }, get: () => ({ listProviders: () => registered, listModels }) } as never)
    expect(listModels.mock.calls.flat().sort()).toEqual(Object.keys(providers).sort())
    expect(doc.models[0]).toMatchObject({ key: 'flash', route: '中转 2' })
    expect(doc.unlistedSources).toEqual(['direct:Board + 2', 'site:https://relay.test'])
    expect(JSON.stringify(doc)).not.toMatch(/SECRET|user:|\.\.\//)
    const healthy = await configuredPricingModels({ settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }, get: () => ({ listProviders: () => [], listModels }) } as never)
    expect(healthy.partial).toBe(false)
    const sites = { 'site:https://relay.test': { calls: 1 }, 'direct:Board + 2': { calls: 1 }, 'direct:removed': { calls: 1 } }
    const options = priceOptions({ ...healthy, pending: false, stale: false }, { byDayModelsSite: { day: { flash: sites } }, byModel: {} } as never)
    expect(Object.fromEntries(options.map(o => [o.site, o.configStatus]))).toMatchObject({ 'site:https://relay.test': 'unknown', 'direct:Board + 2': 'unknown', 'direct:removed': 'unconfigured' })
  })

  it('keeps the configured ID and includes the host-resolved usage key for aliases', async () => {
    applyUserModelAliases({ 'my-inference-deployment': 'flash' })
    try {
      const providers = { relay: { models: [{ id: 'my-inference-deployment' }, { id: 'unmapped' }], baseURL: 'https://relay.test/v1' } }
      const doc = await configuredPricingModels({ settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }, get: () => undefined } as never)
      expect(doc.models[0]).toMatchObject({ key: 'my-inference-deployment', statsKey: 'flash', origin: 'https://relay.test' })
      expect(doc.models[1]).not.toHaveProperty('statsKey')
    } finally { applyUserModelAliases(undefined) }
  })

  it('marks malformed rows partial while retaining valid static and discovered rows', async () => {
    const providers = { static: { models: [{ id: 'valid' }, { id: 42 }, { id: ' ', name: 'Empty' }] } }
    const ctx = {
      settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] },
      get: () => ({ listProviders: () => [{ id: 'dynamic' }], listModels: async () => [{ id: 'found' }, null] }),
    }
    const doc = await configuredPricingModels(ctx as never)
    expect(doc.partial).toBe(true)
    expect(doc.models.map(row => row.key)).toEqual(['valid', 'found'])
  })

  it('skips missing adapters without warnings and discovers providers with no usable declarations', async () => {
    const providers = { missing: {}, damaged: { models: [{ id: 42 }, null] }, mixed: { models: [{ id: 'static' }, {}] } }
    const listModels = vi.fn(async (route: string) => {
      if (route === 'missing') throw Object.assign(new Error('Missing adapter'), { code: 'NO_ADAPTER' })
      return [{ id: 'discovered' }]
    })
    const ctx = (configured: object) => ({ settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: configured } }] }, get: () => ({ listProviders: () => [], listModels }) })
    expect(await configuredPricingModels(ctx({ missing: {} }) as never)).toEqual({ models: [], partial: false, unlistedSources: ['direct:missing'] })
    listModels.mockClear()
    const recovered = await configuredPricingModels(ctx(providers) as never)
    expect(recovered.partial).toBe(true)
    expect(recovered.models.map(m => m.key)).toEqual(['discovered', 'static'])
    expect(listModels.mock.calls.flat()).toEqual(['missing', 'damaged'])
  })

  it('coalesces concurrent requests and caches success and partial results for their TTLs', async () => {
    vi.useFakeTimers()
    try {
      let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
      const listModels = vi.fn(async () => [{ id: 'found' }])
      const ctx = {
        effect: (callback: () => unknown) => callback(),
        settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: {} } }] },
        get: () => ({ listProviders: () => [{ id: 'dynamic' }], listModels }),
        webServer: { register: (route: { handler: typeof handler }) => { handler = route.handler } },
      }
      registerPricingModelsRoute(ctx as never, new Set())
      const loopback = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }
      const rejected = { writeHead: vi.fn(), end: vi.fn() }
      await handler({ method: 'POST', ...loopback } as IncomingMessage, rejected as unknown as ServerResponse)
      expect(rejected.writeHead).toHaveBeenCalledWith(405, { allow: 'GET', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      expect(JSON.parse(rejected.end.mock.calls[0]![0])).toHaveProperty('error')
      expect(listModels).not.toHaveBeenCalled()
      async function get() {
        const req = { method: 'GET', headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }
        const res = { writeHead: vi.fn(), end: vi.fn() }
        await handler(req as IncomingMessage, res as unknown as ServerResponse)
        expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ 'cache-control': 'no-store' }))
        return JSON.parse(res.end.mock.calls[0]![0])
      }
      const [a, b] = await Promise.all([get(), get()])
      expect(a).toEqual({ models: [{ key: 'found', name: 'found', route: 'dynamic', channel: 'dynamic', origin: '' }], partial: false, unlistedSources: [] })
      expect(b).toEqual(a)
      expect(listModels).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(59_999)
      expect(await get()).toEqual(a)
      expect(listModels).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      listModels.mockImplementationOnce(() => new Promise(() => {}))
      const stalled = get()
      await vi.advanceTimersByTimeAsync(5000)
      expect(await stalled).toEqual({ models: [], partial: true, unlistedSources: [] })
      vi.advanceTimersByTime(14_999)
      expect(await get()).toEqual({ models: [], partial: true, unlistedSources: [] })
      expect(listModels).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(1)
      expect(await get()).toEqual(a)
      expect(listModels).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins model aliases only at the same source, isolates direct search, and preserves omissions', () => {
    const row = { key: 'flash', name: 'Flash', channel: 'Provider', route: 'other', origin: '' }
    const inventory = { models: [row, { ...row, route: 'relay', key: 'raw-deployment', statsKey: 'flash', origin: 'https://a.test' }],
      unlistedSources: ['site:https://omitted.test'], partial: false, pending: false, stale: false }
    const stats = { byDayModelsSite: { day: { flash: {
      'site:https://user:pass@a.test/path?q=secret': { calls: 3 }, 'direct:other': { calls: 1 },
      'direct:deepseek': { calls: 4, searchCalls: 4 }, 'direct:gone': { calls: 5 },
      'site:https://omitted.test': { calls: 2 }, 'unresolved:https://user:pass@relay.test/path': { calls: 1 },
    } } }, byModel: {} }
    const options = priceOptions(inventory, stats as never)
    expect(options).toHaveLength(6)
    const at = (site: string) => options.find(o => o.site === site)
    expect(at('site:https://a.test')).toMatchObject({ key: 'flash', name: 'raw-deployment', configStatus: 'configured', calls: 3 })
    expect(at('direct:other')).toMatchObject({ configStatus: 'configured', calls: 1, searches: 0 })
    expect(at('direct:deepseek')).toMatchObject({ configStatus: 'unknown', calls: 4, searches: 4 })
    expect(at('direct:gone')).toMatchObject({ configStatus: 'unconfigured', calls: 5 })
    expect(at('site:https://omitted.test')?.configStatus).toBe('unknown')
    expect(at('unknown')).toMatchObject({ configStatus: 'unknown', confirmModelWide: true })
    expect(JSON.stringify(options)).not.toMatch(/pass|secret|\/path/)
  })

  it('keeps exact unpriced IDs and used origins; account-only usage cannot reenter from totals', () => {
    const stats = { byDayModelsSite: { day: { shared: { 'site:https://a.test': { calls: 2 }, 'site:https://b.test': { calls: 1 } }, private: { 'direct:deepseek-account': { calls: 1 } } } }, byModel: { private: { calls: 1 }, old: { calls: 1 } }, unpricedModels: ['private', '路由：new'] }
    const list = priceOptions({ models: [], unlistedSources: [], pending: false, partial: false, stale: false }, stats as never)
    expect(list).toHaveLength(4)
    expect(list.map(x => [x.key, x.origin])).toEqual(expect.arrayContaining([['old', ''], ['路由：new', ''], ['shared', 'https://a.test'], ['shared', 'https://b.test']]))
  })
})
