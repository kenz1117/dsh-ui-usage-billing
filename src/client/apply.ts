/**
 * Usage billing plugin, browser half: registers the UsageBilling component
 * in the sidebar.footer.action slot.
 *
 * Displays compact cost/token/cache metrics in the sidebar footer, above the
 * Settings button, plus a model-health dot (green when any connected model
 * route responds). Expands to a detailed dashboard panel on click.
 *
 * 与主题插件（如 acid-zine）的协作走 slot 与服务：billing 声明装饰孔位
 *（billing.dashboard.decor）并注册计费指标服务（ctx.billingMetrics），主题
 * 插件主动注入装饰视觉、消费费用数据——billing 不反向依赖任何主题包。
 */

import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the ui-sidebar SlotMap merge (the sidebar.footer.action entry).
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: main 主面板槽与 MainPanelId；运行时只使用字符串槽名，老宿主无需应答新模块。
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the renderer's Context merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the assembled Remote namespaces (ctx.remote.llm).
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the ui-conversation SlotMap merge (the composer.dock / input.dock seats the live
// cost bar rides, and the tool-row 'conversation.input.right' seat the chip injects into).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the native Settings SlotMap merge (the settings.section entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the shortcuts service's Context merge (ctx.shortcuts) and the
// command-id brand. No runtime import — the service is the host's, not ours.
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { UsageBilling } from './UsageBilling.tsx'
import { UsageBillingMainPanel } from './UsageBillingMainPanel.tsx'
import { UsageBillingPanelIcon } from './UsageBillingPanelIcon.tsx'
import { NativeSettingsSection } from './NativeSettingsSection.tsx'
import type { ModelHealth, UsageBillingInjected } from './domain/types.ts'
import type { CatalogModel } from './pricing.ts'
import { LiveCostBar, LiveCostChip } from './live-cost.tsx'
import { QuickQueueEnqueue, QuickQueueToggle, type ProjectionFaceOf } from './task-queue-quick.tsx'
import { en, NS, zh, type UsageBillingKey } from './locales.ts'
import { createBillingMetrics, type BillingMetricsService } from './billing-service.ts'
import { createBillingBudgetStore } from './budget-store.ts'
import { installCompletionNotifier, loadNotifyConfig } from './completion-notify.ts'
import { createSessionNavigator } from './session-navigation.ts'
import { registerUsageCommand } from './usage-command.ts'
import { loadBillingDisplayPlacement, loadLanguage, subscribeBillingDisplayPlacement } from './usage-billing-settings.ts'
import { createBillingPanelCapability } from './panel-capability.ts'
import { swallowed } from '../silent.ts'

const BILLING_MAIN_PANEL_ID = 'usage-billing' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Dashboard 弹窗内的装饰孔位：主题插件（如 acid-zine）按 position 锚点
     * 注入 MacDots、撕角便签、胶带标题、条码等 ZINE 元素。kind=list，可多个
     * 注册者并列；未注入时走 billing 默认视觉。
     */
    'billing.dashboard.decor': { kind: 'list'; scope: 'root'; owner: BillingDashboardDecorOwnerProps }
  }
}

/** Dashboard 装饰的锚点位置：head/headTitle=窗口标题区；hero=主数字卡；trend/models=面板标题；footer=面板底部。 */
export type BillingDecorPosition = 'head' | 'headTitle' | 'hero' | 'trend' | 'models' | 'footer'

/** Dashboard 装饰组件收到的所有者数据：当前锚点。 */
export interface BillingDashboardDecorOwnerProps {
  position: BillingDecorPosition
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 计费指标服务（billing 插件提供；主题插件可选消费）。 */
    billingMetrics?: BillingMetricsService
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The usage billing surface's copy. */
    usageBilling: UsageBillingKey
  }
}

/** Required services for the usage billing surface.
 *
 * `remote.llm` is deliberately NOT injected: the LLM remote namespace only
 * exists on 0.1.2-alpha.1 hosts, and a pending injection blocks the whole
 * web boot on older hosts. `checkModels` probes `ctx.remote.llm` defensively
 * instead — on hosts without it the model health check degrades to the
 * static catalog result (the surrounding try/catch already swallows the
 * undefined access). */
export const inject = ['slots', 'locale', 'remote', 'sessions']

