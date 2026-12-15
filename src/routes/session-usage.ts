/**
 * 路由：GET /api/billing/session-usage?session=<id>
 *
 * 单会话用量切片（issue #157）：输入框旁的即时代费条按会话显示「本轮 / 会话」
 * 费用，此前直接读聚合文档的 `bySession` / `byTurn`——这两张表只有宿主按内置
 * 目录算好的 cost，而用户在设置里填的自定义单价只存在浏览器 localStorage，
 * 于是自定义价模型的会话在代费条上恒为 0。更糟的是 `bySession` 按费用倒序只
 * 下发前 100 行：这类会话在宿主侧费用为 0、排在末尾，会话数一多连行都被挤掉。
 *
 * 本端点按会话 id 现取该会话（含全部后代子会话）的 token 桶，形状与聚合文档的
 * byModel / byDayModels / byDayModelsSite 同形，客户端直接喂给仪表盘同一个
 * `recostWithUserPrices` 重估——不另写一套计价。只读、回环限定、响应体很小
 * （桶数 = 天数 × 模型 × 站点），与 usage-stats 同频（30s）轮询可负担。
 *
 * 状态码：200 有切片；400 缺 `session` 或形态非法；404 该会话没有任何已计入的
 * 调用（新会话 / 不存在的 id）；503 聚合器抛错。客户端对非 200 一律回落到
 * 聚合文档的 bySession 行（即本端点出现之前的数字）。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { UsageAggregator } from '../aggregate.ts'
import { ANONYMOUS_ROUTE_AUTH, guardLoopback } from '../guard.ts'

/** 路由依赖。 */
export interface SessionUsageDeps {
  trustedHosts: ReadonlySet<string>
  /** 聚合器（仅用 .sessionUsageSliceOf；它内部先等一次聚合）。 */
  aggregator: Pick<UsageAggregator, 'sessionUsageSliceOf'>
}

/** 会话 id 长度上限：真实 id 远短于此；超长串直接拒绝，不进聚合器的条目索引。 */
const SESSION_ID_MAX_LENGTH = 200

/**
 * 从请求 URL 里取 `session` 查询参数。导出供测试：纯函数。
 * @param url - 请求的原始 URL（含查询串）。
 * @returns 合法的会话 id；缺失 / 空串 / 超长 / 含控制字符时 undefined。
 */
export function sessionParamOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined
  let raw: string | null
  try {
    raw = new URL(url, 'http://127.0.0.1').searchParams.get('session')
  } catch {
    // URL 解析失败（畸形请求行）：按缺参处理，回 400。
    return undefined
  }
  if (raw === null || raw === '' || raw.length > SESSION_ID_MAX_LENGTH) return undefined
  // 控制字符不可能是真实会话 id；放行只会把它写进日志与响应体。
  if (/[\u0000-\u001f\u007f]/.test(raw)) return undefined
  return raw
}

export function registerSessionUsageRoute(ctx: Context, deps: SessionUsageDeps): void {
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: '/api/billing/session-usage',
      ...ANONYMOUS_ROUTE_AUTH,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guardLoopback(req, res, deps.trustedHosts)) return
        // 本端点只读：守卫放行的 POST 在此明确拒绝（每条路径 writeHead 第一句且仅一次）。
        if (req.method !== 'GET') {
          res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'method not allowed' }))
          return
        }
        const sessionId = sessionParamOf(req.url)
        if (sessionId === undefined) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'invalid session' }))
          return
        }
        let slice: Awaited<ReturnType<SessionUsageDeps['aggregator']['sessionUsageSliceOf']>>
        try {
          slice = await deps.aggregator.sessionUsageSliceOf(sessionId)
        } catch (error) {
          // 聚合器抛错不伪装成「会话不存在」：503 让客户端与日志都看得出是取数失败。
          console.warn('[usage-billing] session-usage slice failed:', error)
          res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'usage stats unavailable' }))
          return
        }
        if (slice === undefined) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'session not found', session: sessionId }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ session: sessionId, ...slice }))
      },
    }),
    'usage-billing: session-usage route',
  )
}
