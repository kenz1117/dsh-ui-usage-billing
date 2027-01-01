/**
 * Real-usage aggregation: folds every persisted session log into the
 * usage-stats document the dashboard renders.
 *
 * Each LLM call is attributed to the `message.source` carried by its own
 * `assistant/message` event (copied from the request at write time); the
 * sparse `request/header` is only a fallback. Costs are estimated with the
 * shared billing catalog (`pricing.ts`, in CNY), so only models the catalog
 * prices incur a cost — subscription-plan routes and unknown models price
 * zero while their tokens still count. Pure functions only: the persistence
 * handle is injected, so the fold is unit-testable without a host.
 */
import { type SearchCostFields } from './search-cost.ts';
import { type PeakSchedule, type ScheduleHistory } from './peak-schedule.ts';
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset as SessionLogOffsetT } from '@deepseek-ai/dsh-session/types';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import { resolveCatalogKey } from './client/pricing.ts';
import { type PeakIndex } from './peak-ledger.ts';
import type { TokenUsageBuckets } from './client/pricing.ts';
import { BUILTIN_MODEL_KEY_ALIASES } from './builtin-catalog.ts';
import { safeSiteOrigin, type HistoricalChannelStatus, type PlanTierTokens, type SiteRef } from './pricing-shared.ts';
export { siteBucketKey, type SiteRef, type SiteKind } from './pricing-shared.ts';
/** 会话日志偏移：宿主 0.1.2-alpha.4 前的 dsh-session/types 不导出 SessionLogOffset
 * 值，具名导入让这些宿主装载即崩（v1.4.19~v1.4.22 实测，alpha.3 真机复现）；
 * namespace 导入不做具名导出校验，缺导出时退化为恒等——偏移类型是
 * BrandedNumber，值域与 number 同构，老宿主的 readFrom 原样收数字。 */
export declare const sessionLogOffsetOf: (value: number) => SessionLogOffsetT;
export { BUILTIN_MODEL_KEY_ALIASES, resolveCatalogKey };
/**
 * 走订阅套餐（coding / token plan / opencode 订阅）的 provider id：这些通道的
 * 调用按套餐计费，不再按 token 计费，因此即使模型 id 与计费表撞名也一律豁免。
 * 此列表保留为显式配置的参考基线；聚合层缺省改用与订阅卡一致的
 * `isSubscriptionProviderId` 判定（覆盖本列表与全部 `*-token-plan` / `*-coding` 变体），
 * 部署仍可在 plugin config 的 `subscriptionProviders` 中显式覆盖。
 */
export declare const DEFAULT_SUBSCRIPTION_PROVIDERS: readonly string[];
/**
 * 官方渠道 provider id 判定：`deepseek` 前缀（DeepSeek 官方直连）视为官方，
 * 其余 provider（第三方中转/代理）视为「三方」。用于「官方 vs 三方」token、
 * 调用与费用分桶展示；部署可由配置覆盖（见 {@link AggregateOptions}）。
 */
export declare function isOfficialProvider(provider: string): boolean;
/**
 * 已知的「第三方插件注册 adapter」通道名单：这些 provider 由别的插件经
 * `ctx.llm.registerAdapter` 注册，**不经 llm-pi-ai 路由表**，因此
 * {@link siteRefOf} 的路由查询必然 miss。与订阅豁免（issue #37 的 grok
 * build）同构：显式列出、不做「猜通道」的通用发现——猜错会把来源不明的
 * 路由也归位成可计价通道，违背 issue #82「支出主体无法核实不计价」的初衷。
 *
 * 收录语义：这些通道的支出主体是可核实的（WorkBuddy = 腾讯 WorkBuddy
 * 桌面 App 账号），计费用模型官方目录价折算 Token 成本，与积分制解耦。
 * 它们**不是** DeepSeek 官方渠道——{@link isOfficialProvider} 与
 * {@link officialChannelOf} 都不会因本名单把调用算进官方口径。
 */
export declare const KNOWN_ADAPTER_PROVIDERS: ReadonlySet<string>;
/**
 * 一个 provider 是否命中已知 adapter 通道名单。判定与 {@link isOfficialProvider}
 * 同姿态：trim + 大小写不敏感——dsh-workbuddy-connect 注册的是小写 id
 *（`workbuddy` / `workbuddy-ai`），宿主不强制 route 小写，按大小写归一化可避免
 * 日志里出现大小写变体时静默落回 unknown 桶。路由表命中仍优先于本名单
 *（见 {@link siteRefOf}），用户自配的大小写变体走配置路径。
 */
export declare function isKnownAdapterProvider(provider: string): boolean;
/** DeepSeek 官方直连端点的归一化 origin（`siteOriginOf` 口径）：有 baseURL 的路由只有它算官方。 */
export declare const OFFICIAL_DEEPSEEK_ORIGIN = "https://api.deepseek.com";
/**
 * 官方渠道判定（通道优先）：显式 `officialProviderIds` 配置最优先；否则看站点归组——
 * 有 baseURL 的路由只有 origin 为 DeepSeek 官方域才算官方（修复：名为 `deepseek-*`
 * 的中转/网关路由曾被按 id 前缀误判为官方，腾讯网关的 DeepSeek 全被计成官方渠道）；
 * 直连路由（配置在册、无 baseURL）与路由表查不到的未知名都退回按 provider id
 * 前缀判定——宿主内置的官方直连不经 llm-pi-ai 路由，其 provider 名不在路由表中，
 * 按 unknown 一刀切会把它错杀成三方（回归修复）；配置外的同名网关残留可用
 * `routeAliases` 显式归位到真实通道。
 */
export declare function officialChannelOf(provider: string, ref: SiteRef, officialProviderIds?: ReadonlySet<string>): boolean;
/**
 * 订阅制 provider 匹配器：显式列表（配置覆盖）或判定函数（默认
 * {@link isSubscriptionProviderId}，与订阅卡识别同一正则口径，修复两者不一致）。
 */
export type SubscriptionMatcher = ReadonlySet<string> | ((provider: string) => boolean);
/** 一个 provider 是否走订阅套餐计费（豁免按 token 计价）。 */
export declare function isSubscriptionCall(subscription: SubscriptionMatcher, provider: string): boolean;
/** 一个 provider 路由的站点视图（来自 llm-pi-ai providers 的 baseURL）。 */
export interface ProviderRouteView {
    /** 该路由配置的端点地址；无值 = 直连厂商（非中转站）。 */
    baseURL?: string;
}
/** 仅保留 HTTP(S) origin；非法端点不能作为站点证据。 */
export declare const siteOriginOf: typeof safeSiteOrigin;
/**
 * 把一个 provider 路由归类为站点引用。判定顺序（与路由在 provider 配置里的状态一致）：
 * - 路由存在于当前配置且配了 baseURL → 中转站 `site`（按 origin 归组，同站多 key 合并）；
 * - 路由存在于当前配置但无 baseURL → 厂商直连 `direct`；
 * - 路由不在当前配置里：内置官方直连（`deepseek` / `deepseek-*` 形态，不经 llm-pi-ai
 *   网关）按 `direct` 归位——unknown 一刀切会把官方直连的费用堆进「未知路由」组、
 *   且不算官方渠道（回归修复）；订阅豁免命中的通道（显式 `subscriptionProviders`
 *   配置或判定函数）同样按 `direct` 归位——订阅管理类插件注册的通道不经路由表，
 *   unknown 桶既掩盖归属又按 token 误计费（issue #37 的 grok build）；已知的第三方
 *   插件注册 adapter 通道（{@link KNOWN_ADAPTER_PROVIDERS}，如 workbuddy）同样按
 *   `direct` 归位——支出主体可核实、按模型官方目录价计 Token 成本，unknown 桶会让
 *   费用恒为 0；其余配置外名称保留 unknown（无法核实通道）。
 * @param provider - 会话日志里的 provider 路由名（request/header 的 `config.provider`）。
 * @param routes - 当前 provider 路由视图（来自 llm-pi-ai providers）。
 * @param opts - `subscription`：该调用是否已被订阅豁免判定命中。
 */
