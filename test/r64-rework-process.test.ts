/**
 * r64 · 返工流程回归（任务卡 t3）：**返工必须有理由 / 有人接 / 失败可见**。
 *
 * 本轮要杜绝的三种静默状态（与 QA-REPORT.md 同一口径）：
 *  ① 静默返工卡：返工派发复用 `resumeText`（「补齐未完成部分」），成员看不到退出码、证据尾部、
 *     人工打回理由 → 只能盲改，返工退化成「再跑一遍同样的东西」；
 *  ② 静默投递失败：`sendMessage` 抛错却照样把任务翻成 running（成员没收到新指令、任务在跑、
 *     直到 artifact 过期才被发现），或反过来什么都不写（用户看不到「卡在投递」）；
 *  ③ 静默返工用尽：attempts 达上限直接转 failed，账本只有 member → captain，用户永远收不到
 *     「为什么停下、下一步做什么」。
 *
 * 反向验证口径（把实现改回错误版本，这些断言必须变红）：
 *  - 把 `reworkCardText` 换回 `resumeText` → ① 全部必红（缺退出码 / 证据 / 理由 / 「只改失败的部分」）。
 *  - 投递失败后照样 `status: 'running'` → ② 的「保持 rework」必红；不写 `lastDispatchError` →
 *    ② 的「有值」必红；不发 DELIVERY_FAILED skip → ② 的 skipped 必红。
 *  - 返工用尽不补 `captain → user` → ③ 的账本计数必红；补了但不去重 → ③ 的重放计数必红。
 *  - 孤儿兜底不判成员死活 → ④ 的 dispatchTaskIds 必红；提示不去重 → ④ 的二次计数必红。
 *  - `reworkTasks` 过滤放宽成「所有任务」→ ⑤ 的任务 id 列表必红；没有就写空数组 → ⑤ 的缺席必红。
 *
 * 全程真 `RunsStore`（临时目录落盘，读回校验）；⑤ 走真 `createBridge().snapshot()`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GateEvidence, MemberBinding, Plan, PlanTask } from '../src/shared/types.ts'
import type { Bridge } from '../src/host/bridge.ts'
import { createBridge } from '../src/host/bridge.ts'
import { createRoleRepo, type RoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import {
  applyReceipt,
  dispatchReady,
  resumeText,
  reworkCardText,
  type DispatchDeps,
  type SendPort,
} from '../src/host/team/dispatch.ts'
import { sweepOrphanRework, type HostMember } from '../src/host/team/watcher.ts'
import { buildToolSpecs } from '../src/host/tools.ts'
import type { ToolSpec } from '../src/host/adapters.ts'
import { MAX_ATTEMPTS } from '../src/host/config.ts'

const NOW = 1_800_000_000_000
const SESSION = 'sess-r64-process'
const RUN = 'run-r64-process'

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck && pnpm test',
    status: 'rework',
    ...overrides,
  }
}

function makePlan(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW - 60_000,
    status: 'dispatching',
    tasks,
    maxConcurrent: 3,
    ...overrides,
  }
}

function makeState(tasks: PlanTask[], overrides: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: makePlan(tasks),
    plannedAt: NOW - 60_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...overrides,
  }
}

function bindingOf(taskId: string, memberId = 'm-alive', name = 'dev-t1'): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name, spawnedAt: NOW - 10_000 }
}

function evidenceOf(exitCode: number, tail = 'src/a.ts(3,1): error TS2304: Cannot find name x'): GateEvidence {
  return {
    taskId: 't1',
    command: 'pnpm typecheck',
    exitCode,
    tail,
    artifacts: [],
    at: NOW - 5_000,
  }
}

function withStore(run: (store: RunsStore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r64-process-'))
  const store = new RunsStore(dir)
  return run(store, dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function loadOrThrow(store: RunsStore): RunState {
  const state = store.load(RUN)
  assert.ok(state, 'run 状态必须已落盘')
  return state
}

function dispatchLedger(state: RunState): RunState['messages'] {
  return state.messages.filter(
    (message) => message.from === 'captain' && message.taskId === 't1' && message.toMemberId === 'm-alive',
  )
}

function captainNotices(state: RunState, mark: string): RunState['messages'] {
  return state.messages.filter(
    (message) => message.from === 'captain' && message.to === 'user' && message.body.startsWith(mark),
  )
}

/* ------------------------------------------------------------ ① 返工卡文案 */

