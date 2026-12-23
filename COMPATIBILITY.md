# 兼容性管理（单一事实源）

本页是「插件 ↔ 宿主」兼容关系的唯一权威文档。AGENTS.md 管流程，本页管当前状态：维护哪份代码、支持哪些宿主、正式版与预览版如何使用 npm 标签。修改 `package.json` 矩阵、npm dist-tag 或 README 兼容段前后，都必须对照并同步本页。

## 当前维护模型

只维护当前宿主代际的一份 `main` 代码与一套兼容矩阵。正式版和预览版是两个发行通道，不是两套源码或两个长期开发分支。

| 通道 | 版本号 | npm 标签 | GitHub Release | 用途 |
|---|---|---|---|---|
| 正式版 | 非预发布 SemVer，如 `1.8.0` | `latest` | 正式 Release | 已完成验收的默认安装版本 |
| 预览版 | 带预发布后缀，如 `1.8.1-alpha.2` | `alpha` | Pre-release | 新功能与宿主适配的先行验证 |

当前 npm `latest` 指向 `1.8.16` 正式版——内容 = `1.8.15` + 已验收的 `1.8.3-alpha.23` ~ `1.8.3-alpha.31`（issue #143 第二轮 / #154 / #155 / #157 / #161 / #152 追问，以及宿主 `0.2.3-alpha.4` ~ `0.3.0-rc.4` 的兼容声明）+ 仪表盘改版，矩阵 47 项。`alpha` 指向 `1.8.3-alpha.32` 预览版（issue #163 低谷队列锁陈旧锁自愈）。历史发行脉络：`1.8.3-alpha.32`（issue #163：低谷队列文件锁超时后清理崩溃残留的陈旧锁并重试一次）；`1.8.3-alpha.31`（issue #161 更新插件后仪表盘变形的修复）；`1.8.3-alpha.30`（宿主 `0.3.0-rc.3` / `0.3.0-rc.4` 兼容声明——零代码适配，矩阵 45 → 47 项）；`1.8.3-alpha.29`（issue #157 即时代费条按自定义单价重估）；`1.8.3-alpha.28`（宿主 `0.3.0-rc.2` 兼容声明——零代码适配，矩阵 44 → 45 项）；`1.8.3-alpha.27`（issue #155 余额不足系统通知开关）；`1.8.3-alpha.26`（issue #152 追问：排除项地址与 baseURL 同一种归一 + README 配置补缺）；`1.8.3-alpha.25`（issue #154 快捷入队文案）；`1.8.3-alpha.24`（宿主 `0.3.0-alpha.1` / `0.3.0-rc.1` 兼容声明——零代码适配，矩阵 42 → 44 项）；`1.8.3-alpha.23`（issue #143 第二轮修复：队列来源解析补宿主 llm registry 直连回退；宿主 `0.2.3-alpha.4` 漂移适配——模型枚举挪去 llm registry，矩阵 41 → 42 项）；`1.8.3-alpha.18`（issue #143：低谷队列候选为空时按根因分层提示——服务端下发根因，仪表盘队列 Tab 与会话入队入口共用同一份判定与文案）；`1.8.12`（五个外部 PR 整合，矩阵 41 项）；`1.8.3-alpha.17`（issue #141 宿主内置 DeepSeek 通道的钱包归属）；`1.8.11`（预览版 `1.8.3-alpha.16` 的晋升：issue #140 形态 A 两处失效的修复 + 宿主 `0.2.3-alpha.3` 兼容声明，矩阵 41 项）；`1.8.3-alpha.16`（issue #140 + 宿主漂移：形态 A 邻居计数的剪枝顺序与纵向宽座豁免；声明宿主 `0.2.3-alpha.3` 兼容，矩阵 40 → 41 项——宿主把客户端包拆成 host/client 两半，`ui-primitives`/`ui-slots` 的根导出换成 host 半边，插件运行时 specifier 不变、只有测试环境加 alias）；`1.8.9`（issue #128：声明宿主 `0.2.2-rc.4` / `0.2.2-rc.5` 兼容，兼容矩阵 36 → 38 项）；`1.8.3-alpha.14`（issue #129 宿主漂移：声明宿主 `0.2.3-alpha.1` / `0.2.3-alpha.2` 兼容，矩阵 38 → 40 项，并修两处宿主代际 breaking——①宿主 Web 路由默认改为 `auth: 'required'`，10 条 `/api/billing/*` 端点须显式声明 `auth: 'anonymous'`（否则进 handler 前即被 401/503 拒，面板静默变成一片 0）；②宿主新增「会话已读/未读」默认占用 `primary+shift+KeyU`，快捷键注册表遇默认绑定重叠直接抛错且不写入目录，故仪表盘快捷键由 `⌘⇧U` 改为 `⌘⇧D`）。后续正式版只切 `latest`，预览版只切 `alpha`，不再同时切 `latest`。历史 npm 标签与分支保持原状，但不属于现行产品线、发布指引或 CI 校验范围。

