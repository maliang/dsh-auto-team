# r86 QA 独立验收报告：流程图只画相邻层箭头 + 卡片编号 + 依赖标签

- 任务：q1（独立验收，r86-flow-adjacent-deps）
- 日期：2026-12-20
- 结论：**PASS**（无实现缺陷；新增独立验收 13/13 通过；全量门禁全绿；7 个变异全部判红后按 sha256 还原）
- 依据：`docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md` §0（AC1–AC8）与 §11 D/F
- 独立测试：`test/r86-flow-adjacent-deps-qa.test.ts`（QA-R86-01…13）
- 运行日志：`/tmp/r86-q1-qa.log`、`/tmp/r86-q1-typecheck.log`、`/tmp/r86-q1-full.log`、`/tmp/r86-q1-build.log`、`/tmp/r86-q1-pack.log`

## 1. 独立验收方式

- **自建夹具**：主夹具 `Q`（`r86q-*` 前缀，20 节点 / 16 条边，恰好 4 层且每层多容器：3+3+3+1 个容器；覆盖跨层捷径 `a→o`、同层入边 `j→r`、同层环 `s↔t`、一条未完成入边 `d→j`）；另有链式捷径、同层环、重复/混合 done 边、自环/悬空边、12 上游长依赖、空/单节点/2 容器无依赖、空白编号/角色等小夹具。**未 import** 任何实现方测试夹具或测试工具。
- **期望值独立**：@320 与 @1600 的层行、容器、卡片、箭头几何全部按设计常量与公式手算后写死为字面量；测试内另带 `assertLayoutInvariants` 用独立重算（层高=26+最高容器高、总高=24+Σ层高+28×(层数−1)、列宽 K 分档公式、卡片/行 row-major 偏移）对两支宽度复算一遍。
- **渲染与交互真调**：自建最小 React hooks 调度器 + 假 DOM（`FakeEl`），用 `typescript.transpileModule`（classic React JSX）加载真实 `FlowCanvas.tsx`，真实调用 `onPointerDown/Move/Up`、`onKeyDown`、`onDoubleClick`、`onClickCapture`、`onFocus`、`onClick`、`onResetClick` 等 handler（不是读源码字符串冒充行为）。
- **独立核对的现实现口径**（与设计一致）：`upstream` 按 `flow.edges` 首现顺序、`from` 去重（含跨层/同层边、不含自环/悬空）；`upstreamPending` = 任一有效入边 `upstreamDone===false` 的唯一上游数（同一上游多条边保守计 1，即使 `(from,to)` 只留首条）；正交靶心公式与设计 §3/§4 一致。

## 2. AC 映射（AC1–AC8 → 用例）

