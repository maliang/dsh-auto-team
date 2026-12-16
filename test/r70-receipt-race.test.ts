/**
 * r70 t20：同任务并发回执竞态回归（事故：r70 实跑 t12 停在 status=gate + evidence exit 0 +
 * autoReceipt exit 0，7 分钟无人自愈，队长手工重跑 auto_team_receipt 才恢复）。
 *
 * 三条被测不变量（每条都配了会红的变异说明）：
 *  ① 回执入口按 runId+taskId 在途去重：成员回执门禁进行中，第二路（宿主代跑）回执
 *     直接拒绝，门禁只跑一次。**变异 ①**：删掉 bridge.ts `receiptInflight` 守卫 →
 *     本用例第二路会进 gate，gateRuns 计数 2 → 红。
 *  ② 门禁异常 catch / 空验收回退只认最新落盘状态：任务在 await 期间已落 review 时，
 *     不得用调用时快照（status=gate）覆盖。**变异 ②**：把 revertGateIfStillHeld 改回
 *     `saveState(withTask(gateState, ..., task.status))` → 本用例最终 status=gate → 红。
 *     注：这里用无锁 store（老测试桩形状）制造两路真并发，并让第二路门禁抛错/空验收。
 *  ③ runAutoReceipt 成功判定以「本次 act 真的跑了门禁（act 返回的 notices[0] 为「门禁通过/
 *     未通过…」）且任务从 running 推进到非 running 的收口态、evidence.at >= 进入 act 的时刻」
 *     为准：任务在 act 之前/期间已被别的路落成 done（act 幂等返回 accept，不跑门禁），
 *     哪怕盘上已有别的路写的新鲜 evidence，也不算本次成功。**变异 ③**：把 index.ts gt
 *     succeeded 改回 `rejected===undefined && evidence!==undefined && status!=='running'`
 *     → ③a 会写 autoReceipt + 「宿主代跑门禁」账本 → 红。正向对照（真跑门禁 exit 0 → done
 *     + autoReceipt）保证新判据不是永假；r45 ②b/⑥（exit 3 → rework/failed 仍写 autoReceipt）
 *     保证失败收口不被误伤。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge } from '../src/host/bridge.ts'
import { apply } from '../src/host/index.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import type { HostMember } from '../src/host/team/watcher.ts'
import type { MemberBinding, Plan, PlanTask, TaskStatus } from '../src/shared/types.ts'

const SESSION = 'sess-r70-receipt-race'
const RUN = 'run-r70-receipt-race'
const MEMBER_ID = 'm-race-1'
const MEMBER_NAME = 'dev-t1-race'
/** 另一份 run：只用来占住（bridge 全局共享的）门禁队列，避免它的保存覆盖被测 run 的状态。 */
const SESSION_BLOCK = 'sess-r70-receipt-race-block'
const RUN_BLOCK = 'run-r70-receipt-race-block'
/** 固定成过去的时间：用来标记「陈旧 evidence」（远早于真实 Date.now 的 startedAt）。 */
const STALE_AT = 1_760_000_000_000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** acceptance：node 写计数文件再以指定退出码结束；延迟模拟「门禁正在跑」的 in-flight 窗口。 */
function gateScript(counterFile: string, exitCode: number, delayMs = 0): string {
  const body = `require('fs').appendFileSync('${counterFile}','x');process.exit(${exitCode})`
  const inner = delayMs > 0 ? `setTimeout(function(){${body}},${delayMs})` : body
  return `node -e "${inner}"`
}

function gateRuns(counterFile: string): number {
  if (!existsSync(counterFile)) return 0
  return readFileSync(counterFile, 'utf8').split('x').length - 1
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

function planOf(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: STALE_AT,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...overrides,
  }
}

function bindingOf(overrides: Partial<MemberBinding> = {}): MemberBinding {
  return {
    taskId: 't1',
    roleId: 'dev',
    memberId: MEMBER_ID,
    name: MEMBER_NAME,
    spawnedAt: STALE_AT + 100,
    ...overrides,
  }
}

function stateOf(tasks: PlanTask[], bindings: MemberBinding[] = [], plan: Partial<Plan> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: planOf(tasks, plan),
    plannedAt: STALE_AT,
    messages: [],
    bindings,
    routeAudits: [],
  }
}

