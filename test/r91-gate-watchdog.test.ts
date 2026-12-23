/**
 * r91-t6：watcher 兜底（超时 / 未知证据推进）+ autoReceipt 超时上限（R7）。
 *
 * 覆盖：
 *  - R5：gate 停在 gate、证据 exitCode=null + timeout 标记 → watcher 必须推进（不再 continue 死等）：
 *        退回可重跑、不消耗 attempts、冷却 + 幂等【门禁超时】提示；再用尽后明确 failed 转人工；
 *  - R6：exitCode=null 且无 timeout 标记的旧 null 证据 → 宽限期内保持 gate，宽限期后恰好一条幂等【门禁未知】告警；
 *  - R7：gateTimeouts>=2 后自动回执不得再代跑门禁（真 apply() + 临时 HOME 落盘；旧代码第 3 次仍跑 → 先红）；
 *  - 反回归：paused / revised 不推进；review 策略仍把 complete 落到 review；真实失败仍走 rework。
 *
 * 纯逻辑部分固定时钟；R7 走真实 apply() + 假宿主 + 计数文件真 spawn，不依赖网络。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../src/host/index.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { advanceStuckGates, type HostMember } from '../src/host/team/watcher.ts'
import type { GateEvidence, MemberBinding, Plan, PlanTask } from '../src/shared/types.ts'

const SESSION = 'sess-r91-gate-watchdog'
const RUN = 'run-r91-gate-watchdog'
const MEMBER_ID = 'm-watchdog-1'
const MEMBER_NAME = 'dev-t1-watchdog'
const NOW = 1_910_000_000_000
const BASE_TIMEOUT_MS = 300_000
const COOLDOWN_MS = 30_000
const GRACE_MS = 30_000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/* ───────────────────────────── 纯逻辑夹具：RunState ───────────────────────────── */

function bindingOf(overrides: Partial<MemberBinding> = {}): MemberBinding {
  return { taskId: 't1', roleId: 'dev', memberId: MEMBER_ID, name: MEMBER_NAME, spawnedAt: NOW - 1_000_000, ...overrides }
}

function stateOf(tasks: PlanTask[], plan: Partial<Plan> = {}, bindings: MemberBinding[] = [bindingOf()]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId: RUN,
      sessionId: SESSION,
      createdAt: NOW - 1_000_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
      ...plan,
    },
    plannedAt: NOW - 1_000_000,
    messages: [],
    bindings,
    routeAudits: [],
  }
}

function taskOf(overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id: 't1',
    title: '门禁兜底',
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'running',
    memberId: MEMBER_ID,
    ...overrides,
  }
}

function evidenceOf(exitCode: number | null, over: Partial<GateEvidence> = {}): GateEvidence {
  return { taskId: 't1', command: 'pnpm typecheck', exitCode, tail: 'evidence tail', artifacts: [], at: NOW - 1_000, ...over }
}

function noticesOf(state: RunState): RunState['messages'] {
  return state.messages.filter((message) => message.from === 'captain' && message.to === 'user')
}

/* ───────────────────────────── R5：带 timeout 标记的证据必须推进 ───────────────────────────── */

test('r91-t6 R5 gate+timeout/null 证据：watcher 推进为可重跑、不消耗 attempts、冷却 + 幂等提示（旧代码 changed=0 死等）', () => {
  const attemptAt = NOW - 600_000
  const gateTask = taskOf({
    status: 'gate',
    attempts: 1,
    gateAttemptAt: attemptAt,
    gatePrevStatus: 'running',
    gateTimeouts: 0,
    evidence: evidenceOf(null, { timeout: true, at: NOW - 599_000 }),
  })
  const state = stateOf([gateTask])

  const first = advanceStuckGates(state, { now: NOW, gateTimeoutMs: 180_000 })
  assert.equal(first.changed, 1, 'R5：带 timeout 标记的 null 证据必须被推进（旧实现 verdict=undefined → changed=0）')
  const task1 = first.state.plan.tasks[0]
  assert.equal(task1.status, 'running', '超时退回可重跑状态（有活跃成员 → running），不得停在 gate')
  assert.equal(task1.attempts, 1, '超时不消耗返工次数（attempts 不变）')
  assert.equal(task1.gateTimeouts, 1, '超时次数累计到 gateTimeouts')
  assert.equal(task1.gateRetryAt, NOW + COOLDOWN_MS, '写入门禁重跑冷却（30s）')
  assert.equal(task1.evidence?.exitCode, null, '保留原始证据，不伪造 done/rework')
  assert.equal(task1.evidence?.timeout, true, '保留 timeout 标记')
  const messages1 = noticesOf(first.state)
  assert.equal(messages1.length, 1, '恰一条【门禁超时】可见提示')
  assert.equal(messages1[0].messageId, `gate-timeout:t1:${attemptAt}`, '幂等键 gate-timeout:<taskId>:<attemptAt>')
  assert.match(messages1[0].body, /【门禁超时】/)
  assert.match(messages1[0].body, /不是断言失败/)

  const second = advanceStuckGates(first.state, { now: NOW + 1_000, gateTimeoutMs: 180_000 })
  assert.equal(second.changed, 0, '已退回 running，不再推进')
  assert.equal(second.state.messages.length, state.messages.length + 1, '重复 tick 不追加消息')
  assert.equal(second.state.plan.tasks[0].gateTimeouts, 1)
  assert.equal(second.state.plan.tasks[0].gateRetryAt, NOW + COOLDOWN_MS, '冷却时间不被重复 tick 刷新')
})