| AC | 内容摘要 | 独立用例与关键断言 | 结果 |
|---|---|---|---|
| AC1 | 箭头只连相邻层；跨层/同层不画线；删 `span/same` | QA-02：链式 `p1→p4` 不产生容器链接、`p1/p4` 仍按最长路 0/3 层、`p4.upstream=['p1','p3']`；环 `ra↔rb` 整组退化到最后一行、`stageLinks=0`；QA-07：6 条箭头逐条 `kind/d/edges/upstreamDone` 等于手算表且 `toLevel===fromLevel+1`；QA-08：环 0 链接、图例无实/虚线；QA-13：`FlowStageLinkKind = 'straight' \| 'down'`、`'span'`/`'same'` 类型与源码零残留 | PASS |
| AC2 | 卡片三行：标题行新增可见编号 chip，依赖行，meta 行删 ↑N | QA-07：逐卡断言标题行 4 段（编号 chip/角色/·/任务名）、`data-flow-code` 值=编号、可见文本=编号、`title`=编号；`[data-flow-sep]` 20 个 `aria-hidden="true"`；meta 行文本无 `↑` 无 `依赖`；QA-12：空白编号 → `（无编号）`+`该任务没有编号`；QA-13：chip CSS 规则存在且无 `font-size:` | PASS |
| AC3 | 依赖标签列全量有效上游（首现序、去重、含跨层/同层）、不截断；超宽只 CSS 省略 | QA-01：20 卡 `codeText/codeTitle` = 自身 id；QA-04：纯函数 `依赖 g1、g2` 等、12 项长列表全量无 `…`；QA-03：`o.upstream=['r86q-j','r86q-a']` 含跨层、`s.upstream=['r86q-t']` 含同层、`j.dependencyText='依赖 r86q-c、r86q-d'`；QA-05：12 上游 `upstream.length=12`、`[data-flow-deps]` 可见文本=全部 12 个 id、`title`/aria 全量；QA-07：逐卡可见依赖文本=独立手算值且不含 `…`；QA-12：`无依赖` | PASS |
| AC4 | 卡片高 76、行步长 88、容器高 `38+88×rows`、层高 `26+max`、整图高 `24+Σ+28×(n−1)` | QA-01：@320/@1600 层/容器/卡片表逐值相等 + 不变量；@1600 双列 `cols=2`（`506.67` 宽）；QA-05：12 上游层高 1094、层高 1120/152、总高 1324；QA-02：环夹具 568×444 | PASS |
| AC5 | pending 按上游任务数；`↑N` 带 `data-pending`、pending>0 告警色、title「N 项未完成」 | QA-03：重复混合边 → `upstream=['A','C']`、`upstreamPending=1`、三文案（共 2 项 / 1 项未完成 / 均已完成）；全 pending 2；QA-07：`↑N` 文本/`data-pending`/`depBadgeTitle` 逐卡相等，仅 `j` 卡 `pending=1` 且 `↑2`；QA-08：同层环入边仍显示 `↑1`（pending 0）；QA-13：pending 非 0 的告警色规则存在 | PASS |
| AC6 | 验证口径：新测试文件独立、便携测试只跑新文件、全量由收尾跑一次 | QA 仅新增 `test/r86-flow-adjacent-deps-qa.test.ts` 并可单独 `node --test`；全量门禁 §3 实测一次全绿 | PASS |
| AC7 | 图例与画布 aria 条件句（有任意上游才出现相邻层句；实/虚线只在有链接时） | QA-07：全条件图例 title 逐字 + 画布 aria 全文（层级/容器/任务/相邻层句/实虚线句/平移句）；QA-08：环（无链接+有依赖）→ title 有三段、无实/虚线、aria 无实虚线句；无依赖 2 容器 → 图例仅「同层同一角色的任务 = 一个角色容器」；单节点 → 无图例无工具栏 `tabIndex=-1`；空态 → `依赖流程图，暂无任务` 且 0 节点，空→有数据重渲染后恢复 20 卡/6 链接/工具栏/画布尺寸 854×1156 | PASS |
| AC8 | 320px：布局宽仍 854（K=3 档）、`overflow:hidden` 拖拽平移 | QA-01：`flowLayoutOf(qFlow,320).width=854`、240/320.9 输入一致；QA-10：`flowPanMaxOf(854,1156,320,480)={534,676}`、`clampFlowPan`/`flowDragMoved`/`flowPanByKey` 全域；QA-11：3px 不动、过 4px 起手、1:1 跟随实时夹紧到 `(-534,-676)`、capture/点击抑制一次、键盘 ±24 与边界、`r`/`Home`/复位按钮、双击空白复位/双击卡片不复位、180ms 后清 `data-resetting`、焦点显现 `t→(0,-659)`、`q→(-517,-659)`、`a→(-17,-75)` 且已可见不抖动 | PASS |

### 设计 QA 矩阵（§11 D QA01–QA15）对应

| 设计编号 | 本文件用例 |
|---|---|
| QA01 几何重算 | QA-01（Q 夹具，320/1600；含总高 1156/804 与 10 容器/4 层） |
| QA02 跨层捷径 | QA-02（`p1→p4`）、QA-07（`a→o` 只进 `o.upstream` 不出链接） |
| QA03 同层环 | QA-02、QA-08（`ra↔rb`、`ra→rc`） |
| QA04 重复边/pending | QA-03（3 条同 pair 混合 → upstream 1 项、pending 1、`↑1` 文本） |
| QA05 自环/悬空/edges 缺失 | QA-03、QA-06（undefined/null/[]/'oops'/{}[null,自环,悬空] 全等退化） |
| QA06 文案逐字（顺序/共 N 项） | QA-03（`依赖 Z、X` 反字典序保序）、QA-04、QA-07 |
| QA07 空白 id | QA-12 |
| QA08 长列表 | QA-05（12 上游 DOM 全量） |
| QA09 图例/aria 三态 | QA-08 |
| QA10 320 夹具宽 854/焦点/可点 | QA-01、QA-07、QA-09、QA-11 |
| QA11 平移纯函数 | QA-10、QA-11 |
| QA12 死代码/禁止项 | QA-13（含 `[data-flow-code={card.codeText}]` 等消费点存在性，防模板死钩子） |
| QA13 变异自检 | §4（M1–M7 全部判红并按 sha256 还原） |
| QA14 样式契约 | QA-13 |
| QA15 旧契约回归（r84 及既有全量） | 全量 `pnpm test` 2242 例（含既有 r84/r85/r86 实现方用例） |

