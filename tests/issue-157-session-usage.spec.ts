/**
 * issue #157（服务端）：单会话用量切片。
 *
 * 报告者实测：输入框下方的即时代费条对「自定义价格模型」恒为 0。根因两层——
 * ①聚合文档的 bySession / byTurn 只有宿主按内置目录算的 cost，用户在设置里填的
 * 自定义单价只存在浏览器 localStorage，客户端没有 token 桶可重估；②bySession 按
 * 费用倒序只下发前 100 行，自定义价模型在宿主侧费用为 0、排在末尾，会话数一多
 * 连行都被挤掉。
 *
 * 修法：`GET /api/billing/session-usage?session=<id>` 按会话 id 现取该会话（含全部
 * 后代子会话）的 token 桶，形状与聚合文档的 byModel / byDayModels / byDayModelsSite
 * 同形，客户端直接喂给仪表盘同一个 `recostWithUserPrices`。本 spec 钉住：
 * - 切片与聚合文档逐桶一致（同一会话的 token / 费用在两处必须对得上账）；
 * - 后代归并与 `foldSubagentFamilies` 同规则（多级整链、环引用防护、账本兜底行）；
 * - 不受 bySession 封顶影响（这正是代费条此前取不到行的场景）；
 * - 路由的状态码契约（200 / 400 / 404 / 405）与真实 HTTP 路径。
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { SettingsProvider } from '@deepseek-ai/dsh-settings'
import * as UsageBilling from '../src/index.ts'
import {
  createUsageAggregator, emptyUsage, foldSession, sessionFamilyOf, usageSliceOf,
  FOLD_VERSION, SESSION_ROW_LIMIT,
  type UsageLedgerDocument, type UsageLedgerSession, type UsagePersistence,
} from '../src/aggregate.ts'
import { sessionParamOf } from '../src/routes/session-usage.ts'
import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'

// 测试套件承担宿主注入角色：目录与别名表在模块加载时全量注入。
applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

/** 调用时刻（固定时间，只为断言稳定）。 */
const T = Date.UTC(2026, 11, 14, 4, 0, 0)

/** 一条带 usage 的调用：100 未命中输入 + 800 缓存命中 + 20 缓存写入 + 50 输出。 */
const USAGE: TokenUsage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 20 }
const USAGE_INPUT = USAGE.inputTokens + USAGE.cacheReadTokens + USAGE.cacheWriteTokens

function header(seq: number, model: string, provider = 'deepseek-official'): SessionEvent {
  return {
    type: 'request/header', seq, time: T,
    data: { header: { config: { provider, model, reasoningEffort: 'high', maxTokens: 256_000 }, version: 1, id: 's', createdAt: 0, cwd: '/tmp', agentPreset: 'standard' }, reason: 'initial' },
  } as unknown as SessionEvent
}

function turnPair(seq: number, turn: number, time: number): SessionEvent[] {
  return [
    { type: 'turn/start', seq, time, data: { turn } } as unknown as SessionEvent,
    {
      type: 'assistant/message', seq: seq + 1, time,
      data: { turn, step: 1, message: { role: 'assistant', content: [] }, usage: USAGE },
    } as unknown as SessionEvent,
  ]
}

type SubFields = { origin?: 'subagent'; parentSession?: string; delegationDepth?: number }

/** persistence double：list 的 header 可携带子智能体归并字段。 */
function persistence(
  logs: Record<string, SessionEvent[]>,
  headers: Record<string, SubFields> = {},
): UsagePersistence {
  return {
    list: async () => Object.keys(logs).map(id => ({ id, ...(headers[id] ?? {}) })),
    readFrom: async (id: SessionId, fromSeq: number) => ({
      meta: { id },
      inheritedEventCount: 0,
      events: (logs[id] ?? []).filter(event => event.seq >= fromSeq),
    }),
  } as unknown as UsagePersistence
}

/** 一次调用的会话日志。 */
function oneCall(model = 'deepseek-v4-flash', provider = 'deepseek-official'): SessionEvent[] {
  return [header(1, model, provider), ...turnPair(2, 1, T)]
}