export declare function siteRefOf(provider: string, routes: Readonly<Record<string, ProviderRouteView>>, opts?: {
    subscription?: boolean;
}): SiteRef;
/**
 * 站点桶按范围求和（usage_stats 工具的 bySite/relay 口径）：bySite 全量累计；
 * relay 只计中转站桶（`site:<origin>` 键）——`direct:*` 与 `unknown` 不计入，
 * 否则 relay 总额与 all 相同，中转站费用被高估。
 */
export declare function sumSiteBuckets(bySite: Readonly<Record<string, {
    cost: number;
    calls: number;
    input: number;
    output: number;
}>>, range: 'bySite' | 'relay'): {
    cost: number;
    calls: number;
    input: number;
    output: number;
};
/** Aggregation tuning options. */
export interface AggregateOptions {
    resolvePeakSchedule?: () => PeakSchedule;
    resolvePeakHistory?: () => ScheduleHistory;
    /** 订阅制 provider id 列表；缺省按订阅卡同款 id 判定（`isSubscriptionProviderId`）。 */
    subscriptionProviders?: readonly string[];
    /**
     * 订阅判定集合（**引用语义**，优先于 subscriptionProviders）：聚合器直接持有
     * 传入的 Set 实例，调用方可在运行期原地增删——同一路由 id 按量/套餐两用的
     * 厂商（MiniMax：`sk-cp-` 前缀 key 才是 Coding Plan）只能按 key 动态判定；
     * 集合内容变化经 configFingerprint（按内容序列化）自动触发历史行全量重折。
     */
    subscriptionMatcher?: ReadonlySet<string>;
    /** 官方渠道 provider id 列表；缺省按 {@link officialChannelOf} 判定（通道 origin 优先）。 */
    officialProviderIds?: readonly string[];
    /**
     * 历史路由别名（旧路由名 → 当前路由名）：改过名 / 删除过的 provider 路由，
     * 其历史用量原会落「未知路由」桶；配置别名后按目标路由归组（站点、订阅、
     * 官方判定都用别名后的路由名）。
     */
    routeAliases?: Readonly<Record<string, string>>;
    /** 折叠时模型 id → 目录键的用户自定义别名（与 pricing 模块注入的同源）：仅用于
     *  折叠指纹——别名改动必须让历史行失效重折，否则 byModel 新旧 key 并存（issue #91 P2）。 */
    modelKeyAliases?: Readonly<Record<string, string>>;
    /** 每会话折叠缓存的上限（默认 {@link DEFAULT_MAX_CACHE_SESSIONS}）；
     *  超限时按最近使用先后淘汰最久未用的会话，防长期运行内存膨胀。 */
    maxCacheSessions?: number;
    /** 中转站归组来源：返回当前 provider 路由视图（llm-pi-ai providers 的 baseURL）。
     *  每次聚合时调用取最新值；缺省时全部路由按「未知路由」处理（无配置发现）。 */
    resolveRoutes?: () => Readonly<Record<string, ProviderRouteView>> | undefined;
    /** 已注册 adapter 的 provider 集合（宿主 llm 注册表，llm-pi-ai 之外的插件路由，
     *  issue #91）：每次聚合时调用取最新值。这些通道宿主只会把请求发给已注册的
     *  adapter，身份可核实——合成无 baseURL 的路由视图归位 `direct:<provider>` 按
     *  官方目录价计费，不再落「未知路由」记 0；缺省时保持 unknown 口径。 */
    resolveRegisteredProviders?: () => ReadonlySet<string> | undefined;
    /** Host adapters can report positive evidence while the surrounding inventory is incomplete. */
    resolveChannelInventory?: () => {
        routes: Readonly<Record<string, ProviderRouteView>>;
        registered: ReadonlySet<string>;
        settingsComplete: boolean;
        registryComplete: boolean;
    };
    /** 工作区标题解析：给定会话 cwd 返回项目显示标题；undefined = 回退到 cwd 末级目录名
     *  （host 的 workspaceRegistry 为可选依赖，缺失时不注入，行为保持不变）。 */
    resolveWorkspaceTitle?: (cwd: string) => string | undefined;
    /**
     * 会话标题兜底解析：给定会话头（宿主持久层列表元数据）返回宿主侧的会话标题。
     *
     * 只在**日志读不动**的会话上用（宿主拒绝该格式/代际，插件折叠失败）：此时插件
     * 只能吃账本里的旧行，标题会永远停在重命名前的值——宿主自己的投影缓存仍可能
     * 记得这个标题（格式代际边缘的既定能力），用它兜底可让标题跟随工作区
     * （issue #103）。读得动的会话一律以日志为准，本回调不参与。
     */
    resolveSessionTitle?: (header: SessionHeader) => string | undefined;
    /**
     * 会话清理名单（issue #172）：用户移除的会话不进「会话明细」；`excludeFromTotals`
     * 为真时整条折叠不进任何总额桶（总览 / 日趋势 / 模型 / 站点 / 峰谷 / 性能 /
     * 每轮 / 工作区）。`revision` 变化让聚合 TTL 缓存失效，改完马上重算。
     */
    resolveHiddenSessions?: () => {
        ids: ReadonlySet<string>;
        excludeFromTotals: boolean;
        revision: number;
    };
    /** 独立的持久用量账本。启用后，已经成功折叠过的会话即使随后从
     *  sessionPersistence 中永久删除，也会继续计入累计用量。 */
    ledger?: UsageLedgerStore;
    /** 联网搜索请求（`web/deepseek-search-llm-request`，无用量事件）的单次费用
     *  估算（人民币元）；默认 {@link DEFAULT_SEARCH_CALL_ESTIMATE_CNY}，设 0 关闭。 */
    searchCallEstimateCny?: number;
    /**
     * 启动冷phase时长（毫秒，自聚合器创建起算，issue #105）：期间 aggregate()
     * 只出账本轻文档——不 list 会话、不读任何日志，文档带 `staleSnapshot: true`，
     * UI 一加载的轮询不再把「全量折叠」拉进启动关键路径。到点后首个请求（或预热
     * 定时器）照常完整折叠。0 / 缺省 = 不设闸（旧行为：随到随折）。
     */
    deferFoldMs?: number;
}
/** 每会话折叠缓存默认上限：超过则按 LRU 淘汰（P1-6 峰值内存治理）。 */
export declare const DEFAULT_MAX_CACHE_SESSIONS = 400;
/** One model's aggregated usage plus estimated cost in CNY. */
export interface ModelUsage extends SearchCostFields {
    /** Metered calls priced at exactly zero by the catalog in effect at event time. */
    zeroCostCalls?: number;
    /** Unpriced day/model/site cells only. Excludes free calls and separates account tokens. */
    pendingPrice?: {
        scheduled?: Required<TokenUsageBuckets>;
        native?: Required<TokenUsageBuckets>;
    };
    calls: number;
    input: number;
    output: number;
    cacheHit: number;
    cacheMiss: number;
    /**
     * 显式缓存写入 token（部分厂商单独计价的 cache creation）——已包含在
     * `cacheMiss` 内，单列供结构展示；旧快照缺失。
     */
    cacheWrite?: number;
    cost: number;
    /** 输出中的 reasoning（思考）token；已包含在 `output` 内，单列用于结构展示。 */
    reasoning: number;
    /** 该模型本次统计的所有调用是否都走订阅通道（coding/token plan）；混合通道不置位。 */
    plan?: boolean;
    /** 模型 × 日期 × 站点格混有订阅和其他调用时，记录可确认的订阅次数。 */
    planCalls?: number;
    /** 走官方渠道的调用数（DeepSeek 官方直连；其余为三方）。 */
    officialCalls: number;
    /** 走官方渠道的费用（CNY）；三方费用 = cost - officialCost。 */
    officialCost: number;
    /** 仅模型×日×站点三维格携带：订阅调用按实际时刻分出的峰/谷 token 桶，供基准折算对照。 */
    planTierTokens?: PlanTierTokens;
    /**
     * 联网搜索辅助请求的估算调用数（`web/deepseek-search-llm-request`，日志只有
     * 请求无用量事件）；已按每次 `searchCallEstimateCny` 估算计入 `cost`，不计
     * token。旧快照缺失。
     */
    searchCalls?: number;
}
/** Zeroed usage accumulator. */
export declare function emptyUsage(): ModelUsage;
/**
 * Fold one token usage event into an accumulator and re-price its cost.
 * The stats `input` is the TOTAL prompt tokens (cacheHit + cacheMiss), so the
 * miss bucket is uncached input plus cache writes.
 * @param acc - the accumulator to mutate.
 * @param usage - the provider-reported usage of one call.
 * @param key - the billing-catalog key this call belongs to.
 * @param subscription - whether the call went through a subscription plan; such calls never cost money.
 * @param timeMs - the call's wall-clock time (epoch ms); drives peak/off-peak pricing.
 * @param official - whether the call went through the official DeepSeek channel (vs a third-party relay).
 * @param pricedCost - 调用方预算好的本次费用（同一条消息折叠进多个桶时计价结果相同，
 *   逐桶重算会让最热路径付出 N 倍常数）；提供时跳过内部的计价闸门与计算，
 *   调用方保证其已按 `!subscription && isPriced(key)` 判定。
 * @param unverifiedChannel - 本次调用是否来自未知通道（配置外 provider）。未知通道的
 *   支出主体无法核实，费用一律记 0（token 照常统计，issue #82）。
 */
