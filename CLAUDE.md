# AGENTS.md

本仓库是 DSH 插件 `@kenz1117/dsh-ui-usage-billing`（用量/费用仪表盘）。改代码前先读这一页——尤其是**双线发布策略**，它决定版本号、npm tag、兼容矩阵的写法。

## 正式版 / 预览版双线策略（最重要）

只维护**当前宿主代际的一份 `main` 代码**，正式版与预览版是两个发行通道，不是两套源码、两套兼容矩阵或两个长期开发分支：

| 通道 | 版本号 | npm tag | GitHub Release | 用途 |
|---|---|---|---|---|
| **正式版** | 非预发布 SemVer（如 `1.8.0`） | `latest` | 正式 Release | 已完成验收、面向默认安装 |
| **预览版** | 当前正式版号 + `-alpha.N`（如 `1.8.17-alpha.1`） | `alpha` | Pre-release | 新功能与宿主适配的先行验证 |

当前发行状态：npm `latest` 指向 `1.8.17` 正式版（= `1.8.16` + 已验收的 `1.8.3-alpha.32` / `1.8.3-alpha.33`：issue #163 低谷队列锁陈旧锁自愈 + 宿主 `0.3.0-rc.5` 兼容声明；矩阵 48 项）；`alpha` 仍指向 `1.8.3-alpha.33`（内容已由 `1.8.17` 覆盖）。后续正式版只切 `latest`，预览版只切 `alpha`，不再同时切 `latest`。兼容状态以 [COMPATIBILITY.md](COMPATIBILITY.md) 为准（当前 main 矩阵 49 项，至宿主 `0.4.0-alpha.1`，新增声明尚未发布）。

原则：

- **宿主兼容以实测为准**；宿主 API 随预览版迭代漂移，适配跟随但不假作稳定承诺。
- 正式版从已验收的预览版晋升；两条发行通道共享同一代码与兼容声明，不做跨代际 cherry-pick。
- **不假声明兼容**：兼容矩阵必须与代码实际依赖一致，验证过哪个宿主版本才能声明哪个版本。
- **预览版版本号 = 当前正式版号 + `-alpha.N`（2026-12-26 定）**：发预览版前先看 npm `latest` 指向的正式版号，以它为基准、序号从 1 起逐版递增——正式版 `1.8.17` 之后是 `1.8.17-alpha.1`、`1.8.17-alpha.2`……；每发一个正式版，基准换成新的正式版号、序号从 1 重新开始（`1.8.18` 之后是 `1.8.18-alpha.1`）。晋升时正式版号往上走一位补丁号（`1.8.17-alpha.N` → `1.8.18`；`1.8.17` 已发布，同一号不能再发；要进 minor 时另定）。旧的 `1.8.3-alpha.N` 线到 `.33` 为止（基准长期没跟正式版走），不再延续。按 SemVer，`X.Y.Z-alpha.N` 排在 `X.Y.Z` 之前——预览版内容比正式版新、号却更小，这是预发布版的既定语义，属预期，不要为此改号；安装预览版用 `@alpha` 或写全版本号，别用区间去够。

## 宿主版本升级适配流程（SOP）

官方宿主出新版时按此顺序走，全程**先验证后声明**：

1. **查证**：`npm view @deepseek-ai/dsh dist-tags` + `gh release view dsh-v<版本> -R deepseek-ai/deepseek-harness`，逐条过 release notes 圈影响面：模块表、Session API、UI 结构、插件加载机制。
2. **甄别代码依赖面**：搜索 `src/` / `tests/` 的 `@deepseek-ai` 引用，对比变更清单，判断零适配 / 需要改代码 / breaking。
3. **升级本机宿主并验收**：安装目标版本后起隔离服务，检查侧边栏胶囊、仪表盘、余额行、账单数字与 Console。
4. **通过后才扩兼容声明**：更新 `package.json` 的 `dshReleases` 与 devDependencies pin，`pnpm install` 重锁。
5. **选择发行通道**：先行验证发预览版（版本号 = 当前正式版号 + `-alpha.N`，见上方原则）；验收成熟后晋升正式版。两者都使用同一份当前宿主兼容矩阵。
6. **发版即切对应 dist-tag**：正式版切 `latest`，预览版切 `alpha`；发完跑 `node scripts/check-compat.mjs` 复核。

## 宿主版本监控

- [watch-dsh-releases.yml](.github/workflows/watch-dsh-releases.yml) 每日 09:17（Asia/Shanghai）跑 [scripts/check-compat.mjs](scripts/check-compat.mjs)，对照 npm registry 校验当前矩阵，漂移自动开/更新 `compat-drift` issue。
- 本地发布前后各跑一次同一脚本；不再联查旧代码分支。

## 发布纪律

- 一个发布节点 = 一个明确通道的版本 + 对应 dist-tag + Git tag / GitHub Release，不碎片化。
- **小步快跑**：变更合并到 `main` 后尽快发预览版；崩溃、账单错误、安全修复随时加急。正式版必须来自已经验收的预览候选，不直接把未验证改动塞进 `latest`。
- **攒批边界**：只攒同一主题、互相依赖的改动；不同主题分开发。
- 预览版打 **Pre-release**；正式版不打。
- 发版前跑 `pnpm i && pnpm test`、lint、构建、目录与兼容校验，并在对应宿主做真机验收。
- 发布顺序：先提交并 `npm publish` 精确版本，确认 registry 可见后切 dist-tag，再推送 main / tag 触发目录 Pages，最后建 GitHub Release 与回复 issue。

## 分支与构建

- `main`：唯一活跃开发分支，服务正式版与预览版。
- 构建：`./sync.sh`（本仓自设体积防线：>256 KiB 提示、>500 KiB 强警告，**非上游硬约束**）。
- 不为旧宿主保留第二套构建或测试基线。

## 本机测试环境（端口 / 家目录隔离）

| 环境 | 宿主 | 端口 | 启动 |
|---|---|---|---|
| 日常（Electron / DMG） | 当前宿主 | 桌面客户端 | 用户手动操作；不要误动 `desktop` profile |
| Web 开发 / API 验收 | 当前宿主 | 3080 | `dsh --profile web --port 3080 --no-open` |
| 能力降级验收 | 隔离宿主 | 3091 | 使用独立 `DSH_HOME` 启动 |

发版前在对应环境安装目标版本做真机验收（curl `/api/billing/usage-stats` 看 `pluginVersion`）。不要共用家目录，不要用 web 验收替代桌面 profile 变更。

## 本地开发模式（3080）

3080 使用 **pnpm link** 指向本仓。开发工作流：改代码 → `./sync.sh` 构建 lib → 重启 3080；npm 发布只用于对外发布节点。

- **pnpm store 版本坑**：主仓与 profile 的 pnpm store 版本不同；profile 出现 `ERR_PNPM_UNEXPECTED_STORE` 时，用其原定 pnpm 版本重装依赖后再 `dsh plugin add`。
- **宿主升级同步依赖**：devDependencies 的 `@deepseek-ai/dsh-*` pin 跟当前宿主一致（个别子包不发同版时用其最新可用版），改完重锁。
- **平台种子守卫**：`scripts/check-clientbundle-sync.mjs` 按本仓声明的最新兼容 tag 判定；本仓多出的宿主模块是危险项，缺少项需镜像。tag 不可得时设 `DSH_FETCH_HOST_TAG=1`。
- **测试环境坑**：client 测试用 `tests/bind-snapshot-selector.ts` 替代不可安装的官方 test-runtime；宿主 UI 包 CSS 经 Vite inline；registry 漏声明的间接依赖需在本仓 devDependencies 显式补齐；锁竞争测试使用恒存活 pid。

## 多会话协作纪律

- **同一时间只允许一个 AI 会话操作本仓工作区**。
- 接手时先盘点 `git log`、`git status`、`git diff`；保留并完成他人进行中的有效工作，不误删、不误改发行通道。

## e2e（双层）

3080 dev host UI 路径走 token auth（token 每次启动轮换，Playwright 无法获取），
in-process DSH host 又不带桌面运行时（UI 组件加载不全）。双层覆盖：

