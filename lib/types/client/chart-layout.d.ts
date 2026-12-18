/** Match the plot to its actual panel, including a narrow host sidebar on a wide screen. */
export declare function useChartWidth(): {
    width: number;
    measure: import("react").Dispatch<import("react").SetStateAction<HTMLDivElement | null>>;
};
/** Reduce only date labels. Keep both endpoints and every daily column. */
export declare function dateTicks(days: number, plotWidth: number): number[];
//# sourceMappingURL=chart-layout.d.ts.map