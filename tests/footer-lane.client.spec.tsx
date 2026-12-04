// @vitest-environment jsdom
/**
 * 侧栏 footer 同槽占位（社区约定 §20.4 / §25「卡片型占用者」方案 A + issue #148 的四档）。
 *
 * 宿主不向占位者暴露同槽邻居信息，占位事实只能从 DOM 反推。本剧本锁五件事：
 * 1) 测量：数出同排的可见占位者（**展开 display:contents 的槽位锚点**、
 *    排除隐藏项与自己的子树）；
 * 2) 判定四档：`full` 无条件宽卡、`compact` 无条件图标钮、`auto` 按座位容量
 *    （社区约定 §20 的容量公式：行宽 − 内边距 − 邻居占位 ≥ 141px 才放得下宽卡）、
 *    `hidden` 入口不渲染；
 * 3) 纵向座位沿用 §25.6：窄竖条 → 图标钮、整行宽座 → 宽卡；
 * 4) 组件：容量不足时触发卡真的收成 36×36 图标钮（不再 width:100%，否则把
 *    邻居推出面板外——用户看到的「别的插件像没加载」）；
 * 5) 回归（issue #140）：夹具按**宿主真实结构**建——每个槽位只有一个
 *    `display:contents` 锚点，锚点里装着该槽的所有占用者。
 *
 * jsdom 不做布局：座位宽度（clientWidth / getBoundingClientRect）一律手工喂，
 * 否则容量判定会走「测不到 → fail-closed 收窄」分支。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { measureFooterLane, resolveTriggerForm } from '../src/client/footer-lane.ts'
import { UsageBilling } from '../src/client/UsageBilling.tsx'
import { notifiedKeys } from '../src/client/domain/notify.ts'
import { createBillingBudgetStore } from '../src/client/budget-store.ts'
import { bindSnapshotSelector } from './bind-snapshot-selector'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = (key: string): string => (zh as Record<string, string>)[key] ?? key

/** 复刻宿主侧栏 footer 结构：`.footerActions` 是 flex 行。 */
function buildRow(direction: 'row' | 'column' = 'row'): HTMLDivElement {
  const row = document.createElement('div')
  row.style.display = 'flex'
  if (direction === 'column') row.style.flexDirection = 'column'
  return row
}

/**
 * 宿主把每个槽位渲染成**一个** `display:contents` 锚点，锚点里装着该槽的
 * 所有占用者（`scoped-slots.tsx` 的 `ANCHOR_STYLE` + `SlotOutlet`）。
 * 「每个占用者一个锚点」是错的，那正是 issue #140 里测不出来的原因。
 */
function intoSlot(row: HTMLElement, ...guests: HTMLElement[]): HTMLDivElement {
  const anchor = document.createElement('div')
  anchor.style.display = 'contents'
  for (const guest of guests) anchor.appendChild(guest)
  row.appendChild(anchor)
  return anchor
}

/** jsdom 不做布局：座位宽度得手工喂。 */
function setSeatWidth(row: HTMLElement, width: number): void {
  Object.defineProperty(row, 'clientWidth', { value: width, configurable: true })
}

/**
 * 容量判定读的是 `getBoundingClientRect().width`（border-box），jsdom 里恒为 0
 * → 会走「测不到 → fail-closed 收窄」。所以行与占位者的盒子宽度都要手工喂。
 */
function setBoxWidth(el: HTMLElement, width: number, height = 40): void {
  el.getBoundingClientRect = (): DOMRect => ({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }) as DOMRect
}

/** 构造「行 + 若干邻居」的宿主结构，并喂好几何。 */
function buildLane(options: { width: number; neighbors?: number; direction?: 'row' | 'column'; alignItems?: string }): {
  row: HTMLDivElement
  self: HTMLElement
  neighbors: HTMLElement[]
} {
  const row = buildRow(options.direction ?? 'row')
  if (options.alignItems !== undefined) row.style.alignItems = options.alignItems
  setSeatWidth(row, options.width)
  setBoxWidth(row, options.width)
  const self = document.createElement('span')
  const neighbors: HTMLElement[] = []
  for (let i = 0; i < (options.neighbors ?? 0); i += 1) {
    const guest = document.createElement('button')
    setBoxWidth(guest, 112)
    neighbors.push(guest)
  }
  intoSlot(row, ...neighbors, self)
  document.body.appendChild(row)
  return { row, self, neighbors }
}

