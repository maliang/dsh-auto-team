# r88 设计：计划分配模型（solo / team）

> 任务夹：`docs/teamflow/2026-12-22-r88-task-allocation/`
> 实现：`src/host/plan/allocation.ts`（新增）、`src/host/plan/plan.ts`、`src/shared/types.ts`
> 测试：`test/r88-allocation.test.ts`（41 例）

## 1. 背景与目标

一个 run 由队长拆出多张任务卡。过去计划只有一个 `maxConcurrent` 并发上限，没有记录「这个计划是一人串行完成，还是多人协作完成」：

- 面板/成员/后续校验无法区分 solo 与 team；
- solo 计划里也能追加其它角色的任务或把任务改成其它角色，造成「名义上一人、实际多角色」；
- solo 计划的 `maxConcurrent > 1` 没有意义，且如果以后派发逻辑按并发上限起人，会意外并行。

r88 给 `Plan` 增加**分配模式 `allocation`**与**理由 `allocationReason`**：

- `solo`：单 agent 串行，`maxConcurrent` 恒为 1，只能有一个角色；
- `team`：多 agent 协作，`maxConcurrent` 按既有规则生效（缺省 3，夹在 1..8）；
- 新计划缺省由任务自动推导；草稿可显式指定，显式优先（有下面两条硬约束与一个单卡特例）；
- **旧计划（没有 `allocation` 字段）完全保持原行为**：不校验角色、不强制并发、不补写字段。

本任务（t1）只做模型与计划构造层；面板/详情投影的同名字段定义已在 `src/shared/types.ts` 预留，由 t3 消费；旧测试的期望迁移由 t2/t5 负责。

## 2. 字段与契约

### 2.1 `src/shared/types.ts`

```ts
export type AllocationMode = 'solo' | 'team'
```

| 类型 | 新增字段 | 说明 |
|---|---|---|
| `Plan` | `allocation?: AllocationMode` | 本计划的分配模式；旧计划缺省（未记录） |
| `Plan` | `allocationReason?: string` | 人话理由；r88 起新计划必写且非空 |
| `PanelSnapshot` | `allocation?: AllocationMode` / `allocationReason?: string` | 留给 t3 投影的占位字段，缺省 = 未记录 |
| `RunDetailView` | `allocation?: AllocationMode` / `allocationReason?: string` | 同上，留给 t3 |

字段全部可选，旧快照/旧 run 反序列化不受影响；客户端不得把缺省值猜成 `solo`。

### 2.2 `src/host/plan/allocation.ts`（纯函数，零 IO）

唯一 import：`../../shared/types.ts`（type-only）与 `./scope.ts`（`conflictingScopes`、目录边界冲突判定）。

```ts
export interface AllocationTask {
  id?: string
  roleId?: string
  dependsOn?: readonly string[]
  writeScopes?: readonly string[]
}
export interface AllocationDecision { allocation: AllocationMode; reason: string }
export type SoloRoleCheck = { ok: true } | { ok: false; reason: string }

export function deriveAllocation(tasks: readonly AllocationTask[]): AllocationDecision
export function validateSoloRoles(tasks: readonly AllocationTask[], lockedRoleId?: string): SoloRoleCheck
```

不修改入参、不读时钟/环境、不抛异常（空数组、缺字段、未知依赖、依赖成环都安全返回）。

### 2.3 `src/host/plan/plan.ts`

- `PlanDraft` 增加 `allocation?: AllocationMode`；
- `buildPlan`：新计划**必写** `allocation` 与**非空** `allocationReason`；
- `extendPlan` / `revisePlan`：solo 计划下校验角色（见 §4）。

## 3. 推导规则 `deriveAllocation`

按顺序判定：

1. **≤1 张任务卡 → `solo`**。空计划/单卡没有并行对象，理由文案分别以「没有任务」/「只有 1 张任务卡」开头，均含「单 agent」「solo」。
2. **出现 ≥2 个不同角色（`roleId.trim()` 去重后）→ `team`**。理由：`涉及 N 个角色（…）：按 team 分配（多 agent 协作，可并行）`。
3. **全部任务都没有记录角色 → `solo`**（保守：无法确认同角色，不猜可并行）。
4. **同角色存在一对任务**同时满足以下三条，则 `team`，理由点名两个任务 id 与角色，含「互不依赖」「写域互不冲突」「多 agent 并行」：
   - **依赖互不可达**：沿 `dependsOn` 求双向传递闭包，i 不可达 j 且 j 不可达 i（共享上游/共享下游不算可达；直接或传递依赖、依赖成环都算可达；未知/重复依赖 id 被忽略）；
   - **双方写域非空**：`writeScopes` 逐项 `trim()` 后过滤空白，至少各有一项（写域为空不能证明可并行）；
   - **`conflictingScopes(left, right)` 为空**：路径相等或目录边界前缀算冲突（`src/host` 与 `src/host/plan/plan.ts` 冲突；`src/host` 与 `src/hostile.ts` 不冲突，由 `scope.ts` 既有实现判定）。
