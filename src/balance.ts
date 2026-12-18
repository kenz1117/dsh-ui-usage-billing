/**
 * Account-balance queries for the billing dashboard.
 *
 * Only providers with a public balance endpoint can report one. Today that is
 * DeepSeek, Moonshot/Kimi, StepFun, SiliconFlow, and xAI (Grok) — all Bearer
 * 鉴权 with a documented JSON shape; the other mainstream providers expose no
 * standard balance API (or require a non-Bearer auth flow), so their rows in
 * the model table show an unavailable state. The lookup map below is the
 * extension point for future providers.
 *
 * API keys are read from the `llm-pi-ai` settings namespace (`providers.<id>.apiKeyEnv`),
 * the same source the subscription adapter uses, so a deployment configures a
 * provider's key once and every surface reuses it.
 */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { balanceCoversSite, siteBucketKey, DEEPSEEK_LOGIN_ROUTE, DEEPSEEK_PLATFORM_ROUTE, type BalanceClientMetadata, type CustomBalanceConfig, type CustomBalanceExtract, type ProviderBalance } from './pricing-shared.ts'
import { firstResolvedRef, routeKeyRefCandidates } from './route-keys.ts'
import { createCooldownGate, withRetry } from './resilience.ts'
import { callTokenHub, firstEnabledTeamId, parseTencentCredential, pickRemainingQuota, toNumber } from './tc3.ts'

/** Abort a balance fetch when the upstream hangs beyond this budget. */
const FETCH_TIMEOUT_MS = 8000

/**
 * 每平台熔断门：单个 provider 连续可重试失败（网络波动 / 5xx / 429）达阈值后
 * 短路一段真实时间，避免 30 秒轮询在已不可用的上游上反复打满超时。
 * 鉴权失败（unauthorized）是配置问题而非暂时故障，不计入熔断。
 */
const balanceGate = createCooldownGate({ failures: 3, cooldownMs: 60_000 })

/** 自定义 Provider 余额的熔断门：按端点 URL 独立熔断（各配置端点互不干扰）。 */
const customGate = createCooldownGate({ failures: 3, cooldownMs: 60_000 })

/** DeepSeek 官方余额接口（官方文档 api-docs.deepseek.com/api/get-user-balance）。 */
const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'

/**
 * 宿主内置平台通道（路由 id `deepseek-official`）的默认凭据 ref——宿主包
 * `llm-deepseek-api-key` 的 `apiKeyEnv` 默认值（`0.1.2-alpha.1` ~ `0.2.3-alpha.3`）。
 * 内置通道不在 llm-pi-ai 路由表里，只能按这个约定 ref 找回它的 key。
 */
export const DEEPSEEK_PLATFORM_KEY_REF = 'DEEPSEEK_API_KEY'

/** Moonshot/Kimi 官方余额接口（platform.kimi.com/docs/api/balance）。 */
const MOONSHOT_BALANCE_URL = 'https://api.moonshot.cn/v1/users/me/balance'

/** 阶跃星辰 StepFun 官方账户信息接口（platform.stepfun.com/docs/api-reference/accounts/get）。 */
const STEPFUN_BALANCE_URL = 'https://api.stepfun.com/v1/accounts'

/** 硅基流动 SiliconFlow 官方用户信息接口（docs.siliconflow.cn/cn/api-reference/user/query-user-info）。 */
const SILICONFLOW_BALANCE_URL = 'https://api.siliconflow.cn/v1/user/info'

/** xAI 官方账单接口（docs.x.ai/developers/api/credits）；total.val 为美分。 */
const XAI_CREDITS_URL = 'https://api.x.ai/v1/billing/credits'

/** 智谱 GLM（大模型国内域）官方余额接口（open.bigmodel.cn/api/paas/v4/balance）。 */
const ZHIPU_BALANCE_URL = 'https://open.bigmodel.cn/api/paas/v4/balance'

