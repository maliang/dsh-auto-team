/**
 * r85 / g7：返工后复核召集永久静默。
 *
 * 事故：原签名只看待验任务 id（`pending.map(id).sort().join(',')`）。任务
 * review → rework → review 后 id 不变 → 签名不变 → 永久命中 `record.signature === signature`
 * 被判 COOLDOWN，过了门禁也没人再收到复核清单。
 *
 * 覆盖：
 *  ① 首轮只发一次；同一轮重复 tick（含任务顺序变化、时钟前进）仍幂等 COOLDOWN；
 *  ② 任务逐字走 rework（真 applyReceipt）后无待验任务 → NO_REVIEW；返工门禁过转回
 *     review 后签发的新签名不再等于旧签名：冷却窗口内仍 COOLDOWN（原冷却规则不变），
 *     过冷却后重新发一次复核清单（复用原 QA 成员，不重复建人）；新轮内再次 tick 仍幂等；
 *     再返工一轮同样能重新召集；
 *  ③ 同任务同 attempts 但证据时刻更新（新证据）也算新一轮：冷却过后重新发；
 *  ④ 无 QA 角色回归不变：NO_QA_ROLE，不 spawn、不发消息、state 原样；
 *  ⑤ 无 send port 回归不变：NO_SEND_PORT，建档并写明原因，但失败不记签名，补上端口后
 *     同一时刻仍能送达。
 *
 * 红证（修复前）：
 *  - ② 返工后转回 review 的 tick 会被旧签名相等判成 COOLDOWN，sent 永远停在 1 条；
 *  - ③ 同任务新证据同样被旧签名挡下，sent 不会增加。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { GateEvidence, Plan, PlanTask, Role } from '../src/shared/types.ts'
import { RUN_STATE_VERSION, type RunState } from '../src/host/store.ts'
import type { RoleRepo } from '../src/host/roles/repo.ts'
import {
  applyReceipt,
  conveneReviewers,
  resetReviewConveneState,
  REVIEW_CONVENE_COOLDOWN_MS,
  type ReviewConveneDeps,
} from '../src/host/team/dispatch.ts'

const NOW = 1_700_000_000_000
const SESSION = 'sess-r85-g7'
const RUN = 'run-r85-g7'

/* ───────────────────────────── 夹具 ───────────────────────────── */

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

function evidenceOf(taskId: string, exitCode: number, at: number): GateEvidence {
  return { taskId, command: 'node --test test/x.test.ts', exitCode, tail: '', artifacts: [], at }
}

function reviewTaskOf(id: string, at = NOW - 1_000, over: Partial<PlanTask> = {}): PlanTask {
  return taskOf(id, {
    status: 'review',
    attempts: 0,
    memberId: 'm-dev-t1',
    writeScopes: ['src/host/team/dispatch.ts'],
    evidence: evidenceOf(id, 0, at),
    review: { verdict: 'pass', at: at + 100, by: 'gate', reasons: ['门禁通过（退出码 0），等待人工验收'] },
    ...over,
  })
}

function planOf(tasks: PlanTask[]): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
  }
}

function stateOf(tasks: PlanTask[]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: planOf(tasks),
    plannedAt: NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
  }
}

function taskIn(state: RunState, id: string): PlanTask {
  const found = state.plan.tasks.find((task) => task.id === id)
  assert.ok(found, `夹具里必须有任务 ${id}`)
  return found
}

interface Harness {
  deps: ReviewConveneDeps
  spawned: string[]
  sent: Array<{ memberId: string; text: string; sessionId?: string }>
}

function harnessOf(options: { roles?: Role[]; send?: boolean; now: () => number }): Harness {
  const roles = options.roles ?? [roleOf('dev', '开发'), roleOf('qa', '验收')]
  const spawned: string[] = []
  const sent: Array<{ memberId: string; text: string; sessionId?: string }> = []
  const deps: ReviewConveneDeps = {
    roles: roleRepoOf(roles),
    spawn: async (input) => {
      spawned.push(input.name)
      return { ok: true, memberId: `qa-review-${spawned.length}` }
    },
    buildPrompt: () => 'prompt',
    listMembers: async () => [],
    hostMembers: [],
    now: options.now,
    ...(options.send === false
      ? {}
      : {
          sendMessage: async (memberId: string, text: string, sessionId?: string) => {
            sent.push({ memberId, text, sessionId })
            return { ok: true as const }
          },
        }),
  }
  return { deps, spawned, sent }
}

