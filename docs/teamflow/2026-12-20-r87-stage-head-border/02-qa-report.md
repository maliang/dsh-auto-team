# r87 QA 独立验收报告：角色容器头不得盖住容器右边框

- 任务：q1（独立验收，r87-stage-head-border）
- 日期：2026-12-20
- 结论：**PASS**（实现缺陷 0 条；新增独立验收 9/9 通过；全量门禁全绿；负向变异 M1 判红后按 sha256 还原）
- 依据：任务卡 q1 的验收判定（本迭代无独立设计文档，口径以任务卡与代码注释为准）：`headWidth = width − 2×border`；DOM 头 `inline style.width === headWidth` 且头右缘 = `stage.x + 1 + headWidth = stage.x + stage.width − 1`；CSS 容器 border 1px、头 `overflow:hidden`/含 `border-radius`；负向变异 M1 `headWidth` 改回 `colW` 必红 → 还原
- 独立测试：`test/r87-stage-head-border-qa.test.ts`（用例 `QA-R87-01` … `QA-R87-09`，9 例）
- 运行日志：`/tmp/r87-q1-qa.log`（新增用例）、`/tmp/r87-q1-m1.log`（变异）、`/tmp/r87-q1-typecheck.log`、`/tmp/r87-q1-full.log`、`/tmp/r87-q1-build.log`、`/tmp/r87-q1-pack.log`

## 1. 独立验收方式

- **自建夹具（未 import 任何实现方测试夹具/工具）**：`r87q-*` 前缀。
  - `A` solo：单角色单任务（单列）；
  - `B` twoRoles：2 角色同层、3 任务（1 个 2 行容器 + 1 个 1 行容器）；
  - `C` threeRoles：3 角色同层 4 任务（900 宽下 3 列等分带小数 `273.33 → headWidth 271.33`）；
  - `D` multiLevel：8 任务 / 7 条边 / 4 层 / 7 个角色容器（含角色复现 `alpha` 在 L0 与 L2 各一容器、L1 双容器、L2 汇合、L3 单容器）。
- **布局断言**：`QA-R87-02/03/04/05` 的 `x / y / width / headWidth / headHeight / layout.width / layout.height` 按 `FLOW_STAGE_BORDER=1`、`FLOW_STAGE_HEAD_HEIGHT=32`、`FLOW_CARD_HEIGHT=76`、`FLOW_CARD_ROW_GAP=12`、层高 `26+max(容器高)`、层间距 28 独立手算后写死为字面量；`QA-R87-06` 对 4 夹具 × 8 档宽（240/296/320/375/530/900/1200/1600）+ NaN 回退（=240）逐容器复算不变量。
- **DOM 断言（真调组件）**：自建最小 React hooks 调度器 + 假 DOM（`FakeEl`），用 `typescript.transpileModule`（classic React JSX）加载真实 `src/client/views/FlowCanvas.tsx`，用 `mountFlow` 给 `[data-flow-canvas]` 的 `clientWidth/clientHeight` 喂尺寸，真实走 `useState/useLayoutEffect` 量测 → 重排链路后读取宿主节点 `props.style`（inline style）与 `aria-label`。`QA-R87-07` 覆盖 solo@320、two@900、two@320、three@900、multiLevel@1600、multiLevel@320；`QA-R87-08` 反向确认 DOM 头宽确实随实测宽变化（900→422、320→256），排除默认 296 假绿。
- **CSS 断言**：`QA-R87-01` 解析 `src/client/styles.ts` 的两条规则体：容器 `border: 1px solid`、`box-sizing: border-box`、`position: absolute`；头 `position: absolute`、`left: 0`、`overflow: hidden`、`border-radius:`、`box-sizing: border-box`。
- **负向可判红**：`QA-R87-09` 在全部夹具/宽度下用旧公式 `headWidth = stage.width (=colW)` 重算头部右缘，断言其比安全位置 `stage.x + width − 1` 大 2px、`headFits` 必为 `false`；另用真实源码变异 M1（§4）验证。

## 2. AC 映射（任务卡口径 → 用例）