export declare function foldUsage(acc: ModelUsage, usage: TokenUsage, key: string, subscription: boolean, timeMs: number, official?: boolean, pricedCost?: number, unverifiedChannel?: boolean): void;
/**
 * 联网搜索辅助请求的单次费用估算默认值（人民币元）。DeepSeek 官方对搜索请求
 * （web_search 服务端工具注入上下文）照常计费，实测每次约 0.01~0.03 元，取中值；
 * 部署可在插件配置 `searchCallEstimateCny` 覆盖（设 0 关闭估算）。
 */
export declare const DEFAULT_SEARCH_CALL_ESTIMATE_CNY = 0.02;
/**
 * Fold one auxiliary web-search LLM request (issue #15) into an accumulator.
 * 这类事件只记辅助请求，无响应用量与付款账户信息，token
 * 不可知：按「每次估值」计入费用并单独累计 `searchCalls`，不产生 token 维度。
 * @param acc - the accumulator to mutate.
 * @param estimateCny - per-call cost estimate in CNY; 0 disables the estimate.
 */
export declare function foldSearchCall(acc: ModelUsage, estimateCny: number): void;
/** Local-time date stamp (the host runs in the user's timezone). */
export declare function dayStamp(time: number): string;
/** Local-time hour stamp `YYYY-MM-DDTHH` — the performance series bucket key. */
export declare function hourStamp(time: number): string;
/**
 * 宿主进程的 IANA 时区名与 UTC 偏移，供面板标注「天按哪个时区切分」。
 * `getTimezoneOffset` 是 UTC 以西的分钟数，符号与日常写法相反，故取反。
 * @returns `{ name, offset }`，如 `{ name: "Asia/Shanghai", offset: "UTC+08:00" }`。
 */
export declare function hostTimeZone(now?: Date): {
    name: string;
    offset: string;
};
/** cwd 未知时工作区聚合的占位名（UI 显示 em dash，保持语言无关）。 */
export declare const UNKNOWN_WORKSPACE_NAME = "\u2014";
/** 工作区名：取 cwd 的末级目录名；无 cwd 时返回 {@link UNKNOWN_WORKSPACE_NAME}。 */
export declare function workspaceNameOf(cwd: string | undefined): string;
/** readFrom 返回的后缀切片：与宿主 0.1.2 的 SessionEventSuffix 同构，本地结构声明。 */
export interface UsageEventSuffix {
    readonly meta: SessionHeader;
    readonly inheritedEventCount: SessionLogOffsetT;
    readonly fromSeq: SessionLogOffsetT;
    readonly events: readonly SessionEvent[];
}
/**
 * The persistence surface the aggregate reads: enough of the host
 * `SessionPersistence` to list sessions and read each log once. Declared
 * structurally (not via `Pick` off a host package) so the same bundle type
 * checks against every host generation. Two optional invalidation-stamp
 * sources, checked in order: `stampOf` (host 0.1.3+: the persistence
 * revision token, exposed by the host-shape adapter) then `locate` (host
 * 0.1.2: artifact mtime + size). Neither present means every round re-folds.
 */
