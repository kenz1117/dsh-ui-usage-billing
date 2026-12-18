export declare const PRICING_PATH = "/api/billing/pricing";
export declare const PRICING_REFRESH_PATH = "/api/billing/pricing/refresh";
type PricingStatus = 'loading' | 'failed' | 'builtin' | 'live';
export declare function usePricing(): {
    status: PricingStatus;
    syncedAt: number;
};
export declare function loadLivePricing(attempt?: number): Promise<boolean>;
export declare function syncPricingNow(): Promise<boolean>;
export {};
//# sourceMappingURL=pricing.d.ts.map