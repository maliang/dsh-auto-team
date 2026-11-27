/**
 * r64：返工派发必须带证据、且只有投递成功才把任务翻成 running。
 *
 * 覆盖三件事（对应任务卡 ①②③）：
 *  - `reworkCardText` 的文案契约：第 n/m 次返工、门禁退出码与证据尾部（截断要注明）、
 *    人工打回理由逐条、验收命令原文、「只改失败的部分」、回执 taskId；
 *  - `dispatchReady` 步 b：返工走返工卡、gate/interrupted 仍走通用续跑；投递失败 →
 *    任务保持原状态 + `lastDispatchError` + `DELIVERY_FAILED` skip + 只记一条 captain→user；
 *  - `applyReceipt` 返工用尽 → failed 时补一条幂等的 captain→user 指引。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GateEvidence, MemberBinding, Plan, PlanTask, Role } from '../src/shared/types.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import type { RoleRepo } from '../src/host/roles/repo.ts'
import type { HostMember } from '../src/host/team/watcher.ts'
import {
  applyReceipt,
  dispatchReady,
  resumeText,
  reworkCardText,
  type DispatchDeps,
} from '../src/host/team/dispatch.ts'
import { MAX_ATTEMPTS } from '../src/host/config.ts'
import { skipText } from '../src/host/bridge.ts'

const now = 1_700_000_000_000

const evidence: GateEvidence = {
  taskId: 't1',
  command: 'pnpm typecheck && node --test test/x.test.ts',
  exitCode: 1,
  tail: 'not ok 3 - 期望 running，实际 rework\n  at test/x.test.ts:12:3',
  artifacts: [],
  at: now,
}

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck && node --test test/x.test.ts',
    status: 'pending',
    ...overrides,
  }
}

function makePlan(tasks: PlanTask[], overrides: Partial<Plan> = {}): Plan {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    createdAt: now,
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
    plannedAt: now,
    messages: [],
    bindings: [],
    routeAudits: [],
    ...overrides,
  }
}

function makeRole(id: string): Role {
  return { id, name: id, duty: '负责交付', skillIds: [], builtin: true, updatedAt: now }
}

function makeRoleRepo(roles: Role[]): RoleRepo {
  const map = new Map(roles.map((role) => [role.id, role]))
  return {
    list: () => [...map.values()],
    get: (id: string) => map.get(id),
    save: (role: Role) => ({ ok: true as const, role }),
    remove: () => ({ ok: true as const }),
    seed: () => {},
    restoreDefaults: () => ({ restored: [], kept: [] }),
  }
}

function bindingOf(taskId: string, name: string, memberId = `m-${name}`): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name, spawnedAt: now }
}

function makeStore(): { store: RunsStore; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r64-'))
  return { store: new RunsStore(dir), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function makeDeps(store: RunsStore, members: HostMember[]): DispatchDeps {
  return {
    store,
    roles: makeRoleRepo([makeRole('dev')]),
    buildPrompt: (input) => `你是 ${input.role?.name ?? '成员'}；任务：${input.task.title}（${input.name}）`,
    listMembers: async () => members,
    spawn: async (input) => ({ ok: true, memberId: `m-${input.name}` }),
    hostConcurrency: () => ({ limit: 8, source: 'host' }),
    now: () => now,
  }
}

const captainUserNotices = (state: RunState, taskId: string): string[] =>
  state.messages
    .filter((message) => message.taskId === taskId && message.from === 'captain' && message.to === 'user')
    .map((message) => message.body)

const captainMemberMessages = (state: RunState, taskId: string): string[] =>
  state.messages
    .filter((message) => message.taskId === taskId && message.from === 'captain' && message.to !== 'user')
    .map((message) => message.body)

/* ─────────────────────────── ① reworkCardText 文案契约 ─────────────────────────── */

