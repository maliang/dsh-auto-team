/**
 * r79 QA 独立验收（z4）：只按 docs/teamflow/2026-12-17-r79-run-card-operations/01-tech.md 的 AC
 * 从零构造判据，不复用 z2/z3 测试的断言与夹具。
 *
 * AC 映射：
 *  AC-1 显式 runId 作用到目标 run：pause / resumeTeam / cancelTask / skipTask / pauseTask /
 *       resumeTask / updateAcceptance 对旧 run 生效；
 *  AC-2 只改旧 run：最新 run 与别的会话 run 的落盘文件逐字节不变；
 *  AC-3 显式不存在 / 别会话 runId → NOT_FOUND，三个 run 文件字节不变 + 零外部副作用；
 *  AC-4 runId 非字符串 / 空串 / 空白 → BAD_REQUEST 且无落盘改动；
 *  AC-5 runId 缺省仍作用最新 run；
 *  AC-6 adapter /act 路由读 body.runId 透传到 bridge.act（旧/新/跨会话/非法形状）；
 *  AC-7 客户端：选中旧 run 后 store.act 发出的 POST body 带该 runId；会话级动作不带；
 *       再点当前卡回跟随最新（refresh 不再带 runId）；
 *  AC-8 客户端：historyDrillIn 只读、paused 来自正在查看的 run（静态 + 纯函数层）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type {
  PanelAction,
  PanelSnapshot,
  Plan,
  PlanTask,
  Role,
} from '../src/shared/types.ts'
import { createBridge, type Bridge, type BridgeDeps } from '../src/host/bridge.ts'
import { buildHttpRoutes } from '../src/host/http.ts'
import { registerHttpRoutes, type HostContext, type HttpRoute } from '../src/host/adapters.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { createPanelApi } from '../src/client/api.ts'
import { createPanelStore } from '../src/client/state.ts'
import { buildRunDetail } from '../src/client/viewmodel.ts'

const NOW = 1_790_000_000_000
const SESSION = 'sess-r79-qa'
const FOREIGN_SESSION = 'sess-r79-qa-other'
const OLD_RUN = 'run-qa-old'
const NEW_RUN = 'run-qa-new'
const FOREIGN_RUN = 'run-qa-foreign'

/* ───────────────────────── 宿主夹具 ───────────────────────── */

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return { id, title: `QA 任务 ${id}`, roleId: 'dev', dependsOn: [], acceptance: 'exit 0', status: 'pending', ...over }
}

function planOf(runId: string, sessionId: string, over: Partial<Plan> = {}): Plan {
  return {
    runId,
    sessionId,
    createdAt: runId === OLD_RUN ? NOW : NOW + 1000,
    status: 'draft',
    tasks: [taskOf('t1'), taskOf('t2')],
    maxConcurrent: 3,
    ...over,
  }
}

function runOf(runId: string, sessionId: string, over: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: planOf(runId, sessionId),
    plannedAt: NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...over,
  }
}

function roleOf(id: string, name: string): Role {
  return { id, name, duty: `${name} QA 夹具职责`, skillIds: [], builtin: false, updatedAt: NOW }
}

interface QaCalls {
  dispatched: string[]
  resumed: number
  receipts: number
  sent: Array<{ memberId: string; text: string }>
}

interface QaEnv {
  dir: string
  store: RunsStore
  bridge: Bridge
  calls: QaCalls
}

/** 同会话两个非终态 run：旧 run = run-qa-old，最新 = run-qa-new；另有别的会话 run-qa-foreign。 */
async function setup(over: { old?: RunState } = {}): Promise<QaEnv> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-r79-qa-'))
  const runsDir = join(dir, 'runs')
  const store = new RunsStore(runsDir)
  const skillsDir = join(dir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  const roles = createRoleRepo({ dir: join(dir, 'roles'), skillsDir, now: () => NOW })
  roles.seed()
  roles.save(roleOf('dev', '开发 QA'))
  const artifactsDir = join(dir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })

  const calls: QaCalls = { dispatched: [], resumed: 0, receipts: 0, sent: [] }
  const deps: BridgeDeps = {
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'mem-public'), projectDir: join(dir, 'mem-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async (state) => {
      calls.dispatched.push(state.plan.runId)
      let started = false
      const tasks = state.plan.tasks.map((task) => {
        if (!started && task.status === 'pending') {
          started = true
          return { ...task, status: 'running' as const }
        }
        return task
      })
      store.save({ ...state, plan: { ...state.plan, status: 'dispatching', tasks } })
      return { started: started ? ['t1'] : [], skipped: [], errors: [] }
    },
    resume: async () => {
      calls.resumed += 1
      return { resumed: 1, skipped: 0, unchanged: false }
    },
    applyReceipt: (state, _taskId, receipt) => {
      calls.receipts += 1
      const tasks = state.plan.tasks.map((task) =>
        task.id === _taskId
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
  }
  const bridge = createBridge(deps)
  store.save(over.old ?? runOf(OLD_RUN, SESSION))
  store.save(runOf(NEW_RUN, SESSION, { plan: planOf(NEW_RUN, SESSION) }))
  store.save(
    runOf(FOREIGN_RUN, FOREIGN_SESSION, {
      plan: planOf(FOREIGN_RUN, FOREIGN_SESSION, { createdAt: NOW + 2000, tasks: [taskOf('t1')] }),
    }),
  )
  const enabled = await bridge.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(enabled.rejected, undefined, `启用失败：${enabled.rejected?.message ?? ''}`)
  return { dir, store, bridge, calls }
}