describe('usageSliceOf（切片合成）', () => {
  it('把若干会话折叠合成与聚合文档同形的桶，数字逐项相加', () => {
    const a = foldSession(oneCall(), new Set())
    const b = foldSession(oneCall('deepseek-v4-pro'), new Set())
    const slice = usageSliceOf([a, b])
    expect(slice.total.calls).toBe(2)
    expect(slice.total.input).toBe(a.total.input + b.total.input)
    expect(slice.total.cost).toBeCloseTo(a.total.cost + b.total.cost, 12)
    // 桶键是归一后的目录键（flash / pro），与聚合文档一致。
    expect(Object.keys(slice.byModel).sort()).toEqual(['flash', 'pro'])
    expect(slice.byModel['flash']?.calls).toBe(1)
    const days = Object.keys(slice.byDayModels)
    expect(days).toHaveLength(1)
    expect(Object.keys(slice.byDayModels[days[0]!] ?? {}).sort()).toEqual(['flash', 'pro'])
  })

  it('plan 标记与聚合文档同一规则：调用全部走订阅通道才置位，混合通道只在格级记 planCalls', () => {
    const plan = foldSession(oneCall('kimi-k3', 'kimi-coding'), new Set(['kimi-coding']))
    const metered = foldSession(oneCall('kimi-k3', 'kimi-coding'), new Set())
    expect(plan.total.cost).toBe(0)
    // 全订阅：模型级 plan = true，格级也是 plan = true。
    const all = usageSliceOf([plan])
    expect(all.byModel['kimi-k3']?.plan).toBe(true)
    const allCells = Object.values(all.byDayModelsSite?.[Object.keys(all.byDayModelsSite ?? {})[0]!]?.['kimi-k3'] ?? {})
    expect(allCells).toHaveLength(1)
    expect(allCells[0]?.plan).toBe(true)
    // 混合通道：模型级不置位。两次调用落在不同站点桶（订阅那次是 direct，另一次
    // 未登记路由落 unknown）→ 只有订阅那格标 plan。
    const mixed = usageSliceOf([plan, metered])
    expect(mixed.byModel['kimi-k3']?.plan).toBeUndefined()
    const mixedCells = Object.values(mixed.byDayModelsSite?.[Object.keys(mixed.byDayModelsSite ?? {})[0]!]?.['kimi-k3'] ?? {})
    expect(mixedCells).toHaveLength(2)
    expect(mixedCells.filter(cell => cell.plan === true).map(cell => cell.calls)).toEqual([1])
    // 同一站点桶里混有订阅与按量调用：格级给出可确认的订阅次数（planCalls）。
    const routed = foldSession(oneCall('kimi-k3', 'kimi-coding'), new Set(), undefined, { 'kimi-coding': {} })
    const sameBucket = usageSliceOf([plan, routed])
    expect(sameBucket.byModel['kimi-k3']?.plan).toBeUndefined()
    const cells = Object.values(sameBucket.byDayModelsSite?.[Object.keys(sameBucket.byDayModelsSite ?? {})[0]!]?.['kimi-k3'] ?? {})
    expect(cells).toHaveLength(1)
    expect(cells[0]?.plan).toBeUndefined()
    expect(cells[0]?.planCalls).toBe(1)
    expect(cells[0]?.calls).toBe(2)
  })

  it('没有任何三维桶时不带 byDayModelsSite 键（与聚合文档同一姿态）', () => {
    expect('byDayModelsSite' in usageSliceOf([foldSession([], new Set())])).toBe(false)
  })
})

describe('sessionFamilyOf（后代归并）', () => {
  const entry = (id: string, subOf?: string) =>
    ({ id, ...(subOf === undefined ? {} : { subOf }), fold: foldSession([], new Set()) })

  it('取本体与全部后代（多级委派整链）', () => {
    const family = sessionFamilyOf([
      entry('root'), entry('mid', 'root'), entry('leaf', 'mid'), entry('stranger', 'nobody'),
    ], 'root')
    expect(family?.own.id).toBe('root')
    expect(family?.family.map(member => member.id)).toEqual(['mid', 'leaf'])
    // 中间节点只汇总自己的后代。
    expect(sessionFamilyOf([entry('root'), entry('mid', 'root'), entry('leaf', 'mid')], 'mid')?.family.map(member => member.id)).toEqual(['leaf'])
  })

  it('环引用（异常数据）不死循环；目标不在条目里时返回 undefined', () => {
    expect(sessionFamilyOf([entry('a', 'b'), entry('b', 'a')], 'a')?.family.map(member => member.id)).toEqual(['b'])
    expect(sessionFamilyOf([entry('a')], 'missing')).toBeUndefined()
  })
})

