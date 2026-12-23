/**
 * 队长可用工具（ctx.tools.register），共 9 个（TECHNICAL §5.1）。
 *
 * 纪律：
 *  - 未启用时**不能静默不干活**：必须返回明确中文错误（AC-12），用户才知道是「没打开开关」而不是「插件坏了」；
 *  - 动作型工具（message / receipt / memory 写 / role 写）一律走 `bridge.act`，
 *    与面板 HTTP 入口共用同一套语义与拒绝码 —— 否则就是「工具能用、面板不能用」这个历史高频缺陷；
 *  - `auto_team_dispatch` **强制带 runId**：这是 AC-30「计划条目早于首个成员创建」的机械保证，
 *    不靠提示词自律（提示词只是第二道保险）；
 *  - **空验收与非法写域只在本文件的入口拦截**（plan / add_tasks，AC-6）：
 *    `buildPlan` / `extendPlan` 保持宽容（既有样本直接构造 `acceptance:''`），
 *    因为只有工具入口能在 `store.save` **之前**整批拒绝、做到「一条都不落盘」。
 */
import type {
  ActResult,
  AllocationMode,
  MemberBinding,
  MemoryLevel,
  MemoryTopicId,
  PanelSnapshot,
  Plan,
  PlanTask,
  RedProofEvidence,
  RejectionCode,
  Result,
} from '../shared/types.ts'
import { MAX_ATTEMPTS, MEMORY_LINES_PER_TASK, TOOL_PREFIX } from './config.ts'
import { parseEntryFile, topicCatalogOf, type EntryDraft } from './memory/entries.ts'
import { blockedTasks, readyTasks } from './plan/graph.ts'
import {
  ACCEPTANCE_TEMPLATES,
  emptyAcceptanceError,
  suggestAcceptance,
  type AcceptanceSuggestion,
} from './plan/acceptance.ts'
import { buildPlan, extendPlan, progressOf, type PlanDraftTask } from './plan/plan.ts'
import { normalizeWriteScopes } from './plan/scope.ts'
import { RUN_STATE_VERSION, uniqueRunId, type RunState, type RunsStore } from './store.ts'
import type { Bridge } from './bridge.ts'
import type { AutoDispatchCause, AutoDispatchReport } from './team/auto-dispatch.ts'
import type { RoleRepo } from './roles/repo.ts'
import { registerTool, type HostContext, type ToolSpec } from './adapters.ts'

export interface ToolsDeps {
  store: RunsStore
  roles: RoleRepo
  bridge: Bridge
  now: () => number
  /**
   * 仓库 `package.json` 的 scripts 键名（可选注入）。
   *
   * 只影响「空验收拒绝文案里能不能直接给出一条 `pnpm <script>`」：纯函数 `suggestAcceptance`
   * 不碰文件，装配层（`host/index.ts`）读一次传进来即可；缺省时退化为模板 ③
   * （`test -n "$(git status --porcelain -- <路径>)"`），不会给出跑不起来的命令。
   */
  scripts?: readonly string[]
  /**
   * 计划变更通知（r13 AC-8 的前两个触发点）：`plan` 落盘 / `add_tasks` 追加成功后各调一次。
   *
   * 工具层只报「计划变了」；是否真派发、派给谁、会不会被并发/依赖/写域/暂停拦住，全部由
   * `createAutoDispatcher` 复用 `dispatchReady` 判定 —— 工具里绝不长出第二套调度。
   * 缺省（单测桩）= 不自动派发，行为退回 r12 的手动派发。
   */
  autoDispatch?: (sessionId: string, runId: string | undefined, cause: AutoDispatchCause) => void
  /**
   * 兜底工作区（r14 AC-14/AC-15）：`workspaceOf` 取不到时才写进 `RunState.project`。
   *
   * **必须与 `LibraryDeps.workspace` 是同一个字符串**（装配层注入，`host/index.ts` 一处取值）：
   * 两个字符串只要差一个字符，同一个工作区就会在左栏裂成两个项目桶。
   * 缺省（单测桩）= 不写 project，旧 run 归入「历史运行（未记录工作区）」——不猜、不迁移。
   */
  workspace?: string
  /**
   * 本次 run 的工作区（r19）：按 sessionId 取**会话自己的 cwd**，`auto_team_plan` 落盘时
   * 写进 `RunState.project`。
   *
   * 为什么必须按会话取：`apply()` 只在宿主启动时跑一次，装配时的 `process.cwd()` 在桌面宿主里
   * 是 profile 目录（`~/.dsh/profiles/desktop`），写进 project 就让左栏把 13 次运行都归到 `desktop`
   * 名下。装配层（`host/index.ts`）先读 `agent.session.header.cwd`，再按注册表反查，都取不到
   * 才返回 undefined（工具层回退到 `workspace`）。
   *
   * 缺省（单测桩）= 只用 `workspace`（旧行为，全部保持通过）。
   */
  workspaceOf?: (sessionId: string) => string | undefined
  /**
   * 派发报告（r14 AC-3）：`auto_team_status` 的 `dispatch` 段，来源 `autoDispatcher.reportsOf`。
   *
   * 可选注入：缺省时该段为空数组（不是「没失败」，而是「本进程没有记录」）。
   */
  dispatchReports?: (sessionId: string) => AutoDispatchReport[]
  /**
   * 新计划的默认并发上限（设置页 `concurrencyLimit`）。
   *
   * 为什么不是写死 3：设置页是用户可见的「并发上限」，但旧实现只在 buildPlan 里用常量 3
   * 做默认 —— 用户把设置调到 6，新计划仍然只并行 3，界面上两个数字互相矛盾。
   * 显式 `maxConcurrent` 仍优先；宿主/设置的实际生效值由 `dispatchReady` 再夹一次。
   */
  defaultConcurrency?: () => number
}

const NOT_ENABLED = '自动团队未启用：请在输入框内的「自动团队」选项处启用后再试。'

/**
 * 受理成功文案（r14 AC-1）：**逐字**，被 PRD/TECHNICAL 与测试同时 grep。
 * 它必须同时回答三件事：已经接下、成员还在后台、失败去哪儿看 —— 少一句用户就会去轮询。
 */
const DISPATCH_ACCEPTED_TEXT = '已接受派发：成员在后台创建，失败会显示在活动流'

/**
 * 未装配自动派发时的降级说明（只可能出现在单测桩里：生产装配层 `host/index.ts` 必定接线）。
 *
 * 为什么不是「直接失败」：`test/bridge.test.ts` 的 dispatch 用例构造 `buildToolSpecs` 时
 * 没有 autoDispatch 却要求同步派发成功，那是 r13 的既有契约。这里的处理是**如实降级**：
 * 走回同步 `bridge.act`，返回真实结果并显式 `accepted:false` —— 既不假装受理，也不让旧行为失效。
 */
const DISPATCH_SYNC_NOTE = '派发端口未装配（宿主未接自动派发），本次退回同步派发：返回时成员已创建。'

/**
 * 幂等确认文案（r16 AC-6）：计划已由 `auto_team_plan` 落盘后自动派发时，队长仍可能按旧习惯
 * 显式调一次 dispatch。它不是一个错误（`PLAN_ALREADY_DISPATCHED` 是面板 `act('dispatch')` 的拒绝码，
 * 不属于工具语义）—— 工具层把同一个准入结果翻译成「已受理、本次没重复起人」，零 kick、零 spawn。
 * **逐字**被 PRD/TECHNICAL 与测试 grep，改文案等于改给用户看的契约。
 */
export const DISPATCH_ALREADY_TEXT = '此前已自动派发：成员已在运行，本次未重复起人'

/**
 * `auto_team_status` 的消息投影（r28）：默认精简，别让 200 条历史消息撑爆队长上下文。
 *
 * 账本本身仍然保留全量（`RunState.messages` 上限 200），这里只决定「回给模型看多少」：
 *  - 默认最近 8 条、单条正文截断 400 字，并给 `messagesTotal` 让队长知道「还有多少没看到」；
 *  - 需要全文时显式传 `detail:'full'`（最近 20 条、正文不截断，等价于精简化之前的返回值）。
 */
const STATUS_MESSAGES_COMPACT_LIMIT = 8
const STATUS_MESSAGES_FULL_LIMIT = 20
const STATUS_MESSAGE_BODY_MAX = 400

/**
 * t3：三个工具共用的可选 `runId` 解析与归属判定。
 *
 * - 缺省（没传/空白）= 沿用现有「活动 run」逻辑，行为一字不改；
 * - 传了就必须命中**本会话**的 run：不存在或属于别的会话一律 `NOT_FOUND`，
 *   **绝不静默回退到活动 run**（跨 run 收口时发错人的根因）。
 */
function runIdOf(args: Record<string, unknown>): string | undefined {
  const raw = args.runId
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
}

function runTargetError(
  store: RunsStore,
  sessionId: string,
  runId: string | undefined,
): { ok: false; code: 'NOT_FOUND'; error: string } | null {
  if (runId === undefined) return null
  const state = store.load(runId)
  if (state === null || state.plan.sessionId !== sessionId) {
    return { ok: false, code: 'NOT_FOUND', error: `找不到运行 ${runId}（会话里没有这个 run）` }
  }
  return null
}

/** 一条消息的投影：正文超长时截断并标 `truncated`+`bodyChars`，其余字段原样保留。 */
function messageBrief(
  message: PanelSnapshot['messages'][number],
  maxBody: number | null,
): Record<string, unknown> {
  const body = typeof message.body === 'string' ? message.body : ''
  // 按 code point 截断：直接 `slice` 可能把 emoji 劈成孤立代理项，宿主会拒收这种返回值。
  const codePoints = Array.from(body)
  const truncated = maxBody !== null && codePoints.length > maxBody
  return {
    at: message.at,
    from: message.from,
    to: message.to,
    ...(message.taskId === undefined ? {} : { taskId: message.taskId }),
    ...(message.toMemberId === undefined ? {} : { toMemberId: message.toMemberId }),
    ...(message.messageId === undefined ? {} : { messageId: message.messageId }),
    body: truncated ? `${codePoints.slice(0, maxBody).join('')}…` : body,
    ...(truncated ? { truncated: true, bodyChars: codePoints.length } : {}),
  }
}

/**
 * 状态工具附带的返工清单来自账本。账本读不到（运行文件损坏，或测试替身没实现 `load`）时
 * 只丢这一项可选信息，不能把整个 `auto_team_status` 打挂 —— 它是队长唯一的观测口，
 * 读不到返工清单不该连带看不到任务与成员。
 */
