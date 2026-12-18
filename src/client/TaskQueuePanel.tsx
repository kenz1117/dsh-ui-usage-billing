/** Off-peak task queue panel: explicit enqueue, visible outcomes, safe old-host fallback. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import type { BillingLanguage } from './usage-billing-settings.ts'
import type { UsageBillingKey } from './locales.ts'
import type { TaskQueueInput, TaskQueueSnapshot, TaskQueueStatus, TaskQueueTask } from '../task-queue-shared.ts'
import { loadTaskQueue, mutateTaskQueue, type TaskQueueAction } from './api/task-queue.ts'
import { formatSwitchCountdown } from './pricing.ts'
import { queueBlockedKey, savingKey } from './queue-eligibility.ts'
import css from './TaskQueuePanel.module.css'

interface TaskQueuePanelProps {
  readonly t: (key: UsageBillingKey, params?: Record<string, unknown>) => string
  readonly language: BillingLanguage
  readonly navigateToSession: (sessionId: string) => 'opened' | 'unavailable' | 'failed'
  /** 会话标题（issue #118）：卡片显示「将在会话 X 继续」；取不到就显示 id 短码。 */
  readonly sessionTitleOf?: (sessionId: string) => string | undefined
  /** 「在来源会话继续」开关当前状态：决定安全提示文案。 */
  readonly reuseSourceSession?: boolean
}

const STATUS_KEY: Record<TaskQueueStatus, UsageBillingKey> = {
  queued: 'queueStatusQueued', starting: 'queueStatusStarting', running: 'queueStatusRunning',
  completed: 'queueStatusCompleted', failed: 'queueStatusFailed',
}

/** 面板提示与 quick-queue 同纪律：错误 8s、状态 4s，自动消失不常驻（2026-11-01 用户反馈同源）。 */
const ERROR_NOTICE_MS = 8_000
const STATUS_NOTICE_MS = 4_000

function isTerminal(task: TaskQueueTask): boolean {
  return task.status === 'completed' || task.status === 'failed'
}

