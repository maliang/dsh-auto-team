# r78 流程图按时间波次 + 角色块分组 · 发布记录（v0.3.4）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.3 → **0.3.4**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r78-flow-role-recurrence/` |
| 依据 | `01-design.md`（设计稿 v1）与 `02-qa-report.md`（y3 QA 独立验收，结论 **PASS**，12 例独立测试，5 个变异均判红后恢复） |
| 记录人 | docs-y4-prd0tp（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、README/AGENTS 与本记录已更新；`pnpm typecheck`、全量 `pnpm test` 已在本任务末尾实测通过，`pnpm build` / 双产物 import 证据来自 y3。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.3）

- **流程画布的分组规则从「按角色全局唯一」改为「先按时间划波次，波次内再按角色归块」**（`src/client/viewmodel.ts:3152 flowLayoutOf`，唯一派生点；`FlowCanvas.tsx` 只做渲染与量宽，未改结构/props/事件/CSS）：
  - 定时任务视为半开区间 `[startAt, endAt)`，按重叠连通分量划**时间波次**；首尾相接但不相交（`B.start >= A.end`）算先后脚 → 分属相邻两波。零时长任务落在正时长波内部并入该波，落在上边界归下一波；同一时刻的零时长任务簇形成即时波次。无时间任务（`flowStartOf === null`）合并进末尾「时间待定」波次；全部无时间时退化为单波按角色分组（与 r75 同结果）。
  - **波次内按角色归块**：`roleId ?? roleName ?? FLOW_ROLE_FALLBACK`（兜底 `角色未记录`）相同的任务合并成一个角色块，块内多张卡；块序 = 该角色在本波次内首次出现的计划顺序。
  - **同一角色跨波次各自成块、不合并**：用户例「后端工程师[任务1、任务2] → 测试[任务3] → 后端工程师[任务4、任务5]」现在显示为 3 个阶段块 `0:backend`（×2）→ `1:qa`（×1）→ `2:backend`（×2）。块名允许重复出现，`displayIndex` 全局顺延，`count` 只算本块（跨波不累计）。
  - **阶段身份**：`stage.key = `${waveIndex}:${roleKey}``（如 `0:dev`、`1:qa`、`2:dev`），全局唯一；同名不同 `roleId`、带冒号 `roleId`、仅 `roleName`、空角色兜底等退化场景均保证 key 不撞。
- **连接线与图例语义**：连接线只画在相邻波次之间，各一条（上一波次最后一块 → 下一波次第一块），同波次多角色块之间不画线；`upstreamDone` 取「**上一波次全部成员** `status === 'done'`」，不再取源块自身 `allDone`。`src/client/views/FlowCanvas.tsx` 仅 4 处面向用户的文案「上一阶段」→「上一波次」（画布 aria 后缀、图例 title、图例两段文案），阈值/颜色/线型/DOM 结构未变。
- **不变量（沿用 r75/r71）**：块内排序仍为 `(hasStart?0:1, startAt, endAt, planIndex)` 升序；卡片仍保留可见角色名前缀、单行截断标题、时长、状态胶囊、`↗`、上游摘要；几何（阶段高 `36+8+rows×56+(rows−1)×6`、`y0=12`、后续 `上一阶段 y+H+28`、卡宽与断点列数）不变。任务级依赖边仍不画线，只影响卡片 `↑N` 与 `upstream/upstreamPending`，不改变波次/块序/连接线。
- **测试**：
  - 新增实现方 `test/r78-flow-role-recurrence.test.ts`（**9 例**，含用户例、同波多角色、同角色相邻波、无时间、`startAt=0`、key 语义、空计划/单任务/100 波、纯函数确定性、FlowCanvas 文案）与 QA 独立验收 `test/r78-flow-role-recurrence-qa.test.ts`（**12 例**，独立夹具/断言，不复用实现方断言；含半开区间与零时长边界、待开始归类、无角色兜底、`stage.key` 唯一、阶段内排序与几何/断点、整波 `upstreamDone`、依赖边不改分组、输入只读）。
  - **迁移既有测试**（不删覆盖，改夹具时间窗与 key 期望）：`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/viewmodel.test.ts`、`test/client-ui.test.ts`（后者为图例/aria 文案）；旧式纯角色 key 加波次前缀，`stageLinks.length === stages.length - 1` 改为「波次数 − 1」。
