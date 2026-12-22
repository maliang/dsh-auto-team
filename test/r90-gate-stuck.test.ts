/**
 * r90：门禁通过后任务停在 `gate`（不自愈、派发停摆）的回归套件。
 *
 * 每条用例钉住一处诊断（docs/teamflow/2026-12-22-r90-gate-stuck-fix/01-diagnosis.md）
 * 给出的根因/落点，改回旧实现必红：
 *  ① `gate + evidence exit 0` 的下一拍必须自愈为 done/review 并补推派发、重放零写盘；
 *  ② `gate + evidence exit 非 0` → rework，达到上限 → failed；
 *  ③ 任一 await 悬挂（onPoll 永不 resolve）不得永久占住 `busy`：超时告警、释放、下一拍仍可自愈+派发；
 *  ④ 无证据残留的 `gate`（t6 形态）在宽限期后被确定性退回；旧证据（早于本次 gateAttemptAt）不得误判 done；
 *     宽限期内的在途 gate 不得被误退；
 *  ⑤ 用户已修订（revisedAt 晚于证据）/计划暂停 → 不误收尾；
 *  ⑥ 幂等键已落账但任务仍停在 `gate` → 必须真的推进（不再凭 messageId 信任跳过），且不重复写消息；
 *  ⑦ 锁内裸 `store.save(stale)` 必须抛 `StaleWriteError`，不得静默重基整份覆盖盘上终态；
 *  ⑧ bridge 回执终态必须先落盘，再做上游交接实发 await（慢 sendMessage 不阻塞终态落盘）。
 *
 * 全程临时目录 + 固定 NOW，不依赖网络、当前目录与执行顺序。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBridge } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, StaleWriteError, type RunState } from '../src/host/store.ts'
import { applyReceipt } from '../src/host/team/dispatch.ts'
import { appendMessage, makeMessage } from '../src/host/team/messages.ts'
import { createMemberWatcher, stuckGateKeyOf, type HostMember } from '../src/host/team/watcher.ts'
import type { GateEvidence, MemberBinding, Plan, PlanTask, TaskStatus } from '../src/shared/types.ts'

const NOW = 1_800_000_000_000
const SESSION = 'sess-r90-gate-stuck'
const RUN = 'run-r90-gate-stuck'
const MARK = '【门禁悬空】'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function makeTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'gate',
    ...overrides,
  }
}

function evidenceOf(exitCode: number | null, taskId = 't1', at = NOW - 1_000): GateEvidence {
  return { taskId, command: 'pnpm typecheck', exitCode, tail: '', artifacts: [], at }
}

function bindingOf(taskId: string, memberId = `m-${taskId}`, name = `dev-${taskId}`): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name, spawnedAt: NOW - 10_000 }
}

function makeState(tasks: PlanTask[], overrides: Partial<RunState> = {}, plan: Partial<Plan> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId: RUN,
      sessionId: SESSION,
      createdAt: NOW - 60_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
      ...plan,
    },
    plannedAt: NOW - 60_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    progress: {},
    ...overrides,
  }
}

function withStore(run: (store: RunsStore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r90-'))
  const store = new RunsStore(join(dir, 'runs'))
  return run(store, dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function bytesOf(dir: string): Buffer {
  const runsDir = join(dir, 'runs')
  const file = readdirSync(runsDir).find((name) => name.endsWith('.json'))
  assert.ok(file, 'run JSON 必须已经落盘')
  return readFileSync(join(runsDir, file))
}

function watcherOf(
  store: RunsStore,
  options: {
    onDispatchTick?: () => Promise<void>
    members?: HostMember[]
    onPoll?: () => Promise<void>
    onWarn?: (text: string) => void
    awaitTimeoutMs?: number
    maxAttempts?: number
    reviewPolicy?: 'code' | 'off' | 'all'
  } = {},
) {
  return createMemberWatcher({
    store,
    listMembers: async () => options.members ?? [],
    now: () => NOW,
    stallMs: 600_000,
    onDispatchTick: options.onDispatchTick ?? (async () => {}),
    onPoll: options.onPoll,
    onWarn: options.onWarn,
    awaitTimeoutMs: options.awaitTimeoutMs,
    maxAttempts: options.maxAttempts,
    reviewPolicy: options.reviewPolicy,
  })
}

const ALIVE: HostMember[] = [{ id: 'm-t1', name: 'dev-t1', status: 'alive' }]

/* ───────────────────────── ① gate + evidence exit 0 自愈并派发 ───────────────────────── */

