# r77 顶部 run 卡选中回落 · 发布记录（v0.3.3）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.2 → **0.3.3**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r77-run-card-selection/` |
| 依据 | `02-qa-report.md`（QA 独立验收 x3，结论通过，按 r79 定稿契约验收）及 x2/x3 上游门禁证据 |
| 记录人 | docs-x4-1jf167（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、README/AGENTS 与本记录已更新；typecheck、全量测试、双产物构建、node import、pack 校验通过。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm；提交与真机灰度由队长/主 agent 执行。 |

## 1. 变更点（相对 v0.3.2）

- **顶部 run 卡选中回落到当前可见行**（`src/client/nav.ts:332 activeRunRowsOf`）：有效选中只取候选内的 run，顺序为 `storeSelected`（在候选内）→ `currentRunId`（在候选内）→ `rows[0]`；候选变化后，原先选中的 run 从顶部候选消失（例如选中 A 已完成、候选只剩 B）时，`selectedRunId` 自动回落到 `B`，`rows[].selected` 与 `selectedRunId` 始终一致，A 不会被塞回 `rows`。候选集合口径不变：仅进行中任务 >0 的 run 才被列入，全无进行中任务时只列最新一条。
- **下方内容跟随有效选中**（`src/client/tabs/TasksTab.tsx`）：按 r79 定稿契约，顶部选中来源为 `props.selectedRunId`、点击走 `props.selectRun`；有效选中 B 与 `snapshot.runId`（仍为 A）不一致时渲染既有「正在读取历史 run」加载态，**任何一帧都不出现 A 的任务内容**，store 交付 B 的快照后才渲染 B 的内容。
- **历史详情不被打断**（`src/client/tabs/TasksTab.tsx`、`src/client/state.ts`）：`detailRunId` 仅用于历史页 drill-in；用户从历史页显式打开的历史 run 详情不会被候选变化/快照刷新强行切换，也不触发 `openRun`/`closeRun`。`state.ts` 的 `loadLibrary` 成功 / 失败 `.then` / `catch` 三个回写分支增加 `view.detailRunId !== key` 守卫（`key` 非空时），历史详情的迟到成功或失败响应不再覆盖用户已切走的视图；`selectRun`/`closeRun` 语义不变。
- **r76 任务列表全量语义不变**：`src/client/viewmodel.ts` 的 `taskOverviewOf` 仍为全量分组（未完成组含 cancelled/skipped、已完成组列全部 done）；顶部任务卡 `activeRunRowsOf` 的原口径不回归，由 `test/r76-task-list-restore-qa.test.ts` 持续锁定。
- **测试**：新增实现方 `test/r77-run-card-selection.test.ts`（9 例）与 QA 独立验收 `test/r77-run-card-selection-qa.test.ts`（18 例，自带夹具/React 静态渲染垫片，不复用实现方断言；覆盖候选消失回落、`TasksTab` 内容跟随与加载态、历史 drill-in 不被打断、加载失败不循环不串旧 run、迟到响应竞态、r76 全量分组与顶部卡候选口径不回归）；迁移 `test/r57-run-scoped-jump.test.ts`（r79 契约）；全量基线由 1902 例升至 **1991 例**（见 §4 说明）。
- **文档/元数据**：`package.json` 版本 `0.3.2` → `0.3.3`；`README.md`、`README.en.md` 顶部版本与测试基线（1991 例 / 1989 通过 / 0 失败 / 2 skipped，日期 2026-12-17）更新；`AGENTS.md:56` 用例数与 §5 追加 2026-12-17 v0.3.3 记录；本发布记录。`AGENTS.md` 文末 TeamFlow 托管区未动。
- **范围提示**：本工作树同时含并行 run（r78、r79 等）对 `src/`、`test/`、`lib/` 与各自 `docs/teamflow/` 的未提交改动；本记录只声明 r77 验收范围内的行为与证据，提交哪些文件由队长按工作树现状裁定。x4 自身只改版本号与文档，未改产品源码。

## 2. 产物清单与入口

- 包：`dsh-auto-team@0.3.3`；`package.json#files` = `lib`、`cordis.patch.yml`、`README.md`、`locale/*.json`（`LICENSE`、`README.en.md` 由 npm 自动收录）。
- 入口：
  - `lib/index.js`：宿主入口（ESM，node22 目标）；本次 r77 未改宿主源码，工作树中该文件为并行 run 改动后的构建产物。
  - `lib/client.js`：client 入口（CJS + `__ModuleLoader__` 套壳，保留 `typeof window !== "undefined" && window.__ModuleLoader__` 守卫）；x3 QA 核对时构建两次哈希一致（`bce1c43b…` 后缀同，10:35 之后 `src/` 若再变需由对应 run 负责人重新 `pnpm build`）。
  - `cordis.patch.yml`：`name: dsh-auto-team`（包根名，未变）。
