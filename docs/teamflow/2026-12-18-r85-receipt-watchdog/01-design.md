# R85 五分钟回执巡检（receipt watchdog）设计

- 需求：r85 五分钟回执巡检（g1 架构师设计）
- 日期：2026-12-18
- 状态：待评审 → 实现
- 涉及文件：新增 `src/host/team/receipt-watchdog.ts`（纯逻辑）；修改 `src/host/index.ts`（接线 + 账本）；新增 `test/r85-receipt-watchdog.test.ts`。**不改** `watcher.ts` / `auto-receipt.ts` / `bridge.ts` / `dispatch.ts` / `src/shared/types.ts` / `store.ts` / 任何 client 文件；**不新增 setInterval**；**不新增持久化字段**。

---

## 0. 结论先行

1. **判定条件（纯函数）**：任务 `status === 'running'`、无 `evidence`、验收命令非空、有未退休绑定、团队与任务都未暂停，且「最后活动时间」距今 ≥ **5 分钟**，才视为「因回执状态未同步而卡住」。最后活动时间 = `max(progress.at, silentFinish.at, taskTimes.startedAt, binding.spawnedAt, revisedAt, lastResumeAt)`；**不依赖 `silentFinish` 是否存在**——这是 r85 相对 r41/r45 兜底的唯一判定扩展。
2. **周期**：不新增定时器。复用 `watcher.ts:876-885` 唯一 `setInterval(1500ms)` 的 `onDispatchTick`（`index.ts:836-844`），在 `scanAwaitingReceipts()` 之后调用 `sweepStuckReceipts()`；纯函数 `receiptWatchdogDue` 做 **5 分钟** 周期闸（`lastSweepAt === undefined` 立即巡检）。
3. **每任务节流**：`runId|taskId` 级 `taskLastAt`，同一任务两次 watchdog 触发至少间隔 **5 分钟**（即使 `attempts` 变化导致幂等键变化也拦）。
4. **幂等键与 in-flight**：键仍是唯一来源 `autoReceiptKeyOf({runId, task, calls})`（`src/host/team/auto-receipt.ts:38-46`）；`autoReceiptInflight: Set` 保持；`autoReceiptRan: Set` 改为 `autoReceiptAttempts: Map<key,{at,kicks}>`——快路径（idle 事件、silentFinish 扫描）仍「同一 key 只代跑一次」，watchdog 允许同一 key 在 **5 分钟** 冷却后再试（复用 `bridge.act('receipt')` 的 attempts 上限，attempts 耗尽由既有逻辑转 `failed`）。
5. **暂停**：团队暂停（`plan.status === 'paused'`）整 run 跳过；任务级暂停（`taskPauses[taskId]` 键存在）该任务跳过；均不写账本、不消耗冷却。
6. **重启**：账本全在内存，重启清零 → 首个 tick 立即巡检（`lastSweepAt === undefined`），既有静默任务最迟一个 tick 内被处理；最坏延迟 = 静默 5 分钟 + 周期 5 分钟 + 1.5s tick + 门禁执行时间 ≈ **10 分钟量级**。
7. **消息/日志**：不新增 `RunState.messages` 类型；成功走既有 `runAutoReceipt` 的 captain→user 消息（`宿主代跑门禁：exit N → …`），失败回退既有 `recordSilentFinish` 文案；仅在「本轮有触发」时打一条 `info` 巡检日志，异常打 `warn`，无候选时零日志。

---

## 1. 问题与现状证据

### 1.1 现状链路（均已核实）

| 位置 | 事实 |
|---|---|
| `src/host/team/watcher.ts:65-77` | `onDispatchTick` 钩在既有 1500ms tick 上；注释明确「**不新增 setInterval**（AC-20 定时器仍只有本文件一处）」 |
| `src/host/team/watcher.ts:876-885` | 全仓唯一 `setInterval`；`tick()` 有 `busy` 单飞守卫（`:684-685`） |
| `src/host/team/watcher.ts:690-696`、`:856-862` | 每次 tick **两次**调用 `onDispatchTick()`（开头一次、孤儿/自愈处理后一次） |
| `src/host/index.ts:836-844` | `onDispatchTick = async () => { try { await autoDispatcher.tick() } catch warn; await scanAwaitingReceipts() }` |
| `src/host/index.ts:454-527` | `scanAwaitingReceipts()` 只扫 `status==='running' && evidence===undefined && silentFinish!==undefined` 的任务（`:478-481`）；跳过 `plan.status === 'paused'`（`:484`）与 `taskPauses`（`:492`）；`progress.at > silentFinish.at` 跳过（`:487`） |
| `src/host/team/watcher.ts:191-200`、`:274-303` | `isSilentFinish` 只在 `memberStopped === true`（死成员）时成立 → 写 `silentFinish` + 一条 captain→user 消息；**alive 但不再推进的成员永远不写 `silentFinish`** |
| `src/host/team/watcher.ts:226-238` | 成员 alive 时**仅** `progress.at > silentFinish.at` 才清 `silentFinish`（「仅凭 alive 清掉会把真正的待回执抹掉」） |
| `src/host/team/silent-finish.ts:32-45` | `isSilentFinish` 要求 `memberStopped === true`、非退休绑定、running、无 evidence |
| `src/host/index.ts:334-343` | 内存账本：`autoReceiptInflight: Set<string>`、`autoReceiptRan: Set<string>`（不落盘；ran 注释：「同一 (run,task,轮次) 只代跑一次，失败不重复重试；attempts+1 开启新一轮」） |
| `src/host/index.ts:369-452` | `runAutoReceipt(job)`：调 `bridge.act(sessionId, {type:'receipt', taskId}, runId)`；`PAUSED` 拒绝时 `autoReceiptRan.delete(key)`（`:379`）；成功写 `autoReceipt` + captain→user 消息（`:403-424`）；否则回退 `recordSilentFinish`（`:437-446`）；`finally` 删 inflight（`:450`） |
| `src/host/index.ts:539-600` | `recordMemberIdle`：事件路径，同样用 `autoReceiptKeyOf` + `shouldAutoReceipt`，一次 key 一次代跑 |
| `src/host/team/auto-receipt.ts:9-11`、`:38-46`、`:48-64` | 纯逻辑；「真正跑门禁只经 `bridge.act('receipt')`」；`autoReceiptKeyOf = `${runId}|${task.id}|${attempts??0}|${revisedAt??0}|${calls??0}`` |
| `src/host/bridge.ts:2352-2369` | `preflightGate`：会话未启用 → `NOT_ENABLED`；`plan.status === 'paused'` → `PAUSED` |
| `src/host/bridge.ts:3394-3504` | `case 'receipt'`：任务暂停 → 拒 `BAD_REQUEST`（`:3405-3410`）；done/review → 拒绝；先置 `gate` 再 `enqueueGate(runGate)`；由 `applyReceipt` 管 `attempts`/`maxAttempts` |
| `src/host/team/dispatch.ts:1365-1440` | `applyReceipt`：`attempts+1`、超上限转 `failed`；rework 也 `+1` |
| `src/host/team/dispatch.ts:1801` | `REVIEW_CONVENE_COOLDOWN_MS = 5 * 60 * 1000` —— 验收召集冷却，**与回执巡检无关，不复用** |
| `src/host/index.ts:121` | 插件时钟 `const now = () => Date.now()` |
| `test/host-contract.test.ts:332-338` | 结构守卫：全仓 `setInterval` 只能出现一次且在 `src/host/team/watcher.ts` |

