#!/usr/bin/env node
/**
 * lint.mjs —— 本仓纪律守卫（E-5 + S-5）。
 *
 * 本仓没引 ESLint/Prettier：650+ 用例与 0 错 tsc 已是主防线，此刻引入全量
 * linter 会带来整仓 reformat 噪音，收益不配代价。这里只守**已确立的纪律**，
 * 防回归而非挑新刺：
 *
 * 1. 类型纪律：`as any` / `: any` / `@ts-ignore` / `@ts-expect-error` 零容忍
 *    （2026-10 审计基线：全仓 0 个；任何新增都该走 `as unknown as` 收窄）。
 * 2. 日志纪律：src/ 禁 `console.log`——本仓门面是 `[usage-billing]` 前缀的
 *    info/warn/error，log 会绕过宿主日志过滤习惯。
 * 3. 可观察性纪律：空 catch 必须带注释——83 处 `catch {}` 多数是有意的
 *    「缺失=未配置」语义，但每一处都得说清为什么静默；真空 catch（连注释
 *    都没有）一律打回。
 * 4. CSS↔TSX 类名 parity（S-5）：import UsageBilling.module.css 的文件里
 *    `css.X` 引用必须在 .module.css 有 `.X` 定义——类名哈希在模块内解析，
 *    缺定义不报错只静默无效（v1.5.2 清出 8 个历史死引用）。
 * 5. 令牌 parity（#100）：模块样式 var(--x) 引用的令牌必须有定义或属宿主
 *    --dsw-* 别名族——缺定义使 var() 替换失败、属性静默退化。
 * 6. 字体纪律（#100 复验）：font-family 只能引用令牌或关键字，font 简写只允许
 *    关键字，TSX 内联 fontFamily 只能是 var()——硬编码字体栈在 Windows 落到
 *    宋体，且绕过令牌统一调整。
 * 7. 面板压缩防线：列向 flex 容器（.dashboardBody / .tabPanel）的直系子块必须
 *    声明 flex-shrink: 0——否则卡片被纵向压扁而不是让容器滚动。
 * 8. 费率表 sticky 表头契约（#113）：.ubTablewrapPricing 必须有 max-height
 *    （自建滚动容器），表头必须 position:sticky + top:0 + 不透明底色。
 * 9. 座位浮层 portal 契约（#117）：注册进 conversation.* 座位的组件，其宿主
 *    Tooltip/Menu 必须显式带 portal（否则浮层被 composerSeat 的 transform 吃掉）。
 * 10. 全局偏好属性与动效作用域（#124）：写 <html> 上的偏好属性必须命名空间化
 *    （data-dsh-billing-*），且动效压制选择器必须带 .dsh-billing-root 作用域类。
 * 11. 通道名可读（#126 复访）：通道可见性清单的卡片整行铺开、名称不截断。
 * 12. 座位字体（#120 复访）：与宿主原生文字并排的胶囊（.feeBar / .feeInline）
 *     继承宿主 UI 字体，不套本插件等宽栈——两套字形并排即「突兀」。
 *
 * 全绿退出 0；违规打印 文件:行 退出 1。CI 与 `pnpm lint` 共用本脚本。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = relative('.', fileURLToPath(new URL('.', import.meta.url)))
const SCAN_DIRS = ['src', 'tests']
const EXTS = new Set(['.ts', '.tsx'])
const VIOLATIONS = []

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) yield* walk(path)
    else if (EXTS.has(name.slice(name.lastIndexOf('.')))) yield path
  }
}

/** 同 walk，但只产出 .css（守卫 6 的字体纪律按样式文件扫）。 */
function* walkCss(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) yield* walkCss(path)
    else if (name.endsWith('.css')) yield path
  }
}

/** 提取匹配大括号块的 body（含注释原文）。 */
function braceBlock(text, openEnd) {
  let depth = 1
  let i = openEnd
  while (i < text.length && depth > 0) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') depth -= 1
    i += 1
  }
  return text.slice(openEnd, i - 1)
}