- **文档/元数据**：`package.json` 版本 `0.3.3` → `0.3.4`（仅 `version` 字段，依赖/lockfile 未动）；`README.md`、`README.en.md` 顶部版本同步为 `dsh-auto-team@0.3.4`，测试基线实测仍为 1991 例（1989 通过 / 0 失败 / 2 skipped），日期 2026-12-17；`AGENTS.md` §5 追加本条目；本发布记录。`AGENTS.md` 文末 TeamFlow 托管区未动。
- **范围提示**：工作树同时含并行 run（r77、r79 等）对 `src/`、`test/`、`lib/` 与各自 `docs/teamflow/` 的未提交改动；本记录只声明 r78 验收范围内的行为与证据。y4 只改版本号与文档，**未改产品源码、未改 `lib/`**。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。以下测试行号指 `test/r78-flow-role-recurrence-qa.test.ts`；结果来自 `02-qa-report.md` §3。

| AC | 可观测结果 | 判定方式 | 结果 |
|---|---|---|---:|
| AC-1 | 用户例「后端工程师[任务1、任务2] → 测试[任务3] → 后端工程师[任务4、任务5]」显示为 3 个块 `0:backend`(×2) / `1:qa`(×1) / `2:backend`(×2)，两条跨波连接线 | `node --test test/r78-flow-role-recurrence-qa.test.ts`；`:143` 断言 stages/count/y 与几何 | PASS |
| AC-2 | 同波次多角色各自成块，块序按本波首次计划出现，同波块间无连接线 | 同上；`:178` 断言 key `0:dev`/`0:qa`/`0:review` 且 `stageLinks=[]` | PASS |
| AC-3 | 同一角色相邻两波不合并，各自成块并连 2 条线 | 同上；`:205` 断言 3 个 `dev` 块、count 各 1 | PASS |
| AC-4 | 全部无时间 / 部分无时间（含 `startAt=0` 合法、pending 带时间归波、无时间归末尾）均得到确定分组 | 同上；`:233`、`:341` | PASS |
| AC-5 | 半开区间重叠合并、首尾相接分波、零时长并入/归下一波、同刻零时长簇即时波 | 同上；`:287` | PASS |
| AC-6 | 空计划返回固定形状；单任务单块 `displayIndex='01'`、无连线；无角色块名/图标兜底 `角色未记录`/`generic` | 同上；`:374` | PASS |
| AC-7 | `stage.key` 全局唯一：同名不同 `roleId`、带冒号 `roleId`、仅 `roleName`、兜底与同值 `roleId` 各场景 `new Set(keys).size === keys.length` | 同上；`:423` 断言 8 个块 key | PASS |
| AC-8 | 阶段内排序、宽高、断点（`<240` 归一化 240、240–509 单列、≥510 多列）、row-major 网格与无重叠几何不回归 r71/r75 | 同上；`:451` 以 100/239/240/296/509/510/760/1000px 驱动 `assertGeometry` | PASS |
| AC-9 | 连接线只在相邻波次之间、`upstreamDone` 取整波全部 done（源块全 done 但同波另一块未 done 时为 false） | 同上；`:509` | PASS |
| AC-10 | 任务级依赖边只影响卡片 `upstream`/`upstreamPending`，不改变波次/块序/连接线；自环/悬空边忽略 | 同上；`:551` | PASS |
| AC-11 | `flowLayoutOf` 是纯函数：同输入两次调用 deepEqual，入参不被修改，`stages.flatMap(nodes)` 与 `layout.nodes` 一致 | 同上；`:589`（`structuredClone` 快照 + `Object.freeze`） | PASS |
| AC-12 | `FlowCanvas.tsx` 仅 4 处「上一阶段」→「上一波次」文案，不改 DOM 结构/props/事件/CSS；图例与画布 aria 同步 | `git diff -U0 -- src/client/views/FlowCanvas.tsx` 仅命中 4 行增删；`test/r78-flow-role-recurrence.test.ts` 文案用例 + `test/client-ui.test.ts` 文案断言 | PASS |
| AC-13 | 既有 r70–r72 / r75 流程断言不回归 | `pnpm test` 全量 1989 通过 / 0 失败 | PASS |
| AC-14 | 发布元数据同批：`package.json` 为 `0.3.4`，两份 README 顶部版本号一致、测试基线与实测一致，`AGENTS.md` §5 有 2026-12-17 r78 条目，本记录存在且含「角色」 | `grep -q '"version": "0.3.4"' package.json`；`node --test test/r33-readme-guard.test.ts`；`test -f …/03-release-notes.md && grep -q '角色' …/03-release-notes.md` | PASS |

## 3. 验证命令与结果