/** 落盘文件的原始字节（不做任何解析/序列化），用于「新 run 字节级不变」的判据。 */
function bytesOf(env: QaEnv, runId: string): Buffer {
  return readFileSync(join(env.dir, 'runs', `${runId}.json`))
}

function assertAllFilesUnchanged(env: QaEnv, before: { old: Buffer; fresh: Buffer; foreign: Buffer }, label: string): void {
  assert.equal(bytesOf(env, OLD_RUN).equals(before.old), true, `${label}：旧 run 文件必须逐字节不变`)
  assert.equal(bytesOf(env, NEW_RUN).equals(before.fresh), true, `${label}：最新 run 文件必须逐字节不变`)
  assert.equal(bytesOf(env, FOREIGN_RUN).equals(before.foreign), true, `${label}：别的会话 run 文件必须逐字节不变`)
}

function snapBytes(env: QaEnv): { old: Buffer; fresh: Buffer; foreign: Buffer } {
  return { old: bytesOf(env, OLD_RUN), fresh: bytesOf(env, NEW_RUN), foreign: bytesOf(env, FOREIGN_RUN) }
}

/* ───────────────────────── 1. 旧 run 操作：只改旧 run ───────────────────────── */

interface OldRunCase {
  name: string
  old?: RunState
  action: PanelAction
  confirm?: boolean
  assertOld: (state: RunState) => void
}

const pausedOld = (): RunState =>
  runOf(OLD_RUN, SESSION, {
    plan: planOf(OLD_RUN, SESSION, { status: 'paused', tasks: [taskOf('t1'), taskOf('t2')] }),
  })

const pausedTaskOld = (): RunState =>
  runOf(OLD_RUN, SESSION, {
    plan: planOf(OLD_RUN, SESSION, { tasks: [taskOf('t1', { status: 'paused' }), taskOf('t2')] }),
    taskPauses: { t1: { at: NOW - 1, from: 'pending' } },
  })

const OLD_RUN_CASES: OldRunCase[] = [
  { name: 'pause', action: { type: 'pause' }, assertOld: (s) => assert.equal(s.plan.status, 'paused') },
  {
    name: 'resumeTeam',
    old: pausedOld(),
    action: { type: 'resumeTeam' },
    assertOld: (s) => assert.notEqual(s.plan.status, 'paused', '旧 run 应离开暂停态'),
  },
  {
    name: 'cancelTask',
    action: { type: 'cancelTask', taskId: 't1' },
    confirm: true,
    assertOld: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'cancelled', '旧 run 的 t1 应被取消'),
  },
  {
    name: 'skipTask',
    action: { type: 'skipTask', taskId: 't1' },
    confirm: true,
    assertOld: (s) => assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'skipped', '旧 run 的 t1 应被跳过'),
  },
  {
    name: 'pauseTask',
    action: { type: 'pauseTask', taskId: 't1' },
    assertOld: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'paused', '旧 run 的 t1 应暂停')
      assert.ok(s.taskPauses?.t1 !== undefined, '旧 run 应记下 taskPauses.t1')
    },
  },
  {
    name: 'resumeTask',
    old: pausedTaskOld(),
    action: { type: 'resumeTask', taskId: 't1' },
    assertOld: (s) => {
      assert.equal(s.plan.tasks.find((t) => t.id === 't1')?.status, 'pending', '旧 run 的 t1 应恢复为 pending')
      assert.equal(s.taskPauses?.t1, undefined, '旧 run 的暂停记账应清除')
    },
  },
  {
    name: 'updateAcceptance',
    action: { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 42 # qa-r79' },
    confirm: true,
    assertOld: (s) =>
      assert.equal(
        s.plan.tasks.find((t) => t.id === 't1')?.acceptance,
        'exit 42 # qa-r79',
        '旧 run 的 t1 验收命令应更新',
      ),
  },
]

