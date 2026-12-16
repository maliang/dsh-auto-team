# r70 性能与 token 消耗盘点（只读审计）

- 日期：2026-12-15
- 基线：`master` @ `45837f0`（v0.2.26，`git status --short` 空）
- 范围：只读审计，不改产品代码。所有数字都是本机用 node 脚本在**仓库源码**上实测；涉及真实 run 的测量在 `/tmp/at-perf-audit` 副本上做，未写真实 `~/.dsh/auto-team`。
- 复现脚本（临时文件，未入库）：`/tmp/at-measure1.mjs`（工具/提示词/记忆字符数）、`/tmp/at-measure2.mjs`（真实 run 副本上的 snapshot / status 体积与耗时）。
- 复跑：`cd <repo> && node /tmp/at-measure1.mjs`、`node /tmp/at-measure2.mjs`。
- token 换算：字符数是实数；token 只是估算。本报告统一先给字符数，再按 3.6 字符/token 粗估一次（中文为主的文本实际更密，1.6 字符/token 是上限一侧）。

## 0. 结论摘要（按收益/风险排序）

| 档位 | 编号 | 一句话 | 实测收益 | 主要风险 | 触碰文件 |
|---|---|---|---|---|---|
| **P0-1** | F-10 | `RunsStore.latestForSession` 先 `list()` 全量解析、再对每个 run `load()` 一遍 → 一次快照 = 702 次 load（每 2s 一次轮询） | 702→351 load/快照；152.4ms→约 76ms；active 时每分钟少 10,530 次 JSON 解析 | 无行为变化（只改读取路径）；需保持 createdAt 倒序 | `src/host/store.ts` 1 个 |
| **P0-2** | F-09 | watcher 1.5s tick 与 `scanAwaitingReceipts` 对 **350/351 个终态 run** 也逐个 `load()` 后才发现没活干 | 702→约 2 load/tick；总计 1755→约 1055 load/tick，≈5.1s CPU/分钟 | 旧版「终态 run 带残留任务」的脏数据不再被本轮对账处理（与产品「终态 run 不推进」一致，需单测锁定） | `src/host/team/watcher.ts` + `src/host/index.ts` 2 个 |
| **P0-3** | F-03 | 常驻系统提示词段 `auto-team` 的 `content()` **每次模型调用**都重算一次完整 `bridge.snapshot` + 读写盘扫描 | 每次模型调用省 152.4ms 同步阻塞 + 702 load + 4 文件记忆解析；段文案本身不变 | 缓存 TTL 内（≤1.5s）记忆预算/内联行可能滞后一拍 | `src/host/prompt.ts` 1 个（+单测） |
| P1 | F-01 | 9 个工具定义每次模型调用固定带 7,081 字符（含 schema 7,473） | 精简文案可省 1–2k 字符/模型调用/每个 agent | 改描述可能影响模型选工具与参数填充 | `src/host/tools.ts` |
| P1 | F-02 | 常驻「自动团队（队长视角）」段 1,829 字符，且成员会话里也存在 | 精简文案省数百字符/模型调用 | 文案是行为约束，改字有语义风险 | `src/host/prompt.ts` |
| P1 | F-04 | 成员派发卡 4,775–5,538 字符/次；其中记忆注入实测 2,462/2,500 字符、65 条被省略 | 每次 spawn 一个成员固定花 5k 左右首选提示；压缩模板或复用可降 2 成 | 改单会影响成员纪律遵从 | `src/host/team/member-prompt.ts` |
| P1 | F-05 | 快照 53,515 B/次，其中 `memory` 26,228 B（`omitted` 19,816 B = 37%），2s 轮询即 1.6 MB/分钟 | 瘦 `omitted` 或瘦 `messages` 可把快照降 30–45% | 要动面板契约与 client；not 行为升级 | `bridge.ts`(+client) |
| P1 | F-06 | `auto_team_status` 默认 compact 输出实测 13,266 B，`tasks` 占 9,294 B（70%）—— `acceptance`/`title` 全文无截断 | 截断 acceptance 可省约 5 KB/次返回（也进模型上下文） | 工具是模型唯一的任务契约来源，截断须带长度回退 | `src/host/tools.ts` |
| P1 | F-08 | `tools/result` 只记队长调用是自述，但 `handleTriggerEvent`（`agent/error`、`subagent/end`）对 `store.list()` 里**每个 run 再 load 一遍** | 每个成员退出事件 = 702 load；可按 summary 过滤掉 350 个终态 run | 偶发事件，收益取决于事件量 | `src/host/index.ts` |
| P2 | F-11 | `historyOf` 的 5s memo 以 `writeEpoch` 失效：任何一次 save 后下一帧快照重新全量 list（351 load）+ 会话内 run 再 load | save 频繁时快照偶发多 ~350–400 load | 低 | `src/host/bridge.ts` / `store.ts` |
| P2 | F-13 | 每次快照都 `roles.list()` 读 11 个角色 JSON、`skills`、`systemSkillScan()`、`memoryOverview` 读 4 文件 18,698 B/80 条 | 快照 26 KB memory 体积之外的固定盘读 | 低；缓存失效点要设对 | `src/host/roles/repo.ts`、`bridge.ts` |
| P2 | F-12 | client 每次 refresh 做两次 `JSON.stringify(snapshot)` 比较 + setView；2s/5s 定时器 | 53 KB × 2 序列化/轮询（毫秒级） | 低 | `src/client/state.ts` |
| P2 | F-14 | `deviations.recent(50)` 每次快照整读 `deviations.jsonl`；记录器行上限 500 | 每帧一次文件读+JSON 解析 | 低 | `src/host/team/deviation.ts` |
| P2 | F-15 | `store.list()` 无缓存、每次 351 文件 18.37 MB JSON.parse（实测 63.6ms）；一个 watcher tick 里被调用 3 次 | 见 P0-2/F-10，两次之和不小于 5× list | 引入缓存要处理跨进程/多实例写 | `src/host/store.ts` |

> 只有 3 条 P0：F-10、F-09、F-03。三者都是「同一份数据重复 IO」或「每次模型调用重算」，不改输出结构，风险可控，单测可度量。

## 1. 实测基线（本机，2026-12-15）

