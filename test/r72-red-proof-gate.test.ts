/**
 * r72 反假绿门禁 3/4：bridge 门禁前置落盘与红证拒绝文案（01-design.md §5.2）。
 *
 * 断言口径：
 * - 有效红证在 gate 中间态 saveState 即已落盘（归一化后）；无效/缺失/exit 0 不写、不覆盖已有合法红证；
 * - 悬空 gate 兜底（watcher 直接 applyReceipt 不带 redProof）与 reviewTask pass 凭已存 task.redProof 收口；
 * - applyReceipt 因红证拒绝转 rework 时，notices 与发给成员的返工消息说红证原因，不再出现「门禁通过」/
 *   「门禁未通过（退出码 0）」等误导文案；
 * - 未标 requireRedProof 的任务 notices 与成员消息逐字不变。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type {
  GateEvidence,
  MemberBinding,
  Plan,
  PlanTask,
  RedProofEvidence,
} from '../src/shared/types.ts'
import { createBridge, type Bridge, type BridgeDeps } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { applyReceipt as applyReceiptReal } from '../src/host/team/dispatch.ts'
import { advanceStuckGates } from '../src/host/team/watcher.ts'
import { normalizeRedProof, redProofRejectText } from '../src/shared/red-proof.ts'

const NOW = 1_700_000_000_000
const SESSION = 'sess-r72-gate'
const RUN_ID = 'run-r72-gate'
const RED_REWORK_SUFFIX = '请补齐红证后重新回执（不要重跑门禁前就删掉失败证据）。'

interface Sent {
  memberId: string
  text: string
}

interface Harness {
  dir: string
  store: RunsStore
  bridge: Bridge
  calls: { sent: Sent[]; dispatch: number }
}

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return { id, title: `任务 ${id}`, roleId: 'dev', dependsOn: [], acceptance: 'exit 0', status: 'pending', ...over }
}

function planOf(over: Partial<Plan> = {}): Plan {
  return { runId: RUN_ID, sessionId: SESSION, createdAt: NOW, status: 'draft', tasks: [taskOf('t1')], maxConcurrent: 3, ...over }
}

function stateOf(over: Partial<RunState> = {}): RunState {
  return { version: RUN_STATE_VERSION, plan: planOf(), plannedAt: NOW, messages: [], bindings: [], routeAudits: [], ...over }
}

function bindingOf(over: Partial<MemberBinding> = {}): MemberBinding {
  return { taskId: 't1', roleId: 'dev', memberId: 'member-1', name: '开发-1', spawnedAt: NOW + 1000, ...over }
}

function proofOf(over: Partial<RedProofEvidence> = {}): RedProofEvidence {
  return {
    command: 'node --test test/new-feature.test.ts',
    exitCode: 1,
    tail: 'not ok 1 - expected green',
    at: NOW - 1000,
    ...over,
  }
}

function evidenceOf(taskId: string, over: Partial<GateEvidence> = {}): GateEvidence {
  return { taskId, command: 'exit 0', exitCode: 0, tail: 'ok', artifacts: [], at: NOW, ...over }
}

function taskById(state: RunState, id: string): PlanTask {
  const task = state.plan.tasks.find((item) => item.id === id)
  assert.ok(task, `任务 ${id} 应当还在`)
  return task
}

function setup(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r72-gate-'))
  const store = new RunsStore(join(dir, 'runs'))
  const skillsDir = join(dir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  const roles = createRoleRepo({ dir: join(dir, 'roles'), skillsDir, now: () => NOW })
  roles.seed()
  roles.save({ id: 'dev', name: '开发', duty: '实现', skillIds: [], builtin: false, updatedAt: NOW })
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const calls: { sent: Sent[]; dispatch: number } = { sent: [], dispatch: 0 }
  const deps: BridgeDeps = {
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => {
      calls.dispatch += 1
      return { started: [], skipped: [], errors: [] }
    },
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: false }),
    applyReceipt: applyReceiptReal,
    sendMessage: async (memberId, text) => {
      calls.sent.push({ memberId, text })
      return { ok: true }
    },
    gate: { cwd: dir, artifactsDir },
    now: () => NOW,
  }
  return { dir, store, bridge: createBridge(deps), calls }
}

async function prepare(t: TestContext, tasks: PlanTask[], bindings: MemberBinding[] = [bindingOf()]): Promise<Harness> {
  const h = setup()
  t.after(() => rmSync(h.dir, { recursive: true, force: true }))
  const toggle = await h.bridge.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(toggle.rejected, undefined, '启用动作不应被拒')
  h.store.save(stateOf({ plan: planOf({ status: 'dispatching', tasks }), bindings }))
  return h
}

/** 记录每次「任务处于 gate 态」的 saveState 入参（写盘前快照，验证门禁前置落盘）。 */
function captureGateSaves(h: Harness): RunState[] {
  const captured: RunState[] = []
  const original = h.store.save.bind(h.store)
  h.store.save = (state, options) => {
    if (state.plan.tasks.some((task) => task.status === 'gate')) captured.push(structuredClone(state))
    original(state, options)
  }
  return captured
}

