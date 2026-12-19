/**
 * r85 g4：QA 独立验收（独立夹具，不复用实现方测试的常量/夹具/断言）。
 *
 * 覆盖用户任务卡要求：
 *  - 5 分钟节流（QP1 纯函数边界 + QI3 真实 tick 周期闸）
 *  - 卡住识别（QP2 六时间戳取最大 / 静默恰满 5 分钟边界；QI2 活跃任务不误触发）
 *  - 重新触发回执（QI1 无 silentFinish 的卡死 running 任务 → 巡检经 bridge.act('receipt') 执行门禁一次 → done）
 *  - 暂停 / 幂等 / 在飞不重复（QP3 跳过原因与优先级；QP4 节流/冷却边界；QP5 幂等键；QI4 慢门禁在飞；QI5 任务暂停）
 *  - 重启回归（QI6 重新 apply() 新实例首拍立即巡检旧静默任务）
 *
 * 夹具独立性：自有 session/run/member 名字、自有时钟原点、自建假宿主与 gate 计数脚本；
 * 只 import 产品模块，不 import `test/r85-receipt-watchdog-wiring.test.ts` 或 `test/r85-receipt-watchdog.test.ts`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../src/host/index.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { autoReceiptKeyOf } from '../src/host/team/auto-receipt.ts'
import {
  RECEIPT_WATCHDOG_KEY_COOLDOWN_MS,
  RECEIPT_WATCHDOG_PERIOD_MS,
  RECEIPT_WATCHDOG_QUIET_MS,
  RECEIPT_WATCHDOG_TASK_THROTTLE_MS,
  receiptWatchdogCandidateOf,
  receiptWatchdogCooldownElapsed,
  receiptWatchdogDue,
  receiptWatchdogThrottled,
  type ReceiptWatchdogFacts,
} from '../src/host/team/receipt-watchdog.ts'
import type { MemberBinding, Plan, PlanTask, TaskStatus } from '../src/shared/types.ts'

const SESSION = 'r85q-session'
const RUN = 'r85q-run'
const MEMBER_ID = 'r85q-m1'
const MEMBER_NAME = 'r85q-dev'
const T0 = 1_850_000_000_000
const MIN = 60_000
const QUIET = RECEIPT_WATCHDOG_QUIET_MS
const PERIOD = RECEIPT_WATCHDOG_PERIOD_MS

/* ───────────────────────────── 注入时钟 ───────────────────────────── */

