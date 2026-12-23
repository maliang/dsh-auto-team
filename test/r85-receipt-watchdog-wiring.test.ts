/**
 * r85 g3：回执巡检接线（src/host/index.ts 的 onDispatchTick → sweepStuckReceipts）。
 *
 * 全部用真实 `apply()` + 假宿主 + 临时 HOME 的真 RunsStore：
 * r45 已覆盖 idle 事件与 silentFinish 兜底，这里覆盖 r85 新增的「无 silentFinish 的卡死
 * running 任务」周期巡检，以及它与既有通路的幂等、暂停、开关、冷却关系。
 *
 * 注入时钟：`Date.now` 被改成可变时钟（apply 的 `now` 闭包与 watcher 的 `now` 都读它），
 * 门禁延迟用真实 setTimeout（仅用于制造在飞窗口）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../src/host/index.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { RECEIPT_WATCHDOG_PERIOD_MS, RECEIPT_WATCHDOG_QUIET_MS } from '../src/host/team/receipt-watchdog.ts'
import type { HostMember } from '../src/host/team/watcher.ts'
import type { MemberBinding, Plan, PlanTask } from '../src/shared/types.ts'

const SESSION = 'sess-r85-watchdog'
const RUN = 'run-r85-watchdog'
const MEMBER_ID = 'm-wd-1'
const MEMBER_NAME = 'dev-t1-wd'
const T0 = 1_800_000_000_000
const MIN = 60_000
const QUIET = RECEIPT_WATCHDOG_QUIET_MS

const nativeNow = Date.now.bind(Date)
let clock = T0
function useMockClock(): void {
  clock = T0
  Date.now = () => clock
}
function restoreClock(): void {
  Date.now = nativeNow
}
function advance(ms: number): void {
  clock += ms
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const settle = async (ticks: number): Promise<void> => {
  // tick 间隔 1500ms；1.7s 保证跨过至少一拍。
  await sleep(1700 * ticks)
}

/* ───────────────────────────── 假宿主 ───────────────────────────── */

interface FakeRes {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (text: string) => void
}
type RouteDef = { kind: string; path: string; handler: (req: EventEmitter, res: FakeRes) => Promise<void> }

interface Harness {
  ctx: Record<string, unknown>
  routes: RouteDef[]
  disposers: Array<() => void | Promise<void>>
  warnings: string[]
  infos: string[]
  emitMember(memberId: string, event: string, payload: unknown): number
  act(sessionId: string, action: unknown, runId?: string): Promise<{ data?: unknown; error?: string; status?: number }>
  close(): Promise<void>
}

