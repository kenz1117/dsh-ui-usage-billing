import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiBalanceSource, pickTokenDanceBalanceCny, queryBalances, resolveHeaders } from '../src/balance.ts'

const client = { version: '0.2.2-rc.5', locale: 'en', timezoneOffsetSeconds: 19_800 }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 凭据 seam 桩：KEY/TOKEN 可解析，EMPTY 为空串，其余未配置。credentialRef 是 branded 字符串。 */
function ctxWith(entries: Record<string, string>) {
  return {
    credentials: {
      resolve: async (ref: unknown) => {
        const value = entries[ref as string]
        return value === undefined ? undefined : { value }
      },
    },
  } as never
}

describe('official wallet provenance', () => {
  afterEach(() => vi.unstubAllGlobals())
  it.each([
    ['deepseek', 'https://api.deepseek.com'], ['moonshot', 'https://api.moonshot.cn'],
    ['stepfun', 'https://api.stepfun.com'], ['siliconflow', 'https://api.siliconflow.cn'],
    ['xai', 'https://api.x.ai'], ['zhipu', 'https://open.bigmodel.cn'],
    ['zai-coding-cn', 'https://open.bigmodel.cn'],
  ])('binds the supported origin for %s, including on errors', async (route, origin) => {
    // A configured wallet can identify its origin even when the key is rejected.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))
    const result = async (baseURL: string) => (await queryBalances(ctxWith({ TEST_KEY: 'test-key' }), { [route]: { baseURL, apiKeyEnv: 'TEST_KEY' } })).find(row => row.sourceRoute === route && row.walletKind === 'api-key')
    expect(await result(`${origin}/v1`)).toMatchObject({ sourceOrigin: origin, error: 'unauthorized', attributedRoutes: [route] })
    const relay = await result('https://relay.example')
    expect(relay?.sourceOrigin).toBeUndefined()
    expect(relay?.attributedRoutes).toEqual([])
  })
})

describe('resolveHeaders (issue #26)', () => {
  it('resolves a full-value placeholder unchanged from the historical behavior', async () => {
    const out = await resolveHeaders(ctxWith({ KEY: 'sk-abc' }), { Authorization: '{{KEY}}' })
    expect(out).toEqual({ Authorization: 'sk-abc' })
  })

  it('resolves prefixed placeholders like `Bearer {{KEY}}`', async () => {
    const out = await resolveHeaders(ctxWith({ TOKENDANCE_SPACE_API_KEY: 'sk-abc' }), {
      Authorization: 'Bearer {{TOKENDANCE_SPACE_API_KEY}}',
    })
    expect(out).toEqual({ Authorization: 'Bearer sk-abc' })
  })

  it('resolves query-style placeholders like `token={{KEY}}`', async () => {
    const out = await resolveHeaders(ctxWith({ KEY: 'sk-abc' }), { 'X-Api': 'token={{KEY}}' })
    expect(out).toEqual({ 'X-Api': 'token=sk-abc' })
  })

  it('resolves multiple distinct placeholders in one value', async () => {
    const out = await resolveHeaders(ctxWith({ A: '1', B: '2' }), { 'X-Mix': '{{A}}-{{B}}-{{A}}' })
    expect(out).toEqual({ 'X-Mix': '1-2-1' })
  })

  it('returns null when any referenced credential is missing or empty', async () => {
    expect(await resolveHeaders(ctxWith({ KEY: 'sk-abc' }), { Authorization: 'Bearer {{MISSING}}' })).toBeNull()
    expect(await resolveHeaders(ctxWith({ EMPTY: '' }), { Authorization: 'Bearer {{EMPTY}}' })).toBeNull()
  })

  it('passes through values without placeholders', async () => {
    const out = await resolveHeaders(ctxWith({}), { Accept: 'application/json' })
    expect(out).toEqual({ Accept: 'application/json' })
  })
})