| 指标 | 实测值 | 测法 / 证据 |
|---|---|---|
| 真实 runs 目录 | 351 个 `*.json`，18,367,913 B，均值 52,330 B，最大 491,685 B，`messages` 合计 9,386 条 | `fs` 统计 `~/.dsh/auto-team/runs` |
| runs 分布 | 1 个 `dispatching|active`，350 个 `terminated|false` | `new RunsStore(真实目录).list()` 统计（只读） |
| `store.list()` 一次 | 82.5ms（冷）/ 63.6ms（热） | `RunsStore.list()`，351 个 run，仅 list |
| 单次快照 JSON 体积 | **53,515 B**（最新 run `run-mxogtng3-4pc`：tasks 10、messages 6、members 3） | 对副本调 `createBridge(...).snapshot(session)` 后 `JSON.stringify(...).length` |
| 单次快照耗时 | **152.4ms**（第二次；首次 277.6ms）；期间 `store.load` **702 次** | 同副本，包一层计数 `store.load` |
| 快照分段字节 | memory **26,228**、tasks 10,028、roles 4,358、messages 2,062、taskUsage 2,013、runs 1,776、activity 1,556、skills 1,342、members 993、goal 661、rest<1k | `JSON.stringify(snap[k]).length` |
| memory 子段字节 | `omitted` **19,816**、`inline` 4,576、`files` 1,203、`quotas` 340、`legacyFileCount` 2 | 同上 |
| `auto_team_status` compact | **13,266 B**；`tasks` 9,294、`messages` 2,064、`members` 993、`roles` 353、`memory` 150 | 调 `buildToolSpecs` 的 status handler（真实副本 + 真实 roles/skills） |
| `auto_team_status` full | 13,261 B（6 条消息都短，full 与 compact 几乎一样） | 同上，`{detail:'full'}` |
| 9 个工具定义字符 | **7,081**（name+description+schema 内层 JSON）；整包 spec JSON 7,473 | `buildToolSpecs` 后逐项累加 |
| 常驻 prompt 段 | **1,829 字符** / 23 行 / 903 个汉字（真实 bridge 同上值） | `captainSection({bridge}, session)` |
| 成员派发卡 | pm 4,775 / architect 5,249 / dev 5,099 / qa 5,115 / docs 5,108 / reviewer 5,161 / frontend 5,538 / backend 5,291 / designer 5,464 / devops 5,118 / security 5,159 字符（都用同一张长任务卡 + 2462 字符记忆） | `buildMemberPrompt` 对 11 个 `BUILTIN_ROLES` 实测 |
| 记忆注入 | 预算 2,500；`selectMemoryEntries` → **2,462 字符**、65 条 omitted（18 行）；`bridge.memoryFor(runTitles)` → 2,457 字符 truncated=true | 真实 4 文件 18,698 B / 80 entries；settings `memoryBudget=2500` |
| 轮询档位 | 活跃 2,000ms / 空闲 5,000ms；watcher 1,500ms | `src/shared/const.ts:26-29`、`src/host/config.ts:52` |

## 2. 每次模型调用的固定重复开销

### F-01（P1）9 个工具定义每次都带：合计 7,081 字符，其中 schema 文案占大头

- 证据：`src/host/tools.ts:598`（`buildToolSpecs`）→ 9 个 spec：`tools.ts:601` plan、`:790` dispatch、`:877` status、`:994` message、`:1040` receipt、`:1110` review、`:1189` memory、`:1401` role、`:1467` add_tasks。
- 实测（`at-measure1.mjs`）：name+description+schema JSON 合计 **7,081 字符**；工具明细（description/schema）：plan 408/1,524、add_tasks 360/889、memory 337/850、dispatch 219/124、status 178/343、review 142/384、receipt 47/240、message 45/277、role 41/526。按 3.6 字符/token 粗估约 1,967 token/次模型调用；换成中文占比高的口径更高。
- 频率：每个 agent（队长 + 每个成员）的**每一次模型调用**都带全量工具表（由宿主把工具 spec 放进上下文，不由插件决定）；9 个 agent 一次派发 × 每 agent 多步 → 乘数很大。
- 最小改法：只精简 `description` 文案与参数 `description` 的重复句（保留字段名/required/行为语义不变；plan schema 中 1,524 字符的字段说明可复用一份公共文案拼接）；不改工具名与参数结构。目标 ≤6,000 字符（省 ~1,000/调用）。
- 风险：描述同时是模型正确选择工具、填必填字段的唯一指引；砍过头会引发空验收、漏 writeScopes 等质量退化（历史高频 bug 族）。必须保留「验收命令必须真能执行」等关键约束句。
- 可测断言：单测 `const specs = buildToolSpecs(stub); assert.ok(JSON.stringify(specs).length <= 7000)`；再加「9 个工具名不变 + 每个 name/parameters.required 不变」的结构快照（只锁文案预算，不锁字句）。
- 相关：工具描述文案由 `src/host/tools.ts` 一处产出（grep 验证过全仓无第二份 spec 注册）。

### F-02（P1）常驻「自动团队（队长视角）」段 1,829 字符，成员会话里也出现

- 证据：`src/host/prompt.ts:30`（`captainSection`）、`src/host/prompt.ts:100-104`（`registerCaptainPrompt` → `registerPromptSection({name:'auto-team', order:900, content:() => captainSection(deps, sessionId)})`）。我本人（成员会话）收到的 system prompt 首部就含这段「## 自动团队（队长视角）」+「自动团队（队长视角）的硬约束」整段 —— 段是插件作用域注册的，成员同样拿到。
- 实测：**1,829 字符 / 23 行**（903 个汉字）；按 3.6 字符/token 约 508 token/次模型调用。Stub 测试（记忆行是“超预算”形态）1,825 字符。
- 频率：每个模型调用（队长 + 每个成员）。
- 最小改法：只精简固定文案（工作方式 1–7 条与「硬约束」有重复句；把相同的“派发后立即结束本轮”两句合并一处）；不动 `captainSection` 的段结构、不动由 snapshot 派生的动态行。
- 风险：这段是队长的行为约束（不能自己改代码、受理后立刻结束、等），改字有语义风险，需保持每条约束可检索（记忆里 `mem://project/workflow#c676affa9a47` 等依赖）。建议只在 P1 做、由产品 owner 复核文案。
- 可测断言：`assert.ok(captainSection(fakeDeps, 's').length <= 1600)`（对新基线）；另有不变量断言：仍包含「不亲自干细活」「受理派发」「不要等待成员」等关键字（现有测试已锁）。

### F-03（P0-3）每次模型调用都重算整份 `bridge.snapshot()`（同步 152.4ms + 702 次 load + 全量记忆解析）

