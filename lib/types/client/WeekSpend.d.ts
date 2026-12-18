import type { TrendPoint } from './TrendChart.tsx';
/** Reuse the trend tab's calendar days, including idle days, regardless of the KPI range. */
export declare function WeekSpend({ trend, label, money, open }: {
    trend: readonly TrendPoint[];
    label: string;
    money: (value: number) => string;
    open: () => void;
}): import("react").JSX.Element | null;
//# sourceMappingURL=WeekSpend.d.ts.map