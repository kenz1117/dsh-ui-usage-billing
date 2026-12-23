# 低谷队列锁陈旧残留自愈 Implementation Plan（issue #163）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `TaskQueueEngine.update()` 在队列文件锁等待超时后，清理年龄超过 60 秒的崩溃残留锁并重试一次，消除 `pump` 持续 `FILE_LOCK_TIMEOUT`。

**Architecture:** 在 `src/task-queue.ts` 内新增 `STALE_QUEUE_LOCK_MS` 与 `reclaimStaleQueueLock()`，把 `update()` 中的 `withFileLock` 提交体提为 `commit`，超时分支清理陈旧锁后重试一次；结构与 `src/index.ts` 的 `reclaimStaleLedgerLock()`（issue #48）保持同构。

**Tech Stack:** TypeScript、Vitest、`@deepseek-ai/dsh-atomic-write`（`withFileLock` / `writeFileAtomic`）、tsdown。

**Spec:** `docs/superpowers/specs/2026-12-23-issue-163-queue-lock-reclaim.md`

## Global Constraints

- 只修改 `src/task-queue.ts` 与 `tests/task-queue.spec.ts`；不动 `src/index.ts`、`src/peak-schedule-store.ts`、版本号、`CHANGELOG.md`、`README*.md`。
- 阈值固定 `STALE_QUEUE_LOCK_MS = 60_000`，锁等待沿用 `LOCK_WAIT_MS = 5_000`。
- 只对错误消息包含 `timed out waiting for the writer lock` 的错误进入自愈；其余错误原样上抛。
- 锁文件年龄不足、读取失败或不存在时不清理，原样抛出原始错误。
- 不操作桌面 profile 的已安装副本。
- 提交信息用 Conventional Commits，关联 issue 写在正文：`fix(queue): 清理陈旧的队列文件锁并在超时后重试 (issue #163)`。
- 仓库通过 git 跟踪 `lib/` 构建产物；提交前必须跑 `pnpm run bundle` 并把产物变更纳入提交。

## Review Focus

- 0 字节空锁（issue #163 的真实现场）：库层 `holderExited()` 永不接管，年龄 ≥60s 时必须由本修复清理；Task 1 用例 1 覆盖。
- 新鲜锁属于活跃 writer（记录 `process.pid`）：不得误删，超时后原样报错；Task 1 用例 2 覆盖。
- 读取锁文件 `lstat` 失败（锁在超时后已被释放）：`reclaimStaleQueueLock` 返回 `false`，原始 `FileLockError` 必须上抛；由 Task 1 Step 3 实现约束，不做注入测试。
- 非锁超时错误（如队列文件不可读）：不得进入自愈；现有 `task queue persistence is unreadable` 用例保持通过，且超时分支有 `message.includes` 守卫。
- 清理后二次尝试仍超时：第二次错误原样抛出，不循环重试；由 Task 1 Step 3 的重试只发生一次保证。

---

### Task 1: 队列锁陈旧残留自愈（测试先行）

**Files:**
- Modify: `src/task-queue.ts`
- Test: `tests/task-queue.spec.ts`

**Interfaces:**
- Consumes: `withFileLock`、`writeFileAtomic`（`@deepseek-ai/dsh-atomic-write`）；`TaskQueueEngine.enqueue(input: TaskQueueInput): Promise<void>`；测试辅助 `makeEngine(controller, now, ownerId?, workspaceContext?, extra?)`、`fakeController()`、`enqueue(engine, prompt?, source?, target?)`、常量 `PEAK` / `OFF_PEAK`（均在 `tests/task-queue.spec.ts`）。
- Produces: `STALE_QUEUE_LOCK_MS: 60_000`、`reclaimStaleQueueLock(queuePath: string): Promise<boolean>`（模块私有）；`TaskQueueEngine.update()` 签名不变。

- [ ] **Step 0: 安装依赖**

Run（在 `D:\Atlas\Project\dsh-ui-usage-billing`）: `pnpm install`
Expected: 退出码 0，生成 `node_modules/`。若 registry 超时改用 `pnpm install --registry https://registry.npmmirror.com`。

- [ ] **Step 1: 写失败的测试**

在 `tests/task-queue.spec.ts` 顶部 `node:fs/promises` 导入加入 `utimes`：

```ts
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
```

在文件末尾新增 describe 块：

```ts
describe('TaskQueueEngine stale queue lock recovery (issue #163)', () => {
  it('reclaims a stale empty queue lock and enqueues the task', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    // 0 字节锁：库层 holderExited() 永不接管，只能靠年龄自愈。
    const lockPath = join(root, 'queue.json.lock')
    const stale = new Date(Date.now() - 120_000)
    await writeFile(lockPath, '')
    await utimes(lockPath, stale, stale)

    await enqueue(engine)

    expect((await engine.snapshot()).tasks[0]?.status).toBe('queued')
    await expect(stat(lockPath)).rejects.toThrow()
  }, 15_000)

  it('keeps failing while the contending queue lock is fresh', async () => {
    const { controller } = fakeController()
    const engine = makeEngine(controller, () => PEAK)
    // 新鲜锁：持有者 pid 为当前进程（恒存活），库层不会接管，也不得被自愈误删。
    const lockPath = join(root, 'queue.json.lock')
    await writeFile(lockPath, `${process.pid}\n`)

    await expect(enqueue(engine)).rejects.toThrow('timed out waiting for the writer lock')
    await expect(stat(lockPath)).resolves.toBeTruthy()
  }, 15_000)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run tests/task-queue.spec.ts -t "issue #163"`