test('r64① 返工卡带齐证据：attempts/上限、上次退出码、证据尾部、打回理由、验收命令、只改失败的部分', () => {
  const task = makeTask('t1', {
    attempts: 2,
    acceptance: 'pnpm test --filter rework',
    evidence: evidenceOf(7, 'AssertionError: expected 1 to equal 2'),
    review: {
      verdict: 'fail',
      at: NOW + 1,
      by: 'qa',
      reasons: ['边界用例未覆盖', '缺少回滚说明'],
    },
  })
  const card = reworkCardText(task, 3)

  assert.notEqual(card, resumeText(task), '返工卡不许再是通用续跑文案（静默返工卡 ①）')
  assert.match(card, /第 2\/3 次返工/, '必须写清「第几次 / 上限几次」')
  assert.match(card, /退出码：7/, '必须带上上一轮门禁退出码')
  assert.match(card, /AssertionError: expected 1 to equal 2/, '必须带上证据尾部原文')
  assert.match(card, /边界用例未覆盖/, '人工打回理由必须逐条出现')
  assert.match(card, /缺少回滚说明/, '人工打回理由必须逐条出现')
  assert.match(card, /pnpm test --filter rework/, '验收命令原文必须出现')
  assert.match(card, /只改失败的部分/, '必须明确告知「只改失败的部分」，避免重做已完成部分')
})

test('r64① 长证据按码点截断到 ≤1200 且带截断标记（不把整段日志塞给成员）', () => {
  // 用 CJK 扩展 A 区码点做哨兵：静态文案里不会出现这些字符，超出部分一旦混进来必被抓到。
  const chars = Array.from({ length: 1500 }, (_, index) => String.fromCodePoint(0x3400 + index))
  const card = reworkCardText(
    makeTask('t1', { attempts: 1, evidence: evidenceOf(1, chars.join('')) }),
    3,
  )

  const fenceStart = card.indexOf('```\n', card.indexOf('输出尾部：')) + 4
  const fenceEnd = card.indexOf('\n```', fenceStart)
  assert.ok(fenceStart > 3 && fenceEnd > fenceStart, '证据尾部必须放在代码块里')
  const fenced = card.slice(fenceStart, fenceEnd)

  assert.equal(Array.from(fenced).length, 1200, '证据尾部超过 1200 码点时必须截断到 1200')
  assert.equal(fenced, chars.slice(0, 1200).join(''), '截断必须保留**前** 1200 个码点（原文开头）')
  assert.equal(card.includes(chars[1200]!), false, '第 1201 个码点不允许泄漏进卡片')
  assert.match(card, /证据已截断/, '截断必须有可见标记')
  assert.match(card, /原文共 1500 字符/, '截断标记必须给出原文长度，避免成员以为日志就这么短')
})

/* -------------------------------------------------- ② 投递闸门：失败不得静默翻 running */

function dispatchDepsOf(
  store: RunsStore,
  roles: RoleRepo,
  sendMessage: SendPort,
  members: HostMember[] = [{ id: 'm-alive', name: 'dev-t1', status: 'running' }],
): DispatchDeps {
  return {
    store,
    roles,
    // 返工续跑不该新建成员；万一走到 spawn 说明路由错了，让用例直接红。
    spawn: async () => {
      throw new Error('返工续跑不许 spawn 新成员')
    },
    buildPrompt: () => 'member prompt',
    listMembers: async () => members,
    sendMessage,
    maxAttempts: () => 3,
    now: () => NOW,
  }
}

