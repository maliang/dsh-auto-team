/**
 * r91-t3 独立 QA：门禁超时语义 / 进程树清理 / 已 done 改验收重跑 / 悬挂门禁锁范围回归。
 *
 * 本文件的夹具、命令文本、断言与超时均为独立编写，不 import 任何实现方 r91 测试 helper。
 * 覆盖：
 *  ① 超时（exitCode null + timeout）不消耗 attempts、退回可重跑、冷却/幂等可见提示、升级超时、用尽转人工；
 *    watcher 推进停在 gate 的超时证据；autoReceipt 达上限后不再自动代跑；
 *  ② 真实非 0 仍转 rework 并消耗 attempts（达上限转 failed）；
 *  ③ 真 shell 夹具派生孙进程：超时后整棵进程树无残留、runGate 在 timeout+<=1s 内 resolve、evidence.at=结束时刻；
 *  ④ 已 done 改验收重跑门禁超时路径；暂停/修订竞态、幂等重放、autoReceipt 不回归；
 *  ⑤ 悬挂/慢门禁不堵其它 run 的动作与排队门禁；同一 run 的门禁 FIFO 串行。
 *
 * 夹具使用临时目录与固定时钟；进程树用例的错误分支在 finally 里主动清理残留孙进程。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../src/host/index.ts'
import { createBridge } from '../src/host/bridge.ts'
import { runGate } from '../src/host/gate/gate.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import { isSilentFinish } from '../src/host/team/silent-finish.ts'
import { advanceStuckGates } from '../src/host/team/watcher.ts'
import type { GateEvidence, MemberBinding, PlanTask } from '../src/shared/types.ts'

const SESSION = 'sess-r91-qa-timeout'
const QA_T0 = 1_910_000_000_000
const COOLDOWN = 30_000
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function qaWithin<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`等待超时（${ms}ms）：${what}`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function qaWaitFor(predicate: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${what}`)
    await sleep(10)
  }
}

function qaDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

interface QaGateResult {
  code: number | null
  tail: string
  timedOut?: boolean
}

interface QaCall {
  command: string
  timeoutMs: number
}

function qaRun(runId: string, tasks: PlanTask[], bindings: MemberBinding[]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId,
      sessionId: SESSION,
      createdAt: QA_T0 - 10_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 2,
    },
    plannedAt: QA_T0 - 10_000,
    messages: [],
    bindings,
    routeAudits: [],
    progress: {},
    taskTimes: {},
  }
}

function qaBinding(runId: string, taskId: string): MemberBinding {
  return {
    taskId,
    roleId: 'dev',
    memberId: `qa-m-${runId}-${taskId}`,
    name: `qa-dev-${taskId}`,
    spawnedAt: QA_T0 - 10_000,
  }
}

function qaTask(runId: string, taskId: string, acceptance: string, over: Partial<PlanTask> = {}): PlanTask {
  return {
    id: taskId,
    title: `r91 QA 任务 ${taskId}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance,
    status: 'running',
    attempts: 0,
    memberId: `qa-m-${runId}-${taskId}`,
    ...over,
  }
}

/* ───────────────────────────── 桥接层独立夹具（注入 exec，固定时钟） ───────────────────────────── */

interface QaShell {
  dir: string
  store: RunsStore
  bridge: ReturnType<typeof createBridge>
  clock: { now: number }
  calls: QaCall[]
  sent: Array<{ memberId: string; text: string }>
  setScript(next: (command: string) => Promise<QaGateResult>): void
  state(runId: string): RunState
  close(): void
}

