import { describe, expect, it } from 'vitest'
import { createBillingPanelCapability } from '../src/client/panel-capability.ts'

describe('左侧主面板能力（issue #144）', () => {
  it('只有 main 与导航同时就绪才发布可用，重复状态不重复通知', () => {
    const capability = createBillingPanelCapability()
    let calls = 0
    const unsubscribe = capability.subscribe(() => { calls += 1 })

    expect(capability.available()).toBe(false)
    capability.setMain(true)
    expect(capability.available()).toBe(false)
    expect(calls).toBe(0)
    capability.setNavigation(true)
    expect(capability.available()).toBe(true)
    expect(calls).toBe(1)
    capability.setNavigation(true)
    expect(calls).toBe(1)
    capability.setMain(false)
    expect(capability.available()).toBe(false)
    expect(calls).toBe(2)

    unsubscribe()
    capability.setMain(true)
    expect(calls).toBe(2)
  })
})