5. **其余 → `solo`**：同角色但所有组合都被依赖/写域冲突/空写域挡住。理由：`同一角色「…」的任务没有可并行的组合（任务间有依赖 / 写域冲突 / 写域为空）：按 solo 分配（单 agent 串行）`。

> 稳定文案约定（QA 可断言）：solo 理由至少含「单 agent」，team 理由至少含「多 agent」与「并行」。

## 4. 显式指定与计划生命周期

### 4.1 `buildPlan` 解析顺序（`resolveAllocation`）

| 输入 `draft.allocation` | 行为 |
|---|---|
| 非法值（运行时非 `solo`/`team`） | `{ok:false, reason: 'allocation 只能是 solo 或 team（收到「…」）'}`，不静默降级 |
| `'solo'` | 先 `validateSoloRoles(tasks)`：多角色 → `{ok:false}`，理由 `显式指定 solo 不可行：<单 agent…多角色：t1=dev、t2=qa>（要多人协作请改为 team）`；单角色 → `solo`，理由 `显式指定 solo：单 agent 串行完成，maxConcurrent 固定为 1` |
| `'team'` 且 ≤1 张卡 | 按 `solo` 落盘（即使传 team），理由 `仅 1 张任务卡，即使显式指定 team 也按 solo 分配（单 agent 串行），maxConcurrent 固定为 1`；`maxConcurrent` 强制 1 |
| `'team'` 且 ≥2 张卡 | 保留 `team`（即使推导会是 solo），理由 `显式指定 team：按 team 多 agent 并行协作，并发上限按 maxConcurrent 生效` |
| 缺省 | 用 `deriveAllocation` 的 `allocation` + `reason` |

并发上限：`allocation === 'solo'` 时**恒为 1**（忽略草稿的 `maxConcurrent`）；`team` 时沿用旧规则 `min(max(1, draft.maxConcurrent ?? DEFAULT_MAX_CONCURRENT), MAX_CONCURRENT_LIMIT)`（缺省 3，上限 8）。

### 4.2 `extendPlan`（追加任务）

- `plan.allocation !== 'solo'`（含 `team` 与**旧计划无字段**）→ 不做任何角色校验，行为不变；旧计划结果不补写 `allocation`；
- `plan.allocation === 'solo'` → 角色锁 = 计划既有任务的唯一角色（全无角色时锁为 undefined，仅要求追加后仍至多一种角色）。追加后的任务集合用 `validateSoloRoles(merged, lock)` 校验；失败整批拒绝（原子，不落盘），理由前缀 `这是 solo 计划，不能换角色或加入其它角色的任务：<单 agent…>（要多人协作请新开 team 计划）`；
- 追加同角色任务合法；重复指纹仍走既有 `skipped` 逻辑；`allocation` / `allocationReason` / `maxConcurrent` 保持不变。

### 4.3 `revisePlan`（修订同一需求）

- 角色锁取**修订前** `plan.tasks` 的唯一角色，所以「把任务全部换成另一个角色」也会被拒；
- 校验对象是修订后的完整任务集合 `nextTasks`（含更新、追加、作废后的结果）：
  - 拒绝改角色（`updated` 里的 `roleId` 变化）；
  - 拒绝追加其它角色的任务；
  - 可以改标题/验收/依赖/写域（角色不变）、追加同角色任务、作废任务、只改目标、调整 `maxConcurrent`（对 solo 无效）；
  - 失败整批原子拒绝，原计划对象不被原地修改；理由同上一条前缀；
- 修订 `maxConcurrent`：solo 计划恒写 1（无论输入是否传、传多少）；team 计划传了才夹到 1..8，没传保持原值；
- 旧计划无字段：不校验角色、`maxConcurrent` 完全走旧语义（未传保持原值，传了夹 1..8），不补写 `allocation*`。

## 5. 兼容性

- **旧计划数据**：`allocation` / `allocationReason` 可选；读取方缺省即「未记录」。`extendPlan` / `revisePlan` 对旧计划不启用角色锁、不强制 `maxConcurrent=1`、不新增字段（`JSON.stringify` 结果不出现 `allocation` 键）。
- **新计划**：`buildPlan` 无论显式还是推导都写齐两个字段；`allocation === 'solo'` 时 `maxConcurrent` 必为 1。
- **纯函数边界**：`allocation.ts` 只 import types/scope，无 fs/process/时钟/随机；测试含边界守卫。
- **写域**：`src/shared/types.ts` 的字段为 t3 预留，本轮不改 `PanelSnapshot`/`RunDetailView` 的生产/消费逻辑。
- **已知需迁移的旧测试**（t2/t5 负责，不属 t1 写域）：`test/plan.test.ts:60` 单任务 `buildPlan` 期望缺省 `maxConcurrent=3`；`test/tools.test.ts:442-452` 单任务 `auto_team_plan` 期望 6/2。新语义下这些新计划应为 1。

## 6. 分配示例

