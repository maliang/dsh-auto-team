# r88 独立 QA 报告：solo / team 任务分配模型

- 任务：t4（独立 QA，验收 t1 / t2 / t3 的 r88 交付）
- 日期：2026-12-22
- 结论：**PASS**（实现缺陷 0 条；新增独立验收 17/17 通过；全量 2338 例 / 2336 通过 / 0 失败 / 2 既有 skip；3 个变异均判红并按 sha256 还原）
- 独立测试：`test/r88-allocation-qa.test.ts`（QA-01 … QA-17，17 例）
- 独立夹具：`qa-*` 任务 id、`src/qa-*` 写域、`auto-team-r88-qa-*` 临时目录；未 import t1/t2/t3 的 r88 测试夹具（只使用生产模块与共享基础依赖）。

## 1. 验收范围与方式

- **纯推导**：直接调用 `deriveAllocation`，覆盖 0 / 1 任务、多角色、同角色可并行对、直接 / 反向 / 三卡传递依赖、写域相同 / 目录包含冲突、双方 / 单方写域为空、混合场景。
- **计划构造与变更**：调用真实 `buildPlan`、`extendPlan`、`revisePlan`，校验显式 solo / team 优先级、单卡 team 降级、solo 强制 `maxConcurrent=1`、显式 solo 多角色拒绝、非法 allocation 拒绝、solo 单角色锁、被拒时原对象零改动、team / 旧计划不受限且旧计划不补字段。
- **工具层**：以宿主真实形状 `meta={agent:{id}}` 调用 `buildToolSpecs` 产出的真实 `auto_team_plan` / `auto_team_status` handler，校验 allocation schema、落盘、状态透出、显式 solo、被拒零写入。
- **提示词**：调用真实 `captainSection`，按行解析规则编号，校验规则 1 / 2 / 9 的关键文案、编号 1..9 连续与整段长度 ≤2600。
- **快照 / 界面**：真实 `RunsStore` + `createBridge` 生成 `PanelSnapshot`；经真实 `runDetailOf`、`buildRunDetail`、`runHeadOf` 与 `typescript.transpileModule` 加载的真实 `RunHeader.tsx` 断言徽标属性、文案、title 与旧 run 缺席。
- **判红自检**：对实现做 3 个临时负向变异，逐个运行本 QA 文件、记录退出码与判红用例，再还原并比对 sha256。

## 2. 任务卡要求 → 独立用例映射

| 任务卡要求 | 独立用例 | 关键断言 / 结果 |
|---|---|---|
| `deriveAllocation`：≤1 任务 | QA-01 | 空数组与单任务均 `solo`，理由非空且含「单 agent」；PASS |
| 多角色 → team | QA-02、QA-14 | 两个角色且带依赖仍 `team`，理由列角色名；工具缺省推导也落 `team`；PASS |
| 同角色可并行对 → team | QA-03、QA-07、QA-14 | 互不依赖 + 写域非空且不冲突 → `team`；第三个任务与其中一张有依赖不影响已存在的并行对；PASS |
| 同角色串行 → solo | QA-04 | 直接依赖、反向依赖、三卡传递依赖（首尾不直接相邻）全部 `solo`；PASS |
| 写域冲突 → solo | QA-05 | 同文件、目录与子文件互相包含均 `solo`；PASS |
| 无写域 → solo | QA-06 | 双方无写域、单方仅空白写域均 `solo`；PASS |
| 显式 solo 多角色拒绝 | QA-08、QA-15 | `buildPlan` 返回 `{ok:false}` 且理由含 solo / 单 agent / 两个角色名 / team；工具返回 `BAD_REQUEST` 且 runs 目录逐字快照零变化；PASS |
| solo 强制 `maxConcurrent=1` | QA-09、QA-10、QA-12、QA-14 | 单卡 maxConcurrent=7、显式 solo 并行对 maxConcurrent=7、同角色串行 maxConcurrent=6、修订显式传 6、工具单卡传 6，最终均为 1；显式 team 单卡降级 solo 且为 1；team 多角色保留显式并发 5 / 工具 4；PASS |
| `extendPlan` 单角色约束 | QA-11、QA-13 | solo 仅可追加同角色；换角色、单加其它角色、混批（同角色 + 其它角色）整批拒绝，原对象 JSON 逐字不变、理由含原角色/新角色/任务 id；team 可加其它角色；旧计划可加其它角色且不补 allocation 字段；PASS |
| `revisePlan` 单角色约束 | QA-12、QA-13 | solo 拒绝换角色（即使只有一张）、拒绝追加其它角色且同批合法标题修改也不落盘；同角色改加成功、并发仍 1、理由保持；被拒时原对象逐字不变；PASS |
| `auto_team_plan` allocation 参数 | QA-14、QA-15 | schema `allocation` 为可选 string，enum `['solo','team']`，required 不含它；非法值、显式 solo 多角色返回 `BAD_REQUEST` 且不落盘；显式 `team` / `solo` 与缺省推导均按契约落盘；PASS |
| plan / status allocation 透出 | QA-14 | plan 响应、`store.load(plan).allocation/reason`、`auto_team_status` 三者一致；solo 强制 1 与显式 solo 状态一致；PASS |
| captainSection 规则 1 / 2 / 9 与 ≤2600 | QA-16 | 恰 9 条规则、编号 1..9 连续；规则 1 含小改动/串行/强耦合/solo/≥2 个互不依赖/写域不重叠/可并行/team；规则 2 含 allocation/缺省自动推导/切卡按变更单元/≤3 个文件/软提示/同角色续聊/不为每张卡新建 agent；规则 9 含任务卡要小/path:line/>40 步/超过 60 步；整段长度 ≤2600；PASS |
| 快照 / RunHeader 徽标 | QA-17 | 新 run 快照与 `runDetailOf` 透出 allocation/reason；`buildRunDetail({snapshot})` → `runHeadOf` → 真实 RunHeader 渲染 `span[data-run-allocation]`，solo/team 文案与理由 title 正确；旧 run 快照与详情字段缺席、`runHeadOf.allocationBadge=undefined`、RunHeader 无徽标节点；PASS |