test('reworkCardText：带第 n/m 次返工、退出码、证据尾部、打回理由、验收命令与回执 taskId', () => {
  const task = makeTask('t1', {
    status: 'rework',
    attempts: 2,
    evidence,
    review: { verdict: 'fail', at: now, by: 'reviewer', reasons: ['断言没覆盖非法输入', '没有清理临时目录'] },
  })

  const text = reworkCardText(task, 5)

  assert.match(text, /第 2\/5 次返工/, '必须写清这是第几次返工（不准只发一句「继续执行任务」）')
  assert.match(text, /退出码：1/, '必须带上次门禁退出码')
  assert.ok(text.includes('期望 running，实际 rework'), '必须带证据尾部原文')
  assert.ok(text.includes(`\`${task.acceptance}\``), '验收命令必须原文照抄（成员据此复跑）')
  assert.match(text, /只改失败的部分，不要重做已完成部分/)
  assert.ok(
    text.includes('- 断言没覆盖非法输入') && text.includes('- 没有清理临时目录'),
    '人工打回理由必须逐条列出（每条一行）',
  )
  assert.match(text, /taskId = t1/, '回执必须写明 taskId')
  assert.ok(!text.includes('证据已截断'), '证据没超长时不许写截断提示')
})

test('reworkCardText：证据尾部超过 1200 字符时必须截断并注明原文长度', () => {
  const tail = `${'x'.repeat(1199)}${'y'.repeat(801)}` // 2000 字符，第 1200 个字符是 y
  const task = makeTask('t1', { status: 'rework', attempts: 1, evidence: { ...evidence, tail } })

  const text = reworkCardText(task, 3)

  assert.ok(text.includes('x'.repeat(1199)), '前 1199 字符必须保留')
  assert.ok(text.includes('证据已截断'), '截断必须有显式提示（静默截断会被当成完整输出）')
  assert.ok(text.includes('原文共 2000 字符'), '必须注明原文总长度')
  assert.ok(!text.includes('y'.repeat(801)), '超出上限的部分不得进入文案')
})

test('reworkCardText：没有证据/没有打回理由时给出可读兜底，且 n/m 不自相矛盾', () => {
  const task = makeTask('t1', { status: 'rework', attempts: 4 })

  const text = reworkCardText(task, 3)

  assert.match(text, /第 4\/4 次返工/, '上限小于已发生次数时不得写出「第 4/3 次」')
  assert.match(text, /无门禁证据/)
  assert.ok(!text.includes('人工验收打回理由'), '没有打回理由时不写空小节')
})

test('resumeText 保持不变：gate/interrupted 仍走通用续跑文案', () => {
  const task = makeTask('t1', { status: 'gate' })
  assert.match(resumeText(task), /继续执行任务 t1/)
  assert.ok(!resumeText(task).includes('返工'))
})

/* ─────────────────── ② 步 b：返工卡 + 投递成功才翻 running ─────────────────── */

/** 造一个「返工中、成员还活着」的 run。 */
function reworkRun(overrides: Partial<PlanTask> = {}, withError = false): RunState {
  const task = makeTask('t1', {
    status: 'rework',
    attempts: 1,
    memberId: 'm-dev-t1',
    evidence,
    review: { verdict: 'fail', at: now, by: 'reviewer', reasons: ['缺少边界用例'] },
    ...(withError ? { lastDispatchError: '上一轮的失败遗留' } : {}),
    ...overrides,
  })
  return makeState([task], { bindings: [bindingOf('t1', 'dev-t1', 'm-dev-t1')] })
}

