# 低谷队列锁陈旧残留自愈 · Spec（issue #163）

> 日期：2026-12-23
> 仓库基线：`main` @ `45df49a`（v1.8.16）
> 关联 issue：<https://github.com/kenz1117/dsh-ui-usage-billing/issues/163>
> 范围：单一目的 —— 修复队列文件锁残留导致 `pump` 持续 `FILE_LOCK_TIMEOUT` 的问题。

## 一、背景

DSH 宿主的 `@deepseek-ai/dsh-atomic-write` 用 `<file>.lock` 兄弟文件做跨进程写锁（`withFileLock`）。锁文件内容为持有者 PID 加换行（`<pid>\n`）。当持锁进程崩溃、且留下一个**不完整/空内容的锁文件**时，`holderExited()` 对非 `/^\d+\n$/` 内容返回 `false`，`takeOverExitedLock()` 永不接管，其他竞争者会一直等到超时并抛 `FileLockError: atomic-write: timed out waiting for the writer lock at <path>`。

本机曾出现 `.dsh-usage-task-queue.json.lock` 为 0 字节且 mtime 停在 2026-12-08 的残留，之后 `TaskQueueEngine.pump()` 每 15 秒重试一次，每次都因锁超时报 `[usage-billing] task queue pump failed`（详见 issue #163）。

账本路径此前已解决同类问题（issue #48）：`src/index.ts` 的 `reclaimStaleLedgerLock()` 在 `withFileLock` 超时后检查锁文件年龄，超过 60 秒才删除并重试一次（`src/index.ts:206-234`、`:288-296`）。`TaskQueueEngine.update()` 没有对应的自愈逻辑（`src/task-queue.ts:787-807`）。

## 二、目标

- 队列锁超时且锁文件年龄超过阈值时，自动清理陈旧锁并重试一次队列写入。
- 不误删新鲜的活跃锁：锁文件年龄未达阈值时保持原行为（超时后原样抛错）。
- 与账本锁的既有做法保持同构，便于维护者理解和复用判据。

## 三、非目标

- 不改 `src/index.ts` 的账本锁逻辑，不抽公共 helper。
- 不改 `src/peak-schedule-store.ts` 的锁调用（不在本 issue 范围）。
- 不处理锁记录为有效 PID 但该进程已被无关进程复用的场景（库层明确要求由运维处理）。
- 不改版本号、`CHANGELOG.md`、`README.md`（维护者发版时处理）。

## 四、方案（已选定：A）

### 考虑过的方案

- **A. 队列内照搬账本模式（选定）**：在 `src/task-queue.ts` 内增加 `STALE_QUEUE_LOCK_MS` 阈值和 `reclaimStaleQueueLock()`，在 `update()` 的 `withFileLock` 超时分支中调用，成功清理后重试一次。改动最小、单一目的，与 issue #48 风格一致。
- B. 抽公共 helper 给账本和队列复用：少重复，但要改已稳定的 `src/index.ts`，diff 与回归面更大。
- C. 公共 helper 同时覆盖 `peak-schedule-store.ts`：超出 issue #163 范围，应另开 issue/PR。

### 具体改动

文件：`src/task-queue.ts`

1. 扩展导入：

```ts
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
```

2. 在 `LOCK_WAIT_MS = 5_000` 后新增：

```ts
/**
 * 锁年龄超过该值判为崩溃残留的孤儿锁。队列锁持锁期间只做本地
 * read-mutate-write，毫秒级；没有活跃 writer 会合法持有 60s。
 */
const STALE_QUEUE_LOCK_MS = 60_000

/**
 * 队列锁等待超时后的孤儿锁自愈（issue #163）：仅当锁文件年龄超过
 * STALE_QUEUE_LOCK_MS 才清理，避免误删慢 writer 的活跃锁。
 * @param queuePath - 队列文件路径（锁为其 `.lock` 兄弟文件）。
 * @returns 是否清理了孤儿锁；false = 锁已消失或太新鲜，调用方上抛原错误。
 */
async function reclaimStaleQueueLock(queuePath: string): Promise<boolean> {
  let ageMs: number
  try {
    ageMs = Date.now() - (await lstat(`${queuePath}.lock`)).mtimeMs
  } catch {
    return false
  }
  if (ageMs < STALE_QUEUE_LOCK_MS) return false
  console.warn(`[usage-billing] 队列锁已存在 ${Math.round(ageMs / 1000)}s（崩溃残留），清理后重试：${queuePath}.lock`)
  await rm(`${queuePath}.lock`, { force: true })
  return true
}
```

3. 将 `update()` 改为「commit 函数 + 超时自愈重试」：

