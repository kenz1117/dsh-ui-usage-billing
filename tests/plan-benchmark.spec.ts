// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { applyBuiltinCatalog, applyLivePricing, USD_TO_CNY } from '../src/client/pricing.ts'
import { UsageHeatmap } from '../src/client/heatmap.tsx'
import { TrendChart } from '../src/client/TrendChart.tsx'
import { RoundCostChart } from '../src/client/round-chart.tsx'
import {
  BUILTIN_BENCHMARK_PRICES,
  pricePlanCell,
  pricePlanTurn,
  sumPlanRange,
  summarizePlanEstimates,
} from '../src/client/domain/plan-benchmark.ts'
import type { UsageStats } from '../src/client/domain/types.ts'
import {
  DEFAULT_PLAN_ESTIMATE_PREFS,
  PLAN_BENCHMARK_IDS,
  PLAN_ESTIMATE_PREF_EVENT,
  PLAN_ESTIMATE_STORAGE_KEY,
  loadPlanEstimatePrefs,
  savePlanEstimatePrefs,
} from '../src/client/usage-billing-settings.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

function emptyStats(): UsageStats {
  return {
    total: { calls: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0 },
    byModel: {},
    byDay: {},
    byDayModels: {},
    byDayModelsSite: {},
  }
}

beforeEach(() => {
  localStorage.clear()
  applyLivePricing({ source: 'builtin' })
})

afterEach(() => {
  cleanup()
  applyLivePricing({ source: 'builtin' })
  vi.restoreAllMocks()
})

describe('plan-benchmark settings store', () => {
  it('defaults to disabled with official benchmark and handles corrupted storage', () => {
    expect(loadPlanEstimatePrefs()).toEqual(DEFAULT_PLAN_ESTIMATE_PREFS)
    localStorage.setItem(PLAN_ESTIMATE_STORAGE_KEY, '{bad-json')
    expect(loadPlanEstimatePrefs()).toEqual(DEFAULT_PLAN_ESTIMATE_PREFS)
    localStorage.setItem(PLAN_ESTIMATE_STORAGE_KEY, JSON.stringify({
      enabled: true,
      benchmark: 'unknown-provider',
      sites: ['direct:opencode-go', '', 'direct:opencode-go'],
    }))
    expect(loadPlanEstimatePrefs()).toEqual({
      enabled: true,
      benchmark: 'official',
      sites: ['direct:opencode-go'],
    })
  })

  it('persists prefs across all 4 benchmarks and broadcasts change events', () => {
    const listener = vi.fn()
    window.addEventListener(PLAN_ESTIMATE_PREF_EVENT, listener)
    for (const benchmark of PLAN_BENCHMARK_IDS) {
      savePlanEstimatePrefs({ enabled: true, benchmark, sites: ['direct:opencode-go'] })
      expect(loadPlanEstimatePrefs()).toEqual({
        enabled: true,
        benchmark,
        sites: ['direct:opencode-go'],
      })
    }
    expect(listener).toHaveBeenCalledTimes(PLAN_BENCHMARK_IDS.length)
    window.removeEventListener(PLAN_ESTIMATE_PREF_EVENT, listener)
  })
})

