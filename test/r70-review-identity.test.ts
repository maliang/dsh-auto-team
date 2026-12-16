/**
 * r70 / t18：auto_team_review 的复核身份解析。
 *
 * 现场：自动召集的 QA 成员 `qa-t3-80y0xr` 的 binding.taskId 是当初被派的 `t3`，收到整批验收
 * 清单后对 `t4` 调 auto_team_review 被 `memberForRequest` 按「taskId 必须等于 binding.taskId」
 * 拒成 FORBIDDEN。验收人看到的是整批待验任务，不是自己被绑的那一张卡。
 *
 * 这里逐条钉住：
 *  ① 复现现场：qa 成员 binding.taskId='t3'，`t4` 在 review → review(t4, pass) 成功、t4 变 done；
 *  ② 跨 run 同名 taskId 仍 FORBIDDEN：错 runId / 本 run 里没有该任务，均零写入、不落到别的 run；
 *  ③ 作者审自己：task.memberId === 调用方成员 → BAD_REQUEST「不能验自己写的任务」，零写入；
 *  ④ receipt 的 taskId 归属 FORBIDDEN 与 status 的归属限制不变（复核放宽不外溢）；
 *  ⑤ conveneReviewers 批内多待验任务：新建 qa-review 成员 binding.taskId 只等于 pending[0]，
 *     它照样能验 pending[1]（批里每张卡都能验）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge, type Bridge } from '../src/host/bridge.ts'
import { createRoleRepo, type RoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import {
  applyReceipt,
  conveneReviewers,
  resetReviewConveneState,
  type ReviewConveneDeps,
} from '../src/host/team/dispatch.ts'
import { buildToolSpecs, type ToolsDeps } from '../src/host/tools.ts'
import type { ToolSpec } from '../src/host/adapters.ts'
import type { MemberBinding, Plan, PlanTask, TaskStatus } from '../src/shared/types.ts'

const NOW = 1_800_300_000_000
const SESSION = 'sess-r70'
/** 两个 run 属于同一个队长会话：证明「不按活动 run / 同会话猜」。 */
const RUN1 = 'run-r70-1'
const RUN2 = 'run-r70-2'
const QA = 'qa-t3-80y0xr'
const QA_NAME = 'qa-t3-80y0xr'
const AUTHOR = 'author-r70-a'
const AUTHOR_B = 'author-r70-b'
const LEADER_META = { agent: { id: SESSION }, callId: 'call-r70' }
const QA_META = { agent: { id: QA }, callId: 'call-r70-qa' }
const AUTHOR_META = { agent: { id: AUTHOR_B }, callId: 'call-r70-author' }

interface Harness {
  dir: string
  store: RunsStore
  roles: RoleRepo
  bridge: Bridge
  deps: ToolsDeps
  specs: ToolSpec[]
  call(name: string, args?: Record<string, unknown>, meta?: unknown): Promise<Record<string, unknown>>
  state(runId: string): RunState
}

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r70-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
  roles.seed()

  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    // 真实状态机：review 的 pass/fail 会真的推进任务状态，mock 掉它等于把被测逻辑一起 mock 掉。
    applyReceipt,
    sendMessage: async () => ({ ok: true }),
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => NOW,
    interruptMember: async () => ({ ok: true }),
  })
  bridge.setEnabled(SESSION, true)
  // createBridge 构造时会做一次 stale-plan 对账；必须在它之后才 seed run。

  const deps: ToolsDeps = { store, roles, bridge, now: () => NOW }
  const specs = buildToolSpecs(deps)
  return {
    dir,
    store,
    roles,
    bridge,
    deps,
    specs,
    async call(name, args = {}, meta = LEADER_META) {
      const spec = specs.find((item) => item.name === name)
      assert.ok(spec, `工具 ${name} 必须存在`)
      return (await spec.handler(args, meta)) as Record<string, unknown>
    },
    state(runId) {
      const state = store.load(runId)
      assert.ok(state, `run ${runId} 必须可读`)
      return state
    },
  }
}

