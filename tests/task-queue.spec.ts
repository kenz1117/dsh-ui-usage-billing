/**
 * Off-peak queue safety contract (issue #106).
 *
 * These tests use the real file-backed engine and lock, with a fake host Session
 * controller. No Agent turn is cancelled at peak, failures never replay, and two
 * engines sharing DSH_HOME cannot admit the same prompt twice.
 */

import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyBuiltinCatalog } from '../src/client/pricing.ts'
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES } from '../src/builtin-catalog.ts'
import { TaskQueueEngine, type TaskQueueControllerFace, type TaskQueueEngineOptions, type TaskQueueWorkspaceContext } from '../src/task-queue.ts'
import { scheduleKey, type PeakSchedule } from '../src/peak-schedule.ts'

applyBuiltinCatalog(BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_KEY_ALIASES)

const PEAK = Date.UTC(2026, 9, 27, 2, 0) // Tuesday 10:00 in Beijing
const OFF_PEAK = Date.UTC(2026, 9, 27, 4, 30) // Tuesday 12:30 in Beijing

interface PromptCall {
  readonly requestId: string
  readonly sessionId: string
  readonly content: readonly { type: string; text: string }[]
}

interface FakeControllerOptions {
  readonly gate?: Promise<void>
  readonly createGate?: Promise<void>
  readonly afterSelect?: () => void
  readonly reason?: { kind: string; error?: { message: string } }
  readonly emptyFollow?: boolean
  readonly relayMirror?: boolean
  /**
   * 宿主会话列表（issue #118）。给出这个字段，宿主才有会话列表读面；不给就
   * 当作「老宿主没有这个能力」——复用路径会一律降级。
   */
  readonly sessions?: readonly {
    sessionId: string
    running?: boolean
    cwd?: string
    origin?: string
  }[]
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function fakeController(options: FakeControllerOptions = {}) {
  const prompts: PromptCall[] = []
  const promptSignals: (AbortSignal | undefined)[] = []
  const createCalls: { cwd?: string; workspaceId?: string }[] = []
  let session = 0
  const controller = {
    create: vi.fn(async (request: { cwd?: string; workspaceId?: string }) => {
      if (options.createGate !== undefined) await options.createGate
      createCalls.push(request)
      return { sessionId: `session-${++session}` }
    }),
    selectModel: vi.fn(async () => {
      options.afterSelect?.()
      return {}
    }),
    prompt: vi.fn(async (request: PromptCall, signal?: AbortSignal) => {
      prompts.push(request)
      promptSignals.push(signal)
    }),
    follow: vi.fn(() => (async function* () {
      if (options.gate !== undefined) await options.gate
      if (options.emptyFollow === true) return
      const requestId = prompts[prompts.length - 1]?.requestId
      yield {
        type: 'event',
        event: { type: 'user/message', data: { source: { kind: 'user', rpcId: requestId } } },
      }
      yield {
        type: 'event',
        event: { type: 'turn/end', data: { reason: options.reason ?? { kind: 'completed' } } },
      }
    })()),
    modelCatalog: vi.fn(async () => ({
      default: { provider: 'deepseek-official', model: 'deepseek-flash' },
      groups: [
        {
          id: 'deepseek-official',
          name: 'DeepSeek',
          models: [
            { id: 'deepseek-flash', name: 'DeepSeek Chat' },
            { id: 'gpt-5', name: 'Not a time-of-day model' },
          ],
        },
        ...(options.relayMirror === true ? [{
          id: 'discount-relay',
          name: 'Discount Relay',
          models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat via relay' }],
        }] : []),
      ],
    })),
    // 会话列表读面是可选能力（issue #118）：宿主没给 sessions 就当作没有这个方法。
    ...(options.sessions === undefined ? {} : {
      list: vi.fn(async () => ({ items: options.sessions ?? [] })),
    }),
  } as unknown as TaskQueueControllerFace
  return { controller, prompts, promptSignals, createCalls }
}

let root = ''
let workspace = ''
const engines: TaskQueueEngine[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-task-queue-'))
  workspace = join(root, 'workspace')
})

afterEach(async () => {
  for (const engine of engines) engine.stop()
  engines.length = 0
  // stop() deliberately does not await an admitted Prompt RPC. Its final atomic
  // queue write may therefore still be settling while the temporary directory
  // is removed; retry only the teardown, never the behavioral assertions.
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 })
})

