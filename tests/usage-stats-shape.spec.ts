/**
 * S-7：usage-stats 响应边界的 wire 形状校验（schemastery 金丝雀）。
 *
 * `usageStatsShapeError` 是只读校验：返回漂移原因（null = 正常），绝不改动
 * 下发文档。本 spec 覆盖：合法文档零告警、若干漂移形态各自被抓到、快照缺
 * 字段形态（可选字段缺失）不产生假阳性。
 */

import { describe, expect, it } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerUsageStatsRoute, stripPlanBreakdownFields, usageStatsShapeError, wantsPlanBreakdown } from '../src/routes/usage-stats.ts'

/** 最小合法聚合文档：与 aggregateOnce 输出同构（核心字段）。 */
function validDoc(): Record<string, unknown> {
  return {
    version: 4,
    updatedAt: Date.now(),
    source: 'session-logs',
    total: { calls: 2, input: 300, output: 100, cacheHit: 200, cacheMiss: 100, cost: 0.5, reasoning: 10 },
    byModel: {
      flash: { calls: 2, input: 300, output: 100, cacheHit: 200, cacheMiss: 100, cost: 0.5, reasoning: 10 },
    },
    byDay: {
      '2026-10-18': { calls: 2, input: 300, output: 100, cacheHit: 200, cacheMiss: 100, cost: 0.5, reasoning: 10 },
    },
    byDayModels: {
      '2026-10-18': {
        flash: { calls: 2, input: 300, output: 100, cacheHit: 200, cacheMiss: 100, cost: 0.5 },
      },
    },
    bySession: [
      { id: 's1', calls: 2, cost: 0.5, lastActive: Date.now() },
    ],
  }
}

describe('usageStatsShapeError（S-7 wire 金丝雀）', () => {
  it('合法聚合文档返回 null（零误报）', () => {
    expect(usageStatsShapeError(validDoc())).toBeNull()
  })

  it('total.cost 类型漂移（number → string）被抓到', () => {
    const doc = validDoc()
    ;(doc.total as { cost: unknown }).cost = '0.5'
    expect(usageStatsShapeError(doc)).not.toBeNull()
  })

  it('byModel 缺失被抓到', () => {
    const doc = validDoc()
    delete doc.byModel
    expect(usageStatsShapeError(doc)).not.toBeNull()
  })

  it('bySession 行缺 id 被抓到', () => {
    const doc = validDoc()
    ;(doc.bySession as { id?: string }[])[0]!.id = undefined
    expect(usageStatsShapeError(doc)).not.toBeNull()
  })

  it('非对象输入（null / 数组 / 标量）被抓到', () => {
    expect(usageStatsShapeError(null)).not.toBeNull()
    expect(usageStatsShapeError([])).not.toBeNull()
    expect(usageStatsShapeError('doc')).not.toBeNull()
  })

  it('可选维度缺失不产生假阳性（byTier / bySite / perf 等不在 schema 内）', () => {
    const doc = validDoc()
    // 这些字段 aggregateOnce 只在有数据时下发；schema 刻意不校验它们
    doc.byTier = undefined
    doc.bySite = undefined
    doc.perf = undefined
    doc.unpricedModels = undefined
    expect(usageStatsShapeError(doc)).toBeNull()
  })
})

