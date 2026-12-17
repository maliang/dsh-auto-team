# r76 任务列表全量口径恢复 · 发布记录（v0.3.2）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.1 → **0.3.2**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r76-task-list-restore/` |
| 依据 | `02-qa-report.md`（QA 独立验收 w3，结论通过）及 w2/w3 上游门禁证据 |
| 记录人 | devops-w4-vf9jek（DevOps 工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、README/AGENTS、r74 报告标注与本记录已更新；typecheck、全量测试、双产物构建、node import、pack 校验通过。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm；提交与真机灰度由队长/主 agent 执行。 |

## 1. 变更点（相对 v0.3.1）

- **撤销 r74 的任务列表过滤，恢复全量分组**（`src/client/viewmodel.ts` 的 `taskOverviewOf`）：`groups.open` = 全部非 done 任务（`cancelled` / `skipped` 留在未完成组且可见），`groups.done` = 全部 done 任务，两组均保持计划顺序；删除 r74 的 `isOngoingTaskStatus` / `evidenceAtScoreOf` / `recentCompletedTaskOf` 以及「只留进行中、无进行中时只留最近一个 done（`evidence.at` 大者胜）」分支。环与 `done/total` 仍按全量 `runProgressOf` 口径，本次未改。
- **分组文案恢复**（`src/client/views/TaskTable.tsx`）：组头 `未完成 · N` / `已完成 · N`（`GROUP_LABEL`）；空组仍整组不渲染（含组头），组件不做二次过滤；`src/client/views/TaskOverview.tsx` 注释同步；`src/client/styles.ts` 相关注释同步（无样式值变化）。
- **顶部任务卡口径不变**：`src/client/nav.ts:330 activeRunRowsOf` 仍只在有进行中任务时列出对应 run、全无进行中时只列最新一条；有独立测试锁定（`test/r74-task-list-full.test.ts` 与 `test/r76-task-list-restore-qa.test.ts`）。
- **产物**：`lib/client.js` 经 `pnpm build` 重建为全量口径（无「最近完成」字样）；`lib/index.js` 本次无源码变更，构建后内容不变。
- **测试迁移**（w2/w3）：删除 `test/r74-task-list-filter.test.ts`，新增 `test/r74-task-list-full.test.ts`（11 例）；按全量期望重写 `test/r18-task-list.test.ts`、`test/task-overview.test.ts`、`test/r18-styles.test.ts`；新增独立 QA 验收测试 `test/r76-task-list-restore-qa.test.ts`（9 例，含把 r74 过滤注回应判红的变异自检）。测试总数由 1901 → **1902 例**。
- **文档/元数据**：`package.json` 版本 `0.3.1` → `0.3.2`；`README.md`、`README.en.md` 顶部版本与测试基线（1902 例 / 1900 通过 / 0 失败 / 2 skipped）更新；`AGENTS.md:56` 用例数与 §5 追加 2026-12-17 v0.3.2 记录；`docs/teamflow/2026-12-16-r74-task-list-filter/02-qa-report.md` 顶部注明该过滤已被 r76 撤销；本发布记录。`AGENTS.md` 文末 TeamFlow 托管区未动。

## 2. 产物清单与入口

- 包：`dsh-auto-team@0.3.2`；`package.json#files` = `lib`、`cordis.patch.yml`、`README.md`、`locale/*.json`（`LICENSE`、`README.en.md` 由 npm 自动收录）。
- 入口：
  - `lib/index.js`：宿主入口（ESM，node22 目标），本次无源码改动。
  - `lib/client.js`：client 入口（CJS + `__ModuleLoader__` 套壳，保留 `typeof window !== "undefined" && window.__ModuleLoader__` 守卫）；w2 改动后已随 `pnpm build` 重新生成，w4 再次构建确认。
  - `cordis.patch.yml`：`name: dsh-auto-team`（包根名，未变）。