for (const c of OLD_RUN_CASES) {
  test(`AC-1/2 显式旧 runId 的 ${c.name} 只改旧 run，最新/别会话 run 文件逐字节不变`, async () => {
    const env = await setup({ old: c.old })
    const before = snapBytes(env)
    const oldBefore = before.old

    let result = await env.bridge.act(SESSION, c.action, OLD_RUN)
    if (c.confirm === true) {
      assert.equal(result.rejected?.code, 'CONFIRM_REQUIRED', `${c.name} 应先要求确认`)
      assert.ok(result.pendingId !== undefined, '应返回 pendingId')
      assert.equal(
        env.store.load(OLD_RUN)?.pendingConfirmation?.id,
        result.pendingId,
        '待确认记录必须落在旧 run 上',
      )
      assert.equal(env.store.load(NEW_RUN)?.pendingConfirmation, undefined, '待确认不得落到最新 run')
      result = await env.bridge.act(
        SESSION,
        { type: 'confirmPending', pendingId: result.pendingId as string },
        OLD_RUN,
      )
    }
    assert.equal(result.rejected, undefined, `${c.name} 不应被拒：${result.rejected?.message ?? ''}`)
    assert.equal(result.snapshot.runId, OLD_RUN, `${c.name} 返回的快照必须是旧 run`)
    assert.equal(bytesOf(env, OLD_RUN).equals(oldBefore), false, `${c.name} 必须真的改写旧 run 文件`)
    c.assertOld(env.store.load(OLD_RUN) as RunState)
    assert.equal(bytesOf(env, NEW_RUN).equals(before.fresh), true, `${c.name} 后最新 run 文件不得变`)
    assert.equal(bytesOf(env, FOREIGN_RUN).equals(before.foreign), true, `${c.name} 后别会话 run 文件不得变`)
  })
}

/* ───────────────────────── 2. NOT_FOUND 无副作用 ───────────────────────── */

test('AC-3 显式不存在 / 别会话 runId → NOT_FOUND，三个 run 文件逐字节不变且零副作用', async () => {
  const actions: PanelAction[] = [
    { type: 'pause' },
    { type: 'resumeTeam' },
    { type: 'dispatch' },
    { type: 'cancel' },
    { type: 'cancelTask', taskId: 't1' },
    { type: 'skipTask', taskId: 't1' },
    { type: 'pauseTask', taskId: 't1' },
    { type: 'resumeTask', taskId: 't1' },
    { type: 'updateAcceptance', taskId: 't1', acceptance: 'echo must-not-land' },
    { type: 'message', taskId: 't1', text: '不得发送' },
    { type: 'resume', taskId: 't1' },
    { type: 'receipt', taskId: 't1' },
  ]
  for (const bad of ['run-qa-absent', FOREIGN_RUN]) {
    const env = await setup()
    const before = snapBytes(env)
    for (const action of actions) {
      const res = await env.bridge.act(SESSION, action, bad)
      assert.equal(res.rejected?.code, 'NOT_FOUND', `${action.type} + ${bad} 必须 NOT_FOUND`)
      assert.equal(res.pendingId, undefined, `${action.type} + ${bad} 不得生成待确认记录`)
      assert.notEqual(
        (res.snapshot?.runId ?? '') === NEW_RUN,
        true,
        `${action.type} + ${bad} 不得把最新 run 的快照冒充目标 run`,
      )
    }
    assertAllFilesUnchanged(env, before, `${bad} NOT_FOUND`)
    assert.deepEqual(env.calls.dispatched, [], 'NOT_FOUND 不得派发任何 run')
    assert.equal(env.calls.resumed, 0, 'NOT_FOUND 不得继续任何成员')
    assert.deepEqual(env.calls.sent, [], 'NOT_FOUND 不得发出任何消息')
    assert.equal(env.calls.receipts, 0, 'NOT_FOUND 不得跑门禁/应用回执')
  }
})