function runForRework(store: RunsStore, runId: string | undefined): RunState | null {
  if (runId === undefined) return null
  try {
    return store.load(runId)
  } catch {
    return null
  }
}

/**
 * r64：`auto_team_status` 的「为什么卡在返工/失败」投影（只列 `rework` / `failed`）。
 *
 * 为什么要这个段：状态工具是队长唯一能看见「没人推进」的窗口。只有 `status: 'rework'`
 * 时，队长不知道上次门禁退出码、也不知道续跑消息为什么没送到（`lastDispatchError`），
 * 于是只能凭感觉重派 —— 有了这三个字段，重派/改验收/取消是可以判断的。
 *
 * `maxAttempts` 取 `config.MAX_ATTEMPTS`：`ToolsDeps` 里没有设置页读数（返工上限的生效点
 * 在 `dispatchReady` 的 `deps.maxAttempts()`），这里只做展示口径，不参与任何判定。
 */
function reworkTaskBriefsOf(state: RunState | null): Array<{
  taskId: string
  attempts: number
  maxAttempts: number
  lastExitCode?: number
  reasons: string[]
  lastDispatchError?: string
}> {
  if (state === null) return []
  return state.plan.tasks
    .filter((task) => task.status === 'rework' || task.status === 'failed')
    .map((task) => {
      const exitCode = task.evidence?.exitCode
      return {
        taskId: task.id,
        attempts: task.attempts ?? 0,
        maxAttempts: MAX_ATTEMPTS,
        ...(typeof exitCode === 'number' ? { lastExitCode: exitCode } : {}),
        // 人工验收打回时的必改项（门禁转返工时没有 review，返回空数组而不是编理由）。
        reasons: task.review?.reasons ?? [],
        ...(task.lastDispatchError === undefined ? {} : { lastDispatchError: task.lastDispatchError }),
      }
    })
}

/** 成员投影（dispatch 与 status 工具共用的那一份，避免两处字段慢慢分叉）。 */
function memberBrief(member: PanelSnapshot['members'][number]): Record<string, unknown> {
  return {
    memberId: member.memberId,
    name: member.name,
    roleId: member.roleId,
    taskId: member.taskId,
    status: member.status,
    modelRoute: member.modelRoute,
  }
}

/**
 * 当前会话 id：面板按会话隔离，工具必须**认到同一个会话**——否则就是「面板里开关打开了，
 * 工具还一律回未启用」，用户看到的是「开了自动团队但它从不干活」。
 *
 * 宿主真实形状是 `ToolDefinition.execute(args, exec: ToolRunContext)`：`exec` 上**没有**
 * `sessionId` / `session` 字段，只有 `agent: Agent { readonly id: SessionId }`
 * （`cordis_inspect_query` 的 `ToolExecutionInput` 声明可在 HOST-EVENTS.md 查到），
 * 所以**必须优先读 `agent.id`**。r11 修复前这里只认 `sessionId` / `session.id`，
 * 真机上一律退回 `'current'`：面板把开关记在真实会话 id 上，工具却查 `'current'`，
 * 于是七个工具全部返回 NOT_ENABLED。`sessionId` / `session.id` 保留为简化形状
 * （面板 HTTP 入口、单测桩）的兜底。
 */
export function sessionOf(meta: unknown): string {
  const value = meta as
    | { sessionId?: string; session?: { id?: string }; agent?: { id?: string } }
    | undefined
  return value?.agent?.id ?? value?.sessionId ?? value?.session?.id ?? 'current'
}

/**
 * 宿主 `exec.agent.id`（成员的 SessionId）；取不到返回 undefined。
 *
 * 与 `sessionOf` 的区别：这里**不做** `'current'` 兜底 —— 成员判定必须拿到真实 id，
 * 否则一个没有 agent 的调用就可能撞上某个 memberId 为 `'current'` 的脏数据。
 */
function agentIdOf(meta: unknown): string | undefined {
  const value = meta as { agent?: { id?: string } } | undefined
  const id = value?.agent?.id
  return typeof id === 'string' && id.trim() !== '' ? id : undefined
}

/** 成员会话的身份：命中的绑定 + 它被派发的那个任务 + 所属 run。 */
export interface MemberIdentityView {
  runId: string
  /** run 的队长会话 id（`bridge.act`/`snapshot` 认的是它，不是成员的 agent id）。 */
  sessionId: string
  binding: MemberBinding
  task: PlanTask
}

/**
 * 反查「本次工具调用是不是某个成员发起的」。
 *
 * 判据只有一条：`exec.agent.id` 与某个 run 的 `bindings[].memberId` 相同且 `!retired`
 * （`apply` 时宿主给成员的 SessionId 就是 binding 里记下的 memberId）。多个 run 命中时
 * 取 `plannedAt` 最大的那份（计划越新越相关），同一时刻再用 `createdAt`、`runId` 兜底，
 * 保证结果确定而不是依赖目录遍历顺序。
 *
 * **按请求 taskId 命中归属（复用成员 + r91 丢失 binding 的修正）**：同一个 memberId 名下
 * 可能有多张卡（`bindings` 追加多条），只按「最新一条」解析会让成员拿第二张卡后，receipt
 * 仍被当成首张卡的身份而回 FORBIDDEN、status 也永远显示首张卡。所以调用方给了 `taskId`
 * 时先在（给了 `runId` 就只在该 run）精确找 `memberId` 相同、`!retired`、
 * `binding.taskId === taskId` 的那条绑定；找不到再看 `plan.tasks` 里**该任务 `memberId`
 * 就是本成员**、且该成员对这张卡**没有任何退休绑定记录**的归属（r91：复用成员的 t3 卡
 * 因并发合并丢过 binding，不能因此把本人提交拒成 FORBIDDEN；而 r56 明确退休的绑定仍不提供
 * 身份）。两者都命中不到（或没给 taskId）才退化成「该成员最新一条未退休绑定」的旧行为。
 * **只按归属命中**，不因为「run 里有这个 taskId」就放行——别人名下的任务仍解析不到本成员身份。
 *
 * **只判身份，不判开关**：这里刻意不看 `settings.enabled`——身份解析与准入是两件事。
 * 成员自助（status/receipt）的准入必须再叠一层 `memberSelfServiceOf`：开关关闭时
 * 两个工具都要回 tools.ts 的 `NOT_ENABLED` 原文案，不能一个放行一个被桥拦。
 */
export function memberIdentityOf(deps: ToolsDeps, meta: unknown, taskId?: string, runId?: string): MemberIdentityView | null {
  const agentId = agentIdOf(meta)
  if (agentId === undefined) return null
  const wanted = typeof taskId === 'string' && taskId.trim() !== '' ? taskId.trim() : undefined
  const wantedRun = typeof runId === 'string' && runId.trim() !== '' ? runId.trim() : undefined
  // ① 请求带了 taskId：先在指定 run（或全部 run）认本成员对该任务的有效归属，命中即返回。
  if (wanted !== undefined) {
    const exact = memberExactIdentity(deps, agentId, wanted, wantedRun)
    if (exact !== null) return identityViewOf(exact)
  }
  // ② 给了 runId（复核/回执显式锁定那份 run）：先在该 run 里找本成员（未退休绑定，或
  //    binding 丢失但 plan.memberId 指向本人的卡）——复核目标卡不属于本人也要先认出本人。
  if (wantedRun !== undefined) {
    const state = deps.store.load(wantedRun)
    const local = state === null ? null : memberIdentityInState(state, agentId)
    if (local !== null) return identityViewOf(local)
  }
  // ③ 没给 taskId / 精确命中不到 / 指定 run 里没有本成员：退化为跨 run 的最新有效身份
  //   （旧行为：最新一条未退休绑定；若绑定曾丢失但有 plan 归属的本人卡，也可认领）。
  const hit = memberIdentityAcrossRuns(deps, agentId)
  if (hit === null) return null
  return identityViewOf(hit)
}

interface MemberIdentityHit {
  state: RunState
  binding: MemberBinding
  task: PlanTask
}

function identityViewOf(hit: MemberIdentityHit): MemberIdentityView {
  return {
    runId: hit.state.plan.runId,
    sessionId: hit.state.plan.sessionId,
    binding: hit.binding,
    task: hit.task,
  }
}

/**
 * 指定任务上的**精确归属**：未退休绑定，或（r91）无任何退休绑定记录时按 `plan.task.memberId`
 * 认领。给了 `runId` 只在那一份 run 里找（跨 run 同名 taskId 不会串）。
 */
function memberExactIdentity(
  deps: ToolsDeps,
  agentId: string,
  taskId: string,
  runId: string | undefined,
): MemberIdentityHit | null {
  let best: MemberIdentityHit | null = null
  const consider = (state: RunState): void => {
    const hit = memberOwnershipInState(state, agentId, taskId)
    if (hit === null) return
    if (best === null || newerBinding(state, best.state)) best = { state, binding: hit.binding, task: hit.task }
  }
  if (runId !== undefined) {
    const state = deps.store.load(runId)
    if (state !== null) consider(state)
  } else {
    for (const summary of deps.store.list()) {
      const state = deps.store.load(summary.runId)
      if (state !== null) consider(state)
    }
  }
  return best
}

/**
 * 一份 run 里该成员的有效身份：优先最新一条未退休绑定；一条活的都没有时，才看
 * `plan.memberId` 指向本人、且没有任何退休绑定记录的卡（r91 丢失 binding 的复核人/本人）。
 */
function memberIdentityInState(state: RunState, agentId: string): MemberIdentityHit | null {
  const latest = latestBindingFor(state, agentId, undefined)
  if (latest !== undefined) {
    const task = state.plan.tasks.find((item) => item.id === latest.taskId)
    if (task !== undefined) return { state, binding: latest, task }
  }
  for (const task of state.plan.tasks) {
    if (task.memberId !== agentId) continue
    const hit = memberOwnershipInState(state, agentId, task.id)
    if (hit !== null) return { state, binding: hit.binding, task: hit.task }
  }
  return null
}

function memberOwnershipInState(
  state: RunState,
  agentId: string,
  taskId: string,
): { binding: MemberBinding; task: PlanTask } | null {
  const owned = state.bindings.filter((binding) => binding.memberId === agentId && binding.taskId === taskId)
  const active = latestBindingFor(state, agentId, taskId)
  if (active !== undefined) {
    const task = state.plan.tasks.find((item) => item.id === taskId)
    return task === undefined ? null : { binding: active, task }
  }
  // r56：该成员对这张卡有过绑定（已 retired）就不允许凭 plan.memberId 复活身份，保持旧语义。
  if (owned.length > 0) return null
  const task = state.plan.tasks.find((item) => item.id === taskId)
  if (task === undefined || task.memberId !== agentId) return null
  const template = latestBindingFor(state, agentId, undefined)
  const binding: MemberBinding = {
    taskId: task.id,
    roleId: task.roleId,
    memberId: agentId,
    name: template?.name ?? agentId,
    spawnedAt: template?.spawnedAt ?? state.plannedAt ?? 0,
  }
  return { binding, task }
}