export interface UsagePersistence {
    list(): Promise<readonly SessionHeader[]>;
    readFrom(id: SessionId, fromSeq: SessionLogOffsetT): Promise<UsageEventSuffix>;
    locate?(meta: SessionHeader): {
        path: string;
    } | undefined;
    stampOf?(id: SessionId): Promise<string | null>;
}
/** The usage-stats document served to the billing dashboard. */
export interface UsageStatsDocument {
    peakSchedule?: PeakSchedule;
    version: number;
    updatedAt: number;
    source: 'session-logs';
    /** 宿主进程时区（IANA 名 + UTC 偏移）：天按此切分，面板据此标注。 */
    timezone?: {
        name: string;
        offset: string;
    };
    total: ModelUsage;
    byModel: Record<string, ModelUsage>;
    byDay: Record<string, ModelUsage>;
    /** 模型 × 日期 二维统计：趋势图按模型堆叠的输入（[date][modelKey]）。 */
    byDayModels: Record<string, Record<string, ModelUsage>>;
    /**
     * 模型 × 日期 × 站点 三维统计（[date][modelKey][siteKey]）：供「按 origin 绑定
     * 自定义价」的显示层重估（issue #16）——只有这个维度能知道「某模型从某中转站
     * 消耗了多少 token」。旧算法快照缺失。
     */
    byDayModelsSite?: Record<string, Record<string, Record<string, ModelUsage>>>;
    /**
     * 峰谷分桶（真实判档）：折叠时逐调用按 `tierAt(event.time)` 归入高峰/低谷桶，
     * 峰谷占比与「挪谷省钱」据此展示，不再按比例估算。旧快照可能缺失。
     */
    byTier?: {
        peak: ModelUsage;
        offPeak: ModelUsage;
    };
    /** 工具调用次数排行（键 = 工具名，按调用数倒序）；token 无法按工具归因，仅计次。旧快照可能缺失。 */
    byTool?: Record<string, number>;
    /** 会话明细：按费用倒序，封顶 {@link SESSION_ROW_LIMIT} 行；旧快照可能缺失。 */
    bySession: SessionUsageRow[];
    /**
     * 会话总数（未封顶）：`bySession` 只带花费前 {@link SESSION_ROW_LIMIT} 行，
     * 真实总数此前从未下发——会话数超过封顶时面板只能说「共 100 个会话」，是错的。
     * 旧快照缺该字段，客户端回退按明细行数。
     */
    bySessionTotal?: number;
    /** 每轮费用明细：按起始时间倒序，封顶 {@link TURN_ROW_LIMIT} 行；旧快照可能缺失。 */
    byTurn?: TurnUsageRow[];
    /** 工作区聚合：按 cwd 末级目录归并，按费用倒序；旧快照可能缺失。 */
    byWorkspace?: WorkspaceUsageRow[];
    /**
     * 中转站归组：按 provider 路由归类到站点（有 baseURL 按 origin 归组）、直连、未知路由；
     * key 为 {@link siteBucketKey} 的稳定值（`site:<origin>` / `direct:<provider>` / `unknown`）。
     * 旧快照可能缺失。
     */
    channelStatus?: HistoricalChannelStatus;
    bySite?: Record<string, ModelUsage>;
    /**
     * 按角色费用归因（人民币元）：助手输出成本为实测计价；输入成本按会话内
     * 用户消息 / 工具结果的文本长度占比启发式摊分（日志无角色级 token 实测，
     * 属估算口径，UI 需标注）。旧快照可能缺失。
     */
    byRole?: RoleCost;
    /** 不可计价的模型 id（未收录 / 无价，费用按 0 计）；供面板提示用户自查与反馈。 */
    unpricedModels?: readonly string[];
    /** 联网搜索请求的单次费用估算（人民币元，配置回显）；0 或缺省 = 未启用估算。 */
    searchCallEstimateCny?: number;
    /**
     * 性能指标（TTFT / 生成速度 / 总延迟）按模型与按小时聚合；旧快照可能缺失。
     * 口径：TTFT = request/header → 首个内容 chunk；生成速度 = 输出 token ÷ 生成时长；
     * 总延迟 = request/header → assistant/message。工具续写步骤无独立请求头，
     * 以 step/start 为起点估算并计 estimated。
     */
    perf?: PerfStats;
    /** 只存在于账本、且缺 foldVersion 的旧会话数；无旧行时省略。 */
    staleLedgerSessions?: number;
    /** 本轮未完整计入的会话数（新失败 + 负缓存命中，跨轮次稳定；有账本旧行的按存档计入最近可用点）；无失败时省略。 */
    unreadableSessions?: number;
    /** 未统计中因会话格式拒读（SessionFormatUnsupportedError）的子集；无格式拒读时省略。 */
    unreadableFormatSessions?: number;
    /** 未统计中无任何账本存档、完全未计入的子集（区别于有存档按最近可用点计入的）；无存档缺失时省略。 */
    unreadableNoLedgerSessions?: number;
    /**
     * 冷phase轻文档标记（issue #105）：本档全部出自账本存档、未读任何会话日志
     * （启动后 replayDelayMs 内的请求）。客户端复用既有「数据滞后」横幅呈现
     * （issue #103 加的 staleSnapshot 通道，此前无生产方），零新增客户端体积。
     */
    staleSnapshot?: boolean;
    /**
     * 会话列表整体读不到时的降级原因（issue #119）：目录里有读不了/对不上的
     * 日志、宿主后端临时故障等。此时本档数字全部出自持久账本（可能是空），
     * 客户端据此显示「读取失败」，而不是把空账本当成「没有用量」。
     */
    sessionListError?: string;
}
/** 按角色费用归因：user / tool 为输入成本的启发式摊分，assistant 为输出成本实测。 */
export interface RoleCost {
    user: number;
    assistant: number;
    tool: number;
}
/**
 * 性能指标（TTFT / 生成速度 / 总延迟）：按模型与按小时聚合，供「性能」面板渲染。
 * 旧快照（无 perf 字段）缺失时客户端按无数据兜底。
 */
export interface PerfStats {
    /** 按模型聚合（键 = 计费目录键；未收录模型原样保留）。 */
    byModel: Record<string, ModelPerf>;
    /** 按小时×模型聚合（外键 = {@link hourStamp}，内键 = 模型目录键；北京时间）。 */
    byHourModel: Record<string, Record<string, HourModelPerf>>;
}
/** 一个模型的性能统计：首字延时均值 / P50 / P90、生成速度均值、总延迟均值。 */
export interface ModelPerf {
    /** 有效性能样本数（有可测 TTFT 的调用；不含损毁样本）。 */
    samples: number;
    /** 平均首字延时（毫秒）。 */
    ttftAvg: number;
    /** 首字延时 P50（毫秒）。 */
    ttftP50: number;
    /** 首字延时 P90（毫秒）。 */
    ttftP90: number;
    /** 首字延时最大值（毫秒）；定位偶发慢响应。 */
    ttftMax: number;
    /** 首字延时尖峰样本数（> 10s）；定位服务端抖动。 */
    ttftSpikes: number;
    /** 平均生成速度（tokens/s）；生成了有效输出且时长可测时存在。 */
    tpsAvg?: number;
    /** 平均总延迟（首次请求 → 响应完成，毫秒）。 */
    latencyAvg: number;
    /** 以 step/start 估算的样本数（工具续写步骤无独立 request/header）。 */
    estimatedSamples: number;
}
/** 一个小时单模型的性能统计（外键 = {@link hourStamp}，内键 = 模型目录键）。 */
export interface HourModelPerf {
    samples: number;
    ttftAvg: number;
    /** 平均生成速度（tokens/s）；该小时该模型无可测生成窗口时缺失。 */
    tpsAvg?: number;
}
/** 会话明细行：仪表盘「会话明细」面板的数据源。 */
export interface SessionUsageRow {
    /** 会话 id（字符串形式）。 */
    id: string;
    /** 日志里最新的 session/title 文本；无标题事件时缺失。 */
    title?: string;
    /** 会话创建时的工作目录（项目路径）；未知时缺失。 */
    cwd?: string;
    /**
     * 直接父会话 id（仅子智能体会话携带）：宿主 header 的 `origin: "subagent"`
     * 会话经 parentSession 指向委派它的对话。fork/resume 的种子血缘
     * （isSeeded）不满足子智能体门，不带本字段。旧宿主 header 无标记，
     * 按顶层会话处理。
     */
    parentId?: string;
    /** 全部后代子会话的费用合计（人民币元，多级委派整链递归）；无后代或后代全免费时缺失。 */
    subCost?: number;
    /** 全部后代子会话的调用数；无后代时缺失。 */
    subCalls?: number;
    calls: number;
    cost: number;
    /** 最后一个事件的时间戳（毫秒）。 */
    lastActive: number;
    /** 数据来自旧算法折叠的持久账本行（日志已删/不可读，无法重算）；UI 据此标注置信度。 */
    stale?: boolean;
}
/**
 * 从会话 header 提取子智能体归并标记（直接父会话 id）：`origin: "subagent"`
 * （宿主的产品分类）或 `delegationDepth > 0`（持久化委派深度）任一命中即视为
 * 子会话。子会话但 header 无 parentSession（异常数据）返回 undefined——无法
 * 归位就按顶层会话处理，保守不标。导出供测试。
 */
export declare function subParentOf(meta: SessionHeader): string | undefined;
/**
 * 给会话行补后代合计（subCost/subCalls）：按 parentId 建子索引，对每行递归
 * 汇总全部后代子会话（多级委派整链计入根对话）。纯展示层归因——不改任何
 * 总额桶（子会话费用本就在 total/byDay/byModel 里，行级只是拆出来给人看）。
 * 环引用（异常数据）按 visited 跳过，不死循环。原地修改传入行。导出供测试。
 */
