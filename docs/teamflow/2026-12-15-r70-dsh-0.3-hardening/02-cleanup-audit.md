# r70 清理审计：重复 / 冗余 / 矛盾盘点

- 审计日期：2026-12-15；仓库：`dsh-auto-team`（HEAD `45837f0`，分支 master，审计开始时工作区干净）。
- 方式：只读扫描 + 定向 grep/read；**未修改任何产品代码、测试或既有文档**，唯一产物是本文件。
- 范围：`src/**`、`test/**`、`README.md`、`README.en.md`、`AGENTS.md`、`package.json`、`docs/teamflow/memory.md`、`docs/teamflow/architecture/*.md`。
- 口径：`docs/teamflow/<历史任务夹>/` 是当时快照，过期不算缺陷、未纳入；只收低风险且可直接派实现卡的项。P0 每条最多涉及 2 个文件；P1 仅登记，本轮不改。
- 实测基线：`pnpm test` 退出码 **0**，`tests 1592 / pass 1591 / fail 0 / skipped 1`（2026-12-15，本机 Node v26.11.1）；跳过项为 `R65_REAL_RUN` 可选真机钩子。

## P0（建议本轮直接派实现卡）

### P0-1 中英 README 漏掉「待验收（review）」环节与 `auto_team_review` 工具，完成路径与状态枚举过期

文件（2）：`README.md`、`README.en.md`

证据：

- `README.md:40`：「`auto_team_receipt` 真跑验收，`exit 0` 才 done」；`README.en.md:40` 同句 "only `exit 0` becomes done"。
- `README.md:14`：「任务从 `running` 到 `done` 的唯一入口是 `auto_team_receipt`」；`README.md:68` / `README.en.md:68`：「队长工具（8 个）… `receipt`（唯一完成入口）」，列表中没有 `review`。
- `README.md:55` / `README.en.md:55` 状态枚举缺 `blocked`、`ready`、`review`。实际 `TaskStatus` 共 14 态（`src/shared/types.ts:15` 起，其中 `src/shared/types.ts:35` 为 `review`）。
- 代码事实：`src/host/tools.ts:1110` 注册 `${TOOL_PREFIX}review`；共 9 个工具（`:601` plan、`:790` dispatch、`:877` status、`:994` message、`:1040` receipt、`:1110` review、`:1189` memory、`:1401` role、`:1467` add_tasks；`test/tools.test.ts:125` 断言 `specs.length === 9`，消息写明「工具面从 8 扩到 9（新增 auto_team_review）」）。
- 代码事实：`src/host/bridge.ts:3321` 处理 `reviewTask`；`src/host/team/dispatch.ts:1328-1337` 的 `needsReviewOf`：`off` 不转、`all` 必转、其余（缺省按 `code`，见 `src/host/settings.ts:229` 注释）写域命中 `src/` 的任务在门禁通过后转 `review`（待验收），要人工通过（`auto_team_review` / `reviewTask`）才 `done`，期间写域占用、下游阻塞（`src/shared/types.ts:29-35` 注释）。

影响：

- 用户与派活 Agent 会以为 receipt 退出码 0 就完成；实际默认策略下改产品代码（`src/` 写域）的任务会停在 `review` 等人工验收，下游任务保持阻塞，面板上能看到「待验收」但 README 从没提过这一步和第 9 个工具 `auto_team_review`。
- 状态列表与界面不符（少了 3 个真实状态），照文档写探针/验收会漏测 `review` 收口路径。

最小修法（只改两份 README）：

1. `:14`、`:40`、`:57` 附近把完成路径写清：receipt 跑门禁 → 通过后按验收策略直接 `done` 或转 `review`（待验收，下游保持阻塞）→ `auto_team_review` 通过才 `done`、打回则回 `rework`。
2. `:55` 状态枚举补 `blocked` / `ready` / `review`。
3. `:68` 工具数 8 → 9，并在列表中补 `review`。
4. `README.en.md` 逐句同步，保持中英结构与数字一致。

风险：低（纯文档）；注意中英一一对应，不改动命令、链接与已有数字。建议卡面验收：`grep -q 'auto_team_review' README.md README.en.md`、`grep -q '待验收' README.md`、`! grep -q '队长工具（8 个）' README.md`。

### P0-2 `ARCHITECTURE.md` 的模块契约停留在脚手架期（工具 / 路由 / 角色 / 面板 / 落盘路径多处与代码相反）