describe('pricePlanCell', () => {
  // 2026-12-15 为周二（工作日，适用 DeepSeek 峰谷双档）：
  // flash 谷档 = input 1, hit 0.02, output 4；峰档 = 2, 0.04, 8 (CNY/1M)
  const weekday = '2026-12-15'
  const cell = {
    calls: 2,
    input: 2_000_000,
    output: 400_000,
    cacheHit: 1_000_000,
    cacheMiss: 1_000_000,
    cost: 0,
    plan: true,
    planTierTokens: {
      peak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 },
      offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 },
    },
  }

  it('computes exact peak and off-peak totals plus peakSavings for official benchmark', () => {
    const res = pricePlanCell('flash', cell, weekday, 'official')
    // peak = 0.5*2 + 0.5*0.04 + 0.2*8 = 2.62 CNY
    // offPeak = 0.5*1 + 0.5*0.02 + 0.2*4 = 1.31 CNY
    expect(res.peak).toBeCloseTo(2.62, 6)
    expect(res.offPeak).toBeCloseTo(1.31, 6)
    expect(res.total).toBeCloseTo(3.93, 6)
    expect(res.peakSavings).toBeCloseTo(1.31, 6)
    expect(res.fellBackToOfficial).toBe(false)
  })

  it('calculates opencode-go, opencode PAYG, and alibaba-cn in CNY using USD rates while retaining tier split', () => {
    const go = pricePlanCell('flash', cell, weekday, 'opencode-go')
    const goRate = BUILTIN_BENCHMARK_PRICES['opencode-go'].flash!
    const expectedGoHalf = ((0.5 * goRate.input) + (0.5 * goRate.cacheHit) + (0.2 * goRate.output)) * USD_TO_CNY
    expect(go.peak).toBeCloseTo(expectedGoHalf, 6)
    expect(go.offPeak).toBeCloseTo(expectedGoHalf, 6)
    expect(go.peakSavings).toBe(0)
    expect(go.fellBackToOfficial).toBe(false)

    const oc = pricePlanCell('flash', cell, weekday, 'opencode')
    const ali = pricePlanCell('flash', cell, weekday, 'alibaba-cn')
    expect(oc.total).toBeGreaterThan(0)
    expect(ali.total).toBeGreaterThan(go.total)
    expect(oc.total).not.toBeCloseTo(go.total, 4)
  })

  it('prefers live benchmarkPrices when applied via applyLivePricing', () => {
    applyLivePricing({
      source: 'live',
      rate: 7.0,
      benchmarkPrices: {
        opencode: { flash: { input: 0.5, cacheHit: 0.05, output: 2.0 } },
      },
    })
    const liveRes = pricePlanCell('flash', cell, weekday, 'opencode')
    // 每半边：0.5M*0.5 + 0.5M*0.05 + 0.2M*2.0 = 0.675 USD → ×7.0 = 4.725 CNY；合计 9.45
    expect(liveRes.peak).toBeCloseTo(4.725, 6)
    expect(liveRes.total).toBeCloseTo(9.45, 6)
  })

  it('falls back to official rates when selected provider lacks the model', () => {
    const res = pricePlanCell('muse-spark-1.3-contributor', cell, weekday, 'alibaba-cn')
    const officialRes = pricePlanCell('muse-spark-1.3-contributor', cell, weekday, 'official')
    expect(res.fellBackToOfficial).toBe(true)
    expect(res.total).toBeCloseTo(officialRes.total, 6)
  })

  it('prices legacy cells without planTierTokens conservatively (weekend all off-peak)', () => {
    const weekend = '2026-12-13' // 周日全天低谷
    const legacyCell = {
      calls: 1,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      cost: 0,
      plan: true,
    }
    const res = pricePlanCell('flash', legacyCell, weekend, 'official')
    expect(res.peak).toBe(0)
    expect(res.offPeak).toBeCloseTo(1.31, 6)
    expect(res.total).toBeCloseTo(1.31, 6)
  })
})

describe('summarizePlanEstimates', () => {
  it('rolls up today/yesterday/week/month/all, filters channels, and skips unknown or cash-only cells', () => {
    const today = '2026-12-15'
    const yesterday = '2026-12-14'
    const lastWeek = '2026-12-09'
    const stats = emptyStats()
    stats.byModel = {
      flash: { calls: 4, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0, plan: true },
    }
    stats.byDayModelsSite = {
      [today]: {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: { peak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 } },
          },
          'direct:kimi-coding': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: { offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 } },
          },
          unknown: {
            calls: 2, input: 9_000_000, output: 9_000_000, cacheHit: 0, cacheMiss: 9_000_000, cost: 0,
          },
        },
      },
      [yesterday]: {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: { offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 } },
          },
        },
      },
      [lastWeek]: {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: { offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cacheWrite: 0 } },
          },
        },
      },
    }

    const allChannels = summarizePlanEstimates(stats, { benchmark: 'official', sites: [] }, today)
    expect(allChannels.availableSites).toEqual(['direct:kimi-coding', 'direct:opencode-go'])
    expect(allChannels.today.peak).toBeCloseTo(2.62, 6)
    expect(allChannels.today.offPeak).toBeCloseTo(1.31, 6)
    expect(allChannels.today.total).toBeCloseTo(3.93, 6)
    expect(allChannels.yesterday.total).toBeCloseTo(1.31, 6)
    // 本周（2026-12-14 周一起）不含 2026-12-09
    expect(allChannels.week.total).toBeCloseTo(5.24, 6)
    expect(allChannels.month.total).toBeCloseTo(6.55, 6)
    expect(allChannels.all.total).toBeCloseTo(6.55, 6)

    const onlyGo = summarizePlanEstimates(stats, { benchmark: 'official', sites: ['direct:opencode-go'] }, today)
    expect(onlyGo.availableSites).toEqual(['direct:kimi-coding', 'direct:opencode-go'])
    expect(onlyGo.today.total).toBeCloseTo(2.62, 6)
    expect(onlyGo.week.total).toBeCloseTo(3.93, 6)
    expect(onlyGo.year.total).toBeCloseTo(5.24, 6)
    expect(onlyGo.byDayModel[today]?.flash).toBeCloseTo(2.62, 6)

    expect(sumPlanRange(onlyGo, today, 'today').total).toBeCloseTo(2.62, 6)
    expect(sumPlanRange(onlyGo, today, '7d').total).toBeCloseTo(5.24, 6)
    expect(sumPlanRange(onlyGo, today, 'week').total).toBeCloseTo(3.93, 6)
    expect(sumPlanRange(onlyGo, today, 'month').total).toBeCloseTo(5.24, 6)
    expect(sumPlanRange(onlyGo, today, 'all').total).toBeCloseTo(5.24, 6)
    expect(sumPlanRange(onlyGo, today, 'custom', { start: '2026-12-09', end: '2026-12-14' }).total).toBeCloseTo(2.62, 6)
  })
})