## 3. 门禁命令与退出码（实测）

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| 1 | `node --test test/r88-allocation-qa.test.ts` | 0 | **tests 17 / pass 17 / fail 0 / skipped 0** |
| 2 | `pnpm typecheck` | 0 | `tsc --noEmit` 通过（仅既有 Unsupported engine 警告） |
| 3 | `pnpm test` | 0 | **tests 2338 / pass 2336 / fail 0 / cancelled 0 / skipped 2 / todo 0**（duration 77916.08ms）。其中本 QA 新增 17 例全过；其余 2321 例为 2319 通过 + 2 既有真机可选 skip |
| 4 | `pnpm typecheck && node --test test/r88-allocation-qa.test.ts && test -s docs/teamflow/2026-12-22-r88-task-allocation/02-qa-report.md` | 0 | 收尾合并验收命令通过，见 §6 |

说明：2 例 skip 为仓库既有的真机可选钩子 `R24_REAL_RUN` / `R65_REAL_RUN`，非本次失败。环境为 Node v26.11.1 / pnpm 10.34.7，`package.json` engines 期望 `^24.22.3 || >=26.13.1`，出现既有 `WARN Unsupported engine`，但类型检查与全量测试退出码均为 0。

## 4. 负向变异自检（3 个，全部判红并还原）

注入与还原由一次性 Python 进程完成：读取原文 → 精确替换 → 运行 `node --test test/r88-allocation-qa.test.ts` → `finally` 写回原文 → 计算还原后 sha256。变异脚本未入库，未留下实现改动。

| 变异 | 注入点（临时，已还原） | 退出码 | tests / pass / fail | 判红用例 | 还原校验 |
|---|---|---|---|---|---|
| M1 solo 不强制并发 1 | `src/host/plan/plan.ts` 的 `const maxConcurrent = allocated.allocation === 'solo' ? 1 : Math.min(...)` 改为始终 `Math.min(Math.max(1, requested), MAX_CONCURRENT_LIMIT)` | 1 | 17 / 14 / 3 | QA-09（单卡 / 强制 solo / 串行期望 1）、QA-10（单卡 team 降级期望 1）、QA-14（工具单卡与显式 solo 期望 1） | `3ee614d296db4e346aa5c7ef024ad21cd7aae281c4c8b0d3ec4af6bae9fa1c07` 前后一致 |
| M2 推导恒 solo | `src/host/plan/allocation.ts` 的 `deriveAllocation` 入口插入恒返回 `{allocation:'solo', reason:'MUTATION: 推导恒 solo'}` | 1 | 17 / 9 / 8 | QA-01、QA-02、QA-03、QA-04、QA-05、QA-06、QA-07、QA-14 | `93d1bc26e4e98b70345e9e20c53017d89a3768d289329030cff03c4d4f59cc53` 前后一致 |
| M3 单角色约束失效 | `src/host/plan/allocation.ts` 的 `validateSoloRoles` 入口插入 `return { ok: true }`（忽略 lockedRoleId 与多角色校验） | 1 | 17 / 13 / 4 | QA-08（buildPlan 显式 solo 多角色）、QA-11（extendPlan 拒绝其它角色）、QA-12（revisePlan 拒绝换角色 / 追加其它角色）、QA-15（工具拒绝并零写入） | `93d1bc26e4e98b70345e9e20c53017d89a3768d289329030cff03c4d4f59cc53` 前后一致 |

