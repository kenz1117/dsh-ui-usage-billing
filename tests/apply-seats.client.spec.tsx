// @vitest-environment jsdom
/**
 * Client `apply()` slot-seat contract: the live cost capsule is injected into
 * three host seats and the seat discriminator rides each registration's
 * inject payload (issue #101). The host's own ConversationRoot renders
 * `conversation.input.dock` above the composer card and
 * `conversation.composer.dock` inside a dedicated container below it, so the
 * 「上方」 position must be a distinct registration — a CSS `order` on a
 * composer.dock entry cannot leave that container.
 *
 * The context is a recording double: `slots.inject` runs its callback at once
 * (the "slot already declared" branch of the renderer registry) and
 * `slots.register` captures the runtime options + component. Effects are not
 * run (locale dictionaries / completion notifier are out of scope here).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/client/apply.ts'
import { LiveCostBar, LiveCostChip } from '../src/client/live-cost.tsx'
import { QuickQueueEnqueue, QuickQueueToggle } from '../src/client/task-queue-quick.tsx'
import { NativeSettingsSection } from '../src/client/NativeSettingsSection.tsx'
import { UsageBillingMainPanel } from '../src/client/UsageBillingMainPanel.tsx'
import { UsageBillingPanelIcon } from '../src/client/UsageBillingPanelIcon.tsx'
import { BILLING_DISPLAY_PLACEMENT_STORAGE_KEY, saveBillingDisplayPlacement } from '../src/client/usage-billing-settings.ts'
import { NS } from '../src/client/locales.ts'

interface Registration {
  name: string
  id: string
  key?: string
  order?: number
  locale?: string
  inject?: (sessionId: string) => Record<string, unknown>
  store?: unknown
  children?: Record<string, unknown>
  component: unknown
}

interface RecordingOptions {
  missingSlots?: readonly string[]
  runPlacementEffect?: boolean
}

function recordingContext(options: RecordingOptions = {}): {
  ctx: Context
  injected: string[]
  registered: Registration[]
  cleanup: () => void
} {
  const injected: string[] = []
  const registered: Registration[] = []
  const cleanups: (() => void)[] = []
  const ctx = {
    provide: () => {},
    effect: (callback: () => () => void, name: string) => {
      if (options.runPlacementEffect === true && name === 'ui-usage-billing: main panel placement') {
        const cleanup = callback()
        cleanups.push(cleanup)
        return cleanup
      }
      return () => {}
    },
    // cordis 的免 inject 服务读取：真实宿主必有，本桩返回 undefined 表示
    // 「宿主没有该服务」（会话跳转 / /usage 命令据此降级）。
    get: () => undefined,
    // 可选服务的条件注入：本桩的宿主没有 shortcuts，故回调不执行。快捷键
    // 注册本身由 apply-shortcut.client.spec.tsx 覆盖。
    inject: () => () => {},
    locale: { register: () => () => {} },
    remote: {},
    sessions: {},
    slots: {
      inject: (key: string, callback: () => unknown) => {
        injected.push(key)
        if (options.missingSlots?.includes(key) !== true) callback()
        return () => {}
      },
      register: (options: Omit<Registration, 'component'>, component: unknown) => {
        const entry = { ...options, component }
        registered.push(entry)
        return () => {
          const index = registered.indexOf(entry)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    },
  }
  return {
    ctx: ctx as unknown as Context,
    injected,
    registered,
    cleanup: () => { for (const cleanup of cleanups.reverse()) cleanup() },
  }
}

describe('client apply(): live cost capsule seats (issue #101)', () => {
  const { ctx, injected, registered } = recordingContext()
  apply(ctx)
  const byName = (name: string): Registration => {
    const entry = registered.find(r => r.name === name)
    if (entry === undefined) throw new Error(`no registration on ${name}`)
    return entry
  }

  it('injects into the three host seats rather than declaring them', () => {
    expect(injected).toEqual(expect.arrayContaining([
      'conversation.composer.dock',
      'conversation.input.dock',
      'conversation.input.right',
    ]))
  })

  it('mounts the bar on composer.dock (below) and input.dock (above) with the seat in the inject payload', () => {
    const below = byName('conversation.composer.dock')
    expect(below.component).toBe(LiveCostBar)
    expect(below.id).toBe('usage-billing-cost')
    expect(below.inject?.('s-1')).toEqual({ sessionId: 's-1', seat: 'below' })

    const above = byName('conversation.input.dock')
    expect(above.component).toBe(LiveCostBar)
    expect(above.id).toBe('usage-billing-cost-above')
    expect(above.inject?.('s-1')).toEqual({ sessionId: 's-1', seat: 'above' })
    // 宿主自己在 input.dock 的占位：todo 面板 order 0、消息队列 order 20。
    // 胶囊排在它们之后才紧贴输入框卡片（与「下方」紧贴卡片底部对称）。
    expect(above.order).toBeGreaterThan(20)
  })

  it('keeps the tool-row chip on input.right without a seat discriminator', () => {
    const chip = byName('conversation.input.right')
    expect(chip.component).toBe(LiveCostChip)
    expect(chip.inject?.('s-1')).toEqual({ sessionId: 's-1' })
  })

  it('registers the opt-in queue toggle on the left and enqueue action on the right', () => {
    const toggle = registered.find(entry => entry.id === 'usage-billing-quick-queue-toggle')
    const enqueue = registered.find(entry => entry.id === 'usage-billing-quick-queue-enqueue')
    expect(toggle?.name).toBe('conversation.input.left')
    expect(toggle?.component).toBe(QuickQueueToggle)
    expect(toggle?.locale).toBe(NS)
    expect(enqueue?.name).toBe('conversation.input.right')
    expect(enqueue?.component).toBe(QuickQueueEnqueue)
    expect(enqueue?.locale).toBe(NS)
    const injected = enqueue?.inject?.('s-1')
    expect(injected?.sessionId).toBe('s-1')
    const projectionFaceOf = injected?.projectionFaceOf as ((key: 'workingDirectory' | 'modelSelection') => unknown) | undefined
    expect(projectionFaceOf).toBeTypeOf('function')
    // A host without the public binding API degrades to an absent projection.
    expect(projectionFaceOf?.('workingDirectory')).toBeUndefined()
  })

  it('registers native Settings with the full shared runtime as a recovery entry', () => {
    const section = byName('settings.section')
    const sidebar = byName('sidebar.footer.action')
    expect(section.id).toBe('usage-billing')
    expect(section.component).toBe(NativeSettingsSection)
    expect(section.locale).toBe(NS)
    expect(section.store).toBe(sidebar.store)
    // 只有侧栏声明装饰子槽位；重复声明会让宿主拒绝侧栏注册，导致完整卡片消失。
    expect(section.children).toBeUndefined()
    expect(sidebar.children).toEqual({ 'billing.dashboard.decor': { kind: 'list', scope: 'root' } })
    // 侧栏排序档位（社区约定 §20.5）：0–19 账号/身份/连接、20–39 会话/数据/
    // 内容、40+ 设备/端。计费用量属数据类，必须落在 20–39（用 -10 会排到
    // 账号入口前面）；20 已被 chat-import 占，取 21–29 里的 25。
    expect(sidebar.id).toBe('usage-billing')
    expect(sidebar.order).toBe(25)
    // recordingContext 的 ctx.get 返回 undefined，因此 /usage 不可用；原生设置页仍提供恢复入口。
    expect(sidebar.inject?.('')?.recoveryEntryAvailable).toBe(true)
    expect(section.inject?.('')?.recoveryEntryAvailable).toBe(true)
    expect(section.inject).toBe(sidebar.inject)
  })

  it('binds every capsule seat to the billing locale namespace', () => {
    for (const name of ['conversation.composer.dock', 'conversation.input.dock', 'conversation.input.right']) {
      expect(byName(name).locale).toBe(NS)
    }
  })
})

describe('左侧主面板双槽位（issue #144）', () => {
  let cleanupContext: () => void = () => {}
  beforeEach(() => { localStorage.clear() })
  afterEach(() => {
    cleanupContext()
    cleanupContext = () => {}
    localStorage.clear()
  })

  const byName = (registered: readonly Registration[], name: string): Registration => {
    const entry = registered.find(row => row.name === name)
    if (entry === undefined) throw new Error(`no registration on ${name}`)
    return entry
  }

  it('默认底部位置不留下左侧导航元数据', () => {
    const context = recordingContext({ runPlacementEffect: true })
    cleanupContext = context.cleanup
    apply(context.ctx)

    expect(context.injected).toEqual(expect.arrayContaining(['main', 'sidebar.panellist']))
    expect(context.registered.some(row => row.name === 'main')).toBe(false)
    expect(context.registered.some(row => row.name === 'sidebar.panellist')).toBe(false)
    const sidebar = byName(context.registered, 'sidebar.footer.action')
    const available = sidebar.inject?.('')?.leftPanelAvailable as () => boolean
    expect(available()).toBe(true)
  })

  it('left/both 成对注册，footer 成对注销，重复切换不累积', () => {
    localStorage.setItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY, 'left')
    const context = recordingContext({ runPlacementEffect: true })
    cleanupContext = context.cleanup
    apply(context.ctx)

    const main = byName(context.registered, 'main')
    const navigation = byName(context.registered, 'sidebar.panellist')
    const sidebar = byName(context.registered, 'sidebar.footer.action')
    expect(main.key).toBe('usage-billing')
    expect(navigation.id).toBe(main.key)
    expect(main.component).toBe(UsageBillingMainPanel)
    expect(navigation.component).toBe(UsageBillingPanelIcon)
    expect(main.store).toBe(sidebar.store)
    expect(main.inject).toBe(sidebar.inject)

    saveBillingDisplayPlacement('both')
    expect(context.registered.filter(row => row.name === 'main')).toHaveLength(1)
    expect(context.registered.filter(row => row.name === 'sidebar.panellist')).toHaveLength(1)
    saveBillingDisplayPlacement('footer')
    expect(context.registered.some(row => row.name === 'main' || row.name === 'sidebar.panellist')).toBe(false)
    saveBillingDisplayPlacement('left')
    expect(context.registered.filter(row => row.name === 'main')).toHaveLength(1)
    expect(context.registered.filter(row => row.name === 'sidebar.panellist')).toHaveLength(1)
  })

  it.each([
    ['main'],
    ['sidebar.panellist'],
    ['main', 'sidebar.panellist'],
  ])('缺少槽位时保留底部恢复入口：%j', (missingSlots) => {
    localStorage.setItem(BILLING_DISPLAY_PLACEMENT_STORAGE_KEY, 'left')
    const context = recordingContext({ missingSlots, runPlacementEffect: true })
    cleanupContext = context.cleanup
    apply(context.ctx)

    expect(context.registered.some(row => row.name === 'main')).toBe(false)
    expect(context.registered.some(row => row.name === 'sidebar.panellist')).toBe(false)
    const sidebar = byName(context.registered, 'sidebar.footer.action')
    const available = sidebar.inject?.('')?.leftPanelAvailable as () => boolean
    expect(available()).toBe(false)
  })
})