文件（1）：`docs/teamflow/architecture/ARCHITECTURE.md`（卡片只动下列点名行/小节，不整篇重写）

证据（文档 → 代码事实）：

| 行 | 文档写的 | 代码 / 测试事实 |
|---|---|---|
| `:12` | 挂载面 `conversation.composer.dock`、四页面板 | `src/client/slots.ts:41` `INPUT_LEFT_SLOT = 'conversation.input.left'`；`src/client/Panel.tsx:84-90` 三页（任务/历史/记忆） |
| `:56`、`:101` | 目录树与模块表：6 个工具 `plan/dispatch/status/message/memory/role` | 实际 9 个工具，见 P0-1 的 `src/host/tools.ts` 行号与 `test/tools.test.ts:125` |
| `:58` | `http.ts`：GET snapshot / POST act 两条路由 | 实际 4 条：`src/host/http.ts:37` GET snapshot、`:47` GET memory、`:59` GET library、`:80` POST act；`test/bridge.test.ts:1577` 断言路由数 4 |
| `:60`、`:92` | 6 个内置角色 + 6 个技能 | `src/host/roles/builtin.ts:28` `BUILTIN_SKILLS`（12 条）、`:323` `BUILTIN_ROLES`（11 条）；`test/roles.test.ts:47` 断言 11、`test/skills-repo.test.ts:60` 断言 12 |
| `:70`、`:109` | `Panel.tsx` 四页：计划 / 成员 / 记忆 / 角色 | `src/client/Panel.tsx:84-90` 三页：任务 / 历史 / 记忆 |
| `:88` | config「轮询 5s」 | `src/shared/const.ts:26,29`：活跃 `PANEL_ACTIVE_MS = 2000` / 空闲 `PANEL_IDLE_MS = 5000`，客户端单 timer 按活跃度切档（`src/client/state.ts:118-119`） |
| `:93`、`:119` | 角色 CRUD 落盘 `<dataRoot>/roles/*.md` | 实际 `roles/<id>.json`：`src/host/roles/repo.ts:2,59`；`README.md:111` 也写 `.json` |

影响：`AGENTS.md` §2 要求新成员「先读文档索引、不要自行全量探索」；架构总览是模块契约入口，照它写代码或验收会找错工具集、路由、存储路径、面板页数，并误判「哪些能力已有」。

最小修法：定点替换 `:12` 的挂载名与页数、`:56`/`:58`/`:60` 目录树注释、`:70`、`:88`、`:92`、`:93`、`:101`、`:109`、`:119`。不重写其他小节，不新增章节。

风险：低（纯文档）。注意 `:202` 历史验证表里的 `conversation.composer.dock` 是当时的宿主机样证据，不在本卡替换范围，避免把历史记录改错。

验收建议：`grep -q 'conversation.input.left'`、`grep -q 'roles/<id>.json'`、`grep -q '9 个工具'` 对 `ARCHITECTURE.md` 成立（以落笔后的实际措辞为准）。

### P0-3 `AGENTS.md` 顶部版本戳与包元数据矛盾

文件（1）：`AGENTS.md`

证据：

- `AGENTS.md:10`：「当前版本：0.1.0 脚手架（2026-10-30）」。
- `package.json:4`：`"version": "0.2.26"`；`README.md:7` / `README.en.md:7` 均写 `dsh-auto-team@0.2.26`；`AGENTS.md` 变更记录最后一条也是 v0.2.26（2026-12-08）。
- 顺带核实：`AGENTS.md:56` 的「当前 1592 例」与实测 `tests 1592`（1591 pass + 1 skip）一致，**不是**矛盾，不要改。

影响：本文件是「任何新加入的 Agent 必须先通读」的入口；首屏版本号错近两个大版本，容易让成员按脚手架期假设判断，也会在报告/验收文案里引用错版本。

最小修法：`AGENTS.md:10` 改为「当前版本：0.2.26（2026-12-08）」；或改成不写死版本、指向 `package.json#version` 这一单一来源（后续发布不再需要改 AGENTS）。

风险：低（一行文档）。验收：`! grep -q '0.1.0 脚手架' AGENTS.md`。

## P1（只登记，本轮不改）

