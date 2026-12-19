/**
 * 宿主侧「回执巡检」判定（r85）：识别因回执状态未同步而卡住的 running 任务。
 *
 * 背景：r41/r45 的兜底只扫已落盘 `silentFinish` 的 running 任务；成员 alive 但不再推进
 * （等待输入 / 宿主卡住 / 事件丢失）时永远不产生 `silentFinish`，任务就一直 running。
 * 本模块只做纯逻辑判定：候选、5 分钟周期闸、每任务节流、同 key 冷却；
 * **不执行任何动作**——真正重新触发回执只经既有 `bridge.act('receipt')`（attempts 上限、
 * 门禁队列、pause 拒绝全部复用），这里不调门禁、不复制 attempts 逻辑。
 *
 * 铁律：纯函数——零 IO、零时钟（时间由调用方传入）、零宿主 API。
 */
import type { TaskStatus } from '../../shared/types.ts'

/** 巡检周期：两次全量巡检的最小间隔。 */
export const RECEIPT_WATCHDOG_PERIOD_MS = 5 * 60 * 1000
/** 静默阈值：最后活动时间距今 ≥ 此值才算「卡住」。 */
export const RECEIPT_WATCHDOG_QUIET_MS = 5 * 60 * 1000
/** 每任务节流：同一 `runId|taskId` 两次 watchdog 触发的最小间隔。 */
export const RECEIPT_WATCHDOG_TASK_THROTTLE_MS = 5 * 60 * 1000
/** 同幂等键冷却：同一 `autoReceiptKeyOf` 的 watchdog 重试最小间隔。 */
export const RECEIPT_WATCHDOG_KEY_COOLDOWN_MS = 5 * 60 * 1000

/** 判定所需的全部事实（每一项都能从落盘 RunState + settings 里直接取到，不猜）。 */
export interface ReceiptWatchdogFacts {
  /** 设置项 `autoReceipt`（缺省 = 开启；只有显式 `false` 才关闭）。 */
  enabled: boolean
  /** 计划级暂停（`plan.status === 'paused'`）。 */
  planPaused: boolean
  /** 任务级暂停（`RunState.taskPauses[taskId]` 有键 = 暂停，含暂停请求在飞）。 */
  taskPaused: boolean
  /** 任务当前状态：只有 `running` 才是候选。 */
  status: TaskStatus
  /** 已有门禁证据 = 门禁跑过了，再跑一次是重复执行用户命令。 */
  hasEvidence: boolean
  /** 验收命令非空/非纯空白（空验收属计划错误，不进巡检避免 GATE_FAILED 回退循环）。 */
  hasAcceptance: boolean
  /** 存在未退休绑定（没有可代跑的成员上下文即无候选）。 */
  hasBinding: boolean
  /** 活动绑定成员最近一次推进时间。 */
  progressAt?: number
  /** 已落盘的待回执观察事实时间（可缺席：alive 不推进的成员不会产生它）。 */
  silentFinishAt?: number
  /** 任务开始时间。 */
  startedAt?: number
  /** 活动绑定成员的 spawn 时间。 */
  spawnedAt?: number
  /** 需求修订改验收/目标的时间（避免新验收还没跑就被踢）。 */
  revisedAt?: number
  /** 任务最近一次恢复时间（避免刚恢复、成员还没推进就被踢）。 */
  lastResumeAt?: number
  /** 调用方时钟（毫秒）。 */
  now: number
}

export type ReceiptWatchdogSkipReason =
  | 'NOT_ENABLED' | 'PLAN_PAUSED' | 'TASK_PAUSED' | 'NOT_RUNNING'
  | 'HAS_EVIDENCE' | 'NO_ACCEPTANCE' | 'NO_BINDING' | 'ACTIVE'

export interface ReceiptWatchdogDecision {
  candidate: boolean
  /** `candidate === true` 时缺省。 */
  reason?: ReceiptWatchdogSkipReason
  /** 最后活动时间 = 六个时间戳的最大值；全部缺省 → 0。 */
  lastActivityAt: number
}

/** 周期闸：undefined（进程/插件刚启动）→ true；时钟回拨（now < lastSweepAt）→ true。 */
export function receiptWatchdogDue(
  lastSweepAt: number | undefined,
  now: number,
  periodMs: number = RECEIPT_WATCHDOG_PERIOD_MS,
): boolean {
  if (lastSweepAt === undefined) return true
  if (now < lastSweepAt) return true
  return now - lastSweepAt >= periodMs
}

/** 最后活动时间 = max(六个时间戳)，全缺省 → 0。 */
export function receiptWatchdogLastActivityAtOf(facts: ReceiptWatchdogFacts): number {
  return Math.max(
    0,
    facts.progressAt ?? 0,
    facts.silentFinishAt ?? 0,
    facts.startedAt ?? 0,
    facts.spawnedAt ?? 0,
    facts.revisedAt ?? 0,
    facts.lastResumeAt ?? 0,
  )
}

/**
 * 判定顺序固定：NOT_ENABLED → PLAN_PAUSED → TASK_PAUSED → NOT_RUNNING → HAS_EVIDENCE
 * → NO_ACCEPTANCE → NO_BINDING → ACTIVE（now - lastActivityAt < quietMs）。
 * candidate 当且仅当以上全部不成立，即 now - lastActivityAt >= quietMs。
 * 时钟回拨（now < lastActivityAt）按 ACTIVE 保守处理。
 */
export function receiptWatchdogCandidateOf(
  facts: ReceiptWatchdogFacts,
  quietMs: number = RECEIPT_WATCHDOG_QUIET_MS,
): ReceiptWatchdogDecision {
  const lastActivityAt = receiptWatchdogLastActivityAtOf(facts)
  const skip = (reason: ReceiptWatchdogSkipReason): ReceiptWatchdogDecision => ({
    candidate: false,
    reason,
    lastActivityAt,
  })
  if (facts.enabled !== true) return skip('NOT_ENABLED')
  if (facts.planPaused) return skip('PLAN_PAUSED')
  if (facts.taskPaused) return skip('TASK_PAUSED')
  if (facts.status !== 'running') return skip('NOT_RUNNING')
  if (facts.hasEvidence) return skip('HAS_EVIDENCE')
  if (!facts.hasAcceptance) return skip('NO_ACCEPTANCE')
  if (!facts.hasBinding) return skip('NO_BINDING')
  if (facts.now - lastActivityAt < quietMs) return skip('ACTIVE')
  return { candidate: true, lastActivityAt }
}

/** 每任务节流：undefined → false；lastKickAt 与 now 差 < ms（或时钟回拨）→ true。 */
export function receiptWatchdogThrottled(
  lastKickAt: number | undefined,
  now: number,
  ms: number = RECEIPT_WATCHDOG_TASK_THROTTLE_MS,
): boolean {
  if (lastKickAt === undefined) return false
  if (now < lastKickAt) return true
  return now - lastKickAt < ms
}

/** 同 key 冷却是否已过：undefined → true；now - attemptAt >= ms（时钟回拨 → false）。 */
export function receiptWatchdogCooldownElapsed(
  attemptAt: number | undefined,
  now: number,
  ms: number = RECEIPT_WATCHDOG_KEY_COOLDOWN_MS,
): boolean {
  if (attemptAt === undefined) return true
  if (now < attemptAt) return false
  return now - attemptAt >= ms
}