function qaShell(options: { gateTimeoutMs?: number } = {}): QaShell {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-qa-shell-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => QA_T0 })
  roles.seed()
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const clock = { now: QA_T0 }
  const calls: QaCall[] = []
  const sent: Array<{ memberId: string; text: string }> = []
  let script: (command: string) => Promise<QaGateResult> = async () => ({ code: 0, tail: 'qa ok' })

  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt,
    sendMessage: async (memberId: string, text: string) => {
      sent.push({ memberId, text })
      return { ok: true }
    },
    gate: {
      cwd: dir,
      artifactsDir,
      ...(options.gateTimeoutMs !== undefined ? { timeoutMs: options.gateTimeoutMs } : {}),
      exec: async (command: string, opts: { cwd: string; timeoutMs: number; logPath: string }) => {
        calls.push({ command, timeoutMs: opts.timeoutMs })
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
    sent,
    setScript(next) {
      script = next
    },
    state(runId) {
      const loaded = store.load(runId)
      assert.ok(loaded, `run ${runId} 状态应已落盘`)
      return loaded
    },
    close() {
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function qaWithShell(run: (h: QaShell) => Promise<void>, options: { gateTimeoutMs?: number } = {}): Promise<void> {
  const h = qaShell(options)
  try {
    await run(h)
  } finally {
    h.close()
  }
}

/* ───────────────────────────── ① 超时语义 ───────────────────────────── */

test('① 超时（exitCode null + timeout）不消耗 attempts：退回可重跑、冷却提示、升级超时、用尽转人工', async () => {
  await qaWithShell(
    async (h) => {
      const RUN = 'run-r91-qa-retry'
      h.setScript(async () => {
        // 模拟门禁真正跑了 500ms 后才超时结束：证据时间必须是结束时刻，而不是开始时刻。
        h.clock.now += 500
        return { code: null, tail: 'command timed out after 500ms', timedOut: true }
      })
      h.store.save(
        qaRun(
          RUN,
          [
            qaTask(RUN, 't1', 'node -e "process.exit(0)"', {
              attempts: 2,
              gatePrevStatus: 'running',
              gateTimeouts: 0,
            }),
            qaTask(RUN, 't2', 'node -e "process.exit(0)"', { dependsOn: ['t1'], status: 'blocked' }),
          ],
          [qaBinding(RUN, 't1')],
        ),
      )

      const firstStart = h.clock.now
      const first = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
      assert.equal(first.rejected, undefined, `首次超时回执不应被拒：${JSON.stringify(first.rejected)}`)
      const afterFirst = h.state(RUN).plan.tasks.find((task) => task.id === 't1')!
      assert.equal(h.calls.length, 1, '首次回执应恰好跑一次门禁')
      assert.equal(h.calls[0]?.timeoutMs, 1_000, '首次门禁用配置基数超时（配置下限 1000ms）')
      assert.equal(afterFirst.status, 'running', '超时不是失败：应退回可重跑状态，不能判 rework/failed')
      assert.equal(afterFirst.attempts, 2, '超时不得消耗 attempts')
      assert.equal(afterFirst.gateTimeouts, 1, '超时只累计 gateTimeouts')
      assert.equal(afterFirst.gateAttemptAt, undefined, '超时结束后不得残留 in-flight 标记')
      assert.equal(afterFirst.gateRetryAt, h.clock.now + COOLDOWN, '超时后应进入冷却期')
      assert.equal(afterFirst.evidence?.exitCode, null)
      assert.equal(afterFirst.evidence?.timeout, true, '证据必须带 timeout:true 标记')
      assert.equal(afterFirst.evidence?.at, h.clock.now, 'evidence.at 必须是门禁结束时刻')
      assert.ok((afterFirst.evidence?.at ?? 0) >= firstStart + 500, 'evidence.at 不得停在开始时刻')

      const notices1 = (first.notices ?? []).join('\n')
      const firstNoticeKey = `gate-timeout:t1:${firstStart}`
      const firstTimeouts = h.state(RUN).messages.filter((message) => message.messageId === firstNoticeKey)
      assert.equal(firstTimeouts.length, 1, '每次超时写恰好一条幂等【门禁超时】提示')
      assert.match(firstTimeouts[0]?.body ?? '', /【门禁超时】/)
      assert.match(firstTimeouts[0]?.body ?? '', /不是断言失败/)
      assert.match(notices1, /超时/, '调用方 notices 必须给出超时说明')
      assert.ok(
        h.sent.some((item) => item.memberId === `qa-m-${RUN}-t1` && /未消耗返工次数/.test(item.text)),
        '必须让成员看到本次超时未消耗返工次数',
      )
      assert.equal(
        h.state(RUN).plan.tasks.find((task) => task.id === 't2')?.status,
        'blocked',
        '上游超时未通过门禁不得放行下游',
      )

      // 冷却期内重放回执：不得重跑门禁、不得耗次数、不得多写提示。
      h.clock.now += 5_000
      const cooling = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
      assert.equal(cooling.rejected, undefined, '冷却期回执应受理但跳过门禁')
      assert.equal(h.calls.length, 1, '冷却期内不得重跑门禁')
      assert.match((cooling.notices ?? []).join('\n'), /冷却/, '冷却期应明确告知调用方')
      const duringCooling = h.state(RUN).plan.tasks.find((task) => task.id === 't1')!
      assert.equal(duringCooling.attempts, 2, '冷却期不得消耗 attempts')
      assert.equal(duringCooling.status, 'running', '冷却期保持可重跑状态')

      // 冷却到期后第二次超时：达到上限，有界收口为 failed 并转人工；attempts 仍不变。
      h.clock.now = (duringCooling.gateRetryAt ?? 0) + 1
      const secondGateStart = h.clock.now
      const second = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
      assert.equal(second.rejected, undefined, `第二次超时回执不应被拒：${JSON.stringify(second.rejected)}`)
      assert.equal(h.calls.length, 2, '冷却后可再试一次')
      assert.equal(h.calls[1]?.timeoutMs, 2_000, '第二次有效超时应升级为 2 倍基数')
      const exhausted = h.state(RUN).plan.tasks.find((task) => task.id === 't1')!
      assert.equal(exhausted.status, 'failed', '连续超时达到上限后必须明确 failed 转人工收口')
      assert.equal(exhausted.attempts, 2, '超时用尽也不得消耗 attempts')
      assert.equal(exhausted.gateTimeouts, 2)
      assert.equal(exhausted.gateRetryAt, undefined, '用尽后不得再保留冷却重试')
      assert.equal(exhausted.gateAttemptAt, undefined)
      assert.equal(exhausted.evidence?.timeout, true)
      assert.equal(exhausted.evidence?.at, h.clock.now, '最终证据时间也必须是结束时刻')
      const secondTimeouts = h.state(RUN).messages.filter(
        (message) => message.messageId === `gate-timeout:t1:${secondGateStart}`,
      )
      assert.equal(secondTimeouts.length, 1, '第二次超时写独立幂等键的提示')
      assert.match(secondTimeouts[0]?.body ?? '', /转人工/, '用尽后提示必须明确转人工')
      assert.match((second.notices ?? []).join('\n'), /超时/, '用尽后的 notices 仍须明确说明超时')
      assert.equal(
        h.state(RUN).plan.tasks.find((task) => task.id === 't2')?.status,
        'blocked',
        '失败收口也不得放行下游',
      )
    },
    { gateTimeoutMs: 1_000 },
  )
})

test('① 边界：exitCode null 但没有 timeout 标记 → unknown，保持 gate、不耗 attempts、明确未知提示', async () => {
  await qaWithShell(async (h) => {
    const RUN = 'run-r91-qa-unknown'
    h.setScript(async () => ({ code: null, tail: 'killed by external signal' }))
    h.store.save(
      qaRun(
        RUN,
        [qaTask(RUN, 't1', 'node -e "process.exit(0)"', { attempts: 1, gatePrevStatus: 'running' })],
        [qaBinding(RUN, 't1')],
      ),
    )
    const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(result.rejected, undefined, `未知结果不应拒绝回执：${JSON.stringify(result.rejected)}`)
    assert.match((result.notices ?? []).join('\n'), /门禁结果未知/, '没有 timeout 标记的 null 结果必须明说未知')
    const task = h.state(RUN).plan.tasks[0]!
    assert.equal(task.status, 'gate', '未知结果应保持 gate 不动，不猜通过也不猜失败')
    assert.equal(task.attempts, 1, '未知结果不得消耗 attempts')
    assert.equal(task.evidence?.exitCode, null)
    assert.equal(task.evidence?.timeout, undefined, '不得把无标记 null 洗成 timeout:true')
    assert.equal(task.gateTimeouts, undefined, '未知结果不计入超时次数')
  })
})

test('① watcher 推进停在 gate 的超时证据：不滞留、冷却、幂等，用尽后明确 failed 转人工', () => {
  const AT = QA_T0 - 100_000
  const NOW = QA_T0
  const timeoutEvidence = (at: number): GateEvidence => ({
    taskId: 't1',
    command: 'pnpm typecheck',
    exitCode: null,
    timeout: true,
    tail: 'timed out',
    artifacts: [],
    at,
  })
  const stuck = (over: Partial<PlanTask>): RunState =>
    qaRun(
      'run-r91-qa-watch',
      [
        qaTask('run-r91-qa-watch', 't1', 'pnpm typecheck', {
          status: 'gate',
          attempts: 2,
          gatePrevStatus: 'running',
          gateAttemptAt: AT,
          gateTimeouts: 0,
          evidence: timeoutEvidence(AT),
          ...over,
        }),
      ],
      [qaBinding('run-r91-qa-watch', 't1')],
    )

  const first = advanceStuckGates(stuck({}), { now: NOW, gateTimeoutMs: 180_000 })
  assert.equal(first.changed, 1, 'gate 停在带 timeout 标记的证据上必须被 watcher 推进（不能死等）')
  const after = first.state.plan.tasks[0]!
  assert.equal(after.status, 'running', '推进后退回可重跑状态')
  assert.equal(after.attempts, 2, 'watcher 推进超时不消耗 attempts')
  assert.equal(after.gateTimeouts, 1)
  assert.equal(after.gateRetryAt, NOW + COOLDOWN)
  assert.equal(after.gateAttemptAt, undefined)
  const notice = first.state.messages.filter((message) => message.messageId === `gate-timeout:t1:${AT}`)
  assert.equal(notice.length, 1, 'watcher 必须写幂等【门禁超时】提示')
  assert.match(notice[0]?.body ?? '', /【门禁超时】/)
  const again = advanceStuckGates(first.state, { now: NOW + 1_000, gateTimeoutMs: 180_000 })
  assert.equal(again.changed, 0, '已退回 running 的任务 watcher 不得重复推进')
  assert.equal(again.state.messages.length, first.state.messages.length, '重启扫描不得重复写提示')

  const exhausted = advanceStuckGates(stuck({ gateTimeouts: 1 }), { now: NOW, gateTimeoutMs: 180_000 })
  assert.equal(exhausted.changed, 1, '连续超时达到上限必须推进收口')
  const done = exhausted.state.plan.tasks[0]!
  assert.equal(done.status, 'failed', '上限用尽必须明确 failed 转人工，不能继续停在 gate 无人推进')
  assert.equal(done.attempts, 2, '用尽收口也不消耗 attempts')
  assert.equal(done.gateTimeouts, 2)
  assert.equal(done.gateRetryAt, undefined)
  const exhaustedNotice = exhausted.state.messages.filter((message) => message.messageId === `gate-timeout:t1:${AT}`)
  assert.equal(exhaustedNotice.length, 1)
  assert.match(exhaustedNotice[0]?.body ?? '', /转人工/)
})

/* ───────────────────────────── ② 真实失败 ───────────────────────────── */

test('② 真实非 0 退出仍转 rework 并消耗 attempts；达到上限转 failed', async () => {
  await qaWithShell(async (h) => {
    const RUN = 'run-r91-qa-real-fail'
    h.setScript(async () => ({ code: 2, tail: 'AssertionError: expected 1 to equal 2' }))
    h.store.save(
      qaRun(
        RUN,
        [qaTask(RUN, 't1', 'node -e "process.exit(2)"', { attempts: 0, gatePrevStatus: 'running' })],
        [qaBinding(RUN, 't1')],
      ),
    )
    const first = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(first.rejected, undefined, `真实失败回执不应被拒：${JSON.stringify(first.rejected)}`)
    const task = h.state(RUN).plan.tasks[0]!
    assert.equal(task.status, 'rework', '真实非 0 必须转返工')
    assert.equal(task.attempts, 1, '真实非 0 必须消耗 attempts')
    assert.equal(task.evidence?.exitCode, 2)
    assert.equal(task.evidence?.timeout, undefined, '真实失败不得被标成超时')
    assert.equal(task.gateTimeouts, undefined, '真实失败不计入超时次数')
    assert.equal(task.gateRetryAt, undefined, '真实失败不走超时冷却')
    assert.match((first.notices ?? []).join('\n'), /退出码 2/, '调用方应看到真实退出码')
    assert.match((first.notices ?? []).join('\n'), /返工/, '调用方应看到转返工')
    assert.ok(
      h.sent.some((item) => item.text.includes('AssertionError: expected 1 to equal 2')),
      '返工消息必须携带失败证据尾部',
    )

    const RUN2 = 'run-r91-qa-real-fail-cap'
    h.store.save(
      qaRun(
        RUN2,
        [qaTask(RUN2, 't1', 'node -e "process.exit(1)"', { attempts: 2, gatePrevStatus: 'running' })],
        [qaBinding(RUN2, 't1')],
      ),
    )
    h.setScript(async () => ({ code: 1, tail: 'third real failure' }))
    const capped = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN2)
    assert.equal(capped.rejected, undefined, `达上限的真实失败回执不应被拒：${JSON.stringify(capped.rejected)}`)
    const finalTask = h.state(RUN2).plan.tasks[0]!
    assert.equal(finalTask.status, 'failed', '真实失败达到尝试上限应转 failed')
    assert.equal(finalTask.attempts, 3, '真实失败达上限也应计入本次消耗')
    assert.equal(finalTask.evidence?.exitCode, 1)
    assert.equal(finalTask.evidence?.timeout, undefined)
  })
})

/* ───────────────────────────── ③ 真进程树 ───────────────────────────── */

test('③ 超时杀进程树：派生孙进程在超时前存活、超时后无残留；runGate 在 timeout+<=1s 内返回，evidence.at=结束时刻', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-qa-tree-'))
  const pidFile = join(dir, 'grandchild.pid')
  const scriptPath = join(dir, 'spawn-tree.sh')
  let grandPid: number | undefined
  try {
    // 真 shell 脚本：派生一个 node 孙进程并把自身 pid 落文件，然后父脚本 sleep 30s。
    // 若不按进程组杀，SIGKILL 只打到父 shell 时孙进程会存活并继续运行。
    writeFileSync(
      scriptPath,
      [
        '#!/bin/sh',
        'node -e "require(\'fs\').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" "$1" &',
        'sleep 30',
        '',
      ].join('\n'),
      'utf8',
    )
    const timeoutMs = 600
    const artifactsDir = join(dir, 'artifacts')
    mkdirSync(artifactsDir, { recursive: true })
    const startedAt = Date.now()
    const pending = runGate(
      qaTask('run-r91-qa-tree', 't1', `sh ${scriptPath} ${pidFile}`, { title: 'r91 QA 真进程树' }),
      { cwd: dir, artifactsDir, timeoutMs, now: () => Date.now() },
    )

    // 夹具自证：超时前孙进程确实被派生出来并且活着。
    const foundDeadline = Date.now() + 450
    let raw = ''
    while (Date.now() < foundDeadline) {
      if (existsSync(pidFile)) {
        raw = readFileSync(pidFile, 'utf8').trim()
        if (/^\d+$/.test(raw)) break
      }
      await sleep(15)
    }
    assert.match(raw, /^\d+$/, '夹具失败：超时前未观测到孙进程 pid 文件')
    grandPid = Number(raw)
    assert.notEqual(grandPid, process.pid)
    assert.doesNotThrow(
      () => process.kill(grandPid as number, 0),
      `超时前孙进程 pid=${grandPid} 应仍在运行（夹具未真正派生孙进程）`,
    )

    const outcome = await pending
    const endedAt = Date.now()
    const elapsed = endedAt - startedAt

    assert.equal(outcome.ok, false, '超时不得判通过')
    assert.equal(outcome.timedOut, true, 'runGate 结果必须带 timedOut:true')
    assert.equal(outcome.evidence.exitCode, null, '超时证据 exitCode 必须是 null')
    assert.equal(outcome.evidence.timeout, true, '超时证据必须带 timeout:true')
    assert.ok(elapsed <= timeoutMs + 1_000, `runGate 必须在 timeout+<=1s 内有界返回（实际 ${elapsed}ms）`)
    assert.ok(
      typeof outcome.evidence.at === 'number' && outcome.evidence.at >= startedAt && outcome.evidence.at <= endedAt,
      `evidence.at 应是结束时刻（at=${outcome.evidence.at}，started=${startedAt}，ended=${endedAt}）`,
    )
    assert.ok(
      outcome.evidence.at - startedAt >= timeoutMs - 50,
      `evidence.at 不得是开始时刻（at-start=${outcome.evidence.at - startedAt}ms，timeout=${timeoutMs}ms）`,
    )
    assert.ok(
      endedAt - outcome.evidence.at <= 150,
      `evidence.at 必须在门禁结束时采样（ended-at=${endedAt - outcome.evidence.at}ms）`,
    )

    // 超时 resolve 之后孙进程必须已经（或在极短调度延迟内）死亡，不得残留。
    const deadDeadline = Date.now() + 1_500
    let alive = true
    while (Date.now() < deadDeadline) {
      try {
        process.kill(grandPid, 0)
      } catch {
        alive = false
        break
      }
      await sleep(20)
    }
    assert.equal(alive, false, `超时后孙进程 pid=${grandPid} 仍存活：进程树未被清理`)
  } finally {
    if (grandPid !== undefined) {
      try {
        process.kill(grandPid, 'SIGKILL')
      } catch {
        /* 已清理或已退出 */
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ───────────────────────────── ④ 已 done 改验收 / 竞态 / 幂等 / autoReceipt ───────────────────────────── */

test('④ 已 done 改验收重跑门禁超时（exitCode null + timeout）：不得消耗 attempts / 判返工，须有超时可见提示', async () => {
  await qaWithShell(
    async (h) => {
      const RUN = 'run-r91-qa-done-rerun-timeout'
      h.store.save(
        qaRun(
          RUN,
          [qaTask(RUN, 't1', 'node -e "process.exit(0)"', { status: 'done', attempts: 0 })],
          [qaBinding(RUN, 't1')],
        ),
      )
      const updatedAcceptance = 'node -e "setTimeout(() => {}, 5000)"'
      const pre = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance: updatedAcceptance }, RUN)
      assert.equal(pre.rejected?.code, 'CONFIRM_REQUIRED', `已 done 改验收必须要求确认，实际：${JSON.stringify(pre.rejected)}`)
      const pendingId = pre.pendingId
      assert.ok(pendingId, 'CONFIRM_REQUIRED 必须带 pendingId')
      const started = Date.now()
      const result = await h.bridge.act(SESSION, { type: 'confirmPending', pendingId }, RUN)
      const elapsed = Date.now() - started
      assert.ok(elapsed < 3_000, `已 done 重跑门禁超时应有界返回（实际 ${elapsed}ms）`)

      const state = h.state(RUN)
      const task = state.plan.tasks[0]!
      assert.equal(task.attempts, 0, `门禁超时不得消耗 attempts（实际 attempts=${task.attempts}，status=${task.status}）`)
      assert.notEqual(
        task.status,
        'rework',
        `门禁超时是基础设施工况而不是断言失败，不得把已完成任务判返工（实际 status=${task.status}）`,
      )
      assert.notEqual(task.status, 'failed', '门禁超时不得把已完成任务判 failed')
      if (task.evidence !== undefined) {
        assert.equal(task.evidence.exitCode, null, '真实超时证据的退出码应为 null')
        assert.equal(task.evidence.timeout, true, '重跑超时若落证据必须带 timeout:true 标记')
      }
      const visible = [
        ...(result.notices ?? []),
        result.rejected?.message ?? '',
        ...state.messages.filter((message) => message.to === 'user' || message.to === 'captain').map((m) => m.body),
      ].join('\n')
      assert.match(
        visible,
        /超时/,
        `超时重跑必须给出可见的超时提示（不得只报“未通过（退出码 null）…转返工”）：${visible}`,
      )
    },
    { gateTimeoutMs: 600 },
  )
})

test('④ 残留（todo）：已 done 改验收重跑门禁期间，同 run 的无关 action 不应被门禁等待堵住', { todo: '已知残留：t7 仅把 receipt 移出 run 锁，updateAcceptance 仍在 run 锁内 await 门禁' }, async () => {
  await qaWithShell(
    async (h) => {
      const RUN = 'run-r91-qa-upd-lock'
      h.store.save(
        qaRun(
          RUN,
          [qaTask(RUN, 't1', 'node -e "process.exit(0)"', { status: 'done', attempts: 0 })],
          [qaBinding(RUN, 't1')],
        ),
      )
      const pre = await h.bridge.act(
        SESSION,
        { type: 'updateAcceptance', taskId: 't1', acceptance: 'node -e "setTimeout(() => {}, 5000)"' },
        RUN,
      )
      assert.equal(pre.rejected?.code, 'CONFIRM_REQUIRED')
      const pendingId = pre.pendingId
      assert.ok(pendingId, 'CONFIRM_REQUIRED 必须带 pendingId')
      const rerun = h.bridge.act(SESSION, { type: 'confirmPending', pendingId }, RUN)
      await sleep(150)
      const started = Date.now()
      const message = h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: '重跑期间同 run 消息' }, RUN)
      const outcome = await Promise.race([
        message.then(() => 'finished' as const),
        sleep(350).then(() => 'blocked' as const),
      ])
      const waited = Date.now() - started
      const [rerunResult, messageResult] = await Promise.all([rerun, message])
      assert.equal(rerunResult.rejected, undefined, `重跑门禁动作应受理：${JSON.stringify(rerunResult.rejected)}`)
      assert.equal(messageResult.rejected, undefined, `message 不应被拒：${JSON.stringify(messageResult.rejected)}`)
      assert.equal(outcome, 'finished', `同 run 的 message 被 updateAcceptance 的重跑门禁堵了 ${waited}ms（期望 <350ms）`)
    },
    { gateTimeoutMs: 1_000 },
  )
})

test('④ 不回归：暂停竞态旧结果丢弃；继续后重新回执通过；重复回执幂等不重跑门禁', async () => {
  await qaWithShell(async (h) => {
    const RUN = 'run-r91-qa-pause'
    const firstGate = qaDeferred<QaGateResult>()
    let gateCalls = 0
    h.setScript(async () => {
      gateCalls += 1
      if (gateCalls === 1) return await firstGate.promise
      return { code: 0, tail: 'fresh ok after resume' }
    })
    h.store.save(
      qaRun(
        RUN,
        [qaTask(RUN, 't1', 'node -e "process.exit(0)"', { attempts: 1, gatePrevStatus: 'running' })],
        [qaBinding(RUN, 't1')],
      ),
    )

    const hanging = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    await qaWaitFor(() => h.state(RUN).plan.tasks[0]?.status === 'gate', '门禁应已进入 gate')
    const paused = await qaWithin(h.bridge.act(SESSION, { type: 'pause' }, RUN), 800, '门禁期间 pause 不应被堵')
    assert.equal(paused.rejected, undefined, `门禁期间 pause 不应被拒：${JSON.stringify(paused.rejected)}`)
    assert.equal(h.state(RUN).plan.status, 'paused')

    firstGate.resolve({ code: 0, tail: 'stale ok while paused' })
    const stale = await qaWithin(hanging, 1_500, '被暂停期间的旧门禁结果应返回并丢弃')
    assert.equal(stale.rejected, undefined, `旧结果应被丢弃而非拒绝：${JSON.stringify(stale.rejected)}`)
    assert.ok((stale.notices ?? []).some((notice) => notice.includes('丢弃')), `应提示旧结果已丢弃：${JSON.stringify(stale.notices)}`)
    const afterPause = h.state(RUN)
    const pausedTask = afterPause.plan.tasks[0]!
    assert.equal(afterPause.plan.status, 'paused', '旧门禁结果不得改写暂停态')
    assert.notEqual(pausedTask.status, 'done', '暂停期间的旧结果不得把任务判完成')
    assert.equal(pausedTask.evidence, undefined, '暂停期间的旧证据不得落盘')
    assert.equal(pausedTask.attempts, 1, '暂停旧结果不得消耗 attempts')

    const resumed = await qaWithin(h.bridge.act(SESSION, { type: 'resumeTeam' }, RUN), 800, '继续动作应完成')
    assert.equal(resumed.rejected, undefined, `继续不应被拒：${JSON.stringify(resumed.rejected)}`)
    assert.equal(h.state(RUN).plan.status, 'dispatching', '继续后计划应回到 dispatching')

    h.clock.now += 1_000
    const fresh = await qaWithin(h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN), 1_500, '继续后重新回执应完成')
    assert.equal(fresh.rejected, undefined, `继续后重新回执不应被拒：${JSON.stringify(fresh.rejected)}`)
    const finished = h.state(RUN).plan.tasks[0]!
    assert.equal(finished.status, 'done', '继续后按新门禁通过应完成')
    assert.equal(finished.evidence?.tail, 'fresh ok after resume', '证据必须来自继续后的新门禁')
    assert.equal(finished.attempts, 1, '通过不改变 attempts')

    // 幂等重放：已完成任务再次回执不重跑门禁、不改证据、不耗尝试次数。
    const callsBeforeReplay = gateCalls
    const replay = await qaWithin(h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN), 800, '已完成任务的重复回执应立即返回')
    assert.equal(replay.rejected, undefined, `已完成任务重复回执不应被拒：${JSON.stringify(replay.rejected)}`)
    assert.match((replay.notices ?? []).join('\n'), /已完成|不重复跑门禁/, '幂等重放应明确告知已完成、不重复跑门禁')
    assert.equal(gateCalls, callsBeforeReplay, '幂等重放不得重跑门禁')
    const replayed = h.state(RUN).plan.tasks[0]!
    assert.equal(replayed.status, 'done')
    assert.equal(replayed.evidence?.tail, 'fresh ok after resume', '幂等重放不得覆盖既有证据')
    assert.equal(replayed.attempts, 1)
  })
})

