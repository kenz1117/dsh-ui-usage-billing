import type { PricingModel } from '../pricing-shared.ts';
import type { UsageStats } from './domain/types.ts';
type Discovery = {
    pending: boolean;
    partial: boolean;
    stale?: boolean;
    unlistedSources?: readonly string[];
};
type Props = {
    stats: UsageStats;
    language: 'zh' | 'en';
    configured: readonly PricingModel[];
    discovery?: Discovery;
};
export declare function RelayGroupCostCard({ stats, language, configured, discovery }: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=RelayGroupCostCard.d.ts.map