function makeEngine(
  controller: TaskQueueControllerFace,
  now: () => number,
  ownerId?: string,
  workspaceContext?: TaskQueueWorkspaceContext,
  /** 额外选项（issue #143：按来源判档的接缝）。 */
  extra?: Partial<TaskQueueEngineOptions>,
): TaskQueueEngine {
  let id = 0
  const engine = new TaskQueueEngine({
    filePath: join(root, 'queue.json'),
    getController: () => controller,
    getWorkspaces: () => [{ path: workspace, title: 'Test workspace' }],
    ...(workspaceContext === undefined ? {} : { getWorkspaceContext: () => workspaceContext }),
    now,
    createId: () => `id-${++id}`,
    ...(ownerId === undefined ? {} : { ownerId }),
    pollMs: 5,
    ...extra,
  })
  engines.push(engine)
  return engine
}

async function enqueue(
  engine: TaskQueueEngine,
  prompt = 'harmless task',
  source: { sourceSessionId?: string; reuseSource?: boolean } = {},
  target: { provider?: string; model?: string } = {},
): Promise<void> {
  await engine.enqueue({
    prompt, cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash',
    ...source,
    ...target,
  })
}

describe('TaskQueueEngine safety and persistence', () => {
  it('waits during peak and starts the queued task after the off-peak switch', async () => {
    let now = PEAK
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => now)
    engine.start()
    await enqueue(engine)
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(prompts).toHaveLength(0)
    expect((await engine.snapshot()).tasks[0]?.status).toBe('queued')

    now = OFF_PEAK
    // 等待窗口加宽到 5s：默认 1s 在 CI（Node 22 高负载）上偶发超时——任务还在 starting
    // 就断言 completed（2026-12-29 实测，重跑即绿）。等待条件本身不变。
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    }, { timeout: 5_000 })
    expect(prompts).toHaveLength(1)
  })

  it('lets an admitted turn finish across peak without cancellation or replay', async () => {
    const gate = deferred()
    let now = OFF_PEAK
    const { controller, prompts } = fakeController({ gate: gate.promise })
    const engine = makeEngine(controller, () => now)
    engine.start()
    await enqueue(engine)
    await vi.waitFor(() => expect(prompts).toHaveLength(1))

    now = PEAK
    gate.resolve()
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(prompts).toHaveLength(1)
  })

  it('marks an error turn as needs-review and never automatically retries it', async () => {
    const { controller, prompts } = fakeController({
      reason: { kind: 'error', error: { message: 'model failed safely' } },
    })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine)
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('failed')
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    const task = (await engine.snapshot()).tasks[0]!
    expect(task.error).toContain('model failed safely')
    expect(prompts).toHaveLength(1)
  })

  it('recovers an expired running lease as an unconfirmed result, not a new attempt', async () => {
    await writeFile(join(root, 'queue.json'), JSON.stringify({
      version: 1,
      tasks: [{
        id: 'orphan', prompt: 'do not replay', cwd: workspace,
        provider: 'deepseek-official', model: 'deepseek-flash', status: 'running',
        createdAt: PEAK - 1000, startedAt: PEAK - 1000, sessionId: 'old-session',
        owner: 'dead-owner', leaseUntil: PEAK - 1,
      }],
    }), { mode: 0o600 })
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    engine.start()

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('failed')
    })
    const task = (await engine.snapshot()).tasks[0]!
    expect(task.error).toContain('unconfirmed')
    expect(task.sessionId).toBe('old-session')
    expect(prompts).toHaveLength(0)
  })

  it('submits only once when two engines share the same queue file', async () => {
    const a = fakeController()
    const b = fakeController()
    const first = makeEngine(a.controller, () => OFF_PEAK, 'owner-a')
    const second = makeEngine(b.controller, () => OFF_PEAK, 'owner-b')
    first.start()
    second.start()
    await enqueue(first)

    await vi.waitFor(async () => {
      expect((await first.snapshot()).tasks[0]?.status).toBe('completed')
      expect((await second.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(a.prompts.length + b.prompts.length).toBe(1)
  })

  it('keeps owner lease fields out of public snapshots and writes prompts as 0600', async () => {
    const gate = deferred()
    const { controller, prompts } = fakeController({ gate: gate.promise })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine)
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('running')
    })

    const snapshot = await engine.snapshot()
    expect(snapshot.tasks[0]).not.toHaveProperty('owner')
    expect(snapshot.tasks[0]).not.toHaveProperty('leaseUntil')
    expect((await stat(join(root, 'queue.json'))).mode & 0o777).toBe(0o600)
    expect(await readFile(join(root, 'queue.json'), 'utf8')).toContain('harmless task')
    expect(prompts).toHaveLength(1)

    gate.resolve()
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
  })

  it('runs multiple tasks in FIFO order with one independent Session per task', async () => {
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine, 'first task')
    await enqueue(engine, 'second task')

    await vi.waitFor(async () => {
      const tasks = (await engine.snapshot()).tasks
      expect(tasks.map(task => task.status)).toEqual(['completed', 'completed'])
    })
    expect(prompts.map(prompt => prompt.content[0]?.text)).toEqual(['first task', 'second task'])
    expect(new Set(prompts.map(prompt => prompt.sessionId)).size).toBe(2)
  })

  it('excludes relay mirrors from official off-peak models and rejects direct enqueue', async () => {
    const { controller, prompts } = fakeController({ relayMirror: true })
    const engine = makeEngine(controller, () => PEAK)
    engine.start()

    const snapshot = await engine.snapshot()
    expect(snapshot.models.map(model => model.provider)).toEqual(['deepseek-official'])
    await expect(engine.enqueue({
      prompt: 'do not schedule on relay pricing', cwd: workspace,
      provider: 'discount-relay', model: 'deepseek-flash',
    })).rejects.toMatchObject({ status: 409 })
    expect((await engine.snapshot()).tasks).toEqual([])
    expect(prompts).toHaveLength(0)
  })

  it('reports why the candidate list is empty (issue #143)', async () => {
    // 只配订阅 / 中转通道：宿主没有内置官方通道 → 候选为空，根因是「没有官方通道」。
    const subscriptionOnly = fakeController()
    vi.mocked(subscriptionOnly.controller.modelCatalog).mockResolvedValue({
      default: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      groups: [{
        id: 'dsh-opencode-go',
        name: 'OpenCode Go',
        models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }],
      }],
    })
    const subscriptionEngine = makeEngine(subscriptionOnly.controller, () => PEAK)
    const empty = await subscriptionEngine.snapshot(true)
    expect(empty.models).toEqual([])
    expect(empty.blockedReason).toBe('no-official-route')
    expect(empty.defaultModel).toEqual({ provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' })

    // 官方通道在，但其中没有带官方峰谷价的模型 → 根因换一种（看模型清单而不是配通道）。
    const officialWithoutPeak = fakeController()
    vi.mocked(officialWithoutPeak.controller.modelCatalog).mockResolvedValue({
      default: { provider: 'deepseek-official', model: 'gpt-5' },
      groups: [{
        id: 'deepseek-official',
        name: 'DeepSeek',
        models: [{ id: 'gpt-5', name: 'Not a time-of-day model' }],
      }],
    })
    const officialEngine = makeEngine(officialWithoutPeak.controller, () => PEAK)
    const withoutPeak = await officialEngine.snapshot(true)
    expect(withoutPeak.models).toEqual([])
    expect(withoutPeak.blockedReason).toBe('no-official-model')

    // 官方通道有可用模型 → 没有根因，候选照常下发。
    const eligible = fakeController()
    const eligibleEngine = makeEngine(eligible.controller, () => PEAK)
    const ready = await eligibleEngine.snapshot(true)
    expect(ready.models.map(model => model.id)).toEqual(['deepseek-flash'])
    expect(ready.blockedReason).toBeUndefined()
  })

  it('exposes the factual host default without weakening enqueue route validation', async () => {
    const eligible = fakeController()
    const eligibleEngine = makeEngine(eligible.controller, () => PEAK)
    expect(await eligibleEngine.snapshot()).toMatchObject({
      defaultModel: { provider: 'deepseek-official', model: 'deepseek-flash' },
    })
    const eligibleCatalog = await eligible.controller.modelCatalog()
    vi.mocked(eligible.controller.modelCatalog).mockResolvedValue({
      ...eligibleCatalog,
      default: { provider: 'deepseek-account', model: 'deepseek-flash' },
    })
    expect((await eligibleEngine.snapshot()).defaultModel).toEqual({
      provider: 'deepseek-official', model: 'deepseek-flash',
    })
    expect((await eligibleEngine.snapshot(true)).defaultModel).toEqual({
      provider: 'deepseek-account', model: 'deepseek-flash',
    })

    const relay = fakeController({ relayMirror: true })
    const catalog = await relay.controller.modelCatalog()
    vi.mocked(relay.controller.modelCatalog).mockResolvedValue({
      ...catalog,
      default: { provider: 'discount-relay', model: 'deepseek-flash' },
    })
    const engine = makeEngine(relay.controller, () => PEAK)
    expect((await engine.snapshot()).defaultModel).toEqual({ provider: 'discount-relay', model: 'deepseek-flash' })
    await expect(engine.enqueue({
      prompt: 'relay default must not inherit official off-peak pricing', cwd: workspace,
      provider: 'discount-relay', model: 'deepseek-flash',
    })).rejects.toMatchObject({ status: 409 })
  })

  it('revalidates a queued model before creating a Session', async () => {
    let now = PEAK
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => now)
    engine.start()
    await enqueue(engine)
    vi.mocked(controller.modelCatalog).mockResolvedValue({ groups: [] })

    now = OFF_PEAK
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('failed')
    })
    expect(controller.create).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(0)
  })

  it('fences a slow old owner before Prompt after another owner recovers its lease', async () => {
    const createGate = deferred()
    const slow = fakeController({ createGate: createGate.promise })
    const first = makeEngine(slow.controller, () => OFF_PEAK, 'slow-owner')
    first.start()
    await enqueue(first)
    await vi.waitFor(() => expect(slow.controller.create).toHaveBeenCalledTimes(1))

    const recovery = fakeController()
    const second = makeEngine(recovery.controller, () => OFF_PEAK + 46_000, 'recovery-owner')
    second.start()
    await vi.waitFor(async () => {
      expect((await second.snapshot()).tasks[0]?.status).toBe('failed')
    })
    createGate.resolve()
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(slow.controller.selectModel).not.toHaveBeenCalled()
    expect(slow.prompts).toHaveLength(0)
    expect(recovery.prompts).toHaveLength(0)
  })

  it('requeues without a stale Session link when peak arrives before admission', async () => {
    let now = OFF_PEAK
    const { controller, prompts } = fakeController({ afterSelect: () => { now = PEAK } })
    const engine = makeEngine(controller, () => now)
    engine.start()
    await enqueue(engine)

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('queued')
    })
    const task = (await engine.snapshot()).tasks[0]!
    expect(task.sessionId).toBeUndefined()
    expect(task.startedAt).toBeUndefined()
    expect(prompts).toHaveLength(0)
  })

  it('does not abort an admitted Prompt RPC when the plugin stops', async () => {
    const gate = deferred()
    const { controller, prompts, promptSignals } = fakeController({ gate: gate.promise })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine)
    await vi.waitFor(() => expect(prompts).toHaveLength(1))

    engine.stop()
    expect(promptSignals).toHaveLength(1)
    expect(promptSignals[0]?.aborted).toBe(false)
    gate.resolve()
  })

  it('marks a dropped follow stream as unconfirmed and never replays it', async () => {
    const { controller, prompts } = fakeController({ emptyFollow: true })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine)
    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('failed')
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    expect((await engine.snapshot()).tasks[0]?.error).toContain('unconfirmed')
    expect(prompts).toHaveLength(1)
  })

  it('atomically imports a valid batch in FIFO order', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    await engine.enqueueMany([
      { prompt: 'first import', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' },
      { prompt: 'second import', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' },
    ])

    const tasks = (await engine.snapshot()).tasks
    expect(tasks.map(task => task.prompt)).toEqual(['first import', 'second import'])
    expect(tasks.map(task => task.status)).toEqual(['queued', 'queued'])
  })

  it('writes no part of a batch when any item is invalid', async () => {
    const { controller, prompts } = fakeController({ relayMirror: true })
    const engine = makeEngine(controller, () => PEAK)
    await expect(engine.enqueueMany([
      { prompt: 'valid first item', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' },
      { prompt: 'invalid relay item', cwd: workspace, provider: 'discount-relay', model: 'deepseek-flash' },
    ])).rejects.toMatchObject({ status: 409, message: 'task 2: select an available DeepSeek time-of-day model' })

    expect((await engine.snapshot()).tasks).toEqual([])
    expect(prompts).toHaveLength(0)
  })

  it('rejects the whole import when existing active tasks plus the batch exceed fifty', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    const task = { prompt: 'existing item', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' }
    await engine.enqueueMany(Array.from({ length: 49 }, () => task))

    await expect(engine.enqueueMany([
      task,
      { ...task, prompt: 'must not be partially appended' },
    ])).rejects.toMatchObject({ status: 409, message: 'too many active queue items' })
    const tasks = (await engine.snapshot()).tasks
    expect(tasks).toHaveLength(49)
    expect(tasks.every(item => item.prompt === 'existing item')).toBe(true)
  })

  it('summarizes only waiting tasks without probing the model catalog', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    await engine.enqueueMany([
      { prompt: 'first import', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' },
      { prompt: 'second import', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' },
    ])
    vi.mocked(controller.modelCatalog).mockClear()

    expect(await engine.summary()).toMatchObject({ supported: true, tier: 'peak', queuedCount: 2 })
    expect((await engine.summary()).nextSwitchInMs).toBeGreaterThan(0)
    expect(controller.modelCatalog).not.toHaveBeenCalled()
  })

  it('rejects an empty or oversized batch before any queue write', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    const task = { prompt: 'batch item', cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' }
    await expect(engine.enqueueMany([])).rejects.toThrow('at least one task')
    await expect(engine.enqueueMany(Array.from({ length: 51 }, () => task))).rejects.toMatchObject({ status: 409 })
    expect((await engine.snapshot()).tasks).toEqual([])
  })
})

/**
 * 按来源判档（issue #143）。
 *
 * 契约：候选按**来源**扩展——官方按量通道恒定合格；其它来源**用户为该来源 ×
 * 模型配了峰谷时段**才进候选（那是用户「声明这个来源有分时规则」的显式动作，
 * 与峰谷设置页同源）；启动闸门按**任务自己的来源**判定，不同来源同一时刻可以
 * 处于不同档位。
 */
describe('TaskQueueEngine per-source band (issue #143)', () => {
  /** 订阅路由的模型目录（报告者的现场：`dsh-opencode-go` 暴露 flash / pro）。 */
  function subscriptionController(): TaskQueueControllerFace {
    const { controller } = fakeController()
    vi.mocked(controller.modelCatalog).mockResolvedValue({
      default: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      groups: [
        {
          id: 'dsh-opencode-go',
          name: 'OpenCode Go',
          models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }],
        },
      ],
    })
    return controller
  }

  const routeChannel = (route: string): { source: string; saving: 'cash' | 'quota' | 'schedule' } | undefined => {
    if (route === 'deepseek-official') return { source: 'direct:deepseek-official', saving: 'cash' }
    if (route === 'dsh-opencode-go') return { source: 'direct:dsh-opencode-go', saving: 'schedule' }
    return undefined
  }

  /** 用户在峰谷设置里为该来源配的时段（报告者的现场：flash 与 pro 都配了）。 */
  const userSchedule = (): PeakSchedule => ({
    version: 2,
    models: {
      [scheduleKey('direct:dsh-opencode-go', 'flash')]: { windows: [540, 725, 840, 1085] },
      [scheduleKey('direct:dsh-opencode-go', 'pro')]: { windows: [540, 725, 840, 1085] },
    },
  })

  it('用户配了峰谷时段的来源进候选；官方通道标注「省现金」；未配的不进', async () => {
    const { controller } = fakeController()
    vi.mocked(controller.modelCatalog).mockResolvedValue({
      default: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat' }] },
        { id: 'dsh-opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
        { id: 'discount-relay', name: 'Discount Relay', models: [{ id: 'deepseek-flash', name: 'via relay' }] },
      ],
    })
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, undefined, {
      resolveRouteChannel: routeChannel,
      resolvePeakSchedule: userSchedule,
    })
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.models.map(model => [model.provider, model.saving])).toEqual([
      ['deepseek-official', 'cash'],
      // 插件认不出该通道的计费性质 → 只声明「按你配置的时段排程」，不猜省什么。
      ['dsh-opencode-go', 'schedule'],
    ])
    // 中转站仍然 fail closed（没配时段，也无官方峰谷价）。
    expect(snapshot.models.some(model => model.provider === 'discount-relay')).toBe(false)
    expect(snapshot.blockedReason).toBeUndefined()
  })

  it('没有通道解析器时其它路由仍不进候选（缺能力即降级，老宿主行为不变）', async () => {
    const controller = subscriptionController()
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.models).toEqual([])
    expect(snapshot.blockedReason).toBe('no-official-route')
  })

  it('有订阅通道但用户没给它的模型配峰谷时段时，根因与「没有通道」分开说', async () => {
    const { controller } = fakeController()
    vi.mocked(controller.modelCatalog).mockResolvedValue({
      default: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      groups: [{ id: 'dsh-opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] }],
    })
    // 有通道解析器、但 schedule 为空 → 用户没配时段。
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, undefined, { resolveRouteChannel: routeChannel })
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.models).toEqual([])
    expect(snapshot.blockedReason).toBe('no-scheduled-model')
  })

  it('启动闸门按任务自己的来源判定：官方通道此刻是峰、订阅通道此刻是谷时，订阅任务先跑', async () => {
    // 官方窗口 09:00–12:00 是峰；订阅通道配成 00:00–06:00（此时是谷）。
    const schedule: PeakSchedule = {
      version: 2,
      models: { [scheduleKey('direct:dsh-opencode-go', 'flash')]: { windows: [0, 360] } },
    }
    const { controller, prompts } = fakeController()
    vi.mocked(controller.modelCatalog).mockResolvedValue({
      default: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat' }] },
        { id: 'dsh-opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
      ],
    })
    const engine = makeEngine(controller, () => PEAK, undefined, undefined, {
      resolveRouteChannel: routeChannel,
      resolvePeakSchedule: () => schedule,
    })
    engine.start()

    // 先入队官方通道的任务（此刻是峰 → 不该跑），再入队订阅通道的任务（此刻是谷 → 该跑）。
    await enqueue(engine, 'official task', { provider: 'deepseek-official', model: 'deepseek-flash' })
    await enqueue(engine, 'subscription task', { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' })

    await vi.waitFor(async () => {
      const tasks = (await engine.snapshot()).tasks
      expect(tasks.find(task => task.prompt === 'subscription task')?.status).toBe('completed')
    })
    // 官方通道那个仍在排队：它的来源此刻是峰。
    const tasks = (await engine.snapshot()).tasks
    expect(tasks.find(task => task.prompt === 'official task')?.status).toBe('queued')
    expect(prompts).toHaveLength(1)
  })

  it('档位按来源分列下发：同一快照里不同候选可以处于不同档位', async () => {
    const schedule: PeakSchedule = {
      version: 2,
      models: { [scheduleKey('direct:dsh-opencode-go', 'flash')]: { windows: [0, 360] } },
    }
    const { controller } = fakeController()
    vi.mocked(controller.modelCatalog).mockResolvedValue({
      default: { provider: 'deepseek-official', model: 'deepseek-flash' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat' }] },
        { id: 'dsh-opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
      ],
    })
    const engine = makeEngine(controller, () => PEAK, undefined, undefined, {
      resolveRouteChannel: routeChannel,
      resolvePeakSchedule: () => schedule,
    })
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.models.find(model => model.provider === 'deepseek-official')?.tier).toBe('peak')
    expect(snapshot.models.find(model => model.provider === 'dsh-opencode-go')?.tier).toBe('offPeak')
  })

  it('宿主 0.2.3-alpha.4 适配：controller 没有 modelCatalog 时走注入的 llm registry 后备枚举', async () => {
    // alpha.4 形状的 controller：只有 5 个基本方法，没有 modelCatalog。
    const { controller } = fakeController()
    delete (controller as Partial<Record<'modelCatalog', unknown>>).modelCatalog
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, undefined, {
      resolveModelCatalog: async () => ({
        default: { provider: 'deepseek-official', model: 'deepseek-flash' },
        groups: [
          { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek Chat' }] },
        ],
      }),
    })
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.models.map(model => [model.provider, model.id])).toEqual([
      ['deepseek-official', 'deepseek-flash'],
    ])
    expect(snapshot.defaultModel).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
    expect(snapshot.blockedReason).toBeUndefined()
  })

  it('controller 没有 modelCatalog 且无后备枚举 → 如实报无通道（不猜目录）', async () => {
    const { controller } = fakeController()
    delete (controller as Partial<Record<'modelCatalog', unknown>>).modelCatalog
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()

    const snapshot = await engine.snapshot(true)
    expect(snapshot.supported).toBe(false)
    expect(snapshot.models).toEqual([])
  })
})

