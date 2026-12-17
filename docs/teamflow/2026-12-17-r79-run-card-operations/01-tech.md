# r79 技术方案：选中哪张 run 卡，就能操作哪条 run

- 状态：待实施（架构师产出，实现交成员；本文件不改源码）
- 任务夹：`docs/teamflow/2026-12-17-r79-run-card-operations/`
- 范围：TasksTab 顶部 run 卡行的**可操作性**；不新增页面、不新增 HTTP 路由（路由数仍为 3，`test/host-contract.test.ts` 计数断言不动）。
- 文中行号是 r79 开工前工作树的证据，实施时以符号名为准（`grep -n`）。

## 0. 结论（一页速览）

1. **一条规则**：run 级动作的「目标 run」只有解析函数 `resolveActRun(sessionId, action, runId?)` 这一处决定；结果作为 `runId` 一路传到 `preflightGate` / `resolvePending` / `executeAction` / `executeActionUnlocked` / `admissionOf`，执行体里**只允许**用 `stateOf(sessionId, runId)` 读取目标，禁止回到 `loadState(sessionId)`。
2. **动作分类是共享真值**：新增 `src/shared/run-scope.ts`，列出 18 个 run 级动作类型与 8 个会话级动作类型；host 目标解析与 client 附加 `runId` 都只引用它（同一份数据两条链路当场否决）。
3. **客户端真值**：store 新字段 `selectedRunId: string | null`（顶部卡选中；`null` = 跟随最新）。`refresh()` 与 `act()` 都以 `selectedRunId` 为目标读 `/snapshot?runId=`；因此「顶部选中的 run」==「快照 runId」==「屏幕上显示的 run」。**资料库历史 drill-in 是另一条只读入口**（`detailRunId` + `/library?runId=`），两者的判别仍是 TasksTab 的 `historyDrillIn`。
4. **安全不变量**：显式 `runId` 找不到/不属于本会话 → `NOT_FOUND`，绝不回落到最新 run；`action.runId` 与 body `runId` 都有且不等 → `BAD_REQUEST`；会话级动作一律忽略 body `runId`。
5. **pendingConfirmation**：确认/拒绝必须带顶部 `runId`（即 `pending.runId`），在目标 run 的 state 里核销，再以同一目标执行 `pending.action`；旧的无 runId 调用不再接受。
6. **RunDetailView 增可选 `paused?: boolean`**（host library 详情与 client `buildRunDetail` 两处 builder 同源投影 `plan.status === 'paused'`），RunHeader 的暂停态只看所选 run 自己的 `detail.paused`。

---

## 1. 现状证据与问题

| 证据（文件:行） | 现状 | r79 问题 |
|---|---|---|
| `src/client/tabs/TasksTab.tsx:94-98` | `historicalRunId = historyDrillIn ? requestedRunId : (selectedRunId !== '' && selectedRunId !== snapshot?.runId ? selectedRunId : null)` | 顶部选中但非 `snapshot.runId` 的 run 被当成「历史 run」 |
| `src/client/tabs/TasksTab.tsx:199, 280-290` | `onTaskAction`、`onTogglePause` 在 `historicalRunId !== null` 时为 `undefined`，`paused` 强制 `false` | 选中运行中的另一张卡后，任务行不能操作、暂停按钮消失 |
| `src/client/state.ts:203-229, 231-263` | `refresh()` 只取最新 run 的 `/snapshot`；`act()` 不加 `runId`，响应 `next.snapshot` 无条件覆盖 | 操作落到最新 run；选中 run 的详情靠 `openRun`（library 静态详情）刷新一次，无轮询 |
| `src/client/api.ts:230-238` | `act(sessionId, action)` 只发 `{sessionId, action}`；`snapshot(sessionId)` 不带 runId | 目标 run 无法指定 |
| `src/host/http.ts:36-44, 79-96` | GET `/snapshot` 丢 query `runId`；POST `/act` 只解 `{sessionId, action}`，不传 `runId` | 路由层没有把 runId 递进 bridge |
| `src/host/bridge.ts:2324-2341` `preflightGate` | 已按 `stateOf(sessionId, runId)` 判 PAUSED | 但 `runId` 从未被传进来 |
| `src/host/bridge.ts:2351-2376` `resolvePending` | `loadState(sessionId)`；`executeAction(sessionId, pending.action)` 不带 runId | 非最新 run 的确认弹窗在最新 run 上核销/执行 |
| `src/host/bridge.ts:2410-2458` `act/actUnlocked` | 2428 对**所有**动作校验 `runId` 存在；2434/2440/2443 丢弃 runId；2438 `loadState` | 会话级动作会被误判 NOT_FOUND；runId 到不了执行体 |
| `src/host/bridge.ts:2467-2513` `admissionOf` | 2471 `loadState(sessionId)`；2483 才比对 runId | 用最新 run 的准入结果 |
| `src/host/bridge.ts:2574-3476` `executeActionUnlocked` | 仅 message(3186)/receipt(3283)/reviewTask(3476) 用 `stateOf(sessionId, runId)`；pause(2596)、resumeTeam(2638-2639)、dispatch(2681/2685)、forceParallel、cancel(2766)、closeRun(2791)、setTaskRole、cancelTask、skipTask、pauseTask(3021-3022)、resumeTask、updateAcceptance、resume(3258-3259) 仍 `loadState(sessionId)` | 分支间目标不一致，同一动作可能读 A 写 B |
| `src/host/library.ts:261-284` | 详情只投影 `planStatus`，无 `paused` | 顶部选中 run 的头只读 `props.paused`（快照），来源与所选 run 可能不同 |
| `src/client/Panel.tsx:193, 208-219, 237-238` | `paused = snapshot?.paused`；`pending = snapshot?.pendingConfirmation ?? view.detail?.pendingConfirmation`；`togglePause`、`resolvePending` 不带 runId | 弹窗可能来自与快照不同的 run；确认发回最新 run |
| `src/client/tabs/TasksTab.tsx:229-241` | 选顶部卡走 `openRun(runId)`（library 详情） | 选中态与「历史只读」状态共用一条数据通道（同一事实两个真值） |
| `src/client/LibraryPage.tsx:263-268` | `resumeMember` 发 `{type:'resume', memberId}` 不带 runId | 成员属于正在浏览的 run（`openRunId`），不带 runId 会落到最新 run |
| `src/host/tools.ts:894, 1084, 1163, 1247` | dispatch 把 runId 放在 `action.runId`；message/reviewTask/receipt 传第 3 参 | 工具入口必须继续走同一解析规则（回归测试锁定） |
| `src/host/bridge.ts:2114` `snapshot(sessionId, runId?)` | runId 找不到时 `stateOf` 返回 null，快照按空 state 拼装 | 直接暴露会「看起来正常但目标不存在」，必须由路由层显式 NOT_FOUND |

---

## 2. 模块边界（跨模块只走这组契约）