export declare function foldSubagentFamilies(rows: SessionUsageRow[]): void;
/** 每轮费用明细行：仪表盘「每轮费用」图的数据源。 */
export interface TurnUsageRow {
    unpricedSource?: string | null;
    scheduleSource?: string;
    scheduleTier?: 'peak' | 'offPeak';
    /** 会话 id（字符串形式）：不同会话的轮次号相互独立，展示时需区分。 */
    sessionId: string;
    /** 会话内轮次号。 */
    turn: number;
    /** 归因模型 key（计费目录键；未收录原样保留）。 */
    model: string;
    input: number;
    output: number;
    cacheHit: number;
    cacheMiss: number;
    /** 该轮成本（人民币元，按调用时刻精确判高峰/空闲档）。 */
    cost: number;
    /** 轮起始时刻（毫秒）。 */
    startedAt: number;
    /** 轮结束时刻（毫秒）；未结束轮缺失。 */
    endedAt?: number;
    /** 订阅通道桶 key（如 `site:https://opencode.ai` / `direct:opencode-go`；cost === 0 时代表订阅轮）。 */
    planSite?: string;
}
/** 会话内折叠的每轮行（不含 sessionId，合并时补齐）。 */
type SessionTurnRow = Omit<TurnUsageRow, 'sessionId'>;
/** 工作区聚合行：按会话 cwd 的末级目录归并。 */
export interface WorkspaceUsageRow {
    /** 目录末级名；cwd 未知的会话归入「未命名」。 */
    name: string;
    calls: number;
    cost: number;
    input: number;
    output: number;
    /** 该工作区最近一次活跃时刻（毫秒）。 */
    lastActive: number;
}
/** 会话明细行的响应封顶：控制 payload 体积，重度用户的完整长尾不逐行下发。 */
export declare const SESSION_ROW_LIMIT = 100;
/** 每轮费用行的响应封顶：同样控制 payload 体积。 */
export declare const TURN_ROW_LIMIT = 200;
/**
 * 单会话用量切片（issue #157）：与聚合文档**同形**的 total / byModel / byDay /
 * byDayModels（+ 可选 byDayModelsSite）桶，但只装一个会话（或一族会话）的用量。
 *
 * 为什么需要它：聚合发生在宿主进程、按内置目录计价，用户在设置里填的自定义单价
 * 只存在浏览器 localStorage——客户端拿到 token 桶才能按用户价重估。聚合文档里只有
 * day×model 维度带桶，会话 / 每轮明细只带宿主算好的 cost；而 `bySession` 按费用
 * 倒序只下发前 {@link SESSION_ROW_LIMIT} 行，纯自定义价模型的会话在宿主侧费用为
 * 0、排在末尾，会话数一多连行都被挤掉。切片按会话 id 现取，不受封顶影响；客户端
 * 把它直接喂给 `recostWithUserPrices`（与仪表盘同一个重估函数，不另写一套）。
 */
export interface UsageSlice {
    total: ModelUsage;
    byModel: Record<string, ModelUsage>;
    byDay: Record<string, ModelUsage>;
    byDayModels: Record<string, Record<string, ModelUsage>>;
    /** 三维桶（按 origin 绑定自定义价的数据源）；1.0.10 前的账本行没有，此时缺省。 */
    byDayModelsSite?: Record<string, Record<string, Record<string, ModelUsage>>>;
}
/** 一个会话的用量切片：`own` 是本体，`family` 是全部后代子会话合计。 */
export interface SessionUsageSlice {
    own: UsageSlice;
    /** 全部后代子会话合计（多级委派整链）；无后代调用时缺省。 */
    family?: UsageSlice;
}
/** 一轮聚合里的一个会话条目：折叠结果 + 归并标记（子智能体归到哪个父会话）。 */
interface FoldedSession {
    id: string;
    cwd?: string;
    /** 直接父会话 id（仅子智能体会话携带）。 */
    subOf?: string;
    fold: SessionFold;
    staleLedger?: true;
}
/**
 * 把若干会话折叠合成一份用量切片：合并规则与聚合文档逐条一致（`plan` 与格级
 * `planCalls` 共用同一对记录函数）。导出供测试：纯函数。
 * @param folds - 参与合计的会话折叠。
 * @returns 与聚合文档同形的切片。
 */
export declare function usageSliceOf(folds: readonly SessionFold[]): UsageSlice;
/**
 * 从一轮聚合的会话条目里取一个会话及其全部后代（多级委派整链）。
 * 归并规则与 {@link foldSubagentFamilies} 一致：按 `subOf` 建子索引，环引用
 * （异常数据）按 visited 跳过。导出供测试：纯函数。
 * @param sessions - 最近一轮聚合的全部会话条目。
 * @param sessionId - 目标会话 id。
 * @returns 本体与其后代；目标不在条目里时 undefined。
 */
export declare function sessionFamilyOf(sessions: readonly FoldedSession[], sessionId: string): {
    own: FoldedSession;
    family: FoldedSession[];
} | undefined;
/** 聚合文档的短 TTL（毫秒）：合并密集轮询，TTL 内直接复用上次的合并结果。 */
export declare const AGGREGATE_TTL_MS = 5000;
/** 账本落盘节流间隔（毫秒）：保存是 O(会话数) 的全量序列化+原子重写，重度用户
 *  上万会话时单次即秒级 CPU，每轮聚合都写会周期性白占宿主事件循环。首次保存
 *  不受节流（冷启动全量折叠的成果要立即落盘），节流窗口内的改动由 flush 兜底。 */
export declare const LEDGER_SAVE_INTERVAL_MS = 60000;
/** TTFT 尖峰阈值（毫秒）：超过计为一次尖峰样本，用于定位服务端抖动。 */
export declare const PERF_SPIKE_MS = 10000;
/** 单步性能样本（foldSession 的折叠产物；跨会话合并时按模型/小时再聚合）。 */
export interface PerfSample {
    /** 计费目录键（模型；未收录模型原样保留）。 */
    model: string;
    /** 北京时间小时戳（{@link hourStamp}）——性能曲线的时间桶键。 */
    hour: string;
    /** 首字延时（毫秒）；无效样本（超出 sane 上限）不入样本集。 */
    ttftMs: number;
    /** 生成速度（tokens/s）；无有效生成窗口或无输出时缺失。 */
    tps?: number;
    /** 总延迟（首次请求 → 响应完成，毫秒）；只测到内容但完成时刻优先于起点时缺失。 */
    latencyMs?: number;
    /** 无独立 request/header，以 step/start 起算（工具续写步骤）。 */
    estimated: boolean;
}
/**
 * 会话级性能摘要（per model）：账本持久化形态——替代逐样本持久化，体积
 * O(模型数) 而非 O(样本数)。计数/求和/极值精确合并；分位数（P50/P90）
 * 在跨会话合并时按样本数加权（展示级近似）。进程内折叠的会话仍保留
 * 完整样本（doc 生成走精确插值），仅账本恢复行以摘要参与聚合。
 */
