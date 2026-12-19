# r84 依赖层级流程图（角色容器 + 容器级箭头）— QA 独立验收报告（q1）

- 日期：2026-12-18（验证窗口 18:15–18:21 +08:00）
- 角色：QA 测试工程师（独立验收，非实现方；不改实现源码，仅新增 QA 测试与报告）
- 被测对象：r84 实现改动（`src/client/viewmodel.ts` 的 `flowLayoutOf` 及平移/显隐纯函数、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts` task-flow 段）与 f3 既有流程测试迁移
- 依据：`docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md`（§0 截图语义、§4.5 黄金夹具 F、§5 容器级箭头、§7–§9 文案/DOM/退化、§11 测试矩阵与 §11 D QA 独立验收 1–10）
- 结论：**PASS**（定向 23 例全绿；全量门禁退出码 0；4 个变异均判红后按 sha256 还原；未验证项与覆盖缺口见 §5）
- 需求修订说明（18:17 并入）：r85 发布已占用 0.3.11，版本/README/AGENTS/03-release-notes 由 r84 w1 按修订协调。本次 QA 只写 `test/r84-flow-dag-qa.test.ts` 与本报告；验证期间观测到 `package.json` 版本为 `0.3.11`（w1 仍在协同），本报告不声称任何发布版本号。

## 1. 独立验收测试

新增 `test/r84-flow-dag-qa.test.ts`（2498 行，**23 例**：`QA-R84-01`–`13`、`15`–`24`；编号 `14` 未使用，非漏跑）：

- 独立夹具前缀 `r84q-*`（`nodeOf`/`edgeOf`/`flowOf`/`fixtureF`/`rootsFlow` 等自建，不 import 实现方 `test/r84-flow-dag-*.test.ts` / `test/flow-r84-kit.ts`）。夹具 F 按设计 §0 截图三行语义手工构造，期望值按设计 §4.5 独立重算。
- 运行时：测试内自带最小 React hooks 调度器（`useMemo/useCallback/useRef/useState/useEffect/useLayoutEffect`）与假 DOM（`clientWidth/clientHeight`、`style`、`focus`、`setPointerCapture` 记录、`closest`），用 `typescript.transpileModule` 加载 `src/client/views/FlowCanvas.tsx` 真实源码并**真调** `onPointerDown/onPointerMove/onPointerUp/onPointerCancel/onClickCapture/onClick/onKeyDown/onFocus/onDoubleClick/onClick(reset)` 事件处理器，不是源码正则或 mock 组件。
- 测试实测中发现并修正的**期望写法**（均属 QA 测试自身假设有误，非实现缺陷，已在断言中按设计/真实 DOM 对齐）：
  1. 容器/卡片/层行节点样式在 `el.style` 而非节点对象；`data-flow-status` 的 textContent = 图标 + 状态文案。
  2. 卡片按钮 `title` 的上游摘要是 `上游 T1（…）`（空格），`上游：T1（…）` 是容器内 `data-flow-dep` 徽标的 title（设计 §8.1 既有结构）。
  3. 仅 `skipped` 的容器 `allDone=false`（设计 §5.2/§9：仅全部 `done` 才算全部完成），初写期望为 true 已改。

| 用例 | 判定点 |
|---|---|
| QA-R84-01 | 黄金夹具 F @1600 全几何与设计 §4.5 逐值一致（层行 y/height、7 容器、列宽/容器 x/高、14 张卡 x/y/宽、5 条容器级链接 key/kind/edges/d、upstreamDone） |
| QA-R84-02 | F @320：`layout.width=854`、三列 `colX=[12,298,584]`、`colW=258` 全单列 `cardW=240`、层行 (12/268, 308/200, 536/200)、总高 748、路径字面值 |
| QA-R84-03 | 宽度分档/溢出：K=1..4 阈值、W=281/282/567/568/853/854 等边界、NaN/过小回退 240、`cardW≤240` 所需宽度、容器右缘 ≤ width−12+0.01 |
| QA-R84-04 | 最长路（shortcut 抬层，非 BFS 最短距）；菱形/多父 `main` 按 `(col, orderKey, key)` 取最小 |
| QA-R84-05 | 有效边过滤：自环/悬空/重复 pair 剔除；`edges` 缺省/null/非数组与 `[]` 深等价；`upstream` 按 raw 口径保留重复、不合并 |
| QA-R84-06 | 主父只取紧邻上一层（level−1）有效边父容器：夹具 G（越层父边不抬 `main`）与 H（只有更早层父边 → `mainKey=null`，按行序取列）；越层父边仍进 span 链接与 `upstreamDone` |
| QA-R84-07 | 两列阈值 `colW=504` 边界（504 → 2 列、503.99 → 1 列）、n=1 单列、n=3/5 row-major 网格、容器高公式 |
| QA-R84-08 | 环兜底：Kahn 剩余全入尾行、纯环全第 0 层、同层 same 路由 `yA`（首层 6 / 非首层 `tier.y−14`）、确定性、不抛错 |
| QA-R84-09 | 容器级归并：同容器对多边合一条、`fromTask/toTask` 取首条、`upstreamDone` 为 every（缺省 true、任一 false 即 false）、同容器内边不画链接 |
| QA-R84-10 | 路由四档（straight/down/span/same）与走廊中线（`toCol>0`、`toCol=0,K>1`、`K=1`），抽样断言路径不穿容器/卡片 |
| QA-R84-11 | 退化：单角色链、无时间/`startAt=0`、全取消/跳过保留与 `allDone` 仅全 done、缺失角色字段回退、空 plan `{width:W,height:0,…}` |
| QA-R84-12 | 时间只影响同容器内排序，不改层/列/容器；`endAt<startAt` 按 `start+ms`；坐标随序交换 |
| QA-R84-13 | 顺序与索引不变量（F @1600）：`stages` 层升序→列升序、`index` 连续、`nodes`=层→容器→row-major 展平、`levels` 计数与 `count/containerCount` |
| QA-R84-15 | 200 任务链 @296/320/1600：坐标有限、卡片在容器内、容器右缘/层高公式、两次调用深相等 |
| QA-R84-16 | `flowRevealPan` 纯函数：右/下边界 reveal、已在视口内不变、越界先夹紧、目标大于视口对齐左上、非法输入 |
| QA-R84-17 | 渲染（真调 FlowCanvas）：层/容器/卡片/容器级箭头/图例与 layout 逐项一致；层头 `aria-level=3`、容器头 `aria-level=4` 与计数/「全部完成」分支；画布 aria 与 `tabIndex/role/data-can-pan/data-dragging/data-resetting`；图例 4 段及文本；工具栏/复位按钮 title 与 disabled |
| QA-R84-18 | 退化渲染：空计划新文案（无层/容器/箭头/图例/工具栏/视口，`tabIndex=-1`，aria「依赖流程图，暂无任务」）；空→有→空刷新无残留；单层单容器无边不渲染图例；单层多容器无边只渲染容器段 |
| QA-R84-19 | 取消/跳过/未完成：卡片与容器保留、`allDone` 仅全 done（含仅 skipped 不算）、容器头 aria 按容器态追加/省略「全部完成」、实/虚箭头按贡献边 `upstreamDone`（缺省实线、false 虚线）、卡片依赖徽标与 title |
| QA-R84-20 | 点击/跳转：可跳 → `onJump(memberId)` 且不触发 `onSelectTask`；不可跳 → `onJump({available:false, reason})` + `onSelectTask` 兜底；无 members / 无 onJump / closedRun 各分支；title/aria 跳转提示文案 |
| QA-R84-21 | 真实拖拽：<4px 不起手/不写 transform/不捕获/不吞 click；≥4px 起手捕获、1:1 跟随、越界夹紧到 `[-534,0]×[-268,0]`、错 pointerId 不参与、松手不跳并释放捕获、拖动后 click 只吞一次、非主键/非 primary/冗余 down 忽略、pointercancel 收尾 |
| QA-R84-22 | 键盘/复位：方向键 24px 逐步夹紧、Home/r/R 复位、复位 180ms `data-resetting` 回落、Tab 不吞、卡片上 keydown 不移动画布、双击卡片不复位/空白复位、复位按钮 disabled 翻转与点击后焦点回画布 |
| QA-R84-23 | 焦点 reveal 与刷新：Tab 到视口外 T14 → 自动平移到 `(-517,-251)` 且不抢焦点、同容器已可见 T13 不动、T1 反向拉回 `(-17,-75)`；数据刷新（加第 4 层）保持 pan 只夹紧；换更窄布局夹到 `(-248,0)`；换放得下的布局回 0、canPan/toolbar/tabIndex/aria 收敛；回到 F 后能力位恢复 |
| QA-R84-24 | 样式与旧契约清零：`styles.ts` task-flow 段 28 个 r84 选择器 + 20 条关键声明（隐藏溢出、grab/grabbing 光标、180ms 过渡、层/容器/箭头/图例/空态）；禁 `font-size:`、`font:` 必须走 `var(--dsw-font-*)`、禁 `overflow-x:auto`；`styles.ts`/`FlowCanvas.tsx`/`flowLayoutOf` 切片旧词（泳道/角色列/链路/上一阶段/上一波次/`data-flow-lane`/`waveLayout` 等）清零 |

## 2. AC 映射（设计 §11 D 1–10 + 任务卡主题 → 独立用例）

| 验收主题（设计 §11 D 条目） | 对应用例 | 结果 |
|---|---|---|
| 依赖层级：最长路 vs 最短路、越层 shortcut、主父只取紧邻上一层、菱形与环兜底 | QA-R84-04、06、08、11 | PASS |
| 角色容器：同层同角色同主父归并、不同主父不合并（角色3×2）、角色键/显示名优先级与缺失回退、列从父容器 col 向右找空位 | QA-R84-01、06、11、13 | PASS |
| 父链列序：列分配不左回填、不右溢；根/子列对齐；截图语义；列序与 `index` 全局顺延 | QA-R84-01、02、04、06、13、17 | PASS |
| 容器内网格：两列阈值 504 边界、n=1 单列、row-major（任务5 落下一行第 1 列）、容器高公式、时间只排序 | QA-R84-01、02、07、12、13 | PASS |
| 容器级箭头：同容器对多边归并、`fromTask/toTask` 首条、`upstreamDone` every、同容器内边不画、四档路由与走廊中线不穿容器 | QA-R84-01、02、09、10、19、24 | PASS |
| 退化：空 plan、`edges` 缺省/非数组、无时间/`startAt=0`、缺失角色、全取消/跳过、单角色链、空态与图例条件渲染 | QA-R84-11、12、18、19、24 | PASS |
| 平移/交互：阈值 4px、capture、1:1 跟随夹紧、click 只吞一次、键盘 24px、Home/r/R、180ms 复位与焦点回落、reveal、刷新只夹紧不重置、可平移位/工具栏/aria 联动 | QA-R84-08、16、17、20、21、22、23 | PASS |
| a11y：画布 role/aria/tabIndex、层头与容器头 `aria-level` 与「全部完成」态、卡片 role/aria/title/状态与时长 aria-hidden 装饰、图例文本、空态 aria、键盘可达与焦点管理 | QA-R84-17、18、19、20、22、23 | PASS |
| 黄金夹具 F（W=1600 与 W=320）全部几何与设计 §4.5 逐值、宽度分档与溢出阈值 | QA-R84-01、02、03、05、13、15 | PASS |
| 样式卫生：仅宿主 token、`font:` 简写、无 `font-size`、无旧泳道/链路/波次文案钩子、task-flow 段无孤立规则（选择器清单断言） | QA-R84-24 | PASS |
| DOM 结构/事件保真：层/容器/卡片/箭头/图例/工具栏与 layout 一一对应，事件真调验证 | QA-R84-17、18、19、20、21、22、23 | PASS |

反向覆盖（正常/非法/边界/重放）：正常路径 = 01/02/09/17；非法输入 = 03（NaN/过小）、05（null/非数组）、11（缺失字段/空 plan）、16（非法 reveal 参数）、21（非主键/错 pointerId/冗余 down）；边界 = 02/03/07/12（阈值 504/281/853、startAt=0、endAt<startAt）、15（200 任务链）、21（<4px vs =4px、夹紧极限）、22（180ms、双击已复位不动作）；并发/重放 = 13/15（两次调用深相等、确定性）、23（刷新/切布局后夹紧与能力位收敛）、21（拖动后仅吞一次 click，定时兜底后恢复）。

## 3. 变异自检（≥3；均判红后按 sha256 还原）

原文件 sha256（变异前 = 还原后一致）：
- `src/client/viewmodel.ts` `af0919763a56d0e1566fec385e3cbd47ef557aa64404a503bfe53649b0811810`
- `src/client/views/FlowCanvas.tsx` `8ec221333350729e9f8d007d428abf6fcdeefd2adc023b1df320502af7608427`
- `test/r84-flow-dag-qa.test.ts` `33b0841941eb1aac3686f2ca0d9e8a88386ae115d5d262aadf2874d69ef73078`（未参与变异）

| 变异 | 注入点 | 定向 `node --test test/r84-flow-dag-qa.test.ts` 结果 | 判红用例（示例） |
|---|---|---|---|
| M-层级：最长路退化 | `viewmodel.ts` `const candidate = uLevel + 1` → `uLevel` | **16 fail / 7 pass** | QA-01、02、04、05、06、09 等 |
| M-键盘步长 24→16 | `viewmodel.ts` `FLOW_KEY_STEP = 24` → `16` | **4 fail / 19 pass** | QA-16、21、22、23 |
| M-箭头恒实线（upstreamDone 失效） | `FlowCanvas.tsx` `link.upstreamDone ? 'done' : 'undone'` → `'done'` | **1 fail / 22 pass** | QA-19 |
| M-平移边界归零 | `viewmodel.ts` `return { maxX: Math.max(0, cw - vw), maxY: Math.max(0, ch - vh) }` → `{ maxX: 0, maxY: 0 }` | **6 fail / 17 pass** | QA-16、17、18、21、22、23 |

还原后 `sha256sum` 与变异前逐字一致，`diff -q` 备份与实际文件通过（`RESTORED_OK`）。

## 4. 门禁结论（实际执行，退出码）

| 命令（cwd = 仓库根） | 退出码 | 结果 / 证据 |
|---|---|---|
| `node --test test/r84-flow-dag-qa.test.ts` | 0 | **23 tests / 23 pass / 0 fail**（过程红项为测试夹具自身 3 处期望写法修正，见 §1，非实现缺陷） |
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（含新增 QA 测试） |
| `pnpm typecheck && pnpm test > /tmp/r84-q1-full.log 2>&1` | 0 | **tests 2203 / pass 2201 / fail 0 / cancelled 0 / skipped 2 / todo 0**，duration 80657.46 ms（日志 `/tmp/r84-q1-full.log`） |
| 验收原文命令（写入本报告后复跑：typecheck + 全量 test + 报告存在且含 `PASS`） | 0 | typecheck 通过（v0.3.11）；**tests 2203 / pass 2201 / fail 0 / skipped 2**，duration 79880.14 ms；`ACCEPT_RC=0 (test_rc=0)` |
| `pnpm build` | 0 | `lib/client.js` 702.69 kB（gzip 179.89 kB）、`lib/index.js` 831.20 kB（gzip 272.58 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出；`lib/index.js` sha256 `0f323a55b710277540ac50595401dda461c7981d6af4a187c4f319d6bda60474` |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出；`lib/client.js` sha256 `0af94f37a41d0ea5f4a81dbd4649b3b974db17a601b7a156e1b9685854503d53` |
| `npm pack --dry-run` | 0 | 9 文件：LICENSE、README.en.md、README.md、`cordis.patch.yml`（646 B）、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`、`package.json`；tarball 470.3 kB / unpacked 1.6 MB / shasum `7eebc842a1ae9bdce02b66dfa3a2f28e71382707`；观测版本 `0.3.11`（此时 w1 已更新 package.json，版本协调以 w1 交付为准） |

