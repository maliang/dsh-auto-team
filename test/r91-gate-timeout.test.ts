/**
 * r91-t5：门禁超时判定（verdict 唯一真值）+ bridge 超时不判 rework。
 *
 * 覆盖：
 *  - R3 超时（exitCode null + timedOut/timeout 标记）不消耗 attempts、不转 rework；退回可重跑、冷却、升级超时、用尽转人工；
 *  - R4 真实非 0 仍走 rework 且 attempts+1（反回归）；
 *  - R6 exitCode null 且无 timeout 标记的未知证据：不判失败/不伪造 done，宽限期后必须有可见告警（幂等）。
 *
 * 固定时钟、临时目录、无网络；injected GateExec 不真正 spawn。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { applyReceipt, stuckGateOf, withGateUnknownAlert } from '../src/host/team/dispatch.ts'
import {
  escalatedGateTimeoutMsOf,
  gateTimeoutStreakExhausted,
  gateVerdictOf,
} from '../src/host/gate/verdict.ts'
import type { GateEvidence, MemberBinding, PlanTask } from '../src/shared/types.ts'

const NOW = 1_900_000_000_000
const RUN = 'run-r91-t5'
const SESSION = 'sess-r91-t5'
const BASE_TIMEOUT_MS = 300_000
const COOLDOWN_MS = 30_000
const GRACE_MS = 30_000

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface GateCall {
  command: string
  timeoutMs: number
}

interface Harness {
  dir: string
  store: RunsStore
  bridge: ReturnType<typeof createBridge>
  gateCalls: GateCall[]
  sent: Array<{ memberId: string; text: string }>
  clock: { now: number }
  setExec(exec: () => Promise<{ code: number | null; tail: string; timedOut?: boolean }>): void
  state(): RunState
}

function evidenceOf(exitCode: number | null, taskId = 't1', over: Partial<GateEvidence> = {}): GateEvidence {
  return { taskId, command: 'pnpm typecheck', exitCode, tail: 'evidence tail', artifacts: [], at: NOW - 1_000, ...over }
}

function makeHarness(options: { gateTimeoutMs?: number } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-t5-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
  roles.seed()
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const clock = { now: NOW }
  const gateCalls: GateCall[] = []
  const sent: Array<{ memberId: string; text: string }> = []
  let exec = async (): Promise<{ code: number | null; tail: string; timedOut?: boolean }> => ({
    code: 0,
    tail: 'ok',
  })

  const task: PlanTask = {
    id: 't1',
    title: 'r91 门禁任务 t1',
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'running',
    attempts: 0,
    gatePrevStatus: 'running',
    memberId: 'm-t1',
  }
  const downstream: PlanTask = {
    id: 't2',
    title: '下游 t2',
    roleId: 'dev',
    dependsOn: ['t1'],
    acceptance: 'true',
    status: 'blocked',
  }
  const binding: MemberBinding = {
    taskId: 't1',
    roleId: 'dev',
    memberId: 'm-t1',
    name: 'dev-t1',
    spawnedAt: NOW - 10_000,
  }
  store.save({
    version: RUN_STATE_VERSION,
    plan: {
      runId: RUN,
      sessionId: SESSION,
      createdAt: NOW - 10_000,
      status: 'dispatching',
      tasks: [task, downstream],
      maxConcurrent: 2,
    },
    plannedAt: NOW - 10_000,
    messages: [],
    bindings: [binding],
    routeAudits: [],
    progress: {},
    taskTimes: { t1: { startedAt: NOW - 5_000 } },
  })

  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt,
    sendMessage: async (memberId, text) => {
      sent.push({ memberId, text })
      return { ok: true }
    },
    gate: {
      cwd: dir,
      artifactsDir,
      ...(options.gateTimeoutMs === undefined ? {} : { timeoutMs: options.gateTimeoutMs }),
      exec: async (command, opts) => {
        gateCalls.push({ command, timeoutMs: opts.timeoutMs })
        return await exec()
      },
    },
    now: () => clock.now,
  })
  bridge.setEnabled(SESSION, true)

  return {
    dir,
    store,
    bridge,
    gateCalls,
    sent,
    clock,
    setExec(next) {
      exec = next
    },
    state() {
      const loaded = store.load(RUN)
      assert.ok(loaded, 'run 状态必须已落盘')
      return loaded
    },
  }
}

async function withHarness(run: (h: Harness) => Promise<void>, options: { gateTimeoutMs?: number } = {}): Promise<void> {
  const h = makeHarness(options)
  try {
    await run(h)
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
}

function taskOf(state: RunState, id = 't1'): PlanTask {
  const task = state.plan.tasks.find((item) => item.id === id)
  assert.ok(task, `任务 ${id} 必须存在`)
  return task
}

function allBodies(state: RunState): string[] {
  return state.messages.map((message) => message.body)
}

test('verdict 唯一判定表与超时升级：0/非0/null+timeout/null无标记/非法值，封顶且不改默认', () => {
  assert.equal(gateVerdictOf(evidenceOf(0)), 'complete')
  assert.equal(gateVerdictOf(evidenceOf(2)), 'fail')
  assert.equal(gateVerdictOf(evidenceOf(-1)), 'fail')
  assert.equal(gateVerdictOf(evidenceOf(null, 't1', { timeout: true })), 'retry')
  assert.equal(gateVerdictOf(evidenceOf(null)), 'unknown')
  assert.equal(gateVerdictOf(undefined), 'unknown')
  assert.equal(gateVerdictOf(null), 'unknown')
  assert.equal(gateVerdictOf({ ...evidenceOf(0), exitCode: Number.NaN }), 'unknown')

  // stuckGateOf 保持导出与旧语义（complete/fail），但底层判据来自 verdict.ts：
  // null+timeout 是 retry → stuckGateOf 返回 undefined（不能当 failure 自动返工）。
  const gateTask = (evidence: GateEvidence | undefined): PlanTask => ({
    id: 't1',
    title: 't1',
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'true',
    status: 'gate',
    evidence,
  })
  assert.equal(stuckGateOf(gateTask(evidenceOf(0))), 'complete')
  assert.equal(stuckGateOf(gateTask(evidenceOf(2))), 'fail')
  assert.equal(stuckGateOf(gateTask(evidenceOf(null, 't1', { timeout: true }))), undefined)
  assert.equal(stuckGateOf(gateTask(evidenceOf(null))), undefined)
  assert.equal(stuckGateOf({ ...gateTask(evidenceOf(0)), status: 'running' }), undefined)

  // 升级：默认基数 300000 → 600000 封顶（[1000,600000] 可配域不变）。
  assert.equal(escalatedGateTimeoutMsOf(BASE_TIMEOUT_MS, 0), BASE_TIMEOUT_MS)
  assert.equal(escalatedGateTimeoutMsOf(BASE_TIMEOUT_MS, 1), 600_000)
  assert.equal(escalatedGateTimeoutMsOf(BASE_TIMEOUT_MS, 2), 600_000)
  assert.equal(escalatedGateTimeoutMsOf(180_000, 1), 360_000)
  assert.equal(escalatedGateTimeoutMsOf(180_000, 0), 180_000, '用户 settings 180000 不得被改写')
  assert.equal(escalatedGateTimeoutMsOf(1, 0), 1_000, '下限 1000')
  assert.equal(escalatedGateTimeoutMsOf(undefined, 0), BASE_TIMEOUT_MS, '缺省仍为 GATE_TIMEOUT_MS=300000')
  assert.equal(escalatedGateTimeoutMsOf(500_000, 1), 600_000, '封顶 600000')
  assert.equal(gateTimeoutStreakExhausted(0), false)
  assert.equal(gateTimeoutStreakExhausted(1), false)
  assert.equal(gateTimeoutStreakExhausted(2), true)
})

test('R3 超时（timedOut）不消耗 attempts、不转 rework：退回可重跑、冷却、超时升级、用尽转人工并有可见提示', async () => {
  await withHarness(async (h) => {
    h.setExec(async () => ({ code: null, tail: 'killed by timeout', timedOut: true }))

    const first = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(first.rejected, undefined, `超时回执应被受理，不得拒绝：${JSON.stringify(first.rejected)}`)
    assert.equal(h.gateCalls.length, 1)
    assert.equal(h.gateCalls[0].timeoutMs, BASE_TIMEOUT_MS, '首次使用 settings 基数超时')

    const afterFirst = h.state()
    const t1 = taskOf(afterFirst)
    assert.equal(t1.status, 'running', '超时必须退回进入 gate 前的 running 状态，不得转 rework/failed')
    assert.equal(t1.attempts, 0, '超时绝不消耗 attempts')
    assert.equal(t1.gateTimeouts, 1, '超时只累计 gateTimeouts')
    assert.equal(t1.evidence?.exitCode, null)
    assert.equal(t1.evidence?.timeout, true, '超时证据必须带 timeout 标记')
    assert.equal(t1.gateRetryAt, NOW + COOLDOWN_MS, '退回后写冷却时刻')
    assert.equal(t1.gateAttemptAt, undefined, '本次门禁尝试收口后清 gateAttemptAt')
    assert.equal(t1.gatePrevStatus, undefined, '本次门禁尝试收口后清 gatePrevStatus')
    assert.equal(taskOf(afterFirst, 't2').status, 'blocked', '超时不是 done，不得解锁下游')

    const timeoutMsgs = afterFirst.messages.filter((message) => message.body.includes('【门禁超时】'))
    assert.equal(timeoutMsgs.length, 1, '每次超时恰好一条可见的【门禁超时】活动')
    assert.equal(timeoutMsgs[0].from, 'captain')
    assert.equal(timeoutMsgs[0].to, 'user')
    assert.equal(timeoutMsgs[0].messageId, `gate-timeout:t1:${NOW}`, '幂等键 gate-timeout:<taskId>:<attemptAt>')
    assert.match(timeoutMsgs[0].body, /不是断言失败/)
    assert.ok(
      !allBodies(afterFirst).some((body) => body.includes('返工第')),
      '超时链路不得出现「返工第」文案',
    )
    assert.ok(
      !(first.notices ?? []).some((notice) => notice.includes('返工第')),
      '超时回执提示不得出现「返工第」文案',
    )
    assert.ok(
      (first.notices ?? []).some((notice) => notice.includes('门禁超时') && notice.includes('不消耗返工次数')),
      '须给用户可见的超时说明',
    )
    assert.equal(h.sent.length, 1, '超时须通知绑定的成员重跑（不是「按证据返工」）')
    assert.match(h.sent[0].text, /不是断言失败/)
    assert.ok(!h.sent[0].text.includes('返工第'))
    assert.ok(!h.sent[0].text.includes('请按以下证据返工'))

    // 冷却期内再次回执：不重跑门禁、不改任何次数，但给出可见提示。
    const cooldown = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(cooldown.rejected, undefined)
    assert.equal(h.gateCalls.length, 1, '冷却期内不得重跑门禁')
    assert.ok(
      (cooldown.notices ?? []).some((notice) => notice.includes('门禁超时冷却中')),
      '冷却必须可见提示，不能静默',
    )
    assert.equal(taskOf(h.state()).gateTimeouts, 1)
    assert.equal(taskOf(h.state()).attempts, 0)

    // 冷却结束：超时升级（300000 → 600000 封顶），第二次超时用尽 → 明确 failed/待人工，attempts 仍为 0。
    h.clock.now = NOW + COOLDOWN_MS + 1
    const second = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(second.rejected, undefined)
    assert.equal(h.gateCalls.length, 2)
    assert.equal(h.gateCalls[1].timeoutMs, 600_000, '第二次门禁超时必须升级到封顶 600000')

    const afterSecond = h.state()
    const exhaustedTask = taskOf(afterSecond)
    assert.equal(exhaustedTask.status, 'failed', '连续超时用尽必须落到明确 failed/待人工，不得静默卡 gate')
    assert.equal(exhaustedTask.attempts, 0, '超时用尽也绝不消耗 attempts')
    assert.equal(exhaustedTask.gateTimeouts, 2)
    assert.equal(exhaustedTask.gateRetryAt, undefined, '用尽后不再写冷却/自动重跑')
    assert.equal(exhaustedTask.evidence?.timeout, true)
    assert.equal(exhaustedTask.evidence?.exitCode, null)
    assert.equal(afterSecond.taskTimes?.t1?.endedAt, h.clock.now, 'failed 终态必须记录结束时刻')
    assert.equal(taskOf(afterSecond, 't2').status, 'blocked', '超时转人工不解锁下游')

    const timeoutMsgs2 = afterSecond.messages.filter((message) => message.body.includes('【门禁超时】'))
    assert.equal(timeoutMsgs2.length, 2, '第二次超时再写一条可见【门禁超时】活动')
    assert.match(timeoutMsgs2[1].body, /转人工/)
    assert.ok(
      !allBodies(afterSecond).some((body) => body.includes('返工第')),
      '连续超时链路也不得出现「返工第」文案',
    )
    assert.ok(
      (second.notices ?? []).some((notice) => notice.includes('转人工')),
      '用尽后必须给用户可见的转人工提示',
    )
    assert.ok(!(second.notices ?? []).some((notice) => notice.includes('返工第')))
  })
})

test('R4 真实非 0 退出码仍走 rework 并消耗 attempts（反回归）', async () => {
  await withHarness(async (h) => {
    h.setExec(async () => ({ code: 2, tail: 'assert failed: expected 0' }))

    const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(result.rejected, undefined)

    const state = h.state()
    const t1 = taskOf(state)
    assert.equal(t1.status, 'rework', '真实非 0 必须继续转返工')
    assert.equal(t1.attempts, 1, '真实非 0 必须 try attempts+1')
    assert.equal(t1.evidence?.exitCode, 2)
    assert.equal(t1.evidence?.timeout, undefined, '真实非 0 不得带超时标记')
    assert.equal(t1.gateTimeouts, undefined, '真实非 0 不计入 gateTimeouts')
    assert.equal(t1.gateRetryAt, undefined, '真实非 0 不走超时冷却')

    assert.ok(
      allBodies(state).some((body) => body.includes('返工第 1/3 次')),
      '返工账本保留既有「返工第 N 次」文案',
    )
    assert.ok(
      !allBodies(state).some((body) => body.includes('【门禁超时】')),
      '真实非 0 不得被误标为超时',
    )
    assert.equal(h.sent.length, 1, '返工须通知成员按证据修改')
    assert.match(h.sent[0].text, /请按以下证据返工/)
    assert.match(h.sent[0].text, /assert failed/)
    assert.ok(!h.sent[0].text.includes('不是断言失败'))
  })
})

test('R6 exit null 且无 timeout 标记：保持 gate 不判失败；宽限期后恰好一条可见【门禁未知】告警且幂等', async () => {
  await withHarness(async (h) => {
    h.setExec(async () => ({ code: null, tail: 'killed by signal 9 (no timeout marker)' }))

    const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(result.rejected, undefined)
    const afterReceipt = h.state()
    const t1 = taskOf(afterReceipt)
    assert.equal(t1.status, 'gate', '无超时标记的 null 证据 = 未知，保持 gate 待人工确认')
    assert.equal(t1.attempts, 0, '未知证据不得消耗 attempts')
    assert.equal(t1.gateTimeouts, undefined, '无 timeout 标记不得累计超时次数')
    assert.equal(t1.evidence?.exitCode, null)
    assert.equal(t1.evidence?.timeout, undefined, '证据不得被伪造 timeout 标记')
    assert.ok(
      (result.notices ?? []).some((notice) => notice.includes('门禁结果未知')),
      '回执时即给可见的「未知」提示，不冒充失败或通过',
    )
    assert.ok(
      !allBodies(afterReceipt).some((body) => body.includes('返工第')),
      '未知证据不得转返工文案',
    )
    assert.ok(
      !allBodies(afterReceipt).some((body) => body.includes('【门禁超时】')),
      '未知证据不得冒称【门禁超时】',
    )

    const attemptAt = t1.gateAttemptAt
    assert.ok(attemptAt !== undefined, '本次门禁尝试起点必须记录')
    const dueAt = attemptAt + BASE_TIMEOUT_MS + GRACE_MS

    // 宽限期内（差 1ms）不得提前告警。
    const before = withGateUnknownAlert(afterReceipt, 't1', dueAt - 1, BASE_TIMEOUT_MS)
    assert.equal(before.messages.length, afterReceipt.messages.length, '宽限期内不写告警')
    assert.equal(before, afterReceipt, '未到宽限期原样返回状态')

    // 宽限期后必须有一条可见告警（captain → user 账本），幂等键固定。
    const alerted = withGateUnknownAlert(afterReceipt, 't1', dueAt, BASE_TIMEOUT_MS)
    assert.equal(alerted.messages.length, afterReceipt.messages.length + 1, '宽限期后恰好新增一条告警')
    const alert = alerted.messages[alerted.messages.length - 1]
    assert.equal(alert.from, 'captain')
    assert.equal(alert.to, 'user')
    assert.equal(alert.taskId, 't1')
    assert.equal(alert.messageId, `gate-unknown:t1:${attemptAt}`, '幂等键 gate-unknown:<taskId>:<gateAttemptAt>')
    assert.match(alert.body, /【门禁未知】/)
    assert.match(alert.body, /人工/)
    assert.equal(taskOf(alerted).status, 'gate', '告警不得伪造 done/rework/failed 状态')
    assert.equal(taskOf(alerted).attempts, 0)
    assert.equal(taskOf(alerted).evidence?.timeout, undefined)

    // 再调一次（以及时间再晚 1 小时）仍只有一条，不刷屏。
    const again = withGateUnknownAlert(alerted, 't1', dueAt + 3_600_000, BASE_TIMEOUT_MS)
    assert.equal(again.messages.length, alerted.messages.length, '幂等：已有同键告警时零新增')
    assert.equal(again, alerted)

    // 只有 unknown 才告警：真实非 0 / 超时证据都不触发该未知告警。
    const realFail: RunState = {
      ...alerted,
      plan: { ...alerted.plan, tasks: alerted.plan.tasks.map((item) => (item.id === 't1' ? { ...item, evidence: evidenceOf(2) } : item)) },
    }
    assert.equal(withGateUnknownAlert(realFail, 't1', dueAt + 1, BASE_TIMEOUT_MS), realFail)
    const realTimeout: RunState = {
      ...alerted,
      plan: {
        ...alerted.plan,
        tasks: alerted.plan.tasks.map((item) =>
          item.id === 't1' ? { ...item, evidence: evidenceOf(null, 't1', { timeout: true }) } : item,
        ),
      },
    }
    assert.equal(withGateUnknownAlert(realTimeout, 't1', dueAt + 1, BASE_TIMEOUT_MS), realTimeout)
  })
})

const WAIT_CMD = 'node -e "setTimeout(() => {}, 5000)"'

/** 把 t1 预置成「已完成、旧验收已通过」的状态，用于 done 改验收重跑门禁。 */
function saveDoneTask(h: Harness, over: Partial<PlanTask> = {}): void {
  const state = h.state()
  h.store.save({
    ...state,
    plan: {
      ...state.plan,
      status: 'dispatching',
      tasks: state.plan.tasks.map((item) => {
        if (item.id !== 't1') return item
        const {
          gateAttemptAt: _gateAttemptAt,
          gatePrevStatus: _gatePrevStatus,
          gateRetryAt: _gateRetryAt,
          gateTimeouts: _gateTimeouts,
          ...rest
        } = item
        return {
          ...rest,
          status: 'done',
          acceptance: 'exit 0',
          attempts: 0,
          evidence: evidenceOf(0, 't1', { command: 'exit 0' }),
          ...over,
        } satisfies PlanTask
      }),
    },
  })
}

