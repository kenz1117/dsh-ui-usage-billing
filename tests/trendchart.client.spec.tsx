// @vitest-environment jsdom
/**
 * TrendChart rendering smoke test: the stacked bars + calls line must render
 * without throwing (a throw unmounts the whole plugin surface in the host).
 */

import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { dateTicks } from '../src/client/chart-layout.ts'
import { TrendChart, type TrendPoint } from '../src/client/TrendChart.tsx'

/** Seven-day window with two models and per-model cost detail. */
const DATA: TrendPoint[] = ['2026-08-10', '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14', '2026-08-15', '2026-08-16'].map(
  (date, i) => ({
    date,
    cost: i * 2,
    calls: i * 5,
    byModel: { flash: i, pro: i > 0 ? i * 2 : 0 },
  }),
)

const MODELS = [
  { key: 'flash', name: 'DeepSeek V4 Flash', color: 'rgb(59, 130, 246)' },
  { key: 'pro', name: 'DeepSeek V4 Pro', color: 'rgb(65, 118, 230)' },
]

const planLabels = { equivRow: '套餐折算 {plan}', legend: '套餐折算（官网价）' }

describe('TrendChart', () => {
  it('keeps both end dates and readable spacing when the month is narrow', () => {
    const indices = dateTicks(30, 170)
    expect(indices).toEqual([0, 10, 19, 29])
    expect(dateTicks(7, 570)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(dateTicks(1, 180)).toEqual([0])
    expect(dateTicks(0, 180)).toEqual([])
  })

  it('reflows the chart at the panel width without dropping any data columns', () => {
    let resize!: () => void
    let width = 280
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe(el: HTMLElement) {
        Object.defineProperty(el, 'clientWidth', { get: () => width })
        resize()
      }
      disconnect = disconnect
    })
    try {
      const { container, unmount } = render(<TrendChart data={DATA} today="2026-08-17" models={MODELS} planLabels={planLabels} />)
      const svg = container.querySelector('svg')!
      const dates = () => Array.from(svg.querySelectorAll('text')).filter(el => el.textContent?.includes('/'))
      expect(svg.getAttribute('viewBox')).toBe('0 0 280 220')
      expect(dates().length).toBeLessThan(7)
      expect(svg.querySelectorAll('circle')).toHaveLength(7)
      width = 720
      act(() => { resize() })
      expect(svg.getAttribute('viewBox')).toBe('0 0 680 220')
      expect(dates()).toHaveLength(7)
      unmount()
      expect(disconnect).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders stacked bars and the calls line without throwing', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={planLabels} />)
    expect(container.querySelector('svg')).not.toBeNull()
    // 两个模型 × 7 天中费用 > 0 的柱段。
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
  })

  it('stacks all models of a day into a single bar column', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={planLabels} />)
    const xs = new Set([...container.querySelectorAll('rect')].map(rect => rect.getAttribute('x')))
    // 有量的 6 天各一根柱：x 位置数等于天数，而非「天数 × 模型数」。
    expect(xs.size).toBe(6)
  })

  it('renders the single-color fallback when no model detail exists', () => {
    const { container } = render(<TrendChart data={DATA} models={[]} planLabels={planLabels} />)
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
  })

  it('renders an empty state for no data', () => {
    const { container } = render(<TrendChart data={[]} models={MODELS} planLabels={planLabels} />)
    expect(container.textContent).toContain('暂无趋势数据')
  })

  it('survives hover over the chart (crosshair path must not throw)', () => {
    // 回归：hover 十字线读取 plotH，漏解构曾导致 ReferenceError 并卸载整个
    // 插件 surface（宿主里表现为「弹窗闪退 + 触发组件消失」）。
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={planLabels} />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    fireEvent.mouseMove(svg!, { clientX: 300, clientY: 60 })
    fireEvent.mouseMove(svg!, { clientX: 340, clientY: 80 })
  })

  it('renders the trend copy through the injected translator (issue: hardcoded Chinese)', () => {
    const en = (key: 'trendEmpty' | 'trendTotal' | 'calls'): string =>
      ({ trendEmpty: 'No trend data yet', trendTotal: 'Total', calls: 'Calls' })[key]
    const { container } = render(<TrendChart data={DATA} models={MODELS} t={en} planLabels={planLabels} />)
    const text = container.textContent ?? ''
    expect(text).toContain('Calls')
    expect(text).not.toContain('调用')
    expect(text).not.toContain('总计')
  })

  it('falls back to the Chinese dictionary when no translator is given', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={planLabels} />)
    expect(container.textContent ?? '').toContain('调用')
  })

  it('localizes the empty state instead of hardcoding it', () => {
    const en = (key: 'trendEmpty' | 'trendTotal' | 'calls'): string =>
      ({ trendEmpty: 'No trend data yet', trendTotal: 'Total', calls: 'Calls' })[key]
    const { container } = render(<TrendChart data={[]} models={[]} t={en} planLabels={planLabels} />)
    expect(container.textContent).toContain('No trend data yet')
  })

})

it('allows keyboard exploration of each day with model contributions', () => {
  const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={planLabels} />)
  const chart = container.querySelector('svg')!
  fireEvent.focus(chart)
  expect(container.querySelector('[role=status]')?.textContent).toContain(DATA[6]!.date)
  fireEvent.keyDown(chart, { key: 'ArrowLeft' })
  expect(container.querySelector('[role=status]')?.textContent).toContain(DATA[5]!.date)
  expect(container.querySelector('[role=status]')?.textContent).toContain(MODELS[0]!.name)
  fireEvent.keyDown(chart, { key: 'Home' })
  expect(container.querySelector('[role=status]')?.textContent).toContain(DATA[0]!.date)
  fireEvent.blur(chart)
  expect(container.querySelector('[role=status]')).toBeNull()
})
