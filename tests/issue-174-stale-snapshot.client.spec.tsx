// @vitest-environment jsdom
/**
 * issue #174：宿主慢聚合时只能返回 stale 快照，客户端此前在已有数据后丢弃
 * 一切 stale 响应——连 `updatedAt` 更新的那份也被丢掉，侧栏「今日消耗 Token」
 * 停在启动时的 0。现在只拒绝不比现有数据更新的 stale 快照。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useBillingData } from '../src/client/api/use-billing-data.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** usage-stats 文档：`updatedAt` 决定新旧，`stale` 决定是否带 staleSnapshot 标记。 */
function usageDoc(updatedAt: number, calls: number, stale: boolean) {
  return {
    updatedAt,
    total: { calls, input: 10 * calls, output: 5 * calls, cacheHit: 0, cacheMiss: 10 * calls, cost: 0.1 * calls, reasoning: 0 },
    byModel: {},
    byDay: {},
    byDayModels: {},
    ...(stale ? { staleSnapshot: true } : {}),
  }
}

function stubStatsSequence(docs: ReturnType<typeof usageDoc>[]) {
  let step = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/usage-stats')) {
      const doc = docs[Math.min(step, docs.length - 1)]
      step += 1
      return Response.json(doc)
    }
    return Response.json({ balances: [], quotas: [] })
  }))
  return () => step
}

it('accepts a newer stale snapshot over older data, still rejects non-newer stale ones (issue #174)', async () => {
  const steps = stubStatsSequence([
    usageDoc(100, 0, false), // 启动时：今天还没有调用
    usageDoc(200, 1, true),  // 慢聚合下的较新 stale 快照
    usageDoc(300, 2, true),  // 更新的 stale 快照
    usageDoc(250, 9, true),  // 时间戳倒退：拒绝
    usageDoc(300, 9, true),  // 时间戳相同：拒绝
  ])
  const { result } = renderHook(() => useBillingData())
  const load = () => act(async () => { result.current.reloadStats(true) })

  await load()
  expect(result.current.usage.data?.total.calls).toBe(0)
  expect(result.current.usage.stale).toBe(false)

  await load()
  // 较新的 stale 快照替换旧数据，并保持「数据滞后」标记。
  expect(result.current.usage.data?.total.calls).toBe(1)
  expect(result.current.usage.stale).toBe(true)

  await load()
  expect(result.current.usage.data?.total.calls).toBe(2)
  expect(result.current.usage.stale).toBe(true)

  await load()
  expect(result.current.usage.data?.total.calls).toBe(2)
  expect(result.current.usage.stale).toBe(true)

  await load()
  expect(result.current.usage.data?.total.calls).toBe(2)
  expect(result.current.usage.stale).toBe(true)
  expect(steps()).toBe(5)
})