test('r90 ①：gate+exit0 下一拍自愈 done 并触发补推派发；重放零写盘', async () => {
  await withStore(async (store, dir) => {
    store.save(
      makeState([
        makeTask('t1', { evidence: evidenceOf(0) }),
        makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
      ]),
    )
    let dispatchCalls = 0
    const watcher = watcherOf(store, {
      members: ALIVE,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    assert.equal(await watcher.tick(), 1, '自愈必须计入本拍变更')
    assert.equal(dispatchCalls, 2, 'tick 开头一次 + 自愈后补推一次')
    const healed = store.load(RUN)
    assert.ok(healed)
    assert.equal(healed.plan.tasks[0]?.status, 'done')
    assert.equal(healed.plan.tasks[0]?.evidence?.exitCode, 0)
    assert.equal(healed.plan.tasks[1]?.status, 'pending', '下游必须被解锁')
    assert.equal(
      healed.messages.filter((message) => message.body.startsWith(MARK)).length,
      1,
      '自愈活动必须恰好一条',
    )

    const before = bytesOf(dir)
    assert.equal(await watcher.tick(), 0, '重放必须零改动')
    assert.deepEqual(bytesOf(dir), before, '零改动的 tick 不许重写盘面')
  })
})

test('r90 ① reviewPolicy=code + src 写域：自愈为 review（待人工验收）', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([
        makeTask('t1', { evidence: evidenceOf(0), writeScopes: ['src/host/team/watcher.ts'] }),
        makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
      ]),
    )
    let dispatchCalls = 0
    const watcher = watcherOf(store, {
      members: ALIVE,
      reviewPolicy: 'code',
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })
    assert.equal(await watcher.tick(), 1)
    const healed = store.load(RUN)
    assert.ok(healed)
    assert.equal(healed.plan.tasks[0]?.status, 'review')
    assert.equal(healed.plan.tasks[0]?.review?.by, 'gate')
    assert.equal(healed.plan.tasks[1]?.status, 'blocked', 'review 不是终态，下游保持阻塞')
    assert.equal(dispatchCalls, 2, '自愈为 review 同样要补推派发')
  })
})

/* ───────────────────────── ② 失败 exit 非 0 → rework / 上限 failed ───────────────────────── */

test('r90 ②：gate+exit1 → rework（attempts+1，带回证据）；达到上限 → failed', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([
        makeTask('t1', { evidence: evidenceOf(1, 't1', NOW - 1_000), attempts: 0 }),
        makeTask('t2', { evidence: evidenceOf(1, 't2', NOW - 1_000), attempts: 2 }),
      ]),
    )
    let dispatchCalls = 0
    const watcher = watcherOf(store, {
      members: [
        { id: 'm-t1', name: 'dev-t1', status: 'alive' },
        { id: 'm-t2', name: 'dev-t2', status: 'alive' },
      ],
      maxAttempts: 3,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })
    // 给 t2 补 binding 只用于返工消息投递（deliver 由 applyReceipt 落账，不实发）
    const seeded = store.load(RUN)
    assert.ok(seeded)
    store.save({ ...seeded, bindings: [bindingOf('t1'), bindingOf('t2')] })

    assert.equal(await watcher.tick(), 2)
    const healed = store.load(RUN)
    assert.ok(healed)
    const t1 = healed.plan.tasks.find((task) => task.id === 't1')
    const t2 = healed.plan.tasks.find((task) => task.id === 't2')
    assert.equal(t1?.status, 'rework')
    assert.equal(t1?.attempts, 1, '失败必须扣一次返工')
    assert.equal(t1?.evidence?.exitCode, 1)
    assert.equal(t2?.status, 'failed', '达到返工上限必须转 failed')
    assert.equal(t2?.attempts, 3)
    assert.ok(dispatchCalls >= 2, '返工/自愈后必须补推派发')
  })
})

/* ───────────────────────── ③ 挂起不吞 tick（busy 必须释放） ───────────────────────── */

