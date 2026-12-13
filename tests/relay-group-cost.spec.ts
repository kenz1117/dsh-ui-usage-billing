import { describe, expect, it } from 'vitest'
import { estimateRelayGroupCost, isRelayGroupOrigin, parseRelayGroupHistory, serializeRelayGroupHistory, type RelayGroupPeriod } from '../src/client/domain/relay-group-cost.ts'
import type { UsageStats } from '../src/client/domain/types.ts'

const origin = 'https://relay.test'
const other = 'https://other.test'
const site = `site:${origin}`
const day = '2026-11-01'
const rule: RelayGroupPeriod = { origin, model: 'm', effectiveDay: day, group: 'standard', multiplier: 1, cnyPerSiteUsd: 1,
  baseUsdPerMillion: { input: 2, cacheHit: 1, cacheWrite: 3, output: 4 } }
// $2 ordinary input + $1 cache read + $3 cache write + $4 output = $10 face before group multiplier.
const usage = { calls: 1, input: 3e6, cacheHit: 1e6, cacheMiss: 2e6, cacheWrite: 1e6, output: 1e6, cost: 450 }
const empty = { calls: 0, input: 0, cacheHit: 0, cacheMiss: 0, output: 0, cost: 0, reasoning: 0 }
function snapshot(cube: UsageStats['byDayModelsSite']): UsageStats {
  return { total: empty, byDay: {}, byModel: {}, byDayModelsSite: cube }
}
const single = snapshot({ [day]: { m: { [site]: usage } } })

describe('local relay group tariffs', () => {
  it('reconstructs face value from mutually exclusive token buckets and applies both knobs exactly once', () => {
    expect(estimateRelayGroupCost(single, [{ ...rule, multiplier: 1.5, cnyPerSiteUsd: 0.4 }], { origin }))
      .toEqual({ faceUsd: 15, estimatedCny: 6, pricedCalls: 1, missingCalls: 0, unattributedCalls: 0, planCalls: 0, partial: false })
  })

  it('scopes timeline and totals to the exact source, model and inclusive host days', () => {
    const perDay = { m: { [site]: usage, [`site:${other}`]: usage }, x: { [site]: usage } }
    const stats = snapshot({ '2026-10-31': perDay, [day]: perDay, '2026-11-02': perDay, '2026-11-03': perDay, '2026-11-04': perDay })
    const periods = [{ ...rule, effectiveDay: '2026-11-03', startsMidday: true, group: 'vip', multiplier: 0.5 },
      { ...rule, origin: other, multiplier: 100 }, { ...rule, model: 'x', multiplier: 7 }, rule]
    const q = { origin, model: 'm' }
    expect(estimateRelayGroupCost(stats, periods, q)).toMatchObject({ faceUsd: 25, estimatedCny: 25, pricedCalls: 3, missingCalls: 2, partial: true })
    expect(estimateRelayGroupCost(stats, periods, { ...q, fromDay: '2026-11-03', toDay: '2026-11-03' }))
      .toMatchObject({ faceUsd: null, missingCalls: 1, partial: true })
    expect(estimateRelayGroupCost(stats, periods, { ...q, fromDay: '2026-11-04' })).toMatchObject({ estimatedCny: 5, partial: false })
    expect(estimateRelayGroupCost(stats, periods, { origin: other, fromDay: day, toDay: day })).toMatchObject({ estimatedCny: 1000, partial: false })
    expect(estimateRelayGroupCost(stats, periods, { origin, fromDay: day, toDay: day })).toMatchObject({ estimatedCny: 80, partial: false })
  })

  it.each([
    [{ ...rule, multiplier: 0 }, 0],
    [{ ...rule, cnyPerSiteUsd: 0 }, 10],
    [{ ...rule, baseUsdPerMillion: { input: 0, cacheHit: 0, cacheWrite: 0, output: 0 } }, 0],
  ] as const)('preserves explicit zero prices/conversion/multiplier', (tariff, faceUsd) => {
    expect(estimateRelayGroupCost(single, [tariff], { origin })).toMatchObject({ faceUsd, estimatedCny: 0, pricedCalls: 1, partial: false })
  })

  it('requires prices for each observed bucket, ignores CNY ledger cost and current tariffs of other sources', () => {
    const noWrite = { ...rule, baseUsdPerMillion: { input: 2, output: 4, cacheHit: 1 } }
    for (const rules of [[], [noWrite], [{ ...rule, origin: other }], [{ ...rule, model: 'y' }]]) {
      expect(estimateRelayGroupCost(single, rules, { origin })).toMatchObject({ faceUsd: null, estimatedCny: null, missingCalls: 1, partial: true })
    }
    const noCache = snapshot({ [day]: { m: { [site]: { ...usage, input: 2e6, cacheHit: 0, cacheWrite: 0 } } } })
    expect(estimateRelayGroupCost(noCache, [{ ...rule, baseUsdPerMillion: { input: 2, output: 4 } }], { origin })).toMatchObject({ faceUsd: 8, partial: false })
  })

  it('excludes plan calls, keeps mixed tokens unknown, and honors the older model-wide plan flag', () => {
    const stats = snapshot({ [day]: { m: { [site]: { ...usage, calls: 4, planCalls: 3 } }, x: { [site]: { ...usage, plan: true } }, y: { [site]: usage } } })
    stats.byModel.y = { ...usage, reasoning: 0, plan: true }
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ pricedCalls: 0, estimatedCny: null, missingCalls: 1, planCalls: 5, partial: true })
  })

  it('keeps missing source detail separate and never charges direct, other-site, or unknown calls', () => {
    const stats = snapshot({ [day]: { m: { [site]: usage, [`site:${other}`]: usage, 'direct:deepseek-account': usage, unknown: usage } } })
    stats.byDayModels = { [day]: { m: { ...usage, input: 15e6, cacheHit: 5e6, cacheMiss: 10e6, cacheWrite: 5e6, output: 5e6, calls: 5 } } }
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: 10, pricedCalls: 1, unattributedCalls: 2, partial: true })
    delete stats.byDayModelsSite
    stats.byTurn = [{ ...usage, turn: 1, sessionId: 's', startedAt: 1, scheduleSource: site, model: 'm' }]
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: null, unattributedCalls: 5, partial: true })
  })

  it('counts unresolved provider IDs and legacy unknown buckets as possible site usage only', () => {
    const stats = snapshot({ [day]: { m: { [site]: usage, unknown: usage, 'unresolved:former-route': { ...usage, calls: 3 } } } })
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: 10, pricedCalls: 1, unattributedCalls: 4, partial: true })
  })

  it('rejects contradictory site evidence and inconsistent raw token buckets', () => {
    const stats = { ...single, byDayModels: { [day]: { m: { ...usage, output: 0 } } } }
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: null, unattributedCalls: 1, partial: true })
    const invalid = snapshot({ [day]: { m: { [site]: { ...usage, cacheWrite: 3e6 } } } })
    expect(estimateRelayGroupCost(invalid, [rule], { origin })).toMatchObject({ estimatedCny: null, missingCalls: 1, partial: true })
  })

  it('excludes identified search requests even with missing or inconsistent legacy attribution', () => {
    const search = { ...empty, calls: 3, searchCalls: 3 }
    const cube = { [day]: { m: { [site]: usage, 'direct:deepseek': search } } }
    const stats = { ...snapshot(cube), byDayModels: { [day]: { m: { ...usage, calls: 6, searchCalls: 5 } } } }
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ faceUsd: 10, pricedCalls: 1, unattributedCalls: 0, partial: false })
    expect(estimateRelayGroupCost(snapshot({ [day]: { m: { [site]: { ...usage, calls: 2, searchCalls: 1 } } } }), [rule], { origin }))
      .toMatchObject({ faceUsd: 10, pricedCalls: 1, missingCalls: 0 })
    expect(estimateRelayGroupCost(snapshot({ [day]: { m: { [site]: search } } }), [rule], { origin }))
      .toMatchObject({ faceUsd: null, pricedCalls: 0 })
  })

  it('treats malformed source keys as unattributed and malformed calls/flags as partial', () => {
    expect(estimateRelayGroupCost(snapshot({ [day]: { m: { [site]: usage, 'site:https://relay.test/v1?private=secret': usage } } }), [rule], { origin }))
      .toMatchObject({ faceUsd: 10, unattributedCalls: 1, partial: true })
    for (const bad of [null, { ...usage, calls: -1 }, { ...usage, calls: '1' }, { ...usage, plan: 'false' }, { ...usage, searchCalls: 2 }, { ...usage, plan: true, planCalls: 0 }]) {
      const stats = snapshot({ [day]: { m: { [site]: bad } } } as UsageStats['byDayModelsSite'])
      expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: null, pricedCalls: 0, partial: true })
    }
    expect(estimateRelayGroupCost({ ...single, staleSnapshot: true }, [rule], { origin })).toMatchObject({ faceUsd: 10, partial: true })
  })

  it('marks unrecovered history partial and avoids claiming a zero for absent details', () => {
    const stats = { ...snapshot({}), total: { ...empty, calls: 7 } }
    expect(estimateRelayGroupCost(stats, [rule], { origin })).toMatchObject({ estimatedCny: null, unattributedCalls: 7, partial: true })
    expect(estimateRelayGroupCost(stats, [rule], { origin, fromDay: day })).toMatchObject({ estimatedCny: null, partial: true })
    expect(estimateRelayGroupCost({ ...single, sessionListError: 'failed' }, [rule], { origin })).toMatchObject({ estimatedCny: 10, partial: true })
  })
})