| 模块 | 输入 | 输出 | 错误 | 调用方 |
|---|---|---|---|---|
| `src/shared/run-scope.ts`（新） | `PanelAction['type']` | `isRunScopedAction(type)` / `RUN_SCOPED_ACTION_TYPES` / `RUN_ID_REQUIRED_TYPES` | 无（纯函数） | host bridge、http、tools；client state、viewmodel；测试 |
| `src/shared/types.ts` | — | `PanelAction`（不变）；`RunDetailView` 增 `paused?: boolean`；导出 `ActRequest` 形状注释 | — | 两端 |
| `src/host/http.ts` | HTTP `GET /snapshot?sessionId&runId?`、`POST /act {sessionId?, action, runId?}` | 原响应包装；错误 `{error:{code,message}}` | `BAD_REQUEST` / `NOT_FOUND` / 既有错误码 | client `api.ts` |
| `src/host/bridge.ts` `resolveActRun`（新，模块内私有） | `sessionId, action, body.runId?` | `{ok:true, target: string \| undefined}`（`undefined` = 旧语义「最新 run」）或 `{ok:false, code, message}` | `BAD_REQUEST` / `NOT_FOUND` | 仅 `actUnlocked` / `executeActionUnlocked` 入口复用 |
| `bridge.snapshot(sessionId, runId?)` | runId 显式时 `stateOf` 必须非空 | `PanelSnapshot`（`snapshot.runId` = 目标 run） | runId 显式且 `stateOf===null` → 抛 `BridgeError('NOT_FOUND', runNotFoundText(runId))`（或返回 `{ok,error}` 判别式，二选一，由实现者定；http 映射为 404 + 既有错误包装） | http GET、`reject/accept` |
| `bridge.act(sessionId, action, runId?, caller?)` | 解析后的目标 | 原 `ActResult` | 同上 | http POST、tools、watcher |
| client `api.ts` | `snapshot(sessionId, runId?)`、`act(sessionId, action, runId?)` | 原 `Result` 包装 | 透传 `{error}` | store |
| client `state.ts` store | 动作 + 可选 runId；`selectRun(runId)` | `view.selectedRunId`、`view.snapshot`（所选 run） | `error` 字段（不改） | Panel / TasksTab / SettingsPage / LibraryPage |
| `TasksTab` | `selectedRunId`、`detailRunId`、`snapshot`、`detail`、`act(action, runId?)`、`selectRun` | 视图模型 | — | Panel |

---

## 3. 宿主侧契约

### 3.1 动作分类单一真值

`src/shared/run-scope.ts`（新文件，纯函数，无 import 宿主）：

```ts
import type { PanelAction } from './types.ts'

// 18 个：目标是一个 run
export const RUN_SCOPED_ACTION_TYPES = [
  'pause', 'resumeTeam', 'dispatch', 'cancel', 'closeRun',
  'setTaskRole', 'cancelTask', 'skipTask', 'pauseTask', 'resumeTask',
  'updateAcceptance', 'message', 'resume', 'receipt', 'reviewTask',
  'confirmPending', 'rejectPending', 'forceParallel',
] as const

// 8 个：会话/全局配置，body.runId 一律忽略
export const SESSION_ACTION_TYPES = [
  'toggle', 'saveRole', 'deleteRole', 'restoreDefaultRoles',
  'saveSettings', 'saveMemory', 'deleteMemory', 'curateMemory',
] as const

// confirm/reject 的目标只能由 body.runId 给出（action 自身没有 runId 字段），必须显式
export const RUN_ID_REQUIRED_TYPES = ['confirmPending', 'rejectPending'] as const

export function isRunScopedAction(type: PanelAction['type']): boolean
export const requiresExplicitRunId: (type: PanelAction['type']) => boolean
```

- 两个集合必须互斥且并集 == `PanelAction['type']`（测试：枚举 `PanelAction` 全部 type 字面量逐一对账，加新动作忘了分类即红）。
- 宿主 `bridge.ts`、`http.ts`、`tools.ts` 与客户端 `state.ts` **都**只从本文件取分类，不得各自手写字符串数组。
- 客户端 props 类型 `ClientAct = (action: ClientAction, runId?: string) => Promise<unknown>`（兼容现有 `(action) => ...` 调用）。

### 3.2 HTTP 契约

**GET `/api/auto-team/snapshot?sessionId=<s>&runId=<r>`**

- `runId` 可选。缺省 = 现有「该会话最新 run」语义（旧调用零变化）。
- `runId` 显式时：`stateOf(sessionId, runId)` 为空 → **错误** `{ error: { code: 'NOT_FOUND', message: '找不到运行 <r>（会话里没有这个 run）' } }`，HTTP 状态 404；**绝不**回落到最新 run 或返回空 state 的正常快照。
- 成功响应结构不变；`snapshot.runId` = 目标 run；`snapshot.runs` 仍是该会话全量 run 摘要（顶部行投影的数据源）。
- 其他会话的 runId → 同上（`stateOf` 已按 `state.plan.sessionId === sessionId` 过滤，`bridge.ts:782-786`）。

**POST `/api/auto-team/act`**

```ts
// 请求体
type ActRequest = {
  sessionId?: string
  action: PanelAction
  runId?: string        // r79 新增，可选
}
```

- `runId` 出现时必须是非空字符串（否则 `BAD_REQUEST`，消息 `runId 必须是非空字符串`）。
- 动作分类按 §3.1：
  - **会话级**：`runId` 完全忽略（不校验存在、不参与锁、不影响快照目标）。`saveMemory/deleteMemory/curateMemory` 的启用闸门仍按会话（`preflightGate` 现状）。
  - **run 级**：目标解析见 §3.3。
- 成功响应不变（`{data: {snapshot, rejected?, notices?}}` / `{data: PanelSnapshot}`，以现实现为准）。
- 新增错误码/文案：
  - `BAD_REQUEST`：`runId 必须是非空字符串`
  - `BAD_REQUEST`：`runId 与 action.runId 不一致`（body `runId` 与 `action.runId` 同时存在且不同）
  - `BAD_REQUEST`：`确认/拒绝必须指定 runId`（`confirmPending` / `rejectPending` 无任何目标）
  - `NOT_FOUND`：`runNotFoundText(runId)`（显式 runId 不存在或属于别的会话）
- 错误回执里附带的快照：运行类错误（PAUSED_BLOCKED 等）附**目标 run** 的快照（`reject(..., runId=target)`）；`NOT_FOUND` 的快照允许为 null，**不得**附其他 run 的快照来冒充目标。

### 3.3 目标解析（唯一入口）

在 `bridge.ts` 内新增一个模块私有函数，`actUnlocked` 与 `executeActionUnlocked` 入口共用：

```ts
type RunTarget =
  | { ok: true; target: string | undefined }   // undefined：旧调用，缺省走「最新 run」
  | { ok: false; code: 'BAD_REQUEST' | 'NOT_FOUND'; message: string }

function resolveActRun(sessionId: string, action: PanelAction, runId: string | undefined): RunTarget {
  // 1) 形状
  if (runId !== undefined && (typeof runId !== 'string' || runId.trim() === '')) {
    return bad('BAD_REQUEST', 'runId 必须是非空字符串')
  }
  // 2) 会话级：不看不校验
  if (!isRunScopedAction(action.type)) return { ok: true, target: undefined }

  const embedded = (action.type === 'dispatch' || action.type === 'closeRun') ? action.runId : undefined
  // 3) 两个来源同时给且不等 → 拒绝，不做优先级仲裁
  if (embedded !== undefined && runId !== undefined && embedded !== runId) {
    return bad('BAD_REQUEST', 'runId 与 action.runId 不一致')
  }
  // 4) 需要显式 runId 的确认类
  if (requiresExplicitRunId(action.type) && runId === undefined) {
    return bad('BAD_REQUEST', '确认/拒绝必须指定 runId')
  }
  const target = runId ?? embedded
  // 5) 缺省 = 旧语义（最新 run）；由下游原逻辑给出 NO_PLAN
  if (target === undefined) return { ok: true, target: undefined }
  // 6) 显式目标必须存在且属于本会话，否则 NOT_FOUND —— 不静默回落
  if (stateOf(sessionId, target) === null) return bad('NOT_FOUND', runNotFoundText(target))
  return { ok: true, target }
}
```

- `target === undefined` 只表示「调用方没给 runId」（旧客户端、旧测试）；此时执行体里 `stateOf(sessionId, undefined)` 等价于 `loadState(sessionId)`（`bridge.ts:782-786`），语义与 r78 完全一致。
- `target !== undefined` 后，执行体任何地方 `stateOf(sessionId, target) === null` 都只能报 `NOT_FOUND`（消息 `runNotFoundText(target)`），**禁止** `?? loadState(sessionId)`。
- 实现者可用 `actState(sessionId, target)` 一个小 helper 取代分支里的 `loadState`：`const state = target !== undefined ? stateOf(sessionId, target) : loadState(sessionId)`；`state === null` 时 `target !== undefined ? NOT_FOUND : 原 NO_PLAN/原文案`。

