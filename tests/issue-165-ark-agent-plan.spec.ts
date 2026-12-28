/**
 * issue #165：火山方舟 Agent Plan 额度适配器（GetAFPUsage）的接线与展示。
 *
 * 契约：
 * 1. 凭据不走路由 key（该接口只认 Access Key）：只从插件配置 `volcArkCredentialRef`
 *    指向的引用解析；没配、配了空串、引用解析不到，都保持「未配置」且不发请求；
 * 2. 配好之后，识别到的 Agent Plan 路由（`volcengine-agent-plan` / `ark-agent-plan` /
 *    `arkcli-agent-plan`）查 GetAFPUsage，四个窗口（5 小时 / 日 / 周 / 月）按真实响应映射；
 * 3. 新增的 `daily` 窗口种类在界面上的标签是「今日 / Today」，不是落到「计费周期」。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSubscriptionKeys } from '../src/index.ts'
import { collectSubscriptions, identifySubscriptionPlans } from '../src/subscriptions.ts'
import { planTypeOf } from '../src/client/plan-knowledge.ts'
import { SUBSCRIPTION_VENDORS_FOR_TEST, subscriptionVendorOf } from '../src/client/domain/subscription-vendors.ts'
import { subscriptionWindowLabel } from '../src/client/domain/kpi.ts'
import { en, zh } from '../src/client/locales.ts'

/**
 * 火山方舟 Agent Plan 的路由 id：同一套餐的不同写法。服务端适配器与显示名、
 * 客户端的厂商归组与套餐类型四处都必须认全——少一处，用户看到的就不是额度卡
 *（没适配器 →「额度接口未接入」；没归组 → 组名是裸 id；没套餐类型 → 标成「按量」）。
 * 新增写法时先加这里，用例会把漏改的表逐处指出来。
 */
const ARK_AGENT_PLAN_ROUTE_IDS = ['volcengine-agent-plan', 'ark-agent-plan', 'arkcli-agent-plan'] as const

const settingsWith = (providers: Record<string, unknown>): Parameters<typeof resolveSubscriptionKeys>[0] =>
  ({ describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }) as unknown as Parameters<typeof resolveSubscriptionKeys>[0]

type CredentialProvider = Parameters<typeof resolveSubscriptionKeys>[1]

/**
 * 凭据 seam 桩：按引用名返回值；名字不在表里返回 undefined（= 引用解析不到）。
 * 必须传整个对象（宿主按 `credentials.resolve(ref)` 调用，只传函数会被当成未配置）。
 */
function credentialsWith(values: Record<string, string>, onResolve?: (name: string) => void): CredentialProvider {
  return {
    resolve: async (ref: unknown) => {
      const name = String(ref)
      onResolve?.(name)
      return name in values ? { value: values[name] } : undefined
    },
  } as unknown as CredentialProvider
}

const AGENT_PLAN_ROUTE = { apiKeyEnv: 'ARK_AGENT_PLAN_API_KEY', models: [{ id: 'doubao-seed-1-8' }] }

afterEach(() => { vi.unstubAllGlobals() })

describe('resolveSubscriptionKeys 的方舟凭据接线', () => {
  it('resolves the configured ref into volcArkCredential and identifies the Agent Plan route', async () => {
    const resolved: string[] = []
    const { keys, identified } = await resolveSubscriptionKeys(
      settingsWith({ 'volcengine-agent-plan': AGENT_PLAN_ROUTE }),
      credentialsWith({ ARK_AFP_CREDENTIAL: 'AKLTark:c2VjcmV0' }, name => resolved.push(name)),
      'ARK_AFP_CREDENTIAL',
    )
    expect(keys.volcArkCredential).toBe('AKLTark:c2VjcmV0')
    expect(resolved).toContain('ARK_AFP_CREDENTIAL')
    expect(identified).toEqual([expect.objectContaining({ provider: 'volcengine-agent-plan', adapter: true, displayName: '火山方舟 Agent Plan' })])
  })

  it('leaves volcArkCredential empty when the ref is absent, blank or unresolvable', async () => {
    const base = settingsWith({ 'volcengine-agent-plan': AGENT_PLAN_ROUTE })
    const none = await resolveSubscriptionKeys(base, credentialsWith({}))
    expect(none.keys.volcArkCredential).toBe('')
    const blank = await resolveSubscriptionKeys(base, credentialsWith({ ARK_AFP_CREDENTIAL: 'AK:SK' }), '   ')
    expect(blank.keys.volcArkCredential).toBe('')
    const missing = await resolveSubscriptionKeys(base, credentialsWith({ OTHER: 'AK:SK' }), 'ARK_AFP_CREDENTIAL')
    expect(missing.keys.volcArkCredential).toBe('')
    // 引用解析不到不影响路由本身被识别（推理 key 另算）。
    expect(missing.identified.map(plan => plan.provider)).toEqual(['volcengine-agent-plan'])
  })
})

