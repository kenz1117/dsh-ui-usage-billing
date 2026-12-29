/**
 * issue #171：第三方插件 `dsh-opencode-go` 自己注册的 OpenCode Go 订阅直连。
 *
 * 现场（报告者，1.8.18 × 宿主 0.4.0-rc.1）：会话日志 `request/header` 的
 * `config.provider` 记为 `dsh-opencode-go`（不是 llm-pi-ai 路由名 `opencode-go`）。
 * 聚合层的订阅判定是显式集合（`DEFAULT_SUBSCRIPTION_PROVIDERS`），里面没有它；
 * 它又在宿主 llm registry 里登记过，拿到 direct 视图 → 按目录价计费：实测「直连
 * dsh-opencode-go」行虚增实付约 ¥17.9，订阅折算的「今日」恒为 ¥0。
 *
 * 契约：
 * 1. 聚合层：默认订阅集合认 `dsh-opencode-go` → 费用记 0、标 `plan`、带逐笔分档的
 *    `planTierTokens`（折算卡片按 `cell.plan` 选格，不看 provider）；
 * 2. 显式 `subscriptionProviders` 是替换语义（README 已写明）：不含它时仍按量计费；
 * 3. 四处登记 + 凭据来源：显示名、额度适配器、厂商归组、plan 类型、key 来源——少一处
 *    用户看到的就不对（#165 同一类教训）；
 * 4. 队列侧随之从「按配置排程」变成「省额度」；
 * 5. 默认集合变化进聚合指纹 → 存量账本行自动重折（日志仍在的会话费用归零）；
 * 6. 只认这个确切 id：`dsh-opencode` / `dsh-opencode-zen` 这类名字不猜（可能是按量）。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import {
  aggregateUsage, configFingerprint, dayStamp, DEFAULT_SEARCH_CALL_ESTIMATE_CNY, DEFAULT_SUBSCRIPTION_PROVIDERS,
  type UsagePersistence,
} from '../src/aggregate.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import {
  collectSubscriptions, EMPTY_SUBSCRIPTION_KEYS, identifySubscriptionPlans, isSubscriptionProviderId, resolveSubscriptionAccess,
} from '../src/subscriptions.ts'
import { normalizePlanProvider, planTypeOf } from '../src/client/plan-knowledge.ts'
import { SUBSCRIPTION_VENDORS_FOR_TEST, subscriptionVendorOf } from '../src/client/domain/subscription-vendors.ts'
import { queueRouteChannel } from '../src/queue-route-channel.ts'

// client 侧的计价层要先装上内置目录（否则 `deepseek-v4.1-flash` 落目录外、计不出费用）。
applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

const PLUGIN_PROVIDER = 'dsh-opencode-go'

function header(seq: number, model: string, provider: string): SessionEvent {
  return {
    type: 'request/header', seq, time: 1_000,
    data: { header: { config: { provider, model, reasoningEffort: 'high', maxTokens: 256_000 }, version: 1, id: 's', createdAt: 0, cwd: '/tmp', agentPreset: 'standard' }, reason: 'initial' },
  } as unknown as SessionEvent
}

function message(seq: number, time: number, usage: TokenUsage): SessionEvent {
  return {
    type: 'assistant/message', seq, time,
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [] }, usage },
  } as unknown as SessionEvent
}

const USAGE: TokenUsage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 20 }

function fakePersistence(logs: Record<string, SessionEvent[]>): UsagePersistence {
  // readFrom 的返回带 inheritedEventCount（fork 血缘边界），与 aggregate.spec.ts 的桩同形。
  return {
    list: async () => Object.keys(logs).map(id => ({ id })),
    readFrom: async (id: SessionId, fromSeq: number) => ({
      meta: { id },
      inheritedEventCount: 0,
      events: (logs[id] ?? []).filter(event => event.seq >= fromSeq),
    }),
  } as unknown as UsagePersistence
}

/** 报告者的现场：一条经插件直连发出的调用。 */
const PLUGIN_SESSION: Record<string, SessionEvent[]> = {
  'session-ocg': [header(1, 'deepseek-v4.1-flash', PLUGIN_PROVIDER), message(2, Date.UTC(2026, 11, 29, 4, 30), USAGE)],
}