test('④ 不回归：修订竞态旧门禁结果不覆盖新验收；重新回执按新验收通过', async () => {
  await qaWithShell(async (h) => {
    const RUN = 'run-r91-qa-revise'
    const oldCmd = 'node -e "process.exit(0)" // old'
    const newCmd = 'node -e "console.log(\'qa new acceptance\')"'
    const oldGate = qaDeferred<QaGateResult>()
    h.setScript(async (command) => (command === oldCmd ? await oldGate.promise : { code: 0, tail: 'new acceptance ok' }))
    h.store.save(
      qaRun(RUN, [qaTask(RUN, 't1', oldCmd, { attempts: 0, gatePrevStatus: 'running' })], [qaBinding(RUN, 't1')]),
    )

    const staleReceipt = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    await qaWaitFor(() => h.state(RUN).plan.tasks[0]?.status === 'gate', '旧门禁应已开始')
    h.clock.now += 1_000
    const revised = await qaWithin(
      h.bridge.revise(SESSION, RUN, {
        changeSummary: 'QA 修订验收命令',
        tasks: [{ id: 't1', title: 'r91 QA 任务 t1', roleId: 'dev', acceptance: newCmd }],
      }),
      800,
      '门禁期间修订不应被堵',
    )
    assert.equal(revised.ok, true, `修订应成功：${revised.ok ? '' : revised.reason}`)

    oldGate.resolve({ code: 0, tail: 'old acceptance ok' })
    const stale = await qaWithin(staleReceipt, 1_500, '修订期间旧门禁结果应返回并丢弃')
    assert.equal(stale.rejected, undefined, `旧结果应被丢弃而非拒绝：${JSON.stringify(stale.rejected)}`)
    assert.ok((stale.notices ?? []).some((notice) => notice.includes('丢弃')), `应提示旧结果已丢弃：${JSON.stringify(stale.notices)}`)
    const afterStale = h.state(RUN).plan.tasks[0]!
    assert.notEqual(afterStale.status, 'done', '修订后的旧门禁结果不得把任务判完成')
    assert.equal(afterStale.status, 'gate', '被修订的 gate 任务保持 gate 等待按新验收重新回执')
    assert.equal(afterStale.acceptance, newCmd, '修订后的验收命令不得被旧结果覆盖')
    assert.equal(afterStale.evidence, undefined, '旧验收证据不得落盘')
    assert.equal(afterStale.attempts, 0, '旧结果不得消耗 attempts')

    h.clock.now += 1_000
    const fresh = await qaWithin(h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN), 1_500, '按新验收重新回执应完成')
    assert.equal(fresh.rejected, undefined, `重新回执不应被拒：${JSON.stringify(fresh.rejected)}`)
    const finalTask = h.state(RUN).plan.tasks[0]!
    assert.equal(finalTask.status, 'done')
    assert.equal(finalTask.evidence?.command, newCmd, '最终证据必须来自修订后的新验收命令')
    assert.equal(finalTask.evidence?.tail, 'new acceptance ok')
    assert.equal(finalTask.attempts, 0)
  })
})