describe('pickTokenDanceBalanceCny (issue #27)', () => {
  it('converts the server-side balance field from micro-yuan', () => {
    // issue #27 的真实样例：balance 81099656 微元 = ¥81.099656。
    expect(pickTokenDanceBalanceCny({ balance: { credits: 101000000, credits_used: 19900344, balance: 81099656 } }))
      .toBeCloseTo(81.099656, 6)
  })

  it('derives the remaining balance when the direct field is absent', () => {
    expect(pickTokenDanceBalanceCny({ balance: { credits: 101000000, credits_used: 19900344 } }))
      .toBeCloseTo(81.099656, 6)
  })

  it('returns undefined for missing or malformed payloads', () => {
    expect(pickTokenDanceBalanceCny(undefined)).toBeUndefined()
    expect(pickTokenDanceBalanceCny({})).toBeUndefined()
    expect(pickTokenDanceBalanceCny({ balance: {} })).toBeUndefined()
    expect(pickTokenDanceBalanceCny({ error: { code: 'unauthorized' } })).toBeUndefined()
  })
})

describe('queryBalances（新版宿主形态）', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('stamps DeepSeek Platform API success and failures with its direct route', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '7.50' }] }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', fetchSpy)
    const providers = { deepseek: { apiKeyEnv: 'KEY' } }
    const api = async (key: Record<string, string>) => (await queryBalances(ctxWith(key), providers)).find(row => row.provider === 'deepseek')
    expect(await api({ KEY: 'api-test-key' })).toMatchObject({ sourceRoute: 'deepseek', totalBalance: 7.5 })
    expect(await api({ KEY: 'api-test-key' })).toMatchObject({ sourceRoute: 'deepseek', error: 'unauthorized' })
    expect(await api({})).toMatchObject({ sourceRoute: 'deepseek', error: 'unconfigured' })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('aliases only the two domestic Zhipu routes with the same resolved credential', async () => {
    const providers = { zhipu: { apiKeyEnv: 'PAYG' }, 'zai-coding-cn': { apiKeyEnv: 'PLAN' } }
    const fetchSpy = vi.fn(async () => Response.json({ balance: { available: 8 } }))
    vi.stubGlobal('fetch', fetchSpy)
    const zhipu = async (keys: Record<string, string>) => (await queryBalances(ctxWith(keys), providers)).filter(row => row.provider === '智谱 AI')
    expect(await zhipu({ PAYG: 'same', PLAN: 'same' })).toEqual([
      expect.objectContaining({ sourceRoute: 'zhipu', sourceRouteAliases: ['zai-coding-cn'], totalBalance: 8 }),
    ])
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const separate = await zhipu({ PAYG: 'wallet-a', PLAN: 'wallet-b' })
    expect(separate.map(row => row.sourceRoute)).toEqual(['zhipu', 'zai-coding-cn'])
    expect(separate.every(row => row.sourceRouteAliases === undefined)).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    const partial = await zhipu({ PAYG: 'wallet-a' })
    expect(partial[1]).toMatchObject({ sourceRoute: 'zai-coding-cn', error: 'unconfigured' })
    expect(partial.every(row => row.sourceRouteAliases === undefined)).toBe(true)
  })
  it('coalesces verified aliases with explicit base URLs', async () => {
    const origin = 'https://open.bigmodel.cn'
    const providers = { zhipu: { apiKeyEnv: 'KEY_A', baseURL: `${origin}/api/paas/v4` }, 'zai-coding-cn': { apiKeyEnv: 'KEY_B', baseURL: `${origin}:443/v4` } }
    const fetchSpy = vi.fn(async () => new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', fetchSpy)
    const run = async (keys: Record<string, string>, extra = {}) => (await queryBalances(ctxWith(keys), { ...providers, ...extra })).filter(row => row.provider === '智谱 AI')
    const shared = await run({ KEY_A: 'same', KEY_B: 'same' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(shared).toEqual([expect.objectContaining({ walletKind: 'api-key', sourceRoute: 'zhipu', sourceRouteAliases: ['zai-coding-cn'], attributedRoutes: ['zhipu', 'zai-coding-cn'], sourceOrigin: origin, error: 'unauthorized' })])
    const distinct = await run({ KEY_A: 'same', KEY_B: 'different' })
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    expect(distinct.map(row => row.attributedRoutes)).toEqual([['zhipu'], ['zai-coding-cn']])
    expect(distinct.every(row => row.sourceOrigin === undefined && row.sourceRouteAliases === undefined)).toBe(true)
    const unverified = await run({ KEY_A: 'same', KEY_B: 'same' }, { custom: { baseURL: origin } })
    expect(unverified).toHaveLength(1)
    expect(unverified[0]?.sourceOrigin).toBeUndefined()
    const foreign = await run({ KEY_A: 'same', KEY_B: 'same' }, { 'zai-coding-cn': { apiKeyEnv: 'KEY_B', baseURL: 'https://relay.example' } })
    expect(foreign).toHaveLength(2)
    expect(foreign[1]?.attributedRoutes).toEqual([])
    expect(foreign.every(row => row.sourceRouteAliases === undefined)).toBe(true)
  })
  it('queries the wallet via the route conventional ref when apiKeyEnv is absent', async () => {
    // 新版宿主把路由 key 存成凭据 refs（<ROUTE>_API_KEY）：zai-coding-cn 路由没配
    // apiKeyEnv，余额面板应按约定 ref 找回 key 并读出智谱钱包。
    const ctx = {
      credentials: {
        resolve: async (ref: unknown) => {
          return ref === 'ZAI_CODING_CN_API_KEY' ? { value: 'zai-cn-key' } : undefined
        },
      },
    } as never
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ balance: { available: 42.5 } }),
    }))
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { 'zai-coding-cn': {} })
    const zhipu = rows.find(row => row.displayName === '智谱 AI')
    expect(zhipu).toMatchObject({ displayName: '智谱 AI', sourceRoute: 'zai-coding-cn', totalBalance: 42.5, currency: 'CNY' })
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://open.bigmodel.cn/api/paas/v4/balance',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer zai-cn-key' }) }),
    )
  })

  it('answers unconfigured without network when no ref resolves', async () => {
    const ctx = { credentials: { resolve: async () => undefined } } as never
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { 'zai-coding-cn': {} })
    const zhipu = rows.find(row => row.displayName === '智谱 AI')
    expect(zhipu).toMatchObject({ displayName: '智谱 AI', error: 'unconfigured' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps the unconfigured state when neither wallet nor API key is available', async () => {
    const ctx = {
      get: () => undefined,
      credentials: { resolve: async () => undefined },
    } as never
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { deepseek: {} })
    const row = rows.find(row => row.provider === 'deepseek')
    expect(row).toMatchObject({ error: 'unconfigured' })
    expect(rows.every(row => row.sourceRoute && row.walletKind)).toBe(true)
    expect(rows.find(row => row.walletKind === 'account')).toMatchObject({ accountState: 'no-service' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('queries the signed-in wallet without an API key using the requesting UI metadata', async () => {
    const getBalance = vi.fn(async () => ({
      status: 'ready', value: [{ currency: 'CNY', balance: '18' }], bonusWallets: [],
    }))
    const ctx = {
      get: (name: string) => name === 'deepseekAccount' ? { getBalance } : undefined,
      credentials: { resolve: async () => undefined },
    } as never
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { deepseek: {} }, client)
    expect(rows.find(row => row.walletKind === 'account')).toMatchObject({ sourceRoute: 'deepseek', totalBalance: 18, currency: 'CNY' })
    expect(getBalance).toHaveBeenCalledExactlyOnceWith(client)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('returns a separate logged-in DeepSeek account wallet and combines matching bonuses', async () => {
    const ctx = {
      get: (name: string) => name === 'deepseekAccount' ? {
        getBalance: vi.fn(async () => ({
          status: 'ready',
          value: [
            { currency: 'USD', balance: 99 },
            { currency: 'CNY', balance: '12.5' },
            { currency: 'CNY', balance: 2.5 },
          ],
          bonusWallets: [{ currency: 'CNY', balance: 3 }],
        })),
      } : undefined,
      credentials: { resolve: async (ref: unknown) => ref === 'DEEPSEEK_API_KEY' ? { value: 'api-key' } : undefined },
    } as never
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: 90 }] }) }))
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }, client)
    expect(rows.find(row => row.walletKind === 'account')).toMatchObject({
      provider: 'deepseek',
      // 登录钱包供的是宿主内置的登录通道（`deepseek-account`），不是 API key 路由。
      sourceRoute: 'deepseek', attributedRoutes: ['deepseek-account'], otherBalances: [{ currency: 'USD', totalBalance: 99 }],
      currency: 'CNY',
      totalBalance: 18,
      toppedUpBalance: 15,
      grantedBalance: 3,
      isAvailable: true,
    })
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(rows.find(row => row.sourceRoute === 'deepseek' && row.walletKind === 'api-key')).toMatchObject({ totalBalance: 90 })
  })

  it.each([
    [[], [{ currency: 'CNY', balance: '1.5' }], { currency: 'CNY', grantedBalance: 1.5, totalBalance: 1.5 }],
    [[{ currency: 'USD', balance: '8' }], [{ currency: 'CNY', balance: '1.5' }], { currency: 'CNY', grantedBalance: 1.5, totalBalance: 1.5 }],
    [[{ currency: 'USD', balance: '8' }], [], { currency: 'USD', toppedUpBalance: 8, totalBalance: 8 }],
  ])('selects currency from cash %j and bonus %j', async (value, bonusWallets, expected) => {
    const ctx = {
      get: () => ({ getBalance: async () => ({ status: 'ready', value, bonusWallets }) }),
      credentials: { resolve: async () => undefined },
    } as never
    const rows = await queryBalances(ctx, {}, client)
    expect(rows.find(row => row.walletKind === 'account')).toMatchObject({ sourceRoute: 'deepseek', ...expected })
  })

  it.each([
    ['signed out', () => ({ getBalance: async () => null }), undefined],
    ['failed result', () => ({ getBalance: async () => ({ status: 'failed' }) }), 'host returned failed'],
    ['malformed result', () => ({ getBalance: async () => ({ status: 'ready', value: [{ currency: 'CNY', balance: 'invalid' }] }) }), 'unusable balance response'],
    ['get throws', () => { throw new Error('private detail') }, 'host service lookup threw'],
    ['getBalance rejects', () => ({ getBalance: async () => { throw new Error('private detail') } }), 'balance query threw'],
  ] as const)('keeps exact API provenance when the account path is %s', async (_name, get, warning) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = {
      get,
      credentials: { resolve: async (ref: unknown) => ref === 'DEEPSEEK_API_KEY' ? { value: 'api-key' } : undefined },
    } as never
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: 7 }] }),
    }))
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctx, { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }, client)
    expect(rows.find(row => row.provider === 'deepseek')).toMatchObject({ sourceRoute: 'deepseek', totalBalance: 7, currency: 'CNY' })
    expect(fetchSpy).toHaveBeenCalledOnce()
    await queryBalances(ctx, {}, client) // repeat failures log once per cause
    if (warning === undefined) expect(warn).not.toHaveBeenCalled()
    else expect(warn).toHaveBeenCalledExactlyOnceWith(`[usage-billing] DeepSeek sign-in wallet: ${warning}`)
  })

  it.each([
    [{ status: 'failed' }, { sourceRoute: 'deepseek', walletKind: 'account', error: 'unreachable' }],
    [null, { error: 'unconfigured', accountState: 'signed-out' }],
  ])('distinguishes %j from a query failure without a resolvable API key', async (details, expected) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const ctx = {
      get: () => ({ getBalance: async () => details }),
      credentials: { resolve: async () => undefined },
    } as never
    const rows = await queryBalances(ctx, { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }, client)
    expect(rows.find(row => row.walletKind === 'account')).toMatchObject(expected)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps API failures attributed to the Platform API route', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 401 })))
    const rows = await queryBalances(ctxWith({ DEEPSEEK_API_KEY: 'api-key' }), {}, client)
    expect(rows.find(row => row.provider === 'deepseek')).toMatchObject({ sourceRoute: 'deepseek', error: 'unauthorized' })
  })
})

