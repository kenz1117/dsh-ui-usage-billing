/**
 * 侧栏计费卡「配色档」的令牌覆盖契约（issue #164 的配色档 + 2026-12-27 湖蓝）。
 *
 * 配色档（中性 / 蓝色）只换卡片三件套自己的 `--ds-blue`：`.trigger`（宽卡）、
 * `.railButton`（图标钮）、`.triggerShared`（共享态），三者都带 `data-tone`。
 * 仪表盘与悬停速览的插件主色不动。
 *
 * 真机实测到的两条约束（jsdom 不算层叠，这里钉住选择器的写法）：
 * 1. 图标钮 <button> 自己就是 `.dsh-billing-root`，深色主题块把 `--ds-blue` 直接声明在
 *    它身上（特异性 0,2,1）。档位规则只写 `.railButton[data-tone]`（0,2,0）会输——中性档
 *    在深色主题的图标钮上因此不生效（hover 仍是蓝紫色）。所以中性 / 蓝色两档各有一条
 *    `body[data-ds-dark-theme] .X[data-tone]`（0,3,1）的深色规则。
 * 2. 深色规则不能写成 `body[data-ds-dark-theme] .dsh-billing-root .railButton[…]`：
 *    后代写法套不到「自己就是根」的图标钮上，真机算出来仍是主题块的值。
 *
 * 色值：蓝色档是湖蓝，浅色主题的值必须保住白底 3:1 的图形对比（WCAG 1.4.11），
 * 深色主题的值在卡片底色上同样过 3:1。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const raw = readFileSync(new URL('../src/client/UsageBilling.module.css', import.meta.url), 'utf8')
/** 去注释 + 压平空白：选择器组按单空格匹配，避免命中的是注释里提到的写法。 */
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

const CARD = ['.trigger', '.railButton', '.triggerShared']
const DARK_PREFIX = ':global(body[data-ds-dark-theme]) '

/** 取「选择器组 + 声明块」原文（到第一个 `}` 为止）。 */
function blockOf(selectorGroup: string): string {
  const at = css.indexOf(selectorGroup)
  expect(at, `找不到规则：${selectorGroup}`).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

const group = (prefix: string, tone: 'neutral' | 'blue') =>
  CARD.map((cls) => `${prefix}${cls}[data-tone="${tone}"]`).join(', ') + ' {'

/** WCAG 相对亮度与对比度。 */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const declaredBlue = (block: string): string => {
  const hit = block.match(/--ds-blue: (#[0-9a-f]{6});/)
  expect(hit, `声明块里没有十六进制的 --ds-blue：${block}`).not.toBeNull()
  return hit![1]
}

describe('侧栏计费卡配色档的令牌覆盖', () => {
  it('蓝色档是湖蓝：三件套各一条基础规则 + 一条深色规则', () => {
    expect(declaredBlue(blockOf(group('', 'blue')))).toMatchInlineSnapshot('"#0d97d8"')
    expect(declaredBlue(blockOf(group(DARK_PREFIX, 'blue')))).toMatchInlineSnapshot('"#38bdf8"')
  })

  it('中性档在深色主题也压得过主题块（图标钮自己就是根）', () => {
    expect(blockOf(group('', 'neutral'))).toContain('--ds-blue: var(--ds-t-2);')
    expect(blockOf(group(DARK_PREFIX, 'neutral'))).toContain('--ds-blue: var(--ds-t-2);')
  })

  it('深色规则不用「.dsh-billing-root 后代」写法——套不到自己就是根的图标钮', () => {
    expect(css).not.toMatch(/\.dsh-billing-root\) \.(trigger|railButton|triggerShared)\[data-tone=/)
    // 深色规则里也不带 .dsh-billing-root
    for (const cls of CARD) {
      const block = blockOf(`${DARK_PREFIX}${cls}[data-tone="blue"]`)
      expect(block.slice(0, block.indexOf('{'))).not.toContain('dsh-billing-root')
    }
  })

  it('湖蓝在卡片底色上过图形对比 3:1（浅色白底 / 深色 #1b2435 底）', () => {
    const light = declaredBlue(blockOf(group('', 'blue')))
    const dark = declaredBlue(blockOf(group(DARK_PREFIX, 'blue')))
    expect(contrast(light, '#ffffff')).toBeGreaterThanOrEqual(3)
    expect(contrast(dark, '#1b2435')).toBeGreaterThanOrEqual(3)
    // 这条钉住「为什么不再亮一档」：#0ea5e9 在白底只有 2.8:1。
    expect(contrast('#0ea5e9', '#ffffff')).toBeLessThan(3)
  })

  it('插件主色不变：仪表盘与悬停速览仍是 #285fde / #87b2ff', () => {
    expect(css).toContain(':global(.dsh-billing-root) { --ds-action: #265ade;')
    const lightRoot = blockOf(':global(.dsh-billing-root) {')
    const darkRoot = blockOf(':global(body[data-ds-dark-theme] .dsh-billing-root) {')
    expect(lightRoot).toContain('--ds-blue: #285fde;')
    expect(darkRoot).toContain('--ds-blue: #87b2ff;')
  })
})
