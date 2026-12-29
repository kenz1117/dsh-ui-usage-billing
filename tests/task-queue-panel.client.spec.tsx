// @vitest-environment jsdom
/** Queue panel: explicit opt-in on new hosts and read-only fallback on old hosts. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TaskQueuePanel } from '../src/client/TaskQueuePanel.tsx'
import { zh } from '../src/client/locales.ts'
import type { TaskQueueSnapshot } from '../src/task-queue-shared.ts'

const t = (key: string, params?: Record<string, unknown>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  if (params === undefined) return raw
  // 与面板里的 t 同口径：{name} 占位符替换。
  return raw.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match))
}
const navigateToSession = vi.fn(() => 'opened' as const)

const BASE: TaskQueueSnapshot = {
  supported: true,
  tier: 'offPeak',
  nextSwitchInMs: 30_000,
  tasks: [],
  workspaces: [{ path: '/tmp/work', title: 'Work' }],
  models: [{ provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-flash', name: 'DeepSeek Chat' }],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

beforeEach(() => {
  localStorage.clear()
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function jsonFile(text: string, name: string): File {
  const file = new File([text], name, { type: 'application/json' })
  // jsdom's File has no Blob.text(); the browser path under test does.
  Object.defineProperty(file, 'text', { value: async () => text })
  return file
}

describe('TaskQueuePanel', () => {
  it('shows a read-only explanation when the host lacks Session control', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...BASE, supported: false })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    expect(await screen.findByTestId('queue-unsupported')).toBeTruthy()
    expect(screen.getByText(t('queueUnsupportedBody'))).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: t('queueEnqueue') })).toBeNull()
  })

  it('explains an empty candidate list as a missing official route (issue #143)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...BASE,
      models: [],
      blockedReason: 'no-official-route',
      defaultModel: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
    })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    expect(await screen.findByText(t('queueNoOfficialRoute'))).toBeTruthy()
    // 入队控件仍在但禁用（没有候选模型可选）。
    expect((screen.getByRole('button', { name: t('queueEnqueue') }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('explains a host without any registered workspace (issue #143)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...BASE, workspaces: [] })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    expect(await screen.findByText(t('queueNoWorkspace'))).toBeTruthy()
  })

  it('separates registered-but-unreadable workspaces from "no workspace" (issue #170)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...BASE, workspaces: [], unresolvedWorkspaces: 22 })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    expect(await screen.findByText(t('queueWorkspaceUnresolved'))).toBeTruthy()
    // 「未发现宿主登记的工作区」会把人引去打开项目目录——登记了 22 个时不能这么说。
    expect(screen.queryByText(t('queueNoWorkspace'))).toBeNull()
    expect((screen.getByRole('button', { name: t('queueEnqueue') }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('separates the root cause of a subscription route without time-of-day models (issue #143)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...BASE,
      models: [],
      blockedReason: 'no-scheduled-model',
    })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    expect(await screen.findByText(t('queueNoScheduledModel'))).toBeTruthy()
  })

  it('labels what the off-peak window saves per candidate (issue #143)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...BASE,
      models: [
        { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-flash', name: 'DeepSeek Chat', saving: 'cash', tier: 'offPeak', nextSwitchInMs: 30_000 },
        { provider: 'dsh-opencode-go', providerName: 'OpenCode Go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', saving: 'schedule', tier: 'peak', nextSwitchInMs: 60_000 },
      ],
    })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    // 横幅按**所选模型**显示档位与「省什么」——默认选中第一个候选（官方、省现金）。
    // 横幅随快照先渲染，默认候选在 effect 中选定后才有对应的节省类型。
    await waitFor(() => {
      const band = screen.getByTestId('queue-band')
      expect(band.textContent).toContain(t('offPeak'))
      expect(band.textContent).toContain(t('queueSavingCash'))
    })
    // 候选下拉逐项标注「省什么」；插件认不出该通道计费性质的只说「按你配置的
    // 时段排程」，不猜省的是钱还是额度。
    const select = screen.getByTestId('queue-model-select') as HTMLSelectElement
    expect(select.options[0]?.textContent).toContain(t('queueSavingCash'))
    expect(select.options[1]?.textContent).toContain(t('queueSavingSchedule'))
  })

  it('shows the selected candidate’s own band when sources differ (issue #143)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...BASE,
      tier: 'peak',
      nextSwitchInMs: 90_000,
      models: [
        { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-flash', name: 'DeepSeek Chat', saving: 'cash', tier: 'peak', nextSwitchInMs: 90_000 },
        { provider: 'dsh-opencode-go', providerName: 'OpenCode Go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', saving: 'quota', tier: 'offPeak', nextSwitchInMs: 30_000 },
      ],
    })))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    const select = await screen.findByTestId('queue-model-select')
    // 等默认候选的 effect 提交，再切换来源，避免初始选中覆盖这次选择。
    await waitFor(() => expect(screen.getByTestId('queue-band').textContent).toContain(t('queueSavingCash')))
    fireEvent.change(select, { target: { value: JSON.stringify(['dsh-opencode-go', 'deepseek-v4.1-flash']) } })

    await waitFor(() => {
      const band = screen.getByTestId('queue-band')
      expect(band.textContent).toContain(t('offPeak'))
      expect(band.textContent).toContain(t('queueSavingQuota'))
    })
  })

  it('submits only the explicitly entered Prompt and renders the returned task', async () => {
    const requests: { url: string; body?: unknown }[] = []
    const queued: TaskQueueSnapshot = {
      ...BASE,
      tier: 'peak',
      tasks: [{
        id: 'task-1', prompt: 'Summarize the repository', cwd: '/tmp/work',
        provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1,
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as unknown
        requests.push({ url, body })
        return jsonResponse({ ok: true, snapshot: queued })
      }
      requests.push({ url })
      return jsonResponse(BASE)
    }))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    const textarea = await screen.findByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Summarize the repository' } })
    const button = screen.getByRole('button', { name: t('queueEnqueue') })
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(button)

    expect(await screen.findByTestId('queue-task-task-1')).toBeTruthy()
    const mutation = requests.find(request => request.body !== undefined)
    expect(mutation?.url).toBe('/api/billing/task-queue')
    expect(mutation?.body).toEqual({
      action: 'enqueue', prompt: 'Summarize the repository', cwd: '/tmp/work',
      provider: 'deepseek-official', model: 'deepseek-flash',
    })
    expect((textarea as HTMLTextAreaElement).value).toBe('')
  })

  it('imports a JSON batch with current workspace and model defaults', async () => {
    const requests: unknown[] = []
    const imported: TaskQueueSnapshot = {
      ...BASE,
      tasks: [
        { id: 'task-1', prompt: 'First', cwd: '/tmp/work', provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1 },
        { id: 'task-2', prompt: 'Second', cwd: '/tmp/work', provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1 },
      ],
    }
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)))
        return jsonResponse({ ok: true, snapshot: imported })
      }
      return jsonResponse(BASE)
    }))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)
    const input = await screen.findByTestId('queue-import-file')
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
    const file = jsonFile(JSON.stringify(['First', { prompt: 'Second' }]), 'tasks.json')
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByTestId('queue-task-task-2')).toBeTruthy()
    expect(requests).toEqual([{
      action: 'enqueueMany',
      tasks: [
        { prompt: 'First', cwd: '/tmp/work', provider: 'deepseek-official', model: 'deepseek-flash' },
        { prompt: 'Second', cwd: '/tmp/work', provider: 'deepseek-official', model: 'deepseek-flash' },
      ],
    }])
  })

  it('rejects malformed imports without issuing a mutation', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(BASE))
    vi.stubGlobal('fetch', fetchMock)
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)
    const input = await screen.findByTestId('queue-import-file')
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
    fireEvent.change(input, { target: { files: [jsonFile('[]', 'empty.json')] } })

    expect((await screen.findByRole('alert')).textContent).toContain(t('queueImportFormat'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps an error visible past a reload and auto-dismisses it at 8s (audit B1/O4)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const fetchMock = vi.fn(async () => jsonResponse(BASE))
      vi.stubGlobal('fetch', fetchMock)
      render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)
      const input = await screen.findByTestId('queue-import-file')
      await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
      fireEvent.change(input, { target: { files: [jsonFile('[]', 'empty.json')] } })
      expect((await screen.findByRole('alert')).textContent).toContain(t('queueImportFormat'))

      // O4：reload 成功（5s 轮询照跑）不再静默清除 error，读时间留足到 8s。
      await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
      expect(screen.getByRole('alert')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('auto-dismisses the import status notice at 4s (audit B1)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const imported: TaskQueueSnapshot = {
        ...BASE,
        tasks: [{ id: 'task-1', prompt: 'First', cwd: '/tmp/work', provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1 }],
      }
      vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') return jsonResponse({ ok: true, snapshot: imported })
        return jsonResponse(BASE)
      }))
      render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)
      const input = await screen.findByTestId('queue-import-file')
      await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false))
      fireEvent.change(input, { target: { files: [jsonFile(JSON.stringify(['First']), 'tasks.json')] } })
      expect((await screen.findByRole('status')).textContent).toContain(t('queueImported', { count: 1 }).slice(0, 6))

      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(screen.queryByRole('status')).not.toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(2_500) })
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses polling while the page is hidden and resumes on return (audit B2)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const fetchMock = vi.fn(async () => jsonResponse(BASE))
      vi.stubGlobal('fetch', fetchMock)
      render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1))
      // jsdom 的 document.hidden 是原型 getter，用实例自有属性遮蔽后派发事件。
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      const seen = fetchMock.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
      expect(fetchMock.mock.calls.length).toBe(seen)

      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(seen))
    } finally {
      delete (document as { hidden?: unknown }).hidden
      vi.useRealTimers()
    }
  })

  it('shows the planned target Session before the task runs and jumps to it (issue #118)', async () => {
    const queued: TaskQueueSnapshot = {
      ...BASE,
      tasks: [{
        id: 'task-1', prompt: 'Continue me', cwd: '/tmp/work',
        provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1,
        sourceSessionId: 'session-source', reuseSource: true,
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(queued)))
    render(
      <TaskQueuePanel
        t={t}
        language="zh"
        navigateToSession={navigateToSession}
        sessionTitleOf={(id: string) => (id === 'session-source' ? '我的会话' : undefined)}
      />,
    )

    const target = await screen.findByTestId('queue-task-target-task-1')
    expect(target.textContent).toContain('我的会话')
    // 目标会话在执行前就可知：按钮当场可点，直接跳到来源会话。
    fireEvent.click(screen.getByRole('button', { name: t('queueOpenSession') }))
    expect(navigateToSession).toHaveBeenCalledWith('session-source')
  })

  it('explains why the task fell back to a new Session (issue #118)', async () => {
    const queued: TaskQueueSnapshot = {
      ...BASE,
      tasks: [{
        id: 'task-1', prompt: 'Continue me', cwd: '/tmp/work',
        provider: 'deepseek-official', model: 'deepseek-flash', status: 'queued', createdAt: 1,
        sourceSessionId: 'session-source', reuseSource: true,
        fallbackReason: 'source session is busy',
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(queued)))
    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} />)

    const target = await screen.findByTestId('queue-task-target-task-1')
    expect(target.textContent).toContain('source session is busy')
    // 降级后的目标是一个还没建出来的新会话：执行前没有可跳的会话。
    expect(screen.queryByRole('button', { name: t('queueOpenSession') })).toBeNull()
  })

  it('reports the Session the task actually ran in (issue #118)', async () => {
    const done: TaskQueueSnapshot = {
      ...BASE,
      tasks: [{
        id: 'task-1', prompt: 'Continue me', cwd: '/tmp/work',
        provider: 'deepseek-official', model: 'deepseek-flash', status: 'completed', createdAt: 1,
        sessionId: 'session-source', sourceSessionId: 'session-source', reuseSource: true,
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(done)))
    render(
      <TaskQueuePanel
        t={t}
        language="zh"
        navigateToSession={navigateToSession}
        sessionTitleOf={(id: string) => (id === 'session-source' ? '我的会话' : undefined)}
      />,
    )

    const target = await screen.findByTestId('queue-task-target-task-1')
    expect(target.textContent).toContain('我的会话')
    // 复用任务不切来源会话的模型，注记说清楚这一点。
    expect(target.textContent).toContain(t('queueReuseModelNote'))
  })

  it('states the current execution mode in the safety note (issue #118)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(BASE)))
    const { unmount } = render(
      <TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} reuseSourceSession={false} />,
    )
    expect(await screen.findByText(t('queueSafetyIsolated'))).toBeTruthy()
    unmount()

    render(<TaskQueuePanel t={t} language="zh" navigateToSession={navigateToSession} reuseSourceSession />)
    expect(await screen.findByText(t('queueSafetyReuse'))).toBeTruthy()
  })
})