| 任务卡 | 显式 | 依赖 / 写域 | 结果 | 理由要点 |
|---|---|---|---|---|
| 只有 1 张 `dev` 卡 | 未指定 | — | `solo`，`maxConcurrent=1`（即使草稿写了 6） | 只有 1 张任务卡 … 单 agent |
| `dev` + `qa` 两张卡（可互相依赖） | 未指定 | `qa` 依赖 `dev` | `team`，`maxConcurrent` 按输入/缺省 3 | 2 个角色 … 多 agent 协作，可并行 |
| `dev` 两张卡，无依赖 | 未指定 | `t1: src/a.ts`，`t2: src/b.ts` | `team` | 角色「dev」的 t1 与 t2 互不依赖且写域互不冲突 … 多 agent 并行 |
| `dev` 两张卡，`t2` 依赖 `t1` | 未指定 | `src/a.ts`、`src/b.ts` | `solo`，`maxConcurrent=1` | 同一角色「dev」的任务没有可并行的组合 … 单 agent |
| `dev` 两张卡，无依赖但写域都是 `src/host` 内 | 未指定 | `src/host`、`src/host/plan/plan.ts` | `solo` | 同上（目录边界冲突） |
| `dev` 两张卡，无依赖但任一写域为空 | 未指定 | 一方无 `writeScopes` | `solo` | 同上（写域为空） |
| `dev` + `qa` 两张卡 | `solo` | — | `ok:false`，理由含 `solo`、`单 agent`、`dev`、`qa`、`t1`、`t2` | 显式指定 solo 不可行；要多人协作请改为 team |
| `dev` 两张可并行卡 | `solo` | `src/a.ts`、`src/b.ts`，草稿 `maxConcurrent=6` | `solo`，`maxConcurrent=1` | 显式 solo 优先于推导；单 agent 串行完成 |
| `dev` 两张串行卡（推导应为 solo） | `team` | `t2` 依赖 `t1`，`maxConcurrent=4` | `team`，`maxConcurrent=4` | 显式 team 优先；多 agent 并行协作 |
| 仅 1 张 `dev` 卡 | `team` | `maxConcurrent=6` | `solo`，`maxConcurrent=1` | 仅 1 张任务卡，即使显式指定 team 也按 solo 分配 |
| 旧计划（无字段）追加 `qa` 任务 | — | — | `ok:true`，不补写 `allocation` | 旧行为不变 |

## 7. 测试与验证

`test/r88-allocation.test.ts` 共 41 例，覆盖：

- `deriveAllocation`：空/单卡、多角色、同角色可并行、直接/反向/传递依赖、菱形（共享上游）与共享下游、依赖成环终止、未知/重复依赖、写域相等/目录嵌套冲突、目录前缀非冲突、空/空白写域、角色首尾空白、角色全缺省、3 卡中一对可并行、不修改入参；
- `validateSoloRoles`：空/单角色、多角色（含 `solo`/角色名/任务 id 文案）、`lockedRoleId` 换角色拒绝、不修改入参；
- 纯函数边界守卫：`allocation.ts` import 仅 types/scope、无 IO/时钟/随机；
- `buildPlan`：单卡推导 solo 且强制 1、显式/缺省 `maxConcurrent` 夹取、同角色可并行 team、依赖/冲突/空写域 solo、显式 solo 多角色拒绝、显式 solo 优先、显式 team 优先、单卡传 team 降级 solo 并说明、非法 `allocation` 拒绝；
- `extendPlan`：solo 只加同角色、拒其它角色（原计划零改动）、批量原子拒绝、重复指纹 skipped、team 加其它角色、旧计划可加其它角色且不补字段；
- `revisePlan`：solo 拒绝换角色、拒绝加其它角色且同批合法更新不落盘、可改/加同角色且 `maxConcurrent` 恒 1、仅改目标保持 1、作废任务、team 换/加角色与并发夹取、旧计划换/加角色 + `maxConcurrent` 旧语义 + 不原地改入参。

门禁命令（收尾实跑）：

```bash
pnpm typecheck && node --test test/r88-allocation.test.ts && test -s docs/teamflow/2026-12-22-r88-task-allocation/01-design.md
```

定向结果（t1 交付时）：`node --test test/r88-allocation.test.ts` → 41 tests / 41 pass / 0 fail；`pnpm typecheck` → 退出 0。

## 8. 未覆盖 / 未验证

- 面板/详情对 `allocation*` 的投影与展示属 t3，本轮未验证；
- 旧测试（`test/plan.test.ts`、`test/tools.test.ts`）的期望迁移属 t2/t5，本轮未改，全量 `pnpm test` 在迁移前可能因此存在已知红例；
- 真机宿主派发行为（solo 计划是否严格只起一人）由后续派发接线任务覆盖，本轮只保证计划数据与 maxConcurrent=1；
- `deriveAllocation` 对非法/循环依赖只保证终止与保守判 solo，不负责图合法性（由 `validateGraph` 负责拒绝）。
