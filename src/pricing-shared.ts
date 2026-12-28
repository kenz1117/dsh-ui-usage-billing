/**
 * Live-pricing wire types shared by the node half (which fetches and caches
 * once at boot) and the browser half (which applies the overrides on top of
 * the built-in catalog). An absent field means the built-in value still
 * applies — the dashboard degrades to the catalog, never to fabricated data.
 */

export interface PricingModel {
  key: string
  /** Aggregated usage identity when the configured model ID resolves to an alias. */
  statsKey?: string
  name: string
  route: string
  channel: string
  origin: string
}

/** One model's unit prices as reported by the router, in USD per 1M tokens. */
export interface LivePrice {
  /** Uncached input price per 1M tokens. */
  input: number
  /** Cache-hit input price per 1M tokens (estimated as 10% of input; the router list carries no cache band). */
  cacheHit: number
  /** true = 上游（models.dev）未声明 `cache_read`，`cacheHit` 为按 `input * 0.1` 的估算值。 */
  cacheHitEstimated?: boolean
  /** Output price per 1M tokens. */
  output: number
  /**
   * 缓存写入单价（每百万 token，issue #123）：厂商对「写入缓存」单独计价时给出
   * （models.dev 原生 `cache_write`）。**缺省 = 按 `input` 价计**——上游未声明
   * 时不猜（与 `cacheHit` 的声明优先口径一致）。
   */
  cacheWrite?: number
}

export type PlanBenchmarkId = 'official' | 'opencode-go' | 'opencode' | 'alibaba-cn'
export type ProviderBenchmarkId = Exclude<PlanBenchmarkId, 'official'>
/** 订阅折算峰谷拆分精度：逐调用实测 / 按会话 byTier 占比回填 / 无桶工作日固定比例近似。 */
export type PlanTierPrecision = 'exact' | 'session-ratio' | 'approx'

/** 订阅通道调用按实际时刻（峰/谷）拆分的 token 桶，供客户端按选定基准价折算。 */
export interface PlanTokenBuckets {
  input: number
  output: number
  cacheHit: number
  cacheMiss: number
  /** 仅 > 0 时序列化下发，减少 usage-stats 载荷。 */
  cacheWrite?: number
}

/** 订阅套餐三维格（模型×日×站点）附带的峰/谷分档 token 拆分。 */
export interface PlanTierTokens {
  peak?: PlanTokenBuckets
  offPeak?: PlanTokenBuckets
  /** 缺省/exact = 逐调用实测；session-ratio = 历史无日志会话按整会话 byTier 占比估算。 */
  source?: Exclude<PlanTierPrecision, 'approx'>
}

/** Response of `/api/billing/pricing` consumed by the dashboard. */
export interface LivePricing {
  /** live = at least one fetch succeeded; builtin = full fallback to the catalog. */
  source: 'live' | 'builtin'
  /** USD → CNY mid rate (present when the rate fetch succeeded). */
  rate?: number
  /** EUR → CNY mid rate (present when the euro rate fetch succeeded). */
  rateEur?: number
  /** Overrides keyed by built-in catalog key (present when router matches succeeded). */
  prices?: Record<string, LivePrice>
  /**
   * models.dev 补充的目录外模型价（USD / 1M tokens）：与宿主预制提供方对齐——
   * pi-ai 预制目录的上游就是 models.dev，补进来的条目让「提供方支持但我们的
   * 内置目录未收录」的模型也能计价并出现在费率表。
   */
  extraModels?: readonly ExtraModelPrice[]
  /** 订阅折算对照基准价（按 models.dev 指定提供方归档，USD / 1M tokens）。 */
  benchmarkPrices?: Readonly<Partial<Record<ProviderBenchmarkId, Readonly<Record<string, LivePrice>>>>>
  /** 上次价格目录同步完成的本机时间戳（毫秒）；0 = 尚未完成过任何一次同步。 */
  syncedAt?: number
}

/** models.dev 补充的目录外模型价（USD / 1M tokens）。 */
export interface ExtraModelPrice {
  /** 归一化模型 id（计费键，如 `deepseek-v4.5-flash`）。 */
  key: string
  /** 显示名。 */
  name: string
  /** 厂商显示名（与仪表盘厂商组同口径）。 */
  provider: string
  price: LivePrice
}

/** 余额查询失败的原因，前端据此显示文案。
 *  `invalid` 表示上游返回 2xx 但响应结构偏离预期（接口改版/漂移），
 *  与"网络不可达"（unreachable）区分，便于定位是上游变更还是网络问题。 */