/* ───────────────────────────── 真 apply()：autoReceipt / silentFinish 路径 ───────────────────────────── */

const QA_HOST_RUN = 'run-r91-qa-host'
const QA_HOST_MEMBER_ID = 'qa-host-member-1'
const QA_HOST_MEMBER_NAME = 'qa-host-dev'

interface QaHostReq extends EventEmitter {
  url: string
  method: string
}
interface QaHostRes {
  statusCode: number
  setHeader(name: string, value: string): void
  end(text: string): void
}
interface QaHostRoute {
  path: string
  kind: string
  handler: (req: QaHostReq, res: QaHostRes) => unknown
}
interface QaHostMember {
  id: string
  name: string
  status: string
}
interface QaHostAgent {
  id: string
  name: string
  ctx: { on(event: string, listener: (...args: unknown[]) => void): void }
}
interface QaHost {
  home: string
  store: RunsStore
  act(sessionId: string, action: unknown): Promise<{ data?: unknown; error?: string }>
  emitMember(memberId: string, event: string, payload: unknown): void
  close(): Promise<void>
}

function qaOpenHost(): QaHost {
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r91-qa-host-'))
  const previousHome = process.env.HOME
  const members: QaHostMember[] = [{ id: QA_HOST_MEMBER_ID, name: QA_HOST_MEMBER_NAME, status: 'running' }]
  const rootEvents = new Map<string, Array<(...args: unknown[]) => void>>()
  const memberEvents = new Map<string, Map<string, Array<(...args: unknown[]) => void>>>()
  const routes: QaHostRoute[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const agents = new Map<string, QaHostAgent>()

  function memberAgent(id: string): QaHostAgent | undefined {
    const row = members.find((member) => member.id === id)
    if (row === undefined) return undefined
    const existing = agents.get(id)
    if (existing !== undefined) return existing
    const per = new Map<string, Array<(...args: unknown[]) => void>>()
    memberEvents.set(id, per)
    const agent: QaHostAgent = {
      id,
      name: row.name,
      ctx: {
        on(event, listener) {
          const list = per.get(event) ?? []
          list.push(listener)
          per.set(event, list)
        },
      },
    }
    agents.set(id, agent)
    return agent
  }

  const ctx: Record<string, unknown> = {
    tools: { register: () => {} },
    systemPrompt: { section: () => {} },
    webServer: { register: (route: QaHostRoute) => void routes.push(route) },
    agents: {
      currentInitiator: () => ({ id: 'captain', name: 'captain' }),
      get: (id: string) => memberAgent(id),
    },
    get(name: string): unknown {
      return ctx[name]
    },
    agentTeams: {
      listMembers: async () => members.map((member) => ({ ...member })),
      spawnTeammate: async () => {
        throw new Error('QA 夹具不派发成员')
      },
      sendMessage: async () => {},
    },
    llm: { resolveCallConfig: (config: unknown) => config },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    effect: (dispose: () => void | Promise<void>) => void disposers.push(dispose),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const list = rootEvents.get(event) ?? []
      list.push(listener)
      rootEvents.set(event, list)
    },
    logger: { warn: () => {}, info: () => {} },
  }

  process.env.HOME = home
  try {
    apply(ctx as never, { workspace: home })
  } catch (error) {
    process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
    throw error
  }
  const store = new RunsStore(join(home, '.dsh/auto-team/runs'))

  return {
    home,
    store,
    async act(sessionId, action) {
      const route = routes.find((candidate) => candidate.path === '/api/auto-team' && candidate.kind === 'prefix')
      assert.ok(route, 'apply() 必须注册 /api/auto-team 路由')
      const request = new EventEmitter() as QaHostReq
      request.url = '/api/auto-team/act'
      request.method = 'POST'
      const pending = new Promise<{ data?: unknown; error?: string }>((resolve) => {
        const res: QaHostRes = {
          statusCode: 0,
          setHeader: () => {},
          end: (text: string) => resolve(JSON.parse(text) as { data?: unknown; error?: string }),
        }
        void route.handler(request, res)
      })
      request.emit('data', Buffer.from(JSON.stringify({ sessionId, action })))
      request.emit('end')
      return await pending
    },
    emitMember(memberId, event, payload) {
      for (const listener of memberEvents.get(memberId)?.get(event) ?? []) listener(payload)
    },
    async close() {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          await dispose()
        } catch {
          /* 单个 disposer 失败不阻断清理 */
        }
      }
      process.env.HOME = previousHome
      rmSync(home, { recursive: true, force: true })
    },
  }
}

