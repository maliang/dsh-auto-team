# r82 流程图按角色泳道重写 + 拖拽平移 — QA 独立验收报告（q1）

- 时间：2026-12-18
- 角色：QA 测试工程师（独立验收，非实现方）
- 被测对象：f1 改动（`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`、`test/r82-flow-vertical-pan.test.ts` 及 01-design §9.2 清单内的既有测试迁移）
- 依据：`docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md`
- 结论：**PASS**（全部门禁退出码 0；5 个变异均判红后恢复且 sha256 前后一致；未验证项与 1 条非阻断可接受偏差见文末）

## 1. 独立验收测试

新增 `test/r82-flow-vertical-pan-qa.test.ts`（1278 行，15 例 `QA-R82-01`–`QA-R82-15`，独立夹具前缀 `r82q-*`，不复用实现方夹具）：

- 夹具：`screenshotSpecs()`（r1/m1/a1 全为 `devops`，r1 为根 → a1 分叉，u2 为 `qa`）、`oneRole()`、`qnode/qedge/qlayout`；独立于实现方 `test/r82-flow-vertical-pan.test.ts`。
- 纯逻辑：`flowLayoutOf` 几何/列序/连线/退化 与 `flowDragMoved`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey` 纯函数边界。
- 运行时：测试内自带最小 React hooks 调度器 + 假 DOM（`clientWidth/clientHeight`、`style`、`focus`、`setPointerCapture` 记录），用 `ts.transpileModule` 直接加载 `FlowCanvas.tsx` 的真实源码并**真调** `onPointerDown/onPointerMove/onPointerUp/onClickCapture/onKeyDown/onDoubleClick/onClick` handler（不是源码正则）；量测 `useLayoutEffect` + `useState` 驱动 `canPan=true`。仅样式规则与静态渲染（无布局 → `canPan=false`）用源码/静态断言。

| 用例 | 判定点 |
|---|---|
| QA-R82-01 | 截图场景 r1/m1/a1 同为 DevOps：同一列、x 全等、y 严格递增；`data-flow-row/col/stage-index`；列头 aria、旧「链路」文案清零；空态；宽屏 320/560/1000/1600 同列 |
| QA-R82-02 | 依赖形状（无/链式/分叉/diamond/环/缺字段/非数组）不改变角色列归属与几何，边只影响 `stageLinks` |
| QA-R82-03 | 并列 A/B → 同角色 C：C1/C2 同列纵向（r81「同角色跨链路分列」已撤销），三列 |
| QA-R82-04 | 列序 = 角色在时间序中的首次出现；列内按 startAt→endAt→计划序；全无时间回退 planIndex |
| QA-R82-05 | 每列恒定单列：`y=56+84i`、`H=16+84n`、整图高 `40+84·maxN`、`cols=1/rows=n/cardW=laneW`；n=1/2/3/4/6/10 × 多宽度；空计划 |
| QA-R82-06 | 多角色并排：放得下均分；放不下整图撑宽（layout.width=532/1068 等横向平移承接，不竖排不缩列） |
| QA-R82-07 | 同列上下直连/反向直连；自环/悬空/重复边过滤保留首条；`upstreamDone` 取边字段；cancelled/skipped 保留；allDone |
| QA-R82-08 | 跨列连线：列间隙中线 14px，起止于源/目标卡侧缘中点；反向与跨多列同样走源列旁走廊 |
| QA-R82-09 | 角色键 roleId 优先（trim）、空白回退 roleName、都空回退「角色未记录」；不丢卡；不改入参；确定性 |
| QA-R82-10 | 阈值 4px 累计位移（3/2,2/0,4/3,3 等）；夹紧 `[-max,0]` 与非有限归零；键盘 24px、Home/r/R 复位、其余键 null |
| QA-R82-11 | 静态渲染：无布局 `canPan=false/tabIndex=-1`、无工具栏、aria 无平移后缀；有数据时基础结构/视口尺寸/卡片相对坐标/列头 aria/图例 |
| QA-R82-12 | 真调 handler：<4px 不写 transform/不捕获/不置 dragging/不吞 click；卡点击正常；≥4px 才进入拖动并 1:1 跟随（含阈值内位移）；1:1 后夹紧；反向越界夹回 0；click 只抑制一次、0ms 兜底 |
| QA-R82-13 | 复位按钮 + 键盘平移/夹紧/Home 复位 + 双击画布空白复位（双击卡片不复位）+ 复位后焦点回画布 + `data-resetting` 180ms 回落 + 非画布目标不抢键 |
| QA-R82-14 | 样式守卫：cursor grab/grabbing、视口 overflow hidden/max-height 480、touch-action/user-select、复位控件、transition 180ms、reduced-motion、仅宿主 token、`font:` 简写、无 `font-size` |
| QA-R82-15 | 运行时：`canPan` 时 aria 带平移后缀、`data-can-pan`、视口只内联 width/height、transform 由命令式写入、非主键不拖、pointercancel 结束拖动 |

## 2. 门禁结论（实际执行，退出码）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | 0 | tsc --noEmit 通过 |
| `node --test test/r82-flow-vertical-pan-qa.test.ts` | 0 | **15 tests / 15 pass / 0 fail**（日志 `/tmp/r82-q1-qa.log`） |
| `pnpm typecheck && pnpm test > /tmp/r82-q1-full.log 2>&1` | 0 | **2109 tests / 2107 pass / 0 fail / 2 skipped**（2 例为缺省 skip 的真机可选钩子；14.1s） |
| `pnpm build` | 0 | `lib/client.js` 693.46 kB（693457 B）、`lib/index.js` 823.53 kB（823530 B） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出 |
| `npm pack --dry-run` | 0 | 9 文件：LICENSE、README.en.md、README.md、`cordis.patch.yml`（646 B）、`lib/client.js`、`lib/index.js`、`locale/en.json`、`locale/zh.json`、`package.json`；tarball 464.7 kB / unpacked 1.6 MB / shasum 1e91249ec077e9ffe9bcbf3db6f67c0fb3332b0f |

环境：Node v26.11.1、pnpm 10.34.7（引擎警告 wanted node `^24.22.3 || >=26.13.1`，既有环境提示，不影响结果）。运行 cwd 均为仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

工作树核对：`git status --porcelain -- src/host` 空（f1 与我均未改 `src/host/**`）；f1 的 `test/r82-flow-vertical-pan.test.ts` 17 例在本次全量中全过。我本人只新增 `test/r82-flow-vertical-pan-qa.test.ts` 与本报告，并因 `pnpm build` 重新生成了 `lib/client.js`（`lib/index.js` 字节未变）；未改任何实现源码或实现方测试来迁就结果。

## 3. AC 映射（设计 §9.1 R82-01–17 → 独立判定）

| 设计条目 | 独立用例 | 结果 |
|---|---|---|
| R82-01 角色泳道基本规则 | QA-R82-01、02、03、04 | PASS |
| R82-02 截图场景（阻断级）r1/m1/a1 同列同 x、y 递增 | QA-R82-01 | PASS |
| R82-03 列序 = 角色首次出现（时间序） | QA-R82-04 | PASS |
| R82-04 单列几何/高度/空计划 | QA-R82-05、01 | PASS |
| R82-05 宽度并排/放不下（r81 规则，L=角色列数） | QA-R82-06 | PASS |
| R82-06 同角色列连线向下/向上 | QA-R82-07 | PASS |
| R82-07 跨角色列连线右/左/跨多列 | QA-R82-08、01 | PASS |
| R82-08 退化与角色键（缺 edges/无时间/缺 role/trim/回退/不丢卡） | QA-R82-02、04、09、05(空计划) | PASS |
| R82-09 状态/边语义（cancelled/skipped、allDone、过滤、upstreamDone） | QA-R82-07、09 | PASS |
| R82-10 纯函数：阈值 | QA-R82-10、12 | PASS |
| R82-11 纯函数：夹紧 | QA-R82-10、12 | PASS |
| R82-12 纯函数：按键与复位 | QA-R82-10、13 | PASS |
| R82-13 渲染：画布/视口/空态/文案 | QA-R82-11 | PASS |
| R82-14 源码结构：工具栏/aria/光标/事件/纯函数调用 | QA-R82-14、15 | PASS |
| R82-15 卡片点击不误触（suppress 仅在 moved 后、0ms 兜底、不抢键） | QA-R82-12、13 | PASS |
| R82-16 样式守卫（视口/光标/工具栏/复位/过渡/reduced-motion/无 font-size） | QA-R82-14 | PASS |
| R82-17 纯函数确定性/不改入参/非法宽度无 NaN/Infinity | QA-R82-09、05 | PASS |

任务卡独立验收要求逐项：截图场景同列同 x、y 递增一列（QA-01）；并列 A/B→同角色 C 的 C1/C2 同列纵向（QA-03）；角色列序首现（QA-04）；跨列连线起止（QA-08）；无 edges/无时间退化（QA-02/04/09）；拖拽阈值前后 click 语义、pan 夹紧边界、复位（QA-12/13）；键盘/aria/光标（QA-13/14/15）；超宽横向平移几何（QA-06）——全部 PASS。

## 4. 变异自检（5 个，均判红后恢复，sha256 前后一致）

方式：备份 `src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx` 到 `/tmp/r82-mut-backup/`，逐个替换 1 处后运行 `node --test test/r82-flow-vertical-pan-qa.test.ts`，记录退出码与失败用例，再用备份恢复并重算 sha256。

| 变异 | 改动 | 退出码 | 结果 | 被判红的用例（节选） |
|---|---|---|---|---|
| M1 恢复按链路拆列 | `flowLayoutOf` 中 `const existing = laneOfRole.get(roleKey)` → `undefined`（每个任务自开一列） | 1 | 2 pass / **13 fail** | QA-01、02、03、04、05、06、07、08、09、11、12、13、15 |
| M2 列内横排 | `renderRow=0, renderCol=i, cardX=x+col*(cardW+gap)` | 1 | 8 pass / **7 fail** | QA-01、03、04、05、07、08、11 |
| M3 去掉平移 | `FlowCanvas.tsx` `const canPan = …` → `false` | 1 | 12 pass / **3 fail** | QA-12、13、15 |
| M4 去掉夹紧 | `clampFlowPan` 中 `cx = x; cy = y`（不夹到 `[-max,0]`） | 1 | 12 pass / **3 fail** | QA-10、12、13 |
| M5 阈值失效 | `FLOW_DRAG_THRESHOLD = 4` → `0` | 1 | 13 pass / **2 fail** | QA-10、12 |

恢复校验 sha256（前后完全相同）：
- `src/client/viewmodel.ts` `50e336e03a810442e1e9809132800faecff5a4e03a293b5726d8dfb830bc3f01`
- `src/client/views/FlowCanvas.tsx` `7cb25441461b91dbf1db56bf052e8173c1c9f79488bc1746763a4ac7dee02dc5`
- 另：`src/client/styles.ts` `e58d2ac1104f1f53c2542abcb8557d8dce39766e03f36c2277d402ec2aca5e0d`（未参与变异）

恢复后重跑 `pnpm typecheck` + `pnpm test` 全量（见 §2）为绿，证明变异未残留。

## 5. 缺陷

无阻断性缺陷（无 PASS → FAIL 项）。未发现实现方源码/测试被 QA 改动；无缺陷单。

## 6. 未验证项 / 环境限制

1. **真实浏览器交互**（设计 §9.1 明确要求单列）：node 环境无布局与 `PointerEvent`/`ResizeObserver`/`requestAnimationFrame`，本报告的运行时用例是自带 hooks 调度器 + 假 DOM 真调 handler，并不等于真浏览器渲染。未验证：真实鼠标/触摸/笔拖拽的手感与 1:1 像素跟随、真实 `setPointerCapture` 在指针移出窗口后的行为、真实 `pointercancel/lostpointercapture` 时序、真实 `click` 合成事件在拖动后是否被 `onClickCapture` 拦截、浏览器原生滚轮/触摸滚动与 `touch-action: none` 的交互、`data-resetting` 过渡动画与 `prefers-reduced-motion` 的实际视觉效果。
2. `requestAnimationFrame` 合并分支未被运行时用例走到（node 无 rAF，走同步 `paint` 分支）；rAF 路径仅由源码结构断言覆盖。
3. `ResizeObserver` 回调驱动的尺寸变化未在运行时用例中触发；尺寸变化后 `boundsRef` 夹紧重算仅由纯函数 + 静态阅读核对。
4. 未在第二宿主 / 真机 dsh 中启动 UI 截图或人工走查；无视觉回归截图。
5. 全量 `pnpm test` 中 2 例为缺省 skip 的真机可选钩子（与本需求无关，属既有基线）；未强跑真机钩子。

## 7. 可接受偏差（非阻断，记录备查）

- **`flowPanByKey` 对非有限 `pan` 分量的处理顺序**：设计 R82-12 写「入参非有限分量按 0 处理」，实现是「先按分量做 `±24` 再经 `clampFlowPan` 归一」（`flowPanByKey({x:NaN,y:-10},'ArrowRight',212,200)` 实际返回 `{x:0,y:-10}`；若先把 `pan.x` 归为 0 再步进则字面为 `{x:-24,y:-10}`）。两者对非法输入的 `x` 结果都落在 `[-max,0]` 且有限；生产中 `panRef` 始终来自 `clampFlowPan` 的有限输出，`ArrowLeft/Down` 等其余入参组合与设计示例一致。判定为**可接受偏差**，不阻断交付；QA 用例只断言「结果有限且在界内」，并把该歧义留在本报告，由实现方/架构方后续决定是否在注释/测试中明确语义。未改源码。

## 8. 自检

- 每条 AC 至少一条可执行断言；数值/坐标用 `assert.deepEqual`/`strictEqual`，不用子串匹配代替计数。
- 测试不依赖当前目录、网络、随机、时钟（除 `delay()` 等待 180ms 复位定时器外无时间依赖；夹具全内联）。
- 变异均先红后恢复并 sha256 校验；测试自起的进程/定时器在 `rt.unmount()` 清理（无端口占用）。
- 回执命令与退出码见 §2。
