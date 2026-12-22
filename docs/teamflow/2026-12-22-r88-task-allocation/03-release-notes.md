# r88 发布说明：solo / team 任务分配模型（v0.3.15）

| 项 | 内容 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-22-r88-task-allocation/` |
| 需求 | r88 计划分配模型（`allocation`：solo / team）与全链路收口 |
| 版本 | `0.3.14` → **`0.3.15`**（patch） |
| 发布收口任务 | t5 |
| QA 结论 | **PASS**（t4 独立验收 17/17；3 个变异判红后按 sha256 还原） |
| 日期 | 2026-12-22 |

## 1. 变更内容

### 1.1 分配模型与持久化字段

- 新增纯模块 `src/host/plan/allocation.ts`（只 import type-only 类型与 `./scope.ts` 的 `conflictingScopes`，无 IO/时钟/随机）：
  - `deriveAllocation(tasks)` 按序推导：≤1 张任务卡 → `solo`；≥2 个不同角色 → `team`；全部无角色 → `solo`；同角色存在一对任务满足「沿 `dependsOn` 双向不可达」且「双方写域非空」且「`conflictingScopes` 为空」→ `team`；其余 → `solo`。返回 `{ allocation, reason }`，理由文案非空（solo 含「单 agent」，team 含「多 agent」与「并行」）。
  - `validateSoloRoles(tasks, lockedRoleId?)` 校验 solo 计划只能有一个角色；`lockedRoleId` 防止把任务整体换成另一个角色。
- `src/shared/types.ts`：新增 `AllocationMode = 'solo' | 'team'`；`Plan`、`PanelSnapshot`、`RunDetailView` 增加**可选**字段 `allocation?` / `allocationReason?`（旧计划/旧快照缺省即「未记录」，不猜成 solo）。
- `src/host/plan/plan.ts`：
  - `PlanDraft` 增加 `allocation?`；`buildPlan` 新计划**必写** `allocation` 与非空 `allocationReason`；非法值拒绝，不静默降级。
  - 显式 `solo`：多角色拒绝；单角色按 `solo`；显式 `team` 且 ≤1 张卡按 `solo` 落盘并说明；`solo` 计划 `maxConcurrent` 强制为 1；`team` 沿用夹在 1..8 的既有规则（缺省 3）。
  - `extendPlan` / `revisePlan`：`solo` 计划只能保留/追加同一角色、不能换角色或追加其它角色，被拒整批原子拒绝且原计划对象不变；`revisePlan` 对 solo 恒写 `maxConcurrent=1`；旧计划（无 `allocation`）完全保持旧语义且不补写字段。

### 1.2 工具、提示词与可见状态

- `src/host/tools.ts`：`auto_team_plan` 的 schema 增加可选 `allocation`（枚举 `solo`/`team`）；非法值或显式 `solo` 多角色返回 `BAD_REQUEST` 且零写入；`revise` 不允许切换模式；plan 响应与 `auto_team_status` 同值透出 `allocation` / `allocationReason`。
- `src/host/prompt.ts`：`captainSection` 规则 1 / 2 / 9 补充 solo / team 判据与切卡口径，仍恰 9 条规则（编号 1..9 连续），整段长度 ≤2600 字符。
- 宿主投影：`src/host/store.ts`（仅保留合法 `allocation` 与非空理由）、`src/host/bridge.ts`（快照）、`src/host/library.ts`（详情）透出合法记录值；旧 run 字段缺席。
- 客户端：`src/client/viewmodel.ts` 增加 `ALLOCATION_LABELS`（solo = `单 agent · 串行`，team = `多 agent · 并行`）、`allocationBadgeOf` / `RunHeadView.allocationBadge`，`buildRunDetail` 仅透传合法分配字段；`src/client/views/RunHeader.tsx` 渲染 `span[data-run-allocation]` 徽标（文案 + title 理由）；`src/client/styles.ts` 增加徽标样式（只用宿主 token，`font:` 简写，不用 `font-size:`）。

### 1.3 测试

- 新增：`test/r88-allocation.test.ts`（41 例，实现方）、`test/r88-allocation-tools.test.ts`（9 例）、`test/r88-allocation-panel.test.ts`（12 例）、`test/r88-allocation-qa.test.ts`（17 例，独立 QA 夹具 `qa-*`，QA-01..17），共 **79 例**。
- 迁移（不删覆盖）：`test/plan.test.ts`、`test/tools.test.ts` 按新语义把单卡/单角色计划的 `maxConcurrent` 期望改为 1，并补分配字段断言；净计数不变。
- 全量基线：r87 的 2259 例（2257 通过 / 0 失败 / 2 skip）→ **2338 例（2336 通过 / 0 失败 / 2 例缺省 skip）**。

### 1.4 发布收口（t5）

- `package.json` 版本 `0.3.14` → `0.3.15`；`README.md`、`README.en.md` 顶部版本 `dsh-auto-team@0.3.15`、升级段（旧版 `0.3.14` → 确认 `0.3.15`）与测试基线（2026-12-22：2336 通过 / 2338 例 / 2 skipped）同步。
- `AGENTS.md` §4 验证命令注释的测试计数更新为 2338 例；§5 追加本条 r88 变更记录。
- `pnpm build` 重建双产物：`lib/index.js` 842.68 kB（842,680 B）、`lib/client.js` 707.70 kB（707,699 B）。

## 2. 验收标准（AC）

| AC | 内容 | 对应测试 / 检查 |
|---|---|---|
| AC-1 | 版本 `0.3.15` 在 `package.json` 与 `README.md` / `README.en.md` 顶部、升级段、基线处一致 | `test/r33-readme-guard.test.ts`；验收命令 `grep -q '"version": "0.3.15"' package.json` |
| AC-2 | `deriveAllocation` 五条规则与 `validateSoloRoles` 行为正确、纯函数、不改入参 | `test/r88-allocation.test.ts`；QA-01..08、QA-13 |
| AC-3 | `buildPlan` 缺省推导 / 显式优先 / 单卡 team 降级 / 非法与显式 solo 多角色拒绝；solo 恒 `maxConcurrent=1` | `test/r88-allocation.test.ts`；QA-08..10、QA-14、QA-15 |
| AC-4 | `extendPlan` / `revisePlan` 在 solo 下仅允许同角色，被拒原子无副作用；team 与旧计划不受限且旧计划不补写字段 | `test/r88-allocation.test.ts`；QA-11..13 |
| AC-5 | `auto_team_plan` 支持可选 `allocation`，拒绝非法/不可行请求且零写入；plan 响应与 `auto_team_status` 透出一致 | `test/r88-allocation-tools.test.ts`；QA-14、QA-15 |
| AC-6 | 队长提示词规则 1 / 2 / 9 含分配判据与切卡口径，规则 1..9 连续，总长 ≤2600 | `test/r88-allocation-tools.test.ts`；QA-16 |
| AC-7 | 快照与详情仅透出合法 `allocation` / 非空理由；`RunHeader` 渲染 `solo`/`team` 徽标，旧 run 不渲染；样式只用宿主 token 且为 `font:` 简写 | `test/r88-allocation-panel.test.ts`；QA-17 |
| AC-8 | 全量 `pnpm typecheck` 与 `pnpm test` 通过（2338 例 / 2336 通过 / 0 失败 / 2 skip） | §3 门禁记录 |
| AC-9 | 双产物重建、两产物 node import 成功、`npm pack --dry-run` 含所需 9 个文件 | §3、§4 |
| AC-10 | 发布文档齐备：本说明、`AGENTS.md` §4 / §5、中英 README 同步 | 文件存在且版本/计数一致 |

## 3. 验证命令与结果

收尾门禁（仓库根执行，输出见 t5 门禁日志）：

```bash
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')" \
  && npm pack --dry-run >/dev/null \
  && grep -q '"version": "0.3.15"' package.json