for (const dir of SCAN_DIRS) {
  for (const path of walk(dir)) {
    const rel = relative(ROOT, path) || path
    const text = readFileSync(path, 'utf8')
    const lines = text.split('\n')

    // 守卫 1：类型纪律（逐行，模式精确避免评论误报由人工复核兜底）
    const typePatterns = [
      { re: /\bas any\b/, label: '`as any`' },
      { re: /:\s*any\b/, label: '`: any`' },
      { re: /@ts-ignore/, label: '`@ts-ignore`' },
      { re: /@ts-expect-error/, label: '`@ts-expect-error`' },
    ]
    for (const [index, line] of lines.entries()) {
      for (const { re, label } of typePatterns) {
        if (re.test(line)) VIOLATIONS.push(`${rel}:${index + 1}  类型纪律：${label}（走 as unknown as 收窄或修类型）`)
      }
    }

    // 守卫 2：src/ 禁 console.log
    if (dir === 'src') {
      for (const [index, line] of lines.entries()) {
        if (/console\.log\(/.test(line)) VIOLATIONS.push(`${rel}:${index + 1}  日志纪律：console.log（用 console.info/warn/error 带 [usage-billing] 门面）`)
      }
    }

    // 守卫 3：真空 catch（body 无任何内容——注释都没有）
    const catchRe = /catch\s*(?:\(\s*\w*\s*\))?\s*\{/g
    let match
    while ((match = catchRe.exec(text)) !== null) {
      const body = braceBlock(text, match.index + match[0].length)
      const withoutComments = body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trim()
      if (withoutComments === '' && !body.includes('//') && !body.includes('/*')) {
        const line = text.slice(0, match.index).split('\n').length
        VIOLATIONS.push(`${rel}:${line}  可观察性：真空 catch 无注释（说明为什么静默，或改成 warn）`)
      }
    }
  }
}

// 守卫 4（S-5）：CSS↔TSX 类名 parity——UsageBilling.module.css 的消费方里
// `css.X` 引用必须在模块里有 `.X` 定义（缺失 = 静默无效样式，历史上积累过
// 8 个死引用）。CSS 独有类（供内部后代选择器用）不在此列，仅提示计数。
{
  const cssText = readFileSync(join('src', 'client', 'UsageBilling.module.css'), 'utf8')
  const defined = new Set([...cssText.matchAll(/\.([A-Za-z][A-Za-z0-9]*)/g)].map(m => m[1]))
  const used = new Map()
  for (const path of walk('src/client')) {
    const text = readFileSync(path, 'utf8')
    if (!text.includes('UsageBilling.module.css')) continue
    const rel = relative('.', path)
    for (const [index, line] of text.split('\n').entries()) {
      for (const m of line.matchAll(/css\.([A-Za-z][A-Za-z0-9]*)/g)) {
        if (!used.has(m[1])) used.set(m[1], `${rel}:${index + 1}`)
      }
    }
  }
  for (const [name, firstUse] of used) {
    if (!defined.has(name)) VIOLATIONS.push(`${firstUse}  CSS parity：css.${name} 在 UsageBilling.module.css 无定义（删引用或补样式）`)
  }
  console.log(`[lint] CSS parity：${String(used.size)} 个 TSX 引用类全部有定义（CSS 独有 ${String(defined.size - used.size)} 个供内部选择器）`)
}

// 守卫 5（#100）：CSS 自定义属性引用/定义 parity——模块样式里 var(--x) 引用的
// 令牌必须在文件内有定义，或属于宿主运行时提供的 --dsw-* 别名族。缺失令牌使
// var() 替换失败、属性退化为继承/初始值：--font-num 缺失让 Windows 中文区所有
// 数字渲染成宋体/Times（macOS 默认无衬线，验收不可见）；--dsb-1 笔误让币种按钮
// 选中态背景静默变透明。两起同源，故此守卫按引用侧收口。
{
  const cssText = readFileSync(join('src', 'client', 'UsageBilling.module.css'), 'utf8')
  // 剥掉注释再扫：修复说明里常会引用问题令牌的旧写法，注释不应触发违规。
  const cssCode = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
  const defined = new Set([...cssCode.matchAll(/(--[A-Za-z][A-Za-z0-9-]*)\s*:/g)].map(m => m[1]))
  const hostProvided = (name) => name.startsWith('--dsw-')
  const referenced = new Map()
  for (const [index, line] of cssCode.split('\n').entries()) {
    for (const m of line.matchAll(/var\((--[A-Za-z][A-Za-z0-9-]*)/g)) {
      if (!referenced.has(m[1])) referenced.set(m[1], `src/client/UsageBilling.module.css:${index + 1}`)
    }
  }
  for (const [name, firstUse] of referenced) {
    if (!defined.has(name) && !hostProvided(name)) {
      VIOLATIONS.push(`${firstUse}  CSS parity：var(${name}) 引用的令牌无定义且非宿主 --dsw-* 别名（补定义或改用既有令牌）`)
    }
  }
  const own = [...referenced.keys()].filter(name => defined.has(name)).length
  console.log(`[lint] 令牌 parity：${String(referenced.size)} 个 var() 引用全部可解析（自有 ${String(own)} + 宿主 ${String(referenced.size - own)}）`)
}

// 守卫 6（#100 复验）：字体纪律——模块样式里 font-family 只能引用令牌
// （var(--font-num) / var(--mono)）或写 CSS 关键字，font 简写只允许关键字，
// TSX 内联 fontFamily 只能是 var() 字串。v1.6.5 补了令牌定义却漏改 12 处硬编码
// 字体栈（侧栏主数字、hero 大数字、KPI 等全在其中），Windows 上 monospace 落到
// 宋体，主视觉等于没修——守卫 5 看引用侧，这里按声明侧收口：硬编码栈一处不留。
{
  const KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer'])
  const isToken = (value) => /^var\(--[A-Za-z][A-Za-z0-9-]*\)$/.test(value)
  let declarations = 0
  for (const path of walkCss('src/client')) {
    const rel = relative('.', path)
    const cssCode = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [index, line] of cssCode.split('\n').entries()) {
      for (const m of line.matchAll(/(?<![-A-Za-z])(font-family|font)\s*:\s*([^;}]*)/g)) {
        const [, property, raw] = m
        const value = raw.trim()
        declarations += 1
        if (KEYWORDS.has(value)) continue
        if (property === 'font-family' && isToken(value)) continue
        VIOLATIONS.push(property === 'font'
          ? `${rel}:${index + 1}  字体纪律：font 简写只允许关键字，字体族请拆成 font-family: var(--font-num)（现为「${value}」）`
          : `${rel}:${index + 1}  字体纪律：font-family 不得硬编码字体栈，只能引用令牌 var(--font-num)/var(--mono) 或 inherit（现为「${value}」）`)
      }
    }
  }
  for (const path of walk('src/client')) {
    const rel = relative('.', path)
    for (const [index, line] of readFileSync(path, 'utf8').split('\n').entries()) {
      for (const m of line.matchAll(/fontFamily\s*[=:]\s*["'{]+\s*([^"'}]*)/g)) {
        declarations += 1
        const value = m[1].trim()
        if (isToken(value) || KEYWORDS.has(value)) continue
        VIOLATIONS.push(`${rel}:${index + 1}  字体纪律：内联 fontFamily 只能是 var(--font-num)/var(--mono)（现为「${value}」）`)
      }
    }
  }
  console.log(`[lint] 字体纪律：${String(declarations)} 处 font/font-family/fontFamily 声明全部走令牌或关键字`)
}

/**
 * 守卫 7：面板压缩防线——列向 flex 容器（.dashboardBody / .tabPanel）的直系子块
 * 必须声明 flex-shrink: 0。
 *
 * 背景（2026-10-23 用户反馈）：列向 flex 容器默认 flex-shrink:1，容器高度受限时
 * **子块会被纵向压扁而不是让容器滚动**——上下文分区的卡片（两张卡 + 构成条，内
 * 容最高）首当其冲，被压成一条。overflow-y:auto 并不能阻止 flex 子项收缩。
 * 该规则只护住「高度由内容决定」，jsdom 不做布局、无法用单测覆盖，故在此加守卫，
 * 防止将来重构把这条规则删掉。
 */
function checkPanelShrinkGuard() {
  const css = readFileSync('src/client/UsageBilling.module.css', 'utf8')
  const required = ['.dashboardBody > *', '.tabPanel > *', '.settingsPane > *']
  let checked = 0
  for (const selector of required) {
    const at = css.indexOf(selector)
    if (at < 0) {
      VIOLATIONS.push(`src/client/UsageBilling.module.css  面板压缩防线：缺少选择器 ${selector}（列向 flex 子块会被压扁）`)
      continue
    }
    // 选择器所在规则块内必须有 flex-shrink: 0
    const block = css.slice(at, css.indexOf('}', at))
    if (!/flex-shrink\s*:\s*0/.test(block)) {
      VIOLATIONS.push(`src/client/UsageBilling.module.css  面板压缩防线：${selector} 必须声明 flex-shrink: 0（否则卡片被纵向压扁）`)
      continue
    }
    checked += 1
  }
  if (checked === required.length) {
    console.log(`[lint] 面板压缩防线：${String(checked)} 处面板直系子块均声明 flex-shrink: 0`)
  }
}
checkPanelShrinkGuard()

/**
 * 守卫 8：费率表 sticky 表头契约（issue #113）——
 * ①.ubTablewrapPricing 必须带高度上限（max-height）：没有上限它就不是滚动
 *    容器，position:sticky 相对「最近的滚动容器」定位时会失效，表头随面板滚走；
 * ②..ubTablewrapPricing .ubTable thead th 必须 position:sticky + top:0；
 * ③.表头底色必须是不透明实色——半透明会让滚过去的行从表头底下透出来。
 *
 * jsdom 不做布局、无法单测覆盖（表头粘不粘住属于真机视觉），故在 CSS 文本层
 * 把契约钉死，防止将来重构把这三行删掉。
 */
function checkStickyRateHeaderGuard() {
  const css = readFileSync('src/client/UsageBilling.module.css', 'utf8')
  const blockOf = (selector) => {
    const at = css.indexOf(selector)
    if (at < 0) return null
    return css.slice(at, css.indexOf('}', at))
  }
  const wrap = blockOf('.ubTablewrapPricing {')
  if (wrap === null) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：缺少 .ubTablewrapPricing 规则（费率表需自建滚动容器）')
  } else if (!/max-height\s*:/.test(wrap)) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：.ubTablewrapPricing 必须声明 max-height（否则不构成滚动容器，sticky 失效）')
  }
  const head = blockOf('.ubTablewrapPricing .ubTable thead th')
  if (head === null) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：缺少 .ubTablewrapPricing .ubTable thead th 规则')
  } else {
    if (!/position\s*:\s*sticky/.test(head)) {
      VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：表头必须 position: sticky')
    }
    if (!/top\s*:\s*0\b/.test(head)) {
      VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：表头必须 top: 0（贴在滚动容器顶边）')
    }
    const bg = /background\s*:\s*([^;}]*)/.exec(head)
    if (bg === null || /transparent/i.test(bg[1])) {
      VIOLATIONS.push('src/client/UsageBilling.module.css  费率表 sticky 表头：表头底色必须不透明（transparent 会让滚过的行透出来）')
    }
  }
  if (wrap !== null && head !== null) {
    console.log('[lint] 费率表 sticky 表头：容器高度上限与表头粘性声明齐备')
  }
}
checkStickyRateHeaderGuard()

/**
 * 守卫 9：宿主会话座位里的浮层必须 portal（issue #117）——
 * 宿主槽位契约（ui-conversation/src/client/contract/slots.ts）对 conversation.*
 * 每个座位都写着同一句：「fixed overlays must portal to the document body
 * because the docked composer contains them」。原因是宿主 .composerSeat 带
 * will-change:transform，会成为 fixed 后代的包含块；浮层不 portal 就会按视口
 * 坐标写进 seat 下方——既错位，又把会话滚动区撑开，消息列表随之塌陷成 0 高
 * （输入框跳到顶部、画面闪一下，issue #117 的现象）。
 *
 * 宿主 Tooltip / Menu 的 portal 默认都是 false，所以「忘了写」不会有任何本地
 * 报错，只会在真机上闪。故在源码层把契约钉死：注册进 conversation.* 座位的
 * 组件，其宿主浮层必须显式带 portal。
 */
function checkSeatOverlayPortalGuard() {
  const apply = readFileSync('src/client/apply.ts', 'utf8')
  // conversation.* 座位上注册的组件名（register 的最后一个参数）
  const comps = new Set()
  for (const m of apply.matchAll(/ctx\.slots\.inject\('conversation\.[^']+'[\s\S]*?,\s*([A-Z][A-Za-z0-9]*)\)\)/g)) {
    comps.add(m[1])
  }
  if (comps.size === 0) {
    VIOLATIONS.push('src/client/apply.ts  座位浮层 portal 守卫：解析不到 conversation.* 座位注册（守卫本身失效，请检查注册写法）')
    return
  }
  // 组件名 → 源文件
  const files = [...walk('src/client')]
  const fileOf = new Map()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const comp of comps) {
      if (new RegExp(`export (function|const) ${comp}\\b`).test(text)) fileOf.set(comp, { file, text })
    }
  }
  for (const comp of comps) {
    if (!fileOf.has(comp)) {
      VIOLATIONS.push(`src/client/apply.ts  座位浮层 portal 守卫：组件 ${comp} 未在 src/client/*.tsx 中找到定义（座位注册与实现对不上）`)
    }
  }
  // 取 JSX 开标签文本（跳过字符串里的 '>'，并排除箭头函数 '=>'）
  const openTag = (text, from) => {
    let quote = null
    for (let i = from; i < text.length; i++) {
      const ch = text[i]
      if (quote !== null) {
        if (ch === quote && text[i - 1] !== '\\') quote = null
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
      if (ch === '>' && text[i - 1] !== '=') return text.slice(from, i + 1)
    }
    return null
  }
  let checked = 0
  const seen = new Set()
  for (const [comp, { file, text }] of fileOf) {
    for (const m of text.matchAll(/<(Tooltip|Menu)\b/g)) {
      const tag = openTag(text, m.index)
      if (tag === null) continue
      if (!/\bportal\b/.test(tag)) {
        const key = `${file}:${m.index}`
        if (!seen.has(key)) {
          seen.add(key)
          VIOLATIONS.push(`${file}  座位浮层 portal 守卫：<${m[1]}> 未声明 portal（宿主 conversation.* 座位要求 fixed 浮层 portal 到 body，否则会撑塌会话消息列表，issue #117）`)
        }
        continue
      }
      checked += 1
    }
  }
  console.log(`[lint] 座位浮层 portal：${String(comps.size)} 个会话座位组件的 ${String(checked)} 处宿主浮层均带 portal`)
}
checkSeatOverlayPortalGuard()