/**
 * Fetch a Bearer-protected balance endpoint and normalize the HTTP outcome into
 * a shared {@link ProviderBalance} row. Each provider supplies its own
 * response parser for the success body.
 * @param url - the balance endpoint.
 * @param key - resolved credential for this query.
 * @param provider - the provider id (matches the model-table vendor display name).
 * @param displayName - human-readable provider name.
 * @param parse - maps a success JSON body to the balance row fields.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
async function queryBearerBalance(
  url: string,
  key: string,
  provider: string,
  displayName: string,
  parse: (data: unknown) => ProviderBalance,
): Promise<ProviderBalance> {
  // 熔断：该 platform 正处于冷却（连续失败）时，直接短路为 unconfigured 之外的
  // 稳定不可用态，不再打上游。success/fail 在下方按请求结果上报。
  if (!balanceGate.check(provider)) {
    return { provider, displayName, error: 'unreachable' }
  }
  // 单次请求：每次 attempt 用独立 AbortController，避免上一次超时 abort 污染重试。
  const doRequest = async (): Promise<ProviderBalance> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(url, {
        headers: { accept: 'application/json', authorization: `Bearer ${key}` },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) {
        return { provider, displayName, error: 'unauthorized' }
      }
      if (!response.ok) {
        const error = new Error(`HTTP ${String(response.status)}`)
        ;(error as { httpStatus?: number }).httpStatus = response.status
        throw error
      }
      const row = parse(await response.json())
      // P0-1 结构偏移探测：接口返回 2xx 却一个余额字段都没解析出来，视为上游改版/
      // 漂移。与"网络不可达"分离，标记 invalid 并告警，便于定位是上游变更。
      if (
        row.totalBalance === undefined &&
        row.grantedBalance === undefined &&
        row.toppedUpBalance === undefined &&
        row.isAvailable === undefined
      ) {
        console.warn(`[usage-billing] balance response drifted for ${displayName}: no balance field parsed from ${url}`)
        return { ...row, error: 'invalid' }
      }
      return row
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    const row = await withRetry(doRequest, { retries: 1, baseDelayMs: 250, maxDelayMs: 2000 })
    balanceGate.success(provider)
    return row
  } catch {
    balanceGate.fail(provider)
    return { provider, displayName, error: 'unreachable' }
  }
}

/** Narrow runtime seam for the optional DSH login-account wallet service. */
interface DeepSeekAccountBalanceService {
  getBalance(options: BalanceClientMetadata): Promise<unknown>
}

function parseDeepSeekBalance(data: unknown): ProviderBalance {
  const doc = data as { is_available?: unknown; balance_infos?: unknown }
  const infos = Array.isArray(doc.balance_infos) ? doc.balance_infos : []
  const info = infos[0] as {
    currency?: unknown
    total_balance?: unknown
    granted_balance?: unknown
    topped_up_balance?: unknown
  } | undefined
  const currency = typeof info?.currency === 'string' ? info.currency : undefined
  const totalBalance = toNumber(info?.total_balance)
  const grantedBalance = toNumber(info?.granted_balance)
  const toppedUpBalance = toNumber(info?.topped_up_balance)
  const isAvailable = typeof doc.is_available === 'boolean' ? doc.is_available : undefined
  return {
    provider: 'deepseek',
    displayName: 'DeepSeek',
    // exactOptionalPropertyTypes: 只携带有值的可选字段。
    ...(currency !== undefined ? { currency } : {}),
    ...(totalBalance !== undefined ? { totalBalance } : {}),
    ...(grantedBalance !== undefined ? { grantedBalance } : {}),
    ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
    ...(isAvailable !== undefined ? { isAvailable } : {}),
  }
}

/**
 * 登录钱包（宿主 DeepSeek 账号通道）：归属宿主内置的登录通道路由 id
 * `deepseek-account`（宿主包 `llm-deepseek-account` 注册）——它供的是登录通道，
 * 不是 API key 路由，两只钱包不能共认一条路由（issue #141）。
 */
const ACCOUNT_WALLET = { provider: 'deepseek', displayName: 'DeepSeek', sourceRoute: 'deepseek', attributedRoutes: [DEEPSEEK_LOGIN_ROUTE], walletKind: 'account' } as const
const warnedAccountFailures = new Set<string>()
// Private reconciliation identity, never serialized to the browser.
const apiSources = new WeakMap<ProviderBalance, string>()
export function apiBalanceSource(row: ProviderBalance): string | undefined { return apiSources.get(row) }

