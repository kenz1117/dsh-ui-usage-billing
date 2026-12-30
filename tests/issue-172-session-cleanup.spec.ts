/**
 * issue #172：会话明细清理（隐藏 / 清空 / 恢复）+ 可选的「清理后从总额扣除」。
 *
 * 契约：
 * 1. 清理名单与开关由服务端持久化（聚合层要用它决定是否把会话合并进总额桶）；
 * 2. 开关默认关：清理只隐藏会话明细行，总额 / 日趋势 / 模型用量不变（与官方账单一致）；
 * 3. 开关打开：被清理会话整条折叠不进任何总额桶（总览、日趋势、模型、站点、性能…），
 *    同时不再出现在会话明细里；
 * 4. 清理名单变化（revision 变化）让聚合 TTL 缓存立即失效，改完马上重算；
 * 5. 清理可恢复：恢复只清名单，不动开关。
 */

import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { createUsageAggregator, type UsagePersistence } from '../src/aggregate.ts'
import { openHiddenSessionsStore } from '../src/hidden-sessions-store.ts'
import { registerSessionCleanupRoute, type SessionCleanupDeps } from '../src/routes/session-cleanup.ts'

const headed = (seq: number, model: string, provider = 'deepseek-official'): SessionEvent => ({
  type: 'request/header', seq, time: 1_000,
  data: { header: { config: { provider, model, reasoningEffort: 'high', maxTokens: 256_000 }, version: 1, id: 's', createdAt: 0, cwd: '/tmp', agentPreset: 'standard' }, reason: 'initial' },
} as unknown as SessionEvent)

const message = (seq: number, time: number, usage: TokenUsage): SessionEvent => ({
  type: 'assistant/message', seq, time,
  data: { turn: 1, step: 1, message: { role: 'assistant', content: [] }, usage },
} as unknown as SessionEvent)

const USAGE: TokenUsage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 }

function fakePersistence(logs: Record<string, SessionEvent[]>): UsagePersistence {
  return {
    list: async () => Object.keys(logs).map(id => ({ id })),
    readFrom: async (id: SessionId, fromSeq: number) => ({
      meta: { id },
      inheritedEventCount: 0,
      events: (logs[id] ?? []).filter(event => event.seq >= fromSeq),
    }),
    // 固定 stamp：日志未变的会话可在后续聚合命中折叠缓存（无 stamp 的替身会走
    // 增量游标、假 readFrom 返回空段导致会话被丢弃，与真实持久层行为不符）。
    stampOf: async (id: SessionId) => `stamp-${id}`,
  } as unknown as UsagePersistence
}

const LOGS = {
  a: [headed(1, 'deepseek-v4-flash'), message(2, 2_000, USAGE)],
  b: [headed(1, 'deepseek-v4-flash'), message(2, 2_000, USAGE)],
}

describe('hidden sessions store (issue #172)', () => {
  const dirs: string[] = []
  const tempPath = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'billing-hidden-'))
    dirs.push(dir)
    return join(dir, 'hidden.json')
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('hides idempotently, restores, toggles deduction, and survives restart', async () => {
    const path = tempPath()
    const store = openHiddenSessionsStore(path)
    expect(store.summary()).toEqual({ count: 0, excludeFromTotals: false })
    expect(store.snapshot().revision).toBe(0)

    await store.hide(['a', 'a'])
    expect(store.summary()).toEqual({ count: 1, excludeFromTotals: false })
    expect(store.snapshot().ids.has('a')).toBe(true)
    const firstRev = store.snapshot().revision
    // 重复 hide 同一 id 不再换代、不再落盘写放大。
    await store.hide(['a'])
    expect(store.snapshot().revision).toBe(firstRev)

    await store.hide(['b'])
    expect(store.summary().count).toBe(2)
    await store.setExcludeFromTotals(true)
    expect(store.summary()).toEqual({ count: 2, excludeFromTotals: true })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, ids: ['a', 'b'], excludeFromTotals: true })

    await store.restore()
    expect(store.summary()).toEqual({ count: 0, excludeFromTotals: true })

    const reopened = openHiddenSessionsStore(path)
    expect(reopened.summary()).toEqual({ count: 0, excludeFromTotals: true })
  })

  it('falls back to an empty list for a corrupt file and still accepts writes', async () => {
    const path = tempPath()
    writeFileSync(path, 'not json')
    const store = openHiddenSessionsStore(path)
    expect(store.summary()).toEqual({ count: 0, excludeFromTotals: false })
    await store.hide(['x'])
    expect(store.summary().count).toBe(1)
    expect(openHiddenSessionsStore(path).summary().count).toBe(1)
  })
})