const nativeNow = Date.now.bind(Date)
let qclock = T0
function useClock(): void {
  qclock = T0
  Date.now = () => qclock
}
function restoreClock(): void {
  Date.now = nativeNow
}
function advance(ms: number): void {
  qclock += ms
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** watcher tick 为 1500ms：1.7s 保证跨过恰好/至少一拍。 */
const ticks = (n: number): Promise<void> => pause(1700 * n)

/* ───────────────────────────── 假宿主（自建） ───────────────────────────── */

interface FakeRes {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (text: string) => void
}
interface RouteDef {
  kind: string
  path: string
  handler: (req: EventEmitter, res: FakeRes) => Promise<void>
}
interface QHarness {
  ctx: Record<string, unknown>
  warnings: string[]
  disposers: Array<() => void | Promise<void>>
  act(sessionId: string, action: unknown): Promise<{ data?: unknown; error?: string; status?: number }>
  close(): Promise<void>
}

function buildHarness(): QHarness {
  const routes: RouteDef[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const warnings: string[] = []
  const members = [{ id: MEMBER_ID, name: MEMBER_NAME, status: 'running' }]
  const agentCache = new Map<string, { id: string; name: string; ctx: { on: (event: string, listener: (...args: unknown[]) => void) => () => void } }>()
  const agentOf = (id: string) => {
    let agent = agentCache.get(id)
    if (agent !== undefined) return agent
    const row = members.find((m) => m.id === id)
    if (row === undefined) return undefined
    agent = { id, name: row.name, ctx: { on: () => () => {} } }
    agentCache.set(id, agent)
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
      listMembers: async () => members.map((m) => ({ ...m })),
      spawnTeammate: async () => {
        throw new Error('r85Q 用例不派发成员')
      },
      sendMessage: async () => {},
    },
    llm: { resolveCallConfig: (config: unknown) => config },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    effect: (dispose: () => void | Promise<void>) => void disposers.push(dispose),
    on: () => {},
    logger: {
      warn: (text: string) => void warnings.push(text),
      info: () => {},
    },
  }
  const harness: QHarness = {
    ctx,
    warnings,
    disposers,
    async act(sessionId, action) {
      const route = routes.find((r) => r.path === '/api/auto-team' && r.kind === 'prefix')
      assert.ok(route, 'apply() 应注册 /api/auto-team 路由')
      const req = new EventEmitter() as EventEmitter & { url: string; method: string }
      req.url = '/api/auto-team/act'
      req.method = 'POST'
      const pending = new Promise<{ data?: unknown; error?: string; status?: number }>((resolve) => {
        const res: FakeRes = {
          statusCode: 0,
          setHeader: () => {},
          end: (text: string) => resolve(JSON.parse(text) as { data?: unknown; error?: string; status?: number }),
        }
        void route.handler(req, res)
      })
      req.emit('data', Buffer.from(JSON.stringify({ sessionId, action })))
      req.emit('end')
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
  return harness
}

async function enableH(h: QHarness): Promise<void> {
  const r = await h.act(SESSION, { type: 'toggle', enabled: true })
  assert.equal(r.error, undefined, `toggle 必须受理：${r.error ?? ''}`)
}

/* ───────────────────────────── 夹具 ───────────────────────────── */

function qTask(over: Partial<PlanTask> = {}): PlanTask {
  return {
    id: 't1',
    title: 'r85Q 卡在回执上的任务',
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status: 'running',
    memberId: MEMBER_ID,
    ...over,
  }
}

function qBinding(): MemberBinding {
  return { taskId: 't1', roleId: 'dev', memberId: MEMBER_ID, name: MEMBER_NAME, spawnedAt: T0 - 6 * MIN - 30_000 }
}

interface SeedOpts {
  taskPauses?: RunState['taskPauses']
  progress?: RunState['progress']
  planStatus?: Plan['status']
}

/** 播一个「卡死」running 任务：时间戳都 ≥5 分钟前、无 evidence、无 silentFinish、成员绑定未退休。 */
function seedStuck(store: RunsStore, task: PlanTask, opts: SeedOpts = {}): void {
  const state: RunState = {
    version: RUN_STATE_VERSION,
    plan: {
      runId: RUN,
      sessionId: SESSION,
      createdAt: T0 - 7 * MIN,
      status: opts.planStatus ?? 'dispatching',
      tasks: [task],
      maxConcurrent: 3,
    },
    plannedAt: T0 - 7 * MIN,
    messages: [],
    bindings: [qBinding()],
    routeAudits: [],
    taskTimes: { [task.id]: { startedAt: T0 - 6 * MIN } },
    ...(opts.progress !== undefined ? { progress: opts.progress } : {}),
    ...(opts.taskPauses !== undefined ? { taskPauses: opts.taskPauses } : {}),
  }
  store.save(state)
}

function gateCmd(counterFile: string, exitCode: number): string {
  const inner = `require('fs').appendFileSync('${counterFile}','x');process.exit(${exitCode})`
  return `node -e "${inner}"`
}

/** 计数文件出现后一直等着 release 文件（或 25s 兜底）才退出的慢门禁。 */
function slowGateCmd(counterFile: string, releaseFile: string): string {
  const inner = `const fs=require('fs');fs.appendFileSync('${counterFile}','x');const end=Date.now()+25000;const t=setInterval(function(){if(fs.existsSync('${releaseFile}')||Date.now()>end){clearInterval(t);process.exit(0)}},50)`
  return `node -e "${inner}"`
}

function gateRuns(counterFile: string): number {
  if (!existsSync(counterFile)) return 0
  return readFileSync(counterFile, 'utf8').split('x').length - 1
}

function taskOf(store: RunsStore): PlanTask | undefined {
  return store.load(RUN)?.plan.tasks.find((t) => t.id === 't1')
}

function describe(store: RunsStore): string {
  const t = taskOf(store)
  if (t === undefined) return 'task 不存在'
  return `status=${t.status} attempts=${t.attempts ?? 0} autoReceipt=${JSON.stringify(t.autoReceipt)} evidence=${JSON.stringify(t.evidence?.exitCode)}`
}

async function waitTask(store: RunsStore, read: (t: PlanTask) => boolean, what: string, timeoutMs = 20_000): Promise<PlanTask> {
  const started = nativeNow()
  for (;;) {
    const t = taskOf(store)
    if (t !== undefined && read(t)) return t
    if (nativeNow() - started > timeoutMs) throw new Error(`等待超时：${what}（当前：${describe(store)}）`)
    await pause(25)
  }
}

async function waitUntil(cond: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const started = nativeNow()
  while (!cond()) {
    if (nativeNow() - started > timeoutMs) throw new Error(`等待超时：${what}`)
    await pause(25)
  }
}

async function withQHarness(
  fn: (x: { h: QHarness; home: string; store: RunsStore }) => Promise<void>,
  settings?: Record<string, unknown>,
): Promise<void> {
  useClock()
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r85q-'))
  if (settings !== undefined) {
    mkdirSync(join(home, '.dsh/auto-team'), { recursive: true })
    writeFileSync(join(home, '.dsh/auto-team/settings.json'), JSON.stringify(settings), 'utf8')
  }
  const previousHome = process.env.HOME
  process.env.HOME = home
  let h: QHarness | undefined
  try {
    h = buildHarness()
    apply(h.ctx as never, { workspace: home })
    const store = new RunsStore(join(home, '.dsh/auto-team/runs'))
    await fn({ h, home, store })
  } finally {
    if (h !== undefined) await h.close()
    process.env.HOME = previousHome
    restoreClock()
    rmSync(home, { recursive: true, force: true })
  }
}

/* ───────────────────────────── 纯函数（P） ───────────────────────────── */

function okFacts(over: Partial<ReceiptWatchdogFacts> = {}): ReceiptWatchdogFacts {
  return {
    enabled: true,
    planPaused: false,
    taskPaused: false,
    status: 'running',
    hasEvidence: false,
    hasAcceptance: true,
    hasBinding: true,
    now: T0,
    ...over,
  }
}

test('r85Q-P1 周期闸：首扫立即；差 1ms 不扫；满 5 分钟扫；回拨立即扫；四个常量均为 300000', () => {
  assert.equal(receiptWatchdogDue(undefined, T0), true, '无上次巡检时刻 → 立即巡检')
  assert.equal(receiptWatchdogDue(T0, T0 + PERIOD - 1), false, '差 1ms 不得巡检')
  assert.equal(receiptWatchdogDue(T0, T0 + PERIOD), true, '恰满 5 分钟应巡检')
  assert.equal(receiptWatchdogDue(T0, T0 + PERIOD + 1), true)
  assert.equal(receiptWatchdogDue(T0, T0 - 1), true, '时钟回拨 → 立即巡检')
  assert.equal(RECEIPT_WATCHDOG_PERIOD_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_QUIET_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_TASK_THROTTLE_MS, 300_000)
  assert.equal(RECEIPT_WATCHDOG_KEY_COOLDOWN_MS, 300_000)
})

test('r85Q-P2 卡住识别：六个时间戳取最大值；静默恰满 5 分钟才候选；全缺省为 0；回拨保守 ACTIVE', () => {
  const old = T0 - QUIET - 60_000
  const base = { progressAt: old, silentFinishAt: old, startedAt: old, spawnedAt: old, revisedAt: old, lastResumeAt: old }
  const maxAt = old // 六个时间戳全相等 → 最大值就是它
  const judge = (now: number) => receiptWatchdogCandidateOf({ ...okFacts(), ...base, now })

  const justBefore = judge(maxAt + QUIET - 1)
  assert.equal(justBefore.candidate, false, '静默差 1ms 不满 5 分钟不得候选')
  assert.equal(justBefore.reason, 'ACTIVE')
  assert.equal(justBefore.lastActivityAt, maxAt, 'lastActivityAt 取六个时间戳最大值')

  const exact = judge(maxAt + QUIET)
  assert.equal(exact.candidate, true, '静默恰满 5 分钟应候选')
  assert.equal(exact.reason, undefined)
  assert.equal(exact.lastActivityAt, maxAt)

  const fields = ['progressAt', 'silentFinishAt', 'startedAt', 'spawnedAt', 'revisedAt', 'lastResumeAt'] as const
  for (const field of fields) {
    const fresh = maxAt + QUIET - 5_000 // 距今 5 秒
    const d = receiptWatchdogCandidateOf({ ...okFacts(), ...base, [field]: fresh, now: maxAt + QUIET })
    assert.equal(d.candidate, false, `${field} 最新且距今 5 秒 → ACTIVE`)
    assert.equal(d.reason, 'ACTIVE', `${field} 应让候选驳回为 ACTIVE`)
    assert.equal(d.lastActivityAt, fresh, `lastActivityAt 必须等于 ${field} 的值`)
  }

  const empty = receiptWatchdogCandidateOf({ ...okFacts(), now: T0 })
  assert.equal(empty.lastActivityAt, 0, '全部时间戳缺省 → 0')
  assert.equal(empty.candidate, true, '全部缺省且 now 远大于 0 → 候选')

  const rollback = receiptWatchdogCandidateOf({ ...okFacts(), ...base, now: maxAt - 1 })
  assert.equal(rollback.candidate, false, '时钟回拨到 lastActivityAt 之前 → ACTIVE')
  assert.equal(rollback.reason, 'ACTIVE')
  assert.equal(rollback.lastActivityAt, maxAt)
})

test('r85Q-P3 跳过原因：NOT_ENABLED/PLAN_PAUSED/TASK_PAUSED/各非 running 态/HAS_EVIDENCE/NO_ACCEPTANCE/NO_BINDING 且优先级固定', () => {
  const skipCase = (over: Partial<ReceiptWatchdogFacts>, reason: string): void => {
    const d = receiptWatchdogCandidateOf(okFacts(over))
    assert.equal(d.candidate, false, `${JSON.stringify(over)} 不得候选`)
    assert.equal(d.reason, reason, `${JSON.stringify(over)} 的跳过原因应为 ${reason}`)
  }
  skipCase({ enabled: false }, 'NOT_ENABLED')
  skipCase({ planPaused: true }, 'PLAN_PAUSED')
  skipCase({ taskPaused: true }, 'TASK_PAUSED')

  const busyStates: TaskStatus[] = ['pending', 'blocked', 'ready', 'paused', 'gate', 'review', 'done', 'rework', 'failed', 'interrupted', 'waiting', 'cancelled', 'skipped']
  for (const status of busyStates) skipCase({ status }, 'NOT_RUNNING')

  skipCase({ hasEvidence: true }, 'HAS_EVIDENCE')
  skipCase({ hasAcceptance: false }, 'NO_ACCEPTANCE')
  skipCase({ hasBinding: false }, 'NO_BINDING')

  // 多条件同时不满足：按固定优先级返回
  const allOff = okFacts({
    enabled: false,
    planPaused: true,
    taskPaused: true,
    status: 'done',
    hasEvidence: true,
    hasAcceptance: false,
    hasBinding: false,
  })
  assert.equal(receiptWatchdogCandidateOf(allOff).reason, 'NOT_ENABLED')
  assert.equal(receiptWatchdogCandidateOf({ ...allOff, enabled: true }).reason, 'PLAN_PAUSED')
  assert.equal(receiptWatchdogCandidateOf({ ...allOff, enabled: true, planPaused: false }).reason, 'TASK_PAUSED')
  assert.equal(receiptWatchdogCandidateOf({ ...allOff, enabled: true, planPaused: false, taskPaused: false }).reason, 'NOT_RUNNING')
  assert.equal(
    receiptWatchdogCandidateOf({ ...allOff, enabled: true, planPaused: false, taskPaused: false, status: 'running' }).reason,
    'HAS_EVIDENCE',
  )
  assert.equal(
    receiptWatchdogCandidateOf({ ...allOff, enabled: true, planPaused: false, taskPaused: false, status: 'running', hasEvidence: false }).reason,
    'NO_ACCEPTANCE',
  )
  assert.equal(
    receiptWatchdogCandidateOf({ ...allOff, enabled: true, planPaused: false, taskPaused: false, status: 'running', hasEvidence: false, hasAcceptance: true }).reason,
    'NO_BINDING',
  )
  // ACTIVE 是最低优先级：其余全满足但活跃 → ACTIVE；其余全满足且静默 → candidate
  assert.equal(receiptWatchdogCandidateOf(okFacts({ progressAt: T0 - 1000 })).reason, 'ACTIVE')
  assert.equal(receiptWatchdogCandidateOf(okFacts()).candidate, true)
})

test('r85Q-P4 每任务节流与同 key 冷却：undefined / 差 1ms / 恰满 5 分钟 / 时钟回拨', () => {
  assert.equal(receiptWatchdogThrottled(undefined, T0), false, '无上次 kick → 不节流')
  assert.equal(receiptWatchdogThrottled(T0, T0 + PERIOD - 1), true, '差 1ms → 仍在节流期')
  assert.equal(receiptWatchdogThrottled(T0, T0 + PERIOD), false, '恰满 5 分钟 → 放行')
  assert.equal(receiptWatchdogThrottled(T0, T0 - 1), true, '时钟回拨 → 保守节流')

  assert.equal(receiptWatchdogCooldownElapsed(undefined, T0), true, '无上次尝试 → 冷却已过')
  assert.equal(receiptWatchdogCooldownElapsed(T0, T0 + PERIOD - 1), false, '差 1ms → 冷却未过')
  assert.equal(receiptWatchdogCooldownElapsed(T0, T0 + PERIOD), true, '恰满 5 分钟 → 冷却已过')
  assert.equal(receiptWatchdogCooldownElapsed(T0, T0 - 1), false, '时钟回拨 → 冷却未过')
})

test('r85Q-P5 幂等键：runId/taskId/attempts/revisedAt/calls 任一变化都换新键，同输入恒定', () => {
  const input = { runId: RUN, task: { id: 't1', attempts: 0, revisedAt: 111 }, calls: 1 }
  const base = autoReceiptKeyOf(input)
  assert.equal(autoReceiptKeyOf({ ...input, task: { ...input.task } }), base, '同输入必须同键')
  assert.equal(base, `${RUN}|t1|0|111|1`)
  assert.notEqual(autoReceiptKeyOf({ ...input, task: { ...input.task, attempts: 1 } }), base, '返工 attempts 变化 → 新键')
  assert.notEqual(autoReceiptKeyOf({ ...input, task: { ...input.task, revisedAt: 112 } }), base, '需求修订 → 新键')
  assert.notEqual(autoReceiptKeyOf({ ...input, calls: 2 }), base, '成员新推进 calls 变化 → 新键')
  assert.notEqual(autoReceiptKeyOf({ ...input, calls: 0 }), base)
  assert.notEqual(autoReceiptKeyOf({ ...input, runId: `${RUN}-other` }), base, '跨 run 不同键')
})

/* ───────────────────────────── 集成（I，真实 apply()） ───────────────────────────── */

test('r85Q-I1 卡死 running 任务（无 silentFinish/无 evidence）→ 巡检经 bridge.act(receipt) 代跑门禁一次 → done + evidence exit 0', async () => {
  await withQHarness(async ({ h, home, store }) => {
    await enableH(h)
    const counter = join(home, 'qa-i1.counter')
    seedStuck(store, qTask({ acceptance: gateCmd(counter, 0) }))

    const done = await waitTask(store, (t) => t.status === 'done', '巡检代跑门禁 exit 0 后 done')
    assert.equal(gateRuns(counter), 1, '门禁恰执行一次')
    assert.equal(done.autoReceipt?.exitCode, 0, 'autoReceipt 应记本轮回执退出码 0')
    assert.equal(done.evidence?.exitCode, 0, 'evidence 应由真实门禁写入 exit 0')
    assert.equal(done.attempts ?? 0, 0, '门禁通过不增加 attempts')
    const notices = (store.load(RUN)?.messages ?? []).filter((m) => m.from === 'captain' && m.to === 'user' && m.taskId === 't1')
    assert.ok(
      notices.some((m) => m.body.includes('宿主代跑门禁：exit 0 → 已通过')),
      `应有 captain→user 消息「宿主代跑门禁：exit 0 → 已通过」，实际：${JSON.stringify(notices.map((m) => m.body))}`,
    )
  })
})

test('r85Q-I2 卡住识别不误伤：推进距今 <5 分钟的 running 任务多拍不触发；静默满 5 分钟后恰触发一次', async () => {
  await withQHarness(async ({ h, home, store }) => {
    await enableH(h)
    const counter = join(home, 'qa-i2.counter')
    seedStuck(store, qTask({ acceptance: gateCmd(counter, 0) }), { progress: { [MEMBER_ID]: { at: T0, calls: 1 } } })

    await ticks(2)
    assert.equal(gateRuns(counter), 0, '成员刚刚推进过（距今 0 秒）的 running 任务不得被巡检踢走')
    assert.equal(taskOf(store)?.status, 'running', '活跃任务应保持 running')

    advance(6 * MIN)
    const done = await waitTask(store, (t) => t.status === 'done', '静默满 5 分钟后巡检触发 → done')
    assert.equal(gateRuns(counter), 1, '静默后门禁恰触发一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85Q-I3 5 分钟周期闸：上次巡检后不足 5 分钟（任务已卡）不巡检；满 5 分钟那一拍恰触发一次', async () => {
  await withQHarness(async ({ h, home, store }) => {
    await enableH(h)
    const counter = join(home, 'qa-i3.counter')
    // 首拍时任务「活跃」（progress.at=T0），巡检周期已建立但无候选
    seedStuck(store, qTask({ acceptance: gateCmd(counter, 0) }), { progress: { [MEMBER_ID]: { at: T0, calls: 1 } } })
    await ticks(1)
    assert.equal(gateRuns(counter), 0, '首拍无候选（任务活跃）')

    // 把推进时间改回 6 分钟前 → 任务已卡，但距上次巡检不足 5 分钟
    const s = store.load(RUN)
    assert.ok(s)
    store.save({ ...s, progress: { [MEMBER_ID]: { at: T0 - 6 * MIN, calls: 1 } } })
    advance(4 * MIN)
    await ticks(2)
    assert.equal(gateRuns(counter), 0, '距上次巡检仅 4 分钟 → 即使任务已卡也不得巡检')
    assert.equal(taskOf(store)?.status, 'running', '周期未到不得代跑门禁')

    advance(1 * MIN + 1000)
    const done = await waitTask(store, (t) => t.status === 'done', '满 5 分钟周期后触发')
    assert.equal(gateRuns(counter), 1, '满周期后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85Q-I4 在飞不重复：慢门禁执行期间时钟推进到下一周期，下一拍也不得重跑门禁；放行后 done 且门禁共一次', async () => {
  await withQHarness(async ({ h, home, store }) => {
    await enableH(h)
    const counter = join(home, 'qa-i4.counter')
    const release = join(home, 'qa-i4.release')
    seedStuck(store, qTask({ acceptance: slowGateCmd(counter, release) }))

    await waitUntil(() => gateRuns(counter) >= 1, '首拍巡检应触发慢门禁', 8_000)
    assert.equal(gateRuns(counter), 1, '首拍应已触发一次门禁')
    assert.equal(taskOf(store)?.status, 'gate', `门禁在飞时任务应为 gate：${describe(store)}`)

    advance(5 * MIN)
    await ticks(1)
    assert.equal(gateRuns(counter), 1, '在飞期间即使周期已到也不得重跑门禁')
    assert.equal(taskOf(store)?.status, 'gate', '门禁在飞期间任务仍应为 gate')

    writeFileSync(release, 'go')
    const done = await waitTask(store, (t) => t.status === 'done', '放行后慢门禁完成 → done')
    assert.equal(gateRuns(counter), 1, '整个过程门禁只执行一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85Q-I5 暂停：任务暂停期间不巡检、不写 silentFinish、无告警回退；移除暂停且满 5 分钟后恰触发一次', async () => {
  await withQHarness(async ({ h, home, store }) => {
    await enableH(h)
    const counter = join(home, 'qa-i5.counter')
    seedStuck(store, qTask({ acceptance: gateCmd(counter, 0) }), { taskPauses: { t1: { at: T0 - 1000, from: 'running' } } })

    await ticks(1)
    assert.equal(gateRuns(counter), 0, '任务暂停期间不得 kick')
    assert.equal(taskOf(store)?.silentFinish, undefined, '任务暂停不是失败回退，不得写 silentFinish')
    assert.deepEqual(
      h.warnings.filter((line) => /回执|巡检|门禁|BAD_REQUEST/i.test(line)),
      [],
      '任务暂停不应产生告警回退',
    )

    const s = store.load(RUN)
    assert.ok(s)
    const { taskPauses: _pauses, ...withoutPauses } = s
    store.save(withoutPauses)
    advance(4 * MIN)
    await ticks(1)
    assert.equal(gateRuns(counter), 0, '周期未到不得巡检')
    advance(1 * MIN)
    const done = await waitTask(store, (t) => t.status === 'done', '移除暂停满周期后触发一次')
    assert.equal(gateRuns(counter), 1, '移除暂停并满 5 分钟后门禁恰跑一次')
    assert.equal(done.autoReceipt?.exitCode, 0)
  })
})

test('r85Q-I6 重启回归：新 apply() 实例首拍立即巡检旧静默任务；done 后时钟推进也不再重跑门禁', async () => {
  useClock()
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r85q-restart-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  let h1: QHarness | undefined
  let h2: QHarness | undefined
  try {
    h1 = buildHarness()
    apply(h1.ctx as never, { workspace: home })
    await enableH(h1)
    const store = new RunsStore(join(home, '.dsh/auto-team/runs'))
    const counter = join(home, 'qa-i6.counter')
    seedStuck(store, qTask({ acceptance: gateCmd(counter, 0) }))
    const first = await waitTask(store, (t) => t.status === 'done', '第一实例巡检 → done')
    assert.equal(first.autoReceipt?.exitCode, 0)
    assert.equal(gateRuns(counter), 1, '第一实例门禁恰跑一次')

    await h1.close()
    h1 = undefined
    // 把同一任务翻回「卡死 running」（清本轮回执事实），模拟重启前遗留的静默任务
    const s = store.load(RUN)
    assert.ok(s)
    store.save({
      ...s,
      plan: {
        ...s.plan,
        status: 'dispatching',
        tasks: s.plan.tasks.map((t) =>
          t.id === 't1' ? { ...t, status: 'running', attempts: 0, evidence: undefined, autoReceipt: undefined, silentFinish: undefined } : t,
        ),
      },
      taskTimes: { t1: { startedAt: T0 - 6 * MIN } },
      progress: undefined,
      finishedAt: undefined,
    })

    h2 = buildHarness()
    apply(h2.ctx as never, { workspace: home })
    const done = await waitTask(store, (t) => t.status === 'done', '新实例首拍立即巡检旧静默任务')
    assert.equal(gateRuns(counter), 2, '新实例首拍应再代跑一次门禁（旧账本随实例清零、立即巡检）')
    assert.equal(done.autoReceipt?.exitCode, 0)

    // 幂等收尾：已 done 后即使时钟推进到下一周期也不得再跑门禁
    advance(6 * MIN)
    await ticks(1)
    assert.equal(gateRuns(counter), 2, 'done 之后巡检不得再触发门禁')
    assert.equal(taskOf(store)?.status, 'done')
  } finally {
    if (h1 !== undefined) await h1.close()
    if (h2 !== undefined) await h2.close()
    process.env.HOME = previousHome
    restoreClock()
    rmSync(home, { recursive: true, force: true })
  }
})