function makeHarness(options: { members?: HostMember[] } = {}): Harness {
  const members = (options.members ?? [{ id: MEMBER_ID, name: MEMBER_NAME, status: 'running' }]).map((m) => ({ ...m }))
  const routes: RouteDef[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const warnings: string[] = []
  const infos: string[] = []
  // 成员级订阅（r32/r45）：成员假 agent 的 ctx.on 收集器，idle 快路径用例从这里发事件。
  const memberEvents = new Map<string, Map<string, Set<(...args: unknown[]) => void>>>()
  const memberAgents = new Map<
    string,
    { id: string; name: string; ctx: { on(event: string, listener: (...args: unknown[]) => void): () => void } }
  >()
  function agentOf(id: string) {
    const existing = memberAgents.get(id)
    if (existing !== undefined) return existing
    const row = members.find((member) => member.id === id)
    if (row === undefined) return undefined
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
    memberEvents.set(id, listeners)
    const agent = {
      id,
      name: row.name,
      ctx: {
        on(event: string, listener: (...args: unknown[]) => void): () => void {
          const set = listeners.get(event) ?? new Set()
          set.add(listener)
          listeners.set(event, set)
          return () => void set.delete(listener)
        },
      },
    }
    memberAgents.set(id, agent)
    return agent
  }
  const ctx: Record<string, unknown> = {
    tools: { register: () => {} },
    systemPrompt: { section: () => {} },
    webServer: { register: (spec: RouteDef) => void routes.push(spec) },
    agents: {
      currentInitiator: () => ({ id: 'captain', name: 'captain' }),
      get: (id: string) => agentOf(id),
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
    logger: {
      warn: (text: string) => void warnings.push(text),
      info: (text: string) => void infos.push(text),
    },
  }

  return {
    ctx,
    routes,
    disposers,
    warnings,
    infos,
    emitMember(memberId, event, payload) {
      const listeners = memberEvents.get(memberId)?.get(event)
      if (listeners === undefined) return 0
      for (const listener of Array.from(listeners)) listener(payload)
      return listeners.size
    },
    async act(sessionId, action, runId) {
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
      request.emit('data', Buffer.from(JSON.stringify({ sessionId, action, ...(runId === undefined ? {} : { runId }) })))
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
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r85-watchdog-'))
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

async function dispose(h: Harness, home: string): Promise<void> {
  await h.close()
  restoreClock()
  rmSync(home, { recursive: true, force: true })
}

/* ───────────────────────────── 夹具 ───────────────────────────── */

function taskOf(overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id: 't1',
    title: '卡在回执上的任务',
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status: 'running',
    memberId: MEMBER_ID,
    ...overrides,
  }
}

function bindingOf(overrides: Partial<MemberBinding> = {}): MemberBinding {
  return { taskId: 't1', roleId: 'dev', memberId: MEMBER_ID, name: MEMBER_NAME, spawnedAt: T0 - 6 * MIN - 30_000, ...overrides }
}

interface SeedOptions {
  runId?: string
  plan?: Partial<Plan>
  binding?: MemberBinding | null
  taskTimes?: RunState['taskTimes']
  progress?: RunState['progress']
  taskPauses?: RunState['taskPauses']
}

/**
 * 播一个「已经卡住」的 running 任务：计划在 7 分钟前、成员 6.5 分钟前派出、任务 6 分钟前开始，
 * 默认**没有 progress、没有 silentFinish、成员仍 alive** —— 只有 r85 的周期巡检能判出它。
 */
async function seedStuck(
  h: Harness,
  store: RunsStore,
  task: PlanTask,
  options: SeedOptions = {},
): Promise<void> {
  const runId = options.runId ?? RUN
  const plannedAt = T0 - 7 * MIN
  const state: RunState = {
    version: RUN_STATE_VERSION,
    plan: {
      runId,
      sessionId: SESSION,
      createdAt: plannedAt,
      status: 'dispatching',
      tasks: [task],
      maxConcurrent: 3,
      ...options.plan,
    },
    plannedAt,
    messages: [],
    bindings: options.binding === null ? [] : [options.binding ?? bindingOf({ taskId: task.id })],
    routeAudits: [],
    taskTimes: options.taskTimes ?? { [task.id]: { startedAt: T0 - 6 * MIN } },
    ...(options.progress !== undefined ? { progress: options.progress } : {}),
    ...(options.taskPauses !== undefined ? { taskPauses: options.taskPauses } : {}),
  }
  store.save(state)
}

/** r91 迁移夹具：同 run 的 8 张占位卡各有真实在册成员（否则巡检/reconcile 会把找不到成员的 running 标成 interrupted）。 */
const FILL_MEMBERS: HostMember[] = [
  { id: MEMBER_ID, name: MEMBER_NAME, status: 'running' },
  ...Array.from({ length: 8 }, (_, i) => ({
    id: `fill-member-${i + 1}`,
    name: `占位成员-t${i + 2}`,
    status: 'running',
  })),
]

/**
 * r91 迁移：门禁队列已按 run 分链（悬挂门禁不占跨 run 队列位），队列满只能在**同一个 run**
 * 内构造：目标卡 t1 与 8 张占位卡 t2..t9 同处一个 run，占位卡各占一个排队门禁，把本 run
 * 的队深推满（上限 8）。占位卡进度是新的（progress.at = T0）→ 第一拍巡检不会取它们。
 */
function seedQueueFullRun(
  store: RunsStore,
  options: { releaseFile: string; targetAcceptance: string },
): void {
  const plannedAt = T0 - 7 * MIN
  const target = taskOf({ acceptance: options.targetAcceptance })
  const fills: PlanTask[] = Array.from({ length: 8 }, (_, i) =>
    taskOf({
      id: `t${i + 2}`,
      title: `占位门禁 ${i + 1}`,
      status: 'running',
      acceptance: waitingGateScript(options.releaseFile),
      memberId: `fill-member-${i + 1}`,
    }),
  )
  const tasks = [target, ...fills]
  const state: RunState = {
    version: RUN_STATE_VERSION,
    plan: {
      runId: RUN,
      sessionId: SESSION,
      createdAt: plannedAt,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
    },
    plannedAt,
    messages: [],
    bindings: tasks.map((task) =>
      bindingOf({
        taskId: task.id,
        memberId: task.memberId ?? MEMBER_ID,
        name: task.id === 't1' ? MEMBER_NAME : `占位成员-${task.id}`,
      }),
    ),
    routeAudits: [],
    taskTimes: Object.fromEntries(tasks.map((task) => [task.id, { startedAt: T0 - 6 * MIN }])),
    progress: Object.fromEntries(
      fills.map((task) => [task.memberId ?? '', { at: T0, calls: 1 }]),
    ),
  }
  store.save(state)
}

async function enable(h: Harness, sessionId = SESSION): Promise<void> {
  const toggled = await h.act(sessionId, { type: 'toggle', enabled: true })
  assert.equal(toggled.error, undefined, `toggle 必须受理：${toggled.error ?? ''}`)
}

/** 进 resume 动作：给盘上非 retired 绑定装上成员级订阅（r32/r45 的既有来路）。 */
async function enableWatch(h: Harness): Promise<void> {
  const resumed = await h.act(SESSION, { type: 'resume' })
  assert.equal(resumed.error, undefined, `resume 必须受理：${resumed.error ?? ''}`)
}

/** 成员一次工具调用（推进）：刷新 progress.at 并把 calls 加 1（r85 幂等键含 calls）。 */
function emitWork(h: Harness): void {
  h.emitMember(MEMBER_ID, 'tools/result', { agent: { id: MEMBER_ID, name: MEMBER_NAME }, name: 'read_file' })
}

/** 成员本轮开始干活：让成员级护栏 `memberSawWork` 放行后续 idle（不写 progress.calls）。 */
function emitRunning(h: Harness): void {
  h.emitMember(MEMBER_ID, 'agent/status', { agent: { id: MEMBER_ID }, status: 'running' })
}

/** 成员本轮 idle：走 r41/r45 的既有 idle 事件快路径。 */
function emitIdle(h: Harness): void {
  h.emitMember(MEMBER_ID, 'agent/status', { agent: { id: MEMBER_ID }, status: 'idle' })
}

function gateScript(counterFile: string, exitCode: number, delayMs = 0): string {
  // 计数在门禁一开始就写（「起跑信号」），延迟只作用于退出 —— 用来在门禁在飞窗口里做断言。
  const mark = `require('fs').appendFileSync('${counterFile}','x');`
  const inner =
    delayMs > 0 ? `${mark}setTimeout(function(){process.exit(${exitCode})},${delayMs})` : `${mark}process.exit(${exitCode})`
  return `node -e "${inner}"`
}

function gateRuns(counterFile: string): number {
  if (!existsSync(counterFile)) return 0
  return readFileSync(counterFile, 'utf8').split('x').length - 1
}

/** 一直等到 release 文件出现（或 30s 兜底）才退出的门禁脚本：用来把串行队列稳稳占满。 */
function waitingGateScript(releaseFile: string): string {
  const inner = `const fs=require('fs');const end=Date.now()+30000;const t=setInterval(function(){if(fs.existsSync('${releaseFile}')||Date.now()>end){clearInterval(t);process.exit(0)}},50)`
  return `node -e "${inner}"`
}

function taskOfRun(store: RunsStore, runId = RUN): PlanTask | undefined {
  return store.load(runId)?.plan.tasks.find((item) => item.id === 't1')
}

function noticesOf(store: RunsStore, runId = RUN): RunState['messages'] {
  const state = store.load(runId)
  if (state === null) return []
  return state.messages.filter((message) => message.from === 'captain' && message.to === 'user' && message.taskId === 't1')
}

function describe(store: RunsStore, runId = RUN): string {
  const task = taskOfRun(store, runId)
  if (task === undefined) return 'task 不存在'
  return `status=${task.status} attempts=${task.attempts ?? 0} autoReceipt=${JSON.stringify(task.autoReceipt)} silentFinish=${
    task.silentFinish === undefined ? 'undefined' : 'set'
  } evidence=${JSON.stringify(task.evidence?.exitCode)}`
}

async function waitForTask(
  store: RunsStore,
  read: (task: PlanTask) => boolean,
  what: string,
  runId = RUN,
  timeoutMs = 15_000,
): Promise<PlanTask> {
  const started = nativeNow()
  for (;;) {
    const task = taskOfRun(store, runId)
    if (task !== undefined && read(task)) return task
    if (nativeNow() - started > timeoutMs) throw new Error(`等待超时：${what}（当前：${describe(store, runId)}）`)
    await sleep(20)
  }
}

/** 等某个可观察条件成立（真实时间轮询），用于门禁计数/队列状态这类不在 task 上的信号。 */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const started = nativeNow()
  for (;;) {
    if (predicate()) return
    if (nativeNow() - started > timeoutMs) throw new Error(`等待超时：${what}`)
    await sleep(20)
  }
}

/** 安排：每个用例都从注入时钟开始，结束时停止 watcher 并清临时目录。 */
async function withHarness(
  fn: (ctx: { h: Harness; home: string; store: RunsStore }) => Promise<void>,
  options: { members?: HostMember[]; settings?: Record<string, unknown> } = {},
): Promise<void> {
  useMockClock()
  const { h, home, store } = openHarness(options)
  try {
    await fn({ h, home, store })
  } finally {
    await dispose(h, home)
  }
}

/* ───────────────────────────── 用例 ───────────────────────────── */

test('r85-I01 无 silentFinish 的卡死 running 任务：周期巡检经 bridge.act(receipt) 代跑 exit 0 → done', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i01.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }))
    assert.equal(taskOfRun(store)?.silentFinish, undefined, '前提：夹具没有 silentFinish')

    const done = await waitForTask(store, (task) => task.status === 'done', 'watchdog 代跑回执 exit 0 → done')
    assert.equal(gateRuns(counter), 1, '门禁只应执行一次')
    assert.equal(done.autoReceipt?.exitCode, 0, 'autoReceipt 应记本轮回执退出码 0')
    assert.equal(done.evidence?.exitCode, 0, 'evidence 由真实门禁写入')
    assert.equal(done.silentFinish, undefined, '代跑成功不写 silentFinish')
    const notices = noticesOf(store)
    assert.equal(notices.length, 1, '应恰有一条 captain→user 带 taskId 的代跑账本')
    assert.match(notices[0].body, /宿主代跑门禁/, '账本文案来自既有 autoReceiptNoteOf')
    assert.equal(
      h.infos.filter((line) => /回执巡检/.test(line) && /1 个任务/.test(line)).length,
      1,
      '有 kick 时巡检 info 恰一条且含触发数',
    )
    assert.deepEqual(
      h.warnings.filter((line) => /回执|巡检|门禁/.test(line)),
      [],
      '正常路径不应有与回执/巡检/门禁相关的告警',
    )

    // 再等一拍：任务已 done，不得被重复触发。
    await settle(1)
    assert.equal(gateRuns(counter), 1, 'done 后巡检不得再跑门禁')
    assert.equal(noticesOf(store).length, 1, '账本不得重复追加')
  })
})