/**
 * 守卫 10（issue #124）：全局偏好属性必须命名空间化，且动效压制只在本插件根
 * 容器内生效。
 *
 * 背景（报告者实测）：「动效强度」设置把 data-motion 写在 <html> 上，配
 * `[data-motion="off"] *` 通配符 + !important —— 选择器从 <html> 起算又是通配
 * 符，页面上**每一个元素**的动画时长被压成 .001ms，宿主自己的右键菜单/对话框
 * 与第三方插件的动画全部失效；其他插件同为 !important 也无法覆盖。
 *
 * 三条契约：
 * ① 属性名必须带命名空间（data-dsh-billing-*）——通用名会被宿主或第三方插件
 *    的同名属性互相覆盖（谁后写谁赢）；
 * ② 凡提到动效属性的 CSS 选择器必须同时带 .dsh-billing-root 作用域类——否则
 *    又退回「插件设置影响整个页面」；
 * ③ TSX 侧不再写 dataset.density / dataset.motion 旧写法。
 */
function checkMotionScopeGuard() {
  const ROOT_CLASS = 'dsh-billing-root'
  let cssChecked = 0
  for (const path of walkCss('src/client')) {
    const rel = relative('.', path)
    const cssCode = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [index, line] of cssCode.split('\n').entries()) {
      // ① 通用属性名：密度/动效只允许命名空间化写法
      for (const m of line.matchAll(/\[data-(density|motion)[=\]]/g)) {
        VIOLATIONS.push(`${rel}:${index + 1}  全局属性命名空间：属性选择器 [data-${m[1]}] 必须写成 [data-dsh-billing-${m[1]}]（通用名会被宿主/第三方插件的同名属性覆盖，issue #124）`)
      }
      // ② 动效压制必须限定在本插件根容器内
      if (line.includes('[data-dsh-billing-motion')) {
        cssChecked += 1
        if (!line.includes(ROOT_CLASS)) {
          VIOLATIONS.push(`${rel}:${index + 1}  动效作用域：提到 [data-dsh-billing-motion] 的选择器必须同时带 .${ROOT_CLASS}（裸通配符会把宿主与其他插件的动画一起压平，issue #124）`)
        }
      }
    }
  }
  // ③ TSX 侧禁止旧写法：documentElement.dataset.density / .motion
  for (const path of walk('src/client')) {
    const rel = relative('.', path)
    for (const [index, line] of readFileSync(path, 'utf8').split('\n').entries()) {
      for (const m of line.matchAll(/dataset\.(density|motion)\b/g)) {
        VIOLATIONS.push(`${rel}:${index + 1}  全局属性命名空间：dataset.${m[1]} 必须写成 dataset.dshBilling${m[1][0].toUpperCase()}${m[1].slice(1)}（issue #124）`)
      }
    }
  }
  console.log(`[lint] 动效作用域：${String(cssChecked)} 处动效选择器均限定在 .${ROOT_CLASS} 内，全局属性已命名空间化`)
}
checkMotionScopeGuard()

/**
 * 守卫 11（issue #126 复访）：通道可见性清单的「名称可读」契约——
 * ①.通道可见性卡必须整行铺开（grid-column: 1 / -1）：它在三列网格里只占 1/3 格，
 *    名称被宽度挤成「a...」「12...」，前缀雷同根本分不出是哪条中转线；
 * ②.名称不得再声明 text-overflow: ellipsis / white-space: nowrap——宁可换行
 *    也要让用户看清通道名（这一页唯一的决策依据就是「哪个通道」）；
 * ③.TSX 侧该卡必须挂 css.channelVisCell，否则整行铺开不会生效。
 *
 * jsdom 不做布局、无法单测覆盖（省略号截断属于真机视觉），故在 CSS 文本层
 * 把契约钉死，防止将来重构把这几行删掉。
 */
function checkChannelNameReadableGuard() {
  const css = readFileSync('src/client/UsageBilling.module.css', 'utf8')
  const tsx = readFileSync('src/client/UsageBilling.tsx', 'utf8')
  const blockOf = (selector) => {
    const at = css.indexOf(selector)
    if (at < 0) return null
    return css.slice(at, css.indexOf('}', at))
  }
  const cell = blockOf('.channelVisCell {')
  if (cell === null) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  通道名可读：缺少 .channelVisCell 规则（通道可见性卡需整行铺开）')
  } else if (!/grid-column\s*:\s*1\s*\/\s*-1/.test(cell)) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  通道名可读：.channelVisCell 必须声明 grid-column: 1 / -1（否则卡只占 1/3 格，通道名被挤成省略号）')
  }
  const name = blockOf('.channelVisName {')
  if (name === null) {
    VIOLATIONS.push('src/client/UsageBilling.module.css  通道名可读：缺少 .channelVisName 规则')
  } else {
    if (/text-overflow\s*:\s*ellipsis/.test(name)) {
      VIOLATIONS.push('src/client/UsageBilling.module.css  通道名可读：.channelVisName 不得截断（text-overflow: ellipsis 会把通道名砍成「a...」，issue #126）')
    }
    if (/white-space\s*:\s*nowrap/.test(name)) {
      VIOLATIONS.push('src/client/UsageBilling.module.css  通道名可读：.channelVisName 不得 nowrap（通道名过长时应换行，不是截断，issue #126）')
    }
  }
  if (!/css\.channelVisCell/.test(tsx)) {
    VIOLATIONS.push('src/client/UsageBilling.tsx  通道名可读：通道可见性卡必须挂 css.channelVisCell（整行铺开才生效）')
  }
  if (cell !== null && name !== null) {
    console.log('[lint] 通道名可读：通道可见性卡整行铺开，名称不截断')
  }
}
checkChannelNameReadableGuard()

/**
 * 守卫 12（issue #120 复访）：宿主状态行旁的胶囊不得强制本插件的等宽字体栈。
 *
 * 背景：报告者实测「汉字和数字字体看起来似乎也是有点突兀」（截图里宿主原生
 * 状态项「188 tok/s」「缓存命中 95%」与本插件条目并排）。根因：即时代费条
 * .feeBar 声明 font-family: var(--font-num)（JetBrains/SF Mono 等宽栈），与
 * 宿主 UI 字体是两套字形；CJK 在等宽栈里无覆盖，逐字回落到系统字体，与宿主
 * 的中文字形也不同源。
 *
 * 契约：坐在宿主座位里、与宿主原生文字并排的表面（.feeBar / .feeInline）
 * 只能继承宿主字体或用宿主 --dsw-* 令牌，不得套 var(--font-num)/var(--mono)
 * ——插件自己的仪表盘（数字表格）用等宽栈是本插件的设计语言，不受此约束。
 *
 * jsdom 不做字体渲染、无法单测覆盖，故在 CSS 文本层把契约钉死。
 */
function checkComposerSeatFontGuard() {
  const css = readFileSync('src/client/UsageBilling.module.css', 'utf8')
  const blockOf = (selector) => {
    const at = css.indexOf(selector)
    if (at < 0) return null
    return css.slice(at, css.indexOf('}', at))
  }
  let checked = 0
  for (const selector of ['.feeBar {', '.feeInline {']) {
    const block = blockOf(selector)
    if (block === null) {
      VIOLATIONS.push(`src/client/UsageBilling.module.css  座位字体：缺少 ${selector.trim()} 规则`)
      continue
    }
    for (const m of block.matchAll(/font-family\s*:\s*([^;}]*)/g)) {
      const value = m[1].trim()
      if (value === 'inherit' || value === 'unset' || value === 'initial') continue
      if (/^var\(--dsw-[A-Za-z0-9-]+\)$/.test(value)) continue
      VIOLATIONS.push(`src/client/UsageBilling.module.css  座位字体：${selector.trim()} 不得套本插件等宽栈（现为「${value}」）——与宿主原生状态行并排时字形不同源（issue #120 复访）`)
    }
    checked += 1
  }
  if (checked === 2) {
    console.log('[lint] 座位字体：宿主座位内的胶囊继承宿主 UI 字体，未套等宽栈')
  }
}
checkComposerSeatFontGuard()

/**
 * 守卫 13（issue #148）：侧栏入口的四档形态契约。
 *
 * 背景：报告者实测「侧栏底部只剩一颗 36×36 仪表图标，设置里选完整卡片也换不回来」
 * ——形态 A 的自动收窄是硬约束，用户没有出口。修复后分四档：
 * `auto`（默认，按座位容量）/ `full`（无条件宽卡）/ `compact`（图标钮）/ `hidden`。
 *
 * 契约（jsdom 不做布局、无法单测覆盖形态判定，故在源码层把契约钉死）：
 * 1. 四档都在，且**默认档是 `auto`**；
 * 2. `resolveTriggerForm` 必须**先**短路 `full` → 宽卡、`compact` → 图标钮，
 *    再走容量判断——顺序反了就会把用户的显式选择吞掉（这正是 issue #148 的病灶）；
 * 3. 容量公式的四个常量不得漂移（141 / 16 / 112 / 4，社区约定 §20 的容量公式）；
 * 4. 已存的 `full` 必须原样保留（新语义下即「强制宽卡」），其余一律回退 `auto`。
 */