describe('relay history storage schema', () => {
  it('round trips distinct records with the same date on separate sources or models', () => {
    const periods = [rule, { ...rule, origin: other }, { ...rule, model: 'y' }]
    const json = serializeRelayGroupHistory(periods)
    expect(json).toBeTypeOf('string')
    expect(parseRelayGroupHistory(json)).toEqual(periods)
    expect(parseRelayGroupHistory(null)).toEqual([])
    for (const raw of ['', '{}', '[]', '{"version":2,"periods":[]}', '{"version":1,"periods":[],"futureHistory":{}}']) expect(parseRelayGroupHistory(raw)).toBeNull()
  })
  it('rejects ambiguous duplicates, invalid days and malformed/non-finite prices', () => {
    expect(serializeRelayGroupHistory([rule, { ...rule, group: 'vip' }])).toBeNull()
    for (const override of [{ effectiveDay: '2026-02-29' }, { multiplier: -1 }, { multiplier: Infinity }, { model: '' }, { group: ' ' },
      { cnyPerSiteUsd: '1' }, { startsMidday: 0 }, { baseUsdPerMillion: { input: null, output: 4 } }, { origin: 'https://relay.test/a' }]) {
      expect(parseRelayGroupHistory(JSON.stringify({ version: 1, periods: [{ ...rule, ...override }] }))).toBeNull()
    }
  })
  it('accepts canonical relay origins and excludes credential-bearing or official endpoints', () => {
    expect(isRelayGroupOrigin('https://relay.test:8080')).toBe(true)
    for (const s of ['direct:p', 'file://host', 'https://user:secret@relay.test', 'https://relay.test?key=a', 'https://api.deepseek.com.:8443']) {
      expect(isRelayGroupOrigin(s)).toBe(false)
    }
  })
})