**API contract**（`pnpm test:e2e`，@playwright/test 的 `request` fixture，无 browser）：
3 剧本 → 3080 9 条 HTTP 端点合同。`tests/api-contract/*.spec.ts`。

**UI 组件**（`pnpm test`，vitest + @testing-library/react + jsdom）：
3 剧本 → sidebar trigger / 8 Tab panel 切换 / 不可读会话提示。`tests/*.component.spec.tsx`。

- **跑 API e2e**：`pnpm test:e2e`（无需装浏览器——只用 request fixture；30 秒内）
- **前置**：3080 dev host 在跑（`./sync.sh` + `pnpm dsh --profile web --port 3080 --no-open`）
- **换端口**：`PLAYWRIGHT_BASE_URL=http://127.0.0.1:3090 pnpm test:e2e`
- **跑 UI 组件**：`pnpm test`（含 jsdom + @testing-library 渲染）
- **不接 CI**——本地手跑验收/准发布前跑；改 portal / Modal / Tab 切换时必跑 UI 组件
- **改 HTTP 端点路径 / 字段** 时必跑 API e2e

## 其他约定

- **批量改文档的脚本必须自带断言，提交前通读 diff（2026-12-18 教训，`1.8.3-alpha.30`）**：用脚本批量替换文档时，`R(file, from, to)` 的 `to` 在写入前断言 `typeof to === 'string'`（别写 `a.push(x) || b.push(y)`——`push` 返回长度，真值会让 `||` 短路，`y` 根本没被记录），每处替换断言 `from` 恰好出现一次，跑完核对各文件 `undefined` 的出现次数只随本次新增的文本变化，**提交前通读 `git diff`**。`1.8.3-alpha.30` 的文档脚本正是踩了这个短路：六份文档里每一处「被替换片段」都被写成字面量 `undefined`（发行状态句、兼容范围、CHANGELOG 标题），该版的 CHANGELOG 条目与 AGENTS 纪律条目整个丢失，而提交前只看了 `--stat`——带着坏文档发了 npm、推了 main，到下一个版本才补齐。复原办法备查：坏脚本的每一处 `from` 都对应一个 `undefined`，把文档恢复到上一版原文、用修好的脚本重跑即可（先在副本上验证「原文 + 坏脚本 === 已提交内容」逐字节相同，再动主仓）。
- `CLAUDE.md` 是 `AGENTS.md` 的**普通文件拷贝**（DSH Store 契约禁止仓库内符号链接，symlink 会导致收录暂缓）；改 `AGENTS.md` 后必须同步 `cp AGENTS.md CLAUDE.md` 再提交。

