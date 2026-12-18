# r83 删除队长常驻提示词第 5 条并重排规则 · 发布记录（v0.3.9）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.8 → **0.3.9**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-18 |
| 任务夹 | `docs/teamflow/2026-12-18-r83-prompt-drop-rule5/` |
| 依据 | `02-qa-report.md`（q1 QA 独立验收，结论 **PASS**，6 例独立测试 `QA-R83-01`–`QA-R83-06`，2 个变异 M1/M2 均判红后按 sha256 还原） |
| 记录人 | docs-w1-yif7zo（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；`pnpm typecheck`、定向测试、全量 `pnpm test` 为本任务（w1）实测（见 §3.1）；`pnpm build` / 双产物 import / `npm pack --dry-run` 证据来自 q1（`02-qa-report.md` §2）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.8）

### 1.1 队长常驻提示词：删除第 5 条派发提醒，规则重排为 1–9（`src/host/prompt.ts`）

- **删除整行**：原第 5 条 `5. 派发前提醒用户：任务可在任务卡展开后暂停/跳过/取消或改验收，角色与默认模型在设置页调整；派发后同一时刻在跑的任务数受 maxConcurrent 限制（默认 3），超出的会排队等前置任务过门禁。`（改动前位于 `src/host/prompt.ts:57`）整行删除。
- **重排落位**（改动后 `src/host/prompt.ts:53-63` 的规则行）：第 1–4 条内容不变；原 6–10 条依次改为 5–9：
  - 第 5 条 = 成员是**可续聊**的独立 Agent（`auto_team_message` / 同一 memberId / 面板「继续」或 `resume`）；
  - 第 6 条 = **完成必须过门禁**（`auto_team_receipt` 唯一入口，失败转 rework）；
  - 第 7 条 = 团队记忆公共/项目两轨（`auto_team_memory`）；
  - 第 8 条 = 面板是唯一状态来源、结论与面板一致；
  - 第 9 条 = **任务卡要小**（≤3 文件、标题带 `path:line`、>40 步拆卡、>60 步设计改小）。
- **编号约束**：规则行恰 9 条、编号严格 `[1,2,3,4,5,6,7,8,9]`，无重复、无缺号、无 `10.` 行；常驻段落总长仍 ≤2600 字符（默认最小快照实测 **1646 字符**，q1 证据）；启用开关 / 派发 / 门禁 / 记忆 / 状态来源等必要条款全部保留。
- **为什么**：按 r83 需求删除「派发前提醒」这条常驻提示词规则，并把规则编号收敛为连续的 1–9；旧文案与旧编号不再出现在队长提示词中，避免规则编号断层或残留过期提醒。
- **常驻提示词何时生效（重要）**：常驻段落由 `registerCaptainPrompt`（`src/host/prompt.ts:105`）在插件加载时注册（`src/host/index.ts:996` 调用 `registerCaptainPrompt(ctx, { bridge }, DEFAULT_SESSION)`），文本来自 `captainSection`（`src/host/prompt.ts:31`，同一次注册内按 1.5s TTL 缓存）。宿主在**会话创建 / 宿主加载时固化**系统提示词：**已存在的旧会话不会自动刷新成新词，必须重载宿主并新开会话**才会用上 r83 的 1–9 规则文本；旧会话继续看到旧文案属预期，不是安装失败。回滚同理（重载宿主 + 新开会话才会看到旧词）。

### 1.2 测试：r13 断言迁移 + 新增独立 QA 用例与变异