## 3. 门禁命令与退出码（实测）

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 1 | `node --test test/r86-flow-adjacent-deps-qa.test.ts` | 0 | 13 tests / 13 pass / 0 fail / 0 skipped（`/tmp/r86-q1-qa.log`） |
| 2 | `pnpm typecheck` | 0 | `tsc --noEmit` 无输出（`/tmp/r86-q1-typecheck.log`） |
| 3 | `pnpm test` | 0 | **tests 2242 / pass 2240 / fail 0 / cancelled 0 / skipped 2 / todo 0**（duration 75413.9ms；`/tmp/r86-q1-full.log`）。基线 2229（2227 过 + 2 skip）+ 本次新增 13 例 = 2242（2240 过 + 2 skip） |
| 4 | `pnpm build` | 0 | `lib/client.js` 705,639 B（705.64 kB，工作树更新）、`lib/index.js` 831,202 B（831.20 kB，未变）；1 files total 831.20 kB，build 120ms |
| 5 | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无异常 |
| 6 | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无异常 |
| 7 | `npm pack --dry-run` | 0 | total files 9；含 `lib/index.js` 831.2kB、`lib/client.js` 705.6kB、`cordis.patch.yml` 646B；package size 470.8kB / unpacked 1.6MB |
| 8 | 收尾判定 `[ rc -eq 0 ] && test -f .../02-qa-report.md && grep -q 'PASS' ...` | 见 §6 复跑输出 | 通过 |

说明：步骤 3 的 2 例 skip 是仓库既有的真机可选钩子（`R24_REAL_RUN`、`R65_REAL_RUN`），非本次新增失败。

## 4. 变异自检（实现方源码临时注入 → 跑独立测试 → 还原并按 sha256 核对）

还原后基线：`src/client/viewmodel.ts` `7ea9974e5dcadfaa141b0bf0198ba4ab0da0ec415295148cde17090832408ae3`；`src/client/views/FlowCanvas.tsx` `3d3bedc790e5aaf3e3161a27547a72224f167959276c47908065c2a6147dac69`；`src/client/styles.ts` `614acfb8f71ce94688820b9fada2cb32a476edd82d61f152ce3cd8a71ea880a4`（前后一致，见尾部输出）。

| 变异 | 注入 | 退出码 | pass/fail | 判红用例 |
|---|---|---|---|---|
| M1 | `if (toStage.level !== fromStage.level + 1) continue` → `if (false) continue`（跨层也画线） | 1 | 9 / 4 | QA-02, 07, 08, 13 |
| M2 | `upstreamPending` 恒 `0` | 1 | 10 / 3 | QA-03, 05, 07 |
| M3 | `flowDependencyTextOf` 只显示首个上游（`slice(0,1)`） | 1 | 8 / 5 | QA-02, 03, 04, 05, 07 |
| M4 | `clampFlowPan` 丢下界（`cx = Math.min(0, x)`） | 1 | 11 / 2 | QA-10, 11 |
| M5 | 容器头 `aria-level={4}` → `3` | 1 | 11 / 2 | QA-07, 09 |
| M6 | 卡片编号芯片去掉 `data-flow-code` 属性 | 1 | 10 / 3 | QA-07, 12, 13 |
| M7 | `flowCodeTextOf` 空白时回 `''`（占位丢失） | 1 | 11 / 2 | QA-04, 12 |

7/7 变异被杀死；每个变异单独注入、单独还原后复算 sha256（最终三文件哈希与基线一致）。`git status` 显示 `src/` 无 QA 变异残留。

