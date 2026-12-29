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
  readonly id: string | undefined
  /** 新会话的起始目录（0.4.0 起是默认环境的主目录；之前是记录自带的 path）。 */
  readonly path: string
  /** 显示标题；记录没给时回落为目录本身。 */
  readonly title: string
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
  readonly directories: readonly WorkspaceDirectory[]
  /**
   * 宿主登记了、指向了默认环境、但插件解析不出目录的记录数。记录本身没有目录信息
   * （两代形状的字段都没有）的不算——那是工作区没配目录，不是适配缺口。
   */
  readonly unresolved: number
}

/** 宿主 `workspaceRegistry` 在本插件眼里的最小形状（两代形状的并集，成员全可选）。 */
interface WorkspaceRegistryFace {
  list?: unknown
  environments?: unknown
}

/** 单条记录的扫描分类（内部用）。 */
type WorkspaceRecordScan =
  | { readonly kind: 'readable'; readonly directory: WorkspaceDirectory }
  /** 记录指向了默认环境，但插件解析不出目录（环境缺席 / mainDirectory 抛错或返回非字符串）。 */
  | { readonly kind: 'unresolved' }
  /** 记录没有目录信息，或本身 malformed。 */
  | { readonly kind: 'no-directory' }

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** 单条记录归一；读不出目录的按原因分类。 */
function scanRecord(record: unknown, environments: unknown): WorkspaceRecordScan {
  if (record === null || typeof record !== 'object') return { kind: 'no-directory' }
  const workspace = record as { id?: unknown; path?: unknown; title?: unknown; defaultEnvironmentId?: unknown }
  const directoryOf = (path: string): WorkspaceDirectory =>
    ({ id: nonEmptyString(workspace.id), path, title: nonEmptyString(workspace.title) ?? path })
  const legacyPath = nonEmptyString(workspace.path)
  if (legacyPath !== undefined) return { kind: 'readable', directory: directoryOf(legacyPath) }

  // 既没有 path 也没有 defaultEnvironmentId：这条工作区本来就没配目录，不是宿主结构的问题。
  const environmentId = nonEmptyString(workspace.defaultEnvironmentId)
  if (environmentId === undefined) return { kind: 'no-directory' }

  // 0.4.0 形状：目录由默认环境给。环境缺席 / 解析不出就跳过这个工作区——猜一个目录
  // 会让队列把任务排进别的工程；同时计入 unresolved，让界面能说出「登记了却读不到」。
  if (environments === null || typeof environments !== 'object') return { kind: 'unresolved' }
  const mainDirectory = (environments as { mainDirectory?: unknown }).mainDirectory
  if (typeof mainDirectory !== 'function') return { kind: 'unresolved' }
  let path: string | undefined
  try {
    path = nonEmptyString(mainDirectory.call(environments, environmentId))
  } catch {
    // 环境记录缺失：该工作区此刻没有可用目录。
    return { kind: 'unresolved' }
  }
  if (path === undefined) return { kind: 'unresolved' }
  return { kind: 'readable', directory: directoryOf(path) }
}

const EMPTY_SCAN: WorkspaceDirectoryScan = { directories: [], unresolved: 0 }

/**
 * 扫描宿主当前登记的全部工作区：读得到目录的按宿主登记顺序列出，读不到的计数。
 * @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空结果。
 * @returns 可用的工作区目录 + 解析不出目录的记录数。
 */
export function scanWorkspaceDirectories(registry: unknown): WorkspaceDirectoryScan {
  if (registry === null || typeof registry !== 'object') return EMPTY_SCAN
  const reg = registry as WorkspaceRegistryFace
  if (typeof reg.list !== 'function') return EMPTY_SCAN
  let records: unknown
  try {
    records = reg.list()
  } catch {
    // 读失败按「一个都读不到」处理：可选依赖的失败不能外溢。
    return EMPTY_SCAN
  }
  if (!Array.isArray(records)) return EMPTY_SCAN
  const directories: WorkspaceDirectory[] = []
  let unresolved = 0
  for (const record of records) {
    const scanned = scanRecord(record, reg.environments)
    if (scanned.kind === 'readable') directories.push(scanned.directory)
    else if (scanned.kind === 'unresolved') unresolved += 1
  }
  return { directories, unresolved }
}

/**
 * 列出宿主当前登记的全部工作区（按宿主的登记顺序）。
 * @param registry - `ctx.get('workspaceRegistry')` 的返回值；缺席 / 形状不认识 → 空数组。
 * @returns 可用的工作区目录；读不出目录的工作区不出现。
 */
export function workspaceDirectoriesOf(registry: unknown): readonly WorkspaceDirectory[] {
  return scanWorkspaceDirectories(registry).directories
}