describe('sessionUsageSliceOf（聚合器按会话 id 现取）', () => {
  it('切片与聚合文档对得上账：同一会话的 token / 费用在两处逐项相等', async () => {
    const logs: Record<string, SessionEvent[]> = {
      a: [header(1, 'deepseek-v4-flash'), ...turnPair(2, 1, T), ...turnPair(4, 2, T + 60_000)],
      b: oneCall('deepseek-v4-pro'),
    }
    const aggregator = createUsageAggregator(persistence(logs))
    const doc = await aggregator.aggregate()
    const slice = await aggregator.sessionUsageSliceOf('a')
    const row = doc.bySession.find(item => item.id === 'a')
    expect(row).toBeDefined()
    expect(slice?.own.total.calls).toBe(row?.calls)
    expect(slice?.own.total.cost).toBeCloseTo(row?.cost ?? -1, 12)
    // 文档里 flash 那一格只含会话 a 的调用（b 用的是 pro）→ 切片按日拆出的格与文档相等。
    // 先断言文档侧的格存在，避免两边同为 undefined 的假通过。
    const day = Object.keys(doc.byDayModels)[0]!
    expect(doc.byDayModels[day]?.flash).toBeDefined()
    expect(doc.byDayModelsSite?.[day]?.flash).toBeDefined()
    expect(doc.byModel.flash).toBeDefined()
    expect(slice?.own.byDayModels[day]?.flash).toEqual(doc.byDayModels[day]?.flash)
    expect(slice?.own.byDayModelsSite?.[day]?.flash).toEqual(doc.byDayModelsSite?.[day]?.flash)
    expect(slice?.own.byModel.flash).toEqual(doc.byModel.flash)
    // 没有后代：不带 family 键。
    expect('family' in (slice ?? {})).toBe(false)
  })

  it('自定义价模型在宿主侧费用为 0，但切片照常带 token 桶——客户端据此按用户价重估', async () => {
    const aggregator = createUsageAggregator(persistence({ a: oneCall('my-custom-model', 'my-relay') }))
    const slice = await aggregator.sessionUsageSliceOf('a')
    expect(slice?.own.total.cost).toBe(0)
    expect(slice?.own.total.calls).toBe(1)
    expect(slice?.own.total.input).toBe(USAGE_INPUT)
    expect(slice?.own.total.cacheHit).toBe(USAGE.cacheReadTokens)
    expect(slice?.own.total.output).toBe(USAGE.outputTokens)
    const day = Object.keys(slice?.own.byDayModelsSite ?? {})[0]!
    const cell = Object.values(slice?.own.byDayModelsSite?.[day]?.['my-custom-model'] ?? {})[0]
    expect(cell?.calls).toBe(1)
    expect(cell?.input).toBe(USAGE_INPUT)
  })

  it('不受 bySession 封顶影响：会话数超过 100 时，被挤出文档的会话仍能取到', async () => {
    const logs: Record<string, SessionEvent[]> = {}
    // 100 个有费用的会话把封顶占满，再加一个费用为 0 的自定义价会话。
    for (let i = 0; i < SESSION_ROW_LIMIT; i++) logs[`paid-${String(i)}`] = oneCall()
    logs['custom'] = oneCall('my-custom-model', 'my-relay')
    const aggregator = createUsageAggregator(persistence(logs))
    const doc = await aggregator.aggregate()
    expect(doc.bySession).toHaveLength(SESSION_ROW_LIMIT)
    // 前置：该会话的行确实被挤出了聚合文档（旧路径在此只能显示 0）。
    expect(doc.bySession.some(item => item.id === 'custom')).toBe(false)
    const slice = await aggregator.sessionUsageSliceOf('custom')
    expect(slice?.own.total.calls).toBe(1)
    expect(slice?.own.total.input).toBe(USAGE_INPUT)
  })

  it('family 是全部后代子会话的合计，与文档里父行的 subCost 对得上账', async () => {
    const logs: Record<string, SessionEvent[]> = {
      root: oneCall(),
      mid: oneCall('deepseek-v4-pro'),
      leaf: oneCall('deepseek-v4-pro'),
      stranger: oneCall(),
    }
    const aggregator = createUsageAggregator(persistence(logs, {
      mid: { origin: 'subagent', parentSession: 'root', delegationDepth: 1 },
      leaf: { origin: 'subagent', parentSession: 'mid', delegationDepth: 2 },
    }))
    const doc = await aggregator.aggregate()
    const slice = await aggregator.sessionUsageSliceOf('root')
    const mid = doc.bySession.find(item => item.id === 'mid')
    const leaf = doc.bySession.find(item => item.id === 'leaf')
    const root = doc.bySession.find(item => item.id === 'root')
    expect(slice?.family?.total.calls).toBe(2)
    expect(slice?.family?.total.cost).toBeCloseTo((mid?.cost ?? 0) + (leaf?.cost ?? 0), 12)
    expect(root?.subCost).toBeCloseTo(slice?.family?.total.cost ?? -1, 12)
    // 本体切片只含 root 自己的调用，不掺后代；无关会话不进 family。
    expect(slice?.own.total.calls).toBe(1)
    // 子会话自己取切片：自己的后代只有叶子。
    const midSlice = await aggregator.sessionUsageSliceOf('mid')
    expect(midSlice?.own.total.calls).toBe(1)
    expect(midSlice?.family?.total.calls).toBe(1)
  })

  it('日志已删的子会话只剩账本行：仍按持久化的 subOf 归位进 family', async () => {
    const total = emptyUsage()
    total.calls = 2
    total.output = 100
    const gone: UsageLedgerSession = {
      id: 'sub-gone', subOf: 'root', foldVersion: FOLD_VERSION,
      fold: {
        total, byModel: {}, byDay: {}, byDayModels: {}, bySite: {},
        unpricedModels: [], planCalls: {}, turns: [], perfDigest: {}, perfHourDigest: {},
        roles: { userChars: 0, toolChars: 0, inputCost: 0, outputCost: 0 }, lastActive: 1_000,
      },
    }
    const document: UsageLedgerDocument = { version: 1, updatedAt: 1, sessions: [gone] }
    const aggregator = createUsageAggregator(persistence({ root: oneCall() }), {
      ledger: { load: async () => document, save: async () => {} },
    })
    await aggregator.aggregate()
    const slice = await aggregator.sessionUsageSliceOf('root')
    expect(slice?.family?.total.calls).toBe(2)
  })

  it('没有任何已计入调用的会话返回 undefined（路由据此回 404）', async () => {
    const aggregator = createUsageAggregator(persistence({ a: oneCall() }))
    await aggregator.aggregate()
    await expect(aggregator.sessionUsageSliceOf('no-such-session')).resolves.toBeUndefined()
  })
})