test('r90 ③：onPoll 悬挂超时告警并释放 busy，下一拍仍可自愈 + 派发', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([makeTask('t1', { status: 'running', memberId: 'm-t1' })], {
        bindings: [bindingOf('t1')],
      }),
    )
    let hangPoll = true
    let pollCalls = 0
    let dispatchCalls = 0
    const warnings: string[] = []
    const watcher = watcherOf(store, {
      members: ALIVE,
      awaitTimeoutMs: 30,
      onWarn: (text) => void warnings.push(text),
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
      onPoll: async () => {
        pollCalls += 1
        if (hangPoll) await new Promise<void>(() => {})
      },
    })

    const first = await Promise.race([watcher.tick(), sleep(400).then(() => 'TIMEOUT' as const)])
    assert.notEqual(first, 'TIMEOUT', '首个 tick 遇悬挂 await 必须超时收口，不得永久占住 busy')
    assert.ok(
      warnings.some((text) => text.includes('超时')),
      `超时必须经 onWarn 可见，实际：${JSON.stringify(warnings)}`,
    )
    assert.equal(dispatchCalls, 1, '首个 tick 开头的派发照常执行')

    // 第二拍：挂起已解除，把任务改成 gate+exit0 必须仍能自愈并补推派发（busy 已释放）。
    hangPoll = false
    const current = store.load(RUN)
    assert.ok(current)
    store.save({
      ...current,
      plan: {
        ...current.plan,
        tasks: current.plan.tasks.map((task) =>
          task.id === 't1' ? { ...task, status: 'gate' as const, evidence: evidenceOf(0, 't1', NOW) } : task,
        ),
      },
    })
    const second = await Promise.race([watcher.tick(), sleep(400).then(() => 'TIMEOUT' as const)])
    assert.notEqual(second, 'TIMEOUT', '第二拍不得再被前一轮悬挂卡死')
    const final = store.load(RUN)
    assert.ok(final)
    assert.equal(final.plan.tasks[0]?.status, 'done', '第二拍必须自愈为 done')
    assert.equal(dispatchCalls, 3, '第二拍开头一次 + 自愈后补推一次')
    assert.equal(pollCalls, 1, '首拍必须真的走到 onPoll（证明挂起前完整执行）；第二拍自愈后无活跃任务提前收口是正确行为')
  })
})

/* ───────────────────────── ④ gate 无证据残留 / 旧证据 / 在途宽限 ───────────────────────── */

test('r90 ④a：无证据残留 gate 超过宽限期 → 退回 gatePrevStatus=running 且幂等记账；下一拍零写', async () => {
  await withStore(async (store, dir) => {
    store.save(
      makeState(
        [
          makeTask('t1', {
            gateAttemptAt: NOW - 1_000_000,
            gatePrevStatus: 'running',
            memberId: 'm-t1',
          }),
          makeTask('t2', { status: 'blocked', dependsOn: ['t1'] }),
        ],
        {
          bindings: [bindingOf('t1')],
          progress: { 'm-t1': { at: NOW - 1_000, calls: 1 } },
        },
      ),
    )
    let dispatchCalls = 0
    const watcher = watcherOf(store, {
      members: ALIVE,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })

    assert.equal(await watcher.tick(), 1, '残留 gate 必须被确定性收口（不能永远跳过）')
    const healed = store.load(RUN)
    assert.ok(healed)
    const t1 = healed.plan.tasks[0]
    assert.equal(t1?.status, 'running', '必须退回 gatePrevStatus 供成员重提/宿主代跑')
    assert.equal(t1?.gateAttemptAt, undefined, '残留收口后必须清掉本次尝试标记')
    assert.equal(t1?.gatePrevStatus, undefined)
    const notices = healed.messages.filter((message) => message.body.startsWith(MARK))
    assert.equal(notices.length, 1, '残留收口必须恰好一条幂等记账')
    assert.match(notices[0]?.body ?? '', /无.*证据|未落.*证据/)
    assert.equal(healed.plan.tasks[1]?.status, 'blocked', '无证据不判完成，下游保持阻塞')
    assert.equal(dispatchCalls, 2, '残留收口后也要补推一次派发')

    const before = bytesOf(dir)
    assert.equal(await watcher.tick(), 0, '收口后的下一拍必须零改动')
    assert.deepEqual(bytesOf(dir), before)
  })
})

test('r90 ④b：旧证据（at 早于 gateAttemptAt）不得被当成本次通过；按残留收口', async () => {
  await withStore(async (store) => {
    store.save(
      makeState(
        [
          makeTask('t1', {
            gateAttemptAt: NOW - 1_000_000,
            gatePrevStatus: 'running',
            memberId: 'm-t1',
            // 上一次尝试留下的 exit 0 证据：早于本次 gateAttemptAt
            evidence: evidenceOf(0, 't1', NOW - 2_000_000),
          }),
        ],
        { bindings: [bindingOf('t1')], progress: { 'm-t1': { at: NOW - 1_000, calls: 1 } } },
      ),
    )
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 1)
    const after = store.load(RUN)
    assert.ok(after)
    const t1 = after.plan.tasks[0]
    assert.equal(t1?.status, 'running', '旧证据不得把任务误判为 done；应按本次尝试无证据收口')
    assert.ok(
      !after.messages.some((message) => message.body.includes('自动收尾为 done')),
      `不得产出「自动收尾为 done」的活动，实际：${JSON.stringify(after.messages.map((m) => m.body))}`,
    )
  })
})