- 证据：`src/host/prompt.ts:30-33` `captainSection` 第一行 `const snapshot = deps.bridge.snapshot(sessionId)`；`:104` `content: () => captainSection(deps, sessionId)` 无缓存；`src/host/index.ts:975` 注册时传 `DEFAULT_SESSION`。`snapshot` 是同步函数（`src/host/bridge.ts:2034` 起）：`:2040-2044` `resolvedMemoryLocation` + `memoryOverview`（每次读全部记忆文件、`parseEntryFile` 全部条目），`:2047` `selectMemoryEntries`，`:2052-2062` 设置读盘 + `systemSkillScan()`，`:2081` 全量 `messages`，`:2086` 起把 roles 全量投影（`roles.list()` 每次读 11 个角色 JSON，`src/host/roles/repo.ts:181-192`）。`:2034` 快照开头还会 `stateOf(sessionId)` → `src/host/bridge.ts:762-764` `stateOf` 无 runId 时走 `loadState` → `src/host/bridge.ts:748` `deps.store.latestForSession(sessionId)` → `src/host/store.ts:905-912` 全量扫描两次（见 F-10）。
- 实测（副本真实 351 runs）：一次 `bridge.snapshot(session)` = **152.4ms**（第二次；首次 277.6ms）、`store.load` **702 次**、JSON 53,515 B。该成本在每次模型调用 `assemble` 时都会被 `content()` 重新付出；且因为 `DEFAULT_SESSION` 不是真实会话 id（`current`），查不到 run 也不短路，同样走完 702 次 load。
- 频率：每次模型调用（所有 agent）×1；一个 8 成员任务、每成员 20 步 ≈ 160 次 ×152ms ≈ 24s 同步阻塞，外加 160×702 ≈ 112k 次 JSON.parse。
- 最小改法（1 个产品文件 + 单测）：在 `src/host/prompt.ts` 的 `registerCaptainPrompt` 内加 memo：`cache = { at, text }`，`now` 用可注入时钟（缺省 `Date.now`），TTL ≤ `WATCHER_INTERVAL_MS`（1,500ms）；命中就返回 `cache.text`，未命中才调 `captainSection`。TTL 与 watcher 同拍，内容格式与字段一字不改。单测用 fake bridge 计数 `snapshot` 调用次数、用假时钟推进验证 TTL 后刷新、且同一 TTL 内返回字符串严格相等。
- 风险：TTL 内「记忆预算/内联行/已启用态」可能滞后 ≤1.5s；但这一行本来就是提示，不是判定依据（真正判定在工具里的 `enabled`）。回退成本低（删缓存）。不能用长 TTL（会掩盖设置变更），不能跨进程。
- 可测断言：`const content = registerCapturedPromptContent(realRegister...); const spy = countingBridge(); content(); content(); assert.equal(spy.snapshot, 1); clock.advance(1500); content(); assert.equal(spy.snapshot, 2); assert.equal(first, second)`；另对 `captainSection` 本身锁「不读盘两次」（不属于本卡）。

### F-04（P1）成员派发卡 4,775–5,538 字符，其中记忆 2,462 字符 / 技能正文 / 纪律模板

- 证据：`src/host/team/member-prompt.ts:34` `buildMemberPrompt`；记忆来自 `bridge.memoryFor(goal,sessionId)`（`src/host/memory/inject.ts:262` `selectMemoryEntries(goal,candidates,budget)`，由 `src/host/config.ts:31` 默认 `MEMORY_INJECT_BUDGET=4000`，运行时被 settings `memoryBudget=2500` 覆盖；本机叠加后即 2,462 字符/65 条 omitted）。
- 实测：派发卡整卡 4,775–5,538 字符（11 个角色）；11 角色 `rolePrompt+duty` 合计 2,826 字符（单人 205–285 + 19–27）；21 个技能引用；`composeSkillPrompt`（`src/host/roles/builtin.ts:614`）把技能正文整段拼入；`builtinSkillBody`（`:603`）是按 skillId 取的全文；工作纪律/读取纪律/步数预算是硬编码长段。
- 频率：每个成员 spawn 一次（含恢复/换名重试时可能重拼）；76 个成员级会话（351 runs 中真正起过成员的量，来自本机 runs 的 bindings 统计量级）→ 一次性成本，不是每步。
- 最小改法：把「工作纪律」与「读取纪律」里的重复句收敛为共享常量（`member-prompt.ts` 内），并给记忆注入显式标注预算（已注 2,457/2,500）以避免再次被当上下文浪费；不动角色 prompt/技能正文。目标 ≤4,800 字符（qa 角色）。
- 风险：纪律文案是成员行为约束，和 F-02 同族；建议只做去重，不改语义。记忆注入是产品设计（跨项目经验），不要动预算。
- 可测断言：`buildMemberPrompt` 对 11 个内置角色 + 固定任务卡 + 2,462 字符记忆，断言 `chars <= 4800` 且角色 prompt/技能正文仍包含（`implementation` 正文片段 greppable）。

## 3. 队长/成员可见输出膨胀

### F-05（P1）快照每帧 53,515 B：`memory` 占 26,228 B（`omitted` 19,816 B），`tasks` 10,028 B

- 证据：`src/host/bridge.ts:2084-2098` `memory: { injectedChars, budget, truncated, files, quotas, legacyFileCount, inline: selected.entries, omitted: selected.omitted, projectDir, ... }`；`:2093-2094` 直接带 `inline`/`omitted` 全量；`:2081` `messages: state?.messages ?? []` 全量（无截断，上限 `MESSAGES_LIMIT=200`，`src/host/store.ts:1089` 附近 `capMessages`；`src/host/store.ts:55` 常量）；`:2102` `roles` 全量（含 11 角色 prompt/duty）。实测分段见 §1：memory 26,228 B（inline 4,576 + omitted 19,816 + files 1,203 + quotas 340），tasks 10,028 B，roles 4,358 B。
- 频率：面板活跃时每 2,000ms 拉一次 = 30 次/分钟 → 53,515 B×30 ≈ **1.6 MB/分钟**（空闲 5s 档约 0.64 MB/分钟）；每个打开面板的客户端各一份。`omitted` 65 条约 305 B/条。
- 最小改法（P1，不改 JSON schema 就不能做）：给 `omitted` 列表瘦身 —— 只发 `{id, title}` 或 `{id, title, level}`（去掉 summary/摘要正文这类可展开后拿的字段），`inline` 保留（面板要做“哪几条进了上下文”）；同时在 `bridge.ts` 数组处加总条数上限（如 omitted 只发前 30 条 + 总数字段），并同步 `PanelSnapshot` 类型与 client 渲染。需要 client 配合（2+ 文件），所以不列 P0。
- 风险：面板的“未内联可展开”列表会变短/少摘要；`expand` 仍能按 ID 展开全文。改动前先确认 client 对 `omitted` 字段的用法（`grep -rn "omitted" src/client`）。
- 可测断言：对固定 65 条 omitted 的 snapshot 夹具断言 `JSON.stringify(snap.memory.omitted).length <= 4000` 且 `snap.memory.omittedCount === 65`；对 6 条真实消息夹具断言 snapshot 总字节 `<= 40000`。

