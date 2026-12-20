# r86 流程图只画相邻层箭头 + 卡片编号 + 依赖标签 · 发布记录（v0.3.13）

| 项 | 值 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-20-r86-flow-adjacent-deps/` |
| 需求 | 流程图只画相邻层箭头；卡片改为三行（编号 chip / 依赖标签 / 元信息）；依赖标签列全部有效上游 |
| 版本 | `0.3.12` → `0.3.13`（patch） |
| 质量门禁 | `docs/teamflow/2026-12-20-r86-flow-adjacent-deps/02-qa-report.md`：**PASS**（q1 独立验收） |
| 记录人 | docs-w1（技术文档工程师，发布文档任务 w1） |
| 记录日期 | 2026-12-20 |

---

## 1. 变更点（相对 v0.3.12）

r86 只改三份 client 源文件与测试/文档：`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`。`src/shared/**`、`src/host/**`、HTTP 路由、持久化 schema、`FlowView` / `FlowLayout` / `FlowNodeView` / `FlowEdgeView` 数据契约、`FlowCanvas` props、三个挂载面（`HistoryTab` / `TasksTab` / `LibraryPage`）传参均未改。`lib/client.js` 由 q1 的 `pnpm build` 重建（`lib/index.js` 未变）。

### 1.1 纯布局引擎：`src/client/viewmodel.ts`

- **常量**：`FLOW_CARD_HEIGHT` 56 → **76**（`:2885`）、`FLOW_CARD_ROW_STEP` 68 → **88**（`:2889`）；删除 `FLOW_PAD_ROUTE_X`。`FLOW_CARD_ROW_GAP=12`、`FLOW_CARD_GAP=6`、`FLOW_CONTAINER_MIN_WIDTH=258`、`FLOW_CONTAINER_TWO_COL_MIN=504`、`FLOW_COL_GAP=28`、`FLOW_TIER_GAP=28`、`FLOW_LEVEL_HEAD_HEIGHT=20`、`FLOW_TIER_LEAD=26`、列宽/平移常量不变。
- **类型**：`FlowCardView`（`src/client/viewmodel.ts:3047`）新增 `codeText` / `codeTitle` / `dependencyText` / `dependencyTitle` / `dependencySummary` / `depBadgeTitle`；`FlowStageLinkKind`（`:3157`）收窄为 `'straight' | 'down'`，`span` / `same` 两种 kind 与对应路由分支删除。
- **新增 6 个纯函数**（`src/client/viewmodel.ts:3077-3109`）：
  - `flowCodeTextOf(id)`：`id.trim()===''` → `（无编号）`，否则原样 `id`；
  - `flowCodeTitleOf(id)`：空白 → `该任务没有编号`，否则 `id`；
  - `flowDependencyTextOf(ids)`：空数组 → `无依赖`，否则 `依赖 ${ids.join('、')}`（全量、原序）；
  - `flowDependencyTitleOf(ids, pending)`：`依赖 …（共 N 项，pending>0 ? 'M 项未完成' : '均已完成'）`，空数组 `无依赖`；
  - `flowDependencySummaryOf(ids, pending)`：同上但不带 `共 N 项`；
  - `flowDepBadgeTitleOf(ids, pending)`：`上游：…（pending>0 ? 'M 项未完成' : '均已完成'）`，空数组 `无依赖`。
- **`flowLayoutOf(flow, width)`**（`src/client/viewmodel.ts:3357`）：
  1. **有效上游口径**（`:3400` 起）：`upstream` 按 `flow.edges` 首现顺序、按 `from` 去重（含跨层/同层有效边，自环与悬空边不计）；`upstreamPending` 计「任一有效入边 `upstreamDone===false` 的唯一上游任务数」（同一上游多条边保守计 1）。
  2. **相邻层门**：只有 `toStage.level === fromStage.level + 1` 的容器对才产出 `stageLinks`；跨层捷径与同层（环/被阻塞节点）边不画线；容器对归并、`edges` 保序、`fromTask`/`toTask` 取首条贡献边、`upstreamDone = edges.every(e => e.upstreamDone !== false)` 不变。
  3. **几何**：卡片高 `FLOW_CARD_HEIGHT=76`、行步长 `FLOW_CARD_ROW_STEP=88`；容器高 `38 + 88×rows`；层高 `26 + max(容器高)`；整图高 `24 + Σ层高 + 28×(层数−1)`；宽度/列宽/容器网格/主父列序与 r84 一致（`round2` 两位小数）。
  4. **退化**：空计划返回 `{width: W, height: 0, nodes: [], stages: [], stageLinks: [], levels: []}`；`edges` 缺失/非数组/全无效 → 全部 `无依赖`、`stageLinks=[]`、`upstreamPending=0`，不抛错。
  5. **平移函数不变**：`flowRevealPan` / `flowPanMaxOf` / `clampFlowPan` / `flowPanByKey` / `flowDragMoved`、`FLOW_DRAG_THRESHOLD=4`、`FLOW_KEY_STEP=24` 保留；高度变化后由既有公式自然得到新的 `maxY`。

### 1.2 渲染、交互与样式：`FlowCanvas.tsx` + `styles.ts`

- **卡片三行 DOM**（`src/client/views/FlowCanvas.tsx`）：标题行 = 可见编号 chip `data-flow-code={card.codeText}`（`title=card.codeTitle`）→ 角色名 → `·` → 任务标题；依赖行 `data-flow-line="deps"` = `↑N` 徽标（`data-flow-dep`，带 `data-pending`，`title=card.depBadgeTitle`，`aria-hidden`）+ `依赖 …` 标签（`data-flow-deps`，`title=card.dependencyTitle`）；元信息行 `data-flow-line="meta"` 保留时长、状态胶囊、`↗`，删除原 `↑N`。
- **卡片 title / aria**：`title` 以 `{jump.title}；{card.dependencySummary}` 结尾，`aria-label` 以 `{jump.label}，{card.dependencyTitle}` 结尾；空白编号仍可见 `（无编号）`。
- **图例与画布 aria**：新增 `hasDeps`（存在任意有效上游）；`data-legend-adjacent` 片段「箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」」仅在 `hasDeps` 时出现；实线/虚线两段仍只在 `stageLinks.length>0` 时出现；图例 `title` 以 `；` 连接各片段，画布 `aria` 同步追加相邻层句（顺序：levels → containers → adjacent → solid/dashed → 平移后缀）。
- **样式** `src/client/styles.ts`：新增 `[data-flow-code]`（`:2480`，高 16、圆角 4、11px token）、`[data-flow-line="deps"]`（`:2535`）、`[data-flow-line="deps"] [data-flow-deps]`（`:2545`，单行省略）；删除 `[data-flow-line="meta"] [data-cell="duration"][data-duration-state]:not([data-duration-state="running"])` 规则；`[data-legend-adjacent]` 并入图例字体选择器表（`:2645`）；`[data-flow-node]` 改 `justify-content: flex-start`、`[data-flow-node-role]` `max-width: 32%`；非 running 时长保留既有 secondary 色。全部宿主 token、`font:` 简写、无 `font-size:`。
- **未改**：层级算法、容器/主父、列宽、平移/焦点/键盘/复位/`overflow:hidden` 等 r82/r84 行为；`FlowCanvas` props 与事件契约不变。

### 1.3 测试与迁移（不删覆盖）

- **新增实现方测试**：
  - `test/r86-flow-adjacent-deps-layout.test.ts`（16 例）：常量/类型守卫（`R86-A1`）、F@1600 与 F@320 几何/卡片/箭头表（`A2`–`A5`）、相邻层门与去重/pending 口径（`A6`/`A7`）、文案纯函数（`A8`）、8 上游长列表（`A9`）、空白 id（`A10`）、单节点/空计划/`edges` 缺失（`A11`/`A12`）、平移后果（`A13`）、列宽不回归（`A14`）、容器对归并 AND（`A15`）、仅跨层/同层边无线（`A16`）。
  - `test/r86-flow-adjacent-deps-canvas.test.ts`（10 例，`R86-B1`–`B10`）：假 DOM + 最小 hooks 运行时真实渲染 `FlowCanvas`，断言编号 chip、依赖行、`↑N` 位置与 pending 属性、title/aria、图例/画布 aria 条件句、仅相邻层 path、样式契约、点击/拖拽/键盘/焦点不回归、旧拼接与旧 kind 清零。
  - QA 独立验收 `test/r86-flow-adjacent-deps-qa.test.ts`（13 例，`QA-R86-01`–`13`）：独立夹具 `r86q-*`（20 节点/16 边，4 层交错容器，覆盖跨层捷径、同层环、重复混合边、12 上游长列表），不 import 实现方夹具；7 个变异（M1–M7）全部判红后按 sha256 还原（`src/client/viewmodel.ts` `7ea9974e…08ae3`、`FlowCanvas.tsx` `3d3bedc7…dac69`、`styles.ts` `614acfb8…880a4`）。
- **迁移的 20 个既有测试文件 + 夹具**（仅改锁定旧契约的断言，不删覆盖）：`test/flow-r84-kit.ts`、`r16-flow-canvas`、`r16-styles`、`r33-jump-to-member`、`r52-flow-clarity`、`r70-flow-timeline`、`r71-flow-timeline-fix`、`r75-vertical-flow-layout`、`r75-vertical-stage-flow`、`r78-flow-role-recurrence`、`r78-flow-role-recurrence-qa`、`r80-flow-wave-parallel`、`r80-flow-wave-parallel-qa`、`r81-flow-parallel-lanes`、`r81-flow-parallel-lanes-qa`、`r82-flow-vertical-pan`、`r82-flow-vertical-pan-qa`、`r84-flow-dag-layout`、`r84-flow-dag-canvas`、`r84-flow-dag-qa`、`viewmodel`。
- **全量测试基线**：r84 的 `2203 例（2201 通过 / 0 失败 / 2 skip）` → r86 实现方新增 26 例后 2229 → QA 再新增 13 例后 **2242 例（2240 通过 / 0 失败 / 2 例缺省 skip：`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子）**；该数字来自 q1 全量门禁实测（`02-qa-report.md` §3）。

### 1.4 发布元数据（w1）

- `package.json`：`version` `0.3.12` → `0.3.13`。
- `README.md` / `README.en.md`：顶部版本 `dsh-auto-team@0.3.13`；升级段旧版说明 `0.3.12` → 确认 `0.3.13`；实测基线更新为 `2240 通过 / 0 失败 / 2 skipped（共 2242 例，2026-12-20）`。命令块、结构、行数（195 行）未动。
- `AGENTS.md`：§4 验证命令注释更新为 2242 例口径（2240 通过 + 2 例缺省 skip）；§5 末尾追加 2026-12-20 的 R86 条目，不覆盖任何既有条目。
- w1 只改版本号与文档，**未改源码与 `lib/`**；构建产物沿用 q1 门禁的 `pnpm build` 结果（`lib/client.js` 705,639 B / `lib/index.js` 831,202 B）。

---

## 2. 验收标准（AC）与判定方式

| AC | 可观测结果 | 判定方式（命令 / 断言）与落点 |
|---|---|---|
| AC-1 只画相邻层箭头 | 仅 `toStage.level === fromStage.level + 1` 的容器对产出 `stageLinks`；跨层捷径与同层（环）边不画线；`FlowStageLinkKind` 仅 `'straight' \| 'down'`，`span`/`same` 与 `FLOW_PAD_ROUTE_X` 清零 | `node --test test/r86-flow-adjacent-deps-layout.test.ts test/r86-flow-adjacent-deps-qa.test.ts`（`R86-A1/A4/A6/A16`、`QA-R86-02/03/07/13`）全过；落点 `src/client/viewmodel.ts:3357` 相邻层门与 `FlowStageLinkKind`（`:3157`） |
| AC-2 卡片三行与编号 chip | 标题行含可见编号 chip（文本 = `node.id`，`data-flow-code`/`title`=编号；空白 → `（无编号）` + `该任务没有编号`）；依赖行在 `data-flow-line="deps"`；meta 行无 `↑N` | `test/r86-flow-adjacent-deps-canvas.test.ts`（`B1`/`B3`）、`layout.test.ts`（`A8`/`A10`）、QA（`QA-01/06/07/13`）；落点 `FlowCanvas.tsx` 卡片三行 + `viewmodel.ts:3077` `flowCodeTextOf`/`flowCodeTitleOf` |
| AC-3 依赖标签全量有效上游 | `dependencyText` 列全部有效上游 id（首现序、去重、含跨层/同层），空 → `无依赖`；不 slice；超宽只 CSS 单行省略，完整文本在 `title` / aria | `layout.test.ts`（`A8`/`A9`）、`canvas.test.ts`（`B2`/`B4`）、QA（`QA-04/05/06/08`）；落点 `flowDependencyTextOf`（`:3087`）及 3 个文案函数 |
| AC-4 高度与几何公式 | 卡片高 76、行步长 88；容器高 `38+88×rows`；层高 `26+max`；整图高 `24+Σ层高+28×(层数−1)`；宽度/列几何与 r84 一致（@1600 `colW=506.67`、@320 `layout.width=854`） | `layout.test.ts`（`A1`–`A5`/`A11`–`A14`）、QA（`QA-01/10/11`）；落点 `viewmodel.ts:2885/2889` 常量与 `flowLayoutOf` 几何段 |
| AC-5 pending 口径与 `↑N` | `upstreamPending` 按唯一上游任务计（同一上游任一有效入边 false 即计 1）；`↑N` 带 `data-pending`，pending>0 走 warn 色，`title` 含 `N 项未完成`；`↑N` 位于依赖行 | `layout.test.ts`（`A6`/`A7`/`A8`/`A15`）、`canvas.test.ts`（`B3`）、QA（`QA-03/04/06`）；落点 `viewmodel.ts:3400` `upstreamOf` 与 `flowDepBadgeTitleOf`（`:3104`） |
| AC-6 便携测试与全量口径 | 新增测试文件独立可单跑（QA 文件不 import 实现方夹具）；便携测试只跑新文件；全量门禁由收尾跑一次 | `node --test test/r86-flow-adjacent-deps-qa.test.ts` 13/13；`pnpm test` 退出 0 且 `tests 2242 / pass 2240 / fail 0 / skipped 2`（`02-qa-report.md` §3） |
| AC-7 图例 / aria 条件句与退化 | 有任意有效上游才出现相邻层句；实线/虚线只在有链接时出现；无依赖 2 容器 / 单节点 / 空计划 / 环夹具均有对应文案与空态，不抛错 | `canvas.test.ts`（`B5`/`B6`）、QA（`QA-05/08/09`）、`layout.test.ts`（`A11`/`A12`）；落点 `FlowCanvas.tsx` 的 `hasDeps`/`hasLinks` 与 `data-flow-empty` |
| AC-8 320px 窄宽与平移 | @320 `layout.width=854`、`overflow:hidden` + 拖拽平移；`flowRevealPan`/`flowPanMaxOf` 按新高度得到新 `maxY`（F@320 视口 320×480 → `maxY=408`），焦点卡片进入视口 | `layout.test.ts`（`A5`/`A13`）、QA（`QA-10/11`）、`canvas.test.ts`（`B9`）；落点 `flowPanMaxOf`/`flowRevealPan`/`FlowCanvas.tsx` 平移逻辑 |
| AC-9 发布元数据 | `package.json` 为 `0.3.13`；双语 README 顶部版本/升级段/基线一致；`AGENTS.md` §5 末尾有 R86 条且既有 R84/R85 条目仍在；本文件存在 | `node -e` 版本断言退出 0；`node --test test/r33-readme-guard.test.ts` 7/7；`grep -c 'R86' AGENTS.md` ≥ 1；`grep -n 'dsh-auto-team@0.3.13' README.md README.en.md` |
| AC-10 可回滚 | 无 schema/数据迁移；按 §4 可回到 v0.3.12 | 本文件 §4 + `git status` 核对 `src/shared/**`、`src/host/**` 无 r86 改动 |

**范围外（不做）**：不发布 npm、不 commit/push、不安装到真实 profile；不改 `src/shared`/`src/host` 契约与三个挂载面 props；不保留 `span`/`same` 兼容层；不新增 `font-size:` 声明或原生横向滚动条；不改 r82/r84 的平移与焦点契约。

---

## 3. 验证命令与测试基线

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`（下同）。前置：Node `v26.11.1`、pnpm `10.34.7`（`pnpm` 会打印既有 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"}`，不影响退出码）。

### 3.1 docs-w1 收尾实测（2026-12-20）

| 检查 | 命令（可复制） | 实测结果 |
|---|---|---|
| 类型检查 | `pnpm typecheck` | 退出码 0 |
| 定向 4 文件（收尾门禁） | `node --test test/r33-readme-guard.test.ts test/r86-flow-adjacent-deps-layout.test.ts test/r86-flow-adjacent-deps-canvas.test.ts test/r86-flow-adjacent-deps-qa.test.ts` | `tests 46 / pass 46 / fail 0 / skipped 0`，退出码 0（r33 7 例 + layout 16 例 + canvas 10 例 + QA 13 例） |
| 版本断言 | `node -e "const v=require('./package.json').version; if(!/^0\\.3\\.\\d+$/.test(v)||v<'0.3.13')process.exit(1)"` | 退出码 0（`v = 0.3.13`） |
| 双产物 import | `node --input-type=module -e "await import('./lib/index.js')"`、`node --input-type=module -e "await import('./lib/client.js')"` | 退出码均 0 |
| 打包清单 | `npm pack --dry-run` | 9 文件，`dsh-auto-team-0.3.13.tgz`，package 470.8 kB / unpacked 1.6 MB；含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` |
| 全量测试（q1 证据） | `pnpm test` | 退出码 0；`tests 2242 / pass 2240 / fail 0 / cancelled 0 / skipped 2 / todo 0`（`/tmp/r86-q1-full.log`，`02-qa-report.md` §3） |
| 构建（q1 证据） | `pnpm build` | 退出码 0；`lib/client.js` 705,639 B（705.64 kB，已更新）、`lib/index.js` 831,202 B（831.20 kB，未变） |

全量门禁完整命令（与任务卡验收一致）：

```bash
pnpm typecheck && test -f docs/teamflow/2026-12-20-r86-flow-adjacent-deps/03-release-notes.md && grep -q 'R86' AGENTS.md && node -e "const v=require('./package.json').version; if(!/^0\\.3\\.\\d+$/.test(v)||v<'0.3.13')process.exit(1)" && node --test test/r33-readme-guard.test.ts test/r86-flow-adjacent-deps-layout.test.ts test/r86-flow-adjacent-deps-canvas.test.ts test/r86-flow-adjacent-deps-qa.test.ts > /tmp/r86-w1-scoped.log 2>&1; rc=$?; tail -8 /tmp/r86-w1-scoped.log; exit $rc
```

### 3.2 最小复现路径（30 秒）

```bash
node --test test/r33-readme-guard.test.ts test/r86-flow-adjacent-deps-layout.test.ts test/r86-flow-adjacent-deps-canvas.test.ts test/r86-flow-adjacent-deps-qa.test.ts
node -e "console.log(require('./package.json').version)"   # 期望输出 0.3.13
```

### 3.3 构建与产物（q1 门禁证据，`02-qa-report.md` 第 3–4 节）

- `lib/index.js`：831,202 B（831.20 kB，gzip 此前观测 272.58 kB），r86 未改 host 源码，未重建。
- `lib/client.js`：705,639 B（705.64 kB），由 q1 的 `pnpm build` 重建（含 r86 的 client 改动）。
- `node --input-type=module -e "await import('./lib/index.js')"` 与 `await import('./lib/client.js')` 退出码均为 0（w1 复核）。
- `npm pack --dry-run` 9 文件：`LICENSE`、`README.en.md`、`README.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`、`package.json`（w1 升 `0.3.13` 后复核文件名 `dsh-auto-team-0.3.13.tgz`、9 文件；未重新 `pnpm build`）。

---

## 4. 升级与回滚预案

### 4.1 升级到 v0.3.13（本地 profile）

r86 无 schema/数据结构/持久化字段变更，无数据迁移，配置与 run 状态兼容；纯 client 视图/布局改动。需重载宿主并刷新 GUI 才会加载新的 `lib/client.js`。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm build
# 在 profile 目录执行（$REPO 为仓库根；只硬链 lib/ 不会更新 profile 里的 package.json 版本）
pnpm remove dsh-auto-team && pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望 "version": "0.3.13"
```

完成后重启宿主并刷新 GUI。期望：`node -e "console.log(require('./package.json').version)"` 输出 `0.3.13`；任务页/历史页流程画布卡片显示三行（左上任务编号 chip、依赖行 `↑N` + `依赖 …` / `无依赖`、元信息行），连线只出现在相邻层之间，跨层/同层依赖只体现在卡片依赖标签里。若仍显示旧版两行卡片或无编号，先确认 profile 的 `package.json` 版本已是 `0.3.13` 并重载宿主。

### 4.2 运行期回退（无数据影响）

- r86 是纯视图/布局改动，**没有独立运行期开关**可切回旧版卡片布局；如新布局影响使用，直接按 §4.3 回退产物即可，不需要改任何数据或配置。
- 临时止血：把 profile 指回含 v0.3.12 的包（先让 `$REPO` 的 `lib/` 与 `package.json` 回到 `0.3.12`，再 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"` 并重载宿主），或临时替换 0.3.12 的 `lib/client.js`、`lib/index.js` 进 profile 后重载宿主；临时状态与源码不一致，事后必须完成 §4.3 的源码与测试回退。

### 4.3 代码回滚到 v0.3.12

适用：需要把 r86 整体撤回、且保留其它并行改动（按 hunk 回退，勿整文件 checkout）：

1. **源码三文件**：回退 `src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts` 中 r86 的 hunk（常量 76/88 改回 56/68、恢复 `FLOW_PAD_ROUTE_X` 与 `span`/`same` 分支、移除 6 个纯函数与 `FlowCardView` 新字段、卡片回两行、删除新增的三条样式规则、恢复 `[data-flow-node]`/`[data-flow-node-role]`/时长 tertiary 规则、移除图例相邻层句）。
2. **删除 r86 新增测试**：`rm test/r86-flow-adjacent-deps-layout.test.ts test/r86-flow-adjacent-deps-canvas.test.ts test/r86-flow-adjacent-deps-qa.test.ts`。
3. **回退 20 个既有测试文件与夹具的 r86 迁移 hunk**（列表见 §1.3；只回退锁旧 r86 契约的断言，勿动并行改动）。
4. **重建并验证**：`pnpm build` 重建双产物；`pnpm typecheck`、`pnpm test` 全量通过（回退后用例数按当次实测如实回报），`npm pack --dry-run` 9 文件。
5. **元数据回退**：`package.json` 版本改回 `0.3.12`；`README.md` / `README.en.md` 顶部版本、升级段旧版/确认版本与基线改回回退后的实测值；`AGENTS.md` §4 注释与 §5 删除本次追加的 R86 条目（可留一行「R86 已回退」，保留 R84/R85 条目）；本文件顶部标注「已回退」并保留历史。
6. **重新安装 profile**：按 §4.1 重新 `pnpm remove` / `pnpm add "file:$REPO"`，重载宿主并刷新 GUI；确认 `grep -n '"version"' node_modules/dsh-auto-team/package.json` 为 `0.3.12`。

回滚失败先看哪里：先 `git status --porcelain` 确认只动了上述文件、没有误回退 `src/host/**` 与 `src/shared/**`；再跑 `pnpm typecheck` 看是否有新字段/新常量残留引用（如 `flowCodeTextOf`、`data-flow-code`、`FLOW_CARD_ROW_STEP=88` 等）。

---

## 5. 范围外 / 已知限制 / 风险

- **未做真实浏览器渲染验收**：r86 画布用例在假 DOM + 最小 hooks 运行时下执行；未在 Chromium/WebKit 或真实宿主 profile 中验证 CSS 像素截断、换行、`overflow:hidden` 视觉、Pointer Events 手感与 `prefers-reduced-motion` 表现（`02-qa-report.md` §7）。
- **对比度未实测**：样式只断言使用宿主 token 与 `font:` 简写，未在真实宿主主题下计算颜色对比度。
- **真机 a11y 未验证**：标题层级、`aria-label`、`aria-hidden` 按 DOM 属性断言，未用屏幕阅读器核验实际播报顺序。
- **真机宿主流程未测**：未启动隔离宿主实际点击流程图；2 例 `R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子按仓库默认 skip。
- **性能未测**：未测 200+ 任务的布局耗时与大图渲染帧率；仅覆盖给定夹具规模。
- **变异矩阵**：QA 执行 7 个变异（M1–M7）全部判红后按 sha256 还原；其余设计建议变异点由正向断言覆盖，未逐一变红验证。
- **测试文件命名**：任务卡/门禁使用 `test/r86-flow-adjacent-deps-qa.test.ts`；设计 §11 D 的简写文件名以任务卡为准。
- **全量基线来自并行工作树**：q1 在含本次 r86 三个实现文件与测试改动的当前工作树测得 `2242 例 / 2240 通过 / 0 失败 / 2 skipped`；未在隔离树复跑。w1 未改源码与测试，只复跑定向 46 例与版本/打包断言。
- **环境告警**：`pnpm` 打印 `WARN Unsupported engine: wanted {"node":"^24.22.3 || >=26.13.1"} (current v26.11.1)`，为既有环境告警。
- **未做发布动作**：w1 未 commit/push、未 npm publish、未写入真实 profile；`lib/` 沿用 q1 构建产物，w1 未重建。

---

## 6. 相关文件

- 设计：`docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md`
- QA 验收报告（PASS）：`docs/teamflow/2026-12-20-r86-flow-adjacent-deps/02-qa-report.md`
- 实现：`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`
- 测试：`test/r86-flow-adjacent-deps-layout.test.ts`、`test/r86-flow-adjacent-deps-canvas.test.ts`、`test/r86-flow-adjacent-deps-qa.test.ts` 及 20 个迁移测试 + `test/flow-r84-kit.ts`
- 发布元数据：`package.json`、`README.md`、`README.en.md`、`AGENTS.md`（§4 / §5）、本文件
