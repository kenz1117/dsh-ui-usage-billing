// @vitest-environment jsdom
/** 侧栏入口显示偏好的兼容读取、持久化与防锁死纯函数契约（issue #108）。 */

import { beforeEach, describe, expect, it } from 'vitest'
import {
  BILLING_CARD_STORAGE_KEY,
  BILLING_DISPLAY_PLACEMENT_EVENT,
  BILLING_DISPLAY_PLACEMENT_STORAGE_KEY,
  DEFAULT_BILLING_CARD_PREFS,
  DEFAULT_BILLING_DISPLAY_PLACEMENT,
  loadBillingCardPrefs,
  loadBillingDisplayPlacement,
  resolveBillingCardMode,
  resolveBillingDisplayPlacement,
  saveBillingCardPrefs,
  saveBillingDisplayPlacement,
  subscribeBillingDisplayPlacement,
} from '../src/client/usage-billing-settings.ts'

beforeEach(() => { localStorage.clear() })

describe('计费卡显示偏好', () => {
  it('新用户默认中性，切换蓝色后持久化 (#164)', () => {
    expect(loadBillingCardPrefs().tone).toBe('neutral')
    saveBillingCardPrefs({ ...loadBillingCardPrefs(), tone: 'blue' })
    expect(loadBillingCardPrefs().tone).toBe('blue')
  })

  it('老偏好没有 mode 字段时按自动档处理（issue #148：默认档改为 auto）', () => {
    localStorage.setItem(BILLING_CARD_STORAGE_KEY, JSON.stringify({ metric: 'tokens', span: 'month', showDelta: false }))

    expect(loadBillingCardPrefs()).toEqual({ tone: 'blue', mode: 'auto', metric: 'tokens', span: 'month', showDelta: false })
    expect(DEFAULT_BILLING_CARD_PREFS.mode).toBe('auto')
  })

  it('老用户存的 full 保持 full（新语义下即「强制宽卡」，issue #148）', () => {
    localStorage.setItem(BILLING_CARD_STORAGE_KEY, JSON.stringify({ mode: 'full' }))

    expect(loadBillingCardPrefs().mode).toBe('full')
  })

  it('非法 mode 回退自动档，四档合法值均可持久化', () => {
    localStorage.setItem(BILLING_CARD_STORAGE_KEY, JSON.stringify({ mode: 'bogus' }))
    expect(loadBillingCardPrefs().mode).toBe('auto')

    for (const mode of ['auto', 'full', 'compact', 'hidden'] as const) {
      saveBillingCardPrefs({ mode, metric: 'money', span: 'day', showDelta: true })
      expect(loadBillingCardPrefs().mode).toBe(mode)
    }
  })

  it('无 /usage 时 hidden 强制降级 compact，其余模式不变', () => {
    expect(resolveBillingCardMode('hidden', false)).toBe('compact')
    expect(resolveBillingCardMode('hidden', true)).toBe('hidden')
    expect(resolveBillingCardMode('compact', false)).toBe('compact')
    expect(resolveBillingCardMode('full', false)).toBe('full')
    expect(resolveBillingCardMode('auto', false)).toBe('auto')
  })
})

describe('仪表盘展示位置偏好（issue #144）', () => {
  it('缺省与非法值回退底部，三档合法值原样持久化', () => {
    expect(loadBillingDisplayPlacement()).toBe('footer')
    expect(DEFAULT_BILLING_DISPLAY_PLACEMENT).toBe('footer')
    localStorage.setItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY, 'bogus')
    expect(loadBillingDisplayPlacement()).toBe('footer')

    for (const placement of ['left', 'both', 'footer'] as const) {
      saveBillingDisplayPlacement(placement)
      expect(localStorage.getItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY)).toBe(placement)
      expect(loadBillingDisplayPlacement()).toBe(placement)
    }
  })

  it('左侧能力缺失时只回退有效表现，不覆盖已存选择', () => {
    saveBillingDisplayPlacement('left')
    expect(resolveBillingDisplayPlacement(loadBillingDisplayPlacement(), false)).toBe('footer')
    expect(loadBillingDisplayPlacement()).toBe('left')
    expect(resolveBillingDisplayPlacement('both', false)).toBe('footer')
    expect(resolveBillingDisplayPlacement('footer', false)).toBe('footer')
    expect(resolveBillingDisplayPlacement('left', true)).toBe('left')
    expect(resolveBillingDisplayPlacement('both', true)).toBe('both')
  })

  it('同文档事件与跨标签页 storage 都能通知订阅者', () => {
    let calls = 0
    const unsubscribe = subscribeBillingDisplayPlacement(() => { calls += 1 })
    saveBillingDisplayPlacement('both')
    expect(calls).toBe(1)
    window.dispatchEvent(new StorageEvent('storage', { key: BILLING_DISPLAY_PLACEMENT_STORAGE_KEY }))
    expect(calls).toBe(2)
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }))
    expect(calls).toBe(2)
    unsubscribe()
    window.dispatchEvent(new CustomEvent(BILLING_DISPLAY_PLACEMENT_EVENT))
    expect(calls).toBe(2)
  })
})