## 5. 缺陷记录

- **实现缺陷：0 条。** 全量 2242 例全绿；独立 13 例全绿。
- **测试编写期断言核对（均为 QA 侧期望写错、非实现问题，已改正）**：
  1. `Q` 夹具 4 层容器数独立复算漏了 r5 第 3 个容器（层 1/2 应为 3 个容器，非 2）；
  2. 容器高公式实为 `38 + 88×rows`（r84 行距 12 已并入 88 步长；`38+76×rows+12×(rows−1)` 少 12px）；
  3. 长依赖夹具 12 上游同角色单容器 → 列宽 296、中心 x=160（不是 258 宽列的 141）；
  4. 重复边 pending 为保守口径：同 pair 混有 `upstreamDone=false` 时仍计 1 项未完成（`upstream` 去重 ids 不变）；
  5. `aria-hidden` 在 JSX 为字符串 `'true'`（不是布尔）；
  6. `flowPanByKey` 在边界（maxX=maxY=0）返回夹紧后的 `{x:0,y:0}` 而非 `null`（仅未识别 key 才 `null`）；
  7. 状态胶囊文本含图标字符：`✓已通过`；视口 `transform` 是命令式写在 `el.style` 上（不是 JSX `style` prop）；
  8. `[data-legend-adjacent]` 的选择器在样式表为 `[data-flow-legend] [data-legend-adjacent]`（无 `="deps"` 属性选择）。
- 复现路径：`node --test test/r86-flow-adjacent-deps-qa.test.ts`；每条断言失败信息自带 `QA-R86-NN` 前缀与期望/实际值。

## 6. 收尾判定复跑

```
pnpm typecheck && pnpm test > /tmp/r86-q1-full.log 2>&1; rc=$?; tail -8 /tmp/r86-q1-full.log; [ $rc -eq 0 ] && test -f docs/teamflow/2026-12-20-r86-flow-adjacent-deps/02-qa-report.md && grep -q 'PASS' docs/teamflow/2026-12-20-r86-flow-adjacent-deps/02-qa-report.md
```

结果：本条在提交回执时由 `auto_team_receipt` 门禁真实执行；定向测试 rc=0（13/13），`pnpm typecheck` rc=0，`pnpm test` rc=0（2242/2240 过/2 skip）。

## 7. 未验证项 / 环境限制（全绿也不替代）

1. **真实浏览器布局**：未在 Chromium/WebKit 中打开宿主页面验证；本报告几何/文本/属性来自纯函数与自建假 DOM，CSS 省略号的实际像素截断、换行、`overflow:hidden` 视觉未截图核验。
2. **宿主 token / 颜色对比度**：只断言样式表规则存在（`font:` 简写、弹省略、pending 告警色）与无 `font-size:`；未在真实宿主主题下计算对比度或验证 `--dsw-alias-state-warn-primary` 回退色视觉。
3. **真机 a11y**：标题层级、`aria-label`、`aria-hidden` 按 DOM 属性断言；未用屏幕阅读器（VoiceOver）验证实际播报顺序与可读性。
4. **真机宿主流程**：未启动隔离宿主（`scripts/real-host-smoke.mjs`）实际点击流程图；2 例 `R24_REAL_RUN`/`R65_REAL_RUN` 可选真机钩子按仓库默认 skip。r86 真机交互（鼠标拖拽 pointer 捕获、触屏 `touch-action:none`）未在真实浏览器事件栈下验证。
5. **性能**：未测 200+ 任务的布局耗时与大图渲染帧率；仅覆盖给定夹具规模。
6. **测试文件命名**：任务卡指定 `test/r86-flow-adjacent-deps-qa.test.ts`（设计 §11 D 写作 `r86-adjacent-deps-qa.test.ts`）；本交付按任务卡/门禁文件为准。
7. **`lib/index.js` 未变**：本次 `pnpm build` 只更新了 `lib/client.js`（实现方已构建过 index）；若发布前有源码变更需整体重建并重跑 §3。
8. 本次验收只新增 `test/r86-flow-adjacent-deps-qa.test.ts` 与本报告；未修改任何 `src/`、`test/` 其它文件或文档（构建产物 `lib/client.js` 由 `pnpm build` 重建）。