afterEach(() => { vi.unstubAllGlobals() })

describe('聚合层：插件直连的 OpenCode Go 调用按订阅计（issue #171）', () => {
  it('默认订阅集合认 dsh-opencode-go：费用记 0、标 plan、进 direct 桶', async () => {
    const stats = await aggregateUsage(fakePersistence(PLUGIN_SESSION))
    expect(stats.total.cost).toBe(0)
    expect(stats.total.calls).toBe(1)
    expect(stats.byModel.flash?.cost).toBe(0)
    expect(stats.byModel.flash?.plan).toBe(true)
    const cell = stats.byDayModelsSite?.[dayStamp(Date.UTC(2026, 11, 29, 4, 30))]?.flash?.[`direct:${PLUGIN_PROVIDER}`]
    expect(cell).toMatchObject({ calls: 1, cost: 0, officialCalls: 0, plan: true })
  })

  it('带逐笔分档的 planTierTokens——折算卡片据此算出「今日」金额，不再全 ¥0', async () => {
    // 2026-12-15 为周二，高峰边界是北京时间 12:00（UTC 04:00）；两次调用取边界前后各 30 秒
    //（显式 UTC 时刻，任何时区的机器上都落在同一个本地日）。
    const peakMs = Date.UTC(2026, 11, 15, 3, 59, 30)
    const offPeakMs = Date.UTC(2026, 11, 15, 4, 0, 30)
    const stats = await aggregateUsage(fakePersistence({
      'session-ocg': [
        header(1, 'deepseek-v4.1-flash', PLUGIN_PROVIDER),
        message(2, peakMs, { inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 3_000, cacheWriteTokens: 0 }),
        message(3, offPeakMs, { inputTokens: 2_000, outputTokens: 400, cacheReadTokens: 5_000, cacheWriteTokens: 0 }),
      ],
    }))
    const cell = stats.byDayModelsSite?.[dayStamp(peakMs)]?.flash?.[`direct:${PLUGIN_PROVIDER}`]
    expect(cell?.planTierTokens?.peak).toEqual({ input: 4_000, output: 200, cacheHit: 3_000, cacheMiss: 1_000 })
    expect(cell?.planTierTokens?.offPeak).toEqual({ input: 7_000, output: 400, cacheHit: 5_000, cacheMiss: 2_000 })
    expect(stats.byTurn?.[0]?.planSite).toBe(`direct:${PLUGIN_PROVIDER}`)
  })

  it('修复前的口径（显式集合不含它）：登记过的 adapter 通道按目录价计费', async () => {
    // 显式 subscriptionProviders 是替换语义——自定义时要把默认项写全，否则被移出的订阅通道
    // 会被拉回按量计费（README 已写明）。这条用例钉住这个边界。
    const withoutIt = [...DEFAULT_SUBSCRIPTION_PROVIDERS].filter(id => id !== PLUGIN_PROVIDER)
    const stats = await aggregateUsage(fakePersistence(PLUGIN_SESSION), {
      subscriptionProviders: withoutIt,
      resolveRegisteredProviders: () => new Set([PLUGIN_PROVIDER]),
    })
    expect(stats.total.cost).toBeGreaterThan(0)
    expect(stats.byModel.flash?.plan).toBeUndefined()
  })
})

