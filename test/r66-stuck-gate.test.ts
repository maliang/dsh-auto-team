/**
 * r66：门禁悬空自愈（任务卡 t1）。
 *
 * 真实事故（r65 t3）：回执链路已经把 `evidence.exitCode = 0` 写进 run、也给下游发了上游直投，
 * 但 `plan.tasks[t3].status` 留在 `gate`、`review = null`；下游因前置未终态永远 blocked，
 * 计划永远 `dispatching`，只能靠队长手工 `auto_team_receipt('t3')` 重跑一次才恢复。
 *
 * 本文件的断言各自钉住一个**具体的错实现**：
 *  - `stuckGateOf` 四态：`running` 不许自愈；`null` 退出码（超时/被杀）不许判死；
 *    exit 1 必须走 fail 而不是 complete。
 *  - `advanceStuckGates` 必须复用 `applyReceipt`：done 会解锁下游、rework 会 +1 attempts；
 *    同一 attempts 的第二条活动不许再写（幂等）；重放已消费的证据零改动。
 *  - tick 必须真的落盘 + 补推一次派发：只写内存不 save → 断言落盘状态红；
 *    不自愈 → 下游永远 blocked、dispatch 只被调 1 次，也红。
 *  - 写盘失败只 warn：另一个 run 必须照样自愈（把 try/catch 删掉 → tick 抛错，这条红）。
 *
 * 全程真 `RunsStore`（临时目录），不桩 store：自愈的价值就在「落盘后下一轮还能读到」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GateEvidence, MemberBinding, Plan, PlanTask } from '../src/shared/types.ts'
import {
  RUN_STATE_VERSION,
  RunsStore,
  type RunState,
  type SaveOptions,
} from '../src/host/store.ts'
import { stuckGateOf } from '../src/host/team/dispatch.ts'
import {
  advanceStuckGates,
  createMemberWatcher,
  stuckGateKeyOf,
  type HostMember,
} from '../src/host/team/watcher.ts'

const NOW = 1_800_000_000_000
const SESSION = 'sess-r66'
const RUN = 'run-r66'
const MARK = '【门禁悬空】'

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'gate',
    ...overrides,
  }
}

function evidenceOf(exitCode: number | null, taskId = 't1'): GateEvidence {
  return { taskId, command: 'pnpm typecheck', exitCode, tail: '', artifacts: [], at: NOW - 1_000 }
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

function bindingOf(taskId: string, memberId = 'm-alive', name = 'dev-t1'): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name, spawnedAt: NOW - 10_000 }
}

function withStore(run: (store: RunsStore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r66-'))
  const store = new RunsStore(dir)
  return run(store, dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function noticeOf(state: RunState, taskId: string): string[] {
  return state.messages.filter((message) => message.taskId === taskId && message.body.startsWith(MARK)).map((message) => message.body)
}

/* ----------------------------------------------------- ① 纯判定：stuckGateOf 四态 */

test('r66① stuckGateOf：gate+exit0→complete、gate+exit1→fail、running/无证据/null→undefined', () => {
  assert.equal(stuckGateOf(makeTask('t1', { evidence: evidenceOf(0) })), 'complete')
  assert.equal(stuckGateOf(makeTask('t1', { evidence: evidenceOf(1) })), 'fail')
  assert.equal(stuckGateOf(makeTask('t1', { evidence: evidenceOf(127) })), 'fail')
  // 结果不确定的三种情形一律留给人工：running（正常在跑）、无证据（还没跑完）、
  // exitCode=null（超时/被信号杀掉，不是「命令返回非 0」）。
  assert.equal(stuckGateOf(makeTask('t1', { status: 'running', evidence: evidenceOf(0) })), undefined)
  assert.equal(stuckGateOf(makeTask('t1')), undefined)
  assert.equal(stuckGateOf(makeTask('t1', { evidence: evidenceOf(null) })), undefined)
  assert.equal(stuckGateOf(makeTask('t1', { status: 'done', evidence: evidenceOf(0) })), undefined)
})

/* --------------------------------------- ② 收尾复用 applyReceipt：done / review / rework */