function taskOf(id: string, status: TaskStatus, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status,
    ...extra,
  }
}

function bindingOf(taskId: string, name: string, extra: Partial<MemberBinding> = {}): MemberBinding {
  return {
    taskId,
    roleId: 'dev',
    memberId: `member-${taskId}`,
    name,
    spawnedAt: NOW - 10_000,
    ...extra,
  }
}

function planOf(over: Partial<Plan> = {}): Plan {
  return {
    runId: RUN1,
    sessionId: SESSION,
    createdAt: NOW - 60_000,
    status: 'dispatching',
    goal: 'r70 复核身份',
    tasks: [taskOf('t3', 'done', { memberId: AUTHOR })],
    maxConcurrent: 2,
    revisions: [],
    ...over,
  }
}

function runStateOf(over: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: planOf(),
    plannedAt: NOW - 60_000,
    messages: [],
    bindings: [bindingOf('t3', QA_NAME, { roleId: 'qa', memberId: QA })],
    routeAudits: [],
    ...over,
  }
}

/** 现场复现夹具：run1 里 QA 绑在已收口的 t3 上，t4 待验收（作者是别人）。 */
function seedIncident(harness: Harness): void {
  harness.store.save(
    runStateOf({
      plan: planOf({
        tasks: [
          taskOf('t3', 'done', { memberId: AUTHOR }),
          taskOf('t4', 'review', { memberId: AUTHOR }),
        ],
      }),
      bindings: [bindingOf('t3', QA_NAME, { roleId: 'qa', memberId: QA })],
    }),
  )
}

function bindingTaskId(state: RunState, memberId: string): string | undefined {
  return state.bindings.find((binding) => binding.memberId === memberId)?.taskId
}

/* ─────────────────────── ① 复现现场：QA 验绑定之外的 t4 ─────────────────────── */

test('r70 ① 现场复现：qa 成员 binding.taskId=t3，review(t4, pass) 成功且 t4 变 done', async () => {
  const harness = createHarness()
  seedIncident(harness)

  const result = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass', reasons: ['复核通过'] }, QA_META)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.taskId, 't4')
  assert.equal(result.status, 'done', 't4 必须由 review 推进到 done')
  const review = result.review as Record<string, unknown>
  assert.equal(review.verdict, 'pass')
  assert.equal(review.by, QA_NAME, '验收人记的是调用方 QA 成员名')
  assert.deepEqual(review.reasons, ['复核通过'])

  const state = harness.state(RUN1)
  assert.equal(state.plan.tasks.find((task) => task.id === 't4')?.status, 'done')
  assert.equal(state.plan.tasks.find((task) => task.id === 't4')?.review?.verdict, 'pass')
  assert.equal(bindingTaskId(state, QA), 't3', '复核不得改写成员绑定')
})

/* ─────────────────────── ② 跨 run 同名 taskId 仍 FORBIDDEN ─────────────────────── */