test('r85-I02 有近期推进的活跃任务不误触发（巡检只抓卡死）', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i02.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }), {
      progress: { [MEMBER_ID]: { at: T0 - 60_000, calls: 4 } },
    })
    await settle(2)
    assert.equal(gateRuns(counter), 0, '刚推进过的任务不是卡死候选')
    assert.equal(taskOfRun(store)?.status, 'running')
    assert.equal(taskOfRun(store)?.autoReceipt, undefined)
    assert.equal(noticesOf(store).length, 0)
    assert.equal(
      h.infos.filter((line) => /回执巡检/.test(line)).length,
      0,
      '无 kick 时不得留下巡检 info 日志',
    )
  })
})

test('r85-I03 周期闸：首扫后不足 5 分钟不巡检；满 5 分钟才触发（中途变卡死也不会立刻捡）', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i03.txt')
    // 先播一个「活跃」任务：第一拍巡检发生，但它不是候选。
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }), {
      progress: { [MEMBER_ID]: { at: T0 - 60_000 } },
    })
    await settle(1) // 首扫（lastSweepAt = T0）

    // 改写成卡死夹具：删掉 progress（Watcher 不会改 status），确认此刻仍未触发。
    const state = store.load(RUN)
    assert.ok(state)
    store.save({ ...state, progress: undefined, taskTimes: { t1: { startedAt: T0 - 6 * MIN } } })
    await settle(1)
    assert.equal(gateRuns(counter), 0, '首扫那一拍时还不是候选，不得代跑')

    // 只过 4 分钟：周期未到。
    advance(4 * MIN)
    await settle(2)
    assert.equal(gateRuns(counter), 0, '不足 5 分钟周期不得再次巡检（即使任务已卡死）')

    // 再补 1 分钟：满 5 分钟，下一拍巡检。
    advance(1 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '满 5 分钟后巡检代跑成功')
    assert.equal(gateRuns(counter), 1, '满 5 分钟周期后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
    assert.ok(QUIET <= RECEIPT_WATCHDOG_PERIOD_MS, '夹具依赖：静默阈值不超过巡检周期')
  })
})