describe('footer-lane 测量与判定', () => {
  it('独占一行时没有邻居，auto 档按容量判定为宽卡', () => {
    const { row, self } = buildLane({ width: 280 })
    const facts = measureFooterLane(self)
    expect(facts.row).toBe(row)
    expect(facts.stacked).toBe(false)
    expect(facts.neighbors).toBe(0)
    // 280 − 16 − 0 = 264 ≥ 141 → 放得下宽卡
    expect(resolveTriggerForm(facts, 'auto')).toBe('card')
  })

  it('同一槽位锚点里有邻居时按容量判定（宿主真实结构，issue #140 根因一）', () => {
    // 宿主真实 DOM：.footerActions > div[data-slot] > (邻居, 自己)
    const row = buildRow()
    const self = document.createElement('span')
    const sibling = document.createElement('button')
    intoSlot(row, sibling, self)
    document.body.appendChild(row)

    const facts = measureFooterLane(self)
    expect(facts.neighbors).toBe(1)
    // 未喂几何 → 测不到宽度 → fail-closed 收窄（等 ResizeObserver 拿到尺寸再切回）
    expect(resolveTriggerForm(facts, 'auto')).toBe('icon')
  })

  it('邻居被隐藏（display:none）时不算占位，按容量回到宽卡', () => {
    const row = buildRow()
    setSeatWidth(row, 280)
    setBoxWidth(row, 280)
    const self = document.createElement('span')
    const sibling = document.createElement('button')
    sibling.style.display = 'none'
    intoSlot(row, sibling, self)
    document.body.appendChild(row)

    expect(resolveTriggerForm(measureFooterLane(self), 'auto')).toBe('card')
  })

  it('纵向窄座（客人按内容排、不拉伸）即便没有邻居也收成图标钮（§25.6）', () => {
    const { row, self } = buildLane({ width: 120, direction: 'column', alignItems: 'center' })

    const facts = measureFooterLane(self)
    expect(facts.stacked).toBe(true)
    expect(facts.wideSeat).toBe(false)
    expect(resolveTriggerForm(facts, 'auto')).toBe('icon')
  })

  it('纵向宽座（客人拉满整行、座位放得下宽卡）保留宽卡（issue #140 现象二）', () => {
    // 第三方皮肤（如 dsh-islands-ui）把 footer 座位改成整行宽座：客人被拉满
    // 整行宽度，宽卡放得下 —— 这时收窄只会白丢信息。
    const { row, self } = buildLane({ width: 264, direction: 'column', alignItems: 'stretch' })

    const facts = measureFooterLane(self)
    expect(facts.stacked).toBe(true)
    expect(facts.wideSeat).toBe(true)
    expect(resolveTriggerForm(facts, 'auto')).toBe('card')
  })

  it('纵向座位再宽也放不下宽卡时仍然收成图标钮', () => {
    const { self } = buildLane({ width: 100, direction: 'column', alignItems: 'stretch' })

    expect(resolveTriggerForm(measureFooterLane(self), 'auto')).toBe('icon')
  })

  it('测不到行时保守按宽卡（没有行就没有横向挤占问题）', () => {
    // 脱离文档的普通包裹层：向上没有 flex 行，也不是 body。
    const detached = document.createElement('div')
    const self = document.createElement('span')
    detached.appendChild(self)

    const facts = measureFooterLane(self)
    expect(facts.row).toBeNull()
    expect(resolveTriggerForm(facts, 'auto')).toBe('card')
  })

  it('body 不是 footer 行：页面上的其它元素不会被数成邻居', () => {
    const self = document.createElement('span')
    document.body.appendChild(self)
    const other = document.createElement('div')
    document.body.appendChild(other)

    expect(measureFooterLane(self).row).toBeNull()
  })
})