export type BalanceError = 'unconfigured' | 'unauthorized' | 'unreachable' | 'invalid'

/** Metadata from the UI making the balance request, for the host login wallet service. */
export interface BalanceClientMetadata {
  version: string
  locale: string
  timezoneOffsetSeconds: number
}

export const BALANCE_CLIENT_HEADERS = {
  version: 'x-dsh-billing-client-version',
  locale: 'x-dsh-billing-client-locale',
  timezone: 'x-dsh-billing-client-timezone-offset',
} as const

/**
 * 宿主内置的两条 DeepSeek 通道的路由 id（宿主包 `llm-deepseek-api-key` /
 * `llm-deepseek-account` 注册，`0.1.2-alpha.1` ~ `0.2.3-alpha.3` 全程稳定）：
 *
 * - `deepseek-official`：平台 API key 通道，花的是用户自己的 DeepSeek 平台
 *   账户余额（凭据 ref 默认 `DEEPSEEK_API_KEY`）；
 * - `deepseek-account`：登录账号通道，花的是宿主登录钱包的余额。
 *
 * 两条通道都**不在 llm-pi-ai 路由表里**（插件自造的 `deepseek` 路由 id 与它们
 * 不同）。钱包归属必须按宿主通道 id 认，否则内置通道的用量桶认不到任何钱包
 * （issue #141：悬浮卡显示「余额不可确认」）。
 */
export const DEEPSEEK_PLATFORM_ROUTE = 'deepseek-official'
export const DEEPSEEK_LOGIN_ROUTE = 'deepseek-account'

const officialApiHosts = new Set([
  'api.deepseek.com', 'api.openai.com', 'open.bigmodel.cn', 'api.moonshot.cn', 'api.siliconflow.cn',
  'api.stepfun.com', 'api.x.ai', 'api.anthropic.com', 'generativelanguage.googleapis.com',
])

/** A known first-party API is excluded from both relay quota discovery and manual relay tariffs. */
export function isOfficialApiHostname(hostname: string): boolean {
  return officialApiHosts.has(hostname.toLowerCase().replace(/\.$/, ''))
}

/** Wire format shared by the aggregation buckets and their consumers. */
export type SiteKind = 'site' | 'direct' | 'unknown'
export interface SiteRef {
  kind: SiteKind
  origin?: string
  provider: string
}
/** Source metadata is public in stats. Never carry URL userinfo, paths or query strings. */
export function safeSiteOrigin(value: string): string {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) ? url.origin : ''
  } catch { return '' }
}

/** Keep human-readable route IDs, including non-Latin names, but never endpoints or key material. */
export function safeRouteId(value: string): string {
  // A numeric suffix is common in route names (中转/1). Arbitrary paths, URL
  // syntax and credential-like segments must never become public labels.
  if (typeof value !== 'string' || value.length > 160 || value !== value.trim()) return ''
  if (/^(?:\.{1,2}\/|(?:bearer|basic) )/i.test(value)) return ''
  if (!/^[\p{L}\p{N}_.+ -]+(?:\/\d+)?$/u.test(value)) return ''
  return /(?:^|[ +._-])(?:sk[-_]|AIza|gh[pousr]_|AKIA|eyJ[\w-]*\.)/i.test(value) ? '' : value
}

export function siteBucketKey(ref: SiteRef): string {
  if (ref.kind === 'site') {
    const origin = safeSiteOrigin(ref.origin ?? '')
    if (origin) return `site:${origin}`
  }
  const route = safeRouteId(ref.provider)
  return route ? `${ref.kind === 'direct' ? 'direct' : 'unresolved'}:${route}` : 'unknown'
}

type SiteKeyParts = { kind: 'site'; origin: string } | { kind: 'direct'; route: string } | { kind: 'unknown'; route?: string }
export type HistoricalChannelStatus = Record<string, 'missing' | 'unverified' | 'broken'>

export function siteKeyParts(siteKey: string): SiteKeyParts {
  const colon = siteKey.indexOf(':')
  const value = siteKey.slice(colon + 1).trim()
  if (colon > 0 && value) {
    const kind = siteKey.slice(0, colon)
    if (kind === 'site') {
      const origin = safeSiteOrigin(value)
      if (origin) return { kind, origin }
    } else if (safeRouteId(value)) {
      if (kind === 'direct') return { kind, route: value }
      if (kind === 'unresolved') return { kind: 'unknown', route: value }
    }
  }
  return { kind: 'unknown' }
}