test('AC-4 runId 为空串 / 空白 / 非字符串 → BAD_REQUEST，三个 run 文件字节不变', async () => {
  const env = await setup()
  const before = snapBytes(env)
  for (const bad of ['', '   ', 42, null, { id: OLD_RUN }, [OLD_RUN]] as unknown[]) {
    const res = await env.bridge.act(SESSION, { type: 'pause' }, bad as string)
    assert.equal(res.rejected?.code, 'BAD_REQUEST', `runId=${JSON.stringify(bad)} 应为 BAD_REQUEST`)
    assert.equal(res.pendingId, undefined, 'BAD_REQUEST 不得生成待确认记录')
  }
  assertAllFilesUnchanged(env, before, '非法 runId')
})

/* ───────────────────────── 3. 缺省 runId → 最新 run ───────────────────────── */

test('AC-5 runId 缺省仍作用最新 run：旧 run 文件不变，最新 run 被改', async () => {
  const env = await setup()
  const before = snapBytes(env)
  const freshBefore = before.fresh

  const paused = await env.bridge.act(SESSION, { type: 'pause' })
  assert.equal(paused.rejected, undefined, `缺省 pause 不应被拒：${paused.rejected?.message ?? ''}`)
  assert.equal(paused.snapshot.runId, NEW_RUN, '缺省动作的结果快照应为最新 run')
  assert.equal(env.store.load(NEW_RUN)?.plan.status, 'paused', '缺省 pause 应暂停最新 run')
  assert.equal(bytesOf(env, NEW_RUN).equals(freshBefore), false, '最新 run 文件应被改写')
  assert.equal(bytesOf(env, OLD_RUN).equals(before.old), true, '旧 run 文件不得变')
  assert.equal(bytesOf(env, FOREIGN_RUN).equals(before.foreign), true, '别会话 run 文件不得变')

  // 缺省的待确认同样挂到最新 run
  const env2 = await setup()
  const before2 = snapBytes(env2)
  const pending = await env2.bridge.act(SESSION, {
    type: 'updateAcceptance',
    taskId: 't1',
    acceptance: 'exit 7',
  })
  assert.equal(pending.rejected?.code, 'CONFIRM_REQUIRED')
  assert.equal(env2.store.load(NEW_RUN)?.pendingConfirmation?.id, pending.pendingId, '缺省待确认挂到最新 run')
  assert.equal(env2.store.load(OLD_RUN)?.pendingConfirmation, undefined, '旧 run 不得有待确认')
  const confirmed = await env2.bridge.act(
    SESSION,
    { type: 'confirmPending', pendingId: pending.pendingId as string },
    NEW_RUN,
  )
  assert.equal(confirmed.rejected, undefined, `带最新 runId 确认应成功：${confirmed.rejected?.message ?? ''}`)
  assert.equal(
    env2.store.load(NEW_RUN)?.plan.tasks.find((t) => t.id === 't1')?.acceptance,
    'exit 7',
    '最新 run 的验收应更新',
  )
  assert.equal(bytesOf(env2, OLD_RUN).equals(before2.old), true, '旧 run 文件不得变')
})

/* ───────────────────────── 4. adapter /act 透传 runId ───────────────────────── */

interface HttpReply {
  status: number
  body: any
}

function httpAdapter(routes: HttpRoute[]): (method: string, url: string, body?: unknown) => Promise<HttpReply> {
  const registered: Array<{ kind: string; path: string; handler: Function }> = []
  const ctx = {
    get: (name: string) =>
      name === 'webServer' ? { register: (route: never) => void registered.push(route) } : undefined,
  } as unknown as HostContext
  registerHttpRoutes(ctx, routes, '/api/auto-team')
  assert.equal(registered.length, 1, '宿主 WebRoute 没有 method，必须合并成一条 prefix 路由')
  return async (method: string, url: string, body?: unknown): Promise<HttpReply> => {
    const listeners = new Map<string, Function>()
    let sent = ''
    const req = {
      method,
      url,
      on(event: string, listener: Function) {
        listeners.set(event, listener)
      },
    }
    const res = {
      statusCode: 0,
      setHeader() {},
      end(chunk?: string) {
        sent = chunk ?? ''
      },
    }
    const done = (registered[0]?.handler as Function)(req, res)
    if (body !== undefined) {
      listeners.get('data')?.(typeof body === 'string' ? body : JSON.stringify(body))
    }
    listeners.get('end')?.()
    await done
    return { status: res.statusCode, body: JSON.parse(sent) as any }
  }
}