describe('dsh-opencode-go 在各处识别表里一致（issue #171）', () => {
  it('默认订阅集合与订阅卡判定都认它', () => {
    expect(DEFAULT_SUBSCRIPTION_PROVIDERS).toContain(PLUGIN_PROVIDER)
    expect(isSubscriptionProviderId(PLUGIN_PROVIDER)).toBe(true)
  })

  it('只认这个确切 id——其它 dsh-opencode* 名字不猜（可能是按量）', () => {
    expect(isSubscriptionProviderId('dsh-opencode')).toBe(false)
    expect(isSubscriptionProviderId('dsh-opencode-zen')).toBe(false)
    expect(DEFAULT_SUBSCRIPTION_PROVIDERS).not.toContain('dsh-opencode')
  })

  it('订阅卡：显示名 + 额度适配器 + key 来源（llm-pi-ai 里以它命名的路由也能查额度）', async () => {
    expect(identifySubscriptionPlans({ [PLUGIN_PROVIDER]: { apiKeyEnv: 'OCG_API_KEY' } })).toEqual([
      { provider: PLUGIN_PROVIDER, displayName: 'OpenCode Go', adapter: true },
    ])
    const { keys, keyConfigured } = await resolveSubscriptionAccess(
      { [PLUGIN_PROVIDER]: { apiKeyEnv: 'OCG_API_KEY' } },
      async name => (name === 'OCG_API_KEY' ? 'oc-go-token' : undefined),
    )
    expect(keys.opencodeApiKey).toBe('oc-go-token')
    expect(keyConfigured.has(PLUGIN_PROVIDER)).toBe(true)

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ usage: { rolling: { percent: 10 }, weekly: { percent: 30 }, monthly: { percent: 50 } } }),
    })))
    const quotas = await collectSubscriptions(
      { ...EMPTY_SUBSCRIPTION_KEYS, opencodeApiKey: 'oc-go-token' },
      [{ provider: PLUGIN_PROVIDER }],
    )
    expect(quotas[0]).toMatchObject({ provider: PLUGIN_PROVIDER, displayName: 'OpenCode Go', status: 'ok' })
    expect(quotas[0]?.windows.map(window => [window.kind, window.usedPercent])).toEqual([
      ['session', 10], ['weekly', 30], ['monthly', 50],
    ])
  })

  it('两条路由都配了 key 时仍以既有的 opencode-go 为准（存量行为不变）', async () => {
    const { keys } = await resolveSubscriptionAccess(
      { 'opencode-go': { apiKeyEnv: 'GO_KEY' }, [PLUGIN_PROVIDER]: { apiKeyEnv: 'OCG_KEY' } },
      async name => ({ GO_KEY: 'go-token', OCG_KEY: 'ocg-token' })[name],
    )
    expect(keys.opencodeApiKey).toBe('go-token')
  })

  it('客户端：归到 OpenCode 厂商组，plan 类型是订阅制并归一到 opencode-go', () => {
    expect(SUBSCRIPTION_VENDORS_FOR_TEST[PLUGIN_PROVIDER]).toBe('OpenCode')
    expect(subscriptionVendorOf(PLUGIN_PROVIDER)).toBe('OpenCode')
    expect(normalizePlanProvider(PLUGIN_PROVIDER)).toBe('opencode-go')
    expect(planTypeOf(PLUGIN_PROVIDER)).toBe('code')
  })

  it('队列侧：订阅集合成员省额度（quota），不再是「按你配置的时段排程」', () => {
    const inputs = { piViews: {}, registeredIds: new Set([PLUGIN_PROVIDER]), subscription: true }
    expect(queueRouteChannel(PLUGIN_PROVIDER, inputs)).toEqual({ source: `direct:${PLUGIN_PROVIDER}`, saving: 'quota' })
    // 不在集合里时口径不变（只声明按配置排程）。
    expect(queueRouteChannel(PLUGIN_PROVIDER, { ...inputs, subscription: false })).toEqual({ source: `direct:${PLUGIN_PROVIDER}`, saving: 'schedule' })
  })

  it('默认集合的变化进聚合指纹 → 存量账本行自动重折，日志仍在的会话费用归零', () => {
    const before = new Set([...DEFAULT_SUBSCRIPTION_PROVIDERS].filter(id => id !== PLUGIN_PROVIDER))
    const fingerprintOf = (set: ReadonlySet<string>) =>
      configFingerprint(set, undefined, {}, DEFAULT_SEARCH_CALL_ESTIMATE_CNY, {}, new Set())
    expect(fingerprintOf(new Set(DEFAULT_SUBSCRIPTION_PROVIDERS))).not.toBe(fingerprintOf(before))
  })
})
