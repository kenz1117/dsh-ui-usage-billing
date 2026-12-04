/**
 * Share/recost-derivation unit tests: the byTier peak/off-peak split feeding
 * the trend panel (per-call attribution now lives in the server document) and
 * the user-price display re-costing over the day×model grid.
 */

import { describe, expect, it } from 'vitest'
import { filterStatsByChannels } from '../src/client/domain/channel-visibility.ts'
import { recostWithUserPrices } from '../src/client/domain/recost.ts'
import { lastSevenDays, sinceMondayOf } from '../src/client/domain/week.ts'
import type { UsageStats } from '../src/client/domain/types.ts'
import { applyBuiltinCatalog, applyUserPrices, getUserPrices, normalizeOriginInput, originsMatch } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

/** 最小可用统计文档：day×model 一格 + 同日聚合 + 未计价模型提示列表。 */
function statsFixture(): UsageStats {
  return {
    total: { calls: 2, input: 200, output: 100, cacheHit: 100, cacheMiss: 100, cost: 0.001, reasoning: 0 },
    byModel: {
      flash: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006, reasoning: 0 },
      mystery: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0, reasoning: 0 },
    },
    byDay: {
      '2026-08-21': { calls: 2, input: 200, output: 100, cacheHit: 100, cacheMiss: 100, cost: 0.001, reasoning: 0 },
    },
    byDayModels: {
      '2026-08-21': {
        flash: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 },
        mystery: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0 },
      },
    },
    unpricedModels: ['mystery', 'other-unknown'],
  }
}

describe('recostWithUserPrices', () => {
  it('re-costs user-priced models over the day×model grid and derives byDay/byModel/total', () => {
    applyUserPrices([{ key: 'mystery', input: 2, cacheHit: 0.2, output: 6 }])
    try {
      // mystery：miss 50×¥2 + hit 50×¥0.2 + out 50×¥6 = 100+10+300 = ¥410 / 1M。
      const recosted = recostWithUserPrices(statsFixture())
      const cell = recosted.byDayModels?.['2026-08-21']?.mystery
      expect(cell?.cost).toBeCloseTo(410 / 1_000_000, 12)
      // flash 未配价：保留宿主计价。
      expect(recosted.byDayModels?.['2026-08-21']?.flash?.cost).toBe(0.0006)
      // byDay / byModel / total 从重算后的网格派生。
      expect(recosted.byDay['2026-08-21']?.cost).toBeCloseTo(0.0006 + 410 / 1_000_000, 12)
      expect(recosted.byModel['mystery']?.cost).toBeCloseTo(410 / 1_000_000, 12)
      expect(recosted.byModel['flash']?.cost).toBe(0.0006)
      expect(recosted.total.cost).toBeCloseTo(0.0006 + 410 / 1_000_000, 12)
      // 已配价的 mystery 不再计入「未计价」提示（issue #43），其余保留。
      expect(recosted.unpricedModels).toEqual(['other-unknown'])
    } finally {
      applyUserPrices([])
    }
  })

  it('preserves an explicit zero model while retaining estimates for an uncovered plan model', () => {
    const free = { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 0, cacheMiss: 1_000_000, cost: 2, reasoning: 0 }
    const plan = { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 0, cacheMiss: 1_000_000, cost: 0, plan: true, reasoning: 0 }
    const stats: UsageStats = {
      total: { calls: 2, input: 2_000_000, output: 1_000_000, cacheHit: 0, cacheMiss: 2_000_000, cost: 2, reasoning: 0 },
      byModel: { flash: free, pro: plan },
      byDay: { '2026-08-21': { calls: 2, input: 2_000_000, output: 1_000_000, cacheHit: 0, cacheMiss: 2_000_000, cost: 2, reasoning: 0 } },
      byDayModels: { '2026-08-21': { flash: free, pro: plan } },
      unpricedModels: [],
    }
    applyUserPrices([{ key: 'flash', input: 0, cacheHit: 0, output: 0 }])
    try {
      const recosted = recostWithUserPrices(stats)
      expect(recosted.total.cost).toBe(0)
      expect(recosted.byModel.flash?.cost).toBe(0)
      // The plan row remains zero in actual stats, but its catalog estimate is
      // carried separately so the dashboard can show it beside the free row.
      expect(recosted.estimatedUnpricedTotal).toBeCloseTo(16.875, 12)
      expect(recosted.byModel.pro?.cost).toBe(0)
    } finally {
      applyUserPrices([])
    }
  })

  it('returns the document untouched when no user prices are set', () => {
    applyUserPrices([])
    expect(getUserPrices()).toBeUndefined()
    const stats = statsFixture()
    expect(recostWithUserPrices(stats)).toBe(stats)
  })

  it('re-costs a model by source origin when a bound price exists', () => {
    // 带 byDayModelsSite 的统计：flash 在某中转站 origin 下的用量。
    const stats: UsageStats = {
      total: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006, reasoning: 0 },
      byModel: { flash: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006, reasoning: 0 } },
      byDay: { '2026-08-21': { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006, reasoning: 0 } },
      byDayModels: { '2026-08-21': { flash: { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 } } },
      byDayModelsSite: {
        '2026-08-21': {
          flash: { 'site:https://api.relay.com': { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 } },
        },
      },
    }
    applyUserPrices([{ key: 'flash', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 }])
    try {
      const recosted = recostWithUserPrices(stats)
      const cost = recosted.byDayModels?.['2026-08-21']?.flash?.cost
      // miss 50×¥1 + hit 50×¥0.1 + out 50×¥3 = 50+5+150 = ¥205 / 1M。
      expect(cost).toBeCloseTo(205 / 1_000_000, 12)
    } finally {
      applyUserPrices([])
    }
  })
})