| id | 证据（path:line） | 问题与影响 | 建议最小修法 | 风险 |
|---|---|---|---|---|
| P1-1 | `src/shared/const.ts:52-59`；`src/host/team/auto-dispatch.ts:15`；对照 `src/host/team/auto-dispatch.ts:189-209`、`AGENTS.md:101` | 注释称连续失败达到 `AUTO_DISPATCH_RETRY_LIMIT` 后「停止自动重试，直到用户显式动作才 reset()」，实际 v0.2.23 起是 `AUTO_DISPATCH_COOLDOWN_MS` 冷却后 `stalled()` 到期清零并自动重试一次（`stalledUntil.set(runId, now() + cooldownMs)` → 到期 delete + 重试）。只读注释会误判退避语义、写错测试或文档。 | 只改注释：改为「达上限后进入冷却，到期自动重试一次」；不动常量值与逻辑。 | 低（注释） |
| P1-2 | `src/host/config.ts:17-22` | `PANEL_POLL_MS = PANEL_ACTIVE_MS` 兼容别名在 `src/`、`test/` 中除定义外零引用，属死导出；保留会让人以为还有固定 5s 轮询或单一轮询常量。 | 删除 `:17-22` 的别名与注释；或标注 `@deprecated` 并加 grep 守卫确认无人引用。 | 低（无运行时引用） |
| P1-3 | `src/host/store.ts:1236-1242`（`SUMMARY_TERMINAL_STATUSES`）vs `src/host/team/dispatch.ts:1959-1965`（`TERMINAL_TASK_STATUSES`）；注释 `src/host/store.ts:1232`、`:311` | 同一终态集合两份手抄，注释自称「必须一致」，但全仓没有测试对比两者；新增终态只改一处会出现「任务已终结但左栏仍算 ongoing / 收口后仍留活跃任务」。 | 收敛为一处：把终态集合移到 `src/shared`（store 注释担心的只是不 import dispatch；它本就 import `shared/task-actions.ts`，见 `src/host/store.ts:32`），两侧同源 import；或至少加断言 `assert.deepEqual([...SUMMARY], [...TERMINAL])`。 | 低 |
| P1-4 | `test/r24-stale-reconcile.test.ts:516-517,524,528`；`README.md:168`、`README.en.md:168` | 该用例依赖开发机真实 `~/.dsh/auto-team/runs/run-mwa9n8xf-1c61.json`、`run-mwa9uuow-1c61.json`，缺文件则 `t.skip`。本机两文件都在所以 skipped=1；CI/新机器会 skipped≥2 且该用例不跑，README 宣称「1 skipped（只跳 R65_REAL_RUN）」只在开发机成立。 | 照 r65 做法（`test/r65-blocked-semantics.test.ts:52-64` 内联合成夹具 + `R65_REAL_RUN` 可选钩子）：把两份真实 run 脱敏后内联合成夹具，真实文件校验降为可选钩子；README 基线句同步。 | 低（测试夹具 + 文案）；保留真机回归价值到可选钩子 |
| P1-5 | `docs/teamflow/memory.md:7` | 数据落点写「角色 `~/.dsh/auto-team/roles/*.md`」，实际 `roles/<id>.json`（`src/host/roles/repo.ts:2,59`、`README.md:111`）。 | 只改这一处为 `roles/*.json`。 | 低 |
| P1-6 | `README.md:67`、`README.md:111`、`README.en.md:67` | 「内置 11 个角色 + 12 个技能，可改不可删」把「内置不可删」泛化到所有技能；实际只有 `builtin` 不可删（只提供恢复出厂），用户 imported/system/manual 技能可删且删除时摘除角色 `skillIds`（`docs/teamflow/memory.md:35`、`src/host/roles/skills-repo.ts:74,241`）。`README.md:111` 同款措辞。 | 改为「内置角色/技能可改不可删（技能可恢复出厂），自建角色与用户技能可删」；英文同步。 | 低（文案） |
| P1-7 | `test/wire.test.ts:621`（注释与断言消息「3 条内部路由合成 1 条」）vs `test/bridge.test.ts:1577`、`test/wire.test.ts:250` | 过期测试文案：`wire.test.ts:250` 已写「四条能力合并成一条 prefix 路由」，`:621` 仍写「3 条内部路由」，而实际内部路由 4 条（GET snapshot/memory/library + POST act）。断言值 `routes.length === 1` 本身仍对，只是消息误导后来者以为只有 3 条。 | 只改 `test/wire.test.ts:621` 的消息为「4 条内部路由合成 1 条」。 | 低（消息文案） |

## 已核实、不构成缺陷（避免下一轮重复排查）