function accountBalanceRow(details: unknown): ProviderBalance | undefined {
  const doc = details as { status?: unknown; value?: unknown; bonusWallets?: unknown } | null
  if (doc?.status !== 'ready') return undefined
  const sumsByCurrency = (items: unknown): Map<string, number> => {
    const sums = new Map<string, number>()
    if (!Array.isArray(items)) return sums
    for (const item of items as readonly ({ currency?: unknown; balance?: unknown } | null)[]) {
      const currency = item?.currency
      const value = toNumber(item?.balance)
      if ((currency === 'CNY' || currency === 'USD') && value !== undefined) {
        sums.set(currency, (sums.get(currency) ?? 0) + value)
      }
    }
    return sums
  }
  const toppedUp = sumsByCurrency(doc.value)
  const granted = sumsByCurrency(doc.bonusWallets)
  const has = (currency: string): boolean => toppedUp.has(currency) || granted.has(currency)
  const currency = has('CNY') ? 'CNY' : has('USD') ? 'USD' : undefined
  if (currency === undefined) return undefined
  const toppedUpBalance = toppedUp.get(currency)
  const grantedBalance = granted.get(currency)
  return {
    ...ACCOUNT_WALLET,
    ...(has('CNY') && has('USD') ? { otherBalances: [{ currency: 'USD', totalBalance: (toppedUp.get('USD') ?? 0) + (granted.get('USD') ?? 0) }] } : {}),
    currency,
    totalBalance: (toppedUpBalance ?? 0) + (grantedBalance ?? 0),
    ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
    ...(grantedBalance !== undefined ? { grantedBalance } : {}),
    isAvailable: true,
  }
}

function accountWalletFailure(reason: string, error: 'invalid' | 'unreachable' = 'unreachable'): ProviderBalance {
  // Avoid logging upstream error objects, which may carry account request details.
  if (!warnedAccountFailures.has(reason)) {
    warnedAccountFailures.add(reason)
    console.warn(`[usage-billing] DeepSeek sign-in wallet: ${reason}`)
  }
  return { ...ACCOUNT_WALLET, error }
}

async function queryDeepSeekAccount(ctx: Context, client?: BalanceClientMetadata): Promise<ProviderBalance> {
  const unavailable = (accountState: NonNullable<ProviderBalance['accountState']>): ProviderBalance =>
    ({ ...ACCOUNT_WALLET, attributedRoutes: [], error: 'unconfigured', accountState })
  let account: DeepSeekAccountBalanceService | undefined
  try {
    account = ctx.get?.('deepseekAccount') as DeepSeekAccountBalanceService | undefined
  } catch {
    return accountWalletFailure('host service lookup threw')
  }
  if (typeof account?.getBalance !== 'function') return unavailable('no-service')
  if (client === undefined) return unavailable('no-metadata')
  try {
    const details = await account.getBalance(client)
    if (details === null) return unavailable('signed-out') // Signed out, or the grant changed during the request.
    if ((details as { status?: unknown } | undefined)?.status === 'failed') {
      return accountWalletFailure('host returned failed')
    }
    return accountBalanceRow(details) ?? accountWalletFailure('unusable balance response', 'invalid')
  } catch {
    return accountWalletFailure('balance query threw')
  }
}

/**
 * Query the DeepSeek Platform wallet independently of the sign-in service.
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function queryDeepSeek(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, 'deepseek', 'DeepSeek', parseDeepSeekBalance)
}

/**
 * Query the Moonshot/Kimi account balance.
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function queryMoonshot(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, '月之暗面', '月之暗面', (data) => {
    const doc = data as { data?: { available_balance?: unknown; voucher_balance?: unknown; cash_balance?: unknown } }
    const totalBalance = toNumber(doc.data?.available_balance)
    const grantedBalance = toNumber(doc.data?.voucher_balance)
    const toppedUpBalance = toNumber(doc.data?.cash_balance)
    return {
      provider: '月之暗面',
      displayName: '月之暗面',
      currency: 'CNY',
      ...(totalBalance !== undefined ? { totalBalance } : {}),
      ...(grantedBalance !== undefined ? { grantedBalance } : {}),
      ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
    }
  })
}

/**
 * Query the StepFun (阶跃星辰) account balance.
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function queryStepFun(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, '阶跃星辰', '阶跃星辰', (data) => {
    const doc = data as { balance?: unknown; total_cash_balance?: unknown; total_voucher_balance?: unknown }
    const totalBalance = toNumber(doc.balance)
    const toppedUpBalance = toNumber(doc.total_cash_balance)
    const grantedBalance = toNumber(doc.total_voucher_balance)
    return {
      provider: '阶跃星辰',
      displayName: '阶跃星辰',
      currency: 'CNY',
      ...(totalBalance !== undefined ? { totalBalance } : {}),
      ...(toppedUpBalance !== undefined ? { toppedUpBalance } : {}),
      ...(grantedBalance !== undefined ? { grantedBalance } : {}),
    }
  })
}

/**
 * Query the SiliconFlow (硅基流动) account balance.
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function querySiliconFlow(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, '硅基流动', '硅基流动', (data) => {
    const doc = data as { data?: { balance?: unknown; balance_cny?: unknown }; balance?: unknown; balance_cny?: unknown }
    const inner = doc.data ?? doc
    const totalBalance = toNumber((inner as { balance?: unknown }).balance ?? (inner as { balance_cny?: unknown }).balance_cny)
    return {
      provider: '硅基流动',
      displayName: '硅基流动',
      currency: 'CNY',
      ...(totalBalance !== undefined ? { totalBalance } : {}),
    }
  })
}

/**
 * Query the xAI (Grok) credit balance.
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function queryXai(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, 'xAI', 'xAI', (data) => {
    const doc = data as { total?: { val?: unknown } }
    // `total.val` 是美分：预付余额以负数返回，转正后除以 100 得美元。
    const cents = toNumber(doc.total?.val)
    const totalBalance = cents === undefined ? undefined : Math.abs(cents) / 100
    return {
      provider: 'xAI',
      displayName: 'xAI',
      currency: 'USD',
      ...(totalBalance !== undefined ? { totalBalance } : {}),
    }
  })
}

// ── TokenDance Space（钱包余额，微元计价）──────────────────────────────

/** TokenDance 钱包端点（issue #27：GET + Bearer，与模型调用同一把 key）。 */
const TOKENDANCE_BALANCE_URL = 'https://tokendance.space/portal/api/v1/user/balance'

