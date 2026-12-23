/**
 * r91-t7：悬挂门禁不得堵住其它 run（run 锁只包状态读写，门禁等待在锁外；门禁队列按 run 分链）。
 *
 * 覆盖：
 *  - R9 悬挂/慢门禁期间：另一 run 的 action 不被堵、另一 run 排队的门禁能完成；
 *    同 run 的非门禁 action 也不被门禁等待堵住；
 *  - R9 同一 run 的门禁仍串行（不并发双跑），同一任务重复回执仍单飞（只跑一次门禁）；
 *  - 竞态：门禁期间任务被修订 / 计划被暂停，旧门禁结果不得覆盖新状态；
 *  - 幂等：已完成任务的重复回执不重跑门禁。
 *
 * 固定时钟（仅按需推进以区分 revisedAt 与门禁起点）、临时目录、无网络；门禁执行用延迟 Promise 控制。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import type { MemberBinding, PlanTask } from '../src/shared/types.ts'

const NOW = 1_900_000_000_000
const SESSION = 'sess-r91-t7'
const RUN_A = 'run-r91-t7-a'
const RUN_B = 'run-r91-t7-b'

// 验收命令本身用真实可挂起的 shell 命令书写：夹具里的 exec 钩子按命令返回受控的延迟结果，
// 而回归到未修实现（不注入 exec、真实执行命令）时这些命令会真的挂住，从而暴露锁内等待。
const slowCmd = (ms: number): string => `node -e "setTimeout(() => {}, ${ms})"`
const CMD_A = slowCmd(3000)
const CMD_B = slowCmd(3100)
const CMD_1 = slowCmd(3200)
const CMD_2 = slowCmd(3300)
const OLD_CMD = slowCmd(3400)
const NEW_CMD = 'node -e "console.log(\'new ok\')"'
const HANG_CMD = slowCmd(3500)

interface GateResult {
  code: number | null
  tail: string
  timedOut?: boolean
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(cond: () => boolean, label: string, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await delay(5)
  }
}

/** 给可能挂住的调用设上界：回归到旧实现时让测试变红而不是一直挂着。 */
async function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function taskOf(
  id: string,
  acceptance: string,
  runId: string,
  over: Partial<PlanTask> = {},
): PlanTask {
  return {
    id,
    title: `r91-t7 任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance,
    status: 'running',
    attempts: 0,
    memberId: `m-${runId}-${id}`,
    ...over,
  }
}

function bindingOf(runId: string, taskId: string): MemberBinding {
  return {
    taskId,
    roleId: 'dev',
    memberId: `m-${runId}-${taskId}`,
    name: `dev-${runId}-${taskId}`,
    spawnedAt: NOW - 10_000,
  }
}

function runStateOf(runId: string, tasks: PlanTask[], bindings: MemberBinding[]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId,
      sessionId: SESSION,
      createdAt: NOW - 10_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 2,
    },
    plannedAt: NOW - 10_000,
    messages: [],
    bindings,
    routeAudits: [],
    progress: {},
    taskTimes: {},
  }
}

interface Harness {
  dir: string
  store: RunsStore
  bridge: ReturnType<typeof createBridge>
  clock: { now: number }
  calls: string[]
  setScript(script: (command: string) => Promise<GateResult>): void
  state(runId: string): RunState
}

function makeHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-t7-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
  roles.seed()
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const clock = { now: NOW }
  const calls: string[] = []
  let script: (command: string) => Promise<GateResult> = async () => ({ code: 0, tail: 'ok' })

  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt,
    sendMessage: async () => ({ ok: true }),
    gate: {
      cwd: dir,
      artifactsDir,
      exec: async (command) => {
        // 每条验收命令各自有一个延迟结果；同一命令重复调用会计数（单飞回归据此断言）。
        calls.push(command)
        return await script(command)
      },
    },
    now: () => clock.now,
  })
  bridge.setEnabled(SESSION, true)

  return {
    dir,
    store,
    bridge,
    clock,
    calls,
    setScript(next) {
      script = next
    },
    state(runId) {
      const loaded = store.load(runId)
      assert.ok(loaded, `run ${runId} 状态必须已落盘`)
      return loaded
    },
  }
}

async function withHarness(run: (h: Harness) => Promise<void>): Promise<void> {
  const h = makeHarness()
  try {
    await run(h)
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
}

test('R9 悬挂门禁不堵其它 run：另一 run 的 action 与排队门禁照样完成；同 run 的 action 不被门禁等待堵住', async () => {
  await withHarness(async (h) => {
    const gateA = deferred<GateResult>()
    const gateB = deferred<GateResult>()
    h.setScript(async (command) => (command === CMD_A ? await gateA.promise : await gateB.promise))
    h.store.save(
      runStateOf(RUN_A, [taskOf('t1', CMD_A, RUN_A)], [bindingOf(RUN_A, 't1')]),
    )
    h.store.save(
      runStateOf(RUN_B, [taskOf('t1', CMD_B, RUN_B)], [bindingOf(RUN_B, 't1')]),
    )

    const receiptA = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A)
    await waitUntil(() => h.state(RUN_A).plan.tasks[0]?.status === 'gate', 'A 的门禁应已开始')
    assert.equal(h.state(RUN_A).plan.tasks[0]?.status, 'gate', 'A 进入门禁后应为 gate 态')

    // 单飞：同一任务在途时的第二条回执直接拒绝，绝不第二次进入门禁。
    const duplicate = await within(
      h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A),
      1000,
      '重复回执应被立即拒绝',
    )
    assert.equal(duplicate.rejected?.code, 'BAD_REQUEST', '同一任务在途回执必须被拒')
    assert.equal(h.calls.filter((c) => c === CMD_A).length, 1, '单飞期间门禁不得双跑')

    // 同 run 的非门禁动作：门禁等待不得占着 run 锁（旧实现这里会等到门禁结束才返回）。
    const sameRunMessage = await within(
      h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: '同 run 门禁期间' }, RUN_A),
      1000,
      '同 run 的 message 被门禁等待堵住了',
    )
    assert.equal(sameRunMessage.rejected, undefined, '同 run 的 message 不应被拒')

    // 另一 run 的非门禁动作。
    const otherRunMessage = await within(
      h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: '另一 run 门禁期间' }, RUN_B),
      1000,
      '另一 run 的 message 被 A 的悬挂门禁堵住了',
    )
    assert.equal(otherRunMessage.rejected, undefined, '另一 run 的 message 不应被拒')

    // 另一 run 排队的门禁：A 仍悬挂时 B 的门禁必须能开始并完成（旧实现的全局门禁链会卡在这里）。
    const receiptB = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_B)
    await waitUntil(() => h.calls.includes(CMD_B), 'B 的排队门禁应能开始')
    gateB.resolve({ code: 0, tail: 'B ok' })
    const resultB = await within(receiptB, 1000, 'B 的门禁结果应完成')
    assert.equal(resultB.rejected, undefined, `B 的回执不应被拒：${JSON.stringify(resultB.rejected)}`)
    assert.equal(h.state(RUN_B).plan.tasks[0]?.status, 'done', 'B 门禁通过后应完成')

    // A 仍在悬挂：其任务保持 gate，没有被 B 的结果或其它动作推进。
    assert.equal(h.state(RUN_A).plan.tasks[0]?.status, 'gate', 'A 悬挂期间应保持 gate')

    gateA.resolve({ code: 0, tail: 'A ok' })
    const resultA = await within(receiptA, 1000, 'A 的门禁结果应完成')
    assert.equal(resultA.rejected, undefined, `A 的回执不应被拒：${JSON.stringify(resultA.rejected)}`)
    const finalA = h.state(RUN_A)
    assert.equal(finalA.plan.tasks[0]?.status, 'done', 'A 门禁通过后应完成')
    // 落盘基于最新盘面：门禁期间同 run 的 message 不得被旧快照覆盖丢失。
    assert.ok(
      finalA.messages.some((message) => message.body === '同 run 门禁期间'),
      '门禁结束后的落盘覆盖了等待期间的新消息（旧结果覆盖新状态）',
    )

    // 幂等：已完成任务的重复回执不重跑门禁。
    const idempotent = await within(
      h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A),
      1000,
      '已完成任务的重复回执应幂等返回',
    )
    assert.equal(idempotent.rejected, undefined, '已完成任务的重复回执不应被拒')
    assert.equal(h.calls.filter((c) => c === CMD_A).length, 1, '已完成任务不得重跑门禁')
    assert.ok(
      idempotent.notices?.some((notice) => notice.includes('已完成')),
      `重复回执应提示已完成：${JSON.stringify(idempotent.notices)}`,
    )
  })
})

test('R9 同一 run 的门禁仍串行（不并发双跑），按 FIFO 依次完成', async () => {
  await withHarness(async (h) => {
    const gate1 = deferred<GateResult>()
    const gate2 = deferred<GateResult>()
    let active = 0
    let maxActive = 0
    h.setScript(async (command) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        return command === CMD_1 ? await gate1.promise : await gate2.promise
      } finally {
        active -= 1
      }
    })
    h.store.save(
      runStateOf(
        RUN_A,
        [taskOf('t1', CMD_1, RUN_A), taskOf('t2', CMD_2, RUN_A)],
        [bindingOf(RUN_A, 't1'), bindingOf(RUN_A, 't2')],
      ),
    )

    const receipt1 = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A)
    await waitUntil(() => h.state(RUN_A).plan.tasks[0]?.status === 'gate', 't1 的门禁应已开始')
    const receipt2 = h.bridge.act(SESSION, { type: 'receipt', taskId: 't2' }, RUN_A)
    // 等 t2 完成预检（已落盘为 gate 并把门禁排进本 run 队列），此时它应仍在排队而不是并发开跑。
    await waitUntil(() => h.state(RUN_A).plan.tasks[1]?.status === 'gate', 't2 应已登记 gate 并排队')
    await delay(50)
    assert.deepEqual(h.calls, [CMD_1], '同一 run 的门禁必须串行：t1 结束前 t2 不得开始')
    assert.equal(maxActive, 1, '同一 run 不得并发双跑门禁')

    gate1.resolve({ code: 0, tail: '1 ok' })
    await waitUntil(() => h.calls.includes(CMD_2), 't1 结束后 t2 的门禁应接着开始')
    gate2.resolve({ code: 0, tail: '2 ok' })
    const [result1, result2] = await within(
      Promise.all([receipt1, receipt2]),
      1000,
      '两个门禁回执都应完成',
    )
    assert.equal(result1.rejected, undefined, 't1 的回执不应被拒')
    assert.equal(result2.rejected, undefined, 't2 的回执不应被拒')
    assert.deepEqual(h.calls, [CMD_1, CMD_2], '同一 run 的门禁顺序必须是 FIFO')
    assert.equal(maxActive, 1, '整段过程门禁并发度必须始终为 1')
    const final = h.state(RUN_A)
    assert.equal(final.plan.tasks[0]?.status, 'done')
    assert.equal(final.plan.tasks[1]?.status, 'done')
  })
})

test('修订竞态：门禁期间任务验收被修订，旧门禁结果不得覆盖新状态；重新回执按新验收判定', async () => {
  await withHarness(async (h) => {
    const oldGate = deferred<GateResult>()
    h.setScript(async (command) =>
      command === OLD_CMD ? await oldGate.promise : { code: 0, tail: 'new ok' },
    )
    h.store.save(
      runStateOf(RUN_A, [taskOf('t1', OLD_CMD, RUN_A)], [bindingOf(RUN_A, 't1')]),
    )

    const oldReceipt = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A)
    await waitUntil(() => h.state(RUN_A).plan.tasks[0]?.status === 'gate', '旧门禁应已开始')

    h.clock.now += 1000
    const revised = await within(
      h.bridge.revise(SESSION, RUN_A, {
        changeSummary: '验收命令变更',
        tasks: [{ id: 't1', title: 'r91-t7 任务 t1', roleId: 'dev', acceptance: NEW_CMD }],
      }),
      1000,
      '门禁期间应能修订任务（不得被 run 锁堵住）',
    )
    assert.equal(revised.ok, true, `修订应成功：${revised.ok ? '' : revised.reason}`)

    oldGate.resolve({ code: 0, tail: 'old ok' })
    const stale = await within(oldReceipt, 1000, '旧门禁结果应返回（丢弃而不是挂住）')
    assert.equal(stale.rejected, undefined, `旧结果应被丢弃而非拒绝：${JSON.stringify(stale.rejected)}`)
    assert.ok(
      stale.notices?.some((notice) => notice.includes('丢弃')),
      `调用方应能看到旧结果被丢弃：${JSON.stringify(stale.notices)}`,
    )
    const afterStale = h.state(RUN_A).plan.tasks[0]
    assert.notEqual(afterStale?.status, 'done', '旧门禁结果不得把被修订的任务判为完成')
    assert.equal(afterStale?.status, 'gate', '被修订的 gate 任务保持 gate，等待按新验收重新回执')
    assert.equal(afterStale?.acceptance, NEW_CMD, '修订后的验收命令不得被旧结果覆盖')
    assert.equal(afterStale?.evidence, undefined, '旧门禁证据不得落盘')
    assert.equal(afterStale?.attempts, 0, '旧结果不得消耗返工次数')

    h.clock.now += 1000
    const freshReceipt = await within(
      h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A),
      2000,
      '按新验收重新回执应完成',
    )
    assert.equal(freshReceipt.rejected, undefined, `重新回执不应被拒：${JSON.stringify(freshReceipt.rejected)}`)
    const final = h.state(RUN_A).plan.tasks[0]
    assert.equal(final?.status, 'done', '新门禁通过后应完成')
    assert.equal(final?.evidence?.command, NEW_CMD, '完成的证据必须来自修订后的验收命令')
    assert.equal(final?.acceptance, NEW_CMD)
    assert.equal(h.calls.filter((c) => c === OLD_CMD).length, 1)
    assert.equal(h.calls.filter((c) => c === NEW_CMD).length, 1)
  })
})

test('暂停竞态：门禁期间计划被暂停，旧门禁结果不落盘；继续后重新回执可按新状态完成', async () => {
  await withHarness(async (h) => {
    const hangGate = deferred<GateResult>()
    let runs = 0
    h.setScript(async () => {
      runs += 1
      return runs === 1 ? await hangGate.promise : { code: 0, tail: 'ok after resume' }
    })
    h.store.save(
      runStateOf(RUN_A, [taskOf('t1', HANG_CMD, RUN_A)], [bindingOf(RUN_A, 't1')]),
    )

    const hanging = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A)
    await waitUntil(() => h.state(RUN_A).plan.tasks[0]?.status === 'gate', '门禁应已开始')

    // 暂停动作同样在 run 锁内：门禁等待在锁外时它必须立即完成（旧实现会被堵到门禁结束）。
    const paused = await within(
      h.bridge.act(SESSION, { type: 'pause' }, RUN_A),
      1000,
      '门禁期间 pause 被堵住了',
    )
    assert.equal(paused.rejected, undefined, `门禁期间 pause 不应被拒：${JSON.stringify(paused.rejected)}`)
    assert.equal(h.state(RUN_A).plan.status, 'paused', '暂停应已落盘')

    hangGate.resolve({ code: 0, tail: 'stale ok' })
    const discarded = await within(hanging, 1000, '被暂停期间的旧门禁结果应返回')
    assert.equal(discarded.rejected, undefined, `旧结果应被丢弃而非拒绝：${JSON.stringify(discarded.rejected)}`)
    assert.ok(
      discarded.notices?.some((notice) => notice.includes('丢弃')),
      `调用方应能看到旧结果被丢弃：${JSON.stringify(discarded.notices)}`,
    )
    const afterStale = h.state(RUN_A)
    assert.equal(afterStale.plan.status, 'paused', '暂停态不得被旧门禁结果改写')
    assert.ok(afterStale.pause !== undefined, '暂停记录必须保留')
    assert.notEqual(afterStale.plan.tasks[0]?.status, 'done', '暂停期间旧门禁结果不得判完成')
    assert.equal(afterStale.plan.tasks[0]?.evidence, undefined, '暂停期间的旧证据不得落盘')

    const resumed = await within(
      h.bridge.act(SESSION, { type: 'resumeTeam' }, RUN_A),
      1000,
      '继续动作应完成',
    )
    assert.equal(resumed.rejected, undefined, `继续不应被拒：${JSON.stringify(resumed.rejected)}`)
    assert.equal(h.state(RUN_A).plan.status, 'dispatching', '继续后计划应回到 dispatching')

    h.clock.now += 1000
    const fresh = await within(
      h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A),
      2000,
      '继续后重新回执应完成',
    )
    assert.equal(fresh.rejected, undefined, `重新回执不应被拒：${JSON.stringify(fresh.rejected)}`)
    const final = h.state(RUN_A).plan.tasks[0]
    assert.equal(final?.status, 'done', '继续后新门禁通过应完成')
    assert.equal(final?.evidence?.tail, 'ok after resume', '证据必须来自继续后的新一次门禁')
  })
})