test('r72 门禁前置落盘：有效红证在 gate 中间态即写入（归一化），最终 done 保留', async (t) => {
  const h = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0', requireRedProof: true }),
  ])
  const gateSaves = captureGateSaves(h)
  const raw: RedProofEvidence = {
    command: '  node --test test/new-feature.test.ts  ',
    exitCode: 1.9,
    tail: '  not ok 1 - expected green  ',
    at: NOW - 1000.7,
  }
  const expected: RedProofEvidence = {
    command: 'node --test test/new-feature.test.ts',
    exitCode: 1,
    tail: 'not ok 1 - expected green',
    at: Math.trunc(NOW - 1000.7),
  }
  assert.deepEqual(normalizeRedProof(raw), expected, '夹具必须真的发生归一化')

  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1', redProof: raw })
  assert.equal(result.rejected, undefined)
  assert.ok(gateSaves.length >= 1, '门禁执行前必须 saveState 一次 gate 中间态')
  const gateTask = taskById(gateSaves[0]!, 't1')
  assert.equal(gateTask.status, 'gate')
  assert.deepEqual(gateTask.redProof, expected, 'gate 态落盘的必须是归一化后的红证')

  const finalTask = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(finalTask.status, 'done')
  assert.deepEqual(finalTask.redProof, expected)
  assert.equal(h.calls.sent.length, 0)
})

test('r72 门禁前置落盘：缺失/exit 0 不写 redProof，无效提交不覆盖已有合法红证', async (t) => {
  const scenarios: Array<{
    name: string
    existing?: RedProofEvidence
    submitted?: RedProofEvidence
    expectStored?: RedProofEvidence
    expectStatus: string
  }> = [
    { name: '缺失', expectStatus: 'rework' },
    { name: 'exit 0', submitted: proofOf({ exitCode: 0 }), expectStatus: 'rework' },
    {
      name: '无效不覆盖已有合法红证',
      existing: proofOf({ command: 'node --test old.test.ts', exitCode: 2, tail: 'old red' }),
      submitted: proofOf({ exitCode: 0 }),
      expectStored: proofOf({ command: 'node --test old.test.ts', exitCode: 2, tail: 'old red' }),
      expectStatus: 'rework',
    },
  ]

  for (const scenario of scenarios) {
    const h = await prepare(t, [
      taskOf('t1', {
        status: 'running',
        memberId: 'member-1',
        acceptance: 'exit 0',
        requireRedProof: true,
        ...(scenario.existing !== undefined ? { redProof: scenario.existing } : {}),
      }),
    ])
    const gateSaves = captureGateSaves(h)
    const result = await h.bridge.act(SESSION, {
      type: 'receipt',
      taskId: 't1',
      ...(scenario.submitted !== undefined ? { redProof: scenario.submitted } : {}),
    })
    assert.equal(result.rejected, undefined, scenario.name)
    assert.ok(gateSaves.length >= 1, `${scenario.name}：必须观测到 gate 中间态`)
    const gateTask = taskById(gateSaves[0]!, 't1')
    if (scenario.expectStored === undefined && scenario.existing === undefined) {
      assert.equal(gateTask.redProof, undefined, `${scenario.name}：gate 态不得写 redProof`)
      assert.equal('redProof' in gateTask, false, `${scenario.name}：gate 态不应凭空长出 redProof 字段`)
    } else {
      assert.deepEqual(gateTask.redProof, scenario.expectStored ?? scenario.existing, `${scenario.name}：gate 态不得覆盖已有合法红证`)
    }
    const finalTask = taskById(h.store.load(RUN_ID)!, 't1')
    assert.equal(finalTask.status, scenario.expectStatus, scenario.name)
    assert.deepEqual(finalTask.redProof, scenario.expectStored ?? scenario.existing, `${scenario.name}：最终 task.redProof`)
  }
})