### F-06（P1）`auto_team_status` compact 13,266 B，其中 `tasks` 9,294 B（70%）

- 证据：`src/host/tools.ts:943-966`：`messages = snapshot.messages.slice(-limit)`（compact 8 条，`STATUS_MESSAGES_COMPACT_LIMIT=8`，`:131-133`），`messageBrief(message, detail==='full'?null:400)`（`:161-179`）；但 `tasks: snapshot.tasks.map(task => ({ ...taskBrief(task), awaitingReceipt, evidence: {exitCode, command, at} }))`（`:952-966`）**没有对 title / acceptance 做任何截断**，`taskBrief`（`:466-476`）原样带 `title` 与 `acceptance` 全文。
- 实测：compact 13,266 B；分段 tasks 9,294、messages 2,064、members 993、roles 353、memory 150、其余 <120；6 条消息正文长度 401/35/333/35/350/35（1 条被截断，8×400 上限约 3.2 KB body + 元数据）；full 13,261 B（消息都短所以几乎一样）。该返回同时进队长/成员的模型上下文（每次 status 调用一次）。
- 最小改法：compact 档给 `taskBrief` 的 `acceptance` 截到 200 字符（附 `acceptanceChars` 与 `truncated:true`），`detail:'full'` 仍给全文；`title` 截 160 字符；`evidence.command` 截 200 字符。默认 compact 已声明“精简”，加截断不改变调用方需要的 `id/status/dependsOn` 等结构；「full」保持现状。
- 风险：队长/成员需要验收原文才能正确地写回执；截断必须带长度字段，并保证 `auto_team_status` 之外（`auto_team_plan` 返回、任务卡）仍有全文可查。属于对外输出行为变更，P1。
- 可测断言：用 10 任务（每任务 acceptance 300 字符）夹具调 handler(compact) 断言 `JSON.stringify(out).length <= 6000`，且每个 task 有 `acceptanceChars` 可选；对 `detail:'full'` 断言 acceptance 完整。

### F-07（P2）`messages` 账本全量进快照（上限 200 条），单条正文无上限

- 证据：`src/host/bridge.ts:2081` `messages: state?.messages ?? []`；`src/host/store.ts`: `MESSAGES_LIMIT=200`（`:55`）与 `capMessages`（`:1089` 附近）只在落盘时截条数，不截正文；`MessageRecord.body`（`src/shared/types.ts:619-632`）长度无上限（返工卡正文含证据尾部）。
- 实测：最新 run 仅 6 条 → 2,062 B；按历史最大 run 491,685 B 量级估算，200 条 × 平均 300–600 B ≈ 60–120 KB/帧（未实测，按上限推）。轮询 30 次/分钟 → 最多数 MB/分钟。
- 最小改法：快照只给最近 20 条 + `messagesTotal`（面板消息列表本来就要分页/折叠）；需 client 同步（`PanelSnapshot.messages` 使用处改读 total）→ P2。
- 风险：面板「消息账本」列表可出现“看不到早先消息”的观感，需要 UI 标总数。可测断言：合成 200 条 300 字符消息后 `JSON.stringify(snap).length <= 20000`、`messages.length === 20`、`messagesTotal === 200`。

### F-08（P1）成员退出事件对全部 351 个 run 逐个 `load()`（每次事件 702 次 load）

- 证据：`src/host/index.ts:1107` 附近 `handleTriggerEvent` 里 `for (const summary of store.list()) { const state = store.load(summary.runId); ... }`（事件 `agent/error` / `subagent/end`，`:1085` 起只认这两种）。同时 `src/host/index.ts:1174`、`:1222` 等其它路径也有 `for (const summary of store.list())` 全量遍历（可一并按 summary 过滤）。
- 实测依据：`store.list()`=63.6ms/351 load，循环内再 load 351 → 事件一次约 127ms（351×2 load），本机 1 active/350 terminal；事件只对真的退出的成员有意义，但循环把 350 个历史终态 run 也读了一遍。
- 最小改法：循环前按 summary 过滤：`if (summary.active === false || summary.status !== 'dispatching' && ... ) continue`；只对仍有未终结任务的 run `store.load`。规则与 F-09 同一 predicate；先 `summary.sessionId === ...` 之类可进一步收窄。
- 风险：漏掉旧数据（active 缺失/终态脏 run）；同 F-09，用「仅跳过 `terminated/cancelled` 且 active===false」的保守谓词并加单测。
- 可测断言：导出/抽出可测的 `candidateRunsOf(summaries)` 纯函数，断言 350 终态 + 1 active 的夹具只返回 1 个 run；事件处理测试断言 `store.load` 调用次数 ≤ 2（现 702）。

## 4. 轮询/IO

### F-09（P0-2）watcher 1.5s tick：每拍 1,755 次 `store.load`（20 分钟≈70,200 次 load），99.7% 是对终态 run 做无用功

- 证据（调用链与行号）：
  - `src/host/team/watcher.ts:672-683` `tick()`：先 `await deps.onDispatchTick()`，然后 `const runs = deps.store.list()`（第 351 load 次起）。
  - `src/host/team/watcher.ts:700-702`：`for (const summary of runs)` → 每个 run `withRunLock(summary.runId, async () => { const loaded = deps.store.load(summary.runId); ...`（351 次）→ `advanceStuckGates`（`:707`）→ `:729-736` 计算 `active`（只看 running/gate/interrupted/paused/rework）→ **`if (!active) return healed.changed`**（`:737`，不写盘）。350 个 terminated run 的 load、lock、函数调用全部白做。
  - `src/host/team/auto-dispatch.ts:332-336`：`tick()` 开头 `deps.store.list()`（351 次）再按 `summary.active === false` 跳过。
  - `src/host/index.ts:815-823` `onDispatchTick`：`await autoDispatcher.tick()` 后 `await scanAwaitingReceipts()`。
  - `src/host/index.ts:446-462` `scanAwaitingReceipts()`：`settingsRepo.read()`，`summaries = store.list()`（351），再 `for (const summary of summaries) { const state = store.load(summary.runId); ... }`（351）—— 没有按 summary 先过滤。
  - 汇总：351（dispatch list）+ 351（scan list）+ 351（scan load）+ 351（watcher list）+ 351（watcher loop load）= **1,755 load/tick**。1.5s 一拍 → **40 拍/分钟 = 70,200 load/分钟**；按实测 `list()` 63.6ms/351 load（0.181 ms/load）≈ **318ms/拍 ≈ 12.7s/分钟**同步 JSON.parse；当前真实数据 **350/351 终态**，即 99.7% 的 load 无产出（1 个 active run 才算干活）。