### 1.2 缺口

- 成员 **alive 但不再推进**（等待输入 / 宿主卡住 / 事件丢失后既没有 idle 事件也没有死成员）时：`silentFinish` 永不产生 → `scanAwaitingReceipts` 看不到；`isSilentFinish` 也不成立。任务永远 `running`，`attempts` 不增长，`maxAttempts` 永不生效。
- 现有 `autoReceiptRan` 语义是「同一 key 一次都不重试」，与「巡检需周期重试」冲突，必须调整账本模型（见 §1.3、§4）。

### 1.3 与既有架构的冲突与裁决

| 冲突 | 证据 | 裁决 | 迁移步骤 |
|---|---|---|---|
| 「不新增 setInterval」vs「每 5 分钟巡检」 | `watcher.ts:65-77`、`test/host-contract.test.ts:332-338` | 复用 1500ms tick + 纯函数周期闸，**不加定时器** | 无需迁移；结构守卫保持绿 |
| `autoReceiptRan` 一次即止 vs watchdog 周期重试 | `index.ts:339-343` 注释、`:501`、`:514-515`、`:560`、`:564-565` | `Set` → `Map<key,{at,kicks}>`；快路径判 `has(key)`（语义不变），watchdog 判 `now - at >= 5min` 冷却 | 同一提交内替换全部 5 处引用；`grep autoReceiptRan` 必须 0 命中 |
| 「真正跑门禁只经 bridge.act('receipt')」 | `auto-receipt.ts:9-11` | watchdog **只做触发**，不复制门禁/attempts 逻辑 | 无 |
| `scanAwaitingReceipts` 只认 `silentFinish` | `index.ts:478-481` | 不改它的候选集合（保持 r41/r45 语义）；新增独立 `sweepStuckReceipts`，共享 `runAutoReceipt` 与账本 | 无；快路径回归测试 r45/r70 必须全绿 |
| `REVIEW_CONVENE_COOLDOWN_MS` 也是 5 分钟 | `dispatch.ts:1801` | 不复用、不引用（语义不同，避免耦合 dispatch.ts） | 无 |
| 任务暂停时 `bridge.act('receipt')` 直接 `BAD_REQUEST`（不是 `PAUSED`） | `bridge.ts:3405-3410` | watchdog 在触发前判 `taskPauses` 跳过，不产生拒绝日志/回退消息 | 无 |

---

## 2. 模块边界表

| 模块 | 输入 | 输出 | 错误 | 谁调用 |
|---|---|---|---|---|
| `src/host/team/receipt-watchdog.ts`（新，纯） | `ReceiptWatchdogFacts`（已从 RunState 抽好的事实）+ `now` | `ReceiptWatchdogDecision` / 布尔 | 无（全函数，不抛、无 IO、无时钟） | `index.ts` 的 `sweepStuckReceipts`、单测 |
| `src/host/index.ts` `sweepStuckReceipts()` | `store.list()/load()`、`settings`、`now()`、`bridge.enabled` | 0..N 次 `void runAutoReceipt(...)` + 至多一条 info 日志 | 单 run 读取失败仅 warn 并继续；顶层 catch 不外抛 | watcher `onDispatchTick` |
| `src/host/index.ts` `claimAutoReceipt(job, trigger)` | `AutoReceiptJob`、`trigger` | `boolean`（是否已占位并启动） | 无 | `recordMemberIdle`、`scanAwaitingReceipts`、`sweepStuckReceipts` |
| `src/host/index.ts` `runAutoReceipt(job)`（既有，小改） | job | 任务状态推进 / 回退消息 | 内部 catch → `recordSilentFinish` + warn | 仅 `claimAutoReceipt` |
| `bridge.act('receipt')`（既有） | `{type:'receipt', taskId}` + runId | 门禁结果 / rejected | `PAUSED`、`NOT_ENABLED`、`NOT_FOUND`、`GATE_FAILED`、队列满 | `runAutoReceipt` |
| `watcher.ts`（不动） | — | 每 1500ms 调 `onDispatchTick` | 自身吞异常 | 宿主 |

---

## 3. 契约：`src/host/team/receipt-watchdog.ts`（纯模块）

### 3.1 常量

```ts
export const RECEIPT_WATCHDOG_PERIOD_MS = 5 * 60 * 1000      // 巡检周期
export const RECEIPT_WATCHDOG_QUIET_MS = 5 * 60 * 1000       // 无推进多久算「卡住」
export const RECEIPT_WATCHDOG_TASK_THROTTLE_MS = 5 * 60 * 1000 // 同一任务两次 watchdog 触发最小间隔
export const RECEIPT_WATCHDOG_KEY_COOLDOWN_MS = 5 * 60 * 1000  // 同一幂等键 watchdog 重试最小间隔
```

四个常量都等于 **5 分钟**，但含义不同、各自可独立调参；单测通过函数参数 `quietMs` / `periodMs` / `ms` 注入，**不 fake 全局时钟**。

### 3.2 类型

