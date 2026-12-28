// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { applyBuiltinCatalog, applyLivePricing, dayProbeMs } from '../src/client/pricing.ts'
import { UsageHeatmap } from '../src/client/heatmap.tsx'
import { TrendChart } from '../src/client/TrendChart.tsx'
import { RoundCostChart } from '../src/client/round-chart.tsx'
import {
  dayProbeOf,
  emptyPlanEstimateSummary,
  isBenchmarkAvailable,
  pricePlanCell,
  pricePlanTurn,
  providerBenchmarkPrice,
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

/**
 * 宿主时区固定为北京时间：日键按它解释、探针按它取，用例不随运行机器的时区变
 * （CI 是 UTC，开发机多为 Asia/Shanghai——按本机时区造时刻的用例两边结果不同）。
 */
const HOST_ZONE: NonNullable<UsageStats['timezone']> = { name: 'Asia/Shanghai', offset: 'UTC+08:00' }
const probe = dayProbeOf(HOST_ZONE)

function emptyStats(): UsageStats {
  return {
    total: { calls: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0 },
    byModel: {},
    byDay: {},
    byDayModels: {},
    byDayModelsSite: {},
    timezone: HOST_ZONE,
  }
}

const LIVE_BENCHMARK_FIXTURE = {
  source: 'live' as const,
  rate: 7.0,
  rateEur: 8.0,
  benchmarkPrices: {
    'opencode-go': { flash: { input: 0.15, cacheHit: 0.003, output: 0.6 } },
    opencode: { flash: { input: 0.5, cacheHit: 0.05, output: 2.0 } },
    'alibaba-cn': { flash: { input: 0.3, cacheHit: 0.015, output: 1.2 } },
  },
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
      peak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 },
      offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 },
    },
  }

  it('computes exact peak and off-peak totals plus peakSavings for official benchmark', () => {
    const res = pricePlanCell('flash', cell, weekday, 'official', probe)
    // peak = 0.5*2 + 0.5*0.04 + 0.2*8 = 2.62 CNY
    // offPeak = 0.5*1 + 0.5*0.02 + 0.2*4 = 1.31 CNY
    expect(res.peak).toBeCloseTo(2.62, 6)
    expect(res.offPeak).toBeCloseTo(1.31, 6)
    expect(res.total).toBeCloseTo(3.93, 6)
    expect(res.peakSavings).toBeCloseTo(1.31, 6)
    expect(res.fellBackToOfficial).toBe(false)
    expect(res.unavailable).toBe(false)
    expect(res.precision).toBe('exact')
  })

  it('reports unavailable when third-party live rates have not been fetched (no client hardcoded table)', () => {
    expect(isBenchmarkAvailable('official')).toBe(true)
    expect(isBenchmarkAvailable('opencode-go')).toBe(false)
    expect(providerBenchmarkPrice('opencode-go', 'flash')).toBeUndefined()

    const go = pricePlanCell('flash', cell, weekday, 'opencode-go', probe)
    expect(go).toEqual({
      total: 0,
      peak: 0,
      offPeak: 0,
      peakSavings: 0,
      fellBackToOfficial: false,
      unavailable: true,
      precision: 'exact',
    })
  })

  it('calculates third-party flat-rate benchmarks in CNY via FX without fake peak/off-peak split', () => {
    applyLivePricing(LIVE_BENCHMARK_FIXTURE)
    expect(isBenchmarkAvailable('opencode-go')).toBe(true)

    const go = pricePlanCell('flash', cell, weekday, 'opencode-go', probe)
    // peak+offPeak 合计：1M cacheMiss*0.15 + 1M cacheHit*0.003 + 0.4M output*0.6 = 0.393 USD × 7.0 = 2.751 CNY
    expect(go.total).toBeCloseTo(2.751, 6)
    expect(go.peak).toBe(0)
    expect(go.offPeak).toBe(0)
    expect(go.peakSavings).toBe(0)
    expect(go.unavailable).toBe(false)

    const oc = pricePlanCell('flash', cell, weekday, 'opencode', probe)
    // (1*0.5 + 1*0.05 + 0.4*2.0) * 7.0 = 1.35 * 7.0 = 9.45 CNY
    expect(oc.total).toBeCloseTo(9.45, 6)
    expect(oc.peak).toBe(0)
    expect(oc.offPeak).toBe(0)

    const ali = pricePlanCell('flash', cell, weekday, 'alibaba-cn', probe)
    expect(ali.total).toBeGreaterThan(go.total)
  })

  it('prices only planTierTokens on mixed cells so cash tokens are never double-counted', () => {
    applyLivePricing(LIVE_BENCHMARK_FIXTURE)
    const mixedCell = {
      calls: 4,
      // 总格含 9M 现金按量输入 + 2M 订阅输入
      input: 11_000_000,
      output: 2_000_000,
      cacheHit: 1_000_000,
      cacheMiss: 10_000_000,
      cost: 25,
      planCalls: 2,
      planTierTokens: cell.planTierTokens,
    }
    const pureGo = pricePlanCell('flash', cell, weekday, 'opencode-go', probe)
    const mixedGo = pricePlanCell('flash', mixedCell, weekday, 'opencode-go', probe)
    expect(mixedGo.total).toBeCloseTo(pureGo.total, 6)
  })

  it('falls back to official rates when selected live provider lacks the model', () => {
    applyLivePricing(LIVE_BENCHMARK_FIXTURE)
    const res = pricePlanCell('pro', cell, weekday, 'alibaba-cn', probe)
    const officialRes = pricePlanCell('pro', cell, weekday, 'official', probe)
    expect(res.fellBackToOfficial).toBe(true)
    expect(res.unavailable).toBe(false)
    expect(res.total).toBeCloseTo(officialRes.total, 6)
  })

  it('propagates 3-tier precision across exact, session-ratio, and approx cells', () => {
    const weekend = '2026-12-13' // 周日全天低谷 → exact
    const legacyCell = {
      calls: 1,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      cost: 0,
      plan: true,
    }
    const weekendRes = pricePlanCell('flash', legacyCell, weekend, 'official', probe)
    expect(weekendRes.precision).toBe('exact')
    expect(weekendRes.peak).toBe(0)
    expect(weekendRes.offPeak).toBeCloseTo(1.31, 6)

    const weekdayApprox = pricePlanCell('flash', legacyCell, weekday, 'official', probe)
    expect(weekdayApprox.precision).toBe('approx')

    const sessionRatioCell = {
      ...cell,
      planTierTokens: { ...cell.planTierTokens, source: 'session-ratio' as const },
    }
    const sessionRatioRes = pricePlanCell('flash', sessionRatioCell, weekday, 'official', probe)
    expect(sessionRatioRes.precision).toBe('session-ratio')
  })
})

