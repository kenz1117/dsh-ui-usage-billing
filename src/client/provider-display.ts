/**
 * 厂商显示名本地化：界面文案已随币种切换中英文，但厂商名（如「智谱 AI」/
 * 「阿里通义」/「月之暗面」）散落在 PROVIDER_ALIASES、MODEL_CATALOG、
 * SUBSCRIPTION_DISPLAY_NAMES、balance 等多个数据层，且这些中文名同时充当
 * 匹配与分组的 key。为不改动任何数据层/匹配逻辑，这里只提供一张「中文厂商名
 * → 英文显示名」的映射表（大写字面量作为 key，非中文/未收录名原样返回），
 * 供 JSX 渲染层在做语言切换时调用。
 */

import { safeSiteKey, siteKeyParts, type HistoricalChannelStatus } from '../pricing-shared.ts'
import type { ProviderChannelKind } from './domain/types.ts'
import type { UsageBillingKey } from './locales.ts'

type ProviderLang = 'zh' | 'en'

/** 中文厂商显示名 → 英文显示名；未收录的中文名不在表内，原样返回。 */
const PROVIDER_NAMES_EN: Readonly<Record<string, string>> = {
  '智谱 AI': 'Zhipu AI',
  '阿里通义': 'Alibaba Qwen',
  '字节豆包': 'ByteDance Doubao',
  '月之暗面': 'Moonshot AI',
  '小米': 'Xiaomi',
  '百度文心': 'Baidu ERNIE',
  '腾讯混元': 'Tencent Hunyuan',
  '零一万物': '01.AI',
  '阶跃星辰': 'StepFun',
  '科大讯飞': 'iFlytek Spark',
  '商汤': 'SenseNova',
  '百川智能': 'Baichuan',

  // 订阅套餐显示名（SUBSCRIPTION_DISPLAY_NAMES 的合成名）。
  '小米 Token Plan（海外）': 'Xiaomi Token Plan (Global)',
  '小米 Token Plan（国内）': 'Xiaomi Token Plan (CN)',
  '小米 Token Plan（新加坡）': 'Xiaomi Token Plan (SG)',
  '火山引擎 Token Plan': 'Volcengine Token Plan',
  '火山方舟 Token Plan': 'Volcengine Ark Token Plan',
  '豆包 Token Plan': 'Doubao Token Plan',
  '百度文心 Plan': 'Baidu ERNIE Plan',
  'MiniMax Token Plan（国内）': 'MiniMax Token Plan (CN)',
}

/**
 * 把厂商显示名按界面语言本地化：中文名映射成英文，其余（已是英文 / 未收录 /
 * 未知）原样返回。仅在渲染层调用，不影响数据层的中文 key 匹配。
 * @param name - 数据层返回的厂商显示名（多为中文）。
 * @param lang - 当前界面语言（跟随币种）。
 * @returns 本地化后的显示名。
 */
export function localizeProviderName(name: string, lang: ProviderLang): string {
  if (lang === 'en') return PROVIDER_NAMES_EN[name] ?? name
  return name
}

// ── 通道显示名（站点 origin → 人话）─────────────────────────────────────────
// 「按通道聚合」视图与厂商行的通道徽标用：已知网关/官方端点给品牌名，
// 未收录 origin 回退主机名，direct/unknown 由渲染层结合文案键处理。

/** 已知 direct 路由的品牌显示名（不经 llm-pi-ai 路由表的第三方插件注册 adapter）。
 *  与 aggregate.ts 的 KNOWN_ADAPTER_PROVIDERS 同源：那边决定哪些路由归位 direct
 *  桶，这边决定桶在人界显示成什么品牌名。 */
const DIRECT_ROUTE_NAMES: Readonly<Record<string, string>> = {
  workbuddy: 'WorkBuddy',
  'workbuddy-ai': 'WorkBuddy AI',
}

/** 已知站点 origin → 通道显示名（内置表；中英文都读品牌名，语言差异在 en 表兜底）。 */
const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  'https://tokenhub.tencentmaas.com': '腾讯云 TokenHub',
  'https://api.lkeap.cloud.tencent.com': '腾讯云 Token Plan',
  'https://api.deepseek.com': 'DeepSeek 官方',
}

/** 通道显示名的英文章表（界面切 USD/英文时使用）；未收录 origin 不在表内。 */
const CHANNEL_NAMES_EN: Readonly<Record<string, string>> = {
  '腾讯云 TokenHub': 'Tencent Cloud TokenHub',
  '腾讯云 Token Plan': 'Tencent Cloud Token Plan',
  'DeepSeek 官方': 'DeepSeek Official',
}

/** 站点 origin → 主机名（解析失败原样返回）。 */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/**
 * 站点桶 key（`site:<origin>` / `direct:<provider>` / `unknown`）→ 通道显示名。
 * @param siteKey - 聚合文档 bySite 的桶 key。
 * @param lang - 显示语言；zh（缺省）用内置中文名，en 走英文章表。
 * @returns 未知路由桶返回 undefined（渲染层用 locale 文案兜底）。
 */