describe('sessionParamOf（查询参数校验）', () => {
  it('取 session 参数；缺失 / 空串 / 超长 / 含控制字符一律 undefined', () => {
    expect(sessionParamOf('/api/billing/session-usage?session=abc')).toBe('abc')
    expect(sessionParamOf('/api/billing/session-usage?session=a%2Fb%3D')).toBe('a/b=')
    expect(sessionParamOf('/api/billing/session-usage')).toBeUndefined()
    expect(sessionParamOf('/api/billing/session-usage?session=')).toBeUndefined()
    expect(sessionParamOf(`/api/billing/session-usage?session=${'x'.repeat(201)}`)).toBeUndefined()
    expect(sessionParamOf(`/api/billing/session-usage?session=${'x'.repeat(200)}`)).toHaveLength(200)
    expect(sessionParamOf('/api/billing/session-usage?session=a%00b')).toBeUndefined()
    expect(sessionParamOf(undefined)).toBeUndefined()
  })
})

// ─── 路由：in-process 起宿主，真实 HTTP 打端点 ───────────────────────────────

let root = ''
let ctx: Context | undefined

const LOGS: Record<string, SessionEvent[]> = {
  root: oneCall('my-custom-model', 'my-relay'),
  sub: oneCall('deepseek-v4-flash'),
}
const SUB_HEADERS: Record<string, SubFields> = { sub: { origin: 'subagent', parentSession: 'root', delegationDepth: 1 } }