test('r70 ② 跨 run 同名 taskId：错 runId / 任务不在本 run，均 FORBIDDEN 零写入', async () => {
  const harness = createHarness()
  harness.store.save(
    runStateOf({
      plan: planOf({ runId: RUN1, tasks: [taskOf('t3', 'done', { memberId: AUTHOR })] }),
      bindings: [bindingOf('t3', QA_NAME, { roleId: 'qa', memberId: QA })],
    }),
  )
  harness.store.save(
    runStateOf({
      plan: planOf({ runId: RUN2, createdAt: NOW - 30_000, tasks: [taskOf('t4', 'review', { memberId: AUTHOR_B })] }),
      bindings: [bindingOf('t4', 'dev-run2', { memberId: AUTHOR_B })],
      plannedAt: NOW - 30_000,
    }),
  )

  // 带错 runId：run2 的 t4 确实是 review，不拦就会被写成 done。
  const wrongRun = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass', runId: RUN2 }, QA_META)
  assert.equal(wrongRun.ok, false, JSON.stringify(wrongRun))
  assert.equal(wrongRun.code, 'FORBIDDEN')
  assert.match(String(wrongRun.error), /本次请求的 runId 为「run-r70-2」/, String(wrongRun.error))
  assert.match(String(wrongRun.error), /你的任务绑定在 run「run-r70-1」/, String(wrongRun.error))

  // 不带 runId：锁回成员自己的 run1，run1 没有 t4 → 归属 FORBIDDEN，不得去 run2 猜。
  const otherRun = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass' }, QA_META)
  assert.equal(otherRun.ok, false, JSON.stringify(otherRun))
  assert.equal(otherRun.code, 'FORBIDDEN')
  assert.match(String(otherRun.error), /本次请求的 taskId 为「t4」/, String(otherRun.error))
  assert.match(String(otherRun.error), /你名下任务为 t3/, String(otherRun.error))

  const run2Task = harness.state(RUN2).plan.tasks.find((task) => task.id === 't4')
  assert.equal(run2Task?.status, 'review', 'run2 的 t4 零写入')
  assert.equal(run2Task?.review, undefined, 'run2 不得落下 review 记录')
  assert.equal(harness.state(RUN1).plan.tasks.find((task) => task.id === 't3')?.status, 'done')
})

/* ─────────────────────── ③ 作者审自己：bridge 兜底拒绝 ─────────────────────── */

test('r70 ③ 作者审自己的任务被拒：BAD_REQUEST、文案不变、任务仍在 review', async () => {
  const harness = createHarness()
  harness.store.save(
    runStateOf({
      plan: planOf({ tasks: [taskOf('t4', 'review', { memberId: AUTHOR_B })] }),
      bindings: [bindingOf('t4', 'dev-author', { memberId: AUTHOR_B })],
    }),
  )

  const result = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass' }, AUTHOR_META)
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, 'BAD_REQUEST')
  assert.match(String(result.error), /不能验自己写的任务：任务 t4 的成员就是调用方/, String(result.error))

  const task = harness.state(RUN1).plan.tasks.find((item) => item.id === 't4')
  assert.equal(task?.status, 'review', '被拒后仍在待验收')
  assert.equal(task?.review, undefined, '被拒不得落下 review 记录')
})

test('r70 ③ 作者审自己（task.memberId 缺失时退回未退休 binding 判定）同样被拒', async () => {
  const harness = createHarness()
  harness.store.save(
    runStateOf({
      plan: planOf({ tasks: [taskOf('t4', 'review')] }),
      bindings: [bindingOf('t4', 'dev-author', { memberId: AUTHOR_B })],
    }),
  )

  const result = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass' }, AUTHOR_META)
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, 'BAD_REQUEST')
  assert.match(String(result.error), /不能验自己写的任务：任务 t4 的成员就是调用方/, String(result.error))
  assert.equal(harness.state(RUN1).plan.tasks.find((item) => item.id === 't4')?.status, 'review')
})

/* ─────────────────────── ④ receipt / status 的归属限制不变 ─────────────────────── */

test('r70 ④ receipt 的 FORBIDDEN 行为不变：QA 不能替 t4 交回执、零门禁零写入', async () => {
  const harness = createHarness()
  seedIncident(harness)

  const result = await harness.call('auto_team_receipt', { taskId: 't4' }, QA_META)
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, 'FORBIDDEN')
  assert.match(
    String(result.error),
    /只能提交被派发给自己的任务回执：本次请求的 taskId 为「t4」，你名下任务为 t3；t4 不是你被派发的任务/,
    String(result.error),
  )
  assert.equal(existsSync(join(harness.dir, 'artifacts', 't4.log')), false, '不得为不属于自己的任务跑门禁')
  const task = harness.state(RUN1).plan.tasks.find((item) => item.id === 't4')
  assert.equal(task?.status, 'review', '被拒后任务状态不变')
  assert.equal(task?.evidence, undefined, '被拒不得写证据')
})