async function confirmUpdateAcceptance(
  h: Harness,
  acceptance: string,
): Promise<Awaited<ReturnType<Harness['bridge']['act']>>> {
  const first = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance }, RUN)
  assert.equal(
    first.rejected?.code,
    'CONFIRM_REQUIRED',
    `done 改验收必须要求确认，实际：${JSON.stringify(first.rejected)}`,
  )
  const pendingId = first.pendingId
  assert.ok(pendingId, 'CONFIRM_REQUIRED 必须带 pendingId')
  return await h.bridge.act(SESSION, { type: 'confirmPending', pendingId }, RUN)
}

test('r91-t8 done 改验收重跑门禁超时：不消耗 attempts、保持可重跑、冷却写幂等【门禁超时】提示，冷却后可重跑通过', async () => {
  await withHarness(
    async (h) => {
      saveDoneTask(h)
      const started = Date.now()
      const result = await confirmUpdateAcceptance(h, WAIT_CMD)
      const elapsed = Date.now() - started
      assert.equal(result.rejected, undefined, `超时结果应被受理而非报错：${JSON.stringify(result.rejected)}`)
      assert.ok(elapsed < 3_000, `重跑门禁超时应有界返回（实际 ${elapsed}ms）`)

      const state = h.state()
      const t1 = taskOf(state)
      assert.equal(t1.status, 'done', 'done 改验收超时不得判 rework/failed，保留 done 等冷却后重跑')
      assert.equal(t1.attempts, 0, '超时不得消耗 attempts')
      assert.equal(t1.acceptance, WAIT_CMD, '超时前也应把本次新验收按最新状态落盘')
      assert.equal(t1.gateTimeouts, 1, '超时累计 gateTimeouts')
      assert.equal(t1.gateRetryAt, NOW + COOLDOWN_MS, '非用尽写 30s 冷却')
      assert.equal(t1.evidence?.exitCode, null)
      assert.equal(t1.evidence?.timeout, true)
      assert.equal(t1.evidence?.command, WAIT_CMD)

      const key = `gate-timeout:t1:${NOW}`
      const notices = state.messages.filter((message) => message.messageId === key)
      assert.equal(notices.length, 1, '每次超时写一条幂等【门禁超时】提示')
      assert.equal(notices[0].from, 'captain')
      assert.equal(notices[0].to, 'user')
      assert.equal(notices[0].taskId, 't1')
      assert.match(notices[0].body, /【门禁超时】/)
      assert.match(notices[0].body, /不消耗返工次数/)
      assert.doesNotMatch(notices[0].body, /转返工/)
      assert.ok(
        result.notices?.some((line) => /门禁超时/.test(line)),
        `本次回执通知应给出超时提示：${JSON.stringify(result.notices)}`,
      )
      assert.notEqual(t1.status, 'rework')
      assert.notEqual(t1.status, 'failed')
      assert.equal(taskOf(state, 't2').status, 'blocked', '超时不是 done，不得解锁下游')

      // 冷却期内再次改验收：拒绝且不跑门禁，也不落新验收/不涨超时计数。
      const cooling = await confirmUpdateAcceptance(h, 'exit 0')
      assert.equal(cooling.rejected?.code, 'BAD_REQUEST')
      assert.match(cooling.rejected?.message ?? '', /冷却/)
      assert.match(cooling.rejected?.message ?? '', /超时/)
      const still = taskOf(h.state())
      assert.equal(still.acceptance, WAIT_CMD, '冷却期内被拒的新验收不得落盘')
      assert.equal(still.gateTimeouts, 1)
      assert.equal(still.gateRetryAt, NOW + COOLDOWN_MS)

      // 冷却结束后可再次重跑：真实通过仍走完→done 并清除冷却。
      h.clock.now = NOW + COOLDOWN_MS
      const passed = await confirmUpdateAcceptance(h, 'exit 0')
      assert.equal(passed.rejected, undefined, `冷却后重跑应受理：${JSON.stringify(passed.rejected)}`)
      const final = taskOf(h.state())
      assert.equal(final.status, 'done')
      assert.equal(final.acceptance, 'exit 0')
      assert.equal(final.attempts, 0)
      assert.equal(final.evidence?.command, 'exit 0')
      assert.equal(final.evidence?.exitCode, 0)
      assert.equal(final.gateRetryAt, undefined, '通过后清除冷却')
      assert.equal(final.gateTimeouts, 1, '累计次数保留用于下次超时升级')
    },
    { gateTimeoutMs: 1_000 },
  )
})