还原后复跑 `node --test test/r88-allocation-qa.test.ts`：**tests 17 / pass 17 / fail 0**，退出码 0；`src/host/plan/plan.ts`、`src/host/plan/allocation.ts` 的 sha256 与基线一致，无变异残留。

## 5. 缺陷记录

- **实现缺陷：0 条。** 17 例独立验收与 2338 例全量测试均通过；未发现 r88 分配模型、单角色约束、工具透出、提示词或界面徽标的可复现实现缺陷。
- **边界与假绿排查**：
  - 断言不只检查字段存在：solo 并发 1 对五种入口分别断言具体数值；旧计划不仅无 allocation 字段，还实际追加了其它角色并保持原并发；
  - 被拒路径检查原计划 JSON 不变 / runs 目录逐字快照不变，避免「报错前已半写入」；
  - RunHeader 断言的是真实 Transpile 后组件元素树中的 `data-run-allocation`、`title` 与文本，而非只 grep 源码字符串。
- **测试编写期修正（QA 侧，非实现缺陷）**：首版 QA-16 把规则 9 的 token 写成 `>60 步`，实际规则原文是「超过 60 步的设计」；首跑 QA-16 红（16/17），修正断言为 `超过 60 步` 后 17/17 通过。未修改任何实现文件。

## 6. 收尾判定复跑

```
pnpm typecheck && node --test test/r88-allocation-qa.test.ts && test -s docs/teamflow/2026-12-22-r88-task-allocation/02-qa-report.md
```

实测结果：退出码 **0**；`tsc --noEmit` 通过；本 QA 文件 tests 17 / pass 17 / fail 0；报告文件存在且非空。

## 7. 未验证项 / 环境限制（全绿不替代）

1. **无真实浏览器 / 宿主界面截图**：快照与 RunHeader 通过真实 bridge、viewmodel、transpile 后的真实 TSX 元素树验证；未在 DSH 页面或浏览器中打开真实 run 查看徽标像素、样式主题/对比度与屏幕阅读器播报。`styles.ts` 的 token / `font` 简写约束由 t3 的既有测试覆盖，本次未做视觉核验。
2. **无真机工具调用与调度验证**：`auto_team_plan` / `auto_team_status` 用真实 handler + 宿主形状 meta 调用，`autoDispatch` 为 no-op；未启动隔离 DSH 宿主实际生成成员。因此只验证了 allocation 落盘、状态透出与并发上限字段，未验证真实成员创建、并发调度与长流程行为。
3. **旧计划数据兼容范围**：验证的是手写旧形状（无 allocation 字段）的计划与 store round-trip；未对真实用户 `~/.dsh` 下的历史 run 文件逐一迁移/读取验证。
4. **2 例既有 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 为真机可选钩子，按仓库默认跳过。
5. **环境**：Node v26.11.1 低于 engines 声明的 `>=26.13.1`（出现 WARN Unsupported engine），类型检查与全量测试仍退出 0；未在 Node 24 / 26.13+ 复测。
6. **本次范围**：仅执行 t4 的 `pnpm typecheck`、`pnpm test` 与独立 QA 测试；未执行 `pnpm build` / 双产物 import / `npm pack --dry-run`，也未修改 `lib/` 或发布版本。发布构建与真机冒烟留给后续发布任务。
7. **清理**：QA 用例的 `auto-team-r88-qa-*` 临时目录均在 `t.after` 中 `rmSync`；未启动任何常驻进程或监听端口；变异用临时备份与日志在 `/tmp`，测试结束后已删除。