test('AC-6 adapter /act 读 body.runId 并透传：旧 run 生效、缺省=最新、跨会话 NOT_FOUND、非字符串 BAD_REQUEST', async () => {
  const env = await setup()
  const routes = buildHttpRoutes({ bridge: env.bridge, defaultSessionId: () => SESSION })
  const invoke = httpAdapter(routes)
  const before = snapBytes(env)

  // 1) 显式旧 runId → 只改旧 run
  const r1 = await invoke('POST', '/api/auto-team/act', {
    sessionId: SESSION,
    action: { type: 'pauseTask', taskId: 't1' },
    runId: OLD_RUN,
  })
  assert.equal(r1.status, 200, '合法 runId 的 POST /act 应 200')
  assert.equal(r1.body.data?.rejected, undefined, `路由不应拒绝合法 runId：${JSON.stringify(r1.body.data?.rejected)}`)
  assert.equal(r1.body.data.snapshot.runId, OLD_RUN, '路由结果快照必须是旧 run')
  assert.equal(
    env.store.load(OLD_RUN)?.plan.tasks.find((t) => t.id === 't1')?.status,
    'paused',
    '旧 run 的 t1 应被 pauseTask 暂停',
  )
  assert.equal(bytesOf(env, NEW_RUN).equals(before.fresh), true, '最新 run 文件字节不变')
  assert.equal(bytesOf(env, OLD_RUN).equals(before.old), false, '旧 run 文件应已被改写')

  // 2) 缺省 runId → 最新 run
  const r2 = await invoke('POST', '/api/auto-team/act', {
    sessionId: SESSION,
    action: { type: 'pause' },
  })
  assert.equal(r2.status, 200)
  assert.equal(r2.body.data?.rejected, undefined)
  assert.equal(r2.body.data.snapshot.runId, NEW_RUN, '缺省 runId 应作用最新 run')
  assert.equal(env.store.load(NEW_RUN)?.plan.status, 'paused')

  // 3) runId 属于别的会话 → NOT_FOUND，无任何落盘变化
  const mid = snapBytes(env)
  const r3 = await invoke('POST', '/api/auto-team/act', {
    sessionId: SESSION,
    action: { type: 'cancelTask', taskId: 't1' },
    runId: FOREIGN_RUN,
  })
  assert.equal(r3.status, 200, '业务失败走 200 + data.rejected')
  assert.equal(r3.body.data?.rejected?.code, 'NOT_FOUND', '别会话 runId 必须 NOT_FOUND')
  assert.notEqual((r3.body.data?.snapshot?.runId ?? '') === NEW_RUN, true, '不得回退为最新 run 的快照')
  assertAllFilesUnchanged(env, mid, 'adapter 跨会话 runId')

  // 4) runId 不是字符串（路由原样透传给 bridge 的形状校验）→ BAD_REQUEST
  const r4 = await invoke('POST', '/api/auto-team/act', {
    sessionId: SESSION,
    action: { type: 'pause' },
    runId: 123,
  })
  assert.equal(r4.status, 200)
  assert.equal(r4.body.data?.rejected?.code, 'BAD_REQUEST', '非字符串 runId 必须 BAD_REQUEST')
  assertAllFilesUnchanged(env, mid, 'adapter 非字符串 runId')

  // 5) 空串 runId 也不得被当作缺省：BAD_REQUEST，最新 run 仍是 paused 不被二次改写
  const r5 = await invoke('POST', '/api/auto-team/act', {
    sessionId: SESSION,
    action: { type: 'resumeTeam' },
    runId: '',
  })
  assert.equal(r5.body.data?.rejected?.code, 'BAD_REQUEST', '空串 runId 必须 BAD_REQUEST（不得当成缺省）')
  assertAllFilesUnchanged(env, mid, 'adapter 空串 runId')

  // 6) GET snapshot?runId= 命中旧 run，且 paused 来自该 run 自身
  const getOld = await invoke('GET', `/api/auto-team/snapshot?sessionId=${SESSION}&runId=${OLD_RUN}`)
  assert.equal(getOld.status, 200)
  assert.equal(getOld.body.data.runId, OLD_RUN)
  assert.equal(getOld.body.data.paused, false, '旧 run 未暂停（只有 t1 被 pauseTask）')
  const getNew = await invoke('GET', `/api/auto-team/snapshot?sessionId=${SESSION}&runId=${NEW_RUN}`)
  assert.equal(getNew.body.data.runId, NEW_RUN)
  assert.equal(getNew.body.data.paused, true, '最新 run 已 pause → paused 必须为 true')
})

/* ───────────────────────── 5. 客户端：选中旧 run 的写动作带 runId ───────────────────────── */