/** Canonicalize historical bucket keys before exposing legacy snapshots or folds. */
export function safeSiteKey(key: string): string {
  const parts = siteKeyParts(key)
  if (parts.kind === 'site') return `site:${parts.origin}`
  return parts.route ? `${parts.kind === 'direct' ? 'direct' : 'unresolved'}:${parts.route}` : 'unknown'
}

/** New servers declare coverage explicitly, including for errors. Legacy rows need an exact route or alias. */
export function balanceCoversSite(row: ProviderBalance, siteKey: string): boolean {
  const parts = siteKeyParts(siteKey)
  if (parts.kind === 'site') return row.walletKind !== 'account' && row.sourceOrigin === parts.origin
  if (parts.kind !== 'direct') return false
  return row.attributedRoutes?.includes(parts.route)
    ?? (row.sourceRoute === parts.route || row.sourceRouteAliases?.includes(parts.route) === true)
}

/** 一个提供方的账户余额（`/api/billing/balance` 的一行）。 */
export interface ProviderBalance {
  /** Actual direct route ID (without `direct:`), including on failures. */
  sourceRoute?: string
  /** Wallet type, independent of the queried route. */
  walletKind?: 'api-key' | 'account' | 'relay'
  /** Routes whose usage this wallet can cover. An explicit empty list means none. */
  attributedRoutes?: readonly string[]
  /** Explicitly verified same-wallet route IDs, separate from the actual queried route. */
  sourceRouteAliases?: readonly string[]
  /** Exact site origin where this is the uniquely identified wallet. */
  sourceOrigin?: string
  /** 登录钱包缺席的具体原因（宿主没提供登录服务 / 缺元数据 / 未登录）。 */
  accountState?: 'no-service' | 'no-metadata' | 'signed-out'

  /** 提供方 id（小写，如 `deepseek`），与模型表 provider 匹配用。 */
  provider: string
  /** 显示名（如 `DeepSeek`）。 */
  displayName: string
  /** 余额币种（CNY / USD）。 */
  currency?: string
  /** 总可用余额（含赠金与充值）。 */
  totalBalance?: number
  /** 独立币种的钱包余额，不与主余额相加。 */
  otherBalances?: readonly { currency: string; totalBalance: number }[]
  /** 未过期赠金余额。 */
  grantedBalance?: number
  /** 充值余额。 */
  toppedUpBalance?: number
  /** 余额是否足以继续调用。 */
  isAvailable?: boolean
  /** 未配置/鉴权失败/网络不可达等失败原因；缺省 = 查询成功。 */
  error?: BalanceError
  /** 声明端点（declaredEndpoint）出数：数字来自用户配置的取值路径，界面据此标注。 */
  declared?: boolean
  /** 声明端点未解析出字段 / 安全边界拒绝时的原因文本（配置问题，而非上游故障）。 */
  reason?: string
  /** 声明端点给出的滚动额度窗口（与订阅面板同款）。 */
  windows?: readonly SubscriptionWindow[]
  /** 订阅套餐名（声明端点读出的 plan 字段）。 */
  plan?: string
}

/** Response of `/api/billing/balance` consumed by the dashboard. */
export interface BalanceResponse {
  balances: readonly ProviderBalance[]
  /** 官方余额差对账提示（对账开启且当日有余额消费时下发）。 */
  reconcile?: ReconcileNotice
  /**
   * 本次余额来自上一次成功的查询（服务端刷新超预算，issue #104）：
   * 上游查询被拖住时不再把响应长期挂起，改为回旧值并标记，客户端据此提示
   * 「余额数据来自上次查询」。
   */
  stale?: boolean
}

/** 官方余额差对账提示（drift 时携带供 UI 展示的已用/本地费用）。 */
export interface ReconcileNotice {
  kind: 'baseline' | 'structure-reset' | 'flat' | 'ok' | 'drift'
  /** 余额提供商显示名（如 DeepSeek）；仅 `ok`/`drift`。 */
  provider?: string
  /** 余额币种（CNY / USD）。 */
  currency?: string
  /** 按余额差反推的当日消费；仅 `ok`/`drift`。 */
  spent?: number
  /** 本地账本当日的官方渠道费用（CNY）；仅 `ok`/`drift`。 */
  todayOfficialCost?: number
}

// ── 订阅套餐额度（node 半区查询，浏览器半区展示）────────────────────────────

