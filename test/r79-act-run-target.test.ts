/**
 * r79 z2（host 侧）：显式 runId 必须真正作用到目标 run。
 *
 * 覆盖：
 *  - AC-1 分类真值：18 个 run 级动作 / 8 个会话级动作 / confirm/reject 必填 runId；
 *  - AC-2 双 run 夹具（run-A 旧、run-B 新、run-X 属于别的会话）：对旧 run 的每个 run 级动作
 *    只改 run-A，run-B / run-X 一字不动；结果快照就是目标 run 的快照；
 *  - AC-3 显式 runId 不存在 / 属于别的会话 → NOT_FOUND，绝不回退到最新 run，store 全不动；
 *  - AC-4 runId 缺省仍作用最新 run（run-B）；
 *  - AC-5 pendingConfirmation 按目标 run 存/取；confirm/reject 不带 runId → BAD_REQUEST、
 *    带错 runId → NOT_FOUND；
 *  - AC-6 body.runId 与 action.runId 冲突 → BAD_REQUEST；空串/非字符串 → BAD_REQUEST；
 *  - AC-7 admissionOf / preflightGate / lockKey 按目标 run 判（旧 run 暂停不挡新 run 派发）；
 *  - AC-8 HTTP 层：POST /act 透传 body.runId、GET /snapshot?runId= 命中目标、不存在 → 404；
 *  - AC-9 RunDetailView.paused 来自 plan.status。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type {
  GateEvidence,
  MemberBinding,
  PanelAction,
  Plan,
  PlanTask,
  Role,
} from '../src/shared/types.ts'
import {
  isRunScopedAction,
  requiresExplicitRunId,
  RUN_ID_REQUIRED_TYPES,
  RUN_SCOPED_ACTION_TYPES,
  SESSION_ACTION_TYPES,
} from '../src/shared/run-scope.ts'
import { createBridge, type Bridge, type BridgeDeps, type ReceiptInput } from '../src/host/bridge.ts'
import { buildHttpRoutes } from '../src/host/http.ts'
import { registerHttpRoutes, type HostContext, type HttpRoute } from '../src/host/adapters.ts'
import { runDetailOf } from '../src/host/library.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'

const NOW = 1_700_000_000_000
const SESSION = 'sess-r79'
const OTHER_SESSION = 'sess-other'

const RUN_A = 'run-A' // 旧 run（本会话）
const RUN_B = 'run-B' // 最新 run（本会话）
const RUN_X = 'run-X' // 别的会话

interface Calls {
  dispatched: string[]
  resume: number
  receipts: Array<{ taskId: string; receipt: ReceiptInput }>
  sent: Array<{ memberId: string; text: string }>
}

interface Harness {
  dir: string
  store: RunsStore
  bridge: Bridge
  calls: Calls
}

function roleOf(id: string, name: string): Role {
  return { id, name, duty: `${name}的职责`, skillIds: [], builtin: false, updatedAt: NOW }
}

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return { id, title: `任务 ${id}`, roleId: 'dev', dependsOn: [], acceptance: 'exit 0', status: 'pending', ...over }
}

function bindingOf(over: Partial<MemberBinding> = {}): MemberBinding {
  return { taskId: 't1', roleId: 'dev', memberId: 'member-1', name: '开发-1', spawnedAt: NOW + 500, ...over }
}

function evidenceOf(command: string, exitCode: number): GateEvidence {
  return { taskId: 't1', command, exitCode, tail: '', artifacts: [], at: NOW }
}

function planOf(over: Partial<Plan> = {}): Plan {
  return {
    runId: RUN_A,
    sessionId: SESSION,
    createdAt: NOW,
    status: 'draft',
    tasks: [taskOf('t1'), taskOf('t2')],
    maxConcurrent: 3,
    ...over,
  }
}

function stateOf(over: Partial<RunState> = {}): RunState {
  return { version: RUN_STATE_VERSION, plan: planOf(), plannedAt: NOW, messages: [], bindings: [], routeAudits: [], ...over }
}

function stateA(over: Partial<RunState> = {}): RunState {
  return stateOf({ plan: planOf({ runId: RUN_A, createdAt: NOW }), ...over })
}

function stateB(over: Partial<RunState> = {}): RunState {
  return stateOf({ plan: planOf({ runId: RUN_B, createdAt: NOW + 1000 }), ...over })
}

function stateX(over: Partial<RunState> = {}): RunState {
  return stateOf({
    plan: planOf({ runId: RUN_X, sessionId: OTHER_SESSION, createdAt: NOW + 2000, tasks: [taskOf('t1')] }),
    ...over,
  })
}

/** 目标 run 的语义指纹：只比较可能被动作改动的字段（store.load 在首次保存前后的默认字段补齐不算改动）。 */
function fp(state: RunState | null): string {
  return JSON.stringify({
    plan: state?.plan,
    messages: state?.messages ?? [],
    bindings: state?.bindings ?? [],
    pending: state?.pendingConfirmation ?? null,
    taskPauses: state?.taskPauses ?? null,
    forceParallel: state?.forceParallel ?? null,
    pause: state?.pause ?? null,
    termination: state?.termination ?? null,
  })
}