### 3.1 本任务（y4）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `pnpm test > /tmp/r78-y4-full.log 2>&1` | 0 | `tests 1991 / pass 1989 / fail 0 / skipped 2 / todo 0`；2 例 skip 为缺省不跑的真机可选钩子 `R24_REAL_RUN`、`R65_REAL_RUN` |
| `node --test test/r78-flow-role-recurrence.test.ts test/r78-flow-role-recurrence-qa.test.ts` | 0 | `tests 21 / pass 21 / fail 0 / skipped 0`（9 + 12） |
| `node --test test/r33-readme-guard.test.ts` | 0 | `tests 7 / pass 7 / fail 0 / skipped 0`（README 两份版本号与 `package.json` 一致、命令逐字一致） |
| `test -f docs/teamflow/2026-12-17-r78-flow-role-recurrence/03-release-notes.md && grep -q '角色' …` | 0 | 本记录存在且含「角色」 |

任务卡原文门禁：

```bash
pnpm typecheck && test -f docs/teamflow/2026-12-17-r78-flow-role-recurrence/03-release-notes.md && grep -q '角色' docs/teamflow/2026-12-17-r78-flow-role-recurrence/03-release-notes.md && pnpm test > /tmp/r78-y4-full.log 2>&1; rc=$?; tail -8 /tmp/r78-y4-full.log; exit $rc
```

期望输出尾部：`tests 1991 / pass 1989 / fail 0 / skipped 2 / todo 0`，退出码 0。

### 3.2 上游门禁证据（y2 / y3 直接投递，未由 y4 重跑）

| 来源 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| y2 实现方 | `pnpm typecheck && node --test test/r78-flow-role-recurrence.test.ts` | 0 | 9 tests / 9 pass / 0 fail |
| y3 QA | `node --test test/r78-flow-role-recurrence-qa.test.ts` | 0 | 12 tests / 12 pass / 0 fail |
| y3 QA | `pnpm build` | 0 | 双产物 `Build complete`（`lib/client.js` 680.76 kB，`lib/index.js` 823.41 kB） |
| y3 QA | `node --input-type=module -e "await import('./lib/index.js')"` / `"await import('./lib/client.js')"` | 0 / 0 | 两产物可加载 |
| y3 QA | 变异自检 M1–M5（见 `02-qa-report.md` §4） | 1 × 5 | 5 个变异全部被 QA 独立测试判红；`src/client/viewmodel.ts` 已逐字节还原（SHA-256 `9953db7b…ebf543`，`cmp` 输出 `restored-identical`） |

### 3.3 测试基线

- **当前全量基线**：1991 例（1989 通过 / 0 失败 / 2 skipped）。r78 本身新增 21 例（9 + 12）；基线数字与 r77 记录一致，因为 r77 记录时已把并行 r78 测试计入。迁移的 8 个既有测试文件不增删覆盖（仅改夹具时间窗、key 与图例文案期望）。
- 既有测试迁移文件：`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/viewmodel.test.ts`、`test/client-ui.test.ts`。
- 本任务未重跑 `pnpm build` 与 `npm pack --dry-run`（任务卡要求不改 `lib/`，y4 门禁不含 build）；产物与打包证据来自 y3 与 x3。发版前由队长按 §5 复跑确认。

## 4. 范围外 / 已知限制

- **未做真实浏览器/真机渲染**：本版只有纯函数几何 + 全量单元/源码契约测试；真实 DOM 挂载、320px 实际布局、点击热区、`getComputedStyle`、键盘 Tab/focus-visible 与读屏可访问性仍待真机验证（沿用 r75 待办）。不以构建通过代替真机行为。
- **未起宿主联调**：未启动第二宿主或桌面 WebGUI，未做 route/真实快照/挂载面点击冒烟；两产物只验证了 Node `import`。
- **未独立覆盖项**：负时长/负 `ms` 的钳制、未知 `roleId` 图标、cancelled/skipped 状态的 `allDone` 由既有 r75/y2 套件和全量测试覆盖，但 QA 文件没有单列断言。
- **不新增波次标题/时间轴/波次徽标**：设计明确不新增可见波次头，波次由分组位置与跨波连线隐式表达（有意为之，不是缺漏）。
- **不改变的契约**：`FlowView` / `FlowLayout` 类型、host 投影、`FlowCanvas` 三处挂载面（HistoryTab/TasksTab/LibraryPage）的 props 契约、`flowStartOf`/`flowEndOf`/`flowRoleNameOf`/`flowStageIconOf` 取值语义均未改。
- **并行改动**：工作树中 `src/host/*`、`src/shared/*` 与部分 `test/*` 的既有未提交改动由其它任务产生，不属于 r78 验收结论。
- **环境提示**：本机 Node `v26.11.1` 触发既有 `WARN Unsupported engine`，`engines` 声明未改，不影响退出码。
- 未执行 `git commit` / `git push`；未安装到 profile、未发布 npm。

## 5. 发布步骤（队长/主 agent 执行；逐条非 0 即失败停止）