test('AC-9 待确认按目标 run 归属（跨 run 核销 NOT_FOUND 且字节不变）；dispatch 显式旧 runId 只派旧 run', async () => {
  const env = await setup()
  const before = snapBytes(env)
  const pending = await env.bridge.act(
    SESSION,
    { type: 'updateAcceptance', taskId: 't1', acceptance: 'exit 9 # old' },
    OLD_RUN,
  )
  assert.equal(pending.rejected?.code, 'CONFIRM_REQUIRED')
  assert.ok(pending.pendingId !== undefined, '旧 run 的待确认应返回 pendingId')
  const mid = snapBytes(env)
  assert.equal(env.store.load(OLD_RUN)?.pendingConfirmation?.id, pending.pendingId, 'pending 存在旧 run 上')
  assert.equal(env.store.load(NEW_RUN)?.pendingConfirmation, undefined, 'pending 不能同时出现在新 run')

  // 拿旧 run 的 pendingId 去新 run 确认 → NOT_FOUND，且两个 run 字节都不变（旧 run 的 pending 仍在）
  const misplaced = await env.bridge.act(
    SESSION,
    { type: 'confirmPending', pendingId: pending.pendingId as string },
    NEW_RUN,
  )
  assert.equal(misplaced.rejected?.code, 'NOT_FOUND', 'pending 归属不属于目标 run → NOT_FOUND')
  assertAllFilesUnchanged(env, mid, '跨 run 核销 pending')

  // 用正确 runId 确认 → 只改旧 run
  const ok = await env.bridge.act(
    SESSION,
    { type: 'confirmPending', pendingId: pending.pendingId as string },
    OLD_RUN,
  )
  assert.equal(ok.rejected, undefined, `旧 run 确认应成功：${ok.rejected?.message ?? ''}`)
  assert.equal(ok.snapshot.runId, OLD_RUN, '确认结果快照是旧 run')
  assert.equal(
    env.store.load(OLD_RUN)?.plan.tasks.find((t) => t.id === 't1')?.acceptance,
    'exit 9 # old',
    '旧 run 的验收应已更新',
  )
  assert.equal(env.store.load(OLD_RUN)?.pendingConfirmation, undefined, '旧 run 的 pending 应已核销')
  assert.equal(bytesOf(env, NEW_RUN).equals(before.fresh), true, '最新 run 文件字节不变')
  assert.equal(bytesOf(env, FOREIGN_RUN).equals(before.foreign), true, '别会话 run 文件字节不变')

  // dispatch 显式旧 runId：只派旧 run
  const env2 = await setup()
  const b2 = snapBytes(env2)
  const d = await env2.bridge.act(SESSION, { type: 'dispatch' }, OLD_RUN)
  assert.equal(
    d.rejected,
    undefined,
    `显式旧 run 的 dispatch 不应被拒：${d.rejected?.code ?? ''} ${d.rejected?.message ?? ''}`,
  )
  assert.deepEqual(env2.calls.dispatched, [OLD_RUN], 'dispatch 只应作用于旧 run')
  assert.equal(d.snapshot.runId, OLD_RUN, 'dispatch 结果快照是旧 run')
  assert.equal(bytesOf(env2, OLD_RUN).equals(b2.old), false, '旧 run 应已被 dispatch 改写')
  assert.equal(bytesOf(env2, NEW_RUN).equals(b2.fresh), true, '最新 run 文件不得变')
  assert.equal(bytesOf(env2, FOREIGN_RUN).equals(b2.foreign), true, '别会话 run 文件不得变')
})

const UI_SESSION = 'sess-r79-qa-ui'
const UI_OLD = 'run-qa-ui-old'
const UI_NEW = 'run-qa-ui-new'

function uiSummary(runId: string, plannedAt: number): Record<string, unknown> {
  return {
    runId,
    sessionId: UI_SESSION,
    createdAt: plannedAt,
    plannedAt,
    status: 'dispatching',
    tasks: 1,
    done: 0,
    ongoing: 1,
  }
}

function uiSnapshot(runId: string, paused: boolean): PanelSnapshot {
  return {
    enabled: true,
    runId,
    planStatus: 'dispatching',
    plannedAt: NOW,
    paused,
    pausedAt: paused ? NOW - 10 : undefined,
    tasks: [taskOf(`${runId}-t1`, { title: `任务 ${runId}`, status: 'running' })],
    members: [],
    messages: [],
    routeAudits: [],
    roles: [{ id: 'dev', name: '全栈工程师' }],
    activity: [],
    runs: [uiSummary(UI_NEW, NOW + 1000), uiSummary(UI_OLD, NOW)],
  } as unknown as PanelSnapshot
}

