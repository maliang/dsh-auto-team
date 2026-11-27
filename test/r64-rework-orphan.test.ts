/**
 * r64：孤儿返工兜底 + 返工出口（任务卡 t2）。
 *
 * 病因：回执链路只在「有人提交回执」那一刻存在。`rework` 任务的成员死了 / 绑定退休了 /
 * 计划已收口时，没有任何一条路径会再碰它 —— 任务永久停在 rework（面板上像「还在跑」）。
 *
 * 三条断言各自防一个**具体的错实现**：
 *  - ① 成员已死的 rework：`shouldAutoDispatch` 在修复前会以「就绪任务均已派出成员」把派发挡掉
 *    （死绑定自己不会消失），所以 tick 必须①退役死绑定 ②在所有 run 锁之外补推一次派发。
 *    把退役那段删掉 → `shouldAutoDispatch` 仍返回 ok:false，这条红；把 `rework` 从 active
 *    里去掉 → 只剩 rework 的 run 进不了对账循环，onDispatchTick 只被调 1 次，这条红。
 *  - ② 已收口（terminated）计划里的 rework：写一条 `captain → user` 提示，且**只写一次**
 *    （二次调用不再追加）；把幂等判断删掉 → 第二次调用消息数 +1，这条红。
 *  - ③ `auto_team_status` 的 `reworkTasks`：只列 rework/failed、形状逐字段、没有就**缺席**
 *    （不是空数组）；把过滤条件放宽成「所有任务」→ done 任务也进来，这条红。
 *
 * 全程真 `RunsStore`（临时目录），不桩 store：孤儿判定依赖「落盘后下一轮还能读到」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GateEvidence, MemberBinding, PanelSnapshot, Plan, PlanTask, TaskReview } from '../src/shared/types.ts'
import type { Bridge } from '../src/host/bridge.ts'
import type { RoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { shouldAutoDispatch } from '../src/host/team/auto-dispatch.ts'
import {
  createMemberWatcher,
  sweepOrphanRework,
  type HostMember,
} from '../src/host/team/watcher.ts'
import { buildToolSpecs } from '../src/host/tools.ts'
import type { ToolSpec } from '../src/host/adapters.ts'
import { MAX_ATTEMPTS } from '../src/host/config.ts'

const NOW = 1_800_000_000_000
const SESSION = 'sess-r64'
const RUN = 'run-r64'
const MARK = '【返工无人接手】'

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'rework',
    ...overrides,
  }
}

function makePlan(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW - 60_000,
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
    plannedAt: NOW - 60_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...overrides,
  }
}

function bindingOf(taskId: string, memberId = 'm-dead', name = 'dev-t1'): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name, spawnedAt: NOW - 10_000 }
}

function withStore(run: (store: RunsStore) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r64-'))
  const store = new RunsStore(dir)
  return run(store).finally(() => rmSync(dir, { recursive: true, force: true }))
}

/* ------------------------------------------------- ① 成员已死的 rework 必须被推去派发 */

test('r64① 成员已死的 rework：tick 退役死绑定并补推一次派发（真 RunsStore）', async () => {
  await withStore(async (store) => {
    const state = makeState([makeTask('t1')], { bindings: [bindingOf('t1')] })
    store.save(state)

    // 修复前的死锁现场：就绪任务已有「在册」成员 → 自动派发被判定为「无需重复派发」。
    // 这一条同时是「bù退役就永远派不出去」的证据。
    assert.equal(shouldAutoDispatch(state).ok, false, '死绑定占位时 shouldAutoDispatch 必须（如实地）认为已派过')

    let dispatchCalls = 0
    const watcher = createMemberWatcher({
      store,
      // 成员已死：名单里没有 m-dead。
      listMembers: async () => [] as HostMember[],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    const advance = await watcher.tick()
    // ① 开头那次无条件派发 + ② 扫出孤儿后补推的一次 = 2。
    assert.equal(dispatchCalls, 2, '只有 rework 的 run 也要进对账循环，并在扫出孤儿后补推一次派发')
    // 返回值计入兜底结果：1 条死绑定退役 + 1 个待派发任务。
    assert.equal(advance, 2, '兜底结果必须计入 tick 返回值（便于宿主/测试观察「本轮真的推进了」）')

    const stored = store.load(RUN)
    assert.ok(stored, 'tick 之后 run 必须还在')
    assert.equal(stored.bindings.find((item) => item.taskId === 't1')?.retired, true, '死绑定必须退役')
    assert.equal(stored.plan.tasks[0]?.status, 'rework', '兜底不许改任务状态（派发仍由 dispatchReady 落盘）')
    assert.equal(stored.messages.length, 0, '可派发的计划只推派发，不写收口提示')

    // 退役之后派发闸门才可能放行 —— 这是「任务真的会被再派一次」的机械保证。
    assert.equal(
      shouldAutoDispatch(stored).ok,
      true,
      '死绑定退役后 shouldAutoDispatch 必须放行（否则派发永远等不到调用）',
    )
  })
})

test('r64① 名单不可得时不判成员死活（不退役、不派发，避免误判重复起人）', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1')], { bindings: [bindingOf('t1')] }))
    const swept = sweepOrphanRework(store.load(RUN) as RunState, { now: NOW })
    assert.deepEqual(swept.dispatchTaskIds, [], '没有成员名单 = 不知道死活 → 不能当成孤儿')
    assert.equal(swept.changed, 0)
    assert.equal(swept.state.bindings[0]?.retired, undefined, '不许在信息不足时退役绑定')
  })
})