test('dispatch 步 b：rework 任务发返工卡（不是 resumeText），成功后翻 running 并落账', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun()
    const sent: string[] = []
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async (_memberId, text) => {
      sent.push(text)
      return { ok: true }
    }

    const result = await dispatchReady(state, deps)

    assert.equal(sent.length, 1)
    assert.equal(sent[0], reworkCardText(state.plan.tasks[0]!), '返工派发必须逐字使用返工卡')
    assert.equal(result.state.plan.tasks[0]?.status, 'running')
    assert.equal(result.state.plan.tasks[0]?.lastDispatchError, undefined)
    assert.deepEqual(captainMemberMessages(result.state, 't1'), [sent[0]])
    assert.deepEqual(
      result.skipped.map((item) => item.reason),
      ['ALREADY_RUNNING'],
    )
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：interrupted 任务仍发通用续跑文案（返工卡只服务 rework）', async () => {
  const { store, cleanup } = makeStore()
  try {
    const task = makeTask('t1', { status: 'interrupted', memberId: 'm-dev-t1', evidence })
    const state = makeState([task], { bindings: [bindingOf('t1', 'dev-t1', 'm-dev-t1')] })
    const sent: string[] = []
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async (_memberId, text) => {
      sent.push(text)
      return { ok: true }
    }

    const result = await dispatchReady(state, deps)

    assert.equal(sent[0], resumeText(task))
    assert.equal(result.state.plan.tasks[0]?.status, 'running', 'interrupted 续跑成功后照旧翻 running')
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：sendMessage 抛错 → 任务保持 rework、写 lastDispatchError、skip=DELIVERY_FAILED、不写已派活证据', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun()
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async () => {
      throw new Error('host session closed')
    }

    const result = await dispatchReady(state, deps)

    const task = result.state.plan.tasks[0]
    assert.equal(task?.status, 'rework', '消息没送到就不许把任务翻成 running（否则没人再管它）')
    assert.match(task?.lastDispatchError ?? '', /host session closed/, '失败原因必须落盘给人看')
    assert.deepEqual(
      result.skipped.map((item) => [item.taskId, item.reason]),
      [['t1', 'DELIVERY_FAILED']],
    )
    assert.deepEqual(captainMemberMessages(result.state, 't1'), [], '没送达的消息不能记成「已派活」')
    const notices = captainUserNotices(result.state, 't1')
    assert.equal(notices.length, 1, '投递失败必须有一条 captain→user')
    assert.match(notices[0]!, /t1/)
    assert.match(notices[0]!, /1\/3/, '文案必须带当前 attempts/maxAttempts')
    assert.match(notices[0]!, /改验收后重跑 \/ 在面板上重派 \/ 取消/)
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：sendMessage 返回 ok=false 同样算投递失败（错误原文进 lastDispatchError）', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun()
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async () => ({ ok: false, error: '目标成员不在本会话' })

    const result = await dispatchReady(state, deps)

    assert.equal(result.state.plan.tasks[0]?.status, 'rework')
    assert.match(result.state.plan.tasks[0]?.lastDispatchError ?? '', /目标成员不在本会话/)
    assert.deepEqual(captainMemberMessages(result.state, 't1'), [])
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：连续两轮都投递失败时 captain→user 通知只写一次（幂等），任务仍可重试', async () => {
  const { store, cleanup } = makeStore()
  try {
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async () => ({ ok: false })

    const first = await dispatchReady(reworkRun(), deps)
    const second = await dispatchReady(first.state, deps)

    assert.equal(second.state.plan.tasks[0]?.status, 'rework')
    assert.equal(captainUserNotices(second.state, 't1').length, 1, '同 taskId + 同原因只记一次')
    assert.deepEqual(
      second.skipped.map((item) => item.reason),
      ['DELIVERY_FAILED'],
      '下一轮仍然重试，不因已记过通知就放弃',
    )
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：投递成功后清除历史 lastDispatchError（失败痕迹不残留）', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun({}, true)
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.sendMessage = async () => ({ ok: true })

    const result = await dispatchReady(state, deps)

    assert.equal(result.state.plan.tasks[0]?.status, 'running')
    assert.ok(
      !('lastDispatchError' in (result.state.plan.tasks[0] ?? {})),
      '投递成功后字段应被删除，而不是留一个 undefined',
    )
  } finally {
    cleanup()
  }
})

/* ─────────────── ③ 返工用尽转 failed：补一条幂等的 captain→user ─────────────── */

test('applyReceipt：返工用尽转 failed 时写一条 captain→user（含 attempts/上限与下一步），重放不重复', () => {
  const task = makeTask('t1', { status: 'running', attempts: 2, memberId: 'm-dev-t1', evidence })
  const state = makeState([task], { bindings: [bindingOf('t1', 'dev-t1')] })
  const receipt = { verdict: 'rework' as const, note: '仍红在边界用例', evidence }

  const once = applyReceipt(state, 't1', receipt, now, MAX_ATTEMPTS)

  assert.equal(once.plan.tasks[0]?.status, 'failed')
  const notices = captainUserNotices(once, 't1')
  assert.equal(notices.length, 1, '返工用尽必须让用户看见（不能只留在 member→captain 证据里）')
  assert.match(notices[0]!, /t1/)
  assert.match(notices[0]!, /3\/3/, '文案必须带 attempts/maxAttempts')
  assert.match(notices[0]!, /改验收后重跑 \/ 在面板上重派 \/ 取消/)
  assert.match(notices[0]!, /仍红在边界用例/, '成员备注要带给人看')

  const replay = applyReceipt(once, 't1', receipt, now, MAX_ATTEMPTS)
  assert.equal(replay.plan.tasks[0]?.status, 'failed')
  assert.equal(captainUserNotices(replay, 't1').length, 1, '回执重放不得重复写通知')
})