describe('recostWithUserPrices with origin-bound prices (issue #18)', () => {
  /** 带 day×model×site 三维的 fixture（宽松匹配与站点循环的测试底座）。 */
  function statsFixtureWithSite(): UsageStats {
    return {
      ...statsFixture(),
      byDayModelsSite: {
        '2026-08-21': {
          flash: { 'site:https://api.relay.com': { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 } },
        },
      },
    }
  }

  it('matches a relay origin loosely: protocol-less or path-suffixed input still hits', () => {
    applyUserPrices([{ key: 'flash', origin: 'api.relay.com/v1', input: 1, cacheHit: 0.1, output: 3 }])
    try {
      const recosted = recostWithUserPrices(statsFixtureWithSite())
      const cost = recosted.byDayModels?.['2026-08-21']?.flash?.cost
      // origin 规范化后与站点桶 https://api.relay.com 一致：¥205 / 1M 生效。
      expect(cost).toBeCloseTo(205 / 1_000_000, 12)
    } finally {
      applyUserPrices([])
    }
  })

  const date = '2026-08-21'
  const bound = { key: 'mystery', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 }
  const mystery = statsFixture().byDayModels![date]!.mystery!
  type SiteCell = NonNullable<UsageStats['byDayModelsSite']>[string][string][string]
  const withSites = (sites: Record<string, SiteCell>): UsageStats => ({
    ...statsFixture(), byDayModelsSite: { [date]: { mystery: sites } },
  })

  it('prices legacy usage identically to an exact modern match when there is one source price', () => {
    applyUserPrices([bound, { ...bound, key: 'unrelated' }])
    try {
      const modern = recostWithUserPrices(withSites({ 'site:https://api.relay.com': mystery }))
      const legacy = recostWithUserPrices(statsFixture())
      expect(modern.byModel.mystery?.cost).toBeCloseTo(205 / 1_000_000, 12)
      expect(legacy.byModel.mystery?.cost).toBe(modern.byModel.mystery?.cost)
      expect(legacy.unpricedModels).toEqual(['other-unknown'])
      expect(modern.unpricedModels).toEqual(legacy.unpricedModels)
      const mixed = recostWithUserPrices(statsFixtureWithSite())
      expect(mixed.byModel.mystery?.cost).toBe(modern.byModel.mystery?.cost)
      expect(mixed.unpricedModels).toEqual(modern.unpricedModels)
      expect(mixed.sourceEstimatedModels).toEqual(['mystery'])
      expect(legacy.sourceEstimatedModels).toEqual(['mystery'])
      expect(modern.sourceEstimatedModels).toEqual([])
    } finally {
      applyUserPrices([])
    }
  })

  it('keeps the host cost and notice for ambiguous legacy prices and lets a model default win', () => {
    const multiple = [bound, { ...bound, origin: 'https://other.test' }]
    applyUserPrices(multiple)
    try {
      const legacy = recostWithUserPrices(statsFixture())
      expect(legacy.byModel.mystery?.cost).toBe(mystery.cost)
      expect(legacy.unpricedModels).toContain('mystery')
      applyUserPrices([...multiple, { key: 'mystery', input: 2, cacheHit: 0.2, output: 6 }])
      expect(recostWithUserPrices(statsFixture()).byModel.mystery?.cost).toBeCloseTo(410 / 1_000_000, 12)
      const sourceCell = { ...mystery, cost: 0.0001 }
      const sourceGrid = withSites({ 'site:https://unconfigured.test': sourceCell })
      sourceGrid.byDayModels![date]!.mystery = sourceCell
      sourceGrid.byModel.mystery = sourceCell
      expect(recostWithUserPrices(sourceGrid).byModel.mystery?.cost).toBeCloseTo(410 / 1_000_000, 12)
    } finally {
      applyUserPrices([])
    }
  })

  it.each(['unknown', 'unresolved:retired'])('keeps %s out of model-default and source pricing', siteKey => {
    applyUserPrices([bound, { key: 'mystery', input: 2, cacheHit: 0.2, output: 6 }])
    try {
      const result = recostWithUserPrices(withSites({ [siteKey]: mystery }))
      expect(result.byModel.mystery?.cost).toBe(mystery.cost)
      expect(result.unpricedModels).toContain('mystery')
    } finally { applyUserPrices([]) }
  })

  it('never falls back to a source-bound price with an empty or mismatched site grid', () => {
    applyUserPrices([bound])
    try {
      for (const stats of [withSites({}), withSites({ 'site:https://other.test': mystery })]) {
        const recosted = recostWithUserPrices(stats)
        expect(recosted.byModel.mystery?.cost).toBe(mystery.cost)
        expect(recosted.unpricedModels).toContain('mystery')
      }
    } finally {
      applyUserPrices([])
    }
  })

  it('retains unmatched host cost and the notice for incomplete or mixed-origin coverage', () => {
    const covered = { ...mystery }
    const uncovered = { ...mystery, cost: 0.0001 }
    for (const otherSite of [undefined, 'site:https://other.test']) {
      const stats = withSites({ 'site:https://api.relay.com': covered, ...(otherSite ? { [otherSite]: uncovered } : {}) })
      stats.byDayModels![date]!.mystery = { ...mystery, calls: 2, input: 200, cacheHit: 100, cacheMiss: 100, output: 100, cost: uncovered.cost }
      applyUserPrices([bound])
      try {
        const recosted = recostWithUserPrices(stats)
        expect(recosted.byModel.mystery?.cost).toBeCloseTo(205 / 1_000_000 + uncovered.cost, 12)
        expect(recosted.unpricedModels).toContain('mystery')
      } finally {
        applyUserPrices([])
      }
    }
  })

  it('keeps unattributed host cost even when a model default is configured', () => {
    applyUserPrices([{ key: 'mystery', input: 2, cacheHit: 0.2, output: 6 }])
    try {
      for (const sites of [{}, { 'site:https://api.relay.com': mystery }]) {
        const stats = withSites(sites)
        const hostCost = 0.00013
        stats.byDayModels![date]!.mystery = { ...mystery, calls: 2, input: 200, cacheHit: 100, cacheMiss: 100, output: 100, cost: hostCost }
        const recosted = recostWithUserPrices(stats)
        const expected = hostCost + (Object.keys(sites).length === 0 ? 0 : 410 / 1_000_000)
        expect(recosted.byModel.mystery?.cost).toBeCloseTo(expected, 12)
        expect(recosted.unpricedModels).toContain('mystery')
      }
    } finally {
      applyUserPrices([])
    }
  })

  it('keeps mixed paid/plan cost and notice while repricing a separate paid cell', () => {
    const mixed = { ...mystery, calls: 2, cacheHit: 100, cacheMiss: 100, input: 200, output: 100, cost: 0.0003, planCalls: 1 }
    const stats = withSites({ 'site:https://api.relay.com': mixed, 'site:https://paid.test': mystery })
    stats.byDayModels![date]!.mystery = { ...mystery, calls: 3, cacheHit: 150, cacheMiss: 150, input: 300, output: 150, cost: mixed.cost }
    applyUserPrices([bound, { ...bound, origin: 'https://paid.test' }])
    try {
      const recosted = recostWithUserPrices(stats)
      expect(recosted.byModel.mystery?.cost).toBeCloseTo(mixed.cost + 205 / 1_000_000, 12)
      expect(recosted.unpricedModels).toContain('mystery')
    } finally {
      applyUserPrices([])
    }
  })

  it('excludes ambiguous mixed plan tokens but estimates a separate plan cell', () => {
    const key = 'flash'
    const paid = { calls: 1, input: 1_000_000, output: 0, cacheHit: 0, cacheMiss: 1_000_000, cost: 0 }
    const mixed = { ...paid, calls: 2, input: 2_000_000, cacheMiss: 2_000_000, cost: 3, planCalls: 1 }
    const plan = { ...paid, plan: true, cost: 0 }
    const stats: UsageStats = {
      total: { calls: 3, input: 3_000_000, output: 0, cacheHit: 0, cacheMiss: 3_000_000, cost: 3, reasoning: 0 },
      byModel: { [key]: { ...paid, calls: 3, input: 3_000_000, cacheMiss: 3_000_000, cost: 3 } },
      byDay: { [date]: { calls: 3, input: 3_000_000, output: 0, cacheHit: 0, cacheMiss: 3_000_000, cost: 3, reasoning: 0 } },
      byDayModels: { [date]: { [key]: { ...paid, calls: 3, input: 3_000_000, cacheMiss: 3_000_000, cost: 3 } } },
      byDayModelsSite: { [date]: { [key]: { 'site:https://mixed.test': mixed, 'direct:coding-plan': plan } } },
    }
    applyUserPrices([{ key, origin: 'https://mixed.test', input: 0, cacheHit: 0, output: 0 }])
    try {
      const recosted = recostWithUserPrices(stats)
      expect(recosted.byModel[key]?.cost).toBe(3)
      expect(recosted.estimatedUnpricedTotal).toBeCloseTo(1.5, 12)
    } finally {
      applyUserPrices([])
    }
  })

  it('keeps account and fully subscribed cells at host cost without blocking notice removal for paid usage', () => {
    const account = { ...mystery, cost: 0.0001 }
    const stats = withSites({
      'direct:deepseek-account': account,
      'direct:coding-plan': { ...mystery, plan: true },
      'site:https://api.relay.com': mystery,
    })
    stats.byDayModels![date]!.mystery = { ...mystery, calls: 3, cacheHit: 150, cacheMiss: 150, input: 300, output: 150, cost: account.cost }
    applyUserPrices([{ key: 'mystery', input: 2, cacheHit: 0.2, output: 6 }])
    try {
      const recosted = recostWithUserPrices(stats)
      expect(recosted.byModel.mystery?.cost).toBeCloseTo(account.cost + 410 / 1_000_000, 12)
      expect(recosted.unpricedModels).not.toContain('mystery')
    } finally {
      applyUserPrices([])
    }
  })

  it('does not reuse a source-bound price for other sources of the same model', () => {
    const cell = { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 }
    const stats: UsageStats = {
      total: { calls: 3, input: 300, output: 150, cacheHit: 150, cacheMiss: 150, cost: 0.0018, reasoning: 0 },
      byModel: { flash: { ...cell, calls: 3, input: 300, cost: 0.0018, reasoning: 0 } },
      byDay: { '2026-08-21': { ...cell, calls: 3, input: 300, cost: 0.0018, reasoning: 0 } },
      byDayModels: { '2026-08-21': { flash: { ...cell, calls: 3, input: 300, cost: 0.0018 } } },
      byDayModelsSite: {
        '2026-08-21': {
          flash: {
            'site:https://api.relay.com': cell,
            'site:https://other.example': cell,
            'direct:deepseek-account': cell,
          },
        },
      },
    }
    applyUserPrices([{ key: 'flash', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 }])
    try {
      const recosted = recostWithUserPrices(stats)
      // Only the matching relay uses its bound price (¥205 / 1M); the
      // unmatched relay and protected direct/account buckets retain host cost.
      const expected = 205 / 1_000_000 + 2 * cell.cost
      expect(recosted.byDayModels?.['2026-08-21']?.flash?.cost).toBeCloseTo(expected, 12)
      expect(recosted.byModel.flash?.cost).toBeCloseTo(expected, 12)
      expect(recosted.total.cost).toBeCloseTo(expected, 12)

      applyUserPrices([
        { key: 'flash', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 },
        { key: 'flash', origin: 'https://other.example', input: 2, cacheHit: 0.2, output: 6 },
      ])
      const independentlyPriced = recostWithUserPrices(stats)
      // Independent source prices remain isolated: ¥205 + ¥410 + host ¥600 / 1M.
      expect(independentlyPriced.total.cost).toBeCloseTo((205 + 410 + 600) / 1_000_000, 12)
    } finally {
      applyUserPrices([])
    }
  })

  it('does not reuse a source-bound price for other sources of the same model', () => {
    const cell = { calls: 1, input: 100, output: 50, cacheHit: 50, cacheMiss: 50, cost: 0.0006 }
    const stats: UsageStats = {
      total: { calls: 3, input: 300, output: 150, cacheHit: 150, cacheMiss: 150, cost: 0.0018, reasoning: 0 },
      byModel: { flash: { ...cell, calls: 3, input: 300, cost: 0.0018, reasoning: 0 } },
      byDay: { '2026-08-21': { ...cell, calls: 3, input: 300, cost: 0.0018, reasoning: 0 } },
      byDayModels: { '2026-08-21': { flash: { ...cell, calls: 3, input: 300, cost: 0.0018 } } },
      byDayModelsSite: {
        '2026-08-21': {
          flash: {
            'site:https://api.relay.com': cell,
            'site:https://other.example': cell,
            'direct:deepseek-account': cell,
          },
        },
      },
    }
    applyUserPrices([{ key: 'flash', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 }])
    try {
      const recosted = recostWithUserPrices(stats)
      // Only the matching relay uses its bound price (¥205 / 1M); the
      // unmatched relay and protected direct/account buckets retain host cost.
      const expected = 205 / 1_000_000 + 2 * cell.cost
      expect(recosted.byDayModels?.['2026-08-21']?.flash?.cost).toBeCloseTo(expected, 12)
      expect(recosted.byModel.flash?.cost).toBeCloseTo(expected, 12)
      expect(recosted.total.cost).toBeCloseTo(expected, 12)

      applyUserPrices([
        { key: 'flash', origin: 'https://api.relay.com', input: 1, cacheHit: 0.1, output: 3 },
        { key: 'flash', origin: 'https://other.example', input: 2, cacheHit: 0.2, output: 6 },
      ])
      const independentlyPriced = recostWithUserPrices(stats)
      // Independent source prices remain isolated: ¥205 + ¥410 + host ¥600 / 1M.
      expect(independentlyPriced.total.cost).toBeCloseTo((205 + 410 + 600) / 1_000_000, 12)
    } finally {
      applyUserPrices([])
    }
  })

  it('blends peak and off-peak user bands at the default peak share', () => {
    // 峰档 410/1M（miss 2 / hit 0.2 / out 6），谷档 205/1M（半价）：50/50 混合。
    applyUserPrices([{ key: 'mystery', input: 2, cacheHit: 0.2, output: 6, offPeak: { input: 1, cacheHit: 0.1, output: 3 } }])
    try {
      const recosted = recostWithUserPrices(statsFixture())
      const expected = (410 / 1_000_000) * 0.5 + (205 / 1_000_000) * 0.5
      expect(recosted.byDayModels?.['2026-08-21']?.mystery?.cost).toBeCloseTo(expected, 12)
    } finally {
      applyUserPrices([])
    }
  })
})