/** 双 run 夹具：run-A（旧）、run-B（最新）、run-X（别的会话）。三个都先落盘，再启用。 */
async function setup(
  runs: Partial<Record<'A' | 'B' | 'X', RunState>> = {},
  overrides: Partial<BridgeDeps> = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r79-'))
  const store = new RunsStore(join(dir, 'runs'))
  const skillsDir = join(dir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  const roles = createRoleRepo({ dir: join(dir, 'roles'), skillsDir, now: () => NOW })
  roles.seed()
  roles.save(roleOf('dev', '开发'))
  roles.save(roleOf('qa', '测试'))
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })

  const calls: Calls = { dispatched: [], resume: 0, receipts: [], sent: [] }

  const deps: BridgeDeps = {
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async (state) => {
      calls.dispatched.push(state.plan.runId)
      const tasks = state.plan.tasks.map((task) =>
        task.status === 'pending' ? { ...task, status: 'running' as const } : task,
      )
      store.save({ ...state, plan: { ...state.plan, status: 'dispatching', tasks } })
      return {
        started: tasks.filter((task) => task.status === 'running').map((task) => task.id),
        skipped: [],
        errors: [],
      }
    },
    resume: async () => {
      calls.resume += 1
      return { resumed: 1, skipped: 0, unchanged: false }
    },
    applyReceipt: (state, taskId, receipt) => {
      calls.receipts.push({ taskId, receipt })
      const tasks = state.plan.tasks.map((task) =>
        task.id === taskId
          ? { ...task, status: receipt.verdict === 'done' ? ('done' as const) : ('rework' as const), evidence: receipt.evidence }
          : task,
      )
      return { ...state, plan: { ...state.plan, tasks } }
    },
    sendMessage: async (memberId, text) => {
      calls.sent.push({ memberId, text })
      return { ok: true }
    },
    gate: { cwd: dir, artifactsDir },
    now: () => NOW,
    ...overrides,
  }

  const bridge = createBridge(deps)
  store.save(runs.A ?? stateA())
  store.save(runs.B ?? stateB())
  store.save(runs.X ?? stateX())
  const enabled = await bridge.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(enabled.rejected, undefined, '启用动作本身不应被拒')
  return { dir, store, bridge, calls }
}

/** 已建好成员/任务在跑的 run-A 夹具（message / resume / receipt / reviewTask 用）。 */
function runningA(over: Partial<RunState> = {}): RunState {
  return stateA({
    plan: planOf({
      runId: RUN_A,
      status: 'dispatching',
      tasks: [taskOf('t1', { status: 'running', memberId: 'member-1' }), taskOf('t2')],
    }),
    bindings: [bindingOf()],
    ...over,
  })
}

/* ------------------------------------------------------------------ *
 * 1. 分类真值
 * ------------------------------------------------------------------ */