- `npm pack --dry-run` 预期 9 个文件：`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`；必需三件 `lib/index.js` / `lib/client.js` / `cordis.patch.yml` 必须在包内（本任务未改包内容结构，发布前由队长复跑确认）。

## 3. 环境与兼容性

- 实测环境：macOS，Node `v26.11.1`，pnpm `10.34.7`。pnpm 打印既有告警 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"} (current: {"node":"v26.11.1","pnpm":"10.34.7"})`；`engines` 声明本次未改，本机 Node 低于声明范围但 typecheck/测试/构建/import 均通过。
- 兼容声明（未改）：Node `^24.22.3 || >=26.13.1`、DSH `>=0.3.0-rc.2 <0.4.0`、client 运行时 React 19（peer `^19.3.1`，由宿主提供）。
- 本版本无存储 schema、数据迁移、环境变量、端口或权限变更；改动集中在 `src/client`（选中逻辑与详情视图）、测试与文档，回滚无需数据兼容处理或降级迁移。
- 依赖：`package.json` 仅 `version` 字段由 x4 变更，lockfile 未动。

## 4. 验证命令与结果

### 4.1 上游门禁证据（x2 / x3，直接投递）

| 来源 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| x2 实现方 | `pnpm test > /tmp/r77-x2-full.log 2>&1 && tail -3 /tmp/r77-x2-full.log && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && grep -q 'selectedRunId' lib/client.js` | 0 | 全量测试通过；双产物 import 无输出；`lib/client.js` 含 `selectedRunId` |
| x3 QA | `pnpm typecheck` | 0 | `tsc --noEmit` 无错误 |
| x3 QA | `node --test test/r77-run-card-selection-qa.test.ts` | 0 | `tests 18 / pass 18 / fail 0 / skipped 0` |
| x3 QA | `node --test test/r77-run-card-selection.test.ts test/r77-run-card-selection-qa.test.ts test/r76-task-list-restore-qa.test.ts test/r74-task-list-full.test.ts test/r18-task-list.test.ts test/task-overview.test.ts test/run-switcher.test.ts test/r57-run-scoped-jump.test.ts test/r18-run-cards.test.ts` | 0 | `tests 100 / pass 100 / fail 0 / skipped 0` |
| x3 QA | `pnpm test`（10:36 终版） | 0 | `tests 1979 / pass 1977 / fail 0 / skipped 2 / todo 0`（2 例缺省 skip 的真机可选钩子） |
| x3 QA | 变异自检 M1：把 `nav.ts` 有效选中注回旧逻辑后 `node --test test/r77-run-card-selection-qa.test.ts` | **1** | `tests 18 / pass 12 / fail 6`，已 `cmp` 逐字节恢复原文件 |
| x3 QA | `pnpm build`（两次：10:35:03 / 10:35:12） | 0 | 两次哈希一致；`lib/client.js` `bce1c43b…`、`lib/index.js` `bf126f6d…` |
| x3 QA | 两产物 `node --input-type=module -e "await import('./lib/index.js')"` / `./lib/client.js` | 0 / 0 | 无输出、无错误 |
| x3 QA | `node --test test/r57-run-scoped-jump.test.ts`（r79 负责人迁移后） | 0 | `tests 9 / pass 9 / fail 0` |

### 4.2 x4 收尾实测

| 命令（工作目录：仓库根） | 退出码 | 结果 |
|---|---|---|
| `pnpm test > /tmp/r77-x4-full.log 2>&1`（10:40，改 README/AGENTS 基线前实测） | 0 | `tests 1991 / pass 1989 / fail 0 / skipped 2 / todo 0`，`duration_ms 15920.618958`；跳过的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个缺省不跑的真机可选钩子 |
| `node --test test/r33-readme-guard.test.ts > /tmp/r77-x4-readme.log 2>&1 && tail -3 /tmp/r77-x4-readme.log && grep -q '"version": "0.3.3"' package.json && test -f docs/teamflow/2026-12-17-r77-run-card-selection/03-release-notes.md && pnpm typecheck`（任务卡原文门禁，本记录落盘后执行） | 0 | README 守卫全绿（见 §4.3 落盘结果）、版本号与记录文件存在、`tsc --noEmit` 无错误 |

