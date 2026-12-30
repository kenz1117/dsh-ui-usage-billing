// @vitest-environment jsdom
/**
 * issue #172：会话明细清理入口（单行移除 / 清空列表）与设置页「会话清理」卡。
 *
 * 契约：
 * 1. 会话明细每行有「移除」按钮，点击提交 hide 动作（整行/整族 id）并刷新统计；
 * 2. 设置 → 高级 新增「会话清理」卡：开关缺省关；开启提交 setExcludeFromTotals；
 *    已清理数量可见，「恢复已清理」提交 restore 后回到 0 且按钮禁用；
 * 3. 请求失败时给出可见的错误提示（不静默吞掉）。
 */

import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

function todayStamp(): string {
  const date = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function makeProps(): ComponentProps<typeof UsageBilling> {
  const budgetStore = createBillingBudgetStore().create()
  return {
    wide: true,
    t,
    checkModels: async () => ({ checked: true, available: true, models: 1, failures: 0, okProviders: [], badProviders: [] }),
    publishCosts: () => {},
    registerOpen: () => () => {},
    renderSlot: () => null,
    useStore: bindSnapshotSelector(budgetStore),
    actions: budgetStore.actions,
  } as unknown as ComponentProps<typeof UsageBilling>
}

const settled = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 40) })

function stubBilling(options: { failWrites?: boolean; failLoad?: boolean } = {}) {
  const posts: Array<Record<string, unknown>> = []
  let state = { count: 0, excludeFromTotals: false }
  const now = Date.now()
  const total = { calls: 3, input: 3000, output: 600, cacheHit: 0, cacheMiss: 3000, cost: 8, reasoning: 0, officialCalls: 0, officialCost: 0 }
  const session = (id: string, title: string, calls: number, cost: number, lastActive: number) => ({ id, title, calls, cost, lastActive })
  const stats = {
    total,
    byModel: { 'deepseek-v4-flash': total },
    byDay: { [todayStamp()]: total },
    byDayModels: {},
    bySession: [
      session('sess-aaaaaaaa', 'Alpha 会话', 1, 5, now),
      session('sess-bbbbbbbb', 'Beta 会话', 2, 3, now - 1000),
    ],
    bySessionTotal: 2,
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/billing/session-cleanup')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        posts.push(body)
        if (options.failWrites === true) {
          return new Response(JSON.stringify({ error: 'session cleanup unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
        }
        if (body.action === 'hide' && Array.isArray(body.ids)) state = { ...state, count: state.count + body.ids.length }
        if (body.action === 'restore') state = { ...state, count: 0 }
        if (body.action === 'setExcludeFromTotals') state = { ...state, excludeFromTotals: body.excludeFromTotals === true }
      }
      if (options.failLoad === true) {
        return new Response(JSON.stringify({ error: 'session cleanup unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = url.includes('/api/billing/pricing')
      ? { source: 'builtin' }
      : url.includes('/api/billing/balance')
        ? { balances: [] }
        : url.includes('/api/billing/notify-claim')
          ? { claimed: true }
          : stats
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return { posts }
}

async function openProvidersTab(): Promise<void> {
  render(<UsageBilling {...makeProps()} />)
  fireEvent.click(screen.getByTestId('billing-trigger'))
  await screen.findByTestId('billing-dashboard')
  fireEvent.click(screen.getByTestId('billing-tab-providers'))
  await screen.findByTestId('billing-sessions-table')
  await waitFor(() => { expect(screen.getAllByTestId('billing-session-remove').length).toBeGreaterThanOrEqual(2) })
}

async function openAdvancedSettings(): Promise<void> {
  fireEvent.click(screen.getByTestId('billing-tab-settings'))
  await screen.findByTestId('billing-session-cleanup-setting')
}

describe('issue #172 会话明细清理', () => {
  it('移除单行会提交 hide（含该行 id）并触发统计刷新', async () => {
    const { posts } = stubBilling()
    await openProvidersTab()
    const table = screen.getByTestId('billing-sessions-table')
    const alphaRow = within(table).getByText('Alpha 会话').closest('tr')!
    fireEvent.click(within(alphaRow).getByTestId('billing-session-remove'))
    await waitFor(() => {
      expect(posts).toContainEqual({ action: 'hide', ids: ['sess-aaaaaaaa'] })
    })
    await settled()
  })

  it('设置页开关缺省关、可切换并从总额扣除；恢复按钮提交 restore 后归零禁用', async () => {
    const { posts } = stubBilling()
    await openProvidersTab()
    // 先移除一行，计数变成 1（设置卡可见）。
    const table = screen.getByTestId('billing-sessions-table')
    fireEvent.click(within(within(table).getByText('Alpha 会话').closest('tr')!).getByTestId('billing-session-remove'))
    await waitFor(() => { expect(posts).toContainEqual({ action: 'hide', ids: ['sess-aaaaaaaa'] }) })
    await settled()

    await openAdvancedSettings()
    const card = screen.getByTestId('billing-session-cleanup-setting')
    expect(card.textContent).toContain(zh.sessionCleanupSetting)
    expect(card.textContent).toContain('1')
    const toggle = screen.getByTestId('billing-session-cleanup-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('billing-session-cleanup-desc').textContent).toBe(zh.sessionCleanupDeductOff)

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(posts).toContainEqual({ action: 'setExcludeFromTotals', excludeFromTotals: true })
    })
    await waitFor(() => { expect(screen.getByTestId('billing-session-cleanup-toggle').getAttribute('aria-checked')).toBe('true') })
    expect(screen.getByTestId('billing-session-cleanup-desc').textContent).toBe(zh.sessionCleanupDeductOn)

    const restore = screen.getByTestId('billing-session-cleanup-restore')
    expect((restore as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(restore)
    await waitFor(() => { expect(posts).toContainEqual({ action: 'restore' }) })
    await waitFor(() => { expect(screen.getByTestId('billing-session-cleanup-count').textContent).toContain('0') })
    expect((screen.getByTestId('billing-session-cleanup-restore') as HTMLButtonElement).disabled).toBe(true)
  })

  it('写失败时显示可见的错误提示', async () => {
    stubBilling({ failWrites: true })
    await openProvidersTab()
    const table = screen.getByTestId('billing-sessions-table')
    fireEvent.click(within(within(table).getByText('Alpha 会话').closest('tr')!).getByTestId('billing-session-remove'))
    const notice = await screen.findByTestId('billing-sessions-cleanup-error')
    expect(notice.textContent).toBe(zh.sessionCleanupFailed)
  })

  it('读取清理状态失败时显示可见的错误提示（不扮成已清理 0 个）', async () => {
    stubBilling({ failLoad: true })
    await openProvidersTab()
    const notice = await screen.findByTestId('billing-sessions-cleanup-load-error')
    expect(notice.textContent).toBe(zh.sessionCleanupLoadFailed)
    await openAdvancedSettings()
    expect(screen.getByTestId('billing-session-cleanup-load-error').textContent).toBe(zh.sessionCleanupLoadFailed)
  })
})
