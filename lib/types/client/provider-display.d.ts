/**
 * 厂商显示名本地化：界面文案已随币种切换中英文，但厂商名（如「智谱 AI」/
 * 「阿里通义」/「月之暗面」）散落在 PROVIDER_ALIASES、MODEL_CATALOG、
 * SUBSCRIPTION_DISPLAY_NAMES、balance 等多个数据层，且这些中文名同时充当
 * 匹配与分组的 key。为不改动任何数据层/匹配逻辑，这里只提供一张「中文厂商名
 * → 英文显示名」的映射表（大写字面量作为 key，非中文/未收录名原样返回），
 * 供 JSX 渲染层在做语言切换时调用。
 */
import { type HistoricalChannelStatus } from '../pricing-shared.ts';
import type { ProviderChannelKind } from './domain/types.ts';
import type { UsageBillingKey } from './locales.ts';
type ProviderLang = 'zh' | 'en';
/**
 * 把厂商显示名按界面语言本地化：中文名映射成英文，其余（已是英文 / 未收录 /
 * 未知）原样返回。仅在渲染层调用，不影响数据层的中文 key 匹配。
 * @param name - 数据层返回的厂商显示名（多为中文）。
 * @param lang - 当前界面语言（跟随币种）。
 * @returns 本地化后的显示名。
 */
export declare function localizeProviderName(name: string, lang: ProviderLang): string;
/**
 * 站点桶 key（`site:<origin>` / `direct:<provider>` / `unknown`）→ 通道显示名。
 * @param siteKey - 聚合文档 bySite 的桶 key。
 * @param lang - 显示语言；zh（缺省）用内置中文名，en 走英文章表。
 * @returns 未知路由桶返回 undefined（渲染层用 locale 文案兜底）。
 */
export declare function channelDisplayName(siteKey: string, lang?: ProviderLang): string | undefined;
export declare const channelTag: {
    readonly direct: "directTag";
    readonly site: "relayTag";
    readonly unknown: "unknownTag";
    readonly missing: "missingChannelTag";
    readonly unverified: "unverifiedChannelTag";
    readonly broken: "brokenChannelTag";
};
export declare function channelKindOf(key: string, status?: HistoricalChannelStatus): Exclude<ProviderChannelKind, 'vendor'>;
export declare const channelHints: Partial<Record<ProviderChannelKind, UsageBillingKey>>;
export declare const historicalKind: (kind: ProviderChannelKind) => boolean;
type CostCell = {
    calls: number;
    cost: number;
    plan?: boolean;
    planCalls?: number;
    zeroCostCalls?: number;
    searchCalls?: number;
    searchCostCny?: number | null;
};
/** Only evidence recorded for these calls can establish a zero on a historical channel. */
export declare function provenZero(cell: CostCell, modelPlan?: boolean): boolean;
export declare function incompleteChannelCost(kind: ProviderChannelKind, cell: CostCell, modelPlan?: boolean): boolean;
export declare function channelCostText(cost: number, incomplete: boolean, money: (amount: number) => string, t: (key: UsageBillingKey) => string): string;
/** Historical labels retain the full origin/route to keep different sources distinguishable. */
export declare function usageChannelName(key: string, lang: ProviderLang, status: HistoricalChannelStatus | undefined, t: (key: UsageBillingKey) => string): string;
/**
 * 拆 direct 通道显示名的「直连 · X」前缀，返回路由名 X。
 * @param displayName - channelDisplayName 的产物；官方直连（DeepSeek 官方）等非 direct 前缀名不匹配。
 * @returns 非 direct 前缀名返回 undefined，调用方整名显示。
 */
export declare function directChannelRoute(displayName: string): string | undefined;
export {};
//# sourceMappingURL=provider-display.d.ts.map