export interface PerfModelDigest {
    /** 样本数。 */
    samples: number;
    ttftSum: number;
    ttftMax: number;
    ttftSpikes: number;
    ttftP50: number;
    ttftP90: number;
    /** 有可测生成速度的样本数。 */
    tpsCount: number;
    tpsSum: number;
    /** 有可测总延迟的样本数。 */
    latencyCount: number;
    latencySum: number;
    /** 以 step/start 估算的样本数。 */
    estimated: number;
}
/** 会话级 小时×模型 性能摘要（只用均值，合并无损）。 */
export interface PerfHourDigest {
    samples: number;
    ttftSum: number;
    tpsCount: number;
    tpsSum: number;
}
/** One persisted session's folded usage plus drill-down metadata. */
export interface SessionFold {
    total: ModelUsage;
    byModel: Map<string, ModelUsage>;
    byDay: Map<string, ModelUsage>;
    byDayModels: Map<string, Map<string, ModelUsage>>;
    /** 模型×日期×站点三维（issue #16）：供按 origin 绑定自定义价的显示层重估。 */
    byDayModelsSite: Map<string, Map<string, Map<string, ModelUsage>>>;
    /** 峰谷分桶：折叠时按调用时刻精确判档（tierAt），键 = 'peak' / 'offPeak'。 */
    byTier: Map<string, ModelUsage>;
    /** 工具调用次数（键 = 工具名；tool-call-delta 首见计数）。 */
    byTool: Map<string, number>;
    /** 中转站归组：按 provider 路由归类到站点/直连/未知路由（key = {@link siteBucketKey}）。 */
    bySite: Map<string, ModelUsage>;
    /** 不可计价模型 id（未收录/无价，且非订阅）集合；跨会话合并后输出给面板提示。 */
    unpricedModels: Set<string>;
    /** 每个模型 key 在本会话内走订阅通道的调用数（合并时跨会话累加判定 plan）。 */
    planCalls: Map<string, number>;
    /** 三维格（日期×模型×站点）各自的订阅调用数，键 = {@link planSiteKey}：
     *  provider 视图的行 plan 按本格判定，不再借模型全局口径（混通道模型会把
     *  本格全订阅的行判成无标记）。 */
    planSiteCalls: Map<string, number>;
    /** 每轮费用明细（按轮次号升序，不含 sessionId）；sessionId 在合并时补齐。 */
    turns: SessionTurnRow[];
    /** 性能样本（有可测 TTFT 的调用，按事件次序折叠）；仅进程内折叠产生，
     *  账本恢复行恒为空（其性能在 {@link SessionFold.perfDigest} 里）。 */
    perf: PerfSample[];
    /** 账本恢复行的模型级性能摘要；进程内折叠恒为空（序列化时从样本构建）。 */
    perfDigest: Map<string, PerfModelDigest>;
    /** 账本恢复行的小时×模型性能摘要；进程内折叠恒为空。 */
    perfHourDigest: Map<string, Map<string, PerfHourDigest>>;
    /** 角色归因中间量：消息文本长度（user/tool）与输入/输出成本实测拆分。 */
    roles: RoleFold;
    /** 日志里最新的 session/title 文本（无标题事件时 undefined）。 */
    title?: string;
    /** 最后一个事件的时间戳（毫秒）；空日志为 0。 */
    lastActive: number;
}
/** 角色归因的会话级中间量：字符占比用于把输入成本摊到 user/tool。 */
interface RoleFold {
    userChars: number;
    toolChars: number;
    /** 输入侧成本（缓存命中 + 未命中 + 缓存写入，人民币元）。 */
    inputCost: number;
    /** 输出侧成本（人民币元）。 */
    outputCost: number;
}
/** JSON-safe form of one session fold, used by the durable usage ledger. */
export interface SerializedSessionFold {
    total: ModelUsage;
    byModel: Record<string, ModelUsage>;
    byDay: Record<string, ModelUsage>;
    byDayModels: Record<string, Record<string, ModelUsage>>;
    /** 会话标题（session/title 事件的最新文本）；1.0.30 前的账本行不持久化它，缺失回退 id。 */
    title?: string;
    /** 1.0.10（issue #16）新增；模型×日期×站点三维，旧账本行缺失（合并按空处理）。 */
    byDayModelsSite?: Record<string, Record<string, Record<string, ModelUsage>>>;
    /** 1.0.8 起新增；旧账本行缺失（合并时按空处理，不触发重折算）。 */
    byTier?: Record<string, ModelUsage>;
    byTool?: Record<string, number>;
    bySite: Record<string, ModelUsage>;
    unpricedModels: string[];
    planCalls: Record<string, number>;
    /** 三维格订阅计数；旧账本行缺失（合并按空处理，格级 plan 保守不置位）。 */
    planSiteCalls?: Record<string, number>;
    turns: SessionTurnRow[];
    /** v16 起以摘要持久化性能（体积 O(模型数) 而非 O(样本数)）；旧行的
     *  `perf` 逐样本数组由加载边界迁移转换为摘要。 */
    perfDigest: Record<string, PerfModelDigest>;
    /** 小时×模型摘要（键 = {@link hourStamp}）；同上由迁移补齐。 */
    perfHourDigest: Record<string, Record<string, PerfHourDigest>>;
    roles: RoleFold;
    lastActive: number;
}
/** One independently retained session in the durable usage ledger. */
export interface UsageLedgerSession {
    id: string;
    cwd?: string;
    /**
     * 子智能体归并标记（直接父会话 id）：仅宿主 header 带 `origin: "subagent"`
     * 的会话行携带。日志已删、只剩账本行时仍能归位到父对话；缺失 = 顶层会话
     * （含 fork/resume 血缘）。可选字段，旧账本行缺失按顶层处理，无需迁移。
     */
    subOf?: string;
    /** Stable log stamp (mtime + size) when the persistence backend exposes it. */
    stamp?: string;
    /**
     * 折叠该行时的算法版本（{@link FOLD_VERSION}）。缺失 = 1.0.6 及更早写入的
     * 旧算法行（加载边界由迁移统一回填为 1）。
     */
    foldVersion?: number;
    /**
     * 折叠该行时的聚合配置指纹（{@link configFingerprint}）。缺失 = 1.0.32 及
     * 更早写入的行（配置不参与复用判定）；与当前指纹不一致的行不复用、全量重折。
     */
    fingerprint?: string;
    /** Last seq covered by the row, to avoid applying old endpoint evidence to later calls. */
    lastSeq?: number;
    /** Prior endpoint used only to recover pricing of an already-folded log prefix. */
    brokenPricing?: BrokenPricing;
    /** Schedule prefix through this fold's latest event. */
    scheduleFingerprint?: string;
    /**
     * 该行最近一次折叠落盘的时刻（epoch 毫秒）。多实例共享同一账本文件时，
     * save 侧按它做行级合并（后折覆盖先折），防止整份覆盖式落盘丢掉另一实例
     * 刚写入的行；缺失 = 合并语义引入前的旧行，视为最旧。
     */
    foldedAt?: number;
    fold: SerializedSessionFold;
}
/** On-disk durable usage ledger. Versioned independently from the dashboard document. */
export interface UsageLedgerDocument {
    version: 1;
    updatedAt: number;
    sessions: UsageLedgerSession[];
    /** 已应用的一次性配置迁移 id 列表（随文档落盘；缺省 = 尚未跑过任何迁移）。 */
    appliedMigrations?: string[];
    /**
     * 拒读会话负缓存（issue #105）：读失败（含格式拒读）会话的失败时 stamp。落盘
     * 后重启不再重读——宿主对读不动的日志要解压解析到拒绝点才抛错，单条数百 ms、
     * 老用户上百条时是每次启动的固定大头（负缓存此前只在内存，重启即失）。stamp
     * 变化（日志被改写/追加）后照常失效重试；会话消失由 seen 清理兜底。
     */
    refused?: UsageLedgerRefusal[];
}
/** 账本里的一条拒读记录：会话 id + 失败时的失效键 + 是否格式拒读（计数细分用）。 */
export interface UsageLedgerRefusal {
    id: string;
    stamp: string;
    format: boolean;
}
/**
 * 多实例账本合并（自审计延期项：save 路径 last-writer-wins 丢写）：同一
 * DSH_HOME 下多个宿主实例各自持有内存账本，整份覆盖式落盘会让后写者抹掉
 * 先写者刚保存的行。本进程要落的文档与磁盘现存文档按会话 id 行级合并：
 * 双方都有的行按「谁更新谁胜」，仅磁盘有的行（他实例写入、本进程内存没有）
 * 原样保留——账本行从不按 seen 剪除（见 aggregateOnce 尾部注释），合并不会
 * 复活已删会话。合并只发生在落盘边界：跨实例的即时可见性仍靠重启重载，
 * 此处保证的是磁盘上不丢数据（最终一致）。
 * @param document - 本进程刚聚合出的完整账本文档。
 * @param existing - 磁盘上现存（他实例可能写入过）的账本文档。
 * @returns 合并后的文档（sessions 行序：incoming 在前、existing 独有行按原序追加）。
 */
