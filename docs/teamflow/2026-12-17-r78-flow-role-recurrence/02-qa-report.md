# r78 QA 独立验收报告（y3）

**结论：PASS**（无实现缺陷；真实浏览器/真机渲染未验证，见末节）

- 验收对象：r78「流程画布按时间波次 + 角色块分组」，设计 `docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md`，实现方 y2（`src/client/viewmodel.ts` 的 `flowLayoutOf`）。
- QA 独立测试：`test/r78-flow-role-recurrence-qa.test.ts`（新增，12 例；不复用 y2 的断言与夹具）。
- 环境：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node v26.11.1，pnpm 10.34.7；`WARN Unsupported engine` 为既有环境提示，不影响退出码。
- 本次 QA 未改 y2 的源码与测试；5 个变异均为临时改 `src/client/viewmodel.ts` 后立即还原。还原后 SHA-256 为 `9953db7bbd25746b44b168bd28a682d62ac458dc5dd275211a9a7f4908ebf543`，与变异前一致（`cmp` 输出 `restored-identical`）。

## 1. 改动与范围

- 新增 `test/r78-flow-role-recurrence-qa.test.ts`：12 个自动化用例 + `assertGeometry` 通用几何核对函数（逐块验证宽度归一化、断点列数、卡宽、阶段坐标/高度、卡片 row-major 坐标、无重叠、总高、连接线路径公式）。
- 新增本报告。
- `pnpm build` 按当前工作树重新生成 `lib/index.js`、`lib/client.js`（任务卡允许修改产物）；未手改 `lib/`。
- 工作树中 `src/host/*`、`src/shared/*` 存在并行任务的既有未提交改动，不是本次 QA 修改，也未归入 r78 结论；`git diff` 对 `src/client/views/FlowCanvas.tsx` 仅显示 4 处「上一阶段」→「上一波次」文案（4 行增/删），与 y2 交接一致。

## 2. 门禁命令与结果

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `node --test test/r78-flow-role-recurrence-qa.test.ts` | 0 | **12 tests / 12 pass / 0 fail** |
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `pnpm test > /tmp/r78-y3-full.log 2>&1` | 0 | **1991 tests / 1989 pass / 0 fail / 2 skipped**（2 例为缺省 skip 的真机可选钩子） |
| `pnpm build` | 0 | `Build complete`（`lib/index.js` 823.41 kB，gzip 270.22 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 宿主产物可加载 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 客户端产物在 `window.__ModuleLoader__` 守卫下可加载 |

全量 `/tmp/r78-y3-full.log` 末尾：

```
ℹ tests 1991
ℹ suites 0
ℹ pass 1989
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
```

**测试自身修正记录（非产品缺陷）**：QA 测试首次运行时 11/12，通过用例发现 `760px` 三列卡宽 `round2` 为 `241.33`，三列右缘合计 `747.99`，与断言 `=== 748` 差 `0.01px` 是既有 `round2` 舍入而非几何错误。将该断言改为「与内容宽右缘差 ≤0.05px」后复跑 12/12。未修改产品源码来迁就此断言。

**最终验收判定（报告落盘后执行，回执同款）**：

```
pnpm typecheck && pnpm test > /tmp/r78-y3-full.log 2>&1; rc=$?; tail -10 /tmp/r78-y3-full.log; test $rc -eq 0 && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && test -f docs/teamflow/2026-12-17-r78-flow-role-recurrence/02-qa-report.md && grep -q 'PASS' docs/teamflow/2026-12-17-r78-flow-role-recurrence/02-qa-report.md
```

退出码：**0**（见本任务最终回执）。

## 3. AC 映射（任务卡清单 → 可执行判据）

以下行号均指 `test/r78-flow-role-recurrence-qa.test.ts`。