test('AC-7 客户端 store：选中旧 run 后 run 级动作 POST body 带该 runId；会话级动作不带；回跟随最新后不带', async () => {
  const requests: Array<{ method: string; path: string; body: any }> = []
  const fetchImpl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), 'http://127.0.0.1')
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    requests.push({ method, path: `${url.pathname}${url.search}`, body })
    let payload: unknown
    if (url.pathname.endsWith('/snapshot')) {
      const runId = url.searchParams.get('runId') ?? UI_NEW
      payload = { data: uiSnapshot(runId, runId === UI_OLD) }
    } else if (url.pathname.endsWith('/act')) {
      const runId: string = body?.runId ?? UI_NEW
      payload = { data: { snapshot: uiSnapshot(runId, runId === UI_OLD), notices: [] } }
    } else {
      payload = { error: `unexpected ${url.pathname}` }
    }
    return { ok: true, status: 200, json: async () => payload } as unknown as Response
  }
  const api = createPanelApi({ fetchImpl: fetchImpl as never })
  const store = createPanelStore(api, { sessionId: UI_SESSION, idleMs: 3_600_000, activeMs: 3_600_000 })
  const off = store.subscribe(() => {})
  try {
    await store.refresh()
    assert.equal(store.getView().snapshot?.runId, UI_NEW, '缺省快照是最新 run')
    const firstSnapshot = requests.filter((r) => r.path.includes('/snapshot')).at(-1)
    assert.ok(firstSnapshot !== undefined && firstSnapshot.path.includes('runId=') === false, '未选中时 snapshot 不带 runId')

    store.selectRun(UI_OLD)
    // 变异自检 M3 补强：刚选中旧 run、旧 run 快照还没回来时，snapshot 仍是新 run；
    // 此刻的 run 级动作必须按 selectedRunId 路由，而不是按过期的 snapshot.runId。
    assert.equal(store.getView().selectedRunId, UI_OLD, 'selectRun 立即生效')
    assert.equal(store.getView().snapshot?.runId, UI_NEW, '旧 run 的快照尚未返回，snapshot 仍是新 run')
    const early = await store.act({ type: 'pauseTask', taskId: `${UI_OLD}-t1` })
    assert.equal(early.error, undefined, `选中后立即 act 不应失败：${early.error ?? ''}`)
    const earlyReq = requests.filter((r) => r.method === 'POST').at(-1)
    assert.ok(earlyReq !== undefined, '选中后立即 act 应发出 POST /act')
    assert.equal(
      earlyReq.body.runId,
      UI_OLD,
      'selectedRunId 必须优先于过期 snapshot.runId（否则会把动作打到新 run）',
    )
    await store.refresh()
    assert.equal(store.getView().selectedRunId, UI_OLD)
    assert.equal(store.getView().snapshot?.runId, UI_OLD, '选中旧 run 后快照来自旧 run')
    const oldSnapshotReq = requests.filter((r) => r.path.includes('/snapshot')).at(-1)
    assert.ok(oldSnapshotReq !== undefined && oldSnapshotReq.path.includes(`runId=${UI_OLD}`), 'refresh 以选中的旧 run 为查询目标')
    assert.equal(store.getView().snapshot?.paused, true, '旧 run 的 paused 来自旧 run 自身快照')

    // run 级动作（不显式传 runId）必须自动带上选中的旧 run
    const res = await store.act({ type: 'pauseTask', taskId: `${UI_OLD}-t1` })
    assert.equal(res.error, undefined, `store.act 不应失败：${res.error ?? ''}`)
    const actReq = requests.filter((r) => r.method === 'POST').at(-1)
    assert.ok(actReq !== undefined, '应有 POST /act 请求')
    assert.equal(actReq.body.runId, UI_OLD, '选中旧 run 时 run 级动作的请求体必须带该 runId')
    assert.equal(actReq.body.action.type, 'pauseTask')
    assert.equal(store.getView().snapshot?.runId, UI_OLD, 'act 返回旧 run 快照后视图保持在旧 run')
    assert.equal(store.getView().selectedRunId, UI_OLD, '选中不被 act 重置')

    // 会话级动作即使正选中旧 run 也不得带 runId
    await store.act({ type: 'toggle', enabled: false })
    const sessionReq = requests.filter((r) => r.method === 'POST').at(-1)
    assert.ok(sessionReq !== undefined)
    assert.equal(sessionReq.body.action.type, 'toggle')
    assert.equal(Object.prototype.hasOwnProperty.call(sessionReq.body, 'runId'), false, '会话级动作不得发送 runId')

    // 再点当前卡（或显式 null）→ 回到跟随最新
    store.selectRun(null)
    await store.refresh()
    assert.equal(store.getView().selectedRunId, null, '回到未选中（跟随最新）')
    assert.equal(store.getView().snapshot?.runId, UI_NEW, '跟随最新后快照是新 run')
    const latestReq = requests.filter((r) => r.path.includes('/snapshot')).at(-1)
    assert.ok(latestReq !== undefined && latestReq.path.includes('runId=') === false, '回跟随最新后 refresh 不带 runId')
    assert.equal(store.getView().snapshot?.paused, false, '最新 run 的 paused 来自最新 run 自身快照')
  } finally {
    off()
    store.dispose()
  }
})