```ts
export interface ReceiptWatchdogFacts {
  enabled: boolean           // settings.autoReceipt !== false
  planPaused: boolean        // state.plan.status === 'paused'
  taskPaused: boolean        // state.taskPauses?.[task.id] !== undefined
  status: TaskStatus
  hasEvidence: boolean       // task.evidence !== undefined
  hasAcceptance: boolean     // task.acceptance.trim() !== ''
  hasBinding: boolean        // bindings.some(b => b.taskId === task.id && b.retired !== true)
  progressAt?: number        // state.progress?.[binding.memberId]?.at
  silentFinishAt?: number    // task.silentFinish?.at
  startedAt?: number         // state.taskTimes?.[task.id]?.startedAt
  spawnedAt?: number         // binding.spawnedAt
  revisedAt?: number         // task.revisedAt
  lastResumeAt?: number      // task.lastResumeAt
  now: number                // 调用方时钟（毫秒）
}

export type ReceiptWatchdogSkipReason =
  | 'NOT_ENABLED' | 'PLAN_PAUSED' | 'TASK_PAUSED' | 'NOT_RUNNING'
  | 'HAS_EVIDENCE' | 'NO_ACCEPTANCE' | 'NO_BINDING' | 'ACTIVE'

export interface ReceiptWatchdogDecision {
  candidate: boolean
  reason?: ReceiptWatchdogSkipReason   // candidate === true 时缺省
  lastActivityAt: number               // 0 表示没有任何时间戳
}
```

### 3.3 函数（共 5 个导出）

```ts
/** 周期闸：undefined（进程/插件刚启动）→ true；时钟回拨（now < lastSweepAt）→ true。 */
export function receiptWatchdogDue(lastSweepAt: number | undefined, now: number, periodMs?: number): boolean

/** 最后活动时间 = max(六个时间戳)，全缺省 → 0。 */
export function receiptWatchdogLastActivityAtOf(facts: ReceiptWatchdogFacts): number

/** 判定顺序固定：NOT_ENABLED → PLAN_PAUSED → TASK_PAUSED → NOT_RUNNING → HAS_EVIDENCE
 *  → NO_ACCEPTANCE → NO_BINDING → ACTIVE（now - lastActivityAt < quietMs）。
 *  candidate 当且仅当以上全部不成立，即 now - lastActivityAt >= quietMs。 */
export function receiptWatchdogCandidateOf(facts: ReceiptWatchdogFacts, quietMs?: number): ReceiptWatchdogDecision

/** 每任务节流：undefined → false；lastKickAt 与 now 差 < ms（或时钟回拨）→ true。 */
export function receiptWatchdogThrottled(lastKickAt: number | undefined, now: number, ms?: number): boolean

/** 同 key 冷却是否已过：undefined → true；now - attemptAt >= ms（时钟回拨 → false）。 */
export function receiptWatchdogCooldownElapsed(attemptAt: number | undefined, now: number, ms?: number): boolean
```

**调用示例（新人照此即可写出调用方）**：

```ts
const facts: ReceiptWatchdogFacts = {
  enabled: settings.autoReceipt !== false,
  planPaused: state.plan.status === 'paused',
  taskPaused: state.taskPauses?.[task.id] !== undefined,
  status: task.status,
  hasEvidence: task.evidence !== undefined,
  hasAcceptance: task.acceptance.trim() !== '',
  hasBinding: binding !== undefined,
  progressAt: binding ? state.progress?.[binding.memberId]?.at : undefined,
  silentFinishAt: task.silentFinish?.at,
  startedAt: state.taskTimes?.[task.id]?.startedAt,
  spawnedAt: binding?.spawnedAt,
  revisedAt: task.revisedAt,
  lastResumeAt: task.lastResumeAt,
  now: at,
}
const d = receiptWatchdogCandidateOf(facts)
// 例：{ candidate: false, reason: 'ACTIVE', lastActivityAt: 1790000000000 }
// 例：{ candidate: true, lastActivityAt: 1790000000000 }
```

### 3.4 业务不变量（数据自己守住）

- **单一真值**：任务是否该被代跑只看 RunState 事实 + `settings.autoReceipt`；账本只是内存里的「尝试记录」，不是第二真值，重启清零不影响正确性（最坏多跑一次，由 `bridge.act` 的 `gate`/`done`/`review` 状态与 `attempts` 兜底）。
- **幂等键唯一来源**：`autoReceiptKeyOf`（`auto-receipt.ts:38-46`）继续是唯一键推导；不新增第二种键格式。
- **不持久化新字段**：`RunState`/`PlanTask`/`MemberBinding`/settings 零改动。
- **时间**：全部为毫秒 epoch；「没有值」= `undefined`（`0` 只在 max 兜底出现）；不区分 0 与缺省之外不做本地化。
- **attempts 上限只由既有 `applyReceipt`/bridge 管**：watchdog 每次触发都是全新 `bridge.act('receipt')`，`attempts` 已到上限的任务在 `applyReceipt` 转 `failed` 后离开 `running`，自然不再被巡检。

---

## 4. 宿主侧接线（`src/host/index.ts`）

### 4.1 内存账本（全部在 `apply()` 闭包内，watcher 重建不丢，重启清零）

```ts
type AutoReceiptAttempt = { at: number; kicks: number }
const autoReceiptInflight = new Set<string>()                 // 既有
const autoReceiptAttempts = new Map<string, AutoReceiptAttempt>() // 原 autoReceiptRan: Set
const receiptWatchdogTaskLastAt = new Map<string, number>()   // key = `${runId}|${taskId}`
let receiptWatchdogLastSweepAt: number | undefined
```

- 原 `autoReceiptRan` 的 5 处引用全部替换为 `autoReceiptAttempts`：
  - `:339` 声明；`:379` `PAUSED` 拒绝时 `autoReceiptAttempts.delete(key)`；`:501` `scanAwaitingReceipts` 跳过 `inflight.has(key) || attempts.has(key)`；`:514-515` 记录；`:560` `inflight` 事实 = `inflight.has(key) || attempts.has(key)`；`:564-565` 记录。
- `kicks` 仅供日志/测试观测，不参与判定。

### 4.2 统一入口 `claimAutoReceipt`

