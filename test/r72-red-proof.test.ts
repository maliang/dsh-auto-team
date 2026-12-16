/**
 * r72 反假绿门禁 2/4：applyReceipt 强制红证（01-design.md §3 R1–R11）。
 *
 * 断言口径：
 * - 缺红证 / 红证无效 → 不得 done/review，转 rework（attempts+1）或 failed（用尽），可见原因进账本；
 * - 合法红证 → done/review 照常，且 normalize 后落盘到 task.redProof；
 * - 未标 requireRedProof 的任务旧行为逐字不变；
 * - 重放同一份有效回执幂等；review→done 不清除已存红Proof。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GateEvidence, Plan, PlanTask, RedProofEvidence } from '../src/shared/types.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import { normalizeRedProof } from '../src/shared/red-proof.ts'

const now = 1_700_000_000_000

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'running',
    memberId: `m-dev-${id}`,
    ...overrides,
  }
}

function makePlan(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    createdAt: now,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...overrides,
  }
}

function makeState(tasks: PlanTask[], overrides: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: makePlan(tasks),
    plannedAt: now,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...overrides,
  }
}

function evidenceOf(taskId: string, overrides: Partial<GateEvidence> = {}): GateEvidence {
  return { taskId, command: 'pnpm -s test', exitCode: 0, tail: 'ok 1700 tests', artifacts: [], at: now, ...overrides }
}

function proofOf(overrides: Partial<RedProofEvidence> = {}): RedProofEvidence {
  return { command: 'node --test test/new-feature.test.ts', exitCode: 1, tail: 'not ok 1 - expected green', at: now - 1000, ...overrides }
}

function taskOf(state: RunState, id: string): PlanTask {
  const task = state.plan.tasks.find((item) => item.id === id)
  assert.ok(task, `任务 ${id} 应当还在`)
  return task
}

function lastMemberBody(state: RunState, taskId: string): string {
  const messages = state.messages.filter((item) => item.from === 'member' && item.taskId === taskId)
  const last = messages.at(-1)
  assert.ok(last, '回执必须落一条 member → captain 账本消息')
  return last.body
}

test('缺红证：requireRedProof 任务 verdict=done 不得 done，转 rework 且 attempts+1，原因可见', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now)

  const task = taskOf(next, 't1')
  assert.equal(task.status, 'rework', '缺红证不能 done')
  assert.equal(task.attempts, 1, '红证被拒等价门禁失败：attempts+1')
  assert.equal(task.redProof, undefined, '没有有效红证就不许落盘')
  assert.deepEqual(task.evidence, evidenceOf('t1'), '有效绿门禁 evidence 仍保存，面板能看到门禁 0 但红证缺失')
  const body = lastMemberBody(next, 't1')
  assert.match(body, /先红证明缺失/)
  assert.match(body, /requireRedProof/)
})

test('缺红证：verdict=review 同样不得进 review', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const next = applyReceipt(state, 't1', { verdict: 'review', evidence: evidenceOf('t1') }, now)
  const task = taskOf(next, 't1')
  assert.equal(task.status, 'rework')
  assert.equal(task.review, undefined, '被拒的回执不能留下 review 字段')
  assert.equal(task.attempts, 1)
  assert.match(lastMemberBody(next, 't1'), /先红证明缺失/)
})

test('缺红证且已到返工上限：转 failed 而不是 rework，并写可见原因', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true, attempts: 0 })])
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now, 1)
  const task = taskOf(next, 't1')
  assert.equal(task.status, 'failed')
  assert.equal(task.attempts, 1)
  const captain = next.messages.filter((item) => item.from === 'captain' && item.taskId === 't1')
  assert.ok(captain.length >= 1, '返工用尽要有 captain 可见通知')
  assert.match(captain.map((item) => item.body).join('\n'), /先红证明缺失/)
})

test('红证 exitCode=0 不算红：verdict=done 被拒并转 rework，不落盘 redProof', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const next = applyReceipt(
    state,
    't1',
    { verdict: 'done', evidence: evidenceOf('t1'), redProof: proofOf({ exitCode: 0 }) },
    now,
  )
  const task = taskOf(next, 't1')
  assert.equal(task.status, 'rework')
  assert.equal(task.attempts, 1)
  assert.equal(task.redProof, undefined)
  assert.match(lastMemberBody(next, 't1'), /exitCode 必须是非 0 数字/)
})

test('红证 exitCode=null / 命令为空 / 未来时间：都不算有效红证', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const cases: Array<{ name: string; proof: RedProofEvidence; reason: RegExp }> = [
    { name: 'null 退出码', proof: proofOf({ exitCode: null }), reason: /exitCode 必须是非 0 数字/ },
    { name: '空白命令', proof: proofOf({ command: '   ' }), reason: /command 为空/ },
    { name: '未来时间', proof: proofOf({ at: now + 10 * 60_000 }), reason: /晚于当前时间 5 分钟以上/ },
  ]
  for (const item of cases) {
    const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1'), redProof: item.proof }, now)
    const task = taskOf(next, 't1')
    assert.equal(task.status, 'rework', `${item.name} 应被拒`)
    assert.equal(task.redProof, undefined, `${item.name} 不得落盘`)
    assert.match(lastMemberBody(next, 't1'), item.reason, item.name)
  }
})

test('合法红证 + verdict=review → review，redProof trim/取整后落盘', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const submitted = proofOf({ command: '  node --test test/new-feature.test.ts  ', tail: '  boom  ', at: now - 1000.7, exitCode: 2 })
  const next = applyReceipt(state, 't1', { verdict: 'review', evidence: evidenceOf('t1'), redProof: submitted }, now)

  const task = taskOf(next, 't1')
  assert.equal(task.status, 'review')
  assert.equal(task.attempts, undefined, 'review 不增加 attempts')
  assert.deepEqual(task.redProof, normalizeRedProof(submitted))
  assert.deepEqual(task.redProof, {
    command: 'node --test test/new-feature.test.ts',
    exitCode: 2,
    tail: 'boom',
    at: Math.trunc(now - 1000.7),
  })
  assert.equal(task.review?.verdict, 'pass')
  assert.equal(task.review?.by, 'gate')
})

test('合法红证 + verdict=done → done，redProof 落盘且给下游的交接正常', () => {
  const state = makeState([
    makeTask('t1', { requireRedProof: true }),
    makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
  ])
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1'), redProof: proofOf() }, now)
  const task = taskOf(next, 't1')
  assert.equal(task.status, 'done')
  assert.deepEqual(task.redProof, proofOf())
  assert.equal(taskOf(next, 't2').status, 'pending', '有效红证通过后下游照常解锁')
  const peers = next.messages.filter((item) => item.from === 'peer')
  assert.equal(peers.length, 1)
})

test('未标 requireRedProof 的任务旧行为不变：无红证照常 done/review，无效红证不改变 verdict', () => {
  const state = makeState([makeTask('t1'), makeTask('t2', { status: 'review' })])
  const done = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now)
  assert.equal(taskOf(done, 't1').status, 'done')
  assert.equal(taskOf(done, 't1').attempts, undefined)
  assert.equal('redProof' in taskOf(done, 't1'), false, '没提交就没有 redProof 字段')
  assert.equal('requireRedProof' in taskOf(done, 't1'), false)

  const reviewed = applyReceipt(state, 't2', { verdict: 'review', evidence: evidenceOf('t2') }, now)
  assert.equal(taskOf(reviewed, 't2').status, 'review')

  // 未标注任务上提交 exitCode=0 的「红证」：不是红证但不影响旧判定，也不落盘。
  const ignored = applyReceipt(
    state,
    't1',
    { verdict: 'done', evidence: evidenceOf('t1'), redProof: proofOf({ exitCode: 0 }) },
    now,
  )
  assert.equal(taskOf(ignored, 't1').status, 'done')
  assert.equal(taskOf(ignored, 't1').redProof, undefined)
})

test('重放幂等：同一份有效回执重放两次，状态/attempts/redProof 不变，不重复交接', () => {
  const state = makeState([
    makeTask('t1', { requireRedProof: true }),
    makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
  ])
  const receipt = { verdict: 'done' as const, evidence: evidenceOf('t1'), redProof: proofOf() }
  const once = applyReceipt(state, 't1', receipt, now)
  const twice = applyReceipt(once, 't1', receipt, now + 1)

  assert.equal(taskOf(twice, 't1').status, 'done')
  assert.equal(taskOf(twice, 't1').attempts, undefined)
  assert.deepEqual(taskOf(twice, 't1').redProof, taskOf(once, 't1').redProof)
  assert.deepEqual(taskOf(twice, 't1').redProof, proofOf())
  assert.equal(taskOf(twice, 't2').status, 'pending')
  assert.equal(
    twice.messages.filter((item) => item.from === 'peer').length,
    1,
    '重放不得再发一条上游交接',
  )
})

test('重放不带 redProof 的 done 回执：回退到已落盘的 task.redProof，不误转 rework', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const once = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1'), redProof: proofOf() }, now)
  const replay = applyReceipt(once, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now + 1)
  assert.equal(taskOf(replay, 't1').status, 'done')
  assert.deepEqual(taskOf(replay, 't1').redProof, proofOf())
})

test('review→done（人工验收通过）不得清除已存 redProof', () => {
  // 模拟 reviewTask：review 状态的任务带着已存 redProof 被 applyReceipt(verdict:'done') 收口。
  const reviewState = makeState([
    makeTask('t1', { requireRedProof: true, status: 'review', redProof: proofOf(), evidence: evidenceOf('t1') }),
  ])
  const finished = applyReceipt(reviewState, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now)
  assert.equal(taskOf(finished, 't1').status, 'done')
  assert.deepEqual(taskOf(finished, 't1').redProof, proofOf(), 'review→done 必须保留已存红证')
})

test('本次提交了无效红证时不回退到 task.redProof；已有有效红证不被覆盖', () => {
  const stored = proofOf({ command: 'node --test test/stored.test.ts', exitCode: 1 })
  const state = makeState([makeTask('t1', { requireRedProof: true, redProof: stored })])
  const next = applyReceipt(
    state,
    't1',
    { verdict: 'done', evidence: evidenceOf('t1'), redProof: proofOf({ exitCode: 0 }) },
    now,
  )
  const task = taskOf(next, 't1')
  assert.equal(task.status, 'rework', 'R1：本次提交无效即拒，不因已有旧红证而放行')
  assert.deepEqual(task.redProof, stored, 'R9：无效 proof 永不覆盖已有有效红证')
})

test('红证被拒的 done 不解锁下游、不发上游交接', () => {
  const state = makeState([
    makeTask('t1', { requireRedProof: true }),
    makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
  ])
  const next = applyReceipt(state, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now)
  assert.equal(taskOf(next, 't1').status, 'rework')
  assert.equal(taskOf(next, 't2').status, 'blocked', '被拒的 done 不得解锁下游')
  assert.equal(next.messages.filter((item) => item.from === 'peer').length, 0, '被拒的 done 不得发交接')
})

test('有效红证随 rework 回执提交时也落盘，供后续不带红证的 done 回执回退', () => {
  const state = makeState([makeTask('t1', { requireRedProof: true })])
  const reworked = applyReceipt(
    state,
    't1',
    { verdict: 'rework', note: '门禁未过', evidence: evidenceOf('t1', { exitCode: 1 }), redProof: proofOf() },
    now,
  )
  assert.equal(taskOf(reworked, 't1').status, 'rework')
  assert.deepEqual(taskOf(reworked, 't1').redProof, proofOf())

  const done = applyReceipt(reworked, 't1', { verdict: 'done', evidence: evidenceOf('t1') }, now + 1)
  assert.equal(taskOf(done, 't1').status, 'done')
  assert.deepEqual(taskOf(done, 't1').redProof, proofOf())
})
