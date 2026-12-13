import type { UsageStats } from './types.ts';
export declare const RELAY_GROUP_STORAGE_KEY = "dsh.ui-usage-billing.relay-group-history";
/** One user-declared tariff for this exact site and stats model key, in host calendar days. */
export interface RelayGroupPeriod {
    origin: string;
    model: string;
    group: string;
    effectiveDay: string;
    /** The group changed during this day. Only later days can use this tariff. */
    startsMidday?: boolean;
    multiplier: number;
    cnyPerSiteUsd: number;
    baseUsdPerMillion: {
        input: number;
        output: number;
        cacheHit?: number;
        cacheWrite?: number;
    };
}
export interface RelayGroupScope {
    origin: string;
    model?: string;
    fromDay?: string;
    toDay?: string;
}
export interface RelayGroupEstimate {
    /** Covered subtotals only. Null means there were no priced calls. */
    estimatedCny: number | null;
    faceUsd: number | null;
    pricedCalls: number;
    /** Calls definitely at this site, with insufficient pricing or mixed token buckets. */
    missingCalls: number;
    /** Calls whose origin is absent/unknown and might be in scope. */
    unattributedCalls: number;
    planCalls: number;
    partial: boolean;
}
export declare function isRelayGroupOrigin(s: unknown): s is string;
/** Pure localStorage codec. A corrupt or newer document stays distinguishable from no settings. */
export declare function parseRelayGroupHistory(raw: string | null): RelayGroupPeriod[] | null;
export declare function serializeRelayGroupHistory(periods: readonly RelayGroupPeriod[]): string | null;
/** byTurn sums multiple calls using their last model/source, omits compaction and is capped.
 * Only the day × model × site cube has attributable usage. Its cost is CNY, never site USD. */
export declare function estimateRelayGroupCost(stats: UsageStats, periods: readonly RelayGroupPeriod[], scope: RelayGroupScope): RelayGroupEstimate;
//# sourceMappingURL=relay-group-cost.d.ts.map