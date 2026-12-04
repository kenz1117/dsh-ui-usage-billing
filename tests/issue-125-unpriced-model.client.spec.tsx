// @vitest-environment jsdom
/**
 * issue #125：中转站模型 id 带路由前缀（`cn:deepseek v4.1`）→ 费用恒为 0。
 *
 * 计价修复（冒号分段归一 + `deepseek-v4.1` 别名）由 tests/pricing.spec.ts 覆盖；
 * 本文件钉两条**可发现性**回归——用户补价的前提是「看得见未收录的模型 id」：
 * 1. 概览横幅直接列出未收录 id（此前只能回会话日志手抄，抄错即「自定义价无效」）；
 * 2. 「去补价」按钮跳到设置页的自定义单价分区，且未收录 id 进该分区的候选列表。
 */

import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

// 测试套件承担宿主注入角色：目录与别名表在模块加载时全量注入（宿主 activate
// 同一入口），否则计价消费方读到空目录。
applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

/** 未收录模型 id（中转站路由前缀形态；两条一起给，验证列表而非单条渲染）。 */
const UNPRICED = ['cn:deepseek v4.1', 'cn：deepseek v4.1']

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubUsageStats(configured: () => unknown[] = () => [], overrides: object = {}, discovery?: () => Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/pricing-models') && discovery) return discovery()
    const body = url.endsWith('/pricing-models')
      ? { models: configured().map(key => ({ key, name: key, channel: 'Relay', route: 'relay', origin: 'https://relay.test' })), partial: false, unlistedSources: [] }
      : url.includes('/api/billing/pricing')
      ? { source: 'builtin' }
      : {
          total: { calls: 2, input: 10000, output: 5000, cacheHit: 0, cacheMiss: 10000, cost: 0, reasoning: 0 },
          byModel: {
            'cn:deepseek v4.1': { calls: 2, input: 10000, output: 5000, cacheHit: 0, cacheMiss: 10000, cost: 0, reasoning: 0, officialCalls: 0, officialCost: 0 },
          },
          byDay: {},
          byDayModels: {},
          byDayModelsSite: {},
          unpricedModels: UNPRICED,
          updatedAt: 0, ...overrides,
        }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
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

describe('issue #125 未收录模型的可发现性', () => {
  it('locks and deduplicates selections, preserves edits across discovery and requires explicit prices', async () => {
    let keys = ['relay：unknown', 'flash']
    stubUsageStats(() => keys)
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker')
    const select = (key: string) => fireEvent.change(picker, { target: { value: JSON.stringify([key, 'https://relay.test']) } })
    await waitFor(() => expect(picker.textContent).toContain('relay：unknown'))
    select('relay：unknown'); select('relay：unknown')
    expect(screen.getAllByTestId('billing-user-price-row')).toHaveLength(1)
    expect((screen.getByTestId('billing-user-price-model') as HTMLInputElement).readOnly).toBe(true)
    const save = screen.getByTestId('billing-user-price-save') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const inputs = screen.getByTestId('billing-user-price-normal').querySelectorAll('input')
    for (const input of inputs) fireEvent.change(input, { target: { value: '0' } })
    expect(save.disabled).toBe(false)
    const off = screen.getByTestId('billing-user-price-offpeak').querySelectorAll('input')
    fireEvent.change(off[0]!, { target: { value: '0' } }); expect(save.disabled).toBe(true)
    for (const input of [...off].slice(1)) fireEvent.change(input, { target: { value: '0' } })
    expect(save.disabled).toBe(false)
    keys = ['flash', 'added']
    fireEvent.focus(window)
    await waitFor(() => expect(picker.textContent).toContain('added'))
    expect(inputs[0]!.value).toBe('0')
    select('flash')
    expect(screen.getAllByTestId('billing-user-price-row')).toHaveLength(2)
    expect(Number(screen.getAllByTestId('billing-user-price-normal')[1]!.querySelector('input')!.value)).toBeGreaterThan(0)
    fireEvent.click(save)
    const rows = JSON.parse(localStorage.getItem('dsh.ui-usage-billing.prices')!)
    expect(rows[0]).toEqual({ key: 'relay：unknown', origin: 'https://relay.test', input: 0, output: 0, cacheHit: 0, offPeak: { input: 0, output: 0, cacheHit: 0 } })
  })

  it('can hide catalog-only options without dropping a configured source, observed ID or draft, and remembers this choice', async () => {
    stubUsageStats(() => ['flash'])
    const open = async () => {
      render(<UsageBilling {...makeProps()} />)
      fireEvent.click(screen.getByTestId('billing-trigger'))
      fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
      return await screen.findByTestId('billing-price-picker') as HTMLSelectElement
    }
    let picker = await open()
    const values = () => Array.from(picker.options, opt => opt.value)
    const catalogId = JSON.stringify(['pro', ''])
    const relayId = JSON.stringify(['flash', 'https://relay.test'])
    await waitFor(() => expect(values()).toContain(relayId))
    fireEvent.change(picker, { target: { value: catalogId } })
    fireEvent.click(screen.getByRole('checkbox', { name: t('priceCatalogToggle') }))
    expect(values()).not.toContain(catalogId)
    expect(values()).toContain(relayId)
    expect(values()).toContain(JSON.stringify([UNPRICED[0], '', 'unknown']))
    expect((screen.getByTestId('billing-user-price-model') as HTMLInputElement).value).toBe('pro')
    cleanup()
    picker = await open()
    expect(values()).not.toContain(catalogId)
    fireEvent.click(screen.getByRole('checkbox', { name: t('priceCatalogToggle') }))
    expect(values()).toContain(catalogId)
  })

  it('shows one explicit configuration status per option during pending, partial, failed and complete discovery', async () => {
    const model = { key: 'flash', name: 'flash', route: 'relay', channel: 'Relay', origin: 'https://relay.test' }
    let respond!: (response: Response) => void
    const discovery = vi.fn(() => new Promise<Response>(done => { respond = done }))
    const cell = { calls: 1, input: 8, output: 2, cacheHit: 0, cacheMiss: 8, cost: 0 }
    stubUsageStats(undefined, { byDayModelsSite: { day: { flash: {
      'site:https://relay.test': cell, 'site:https://other.test': cell,
    } } } }, discovery)
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker') as HTMLSelectElement
    const labels = () => [...picker.options].filter(o => o.value).map(o => o.text)
    const status = (key: string, origin = '') => [...picker.options].find(o => o.value === JSON.stringify([key, origin]))?.text.split(' · ')[0]
    const reply = async (body: object, code = 200) => act(async () => { respond(new Response(JSON.stringify(body), { status: code })) })
    const assertOne = () => expect(labels().every(text => text.split(' · ').filter(part => ['已配置', '未配置', '配置状态待确认'].includes(part)).length === 1)).toBe(true)
    expect(labels().every(label => label.startsWith('配置状态待确认 · '))).toBe(true)
    assertOne()
    await reply({ models: [model], partial: true, unlistedSources: [] })
    expect(status('flash')).toBe('已配置')
    expect(status('flash', model.origin)).toBe('已配置')
    expect(status('flash', 'https://other.test')).toBe('配置状态待确认')
    expect(status('pro')).toBe('配置状态待确认')
    assertOne()
    fireEvent.focus(window)
    await reply({}, 503)
    expect(status('flash', model.origin)).toBe('配置状态待确认')
    assertOne()
    fireEvent.focus(window)
    await reply({ models: [model], partial: false, unlistedSources: [] })
    expect(status('flash')).toBe('已配置')
    expect(status('flash', 'https://other.test')).toBe('未配置')
    expect(status('pro')).toBe('未配置')
    assertOne()
    fireEvent.focus(window)
    await reply({ models: [model], partial: false, unlistedSources: ['direct:deepseek-account'] })
    expect(status('pro')).toBe('配置状态待确认')
    expect(status('flash', 'https://other.test')).toBe('未配置')
  })

  it('shows the recorded search share with catalog-only options hidden', async () => {
    const cell = { input: 0, output: 0, cacheMiss: 0, cacheHit: 0, cost: 0 }
    stubUsageStats(() => [], { searchCallEstimateCny: 0.03, byDayModelsSite: {
      '2026-11-28': { flash: { 'direct:deepseek': { ...cell, calls: 86, searchCalls: 86 } } },
      '2026-11-29': { flash: { 'direct:deepseek': { ...cell, calls: 18, searchCalls: 17 } } },
    } })
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker')
    fireEvent.click(screen.getByRole('checkbox', { name: t('priceCatalogToggle') }))
    expect(picker.textContent).toContain('有调用记录 · deepseek · DeepSeek 联网搜索 103/104 次')
    expect(screen.getByText(/当前设置为每次 ¥0\.03/)).toBeTruthy()
  })

  it('keeps missing routes distinct and requires explicit model-wide price editing', async () => {
    const priceKey = 'dsh.ui-usage-billing.prices'
    const saved = JSON.stringify([{ key: 'flash', input: 2, cacheHit: 1, output: 4 }])
    localStorage.setItem(priceKey, saved)
    const cell = { calls: 1, input: 100, output: 0, cacheMiss: 100, cacheHit: 0, cost: 0 }
    stubUsageStats(() => [], { byDayModelsSite: { '2026-11-30': { flash: { 'unresolved:a': cell, 'unresolved:b': cell } } }, channelStatus: { 'unresolved:a': 'missing', 'unresolved:b': 'missing' } })
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker') as HTMLSelectElement
    for (const route of ['a', 'b']) {
      const id = JSON.stringify(['flash', '', `unresolved:${route}`])
      expect([...picker.options].find(option => option.value === id)?.textContent).toContain('未配置 · 有调用记录')
      fireEvent.change(picker, { target: { value: id } })
      expect(screen.getByText(t('priceMissingScopeHint'))).toBeTruthy()
      expect((screen.getByTestId('billing-user-price-model') as HTMLInputElement).readOnly).toBe(false)
    }
    fireEvent.click(screen.getByRole('button', { name: t('priceEditModelWide') }))
    expect((screen.getByTestId('billing-user-price-model') as HTMLInputElement).readOnly).toBe(true)
    expect(localStorage.getItem(priceKey)).toBe(saved)
  })

  it('saves a catalog selection and explicit zero while retaining the prior price and raw draft of an invalid row', async () => {
    const store = 'dsh.ui-usage-billing.prices'
    const saved = { key: 'saved', origin: 'https://saved.test', input: 1, cacheHit: 2, output: 3 }
    localStorage.setItem(store, JSON.stringify([{ ...saved, key: 'remove' }, saved]))
    stubUsageStats()
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker') as HTMLSelectElement
    const catalog = JSON.stringify(['flash', ''])
    expect([...picker.options].some(option => option.value === catalog)).toBe(true)
    fireEvent.change(picker, { target: { value: catalog } })
    const model = screen.getAllByTestId('billing-user-price-model')[1] as HTMLInputElement
    fireEvent.change(model, { target: { value: 'renamed' } })
    const invalid = screen.getAllByTestId('billing-user-price-normal')[1]!.querySelector('input')!
    fireEvent.change(invalid, { target: { value: '-1.50' } }); fireEvent.blur(invalid)
    fireEvent.click(screen.getAllByTestId('billing-user-price-select')[0]!)
    fireEvent.click(screen.getByTestId('billing-user-price-remove-selected'))
    expect(screen.getAllByTestId('billing-user-price-normal')[0]!.querySelector('input')).toBe(invalid)
    const catalogInputs = screen.getAllByTestId('billing-user-price-normal')[1]!.querySelectorAll('input')
    for (const input of catalogInputs) fireEvent.change(input, { target: { value: '0' } })
    fireEvent.click(screen.getByTestId('billing-user-price-save'))
    expect(invalid.value).toBe('-1.50')
    expect(model.value).toBe('renamed')
    expect(JSON.parse(localStorage.getItem(store)!)).toEqual([saved, expect.objectContaining({ key: 'flash', input: 0, cacheHit: 0, output: 0 })])
    expect(screen.getAllByTestId('billing-user-price-row')[0]!.textContent).toContain(t('priceIncomplete'))
    expect(screen.getAllByTestId('billing-user-price-row')[1]!.textContent).toContain(t('priceSaved'))
    expect((screen.getByTestId('billing-user-price-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('recalculates the dashboard after saving a catalog price, including a zero-priced source estimate', async () => {
    const cell = { calls: 1, input: 1_000_000, cacheMiss: 750_000, cacheHit: 250_000, output: 500_000, cost: 3, reasoning: 0 }
    const total = { calls: 2, input: 2_000_000, cacheMiss: 1_500_000, cacheHit: 500_000, output: 1_000_000, cost: 6, reasoning: 0 }
    const legacy = '2026-11-01', modern = '2026-11-02'
    stubUsageStats(undefined, {
      total, byModel: { flash: total }, byDay: { [legacy]: cell, [modern]: cell },
      byDayModels: { [legacy]: { flash: cell }, [modern]: { flash: cell } },
      byDayModelsSite: { [modern]: { flash: { 'site:https://relay.test': cell } } }, unpricedModels: [],
      // A stale server-supplied hint must never become a client-side pricing decision.
      sourceEstimatedModels: ['not-from-recost'],
    })
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    const hero = () => Number(screen.getByTestId('billing-hero-range-value').textContent)
    await waitFor(() => expect(hero()).toBe(6))
    expect(screen.queryByTestId('billing-source-estimate')).toBeNull()
    fireEvent.click(screen.getByTestId('billing-tab-settings'))
    const picker = await screen.findByTestId('billing-price-picker') as HTMLSelectElement
    // Only the relay-specific option comes from observed usage; the model default is from the catalog.
    const id = JSON.stringify(['flash', ''])
    expect([...picker.options].filter(option => option.value === id)).toHaveLength(1)
    fireEvent.change(picker, { target: { value: id } })
    const setPrices = (rates: string[]) => {
      screen.getByTestId('billing-user-price-normal').querySelectorAll('input').forEach((field, i) => {
        fireEvent.change(field, { target: { value: rates[i] } })
      })
      for (const field of screen.getByTestId('billing-user-price-offpeak').querySelectorAll('input')) {
        fireEvent.change(field, { target: { value: '' } })
      }
    }
    setPrices(['8', '4', '10'])
    fireEvent.click(screen.getByTestId('billing-user-price-save'))
    fireEvent.click(screen.getByTestId('billing-tab-overview'))
    // Two calls × (0.75M misses × ¥8 + 0.25M hits × ¥4 + 0.5M output × ¥10).
    expect(hero()).toBe(24)
    expect(screen.queryByTestId('billing-source-estimate')).toBeNull()

    fireEvent.click(screen.getByTestId('billing-tab-settings'))
    const origin = screen.getByTestId('billing-user-price-origin') as HTMLInputElement
    if (origin.readOnly) fireEvent.click(screen.getByRole('button', { name: t('userPriceEditIdentity') }))
    fireEvent.change(origin, { target: { value: 'https://relay.test' } })
    setPrices(['0', '0', '0'])
    fireEvent.click(screen.getByTestId('billing-user-price-save'))
    fireEvent.click(screen.getByTestId('billing-tab-overview'))
    expect(screen.getByTestId('billing-source-estimate').textContent).toBe(`${t('sourceEstimate')} · flash`)
    expect(hero()).toBe(0)
  })

  it.each([{}, { origin: 'https://relay.test' }])('displays uncovered plan usage alongside a free rate %j on the same model', async (scope) => {
    const day = '2026-11-01'
    const cell = { calls: 1, input: 1_000_000, cacheHit: 0, cacheMiss: 1_000_000, output: 0, cost: 0, reasoning: 0 }
    const flash = { ...cell, calls: 2, input: 2_000_000, cacheMiss: 2_000_000, cost: 3 }
    const total = { ...flash, calls: 3, input: 3_000_000, cacheMiss: 3_000_000 }
    const models = { flash, pro: { ...cell, plan: true } }
    localStorage.setItem('dsh.ui-usage-billing.prices', JSON.stringify([
      { key: 'flash', ...scope, input: 0, cacheHit: 0, output: 0 },
    ]))
    stubUsageStats(undefined, {
      total, byDay: { [day]: total }, byModel: models, byDayModels: { [day]: models },
      byDayModelsSite: { [day]: { flash: { 'site:https://relay.test': { ...cell, cost: 3 }, 'direct:plan': { ...cell, plan: true } } } },
    })
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    // One uncovered million-token Flash call (¥1.50) and one Pro call (¥6.75).
    await waitFor(() => expect(screen.getByTestId('billing-hero-range-value').textContent).toBe('8.25'))
  })

  it('shows partial discovery, ignores malformed rows, and unlocks identity only on Edit', async () => {
    stubUsageStats(() => [42, 'valid:relay'])
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    fireEvent.click(await screen.findByTestId('billing-unpriced-fix'))
    const picker = await screen.findByTestId('billing-price-picker')
    await screen.findByText(t('priceModelsPartial'))
    expect(picker.textContent).toContain('valid:relay')
    expect(picker.textContent).not.toContain('42')
    fireEvent.change(picker, { target: { value: JSON.stringify(['valid:relay', 'https://relay.test']) } })
    const model = screen.getByTestId('billing-user-price-model') as HTMLInputElement
    const origin = screen.getByTestId('billing-user-price-origin') as HTMLInputElement
    expect(model.readOnly).toBe(true)
    expect(origin.readOnly).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: t('userPriceEditIdentity') }))
    expect(model.readOnly).toBe(false)
    expect(origin.readOnly).toBe(false)
    expect(document.activeElement).toBe(model)
    expect(model.value).toBe('valid:relay')
    expect(origin.value).toBe('https://relay.test')
    fireEvent.change(origin, { target: { value: 'alt.test/v1' } })
    for (const input of screen.getByTestId('billing-user-price-normal').querySelectorAll('input')) {
      fireEvent.change(input, { target: { value: '1' } })
    }
    fireEvent.click(screen.getByTestId('billing-user-price-save'))
    expect(JSON.parse(localStorage.getItem('dsh.ui-usage-billing.prices')!)[0]).toMatchObject({
      key: 'valid:relay', origin: 'https://alt.test', input: 1,
    })
  })

  it('labels only the model actually estimated from a sole source, and identifies unresolved usage separately', async () => {
    const cell = { calls: 1, input: 100, output: 10, cacheHit: 0, cacheMiss: 100, cost: 0, reasoning: 0 }
    const models = { legacy: cell, exact: cell, empty: cell, defaulted: cell }
    const source = { origin: 'https://relay.test', input: 1, cacheHit: 0, output: 1 }
    localStorage.setItem('dsh.ui-usage-billing.prices', JSON.stringify([
      ...Object.keys(models).map(key => ({ key, ...source })), { key: 'defaulted', input: 2, cacheHit: 0, output: 2 },
    ]))
    const day = '2026-11-01'
    stubUsageStats(undefined, { byModel: models, byDayModels: { [day]: models }, byDay: { [day]: cell }, unpricedModels: Object.keys(models),
      byDayModelsSite: { [day]: { exact: { 'site:https://relay.test': cell }, empty: {} } } })
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    const estimate = await screen.findByTestId('billing-source-estimate')
    expect(estimate.textContent).toBe(`${t('sourceEstimate')} · legacy`)
    const unresolved = screen.getByTestId('billing-unpriced-hint')
    expect(unresolved.textContent).toContain('empty')
    for (const key of ['legacy', 'exact', 'defaulted']) expect(unresolved.textContent).not.toContain(key)
  })

  it('概览横幅列出未收录模型 id', async () => {
    stubUsageStats()
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    const hint = await screen.findByTestId('billing-unpriced-hint')
    await waitFor(() => {
      expect(hint.textContent).toContain('cn:deepseek v4.1')
      expect(hint.textContent).toContain('cn：deepseek v4.1')
    })
  })

  it('「去补价」跳到设置页的自定义单价分区，未收录 id 进候选列表', async () => {
    let showSection = (_id: string) => {}
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) {
        showSection = id => callback([{ isIntersecting: true, boundingClientRect: { top: 0 }, target: document.getElementById(id) }] as IntersectionObserverEntry[], this as unknown as IntersectionObserver)
      }
      observe(section: HTMLElement) {
        // Another independent settings card can precede user prices in the advanced group.
        if (section.id === 'settings-advanced' && !section.querySelector('h3[data-sibling]')) {
          const heading = document.createElement('h3')
          heading.dataset.sibling = 'true'
          heading.textContent = '峰谷'
          section.prepend(heading)
        }
      }
      disconnect() {}
    })
    stubUsageStats()
    render(<UsageBilling {...makeProps()} />)
    fireEvent.click(screen.getByTestId('billing-trigger'))
    const fix = await screen.findByTestId('billing-unpriced-fix')
    fireEvent.click(fix)
    // 落到设置分区：自定义单价卡可见（高级分区未被搜索过滤隐藏）。
    const card = await screen.findByTestId('billing-user-prices')
    expect(card.closest('[hidden]')).toBeNull()
    expect(document.activeElement).toBe(card.querySelector('h3'))
    const budget = screen.getByTestId('billing-budget')
    expect(budget.hidden).toBe(false)
    const search = screen.getByTestId('billing-settings-search')
    fireEvent.change(search, { target: { value: '单价' } })
    expect(budget.hidden).toBe(true)
    const anchor = screen.getByTestId('billing-settings-nav-budget')
    fireEvent.click(anchor)
    expect(budget.hidden).toBe(false)
    expect((search as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(budget.querySelector('h3'))
    expect(anchor.getAttribute('aria-current')).toBe('location')
    act(() => showSection('settings-display-extra'))
    expect(screen.getByTestId('billing-settings-nav-display').getAttribute('aria-current')).toBe('location')
    // At the end About cannot always reach the top, even while Display still intersects.
    const body = screen.getByTestId('billing-tab-panel-settings').parentElement!
    Object.defineProperties(body, { scrollHeight: { value: 1400 }, clientHeight: { value: 500 } })
    body.scrollTop = 900
    fireEvent.scroll(body)
    expect(screen.getByTestId('billing-settings-nav-about').getAttribute('aria-current')).toBe('location')
    body.scrollTop = 850
    fireEvent.scroll(body)
    expect(screen.getByTestId('billing-settings-nav-display').getAttribute('aria-current')).toBe('location')
    // 未收录 id 进候选（用户直接选，不必手抄）。
    const options = Array.from(card.querySelectorAll('datalist option')).map(option => option.getAttribute('value'))
    for (const id of UNPRICED) expect(options).toContain(id)
  })
})
