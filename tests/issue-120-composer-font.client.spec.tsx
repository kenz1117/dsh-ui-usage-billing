// @vitest-environment jsdom
/**
 * Issue #120 复访 —— 宿主状态行旁的胶囊不得套本插件的等宽字体栈。
 *
 * 报告者实测（2026-11-30 回帖，附截图）：「我这里看起来汉字和数字字体看起来似乎
 * 也是有点突兀」。截图里宿主原生状态项（188 tok/s、缓存命中 95%、上下文占用 28%）
 * 与本插件的即时代费条（平价 chip、11h56m 后转峰时、本轮 ¥0.59、会话 ¥0.59）
 * 并排在同一条状态行上。
 *
 * 根因：即时代费条 .feeBar 声明 font-family: var(--font-num)——本插件的等宽栈
 * （JetBrains Mono / SF Mono / Menlo / Consolas）。宿主原生状态项用宿主 UI 字体，
 * 于是同一条行上出现两套字形：数字一窄一宽、一粗一细；CJK 因等宽栈无覆盖而逐字
 * 回落到系统字体，与宿主的中文字形也不同源。两者都不再是「融入」，而是「贴上去」。
 *
 * 契约（CSS 文本层，jsdom 不做字体渲染、无法单测覆盖）：
 * ① .feeBar 继承宿主字体（font-family: inherit）——它与宿主 StatsLine 坐在同一个
 *    座位（conversation.composer.dock），继承即同源，不可能再分叉；
 * ② .feeInline（输入框内部 chip）同样不套等宽栈；
 * ③ 只改宿主座位里的表面——插件自己的仪表盘/侧栏卡仍用等宽数字（设计语言，
 *    #100 修的 Windows 宋体问题不能回退）。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const cssSource = readFileSync(resolve(process.cwd(), 'src/client/UsageBilling.module.css'), 'utf8')
// 剥掉注释再扫：修复说明里会引用旧写法，注释不应参与断言。
const code = cssSource.replace(/\/\*[\s\S]*?\*\//g, '')

/** 取某条选择器的规则块文本（块内无嵌套花括号）。 */
function blockOf(selector: string): string {
  const at = code.indexOf(selector)
  expect(at, `CSS 里找不到 ${selector}`).toBeGreaterThanOrEqual(0)
  return code.slice(at, code.indexOf('}', at))
}

/** 规则块里声明的所有 font-family 值。 */
function fontFamiliesOf(selector: string): string[] {
  return [...blockOf(selector).matchAll(/font-family\s*:\s*([^;}]*)/g)].map(m => m[1].trim())
}

describe('issue #120 复访：宿主座位内的胶囊与宿主原生状态行同字体', () => {
  it('即时代费条继承宿主字体，不套等宽栈', () => {
    expect(fontFamiliesOf('.feeBar {')).toEqual(['inherit'])
  })

  it('输入框内部 chip 不套等宽栈（继承或宿主令牌皆可）', () => {
    for (const value of fontFamiliesOf('.feeInline {')) {
      expect(value === 'inherit' || value === 'unset' || value === 'initial' || /^var\(--dsw-[A-Za-z0-9-]+\)$/.test(value)).toBe(true)
    }
  })

  it('插件自有表面仍用等宽数字（Windows 宋体问题不得回退）', () => {
    expect(code).toContain('font-family: var(--font-num)')
    expect(code).toContain('font-family: var(--mono)')
  })
})