/**
 * Client plugin body: the UsageBilling entry in the sidebar footer.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  // 计费指标服务：billing 写入（组件经 inject 回调），主题插件经 ctx.get 读取。
  const metrics = createBillingMetrics()
  ctx.provide('billingMetrics', metrics)

  // 预算偏好 store：apply 期构造，身份绑定本 fiber；引擎持久化到 localStorage。
  const budgetStore = createBillingBudgetStore()
  const panelCapability = createBillingPanelCapability()

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-usage-billing: dictionaries')

  // 会话跳转器（跨插件导航）：面板点会话行时接到宿主会话选择通道。
  // 服务读取走 ctx.get（免 inject）——老宿主没有 uiWorkspace 服务，声明成注入
  // 依赖会挂起等它、卡住整个 web 启动（remote.llm 的同源教训，issue #28）。
  const navigator = createSessionNavigator(ctx)

  // `/usage` 对话内命令：把仪表盘拉进对话流。文案取本包自带词典（不依赖宿主
  // locale.bind——0.1.2 代宿主未必有该能力；语言读本插件自己的偏好，与面板一致）。
  // 注册等宿主 commandUi 服务就位（原因见 usage-command.ts）；服务缺席时 getter
  // 恒为 false，此时原生设置页仍提供恢复入口。
  const usageCommandAvailable = registerUsageCommand(ctx, {
    openDashboard: () => { metrics.openDashboard() },
    label: () => (loadLanguage() === 'en' ? en.commandUsageLabel : zh.commandUsageLabel),
    description: () => (loadLanguage() === 'en' ? en.commandUsageDescription : zh.commandUsageDescription),
  })

  // 快捷键：侧栏入口设为「完全隐藏」后仍能一键拉起仪表盘，不必先回宿主设置
  // 切换入口。命令注册进宿主的快捷键目录，用户可在「设置 → 快捷键」里改绑定
  // 或清空；桌面与 Web 统一 primary+shift（按宿主 ui-open-in-app 的先例，
  // primary+shift+字母在浏览器里同样可用）。
  //
  // 默认键取 KeyD（D for Dashboard）：宿主 0.2.3-alpha.1 起新增「会话已读/未读」
  // 切换（session.toggleRead），默认占用 primary+shift+KeyU（桌面 mac/win 与
  // Web mac/win）。宿主快捷键注册表遇到默认绑定重叠会**直接抛错且不写入目录**
  // ——继续占 KeyU 会让我们这条命令整个从目录里消失（用户连改绑都做不到），
  // 谁先注册还可能反过来把宿主的已读切换顶掉。宿主在用的字母还有
  // KeyA/KeyB/KeyF/KeyG/KeyK/KeyN/KeyO/KeyP/KeyR/KeyT/KeyW 与 Slash/Comma/
  // Backquote，KeyD 两代宿主都没被占（rc.5 与 0.2.3-alpha.1 全查）。
  // 用 ctx.inject 而非把 shortcuts 放进 apply 的 inject 列表：0.1.x 宿主没有
  // 这个服务，声明成必需依赖会挂起整颗插件树（同上面 remote.llm 的教训）。
  ctx.inject(['shortcuts'], (scoped) => {
    scoped.effect(() => {
      try {
        const dispose = scoped.shortcuts.register({
          id: 'usage-billing.open-dashboard' as ShortcutCommandId,
          label: () => (loadLanguage() === 'en' ? en.shortcutOpenDashboard : zh.shortcutOpenDashboard),
          aliases: ['usage', 'billing', 'dashboard'],
          defaults: {
            'desktop:macos': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'desktop:windows': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'desktop:linux': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'web:macos': { code: 'KeyD', modifiers: ['primary', 'shift'] },
            'web:windows': { code: 'KeyD', modifiers: ['primary', 'shift'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: () => ({ status: 'handled', run: () => { metrics.openDashboard() } }),
        })
        return () => { dispose() }
      } catch (error: unknown) {
        // 重复命令 id、默认绑定与既有命令冲突、Web 不放行的组合，宿主 register 会
        // 直接抛错。cordis 已按 fiber 隔离，不会拖垮插件，但按「注册失败静默降级」
        // 的纪律记一笔并放弃这条命令：面板与其余入口照常。
        swallowed('shortcut-register-failed', error)
        return () => {}
      }
    }, 'ui-usage-billing: dashboard shortcut')
  })

  // 宿主原生设置页：完全隐藏后的稳定恢复入口。老宿主没有 settings.section 时，
  // inject 回调不会执行，nativeSettingsAvailable 保持 false；不新增启动期 inject 依赖。
  let nativeSettingsAvailable = false
  // 原生设置与侧栏实例共享数据桥、预算 store 与装饰孔位，完整设置逻辑只有一份。
  const injectUsageBilling = (): UsageBillingInjected => ({
    checkModels: async (): Promise<ModelHealth> => {
      // 0.1.2 的 Remote 面不再有聚合 llm.models：先取活跃路由，再按可配置
      // 目录逐项 discoverModels。已知 provider 走适配器本地目录，不额外打网络。
      try {
        const [registered, configurable] = await Promise.all([
          ctx.remote.llm.listProviders(),
          ctx.remote.llm.listConfigurableProviders(),
        ])
        if (!registered.ok || !configurable.ok) {
          return { checked: true, available: false, models: 0, failures: 0, okProviders: [], badProviders: [] }
        }
        const declarations = new Map(configurable.value.map(entry => [entry.provider, entry]))
        const probes = await Promise.all(registered.value.map(async provider => {
          const declaration = declarations.get(provider.id)
          // 活跃但未声明配置入口的路由仍可判定在线；新 Remote 面没有其模型目录地址。
          if (declaration === undefined) return { provider, models: [] }
          const discovered = await ctx.remote.llm.discoverModels(declaration.settingsNs, { provider: provider.id })
          return discovered.ok
            ? { provider, models: discovered.value }
            : { provider, failed: true as const }
        }))
        const catalog: CatalogModel[] = []
        const okProviders: string[] = []
        const badProviders: string[] = []
        let models = 0
        for (const probe of probes) {
          if ('failed' in probe) {
            badProviders.push(probe.provider.name)
            continue
          }
          okProviders.push(probe.provider.name)
          models += probe.models.length
          for (const model of probe.models) {
            catalog.push({
              id: model.id,
              ...(typeof model.name === 'string' && model.name !== '' ? { name: model.name } : {}),
              provider: probe.provider.name,
            })
          }
        }
        return {
          checked: true,
          available: okProviders.length > 0,
          models,
          failures: badProviders.length,
          okProviders,
          badProviders,
          catalog,
        }
      } catch {
        // 旧宿主没有 remote.llm（undefined 访问抛 TypeError 落到这里）：
        // 返回 checked: false 让 UI 回到中性 idle 态（灰点、无告警徽章），
        // 而不是渲染成「检查完成但全部不可用」的红色告警。
        return { checked: false, available: false, models: 0, failures: 0, okProviders: [], badProviders: [] }
      }
    },
    publishCosts: (costs) => { metrics.publishCosts(costs) },
    registerOpen: handler => metrics.registerOpen(handler),
    leftPanelAvailable: panelCapability.available,
    subscribeLeftPanelAvailable: panelCapability.subscribe,
    recoveryEntryAvailable: usageCommandAvailable() || nativeSettingsAvailable,
    navigateToSession: (sessionId) => navigator.open(sessionId),
    // 会话标题（issue #118）：队列卡片显示「将在会话 X 继续」。宿主会话列表里的
    // displayTitle 依次是持久标题 → 项目名 → 会话 id；取不到就返回 undefined，
    // 界面退化为 id 短码，不编造标题。
    sessionTitleOf: (sessionId: string): string | undefined => {
      try {
        const list = ctx.sessions.list
        if (list === undefined) return undefined
        const row = list.getSnapshot().byId?.[sessionId as SessionId]
        const title = row?.displayTitle ?? row?.title
        return typeof title === 'string' && title.trim() !== '' ? title : undefined
      } catch {
        return undefined
      }
    },
  })
  const usageBillingSlotRuntime = {
    store: budgetStore,
    inject: injectUsageBilling,
  } as const

  // 左侧导航与主面板必须成对注册：宿主根据 sidebar.panellist 的注册元数据
  // 生成导航行，只在图标组件里返回 null 会留下空入口。default=footer 时完全不注册。
  let disposeMain: (() => void) | undefined
  let disposeNavigation: (() => void) | undefined
  const disposeLeftPanel = (): void => {
    disposeNavigation?.()
    disposeMain?.()
    disposeNavigation = undefined
    disposeMain = undefined
  }
  const syncLeftPanel = (): void => {
    const wanted = panelCapability.available() && loadBillingDisplayPlacement() !== 'footer'
    if (!wanted) {
      disposeLeftPanel()
      return
    }
    if (disposeMain === undefined) {
      disposeMain = ctx.slots.register({
        name: 'main',
        key: BILLING_MAIN_PANEL_ID,
        locale: NS,
        ...usageBillingSlotRuntime,
      }, UsageBillingMainPanel)
    }
    if (disposeNavigation === undefined) {
      disposeNavigation = ctx.slots.register({
        name: 'sidebar.panellist',
        id: BILLING_MAIN_PANEL_ID,
        order: 25,
        label: () => (loadLanguage() === 'en' ? en.title : zh.title),
        locale: NS,
      }, UsageBillingPanelIcon)
    }
  }
  ctx.slots.inject('main', () => {
    panelCapability.setMain(true)
    syncLeftPanel()
    return () => {
      panelCapability.setMain(false)
      syncLeftPanel()
    }
  })
  ctx.slots.inject('sidebar.panellist', () => {
    panelCapability.setNavigation(true)
    syncLeftPanel()
    return () => {
      panelCapability.setNavigation(false)
      syncLeftPanel()
    }
  })
  ctx.effect(() => {
    const unsubscribe = subscribeBillingDisplayPlacement(syncLeftPanel)
    return () => {
      unsubscribe()
      disposeLeftPanel()
    }
  }, 'ui-usage-billing: main panel placement')

  ctx.slots.inject('settings.section', () => {
    nativeSettingsAvailable = true
    const dispose = ctx.slots.register({
      name: 'settings.section',
      id: 'usage-billing',
      order: 30,
      label: () => (loadLanguage() === 'en' ? en.nativeSettingsNav : zh.nativeSettingsNav),
      locale: NS,
      ...usageBillingSlotRuntime,
    }, NativeSettingsSection)
    return () => {
      nativeSettingsAvailable = false
      dispose()
    }
  })

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'usage-billing',
    // 排序档位（社区约定 §20.5）：0–19 账号/身份/连接、20–39 会话/数据/内容、
    // 40+ 设备/端。计费用量属「数据」类，落在 20–39 档（此前用 -10 会排到
    // 账号入口前面）。取 25：20 已被 chat-import 占，21–29 其余留空。
    order: 25,
    locale: NS,
    ...usageBillingSlotRuntime,
    // 装饰子槽位只能声明一次；原生设置不渲染装饰，不能重复声明导致侧栏注册失败。
    children: {
      'billing.dashboard.decor': { kind: 'list', scope: 'root' },
    },
  }, UsageBilling))

  // 即时代费用条：随输入框常驻显示当前会话累计费用与最新一轮费用，无需打开
  // 完整仪表盘。位置「下方」挂宿主 composer.dock（输入框卡片下方的 stats-line
  // 家族座位）；位置「上方」挂宿主 input.dock（卡片上方的整行座位）。两个座位
  // 同时注册、按位置偏好互斥渲染（issue #101：宿主 0.2.1 起把 composer.dock
  // 包进卡片下方独立容器，CSS order 跨不出容器，「上方」必须换座位）。
  // 用 inject 往宿主（ui-conversation）已声明的槽注入条目，而非 register 声明；
  // sessionId 由会话作用域经 inject 提供给组件。
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: 'usage-billing-cost',
    order: 0,
    locale: NS,
    inject: (sessionId: string) => ({ sessionId: SessionId(sessionId), seat: 'below' as const }),
  }, LiveCostBar))

  // 宿主自己的 input.dock 占位：todo 面板 order 0、消息队列 order 20。胶囊排在
  // 它们之后，紧贴输入框卡片——与「下方」紧贴卡片底部对称。
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'usage-billing-cost-above',
    order: 100,
    locale: NS,
    inject: (sessionId: string) => ({ sessionId: SessionId(sessionId), seat: 'above' as const }),
  }, LiveCostBar))

  // 工具行内联 chip（位置「输入框内部」）：宿主 input.right list 槽，
  // 渲染在提交动作/模型选择器之前。与 dock 条目按位置偏好互斥渲染。
  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'usage-billing-cost-chip',
    order: 0,
    locale: NS,
    inject: (sessionId: string) => ({ sessionId: SessionId(sessionId) }),
  }, LiveCostChip))

  // 低谷任务快捷入口：左侧常驻开关默认关闭；右侧只在开启后显示草稿入队、
  // 等待数与可选清稿。草稿走 session 标准套件；cwd/模型走当前 Session 公开的
  // projections.faceOf。新会话尚未显式选模型时，由队列接口返回宿主模型目录
  // 的默认路由；老宿主缺少 binding 或投影时安全降级，不增加启动 inject 依赖。
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'usage-billing-quick-queue-toggle',
    order: 20,
    locale: NS,
  }, QuickQueueToggle))

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right',
    id: 'usage-billing-quick-queue-enqueue',
    order: 20,
    locale: NS,
    inject: (sessionId: string) => ({
      sessionId: SessionId(sessionId),
      projectionFaceOf: (key: Parameters<ProjectionFaceOf>[0]) => {
        try {
          return ctx.sessions.binding?.(SessionId(sessionId))?.session.projections.faceOf(key)
        } catch {
          return undefined
        }
      },
    }),
  }, QuickQueueEnqueue))

  // 对话完成提醒：会话 running→completed 迁移时弹一条桌面通知（默认关闭，
  // 用户到面板设置开启）。配置持久化在 localStorage，跨 tab 由 notifier 去重。
  ctx.effect(() => {
    // sessions 服务在 runtime 全局 provide：apply 期可直接订阅会话列表快照。
    return installCompletionNotifier(ctx.sessions.list, loadNotifyConfig)
  }, 'ui-usage-billing: completion notifier')
}