test('r66② advanceStuckGates：gate+exit0 收尾为 done、解锁下游、写一条活动', () => {
  const state = makeState([
    makeTask('t1', { evidence: evidenceOf(0) }),
    makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
  ])
  const healed = advanceStuckGates(state, { now: NOW })
  assert.equal(healed.changed, 1)
  assert.deepEqual(healed.healedTaskIds, ['t1'])
  assert.deepEqual(healed.reworkTaskIds, [])
  assert.equal(healed.state.plan.tasks[0]?.status, 'done', 'complete 必须收尾为 done')
  assert.equal(healed.state.plan.tasks[1]?.status, 'pending', 'done 必须解锁下游（r65 t6 的现场）')
  assert.deepEqual(noticeOf(healed.state, 't1'), [`${MARK}t1 已有 exit 0 证据，自动收尾为 done`])
  // 活动账本就是幂等表：messageId = taskId + attempts。
  const notice = healed.state.messages.find((message) => message.body.startsWith(MARK))
  assert.equal(notice?.messageId, stuckGateKeyOf(state.plan.tasks[0]!))
})

test('r66② advanceStuckGates：complete + reviewPolicy=code + src 写域 → review（与正常回执同一口径）', () => {
  const state = makeState([
    makeTask('t1', { evidence: evidenceOf(0), writeScopes: ['src/host/x.ts'] }),
  ])
  const healed = advanceStuckGates(state, { now: NOW, reviewPolicy: 'code' })
  const task = healed.state.plan.tasks[0]
  assert.equal(task?.status, 'review')
  assert.equal(task?.review?.verdict, 'pass')
  assert.equal(task?.review?.by, 'gate')
  assert.deepEqual(noticeOf(healed.state, 't1'), [`${MARK}t1 已有 exit 0 证据，自动收尾为 review（待人工验收）`])
  assert.deepEqual(healed.reworkTaskIds, [])
})

test('r66② advanceStuckGates：gate+exit1 → rework + attempts+1，并计入 reworkTaskIds', () => {
  const state = makeState([makeTask('t1', { evidence: evidenceOf(1) })])
  const healed = advanceStuckGates(state, { now: NOW })
  const task = healed.state.plan.tasks[0]
  assert.equal(task?.status, 'rework')
  assert.equal(task?.attempts, 1, 'fail 必须走 applyReceipt 的返工计数')
  assert.deepEqual(healed.reworkTaskIds, ['t1'])
  assert.deepEqual(noticeOf(healed.state, 't1'), [`${MARK}t1 已有 exit 1 证据，自动收尾为 rework`])
})

test('r66② 幂等（r90 迁移）：活动账本已存在但状态回灌 gate，重放必须重新收尾且不重复写活动', async () => {
  await withStore(async (store, dir) => {
    // 关键形状：**多一个未完成的兄弟任务**，首轮自愈后计划才会留在 dispatching。
    // 单任务计划会被 applyReceipt 收口成 terminated → advanceStuckGates 在 `watcher.ts:594`
    // 的终态早退直接 return，根本走不到 `:606` 的 messageId 守卫（r66 QA F1 的假绿现场：
    // 删掉守卫这条照样绿，它锁的其实是「终态 run 不推进」）。
    store.save(
      makeState([makeTask('t1', { evidence: evidenceOf(0) }), makeTask('t2', { status: 'pending' })]),
    )
    const watcher = createMemberWatcher({
      store,
      // 回灌那一步必须有一个活着的成员：否则 reconcileMembers 会把 gate 判成 interrupted
      // —— 那是存活对账的既有语义，与本用例要锁的幂等判据无关。
      listMembers: async () => [{ id: 'm-alive', name: 'dev-t1', status: 'running' }],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
      onDispatchTick: async () => {},
    })

    // a) 首轮：真的自愈一次，且计划**没有被收口**。
    assert.equal(await watcher.tick(), 1, '首轮必须收尾该任务')
    const afterFirst = store.load(RUN)
    assert.ok(afterFirst, '首轮之后 run 必须还在盘上')
    assert.equal(afterFirst.plan.status, 'dispatching', '兄弟 t2 未完成，计划不许收口')
    assert.equal(afterFirst.plan.tasks[0]?.status, 'done')
    const ledger = afterFirst.messages.filter((message) => message.messageId === 'stuck-gate:t1:0')
    assert.equal(ledger.length, 1, '同一 attempts 的自愈活动必须恰好 1 条')
    assert.equal(ledger[0]?.messageId, 'stuck-gate:t1:0', '幂等键 = stuck-gate:<taskId>:<attempts>')

    // b) 重放：任务被（人为/旧快照）回灌成 gate，evidence 与活动账本都还在。
    const replayed: RunState = {
      ...afterFirst,
      plan: {
        ...afterFirst.plan,
        tasks: afterFirst.plan.tasks.map((task) => (task.id === 't1' ? { ...task, status: 'gate' } : task)),
      },
      bindings: [bindingOf('t1')],
    }
    store.save(replayed)
    const file = join(dir, `${RUN}.json`)

    // r90：messageId 已在账本并不代表任务真的离开了 gate（r90 t4 现场）；必须重新走 applyReceipt 收尾。
    assert.equal(await watcher.tick(), 1, '任务仍在 gate 时必须真的推进，不能凭账本键存在就跳过')
    const afterSecond = store.load(RUN)
    assert.ok(afterSecond)
    assert.equal(afterSecond.plan.tasks[0]?.status, 'done', '重放必须把任务带离 gate 落 done')
    assert.equal(afterSecond.plan.tasks[0]?.attempts ?? 0, 0, 'done 收尾不得偷扣返工次数')
    assert.equal(
      afterSecond.messages.filter((message) => message.messageId === 'stuck-gate:t1:0').length,
      1,
      '账本仍只 1 条：同一 attempts 的自愈活动不得重复写',
    )
    // 真正收口之后的重放才该零改动 + 零写盘。
    const bytesAfterHeal = readFileSync(file)
    assert.equal(await watcher.tick(), 0, '已真正收尾后的下一拍必须零改动')
    assert.deepEqual(readFileSync(file), bytesAfterHeal, '零改动的 tick 不许写盘')
  })
})