test('r91-t6 R5 超时用尽（streak 达上限）：明确 failed 转人工并给可见提示，attempts 不变', () => {
  const attemptAt = NOW - 900_000
  const gateTask = taskOf({
    status: 'gate',
    attempts: 1,
    gateAttemptAt: attemptAt,
    gatePrevStatus: 'running',
    gateTimeouts: 1,
    evidence: evidenceOf(null, { timeout: true, at: NOW - 899_000 }),
  })
  const state = stateOf([gateTask])

  const result = advanceStuckGates(state, { now: NOW, gateTimeoutMs: 180_000 })
  assert.equal(result.changed, 1)
  const task = result.state.plan.tasks[0]
  assert.equal(task.status, 'failed', '连续超时用尽 → 明确 failed（不再静默卡 gate）')
  assert.equal(task.gateTimeouts, 2, 'gateTimeouts 达上限 2')
  assert.equal(task.attempts, 1, '超时用尽也不消耗返工次数')
  assert.equal(task.gateRetryAt, undefined, '用尽后不再写冷却')
  assert.ok(result.state.messages.some((message) => message.messageId === `gate-timeout:t1:${attemptAt}`), '幂等键仍按 attemptAt 落一条提示')
  const body = noticesOf(result.state)[0]?.body ?? ''
  assert.match(body, /转人工/, '用尽后的提示必须明确说转人工')
})

/* ───────────────────────────── R6：无标记旧 null 证据宽限期后告警 ───────────────────────────── */

test('r91-t6 R6 无 timeout 标记的旧 null 证据：宽限期内保持 gate，宽限期后恰好一条幂等【门禁未知】告警', () => {
  const attemptAt = NOW - 210_000
  const gateTask = taskOf({
    status: 'gate',
    attempts: 0,
    gateAttemptAt: attemptAt,
    gatePrevStatus: 'running',
    evidence: evidenceOf(null, { at: NOW - 205_000 }),
  })
  const state = stateOf([gateTask])
  const effective = BASE_TIMEOUT_MS

  // 宽限期内：now = attemptAt + effectiveTimeout + grace - 1000 → 不告警、状态不变。
  const beforeGrace = advanceStuckGates(state, {
    now: attemptAt + effective + GRACE_MS - 1_000,
    gateTimeoutMs: BASE_TIMEOUT_MS,
  })
  assert.equal(beforeGrace.changed, 0, '宽限期内不得提前告警')
  assert.equal(beforeGrace.state.plan.tasks[0].status, 'gate', '宽限期内保持 gate')
  assert.equal(beforeGrace.state.messages.length, 0)

  // 宽限期后：恰好一条告警，仍保持 gate（不伪造 done/rework），退出码 null 不是失败。
  const afterGrace = advanceStuckGates(state, { now: attemptAt + effective + GRACE_MS, gateTimeoutMs: BASE_TIMEOUT_MS })
  assert.equal(afterGrace.changed, 1, '宽限期后必须推进（写告警），不再静默死等')
  assert.equal(afterGrace.state.plan.tasks[0].status, 'gate', '未知证据不判失败、不伪造完成')
  assert.equal(afterGrace.state.plan.tasks[0].attempts, 0, 'attempts 不变')
  const messages = noticesOf(afterGrace.state)
  assert.equal(messages.length, 1, '恰好一条可见告警')
  assert.equal(messages[0].messageId, `gate-unknown:t1:${attemptAt}`, '与 t5 withGateUnknownAlert 同一幂等键')
  assert.match(messages[0].body, /【门禁未知】/)

  const again = advanceStuckGates(afterGrace.state, {
    now: attemptAt + effective + GRACE_MS + 60_000,
    gateTimeoutMs: BASE_TIMEOUT_MS,
  })
  assert.equal(again.changed, 0, '同一次尝试重复 tick 不再计变更')
  assert.equal(noticesOf(again.state).length, 1, '告警幂等：不重复刷屏')
})

