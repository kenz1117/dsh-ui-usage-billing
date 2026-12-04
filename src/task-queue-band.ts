/**
 * 低谷队列的**按来源判档**（issue #143）。
 *
 * 背景：报告者实测发现两件事——①订阅通道（如 `dsh-opencode-go`）确实有峰谷
 * 倍率（其模型目录里 `deepseek-v4.1-flash` / `deepseek-v4-pro` 在 UTC 周一至
 * 周五 01:00–04:00 / 06:00–10:00 时 `factor: 2`，其余为 1，即北京时间
 * 09:00–12:00 / 14:00–18:00 倍率 2）；②插件的「按模型配峰谷时段」已经能让
 * 订阅通道的模型进入配置（`eligibleScheduleModel` 只要求目录里有 offPeak 价），
 * 但低谷队列此前**硬过滤官方路由**且用全局 `tierAt` 判档——用户配了、计费认了、
 * 队列不认。
 *
 * 本模块把「某个来源 × 某个模型此刻处于哪一档」收敛成一处判定，供队列的
 * 候选筛选、启动闸门与展示共用（**同一件事不许两处各写一套**）。
 *
 * 两条纪律：
 * 1. **来源桶与聚合层同源**——`site:` / `direct:` 的映射由调用方注入（用
 *    `siteRefOf` + `siteBucketKey`），本模块不自己猜，避免队列与计费对同一
 *    条路由得出两个来源桶。
 * 2. **窗口语义分列**——官方按量通道的谷档省**现金**，订阅通道的谷段省**套餐
 *    额度**（倍率 2→1）。两者窗口数值可能相同，但省的东西不同；界面必须分开
 *    表述，混说就是假声明。
 */

import { customTier, effectiveRule, scheduleKey, type PeakRule, type PeakSchedule } from './peak-schedule.ts'
import { scheduledCountdown } from './client/scheduled-band.ts'
import { tierAt, type PriceTierId } from './client/pricing.ts'
import type { TaskQueueSaving } from './task-queue-shared.ts'

/**
 * 官方按量通道的来源桶前缀。宿主内置的 DeepSeek API Key 通道
 * （路由 id `deepseek-official`）不在 llm-pi-ai 路由表里，按直连归位。
 */
const OFFICIAL_SOURCE_RE = /^direct:deepseek(?:-|$)|^site:https:\/\/api\.deepseek\.com$/i

/**
 * 一条路由的通道属性。
 *
 * - `source`：来源桶键（`direct:<route>` / `site:<origin>`），与聚合层、峰谷
 *   设置页同一套映射；
 * - `saving`：该通道「省」什么——官方按量省现金，订阅通道省套餐额度。
 */
export interface RouteChannel {
  readonly source: string
  readonly saving: TaskQueueSaving
}

/** 判档所需的最小事实面。 */
export interface BandFacts {
  /** 该路由的来源桶与「省什么」。 */
  readonly channel: RouteChannel | undefined
  /** 用户配置的模型级规则（按 `scheduleKey(source, model)` 查）。 */
  readonly schedule: PeakSchedule | undefined
  /** 目录键（归一后的模型 key），与峰谷设置页存规则的键一致。 */
  readonly catalogKey: string
}

/**
 * 用户为该来源 × 模型配置的规则（未配置则 undefined）。
 *
 * @param facts - 判档事实。
 * @returns 命中的规则，未命中时 undefined。
 */
export function ruleOf(facts: BandFacts): PeakRule | undefined {
  if (facts.channel === undefined || facts.schedule === undefined) return undefined
  return facts.schedule.models[scheduleKey(facts.channel.source, facts.catalogKey)]
}

/**
 * 某来源 × 某模型此刻处于哪一档。
 *
 * 判定顺序：
 * 1. 用户配了该来源 × 模型的时段 → 用它（`effectiveRule` 补齐该来源的缺省：
 *    窗口、周末、时区；官方来源另补中国法定节假日）；
 * 2. 未配 → 官方来源走全局 `tierAt`（含节假日），订阅来源走**同一组官方窗口
 *    但不含中国节假日**——订阅厂商的倍率表里没有中国节假日这一项，套上去会
 *    把本该计倍率的时段误判成低谷。
 *
 * @param facts - 判档事实。
 * @param at - 判定时刻（epoch ms）。
 * @returns `peak` / `offPeak`。
 */
export function tierOf(facts: BandFacts, at: number): PriceTierId {
  const channel = facts.channel
  if (channel === undefined) return tierAt(at)
  const rule = ruleOf(facts)
  if (rule !== undefined) return customTier(at, effectiveRule(channel.source, rule))
  if (OFFICIAL_SOURCE_RE.test(channel.source)) return tierAt(at)
  // 订阅来源：与官方同一组峰段窗口（订阅厂商的倍率窗口即此），但不套中国节假日。
  return customTier(at, effectiveRule(channel.source, {}))
}

/**
 * 该来源 × 模型距离下一次档位切换还有多久（毫秒）。
 *
 * 复用客户端同源的倒计时实现（`scheduledCountdown`）——它已按「自定义规则」
 * 算切换点（含周末与节假日例外），与面板里显示的倒计时是同一份逻辑，不会
 * 出现「面板说还有 5 分钟、队列说还有 1 小时」的分裂。
 *
 * @param facts - 判档事实。
 * @param at - 判定时刻（epoch ms）。
 * @returns 距下次切换的毫秒数；无未来切换点时为 `Infinity`。
 */
export function nextSwitchMsOf(facts: BandFacts, at: number): number {
  const channel = facts.channel
  if (channel === undefined) {
    // 通道未知 → 官方全局窗口（含节假日）。
    return switchMsOf(scheduledCountdown(at, 'deepseek-metered'))
  }
  const rule = ruleOf(facts)
  if (rule !== undefined) {
    return switchMsOf(scheduledCountdown(at, 'deepseek-metered', effectiveRule(channel.source, rule)))
  }
  if (OFFICIAL_SOURCE_RE.test(channel.source)) {
    return switchMsOf(scheduledCountdown(at, 'deepseek-metered'))
  }
  // 订阅来源：按其倍率窗口倒计时（窗口与官方同，但不含中国节假日）。
  return switchMsOf(scheduledCountdown(at, 'deepseek-metered', effectiveRule(channel.source, {})))
}

/** 倒计时可能缺席（通道无窗口）——缺席时按「无切换点」处理（Infinity）。 */
function switchMsOf(countdown: { tier: PriceTierId; nextSwitchInMs: number } | null): number {
  return countdown?.nextSwitchInMs ?? Infinity
}
