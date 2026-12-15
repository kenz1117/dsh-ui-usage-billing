/**
 * 用户自定义单价显示重估：聚合发生在宿主进程（按内置目录计价），用户价只在
 * 客户端显示层生效。对 byDayModels（day×model 完整二维）中命中用户价的模型
 * 逐格平价重算 cost，并派生 byDay / byModel / total 的 cost；byTurn（每轮明细）
 * 逐行按同一规则重估（issue #157：输入框旁的即时代费条与仪表盘逐轮图共用）。
 * bySession / bySite / byTier 保持宿主原值——会话明细列表不带 token 桶，口径
 * 差异在设置面板注明；单个会话的累计另走单会话切片（{@link recostSliceCost}）。
 * 导出供测试：纯函数。
 */
import type { UsageSlice, UsageStats } from './types.ts';
/** 一格 token 桶里重估用到的三个维度（byDayModels / byTurn / 单会话切片的桶都满足）。 */
interface RecostCell {
    cacheHit: number;
    cacheMiss: number;
    output: number;
}
/** 每轮明细里重估用到的字段（`byTurn` 行的子集）。 */
export interface TurnCostInput extends RecostCell {
    /** 归因模型键。 */
    model: string;
    /** 宿主按内置目录算出的该轮费用（回落值）。 */
    cost: number;
    /** 该轮的峰谷档（服务端逐调用判档后写入）；旧快照缺省。 */
    scheduleTier?: 'peak' | 'offPeak';
}
/**
 * 一轮明细按用户价重估（issue #157）：输入框旁的即时代费条「本轮」与仪表盘逐轮图
 * 共用——两处不许各算一套。每轮行不带来源，按「默认价 → 唯一来源价」取价；该轮
 * 已判出的档位直接选对应价（比格内混合更准）。没有命中用户价、订阅通道的调用
 * （不计费）、或行缺 token 字段（旧快照）时原样返回。导出供测试：纯函数。
 * @param turn - 每轮明细行。
 * @param plan - 该轮的模型本期是否全部走订阅通道（`byModel[key].plan`）。
 * @returns 重估后的行（费用变了才是新对象）。
 */
export declare function repriceTurnCost<T extends TurnCostInput>(turn: T, plan?: boolean): T;
/**
 * 单会话用量切片按用户价重估后的费用合计（人民币元）：把切片当一份最小统计文档
 * 喂给 {@link recostWithUserPrices}——与仪表盘总览 / 日趋势同一个重估函数。
 * 没有用户价时即切片自带的宿主目录价。导出供测试：纯函数。
 * @param slice - 单会话端点下发的一片用量（本体或后代合计）。
 * @returns 重估后的费用合计。
 */
export declare function recostSliceCost(slice: UsageSlice): number;
export declare function recostWithUserPrices(stats: UsageStats): UsageStats;
export {};
//# sourceMappingURL=recost.d.ts.map