describe('Agent Plan 路由 id 在四处识别表里一致', () => {
  it('server adapter + display name, client vendor grouping and plan type all know every id', () => {
    for (const id of ARK_AGENT_PLAN_ROUTE_IDS) {
      // 服务端：识别为订阅且挂了适配器（否则行是「额度接口未接入」）。
      expect(identifySubscriptionPlans({ [id]: { apiKeyEnv: 'ARK_AGENT_PLAN_API_KEY' } }), id)
        .toEqual([{ provider: id, displayName: '火山方舟 Agent Plan', adapter: true }])
      // 客户端：归到「字节豆包」厂商组（否则组名是裸 id）。
      expect(SUBSCRIPTION_VENDORS_FOR_TEST[id], id).toBe('字节豆包')
      expect(subscriptionVendorOf(id), id).toBe('字节豆包')
      // 套餐类型是订阅制（否则卡片标成「按量」）。
      expect(planTypeOf(id), id).toBe('code')
    }
  })

  it('does not adopt other agent-plan ids by suffix (the vendor is never guessed)', () => {
    expect(identifySubscriptionPlans({ 'my-agent-plan': { hasModels: true } })).toEqual([
      { provider: 'my-agent-plan', displayName: 'my-agent-plan', adapter: false },
    ])
    expect(planTypeOf('my-agent-plan')).toBe('token')
  })
})

describe('Agent Plan 行的端到端（识别 → 取凭据 → 查询）', () => {
  it('sends nothing while unconfigured, then maps the four windows once the ref resolves (reporter route id arkcli-agent-plan)', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ResponseMetadata: { RequestId: 'r' },
        Result: {
          PlanType: 'medium',
          AFPFiveHour: { Quota: 10000, Used: 0, ResetTime: 1798397618000, SubscribeTime: 1798000000000 },
          AFPDaily: { Quota: 50000, Used: 115, ResetTime: 1798387200000, SubscribeTime: 1798000000000 },
          AFPWeekly: { Quota: 35000, Used: 35000, ResetTime: 1798387200000, SubscribeTime: 1798000000000 },
          AFPMonthly: { Quota: 100000, Used: 49783.058, ResetTime: 1800374399000, SubscribeTime: 1798000000000 },
        },
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    // issue #165 报告者的路由 id。
    const settings = settingsWith({ 'arkcli-agent-plan': AGENT_PLAN_ROUTE })

    const off = await resolveSubscriptionKeys(settings, credentialsWith({}))
    const before = await collectSubscriptions(off.keys, off.identified.filter(plan => plan.adapter))
    expect(before[0]).toMatchObject({ provider: 'arkcli-agent-plan', status: 'not-configured', windows: [] })
    expect((before[0] as { hint?: string }).hint).toContain('AK:SK')
    expect(fetchMock).not.toHaveBeenCalled()

    const on = await resolveSubscriptionKeys(settings, credentialsWith({ ARK_AFP_CREDENTIAL: 'AKLTark:c2VjcmV0' }), 'ARK_AFP_CREDENTIAL')
    const after = await collectSubscriptions(on.keys, on.identified.filter(plan => plan.adapter))
    expect(after[0]).toMatchObject({ provider: 'arkcli-agent-plan', displayName: '火山方舟 Agent Plan', status: 'ok', plan: 'medium' })
    expect(after[0]?.windows.map(window => [window.kind, window.usedPercent])).toEqual([
      ['session', 0], ['daily', 0.2], ['weekly', 100], ['billing', 49.8],
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('daily 窗口种类的界面标签', () => {
  const tOf = (table: Record<string, string>) => (key: string): string => table[key] ?? key

  it('labels every window kind in both languages (daily never falls back to billing)', () => {
    const kinds = ['session', 'daily', 'weekly', 'monthly', 'billing'] as const
    expect(kinds.map(kind => subscriptionWindowLabel(kind, tOf(zh as Record<string, string>)))).toEqual(['本次', '今日', '本周', '本月', '计费周期'])
    expect(kinds.map(kind => subscriptionWindowLabel(kind, tOf(en as Record<string, string>)))).toEqual(['Current', 'Today', 'Weekly', 'Monthly', 'Billing'])
  })
})
