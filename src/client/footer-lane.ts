/**
 * 侧栏 footer 同槽占位测量（社区约定 §20.4 / §25「卡片型占用者」）。
 *
 * 背景：宿主的 `sidebar.footer.action` 是一个**无 wrap 的横向 flex 行**
 * （`.footerActions{display:flex}`，无 gap/padding）。本插件的触发卡是**宽卡**
 * （`width:100%`），同槽有别的插件时会把它们推到面板右边界之外——用户看到的
 * 现象是「别的插件像没加载」（社区 issue #237）。纵向栈（手机端侧栏浮层）
 * 下宽卡则会把同列的其它入口挤到下方（§25.6）。
 *
 * 宿主**不**向占位者暴露同槽邻居信息：owner props 只有 `{ wide }`，register
 * 选项里也没有「占用者」字段（对比 `sidebar.panellist.actions` 才带 entries）。
 * 因此按社区约定 §20.4 的测量算法从 DOM 反推：
 * - 向上找到「真正的行」：跳过 `display:contents` 的槽位外壳；
 * - 数同排的可见占位者（展开 display:contents 的子项，排除自己与不可见元素）；
 * - 读行的 `flex-direction`（`column` = 纵向栈）。
 *
 * 判定分四档（issue #148；前两档沿用社区约定 §25 方案 A）：
 * - `full`（用户显式选择）：**无条件宽卡**，不做邻居 / 容量判断——用户的显式
 *   意图优先于自动收窄；代价（同槽邻居被挤压）由触发卡悬停提示写明；
 * - `compact`：无条件 36×36 图标钮；
 * - `auto`（默认）：按**座位容量**决定（社区约定 §20 的容量公式）——横向行用
 *   「行宽 − 容器内边距 − 邻居占位」算出留给宽卡的空间，放得下出宽卡、放不下
 *   收成图标钮；纵向座位仍按 §25.6：「整行宽座」保留宽卡，窄竖条收成图标钮
 *   （issue #140）。
 *
 * 宽度测不到时（未布局 / 座位不可见）**fail-closed 先收窄**，等 `ResizeObserver`
 * 拿到真实尺寸再切回宽卡——宁可短暂多一个图标钮，也不要先把邻居挤出面板。
 *
 * 本模块只做测量与判定，不碰宿主容器（不得注入 `flex-wrap` /
 * `flex-direction` / `order`，见 §25 硬规则 2）。
 */

import type { BillingCardMode } from './usage-billing-settings.ts'

/**
 * 宽卡仍能显示主金额的最小座位宽度（= 卡面 `≤140px` 档容器查询的断点：
 * 窄于此只剩仪表图标）。窄于此的座位放不下宽卡，纵向时按 §25.6 收成图标钮。
 */
const CARD_MIN_READABLE_WIDTH = 140

/**
 * 宽卡「放得下」的最小宽度：卡面在 `≤140px` 时容器查询只剩仪表图标，所以卡宽
 * 必须**严格大于** 140px 才算放得下（141 取严格大于，与容器查询断点对齐）。
 */
const CARD_MIN_FIT_WIDTH = 141

/** 座位行容器的左右内边距（容量公式里的固定开销）。 */
const ROW_PADDING = 16

/** 同槽每个邻居占用的宽度（社区约定 §20 的容量公式：占位 112px + 间距 4px）。 */
const NEIGHBOR_SLOT_WIDTH = 112
const NEIGHBOR_GAP = 4

/** 同槽占位事实。 */
export interface FooterLaneFacts {
  /** 真正的行容器（最近的 flex 祖先）；找不到时为 null（此时没有横向挤占问题）。 */
  row: HTMLElement | null
  /** 行是纵向列（手机端侧栏浮层 / 皮肤改写的竖座）而非横向行。 */
  stacked: boolean
  /**
   * 纵向座位是「整行宽座」：客人被拉满整行宽度（`align-items` 拉伸）且座位
   * 放得下宽卡。第三方皮肤（如 dsh-islands-ui 的工作区底部宽座）这样声明
   * 「这里要放得下宽插件」；手机端的窄竖条不是（issue #140 现象二）。
   */
  wideSeat: boolean
  /** 同行可见占位者数量（不含自己）。 */
  neighbors: number
}

/** 触发卡形态：宽卡（独占一行）/ 图标钮（与邻居共存）。 */
export type TriggerForm = 'card' | 'icon'

/** 观察句柄。 */
export interface FooterLaneWatch {
  /** 停止观察。 */
  dispose(): void
}