export function channelDisplayName(siteKey: string, lang: ProviderLang = 'zh'): string | undefined {
  siteKey = safeSiteKey(siteKey)
  if (siteKey.startsWith('site:')) {
    const origin = siteKey.slice('site:'.length)
    const builtin = CHANNEL_NAMES[origin]
    if (builtin !== undefined) return lang === 'en' ? CHANNEL_NAMES_EN[builtin] ?? builtin : builtin
    return hostOf(origin)
  }
  if (siteKey.startsWith('unresolved:')) return siteKey.slice('unresolved:'.length)
  if (siteKey.startsWith('direct:')) {
    const provider = siteKey.slice('direct:'.length)
    // 内置官方直连（不经 llm-pi-ai 网关，路由表里没有它的配置行）统一显示官方名，
    // 而非「直连 · deepseek-official」这类裸路由名。
    if (/^deepseek(?:-[a-z0-9-]+)?$/i.test(provider)) return lang === 'en' ? 'DeepSeek Official' : 'DeepSeek 官方'
    // 已知的第三方插件注册 adapter 通道（workbuddy 等）显示品牌名，而非裸路由 id。
    // 大小写归一化与聚合层 isKnownAdapterProvider 同姿态：归位 direct 的调用必须
    // 同时拿到品牌名，不能出现「已计价但显示裸路由名」的两侧不一致。
    const known = DIRECT_ROUTE_NAMES[provider.trim().toLowerCase()]
    if (known !== undefined) return `${lang === 'en' ? 'Direct' : '直连'} · ${known}`
    return `${lang === 'en' ? 'Direct' : '直连'} · ${provider}`
  }
  return undefined
}

export const channelTag = {
  direct: 'directTag', site: 'relayTag', unknown: 'unknownTag',
  missing: 'missingChannelTag', unverified: 'unverifiedChannelTag', broken: 'brokenChannelTag',
} as const

export function channelKindOf(key: string, status?: HistoricalChannelStatus): Exclude<ProviderChannelKind, 'vendor'> {
  const parts = siteKeyParts(key)
  return status?.[key] ?? (parts.kind === 'unknown' && parts.route ? 'unverified' : parts.kind)
}

export const channelHints: Partial<Record<ProviderChannelKind, UsageBillingKey>> = {
  missing: 'missingChannelHint', unverified: 'unverifiedChannelHint', broken: 'brokenChannelHint', unknown: 'unknownChannelHint',
}
export const historicalKind = (kind: ProviderChannelKind) => channelHints[kind] !== undefined

type CostCell = { calls: number; cost: number; plan?: boolean; planCalls?: number; zeroCostCalls?: number; searchCalls?: number; searchCostCny?: number | null }

/** Only evidence recorded for these calls can establish a zero on a historical channel. */
export function provenZero(cell: CostCell, modelPlan?: boolean): boolean {
  if (cell.cost !== 0 || cell.calls <= 0) return false
  if (cell.plan ?? modelPlan) return true
  const freeSearches = cell.searchCostCny === 0 ? cell.searchCalls ?? 0 : 0
  return cell.calls === (cell.zeroCostCalls ?? 0) + (cell.planCalls ?? 0) + freeSearches
}

export function incompleteChannelCost(kind: ProviderChannelKind, cell: CostCell, modelPlan?: boolean): boolean {
  return historicalKind(kind) && cell.calls > 0 && !(cell.cost > 0) && !provenZero(cell, modelPlan)
}

export function channelCostText(cost: number, incomplete: boolean, money: (amount: number) => string, t: (key: UsageBillingKey) => string): string {
  if (!incomplete) return money(cost)
  return cost > 0 ? `${money(cost)} · ${t('costPartial')}` : t('costUnavailable')
}

/** Historical labels retain the full origin/route to keep different sources distinguishable. */
export function usageChannelName(key: string, lang: ProviderLang, status: HistoricalChannelStatus | undefined, t: (key: UsageBillingKey) => string): string {
  key = safeSiteKey(key)
  if (key === 'unknown') return t('channelUnknown')
  const state = channelKindOf(key, status)
  if (state === 'missing' || state === 'unverified' || state === 'broken') {
    const identity = key.slice(key.indexOf(':') + 1)
    const label = key.startsWith('direct:') ? `${lang === 'en' ? 'Direct' : '直连'} · ${identity}` : identity
    return `${t(channelTag[state])} · ${label}`
  }
  return channelDisplayName(key, lang) ?? t('channelUnknown')
}

/** direct 桶显示名的前缀（中英）——与上面 direct 分支的拼装保持一致。 */
const DIRECT_PREFIXES = ['直连 · ', 'Direct · '] as const

/**
 * 拆 direct 通道显示名的「直连 · X」前缀，返回路由名 X。
 * @param displayName - channelDisplayName 的产物；官方直连（DeepSeek 官方）等非 direct 前缀名不匹配。
 * @returns 非 direct 前缀名返回 undefined，调用方整名显示。
 */
export function directChannelRoute(displayName: string): string | undefined {
  for (const prefix of DIRECT_PREFIXES) {
    if (displayName.startsWith(prefix)) return displayName.slice(prefix.length)
  }
  return undefined
}