describe('usage-stats plan breakdown gating (B3)', () => {
  it('parses plan=1 query param strictly without throwing on malformed URLs', () => {
    expect(wantsPlanBreakdown('/api/billing/usage-stats')).toBe(false)
    expect(wantsPlanBreakdown('/api/billing/usage-stats?plan=0')).toBe(false)
    expect(wantsPlanBreakdown('/api/billing/usage-stats?plan=1')).toBe(true)
    expect(wantsPlanBreakdown('/api/billing/usage-stats?foo=bar&plan=1')).toBe(true)
    expect(wantsPlanBreakdown(undefined)).toBe(false)
  })

  it('strips planTierTokens and planSite without mutating input doc or removing plan/planCalls', () => {
    const doc = validDoc()
    doc.byDayModelsSite = {
      '2026-12-20': {
        flash: {
          'direct:opencode-go': {
            calls: 3, input: 100, output: 50, cacheHit: 0, cacheMiss: 100, cost: 0,
            plan: true,
            planCalls: 3,
            planTierTokens: { peak: { input: 100, output: 50, cacheHit: 0, cacheMiss: 100 } },
          },
        },
      },
    }
    doc.byTurn = [
      { sessionId: 's1', turn: 1, model: 'flash', cost: 0, planSite: 'direct:opencode-go' },
      { sessionId: 's1', turn: 2, model: 'flash', cost: 1.2 },
    ]

    const stripped = stripPlanBreakdownFields(doc)
    const strippedCell = (stripped.byDayModelsSite as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['2026-12-20']!.flash!['direct:opencode-go']!
    expect(strippedCell.planTierTokens).toBeUndefined()
    expect(strippedCell.plan).toBe(true)
    expect(strippedCell.planCalls).toBe(3)
    const strippedTurns = stripped.byTurn as Record<string, unknown>[]
    expect(strippedTurns[0]!.planSite).toBeUndefined()
    expect(strippedTurns[1]!.cost).toBe(1.2)

    // 原文档不被原地修改
    const origCell = (doc.byDayModelsSite as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['2026-12-20']!.flash!['direct:opencode-go']!
    expect(origCell.planTierTokens).toBeDefined()
    expect((doc.byTurn as Record<string, unknown>[])[0]!.planSite).toBe('direct:opencode-go')
  })

  it('serves stripped JSON without ?plan=1 and full JSON with ?plan=1 with isolated caches', async () => {
    const doc = validDoc()
    doc.byDayModelsSite = {
      '2026-12-20': {
        flash: {
          'direct:opencode-go': {
            calls: 2, input: 100, output: 50, cacheHit: 0, cacheMiss: 100, cost: 0,
            plan: true,
            planTierTokens: { offPeak: { input: 100, output: 50, cacheHit: 0, cacheMiss: 100 } },
          },
        },
      },
    }
    doc.byTurn = [{ sessionId: 's1', turn: 1, model: 'flash', cost: 0, planSite: 'direct:opencode-go' }]

    let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const ctx = {
      effect: (fn: () => unknown) => { fn() },
      webServer: {
        register: (route: { handler: typeof handler }) => {
          handler = route.handler
          return () => {}
        },
      },
    }
    registerUsageStatsRoute(ctx as never, {
      trustedHosts: new Set(),
      aggregator: {
        aggregate: async () => doc as never,
        sessionUsageOf: async () => undefined,
      },
      config: {},
      candidates: [],
      persistSnapshot: () => {},
      readSnapshot: async () => null,
      packageVersion: '1.8.17',
      responseBudgetMs: 1000,
    })

    const call = async (url: string) => {
      let body = ''
      const req = { url, method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage
      const res = { writeHead: () => {}, end: (chunk: string) => { body += chunk } } as unknown as ServerResponse
      await handler(req, res)
      return JSON.parse(body) as Record<string, unknown>
    }

    const withoutPlan = await call('/api/billing/usage-stats')
    const withPlan = await call('/api/billing/usage-stats?plan=1')
    const withoutPlanAgain = await call('/api/billing/usage-stats')

    const cellOf = (d: Record<string, unknown>) =>
      (d.byDayModelsSite as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['2026-12-20']!.flash!['direct:opencode-go']!
    expect(cellOf(withoutPlan).planTierTokens).toBeUndefined()
    expect((withoutPlan.byTurn as Record<string, unknown>[])[0]!.planSite).toBeUndefined()
    expect(cellOf(withPlan).planTierTokens).toBeDefined()
    expect((withPlan.byTurn as Record<string, unknown>[])[0]!.planSite).toBe('direct:opencode-go')
    expect(cellOf(withoutPlanAgain).planTierTokens).toBeUndefined()
  })

  it('composes sanitizeSnapshotSources and stripPlanBreakdownFields on disk snapshot fallback', async () => {
    let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
    const ctx = {
      effect: (fn: () => void) => { fn() },
      webServer: {
        register(route: { handler: typeof handler }) {
          handler = route.handler
          return () => {}
        },
      },
    }
    const snapshot = {
      version: 4,
      updatedAt: 1_000,
      source: 'session-logs',
      total: { calls: 2, input: 20, output: 5, cacheHit: 0, cacheMiss: 20, cost: 0, reasoning: 0 },
      byModel: { flash: { calls: 2, input: 20, output: 5, cacheHit: 0, cacheMiss: 20, cost: 0, reasoning: 0, plan: true } },
      byDay: { '2026-12-20': { calls: 2, input: 20, output: 5, cacheHit: 0, cacheMiss: 20, cost: 0, reasoning: 0 } },
      byDayModels: { '2026-12-20': { flash: { calls: 2, input: 20, output: 5, cacheHit: 0, cacheMiss: 20, cost: 0, reasoning: 0 } } },
      byDayModelsSite: {
        '2026-12-20': {
          flash: {
            'site:https://user:SECRET@relay.example/v1?token=SECRET': {
              calls: 1, input: 10, output: 2, cacheHit: 0, cacheMiss: 10, cost: 0, plan: true,
              planTierTokens: { peak: { input: 10, output: 2, cacheHit: 0, cacheMiss: 10 } },
            },
            'site:https://relay.example:443/v2': {
              calls: 1, input: 10, output: 3, cacheHit: 0, cacheMiss: 10, cost: 0, plan: true,
              planTierTokens: { offPeak: { input: 10, output: 3, cacheHit: 0, cacheMiss: 10 } },
            },
          },
        },
      },
      bySession: [],
      byTurn: [
        { sessionId: 's1', turn: 1, model: 'flash', input: 10, output: 2, cacheHit: 0, cacheMiss: 10, cost: 0, startedAt: 1000, planSite: 'site:https://user:SECRET@relay.example/v1?token=SECRET' },
        { sessionId: 's2', turn: 1, model: 'flash', input: 10, output: 3, cacheHit: 0, cacheMiss: 10, cost: 0, startedAt: 2000, planSite: 'direct:sk-SECRET' },
      ],
    }
    registerUsageStatsRoute(ctx as never, {
      trustedHosts: new Set(),
      aggregator: {
        aggregate: async () => new Promise(() => {}),
        sessionUsageOf: async () => undefined,
      },
      config: {},
      candidates: ['fallback.json'],
      persistSnapshot: () => {},
      readSnapshot: async () => snapshot,
      packageVersion: '1.8.17-alpha.1',
      responseBudgetMs: 1,
    })

    const call = async (url: string) => {
      let body = ''
      const req = { url, method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage
      const res = { writeHead: () => {}, end: (chunk: string) => { body += chunk } } as unknown as ServerResponse
      await handler(req, res)
      expect(body).not.toContain('SECRET')
      return JSON.parse(body) as Record<string, unknown>
    }

    const stripped = await call('/api/billing/usage-stats')
    const cellStripped = (stripped.byDayModelsSite as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['2026-12-20']!.flash!['site:https://relay.example']!
    expect(cellStripped.calls).toBe(2)
    expect(cellStripped.planTierTokens).toBeUndefined()
    expect((stripped.byTurn as Record<string, unknown>[])[0]!.planSite).toBeUndefined()

    const withPlan = await call('/api/billing/usage-stats?plan=1')
    const cellWithPlan = (withPlan.byDayModelsSite as Record<string, Record<string, Record<string, Record<string, unknown>>>>)['2026-12-20']!.flash!['site:https://relay.example']!
    expect(cellWithPlan.planTierTokens).toEqual({
      peak: { input: 10, output: 2, cacheHit: 0, cacheMiss: 10 },
      offPeak: { input: 10, output: 3, cacheHit: 0, cacheMiss: 10 },
    })
    expect((withPlan.byTurn as Record<string, unknown>[])[0]!.planSite).toBe('site:https://relay.example')
    expect((withPlan.byTurn as Record<string, unknown>[])[1]!.planSite).toBeUndefined()
  })
})
