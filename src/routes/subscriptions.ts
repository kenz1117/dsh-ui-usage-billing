/**
 * 路由：GET /api/billing/subscriptions
 *
 * 订阅套餐额度（Kimi / Z.ai Coding / OpenCode / MiniMax / OpenRouter / Claude /
 * CommandCode / 腾讯云 TokenHub 等）。5 分钟缓存 + in-flight 去重（与 balance
 * 同模式——并发请求共享同一次进行中的刷新）。
 *
 * 路由文件只关心 HTTP 缓存逻辑：超时或未命中时触发 refreshOnce，失败时仍用
 * 旧缓存（不挂起已 writeHead 的响应）。上游查询（collectSubscriptions +
 * resolveSubscriptionKeys + 适配器 + 套餐知识库）在装配器里跑。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SubscriptionQuota } from '../pricing-shared.ts'
import { ANONYMOUS_ROUTE_AUTH, guardLoopback } from '../guard.ts'

interface CachedQuotas {
  quotas: readonly SubscriptionQuota[]
  at: number
}

/** 路由依赖。 */
export interface SubscriptionsDeps {
  trustedHosts: ReadonlySet<string>
  cached: () => CachedQuotas
  refreshOnce: () => Promise<void>
  /** 5 分钟缓存间隔（毫秒）。 */
  cacheMs: number
  /**
   * 刷新的总等待预算（毫秒）：超预算立刻回上一次成功的额度（stale 标记）。
   *
   * 与 balance 路由同因（issue #104）：上游额度接口不可达时（8s 超时 × 重试）
   * 响应会被长期挂住，占着浏览器的同源连接（每源 6 条）——多标签页各挂一条
   * 即让宿主自己的资源请求排队，界面整体卡死。
   */
  responseBudgetMs: number
}

export function registerSubscriptionsRoute(ctx: Context, deps: SubscriptionsDeps): void {
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: '/api/billing/subscriptions',
      ...ANONYMOUS_ROUTE_AUTH,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (!guardLoopback(req, res, deps.trustedHosts)) return
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        let stale = false
        if (Date.now() - deps.cached().at >= deps.cacheMs) {
          await Promise.race([
            deps.refreshOnce().then(() => undefined, (error: unknown) => {
              // 刷新意外抛错时仍用旧缓存响应，绝不让已 writeHead 的响应挂起。
              stale = true
              console.warn('[usage-billing] refreshQuotas failed; serving cached quotas:', error)
            }),
            new Promise<void>(resolve => { setTimeout(() => { stale = true; resolve() }, deps.responseBudgetMs).unref() }),
          ])
        }
        res.end(JSON.stringify({ quotas: deps.cached().quotas, ...(stale ? { stale: true } : {}) }))
      },
    }),
    'usage-billing: subscriptions route',
  )
}