/**
 * 跨 run 找成员的最新有效身份（每份 run 的判据见 {@link memberIdentityInState}）。
 * 多个 run 命中时取 `plannedAt` 最大的那份（同一时刻按 `createdAt`、`runId` 兜底）。
 */
function memberIdentityAcrossRuns(
  deps: ToolsDeps,
  agentId: string,
): MemberIdentityHit | null {
  let best: MemberIdentityHit | null = null
  for (const summary of deps.store.list()) {
    const state = deps.store.load(summary.runId)
    if (state === null) continue
    const hit = memberIdentityInState(state, agentId)
    if (hit === null) continue
    if (best === null || newerBinding(state, best.state)) best = hit
  }
  return best
}

/** 一份 run 里该成员最新的未退休绑定；给了 `taskId` 时只匹配绑定到该任务的那条。 */
function latestBindingFor(state: RunState, agentId: string, taskId: string | undefined): MemberBinding | undefined {
  let found: MemberBinding | undefined
  for (const binding of state.bindings) {
    if (binding.memberId !== agentId || binding.retired === true) continue
    if (taskId !== undefined && binding.taskId !== taskId) continue
    if (found === undefined || binding.spawnedAt >= found.spawnedAt) found = binding
  }
  return found
}

/**
 * 成员自助的唯一准入谓词（r30 边界修正）：身份命中 **且** run 所属队长会话的开关仍开着。
 *
 * 为什么必须叠这一层：开关是「团队停用」的总闸，成员自助只是同一团队里的受限视图，
 * 不能因为调用者恰好有绑定就绕过闸门。修正前 status 在开关关闭时照样回成员视图，
 * receipt 却被 `bridge.act` 的 `preflightGate` 拦下并回桥层文案（多两个字「先」、无句号）——
 * 「一个放行一个拒绝 + 两处文案」对用户是纯噪音。现在两个工具共用这一个谓词，
 * 关闭时都回本文件的 `NOT_ENABLED` 原文案；开启时都放行，receipt 仍走 `bridge.act` 同一道门禁。
 */
function memberSelfServiceOf(deps: ToolsDeps, meta: unknown, taskId?: string, runId?: string): MemberIdentityView | null {
  const member = memberIdentityOf(deps, meta, taskId, runId)
  if (member === null) return null
  return deps.bridge.enabled(member.sessionId) ? member : null
}

/**
 * 成员名下（同一份 run 里）的任务 id 列表：绑定归属 + 任务上的 memberId，去重保序。
 *
 * 只用于 FORBIDDEN 文案：复用成员时「你以为自己只有一张卡」是最常见的误判，把名下全部
 * 任务直接列出来，比再说一遍规则更能让调用方一眼对上号。
 */
function memberTaskIdsOf(deps: ToolsDeps, member: MemberIdentityView): string[] {
  const state = deps.store.load(member.runId)
  if (state === null) return []
  const ids: string[] = []
  const add = (id: string): void => {
    if (!ids.includes(id)) ids.push(id)
  }
  const known = new Set(state.plan.tasks.map((task) => task.id))
  for (const binding of state.bindings) {
    if (binding.memberId !== member.binding.memberId || binding.retired === true) continue
    // 只列真实存在的任务：绑定可能指向已被清理的任务卡，那种 id 报出来只会误导。
    if (known.has(binding.taskId)) add(binding.taskId)
  }
  for (const task of state.plan.tasks) {
    if (task.memberId === member.binding.memberId) add(task.id)
  }
  return ids
}

/**
 * t3：成员自助请求（status / review）的身份解析 —— 解析到身份后**锁死到 binding 所属的 runId**。
 *
 * 现场证据（r54）：自动验收成员 `qa-review-4xln27` 两次读 `t1` 得到互相矛盾的状态
 * （先「已通过」再「运行中」）——它没带 runId 时落到了当时的活动 run（r56 的 `t1` 正在跑）。
 * `taskId`（如 `t1`）在每个 run 里都存在，靠「活动 run」猜必然串，所以这里：
 *  - 请求给了 `taskId`：必须命中**本成员未退休绑定上的那个任务**。命中不到**不回落**到
 *    「最新绑定」去猜（`memberIdentityOf` 那里为了 receipt 的兼容会退化，这里不行），
 *    直接回 FORBIDDEN 并带本次 taskId + 名下任务列表；
 *  - 请求给了 `runId`：必须等于该 binding 所在的 run，不等就拒绝，绝不改投活动 run；
 *  - 通过了就只返回这一个身份，调用方（status/review）用它返回/执行，不再自己解析 run。
 *
 * 返回 `null` = 「根本不是成员」：调用方照旧回 `NOT_ENABLED`，与既有文案一致。
 */
function memberForRequest(
  deps: ToolsDeps,
  meta: unknown,
  requestedTaskId: string | undefined,
  requestedRunId: string | undefined,
): { ok: true; member: MemberIdentityView } | { ok: false; code: 'FORBIDDEN'; error: string } | null {
  const member = memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId)
  if (member === null) return null
  if (requestedTaskId !== undefined && member.binding.taskId !== requestedTaskId) {
    const owned = memberTaskIdsOf(deps, member)
    const ownedText = owned.length === 0 ? '（无）' : owned.join('、')
    return {
      ok: false,
      code: 'FORBIDDEN',
      error:
        `只能操作被派发给自己的任务：本次请求的 taskId 为「${requestedTaskId}」，`
        + `你名下任务为 ${ownedText}；${requestedTaskId} 不是你被派发的任务`,
    }
  }
  if (requestedRunId !== undefined && requestedRunId !== member.runId) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error:
        `只能操作自己所属 run 的任务：本次请求的 runId 为「${requestedRunId}」，`
        + `你的任务绑定在 run「${member.runId}」（taskId「${member.binding.taskId}」）；`
        + '不同 run 里可能有同名 taskId，不会替你猜',
    }
  }
  return { ok: true, member }
}

/**
 * t18：复核身份解析（auto_team_review 专用）—— 只按 agentId 认成员，不要求目标 taskId
 * 等于 binding.taskId（自动召集的 QA 成员绑在 pending[0] 上，却要验整批 t3/t4…）。
 * 身份本身仍按请求 taskId/runId 精确优先（r91：成员名下卡丢了 binding 时凭 plan.memberId
 * 归属仍能解析出本人身份）；「目标任务是否存在于本 run」的校验保持不变。
 *
 * 与 memberForRequest 的差别只在「目标任务归属」这一条：
 *  - runId 仍锁死到 binding 所在的那份 run（给了错 runId 照样 FORBIDDEN，文案不变）；
 *  - 目标 taskId 必须真实存在于该 run 的 plan 里（不在 → 沿用归属拒绝文案）；
 * 放行后由 bridge.act('reviewTask') 再做「评审人不得是原作者」与任务状态校验。
 *
 * 返回 `null` = 「根本不是成员」：调用方照旧回 `NOT_ENABLED`，与既有文案一致。
 */
function memberForReviewRequest(
  deps: ToolsDeps,
  meta: unknown,
  requestedTaskId: string,
  requestedRunId: string | undefined,
): { ok: true; member: MemberIdentityView } | { ok: false; code: 'FORBIDDEN'; error: string } | null {
  const member = memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId)
  if (member === null) return null
  if (requestedRunId !== undefined && requestedRunId !== member.runId) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error:
        `只能操作自己所属 run 的任务：本次请求的 runId 为「${requestedRunId}」，`
        + `你的任务绑定在 run「${member.runId}」（taskId「${member.binding.taskId}」）；`
        + '不同 run 里可能有同名 taskId，不会替你猜',
    }
  }
  const state = deps.store.load(member.runId)
  if (state === null || !state.plan.tasks.some((task) => task.id === requestedTaskId)) {
    const owned = memberTaskIdsOf(deps, member)
    const ownedText = owned.length === 0 ? '（无）' : owned.join('、')
    return {
      ok: false,
      code: 'FORBIDDEN',
      error:
        `只能操作被派发给自己的任务：本次请求的 taskId 为「${requestedTaskId}」，`
        + `你名下任务为 ${ownedText}；${requestedTaskId} 不是你被派发的任务`,
    }
  }
  return { ok: true, member }
}

/** 两条命中的优先级：plannedAt 大的胜；再按 createdAt；最后按 runId 字典序（确定性）。 */
function newerBinding(next: RunState, prev: RunState): boolean {
  if (next.plannedAt !== prev.plannedAt) return next.plannedAt > prev.plannedAt
  if (next.plan.createdAt !== prev.plan.createdAt) return next.plan.createdAt > prev.plan.createdAt
  return next.plan.runId > prev.plan.runId
}

/**
 * 本次 run 最终写进 `RunState.project` 的工作区（r19）。
 *
 * 顺序：`deps.workspaceOf(sessionId)`（会话 cwd / 注册表反查）→ 装配层兜底 `deps.workspace`。
 * `workspaceOf` 是装配层注入的外部回调：它抛错只代表「这次取不到」，回退到兜底即可，
 * 绝不能让一次计划落盘因为宿主读不到工作区而失败（fail-open 到旧行为）。
 */
function workspaceFor(deps: ToolsDeps, sessionId: string): string | undefined {
  let own: string | undefined
  try {
    const value = deps.workspaceOf?.(sessionId)
    own = typeof value === 'string' ? value.trim() : undefined
  } catch {
    own = undefined
  }
  if (own !== undefined && own !== '') return own
  const fallback = (deps.workspace ?? '').trim()
  return fallback === '' ? undefined : fallback
}

function taskBrief(task: PlanTask): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    roleId: task.roleId,
    dependsOn: task.dependsOn,
    status: task.status,
    memberId: task.memberId,
    acceptance: task.acceptance,
  }
}

function rejectedOf(result: ActResult): Record<string, unknown> | null {
  if (!result.rejected) return null
  return { ok: false, code: result.rejected.code, error: result.rejected.message, notices: result.notices }
}

/**
 * 任务输入的 JSON Schema（`auto_team_plan` 与 `auto_team_add_tasks` **共用一份**）。
 *
 * 两个工具收的是同一种条目：分开写就会在「plan 有 writeScopes、add_tasks 忘了」这类
 * 细枝末节上分叉，而模型看不见的字段等于不存在（它会照旧不声明写域）。
 */
