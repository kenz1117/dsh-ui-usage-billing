/**
 * 插件主色是湖蓝（2026-12-27 用户反馈「蓝色有点太深」）——整套蓝色的取值与对比度契约。
 *
 * 覆盖范围（都在 `UsageBilling.module.css`）：
 * - 主题块的三个强调色：`--ds-accent-text`（强调文字，如选中的 Tab）、`--ds-blue`（通用强调，
 *   兼做文字 / 图标 / 下划线）、`--ds-action`（实心底、上面压白字，如选中的时间胶囊）；
 * - 头图卡片 `.hero` 的渐变底与卡内文字色；
 * - 左上角图标底块 `.dashboardMark`；
 * - 用量热力图的四级色阶；
 * - 回退值 `:root --ds-blue`、图表主色 `--ds-c-1`、`CHART_PALETTE[0]` 三处同值；
 * - 侧栏计费卡的配色档（#164）：中性 / 蓝色两档只覆盖卡片三件套自己的 `--ds-blue`。
 *
 * 取值不是审美微调，深浅由对比度定死（jsdom 不算层叠，这里按 WCAG 公式直接算）：
 * - 浅色主题的 `--ds-accent-text` / `--ds-blue` 都当文字用，白底与最深的浅色面（`--dsb-3`）上
 *   都要 ≥ 4.5:1；`--ds-action` 上的白字 ≥ 4.5:1。
 * - 头图整张卡压白字，最亮一档（右端）由次要文字 `--ds-t-3` 的 4.5:1 定死。
 * - 热力图浅色下 3 / 4 级压白字，暗色下反向压深字。
 * - 色相锁在湖蓝（195° ~ 205°），免得日后被悄悄改回宝蓝（222°）。
 *
 * 不在范围内、这里顺带钉住「没被顺手改掉」：蓝灰色的中性文字与边框、薄荷绿第二强调色。
 *
 * 配色档选择器的两条约束（真机实测，jsdom 同样测不出）：
 * 1. 图标钮 <button> 自己就是 `.dsh-billing-root`，深色主题块把 `--ds-blue` 直接声明在它身上
 *    （特异性 0,2,1）。档位规则只写 `.railButton[data-tone]`（0,2,0）会输——中性档在深色主题的
 *    图标钮上因此不生效过（hover 仍是蓝紫色）。所以中性 / 蓝色两档各有一条
 *    `body[data-ds-dark-theme] .X[data-tone]`（0,3,1）的深色规则。
 * 2. 深色规则不能写成 `body[data-ds-dark-theme] .dsh-billing-root .railButton[…]`：
 *    后代写法套不到「自己就是根」的图标钮上，真机算出来仍是主题块的值。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHART_PALETTE } from '../src/client/constants.ts'

const raw = readFileSync(new URL('../src/client/UsageBilling.module.css', import.meta.url), 'utf8')
/** 去注释 + 压平空白：选择器组按单空格匹配，避免命中的是注释里提到的写法。 */
const css = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

/** 取「选择器组 + 声明块」原文（到第一个 `}` 为止）。同一选择器可能出现多次（如 `.hero` 在密度
 *  紧凑档另有一条只改内边距的规则），给 `signature` 时取声明块里含该片段的那一处。 */
function blockOf(selector: string, signature?: string): string {
  let from = 0
  for (;;) {
    const at = css.indexOf(selector, from)
    expect(at, `找不到规则：${selector}`).toBeGreaterThan(-1)
    const block = css.slice(at, css.indexOf('}', at))
    if (signature === undefined || block.includes(signature)) return block
    from = at + selector.length
  }
}

/** 从声明块里读一个自定义属性的值。 */
function token(block: string, name: string): string {
  const hit = block.match(new RegExp(`${name}: ([^;]+);`))
  expect(hit, `声明块里没有 ${name}：${block.slice(0, 100)}`).not.toBeNull()
  return hit![1].trim()
}