test('r85-I04 门禁队列满导致代跑被拒：回退 silentFinish、保留 attempts，5 分钟冷却后巡检重试成功', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const targetCounter = join(home, 'gate-i04-target.txt')
    const releaseFile = join(home, 'release-i04.txt')
    // 8 个「活跃」占位任务：与目标同 run，各占一个门禁，把**本 run** 的串行队列（上限 8）占满
    // （r91 起队列按 run 分链，跨 run 的门禁不再互相占位）。
    // 门禁脚本一直等到 release 文件出现才退出 → 第一拍巡检时 8 个都还在飞，队深恰为 8。
    // 它们的 progress 是新的 → 巡检不会取它们（只有目标会被巡检取中）。
    seedQueueFullRun(store, {
      releaseFile,
      targetAcceptance: gateScript(targetCounter, 0),
    })

    // 直接走既有 receipt 动作占满队列（不锁 await：8 个门禁在队列里串行排着）。
    const fillActs = Array.from({ length: 8 }, (_, i) =>
      h.act(SESSION, { type: 'receipt', taskId: `t${i + 2}` }, RUN),
    )
    // 等 8 个门禁都真的在队列里（计数文件此刻不该有 target，但 fill 门禁已启动）。
    await sleep(120)

    // 第一拍巡检：目标被取为候选，但队列满 → act 被拒 → 回退写 silentFinish，任务仍 running。
    await waitFor(() => taskOfRun(store)?.silentFinish !== undefined, '队列满后应回退写 silentFinish')
    const rejected = taskOfRun(store)
    assert.equal(rejected?.status, 'running', 'act 被拒后任务应回到 running')
    assert.equal(rejected?.evidence, undefined, '被拒时没有门禁证据')
    assert.equal(rejected?.autoReceipt, undefined, '被拒不算代跑成功')
    assert.equal(gateRuns(targetCounter), 0, '目标门禁一次都没跑')
    assert.ok(
      h.infos.some((line) => /回执巡检/.test(line)),
      '第一拍巡检应被触发（留下 info 日志）',
    )

    // 放行填充门禁 → 全部退出 → 队列排空。
    writeFileSync(releaseFile, 'go')
    for (const job of fillActs) await job
    const fillIds = Array.from({ length: 8 }, (_, i) => `t${i + 2}`)
    await waitFor(
      () =>
        fillIds.every(
          (id) => store.load(RUN)?.plan.tasks.find((task) => task.id === id)?.status === 'done',
        ),
      '填充门禁全部完成',
      10_000,
    )

    // 4 分钟：周期/冷却未到，不得重试（silentFinish 快路径同 key 也只跑一次，不会偷偷重试）。
    advance(4 * MIN)
    await settle(2)
    assert.equal(gateRuns(targetCounter), 0, '5 分钟冷却/周期未到不得重试')

    // 满 5 分钟：下一周期巡检 → 队列已空 → 重试成功。
    advance(1 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '冷却 5 分钟后巡检重试成功')
    assert.equal(gateRuns(targetCounter), 1, '重试时门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0, '重试成功应写 autoReceipt 退出码 0')
    assert.equal(
      noticesOf(store).filter((message) => /宿主代跑门禁/.test(message.body)).length,
      1,
      '成功账本恰一条',
    )
  }, { members: [...FILL_MEMBERS] })
})