function evidenceOf(taskId: string, exitCode: number, at: number): NonNullable<PlanTask['evidence']> {
  return { taskId, command: 'stale-gate', exitCode, tail: '', artifacts: [], at }
}

function stateTask(store: RunsStore, taskId: string, runId = RUN): PlanTask {
  const state = store.load(runId)
  assert.ok(state, 'run 必须仍在盘上')
  const task = state.plan.tasks.find((item) => item.id === taskId)
  assert.ok(task, `任务 ${taskId} 必须存在`)
  return task
}

/** 直接改某任务的状态（模拟「另一路回执 / 验收已把任务推进到终态」）。 */
function patchTask(store: RunsStore, taskId: string, patch: Partial<PlanTask>): void {
  const state = store.load(RUN)
  assert.ok(state, 'run 必须仍在盘上')
  store.save({
    ...state,
    plan: {
      ...state.plan,
      tasks: state.plan.tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task)),
    },
  })
}

async function waitFor<T>(read: () => T | undefined, what: string, timeoutMs = 5000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${what}`)
    await sleep(10)
  }
}

/* ───────────────────────────── ① 在途去重：第二路回执被拒，门禁只跑一次 ───────────────────────────── */

function makeDirectBridge(
  dir: string,
  store: RunsStore,
  gate: { cwd: string; artifactsDir: string; timeoutMs?: number } = { cwd: dir, artifactsDir: join(dir, 'artifacts') },
) {
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => STALE_AT })
  roles.seed()
  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt,
    sendMessage: async () => ({ ok: true }),
    gate,
    now: () => STALE_AT,
    interruptMember: async () => ({ ok: true }),
  })
  bridge.setEnabled(SESSION, true)
  return bridge
}

test('r70 t20 ①：成员回执门禁进行中，第二路回执被拒（不重复跑门禁），任务落 done 不回 gate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r70-claim-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const counter = join(dir, 'gate.count')
    store.save(stateOf([taskOf('t1', 'running', { acceptance: gateScript(counter, 0, 250), memberId: MEMBER_ID })], [bindingOf()]))
    // 无锁 store（老测试桩形状）：两路 receipt 真的会在 gate await 期间重叠 —— 事故现场的形状。
    store.withRunLock = async (_runId, fn) => await fn()
    const bridge = makeDirectBridge(dir, store)

    const first = bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    await waitFor(() => (stateTask(store, 't1').status === 'gate' ? true : undefined), '第一路回执把 t1 落成 gate')

    const second = await bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    assert.equal(second.rejected?.code, 'BAD_REQUEST', '第二路并发回执必须先被入口拒绝')
    assert.match(second.rejected?.message ?? '', /正在执行门禁|另一条回执尚未结束/)

    const settled = await first
    assert.equal(settled.rejected, undefined, '第一路回执必须正常收口')
    assert.equal(gateRuns(counter), 1, '同一任务并发的第二路回执不得再跑一遍门禁（删掉 receiptInflight 守卫 → 计数 2，红）')
    const final = stateTask(store, 't1')
    assert.equal(final.status, 'done', '门禁 exit 0（无 src 写域）→ 任务必须落 done，不得悬在 gate')
    assert.equal(final.evidence?.exitCode, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ───────────────────────────── ② 门禁异常 / 空验收的回退只认最新落盘状态 ───────────────────────────── */

test('r70 t20 ②a：第二路门禁抛错时 catch 不回退已落 review 的任务（不得写回 gate）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r70-revert-throw-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const counter = join(dir, 't0.count')
    // 另一份 run 里的 b1 占住门禁队列（bridge 的 gateChain 全局共享）：t1 的回执排在它后面，
    // 期间 t1 被另一路（成员回执）推进到 review。用别的 run 当阻塞者，是因为它的收口保存
    // 不会带 t1 的陈旧快照把 review 覆盖掉（无锁形状下同 run 的陈旧保存本身就会丢更新）。
    store.save(
      stateOf([taskOf('b1', 'running', { acceptance: gateScript(counter, 0, 300) })], [], {
        runId: RUN_BLOCK,
        sessionId: SESSION_BLOCK,
      }),
    )
    // t1 进入本次 act 时看到的是「第一路回执已写好的 gate + 已有 evidence」
    store.save(stateOf([taskOf('t1', 'gate', { acceptance: 'exit 0', evidence: evidenceOf('t1', 0, STALE_AT) })]))
    let timeoutReads = 0
    const gate = {
      cwd: dir,
      artifactsDir: join(dir, 'artifacts'),
      // 第一路（t0）正常读超时；第二路（t1 排到队后）读 timeoutMs 时抛错 —— 模拟「第二路门禁异常」
      get timeoutMs(): number {
        timeoutReads += 1
        if (timeoutReads > 1) throw new Error('boom-gate-t1')
        return 5000
      },
    }
    store.withRunLock = async (_runId, fn) => await fn()
    const bridge = makeDirectBridge(dir, store, gate)
    bridge.setEnabled(SESSION_BLOCK, true)

    const p0 = bridge.act(SESSION_BLOCK, { type: 'receipt', taskId: 'b1' }, RUN_BLOCK)
    await waitFor(() => (stateTask(store, 'b1', RUN_BLOCK).status === 'gate' ? true : undefined), 'b1 占住门禁队列')
    const p1 = bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    // 让 p1 的同步段跑完：读到 gate、saveState(gateState)、排到 b1 的门禁后面
    await sleep(40)
    assert.equal(stateTask(store, 't1').status, 'gate', 'p1 此刻仍应为 gate（正在排队）')

    // 模拟第一路回执已把 t1 落成 review：任务已离开 gate
    patchTask(store, 't1', { status: 'review' })

    const r0 = await p0
    assert.equal(r0.rejected, undefined, 'b1 门禁应正常通过')
    const r1 = await p1
    assert.equal(r1.rejected?.code, 'BAD_REQUEST')
    assert.match(r1.rejected?.message ?? '', /门禁执行失败：boom-gate-t1/)
    const final = stateTask(store, 't1')
    assert.equal(final.status, 'review', 'catch 回退必须基于最新落盘状态：已离开 gate 的 review 不得写回 gate（旧代码会落回调用时的 gate）')
    assert.equal(final.evidence?.exitCode, 0, '回退跳过时 evidence 也不得被覆盖')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('r70 t20 ②b：第二路空验收门禁失败时，回退同样不得覆盖已落 review 的任务', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r70-revert-empty-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const counter = join(dir, 't0.count')
    store.save(
      stateOf([taskOf('b1', 'running', { acceptance: gateScript(counter, 0, 250) })], [], {
        runId: RUN_BLOCK,
        sessionId: SESSION_BLOCK,
      }),
    )
    store.save(stateOf([taskOf('t1', 'gate', { acceptance: '   ', evidence: evidenceOf('t1', 0, STALE_AT) })]))
    store.withRunLock = async (_runId, fn) => await fn()
    const bridge = makeDirectBridge(dir, store)
    bridge.setEnabled(SESSION_BLOCK, true)

    const p0 = bridge.act(SESSION_BLOCK, { type: 'receipt', taskId: 'b1' }, RUN_BLOCK)
    await waitFor(() => (stateTask(store, 'b1', RUN_BLOCK).status === 'gate' ? true : undefined), 'b1 占住门禁队列')
    const p1 = bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN)
    await sleep(40)
    assert.equal(stateTask(store, 't1').status, 'gate')

    patchTask(store, 't1', { status: 'review' })

    const r0 = await p0
    assert.equal(r0.rejected, undefined, 'b1 门禁应正常通过')
    const r1 = await p1
    assert.equal(String(r1.rejected?.code), 'GATE_FAILED', '空验收必须明确回 GATE_FAILED，不能装作成功')
    assert.match(r1.rejected?.message ?? '', /没有验收命令/)
    const final = stateTask(store, 't1')
    assert.equal(final.status, 'review', '空验收回退同样只认最新落盘：review 不得被写回 gate')
    assert.equal(final.evidence?.exitCode, 0, '空验收分支跳过回退时不得改写 evidence')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ───────────────────────────── ③ 真实 apply()：runAutoReceipt 成功判定 ───────────────────────────── */

interface FakeAgent {
  id: string
  name: string
  ctx: { on: (event: string, listener: (...args: unknown[]) => void) => void }
}

interface FakeRes {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (text: string) => void
}

type RouteDef = { kind: string; path: string; handler: (req: EventEmitter, res: FakeRes) => Promise<void> }

interface Harness {
  ctx: Record<string, unknown>
  memberEvents: Map<string, Map<string, Array<(...args: unknown[]) => void>>>
  routes: RouteDef[]
  disposers: Array<() => void | Promise<void>>
  warnings: string[]
  emitMember(memberId: string, event: string, payload: unknown): void
  act(sessionId: string, action: unknown): Promise<{ data?: unknown; error?: string; status?: number }>
  close(): Promise<void>
}

/** 精简版假宿主：只装 apply() 真正读取的服务（沿用 r45 的真实 apply() 夹具形状）。 */
function makeHarness(options: { members?: HostMember[] } = {}): Harness {
  const members = (options.members ?? [{ id: MEMBER_ID, name: MEMBER_NAME, status: 'running' }]).map((m) => ({ ...m }))
  const memberEvents = new Map<string, Map<string, Array<(...args: unknown[]) => void>>>()
  const routes: RouteDef[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const warnings: string[] = []
  const agents = new Map<string, FakeAgent>()

  function memberAgent(id: string): FakeAgent | undefined {
    const row = members.find((member) => member.id === id)
    if (!row) return undefined
    const existing = agents.get(id)
    if (existing) return existing
    const per = new Map<string, Array<(...args: unknown[]) => void>>()
    memberEvents.set(id, per)
    const agent: FakeAgent = {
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
    webServer: { register: (spec: RouteDef) => void routes.push(spec) },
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
        throw new Error('本用例不派发成员')
      },
      sendMessage: async () => {},
    },
    llm: { resolveCallConfig: (config: unknown) => config },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    effect: (dispose: () => void | Promise<void>) => void disposers.push(dispose),
    on: () => {},
    logger: { warn: (text: string) => void warnings.push(text), info: () => {} },
  }

  return {
    ctx,
    memberEvents,
    routes,
    disposers,
    warnings,
    emitMember(memberId, event, payload) {
      for (const listener of memberEvents.get(memberId)?.get(event) ?? []) listener(payload)
    },
    async act(sessionId, action) {
      const route = routes.find((candidate) => candidate.path === '/api/auto-team' && candidate.kind === 'prefix')
      assert.ok(route, 'apply() 必须注册 /api/auto-team 路由')
      const request = new EventEmitter() as EventEmitter & { url: string; method: string }
      request.url = '/api/auto-team/act'
      request.method = 'POST'
      const pending = new Promise<{ data?: unknown; error?: string; status?: number }>((resolve) => {
        const res: FakeRes = {
          statusCode: 0,
          setHeader: () => {},
          end: (text: string) => resolve(JSON.parse(text) as { data?: unknown; error?: string; status?: number }),
        }
        void route.handler(request, res)
      })
      request.emit('data', Buffer.from(JSON.stringify({ sessionId, action })))
      request.emit('end')
      return pending
    },
    async close() {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          await dispose()
        } catch {
          /* 单个 disposer 失败不影响断言 */
        }
      }
    },
  }
}

function openHarness(): { h: Harness; home: string; store: RunsStore } {
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r70-auto-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  try {
    const h = makeHarness()
    apply(h.ctx as never, { workspace: home })
    return { h, home, store: new RunsStore(join(home, '.dsh/auto-team/runs')) }
  } finally {
    process.env.HOME = previousHome
  }
}

/** 真 apply() + 真 RunsStore 的播种：toggle → save → resume → 成员级订阅 → 工作推进信号。 */
async function seedRun(h: Harness, store: RunsStore, task: PlanTask): Promise<void> {
  const toggled = await h.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(toggled.error, undefined, `toggle 必须受理：${toggled.error ?? ''}`)
  store.save(stateOf([task], [bindingOf({ taskId: task.id })]))
  const resumed = await h.act(SESSION, { type: 'resume' })
  assert.equal((resumed.data as { rejected?: unknown } | undefined)?.rejected, undefined, 'resume 必须受理')
  assert.ok(h.memberEvents.get(MEMBER_ID)?.has('agent/status'), '成员级 agent/status 订阅未装到 agent.ctx')
  h.emitMember(MEMBER_ID, 'tools/result', { agent: { id: MEMBER_ID, name: MEMBER_NAME }, name: 'read_file' })
}

function idle(h: Harness): void {
  h.emitMember(MEMBER_ID, 'agent/status', { agent: { id: MEMBER_ID }, status: 'idle' })
}

function autoNotices(store: RunsStore): RunState['messages'] {
  const state = store.load(RUN)
  if (state === null) return []
  return state.messages.filter(
    (message) => message.from === 'captain' && message.to === 'user' && message.taskId === 't1' && /宿主代跑门禁/.test(message.body),
  )
}

test('r70 t20 ③a：已完成任务的幂等 accept（即使盘上已有新鲜的 evidence）不得被 runAutoReceipt 当成本次代跑成功', async () => {
  const { h, home, store } = openHarness()
  try {
    const counter = join(home, 'stale-gate.count')
    await seedRun(h, store, taskOf('t1', 'running', { acceptance: gateScript(counter, 0, 0), memberId: MEMBER_ID }))
    const beforeStatus = stateTask(store, 't1').status
    assert.equal(beforeStatus, 'running')

    // idle 同步触发 recordMemberIdle → void runAutoReceipt 同步跑到 bridge.act 的 await 处：
    // 此刻新代码已记下 beforeTask=running 与 startedAt=Date.now()。
    idle(h)
    // 在自动代跑真正读盘之前，另一路（成员回执）已把任务落成 done，并留下一份「看起来很新」的
    // evidence（at=当下）：代跑的 act 对 done 任务只会幂等 accept（不跑门禁），这份 evidence
    // 不是本次代跑写的，不能当成本次成功。
    patchTask(store, 't1', { status: 'done', evidence: evidenceOf('t1', 0, Date.now()) })

    // 等 runAutoReceipt 的完整异步链（act → 成功判定 → 失败回落）跑完
    await sleep(300)

    const task = stateTask(store, 't1')
    // act 对 done 任务幂等返回 accept（不重复跑门禁）—— 这不是本次代跑的成功
    assert.equal(gateRuns(counter), 0, '任务已 done 时 act 幂等 accept，门禁不应被执行')
    assert.equal(task.autoReceipt, undefined, '另一路落成 done 留下的 evidence 不得让本次代跑写 autoReceipt（旧判定会写 exit 0 → 红）')
    assert.equal(
      autoNotices(store).length,
      0,
      '不得追加「宿主代跑门禁」账本（旧判定会追加，声称宿主跑过门禁 → 红）',
    )
    assert.equal(task.status, 'done', '任务状态应保持另一路写入的 done')
  } finally {
    await h.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('r70 t20 ③b 正向对照：普通 running 任务 idle 代跑真跑门禁 exit 0 → done + autoReceipt（新判据不是永假）', async () => {
  const { h, home, store } = openHarness()
  try {
    const counter = join(home, 'real-gate.count')
    await seedRun(h, store, taskOf('t1', 'running', { acceptance: gateScript(counter, 0, 0), memberId: MEMBER_ID }))
    const startedAt = Date.now()
    idle(h)

    const settled = await waitFor(
      () => {
        const task = stateTask(store, 't1')
        return task.status === 'done' && task.autoReceipt !== undefined ? task : undefined
      },
      '任务 done 且写 autoReceipt',
    )
    assert.equal(gateRuns(counter), 1, '必须真跑一次 acceptance 命令')
    assert.equal(settled.autoReceipt?.exitCode, 0)
    assert.equal(settled.evidence?.exitCode, 0)
    assert.ok((settled.evidence?.at ?? 0) >= startedAt, 'evidence 必须是本次门禁新写的（at >= 本次代跑开始时刻）')
    assert.equal(autoNotices(store).length, 1, '成功后必须恰一条「宿主代跑门禁」账本')
  } finally {
    await h.close()
    rmSync(home, { recursive: true, force: true })
  }
})
