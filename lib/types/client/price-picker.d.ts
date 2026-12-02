import { type PricingModel } from '../pricing-shared.ts';
import type { UsageStats } from './domain/types.ts';
interface PriceInventory {
    models: PricingModel[];
    unlistedSources: string[];
    pending: boolean;
    partial: boolean;
    stale: boolean;
}
/** Only the editor polls discovery. Keep stale candidates selectable without claiming they are current. */
export declare function useConfiguredPrices(active: boolean): PriceInventory;
export declare function priceIdentity(key: string, origin?: string): string;
type ConfigStatus = 'configured' | 'unconfigured' | 'unknown';
interface PriceOption {
    id: string;
    key: string;
    name: string;
    channel: string;
    origin: string;
    site: string;
    configStatus: ConfigStatus;
    modelStatus: ConfigStatus;
    catalogOnly?: boolean;
    history?: boolean;
    confirmModelWide?: boolean;
    calls: number;
    searches: number;
}
type CatalogOption = {
    key: string;
    name: string;
    provider: string;
};
/** Option identity includes the direct route. Saving a price still uses model + origin. */
export declare function priceOptions(inventory: PriceInventory, stats: UsageStats, catalog?: readonly CatalogOption[]): PriceOption[];
export {};
//# sourceMappingURL=price-picker.d.ts.map