test('r85-I05 慢门禁在飞期间下一拍与时钟推进都不会重复触发（task 已进入 gate，巡检不再取它）', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i05.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0, 2500) }))

    // 第一拍巡检触发门禁（真实耗时 ≥2.5s）：等到门禁真的开始（计数文件写入）。
    await waitFor(() => gateRuns(counter) >= 1, '第一拍巡检应触发一次门禁', 5_000)
    assert.equal(gateRuns(counter), 1, '第一拍应已触发一次门禁')
    assert.ok(taskOfRun(store)?.status === 'gate', `在飞时任务应处于 gate：${describe(store)}`)

    // 在飞期间把时钟推进 5 分钟并等下一拍：任务已是 gate，不是巡检候选。
    advance(5 * MIN)
    await settle(1)
    assert.equal(gateRuns(counter), 1, '在飞期间下一拍不得重跑门禁')

    const done = await waitForTask(store, (task) => task.status === 'done', '慢门禁完成')
    assert.equal(done.autoReceipt?.exitCode, 0)
    assert.equal(gateRuns(counter), 1, '整个过程中门禁只执行一次')
  })
})

test('r85-R06 团队暂停 / 任务暂停 / 已有证据 / 空验收 都不触发巡检', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i06.txt')
    const acceptance = gateScript(counter, 0)

    // runP：团队暂停（plan.status = paused）。
    await seedStuck(h, store, taskOf({ acceptance }), { runId: 'run-i06-paused', plan: { status: 'paused' } })
    // runT：任务级暂停（taskPauses 有记录，任务仍是 running）。
    await seedStuck(h, store, taskOf({ acceptance }), {
      runId: 'run-i06-taskpaused',
      taskPauses: { t1: { at: T0 - 1000, from: 'running' } },
    })
    // runE：已有证据的 running 任务（事实口径下不算卡死）。
    const evidence = { taskId: 't1', command: 'exit 0', exitCode: 0, tail: '', artifacts: [], at: T0 - 2 * MIN }
    await seedStuck(h, store, taskOf({ acceptance, evidence }), { runId: 'run-i06-evidence' })
    // runA：验收命令为空（没东西可跑，不该取它）。
    await seedStuck(h, store, taskOf({ acceptance: '   ' }), { runId: 'run-i06-blank' })

    await settle(2)
    assert.equal(gateRuns(counter), 0, '四类对象都不得触发门禁')
    for (const [runId, status] of [
      ['run-i06-paused', 'running'],
      ['run-i06-taskpaused', 'running'],
      ['run-i06-evidence', 'running'],
      ['run-i06-blank', 'running'],
    ] as const) {
      const task = taskOfRun(store, runId)
      assert.ok(task, `${runId} 应仍在盘上`)
      assert.equal(task.status, status, `${runId} 状态不得被巡检改动`)
      assert.equal(task.autoReceipt, undefined, `${runId} 不得写 autoReceipt`)
      assert.equal(noticesOf(store, runId).length, 0, `${runId} 不得追加代跑账本`)
    }
  })
})