### 3.4 `act / actUnlocked / executeActionUnlocked` 改造点

`actUnlocked(sessionId, action, runId, caller)`（`bridge.ts:2421-2458`）新顺序：

```
r = resolveActRun(sessionId, action, runId)
if (!r.ok) return reject(r.code, r.message, sessionId, undefined, r.code === 'NOT_FOUND' ? undefined : runId)
target = r.target

if (action.type === 'confirmPending' || action.type === 'rejectPending')
  return resolvePending(sessionId, action, target)          // 必为 string（解析已保证）

const blocked = preflightGate(sessionId, action, target)    // PAUSED 按目标 run 判；CONFIG_ACTIONS 仍绕过启用闸门
if (blocked) return blocked

if (!isIrreversibleAction(action))
  return executeAction(sessionId, action, target, caller)   // 之前在这丢了 runId

const state = target !== undefined ? stateOf(sessionId, target)! : loadState(sessionId)!
// pendingFor(state, action, now()) 写回「目标 run 的 state」；saveState(sessionId, state) 只写这一份
// reject 回执携带 target
...
return executeAction(sessionId, action, target, caller)
```

要点：
- **删除** `2428` 对「所有动作」的 `if (runId !== undefined && stateOf === null)` 预检，替换为上面的解析（会话级不再被校验）。
- 三处 `executeAction(sessionId, action, ...)` 调用全部带上 `target`；`caller` 原样透传。
- 不可逆动作的 `CONFIRM_REQUIRED` 分支：`existing.pendingConfirmation` 取目标 run 的 state；`saveState` 写目标 run；`reject(..., runId=target)`。

`executeAction(sessionId, action, runId?, caller?)`（`bridge.ts:2542-2572`）：函数体不改语义；`lockKey = lockKeyOf(sessionId, action, runId)` 因 `runId` 现在已是解析后的 target，receipt 去重键 `${lockKey ?? session:${sessionId}}\0${taskId}` 自然按目标 run 隔离。

`executeActionUnlocked(sessionId, action, runId?, caller?)`（`bridge.ts:2574+`）：**每个 run 级分支**把 `loadState(sessionId)` 换成 `targetState = runId !== undefined ? stateOf(sessionId, runId) : loadState(sessionId)`，并用同一个 `runId` 回传 `saveState / accept / reject / 后续内部 act`。清单（行号为开工前快照，实施时按符号定位）：

| 分支 | 现存行 | 要改什么 |
|---|---|---|
| `pause` | 2596 | `loadState(sessionId)` → `targetState(...)`；缺失时 `runId!==undefined` 报 NOT_FOUND |
| `resumeTeam` | 2638-2639 | 同上 |
| `dispatch` | 2681, 2685 | `const state = loadState(sessionId)` → `targetState(...)`；`admissionOf(sessionId, action.runId)` → `admissionOf(sessionId, runId)`；`deps.dispatch(state)` 拿到的是目标 state |
| `forceParallel` | 2766-2850 区间 | 读/写目标 state；`forceParallel` 授权记录落在目标 run |
| `cancel` | 2766 附近 | 目标 state |
| `closeRun` | 2791 | 已用 `deps.store.load(action.runId)`；改为统一走 `targetState(sessionId, runId)`（body runId 与 action.runId 同值时等价，且冲突已被 3.3 拒绝） |
| `setTaskRole` | 其 case | 目标 state |
| `cancelTask` | 其 case | 目标 state |
| `skipTask` | 其 case | 目标 state |
| `pauseTask` | 3021-3022 | 目标 state |
| `resumeTask` | 其 case | 目标 state |
| `updateAcceptance` | 其 case | 目标 state |
| `message` | 3186 | 已是 `stateOf(sessionId, runId)`；仅确认 `runId` 已由入口解析并透传 |
| `receipt` | 3283 | 同上 |
| `reviewTask` | 3476 | 同上；缺 state 时 `runId!==undefined` → NOT_FOUND |
| `resume`（成员） | 3258-3259 | `loadState` → `targetState` |

**禁改**：动作执行分支内部的条件（状态机、失败文案、幂等键、事件、通知）一律不动——只动「读哪个 run 的 state」。

### 3.5 pendingConfirmation

`resolvePending(sessionId, action, runId)`（`bridge.ts:2351-2376`）改为：

```ts
function resolvePending(sessionId: string, action: ConfirmPendingAction | RejectPendingAction, runId: string) {
  const state = stateOf(sessionId, runId)
  if (state === null) return reject('NOT_FOUND', runNotFoundText(runId), sessionId, undefined, undefined)
  const pending = state.pendingConfirmation
  if (pending === undefined || pending.id !== action.pendingId || pending.runId !== runId) {
    return reject('NOT_FOUND', '该确认已失效（可能已被处理或属于其他 run）', sessionId, undefined, runId)
  }
  state.pendingConfirmation = undefined
  saveState(sessionId, state)
  if (action.type === 'rejectPending') return accept(sessionId, [/* 原拒绝通知 */], runId)
  return executeAction(sessionId, pending.action, runId, 'pending')
}
```

- 核销、执行 `pending.action`、回执快照三处都用同一个 `runId`。
- 若 `pending.action` 自身带 `runId`（如 `dispatch`），今天 `pendingFor` 记录的 `runId` 就是 `pending.runId`，解析时「body 相等」不冲突；若不等（脏数据）→ 走 3.3 的 `BAD_REQUEST`，不执行。
- 客户端：`Panel.tsx:237-238` 的 pending 单一来源改为 `snapshot?.pendingConfirmation ?? null`（快照现在就是所选 run 的）；`resolvePending(action, pendingId)` 调 `act({type, pendingId}, pending.runId)`（`Panel.tsx:222-235`）。
- 旧调用（`test/bridge.test.ts`、`test/gate-cwd.test.ts`、`test/r72-promote-integration.test.ts`、`test/confirm.test.ts`、`test/client-contract.test.ts`、`test/r72-gc-integration.test.ts`、`test/r77-run-card-selection.test.ts` 等处的 `confirmPending/rejectPending`）需补 `runId = 当时 pending 所属 run`（通常是 `store.latest(sessionId).plan.runId`）；并新增「无 runId → BAD_REQUEST，不核销」用例。

### 3.6 锁、准入、preflight 与 runId

- **`lockKeyOf(sessionId, action, runId?)`**（`bridge.ts:2385-2390`）：会话级动作的锁语义**保持现状**。run 级动作锁键优先级 = body `runId` > `action.runId` > `loadState(sessionId)?.plan.runId ?? null`。因为 `act()` 的锁键是解析前算的、body `runId` 已在手，能锁到正确 run；嵌入 runId 的 `closeRun/dispatch` 也同样。`resolvePending` 的确认动作由 Panel 带 `runId` → 锁 key 是 pending 所属 run（此前没有 runId 会锁到最新 run，与目标 run 不一致 = 并发漏洞）。
- **`preflightGate(sessionId, action, runId?)`**（`bridge.ts:2324-2341`）：签名不变；PAUSED 判断用 `stateOf(sessionId, runId)`（已是此实现）。调用方必须传解析后的 `target`：`actUnlocked` 两处（2434 直执行前 + 2581 executeActionUnlocked 内）都要拿 `target`/解析后的 `runId`，不允许把原始 body 参数「有就有、没有就没有」地传进第二个入口——`executeActionUnlocked` 入口再做一次 `const targetRunId = isRunScopedAction(action.type) ? (runId ?? embeddedRunIdOf(action)) : undefined`，并对 `targetRunId !== undefined` 校验 `stateOf` 存在（找不到 → NOT_FOUND），再传给内部的 `preflightGate` 与所有分支。**解析只有 resolveActRun 一处；这里只是把已解析值归一化，不做第二套仲裁。**
- **`admissionOf(sessionId, runId?)`**（`bridge.ts:2467-2513`）：`const state = runId !== undefined ? stateOf(sessionId, runId) : loadState(sessionId)`；state 为空时 `runId !== undefined` → `{ok:false, code:'NOT_FOUND', message: runNotFoundText(runId)}`，否则原 `NO_PLAN`；删除「先拿最新 run 再比 runId」的写法。调用方：dispatch 分支（见上表）与 `precheckDispatch`（若其内部调 admissionOf，同样传 target）。
- **dispatch admission 与 runId 的配合**：两路入口。① 工具 `tools.ts:894`：`bridge.act(sessionId, {type:'dispatch', runId})` → `embedded = runId` → `target = runId` → 锁/闸门/准入/`deps.dispatch(state)` 全部针对它。② 宿主自动派发 watcher：内部直接调 `deps.dispatch(state)` 或 `act(sessionId, {type:'dispatch', runId}, runId)` 都可以，但 result 的 runId 必须一致；不得因为顶部选中而改变自动派发目标（watcher 自持 state，不经过 store）。