- **实现方断言迁移**：`test/captain.test.ts:162` 的原 r13 用例（断言第 5 条含 `maxConcurrent` 等派发提醒关键词）替换为 r83 用例：旧提醒文案 token 全部不得出现（`派发前提醒`、`任务可在任务卡展开后`、`maxConcurrent`、`面板「计划」页`、`取消后成员数为 0`）；规则行恰 9 条、编号 `[1..9]` 连续；第 5 条以「5. 成员是**可续聊**的独立 Agent」开头；第 9 条以「9. **任务卡要小**」开头；段落长度 ≤2600。
- **新增 QA 独立验收**：`test/r83-prompt-rule5-removed.test.ts`（6 例 `QA-R83-01`–`QA-R83-06`，独立夹具、不复用实现方夹具）。覆盖两条真实产出路径：直接调用 `captainSection(deps, 'r83q-session')`；以及 `registerCaptainPrompt` → 假宿主 `ctx.systemPrompt.section` 捕获 → 调 `text()`，并断言注册 `name='auto-team'`、`order=900`、`interpolate=false`、`text` 为函数且文本与 `captainSection` 逐字一致。用例另断言 `lib/index.js` 含新 5–9 条文案、无旧提醒独有句子片段，`lib/client.js` 不含旧提醒独有片段。**说明**：任务卡提到的 `buildSection` 导出在当前 `src/host/prompt.ts` 中不存在，QA 以实际生产导出 `captainSection` + `registerCaptainPrompt` 为准（`02-qa-report.md` §1）。
- **QA 变异自检**（2 个，均判红后恢复，`src/host/prompt.ts` sha256 前后一致 = `8a1ee283fa0e12a780ef4b8fe40541d1f39239a571c134b3512307d9f88937f8`）：
  - M1 旧提醒行加回（当前第 5 条前插回原整行，形成 10 条）：`node --test test/r83-prompt-rule5-removed.test.ts` → exit 1，`tests 6 / pass 2 / fail 4`；
  - M2 仅删行不重编号（删当前第 5 条成员续聊整行，保留 4→6 断层）：同命令 → exit 1，`tests 6 / pass 3 / fail 3`。
- **全量基线**：r82（v0.3.8）**2109 例（2107 通过 / 0 失败 / 2 skip）** → r83（v0.3.9）**2115 例（2113 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子 `R24_REAL_RUN`、`R65_REAL_RUN`）**，新增 6 例（QA 独立用例），`test/captain.test.ts` 仍 18 例。w1 本任务全量实测见 §3.1（以本次实测输出为准）。

### 1.3 产物与文档