/** 微元 → 元：TokenDance 全部金额字段以 1 元 = 1,000,000 微元计。 */
const TOKENDANCE_MICRO_PER_YUAN = 1_000_000

/**
 * 从 TokenDance 余额响应提取剩余余额并换算为元。导出供测试：纯函数。
 * 优先用服务端现成的 `balance.balance`（= credits - credits_used）；缺失时
 * 按两个明细字段相减推导，字段全部缺失返回 undefined。
 * @param data - 余额端点的 JSON 响应（`{ balance: { credits, credits_used, balance } }`，微元）。
 * @returns 剩余余额（元）；提取不到返回 undefined。
 */
export function pickTokenDanceBalanceCny(data: unknown): number | undefined {
  const doc = data as { balance?: { credits?: unknown; credits_used?: unknown; balance?: unknown } } | null
  const direct = toNumber(doc?.balance?.balance)
  if (direct !== undefined) return direct / TOKENDANCE_MICRO_PER_YUAN
  const credits = toNumber(doc?.balance?.credits)
  const used = toNumber(doc?.balance?.credits_used)
  if (credits !== undefined && used !== undefined) return (credits - used) / TOKENDANCE_MICRO_PER_YUAN
  return undefined
}

/**
 * 查询 TokenDance Space 钱包余额（issue #26/#27）。`queryBearerBalance` 已覆盖
 * 认证失败（401 → unauthorized）与熔断/超时/重试，这里只负责微元 → 元换算。
 * @param key - resolved credential for this query.
 */
function queryTokenDance(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, 'TokenDance', 'TokenDance', (data) => {
    const cny = pickTokenDanceBalanceCny(data)
    return {
      provider: 'TokenDance',
      displayName: 'TokenDance',
      currency: 'CNY',
      ...(cny !== undefined ? { totalBalance: cny } : {}),
    }
  })
}

/**
 * Query the Zhipu GLM / Z.ai (国内 bigmodel-cn 域) account balance.
 * 与订阅（zai-coding-cn 的 Coding Plan）互补：一个平台可同时有钱包余额与订阅
 * 套餐，两者各读各的（TokenLedger 同款双读姿态）。Z.ai global 域币种为 USD，
 * 本函数固定走国内 CNY 域（open.bigmodel.cn），币种不猜，仅覆盖国内域。
 * @param key - resolved credential for this query.
 * @returns the balance row, or an error row when the key/endpoint misbehaves.
 */
function queryZhipu(url: string, key: string): Promise<ProviderBalance> {
  return queryBearerBalance(url, key, '智谱 AI', '智谱 AI', (data) => {
    const doc = data as { balance?: { total?: unknown; available?: unknown } }
    const totalBalance = toNumber(doc.balance?.available) ?? toNumber(doc.balance?.total)
    return {
      provider: '智谱 AI',
      displayName: '智谱 AI',
      currency: 'CNY',
      ...(totalBalance !== undefined ? { totalBalance } : {}),
    }
  })
}

/**
 * 余额查询的额外口径（插件配置进不来时的唯一入口）。
 */
