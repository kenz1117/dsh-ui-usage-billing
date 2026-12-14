// @vitest-environment jsdom
/**
 * issue #155：余额不足的系统通知可以关。
 *
 * 报告者的场景：余额长期低于阈值（默认 ¥50），而提醒的去重键是「当天」——跨过
 * 零点就再弹一次，于是每天零点系统通知栏都有一条「约可撑 N 天」。
 *
 * 契约：
 * 1. 设置「提醒」分区新增「余额不足提醒」开关，**缺省开**（行为与此前一致）；
 * 2. 关的只是**系统通知**——余额不足的状态仍留在界面上；关闭期间不写「今天已提醒」，
 *    规则只有一条：开着 + 不足 + 今天没提醒过 → 提醒（重新打开后立即提醒一次）；
 * 3. v1.8.3-alpha.27 之前的持久化状态没有 `balanceNotify` 键（宿主 store 引擎
 *    rehydrate 按整体替换恢复，不与 init() 合并）→ 读取点兜底为开：不得崩，
 *    也不得把老用户的提醒静默关掉。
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

/** 本地时区今日日期戳（与组件的 localDayStamp 同规则）。 */
function todayStamp(): string {
  const date = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 引入开关之前的持久化形状（v1.8.3-alpha.26 及更早）：没有 balanceNotify 键。 */
const PRE_SWITCH_STATE = {
  enabled: false,
  amount: 0,
  tierAlertDays: {},
  lastBalanceAlertDay: '',
  lastTierSwitchAt: 0,
  modelBudgets: {},
  modelTierAlertDays: {},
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

/** 通知已授权的浏览器。实现用普通 function：vitest 对箭头实现的 mock 不可 new，
 *  组件里 `new Notification` 会抛 TypeError 并触发认领链的兜底重发。 */
function stubNotification() {
  const notify = vi.fn(function mockNotification(this: unknown, _title: string, _options?: { body?: string }) {})
  vi.stubGlobal('Notification', Object.assign(notify, {
    permission: 'granted',
    requestPermission: async () => 'granted',
  }))
  return notify
}

/** 今日花 5 元、余额 5 元（低于默认阈值 50 元）→ 余额不足。返回每条请求的 URL。 */
function stubBilling(): string[] {
  const urls: string[] = []
  const row = { calls: 1, input: 1000, output: 100, cacheHit: 0, cacheMiss: 1000, cost: 5 }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    urls.push(url)
    const body = url.includes('/api/billing/pricing')
      ? { source: 'builtin' }
      : url.includes('/api/billing/balance')
        ? { balances: [{ provider: 'deepseek', displayName: 'DeepSeek', currency: 'CNY', totalBalance: 5, isAvailable: true }] }
        : url.includes('/api/billing/notify-claim')
          ? { claimed: true }
          : { total: row, byModel: { flash: row }, byDay: { [todayStamp()]: row }, byDayModels: {}, bySession: [] }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return urls
}

const settled = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 40) })

async function openDashboard(): Promise<void> {
  render(<UsageBilling {...makeProps()} />)
  fireEvent.click(screen.getByTestId('billing-trigger'))
  await screen.findByTestId('billing-dashboard')
}

function persisted(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>
}

async function openAlertSettings(): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId('billing-tab-settings'))
  return screen.findByTestId('billing-balance-alert-settings')
}

describe('issue #155 余额不足系统通知开关', () => {
  it('开关缺省开：余额不足照常提醒一次，说明行写明规则与当前阈值', async () => {
    const notify = stubNotification()
    stubBilling()
    await openDashboard()
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })

    const card = await openAlertSettings()
    const toggle = screen.getByTestId('billing-balance-alert-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(card.textContent).toContain(zh.balanceAlert)
    // 说明行照实写明当前阈值（默认 50 元）。
    expect(screen.getByTestId('billing-balance-alert-desc').textContent).toContain('50')

    // 当天已经提醒过：关掉再打开也不重复弹（去重键是「当天」）。
    fireEvent.click(toggle)
    await waitFor(() => { expect(screen.getByTestId('billing-balance-alert-toggle').getAttribute('aria-checked')).toBe('false') })
    fireEvent.click(screen.getByTestId('billing-balance-alert-toggle'))
    await waitFor(() => { expect(screen.getByTestId('billing-balance-alert-toggle').getAttribute('aria-checked')).toBe('true') })
    await settled()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('老持久化状态（缺 balanceNotify 键）按「开」兜底：不崩、提醒照发、开关显示为开', async () => {
    // v1.8.3-alpha.26 及更早写入的状态没有这一键；rehydrate 整体替换不合并 init()。
    localStorage.setItem(STORAGE_KEY, JSON.stringify(PRE_SWITCH_STATE))
    const notify = stubNotification()
    stubBilling()
    await openDashboard()
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })

    await openAlertSettings()
    expect(screen.getByTestId('billing-balance-alert-toggle').getAttribute('aria-checked')).toBe('true')
  })

  it('关掉后余额不足不再发系统通知，也不写「今天已提醒」', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...PRE_SWITCH_STATE, balanceNotify: false }))
    const notify = stubNotification()
    const urls = stubBilling()
    await openDashboard()
    // 等余额请求真发出去并落定，再断言「没有通知」——否则是空等出来的假通过。
    await waitFor(() => { expect(urls.some(url => url.includes('/api/billing/balance'))).toBe(true) })
    await settled()
    expect(urls.some(url => url.includes('/api/billing/notify-claim'))).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(persisted().lastBalanceAlertDay).toBe('')

    // 重新打开：余额仍不足且今天没提醒过 → 立即提醒一次，开关写回 store。
    await openAlertSettings()
    const toggle = screen.getByTestId('billing-balance-alert-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => { expect(notify).toHaveBeenCalledTimes(1) })
    expect(notify.mock.calls[0]?.[1]?.body).toContain('请及时充值')
    await waitFor(() => {
      expect(screen.getByTestId('billing-balance-alert-toggle').getAttribute('aria-checked')).toBe('true')
      expect(persisted().balanceNotify).toBe(true)
    })
  })

  it('开关只关系统通知：说明行照实写明关掉后界面上还看得到什么', async () => {
    stubBilling()
    await openDashboard()
    await openAlertSettings()
    expect(screen.getByTestId('billing-balance-alert-desc').textContent).toContain(zh.balanceAlertOnDesc)

    fireEvent.click(screen.getByTestId('billing-balance-alert-toggle'))
    await waitFor(() => {
      expect(screen.getByTestId('billing-balance-alert-toggle').getAttribute('aria-checked')).toBe('false')
      expect(persisted().balanceNotify).toBe(false)
    })
    // 「失败必须可见」：关的只是通知，余额与可用天数照常显示在「账单」里。
    // （真机核实过：悬停速览只列当前模型通道的余额，低余额属于别的路由时它不列——
    //   所以文案说的是「账单」，不是速览。）
    const desc = screen.getByTestId('billing-balance-alert-desc').textContent ?? ''
    expect(desc).toContain('账单')
    expect(desc).not.toContain('悬停速览')
  })

  it('设置搜索「余额」能找到这张卡（分区关键词随卡片一起补）', async () => {
    stubBilling()
    await openDashboard()
    fireEvent.click(screen.getByTestId('billing-tab-settings'))
    const card = await screen.findByTestId('billing-balance-alert-settings')
    fireEvent.change(screen.getByTestId('billing-settings-search'), { target: { value: '余额' } })
    expect(card.hidden).toBe(false)
  })
})
