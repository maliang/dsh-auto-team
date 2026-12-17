# AGENTS.md — 团队协作守则与文档索引（dsh-auto-team 产品线）

> 任何新加入本产品的 Agent（团队成员）必须先通读本文件，再按 §2 文档索引读取相关文档与任务卡片，不要自行全量探索项目。
> 维护者：团队本身 + TeamFlow 研发流水线（TeamFlow 仅维护文末 <!-- teamflow --> 托管区，其余内容为团队资产，不得改写）。

## 1. 产品是什么

- 产品：一个让当前 DeepSeek Harness 会话变成"队长"的插件：自动选角、把目标拆成有依赖的任务、并行派发可续聊的子 Agent、直连消息协调、实时活动面板 + 质量门禁；角色/模型/共享记忆均可由用户管理，记忆以 MD 管理（公共 + 项目双轨），并可在输入框左下方工具栏一键启用/停用。
- 产品根：仓库根 `dsh-auto-team/`（本产品即单个 npm 包，**没有** `products/<product>/` 这一层；本文档中的相对路径都相对仓库根）
- 当前版本：以 `package.json#version` 为唯一来源（此处不写死版本号，发布时只改 `package.json`）

## 2. 文档索引（按职责）

| 职责 | 位置 | 说明 |
|---|---|---|
| 产品入口 | README.md | 安装/使用/开发命令速览 |
| 产品入口（英文） | README.en.md | 与 README.md 结构、命令、图片引用一一对应的完整英译（改中文版时同步改） |
| 任务产物 | docs/teamflow/<yyyyMMdd-rN-slug>/ | 每个需求一个自包含任务夹：PRD/设计/技术方案/QA 报告/验收报告（按日期倒序即迭代史） |
| 架构总览 | docs/teamflow/architecture/ARCHITECTURE.md | 技术栈权衡、模块契约、目录树、构建/测试/CI、**未完成清单** |
| 架构参考 | docs/teamflow/architecture/SUPER-AGENT-MAPPING.md | Super-agent（DeepSeek 原型仓）→ 本插件的映射：能搬 / 需改造 / 不搬 + 分期 + 证据索引 |
| 宿主事实 | docs/teamflow/architecture/HOST-EVENTS.md | 宿主事件目录、emit/waterfall 取舍、`ToolExecution` 形状、inspect 的正确调用姿势（**查事件先读它，别自己调 inspect**） |
| UI 槽位 | docs/teamflow/architecture/UI-SLOTS.md | client 侧 106 个 slot 里我们要用的那些（输入框 dock / 会话头按钮 / 右栏页签 / 设置页）逐字摘录 + 右栏页签三步注册 + 三个只有真机才知道的坑（**挂 UI 前先读它，别临场调 client inspect**） |
| 真机验证 | docs/teamflow/architecture/REAL-HOST-VERIFY.md | 第二宿主（克隆 profile + 端口 51890）启动命令、cookie 取页面、无头浏览器抓控制台、cordis `inject` 语义（**只许主 agent 跑；已开场即读它，别临场猜命令**） |
| 产品记忆 | docs/teamflow/memory.md | 团队约定/技术栈/已知待办（低频更新） |
| 运行日志 | logs/teamflow/<runId>/ → $DSH_HOME/teamflow/<workspace>/logs/<runId>/ | 只放**要留存**的东西（一次性检查脚本 scripts/、不可重跑的命令载荷 captures.json、结论笔记 .md）——**不制造命令输出 dump**；run 期间在项目内暂存，run 结束由 host 归档到 $DSH_HOME 并从项目删除 |

## 3. 团队角色与标准流程

**角色**：产品经理 / UI/UX 设计师 / 架构师 / 高级全栈工程师 / QA 测试工程师。

**标准流程**：需求 → PRD →（UI 改造时）UI/UX 设计 →（新项目时）架构规划 → 技术方案 → 并行开发 → QA 测试 → 产品验收。