/**
 * 向上找「真正的行」：**只认 flex 容器**（宿主的 `.footerActions` 是 flex，
 * 手机端侧栏是同一条 flex 列），并跳过 `display:contents` 的槽位外壳
 * （外壳的 `clientWidth` 恒为 0，不能用来测量）。
 *
 * 刻意不把「多子项的普通包裹层」当行：本插件自己也可能在同一容器里渲染出
 * 多个元素（宽卡 + 装饰孔位），那种容器不是宿主的 footer 行，把它当行会把
 * 自家元素数成「邻居」，宽卡无缘无故收成图标钮。认不到行时按宽卡处理
 * （= 旧行为），宁可少收窄也不误收窄。
 */
function findFooterRow(self: HTMLElement): HTMLElement | null {
  let row: HTMLElement | null = self
  while (row !== null && row.parentElement !== null) {
    const parent: HTMLElement = row.parentElement
    // body/documentElement 不是 footer 行：把它们当行会把页面上的任意元素
    // 数成「邻居」（测试容器、别的面板内容），导致宽卡无缘无故收成图标钮。
    if (parent === document.body || parent === document.documentElement) return null
    const style = getComputedStyle(parent)
    if (style.display !== 'contents' && style.display.includes('flex')) return parent
    row = parent
  }
  return null
}

/**
 * 数同排的可见占位者：展开 `display:contents` 的子项，排除自己所在的子树
 * 与不可见元素（`display:none` / `visibility:hidden` / 脱离布局的
 * `position:absolute|fixed` / 零尺寸）。
 *
 * **剪枝顺序要紧**（issue #140 根因一）：宿主把每个槽位渲染成**一个**
 * `display:contents` 锚点，锚点里装着该槽的**所有**占用者。若在展开
 * `display:contents` 之前就按 `contains(self)` 剪枝，命中的是那个锚点，
 * 整棵子树（含同槽邻居）被一起剪掉 → 邻居数恒为 0 → 横向行永远判成
 * 「独占一行」，宽卡把邻居挤出面板（社区 issue #237 的老现象）。
 * 所以先展开 contents，再在真实盒子上剪枝。
 *
 * 零尺寸判据只在**有布局**时生效（`row.clientWidth > 0`）：jsdom 不做布局，
 * 所有 rect 都是 0，照字面执行会把邻居全判成不可见。
 */
function countNeighbors(row: HTMLElement, self: HTMLElement): number {
  const hasLayout = row.clientWidth > 0
  let count = 0
  const visit = (el: Element): void => {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return
    if (style.position === 'absolute' || style.position === 'fixed') return
    // display:contents 的槽位锚点不是盒子：展开它的子项再判断。
    if (style.display === 'contents') {
      for (const child of Array.from(el.children)) visit(child)
      return
    }
    // 自己所在的子树整棵跳过（自己不是「邻居」）。
    if (el.contains(self)) return
    if (hasLayout) {
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
    }
    count += 1
  }
  for (const child of Array.from(row.children)) visit(child)
  return count
}

/**
 * 纵向座位是不是「整行宽座」：客人被拉满整行宽度（`align-items` 拉伸），
 * 且座位宽度放得下宽卡的可读宽度。
 *
 * 判据取「座位把客人拉满整行」而不是「座位有多宽」：手机抽屉（宽 340px）
 * 比皮肤宽座（≈260px）更宽，用宽度分不开两者；拉伸才是宽座的签名——窄竖条
 * 排的是 36px 图标钮，不会拉伸（拉伸会把图标钮拉成整行宽，反而破相）。
 * 宽度测不到时（未布局 / 隐藏）不误降级：宁可在宽座上多留一张卡，也不把
 * 明明放得下的座位收成图标钮。
 */
function isWideSeat(row: HTMLElement, style: CSSStyleDeclaration): boolean {
  const align = style.alignItems
  const stretches = align === '' || align === 'normal' || align === 'stretch'
  if (!stretches) return false
  const width = row.clientWidth
  if (width === 0) return true
  return width >= CARD_MIN_READABLE_WIDTH
}

/**
 * 测量同槽占位事实。
 * @param self - 本插件在行内的元素（触发卡外壳）。
 * @returns 行容器 / 是否纵向栈 / 是否宽座 / 邻居数量。
 */
export function measureFooterLane(self: HTMLElement): FooterLaneFacts {
  const row = findFooterRow(self)
  if (row === null) return { row: null, stacked: false, wideSeat: false, neighbors: 0 }
  const style = getComputedStyle(row)
  const stacked = style.flexDirection === 'column' || style.flexDirection === 'column-reverse'
  return { row, stacked, wideSeat: stacked && isWideSeat(row, style), neighbors: countNeighbors(row, self) }
}