function modelValue(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

/** 会话 id 短码：标题取不到时用它，别把整串 uuid 怼到界面上。 */
function shortSessionId(sessionId: string): string {
  const bare = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  return bare.length <= 8 ? bare : bare.slice(0, 8)
}

interface ImportDefaults {
  readonly cwd: string
  readonly provider: string
  readonly model: string
}

/** Normalize only the transport shape; authoritative validation stays atomic on the server. */
export function parseTaskQueueImport(text: string, defaults: ImportDefaults): TaskQueueInput[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new Error('invalid task import')
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('invalid task import')
  return parsed.map(item => {
    if (typeof item === 'string') return { prompt: item, ...defaults }
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid task import')
    const input = item as TaskQueueInput
    return {
      prompt: input.prompt,
      cwd: input.cwd ?? defaults.cwd,
      provider: input.provider ?? defaults.provider,
      model: input.model ?? defaults.model,
    }
  })
}

export function TaskQueuePanel({ t, language, navigateToSession, sessionTitleOf, reuseSourceSession }: TaskQueuePanelProps): React.ReactNode {
  const [snapshot, setSnapshot] = useState<TaskQueueSnapshot | undefined>()
  const [prompt, setPrompt] = useState('')
  const [cwd, setCwd] = useState('')
  const [selection, setSelection] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const mutating = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const reload = useCallback(async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const next = await loadTaskQueue()
      // error 的生命周期归 8s 定时器管（含网络抖动的瞬时错误），不由下次
      // reload 成功静默抹掉——用户可能还没读完。
      if (mounted.current) setSnapshot(next)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      inFlight.current = false
    }
  }, [])

  // 页面隐藏时暂停轮询：窗口最小化/遮挡时不打无意义请求（quick-queue 同款门禁）。
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVisibility = (): void => { setPageVisible(!document.hidden) }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { document.removeEventListener('visibilitychange', onVisibility) }
  }, [])

  useEffect(() => {
    mounted.current = true
    if (!pageVisible) return
    void reload()
    const timer = setInterval(() => { void reload() }, 5_000)
    return () => {
      mounted.current = false
      clearInterval(timer)
    }
  }, [reload, pageVisible])

  // 提示自动消失：错误 8s（含网络抖动，不再靠下次 reload 成功静默抹掉）、
  // 状态 4s。两个槽位独立计时，互不覆盖。
  useEffect(() => {
    if (error === undefined) return
    const timer = window.setTimeout(() => { setError(undefined) }, ERROR_NOTICE_MS)
    return () => { window.clearTimeout(timer) }
  }, [error])

  useEffect(() => {
    if (notice === undefined) return
    const timer = window.setTimeout(() => { setNotice(undefined) }, STATUS_NOTICE_MS)
    return () => { window.clearTimeout(timer) }
  }, [notice])

  useEffect(() => {
    if (snapshot === undefined) return
    if (!snapshot.workspaces.some(workspace => workspace.path === cwd)) setCwd(snapshot.workspaces[0]?.path ?? '')
    if (!snapshot.models.some(model => modelValue(model.provider, model.id) === selection)) {
      setSelection(snapshot.models[0] === undefined ? '' : modelValue(snapshot.models[0].provider, snapshot.models[0].id))
    }
  }, [snapshot, cwd, selection])

  const run = useCallback(async (action: TaskQueueAction, clearPrompt = false): Promise<boolean> => {
    if (busy || mutating.current) return false
    mutating.current = true
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await mutateTaskQueue(action)
      if (!mounted.current) return false
      setSnapshot(next)
      if (clearPrompt) setPrompt('')
      return true
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      mutating.current = false
      // 不用 mounted 门禁：窗口隐藏期间 cleanup 会把 mounted.current 置 false，
      // 此处若跳过 setBusy(false)，按钮会卡在禁用态直到下次重渲染。
      // React 18 起卸载后 setState 是无害 no-op，直接调用即可。
      setBusy(false)
    }
  }, [busy])

  const active = useMemo(() => snapshot?.tasks.filter(task => !isTerminal(task)) ?? [], [snapshot])
  const history = useMemo(() => snapshot?.tasks.filter(isTerminal).slice().reverse() ?? [], [snapshot])
  const canConfigure = snapshot !== undefined && snapshot.supported && snapshot.workspaces.length > 0 && snapshot.models.length > 0
  // 空态文案按根因分层（issue #143）：工作区缺失 / 没有峰谷通道 / 通道里没有可用
  // 模型——与会话入队入口共用同一份判定（queue-eligibility.ts）。
  const blockedKey = snapshot === undefined ? undefined : queueBlockedKey(snapshot)
  // 档位横幅按**所选模型**显示（issue #143）：不同来源可能同一时刻处于不同档位
  // （订阅通道的倍率窗口与官方窗口不一定重合），全局档位会对所选模型说错话。
  const selectedModel = useMemo(() => snapshot?.models.find(model => modelValue(model.provider, model.id) === selection), [snapshot, selection])
  const timeOf = (value: number): string => new Date(value).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN')

  const enqueue = (): void => {
    if (prompt.trim() === '' || cwd === '' || selection === '') return
    const [provider, model] = JSON.parse(selection) as [string, string]
    void run({ action: 'enqueue', prompt, cwd, provider, model }, true)
  }

  const importTasks = async (file: File | undefined): Promise<void> => {
    if (file === undefined || !canConfigure || busy || selection === '') return
    setError(undefined)
    setNotice(undefined)
    try {
      if (file.size > 10 * 1024 * 1024) {
        setError(t('queueImportTooLarge'))
        return
      }
      const [provider, model] = JSON.parse(selection) as [string, string]
      const tasks = parseTaskQueueImport(await file.text(), { cwd, provider, model })
      if (await run({ action: 'enqueueMany', tasks }) && mounted.current) {
        setNotice(t('queueImported', { count: tasks.length }))
      }
    } catch {
      if (mounted.current) setError(t('queueImportFormat'))
    }
  }

  const openSession = (sessionId: string): void => {
    const result = navigateToSession(sessionId)
    setNotice(result === 'opened' ? undefined : t(result === 'unavailable' ? 'sessionOpenUnavailable' : 'sessionOpenFailed'))
  }

  const taskRow = (task: TaskQueueTask): React.ReactNode => {
    const workspace = snapshot?.workspaces.find(item => item.path === task.cwd)
    // issue #118：目标会话在**执行前**就可知——复用时是来源会话；降级为新建时
    // 才知道新会话在哪。标题取不到就退回 id 短码，不编造标题。
    const plannedSessionId = task.reuseSource === true ? task.sourceSessionId : undefined
    const reused = task.sourceSessionId !== undefined && task.sessionId === task.sourceSessionId
    const label = (sessionId: string): string => sessionTitleOf?.(sessionId) ?? shortSessionId(sessionId)
    const targetText = task.fallbackReason !== undefined
      ? t('queueFallbackReason', { reason: task.fallbackReason })
      : reused
        ? t('queueReuseDone', { session: label(task.sessionId!) })
        : plannedSessionId !== undefined
          ? t('queueReusePlanned', { session: label(plannedSessionId) })
          : undefined
    // 降级后的目标是一个还没建出来的新会话：执行前没有可跳的会话。
    const jumpSessionId = task.fallbackReason === undefined
      ? (task.sessionId ?? plannedSessionId)
      : task.sessionId
    return (
      <li className={css.queueTask} key={task.id} data-testid={`queue-task-${task.id}`}>
        <div className={css.queueTaskHead}>
          <span className={clsx(css.queueStatus, css[`queueStatus_${task.status}`])}>{t(STATUS_KEY[task.status])}</span>
          <span className={css.queueTaskMeta}>{workspace?.title ?? task.cwd} · {task.model}</span>
          <time className={css.queueTaskTime} dateTime={new Date(task.createdAt).toISOString()}>{timeOf(task.createdAt)}</time>
        </div>
        {targetText !== undefined && (
          <div className={css.queueTaskTarget} data-testid={`queue-task-target-${task.id}`}>
            <span>{targetText}</span>
            {reused && <span className={css.queueTaskTargetNote}>{t('queueReuseModelNote')}</span>}
          </div>
        )}
        <details className={css.queuePrompt}>
          <summary>{task.prompt.trim().slice(0, 180) || task.prompt.slice(0, 180)}</summary>
          <pre>{task.prompt}</pre>
        </details>
        {task.error !== undefined && <div className={css.queueTaskError} role="note">{task.error}</div>}
        <div className={css.queueTaskActions}>
          {jumpSessionId !== undefined && (
            <button type="button" className={css.queueLinkButton} onClick={() => { openSession(jumpSessionId) }}>
              {t('queueOpenSession')}
            </button>
          )}
          {(task.status === 'queued' || isTerminal(task)) && (
            <button type="button" className={css.queueLinkButton} disabled={busy} onClick={() => { void run({ action: 'remove', id: task.id }) }}>
              {t(task.status === 'queued' ? 'queueRemoveQueued' : 'queueRemoveHistory')}
            </button>
          )}
        </div>
      </li>
    )
  }

  return (
    <div className={css.queuePanel} data-testid="billing-tab-panel-queue">
      <section className={css.queueHero}>
        <div>
          <div className={css.queueTitleRow}>
            <h2 className={css.queueTitle}>{t('tabQueue')}</h2>
            <span className={css.queuePreview}>Preview</span>
          </div>
          <p className={css.queueSubtitle}>{t('queueSubtitle')}</p>
        </div>
        {snapshot?.supported && (
          <div
            className={clsx(css.queueBand, (selectedModel?.tier ?? snapshot.tier) === 'offPeak' ? css.queueBandOff : css.queueBandPeak)}
            data-testid="queue-band"
          >
            <strong>{t((selectedModel?.tier ?? snapshot.tier) === 'offPeak' ? 'offPeak' : 'peak')}</strong>
            <span>
              {t((selectedModel?.tier ?? snapshot.tier) === 'offPeak' ? 'queueUntilPeak' : 'queueUntilOffPeak')}{' '}
              {formatSwitchCountdown(selectedModel?.nextSwitchInMs ?? snapshot.nextSwitchInMs)}
            </span>
            {selectedModel !== undefined && (
              <span className={css.queueBandSaving}>
                {t(savingKey(selectedModel.saving))}
              </span>
            )}
          </div>
        )}
      </section>

      {error !== undefined && <div className={css.queueNoticeError} role="alert">{error}</div>}
      {notice !== undefined && <div className={css.queueNotice} role="status">{notice}</div>}

      {snapshot === undefined ? (
        <div className={css.queueEmpty}>{t('queueLoading')}</div>
      ) : !snapshot.supported ? (
        <section className={css.queueUnsupported} data-testid="queue-unsupported">
          <h3>{t('queueUnsupportedTitle')}</h3>
          <p>{t('queueUnsupportedBody')}</p>
        </section>
      ) : (
        <>
          <section className={css.queueComposer}>
            <div className={css.queueSafety}>
              {t('queueSafety')}
              <span className={css.queueSafetyMode}>
                {t(reuseSourceSession === true ? 'queueSafetyReuse' : 'queueSafetyIsolated')}
              </span>
            </div>
            {!canConfigure && <div className={css.queueNotice}>{snapshot.optionsError ?? (blockedKey === undefined ? t('queueNoOptions') : t(blockedKey))} <button type="button" className={css.queueRetry} disabled={busy} onClick={() => { void reload() }}>{t('tryAgain')}</button></div>}
            <div className={css.queueSelectors}>
              <label className={css.queueField}>
                <span>{t('queueWorkspace')}</span>
                <select value={cwd} disabled={!canConfigure || busy} onChange={event => { setCwd(event.target.value) }}>
                  {snapshot.workspaces.map(workspace => <option key={workspace.path} value={workspace.path}>{workspace.title}</option>)}
                </select>
              </label>
              <label className={css.queueField}>
                <span>{t('queueModel')}</span>
                <select value={selection} disabled={!canConfigure || busy} onChange={event => { setSelection(event.target.value) }} data-testid="queue-model-select">
                  {snapshot.models.map(model => (
                    <option key={modelValue(model.provider, model.id)} value={modelValue(model.provider, model.id)}>
                      {model.providerName} / {model.name} · {t(savingKey(model.saving))}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className={css.queuePromptField}>
              <span>{t('queuePromptLabel')}</span>
              <textarea
                value={prompt}
                disabled={!canConfigure || busy}
                maxLength={32_000}
                rows={5}
                placeholder={t('queuePromptPlaceholder')}
                onChange={event => { setPrompt(event.target.value) }}
              />
            </label>
            <div className={css.queueComposerFooter}>
              <span>{t('queuePrivacy')}</span>
              <div className={css.queueComposerActions}>
                <input
                  ref={fileInput}
                  className={css.queueFileInput}
                  data-testid="queue-import-file"
                  type="file"
                  accept="application/json,.json"
                  disabled={!canConfigure || busy}
                  onChange={event => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    void importTasks(file)
                  }}
                />
                <button
                  type="button"
                  className={css.queueSecondary}
                  title={t('queueImportHint')}
                  disabled={!canConfigure || busy}
                  onClick={() => { fileInput.current?.click() }}
                >
                  {t('queueImport')}
                </button>
                <button type="button" className={css.queuePrimary} disabled={!canConfigure || busy || prompt.trim() === ''} onClick={enqueue}>
                  {t('queueEnqueue')}
                </button>
              </div>
            </div>
          </section>

          <section className={css.queueListSection}>
            <div className={css.queueListHead}>
              <h3>{t('queueActive')} <span>{active.length}</span></h3>
              {history.length > 0 && (
                <button type="button" className={css.queueLinkButton} disabled={busy} onClick={() => { void run({ action: 'clearFinished' }) }}>
                  {t('queueClearFinished')}
                </button>
              )}
            </div>
            {active.length === 0 && history.length === 0
              ? <div className={css.queueEmpty}>{t('queueEmpty')}</div>
              : <ul className={css.queueList}>{active.map(taskRow)}{history.map(taskRow)}</ul>}
          </section>
        </>
      )}
    </div>
  )
}
