// @vitest-environment jsdom
/**
 * TrendChart rendering smoke test: the stacked bars + calls line must render
 * without throwing (a throw unmounts the whole plugin surface in the host).
 */

import { describe, expect, it } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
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

const PLAN_LABELS = { equivRow: '套餐折算 {plan}', legend: '套餐折算' }
const PLAN_LABELS_EN = { equivRow: 'Plan est. {plan}', legend: 'Plan equiv.' }

describe('TrendChart', () => {
  it('renders stacked bars and the calls line without throwing', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={PLAN_LABELS} />)
    expect(container.querySelector('svg')).not.toBeNull()
    // 两个模型 × 7 天中费用 > 0 的柱段。
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
  })

  it('stacks all models of a day into a single bar column', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={PLAN_LABELS} />)
    const xs = new Set([...container.querySelectorAll('rect')].map(rect => rect.getAttribute('x')))
    // 有量的 6 天各一根柱：x 位置数等于天数，而非「天数 × 模型数」。
    expect(xs.size).toBe(6)
  })

  it('renders the single-color fallback when no model detail exists', () => {
    const { container } = render(<TrendChart data={DATA} models={[]} planLabels={PLAN_LABELS} />)
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(0)
  })

  it('renders an empty state for no data', () => {
    const { container } = render(<TrendChart data={[]} models={MODELS} planLabels={PLAN_LABELS} />)
    expect(container.textContent).toContain('暂无趋势数据')
  })

  it('survives hover over the chart (crosshair path must not throw)', () => {
    // 回归：hover 十字线读取 plotH，漏解构曾导致 ReferenceError 并卸载整个
    // 插件 surface（宿主里表现为「弹窗闪退 + 触发组件消失」）。
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={PLAN_LABELS} />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    fireEvent.mouseMove(svg!, { clientX: 300, clientY: 60 })
    fireEvent.mouseMove(svg!, { clientX: 340, clientY: 80 })
  })

  it('renders the trend copy through the injected translator (issue: hardcoded Chinese)', () => {
    const en = (key: 'trendEmpty' | 'trendTotal' | 'calls'): string =>
      ({ trendEmpty: 'No trend data yet', trendTotal: 'Total', calls: 'Calls' })[key]
    const { container } = render(<TrendChart data={DATA} models={MODELS} t={en} planLabels={PLAN_LABELS_EN} />)
    const text = container.textContent ?? ''
    expect(text).toContain('Calls')
    expect(text).not.toContain('调用')
    expect(text).not.toContain('总计')
  })

  it('falls back to the Chinese dictionary when no translator is given', () => {
    const { container } = render(<TrendChart data={DATA} models={MODELS} planLabels={PLAN_LABELS} />)
    expect(container.textContent ?? '').toContain('调用')
  })

  it('localizes the empty state instead of hardcoding it', () => {
    const en = (key: 'trendEmpty' | 'trendTotal' | 'calls'): string =>
      ({ trendEmpty: 'No trend data yet', trendTotal: 'Total', calls: 'Calls' })[key]
    const { container } = render(<TrendChart data={[]} models={[]} t={en} planLabels={PLAN_LABELS_EN} />)
    expect(container.textContent).toContain('No trend data yet')
  })

})
