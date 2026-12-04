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
import type { BillingCardMode } from './usage-billing-settings.ts';
/** 同槽占位事实。 */
export interface FooterLaneFacts {
    /** 真正的行容器（最近的 flex 祖先）；找不到时为 null（此时没有横向挤占问题）。 */
    row: HTMLElement | null;
    /** 行是纵向列（手机端侧栏浮层 / 皮肤改写的竖座）而非横向行。 */
    stacked: boolean;
    /**
     * 纵向座位是「整行宽座」：客人被拉满整行宽度（`align-items` 拉伸）且座位
     * 放得下宽卡。第三方皮肤（如 dsh-islands-ui 的工作区底部宽座）这样声明
     * 「这里要放得下宽插件」；手机端的窄竖条不是（issue #140 现象二）。
     */
    wideSeat: boolean;
    /** 同行可见占位者数量（不含自己）。 */
    neighbors: number;
}
/** 触发卡形态：宽卡（独占一行）/ 图标钮（与邻居共存）。 */
export type TriggerForm = 'card' | 'icon';
/** 观察句柄。 */
export interface FooterLaneWatch {
    /** 停止观察。 */
    dispose(): void;
}
/**
 * 测量同槽占位事实。
 * @param self - 本插件在行内的元素（触发卡外壳）。
 * @returns 行容器 / 是否纵向栈 / 是否宽座 / 邻居数量。
 */
export declare function measureFooterLane(self: HTMLElement): FooterLaneFacts;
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
export declare function fitsWideCard(facts: FooterLaneFacts): boolean;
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
export declare function resolveTriggerForm(facts: FooterLaneFacts, mode: BillingCardMode): TriggerForm;
/** 同槽占位状态：形态 + 邻居数（邻居数用于「强制宽卡挤压了几个」的提示）。 */
export interface FooterLaneState {
    /** 触发卡形态（宽卡 / 图标钮）。 */
    form: TriggerForm;
    /** 同行可见占位者数量（不含自己）。 */
    neighbors: number;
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
export declare function watchFooterLane(self: HTMLElement, mode: BillingCardMode, onState: (state: FooterLaneState) => void): FooterLaneWatch;
//# sourceMappingURL=footer-lane.d.ts.map