test('r79 分类真值：18 个 run 级 / 8 个会话级，runId 必填只限 confirmPending/rejectPending', () => {
  const runScoped = [
    'pause', 'resumeTeam', 'cancel', 'dispatch', 'closeRun', 'setTaskRole',
    'cancelTask', 'skipTask', 'pauseTask', 'resumeTask', 'updateAcceptance', 'forceParallel',
    'message', 'resume', 'receipt', 'reviewTask', 'confirmPending', 'rejectPending',
  ]
  const sessionScoped = [
    'toggle', 'saveRole', 'deleteRole', 'restoreDefaultRoles', 'saveSettings',
    'saveMemory', 'deleteMemory', 'curateMemory',
  ]
  assert.deepEqual([...RUN_SCOPED_ACTION_TYPES].sort(), [...runScoped].sort(), 'AC-1：run 级动作集合只增不漏')
  assert.deepEqual([...SESSION_ACTION_TYPES].sort(), [...sessionScoped].sort(), 'AC-1：会话级动作保持原样')
  assert.deepEqual([...RUN_ID_REQUIRED_TYPES].sort(), ['confirmPending', 'rejectPending'], 'AC-1：只有确认/拒绝强制带 runId')

  const all: PanelAction[] = [
    { type: 'pause' }, { type: 'resumeTeam' }, { type: 'cancel' }, { type: 'dispatch' }, { type: 'closeRun', runId: 'r' },
    { type: 'setTaskRole', taskId: 't1', roleId: 'qa' },
    { type: 'cancelTask', taskId: 't1' }, { type: 'skipTask', taskId: 't1' }, { type: 'pauseTask', taskId: 't1' },
    { type: 'resumeTask', taskId: 't1' }, { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 0' },
    { type: 'forceParallel', taskId: 't1' }, { type: 'message', memberId: 'member-1', text: 'hi' },
    { type: 'resume', taskId: 't1' }, { type: 'receipt', taskId: 't1' },
    { type: 'reviewTask', taskId: 't1', verdict: 'pass', reasons: [] },
    { type: 'confirmPending', pendingId: 'p1' }, { type: 'rejectPending', pendingId: 'p1' },
    { type: 'toggle', enabled: true }, { type: 'saveRole', role: roleOf('x', 'X') }, { type: 'deleteRole', roleId: 'x' },
    { type: 'restoreDefaultRoles' }, { type: 'saveSettings', settings: {} as never }, { type: 'saveMemory', track: 'public', name: 'a.md', body: 't' },
    { type: 'deleteMemory', track: 'public', name: 'a.md' }, { type: 'curateMemory', track: 'public', dryRun: true },
  ]
  for (const action of all) {
    const expected = runScoped.includes(action.type)
    assert.equal(isRunScopedAction(action.type), expected, `${action.type} 的分类`)
    assert.equal(requiresExplicitRunId(action.type), action.type === 'confirmPending' || action.type === 'rejectPending')
  }
})

/* ------------------------------------------------------------------ *
 * 2. 每个 run 级动作对旧 run 生效，最新 run 不动
 * ------------------------------------------------------------------ */

interface Row {
  name: string
  /** 初始 run-A（缺省为默认草稿夹具） */
  a?: RunState
  action: PanelAction
  /** 需要确认的动作：先断言 CONFIRM_REQUIRED，再带 runId 走 confirmPending */
  confirm?: boolean
  /** 动作是否应改动目标 run 的落盘状态（resume(member) 只调宿主 resume 通道，不改本地状态） */
  mutates?: boolean
  /** run-A 上应观察到的变化（断言目标真的改了） */
  expectA: (state: RunState) => void
  /** 额外断言（calls / bridge.precheckDispatch 等） */
  expectCalls?: (harness: Harness) => void | Promise<void>
}

const ROWS: Row[] = [
  {
    name: 'pause（团队暂停）',
    action: { type: 'pause' },
    expectA: (s) => assert.equal(s.plan.status, 'paused', 'run-A 应被暂停'),
  },
  {
    name: 'resumeTeam（团队继续）',
    a: stateA({ plan: planOf({ runId: RUN_A, status: 'paused', tasks: [taskOf('t1'), taskOf('t2')] }) }),
    action: { type: 'resumeTeam' },
    expectA: (s) => assert.notEqual(s.plan.status, 'paused', 'run-A 不应仍为暂停'),
  },
  {
    name: 'cancel（取消整条 run，需确认）',
    action: { type: 'cancel' },
    confirm: true,
    expectA: (s) => assert.equal(s.plan.status, 'cancelled', 'run-A 应被取消'),
  },
  {
    name: 'dispatch（派发）',
    action: { type: 'dispatch' },
    expectA: (s) => {
      assert.equal(s.plan.status, 'dispatching', 'run-A 应进入派发中')
      assert.ok(s.plan.tasks.some((t) => t.status === 'running'), 'run-A 任务应被推进')
    },
    expectCalls: (h) => assert.deepEqual(h.calls.dispatched, [RUN_A], 'deps.dispatch 只收到 run-A'),
  },
  {
    name: 'closeRun（收口非最新 run）',
    action: { type: 'closeRun', runId: RUN_A },
    expectA: (s) => assert.equal(s.plan.status, 'terminated', 'run-A 应被收口为已终止'),
  },
  {
    name: 'setTaskRole（替换角色）',
    action: { type: 'setTaskRole', taskId: 't1', roleId: 'qa' },
    expectA: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.roleId, 'qa', 'run-A 的 t1 角色应换为 qa'),
  },
  {
    name: 'cancelTask（取消任务，需确认）',
    action: { type: 'cancelTask', taskId: 't1' },
    confirm: true,
    expectA: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'cancelled', 'run-A 的 t1 应取消'),
  },
  {
    name: 'skipTask（跳过任务，需确认）',
    action: { type: 'skipTask', taskId: 't1' },
    confirm: true,
    expectA: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'skipped', 'run-A 的 t1 应跳过'),
  },
  {
    name: 'pauseTask（暂停任务）',
    action: { type: 'pauseTask', taskId: 't1' },
    expectA: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'paused', 'run-A 的 t1 应暂停')
      assert.ok(s.taskPauses?.t1 !== undefined, 'run-A 应记下 taskPauses')
    },
  },
  {
    name: 'resumeTask（继续任务）',
    a: stateA({
      plan: planOf({ runId: RUN_A, tasks: [taskOf('t1', { status: 'paused' }), taskOf('t2')] }),
      taskPauses: { t1: { at: NOW - 1, from: 'pending' } },
    }),
    action: { type: 'resumeTask', taskId: 't1' },
    expectA: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'pending', 'run-A 的 t1 应还原为 pending')
      assert.equal(s.taskPauses?.t1, undefined, 'run-A 的暂停记账应清掉')
    },
  },
  {
    name: 'updateAcceptance（改验收，需确认）',
    action: { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 1' },
    confirm: true,
    expectA: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.acceptance, 'exit 1', 'run-A 的 t1 验收应更新'),
  },
  {
    name: 'forceParallel（强制并行，需确认）',
    a: stateA({
      plan: planOf({ runId: RUN_A, tasks: [taskOf('t1', { status: 'waiting', waitingOn: ['t2'], waitReason: '写域占用' }), taskOf('t2')] }),
    }),
    action: { type: 'forceParallel', taskId: 't1' },
    confirm: true,
    expectA: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'ready', 'run-A 的 t1 应转 ready')
      assert.ok((s.forceParallel ?? []).includes('t1'), 'run-A 的 forceParallel 应记 t1')
    },
  },
  {
    name: 'message（直达消息）',
    a: runningA(),
    action: { type: 'message', taskId: 't1', text: '给 run-A 的消息' },
    expectA: (s) => assert.ok(s.messages.some((m) => m.body === '给 run-A 的消息'), 'run-A 应记下消息'),
    expectCalls: (h) => assert.deepEqual(h.calls.sent, [{ memberId: 'member-1', text: '给 run-A 的消息' }]),
  },
  {
    name: 'resume（继续成员）',
    a: runningA(),
    action: { type: 'resume' },
    mutates: false,
    expectA: () => {},
    expectCalls: (h) => assert.equal(h.calls.resume, 1, 'deps.resume 应被调用一次'),
  },
  {
    name: 'receipt（提交回执 / 跑门禁）',
    a: runningA({ plan: planOf({ runId: RUN_A, status: 'dispatching', tasks: [taskOf('t1', { status: 'running', memberId: 'member-1', acceptance: 'exit 0' }), taskOf('t2')] }) }),
    action: { type: 'receipt', taskId: 't1', note: 'ok' },
    expectA: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'done', 'run-A 的 t1 应 done')
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.evidence?.exitCode, 0, '证据 exitCode 应为 0')
    },
    expectCalls: (h) => assert.equal(h.calls.receipts.length, 1, 'applyReceipt 应被调用一次（taskId=t1）'),
  },
  {
    name: 'reviewTask（人工验收通过）',
    a: runningA({ plan: planOf({ runId: RUN_A, status: 'dispatching', tasks: [taskOf('t1', { status: 'review', memberId: 'member-1', acceptance: 'exit 0' }), taskOf('t2')] }) }),
    action: { type: 'reviewTask', taskId: 't1', verdict: 'pass', reasons: ['ok'] },
    expectA: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'done', 'run-A 的 t1 应 done'),
    expectCalls: (h) => assert.equal(h.calls.receipts.length, 1, 'applyReceipt 应被调用一次（taskId=t1）'),
  },
]