- **构建产物**：q1 执行 `pnpm build` 重建 `lib/index.js`（sha256 `615eb3a050f0689934abfbab0784376f50ae4e8e6b9d31c6cb16fab4e75d998f`，≠ HEAD 的 `d8e500e3…`，含 r83 新文案）；`lib/client.js` 未变（sha256 `d8edfd18cb060489df9b3a3d825544fd1b544d3aec5e6a0c4c924603e5e57937`，= HEAD）。构建前后两产物字节一致，双产物 `import` 均 exit 0。
- **源码范围**：本次实现只改 `src/host/prompt.ts`（11 行：5 删 6 增）、`test/captain.test.ts`（26 行）、重建 `lib/index.js`；`src/client/**`、`src/shared/**`、`src/host` 其它模块零改动，无数据迁移、无 schema 版本变化、无新增路由或持久化字段。
- **发布元数据**：`package.json#version` `0.3.8`→`0.3.9`；`README.md` / `README.en.md` 顶部版本 `dsh-auto-team@0.3.9`、升级段（旧版 `0.3.8` → 确认 `0.3.9`）与测试基线（2113 通过 / 2115 例 / 2 skipped）同批更新；`AGENTS.md` 验证命令注释改为 2115 例并在 §5 追加 2026-12-18 R83 条；本记录由 w1 新建。w1 **未改源码、未改 `lib/`**。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。定向用例可复制执行：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
node --test test/captain.test.ts test/r83-prompt-rule5-removed.test.ts
# 期望退出码 0：tests 24 / pass 24 / fail 0
```

| AC | 可观测结果（摘要） | 判定方式（QA 用例 / 命令，期望全 PASS） | 结果 |
|---|---|---|---:|
| AC-1 | 原第 5 条「派发前提醒用户…」整行已删除；提示词段落不含旧文案及其残片（`派发前提醒`、`任务可在任务卡展开后暂停`、`maxConcurrent`、`面板「计划」页`、`取消后成员数为 0`、`角色与默认模型在设置页调整`、`超出的会排队等前置任务过门禁`、`派发后同一时刻在跑的任务数受`） | `QA-R83-01`（`captainSection` 与注册路径双查）；`git diff -- src/host/prompt.ts` 仅 − 该行 | PASS |
| AC-2 | 规则行恰 9 条，编号结构严格 `[1,2,3,4,5,6,7,8,9]`，无重复 / 缺号 / `10.` 行 / `0.` 行 | `QA-R83-02`、`QA-R83-05`；实现方 `test/captain.test.ts` r83 用例；M1/M2 变异均判红 | PASS |
| AC-3 | 第 1–4 条内容不变；第 5 条为成员续聊（`auto_team_message` / 同一 memberId）；第 6 条门禁、第 7 条记忆、第 8 条面板状态来源、第 9 条为任务卡要小（≤3 文件 / >40 步 / >60 步） | `QA-R83-03`；`test/captain.test.ts` r83 用例 | PASS |
| AC-4 | 段落总长 ∈ (0, 2600]（默认最小快照实测 1646 字符），必要条款仍在：启用开关、派发（`auto_team_plan`/`auto_team_dispatch`/runId/派发后立即结束本轮）、门禁、记忆、状态来源、三条硬约束 | `QA-R83-04` | PASS |
| AC-5 | 实现方断言迁移：`test/captain.test.ts:162` 的 r13 断言改为 r83 断言（旧 token 清零、9 条、第 5/9 条、长度），文件 18 例全过 | 审查 `git diff -- test/captain.test.ts`；`node --test test/captain.test.ts` 期望 18/18 | PASS |
| AC-6 | 新增独立 QA 用例 `test/r83-prompt-rule5-removed.test.ts`（6 例）；覆盖真实产出两条路径；注册 `name='auto-team'`/`order=900`/`interpolate=false`、注册文本与 `captainSection` 逐字一致、重复调用 `text()` 幂等 | `node --test test/r83-prompt-rule5-removed.test.ts` 期望 6/6；`02-qa-report.md` §1 | PASS |
| AC-7 | `lib/index.js` 已重建且含重排后的第 5–9 条新文案、无旧提醒独有句子片段（`lib/index.js` 其它模块的 `maxConcurrent`、`面板「计划」页` 合法保留，仅提示词段落内清零）；`lib/client.js` 未变且不含旧提醒独有片段；双产物 `import` exit 0 | `QA-R83-06`；sha256 对照（见 §1.3）；`node --input-type=module -e "await import('./lib/index.js')"`、`...('./lib/client.js')` | PASS |
| AC-8 | 变异自检：M1 旧提醒行加回、M2 只删行不重编号，均被独立用例判红（exit 1，分别 4 红 / 3 红），恢复后 sha256 一致且独立用例 6/6 | `02-qa-report.md` §3（q1 证据） | PASS |
| AC-9 | 全量质量门禁：`pnpm typecheck` exit 0；全量 `pnpm test` exit 0（w1 实测 **2115 例 / 2113 通过 / 0 失败 / 2 skipped**）；`pnpm build` 双产物、双产物 import、`npm pack --dry-run` 9 文件（q1 证据）；`02-qa-report.md` 结论 PASS | §3.1（w1 实测）+ `02-qa-report.md` §2（q1） | PASS |
| AC-10 | 发布元数据同批：`package.json#version` 为 `0.3.9`；`README.md` / `README.en.md` 顶部 `dsh-auto-team@0.3.9`、升级段确认 `0.3.9`、基线（2113 通过 / 2115 例 / 2 skipped）双语一致；`AGENTS.md` 验证命令注释为 2115 例并追加 R83 条（规则编号 5–9 变更、断言迁移、基线、旧会话不刷新的注意）；本记录含「第 5 条」「新开会话」 | `grep -q '"version": "0.3.9"' package.json`；`grep -q 'dsh-auto-team@0.3.9' README.md README.en.md`；`node --test test/r33-readme-guard.test.ts`（期望 exit 0） | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（w1）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `node --test test/captain.test.ts test/r83-prompt-rule5-removed.test.ts` | 0 | 24 例：24 pass / 0 fail / 0 skipped |
| `pnpm test > /tmp/r83-w1-full.log 2>&1` | 0 | 2115 例：2113 pass / 0 fail / 2 skipped（见下方尾部） |
| `node --test test/r33-readme-guard.test.ts` | 0 | 双语 README 版本号 / 命令 / 结构守卫通过 |

全量尾部（`tail -8 /tmp/r83-w1-full.log`；w1 于 2026-12-18 按任务卡验收命令整链实测，退出码 0）：

```text
ℹ tests 2115
ℹ suites 0
ℹ pass 2113
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 14939.488125
```