/**
 * 来源会话续跑（issue #118）。
 *
 * 契约：入队时记录来源会话 → 执行时优先在该会话内续跑（保留上下文与分组）；
 * 来源会话不可用时回退为新建会话，并把原因写在卡片上；复用路径不新建会话、
 * 也不动来源会话的模型。
 */
describe('TaskQueueEngine source Session reuse (issue #118)', () => {
  it('continues inside the source Session when it is idle and available', async () => {
    const { controller, prompts } = fakeController({
      sessions: [{ sessionId: 'session-source', cwd: workspace, running: false }],
    })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine, 'continue here', { sourceSessionId: 'session-source', reuseSource: true })

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(prompts.map(prompt => prompt.sessionId)).toEqual(['session-source'])
    // 复用路径不新建会话；也不对来源会话调 selectModel——那会改用户的全局默认模型
    // 并在用户自己的会话日志里留下 model/selection 事件。
    expect(controller.create).not.toHaveBeenCalled()
    expect(controller.selectModel).not.toHaveBeenCalled()
    const task = (await engine.snapshot()).tasks[0]
    expect(task?.sessionId).toBe('session-source')
    expect(task?.sourceSessionId).toBe('session-source')
    expect(task?.reuseSource).toBe(true)
    expect(task?.fallbackReason).toBeUndefined()
  })

  it.each([
    ['source session no longer exists', [{ sessionId: 'session-other', running: false }]],
    ['source session is busy', [{ sessionId: 'session-source', running: true }]],
    ['source session belongs to a subagent', [{ sessionId: 'session-source', origin: 'subagent' }]],
    ['source session working directory changed', [{ sessionId: 'session-source', cwd: '/somewhere/else' }]],
  ] as const)('falls back to a new Session when %s', async (reason, sessions) => {
    const { controller, prompts, createCalls } = fakeController({ sessions })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine, 'fallback task', { sourceSessionId: 'session-source', reuseSource: true })

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(createCalls).toHaveLength(1)
    expect(prompts[0]?.sessionId).not.toBe('session-source')
    const task = (await engine.snapshot()).tasks[0]
    expect(task?.fallbackReason).toBe(reason)
  })

  it('falls back when the source Session is archived', async () => {
    const { controller, prompts } = fakeController({
      sessions: [{ sessionId: 'session-source', running: false }],
    })
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, {
      archivedSessionIds: ['session-source'],
      workspaceIdOfPath: () => undefined,
    })
    engine.start()
    await enqueue(engine, 'archived source', { sourceSessionId: 'session-source', reuseSource: true })

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(prompts[0]?.sessionId).not.toBe('session-source')
    expect((await engine.snapshot()).tasks[0]?.fallbackReason).toBe('source session is archived')
  })

  it('falls back when the host cannot list Sessions', async () => {
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine, 'no session list', { sourceSessionId: 'session-source', reuseSource: true })

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(prompts[0]?.sessionId).not.toBe('session-source')
    expect((await engine.snapshot()).tasks[0]?.fallbackReason).toBe('this host cannot inspect Sessions')
  })

  it('keeps the isolated-Session default when reuse is not authorized', async () => {
    const { controller, prompts, createCalls } = fakeController({
      sessions: [{ sessionId: 'session-source', cwd: workspace, running: false }],
    })
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()
    await enqueue(engine, 'still isolated', { sourceSessionId: 'session-source', reuseSource: false })

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(createCalls).toHaveLength(1)
    expect(prompts[0]?.sessionId).not.toBe('session-source')
    const task = (await engine.snapshot()).tasks[0]
    expect(task?.reuseSource).toBe(false)
    expect(task?.fallbackReason).toBeUndefined()
  })

  it('creates the Session inside its workspace so it is not orphaned', async () => {
    const { controller, createCalls } = fakeController()
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, {
      archivedSessionIds: [],
      workspaceIdOfPath: (path) => (path === workspace ? 'workspace-1' : undefined),
    })
    engine.start()
    await enqueue(engine, 'grouped task')

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    // 归组走 create({ workspaceId })：宿主据此把会话挂进工作区，且不能再带 cwd。
    expect(createCalls).toEqual([{ workspaceId: 'workspace-1' }])
  })

  it('creates a cwd Session when no workspace matches the task directory', async () => {
    const { controller, createCalls } = fakeController()
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, {
      archivedSessionIds: [],
      workspaceIdOfPath: () => undefined,
    })
    engine.start()
    await enqueue(engine, 'ungrouped task')

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(createCalls).toEqual([{ cwd: workspace }])
  })

  it('reads a queue file written before the source Session fields existed', async () => {
    await writeFile(join(root, 'queue.json'), JSON.stringify({
      version: 1,
      tasks: [{
        id: 'legacy-1', prompt: 'legacy task', cwd: workspace,
        provider: 'deepseek-official', model: 'deepseek-flash',
        status: 'queued', createdAt: OFF_PEAK,
      }],
    }), { mode: 0o600 })
    const { controller, prompts } = fakeController()
    const engine = makeEngine(controller, () => OFF_PEAK)
    engine.start()

    await vi.waitFor(async () => {
      expect((await engine.snapshot()).tasks[0]?.status).toBe('completed')
    })
    expect(prompts).toHaveLength(1)
  })
})

