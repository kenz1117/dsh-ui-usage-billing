/**
 * Durable off-peak FIFO task queue (issue #106, new-host capability preview).
 *
 * Safety contract: tasks START only in the DeepSeek off-peak window; an admitted
 * turn is never cancelled at the next peak. Failed/unknown outcomes never auto-
 * retry. A file lock + owner lease prevents two DSH instances sharing DSH_HOME
 * from submitting the same task. Prompts are persisted with mode 0600.
 */
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller';
import { type RouteChannel } from './task-queue-band.ts';
import { type PeakSchedule } from './peak-schedule.ts';
import type { TaskQueueInput, TaskQueueSnapshot, TaskQueueSummary, TaskQueueWorkspace } from './task-queue-shared.ts';
export type TaskQueueController = Pick<SessionController, 'create' | 'selectModel' | 'prompt' | 'follow'> & LegacyModelCatalogHost;
/**
 * 模型目录形状（引擎消费的最小面）：老宿主的 `controller.modelCatalog()` 与
 * alpha.4+ 的 llm registry 枚举（`resolveModelCatalog`）都收敛到这个形状。
 */
export interface TaskQueueModelCatalog {
    readonly default?: {
        readonly provider: string;
        readonly model: string;
    } | undefined;
    readonly groups: readonly {
        readonly id: string;
        readonly name: string;
        readonly models: readonly {
            readonly id: string;
            readonly name: string;
        }[];
    }[];
}
/**
 * 宿主 0.2.3-alpha.4 起 SessionController 不再携带 `modelCatalog()`（模型枚举
 * 挪去 llm registry，`agentDefaultModel.currentSelection()` 提供默认选择）；
 * 老宿主的 controller 自带。结构探测：有就用，没有走注入的后备枚举。
 */
interface LegacyModelCatalogHost {
    modelCatalog?: () => Promise<TaskQueueModelCatalog>;
}
/**
 * 会话列表读面（可选能力，issue #118）：复用来源会话前用它校验该会话是否仍可用
 * （存在 / 非子智能体 / 空闲 / 项目未变）。**缺席不降级整个队列**——只是复用
 * 路径不可用，任务一律走新建会话。
 */
export type TaskQueueSessionLister = Pick<SessionController, 'list'>;
/** 引擎看到的宿主会话控制面：基本 5 方法必备，list 可选。 */
export type TaskQueueControllerFace = TaskQueueController & Partial<TaskQueueSessionLister>;
/**
 * 工作区上下文（可选能力）：新建会话归组 + 来源会话归档判定。宿主没有这个服务
 * 时一律降级（不归组、归档不可判），队列其余行为不变。
 */