/** Quota query result status; the dashboard maps each to a row state. */
export type SubscriptionStatus = 'ok' | 'not-configured' | 'unauthorized' | 'rate-limited' | 'unavailable' | 'invalid-response'

/** One quota window (session / daily / weekly / monthly / billing). */
export interface SubscriptionWindow {
  /**
   * `session` = 短滚动窗（如 5 小时）；`daily` = 自然日；`weekly` = 自然周；
   * `monthly` = 自然月；`billing` = 按订阅日锚定的计费周期。
   */
  kind: 'session' | 'daily' | 'weekly' | 'monthly' | 'billing'
  /** Used share in percent (0–100, one decimal). */
  usedPercent: number
  /** Remaining share in percent (0–100, one decimal). */
  remainingPercent: number
  /** ISO reset time; absent when the provider reports none. */
  resetsAt?: string
  /** Absolute remaining amount; present when the provider reports one. */
  remaining?: number
}

/** One provider's subscription plan quota row. */
export interface SubscriptionQuota {
  /** Exact provider route ID. */
  provider: string
  /** Exact normalized origin when this is the only configured route at the site. */
  origin?: string
  /** Human display name (e.g. Kimi For Coding). */
  displayName: string
  /** Plan label; absent when the provider did not name one. */
  plan?: string
  status: SubscriptionStatus
  /** Quota windows, newest-window first; empty when the query failed. */
  windows: readonly SubscriptionWindow[]
  /**
   * 计费计划类型（引用 dsh-spend 的双口径）：
   * - `code` 订阅制：月度费用按订阅月费计入（dsh-spend 的 subscription）；
   * - `token` 按量计费：按 token × 单价估算（dsh-spend 的 token plan）。
   */
  planType?: 'code' | 'token'
  /** 订阅月费（人民币元；code 计划用，计入「本月预计」）。 */
  subscriptionAmount?: number
  /** 面向用户的配置提示（如 OpenRouter 额度接口只认 Management Key）。 */
  hint?: string
}

/** Response of `/api/billing/subscriptions`. */
export interface SubscriptionResponse {
  quotas: readonly SubscriptionQuota[]
}

// ── 中转站额度（node 半区查询，浏览器半区展示）────────────────────────────

/** 中转站程序类型；`unknown` = 两个端点都没读出额度。 */
export type RelayKind = 'new-api' | 'sub2api' | 'unknown'

/** 中转站额度的一行（`/api/billing/relay-quotas` 的一行）。 */
export interface RelayQuota {
  /** llm-pi-ai providers 路由名。 */
  route: string
  /** 站点 origin（baseURL 归一化）。 */
  origin: string
  /** More than one configured route shares this origin, even if only one was queried. */
  sourceAmbiguous?: true
  /** 站点显示名。 */
  displayName: string
  /** 两种额度端点均明确返回 404。 */
  unsupported?: true
  kind: RelayKind
  status: SubscriptionStatus
  /** 上游明确携带的钱包余额（不猜币种，币种由上游决定）。 */
  balance?: number
  /** 解析出的滚动额度窗口（used/total 比值）。 */
  windows?: readonly SubscriptionWindow[]
}

/** Redacted exclusion and count of matching non-official routes before credential lookup. */
export interface RelayExclusion {
  label: string
  matches: number
}

/** Response of `/api/billing/relay-quotas`. */
export interface RelayResponse {
  exclusions?: readonly RelayExclusion[]
  quotas: readonly RelayQuota[]
  /** 诊断：每条路由的归类（route / origin / kind / unknown），供「我的中转站为什么不显示」自查。 */
  diagnostics?: readonly RelayDiagnostic[]
}

/** 一条路由的归类诊断（供面板/日志定位中转站识别结果）。 */
export interface RelayDiagnostic {
  /** llm-pi-ai providers 路由名。 */
  route: string
  /** 站点 origin（baseURL 归一化）。 */
  origin: string
  /** 识别结果：new-api / sub2api（有额度读出）或 unknown（读不出）。 */
  kind: 'new-api' | 'sub2api' | 'unknown'
}

/** Config for one subscription adapter (validated in apply). */
export interface SubscriptionPlanConfig {
  /** Adapter id: `kimi` / `zai` / `opencode-go`. */
  provider: string
  /** API base URL override; defaults to the provider's public endpoint. */
  baseUrl?: string
  /** Z.ai region override; defaults to the settings-namespace `zaiRegion`. */
  region?: 'global' | 'bigmodel-cn'
}

