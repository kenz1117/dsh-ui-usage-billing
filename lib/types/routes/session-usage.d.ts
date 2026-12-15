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
import type { Context } from '@deepseek-ai/cordis';
import type { UsageAggregator } from '../aggregate.ts';
/** 路由依赖。 */
export interface SessionUsageDeps {
    trustedHosts: ReadonlySet<string>;
    /** 聚合器（仅用 .sessionUsageSliceOf；它内部先等一次聚合）。 */
    aggregator: Pick<UsageAggregator, 'sessionUsageSliceOf'>;
}
/**
 * 从请求 URL 里取 `session` 查询参数。导出供测试：纯函数。
 * @param url - 请求的原始 URL（含查询串）。
 * @returns 合法的会话 id；缺失 / 空串 / 超长 / 含控制字符时 undefined。
 */
export declare function sessionParamOf(url: string | undefined): string | undefined;
export declare function registerSessionUsageRoute(ctx: Context, deps: SessionUsageDeps): void;
//# sourceMappingURL=session-usage.d.ts.map