describe('search estimates during token repricing', () => {
  const day = '2026-08-21'
  const site = 'site:https://relay.example'
  const origin = 'https://relay.example'
  const wide = { key: 'flash', input: 3, cacheHit: 0, output: 0 }
  const search = { calls: 103, searchCalls: 103, input: 0, cacheMiss: 0, cacheHit: 0, output: 0, cost: 2.06, reasoning: 0 }
  const mixed = { ...search, calls: 104, input: 1e6, cacheMiss: 1e6, cost: 7.06 }
  type Cell = NonNullable<UsageStats['byDayModels']>[string][string]
  function stats(cell: Cell, sites?: Record<string, Cell>): UsageStats {
    const row = { ...cell, reasoning: 0 }
    return { total: row, byDay: { [day]: row }, byModel: { flash: row }, byDayModels: { [day]: { flash: cell } },
      ...(sites && { byDayModelsSite: { [day]: { flash: sites } } }), searchCallEstimateCny: 0.02 }
  }
  it.each(['default', 'exact', 'legacy sole-source'])('retains 103 zero-token search estimates under %s pricing', mode => {
    applyUserPrices([mode === 'default' ? wide : { ...wide, origin }])
    try {
      const doc = stats(search, mode === 'legacy sole-source' ? undefined : { [mode === 'default' ? 'direct:deepseek' : site]: search })
      const result = recostWithUserPrices(doc)
      expect(result.total.cost).toBe(2.06)
      expect(result.byModel.flash.cost).toBe(2.06)
      expect(result.byDay[day].cost).toBe(2.06)
      expect(result.byDayModels![day].flash.cost).toBe(2.06)
      expect(result.sourceEstimatedModels).toEqual([])
      expect(result.byDayModelsSite).toBe(doc.byDayModelsSite)
    } finally { applyUserPrices([]) }
  })
  it('replaces only the mixed token subtotal at the matched source; CNY search fees survive zero, peak and off-peak prices', () => {
    const other = { ...search, calls: 1, searchCalls: 1, cost: 0.02 }
    const whole = { ...mixed, calls: 105, searchCalls: 104, cost: 7.08 }
    const doc = stats(whole, { [site]: { ...mixed, searchCostCny: 2.06 }, 'direct:deepseek': other })
    try {
      for (const input of [0, 3]) {
        applyUserPrices([{ ...wide, origin, input, offPeak: { ...wide, input: input * 3 } }])
        expect(recostWithUserPrices(doc).total.cost).toBeCloseTo(2.08 + input * 2, 12)
      }
    } finally { applyUserPrices([]) }
  })
  it('uses the stored historical fee across rate changes, including disabled estimation', () => {
    applyUserPrices([wide])
    try {
      for (const fee of [0, 0.77]) {
        const doc = stats({ ...mixed, cost: fee + 5, searchCostCny: fee })
        expect(recostWithUserPrices({ ...doc, staleLedgerSessions: 1 }).total.cost).toBeCloseTo(3 + fee, 12)
      }
      expect(recostWithUserPrices({ ...stats(search), searchCallEstimateCny: 0.5 }).total.cost).toBe(2.06)
    } finally { applyUserPrices([]) }
  })
  it('reprices two recorded rates independently of one stale session and retains only the ambiguous cell at host cost', () => {
    const modern = { ...mixed, searchCalls: 2, calls: 3, cost: 5.50, searchCostCny: 0.50 }
    const historic = { ...modern, cost: 5.06, searchCostCny: 0.06 }
    const legacy = { ...mixed, searchCalls: 2, calls: 3, cost: 5.16 }
    const whole = { ...mixed, calls: 9, searchCalls: 6, input: 3e6, cacheMiss: 3e6, cost: 15.72 }
    const doc = stats(whole, { [site]: modern, 'direct:archive': historic, 'direct:legacy': legacy })
    applyUserPrices([wide])
    try {
      for (const staleLedgerSessions of [1, 0]) {
        const result = recostWithUserPrices({ ...doc, searchCallEstimateCny: 0.25, staleLedgerSessions, unpricedModels: ['flash'] })
        expect(result.total.cost).toBeCloseTo(3.50 + 3.06 + 5.16, 12)
        expect(result.byModel.flash.cost).toBe(result.total.cost)
        expect(result.unpricedModels).toContain('flash')
      }
    } finally { applyUserPrices([]) }
  })
  it('retains old mixed host cost and its notice if the search fee cannot be separated', () => {
    applyUserPrices([{ ...wide, origin }])
    try {
      const unknown = stats(mixed)
      delete unknown.searchCallEstimateCny
      for (const doc of [unknown, { ...stats(mixed), staleLedgerSessions: 1 }, stats({ ...mixed, searchCostCny: null }), { ...stats(mixed), searchCallEstimateCny: 2 }]) {
        const result = recostWithUserPrices({ ...doc, unpricedModels: ['flash'] })
        expect(result.total.cost).toBe(mixed.cost)
        expect(result.unpricedModels).toEqual(['flash'])
        expect(result.sourceEstimatedModels).toEqual([])
        expect(result.estimatedUnpricedTotal).toBe(0)
      }
    } finally { applyUserPrices([]) }
  })
  it('hiding a historical search bucket removes only its stored count and fee', () => {
    const visible = { ...mixed, searchCostCny: 2.06 }
    const hidden = { ...search, searchCostCny: 1.03, cost: 1.03 }
    const whole = { ...mixed, calls: 207, searchCalls: 206, searchCostCny: 3.09, cost: 8.09 }
    const filtered = filterStatsByChannels(stats(whole, { 'direct:deepseek': hidden, [site]: visible }), new Set(['direct:deepseek']))
    expect(filtered.total.searchCalls).toBe(103)
    expect(filtered.total.searchCostCny).toBeCloseTo(2.06, 12)
    applyUserPrices([wide])
    try { expect(recostWithUserPrices(filtered).total.cost).toBeCloseTo(5.06, 12) }
    finally { applyUserPrices([]) }
  })
})