### 3.7 `RunDetailView.paused`（host detail 补齐）

- `src/shared/types.ts` `RunDetailView`（924-947）新增 `paused?: boolean`（可选以兼容旧夹具；新产出必填）。
- `src/host/library.ts:261-284` 的详情投影新增 `paused: state.plan.status === 'paused'`。
- 客户端 `src/client/viewmodel.ts` `buildRunDetail`（3883 附近）：来源是 `runDetail` 时取 `source.runDetail.paused === true`；来源是 `snapshot` 时取 `source.snapshot.paused === true`。这是同一约定字段在两个来源上的同源投影（都为 `plan.status === 'paused'`），不引入第三处推导。
- `TasksTab` 传给 RunHeader：`paused={!historyDrillIn && detail?.paused === true}`；`onTogglePause={!historyDrillIn && !closedRun ? props.onTogglePause : undefined}`（closed run 隐藏暂停切换，`RunHeader.tsx:48-61` 在 `onTogglePause` 缺省时不渲染按钮）。

---

## 4. 客户端设计

### 4.1 store 增量（`src/client/state.ts`）

新增字段（唯一真值）：

```ts
selectedRunId: string | null   // 顶部 run 卡选中的 run；null = 跟随最新（默认）
```

- 初始 `null`；`switchSession/新建` 时随其他字段一起重置。
- 新方法 `selectRun(runId: string | null)`：
  - 若 `view.detailRunId !== null`（历史 drill-in 打开中）→ 关闭 drill-in（`detail: undefined, detailRunId: null, detailError: undefined`），再设置 `selectedRunId`；
  - 若 `runId === (view.selectedRunId ?? view.snapshot?.runId ?? null)` → 置 `null`（回到最新，r77「再点当前卡 = 取消选中」语义保留）；
  - 否则 `selectedRunId = runId`；
  - 递增 `snapshotEpoch`（让在飞旧刷新作废）并 `schedule(0)` 立刻拉该 run 的快照；清 `detailCache`。
- 旧 `openRun(runId)` 的职责收窄为**资料库/历史 drill-in**（切到 `detailRunId=runId` 并读 `/library?runId=`），不再用于顶部卡。`closeRun()` 不变（关 drill-in 详情）。
- `TabProps` 新增 `selectedRunId: string | null`、`selectRun: (runId: string | null) => void`；`act` 类型变为 `(action: ClientAction, runId?: string) => Promise<unknown>`。

### 4.2 `refresh()`：快照跟随所选 run

```ts
async function refresh() {
  const sessionId = view.sessionId
  if (!sessionId) return
  const sel = view.selectedRunId
  const epoch = snapshotEpoch
  const result = await api.snapshot(sessionId, sel ?? undefined)   // GET .../snapshot?sessionId=..&runId=..
  if (view.sessionId !== sessionId || snapshotEpoch !== epoch || view.selectedRunId !== sel) return
  if (result.error !== undefined) {
    // 客户端 Result 的 error 是字符串（无 code）；选中的 run 不存在时探测一次最新快照来区分
    if (sel !== null) {
      const probe = await api.snapshot(sessionId)        // 不带 runId = 最新
      if (view.sessionId !== sessionId || snapshotEpoch !== epoch || view.selectedRunId !== sel) return
      if (probe.error === undefined && probe.data !== undefined) {
        // 带 runId 失败、不带 runId 成功 ⇒ 该 run 已不在本会话（被删/归档/别会话）→ 清选中、直接落最新
        snapshotEpoch += 1
        setView({ selectedRunId: null, snapshot: probe.data, error: undefined })
        return
      }
    }
    setView({ error: result.error })
    return
  }
  const data = result.data
  if (data === undefined) return
  // 选中 run 是否还在顶部候选里（单一投影函数 activeRunRowsOf）
  const rows = activeRunRowsOf({ snapshot: data, selectedRunId: sel })
  if (sel !== null && (rows === null || rows.selectedRunId !== sel)) {
    setView({ selectedRunId: null })     // 选中 run 完成/退出候选 → 回落默认（与 r77 语义一致）
    snapshotEpoch += 1
    schedule(0)
    return
  }
  setView({ snapshot: data })            // snapshot.runId === sel ?? latest
  // 历史 drill-in 详情仍在时，保持 detailRunId 不变（只读通道独立）
}
```

- 旧刷新在飞、切选中/切会话后返回：`snapshotEpoch` + `selectedRunId` 双比较拦截（倒灌防护，保留 r77 的 epoch 机制并扩展到选中切换）。
- `activeRunRowsOf` 的 `current` 语义此时是「快照 run（= 所选 run）」：`row.selected` 与 `selectedRunId` 恒等；`baseRows` 中 `row.runId !== snapshot.runId` 只是文案差异，不影响 `activeRunRowsOf` 的候选集（它用 `snapshot.runs` 的 ongoing 计数）。
- 轮询周期不变（旧 `schedule` 的刷新循环只需驱动 `refresh()`）。

### 4.3 `act()`：携带 runId、防倒灌

```ts
async function act(action: PanelAction, runId?: string): Promise<Result<ActResult>> {
  const sessionId = view.sessionId
  if (!sessionId) return { error: ... }               // 现状
  const embedded =
    action.type === 'closeRun' || action.type === 'dispatch' ? action.runId : undefined
  const explicit = runId ?? embedded
  // 目标选择规则（唯一一处）：
  //  1) 显式参数 runId
  //  2) action 自带 runId（closeRun/dispatch）
  //  3) run 级动作且都没给 → 当前所选 run（selectedRunId ?? snapshot.runId）
  //  4) 会话级动作 → 永不发送
  const sendRunId = isRunScopedAction(action.type)
    ? (explicit ?? view.selectedRunId ?? view.snapshot?.runId ?? undefined)
    : undefined
  const seq = ++actSeq
  const result = await api.act(sessionId, action, sendRunId)
  if (seq !== actSeq) return result                       // 既有防倒灌：旧动作响应不写 view
  if (result.error !== undefined) { setView({ error: result.error }); return result }
  const next = result.data
  libraryAt.clear(); detailCache.clear()
  const viewedRunId = view.selectedRunId ?? view.snapshot?.runId ?? null
  const nextRunId = next.snapshot?.runId ?? sendRunId ?? null
  if (view.snapshot?.runId !== undefined && nextRunId !== viewedRunId) {
    // 响应属于另一个 run（例：关闭残留卡 B 而屏幕停在 A；或用户中途切卡）→ 不覆盖当前视图
    snapshotEpoch += 1
    schedule(0)
    return result
  }
  if (next.snapshot !== undefined) {
    snapshotEpoch += 1
    setView({ snapshot: next.snapshot })                  // 该 run 的即时详情（含 paused/pending/runCounts）
  }
  if (view.detailRunId !== null) {
    // drill-in 只读详情不因别的 run 的动作改变；若刚操作的是它（理论上不可达），强制重读
    if (view.detailRunId === nextRunId) void openRun(view.detailRunId, { force: true })
  }
  schedule(0)
  return result
}
```