| AC | 验收点 | 独立用例与关键断言 | 结果 |
|---|---|---|---|
| AC1 布局 | `headWidth = width − 2 × FLOW_STAGE_BORDER`，跨多列 / 单列 / 320 宽 / 多角色（+多层级、3 列小数、NaN 回退） | QA-R87-02：solo@320 `width=296 → headWidth=294`；QA-R87-03：two@900 `colW=424 → headWidth=422`（x=12/464）；QA-R87-04：two@320 放不下 `colW=258 → headWidth=256`、`layout.width=568`；QA-R87-05：multiLevel@1600 7 容器 `774 → 772`（y=38/218/398/578）、multiLevel@320 `258 → 256`（layout 568×804，y=38/218/486/666）、three@900 `273.33 → 271.33`（x=12/313.33/614.67）；QA-R87-06：4 夹具 × 8 档宽 + NaN 全量不变量 | PASS |
| AC2 DOM | `[data-flow-stage-head]` 的 inline `style.width === headWidth`；头右缘 `stage.x + 1 + headWidth === stage.x + stage.width − 1` | QA-R87-07：6 个真实渲染场景逐容器断言 `head.style.width === s.headWidth`（且 `≠ s.width`）、`head.style.height=32`、`headLeft = stage.left + 1`、`headRight = round2(headLeft + head.style.width) === round2(s.x + 1 + s.headWidth) === round2(stage.left + stage.width − 1) === round2(s.x + s.width − 1)`；配对校验容器 key / 头 `aria-label`（第 N 层角色容器：name，共 count 个任务）/ `aria-level=4`，排除错位；QA-R87-08：900 与 320 两次挂载头宽 `[422,422]` vs `[256,256]`、容器宽 `[424,424]` vs `[258,258]`、viewport inline width 900 vs 568 | PASS |
| AC3 CSS | 容器 border 1px；头 `overflow: hidden`、含 `border-radius` | QA-R87-01：容器规则 `border: 1px solid …` + `box-sizing: border-box`；头规则 `position:absolute`、`left:0`、`overflow:hidden`、`border-radius:`、`box-sizing:border-box`；常量 `FLOW_STAGE_BORDER===1`、`FLOW_STAGE_HEAD_HEIGHT===32` | PASS |
| AC4 负向变异 | 把 `headWidth` 改回 `colW` 必红 → 还原 | §4 M1：`src/client/viewmodel.ts:3619` `stage.headWidth = round2(colW - 2 * FLOW_STAGE_BORDER)` → `stage.headWidth = colW`，`node --test` 退出码 1、9 例中 **8 红**（QA-R87-02…09 全红，仅不依赖布局值的 QA-R87-01 绿）；还原后 sha256 前后一致，复跑 9/9 绿 | PASS |
| AC5 不回归 | 修复只动 headWidth：容器外框、卡片坐标、层/列几何不漂移 | QA-R87-06：solo@320 容器 `[12,38,296,126]`、卡片 `[21,79,278]`；two@900 容器 `[12,38,424,214] / [464,38,424,126]`、卡片 `x/y/w` 三行；two@320 容器 `[12,38,258,214] / [298,38,258,126]`、卡片 `[21,79,240]` 等；QA-R87-05 层/容器 y 与 layout 高 804 按字面量锁定 | PASS |
| AC6 门禁与交付 | 全量 `pnpm typecheck` + `pnpm test` + `pnpm build` + 双产物 import + `npm pack --dry-run` + 本报告 | §3 #1–#8 实测退出码全 0；全量基线 2250（2248 过 + 2 skip）→ **2259（2257 过 + 2 skip）** | PASS |

## 3. 门禁命令与退出码（实测）

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 1 | `node --test test/r87-stage-head-border-qa.test.ts` | 0 | tests 9 / pass 9 / fail 0 / skipped 0（duration 476.96ms；`/tmp/r87-q1-qa.log`） |
| 2 | `pnpm typecheck` | 0 | `tsc --noEmit` 无输出（`/tmp/r87-q1-typecheck.log`） |
| 3 | `pnpm typecheck && pnpm test > /tmp/r87-q1-full.log 2>&1` | 0 | **tests 2259 / pass 2257 / fail 0 / cancelled 0 / skipped 2 / todo 0**（duration 81833.86ms；`/tmp/r87-q1-full.log`）。基线：m1 交付 2250（2248 过 + 2 skip）+ QA 新增 9 例 = 2259（2257 过 + 2 skip） |
| 4 | `pnpm build` | 0 | 双产物：`lib/index.js` 831.20 kB（831,202 B，未变）、`lib/client.js` 705.65 kB（705,651 B，工作树更新，含 r87 修复） |
| 5 | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无异常（`/tmp/r87-q1-import-index.log` 空） |
| 6 | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无异常（`/tmp/r87-q1-import-client.log` 空） |
| 7 | `npm pack --dry-run` | 0 | total files 9（`LICENSE`、`README.en.md`、`README.md`、`cordis.patch.yml` 646B、`lib/client.js` 705.7kB、`lib/index.js` 831.2kB、`locale/en.json`、`locale/zh.json`、`package.json`）；package size 470.8 kB / unpacked 1.6 MB；`dsh-auto-team@0.3.13`（`/tmp/r87-q1-pack.log`） |
| 8 | 收尾判定（§6 原命令） | 0 | 见 §6；报告落盘含 `PASS` |

说明：步骤 3 的 2 例 skip 是仓库既有的真机可选钩子（`R24_REAL_RUN`、`R65_REAL_RUN`），非本次新增失败。环境提示 `WARN Unsupported engine: wanted {"node":"^24.22.3 || >=26.13.1"} (current v26.11.1, pnpm 10.34.7)` 为仓库既有警告，不影响门禁退出码。

## 4. 负向变异 M1（`headWidth` 改回 `colW`）

- 注入前 sha256（`src/client/viewmodel.ts`）：`7bad1e681334351ad2cbbd9ea23febe67711410a3491dc0940942cdad0c3dc87`
- 注入（临时改 `src/client/viewmodel.ts:3619`）：

  ```diff
  -    stage.headWidth = round2(colW - 2 * FLOW_STAGE_BORDER)
  +    stage.headWidth = colW
  ```

