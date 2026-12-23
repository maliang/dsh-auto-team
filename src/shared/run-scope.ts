/**
 * r79：动作作用域单一真值（host 目标解析与 client 附加 runId 共用同一份分类）。
 *
 * - run 级动作：目标是一个 run（显式 runId 必达目标 run；缺省 = 最新 run 旧语义）。
 * - 会话级动作：改的是会话/全局配置，body.runId 一律忽略。
 *
 * 两个集合必须互斥且并集 == `PanelAction['type']`（由测试逐一对账）。
 */
import type { PanelAction } from './types.ts'

/** 18 个：目标是一个 run。 */
export const RUN_SCOPED_ACTION_TYPES = [
  'pause', 'resumeTeam', 'dispatch', 'cancel', 'closeRun',
  'setTaskRole', 'cancelTask', 'skipTask', 'pauseTask', 'resumeTask',
  'updateAcceptance', 'message', 'resume', 'receipt', 'reviewTask',
  'confirmPending', 'rejectPending', 'forceParallel',
] as const

/** 8 个：会话/全局配置，body.runId 一律忽略。 */
export const SESSION_ACTION_TYPES = [
  'toggle', 'saveRole', 'deleteRole', 'restoreDefaultRoles',
  'saveSettings', 'saveMemory', 'deleteMemory', 'curateMemory',
] as const

/** confirm/reject 的目标只能由 body.runId 给出（action 自身没有 runId 字段），必须显式。 */
export const RUN_ID_REQUIRED_TYPES = ['confirmPending', 'rejectPending'] as const

/**
 * r91：入口**不持 run 锁**的 run 级动作。
 *
 * `receipt` 的门禁执行可能长时间悬挂，整段等待不能放进 run 锁：否则同 run 的其它动作
 * 与「门禁悬空自愈」都被堵在同一把锁后面。bridge 对 receipt 分三段处理：
 * 锁内预检并登记 gate 态 → 锁外跑门禁 → 再取锁按最新状态落盘（门禁期间被修订/取消/暂停/
 * 交接的竞态由第三段判定，旧结果不覆盖新状态）。
 */
export const RUN_LOCK_EXEMPT_ACTION_TYPES = ['receipt'] as const

export type RunScopedActionType = (typeof RUN_SCOPED_ACTION_TYPES)[number]
export type SessionActionType = (typeof SESSION_ACTION_TYPES)[number]

const RUN_SCOPED_SET: ReadonlySet<string> = new Set<string>(RUN_SCOPED_ACTION_TYPES)
const RUN_ID_REQUIRED_SET: ReadonlySet<string> = new Set<string>(RUN_ID_REQUIRED_TYPES)
const RUN_LOCK_EXEMPT_SET: ReadonlySet<string> = new Set<string>(RUN_LOCK_EXEMPT_ACTION_TYPES)

export function isRunScopedAction(type: PanelAction['type']): boolean {
  return RUN_SCOPED_SET.has(type)
}

export function requiresExplicitRunId(type: PanelAction['type']): boolean {
  return RUN_ID_REQUIRED_SET.has(type)
}

/** 入口是否豁免 run 锁（豁免者在执行体内自行分段持锁，不改变它的 run 级语义）。 */
export function isRunLockExemptAction(type: PanelAction['type']): boolean {
  return RUN_LOCK_EXEMPT_SET.has(type)
}