const TASK_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '任务 id，缺省按 t1/t2… 生成（追加时不得与既有 id 重复）' },
    title: {
      type: 'string',
      description:
        '写清要实现什么 + 关键文件与符号，尽量带 path:line 行号（如 src/host/tools.ts:1158；成员据此直接跳到该段，不要写「看一下相关代码」）；一行结论在前，细节在后',
    },
    roleId: { type: 'string', description: '执行该任务的角色 id' },
    dependsOn: {
      type: 'array',
      items: { type: 'string' },
      description: '依赖的任务 id（可指向既有任务，也可指向同批新任务）',
    },
    acceptance: {
      type: 'string',
      description:
        '验收命令（门禁据此产出证据）；不能是空白字符串，空验收会整批拒绝。输出会进上下文，长输出请自行收窄（如 | tail -20）',
    },
    writeScopes: {
      type: 'array',
      items: { type: 'string' },
      description: '写域：本任务预计改动的文件或目录（目录边界互斥，冲突的任务排队等待，释放后通知）',
    },
    requireRedProof: {
      type: 'boolean',
      description:
        '是否要求先红证明（默认 false）：true 时本任务回执必须带有效 redProof —— 在未修复的代码上运行新测试并让退出码非 0 的证据；缺失/无效则转返工',
    },
  },
  required: ['title', 'roleId'],
}

/**
 * 草稿任务的「调用方认得出的标识」：显式 id 优先，否则按 `buildPlan` 的规则补 `t<index+1>`。
 *
 * 拒绝文案里必须出现任务 id（AC-6 的判据之一），而此刻 `buildPlan` 可能还没跑，
 * 所以 id 生成规则要跟它一致——不一致就会出现「报 t2、实际落 t3」这种最难查的漂移。
 */
function draftIdOf(task: PlanDraftTask | undefined, index: number): string {
  const id = typeof task?.id === 'string' ? task.id.trim() : ''
  return id === '' ? `t${index + 1}` : id
}

/**
 * 写域归一（工具侧唯一入口，AC-12/AC-13）：任一条非法 → 整批拒绝。
 *
 * 这里**必须**调 `plan/scope.ts`，不许内联 `startsWith` 之类的判据：
 * 目录边界规则（`src/host` 冲突 `src/host/bridge.ts`、不冲突 `src/hostile.ts`）只有一处实现，
 * 工具侧再写一份就会与 dispatch 侧的冲突判定分叉。
 */
function normalizeDraftScopes(
  tasks: readonly PlanDraftTask[],
): { ok: true; tasks: PlanDraftTask[] } | { ok: false; error: string } {
  const out: PlanDraftTask[] = []
  for (const [index, raw] of tasks.entries()) {
    if (raw === null || typeof raw !== 'object') {
      return { ok: false, error: `新增任务的第 ${index + 1} 条不是对象` }
    }
    const normalized = normalizeWriteScopes(raw.writeScopes)
    if (!normalized.ok) {
      return { ok: false, error: `写域不合法（任务 ${draftIdOf(raw, index)}）：${normalized.error}` }
    }
    const next: PlanDraftTask = { ...raw }
    if (normalized.scopes.length > 0) next.writeScopes = normalized.scopes
    else delete next.writeScopes
    out.push(next)
  }
  return { ok: true, tasks: out }
}

/**
 * 空验收整批拒绝文案（AC-6）：没有违规任务时返回 `null`。
 *
 * **所有**违规任务一次列全（不是报第一条就停）：模型下一轮要能一次改对，
 * 否则会陷入「改一条、再被拒一条」的往返。可自动选中的任务顺带给出完整命令。
 */
function emptyAcceptanceOf(
  tasks: readonly Pick<PlanTask, 'id' | 'title' | 'acceptance' | 'writeScopes'>[],
  scripts: readonly string[] | undefined,
): string | null {
  const violations = tasks
    .filter((task) => task.acceptance.trim() === '')
    .map((task) => ({ id: task.id, title: task.title }))
  if (violations.length === 0) return null

  const suggestions = new Map<string, AcceptanceSuggestion>()
  for (const violation of violations) {
    const task = tasks.find((item) => item.id === violation.id)
    suggestions.set(
      violation.id,
      suggestAcceptance({
        title: task?.title ?? '',
        writeScopes: task?.writeScopes,
        scripts,
      }),
    )
  }
  return emptyAcceptanceError(violations, suggestions)
}

/**
 * 已收口 run 的追加拒绝文案（AC-10）：含 runId 与当前状态中文。
 *
 * 判定权归 `extendPlan`（它才知道哪些状态算收口），这里只在它拒绝之后**补齐上下文**：
 * 光有「计划已取消，不能再追加任务」模型不知道该换 runId 还是该开新计划。
 */
function closedRunReason(plan: Plan, runId: string): string | null {
  if (plan.status !== 'cancelled' && plan.status !== 'terminated') return null
  const label = plan.status === 'cancelled' ? '已取消' : '已终止'
  return `该 run ${runId} ${label}，不能再追加任务（请先 auto_team_plan 开新计划）`
}