function qaCountCommand(counterFile: string): string {
  return `node -e "require('fs').appendFileSync('${counterFile}','x');process.exit(0)"`
}

function qaCounter(counterFile: string): number {
  if (!existsSync(counterFile)) return 0
  return readFileSync(counterFile, 'utf8').split('x').length - 1
}

async function qaSeedHostRun(host: QaHost, task: PlanTask): Promise<void> {
  const toggled = await host.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(toggled.error, undefined, `toggle 应受理：${toggled.error ?? ''}`)
  host.store.save(
    qaRun(QA_HOST_RUN, [task], [
      {
        taskId: task.id,
        roleId: task.roleId,
        memberId: QA_HOST_MEMBER_ID,
        name: QA_HOST_MEMBER_NAME,
        spawnedAt: QA_T0 - 10_000,
      },
    ]),
  )
  const resumed = await host.act(SESSION, { type: 'resume' })
  assert.equal((resumed.data as { rejected?: unknown } | undefined)?.rejected, undefined, 'resume 应受理')
  host.emitMember(QA_HOST_MEMBER_ID, 'tools/result', { agent: { id: QA_HOST_MEMBER_ID, name: QA_HOST_MEMBER_NAME }, name: 'read_file' })
}

test('④ 不回归：autoReceipt 经成员 idle（silentFinish）正常代跑门禁并完成；gateTimeouts>=2 停止自动代跑并给人工提示', async () => {
  const green = qaOpenHost()
  try {
    const counter = join(green.home, 'qa-auto-ok.txt')
    await qaSeedHostRun(
      green,
      qaTask(QA_HOST_RUN, 't1', qaCountCommand(counter), {
        status: 'running',
        attempts: 0,
        gateTimeouts: 0,
        gatePrevStatus: 'running',
        memberId: QA_HOST_MEMBER_ID,
      }),
    )
    green.emitMember(QA_HOST_MEMBER_ID, 'agent/status', { agent: { id: QA_HOST_MEMBER_ID }, status: 'idle' })
    const doneDeadline = Date.now() + 10_000
    let settled: PlanTask | undefined
    while (Date.now() < doneDeadline) {
      const task = green.store.load(QA_HOST_RUN)?.plan.tasks.find((candidate) => candidate.id === 't1')
      if (task !== undefined && task.status === 'done' && task.autoReceipt !== undefined) {
        settled = task
        break
      }
      await sleep(20)
    }
    assert.ok(
      settled !== undefined,
      `成员 idle 后 autoReceipt 应代跑门禁并把任务推到 done；实际：${JSON.stringify(green.store.load(QA_HOST_RUN)?.plan.tasks[0])} 计数=${qaCounter(counter)} 消息=${JSON.stringify(green.store.load(QA_HOST_RUN)?.messages.map((m) => m.body))}`,
    )
    assert.equal(qaCounter(counter), 1, '门禁命令应真实执行一次')
    assert.equal(settled.status, 'done')
    assert.equal(settled.attempts, 0, '门禁通过不消耗 attempts')
    assert.equal(settled.evidence?.exitCode, 0)
    assert.equal(settled.evidence?.timeout, undefined)
    const receipt = settled.autoReceipt as { exitCode?: number | null } | undefined
    assert.equal(receipt?.exitCode, 0, 'autoReceipt 必须记录真实门禁退出码')
  } finally {
    await green.close()
  }

  const capped = qaOpenHost()
  try {
    const counter = join(capped.home, 'qa-auto-cap.txt')
    await qaSeedHostRun(
      capped,
      qaTask(QA_HOST_RUN, 't1', qaCountCommand(counter), {
        status: 'running',
        attempts: 1,
        gateTimeouts: 2,
        gatePrevStatus: 'running',
        memberId: QA_HOST_MEMBER_ID,
      }),
    )
    capped.emitMember(QA_HOST_MEMBER_ID, 'agent/status', { agent: { id: QA_HOST_MEMBER_ID }, status: 'idle' })
    await sleep(900)
    assert.equal(qaCounter(counter), 0, 'gateTimeouts>=2 后成员 idle 不得再自动代跑门禁')
    const state = capped.store.load(QA_HOST_RUN)
    assert.ok(state !== undefined)
    const settledState = state!
    const task = settledState.plan.tasks[0]!
    assert.equal(task.status, 'running', '停止自动代跑后保持原状态等待人工')
    assert.equal(task.autoReceipt, undefined, '不得写入 autoReceipt')
    assert.equal(task.evidence, undefined, '不得伪造门禁证据')
    assert.equal(task.attempts, 1, '自动代跑被拦不得改动 attempts')
    const timeoutNotices = settledState.messages.filter(
      (message) => message.from === 'captain' && message.to === 'user' && message.body.includes('【门禁超时】'),
    )
    assert.equal(timeoutNotices.length, 1, '停止自动代跑时必须有且仅有一条用户可见的【门禁超时】提示')
    assert.match(timeoutNotices[0]!.body, /已停止自动代跑门禁/)
    assert.match(timeoutNotices[0]!.body, /人工/)
  } finally {
    await capped.close()
  }
})

