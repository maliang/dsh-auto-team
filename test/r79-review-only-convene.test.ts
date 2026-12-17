/**
 * r79 / z6：仅剩待验收（review）任务的 run 必须仍能被自动派发路径召集验收成员。
 *
 * 覆盖：
 *  ① review-only 的 state 在 shouldAutoDispatch 返回 { ok: true }（其它门不变：暂停/终态仍拒绝）；
 *  ② 无 ready 且无 review 仍返回 false「没有就绪任务」；
 *  ③ 假 spawn / sendMessage 驱动真 dispatcher + 真 dispatchReady：对 review-only run 调用
 *     conveneReviewers 并发出待验收清单；started=0、failed=0 不算失败，不累计退避。
 *
 * 红证（修复前）：
 *  - ① 会因 shouldAutoDispatch 在 ready.length===0 时直接返回 false 而红；
 *  - ③ 会因 dispatcher 被该闸门挡下、spawnCalls/sendCalls 均为 0 而红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GateEvidence, Plan, PlanTask, Role } from '../src/shared/types.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import type { RoleRepo } from '../src/host/roles/repo.ts'
import { createAutoDispatcher, shouldAutoDispatch } from '../src/host/team/auto-dispatch.ts'
import {
  dispatchReady,
  resetReviewConveneState,
  type DispatchDeps,
  type SpawnInput,
} from '../src/host/team/dispatch.ts'

const NOW = 1_700_000_000_000
const SESSION = 'sess-r79-z6'
const RUN = 'run-r79-z6'

function roleOf(id: string, name: string): Role {
  return { id, name, duty: `${name}的职责`, skillIds: [], builtin: false, updatedAt: NOW }
}

function roleRepoOf(roles: Role[]): RoleRepo {
  const map = new Map(roles.map((role) => [role.id, role]))
  return {
    list: () => [...map.values()],
    get: (id: string) => map.get(id),
    save: (role: Role) => ({ ok: true as const, role }),
    remove: () => ({ ok: true as const }),
    seed: () => {},
    restoreDefaults: () => ({ restored: [], kept: [] }),
  }
}

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status: 'pending',
    ...over,
  }
}

function evidenceOf(taskId: string, exitCode = 0): GateEvidence {
  return { taskId, command: 'exit 0', exitCode, tail: '', artifacts: [], at: NOW - 1_000 }
}

function reviewedTask(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return taskOf(id, {
    status: 'review',
    memberId: 'm-dev-t1',
    writeScopes: ['src/host/team/auto-dispatch.ts'],
    evidence: evidenceOf(id, 0),
    review: { verdict: 'pass', at: NOW - 500, by: 'gate', reasons: ['门禁通过（退出码 0），等待人工验收'] },
    ...over,
  })
}

function planOf(tasks: PlanTask[], over: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...over,
  }
}

function stateOf(tasks: PlanTask[], over: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: planOf(tasks),
    plannedAt: NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...over,
  }
}

/* ───────────── ① review-only 的 state 必须放行（其它门不变） ───────────── */

test('r79 ① review-only state：shouldAutoDispatch 返回 ok:true', () => {
  const reviewOnly = stateOf([reviewedTask('t1')])
  assert.deepEqual(shouldAutoDispatch(reviewOnly), { ok: true }, '只剩 review 任务也必须放行去召集验收成员')

  // 混合态：review + pending 仍放行。
  const mixed = stateOf([reviewedTask('t1'), taskOf('t2')])
  assert.deepEqual(shouldAutoDispatch(mixed), { ok: true })

  // 其它门不变：团队级 pause 记账仍拒绝，即使有 review 任务（plan.status 还是 dispatching）。
  const paused = stateOf([reviewedTask('t1')], {
    pause: { at: NOW, planStatus: 'dispatching', tasks: {} },
  })
  const pausedVerdict = shouldAutoDispatch(paused)
  assert.equal(pausedVerdict.ok, false)
  assert.match(pausedVerdict.reason ?? '', /暂停/)

  // 其它门不变：paused 计划状态仍拒绝。
  const pausedPlan = stateOf([reviewedTask('t1')], {
    plan: planOf([reviewedTask('t1')], { status: 'paused' }),
  })
  const pausedPlanVerdict = shouldAutoDispatch(pausedPlan)
  assert.equal(pausedPlanVerdict.ok, false)
  assert.match(pausedPlanVerdict.reason ?? '', /paused/)

  // 其它门不变：终态计划仍拒绝，即使任务里残留 review。
  for (const status of ['terminated', 'cancelled'] as const) {
    const closed = stateOf([reviewedTask('t1')], { plan: planOf([reviewedTask('t1')], { status }) })
    const verdict = shouldAutoDispatch(closed)
    assert.equal(verdict.ok, false, `${status} 计划不得因 review 任务被放行`)
    assert.match(verdict.reason ?? '', new RegExp(status))
  }
})

/* ───────────── ② 无 ready 无 review 仍 false「没有就绪任务」 ───────────── */