test('r72 缺失红证但任务已有合法红证：gate 态保留，回执凭 task.redProof 收口 done', async (t) => {
  const stored = proofOf({ command: 'node --test stored.test.ts', exitCode: 2, tail: 'stored red' })
  const h = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0', requireRedProof: true, redProof: stored }),
  ])
  const gateSaves = captureGateSaves(h)
  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' })
  assert.equal(result.rejected, undefined)
  assert.deepEqual(taskById(gateSaves[0]!, 't1').redProof, stored, '缺失提交不得清掉已有合法红证')
  const finalTask = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(finalTask.status, 'done', '未提交 redProof 时 applyReceipt 回退 task.redProof')
  assert.deepEqual(finalTask.redProof, stored)
  assert.equal(h.calls.sent.length, 0)
})

test('r72 悬空 gate 兜底：watcher 不带 redProof 调 applyReceipt 也凭已存 task.redProof 收口 done', () => {
  const task = taskOf('t1', {
    status: 'gate',
    memberId: 'member-1',
    requireRedProof: true,
    redProof: proofOf(),
    evidence: evidenceOf('t1'),
  })
  const state = stateOf({ plan: planOf({ status: 'dispatching', tasks: [task] }), bindings: [bindingOf()] })
  const advanced = advanceStuckGates(state, { now: NOW, reviewPolicy: 'off', maxAttempts: 3 })
  assert.deepEqual(advanced.healedTaskIds, ['t1'])
  assert.deepEqual(advanced.reworkTaskIds, [])
  const healed = taskById(advanced.state, 't1')
  assert.equal(healed.status, 'done', '有已存红证时悬空 gate 必须正常收口')
  assert.deepEqual(healed.redProof, proofOf())

  // 反向对照：同一悬空 gate 没有已存红证时只能转 rework（证明上面的 done 确实靠 task.redProof）。
  const { redProof: _omit, ...bare } = task
  const bareState = stateOf({ plan: planOf({ status: 'dispatching', tasks: [bare] }), bindings: [bindingOf()] })
  const denied = advanceStuckGates(bareState, { now: NOW, reviewPolicy: 'off', maxAttempts: 3 })
  assert.equal(taskById(denied.state, 't1').status, 'rework')
  assert.deepEqual(denied.reworkTaskIds, ['t1'])
})

test('r72 红证被拒：gate exit 0 但缺红证 → rework，通知与成员消息给红证原因而非门禁文案', async (t) => {
  const h = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0', requireRedProof: true }),
  ])
  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' })
  assert.equal(result.rejected, undefined)
  const task = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(task.status, 'rework')
  assert.equal(task.attempts, 1)
  assert.equal(task.evidence?.exitCode, 0, '门禁本身确实通过了')
  assert.equal(task.redProof, undefined)

  const reason = redProofRejectText('missing', 't1')
  const notice = (result.notices ?? []).join('\n')
  assert.match(notice, /先红证明未通过/)
  assert.ok(notice.includes(reason), `notices 必须含红证原因，实际：${notice}`)
  assert.ok(!notice.includes('门禁通过'), '不得再说门禁通过')
  assert.ok(!notice.includes('门禁未通过（退出码 0'), '不得说门禁未通过（退出码 0）')

  assert.equal(h.calls.sent.length, 1)
  assert.equal(h.calls.sent[0]!.memberId, 'member-1')
  assert.equal(h.calls.sent[0]!.text, `先红证明未通过：${reason}\n${RED_REWORK_SUFFIX}`)
})

test('r72 红证被拒：gate exit 0 且红证 exit 0 → rework，通知与成员消息给红证原因而非门禁文案', async (t) => {
  const h = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0', requireRedProof: true }),
  ])
  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1', redProof: proofOf({ exitCode: 0 }) })
  assert.equal(result.rejected, undefined)
  const task = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(task.status, 'rework')
  assert.equal(task.attempts, 1)
  assert.equal(task.evidence?.exitCode, 0)
  assert.equal(task.redProof, undefined, 'exit 0 不是红证，不得落盘')

  const reason = redProofRejectText('bad-exit-code', 't1')
  const notice = (result.notices ?? []).join('\n')
  assert.match(notice, /先红证明未通过/)
  assert.ok(notice.includes(reason), `notices 必须含红证原因，实际：${notice}`)
  assert.ok(!notice.includes('门禁通过'))
  assert.ok(!notice.includes('门禁未通过（退出码 0'))
  assert.equal(h.calls.sent.length, 1)
  assert.equal(h.calls.sent[0]!.text, `先红证明未通过：${reason}\n${RED_REWORK_SUFFIX}`)
})