function checkFooterFormModesGuard() {
  const settings = readFileSync('src/client/usage-billing-settings.ts', 'utf8')
  const lane = readFileSync('src/client/footer-lane.ts', 'utf8')

  const modeType = /export type BillingCardMode = ([^\n]+)/.exec(settings)
  if (modeType === null) {
    VIOLATIONS.push('src/client/usage-billing-settings.ts  侧栏形态四档：找不到 BillingCardMode 定义')
    return
  }
  for (const mode of ['auto', 'full', 'compact', 'hidden']) {
    if (!modeType[1].includes(`'${mode}'`)) {
      VIOLATIONS.push(`src/client/usage-billing-settings.ts  侧栏形态四档：BillingCardMode 缺少 '${mode}' 档`)
    }
  }
  if (!/DEFAULT_BILLING_CARD_PREFS[^\n]*mode:\s*'auto'/.test(settings)) {
    VIOLATIONS.push("src/client/usage-billing-settings.ts  侧栏形态四档：默认档必须是 'auto'（issue #148：默认按座位容量，强制宽卡是显式选择）")
  }
  if (!/prefs\.mode === 'full'[^;]*\?\s*prefs\.mode\s*:\s*'auto'/.test(settings)) {
    VIOLATIONS.push("src/client/usage-billing-settings.ts  侧栏形态四档：已存的 'full' 必须原样保留，其余回退 'auto'")
  }

  const resolve = /export function resolveTriggerForm\([\s\S]*?\n}/.exec(lane)
  if (resolve === null) {
    VIOLATIONS.push('src/client/footer-lane.ts  侧栏形态四档：找不到 resolveTriggerForm')
    return
  }
  const body = resolve[0]
  const fullAt = body.indexOf("mode === 'full'")
  const compactAt = body.indexOf("mode === 'compact'")
  const capacityAt = body.indexOf('fitsWideCard(')
  if (fullAt < 0 || compactAt < 0 || capacityAt < 0) {
    VIOLATIONS.push("src/client/footer-lane.ts  侧栏形态四档：resolveTriggerForm 必须同时处理 'full' / 'compact' 与容量判断")
  } else {
    if (fullAt > capacityAt || compactAt > capacityAt) {
      VIOLATIONS.push("src/client/footer-lane.ts  侧栏形态四档：'full' / 'compact' 必须在容量判断**之前**短路——否则用户的显式选择会被自动收窄吞掉（issue #148）")
    }
    if (!/mode === 'full'[\s\S]{0,40}return 'card'/.test(body)) {
      VIOLATIONS.push("src/client/footer-lane.ts  侧栏形态四档：'full' 必须直接返回宽卡")
    }
    if (!/mode === 'compact'[\s\S]{0,40}return 'icon'/.test(body)) {
      VIOLATIONS.push("src/client/footer-lane.ts  侧栏形态四档：'compact' 必须直接返回图标钮")
    }
  }
  for (const [name, value] of [['CARD_MIN_FIT_WIDTH', '141'], ['ROW_PADDING', '16'], ['NEIGHBOR_SLOT_WIDTH', '112'], ['NEIGHBOR_GAP', '4']]) {
    if (!new RegExp(`const ${name} = ${value}\\b`).test(lane)) {
      VIOLATIONS.push(`src/client/footer-lane.ts  侧栏形态四档：容量公式常量 ${name} 必须是 ${value}（社区约定 §20 的容量公式）`)
    }
  }
  console.log('[lint] 侧栏形态四档：auto 默认 / full 强制宽卡 / compact 图标钮 / hidden 隐藏，短路顺序正确')
}
checkFooterFormModesGuard()

/**
 * 守卫 14（issue #143）：低谷队列的按来源判档与「省什么」分列。
 *
 * 背景：报告者实测发现订阅通道（`dsh-opencode-go`）的模型目录带峰谷倍率，
 * 且插件的「按模型配峰谷时段」已经能配这些模型——但队列硬过滤官方路由、
 * 且用全局 `tierAt` 判档，用户配了、计费认了、队列不认。
 *
 * 契约（jsdom 覆盖不到「同一时刻不同来源不同档位」，故在源码层钉死）：
 * 1. 队列判档必须走**按来源**的 `tierOf`（`src/task-queue-band.ts`），
 *    不得回退成全局 `tierAt`——那会让所有任务一起等；
 * 2. 候选扩展必须要求**用户为该来源 × 模型配了时段**（`hasPeakRule`），
 *    不能只凭「这是个订阅路由」放行（插件的订阅名单认不出插件注册通道）；
 * 3. 「省什么」分三档（cash / quota / schedule），且**共用一份映射**
 *    （`queue-eligibility.ts` 的 `savingKey`）——面板与文案不许各写一套；
 * 4. 面板的档位横幅必须按**所选模型**显示，不许用全局档位。
 */