- 最小改法（2 文件）：两个 `load` 前加 summary 过滤。① `watcher.ts:700` 循环体开头：`if (summary.active === false && (summary.status === 'terminated' || summary.status === 'cancelled')) return 0`（放在 `withRunLock` 之前，连锁都不拿）；② `index.ts:460` `scanAwaitingReceipts` 循环开头同款 `if (summary.active === false && (summary.status === 'terminated' || summary.status === 'cancelled')) continue`。两个判断提到同一个导出的纯函数（如 `summaryIsSettled(summary)`）放 `src/host/team/watcher.ts` 或 `src/shared`，测试只覆盖它。注意：r64 `rework`、paused 态 run 的 `active` 为 true（predicate 已实测：只有 `planClosed ? false : ongoing>0`，`src/host/store.ts:933-937`，ongoing 排除 SUMMARY_TERMINAL_STATUSES），所以暂停/返工/门禁/中断的 run 不会被跳过；被跳过的只会是「plan 已 terminated/cancelled 且无未终结任务」的 run（与 AGENTS 0.2.25「终态/暂停 run 不推进」一致；脏旧数据由 `reconcileStalePlans`/`repairClosedRuns` 处理）。
- 收益：350/351 被跳过 → 2 处各省 ~350 load/tick（scan 省 350、watcher 省 350），tick 总量 1,755 → ~1,055（-40%），40 拍/分钟省 **28,000 次 JSON.parse/分钟 ≈ 5.1s/分钟**。剩余 1,055 主要是 3 次 `store.list()`（见 F-15，P1 再做合并）。
- 风险：旧文件缺 `active` 字段（undefined）不会被 `=== false` 跳过 → 保守、无收益也无害；需要单测锁定「paused / rework / gate / interrupted 不被跳过」「terminated 带残留 running 任务被跳过（与该 run 的生命周期一致）」。建议先加 `summaryIsSettled` 单测 + watcher 集成测试（构造 3 终态 + 1 active，断言 `store.load` 只被调 1 次）。
- 可测断言：`test/perf-audit-r70.test.ts`：① 纯函数 `summaryIsSettled({active:false,status:'terminated'})===true`、`{active:true,status:'dispatching'}===false`、`{active:undefined,status:'terminated'}===false`；② 用计数包装 `RunsStore`，跑一拍 `watcher.tick()`（或直接抽出的 tick 内联逻辑），断言 `loadCalls <= 1 + activeRuns`（现 351+351）。

### F-10（P0-1）`latestForSession` 对 351 个 run 解析两遍（702 load/快照）；所有 `snapshot()`/`stateOf()` 无 runId 入口都中招

- 证据：`src/host/store.ts:905-912`：
  ```ts
  latestForSession(sessionId: string): RunState | null {
    const runs = this.list()
      .map((summary) => this.load(summary.runId))   // list() 内部已经 load 过每个文件一次
      .filter((state) => state !== null && state.plan.sessionId === sessionId)
      .sort((a, b) => b.plan.createdAt - a.plan.createdAt)
    return runs[0] ?? null
  }
  ```
  `list()`（`src/host/store.ts:916-951`）本身就是 `for entry of readdirSync(dir) → this.load(entry)`，所以这是「每个文件解析两遍」。调用入口：`src/host/bridge.ts:748-749`（`loadState`→`latestForSession`）、`:762-764`（`stateOf` 无 runId 时走 `loadState`）、`:2034` 起 `snapshot` 调 `refreshUsage(stateOf(...))`；面板 `GET /api/auto-team/snapshot?sessionId=`（`src/host/http.ts:38-43`）、`auto_team_status`（`src/host/tools.ts:940` `deps.bridge.snapshot`）、`captainSection`（F-03）全部经过它。附带：`historyOf`（`src/host/bridge.ts:1898-1912`）在 memo 失效时还会再一次 `store.list()`。
- 实测：对副本插入计数 `store.load` 包装后，一次 `bridge.snapshot(session)` = **702 次 load**（=2×351），JSON 53,515 B，耗时 **152.4ms**（含 memory 等）。`store.list()` 一次热态 63.6ms。
- 频率：活跃面板每 2s = 30 次/分钟 → **21,060 load/分钟（≈ 21,060×1.2µs? 直接用实测：30×152.4ms ≈ 4.6s/分钟阻塞）**；再叠加每个模型调用的 `captainSection` 一次（F-03）→ 每调用 +702 load。空闲 5s 档 12 次/分钟。
- 最小改法（1 文件 `src/host/store.ts`）：把 `latestForSession` 改成**单遍**：`readdirSync(this.dir)` 一次，对每个 `.json` 调一次 `this.load(id)`，在循环内按 `sessionId` 过滤并保留 `createdAt` 最大者；不再先 `this.list()` 再 `map(load)`。语义逐字保持：同样跳过损坏文件（load 返回 null）、同样按 `createdAt` 倒序取第一条。可选更强：缓存 `sessionId → { runId, at/writeEpoch }` 索引（写时失效），但单遍已经是零风险收益。
  ```ts
  latestForSession(sessionId: string): RunState | null {
    let best: RunState | null = null
    if (!existsSync(this.dir)) return null
    for (const entry of readdirSync(this.dir)) {
      if (!entry.endsWith('.json')) continue
      const state = this.load(entry.slice(0, -'.json'.length))
      if (state === null || state.plan.sessionId !== sessionId) continue
      if (best === null || state.plan.createdAt > best.plan.createdAt) best = state
    }
    return best
  }
  ```