test('④ 不回归：silentFinish 判定仍只针对「running 且无证据」的任务，已有超时证据的任务不算待回执', () => {
  const binding = qaBinding('run-r91-qa-silent', 't1')
  const base = qaTask('run-r91-qa-silent', 't1', 'node -e "process.exit(0)"', { status: 'running' })
  assert.equal(
    isSilentFinish({ task: base, binding, memberStopped: true }),
    true,
    '成员停掉、任务 running 且无证据时仍应识别为 silentFinish 待回执',
  )
  const timedOut: PlanTask = {
    ...base,
    evidence: { taskId: 't1', command: base.acceptance, exitCode: null, timeout: true, tail: 'timed out', artifacts: [], at: QA_T0 },
  }
  assert.equal(
    isSilentFinish({ task: timedOut, binding, memberStopped: true }),
    false,
    '已有超时门禁证据的任务不属于 silentFinish，不得被自动代跑重复触发',
  )
})

/* ───────────────────────────── ⑤ 锁与队列范围（R9） ───────────────────────────── */

test('⑤ 悬挂门禁不堵其它 run：A 悬挂时 A/B 的 action 都立即完成、B 的排队门禁能开始并结束', async () => {
  await qaWithShell(async (h) => {
    const RUN_A = 'run-r91-qa-hang-a'
    const RUN_B = 'run-r91-qa-hang-b'
    const CMD_A = 'node -e "console.log(\'qa gate a\')"'
    const CMD_B = 'node -e "console.log(\'qa gate b\')"'
    const gateA = qaDeferred<QaGateResult>()
    const gateB = qaDeferred<QaGateResult>()
    h.setScript(async (command) => (command === CMD_A ? await gateA.promise : await gateB.promise))
    h.store.save(qaRun(RUN_A, [qaTask(RUN_A, 't1', CMD_A)], [qaBinding(RUN_A, 't1')]))
    h.store.save(qaRun(RUN_B, [qaTask(RUN_B, 't1', CMD_B)], [qaBinding(RUN_B, 't1')]))

    const receiptA = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A)
    await qaWaitFor(() => h.calls.some((call) => call.command === CMD_A), 'A 的门禁应已开始')
    assert.equal(h.state(RUN_A).plan.tasks[0]?.status, 'gate')

    // 同一任务重复回执仍单飞：立即拒绝，不得第二次开跑门禁。
    const duplicate = await qaWithin(
      h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_A),
      700,
      '同一任务在途重复回执应立即拒绝',
    )
    assert.equal(duplicate.rejected?.code, 'BAD_REQUEST', '同一任务在途重复回执必须被拒')
    assert.equal(h.calls.filter((call) => call.command === CMD_A).length, 1, '单飞期间不得并发双跑同一任务门禁')

    // 同 run 的普通 action：门禁等待在锁外，message 必须立即返回。
    const msgA = await qaWithin(
      h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: 'A 门禁悬挂期间的同 run 消息' }, RUN_A),
      700,
      '同 run 的 message 被 A 的悬挂门禁堵住',
    )
    assert.equal(msgA.rejected, undefined, `同 run message 不应被拒：${JSON.stringify(msgA.rejected)}`)

    // 另一 run 的普通 action：不得被 A 的悬挂门禁堵住。
    const msgB = await qaWithin(
      h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: 'B 在 A 悬挂期间的消息' }, RUN_B),
      700,
      '另一 run 的 message 被 A 的悬挂门禁堵住',
    )
    assert.equal(msgB.rejected, undefined, `另一 run message 不应被拒：${JSON.stringify(msgB.rejected)}`)

    // 另一 run 排队的门禁：A 仍悬挂时 B 的门禁必须能开始，且 B 自己门禁等待期间 action 不被堵。
    const receiptB = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN_B)
    await qaWaitFor(() => h.calls.some((call) => call.command === CMD_B), 'A 悬挂期间 B 的排队门禁应能开始')
    const msgBDuring = await qaWithin(
      h.bridge.act(SESSION, { type: 'message', taskId: 't1', text: 'B 自己门禁等待期间的消息' }, RUN_B),
      700,
      'B 自己门禁等待期间 message 被堵',
    )
    assert.equal(msgBDuring.rejected, undefined, `B 门禁等待期间 message 不应被拒：${JSON.stringify(msgBDuring.rejected)}`)

    gateB.resolve({ code: 0, tail: 'B 门禁通过' })
    const resultB = await qaWithin(receiptB, 1_500, 'B 的门禁结果应完成')
    assert.equal(resultB.rejected, undefined, `B 的回执不应被拒：${JSON.stringify(resultB.rejected)}`)
    assert.equal(h.state(RUN_B).plan.tasks[0]?.status, 'done', 'B 门禁通过后应完成')
    assert.equal(h.state(RUN_A).plan.tasks[0]?.status, 'gate', 'A 仍悬挂时应保持 gate，不受 B 结果影响')

    gateA.resolve({ code: 0, tail: 'A 门禁通过' })
    const resultA = await qaWithin(receiptA, 1_500, 'A 的门禁结束后回执应完成')
    assert.equal(resultA.rejected, undefined, `A 的回执不应被拒：${JSON.stringify(resultA.rejected)}`)
    const finalA = h.state(RUN_A)
    assert.equal(finalA.plan.tasks[0]?.status, 'done', 'A 门禁通过后应完成')
    assert.ok(
      finalA.messages.some((message) => message.body === 'A 门禁悬挂期间的同 run 消息'),
      'A 门禁结束后的落盘不得覆盖等待期间的新消息（旧结果覆盖新状态）',
    )
  })
})

