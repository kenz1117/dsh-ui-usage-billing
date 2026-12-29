/**
 * Subscription plan benchmark estimation: calculates parallel equivalent pay-as-you-go
 * API costs for subscription-plan usage (such as OpenCode Go) across four selectable
 * benchmarks — Official API (time-of-day peak/off-peak), OpenCode Go, OpenCode Console
 * (PAYG), and Alibaba Cloud Bailian — sourced solely from the catalog and live models.dev
 * pricing (`LivePricing.benchmarkPrices`, never hardcoded in the client bundle).
 * Display-only: never alters real billed `cost`, anomalies, or deltas.
 */
import { type LivePrice, type PlanBenchmarkId, type PlanTierPrecision, type PlanTierTokens, type ProviderBenchmarkId } from '../../pricing-shared.ts';
import type { PlanEstimatePrefs } from '../usage-billing-settings.ts';
import type { AvgCostRange, UsageStats } from './types.ts';
export interface PlanCellInput {
    calls: number;
    input: number;
    output: number;
    cacheHit: number;
    cacheMiss: number;
    cacheWrite?: number;
    cost: number;
    plan?: boolean;
    planCalls?: number;
    planTierTokens?: PlanTierTokens;
}
export interface PlanCostBreakdown {
    total: number;
    peak: number;
    offPeak: number;
    peakSavings: number;
    fellBackToOfficial: boolean;
    /** 第三方平台实时价目尚未拉取到时为 true，前端据此显示「基准价暂不可用」。 */
    unavailable: boolean;
    /** true = 命中 models.dev 未声明 `cache_read` 的基准条目（缓存命中按输入价 10% 估算）。 */
    cacheHitEstimated?: boolean;
    /** 峰/谷分档计算精度：逐调用实测 / 按会话占比估算 / 工作日默认占比近似。 */
    precision: PlanTierPrecision;
}
export interface PlanPeriodSummary {
    total: number;
    peak: number;
    offPeak: number;
    peakSavings: number;
    calls: number;
    precision: PlanTierPrecision;
}
export interface PlanSiteModelCost {
    total: number;
    peak: number;
    offPeak: number;
    precision?: PlanTierPrecision;
}
export interface PlanEstimateSummary {
    today: PlanPeriodSummary;
    yesterday: PlanPeriodSummary;
    week: PlanPeriodSummary;
    month: PlanPeriodSummary;
    year: PlanPeriodSummary;
    all: PlanPeriodSummary;
    byDay: Readonly<Record<string, PlanSiteModelCost>>;
    byDayModel: Readonly<Record<string, Readonly<Record<string, number>>>>;
    bySiteModel: Readonly<Record<string, Readonly<Record<string, PlanSiteModelCost>>>>;
    todayBySiteModel: Readonly<Record<string, Readonly<Record<string, PlanSiteModelCost>>>>;
    availableSites: readonly string[];
    /**
     * 所选通道内**已识别的订阅调用数（今日）**，与价目是否可用、折算额是否为 0 无关
     * （issue #171 建议①）：为 0 而今日仍有调用时，界面提示「暂无已识别的订阅用量」——
     * 用户分不清「今天没用订阅」与「通道没被识别为订阅」（provider 名不在识别表里）。
     */
    todayPlanCalls: number;
    fallbackModels: readonly string[];
    /** 所选第三方平台暂无 live models.dev 价目时为 true（官方基准恒可用）。 */
    unavailable: boolean;
    /** 所选基准是否适用 DeepSeek 峰/谷分时定价（仅官方基准为 true；外部平台为全天统一口径）。 */
    hasTierSplit: boolean;
    /** 所选汇总中是否包含按输入价 10% 估算缓存命中价的 models.dev 条目。 */
    hasEstimatedCacheHit: boolean;
}
/** 该基准在当前客户端是否具备可用价目（官方恒可用；外部平台仅认服务端下发的 live models.dev 价目）。 */
export declare function isBenchmarkAvailable(benchmark: PlanBenchmarkId): boolean;
/** 构造空汇总（功能关闭或第三方基准暂不可用时短路返回）。 */
export declare function emptyPlanEstimateSummary(benchmark?: PlanBenchmarkId): PlanEstimateSummary;
/**
 * 折算探针：日键 `day` 内北京时间 `beijingHour`:00 的时刻。日键属于**宿主时区**，起点必须按宿主
 * 时区取——按浏览器本地时区取会让同一份文档在不同时区的浏览器里算出不同的折算额。
 */
export type DayProbe = (day: string, beijingHour: number) => number;
/**
 * 按宿主时区取探针。文档没带时区（老宿主）时 `billingDayStartMs` 退回浏览器本地时区，与
 * `billingDay` 的回落顺序一致。日键无效时退回当前时刻（与原 `safeDayProbeMs` 相同）。
 */
export declare function dayProbeOf(zone: UsageStats['timezone']): DayProbe;
/** 查外部平台基准（OpenCode Go / OpenCode 按量 / 阿里云百炼）的 USD/1M 实时单价（无客户端硬编码兜底）。 */
export declare function providerBenchmarkPrice(benchmark: ProviderBenchmarkId, modelKey: string): LivePrice | undefined;
export declare function pricePlanCell(modelKey: string, cell: PlanCellInput, day: string, benchmark: PlanBenchmarkId, probe: DayProbe): PlanCostBreakdown;
export declare function summarizePlanEstimates(stats: UsageStats, prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>, today?: string): PlanEstimateSummary;
/** 按概览 Hero / KPI 选定范围（今日/近7天/本周/本月/累计/自定义）提取订阅套餐折算合计与分档精度。 */
export declare function sumPlanRange(summary: PlanEstimateSummary, today: string, range: AvgCostRange, custom?: {
    start: string;
    end: string;
}): PlanSiteModelCost & {
    precision: PlanTierPrecision;
};
/** 逐轮折算入参（`byTurn` 行的结构子集）。 */
export interface PlanTurnInput {
    model: string;
    cost: number;
    input: number;
    output: number;
    cacheHit: number;
    cacheMiss: number;
    startedAt: number;
    planSite?: string;
}
/**
 * 按选定基准折算单轮订阅调用的等价按量花费：
 * - 仅对 `cost === 0` 的纯订阅轮生效；同一轮混有按量与订阅调用（`cost > 0`）因轮级行不拆
 *   订阅 token 增量，直接跳过返回 `{ planCost: 0, isPlan: false }`（格级汇总仍按 `planTierTokens` 计入）。
 * - 轮级限制：整轮按 `startedAt` 判峰/谷（跨档轮次按起始时刻单档算），且轮行不含 `cacheWrite` 桶
 *   （因此按 `cacheWrite: 0` 计，对单列缓存写入加价的 OpenAI / Anthropic 模型精度低于格级）。
 */
export declare function pricePlanTurn(turn: PlanTurnInput, stats: UsageStats, prefs: Pick<PlanEstimatePrefs, 'benchmark' | 'sites'>): {
    planCost: number;
    isPlan: boolean;
};
//# sourceMappingURL=plan-benchmark.d.ts.map