// @vitest-environment jsdom
/**
 * 轮询在途闸门 + 余额滞后提示（issue #104）。
 *
 * 背景：报告者环境里客户端 30s 轮询把浏览器同源连接占满（每源 6 条上限），
 * 多个标签页各挂一条长时间不落地的响应，宿主自己的资源请求排队，整个 DSH
 * 界面卡死。客户端侧的两道防线：
 * 1. 取数超时（见 tests/billing-fetch-timeout.spec.ts）——单条请求不长期占连接；
 * 2. 在途闸门——上一轮没落地就跳过本轮，不叠请求。
 * 另外，服务端刷新超预算时回旧余额并标 stale，面板据此提示「余额来自上次查询」。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { useBillingData } from '../src/client/api/use-billing-data.ts'
import { loadLivePricing, syncPricingNow, usePricing } from '../src/client/api/pricing.ts'
import { modelCatalog } from '../src/client/pricing.ts'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { zh } from '../src/client/locales.ts'

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** 面板 props（与其它客户端用例同构）。 */
function makeProps(): ComponentProps<typeof UsageBilling> {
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
  } as unknown as ComponentProps<typeof UsageBilling>
}

/** 余额响应（stale 决定服务端是否标记「来自上一次查询」）。 */
function stubBalance(stale: boolean): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/billing/balance')) {
      return new Response(JSON.stringify({
        balances: [{ provider: 'deepseek', displayName: 'DeepSeek', totalBalance: 100 }],
        ...(stale ? { stale: true } : {}),
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch)
}

describe('轮询在途闸门与余额滞后提示（issue #104）', () => {
  it('shows a notice when the balance comes from the last completed query', async () => {
    stubBalance(true)
    const view = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(view.getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(view.getByTestId('billing-balance-stale')).toBeTruthy()
    })
    expect(view.getByTestId('billing-balance-stale').textContent).toContain(t('balanceStaleNotice'))
  })

  it('does not show the notice when the balance is fresh', async () => {
    stubBalance(false)
    const view = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(view.getByTestId('billing-trigger'))
    await waitFor(() => {
      expect(view.getByTestId('billing-dashboard')).toBeTruthy()
    })
    expect(view.queryByTestId('billing-balance-stale')).toBeNull()
  })

  it('skips the next poll round while the previous one is still in flight', async () => {
    vi.useFakeTimers()
    let statsCalls = 0
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/billing/usage-stats')) {
        statsCalls += 1
        // 永不落地：模拟服务端被上游拖住（连接被长期占住）。
        return new Promise<Response>(() => {})
      }
      return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
    }) as unknown as typeof fetch)

    const view = render(<UsageBilling {...makeProps()} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    // 挂载后第一轮：usage-stats 发出并一直挂着。
    expect(statsCalls).toBe(1)

    // 面板关闭时的轮询节拍是 5 分钟：上一轮仍在途 → 跳过本轮，不叠请求。
    await act(async () => { await vi.advanceTimersByTimeAsync(301_000) })
    expect(statsCalls).toBe(1)

    // 用户显式打开面板：允许强制补一轮（宁可多打一轮，也不让用户对着旧数据）。
    fireEvent.click(view.getByTestId('billing-trigger'))
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(statsCalls).toBe(2)

    // 面板打开后的节拍是 30 秒：上一轮仍在途 → 同样跳过。
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(statsCalls).toBe(2)
  })
})

function usageDoc(cost: number, updatedAt: number) {
  return { updatedAt, total: { calls: cost ? 1 : 0, input: 1, output: 0, cacheHit: 0, cacheMiss: 1, cost } }
}