test('r85-I10 autoReceipt=false 不巡检；打开开关后下一拍立即巡检（关开关不推进 lastSweepAt）', async () => {
  await withHarness(
    async ({ h, home, store }) => {
      await enable(h)
      const counter = join(home, 'gate-i07.txt')
      await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }))
      await settle(2)
      assert.equal(gateRuns(counter), 0, '关闭自动回执时不得巡检代跑')
      assert.equal(taskOfRun(store)?.status, 'running')

      // 打开开关（settings.json 每次都会真读盘）。
      writeFileSync(join(home, '.dsh/auto-team/settings.json'), JSON.stringify({ autoReceipt: true }), 'utf8')
      const done = await waitForTask(store, (task) => task.status === 'done', '打开开关后下一拍巡检代跑成功')
      assert.equal(gateRuns(counter), 1)
      assert.equal(done.autoReceipt?.exitCode, 0)
    },
    { settings: { autoReceipt: false } },
  )
})

test('r85-R08 与既有 silentFinish 兜底同拍共存：同一任务门禁只跑一次（复用同一在飞账本）', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i08.txt')
    await seedStuck(
      h,
      store,
      taskOf({
        acceptance: gateScript(counter, 0, 400),
        silentFinish: { at: T0 - 5.5 * MIN, memberId: MEMBER_ID },
      }),
    )
    const done = await waitForTask(store, (task) => task.status === 'done', 'silentFinish 兜底与巡检同拍只跑一次')
    assert.equal(gateRuns(counter), 1, '两条旧/新触发路径同拍不得各跑一遍门禁')
    assert.equal(done.autoReceipt?.exitCode, 0)
    assert.equal(noticesOf(store).length, 1, '代跑账本只追加一条')
  })
})

test('r85-R01 接线结构不变量：不新增定时器、巡检挂在唯一既有 tick、复用 scan 的 run 列表', () => {
  const indexText = readFileSync(new URL('../src/host/index.ts', import.meta.url), 'utf8')
  const watcherText = readFileSync(new URL('../src/host/team/watcher.ts', import.meta.url), 'utf8')
  const calls = indexText.match(/await sweepStuckReceipts\(/g) ?? []
  assert.equal(calls.length, 1, 'sweepStuckReceipts 必须且只能在一处被调用')
  const at = indexText.indexOf('await sweepStuckReceipts(')
  assert.ok(at > indexText.indexOf('onDispatchTick:'), '巡检应挂在 onDispatchTick 内（既有 1500ms tick）')
  assert.ok(at < indexText.indexOf('onPoll:'), '巡检不应晚于 onPoll（同一段 watcher 装配）')
  assert.equal(/setInterval\s*\(/.test(indexText), false, 'index.ts 不得新增 setInterval（周期由 tick + 注入时钟驱动）')
  assert.equal(indexText.includes('autoReceiptRan'), false, '旧的一次性点名（autoReceiptRan）已被带时刻的账本取代')
  assert.equal(watcherText.includes('receipt-watchdog'), false, 'r85 每 5 分钟的周期只属于 index 装配层，watcher.ts 保持只提供 tick')
  assert.equal(
    /await sweepStuckReceipts\(summaries\)/.test(indexText),
    true,
    '巡检必须复用 scanAwaitingReceipts 返回的 run 列表（perf-audit-r70 P0-2：不得额外 store.list()）',
  )
})

test('r85-I06 idle 快路径触发被拒（队列满）→ 回退 silentFinish → 5 分钟冷却后巡检重试恰一次', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const targetCounter = join(home, 'gate-i06-target.txt')
    const releaseFile = join(home, 'release-i06.txt')
    // r91 迁移：队列满在同一个 run 内构造（见 seedQueueFullRun）。
    seedQueueFullRun(store, {
      releaseFile,
      targetAcceptance: gateScript(targetCounter, 0),
    })
    await enableWatch(h)
    const fillActs = Array.from({ length: 8 }, (_, i) =>
      h.act(SESSION, { type: 'receipt', taskId: `t${i + 2}` }, RUN),
    )
    await sleep(120)
    emitRunning(h)
    emitIdle(h) // 快路径：idle → recordMemberIdle → claim('idle') → receipt 被队列满拒绝
    await waitFor(() => taskOfRun(store)?.silentFinish !== undefined, 'idle 快路径被拒后应回落写 silentFinish')
    const rejected = taskOfRun(store)
    assert.equal(rejected?.status, 'running', '被拒后任务应留在 running')
    assert.equal(rejected?.evidence, undefined, '被拒时没有门禁证据')
    assert.equal(rejected?.autoReceipt, undefined, '被拒不算代跑成功')
    assert.equal(gateRuns(targetCounter), 0, '目标门禁一次都没跑')

    writeFileSync(releaseFile, 'go')
    for (const job of fillActs) await job
    const fillIds = Array.from({ length: 8 }, (_, i) => `t${i + 2}`)
    await waitFor(
      () =>
        fillIds.every(
          (id) => store.load(RUN)?.plan.tasks.find((task) => task.id === id)?.status === 'done',
        ),
      '填充门禁全部完成',
      10_000,
    )
    advance(4 * MIN)
    await settle(2)
    assert.equal(gateRuns(targetCounter), 0, '5 分钟冷却未到不得重试')
    advance(1 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '冷却 5 分钟后巡检重试成功')
    assert.equal(gateRuns(targetCounter), 1, '重试时门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0, '重试成功应写 autoReceipt 退出码 0')
    assert.equal(noticesOf(store).filter((message) => /宿主代跑门禁/.test(message.body)).length, 1, '成功账本恰一条')
  }, { members: [...FILL_MEMBERS], settings: { stallMs: 300_000 } }) // 停滞告警阈值拉到 5 分钟：避免 4 分钟时的告警写 progress 抹掉 calls、换掉幂等键
})