## 当前宿主兼容范围

- 插件声明范围：DSH `0.1.2-alpha.1` ~ `0.3.0-rc.4`，即 `dsh: >=0.1.2-alpha.1`。
- `package.json` 的 `dsh.compatibility.dshReleases` 逐版本声明，当前共 47 项。
- 已核对的宿主 npm 标签：`alpha = 0.3.0-alpha.1`、`latest = 0.3.0-rc.3`、`next = 0.3.0-rc.4`。
- Node.js：`^22.19.0 || >=24.0.0`（本插件自身的 `engines.node`；宿主自 `0.2.3-alpha.1` 起另要求 Node ≥ 24.22.3 / 26.13.1，那是宿主的 `engines`，随宿主安装一并满足）。

兼容以实际依赖与验证结果为准，不因版本号相邻就自动宣称兼容。宿主能力通过特性探测接入，缺席时按功能降级，不因此收窄整个插件的兼容矩阵。

## 用户安装指引

当前正式版建议钉精确版本：

```sh
dsh plugin --profile web add npm:@kenz1117/dsh-ui-usage-billing@1.8.16
```

默认安装也可使用：

```sh
dsh plugin --profile web add npm:@kenz1117/dsh-ui-usage-billing@latest
```

可用 `dsh --version` 或 `npm ls -g @deepseek-ai/dsh` 确认宿主版本。

## 监控与校验机制

- **校验脚本**：[scripts/check-compat.mjs](scripts/check-compat.mjs) 对照 npm registry 校验当前 `package.json` 的区间、逐版本声明与宿主 dist-tag 覆盖关系。本地运行：`node scripts/check-compat.mjs`。
- **每日监控**：[watch-dsh-releases.yml](.github/workflows/watch-dsh-releases.yml) 每天 09:17（Asia/Shanghai）运行同一脚本，发现漂移后自动创建或更新带 `compat-drift` 标签的 issue。
- **适配顺序**：查证宿主变更 → 甄别插件依赖面 → 隔离环境验收 → 扩展兼容声明并重锁依赖 → 选择预览版或正式版发布。详见 AGENTS.md。

## English summary

