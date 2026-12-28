import type { AvgCostRange, KpiDayRow, UsageStats } from './types.ts';
/** Day keys belong to the aggregation host. Do calendar arithmetic on dates, not elapsed hours. */
export declare function billingDay(zone: UsageStats['timezone'], now?: number): string;
export declare function billingClock(zone: UsageStats['timezone'], time: number): string;
/**
 * 宿主时区里日期键 `day` 的 00:00（毫秒；无效日期返回 NaN）。日键属于聚合宿主，起点必须按
 * 宿主时区取——`new Date(day + 'T00:00:00')` 按**浏览器本地时区**解析，远程访问（两边时区不同）
 * 时会差出若干小时、甚至落到别的日子（订阅折算的峰谷探针在 `1.8.17-alpha.2` 上即此问题）。
 * 回落顺序与 {@link billingDay} 一致：时区名 → 偏移量 → 浏览器本地时区。
 */
export declare function billingDayStartMs(zone: UsageStats['timezone'], day: string): number;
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