以下命令在仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team` 执行。提交前先由队长确认纳入提交的文件范围（工作树含并行 run 改动）。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck
pnpm test > /tmp/r78-release-test.log 2>&1 && grep -E '^ℹ (tests|pass|fail|skipped)' /tmp/r78-release-test.log
pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run 2>&1 | grep -E 'lib/index.js|lib/client.js|cordis.patch.yml'
grep -q '"version": "0.3.4"' package.json && grep -q 'dsh-auto-team@0.3.4' README.md && grep -q 'dsh-auto-team@0.3.4' README.en.md && test -f docs/teamflow/2026-12-17-r78-flow-role-recurrence/03-release-notes.md
```

- 期望：`pnpm test` 退出 0，`tests 1991 / pass 1989 / fail 0 / skipped 2`；`pnpm build` 退出 0；两条 import 无输出且退出 0；pack 命中三行必需文件；版本与文档核对退出 0。
- **灰度**：先在隔离克隆 profile（`HOME` 与 `DSH_HOME` **同时**指向临时隔离根，端口 51890）加载本版本，确认通过后再切真实 `desktop` profile。
  - 只读预检：`node scripts/real-host-smoke.mjs --dry-run`（exit 0 通过，exit 3 前置拒绝）。
  - 隔离真机 smoke（仅队长）：`node scripts/real-host-smoke.mjs --execute`（exit 0 全通过）。
  - 手工观察：打开流程画布，确认同一角色在时间上分开的两段工作显示为两个同名角色块（序号连续、各带自己的 `×N`），不同波次之间有连接线、同波次多角色块之间无连接线；图例与画布 aria 文案为「上一波次」；无开始时间的任务全部集中在末尾块；控制台无异常。
  - 灰度观察项：控制台错误/接口非 200、流程画布空态/单任务/全取消显示、阶段块高度与断点无重叠、连接线颜色（整波全部 done 才实线）符合预期、页面与宿主内存/CPU 无明显异常。异常时**先止损（回滚）再定位**。

## 6. 回滚预案

- **目标版本**：回到上一已发布标签 `v0.3.2`（git 提交 `314e56b`，tag `v0.3.2`）。当前仓库尚未给 0.3.3/0.3.4 打 tag；若发布前队长已为 v0.3.3 打 tag/提交，则优先回到 v0.3.3（即只撤回 r78）。
- **影响面**：本版本无存储 schema、数据迁移、环境变量、端口或权限变更；改动集中在 `src/client/viewmodel.ts` 的分组算法、`FlowCanvas.tsx` 4 处文案、测试与文档/版本号。**不要删除**用户 `~/.dsh/auto-team` 数据或已有 run 记录。回滚后流程画布回到 r75 的「按角色全局唯一阶段」+「上一阶段」文案，这是预期回退，不是新故障。
- **只撤回 r78 的方式**：若 r78 有独立提交，优先 `git revert <r78 提交>` 并重新 `pnpm build`、`pnpm test`；不要直接 `git reset`/`git stash` 丢掉并行 run 的改动。
- **方式 A（本地安装源回退到 v0.3.2 标签产物）**（仅队长/主 agent 执行；`pnpm add` 超时 120s，非 0 即失败并保留现场）：

  ```bash
  git worktree add /tmp/dsh-auto-team-v032 314e56b
  cd ~/.dsh/profiles/desktop && pnpm add file:/tmp/dsh-auto-team-v032
  # 重启目标宿主并重新加载页面
  cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team && git worktree remove /tmp/dsh-auto-team-v032
  ```

- **方式 B（npm 发布后回退）**：

  ```bash
  cd ~/.dsh/profiles/desktop && pnpm add dsh-auto-team@0.3.2
  # 重启目标宿主并重新加载页面
  ```

- **回滚后核对**：`grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-auto-team/package.json` 期望 `"version": "0.3.2"`；`dsh.profile.bundles` 仍含 `dsh-auto-team`（同包名，无需改）；重跑 snapshot 校验（带 cookie 的 `GET /api/auto-team/snapshot?sessionId=…` 返回 200 且含 `roles`）确认面板可打开、控制台无报错；流程画布恢复为按角色单阶段显示。若建了 worktree 必须 `git worktree remove /tmp/dsh-auto-team-v032`（退出码 0）清理。
- **异常止损顺序**：出现宿主未激活、流程画布空白/报错、角色块丢失/重复错位、连接线指向错误阶段、图例文案未切「上一波次」、接口非 200 任一项 → 停止继续推广，先回滚并重启宿主，保留日志（控制台/宿主输出）再定位；定位修复前不恢复本版本。