This repository maintains one current `main` codebase and one host compatibility matrix. Stable releases use non-prerelease SemVer, npm `latest`, and regular GitHub Releases; previews use prerelease SemVer, npm `alpha`, and GitHub Pre-releases. npm `latest` currently points to stable `1.8.16`: content = `1.8.15`, the verified `1.8.3-alpha.23` through `1.8.3-alpha.31` previews (issue #143 round two, #154, #155, #157, #161 and the #152 follow-up, plus the host `0.2.3-alpha.4` through `0.3.0-rc.4` compatibility declarations), and the dashboard redesign, with 47 per-version declarations. `alpha` points at `1.8.3-alpha.32` (issue #163: the task queue reclaims a stale file lock left by a crashed writer and retries once). Release history: `1.8.3-alpha.32` (issue #163: stale task queue lock self-heal); `1.8.3-alpha.31` (issue #161: stylesheets refresh in place when the host hot-replaces the plugin after an in-app update); `1.8.3-alpha.30` (host `0.3.0-rc.3` / `0.3.0-rc.4` compatibility declarations — zero code adaptation, the matrix grew from 45 to 47 per-version declarations); `1.8.3-alpha.29` (issue #157 live cost bar repriced with custom unit prices); `1.8.3-alpha.28` (host `0.3.0-rc.2` compatibility declaration — zero code adaptation, the matrix grew from 44 to 45 per-version declarations); `1.8.3-alpha.27` (issue #155 low-balance notification switch); `1.8.3-alpha.26` (issue #152 follow-up: exclusion addresses normalized like baseURL, plus the missing README config row); `1.8.3-alpha.25` (issue #154 quick-queue copy); `1.8.3-alpha.24` (host `0.3.0-alpha.1` / `0.3.0-rc.1` compatibility declarations — zero code adaptation, the matrix grew from 42 to 44 per-version declarations); `1.8.3-alpha.23` (issue #143 round two — the queue's route-source resolution now falls back to the host llm registry so plugin-registered routes honor their configured peak schedules; plus host `0.2.3-alpha.4` drift adaptation — model enumeration moved out of SessionController, the matrix grew from 41 to 42 per-version declarations); `1.8.3-alpha.18` (issue #143 — an empty off-peak candidate list is explained by cause: the server ships the cause, and the dashboard queue tab plus the composer entry share one verdict and one copy); `1.8.12` (five integrated external PRs, 41 per-version declarations); `1.8.3-alpha.17` (issue #141 — the host built-in DeepSeek channels are attributed by their own route ids); `1.8.11` (promotion of preview `1.8.3-alpha.16`: the issue #140 form-A fixes and the host `0.2.3-alpha.3` compatibility declaration, 41 per-version declarations); `1.8.3-alpha.16` (issue #140 plus host drift: the form-A neighbour-count pruning order and the vertical wide-seat exemption; host `0.2.3-alpha.3` compatibility, the matrix grew from 40 to 41 per-version declarations — the host split its client packages into host/client halves, so the root export of `ui-primitives`/`ui-slots` is now the host half; the plugin's runtime specifier is unchanged and only the test environment gains an alias); `1.8.9` (issue #128: host `0.2.2-rc.4` / `0.2.2-rc.5` compatibility — verified version by version in isolated environments, with byte-identical aggregation across host versions; the matrix grew from 36 to 38 per-version declarations); `1.8.3-alpha.14` (issue #129, host drift): host `0.2.3-alpha.1` / `0.2.3-alpha.2` compatibility — the matrix grew from 38 to 40 per-version declarations — plus two host-generation fixes: the host now defaults web routes to `auth: 'required'`, so all ten `/api/billing/*` endpoints declare `auth: 'anonymous'` (otherwise they are rejected with 401/503 before the handler runs and the dashboard silently reads as all zeros); and the host's new read/unread session command claims `primary+shift+KeyU`, so the dashboard shortcut moved from `⌘⇧U` to `⌘⇧D` (the host's shortcut registry throws on overlapping defaults and drops the command entirely). Verified on isolated hosts `0.2.3-alpha.4` (port 3094) and `0.2.3-alpha.3` (port 3093): usage-stats payloads are field-identical across both host versions (no billing drift); on alpha.4 the dashboard renders all eight tabs, `⌘⇧D` opens it, the queue reports `supported: true` with the default model read from the `agentDefaultModel` service, and the four sessions the stricter alpha.4 v0→v1 migration refuses (very old v0 logs) are surfaced by the plugin's visible-failure notice with identical totals (they carry no usage). For `1.8.3-alpha.24` the same build (byte-identical to `1.8.3-alpha.23`) was verified on isolated hosts `0.2.2-rc.5` (port 3097, npm `latest`), `0.2.3-alpha.4` (3094), `0.3.0-alpha.1` (3096) and `0.3.0-rc.1` (3095): usage-stats payloads are field-identical across all four, the twelve endpoints answer with the same status codes, and the dashboard (eight tabs, `⌘⇧D`, `/usage`, the four sidebar forms with same-slot neighbours, the left main panel, session navigation) behaves identically in a headless browser. For `1.8.3-alpha.28` the same build (byte-identical to `1.8.3-alpha.27`) was verified on isolated hosts `0.3.0-rc.1` (port 3095) and `0.3.0-rc.2` (3098) at the same time: usage-stats payloads are field-identical, sixteen endpoint requests answer with the same status codes, and the dashboard (eight tabs, `⌘⇧D`, `/usage`, the left main panel, settings rows) behaves identically in both display placements. For `1.8.3-alpha.30` the same build (byte-identical to `1.8.3-alpha.29`) was verified on isolated hosts `0.3.0-rc.2` (port 3098), `0.3.0-rc.3` (3101) and `0.3.0-rc.4` (3102) at the same time: thirteen endpoint requests answer with the same status codes, the usage-stats and pricing payloads are field-identical apart from boot timestamps and queue countdowns, and the dashboard (eight tabs with identical geometry, text volume and element counts; `⌘⇧D`; the left main panel with its paired navigation entry; the `usage_stats` tool toggle) behaves identically on all three. The declared host range is DSH `0.1.2-alpha.1` through `0.3.0-rc.4`, with 47 per-version declarations. Run `node scripts/check-compat.mjs` before and after compatibility or release changes.