/* ───────────────────────────── 反回归：状态闸 + review/fail 口径不变 ───────────────────────────── */

test('r91-t6 反回归：paused 计划与 revised 之后的旧证据不推进；complete 仍按 review 策略，真实非 0 仍 rework', () => {
  const timeoutTask = taskOf({
    status: 'gate',
    gateAttemptAt: NOW - 600_000,
    evidence: evidenceOf(null, { timeout: true, at: NOW - 599_000 }),
  })
  const paused = advanceStuckGates(stateOf([{ ...timeoutTask }], { status: 'paused' }), { now: NOW, gateTimeoutMs: 180_000 })
  assert.equal(paused.changed, 0, 'paused 计划不推进')
  assert.equal(paused.state.plan.tasks[0].status, 'gate')

  const revised = advanceStuckGates(
    stateOf([
      taskOf({
        status: 'gate',
        revisedAt: NOW - 500_000,
        gateAttemptAt: NOW - 600_000,
        evidence: evidenceOf(0, { at: NOW - 599_000 }),
      }),
    ]),
    { now: NOW, gateTimeoutMs: 180_000 },
  )
  assert.equal(revised.changed, 0, 'revised 之前的旧证据不代表本次验收，不推进')
  assert.equal(revised.state.plan.tasks[0].status, 'gate')

  const review = advanceStuckGates(
    stateOf([
      taskOf({
        status: 'gate',
        writeScopes: ['src/host/team/watcher.ts'],
        gateAttemptAt: NOW - 10_000,
        evidence: evidenceOf(0, { at: NOW - 9_000 }),
      }),
    ]),
    { now: NOW, gateTimeoutMs: 180_000, reviewPolicy: 'code' },
  )
  assert.equal(review.changed, 1)
  assert.equal(review.state.plan.tasks[0].status, 'review', 'complete + 改 src 写域仍走 review，不伪造 done')

  const failed = advanceStuckGates(
    stateOf([
      taskOf({
        status: 'gate',
        attempts: 0,
        gateAttemptAt: NOW - 10_000,
        evidence: evidenceOf(2, { at: NOW - 9_000 }),
      }),
    ]),
    { now: NOW, gateTimeoutMs: 180_000, maxAttempts: 3 },
  )
  assert.equal(failed.changed, 1)
  assert.equal(failed.state.plan.tasks[0].status, 'rework', '真实非 0 仍 rework')
  assert.equal(failed.state.plan.tasks[0].attempts, 1)
  assert.deepEqual(failed.reworkTaskIds, ['t1'])
})

/* ───────────────────────────── R7：autoReceipt 上限（真 apply + 真门禁） ───────────────────────────── */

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
  events: Map<string, Array<(...args: unknown[]) => void>>
  memberEvents: Map<string, Map<string, Array<(...args: unknown[]) => void>>>
  routes: RouteDef[]
  disposers: Array<() => void | Promise<void>>
  warnings: string[]
  emit(event: string, payload: unknown): void
  emitMember(memberId: string, event: string, payload: unknown): void
  act(sessionId: string, action: unknown): Promise<{ data?: unknown; error?: string; status?: number }>
  close(): Promise<void>
}

