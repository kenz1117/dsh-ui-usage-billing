// @vitest-environment jsdom
/**
 * UI 剧本（jsdom + @testing-library）：服务端回落下发（聚合超预算/失败）时，
 * 面板显式提示「数据来自上一次计算」。
 *
 * 背景（issue #103）：重命名会话后账单明细仍显示旧标题——用户把「上一次计算」
 * 的旧值当成了最新值读。标题旁的更新状态跨页签可见，悬停可查看说明，点击可刷新。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
})

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

/** 构造 usage-stats 响应：staleSnapshot 决定是否带滞后标记。 */
function stubUsageStats(staleSnapshot: boolean, snapshotSourceIncomplete = false): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/billing/usage-stats')) {
      return new Response(JSON.stringify({
        total: { calls: 1, input: 10, output: 5, cacheHit: 0, cacheMiss: 10, cost: 0.1, reasoning: 0 },
        byModel: {}, byDay: {}, byDayModels: {}, byDayModelsSite: {},
        updatedAt: 1_700_000_000_000,
        ...(staleSnapshot ? { staleSnapshot: true } : {}),
        ...(snapshotSourceIncomplete ? { snapshotSourceIncomplete: true } : {}),
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch)
}

/** 渲染面板并打开 Modal。 */
async function openDashboard(): Promise<ReturnType<typeof render>> {
  const budgetStore = createBillingBudgetStore().create()
  const props = {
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

  const view = render(<UsageBilling {...props} />)
  fireEvent.click(view.getByTestId('billing-trigger'))
  await waitFor(() => {
    expect(view.getByTestId('billing-dashboard')).toBeTruthy()
  })
  return view
}

describe('滞后数据提示（issue #103）', () => {
  it.each([false, true])('通道明细不完整时独立显示重试入口，不重复标题栏状态 (stale=%s)', async stale => {
    stubUsageStats(stale, true)
    const view = await openDashboard()
    const notice = await view.findByTestId('billing-incomplete-sources')
    expect(notice.textContent).toContain(t('snapshotSourceIncompleteNotice'))
    expect(view.queryAllByTestId('billing-stale-snapshot')).toHaveLength(stale ? 1 : 0)
    stubUsageStats(false)
    fireEvent.click(notice.querySelector('button')!)
    await waitFor(() => expect(view.queryByTestId('billing-incomplete-sources')).toBeNull())
  })

  it('明细损坏后刷新失败时保留两个原因，共用一次重试操作', async () => {
    stubUsageStats(false, true)
    const view = await openDashboard()
    const notice = await view.findByTestId('billing-incomplete-sources')
    vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
    fireEvent.click(notice.querySelector('button')!)
    const error = await view.findByRole('alert')
    expect(error.textContent).toContain('HTTP 503')
    expect(view.getByTestId('billing-incomplete-sources').textContent).toContain(t('snapshotSourceIncompleteNotice'))
    expect(notice.querySelector('button')).toBeNull()
    stubUsageStats(false)
    fireEvent.click(error.querySelector('button')!)
    await waitFor(() => {
      expect(view.queryByTestId('billing-stats-error')).toBeNull()
      expect(view.queryByTestId('billing-incomplete-sources')).toBeNull()
    })
  })

  it('重算时标题内显示更新状态，点击刷新后在原页面自动收起', async () => {
    stubUsageStats(true)
    const view = await openDashboard()
    const status = await view.findByTestId('billing-stale-snapshot')
    expect(view.getByTestId('billing-dashboard-head').contains(status)).toBe(true)
    expect(status.getAttribute('role')).toBe('status')
    expect(status.textContent).toBe(t('updatingUsage'))
    const refresh = view.getByTitle(t('staleSnapshotNotice'))
    expect(status.contains(refresh)).toBe(true)
    expect(view.getByTestId('billing-hero-range-value').textContent).not.toBe('—')
    fireEvent.click(view.getByTestId('billing-tab-trends'))
    stubUsageStats(false)
    fireEvent.click(refresh)
    await waitFor(() => expect(view.queryByTestId('billing-stale-snapshot')).toBeNull())
    expect(view.getByTestId('billing-tab-trends').getAttribute('aria-selected')).toBe('true')
  })

  it('刷新失败时停止等待，保留原因和重试入口', async () => {
    stubUsageStats(true)
    const view = await openDashboard()
    const refresh = await view.findByTitle(t('staleSnapshotNotice'))
    vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
    fireEvent.click(refresh)
    const error = await view.findByRole('alert')
    expect(view.queryByTestId('billing-stale-snapshot')).toBeNull()
    expect(error.textContent).toContain('HTTP 503')
    expect(error.querySelector('button')?.textContent).toBe(t('tryAgain'))
  })
})
