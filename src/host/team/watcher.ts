/**
 * 成员存活对账（AC-18 的**反面目标**靠这里才可能成立）。
 *
 * 面板显示的成员状态如果只由 `task.status` 推导，那么「把成员进程杀掉」这件事
 * 在界面上永远不可见：任务还是 running，胶囊还是「运行中」，直到用户点开发现没动静。
 * 浏览器看不见的时候（面板没开）也必须对账，所以轮询在 host 侧，不在 client 侧。
 *
 * 宿主只有 4 个状态（running / provisioning / inactive / failed，或缺席），
 * 本项目有 7 个成员态；**映射只允许写在这一个文件里**（bridge.toMemberStatus 是展示层的映射，
 * 这里是持久层对任务的映射），组件里禁止再写第二张表。
 */
import type { RunState } from '../store.ts'
import type { RunsStore } from '../store.ts'
import { PLAN_TERMINAL_STATUSES, STALL_ALERTS_LIMIT } from '../store.ts'
import type { ActivityEvent, AutoTeamSettings, MemberListSource, PlanTask, RunSummary } from '../../shared/types.ts'
import {
  GATE_RETRY_COOLDOWN_MS,
  GATE_TIMEOUT_MAX_STREAK,
  GATE_TIMEOUT_MS,
  MAX_ATTEMPTS,
  STALL_MS,
  STEP_BUDGET,
  STEP_REMINDER_AT,
  WATCHER_INTERVAL_MS,
} from '../config.ts'
import { escalatedGateTimeoutMsOf, gateTimeoutStreakExhausted, gateVerdictOf } from '../gate/verdict.ts'
import { applyReceipt, needsReviewOf, stampTaskTime, withGateUnknownAlert } from './dispatch.ts'
import { appendMessage, makeMessage } from './messages.ts'
import { releaseScopes } from './scope-locks.ts'
import { isSilentFinish, silentFinishBodyOf, withSilentFinish, withoutSilentFinish } from './silent-finish.ts'
import { clearAlerted, stallOf, stallSentence } from './stall.ts'

/** 宿主成员行：只信任这三个字段，其余一律不读（宿主形状可能变，见 adapters）。 */
export interface HostMember {
  id: string
  name: string
  status: string
}

export interface WatcherDeps {
  store: RunsStore
  /**
   * 宿主成员名单。`rootId` = 本次 run 的 `plan.sessionId`（subagent 树的根）：
   * r36 起必须传它 —— 定时器回调不在任何 initiator 边界内，按 caller 求 root 会恒抛 `NO_CALLER`。
   */
  listMembers(rootId?: string): Promise<HostMember[]>
  /**
   * 名单不可得时的告警出口（r36）：不再静默吞错。
   * 同一种错误只在状态变化时报一次（由本文件去重），装配层接到宿主 warn / 面板降级通道。
   */
  onWarn?(message: string): void
  now?(): number
  intervalMs?: number
  /**
   * 停滞阈值（毫秒）。缺省取 `config.STALL_MS`；装配层显式传参便于演练/演练阈值，
   * 判定本身不读常量（AC-13：判定实现只有一个，阈值只做参数）。
   */
  stallMs?: number
  /**
   * 返工上限（r7 AC-13 的 settings 生效点）。缺省取 `config.MAX_ATTEMPTS`；
   * 与 `stallMs` 同一条纪律：判定实现只有一个，上限只做参数。
   */
  maxAttempts?: number
  /**
   * r90：单个 await 步（派发 tick / 名单 / 提醒 / 轮询 / 单 run 对账）的等待上限（毫秒）。
   * 缺省 10s；`0`/非法 = 不设上限（仅测试用）。超时必须告警并释放本轮 `busy`，下一拍照常工作。
   */
  awaitTimeoutMs?: number
  /** r90：门禁超时（残留 gate 宽限期基数；缺省 `config.GATE_TIMEOUT_MS`）。 */
  gateTimeoutMs?: number
  /**
   * r65：人工验收策略（`settings.reviewPolicy`）。门禁悬空自愈「complete」时与正常回执
   * 同一条口径（`needsReviewOf`）：命中 `src/` 的改动先转 `review`，否则直接 `done`。
   * 缺省 = `needsReviewOf` 的缺省档（`code`）。
   */
  reviewPolicy?: AutoTeamSettings['reviewPolicy']
  /** 对账发生变更时的回调（宿主装配层用它刷新快照/打点，不在这里硬编码）。 */
  onReconciled?(state: RunState): void
  /**
   * 每轮对账之后的 Trigger 轮询兜底（AC-18 / r5）。
   *
   * 挂在**既有的 1500ms tick** 上，不新增 `setInterval`（AC-20：定时器仍只有本文件一处）；
   * 判定口径在 `team/trigger-bus.ts`，这里只是「有节奏地叫它一次」，不做任何判定。
   * 抛错必须被吞掉：轮询失败不能打断成员存活对账（那会让「成员死了」永远报不出来）。
   */
  onPoll?(state: RunState): Promise<void>
  /**
   * 每轮 tick **开头无条件**驱动一次自动派发（t4 病因修复）。
   *
   * 为什么不能只挂在 `onPoll` 上：下面的循环对「只剩 pending、没有 running/gate/interrupted/paused
   * 任务」的 run 直接 `continue`（本 tick 对它无事可做），而 `onPoll` 只在 active 分支里调 ——
   * 于是一个「从没派出去过」或「上一拍派发失败」的 run 永远拿不到下一次自动派发，残留 pending
   * 卡片永远挂着。派发判定仍全在 `autoDispatcher.tick()` 里，这里只是「每 1500ms 叫它一次」，
   * 不新增定时器（AC-20：定时器仍只有本文件一处）。
   *
   * 抛错必须被吞掉：派发失败不能打断成员存活对账（那会让「成员死了」永远报不出来）。
   */
  onDispatchTick?(): Promise<void>
  /**
   * r39：步数提醒阈值（成员本次任务累计工具调用数）。缺省 `config.STEP_REMINDER_AT`；
   * **0 = 关闭**。判定实现只有一个，阈值只做参数（与 `stallMs` / `maxAttempts` 同一纪律）。
   */
  stepReminderAt?: number
  /**
   * 给成员发一条直达消息（r39 步数提醒的唯一出口）。
   *
   * 未装配时**静默跳过**：老宿主读不到工具事件 → `progress[memberId].calls` 恒缺席 →
   * 本来就不会产生候选；单测桩不传本端口时同样什么都不发生（与 progress 同一降级口径）。
   * 抛错/`ok:false` 时**不落账**，下一轮 tick 自然重试（提醒不是护栏，失败绝不打断对账）。
   */
  sendMemberMessage?(
    memberId: string,
    text: string,
    /** 队长会话 id（run 的 `plan.sessionId`）：定时器回调没有 initiator，靠它取活 caller。 */
    sessionId?: string,
  ): Promise<{ ok: boolean; error?: string }>
}

/** r90：watcher 内部 await 的缺省等待上限（毫秒）。 */
export const WATCHER_AWAIT_TIMEOUT_MS = 10_000

