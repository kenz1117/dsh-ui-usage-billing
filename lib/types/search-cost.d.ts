/** The search estimate already included in a usage cell's CNY cost. Null means
 * a historical mixed cell cannot be separated. Keep its full host cost then. */
export interface SearchCostFields {
    searchCalls?: number;
    searchCostCny?: number | null;
}
type Cell = SearchCostFields & {
    calls: number;
    cost: number;
    input: number;
    output: number;
    cacheHit: number;
    cacheMiss: number;
};
export declare function hasTokenUsage(cell: Cell): boolean;
export declare function storedNonTokenCost(cell: Cell, historicalRate?: number): number | null;
export {};
//# sourceMappingURL=search-cost.d.ts.map