for (const row of ROWS) {
  test(`显式 runId 作用到旧 run 且不动最新 run / 别的会话：${row.name}`, async () => {
    const harness = await setup({ A: row.a })
    const { bridge, store } = harness
    const bBefore = fp(store.load(RUN_B))
    const xBefore = fp(store.load(RUN_X))
    const aBefore = fp(store.load(RUN_A))

    let result = await bridge.act(SESSION, row.action, RUN_A)
    if (row.confirm === true) {
      assert.equal(result.rejected?.code, 'CONFIRM_REQUIRED', `${row.name} 应先要求确认`)
      assert.ok(result.pendingId !== undefined, '应返回 pendingId')
      assert.equal(store.load(RUN_A)?.pendingConfirmation?.id, result.pendingId, '待确认必须存在目标 run-A 上')
      assert.equal(store.load(RUN_B)?.pendingConfirmation, undefined, '待确认不得落到 run-B')
      const pid = result.pendingId
      result = await bridge.act(SESSION, { type: 'confirmPending', pendingId: pid }, RUN_A)
    }
    assert.equal(result.rejected, undefined, `${row.name} 不应被拒：${result.rejected?.message ?? ''}`)
    assert.equal(result.snapshot.runId, RUN_A, `${row.name} 的结果快照必须是 run-A`)

    if (row.mutates !== false) {
      assert.notEqual(fp(store.load(RUN_A)), aBefore, `${row.name} 必须真的改到 run-A`)
    }
    row.expectA(store.load(RUN_A) as RunState)
    assert.equal(fp(store.load(RUN_B)), bBefore, `${row.name} 不得动最新 run-B（含确认态/消息/任务）`)
    assert.equal(fp(store.load(RUN_X)), xBefore, `${row.name} 不得动别的会话 run-X`)
    await row.expectCalls?.(harness)
  })
}

/* ------------------------------------------------------------------ *
 * 3. 显式 runId 非法：NOT_FOUND / BAD_REQUEST，均不回退、不落盘
 * ------------------------------------------------------------------ */