test('r70 ④ status 的 taskId 归属限制不变：QA 用 t4 查状态仍 FORBIDDEN', async () => {
  const harness = createHarness()
  seedIncident(harness)

  const result = await harness.call('auto_team_status', { taskId: 't4' }, QA_META)
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.code, 'FORBIDDEN')
  assert.match(String(result.error), /只能操作被派发给自己的任务：本次请求的 taskId 为「t4」/, String(result.error))
  assert.match(String(result.error), /你名下任务为 t3/, String(result.error))
})

/* ─────────────────── ⑤ conveneReviewers 批内多待验任务 ─────────────────── */

test('r70 ⑤ conveneReviewers 新建 qa-review 绑 pending[0]=t3，仍能逐一验批内 t4', async () => {
  resetReviewConveneState()
  const harness = createHarness()
  harness.store.save(
    runStateOf({
      plan: planOf({
        tasks: [
          taskOf('t3', 'review', { memberId: AUTHOR }),
          taskOf('t4', 'review', { memberId: AUTHOR }),
        ],
      }),
      bindings: [bindingOf('t3', 'dev-author', { memberId: AUTHOR })],
    }),
  )

  const spawnedNames: string[] = []
  const sent: Array<{ memberId: string; text: string }> = []
  const deps: ReviewConveneDeps = {
    roles: harness.roles,
    spawn: async (input) => {
      spawnedNames.push(input.name)
      return { ok: true, memberId: QA }
    },
    buildPrompt: () => 'prompt',
    listMembers: async () => [],
    sendMessage: async (memberId, text) => {
      sent.push({ memberId, text })
      return { ok: true }
    },
    now: () => NOW,
    hostMembers: [],
  }

  const convened = await conveneReviewers(harness.state(RUN1), deps)
  assert.ok(convened.convened, JSON.stringify(convened))
  assert.equal(convened.convened?.created, true)
  assert.deepEqual(convened.convened?.taskIds, ['t3', 't4'], '一批必须带全部待验任务')
  assert.equal(spawnedNames.length, 1, '只新建一个人')
  assert.equal(sent.length, 1, '只发一条验收清单')
  assert.match(sent[0]?.text ?? '', /待验收任务（2 个）/)
  const qaBinding = convened.state.bindings.find((binding) => binding.memberId === QA)
  assert.ok(qaBinding, '新建的 qa-review 成员必须落 binding')
  assert.equal(qaBinding.roleId, 'qa')
  assert.equal(qaBinding.taskId, 't3', '新建成员的 binding.taskId 只能等于 pending[0]')
  assert.deepEqual(
    convened.state.plan.tasks.map((task) => task.status),
    ['review', 'review'],
    '召集只发言、不改任务状态',
  )

  // 真 bridge + 真状态机：用新建成员的身份先验批内第二张卡 t4，再验自己被绑的 t3。
  harness.store.save(convened.state)
  const qaMeta = { agent: { id: QA }, callId: 'call-r70-convened' }
  const second = await harness.call('auto_team_review', { taskId: 't4', verdict: 'pass', reasons: ['批内第二张'] }, qaMeta)
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.equal(second.status, 'done')
  assert.equal((second.review as Record<string, unknown>).by, qaBinding.name)

  const first = await harness.call('auto_team_review', { taskId: 't3', verdict: 'pass', reasons: ['批内第一张'] }, qaMeta)
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.status, 'done')

  const state = harness.state(RUN1)
  assert.equal(state.plan.tasks.find((task) => task.id === 't3')?.status, 'done')
  assert.equal(state.plan.tasks.find((task) => task.id === 't4')?.status, 'done')
  assert.equal(bindingTaskId(state, QA), 't3', '两张卡都验完，绑定仍指向 t3')
})
