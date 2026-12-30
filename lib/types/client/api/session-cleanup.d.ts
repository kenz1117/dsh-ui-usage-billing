/**
 * GET/POST /api/billing/session-cleanup：会话清理状态读写（issue #172）。
 *
 * 清理状态存服务端（聚合层要用它隐藏明细行 / 从总额扣除），客户端只做展示
 * 与触发；写成功后由调用方刷新 usage-stats。
 */
export interface SessionCleanupState {
    count: number;
    excludeFromTotals: boolean;
}
export type SessionCleanupAction = {
    action: 'hide';
    ids: string[];
} | {
    action: 'clearAll';
} | {
    action: 'restore';
} | {
    action: 'setExcludeFromTotals';
    excludeFromTotals: boolean;
};
/** 读取会话清理状态；失败（服务未起 / 非 JSON）返回 undefined。 */
export declare function loadSessionCleanup(signal?: AbortSignal): Promise<SessionCleanupState | undefined>;
/** 提交一个清理动作；成功返回新状态，失败返回 undefined。 */
export declare function saveSessionCleanup(action: SessionCleanupAction): Promise<SessionCleanupState | undefined>;
//# sourceMappingURL=session-cleanup.d.ts.map