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
import type { Context } from '@deepseek-ai/cordis';
import { type SessionCleanupSummary } from '../hidden-sessions-store.ts';
export interface SessionCleanupDeps {
    trustedHosts: ReadonlySet<string>;
    read: () => SessionCleanupSummary;
    hide: (ids: readonly string[]) => Promise<SessionCleanupSummary>;
    clearAll: () => Promise<SessionCleanupSummary>;
    restore: () => Promise<SessionCleanupSummary>;
    setExcludeFromTotals: (on: boolean) => Promise<SessionCleanupSummary>;
}
/** 请求体校验失败（与存储失败分开，便于回 400 / 503）。 */
export declare class SessionCleanupInputError extends Error {
}
export declare function registerSessionCleanupRoute(ctx: Context, deps: SessionCleanupDeps): void;
//# sourceMappingURL=session-cleanup.d.ts.map