test('r66② 暂停中的计划不推进（暂停只掐推进，不掐看清事实）', () => {
  const state = makeState([makeTask('t1', { evidence: evidenceOf(0) })])
  const paused = { ...state, plan: { ...state.plan, status: 'paused' as const } }
  const healed = advanceStuckGates(paused, { now: NOW })
  assert.equal(healed.changed, 0)
  assert.equal(healed.state.plan.tasks[0]?.status, 'gate')
})

test('r66② 终态 run 不推进（不是幂等）：单任务自愈收口为 terminated + finishedAt 后，回灌 gate 也不再推进', () => {
  // 单任务计划自愈一次就会被 applyReceipt 收口：任务 done 与计划 terminated/finishedAt 同一次落盘。
  const state = makeState([makeTask('t1', { evidence: evidenceOf(0) })])
  const healed = advanceStuckGates(state, { now: NOW })
  assert.equal(healed.changed, 1)
  assert.equal(healed.state.plan.tasks[0]?.status, 'done')
  assert.equal(healed.state.plan.status, 'terminated', '全部结清后计划必须收口（不能永远 dispatching）')
  assert.equal(healed.state.finishedAt, NOW, '收口必须与结束时刻同一次落盘')

  // 回灌成 gate 再跑：这里拦下它的是 `watcher.ts:594` 的**终态早退**，不是 `:606` 的
  // messageId 幂等守卫。两者现场不同 —— 幂等由上面「计划仍在 dispatching」的用例单独锁。
  const replayed: RunState = {
    ...healed.state,
    plan: {
      ...healed.state.plan,
      tasks: healed.state.plan.tasks.map((task) => (task.id === 't1' ? { ...task, status: 'gate' } : task)),
    },
  }
  const idle = advanceStuckGates(replayed, { now: NOW + 1_000 })
  assert.equal(idle.changed, 0, '终态计划不许被自愈推进')
  assert.equal(idle.state, replayed, '零改动必须原样返回')
  assert.equal(noticeOf(idle.state, 't1').length, 1, '账本不许再多一条')

  // terminated / cancelled 两种终态一致：不许忽然多出一个 done 任务。
  for (const status of ['terminated', 'cancelled'] as const) {
    const closed = { ...state, plan: { ...state.plan, status } }
    const skipped = advanceStuckGates(closed, { now: NOW })
    assert.equal(skipped.changed, 0, `${status} 计划不许被自愈推进`)
    assert.equal(skipped.state, closed, '零改动必须原样返回')
    assert.equal(noticeOf(skipped.state, 't1').length, 0)
  }
})

/* --------------------------------------- ③ tick：落盘 + 补推派发 + 连跑两次零改动 */

test('r66③ tick：gate+exit0 → done 落盘、下游解锁、写活动，并在锁外补推一次派发', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([
        makeTask('t1', { evidence: evidenceOf(0) }),
        makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
      ]),
    )
    let dispatchCalls = 0
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => [] as HostMember[],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    const advance = await watcher.tick()
    assert.equal(advance, 1, '自愈必须计入 tick 返回值（面板/测试据此观察「本轮真的推进了」）')

    const stored = store.load(RUN)
    assert.ok(stored, 'tick 之后 run 必须还在')
    assert.equal(stored.plan.tasks[0]?.status, 'done', '自愈必须真的落盘（只改内存 → 这条红）')
    assert.equal(stored.plan.tasks[1]?.status, 'pending', '下游必须解锁（否则计划永远 dispatching）')
    assert.deepEqual(noticeOf(stored, 't1'), [`${MARK}t1 已有 exit 0 证据，自动收尾为 done`])
    // 开头那次无条件派发 + 自愈后补推的一次 = 2（下游 t2 要立刻有机会被派出去）。
    assert.equal(dispatchCalls, 2, '自愈之后必须补推一次派发（不自愈 → 仍只有开头那 1 次）')

    // 连跑两次：第二次零改动、活动不重复。
    const messagesBefore = stored.messages.length
    const second = await watcher.tick()
    assert.equal(second, 0, '第二次 tick 必须零改动')
    const again = store.load(RUN)
    assert.equal(again?.messages.length, messagesBefore, '已收尾的任务不许重复写活动')
    assert.equal(again?.plan.tasks[0]?.status, 'done')
  })
})

