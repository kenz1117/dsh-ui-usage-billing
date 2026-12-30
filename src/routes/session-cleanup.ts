/**
 * 路由：GET/POST /api/billing/session-cleanup（issue #172）
 *
 * GET 读会话清理状态（已清理数量 + 是否从总额扣除）；POST 执行清理动作：
 * - `{ action: 'hide', ids: string[] }`：把指定会话从「会话明细」移除；
 * - `{ action: 'clearAll' }`：清空当前全部已知会话；
 * - `{ action: 'restore' }`：恢复全部已清理会话；
 * - `{ action: 'setExcludeFromTotals', excludeFromTotals: boolean }`：切换
 *   「清理的会话是否同时从总额扣除」（缺省关）。
 *
 * 写操作与其它写路由同姿态：只接受回环来源的 JSON 请求；清理状态由服务端
 * 持久化，因为扣减总额发生在聚合层（客户端 localStorage 到不了那里）。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ANONYMOUS_ROUTE_AUTH, guardLoopback, isLoopbackOrigin } from '../guard.ts'
import { MAX_SESSION_ID_LENGTH, type SessionCleanupSummary } from '../hidden-sessions-store.ts'

export interface SessionCleanupDeps {
  trustedHosts: ReadonlySet<string>
  read: () => SessionCleanupSummary
  hide: (ids: readonly string[]) => Promise<SessionCleanupSummary>
  clearAll: () => Promise<SessionCleanupSummary>
  restore: () => Promise<SessionCleanupSummary>
  setExcludeFromTotals: (on: boolean) => Promise<SessionCleanupSummary>
}

/** 请求体校验失败（与存储失败分开，便于回 400 / 503）。 */
export class SessionCleanupInputError extends Error {}

const MAX_BODY_BYTES = 256 * 1024
/** 单个请求一次最多提交的会话 id 数（防止超长名单撑爆请求体 / 清理文件）。 */
const MAX_IDS_PER_REQUEST = 10_000

type CleanupRequest =
  | { action: 'hide'; ids: string[] }
  | { action: 'clearAll' }
  | { action: 'restore' }
  | { action: 'setExcludeFromTotals'; excludeFromTotals: boolean }

function parseCleanupRequest(raw: unknown): CleanupRequest {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new SessionCleanupInputError('invalid body')
  const body = raw as Record<string, unknown>
  switch (body.action) {
    case 'hide': {
      const ids = body.ids
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS_PER_REQUEST
        || ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > MAX_SESSION_ID_LENGTH)) {
        throw new SessionCleanupInputError('invalid ids')
      }
      return { action: 'hide', ids: ids as string[] }
    }
    case 'clearAll': return { action: 'clearAll' }
    case 'restore': return { action: 'restore' }
    case 'setExcludeFromTotals': {
      if (typeof body.excludeFromTotals !== 'boolean') throw new SessionCleanupInputError('invalid excludeFromTotals')
      return { action: 'setExcludeFromTotals', excludeFromTotals: body.excludeFromTotals }
    }
    default: throw new SessionCleanupInputError('unknown action')
  }
}

function reply(res: ServerResponse, status: number, value: SessionCleanupSummary | { error: string; message?: string }): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

export function registerSessionCleanupRoute(ctx: Context, deps: SessionCleanupDeps): void {
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: '/api/billing/session-cleanup',
      ...ANONYMOUS_ROUTE_AUTH,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guardLoopback(req, res, deps.trustedHosts)) return
        let request: CleanupRequest | undefined
        if (req.method === 'POST') {
          if (!isLoopbackOrigin(req.headers.origin, deps.trustedHosts)) return reply(res, 403, { error: 'forbidden: loopback only', message: '仅限本机请求' })
          const mediaType = req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
          if (mediaType !== 'application/json') return reply(res, 415, { error: 'unsupported content-type', message: '请使用 application/json' })
          const chunks: Buffer[] = []
          let bytes = 0
          let raw: unknown
          try {
            // 提前结束迭代时不销毁连接（与 peak-schedule 路由同一姿态）。
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
              bytes += buf.length
              if (bytes > MAX_BODY_BYTES) {
                req.resume()
                return reply(res, 413, { error: 'body too large', message: '请求体过大' })
              }
              chunks.push(buf)
            }
            raw = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
          } catch {
            return reply(res, 400, { error: 'invalid json body', message: '请求 JSON 无效' })
          }
          try {
            request = parseCleanupRequest(raw)
          } catch (error) {
            if (error instanceof SessionCleanupInputError) return reply(res, 400, { error: error.message, message: '会话清理请求格式无效' })
            throw error
          }
        } else if (req.method !== 'GET') {
          return reply(res, 405, { error: 'method not allowed' })
        }

        try {
          const summary = request === undefined
            ? deps.read()
            : request.action === 'hide' ? await deps.hide(request.ids)
              : request.action === 'clearAll' ? await deps.clearAll()
                : request.action === 'restore' ? await deps.restore()
                  : await deps.setExcludeFromTotals(request.excludeFromTotals)
          reply(res, 200, summary)
        } catch {
          reply(res, 503, { error: 'session cleanup unavailable', message: '会话清理状态暂不可用' })
        }
      },
    }),
    'usage-billing: session-cleanup route',
  )
}