- 计费口径：历史事件一律按**事件发生时刻**生效的官方规则计价，官方调价按变更节点追加规则（见 `src/client/pricing.ts` 的时间线与 README「计费规则时间线」），不得统一套现行规则重算历史。
- **输入框相关的文案说「输入框 / 输入内容」，不说「草稿 / 清稿」（2026-12-13，issue #154）**：输入框里是随时可以点发送的正文，用户不会把它当草稿。宿主 API 里叫 draft（`input.draft` / `setDraft`）是代码层的事，不外露到界面；英文保留 draft。`tests/issue-154-queue-copy.spec.ts` 钉住快捷入队这组文案，新增面向用户的输入框文案照此口径。
- **余额不足的系统通知可以关，但只关通知（2026-12-14，issue #155）**：余额不足告警的去重键是「当天」——余额长期低于阈值（默认 ¥50）时跨过零点就再弹一次，报告者看到的就是「每天零点系统通知栏一条约可撑 N 天」。设置「提醒」分区新增「余额不足提醒」开关（`budget-store` 的 `balanceNotify`，**缺省开** = 行为与此前一致）。两条口径：①**关的只是系统通知**——各通道的余额与可用天数照常显示在「账单」里（账单分组对「只有余额、没有用量」的通道单独成组，所以对没在用的路由也成立）；**别写成「悬停速览里标红」**——速览只列当前模型通道的余额，低余额属于别的路由时它不列（真机实测为空）。②**关闭期间不写「今天已提醒」**，规则只有一条：开着 + 不足 + 今天没提醒过 → 提醒。提醒有**两道按天去重**——客户端 store 标记 + 服务端跨实例认领（`notify-claim`，键 `balance:<日期>`），当天已经弹过的重新打开也不会再弹，文案与回复都按这个前提写。store 新增字段照例**读取点兜底**（`s.balanceNotify ?? DEFAULT_BALANCE_NOTIFY`，老持久化状态缺键 = 开）；`tests/issue-155-balance-notify.client.spec.tsx` 钉住（缺省开 / 旧形状 / 关掉不发且不写标记、重新打开立即提醒一次 / 同一天不重复 / 说明行与搜索关键词）。**真机验法**：隔离宿主里用 `declaredEndpoints` 把一条 provider 声明到本地假网关的余额端点（返回 5 元）造出低余额；Playwright `addInitScript` 把 `Notification` 换成计数桩（权限设为 granted）观察开关前后是否发出；复刻「关着跨过零点」要**先清掉** `<snapshot>.notify-claims.json` 里的当日认领键，否则重新打开那一步会被服务端去重挡住、误判成修复无效。
- **即时代费条按自定义单价重估（2026-12-15，issue #157）**：报告者实测（宿主 `0.3.0-rc.2` + `1.8.15`）输入框下方的代费条对自定义价格模型恒为 0。根因两层：①自定义单价只存浏览器 localStorage、**只在仪表盘挂载时才注入计价层**，且重估（`recostWithUserPrices`）只覆盖 day×model 维度——代费条读的 `bySession` / `byTurn` 是宿主按内置目录算的 cost（仪表盘的总览与日趋势早就重估了，所以只在仪表盘里看不出问题）；②`bySession` 按费用倒序只下发前 100 行，自定义价模型在宿主侧费用为 0、排在末尾，会话数一多连行都被挤掉——**光在客户端给 bySession 补算不够，服务端必须参与**。落法：新增只读端点 `GET /api/billing/session-usage?session=<id>`，按会话 id 现取该会话（`own`）与全部后代子会话合计（`family`）的用量切片——桶形状与聚合文档同形，客户端把它当最小统计文档**直接喂给仪表盘同一个 `recostWithUserPrices`**（`recostSliceCost`），不另写一套单价公式；「本轮」用 `byTurn` 自带的 token 桶走同一个 `repriceTurnCost`（仪表盘逐轮图同步接入——两处不许各算一套），该轮已判出的档位直接选对应价（比格内混合准）。代费条**自己注入价表**（`useUserPrices`：挂载时 + `USER_PRICES_EVENT` + 价表键的 `storage` 事件），不依赖仪表盘挂载过。取数触发条件两条（`needSessionSlice`）：配了自定义价，或该会话的行被挤出 `bySession`（没配价也取——否则新会话费用只能显示 0）；两者都不满足时**零额外请求**。端点不可达 / 404 时回落文档行（即修复前的数字），根节点带 `data-session-source="slice|doc"` 供真机诊断。**边界照实说**：仪表盘的「会话明细」列表仍是宿主目录价（文档不带每会话 token 桶，补它要涨 `usage-stats` 体积，另议）；把自定义价下沉到聚合层（服务端计价、账本重折）是另一个主题，未做。切片与聚合文档共用同一对记录函数（`modelUsageRecord` / `modelSiteUsageRecord`）——`plan` 的判定只此一份；后代归并复用 `foldSubagentFamilies` 同一套规则（`sessionFamilyOf`）。路由 12 → **13 条**（`tests/route-auth.spec.ts` 锁住）。由 lint **守卫 16「即时代费条按自定义价重估」**兜底（做过 4 处变异验证：本轮直读宿主 cost / 会话跳过重估 / 忽略自定义价触发 / 代费条不自注价表——用例与守卫同时变红）。
- **「本月预计」口径（2026-10-23）**：= 本月已发生 + 近 7 个自然日节奏 × 本月剩余天数（`src/client/domain/forecast.ts`）。旧口径拿「本月有记录的天数」当分母求日均再乘整月天数，稀疏使用的月份会被放大数倍——**别再改回按有记录天平均**：判断标准是「只外推还没发生的天数，近期没花钱就不虚增」。本月费用本身是实数，与预计无关，两者不可互推。
- **内置目录扩容与调价分离（2026-10-23 纪律）**：目录扩容（补录新模型）与存量价格更正**分开发**——扩容批只加新条目、既有条目的价格一律不动，价格更正另走独立的调价节点（否则历史账单口径会被扩容顺带改写）。**价源口径**：海外厂商取 models.dev 实时目录原生 USD；国内厂商优先取官方 CN 价（models.dev 的 `-cn` 目录），该目录缺项时按 USD 价 × 汇率折算并**在条目注释里标注折算来源**。目录守卫测试（`tests/pricing.spec.ts`）锁三条不变量：目录键唯一、归一化后不互相打架（归一索引「首个命中即用」，撞车会让其中一个键永远解析不到）、别名必须指向存在的条目——**改目录先跑它**。**促销窗口必须有起点**（新增 `promo.startsAtMs`）：官方只写「自本说明发布之日起」而没给日期时，起点取该官方页面的**「最近更新时间」**——那是本仓能取证的最早时刻，**不向前追溯**（2026-11-16 补录混元 Hy4 flash 即按此取 2026-11-16 12:15:30 北京时间，折扣至 2026-11-30 12:00）。
- **缓存写入是独立计价维度（2026-11-14，issue #123）**：`cacheWriteTokens` 是 `cacheMiss` 的子集，厂商对「写入缓存」单独收费时（models.dev 原生 `cache_write`：OpenAI/Anthropic 恒为输入价 125%、百炼约 125%）按其单价计，**不得**并入普通输入价——目录 `PriceBand.cacheWrite` 缺省才按输入价（DeepSeek、月之暗面等本就不单列）。目录侧按厂商规则派生（`builtin-catalog.ts` 的 `CACHE_WRITE_FACTORS`），条目内已有官方「显式缓存创建」价（extraRows）时以官方值为准；models.dev 刷新路径只认上游声明的 `cache_write`，**不猜**。
- **上下文压缩调用计入统计（2026-11-14，issue #123）**：宿主 `compaction/summary` 事件自带 `provider`/`model`/`usage`——压缩摘要是真实的模型调用（厂商照常计费），聚合层此前只处理 `assistant/message`，压缩调用零计入（报告者实测 222 次 ≈ $25.33 漏计）。压缩事件**不进每轮明细与性能样本**（不带 turn/step），但计入总量/模型/日期/通道/峰谷各维度与角色归因（否则 byRole 合计对不上总费用）。
- 体积红线：**DSH Store 对插件 JS bundle 无审查上限**（仅对图标文件 icon.* 设 256 KiB 上限）。`lib/client.js` 的 256 KiB / 500 KiB 两道阈值是本仓 `sync.sh` 自设的成本防线——把新增功能的体积增长暴露在每次构建，避免被用户感知到加载变慢；非上游强制。纯 CSS/文案/资产的增量也要进评估视野。
- issue 回复用中文；先诊断根因再动手，涉及发布时在回复里写清正式版 / 预览版各自的版本与通道。
- **竞品调研与改进计划**：[docs/store-benchmark-2026-10.md](docs/store-benchmark-2026-10.md)——DSH 商店「用量与计费」类目 214 个插件的横向调研（2026-10-23 快照），含差距矩阵（G1~G12）与分批执行计划。**新增功能前先查该文档**：宿主能力一律 **type-only import + `ctx.inject`/`ctx.get`**，**不得**把新的 `@deepseek-ai/*` 加进 `PLATFORM_MODULES`（会让老宿主 `require()` 到应答不了的 spec → 运行时抛错）；服务缺席即降级，不得因此收窄兼容矩阵；client bundle 是单文件 closure factory、无代码分割，新代码必须体积入账（`pnpm size` 查红线）。
- **仪表盘分区（2026-10-27）**：8 个一级分区——概览 / 队列 / 账单 / 用量 / 趋势 / 智能体 / 费率 / 设置；**Tab 只留名称，不挂状态徽标**（信息都在各自分区内）。智能体网络树见 `src/client/domain/agent-tree.ts`（从 `parentId` 还原委派关系 + 链合计 + 环防护）。
- **面板压缩防线**：`.dashboardBody` / `.tabPanel` 是列向 flex 容器，直系子块必须 `flex-shrink: 0`（列向 flex 默认会把内容高的卡片**压扁而不是滚动**——`overflow-y:auto` 挡不住 flex 收缩；2026-10-23 用户反馈「切到上下文 Tab 卡片被缩小」即此坑）。jsdom 不做布局、无法单测覆盖，由 lint **守卫 7「面板压缩防线」**兜底。
- **失败必须可见（2026-11-07，issue #119）**：插件端点取数失败（会话列表读不到 / 请求被拒 / 超时 / 端点 404）**不得渲染成「用量是 0」**——降级一律带原因（`sessionListError` 随聚合文档与回落响应下发），界面显示错误态（侧栏速览红框 + 触发卡图标转红 + 仪表盘顶部提示条 + 触发卡 tooltip）。此前两条降级链路全程静默：新装用户看到一片 ¥0，分不清「今天没花钱」与「根本没读到」。**新增降级分支时同步回答：这条路径失败时用户看到什么？**
- **候选为空的失败必须分层（2026-11-30，issue #143）**：界面遇到「没有可用候选」**必须分根因并给出可执行的下一步**，不得笼统说「模型不支持」——低谷队列的候选为空有三种根因（宿主没有内置官方通道 / 官方通道里没有带峰谷价的模型 / 宿主没有登记工作区），会话入口还要单独区分「当前会话模型不是官方峰谷模型」（订阅与中转通道没有官方峰谷价，要列出官方候选供切换）。服务端把根因随快照下发（`TaskQueueSnapshot.blockedReason`），面板与会话入口共用同一份判定与文案（`src/client/queue-eligibility.ts`）——**同一件事不许两处各写一套文案**。登录账号通道（`deepseek-account`）暂不进队列候选：它在账单里按官方分时价计入，但入队等于无人值守地用登录钱包付费。**新增降级分支时同步回答：用户下一步该做什么？**
- **低谷队列按来源判档（2026-12-04，issue #143 的新发现）**：报告者实测两件事——①**订阅通道确实有峰谷倍率**（`dsh-opencode-go` 的模型目录里 `deepseek-v4.1-flash` / `deepseek-v4-pro` 在 UTC 周一至周五 01:00–04:00 / 06:00–10:00 时 `factor: 2`，其余 1，即北京时间 09:00–12:00 / 14:00–18:00 倍率 2）；②插件的「按模型配峰谷时段」已经能配这些模型，但**队列硬过滤官方路由 + 用全局 `tierAt` 判档**——用户配了、计费认了、队列不认。改造后的口径：
  - **候选按来源扩展**：官方按量通道恒定合格；其它来源**用户为该来源 × 模型配了峰谷时段**才进候选（`hasPeakRule`，键 `scheduleKey(source, 目录键)`——与峰谷设置页同键、同来源桶映射 `siteRefOf` + `siteBucketKey`，队列自己另算一套会让老问题换个形式复发）。
  - **按任务逐个判档**（`src/task-queue-band.ts`）：闸门下沉进 `claimNext()`，按**候选任务自己的**来源判定——不同来源同一时刻可处于不同档位，全局闸门会让所有任务一起等。判档复用 `effectiveRule` + `customTier`（与计费路径逐字一致）；官方来源含中国节假日，**订阅类来源不套**（订阅厂商倍率表里没有这一项）。
  - **「省什么」分三档不混说**：`cash`（官方按量/中转站按量，省现金）、`quota`（已知订阅套餐，省额度）、`schedule`（**插件认不出计费性质**的来源，只说「按你配置的时段排程」——**不猜**省的是钱还是额度）。共用 `queue-eligibility.ts` 的 `savingKey`。
  - **档位与倒计时按候选下发**，横幅按**所选模型**显示（`TaskQueueModel` 带 `tier`/`nextSwitchInMs`）。
  - **模型目录缓存不缓存档位**（档位随时间变，缓存 60s 会显示过期的倒计时）——只缓存目录事实，档位每次快照现算。
  - 由 lint **守卫 14「低谷队列按来源判档」**兜底（钉死走按来源判档、候选要求已配时段、「省什么」三档共用映射、横幅按所选模型）。
