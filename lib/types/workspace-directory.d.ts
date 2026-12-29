/**
 * 宿主工作区记录 → 插件需要的「工作区目录」视图（`{ id, path, title }`）。
 *
 * 宿主 `0.4.0` 起工作区记录**不再自带 `path`**（工作区可配多个本地目录，目录改由默认
 * 环境给：`registry.environments.mainDirectory(workspace.defaultEnvironmentId)`）；
 * `0.3.x` 及之前的记录直接带 `path`。两种形状在这里归一——**任何读宿主工作区的消费方
 * 都走这一个入口**：队列的工作区清单、按路径归组（issue #118）、账单的项目归属三处此前
 * 各读一遍 `record.path`，`0.4.0` 上一起读空：队列选不到目标工作区，已排任务启动即报
 * 「workspace is no longer available」（2026-12-27 真机 A/B：`task-queue` 的 `workspaces`
 * 在 rc.5 是 8 项、在 0.4.0 四个版本上都是空）。
 *
 * 与其它宿主能力一样只做结构探测：形状不认识、环境缺席、记录 malformed 一律跳过，
 * 绝不抛错（工作区是可选依赖，缺席只降级、不影响主流程）。
 */
/** 插件视角的一个工作区：新会话起始于 `path`，界面显示 `title`。 */
export interface WorkspaceDirectory {
    /** 宿主的工作区 id（带品牌的字符串）；记录没给或形状不全时为 undefined。 */
    readonly id: string | undefined;
    /** 新会话的起始目录（0.4.0 起是默认环境的主目录；之前是记录自带的 path）。 */
    readonly path: string;
    /** 显示标题；记录没给时回落为目录本身。 */
    readonly title: string;
}
/**
 * 一次扫描的结果（issue #170）。
 *
 * 「宿主登记了工作区，却一个目录都解析不出」与「宿主没登记工作区」必须分开：前者
 * 多半是宿主给目录的方式又变了而插件尚未适配——正式版 `1.8.17` 在宿主 `0.4.0-rc.1` 上
 * 把 22 个工作区全滤掉后，界面说的是「未发现宿主登记的工作区」，把报告者引去查登录
 * 与通道配置。两者的下一步不同（更新插件 / 报告宿主版本 vs 打开一个项目目录）。
 */
export interface WorkspaceDirectoryScan {
    /** 读得到目录的工作区（= {@link workspaceDirectoriesOf} 的返回）。 */
    readonly directories: readonly WorkspaceDirectory[];
    /**
     * 宿主登记了、指向了默认环境、但插件解析不出目录的记录数。记录本身没有目录信息
     * （两代形状的字段都没有）的不算——那是工作区没配目录，不是适配缺口。
     */
    readonly unresolved: number;
}
/**
 * 扫描宿主当前登记的全部工作区：读得到目录的按宿主登记顺序列出，读不到的计数。
 * @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空结果。
 * @returns 可用的工作区目录 + 解析不出目录的记录数。
 */
export declare function scanWorkspaceDirectories(registry: unknown): WorkspaceDirectoryScan;
/**
 * 列出宿主当前登记的全部工作区（按宿主的登记顺序）。
 * @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空数组。
 * @returns 可用的工作区目录；读不出目录的工作区不出现。
 */
export declare function workspaceDirectoriesOf(registry: unknown): readonly WorkspaceDirectory[];
//# sourceMappingURL=workspace-directory.d.ts.map