```ts
type AutoReceiptTrigger = 'idle' | 'silent-finish' | 'watchdog'

function claimAutoReceipt(job: AutoReceiptJob, trigger: AutoReceiptTrigger): boolean {
  if (autoReceiptInflight.has(job.key)) return false
  if (trigger !== 'watchdog' && autoReceiptAttempts.has(job.key)) return false
  const taskKey = `${job.runId}|${job.taskId}`
  if (trigger === 'watchdog') {
    if (!receiptWatchdogCooldownElapsed(autoReceiptAttempts.get(job.key)?.at, job.at)) return false
    if (receiptWatchdogThrottled(receiptWatchdogTaskLastAt.get(taskKey), job.at)) return false
  }
  autoReceiptInflight.add(job.key)
  const prev = autoReceiptAttempts.get(job.key)
  autoReceiptAttempts.set(job.key, {
    at: job.at,
    kicks: trigger === 'watchdog' ? (prev?.kicks ?? 0) + 1 : (prev?.kicks ?? 0),
  })
  if (trigger === 'watchdog') receiptWatchdogTaskLastAt.set(taskKey, job.at)
  void runAutoReceipt(job)
  return true
}
```

- 三个调用方都先过各自的纯判定，再进 `claimAutoReceipt`；**只有它**写账本、**只有它**启动 `runAutoReceipt`。
- 快路径（`idle` / `silent-finish`）语义与今天完全一致：同一 key 只跑一次。
- `runAutoReceipt` 的 `PAUSED` 分支从 `autoReceiptRan.delete(key)` 改为 `autoReceiptAttempts.delete(key)`；其余不变（成功/失败/异常都保留条目 → watchdog 受 5 分钟冷却约束）。

### 4.3 `sweepStuckReceipts()`

```ts
async function sweepStuckReceipts(): Promise<void> {
  try {
    const at = now()
    if (!receiptWatchdogDue(receiptWatchdogLastSweepAt, at)) return
    const settings = loadSettings()          // 与 scanAwaitingReceipts 同源（index.ts:465-472）
    if (settings.autoReceipt === false) return // 关闭时不写 lastSweepAt，重新开启后首个 tick 即巡检
    receiptWatchdogLastSweepAt = at           // 先落，再扫：扫描失败也要等下一轮，避免每 tick 重试
    let kicked = 0, failed = 0
    for (const summary of store.list()) {
      if (summaryIsSettled(summary)) continue
      try {
        const state = store.load(summary.sessionId, summary.runId)
        if (!state || state.plan.status === 'paused') continue
        if (!bridge.enabled(state.plan.sessionId)) continue
        for (const task of state.plan.tasks) {
          const binding = state.bindings.find(b => b.taskId === task.id && b.retired !== true)
          const progress = binding ? state.progress?.[binding.memberId] : undefined
          const decision = receiptWatchdogCandidateOf({ /* 见 §3.3 示例 */ })
          if (!decision.candidate) continue
          const key = autoReceiptKeyOf({ runId: state.runId, task, calls: progress?.calls })
          if (claimAutoReceipt({ sessionId: state.plan.sessionId, runId: state.runId,
              taskId: task.id, memberId: binding!.memberId, memberName: binding!.name,
              at, key }, 'watchdog')) kicked++
        }
      } catch (err) { failed++ }
    }
    if (kicked > 0) ctx.logger?.info?.(`[auto-team] 回执巡检：重新触发回执 ${kicked} 个任务`)
    if (failed > 0) warn(ctx, `回执巡检：${failed} 个 run 读取失败（下一轮巡检重试）`)
  } catch (err) { warn(ctx, `回执巡检异常：${messageOf(err)}`) }
}
```

> 实现细节由成员落盘时定（例如 `summaryIsSettled` 的入参形状、`store.load` 的真实签名、`runId` 取 `state.runId` 还是 `summary.runId`——以 `index.ts:464-477` 的既有写法为准）；**不变的是**：候选/节流/冷却/账本全部经 §3 纯函数与 §4.2 `claimAutoReceipt`，扫描本身不含新的门禁逻辑。

### 4.4 接线（`index.ts:836-844`）

```ts
onDispatchTick: async () => {
  try { await autoDispatcher.tick() } catch (err) { warn(ctx, ...) }
  await scanAwaitingReceipts()
  await sweepStuckReceipts()
}
```

- watcher 每个 tick 调 `onDispatchTick` 两次（`:690-696`、`:856-862`）：第二次因 `receiptWatchdogDue` 为 false 直接返回；`busy` 守卫（`watcher.ts:684-685`）阻止 tick 重入。
- `sweepStuckReceipts` 自身不做 `await` 长活（`void runAutoReceipt`），不阻塞 tick；`store.list/load` 同步读，量级与 `scanAwaitingReceipts` 相同（同一 tick 多一次全量扫描，仅未终态 run）。
- `runAutoReceipt` 启动后是异步门禁；`bridge.enqueueGate` 全局串行（`bridge.ts:1267-1281`），并发 kick 由队列排队，队列满 → act 拒绝 → 回退 `silentFinish` + 5 分钟后重试。

---

## 5. 失败路径矩阵（先写失败，再写正常）

