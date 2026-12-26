import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadUsageStats } from '../src/client/api/usage-stats.ts'
import { sanitizeSnapshotSources } from '../src/routes/usage-stats.ts'

const site = 'site:https://relay.example'
const oldA = 'site:https://relay.example/v1?token=SECRET'
const oldB = 'site:https://relay.example:443/v2'
const tokens = (n: number) => ({ input: 7 * n, output: 5 * n, cacheHit: 3 * n, cacheMiss: 4 * n, cacheWrite: n })
const usage = { ...tokens(1), calls: 2, cost: 7, reasoning: 0 }
const grids = (cells: Record<string, unknown>) => ({ bySite: cells, byDayModelsSite: { day: { flash: cells } } })

// The same sanitizer is used on disk fallback for the channel and dated channel grids.
describe('legacy snapshot source normalization', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([false, true])('adds scheduled and native pending tokens independently (reverse=%s)', reverse => {
    const a = { ...usage, ...tokens(2), plan: true, pendingPrice: { scheduled: tokens(2) } }
    const b = { ...usage, ...tokens(10), planCalls: 1, zeroCostCalls: 1, pendingPrice: { native: tokens(7), scheduled: tokens(3) } }
    const c = { ...usage, ...tokens(4), zeroCostCalls: 2, pendingPrice: { native: tokens(4) } }
    const cells = reverse ? { [oldB]: b, [oldA]: a, [site]: c } : { [site]: c, [oldA]: a, [oldB]: b }
    const input = grids(cells)
    const before = structuredClone(input)
    const output = sanitizeSnapshotSources(input)
    const merged = { ...tokens(16), calls: 6, cost: 21, reasoning: 0, planCalls: 3, zeroCostCalls: 3,
      pendingPrice: { scheduled: tokens(5), native: tokens(11) } }
    expect(output).toEqual(grids({ [site]: merged }))
    expect(JSON.stringify(output)).not.toContain('SECRET')
    expect(input).toEqual(before)
  })

  it.each([false, true])('preserves ambiguous legacy fees and demonstrable search-only fees (reverse=%s)', reverse => {
    const known = { ...usage, searchCalls: 1, searchCostCny: 0.1 }
    const mixed = { ...usage, searchCalls: 1 }
    const onlySearch = { ...usage, ...tokens(0), calls: 1, searchCalls: 1, cost: 0.07 }
    const preCounts = { ...usage, ...tokens(0), calls: 1, cost: 0.07 }
    for (const [legacy, expected, calls] of [[mixed, null, 2], [onlySearch, 0.17, 2], [preCounts, 0.17, 1]] as const) {
      const doc = sanitizeSnapshotSources(grids(reverse ? { [oldB]: legacy, [oldA]: known } : { [oldA]: known, [oldB]: legacy }))
      expect(doc.bySite).toMatchObject({ [site]: { searchCalls: calls, searchCostCny: expected } })
      expect(doc.byDayModelsSite).toMatchObject({ day: { flash: { [site]: { searchCostCny: expected } } } })
    }
  })

  it('marks malformed source splits visibly while preserving good cells and independent host totals', async () => {
    const bad = { ...usage, input: 'invalid' }
    const total = { ...usage, cost: 97 }
    const cells = { [oldA]: null, [oldB]: usage, 'direct:bad': bad, 'direct:broken': ['SECRET'] }
    const doc = sanitizeSnapshotSources({ total, byDayModels: { day: { flash: total } }, ...grids(cells),
      channelStatus: { 'unresolved:bad': 'broken' } })
    expect(doc).toEqual({ total, byDayModels: { day: { flash: total } }, ...grids({ [site]: usage }),
      snapshotSourceIncomplete: true, channelStatus: { 'unresolved:bad': 'broken' } })
    expect(JSON.stringify(doc)).not.toContain('SECRET')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(doc))))
    expect(await loadUsageStats()).toMatchObject({ ok: true, stats: { snapshotSourceIncomplete: true, total, bySite: { [site]: usage } } })
  })

  it.each([null, { day: null }, { day: { flash: null } }])('keeps damaged grids explicitly unattributed (%j)', byDayModelsSite => {
    const byDayModels = { day: { flash: usage } }
    expect(sanitizeSnapshotSources({ byDayModels, byDayModelsSite })).toEqual({
      byDayModels, byDayModelsSite: { day: { flash: {} } }, snapshotSourceIncomplete: true,
    })
  })

  it('retains the valid pending subset and cell cost when one pending bucket is malformed', () => {
    const cell = { ...usage, pendingPrice: { scheduled: 'invalid', native: tokens(1) } }
    expect(sanitizeSnapshotSources(grids({ [oldA]: cell }))).toEqual({
      ...grids({ [site]: { ...usage, pendingPrice: { native: tokens(1) } } }), snapshotSourceIncomplete: true,
    })
  })
})