/**
 * 横向座位放不放得下宽卡（社区约定 §20 的容量公式）。
 *
 * `available = 行宽 − 容器内边距 − 邻居数 × (占位 112 + 间距 4)`，
 * `available ≥ 141` 才放得下宽卡（卡面在 ≤140px 时只剩仪表图标）。
 * 等价于「行宽 ≥ 157 + 邻居数 × 116」：0 邻居 → 157px、1 邻居 → 273px、
 * 2 邻居 → 389px、3 邻居 → 505px。
 *
 * 宽度测不到（未布局 / 座位不可见）时 **fail-closed 返回 false**：宁可先收成
 * 图标钮，也不要先把邻居挤出面板；`ResizeObserver` 拿到真实尺寸后会重算并切回。
 * 刻意不用 `offsetParent` 判可见性——`position:fixed` 的行 `offsetParent` 为
 * null，但它是**有**布局盒的（宽度可测），不该被误判成测不到。
 *
 * @param facts - 同槽占位事实。
 * @returns 放得下宽卡返回 true。
 */
export function fitsWideCard(facts: FooterLaneFacts): boolean {
  const row = facts.row
  if (row === null) return true
  const width = row.getBoundingClientRect().width
  if (!width) return false
  const available = width - ROW_PADDING - facts.neighbors * (NEIGHBOR_SLOT_WIDTH + NEIGHBOR_GAP)
  return available >= CARD_MIN_FIT_WIDTH
}

/**
 * 由占位事实 + 用户选择的形态档判定触发卡形态。
 *
 * - `full`：**无条件宽卡**——用户的显式意图优先于自动收窄（issue #148）；
 *   代价（同槽邻居被挤压）由调用方用 `facts.neighbors` 写进悬停提示；
 * - `compact`：无条件图标钮；
 * - `auto`（默认）：按座位容量判断——横向行用 §20 容量公式，纵向座位沿用
 *   §25.6（「整行宽座」保留宽卡，窄竖条收成图标钮）；
 * - `hidden`：入口整体不渲染，形态判定无意义（调用方提前返回 null），这里按
 *   `auto` 处理。
 *
 * @param facts - 同槽占位事实。
 * @param mode - 侧栏入口形态档。
 * @returns `icon` = 收成 36×36 图标钮；`card` = 保持宽卡。
 */
export function resolveTriggerForm(facts: FooterLaneFacts, mode: BillingCardMode): TriggerForm {
  // 用户显式选的形态优先：强制宽卡不做任何邻居 / 容量判断。
  if (mode === 'full') return 'card'
  if (mode === 'compact') return 'icon'
  // 测不到行：没有行就没有横向挤占问题，保持宽卡（与旧行为一致）。
  if (facts.row === null) return 'card'
  // 纵向座位（手机端侧栏浮层 / 皮肤改写的竖座）：宽卡占满整行会把同列的
  // 其它入口挤到下方（§25.6）。但**整行宽座**（皮肤显式声明要放得下宽插件）
  // 放得下宽卡，收窄只会白丢信息（issue #140 现象二）——只有放不下的窄座
  // 才按 §25.6 收成图标钮。
  if (facts.stacked) return facts.wideSeat ? 'card' : 'icon'
  // 横向行：按容量公式决定放不放得下宽卡。
  return fitsWideCard(facts) ? 'card' : 'icon'
}

/** 同槽占位状态：形态 + 邻居数（邻居数用于「强制宽卡挤压了几个」的提示）。 */
export interface FooterLaneState {
  /** 触发卡形态（宽卡 / 图标钮）。 */
  form: TriggerForm
  /** 同行可见占位者数量（不含自己）。 */
  neighbors: number
}

/**
 * 观察同槽占位变化，形态变化时回调。
 *
 * 三路触发源缺一不可（§20.4）：`ResizeObserver`（侧栏拖拽改宽 / 折叠）、
 * `MutationObserver`（邻居插件注册、卸载、隐藏）、`window` `resize`。
 * 只在**形态真的变了**时回调，避免自触发成环。
 *
 * @param self - 本插件在行内的元素。
 * @param mode - 侧栏入口形态档（`full` / `compact` 会在判定里直接短路）。
 * @param onState - 形态 / 邻居数变化回调。
 * @returns 观察句柄。
 */
export function watchFooterLane(self: HTMLElement, mode: BillingCardMode, onState: (state: FooterLaneState) => void): FooterLaneWatch {
  let last: string | undefined
  const report = (): void => {
    const facts = measureFooterLane(self)
    const form = resolveTriggerForm(facts, mode)
    // 邻居数也进比较键：形态不变但邻居数变了（有人来 / 走了），挤压提示要跟着变。
    const key = `${form}:${facts.neighbors}`
    if (key === last) return
    last = key
    onState({ form, neighbors: facts.neighbors })
  }
  const row = findFooterRow(self)
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => report()) : undefined
  const mutation = typeof MutationObserver === 'function' ? new MutationObserver(() => report()) : undefined
  resize?.observe(self)
  if (row !== null) {
    resize?.observe(row)
    mutation?.observe(row, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
    })
  }
  window.addEventListener('resize', report)
  report()
  return {
    dispose(): void {
      resize?.disconnect()
      mutation?.disconnect()
      window.removeEventListener('resize', report)
    },
  }
}
