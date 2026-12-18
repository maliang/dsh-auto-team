# r83 删除队长提示词第 5 条并重排 — QA 独立验收报告（q1）

- 时间：2026-12-18
- 角色：QA 测试工程师（独立验收，非实现方）
- 被测对象：e1 改动 —— `src/host/prompt.ts:57` 删除原「5. 派发前提醒用户…」整行、原 6–10 条重排为 5–9；`test/captain.test.ts:162` 同步为 r83 断言；重建 `lib/index.js`（`lib/client.js` 不变）
- 依据：本任务卡（e1 已完成并通过门禁）
- 结论：**PASS**（本次任务门禁退出码 0；独立验收测试 6/6 通过；2 个变异均判红后按 sha256 还原；全量 2115 例 0 失败、2 例缺省 skip 的真机可选钩子；未验证项与限制见 §6）

## 1. 独立验收测试

新增 `test/r83-prompt-rule5-removed.test.ts`（6 例 `QA-R83-01`–`QA-R83-06`，独立夹具、不复用实现方 `test/captain.test.ts` 的夹具与断言）。

- 真实产出两条路径均覆盖：
  1. 直接调用 `captainSection(deps, 'r83q-session')`（`src/host/prompt.ts:31`，与生产同一函数）；
  2. 走 `registerCaptainPrompt(ctx, deps, sid)`（`src/host/prompt.ts:105`）→ 假宿主 `ctx.systemPrompt.section` 捕获注册对象 → 调用宿主拿到的 `text()`，并断言注册 `name='auto-team'`、`order=900`、`interpolate=false`、`text` 为函数，且文本与 `captainSection` 逐字一致。
- 关于任务卡里的 `buildSection`：`src/host/prompt.ts` 当前没有该导出（仅有 `captainSection`、`registerCaptainPrompt`、`captainModelLineOf`、`memoryLineOf`、`CAPTAIN_CONSTRAINTS`），故独立用例以实际生产导出 `captainSection` + `registerCaptainPrompt` 的真实产出为准；`sectionOf` 辅助函数与实现方同名但独立实现。
- 旧文案 token 在测试文件内按片段拼接（`['派发', '前提醒'].join('')` 等），避免判据自身制造「全仓残留」假命中。

| 用例 | 判定点 | 结果 |
|---|---|---|
| QA-R83-01 | 真实段落（enabled=true/false × 两条产出路径）不含旧文案：`派发前提醒`、`任务可在任务卡展开后暂停`、`maxConcurrent`、`面板「计划」页`、`取消后成员数为 0`，以及旧句其余残片（`角色与默认模型在设置页调整`、`超出的会排队等前置任务过门禁`、`派发后同一时刻在跑的任务数受`） | PASS |
| QA-R83-02 | 规则行恰 9 条，编号结构比较严格为 `[1,2,3,4,5,6,7,8,9]`、无重复、无缺号、无 `10.` 行、无 `0.` 行（`captainSection` 与注册路径双查） | PASS |
| QA-R83-03 | 重排落位：1–4 条内容不变；第 5 条以「5. 成员是**可续聊**的独立 Agent」开头并含 `auto_team_message`/`同一 memberId`；第 6 条门禁、第 7 条记忆、第 8 条面板状态来源、第 9 条以「9. **任务卡要小**」开头（含 ≤3 文件、>40 步、>60 步） | PASS |
| QA-R83-04 | 段落总长 `1646` 字符 ∈ (0, 2600]；必要条款仍在：启用开关（按会话启用、输入框工具条「自动团队」选项、`会直接返回「未启用」`、`auto_team_*`）、派发（`auto_team_plan`/`auto_team_dispatch`/必须带 plan 返回的 runId/派发后立即结束本轮）、门禁（完成必须过门禁/`auto_team_receipt`/转 rework）、记忆（公共与项目两轨/`auto_team_memory`）、状态来源（可视入口与唯一状态来源/结论与面板一致）、硬约束三条（不亲自干细活/只做三件事/不要同步等长任务） | PASS |
| QA-R83-05 | `registerCaptainPrompt` 注入宿主的文本与 `captainSection` 逐字一致、≤2600、编号 1..9、无旧文案；同一参数再次调用 `text()` 返回同一文本 | PASS |
| QA-R83-06 | 构建产物 `lib/index.js` 含重排后的第 5/6/7/8/9 条新文案、无 `10. **任务卡要小**`/`11. **任务卡要小**`；`lib/index.js` 与 `lib/client.js` 不含旧提醒独有句子片段 | PASS |

定向运行：`node --test test/r83-prompt-rule5-removed.test.ts` 退出码 `0`，`tests 6 / pass 6 / fail 0`（日志 `/tmp/r83-qa-targeted.log`）。

## 2. 门禁结论（实际执行，退出码）