test('r64① 成员还活着的 rework 不是孤儿：不退役、不补推派发、不发提示', async () => {
  await withStore(async (store) => {
    const state = makeState([makeTask('t1')], { bindings: [bindingOf('t1')] })
    store.save(state)
    const alive: HostMember[] = [{ id: 'm-dead', name: 'dev-t1', status: 'idle' }]

    const swept = sweepOrphanRework(state, { now: NOW, maxAttempts: MAX_ATTEMPTS, members: alive })
    assert.deepEqual(swept.dispatchTaskIds, [], '活成员的返工正在被回执链路跟进，不许重复推派发')
    assert.deepEqual(swept.notifiedTaskIds, [], '活成员卡住不是「无人接手」，不许提示')
    assert.equal(swept.changed, 0)
    assert.equal(swept.state, state, '没变化时返回同一个 state（不制造无意义写盘）')
    assert.equal(swept.state.bindings[0]?.retired, undefined, '活绑定不许退役')
  })
})

/* ------------------------------------------- ② 已收口计划里的 rework 写一次提示、二次不重复 */

test('r64② terminated 计划里的 rework：一次幂等 captain→user 提示，任务状态不变', async () => {
  await withStore(async (store) => {
    const state = makeState([makeTask('t1', { attempts: 1 })], {
      plan: makePlan([makeTask('t1', { attempts: 1 })], { status: 'terminated' }),
      bindings: [bindingOf('t1')],
    })
    store.save(state)

    const first = sweepOrphanRework(state, { now: NOW, maxAttempts: MAX_ATTEMPTS, members: [] })
    assert.deepEqual(first.notifiedTaskIds, ['t1'], '收口计划里的孤儿返工必须提示')
    assert.deepEqual(first.dispatchTaskIds, [], '已收口的计划不许再推派发')
    assert.equal(first.changed, 1)

    const notices = first.state.messages.filter((message) => message.taskId === 't1')
    assert.equal(notices.length, 1, '同 taskId 只写一条提示')
    const notice = notices[0]
    assert.equal(notice?.from, 'captain')
    assert.equal(notice?.to, 'user')
    assert.ok(notice?.body.startsWith(MARK), '正文必须以幂等标识开头（「是否提示过」只按标识判）')
    assert.ok(notice?.body.includes('t1'), '提示必须点名任务 id')
    assert.ok(notice?.body.includes('terminated'), '提示必须写明计划为何收口')
    assert.ok(notice?.body.includes(`1/${MAX_ATTEMPTS}`), '提示必须给当前返工次数 n/m')
    assert.ok(notice?.body.includes('改验收后重跑'), '提示必须给下一步建议')
    assert.equal(first.state.plan.tasks[0]?.status, 'rework', '提示不许改任务状态')

    // 二次扫描：同一事实不再写第二条（幂等）。文案/时间戳变化都不该产生新记录。
    const second = sweepOrphanRework(first.state, { now: NOW + 60_000, maxAttempts: MAX_ATTEMPTS, members: [] })
    assert.deepEqual(second.notifiedTaskIds, [], '第二次扫描不许重复提示')
    assert.equal(second.changed, 0)
    assert.equal(second.state.messages.length, first.state.messages.length, '账本不许长大')
    assert.equal(second.state, first.state, '无变化时必须原样返回同一个 state（不制造无意义写盘）')
  })
})

test('r64② cancelled / paused 同样收口提示；团队暂停（state.pause）既不派发也不提示', async () => {
  await withStore(async (store) => {
    const base = makeState([makeTask('t1')], { bindings: [bindingOf('t1')] })
    for (const planStatus of ['cancelled', 'paused'] as const) {
      const state = { ...base, plan: { ...base.plan, status: planStatus } }
      const swept = sweepOrphanRework(state, { now: NOW, members: [] })
      assert.deepEqual(swept.notifiedTaskIds, ['t1'], `${planStatus} 的计划必须提示`)
      assert.deepEqual(swept.dispatchTaskIds, [], `${planStatus} 的计划不许派发`)
    }

    // 团队暂停：计划还是 dispatching，只是被冻住 —— 恢复后同一张卡照旧可派发，现在写提示是错误信息。
    const teamPaused = { ...base, pause: { at: NOW, planStatus: 'dispatching' as const, tasks: {} } }
    const swept = sweepOrphanRework(teamPaused, { now: NOW, members: [] })
    assert.deepEqual(swept.notifiedTaskIds, [], '团队暂停不是收口，不许写「计划已收口」')
    assert.deepEqual(swept.dispatchTaskIds, [], '团队暂停期间不许推派发')
    assert.equal(swept.changed, 0, '团队暂停时什么都不改')
    assert.equal(
      swepthasRetired(swept.state),
      false,
      '团队暂停时也不许悄悄退役绑定（恢复后仍应看到原绑定）',
    )
  })
})