export declare function mergeUsageLedgerDocuments(document: UsageLedgerDocument, existing: UsageLedgerDocument): UsageLedgerDocument;
/**
 * 折叠算法版本：归账语义变化时递增。v1 = 按 request/header 归账（稀疏 header 把
 * 两次 header 之间的用量串到上一个模型，订阅模型首当其冲，issue #14）；v2 =
 * `assistant/message` 自带 source 归账（1.0.7 起）；v3 = 联网搜索请求按次估算
 * 计费（issue #15，1.0.9 起）；v4 = 模型×日期×站点三维桶（issue #16，按 origin
 * 绑定自定义价的显示层重估）——旧行缺该维度，按无 origin 价处理；v5 = 峰谷
 * 时代之前（2026-08-16T16:00Z）的 DeepSeek 事件按当时基础价计费（v4 把全部
 * 历史套现行峰/谷档价，高估约 50%）；v6 = v1 峰谷窗口（至 2026-08-22T16:00Z）
 * 的周末不豁免峰时（v5 错套现行周末全谷规则，低估该窗口周六日的峰时费用）；
 * v7 = fork 种子边界改用持久化 `SessionHeader.seedLength`（v6 及更早扫描最后一个
 * `session/end-seed`，resume 续写后继续对话时把本会话历史段误判为种子丢弃，
 * 会话费用只剩最近一段，issue #29）。
 * 持久账本行据此区分新旧算法：日志已删/不可读而只能沿用旧行时，UI 标注置信度提示。
 */
export declare const FOLD_VERSION = 27;
/** 账本里拒读记录的条数上限：防异常环境（大量损坏日志）把账本撑爆；
 *  超限按 Map 插入序保留前 N 条（最早发现的先留，stamp 失效的自然被清理让位）。 */
export declare const LEDGER_REFUSED_CAP = 500;
/**
 * 一次性账本迁移：id 唯一，apply 在加载边界对原始文档执行，已应用过的跳过。
 * 未来账本/schema 字段变更（重命名、拆桶、语义调整）时，在此追加一条迁移并
 * bump {@link UsageLedgerDocument.version}；引擎保证幂等，重启不会重复执行。
 * 可选字段的向后兼容回填（如 foldVersion）不 bump version：旧版本插件仍能读新文件。
 */
export interface LedgerMigration {
    id: string;
    /** 对原始文档执行就地变更；返回是否产生了需要落盘的实际修改。 */
    apply(document: UsageLedgerDocument): boolean;
}
/**
 * 账本迁移注册表。首条迁移给 1.0.6 及更早的行回填 foldVersion = 1（它们全部出自
 * header 归因算法）；perf 摘要化迁移把 v15 及更早行的逐样本 `perf` 数组转换为
 * `perfDigest`/`perfHourDigest` 摘要（日志已删的行不再被重折，迁移是它们唯一的
 * 收缩机会）；此后新写入的行总带当前 {@link FOLD_VERSION} 与摘要形态。
 */
export declare const LEDGER_MIGRATIONS: readonly LedgerMigration[];
/**
 * 在加载边界对账本文档应用未执行的迁移，并记录已应用 id 供写回。
 * @param document - 从持久化读出的原始账本文档。
 * @param migrations - 待执行的迁移注册表；缺省用模块级 {@link LEDGER_MIGRATIONS}。
 * @returns 是否发生了需要重新落盘的修改。
 */
export declare function runLedgerMigrations(document: UsageLedgerDocument, migrations?: readonly LedgerMigration[]): boolean;
/** Storage seam for the durable ledger; the host supplies an atomic file implementation. */
export interface UsageLedgerStore {
    load(): Promise<unknown | undefined>;
    save(document: UsageLedgerDocument): Promise<void>;
}
/** @internal Restore a JSON-safe ledger fold into the in-memory Map/Set representation. */
export declare function deserializeFold(row: UsageLedgerSession): SessionFold;
/**
 * 兜底账本行的模型键归一与按日补价（issue #127）。
 *
 * 日志已删的会话只剩账本行：行内各模型桶的键是**落盘当时的原始 model id**
 * （如 `cn:deepseek-v4.1-flash`），此前既不归一化（与已归一的 `flash` 分成两行
 * 同名模型），也不重新计价（落盘时未收录的模型恒记 0 费 → 概览仍弹「未收录
 * 计价」、账单少算这笔钱）。报告者实测：同一中转通道下两行同名
 * DeepSeek V4.1 Flash，token 数完全一致——同一批数据被拆成两个 byModel 键。
 *
 * 本函数做两件事：
 *
 * 1. **键归一**：按 {@link resolveCatalogKey} 把各模型桶的键归到目录键，同键合并
 *    （含模型×日、模型×日×通道、订阅计数与性能摘要各桶）。归一后账单只剩一行，
 *    客户端 {@link modelOf} 的显示名也不会再撞车。
 * 2. **按日补价**：落盘时未收录、而当前目录已收录的模型，用账本里现成的 token
 *    桶按目录价补算费用——日志已删就没有请求级时间戳，只能按自然日取峰/谷两个
 *    探针时刻后按 {@link DEFAULT_PEAK_SHARE} 混合（与客户端「目录价预估」同一
 *    口径）；价格时代分段（峰谷时代 / flash 调价分界）与促销窗口仍按该时刻判定，
 *    不套现行价重算历史。
 * 3. **订阅格回填**：仅当历史账本行缺少 `planTierTokens` 且会话自身 `byTier` 有实测
 *    占比（非 latency 模型）时，按整会话 `byTier` 占比补回 `planTierTokens` 并标记
 *    `source: 'session-ratio'`；对免费订阅轮在同日同模型仅单一订阅通道时补齐 `planSite`。
 *
 * 只补「落盘时未收录」的那部分：落盘时已计价的用量其费用原样保留（历史事件按
 * 事件发生时刻的官方规则计价，不能被按日估算覆盖）；订阅通道的调用恒免费，
 * 不在未收录集合里，因此不会被补价。
 *
 * @param fold - 从账本行反序列化出的折叠（不得原地修改）。
 * @param officialProviderIds - 官方直连 provider 名单（决定官方/三方拆分）。
 * @returns 归一并补价后的折叠；无需改动时原样返回。
 */
export declare function reconcileLedgerFold(fold: SessionFold, officialProviderIds: ReadonlySet<string> | undefined, schedule?: PeakIndex, fingerprint?: string): SessionFold;
/**
 * 消息文本长度：user/tool 角色分摊输入成本的启发式依据。字符串内容取其
 * 长度；内容块数组累计文本块长度；其余形状按 0 计（durable 边界收窄）。
 */
