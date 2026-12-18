/**
 * issue #161：插件热替换后，样式表必须跟着新 bundle 更新。
 *
 * 报告者实测（Windows，正式通道 v1.8.15）：「一更新版本，详情界面就变形了」，截图里
 * 仪表盘弹窗只有 380px 宽、Tab 栏逐字折行、第 8 个 Tab 被裁掉——与 issue #146 一模一样，
 * 但 v1.8.15 冷启动是 760px。
 *
 * 根因：宿主插件管理器的「更新」默认走热替换——`client-hmr` 每 500ms stat 轮询插件
 * bundle，文件一变就推 `rebuilt` 帧，页面在**同一份 document** 里卸载旧 React 树、重新
 * 执行新工厂。0.3.0 起 loader 不再清理插件自注入的 `<style>`，而本仓构建预置生成的注入
 * 代码是「已有同名标签就跳过」；类名哈希又只由构建路径决定、与内容无关——于是新标记被
 * 上一版的样式表静默套上。从 ≤1.8.12 热更新上来的用户，旧样式表里没有 #146 的
 * `.dashboardModal.dashboardModal` 宽度规则，弹窗就退回宿主默认的 380px。
 *
 * 契约（被测对象是 `cssModuleInitSource` 生成的**那段源码文本**——bundle 工厂里逐字相同，
 * 所以这里直接执行它，而不是另写一份等价逻辑）：
 * 1. 冷启动：没有同名标签 → 在 `<head>` 建一个；
 * 2. 再次求值且内容相同：同一个节点，**不写文本**；
 * 3. 再次求值且内容不同（热替换）：**原地**换成新文本，仍是同一个节点、仍然只有一个；
 * 4. 原地更新不挪位置——宿主样式仍在插件样式之后（#146 的胜负取决于 `<head>` 顺序）；
 * 5. 多张样式表按 `data-plugin-css` 各自独立；
 * 6. 没有 `document` 的环境不抛错。
 *
 * 环境说明：构建脚本在模块顶层用 `import.meta.url` 解析仓库根，jsdom 环境下它不是
 * `file:` URL、导入即抛错，所以这里跑 node 环境并自建一份 document（`vi.stubGlobal`）。
 */

import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cssModuleInitSource } from '../scripts/clientBundle.ts'

const ID = '@kenz1117/dsh-ui-usage-billing'
const SHEET = `${ID}/UsageBilling.module.css`
/** ≤1.8.12 的样式表：只有高度，没有 #146 补的宽度规则。 */
const OLD_CSS = '.KFXqYa_dashboardModal{height:min(760px,88vh)}'
/** 1.8.13 起的样式表：重复类名抬特异性，宽度压得住宿主 Modal 的默认 380px。 */
const NEW_CSS = '.KFXqYa_dashboardModal.KFXqYa_dashboardModal{width:min(760px,calc(100vw - 48px));height:min(760px,88vh)}'
/** 换了构建路径的产物：类名哈希跟着变。 */
const REHASHED_CSS = '.AbCdEf_dashboardModal.AbCdEf_dashboardModal{width:min(760px,calc(100vw - 48px))}'

/** 执行一段虚拟 CSS 模块的初始化语句——与 bundle 工厂里逐字相同的那段代码。 */
function evaluate(css: string, tagId: string = SHEET): void {
  // 被测对象就是「将要写进 bundle 的源码文本」，所以是刻意的动态执行。
  new Function(cssModuleInitSource(css, ID, tagId))()
}

function sheetOf(tagId: string = SHEET): HTMLStyleElement | null {
  return document.head.querySelector<HTMLStyleElement>(`style[data-plugin-css="${tagId}"]`)
}

function pluginSheets(): HTMLStyleElement[] {
  return [...document.head.querySelectorAll<HTMLStyleElement>(`style[data-plugin="${ID}"]`)]
}

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')

beforeEach(() => {
  vi.stubGlobal('document', dom.window.document)
  document.head.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('issue #161：样式表随插件热替换更新', () => {
  it('冷启动：没有同名标签 → 在 <head> 建一个，带归属与样式文本', () => {
    evaluate(NEW_CSS)
    const tag = sheetOf()
    expect(tag).not.toBeNull()
    expect(tag?.dataset.plugin).toBe(ID)
    expect(tag?.dataset.pluginCss).toBe(SHEET)
    expect(tag?.textContent).toBe(NEW_CSS)
    expect(pluginSheets()).toHaveLength(1)
  })

  it('同一份样式表再次求值：同一个节点，且不重写文本', () => {
    evaluate(NEW_CSS)
    const tag = sheetOf() as HTMLStyleElement
    let writes = 0
    Object.defineProperty(tag, 'textContent', { configurable: true, get: () => NEW_CSS, set: () => { writes += 1 } })

    evaluate(NEW_CSS)

    expect(sheetOf()).toBe(tag)
    expect(writes).toBe(0)
  })

  it('热替换：旧标签是上一版的样式 → 原地换成新样式，仍是同一个节点、仍然只有一个', () => {
    evaluate(OLD_CSS)
    const tag = sheetOf() as HTMLStyleElement
    expect(tag.textContent).not.toContain('width:')

    evaluate(NEW_CSS)

    expect(sheetOf()).toBe(tag)
    expect(tag.textContent).toBe(NEW_CSS)
    expect(pluginSheets()).toHaveLength(1)
  })

  it('热替换后，#146 的宽度规则从「缺失」变为「在场」', () => {
    evaluate(OLD_CSS)
    expect(sheetOf()?.textContent).toContain('.KFXqYa_dashboardModal{')

    evaluate(NEW_CSS)

    // 重复类名的选择器 (0,2,0) 才压得住宿主 Modal 的单类 width:min(380px,100%)。
    expect(sheetOf()?.textContent).toContain('.KFXqYa_dashboardModal.KFXqYa_dashboardModal{width:min(760px')
  })

  it('类名哈希随构建路径变了也能对上（哈希与样式内容无关）', () => {
    evaluate(OLD_CSS)

    evaluate(REHASHED_CSS)

    expect(sheetOf()?.textContent).toBe(REHASHED_CSS)
    expect(pluginSheets()).toHaveLength(1)
  })

  it('原地更新不挪位置：宿主样式仍在插件样式之后', () => {
    evaluate(OLD_CSS)
    // 宿主 web 启动先起插件条目，之后 DocumentStyles 才把宿主样式追加到 head 末尾。
    const host = document.createElement('style')
    host.textContent = '.LNHDiW_dialog{width:min(380px,100%)}'
    document.head.appendChild(host)
    const plugin = sheetOf() as HTMLStyleElement

    evaluate(NEW_CSS)

    const order = [...document.head.children]
    expect(order.indexOf(plugin)).toBeLessThan(order.indexOf(host))
    expect(order.indexOf(host)).toBe(order.length - 1)
  })

  it('多张样式表按 data-plugin-css 各自独立', () => {
    const other = `${ID}/TaskQueuePanel.module.css`
    evaluate(OLD_CSS)
    evaluate('.cQSERa_queuePanel{color:red}', other)
    const otherTag = sheetOf(other) as HTMLStyleElement

    evaluate(NEW_CSS)

    expect(sheetOf()?.textContent).toBe(NEW_CSS)
    expect(otherTag.textContent).toBe('.cQSERa_queuePanel{color:red}')
    expect(pluginSheets()).toHaveLength(2)
  })

  it('没有 document 的环境不抛错', () => {
    vi.unstubAllGlobals()
    expect(typeof document).toBe('undefined')
    expect(() => evaluate(NEW_CSS)).not.toThrow()
  })
})