/**
 * r90：给一个可能永不 resolve 的 Promise 加等待上限。
 *
 * 超时只让等待方拿到 Error（含「等待超时」字样），底层 Promise 不会被取消，但它的后续
 * settle 已被 race 接管，不会变成未处理拒绝。调用方负责把超时转成可见告警并释放 busy。
 */
export async function withAwaitTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} 等待超时（${Math.round(timeoutMs)}ms）`))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export interface ReconcileResult {
  state: RunState
  changed: number
}

export interface MemberWatcher {
  tick(): Promise<number>
  start(): void
  stop(): void
  /**
   * r40 D1：某个 root（= `plan.sessionId`）最近一次取成员名单的结果。
   *
   * 纯内存态，**不落盘**（重启后缺省 = 还没对账过，面板显示不可得而不是假装 ok）。
   * `rootId` 缺省 = 最近一条记录（给「还不知道会话 id」的调用方兜底）。
   */
  memberListHealth(rootId?: string): MemberListSource | undefined
}

/**
 * P0-2（r70）：已收口的 run 是否可以直接跳过对账 —— 只认「summary 说 `active === false` **且**
 * 计划显式处于终态（terminated/cancelled）」。`active` 缺失（旧文件）不跳过；paused/rework/gate/
 * interrupted 的 run 因仍有未终结任务而 `active === true`，同样不跳过。哨兵值保持保守：
 * 宁可多 load 一次，也不把可能仍需对账的 run 静默漏掉。
 */
export function summaryIsSettled(summary: Pick<RunSummary, 'active' | 'status'>): boolean {
  return summary.active === false && (summary.status === 'terminated' || summary.status === 'cancelled')
}

/**
 * 把宿主成员名单对账到任务状态：
 *  - 成员缺席 / inactive / failed → 任务 `interrupted`（attempts 用尽则 `failed`）；
 *  - 成员重新出现（running / provisioning）→ 中断态任务恢复 `running`；
 *  - 拿不到成员行（status 未知）→ **不动**：未知不等于死亡，误杀比漏报更伤。
 *
 * 只处理 running / gate / interrupted 三类任务：done / failed 是终态；rework 不在本函数的
 * 「存活对账」口径里（返工是等下一轮派发，不是等成员活着），它的孤儿兜底见
 * `sweepOrphanRework`（同一个 tick 里调用）。
 *
 * `paused`（团队级冻结 + r37 任务级暂停）天然不在这三类里 —— **这是有意的**：暂停不是死亡，
 * 不能因为「成员静默」就把暂停的卡判成 interrupted/failed；解冻由 `resumeTeam` / `resumeTask` 负责。
 */
export function reconcileMembers(
  state: RunState,
  members: HostMember[],
  now?: number,
  /** 返工上限（r7 AC-13 的 settings 生效点）：缺省 `config.MAX_ATTEMPTS`，常量值不变。 */
  maxAttempts?: number,
): ReconcileResult {
  const limit = maxAttempts ?? MAX_ATTEMPTS
  const at = now ?? Date.now()
  let next = state
  let changed = 0

  for (const task of next.plan.tasks) {
    if (task.status !== 'running' && task.status !== 'gate' && task.status !== 'interrupted') continue

    const binding = next.bindings.find((item) => item.taskId === task.id && !item.retired)
    const member = binding
      ? members.find((row) => row.id === binding.memberId || row.name === binding.name)
      : undefined

    if (!member) {
      if (task.status === 'interrupted') continue
      const exhausted = (task.attempts ?? 0) >= limit
      next = patch(next, task.id, { status: exhausted ? 'failed' : 'interrupted' })
      next = appendMessage(
        next,
        makeMessage({
          from: 'captain',
          to: 'user',
          taskId: task.id,
          at,
          body: exhausted
            ? `成员「${binding?.name ?? task.roleId}」已失联且重试次数用尽（${task.attempts ?? 0}/${limit}）：任务「${task.title}」转人工。`
            : `成员「${binding?.name ?? task.roleId}」已失联：任务「${task.title}」标记为中断，可在面板点「恢复」重试。`,
        }),
      )
      changed += 1
      // r11 AC-15：interrupted/failed 都是终态 → 立刻释放写域并通知等待者。
      // 不释放的话，一个失联成员会让所有改同一批文件的任务永远 waiting（无锁表可查，只能眼看着卡住）。
      next = releaseScopes(next, task.id, at)
      continue
    }

    const status = normalizeHostStatus(member.status)

    // r33「待回执」：成员已停（宿主归一 dead）但任务仍 running、且没有门禁证据。
    // 这是**事件源降级时的第二路信号**：事件收不到也照样判得出来。只记事实 + 通知队长，
    // 不写 done / 不返工 / 不续聊；下面既有的 interrupted 对账照旧执行。
    if (binding !== undefined && isSilentFinish({ task, binding, memberStopped: status === 'dead' })) {
      const recorded = recordSilentFinish(next, {
        taskId: task.id,
        memberId: binding.memberId,
        memberName: member.name,
        at,
      })
      if (recorded !== next) {
        next = recorded
        changed += 1
      }
    }

    if (status === 'dead') {
      if (task.status === 'interrupted') continue
      const exhausted = (task.attempts ?? 0) >= limit
      next = patch(next, task.id, { status: exhausted ? 'failed' : 'interrupted' })
      next = appendMessage(
        next,
        makeMessage({
          from: 'captain',
          to: 'user',
          taskId: task.id,
          at,
          body: exhausted
            ? `成员「${member.name}」已退出（宿主状态 ${member.status}）且重试次数用尽：任务「${task.title}」转人工。`
            : `成员「${member.name}」已退出（宿主状态 ${member.status}）：任务「${task.title}」标记为中断。`,
        }),
      )
      changed += 1
      // 同上：成员已死且次数用尽 → failed（终态），写域必须释放。
      next = releaseScopes(next, task.id, at)
      continue
    }

    if (status === 'alive') {
      // 成员回来了（宿主重启后按名字重绑成功、队长发消息/需求修订把它拉起来等）：
      //  - interrupted → running（状态跟着事实走）；
      //  - running 任务只有在**产生了新推进**（progress.at 晚于 silentFinish.at）时才清
      //    「待回执」—— 宿主把 idle 成员仍报成 alive 是常态，仅凭 alive 清掉会把真正的
      //    「没人交回执」信号抹掉。修订/直达消息成功送达时由 bridge 负责清（更早、更准确）。
      let updated: PlanTask = task
      if (task.status === 'interrupted') updated = { ...updated, status: 'running' }
      const progressAt = binding === undefined ? undefined : next.progress?.[binding.memberId]?.at
      const workedAgain =
        task.silentFinish !== undefined &&
        (progressAt ?? 0) > task.silentFinish.at
      if (task.status === 'interrupted' || workedAgain) updated = withoutSilentFinish(updated)
      if (updated !== task) {
        next = {
          ...next,
          plan: {
            ...next.plan,
            tasks: next.plan.tasks.map((item) => (item.id === task.id ? updated : item)),
          },
        }
        changed += 1
      }
      continue
    }

    // alive 且任务本来就在跑，或 unknown：都不需要改状态。
  }

  return { state: next, changed }
}

/** 一条「待回执」观察事实的落盘入参（时间由调用方给：事件路径用事件时刻，轮询用 tick 时刻）。 */
export interface SilentFinishNotice {
  taskId: string
  memberId: string
  memberName: string
  at: number
}

/**
 * r33：把「成员已结束本轮但未交回执」写进任务并通知队长（captain → user，带 taskId）。
 *
 * 幂等：任务已有 `silentFinish`、已不是 `running`、或已有门禁证据时**原样返回**
 * （不刷新 `at`、不重复写消息）。返回值换了引用 = 有新事实落盘，调用方据此 save。
 *
 * 只记事实：绝不写 done / rework / resume，也绝不替成员执行门禁。
 */
export function recordSilentFinish(state: RunState, notice: SilentFinishNotice): RunState {
  const task = state.plan.tasks.find((item) => item.id === notice.taskId)
  if (
    task === undefined ||
    task.status !== 'running' ||
    task.evidence !== undefined ||
    task.silentFinish !== undefined
  ) {
    return state
  }
  const next: RunState = {
    ...state,
    plan: {
      ...state.plan,
      tasks: state.plan.tasks.map((item) =>
        item.id === notice.taskId ? withSilentFinish(item, notice.at, notice.memberId) : item,
      ),
    },
  }
  return appendMessage(
    next,
    makeMessage({
      from: 'captain',
      to: 'user',
      taskId: notice.taskId,
      at: notice.at,
      body: silentFinishBodyOf(notice.memberName, task),
    }),
  )
}

/**
 * 停滞告警的**唯一判定出口**（AC-8）。
 *
 * 事件订阅（`adapters.onMemberProgress`）只负责 `touchProgress` 推进 `at`，从不产生告警；
 * 告警只在 watcher 的 tick 里、对着落盘状态算一次。这样「事件一条 + 轮询一条」的重复
 * 告警在结构上不可能发生 —— 不是靠纪律，是因为只有这一个地方会 push。
 *
 * 幂等：`progress[memberId].alertedAt` 存在即表示本 episode 已告警过；成员恢复产出后
 * `clearAlerted` 清掉标记，下一轮卡住才允许再响一次。
 *
 * @returns `state` 换了新引用即表示有变更（调用方据此决定是否 save）；未停滞时**不碰** plan，
 *          所以 `plan.tasks` 与入参深相等（AC-13）。
 */
export function stallAlertsOf(
  state: RunState,
  now: number,
  stallMs: number,
): { state: RunState; raised: ActivityEvent[] } {
  const raised: ActivityEvent[] = []
  let progress = state.progress ?? {}
  let mutated = false

  for (const task of state.plan.tasks) {
    // 终态任务不再产出，判它停滞只会制造假告警（成员 done 后本来就该安静）。
    if (task.status !== 'running') continue
    const binding = state.bindings.find((item) => !item.retired && item.taskId === task.id)
    if (!binding) continue
    const memberId = binding.memberId
    const record = progress[memberId]
    // r32：没有推进信号（`record?.at` 缺失）时 `stallOf` 返回 `reason='unreported'`，
    // 也就是**不告警**。旧实现回落 `binding.spawnedAt` 倒计时，会把「宿主没上报进度」
    // 变成一条假的「疑似停滞」告警（真机 r32：成员明明在跑）。
    const judge = stallOf(record?.at, now, stallMs)

    if (!judge.stalled) {
      if (record?.alertedAt !== undefined) {
        progress = clearAlerted(progress, memberId)
        mutated = true
      }
      continue
    }

    if (record?.alertedAt !== undefined) continue // 本 episode 已告警：静默（一次 episode 一条）

    // 能走到这里 ⇒ `judge.reason === 'quiet'` ⇒ `record.at` 一定存在。
    const at = record?.at ?? now
    progress = { ...progress, [memberId]: { at, alertedAt: now } }
    mutated = true
    raised.push({
      at: now,
      kind: 'tool',
      memberId,
      taskId: task.id,
      text: stallSentence(binding.name, judge.stalledForMs),
    })
  }

  if (raised.length === 0) return { state: mutated ? { ...state, progress } : state, raised }
  const stallAlerts = [...(state.stallAlerts ?? []), ...raised]
  return {
    state: {
      ...state,
      progress,
      stallAlerts: stallAlerts.length > STALL_ALERTS_LIMIT ? stallAlerts.slice(-STALL_ALERTS_LIMIT) : stallAlerts,
    },
    raised,
  }
}

/**
 * 步数提醒的幂等键（r39：同一任务只发一条）。
 *
 * 用 `messageId` 而不是正文匹配：正文里带着当时的调用数，拿正文当键会让「40 次发过、
 * 41 次再发」变成必然。`handoff:<上游>-><下游>` 是同一套既有做法（账本即幂等表）。
 */
export function stepReminderKeyOf(taskId: string): string {
  return `step-reminder:${taskId}`
}

/** 步数提醒正文（**唯一**措辞来源；预算数字取自 `config.STEP_BUDGET`，不在文案里写死）。 */
export function stepReminderTextOf(calls: number): string {
  return `已用 ${calls} 次工具调用（预算 ${STEP_BUDGET}）：先 compress 折叠已完成的部分，再继续；剩余计划压到 5 步内，做不到就回报队长拆卡。`
}

/** 一条待发的步数提醒（发送成功后才会落进 `messages`）。 */
export interface StepReminder {
  taskId: string
  memberId: string
  memberName: string
  text: string
}

/**
 * 算出「该发但还没发过」的步数提醒（r39，**纯函数**）。
 *
 * 只对 `running` 任务判定：done/failed 是终态，rework/interrupted 等成员不在跑，发提醒没有意义。
 * 调用数来自 `RunState.progress[memberId].calls` —— 老宿主读不到工具事件时该字段缺席，
 * 于是候选恒为空，**静默跳过**（与停滞判定 `unreported` 同一口径，绝不编一个数字出来）。
 *
 * 幂等：账本里已有 `step-reminder:<taskId>` 即跳过；阈值 ≤ 0 = 关闭。
 * 不改任务状态、不杀成员、不拦工具 —— 这是提醒，不是护栏。
 */
export function stepRemindersOf(state: RunState, threshold: number): StepReminder[] {
  if (!(threshold > 0)) return []
  const reminders: StepReminder[] = []
  for (const task of state.plan.tasks) {
    if (task.status !== 'running') continue
    const binding = state.bindings.find((item) => item.retired !== true && item.taskId === task.id)
    if (!binding) continue
    const calls = state.progress?.[binding.memberId]?.calls
    if (typeof calls !== 'number' || !Number.isFinite(calls) || calls < threshold) continue
    const key = stepReminderKeyOf(task.id)
    if (state.messages.some((message) => message.messageId === key)) continue
    reminders.push({
      taskId: task.id,
      memberId: binding.memberId,
      memberName: binding.name,
      text: stepReminderTextOf(calls),
    })
  }
  return reminders
}

/** 把一条**已发送成功**的步数提醒记进账本（幂等键固定，重复落账不会产生第二条）。 */
export function recordStepReminder(state: RunState, reminder: StepReminder, at: number): RunState {
  const message = makeMessage({
    from: 'captain',
    to: reminder.memberName,
    toMemberId: reminder.memberId,
    taskId: reminder.taskId,
    at,
    body: reminder.text,
  })
  return appendMessage(state, { ...message, messageId: stepReminderKeyOf(reminder.taskId) })
}

/**
 * r64：孤儿返工的账本标识（幂等键 = taskId + 本标识）。
 *
 * 与 dispatch.ts 的 `【投递失败】` / `【返工用尽】` 同一种做法：正文以标识开头，
 * 「是否已经提示过」只按标识判，不看正文其余部分 —— 文案调整不该把旧记录判成没提示过。
 */
const ORPHAN_REWORK_MARK = '【返工无人接手】'

export interface OrphanReworkSweepInput {
  now: number
  /** 返工上限（只用于提示文案里的「n/m」）：缺省 `config.MAX_ATTEMPTS`。 */
  maxAttempts?: number
  /**
   * 当前宿主成员名单（与服务存活对账同一份）。
   *
   * **缺省 = 不判成员死活**：只有名单摆在那里才敢说「绑定指向的成员不存在了」，
   * 与 `reconcileMembers` 同一条纪律（未知 ≠ 死亡，误判会重复起人、重复干活）。
   */
  members?: HostMember[]
}

export interface OrphanReworkSweep {
  state: RunState
  /**
   * 需要调用方**触发一次派发**的任务 id（本函数只判「该派」，不改任务状态；
   * 真正把任务翻成 running 的仍是 `dispatchReady`）。
   */
  dispatchTaskIds: string[]
  /** 本轮新写入收口提示的任务 id（幂等：同一 taskId 只写一条）。 */
  notifiedTaskIds: string[]
  /** 状态变更数（退役死绑定 + 新写提示），供 tick 计入返回值。 */
  changed: number
}

/**
 * r64：**孤儿返工兜底** —— 「停在 rework、但已经没有任何人会再去碰它」的那类任务。
 *
 * 回执链路只在「有人提交回执」那一刻存在。下面三种情形里 rework 会永久挂着：
 *  ① 成员已死 / 绑定已退休（没人会收到返工卡，`shouldAutoDispatch` 还会以
 *     「就绪任务均已派出成员」为由把整轮派发挡掉 —— 死绑定自己不会消失）；
 *  ② 计划已 terminated / cancelled / paused（`dispatchReady` 的闸门也不再放行）；
 *  ③ run 不再活跃（只剩 pending / rework 的旧 run 连 tick 的对账循环都进不去）。
 *
 * 本函数只做两件事，且都**不碰任务状态**：
 *  - 可派发（draft / dispatching 且无团队暂停）→ 把**已死绑定退役**（否则派发闸门永远说
 *    「已经派过了」），并把这批 taskId 交回调用方去推一次派发；
 *  - 已收口（terminated / cancelled / paused）→ 写一条幂等的 `captain → user` 提示。
 *
 * 幂等：同 taskId 的提示只写一次（正文以 `ORPHAN_REWORK_MARK` 开头）；重复调用不会变大。
 */
export function sweepOrphanRework(state: RunState, input: OrphanReworkSweepInput): OrphanReworkSweep {
  const at = input.now
  const limit = input.maxAttempts ?? MAX_ATTEMPTS
  const members = input.members
  const planStatus = state.plan.status
  const closed = planStatus === 'terminated' || planStatus === 'cancelled' || planStatus === 'paused'
  // 团队级暂停（`state.pause`）既不算可派发，也不算「计划已收口」：它会被恢复，
  // 现在写一条「计划已收口，请重开计划」的永久提示反而是错误信息。等恢复后再判。
  const dispatchable = (planStatus === 'draft' || planStatus === 'dispatching') && state.pause === undefined

  let next = state
  const dispatchTaskIds: string[] = []
  const notifiedTaskIds: string[] = []
  let changed = 0

  for (const task of state.plan.tasks) {
    if (task.status !== 'rework') continue
    const binding = next.bindings.find((item) => item.taskId === task.id && item.retired !== true)
    // 名单缺席时只认「根本没有未退休绑定」这一条：不知道成员死活就不许替他判死。
    const memberGone =
      members !== undefined &&
      binding !== undefined &&
      !members.some((row) => row.id === binding.memberId || row.name === binding.name)
    if (binding !== undefined && !memberGone) continue // 有人在册 → 返工会由下一轮派发/回执链路接手

    if (closed) {
      const attempts = task.attempts ?? 0
      const body =
        `${ORPHAN_REWORK_MARK}任务 ${task.id}「${task.title}」停在返工且计划已收口` +
        `（计划状态 ${planStatus}，已返工 ${attempts}/${limit} 次）` +
        '，请重开计划或改验收后重跑。'
      const noticed = appendOrphanReworkNotice(next, task.id, at, body)
      if (noticed !== next) {
        next = noticed
        notifiedTaskIds.push(task.id)
        changed += 1
      }
      continue
    }
    // 团队级暂停（`state.pause`）：恢复后同一张卡照旧可派发，现在既不该推派发，也不该写收口提示。
    if (!dispatchable) continue

    if (memberGone) {
      // 死绑定必须退役：不然 `shouldAutoDispatch` 会把「就绪任务均已派出成员」当成
      // 「已经派过了」，派发永远不被调用，而 `dispatchReady` 步 b 的「退役旧绑定、重建成员」
      // 也就永远走不到 —— 两边互相等，任务停在 rework 直到进程重启。
      next = {
        ...next,
        bindings: next.bindings.map((item) =>
          item.taskId === task.id && item.retired !== true ? { ...item, retired: true } : item,
        ),
      }
      changed += 1
    }
    dispatchTaskIds.push(task.id)
  }

  return { state: next, dispatchTaskIds, notifiedTaskIds, changed }
}

/**
 * r65：门禁悬空自愈的账本标识（幂等键 = taskId + 本任务的 attempts）。
 *
 * 与 r39 步数提醒（`step-reminder:<taskId>`）同一套做法：**同一任务同一次尝试只写一条**，
 * 重复 tick 不会把同一次收尾写成两条活动。
 */
export function stuckGateKeyOf(task: PlanTask): string {
  return `stuck-gate:${task.id}:${task.attempts ?? 0}`
}

/** 自愈活动的正文标识（面板「活动」区据此一眼认出是兜底推进，不是成员交的回执）。 */
const STUCK_GATE_MARK = '【门禁悬空】'

export interface StuckGateAdvanceInput {
  now: number
  /** 返工上限：与正常回执同源（缺省 = `config.MAX_ATTEMPTS`）。 */
  maxAttempts?: number
  /** 人工验收策略：complete 走 `needsReviewOf` 同一口径。 */
  reviewPolicy?: AutoTeamSettings['reviewPolicy']
  /** r90：门禁超时（残留 gate 宽限期基数；缺省 `config.GATE_TIMEOUT_MS`）。 */
  gateTimeoutMs?: number
}

/** r90：残留 gate 宽限期的安全余量（超过「门禁超时 + 余量」仍无本次证据才判残留，避免误退在途 gate）。 */
const RESIDUE_GRACE_MARGIN_MS = 30_000

export interface StuckGateAdvance {
  state: RunState
  /** 本轮真正收尾的任务 id（complete / fail 都算）。 */
  healedTaskIds: string[]
  /** 其中落到 `rework` 的任务 id：调用方据此在**锁外**补推一次派发，投递返工卡。 */
  reworkTaskIds: string[]
  /** 状态变更数（供 tick 计入返回值）。 */
  changed: number
}

/**
 * r65：**门禁悬空自愈** —— 证据已落盘、任务却停在 `gate`，而回执链路已经不会再来了。
 *
 * 病因（真实事故 r65 t3）：`evidence.exitCode = 0` 已写进 run、上游交接也落了，但
 * `plan.tasks[t3].status` 留在 `gate`；下游因前置未终态永远 blocked，计划永远 `dispatching`，
 * 只能靠队长手工 `auto_team_receipt('t3')` 重跑一次门禁才恢复。本函数是那一下手动的机械替代：
 *
 *  - **不另写状态机**：收尾仍走 `applyReceipt`（done/review/rework/failed 的唯一写点），
 *    complete 按 `needsReviewOf` 决定 done 还是 review，fail 转 rework（用尽则 failed）；
 *  - **只处理 `stuckGateOf !== undefined`**：`running` 不动、无证据不动、`exitCode = null`
 *    （超时/被杀）不动 —— 不确定就留给人工；
 *  - **幂等**：同一 taskId + 同一 attempts 已有自愈活动 → 跳过；正常状态下 `applyReceipt`
 *    会把任务带离 `gate`，下一轮自然不再命中；
 *  - 纯逻辑（无 IO）：锁内 load 由调用方负责，本函数只返回新 state 与变更清单。
 *
 * 暂停中的计划**不推进**（暂停只掐推进、不掐看清事实；恢复后下一轮照常自愈）。
 */
export function advanceStuckGates(state: RunState, input: StuckGateAdvanceInput): StuckGateAdvance {
  const idle = (): StuckGateAdvance => ({ state, healedTaskIds: [], reworkTaskIds: [], changed: 0 })
  if (state.plan.status === 'paused' || state.pause !== undefined) return idle()
  // r25：已收口（terminated/cancelled）的 run 不许再被推进 —— 收口后再写一条「自动收尾为 done」
  // 会让历史里一个「已终止」的计划忽然多出一个 done 任务，与终态自相矛盾。
  if (PLAN_TERMINAL_STATUSES.has(state.plan.status)) return idle()

  const residueGraceMs = (input.gateTimeoutMs ?? GATE_TIMEOUT_MS) + RESIDUE_GRACE_MARGIN_MS
  let next = state
  const healedTaskIds: string[] = []
  const reworkTaskIds: string[] = []
  let changedCount = 0
  for (const task of state.plan.tasks) {
    if (task.status !== 'gate') continue
    // 暂停中的单个任务不推进（与计划暂停同一口径：暂停只掐推进）。
    if (state.taskPauses?.[task.id] !== undefined) continue
    const attemptAt = task.gateAttemptAt
    const evidence = task.evidence
    // r90 F2：本次门禁尝试开始之后落盘的证据才算本次证据；早于 gateAttemptAt 的是上一次
    // 尝试的残留，不得拿来把本次 gate 判成 done（旧实现只看 exitCode）。
    const freshEvidence =
      evidence !== undefined && (attemptAt === undefined || (evidence.at ?? 0) >= attemptAt) ? evidence : undefined

    if (freshEvidence !== undefined) {
      // r90 边界：用户在本证据之后修订过需求 → 旧证据不再代表本次验收要求，不自动收尾。
      if (task.revisedAt !== undefined && (freshEvidence.at ?? 0) < task.revisedAt) continue
      const verdict = gateVerdictOf(freshEvidence)
      // r91：null 且无 timeout 标记 = 不可判定：保持 gate、不伪造 done/rework，
      // 宽限期后由 t5 的 withGateUnknownAlert 补一条幂等可见告警（不再静默死等）。
      if (verdict === 'unknown') {
        const alerted = withGateUnknownAlert(next, task.id, input.now, input.gateTimeoutMs)
        if (alerted !== next) {
          next = alerted
          changedCount += 1
        }
        continue
      }
      // r91：带 timeout 标记的证据 = 超时被杀，不是断言失败：按 t5 同一口径退回可重跑、
      // 累计 gateTimeouts、写冷却与幂等【门禁超时】提示；用尽后落明确 failed 转人工。
      if (verdict === 'retry') {
        const streak = (task.gateTimeouts ?? 0) + 1
        const exhausted = gateTimeoutStreakExhausted(streak)
        const liveBinding = next.bindings.find((binding) => binding.taskId === task.id && binding.retired !== true)
        const backStatus: PlanTask['status'] =
          task.gatePrevStatus !== undefined && task.gatePrevStatus !== 'gate' && task.gatePrevStatus !== 'failed'
            ? task.gatePrevStatus
            : liveBinding !== undefined
              ? 'running'
              : 'pending'
        let advanced: RunState = {
          ...next,
          plan: {
            ...next.plan,
            tasks: next.plan.tasks.map((item) => {
              if (item.id !== task.id) return item
              const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, gateRetryAt: _gateRetryAt, ...rest } =
                item
              const patched: PlanTask = {
                ...rest,
                status: exhausted ? 'failed' : backStatus,
                evidence: freshEvidence,
                gateTimeouts: streak,
              }
              if (!exhausted) patched.gateRetryAt = input.now + GATE_RETRY_COOLDOWN_MS
              return patched
            }),
          },
        }
        if (exhausted) {
          advanced = releaseScopes(advanced, task.id, input.now)
          advanced = stampTaskTime(advanced, task.id, { endedAt: input.now })
        }
        const key = `gate-timeout:${task.id}:${attemptAt ?? 0}`
        const effectiveTimeoutMs = escalatedGateTimeoutMsOf(input.gateTimeoutMs, task.gateTimeouts)
        if (!advanced.messages.some((message) => message.messageId === key)) {
          const body = exhausted
            ? `【门禁超时】任务 ${task.id} 门禁连续超时 ${streak}/${GATE_TIMEOUT_MAX_STREAK} 次` +
              `（本次有效超时 ${effectiveTimeoutMs}ms）：超时被杀不是断言失败，已停止自动重跑并转人工处理；` +
              `未消耗返工次数（attempts 不变）。请确认验收命令是否挂死或调大超时后人工重新回执。`
            : `【门禁超时】任务 ${task.id} 门禁超时（有效超时 ${effectiveTimeoutMs}ms）被终止：` +
              `这是超时，不是断言失败；不消耗返工次数（attempts 不变），未判返工。` +
              `任务已退回可重跑状态（连续超时 ${streak}/${GATE_TIMEOUT_MAX_STREAK} 次，` +
              `${Math.round(GATE_RETRY_COOLDOWN_MS / 1000)} 秒冷却后可再次回执）。`
          advanced = appendMessage(advanced, {
            ...makeMessage({ from: 'captain', to: 'user', taskId: task.id, at: input.now, body }),
            messageId: key,
          })
        }
        next = advanced
        healedTaskIds.push(task.id)
        changedCount += 1
        continue
      }
      const key = stuckGateKeyOf(task)
      // r90 F4：幂等键只表示「活动写过」，不代表状态已推进（t4 现场即 messageId 已在账本而
      // 任务仍停在 gate）。所以键已存在时仍必须走 applyReceipt 把任务带离 gate，只是不再补写通知。
      const alreadyNoticed = next.messages.some((message) => message.messageId === key)
      const receiptVerdict: 'done' | 'review' | 'rework' =
        verdict === 'complete' ? (needsReviewOf(task, input.reviewPolicy) ? 'review' : 'done') : 'rework'
      const advanced = applyReceipt(
        next,
        task.id,
        { verdict: receiptVerdict, evidence: freshEvidence },
        input.now,
        input.maxAttempts,
      )
      if (advanced === next) continue
      const settledStatus = advanced.plan.tasks.find((item) => item.id === task.id)?.status ?? receiptVerdict
      if (alreadyNoticed) {
        next = advanced
      } else {
        const body = `${STUCK_GATE_MARK}${task.id} 已有 exit ${freshEvidence.exitCode} 证据，自动收尾为 ${stuckGateLabelOf(settledStatus)}`
        // 活动流的来源是 `messages`（bridge.activityOf 逐条投影）—— 写一条 captain → user 的
        // 账本记录，面板「活动」区就会显示这条自愈，且 messageId 天然充当幂等表。
        next = appendMessage(advanced, {
          ...makeMessage({ from: 'captain', to: 'user', taskId: task.id, at: input.now, body }),
          messageId: key,
        })
      }
      healedTaskIds.push(task.id)
      changedCount += 1
      if (settledStatus === 'rework') reworkTaskIds.push(task.id)
      continue
    }

    // r90 F3：gate 且没有本次有效证据 —— 回执链路已经不会再来（t6 现场：gate 停 58 分钟、
    // 无后续回执）。超过「门禁超时 + 余量」仍无本次证据才判残留，退回进入 gate 前的状态
    // 等待重新回执/代跑；在途 gate（宽限期内）不动。旧 run 缺 gateAttemptAt，按任务开始时刻判龄。
    const ageFrom = attemptAt ?? state.taskTimes?.[task.id]?.startedAt ?? state.plannedAt
    if (ageFrom === undefined || input.now - ageFrom < residueGraceMs) continue
    // 进入 gate 之后用户已修订需求 → 本次尝试作废，不替用户判定，也不写账本。
    if (task.revisedAt !== undefined && task.revisedAt > ageFrom) continue
    const key = `stuck-gate-residue:${task.id}:${attemptAt ?? 0}`
    if (next.messages.some((message) => message.messageId === key)) continue
    const prev = task.gatePrevStatus
    const liveBinding = state.bindings.find((binding) => binding.taskId === task.id && binding.retired !== true)
    const restored: PlanTask['status'] =
      prev === undefined || prev === 'gate' ? (liveBinding !== undefined ? 'running' : 'pending') : prev
    next = {
      ...next,
      plan: {
        ...next.plan,
        tasks: next.plan.tasks.map((item) => {
          if (item.id !== task.id) return item
          const { gateAttemptAt: _gateAttemptAt, gatePrevStatus: _gatePrevStatus, ...rest } = item
          return { ...rest, status: restored }
        }),
      },
    }
    const body = `${STUCK_GATE_MARK}${task.id} 停在 gate 但无本次门禁证据（超过 ${Math.round(residueGraceMs / 1000)}s）：已退回 ${restored} 等待重新回执`
    next = appendMessage(next, {
      ...makeMessage({ from: 'captain', to: 'user', taskId: task.id, at: input.now, body }),
      messageId: key,
    })
    healedTaskIds.push(task.id)
    changedCount += 1
  }
  return { state: next, healedTaskIds, reworkTaskIds, changed: changedCount }
}

/** 自愈活动的收尾标签（只用于文案；状态机语义仍只在 applyReceipt 里）。 */
function stuckGateLabelOf(status: string): string {
  if (status === 'review') return 'review（待人工验收）'
  if (status === 'failed') return 'failed（返工用尽）'
  return status
}

/** 写一条孤儿返工提示；同 taskId 已有同标识的记录时原样返回（幂等）。 */
function appendOrphanReworkNotice(state: RunState, taskId: string, at: number, body: string): RunState {
  const exists = state.messages.some(
    (message) =>
      message.taskId === taskId &&
      message.from === 'captain' &&
      message.to === 'user' &&
      message.body.startsWith(ORPHAN_REWORK_MARK),
  )
  if (exists) return state
  return appendMessage(state, makeMessage({ from: 'captain', to: 'user', taskId, at, body }))
}

/** 轮询器：一个 run 一次 listMembers（不是一任务一次），只在存在非终态任务时才查。 */
export function createMemberWatcher(deps: WatcherDeps): MemberWatcher {  const now = deps.now ?? Date.now
  const intervalMs = deps.intervalMs ?? WATCHER_INTERVAL_MS
  const stallMs = deps.stallMs ?? STALL_MS
  const maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS
  const stepReminderAt = deps.stepReminderAt ?? STEP_REMINDER_AT
  const awaitTimeoutMs = deps.awaitTimeoutMs ?? WATCHER_AWAIT_TIMEOUT_MS
  /**
   * r90：每个 run 最近一次发起的对账序号。外层等待超时后，迟到的旧锁回调凭序号不匹配
   * 直接归还锁（不重复推进）；下一拍会拿到新序号，照常对账（不会被永久跳过）。
   */
  const lockSequence = new Map<string, number>()
  /**
   * r90：派发/轮询等「失败只影响本轮」的 await 统一入口：带等待上限；超时（或调用方拒收）
   * 必须经 onWarn 可见，绝不让一个悬挂 Promise 永久占住 busy。
   */
  async function guardAwait(label: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await withAwaitTimeout(work(), awaitTimeoutMs, label)
    } catch (error) {
      if (error instanceof Error && error.message.includes('等待超时')) {
        try {
          deps.onWarn?.(`${error.message}（${label}已跳过，释放本轮占用，下一轮 tick 重试）`)
        } catch {
          /* 告警出口自身失败不得打断对账循环 */
        }
      }
    }
  }
  let timer: ReturnType<typeof setInterval> | null = null
  let busy = false
  /**
   * r40 D1：每个 root（= `plan.sessionId`）最近一次取名单的结果，面板降级的唯一来源。
   * 只存内存、**不落盘**：它描述的是「这一刻宿主端口通不通」，写进 run 文件只会变成过期假象。
   */
  const healthByRoot = new Map<string, MemberListSource>()
  /**
   * r40：按 root 去重的告警键（r36 的语义保留：同一种错误只报一次，错误换了才再报）。
   * 用单键会被别的 root 的成功抹掉记录，于是同一个错误反复报——键必须跟 root 走。
   */
  const listErrorsByRoot = new Map<string, string>()
  /** 最近一次取名单的 root（`memberListHealth()` 不带参数时的兜底）。 */
  let lastHealthRoot: string | null = null

  async function tick(): Promise<number> {
    if (busy) return 0
    busy = true
    try {
      // t4：自动派发**不受 active 过滤** —— 只剩 pending 的 run 也必须每轮被尝试一次，
      // 否则「新建计划不再收口旧 run」之后，旧 run 会永远停在 pending（没人再 kick 它）。
      // 放在 store.list() 之前：派发会写盘（binding、任务 running），随后的对账读到的才是新状态。
      if (deps.onDispatchTick !== undefined) {
        // 派发失败/超时只影响本轮少一次推进，绝不能连累存活对账（下一轮 tick 会补上）。
        await guardAwait('自动派发 tick', () => deps.onDispatchTick!())
      }
      const runs = deps.store.list()
      // r40：名单必须**按 root 分别取**。`deps.store.list()` 返回整个 dataRoot 的 run
      // （跨工作区/跨会话），拿第一个 run 的 root 名单去对账后面的 run，只会把别人的成员
      // 当成「不存在」→ 误判 interrupted 或静默跳过。键 = `state.plan.sessionId`，每个 root 各取一次。
      const membersByRoot = new Map<string, HostMember[]>()
      /** r64：本轮扫出的孤儿返工任务（出锁后统一补推一次派发，见循环末尾）。 */
      const orphanDispatchIds: string[] = []
      /** r65：本轮有门禁悬空任务被自愈 → 出锁后补推一次派发（让下游/返工卡立刻动起来）。 */
      let dispatchAfterHeal = false
      let changed = 0

      for (const summary of runs) {
        // P0-2（r70）：终态且无活跃任务的 run 先跳过，连 runId 锁都不拿（旧实现先 lock+load 再发现
        // 无事可做，本机 350/351 个 run 都在这里白解析一遍）。
        if (summaryIsSettled(summary)) continue
        // 对账是「load → await 名单/发提醒 → 改 → save」的读改写：整段在 runId 锁内跑，
        // 锁内重新 load（上面的 `runs` 列表只是待办清单，不是写盘判据）。
        const runTimeoutMs = awaitTimeoutMs > 0 ? awaitTimeoutMs * 4 : awaitTimeoutMs
        const lockSeq = (lockSequence.get(summary.runId) ?? 0) + 1
        lockSequence.set(summary.runId, lockSeq)
        try {
          changed += await withAwaitTimeout(
            deps.store.withRunLock(summary.runId, async (): Promise<number> => {
          // r90：已有更新一拍在排队/进行（本回调迟到）→ 直接归还锁，不再基于旧视图推进。
          if ((lockSequence.get(summary.runId) ?? 0) !== lockSeq) return 0
          const loaded = deps.store.load(summary.runId)
          if (!loaded) return 0
        // r65②：门禁悬空自愈 —— 证据已落盘、任务却停在 gate，没人会再来推进它。
        // 放在存活对账**之前**：收尾仍走 applyReceipt 同一路径（done/review/rework/failed 的
        // 唯一写点），后面的对账看到的就是收尾后的状态（不会把刚 done 的任务又判成 interrupted）。
        // 失败只 warn、不阻断本拍其它工作：写盘在下面统一做，异常不会打断其它 run。
        const healed = advanceStuckGates(loaded, {
          now: now(),
          maxAttempts,
          reviewPolicy: deps.reviewPolicy,
          gateTimeoutMs: deps.gateTimeoutMs,
        })
        const state = healed.state
        if (healed.changed > 0) {
          dispatchAfterHeal = true
          // 先落这笔自愈：下面可能因为「收尾后已无活跃任务」提前 return，不能把它一起丢掉。
          // 写盘失败只 warn 不阻断本拍其它工作（下一轮 tick 会重试，状态仍在盘上还是 gate）。
          try {
            deps.store.save(state)
            deps.onReconciled?.(state)
          } catch (error) {
            try {
              deps.onWarn?.(`门禁悬空自愈写盘失败（下一轮重试）：${errorTextOf(error)}`)
            } catch {
              /* 告警出口自身失败不得打断对账循环 */
            }
          }
        }
        // r7 AC-9：暂停只掐「推进」，不掐「看清事实」——本 tick 仍做存活对账（成员死了要看得见），
        // 只跳过停滞判定与 Trigger 轮询兜底。反过来（暂停连对账也停）会让面板在暂停期间
        // 一直显示「运行中」，恢复后才发现成员早就没了。
        const paused = state.plan.status === 'paused'
        // r64：`rework` 也进这一批 —— 它不在存活对账口径里（见 reconcileMembers 注释），
        // 但「停在返工、成员已死」的孤儿需要一份**真实成员名单**才判得出来。少了这一项，
        // 只剩 rework 的 run 连这里都进不去，`sweepOrphanRework` 永远等不到调用。
        const active = state.plan.tasks.some(
          (task) =>
            task.status === 'running' ||
            task.status === 'gate' ||
            task.status === 'interrupted' ||
            task.status === 'paused' ||
            task.status === 'rework',
        )
        if (!active) return healed.changed

        const rootId = state.plan.sessionId
        let members = membersByRoot.get(rootId)
        if (members === undefined) {
          try {
            // r36：带 rootId —— 定时器回调没有 initiator 边界，按 caller 求 root 会每轮抛 NO_CALLER。
            // r90：名单调用同样受等待上限约束 —— 宿主端口挂起时超时告警并走既有降级分支，不占死 busy。
            members = await withAwaitTimeout(deps.listMembers(rootId), awaitTimeoutMs, '成员名单')
            membersByRoot.set(rootId, members)
            listErrorsByRoot.delete(rootId)
            lastHealthRoot = rootId
            healthByRoot.set(rootId, { ok: true, at: now() })
          } catch (error) {
            // 名单不可得：本 root 本轮什么都不改，等下一轮（宁可漏报一轮，也不误杀全部成员）。
            // 但**不许静默**（r36）：喂给降级通道，同一种错误只在状态变化时报一次；
            // 同时记进内存态（r40 D1），让快照/面板看得见「本轮降级了」而不是一个像样的空名单。
            const reason = errorTextOf(error)
            const text = `成员名单不可得（本轮跳过存活对账，不据此判定任何成员死亡）：${reason}`
            if (text !== listErrorsByRoot.get(rootId)) {
              listErrorsByRoot.set(rootId, text)
              try {
                deps.onWarn?.(text)
              } catch {
                /* 告警出口自身失败不得打断对账循环 */
              }
            }
            lastHealthRoot = rootId
            healthByRoot.set(rootId, { ok: false, error: reason, at: now() })
            // r40 取舍：**跳过本轮而不是中断整个 tick** —— 一次名单失败只让该 root 本轮降级，
            // 其余 root 的对账照常进行（旧实现的 return 会让一个 root 的故障停掉全仓对账）。
            // r65：自愈已经在上面落盘，这里只把它的推进数如实带回。
            return healed.changed
          }
        }

        // 顺序固定：先对账存活，再判停滞（对账把任务判成 interrupted 后就不该再报停滞）。
        const at = now()
        const reconciled = reconcileMembers(state, members, at, maxAttempts)
        const judged = paused
          ? { state: reconciled.state, raised: [] as ActivityEvent[] }
          : stallAlertsOf(reconciled.state, at, stallMs)
        // r64 孤儿返工兜底（在 `onDispatchTick` 之后：先让派发自己跑一遍，剩下的才是孤儿）：
        // 只判「该派 / 该提示」，派发仍由 dispatchReady 落盘。用刚判完的同一份 state，
        // 提示与死绑定退役都跟着下面那一次 save 一起落盘（不另开写口）。
        const swept = sweepOrphanRework(judged.state, { now: at, maxAttempts, members })
        // r39：步数提醒（幂等、不阻断）。顺序固定在「对账 → 停滞判定」之后：任务刚被判成
        // interrupted 时成员已不在跑，不该再发提醒。发送成功才落账；失败/无端口静默跳过，
        // 下一轮 tick 自然重试（提醒不是护栏，绝不能连累存活对账）。
        let next = swept.state
        /** 本 run 本轮实际推进数（锁内累计，出锁后并入 tick 总数；自愈已单独计数）。 */
        let delta = healed.changed
        if (!paused && stepReminderAt > 0 && deps.sendMemberMessage !== undefined) {
          for (const reminder of stepRemindersOf(next, stepReminderAt)) {
            try {
              const sent = await withAwaitTimeout(
                deps.sendMemberMessage(reminder.memberId, reminder.text, state.plan.sessionId),
                awaitTimeoutMs,
                '步数提醒发送',
              )
              if (!sent.ok) continue
              next = recordStepReminder(next, reminder, at)
            } catch {
              // 单条提醒失败只影响这一条：下一轮重算候选，不打断本轮其它对账。
            }
          }
        }
        if (reconciled.changed > 0 || next !== reconciled.state) {
          // r65④：一次写盘失败只让**本 run 本轮**的回写延后，不许打断其它 run 的对账/自愈。
          try {
            deps.store.save(next)
            deps.onReconciled?.(next)
          } catch (error) {
            try {
              deps.onWarn?.(`成员对账写盘失败（下一轮重试）：${errorTextOf(error)}`)
            } catch {
              /* 告警出口自身失败不得打断对账循环 */
            }
          }
          delta += reconciled.changed + judged.raised.length + swept.changed + swept.dispatchTaskIds.length
        }
        // 本轮扫出的孤儿返工：**出锁之后**统一补推一次派发（dispatchReady 要拿同一把 runId 锁）。
        orphanDispatchIds.push(...swept.dispatchTaskIds)

        // Trigger 轮询兜底（AC-18）：紧跟在「对账 → 停滞判定」之后，喂的是同一份已落盘状态，
        // 所以 poll 看到的世界与刚写下去的一致（不会基于旧状态重复推导同一条 Trigger）。
        // 暂停时**不 poll**：Trigger 的每个动作都是推进，暂停期间派发会被 PAUSED 闸门拒掉，
        // 但让它白跑一轮并在账本里留「被拒」记录没有意义。
        if (!paused && deps.onPoll !== undefined) {
          // r90：轮询兜底超时/失败只影响本轮少一次推进，绝不连累存活对账（下一轮 tick 会补上）。
          await guardAwait('Trigger 轮询', () => deps.onPoll!(next))
        }
          return delta
            }),
            runTimeoutMs,
            `run ${summary.runId} 对账`,
          )
        } catch (error) {
          // r90：整 run 超时（如锁被外部永久占住）→ 告警、标记该 run 本轮跳过，继续下一 run；
          // 不把异常抛出 tick（否则 busy 一直不释放，后续所有拍全部空转）。
          if (error instanceof Error && error.message.includes('等待超时')) {
            try {
              deps.onWarn?.(`${error.message}（该 run 本轮跳过，下一轮 tick 重试）`)
            } catch {
              /* 告警出口自身失败不得打断对账循环 */
            }
          }
        }
      }

      // r64：本轮扫出「该派、但没人会去派」的返工任务 → **在所有 run 锁之外**补推一次派发。
      // r65：门禁悬空自愈同理 —— 收尾为 done 会解锁下游、收尾为 rework 要投递返工卡，
      // 两者都靠既有派发路径落盘/实发（本函数不另写投递）。
      // 锁内调会与 dispatchReady 抢同一把 runId 锁；而且这里只需要「叫一次派发」，
      // 具体派给谁仍由 dispatcher 自己遍历 store.list() 决定。
      if ((orphanDispatchIds.length > 0 || dispatchAfterHeal) && deps.onDispatchTick !== undefined) {
        // 与开头那次同一口径：派发失败/超时只影响本轮少一次推进，绝不能连累存活对账。
        await guardAwait('自动派发 tick', () => deps.onDispatchTick!())
      }

      return changed
    } finally {
      busy = false
    }
  }

  return {
    tick,
    memberListHealth(rootId?: string) {
      const key = rootId ?? lastHealthRoot
      return key === null ? undefined : healthByRoot.get(key)
    },
    start() {
      if (timer !== null) return
      timer = setInterval(() => {
        void tick().catch(() => {
          /* 轮询异常不打断插件：下一轮继续 */
        })
      }, intervalMs)
      // 不让 watcher 拦住进程退出（宿主关闭时能立刻回收）。
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
    },
    stop() {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    },
  }
}

/** 错误正文（只给告警文案用：本文件不引入其它模块的错误格式化，避免依赖方向反转）。 */
function errorTextOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 宿主 4 态 → 本项目需要的三分法：alive / dead / unknown。 */
export function normalizeHostStatus(status: string | undefined): 'alive' | 'dead' | 'unknown' {
  const value = (status ?? '').trim().toLowerCase()
  if (value === 'running' || value === 'provisioning' || value === 'busy' || value === 'active') return 'alive'
  if (value === 'inactive' || value === 'failed' || value === 'stopped' || value === 'terminated') return 'dead'
  return 'unknown'
}

function patch(state: RunState, taskId: string, changes: Partial<PlanTask>): RunState {
  return {
    ...state,
    plan: {
      ...state.plan,
      tasks: state.plan.tasks.map((task) => (task.id === taskId ? { ...task, ...changes } : task)),
    },
  }
}