test('r91-t8 done 改验收再次超时用尽 → failed 转人工并释放写域、不消耗 attempts', async () => {
  await withHarness(
    async (h) => {
      saveDoneTask(h, { gateTimeouts: 1 })
      const started = Date.now()
      const result = await confirmUpdateAcceptance(h, WAIT_CMD)
      const elapsed = Date.now() - started
      assert.equal(result.rejected, undefined, `超时结果应被受理而非报错：${JSON.stringify(result.rejected)}`)
      assert.ok(elapsed < 4_000, `升级后的超时也应有界返回（实际 ${elapsed}ms）`)

      const state = h.state()
      const t1 = taskOf(state)
      assert.equal(t1.status, 'failed', '连续超时用尽（2/2）必须落 failed 转人工，不能一直停 done/rework')
      assert.equal(t1.attempts, 0, '超时用尽转人工也不消耗 attempts')
      assert.equal(t1.gateTimeouts, 2)
      assert.equal(t1.gateRetryAt, undefined, '用尽后不再写冷却')
      assert.equal(t1.evidence?.exitCode, null)
      assert.equal(t1.evidence?.timeout, true)
      assert.equal(t1.gateAttemptAt, undefined)
      assert.equal(t1.gatePrevStatus, undefined)
      assert.equal(state.taskTimes?.t1?.endedAt, NOW, 'failed 终态记 endedAt')

      const notice = state.messages.find((message) => message.messageId === `gate-timeout:t1:${NOW}`)
      assert.ok(notice, '用尽也必须写【门禁超时】提示')
      assert.match(notice.body, /【门禁超时】/)
      assert.match(notice.body, /2\/2/)
      assert.match(notice.body, /转人工/)
      assert.match(notice.body, /未消耗返工次数（attempts 不变）/)
      assert.ok(
        result.notices?.some((line) => /转人工/.test(line) && /门禁超时/.test(line)),
        `回执通知应明确转人工：${JSON.stringify(result.notices)}`,
      )
    },
    { gateTimeoutMs: 1_000 },
  )
})

