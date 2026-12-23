/**
 * r91：门禁证据 → 结论的**唯一判定**（纯函数，零宿主 / 零 IO）。
 *
 * bridge 回执链路与 watcher 悬空自愈都必须经过这里；任一便携入口再写第二份
 * 「0 / 非 0 / null」分支，就会出现「超时被当失败 rework」或「旧 null 永久沉默」。
 */
import type { GateEvidence } from '../../shared/types.ts'
import {
  GATE_TIMEOUT_ESCALATION_CAP_MS,
  GATE_TIMEOUT_ESCALATION_FACTOR,
  GATE_TIMEOUT_MAX_STREAK,
  GATE_TIMEOUT_MS,
  SETTINGS_LIMITS,
} from '../config.ts'

/**
 * - `complete`：退出码 0（收尾 done / review 由调用方按 needsReviewOf 定）；
 * - `fail`：真实非 0 数字退出码（转返工，attempts+1）；
 * - `retry`：退出码 null 且带 `timeout: true`（超时被杀，不是断言失败，良性重试）；
 * - `unknown`：其它一切（null 无标记、缺证据、非法值）—— 不可判定，绝不能猜成失败或通过。
 */
export type GateVerdict = 'complete' | 'fail' | 'retry' | 'unknown'

/** 门禁证据的唯一判定表（见诊断 §4.1）。 */
export function gateVerdictOf(evidence: GateEvidence | undefined | null): GateVerdict {
  const exitCode = evidence?.exitCode
  if (exitCode === 0) return 'complete'
  if (typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0) return 'fail'
  if (exitCode === null && evidence?.timeout === true) return 'retry'
  return 'unknown'
}

/**
 * r91：超时后的有效门禁超时。基数沿用 settings / 注入值（不改默认 300000 与可配域），
 * 按已发生的超时次数翻倍升级，封顶 600000；非法基数回落到 GATE_TIMEOUT_MS。
 */
export function escalatedGateTimeoutMsOf(baseMs: number | undefined, gateTimeouts: number | undefined): number {
  const [minMs, maxMs] = SETTINGS_LIMITS.gateTimeoutMs
  const rawBase = typeof baseMs === 'number' && Number.isFinite(baseMs) && baseMs > 0 ? baseMs : GATE_TIMEOUT_MS
  const base = Math.min(maxMs, Math.max(minMs, Math.round(rawBase)))
  const streak = typeof gateTimeouts === 'number' && Number.isFinite(gateTimeouts) && gateTimeouts > 0
    ? Math.min(Math.floor(gateTimeouts), 8)
    : 0
  const escalated = base * GATE_TIMEOUT_ESCALATION_FACTOR ** streak
  return Math.min(GATE_TIMEOUT_ESCALATION_CAP_MS, maxMs, escalated)
}

/** 连续超时达到上限（本次超时将用尽）—— 调用方落明确失败/待人工，不再自动重跑。 */
export function gateTimeoutStreakExhausted(gateTimeouts: number | undefined): boolean {
  return (gateTimeouts ?? 0) >= GATE_TIMEOUT_MAX_STREAK
}
