import type { UsageStats } from '../domain/types.ts';
type Reading<T> = {
    data?: T;
    stale: boolean;
    receivedAt?: number;
    error?: string;
};
type Result<T> = {
    data?: T;
    stale?: boolean;
    error?: string;
};
/** One gate per endpoint. A superseded request cannot commit or unlock its successor. */
export declare function useReading<T>(load: (signal: AbortSignal) => Promise<Result<T>>, timestamp?: (data: T) => number | undefined): readonly [Reading<T>, (force?: boolean) => void];
export declare function subscriptionsReading(signal: AbortSignal): Promise<{
    data: readonly import("../../pricing-shared.ts").SubscriptionQuota[];
    stale: boolean;
}>;
export declare function useBillingData(options?: {
    includePlan?: boolean;
}): {
    usage: Reading<UsageStats>;
    balance: Reading<import("./balance.ts").BalanceDocSlice>;
    subscriptions: Reading<readonly import("../../pricing-shared.ts").SubscriptionQuota[]>;
    relay: Reading<import("../../pricing-shared.ts").RelayResponse & {
        stale: boolean;
    }>;
    reloadStats: (force?: boolean) => void;
};
export {};
//# sourceMappingURL=use-billing-data.d.ts.map