const persistenceDouble = {
  name: 'test-billing-persistence',
  apply(ctx: Context): void {
    ctx.provide('sessionPersistence', persistence(LOGS, SUB_HEADERS) as unknown as SessionPersistence)
  },
}
const credentialsDouble = {
  name: 'test-billing-credentials',
  apply(ctx: Context): void {
    ctx.provide('credentials', { resolve: async () => undefined } as unknown as CredentialProvider)
  },
}
const settingsDouble = {
  name: 'test-billing-settings',
  apply(ctx: Context): void {
    const registered = new Map<string, { get(): unknown; update(patch: Partial<unknown>): Promise<void> }>()
    ctx.provide('settings', {
      register: (ns: string, _schema: unknown, options?: { base?: unknown }) => {
        const state = { ...(options?.base ?? {}) }
        const scope = { get: () => state, update: async (patch: Record<string, unknown>) => Object.assign(state, patch) }
        registered.set(ns, scope)
        return scope
      },
      describe: () => [...registered].map(([ns, scope]) => ({ ns, value: scope.get() })),
      update: async (ns: string, patch: Record<string, unknown>) => {
        const scope = registered.get(ns)
        if (scope !== undefined) await scope.update(patch)
      },
    } as unknown as SettingsProvider)
  },
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-session-usage-spec-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: 'virtual:test-billing-persistence'",
    "- name: 'virtual:test-billing-credentials'",
    "- name: 'virtual:test-billing-settings'",
    "- name: '@kenz1117/dsh-ui-usage-billing'",
    '  config:',
    // 关掉启动冷 phase（默认 20s 内只出账本轻文档）：否则新会话要等闸门开了才进得来切片。
    '    replayDelayMs: 0',
    `    snapshotPath: '${join(root, 'usage-stats.json')}'`,
    `    ledgerPath: '${join(root, 'usage-ledger.json')}'`,
    `    reconcilePath: '${join(root, 'usage-reconcile.json')}'`,
    `    peakSchedulePath: '${join(root, 'peak-schedule.json')}'`,
    '',
  ].join('\n'))

  ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', HttpServer],
    ['virtual:test-billing-persistence', persistenceDouble],
    ['virtual:test-billing-credentials', credentialsDouble],
    ['virtual:test-billing-settings', settingsDouble],
    ['@kenz1117/dsh-ui-usage-billing', UsageBilling],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
})

afterEach(async () => {
  if (ctx !== undefined) {
    await ctx.fiber?.dispose()
    ctx = undefined
  }
  await rm(root, { recursive: true, force: true })
})

const PORT = (): number => (ctx as Context & { webServer: { port: number } }).webServer.port
const url = (query: string): string => `http://127.0.0.1:${String(PORT())}/api/billing/session-usage${query}`

describe('GET /api/billing/session-usage（真实 HTTP）', () => {
  it('200：按会话 id 下发本体切片与后代合计', async () => {
    const res = await fetch(url('?session=root'))
    expect(res.status).toBe(200)
    const body = await res.json() as {
      session: string
      own: { total: { calls: number; input: number; cost: number }; byDayModelsSite?: Record<string, Record<string, Record<string, { calls: number }>>> }
      family?: { total: { calls: number } }
    }
    expect(body.session).toBe('root')
    expect(body.own.total.calls).toBe(1)
    expect(body.own.total.input).toBe(USAGE_INPUT)
    // 宿主目录价：未收录模型记 0（客户端按用户价重估）。
    expect(body.own.total.cost).toBe(0)
    expect(Object.keys(body.own.byDayModelsSite ?? {})).toHaveLength(1)
    expect(body.family?.total.calls).toBe(1)
    // 子会话没有后代：不带 family 键。
    const sub = await (await fetch(url('?session=sub'))).json() as { family?: unknown }
    expect('family' in sub).toBe(false)
  })

  it('400：缺 session 参数或形态非法', async () => {
    expect((await fetch(url(''))).status).toBe(400)
    expect((await fetch(url('?session='))).status).toBe(400)
    expect((await fetch(url(`?session=${'x'.repeat(201)}`))).status).toBe(400)
    expect((await fetch(url('?other=root'))).status).toBe(400)
  })

  it('404：会话没有任何已计入的调用', async () => {
    const res = await fetch(url('?session=no-such-session'))
    expect(res.status).toBe(404)
    expect(((await res.json()) as { error: string }).error).toBe('session not found')
  })

  it('405：只读端点，POST 被拒', async () => {
    const res = await fetch(url('?session=root'), { method: 'POST' })
    expect(res.status).toBe(405)
  })

  it('403：非回环 Host 被守卫拒绝（Host 头须用原生 http 发：fetch 实现会丢弃改写的 Host）', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpGet({ host: '127.0.0.1', port: PORT(), path: '/api/billing/session-usage?session=root', headers: { host: 'evil.example.com' } }, res => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
    })
    expect(status).toBe(403)
  })
})