test('显式 runId 不存在 / 属于别的会话 → NOT_FOUND，不回退到最新 run，run-A/run-B/run-X 全不变', async () => {
  const harness = await setup()
  const { bridge, store } = harness
  const aBefore = fp(store.load(RUN_A))
  const bBefore = fp(store.load(RUN_B))
  const xBefore = fp(store.load(RUN_X))
  // closeRun 的 PanelAction 本身必带 runId，按本轮目标构造，避免与 body.runId 冲突误走 BAD_REQUEST。
  const actionsFor = (bad: string): PanelAction[] => [
    { type: 'pause' },
    { type: 'resumeTeam' },
    { type: 'dispatch' },
    { type: 'closeRun', runId: bad },
    { type: 'cancelTask', taskId: 't1' },
    { type: 'skipTask', taskId: 't1' },
    { type: 'pauseTask', taskId: 't1' },
    { type: 'resumeTask', taskId: 't1' },
    { type: 'setTaskRole', taskId: 't1', roleId: 'qa' },
    { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 9' },
    { type: 'message', memberId: 'member-1', text: 'x' },
    { type: 'resume', taskId: 't1' },
    { type: 'receipt', taskId: 't1' },
    { type: 'reviewTask', taskId: 't1', verdict: 'pass', reasons: [] },
    { type: 'cancel' },
    { type: 'forceParallel', taskId: 't1' },
  ]
  for (const bad of ['run-missing', RUN_X]) {
    for (const action of actionsFor(bad)) {
      const result = await bridge.act(SESSION, action, bad)
      assert.equal(result.rejected?.code, 'NOT_FOUND', `${action.type} + ${bad} 必须是 NOT_FOUND`)
      assert.match(result.rejected?.message ?? '', new RegExp(bad), '文案应点名目标 runId')
      assert.notEqual(result.snapshot.runId, RUN_B, '不得把最新 run 的快照冒充目标 run')
      assert.equal(result.pendingId, undefined, '不得创建待确认记录')
    }
  }
  assert.equal(fp(store.load(RUN_A)), aBefore, 'run-A 不得被改（含 pendingConfirmation）')
  assert.equal(fp(store.load(RUN_B)), bBefore, 'run-B 不得被改')
  assert.equal(fp(store.load(RUN_X)), xBefore, 'run-X 不得被改')
  assert.deepEqual(harness.calls.dispatched, [], '不得派发任何 run')
  assert.equal(harness.calls.resume, 0, '不得继续任何成员')
  assert.deepEqual(harness.calls.sent, [], '不得发出任何消息')
  assert.equal(harness.calls.receipts.length, 0, '不得跑任何门禁')

  assert.throws(() => bridge.snapshot(SESSION, 'run-missing'), /run-missing/, 'snapshot 显式 run 不存在必须抛错')
  assert.throws(() => bridge.snapshot(SESSION, RUN_X), /run-X/, 'snapshot 跨会话 run 必须抛错')
})

test('runId 缺省仍作用最新 run（run-B），run-A 不动', async () => {
  const harness = await setup()
  const { bridge, store } = harness
  const aBefore = fp(store.load(RUN_A))

  const paused = await bridge.act(SESSION, { type: 'pause' })
  assert.equal(paused.rejected, undefined)
  assert.equal(paused.snapshot.runId, RUN_B, '缺省结果快照是最新 run-B')
  assert.equal(store.load(RUN_B)?.plan.status, 'paused', '缺省 pause 应暂停最新 run-B')
  assert.equal(fp(store.load(RUN_A)), aBefore, 'run-A 不得受影响')

  const second = await setup({ A: stateA({ plan: planOf({ runId: RUN_A, tasks: [taskOf('t1'), taskOf('t2')] }) }) })
  const pending = await second.bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 1' })
  assert.equal(pending.rejected?.code, 'CONFIRM_REQUIRED')
  assert.equal(pending.snapshot.runId, RUN_B, '缺省待确认会挂到最新 run-B')
  assert.equal(second.store.load(RUN_B)?.pendingConfirmation?.action.type, 'updateAcceptance')
  assert.equal(second.store.load(RUN_A)?.pendingConfirmation, undefined, 'run-A 不应有待确认')
  assert.equal(second.store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 0', 'run-A 验收不变')

  const confirmed = await second.bridge.act(SESSION, { type: 'confirmPending', pendingId: pending.pendingId as string }, RUN_B)
  assert.equal(confirmed.rejected, undefined, '带 run-B 确认应成功')
  assert.equal(second.store.load(RUN_B)?.plan.tasks[0]?.acceptance, 'exit 1', 'run-B 验收应更新')
  assert.equal(second.store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 0', 'run-A 验收仍不变')
})

test('body.runId 与 action.runId 冲突 / runId 非字符串或空串 → BAD_REQUEST，不落盘', async () => {
  const harness = await setup()
  const { bridge, store } = harness
  const aBefore = fp(store.load(RUN_A))
  const bBefore = fp(store.load(RUN_B))

  const conflict = await bridge.act(SESSION, { type: 'dispatch', runId: RUN_A }, RUN_B)
  assert.equal(conflict.rejected?.code, 'BAD_REQUEST', '两个 runId 不一致必须拒绝')
  assert.match(conflict.rejected?.message ?? '', /runId/, '文案应说明 runId 冲突')

  const equal = await setup()
  const sameBoth = await equal.bridge.act(SESSION, { type: 'dispatch', runId: RUN_A }, RUN_A)
  assert.equal(sameBoth.rejected, undefined, 'body.runId 与 action.runId 相同应放行')
  assert.equal(sameBoth.snapshot.runId, RUN_A)
  assert.deepEqual(equal.calls.dispatched, [RUN_A], '只派发 run-A')
  assert.equal(equal.store.load(RUN_B)?.plan.status, 'draft', 'run-B 不动')

  for (const bad of ['', '   ', 123, null, {}]) {
    const result = await bridge.act(SESSION, { type: 'pause' }, bad as unknown as string)
    assert.equal(result.rejected?.code, 'BAD_REQUEST', `runId=${JSON.stringify(bad)} 应被拒`)
    assert.match(result.rejected?.message ?? '', /runId/, '文案应说明 runId 非法')
  }
  assert.equal(fp(store.load(RUN_A)), aBefore, 'run-A 不应变')
  assert.equal(fp(store.load(RUN_B)), bBefore, 'run-B 不应变')
})

/* ------------------------------------------------------------------ *
 * 4. pendingConfirmation 按目标 run 存/取
 * ------------------------------------------------------------------ */

test('pendingConfirmation 按目标 run 存取：确认/拒绝必须带 runId，错 runId → NOT_FOUND 且原记录保留', async () => {
  const harness = await setup()
  const { bridge, store } = harness
  const aBefore = fp(store.load(RUN_A))
  const bBefore = fp(store.load(RUN_B))

  const onA = await bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 2' }, RUN_A)
  assert.equal(onA.rejected?.code, 'CONFIRM_REQUIRED')
  const pidA = onA.pendingId as string
  assert.equal(store.load(RUN_A)?.pendingConfirmation?.id, pidA, 'pending 存到 run-A')
  assert.equal(store.load(RUN_B)?.pendingConfirmation, undefined, 'run-B 没有 pending')

  // run-B 挂另一类不可逆动作（cancelTask），两条 pending 的 id 不同且各自落在自己的 run 上
  const onB = await bridge.act(SESSION, { type: 'cancelTask', taskId: 't2' }, RUN_B)
  assert.equal(onB.rejected?.code, 'CONFIRM_REQUIRED')
  const pidB = onB.pendingId as string
  assert.notEqual(pidA, pidB, '两条 pending 的 id 不同')
  assert.equal(store.load(RUN_B)?.pendingConfirmation?.id, pidB, 'pending 存到 run-B')
  assert.equal(store.load(RUN_B)?.pendingConfirmation?.runId, RUN_B, 'run-B 的 pending 记的是 run-B')
  assert.equal(store.load(RUN_A)?.pendingConfirmation?.id, pidA, 'run-A 的 pending 仍保留')
  assert.equal(store.load(RUN_A)?.pendingConfirmation?.runId, RUN_A, 'run-A 的 pending 记的是 run-A')

  // 不带 runId → BAD_REQUEST，两个 pending 都保留
  const noRun = await bridge.act(SESSION, { type: 'confirmPending', pendingId: pidA })
  assert.equal(noRun.rejected?.code, 'BAD_REQUEST', 'confirmPending 不带 runId 必须拒绝')
  assert.match(noRun.rejected?.message ?? '', /runId/, '文案应要求 runId')
  const noRunReject = await bridge.act(SESSION, { type: 'rejectPending', pendingId: pidB })
  assert.equal(noRunReject.rejected?.code, 'BAD_REQUEST', 'rejectPending 不带 runId 必须拒绝')
  assert.equal(store.load(RUN_A)?.pendingConfirmation?.id, pidA, '未带 runId 的确认不得消费 run-A 的 pending')
  assert.equal(store.load(RUN_B)?.pendingConfirmation?.id, pidB, '未带 runId 的拒绝不得消费 run-B 的 pending')
  assert.equal(store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 0', 'run-A 验收仍不变')
  assert.equal(store.load(RUN_B)?.plan.tasks[1]?.status, 'pending', 'run-B 的 t2 仍未被取消')

  // 拿 run-A 的 pendingId 配 run-B → NOT_FOUND（pending 属于别的 run）
  const wrongRun = await bridge.act(SESSION, { type: 'confirmPending', pendingId: pidA }, RUN_B)
  assert.equal(wrongRun.rejected?.code, 'NOT_FOUND', 'pendingId 属于 run-A，用 run-B 确认必须 NOT_FOUND')
  assert.equal(store.load(RUN_A)?.pendingConfirmation?.id, pidA, '错 run 的确认不得消费 run-A pending')

  // 确认 run-A（只改 run-A）
  const okA = await bridge.act(SESSION, { type: 'confirmPending', pendingId: pidA }, RUN_A)
  assert.equal(okA.rejected, undefined, `确认 run-A 应成功：${okA.rejected?.message ?? ''}`)
  assert.equal(okA.snapshot.runId, RUN_A, '确认结果快照是 run-A')
  assert.equal(store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 2', 'run-A 验收已更新')
  assert.equal(store.load(RUN_A)?.pendingConfirmation, undefined, 'run-A 的 pending 已清')
  assert.equal(store.load(RUN_B)?.pendingConfirmation?.id, pidB, 'run-B 的 pending 仍保留')
  assert.equal(store.load(RUN_B)?.plan.tasks[1]?.status, 'pending', 'run-B 的 t2 仍未被取消')

  // 拿 run-B 的 pendingId 配 run-A → NOT_FOUND（pending 属于别的 run）
  const wrongRunB = await bridge.act(SESSION, { type: 'rejectPending', pendingId: pidB }, RUN_A)
  assert.equal(wrongRunB.rejected?.code, 'NOT_FOUND', 'pendingId 属于 run-B，用 run-A 拒绝必须 NOT_FOUND')
  assert.equal(store.load(RUN_B)?.pendingConfirmation?.id, pidB, '错 run 的拒绝不得消费 run-B pending')

  // 拒绝 run-B 的 pending：run-B 保持原样、pending 清掉
  const rejectB = await bridge.act(SESSION, { type: 'rejectPending', pendingId: pidB }, RUN_B)
  assert.equal(rejectB.rejected, undefined, '拒绝 run-B pending 应成功')
  assert.equal(store.load(RUN_B)?.pendingConfirmation, undefined, 'run-B 的 pending 已清')
  assert.equal(store.load(RUN_B)?.plan.tasks[1]?.status, 'pending', '拒绝后 run-B 的 t2 保持 pending')
  assert.equal(store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 2', 'run-A 不被 run-B 的拒绝影响')

  // 再给 run-B 挂一条并确认，验证 run-B 的确认路径
  const onB2 = await bridge.act(SESSION, { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 3' }, RUN_B)
  assert.equal(onB2.rejected?.code, 'CONFIRM_REQUIRED')
  const okB = await bridge.act(SESSION, { type: 'confirmPending', pendingId: onB2.pendingId as string }, RUN_B)
  assert.equal(okB.rejected, undefined, '确认 run-B pending 应成功')
  assert.equal(store.load(RUN_B)?.plan.tasks[0]?.acceptance, 'exit 3', 'run-B 验收已更新')
  assert.equal(store.load(RUN_A)?.plan.tasks[0]?.acceptance, 'exit 2', 'run-A 验收不变')
  void aBefore
  void bBefore
})

/* ------------------------------------------------------------------ *
 * 5. preflightGate / admissionOf / lockKey 按目标 run 判
 * ------------------------------------------------------------------ */

test('闸门与准入按目标 run 判：旧 run-A 暂停不挡 run-B 派发，也不挡 run-A 自己恢复；会话级动作不受暂停影响', async () => {
  const pausedA = stateA({
    plan: planOf({ runId: RUN_A, status: 'paused', tasks: [taskOf('t1'), taskOf('t2')] }),
    bindings: [],
  })
  const harness = await setup({ A: pausedA })
  const { bridge, store, calls } = harness

  // run-A 暂停 → 显式对 run-A dispatch 必被 PAUSED 拦下
  const blocked = await bridge.act(SESSION, { type: 'dispatch' }, RUN_A)
  assert.equal(blocked.rejected?.code, 'PAUSED', '对暂停的 run-A 派发应被 PAUSED 拦下')
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', 'run-A 仍暂停')

  // 缺省（最新 run-B 是 draft）→ 放行，只派发 run-B
  const okB = await bridge.act(SESSION, { type: 'dispatch' })
  assert.equal(okB.rejected, undefined, `缺省派发最新 run-B 应放行：${okB.rejected?.message ?? ''}`)
  assert.equal(okB.snapshot.runId, RUN_B)
  assert.deepEqual(calls.dispatched, [RUN_B], '只派发 run-B')
  assert.equal(store.load(RUN_B)?.plan.status, 'dispatching', 'run-B 已进入派发中')
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', 'run-A 仍暂停')

  // 会话级动作（saveRole）对暂停的 run-A 传 runId 也应放行，且不改任何 run
  const saved = await bridge.act(SESSION, { type: 'saveRole', role: roleOf('ops', '运维') }, RUN_A)
  assert.equal(saved.rejected, undefined, `会话级 saveRole 不应被 run 级暂停闸拦下：${saved.rejected?.message ?? ''}`)
  assert.equal(saved.snapshot.runId, RUN_B, '会话级动作结果快照仍是缺省最新 run-B')
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', 'saveRole 不改 run-A')
  assert.equal(store.load(RUN_B)?.plan.status, 'dispatching', 'saveRole 不改 run-B')

  // 对暂停的 run-A 显式 resumeTeam 应成功
  const resumed = await bridge.act(SESSION, { type: 'resumeTeam' }, RUN_A)
  assert.equal(resumed.rejected, undefined, `对 run-A resumeTeam 应放行：${resumed.rejected?.message ?? ''}`)
  assert.notEqual(store.load(RUN_A)?.plan.status, 'paused', 'run-A 不再暂停')

  // toggle 会话级：传别的会话 runId 也被忽略
  const toggled = await bridge.act(SESSION, { type: 'toggle', enabled: false }, RUN_X)
  assert.equal(toggled.rejected, undefined, '会话级 toggle 忽略 runId')
  assert.equal(toggled.snapshot.enabled, false, 'toggle 生效')
})

test('precheckDispatch 按目标 run 判：run-A 可派发（runId=run-A），run-B 已派发幂等，未知/跨会话 NOT_FOUND', async () => {
  const dispatchingB = stateB({
    plan: planOf({
      runId: RUN_B,
      createdAt: NOW + 1000,
      status: 'dispatching',
      tasks: [taskOf('t1', { status: 'running', memberId: 'member-1' }), taskOf('t2', { status: 'running', memberId: 'member-2' })],
    }),
    bindings: [bindingOf(), bindingOf({ taskId: 't2', memberId: 'member-2', name: '开发-2' })],
  })
  const harness = await setup({ B: dispatchingB })
  const { bridge } = harness

  const forA = bridge.precheckDispatch(SESSION, RUN_A)
  assert.equal(forA.ok, true, `run-A（draft）应可派发：${JSON.stringify(forA)}`)
  assert.equal(forA.ok ? forA.runId : undefined, RUN_A, 'admission 必须针对 run-A')

  const forB = bridge.precheckDispatch(SESSION, RUN_B)
  assert.equal(forB.ok, false, 'run-B 已派发应被拦')
  assert.equal(!forB.ok ? forB.code : undefined, 'PLAN_ALREADY_DISPATCHED', '幂等码不变')

  for (const bad of ['run-missing', RUN_X]) {
    const res = bridge.precheckDispatch(SESSION, bad)
    assert.equal(res.ok, false, `${bad} 不应通过 admission`)
    assert.equal(!res.ok ? res.code : undefined, 'NOT_FOUND', `${bad} 应 NOT_FOUND`)
  }

  // 不给 runId 时仍按最新 run-B 判（旧行为）
  const latest = bridge.precheckDispatch(SESSION)
  assert.equal(latest.ok, false, '缺省检查最新 run-B → 已派发')
  assert.equal(!latest.ok ? latest.code : undefined, 'PLAN_ALREADY_DISPATCHED')
})

/* ------------------------------------------------------------------ *
 * 6. HTTP 层：GET /snapshot?runId= 与 POST /act body.runId，含 404 映射
 * ------------------------------------------------------------------ */

function adapterInvoke(routes: HttpRoute[]) {
  const registered: Array<{ kind: string; path: string; handler: Function }> = []
  const services: Record<string, unknown> = {
    webServer: { register: (route: unknown) => void registered.push(route as never) },
  }
  const ctx = { get: (name: string) => services[name] } as unknown as HostContext
  registerHttpRoutes(ctx, routes, '/api/auto-team')
  assert.equal(registered.length, 1, '宿主 WebRoute 没有 method 字段，必须合并成一条 prefix 路由')
  return async (method: string, url: string, body?: string) => {
    const m = method
    const u = url
    const b = body
    const listeners = new Map<string, Function>()
    const chunks = b === undefined ? [] : [b]
    let sent = ''
    const headers: Record<string, string> = {}
    const req = {
      method: m,
      url: u,
      on(event: string, listener: Function) {
        listeners.set(event, listener)
      },
    }
    const res = {
      statusCode: 0,
      setHeader(name: string, value: string) {
        headers[name] = value
      },
      end(chunk?: string) {
        sent = chunk ?? ''
      },
    }
    const done = (registered[0]?.handler as Function)(req, res)
    for (const chunk of chunks) listeners.get('data')?.(chunk)
    listeners.get('end')?.()
    await done
    return { status: res.statusCode, body: JSON.parse(sent) as any, headers }
  }
}

test('HTTP 层：POST /act 读 body.runId 透传到 bridge.act，GET /snapshot?runId= 命中目标，找不到 → 404', async () => {
  const harness = await setup({ A: stateA({ plan: planOf({ runId: RUN_A, status: 'paused', tasks: [taskOf('t1'), taskOf('t2')] }) }) })
  const { bridge, store } = harness
  const routes = buildHttpRoutes({ bridge, defaultSessionId: () => SESSION })
  const invoke = adapterInvoke(routes)
  const aBefore = fp(store.load(RUN_A))
  const bBefore = fp(store.load(RUN_B))

  // GET snapshot 带 runId=run-A → 目标 run-A，且带 paused=true
  const getA = await invoke('GET', `/api/auto-team/snapshot?sessionId=${SESSION}&runId=${RUN_A}`)
  assert.equal(getA.status, 200, '带合法 runId 应 200')
  assert.equal(getA.body.data.runId, RUN_A, 'snapshot 返回 run-A')
  assert.equal(getA.body.data.paused, true, 'run-A 暂停态来自目标 run 自身')

  // GET snapshot 不带 runId → 最新 run-B，暂停态为 false
  const getLatest = await invoke('GET', `/api/auto-team/snapshot?sessionId=${SESSION}`)
  assert.equal(getLatest.status, 200)
  assert.equal(getLatest.body.data.runId, RUN_B, '缺省 runId 仍返回最新 run-B')
  assert.equal(getLatest.body.data.paused, false, 'run-B 未暂停')

  // GET snapshot 未知 / 跨会话 runId → 404 + { error: { code, message } }
  for (const bad of ['run-missing', RUN_X]) {
    const res = await invoke('GET', `/api/auto-team/snapshot?sessionId=${SESSION}&runId=${bad}`)
    assert.equal(res.status, 404, `GET snapshot ${bad} 应 404`)
    assert.equal(res.body.error?.code, 'NOT_FOUND', `GET snapshot ${bad} 应带 NOT_FOUND`)
    assert.match(res.body.error?.message ?? '', new RegExp(bad), '文案应点名 runId')
  }

  // POST /act body.runId=run-A → 只改 run-A
  const postA = await invoke(
    'POST',
    '/api/auto-team/act',
    JSON.stringify({ sessionId: SESSION, action: { type: 'resumeTeam' }, runId: RUN_A }),
  )
  assert.equal(postA.status, 200, 'POST /act 合法 runId 应 200')
  assert.equal(postA.body.data.rejected, undefined, '路由层不应拒绝合法 runId')
  assert.equal(postA.body.data.snapshot.runId, RUN_A, 'POST /act 结果快照是 run-A')
  assert.equal(store.load(RUN_A)?.plan.status, 'dispatching', 'run-A 已被 resumeTeam 继续')
  assert.equal(fp(store.load(RUN_B)), bBefore, 'run-B 不动')

  // POST /act body.runId=run-A 的 pause → 只暂停 run-A，run-B 仍不动
  const pauseA = await invoke(
    'POST',
    '/api/auto-team/act',
    JSON.stringify({ sessionId: SESSION, action: { type: 'pause' }, runId: RUN_A }),
  )
  assert.equal(pauseA.status, 200)
  assert.equal(pauseA.body.data.rejected, undefined, `POST /act pause run-A 不应被拒：${pauseA.body.data.rejected?.message ?? ''}`)
  assert.equal(pauseA.body.data.snapshot.runId, RUN_A)
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', 'run-A 已暂停')
  assert.equal(fp(store.load(RUN_B)), bBefore, 'run-B 仍不动')

  // POST /act body.runId=run-X（别的会话）→ HTTP 200 + data.rejected NOT_FOUND（业务拒绝，不回退、不带最新 run 快照冒充）
  const postBad = await invoke(
    'POST',
    '/api/auto-team/act',
    JSON.stringify({ sessionId: SESSION, action: { type: 'pause' }, runId: RUN_X }),
  )
  assert.equal(postBad.status, 200, 'POST /act 业务拒绝仍是 data.rejected（HTTP 200）')
  assert.equal(postBad.body.data?.rejected?.code, 'NOT_FOUND', 'POST /act 跨会话 runId 应 NOT_FOUND')
  assert.match(postBad.body.data?.rejected?.message ?? '', new RegExp(RUN_X), '文案应点名目标 runId')
  assert.notEqual(postBad.body.data?.snapshot?.runId, RUN_B, '不得把最新 run 的快照冒充目标 run')
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', 'run-A 仍暂停')
  assert.equal(fp(store.load(RUN_B)), bBefore, 'run-B 不动')

  // POST /act body.runId 非法（空串/非字符串）→ data.rejected BAD_REQUEST，两 run 不变
  for (const bad of ['', '   ', 123, null]) {
    const res = await invoke(
      'POST',
      '/api/auto-team/act',
      JSON.stringify({ sessionId: SESSION, action: { type: 'pause' }, runId: bad }),
    )
    assert.equal(res.status, 200, `POST /act runId=${JSON.stringify(bad)} 走业务拒绝通道`)
    assert.equal(res.body.data?.rejected?.code, 'BAD_REQUEST', 'runId 非法应 BAD_REQUEST')
    assert.match(res.body.data?.rejected?.message ?? '', /runId 必须是非空字符串/, '文案应为 runId 必须是非空字符串')
  }
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', '非法 runId 不落盘 run-A')
  assert.equal(fp(store.load(RUN_B)), bBefore, '非法 runId 不落盘 run-B')
  void aBefore

  // POST /act 不带 runId → 仍作用最新 run-B
  const postLatest = await invoke(
    'POST',
    '/api/auto-team/act',
    JSON.stringify({ sessionId: SESSION, action: { type: 'dispatch' } }),
  )
  assert.equal(postLatest.status, 200)
  assert.equal(postLatest.body.data.rejected, undefined, `缺省派发最新 run-B 应放行：${postLatest.body.data.rejected?.message ?? ''}`)
  assert.equal(postLatest.body.data.snapshot.runId, RUN_B)
  assert.equal(store.load(RUN_B)?.plan.status, 'dispatching', '缺省只改 run-B')
  assert.equal(store.load(RUN_A)?.plan.status, 'paused', '缺省仍不动 run-A')
})

/* ------------------------------------------------------------------ *
 * 7. RunDetailView.paused 来自状态自身
 * ------------------------------------------------------------------ */

test('RunDetailView.paused 来自 plan.status（暂停 true，草稿/dispatching false）', () => {
  const paused = runDetailOf(stateA({ plan: planOf({ runId: RUN_A, status: 'paused' }) }), NOW)
  assert.equal(paused.paused, true, '暂停 run 的详情 paused=true')
  assert.equal(runDetailOf(stateB(), NOW).paused, false, '草稿 run 的详情 paused=false')
  const dispatching = runDetailOf(
    stateA({ plan: planOf({ runId: RUN_A, status: 'dispatching' }) }),
    NOW,
  )
  assert.equal(dispatching.paused, false, 'dispatching 不是暂停')
})
