// @vitest-environment jsdom
/**
 * issue #157（客户端）：输入框旁的即时代费条按自定义单价重估「本轮 / 会话」。
 *
 * 自定义单价只存在浏览器 localStorage，此前只有仪表盘挂载时才注入计价层，且重估
 * 只覆盖 day×model 维度——代费条读的 bySession / byTurn 是宿主按内置目录算的 cost，
 * 自定义价模型恒为 0。现在：会话累计走单会话切片（与仪表盘同一个
 * `recostWithUserPrices`），本轮用 byTurn 自带的 token 桶走同一个 `repriceTurnCost`。
 * 本 spec 钉住：
 * - 三处重估（仪表盘逐轮图 / 代费条本轮 / 代费条会话）用的是同一套规则与数字；
 * - 订阅通道的调用不重估、旧快照缺字段不炸、没配价时数字与此前逐字一致；
 * - 行被挤出 bySession 时即使没配自定义价也按会话 id 现取（否则只能显示 0）；
 * - 组件层：端点不可达回落文档行；设置页保存价表后代费条即时跟随。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LiveCostBar, LiveCostChip, needSessionSlice, sessionCostOfSlice, turnCostOf, type LiveStats } from '../src/client/live-cost.tsx'
import { recostSliceCost, recostWithUserPrices, repriceTurnCost } from '../src/client/domain/recost.ts'
import type { SessionUsageSlice, UsageSlice, UsageStats } from '../src/client/domain/types.ts'
import { applyBuiltinCatalog, applyUserPrices, convertFromCny, formatMoney, getUserPrices } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import {
  LIVE_COST_BAR_STORAGE_KEY,
  USER_PRICES_STORAGE_KEY,
  loadCurrency,
  saveUserPrices,
} from '../src/client/usage-billing-settings.ts'
import { zh } from '../src/client/locales.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

const t = ((key: string): string => (zh as Record<string, string>)[key] ?? key) as (key: keyof typeof zh) => string

const DAY = '2026-12-14'

/** 一轮明细：未命中 50 万 + 缓存命中 50 万 + 输出 50 万（宿主按内置目录算的 cost = 0）。 */
const TURN = {
  sessionId: 'sess-1', turn: 1, model: 'my-custom-model', cost: 0,
  input: 1_000_000, output: 500_000, cacheHit: 500_000, cacheMiss: 500_000, startedAt: 1_000,
}

/** 用户价：未命中 ¥2 / 缓存命中 ¥0.2 / 输出 ¥6（每百万 token）。 */
const PRICE = [{ key: 'my-custom-model', input: 2, cacheHit: 0.2, output: 6 }]
/** TURN 按用户价：50万×2 + 50万×0.2 + 50万×6 = 1 + 0.1 + 3 = ¥4.1。 */
const TURN_COST = 4.1

/** 单会话切片的本体：两轮的量（TURN × 2）。 */
function ownSlice(): UsageSlice {
  const cell = { calls: 2, input: 2_000_000, output: 1_000_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 0 }
  const model = { ...cell, reasoning: 0 }
  return {
    total: model,
    byModel: { 'my-custom-model': model },
    byDay: { [DAY]: model },
    byDayModels: { [DAY]: { 'my-custom-model': cell } },
    byDayModelsSite: { [DAY]: { 'my-custom-model': { 'direct:my-relay': cell } } },
  }
}

/** 两个调用按用户价 = TURN_COST × 2 = ¥8.2。 */
const OWN_COST = TURN_COST * 2

beforeEach(() => {
  localStorage.clear()
  applyUserPrices([])
})

afterEach(() => {
  applyUserPrices([])
  vi.unstubAllGlobals()
  cleanup()
})