| AC / 设计依据 | 可执行判据（QA 测试） | 结果 |
|---|---|---|
| 用户例：后端工程师[任务1、任务2] → 测试[任务3] → 后端工程师[任务4、任务5]（任务卡；设计 §4） | `:143` 断言 `stages` 为 `0:backend` + `1:qa` + `2:backend`，count 分别为 2/1/2，y 为 12/202/330，两条跨波 link 且 `upstreamDone=true`，几何全量核对 | PASS |
| 同波次多角色且块序按本波首次计划出现（设计 §3.3、§4） | `:178` 构造 dev 最早开始时间晚于 qa 的计划，断言阶段 key 依次 `0:dev`/`0:qa`/`0:review`，同波块之间 `stageLinks=[]` | PASS |
| 同角色相邻波次不合并（设计 §4、§8） | `:205` 三个首尾相接单任务，断言 3 个 `dev` 块、各自 count=1、按 `0:dev→1:dev→2:dev` 连 2 条线 | PASS |
| 全部无时间 / 部分无时间任务（设计 §2.3、§8） | `:233` 全部无时间时只有波 0，按角色首次出现；部分无时间时定时波在前、末尾多角色块各自出现、无时间波内部不连线 | PASS |
| 波次半开区间与零时长边界（设计 §2.2、§3.3） | `:287` 链式重叠合并、相邻正时长分波、零时长内部并入、上边界归下一波、同刻零时长簇合并 | PASS |
| 待开始/计时起点：`startAt=0` 合法，pending 按时间归波、缺时间归末尾（任务卡；设计 §8） | `:341` 断言 `startAt=0` 不与无时间合并；pending 有开始时间进入对应时间波，无时间归末尾波，连线按整波 done 判断 | PASS |
| 空计划 / 单任务 / 无角色（任务卡；设计 §7、§8） | `:374` 空计划返回固定形状（含 <240px 宽度归一化）；单任务单块、`displayIndex='01'`、`count=1`、无连线；无角色块名/图标为兜底 `generic`，同波合并、跨波 key 不同 | PASS |
| `stage.key` 全局唯一：同名不同 roleId / 带冒号 roleId / 仅 roleName / 兜底与同值 roleId（任务卡；设计 §4、§8） | `:423` 断言 8 个块 key `0:a:b`/`0:a`/`1:a:b`/`2:角色未记录`/`3:x:y`/`3:x`/`3:y`/`4:a`，`new Set(keys).size === keys.length`；同时验证 roleName 合并与兜底块合并 | PASS |
| 阶段内排序、宽高与断点、row-major 网格不回归 r71/r75（任务卡；设计 §3.4、§5.1、§6.2、§6.3） | `:451` 以 100/239/240/296/509/510/760/1000px 驱动：单列/双列/三列断点、`(startAt,endAt,planIndex)` 排序、296px 单列高 348、760px 行/列坐标与 162 高、最后一行左对齐、无重叠（由 `assertGeometry` 统一检查） | PASS |
| 连接线不回归，且 `upstreamDone` 取整波（非源块 allDone）（设计 §5.1） | `:509` 波 0 的 dev=running、qa=done：断言块 1 的 `allDone=true`，但 `0:qa→1:dev` 的 `upstreamDone=false` 且线型 dx/坐标正确；全 done 场景为 true | PASS |
| 依赖边只影响卡片 `upstream`/`upstreamPending`，不改变波次/块序/连接线（设计 §8） | `:551` 反向依赖 + 自环 + 悬空边：波次仍按时间排 `0:dev→1:qa→2:dev`，自环与悬空边不计数，卡片 `upstream` 保留有效上游 | PASS |
| 纯函数确定性、只读冻结输入、展平一致性（设计 §3.2） | `:589` `structuredClone` 快照 + `Object.freeze` 入参：两次调用 deepEqual，入参不变，`stages.flatMap(nodes) === layout.nodes`，key 唯一 | PASS |
| `FlowCanvas.tsx` 仅文案改动；不改 host 投影 / FlowView 类型（任务卡） | `git diff -U0 -- src/client/views/FlowCanvas.tsx` 只命中 4 处「上一阶段」→「上一波次」；本次 QA 未改 `src/host`、`src/shared/types.ts`、y2 源码与 y2 测试（工作树其它改动非本次 QA 产生，见 §1） | PASS（静态范围检查） |
| 既有 r70–r72/r75 断言不回归（任务卡） | `pnpm test` 全量 1989 通过 / 0 失败；含 y2 新增 `test/r78-flow-role-recurrence.test.ts` 9 例、`test/r75-vertical-flow-layout.test.ts` 等既有套件 | PASS（全量套件） |

## 4. 变异自检（≥3，实际 5 个，均判红后恢复）

