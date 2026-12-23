/**
 * r91 回归：复用空闲成员承接新任务后 binding 丢失导致成员本人被误拒 FORBIDDEN。
 *
 * 现场（~/.dsh/auto-team/runs/run-mxzs10zj-grw.json）：qa 成员复用承接 t2 后，
 * t3 也已派给同一 memberId、plan.tasks 的 memberId 指向本人，但 bindings 里没有 t3；
 * 成员本人 auto_team_receipt(t3, runId) 被身份解析当成 t2 → FORBIDDEN。
 *
 * 覆盖：
 *  ① 复用派发后 t1/t2 两张卡的未退休 binding 都在并落盘，成员本人提交 t2 回执走真门禁成功；
 *  ② r91 盘面（t3 无 binding、t2 binding 在，plan.t3.memberId=本人）：receipt(t3, runId) 不再
 *     FORBIDDEN，门禁真跑、证据落在 t3；他人任务仍 FORBIDDEN 且零写入；
 *  ③ setTimeout(0) 内 withRunLock：外层仍持锁时 timer 必须排队等真锁；锁释放后迟到回调
 *     不得沿用旧快照合并丢掉同成员其他卡的 binding（binding 身份键含 taskId/spawnedAt）；
 *  ④ 真同步重入与同链 await 后续体重入仍直接放行（不死锁，不破坏原可重入语义）；
 *  ⑤ 退休绑定仍不提供身份（r56 语义）；丢失 binding 但 plan 归属本人的成员可复核他人任务。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, saveWithCas, type RunState } from '../src/host/store.ts'
import { applyReceipt, dispatchReady, type DispatchDeps } from '../src/host/team/dispatch.ts'
import type { HostMember } from '../src/host/team/watcher.ts'
import {
  NOT_ENABLED_MESSAGE,
  memberIdentityOf,
  registerTools,
  type ToolsDeps,
} from '../src/host/tools.ts'
import type { HostContext } from '../src/host/adapters.ts'
import type { MemberBinding, Plan, PlanTask, TaskStatus } from '../src/shared/types.ts'

const NOW = 1_800_400_000_000
const SESSION = 'sess-r91'
const RUN = 'run-r91-reuse'
const MEMBER = 'member-qa-reuse'
const OTHER = 'member-other'
const AUTHOR = 'member-dev-author'
const QA_NAME = 'qa-reuse'
/** 宿主真实形状：会话只在 `agent.id`。 */
const MEMBER_META = { agent: { id: MEMBER }, callId: 'call-r91-member' }
const OTHER_META = { agent: { id: OTHER }, callId: 'call-r91-other' }
const ACCEPT_T1 = 'printf r91-t1-gate'
const ACCEPT_T2 = 'printf r91-t2-gate'
const ACCEPT_T3 = 'printf r91-t3-gate'
const ACCEPT_T4 = 'printf r91-t4-gate'

