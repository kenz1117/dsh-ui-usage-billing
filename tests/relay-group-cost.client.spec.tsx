// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { PricingModel } from '../src/pricing-shared.ts'
import { RelayGroupCostCard } from '../src/client/RelayGroupCostCard.tsx'
import { EMPTY_STATS, type UsageStats } from '../src/client/domain/types.ts'
import { parseRelayGroupHistory, RELAY_GROUP_STORAGE_KEY, serializeRelayGroupHistory, type RelayGroupPeriod } from '../src/client/domain/relay-group-cost.ts'

const origin = 'https://relay.example'
const days = ['2026-11-01', '2026-11-02', '2026-11-03'] as const
const usage = { calls: 1, input: 1_000_000, cacheMiss: 1_000_000, cacheHit: 0, output: 0, cost: 177, reasoning: 0 }
const stats: UsageStats = { ...EMPTY_STATS, timezone: { name: 'Asia/Shanghai', offset: 'UTC+08:00' },
  byDayModelsSite: Object.fromEntries(days.map(day => [day, { a: { [`site:${origin}`]: usage }, b: { [`site:${origin}`]: usage } }])) }
const config = (key: string, origin: string): PricingModel => ({ key, name: key, origin, channel: 'Relay', route: 'myrelay' })
const savedRule: RelayGroupPeriod = { origin, model: 'a', group: 'Standard', effectiveDay: days[0], multiplier: 1, cnyPerSiteUsd: 1, baseUsdPerMillion: { input: 2, output: 0 } }
const writeRules = (rules: RelayGroupPeriod[]) => localStorage.setItem(RELAY_GROUP_STORAGE_KEY, serializeRelayGroupHistory(rules)!)
const stored = () => parseRelayGroupHistory(localStorage.getItem(RELAY_GROUP_STORAGE_KEY))
const view = (data = stats, configured: PricingModel[] = []) => render(<RelayGroupCostCard stats={data} language="en" configured={configured} />)
const button = (name: string) => screen.getByRole('button', { name })
const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const set = (label: string, value: string) => fireEvent.change(input(label), { target: { value } })
const click = (name: string) => fireEvent.click(button(name))
const pick = (origin: string, model: string) => set('Relay origin / model', JSON.stringify([origin, model]))
function addStandardRule() {
  click('Add period')
  set('Effective date', days[0]); set('Group name', 'Standard')
  set('Group multiplier', '1'); set('CNY paid per site dollar', '1')
  set('Uncached input', '2'); set('Output', '0'); click('Save rule')
}

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('relay group cost card', () => {
  it('requires explicit prices and estimates only the selected pair, even on the same relay', () => {
    view()
    expect(screen.getByText('Site subtotal —')).toBeTruthy()
    expect(screen.getByText('Estimated recharge cost —')).toBeTruthy()
    expect(screen.getByText(/Priced 0 · Missing pricing 3/)).toBeTruthy()
    expect(screen.getByText(/Asia\/Shanghai \(UTC\+08:00\)/)).toBeTruthy()
    click('Add period')
    for (const label of ['Group multiplier', 'CNY paid per site dollar', 'Uncached input', 'Output', 'Cache hit', 'Cache write']) expect(input(label).value).toBe('')
    set('Effective date', days[0]); set('Group name', 'Standard'); click('Save rule')
    expect(screen.getByRole('alert').textContent).toContain('Group multiplier')
    expect(localStorage.getItem(RELAY_GROUP_STORAGE_KEY)).toBeNull()
    click('Cancel'); addStandardRule()
    expect(screen.getByText('Site subtotal $6')).toBeTruthy()
    expect(screen.getByText('Estimated recharge cost ¥6')).toBeTruthy()
    expect(stored()).toEqual([{ ...savedRule, startsMidday: false }])
    pick(origin, 'b')
    expect(screen.getByText('Site subtotal —')).toBeTruthy()
    expect(screen.getByText(/Priced 0 · Missing pricing 3/)).toBeTruthy()
    click('Add period'); expect(input('Group name').value).toBe('')
  })

  it('copies a prior rule, excludes a mid-day switch, edits just that period and restores the timeline on remount', () => {
    const mounted = view(); addStandardRule(); click('Add period')
    expect(input('Effective date').value).toBe('')
    expect(input('Group name').value).toBe('Standard')
    expect(input('Output').value).toBe('0')
    set('Effective date', days[1]); set('Group name', 'Off peak'); set('Group multiplier', '2'); set('CNY paid per site dollar', '0.5')
    fireEvent.click(screen.getByRole('checkbox', { name: /Mid-day switch/ })); click('Save rule')
    expect(screen.getByText('Site subtotal $6')).toBeTruthy() // Day 1 $2, day 2 ambiguous, day 3 $4.
    expect(screen.getByText('Estimated recharge cost ¥4')).toBeTruthy()
    expect(screen.getByText(/Priced 2 · Missing pricing 1/)).toBeTruthy()
    expect(screen.getByText(/Switch day excluded/)).toBeTruthy()
    click(`Edit ${days[1]}`); set('CNY paid per site dollar', '0'); click('Save rule')
    expect(screen.getByText('Estimated recharge cost ¥2')).toBeTruthy()
    mounted.unmount(); view()
    expect(screen.getByRole('list', { name: 'Rule timeline' }).children.length).toBe(2)
    expect(screen.getByText('Site subtotal $6')).toBeTruthy()
    expect(screen.getByText('Estimated recharge cost ¥2')).toBeTruthy()
    expect(stored()?.[0]).toMatchObject(savedRule)
  })

  it('backfills from the preceding rule while preserving explicit draft changes', () => {
    writeRules([savedRule, { ...savedRule, effectiveDay: days[2], group: 'Newest', multiplier: 4 }]); view()
    click('Add period'); expect(input('Group multiplier').value).toBe('4')
    set('Group name', 'Backfill'); set('Effective date', days[1]); expect(input('Group multiplier').value).toBe('1')
    expect(input('Group name').value).toBe('Backfill')
    set('Effective date', '2026-10-31'); expect(input('Uncached input').value).toBe('')
    expect(input('Group name').value).toBe('Backfill')
  })

  it('only estimates cache usage after prices for its used dimensions are provided', () => {
    writeRules([savedRule]); view({ ...stats, byDayModelsSite: { [days[0]]: { a: { [`site:${origin}`]: {
      ...usage, cacheMiss: 500_000, cacheHit: 500_000, cacheWrite: 250_000,
    } } } } })
    expect(screen.getByText('Site subtotal —')).toBeTruthy()
    click(`Edit ${days[0]}`); set('Cache hit', '0'); set('Cache write', '1'); click('Save rule')
    expect(screen.getByText('Site subtotal $0.75')).toBeTruthy()
  })

  it('uses configured, historical and saved exact pairs, excluding direct, unknown and official routes', () => {
    writeRules([{ ...savedRule, origin: 'https://saved.example' }])
    const badKeys = ['direct:relay', 'unknown', 'site:https://api.openai.com', 'site:https://relay.example/v1']
    const mounted = view({ ...stats, byDayModelsSite: { [days[0]]: { a: { [`site:${origin}`]: usage, ...Object.fromEntries(badKeys.map(k => [k, usage])) } } } }, [
      config('b', origin), config('c', ''), config('official', 'https://api.deepseek.com'), { ...config('login', origin), route: 'deepseek-account' },
    ])
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([`${origin} · a · Not configured`, `${origin} · b · Configured`, 'https://saved.example · a · Not configured'])
    pick(origin, 'b'); click('Add period'); set('Group name', 'draft')
    mounted.rerender(<RelayGroupCostCard stats={EMPTY_STATS} language="en" configured={[]} />)
    expect(input('Relay origin / model').value).toBe(JSON.stringify([origin, 'b']))
    expect(input('Group name').value).toBe('draft')
  })

  it('uses the server usage identity for configured aliases and keeps relay origins separate', () => {
    const other = 'https://second.example'
    view({ ...stats, byDayModelsSite: { [days[0]]: { flash: { [`site:${origin}`]: usage, [`site:${other}`]: usage } } } },
      [origin, other].map(site => ({ ...config('deepseek-v4.1-flash', site), statsKey: 'flash' })))
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([`${origin} · flash · Configured`, `${other} · flash · Configured`])
    addStandardRule(); expect(stored()?.[0]?.model).toBe('flash')
    expect(screen.getByText('Site subtotal $2')).toBeTruthy()
    pick(other, 'flash'); expect(screen.getByText('Site subtotal —')).toBeTruthy()
  })

  it('preserves exact configured identity and distinguishes complete, partial and stale inventories', () => {
    const model = 'deepseek-v4.1-flash'
    const configRows = [config(model, origin)]
    const data = { ...stats, byDayModelsSite: { [days[0]]: { [model]: { [`site:${origin}`]: usage }, historical: { [`site:${origin}`]: usage } } } }
    const mounted = render(<RelayGroupCostCard stats={data} language="en" configured={configRows} discovery={{ pending: false, partial: true }} />)
    expect(screen.getAllByRole('option').map(el => el.textContent)).toEqual([`${origin} · ${model} · Configured`, `${origin} · historical · Unconfirmed`])
    addStandardRule(); expect(stored()?.[0]?.model).toBe(model)
    mounted.rerender(<RelayGroupCostCard stats={data} language="en" configured={configRows} discovery={{ pending: false, partial: true, stale: true }} />)
    expect(screen.getByText(/Could not refresh configured models/)).toBeTruthy()
    expect(screen.getAllByRole('option').every(el => el.textContent?.endsWith('Unconfirmed'))).toBe(true)
    expect(screen.getByText('Site subtotal $2')).toBeTruthy()
  })

  it('marks only pairs at an omitted relay as unconfirmed', () => {
    const removed = 'https://removed.example'
    const data = { ...stats, byDayModelsSite: { [days[0]]: { a: { [`site:${origin}`]: usage, [`site:${removed}`]: usage } } } }
    render(<RelayGroupCostCard stats={data} language="en" configured={[]} discovery={{ pending: false, partial: false, unlistedSources: [`site:${origin}`] }} />)
    expect(screen.getAllByRole('option').map(el => el.textContent)).toEqual([`${origin} · a · Unconfirmed`, `${removed} · a · Not configured`])
  })

  it('ignores malformed site cells and keeps private URL components out of options and storage', () => {
    const statsWithBadCells = { ...stats, byDayModelsSite: { [days[0]]: { a: { [`site:${origin}`]: usage, bad: null, 'site:https://other.test/v1?private=secret': usage } } } } as unknown as UsageStats
    view(statsWithBadCells)
    expect(screen.getByText(/Partial coverage/)).toBeTruthy()
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.queryByText(/secret/)).toBeNull()
    addStandardRule(); expect(localStorage.getItem(RELAY_GROUP_STORAGE_KEY)).not.toContain('secret')
  })

  it('confirms the exact period before removal and detects stale deletions', () => {
    writeRules([savedRule, { ...savedRule, model: 'b' }]); view()
    click(`Edit ${days[0]}`); click('Remove period')
    expect(screen.getByText(`Remove this period? ${origin} · a · ${days[0]} · Standard`)).toBeTruthy()
    click('Keep period'); expect(stored()?.length).toBe(2)
    click('Remove period'); click('Confirm removal'); expect(stored()?.map(p => p.model)).toEqual(['b'])
    expect(screen.getByText('Site subtotal —')).toBeTruthy()
    pick(origin, 'b'); click(`Edit ${days[0]}`); click('Remove period')
    writeRules([{ ...savedRule, model: 'b', group: 'External' }]); click('Confirm removal')
    expect(screen.getByRole('alert').textContent).toContain('Stored rules changed')
    click('Discard draft and reload'); click(`Edit ${days[0]}`); click('Remove period'); click('Confirm removal')
    expect(stored()).toEqual([]); expect(screen.getByText('Period removed.')).toBeTruthy()
  })

  it('blocks date collisions and external changes instead of overwriting another rule', () => {
    writeRules([savedRule]); view(); click('Add period'); set('Effective date', days[0]); click('Save rule')
    expect(screen.getByRole('alert').textContent).toContain('already starts on this date')
    expect(stored()).toEqual([savedRule])
    set('Effective date', days[1]); writeRules([{ ...savedRule, group: 'External edit' }]); click('Save rule')
    expect(screen.getByRole('alert').textContent).toContain('Stored rules changed')
    expect(stored()?.[0]?.group).toBe('External edit')
    expect(input('Effective date').value).toBe(days[1])
    click('Discard draft and reload'); expect(screen.getByText(/External edit/)).toBeTruthy()
  })

  it('preserves corrupt storage and permits a retry after the underlying data is repaired', () => {
    localStorage.setItem(RELAY_GROUP_STORAGE_KEY, '{broken'); view()
    expect(screen.getByRole('alert').textContent).toContain('disabled to preserve the data')
    expect(screen.queryByRole('button', { name: 'Add period' })).toBeNull()
    expect(localStorage.getItem(RELAY_GROUP_STORAGE_KEY)).toBe('{broken')
    writeRules([savedRule]); click('Retry'); expect(screen.getByText('Site subtotal $6')).toBeTruthy()
  })

  it('retains the draft when storage refuses a write', () => {
    view(); vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('QuotaExceededError') })
    addStandardRule()
    expect(screen.getByRole('alert').textContent).toContain('Could not save locally')
    expect(input('CNY paid per site dollar').value).toBe('1'); expect(stored()).toEqual([])
    click('Save rule'); expect(screen.getByText('Site subtotal $6')).toBeTruthy()
  })
})
