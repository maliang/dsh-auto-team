# r81 QA 独立验收报告（v3，并行流转链路分线 / 泳道）

## 0. 结论

**PASS** — r81 实现满足 `docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md` 的可执行验收口径；独立验收测试 15/15 通过，缺陷 0 条；6 个定向变异（M1–M6）全部被独立测试判红后原样恢复；全量门禁链退出码 0。

审查对象（v2 实现交付）：

- `src/client/viewmodel.ts:3157` `flowLayoutOf`（`FlowLayout` / `FlowView` 字段契约未变，值语义更新）
- `src/client/views/FlowCanvas.tsx`（链路头、连线、图例、aria/data 属性）
- `src/client/styles.ts`（仅宿主 token，`font:` 简写）
- `test/r81-flow-parallel-lanes.test.ts`（实现方新增，22 例）

QA 独立产物（只新增 QA 测试与本报告，未修改任何实现代码或实现方测试）：

- `test/r81-flow-parallel-lanes-qa.test.ts`（15 例：QA01–QA15，独立夹具 `r81q-*`，不复用实现方夹具）
- `docs/teamflow/2026-12-17-r81-flow-parallel-lanes/02-qa-report.md`（本文件）

## 1. 门禁证据（实测命令与退出码）

| 命令 | 退出码 | 关键输出 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit`，无错误 |
| `pnpm test`（全量） | 0 | tests **2077** / pass **2075** / fail **0** / cancelled 0 / skipped **2**（缺省 skip 的真机可选钩子）/ todo 0，duration ≈14.4s |
| `node --test test/r81-flow-parallel-lanes.test.ts` | 0 | tests 22 / pass 22 / fail 0 |
| `node --test test/r81-flow-parallel-lanes-qa.test.ts` | 0 | tests 15 / pass 15 / fail 0 |
| `pnpm build` | 0 | `lib/index.js` 823.53 kB；`lib/client.js` 重新生成（9 文件包内 684.1 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出（正常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出（正常） |
| `npm pack --dry-run` | 0 | total files **9**；含 `lib/index.js` 823.5kB、`lib/client.js` 684.1kB、`cordis.patch.yml` 646B；package 462.6 kB / unpacked 1.6 MB |

报告落盘后的整链验收命令（AC 原文）：

```bash
pnpm typecheck && pnpm test > /tmp/r81-v3-full.log 2>&1; rc=$?; tail -10 /tmp/r81-v3-full.log; [ $rc -eq 0 ] && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && test -f docs/teamflow/2026-12-17-r81-flow-parallel-lanes/02-qa-report.md && grep -q 'PASS' docs/teamflow/2026-12-17-r81-flow-parallel-lanes/02-qa-report.md
```

整链复跑退出码 **0**；上述各单项退出码与输出均来自该门禁实际执行（`/tmp/r81-v3-full.log`、`/tmp/r81qa-typecheck.log`、`/tmp/r81qa-build.log`、`/tmp/r81qa-pack.log`）。

## 2. 验收标准 → 可执行断言（独立 QA 测试）

| AC（任务卡） | 独立断言（QA 用例） | 反向验证（变异能否判红） |
|---|---|---|
| 并行链路各自成线：A→C1、B→C2（同角色 C）两张卡不合并 | QA01：夹具 A、B 均为根，各只有一个子卡 C1/C2 且**同角色** `r81q-accept`；断言 2 条链路 `[A,C1]`、`[B,C2]`，C1/C2 的 `stageIndex` 不同、x 分别 12/414、角色名「验收」两卡都可见、key 唯一；QA12 全矩阵归属不重叠 | M2 将所有链路叠到同一 x → 判红（11 fail，含 QA01）；M1 分叉子卡并回父链路 → 判红 |
| 链路内自上而下（时间/依赖先后） | QA02：同链路 3 任务计划顺序 R、N、M 打乱，按时间排序应为 R(10)→M(20)→N(30)，y=56/140/224 严格递增；QA06 单链路 4 卡 y=56/140/224/308；QA08 同角色有时间在前、无时间排尾 | M6 无依赖退化改用时间序建列 → QA07/QA14 判红；几何顺序由 QA02/QA06/QA12 的 y 逐值断言锁定 |
| 链路头 / 连线 / 图例 / aria | QA13：DOM `data-flow-stage-head`、`[data-flow-stage-badge]`、`[data-flow-stage-name]`、`[data-flow-stage-count]`、`[data-flow-node-role]`、`[data-flow-legend]`、`[data-flow-edges] path` 全部按 r81 值断言（逐值断言完整中文 aria 文案、`role="group"`、`tabindex="0"`、`aria-hidden`、图例文案与顺序）；QA14：空态 / 单链路 / 多链路 / 状态混合 4 组组合下 aria 后缀与图例按需出现；QA15：源码守卫旧波次词/属性清零 | M1/M3/M4/M5 分别令 QA04、QA03/04/10/12、QA01 等判红 |
| 跨线连线起止点（目标卡边缘/走廊，不在卡内穿过） | QA04：W=1100 四链路菱形分叉（R→A/B→C1）4 条跨线 `d` 逐值：`M 260 84 H 274 V 84 H 288`、`M 260 84 H 274 V 84 H 564`、`M 536 84 H 550 V 84 H 564`、`M 536 84 H 550 V 84 H 840`；QA03 回边 C2→D 跨线 `M 414 168 H 400 V 252 H 386`；QA01/QA10 同链路贴卡边 `M 199 112 L 199 140`；QA12 全矩阵 `M…H/V/L` 无 NaN、端点位于源卡右缘/上沿、目标左缘/上沿 | M4 反转链路 x → QA04 判红；M5 跨链路 `upstreamDone` 取源链路 allDone → QA01/QA03/QA09/QA10 判红 |
| 宽度退化（窄宽不重叠、整图保底 240 横滚、放得下按比例分） | QA05：L=2 宽度 320/510/531 → `width=532`、laneW=240、x=12/280；532/560/800/1000 → laneW=240/254/374/474、x=12/294/414/514；L=3 799→800 三线并排、800→532 退化、1000→laneW=306.67；L=4 1000→width=1068；断言 laneW ≥ 216、lane 间不重叠、卡片不越出 lane。QA11 非法宽度（NaN/±Infinity/0/负数/<240/undefined）一律归一到 240；239.9→240、532.9→532 用 `Math.floor` 非四舍五入 | M2/M4 判红（QA04/QA05 等）；QA05 覆盖整数边界 531/532、239.9/240 |
| 无依赖 / 无时间退化 | QA07：无 edges / edges=[] / 缺 edges 字段 → 布局 `deepEqual`，2 列按角色首次出现 [audit,audit]、[build]、[ops]，0 条连线；QA08：全无时间按角色首次出现 + 计划序，部分无时间时同角色有时间在前、无时间在末尾，无 NaN；QA12 全矩阵坐标有限 | M6（无依赖退化改按时间顺序建列）→ QA07、QA14 判红 |
| 序号 / key / 总高 | QA01：key `lane:0:r81q-build` 等唯一，`displayIndex` 1..L 全局顺延，`count` 仅本链路；总高 208（=24+2×[16+2×56+28]）；QA02 高 292；QA06 单链路 4 卡高 376、W=510 高 208、W=760 高 208；QA03 高 292；QA08 高 124；QA11 空流 height 0；QA12 逐例断言 `layout.height = 24 + max(stage.height)`、stage/card/link 结构字段 | M1 分叉并回父链路 → QA12 判红 |
| FlowCanvas / styles：仅宿主 token，字号只能 `font: var(...)`，禁止 `font-size` | QA15：对 `src/client/viewmodel.ts`、`FlowCanvas.tsx`、`styles.ts` 扫描 `waveBlocks / waveLayout / fromWave / toWave / data-flow-wave-layout / data-flow-stage-concurrent / 上一波次 / hasConcurrent / FLOW_STAGE_PARALLEL_MIN / FLOW_WAVE_BLOCK_GAP` 全 0；flow CSS 切片所有 `font` 声明逐行匹配 `font: var(--dsw-font-…)`、无 `font-size`；画布规则 `overflow-x: auto` + `overflow-y: hidden` + 无 grab；z-index 连线 2 > 头 1、卡片 3；无并发/波次规则；新 hooks `data-flow-stage-link` 等存在 | 源码守卫本身为防回归断言；任何回退到 r80 wave/concurrent 或写 `font-size` 即红 |
| 状态与上游摘要不回归 | QA09：cancelled/运行中任务仍保留在链路；链路 `allDone` 只认全部 done；`link.upstreamDone` 取有效边 `upstreamDone !== false`（A→C1 缺省 true、B→C2 false），C2 上游摘要 `B`、pending 1；QA12 断言 `upstream` 原值保留 | M5 判红（QA01/03/09/10） |
| 非法 / 重复依赖 | QA10：`rawEdges` 含自环、悬空、重复 A→C1（首条 upstreamDone=false，次条 true）：响应 2 条链路线，`upstreamDone=false` 取首条；C1 上游摘要保留重复 `A、A、B` 且 pending=1 | M3 丢失跨线链接 → QA03/04/10/12 判红 |
| FlowView 契约不变 / 不改 src/host | 源码与 diff 检查：`src/host/**` 无改动（`git status --short src/host` 为空；改动文件清单见 §5）；`FlowView` / `FlowLayout` 类型字段未变（`waveBlocks` 等旧字段已被 r81 取代）；`FlowStageView` 新增/语义字段为 r81 设计表内容 | 由 typecheck 与 QA12 结构断言共同保护 |

## 3. 独立变异自检（断言有效性；改回错误实现必然红）

方法：备份 `src/client/viewmodel.ts` → 逐项写入单一变异 → 运行 `node --test test/r81-flow-parallel-lanes-qa.test.ts` → 恢复原文件并校验 sha256。脚本 `/tmp/r81qa-mutate.mjs`，结果 `/tmp/r81qa-mutations.json`，各次日志 `/tmp/r81qa-mut-M{1..6}.log`。

| # | 变异（意图） | 退出码 | pass/fail | 被判红的 QA 用例 |
|---|---|---:|---:|---|
| M1 | 分叉子任务一律并回父链路（`children.size === 1` → `children.size >= 0`），并行子卡不再独立成链路 | 1 | 12/3 | QA04、QA05、QA12 |
| M2 | 所有链路 x 固定为 12（同角色 C1/C2 卡重叠 =「合并成同一块」症状） | 1 | 4/11 | QA01、QA03、QA04、QA05 等 |
| M3 | 跨链路连线全部丢弃（只画同链路连线） | 1 | 11/4 | QA03、QA04、QA10、QA12 |
| M4 | 链路左右顺序反转（x 用 `L-1-laneIndex`） | 1 | 5/10 | QA01、QA03、QA04、QA05 等 |
| M5 | `link.upstreamDone` 改取源链路 `allDone`（而非边字段） | 1 | 9/6 | QA01、QA03、QA09、QA10 |
| M6 | 无依赖退化时改按时间序建列（而非角色首次出现序） | 1 | 13/2 | QA07、QA14 |

- 基线：`src/client/viewmodel.ts` sha256 `cb0117a21dd65e02e76c45fef582c780864294ef21ba60d623a638c5bd519482`；6 轮变异后恢复校验 `restoredSha256 == origSha256`（true），恢复后再跑 QA 测试 exit 0。
- 变异只发生在备份/恢复流程内，交付源码未带任何变异。

## 4. 缺陷清单

无（未发现实现缺陷；0 条返工项）。

## 5. 改动边界与复跑前置

- 实现方（v2）改动文件：`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`、`lib/client.js`（本次 QA `pnpm build` 重新生成）、`test/r81-flow-parallel-lanes.test.ts` 新增、以及迁移的既有测试（`client-ui`、`r16-flow-canvas`、`r52-flow-clarity`、`r54-library-drawer-jump`、`r70-flow-timeline`、`r71-flow-timeline-fix`、`r75-vertical-flow-layout`、`r75-vertical-stage-flow`、`r78-flow-role-recurrence(-qa)`、`r80-flow-wave-parallel(-qa)`、`viewmodel` 等）；`src/host/**` 无改动，`FlowView` 契约未改。
- QA 仅新增：`test/r81-flow-parallel-lanes-qa.test.ts`、本报告。
- 复跑命令需在仓库根（`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`）执行；从归档目录或任意其他 cwd 跑会因相对根解析失败而假红。
- QA 测试夹具时间常量：`T=1_780_000_000_000`、`MIN=60_000`；不依赖当前时间、网络、随机、文件顺序或执行顺序。

## 6. 未验证项 / 环境限制（全绿不等于全验证）

1. 未在真实宿主（第二 profile + 浏览器页面）肉眼验收渲染像素；QA13/QA14 是真实 React 元素树（`react` shim + JSX 转译）下的属性/文本/DOM 结构断言，未经过浏览器 CSS 布局引擎；`styles.ts` 的视觉生效（颜色、宽度、横向滚动观感）仅由源码守卫 + 设计逐值断言间接锁定。
2. 未运行端到端点击/滚动/键盘聚焦交互（Tab 顺序、focus-visible 外观）；`FlowCanvas` 交互 props（`onSelectTask`）未在 r81 改动，沿用既有测试覆盖。
3. 未逐个审计迁移测试的用例净增减（r80 基线 2049 例 → 本次全量 2077 例；r81 实现方新增 22 例 + QA 15 例被全量日志包含：QA01 在日志 1717 行、QA15 在 1731 行；全量 2 例 skip 为一直存在的真机可选钩子）。
4. 未审计其他未在任务卡列出的 UI 挂载面；按设计 `HistoryTab` / `TasksTab` / `LibraryPage` 只传 `flow` 与 `onSelectTask`，契约未扩大。