**产出物落盘约定**：每个需求的所有产物写入该需求的任务夹 docs/teamflow/<任务夹>/（夹名与路径由 TeamFlow 指定）；ARCHITECTURE.md 与 memory.md 是产品级长期文档。**除实际产品代码改造与 AGENTS.md 托管区外，TeamFlow 只在 docs/teamflow/ 与 logs/teamflow/ 下写文件，绝不写入宿主 docs/<职责>/ 或项目根**。

**完成度自查**：每个环节交付前对照职责清单自查，未完成不得流转；架构师对新项目必须实际初始化脚手架文件与 AGENTS.md 草稿。

## 4. 工程约定

**代码形态**
- 单包双产物：宿主 `lib/index.js`（ESM, node22）、client `lib/client.js`（CJS + `__ModuleLoader__` 套壳）。**`lib/` 必须入库**（profile 安装源就是它），`.gitignore` 不忽略 `lib/`。
- 目录分层与依赖方向铁律：`src/shared`（纯类型） ← 被 `src/host` 与 `src/client` 引用；**host 与 client 之间零直接 import**，只通过 `GET/POST /api/auto-team` 通信。
- 宿主 API 只允许在 `src/host/adapters.ts` 里出现；其余模块不得直接碰 `ctx.*`。宿主形状变动时只改这一个文件。

**可编译 / 可测的关键约定**
- 所有本地 import 必须带显式 `.ts` 扩展名（为了 `node --test` 直接跑 TS 源 + `allowImportingTsExtensions`）。
- 纯逻辑模块（`plan/graph.ts`、`plan/plan.ts`、`memory/inject.ts`、`roles/builtin.ts`、`memory/repo.ts`）**不许 import 宿主或本地非纯模块** —— 这是它们能被单测的前提。
- `tsconfig` 的 `jsx` 必须是 classic `"react"`：client 产物的 `require` 由宿主提供，只保证解析 `react`，不保证 `react/jsx-runtime`。
- client 产物必须保留 `if (typeof window !== "undefined" && window.__ModuleLoader__)` 守卫（否则 `node --input-type=module -e "await import('./lib/client.js')"` 会因 `window is not defined` 失败）。
- `cordis.patch.yml` 的 `name` 必须是包根名 `dsh-auto-team`；写子路径会让宿主的 clientModules 扫描跳过本插件（症状：工具在、面板永远不出现）。
- 前端样式只用宿主 token；**字号写 `font: var(--dsw-font-xs-13, …)`，不许写 `font-size: var(...)`**（该 token 是 font 简写复合值，写 font-size 是无效声明且静默继承父级字号）。
- 前端读接口必须解构 `{data,error}` 包装（本项目历史高频 bug 族：整包赋值导致界面"点了没反应"）。

**验证命令（提交前必须全绿）**
```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # node --test test/*.test.ts（当前 1902 例：1900 通过 + 2 例缺省 skip 的真机可选钩子）
pnpm build       # 双产物
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run   # 必须含 lib/index.js / lib/client.js / cordis.patch.yml
```

**探针脚本的可重跑前提**
- `logs/teamflow/<runId>/scripts/*.mjs` 里的探针一律用 `new URL('../../../../', import.meta.url)` 锚定**仓库根**。run 结束后 host 会把 `logs/` 归档到 `$DSH_HOME/teamflow/<workspace>/logs/<runId>/`；从归档位置直接 `node` 跑这些脚本，相对根会解析成 `~/.dsh/teamflow/` → 报 `依赖模块未落盘 / ERR_MODULE_NOT_FOUND`，**看起来像交付坏了，其实只是位置变了**（r4 验收复核时实测：归档位置 9 个探针 6 个红）。要复跑必须先 `cp -r` 回 `<repo>/logs/teamflow/<runId>/scripts/`，跑完删掉（`logs/teamflow/` 已在 `.gitignore`）。报告任何「探针红」之前，先确认脚本是不是从归档位置跑的。