/* ───────────── ① 首轮发一次；同轮重复 tick 幂等 ───────────── */

test('r85 ① 首轮只发一次；同拍/换序/跨冷却期的同轮重复 tick 仍 COOLDOWN', async () => {
  resetReviewConveneState()
  let clock = NOW
  const h = harnessOf({ now: () => clock })
  const state = stateOf([reviewTaskOf('t1'), reviewTaskOf('t2')])

  const first = await conveneReviewers(state, h.deps)
  assert.ok(first.convened, '首轮出现 review 任务必须召集一次')
  assert.equal(first.convened?.created, true, '没有 qa 成员时按角色新建')
  assert.deepEqual(first.convened?.taskIds, ['t1', 't2'], '一次带全部待验任务')
  assert.equal(h.spawned.length, 1, '只建一个 QA 成员')
  assert.deepEqual(
    h.sent.map((item) => item.memberId),
    ['qa-review-1'],
    '首轮只发一条消息',
  )
  assert.equal(first.state.messages.length, 1, '账本恰一条（队长 → QA）')
  assert.deepEqual(
    first.state.plan.tasks.map((task) => task.status),
    ['review', 'review'],
    '召集只发言、不改任务状态',
  )

  // 同拍再 tick：不重复吵。
  const sameTick = await conveneReviewers(first.state, h.deps)
  assert.equal(sameTick.skipped, 'COOLDOWN', '同拍重复 tick 必须幂等')
  assert.equal(sameTick.state.messages.length, 1, '同拍不得再写账本')
  assert.equal(h.sent.length, 1, '同拍不得再发消息')
  assert.equal(h.spawned.length, 1, '同拍不得再建人')

  // 任务顺序变化但仍是同一轮：签名按任务排序，仍判同一轮。
  const reordered: RunState = {
    ...first.state,
    plan: { ...first.state.plan, tasks: [...first.state.plan.tasks].reverse() },
  }
  const afterReorder = await conveneReviewers(reordered, h.deps)
  assert.equal(afterReorder.skipped, 'COOLDOWN', '同一轮换序仍按同一签名幂等')

  // 即使时钟越过冷却期，同一轮也不重复发（幂等不是冷却）。
  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS * 3
  const late = await conveneReviewers(first.state, h.deps)
  assert.equal(late.skipped, 'COOLDOWN', '同一轮跨冷却期仍不得重复召集')
  assert.equal(h.sent.length, 1, '整段同轮过程 sent 始终为 1')
  assert.equal(h.spawned.length, 1)
})

/* ───────────── ② rework 后新一轮 review 重新召集 ───────────── */