export declare function messageTextLength(message: unknown): number;
/**
 * Fold one session's events into a {@link SessionFold}. 每个 LLM 调用归属到
 * 其 `assistant/message` 自带 `message.source` 记录的模型（agent-loop 落盘时从
 * 当次请求复制，每个调用一条，不依赖稀疏的 request/header）；source 缺失时
 * 兜底到最近一次 request/header 的状态。同时提取最新会话标题、最后活跃时间，
 * 并按轮次折叠每轮费用明细（turn/start → turn/end；调用按 (turn) 归组）。
 * @param events - the session's persisted events in log order.
 * @param subscriptionProviders - 订阅套餐匹配器（显式集合或判定函数）。
 * @param officialProviderIds - provider ids treated as the official DeepSeek channel
 *   (default: channel-origin based via {@link officialChannelOf}). Others count as third-party.
 * @param routes - 当前 provider 路由视图（中转站归组）。
 * @param searchCallEstimateCny - 联网搜索请求的单次费用估算（人民币元；0 关闭估算）。
 * @param seedLength - 持久化的 fork 血缘边界（存储元数据 `inheritedEventCount`，缺省 0）：
 *   fork 子会话日志里 `seq < seedLength` 的事件拷贝自父会话、已在父会话计费，
 *   折叠时跳过以避免重复计费；resume 续写复用同一会话日志（每次续写追加一个
 *   `session/end-seed` 标记）但继承切割保持原值，历史段照常计费。
 * @returns the per-session fold (cached by the incremental aggregator).
 */
export declare function foldSession(events: readonly {
    type: string;
    time: number;
    data: unknown;
    seq?: number;
}[], subscriptionProviders: SubscriptionMatcher, officialProviderIds?: ReadonlySet<string>, routes?: Readonly<Record<string, ProviderRouteView>>, searchCallEstimateCny?: number, seedLength?: number, routeAliases?: Readonly<Record<string, string>>, history?: ScheduleHistory): SessionFold;
type BrokenPricing = Record<string, {
    source: string;
    throughSeq: number;
    throughTime: number;
}>;
/**
 * 增量聚合器：按会话缓存折叠结果，用日志文件的 mtime+size 作失效键——
 * 日志没动的会话直接复用，只有写过的会话重新折叠；整份文档另有短 TTL
 * 合并密集轮询。带增量状态机的活跃会话由有界 LRU 承载（进程内有效）；
 * 无状态机的账本行不占 LRU 名额，直接从 durable 账本反序列化复用，
 * 进程重启后日志未动的会话零读取。
 */
export interface UsageAggregator {
    /** Aggregate current usage, reusing cached per-session folds when their logs are untouched.
     *  并发调用共享同一次进行中的折叠（in-flight 去重），不会多倍全量重读。 */
    aggregate(): Promise<UsageStatsDocument>;
    /** Publish a schedule change between folds using the latest timestamp already folded. */
    withPeakScheduleChange<T>(save: (latestEventTime: number) => Promise<T>): Promise<T>;
    /**
     * 按会话 id 取该会话的完整累计用量。doc 的 `byTurn` 封顶（最近 200 轮），
     * 用户回到旧会话续聊时其轮次已被挤出，从 doc 反推会低估——这里直接读该
     * 会话的缓存/账本折叠，是该会话的精确值（含联网搜索估算，口径与 total 一致）。
     * @param sessionId - 会话 id（String(SessionId) 形态，与账本键同口径）。
     * @returns 会话累计；日志与账本均无该会话时 undefined（调用方自行兜底）。
     */
    sessionUsageOf(sessionId: string): Promise<SessionUsageSummary | undefined>;
    /**
     * 按会话 id 取该会话（含全部后代子会话）的用量切片（issue #157）。
     *
     * 供输入框旁的即时代费条按自定义单价重估：切片带 token 桶，且**不受 bySession
     * 封顶影响**——聚合文档只下发花费前 {@link SESSION_ROW_LIMIT} 行，宿主侧费用
     * 为 0 的会话（自定义价模型）排在末尾，会话数一多连行都取不到。
     * @param sessionId - 会话 id（String(SessionId) 形态，与账本键同口径）。
     * @returns 本体与后代的切片；该会话没有任何已计入的调用时 undefined（调用方兜底）。
     */
    sessionUsageSliceOf(sessionId: string): Promise<SessionUsageSlice | undefined>;
    /**
     * 最近一次**已完成**的聚合文档（不触发新的折叠）。
     *
     * 供路由的 stale-while-revalidate 兜底用：当本轮折叠超过响应预算（宿主单进程
     * 事件循环被重活折叠占住）时，落盘快照最多落后一个节流窗口（分钟级），而这里
     * 的内存文档只落后一个聚合周期——两者都是「上次算好的」，但内存那份更新。
     * 从未完成过一次聚合时返回 undefined（调用方回落到磁盘快照）。
     * @returns 最近一次完成的聚合文档；尚无完成聚合时 undefined。
     */
    lastDocOf(): UsageStatsDocument | undefined;
    /**
     * 账本 / 最近一次折叠里已知的全部会话 id（「清空会话明细」用：连被
     * bySession 封顶挤掉的长尾一起清理，不触发新折叠）。
     */
    knownSessionIds(): string[];
    /** 立刻落盘未保存的账本改动（无视节流），供插件卸载时调用；
     *  进行中的聚合先等完再存，折叠失败仍保存已成功部分。 */
    flush(): Promise<void>;
}
/** 单会话累计用量（{@link UsageAggregator.sessionUsageOf} 的返回）。 */
export interface SessionUsageSummary {
    calls: number;
    cost: number;
    input: number;
    output: number;
}
/**
 * 聚合配置指纹：影响折叠语义的全部配置（订阅豁免、官方名单、路由别名、搜索估值）
 * 的稳定序列化。账本行的复用判定携带该指纹——用户改配置后（如为 grok build 加
 * 订阅豁免），历史账本行立即失效并全量重折，配置变更即时生效（issue #37）。
 * 判定函数无法序列化，统一记为 `fn`（任何函数形态互视为同一指纹）。
 */
export declare function configFingerprint(subscriptionMatcher: SubscriptionMatcher, officialProviderIds: ReadonlySet<string> | undefined, routeAliases: Readonly<Record<string, string>>, searchEstimate: number, modelKeyAliases?: Readonly<Record<string, string>>, registeredProviders?: ReadonlySet<string>, routeOrigins?: Readonly<Record<string, string>>): string;
/**
 * 会话列表整体读不到（issue #119）：宿主持久化后端整体故障，或会话目录里有
 * 读不了/对不上的日志。聚合无法枚举会话，只能降级到持久账本或磁盘快照——
 * 但「降级」必须让用户看得见，否则新装用户看到的是一片 ¥0（分不清没花钱
 * 还是没读到）。携带原因随文档下发，客户端据此显示「读取失败」。
 */
export declare class SessionListUnavailableError extends Error {
    /** 失败原因摘要（面向用户的中文/英文提示语，由调用方决定措辞）。 */
    readonly reason: string;
    constructor(reason: string, cause?: unknown);
}
/**
 * Create the incremental usage aggregator.
 * @param persistence - the session persistence service.
 * @param options - aggregation tuning (e.g. subscription-plan providers).
 * @returns the aggregator holding the per-session fold cache.
 */
export declare function createUsageAggregator(persistence: UsagePersistence, options?: AggregateOptions): UsageAggregator;
/**
 * Aggregate real usage from every persisted session log (one-shot, no cache).
 * @param persistence - the session persistence service.
 * @param options - aggregation tuning (e.g. subscription-plan providers).
 * @returns the usage-stats document (same shape the dashboard expects).
 */
export declare function aggregateUsage(persistence: UsagePersistence, options?: AggregateOptions): Promise<UsageStatsDocument>;
//# sourceMappingURL=aggregate.d.ts.map