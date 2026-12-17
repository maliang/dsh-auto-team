# r80 QA 独立验收报告：同一波次内并行角色块并排布局

- 结论：**PASS**
- 验收对象：w2 实现（`src/client/viewmodel.ts` 的 `flowLayoutOf`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`），设计依据 `docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md`
- QA 独立测试：`test/r80-flow-wave-parallel-qa.test.ts`（20 个用例 QA01–QA20，独立夹具角色 `arch/ops/sec`，硬编码期望几何与文案，不复刻 `test/r80-flow-wave-parallel.test.ts` 的断言）
- QA 只新增/修正了本测试文件，**未修改任何 w2 源码或 w2 测试**；`src/client/viewmodel.ts` 变异自检前后 sha256 一致（`3f3abe3967e9aed0c0e26ad83b29a32cb87b677b283785b230264aee686ce61e`）
- 缺陷数：0（过程中 3 条失败均为 QA 自身算错的期望值，见文末「过程记录」，非产品缺陷）

## 1. AC ↔ 可执行判定映射

设计稿 §8.1 的 P01–P19 验收点与 QA 用例对应如下（每条用例均 `node:test` 断言，失败信息直接带期望/实际值）：

| 设计验收点 / 任务卡要求 | QA 用例 | 断言要点（可被打红的值） |
|---|---|---|
| P01 同波两角色并排（x 不同、y 同、块宽均分） | QA01 | W=760 m=2：`x=12/383`，均 `y=12`，`blockW=365`，`waveLayout='parallel'`，`waveBlocks=2` |
| P02 块宽均分公式 | QA02 | m=2@510/1006、m=3@760/1000、m=4@1248 的 x/宽/gap 逐值；块与卡片两两不重叠 |
| P12 宽度阈值表（退化阈值写错必红） | QA03 | m=2：509 stacked / 510 parallel；m=3：755/756；m=4：1000/1002（并证 1001 stacked）；m=5：1247/1248；临界块宽=240 |
| P09/P15 宽度不足退化竖排 + 同时语义字段 | QA04 | W=296 m=2：块全宽 `x=12,width=272`，`y=12/326`，块高 162/100，总高 562；`waveLayout='stacked'` 仍带 `waveBlocks=2` |
| P09 退化后块内列数按 C 而非锁 1 | QA05 | W=510 m=3 退化：块全宽 C，块内仍 `cols=2/cardW=240`，区块 y 按 H+28 累加 |
| P10 逐波退化/同图混合 | QA06 | W=510 同图波0(2 角色) parallel → 波1(3 角色) stacked → 波2 single，y/总高逐波衔接 |
| P06/P08 跨波连线分叉 | QA07 | 波0 单块 → 波1 并排两块：两条线共享源锚点、各自终点；`fromWave/toWave/fromIndex/toIndex` 逐值；`d` 逐字 |
| P06 upstreamDone=源波整波 done | QA08 | 源块 done 但同波另一块 running → 两条分流线均 `upstreamDone=false`（虚线） |
| P07/P19 退化目标只连首块、线只在 20px 空带 | QA09 | 目标 stacked 时 `stageLinks.length=1` 且 `toIndex=首块`；后续块无入线；线的 y 范围严格在空带内 |
| P19 连线不穿卡片、同波零连线 | QA10 | 并排波逐条 link 线段 bbox 与所有卡片矩形不相交；同波块间无 link |
| P14 同波同角色多任务仍一块多卡；同角色跨波分块 | QA11 | 同波同角色 3 个重叠任务合并为一块 3 卡；跨波同角色各自成块、key 含波次前缀 |
| P11 全单块波与 r78 不回归（几何/连线/序号） | QA12 | W=296 单块波：`x/width/cols/cardW/y/height/总高/d/fromIndex/toIndex/key/upstreamDone` 与 r78 逐值一致；另锁宽屏单块 cols=3、cardW=241.33 |
| P13/P17 无时间任务、多角色单波、单任务 | QA13 | 3 角色无时间单波：296 stacked、760 parallel；单任务仍 `single`，无同时标注 |
| P14 displayIndex/key/count/allDone/icon | QA14 | 全局顺延的 `displayIndex`、key 唯一、`count` 只算本块、`allDone` 只算本块、icon/name/roleId 按块首卡 |
| P14 序号到三位数 | QA15 | 100 个单块波：末块 `displayIndex='100'`，y/总高按 H+28 顺延（总高 12796） |
| P16/P17 纯函数、不可变、空计划、宽度归一化 | QA16 | 冻结入参调用前后 deepEqual；两次调用相等；`stages.flatMap(nodes)` 等于 `layout.nodes`；空计划精确 `{width,height:0,nodes:[],stages:[],stageLinks:[]}`；W<240 归一到 240、NaN/Infinity 不崩 |
| P18 渲染并排：无同时徽标、head/canvas/legend 文案、连线条数 | QA17 | W=760：无 `data-flow-stage-concurrent`；阶段头 aria 带「与同波次其他 1 块同时进行」；图例 title/文段/画布 aria 逐字；2 条 `<path>`，`d` 逐字 |
| P18 渲染退化：可见「同时」徽标、图例仅同时文段、aria 无箭头后缀 | QA18 | W=296：2 个 `data-flow-stage-concurrent`（`aria-hidden="true"`、文本「同时」），位置在名字后数量前；画布 aria 无「实线箭头」后缀 |
| P18 单块波渲染回归 | QA19 | 单块/仅连线场景：无同时徽标/后缀/文段；仅连线时图例逐字与 r78 一致；单波无连线无图例 |
| 样式 token、旧文案清理 | QA20 | `[data-flow-stage-concurrent]` 规则使用 `font: var(--dsw-font-xxxs-11, …)` 简写、位于 flow 段；FlowCanvas 无「上一阶段」残留 |
| 波高=最高块（额外反例：首块矮、次块高） | QA01 追加 | 波0 arch 1 卡(H=100)+ops 3 卡(H=224) → 下一波 `y=264`、总高 376，不能按首块 100 摆放 |

说明：设计稿 §8.2 的既有测试迁移清单由 w2 完成，本 QA 通过全量 `pnpm test` 确认迁移与未删覆盖（r80 既有 21 例与 QA 20 例均在 2047 通过之内）。

## 2. 门禁命令与退出码

| # | 命令 | 退出码 | 关键输出 |
|---|---|---|---|
| 1 | `pnpm typecheck`（日志 `/tmp/r80-w3-typecheck.log`） | 0 | `tsc --noEmit` 无错误 |
| 2 | `node --test test/r80-flow-wave-parallel-qa.test.ts` | 0 | tests 20 / pass 20 / fail 0 / skipped 0 |
| 3 | `pnpm test > /tmp/r80-w3-full.log 2>&1` | 0 | tests 2049 / pass 2047 / fail 0 / skipped 2（既有真机可选钩子缺省 skip） / 收尾全量 duration 16446.3ms（前一轮 2049/2047/0/2 一致） |
| 4 | `pnpm build`（日志 `/tmp/r80-w3-build.log`） | 0 | `lib/index.js` 823.53 kB、`lib/client.js` 683.91 kB |
| 5 | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出、无异常 |
| 6 | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出、无异常（`window.__ModuleLoader__` 守卫成立） |
| 7 | `npm pack --dry-run` | 0 | 9 个文件，含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` |
| 8 | 任务卡验收组合命令（typecheck → full test → build → 两产物 import → 本报告存在且含 `PASS`） | 0 | 收尾实际执行，`GATE_EXIT=0`；全量 2049 例/2047 通过/2 skip |