test('⑤ 同一 run 的两条门禁仍 FIFO 串行：第一条未结束前第二条不得并发开跑', async () => {
  await qaWithShell(async (h) => {
    const RUN = 'run-r91-qa-fifo'
    const CMD_1 = 'node -e "console.log(\'qa fifo first\')"'
    const CMD_2 = 'node -e "console.log(\'qa fifo second\')"'
    const gate1 = qaDeferred<QaGateResult>()
    const gate2 = qaDeferred<QaGateResult>()
    h.setScript(async (command) => (command === CMD_1 ? await gate1.promise : await gate2.promise))
    h.store.save(
      qaRun(RUN, [qaTask(RUN, 't1', CMD_1), qaTask(RUN, 't2', CMD_2)], [qaBinding(RUN, 't1'), qaBinding(RUN, 't2')]),
    )

    const firstReceipt = h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    await qaWaitFor(() => h.calls.some((call) => call.command === CMD_1), '第一条门禁应已开始')
    const secondReceipt = h.bridge.act(SESSION, { type: 'receipt', taskId: 't2' }, RUN)
    await sleep(140)
    assert.equal(
      h.calls.some((call) => call.command === CMD_2),
      false,
      '同一 run 第一条门禁未结束时，第二条门禁不得并发开跑',
    )
    gate1.resolve({ code: 0, tail: '第一条通过' })
    await qaWaitFor(() => h.calls.some((call) => call.command === CMD_2), '第一条结束后第二条应开跑')
    gate2.resolve({ code: 0, tail: '第二条通过' })

    const [r1, r2] = await Promise.all([
      qaWithin(firstReceipt, 1_500, '第一条门禁回执应完成'),
      qaWithin(secondReceipt, 1_500, '第二条门禁回执应完成'),
    ])
    assert.equal(r1.rejected, undefined, `第一条回执不应被拒：${JSON.stringify(r1.rejected)}`)
    assert.equal(r2.rejected, undefined, `第二条回执不应被拒：${JSON.stringify(r2.rejected)}`)
    const final = h.state(RUN)
    assert.deepEqual(
      final.plan.tasks.map((task) => [task.id, task.status]),
      [
        ['t1', 'done'],
        ['t2', 'done'],
      ],
      '同一 run 两条门禁应依次通过并各自 done',
    )
    assert.ok(final.plan.tasks.every((task) => task.attempts === 0), '门禁通过不得消耗 attempts')
  })
})