test('r64② 投递抛错：任务保持 rework、lastDispatchError 有值、skipped 含 DELIVERY_FAILED', async () => {
  await withStore(async (store, dir) => {
    const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
    roles.seed()
    store.save(makeState([makeTask('t1', { attempts: 1, evidence: evidenceOf(1) })], { bindings: [bindingOf('t1')] }))

    const cards: string[] = []
    const deps = dispatchDepsOf(store, roles, async (_memberId, text) => {
      cards.push(text)
      throw new Error('宿主发送队列不可用')
    })

    const result = await dispatchReady(loadOrThrow(store), deps)

    // ① 拒绝码必须可见：调度器/面板靠它解释「为什么没派出去」。
    assert.deepEqual(result.skipped, [{ taskId: 't1', reason: 'DELIVERY_FAILED' }])
    assert.ok(cards.length >= 1, '失败前确实尝试过投递（断的不是「压根没发」）')

    const afterFail = loadOrThrow(store)
    const task = afterFail.plan.tasks[0]!
    // ② 状态机不许被「发送失败」推着走：没收到新指令的成员不该被记成在跑。
    assert.equal(task.status, 'rework', '投递失败后任务必须保持 rework（静默投递失败 ②）')
    assert.match(task.lastDispatchError ?? '', /宿主发送队列不可用/, 'lastDispatchError 必须写清失败原因')
    // ③ 失败必须对用户可见，且不能伪装成「已派活」。
    assert.equal(captainNotices(afterFail, '【投递失败】').length, 1, '必须写一条 captain → user 的投递失败提示')
    assert.equal(dispatchLedger(afterFail).length, 0, '消息没送达，账本里不许出现「已派活」记录')
  })
})

test('r64② 下一轮投递成功：任务转 running，派发账本有且只有一条，lastDispatchError 清除', async () => {
  await withStore(async (store, dir) => {
    const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
    roles.seed()
    store.save(
      makeState([makeTask('t1', { attempts: 1, evidence: evidenceOf(1), lastDispatchError: '续跑消息未送达：宿主发送队列不可用' })], {
        bindings: [bindingOf('t1')],
      }),
    )

    let fail = true
    const cards: string[] = []
    const deps = dispatchDepsOf(store, roles, async (_memberId, text) => {
      if (fail) throw new Error('宿主发送队列不可用')
      cards.push(text)
      return { ok: true }
    })

    await dispatchReady(loadOrThrow(store), deps)
    fail = false
    const second = await dispatchReady(loadOrThrow(store), deps)

    const afterOk = loadOrThrow(store)
    const task = afterOk.plan.tasks[0]!
    assert.equal(task.status, 'running', '投递成功后必须翻成 running（派发的唯一依据是投递结果）')
    assert.equal(task.lastDispatchError, undefined, '投递成功后必须清掉 lastDispatchError（不残留旧失败）')
    assert.equal(task.attempts, 1, '投递成功不是一次新的返工，attempts 不许变')

    assert.ok(second.started.length === 0, '续跑已有成员不算新建成员')
    assert.equal(cards.length, 1, '成功那一轮只发一次')
    assert.match(cards[0]!, /^【返工派发】/, '成功投递的必须是返工卡（带证据），不是通用续跑文案')
    assert.equal(dispatchLedger(afterOk).length, 1, '账本有且只有一条派发记录（含失败那一轮不能重复记）')
  })
})

/* ------------------------------------------------------- ③ 返工用尽必须失败可见 */