describe('四档形态（issue #148）', () => {
  it('auto 档按容量公式判定：行宽 ≥ 157 + 邻居数 × 116 才放得下宽卡', () => {
    // 0 邻居 → 需 157px
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 157 }).self), 'auto')).toBe('card')
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 156 }).self), 'auto')).toBe('icon')
    // 1 邻居 → 需 273px（272 放不下、273 刚好放下）
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 273, neighbors: 1 }).self), 'auto')).toBe('card')
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 272, neighbors: 1 }).self), 'auto')).toBe('icon')
    // 2 邻居 → 需 389px
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 389, neighbors: 2 }).self), 'auto')).toBe('card')
    expect(resolveTriggerForm(measureFooterLane(buildLane({ width: 388, neighbors: 2 }).self), 'auto')).toBe('icon')
  })

  it('auto 档：报告者的现场（280px 行 + 3 个邻居）放不下 → 收成图标钮', () => {
    // issue #148：侧栏 280px、同槽 3 个占用者 → 需 505px，放不下。
    const { self } = buildLane({ width: 280, neighbors: 3 })
    expect(resolveTriggerForm(measureFooterLane(self), 'auto')).toBe('icon')
  })

  it('auto 档：宽度测不到时 fail-closed 先收窄（ResizeObserver 拿到尺寸后再切回）', () => {
    const row = buildRow()
    const self = document.createElement('span')
    intoSlot(row, self)
    document.body.appendChild(row)

    // jsdom 不做布局 → rect 宽度恒为 0 → 测不到
    expect(resolveTriggerForm(measureFooterLane(self), 'auto')).toBe('icon')
  })

  it('full 档：无条件宽卡，不做任何邻居 / 容量判断', () => {
    // 报告者的现场（280px + 3 邻居）也照出宽卡——这是用户显式选择的优先级。
    const { self } = buildLane({ width: 280, neighbors: 3 })
    const facts = measureFooterLane(self)
    expect(facts.neighbors).toBe(3)
    expect(resolveTriggerForm(facts, 'full')).toBe('card')
  })

  it('compact 档：无条件图标钮', () => {
    const { self } = buildLane({ width: 600, neighbors: 0 })
    expect(resolveTriggerForm(measureFooterLane(self), 'compact')).toBe('icon')
  })

  it('hidden 档：入口整体不渲染，形态判定按 auto 处理', () => {
    const { self } = buildLane({ width: 600, neighbors: 0 })
    expect(resolveTriggerForm(measureFooterLane(self), 'hidden')).toBe('card')
  })
})

describe('触发卡的共享态（形态 A）', () => {
  const props = () => {
    const budgetStore = createBillingBudgetStore().create()
    return {
      wide: true,
      t,
      checkModels: async () => ({
        checked: true, available: true, models: 0, failures: 0, okProviders: [], badProviders: [],
      }),
      publishCosts: () => {},
      registerOpen: () => () => {},
      renderSlot: () => null,
      useStore: bindSnapshotSelector(budgetStore),
      actions: budgetStore.actions,
    } as unknown as Parameters<typeof UsageBilling>[0]
  }

  it('座位放不下宽卡时渲染 36×36 图标钮，不再渲染宽卡', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      total: { calls: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0 },
      byModel: {}, byDay: {}, byDayModels: {}, byDayModelsSite: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch)
    notifiedKeys.clear()

    // 复刻宿主：footer 行是 flex，槽位锚点（display:contents）里还有别的插件。
    // React 渲染会清空容器原有子节点，所以渲染容器是锚点里的「我方那一格」。
    const row = document.createElement('div')
    row.style.display = 'flex'
    const anchor = document.createElement('div')
    anchor.style.display = 'contents'
    anchor.appendChild(document.createElement('button'))
    const ourSeat = document.createElement('div')
    anchor.appendChild(ourSeat)
    row.appendChild(anchor)
    document.body.appendChild(row)

    const { queryByTestId, getByTestId } = render(<UsageBilling {...props()} />, { container: ourSeat })

    expect(getByTestId('billing-trigger-shared')).toBeTruthy()
    expect(getByTestId('billing-trigger-shared').getAttribute('title')).toContain('按座位容量自动决定形态')
    expect(queryByTestId('billing-trigger')).toBeNull()
  })

  it('独占一行时仍是宽卡（不受共享态影响）', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      total: { calls: 0, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, cost: 0, reasoning: 0 },
      byModel: {}, byDay: {}, byDayModels: {}, byDayModelsSite: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch)
    notifiedKeys.clear()

    const { getByTestId, queryByTestId } = render(<UsageBilling {...props()} />)

    expect(getByTestId('billing-trigger')).toBeTruthy()
    expect(queryByTestId('billing-trigger-shared')).toBeNull()
  })
})