/* ───────────────────────── 6. 客户端静态 + 纯函数：historyDrillIn 只读 / paused 来自查看的 run ───────────────────────── */

function flat(source: string): string {
  return source.replace(/\s+/g, ' ')
}

test('AC-8 客户端静态/纯函数：historyDrillIn 只读、paused 与动作路由自正在查看的 run', () => {
  const tasksTab = flat(readFileSync(new URL('../src/client/tabs/TasksTab.tsx', import.meta.url), 'utf8'))
  const panel = flat(readFileSync(new URL('../src/client/Panel.tsx', import.meta.url), 'utf8'))

  // 1) viewedRunId 与「历史上只读」唯一判据
  assert.ok(tasksTab.includes('const historicalRunId = historyDrillIn ? requestedRunId : null'), '历史只读判定必须来自 historyDrillIn')
  assert.ok(tasksTab.includes("const viewedRunId = historyDrillIn ? requestedRunId : (snapshot?.runId ?? '')"), '正在查看的 run = 顶部所选快照的 run')
  assert.ok(tasksTab.includes('void actFeedback(props.act, action, viewedRunId)'), '任务动作必须把 viewedRunId 交给 act')
  // 2) historyDrillIn 只读：任务动作与暂停/继续入口在历史视图必须是 undefined
  assert.ok(tasksTab.includes('const onTaskAction = historicalRunId === null ? runTaskAction : undefined'), '历史 drill-in 不得提供任务写入口')
  assert.ok(
    tasksTab.includes('onTogglePause={historicalRunId === null && !closedRun ? props.onTogglePause : undefined}'),
    '历史 drill-in（以及已关闭 run）不得提供团队暂停/继续入口',
  )
  // 3) paused 来自正在查看的 run：非历史视图取 detail.paused（detail 由所选快照 buildRunDetail 得到）
  assert.ok(
    tasksTab.includes('paused={historicalRunId === null ? detail.paused === true : false}'),
    'RunHeader 的 paused 必须来自正在查看的 run 的详情，历史视图不得借用快照暂停态',
  )
  assert.ok(tasksTab.includes('buildRunDetail({ snapshot: snapshot ?? null })'), '非历史视图的 detail 由当前所选快照装配')
  // 4) Panel：暂停/继续目标在请求发出时捕获，并显式交给 actFeedback；确认/拒绝带 pending 所属 runId
  assert.ok(panel.includes('const paused = snapshot?.paused === true'), 'Panel 的 paused 取自当前所选快照')
  assert.ok(panel.includes('const targetRunId = snapshot?.runId'), '暂停/继续目标必须是当前所选 run 的 runId')
  assert.ok(
    panel.includes("actFeedback( act, { type: paused ? 'resumeTeam' : 'pause' } as ClientAction, targetRunId, )"),
    '暂停/继续必须把 targetRunId 作为第三参交给 actFeedback',
  )
  assert.ok(panel.includes('snapshot?.pendingConfirmation?.runId'), '确认/拒绝必须带上 pendingConfirmation 所属 runId')

  // 5) 纯函数层：buildRunDetail 的 paused 只来自传入快照（选中旧 run 的快照 → 旧 run 的暂停态）
  const detailOld = buildRunDetail({ snapshot: uiSnapshot(UI_OLD, true) })
  assert.ok(detailOld !== null, '旧 run 快照应能装配出详情')
  assert.equal(detailOld.paused, true, '选中旧 run（暂停中）→ 详情 paused=true')
  const detailNew = buildRunDetail({ snapshot: uiSnapshot(UI_NEW, false) })
  assert.ok(detailNew !== null, '最新 run 快照应能装配出详情')
  assert.equal(detailNew.paused, false, '最新 run（未暂停）→ 详情 paused=false')
  assert.notEqual(detailOld.runId, detailNew.runId, '两个 run 的详情各自独立')
})
