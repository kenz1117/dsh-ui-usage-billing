// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { zh } from '../src/client/locales.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { applyBuiltinCatalog, applyLivePricing, localDayStamp } from '../src/client/pricing.ts'
import { savePlanEstimatePrefs } from '../src/client/usage-billing-settings.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

function makeStatsFixture() {
  const today = localDayStamp()
  const yesterday = localDayStamp(Date.now() - 86_400_000)
  // 固定使用北京时间 20:00（低谷档，即使运行测试当日是工作日也恒为低谷：1/0.02/4 CNY/1M）
  const offPeakTodayMs = Date.parse(`${today}T12:00:00Z`)
  return {
    today,
    yesterday,
    stats: {
      total: { calls: 12, input: 10_000_000, output: 2_000_000, cacheHit: 5_000_000, cacheMiss: 5_000_000, cost: 15, reasoning: 0 },
      byModel: {
        flash: { calls: 12, input: 10_000_000, output: 2_000_000, cacheHit: 5_000_000, cacheMiss: 5_000_000, cost: 15, reasoning: 0 },
      },
      byDay: {
        [yesterday]: { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5, reasoning: 0 },
        [today]: { calls: 8, input: 8_000_000, output: 1_600_000, cacheHit: 4_000_000, cacheMiss: 4_000_000, cost: 10, reasoning: 0 },
      },
      byDayModels: {
        [yesterday]: {
          flash: { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5 },
        },
        [today]: {
          flash: { calls: 8, input: 8_000_000, output: 1_600_000, cacheHit: 4_000_000, cacheMiss: 4_000_000, cost: 10 },
        },
      },
      byDayModelsSite: {
        [yesterday]: {
          flash: {
            'direct:deepseek-official': { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 5 },
          },
        },
        [today]: {
          flash: {
            'direct:deepseek-official': { calls: 4, input: 2_000_000, output: 400_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 10 },
            'direct:opencode-go': {
              calls: 4,
              input: 20_000_000,
              output: 5_000_000,
              cacheHit: 0,
              cacheMiss: 20_000_000,
              cost: 0,
              plan: true,
              planTierTokens: {
                // 20M*1 + 5M*4 = 40.0 CNY（确定低谷桶，不受周几/节假日影响）
                offPeak: { input: 20_000_000, output: 5_000_000, cacheHit: 0, cacheMiss: 20_000_000 },
              },
            },
          },
        },
      },
      byTier: {
        peak: { cost: 6, calls: 2 },
        offPeak: { cost: 9, calls: 6 },
      },
      byTurn: [
        // 高消耗纯订阅轮（最新，cost: 0）：绝不触发成本突增异常标记
        {
          sessionId: 's-sub',
          turn: 3,
          model: 'flash',
          input: 20_000_000,
          output: 5_000_000,
          cacheHit: 0,
          cacheMiss: 20_000_000,
          cost: 0,
          startedAt: offPeakTodayMs,
          planSite: 'direct:opencode-go',
        },
        {
          sessionId: 's-cash',
          turn: 2,
          model: 'flash',
          input: 1_000_000,
          output: 200_000,
          cacheHit: 0,
          cacheMiss: 1_000_000,
          cost: 5,
          startedAt: offPeakTodayMs - 60_000,
        },
        {
          sessionId: 's-cash',
          turn: 1,
          model: 'flash',
          input: 1_000_000,
          output: 200_000,
          cacheHit: 0,
          cacheMiss: 1_000_000,
          cost: 5,
          startedAt: offPeakTodayMs - 120_000,
        },
      ],
    },
  }
}