describe('repriceTurnCost（本轮按用户价重估）', () => {
  it('没配价 / 订阅通道 / 缺 token 字段 / 缺模型键：原样返回同一个对象', () => {
    const noHit = { ...TURN }
    delete (noHit as { cacheHit?: number }).cacheHit
    const noModel = { ...TURN }
    delete (noModel as { model?: string }).model
    applyUserPrices([])
    expect(repriceTurnCost(TURN)).toBe(TURN)
    applyUserPrices(PRICE)
    expect(repriceTurnCost(TURN, true)).toBe(TURN)
    expect(repriceTurnCost(noHit)).toBe(noHit)
    expect(repriceTurnCost(noModel)).toBe(noModel)
  })

  it('按用户价重算：未命中 × 输入价 + 命中 × 命中价 + 输出 × 输出价', () => {
    applyUserPrices(PRICE)
    expect(repriceTurnCost(TURN).cost).toBeCloseTo(TURN_COST, 10)
  })

  it('带低谷档时按该轮已判出的档位直接取对应价；档位未知才按比例混合', () => {
    applyUserPrices([{ key: 'my-custom-model', input: 2, cacheHit: 0.2, output: 6, offPeak: { input: 1, cacheHit: 0.1, output: 3 } }])
    const peak = repriceTurnCost({ ...TURN, scheduleTier: 'peak' }).cost
    const off = repriceTurnCost({ ...TURN, scheduleTier: 'offPeak' }).cost
    expect(peak).toBeCloseTo(TURN_COST, 10)
    expect(off).toBeCloseTo(TURN_COST / 2, 10)
    // 档位未知：峰谷各半（与仪表盘的格内混合同一比例）。
    expect(repriceTurnCost(TURN).cost).toBeCloseTo(TURN_COST * 0.75, 10)
  })

  it('只配了来源价（没有默认价）且恰好一条时用它；配了多条来源价时不猜', () => {
    applyUserPrices([{ key: 'my-custom-model', origin: 'https://api.relay.com', input: 2, cacheHit: 0.2, output: 6 }])
    expect(repriceTurnCost(TURN).cost).toBeCloseTo(TURN_COST, 10)
    applyUserPrices([
      { key: 'my-custom-model', origin: 'https://a.relay.com', input: 2, cacheHit: 0.2, output: 6 },
      { key: 'my-custom-model', origin: 'https://b.relay.com', input: 4, cacheHit: 0.4, output: 12 },
    ])
    expect(repriceTurnCost(TURN)).toBe(TURN)
  })
})

describe('recostWithUserPrices 的每轮明细（仪表盘逐轮图与代费条「本轮」同一个函数）', () => {
  const stats = (): UsageStats => ({
    total: { calls: 2, input: 2_000_000, output: 1_000_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 0, reasoning: 0 },
    byModel: {
      'my-custom-model': { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, reasoning: 0 },
      'kimi-k3': { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0, reasoning: 0, plan: true },
    },
    byDay: { [DAY]: { calls: 2, input: 2_000_000, output: 1_000_000, cacheHit: 1_000_000, cacheMiss: 1_000_000, cost: 0, reasoning: 0 } },
    byDayModels: {
      [DAY]: {
        'my-custom-model': { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0 },
        'kimi-k3': { calls: 1, input: 1_000_000, output: 500_000, cacheHit: 500_000, cacheMiss: 500_000, cost: 0 },
      },
    },
    byTurn: [TURN, { ...TURN, model: 'kimi-k3', turn: 2 }],
  })

  it('订阅通道的模型即使配了价也不重估（不计费）', () => {
    applyUserPrices([...PRICE, { key: 'kimi-k3', input: 2, cacheHit: 0.2, output: 6 }])
    const recosted = recostWithUserPrices(stats())
    expect(recosted.byTurn?.[0]?.cost).toBeCloseTo(TURN_COST, 10)
    expect(recosted.byTurn?.[1]?.cost).toBe(0)
  })

  it('没配价时整份文档原样返回；没命中价的轮行保持同一个对象', () => {
    applyUserPrices([])
    const doc = stats()
    expect(recostWithUserPrices(doc)).toBe(doc)
    // 配了别的模型的价：my-custom-model 的轮行没命中价 → 仍是同一个对象（不白造新行）。
    applyUserPrices([{ key: 'flash', input: 1, cacheHit: 0.1, output: 2 }])
    const recosted = recostWithUserPrices(doc)
    expect(recosted.byTurn?.[0]).toBe(doc.byTurn[0])
    expect(recosted.byTurn?.[1]).toBe(doc.byTurn[1])
  })
})