- **`api.ts`**：`snapshot(sessionId, runId?)` 在 query 追加 `&runId=<encoded>`（缺省不追加，字节级兼容旧调用）；`act(sessionId, action, runId?)` 请求体在 `runId !== undefined` 时加 `runId`，否则保持 `{sessionId, action}`（旧测试的 fetch 断言不回归）。
- **新高亮状态即刷新**：`act` 成功的 `next.snapshot` 就是目标 run 的详情；`refresh()` 下一拍继续拉 `selectedRunId` 的快照 → 选中 run 享有与最新 run 完全相同的轮询活性。不再需要「act 后 `openRun(selected)` 再靠 library」的二道刷新。库页/历史 drill-in 的 `openRun` 保留。
- **`snapshotEpoch` / `actSeq` 既有语义**：`actSeq` 只拦「旧动作响应」；`snapshotEpoch` 拦「旧轮询响应」，并在 selectRun/act 成功时递增。两个都不删、不放宽。

### 4.4 TasksTab 可操作性判定（`src/client/tabs/TasksTab.tsx:65-240`）

r77 的公式全部保留，语义只改一处：「顶部选中但非 snapshot.runId」不再进入历史分支（因为快照现在随选中走，正常情况下二者相等；不相等只可能来自瞬时不一致，处理为取快照 run）：

```ts
const snapshot = props.snapshot
// 历史 drill-in 的唯一判据（r77 公式，不改）
const requestedRunId =
  props.detailRunId !== null && props.detailRunId !== snapshot?.runId ? props.detailRunId : null
const runRows = activeRunRowsOf({ snapshot, selectedRunId: props.selectedRunId })
const rowIds = runRows?.rows.map((row) => row.runId) ?? []
const vanishedFromTop = requestedRunId !== null && !rowIds.includes(requestedRunId) &&
  previousRowIdsRef.current.includes(requestedRunId)
const historyDrillIn = requestedRunId !== null && !rowIds.includes(requestedRunId) && !vanishedFromTop
const selectedRunId = runRows?.selectedRunId ?? ''
const historicalRunId = historyDrillIn ? requestedRunId : null      // 只剩「历史 drill-in」一种只读
const viewedRunId = historyDrillIn ? requestedRunId : (snapshot?.runId ?? '')
const operable = !historyDrillIn && snapshot !== undefined          // 顶部选中（任意候选卡）皆可操作
const detail = historyDrillIn
  ? buildRunDetail({ snapshot, runDetail: props.detail }, requestedRunId)
  : buildRunDetail({ snapshot })
const stage = historyDrillIn ? stageOfDetail(detail) : stageOfSnapshot(..., snapshot.runCounts)
const planGoal = historyDrillIn ? (props.detail?.planGoal ?? '') : ...
const closedRun = isClosedRun(detail?.planStatus ?? snapshot?.planStatus ?? '')   // 现状口径
```

| 情形 | 顶部选中 | 内容来源 | `historyDrillIn` | 任务动作 | 暂停/继续 | RunHeader paused/stage | closedRun |
|---|---|---|---|---|---|---|---|
| 默认：最新 run | 快照 runId | snapshot → `buildRunDetail({snapshot})`，活轮询 | false | `onTaskAction` 可点，`act(action, viewedRunId)` | `onTogglePause` 可点；`paused = detail.paused` | 所选 run 自己的 snapshot/detail | 快照 planStatus |
| 顶部选中另一个进行中 run A（A ≠ 最新 B） | `selectedRunId=A`，store 拉 A 的快照 → `snapshot.runId=A` | 同上（A 自己的快照） | **false → 可操作** | 可点，`act(action, A)` | 可点，`paused=A.paused` | A 自己的字段 | A 的 planStatus |
| 资料库 / 历史页 drill-in H（不在顶部候选） | 顶部行仍显示 store.selectedRunId 对应项 | `props.detail`（library 只读详情） | **true → 只读** | `undefined`（不渲染按钮） | `undefined` + `paused=false` | 详情里的 H | 详情 planStatus |
| 选中的 run 完成（`vanishedFromTop=true`） | `activeRunRowsOf` 已回落，store 的 `refresh` 会清 `selectedRunId` | 回落到默认 run 的快照 | false | 可点（默认 run） | 跟随默认 run | 默认 run | — |
| 选中 run 已关闭（唯一最新的已结束 run） | 它在顶部唯一一行 | 自身快照 | false | 按钮仍显示；由宿主权威裁决（沿用最新已关闭 run 现状） | **隐藏**（`onTogglePause` 给 undefined） | `detail.paused=false` | true |

- 任务动作唯一出口 `runTaskAction`（185-197）：`void actFeedback(props.act, action, viewedRunId)`（第三参显式目标 run；`viewedRunId` 与 store 的 `selectedRunId ?? snapshot.runId` 相等，冲突不会发生）。
- `onTaskAction = historyDrillIn ? undefined : runTaskAction`；`onTogglePause = historyDrillIn || closedRun ? undefined : props.onTogglePause`；RunHeader 的 `paused = historyDrillIn ? false : detail?.paused === true`。
- 点顶部卡的新 `selectRun`（替换 229-241 的 openRun 分支）：`props.selectRun(runId)`；若点的是当前选中卡且当前刷新出错 → `props.refresh()`。**不再调用 `props.openRun`**。
- `RunSwitcher`（`src/client/views/RunSwitcher.tsx`）：view 传 `activeRunRowsOf({ snapshot, selectedRunId: props.selectedRunId })`；`onSelect={selectRun}`；残留卡 `residualAction`（`RunCloseAction`）不动，宿主按 `action.runId` 处理。
- `props.paused` / `props.pauseBusy`：Panel 传快照 paused（= 所选 run）；`pauseBusy` 记录**被点的 runId**（`pauseBusyRunId: string | null`，Panel 内），仅当 `snapshot.runId === pauseBusyRunId` 时按下 `pauseBusy=true`，避免切卡后新卡按钮被旧请求禁用。

### 4.5 Panel（`src/client/Panel.tsx:60-260`）

- `const paused = snapshot?.paused === true`（现在 snapshot 即所选 run）；`togglePause()`：
  ```ts
  const targetRunId = snapshot?.runId
  const feedback = await actFeedback(act, { type: paused ? 'resumeTeam' : 'pause' }, targetRunId)
  ```
  `targetRunId` 在请求发出时捕获；返回的 `feedback` 仍按现有逻辑提示；若中途切卡，store 的 runId 比对会丢弃写入。
- `resolvePending(action, pendingId)`：`const pending = snapshot?.pendingConfirmation ?? null`；`act({type: ..., pendingId}, pending.runId)`。
- `pending` 展示不再取 `view.detail?.pendingConfirmation`（历史 drill-in 只读，不弹操作框；顶部 run 的 pending 走 snapshot）。
- 传 TabProps：`selectedRunId: view.selectedRunId`、`selectRun: view.selectRun`、`act: (action, runId?) => view.act(action, runId)`。
- 其他 Panel 里的 `act` 调用点（grep 全集）：`Option.tsx:71 toggle`、`SettingsPage.tsx:153/182`、`MemoryTab.tsx:106 curateMemory` → 全是会话级，store 不会附加 runId；`LibraryPage.tsx:268 resume` → **需改**为带 `openRunId`（LibraryPage 自己持有的被浏览 run，`LibraryPage.tsx:355-361`；见 §4.6）。

### 4.6 其余调用点

| 文件:行 | 动作 | 目标 run 来源 |
|---|---|---|
| `RunCloseAction.tsx:70` | `closeRun` | 组件自带的 `runId`（在 `action.runId` 里，embedded 规则命中） |
| `LibraryPage.tsx:263-268` | `resume` 成员 | 显式 `openRunId`（正在浏览的 run），`actFeedback(view.act, {type:'resume', memberId}, openRunId)`；不得依赖 `selectedRunId` |
| `TasksTab.tsx:191` | 全部任务/任务卡动作（cancelTask/skipTask/pauseTask/resumeTask/updateAcceptance/reviewTask/message/receipt/setTaskRole 等） | 显式 `viewedRunId` |
| `Panel.tsx:214, 227` | pause/resumeTeam、confirmPending/rejectPending | `snapshot.runId`、`pending.runId` |
| `SettingsPage / MemoryTab / Option` | 会话级 | 不发送 runId（store 保证） |

