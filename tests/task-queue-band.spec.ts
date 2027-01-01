/**
 * 低谷队列的**按来源判档**（issue #143）。
 *
 * 报告者实测发现：①订阅通道（如 `dsh-opencode-go`）的模型目录里确实带峰谷
 * 倍率（`deepseek-v4.1-flash` / `deepseek-v4-pro` 在 UTC 周一至周五
 * 01:00–04:00 / 06:00–10:00 时 `factor: 2`，其余为 1，即北京时间
 * 09:00–12:00 / 14:00–18:00 倍率 2）；②插件的「按模型配峰谷时段」已经能让
 * 这些模型进入配置，但队列此前硬过滤官方路由且用全局 `tierAt` 判档——
 * 用户配了、计费认了、队列不认。
 *
 * 本剧本锁住三条口径：
 * 1. **候选扩展**：订阅路由的模型进候选，且标注「省额度」；官方按量通道标注
 *    「省现金」；中转站与未知路由仍然 fail closed。
 * 2. **逐任务判档**：不同来源同一时刻可以处于不同档位，队列按**任务自己的**
 *    来源放行；官方来源含中国节假日，订阅来源不含。
 * 3. **用户配置优先**：配了该来源 × 模型的时段就用它。
 */

import { describe, expect, it } from 'vitest'
import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { nextSwitchMsOf, tierOf } from '../src/task-queue-band.ts'
import { scheduleKey, type PeakSchedule } from '../src/peak-schedule.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

/** 周二北京时间 10:00 → 官方峰段内（09:00–12:00）。 */
const PEAK = Date.UTC(2026, 9, 27, 2, 0)
/** 周二北京时间 12:30 → 官方谷段（12:00–14:00）。 */
const OFF_PEAK = Date.UTC(2026, 9, 27, 4, 30)
/** 周二北京时间 08:00 → 官方谷段（00:00–09:00）。 */
const EARLY_OFF_PEAK = Date.UTC(2026, 9, 27, 0, 0)

/** 官方按量通道（宿主内置，不在 llm-pi-ai 路由表里）。 */
const OFFICIAL = { source: 'direct:deepseek-official', saving: 'cash' as const }
/** 订阅通道（插件注册的直连订阅）。 */
const SUBSCRIPTION = { source: 'direct:dsh-opencode-go', saving: 'quota' as const }

describe('按来源判档（issue #143）', () => {
  it('官方按量通道沿用全局窗口：峰段判峰、谷段判谷、周末判谷', () => {
    expect(tierOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, PEAK)).toBe('peak')
    expect(tierOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, OFF_PEAK)).toBe('offPeak')
    expect(tierOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, EARLY_OFF_PEAK)).toBe('offPeak')
    // 周六 10:00（北京时间）→ 周末全天谷。
    expect(tierOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, Date.UTC(2026, 9, 24, 2, 0))).toBe('offPeak')
  })

  it('订阅通道按厂商倍率窗口：峰段判峰、谷段判谷，且不受中国节假日影响', () => {
    expect(tierOf({ channel: SUBSCRIPTION, schedule: undefined, catalogKey: 'flash' }, PEAK)).toBe('peak')
    expect(tierOf({ channel: SUBSCRIPTION, schedule: undefined, catalogKey: 'flash' }, OFF_PEAK)).toBe('offPeak')
    // 2026-10-01 是中国法定节假日：官方通道判谷（官方价表含节假日），
    // 订阅通道仍判峰——订阅厂商的倍率表里没有中国节假日这一项。
    const holiday = Date.UTC(2026, 9, 1, 2, 0)
    expect(tierOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, holiday)).toBe('offPeak')
    expect(tierOf({ channel: SUBSCRIPTION, schedule: undefined, catalogKey: 'flash' }, holiday)).toBe('peak')
  })

  it('元旦仅官方来源继承假日，显式清空假期仍按窗口判档', () => {
    const at = Date.parse('2027-01-01T10:00:00+08:00')
    const key = scheduleKey(OFFICIAL.source, 'flash')
    const facts = { channel: OFFICIAL, catalogKey: 'flash', schedule: undefined }
    const inherited = { ...facts, schedule: { version: 2 as const, models: { [key]: { utcOffsetMinutes: 480 } } } }
    for (const task of [facts, inherited]) {
      expect(tierOf(task, at)).toBe('offPeak')
      expect(nextSwitchMsOf(task, at)).toBe(71 * 3_600_000)
    }
    expect(tierOf({ ...facts, channel: SUBSCRIPTION }, at)).toBe('peak')
    expect(tierOf({ ...facts, schedule: { version: 2, models: { [key]: { holidays: [] } } } }, at)).toBe('peak')
  })

  it('用户为该来源 × 模型配的时段优先于来源默认窗口', () => {
    const schedule: PeakSchedule = {
      version: 2,
      models: {
        // 把订阅通道的峰段挪到 00:00–06:00（北京时间），与默认的 09:00–12:00 不同。
        [scheduleKey(SUBSCRIPTION.source, 'flash')]: { windows: [0, 360, 480, 600] },
      },
    }
    // 10:00 北京时间：默认窗口是峰，配了自定义窗口后是谷。
    expect(tierOf({ channel: SUBSCRIPTION, schedule: undefined, catalogKey: 'flash' }, PEAK)).toBe('peak')
    expect(tierOf({ channel: SUBSCRIPTION, schedule, catalogKey: 'flash' }, PEAK)).toBe('offPeak')
    // 别的模型不受这条规则影响（键含来源 × 模型）。
    expect(tierOf({ channel: SUBSCRIPTION, schedule, catalogKey: 'pro' }, PEAK)).toBe('peak')
  })

  it('不同来源同一时刻可以处于不同档位（这是按来源判档的意义）', () => {
    const schedule: PeakSchedule = {
      version: 2,
      models: { [scheduleKey(SUBSCRIPTION.source, 'flash')]: { windows: [0, 360] } },
    }
    expect(tierOf({ channel: OFFICIAL, schedule, catalogKey: 'flash' }, PEAK)).toBe('peak')
    expect(tierOf({ channel: SUBSCRIPTION, schedule, catalogKey: 'flash' }, PEAK)).toBe('offPeak')
  })

  it('通道未知时回落到官方全局窗口（与旧行为逐字一致）', () => {
    expect(tierOf({ channel: undefined, schedule: undefined, catalogKey: 'flash' }, PEAK)).toBe('peak')
    expect(tierOf({ channel: undefined, schedule: undefined, catalogKey: 'flash' }, OFF_PEAK)).toBe('offPeak')
  })

  it('倒计时随来源与规则变化，且恒为非负', () => {
    const official = nextSwitchMsOf({ channel: OFFICIAL, schedule: undefined, catalogKey: 'flash' }, PEAK)
    expect(official).toBeGreaterThan(0)
    expect(official).toBeLessThanOrEqual(12 * 60 * 60 * 1000)
    // 订阅来源的窗口与官方同 → 同一个时刻的切换点也相同。
    expect(nextSwitchMsOf({ channel: SUBSCRIPTION, schedule: undefined, catalogKey: 'flash' }, PEAK)).toBe(official)
    // 配了自定义窗口后切换点随规则走。
    const schedule: PeakSchedule = {
      version: 2,
      models: { [scheduleKey(SUBSCRIPTION.source, 'flash')]: { windows: [0, 360, 480, 600] } },
    }
    const custom = nextSwitchMsOf({ channel: SUBSCRIPTION, schedule, catalogKey: 'flash' }, PEAK)
    expect(custom).toBeGreaterThan(0)
    expect(custom).not.toBe(official)
  })
})