**探针/单测里的宿主桩要跟着契约走**
- `ctx.get` 现在是可选服务的唯一读取口（`optionalService` 与 r6 新增的 `readServiceQuietly` 都走它）。**手工写的 fake ctx 必须提供 `get`**，否则 `registerHttpRoutes` 拿不到 `webServer`、一条路由都不注册，探针会红在「`routes[0]` undefined」这种与实现无关的地方（r6 复核时 `qa-reverify-probe.mjs` 就是这么假红的，补 `get` 后 9/9）。
- 同理，断言「`ctx.get` 只出现 1 处」这类**计数式**断言会随受控读取口增加而过期；应断言「只出现在 adapters.ts 且总数 ≤ N」，把不变量说清楚，而不是锁死数字。

**与宿主联调的常识**

- **加服务进 `inject` 之前先看 `ctx.<service>` 的访问面**：cordis 的 `inject` 是「服务名 → 配置」的普通 map，数组形式等于全 required；对象形式 `{required, optional}` 不被支持（宿主会把这两个单词当服务名，报 `pending (waiting for services: required, optional)`）。可选服务**只能**用 `ctx.get("<name>")` 读。真实宿主里漏声明的后果不是功能降级，而是整条 entry 不激活：`dsh: warning: 1 entry did not activate` + `cannot get property "<service>" without inject`（r6 前实测，插件在真机上从未激活过）。
- **`sidebar.right.pane.tab` 是 keyed slot，`conversation.composer.dock` 不是**：keyed slot 的注册必须带 `key`（同机样本 `dsh-better-sidebar` 用 `{ name, key, inject }`），缺了会抛 `Uncaught Error: keyed slot "..." requires options.key`，表现是「构建全绿、页签永不出现」。**这类错误只有真机能抓，mock slots 测不出来。**
- 本机 `dsh` 不在 PATH：安装走 `cd ~/.dsh/profiles/desktop && pnpm add file:<repo>`，并同步 `dsh.profile.bundles`；安装只能由主 agent 执行。
- 宿主实际 API 形状（工具定义、prompt section、route、`spawnTeammate` 返回值、`resolveCallConfig`）**尚未全部核实**，见 ARCHITECTURE §8.2；任何"已验证"声明必须附命令与返回值，不得凭记忆断言。
- **`cordis_inspect_query` 的 `input` 必须是对象**（主 agent 2026-11-01 实测）：列全部用 `input: {}`；查单个事件/服务用 `input: {"event": "<name>"}` / `input: {"service": "<name>"}`。传字符串、数组或省略成非对象时会返回 `rejected input: "input" must be an object`——**这是调用姿势错误，不是环境不可用**，不要把阶段判成 env-unavailable 然后反复重试（已有**三轮**因此烧穿阶段 token 预算：r1 scaffold、r4 tech、r5 dev-T5，累计约 700k 新增 token）。
- **client 侧 inspect 同理**（`platform: "client"` 的 `Service`/`Event`/`Builtin`/`Slots`/`Theme`）：`input` 同样必须是对象。r6 QA 用 `Slots.listSubTree` 不带对象 `input` 又报同一条错，把整个阶段判成 env-unavailable——**第四次同坑**（第五次是 r7 的 PRD 阶段，同一条报错又烧了 212k）。看到 `rejected input: "input" must be an object` 一律先改姿势；**更好的是根本不要为 UI 槽位去调它**：`docs/teamflow/architecture/UI-SLOTS.md` 已经把 106 个槽位里要用的部分逐字摘录（kind/scope/replaceRisk/注册字段/右栏页签三步注册）。
- **右栏页签要两步，不是一步**：`sidebar.right.pane.tab`（body）与 `.title` 只是**挂载点**；要让页签真的出现，还必须把 tab 类型注册进 `sidebarRightTabs` 服务（同机样本 `dsh-plugin-teamflow`：先 `ctx.get("sidebarRightTabs")` 再 `tabs.register({ id, ... })`，`id` 与 keyed key 复用同一个值）。只注册挂载点的症状是「构建全绿、控制台不报错、页签永不出现」，r6 QA-02 实测确认（`grep -r sidebarRightTabs src` = 0 命中）。
- **查宿主事件先去读 `docs/teamflow/architecture/HOST-EVENTS.md`**（已核实的 76 条事件目录、emit/waterfall 取舍、`ToolExecution` 形状、作用域规则）。那里没有你需要的，再按上一节的姿势调 `cordis_inspect_query`；**一次调用取不到就换姿势或读源码 `/tmp/dsh-src/`，不要用同一形状重试**。
- **自己注册的工具第二参是 `ToolRunContext`，会话 id 只在 `exec.agent.id`**（没有 `sessionId`/`session`）；常驻提示词段落拿到的是 `AssembleContext`（也没有 session id），**因此段落里不许断言「当前会话是否已启用」**。两条都是 r11 的真机事故：工具永远查 `'current'` 而面板记在真实会话上 → 「开关打开了但自动团队从不干活」。详见 HOST-EVENTS §3.1/§3.2。
- **观测工具调用要订阅 `tools/result`，不要订阅 `tools/execute`**：`tools/result` 是 `emit`（签名 `(exec: Readonly<ToolExecution>, result)`，监听器异常会被隔离），`tools/execute` 是 `waterfall`（必须 `next()`，漏调就吞掉工具执行、改错信号会破坏取消链）。宿主文档原文：`tools/result` 的 scope 过滤 **keyed by `exec.agent`**——在 `agent.ctx` 上注册的监听器**只收到该 agent 的调用**，`src/host/adapters.ts` 的 `agentContextOf(agent)` 可直接复用，不必按 id 过滤、不必装全局监听。
- `exec` 形状（宿主 `ToolExecutionInput` + `rootCallId` + `token`）：`callId` / `rootCallId?` / `name` / `schema?` / `arguments` / `agent?: Agent { readonly id: SessionId }` / `parent?: ToolExecutionToken` / `signal`。嵌套子调用 `parent` 非空、`agent` 仍指向所属成员。
- **`webServer` 在插件 `apply` 时刻往往还没激活**（r6 真机实测）：`ctx.get('webServer')` 返回 `undefined`，此时「拿不到就 return」会让面板路由一条都不注册，前端所有请求 `HTTP 404 not found`，而宿主日志里**没有任何告警**（logger 早期也未接上）。正确姿势是两级：先试一次立即注册，拿不到就 `ctx.inject(['webServer'], cb)` 等它就绪再注册（`src/host/adapters.ts` 的 `registerHttpRoutes` 已是此实现，`readServiceQuietly` 是配套的静默读法）。**不要**把 `webServer` 硬写进 entry 的 `inject`——那会让非 web 宿主整条 entry 不激活（`cannot get property … without inject` 的另一面）。自检命令：起一个克隆 profile 的宿主后 `curl -b <cookie> 'http://127.0.0.1:<port>/api/auto-team/snapshot?sessionId=x'`，返回 200 且带 `roles` 才算过。
<!-- teamflow:begin -->
## TeamFlow 托管区（本块由 TeamFlow 自动维护，团队请勿手改）