## 3. 变异自检（源码只改 `src/client/viewmodel.ts`，逐条判红后恢复）

工具：备份 `/tmp/r80-w3-viewmodel.orig.ts`，脚本 `/tmp/r80-w3-mutate.mjs`，结果 `/tmp/r80-w3-mutations.json`；每条变异后跑 `node --test test/r80-flow-wave-parallel-qa.test.ts`，红后立即用备份恢复并核对 sha256，全部完成后 QA 测试 20/20 回绿。

| ID | 变异 | 退出码 | 失败数 | 判红用例 |
|---|---|---|---|---|
| M1 | 并排改回竖排（parallel 永不启用，layout 恒 stacked/single） | 1 | 10 | QA01、QA02、QA03、QA06、QA07、QA08、QA10、QA11 等 |
| M2 | 块宽固定/忘减块间距（`blockW = C/m`） | 1 | 8 | QA01、QA02、QA03、QA06、QA07、QA11、QA13、QA17 |
| M3 | 跨波连线只连目标首块（不做并行分叉） | 1 | 3 | QA07、QA10、QA17 |
| M4 | 退化阈值写错（最小块宽 240→230） | 1 | 2 | QA03、QA09 |
| M5 | `upstreamDone` 取源块 `allDone` 而非整波 done | 1 | 1 | QA08 |
| M6 | 波高取首块高度 `heights[0]` 而非 `max` | 1 | 1 | QA01 |
| M7 | 退化波块内列数误锁 1（stacked 压成单列） | 1 | 1 | QA05 |

恢复核验：`origSha == restoredSha == 3f3abe3967e9aed0c0e26ad83b29a32cb87b677b283785b230264aee686ce61e`；恢复后 `node --test test/r80-flow-wave-parallel-qa.test.ts` 20 pass / 0 fail。

## 4. 缺陷

无。未发现实现偏离设计：常量、阈值（临界值均并排且 blockW=240）、`blockW/x/cols/cardW/rows/height` 公式、逐波退化、波高取 max、连线分叉/退化只连首块、`upstreamDone` 整波判定、`displayIndex` 顺延、渲染文案/徽标/图例/aria、CSS token 写法均与设计一致。

## 5. 未验证项 / 环境限制

- 无真机/无头浏览器截图与像素级视觉验收；渲染相关用例用 `react-dom/server` 求值 JSX 后断言 DOM 属性/文本/路径数，不是浏览器实渲染。
- 未在真实宿主（DeepSeek Harness profile）挂载面板观察并排/退化实际外观、`ResizeObserver` 量宽与横向滚动行为。
- 未做 `getComputedStyle` 对比度/字号实测（沿用 r75/r78 既有局限）；「同时」徽标对比度按设计复用 `label-secondary` on `bg-layer-1`，未实测 WCAG AA。
- 全量测试有 2 例真机可选钩子缺省 skip，未在真机环境启用验证。
- 未做性能/大任务量基准，仅做 100 波 100 块的确定性用例（QA15）。
- 未做键盘焦点/Tab 顺序在并排块上的真机验证（沿用 r75 原生 button 契约，本 QA 未新增该断言）。

## 6. 过程记录

- QA 首轮 17/20：3 条失败均为 QA 自己算错的期望值，非产品缺陷：① QA03 误把 m=4 临界宽度写成 1000→1002（应为 1002）；② QA12 误以为 W=760 单块波是 H=162，实际单块宽屏按 r75 三列、H=100；③ QA17 误把「源波并排」当成分叉条件，分叉条件在目标波。修正后 20/20。
- 后续为防「波高取首块」变异漏网，在 QA01 追加「首块矮、次块高」反例，并新增 M6 变异确认判红。