describe('recostSliceCost（单会话切片走仪表盘同一个重估函数）', () => {
  it('会话和后代切片按各自的搜索小计重估，旧混合格无法拆分时保留宿主金额', () => {
    applyUserPrices(PRICE)
    const mixed = (fee: number | null): UsageSlice => {
      const cell = { ...ownSlice().total, calls: 3, cost: 5, searchCalls: 1, searchCostCny: fee }
      return {
        total: cell, byModel: { 'my-custom-model': cell }, byDay: { [DAY]: cell },
        byDayModels: { [DAY]: { 'my-custom-model': cell } },
        byDayModelsSite: { [DAY]: { 'my-custom-model': { 'direct:deepseek': cell } } },
      }
    }
    const own = mixed(0.02)
    const family = mixed(null)
    const amounts = sessionCostOfSlice({ own, family }, null, 'sess-1')
    expect(amounts.cost).toBeCloseTo(OWN_COST + 0.02 + 5, 10)
    expect(amounts.subCost).toBe(5)
    expect(recostWithUserPrices(own).total.cost).toBeCloseTo(OWN_COST + 0.02, 10)
  })

  it('切片按用户价重估后的合计 = 同样的格喂给仪表盘重估得到的合计', () => {
    applyUserPrices(PRICE)
    const slice = ownSlice()
    const asStats: UsageStats = {
      total: slice.total, byModel: slice.byModel, byDay: slice.byDay, byDayModels: slice.byDayModels, byDayModelsSite: slice.byDayModelsSite,
    }
    expect(recostSliceCost(slice)).toBeCloseTo(OWN_COST, 10)
    expect(recostSliceCost(slice)).toBeCloseTo(recostWithUserPrices(asStats).total.cost, 12)
  })

  it('没配价时就是切片自带的宿主目录价', () => {
    applyUserPrices([])
    const slice = ownSlice()
    slice.total.cost = 1.5
    expect(recostSliceCost(slice)).toBe(1.5)
  })

  it('按来源绑定的价只作用于对应站点，不串到别的来源', () => {
    applyUserPrices([{ key: 'my-custom-model', origin: 'https://api.relay.com', input: 2, cacheHit: 0.2, output: 6 }])
    // 切片里的调用走的是直连路由，不是绑定了价的中转站 → 不重估。
    expect(recostSliceCost(ownSlice())).toBe(0)
    const relayed = ownSlice()
    relayed.byDayModelsSite = { [DAY]: { 'my-custom-model': { 'site:https://api.relay.com/v1': { ...ownSlice().byDayModels[DAY]!['my-custom-model']! } } } }
    expect(recostSliceCost(relayed)).toBeCloseTo(OWN_COST, 10)
  })
})

