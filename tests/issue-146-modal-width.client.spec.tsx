/**
 * Issue #146 —— 仪表盘弹窗的尺寸必须压得住宿主 `Modal` 的对话框默认样式。
 *
 * 报告者实测（宿主 0.2.3-alpha.2 + 插件 1.8.12）：点开仪表盘后弹窗只有约 380px 宽、88vh
 * 高的一条窄竖条，KPI 被压成两列、费率表表头竖排折行、右侧列落到滚动区外。
 *
 * 根因：宿主 `Modal` 的对话框默认样式是**单类**规则（`src/Modal.module.css` 的
 * `.LNHDiW_dialog{width:min(380px,100%); border:0; …}`），本插件的 `.dashboardModal` 也是
 * 单类；同特异性时后进 `<head>` 的赢，而宿主 web 启动先起插件条目（插件的 `<style>` 在模块
 * 工厂里就进了 head）、之后才 `uiRenderer.mount()` → `DocumentStyles.mount()` 把宿主自己的
 * 模块样式追加到 head 末尾 —— 于是宿主那套（宽 380px / 无描边 / radius-panel /
 * elevation-prominent / modalEnter）整块压过本插件声明的尺寸、描边与入场动画。
 *
 * 契约（CSS 文本层：胜负取决于 <head> 顺序，jsdom 不渲染样式表，无法用组件测试覆盖）：
 * ① `.dashboardModal` 规则块的选择器必须高于单类——重复类名即 (0,2,0)，与注入顺序解耦；
 * ② 宽度与固定高度仍钉在 `min(760px, …)`；
 * ③ 描边与阴影声明留在同一规则块里（它们同样是与宿主规则打架的那批属性）。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const cssSource = readFileSync(resolve(process.cwd(), 'src/client/UsageBilling.module.css'), 'utf8')
// 剥掉注释再扫：修复说明里会引用旧写法，注释不应参与断言。
const code = cssSource.replace(/\/\*[\s\S]*?\*\//g, '')

/** 声明所在规则块的选择器文本：从该声明向前回溯到上一条规则的边界。 */
function selectorOf(declaration: string): string {
  const at = code.indexOf(declaration)
  expect(at, `CSS 里找不到 ${declaration}`).toBeGreaterThanOrEqual(0)
  const open = code.lastIndexOf('{', at)
  return code.slice(code.lastIndexOf('}', open) + 1, open).trim()
}

/** 声明所在规则块的文本（从该声明到规则收尾的 `}`）。 */
function ruleTailOf(declaration: string): string {
  const at = code.indexOf(declaration)
  expect(at, `CSS 里找不到 ${declaration}`).toBeGreaterThanOrEqual(0)
  return code.slice(at, code.indexOf('}', at))
}

describe('issue #146：仪表盘弹窗宽度不被宿主的 Modal 默认样式压回去', () => {
  it('弹窗规则的选择器高于单类，与样式注入顺序解耦', () => {
    const selector = selectorOf('width: min(760px')
    // 单类选择器 (0,1,0) 与宿主 .LNHDiW_dialog 打平，而宿主样式在 head 里更靠后 → 必输。
    expect(selector.split('.dashboardModal').length - 1).toBeGreaterThanOrEqual(2)
  })

  it('宽度与固定高度仍钉在 min(760px, …)', () => {
    const block = ruleTailOf('width: min(760px')
    expect(block).toContain('width: min(760px, calc(100vw - 48px))')
    expect(block).toContain('height: min(760px, 88vh)')
  })

  it('描边与阴影声明仍在同一规则块里（它们同样会被宿主默认样式覆盖）', () => {
    const block = ruleTailOf('width: min(760px')
    expect(block).toContain('border: 1px solid var(--ds-border-strong)')
    expect(block).toContain('border-radius: var(--ds-r-3)')
    expect(block).toContain('box-shadow: var(--ds-shadow-2)')
    expect(block).toContain('animation: dashboardIn 160ms ease-out')
  })
})