| 场景 | 系统停在哪 | 行为 | 恢复 |
|---|---|---|---|
| 非法输入：任务非 `running` / 有 `evidence` / 验收为空 / 无活动绑定 | 纯函数返回 `candidate:false` + reason | 不占账本、不调 act、无消息 | 无（空验收任务不进巡检，避免 r45 ⑦ 那种 GATE_FAILED 循环；有 evidence 仍 running 属另一类异常，不在本需求） |
| 团队暂停（`plan.status === 'paused'`） | sweep 在 run 级 `continue`；纯函数也有 `PLAN_PAUSED` | 不 kick、不写 `taskLastAt`、不占冷却；`lastSweepAt` 照常前进 | 恢复后下个 due 周期（≤5 分钟）巡检；`silentFinish` 快路径仍在下一 tick 立即补 |
| 任务暂停（`taskPauses[taskId]` 存在） | 纯函数 `TASK_PAUSED` | 跳过，不触发 `bridge.act`（否则会被 `BAD_REQUEST` 拒） | 任务继续后，下个 due 周期可被巡检（未被节流记账） |
| 会话被关闭（`bridge.enabled === false`） | sweep 在 run 级 `continue` | 不 kick | 重新启用后下个 due 周期 |
| `settings.autoReceipt === false` | sweep 提前 return，不写 `lastSweepAt` | 零动作（这是总开关） | 打开后首个 tick 立即巡检 |
| 门禁命令超时/长跑 | `runAutoReceipt` 的 `await act` 挂起；key 在 `autoReceiptInflight` | 期间同 key 的任何触发被 inflight 拦；下个周期 due 时因 inflight 仍不重复 | 门禁结束（或宿主超时）后 `finally` 删 inflight；失败回退 `silentFinish`，attempts 保留 → 5 分钟冷却后再试 |
| 并发触发（idle 事件 + silentFinish 扫描 + watchdog 同刻） | 单线程 JS：`claimAutoReceipt` 同步先占位再启动 | 只有第一个成功；其余 `inflight.has(key)` 返回 false | 正常结束释放 |
| 门禁期间任务被取消/完成/暂停（r70 竞态） | 既有 `bridge.act('receipt')` 状态机（done/review 拒绝、rework 计数）+ `applyReceipt` | watchdog 无额外动作，不重复跑门禁；回执落盘前会重新 load 状态（`index.ts:369-452`） | 既有逻辑 |
| 门禁队列满（`GATE_QUEUE_LIMIT`） | `act` 返回 rejected | `runAutoReceipt` 走回退：`recordSilentFinish`（幂等消息一次）+ warn；attempts 保留 | 5 分钟冷却后再试（或 `silentFinish` 快路径？快路径对同 key 只一次，故由 watchdog 重试） |
| `store.list()` / 单 run `store.load()` 抛错 | `sweepStuckReceipts` 的 per-run try/catch 或顶层 catch | 其他 run 继续；`lastSweepAt` 已前进 → 下一轮 5 分钟后重试；warn 一条 | 自动 |
| `runAutoReceipt` 内部异常 | 既有 catch → `recordSilentFinish` + warn | 任务留在 running + `silentFinish` 标记 | 5 分钟冷却后 watchdog 重试；attempts 上限最终转 failed |
| 重启（进程/插件重载） | 账本全清，`lastSweepAt === undefined` | 首个 tick 立即巡检；既有静默任务也会被处理 | 自动 |
| 时钟回拨（`now < last*`） | `due` 返回 true（重算），`throttled` 返回 true（保守不踢），`cooldownElapsed` 返回 false（保守不踢） | 最坏延迟到时钟追上 | 自动 |
| 旧数据没有任何时间戳 | `lastActivityAt = 0` → 立即候选 | 首个 tick 即被巡检 | 自动 |

**回退方案**：运行时总开关 `settings.autoReceipt = false` 立即停掉全部自动回执（含 watchdog）；代码回滚见 §11。

---

## 6. 周期、节流与延迟预算

| 参数 | 值 | 说明 |
|---|---|---|
| tick | 1500ms | 既有 `watcher.ts:876`，不改 |
| 巡检周期 `RECEIPT_WATCHDOG_PERIOD_MS` | 5 分钟 | `lastSweepAt` 在 `apply()` 闭包；watcher 因保存设置重建不重置；重启重置 → 首个 tick 立即巡检 |
| 静默阈值 `RECEIPT_WATCHDOG_QUIET_MS` | 5 分钟 | `now - lastActivityAt >= 5 分钟` 才候选（**含等号**，边界精确到毫秒） |
| 每任务节流 `RECEIPT_WATCHDOG_TASK_THROTTLE_MS` | 5 分钟 | `runId|taskId` 级；无论 key 是否变化都拦 |
| 同 key 冷却 `RECEIPT_WATCHDOG_KEY_COOLDOWN_MS` | 5 分钟 | 同 `autoReceiptKeyOf` 的 watchdog 重试最小间隔 |
| 最坏延迟（重启后首个 tick 且任务已静默） | ~5 分钟 + 1.5s | 重启立即巡检 |
| 最坏延迟（运行中） | ~10 分钟 + 1.5s + 门禁时长 | 静默 5 分钟 + 等下一个巡检点 5 分钟 |
| 单任务最坏尝试次数 | `settings.maxAttempts`（缺省由既有逻辑决定） | watchdog 不改上限；每次触发都是真实 `receipt`，`applyReceipt` 达上限转 `failed` |

> 取舍：把静默阈值与周期都设成 5 分钟，意味着「一个任务从最后推进到被重新触发」在 5–10 分钟之间；任务卡要求「每 5 分钟巡检」+「识别卡住的任务」，这个区间可接受且可独立调参。**不**用 1500ms tick 直接判静默，避免把正常思考中的任务误踢。

---

## 7. 暂停 / 任务暂停 / 终态 / 证据 的跳过口径

| 状态 | 判定 | 是否 kick | 证据 |
|---|---|---|---|
| 团队暂停 | `state.plan.status === 'paused'`（sweep 级 + 纯函数 `PLAN_PAUSED`） | 否 | `index.ts:484`（既有 scan 同口径）；`bridge.ts:2364-2368` 会拒 `PAUSED` |
| 任务暂停 | `state.taskPauses?.[task.id] !== undefined`（键存在即暂停，含暂停请求在飞） | 否 | `index.ts:492`（既有 scan 同口径）；`bridge.ts:3405-3410` 会拒 `BAD_REQUEST` |
| 任务 `status !== 'running'` | `NOT_RUNNING`（含 pending/ready/rework/gate/review/done/failed/blocked/cancelled/skipped） | 否 | 仅 running 需要代跑；rework 等由派发/验收链路推进 |
| `evidence` 已存在但 status 仍 running | `HAS_EVIDENCE` | 否 | 与 `shouldAutoReceipt` 的 `hasEvidence` 一致；属既有异常（`advanceStuckGates` 等其它机制），本需求不处理 |
| 验收命令为空/纯空白 | `NO_ACCEPTANCE` | 否 | 避免 r45 ⑦ 的 `GATE_FAILED` 回退循环；空验收属计划错误，应由人工/队长修 |
| 无未退休绑定 | `NO_BINDING` | 否 | 没有可代跑的成员上下文 |
| `autoReceipt` 设置关闭 | `NOT_ENABLED`（sweep 提前 return） | 否 | 总开关 |
| 成员已死但 `silentFinish` 缺失 | 不特殊处理；`progress.at`/`startedAt` 等过期 ≥5 分钟即候选 | 是 | 覆盖「事件丢失/重启前就 idle」 |
| 成员 alive 且 `progress.at` 在 5 分钟内 | `ACTIVE` | 否 | 正常干活不打扰 |
| 成员 alive 但 5 分钟无推进 | 候选 | 是 | r85 的核心场景 |

> 注：`lastResumeAt` 用于避免「任务刚恢复、成员还没开始推进」被立即踢；`revisedAt` 用于避免「刚改验收、新验收还没跑」被立即踢。二者都在 `RunState` 既有字段中（`src/shared/types.ts:167,186`）。

---

## 8. 重启、竞态与退化