### 4.7 竞态与防倒灌（保留并扩展既有机制）

1. **旧动作响应**：`actSeq` 仅最新动作可写 view（不变）。
2. **旧轮询响应**：`refresh` 进入时捕获 `(sessionId, selectedRunId, snapshotEpoch)`，三者任一变化即丢弃（新增 selectedRunId 比较；epoch 在 `selectRun`/`act` 成功时递增）。
3. **跨 run 动作响应**：`act` 返回的 `next.snapshot.runId` 与「当前屏上 run」不等 → 不写快照，只递增 epoch 并 `schedule(0)` 拉当前 run；仍把 `result` 返回给调用方做提示。
4. **切选中后台请求**：`selectRun(A)` 后立刻发起的旧 B 请求由 (2) 拦截；新 A 请求的快照 `snapshot.runId=A` 写入。
5. **选中失效**：refresh 结果里 `activeRunRowsOf(...).selectedRunId !== selectedRunId` → 清 `selectedRunId`、epoch++、重拉最新；或「带 runId 的 GET 失败、不带 runId 的 GET 成功」→ 清 `selectedRunId` 并直接写入最新快照（不把空计划显示成选中 A）。

---

## 5. 选型对比

| 方案 | 做法 | 结论 |
|---|---|---|
| **A（采用）** `GET /snapshot?runId=` + store `selectedRunId` 单一读通道 | 快照本身随选中 run；顶部选中即快照 run；历史 drill-in 走 library 详情只读 | ✅ 一个真值（所选 run）、一份详情 builder（`buildRunDetail`）、与最新 run 同一条轮询活性；客户端不拼详情；扩展点只有 query/body 可选参数，路由数不变 |
| B 保留「快照=最新」，另存 `viewedSnapshot`/`selectedDetail` | 需要两套快照、两套 epoch、两套轮询 | ❌「同一份数据两条链路」；`current` 徽标与 pending 会在两 run 间抖动；否决 |
| C 选中时只 `openRun` 读 library、不轮询 | 仅 act 成功后刷新一次 | ❌ 运行中 run A 处于选中时进度/暂停/pending 冻结；用户要求「可操作」，必须活；否决 |
| D 每个动作都由组件传 runId（store 不认识选中） | 组件各自拼 | ❌ 调用点漏一个就静默打到最新 run（`LibraryPage.resume` 即现成反例）；目标选择收敛到 store.act 一处 + host resolveActRun 一处 |

外部依赖：无新增依赖、无新路由。回退：见 §8。

---

## 6. 失败路径（先写失败）

| 失败 | 系统停在哪 | 表现 | 恢复 |
|---|---|---|---|
| `body.runId` 空串/非字符串 | http 解析后 bridge `resolveActRun` 形状校验 | `BAD_REQUEST: runId 必须是非空字符串`，无任何状态变更 | 调用方修正 |
| body.runId 与 `action.runId` 不等 | 同上，先于锁内执行 | `BAD_REQUEST: runId 与 action.runId 不一致`，不执行、不生成确认 | 调用方只给一处 |
| 显式 runId 不存在/属别会话 | `resolveActRun` 第 6 步（`stateOf===null`） | `NOT_FOUND: 找不到运行 <id>（会话里没有这个 run）`，绝不落到最新 run；快照 null | 调用方刷新顶部行；客户端清除选中回落最新（4.2） |
| 旧调用不带 runId（非确认类） | `target=undefined` | 与 r78 完全相同的「最新 run」语义（含 NO_PLAN） | 兼容路径不动 |
| confirm/reject 无 runId | `resolveActRun` 第 4 步 | `BAD_REQUEST: 确认/拒绝必须指定 runId`，pending 原样保留（不核销） | 客户端传 `pending.runId` |
| pending 不存在/已核销/属于别的 run | `resolvePending` | `NOT_FOUND`，无写入 | 客户端等下一拍快照 |
| 目标 run 被 PAUSED | `preflightGate(sessionId, action, target)` | 原 `PAUSED_BLOCKED`，快照是目标 run 的 | 恢复目标 run |
| GET `/snapshot?runId=A` 时 A 已被删 | `bridge.snapshot` 显式 NOT_FOUND → http 404 | store 的 `Result.error` 为非空 → 探测一次不带 runId 的最新快照；成功则清 `selectedRunId` 并写入最新快照 | 自动 |
| A 完成退出顶部候选 | refresh 后 `activeRunRowsOf` 返回的 selected ≠ A | store 清 `selectedRunId`，重拉最新 | 自动（同 r77） |
| 并发：用户在 act 飞行中切卡 | 请求已带发出时 runId（不重定向） | 响应 `snapshot.runId` ≠ 当前屏上 run → 丢弃写入；动作本身落在调用时的那个 run（幂等由宿主锁保证） | 后续轮询收敛 |
| 并发：同 run 两动作 | 现有 per-run 锁（`lockKeyOf` 现在锁到正确 run） | 串行执行，无丢写；不同 run 的 receipt 去重键不碰撞 | — |
| 不可逆动作需二次确认 | `actUnlocked` 目标 state 上写 `pendingConfirmation`（带 runId） | 返回 CONFIRM_REQUIRED，面板弹窗；确认走 pending.runId | — |
| 部分失败：多动作批量（客户端连点） | `actSeq` 只让最新响应写 view；每动作各带各自 runId | 视觉上只保留最新结果；错误逐条提示（现有 `feedbackOf`） | — |
| 工具入口传错 runId | tools 的 `runTargetError` 先判；bridge 再判 | 工具返回错误文本，不执行 | — |

---

## 7. 安全不变量（测试逐条锁定）

1. **会话隔离**：`runId` 指向其他会话的 run → `NOT_FOUND`，不改任何 state、不改快照（快照为 null 或本会话最新，不含他会话数据）。依据 `stateOf` 的 `state.plan.sessionId === sessionId` 过滤，不得绕过它直读 `deps.store.load`。
2. **显式即唯一**：只要给了 runId（或 action.runId），执行路径中**不存在** `loadState(sessionId)` 兜底；`grep` 门禁：`executeActionUnlocked` 从 `pause` 到 `reviewTask` 的 run 级分支里不得出现 `loadState(sessionId)`（`admissionOf` 同理）。
3. **交叉会话/交叉 run 的 pending**：pending 只在「目标 run 的 state」里核销并执行，`pending.runId !== target` 拒绝。
4. **会话级不回归**：`toggle/saveRole/deleteRole/restoreDefaultRoles/saveSettings/saveMemory/deleteMemory/curateMemory` 即使带 runId 也不查存在、不进 run 锁，行为与 r78 逐字一致（`CONFIG_ACTIONS` 免启用闸门仍有效；记忆写入仍按会话启用）。
5. **工具入口不回归**：`dispatch`（action.runId）、`message/receipt/reviewTask`（第 3 参）经同一解析落目标 run；工具派发仍走 `admissionOf(sessionId, target)`。
6. **r24 closeRun 不回归**：`closeRun` 仍只作用 `action.runId`；body runId 相同才允许；残留卡关闭不影响屏幕当前 run 的快照（4.3 丢弃写入）。
7. **追述/历史只读不回归**：`historyDrillIn` 分支不渲染任何操作按钮、`onTaskAction/onTogglePause` 均为 undefined；`/library`、`openRun` 读路径不改。
8. **快照不外泄**：`GET /snapshot?runId=其它会话` → 404 NOT_FOUND，不返回他会话快照。

---

## 8. 迁移步骤与回滚（每步可单独回退）