test('r85-I07 团队暂停时 idle 触发 receipt 被拒(PAUSED) → 键被清、回退 silentFinish；恢复后到 due 周期再触发', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i07.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }))
    await enableWatch(h)
    emitRunning(h)
    emitIdle(h) // claim('idle') 同步受理，runAutoReceipt 在 bridge.act 的锁前让出（微任务）
    // 锁前让出的窗口里把 run 暂停：preflightGate 看到暂停 → 拒绝 PAUSED → 账本键被清。
    const pausedState = store.load(RUN)
    assert.ok(pausedState)
    store.save({ ...pausedState, plan: { ...pausedState.plan, status: 'paused' } })
    await waitFor(() => taskOfRun(store)?.silentFinish !== undefined, 'PAUSED 被拒后应回退写 silentFinish')
    assert.equal(gateRuns(counter), 0, '暂停期间门禁不得执行')
    assert.equal(taskOfRun(store)?.status, 'running')
    assert.equal(taskOfRun(store)?.autoReceipt, undefined)

    // 恢复团队（不补发 idle 事件）：到 due 周期后巡检重新 claim 成功。
    const restored = store.load(RUN)
    assert.ok(restored)
    store.save({ ...restored, plan: { ...restored.plan, status: 'dispatching' } })
    advance(5 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '恢复后到 due 周期巡检代跑成功')
    assert.equal(gateRuns(counter), 1, '恢复后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85-I08 计划暂停期间 sweep 不 kick；恢复后到 due 周期触发一次', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i08.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }), { plan: { status: 'paused' } })
    await settle(1) // 首扫：lastSweepAt = T0；候选被 PLAN_PAUSED 跳过
    assert.equal(gateRuns(counter), 0, '计划暂停期间不得 kick')
    const paused = store.load(RUN)
    assert.ok(paused)
    store.save({ ...paused, plan: { ...paused.plan, status: 'dispatching' } })
    advance(4 * MIN)
    await settle(1)
    assert.equal(gateRuns(counter), 0, '周期未到不得巡检')
    advance(1 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '恢复后满 5 分钟周期触发一次')
    assert.equal(gateRuns(counter), 1, '恢复后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85-I09 任务级暂停期间 sweep 不 kick、无 BAD_REQUEST 回退；移除暂停后到 due 周期触发一次', async () => {
  await withHarness(async ({ h, home, store }) => {
    await enable(h)
    const counter = join(home, 'gate-i09.txt')
    await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 0) }), {
      taskPauses: { t1: { at: T0 - 1000, from: 'running' } },
    })
    await settle(1)
    assert.equal(gateRuns(counter), 0, '任务暂停期间不得 kick')
    assert.equal(taskOfRun(store)?.silentFinish, undefined, '任务暂停不是失败回退，不得写 silentFinish')
    assert.deepEqual(
      h.warnings.filter((line) => /回执|巡检|门禁|BAD_REQUEST/i.test(line)),
      [],
      '任务暂停不应产生告警回退',
    )
    const paused = store.load(RUN)
    assert.ok(paused)
    const { taskPauses: _pauses, ...withoutPauses } = paused
    store.save(withoutPauses)
    advance(4 * MIN)
    await settle(1)
    assert.equal(gateRuns(counter), 0, '周期未到不得巡检')
    advance(1 * MIN)
    const done = await waitForTask(store, (task) => task.status === 'done', '移除暂停后满 5 分钟周期触发一次')
    assert.equal(gateRuns(counter), 1, '移除暂停后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85-I15 验收 exit 3 → 转返工；新轮推进后静默 ≥5 分钟（新 key）→ 再触发', async () => {
  await withHarness(
    async ({ h, home, store }) => {
      await enable(h)
      const counter = join(home, 'gate-i15.txt')
      await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 3) }))
      const reworked = await waitForTask(store, (task) => task.status === 'rework', 'exit 3 应转返工')
      assert.equal(reworked.attempts, 1, '返工后 attempts 0→1')
      assert.equal(reworked.autoReceipt?.exitCode, 3, 'autoReceipt 应记本轮回执退出码 3')
      assert.equal(reworked.evidence?.exitCode, 3, 'evidence 由真实门禁写入 exit 3')
      assert.equal(gateRuns(counter), 1, '第一轮门禁恰跑一次')
      assert.ok(
        noticesOf(store).some((message) => message.body.includes('宿主代跑门禁：exit 3 → 转返工')),
        '账本消息应含 宿主代跑门禁：exit 3 → 转返工',
      )

      // 新轮夹具：成员领到返工卡重新开工 —— 任务翻回 running、产生新一轮 progress（calls=2 → 新幂等键），
      // 上一轮证据/静默事实清空（真实返工派发未清 evidence，属既有行为：HAS_EVIDENCE 跳过）。
      const state = store.load(RUN)
      assert.ok(state)
      store.save({
        ...state,
        plan: {
          ...state.plan,
          tasks: state.plan.tasks.map((task) =>
            task.id === 't1'
              ? { ...task, status: 'running', attempts: 1, evidence: undefined, autoReceipt: undefined, silentFinish: undefined }
              : task,
          ),
        },
        progress: { [MEMBER_ID]: { at: clock, calls: 2 } },
      })
      advance(5 * MIN + 1000)
      const again = await waitForTask(
        store,
        (task) => task.status === 'rework' && task.attempts === 2,
        '新轮静默 ≥5 分钟后再次触发',
      )
      assert.equal(gateRuns(counter), 2, '新 key 后门禁恰再跑一次')
      assert.equal(again.autoReceipt?.exitCode, 3)
      assert.equal(again.evidence?.exitCode, 3)
    },
    { settings: { maxAttempts: 3 } },
  )
})