test('r66③ tick：gate+exit1 → rework（attempts=1）并由既有派发链路接手', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1', { evidence: evidenceOf(1) })]))
    let dispatchCalls = 0
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => [] as HostMember[],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    const advance = await watcher.tick()
    assert.equal(advance, 1)

    const stored = store.load(RUN)
    assert.equal(stored?.plan.tasks[0]?.status, 'rework', 'exit 1 必须转返工，不许判成 done')
    assert.equal(stored?.plan.tasks[0]?.attempts, 1)
    assert.deepEqual(noticeOf(stored!, 't1'), [`${MARK}t1 已有 exit 1 证据，自动收尾为 rework`])
    // 开头那次 + 自愈后补推（返工卡由 dispatchReady 的既有路径投递，这里不另写投递）。
    assert.equal(dispatchCalls, 2)
  })
})

test('r66③ tick：running 任务不动（有存活成员时不许被自愈/对账碰）', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1', { status: 'running', evidence: evidenceOf(0) })], { bindings: [bindingOf('t1')] }))
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => [{ id: 'm-alive', name: 'dev-t1', status: 'running' }],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
    })

    assert.equal(await watcher.tick(), 0)
    const stored = store.load(RUN)
    assert.equal(stored?.plan.tasks[0]?.status, 'running')
    assert.equal(stored?.plan.tasks[0]?.attempts, undefined, 'running 不许被扣返工次数')
    assert.equal(noticeOf(stored!, 't1').length, 0, 'running 不许写自愈活动')
  })
})

/* --------------------------------------- ④ 写盘失败只 warn、不阻断当拍其它工作 */

/** 对指定 runId 的写盘抛错（模拟磁盘满 / 权限失败），其余 run 正常写。 */
class FlakyStore extends RunsStore {
  private readonly failingRunId: string

  constructor(dir: string, failingRunId: string) {
    super(dir)
    this.failingRunId = failingRunId
  }

  override save(state: RunState, options?: SaveOptions): void {
    if (state.plan.runId === this.failingRunId) throw new Error('disk full (r66 test)')
    super.save(state, options)
  }
}

test('r66④ 自愈写盘失败只 warn：tick 不抛错，另一个 run 照样自愈', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r66-flaky-'))
  try {
    const seed = new RunsStore(dir)
    const badRun = 'run-r66-bad'
    const goodRun = 'run-r66-good'
    seed.save(makeState([makeTask('t1', { evidence: evidenceOf(0) })], { plan: makePlan([makeTask('t1', { evidence: evidenceOf(0) })], { runId: badRun }) }))
    seed.save(makeState([makeTask('t1', { evidence: evidenceOf(0) })], { plan: makePlan([makeTask('t1', { evidence: evidenceOf(0) })], { runId: goodRun }) }))

    const store = new FlakyStore(dir, badRun)
    const warnings: string[] = []
    let dispatchCalls = 0
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => [] as HostMember[],
      now: () => NOW,
      stallMs: 600_000,
      stepReminderAt: 0,
      onWarn: (text) => warnings.push(text),
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    const advance = await watcher.tick()
    assert.equal(advance, 2, '两个 run 都该被计为自愈（写盘失败的那个也不例外）')
    assert.ok(
      warnings.some((text) => text.includes('门禁悬空自愈写盘失败')),
      `写盘失败必须留可见告警，实际：${warnings.join(' | ')}`,
    )
    // 坏 run：盘上仍是 gate（写盘确实失败了），但 tick 没抛错。
    assert.equal(store.load(badRun)?.plan.tasks[0]?.status, 'gate')
    // 好 run：照样自愈 —— 一次写盘失败不许阻断当拍其它工作。
    assert.equal(store.load(goodRun)?.plan.tasks[0]?.status, 'done')
    assert.ok(dispatchCalls >= 1, '写盘失败也不许阻断派发补推')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