export interface BalanceQueryOptions {
  /**
   * 额外的凭据候选（按路由 id）：插件配置里的 `balanceApiKeyEnv` 之类。排在路由
   * 约定名之前——宿主内置通道的 key 由宿主自己存（默认 ref 固定），插件配置的
   * ref 只是后备。
   */
  extraKeyRefs?: Readonly<Record<string, readonly string[]>>
}

/**
 * One balance querier plus the llm-pi-ai provider route id it reads its key
 * from. The `provider` field is the model-table vendor display name, so
 * `balanceFor` matches by normalization; `route` is the llm-pi-ai providers
 * dict key carrying the `apiKeyEnv`.
 */
interface BalanceQuerier {
  /** llm-pi-ai providers dict key whose `apiKeyEnv` resolves this provider's key. */
  route: string
  /** 厂商显示名（模型表 vendor 名），未配置时报未配置时同时用作 provider id。 */
  displayName: string
  /** Only bearer wallet endpoints share their documented origin with the route. */
  endpoint?: string
  /**
   * 显式凭据候选（排在路由约定名之前）。宿主内置通道不在 llm-pi-ai 路由表里，
   * 只能按宿主自己的默认凭据 ref 找回它的 key。
   */
  keyRefs?: readonly string[]
  /**
   * 只在解析到 key 时才算「已配置」：路由不在 llm-pi-ai 路由表里的宿主内置通道
   * 没有 key 就是用不了，不该在面板上占一行「未配置」。
   */
  keyOnly?: boolean
  query: (key: string) => Promise<ProviderBalance>
}

function bearer(route: string, displayName: string, endpoint: string, query: (url: string, key: string) => Promise<ProviderBalance>): BalanceQuerier {
  return { route, displayName, endpoint, query: key => query(endpoint, key) }
}

const QUERIERS: readonly BalanceQuerier[] = [
  bearer('deepseek', 'deepseek', DEEPSEEK_BALANCE_URL, queryDeepSeek),
  // 宿主内置的平台 API 通道（路由 id `deepseek-official`）：它不在 llm-pi-ai 路由表里，
  // 但花的正是用户的 DeepSeek 平台余额。与上面那条路由命中同一把 key 时合成一行
  // （同一个钱包认两条路由）；两把 key 不同则是两个钱包，各认各的路由（issue #141）。
  {
    route: DEEPSEEK_PLATFORM_ROUTE,
    displayName: 'deepseek',
    endpoint: DEEPSEEK_BALANCE_URL,
    keyRefs: [DEEPSEEK_PLATFORM_KEY_REF],
    keyOnly: true,
    query: key => queryDeepSeek(DEEPSEEK_BALANCE_URL, key),
  },
  bearer('moonshot', '月之暗面', MOONSHOT_BALANCE_URL, queryMoonshot),
  bearer('stepfun', '阶跃星辰', STEPFUN_BALANCE_URL, queryStepFun),
  bearer('siliconflow', '硅基流动', SILICONFLOW_BALANCE_URL, querySiliconFlow),
  bearer('xai', 'xAI', XAI_CREDITS_URL, queryXai),
  // 智谱 GLM / Z.ai 国内域余额：两条路由使用同一个查询端点，凭据相同时才共享钱包。
  bearer('zhipu', '智谱 AI', ZHIPU_BALANCE_URL, queryZhipu),
  bearer('zai-coding-cn', '智谱 AI', ZHIPU_BALANCE_URL, queryZhipu),
  // TokenDance Space 钱包余额（issue #27）：与模型调用同一把 key，端点返回微元，
  // 插件统一换算为元展示。route 名取常见候选，命中任一即查。
  bearer('tokendance', 'TokenDance', TOKENDANCE_BALANCE_URL, queryTokenDance),
  bearer('tokendance-space', 'TokenDance', TOKENDANCE_BALANCE_URL, queryTokenDance),
  // 腾讯云 TokenHub Token Plan 余量：管控面 API 需要 TC3 签名（云 API SecretId/SecretKey），
  // 推理 route 名由用户自定义，注册常见命名候选，只在已配置的候选上查询。
  { route: 'tencent-tokenhub', displayName: '腾讯云 TokenHub', query: queryTencentTokenPlan },
  { route: 'tokenhub', displayName: '腾讯云 TokenHub', query: queryTencentTokenPlan },
  { route: 'tencent', displayName: '腾讯云 TokenHub', query: queryTencentTokenPlan },
  { route: 'tencentcloud', displayName: '腾讯云 TokenHub', query: queryTencentTokenPlan },
]