| 步 | 改动 | 独立可回滚 | 回退后状态 |
|---|---|---|---|
| M0 | （基线）确认 r77 现有测试全绿，记录 HEAD；不提交 | — | — |
| M1 | 新增 `src/shared/run-scope.ts` + 分类对账测试（无行为变化） | 是 | 删除文件 |
| M2 | 宿主：`resolveActRun`、`actUnlocked`/`executeActionUnlocked`/`resolvePending`/`admissionOf` 统一目标；`http.ts` 读 `runId`/query；`bridge.snapshot` 显式 NOT_FOUND；`RunDetailView.paused` + `library.ts` 补字段。旧客户端不带 runId 时行为不变（缺省最新）→ **先上宿主不破坏现网客户端** | 是（回退 M2 文件；接口向后兼容） | 客户端不带 runId，一切走最新 run（r77 前端仍能用） |
| M3 | 客户端：`api.ts` 追加可选 runId；store `selectedRunId`/refresh/act/selectRun；Panel/TasksTab/RunSwitcher/LibraryPage.resume 接线；`buildRunDetail.paused` | 是 | 回退 M3：前端恢复「顶部选中走 openRun 只读」的 r77 行为，M2 宿主仍兼容（无 runId = 最新） |
| M4 | 测试迁移 + 新测试 + 全量门禁 + `pnpm build` / 双产物 import / `npm pack --dry-run` | 是 | 测试文件随 M3 一起回退 |

**回滚说明**：M2 与 M3 之间无破坏性中间态（runId 可选、缺省=最新、confirm/reject 新增必填是唯一不兼容点：旧客户端从不发 confirm/reject——Panel 与旧测试是仅有的调用方，r79 同批更新；若发现第三方调用方，回退处理为「无 runId 时按最新 run 的 state 查 pending」的兼容分支，`resolveActRun` 第 4 步条件在 `RUN_ID_REQUIRED_TYPES` 之外不做即可）。无数据迁移、无 schema 版本变化、无新增持久化字段。

---

## 9. 改动文件清单

**shared**
- `src/shared/run-scope.ts`（新；分类真值 + 谓词）
- `src/shared/types.ts`（`RunDetailView.paused?: boolean`；注释补 POST `/act` body / snapshot query 契约；可加 `ActRequest` 类型）

**host**
- `src/host/bridge.ts`（本方案主体：`resolveActRun`、`actUnlocked`、`executeActionUnlocked` 全 run 级分支、`resolvePending`、`admissionOf`、`lockKeyOf`、`snapshot` NOT_FOUND、`reject/accept` 包 runId；工具路径透传）
- `src/host/http.ts`（GET snapshot query `runId`；POST act body `runId`；错误映射 404/BAD_REQUEST；路由数不变）
- `src/host/library.ts`（详情 `paused`）
- `src/host/tools.ts`（仅核对/若 dispatch 调用改 `admissionOf(sessionId, target)`；接口不变）

**client**
- `src/client/api.ts`（`snapshot(sessionId, runId?)`、`act(sessionId, action, runId?)`）
- `src/client/state.ts`（`selectedRunId`、`selectRun`、refresh/act 改造、清选中回落）
- `src/client/viewmodel.ts`（`buildRunDetail` 的 `paused` 投影；`ClientAct` 签名）
- `src/client/Panel.tsx`（togglePause/resolvePending 带 runId；pending 取 snapshot；传 `selectedRunId/selectRun/act`；`pauseBusyRunId`）
- `src/client/tabs/TasksTab.tsx`（可操作性判定重写：`historicalRunId` 只剩 drill-in；`selectRun` 替换 openRun；动作带 `viewedRunId`；RunHeader paused/stage）
- `src/client/views/RunSwitcher.tsx`（无需改结构；传 `selectedRunId`；onSelect 走 selectRun）
- `src/client/LibraryPage.tsx`（resume 显式 `openRunId`）
- 可选：`src/client/views/RunHeader.tsx` 不改（通过 props 控暂停按钮显隐）。

**测试（新增/迁移）**
- `test/r79-act-run-target.test.ts`（新，host 契约）
- `test/r79-run-card-operations.test.ts`（新，client 行为）
- 迁移：`test/r77-run-card-selection.test.ts`（顶部选中从「只读」改为「可操作」；`selectRun`/`selectedRunId` 形状；保留 historyDrillIn 只读断言）、`test/run-switcher.test.ts`（`activeRunRowsOf` 不变；TasksTab 行号类的源码断言更新）、`test/r18-run-cards.test.ts`、`test/host-contract.test.ts`（路由数 3 不变；act body 多 runId）、以及 §3.5 列出的 confirm 调用测试（补 runId）。

---

## 10. 验收测试计划

### 10.1 `test/r79-act-run-target.test.ts`（宿主；node:test + 合成两 run 的 fake store）

1. **run 级动作按显式 runId 落目标**：同会话 A、B 两个 run，`act(s, {type:'pause'}, A)` 只改 A 的 plan.status，B 不变；`resumeTeam/cancelTask/skipTask/pauseTask/resumeTask/updateAcceptance/reviewTask/message/cancel/setTaskRole/forceParallel` 各至少 1 例（参数化为表驱动），断言 A 变更、B 逐字节不变、返回快照 `runId===A`。
2. **缺省兼容**：`act(s, {type:'pause'})` 不带 runId 仍作用于最新 run（r78 用例保持绿）。
3. **NOT_FOUND 不回落**：显式 runId 不存在 → `NOT_FOUND`；另一会话的 runId → `NOT_FOUND`；A、B 皆不变；`reject` 快照不指向 B。
4. **BAD_REQUEST**：runId 空串；`runId !== action.runId`；confirm/reject 无 runId（pending 不被核销）。
5. **会话级忽略 runId**：带一个不存在的 runId 调 `saveSettings`/`saveRole`/`toggle`/`saveMemory` 仍成功（或按原启用闸门结果），不报 NOT_FOUND。
6. **pending 目标化**：在非最新的 A 上产生 pending，`confirmPending{runId:A}` 核销 A 的 pending 并只在 A 执行 `pending.action`；`confirmPending{runId:B}` 找不到 pending → NOT_FOUND，A 的 pending 仍在；reject 同理。
7. **preflightGate 按目标**：A paused、B running；对 A 的 run 级动作 → PAUSED_BLOCKED；会话级动作不受 A paused 影响（现状）。
8. **admissionOf**：`admissionOf(s, B)` 在 A 是最新时按 B 判；`admissionOf(s, 不存在)` → NOT_FOUND 非 NO_PLAN。
9. **dispatch**：`act(s, {type:'dispatch', runId:A})` 与 `act(s, {type:'dispatch'}, A)` 等价且 `deps.dispatch` 收到 A 的 state；缺省 dispatch → 最新 run（现状）。
10. **锁键**：并发 `act(s, {type:'cancelTask', taskId:'t1'}, A)` 与 `act(s, {type:'pause'}, A)` 串行（或保守：两动作各自完整生效，不出现 A 状态丢写）；A 与 B 同 taskId 的动作可并发且互不覆盖。
11. **snapshot 路由/方法**：`GET /snapshot?sessionId=s&runId=A` 返回 `snapshot.runId===A`；`runId=不存在/别会话` → 404 NOT_FOUND；不带 runId 行为不变。
12. **HTTP 透传**：POST `/act` body 带 runId 到达 bridge（stub bridge 记录第 3 参）；body 无 runId 时第 3 参 undefined（旧调用字节兼容）。
13. **paused 投影**：`library.detailOf`（或等价 builder）对 paused 的 A 返回 `paused===true`，对 B `false`。
14. **工具不回归**：dispatch/message/receipt/reviewTask 工具在 A（非最新）上工作；`runTargetError` 拦截跨会话。
15. **分类对账**：`RUN_SCOPED_ACTION_TYPES ∪ SESSION_ACTION_TYPES == PanelAction 全部 type`，交集为空。

### 10.2 `test/r79-run-card-operations.test.ts`（客户端；转译真实 TasksTab/Panel/state 源或纯函数验收）