function checkQueueBandGuard() {
  const queue = readFileSync('src/task-queue.ts', 'utf8')
  const band = readFileSync('src/task-queue-band.ts', 'utf8')
  const eligibility = readFileSync('src/client/queue-eligibility.ts', 'utf8')
  const panel = readFileSync('src/client/TaskQueuePanel.tsx', 'utf8')

  // 1. 判档走按来源的 tierOf，不回退全局 tierAt。
  if (!/tierOf\(\{/.test(queue) || !/this\.tierOfTask\(/.test(queue)) {
    VIOLATIONS.push('src/task-queue.ts  低谷队列按来源判档：必须用 task-queue-band.ts 的 tierOf（按来源 × 模型），不得回退全局 tierAt')
  }
  const claimNext = /private async claimNext\(\)[\s\S]*?\n  }/.exec(queue)
  if (claimNext === null) {
    VIOLATIONS.push('src/task-queue.ts  低谷队列按来源判档：找不到 claimNext')
  } else if (!/tierOfTask\(candidate\.provider, candidate\.model/.test(claimNext[0])) {
    VIOLATIONS.push('src/task-queue.ts  低谷队列按来源判档：claimNext 必须按**候选任务自己的**来源判档（全局闸门会让所有任务一起等）')
  }
  if (!/export function tierOf\(/.test(band) || !/customTier\(at, effectiveRule\(/.test(band)) {
    VIOLATIONS.push('src/task-queue-band.ts  低谷队列按来源判档：必须用 effectiveRule + customTier（与计费路径同源）')
  }

  // 2. 候选扩展要求用户配了时段。
  if (!/private hasPeakRule\(/.test(queue) || !/this\.hasPeakRule\(channel!\.source/.test(queue)) {
    VIOLATIONS.push("src/task-queue.ts  低谷队列按来源判档：非官方来源必须要求用户为该来源 × 模型配了峰谷时段（hasPeakRule）才进候选")
  }
  if (!/scheduleKey\(source, catalogKey\)/.test(queue)) {
    VIOLATIONS.push('src/task-queue.ts  低谷队列按来源判档：规则查找键必须与峰谷设置页一致（scheduleKey(source, 目录键)）')
  }

  // 3. 「省什么」三档 + 共用一份映射。
  const savingKey = /export function savingKey\([\s\S]*?\n}/.exec(eligibility)
  if (savingKey === null) {
    VIOLATIONS.push('src/client/queue-eligibility.ts  低谷队列「省什么」：必须导出 savingKey（面板与文案共用一份映射，不许各写一套）')
  } else {
    for (const kind of ['cash', 'quota', 'schedule']) {
      if (!savingKey[0].includes(`'${kind}'`)) {
        VIOLATIONS.push(`src/client/queue-eligibility.ts  低谷队列「省什么」：savingKey 必须覆盖 '${kind}' 档（认不出的通道只声明「按你配置的时段排程」，不猜省的是钱还是额度）`)
      }
    }
  }
  if (!/savingKey\(model\.saving\)/.test(panel) || !/savingKey\(selectedModel\.saving\)/.test(panel)) {
    VIOLATIONS.push('src/client/TaskQueuePanel.tsx  低谷队列「省什么」：候选下拉与档位横幅都必须走 queue-eligibility.ts 的 savingKey')
  }

  // 4. 横幅按所选模型显示。
  if (!/selectedModel\?\.tier \?\? snapshot\.tier/.test(panel)) {
    VIOLATIONS.push('src/client/TaskQueuePanel.tsx  低谷队列按来源判档：档位横幅必须按**所选模型**显示，不许用全局档位（不同来源可同时不同档）')
  }

  console.log('[lint] 低谷队列按来源判档：按来源 × 模型判档 / 候选要求已配时段 / 「省什么」三档共用映射 / 横幅按所选模型')
}
checkQueueBandGuard()

/**
 * 守卫 15（issue #152）：中转站额度探测的排除项。
 *
 * 背景：报告者的自建网关只实现 OpenAI 兼容接口、没有余额/额度端点，插件每 10
 * 分钟探一次 `/v1/usage` + `/api/status` → 稳定 404，污染网关日志与错误率告警，
 * 面板上却完全无感知。根因是识别失败**不写指纹缓存**（只有解析成功才写），
 * 于是每轮都重探；熔断也挡不住（3 次失败冷却 60s ≪ 10 分钟轮询周期）。
 *
 * 契约：
 * 1. 排除项必须在**发请求之前**生效——命中即完全不探测、也不在面板占位；
 * 2. 匹配语义**精确**（路由名或 origin），不支持通配/后缀——排除错了会让用户
 *    以为额度还在，漏看余额比多探测一次代价更大；
 * 3. 未配置排除项时行为与此前逐字一致（纯增量，存量中转站用户不受影响）；
 * 4. 设置页的只读清单（issue #152 第三项）：服务端**只核对配置**——复用探测入口的
 *    同一套匹配规则，不解析凭据、不请求站点；清单随 `relay-quotas` 下发，客户端
 *    校验后由设置页渲染，未配置时整张卡不渲染（同第 3 条）。
 */
function checkRelayExclusionGuard() {
  const exclusion = readFileSync('src/relay-exclusion.ts', 'utf8')
  const index = readFileSync('src/index.ts', 'utf8')
  const config = readFileSync('src/config.ts', 'utf8')

  // 1. 排除在请求之前生效：筛选与探测分离，候选清单先过排除项。
  const select = /export function selectRelayQuotaCandidates\([\s\S]*?\n}/.exec(exclusion)
  if (select === null) {
    VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：找不到 selectRelayQuotaCandidates')
  } else if (!/isRelayQuotaExcluded\(route, entry\.baseURL, exclusions\)\)\s*continue/.test(select[0])) {
    VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：命中排除项必须在**构造候选之前** continue（发请求之前生效，命中即完全不发请求）')
  }
  if (!/selectRelayQuotaCandidates\(providers, isOfficialBaseUrl, config\.relayQuotaExclusions\)/.test(index)) {
    VIOLATIONS.push('src/index.ts  中转站额度排除项：refreshRelay 必须经 selectRelayQuotaCandidates 走排除项（不许另写一套筛选）')
  }

  // 2. 精确匹配：不支持通配/后缀。
  if (!/item === route/.test(exclusion) || !/item\.toLowerCase\(\) === origin\.toLowerCase\(\)/.test(exclusion)) {
    VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：必须按路由名与 origin **精确匹配**（漏看余额比多探测一次代价更大）')
  }
  if (/startsWith\(|includes\(|\*\*/.test(exclusion.replace(/\/\*\*[\s\S]*?\*\//g, ''))) {
    VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：不得引入通配/前缀/子串匹配（与 trustedHosts 同姿态）')
  }

  // 3. 配置项缺省空 = 行为不变。
  if (!/relayQuotaExclusions\?: string\[\]/.test(config)) {
    VIOLATIONS.push('src/config.ts  中转站额度排除项：必须声明 relayQuotaExclusions?: string[]（缺省空 = 行为与此前逐字一致）')
  }

  // 4. 设置页只读清单：匹配规则只此一套（清单上的命中数才与真实探测一致），且不碰凭据。
  const describe = /export function describeRelayExclusions\([\s\S]*?\n}/.exec(exclusion)
  if (describe === null) {
    VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：找不到 describeRelayExclusions（设置页只读清单的来源）')
  } else {
    if (!/selectRelayQuotaCandidates\(providers, isOfficial, undefined\)/.test(describe[0]) || !/isRelayQuotaExcluded\(route, baseURL, \[item\]\)/.test(describe[0])) {
      VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：describeRelayExclusions 必须复用 selectRelayQuotaCandidates + isRelayQuotaExcluded（另写一套会让清单显示的命中数与真实探测不一致）')
    }
    if (/credentials|refResolver|queryRelayQuotas|fetch\(/.test(describe[0])) {
      VIOLATIONS.push('src/relay-exclusion.ts  中转站额度排除项：describeRelayExclusions 只核对配置，不得解析凭据或请求站点')
    }
  }
  const relayRoute = readFileSync('src/routes/relay-quotas.ts', 'utf8')
  if (!/const \{ quotas, exclusions \} = deps\.cached\(\)/.test(relayRoute) || !/JSON\.stringify\(\{ quotas, exclusions, diagnostics/.test(relayRoute)) {
    VIOLATIONS.push('src/routes/relay-quotas.ts  中转站额度排除项：relay-quotas 响应必须带 exclusions（设置页只读清单的数据来源）')
  }
  const relayApi = readFileSync('src/client/api/relay.ts', 'utf8')
  if (!/doc\.exclusions\.some\(row =>/.test(relayApi)) {
    VIOLATIONS.push('src/client/api/relay.ts  中转站额度排除项：fetchRelayQuotas 必须先校验 exclusions 形状再使用')
  }
  const dashboard = readFileSync('src/client/UsageBilling.tsx', 'utf8')
  if (!/function RelayExclusionCell\(/.test(dashboard) || !/if \(exclusions === undefined \|\| exclusions\.length === 0\) return null/.test(dashboard)) {
    VIOLATIONS.push('src/client/UsageBilling.tsx  中转站额度排除项：RelayExclusionCell 在未配置排除项时必须不渲染（纯增量）')
  }
  if (!/const relayExclusions = relay\.data\?\.exclusions/.test(dashboard) || !/<RelayExclusionCell exclusions=\{relayExclusions\}/.test(dashboard) || !/relay\.data\?\.quotas \?\? NO_RELAYS/.test(dashboard)) {
    VIOLATIONS.push('src/client/UsageBilling.tsx  中转站额度排除项：额度行读 quotas、清单读 exclusions，都必须取自 relay-quotas 文档')
  }

  console.log('[lint] 中转站额度排除项：请求前生效 / 路由名与 origin 精确匹配 / 缺省空行为不变 / 设置页只读清单复用同一套匹配')
}
checkRelayExclusionGuard()

/**
 * 守卫 16（issue #157）：即时代费条按自定义单价重估，且与仪表盘共用同一套重估。
 *
 * 背景：报告者实测输入框下方的代费条对「自定义价格模型」恒为 0。根因两层——
 * ①聚合文档的 bySession / byTurn 只有宿主按内置目录算的 cost，而用户在设置里填的
 * 自定义单价只存在浏览器 localStorage（此前只有仪表盘挂载时才注入计价层）；
 * ②bySession 按费用倒序只下发前 100 行，自定义价模型在宿主侧费用为 0、排在末尾，
 * 会话数一多连行都被挤掉。
 *
 * 契约（jsdom 覆盖不到「行被挤出 / 另一棵 React 树的价表注入」，故在源码层钉死）：
 * 1. 「本轮」与「会话」两笔费用都必须走重估（`repriceTurnCost` / `recostSliceCost`），
 *    不得回退成直读 byTurn.cost / bySession.cost；
 * 2. 重估只有一份实现：切片与每轮都复用仪表盘的 `recostWithUserPrices` / 同一个
 *    `repriceTurnCost`——不许在代费条里另写一套单价公式；
 * 3. 会话累计按会话 id 现取（`needSessionSlice`）：配了自定义价、或该会话的行被挤出
 *    bySession 时都必须取，否则只能显示 0；
 * 4. 代费条自己注入价表（`applyUserPrices(loadUserPrices())`）——它渲染在仪表盘弹窗
 *    之外，不能依赖「仪表盘挂载过」；保存价表必须广播 `USER_PRICES_EVENT`；
 * 5. 切片与聚合文档共用同一对记录函数（`modelUsageRecord` / `modelSiteUsageRecord`），
 *    `plan` 的判定不许两处各写一套；新路由必须带匿名准入声明并过回环守卫。
 */
function checkLiveCostUserPriceGuard() {
  const live = readFileSync('src/client/live-cost.tsx', 'utf8')
  const recost = readFileSync('src/client/domain/recost.ts', 'utf8')
  const settings = readFileSync('src/client/usage-billing-settings.ts', 'utf8')
  const aggregate = readFileSync('src/aggregate.ts', 'utf8')
  const route = readFileSync('src/routes/session-usage.ts', 'utf8')
  const api = readFileSync('src/client/api/session-usage.ts', 'utf8')
  const P = '即时代费条按自定义价重估'

  // 1 + 2：本轮 / 会话都走重估；重估复用仪表盘那一份。
  const turnCostOf = /export function turnCostOf\([\s\S]*?\n}/.exec(live)
  if (turnCostOf === null) {
    VIOLATIONS.push(`src/client/live-cost.tsx  ${P}：找不到 turnCostOf`)
  } else if (!/repriceTurnCost\(latest/.test(turnCostOf[0])) {
    VIOLATIONS.push(`src/client/live-cost.tsx  ${P}：「本轮」必须走 repriceTurnCost（与仪表盘逐轮图同一个函数），不得直读 byTurn.cost`)
  }
  const sessionCostOfSlice = /export function sessionCostOfSlice\([\s\S]*?\n}/.exec(live)
  if (sessionCostOfSlice === null) {
    VIOLATIONS.push(`src/client/live-cost.tsx  ${P}：找不到 sessionCostOfSlice`)
  } else if (!/recostSliceCost\(slice\.own\)/.test(sessionCostOfSlice[0]) || !/recostSliceCost\(slice\.family\)/.test(sessionCostOfSlice[0])) {
    VIOLATIONS.push(`src/client/live-cost.tsx  ${P}：「会话」的本体与后代都必须走 recostSliceCost，不得直读 bySession.cost`)
  }
  const recostSliceCost = /export function recostSliceCost\([\s\S]*?\n}/.exec(recost)
  if (recostSliceCost === null) {
    VIOLATIONS.push('src/client/domain/recost.ts  即时代费条按自定义价重估：找不到 recostSliceCost')
  } else if (!/recostWithUserPrices\(/.test(recostSliceCost[0])) {
    VIOLATIONS.push('src/client/domain/recost.ts  即时代费条按自定义价重估：切片必须喂给仪表盘同一个 recostWithUserPrices，不许另写一套单价公式')
  }
  if (!/byTurn: stats\.byTurn\.map\(turn => repriceTurnCost\(turn/.test(recost)) {
    VIOLATIONS.push('src/client/domain/recost.ts  即时代费条按自定义价重估：仪表盘每轮明细必须走同一个 repriceTurnCost（两处不许各算一套）')
  }

  // 3：按会话 id 现取的两条触发条件。
  const need = /export function needSessionSlice\([\s\S]*?\n}/.exec(live)
  if (need === null) {
    VIOLATIONS.push('src/client/live-cost.tsx  即时代费条按自定义价重估：找不到 needSessionSlice')
  } else if (!/getUserPrices\(\) !== undefined\) return true/.test(need[0]) || !/stats\.bySession\?\.some\(item => item\.id === sessionId\) !== true/.test(need[0])) {
    VIOLATIONS.push('src/client/live-cost.tsx  即时代费条按自定义价重估：配了自定义价、或该会话的行被挤出 bySession 时都必须按会话 id 现取（否则会话费用只能显示 0）')
  }
  if (!/needSessionSlice\(data, sessionId\) \? await loadSessionUsage\(sessionId, controller.signal\)/.test(live)) {
    VIOLATIONS.push('src/client/live-cost.tsx  即时代费条按自定义价重估：取数路径必须经 needSessionSlice 判定后调 loadSessionUsage')
  }

  // 4：代费条自己注入价表 + 保存即广播。
  if (!/applyUserPrices\(loadUserPrices\(\)\)/.test(live)) {
    VIOLATIONS.push('src/client/live-cost.tsx  即时代费条按自定义价重估：代费条渲染在仪表盘之外，必须自己 applyUserPrices(loadUserPrices())，不能依赖仪表盘挂载过')
  }
  const save = /export function saveUserPrices\([\s\S]*?\n}/.exec(settings)
  if (save === null || !/dispatchEvent\(new CustomEvent\(USER_PRICES_EVENT\)\)/.test(save[0])) {
    VIOLATIONS.push('src/client/usage-billing-settings.ts  即时代费条按自定义价重估：saveUserPrices 必须广播 USER_PRICES_EVENT（另一棵 React 树据此即时重估）')
  }
  if (!/window\.addEventListener\(USER_PRICES_EVENT, reread\)/.test(live)) {
    VIOLATIONS.push('src/client/live-cost.tsx  即时代费条按自定义价重估：必须监听 USER_PRICES_EVENT（设置页保存后代费条即时跟随）')
  }

  // 5：切片与文档共用记录函数；路由准入与守卫。
  const sliceFn = /export function usageSliceOf\([\s\S]*?\n}/.exec(aggregate)
  if (sliceFn === null) {
    VIOLATIONS.push('src/aggregate.ts  即时代费条按自定义价重估：找不到 usageSliceOf')
  } else if (!/modelUsageRecord\(byModel, planCalls\)/.test(sliceFn[0]) || !/modelSiteUsageRecord\(byDayModelsSite, planSiteCalls\)/.test(sliceFn[0])) {
    VIOLATIONS.push('src/aggregate.ts  即时代费条按自定义价重估：切片必须用 modelUsageRecord / modelSiteUsageRecord（plan 判定与聚合文档只此一份）')
  }
  if (!/=> modelUsageRecord\(map, planCalls\)/.test(aggregate) || !/=>\s*modelSiteUsageRecord\(map, planSiteCalls\)/.test(aggregate)) {
    VIOLATIONS.push('src/aggregate.ts  即时代费条按自定义价重估：聚合文档的 toRecord / toModelDaySiteRecord 必须走同一对记录函数（否则 plan 判定会两处漂移）')
  }
  const sessionSlice = /async sessionUsageSliceOf\([\s\S]*?\n    },/.exec(aggregate)
  if (sessionSlice === null || !/sessionFamilyOf\(lastFolds/.test(sessionSlice[0]) || !/usageSliceOf\(\[family\.own\.fold\]\)/.test(sessionSlice[0])) {
    VIOLATIONS.push('src/aggregate.ts  即时代费条按自定义价重估：sessionUsageSliceOf 必须经 sessionFamilyOf + usageSliceOf（后代归并与文档同一规则）')
  }
  if (!/\.\.\.ANONYMOUS_ROUTE_AUTH/.test(route) || !/guardLoopback\(req, res, deps\.trustedHosts\)/.test(route)) {
    VIOLATIONS.push('src/routes/session-usage.ts  即时代费条按自定义价重估：路由必须声明匿名准入并过回环守卫（宿主 0.2.3-alpha.1 起默认 required）')
  }
  if (!/path: '\/api\/billing\/session-usage'/.test(route) || !/SESSION_USAGE_PATH = '\/api\/billing\/session-usage'/.test(api)) {
    VIOLATIONS.push('session-usage 路由与客户端常量的路径必须一致（/api/billing/session-usage）')
  }

  console.log('[lint] 即时代费条按自定义价重估：本轮 / 会话都走重估 / 复用仪表盘同一份 / 行被挤出也按 id 现取 / 代费条自注价表 / 切片与文档共用 plan 规则')
}
checkLiveCostUserPriceGuard()

/**
 * 守卫 17（issue #161）：样式表随插件热替换更新。
 *
 * 背景：宿主插件管理器的「更新」默认走热替换——`client-hmr` stat 轮询插件 bundle、文件一变
 * 就推 `rebuilt` 帧，页面在**同一份 document** 里卸载旧 React 树、重新执行新工厂；0.3.0 起
 * loader 不再清理插件自注入的 `<style>`。此前构建预置生成的注入代码是「已有同名标签就
 * 跳过」，而类名哈希只由构建路径决定、与内容无关——新标记被上一版的样式表静默套上
 * （从 ≤1.8.12 热更新到 1.8.15：旧样式表没有 #146 的宽度规则，弹窗退回 380px）。
 *
 * 契约（行为由 tests/issue-161-hot-reload-css.spec.ts 执行**生成出来的代码**钉死；这里守结构）：
 * 1. 注入代码只有一份实现（`cssModuleInitSource`）：同名标签已存在时**内容不同才原地写回**，
 *    不得回退成「存在即跳过」；
 * 2. `load` 钩子必须经由它生成初始化语句——不许在钩子里再手写一段；
 * 3. 行为测试必须在场，且执行的就是这个函数的产物。
 */
function checkHotReloadCssGuard() {
  const source = readFileSync('scripts/clientBundle.ts', 'utf8')
  const P = '样式表随热替换更新'

  // 1：一份实现，且语义是「存在即原地更新」。
  const init = /export function cssModuleInitSource\([\s\S]*?\n}/.exec(source)
  if (init === null) {
    VIOLATIONS.push(`scripts/clientBundle.ts  ${P}：找不到 cssModuleInitSource`)
  } else {
    if (!/if \(existing !== null\) \{/.test(init[0]) || !/if \(existing\.textContent !== css\) existing\.textContent = css;/.test(init[0])) {
      VIOLATIONS.push(`scripts/clientBundle.ts  ${P}：同名标签已存在时必须「内容不同才原地写回」——热替换后新标记要用上新样式表`)
    }
    if (/querySelector\([^\n]*=== null\) \{/.test(init[0])) {
      VIOLATIONS.push(`scripts/clientBundle.ts  ${P}：不得回退成「有同名标签就跳过」（旧守卫，issue #161 的根因）`)
    }
  }

  // 2：load 钩子经由它生成，不手写。
  const load = /async load\(virtualId: string\) \{[\s\S]*?\n      \},/.exec(source)
  if (load === null) {
    VIOLATIONS.push(`scripts/clientBundle.ts  ${P}：找不到 dsh-css-modules-inline 的 load 钩子`)
  } else if (!/cssModuleInitSource\(code\.toString\(\), id, /.test(load[0]) || /document\.createElement/.test(load[0])) {
    VIOLATIONS.push(`scripts/clientBundle.ts  ${P}：load 钩子必须用 cssModuleInitSource 生成初始化语句，不许另写一段注入代码`)
  }

  // 3：行为测试在场，且执行的是这个函数的产物。
  let spec = ''
  try {
    spec = readFileSync('tests/issue-161-hot-reload-css.spec.ts', 'utf8')
  } catch {
    // 读不到 = 文件被删，下面按违规上报，不在这里吞掉。
  }
  if (spec === '' || !/import \{ cssModuleInitSource \} from '\.\.\/scripts\/clientBundle\.ts'/.test(spec) || !/new Function\(cssModuleInitSource\(/.test(spec)) {
    VIOLATIONS.push(`tests/issue-161-hot-reload-css.spec.ts  ${P}：必须执行 cssModuleInitSource 生成的代码来钉住「热替换后样式表更新」`)
  }

  console.log('[lint] 样式表随热替换更新：注入代码只有一份实现 / 同名标签内容不同才原地写回 / load 钩子经由它生成 / 行为测试在场')
}
checkHotReloadCssGuard()

/**
 * 守卫 18（宿主 0.4.0 适配，2026-12-27）：工作区记录只经 workspaceDirectoriesOf 读取。
 *
 * 背景：宿主 0.4.0 起工作区记录**不再自带 `path`**（工作区可配多个本地目录，目录改由默认
 * 环境 `environments.mainDirectory(defaultEnvironmentId)` 给）。此前三处消费方（队列的工作区
 * 清单 / 按路径归组 / 账单的项目归属）各读一遍 `record.path`，在 0.4.0 上一起读空：
 * `task-queue` 的 `workspaces` 为空，已排任务启动即报「workspace is no longer available」。
 *
 * 契约：
 * 1. 归一只有一份实现（`src/workspace-directory.ts` 的 `workspaceDirectoriesOf`），且同时认
 *    两代形状（记录自带 `path` / `defaultEnvironmentId` + `mainDirectory`）；
 * 2. `src/index.ts` 里的工作区消费方都走它——三处在场，且不得再直接读宿主记录
 *    （`registry.list()` / `record.path` / `workspace.path`：各读一遍就是本 bug 的复刻）；
 * 3. 行为测试在场，且覆盖新形状（`defaultEnvironmentId`）；
 * 4. （issue #170）「登记了工作区却解析不出目录」与「没登记工作区」必须分层——正式版
 *    `1.8.17` 在宿主 `0.4.0-rc.1` 上把 22 个工作区全滤掉后，界面说的是「未发现宿主登记的
 *    工作区」，把报告者引去查登录与通道配置；两者的下一步不同（更新插件 / 报告宿主版本
 *    vs 打开一个项目目录）。扫描给出计数、快照在清单为空时带 `unresolvedWorkspaces`、
 *    `queueBlockedKey` 先判它再回落「没登记」、中英文案写明下一步。
 */
function checkWorkspaceDirectoryGuard() {
  const helper = readFileSync('src/workspace-directory.ts', 'utf8')
  const index = readFileSync('src/index.ts', 'utf8')
  const P = '工作区记录只经 workspaceDirectoriesOf'

  // 1：一份实现，认两代形状。
  if (!/export function workspaceDirectoriesOf\(/.test(helper)) {
    VIOLATIONS.push(`src/workspace-directory.ts  ${P}：找不到 workspaceDirectoriesOf`)
  }
  for (const token of ['workspace.path', 'defaultEnvironmentId', 'mainDirectory']) {
    if (!helper.includes(token)) {
      VIOLATIONS.push(`src/workspace-directory.ts  ${P}：必须同时认两代形状（缺 ${token}）`)
    }
  }

  // 2：三处消费方都走它，不直读宿主记录。
  const uses = index.split('workspaceDirectoriesOf(').length - 1
  if (uses < 3) {
    VIOLATIONS.push(`src/index.ts  ${P}：项目归属 / 队列工作区清单 / 按路径归组三处都必须走 workspaceDirectoriesOf（当前 ${uses} 处）`)
  }
  for (const [label, pattern] of [
    ['registry.list()', /registry\??\.list\??\.\(/],
    ['reg.list()', /\breg\.list\(/],
    ['workspace.path', /\bworkspace\.path\b/],
    ['record.path', /\brecord\.path\b/],
  ]) {
    if (pattern.test(index)) {
      VIOLATIONS.push(`src/index.ts  ${P}：不得直接读宿主工作区记录的 ${label}——两代形状的归一只许有一份`)
    }
  }

  // 3：行为测试在场，覆盖新形状。
  let spec = ''
  try {
    spec = readFileSync('tests/workspace-directory.spec.ts', 'utf8')
  } catch {
    // 读不到 = 文件被删，下面按违规上报，不在这里吞掉。
  }
  if (spec === '' || !/import \{[^}]*\bworkspaceDirectoriesOf\b[^}]*\} from '\.\.\/src\/workspace-directory\.ts'/.test(spec) || !spec.includes('defaultEnvironmentId')) {
    VIOLATIONS.push('tests/workspace-directory.spec.ts  工作区记录只经 workspaceDirectoriesOf：行为测试必须在场，且覆盖宿主 0.4.0 的形状（defaultEnvironmentId）')
  }

  // 4：登记了却读不到目录，要与没登记分层（issue #170）。
  const Q = '登记了却读不到目录要与没登记分层'
  if (!/export function scanWorkspaceDirectories\(/.test(helper) || !helper.includes('unresolved += 1')) {
    VIOLATIONS.push(`src/workspace-directory.ts  ${Q}：扫描必须给出解析不出目录的记录数（scanWorkspaceDirectories().unresolved）`)
  }
  if (spec !== '' && (!spec.includes('scanWorkspaceDirectories') || !spec.includes('unresolved'))) {
    VIOLATIONS.push(`tests/workspace-directory.spec.ts  ${Q}：扫描结果的行为测试必须在场`)
  }
  const shared = readFileSync('src/task-queue-shared.ts', 'utf8')
  if (!shared.includes('unresolvedWorkspaces')) {
    VIOLATIONS.push(`src/task-queue-shared.ts  ${Q}：队列快照必须能带 unresolvedWorkspaces`)
  }
  const engine = readFileSync('src/task-queue.ts', 'utf8')
  if (!engine.includes('getUnresolvedWorkspaces') || !engine.includes('unresolvedWorkspaces: unresolved')) {
    VIOLATIONS.push(`src/task-queue.ts  ${Q}：快照在清单为空时要带 unresolvedWorkspaces`)
  }
  // 只在清单为空时才问——正常路径零额外读取。
  if (!/workspaces\.length === 0 \? this\.options\.getUnresolvedWorkspaces\?\.\(\) \?\? 0 : 0/.test(engine)) {
    VIOLATIONS.push(`src/task-queue.ts  ${Q}：只在清单为空时才读解析不出的计数（正常路径零额外读取）`)
  }
  const eligibility = readFileSync('src/client/queue-eligibility.ts', 'utf8')
  const blockedAt = eligibility.indexOf('export function queueBlockedKey(')
  const blockedBody = blockedAt === -1 ? '' : eligibility.slice(blockedAt)
  const unresolvedAt = blockedBody.indexOf("return 'queueWorkspaceUnresolved'")
  const noWorkspaceAt = blockedBody.indexOf("return 'queueNoWorkspace'")
  if (!blockedBody.includes('unresolvedWorkspaces') || unresolvedAt === -1 || !(unresolvedAt < noWorkspaceAt)) {
    VIOLATIONS.push(`src/client/queue-eligibility.ts  ${Q}：工作区为空时先判「登记了却读不到」（queueWorkspaceUnresolved），再回落「没登记」（queueNoWorkspace）——面板与会话入队共用这一份`)
  }
  const locales = readFileSync('src/client/locales.ts', 'utf8')
  const localeLines = locales.split('\n').filter(line => line.includes("'queueWorkspaceUnresolved':"))
  if (localeLines.length < 2 || !localeLines.some(line => line.includes('更新') && line.includes('issue')) || !localeLines.some(line => line.includes('Update the plugin'))) {
    VIOLATIONS.push(`src/client/locales.ts  ${Q}：中英两份文案都要在，且写明下一步（更新插件 / 报告宿主版本）`)
  }
  if (!index.includes('getUnresolvedWorkspaces: unresolvedWorkspaces') || !index.includes("scanWorkspaceDirectories(ctx.get('workspaceRegistry')")) {
    VIOLATIONS.push(`src/index.ts  ${Q}：队列引擎必须接上 unresolvedWorkspaces（经 scanWorkspaceDirectories，不另读宿主记录）`)
  }

  console.log('[lint] 工作区记录只经 workspaceDirectoriesOf：一份归一实现（两代形状）/ 三处消费方都走它 / 不直读宿主记录 / 行为测试在场 / 登记了却读不到目录要与没登记分层')
}
checkWorkspaceDirectoryGuard()

/**
 * 守卫 19（PR #159 合并后由 CI 暴露，2026-12-28）：订阅折算的探针按宿主时区取当天起点。
 *
 * 背景：`dayProbeMs` 原先自己用 `new Date(day + 'T00:00:00')` 取「当天起点」——不带偏移的
 * 日期时间串按**浏览器本地时区**解析，而日键属于宿主时区。浏览器与宿主不在同一时区
 * （远程访问）时探针落到别的日子，旧快照里没有逐调用档位明细的格子，峰谷拆分与折算额
 * 随浏览器时区变（`1.8.17-alpha.2`）。同一批用例按本机时区造时刻，CI（UTC）红 1 条。
 *
 * 契约：
 * 1. `dayProbeMs` 只认调用方给的起点，自己不解析日期串；
 * 2. 起点只有两个来源：宿主时区的日键走 `period.ts` 的 `billingDayStartMs(zone, day)`，
 *    本机时区的日键（服务端账本补价）走 `localDayStartMs(day)`；
 * 3. `pricePlanCell` 的探针参数必填（没有「默认按浏览器时区」），每个调用都带探针；
 * 4. 行为测试在场（跨时区宿主的探针落点与旧格子的精度），用例不按本机时区造峰谷时刻。
 */
function checkDayProbeZoneGuard() {
  const pricing = readFileSync('src/client/pricing.ts', 'utf8')
  const plan = readFileSync('src/client/domain/plan-benchmark.ts', 'utf8')
  const ledger = readFileSync('src/peak-ledger.ts', 'utf8')
  const P = '折算探针按宿主时区'

  // 1：dayProbeMs 自己不解析日期串。
  const probeAt = pricing.indexOf('export function dayProbeMs(')
  const probeFn = probeAt < 0 ? '' : pricing.slice(probeAt)
  const probeBody = probeFn.slice(0, probeFn.indexOf('\n}\n'))
  if (!probeFn.startsWith('export function dayProbeMs(dayStartMs: number, beijingHour: number)')) {
    VIOLATIONS.push(`src/client/pricing.ts  ${P}：dayProbeMs 的第一个参数必须是日键所属时区的当天起点 dayStartMs`)
  }
  if (probeBody.includes('new Date(') || probeBody.includes('Date.parse(')) {
    VIOLATIONS.push(`src/client/pricing.ts  ${P}：dayProbeMs 不得自己解析日期串取起点（不带偏移的日期时间串按浏览器本地时区解析）`)
  }
  if (!pricing.includes('export function localDayStartMs(day: string): number')) {
    VIOLATIONS.push(`src/client/pricing.ts  ${P}：本机时区日键的起点必须经 localDayStartMs`)
  }

  // 2：起点来源——账本补价走本机时区；浏览器侧只有 dayProbeOf 一处碰 dayProbeMs，且按宿主时区。
  if (!ledger.includes('dayProbeMs(localDayStartMs(day), hour)')) {
    VIOLATIONS.push(`src/peak-ledger.ts  ${P}：账本补价的探针起点必须取本机时区的当天 00:00（localDayStartMs）`)
  }
  const browserSide = plan.split('dayProbeMs(').length - 1
  if (browserSide !== 1 || !plan.includes('dayProbeMs(start, beijingHour)') || !plan.includes('start = billingDayStartMs(zone, day)')) {
    VIOLATIONS.push(`src/client/domain/plan-benchmark.ts  ${P}：浏览器侧只许 dayProbeOf 一处调用 dayProbeMs，且起点必须是 billingDayStartMs(zone, day)（当前 ${browserSide} 处）`)
  }
  for (const file of walk('src/client')) {
    if (file === join('src', 'client', 'domain', 'period.ts') || file === join('src', 'client', 'pricing.ts')) continue
    if (/new Date\((?:day\b|`\$\{day\})/.test(readFileSync(file, 'utf8'))) {
      VIOLATIONS.push(`${file}  ${P}：不得用 new Date(day…) 按浏览器本地时区解释宿主的日键，起点走 billingDayStartMs`)
    }
  }

  // 3：pricePlanCell 的探针必填，每个调用都带探针。
  const signature = plan.slice(plan.indexOf('export function pricePlanCell('), plan.indexOf('export function pricePlanCell(') + 400)
  if (!signature.includes('probe: DayProbe,\n): PlanCostBreakdown {')) {
    VIOLATIONS.push(`src/client/domain/plan-benchmark.ts  ${P}：pricePlanCell 的 probe 参数必须必填——缺省只能按浏览器本地时区取起点`)
  }
  if (!plan.includes('const probe = dayProbeOf(stats.timezone)') || !plan.includes('pricePlanCell(turn.model, syntheticCell, day, prefs.benchmark, dayProbeOf(stats.timezone))')) {
    VIOLATIONS.push(`src/client/domain/plan-benchmark.ts  ${P}：summarizePlanEstimates 与 pricePlanTurn 必须把 dayProbeOf(stats.timezone) 传给 pricePlanCell`)
  }
  const callLines = plan.split('\n').filter((line) => line.includes('pricePlanCell(') && !line.includes('export function pricePlanCell('))
  const bare = callLines.filter((line) => !/,\s*(?:probe|dayProbeOf\(stats\.timezone\))\)$/.test(line.trim()))
  if (callLines.length < 3 || bare.length > 0) {
    VIOLATIONS.push(`src/client/domain/plan-benchmark.ts  ${P}：pricePlanCell 的每个调用都必须带探针（${callLines.length} 处调用，${bare.length} 处没带）`)
  }

  // 4：行为测试在场。
  let spec = ''
  let periodSpec = ''
  try {
    spec = readFileSync('tests/plan-benchmark.spec.ts', 'utf8')
    periodSpec = readFileSync('tests/period.spec.ts', 'utf8')
  } catch {
    // 读不到 = 文件被删，下面按违规上报，不在这里吞掉。
  }
  if (!spec.includes('prices a legacy cell by the host day, not by the browser day') || !spec.includes("dayProbeOf(NEW_YORK)('2026-12-15', 10)")) {
    VIOLATIONS.push('tests/plan-benchmark.spec.ts  折算探针按宿主时区：行为测试必须在场（跨时区宿主的探针落点 + 旧格子的精度）')
  }
  if (/new Date\(20\d\d, \d+, \d+, (10|20), 0, 0\)/.test(spec)) {
    VIOLATIONS.push('tests/plan-benchmark.spec.ts  折算探针按宿主时区：峰谷时刻不得用 new Date(年, 月, 日, 时) 造（按本机时区解释，CI 是 UTC）——写显式 +08:00 的绝对时刻')
  }
  if (!periodSpec.includes("billingDayStartMs({ name: 'America/New_York'") || !periodSpec.includes("billingDayStartMs({ name: 'Europe/London'")) {
    VIOLATIONS.push('tests/period.spec.ts  折算探针按宿主时区：billingDayStartMs 的行为测试必须在场，覆盖跨时区与夏令时')
  }

  console.log(`[lint] ${P}：dayProbeMs 不自己解析日期串 / 起点经 billingDayStartMs 或 localDayStartMs / pricePlanCell 探针必填且每个调用都带 / 行为测试在场`)
}
checkDayProbeZoneGuard()

/**
 * 守卫 20（issue #172，2026-12-30）：会话明细清理与「清理后从总额扣除」。
 *
 * 契约：
 * 1. 聚合层按清理名单隐藏明细行；开关为真时整条折叠不进任何总额桶（continue 跳过）；
 * 2. 「从总额扣除」缺省关：清理文档空态是 false、损坏回退也保持 false；
 * 3. 清理名单变化（revision）必须让聚合 TTL 缓存失效，改完马上重算；
 * 4. 路由声明匿名准入 + 回环守卫，POST 写操作额外校验回环来源与 JSON 类型；
 * 5. 装配器真的接线（聚合器 resolveHiddenSessions + 路由注册），客户端真的调 API；
 * 6. 行为测试在场（隐藏/扣除/TTL/开关默认关）。
 */
function checkSessionCleanupGuard() {
  const agg = readFileSync('src/aggregate.ts', 'utf8')
  const store = readFileSync('src/hidden-sessions-store.ts', 'utf8')
  const route = readFileSync('src/routes/session-cleanup.ts', 'utf8')
  const index = readFileSync('src/index.ts', 'utf8')
  const ui = readFileSync('src/client/UsageBilling.tsx', 'utf8')
  const P = '会话明细清理'

  // 1：聚合层隐藏 / 扣除 / 不计总额。
  if (!agg.includes('const hidden = hiddenIds?.has(sessionId) === true')
    || !agg.includes('if (hidden && hideFromTotals) continue')
    || !agg.includes('if (!hidden && fold.total.calls > 0)')) {
    VIOLATIONS.push(`src/aggregate.ts  ${P}：清理名单必须隐藏会话行；开启从总额扣除时整条折叠跳过所有总额桶`)
  }
  // 2：缺省关（空文档与损坏回退都是 false）。
  if (!store.includes('excludeFromTotals: false') || !store.includes('excludeFromTotals: parsed.excludeFromTotals === true')) {
    VIOLATIONS.push(`src/hidden-sessions-store.ts  ${P}：「从总额扣除」必须缺省关，损坏文件回退也不得默认开启`)
  }
  // 3：revision 变化让 TTL 缓存失效。
  if (!agg.includes('lastDocHiddenRevision === hiddenRevision') || !agg.includes('lastDocHiddenRevision = hiddenState?.revision ?? 0')) {
    VIOLATIONS.push(`src/aggregate.ts  ${P}：清理名单 revision 变化必须让聚合 TTL 缓存失效`)
  }
  // 4：路由准入与写操作守卫。
  if (!route.includes('...ANONYMOUS_ROUTE_AUTH') || !route.includes('guardLoopback(req, res, deps.trustedHosts)')
    || !route.includes('isLoopbackOrigin(req.headers.origin, deps.trustedHosts)')) {
    VIOLATIONS.push(`src/routes/session-cleanup.ts  ${P}：路由必须声明匿名准入 + 回环守卫，POST 必须校验回环来源`)
  }
  // 5：接线 + 客户端调用。
  if (!index.includes('resolveHiddenSessions: () => hiddenSessions.snapshot()') || !index.includes('registerSessionCleanupRoute(ctx,')) {
    VIOLATIONS.push(`src/index.ts  ${P}：聚合器必须接 resolveHiddenSessions，并注册会话清理路由`)
  }
  for (const needle of ['loadSessionCleanup', 'saveSessionCleanup', "action: 'hide'", "action: 'clearAll'", "action: 'setExcludeFromTotals'", "action: 'restore'"]) {
    if (!ui.includes(needle)) {
      VIOLATIONS.push(`src/client/UsageBilling.tsx  ${P}：会话明细必须真的调用清理接口（缺 ${needle}）`)
    }
  }
  // 6：行为测试在场。
  let spec = ''
  try { spec = readFileSync('tests/issue-172-session-cleanup.spec.ts', 'utf8') } catch {}
  for (const needle of ['hide-only removes the session row without touching any total', 'deduct mode removes the session from every aggregate bucket', 'revision change invalidates the TTL cache']) {
    if (!spec.includes(needle)) {
      VIOLATIONS.push('tests/issue-172-session-cleanup.spec.ts  ' + P + '：行为测试必须在场（隐藏不扣总额 / 扣除 / TTL 失效）')
      break
    }
  }

  console.log(`[lint] ${P}：明细行隐藏与从总额扣除同口径 / 开关缺省关 / revision 失效缓存 / 路由回环守卫 / 装配与客户端接线 / 行为测试在场`)
}
checkSessionCleanupGuard()

if (VIOLATIONS.length > 0) {
  console.error(`[lint] ${VIOLATIONS.length} 项纪律违规：`)
  for (const v of VIOLATIONS) console.error(`  ${v}`)
  process.exit(1)
}
console.log('[lint] 纪律守卫全绿（类型 / 日志 / 空 catch 注释 / CSS parity / 令牌 parity / 字体纪律 / 面板压缩防线 / 费率表 sticky 表头 / 座位浮层 portal / 全局属性与动效作用域 / 通道名可读 / 座位字体 / 侧栏形态四档 / 低谷队列按来源判档 / 中转站额度排除项 / 即时代费条按自定义价重估 / 样式表随热替换更新 / 工作区记录只经 workspaceDirectoriesOf / 折算探针按宿主时区 / 会话明细清理）')
