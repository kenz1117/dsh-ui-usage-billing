/** The search estimate already included in a usage cell's CNY cost. Null means
 * a historical mixed cell cannot be separated. Keep its full host cost then. */
export interface SearchCostFields {
  searchCalls?: number
  searchCostCny?: number | null
}

type Cell = SearchCostFields & { calls: number; cost: number; input: number; output: number; cacheHit: number; cacheMiss: number }

export function hasTokenUsage(cell: Cell): boolean {
  return cell.input > 0 || cell.output > 0 || cell.cacheHit > 0 || cell.cacheMiss > 0
}

/** A rate is evidence only when recovered from this ledger row's fingerprint.
 * Aggregated snapshots can instead prove a mixed cell's fee by its stored subtotal. */
export function storedNonTokenCost(cell: Cell, rowRate?: number): number | null {
  // With no token usage the entire stored cost survives any token price, even
  // on old snapshots without counts or after a change in the host estimate.
  if (!hasTokenUsage(cell)) return cell.cost
  if (cell.searchCostCny === null) return null
  const searches = cell.searchCalls ?? 0
  if (searches === 0 && cell.searchCostCny === undefined) return 0
  if (!Number.isSafeInteger(searches) || searches < 0 || searches > cell.calls) return null
  if (cell.cost === 0) return 0
  const fee = cell.searchCostCny ?? (rowRate === undefined ? NaN : searches * rowRate)
  // Repeated floating-point additions can differ slightly from count × rate.
  if (!Number.isFinite(fee) || fee < 0 || fee > cell.cost + 1e-9) return null
  return Math.min(fee, cell.cost)
}