/**
 * Query every configured provider's account balance. A provider is queried only
 * when its llm-pi-ai route has a key: an explicit `apiKeyEnv`, or — on hosts
 * whose settings UI stores route keys as credentials refs — the route's
 * conventional ref (route-keys.ts). Absent routes answer `unconfigured` so the
 * dashboard shows a stable state instead of dropping the row.
 * @param ctx - host context carrying the credentials seam.
 * @param providers - the llm-pi-ai providers dict (`<route> → { apiKeyEnv? }`).
 * @param client - UI metadata for the host login wallet service.
 * @param options - extra credential candidates per route (plugin config).
 * @returns the balance rows (one per provider).
 */
export async function queryBalances(
  ctx: Context,
  providers: Readonly<Record<string, { apiKeyEnv?: string; baseURL?: string }>>,
  client?: BalanceClientMetadata,
  options?: BalanceQueryOptions,
): Promise<readonly ProviderBalance[]> {
  // 宽容解析口：单条 ref 解析失败不影响其他 route。
  const resolveRef = async (name: string): Promise<string | undefined> => {
    try {
      const hit = await ctx.credentials.resolve(credentialRef(name))
      return hit?.value !== undefined && hit.value !== '' ? hit.value : undefined
    } catch {
      return undefined
    }
  }
  // 每条 route 先解析 key 候选：显式 apiKeyEnv 在首（经典形态），路由约定 ref 补后
  // （新版宿主把路由 key 存进凭据 refs，providers 配置里不再有 apiKeyEnv）。
  const originOwners = new Map<string, string[]>()
  const origins = new Map<string, string>()
  for (const [route, { baseURL }] of Object.entries(providers)) {
    if (baseURL === undefined) continue
    // Invalid URLs cannot identify an official endpoint.
    const origin = URL.parse(baseURL)?.origin ?? ''
    origins.set(route, origin)
    const owners = originOwners.get(origin) ?? []
    owners.push(route)
    originOwners.set(origin, owners)
  }
  // Use the very same resolved key to group and query. A rotated ref must not
  // identify one wallet during grouping and another during the actual fetch.
  const resolved = await Promise.all(QUERIERS.map(async spec => {
    const { route, endpoint } = spec
    const env = providers[route]?.apiKeyEnv
    const hit = await firstResolvedRef([
      ...(env ? [env] : []),
      ...(spec.keyRefs ?? []),
      ...(options?.extraKeyRefs?.[route] ?? []),
      ...routeKeyRefCandidates(route),
    ], resolveRef)
    const expectedOrigin = endpoint && new URL(endpoint).origin
    const configuredOrigin = origins.get(route)
    const verified = configuredOrigin === undefined || (expectedOrigin !== undefined && configuredOrigin === expectedOrigin)
    return { ...spec, key: hit?.value, expectedOrigin, verified }
  }))
  type Candidate = (typeof resolved)[number]
  type Target = Candidate & { aliases: string[] }
  // 宿主内置通道（keyOnly）没有 key 就是用不了，不占「未配置」那一行。
  const present = (item: Candidate) => item.key !== undefined || (!item.keyOnly && Object.hasOwn(providers, item.route))
  const presentVendors = new Set(resolved.filter(present).map(item => item.displayName))
  const targets: Target[] = []
  for (const item of resolved) {
    // One unconfigured placeholder per vendor when none of its routes exists.
    if (!present(item) && (presentVendors.has(item.displayName)
      || targets.some(other => other.displayName === item.displayName))) continue
    const shared = item.key !== undefined && item.verified && targets.find(other =>
      other.verified && other.key === item.key && (item.endpoint !== undefined
        ? other.endpoint === item.endpoint : other.query === item.query))
    if (shared) shared.aliases.push(item.route)
    else targets.push({ ...item, aliases: [] })
  }
  const apiRows = await Promise.all(targets.map(async ({ route, displayName, query, key, aliases, expectedOrigin, verified }) => {
    const row: ProviderBalance = key === undefined
      ? { provider: displayName, displayName, error: 'unconfigured' }
      : await query(key)
    // An adapter can identify its own source. This field always names a route, including on errors.
    const sourceRoute = row.sourceRoute ?? route
    const attributed: ProviderBalance = {
      ...row, sourceRoute, walletKind: row.walletKind ?? 'api-key',
      // A DeepSeek API row without a key claims no route: the sign-in wallet owns
      // that route, and two wallets must never cover the same usage.
      attributedRoutes: row.attributedRoutes ?? (route === 'deepseek' && key === undefined
        ? []
        : (verified ? [sourceRoute, ...aliases] : [])),
      ...(aliases.length > 0 ? { sourceRouteAliases: aliases } : {}),
    }
    const owners = expectedOrigin && originOwners.get(expectedOrigin)
    if (attributed.walletKind === 'api-key' && expectedOrigin && owners && owners.every(provider =>
      balanceCoversSite(attributed, siteBucketKey({ kind: 'direct', provider })))) {
      attributed.sourceOrigin = expectedOrigin
    }
    // Keep the identity on the actual returned object, including origin-attributed rows.
    if ((route === 'deepseek' || route === DEEPSEEK_PLATFORM_ROUTE) && key !== undefined && verified) {
      apiSources.set(attributed, createHash('sha256').update(key).digest('hex'))
    }
    return attributed
  }))
  const account = await queryDeepSeekAccount(ctx, client)
  return [...apiRows, account]
}

