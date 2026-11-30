/**
 * 队列候选为空时的原因分层（issue #143）。
 *
 * 面板（队列 Tab）与会话入队入口共用这一份判定与文案来源：只说「模型不
 * 支持」用户无从下手，必须分清「宿主没有官方通道」与「官方通道里没有可用
 * 模型」——两者的下一步动作完全不同（配 API Key 通道 vs 看模型清单）。
 */

import type { TaskQueueBlockedReason } from '../task-queue-shared.ts'
import type { UsageBillingKey } from './locales.ts'

/** 判定所需的最小事实面（面板快照与会话入队读到的都是它的子集）。 */
export interface QueueEligibilityFacts {
  /** 宿主登记的工作区。 */
  readonly workspaces: readonly { readonly path: string }[]
  /** 官方峰谷候选模型。 */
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
    return facts.blockedReason === 'no-official-model' ? 'queueNoOfficialModel' : 'queueNoOfficialRoute'
  }
  return undefined
}