test('r90 ④c：宽限期内的在途 gate（仅带旧证据）不得被误退', async () => {
  await withStore(async (store, dir) => {
    store.save(
      makeState(
        [
          makeTask('t1', {
            gateAttemptAt: NOW - 1_000,
            gatePrevStatus: 'running',
            memberId: 'm-t1',
            evidence: evidenceOf(0, 't1', NOW - 2_000),
          }),
        ],
        { bindings: [bindingOf('t1')], progress: { 'm-t1': { at: NOW - 1_000, calls: 1 } } },
      ),
    )
    const before = bytesOf(dir)
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 0, '在途 gate 宽限期内不许收口/写盘')
    assert.deepEqual(bytesOf(dir), before)
    const after = store.load(RUN)
    assert.ok(after)
    assert.equal(after.plan.tasks[0]?.status, 'gate')
  })
})

test('r90 ④d：旧 run 无 gateAttemptAt/taskTimes（mqz t6 形态）按 plannedAt 判龄，残留 gate 可被收口', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([makeTask('t1', { memberId: 'm-t1' })], {
        bindings: [bindingOf('t1')],
        plannedAt: NOW - 1_000_000,
        progress: { 'm-t1': { at: NOW - 1_000, calls: 1 } },
      }),
    )
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 1, '无 gateAttemptAt 的旧残留也必须可自愈')
    const after = store.load(RUN)
    assert.ok(after)
    assert.equal(after.plan.tasks[0]?.status, 'running')
  })
})

/* ───────────────────────── ⑤ 已修订 / 暂停不误收尾 ───────────────────────── */

test('r90 ⑤a：用户已修订（revisedAt 晚于证据）→ 不按旧证据收尾', async () => {
  await withStore(async (store, dir) => {
    store.save(
      makeState(
        [
          makeTask('t1', {
            gateAttemptAt: NOW - 500,
            gatePrevStatus: 'running',
            memberId: 'm-t1',
            evidence: evidenceOf(0, 't1', NOW - 200),
            revisedAt: NOW - 100,
          }),
        ],
        { bindings: [bindingOf('t1')], progress: { 'm-t1': { at: NOW - 500, calls: 1 } } },
      ),
    )
    const before = bytesOf(dir)
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 0, '修订后的旧证据不得触发收尾')
    assert.deepEqual(bytesOf(dir), before)
    const after = store.load(RUN)
    assert.ok(after)
    assert.equal(after.plan.tasks[0]?.status, 'gate', '修订后的任务必须保持原状等新回执')
  })
})

test('r90 ⑤b：暂停中的计划不误收尾', async () => {
  await withStore(async (store, dir) => {
    store.save(
      makeState(
        [makeTask('t1', { evidence: evidenceOf(0, 't1', NOW - 10) })],
        { bindings: [bindingOf('t1')] },
        { status: 'paused' },
      ),
    )
    const before = bytesOf(dir)
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 0, '暂停中不推进')
    assert.deepEqual(bytesOf(dir), before)
    assert.equal(store.load(RUN)?.plan.tasks[0]?.status, 'gate')
  })
})

/* ───────────────────────── ⑥ 幂等键已落账但任务仍 gate ───────────────────────── */

test('r90 ⑥：幂等键已在账本但任务仍停在 gate → 必须真的推进，且不重复写消息', async () => {
  await withStore(async (store) => {
    const task = makeTask('t1', { evidence: evidenceOf(0, 't1', NOW - 10), attempts: 0 })
    const key = stuckGateKeyOf(task)
    const seeded = appendMessage(
      makeState([task], { bindings: [bindingOf('t1')] }),
      {
        ...makeMessage({
          from: 'captain',
          to: 'user',
          taskId: 't1',
          at: NOW - 5,
          body: `${MARK}t1 已有 exit 0 证据，自动收尾为 done`,
        }),
        messageId: key,
      },
    )
    store.save(seeded)
    const watcher = watcherOf(store, { members: ALIVE })
    assert.equal(await watcher.tick(), 1, 'messageId 在账本里不代表状态已推进，不能据此跳过')
    const after = store.load(RUN)
    assert.ok(after)
    assert.equal(after.plan.tasks[0]?.status, 'done', '必须重新收口离 gate')
    assert.equal(after.plan.tasks[0]?.attempts ?? 0, 0, '完成不得扣返工次数')
    assert.equal(
      after.messages.filter((message) => message.messageId === key).length,
      1,
      '同一幂等键的活动只许一条（不得重复写消息）',
    )
  })
})

/* ───────────────────────── ⑦ 锁内裸 save 陈旧快照必须撞 CAS ───────────────────────── */