test('r64③ 返工用尽：转 failed + 一条 captain → user（含 taskId/次数/建议），重放回执不重复写', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1', { attempts: 1, evidence: evidenceOf(1) })]))

    const first = applyReceipt(
      loadOrThrow(store),
      't1',
      { verdict: 'rework', note: '仍缺边界用例', evidence: evidenceOf(1) },
      NOW + 1,
      2,
    )
    store.save(first)

    const afterExhausted = loadOrThrow(store)
    assert.equal(afterExhausted.plan.tasks[0]!.status, 'failed', 'attempts 达上限必须转 failed（静默返工用尽 ③）')
    assert.equal(afterExhausted.plan.tasks[0]!.attempts, 2)

    const notices = captainNotices(afterExhausted, '【返工用尽】')
    assert.equal(notices.length, 1, '必须补一条 captain → user 的可见通知')
    const body = notices[0]!.body
    assert.match(body, /t1/, '通知必须点名 taskId')
    assert.match(body, /2\/2/, '通知必须写明次数（第几次 / 上限）')
    assert.match(body, /下一步/, '通知必须给出可执行建议（改验收后重跑 / 重派 / 取消）')
    assert.match(body, /改验收后重跑/, '建议不能只写「人工处理」这种无法照做的空话')

    // 回执重放（用户连点 / 事件重投）：状态照旧，但账本不许再长一条。
    const replay = applyReceipt(loadOrThrow(store), 't1', { verdict: 'rework', note: '仍缺边界用例' }, NOW + 2, 2)
    store.save(replay)
    const afterReplay = loadOrThrow(store)
    assert.equal(captainNotices(afterReplay, '【返工用尽】').length, 1, '重复回执不许重复写用户通知')
  })
})

/* -------------------------------------------------------------- ④ 孤儿返工兜底 */

test('r64④ 成员已死的 rework：被 sweepOrphanRework 扫出并退役死绑定（状态仍由派发改）', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1')], { bindings: [bindingOf('t1', 'm-dead', 'dev-dead')] }))
    const state = loadOrThrow(store)

    const swept = sweepOrphanRework(state, {
      now: NOW,
      maxAttempts: 3,
      members: [] as HostMember[],
    })

    assert.deepEqual(swept.dispatchTaskIds, ['t1'], '成员已死的 rework 必须交给调用方补推派发')
    assert.equal(swept.state.plan.tasks[0]!.status, 'rework', '兜底只退役绑定，不许自己翻任务状态')
    assert.equal(swept.state.bindings[0]!.retired, true, '死绑定必须退役，否则派发闸门永远说「已经派过了」')

    store.save(swept.state)
    const reloaded = loadOrThrow(store)
    assert.equal(reloaded.bindings[0]!.retired, true, '退役必须落盘（下一轮 tick 从盘上读）')
  })
})

test('r64④ terminated 计划里的 rework：写一次提示、二次不重复', async () => {
  await withStore(async (store) => {
    store.save(makeState([makeTask('t1', { attempts: 1 })], { plan: makePlan([makeTask('t1', { attempts: 1 })], { status: 'terminated' }) }))

    const first = sweepOrphanRework(loadOrThrow(store), { now: NOW, maxAttempts: 3, members: [] })
    assert.deepEqual(first.notifiedTaskIds, ['t1'], '已收口计划里的 rework 必须提示')
    assert.deepEqual(first.dispatchTaskIds, [], '已收口计划不许再派发')
    store.save(first.state)

    const notices = captainNotices(loadOrThrow(store), '【返工无人接手】')
    assert.equal(notices.length, 1, '必须写一条 captain → user 提示')
    assert.match(notices[0]!.body, /t1/, '提示必须点名 taskId')
    assert.match(notices[0]!.body, /计划已收口/, '提示必须说明「为什么不会再有人接」')
    assert.match(notices[0]!.body, /请重开计划/, '提示必须给出下一步')

    const second = sweepOrphanRework(loadOrThrow(store), { now: NOW + 60_000, maxAttempts: 3, members: [] })
    assert.deepEqual(second.notifiedTaskIds, [], '二次扫描不许再提示')
    store.save(second.state)
    assert.equal(
      captainNotices(loadOrThrow(store), '【返工无人接手】').length,
      1,
      '重复扫描不许把账本刷长（用户会更看不到真正的新信息）',
    )
  })
})