cwd 均为仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---|---|
| `node --test test/r83-prompt-rule5-removed.test.ts`（修复产物断言范围后） | 0 | **6 tests / 6 pass / 0 fail**（`/tmp/r83-qa-targeted.log`） |
| `node --test test/captain.test.ts` | 0 | **18 tests / 18 pass / 0 fail**（含实现方 r83 用例，`/tmp/r83-qa-captain.log`） |
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过；仅 Node 引擎 WARN |
| `pnpm test` 全量 | 0 | **2115 tests / 2113 pass / 0 fail / 2 skipped**（`/tmp/r83-qa-full.log`，18.06s）。2 例 skip 为既有缺省真机可选钩子：R24_REAL_RUN、R65_REAL_RUN（日志 840、1237 行） |
| `pnpm build` | 0 | 双产物：`lib/client.js` 693.46 kB（gzip 177.43 kB）、`lib/index.js` 823.26 kB（gzip 270.13 kB）；rc=0（`/tmp/r83-qa-build.log`） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无报错 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无报错 |
| `npm pack --dry-run` | 0 | 9 文件：LICENSE、README.en.md、README.md、`cordis.patch.yml`（646 B）、`lib/client.js`、`lib/index.js`、`locale/en.json`、`locale/zh.json`、`package.json`；package 465.0 kB / unpacked 1.6 MB / shasum `70546841a773f9557512f880b97e8bb76279bc34`（`/tmp/r83-qa-pack.log`） |

环境：Node v26.11.1、pnpm 10.34.7；`WARN Unsupported engine: wanted {"node":"^24.22.3 || >=26.13.1"} (current: v26.11.1)` 为既有环境提示，不改变上述退出码与结果。

## 3. 变异自检（实际执行，判红后 sha256 还原）

变异前 `src/host/prompt.ts` 的 sha256：`8a1ee283fa0e12a780ef4b8fe40541d1f39239a571c134b3512307d9f88937f8`；备份 `/tmp/r83-prompt-qa.bak`，脚本 `trap` 兜底恢复，每次恢复后重算 sha256 与变异前一致。

| 变异 | 操作（临时改 `src/host/prompt.ts`，跑完立即还原） | 命令 / 退出码 | 判红证据（关键输出尾部） | 还原 sha256 |
|---|---|---|---|---|
| M1 旧提醒行加回 | 在当前第 5 条（成员续聊）之前插回原「5. 派发前提醒用户：…maxConcurrent…」整行，形成 10 条规则 | `node --test test/r83-prompt-rule5-removed.test.ts` → **exit 1** | `tests 6 / pass 2 / fail 4`；红：QA-R83-01/02/03/05；`AssertionError: captainSection（enabled=true）不得残留已删除规则文案：派发前提醒`、`captainSection 规则行数量应为 9，实际 10`（`/tmp/r83-qa-m1.log`） | `8a1ee283…f88937f8`（前后一致，OK） |
| M2 仅删行不重编号 | 仅删当前第 5 条成员续聊整行，原 4→6 断层保留（不重编号） | `node --test test/r83-prompt-rule5-removed.test.ts` → **exit 1** | `tests 6 / pass 3 / fail 3`；红：QA-R83-02/03/05；`AssertionError: captainSection 规则行数量应为 9，实际 8`、`规则行数量必须为 9`、`注册文本的规则编号必须 1..9`（`/tmp/r83-qa-m2.log`） | `8a1ee283…f88937f8`（前后一致，OK） |

还原后复跑独立用例：`tests 6 / pass 6 / fail 0`；`git diff --stat -- src/host/prompt.ts` 仍为 `5 insertions(+), 6 deletions(-)`，实现源码未被 QA 永久改动。

## 4. AC 映射（任务卡要求 → 判定证据）

| 编号 | 验收要求 | 独立判定 | 结果 |
|---|---|---|---|
| R83-AC1 | 删除队长提示词原第 5 条「5. 派发前提醒用户…」整行 | QA-R83-01（段落内旧文案及残片全清）、QA-R83-02；`git diff` 仅 − 该行 | PASS |
| R83-AC2 | 原 6–10 条改为 5–9，编号连续无缺/无重/无 10 | QA-R83-02、QA-R83-03、QA-R83-05；M1/M2 变异均判红 | PASS |
| R83-AC3 | 第 5 条为成员续聊、第 9 条为任务卡要小 | QA-R83-03（并验证 6/7/8 条依次为门禁/记忆/面板） | PASS |
| R83-AC4 | 段落长度 ≤2600 且必要条款（启用开关/派发/门禁/记忆/状态来源）保留 | QA-R83-04（实际 1646 字符，六组必要条款 token 全在） | PASS |
| R83-AC5 | 同步 `test/captain.test.ts:162`（r13→r83 断言） | 审查实现方 diff：旧 r13 提醒断言替换为 r83 断言（9 条、[1..9]、第 5/9 条、长度）；`test/captain.test.ts` 18/18 通过；全量 2115 例通过 | PASS |
| R83-AC6 | 重建 `lib/index.js`、`lib/client.js` 不变 | QA-R83-06；构建前后 sha256：`lib/index.js=615eb3a050f0689934abfbab0784376f50ae4e8e6b9d31c6cb16fab4e75d998f`（≠ HEAD `d8e500e3…`，说明已重建；构建前后同值）、`lib/client.js=d8edfd18cb060489df9b3a3d825544fd1b544d3aec5e6a0c4c924603e5e57937`（= HEAD 同值，说明未变）；双产物 import 均 exit 0 | PASS |
| R83-AC7 | 全量门禁与 QA 报告（独立测试、PASS、退出码、变异、未验证项） | 本文 §2/§3/§6；最终验收命令见回执 | PASS |