function stubFetch(stats: ReturnType<typeof makeStatsFixture>['stats']) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/billing/usage-stats')) {
      return new Response(JSON.stringify(stats), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/pricing')) {
      return new Response(JSON.stringify({
        source: 'live',
        rate: 7.0,
        rateEur: 8.0,
        catalog: BUILTIN_MODEL_CATALOG,
        aliases: BUILTIN_MODEL_KEY_ALIASES,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/balance')) {
      return new Response(JSON.stringify({ balances: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/subscriptions')) {
      return new Response(JSON.stringify({ quotas: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/api/billing/relay-quotas')) {
      return new Response(JSON.stringify({ quotas: [], diagnostics: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch)
}

function makeProps() {
  const budgetStore = createBillingBudgetStore().create()
  return {
    wide: true,
    t,
    checkModels: async () => ({
      checked: true, available: true, models: 0, failures: 0, okProviders: [], badProviders: [],
    }),
    publishCosts: () => {},
    registerOpen: () => () => {},
    renderSlot: () => null,
    useStore: bindSnapshotSelector(budgetStore),
    actions: budgetStore.actions,
  } as unknown as Parameters<typeof UsageBilling>[0]
}

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
  applyLivePricing({ source: 'builtin' })
})

afterEach(() => {
  cleanup()
  applyLivePricing({ source: 'builtin' })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('UsageBilling subscription benchmark component behavior', () => {
  it('keeps sidebar card and Hero DOM identical to real spend when disabled by default', async () => {
    const { stats } = makeStatsFixture()
    stubFetch(stats)

    const { getByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)
    await waitFor(() => {
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('10.0')
    })

    // 关闭态：绝不渲染折算括号、徽标与副行
    expect(queryByTestId('billing-trigger-plan-equiv')).toBeNull()
    expect(queryByTestId('billing-trigger-plan-badge')).toBeNull()
    expect(queryByTestId('billing-trigger-plan-sub')).toBeNull()
    // 环比 strictly based on real spend (10 vs 5 = +100.0%)
    expect(getByTestId('billing-trigger-delta').textContent).toContain('100.0%')

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(getByTestId('billing-hero-range-value').textContent).toBe('15.0')
    })
    expect(queryByTestId('billing-hero-plan-split')).toBeNull()
    expect(queryByTestId('billing-year-plan-sub')).toBeNull()
    expect(queryByTestId('billing-hero-plan-sub')).toBeNull()
  })

  it('displays parallel parenthesized equivalent, converts currencies, isolates anomalies/deltas, and marks unavailable third-party rates', async () => {
    savePlanEstimatePrefs({ enabled: true, benchmark: 'official', sites: [] })
    const { stats } = makeStatsFixture()
    stubFetch(stats)

    const { getByTestId, getAllByTestId, queryByTestId } = render(<UsageBilling {...makeProps()} />)

    await waitFor(() => {
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 ¥40.0）')
    })
    // 侧栏主数字与环比严格保持实付（¥10.0 与 ▲ 100.0%），不混入 ¥40.0
    expect(getByTestId('billing-trigger-span-money').textContent).toBe('10.0')
    expect(getByTestId('billing-trigger-delta').textContent).toContain('100.0%')

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(getByTestId('billing-hero-range-value').textContent).toBe('15.0')
    })
    expect(getByTestId('billing-hero-plan-split').textContent).toContain('套餐折算 ¥40.0')
    expect(getByTestId('billing-year-plan-sub').textContent).toContain('套餐折算 ¥40.0')
    expect(getByTestId('billing-hero-plan-sub').textContent).toContain('套餐折算 ¥40.0')

    // 切换 USD（rate=7.0）与 EUR（rateEur=8.0）：侧栏括号折算同步按汇率换算
    fireEvent.click(getByTestId('billing-currency-usd'))
    await waitFor(() => {
      // 10 / 7 = 1.43；40 / 7 = 5.71
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('1.43')
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 $5.71）')
    })
    fireEvent.click(getByTestId('billing-currency-eur'))
    await waitFor(() => {
      // 10 / 8 = 1.25；40 / 8 = 5.00
      expect(getByTestId('billing-trigger-span-money').textContent).toBe('1.25')
      expect(getByTestId('billing-trigger-plan-equiv').textContent).toBe('（折算 €5.00）')
    })
    fireEvent.click(getByTestId('billing-currency-cny'))

    // 趋势 Tab：高折算订阅轮绝不触发异常标记；并列独立柱与独立峰谷块渲染
    fireEvent.click(getByTestId('billing-tab-trends'))
    await waitFor(() => {
      expect(getByTestId('billing-panel-rounds')).toBeTruthy()
    })
    expect(queryByTestId('billing-rounds-flag-count')).toBeNull()
    expect(getAllByTestId('round-bar-plan')).toHaveLength(1)
    expect(getAllByTestId('trend-plan-bar').length).toBeGreaterThanOrEqual(1)
    expect(getByTestId('billing-share-plan')).toBeTruthy()

    // 设置 Tab：未拉取到第三方基准价时明确展示「基准价暂不可用」
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => {
      expect(getByTestId('billing-plan-compare-opencode-go-unavail').textContent).toBe('基准价暂不可用')
    })
  })
})