/* ------------------------------------------- ⑤ auto_team_status 的 reworkTasks 投影 */

interface Harness {
  dir: string
  store: RunsStore
  roles: RoleRepo
  bridge: Bridge
  cleanup: () => void
}

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r64-status-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
  roles.seed()
  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [], renamed: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt: (state) => state,
    sendMessage: async () => ({ ok: true }),
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => NOW,
  })
  return { dir, store, roles, bridge, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function statusSpecOf(store: RunsStore, roles: RoleRepo, bridge: Bridge): ToolSpec {
  const spec = buildToolSpecs({ store, roles, bridge, now: () => NOW }).find((item) => item.name === 'auto_team_status')
  assert.ok(spec, 'auto_team_status 必须存在')
  return spec
}

async function callStatus(spec: ToolSpec): Promise<Record<string, unknown>> {
  return (await spec.handler({}, { agent: { id: SESSION }, callId: 'call-r64-process' })) as Record<string, unknown>
}

test('r64⑤ reworkTasks 形状逐字段（只列 rework/failed），没有时字段整体缺席', async () => {
  const h = createHarness()
  try {
    // 桥先建、状态后落盘：避开 createBridge 启动期的残留计划对账；并显式打开本会话开关
    // （status 工具先判 enabled，未启用时只回 NOT_ENABLED，读不到 reworkTasks）。
    h.bridge.setEnabled(SESSION, true)
    h.store.save(
      makeState([
        makeTask('t1', {
          attempts: 2,
          evidence: evidenceOf(3),
          review: { verdict: 'fail', at: NOW, by: 'qa', reasons: ['边界用例未覆盖'] },
          lastDispatchError: '续跑消息未送达：host session closed',
        }),
        makeTask('t2', { status: 'failed', attempts: MAX_ATTEMPTS }),
        makeTask('t3', { status: 'done' }),
      ]),
    )

    const status = await callStatus(statusSpecOf(h.store, h.roles, h.bridge))
    assert.equal(status.ok, true, '有计划的会话必须能查状态')

    const rows = status.reworkTasks as Array<Record<string, unknown>>
    assert.ok(Array.isArray(rows), 'reworkTasks 必须是数组')
    assert.deepEqual(
      rows.map((row) => row.taskId),
      ['t1', 't2'],
      '只列 rework/failed —— done 混进来等于把「已完成」报成「卡住了」',
    )

    const t1 = rows[0]!
    assert.deepEqual(
      Object.keys(t1).sort(),
      ['attempts', 'lastDispatchError', 'lastExitCode', 'maxAttempts', 'reasons', 'taskId'],
      '形状逐字段（多一个/少一个都会让队长读错）',
    )
    assert.equal(t1.attempts, 2)
    assert.equal(t1.maxAttempts, MAX_ATTEMPTS)
    assert.equal(t1.lastExitCode, 3)
    assert.deepEqual(t1.reasons, ['边界用例未覆盖'])
    assert.equal(t1.lastDispatchError, '续跑消息未送达：host session closed')

    const t2 = rows[1]!
    assert.equal('lastExitCode' in t2, false, '没有门禁证据时 lastExitCode 缺席（不写 null 冒充）')
    assert.deepEqual(t2.reasons, [], '没被人工打回 → 空数组，不编理由')
    assert.equal('lastDispatchError' in t2, false, '没有投递失败 → 字段缺席')

    // 全部 done：reworkTasks 必须**整个缺席**，空数组会把「没人卡住」伪装成异常段。
    h.store.save(makeState([makeTask('t3', { status: 'done' })]))
    const clean = await callStatus(statusSpecOf(h.store, h.roles, h.bridge))
    assert.equal('reworkTasks' in clean, false, '没有 rework/failed 时字段必须缺席，不能是空数组')
  } finally {
    h.cleanup()
  }
})