- **队列文件锁要能自愈陈旧锁（2026-12-23，issue #163）**：持锁进程崩溃留下 0 字节/不完整 `<queue>.lock` 时，库层 `holderExited()` 对非 `<pid>\n` 内容返回 false、永不接管 → `pump()` 每轮 `FILE_LOCK_TIMEOUT` 永久卡死。`TaskQueueEngine.update()` 锁等待超时后调 `reclaimStaleQueueLock()`：仅当锁 `mtime` 年龄 ≥ 60s 才删锁并重试一次（与 `src/index.ts` 的 `reclaimStaleLedgerLock()` 同构）；锁太新 / 已消失 / 非超时错误原样上抛。超时判定 `isLockTimeoutError()` 优先认 `code === 'FILE_LOCK_TIMEOUT'`（宿主 0.3.0 起），旧宿主回退匹配消息 `timed out waiting for the writer lock`。`tests/task-queue.spec.ts` 两条用例钉住（陈旧 0 字节锁自愈 / 新鲜锁不误删）。
- **中转站额度探测的排除项（2026-12-05，issue #152）**：报告者实测——自建网关（只实现 OpenAI 兼容接口、没有余额/额度端点）被每 10 分钟探一次 `/v1/usage` + `/api/status` → 稳定 404，污染网关日志与错误率告警，面板上完全无感知。**根因两条**：①`refreshRelay` 把「配了非官方 baseURL + 能解析到 key」的路由一律当疑似中转站探测，只跳过官方域名；②**识别失败不写指纹缓存**（`fingerprintCache` 只在解析成功时写）→ 每轮都重探；熔断也挡不住（`relayGate` 3 次失败冷却 60s ≪ 10 分钟轮询周期）。
  - **落法**：插件 config 新增 `relayQuotaExclusions?: string[]`，每项可写**路由名**或 **origin**，**精确匹配**、不支持通配/后缀（与 `trustedHosts` 同姿态）。命中即**完全不发请求**、也不在面板占位。
  - **纯增量**：未配置时行为与此前**逐字一致**（存量中转站用户不受影响）——这也是选「排除项」而非「显式添加才探测」的原因：后者会让所有现有中转站用户突然失去额度显示（他们从没「添加」过任何东西），是破坏性变更。
  - **匹配刻意保守**：排除错了会让用户以为额度还在，**漏看余额比多探测一次代价更大**——故不支持通配/前缀/子串。
  - 筛选规则收在一处（`src/relay-exclusion.ts` 的 `selectRelayQuotaCandidates`）：无 baseURL 跳过、官方端点跳过、用户排除跳过；`refreshRelay` 走这一个入口，不许另写一套。由 lint **守卫 15「中转站额度排除项」**兜底。
  - **排除项的地址与 baseURL 同一种归一（2026-12-14，issue #152 追问）**：报告者实测——把面板里看到的 `http://192.168.2.13:8080/v1` 原样粘进 `relayQuotaExclusions` **不命中**，且没有任何提示（表面看就是「配了还在 404」）；根因＝排除项按**原串**比、而 baseURL 那边取了 origin，两边口径不一。现在两边都过同一个 `originOf`（协议 + 主机 + 端口）：带路径 / 末尾斜杠 / 大小写不同都命中。**「匹配刻意保守」没有松动**——端口与协议照旧参与比较，仍不支持通配/前缀/子串；缺协议的地址不猜协议、保持原串（不命中）。两个归一陷阱：①非特殊协议（`foo://…`）的 `new URL().origin` 是字符串 `"null"`，两条不相干的地址会撞成同一个键 → 归一遇 `"null"` 原样返回；②含冒号的路由名（`my:relay`）解析得掉 → 同样原样保留，按名精确匹配不受影响。真机 2×2（宿主 0.3.0-rc.1 + 本地假网关）：旧产物 ± 带路径排除都探测（各 2×404）；新产物 + 带路径排除 → 网关 **0 请求**、面板无占位无诊断；新产物 + 端口写错 → 照常探测。**改服务端代码后必须重建再验**（本轮一度拿 alpha.25 的旧 `lib/index.js` 跑阶段 B，白忙一轮）。README 配置表同批补上这一项（此前中英两份都漏了）；**在设置界面里列出被排除的站点**属另一主题（要服务端持久化 + 新交互），未并入本批。
- **插件的全局样式不得外溢（2026-11-14，issue #124）**：动效压制（`关闭`/`克制`）只允许作用在**本插件自有 DOM 根容器** `.dsh-billing-root` 之内——此前把 `data-motion` 写在 `<html>` 上配通配符 `*` + `!important`，把宿主右键菜单、对话框与第三方插件的动画一起压平（报告者实测）。写 `<html>` 上的偏好属性**一律命名空间化**（`data-dsh-billing-motion` / `data-dsh-billing-density`，通用名会被别人的同名属性覆盖，谁后写谁赢）。新增自有挂载点时给根容器挂上 `BILLING_ROOT_CLASS`（`src/client/constants.ts`）；漏挂只会让该处动画不再被压制，不会外溢。由 lint **守卫 10「全局属性与动效作用域」**兜底。
- **设置清单里的名称必须可读（2026-11-16，issue #126 复访）**：设置 Tab 的「通道可见性」清单在 1.8.3-alpha.9 里挤在三列网格中，通道名被省略号截成「a...」「12...」，前缀雷同分不出是哪条中转线（报告者实测）。**名称是这类清单唯一的决策依据，截断即不可用**——清单卡要整行铺开（`grid-column: 1 / -1`），名称**可换行但不截断**（不得再声明 `text-overflow: ellipsis` / `white-space: nowrap`），金额与用量让位。jsdom 不做布局，由 lint **守卫 11「通道名可读」**兜底。
- **账本兜底行也要归一与补价（2026-11-16，issue #127）**：日志已删的会话只剩账本行，兜底分支**不得原样入档**——模型键按 `resolveCatalogKey` 归一并同键合并（模型桶 / 模型×日 / 模型×日×通道三维桶 / 订阅计数 / 性能摘要各桶一起归一，否则通道视图仍是两行同名），落盘时未收录而当前目录已收录的模型按目录价补算（**token 数账本里就有，不需要原始日志**）。此前原样入档的代价：同一批数据分裂成两行同名模型，未收录那部分恒记 ¥0（报告者实测 `cn:deepseek-v4.1-flash` 与 `flash` 两行同名 DeepSeek V4.1 Flash，≈¥32.2 整段漏计）。补价按**自然日**取峰/谷两个探针时刻混合（日志已删 → 无请求级时间戳，与客户端「目录价预估」同口径），**只补「落盘时未收录」那部分**——已计价的费用原样保留（历史事件按事件发生时刻的官方规则计价），订阅通道的调用恒免费、不在未收录集合里，不会被补价。
- **峰谷时段规则的两条硬纪律（2026-11-29，PR #138）**：峰谷规则按**来源 × 模型**分设，**只向后生效**（生效时刻取保存时刻 `max(savedAt, lastRevision + 1)`）——改时段**不得**回溯改写已发生事件的费用（与「历史按事件发生时刻计价」同源纪律）；账本兜底补价仍**只补「落盘时未收录」那部分**（`!cell.cost` 守卫），按自然日峰/谷探针 + 可证明的来源证据重算，站点明细不自洽时整格退回默认档、**不猜来源**。
- **钱包归属要按宿主通道 id，不能按插件自造路由 id（2026-11-30，issue #141）**：宿主内置的两条 DeepSeek 通道**不在 llm-pi-ai 路由表里**——平台 API key 通道的路由 id 是 **`deepseek-official`**（宿主包 `llm-deepseek-api-key`，默认凭据 ref `DEEPSEEK_API_KEY`），登录通道是 **`deepseek-account`**（宿主包 `llm-deepseek-account`）；两个 id 自 `0.1.2-alpha.1` ~ `0.2.3-alpha.3` 全程稳定。插件自造的 `deepseek` 路由 id 与它们**不是一回事**：`1.8.12` 起悬浮卡按路由级归属取钱包（`balanceCoversSite`），宿主通道的用量桶（`direct:deepseek-official` / `direct:deepseek-account`）因此认不到任何钱包 → 悬浮卡一路显示「余额不可确认」（issue #141 报告者实测）。归属规则：**平台钱包认 `deepseek-official`**（与插件查到的那把 key 相同就合成一行认两条路由，两把 key 不同则是两只钱包各认各的），**登录钱包认 `deepseek-account`**（此前认的是 API key 路由，两只钱包共认一条路由 → 归属不明）。宿主内置通道**没有凭据就不出「未配置」占位行**。常量在 `src/pricing-shared.ts`（`DEEPSEEK_PLATFORM_ROUTE` / `DEEPSEEK_LOGIN_ROUTE`），服务端与客户端共用。
  - **相邻缺口已补（2026-12-19，`1.8.16`）**：`platformSpend`（余额对账基线，`src/reconcile.ts`）现在按钱包认路由——宿主内置通道 `direct:deepseek-official` 计入平台 API Key 钱包的对账（此前只认 `direct:deepseek` 与 `site:https://api.deepseek.com`，内置通道用户的对账提示一直不出现）。基准按钱包分开存（`.dsh-usage-reconcile.json` 的 `ref` / `platformRef`，旧文件照常可读），身份 = 来源 + 归属路由 + 站点归属 + 是否仅直连，密钥轮换、路由合并 / 拆分、站点归属变化都会重置基准；归属不清（未知来源站点有调用、共享官方 origin 非独占、含搜索 / 订阅 / 未定价调用）时不出对账提示，**不猜**。线上只有一条对账提示位，漂移优先于例行基准 / 对平。