describe('dayProbeOf（折算探针按宿主时区取当天起点）', () => {
  // 旧快照没有逐调用档位明细的格子：「整日低谷」与否由「日键内北京时间 10:00」这一个探针判定。
  const legacyCell = {
    calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
  }
  const NEW_YORK: NonNullable<UsageStats['timezone']> = { name: 'America/New_York', offset: 'UTC-05:00' }

  it('lands the probe on the Beijing hour inside the host day, whatever the browser timezone', () => {
    // 宿主在北京：2026-12-15 的探针就是当天 10:00（02:00Z）。
    expect(dayProbeOf(HOST_ZONE)('2026-12-15', 10)).toBe(Date.parse('2026-12-15T02:00:00Z'))
    // 宿主在纽约（UTC-5）：这一个宿主日（北京时间 12-15 13:00 ~ 12-16 13:00）里的「北京时间 10:00」是 12-16 的 10:00，
    // 而「北京时间 20:00」仍在 12-15 当天。
    expect(dayProbeOf(NEW_YORK)('2026-12-15', 10)).toBe(Date.parse('2026-12-16T02:00:00Z'))
    expect(dayProbeOf(NEW_YORK)('2026-12-15', 20)).toBe(Date.parse('2026-12-15T12:00:00Z'))
    // 浏览器的 ICU 不认识时区名（老宿主可能给出）：按偏移量取，不按浏览器本地时区。
    expect(dayProbeOf({ name: 'unknown-zone', offset: 'UTC-05:00' })('2026-12-15', 10)).toBe(Date.parse('2026-12-16T02:00:00Z'))
  })

  it('prices a legacy cell by the host day, not by the browser day', () => {
    // 2026-12-13 是周日。宿主在北京：当天 10:00 是周日 → 整日低谷（exact）。
    // 宿主在纽约：这一个宿主日里的「北京时间 10:00」落在周一 12-14 → 按工作日近似拆分（approx）。
    // 修之前起点按浏览器本地时区取：同一份文档在不同时区的浏览器里 precision 不同。
    expect(pricePlanCell('flash', legacyCell, '2026-12-13', 'official', probe).precision).toBe('exact')
    expect(pricePlanCell('flash', legacyCell, '2026-12-13', 'official', dayProbeOf(NEW_YORK)).precision).toBe('approx')
  })

  it('dayProbeMs returns the Beijing hour inside the day that starts at the given instant, NaN for an invalid start', () => {
    expect(dayProbeMs(Date.parse('2026-12-15T00:00:00+08:00'), 10)).toBe(Date.parse('2026-12-15T10:00:00+08:00'))
    expect(dayProbeMs(Date.parse('2026-12-15T05:00:00Z'), 10)).toBe(Date.parse('2026-12-16T02:00:00Z'))
    expect(dayProbeMs(Number.NaN, 10)).toBeNaN()
  })
})