全量门禁整链（任务卡验收命令原文，期望退出码 0）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck && test -f docs/teamflow/2026-12-18-r83-prompt-drop-rule5/03-release-notes.md && grep -q '第 5 条' docs/teamflow/2026-12-18-r83-prompt-drop-rule5/03-release-notes.md && grep -q '新开会话' docs/teamflow/2026-12-18-r83-prompt-drop-rule5/03-release-notes.md && node -e "const v=require('./package.json').version;if(v!=='0.3.9')process.exit(1)" && pnpm test > /tmp/r83-w1-full.log 2>&1; rc=$?; tail -8 /tmp/r83-w1-full.log; exit $rc
```

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：Node v26.11.1 / pnpm 10.34.7，已 pnpm install）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向：实现方 captain 断言 + QA 独立验收，期望退出码 0、tests 24 / pass 24 / fail 0
node --test test/captain.test.ts test/r83-prompt-rule5-removed.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 源码不变量：提示词规则编号 5 为成员续聊、9 为任务卡要小，旧提醒文案不在 prompt.ts，期望退出码 0
grep -q "'5. 成员是\*\*可续聊\*\*的独立 Agent" src/host/prompt.ts \
  && grep -q "'9. \*\*任务卡要小\*\*" src/host/prompt.ts \
  && ! grep -q '派发前提醒' src/host/prompt.ts \
  && ! grep -q 'maxConcurrent' src/host/prompt.ts

# 4) 发布元数据一致，期望退出码 0
grep -q '"version": "0.3.9"' package.json \
  && grep -q 'dsh-auto-team@0.3.9' README.md README.en.md \
  && node --test test/r33-readme-guard.test.ts

# 5) 全量：期望退出码 0，尾部 tests 2115 / pass 2113 / fail 0 / skipped 2
pnpm test > /tmp/r83-w1-full.log 2>&1; rc=$?; tail -8 /tmp/r83-w1-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 q1，`02-qa-report.md` §2）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/client.js` 693.46 kB（gzip 177.43 kB）；`lib/index.js` 823.26 kB（gzip 270.13 kB）；构建前后两产物 sha256 一致 |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载（无输出、无异常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载（`window.__ModuleLoader__` 守卫成立） |
| `npm pack --dry-run` | 0 | 9 个文件：`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`；package 465.0 kB / unpacked 1.6 MB |

基线变化说明：r82（v0.3.8）2109 例（2107 通过 + 2 skip）→ r83（v0.3.9）实测 **2115 例（2113 通过 + 0 失败 + 2 skip）**；新增 6 例（QA 独立用例 `test/r83-prompt-rule5-removed.test.ts`），`test/captain.test.ts` 仍 18 例（r13 断言改写为 r83，不增删例数）。

## 4. 升级与回滚预案

### 4.1 升级本地 profile（**必须重新 add/install**）