interface Harness {
  dir: string
  store: RunsStore
  roles: ReturnType<typeof createRoleRepo>
  bridge: ReturnType<typeof createBridge>
  deps: ToolsDeps
  sent: Array<{ memberId: string; text: string }>
  call(name: string, args?: Record<string, unknown>, meta?: unknown): Promise<Record<string, unknown>>
  state(runId?: string): RunState
  dispatchDeps(members?: HostMember[], spawns?: unknown[]): DispatchDeps
}

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-'))
  const store = new RunsStore(join(dir, 'runs'))
  const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
  roles.seed()
  const sent: Array<{ memberId: string; text: string }> = []
  const send = async (memberId: string, text: string): Promise<{ ok: true }> => {
    sent.push({ memberId, text })
    return { ok: true }
  }
  const bridge = createBridge({
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
    applyReceipt,
    sendMessage: send,
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => NOW,
    interruptMember: async () => ({ ok: true }),
  })
  bridge.setEnabled(SESSION, true)

  const deps: ToolsDeps = { store, roles, bridge, now: () => NOW }
  const definitions = new Map<string, { execute(args: Record<string, unknown>, meta?: unknown): Promise<unknown> }>()
  const ctx = {
    logger: { warn: () => undefined },
    tools: {
      register: (definition: unknown) => {
        const typed = definition as {
          name: string
          execute: (args: Record<string, unknown>, meta?: unknown) => Promise<unknown>
        }
        definitions.set(typed.name, typed)
      },
    },
  } as unknown as HostContext
  registerTools(ctx, deps)
  assert.equal(definitions.size, 9, '假 ctx 必须收到全部 9 个工具')

  return {
    dir,
    store,
    roles,
    bridge,
    deps,
    sent,
    async call(name, args = {}, meta = MEMBER_META) {
      const spec = definitions.get(name)
      assert.ok(spec, `工具 ${name} 必须已注册`)
      return (await spec.execute(args, meta)) as Record<string, unknown>
    },
    state(runId = RUN) {
      const state = store.load(runId)
      assert.ok(state, `run ${runId} 必须可读`)
      return state
    },
    dispatchDeps(members = [], spawns = []) {
      return {
        store,
        roles,
        buildPrompt: (input) => `任务卡：${input.task.title}`,
        listMembers: async () => members,
        spawn: async (input) => {
          spawns.push(input)
          return { ok: true, memberId: `m-${input.name}` }
        },
        sendMessage: send,
        hostConcurrency: () => ({ limit: 8, source: 'host' }),
        now: () => NOW,
      } as DispatchDeps
    },
  }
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

function bindingOf(taskId: string, memberId: string, spawnedAt: number, extra: Partial<MemberBinding> = {}): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name: `dev-${taskId}`, spawnedAt, ...extra }
}

function planOf(tasks: PlanTask[], over: Partial<Plan> = {}): Plan {
  return {
    runId: RUN,
    sessionId: SESSION,
    createdAt: NOW - 60_000,
    status: 'dispatching',
    goal: 'r91 复用成员 binding',
    tasks,
    maxConcurrent: 2,
    revisions: [],
    ...over,
  }
}

function runStateOf(plan: Plan, bindings: MemberBinding[], over: Partial<RunState> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan,
    plannedAt: NOW - 60_000,
    messages: [],
    bindings,
    routeAudits: [],
    ...over,
  }
}

function messageOf(at: number, body: string) {
  return { at, from: 'captain', to: 'user', body }
}