describe('代费条的纯函数派生', () => {
  const STATS: LiveStats = {
    bySession: [{ id: 'other', cost: 9 }],
    byTurn: [TURN],
    planModels: ['kimi-k3'],
  }

  it('turnCostOf 按用户价重估本轮；订阅通道的模型不重估', () => {
    applyUserPrices([])
    expect(turnCostOf(STATS, 'sess-1')).toBe(0)
    applyUserPrices(PRICE)
    expect(turnCostOf(STATS, 'sess-1')).toBeCloseTo(TURN_COST, 10)
    expect(turnCostOf({ ...STATS, planModels: ['my-custom-model'] }, 'sess-1')).toBe(0)
  })

  it('sessionCostOfSlice：有切片时本体 + 后代分别重估；没切片回落 bySession 行', () => {
    applyUserPrices(PRICE)
    const family: UsageSlice = { ...ownSlice(), byModel: { 'my-custom-model': { ...ownSlice().byModel['my-custom-model']!, cost: 0.3 } } }
    const slice: SessionUsageSlice = { own: ownSlice(), family }
    expect(sessionCostOfSlice(slice, null, 'sess-1')).toEqual({ cost: OWN_COST * 2, subCost: OWN_COST })
    // 没有后代切片：会话累计 = 本体，子智能体部分为 0。
    expect(sessionCostOfSlice({ own: ownSlice() }, null, 'sess-1')).toEqual({ cost: OWN_COST, subCost: 0 })
    // 端点不可达：回落聚合文档的 bySession 行（宿主目录价）。
    expect(sessionCostOfSlice(null, { bySession: [{ id: 'sess-1', cost: 2.4, subCost: 0.6 }] }, 'sess-1')).toEqual({ cost: 3, subCost: 0.6 })
    expect(sessionCostOfSlice(null, STATS, 'sess-1')).toEqual({ cost: 0, subCost: 0 })
  })

  it('needSessionSlice：配了自定义价、或该会话的行被挤出 bySession 时才按 id 现取', () => {
    applyUserPrices([])
    expect(needSessionSlice({ bySession: [{ id: 'sess-1', cost: 1 }] }, 'sess-1')).toBe(false)
    // 行被挤出（费用排在 100 名之外）：即使没配价也要现取。
    expect(needSessionSlice(STATS, 'sess-1')).toBe(true)
    applyUserPrices(PRICE)
    expect(needSessionSlice({ bySession: [{ id: 'sess-1', cost: 1 }] }, 'sess-1')).toBe(true)
  })
})