test('r90 ⑦：锁内裸 store.save(stale) 必须抛 StaleWriteError，不得静默重基覆盖盘上终态', async () => {
  await withStore(async (store) => {
    store.save(
      makeState([makeTask('t1', { status: 'done', evidence: evidenceOf(0, 't1', NOW - 10) })]),
    )
    let release!: () => void
    const waitExternal = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const acquired = new Promise<void>((resolve) => {
      started = resolve
    })
    let caught: unknown
    const holding = store.withRunLock(RUN, async () => {
      const stale = store.load(RUN)
      assert.ok(stale, '锁内必须能读到盘上状态')
      started()
      await waitExternal
      try {
        // 无显式 expectRev 的整份写：锁外已有人写过盘，必须判陈旧而不是静默重基覆盖。
        store.save(stale)
      } catch (error) {
        caught = error
      }
    })
    await acquired
    // 锁外写者：在 stale 被 load 之后插入一次外部写盘（例如另一条链路写入了新消息）。
    const fresh = store.load(RUN)
    assert.ok(fresh)
    const external = {
      ...makeMessage({
        from: 'captain',
        to: 'user',
        taskId: 't1',
        at: NOW,
        body: '外部写者写入的新事实',
      }),
    }
    store.save({ ...fresh, messages: [...fresh.messages, external] })
    release()
    await holding

    assert.ok(
      caught instanceof StaleWriteError,
      `陈旧裸写必须抛 StaleWriteError，实际：${caught === undefined ? '未抛错（静默覆盖）' : String(caught)}`,
    )
    const final = store.load(RUN)
    assert.ok(final)
    assert.equal(final.plan.tasks[0]?.status, 'done', '盘上终态不得被陈旧快照抹掉')
    assert.ok(
      final.messages.some((message) => message.body === '外部写者写入的新事实'),
      '外部写者的消息必须存活',
    )
  })
})

/* ───────────────────────── ⑧ bridge 终态先落盘再 await 上游交接实发 ───────────────────────── */

test('r90 ⑧：终态落盘先于上游交接实发 await（慢 sendMessage 不阻塞 done 落盘）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r90-bridge-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => NOW })
    roles.seed()
    store.save(
      makeState([
        makeTask('t1', {
          status: 'running',
          acceptance: 'node -e "process.exit(0)"',
          writeScopes: ['docs/x.md'],
          memberId: 'm-t1',
        }),
        makeTask('t2', {
          status: 'blocked',
          dependsOn: ['t1'],
          memberId: 'm-t2',
        }),
      ], { bindings: [bindingOf('t1'), bindingOf('t2')] }),
    )
    let sendCalls = 0
    const bridge = createBridge({
      store,
      roles,
      memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
      dataRoot: join(dir, 'data'),
      dispatch: async () => ({ started: [], skipped: [], errors: [] }),
      resume: async () => ({ resumed: 0, skipped: 0, unchanged: true }),
      applyReceipt,
      // 上游交接实发永不返回（模拟宿主端口挂起）
      sendMessage: async () => {
        sendCalls += 1
        return await new Promise(() => {})
      },
      gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
      now: () => NOW,
      interruptMember: async () => ({ ok: true }),
    })
    bridge.setEnabled(SESSION, true)

    void bridge.act(SESSION, { type: 'receipt', taskId: 't1' }, RUN).catch(() => {})
    const deadline = Date.now() + 2_000
    let settled: PlanTask | undefined
    while (Date.now() < deadline) {
      settled = store.load(RUN)?.plan.tasks.find((task) => task.id === 't1')
      if (settled?.status === 'done') break
      await sleep(10)
    }
    assert.equal(
      settled?.status,
      'done',
      '终态必须先落盘：上游交接实发挂起不得把任务留在 gate（旧实现先 await 再 saveState）',
    )
    assert.equal(settled?.evidence?.exitCode, 0, '落盘终态必须带本次 exit 0 证据')
    assert.equal(settled?.gateAttemptAt, undefined, '终态落盘必须清掉 gate 尝试标记')
    assert.equal(settled?.gatePrevStatus, undefined)
    assert.equal(sendCalls, 1, '上游交接实发仍必须尝试一次（只是不得挡在落盘之前）')
    const downstream = store.load(RUN)?.plan.tasks.find((task) => task.id === 't2')
    assert.equal(downstream?.status, 'pending', 'done 后下游必须已解锁')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ───────────────────────── 辅助类型保留（避免 noUnusedLocals 误报） ───────────────────────── */

const _statusTypeCheck: TaskStatus = 'gate'
void _statusTypeCheck
