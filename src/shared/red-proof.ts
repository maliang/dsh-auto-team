/**
 * r72 反假绿门禁：红证（先红证明）的纯校验与归一。
 *
 * 这里只判形状与时间，不跑命令、不碰宿主；状态判定由 team/dispatch.ts applyReceipt 单点执行。
 */
import type { RedProofEvidence } from './types.ts'

export const RED_PROOF_COMMAND_MAX = 2000
export const RED_PROOF_TAIL_MAX = 4000
export const RED_PROOF_FUTURE_SKEW_MS = 5 * 60_000

export type RedProofRejection =
  | 'missing'
  | 'not-object'
  | 'bad-command'
  | 'bad-exit-code'
  | 'bad-tail'
  | 'bad-at'
  | 'future-at'

/**
 * 校验红证；`null` = 有效（或任务未标注 requireRedProof）。
 *
 * 规则：任务未严格标注 `true` 一律不要求；`command` trim 后非空且 ≤2000；
 * `exitCode` 必须是有限非 0 数字（0/null/NaN/Infinity 都不算先红）；`tail` 字符串且 ≤4000；
 * `at` 有限正数且不晚于 `now + 5min`。
 */
export function redProofRejectionOf(
  requireRedProof: boolean | undefined,
  proof: unknown,
  now: number,
): RedProofRejection | null {
  if (requireRedProof !== true) return null
  if (proof === undefined) return 'missing'
  if (proof === null || typeof proof !== 'object' || Array.isArray(proof)) return 'not-object'
  const record = proof as Record<string, unknown>
  const command = record.command
  if (typeof command !== 'string' || command.trim() === '' || command.trim().length > RED_PROOF_COMMAND_MAX) {
    return 'bad-command'
  }
  const exitCode = record.exitCode
  if (typeof exitCode !== 'number' || !Number.isFinite(exitCode) || exitCode === 0) return 'bad-exit-code'
  const tail = record.tail
  if (typeof tail !== 'string' || tail.trim().length > RED_PROOF_TAIL_MAX) return 'bad-tail'
  const at = record.at
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return 'bad-at'
  if (at > now + RED_PROOF_FUTURE_SKEW_MS) return 'future-at'
  return null
}

/** 是否是一份「有效红证」（与任务是否 requireRedProof 无关）。 */
export function isValidRedProof(proof: unknown, now: number): proof is RedProofEvidence {
  return redProofRejectionOf(true, proof, now) === null
}

/** 只做 trim（command/tail）与数值取整，不做合法性兜底。 */
export function normalizeRedProof(proof: RedProofEvidence): RedProofEvidence {
  return {
    command: typeof proof.command === 'string' ? proof.command.trim() : proof.command,
    exitCode:
      typeof proof.exitCode === 'number' && Number.isFinite(proof.exitCode)
        ? Math.trunc(proof.exitCode)
        : proof.exitCode,
    tail: typeof proof.tail === 'string' ? proof.tail.trim() : proof.tail,
    at: typeof proof.at === 'number' && Number.isFinite(proof.at) ? Math.trunc(proof.at) : proof.at,
  }
}

/** 中文可见拒绝原因（非空，供重试提示与面板文案复用）。 */
export function redProofRejectText(reason: RedProofRejection, taskId: string): string {
  switch (reason) {
    case 'missing':
      return `先红证明缺失：任务 ${taskId} 标记了 requireRedProof，本次回执未带 redProof，且任务上没有已记录的有效红证。请在没有修复的代码上运行新测试并让退出码非 0，把 {command, exitCode, tail, at} 一起提交。`
    case 'not-object':
      return 'redProof 不是对象。'
    case 'bad-command':
      return `redProof.command 为空或超过 ${RED_PROOF_COMMAND_MAX} 字符。`
    case 'bad-exit-code':
      return 'redProof.exitCode 必须是非 0 数字（0、null、超时都不算先红）。'
    case 'bad-tail':
      return `redProof.tail 不是字符串或超过 ${RED_PROOF_TAIL_MAX} 字符。`
    case 'bad-at':
      return 'redProof.at 不是有效的毫秒时间戳。'
    case 'future-at':
      return 'redProof.at 晚于当前时间 5 分钟以上，不能当作已发生的证据。'
  }
}
