/**
 * 低谷队列的路由 → 来源桶 + 「省什么」解析（issue #143 第二轮修复）。
 *
 * 背景（报告者 2026-12-07 实测）：v1.8.15 的 `resolveRouteChannel` 只读
 * `llm-pi-ai` 路由表（`readPiAiProviderRoutes`）——插件注册通道（如
 * `dsh-opencode-go`）不在该表里，`siteRefOf` 落 `{kind:'unknown'}`，通道解析
 * 返回 undefined，引擎里 `if (!official && channel === undefined) continue`
 * 把整条路由跳过：峰谷设置页写下的 `direct:dsh-opencode-go` 规则队列永远查
 * 不到 → `blockedReason: 'no-scheduled-model'`，即「配置了、页面上看得到、
 * 队列不认」。
 *
 * 修复口径 = 峰谷发现页同一套（`createScheduleModelDiscovery` 对
 * `llm.listProviders()` 的每个 id 补 `views[id] = {}`）：llm-pi-ai 路由表
 * 之外，宿主 llm registry 登记（`llm.listProviders()`）的路由按直连归位。
 * 这样队列与峰谷设置页对同一条路由必然得出同一个来源桶——**同一件事不许
 * 两处各写一套口径**。
 *
 * 「省什么」三档纪律不变（不猜）：
 * - 官方按量通道（`deepseek-official`）省现金；
 * - 订阅豁免集合成员省额度（`subscriptionProviders` 显式声明 / 基线正则）；
 * - `site:`（中转站按量）省现金；其余（插件注册通道，插件认不出计费性质）
 *   只声明「按你配置的时段排程」。
 */

import { siteBucketKey, siteRefOf } from './aggregate.ts'
import { DEEPSEEK_PLATFORM_ROUTE } from './pricing-shared.ts'
import type { RouteChannel } from './task-queue-band.ts'

/** 解析一条路由所需的事实面（调用方从活线服务采样）。 */
export interface QueueRouteInputs {
  /** llm-pi-ai 路由视图（路由存在即可，baseURL 可选；`readPiAiProviderRoutes`）。 */
  readonly piViews: Readonly<Record<string, { baseURL?: string }>>
  /** 宿主 llm registry 登记的 provider id（`llm.listProviders()`）。 */
  readonly registeredIds: ReadonlySet<string>
  /** 该路由是否在订阅豁免集合里（`subscriptionRoutes.has(route)`）。 */
  readonly subscription: boolean
}

/**
 * 队列侧的路由 → 通道解析（issue #143）。
 *
 * 判定顺序与峰谷发现页逐字同口径：
 * 1. 宿主内置官方按量通道（`deepseek-official`）不在 llm-pi-ai，恒按直连归位；
 * 2. llm-pi-ai 路由表命中 → 按其 baseURL 归 `site:` / `direct`；
 * 3. 表里没有但宿主 llm registry 登记 → 按直连归位（与发现页的 views fill
 *    一致）；
 * 4. 都不是 → unknown，返回 undefined（引擎 fail-closed 跳过）。
 */
export function queueRouteChannel(route: string, inputs: QueueRouteInputs): RouteChannel | undefined {
  if (route === DEEPSEEK_PLATFORM_ROUTE) {
    return { source: `direct:${route}`, saving: 'cash' }
  }
  const views = !Object.hasOwn(inputs.piViews, route) && inputs.registeredIds.has(route)
    ? { ...inputs.piViews, [route]: {} }
    : inputs.piViews
  const ref = siteRefOf(route, views, { subscription: inputs.subscription })
  // 账单用 unresolved:<route> 保留历史证据，队列只接受已解析的来源。
  if (ref.kind === 'unknown') return undefined
  const source = siteBucketKey(ref)
  if (source === 'unknown') return undefined
  if (inputs.subscription) return { source, saving: 'quota' }
  const saving = source.startsWith('site:') ? 'cash' : 'schedule'
  return { source, saving }
}