1. 顶部选中 run A（snapshot 已是 A）：`historyDrillIn===false`、`operable`，任务动作按钮真实渲染并对点击发 `act(action, 'A')`（断言 store/api 收到的 runId）；RunHeader 暂停按钮可见且 `paused` 取自 A 的 detail。
2. A 暂停：RunHeader `data-paused="true"`、按钮文案「继续团队」；点击发 `{type:'resumeTeam'}` + runId A。
3. 顶部选中 A **不**变成历史只读：`historicalRunId===null`、`onTaskAction` 非空（与 r77 相反的新断言）。
4. 资料库 drill-in H：`historyDrillIn===true`、无任务动作按钮、无暂停按钮、`paused=false`；切回顶部卡 A 后恢复可操作（`selectRun` 关闭 drill-in）。
5. 选中 run 完成后回落：refresh 收到 selected 不再在候选 → `selectedRunId` 置 null 并重新拉最新（假 api 记录第二次请求无 runId）；不出现空计划。
6. `refresh` 的 runId 随 `selectedRunId` 变化：`api.snapshot(s, 'A')` 被调用、旧 epoch 的 B 响应晚到被丢弃。
7. `act` 发送规则：任务动作 `act(action, A)`；`closeRun` 只带 action.runId 不重复；会话级 `saveSettings`/`toggle` 不带 runId（即使 store.selectedRunId=A）；`pendingConfirm` 带 `pending.runId`。
8. `actSeq` 防倒灌保留：两个动作并发，先发的响应后到不覆盖 view；跨 run 响应（B 的快照）不覆盖屏幕上 A 的快照（`snapshot.runId` 仍 A）。
9. `act` 成功后快照即目标 run（`next.snapshot.runId===A`）直接写入 view，无需 library 重读；drill-in `detailRunId` 不受影响。
10. `buildRunDetail({snapshot})` 与 `{snapshot, runDetail}` 两条来源都投影 `paused`。
11. `LibraryPage resumeMember` 带 `openRunId`（源码/行为断言）。
12. `RunSwitcher`：`selected` 唯一、`current` 随快照；残留卡 `closeRun` 的 runId 来自卡自身（不变）。
13. API 兼容：`api.act(s, action)` 请求体字节上与 r78 相同（无 runId 字段）；`api.snapshot(s)` 无 runId query。
14. 旧 r77 断言迁移：`requestedRunId/historicalRunId/historyDrillIn/previousRowIdsRef` 公式仍在且 `historyDrillIn` 只对「不在顶部候选的 detailRunId」为真；`vanishedFromTop` 行为不变。

### 10.3 回归集（必跑，不许删覆盖）
`test/r77-run-card-selection.test.ts`、`test/run-switcher.test.ts`、`test/r18-run-cards.test.ts`、`test/r18-task-list.test.ts`、`test/host-contract.test.ts`、`test/bridge.test.ts`、`test/confirm.test.ts`、`test/r72-promote-integration.test.ts`、`test/client-contract.test.ts`、`test/r62-ui-hygiene.test.ts`、`test/r76-task-list-restore-qa.test.ts`。

---

## 11. 门禁命令与「改回错误实现会变红」自检

### 11.1 执行门禁（实现成员收尾实跑并回报退出码）

```bash
# 定向
node --test test/r79-act-run-target.test.ts test/r79-run-card-operations.test.ts \
  test/r77-run-card-selection.test.ts test/run-switcher.test.ts test/r18-run-cards.test.ts \
  test/host-contract.test.ts test/bridge.test.ts test/confirm.test.ts 2>&1 | grep -E "^(not ok|ℹ (pass|fail|tests))"
pnpm typecheck
# 全量（仅收尾一次）
pnpm test 2>&1 | grep -E "^(not ok|ℹ (pass|fail|tests))"
pnpm build
node --input-type=module -e "await import('./lib/index.js')"
node --input-type=module -e "await import('./lib/client.js')"
npm pack --dry-run | tail -15
# 结构门禁（防回退：分类必须共享、执行体不得在 run 级分支各自 loadState）
set -euo pipefail
test -f src/shared/run-scope.ts
grep -q 'isRunScopedAction' src/host/bridge.ts
grep -q 'isRunScopedAction' src/client/state.ts
test "$(grep -c 'from .*shared/run-scope' src/host/bridge.ts src/client/state.ts | awk -F: '{s+=$2} END{print s}')" -ge 2
# run 级分支内不应再出现 `loadState(sessionId)`（由 10.1-1 的表驱动用例 + V2 变异兜底；此处只做提示性计数）
grep -n 'loadState(sessionId)' src/host/bridge.ts | wc -l || true
```

### 11.2 变异自检清单（改回错误实现必须变红；由实现/QA 在本地临时注回并恢复，不提交）

| # | 注回的错误实现 | 应红的用例（所在文件） |
|---|---|---|
| V1 | `resolveActRun` 第 6 步改为 `stateOf(...) ?? loadState(sessionId)`（NotFound 时回落最新） | 10.1-3（显式缺失/别会话 → NOT_FOUND，B 未变） |
| V2 | `executeActionUnlocked` 的 `pauseTask` 分支改回 `loadState(sessionId)` | 10.1-1（在 A 上 pauseTask，B 变化 → 红） |
| V3 | `resolvePending` 改回 `executeAction(sessionId, pending.action)`（不带 runId） | 10.1-6（pending 非最新 run 时动作落到别处/找不到） |
| V4 | `resolveActRun` 去掉 `embedded !== runId → BAD_REQUEST` | 10.1-4（冲突被静默接受） |
| V5 | `admissionOf` 改回先 `loadState` 再比对 | 10.1-8 / 10.1-9（非最新 run 的 dispatch 用最新 run 准入） |
| V6 | store `act` 返回不比较 `next.snapshot.runId` 直接覆盖 | 10.2-8（跨 run 响应覆盖当前 A 快照 → 红） |
| V7 | TasksTab `onTaskAction` 条件改回 `historicalRunId === null` 旧式（以 `selectedRunId !== snapshot.runId` 判定只读） | 10.2-1 / 10.2-3（顶部选中 A 后按钮消失 → 红） |
| V8 | `setView(selectedRunId)` 后不递增 epoch / 不比对 sel | 10.2-6（旧响应倒灌 → 红） |
| V9 | `store.act` 对会话级动作也附 runId 或对 run 级不附（只用显式参数） | 10.2-7 / 10.1-5（saveSettings 带不存在 runId 报 NOT_FOUND；任务动作无 runId 落最新 → 红） |
| V10 | `LibraryPage.resumeMember` 改回不带 runId | 10.2-11（浏览历史 run 的成员继续落到最新 run → 红） |
| V11 | `buildRunDetail` 不投影 `paused`（或 library 不补 `paused`） | 10.2-10 / 10.1-13 |
| V12 | `http.ts` GET 不传 query runId / POST 不传 body runId | 10.1-11 / 10.1-12 |
| V13 | TasksTab 把 `historyDrillIn` 判定放宽（去掉 `!rowIds.includes(requestedRunId)`） | 10.2-4（历史 drill-in 出现操作按钮 → 红） |
| V14 | `RUN_ID_REQUIRED_TYPES` 去掉 `confirmPending`（无 runId 仍按最新 run 核销） | 10.1-4 |

### 11.3 交付前自检
- 新人只看 §3.2/§3.3/§4.2/§4.3 的签名与示例，能否写出 `api.act(sessionId, action, runId?)` 的调用方与一条新动作分支？不能则补。
- 是否出现「同一事实两处真值」：目标 run 只在 `resolveActRun`（host）与 `store.act` 的发送规则（client）两处、且都引用共享分类；快照目标只在 `store.selectedRunId`；详情只有 `buildRunDetail` 一条 builder。没有第二套快照/第二套选中字段。
- 是否出现「两边都绿但真机为 0」：10.2 用真实 TasksTab/Panel 源转译渲染 + 假 api（同 r77 手法），不是只测常量；10.1 用真实 bridge 工厂（同 `test/bridge.test.ts` 的 fake store/deps）。
- 既有架构冲突已给文件:行（§1）；不改 `AGENTS.md`、不改 r77 测试意图（只迁移断言）。