```ts
  private async update(mutate: (tasks: StoredTask[]) => void): Promise<void> {
    await mkdir(dirname(this.options.filePath), { recursive: true, mode: 0o700 })
    const commit = async (): Promise<void> => {
      const { document, rawMain } = await this.readDocumentWithRaw()
      const tasks = [...document.tasks]
      mutate(tasks)
      while (tasks.length > MAX_TASKS) {
        const index = tasks.findIndex(task => isTerminal(task.status))
        if (index < 0) break
        tasks.splice(index, 1)
      }
      // Recovery/claim probes usually change nothing. Avoid an atomic write on
      // every idle scheduler tick (and on every late no-op owner patch).
      if (JSON.stringify(tasks) === JSON.stringify(document.tasks)) return
      if (rawMain !== undefined) {
        await writeFileAtomic(`${this.options.filePath}.bak`, rawMain, { mode: 0o600, dirMode: 0o700 })
      }
      const next: QueueDocument = { version: QUEUE_VERSION, tasks }
      await writeFileAtomic(this.options.filePath, JSON.stringify(next), { mode: 0o600, dirMode: 0o700 })
    }
    try {
      await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS })
    } catch (error) {
      // 仅锁等待超时进入孤儿锁自愈（issue #163）：锁持有者崩溃后残留的锁无人
      // 释放，库层竞争者永不删除存在的锁，队列写入会永久超时。其余错误原样上抛。
      if (!(error instanceof Error) || !error.message.includes('timed out waiting for the writer lock')) throw error
      if (!(await reclaimStaleQueueLock(this.options.filePath))) throw error
      await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS })
    }
  }
```

### 行为定义

- 锁等待超时（错误消息包含 `timed out waiting for the writer lock`）→ 读取 `<queuePath>.lock` 的 mtime：
  - 年龄 ≥ 60 秒 → `console.warn` 记录、删除锁文件、重新尝试一次 `withFileLock`（同样 `LOCK_WAIT_MS = 5_000`）。
  - 锁文件不存在、读取失败或年龄 < 60 秒 → 不清理，原样抛出原始 `FileLockError`。
- 非锁超时错误（如权限、磁盘错误）→ 不进入自愈，原样抛出。
- 清理后重试仍失败 → 第二次的错误原样抛出（与账本锁一致）。

## 五、测试计划

文件：`tests/task-queue.spec.ts`（新增 `describe('TaskQueueEngine stale lock recovery (issue #163)')` 或并入现有安全用例组）

1. **陈旧锁可自愈**：
   - 写入 `queue.json.lock` 内容 `'1\n'`（恒存活 pid，避免被库的 `takeOverExitedLock` 立即回收），`utimes` 把 mtime 拨到 120 秒前。
   - 调用 `engine.enqueue(...)`（或触发一次 `update` 路径）。
   - 断言：操作成功；队列文件内容包含任务；锁文件已被释放删除。
   - 用例超时 `15_000`（等待 5 秒 `LOCK_WAIT_MS` 后自愈）。
2. **新鲜锁不误删**：
   - 写入 `queue.json.lock` 内容 `'1\n'`，不改 mtime。
   - 断言：操作以 `timed out waiting for the writer lock` 失败；锁文件仍存在。
   - 用例超时 `15_000`。
3. 现有队列测试全部保持通过（双引擎共享同一队列文件只提交一次等）。

测试设计参照 `tests/ledger.spec.ts:46-77`（issue #48 的两个用例）。

## 六、约束与边界

- 跟随仓库现有风格：TypeScript 源码在 `src/`，测试在 `tests/`，提交信息用 Conventional Commits（如 `fix(queue): 清理陈旧队列锁并在超时后重试 (issue #163)`）。
- 不把 `lib/` 加入忽略列表；若提交 PR 时仓库要求同步 `lib/` 构建产物，再按 CONTRIBUTING 运行 `pnpm run bundle` 并提交变更（实现阶段按维护者既有提交惯例确认）。
- 仅修改 `src/task-queue.ts` 与 `tests/task-queue.spec.ts`；不动 `src/index.ts`、`src/peak-schedule-store.ts`、版本号与文档。
- 本机不操作桌面 profile 已安装副本。

## 七、待实现者决定

- 测试用例是并入现有 `describe` 还是新开 `describe` 块（按仓库现有组织方式选）。
- `console.warn` 文案与账本锁保持同一格式，已在上文给出。
- 提交 PR 时是否同步提交 `lib/index.js` 构建产物，按仓库 `CONTRIBUTING.md` 与维护者惯例在实现阶段确认。