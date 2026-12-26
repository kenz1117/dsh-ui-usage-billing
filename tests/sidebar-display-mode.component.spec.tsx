// @vitest-environment jsdom
/** UI 剧本：三档侧栏入口、/usage 打开回调与老宿主防锁死降级（issue #108）。 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { UsageBillingMainPanel } from '../src/client/UsageBillingMainPanel.tsx'
import { BILLING_CARD_STORAGE_KEY, BILLING_DISPLAY_PLACEMENT_STORAGE_KEY } from '../src/client/usage-billing-settings.ts'
import { DASHBOARD_TABS } from '../src/client/domain/types.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { zh } from '../src/client/locales.ts'
import { notifiedKeys } from '../src/client/domain/notify.ts'

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

function stubEmptyFetch(): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    total: { calls: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0 },
    byModel: {}, byDay: {}, byDayModels: {}, byDayModelsSite: {},
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch)
}

function storeMode(mode: 'auto' | 'full' | 'compact' | 'hidden'): void {
  localStorage.setItem(BILLING_CARD_STORAGE_KEY, JSON.stringify({ mode, metric: 'money', span: 'day', showDelta: true }))
}

function makeProps(recoveryEntryAvailable: boolean, leftPanelAvailable = false): {
  props: Parameters<typeof UsageBilling>[0]
  openFromCommand: () => void
  commandHandler: () => (() => void) | undefined
} {
  const budgetStore = createBillingBudgetStore().create()
  let commandHandler: (() => void) | undefined
  const props = {
    wide: true,
    t,
    recoveryEntryAvailable,
    checkModels: async () => ({
      checked: true, available: true, models: 0, failures: 0, okProviders: [], badProviders: [],
    }),
    publishCosts: () => {},
    registerOpen: (handler: () => void) => {
      commandHandler = handler
      return () => { commandHandler = undefined }
    },
    leftPanelAvailable: () => leftPanelAvailable,
    subscribeLeftPanelAvailable: () => () => {},
    renderSlot: () => null,
    useStore: bindSnapshotSelector(budgetStore),
    actions: budgetStore.actions,
  } as unknown as Parameters<typeof UsageBilling>[0]
  return {
    props,
    openFromCommand: () => { commandHandler?.() },
    commandHandler: () => commandHandler,
  }
}

beforeEach(() => {
  localStorage.clear()
  notifiedKeys.clear()
  stubEmptyFetch()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('侧栏入口三档显示', () => {
  it('宽侧栏强制紧凑图标，点击仍打开仪表盘', async () => {
    storeMode('compact')
    const { props } = makeProps(true)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...props} />)

    expect(queryByTestId('billing-trigger')).toBeNull()
    // 用户显式选紧凑图标，不显示「自动收为图标」的归因提示（issue #148）。
    expect(getByTestId('billing-rail-button').getAttribute('title')).not.toContain('自动收为图标')
    fireEvent.click(getByTestId('billing-rail-button'))
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
  })

  it('完全隐藏后可经 /usage → 设置恢复完整卡片', async () => {
    storeMode('hidden')
    const { props, openFromCommand, commandHandler } = makeProps(true)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...props} />)

    expect(queryByTestId('billing-trigger')).toBeNull()
    expect(queryByTestId('billing-rail-button')).toBeNull()
    await waitFor(() => { expect(commandHandler()).toBeTypeOf('function') })
    await act(async () => { openFromCommand() })
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })

    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => { expect(getByTestId('billing-card-setting')).toBeTruthy() })
    expect(getByTestId('billing-card-mode-hidden-hint').textContent).toContain('恢复显示')
    fireEvent.click(getByTestId('billing-card-mode-full'))
    expect(getByTestId('billing-trigger')).toBeTruthy()
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY) ?? '{}').mode).toBe('full')
  })

  it('老宿主读到 hidden 也降级紧凑图标，并在设置中禁用隐藏', async () => {
    storeMode('hidden')
    const { props } = makeProps(false)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...props} />)

    expect(queryByTestId('billing-trigger')).toBeNull()
    fireEvent.click(getByTestId('billing-rail-button'))
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => { expect(getByTestId('billing-card-setting')).toBeTruthy() })
    expect(getByTestId('billing-card-mode-compact').getAttribute('aria-pressed')).toBe('true')
    expect(getByTestId('billing-card-mode-hidden')).toHaveProperty('disabled', true)
    expect(getByTestId('billing-card-mode-fallback').textContent).toContain('避免仪表盘无法打开')
  })

  it('设置页四档切换即时生效并写入 localStorage', async () => {
    storeMode('full')
    const { props } = makeProps(true)
    const { getByTestId, queryByTestId } = render(<UsageBilling {...props} />)

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => { expect(getByTestId('billing-card-setting')).toBeTruthy() })

    const floatSetting = within(getByTestId('billing-float-setting'))
    const cardSetting = within(getByTestId('billing-card-setting'))
    expect(getByTestId('billing-trigger').getAttribute('data-tone')).toBe('blue')
    fireEvent.click(cardSetting.getByTestId('billing-card-tone-neutral'))
    expect(getByTestId('billing-trigger').getAttribute('data-tone')).toBe('neutral')
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY)!).tone).toBe('neutral')
    const entryMode = floatSetting.getByTestId('billing-card-mode')
    expect(cardSetting.queryByTestId('billing-card-mode')).toBeNull()
    expect(entryMode.compareDocumentPosition(floatSetting.getByTestId('billing-float-mode')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(getByTestId('billing-card-mode-full-hint').textContent).toContain('始终显示完整卡片')

    fireEvent.click(getByTestId('billing-card-mode-compact'))
    expect(queryByTestId('billing-card-mode-full-hint')).toBeNull()
    expect(queryByTestId('billing-trigger')).toBeNull()
    expect(getByTestId('billing-rail-button')).toBeTruthy()
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY) ?? '{}').mode).toBe('compact')

    fireEvent.click(getByTestId('billing-card-mode-hidden'))
    expect(queryByTestId('billing-trigger')).toBeNull()
    expect(queryByTestId('billing-rail-button')).toBeNull()
    expect(getByTestId('billing-card-mode-hidden-hint').textContent).toContain('/usage')
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY) ?? '{}').mode).toBe('hidden')

    fireEvent.click(getByTestId('billing-card-mode-full'))
    expect(getByTestId('billing-trigger')).toBeTruthy()
    expect(getByTestId('billing-card-mode-full-hint').textContent).toContain('始终显示完整卡片')
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY) ?? '{}').mode).toBe('full')

    // 切回「自动」：默认档，按座位容量决定形态（issue #148）
    fireEvent.click(getByTestId('billing-card-mode-auto'))
    expect(getByTestId('billing-card-mode-auto-hint').textContent).toContain('按座位容量自动决定形态')
    expect(JSON.parse(localStorage.getItem(BILLING_CARD_STORAGE_KEY) ?? '{}').mode).toBe('auto')
  })

  it('展示位置三档即时切换，左侧独占时 /usage 仍可打开弹窗', async () => {
    storeMode('full')
    const { props, openFromCommand } = makeProps(true, true)
    const { getByTestId, getByRole, queryByTestId } = render(<UsageBilling {...props} />)

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => { expect(getByTestId('billing-display-placement-select')).toBeTruthy() })

    fireEvent.click(getByTestId('billing-display-placement-select'))
    fireEvent.click(getByRole('menuitem', { name: '左侧边栏' }))
    await waitFor(() => { expect(localStorage.getItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY)).toBe('left') })
    expect(queryByTestId('billing-trigger')).toBeNull()
    expect(getByTestId('billing-display-placement-hint').textContent).toContain('宿主主面板')

    fireEvent.click(getByTestId('billing-display-placement-select'))
    fireEvent.click(getByRole('menuitem', { name: '均显示' }))
    await waitFor(() => { expect(localStorage.getItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY)).toBe('both') })
    expect(getByTestId('billing-trigger')).toBeTruthy()

    fireEvent.click(getByTestId('billing-display-placement-select'))
    fireEvent.click(getByRole('menuitem', { name: '底侧边栏' }))
    await waitFor(() => { expect(localStorage.getItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY)).toBe('footer') })
    expect(getByTestId('billing-trigger')).toBeTruthy()

    fireEvent.click(getByTestId('billing-display-placement-select'))
    fireEvent.click(getByRole('menuitem', { name: '左侧边栏' }))
    await waitFor(() => { expect(queryByTestId('billing-trigger')).toBeNull() })
    fireEvent.click(getByTestId('billing-close'))
    await waitFor(() => { expect(queryByTestId('billing-dashboard')).toBeNull() })
    await act(async () => { openFromCommand() })
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
  })

  it('老宿主读到 left 也保留底部入口并禁用左侧选项', async () => {
    storeMode('full')
    localStorage.setItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY, 'left')
    const { props } = makeProps(true, false)
    const { getByTestId, getByRole } = render(<UsageBilling {...props} />)

    fireEvent.click(getByTestId('billing-trigger'))
    await waitFor(() => { expect(getByTestId('billing-dashboard')).toBeTruthy() })
    fireEvent.click(getByTestId('billing-tab-settings'))
    await waitFor(() => { expect(getByTestId('billing-display-placement-fallback').textContent).toContain('已保留底侧边栏入口') })
    expect(getByTestId('billing-display-placement-select').textContent).toContain('底侧边栏')
    expect(localStorage.getItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY)).toBe('left')
    fireEvent.click(getByTestId('billing-display-placement-select'))
    expect(getByRole('menuitem', { name: '左侧边栏' })).toHaveProperty('disabled', true)
    expect(getByRole('menuitem', { name: '均显示' })).toHaveProperty('disabled', true)
  })

  it('main 主面板复用完整 8 Tab，不渲染 Modal、底部触发器或关闭按钮', async () => {
    const { props, commandHandler } = makeProps(true, true)
    const { getByTestId, queryByTestId } = render(<UsageBillingMainPanel {...props} />)

    await waitFor(() => { expect(getByTestId('billing-main-panel-dashboard')).toBeTruthy() })
    expect(getByTestId('billing-main-panel')).toBeTruthy()
    expect(queryByTestId('billing-dashboard')).toBeNull()
    expect(queryByTestId('billing-trigger')).toBeNull()
    expect(queryByTestId('billing-rail-button')).toBeNull()
    expect(queryByTestId('billing-close')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(commandHandler()).toBeUndefined()
    expect(getByTestId('billing-tab-nav').querySelectorAll('[role="tab"]')).toHaveLength(8)
    for (const tab of DASHBOARD_TABS) {
      const button = getByTestId(`billing-tab-${tab.id}`)
      fireEvent.click(button)
      expect(button.getAttribute('aria-selected')).toBe('true')
    }
    expect(getByTestId('billing-display-placement-select')).toBeTruthy()
  })
})