执行方式：临时修改 `src/client/viewmodel.ts` 一个部位，仅跑 QA 独立测试 `node --test test/r78-flow-role-recurrence-qa.test.ts`，记录日志到 `/tmp/r78-y3-mut-M*.log`，随后从备份还原；每轮后 `/tmp/r78-y3-viewmodel.bak` 与 `src/client/viewmodel.ts` `cmp` 一致。

| 变异 | 模拟的错误实现 | 退出码 | 结果 | 失败证据（尾部摘要） |
|---|---|---:|---|---|
| M1 | 角色全局唯一退化：跨波只保留同 roleKey 的首块（新增全局 `seenRoleKeys` 跳过后续块） | 1 | 12 tests / 2 pass / 10 fail | 用户例即红：`TypeError [Error]: Cannot read properties of undefined (reading 'y')`（后续波角色块被丢弃导致 link 取不到阶段） |
| M2 | 波次顺序反转：`timed.slice().reverse()` 后扫描 | 1 | 12 tests / 3 pass / 9 fail | 用户例期望 `[['0:backend',2],['1:qa',1],['2:backend',2]]`，实际 `[['0:backend',4],['0:qa',1]]` |
| M3 | 同波同角色按任务拆多块：roleKey 追加 `#planIndex` | 1 | 12 tests / 1 pass / 11 fail | 用户例实际 5 个块 `0:backend#0`/`0:backend#1`/`1:qa#2`/`2:backend#3`/`2:backend#4`，期望 3 个块 |
| M4 | `stage.key` 去掉波次前缀：`key = roleKey` | 1 | 12 tests / 1 pass / 11 fail | 用户例实际 key `backend`/`qa`/`backend`，期望 `0:backend`/`1:qa`/`2:backend`；key 唯一用例同步红 |
| M5 | 连接线 `upstreamDone` 取源块 `allDone` 而非整波 | 1 | 12 tests / 11 pass / 1 fail | `0:qa→1:dev` 实际 `upstreamDone=true`，期望 `false`（源块全 done 但上一波 dev 仍 running） |

还原核验：

```
9953db7bbd25746b44b168bd28a682d62ac458dc5dd275211a9a7f4908ebf543  src/client/viewmodel.ts
9953db7bbd25746b44b168bd28a682d62ac458dc5dd275211a9a7f4908ebf543  src/client/viewmodel.ts
restored-identical
```

## 5. 缺陷

无 r78 实现缺陷。无需打回。

M1 的失败尾部是角色块被跳过后的 `TypeError`，这是错误实现的连带症状，不是产品缺陷；M1 的语义判据由用户例/相邻波次/无时间等断言首先暴露。

## 6. 未验证项 / 环境限制

- **未做真实浏览器/真机渲染**：320px 实际布局、按钮可点击热区与裁切、字体/对比度 `getComputedStyle`、键盘 Tab/focus-visible、读屏可访问性沿用设计 §13 与 r75 的待办，本次只有纯函数几何 + 全量单元/源码契约测试，不以构建通过代替真机行为。
- **未起宿主联调**：未启动第二宿主或桌面 WebGUI，未做 route/真实快照/挂载面点击冒烟；`lib` 两产物只验证了 Node `import` 成功。
- **未做 `npm pack --dry-run`**：本任务卡验收未列该命令，未执行。
- **设计 §8 中未由本 QA 文件另写独立断言的条目**：负时长/负 `ms` 的钳制、未知 `roleId` 图标、cancelled/skipped 状态的 `allDone`；它们在既有 r75/y2 套件与全量 `pnpm test`（1989 通过）中覆盖，但本次未逐条列出独立判据，按「未独立覆盖」记录。
- **工作树并行改动**：`src/host/*`、`src/shared/*` 的既有未提交改动由其它任务产生，本次全量门禁在其共存的当前工作树上执行；本结论只对 r78 的 `flowLayoutOf` 分组及 QA 独立测试负责，不对并行任务做验收。
- 本次 QA 未启动需要清理的后台进程或端口；`node --test` 进程已自然退出。

## 7. 复跑指引

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
node --test test/r78-flow-role-recurrence-qa.test.ts
pnpm typecheck && pnpm test
pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
```
