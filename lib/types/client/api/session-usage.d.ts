/**
 * GET /api/billing/session-usage?session=<id>：单会话用量切片（issue #157）。
 *
 * 输入框旁的即时代费条按它取当前会话（含后代子会话）的 token 桶，再按用户在
 * 设置里填的自定义单价重估。为什么不用聚合文档：`bySession` 只有宿主按内置
 * 目录算好的 cost，且按费用倒序只下发前 100 行——自定义价模型的会话在宿主侧
 * 费用为 0，会话数一多连行都被挤掉。
 *
 * 失败（非 2xx / 非 JSON / 形状不对 / 超时）返回 null：调用方回落到聚合文档的
 * `bySession` 行，即本端点出现之前的数字。切片按字段 typeof 逐桶校验——坏格会让
 * 重估算出 NaN，宁可整片弃用。
 */
import type { SessionUsageSlice } from '../domain/types.ts';
/** Path to the session-usage endpoint served by this plugin's node half. */
export declare const SESSION_USAGE_PATH = "/api/billing/session-usage";
/** 一格 token 桶的六个核心数字字段（与聚合文档形状金丝雀的同款检查）。 */
export declare function hasCoreNumbers(value: unknown): boolean;
/**
 * 取一个会话的用量切片；失败返回 null（调用方回落聚合文档的 bySession 行）。
 * @param sessionId - 当前会话 id。
 * @returns 本体（必带）与后代合计（无后代时缺省）的切片。
 */
export declare function loadSessionUsage(sessionId: string, signal?: AbortSignal): Promise<SessionUsageSlice | null>;
//# sourceMappingURL=session-usage.d.ts.map