test('r85-I18 返工达到 maxAttempts=1 上限 → failed；之后巡检/时钟推进不再 claim', async () => {
  await withHarness(
    async ({ h, home, store }) => {
      await enable(h)
      const counter = join(home, 'gate-i18.txt')
      await seedStuck(h, store, taskOf({ acceptance: gateScript(counter, 3) }))
      const failed = await waitForTask(store, (task) => task.status === 'failed', 'exit 3 达到上限应转 failed')
      assert.equal(failed.attempts, 1)
      assert.equal(failed.autoReceipt?.exitCode, 3)
      assert.equal(failed.evidence?.exitCode, 3)
      const noticeCount = noticesOf(store).length
      assert.equal(gateRuns(counter), 1, '第一轮门禁恰跑一次')
      advance(6 * MIN)
      await settle(2)
      assert.equal(taskOfRun(store)?.status, 'failed', 'failed 之后巡检不得再改动任务')
      assert.equal(gateRuns(counter), 1, 'failed 之后不得再跑门禁')
      assert.equal(noticesOf(store).length, noticeCount, 'failed 之后不得再追加账本')
    },
    { settings: { maxAttempts: 1 } },
  )
})

test('r85-I16 新 apply() 首拍立即巡检旧静默任务；saveSettings 重建 watcher 保留巡检账本不立即重扫', async () => {
  useMockClock()
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r85-i16-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  const h1 = makeHarness()
  let h2: Harness | null = null
  try {
    apply(h1.ctx as never, { workspace: home })
    const store = new RunsStore(join(home, '.dsh/auto-team/runs'))
    await enable(h1)
    const counter = join(home, 'gate-i16.txt')
    await seedStuck(h1, store, taskOf({ acceptance: gateScript(counter, 0) }))
    // 实例 1 在首拍 1.5s 前停表：任务仍静默在盘上（没有任何巡检账本）。
    await h1.close()
    const h2i = makeHarness()
    h2 = h2i
    apply(h2i.ctx as never, { workspace: home })
    const done = await waitForTask(store, (task) => task.status === 'done', '新实例首拍应巡检旧静默任务')
    assert.equal(gateRuns(counter), 1, '新实例首拍巡检代跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)

    // 换一个「卡死」任务 t2：此时 in-memory lastSweepAt=T0（新实例首拍已扫过）。
    const counter2 = join(home, 'gate-i16-b.txt')
    const state = store.load(RUN)
    assert.ok(state)
    store.save({
      ...state,
      plan: {
        ...state.plan,
        status: 'dispatching',
        tasks: [{ ...taskOf({ acceptance: gateScript(counter2, 0) }), status: 'running', memberId: MEMBER_ID }],
      },
      taskTimes: { t1: { startedAt: T0 - 6 * MIN } },
      progress: undefined,
      finishedAt: undefined,
    })
    const saved = await h2i.act(SESSION, { type: 'saveSettings', settings: {} })
    assert.equal(saved.error, undefined, `saveSettings 必须受理：${saved.error ?? ''}`)
    await settle(2)
    assert.equal(gateRuns(counter2), 0, '重建 watcher 保留 lastSweepAt：同一周期内不得立即重扫')
    advance(5 * MIN)
    const done2 = await waitForTask(store, (task) => task.status === 'done', '满 5 分钟周期后触发')
    assert.equal(gateRuns(counter2), 1, 'due 周期后门禁恰跑一次')
    assert.equal(done2.autoReceipt?.exitCode, 0)
  } finally {
    await h2?.close()
    await h1.close().catch(() => undefined)
    restoreClock()
    process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})