实现方改动范围核对（`git diff --stat`，本次执行前）：`lib/index.js | 11 +++++------`、`src/host/prompt.ts | 11 +++++------`、`test/captain.test.ts | 26 ++++++++++++++--------`，无 client 源码/其它文件越界改动。

## 5. 工作树与产物核对

- 进入任务前 `git status --porcelain`：`M lib/index.js`、`M src/host/prompt.ts`、`M test/captain.test.ts`（仅 e1 三文件）。
- QA 完成后新增（仅我的写域）：`?? test/r83-prompt-rule5-removed.test.ts`、`?? docs/teamflow/2026-12-18-r83-prompt-drop-rule5/02-qa-report.md`；已跟踪改动仍只有上述 3 个文件，未改实现源码/实现方测试/client 源码。
- `lib/client.js` 构建前后 sha256 均为 `d8edfd…e57937`，与 `git show HEAD:lib/client.js | shasum -a 256` 相等；`lib/index.js` 构建前后均为 `615eb3…5d998f`（HEAD 为 `d8e500…a75a69`）。
- QA 运行 `pnpm build` 重新生成了两产物，但两者字节与构建前一致（sha256 不变）；未把构建产物提交或回退。
- 提示词段落（默认最小快照）：1646 字符、9 条编号规则；独立用例文件 6 例、`test/captain.test.ts` 仍 18 例。

## 6. 未验证项、限制与可接受偏差

**未覆盖 / 未验证**

1. **未做真机/宿主会话级端到端验证**：本卡是纯静态提示词文本改动，未启动真实 DSH 宿主观察系统提示词实际注入与会话响应；注册链路只用假 `ctx.systemPrompt.section` 捕获 + 调 `text()` 验证，产出与 `captainSection` 一致。真实模型在新编号提示词下的行为/遵循度未测（非文本级验收可判范围）。
2. **`buildSection` 不存在**：`src/host/prompt.ts` 无此导出，独立用例改用实际导出 `captainSection` 与 `registerCaptainPrompt`；若上游模板里的 `buildSection` 指其他模块，本仓对不上。
3. **bundle 断言范围限制**：`lib/index.js` 是整包产物，`maxConcurrent` 在其它模块是合法标识符、`面板「计划」页` 仍合法出现在无关 JSDoc（`src/host/store.ts:907`，bundle `lib/index.js:1119`）。因此这两个 token 的「清零」只在**提示词段落**内断言（QA-R83-01）；`lib/index.js`/`lib/client.js` 全文件只断言旧提醒独有句子片段（不含这两个 token）及新 5–9 条文案。QA-R83-06 已在注释中写明。
4. **产物确定性仅同机验证**：构建前后 sha256 一致证明本次构建未改变字节；未做跨机器/跨 Node 版本的逐字节复现。
5. **`lib/client.js` 未做逐行审阅**：「未变」的证据是 `git status` 无该文件、构建前后与 git HEAD 的 sha256 三者相等、且无旧提醒文案；本卡本身不涉及 client 源码改动。
6. **环境引擎 WARN 未消除**：pnpm 报 wanted Node `^24.22.3 || >=26.13.1`、current `v26.11.1`；全部门禁仍 exit 0，属既有环境提示。

**可接受偏差（不影响通过）**

- e1 原验收命令中的 `**` 在 BSD grep BRE 下被当非法重复量词导致假红，已改为 `grep -F` 固定串匹配（退出码 0）；固定串匹配会把 `*` 按字面比对，语义更严格，判定有效。

**流程说明**

- 上游交接要求先对 e1 用 `auto_team_review` 下结论；实际查询时 e1 已是「已通过」状态（`auto_team_review` 返回 `BAD_REQUEST: 只有待验收（review）的任务能下验收结论`），未由我重复评审；本报告只针对新任务 q1 的独立验收。