`lib/` 是 `file:` 安装源；只把 `lib/` 硬链进 profile 不会更新 profile 里 `dsh-auto-team/package.json` 的版本（仍是旧版 `0.3.8`），宿主界面会继续读旧产物。本机 DSH 内置 pnpm `11.28.5`（PATH 上的 `pnpm --version` 实测为 `10.34.7`，`pnpm` 命令用哪个以本机 shell 为准）。最短路径（`lib/` 已是 r83 产物，q1 已执行 `pnpm build`）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
export REPO="$(pwd)"
cd ~/.dsh/profiles/desktop
pnpm remove dsh-auto-team
pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望："version": "0.3.9"
```

之后**重载宿主并刷新 GUI，再新开一个会话**（旧会话的常驻提示词已固化，不会自动换成 r83 的 1–9 规则）。若 `grep` 只剩 `dependencies` 一行（缺 `dsh.profile.bundles`），按 README「安装」段把 `"dsh-auto-team"` 补进数组再重启。

验证升级生效：新开会话后，队长提示词中规则为 1–9 条、第 5 条是成员续聊、第 9 条是任务卡要小、不含「派发前提醒」；或在仓库根跑 `node --test test/captain.test.ts test/r83-prompt-rule5-removed.test.ts`（期望 24/24 通过）。

### 4.2 回滚目标：v0.3.8（r82）

r83 无数据迁移、无 schema 版本变化、无新增持久化字段、无新增 HTTP 路由；只改队长常驻提示词文本 `src/host/prompt.ts`（`captainSection` 的规则数组）、`test/captain.test.ts` 的 r13→r83 断言、`lib/index.js` 与新增 QA 测试；无数据不可逆点。回滚风险只在提示词文本 / 测试 / 产物层。

1. **整体回退到 v0.3.8（推荐）**：
   - 若 r83 已单独提交：`git revert <r83 提交>`；若仍在工作树（未提交、且混有并行 run 改动）：**按文件 / 按 hunk 回退，不要整文件 checkout**。r83 负责的改动：`src/host/prompt.ts`（恢复被删的原第 5 条派发提醒整行，把当前 5–9 条改回 6–10 条）；`test/captain.test.ts`（把 r83 断言恢复为 r13 的「第 5 条派发提醒 / 任务卡 / 设置页 / 暂停 / 跳过 / 取消 / 改验收 / maxConcurrent」断言）；删除 `test/r83-prompt-rule5-removed.test.ts`；回退源码后重跑 `pnpm build` 重建 `lib/index.js`（`lib/client.js` 不因 r83 变化，保持不动）。
   - 回退后同步：`package.json` 版本改回 `0.3.8`，两份 README 顶部版本与升级段改回 `0.3.8`、测试基线改回 2109 例（2107 通过 / 2 skipped），`AGENTS.md` 验证命令注释改回 2109 例并删除 §5 的 R83 条目，删除本任务夹 `03-release-notes.md`（或保留并在顶部标注「已回退」）。
   - 重新安装到 profile（同 §4.1 的 `pnpm remove` + `pnpm add "file:$REPO"`），`grep -n '"version"' node_modules/dsh-auto-team/package.json` 期望 `0.3.8`；**重载宿主并新开会话**后旧提示词（1–10 条、含派发提醒）才会重新生效。
   - 验证：`pnpm typecheck && pnpm test && pnpm build` 退出 0，双产物 `import` 退出 0；仅 r83 回退时测试数应回到 2109 例（2107 通过 / 2 skipped），以回退完成后的实际输出为准。
2. **只回退提示词文案、保留 QA 测试**：不可行——`test/r83-prompt-rule5-removed.test.ts` 与 `test/captain.test.ts` 的 r83 断言会直接判红（正是 M1/M2 变异证明的行为）；必须同时恢复 r13 断言并删除 r83 独立用例。
3. **紧急止血（不重建即可）**：把 `lib/index.js` 回退到 v0.3.8 产物（从 v0.3.8 提交/备份恢复，例如 `git show <v0.3.8 提交>:lib/index.js > lib/index.js`，需替换为真实提交号），按 §4.1 重新 `pnpm add "file:$REPO"`，重载宿主并新开会话，队长提示词即回到 r82 的 1–10 条文案；此时 `src/` 与 `lib/` 会短暂不一致，事后必须补做第 1 步并 `pnpm build` 对齐。`lib/client.js` 不因 r83 变化，无需回退。

## 5. 范围外 / 已知限制 / 风险

1. **旧会话不会刷新常驻提示词（升级注意事项）**：常驻提示词在会话创建 / 宿主加载时固化；只重载宿主不新开会话，旧会话仍显示旧文案（1–10 条含派发提醒）。必须「重载宿主 + 新开会话」才会用上 r83 的 1–9 规则；这不是安装失败，也不要据此判断版本未生效。
2. **未做真机 / 真实模型端到端验证**：本卡是纯静态提示词文本改动，QA 未启动真实 DSH 宿主观察系统提示词实际注入与会话响应；注册链路只用假 `ctx.systemPrompt.section` 捕获 + 调 `text()` 验证，产出与 `captainSection` 一致。真实模型在新编号提示词下的行为 / 遵循度未测（`02-qa-report.md` §6）。
3. **`buildSection` 导出不存在**：`src/host/prompt.ts` 当前没有 `buildSection` 导出，QA 以实际生产导出 `captainSection` 与 `registerCaptainPrompt` 为准；若上游模板里的 `buildSection` 指其他模块，本仓对不上。
4. **bundle 断言范围限制**：`lib/index.js` 是整包产物，`maxConcurrent` 在其它模块是合法标识符、`面板「计划」页` 仍合法出现在无关 JSDoc（`src/host/store.ts:907`）。因此这两个 token 的「清零」只在**提示词段落**内断言（`QA-R83-01`）；`lib/index.js`/`lib/client.js` 全文件只断言旧提醒独有句子片段及新 5–9 条文案（`QA-R83-06`）。
5. **产物确定性仅同机验证**：构建前后 sha256 一致证明本次构建未改变字节；未做跨机器 / 跨 Node 版本的逐字节复现。
6. **2 例全量 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子缺省不跑，属既有基线。
7. **环境引擎 WARN 未消除**：pnpm 报 wanted Node `^24.22.3 || >=26.13.1`、current `v26.11.1`；全部门禁仍 exit 0，属既有环境提示。
8. **并行 run 未验收部分**：工作树里其它改动不在本记录验收范围；回退 `src/host/prompt.ts`、`test/captain.test.ts`、`lib/index.js` 时须按 hunk 处理，避免误伤并行改动。