1. **重启**：`autoReceiptInflight`、`autoReceiptAttempts`、`receiptWatchdogTaskLastAt`、`receiptWatchdogLastSweepAt` 全在闭包内，进程重启清零；`lastSweepAt === undefined` → 首个 tick 立即巡检，旧 `running` 静默任务最迟 1.5s 被 kick。不落盘、无迁移、无回填。
2. **插件重载/设置保存**：`startWatcher()` 会重建 watcher（`index.ts:809-853`），账本与 `lastSweepAt` 在 `apply()` 闭包，**不随 watcher 重建丢失**；新 watcher 首次 tick 时 `due` 按上次巡检时间判断，不会重复立即扫。
3. **单飞**：watcher `busy` 守卫防 tick 重入；`claimAutoReceipt` 的 inflight 防跨入口（事件/扫描/巡检）重复；`bridge` 自身对同任务 `receipt` 有状态机（gate/done/review）防重复门禁。
4. **竞态**：watchdog 与 idle 事件同刻 → 先到者占 inflight；watchdog 与 `scanAwaitingReceipts` 同 tick → 先执行 scan（`onDispatchTick` 顺序），watchdog 看到 inflight/attempts 跳过；任务在门禁执行期间被取消/完成 → 既有 `bridge.act` + `applyReceipt` 逻辑，watchdog 不直接写状态。
5. **退化（保守优先）**：
   - 时间戳全缺 → `lastActivityAt = 0` → 立即候选（旧数据能被救）。
   - 时钟回拨 → 巡检 due（重算）但节流/冷却不放行（不连踢）。
   - `store.list/load` 抛错 → 跳过该 run，不阻断其他 run；`lastSweepAt` 已前进避免每 tick 重试风暴。
   - `settings.autoReceipt` 读取失败 → 与 `scanAwaitingReceipts` 同口径（缺省视为开，`index.ts:465-472`）。
   - 多个 run 同时候选 → 全部 claim，门禁由 `enqueueGate` 全局串行排队，队列满走失败回退。

---

## 9. 消息与日志

- **不新增消息类型**、不改 `src/shared/types.ts`、不改 `silentFinishBodyOf` 文案（r41/r45 测试锁定）。
- 成功代跑：既有 `runAutoReceipt` 写 captain→user 消息 `任务 ${taskId}：${autoReceiptNoteOf({exitCode})}`（`index.ts:403-424`），内容为 `宿主代跑门禁：exit 0 → 已通过` / `宿主代跑门禁：exit N → 转返工` / `宿主代跑门禁未执行（CODE）：msg`；写 `task.autoReceipt = {at, exitCode}`。
- 失败回退：既有 `recordSilentFinish`（`watcher.ts:274-303`）写一次幂等消息（同任务已有 `silentFinish` 则不再写）。
- 巡检日志（新增，仅此一条 info）：
  - `ctx.logger?.info?.('[auto-team] 回执巡检：重新触发回执 ${kicked} 个任务')` —— 仅 `kicked > 0` 时。
  - `warn(ctx, '回执巡检：${failed} 个 run 读取失败（下一轮巡检重试）')` / `warn(ctx, '回执巡检异常：${msg}')`。
  - 无候选、未到周期、暂停跳过：**零日志**（避免 1.5s tick 刷屏）。
- 可观测性：`kicks` 计数只用于测试/日志，不落盘、不进快照。

---

## 10. 选型对比

| 候选 | 约束 | 结论 | 放弃原因 |
|---|---|---|---|
| A. 复用 1500ms tick + 纯函数 5 分钟周期闸（**采用**） | `test/host-contract.test.ts:332` 只许一处 setInterval；`watcher.ts:65-77` 明示 | 采用 | — |
| B. 在 `watcher.ts` 新增 `setInterval(5*60*1000)` | 违反结构守卫；watcher 需管理第二个 timer 的启动/停止 | 放弃 | 门禁必红；且与 busy/单飞语义重复 |
| C. 用 `setTimeout` 链 | 不在 `setInterval` 守卫内但属第二套调度 | 放弃 | 与 tick 同频竞争、生命周期管理更复杂；无收益 |
| D. 持久化 `lastSweepAt`/账本到 RunState | 需改 `types.ts`、`store.ts`、迁移/回填 | 放弃 | 重启后立即巡检即可，持久化无正确性收益，徒增 schema 变更 |
| E. watchdog 自己调 `runGate` 绕过 `bridge.act('receipt')` | 违反 `auto-receipt.ts:9-11` 单一门禁入口；重复 attempts/状态机逻辑 | 放弃 | 两套门禁逻辑必然漂移 |
| F. 把 watchdog 并进 `scanAwaitingReceipts` 扩大其候选集 | 会改变 r41/r45 快路径语义与既有测试期望（「只扫 silentFinish」） | 放弃 | 独立 `sweepStuckReceipts` + 共享 `runAutoReceipt` 更可测、可回滚 |
| G. 静态检测（eslint/arch 脚本）禁止新增 setInterval | 已有 `host-contract.test.ts` | 无需新增 | 既有守卫足够 |
| H. 外部依赖（cron 库/时间库） | 无依赖原则 | 放弃 | 5 分钟周期用现成 tick 即可 |

外部依赖：无新增；Node 22 既有；时钟只用 `Date.now()`（经 `now()`），测试可 monkeypatch。

---

## 11. 迁移、灰度与回滚

- **无 schema 迁移**：不新增持久化字段；旧 run 的 `RunState` 直接可读（`silentFinish` 缺省 = `undefined`）。
- **升级即生效**：新插件加载后首个 tick 即巡检；既有静默任务（无 `silentFinish` 但 ≥5 分钟无推进）会被重新触发。灰度可先设 `settings.autoReceipt = false`（总开关）验证无副作用后再打开。
- **兼容期**：快路径（idle 事件 / `scanAwaitingReceipts`）行为不变；`autoReceiptRan` → `autoReceiptAttempts` 是纯内存实现替换，无外部可见格式。
- **回滚**：
  1. 运行时：`settings.autoReceipt = false` 立即停掉全部自动回执（含 watchdog），无需重启（`scanAwaitingReceipts`/`recordMemberIdle`/`sweepStuckReceipts` 都读该设置）。
  2. 代码：revert `src/host/index.ts` 的接线与账本改动、删除 `src/host/team/receipt-watchdog.ts` 与 `test/r85-receipt-watchdog.test.ts`；`pnpm build` 重建 `lib/`；重启宿主。因无持久化字段，回滚后无数据残留问题。