test('applyReceipt：未用尽的返工不写 captain→user，状态仍是 rework（状态机语义不变）', () => {
  const task = makeTask('t1', { status: 'running', attempts: 0, memberId: 'm-dev-t1', evidence })
  const state = makeState([task], { bindings: [bindingOf('t1', 'dev-t1')] })

  const next = applyReceipt(state, 't1', { verdict: 'rework', evidence }, now, MAX_ATTEMPTS)

  assert.equal(next.plan.tasks[0]?.status, 'rework')
  assert.equal(next.plan.tasks[0]?.attempts, 1)
  assert.deepEqual(captainUserNotices(next, 't1'), [])
})

/* ─────────────── ④ 真实 settings.maxAttempts 接线（t4） ─────────────── */

test('dispatch 步 b：maxAttempts 端口返回 5 → 返工卡分母写 5（不是常量 3）', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun()
    const sent: string[] = []
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.maxAttempts = () => 5
    deps.sendMessage = async (_memberId, text) => {
      sent.push(text)
      return { ok: true }
    }

    const result = await dispatchReady(state, deps)

    assert.equal(sent.length, 1)
    assert.match(sent[0]!, /第 1\/5 次返工/, '分母必须来自 settings，而不是写死 MAX_ATTEMPTS')
    assert.ok(!sent[0]!.includes('/3 次'), '不得回落成 3')
    assert.equal(result.state.plan.tasks[0]?.status, 'running')
  } finally {
    cleanup()
  }
})

test('dispatch 步 b：maxAttempts 端口抛错/返回 0/未接线 → 返工卡回落 MAX_ATTEMPTS', async () => {
  const variants: { label: string; apply: (deps: DispatchDeps) => void }[] = [
    {
      label: '抛错',
      apply: (deps) => {
        deps.maxAttempts = () => {
          throw new Error('settings.json 损坏')
        }
      },
    },
    { label: '返回 0', apply: (deps) => void (deps.maxAttempts = () => 0) },
    { label: '未接线', apply: () => {} },
  ]
  for (const variant of variants) {
    const { store, cleanup } = makeStore()
    try {
      const sent: string[] = []
      const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
      variant.apply(deps)
      deps.sendMessage = async (_memberId, text) => {
        sent.push(text)
        return { ok: true }
      }

      await dispatchReady(reworkRun(), deps)

      assert.match(
        sent[0]!,
        new RegExp(`第 1/${MAX_ATTEMPTS} 次返工`),
        `${variant.label}：必须回落常量，不能写 0/NaN`,
      )
      assert.ok(!sent[0]!.includes('/0 次'), `${variant.label}：分母不许是 0`)
    } finally {
      cleanup()
    }
  }
})

test('dispatch 步 b：投递失败通知的分母同样取端口（2/5，不是 2/3）', async () => {
  const { store, cleanup } = makeStore()
  try {
    const state = reworkRun({ attempts: 2 })
    const deps = makeDeps(store, [{ id: 'm-dev-t1', name: 'dev-t1', status: 'active' }])
    deps.maxAttempts = () => 5
    deps.sendMessage = async () => ({ ok: false, error: '目标成员不在本会话' })

    const result = await dispatchReady(state, deps)

    const notices = captainUserNotices(result.state, 't1')
    assert.equal(notices.length, 1)
    assert.match(notices[0]!, /2\/5 次/)
    assert.ok(!notices[0]!.includes('2/3'))
  } finally {
    cleanup()
  }
})

test('skipText：DELIVERY_FAILED 显示中文说明且不含英文码，其它拒绝码文案逐字不变', () => {
  const text = skipText('DELIVERY_FAILED')
  assert.match(text, /续跑消息未送达/)
  assert.ok(!text.includes('DELIVERY_FAILED'), '面板 notice 不得直接显示原始英文码')
  assert.equal(skipText('CONCURRENCY_FULL'), '并发已满，等运行中的任务结束再派发')
  assert.equal(skipText('ALREADY_RUNNING'), '成员已在运行（幂等，不重复起人）')
  assert.equal(skipText('SOMETHING_ELSE'), 'SOMETHING_ELSE', '未知码保持原样透传（不吞信息）')
})
