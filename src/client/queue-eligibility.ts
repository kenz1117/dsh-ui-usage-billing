/**
 * 队列候选为空时的原因分层（issue #143）。
 *
 * 面板（队列 Tab）与会话入队入口共用这一份判定与文案来源：只说「模型不
 * 支持」用户无从下手，必须分清「宿主没有官方通道」与「官方通道里没有可用
 * 模型」——两者的下一步动作完全不同（配 API Key 通道 vs 看模型清单）。
 *
 * 2026-12-04 扩展：订阅通道（其模型目录带峰谷倍率）也能进候选，于是根因多
 * 了一种「有订阅通道但其模型没有峰谷价」——下一步是看该通道暴露了哪些模型，
 * 与「配一条官方通道」不是同一件事。
 */

import type { TaskQueueBlockedReason, TaskQueueSaving } from '../task-queue-shared.ts'
import type { UsageBillingKey } from './locales.ts'

/**
 * 「省什么」的文案键（issue #143）。
 *
 * 三档对应插件**能核实**的通道性质：官方按量 / 中转站按量 → 省现金；已知
 * 订阅套餐 → 省额度；其它来源 → 只声明按用户配置的时段排程，不猜省的是钱
 * 还是额度。面板与队列文案共用这一份映射。
 *
 * @param saving - 候选模型的「省什么」属性。
 * @returns 对应的文案键。
 */
export function savingKey(saving: TaskQueueSaving): UsageBillingKey {
  if (saving === 'cash') return 'queueSavingCash'
  if (saving === 'quota') return 'queueSavingQuota'
  if (saving === 'schedule') return 'queueSavingSchedule'
  return 'queueSavingSchedule'
}

/** 判定所需的最小事实面（面板快照与会话入队读到的都是它的子集）。 */
export interface QueueEligibilityFacts {
  /** 宿主登记的工作区。 */
  readonly workspaces: readonly { readonly path: string }[]
  /** 峰谷候选模型。 */
  readonly models: readonly { readonly provider: string; readonly id: string }[]
  /** 服务端给出的根因（models 为空时才有值）。 */
  readonly blockedReason?: TaskQueueBlockedReason | undefined
}

/**
 * 候选/工作区缺失时的提示键；一切就绪时返回 undefined。
 * @param facts - 快照里的工作区、候选与根因。
 * @returns 对应的文案键，或 undefined（无需提示）。
 */
export function queueBlockedKey(facts: QueueEligibilityFacts): UsageBillingKey | undefined {
  if (facts.workspaces.length === 0) return 'queueNoWorkspace'
  if (facts.models.length === 0) {
    if (facts.blockedReason === 'no-official-model') return 'queueNoOfficialModel'
    if (facts.blockedReason === 'no-scheduled-model') return 'queueNoScheduledModel'
    return 'queueNoOfficialRoute'
  }
  return undefined
}
