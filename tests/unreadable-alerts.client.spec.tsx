// @vitest-environment jsdom
/**
 * 读不了的会话不关提醒（unreadableSessions 回归）。
 *
 * 聚合把宿主拒读 / 读取失败的会话计入 unreadableSessions，面板据此提示「部分会话未能
 * 读取」（issue #84）。这个计数对不少老用户是长期存在的——极老的 v0 会话被宿主拒读后
 * 不会再恢复。仪表盘改版（e21a41a）把它并进了 `incomplete`，而 `incomplete` 同时是预算
 * 分档提醒、按模型预算提醒的闸门，并把余额提醒里的日均消耗置 0。结果是：只要有一个读不了
 * 的会话，两类预算通知就再也不弹，余额不足通知里的「约可撑 N 天」也变成「—」。
 *
 * 可读部分的费用是下界：按下界提醒只可能偏晚，不会误报。1.8.15 及之前一直是照常提醒。
 *
 * 契约：`unreadableSessions > 0` 时三类系统通知与 1.8.15 一致；只有读数过期
 * （`usage.stale`：取数失败后保留上一次读数 / 回落下发）才暂停按量提醒。
 */

import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key
const STORAGE_KEY = 'dsh.ui-usage-billing.budget'

/** 引入开关之前的持久化形状：没有 balanceNotify 键（缺省 = 开）。 */
type StoredBudget = {
  enabled: boolean
  amount: number
  tierAlertDays: Record<string, string>
  lastBalanceAlertDay: string
  lastTierSwitchAt: number
  modelBudgets: Record<string, number>
  modelTierAlertDays: Record<string, string>
}

function todayStamp(): string {
  const date = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function day(calls: number, input: number, output: number, cacheHit: number, cacheMiss: number, cost: number) {
  return { calls, input, output, cacheHit, cacheMiss, cost }
}

/** 今日 flash 花费 5 元：预算 10 元时跨 50% 档；模型预算 1 元时跨 80% / 100% 档。 */
function statsWithUnreadable(unreadable: number) {
  return {
    budget: 10,
    unreadableSessions: unreadable,
    total: day(1, 1000, 100, 0, 1000, 5),
    byModel: { flash: day(1, 1000, 100, 0, 1000, 5) },
    byDay: { [todayStamp()]: day(1, 1000, 100, 0, 1000, 5) },
    byDayModels: { [todayStamp()]: { flash: day(1, 1000, 100, 0, 1000, 5) } },
    bySession: [],
  }
}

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

/** 类型化 stub：实现用普通 function（vitest 对箭头实现的 mock 不可 new）。 */
function stubNotify(): ReturnType<typeof vi.fn> {
  const notify = vi.fn(function mockNotification(this: unknown, _title: string, _options?: { body?: string }) {})
  vi.stubGlobal('Notification', Object.assign(notify, { permission: 'granted', requestPermission: async () => 'granted' }))
  return notify
}

/** stats 之外的三类响应：价目走内置目录；余额行可选（给天数用例）；认领恒成功。 */
function stubFetch(stats: unknown, balance?: number): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = input
    const body = url.includes('/api/billing/pricing')
      ? { source: 'builtin' }
      : url.includes('/api/billing/balance')
        ? { balances: balance === undefined ? [] : [{ provider: 'deepseek', displayName: 'DeepSeek', currency: 'CNY', totalBalance: balance, isAvailable: true }] }
        : url.includes('/api/billing/notify-claim')
          ? { claimed: true }
          : stats
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
}

beforeEach(() => {
  localStorage.clear()
  // 跨实例提醒认领的进程内 Set 是模块级状态：清掉前序用例的同键拦截（issue #44）。
  notifiedKeys.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('unreadable sessions do not switch reminders off', () => {
  // 0 = 全部可读（对照组，钉住用例本身成立）；3 = 有读不了的会话。
  it.each([0, 3])('budget tier reminder fires with %i unreadable sessions', async (unreadable) => {
    const notify = stubNotify()
    stubFetch(statsWithUnreadable(unreadable))
    const { container } = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(container.querySelector('button')!)
    fireEvent.click(await screen.findByTestId('billing-tab-settings'))
    // 开启预算（默认 10 元）：5 / 10 = 50%，跨 50% 档 → 通知一次。
    fireEvent.click(await screen.findByTestId('billing-budget-toggle'))
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
    expect(notify.mock.calls[0]?.[1]?.body).toContain('50%')
  })

  it.each([0, 3])('model budget reminder fires with %i unreadable sessions', async (unreadable) => {
    const stored: StoredBudget = {
      enabled: false, amount: 0, tierAlertDays: {}, lastBalanceAlertDay: '', lastTierSwitchAt: 0,
      modelBudgets: { flash: 1 }, modelTierAlertDays: {},
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
    const notify = stubNotify()
    stubFetch(statsWithUnreadable(unreadable))
    const { container } = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(container.querySelector('button')!)
    // flash 本月 5 元 / 模型预算 1 元 = 500%：跨 80% / 100% 两档，只发最高档一次。
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
    expect(notify.mock.calls[0]?.[0]).toBe(zh.modelBudgetTitle)
    expect(notify.mock.calls[0]?.[1]?.body).toContain('100%')
  })

  it.each([0, 3])('low balance reminder keeps the days estimate with %i unreadable sessions', async (unreadable) => {
    const notify = stubNotify()
    // 余额 5 元（低于默认阈值 50 元）；今日花费 5 元 → 日均 5 元 → 约可撑 1 天。
    stubFetch(statsWithUnreadable(unreadable), 5)
    const { container } = render(<UsageBilling {...makeProps()} />)
    fireEvent.click(container.querySelector('button')!)
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
    expect(notify.mock.calls[0]?.[1]?.body).toContain('约可撑 1 天')
  })
})