Expected: 用例 1 FAIL（`FileLockError: atomic-write: timed out waiting for the writer lock`）；用例 2 PASS。

- [ ] **Step 3: 实现自愈**

在 `src/task-queue.ts` 中：

1. 导入改为：`import { lstat, mkdir, readFile, rm } from 'node:fs/promises'`。
2. 在 `const LOCK_WAIT_MS = 5_000` 后新增 `const STALE_QUEUE_LOCK_MS = 60_000` 与模块级 `async function reclaimStaleQueueLock(queuePath: string): Promise<boolean>`：用 `lstat(`${queuePath}.lock`)` 算 `ageMs = Date.now() - mtimeMs`；读取失败返回 `false`；`ageMs < STALE_QUEUE_LOCK_MS` 返回 `false`；否则 `console.warn(`[usage-billing] 队列锁已存在 ${Math.round(ageMs / 1000)}s（崩溃残留），清理后重试：${queuePath}.lock`)`、`await rm(`${queuePath}.lock`, { force: true })`、返回 `true`。
3. 把 `update()` 的锁内逻辑提为 `const commit = async (): Promise<void> => { ... }`（行为不变），外层改为：`try { await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS }) } catch (error) { if (!(error instanceof Error) || !error.message.includes('timed out waiting for the writer lock')) throw error; if (!(await reclaimStaleQueueLock(this.options.filePath))) throw error; await withFileLock(this.options.filePath, commit, { waitMs: LOCK_WAIT_MS }) }`。

- [ ] **Step 4: 运行目标测试确认通过**

Run: `pnpm vitest run tests/task-queue.spec.ts -t "issue #163"`
Expected: 2 passed。

- [ ] **Step 5: 运行队列与账本相关全量测试**

Run: `pnpm vitest run tests/task-queue.spec.ts tests/ledger.spec.ts`
Expected: 全部 passed（无失败）。

- [ ] **Step 6: 构建并跑全量测试**

Run: `pnpm run bundle && pnpm test`
Expected: bundle 退出码 0；全量用例 passed。

- [ ] **Step 7: 提交（含 lib 产物）**

```bash
git add src/task-queue.ts tests/task-queue.spec.ts lib/ docs/superpowers/specs/2026-12-23-issue-163-queue-lock-reclaim.md docs/superpowers/plans/2026-12-23-issue-163-queue-lock-reclaim.md
git commit -m "fix(queue): 清理陈旧的队列文件锁并在超时后重试 (issue #163)"
```

Expected: `git status` 干净；`git show --stat` 只包含计划列出的文件（以及 `pnpm run bundle` 重新生成的 `lib/` 文件）。

---

### Task 2: 推送分支并向上游开 PR

**Files:**
- 无源码改动；只操作 git 与 GitHub。

**Interfaces:**
- Consumes: Task 1 的提交；已登录的 `gh`（账号 `forthehorde2333`，具备 `repo` scope）。
- Produces: fork `forthehorde2333/dsh-ui-usage-billing` 上的分支 `fix/issue-163-queue-lock-reclaim` 与指向 `kenz1117/dsh-ui-usage-billing:main` 的 PR。

- [ ] **Step 1: 建分支并推送 fork**

```bash
git checkout -b fix/issue-163-queue-lock-reclaim
gh repo fork kenz1117/dsh-ui-usage-billing --remote=false --clone=false
git remote add fork https://github.com/forthehorde2333/dsh-ui-usage-billing.git 2>$null; git push -u fork fix/issue-163-queue-lock-reclaim
```

Expected: 推送成功，输出分支 URL。若 `fork` 远端已存在则跳过 `remote add`。

- [ ] **Step 2: 创建 PR**

```bash
gh pr create --repo kenz1117/dsh-ui-usage-billing --base main --head forthehorde2333:fix/issue-163-queue-lock-reclaim --title "fix(queue): 清理陈旧的队列文件锁并在超时后重试 (issue #163)" --body "Fixes #163. 与账本锁 issue #48 的自愈同构：队列锁等待超时且锁文件年龄 ≥ 60s 时删除陈旧锁并重试一次；锁新鲜或非超时错误保持原样抛出。新增 tests/task-queue.spec.ts 两条回归用例；pnpm test 与 pnpm run bundle 通过。"
```

Expected: 返回 PR URL。

---

## 自查记录（writing-plans Self-Review）

- Spec 覆盖：背景/目标/非目标 → Global Constraints 与 Task 1 Step 3；行为定义 → Task 1 Step 3 与 Review Focus；测试计划两条用例 → Task 1 Step 1；交付约束 → Task 1 Step 6-7 与 Task 2。
- 类型一致：`reclaimStaleQueueLock(queuePath: string): Promise<boolean>`、`STALE_QUEUE_LOCK_MS`、`update(): Promise<void>` 全篇一致。
- 比例：计划只钉签名、阈值、命令与测试断言，不重抄整个实现体。