- **版本**：当前 `package.json#version` 为 0.3.9（r84 尚未 bump）；r85 发布时按当时版本做 patch +1，由发布任务更新 `README.md`/`README.en.md`/`AGENTS.md` 验证基线；本设计不写死版本号。
- **升级注意**：`lib/` 必须入库并重建；宿主重载后新会话/旧会话均生效（watchdog 在 `apply()` 闭包，不依赖会话提示词）。

---

## 12. 验证命令与门禁

### 12.1 本设计任务门禁（必须实际执行并回报退出码）

```bash
test -f docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md && \
grep -q '5 分钟' docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md && \
grep -q 'silentFinish' docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md && \
grep -q '幂等' docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md && \
grep -q '暂停' docs/teamflow/2026-12-18-r85-receipt-watchdog/01-design.md
```

### 12.2 实现阶段门禁（交给成员执行）

```bash
pnpm typecheck
node --test test/r85-receipt-watchdog.test.ts
node --test test/r45-auto-receipt.test.ts test/r70-receipt-race.test.ts test/host-contract.test.ts
# 收尾只跑一次全量：
pnpm test 2>&1 | grep -E "^(not ok|ℹ (pass|fail|tests))"
pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run
# 结构自检：
test "$(grep -RIn --include='*.ts' 'setInterval(' src | wc -l | tr -d ' ')" = "1"   # 仍只有 watcher.ts 一处
test "$(grep -RIn 'autoReceiptRan' src test | wc -l | tr -d ' ')" = "0"              # 旧账本名清零
```

> 定向测试用 `node --test test/<file>.test.ts`，不要拿全量当探针。r45/r70 依赖真实 1.5s tick，属正常耗时；r85 集成用例通过把任务时间戳种在 `Date.now() - 6 分钟` 并在需要处桩 `Date.now` 推进时钟，**不 sleep 5 分钟**。

---

## 13. 测试矩阵

文件：`test/r85-receipt-watchdog.test.ts`（纯函数部分 + 真实 `apply()` 集成部分；集成 harness 仿 `test/r45-auto-receipt.test.ts`：假宿主 + 临时 HOME 真 RunsStore + 轮询等 tick）。集成测试时钟：`const realNow = Date.now; let clock = ...; Date.now = () => clock;` 并在 `finally` 还原（`index.ts:121` 的 `now()` 每次调用都取 `Date.now()`）。

### 13.1 纯函数（P）

| ID | 输入 | 期望 |
|---|---|---|
| P01 | `receiptWatchdogDue(undefined, t)`；`due(t0, t0+5min-1)`；`due(t0, t0+5min)`；`due(t0, t0-1)` | true；false；true；true |
| P02 | 全部满足、`lastActivityAt=t0`、`now=t0+5min-1` / `t0+5min` | `{candidate:false, reason:'ACTIVE'}` / `candidate:true` |
| P03 | 每个 skip reason 各一例：`NOT_ENABLED`、`PLAN_PAUSED`、`TASK_PAUSED`、`NOT_RUNNING`（pending/done/review/rework/gate/blocked/cancelled/skipped）、`HAS_EVIDENCE`、`NO_ACCEPTANCE`（`''` 与 `'   '`）、`NO_BINDING` | 各返回对应 reason 且 `candidate:false` |
| P04 | 六个时间戳分别单独置为最新且 `< 5 分钟` | 均 `ACTIVE`；`lastActivityAt` 等于该值 |
| P05 | 所有时间戳 `undefined` | `lastActivityAt:0`，`candidate:true` |
| P06 | `progress.at > silentFinish.at` 且 `now-progress.at < 5min`；再推进到 `>=5min` | 前者 `ACTIVE`，后者 `candidate:true` |
| P07 | `now < lastActivityAt`（时钟回拨） | `ACTIVE` |
| P08 | `receiptWatchdogThrottled(undefined, t)`；`(t0, t0+5min-1)`；`(t0, t0+5min)`；`(t0, t0-1)` | false；true；false；true |
| P09 | `receiptWatchdogCooldownElapsed(undefined, t)`；`(t0, t0+5min-1)`；`(t0, t0+5min)`；`(t0, t0-1)` | true；false；true；false |
| P10 | 同时满足多个 skip 条件 | 按固定优先级返回（`NOT_ENABLED` > `PLAN_PAUSED` > `TASK_PAUSED` > … > `ACTIVE`） |
| P11 | 四个常量导出值 | 均为 `300000` |
| P12 | `autoReceiptKeyOf` 仍随 `attempts/revisedAt/calls` 变化（回归，与 r45 断言一致） | 三字段任一变化键变化；同输入同键 |

### 13.2 集成（I，真实 `apply()`）