- 风险：无行为变化（只减少重复 `load`）；`load` 本身可能有修补/欠归一化副作用？`load` 是纯读取+归一化，无缓存/无写；需要看 `load` 是否被 `writeEpoch`/`historyNeutral` 影响——不影响。`createdAt` 相同取先见者，与旧排序稳定行为一致（sort 稳定时与原 `list()` 顺序一致，可加一条 equality 测试）。
- 收益（实测口径）：702 → 351 load/快照（-50%），快照 152.4ms → 约 76ms；活跃面板 30 次/分钟省 10,530 次 load、≈2.3s/分钟；每个模型调用的 prompt 计算同样减半。
- 可测断言：`test/perf-audit-r70.test.ts`：临时目录放 A(session s, createdAt 100)、B(session s, createdAt 200)、C(session other) 三个 run；包 `load` 计数后调 `latestForSession('s')`，断言返回 B、`loadCalls === 3`（现状 6）；再断言与「先 list 再 load」参考实现结果一致。`store.load` 被 `latestForSession` 的计数需让 `list()`/`load` 都走同一包装（实例方法可被 spy 替换）。

### F-11（P2）`historyOf` 的 5s memo 以 `writeEpoch` 失效：任何一次 save 后下一帧快照重新全量扫描

- 证据：`src/host/bridge.ts:1898-1912`：memo 条件 `historyMemo.epoch === deps.store.writeEpoch() && at - historyMemo.at < LIBRARY_CACHE_MS`（`LIBRARY_CACHE_MS=5000`，`src/shared/const.ts:67`）；memo miss 时 `deps.store.list()`（351 load）→ `.filter(sessionId).slice(0, HISTORY_PAGE_SIZE=50)`（`src/shared/const.ts:70`）→ 对每条再 `deps.store.load(run.runId)`（最多 50 load）。写盘 `save()` 默认 `historyNeutral !== true` 时 `this.writeCount += 1`（`src/host/store.ts:900-903`，`writeEpoch()` 在 `:759`）。
- 实测：本副本无写入时连续两次 snapshot 都是 702 load（memo 命中，未触发 history 重算）；一次动作（`bridge.act`→`save`）后的下一帧会额外 `store.list()` 351 + ≤50 load。频率：每次用户动作/事件推进后的第一帧。
- 最小改法：`historyOf` 的 epoch 失效改为「仅本会话 run 被写才失效」（比较相关 run 的 rev），或保留上次 rows 并对当前 run 行做增量重算；或 `writeEpoch` 区分 session。风险：历史行数据陈旧。P2。
- 可测断言：两 run 夹具，一次 `store.save` 后 `snapshot` 断言 `store.list` 调用次数不增加（memo 仍命中）或根据设计失败白名单；记录 `historyOf` 输出与直接计算结果相等。

### F-12（P2）client 每帧轮询：2s/5s setTimeout、两次 53KB `JSON.stringify` 比较

- 证据：`src/client/state.ts:112-134`（活跃判定、`sameSnapshot` 用 `JSON.stringify(prev) === JSON.stringify(next)`）、`:157-177`（`intervalFor` / `schedule` 递归 `setTimeout`，`PANEL_ACTIVE_MS`/`PANEL_IDLE_MS` 从 `src/shared/const.ts:26-29`）、`:184-230`（`refresh` 单飞 + `setView`；`api.snapshot(sessionId)` 返回上面 53,515 B 的快照）、`:232-269`（`act` 成功后直接 setView + 清 libraryAt/detailCache + schedule）。
- 频率：活跃 30 次/分钟、隐藏暂停（`:118-134 isHidden`）。体积：1.6 MB/分钟/面板。每次 refresh 序列化两份 53KB（比较）+ React setState 渲染 → 估计 <1ms 但 CPU 随体积线性。无 `Cache-Control`/ETag 的情况下每帧都传全量。
- 最小改法：`sameSnapshot` 改为对关键字段/版本号比较（例如后端加 `snapshotRev`），或对比时用已算好的 JSON 串复用（避免 stringify 两次）；低收益，P2。可测断言：给定两个只差时间戳的对象，`sameSnapshot` 纯函数 O(字段) 不等；spy `JSON.stringify` 调用数 ≤1/帧。

### F-13（P2）每次快照重读角色/技能/记忆文件

- 证据：`src/host/bridge.ts:2052-2062`（`settingsOf()` 读 `settings.json`、`systemSkillScan()` 扫系统技能）、`:2040-2047`（`memoryOverview` 每次 `listMemoryViews` + `readMemory` 全部文件 + `parseEntryFile`）、`:2102` `roles` 来自 `deps.roles.list()`（`src/host/roles/repo.ts:181-192` 每次 `readdirSync(rolesDir)` + 读每个 `*.json` + `BUILTIN_ROLES` 合并，无缓存）、`:2089` 附近 `skills` 投影（`createSkillRepo({dir: skillsDir})`，未缓存）。本机 `~/.dsh/auto-team` 下 roles 11 个 json、skills、memory 4 文件 18,698 B/80 条。
- 频率：每次快照（2s/5s）+ 每次模型调用的 prompt section（F-03）都重读；快照中 memory 26,228 B 的构造成本占大头。
- 最小改法：用目录 mtime/max(mtime) 作为 memo key 缓存 `roles.list()` 结果与 `memoryOverview`（5s 或与 watcher 同拍），读改时失效；不改数据语义。风险：外部手改文件在 TTL 内不生效（面板最多滞后 5s）。
- 可测断言：两次 snapshot 之间不改文件，断言 roles 目录 `readFileSync` 调用次数 ≤1（spy fs）；修改 role 文件 mtime 后 snapshot 返回新内容。P2。

### F-14（P2）`deviations.recent(50)` 每帧整读 jsonl

- 证据：`src/host/team/deviation.ts:261-263` `recent(limit) → readDeviations(deps.file, limit ?? snapshotLimit)`，由 `src/host/bridge.ts:2128-2129` 每帧调用；`src/host/config.ts:256,259,262,265`：`DEVIATION_MERGE_MS=60_000`、`DEVIATION_LINE_LIMIT=500`、`DEVIATION_SNAPSHOT_LIMIT=50`、`DEVIATION_REASON_MAX=120`；写入口 `src/host/index.ts:1061-1072` 订阅 `tools/result`，队长每次工具调用 `deviations.record({toolName,args})`（`src/host/adapters.ts:1809-1838`）。本机 `~/.dsh/auto-team/deviations.jsonl` 当前不存在（0 字节），不影响该条。
- 频率：每次快照 1 次整文件读 + 解析；文件最多 500 行。每次队长工具调用 1 次 append（合并 60s 窗口内同 call 参数），发送记录进内存 `recent`。P2。
- 最小改法：记录器内存保留最近 50 条（或环形缓冲），`recent()` 先读内存、文件只做启动时回填；append 仍落盘。风险：进程重启后回填需读文件一次（可接受）。可测断言：spy `readFileSync`，连续两次 `recent()` 只在启动时读一次。