export function buildToolSpecs(deps: ToolsDeps): ToolSpec[] {
  return [
    {
      name: `${TOOL_PREFIX}plan`,
      description:
        '把一个目标拆成有依赖的任务图并生成执行计划（不创建任何成员）。每个任务需要 roleId 与 acceptance（可执行的验收命令）。'
        + '**单任务计划合法**：哪怕只有一件小事、只改一处，也必须走这里拆成 1 个任务并派 1 个成员去做——'
        + '简单任务同样属于团队，队长不自己动手。'
        + '**分配模式 allocation**（可选，缺省自动推导）：小改动、串行或强耦合的改动 → `solo`（单 agent 串行，并发上限固定为 1）；'
        + '只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才用 `team`（多 agent 协作）。'
        + '**切卡按变更单元**（一个可独立验收的完整变更），不按文件数硬切：≤3 个文件只是软提示而非上限；'
        + '同角色任务由同一成员续聊推进，不为每张卡新建 agent。'
        + `验收命令必须真能执行（exit 0 才算过），可直接用：${ACCEPTANCE_TEMPLATES.join(' / ')}（尖括号换成实际值）。`
        + '返回 runId，派发时必须带上它；后续要加任务用 auto_team_add_tasks，不要新开计划。'
        + '**改代码任务的默认路径**：判断为需要修改代码后，先 plan 再 dispatch；计划落盘即自动派发，不必等用户确认。',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: '要达成的目标（revise=true 时是「本次修订的新要求」，会作为「需求修订」段落追加，不覆盖原目标）' },
          maxConcurrent: { type: 'integer', description: '并发上限，缺省使用设置页的并发上限（再受宿主上限约束），硬上限 8' },
          allocation: {
            type: 'string',
            enum: ['solo', 'team'],
            description:
              '分配模式：solo=单 agent 串行（maxConcurrent 固定 1）；team=多 agent 并行协作。缺省自动推导：'
              + '小改动/串行/强耦合→solo，只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才 team；'
              + 'revise 时保持原计划分配模式（显式给出不同值会被拒绝）',
          },
          tasks: {
            type: 'array',
            description: '任务列表（依赖必须指向同一列表里的 id；1 条也合法）。revise=true 时：id 命中既有任务=更新其目标/验收，无 id 或新 id=追加任务',
            items: TASK_ITEM_SCHEMA,
          },
          revise: {
            type: 'boolean',
            description: '显式声明「这是对在跑需求的修改」。只有队长判断本次输入是同一需求的修订时才传 true；不传时一律新建 run（不相关的新需求不并入旧计划）',
          },
          runId: { type: 'string', description: 'revise=true 时要并入的 runId；缺省取当前会话最近的非终态 run' },
          changeSummary: { type: 'string', description: 'revise=true 时的变更要点（会原样写进给在跑成员的直达消息与任务卡修订说明）' },
          cancelledTaskIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'revise=true 时被新需求作废的任务 id（转 cancelled，面板可见作废原因）',
          },
          cancelReason: { type: 'string', description: 'revise=true 时作废任务的统一原因；缺省由修订说明生成' },
        },
        required: ['goal', 'tasks'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }

        const rawTasks = Array.isArray(args.tasks) ? (args.tasks as PlanDraftTask[]) : []
        // 写域先归一（非法即整批拒绝）：buildPlan 只做轻量清洗，不管路径合法性。
        const scoped = normalizeDraftScopes(rawTasks)
        if (!scoped.ok) return { ok: false, code: 'BAD_REQUEST', error: scoped.error }

        const at = deps.now()
        const goal = typeof args.goal === 'string' ? args.goal : ''
        const explicitMax = typeof args.maxConcurrent === 'number' ? args.maxConcurrent : undefined
        const allocationArg = args.allocation as AllocationMode | undefined
        if (allocationArg !== undefined && allocationArg !== 'solo' && allocationArg !== 'team') {
          return {
            ok: false,
            code: 'BAD_REQUEST',
            error: `allocation 只能是 solo 或 team（收到「${String(allocationArg)}」）`,
          }
        }
        // 新计划缺省跟随设置页；修订只认显式值（不能把用户在旧计划上的 2 悄悄抬成设置值）。
        const newPlanMax = explicitMax ?? deps.defaultConcurrency?.()
        const revise = args.revise === true
        const requestedRunId = typeof args.runId === 'string' ? args.runId.trim() : ''

        // 会话里所有非终态 run（新建提示与 revise 目标解析共用一份，避免两处口径分叉）。
        const openRuns = deps.store
          .list()
          .filter(
            (summary) =>
              summary.sessionId === sessionId &&
              summary.status !== 'cancelled' &&
              summary.status !== 'terminated',
          )
          .sort((left, right) => right.createdAt - left.createdAt)

        // r21：需求修订走**显式**通道。判定权在队长（`revise: true`），这里只解析目标 run，
        // 绝不自动并入 —— 不相关的新需求必须仍然新建 run（这是 r21 口径修正的核心）。
        if (revise) {
          // 不带 runId 时取**最新的非终态 run**（不是 latestForSession：最后一条可能已收口）。
          const target = requestedRunId === ''
            ? (openRuns[0] === undefined ? null : deps.store.load(openRuns[0].runId))
            : deps.store.load(requestedRunId)
          if (target === null) {
            if (requestedRunId !== '') {
              return { ok: false, code: 'NOT_FOUND', error: `找不到要修订的 run：${requestedRunId}` }
            }
            // 没有可并入的 run（会话从未跑过）：退化成新建，并在 note 里说清楚。
          } else if (target.plan.sessionId !== sessionId) {
            return {
              ok: false,
              code: 'NOT_FOUND',
              error: `run ${target.plan.runId} 不属于当前会话，拒绝并入（请确认 runId）`,
            }
          } else if (target.plan.status === 'cancelled' || target.plan.status === 'terminated') {
            // 显式 runId 指向终态：拒绝，绝不复活旧计划（不带 runId 时上面已不会解析到终态 run）。
            const label = target.plan.status === 'cancelled' ? '已取消' : '已终止'
            return {
              ok: false,
              code: 'BAD_REQUEST',
              error: `run ${target.plan.runId} ${label}，不能再并入需求修订；请去掉 revise 或换一个在跑的 runId 开新计划`,
            }
          } else {
            if (allocationArg !== undefined && allocationArg !== target.plan.allocation) {
              return {
                ok: false,
                code: 'BAD_REQUEST',
                error:
                  `修订不能改变分配模式（计划 allocation=${target.plan.allocation ?? '未记录'}）；`
                  + '要切换 solo/team 请去掉 revise 新开计划',
              }
            }
            const outcome = await deps.bridge.revise(sessionId, target.plan.runId, {
              goal,
              changeSummary: typeof args.changeSummary === 'string' ? args.changeSummary : undefined,
              cancelledTaskIds: Array.isArray(args.cancelledTaskIds)
                ? (args.cancelledTaskIds as unknown[]).map((id) => String(id ?? ''))
                : undefined,
              cancelReason: typeof args.cancelReason === 'string' ? args.cancelReason : undefined,
              tasks: scoped.tasks,
              maxConcurrent: explicitMax,
            })
            if (!outcome.ok) return { ok: false, code: outcome.code, error: outcome.reason }
            // 追加出来的 pending 任务走同一条自动派发；更新/作废的任务不动它们的成员（停止由桥负责）。
            deps.autoDispatch?.(sessionId, outcome.plan.runId, 'plan-saved')
            return {
              ok: true,
              mode: outcome.mode,
              runId: outcome.plan.runId,
              plannedAt: target.plannedAt,
              maxConcurrent: outcome.plan.maxConcurrent,
              ...(outcome.plan.allocation === undefined
                ? {}
                : { allocation: outcome.plan.allocation, allocationReason: outcome.plan.allocationReason }),
              tasks: outcome.plan.tasks.map(taskBrief),
              ready: readyTasks(outcome.plan.tasks),
              blocked: blockedTasks(outcome.plan.tasks),
              members: deps.bridge.snapshot(sessionId).members.length,
              added: outcome.added.map(taskBrief),
              updated: outcome.updated.map(taskBrief),
              cancelled: outcome.cancelled.map(taskBrief),
              skipped: outcome.skipped,
              stopped: outcome.stopped,
              stopFailed: outcome.stopFailed,
              notified: outcome.notified,
              notifyFailed: outcome.notifyFailed,
              goal: outcome.plan.goal,
              revisions: outcome.plan.revisions ?? [],
              note:
                `已并入需求修订（mode=${outcome.mode}）：更新 ${outcome.updated.length}、追加 ${outcome.added.length}、`
                + `作废 ${outcome.cancelled.length}；在跑成员已按新需求通知 ${outcome.notified.length} 人。`,
            }
          }
        }

        // 新建 run 前先看一眼：会话里还有在跑的 run 时给队长提示（不自动并入！）。
        // t4（用户裁决 2026-11-20）：同会话的多个非终态 run **并行推进** —— 新建计划不收口旧 run，
        // 旧 run 只要还有未完成任务就继续跑（watcher 每轮 tick 都会给每条 run 一次自动派发）。
        const activeOther = openRuns[0]?.runId

        const draft = buildPlan(
          {
            sessionId,
            goal,
            maxConcurrent: newPlanMax,
            allocation: allocationArg,
            tasks: scoped.tasks,
          },
          uniqueRunId(deps.store, sessionId, at),
          at,
        )
        if (!draft.ok) return { ok: false, code: 'BAD_REQUEST', error: draft.reason }

        // 空验收：**在 save 之前**整批拒绝（AC-6）。放到 buildPlan 里做会打红既有 484 例里
        // 手工构造 acceptance:'' 的样本，所以拦截点只在这里。
        const emptyAcceptance = emptyAcceptanceOf(draft.plan.tasks, deps.scripts)
        if (emptyAcceptance !== null) return { ok: false, code: 'BAD_REQUEST', error: emptyAcceptance }

        const workspace = workspaceFor(deps, sessionId)
        const state: RunState = {
          version: RUN_STATE_VERSION,
          plan: draft.plan,
          plannedAt: at,
          messages: [],
          bindings: [],
          routeAudits: [],
          // r14 AC-14：r13 早就有这个字段与投影，只是从没被写过 —— 左栏因此把每次新 run
          // 都归进历史桶（「历史运行（未记录工作区）」）。写入点只在这里。
          // r19：来源改为**会话 cwd**（`workspaceOf`），装配 workspace 只做兜底 ——
          // 宿主 profile 目录（desktop）不再冒充用户工作区。
          ...(workspace === undefined ? {} : { project: workspace }),
        }
        deps.store.save(state)
        // r13 AC-8：计划落盘后**零点击**自动派发（notice 文案同步改成「已自动派发」，不再要求用户手动确认）。
        deps.autoDispatch?.(sessionId, draft.plan.runId, 'plan-saved')

        return {
          ok: true,
          mode: 'created' as const,
          runId: draft.plan.runId,
          plannedAt: state.plannedAt,
          maxConcurrent: draft.plan.maxConcurrent,
          allocation: draft.plan.allocation,
          allocationReason: draft.plan.allocationReason,
          tasks: draft.plan.tasks.map(taskBrief),
          ready: readyTasks(draft.plan.tasks),
          blocked: blockedTasks(draft.plan.tasks),
          members: 0,
          // 不相关的新需求允许新建 run；但必须让队长看见「另有一个在跑的 run」，避免误以为自己改了旧计划。
          ...(activeOther === undefined ? {} : { activeRunId: activeOther }),
          note:
            `计划已保存；符合依赖与并发条件的任务会自动派发，无需再手动调用 dispatch。`
            + (activeOther === undefined
              ? ''
              : `当前会话还有在跑的 run ${activeOther}；若这次是对它的需求修订，请传 revise=true 与 runId=${activeOther}`),
        }
      },
    },
    {
      name: `${TOOL_PREFIX}dispatch`,
      description:
        '按依赖顺序派发就绪任务并创建成员（并发受 maxConcurrent 与宿主上限限制）。必须带 plan 返回的 runId。'
        + '**本工具受理后立即返回**（accepted/dispatching）：成员在后台创建，你不需要、也不应该在同一轮等待成员；'
        + '进度用 auto_team_status 查，失败了会在下一次返回里看到。'
        + '**幂等确认**：若计划已自动派发，本工具返回 `alreadyDispatched:true`，不会重复起人。',
      parameters: {
        type: 'object',
        properties: { runId: { type: 'string', description: 'auto_team_plan 返回的 runId（必填）' } },
        required: ['runId'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }

        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          return {
            ok: false,
            error:
              'auto_team_dispatch 必须带 runId：先调用 auto_team_plan 生成计划，再用它返回的 runId 派发（计划必须早于成员创建）。',
          }
        }

        // ① 同步预检：判据与面板 act('dispatch') 同源，不通过就原样回码并**不** kick。
        const admission = deps.bridge.precheckDispatch(sessionId, runId)
        if (!admission.ok) {
          // r16 AC-6：已自动派发 → **幂等确认**，不是错误。
          // 面板 act('dispatch') 继续用 `admissionOf` 的 PLAN_ALREADY_DISPATCHED（语义不变）；
          // 工具层只做翻译：不 kick、不调 bridge.act、不 spawn，成员数取真实快照（不预支新成员）。
          if (admission.code === 'PLAN_ALREADY_DISPATCHED') {
            const snapshot = deps.bridge.snapshot(sessionId)
            return {
              ok: true,
              accepted: true,
              dispatching: true,
              alreadyDispatched: true,
              runId: snapshot.runId ?? runId,
              planStatus: snapshot.planStatus,
              ready: [],
              tasks: snapshot.tasks.map(taskBrief),
              members: snapshot.members.map(memberBrief),
              notices: [DISPATCH_ALREADY_TEXT],
            }
          }
          return { ok: false, code: admission.code, error: admission.message }
        }

        // ② 受理：真正的 spawn 交给后台调度器（单飞/退避/四道闸都在它里面）。
        //    ⚠️ 受理分支里**不许 await 任何与 spawn 相关的东西**：一 await，队长轮就被拖住（AC-1）。
        if (deps.autoDispatch === undefined) {
          // 只有未装配的桩环境会走到这里（生产装配层必定接 autoDispatch）：退回 r13 同步语义，
          // 返回真实结果，但显式标 accepted:false —— 绝不把「没被后台受理」说成「已受理」。
          const result = await deps.bridge.act(sessionId, { type: 'dispatch', runId })
          const rejected = rejectedOf(result)
          if (rejected) return rejected
          const snapshot = result.snapshot
          return {
            ok: true,
            accepted: false,
            dispatching: false,
            runId: snapshot.runId,
            planStatus: snapshot.planStatus,
            ready: admission.ready,
            tasks: snapshot.tasks.map(taskBrief),
            members: snapshot.members.map(memberBrief),
            notices: [...(result.notices ?? []), DISPATCH_SYNC_NOTE],
          }
        }
        deps.autoDispatch(sessionId, runId, 'manual')

        // ③ 立即返回「已受理」：成员此刻还没创建，如实回快照里的既有成员，不预支结果。
        const snapshot = deps.bridge.snapshot(sessionId)
        return {
          ok: true,
          accepted: true,
          dispatching: true,
          runId: admission.runId,
          planStatus: snapshot.planStatus,
          ready: admission.ready,
          tasks: snapshot.tasks.map(taskBrief),
          members: snapshot.members.map(memberBrief),
          notices: [DISPATCH_ACCEPTED_TEXT],
        }
      },
    },
    {
      name: `${TOOL_PREFIX}status`,
      description:
        '读取当前会话的执行计划、成员状态、门禁证据、消息账本、记忆注入预算与角色列表。'
        + `默认精简：messages 只留最近 ${STATUS_MESSAGES_COMPACT_LIMIT} 条、单条正文截断 ${STATUS_MESSAGE_BODY_MAX} 字，`
        + '并给 messagesTotal 总数（要看全文就传 detail:\'full\'）。'
        + '**只读**：先查 `enabled`，确认开关打开后才决定是否 plan/dispatch；未启用时不要创建成员或计划。',
      parameters: {
        type: 'object',
        properties: {
          detail: {
            type: 'string',
            enum: ['compact', 'full'],
            description:
              `compact（默认）：消息只留最近 ${STATUS_MESSAGES_COMPACT_LIMIT} 条、正文截断 ${STATUS_MESSAGE_BODY_MAX} 字；`
              + `full：最近 ${STATUS_MESSAGES_FULL_LIMIT} 条、正文不截断`,
          },
          runId: {
            type: 'string',
            description: '不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它',
          },
          taskId: {
            type: 'string',
            description: '成员会话：指定自己名下的任务卡（不同 run 可能有同名 taskId，配合 runId 锁定）',
          },
        },
        required: [],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        const requestedRunId = runIdOf(args)
        const requestedTaskId =
          typeof args.taskId === 'string' && args.taskId.trim() !== '' ? args.taskId.trim() : undefined
        // 成员路径（t3）：先按本次请求把身份锁到 binding 所在的 run，再只读那一份 run；
        // 锁不到（taskId 不是自己的 / runId 不是绑定的那份）直接回明确原因，不猜活动 run。
        if (!deps.bridge.enabled(sessionId)) {
          const resolved = memberForRequest(deps, meta, requestedTaskId, requestedRunId)
          if (resolved === null) {
            // 非成员：保持既有先后（先报 run 不存在，再报未启用），文案一字不改。
            const targetError = runTargetError(deps.store, sessionId, requestedRunId)
            return targetError ?? { ok: false, error: NOT_ENABLED }
          }
          if (!resolved.ok) return resolved
          const member = resolved.member
          // 成员视图**只**回自己的任务：不回 members / memory / roles / 其它任务 / plan 全量。
          const evidence = member.task.evidence
          return {
            ok: true,
            view: 'member',
            runId: member.runId,
            taskId: member.task.id,
            task: {
              id: member.task.id,
              title: member.task.title,
              status: member.task.status,
              acceptance: member.task.acceptance,
              dependsOn: member.task.dependsOn,
              ...(evidence === undefined ? {} : { evidence }),
            },
            notice: '成员视角：只显示你自己被派发的任务；完成后用 auto_team_receipt 提交回执（门禁由宿主执行）。其它工具在成员会话不可用。',
          }
        }
        const targetError = runTargetError(deps.store, sessionId, requestedRunId)
        if (targetError) return targetError
        const snapshot: PanelSnapshot = deps.bridge.snapshot(sessionId, requestedRunId)
        // 默认精简：不传即 compact；只有显式 full 才回正文全文（默认值写死在实现里，schema 只是提示）。
        const detail = args?.detail === 'full' ? 'full' : 'compact'
        const limit = detail === 'full' ? STATUS_MESSAGES_FULL_LIMIT : STATUS_MESSAGES_COMPACT_LIMIT
        const messages = snapshot.messages.slice(-limit)
        // r64：返工/失败任务的解释段（读盘上真值：TaskDetailView 不带 review/lastDispatchError）。
        const runState = runForRework(deps.store, snapshot.runId)
        const reworkTasks = reworkTaskBriefsOf(runState)
        // r88：分配模式以盘上 plan 为准（旧计划/无字段时不补猜），快照投影仅作兜底。
        const allocation = runState?.plan.allocation ?? snapshot.allocation
        const allocationReason =
          runState?.plan.allocation === undefined ? snapshot.allocationReason : runState.plan.allocationReason
        return {
          ok: true,
          enabled: snapshot.enabled,
          runId: snapshot.runId,
          planStatus: snapshot.planStatus,
          plannedAt: snapshot.plannedAt,
          ...(allocation === undefined
            ? {}
            : { allocation, ...(allocationReason === undefined ? {} : { allocationReason }) }),
          progress: progressOf(snapshot.tasks),
          concurrency: snapshot.concurrency,
          tasks: snapshot.tasks.map((task) => ({
            ...taskBrief(task),
            // r33：待回执是宿主算好的事实（快照行自带），客户端/队长不要自己推。
            awaitingReceipt: task.awaitingReceipt,
            evidence: task.evidence
              ? { exitCode: task.evidence.exitCode, command: task.evidence.command, at: task.evidence.at }
              : undefined,
          })),
          members: snapshot.members,
          detail,
          messages: messages.map((message) => messageBrief(message, detail === 'full' ? null : STATUS_MESSAGE_BODY_MAX)),
          messagesTotal: snapshot.messages.length,
          messagesShown: messages.length,
          messagesTruncated: snapshot.messages.length > messages.length,
          routeAudits: snapshot.routeAudits,
          // r14 AC-3：「后台派发到底发生了什么」——受理制之后这是唯一能解释「已接受派发但没人起来」的窗口。
          // 只报最近 ≤5 条（内存态，进程重启即空）：它不是账本，而是「刚才那几次」。
          dispatch: (deps.dispatchReports?.(sessionId) ?? []).map((report) => ({
            cause: report.cause,
            attempted: report.attempted,
            started: report.started,
            failed: report.failed,
            skipped: report.skipped,
            errors: report.errors,
            ...(report.reason === undefined ? {} : { reason: report.reason }),
          })),
          memory: {
            injectedChars: snapshot.memory.injectedChars,
            budget: snapshot.memory.budget,
            truncated: snapshot.memory.truncated,
            files: snapshot.memory.files.map((file) => `${file.track}/${file.name}`),
          },
          roles: snapshot.roles.map((role) => ({ id: role.id, name: role.name, model: role.model })),
          // r64：**没有就缺席**（空数组会把「没人卡住」伪装成「有一个空段」，模型会当成异常读）。
          ...(reworkTasks.length === 0 ? {} : { reworkTasks }),
        }
      },
    },
    {
      name: `${TOOL_PREFIX}message`,
      description: '给指定成员发直达消息（按 taskId 或成员名定位）。成员可续聊；中断后用同一成员继续。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '按任务定位成员' },
          memberName: { type: 'string', description: '按成员名定位（优先于 taskId）' },
          text: { type: 'string' },
          runId: {
            type: 'string',
            description: '不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它',
          },
        },
        required: ['text'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }
        const runId = runIdOf(args)
        const targetError = runTargetError(deps.store, sessionId, runId)
        if (targetError) return targetError

        const text = typeof args.text === 'string' ? args.text : ''
        if (text.trim() === '') return { ok: false, error: 'text 不能为空' }
        const taskId = typeof args.taskId === 'string' && args.taskId.trim() !== '' ? args.taskId.trim() : undefined
        const memberName = typeof args.memberName === 'string' ? args.memberName.trim() : ''

        // t3：传了 runId 就只在那一份 run 的成员里找，找不到即 NOT_FOUND —— 不许跨 run 退避。
        const snapshot = deps.bridge.snapshot(sessionId, runId)
        const byName = memberName === '' ? undefined : snapshot.members.find((member) => member.name === memberName)
        if (memberName !== '' && !byName) {
          return {
            ok: false,
            code: 'NOT_FOUND',
            error: `找不到成员 ${memberName}：可用成员 ${snapshot.members.map((m) => m.name).join('、') || '（无）'}`,
          }
        }
        const memberId = byName?.memberId

        const result = await deps.bridge.act(sessionId, { type: 'message', memberId, taskId, text }, runId)
        const rejected = rejectedOf(result)
        if (rejected) return rejected
        return { ok: true, notices: result.notices }
      },
    },
    {
      name: `${TOOL_PREFIX}receipt`,
      description:
        '提交任务回执：跑该任务的验收命令（门禁），通过则任务完成、失败则转返工并把证据回发给同一成员。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '任务 id' },
          note: { type: 'string', description: '成员自述（写入证据说明）' },
          plainSummary: {
            type: 'string',
            description:
              '任务结束时必须填写：用最直白易懂的中文 1–2 句说清做了什么、结果如何，给不懂技术的人看；'
              + '不要写文件路径、命令、代码标识符或术语',
          },
          redProof: {
            type: 'object',
            description:
              '先红证明（任务带 requireRedProof 时必填）：在没有修复的代码上运行新测试、退出码非 0 的证据；'
              + '{command, exitCode, tail, at}，at 为证据产生时刻的 epoch 毫秒',
            properties: {
              command: { type: 'string', description: '执行的红证命令（非空，≤2000 字符）' },
              exitCode: { type: ['number', 'null'], description: '红证命令的退出码；必须是非 0 数字（0/null 不算先红）' },
              tail: { type: 'string', description: '输出尾部（≤4000 字符）' },
              at: { type: 'number', description: '证据产生时刻（epoch 毫秒）' },
            },
            required: ['command', 'exitCode', 'tail', 'at'],
            additionalProperties: false,
          },
          runId: {
            type: 'string',
            description: '不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它',
          },
        },
        required: ['taskId'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        const requestedTaskId = typeof args.taskId === 'string' ? args.taskId.trim() : ''
        const requestedRunId = runIdOf(args)
        // 队长路径完全不变；未启用时才尝试成员身份 —— 且开关关闭的 run 里成员也不放行
        // （memberSelfServiceOf 与 status 同一谓词）。放行后仍由 bridge.act 走同一道门禁。
        // 身份解析带上本次请求的 taskId：复用成员有多条绑定时，命中「本请求那张卡」而不是首张。
        // r91：同时带 runId，并在该 run 里允许按 plan.task.memberId 归属认领丢失 binding 的本人卡。
        const leaderMode = deps.bridge.enabled(sessionId)
        const member = leaderMode ? null : memberSelfServiceOf(deps, meta, requestedTaskId, requestedRunId)
        if (!leaderMode && member === null) return { ok: false, error: NOT_ENABLED }

        const taskId = requestedTaskId
        if (taskId === '') return { ok: false, error: 'taskId 不能为空' }
        // 成员只能提交自己被派发任务的回执：传别人的任务一律 FORBIDDEN（不跑门禁、不碰账本）。
        // 文案直接带「本次请求的 taskId + 名下任务列表」：复用成员拿第二张卡时能一眼对上号。
        if (member !== null && taskId !== member.binding.taskId) {
          const owned = memberTaskIdsOf(deps, member)
          const ownedText = owned.length === 0 ? '（无）' : owned.join('、')
          return {
            ok: false,
            code: 'FORBIDDEN',
            error:
              `只能提交被派发给自己的任务回执：本次请求的 taskId 为「${taskId}」，`
              + `你名下任务为 ${ownedText}；${taskId} 不是你被派发的任务`,
          }
        }
        const note = typeof args.note === 'string' && args.note.trim() !== '' ? args.note : undefined
        const plainSummary =
          typeof args.plainSummary === 'string' && args.plainSummary.trim() !== '' ? args.plainSummary : undefined
        const redProof =
          args.redProof === undefined ? undefined : (args.redProof as RedProofEvidence)

        // 成员的门禁必须落在 run 所属会话上：成员的 agent id 不是任何一份 run 的 sessionId。
        const targetSessionId = member === null ? sessionId : member.sessionId
        // t3：传了 runId 就只在那份 run 上跑门禁（同一道 preflightGate + acceptance）。
        const runId = requestedRunId
        const targetError = runTargetError(deps.store, targetSessionId, runId)
        if (targetError) return targetError
        const result = await deps.bridge.act(
          targetSessionId,
          { type: 'receipt', taskId, note, plainSummary, redProof },
          runId,
        )
        const rejected = rejectedOf(result)
        if (rejected) return rejected

        const task = result.snapshot.tasks.find((item) => item.id === taskId)
        return {
          ok: true,
          taskId,
          status: task?.status,
          evidence: task?.evidence
            ? {
                command: task.evidence.command,
                exitCode: task.evidence.exitCode,
                tail: task.evidence.tail,
                artifacts: task.evidence.artifacts,
              }
            : undefined,
          notices: result.notices,
        }
      },
    },
    {
      name: `${TOOL_PREFIX}review`,
      description:
        '人工验收结论：只下结论，不跑命令，不写代码。'
        + 'verdict=pass 任务完成并写入验收记录；verdict=fail 打回返工（attempts+1，并把 reasons 逐条作为必改项发回原作者）。'
        + '任务必须处于待验收（review）；评审人不得是原作者 —— 不能验自己写的任务。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '待验收任务 id' },
          verdict: { type: 'string', enum: ['pass', 'fail'], description: 'pass=通过（完成）；fail=打回返工' },
          reasons: {
            type: 'array',
            items: { type: 'string' },
            description: '结论理由；fail 时每条都作为返工必改项发回原作者',
          },
          runId: {
            type: 'string',
            description: '不传 = 当前会话的活动运行（最近一个未终止的 run）；跨 run 收口时传它',
          },
        },
        required: ['taskId', 'verdict'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        const requestedRunId = runIdOf(args)
        const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : ''
        const leaderMode = deps.bridge.enabled(sessionId)
        // 旧优先级先保住：非成员（开关关闭 / 无绑定）一律先回 NOT_ENABLED，不能因为参数
        // 缺失就换一句「taskId 不能为空」——r30 ⑤ 逐字钉着这条文案。
        // r91：身份解析带请求 taskId/runId（丢失 binding 的本人卡按 plan.memberId 归属仍可解析）。
        if (!leaderMode && memberSelfServiceOf(deps, meta, taskId, requestedRunId) === null) {
          return { ok: false, error: NOT_ENABLED }
        }
        if (taskId === '') return { ok: false, error: 'taskId 不能为空' }
        // verdict 只接受 pass|fail：面板/脚本塞别的字符串时不能当成 pass 静默放行。
        if (args.verdict !== 'pass' && args.verdict !== 'fail') {
          return { ok: false, error: 'verdict 只接受 pass 或 fail' }
        }
        const verdict = args.verdict
        const reasons = (Array.isArray(args.reasons) ? args.reasons : [])
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter((item) => item !== '')

        // t3/t18：成员路径先把身份锁到 binding 所在的那份 run。复核身份不要求目标 taskId 等于
        // binding.taskId（自动召集的 QA 成员绑在 pending[0] 上，却要验整批 t3/t4…）；runId 不匹配
        // 或目标任务不在本 run 内仍回明确原因，绝不落到活动 run 去操作同名的 t1。
        let member: MemberIdentityView | null = null
        if (!leaderMode) {
          const resolved = memberForReviewRequest(deps, meta, taskId, requestedRunId)
          if (resolved === null) return { ok: false, error: NOT_ENABLED }
          if (!resolved.ok) return resolved
          member = resolved.member
        }

        // 成员的动作必须落在 run 所属会话上（成员的 agent id 不是任何一份 run 的 sessionId），
        // 且 runId 锁死在 binding 所在的那份；队长/面板路径沿用「不传 = 活动 run」。
        const targetSessionId = member === null ? sessionId : member.sessionId
        const runId = member === null ? requestedRunId : member.runId
        const targetError = runTargetError(deps.store, targetSessionId, runId)
        if (targetError) return targetError

        const result = await deps.bridge.act(
          targetSessionId,
          { type: 'reviewTask', taskId, verdict, reasons },
          runId,
          // 调用方成员身份只从这里进 bridge：「不能验自己写的任务」靠它区分谁在下结论。
          member === null ? undefined : { memberId: member.binding.memberId },
        )
        const rejected = rejectedOf(result)
        if (rejected) return rejected

        const task = result.snapshot.tasks.find((item) => item.id === taskId)
        return {
          ok: true,
          runId: result.snapshot.runId ?? runId,
          taskId,
          status: task?.status,
          review: task?.review,
          notices: result.notices,
        }
      },
    },
    {
      name: `${TOOL_PREFIX}memory`,
      description:
        '读写团队记忆（双轨 md）：track=public 为跨项目公共记忆，track=project 为当前项目记忆。'
        + 'write 支持 importance（P0 铁律 / P1 教训 / P2 默认）与 topic；正文按主题文件合并、自动判重并受每文件 40 条配额约束。'
        + 'action=expand 按内联索引里的 ID（mem://<track>/<stem>#<hash12>）取回原文——上下文里只内联了 ID+标题+首句，'
        + '要读完整内容必须显式展开，不要凭标题猜正文。'
        + 'action=curate 把旧 run-*.md / lessons-*.md 的失败证据提炼进 pitfalls.md，dryRun 缺省 true：先预览，再 dryRun:false 执行。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'read', 'write', 'expand', 'curate'] },
          track: { type: 'string', enum: ['public', 'project'] },
          name: { type: 'string', description: 'write 时的主题/文件名（如 pitfalls 或 pitfalls.md）；read 时是文件名' },
          body: { type: 'string', description: '兼容旧写入（与 text 二选一）' },
          text: { type: 'string', description: '新写入；单条，或多行（每行一条）' },
          importance: { type: 'string', enum: ['P0', 'P1', 'P2'], description: '缺省 P2' },
          topic: { type: 'string', description: '显式主题 id；缺省按正文路由' },
          supersedes: { type: 'string', description: '要取代的旧正文（只能配一条正文）' },
          id: { type: 'string', description: 'action=expand 的记忆 ID（mem://<track>/<stem>#<hash12>，来自内联索引）' },
          depth: { type: 'number', description: 'action=expand 顺着关联 ID 继续展开的跳数（1~2，缺省 1）' },
          dryRun: { type: 'boolean', description: 'action=curate 的预演开关，缺省 true（不写盘）' },
        },
        // expand 只需要 id（track/name 由 ID 自带）：把它俩设成 required 会逼模型为展开动作编一个 track。
        // read/write 缺 name 的情况下面按业务拒绝，原因文案反而更可读。
        required: ['action'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }

        const track = args.track === 'public' ? 'public' : 'project'
        const name = typeof args.name === 'string' ? args.name.trim() : ''

        if (args.action === 'list') {
          const snapshot = deps.bridge.snapshot(sessionId)
          return {
            ok: true,
            budget: snapshot.memory.budget,
            injectedChars: snapshot.memory.injectedChars,
            truncated: snapshot.memory.truncated,
            files: snapshot.memory.files,
            quotas: snapshot.memory.quotas,
            legacyFileCount: snapshot.memory.legacyFileCount,
            inline: snapshot.memory.inline ?? [],
            omitted: snapshot.memory.omitted ?? [],
            // r22：落点与退化原因随 list 一起给出（「记忆写在哪个项目」必须可见）。
            projectDir: snapshot.memory.projectDir,
            ...(snapshot.memory.workspace === undefined ? {} : { workspace: snapshot.memory.workspace }),
            ...(snapshot.memory.degraded === true
              ? { degraded: true, degradeReason: snapshot.memory.degradeReason }
              : {}),
          }
        }

        if (args.action === 'expand') {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (id === '') {
            return { ok: false, code: 'EXPAND_BAD_ID', error: 'expand 需要 id（形如 mem://project/<文件名>）' }
          }
          const depth = typeof args.depth === 'number' ? args.depth : undefined
          const expanded = deps.bridge.expandMemory(id, depth, sessionId)
          if (expanded.error !== undefined) return { ok: false, error: expanded.error }
          // 失败码原样透出（AC-11）：模型要能区分「ID 写错 / 越权 / 不存在 / 跳数超限」，
          // 压成一句「展开失败」它只会盲试。
          const payload = expanded.data
          // 条目级 ID：正文就是一条 renderEntry 结果，顺手把它解析成结构化字段给模型看
          // （整文件展开时 body 是多行文件内容，解析不出单条，就不额外加字段）。
          const single =
            payload.code === 'OK' && payload.track !== null && payload.name !== null
              ? parseEntryFile(payload.body, {
                  track: payload.track,
                  file: payload.name,
                  now: deps.now(),
                  fallbackAt: deps.now(),
                }).entries
              : []
          // 行首形态：活动条目 `- [P1] …`；tombstone `- ~~[P1] …~~`。`[P012]` 是字符类，
          // 只能匹配单个字符 P/0/1/2，认不出字面 `[P1]`（D2），必须写成 `P[012]`。
          const entry = single.length === 1 && /^- (?:\[P[012]\]|~~\[P[012]\])/.test(payload.body.trim()) ? single[0] : undefined
          return {
            ok: payload.code === 'OK',
            code: payload.code,
            message: payload.message,
            id: payload.id,
            track: payload.track,
            name: payload.name,
            body: payload.body,
            chars: payload.chars,
            truncated: payload.truncated,
            depth: payload.depth,
            related: payload.related,
            ...(entry === undefined
              ? {}
              : {
                  level: entry.level,
                  revisions: entry.revisions,
                  source: entry.source,
                  at: entry.at,
                }),
          }
        }

        if (args.action === 'curate') {
          // 工具不能默认改盘：dryRun 缺省 true。失败时 act 仍算过快照（面板列表不被清空）。
          const dryRun = args.dryRun !== false
          const acted = await deps.bridge.act(sessionId, { type: 'curateMemory', track, dryRun })
          const rejected = rejectedOf(acted)
          if (rejected) return rejected
          return { ok: true, report: acted.curation, notices: acted.notices }
        }

        if (args.action === 'read') {
          if (name === '') return { ok: false, error: 'name 不能为空' }
          const read = await deps.bridge.readMemoryFile(track, name, undefined, sessionId)
          if (read.error !== undefined) return { ok: false, error: read.error }
          return { ok: true, ...read.data }
        }

        // ---- write：条目级 upsert/supersede ----
        const text = typeof args.text === 'string' ? args.text : undefined
        const body = typeof args.body === 'string' ? args.body : undefined
        if (text !== undefined && body !== undefined && text !== body) {
          return { ok: false, code: 'BAD_REQUEST', error: 'text 与 body 只能给一个' }
        }
        const raw = text ?? body ?? ''

        const topicCatalog = topicCatalogOf(track)
        const allowed = topicCatalog.map((spec) => spec.id)
        let topic: MemoryTopicId | undefined
        if (name !== '') {
          const bare = name.replace(/\.md$/i, '')
          if (!allowed.includes(bare as MemoryTopicId)) {
            return {
              ok: false,
              code: 'BAD_TOPIC',
              error: `主题「${name}」不在${track === 'project' ? '项目' : '公共'}轨的允许列表里；允许：${allowed.join('、')}`,
            }
          }
          topic = bare as MemoryTopicId
        }
        if (args.topic !== undefined) {
          const rawTopic = String(args.topic).trim().replace(/\.md$/i, '')
          if (!allowed.includes(rawTopic as MemoryTopicId)) {
            return {
              ok: false,
              code: 'BAD_TOPIC',
              error: `主题「${rawTopic}」不在${track === 'project' ? '项目' : '公共'}轨的允许列表里；允许：${allowed.join('、')}`,
            }
          }
          if (topic !== undefined && topic !== rawTopic) {
            return {
              ok: false,
              code: 'BAD_TOPIC',
              error: `name 与 topic 指向不同主题：${topic} / ${rawTopic}（只给一个即可）`,
            }
          }
          topic = rawTopic as MemoryTopicId
        }

        const level: MemoryLevel =
          args.importance === 'P0' || args.importance === 'P1' || args.importance === 'P2'
            ? args.importance
            : 'P2'
        if (args.importance !== undefined && args.importance !== 'P0' && args.importance !== 'P1' && args.importance !== 'P2') {
          return { ok: false, code: 'BAD_REQUEST', error: `importance 只能是 P0/P1/P2（收到「${String(args.importance)}」）` }
        }

        // 多行 = 多条；跳过空行/标题/围栏/分隔线，最多 20 条（兼容旧上限）。
        const lines = raw
          .split('\n')
          .map((line) => line.trim())
          .filter(
            (line) =>
              line !== '' &&
              !/^#{1,6}\s/.test(line) &&
              !/^(?:```|~~~)/.test(line) &&
              !/^(?:-{3,}|\*{3,}|_{3,})$/.test(line),
          )
        if (lines.length === 0) return { ok: false, code: 'BAD_TEXT', error: '正文不能为空' }
        const supersedes = typeof args.supersedes === 'string' ? args.supersedes.trim() : ''
        if (supersedes !== '' && lines.length !== 1) {
          return { ok: false, code: 'BAD_REQUEST', error: 'supersedes 只能配一条正文' }
        }
        const at = deps.now()
        const drafts: EntryDraft[] = lines.slice(0, MEMORY_LINES_PER_TASK).map((line) => ({
          track,
          text: line,
          level,
          source: '队长',
          at,
          ...(topic === undefined ? {} : { topic }),
          ...(supersedes === '' ? {} : { supersedes }),
        }))
        const mutated = deps.bridge.mutateMemory(track, drafts, sessionId)
        if (!mutated.ok) return { ok: false, code: mutated.code, error: mutated.message }
        return {
          ok: true,
          track,
          written: drafts.length,
          added: mutated.added,
          updated: mutated.updated,
          revived: mutated.revived,
          superseded: mutated.superseded,
          topics: mutated.topics,
          entries: mutated.entries,
          evicted: mutated.evicted,
          notices: mutated.notices,
          truncated: lines.length > MEMORY_LINES_PER_TASK,
        }
      },
    },
    {
      name: `${TOOL_PREFIX}role`,
      description: '查看或修改角色（含为角色指定 provider/model）。内置角色可改不可删。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'save', 'remove'] },
          role: {
            type: 'object',
            description: '角色对象（save 时必填）',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              duty: { type: 'string' },
              skillIds: { type: 'array', items: { type: 'string' } },
              model: {
                type: 'object',
                properties: {
                  provider: { type: 'string' },
                  model: { type: 'string' },
                  reasoningEffort: { type: 'string', enum: ['low', 'medium', 'high'] },
                },
              },
            },
            required: ['id', 'name'],
          },
          roleId: { type: 'string' },
        },
        required: ['action'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }

        if (args.action === 'list') {
          return {
            ok: true,
            roles: deps.roles.list().map((role) => ({
              id: role.id,
              name: role.name,
              duty: role.duty,
              skillIds: role.skillIds,
              model: role.model,
              builtin: role.builtin,
              modelNote: role.model ? undefined : '未指定模型：按会话默认模型派发',
            })),
          }
        }

        if (args.action === 'remove') {
          const roleId = typeof args.roleId === 'string' ? args.roleId.trim() : ''
          if (roleId === '') return { ok: false, error: 'roleId 不能为空' }
          const result = await deps.bridge.act(sessionId, { type: 'deleteRole', roleId })
          const rejected = rejectedOf(result)
          if (rejected) return rejected
          return { ok: true, roleId, notices: result.notices }
        }

        const role = args.role as Parameters<RoleRepo['save']>[0] | undefined
        if (!role) return { ok: false, error: 'save 需要 role 对象' }
        const result = await deps.bridge.act(sessionId, { type: 'saveRole', role })
        const rejected = rejectedOf(result)
        if (rejected) return rejected
        return { ok: true, role: deps.roles.get(role.id), notices: result.notices }
      },
    },
    {
      name: `${TOOL_PREFIX}add_tasks`,
      description:
        '往**已存在的**计划里追加任务（同一个 runId：不新建 run、面板不跳回空白）——'
        + '任务跑到一半又想到新活时用它，不要重新 auto_team_plan。'
        + '幂等：内容完全相同的条目进 skipped、added 为空、任务总数不变；'
        + '原子：任一条验收为空 / 写域非法 / 依赖不存在或成环，整批拒绝且一条都不落盘。'
        + '追加出来的任务一律处于待派发，下一次 auto_team_dispatch 会连它们一起捕获。'
        + `验收命令必须真能执行（exit 0 才算过），可直接用：${ACCEPTANCE_TEMPLATES.join(' / ')}（尖括号换成实际值）。`,
      parameters: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'auto_team_plan 返回的 runId（必填；追加不会新建 run）' },
          tasks: {
            type: 'array',
            description: '要追加的任务（id 缺省按 t<next> 递增；依赖可指向既有任务或同批任务）',
            items: TASK_ITEM_SCHEMA,
          },
        },
        required: ['runId', 'tasks'],
      },
      async handler(args, meta) {
        const sessionId = sessionOf(meta)
        if (!deps.bridge.enabled(sessionId)) return { ok: false, error: NOT_ENABLED }

        const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
        if (runId === '') {
          return {
            ok: false,
            code: 'NO_PLAN',
            error:
              'auto_team_add_tasks 必须带 runId：追加是「改变既有计划」而不是新建 run。先 auto_team_plan 拿 runId（或 auto_team_status 读当前的）。',
          }
        }
        const state = deps.store.load(runId)
        if (!state || state.plan.sessionId !== sessionId) {
          return {
            ok: false,
            code: 'NOT_FOUND',
            error: `找不到运行 ${runId}：当前会话没有这个 runId（本工具不会新建 run，请先 auto_team_plan）`,
          }
        }

        const rawTasks = Array.isArray(args.tasks) ? (args.tasks as PlanDraftTask[]) : []
        if (rawTasks.length === 0) {
          return { ok: false, code: 'BAD_REQUEST', error: 'tasks 不能为空：追加至少要带 1 条任务' }
        }

        const scoped = normalizeDraftScopes(rawTasks)
        if (!scoped.ok) return { ok: false, code: 'BAD_REQUEST', error: scoped.error }

        // 空验收：整批拒绝，且**在 save 之前**返回 —— AC-6 的判据是「store 内容逐字不变」。
        const emptyAcceptance = emptyAcceptanceOf(
          scoped.tasks.map((task, index) => ({
            id: draftIdOf(task, index),
            title: (task.title ?? '').trim(),
            acceptance: (task.acceptance ?? '').trim(),
            writeScopes: task.writeScopes,
          })),
          deps.scripts,
        )
        if (emptyAcceptance !== null) return { ok: false, code: 'BAD_REQUEST', error: emptyAcceptance }

        const extended = extendPlan(state.plan, scoped.tasks, deps.now())
        if (!extended.ok) {
          // 已取消/已终止的计划：extendPlan 的 reason 没有 runId，这里补齐（AC-10）。
          return { ok: false, code: 'BAD_REQUEST', error: closedRunReason(state.plan, runId) ?? extended.reason }
        }
        // 全被跳过时**不动盘**：幂等判据是连文件字节都不变，而不是「写一遍相同内容」。
        if (extended.added.length > 0) deps.store.save({ ...state, plan: extended.plan })
        // r13 AC-8：追加成功后同样零点击自动派发（新任务立刻进入就绪队列）。
        if (extended.added.length > 0) deps.autoDispatch?.(sessionId, extended.plan.runId, 'tasks-added')

        return {
          ok: true,
          runId: extended.plan.runId,
          added: extended.added,
          skipped: extended.skipped,
          tasks: extended.plan.tasks.length,
          ready: readyTasks(extended.plan.tasks),
          note:
            extended.added.length === 0
              ? '所有条目与既有任务内容相同，已跳过（计划未改动，runId 不变）。'
              : '已追加进同一个计划（runId 不变）；下一次 auto_team_dispatch 会连新任务一起捕获。',
        }
      },
    },
  ]
}

/** 注册全部工具（宿主缺 tools 服务时由 adapters 静默跳过）。 */
export function registerTools(ctx: HostContext, deps: ToolsDeps): void {
  for (const spec of buildToolSpecs(deps)) registerTool(ctx, spec)
}

/** 供 QA 与单测使用的「未启用」文案（唯一来源，避免两处措辞漂移）。 */
export const NOT_ENABLED_MESSAGE = NOT_ENABLED

export type { RejectionCode }
