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
/** 会话 id 长度上限（与路由校验同口径）。 */
export declare const MAX_SESSION_ID_LENGTH = 512;
export interface HiddenSessionsDocument {
    version: 1;
    ids: string[];
    excludeFromTotals: boolean;
}
/** 聚合层用的只读快照（ids 引用只在内容变化时换代）。 */
export interface HiddenSessionsSnapshot {
    ids: ReadonlySet<string>;
    excludeFromTotals: boolean;
    /** 内容版本号：每次有效变更 +1；聚合器据此让 TTL 缓存失效。 */
    revision: number;
}
export interface SessionCleanupSummary {
    count: number;
    excludeFromTotals: boolean;
}
/** Open the durable session-cleanup store (single writer per process, file-locked). */
export declare function openHiddenSessionsStore(path: string): {
    snapshot: () => HiddenSessionsSnapshot;
    summary: () => SessionCleanupSummary;
    /** 把给定会话 id 加入清理名单（幂等；空名单是 no-op）。 */
    hide(ids: readonly string[]): Promise<SessionCleanupSummary>;
    /** 恢复全部已清理会话（只清名单，不动「从总额扣除」开关）。 */
    restore(): Promise<SessionCleanupSummary>;
    /** 切换「清理的会话从总额扣除」。 */
    setExcludeFromTotals(on: boolean): Promise<SessionCleanupSummary>;
};
export type HiddenSessionsStore = ReturnType<typeof openHiddenSessionsStore>;
//# sourceMappingURL=hidden-sessions-store.d.ts.map