describe('aggregator session cleanup (issue #172)', () => {
  it('hide-only removes the session row without touching any total', async () => {
    const aggregator = createUsageAggregator(fakePersistence(LOGS), {
      resolveHiddenSessions: () => ({ ids: new Set(['a']), excludeFromTotals: false, revision: 1 }),
    })
    const doc = await aggregator.aggregate()
    expect(doc.total.calls).toBe(2)
    expect(doc.bySession.map(row => row.id)).toEqual(['b'])
    expect(doc.bySessionTotal).toBe(1)
    const dayTotal = Object.values(doc.byDay).reduce((sum, cell) => sum + cell.calls, 0)
    expect(dayTotal).toBe(2)
    // 只隐藏明细行：每轮费用（趋势 Tab）等其他口径照常包含被清理会话。
    expect(doc.byTurn?.some(row => row.sessionId === 'a')).toBe(true)
  })

  it('deduct mode removes the session from every aggregate bucket', async () => {
    const aggregator = createUsageAggregator(fakePersistence(LOGS), {
      resolveHiddenSessions: () => ({ ids: new Set(['a']), excludeFromTotals: true, revision: 1 }),
    })
    const doc = await aggregator.aggregate()
    expect(doc.total.calls).toBe(1)
    expect(Object.values(doc.byModel).reduce((sum, cell) => sum + cell.calls, 0)).toBe(1)
    expect(Object.values(doc.byDay).reduce((sum, cell) => sum + cell.calls, 0)).toBe(1)
    expect(doc.bySession.map(row => row.id)).toEqual(['b'])
    expect(doc.bySessionTotal).toBe(1)
    expect(doc.byTurn?.every(row => row.sessionId === 'b')).toBe(true)
    expect(doc.byWorkspace?.reduce((sum, row) => sum + row.calls, 0)).toBe(1)
    expect((doc.perf?.byModel['deepseek-v4-flash']?.samples ?? 0)).toBeLessThanOrEqual(1)
  })

  it('revision change invalidates the TTL cache and keeps known ids for clear-all', async () => {
    let hidden = { ids: new Set<string>(), excludeFromTotals: false, revision: 1 }
    const aggregator = createUsageAggregator(fakePersistence(LOGS), {
      resolveHiddenSessions: () => hidden,
    })
    const before = await aggregator.aggregate()
    expect(before.total.calls).toBe(2)
    expect(aggregator.knownSessionIds().sort()).toEqual(['a', 'b'])

    // 同一个聚合器：名单版本号一变，TTL 内的下一次 aggregate() 必须重算。
    hidden = { ids: new Set(['a']), excludeFromTotals: true, revision: 2 }
    const deducted = await aggregator.aggregate()
    expect(deducted.total.calls).toBe(1)
    expect(deducted.bySession.map(row => row.id)).toEqual(['b'])

    hidden = { ids: new Set(['a']), excludeFromTotals: false, revision: 3 }
    const hideOnly = await aggregator.aggregate()
    expect(hideOnly.total.calls).toBe(2)
    expect(hideOnly.bySession.map(row => row.id)).toEqual(['b'])
  })
})