describe('originsMatch / normalizeOriginInput', () => {
  it('normalizes protocol, path, case and trailing slash before comparing', () => {
    expect(originsMatch('api.relay.com', 'https://api.relay.com')).toBe(true)
    expect(originsMatch('https://API.Relay.com/v1/', 'https://api.relay.com')).toBe(true)
    expect(originsMatch('https://api.relay.com', 'https://api.other.com')).toBe(false)
    expect(originsMatch('https://api.relay.com', 'http://api.relay.com')).toBe(false)
    // 规范化输出：补协议、取 origin、去路径。
    expect(normalizeOriginInput('api.relay.com/v1/')).toBe('https://api.relay.com')
  })
})

describe('lastSevenDays', () => {
  it('returns seven entries ending today, filling gaps with zero', () => {
    const today = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
    const days = lastSevenDays({ [stamp]: { cost: 1.5 } })
    expect(days).toHaveLength(7)
    expect(days.at(-1)).toEqual({ date: stamp, cost: 1.5 })
    // 其余六天无记录补 0。
    expect(days.slice(0, 6).every(d => d.cost === 0)).toBe(true)
  })
})

describe('sinceMondayOf (issue #39)', () => {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stampOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

  it('sums only from Monday on a Wednesday (natural week, not rolling 7d)', () => {
    // 2026-09-09 是周三：本周 = 周三 + 周二 + 周一，各日独立计值。
    const byDay: Record<string, { cost: number }> = {}
    for (let d = 1; d <= 9; d += 1) byDay[`2026-09-${pad(d)}`] = { cost: d }
    expect(sinceMondayOf(byDay, '2026-09-09')).toBe(7 + 8 + 9)
  })

  it('equals the single day on a Monday', () => {
    // 2026-09-07 是周一：本周 = 当日，不再卷进上周（近 7 天口径的错位）。
    const byDay: Record<string, { cost: number }> = {}
    for (let d = 1; d <= 7; d += 1) byDay[`2026-09-${pad(d)}`] = { cost: d }
    expect(sinceMondayOf(byDay, '2026-09-07')).toBe(7)
  })

  it('covers the whole week on a Sunday', () => {
    // 2026-09-13 是周日：本周 = 周一(7) 到周日(13) 七天合计。
    const byDay: Record<string, { cost: number }> = {}
    for (let d = 7; d <= 13; d += 1) byDay[`2026-09-${pad(d)}`] = { cost: d }
    expect(sinceMondayOf(byDay, '2026-09-13')).toBe(7 + 8 + 9 + 10 + 11 + 12 + 13)
  })

  it('picks the token dimension via the pick accessor', () => {
    const byDay: Record<string, { input: number; output: number }> = {
      '2026-09-07': { input: 10, output: 1 },
      '2026-09-08': { input: 20, output: 2 },
    }
    expect(sinceMondayOf(byDay, '2026-09-08', (r) => r.input + r.output)).toBe(33)
  })
})