## 5. 重复拼接 / 序列化 / 全量扫描

### F-15（P2）`store.list()` 无缓存，单次 63.6ms；一个 tick 内 3 处各调一次

- 证据：`src/host/store.ts:916-951` 无缓存、逐文件 `this.load`；调用方：`src/host/team/auto-dispatch.ts:332`、`src/host/index.ts:456`（scanAwaitingReceipts）、`src/host/team/watcher.ts:683`；另有 `src/host/index.ts:296/522/1000/1107/1174/1222` 等多处 `for (const summary of store.list())`；`bridge.ts:1906`（historyOf miss）。实测一次 list = 63.6ms 热态 / 82.5ms 冷态，351 文件 18.37 MB JSON.parse。→ 一个 1.5s tick 仅 list 三份就 ≈190ms；F-09 修完后再省也还有 ~7.6s/分钟。
- 最小改法：`onDispatchTick` 里把 `store.list()` 结果通过参数传给 `scanAwaitingReceipts` 与 watcher.tick（3 个文件/签名改），或给 `RunsStore` 加 `listCached(ttl≤500ms)`（以 `writeEpoch` 失效）供同拍复用——后者改动 1 文件（store.ts）+ 各调用方换方法（多处）。P2 合并为 P1 候选。
- 风险：跨进程写（真实宿主与测试不同进程）不会推进本进程 `writeEpoch` → 必须 TTL 或基于目录 mtime。可测断言：同一 tick 内 stub `list()` 计数 ≤1；`listCached` 在 TTL 内命中且 `save()` 后立即失效。

### F-16（P2）每次 `save()` 读两遍 + pretty JSON 序列化整份 run

- 证据：`src/host/store.ts:842` 起 `save`：先 `revOf(runId)`（`:791` 起，`readFileSync`+`JSON.parse`+算 rev）做 CAS，然后 `JSON.stringify(normalized, null, 2)` 写临时文件+rename（`:898` 附近）。每个 run 落盘均值 52,330 B、最大 491,685 B（本机 351 runs 实测），pretty 输出比紧凑多约 20–40%。写放大：每次成员进度事件/消息/usage 更新都整份重写。
- 频率：每个 `bridge.act`（消息/回执/审查/修订）、每次 watcher 对账 changed>0 的 save、每个 tick 可能多次；本机无写入的只读测量里没有 save。P2：紧凑序列化（`JSON.stringify(normalized)`）即可省约 25% 时间与磁盘写，不改变解析结果（读取仍 JSON.parse）。风险：依赖文件可 diff 的运维工具/测试字面断言（grep `null, 2` 测试）。可测断言：save 后 `readFileSync(file).includes('\n')` 的更严格测试会挂 → 需单独验证现有测试是否有 pretty 断言。

### F-17（P2）快照/status 重复拼接同一批字符串（memory 选择、roles 投影）

- 证据：`src/host/bridge.ts:2040-2047` 每次快照 `memoryOverview` 读+parse，`selectMemoryEntries` 重排 80 条；`:2071-2098` 返回对象每次重建；`auto_team_status` 又在 `snapshot` 之上再做 `snapshot.tasks.map(...)`、`snapshot.members` 原样、`roles.map`（`src/host/tools.ts:952-978`）——一次 status = 1 次 snapshot（152ms）+ 自身序列化 13,266 B。两次 `captainSection` 期间还会各自重算。
- 最小改法：与 F-03/F-13 的缓存方案合并（快照 memo by writeEpoch+TTL），不在 status 里第二次投影（直接做 light projection 从 state 算）。风险低但收益与 F-03/F-13 重叠，不单列 P0。

## 6. P0 建议详述（3 条，均 ≤2 产品文件、不改对外行为、可单测）

### P0-1（F-10）`RunsStore.latestForSession` 单遍扫描

| 项 | 内容 |
|---|---|
| 触碰文件 | `src/host/store.ts`（1 个） |
| 证据 | `src/host/store.ts:905-912`（`list()` 后 `map(load)`）；调用链 `src/host/bridge.ts:748` → `:762-764` → `:2034`（每次 snapshot）；`src/host/tools.ts:940`；`src/host/prompt.ts:30-33` |
| 改法 | 循环 `readdirSync` 一次，每个 `.json` 只 `this.load()` 一次，在循环内按 `plan.sessionId` 过滤并保留 `createdAt` 最大者（语义与旧 sort 结果一致） |
| 实测收益 | 每次 snapshot 702→351 次 `load`；152.4ms→约 76ms；活跃面板 30 次/分钟少 10,530 次解析（约 2.3s/分钟）；同时覆盖 captainSection 每一次模型调用 |
| 风险 | 极低：只读路径，不改任何返回结构；注意 `createdAt` 相等时的稳定性、损坏文件仍被跳过 |
| 测试 | 临时 3 run（2 个同 session 不同 createdAt + 1 个其它 session），spy `load`：返回最新、`loadCalls === 3`（旧 6）；与参考实现（sort 后取首）结果相等。文件建议 `test/perf-audit-r70.test.ts` |

### P0-2（F-09）watcher tick / scanAwaitingReceipts 跳过终态 run 的 load

| 项 | 内容 |
|---|---|
| 触碰文件 | `src/host/team/watcher.ts` + `src/host/index.ts`（2 个） |
| 证据 | `src/host/team/watcher.ts:700-702`（`withRunLock` 内 load 每个 run）→ `:729-737`（`active` 判定后才 `return`）；`src/host/index.ts:446-462`（`scanAwaitingReceipts` 无过滤 list+load 全部）；`src/host/index.ts:815-823`（`onDispatchTick` 先 dispatch 后 scan）；tick 间隔 `src/host/config.ts:52` = 1,500ms。本机真实分布：`{"dispatching|active":1,"terminated|false":350}`（实测 `RunsStore.list()` 统计） |
| 改法 | 两处循环在 `load`（watcher 在 `withRunLock` 之前）前跳过 `summary.active === false && (summary.status === 'terminated' \|\| summary.status === 'cancelled')`；抽出导出纯函数（建议 `summaryIsSettled()` 放 `watcher.ts`）供两处 + 测试共用。`active` 由 `src/host/store.ts:933-937` 计算：`planClosed ? false : ongoing > 0`，rework/paused/gate/interrupted 均 ongoing → active=true，不会被误跳 |
| 实测收益 | 1,755 → 约 1,055 load/tick（-40%）；40 拍/分钟省 28,000 load ≈ 5.1s CPU/分钟；99.7% 的无用 load 被消除 |
| 风险 | 低：与 AGENTS 0.2.25「终态/暂停 run 不推进」一致；风险点是旧数据 `active` 缺失或终态脏任务，故谓词要求 `active === false` 且 status 显式终态（undefined 不跳），并加「paused/rework/gate 不跳过」的断言 |
| 测试 | 纯函数表驱动（5 种 task 状态 + 4 种计划状态）；用计数包装的 store 跑 1 个 active + 3 个终态的 watcher tick 断言 `load` 仅对 active（≤2 次）；scanAwaitingReceipts 同款夹具断言不读终态 run |