describe('freshness boundaries', () => {
  it.each([true, false])('rejects superseded requests including late failures (success=%s)', async success => {
    let release!: (r: Response) => void
    let calls = 0
    let first: AbortSignal | undefined
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!url.endsWith('usage-stats')) return Response.json({ balances: [], quotas: [] })
      if (++calls === 1) {
        first = init.signal ?? undefined
        return new Promise<Response>(resolve => { release = resolve })
      }
      return Response.json(usageDoc(7.32, 200))
    })
    const view = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(view.getByTestId('billing-trigger'))
    const hero = () => view.getByTestId('billing-hero-range-value').textContent
    await waitFor(() => expect(hero()).toBe('7.32'))
    expect(first?.aborted).toBe(true)
    await act(async () => { release(success ? Response.json(usageDoc(0, 100)) : new Response('', { status: 503 })) })
    expect(hero()).toBe('7.32')
    expect(view.queryByTestId('billing-stats-error')).toBeNull()
  })

  it('does not confuse invalid data with zero and recovers on retry', async () => {
    let valid = false
    vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('usage-stats')
      ? valid ? usageDoc(0, 10) : { total: {}, byDay: { yesterday: null } }
      : { balances: [], quotas: [] }))
    const view = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(view.getByTestId('billing-trigger'))
    const error = await view.findByRole('alert')
    expect(view.getByTestId('billing-hero-range-value').textContent).toBe('—')
    expect(view.queryByTestId('billing-kpi-grid')).toBeNull()
    expect(view.queryByTestId('billing-week-spend')).toBeNull()
    for (const id of ['token', 'trends', 'agents']) {
      fireEvent.click(view.getByTestId('billing-tab-' + id))
      expect(view.getByRole('tabpanel').textContent).toContain(t('usageUnavailable'))
      expect(view.getByRole('tabpanel').querySelector('svg')).toBeNull()
    }
    fireEvent.click(view.getByTestId('billing-tab-overview'))
    valid = true
    fireEvent.click(error.querySelector('button')!)
    await waitFor(() => expect(view.getByTestId('billing-hero-range-value').textContent).toMatch(/^0(\.00)?$/))
    expect(view.getByTestId('billing-week-spend').textContent).toContain('¥0')
    expect(view.queryByTestId('billing-stats-error')).toBeNull()
  })
})

it('retains failed sources, ignores timestamp regressions and accepts fresh zeroes and deletions', async () => {
  let step = 0
  vi.stubGlobal('fetch', async (url: string) => {
    const row = { provider: 'route', displayName: 'Test', route: 'demo', origin: 'https://test.invalid', windows: [], status: 'ok' }
    if (url.endsWith('/usage-stats')) return Response.json(step === 0 ? usageDoc(15, 500) : usageDoc(0, step === 1 ? 400 : 600))
    if (step === 1 && url.endsWith('/balance')) return new Response('', { status: 503 })
    if (step === 1 && url.endsWith('/subscriptions')) return Response.json({ quotas: [null] })
    const list = step === 0 ? [row] : []
    return Response.json({ quotas: list, balances: list, stale: step === 1 })
  })
  const { result } = renderHook(useBillingData)
  const load = () => act(async () => { result.current.reloadStats(true) })
  await load()
  const initial = result.current
  expect(initial.balance.receivedAt).toBeGreaterThan(0)
  expect(initial.usage.data!.total.cost).toBe(15)
  step++
  await load()
  for (const key of ['usage', 'balance', 'subscriptions', 'relay'] as const) {
    expect(result.current[key].data).toBe(initial[key].data)
    expect(result.current[key].stale).toBe(true)
    expect(result.current[key].receivedAt).toBe(initial[key].receivedAt)
  }
  step++
  await load()
  expect(result.current.usage.data!.total.cost).toBe(0)
  expect(result.current.balance.data?.balances).toEqual([])
  expect(result.current.subscriptions.data).toEqual([])
  expect(result.current.relay.data?.quotas).toEqual([])
  for (const key of ['usage', 'balance', 'subscriptions', 'relay'] as const) expect(result.current[key].stale).toBe(false)
})

it('applies the manual price document once and keeps it on a late GET or an invalid sync', async () => {
  const entry = { key: 'demo', name: 'Demo', provider: 'Demo', colorVar: 'ds-blue', price: { currency: 'CNY', input: 1, cacheHit: 0, output: 2 } }
  const doc = { catalog: [entry], aliases: {}, source: 'live', syncedAt: 20 }
  let finish!: (r: Response) => void
  let invalid = false
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/refresh') && init.method === 'POST') return Response.json(invalid ? { ...doc, catalog: [null] } : doc)
    return new Promise<Response>(resolve => { finish = resolve })
  })
  vi.stubGlobal('fetch', request)
  const { result } = renderHook(usePricing)
  const get = loadLivePricing()
  await act(async () => { expect(await syncPricingNow()).toBe(true) })
  expect(result.current).toEqual({ status: 'live', syncedAt: 20 })
  expect(request).toHaveBeenCalledTimes(2)
  finish(Response.json({ ...doc, syncedAt: 10, source: 'builtin' }))
  await get
  expect(result.current.syncedAt).toBe(20)
  invalid = true
  await act(async () => { expect(await syncPricingNow()).toBe(false) })
  expect(result.current).toEqual({ status: 'failed', syncedAt: 20 })
  expect(modelCatalog()).toEqual([entry])
})
