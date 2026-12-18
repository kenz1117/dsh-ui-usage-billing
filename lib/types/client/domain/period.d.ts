import type { AvgCostRange, KpiDayRow, UsageStats } from './types.ts';
/** Day keys belong to the aggregation host. Do calendar arithmetic on dates, not elapsed hours. */
export declare function billingDay(zone: UsageStats['timezone'], now?: number): string;
export declare function billingClock(zone: UsageStats['timezone'], time: number): string;
export declare function shiftDay(date: string, offset: number): string;
export declare function calendarDays(end: string, count: number): string[];
export declare function relativeChange(current?: number, previous?: number): number | undefined;
/** No implicit "last active day". Compare only complete, explicitly named periods. */
export declare function kpiHistory(byDay: Record<string, KpiDayRow>, today: string, range: AvgCostRange, current: KpiDayRow): {
    value: {
        avg: number | undefined;
        hit: number | undefined;
        calls: number;
        tokens: number;
    };
    delta: {
        avg: number | undefined;
        calls: number | undefined;
        tokens: number | undefined;
        hit: number | undefined;
    };
    series: {
        avg: number | undefined;
        hit: number | undefined;
        calls: number;
        tokens: number;
    }[];
};
//# sourceMappingURL=period.d.ts.map