describe('pricePlanTurn', () => {
  it('prices subscription turns by exact peak/offPeak timestamp while leaving cash turns untouched', () => {
    const stats = emptyStats()
    const peakMs = new Date(2026, 11, 15, 10, 0, 0).getTime()
    const offPeakMs = new Date(2026, 11, 15, 20, 0, 0).getTime()

    const peakTurn = pricePlanTurn({
      model: 'flash',
      cost: 0,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: peakMs,
      plan: true,
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: [] })
    expect(peakTurn.isPlan).toBe(true)
    expect(peakTurn.planCost).toBeCloseTo(2.62, 6)

    const offTurn = pricePlanTurn({
      model: 'flash',
      cost: 0,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: offPeakMs,
      plan: true,
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: [] })
    expect(offTurn.isPlan).toBe(true)
    expect(offTurn.planCost).toBeCloseTo(1.31, 6)

    // 通道过滤生效时不计入非选中通道的轮次
    const filteredOut = pricePlanTurn({
      model: 'flash',
      cost: 0,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: peakMs,
      plan: true,
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: ['direct:minimax-cn'] })
    expect(filteredOut).toEqual({ planCost: 0, isPlan: false })

    // 已有现金支出的轮次绝不重复叠加
    const cashTurn = pricePlanTurn({
      model: 'flash',
      cost: 1.5,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: peakMs,
      plan: true,
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: [] })
    expect(cashTurn).toEqual({ planCost: 0, isPlan: false })

    // 旧快照无 turn.plan 字段时，可从 byDayModelsSite 自动识别
    stats.byDayModelsSite = {
      '2026-12-15': {
        flash: {
          'site:https://opencode.ai': { calls: 1, input: 1000, output: 200, cacheHit: 0, cacheMiss: 1000, cost: 0, plan: true },
        },
      },
    }
    const legacyTurn = pricePlanTurn({
      model: 'flash',
      cost: 0,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: offPeakMs,
    }, stats, { benchmark: 'official', sites: [] })
    expect(legacyTurn.isPlan).toBe(true)
    expect(legacyTurn.planCost).toBeCloseTo(1.31, 6)
  })
})

describe('plan split annotations in heatmap, trend, and round chart', () => {
  it('renders out-of-plan and in-plan split labels when plan amounts exist', () => {
    const hm = render(createElement(UsageHeatmap, {
      days: [
        { date: '2026-12-15', value: 15.68, cashValue: 0, planValue: 15.68 },
        { date: '2026-12-14', value: 20, cashValue: 5, planValue: 15 },
      ],
      currency: 'cny',
      now: new Date(2026, 11, 15, 12, 0, 0),
      t: (k) => k,
    }))
    const cells = hm.getAllByTestId('heatmap-cell')
    const day15 = cells.find(c => c.getAttribute('aria-label')?.startsWith('2026-12-15:'))
    const day14 = cells.find(c => c.getAttribute('aria-label')?.startsWith('2026-12-14:'))
    expect(day15?.getAttribute('aria-label')).toContain('（套餐内额度）')
    expect(day14?.getAttribute('aria-label')).toContain('（套餐外 ¥5.00 · 套餐内 ¥15.0')

    cleanup()

    const tc = render(createElement(TrendChart, {
      data: [{
        date: '2026-12-15',
        cost: 20,
        calls: 10,
        byModel: { flash: 20 },
        cashCost: 5,
        planCost: 15,
        planByModel: { flash: 15 },
      }],
      models: [{ key: 'flash', name: 'DeepSeek V4.1 Flash', color: '#4f8cff' }],
      currency: 'cny',
    }))
    const svg = tc.container.querySelector('svg')!
    svg.getBoundingClientRect = () => new DOMRect(0, 0, 680, 220)
    fireEvent.mouseMove(svg, { clientX: 340, clientY: 110 })
    expect(tc.container.textContent).toContain('外 ¥5.00 · 内 ¥15.0')
    expect(tc.container.textContent).toContain('（套餐外 ¥5.00 · 套餐内 ¥15.0')

    cleanup()

    const rc = render(createElement(RoundCostChart, {
      rounds: [{
        sessionId: 's1',
        turn: 1,
        model: 'flash',
        cost: 1.31,
        cashCost: 0,
        planCost: 1.31,
        plan: true,
        input: 1000,
        output: 200,
        cacheHit: 500,
        cacheMiss: 500,
        startedAt: new Date(2026, 11, 15, 20, 0, 0).getTime(),
      }],
      flags: [],
      currency: 'cny',
      t: (k) => k,
      planLabels: { parenBoth: '（套餐外 {cash} · 套餐内 {plan}）', parenOnly: '（套餐内额度）', legend: '浅蓝柱 = 套餐内额度（官网价）' },
    }))
    expect(rc.getByTestId('round-bar').getAttribute('title')).toContain('¥1.31（套餐内额度）')
    expect(rc.getByTestId('rounds-plan-legend').textContent).toContain('浅蓝柱 = 套餐内额度')
  })
})