- **宿主座位里的胶囊要跟宿主同字体（2026-11-30，issue #120 复访）**：即时代费条（`.feeBar`）坐在宿主 StatsLine **同一个座位**（`conversation.composer.dock`）里，与「N 轮 M 步 · X tok/s」「缓存命中 99%」并排——此前它声明 `font-family: var(--font-num)`（本插件等宽栈 JetBrains/SF Mono/Menlo/Consolas），于是同一行出现两套字形：数字一窄一宽，汉字因等宽栈无 CJK 覆盖而逐字回落到系统字体，与宿主的中文字形也不同源（报告者实测「汉字和数字字体看起来似乎也是有点突兀」；与 #120 首轮修的「外框」是两回事）。现在改为 `font-family: inherit`——**同父即同源**，不可能再分叉；数字保留 `font-variant-numeric: tabular-nums`（只对齐宽度、不换字形）。**插件自有表面（仪表盘数字列 / 侧栏卡）仍用等宽栈**——那是 #100 修「Windows 中文区数字渲染成宋体」的落点，不得回退。jsdom 不做字体渲染，由 lint **守卫 12「座位字体」** + `tests/issue-120-composer-font.client.spec.tsx` 兜底。
- **体积现状（2026-12-19，v1.8.16）**：`lib/client.js` = 450,529 字节（440.0 KiB），自设强线 500 KiB（余量 60.0 KiB）；仪表盘改版一次进了约 26 KB（近 7 天迷你图、响应式图表、取数层与中英文案），后续新增功能前先看余量。每次发布仍须实测并记录增量，不为压数字牺牲可靠性或引入动态执行。**目录数据只随 node 半发布**（`lib/index.js` 471,751 字节，不设门禁），不进 client bundle。
- **侧栏 footer 共存（2026-11-25 建立 / 2026-11-28 修正，issue #130 / #140）**：宿主 `sidebar.footer.action` 是**无 wrap 的横向 flex 行**（`.footerActions{display:flex}`，无 gap/padding），本插件的宽卡 `width:100%` 会把同槽邻居推出面板右边界之外——用户看到的现象是「别的插件像没加载」（社区 issue #237）。宿主**不**向占位者暴露同槽邻居信息（owner props 只有 `{ wide }`，register 选项里也没有占用者字段），因此按社区约定 §20.4 从 DOM 反推（`src/client/footer-lane.ts`：找最近的 **flex** 祖先当「行」、展开 `display:contents` 的槽位外壳、数同排可见占位者）。**只认 flex 容器当行**——把「多子项的普通包裹层」当行会把自家元素数成邻居（jsdom 侧栏渲染里本插件与原生设置页并排即踩过这个坑）。卡片信息改由 hover 速览 + 点击仪表盘承载。`order` 由 -10 改 **25**（20–39「会话/数据/内容」档，20 已被 chat-import 占）。**不改宿主容器**（不注入 flex-wrap / flex-direction / order）。
  - **剪枝顺序（2026-11-28，issue #140 根因一）**：宿主把每个槽位渲染成**一个** `display:contents` 锚点，锚点里装着该槽的**所有**占用者（宿主 `scoped-slots.tsx` 的 `ANCHOR_STYLE` + `SlotOutlet`）。邻居计数必须**先展开 `display:contents`、再按 `contains(self)` 剪枝**——反过来剪会把整棵锚点（含同槽邻居）剪掉，邻居数恒为 0，横向行永远判成「独占一行」，形态 A 在真机上等于没生效（1.8.10 首发即此错）。社区参考实现（`dsh-harness-remote` 的 `measureFooterSeat`）也是「先展开后剪枝」。
  - **纵向座位分两种（2026-11-28，issue #140 根因二）**：**窄竖条**（客人按内容排、`align-items` 非拉伸）→ 36×36 图标钮（§25.6，宽卡会把同列入口挤到下方）；**整行宽座**（第三方皮肤显式给的宽座，如 `dsh-islands-ui` 的工作区底部：`align-items:stretch` + `width:100%` + 可滚动）→ **保留宽卡**（宽卡放得下，收窄只是白丢信息）。判据**不按座位宽度**：手机抽屉（`min(88vw,340px)`）比皮肤宽座（≈264px）更宽，用宽度分不开；「拉伸」才是宽座的签名（窄竖条排 36px 图标钮，拉伸反而破相）。座位宽度测不到时按宽座处理（宁可在宽座上多留一张卡，也不误收窄）。
  - **真机验法（别再走旧盲区）**：模拟邻居要注入**槽位锚点内部**（`[data-slot="sidebar.footer.action"]`），不是 `.footerActions` 的直接子项——后者绕开了真实路径，1.8.10 的验收正是这么做的（issue #140 指出）。纵向宽座/窄竖条用改 `.footerActions` 的 `flex-direction` / `align-items` / `width` 模拟；宿主容器改完复原。隔离环境 `~/dsh-023-alpha2`（宿主 `0.2.3-alpha.2`，端口 3092，插件指向本仓 symlink）。
  - **社区约定已转正，issue #130 已关闭（2026-11-30）**：`abworks-dev/dsh-plugin-ui-conventions` 的 §25 按**形态 A 转正为 v1.3 正式规范**（社区 PR #5，合并 `6551a73`），§25.6 写入「整行宽座保留宽卡」、§20.4 写入「先展开 `display:contents` 再剪枝」——**两条口径与我们 1.8.11 起的实现逐条一致**，我们被登记为参考实现（§25 §7：1.8.11 / `order: 25` / `triggerWrapShared` / `triggerShared` / `src/client/footer-lane.ts`）。#130 的等待条件（等社区转正）已满足 → 已回帖并关闭；剩余待定项（卡片高度上限、默认展开、排序归属、换行归属）在社区仓库 issue #1 跟踪，与本仓无关。**回帖里提了两处正文出入**（社区待处理，不影响本仓代码）：①§25 抬头称「参考实现见 §90（… `dsh-ui-usage-billing` 1.8.11）」，但 PR #5 未改 §90，我们只在 §25 §7 —— 要么 §90 补条目，要么抬头改指 §7；②§20.4 伪码仍留 `if (row.parentElement.children.length > 1) break;`（多子项非 flex 包裹层也当行），与合并说明里「只认 flex 容器当行」相反 —— 按字面实现会把自家第二个元素数成邻居（我们实现刻意不认，`isWideSeat` 另把 `align-items:normal`/空值按 `stretch` 处理）。
