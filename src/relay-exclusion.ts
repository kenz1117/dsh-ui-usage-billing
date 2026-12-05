/**
 * 中转站额度探测的**排除项**（issue #152）。
 *
 * 背景：报告者的自建网关只实现 OpenAI 兼容的 `/v1/chat/completions`、`/v1/models`，
 * 没有余额/额度端点。插件的 `refreshRelay` 把「配了非官方 baseURL + 能解析到 key」
 * 的路由一律当疑似中转站探测，两个端点必然 404；而**识别失败不写指纹缓存**
 * （`fingerprintCache` 只在解析成功时写），于是每轮都重新探测——网关日志被稳定
 * 污染（每 10 分钟两条 404），按 4xx 统计错误率的告警持续误报，面板上却完全
 * 无感知。
 *
 * 熔断挡不住这个场景：`relayGate` 是 3 次失败冷却 60 秒，而轮询周期是 10 分钟，
 * 冷却早已过期。
 *
 * 排除项是**纯增量**：未配置时行为与此前逐字一致（存量中转站用户不受影响）。
 * 匹配语义刻意保守——**精确匹配**路由名或 origin，不支持通配/后缀：
 * 排除错了会让用户以为额度还在，代价（漏看余额）比多探测一次更大。
 */

/** 路由的 origin（协议 + 主机 + 端口）；baseURL 非法时原样返回。 */
function originOf(baseURL: string): string {
  try {
    return new URL(baseURL).origin
  } catch {
    return baseURL
  }
}

/**
 * 该路由是否被排除在额度探测之外。
 *
 * @param route - llm-pi-ai 路由名（如 `nas`）。
 * @param baseURL - 该路由的端点地址。
 * @param exclusions - 用户配置的排除项；每项可写路由名或 origin。
 * @returns 命中排除项返回 true。
 */
export function isRelayQuotaExcluded(route: string, baseURL: string, exclusions: readonly string[] | undefined): boolean {
  if (exclusions === undefined || exclusions.length === 0) return false
  const origin = originOf(baseURL)
  for (const raw of exclusions) {
    const item = raw.trim()
    if (item === '') continue
    // 路由名精确匹配，或 origin 精确匹配（大小写不敏感——origin 的主机名部分
    // 本就不区分大小写，用户按看到的样子写即可）。
    if (item === route) return true
    if (item.toLowerCase() === origin.toLowerCase()) return true
  }
  return false
}

/** 一条待探测路由的最小事实面。 */
export interface RelayQuotaCandidate {
  /** llm-pi-ai 路由名。 */
  readonly route: string
  /** 该路由的端点地址。 */
  readonly baseURL: string
}

/**
 * 从 provider 路由表里挑出**可探测**的路由（issue #152）。
 *
 * 三道门，顺序固定：
 * 1. 没有 `baseURL` → 不是中转站形态，跳过；
 * 2. 官方厂商端点 → 卖的是官方按量余额而非中转站额度，跳过；
 * 3. 用户显式排除 → 命中即跳过，**不发任何请求**。
 *
 * @param providers - llm-pi-ai 的 provider 路由表。
 * @param isOfficial - 该 baseURL 是否指向官方厂商端点。
 * @param exclusions - 用户配置的排除项。
 * @returns 可探测的路由（保持配置里的顺序）。
 */
export function selectRelayQuotaCandidates(
  providers: Readonly<Record<string, { readonly baseURL?: string }>>,
  isOfficial: (baseURL: string) => boolean,
  exclusions: readonly string[] | undefined,
): readonly RelayQuotaCandidate[] {
  const out: RelayQuotaCandidate[] = []
  for (const [route, entry] of Object.entries(providers)) {
    if (entry.baseURL === undefined) continue
    if (isOfficial(entry.baseURL)) continue
    if (isRelayQuotaExcluded(route, entry.baseURL, exclusions)) continue
    out.push({ route, baseURL: entry.baseURL })
  }
  return out
}