describe('TaskQueueEngine stale queue lock recovery (issue #163)', () => {
  it('reclaims a stale empty queue lock and enqueues the task', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    // 0 字节锁：库层 holderExited() 永不接管，只能靠年龄自愈。
    const lockPath = join(root, 'queue.json.lock')
    const stale = new Date(Date.now() - 120_000)
    await writeFile(lockPath, '')
    await utimes(lockPath, stale, stale)

    await enqueue(engine)

    expect((await engine.snapshot()).tasks[0]?.status).toBe('queued')
    expect(await readFile(join(root, 'queue.json'), 'utf8')).toContain('harmless task')
    await expect(stat(lockPath)).rejects.toThrow()
  }, 15_000)

  it('keeps failing while the contending queue lock is fresh', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    // 新鲜锁：持有者 pid 为当前进程（恒存活），库层不会接管，也不得被自愈误删。
    const lockPath = join(root, 'queue.json.lock')
    await writeFile(lockPath, `${process.pid}\n`)

    await expect(enqueue(engine)).rejects.toThrow('timed out waiting for the writer lock')
    await expect(stat(lockPath)).resolves.toBeTruthy()
  }, 15_000)
})

describe('TaskQueueEngine 工作区清单为空的根因（issue #170）', () => {
  it('清单为空且宿主有解析不出目录的工作区时，快照带 unresolvedWorkspaces', async () => {
    const { controller } = fakeController()
    let asked = 0
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, undefined, {
      getWorkspaces: () => [],
      getUnresolvedWorkspaces: () => { asked += 1; return 22 },
    })
    engine.start()

    const snapshot = await engine.snapshot()
    expect(snapshot.workspaces).toEqual([])
    expect(snapshot.unresolvedWorkspaces).toBe(22)
    expect(asked).toBe(1)
  })

  it('清单非空时既不下发也不问（正常路径零额外读取）', async () => {
    const { controller } = fakeController()
    const getUnresolvedWorkspaces = vi.fn(() => 22)
    const engine = makeEngine(controller, () => OFF_PEAK, undefined, undefined, { getUnresolvedWorkspaces })
    engine.start()

    const snapshot = await engine.snapshot()
    expect(snapshot.workspaces.length).toBe(1)
    expect(snapshot.unresolvedWorkspaces).toBeUndefined()
    expect('unresolvedWorkspaces' in snapshot).toBe(false)
    expect(getUnresolvedWorkspaces).not.toHaveBeenCalled()
  })

  it('解析不出的是 0 条、或宿主没有接线时字段缺席（旧接线行为不变）', async () => {
    const { controller } = fakeController()
    const zero = makeEngine(controller, () => OFF_PEAK, undefined, undefined, {
      getWorkspaces: () => [],
      getUnresolvedWorkspaces: () => 0,
    })
    zero.start()
    const wired = await zero.snapshot()
    expect(wired.unresolvedWorkspaces).toBeUndefined()
    expect('unresolvedWorkspaces' in wired).toBe(false)

    const legacy = makeEngine(controller, () => OFF_PEAK, undefined, undefined, { getWorkspaces: () => [] })
    legacy.start()
    const snapshot = await legacy.snapshot()
    expect(snapshot.workspaces).toEqual([])
    expect('unresolvedWorkspaces' in snapshot).toBe(false)
  })
})