- **仪表盘展示位置三档（2026-12-02，issue #144）**：设置「显示」分区新增「显示位置」（底侧边栏 / 左侧边栏 / 均显示），与「侧栏入口」的完整卡片 / 紧凑图标 / 完全隐藏**正交**——前者管挂载位置，后者管底部入口形态。左侧主面板复用宿主两个槽位：`main`（`key` = `usage-billing`）+ `sidebar.panellist`（同 id），**必须成对注册**——宿主按注册元数据生成导航行，只在图标组件里返回 null 会留下空入口，切回底部也要成对注销。能力探测走 `ctx.slots.inject('main')` / `ctx.slots.inject('sidebar.panellist')`（**不进 apply 的 inject 列表**），任一缺失就只保留底部入口并在设置里写明原因，**用户存下的左侧选择不被覆盖**（宿主支持后自动生效）。主面板实例**不注册** `registerOpen`（否则 `/usage` 与 `⌘⇧D` 打不开弹窗），也不渲染峰谷提醒横幅；宿主只在选中面板时挂载它，实测 35s 窗口内统计请求 1 次、切到别的面板后 0 次，**没有重复轮询**。类型依赖只用 type-only 的 `MainPanelId`（`@deepseek-ai/dsh-client-ui-layout`），**不进 `PLATFORM_MODULES`**。
- **侧栏入口四档形态（2026-12-04，issue #148）**：设置「侧栏入口」分四档——**`auto`（默认，按座位容量）/ `full`（强制宽卡）/ `compact`（图标钮）/ `hidden`（不渲染）**。此前形态 A 的自动收窄是**硬约束**，用户在设置里选「完整卡片」也取不回来，唯一出路是回退整个插件（报告者为此退回 `1.8.9`）；现在 `full` **无条件**出宽卡，不做任何邻居/容量判断——用户的显式意图优先于自动策略，代价（同槽邻居被挤压）由触发卡悬停提示写明「已挤压同槽邻居 N 个，可切到「自动」」。`auto` 档按社区约定 §20 的容量公式判定：`可用宽度 = 行宽 − 内边距 16 − 邻居数 × 116`，`≥ 141px` 才放得下宽卡（卡面在 ≤140px 时容器查询只剩仪表图标）。**宽度测不到时 fail-closed 先收窄**（等 `ResizeObserver` 拿到尺寸再切回）——宁可短暂多一个图标钮，也不先把邻居挤出面板。**存量偏好不动**：已存的 `full` 原样保留（在新语义下即「强制宽卡」），新用户默认 `auto`。jsdom 不做布局，容量判定无法单测覆盖，由 lint **守卫 13「侧栏形态四档」**兜底（钉死四档齐全、默认档是 `auto`、`full`/`compact` 必须在容量判断**之前**短路、容量公式四个常量 141/16/112/4 不漂移）。
- **真机验法（#148 四档）**：邻居要注入**槽位锚点内部**（`display:contents` 的那个 div），不是 `.footerActions` 直接子项；改完偏好要派发 `dsh.ui-usage-billing.card-changed` 事件（事件名写错插件收不到通知，形态不会重判——**别再犯**）。对照用例：256px 座位 + 2 邻居 → `full` 出宽卡（提示写明挤了 2 个）、`auto` 收成 36×36 图标钮；移除邻居后 `auto` 应自动切回宽卡（观察者路径）。
- **目录扩容批 2026-11-25（13 条，一手厂商）**：Qwen4 Max（¥10 / ¥0.5 / ¥30，取百炼官方价目页）、GPT-6.2 Sol / Astra + GPT-6.x Healthcare ×4、Gemini 4 Neon / Hydrogen / Carbon、Claude Fable 5.2、GLM-5.3-FlashX-Legal（¥2 / ¥0.57 / ¥7，取 bigmodel「API 定价」页）、Muse Ember 1.0。**刻意不收录**：GLM-5.4（官方只挂 Coding Plan 订阅，无按量价，不猜价）、MiMo V2.6 Flash MOPD 与 Solar Pro 4 Contributor（只见于转售站，且各家价差 5 倍）。既有条目价格一律未动（扩容与调价分批）。
- **已接入的宿主能力（均为特性探测 + 降级）**：会话跳转（`ctx.uiWorkspace.openSession` 新代 / `ctx.sessions.open` 老代，见 `src/client/session-navigation.ts`）、`/usage` 对话内命令（`ctx.inject(['commandUi'])`，见 `src/client/usage-command.ts`）、仪表盘快捷键 `⌘⇧D`（`ctx.inject(['shortcuts'])`，见 `src/client/apply.ts`）、低谷任务队列（`sessionController`，见 `src/task-queue.ts`）。**取服务的两种写法各有边界**：`ctx.get()` 免 inject、立即返回（老宿主没有该服务时拿到 undefined），但**只在服务已就绪时拿得到** —— 宿主 `commandUi` 是 Service，要等 inputTriggers / remote.commands 就绪才构造，**晚于本插件 apply**，apply 期采样必为 undefined（2026-11-17 由 PR #110 暴露：命令此前从未真正注册）；这类「异步就绪」的服务必须走 `ctx.inject(['<name>'], cb)`，服务缺席则分支不执行。`ctx.inject` 只可用在**插件自己发起**的回调里，不能写进 apply 的 inject 列表——那会挂起整棵插件树、卡住 web 启动（remote.llm 的教训，issue #28）。
- **宿主 Web 路由默认要鉴权（2026-11-22，issue #129）**：宿主 `0.2.3-alpha.1` 起 Web 路由的 `auth` 默认值是 `'required'`——没通过宿主连接层鉴权的请求**在进入 handler 之前**就被拒（401/503），插件自带的守卫根本没机会跑，面板会静默变成一片 0。本插件的 10 条 `/api/billing/*` 端点一律显式声明 `auth: 'anonymous'`（`ANONYMOUS_ROUTE_AUTH`，见 `src/guard.ts`）：端点只服务本机浏览器，安全边界仍是自带的 loopback 守卫（peer 回环 + Host 字面量 + trustedHosts + Origin），宿主自己的可信主机栅栏（Host 回环/白名单 + 同源 Origin）照常生效。老宿主没有 `auth` 字段，多余字段被忽略，行为不变。**新增路由时别忘了带这个声明**（`tests/route-auth.spec.ts` 锁住）。
- **宿主快捷键默认绑定冲突会丢命令（2026-11-22，issue #129）**：宿主的快捷键注册表遇到默认绑定重叠会**直接抛错且不写入目录**——抢宿主已占用的键，我们这条命令会整个从目录里消失（用户连改绑都做不到），谁先注册还可能反过来把宿主那条顶掉。宿主 `0.2.3-alpha.1` 新增「会话已读/未读」（`session.toggleRead`），默认占用 `primary+shift+KeyU`（桌面 mac/win + Web mac/win），故仪表盘快捷键由 `⌘⇧U` 改为 **`⌘⇧D`**（宿主两代都没占的键）。**宿主新增带默认绑定的能力时，必须重挑键位**；改完跑 `tests/apply-shortcut.client.spec.tsx`。
- **宿主客户端包拆成 host/client 两半（2026-11-28，宿主 `0.2.3-alpha.3`）**：`dsh-client-ui-primitives` / `dsh-client-ui-slots` 的**根导出换成了 host 半边**（`lib/index.js` 只导出 `apply`），客户端面挪到 `/client` 子路径（浏览器 bundle，`window.__ModuleLoader__.load(...)`，node 里 require 会 `window is not defined`）。**插件运行时 specifier 不变**——浏览器里插件 bundle 的 `require('@deepseek-ai/dsh-client-ui-primitives')` 由宿主的模块表应答（`immediately` row → 客户端面）；**不要**把 `/client` 塞进 `PLATFORM_MODULES`（老宿主应答不了 → 运行时抛错，见「宿主能力一律 type-only import」）。**只有测试环境**需要改口：node 解析根导出拿到 host 半边 → `Modal`/`Tooltip` 全是 `undefined` → 25 个测试文件炸；`vitest.config.ts` 里加 alias 指到随包发布的客户端源码面（`@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts`）。宿主 React 由 18.2 升到 19.3（运行时由宿主模块表提供，本仓 `react` 只是 devDep）：本仓不用 `useId`/`defaultProps`/`ReactDOM.render`，只 `createPortal`，兼容。
- **宿主把模型枚举挪出 SessionController（2026-12-08，宿主 `0.2.3-alpha.4`）**：`sessionController.modelCatalog()` 被移除（SessionStore/SessionData 拆分的连带），模型清单改由 **llm registry** 提供（`llm.listProviders()` + `llm.listModels(route)`），默认选择走 `agentDefaultModel.currentSelection()`。低谷队列引擎**双源适配**（`src/task-queue.ts`）：controller 自带 `modelCatalog()`（老宿主）优先，缺席走注入的 `resolveModelCatalog`（`src/index.ts` 组装，单路由 5 秒兜底、失败只缺该组不拖垮整份目录）；**能力探测不得把 `modelCatalog` 当必备方法**——`usableController` 曾把它列进必备清单，alpha.4 真机上队列直接误报「当前宿主不支持」，现在基本四方法（create/selectModel/prompt/follow）+ 任一目录源即可。**能力探测清单在 devDeps 升级后必须过一遍真实宿主形状**：类型层 `Pick<SessionController, 'modelCatalog'>` 会在编译期报错，但运行时探测（typeof 检查）不会——这是它静默通过 1188 条用例、只有真机才暴露的原因。v0→v1 会话格式迁移同版变严（approval/policy 值校验、拒绝未知历史事件），极老 v0 会话被宿主拒读属宿主行为，插件按「失败必须可见」提示即可，不必适配。
- **队列来源解析与峰谷发现页必须共用一套口径（2026-12-08，issue #143 第二轮）**：`resolveRouteChannel` 此前只读 llm-pi-ai 路由表，插件注册通道（`dsh-opencode-go`）落 `unknown` 被 fail-closed 跳过——峰谷设置页（枚举 `llm.listProviders()` 补 `views[id]={}`）写得下 `direct:<route>` 规则、队列查不到，即「配置了、页面上看得到、队列不认」。现在解析收在 `src/queue-route-channel.ts` 一处：llm-pi-ai 之外，宿主 llm registry 登记的路由按直连归位（与发现页 views fill 逐字同口径）。**任何「路由 → 来源桶」的新消费方都必须走这个函数**，另写一套就是本 bug 的复刻。执行路由跟候选的 provider 走（`selectModel({provider})`），同站多来源并存时各自独立进候选、互不串线。
- **宿主 0.3.0（alpha.1 / rc.1）零适配（2026-12-13，issue #156）**：变更清单看着重（Cordis 4、Session 上下游拆分、模型目录接口调整、前端插件包加载形式标准化），但本插件依赖面**用到的 API 签名一个没变**。判定靠逐包比对 tarball 的类型声明（`npm pack` 新旧两版各拉一份、`diff -r` 排除 `package.json` / map / md / locale），比读发布说明准：host-webserver / session-persistence / credentials / ui-slots / client-store 零差异，SessionController 公开面只改注释。重锁后 `tsc -b` 零错误、**产物逐字节同上一版**（纯元数据发布）。核对过的变化点：路由 id 与登录钱包 `deepseekAccount.getBalance()` 不变；新增 `origin: 'rewind'` 走标准 fork 种子边界（不重复计费、不过子智能体门）；`ctx.emit()` 改为聚合抛错（本插件不依赖中途短路）；平台种子 11 项不变；`⌘⇧D` 未被占用。**验收环境**：`~/dsh-030rc1`（3095）/ `~/dsh-030a1`（3096）——宿主 `0.2.3-alpha.1` 起要求 Node ≥ 24.22.3，本机系统 Node 24.20.0 不够，用私有运行时 `~/.local/node-sdk/node-v24.24.0-darwin-arm64/bin`（不动系统 Node）；要让官方通道注册进 llm registry，只需给宿主进程一个**占位** `DEEPSEEK_API_KEY`（凭据服务从进程环境兜底解析；占位 key 打余额接口得 401，插件如实显示「密钥无效」，不涉及真实密钥）。**验收教训两条**：①无凭据的干净 profile 里 `pricing-models` / 队列候选恒为空——那是环境属性不是宿主断点，**先对上一代宿主做同时刻 A/B 再下结论**（本次差点把空目录误判成 rc.1 断点）；②浏览器验收用仓库自带的 Playwright 驱动系统 Chrome（`chromium.launch({ channel: 'chrome' })`，免下载浏览器），UI 在 shadow DOM 里，查询要递归穿 `shadowRoot`。
- **宿主 `0.3.0-rc.2` 零适配（2026-12-15，issue #158）**：变更清单四条（Computer Use 可在插件页的「内置插件配置」里开启、CUA 辅助程序补签名、旧 profile 弃用 `agents` 配置兼容、会话面板展开修复）都不在本插件依赖面。逐包比对 59 个 pin（新旧 tarball 各拉一份）：643 个 `.d.ts` 去注释 / 版本串后 **token 级全等**（仅 `dsh-app-boot` 新增 `migrate-cua.d.ts`，另 3 个文件只改注释里的文档路径）；运行时只有 `dsh-app-boot/lib/index.js` 真变了（CUA 迁移 + 旧 profile 兼容，本插件不 import 它），其余差异只有构建版本串 / 注释 / sourcemap。重锁后 `tsc -b` 零错误、干净重建产物与 alpha.27 **逐字节相同**（纯元数据发布，矩阵 44 → 45）；真机 rc.1（3095）↔ rc.2（3098）同数据 A/B：`usage-stats` 去掉 `updatedAt` / `pluginVersion` 后逐字段相同、16 次端点请求状态码相同、默认与左侧主面板两种展示位置的 8 Tab / `⌘⇧D` / `/usage` 探针相同。**教训**：tarball 对比脚本的基线侧必须**显式写版本号**——此前脚本从 package.json 读 pinned 且 key 写错，基线悄悄落到 `0.0.1-rc.1`，diff 看着满屏 API 变化（实际是几个代际的差）；**对比前先核两侧 `package.json` 的 `version`**。判定「类型是否真变」用 token 级比对（去注释、归一版本串），按行 diff 会把重排 / 注释改动算成变化。`pricing/refresh` 的 e2e 合同依赖上游价目实时拉取，上游抖动时（实测 1.7 ~ 38 秒）会超过 Playwright 5 秒默认超时——先直连量一次延迟再下结论。
- **宿主 `0.3.0-rc.3` / `0.3.0-rc.4` 零适配（2026-12-18，issue #160）**：rc.3 的变更清单五条（默认启用 CUA 插件并优化引导、CUA 投屏虚拟指针、修复聊天模式启用插件时多带工具、macOS / Windows 的 CUA 修复），rc.4 只有一条（Bash 工具可省略 `description`），都不在本插件依赖面。逐包比对 59 个 pin（rc.2 / rc.3 / rc.4 三版 tarball、逐个核对包内 `version`）：653 个 `.d.ts` 去注释 / 版本串后两两 **token 级全等**（1959 次比对，零增删）；运行时只有 rc.3 的 `dsh-api-remotes/lib/client.js` 真变了（纯新增两条 `userQuestions` RPC，声明未变，本插件不调用）。**这轮 cordis 一族跟着动了**：宿主依赖区间从 `~4.2.0` / `~1.2.0` / `~3.20.0` 升到 `~4.2.1` / `~1.2.1` / `~3.20.1`——devDependencies 的 cordis 系 pin 要对齐**宿主实际解析到的版本**（看隔离环境 `node_modules` 里各包的 `package.json`，别只对齐 `dsh-*`）。重锁后 `tsc -b` 零错误，`lib/index.js` 逐字节同 alpha.29。**在别的检出路径下构建，`lib/client.js` 会只差 CSS Module 类名哈希**（哈希由构建时的绝对路径决定：同长度、不同内容）——声明版提交前在主仓路径重建，或比对时先归一哈希，别把 worktree 里的 `lib/client.js` 提交进去。真机 rc.2（3098）/ rc.3（3101）/ rc.4（3102）同数据三方 A/B：13 条端点状态码相同、响应去掉启动时刻戳后逐字段相同、8 Tab 的文本量与元素数逐 Tab 相同、左侧主面板成对注册一致。**教训**：批量装宿主时版本串别手拼（`0.3.0-rc3` 不是 `0.3.0-rc.3`，npm 报 notarget 而后台命令仍以 0 退出）——装完必须回读 `node_modules/@deepseek-ai/dsh/package.json` 的 `version`。
- **宿主 `0.3.0-rc.5` 零适配（2026-12-23）**：release notes 两条（pwsh 工具支持省略 `description` + 前台命令超时转后台的状态显示）都不在本插件依赖面。逐包比对 59 个 pin（rc.4 / rc.5 两版 tarball、逐个核对包内 `version`）：653 个 `.d.ts` 去注释 / 版本串后 token 级全等（零增删）；运行时只有 `dsh-client-ui-sidebar/lib/client.js` 的构建版本串（`rc.4-63fc956` → `rc.5-2166715`）。devDependencies 59 个 `dsh-*` pin 对齐 `0.3.0-rc.5`（`dsh-invariants` 仍 `0.2.0-rc.2`）；重锁后锁文件 3699 行不增不减、仅 integrity 随版本变化；`tsc -b` 零错误，重建产物与 `1.8.3-alpha.32` 逐字节相同（本版不提交 lib）。真机（宿主 `0.3.0-rc.5`，端口 3104）：`pluginVersion` = `1.8.17`，13 条端点状态码正确；与宿主 `0.3.0-rc.3` 同数据 A/B，`usage-stats` 去掉 `updatedAt` 后逐字段相同。矩阵 47 → 48 项。
- **样式表必须随插件热替换更新（2026-12-18，issue #161）**：宿主插件管理器的「更新」默认是热替换——`client-hmr` 每 500ms stat 轮询每个 client bundle，文件一变就推 `rebuilt` 帧，页面在**同一份 document** 里卸载旧 React 树、重新执行新工厂；0.3.0 起 loader 不再清理插件自注入的 `<style>`（渲染器的 `DocumentStyles` 只管宿主自己经 `meta().stylesheets` 发出的样式表），旧标签就留在 `<head>`。而 `scripts/clientBundle.ts` 生成的注入代码此前是「已有同名标签就跳过」，CSS Module 的类名哈希又只由构建路径决定、与内容无关——新标记被**上一版的样式表**静默套上，版本间改过的每条规则都缺失。报告者（Windows，正式通道）从 ≤1.8.12 热更新到 1.8.15：旧样式表里没有 #146 的 `.dashboardModal.dashboardModal` 宽度规则，弹窗退回宿主默认的 380px，截图与 #146 一模一样——**同一个画面两个根因，先问「是不是刚点过更新」**。修法：注入代码抽成 `cssModuleInitSource`（`scripts/clientBundle.ts`），同名标签已存在时**内容不同才原地写回**（同一个节点、不挪位置——#146 的胜负取决于 `<head>` 顺序）；`tests/issue-161-hot-reload-css.spec.ts` **执行生成出来的代码**钉死 8 条契约（变异验证：去掉原地写回那一行 → 4 条变红）；lint **守卫 17「样式表随热替换更新」**守结构（`load` 钩子必须经由它生成、不得回退成「存在即跳过」、行为测试在场）。与 monorepo 预置同步时**别把这处覆盖回去**（上游 `packages/client/tsdown.client.ts` 仍是跳过式）。**真机验法**：隔离宿主里让 profile 的插件目录指向 npm 上的旧版包（`npm pack` 解包），页面起来后把 `lib/client.js` 换成新版——宿主自己会推 `rebuilt`；判据三件套：旧触发卡 DOM 已断开（新代码在跑）、`style[data-plugin-css]` 是否仍是同一批节点且内容哈希不变（= 复现）、弹窗宽度。修复版应当是同一批节点、内容哈希改变、弹窗 760px，且**不重启就能从已变形的状态恢复**。页脚的版本号来自 node 半边（`pluginVersion`），只换 client bundle 时它不变，别拿它判断替换是否生效。
- **读不了的会话不关提醒（2026-12-19，`1.8.16` 发版前复核抓到）**：仪表盘改版把 `unreadableSessions` 并进了「读数不可信」的判定（`incomplete`），而它同时是预算分档提醒、按模型预算提醒的闸门，并把余额提醒里的日均消耗置 0——只要有一个读不了的会话，这两类系统通知就再也不弹、余额不足通知里的「约可撑 N 天」变成「—」。极老 v0 会话被宿主拒读后这个计数**长期存在**（issue #84 的报告者有 2353 个）。可读部分的费用是**下界**，按下界提醒只会偏晚、不会误报，1.8.15 及之前一直照常提醒。现在 `incomplete = usage.stale`（只认「读数过期」：取数失败后保留上一次读数 / 回落下发），`tests/unreadable-alerts.client.spec.tsx` 用 0 / 3 两个计数钉住三类提醒（对照组与实验组同一份用例）。**新增任何「数据不完整就先别做 X」的闸门时先问：这个「不完整」是暂时的，还是会长期存在？会长期存在的条件不能当闸门。**
- **仪表盘改版的取数契约（2026-12-19，`1.8.16`）**：四路数据（统计 / 余额 / 订阅额度 / 中转站额度）各走一个 `useReading` 闸门（`src/client/api/use-billing-data.ts`）——同一端点同时只有一个在途请求，被取代的请求不得回写（取消信号覆盖到响应体读完，`src/client/api/http.ts`）；失败时保留上一次成功读数并标 `stale`（界面写「上次成功 HH:MM」+ 重试），统计文档的 `updatedAt` 比已有读数旧就不覆盖新读数；服务端的 `staleSnapshot` / `sessionListError` 也映射成 `stale`。响应形状先校验再使用（`loadUsageStats` / `loadLiveStats` / `loadSessionUsage` / `requestPricing`）：统计文档不过 → 整页错误态并给原因，价目文档不过 → 状态 `failed` 且**不应用目录**（费率页提示「无法更新费率」并保留已有费率），性能块单独校验、有问题只丢这一块。**这些校验单测盖不全**——构造不出来的真实形状才是风险，验法见下一条。
- **客户端新增严格校验时必须拿真实数据过（2026-12-19）**：校验一旦误拒合法文档，用户看到的就是整页「统计文档字段异常」或空费率表，而单测用的都是自己构造的文档。验法：起多个隔离宿主（不同代际的 home 副本，再加一个断网的——给宿主进程 `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost`，上游价目拉不到就走内置目录），把各端点的响应各存一份，用临时 vitest 用例把 `fetch` 换成读本地文件，喂给客户端的加载函数（`loadUsageStats` / `loadSessionUsage` / `fetchBalanceDoc` / `fetchSubscriptions` / `fetchRelayQuotas` / `loadLivePricing`）并断言全部被接受；逐会话切片另抽十几个会话。`1.8.16` 发版前这样过了六套 home（rc.4 / rc.2 两个代际、最老的 alpha.3 数据、宿主 `0.2.2-rc.2`、内置价目）。隔离 home 里多数没有性能样本（文档不带 `perf`），性能分支要按 `aggregate.ts` 的线上形状另造一份来验。**先确认用例本身在已知好数据上成立，再下结论。**
- **「今日」按聚合宿主的时区切日（2026-12-19）**：`byDay` 的日期键属于**聚合宿主**的时区（统计文档带 `timezone`），日历运算一律用 `billingDay(stats.timezone)` / `shiftDay` / `calendarDays`（`src/client/domain/period.ts`），不要用浏览器本地日期去算「今天」「近 7 天」——浏览器远程访问另一台机器上的宿主时两者不是一天。宿主没给时区名（或浏览器的 ICU 不认识）时回落到偏移量、再回落到本地。`localDayStamp()` 只用于把绝对时刻（最后活跃、额度重置时间）按浏览器本地时间显示，以及纯本地的偏好（公告按天关闭）。
- **DSH Community Market 目录（Path A）**：`catalog/catalog-source.json` + `catalog/v1/plugins.json`，由 `.github/workflows/pages.yml` 发到 GitHub Pages；本地/CI 用 `node scripts/check-catalog.mjs` 校验（strict schema：多余字段会让整个来源被市场拒收）。发布时序：**先 npm publish 精确版本，再并入 main 触发 Pages**——目录指向未发布版本时市场安装会 fail-closed（预期行为）。