test('r72 红证被拒：原终判 review 也被打回 rework，不误报转待验收、不触发验收召集', async (t) => {
  const h = await prepare(t, [
    taskOf('t1', {
      status: 'running',
      memberId: 'member-1',
      acceptance: 'exit 0',
      requireRedProof: true,
      writeScopes: ['src/host/bridge.ts'],
    }),
  ])
  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1' })
  assert.equal(result.rejected, undefined)
  const task = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(task.status, 'rework', 'applyReceipt 的判定才是真实状态')
  assert.equal(task.attempts, 1)
  assert.equal(task.review, undefined, '被拒回执不得留下 review 字段')

  const reason = redProofRejectText('missing', 't1')
  const notice = (result.notices ?? []).join('\n')
  assert.match(notice, /先红证明未通过/)
  assert.ok(notice.includes(reason))
  assert.ok(!notice.includes('转待验收'), '不得误报转待验收')
  assert.ok(!notice.includes('门禁通过'))
  assert.equal(h.calls.dispatch, 0, '真实状态是 rework，不得触发 review 的自动验收召集')
  assert.equal(h.calls.sent.length, 1)
  assert.equal(h.calls.sent[0]!.text, `先红证明未通过：${reason}\n${RED_REWORK_SUFFIX}`)
})

test('r72 review→done 人工验收通过：不带 redProof 的回退凭已存 task.redProof 收口并保留', async (t) => {
  const stored = proofOf({ command: 'node --test reviewed.test.ts', exitCode: 2, tail: 'reviewed red' })
  const h = await prepare(t, [
    taskOf('t1', {
      status: 'review',
      memberId: 'member-1',
      requireRedProof: true,
      redProof: stored,
      evidence: evidenceOf('t1'),
    }),
  ])
  const result = await h.bridge.act(SESSION, { type: 'reviewTask', taskId: 't1', verdict: 'pass', reasons: ['人工复核通过'] })
  assert.equal(result.rejected, undefined)
  const task = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(task.status, 'done')
  assert.deepEqual(task.redProof, stored, 'review→done 不得清除已存红证')
  assert.match((result.notices ?? []).join('\n'), /验收通过/)
})

test('r72 未标 requireRedProof：notices 与成员返工消息逐字不变', async (t) => {
  const passed = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0' }),
  ])
  const passResult = await passed.bridge.act(SESSION, { type: 'receipt', taskId: 't1' })
  assert.equal(passResult.rejected, undefined)
  assert.deepEqual(passResult.notices, ['门禁通过（退出码 0）：t1 已完成'])
  assert.equal(taskById(passed.store.load(RUN_ID)!, 't1').status, 'done')
  assert.equal(passed.calls.sent.length, 0)

  const failed = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'echo boom && exit 3' }),
  ])
  const failResult = await failed.bridge.act(SESSION, { type: 'receipt', taskId: 't1' })
  assert.equal(failResult.rejected, undefined)
  assert.deepEqual(failResult.notices, ['门禁未通过（退出码 3）：t1 转返工'])
  const failTask = taskById(failed.store.load(RUN_ID)!, 't1')
  assert.equal(failTask.status, 'rework')
  assert.equal(failed.calls.sent.length, 1)
  assert.equal(failed.calls.sent[0]!.text, `门禁未通过（退出码 3）：请按以下证据返工\n${failTask.evidence?.tail}`)

  const invalidProof = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0' }),
  ])
  const ignored = await invalidProof.bridge.act(SESSION, {
    type: 'receipt',
    taskId: 't1',
    redProof: proofOf({ exitCode: 0 }),
  })
  assert.equal(ignored.rejected, undefined)
  assert.deepEqual(ignored.notices, ['门禁通过（退出码 0）：t1 已完成'])
  assert.equal(taskById(invalidProof.store.load(RUN_ID)!, 't1').status, 'done')
  assert.equal(taskById(invalidProof.store.load(RUN_ID)!, 't1').redProof, undefined)
  assert.equal(invalidProof.calls.sent.length, 0)
})

test('r72 未标 requireRedProof 但提交有效红证：落盘归一值，notices 仍逐字不变', async (t) => {
  const h = await prepare(t, [
    taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0' }),
  ])
  const gateSaves = captureGateSaves(h)
  const raw = proofOf({ command: '  node --test extra.test.ts  ', exitCode: 2.7, tail: '  extra red  ', at: NOW - 10.9 })
  const result = await h.bridge.act(SESSION, { type: 'receipt', taskId: 't1', redProof: raw })
  assert.equal(result.rejected, undefined)
  assert.deepEqual(result.notices, ['门禁通过（退出码 0）：t1 已完成'])
  const expected = normalizeRedProof(raw)
  assert.deepEqual(taskById(gateSaves[0]!, 't1').redProof, expected)
  const task = taskById(h.store.load(RUN_ID)!, 't1')
  assert.equal(task.status, 'done')
  assert.deepEqual(task.redProof, expected)
  assert.equal(h.calls.sent.length, 0)
})