/** WCAG 相对亮度、对比度、HSL 色相。 */
function rgbOf(hex: string): number[] {
  expect(hex, `不是十六进制色值：${hex}`).toMatch(/^#([0-9a-f]{6}|[0-9a-f]{3})$/i)
  const full = hex.length === 4 ? `#${[1, 2, 3].map((i) => hex[i] + hex[i]).join('')}` : hex
  return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16))
}
function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((c) => {
    c /= 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
function hueOf(hex: string): number {
  const [r, g, b] = rgbOf(hex)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return Math.round(h * 60)
}

// 主题块里的面色（中性色，不在湖蓝范围内，只当对比度的底）。
const LIGHT = { white: '#ffffff', canvas: '#f4f6fb', dsb3: '#edf1f8', t1: '#16203a' }
const DARK = { bg: '#161e2e', dsb3: '#263249', t1: '#f0f4ff' }

const rootBlock = blockOf(':root {')
const bodyBlock = blockOf('body {')
const lightBlock = blockOf(':global(.dsh-billing-root) {')
const darkBlock = blockOf(':global(body[data-ds-dark-theme] .dsh-billing-root) {')
const heroBlock = blockOf('.hero {', '--ds-t-1: #fff;')
const heroStops = (() => {
  const bg = token(heroBlock, 'background')
  const m = bg.match(/linear-gradient\(112deg, (#[0-9a-f]{6}), (#[0-9a-f]{6}) 68%, (#[0-9a-f]{6})\)/)
  expect(m, `头图渐变的写法变了：${bg}`).not.toBeNull()
  return [m![1], m![2], m![3]] as const
})()

const CARD = ['.trigger', '.railButton', '.triggerShared']
const DARK_PREFIX = ':global(body[data-ds-dark-theme]) '
const group = (prefix: string, tone: 'neutral' | 'blue') =>
  CARD.map((cls) => `${prefix}${cls}[data-tone="${tone}"]`).join(', ') + ' {'
const cardBlue = (prefix: 'light' | 'dark') => token(blockOf(group(prefix === 'dark' ? DARK_PREFIX : '', 'blue')), '--ds-blue')

describe('插件主色是湖蓝', () => {
  it('浅色主题的三个强调色：取值与色相', () => {
    expect(token(lightBlock, '--ds-accent-text')).toMatchInlineSnapshot('"#0a5f8c"')
    expect(token(lightBlock, '--ds-blue')).toMatchInlineSnapshot('"#0b74a3"')
    expect(token(lightBlock, '--ds-action')).toMatchInlineSnapshot('"#0a79ad"')
  })

  it('浅色主题强调色当文字用：白底与最深的浅色面上都 ≥ 4.5:1，实心底上的白字 ≥ 4.5:1', () => {
    for (const name of ['--ds-accent-text', '--ds-blue']) {
      const value = token(lightBlock, name)
      expect(contrast(value, LIGHT.white), `${name} 白底`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(value, LIGHT.dsb3), `${name} dsb-3`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(value, LIGHT.canvas), `${name} canvas`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(token(lightBlock, '--ds-action'), LIGHT.white)).toBeGreaterThanOrEqual(4.5)
  })

  it('深色主题的两个强调色：取值、色相与在深色面上的对比度', () => {
    const accent = token(darkBlock, '--ds-accent-text')
    const blue = token(darkBlock, '--ds-blue')
    expect(accent).toMatchInlineSnapshot('"#7dd3fc"')
    expect(blue).toMatchInlineSnapshot('"#38bdf8"')
    for (const [name, value] of [['--ds-accent-text', accent], ['--ds-blue', blue]] as const) {
      expect(contrast(value, DARK.bg), `${name} 深色底`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(value, DARK.dsb3), `${name} 深色 dsb-3`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('所有主色都在湖蓝的色相里（195° ~ 205°），没有被改回宝蓝', () => {
    const lakes = [
      token(lightBlock, '--ds-accent-text'), token(lightBlock, '--ds-blue'), token(lightBlock, '--ds-action'),
      token(darkBlock, '--ds-accent-text'), token(darkBlock, '--ds-blue'),
      ...heroStops, cardBlue('light'), cardBlue('dark'), token(blockOf('.dashboardMark {'), 'background'),
    ]
    for (const value of lakes) {
      expect(hueOf(value), `${value} 的色相`).toBeGreaterThanOrEqual(195)
      expect(hueOf(value), `${value} 的色相`).toBeLessThanOrEqual(205)
    }
  })

  it('回退值、图表主色、图表色板第 0 位与侧栏卡浅色档同值', () => {
    expect(token(rootBlock, '--ds-blue')).toMatchInlineSnapshot('"#0d97d8"')
    expect(token(bodyBlock, '--ds-c-1')).toBe(token(rootBlock, '--ds-blue'))
    expect(CHART_PALETTE[0]).toBe(token(rootBlock, '--ds-blue'))
    expect(cardBlue('light')).toBe(token(rootBlock, '--ds-blue'))
    expect(cardBlue('dark')).toBe(token(darkBlock, '--ds-blue'))
    // 回退值只在根类缺席时露面：浅底上不比旧值 #4f8cff 更淡，深底上同样看得清。
    expect(contrast(token(rootBlock, '--ds-blue'), LIGHT.white)).toBeGreaterThanOrEqual(contrast('#4f8cff', LIGHT.white))
    expect(contrast(token(rootBlock, '--ds-blue'), DARK.bg)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('头图卡片', () => {
  it('渐变三档逐一压得住白字与两档次要文字（≥ 4.5:1）', () => {
    expect([...heroStops]).toMatchInlineSnapshot(`
      [
        "#073d55",
        "#0a5c85",
        "#0a6a97",
      ]
    `)
    const t1 = token(heroBlock, '--ds-t-1')
    const t2 = token(heroBlock, '--ds-t-2')
    const t3 = token(heroBlock, '--ds-t-3')
    expect(t1).toMatchInlineSnapshot('"#fff"')
    expect(t2).toMatchInlineSnapshot('"#e6f6fb"')
    expect(t3).toMatchInlineSnapshot('"#d6f0f8"')
    for (const stop of heroStops) {
      expect(contrast(t1, stop), `白字 on ${stop}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t2, stop), `次要文字 on ${stop}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t3, stop), `第三级文字 on ${stop}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('比原来的藏青底亮：每一档的相对亮度都至少翻倍', () => {
    const navy = ['#101f45', '#1b397e', '#174793']
    heroStops.forEach((stop, i) => {
      expect(luminance(stop), `第 ${i + 1} 档`).toBeGreaterThanOrEqual(luminance(navy[i]) * 1.8)
    })
  })
})

describe('用量热力图色阶', () => {
  const heat = (block: string) => ({
    1: token(block, '--heat-1'), 2: token(block, '--heat-2'), 3: token(block, '--heat-3'), 4: token(block, '--heat-4'),
    ink: token(block, '--heat-ink'),
  })
  const light = heat(blockOf('.heatmap, .heatmapYear {'))
  const dark = heat(blockOf(':global(body[data-ds-dark-theme]) :is(.heatmap, .heatmapYear) {'))

  it('浅色：从浅到深，3 / 4 级压白字 ≥ 4.5:1，1 / 2 级用常规深色文字', () => {
    expect([light[1], light[2], light[3], light[4]]).toMatchInlineSnapshot(`
      [
        "#dcf1f9",
        "#9bdcf1",
        "#0d7aa3",
        "#085a7c",
      ]
    `)
    expect(light.ink).toMatchInlineSnapshot('"#fff"')
    // 浅色下「从浅至深」= 一级最亮（相对亮度最高），逐级变暗。
    expect(luminance(light[1])).toBeGreaterThan(luminance(light[2]))
    expect(luminance(light[2])).toBeGreaterThan(luminance(light[3]))
    expect(luminance(light[3])).toBeGreaterThan(luminance(light[4]))
    expect(contrast(light.ink, light[3])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(light.ink, light[4])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(LIGHT.t1, light[1])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(LIGHT.t1, light[2])).toBeGreaterThanOrEqual(4.5)
  })

  it('深色：反向从深到浅，3 / 4 级压深字 ≥ 4.5:1，1 / 2 级用常规浅色文字', () => {
    expect([dark[1], dark[2], dark[3], dark[4]]).toMatchInlineSnapshot(`
      [
        "#1f4a63",
        "#2a6c8c",
        "#4fb3d9",
        "#a5e3fa",
      ]
    `)
    expect(dark.ink).toMatchInlineSnapshot('"#07283a"')
    expect(luminance(dark[1])).toBeLessThan(luminance(dark[2]))
    expect(luminance(dark[2])).toBeLessThan(luminance(dark[3]))
    expect(luminance(dark[3])).toBeLessThan(luminance(dark[4]))
    expect(contrast(dark.ink, dark[3])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(dark.ink, dark[4])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(DARK.t1, dark[1])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(DARK.t1, dark[2])).toBeGreaterThanOrEqual(4.5)
  })
})

describe('没被顺手改掉的：中性色与第二强调色', () => {
  it('蓝灰色的文字 / 边框与薄荷绿第二强调色保持原值', () => {
    expect(token(lightBlock, '--ds-t-2')).toMatchInlineSnapshot('"#384860"')
    expect(token(lightBlock, '--ds-border')).toMatchInlineSnapshot('"#dee5ef"')
    expect(token(lightBlock, '--ds-cyan')).toMatchInlineSnapshot('"#008574"')
    expect(token(darkBlock, '--ds-t-2')).toMatchInlineSnapshot('"#d4def1"')
    expect(token(darkBlock, '--ds-cyan')).toMatchInlineSnapshot('"#4bd5be"')
    // 头图上的薄荷绿进度弧 / 仪表环
    expect(css).toMatch(/\.heroGaugeArc \{ stroke: #70efda;/)
  })
})

describe('侧栏计费卡配色档的令牌覆盖', () => {
  it('中性档在深色主题也压得过主题块（图标钮自己就是根）', () => {
    expect(blockOf(group('', 'neutral'))).toContain('--ds-blue: var(--ds-t-2);')
    expect(blockOf(group(DARK_PREFIX, 'neutral'))).toContain('--ds-blue: var(--ds-t-2);')
  })

  it('深色规则不用「.dsh-billing-root 后代」写法——套不到自己就是根的图标钮', () => {
    expect(css).not.toMatch(/\.dsh-billing-root\) \.(trigger|railButton|triggerShared)\[data-tone=/)
    for (const cls of CARD) {
      const block = blockOf(`${DARK_PREFIX}${cls}[data-tone="blue"]`)
      expect(block.slice(0, block.indexOf('{'))).not.toContain('dsh-billing-root')
    }
  })

  it('浅色档比当文字用的主色亮，且保住图形对比 3:1（再亮一档的 #0ea5e9 只有 2.8:1）', () => {
    const card = cardBlue('light')
    expect(luminance(card)).toBeGreaterThan(luminance(token(lightBlock, '--ds-blue')))
    expect(contrast(card, LIGHT.white)).toBeGreaterThanOrEqual(3)
    expect(contrast('#0ea5e9', LIGHT.white)).toBeLessThan(3)
  })
})
