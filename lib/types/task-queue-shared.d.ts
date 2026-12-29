/** Browser-safe wire types for the opt-in off-peak task queue (issue #106). */
export type TaskQueueStatus = 'queued' | 'starting' | 'running' | 'completed' | 'failed';
/** Unvalidated enqueue input shared by the HTTP client and server-side engine. */
export interface TaskQueueInput {
    readonly prompt?: unknown;
    readonly cwd?: unknown;
    readonly provider?: unknown;
    readonly model?: unknown;
    /** 来源会话（issue #118）：入队时所在的会话，执行期据此续跑。 */
    readonly sourceSessionId?: unknown;
    /** 入队时是否授权复用来源会话（把设置开关的状态冻结进任务）。 */
    readonly reuseSource?: unknown;
}
export interface TaskQueueTask {
    readonly id: string;
    readonly prompt: string;
    readonly cwd: string;
    readonly provider: string;
    readonly model: string;
    readonly status: TaskQueueStatus;
    readonly createdAt: number;
    readonly startedAt?: number | undefined;
    readonly finishedAt?: number | undefined;
    /** 实际执行任务的会话（复用来源会话时等于 sourceSessionId）。 */
    readonly sessionId?: string | undefined;
    /** 来源会话 id（issue #118）：入队时所在的会话。 */
    readonly sourceSessionId?: string | undefined;
    /** 是否授权在该来源会话内续跑（入队时冻结的开关状态）。 */
    readonly reuseSource?: boolean | undefined;
    /** 从「续跑来源会话」降级为「新建会话」的原因（卡片展示）。 */
    readonly fallbackReason?: string | undefined;
    readonly error?: string | undefined;
}
export interface TaskQueueWorkspace {
    readonly path: string;
    readonly title: string;
}
export interface TaskQueueModel {
    readonly provider: string;
    readonly providerName: string;
    readonly id: string;
    readonly name: string;
    /**
     * 该候选「省」的是什么（issue #143）：官方按量通道省**现金**（谷档价更低），
     * 订阅通道省**订阅额度**（该通道的峰谷倍率）。两者窗口数值可能相同但语义
     * 不同，界面必须分开表述——混说就是假声明。
     */
    readonly saving: TaskQueueSaving;
    /** 该候选此刻所处的档位（按**它自己的**来源判定，不同来源可同时不同档）。 */
    readonly tier: 'peak' | 'offPeak';
    /** 该候选距下一次档位切换还有多久（毫秒）。 */
    readonly nextSwitchInMs: number;
}
/**
 * 候选模型所属通道的「省什么」（issue #143）。
 *
 * 三档而非两档，是因为插件**只能核实一部分**通道的计费性质：
 * - `cash`：官方按量通道 / 中转站——低谷时段**单价**更低，省的是现金；
 * - `quota`：订阅套餐通道——低谷消耗的**套餐额度**更少，省的是额度（不省钱）；
 * - `schedule`：其它来源——插件无从核实该通道的低谷到底省什么（既可能是
 *   单价、也可能是额度），只按用户配的时段排程，不作任何「省了什么」的声明。
 *
 * 宁可少说也不说错：猜错会让用户以为省了钱，实际没省。
 */
export type TaskQueueSaving = 'cash' | 'quota' | 'schedule';
export interface TaskQueueModelSelection {
    readonly provider: string;
    readonly model: string;
}
/**
 * 候选为空时的根因分层（issue #143）：只说「模型不支持」用户无从下手，必须
 * 分清「宿主没有官方通道」与「官方通道里没有可用模型」——两者的下一步动作
 * 完全不同（配 API Key 通道 vs 看模型清单）。
 */
export type TaskQueueBlockedReason = 
/** 宿主没有内置的 DeepSeek 官方按量通道（路由 id `deepseek-official`）。 */
'no-official-route'
/** 官方通道在，但其中没有任何带官方峰谷价的模型。 */
 | 'no-official-model'
/**
 * 有订阅通道，但其中的模型都没有目录峰谷价（订阅额度倍率需要目录里有
 * offPeak 价才能判档）——下一步是看该通道暴露了哪些模型，而不是配通道。
 */
 | 'no-scheduled-model';
export interface TaskQueueSnapshot {
    /** All required host Session-control methods are available. */
    readonly supported: boolean;
    /**
     * 档位语义（issue #143）：**按候选模型各自的来源判档**，不再是全局单一档位。
     * 取「默认候选模型」当前的档位（默认模型不可用时取第一个候选）；候选为空
     * 时取官方全局档位。同一时刻不同来源可能处于不同档位——这正是按来源判档
     * 的意义（订阅通道的倍率窗口与官方窗口可能不同）。
     */
    readonly tier: 'peak' | 'offPeak';
    readonly nextSwitchInMs: number;
    readonly tasks: readonly TaskQueueTask[];
    readonly workspaces: readonly TaskQueueWorkspace[];
    /**
     * 宿主登记了工作区、指向了默认环境、但插件解析不出目录的记录数（issue #170）。
     * **只在 `workspaces` 为空且存在这种记录时才有值。**它与「宿主没登记工作区」不是
     * 一回事：登记了却读不到目录，多半是宿主给目录的方式变了而插件尚未适配——下一步
     * 是更新插件 / 报告宿主版本，而不是「打开一个项目目录」。
     */
    readonly unresolvedWorkspaces?: number | undefined;
    readonly models: readonly TaskQueueModel[];
    /** Host default route for an unconfigured Session; eligibility is checked separately. */
    readonly defaultModel?: TaskQueueModelSelection | undefined;
    /** 候选为空的根因（models 为空时才有值）。 */
    readonly blockedReason?: TaskQueueBlockedReason | undefined;
    readonly optionsError?: string;
}
/** Lightweight alert polling shape: never transports Prompt or Session content. */
export interface TaskQueueSummary {
    readonly supported: boolean;
    /** 与 {@link TaskQueueSnapshot.tier} 同语义：默认候选模型当前的档位。 */
    readonly tier: 'peak' | 'offPeak';
    readonly nextSwitchInMs: number;
    readonly queuedCount: number;
}
export interface TaskQueueMutation {
    readonly ok: true;
    readonly snapshot: TaskQueueSnapshot;
}
//# sourceMappingURL=task-queue-shared.d.ts.map