describe('summarizePlanEstimates', () => {
  it('rolls up periods, filters channels, skips unknown/cash cells, and propagates worst precision', () => {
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
            planTierTokens: { peak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 } },
          },
          'direct:kimi-coding': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: {
              offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 },
              source: 'session-ratio',
            },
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
            planTierTokens: { offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 } },
          },
        },
      },
      [lastWeek]: {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
            planTierTokens: { offPeak: { input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000 } },
          },
        },
      },
    }

    const allChannels = summarizePlanEstimates(stats, { benchmark: 'official', sites: [] }, today)
    expect(allChannels.hasTierSplit).toBe(true)
    expect(allChannels.unavailable).toBe(false)
    expect(allChannels.availableSites).toEqual(['direct:kimi-coding', 'direct:opencode-go'])
    expect(allChannels.today.peak).toBeCloseTo(2.62, 6)
    expect(allChannels.today.offPeak).toBeCloseTo(1.31, 6)
    expect(allChannels.today.total).toBeCloseTo(3.93, 6)
    expect(allChannels.today.precision).toBe('session-ratio')
    expect(allChannels.yesterday.total).toBeCloseTo(1.31, 6)
    expect(allChannels.yesterday.precision).toBe('exact')
    expect(allChannels.week.total).toBeCloseTo(5.24, 6)
    expect(allChannels.month.total).toBeCloseTo(6.55, 6)
    expect(allChannels.all.total).toBeCloseTo(6.55, 6)

    const onlyGo = summarizePlanEstimates(stats, { benchmark: 'official', sites: ['direct:opencode-go'] }, today)
    expect(onlyGo.availableSites).toEqual(['direct:kimi-coding', 'direct:opencode-go'])
    expect(onlyGo.today.precision).toBe('exact')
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

    // 未拉取 models.dev 基准价时，保留 availableSites 但返回 unavailable 且不计算折算金额
    const unavailGo = summarizePlanEstimates(stats, { benchmark: 'opencode-go', sites: [] }, today)
    expect(unavailGo.unavailable).toBe(true)
    expect(unavailGo.hasTierSplit).toBe(false)
    expect(unavailGo.availableSites).toEqual(['direct:kimi-coding', 'direct:opencode-go'])
    expect(unavailGo.all.total).toBe(0)

    const empty = emptyPlanEstimateSummary('opencode')
    expect(empty.unavailable).toBe(true)
    expect(empty.hasTierSplit).toBe(false)
    expect(empty.all.total).toBe(0)
  })
})