环境事实：Node `v26.11.1`、pnpm `10.34.7`；`pnpm` 打印 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"}`（既有环境提示，两次门禁均未因此失败）。2 个 skipped 为缺省跳过的真机可选钩子（`R24_REAL_RUN`、`R65_REAL_RUN`）。全量 `2203` 例是在含其他人并行改动的当前工作树（含 r85 相关新增测试与源码）上测得的，非纯 r84 隔离树。

工作树与变更边界：QA 只新增 `test/r84-flow-dag-qa.test.ts` 与本报告；因执行 `pnpm build` 重新生成了 `lib/index.js`、`lib/client.js`（已记录 sha256）；未改任何实现源码、实现方测试、版本/README/AGENTS。变异期间的源码改动已完全还原。

## 5. 未验证项 / 环境限制 / 覆盖缺口

1. **未做真机/真浏览器渲染**：没有启动真实 DSH 宿主或浏览器加载面板流程图；渲染与交互全部在本仓库的假 DOM + 最小 hooks 运行时中真调源码验证。因此未验证真实 CSS 布局（flex/overflow/视觉层叠）、字体/图标实际显示、真实 Pointer Events 与触屏/鼠标手感、ResizeObserver 时序、真实 DOM 焦点/滚动行为。
2. **对比度未测**：设计 §11 C 的颜色对比度（正文 ≥4.5:1、图形/焦点 ≥3:1）需要真实宿主主题的 `getComputedStyle`，本环境未执行；仅通过样式文本断言 token 名称，不声称对比度已达标。
3. **变异矩阵未全覆盖**：设计 §11 D 建议至少覆盖 M1–M9；本次按任务卡执行了 4 个（层级最长路、键盘步长、箭头 upstreamDone、平移边界）并全部判红。**未执行**的变异：容器按角色全局合并忽略主父、列分配改为左回填/不右溢、两列阈值 504→480、`upstreamDone` 取首条边而非 every、span 不走列间隙直穿容器、环兜底删除、最小容器宽 258→240、`mainCandidates` 改回所有更早层父容器（M9）。这些点的正向断言已在 QA-R84-04/06/07/09/10/08/03/13 中覆盖（不是无断言），但没有逐一做变异反证。
4. **真机可选钩子 skipped**：`R24_REAL_RUN`、`R65_REAL_RUN` 两条既有真机验证钩子在全量中按缺省 skip，不在本次结果内。
5. **并发工作树干扰**：验证期间 r85 相关源码/测试与 r84 w1 的版本/文档改动已进入工作树，`package.json` 版本在验证窗口内从 0.3.9 变为 0.3.11；本次全量 2203 例包含这些并行改动，未对 r84 单独做 clean-tree 隔离复测。r84 w1 若在之后继续改版本/README/AGENTS/发布说明或重建产物，本报告的门禁数字对应的是本报告所述验证时刻的树状态。
6. **未验证项不含**：设计 §11 A/B 实现方测试（`test/r84-flow-dag-layout.test.ts`、`test/r84-flow-dag-canvas.test.ts`）已随本次全量 `pnpm test` 一并通过（2203 例中计入），但本报告不对其内部断言逐条复述；f3 迁移的既有流程测试同理随全量通过。

## 6. 门禁原文对照

- 任务卡验收命令（写入报告后实际执行，证据见交付回执）：`pnpm typecheck && pnpm test > /tmp/r84-q1-full.log 2>&1; rc=$?; tail -8 /tmp/r84-q1-full.log; [ $rc -eq 0 ] && test -f docs/teamflow/2026-12-18-r84-flow-dag-roles/02-qa-report.md && grep -q 'PASS' docs/teamflow/2026-12-18-r84-flow-dag-roles/02-qa-report.md`
- 结论：**PASS**（定向 23/23；全量 2203 / 2201 pass / 0 fail / 2 skip；typecheck/build/双产物 import/pack 全部退出码 0；4 个变异判红且 sha256 还原一致）。未验证项与覆盖缺口见 §5，不构成阻断项。
