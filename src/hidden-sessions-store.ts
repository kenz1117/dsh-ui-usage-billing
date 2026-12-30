/**
 * 会话清理名单持久化（issue #172）。
 *
 * 用户在仪表盘「会话明细」里移除/清空的会话记在独立文件里（默认
 * `<harness home>/.dsh-usage-hidden-sessions.json`），不改动用账本——账本行
 * 仍留着（日志还在的会话每轮照常折叠，只是不进行细 / 不计总额），所以清理
 * 可恢复、历史重折也不受影响。
 *
 * `excludeFromTotals`（缺省 false）：关闭时清理只隐藏会话明细行，总额照旧与
 * 官方账单对得上；打开后被清理会话的用量从总览 / 日趋势 / 模型用量等所有
 * 总额桶里扣除（用户明示接受与官方账单不一致）。
 */

import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** 会话 id 长度上限（与路由校验同口径）。 */
export const MAX_SESSION_ID_LENGTH = 512

export interface HiddenSessionsDocument {
  version: 1
  ids: string[]
  excludeFromTotals: boolean
}

/** 聚合层用的只读快照（ids 引用只在内容变化时换代）。 */
export interface HiddenSessionsSnapshot {
  ids: ReadonlySet<string>
  excludeFromTotals: boolean
  /** 内容版本号：每次有效变更 +1；聚合器据此让 TTL 缓存失效。 */
  revision: number
}

export interface SessionCleanupSummary {
  count: number
  excludeFromTotals: boolean
}

function emptyDocument(): HiddenSessionsDocument {
  return { version: 1, ids: [], excludeFromTotals: false }
}

/** 读磁盘上的清理文档；缺失 / 损坏 / 形状不符一律按空名单（清理失败可恢复）。 */
function readSaved(path: string): HiddenSessionsDocument {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[usage-billing] session cleanup file unreadable; starting empty:', error)
    }
    return emptyDocument()
  }
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; ids?: unknown; excludeFromTotals?: unknown }
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1 || !Array.isArray(parsed.ids)) {
      console.warn('[usage-billing] session cleanup file has unexpected shape; starting empty')
      return emptyDocument()
    }
    const ids = parsed.ids.filter((id): id is string =>
      typeof id === 'string' && id.length > 0 && id.length <= MAX_SESSION_ID_LENGTH)
    return { version: 1, ids: [...new Set(ids)], excludeFromTotals: parsed.excludeFromTotals === true }
  } catch {
    console.warn('[usage-billing] session cleanup file is not valid JSON; starting empty')
    return emptyDocument()
  }
}

/** Open the durable session-cleanup store (single writer per process, file-locked). */
export function openHiddenSessionsStore(path: string) {
  let saved = readSaved(path)
  let revision = 0
  let snapshot: HiddenSessionsSnapshot = { ids: new Set(saved.ids), excludeFromTotals: saved.excludeFromTotals, revision }
  let queue: Promise<unknown> = Promise.resolve()

  const publish = (doc: HiddenSessionsDocument): void => {
    saved = doc
    revision += 1
    snapshot = { ids: new Set(doc.ids), excludeFromTotals: doc.excludeFromTotals, revision }
  }
  const summary = (): SessionCleanupSummary => ({ count: saved.ids.length, excludeFromTotals: saved.excludeFromTotals })

  /** 串行化写：锁内重读磁盘（多实例合并），mutate 返回 undefined = 内容无变化不落盘。 */
  const write = (mutate: (doc: HiddenSessionsDocument) => HiddenSessionsDocument | undefined): Promise<SessionCleanupSummary> => {
    const commit = queue.then(async () => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      await withFileLock(path, async () => {
        const previous = readSaved(path)
        const next = mutate(previous)
        if (next === undefined) {
          if (previous.ids.length !== saved.ids.length || previous.excludeFromTotals !== saved.excludeFromTotals
            || previous.ids.some((id, index) => id !== saved.ids[index])) publish(previous)
          return
        }
        await writeFileAtomic(path, JSON.stringify(next), { mode: 0o600, dirMode: 0o700 })
        publish(next)
      }, { waitMs: 2_000 })
      return summary()
    })
    queue = commit.catch(() => {})
    return commit
  }

  return {
    snapshot: (): HiddenSessionsSnapshot => snapshot,
    summary,
    /** 把给定会话 id 加入清理名单（幂等；空名单是 no-op）。 */
    hide(ids: readonly string[]): Promise<SessionCleanupSummary> {
      const clean = [...new Set(ids.filter(id =>
        typeof id === 'string' && id.length > 0 && id.length <= MAX_SESSION_ID_LENGTH))]
      if (clean.length === 0) return Promise.resolve(summary())
      return write((doc) => {
        const merged = [...new Set([...doc.ids, ...clean])]
        if (merged.length === doc.ids.length) return undefined
        return { ...doc, ids: merged }
      })
    },
    /** 恢复全部已清理会话（只清名单，不动「从总额扣除」开关）。 */
    restore(): Promise<SessionCleanupSummary> {
      return write((doc) => doc.ids.length === 0 ? undefined : { ...doc, ids: [] })
    },
    /** 切换「清理的会话从总额扣除」。 */
    setExcludeFromTotals(on: boolean): Promise<SessionCleanupSummary> {
      return write((doc) => doc.excludeFromTotals === on ? undefined : { ...doc, excludeFromTotals: on })
    },
  }
}

export type HiddenSessionsStore = ReturnType<typeof openHiddenSessionsStore>