describe('宿主内置 DeepSeek 通道的归属（issue #141）', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('同一把 key 时平台钱包认下宿主内置通道（deepseek-official）', async () => {
    // 宿主内置平台通道（llm-deepseek-api-key）不在 llm-pi-ai 路由表里，路由 id 是
    // `deepseek-official`；它的 key 与插件查到的那把同源 → 同一个钱包认两条路由。
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '12.5' }] })))
    const rows = await queryBalances(ctxWith({ DEEPSEEK_API_KEY: 'api-key' }), {}, client)
    const rows_ = rows.filter(row => row.provider === 'deepseek' && row.walletKind === 'api-key')
    expect(rows_).toHaveLength(1)
    expect(rows_[0]).toMatchObject({
      sourceRoute: 'deepseek',
      sourceRouteAliases: ['deepseek-official'],
      attributedRoutes: ['deepseek', 'deepseek-official'],
      totalBalance: 12.5,
    })
  })

  it('retains the private identity when assigning a verified wallet origin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '100' }] })))
    const rows = await queryBalances(ctxWith({ DEEPSEEK_API_KEY: 'sample' }), { deepseek: { baseURL: 'https://api.deepseek.com/v1' } }, client)
    const row = rows.find(item => item.sourceOrigin === 'https://api.deepseek.com')!
    expect(row.attributedRoutes).toContain('deepseek-official')
    const source = apiBalanceSource(row)
    expect(source).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain(source)
  })

  it('两把 key 不同时是两只钱包，各认各的路由', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '1' }] })))
    const rows = await queryBalances(ctxWith({ MY_KEY: 'wallet-a', DEEPSEEK_API_KEY: 'wallet-b' }), { deepseek: { apiKeyEnv: 'MY_KEY' } }, client)
    const rows_ = rows.filter(row => row.provider === 'deepseek' && row.walletKind === 'api-key')
    expect(rows_.map(row => row.attributedRoutes)).toEqual([['deepseek'], ['deepseek-official']])
    expect(rows_.every(row => row.sourceRouteAliases === undefined)).toBe(true)
  })

  it('没有凭据时不为主机内置通道摆「未配置」占位行', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const rows = await queryBalances(ctxWith({}), {}, client)
    expect(rows.some(row => row.sourceRoute === 'deepseek-official')).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('插件配置的 balanceApiKeyEnv 作为宿主内置通道的后备凭据', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '3' }] })))
    const rows = await queryBalances(ctxWith({ CUSTOM_KEY: 'custom-key' }), {}, client, { extraKeyRefs: { 'deepseek-official': ['CUSTOM_KEY'] } })
    const row = rows.find(row => row.sourceRoute === 'deepseek-official')
    expect(row).toMatchObject({ walletKind: 'api-key', attributedRoutes: ['deepseek-official'], totalBalance: 3 })
  })

  it('登录钱包认宿主登录通道（deepseek-account），不认 API key 路由', async () => {
    const ctx = {
      get: () => ({ getBalance: async () => ({ status: 'ready', value: [{ currency: 'CNY', balance: '8' }] }) }),
      credentials: { resolve: async () => undefined },
    } as never
    const rows = await queryBalances(ctx, {}, client)
    const account = rows.find(row => row.walletKind === 'account')
    expect(account).toMatchObject({ sourceRoute: 'deepseek', attributedRoutes: ['deepseek-account'], totalBalance: 8 })
    expect(account?.attributedRoutes).not.toContain('deepseek')
  })
})