describe('session-cleanup route (issue #172)', () => {
  function captureRoute(deps: SessionCleanupDeps): {
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  } {
    let captured: { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> } | undefined
    const ctx = {
      effect(fn: () => unknown) { fn() },
      webServer: {
        register(opts: { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> }) {
          captured = opts
          return () => {}
        },
      },
    }
    registerSessionCleanupRoute(ctx as never, deps)
    if (captured === undefined) throw new Error('route was not registered')
    return captured
  }

  function fakeReq(method: string, headers: Record<string, string>, body = ''): IncomingMessage {
    const iterator = async function* () {
      if (body !== '') yield Buffer.from(body)
    }
    return {
      method,
      headers,
      url: '/api/billing/session-cleanup',
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', remotePort: 51000, localPort: 52050 },
      iterator,
      resume() {},
      [Symbol.asyncIterator]: iterator,
    } as unknown as IncomingMessage
  }

  function fakeRes() {
    const calls: { status?: number; body: string }[] = []
    return {
      calls,
      writeHead(status: number) {
        calls.push({ status, body: '' })
        return this as never
      },
      end(chunk: string) {
        if (calls.length === 0) calls.push({ status: 200, body: '' })
        calls[calls.length - 1]!.body += chunk
      },
    } as unknown as ServerResponse
  }

  const POST_HEADERS = { origin: 'http://127.0.0.1:52050', 'content-type': 'application/json' }

  function makeDeps() {
    const state = { count: 0, excludeFromTotals: false }
    return {
      state,
      deps: {
        trustedHosts: new Set<string>(),
        read: vi.fn(() => ({ ...state })),
        hide: vi.fn(async (ids: readonly string[]) => ({ count: ids.length, excludeFromTotals: false })),
        clearAll: vi.fn(async () => ({ count: 0, excludeFromTotals: false })),
        restore: vi.fn(async () => ({ count: 0, excludeFromTotals: false })),
        setExcludeFromTotals: vi.fn(async (on: boolean) => ({ count: 0, excludeFromTotals: on })),
      } satisfies SessionCleanupDeps,
    }
  }

  it('GET returns the persisted summary and dispatches POST actions', async () => {
    const { deps } = makeDeps()
    const { handler } = captureRoute(deps)

    const got = fakeRes()
    await handler(fakeReq('GET', {}), got)
    expect(got.calls[0]!.status).toBe(200)
    expect(JSON.parse(got.calls[0]!.body)).toEqual({ count: 0, excludeFromTotals: false })

    const hide = fakeRes()
    await handler(fakeReq('POST', POST_HEADERS, JSON.stringify({ action: 'hide', ids: ['a'] })), hide)
    expect(hide.calls[0]!.status).toBe(200)
    expect(deps.hide).toHaveBeenCalledWith(['a'])

    const clear = fakeRes()
    await handler(fakeReq('POST', POST_HEADERS, JSON.stringify({ action: 'clearAll' })), clear)
    expect(deps.clearAll).toHaveBeenCalledTimes(1)

    const restore = fakeRes()
    await handler(fakeReq('POST', POST_HEADERS, JSON.stringify({ action: 'restore' })), restore)
    expect(deps.restore).toHaveBeenCalledTimes(1)

    const toggle = fakeRes()
    await handler(fakeReq('POST', POST_HEADERS, JSON.stringify({ action: 'setExcludeFromTotals', excludeFromTotals: true })), toggle)
    expect(deps.setExcludeFromTotals).toHaveBeenCalledWith(true)
    expect(JSON.parse(toggle.calls[0]!.body)).toEqual({ count: 0, excludeFromTotals: true })
  })

  it('rejects malformed bodies, unknown actions, non-JSON posts, and non-loopback origins', async () => {
    const { deps } = makeDeps()
    const { handler } = captureRoute(deps)

    for (const body of ['{bad', JSON.stringify({ action: 'dropEverything' }), JSON.stringify({ action: 'hide', ids: [] }), JSON.stringify({ action: 'setExcludeFromTotals', excludeFromTotals: 'yes' })]) {
      const res = fakeRes()
      await handler(fakeReq('POST', POST_HEADERS, body), res)
      expect(res.calls[0]!.status).toBe(400)
    }
    const wrongType = fakeRes()
    await handler(fakeReq('POST', { origin: 'http://127.0.0.1:52050', 'content-type': 'text/plain' }, '{}'), wrongType)
    expect(wrongType.calls[0]!.status).toBe(415)
    const foreign = fakeRes()
    await handler(fakeReq('POST', { origin: 'http://evil.example', 'content-type': 'application/json' }, JSON.stringify({ action: 'restore' })), foreign)
    expect(foreign.calls[0]!.status).toBe(403)
    expect(deps.hide).not.toHaveBeenCalled()
    expect(deps.restore).not.toHaveBeenCalled()
  })

  it('answers storage failures with 503', async () => {
    const { deps } = makeDeps()
    deps.restore.mockRejectedValueOnce(new Error('disk full'))
    const { handler } = captureRoute(deps)
    const res = fakeRes()
    await handler(fakeReq('POST', POST_HEADERS, JSON.stringify({ action: 'restore' })), res)
    expect(res.calls[0]!.status).toBe(503)
  })
})