- **基线数字说明**：x3 QA 10:36 的全量实测是 1979 例 / 1977 通过 / 0 失败 / 2 skipped；之后并行 r78 的 QA 测试文件（`test/r78-flow-role-recurrence-qa.test.ts`，12 例）于 10:38:28 落盘，x4 在 10:40 复测得到 1991 / 1989 / 0 / 2。README/AGENTS 的「当前基线」以最新一次实测 1991 例记录，并在 AGENTS §5 同时保留 1979 的历史实测点。
- 本任务未改产品源码，未重跑 `pnpm build` / `npm pack --dry-run`；产物一致性以 x3 QA 10:35 的核对为证据，发版前由队长按 §5 再确认。

### 4.3 收尾组合门禁（任务卡原文）

```bash
node --test test/r33-readme-guard.test.ts > /tmp/r77-x4-readme.log 2>&1 && tail -3 /tmp/r77-x4-readme.log && grep -q '"version": "0.3.3"' package.json && test -f docs/teamflow/2026-12-17-r77-run-card-selection/03-release-notes.md && pnpm typecheck
```

- 实测结果（2026-12-17 10:42，本记录落盘后在仓库根按原文执行）：**退出码 0**。`tail -3 /tmp/r77-x4-readme.log` 为 `skipped 0 / todo 0 / duration_ms 138.599`；同日志汇总为 `tests 7 / pass 7 / fail 0 / skipped 0`；`grep -q '"version": "0.3.3"'` 与 `test -f .../03-release-notes.md` 通过；`pnpm typecheck`（`dsh-auto-team@0.3.3`）退出 0、无输出。若后续重跑触发 README 守卫失败，按失败项修正文档后重跑整套。

## 5. 发布步骤（队长/主 agent 执行；逐条非 0 即失败停止）

以下命令在仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team` 执行；超时为执行预算，超过即按失败处理并先止损。当前工作树含并行 run 的改动，提交前先由队长确认纳入提交的文件范围。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
# 1) 类型检查：超时 120s；退出码非 0 即失败停止
pnpm typecheck
# 2) 全量测试：超时 180s；退出码非 0 即失败；期望 tests 1991 / pass 1989 / fail 0 / skipped 2
pnpm test > /tmp/r77-x4-release-test.log 2>&1 && grep -E '^ℹ (tests|pass|fail|skipped)' /tmp/r77-x4-release-test.log
# 3) 重建双产物：超时 120s；退出码非 0 即失败；工作树必须无意外 diff
pnpm build
# 4) 两产物 node import：各超时 30s；退出码非 0 即失败；无输出即通过
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
# 5) 打包内容核对：超时 60s；退出码非 0 即失败；必须打印 lib/index.js、lib/client.js、cordis.patch.yml 三行
npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'
# 6) 版本与文档核对：超时 10s；退出码非 0 即失败
grep -q '"version": "0.3.3"' package.json && grep -q 'dsh-auto-team@0.3.3' README.md && grep -q 'dsh-auto-team@0.3.3' README.en.md && test -f docs/teamflow/2026-12-17-r77-run-card-selection/03-release-notes.md
```

- **提交/发布**：由队长审阅工作树后 `git commit` / `git push`，再按团队发布通道发布；安装到本机 `desktop` profile 时按 README「安装」节：`cd ~/.dsh/profiles/desktop && pnpm add "file:$REPO"` 并确认 `dsh.profile.bundles` 含 `dsh-auto-team`（超时 120s，非 0 即失败停止）。本任务不执行这些步骤。
- **灰度**：先在隔离克隆 profile（`HOME` 与 `DSH_HOME` **同时**指向临时隔离根，端口 51890）加载本版本，确认通过后再切到真实 `desktop` profile。
  - 只读预检：`node scripts/real-host-smoke.mjs --dry-run`（超时 120s；exit 0 通过，exit 3 前置拒绝）。
  - 隔离真机 smoke（仅队长）：`node scripts/real-host-smoke.mjs --execute`（超时 180s；exit 0 全通过，1 断言失败，2 用法错误，3 前置拒绝，4 宿主 60s 内未就绪，5 收尾残留）。
  - 手工健康检查（REAL-HOST-VERIFY §3，仅主 agent）：第二宿主启动日志不得含 `did not activate` / `without inject`；带 cookie 的 `curl -b <cookie> 'http://127.0.0.1:51890/api/auto-team/snapshot?sessionId=r72-smoke'` 返回 200 且含 `roles`；在任务页顶部选中一个进行中的 run A，等 A 完成后确认顶部选中自动落到仍可见的 B、下方显示 B 的内容（或加载态后显示 B，绝不闪现 A 的内容）、点历史页打开的历史 run 详情不被候选变化打断；r76 全量任务列表分组不变；控制台无异常。
  - 灰度观察项：控制台错误/接口非 200、顶部 run 卡切换与详情跟随、历史 drill-in 稳定性、任务列表全量分组、页面与宿主内存/CPU 无明显异常。异常时**先止损（回滚）再定位**。

