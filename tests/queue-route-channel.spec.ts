/** 队列的路由 → 来源桶解析（issue #143 第二轮）：与峰谷发现页同口径。 */

import { describe, expect, it } from 'vitest'
import { queueRouteChannel } from '../src/queue-route-channel.ts'
import { DEEPSEEK_PLATFORM_ROUTE } from '../src/pricing-shared.ts'

/** 报告者现场（issue #143）：pi 路由 `opencode-go`（site 桶）+ 插件注册通道 `dsh-opencode-go`。 */
function reporterInputs(overrides: {
  piViews?: Readonly<Record<string, { baseURL?: string }>>
  registeredIds?: ReadonlySet<string>
  subscription?: boolean
} = {}) {
  return {
    piViews: {
      'opencode-go': { baseURL: 'https://opencode.ai' },
      ...overrides.piViews,
    },
    registeredIds: new Set(['deepseek-official', 'dsh-opencode-go']),
    subscription: false,
    ...overrides,
  }
}

describe('queueRouteChannel（issue #143 第二轮）', () => {
  it('宿主内置官方按量通道按直连归位、省现金（不在 llm-pi-ai 也不落 unknown）', () => {
    const inputs = reporterInputs({ registeredIds: new Set() })
    expect(queueRouteChannel(DEEPSEEK_PLATFORM_ROUTE, inputs)).toEqual({
      source: 'direct:deepseek-official',
      saving: 'cash',
    })
  })

  it('插件注册通道（llm-pi-ai 之外）按宿主 llm registry 补全为直连——峰谷设置页写的 direct:<route> 规则队列查得到', () => {
    const inputs = reporterInputs()
    const channel = queueRouteChannel('dsh-opencode-go', inputs)
    expect(channel).toEqual({ source: 'direct:dsh-opencode-go', saving: 'schedule' })
    // 用户配了时段后，判档即走这份来源桶（与峰谷设置页同键）。
    expect(channel!.source).toBe('direct:dsh-opencode-go')
  })

  it('既不在 llm-pi-ai 也不在宿主 registry → unknown → undefined（fail closed 不变）', () => {
    const inputs = reporterInputs({ registeredIds: new Set(['something-else']) })
    expect(queueRouteChannel('ghost-route', inputs)).toBeUndefined()
  })

  it('历史账单保留的 unresolved 来源不能用于排程，即使同名路由仍在 registry', () => {
    const inputs = reporterInputs({
      piViews: { 'my relay': { baseURL: 'relay.example.com' } },
      registeredIds: new Set(['my relay']),
    })
    expect(queueRouteChannel('my relay', inputs)).toBeUndefined()
  })

  it.each(['openai+compat', 'my relay', '中转/1'])('特殊名称 %s 按登记来源归位，站点配置优先', route => {
    const inputs = reporterInputs({ registeredIds: new Set([route]) })
    expect(queueRouteChannel(route, inputs)).toEqual({ source: `direct:${route}`, saving: 'schedule' })
    const piViews = { [route]: { baseURL: 'https://relay.example.com/v1' } }
    expect(queueRouteChannel(route, { ...inputs, piViews })).toEqual({ source: 'site:https://relay.example.com', saving: 'cash' })
  })

  it('llm-pi-ai 路由带 baseURL → site 桶省现金；无 baseURL → 直连但只声明「按配置排程」（口径不变）', () => {
    const inputs = reporterInputs({
      piViews: {
        'relay-x': { baseURL: 'https://relay.example.com' },
        'deepseek-direct': {},
      },
    })
    expect(queueRouteChannel('relay-x', inputs)).toEqual({ source: 'site:https://relay.example.com', saving: 'cash' })
    expect(queueRouteChannel('deepseek-direct', inputs)).toEqual({ source: 'direct:deepseek-direct', saving: 'schedule' })
  })

  it('订阅豁免集合成员省额度（quota）——同一来源同一桶，只换「省什么」', () => {
    const inputs = reporterInputs({ subscription: true })
    expect(queueRouteChannel('opencode-go', inputs)).toEqual({ source: 'site:https://opencode.ai', saving: 'quota' })
  })

  it('报告者的两条来源并存时解析为两个不同来源桶，互不串线', () => {
    const inputs = reporterInputs()
    const pi = queueRouteChannel('opencode-go', inputs)
    const plugin = queueRouteChannel('dsh-opencode-go', inputs)
    expect(pi!.source).toBe('site:https://opencode.ai')
    expect(plugin!.source).toBe('direct:dsh-opencode-go')
    expect(pi!.source).not.toBe(plugin!.source)
  })
})
