/**
 * r91 探针 B：`gate` + 本次证据 exitCode=null（超时）时，`advanceStuckGates` 既不收尾
 * 也不走「残留 gate」退回分支 —— 任务可以永远停在 gate（静默卡死）。
 *
 * 复跑：node docs/teamflow/2026-12-23-r91-gate-timeout/probes/gate-null-evidence-probe.ts
 * 纯逻辑（无 spawn、无 IO），用固定时钟。
 */
import { stuckGateOf } from '../../../../src/host/team/dispatch.ts'
import { advanceStuckGates } from '../../../../src/host/team/watcher.ts'
import { RUN_STATE_VERSION, type RunState } from '../../../../src/host/store.ts'
import type { GateEvidence, PlanTask } from '../../../../src/shared/types.ts'

const NOW = 1_800_000_000_000

function task(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'qa',
    dependsOn: [],
    acceptance: 'bash scripts/qa-mysql57-backup.sh',
    status: 'gate',
    ...overrides,
  }
}

function stateOf(tasks: PlanTask[]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId: 'run-probe',
      sessionId: 'sess-probe',
      createdAt: NOW - 3_600_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
    },
    plannedAt: NOW - 3_600_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    progress: {},
  }
}

const timeoutEvidence: GateEvidence = {
  taskId: 't3',
  command: 'bash scripts/qa-mysql57-backup.sh',
  exitCode: null,
  tail: '超时（180000ms）已被 SIGKILL 终止',
  artifacts: [],
  at: NOW - 600_000,
}

// 形态 1（r91 现场）：gateAttemptAt 早于本次证据 → freshEvidence 命中，但 exitCode=null
const fresh = stateOf([task('t3', { gateAttemptAt: NOW - 601_000, evidence: timeoutEvidence })])
const r1 = advanceStuckGates(fresh, { now: NOW, gateTimeoutMs: 180_000 })
console.log('形态1 gate+null 证据（本次证据）：changed =', r1.changed, '任务状态 =', r1.state.plan.tasks[0].status)
console.log('  stuckGateOf →', stuckGateOf(r1.state.plan.tasks[0]))

// 形态 2：没有本次证据的残留 gate（对照组，r90 已修好）
const residue = stateOf([task('t3', { gateAttemptAt: NOW - 600_000 })])
const r2 = advanceStuckGates(residue, { now: NOW, gateTimeoutMs: 180_000 })
console.log('形态2 gate 无证据（残留）：changed =', r2.changed, '任务状态 =', r2.state.plan.tasks[0].status)

// 再等 1 小时，形态 1 是否会被任何后续 tick 推动
const later = advanceStuckGates(fresh, { now: NOW + 3_600_000, gateTimeoutMs: 180_000 })
console.log('形态1 再等 1 小时：changed =', later.changed, '任务状态 =', later.state.plan.tasks[0].status)