- `npm pack --dry-run` 实测 9 个文件：`LICENSE`(1.1kB)、`README.en.md`(22.2kB)、`README.md`(19.5kB)、`cordis.patch.yml`(646B)、`lib/client.js`(671.9kB)、`lib/index.js`(817.7kB)、`locale/en.json`(264B)、`locale/zh.json`(283B)、`package.json`(3.2kB)。必需三件 `lib/index.js` / `lib/client.js` / `cordis.patch.yml` 均在包内。包大小 457.8 kB，解包 1.5 MB，tarball 名 `dsh-auto-team-0.3.2.tgz`，`shasum` `5e2bcdb9468d9738144b2dcc9533e321a3654804`（`--dry-run` 输出，未实际生成 tarball）。

## 3. 环境与兼容性

- 实测环境：macOS，Node `v26.11.1`，pnpm `10.34.7`。pnpm 输出既有告警 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"} (current: {"node":"v26.11.1","pnpm":"10.34.7"})`：当前 Node 低于声明范围，但类型检查、全量测试、构建、双产物 import 均通过；`engines` 声明本次未改，留给队长发布前知悉。
- 兼容声明（README，本次未改）：Node `^24.22.3 || >=26.13.1`、DSH `>=0.3.0-rc.2 <0.4.0`、client 运行时 React 19（peer `^19.3.1`，由宿主提供）。
- 环境差异：无新增/变更环境变量、端口、权限、时钟/时区依赖。无数据迁移、无存储 schema 变更；改动集中在 `src/client`（渲染口径）、测试与文档，宿主 `lib/index.js` 未变，回滚不需要数据兼容处理或降级迁移。
- 依赖：`package.json` 仅 `version` 字段变更（`0.3.1` → `0.3.2`），lockfile 未动，依赖锁版本不变。
- 本任务未启动常驻进程、未监听端口、未建项目内临时目录；只有一次性命令与 `/tmp/r76-w4-*.log` 日志。

## 4. 验证命令与结果（实际执行）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm test > /tmp/r76-w4-full.log 2>&1`（改写 README/AGENTS 前的一次全量基线实测） | 0 | `tests 1902` / `pass 1900` / `fail 0` / `skipped 2` / `todo 0`，`duration_ms 13778.97`；跳过的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个缺省不跑的真机可选钩子。README 第 181 行与 `AGENTS.md` 第 56 行基线据此更新。 |
| `pnpm typecheck`（版本号与文档改动后） | 0 | `tsc --noEmit` 无输出。 |
| `pnpm build > /tmp/r76-w4-build.log 2>&1` | 0 | 双产物构建完成：`lib/index.js` 817.74 kB、`lib/client.js` 671.95 kB（`Build complete`）。 |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出，另打印 `IMPORT_INDEX_OK`。 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出（`window` 守卫生效，Node 下可直接 import），另打印 `IMPORT_CLIENT_OK`。 |
| `npm pack --dry-run 2>&1 \| grep -E 'version:\|total files:\|package size:\|unpacked size:\|filename:\|shasum:'` | 0 | `version: 0.3.2`、`filename: dsh-auto-team-0.3.2.tgz`、`package size: 457.8 kB`、`unpacked size: 1.5 MB`、`shasum: 5e2bcdb9468d9738144b2dcc9533e321a3654804`、`total files: 9`；文件清单见 §2。 |
| `pnpm typecheck`（最终门禁命令内） | 0 | 无输出。 |

上游已通过、本任务未重复执行的门禁（证据来自 w2/w3 上游直投）：`pnpm typecheck && pnpm test && pnpm build && node import 双产物 && ! grep -q '最近完成' lib/client.js`（w2，退出 0）；`pnpm typecheck`、独立 QA 9/9、全量 1902 例、`lib/client.js` 与源码一致且无「最近完成」（w3，退出 0；变异自检把 r74 过滤注回 `taskOverviewOf` 被判红后已原样恢复）。本任务实测全量测试结果与 w3 一致（1902/1900/0/2），并复跑构建与 import 确认产物可加载。