describe('LiveCostBar / LiveCostChip 组件（issue #157）', () => {
  const sessionId = 'sess-1' as SessionId
  const money = (cny: number): string => formatMoney(convertFromCny(cny, loadCurrency()), loadCurrency())

  /** 按路径分发的 fetch 替身：返回每个端点被调用的次数。 */
  function stubFetch(overrides: { slice?: () => Response } = {}): { calls: string[] } {
    const calls: string[] = []
    const json = (body: unknown, status = 200): Response =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const path = String(input instanceof Request ? input.url : input)
      calls.push(path)
      if (path.startsWith('/api/billing/usage-stats')) {
        return json({ bySession: [{ id: 'other', cost: 9 }], byTurn: [TURN], byModel: {} })
      }
      if (path.startsWith('/api/billing/subscriptions')) return json({ quotas: [] })
      if (path.startsWith('/api/billing/session-usage')) {
        return (overrides.slice ?? (() => json({ session: 'sess-1', own: ownSlice() })))()
      }
      return json({ error: 'not found' }, 404)
    }))
    return { calls }
  }

  it('自定义价模型的会话：本轮与会话都按用户价显示，会话数据来自单会话切片', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"below"}')
    localStorage.setItem(USER_PRICES_STORAGE_KEY, JSON.stringify(PRICE))
    const { calls } = stubFetch()
    render(<LiveCostBar sessionId={sessionId} t={t} seat="below" />)
    await waitFor(() => { expect(screen.getByTestId('billing-live-session').textContent).toContain(money(OWN_COST)) })
    expect(screen.getByTestId('billing-live-turn').textContent).toContain(money(TURN_COST))
    expect(screen.getByTestId('billing-live-cost-bar').getAttribute('data-session-source')).toBe('slice')
    expect(calls.some(path => path.startsWith('/api/billing/session-usage?session=sess-1'))).toBe(true)
  })

  it('会话的行就在文档里（服务端费用 0）但配了自定义价：仍按 id 现取切片来重估', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"below"}')
    localStorage.setItem(USER_PRICES_STORAGE_KEY, JSON.stringify(PRICE))
    const { calls } = stubFetch()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const path = String(input)
      calls.push(path)
      const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      if (path.startsWith('/api/billing/usage-stats')) return json({ bySession: [{ id: 'sess-1', cost: 0 }], byTurn: [TURN], byModel: {} })
      if (path.startsWith('/api/billing/subscriptions')) return json({ quotas: [] })
      return json({ session: 'sess-1', own: ownSlice() })
    }))
    render(<LiveCostBar sessionId={sessionId} t={t} seat="below" />)
    // 报告者看到的「始终为 0」：文档行在，但只有宿主目录价。
    await waitFor(() => { expect(screen.getByTestId('billing-live-session').textContent).toContain(money(OWN_COST)) })
    expect(calls.some(path => path.startsWith('/api/billing/session-usage?session=sess-1'))).toBe(true)
    expect(screen.getByTestId('billing-live-cost-bar').getAttribute('data-session-source')).toBe('slice')
  })

  it('工具行 chip 同样按用户价取会话累计（同一份数据钩子）', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"toolbar"}')
    localStorage.setItem(USER_PRICES_STORAGE_KEY, JSON.stringify(PRICE))
    stubFetch()
    render(<LiveCostChip sessionId={sessionId} t={t} />)
    await waitFor(() => { expect(screen.getByTestId('billing-live-cost-chip').textContent).toContain(money(OWN_COST)) })
  })

  it('端点不可达（404）时回落聚合文档的 bySession 行：数字与修复前一致，不显示假 0 以外的东西', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"below"}')
    localStorage.setItem(USER_PRICES_STORAGE_KEY, JSON.stringify(PRICE))
    stubFetch({ slice: () => new Response(JSON.stringify({ error: 'session not found' }), { status: 404, headers: { 'content-type': 'application/json' } }) })
    render(<LiveCostBar sessionId={sessionId} t={t} seat="below" />)
    // 文档里没有该会话的行 → 会话累计回落为 0；本轮仍能按 byTurn 的 token 桶重估。
    await waitFor(() => { expect(screen.getByTestId('billing-live-turn').textContent).toContain(money(TURN_COST)) })
    expect(screen.getByTestId('billing-live-session').textContent).toContain(money(0))
    expect(screen.getByTestId('billing-live-cost-bar').getAttribute('data-session-source')).toBe('doc')
  })

  it('没配自定义价、且会话的行就在文档里：不请求单会话端点（多数用户零额外请求）', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"below"}')
    const { calls } = stubFetch()
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const path = String(input)
      calls.push(path)
      const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      if (path.startsWith('/api/billing/usage-stats')) return json({ bySession: [{ id: 'sess-1', cost: 2.4 }], byTurn: [{ ...TURN, cost: 1.2 }] })
      return json({ quotas: [] })
    }))
    render(<LiveCostBar sessionId={sessionId} t={t} seat="below" />)
    await waitFor(() => { expect(screen.getByTestId('billing-live-session').textContent).toContain(money(2.4)) })
    expect(calls.some(path => path.startsWith('/api/billing/session-usage'))).toBe(false)
    expect(screen.getByTestId('billing-live-cost-bar').getAttribute('data-session-source')).toBe('doc')
  })

  it('设置页保存自定义价（同文档事件）后代费条即时重估并补取单会话切片', async () => {
    localStorage.setItem(LIVE_COST_BAR_STORAGE_KEY, '{"show":true,"position":"below"}')
    const { calls } = stubFetch()
    render(<LiveCostBar sessionId={sessionId} t={t} seat="below" />)
    // 修复前的样子：宿主目录价恒为 0 → 代费条上连「本轮 / 会话」费用段都不出现。
    await waitFor(() => { expect(calls.some(path => path.startsWith('/api/billing/session-usage'))).toBe(true) })
    expect(screen.queryByTestId('billing-live-turn')).toBeNull()
    expect(screen.queryByTestId('billing-live-session')).toBeNull()
    // 设置页保存价表：写 localStorage + 广播 → 代费条重读价表、重估、按 id 现取切片。
    await act(async () => { saveUserPrices(PRICE) })
    await waitFor(() => { expect(screen.getByTestId('billing-live-turn').textContent).toContain(money(TURN_COST)) })
    expect(screen.getByTestId('billing-live-session').textContent).toContain(money(OWN_COST))
    expect(getUserPrices()).toEqual(PRICE)
  })
})