// ── 自定义 Provider 余额（任意 HTTP 端点 + extract 规则）──────────────────

/**
 * 余额提取规则：从响应 JSON 取数。
 * - `const`：数字常量；
 * - `path`：点路径取值（如 `data.total_available`）；
 * - `op: 'add' | 'subtract'` + `paths`：多路径加 / 减；
 * - `op: 'divide'` + `path` + `by`：按除数缩放（适配 NewApi 等 quota 端点，
 *   如 1 USD = 500000 quota）。
 */
export interface CustomBalanceExtract {
  const?: number
  path?: string
  op?: 'add' | 'subtract' | 'divide'
  paths?: readonly string[]
  by?: number
}

/** 一个自定义 Provider 余额查询配置（插件 config 的 `customBalances` 条目）。 */
export interface CustomBalanceConfig {
  /** 显示名（中文）。 */
  label: string
  /** 显示名（英文）；缺省用 label。 */
  labelEn?: string
  /** 余额币种（如 CNY / USD）；缺省 CNY。 */
  unit?: string
  /** 查询端点（完整 URL）。 */
  url: string
  /** HTTP 方法；缺省 GET。 */
  method?: string
  /** 请求头；值支持 `{{ENV_NAME}}` 占位符，经凭据 seam 解析（仅请求头支持）。 */
  headers?: Record<string, string>
  /** 余额提取规则。 */
  extract: { remaining: CustomBalanceExtract }
}

// ── 声明端点（declarative endpoints，TokenLedger 同款）─────────────────────

/** 声明端点的一个滚动窗口输入：`kind`/`minutes` 是字面值，其余是响应里的取值路径。 */
export interface DeclaredWindowConfig {
  /** 窗口周期：session / weekly / monthly / billing。 */
  kind?: SubscriptionWindow['kind']
  /** 窗口分钟周期（用于按 resetInSeconds 推算周期；缺省不推）。 */
  minutes?: number
  /** 已用百分比（0–100，取值路径）。 */
  usedPercent?: string
  /** 已用比例（0–1，取值路径）。 */
  usedRatio?: string
  /** 剩余百分比（取值路径）。 */
  remainingPercent?: string
  /** 已用量（取值路径）。 */
  used?: string
  /** 总量（取值路径）。 */
  limit?: string
  /** 重置时刻（ISO 字符串，取值路径）。 */
  resetsAt?: string
  /** 距重置剩余秒数（取值路径）。 */
  resetInSeconds?: string
}

/** 声明端点的字段取值路径：值里写的是响应 JSON 里的点路径，不是表达式。 */
export interface DeclaredEndpointFields {
  /** 余额总量（取值路径）。 */
  total?: string
  /** 赠金余额（取值路径）。 */
  granted?: string
  /** 已用（取值路径）。 */
  used?: string
  /** 币种（取值路径）。 */
  currency?: string
  /** 套餐名（取值路径）。 */
  plan?: string
}

/**
 * 一个声明端点配置（插件 config 的 `declaredEndpoints` 条目）。用户为内置表
 * 没有的供应商自声明余额/额度接口。
 *
 * 安全边界写死在代码里，不靠自觉（详见 declarative.ts）：
 * - `origin` 只是查找键，请求必须发往某条**已配置** provider 的同源地址；
 * - `path` 必须单斜杠绝对路径（`//host/x` 是协议相对 URL，会解析到别的主机）；
 * - 只发 GET、无请求体、无自定义 method/headers；
 * - 凭据仍从匹配 provider 自己的 `apiKeyEnv` 取，声明不能指定凭据；
 * - 跨源重定向直接失败；响应体有大小上限与超时；
 * - 不能覆盖内置读法，只在内置表答不上来时轮到它。
 */
export interface DeclaredEndpointConfig {
  /** 查找键：必须匹配某条已配置 provider 的 baseURL 同源地址。 */
  origin: string
  /** 显示名；缺省用 `已声明`。 */
  displayName?: string
  /** 余额端点（单斜杠绝对路径，基于匹配 provider 的 origin 构造）。 */
  path: string
  /** 裸密钥模式：true 时不加 `Bearer ` 前缀（某些控制台接口要裸 key）。 */
  raw?: boolean
  /** 字段取值路径。 */
  fields?: DeclaredEndpointFields
  /** 滚动额度窗口列表。 */
  windows?: readonly DeclaredWindowConfig[]
}