// ── 腾讯云 TokenHub（Token Plan 余量）───────────────────────────────────────
// TC3 签名与管控面调用抽取在 src/tc3.ts（订阅卡的 Token Plan 适配器共用）。

/**
 * 查询腾讯云 TokenHub Token Plan 套餐余量。凭据值格式 `<SecretId>:<SecretKey>`
 * （云 API 密钥，非 TokenHub 推理 key）。链路：套餐列表取 TeamId → 套餐详情读
 * 主额度包余量。管控面字段名未完全稳定，解析按语义键防御提取。
 * @param key - resolved credential for this query.
 */
async function queryTencentTokenPlan(key: string): Promise<ProviderBalance> {
  const provider = '腾讯云 TokenHub'
  if (!balanceGate.check(provider)) {
    return { provider, displayName: provider, error: 'unreachable' }
  }
  const credential = parseTencentCredential(key)
  if (credential === undefined) {
    // 凭据不是 `<SecretId>:<SecretKey>` 云 API 密钥对：常见情形是用户在 tencent /
    // tokenhub 命名的推理路由里配了混元推理 key——那对 TokenHub 管控面是「未配置」，
    // 不是「上游拒绝」。标 unauthorized 会让 warnAuthOnce 每 30 分钟误报一次有效 key。
    return { provider, displayName: provider, error: 'unconfigured' }
  }
  const doRequest = async (): Promise<ProviderBalance> => {
    const list = await callTokenHub(credential.secretId, credential.secretKey, 'DescribeTokenPlanList', {})
    const teamId = firstEnabledTeamId(list)
    if (teamId === undefined) {
      // 上游正常应答但无启用套餐（未订阅 / 个人版形状不识别）：稳定 invalid 态。
      return { provider, displayName: provider, error: 'invalid' }
    }
    const detail = await callTokenHub(credential.secretId, credential.secretKey, 'DescribeTokenPlan', { TeamId: teamId })
    // 余量优先读 PackageInfo（主额度包），缺失时在 Response 顶层兜底扫描。
    const remaining = pickRemainingQuota(detail.PackageInfo) ?? pickRemainingQuota(detail)
    if (remaining === undefined) {
      console.warn(`[usage-billing] balance response drifted for ${provider}: no remaining-quota field parsed`)
      return { provider, displayName: provider, error: 'invalid' }
    }
    const plan = typeof detail.Name === 'string' ? detail.Name : undefined
    const exhausted = detail.StopReason === 'EXHAUSTED'
    return {
      provider,
      displayName: provider,
      currency: 'CNY',
      totalBalance: remaining,
      ...(plan !== undefined ? { plan } : {}),
      ...(exhausted ? { isAvailable: false } : {}),
    }
  }
  try {
    const row = await withRetry(doRequest, { retries: 1, baseDelayMs: 250, maxDelayMs: 2000 })
    balanceGate.success(provider)
    return row
  } catch (error) {
    balanceGate.fail(provider)
    const code = (error as { code?: unknown }).code
    return {
      provider,
      displayName: provider,
      error: code === 'unauthorized' ? 'unauthorized' : 'unreachable',
    }
  }
}

// ── 自定义 Provider 余额（任意 HTTP 端点 + extract 规则）──────────────────