### 4.1 收尾组合门禁（任务卡原文）

```bash
node --test test/r33-readme-guard.test.ts > /tmp/r76-w4-readme.log 2>&1 && tail -3 /tmp/r76-w4-readme.log && grep -q '"version": "0.3.2"' package.json && test -f docs/teamflow/2026-12-17-r76-task-list-restore/03-release-notes.md && npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml' && pnpm typecheck
```

- 说明：`npm pack --dry-run` 的 tarball 清单由 npm 11 写到 stderr（r75 发布记录 §4.1），故任务卡命令带 `2>&1`；`test/r33-readme-guard.test.ts` 用于守卫 README 中英基线/版本一致性。`pnpm build` 已在本任务单独跑过（退出 0），本组合内不再重复构建。
- 实测结果（2026-12-17，本记录落盘后在仓库根按上述原文执行）：**退出码 0**。`/tmp/r76-w4-readme.log`：`tests 7 / pass 7 / fail 0 / skipped 0`，`duration_ms 123.05`；`grep -q '"version": "0.3.2"'` 与 `test -f .../03-release-notes.md` 通过；pack 命中三行 `npm notice 646B cordis.patch.yml`、`npm notice 671.9kB lib/client.js`、`npm notice 817.7kB lib/index.js`；`pnpm typecheck`（`dsh-auto-team@0.3.2`）退出 0、无输出。若后续重跑触发 README 守卫失败，按失败项修正文档后重跑整套。

## 5. 发布步骤（队长/主 agent 执行；带超时预算与失败退出码）