export interface TaskQueueWorkspaceContext {
    /** 已归档的会话 id：归档会话的轮次会以 blocked 结束，不会真的跑。 */
    readonly archivedSessionIds: readonly string[];
    /**
     * 路径 → 工作区 id。**必须严格相等**：宿主的成员资格规则是「account slot +
     * canonical cwd 严格等于工作区 path」，前缀匹配不算数——本仓计费口径里的子目录
     * 前缀匹配只用于账单归组，不能拿来给会话归组。
     */
    readonly workspaceIdOfPath: (path: string) => string | undefined;
}
export interface TaskQueueEngineOptions {
    readonly filePath: string;
    readonly getController: () => TaskQueueControllerFace | undefined;
    readonly getWorkspaces: () => readonly TaskQueueWorkspace[];
    /**
     * 宿主登记了、却解析不出目录的工作区数（可选，issue #170）。**只在 `getWorkspaces()`
     * 返回空时才被调用**——正常路径零额外读取；缺席 → 按 0 处理（旧接线行为不变）。
     */
    readonly getUnresolvedWorkspaces?: () => number;
    /** 工作区上下文（可选）：缺席 → 不归组、复用路径不可用。 */
    readonly getWorkspaceContext?: () => TaskQueueWorkspaceContext | undefined;
    /**
     * 路由 → 通道属性（可选能力，issue #143）：来源桶与「省现金还是省额度」。
     *
     * 缺席 → 只认官方按量通道（旧的单档口径），订阅通道不进候选。
     * 存在时按它给出的来源桶查用户配置的模型级峰谷规则，逐任务判档。
     */
    readonly resolveRouteChannel?: (route: string) => RouteChannel | undefined;
    /**
     * 用户配置的模型级峰谷规则（可选能力，issue #143）：按 `scheduleKey(source, model)`
     * 查。缺席 → 只用各来源的默认窗口。
     */
    readonly resolvePeakSchedule?: () => PeakSchedule;
    /**
     * 模型目录的后备枚举（可选能力，宿主 0.2.3-alpha.4 起）：宿主把模型枚举从
     * sessionController 挪到 llm registry。controller 自带 `modelCatalog()`（老
     * 宿主）时优先用它；缺席（alpha.4+）才走这里。
     */
    readonly resolveModelCatalog?: () => Promise<TaskQueueModelCatalog>;
    readonly now?: () => number;
    readonly createId?: () => string;
    readonly ownerId?: string;
    readonly pollMs?: number;
}
export declare class TaskQueueError extends Error {
    readonly status: number;
    constructor(message: string, status?: number);
}
export declare class TaskQueueEngine {
    private readonly options;
    private readonly now;
    private readonly createId;
    private readonly ownerId;
    private readonly pollMs;
    private timer;
    private heartbeat;
    private taskAbort;
    private stopped;
    private pumping;
    /**
     * 模型目录缓存（issue #143）。
     *
     * 只缓存**目录事实**（候选清单与根因），**不缓存档位**——档位随时间变化，
     * 缓存 60 秒会让面板显示过期的「距高峰还有 N 分钟」。每次快照现算档位。
     */
    private modelCache;
    constructor(options: TaskQueueEngineOptions);
    start(): void;
    stop(): void;
    snapshot(refreshModels?: boolean): Promise<TaskQueueSnapshot>;
    summary(): Promise<TaskQueueSummary>;
    /** 官方全局档位（无候选时的兜底口径，与旧行为逐字一致）。 */
    private officialBand;
    /**
     * 档位按**默认候选模型**判定（issue #143）。
     *
     * 候选为空 → 回落到官方全局档位（没有可判的来源）；默认模型不在候选内
     * （宿主默认路由未配峰谷价）→ 用第一个候选。摘要接口不探测模型目录，
     * 因此复用已缓存的候选；缓存为空时同样回落到官方全局档位。
     */
    private bandOf;
    enqueue(input: TaskQueueInput): Promise<void>;
    /** Validate the whole batch before one locked append: no partially admitted import. */
    enqueueMany(inputs: readonly TaskQueueInput[]): Promise<void>;
    remove(id: string): Promise<void>;
    clearFinished(): Promise<void>;
    private modelOptions;
    /** 缓存的目录事实 + 现算的档位 → 快照用的候选清单。 */
    private modelOptionsOf;
    /**
     * 候选模型 + 它当前所处的档位（issue #143）。
     *
     * 档位按**该候选自己的来源**判定——不同来源可能同一时刻处于不同档位，
     * 逐候选给出，界面才能对所选模型说准话。
     */
    private decorateModel;
    /**
     * 用户是否为该来源 × 模型配了峰谷时段（issue #143）。
     *
     * 这是**用户显式声明「这个来源有峰谷分时」**的信号——与峰谷设置页同一份
     * 数据。订阅通道（如 `dsh-opencode-go`）的倍率表在厂商侧，插件无从探测；
     * 用户配了时段就说明他知道这个通道的分时规则，队列据此放行并按它排程。
     *
     * 注意判定键与峰谷设置页一致：`scheduleKey(source, 目录键)`——用**目录键**
     * （`resolveCatalogKey` 归一后）而非宿主原始模型 id，否则同一个模型在两处
     * 会对不上（#125 的同类坑）。
     */
    private hasPeakRule;
    /**
     * 某条路由 × 某个模型此刻处于哪一档（issue #143：按来源判档）。
     *
     * 用户为该来源 × 模型配了时段就用它；没配时官方来源走全局窗口（含中国
     * 节假日），订阅来源走厂商倍率窗口（不含中国节假日——订阅厂商的倍率表里
     * 没有这一项）。
     */
    private tierOfTask;
    /** 某条路由 × 某个模型距下一次档位切换还有多久。 */
    private nextSwitchMsOfTask;
    private pump;
    /**
     * 领取下一个可执行的任务（issue #143：按来源判档）。
     *
     * 档位闸门落在**任务自己**的来源 × 模型上，而不是全局单一窗口——不同来源
     * 可能同一时刻处于不同档位（订阅通道的倍率窗口与官方窗口不一定重合），
     * 逐任务判定才能让「现在能跑的那一路」先跑。全局闸门会让所有任务一起等。
     *
     * FIFO 语义保持不变：按入队顺序找**第一个**当前处于低谷的任务。
     */
    private claimNext;
    private recoverExpired;
    private execute;
    /**
     * issue #118：判断来源会话能否续跑。不能就给出降级原因（写进卡片）。
     *
     * 判据来自 issue 的安全边界：来源会话已删除 / 正在跑别的轮次 / 工作区变了时，
     * 回退为新建会话，不要往用户正在使用的会话里硬塞一轮。另外子智能体会话与
     * 归档会话也不能复用——前者归属子智能体路由，后者轮次会以 blocked 结束、
     * 看起来跑了其实没跑。
     */
    private resolveSourceSession;
    /**
     * 新建会话：cwd 恰好等于某个工作区时用 create({ workspaceId })，让宿主把会话挂进
     * 该工作区——create({ cwd }) 从不归组，这正是队列会话在侧栏里没有分组的原因。
     * 两者互斥：带 workspaceId 时不能再带 cwd。
     */
    private createGroupedSession;
    private watch;
    private renewLease;
    private requeue;
    private finish;
    private patch;
    private update;
    private readDocument;
    private readDocumentWithRaw;
}
export {};
//# sourceMappingURL=task-queue.d.ts.map