## 6. 回滚预案

- **目标版本**：回退到 v0.3.2（git 提交 `314e56b`，tag `v0.3.2`；或 npm 上的 `dsh-auto-team@0.3.2`）。
- **影响面**：本版本无存储 schema/迁移/环境变量变更；r77 只改 client 行为（`nav.ts`/`TasksTab.tsx`/`state.ts`）与测试/文档/版本号，宿主 `lib/index.js` 的 r77 改动为空。回滚后顶部 run 卡在选中 run 完成后可能保持旧逻辑（候选里无该选中项时选中态与 `rows` 不一致、下方内容不跟随新选中），这是已知回退预期。**不要删除**用户 `~/.dsh/auto-team` 数据或已有 run 记录。
- **注意**：若发布提交里包含工作树中并行 run（r78/r79 等）的改动，回退到 `314e56b` 会一并退回这些改动；如只需撤回 r77，用 `git revert <r77 相关提交>` 并由队长确认，不要直接重置工作树。
- **需要停掉的进程**：仅目标宿主（desktop Electron 宿主 / 克隆 profile 的第二宿主），重启该宿主并重新加载页面；不要杀无关进程。
- **回滚命令**（仅队长/主 agent 执行；超时：`pnpm add` 120s，非 0 即失败并保留现场）：

  方式 A（本地安装源回退到 v0.3.2 提交产物）：

  ```bash
  git worktree add /tmp/dsh-auto-team-v032 314e56b
  cd ~/.dsh/profiles/desktop && pnpm add file:/tmp/dsh-auto-team-v032
  # 重启目标宿主并重新加载页面
  cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team && git worktree remove /tmp/dsh-auto-team-v032
  ```

  方式 B（npm 发布后的安装源回退）：

  ```bash
  cd ~/.dsh/profiles/desktop && pnpm add dsh-auto-team@0.3.2
  # 重启目标宿主并重新加载页面
  ```

  回滚后核对版本：`grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-auto-team/package.json` 期望 `"version": "0.3.2"`；`dsh.profile.bundles` 仍含 `dsh-auto-team`（同包名，无需改）；重跑 snapshot 校验（200 且含 `roles`）确认面板可打开且无报错。若建了 worktree 必须执行 `git worktree remove /tmp/dsh-auto-team-v032`（退出码 0）清理，避免后来者验到旧版本。
- **异常止损顺序**：出现宿主未激活、任务页空白/报错、顶部 run 卡无法回落或下方串旧 run 内容、历史 run 详情被强行切换、接口非 200 任一项 → 停止继续推广，先执行回滚并重启宿主，保留日志（控制台/宿主输出）再定位；定位修复前不恢复本版本。

## 7. 已知限制与未验证项

- **真机 / 浏览器渲染未验证**：QA 用例通过 React 静态渲染垫片验证真实组件行为，不是真实 DOM 挂载、布局或键盘可达；真机面板与点击需按 §5 灰度复核。本任务未启动宿主、未做真机 smoke。
- **本任务未重跑构建与 pack**：`pnpm build`、双产物 import、`npm pack --dry-run` 的证据来自 x3 QA 与 x2 门禁（10:35 时点）；工作树此后若 `src/` 再有并行 run 改动，需由对应 run 负责人重新构建并核对产物；发版前由队长按 §5 再跑一遍。
- **基线数字随并行测试变化**：x3 QA 的 1979 / 1977 / 0 / 2 是 r77 单独验收购成的时点值；当前工作树实测 1991 / 1989 / 0 / 2（新增 r78 的 12 例）。若提交前仍有望增删的测试文件，需以最终一次 `pnpm test` 输出更新 README/AGENTS 基线。
- **契约依赖**：`TasksTab` 的行为按 r79 定稿契约（`props.selectedRunId` / `props.selectRun` / `detailRunId` 仅历史 drill-in）验收；若 r79 后续再改契约，需同步迁移 `test/r77-run-card-selection-qa.test.ts` 并重跑。
- **本机 Node `v26.11.1`** 触发既有 `Unsupported engine` WARN；`engines` 声明未改。
- 未执行 `git commit` / `git push`；工作树（含并行 run 的改动与本记录的文档改动）由队长统一提交。