### P0-3（F-03）常驻 prompt 段 `content()` 加短 TTL memo

| 项 | 内容 |
|---|---|
| 触碰文件 | `src/host/prompt.ts`（1 个产品文件；+ 单测） |
| 证据 | `src/host/prompt.ts:30-33`（每次 `content()` 调 `bridge.snapshot`）、`:100-104`（无缓存的 `content` 闭包）；`src/host/index.ts:975` 注册时传 `DEFAULT_SESSION`；`src/host/bridge.ts:2034-2098`（快照成本：152.4ms 实测、702 load、记忆解析、roles 读取）；段 1,829 字符在成员会话也出现（本会话系统提示词可见） |
| 改法 | `registerCaptainPrompt` 内缓存 `{ at, text }`：`const at = now(); if (cache && at - cache.at < TTL) return cache.text; const text = captainSection(deps, sessionId); ...`；TTL 取 `WATCHER_INTERVAL_MS`（1,500ms，可注入时钟便于测试）。不改 `captainSection` 输出格式，不改工具对 `enabled` 的实时判定 |
| 实测收益 | 每次模型调用（所有 agent）省 152.4ms 同步阻塞 + 702 次 `store.load` + 4 文件/80 条记忆解析；高频连步时接近全消（同一 1.5s 拍内多次 assemble 只算一次） |
| 风险 | 低-中：TTL 内记忆注入行/预算提示滞后 ≤1.5s，与面板 2s 轮询、watcher 1.5s 同拍，不是判定依据（`enabled` 仍由工具按真实 session 查）。若用户刚好在此窗口改预算，提示行下一拍才更新 |
| 测试 | fake bridge 的 `snapshot` 计数：TTL 内 content() 两次 → snapshot=1；推进时钟 1500ms → snapshot=2；两次返回字符串严格相等；另断言不同 sessionId 不串缓存（或 TTL 内同 sessionId 才命中） |

## 7. 其它未纳入建议的观察（信息项）

- `tools/status` 的 `members`、`routeAudits` 原样来自 snapshot（`src/host/tools.ts:958-960`），成员多时（如 8 并发 × 进度/路由审计）会成为第二大头；当前本机 members 993 B、routeAudits 2 B。P2。
- `auto_team_status` 的 `(deps.dispatchReports?.(sessionId) ?? [])`（`src/host/tools.ts:969`）最多取最近 5 条，量小。
- `bridge.snapshot` 的 memory 选择 `selectMemoryEntries(goal, entries, budget)`（`src/host/bridge.ts:2047`）每次对 80 条排序/组装，4,576 B inline + 19,816 B omitted；若 F-13 加 memo 一并覆盖。
- `Members` 名单缓存 `MEMBER_ROSTER_TTL_MS=1500`（`src/host/bridge.ts:1846`）——同拍复用，但仅在 active 对账时用。
- 真实 HTTP 路由 `GET /api/auto-team/snapshot?sessionId=...` 在 `127.0.0.1:52378` 无 cookie 时返回 401（12 B），因此本报告用 `bridge.snapshot()` 直调副本测体积/耗时；路由鉴权对性能没有额外结论。
- `src/host/store.ts:916-951 list()` 无缓存（F-15）是 P0-1/P0-2 修完后剩下的最大头（3×list/tick + 每帧 snapshot 1×list）；建议紧接着做。

## 8. 局限与未验证项

- 耗时为本机（macOS）热缓存数据；不同磁盘/文件数会按比例变化，但 IO 次数与字符数是确定的。
- 事件处理 `handleTriggerEvent` 的 `store.load` 计数来自静态读码（`src/host/index.ts:1107` 附近），未在该副本上注入真实宿主事件回放；与 F-09 同一 `store.list()` + 循环 load 结构。
- token 不是实测值：按 3.6 字符/token 粗估，中文文案（1,829 字符 prompt 段、记忆注入 2,462 字符）实际占比更高，可能上浮 2 倍以上；报告里的字符数可直接用于复核。
- 全景看，当前最贵的是 **① 每 1.5s 一次的 watcher tick 全量 load（≈12.7s/分钟）+ ② 每 2s 一次的快照（≈4.6s/分钟，且由 F-10 双倍放大）+ ③ 每次模型调用重算一次快照（F-03）**。三条 P0 分别把这三项各砍约一半、40%、几乎全消（TTL 内）。

## 9. 验收与复现命令

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
test -s docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/03-perf-token-audit.md \
  && grep -Eq ':[0-9]+' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/03-perf-token-audit.md \
  && grep -qi 'token' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/03-perf-token-audit.md
# 退出码 0
```

实测脚本要点（未入库，/tmp）：

- `at-measure1.mjs`：`buildToolSpecs` 9 项累加 7,081 chars；`captainSection` 1,829 chars；对 11 个 `BUILTIN_ROLES` 调 `buildMemberPrompt`（真技能正文、2,462 chars 记忆、长任务卡）→ 4,775–5,538 chars；真实记忆 `listMemoryViews`+`readMemory`+`parseEntryFile` → 80 条/18,698 B，`selectMemoryEntries` 2,462 chars、65 omitted。
- `at-measure2.mjs`：`cp -r ~/.dsh/auto-team/runs /tmp/at-perf-audit/runs` 后，`new RunsStore(copy)` + 真实 roles/settings/skills + 拷贝的 `dataRoot` 启用 flag → `createBridge(deps).snapshot(session)`：JSON 53,515 B、两次 277.6/152.4ms、包装 `store.load` 得 702 次；同 bridge 的 `auto_team_status` handler 输出 13,266 B（分段 tasks 9,294）。
- `~/.dsh/auto-team/runs` 只被读（`cp` 不写源）；`/tmp/at-perf-audit` 可随时删除。