```

| 检查 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过 |
| `pnpm test` | 0 | 2338 例：2336 通过 / 0 失败 / 2 skipped（`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子） |
| `pnpm build` | 0 | `lib/index.js` 842.68 kB、`lib/client.js` 707.70 kB |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 宿主产物可导入 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 客户端产物可导入（`window` 守卫下不抛错） |
| `npm pack --dry-run` | 0 | 9 个文件：`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json` |
| `grep -q '"version": "0.3.15"' package.json` | 0 | 版本号匹配 |

说明：本机 Node `v26.11.1`、pnpm `10.34.7`；`package.json` 的 engines 期望 `^24.22.3 || >=26.13.1`，构建/安装会打印既有 `WARN Unsupported engine` 警告，不影响上述命令退出码。定向 QA 复核见 `02-qa-report.md`（17/17，通过）。

## 4. 升级与回滚预案

### 4.1 升级

1. `pnpm install && pnpm build` 重建双产物。
2. 本地 profile 不能只硬链 `lib/`（profile 里的 `package.json` 版本不会变）：在 `~/.dsh/profiles/desktop` 执行 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"`，确认 `node_modules/dsh-auto-team/package.json` 版本为 `0.3.15`。
3. 重载宿主并刷新 GUI；常驻提示词在宿主加载/会话创建时固化，升级后需新开会话才使用新规则文案。