test('r85 ② rework → review 后签名变化：冷却过后重新发一次，同轮再 tick 幂等', async () => {
  resetReviewConveneState()
  let clock = NOW
  const h = harnessOf({ now: () => clock })

  // 首轮：发一次。
  const first = await conveneReviewers(stateOf([reviewTaskOf('t1')]), h.deps)
  assert.ok(first.convened, '首轮必须召集')
  assert.equal(h.sent.length, 1, '首轮恰一条')
  assert.equal(taskIn(first.state, 't1').attempts, 0)

  // 返工：真 applyReceipt 落 rework（attempts 0→1，新证据）。
  clock = NOW + 60_000
  const reworked = applyReceipt(
    first.state,
    't1',
    { verdict: 'rework', note: '验收未通过：按必改项修改', evidence: evidenceOf('t1', 0, clock) },
    clock,
    5,
  )
  const afterRework = taskIn(reworked, 't1')
  assert.equal(afterRework.status, 'rework', '夹具前置：任务必须已转返工')
  assert.equal(afterRework.attempts, 1, '夹具前置：返工使 attempts 递增')
  const noPending = await conveneReviewers(reworked, h.deps)
  assert.equal(noPending.skipped, 'NO_REVIEW', '返工态没有待验任务，不得召集')
  assert.equal(h.sent.length, 1, '返工态不得多发')

  // 返工门禁过：真 applyReceipt 落回 review（同一 taskId，新证据/新 review 时刻）。
  clock = NOW + 90_000
  const backToReview = applyReceipt(
    reworked,
    't1',
    { verdict: 'review', evidence: evidenceOf('t1', 0, clock) },
    clock,
    5,
  )
  const secondRoundTask = taskIn(backToReview, 't1')
  assert.equal(secondRoundTask.status, 'review', '夹具前置：返工门禁过必须转回 review')
  assert.equal(secondRoundTask.attempts, 1, '复核轮 attempts 保留 1')
  assert.notEqual(secondRoundTask.review?.at, taskIn(first.state, 't1').review?.at, '新 review 时刻')
  assert.notEqual(secondRoundTask.evidence?.at, taskIn(first.state, 't1').evidence?.at, '新证据时刻')

  // 还差 210s 才满 5 分钟：新签名走「跨批次冷却」分支，冷却仍按原规则生效。
  const withinCooldown = await conveneReviewers(backToReview, h.deps)
  assert.equal(withinCooldown.skipped, 'COOLDOWN', '新轮距上次发送不足冷却期仍应等待')
  assert.equal(h.sent.length, 1, '冷却窗口内不得补发')

  // 冷却满：同一个新轮签名的 tick 必须重新发复核清单（修复前此步永远 COOLDOWN）。
  const messagesBeforeConvene = backToReview.messages.length
  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS
  const second = await conveneReviewers(backToReview, h.deps)
  assert.ok(second.convened, 'rework 后新轮 review 冷却过后必须重新召集')
  assert.equal(second.convened?.created, false, '必须复用上一轮还活着的 QA 成员，不重复建人')
  assert.equal(second.convened?.memberId, 'qa-review-1', '复核仍发给同一 QA')
  assert.deepEqual(second.convened?.taskIds, ['t1'])
  assert.equal(h.spawned.length, 1, '两轮合计只建一个 QA')
  assert.equal(h.sent.length, 2, '两轮合计恰两条消息')
  assert.match(h.sent[1]?.text ?? '', /待验收任务（1 个）/, '第二条仍是待验收清单')
  assert.equal(
    second.state.messages.length,
    messagesBeforeConvene + 1,
    '复核发送恰新增一条队长 → QA 账本',
  )
  assert.equal(taskIn(second.state, 't1').status, 'review', '复核轮召集仍不改任务状态')

  // 新轮内重复 tick：幂等，不重复吵。
  const newRoundAgain = await conveneReviewers(second.state, h.deps)
  assert.equal(newRoundAgain.skipped, 'COOLDOWN', '新一轮内重复 tick 仍幂等')
  assert.equal(h.sent.length, 2, '新一轮内不得补发')

  // 再返工一轮（attempts 1→2），同样能重新召集。
  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS + 10_000
  const reworkedAgain = applyReceipt(
    second.state,
    't1',
    { verdict: 'rework', note: '再次打回', evidence: evidenceOf('t1', 0, clock) },
    clock,
    5,
  )
  assert.equal(taskIn(reworkedAgain, 't1').attempts, 2)
  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS + 20_000
  const reviewAgain = applyReceipt(
    reworkedAgain,
    't1',
    { verdict: 'review', evidence: evidenceOf('t1', 0, clock) },
    clock,
    5,
  )
  assert.equal(taskIn(reviewAgain, 't1').status, 'review')
  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS * 2
  const third = await conveneReviewers(reviewAgain, h.deps)
  assert.ok(third.convened, '第二轮返工后复核同样必须重新召集')
  assert.equal(third.convened?.created, false, '仍复用同一 QA')
  assert.equal(h.sent.length, 3, '三轮合计三条消息')
})

/* ───────────── ③ 同 attempts 但新证据也要能重新发 ───────────── */