test('r91 ① 复用空闲成员承接 t2：t1/t2 两条未退休 binding 都落盘，成员本人提交 t2 回执成功', async () => {
  const h = createHarness()
  try {
    const initial = runStateOf(
      planOf([
        taskOf('t1', 'done', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T1 }),
        taskOf('t2', 'pending', { roleId: 'qa', acceptance: ACCEPT_T2 }),
      ]),
      [bindingOf('t1', MEMBER, NOW - 20_000, { roleId: 'qa', name: QA_NAME })],
    )
    h.store.save(initial)
    const spawns: unknown[] = []
    const members: HostMember[] = [{ id: MEMBER, name: QA_NAME, status: 'inactive' }]
    const result = await dispatchReady(h.state(), h.dispatchDeps(members, spawns))

    assert.deepEqual(result.started, ['t2'], '空闲 qa 成员必须被复用接下 t2')
    assert.equal(spawns.length, 0, '复用路径不得新建成员')
    const active = result.state.bindings.filter((binding) => binding.retired !== true && binding.memberId === MEMBER)
    assert.deepEqual(active.map((binding) => binding.taskId).sort(), ['t1', 't2'], '复用派发后两卡 binding 必须都在')
    assert.equal(result.state.plan.tasks.find((task) => task.id === 't2')?.memberId, MEMBER)
    assert.equal(h.state().bindings.filter((binding) => binding.memberId === MEMBER).length, 2, '两条 binding 必须落盘')

    const submitted = await h.call('auto_team_receipt', { taskId: 't2', runId: RUN }, MEMBER_META)
    assert.equal(submitted.ok, true, JSON.stringify(submitted))
    assert.equal(submitted.status, 'done')
    const evidence = submitted.evidence as Record<string, unknown>
    assert.equal(evidence.command, ACCEPT_T2)
    assert.equal(evidence.exitCode, 0)
    assert.equal(existsSync(join(h.dir, 'artifacts', 't2.log')), true)
    assert.equal(existsSync(join(h.dir, 'artifacts', 't1.log')), false)
    const after = h.state()
    assert.deepEqual(
      after.bindings.filter((binding) => binding.retired !== true).map((binding) => binding.taskId).sort(),
      ['t1', 't2'],
      '回执写入后两条未退休 binding 不得丢',
    )
    assert.equal(after.plan.tasks.find((task) => task.id === 't2')?.evidence?.taskId, 't2')
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test('r91 ② 丢失 binding 的本人卡（plan.t3.memberId=本人）：receipt(t3, runId) 成功；他人任务仍 FORBIDDEN', async () => {
  const h = createHarness()
  try {
    h.store.save(
      runStateOf(
        planOf([
          taskOf('t2', 'running', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T2 }),
          taskOf('t3', 'running', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T3 }),
          taskOf('t4', 'running', { memberId: OTHER, roleId: 'qa', acceptance: ACCEPT_T4 }),
        ]),
        [
          bindingOf('t2', MEMBER, NOW - 2_000, { roleId: 'qa', name: QA_NAME }),
          bindingOf('t4', OTHER, NOW - 1_000, { roleId: 'qa', name: 'qa-other' }),
        ],
      ),
    )
    const before = JSON.stringify(h.state())
    const forbidden = await h.call('auto_team_receipt', { taskId: 't3', runId: RUN }, OTHER_META)
    assert.equal(forbidden.ok, false, '他人名下的卡必须被拒')
    assert.equal(forbidden.code, 'FORBIDDEN')
    assert.match(String(forbidden.error), /本次请求的 taskId 为「t3」/, String(forbidden.error))
    assert.match(String(forbidden.error), /你名下任务为 t4/, String(forbidden.error))
    assert.equal(JSON.stringify(h.state()), before, '拒绝路径必须零写入')
    assert.equal(existsSync(join(h.dir, 'artifacts', 't3.log')), false, '拒绝路径不得跑门禁')

    const identity = memberIdentityOf(h.deps, MEMBER_META, 't3', RUN)
    assert.equal(identity?.binding.taskId, 't3', '带 runId 时精确归属到 t3（不能只认最新 t2）')
    assert.equal(identity?.binding.memberId, MEMBER)

    const submitted = await h.call('auto_team_receipt', { taskId: 't3', runId: RUN, note: '本人补交 t3' }, MEMBER_META)
    assert.equal(submitted.ok, true, JSON.stringify(submitted))
    assert.equal(submitted.status, 'done')
    const evidence = submitted.evidence as Record<string, unknown>
    assert.equal(evidence.command, ACCEPT_T3, '门禁必须执行 t3 自己的 acceptance')
    assert.equal(evidence.exitCode, 0)
    assert.equal(existsSync(join(h.dir, 'artifacts', 't3.log')), true)
    assert.equal(existsSync(join(h.dir, 'artifacts', 't2.log')), false, '不得拿 t2 顶替')
    const after = h.state()
    assert.equal(after.plan.tasks.find((task) => task.id === 't3')?.evidence?.taskId, 't3')
    assert.equal(after.plan.tasks.find((task) => task.id === 't2')?.status, 'running', 't2 不受影响')
    assert.ok(
      after.bindings.some((binding) => binding.taskId === 't2' && binding.memberId === MEMBER && binding.retired !== true),
      '写入后原有 t2 binding 必须保留',
    )
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test('r91 ③ setTimeout(0) 回调在外层仍持锁时触发：必须排队拿真锁，不得重入并发', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-timer-hold-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const runId = 'run-r91-timer-hold'
    store.save(runStateOf(planOf([taskOf('t1', 'running')]), [], { plan: planOf([taskOf('t1', 'running')], { runId }) }))
    const events: string[] = []
    let active = 0
    let maxActive = 0
    let timerDone: Promise<void> = Promise.resolve()
    const outer = store.withRunLock(runId, async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      events.push('outer-start')
      timerDone = new Promise<void>((resolve) => {
        setTimeout(() => {
          void store
            .withRunLock(runId, async () => {
              active += 1
              maxActive = Math.max(maxActive, active)
              events.push('timer-start')
              await new Promise((r) => setTimeout(r, 10))
              events.push('timer-end')
              active -= 1
            })
            .then(resolve)
        }, 0)
      })
      await new Promise((r) => setTimeout(r, 25))
      events.push('outer-end')
      active -= 1
    })
    await outer
    await timerDone
    assert.deepEqual(events, ['outer-start', 'outer-end', 'timer-start', 'timer-end'], 'timer 回调必须等外层临界区结束')
    assert.equal(maxActive, 1, '同一 run 的临界区不得并发重叠')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('r91 ③b 锁释放后迟到的 setTimeout 回调：CAS 合并不得丢掉同成员其他卡（binding 键含 taskId/spawnedAt）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-timer-merge-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const runId = 'run-r91-timer-merge'
    const plan = planOf(
      ['t1', 't2', 't3', 't4'].map((id) => taskOf(id, 'done', { memberId: MEMBER })),
      { runId },
    )
    store.save(
      runStateOf(plan, [
        bindingOf('t1', MEMBER, NOW - 3_000),
        bindingOf('t2', MEMBER, NOW - 2_000),
      ]),
    )
    let late: Promise<void> = Promise.resolve()
    await store.withRunLock(runId, async () => {
      late = new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          void store
            .withRunLock(runId, async () => {
              // 动作拿到真锁时的盘上状态（rev=1，只有 t1/t2），追加自己这张 t3 后走 CAS。
              const actionStart = store.load(runId)
              if (actionStart === null) throw new Error('run 必须可读')
              // 动作 await 期间：锁外写者落盘同成员的 t4 binding（盘上 rev=2）。
              const outsider = new RunsStore(join(dir, 'runs'))
              const disk = outsider.load(runId)
              if (disk === null) throw new Error('盘上 run 必须可读')
              outsider.save({ ...disk, bindings: [...disk.bindings, bindingOf('t4', MEMBER, NOW + 2_000)] })
              const ours: RunState = {
                ...actionStart,
                bindings: [...actionStart.bindings, bindingOf('t3', MEMBER, NOW + 1_000)],
              }
              saveWithCas(store, ours)
            })
            .then(resolve, reject)
        }, 0)
      })
    })
    await late
    const final = store.load(runId)
    assert.ok(final)
    assert.deepEqual(
      final.bindings.filter((binding) => binding.memberId === MEMBER).map((binding) => binding.taskId).sort(),
      ['t1', 't2', 't3', 't4'],
      '同成员多卡的 binding 在 CAS 合并中一条都不能塌缩/丢失',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('r91 ④ 真同步重入与同链 await 后续体重入仍直接放行（不死锁）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r91-reentry-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const runId = 'run-r91-reentry'
    const base = runStateOf(planOf([taskOf('t1', 'running')], { runId }), [])
    store.save(base)
    const events: string[] = []
    const finished = store.withRunLock(runId, async () => {
      events.push('outer-sync')
      await store.withRunLock(runId, async () => {
        events.push('inner-sync')
        store.save({ ...base, messages: [...base.messages, messageOf(NOW, 'sync-reentry')] })
      })
      events.push('after-inner-sync')
      await new Promise((r) => setTimeout(r, 5))
      await store.withRunLock(runId, async () => {
        const fresh = store.load(runId)
        assert.ok(fresh)
        store.save({ ...fresh, messages: [...fresh.messages, messageOf(NOW + 1, 'after-await-reentry')] })
        events.push('inner-after-await')
      })
      events.push('outer-end')
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('同链重入被误判为并发而自锁死')), 2000)
    })
    try {
      await Promise.race([finished, guard])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    assert.deepEqual(events, ['outer-sync', 'inner-sync', 'after-inner-sync', 'inner-after-await', 'outer-end'])
    const final = store.load(runId)
    assert.ok(final)
    assert.deepEqual(final.messages.map((message) => message.body), ['sync-reentry', 'after-await-reentry'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('r91 ⑤ 退休绑定仍不提供身份；丢失 binding 但 plan 归属本人的成员可复核他人任务', async () => {
  const h = createHarness()
  try {
    // (a) 唯一绑定已退休：身份解析为 null（不得凭 plan.memberId 复活），工具回「未启用」。
    h.store.save(
      runStateOf(
        planOf([taskOf('t1', 'running', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T1 })]),
        [bindingOf('t1', MEMBER, NOW - 20_000, { roleId: 'qa', name: QA_NAME, retired: true })],
      ),
    )
    assert.equal(memberIdentityOf(h.deps, MEMBER_META), null, '退休绑定不得提供身份')
    assert.equal(memberIdentityOf(h.deps, MEMBER_META, 't1', RUN), null, '带 taskId/runId 也不得凭退休绑定命中')
    const denied = await h.call('auto_team_receipt', { taskId: 't1', runId: RUN }, MEMBER_META)
    assert.deepEqual(denied, { ok: false, error: NOT_ENABLED_MESSAGE })
    assert.equal(existsSync(join(h.dir, 'artifacts', 't1.log')), false)

    // (b) 混合：t1 绑定退休、t2 仍活 → 请求 t1 只能退化为 t2（FORBIDDEN），不得命中退休 t1。
    const h2 = createHarness()
    try {
      h2.store.save(
        runStateOf(
          planOf([
            taskOf('t1', 'running', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T1 }),
            taskOf('t2', 'running', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T2 }),
          ]),
          [
            bindingOf('t1', MEMBER, NOW - 20_000, { roleId: 'qa', name: QA_NAME, retired: true }),
            bindingOf('t2', MEMBER, NOW - 1_000, { roleId: 'qa', name: QA_NAME }),
          ],
        ),
      )
      const stale = memberIdentityOf(h2.deps, MEMBER_META, 't1', RUN)
      assert.equal(stale?.binding.taskId, 't2', '退休的 t1 不得被命中，只能退化到活的 t2')
      const rejected = await h2.call('auto_team_receipt', { taskId: 't1', runId: RUN }, MEMBER_META)
      assert.equal(rejected.ok, false)
      assert.equal(rejected.code, 'FORBIDDEN')
      assert.equal(existsSync(join(h2.dir, 'artifacts', 't1.log')), false)
    } finally {
      rmSync(h2.dir, { recursive: true, force: true })
    }

    // (c) 复核人的本人卡 t2 丢失 binding（plan.t2.memberId=本人、无任何退休记录），
    //     复核他人 t3：带 runId+taskId 时身份先在该 run 内认领本人，不再 NOT_ENABLED/FORBIDDEN。
    const h3 = createHarness()
    try {
      h3.store.save(
        runStateOf(
          planOf([
            taskOf('t2', 'done', { memberId: MEMBER, roleId: 'qa', acceptance: ACCEPT_T2 }),
            taskOf('t3', 'review', { memberId: AUTHOR, roleId: 'dev', acceptance: ACCEPT_T3 }),
          ]),
          [bindingOf('t3', AUTHOR, NOW - 1_000, { roleId: 'dev', name: 'dev-author' })],
        ),
      )
      const reviewed = await h3.call(
        'auto_team_review',
        { taskId: 't3', verdict: 'pass', reasons: ['复核通过'], runId: RUN },
        MEMBER_META,
      )
      assert.equal(reviewed.ok, true, JSON.stringify(reviewed))
      assert.equal(reviewed.status, 'done')
      assert.equal((reviewed.review as Record<string, unknown>).verdict, 'pass')
      const after = h3.state()
      assert.equal(after.plan.tasks.find((task) => task.id === 't3')?.status, 'done')
      assert.ok(
        after.bindings.some((binding) => binding.taskId === 't3' && binding.memberId === AUTHOR && binding.retired !== true),
        '复核写入不得丢掉原作者的 binding',
      )
    } finally {
      rmSync(h3.dir, { recursive: true, force: true })
    }
  } finally {
    rmSync(h.dir, { recursive: true, force: true })
  }
})