以下命令在仓库根执行，逐条非 0 即失败停止（不使用 `|| true` 掩盖失败）。超时为执行预算，超过即按失败处理并先止损。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
# 1) 类型检查：超时 120s；退出码非 0 即失败停止
pnpm typecheck
# 2) 全量测试：超时 180s；退出码非 0 即失败；期望 tests 1902 / pass 1900 / fail 0 / skipped 2
pnpm test > /tmp/r76-w4-release-test.log 2>&1 && grep -E '^ℹ (tests|pass|fail|skipped)' /tmp/r76-w4-release-test.log
# 3) 重建双产物：超时 120s；退出码非 0 即失败；工作树必须无意外 diff（lib/client.js 应与提交内容一致）
pnpm build
# 4) 两产物 node import：各超时 30s；退出码非 0 即失败；无输出即通过
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
# 5) 打包内容核对：超时 60s；退出码非 0 即失败；必须打印 lib/index.js、lib/client.js、cordis.patch.yml 三行
npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'
# 6) 版本与撤销口径核对：超时 10s；退出码非 0 即失败
grep -q '"version": "0.3.2"' package.json && grep -q '已被 r76 撤销' docs/teamflow/2026-12-16-r74-task-list-filter/02-qa-report.md && test -f docs/teamflow/2026-12-17-r76-task-list-restore/03-release-notes.md
```

- **提交/发布**：由队长审阅工作树（含 `lib/client.js`、测试迁移与全部文档）后 `git commit` / `git push`，再按团队发布通道发布；若要给外部用户安装，在目标 profile 安装 `dsh-auto-team@0.3.2`；本地安装按 README「安装」节：`cd ~/.dsh/profiles/desktop && pnpm add "file:$REPO"` 并确认 `dsh.profile.bundles` 含 `dsh-auto-team`（超时 120s，非 0 即失败停止）。本任务不执行这些步骤。
- **灰度（先小范围验证再全量）**：本插件是本地桌面插件，「小流量」= 先在隔离克隆 profile（`HOME` 与 `DSH_HOME` **同时**指向临时隔离根，端口 51890）加载本版本，确认通过后再切到真实的 `desktop` profile。
  - 只读预检：`node scripts/real-host-smoke.mjs --dry-run`（超时 120s；exit 0 通过，exit 3 前置拒绝）。
  - 隔离真机 smoke（仅队长）：`node scripts/real-host-smoke.mjs --execute`（超时 180s；exit 0 全通过，1 断言失败，2 用法错误，3 前置拒绝，4 宿主 60s 内未就绪，5 收尾残留）。失败原因看末行 `[r72-smoke] FAIL code=<n> <一句话>`；脚本会断言真实 `~/.dsh/auto-team` 指纹未变并自行清理。
  - 手工健康检查（REAL-HOST-VERIFY §3，仅主 agent）：第二宿主启动日志不得含 `did not activate` / `without inject`；带 cookie 的 `curl -b <cookie> 'http://127.0.0.1:51890/api/auto-team/snapshot?sessionId=r72-smoke'` 返回 200 且含 `roles`；右栏任务页列表对混合状态 run 显示「未完成 · N」（含 cancelled/skipped）与「已完成 · N」全量行，进度环与任务行不缩小；顶部任务卡仍只在有进行中任务时列 run、全无时只列最新一条；控制台无异常。
  - 灰度观察项：失败率（控制台错误/接口非 200）、关键路径（任务页分组与组头、环比例、顶部任务卡、任务行展开）、资源占用（页面与宿主内存/CPU 无明显异常）；确认无异常后再全量使用。异常时**先止损（回滚）再定位**。

## 6. 回滚预案（发布前已写清）

- **目标版本**：回退到 v0.3.1（git 提交 `1d54774`；或 npm 上 `dsh-auto-team@0.3.1`）。
- **数据兼容**：本版本无存储 schema/迁移/环境变量变更，宿主产物 `lib/index.js` 未改、仅 client 渲染口径、测试与版本/文档变化 → 回滚无需改数据、无需清缓存、无需降级迁移。**不要删除**用户 `~/.dsh/auto-team` 数据或已有 run 记录。
- **需要停掉的进程**：仅目标宿主（desktop Electron 宿主 / 克隆 profile 的第二宿主），重启该宿主并重新加载页面；不要杀无关进程。
- **回滚命令**（仅队长/主 agent 执行；超时：`pnpm add` 120s，非 0 即失败并保留现场）：

  方式 A（本地安装源回退到 v0.3.1 提交产物）：

  ```bash
  git worktree add /tmp/dsh-auto-team-v031 1d54774
  cd ~/.dsh/profiles/desktop && pnpm add file:/tmp/dsh-auto-team-v031
  # 重启目标宿主并重新加载页面
  cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team && git worktree remove /tmp/dsh-auto-team-v031
  ```

  方式 B（npm 发布后的安装源回退）：

  ```bash
  cd ~/.dsh/profiles/desktop && pnpm add dsh-auto-team@0.3.1
  # 重启目标宿主并重新加载页面
  ```

  回滚后核对版本：`grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-auto-team/package.json` 期望 `"version": "0.3.1"`；`dsh.profile.bundles` 仍含 `dsh-auto-team`（同包名，无需改）；重跑 snapshot 校验（200 且含 `roles`）确认面板可打开、r74 过滤口径的旧任务列表恢复显示（本轮为回退预期）且无报错。若建了 worktree 必须执行 `git worktree remove /tmp/dsh-auto-team-v031`（退出码 0）清理，避免后来者验到旧版本。
- **异常止损顺序**：出现宿主未激活、任务页空白/报错、组头或行缺失、接口非 200 任一项 → 停止继续推广，先执行回滚并重启宿主，保留日志（控制台/宿主输出）再定位；定位修复前不恢复本版本。

## 7. 已知限制与未验证项

- 真机安装/灰度验证未在本任务执行（成员不跑 `--execute`、不动 profile、不安装）；由队长在发布时按 §5 执行并记录结果。
- 本机 Node `v26.11.1` 触发既有 `Unsupported engine` WARN；`engines` 声明未改。
- 未执行 `git commit` / `git push`；工作树由队长统一提交。
- 「顶部任务卡 `activeRunRowsOf` 口径不变」由单测锁定，未在本次任务改动该文件；真机面板渲染仍待灰度确认。