test('r91-t8 done 改验收重跑门禁期间计划被暂停：旧结果按最新状态丢弃，不覆盖新状态', async () => {
  await withHarness(
    async (h) => {
      saveDoneTask(h)
      const first = await h.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance: WAIT_CMD }, RUN)
      const pendingId = first.pendingId
      assert.ok(pendingId, 'CONFIRM_REQUIRED 必须带 pendingId')
      const pending = h.bridge.act(SESSION, { type: 'confirmPending', pendingId }, RUN)
      await delay(200)
      // 门禁在等待期间计划被暂停（直接改盘模拟外部状态推进）。
      const busy = h.state()
      h.store.save({ ...busy, plan: { ...busy.plan, status: 'paused' } })
      const result = await pending
      assert.equal(result.rejected, undefined)
      assert.ok(
        result.notices?.some((line) => /丢弃/.test(line) && /暂停|变更/.test(line)),
        `竞态丢弃须可见：${JSON.stringify(result.notices)}`,
      )
      const state = h.state()
      const t1 = taskOf(state)
      assert.equal(state.plan.status, 'paused', '不得用旧结果覆盖最新暂停状态')
      assert.equal(t1.status, 'done')
      assert.equal(t1.acceptance, 'exit 0', '被丢弃的旧结果不得把新验收落盘')
      assert.equal(t1.gateTimeouts, undefined)
      assert.equal(t1.gateRetryAt, undefined)
      assert.equal(t1.evidence?.exitCode, 0)
      assert.equal(state.messages.some((message) => message.messageId === `gate-timeout:t1:${NOW}`), false)
    },
    { gateTimeoutMs: 1_500 },
  )
})