- **README 中英一致性**：两份各 12 个标题一一对应、16 个 code fence、bash 代码块逐字相同；链接、图片、数字一致，未发现结构/命令差异。P0-1 的问题是中英两边**同时**过期。
- **测试数陈述**：`AGENTS.md:56`「当前 1592 例」与实测 `tests 1592`（1591 pass + 1 skip）一致；`README.md:168` 的 1591/0/1 基线在本开发机实测一致（但见 P1-4 的环境依赖）。
- **engines / Node**：`package.json:14` `node >=22.18`、`package.json` `dsh >=0.2.1-alpha.2 <0.3.0` 与 `README.md:7,92`、`README.en.md:7,92`、`ARCHITECTURE.md:17,26`、`.github/workflows/ci.yml:18-19`（node-version `22.18`）一致；`AGENTS.md` §4 的「node22」是同一大版本，不矛盾。
- **有意双份且有测试守卫的重复**：host `progressOf`（`src/host/plan/plan.ts:100`）与 client `runProgressOf`（`src/client/viewmodel.ts:865`）由 `test/r65-blocked-semantics.test.ts:483-492` 的 `progressParityGaps` 断言；client `SETTINGS_NUMERIC_LIMITS`/`CLIENT_DEFAULT_SETTINGS`（`src/client/ui.ts:442-462`）与 host `SETTINGS_LIMITS`/`DEFAULT_SETTINGS`（`src/host/config.ts:211`）由 `test/settings.test.ts:38` 起 deepEqual 守卫，客户端的范围提示也由 limits 派生（`src/client/ui.ts:464-468`）。
- **单一定义已收敛的常量**：`AUTO_DISPATCH_RETRY_LIMIT`、`PLUGIN_ID`、`BRIDGE_ROUTE`、`PANEL_ACTIVE_MS`/`PANEL_IDLE_MS` 均只在 `src/shared/const.ts` 定义；`src/host/config.ts:10` 仅 re-export；client API 用 `BRIDGE_ROUTE`（`src/client/api.ts:31`）。`DEFAULT_MAX_CONCURRENT=3`、`MAX_CONCURRENT_LIMIT=8`、`MEMORY_INJECT_BUDGET=4000` 只在 `src/host/config.ts:25,28,31` 定义。
- **单次出现导出多数不是死代码**（仅文件内自用）：`src/client/tabs/rows.ts:370 resetTabMemory`、`src/client/viewmodel.ts:2840 FLOW_STAGE_HEIGHT`（历史验收已登记未接线，P3）、`:4014 memberCountOfRole`、`:4044 roleCardMultiMemberReasonOf`、`src/host/adapters.ts:1606 onAgentCreated`、`src/host/memory/entries.ts:477 parseEntryLine`、`:860 DEFAULT_MAX_ENTRIES_PER_FILE`、`src/host/memory/repo.ts:437 entryViewsOf`、`src/host/team/messages.ts:52,57 messageForTask/messageForMember`；真正全仓零引用的只有 P1-2 的 `PANEL_POLL_MS`。
- **任务状态表 / 动作允许集**：唯一来源 `src/shared/task-actions.ts`（状态中文标签、14 态 × 4 动作矩阵），host `src/host/bridge.ts` 与 client `src/client/viewmodel.ts:14` 同源读取，未见第二份拷贝。

## 未覆盖 / 未验证（不当作结论）

- 未逐条复核 `ARCHITECTURE.md` §8–§9 的宿主契约与「未完成清单」是否全部仍成立（本轮只核实 P0-2 表格中的行）。
- 未做真机 / 隔离宿主运行验证、未跑 typecheck/build（本卡只产出审计报告）。
- `src/host/roles/builtin.ts` 提示词与技能正文的措辞一致性、locale 文案一致性未在本轮逐字审。
- 历史任务夹（`docs/teamflow/<yyyy...>/`）内的旧数字/旧路径为当时快照，不再清理。

## 审计日志（命令与退出码）

- `pnpm test`（输出至 `/tmp/r70-audit-test.log`）：退出码 **0**；`tests 1592 / pass 1591 / fail 0 / skipped 1`。
- 本次报告验收命令：`test -s docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/02-cleanup-audit.md && grep -Eq ':[0-9]+' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/02-cleanup-audit.md && grep -q 'P0' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/02-cleanup-audit.md` → 退出码 **0**（写入后执行）。