/** 点路径取值：`data.total_available` → 逐层下钻；任一缺失返回 undefined。 */
function getPath(data: unknown, path: string): unknown {
  let cursor = data
  for (const segment of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

/**
 * 按 extract 规则从响应 JSON 求值。导出供测试：纯函数。
 * @param rule - 提取规则（const / path / add / subtract / divide）。
 * @param data - 响应 JSON。
 * @returns 数值；取不到或结果非有限数返回 undefined。
 */
export function evalExtract(rule: CustomBalanceExtract, data: unknown): number | undefined {
  if (typeof rule.const === 'number' && Number.isFinite(rule.const)) return rule.const
  if (rule.op === 'add' || rule.op === 'subtract') {
    const paths = rule.paths ?? []
    if (paths.length === 0) return undefined
    let total: number | undefined
    for (const path of paths) {
      const value = toNumber(getPath(data, path))
      if (value === undefined) return undefined
      total = total === undefined ? value : (rule.op === 'add' ? total + value : total - value)
    }
    return total
  }
  const base = typeof rule.path === 'string' ? toNumber(getPath(data, rule.path)) : undefined
  if (base === undefined) return undefined
  if (rule.op === 'divide') {
    const by = rule.by
    if (typeof by !== 'number' || !Number.isFinite(by) || by === 0) return undefined
    return base / by
  }
  return base
}

/**
 * 请求头占位符解析：值中任意位置的 `{{ENV_NAME}}` 经凭据 seam 替换（如
 * `Bearer {{KEY}}`、`token={{KEY}}`、一处多占位符）；被引用的任一凭据缺失
 * 或为空 → 返回 null（fail-closed，与完整占位符形态的历史语义一致）。
 */
export async function resolveHeaders(ctx: Context, headers: Record<string, string>): Promise<Record<string, string> | null> {
  const resolved: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    // 每次新建正则（g 标志的 lastIndex 共享会让 test 后的 matchAll 漏首个匹配）。
    const matches = [...value.matchAll(/\{\{([A-Z0-9_]+)\}\}/gi)]
    if (matches.length === 0) {
      resolved[key] = value
      continue
    }
    // 同名占位符只解析一次；先全量解析再统一替换，避免半替换状态发出。
    const hits = new Map<string, string | undefined>()
    for (const m of matches) {
      const name = m[1] ?? ''
      if (hits.has(name)) continue
      const hit = await ctx.credentials.resolve(credentialRef(name))
      if (hit === undefined || hit.value === '') return null
      hits.set(name, hit.value)
    }
    resolved[key] = value.replace(/\{\{([A-Z0-9_]+)\}\}/gi, (raw, name: string) => hits.get(name) ?? raw)
  }
  return resolved
}

/**
 * 查询自定义 Provider 余额（插件 config 的 `customBalances`）。每个条目独立
 * 成败：占位符凭据缺失 → unconfigured；401/403 → unauthorized；网络或提取
 * 失败 → unreachable。
 * @param ctx - host context carrying the credentials seam.
 * @param configs - 自定义余额配置列表。
 * @returns 每个配置一行的余额结果。
 */
export async function queryCustomBalances(
  ctx: Context,
  configs: readonly CustomBalanceConfig[],
): Promise<readonly ProviderBalance[]> {
  return await Promise.all(configs.map(async (config): Promise<ProviderBalance> => {
    const provider = `custom:${config.label}`
    const displayName = config.label
    if (typeof config.url !== 'string' || config.url === '') {
      return { provider, displayName, error: 'unconfigured' }
    }
    const headers = await resolveHeaders(ctx, config.headers ?? {})
    if (headers === null) return { provider, displayName, error: 'unconfigured' }
    if (!customGate.check(config.url)) return { provider, displayName, error: 'unreachable' }
    const doRequest = async (): Promise<ProviderBalance> => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
      try {
        const response = await fetch(config.url, {
          method: config.method ?? 'GET',
          headers: { accept: 'application/json', ...headers },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          return { provider, displayName, error: 'unauthorized' }
        }
        if (!response.ok) {
          const error = new Error(`HTTP ${String(response.status)}`)
          ;(error as { httpStatus?: number }).httpStatus = response.status
          throw error
        }
        const remaining = evalExtract(config.extract.remaining, await response.json())
        // 提取规则未命中任何字段：配置的 path 写错或上游改版，标记 invalid 而非网络问题。
        if (remaining === undefined) return { provider, displayName, error: 'invalid' }
        return {
          provider,
          displayName,
          currency: config.unit ?? 'CNY',
          totalBalance: remaining,
        }
      } finally {
        clearTimeout(timer)
      }
    }
    try {
      const row = await withRetry(doRequest, { retries: 1, baseDelayMs: 250, maxDelayMs: 2000 })
      customGate.success(config.url)
      return row
    } catch {
      customGate.fail(config.url)
      return { provider, displayName, error: 'unreachable' }
    }
  }))
}