| ID | 场景 | 期望 |
|---|---|---|
| I01 | running、无 silentFinish、无 evidence、验收非空、绑定活、时间戳全为 `now - 6 分钟` | 一个 tick 内 `bridge.act('receipt')` 执行一次；任务 `done`、有 evidence、`autoReceipt.exitCode === 0`；captain→user 消息含 `宿主代跑门禁：exit 0 → 已通过` |
| I02 | `progress.at = now - 1 分钟`，其余旧 | 多 tick 后仍 running、act 0 次 |
| I03 | 先在 T0 让 sweep 跑过一次（无候选），再放入静默任务；`Date.now` 前进 `< 5 分钟` 等 2 个 tick；再前进到 T0+5min | 前者不触发；后者触发一次（周期闸） |
| I04 | watchdog 触发一次失败后（如门禁命令失败/act 抛错），在 5 分钟内推进时钟并保持任务可候选；到 5 分钟后 | 冷却内不再 act；冷却后恰好再 act 一次；每任务节流：即使 `attempts` 变化换了 key，`<5 分钟` 内也不触发 |
| I05 | 门禁命令 `sleep 2`（>1 个 tick），期间静默任务保持候选 | act 只被调用一次（inflight 拦）；gate 只执行一次 |
| I06 | 快路径（idle 事件）触发一次 `receipt` 被拒（如空验收/队列满）后，时钟推进 5 分钟、无新推进 | watchdog 冷却后重试一次（act 计数 2）；再 5 分钟内不触发 |
| I07 | 团队暂停时发 idle 事件 → `bridge.act` 返回 `PAUSED` → 账本键被清；恢复团队后到 due 周期 | 恢复后可立即再次被 claim（`attempts` 无 key 或已删），不被冷却挡；不产生每 tick 重试风暴 |
| I08 | `plan.status = 'paused'`，静默任务 ≥5 分钟 | sweep 不 kick（act 0）；恢复后到 due 周期触发一次 |
| I09 | `taskPauses[t1]` 存在，静默任务 ≥5 分钟 | 不 kick、无 BAD_REQUEST 日志/回退消息；移除暂停后到 due 周期触发一次 |
| I10 | `settings.autoReceipt = false` | 任何 tick 都不 kick、不写 `lastSweepAt`；改为 true 后首个 tick 立即巡检 |
| I11 | 已终态 run（done/failed/cancelled…）含旧 running 任务 | 不被 load / 不触发 |
| I12 | running + 有 evidence | 不触发 |
| I13 | running + `acceptance: '  '` | 不触发、不产生 GATE_FAILED 回退循环 |
| I14 | running 但绑定全部 retired / 无绑定 | 不触发 |
| I15 | 验收 exit 3：attempts 0→1、status `rework`、`autoReceipt.exitCode===3`、消息含 `宿主代跑门禁：exit 3 → 转返工`；新轮成员再次推进后静默 ≥5 分钟（新 key）→ 再触发；`maxAttempts=1` 时最终 `failed`，之后不再触发 | 如述；`failed` 后巡检不再 claim |
| I16 | 重新 `apply()`（新实例）后首个 tick；以及保存设置触发 `startWatcher()` 重建 | 新实例：立即巡检旧静默任务；重建 watcher：`lastSweepAt`/attempts 保留，不重复立即扫 |
| I17 | 门禁执行期间任务被取消/完成（r70 风格） | 不出现第二次 gate；无额外 watchdog 写入 |
| I18 | `bridge.act` 抛错（或 gate 命令异常） | `recordSilentFinish` 回退消息恰一条 + warn；5 分钟冷却内不重复回退；冷却后重试 |
| I19 | 两个 run，其中一个 `store.load` 抛错 | 另一个 run 仍被巡检并触发；warn 一条；watcher 不崩 |
| I20 | 同一 tick 内 `onDispatchTick` 被调两次（watcher 早/晚各一次） | 只巡检一次（`due` 第二次为 false；通过日志/act 计数断言） |
| I21 | 有 kick 时 `ctx.logger.info` 恰一条且含触发数；无 kick 时无 info | 如述 |
| I22 | 回归：r45 全绿（尤其 ⑤ 连续两次 idle 只跑一次门禁）、r70 全绿、`host-contract.test.ts:332` 绿 | 全绿 |

> 若某个集成场景在现有假宿主上不可构造（如 I19 的 `store.load` 抛错），实现方可退化为纯函数/单元级替身并在测试注释写明「不可黑盒构造，改测 X」，但 I01–I10、I15、I16 必须黑盒通过。

---

## 14. 变异自检清单（改回错误实现会变红）

实现完成后逐条临时注入错误、跑定向测试确认**变红**，再 `git checkout` 还原（记录 sha256 前后一致）：

| # | 注入的错误实现 | 应判红的用例 |
|---|---|---|
| M1 | `receiptWatchdogDue` 恒返回 `true`（去掉周期闸） | P01、I03 |
| M2 | `receiptWatchdogCandidateOf` 去掉 quiet 阈值（静默条件恒真） | P02、I02 |
| M3 | 删掉 `TASK_PAUSED` 分支 | P03、I09 |
| M4 | 删掉 `PLAN_PAUSED` 分支 / sweep 里删 `plan.status === 'paused'` 判断 | P03、I08 |
| M5 | 删掉 `autoReceiptInflight` 检查 | I05（act 计数变 2） |
| M6 | 删掉 watchdog 的 key 冷却检查 | P09、I04 |
| M7 | 把 `autoReceiptKeyOf` 改回只含 `attempts`（丢 `revisedAt`/`calls`） | P12 及 r45 既有断言 |
| M8 | 新增第二个 `setInterval` 做巡检 | `test/host-contract.test.ts:332` |
| M9 | 静默比较 `<` 改为 `<=` 或去掉等号 | P02（边界） |
| M10 | 快路径也改用 watchdog 冷却（同一 key 允许快路径重试） | r45 ⑤ / I06 快路径只一次 |
| M11 | watchdog 不写 `taskLastAt`（去掉每任务节流） | I04 |
| M12 | `PAUSED` 拒绝时不清 `autoReceiptAttempts` | I07 |

---

## 15. 实现拆分建议（给队长/成员）

- 任务 A（dev，纯逻辑）：新增 `src/host/team/receipt-watchdog.ts`（§3 全部）+ P01–P12 单测；写域 `src/host/team/receipt-watchdog.ts`、`test/r85-receipt-watchdog.test.ts`。
- 任务 B（dev，依赖 A）：`src/host/index.ts` 账本替换 + `claimAutoReceipt` + `sweepStuckReceipts` + `onDispatchTick` 接线 + I01–I22 集成测试；写域 `src/host/index.ts`、`test/r85-receipt-watchdog.test.ts`（同一文件由 B 补集成段；若并行则拆 `test/r85-receipt-watchdog-pure.test.ts` / `-integration.test.ts` 避免写域冲突）。
- 任务 C（QA，依赖 B）：独立验收 + §14 变异自检 + r45/r70/host-contract 回归 + `pnpm test` 全量一次 + build/import/pack。
- 不修改：`watcher.ts`、`auto-receipt.ts`、`bridge.ts`、`dispatch.ts`、`src/shared/types.ts`、`store.ts`、`client/**`。

## 16. 明确不做（范围外）

- 不处理「running 且已有 evidence」的异常（`HAS_EVIDENCE` 跳过）。
- 不处理 `status === 'gate'` 但无 evidence 的进程崩溃残留（bridge 在跑门禁前置 `gate`；属既有 `advanceStuckGates` 之外的独立问题）。
- 不处理「任务暂停中但成员仍推进」的告警（`recordSilentFinish` 会跳过暂停任务；是否补消息不在本需求）。
- 不新增设置项（不提供周期/阈值 UI 配置；常量在代码中）。
- 不持久化巡检账本（重启即重来，可接受）。
- 不改变 `REVIEW_CONVENE_COOLDOWN_MS` / 验收召集逻辑。
