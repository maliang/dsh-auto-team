# r87 角色容器头不盖住容器右边框 · 发布记录（v0.3.14）

| 项 | 值 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-20-r87-stage-head-border/` |
| 需求 | 角色容器头部不再盖住容器 1px 右边框（`headWidth = colW − 2×border`） |
| 版本 | `0.3.13` → `0.3.14`（patch） |
| 质量门禁 | `docs/teamflow/2026-12-20-r87-stage-head-border/02-qa-report.md`：**PASS**（q1 独立验收） |
| 记录人 | docs-w1（技术文档工程师，发布文档任务 w1） |
| 记录日期 | 2026-12-20 |

---

## 1. 变更点（相对 v0.3.13）

r87 是单点缺陷修复：只改 `src/client/viewmodel.ts` 一行公式（加一行注释）与测试/文档。`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`、`src/shared/**`、`src/host/**`、HTTP 路由、持久化 schema、`FlowView` / `FlowLayout` / `FlowStageView` 数据契约、`FlowCanvas` props、三个挂载面（`HistoryTab` / `TasksTab` / `LibraryPage`）传参均未改。`lib/client.js` 由 q1 的 `pnpm build` 重建（`lib/index.js` 未变）。

### 1.1 根因与修复：`src/client/viewmodel.ts:3619`

- **容器样式**（`src/client/styles.ts:2356`，`[data-region="task-flow"] [data-flow-stage]`）：`position: absolute; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2, currentColor); border-radius: …; background: …`。
- **头部样式**（`src/client/styles.ts:2368`，`[data-flow-stage-head]`）：`position: absolute; left: 0; top: 0; box-sizing: border-box; width: 100%; height: 32px; overflow: hidden; border-bottom: 1px solid …; border-radius: 8px 8px 0 0; background: …`。
- **DOM**（`src/client/views/FlowCanvas.tsx:487/497`）：`<div data-flow-stage-head … style={{ width: stage.headWidth, height: stage.headHeight }}>`。
- **根因**：绝对定位子元素 `left: 0` 的包含块是容器的 **padding box**（1px 边框内侧），起点在 `stage.x + 1`。旧公式 `stage.headWidth = colW` 让头部覆盖 `[stage.x + 1, stage.x + 1 + colW]`，比容器外右缘 `stage.x + colW` 多出 1px，头部背景/底边框压住右侧 1px 边框。
- **修法**（`src/client/viewmodel.ts:3619`）：

  ```ts
  // r87：头是容器内 left:0 的 absolute 子元素，起点在 1px 边框内侧；宽 2px 会盖住右边框。
  stage.headWidth = round2(colW - 2 * FLOW_STAGE_BORDER)
  ```

  头部占 `[stage.x + 1, stage.x + colW − 1]`，右缘恰好在右 1px 边框内侧，与外右缘相差 1px（`FLOW_STAGE_BORDER = 1`，头部高度 `FLOW_STAGE_HEAD_HEIGHT = 32` 未变）。
- **各档实测值**（`02-qa-report.md` §2）：单角色 @320 `width=296 → headWidth=294`；2 角色 @900 `colW=424 → 422`（x=12/464）；2 角色 @320 放不下 `colW=258 → 256`（`layout.width=568`）；3 角色 @900 `colW=273.33 → 271.33`（x=12/313.33/614.67）；多层级 @1600 `colW=506.67 → 504.67`、@320 `258 → 256`（`layout 568×804`）。容器外框、卡片坐标、层/列几何均未变。

### 1.2 测试（不删覆盖）

- **新增实现方测试** `test/r87-stage-head-border.test.ts`（8 例，`r87-01`–`r87-08`）：常量（border 1 / 头高 32）、单列 320、多列 900、320 宽多角色、多角色多层 1600/320、绝对坐标全夹具不变量（头右缘 = 容器外右缘 − 1）、负向判据（旧公式 `colW` 越过外右缘）、容器外框宽度与卡片坐标不漂移。
- **新增 QA 独立验收** `test/r87-stage-head-border-qa.test.ts`（9 例，`QA-R87-01`–`QA-R87-09`，独立夹具 `r87q-*`，不 import 实现方夹具）：
  - `QA-R87-01` 解析 `src/client/styles.ts` 规则文本：容器 `border: 1px solid` + `box-sizing: border-box`；头 `position: absolute`、`left: 0`、`overflow: hidden`、`border-radius`、`box-sizing: border-box`；
  - `QA-R87-02`–`05` 布局字面量：solo@320、two@900、two@320、multiLevel@1600/@320、threeRoles@900（含小数 `273.33 → 271.33`）；
  - `QA-R87-06` 4 夹具 × 8 档宽（240/296/320/375/530/900/1200/1600）+ NaN 回退（=240）逐容器复算不变量，同时锁定容器外框与卡片坐标；
  - `QA-R87-07` 假 DOM + 最小 hooks 真实渲染 `FlowCanvas`：头 inline `style.width === headWidth`（且 `≠ stage.width`）、`style.height=32`、`headLeft = stage.left + 1`、`headRight = round2(headLeft + style.width) === round2(stage.x + 1 + headWidth) === round2(stage.width − 1 相对容器外右缘)`，配对校验容器 key / 头 `aria-label` / `aria-level=4`；
  - `QA-R87-08` 900 与 320 两次挂载头宽随 `clientWidth` 变化（422/256，非默认 296 冒充）；
  - `QA-R87-09` 负向判据自检：旧公式 `headWidth = stage.width` 在全部夹具/宽度下头部右缘越界 2px，必不满足。
- **迁移 7 个既有测试文件**（仅更新锁旧 `headWidth = stage.width` 的断言，不删覆盖）：`test/r16-flow-canvas.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r84-flow-dag-layout.test.ts`、`test/r86-flow-adjacent-deps-qa.test.ts`、`test/viewmodel.test.ts`。
- **QA 负向变异 M1**：把 `src/client/viewmodel.ts:3619` 改回 `stage.headWidth = colW` → `node --test test/r87-stage-head-border-qa.test.ts` 退出码 1，`tests 9 / pass 1 / fail 8`（仅不读布局值的 `QA-R87-01` 绿）；按 sha256 还原后（`src/client/viewmodel.ts` sha256 `7bad1e68…c3dc87` 前后一致）复跑 9/9 绿。
- **全量基线**：r86 的 `2242 例（2240 通过 / 0 失败 / 2 skip）` → 实现方 +8 例至 2250（2248 + 2）→ QA 再 +9 例至 **2259 例（2257 通过 / 0 失败 / 2 例缺省 skip：`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子）**；该数字来自 q1 全量门禁实测（`02-qa-report.md` §3）。

### 1.3 发布元数据（w1）

- `package.json`：`version` `0.3.13` → `0.3.14`。
- `README.md` / `README.en.md`：顶部版本 `dsh-auto-team@0.3.14`；升级段旧版说明 `0.3.13` → 确认 `0.3.14`；实测基线更新为 `2257 通过 / 0 失败 / 2 skipped（共 2259 例，2026-12-20）`。命令块 26 行、章节结构、行数未动。
- `AGENTS.md`：§4 验证命令注释更新为 2259 例口径（2257 通过 + 2 例缺省 skip）；§5 末尾追加 2026-12-20 的 R87 条目，不覆盖任何既有条目。
- w1 只改版本号与文档，**未改源码与 `lib/`**；构建产物沿用 q1 门禁的 `pnpm build` 结果（`lib/client.js` 705,651 B / `lib/index.js` 831,202 B）。

---

## 2. 验收标准（AC）与判定方式

| AC | 可观测结果 | 判定方式（命令 / 断言）与落点 |
|---|---|---|
| AC1 布局 `headWidth` | 单列 / 多列 / 320 宽 / 多角色 / 多层级：`headWidth = width − 2 × FLOW_STAGE_BORDER`（小数按 `round2`）；`FLOW_STAGE_BORDER=1`、头高 32 | `node --test test/r87-stage-head-border.test.ts test/r87-stage-head-border-qa.test.ts`（`r87-01`–`r87-05`、`QA-R87-01/02/03/04/05/06`）全过；落点 `src/client/viewmodel.ts:3619` |
| AC2 DOM 头宽与右缘 | `[data-flow-stage-head]` inline `style.width === headWidth`；头右缘 = `stage.x + 1 + headWidth = stage.x + stage.width − 1`；头宽随 `clientWidth` 实测变化 | `r87-06/07`、`QA-R87-07/08`；落点 `src/client/views/FlowCanvas.tsx:487/497`（inline style 与 `aria-level=4`） |
| AC3 CSS 契约 | 容器 `border: 1px solid`、`box-sizing: border-box`；头 `position: absolute`、`left: 0`、`overflow: hidden`、含 `border-radius`、`box-sizing: border-box` | `r87-01`、`QA-R87-01`（解析 `src/client/styles.ts` 规则文本）；落点 `src/client/styles.ts:2356/2368` |
| AC4 负向可判红 | 把 `headWidth` 改回 `colW`（旧公式）时新测试必红；还原后 9/9 绿、源码 sha256 一致 | `QA-R87-09` 自检 + `02-qa-report.md` §4 M1 实测（退出码 1，8 红）；落点 `src/client/viewmodel.ts:3619` |
| AC5 不回归 | 修复只动 `headWidth`：容器外框、卡片 x/y/w、层/列几何、layout 高不漂移 | `r87-08`、`QA-R87-06`（4 夹具 × 8 档宽 + NaN 回退）；黄金值见 `QA-R87-02`–`05` |
| AC6 门禁与交付 | `pnpm typecheck` + 全量 `pnpm test`（2259 例：2257 通过 / 0 失败 / 2 skip）+ `pnpm build` + 双产物 import + `npm pack --dry-run` 9 文件 + QA 报告 PASS + 本发布文档 | `02-qa-report.md` §3 全退出码 0；本文件 §3.1/§3.2 w1 定向门禁实测退出码 0 |

**范围外（不做）**：不发布 npm、不 commit/push、不安装到真实 profile；不改 `FlowCanvas.tsx` / `styles.ts` / `src/host/**` / `src/shared/**` 契约与三个挂载面；不新增运行期开关；不保留旧 `headWidth = colW` 兼容分支。

---

## 3. 验证命令与测试基线

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`（下同）。前置：Node `v26.11.1`、pnpm `10.34.7`（`pnpm` 会打印既有 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"}`，不影响退出码）。

### 3.1 q1 全量门禁证据（`02-qa-report.md` §3，2026-12-20 实测）

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 1 | `node --test test/r87-stage-head-border-qa.test.ts` | 0 | `tests 9 / pass 9 / fail 0 / skipped 0`（476.96 ms；`/tmp/r87-q1-qa.log`） |
| 2 | `pnpm typecheck` | 0 | `tsc --noEmit` 无输出（`/tmp/r87-q1-typecheck.log`） |
| 3 | `pnpm typecheck && pnpm test > /tmp/r87-q1-full.log 2>&1` | 0 | **tests 2259 / pass 2257 / fail 0 / cancelled 0 / skipped 2 / todo 0**（81833.86 ms；`/tmp/r87-q1-full.log`）。基线：m1 交付 2250（2248 过 + 2 skip）+ QA 新增 9 例 = 2259 |
| 4 | `pnpm build` | 0 | `lib/index.js` 831.20 kB（831,202 B，未变）、`lib/client.js` 705.65 kB（705,651 B，更新含 r87 修复，`/tmp/r87-q1-build.log`） |
| 5 | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无异常（`/tmp/r87-q1-import-index.log` 空） |
| 6 | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无异常（`/tmp/r87-q1-import-client.log` 空） |
| 7 | `npm pack --dry-run` | 0 | 9 文件：`LICENSE`、`README.en.md`、`README.md`、`cordis.patch.yml`（646 B）、`lib/client.js`（705.7 kB）、`lib/index.js`（831.2 kB）、`locale/en.json`、`locale/zh.json`、`package.json`；package 470.8 kB / unpacked 1.6 MB；`dsh-auto-team-0.3.13.tgz`（`/tmp/r87-q1-pack.log`） |
| 8 | M1 负向变异（`headWidth` 改回 `colW`）后 `node --test test/r87-stage-head-border-qa.test.ts` | 1 | tests 9 / pass 1 / fail 8；还原后 sha256 一致、复跑 9/9 绿 |

### 3.2 w1 收尾定向门禁（2026-12-20 实测）

```bash
pnpm typecheck && test -f docs/teamflow/2026-12-20-r87-stage-head-border/03-release-notes.md && grep -q 'R87' AGENTS.md && node -e "const v=require('./package.json').version; if(!/^0\.3\.\d+$/.test(v)||v<'0.3.14')process.exit(1)" && node --test test/r33-readme-guard.test.ts test/r87-stage-head-border.test.ts test/r87-stage-head-border-qa.test.ts > /tmp/r87-w1-scoped.log 2>&1; rc=$?; tail -8 /tmp/r87-w1-scoped.log; exit $rc
```

实测结果（2026-12-20，w1 收尾）：命令退出码 `0`；`/tmp/r87-w1-scoped.log` 尾部 `ℹ tests 24 / ℹ pass 24 / ℹ fail 0 / ℹ cancelled 0 / ℹ skipped 0 / ℹ todo 0 / ℹ duration_ms 441.86475`（r33 7 例 + r87 8 例 + QA 9 例）。

- `pnpm typecheck`：退出码 0（`tsc --noEmit` 无错误输出）。
- 定向 3 文件：`test/r33-readme-guard.test.ts`（7 例，版本/命令/图片守卫）+ `test/r87-stage-head-border.test.ts`（8 例）+ `test/r87-stage-head-border-qa.test.ts`（9 例）共 24 例，退出码 0。
- 版本断言：`node -e "console.log(require('./package.json').version)"` 实测输出 `0.3.14`。
- `npm pack --dry-run`：`total files: 9`（`LICENSE`、`README.en.md`、`README.md`、`cordis.patch.yml` 646 B、`lib/client.js` 705.7 kB、`lib/index.js` 831.2 kB、`locale/en.json`、`locale/zh.json`、`package.json`），文件名 `dsh-auto-team-0.3.14.tgz`，package size 470.8 kB / unpacked 1.6 MB（w1 改版本号后复核）。

### 3.3 最小复现路径

```bash
node --test test/r87-stage-head-border.test.ts test/r87-stage-head-border-qa.test.ts
node -e "console.log(require('./package.json').version)"   # 期望 0.3.14
```

### 3.4 构建与产物（q1 证据；w1 未重建）

- `lib/client.js`：705,651 B（705.65 kB），q1 `pnpm build` 重建，含 `src/client/viewmodel.ts:3619` 修复。
- `lib/index.js`：831,202 B（831.20 kB），r87 未改 host 源码，未变。
- 双产物 `node --input-type=module -e "await import('./lib/…')"` 退出码 0；`npm pack --dry-run` 9 文件（w1 升 `0.3.14` 后复核）。

---

## 4. 升级与回滚预案

### 4.1 升级到 v0.3.14（本地 profile）

r87 无 schema / 数据结构 / 持久化字段变更，无数据迁移，配置与 run 状态兼容；纯 client 视图/布局修复。需重载宿主并刷新 GUI 才会加载新的 `lib/client.js`。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm build
# 在 profile 目录执行（$REPO 为仓库根；只硬链 lib/ 不会更新 profile 里的 package.json 版本）
pnpm remove dsh-auto-team && pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望 "version": "0.3.14"
```

完成后重启宿主并刷新 GUI。期望：`node -e "console.log(require('./package.json').version)"` 输出 `0.3.14`；任务页/历史页流程画布中每个角色容器头部左右各留 1px 边框，不再压住右侧圆角边框；容器外框宽度、卡片位置、层级/列布局与 v0.3.13 一致（仅头部宽度每侧少 1px）。若右边框仍被盖住，先确认 profile 的 `package.json` 已是 `0.3.14` 并重载宿主。

### 4.2 运行期回退（无数据影响）

- r87 是纯视图/布局修复，**没有独立运行期开关**；如视觉或布局异常，直接按 §4.3 回退代码或临时把 profile 指回 v0.3.13 产物后重载宿主。不需要改任何数据或配置。
- 临时止血：把 `lib/client.js` 换回 v0.3.13 的产物（或让 `$REPO` 的 `lib/` 与 `package.json` 回到 `0.3.13` 后重新 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"`）并重载宿主；临时状态与源码不一致，事后必须完成 §4.3 的源码与测试回退。

### 4.3 代码回滚到 v0.3.13

适用：需要把 r87 整体撤回、且保留其它并行改动（按 hunk 回退，勿整文件 checkout）：

1. **源码**：`src/client/viewmodel.ts:3619` 把 `stage.headWidth = round2(colW - 2 * FLOW_STAGE_BORDER)` 改回 `stage.headWidth = colW`，删除上一行 r87 注释。
2. **删除 r87 新增测试**：`rm test/r87-stage-head-border.test.ts test/r87-stage-head-border-qa.test.ts`。
3. **回退 7 个既有测试的 r87 迁移 hunk**（只把 `headWidth` 期望改回 `stage.width` / 删掉 r87 注释，不删覆盖）：`test/r16-flow-canvas.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r84-flow-dag-layout.test.ts`、`test/r86-flow-adjacent-deps-qa.test.ts`、`test/viewmodel.test.ts`。
4. **重建并验证**：`pnpm build` 重建双产物；`pnpm typecheck`、`pnpm test`（用例数按当次实测如实回报）、双产物 import、`npm pack --dry-run` 9 文件。
5. **元数据回退**：`package.json` 版本改回 `0.3.13`；`README.md` / `README.en.md` 顶部版本、升级段旧版/确认版本与基线改回回退后的实测值；`AGENTS.md` §4 注释改回回退后的实测例数，§5 删除本次追加的 R87 条目（保留 R84/R85/R86 条目）；本文件顶部标注「已回退」并保留历史。
6. **重新安装 profile**：按 §4.1 重新 `pnpm remove` / `pnpm add "file:$REPO"`，重载宿主并刷新 GUI；确认 `grep -n '"version"' node_modules/dsh-auto-team/package.json` 为 `0.3.13`。

回滚失败先看哪里：先 `git status --porcelain` 确认只动了上述文件、`src/host/**` 与 `src/shared/**` 未被误回退；再 `grep -n 'stage.headWidth' src/client/viewmodel.ts` 应只剩 `stage.headWidth = colW` 一处赋值；再跑 `pnpm typecheck` 看是否有残留的 `r87` / `headWidth` 断言引用。

---

## 5. 范围外 / 已知限制 / 风险

- **未做真实浏览器渲染验收**：`02-qa-report.md` §7 明确未在 Chromium/WebKit 或真实宿主页面截图核验几何；结论来自 `flowLayoutOf` 纯函数 + 假 DOM 读取 `FlowCanvas` inline style + `styles.ts` 规则文本断言。真实浏览器下 `position:absolute` 相对 padding box 的像素表现、`overflow:hidden` 截断与 `border-radius` 圆角视觉未做像素级核验。
- **宿主主题 token 未实测**：未在真实宿主深浅主题下验证 `--dsw-alias-border-l2` 等 token 的回退值与边框对比度/可见性。
- **真机 a11y 未验证**：`aria-label` / `role="heading"` / `aria-level=4` 只按 DOM 属性断言，未用屏幕阅读器核验播报。
- **真机宿主流程未测**：未启动隔离宿主实际点击流程图；2 例 `R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子按仓库默认 skip。
- **性能未测**：未测 200+ 任务的布局/渲染耗时；仅覆盖给定夹具规模。
- **全量基线来自并行工作树**：q1 在含 r87 改动的当前工作树实测 `2259 例 / 2257 通过 / 0 失败 / 2 skipped`；w1 未重跑全量，只跑定向 24 例 + typecheck + 版本/打包断言。
- **环境告警**：`pnpm` 打印 `WARN Unsupported engine: wanted {"node":"^24.22.3 || >=26.13.1"} (current v26.11.1)`，为既有环境告警。
- **未做发布动作**：w1 未 commit/push、未 npm publish、未写入真实 profile；`lib/` 沿用 q1 构建产物，w1 未重建。

---

## 6. 相关文件

- QA 验收报告（PASS）：`docs/teamflow/2026-12-20-r87-stage-head-border/02-qa-report.md`
- 实现：`src/client/viewmodel.ts:3619`
- 样式：`src/client/styles.ts:2356`（`[data-flow-stage]`）、`src/client/styles.ts:2368`（`[data-flow-stage-head]`）
- 渲染：`src/client/views/FlowCanvas.tsx:487/497`
- 测试：`test/r87-stage-head-border.test.ts`、`test/r87-stage-head-border-qa.test.ts` 及 7 个迁移测试
- 发布元数据：`package.json`、`README.md`、`README.en.md`、`AGENTS.md`（§4 / §5）、本文件