- 命令：`node --test test/r87-stage-head-border-qa.test.ts > /tmp/r87-q1-m1.log 2>&1`（`|| true` 后读取摘要）
- 结果：**退出码 1；tests 9 / pass 1 / fail 8**。判红用例：`QA-R87-02`（solo@320 期望 headWidth 294，实际 296）、`QA-R87-03`（expected 422, actual 424）、`QA-R87-04`（expected 256, actual 258）、`QA-R87-05`（multiLevel/three 头宽与 y 期望不符）、`QA-R87-06`（不变量 headWidth === width−2）、`QA-R87-07`（DOM 头 inline style.width 期望 headWidth）、`QA-R87-08`（DOM 头宽 900→424 而非 422、320→258 而非 256）、`QA-R87-09`（旧公式 `headFits` 反而返回 true）。仅 `QA-R87-01`（常量/CSS 规则，不读布局值）保持绿——属预期，CSS 是独立不变量。
- 还原：`cp /tmp/r87-q1-viewmodel.ts.bak src/client/viewmodel.ts`；还原后 sha256 = `7bad1e681334351ad2cbbd9ea23febe67711410a3491dc0940942cdad0c3dc87`（前后一致）；`grep -n "stage.headWidth ="` = `3619:    stage.headWidth = round2(colW - 2 * FLOW_STAGE_BORDER)`；复跑 QA 用例 **9/9 绿（rc=0）**。`git status` 中 `src/client/viewmodel.ts` 仅剩 m1 的原修复 diff（1 行公式改动 + 注释），无 QA 变异残留。

## 5. 缺陷记录

- **实现缺陷：0 条。** 独立 9 例、全量 2259 例全绿；容器级箭头/层/容器几何未受本次改动影响。
- **测试编写期断言核对（QA 侧手算期望写错，非实现问题，已改正）**：
  1. 首版把单行容器高按 `2×1+32+8+56+8=106` 算，实际卡片高 `FLOW_CARD_HEIGHT=76` → 单行容器高 `126`、2 行 `214`；层高 = `26 + max(容器高)`（152 / 240），`stage.y = level.y + 26`；
  2. 因此 multiLevel@1600 的 stage y 应为 38/218/398/578（原写 38/198/358/518），@320 应为 38/218/486/666（原写 38/198/426/586），layout.height 应为 804（原写 704）；
  3. 修正后所有期望值与布局输出一致、不变量自洽；此两处仅影响 QA 用例字面量，未改实现。
- 复现路径：`node --test test/r87-stage-head-border-qa.test.ts`；断言失败信息均带 `QA-R87-NN` 前缀与期望/实际值（如 `headWidth 应等于 width − 2×border`、`头 inline style.width 应等于 headWidth`、`头右缘 = stage.x + stage.width − 1`）。

## 6. 收尾判定复跑

```
pnpm typecheck && pnpm test > /tmp/r87-q1-full.log 2>&1; rc=$?; tail -8 /tmp/r87-q1-full.log; [ $rc -eq 0 ] && test -f docs/teamflow/2026-12-20-r87-stage-head-border/02-qa-report.md && grep -q 'PASS' docs/teamflow/2026-12-20-r87-stage-head-border/02-qa-report.md
```

实测结果：`rc=0`；`/tmp/r87-q1-full.log` 尾部 `ℹ tests 2259 / ℹ pass 2257 / ℹ fail 0 / ℹ cancelled 0 / ℹ skipped 2 / ℹ todo 0 / ℹ duration_ms 81833.86`；报告文件存在且包含 `PASS`。

## 7. 未验证项 / 环境限制（全绿也不替代）

1. **无真实浏览器截图**：未在 Chromium/WebKit 打开宿主页面截图核验；几何结论来自 `flowLayoutOf` 纯函数 + 假 DOM 读 FlowCanvas 渲染出的 inline style，CSS 结论来自规则文本断言。真实浏览器下 `position:absolute` 相对 padding box 的像素表现、`overflow:hidden` 截断与 `border-radius` 圆角视觉未做像素级核验（按 CSS 规范 `absolute` 子元素定位基准为 padding box，与任务卡口径一致）。
2. **宿主主题 token**：未在真实宿主深浅主题下验证 `--dsw-alias-border-l2` 等 token 回退值与边框可见性/对比度。
3. **真机 a11y**：`aria-label`/`role=heading`/`aria-level=4` 只按 DOM 属性断言，未用屏幕阅读器验证播报。
4. **真机宿主流程**：未启动隔离宿主实际点击流程图；2 例 `R24_REAL_RUN`/`R65_REAL_RUN` 可选真机钩子按仓库默认 skip。真实鼠标/触屏拖拽与画布平移未在真实浏览器事件栈下验证。
5. **性能**：未测 200+ 任务的布局/渲染耗时；仅覆盖给定夹具规模。
6. 本次验收新增 `test/r87-stage-head-border-qa.test.ts` 与本报告；`pnpm build` 重建了 `lib/client.js`（工作树更新，`lib/index.js` 未变），未改任何 `src/`、其它 `test/`（m1 的既有改动保持原样）。