test('r85 ③ 同一任务同 attempts 但证据时刻更新：签字变化，冷却过后重新召集', async () => {
  resetReviewConveneState()
  let clock = NOW
  const h = harnessOf({ now: () => clock })

  const first = await conveneReviewers(stateOf([reviewTaskOf('t1')]), h.deps)
  assert.ok(first.convened)
  assert.equal(h.sent.length, 1)

  // 仅刷新证据/review 时刻（attempts 不变），模拟新一轮待验收。
  const refreshed: RunState = {
    ...first.state,
    plan: {
      ...first.state.plan,
      tasks: first.state.plan.tasks.map((task) =>
        task.id === 't1'
          ? {
              ...task,
              evidence: evidenceOf('t1', 0, NOW + 40_000),
              review: { verdict: 'pass' as const, at: NOW + 40_100, by: 'gate', reasons: ['门禁通过（退出码 0），等待人工验收'] },
            }
          : task,
      ),
    },
  }
  assert.equal(taskIn(refreshed, 't1').attempts, 0, '夹具前置：attempts 未变')

  clock = NOW + 40_000
  const within = await conveneReviewers(refreshed, h.deps)
  assert.equal(within.skipped, 'COOLDOWN', '新证据距上次发送不足冷却期仍等待')

  clock = NOW + REVIEW_CONVENE_COOLDOWN_MS
  const second = await conveneReviewers(refreshed, h.deps)
  assert.ok(second.convened, '新证据的 review 轮在冷却过后必须重新召集')
  assert.equal(h.sent.length, 2, '新证据轮再发一条')
  assert.equal(h.spawned.length, 1, '仍复用同一 QA')
})

/* ───────────── ④ 无 QA 角色回归不变 ───────────── */

test('r85 ④ 无 QA 角色：仍 NO_QA_ROLE，不 spawn、不发消息、state 原样', async () => {
  resetReviewConveneState()
  const h = harnessOf({ roles: [roleOf('dev', '开发')], now: () => NOW })
  const state = stateOf([reviewTaskOf('t1')])

  const result = await conveneReviewers(state, h.deps)
  assert.equal(result.skipped, 'NO_QA_ROLE', '没有 qa 角色且无现存 qa 成员时必须保持 NO_QA_ROLE')
  assert.equal(result.convened, undefined)
  assert.equal(result.error, undefined)
  assert.equal(result.state, state, 'NO_QA_ROLE 不得改动 state')
  assert.equal(h.spawned.length, 0, '不得建人')
  assert.equal(h.sent.length, 0, '不得发消息')
  assert.equal(result.state.messages.length, 0, '不得写账本')
  assert.equal(result.state.bindings.length, 0, '不得落 binding')
})

/* ───────────── ⑤ 无 send port 回归不变 ───────────── */

test('r85 ⑤ 无 send port：仍 NO_SEND_PORT 且写明原因；发送失败不记签名，补端口后同刻仍可送达', async () => {
  resetReviewConveneState()
  const h = harnessOf({ send: false, now: () => NOW })
  const state = stateOf([reviewTaskOf('t1')])

  const result = await conveneReviewers(state, h.deps)
  assert.equal(result.skipped, 'NO_SEND_PORT', '缺 send port 必须保持 NO_SEND_PORT')
  assert.equal(result.convened, undefined)
  assert.equal(h.spawned.length, 1, '仍按角色建档（与原行为一致）')
  assert.equal(h.sent.length, 0, '未发送任何消息')
  assert.equal(result.state.bindings.length, 1, '新建 qa binding 保留')
  assert.equal(result.state.bindings[0]?.roleId, 'qa')
  assert.equal(result.state.messages.length, 1, '必须写一条队长→用户账本记录失败可见')
  assert.match(result.state.messages[0]?.body ?? '', /没有可用的消息端口/, '账本必须写明缺端口原因')
  assert.equal(taskIn(result.state, 't1').status, 'review', '失败也不得改任务状态')

  // 因为没真正发出，签名不得记账：同一时刻补上 send port 后必须立刻能送达（而不是被永久 COOLDOWN）。
  const retry = harnessOf({ now: () => NOW })
  const retried = await conveneReviewers(result.state, retry.deps)
  assert.ok(retried.convened, '上轮未发送成功，本时刻补端口必须能送达')
  assert.equal(retried.convened?.created, false, '复用上轮建的 qa 成员')
  assert.equal(retried.convened?.memberId, 'qa-review-1')
  assert.equal(retry.sent.length, 1, '补端口后恰送达一条')
  assert.equal(retry.spawned.length, 0, '不得重复建人')
})