### 4.2 运行期止血 / 降级

- 本需求无独立运行期开关；如需立即回到旧行为，将 profile 重新安装为上一版 `0.3.14` 产物并重载宿主。
- 数据侧无需迁移：旧计划没有 `allocation` 字段，r88 代码按旧行为处理且不补写；新计划多出的 `allocation` / `allocationReason` 是附加 JSON 字段，旧版不读取（旧版读取新数据的回退路径未在真机验证，见 §5）。

### 4.3 代码回滚

1. 按 hunk 回退 r88 的源码改动：删除 `src/host/plan/allocation.ts`；恢复 `src/shared/types.ts`、`src/host/plan/plan.ts`、`src/host/tools.ts`、`src/host/prompt.ts`、`src/host/store.ts`、`src/host/bridge.ts`、`src/host/library.ts`、`src/client/viewmodel.ts`、`src/client/views/RunHeader.tsx`、`src/client/styles.ts` 中对应 hunk。**不要整文件 checkout**：同一工作树还含 r87 修复（`viewmodel.ts` 的 `stage.headWidth` 公式）与并行测试迁移，须保留。
2. 回退测试：`test/plan.test.ts`、`test/tools.test.ts` 恢复旧期望；删除 4 个 `test/r88-allocation*.test.ts`（或保留纯函数测试但移除对已删字段的断言）。
3. `pnpm build` 重建 `lib/index.js` 与 `lib/client.js`，按 §4.1 重新安装 profile 并重载宿主。
4. 文档回退：版本号改回 `0.3.14`，同步 `README.md` / `README.en.md` 版本、升级段与基线（2259 例），`AGENTS.md` §4 计数改回 2259、删除 §5 的 r88 条目，移除本说明与同任务夹下 r88 新增文档。
5. 回滚后复核：`pnpm typecheck && pnpm test`、双产物 import、`npm pack --dry-run`。

## 5. 未验证项 / 已知限制

- 未在真实 DSH 宿主界面用浏览器检查 `data-run-allocation` 徽标的像素、主题对比度与屏幕阅读器播报；只验证了快照、viewmodel 与转译后的 `RunHeader` 元素树。
- 未做真机 `auto_team_plan` 工具调用与调度验证：只验证了落盘、状态透出与 `maxConcurrent` 字段；solo 计划在真实宿主中实际只起一个成员由后续派发接线保证。
- 未验证旧版 `0.3.14` 代码读取含 `allocation` 字段的新计划的降级路径（按设计旧代码忽略未知字段）。
- QA 变异自检只在独立 QA 进程内临时注入并已按 sha256 还原，不在本次发布任务中重复。