function makeHarness(options: { members?: HostMember[] } = {}): Harness {
  const members = (options.members ?? [{ id: MEMBER_ID, name: MEMBER_NAME, status: 'running' }]).map((m) => ({ ...m }))
  const events = new Map<string, Array<(...args: unknown[]) => void>>()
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
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const list = events.get(event) ?? []
      list.push(listener)
      events.set(event, list)
    },
    logger: { warn: (text: string) => void warnings.push(text), info: () => {} },
  }

  return {
    ctx,
    events,
    memberEvents,
    routes,
    disposers,
    warnings,
    emit(event, payload) {
      for (const listener of events.get(event) ?? []) listener(payload)
    },
    emitMember(memberId, event, payload) {
      for (const listener of memberEvents.get(memberId)?.get(event) ?? []) listener(payload)
    },
    async act(sessionId, action) {
      const route = routes.find((candidate) => candidate.path === '/api/auto-team' && candidate.kind === 'prefix')
      assert.ok(route, 'apply() 必须注册 /api/auto-team 路由（拿不到 webServer 时走注入）')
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

function openHarness(options: { members?: HostMember[]; settings?: Record<string, unknown> } = {}): {
  h: Harness
  home: string
  store: RunsStore
} {
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r91-watchdog-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  try {
    if (options.settings !== undefined) {
      mkdirSync(join(home, '.dsh/auto-team'), { recursive: true })
      writeFileSync(join(home, '.dsh/auto-team/settings.json'), JSON.stringify(options.settings), 'utf8')
    }
    const h = makeHarness(options)
    apply(h.ctx as never, { workspace: home })
    return { h, home, store: new RunsStore(join(home, '.dsh/auto-team/runs')) }
  } finally {
    process.env.HOME = previousHome
  }
}

function gateScript(counterFile: string, exitCode: number): string {
  return `node -e "require('fs').appendFileSync('${counterFile}','x');process.exit(${exitCode})"`
}

function gateRuns(counterFile: string): number {
  if (!existsSync(counterFile)) return 0
  return readFileSync(counterFile, 'utf8').split('x').length - 1
}

async function seedRun(h: Harness, store: RunsStore, task: PlanTask): Promise<void> {
  const toggled = await h.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(toggled.error, undefined, `toggle 必须受理：${toggled.error ?? ''}`)
  store.save(stateOf([task]))
  const resumed = await h.act(SESSION, { type: 'resume' })
  assert.equal((resumed.data as { rejected?: unknown } | undefined)?.rejected, undefined, 'resume 必须受理')
  assert.ok(h.memberEvents.get(MEMBER_ID)?.has('agent/status'), '成员级 agent/status 订阅未装到 agent.ctx')
  h.emitMember(MEMBER_ID, 'tools/result', { agent: { id: MEMBER_ID, name: MEMBER_NAME }, name: 'read_file' })
}

function idle(h: Harness): void {
  h.emitMember(MEMBER_ID, 'agent/status', { agent: { id: MEMBER_ID }, status: 'idle' })
}

async function waitForTask(
  store: RunsStore,
  read: (task: PlanTask) => PlanTask | undefined,
  what: string,
  timeoutMs = 15_000,
): Promise<PlanTask> {
  const started = Date.now()
  for (;;) {
    const state = store.load(RUN)
    const task = state?.plan.tasks.find((candidate) => candidate.id === 't1')
    const value = task === undefined ? undefined : read(task)
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${what}`)
    await sleep(20)
  }
}

test('r91-t6 R7 gateTimeouts>=2：成员 idle 后自动回执不得再代跑门禁，并给出需人工可见提示（旧代码第 3 次仍跑）', async () => {
  const { h, home, store } = openHarness()
  try {
    const counter = join(home, 'gate-r91-cap.txt')
    await seedRun(
      h,
      store,
      taskOf({
        status: 'running',
        attempts: 1,
        gateTimeouts: 2,
        gatePrevStatus: 'running',
        acceptance: gateScript(counter, 0),
      }),
    )
    idle(h)
    await sleep(800)
    assert.equal(gateRuns(counter), 0, 'R7：gateTimeouts>=2 后不得再自动代跑门禁（旧代码会跑出第 3 次）')
    const settled = store.load(RUN)
    assert.ok(settled, 'run 仍在盘上')
    const task = settled.plan.tasks[0]
    assert.equal(task.status, 'running', '停止自动代跑后保持原状态，等人工处理')
    assert.equal(task.autoReceipt, undefined, '不得写入 autoReceipt')
    assert.equal(task.evidence, undefined, '不得伪造门禁证据')
    const notices = noticesOf(settled).filter((message) => /【门禁超时】/.test(message.body))
    assert.equal(notices.length, 1, '需人工处理的可见提示恰好一条')
    assert.match(notices[0].body, /已停止自动代跑门禁/)
    assert.match(notices[0].body, /人工/)
  } finally {
    await h.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('r91-t6 R7 阈值回归：gateTimeouts=1 时仍允许自动代跑（只封顶 >=2）', async () => {
  const { h, home, store } = openHarness()
  try {
    const counter = join(home, 'gate-r91-one.txt')
    await seedRun(
      h,
      store,
      taskOf({
        status: 'running',
        attempts: 0,
        gateTimeouts: 1,
        gatePrevStatus: 'running',
        acceptance: gateScript(counter, 0),
      }),
    )
    idle(h)
    const settled = await waitForTask(store, (task) => (task.status === 'done' ? task : undefined), '任务 done')
    assert.equal(gateRuns(counter), 1, 'gateTimeouts=1 仍要自动代跑一次')
    assert.equal(settled.evidence?.exitCode, 0)
    assert.equal(settled.autoReceipt?.exitCode, 0)
  } finally {
    await h.close()
    rmSync(home, { recursive: true, force: true })
  }
})
