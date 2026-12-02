// @vitest-environment jsdom
/**
 * Issue #146 / #145 —— 弹窗层叠与窄视口费率表的 CSS 契约。
 *
 * jsdom 不做真实布局，不能把「计算宽度」或「表头行高」当成单测结果；
 * 这里锁定让真机修复成立的样式契约，构建后再由浏览器验收实际层叠与滚动。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const cssSource = readFileSync(resolve(process.cwd(), 'src/client/UsageBilling.module.css'), 'utf8')
// 修复说明会引用旧规则；断言只看实际 CSS，不看注释。
const code = cssSource.replace(/\/\*[\s\S]*?\*\//g, '')

/** 取选择器的规则块（允许缩进；这些规则块内没有嵌套花括号）。 */
function blockOf(selector: string): string {
  // 按完整选择器匹配，避免把更长的后代选择器或高特异性变体误认为目标。
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const at = code.search(new RegExp(`^\\s*${escaped}`, 'm'))
  expect(at, `CSS 里找不到 ${selector}`).toBeGreaterThanOrEqual(0)
  return code.slice(at, code.indexOf('}', at))
}

describe('issue #146：仪表盘弹窗不被宿主 Modal 默认样式覆盖', () => {
  it('双类规则同时保护原有尺寸、描边、圆角、阴影与入场动画', () => {
    const modal = blockOf('.dashboardModal.dashboardModal {')
    expect(modal).toContain('width: min(760px, calc(100vw - 48px))')
    expect(modal).toContain('height: min(760px, 88vh)')
    expect(modal).toContain('border: 1px solid var(--ds-border-strong)')
    expect(modal).toContain('border-radius: var(--ds-r-3)')
    expect(modal).toContain('box-shadow: var(--ds-shadow-2)')
    expect(modal).toContain('animation: dashboardIn 160ms ease-out')
    expect(modal).not.toContain('!important')
  })

  it('系统减少动效用三类选择器压过双类基础动画（PR #147 复核）', () => {
    const mediaAt = code.indexOf('@media (prefers-reduced-motion: reduce)')
    const reducedAt = code.indexOf('.dashboardModal.dashboardModal.dashboardModal {', mediaAt)
    const baseAt = code.indexOf('.dashboardModal.dashboardModal {')
    expect(mediaAt).toBeGreaterThanOrEqual(0)
    expect(reducedAt).toBeGreaterThan(mediaAt)
    expect(reducedAt).toBeLessThan(baseAt)
    expect(blockOf('.dashboardModal.dashboardModal.dashboardModal {')).toContain('animation: none')
  })
})

describe('issue #145：窄视口下费率表保持可读并可横向滚动', () => {
  it('表头不换行，费率表模型列有最小宽度', () => {
    expect(blockOf('.ubTable thead th {')).toContain('white-space: nowrap')
    expect(blockOf('.ubTablewrapPricing .ubTable td:first-child {')).toContain('min-width: 150px')
  })

  it('卡片标题与搜索框在窄视口换行而不是相互裁切', () => {
    const head = blockOf('.ubCardHead {')
    expect(head).toContain('flex-wrap: wrap')
    expect(head).toContain('row-gap: 6px')
    expect(blockOf('.ubCardHead .ubCardTitle {')).toContain('white-space: nowrap')
    expect(blockOf('.ubSearch {')).toContain('min-width: 0')
  })
})