test('r79 ② 无 ready 无 review：仍 false 且原因「没有就绪任务」', () => {
  const allDone = stateOf([taskOf('t1', { status: 'done' })])
  const doneVerdict = shouldAutoDispatch(allDone)
  assert.equal(doneVerdict.ok, false)
  assert.equal(doneVerdict.reason, '没有就绪任务')

  const blocked = stateOf([taskOf('t1', { status: 'blocked', dependsOn: ['t0'] })])
  const blockedVerdict = shouldAutoDispatch(blocked)
  assert.equal(blockedVerdict.ok, false)
  assert.equal(blockedVerdict.reason, '没有就绪任务')

  const onlyPaused = stateOf([taskOf('t1', { status: 'paused' })])
  const pausedVerdict = shouldAutoDispatch(onlyPaused)
  assert.equal(pausedVerdict.ok, false)
  assert.equal(pausedVerdict.reason, '没有就绪任务')
})

/* ───── ③ 真 dispatcher + 真 dispatchReady：review-only 走 convene 并发出清单 ───── */

test('r79 ③ review-only run：dispatcher 召集 QA 并发出待验收清单，started=0/failed=0 不算失败', async () => {
  resetReviewConveneState()
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r79-z6-'))
  const dispatcherRef: { current?: ReturnType<typeof createAutoDispatcher> } = {}
  try {
    const store = new RunsStore(dir)
    store.save(stateOf([reviewedTask('t1')]))

    const spawnCalls: SpawnInput[] = []
    const sentCalls: Array<{ memberId: string; text: string; sessionId: string }> = []
    const errors: string[] = []
    const deps: DispatchDeps = {
      store,
      roles: roleRepoOf([roleOf('dev', '开发'), roleOf('qa', 'QA')]),
      buildPrompt: (input) => `QA 验收提示：${input.task.title}（${input.name}）`,
      listMembers: async () => [],
      spawn: async (input) => {
        spawnCalls.push(input)
        return { ok: true, memberId: 'qa-review-1' }
      },
      sendMessage: async (memberId, text, sessionId) => {
        sentCalls.push({ memberId, text, sessionId: sessionId ?? '' })
        return { ok: true }
      },
      now: () => NOW,
    }

    const dispatcher = createAutoDispatcher({
      store,
      dispatch: (state) => dispatchReady(state, deps),
      onError: (_runId, text) => errors.push(text),
    })
    dispatcherRef.current = dispatcher

    const reports = await dispatcher.tick()
    assert.equal(reports.length, 1, 'review-only run 必须被 tick 纳入并实际调了派发端口')
    const report = reports[0]!
    assert.equal(report.runId, RUN)
    assert.equal(report.attempted, true, '必须真正进入 dispatchReady 才能走 conveneReviewers')
    assert.deepEqual(report.started, [], 'review-only 不应起新任务成员')
    assert.equal(report.failed, 0, 'started=0 且 failed=0 不算失败')
    assert.deepEqual(report.errors, [])
    assert.equal(report.reason, undefined, '不应被标记为失败原因')

    assert.equal(spawnCalls.length, 1, '必须召集一名 QA')
    assert.equal(spawnCalls[0]?.role?.id, 'qa', '召集的是 qa 角色')
    assert.equal(spawnCalls[0]?.task.id, 't1')
    assert.equal(sentCalls.length, 1, '必须发出待验收清单')
    assert.equal(sentCalls[0]?.memberId, 'qa-review-1')
    assert.equal(sentCalls[0]?.sessionId, SESSION)
    const text = sentCalls[0]?.text ?? ''
    assert.match(text, /待验收任务（1 个）/)
    assert.match(text, /t1/)
    assert.match(text, /门禁退出码 0/)

    // 召集只发言、不改任务状态；binding 落 qa 角色。
    const after = store.load(RUN)!
    assert.equal(after.plan.tasks[0]?.status, 'review', '召集不得改任务状态')
    assert.equal(after.bindings.length, 1)
    assert.equal(after.bindings[0]?.roleId, 'qa')
    assert.equal(after.bindings[0]?.memberId, 'qa-review-1')
    assert.ok(
      after.messages.some(
        (message) => message.from === 'captain' && message.toMemberId === 'qa-review-1' && message.body === text,
      ),
      '账本必须留下队长 → QA 的待验收清单',
    )

    // 连续多轮 tick（超过 AUTO_DISPATCH_RETRY_LIMIT=3）：每轮仍进入派发端口，不被判失败/退避卡死；
    // convene 幂等（同批只发一条），不重复建人/发消息。
    for (let index = 0; index < 4; index += 1) {
      const next = await dispatcher.tick()
      assert.equal(next.length, 1, `第 ${index + 2} 轮仍应尝试派发（不得累计失败进入退避）`)
      assert.equal(next[0]?.attempted, true)
      assert.equal(next[0]?.failed, 0)
      assert.deepEqual(next[0]?.started, [])
    }
    assert.equal(spawnCalls.length, 1, '同批 review 只召集一次')
    assert.equal(sentCalls.length, 1, '同批待验收清单只发一次')
    assert.deepEqual(errors, [], 'started=0 且 failed=0 不得触发 onError')
  } finally {
    dispatcherRef.current?.dispose()
    resetReviewConveneState()
    rmSync(dir, { recursive: true, force: true })
  }
})