function swepthasRetired(state: RunState): boolean {
  return state.bindings.some((item) => item.retired === true)
}

/* ------------------------------------------- ③ auto_team_status 的 reworkTasks 形状与缺席 */

const evidence: GateEvidence = {
  taskId: 't1',
  command: 'pnpm typecheck',
  exitCode: 1,
  tail: 'src/a.ts(3,1): error TS2304',
  artifacts: [],
  at: NOW,
}

const review: TaskReview = {
  verdict: 'fail',
  at: NOW + 1,
  by: 'qa',
  reasons: ['边界用例未覆盖', '缺少回滚说明'],
}

function snapshotOf(tasks: PanelSnapshot['tasks'], runId: string | undefined = RUN): PanelSnapshot {
  return {
    enabled: true,
    runId,
    planStatus: 'dispatching',
    plannedAt: NOW,
    tasks,
    members: [],
    messages: [],
    routeAudits: [],
    concurrency: { limit: 3, running: 0, source: 'default', requested: 3, clamped: false },
    memory: { injectedChars: 0, budget: 4000, truncated: false, files: [] },
    roles: [],
    activity: [],
  }
}

function statusSpecFor(store: RunsStore, snapshot: PanelSnapshot): ToolSpec {
  const bridge = {
    enabled: () => true,
    snapshot: () => snapshot,
  } as unknown as Bridge
  const spec = buildToolSpecs({ store, roles: {} as RoleRepo, bridge, now: () => NOW }).find(
    (item) => item.name === 'auto_team_status',
  )
  assert.ok(spec, 'auto_team_status 必须存在')
  return spec
}

async function callStatus(spec: ToolSpec): Promise<Record<string, unknown>> {
  return (await spec.handler({}, { agent: { id: SESSION }, callId: 'call-r64' })) as Record<string, unknown>
}

test('r64③ reworkTasks 只列 rework/failed，形状逐字段（attempts / maxAttempts / lastExitCode / reasons / lastDispatchError）', async () => {
  await withStore(async (store) => {
    const state = makeState([
      makeTask('t1', {
        attempts: 2,
        evidence,
        review,
        lastDispatchError: '续跑消息未送达：host session closed',
      }),
      makeTask('t2', { status: 'failed', attempts: MAX_ATTEMPTS }),
      makeTask('t3', { status: 'done' }),
    ])
    store.save(state)

    const status = await callStatus(statusSpecFor(store, snapshotOf(state.plan.tasks.map((task) => ({ id: task.id })) as never)))
    assert.equal(status.ok, true)

    const rows = status.reworkTasks as Array<Record<string, unknown>>
    assert.ok(Array.isArray(rows), 'reworkTasks 必须是数组')
    assert.deepEqual(
      rows.map((row) => row.taskId),
      ['t1', 't2'],
      '只列 rework/failed：done 任务不许混进来',
    )

    const t1 = rows[0]
    assert.equal(t1?.attempts, 2, 'attempts 原样带出（面板/队长靠它判断还能返工几次）')
    assert.equal(t1?.maxAttempts, MAX_ATTEMPTS, 'maxAttempts 必须给出上限')
    assert.equal(t1?.lastExitCode, 1, '最近一次门禁退出码')
    assert.deepEqual(t1?.reasons, review.reasons, '人工验收打回理由逐条带出')
    assert.equal(t1?.lastDispatchError, '续跑消息未送达：host session closed')

    const t2 = rows[1]
    assert.equal(t2?.attempts, MAX_ATTEMPTS)
    assert.equal('lastExitCode' in (t2 ?? {}), false, '没有门禁证据时 lastExitCode 必须缺席（不写 null 冒充）')
    assert.deepEqual(t2?.reasons, [], '没被人工打回 → 空数组，而不是编理由')
    assert.equal('lastDispatchError' in (t2 ?? {}), false, '没有投递失败时字段缺席')
  })
})

test('r64③ 没有 rework/failed 任务时 reworkTasks 整个缺席（不写空数组充数）', async () => {
  await withStore(async (store) => {
    const state = makeState([makeTask('t3', { status: 'done' }), makeTask('t4', { status: 'running' })])
    store.save(state)

    const status = await callStatus(statusSpecFor(store, snapshotOf([])))
    assert.equal(status.ok, true)
    assert.equal('reworkTasks' in status, false, '没有卡住的返工时字段必须缺席，不能是一个空数组')
  })
})