describe('pricePlanTurn', () => {
  it('prices subscription turns by exact peak/offPeak timestamp while skipping cash/mixed turns', () => {
    const stats = emptyStats()
    // 显式北京时间：10:00 高峰、20:00 低谷（new Date(年, 月, …) 按本机时区解释，在 UTC 的机器上 10:00 落在 18:00 边界外）。
    const peakMs = Date.parse('2026-12-15T10:00:00+08:00')
    const offPeakMs = Date.parse('2026-12-15T20:00:00+08:00')

    const peakTurn = pricePlanTurn({
      model: 'flash',
      cost: 0,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: peakMs,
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
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: ['direct:minimax-cn'] })
    expect(filteredOut).toEqual({ planCost: 0, isPlan: false })

    // 混合轮次（cost > 0，即使带 planSite）在轮级跳过折算，避免与格级重复/错配
    const mixedTurn = pricePlanTurn({
      model: 'flash',
      cost: 1.5,
      input: 1_000_000,
      output: 200_000,
      cacheHit: 500_000,
      cacheMiss: 500_000,
      startedAt: peakMs,
      planSite: 'site:https://opencode.ai',
    }, stats, { benchmark: 'official', sites: [] })
    expect(mixedTurn).toEqual({ planCost: 0, isPlan: false })

    // 旧快照无 turn.planSite 字段时，可从 byDayModelsSite 自动识别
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

describe('alibaba-cn built-in CN catalog priority & cacheHitEstimated propagation (B2)', () => {
  it('prices catalogued Qwen models from built-in CN RMB rates even when models.dev is offline or FX changes', () => {
    const qwenCell: PlanCellInput = {
      calls: 1,
      input: 1_000_000,
      output: 1_000_000,
      cacheHit: 0,
      cacheMiss: 1_000_000,
      cost: 0,
      plan: true,
    }
    // 离线态（无 benchmarkPrices）：qwen4-max 仍命中内置官方 CN 价（10 + 30 = 40 CNY），flash 不可用。
    applyLivePricing({ source: 'builtin' })
    const qwenOffline = pricePlanCell('qwen4-max', qwenCell, '2026-12-15', 'alibaba-cn', probe)
    expect(qwenOffline.unavailable).toBe(false)
    expect(qwenOffline.fellBackToOfficial).toBe(false)
    expect(qwenOffline.cacheHitEstimated).toBe(false)
    expect(qwenOffline.total).toBeCloseTo(40, 6)

    const flashOffline = pricePlanCell('flash', qwenCell, '2026-12-15', 'alibaba-cn', probe)
    expect(flashOffline.unavailable).toBe(true)

    // 在线态且 USD 汇率波动 + models.dev 报不同单价：qwen4-max 仍保持 40 CNY；flash 走 models.dev × 汇率。
    applyLivePricing({
      source: 'live',
      rate: 10,
      benchmarkPrices: {
        'alibaba-cn': {
          'qwen4-max': { input: 99, cacheHit: 99, output: 99 },
          flash: { input: 0.3, cacheHit: 0.03, output: 1.2, cacheHitEstimated: true },
        },
      },
    })
    const qwenLive = pricePlanCell('qwen4-max', qwenCell, '2026-12-15', 'alibaba-cn', probe)
    expect(qwenLive.total).toBeCloseTo(40, 6)
    expect(qwenLive.cacheHitEstimated).toBe(false)

    const flashLive = pricePlanCell('flash', qwenCell, '2026-12-15', 'alibaba-cn', probe)
    expect(flashLive.unavailable).toBe(false)
    expect(flashLive.total).toBeCloseTo((0.3 + 1.2) * 10, 6)
    expect(flashLive.cacheHitEstimated).toBe(true)
  })

  it('propagates hasEstimatedCacheHit on summarizePlanEstimates', () => {
    applyLivePricing({
      source: 'live',
      rate: 7,
      benchmarkPrices: {
        'opencode-go': {
          flash: { input: 0.2, cacheHit: 0.02, output: 0.8, cacheHitEstimated: true },
        },
      },
    })
    const stats = emptyStats()
    stats.byDayModelsSite = {
      '2026-12-15': {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 500_000, cacheHit: 0, cacheMiss: 1_000_000, cost: 0, plan: true,
          },
        },
      },
    }
    const summary = summarizePlanEstimates(stats, { benchmark: 'opencode-go', sites: [] }, '2026-12-15')
    expect(summary.hasEstimatedCacheHit).toBe(true)
  })
})

describe('parallel plan equivalent display in heatmap, trend, and round chart', () => {
  it('renders parallel plan equivalent labels/bars without altering real spend values or heat levels', () => {
    const hm = render(createElement(UsageHeatmap, {
      days: [
        { date: '2026-12-15', value: 0, planEquivalent: 15.68 },
        { date: '2026-12-14', value: 5, planEquivalent: 15 },
      ],
      currency: 'cny',
      // 与生产一致：热力图按浏览器本地日认「今天」，宿主日键由生产侧喂成本地正午（`new Date(today + 'T12:00:00')`）。
      now: new Date(2026, 11, 15, 12, 0, 0),
      t: (k) => k,
      planLabels: { equivParen: '（套餐折算 {plan}）' },
    }))
    const cells = hm.getAllByTestId('heatmap-cell')
    const day15 = cells.find(c => c.getAttribute('aria-label')?.startsWith('2026-12-15:'))
    const day14 = cells.find(c => c.getAttribute('aria-label')?.startsWith('2026-12-14:'))
    // 实付 0 的纯套餐日色阶仍为 0，不受折算影响；悬停并列标注折算额
    expect(day15?.getAttribute('data-level')).toBe('0')
    expect(day15?.getAttribute('aria-label')).toContain('¥0（套餐折算 ¥15.7）')
    expect(day14?.getAttribute('aria-label')).toContain('¥5.00（套餐折算 ¥15.0）')

    cleanup()

    const tc = render(createElement(TrendChart, {
      data: [{
        date: '2026-12-15',
        cost: 5,
        calls: 10,
        byModel: { flash: 5 },
        planEquivalent: 15,
        planByModel: { flash: 15 },
      }],
      models: [{ key: 'flash', name: 'DeepSeek V4.1 Flash', color: '#4f8cff' }],
      currency: 'cny',
      planLabels: { equivRow: '套餐折算 {plan}', legend: '套餐折算（官网价）' },
    }))
    expect(tc.getAllByTestId('trend-plan-bar')).toHaveLength(1)
    expect(tc.getByTestId('trend-plan-legend').textContent).toContain('套餐折算（官网价）')
    const svg = tc.container.querySelector('svg')!
    svg.getBoundingClientRect = () => new DOMRect(0, 0, 680, 220)
    fireEvent.mouseMove(svg, { clientX: 340, clientY: 110 })
    // 工具提示主汇总保持实付 ¥5.00，独立一行显示折算 ¥15.0
    expect(tc.container.textContent).toContain('¥5.00')
    expect(tc.getByTestId('trend-tooltip-plan').textContent).toContain('套餐折算 ¥15.0')

    cleanup()

    const rc = render(createElement(RoundCostChart, {
      rounds: [{
        sessionId: 's1',
        turn: 1,
        model: 'flash',
        cost: 0,
        planEquivalent: 1.31,
        planSite: 'direct:opencode-go',
        input: 1000,
        output: 200,
        cacheHit: 500,
        cacheMiss: 500,
        startedAt: Date.parse('2026-12-15T20:00:00+08:00'),
      }],
      flags: [],
      currency: 'cny',
      t: (k) => k,
      planLabels: { equivParen: '（套餐折算 {plan}）', legend: '虚顶浅蓝柱 = 套餐折算（官网价，不进实付/异常）' },
    }))
    expect(rc.getByTestId('round-bar-plan').getAttribute('title')).toContain('¥0（套餐折算 ¥1.31）')
    expect(rc.getByTestId('rounds-plan-legend').textContent).toContain('虚顶浅蓝柱 = 套餐折算')
  })

  it('prices cross-timezone turns without planSite using billingDay(stats.timezone)', () => {
    // Bug 1: UTC 2026-12-15T17:00:00Z belongs to host day 2026-12-16 in Asia/Shanghai (UTC+8).
    const shanghaiStats = emptyStats()
    shanghaiStats.timezone = { name: 'Asia/Shanghai', offset: 'UTC+08:00' }
    shanghaiStats.byDayModelsSite = {
      '2026-12-16': {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
          },
        },
      },
    }
    const shanghaiTurn = {
      model: 'flash', cost: 0, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000,
      startedAt: Date.parse('2026-12-15T17:00:00Z'),
    }
    const shanghaiRes = pricePlanTurn(shanghaiTurn, shanghaiStats, { benchmark: 'official', sites: [] })
    expect(shanghaiRes.isPlan).toBe(true)
    expect(shanghaiRes.planCost).toBeGreaterThan(0)

    // Reverse direction: 2026-12-16T02:00:00Z is 2026-12-15 in America/Los_Angeles (UTC-8), while Dec 16 in UTC/UTC+8.
    const laStats = emptyStats()
    laStats.timezone = { name: 'America/Los_Angeles', offset: 'UTC-08:00' }
    laStats.byDayModelsSite = {
      '2026-12-15': {
        flash: {
          'direct:opencode-go': {
            calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true,
          },
        },
      },
    }
    const laTurn = { ...shanghaiTurn, startedAt: Date.parse('2026-12-16T02:00:00Z') }
    const laRes = pricePlanTurn(laTurn, laStats, { benchmark: 'official', sites: [] })
    expect(laRes.isPlan).toBe(true)
    expect(laRes.planCost).toBeGreaterThan(0)
  })

  it.each([false, true])('refuses ambiguous multi-subscription turn fallback unless explicit planSite is set (reverse=%s)', (reverse) => {
    // Bug 2: same day & model has two pure-subscription sites; without planSite, never guess by key order.
    const siteA = 'direct:opencode-go'
    const siteB = 'direct:ark-token-plan'
    const cellA = { calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true }
    const cellB = { calls: 1, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, plan: true }
    const stats = emptyStats()
    stats.timezone = { name: 'Asia/Shanghai', offset: 'UTC+08:00' }
    stats.byDayModelsSite = {
      '2026-12-15': {
        flash: reverse ? { [siteB]: cellB, [siteA]: cellA } : { [siteA]: cellA, [siteB]: cellB },
      },
    }
    const startedAt = Date.UTC(2026, 11, 15, 12, 0, 0)
    const noSiteTurn = { model: 'flash', cost: 0, input: 1_000_000, output: 200_000, cacheHit: 500_000, cacheMiss: 500_000, startedAt }

    // Without planSite: order-independent refusal for both filtered & unfiltered prefs
    expect(pricePlanTurn(noSiteTurn, stats, { benchmark: 'official', sites: [siteA] })).toEqual({ planCost: 0, isPlan: false })
    expect(pricePlanTurn(noSiteTurn, stats, { benchmark: 'official', sites: [] })).toEqual({ planCost: 0, isPlan: false })

    // Control group: explicit planSite works in both key orders and obeys site filter
    const explicitTurn = { ...noSiteTurn, planSite: siteA }
    const matched = pricePlanTurn(explicitTurn, stats, { benchmark: 'official', sites: [siteA] })
    expect(matched.isPlan).toBe(true)
    expect(matched.planCost).toBeCloseTo(1.31, 6)
    expect(pricePlanTurn(explicitTurn, stats, { benchmark: 'official', sites: [] })).toEqual(matched)
    expect(pricePlanTurn(explicitTurn, stats, { benchmark: 'official', sites: [siteB] })).toEqual({ planCost: 0, isPlan: false })

    // Defense-in-depth: untrusted/unknown planSite is ignored
    expect(pricePlanTurn({ ...noSiteTurn, planSite: 'unknown' }, stats, { benchmark: 'official', sites: [] })).toEqual({ planCost: 0, isPlan: false })
    expect(pricePlanTurn({ ...noSiteTurn, planSite: 'unresolved:x' }, stats, { benchmark: 'official', sites: [] })).toEqual({ planCost: 0, isPlan: false })
  })
})