- 团队文档根：docs/teamflow/（每需求一个任务夹 + memory.md + architecture/）
- 运行日志：logs/teamflow/<runId>/（run 期间的项目内暂存；run 结束由 host 归档到 $DSH_HOME/teamflow/<workspace>/logs/<runId>/，项目内不留存）
- 需求/任务/缺陷 backlog：持久化镜像位于 $DSH_HOME/teamflow/<workspace>/（按工作区/项目隔离）
- 规则：TeamFlow 只维护本块、docs/teamflow/ 与 logs/teamflow/；本文件其余内容为团队资产。
<!-- teamflow:end -->

## 5. 变更记录

- 2026-10-30：创建本文件（TeamFlow 脚手架）。
- 2026-11-23：面板功能补齐与 UI 规格统一（v0.2.18）。任务展开态恢复 r11 的取消/跳过/改验收三个动作（含改验收编辑器与二次确认）；任务页底部恢复写域占用、队长执行痕迹与「最近推进」；成员页补「继续成员」（宿主 `resume`）；正常收口不再显示成「已终止」而是「已完成」（新增 `RunStageKey.completed`，快照补 `terminationReason`）；设置页补步数提醒阈值（0 = 关闭），client 侧取值域/缺省值收敛为单一真值并与宿主逐项比对；暂停请求在飞时禁用按钮，暂停/确认被拒的原因在 `[data-error]` 与确认弹窗内可读；历史 run 不再显示团队暂停入口/暂停态；左栏记忆读取加序号防串台、抽屉失败不再永远「读取中」；清掉 77 个无 DOM 宿主的 CSS 钩子并加 `test/r62-ui-hygiene.test.ts` 守卫（样式钩子必须真实存在）。验证：typecheck / 1497 tests / 双产物 import / pack 全绿。
- 2026-11-23：修派发阶段成员名冲突（v0.2.19）。成员名身份哈希纳入 `runId`（`memberNameFor(task, runId)`：同 run 恒定、跨 run 不同，根因是宿主成员名全局登记而 `t1` 每个 run 重复）；`allocateMemberNames` 仍按 run 内一次性分配，新增 spawn「已被占用」同轮换 `-2/-3…` 重试（`NAME_COLLISION_RETRY_MAX=24`，跳过本轮已分配名与其他任务本名），成功才写 binding，序号耗尽才报 `MEMBER_NAME_COLLISION`；非占名失败不重试。验证：typecheck / 1504 tests / 双产物 import / pack 全绿。
- 2026-11-23：修「任务卡暂停后再恢复有时没反应」（v0.2.20）。① `shouldAutoDispatch` 只把**团队级** `state.pause` 当全局闸，任务级 `paused` 不再冻结整个 run 的自动派发；② `onRunChanged` 在用户动作落盘后 `autoDispatcher.reset`，解除「连续失败 3 次」退避（否则暂停/继续后 kick 仍被 stalled 挡掉）；③ 面板 store 增加快照 epoch 与动作序号：点击前发出的轮询响应、以及连点动作时先发后到的旧快照，都不许覆盖较新的动作结果；④ 任务动作的在飞态从单个 id 改为逐任务集合，操作 A 卡时 B 卡不再被静默吞掉。验证：typecheck / 1507 tests / 双产物 import / pack 全绿。
- 2026-11-23：优化内置角色提示词与内置技能内容（v0.2.21）。11 个内置角色 prompt/duty 与 12 条内置技能正文按「目标 → 做法 → 交付前自检」重写，统一了回执/证据/失败路径/窄宽/幂等等口径，去掉过期或与产品实现矛盾的建议。升级迁移：`LEGACY_BUILTIN_HASHES` 识别未改过的旧出厂技能并整体升级；`LEGACY_BUILTIN_ROLE_HASHES` 逐字段升级未改过的 prompt/duty；`ROLES_SCHEMA_VERSION` 3→4，schema<3 才 backfill（避免复活用户清空的 prompt）。验证：typecheck / 1510 tests / 双产物 import / pack 全绿；对真实 `~/.dsh/auto-team` 副本 dry-run：11 个角色全部升级、0 条内置技能被误判为 modified。
- 2026-11-23：修「任务已自检完但等回执时，队长连续需求修订后永远等不到回执」（v0.2.22）。① `autoReceipt` 幂等键从 `(run,task,attempts)` 扩为含 `revisedAt` 与 `calls`：需求修订改验收、成员被消息/修订拉起继续干活、返工都会开启新一轮代跑；PAUSED 拒绝会清键，恢复后允许重试。② watcher 兜底：`onDispatchTick` 每 1.5s 扫已落盘 `silentFinish` 且成员已停的 running 任务，补走 `bridge.act("receipt")`（事件丢失/重启前就 idle 也能代跑）。③ `revise` 成功送达修订消息、`message` 成功送达直达消息后，清掉该任务的 `silentFinish`（成员会被拉起，旧「没人干了」事实失效）；发送失败保留。④ watcher 在成员产生新推进（`progress.at > silentFinish.at`）时清 `silentFinish`；仅 alive 不清，避免把真正的待回执抹掉。验证：typecheck / 1513 tests / 双产物 import / pack 全绿。
- 2026-11-26：修「多个任务卡只有第一张在跑、其余不并行」（v0.2.23）。① 新计划未显式给 `maxConcurrent` 时跟随设置页并发上限（旧实现写死 3，用户设置 6 也不生效；显式值仍优先）；宿主未声明并发字段时按设置页生效（host 显式更小才夹）；`hostConcurrency` 的 `clamped` 改为「实际 < 用户设置」即 true，面板能解释 6→3。② 宿主 `active child limit` 类 spawn 失败降级为 `CONCURRENCY_FULL` skip，不再写 `errors`/累计退避（旧实现会因此 3 次后永久停手，第一张卡在跑、后续 pending 再也不动）；本批首个撞上限后停止继续 spawn，下一 tick 补位。③ 自动派发连续失败改为**30s 冷却后自动重试**（不再永久 stall 等人工 reset）。④ 成员名占用识别补 `already used` / `已使用` / `重复` 等真实宿主文案。验证：typecheck / 1517 tests / 双产物 import / pack 全绿。
- 2026-11-27：返工流程化，杜绝「静默 rework」（v0.2.24）。① 返工派发改用专用卡：第 n/m 次、上次门禁命令与退出码、证据尾部前 1200 字符（超长写明原文长度）、人工打回理由逐条、验收命令原文、「只改失败的部分」；② 投递闸门：`sendMessage` 抛错与 `ok:false` 都算未送达 → 任务保持原状态、写 `lastDispatchError`、记一条幂等 captain→user、下轮重试，只有送达成功才翻 running；③ 返工用尽转 `failed` 时补幂等用户账本（含次数与建议）；④ `sweepOrphanRework` 兜底孤儿返工（成员已死/绑定退休 → 退役死绑定并交派发；计划已收口 → 一条幂等提示），并把 `rework` 纳入 watcher 的 active 判定（否则只剩 rework 的 run 连对账循环都进不去）；⑤ `auto_team_status` 新增 `reworkTasks`（无则缺席）；⑥ 派发侧返工上限跟随 `settings.maxAttempts`（缺省/非法回落常量），`skipText` 补 `DELIVERY_FAILED` 人话；⑦ 面板消费 `lastDispatchError` 与返工次数，三态（投递失败/返工第 n 次/已转人工）单一来源。验证：typecheck / 1549 tests / 双产物 import / pack 全绿。
- 2026-12-07：blocked/cancelled 语义与完成态（v0.2.25）。① `blocked` 定义收紧为「等待具体上游」：修订作废上游后，下游不再被旧快照覆盖回 blocked（`src/host/bridge.ts` 下游循环改读修订后状态、已决任务一律跳过）；② 新增 `settleUnreachable`（`src/host/plan/graph.ts`）级联终结：未满足依赖全为 cancelled/failed 的任务（候选含 blocked/pending/ready，`waiting` 写域等待不在此列）改 cancelled + `cancelledBy='upstream'`，不动点迭代；③ `progressOf` 的 `total` 排除 cancelled/skipped、单列 `cancelled`（取消不再计入待完成总数）；④ `allSettled` 前先级联、`reconcileStalePlans`/`repairClosedRuns` 也级联（历史卡死的 run 启动即自愈，幂等零重写）；⑤ 面板按新口径显示（`已完成 · d/t · 取消 n`、全取消时 `已结清 · 全部取消（n）`，blocked 显示「等待 <上游>/等待原因」），客户端 `runProgressOf` 与宿主同口径并有 `progressParityGaps` 断言；⑥ 门禁悬空自愈：`gate` 状态且已有 exit 0/非 0 证据却无人推进时，watcher 对账复用 `applyReceipt` 幂等收尾（`messageId=stuck-gate:<taskId>:<attempts>` 作幂等表，终态/暂停 run 不推进）。验证：typecheck / 1579 tests / 双产物 import / pack 全绿。
- 2026-12-08：修「设置里内置角色的默认模型保存无效、重开丢失」（v0.2.26）。① 根因：`bridge.preflightGate` 按**会话**判「是否启用」，而设置页座位是 root 作用域、只能发 `sessionId: 'current'`，该键在启用状态表里永不存在 → 设置页全部写动作被判 `NOT_ENABLED`、磁盘一字不改（实测 11 个角色文件 `updatedAt` 全是播种时间、无 `model` 键）。修法：`CONFIG_ACTIONS`（toggle/saveRole/deleteRole/restoreDefaultRoles/saveSettings）免于启用闸门 —— 全局单份配置与运行时惰性无关；记忆写入与推进类动作仍按会话判，agent 侧 `auto_team_role` 自带启用闸门不受影响。② 角色卡原来无条件提示「已提交「…」」掩盖失败 → 改为 await 真实结果，拒绝原因落到该卡 `[data-role-error]`，成功才提示。③ 技能库五个写入口（保存/删除/恢复内置/导入系统技能/弹层恢复出厂）原来先乐观改本地列表再发请求 → 新增 `applySkillMutation(send, apply)` 唯一成功门，失败时界面与磁盘都不动。④ 「一键恢复默认角色」文案补「已设置的默认模型会一并清除，恢复后回到「跟随会话默认」」；对话框在飞期间保持打开、按钮禁用、失败留在原地并显示原因（成功才关窗）。⑤ `test/r65-blocked-semantics.test.ts` 不再依赖用户实盘 run（内联合成夹具 + `R65_REAL_RUN` 可选钩子）。验证：typecheck / 1592 tests（1591 通过 + 1 条真机可选钩子缺省 skip）/ 双产物 import / pack 全绿；独立复核含 6 个变异自检与隔离克隆宿主 API 复跑（真实 `~/.dsh/auto-team` 337 文件校验和未变）。另把「隔离宿主必须同时设 `HOME` 与 `DSH_HOME`」写进 REAL-HOST-VERIFY §3.1（只设 `HOME` 仍解析真实 `~/.dsh`）。
- 2026-12-16：r70 加固 + r71 时间线四问题与大白话总结 + r72 三机制 + r74 任务列表过滤（v0.3.0，minor）。① r70：宿主 0.3 兼容（`ctx.root` 去依赖、React 19 client 契约、Node/dsh `engines` 声明）、收口清理与性能/token 审计项落实、流程时间线按 05 设计改造；② r71：时间线四问题修复（每节点角色名、同泳道按开始时间有序不重叠、边/箭头层级与 done 配色、长时/长空白断轴压缩），任务结束大白话总结落盘并在 library 投影与客户端渲染（取消/上游级联终态同样有总结，重复回执幂等）；③ r72：三振晋升（≥3 个不同日期失败才升 P0，同日去重、重放幂等）、红绿门禁 `requireRedProof`（缺红证/假红 exit 0 不能 `done`）、记忆约束回收（超期无测试降级/归档，手写 P0 保护）、`scripts/real-host-smoke.mjs` 真机 smoke（`--dry-run` 零副作用 / `--execute` 隔离宿主）；④ r74：任务列表只显示执行中任务，无执行中时只列 1 个最近完成（`evidence.at` 大者胜），cancelled/skipped 不出现，环进度与 done/total 仍按全量。验证：`pnpm typecheck` 退出 0 / `pnpm test` **1880 例（1878 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子）** / `pnpm build` / 双产物 import / `npm pack --dry-run` 9 文件全绿；`docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/04-qa-report.md`、`docs/teamflow/2026-12-16-r72-evolution-loop/02-qa-report.md`、`docs/teamflow/2026-12-16-r74-task-list-filter/02-qa-report.md` 与相关测试、脚本全部入库。
- 2026-12-16：R75 竖向阶段流程时间线（v0.3.1，patch）。流程画布由「横向时间轴 + 角色泳道」改为纵向阶段分组：阶段头（序号徽标 + 图标 + 阶段名 + ×N 数量徽标，N>1）→ 阶段内任务卡栈 → 相邻阶段间唯一竖向连接线 + 8×8 箭头（上一阶段 allDone 亮绿实线，否则中性虚线）；任务级依赖连线删除，收敛为卡片 `↑N` 徽标与上游 title/aria 摘要。① 布局单一真值：`src/client/viewmodel.ts` 的纯函数 `flowLayoutOf(flow, width)` 拥有阶段分组/排序/坐标/高度/连线几何，`src/client/views/FlowCanvas.tsx` 只量宽、渲染、派发点击；阶段按角色首次出现顺序自上而下，同阶段按列排布不重叠；高度随内容决定（取消固定 600px 画布、平移与复位）；`<240px` 按 240 画并横向滚动，`240–509px` 单列，`≥510px` 多列（每列 ≥240px）；② 卡片保留可见角色名前缀（r71 不回归）、任务标题单行截断、时长、状态胶囊、`↗`、上游摘要；阶段头/图例/空态/单阶段/全取消/无开始时间退化与键盘可达（原生 button、Tab 顺序=阶段→row-major、focus-visible 2px 轮廓）由测试锁定；`HistoryTab.tsx`/`TasksTab.tsx`/`LibraryPage.tsx` 三个挂载面契约不扩大（仍只传 `flow`、`onSelectTask`）；③ 新增 `test/r75-vertical-flow-layout.test.ts`（15 例）与 `test/r75-vertical-stage-flow.test.ts`（QA 独立验收 10 例），既有 flow 测试迁移到新契约、不删覆盖；QA 变异 M1–M5（阶段顺序反转/卡宽 +20px/`z-index: 3→1`/角色 hook 改名/`allDone` 写死 true）均被独立测试判红并已恢复；④ 文档：`docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md`、`02-qa-report.md`、`03-release-notes.md`（发布记录含回滚预案与灰度步骤）。验证：`pnpm typecheck` 退出 0 / `pnpm test` **1901 例（1899 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子）** / `pnpm build` 双产物 / 两产物 node import 退出 0 / `npm pack --dry-run` 9 文件含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` 全绿；`README.md`、`README.en.md` 版本与测试基线、`package.json` 版本号同批更新。
- 2026-12-17：R76 撤销 r74 任务列表过滤、恢复全量分组（v0.3.2，patch）。① `src/client/viewmodel.ts` 的 `taskOverviewOf` 恢复全量口径：`groups.open` = 全部非 done 任务（cancelled/skipped 留在未完成组、可见），`groups.done` = 全部 done 任务，均保持计划顺序；删除 `isOngoingTaskStatus` / `evidenceAtScoreOf` / `recentCompletedTaskOf` 与 r74 的「只留进行中 / 无进行中时只留最近一个 done」分支；环与 done/total 仍按全量 `runProgressOf` 口径（未改）；② `TaskTable.tsx` 组头恢复「未完成 · N」/「已完成 · N」，空组仍整组不渲染，组件不做二次过滤；③ **顶部任务卡口径不变**：`src/client/nav.ts:330 activeRunRowsOf` 仍只在有进行中任务时列出对应 run、全无进行中时只列最新一条 run（有独立测试锁定）；④ 测试迁移：`test/r74-task-list-filter.test.ts` → `test/r74-task-list-full.test.ts`，按全量期望重写 `test/r18-task-list.test.ts`、`test/task-overview.test.ts`、`test/r18-styles.test.ts`（保留 r70–r72 其它新增断言），新增独立 QA 验收 `test/r76-task-list-restore-qa.test.ts`（9 例，含把 r74 过滤注回应判红的变异自检）；⑤ 文档：`docs/teamflow/2026-12-17-r76-task-list-restore/02-qa-report.md`、`03-release-notes.md`、`docs/teamflow/2026-12-16-r74-task-list-filter/02-qa-report.md` 顶部标注该过滤已被 r76 撤销。验证：`pnpm typecheck` 退出 0 / `pnpm test` **1902 例（1900 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子）** / `pnpm build` 双产物 / 两产物 node import 退出 0 / `npm pack --dry-run` 9 文件含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` 全绿；`package.json` 版本号、`README.md`、`README.en.md` 顶部版本与测试基线同批更新。
