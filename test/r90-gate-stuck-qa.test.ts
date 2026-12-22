/**
 * r90-t3 独立 QA 回归套件（不引用 test/r90-gate-stuck.test.ts 的任何夹具）。
 *
 * 独立常量 / 独立临时目录 / 独立任务与成员命名，按诊断 01-diagnosis.md 的根因落点验证：
 *  QA① gate + 本次 exit0 证据 → watcher tick 自动收尾 done/review 并补推派发；无需人工重提；重放零写盘
 *  QA② exit 非 0 → rework（attempts+1 带回证据）；达到 maxAttempts → failed
 *  QA③ tick 内任一 await 抛错/挂起/锁被占 → 不永久 busy、不吞 tick，下一拍仍能自愈；锁异常后必须释放
 *  QA④ 幂等推进不重复写消息；暂停/修订/已 done 不误改；reviewPolicy=code 且改 src → review
 *  QA⑤ 无本次证据的残留 gate：超宽限期退回不判 done；旧证据不当代次证据；宽限期内不动
 *  QA⑥ 锁内陈旧裸 save 必须抛 StaleWriteError（不得静默重基覆盖终态）
 *  QA⑦ bridge 回执终态先落盘再 await 上游交接（慢 sendMessage 不挡 done 落盘）
 *
 * 固定时间、临时目录、无网络，不依赖执行顺序。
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
import { makeMessage } from '../src/host/team/messages.ts'
import { createMemberWatcher, stuckGateKeyOf, type HostMember } from '../src/host/team/watcher.ts'
import type { GateEvidence, MemberBinding, Plan, PlanTask } from '../src/shared/types.ts'

const QA_NOW = 1_850_000_000_000
const QA_RUN = 'run-r90-qa-independent'
const QA_SESSION = 'sess-r90-qa-independent'
const STUCK_MARK = '【门禁悬空】'
/** 让挂起类用例能在有限时间内收口：超时即失败（红），不拖死整轮测试。 */
const QA_AWAIT_MS = 40

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function bounded<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} 在 ${ms}ms 内没有收口（疑似永久 busy / 锁未释放）`)), ms)
    })
    return await Promise.race([promise, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function qaTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `QA 任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status: 'gate',
    ...overrides,
  }
}

function qaEvidence(exitCode: number | null, taskId: string, at = QA_NOW - 500): GateEvidence {
  return { taskId, command: 'pnpm typecheck', exitCode, tail: '', artifacts: [], at }
}

function qaBinding(taskId: string, memberId = `m-${taskId}`): MemberBinding {
  return { taskId, roleId: 'dev', memberId, name: `dev-${taskId}`, spawnedAt: QA_NOW - 10_000 }
}

function qaState(tasks: PlanTask[], overrides: Partial<RunState> = {}, plan: Partial<Plan> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plan: {
      runId: QA_RUN,
      sessionId: QA_SESSION,
      createdAt: QA_NOW - 60_000,
      status: 'dispatching',
      tasks,
      maxConcurrent: 3,
      ...plan,
    },
    plannedAt: QA_NOW - 60_000,
    messages: [],
    bindings: [],
    routeAudits: [],
    progress: {},
    ...overrides,
  }
}

async function withQaStore(run: (store: RunsStore, dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r90-qa-'))
  const store = new RunsStore(join(dir, 'runs'))
  try {
    await run(store, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function diskBytes(dir: string): Buffer {
  const runs = join(dir, 'runs')
  const file = readdirSync(runs).find((name) => name.endsWith('.json'))
  assert.ok(file, 'run 状态文件必须已经落盘')
  return readFileSync(join(runs, file))
}

function qaWatcher(
  store: RunsStore,
  options: {
    onDispatchTick?: () => Promise<void>
    members?: HostMember[]
    onPoll?: () => Promise<void>
    onWarn?: (text: string) => void
    awaitTimeoutMs?: number
    gateTimeoutMs?: number
    maxAttempts?: number
    reviewPolicy?: 'code' | 'off' | 'all'
  } = {},
) {
  return createMemberWatcher({
    store,
    listMembers: async () => options.members ?? [],
    now: () => QA_NOW,
    stallMs: 600_000,
    onDispatchTick: options.onDispatchTick ?? (async () => {}),
    onPoll: options.onPoll,
    onWarn: options.onWarn,
    awaitTimeoutMs: options.awaitTimeoutMs ?? 200,
    gateTimeoutMs: options.gateTimeoutMs,
    maxAttempts: options.maxAttempts,
    reviewPolicy: options.reviewPolicy,
  })
}

function taskOf(state: RunState | null | undefined, id: string): PlanTask | undefined {
  return state?.plan.tasks.find((task) => task.id === id)
}

const QA_MEMBERS: HostMember[] = [
  { id: 'm-qa-src', name: 'dev-qa-src', status: 'alive' },
  { id: 'm-qa-expired', name: 'dev-qa-expired', status: 'alive' },
  { id: 'm-qa-oldev', name: 'dev-qa-oldev', status: 'alive' },
]

/** 为若干任务生成 m-<taskId> 的存活成员 + 绑定（防 reconcileMembers 把无主 gate 任务误判 interrupted）。 */
function aliveFor(taskIds: string[]): { members: HostMember[]; bindings: MemberBinding[] } {
  return {
    members: taskIds.map((id) => ({ id: `m-${id}`, name: `dev-${id}`, status: 'alive' })),
    bindings: taskIds.map((id) => qaBinding(id)),
  }
}

/* ───────────────────────── QA① gate+exit0 自动收尾并继续派发 ───────────────────────── */

test('QA① watcher tick：gate+本次 exit0 → 自愈 done、解锁下游并补推派发；重放零写盘', async () => {
  await withQaStore(async (store, dir) => {
    store.save(
      qaState([
        qaTask('qa-src', {
          gateAttemptAt: QA_NOW - 2_000,
          gatePrevStatus: 'running',
          evidence: qaEvidence(0, 'qa-src', QA_NOW - 1_000),
        }),
        qaTask('qa-next', { status: 'blocked', dependsOn: ['qa-src'] }),
      ]),
    )
    let dispatchCalls = 0
    const seenAtDispatch: string[] = []
    const watcher = qaWatcher(store, {
      members: QA_MEMBERS,
      onDispatchTick: async () => {
        dispatchCalls += 1
        const snapshot = store.load(QA_RUN)
        seenAtDispatch.push(
          (snapshot?.plan.tasks ?? []).map((task) => `${task.id}:${task.status}`).join(','),
        )
      },
    })

    assert.equal(await watcher.tick(), 1, '自愈任务数必须计入本拍变更')
    assert.equal(dispatchCalls, 2, 'tick 开头一次 + 自愈后补推一次')
    assert.ok(
      seenAtDispatch[1]?.includes('qa-src:done') && seenAtDispatch[1]?.includes('qa-next:pending'),
      `自愈后的补推必须看到 done/pending 新状态，实际：${seenAtDispatch[1]}`,
    )
    const healed = store.load(QA_RUN)
    const src = taskOf(healed, 'qa-src')
    assert.equal(src?.status, 'done', 'gate+exit0 必须自动收尾为 done')
    assert.equal(src?.evidence?.exitCode, 0, '终态必须保留本次 exit 0 证据')
    assert.equal(src?.gateAttemptAt, undefined, '收尾必须清掉 gateAttemptAt')
    assert.equal(src?.gatePrevStatus, undefined, '收尾必须清掉 gatePrevStatus')
    assert.equal(taskOf(healed, 'qa-next')?.status, 'pending', '下游必须被解锁')
    const stuckMessages = (healed?.messages ?? []).filter((message) => message.body.startsWith(STUCK_MARK))
    assert.equal(stuckMessages.length, 1, '自愈活动必须恰好记录一条')
    assert.ok(stuckMessages[0]?.body.includes('qa-src'), '自愈活动必须点明任务')
    assert.equal(stuckMessages[0]?.messageId, stuckGateKeyOf(qaTask('qa-src')), '幂等键必须是 stuckGateKeyOf(task)')

    const before = diskBytes(dir)
    const firstTickCount = dispatchCalls
    assert.equal(await watcher.tick(), 0, '重放必须零改动')
    assert.deepEqual(diskBytes(dir), before, '零改动的 tick 不得重写盘面')
    void firstTickCount
  })
})

test('QA① onDispatchTick 先抛错：自愈照常落盘、下游解锁，下一拍派发恢复后不再重复写', async () => {
  await withQaStore(async (store, dir) => {
    store.save(qaState([qaTask('qa-err', { evidence: qaEvidence(0, 'qa-err', QA_NOW - 100) })]))
    let calls = 0
    const watcher = qaWatcher(store, {
      onDispatchTick: async () => {
        calls += 1
        if (calls === 1) throw new Error('宿主派发端口瞬断')
      },
    })

    assert.equal(await bounded(watcher.tick(), 1_000, 'tick'), 1, '派发抛错不得阻断自愈')
    const healed = store.load(QA_RUN)
    assert.equal(taskOf(healed, 'qa-err')?.status, 'done', '自愈必须在派发抛错后仍然落盘')
    assert.equal(calls, 2, '开头派发抛错后，自愈补推必须再尝试一次派发')
    const before = diskBytes(dir)
    assert.equal(await watcher.tick(), 0, '任务已 done 的下一拍零改动')
    assert.deepEqual(diskBytes(dir), before, '已自愈的盘面不得被重写')
    assert.equal(calls, 3, '下一拍开头仍会调用一次派发（ops 侧由 dispatcher 自行去重）')
  })
})

/* ───────────────────────── QA② 失败 → rework / 上限 → failed ───────────────────────── */

test('QA② exit 非 0 → rework（attempts+1 带回证据）；达到 maxAttempts → failed', async () => {
  await withQaStore(async (store) => {
    const alive = aliveFor(['qa-r1', 'qa-r2'])
    store.save(
      qaState(
        [
          qaTask('qa-r1', { attempts: 0, evidence: qaEvidence(1, 'qa-r1', QA_NOW - 300) }),
          qaTask('qa-r2', { attempts: 2, evidence: qaEvidence(127, 'qa-r2', QA_NOW - 300) }),
        ],
        { bindings: alive.bindings },
      ),
    )
    const watcher = qaWatcher(store, { maxAttempts: 3, members: alive.members })

    assert.equal(await watcher.tick(), 2, '两条失败证据都必须被收口')
    const healed = store.load(QA_RUN)
    const r1 = taskOf(healed, 'qa-r1')
    const r2 = taskOf(healed, 'qa-r2')
    assert.equal(r1?.status, 'rework', 'exit 1 且未到上限必须转 rework')
    assert.equal(r1?.attempts, 1, 'rework 必须扣一次 attempts')
    assert.equal(r1?.evidence?.exitCode, 1, 'rework 必须带回失败证据')
    assert.equal(r1?.gateAttemptAt, undefined, 'rework 必须清掉 gateAttemptAt')
    assert.equal(r2?.status, 'failed', 'attempts 达到 maxAttempts 必须转 failed')
    assert.equal(r2?.attempts, 3, 'failed 时 attempts 必须保留为上限值')
    assert.equal(r2?.evidence?.exitCode, 127, 'failed 必须保留失败证据')
    const stuckMessages = (healed?.messages ?? []).filter((message) => message.body.startsWith(STUCK_MARK))
    assert.equal(stuckMessages.length, 2, '两条失败各记一条悬空收口活动')
    assert.equal(stuckMessages.filter((message) => message.body.includes('rework')).length, 1, 'r1 的收口文案应标 rework')
    assert.equal(stuckMessages.filter((message) => message.body.includes('failed')).length, 1, 'r2 的收口文案应标 failed')
  })
})

/* ───────────────────────── QA③ 挂起/抛错不吞 tick、不永久 busy ───────────────────────── */

test('QA③ onPoll 首拍永不 resolve：tick 在等待上限内收口并释放 busy，下一拍恢复后仍能自愈+派发', async () => {
  await withQaStore(async (store) => {
    store.save(
      qaState([qaTask('qa-hang', { status: 'running', memberId: 'm-qa-hang' })], {
        bindings: [qaBinding('qa-hang', 'm-qa-hang')],
      }),
    )
    const warnings: string[] = []
    let pollCalls = 0
    let dispatchCalls = 0
    const watcher = qaWatcher(store, {
      members: [{ id: 'm-qa-hang', name: 'dev-qa-hang', status: 'alive' }],
      awaitTimeoutMs: QA_AWAIT_MS,
      onWarn: (text) => warnings.push(text),
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
      onPoll: async () => {
        pollCalls += 1
        if (pollCalls === 1) await new Promise<void>(() => {})
      },
    })

    const started = Date.now()
    const first = await bounded(watcher.tick(), 1_500, 'onPoll 挂起时的 tick')
    assert.equal(first, 0, '首拍无自愈、只做对账')
    assert.ok(Date.now() - started < 1_500, 'onPoll 挂起不得把 tick 拖到超时之外')
    assert.ok(pollCalls >= 1, 'onPoll 必须确实被调用过（否则本用例假绿）')
    assert.ok(warnings.some((text) => /超时/.test(text)), '挂起必须告警（含 超时）')
    assert.equal(dispatchCalls, 1, '首拍开头一次派发')

    // 模拟用户/宿主回执已落盘：任务回到 gate 且带本次 exit 0 证据
    const current = store.load(QA_RUN)
    assert.ok(current)
    store.save({
      ...current,
      plan: {
        ...current.plan,
        tasks: current.plan.tasks.map((task) =>
          task.id === 'qa-hang'
            ? { ...task, status: 'gate', gateAttemptAt: QA_NOW - 100, evidence: qaEvidence(0, 'qa-hang', QA_NOW - 50) }
            : task,
        ),
      },
    })

    const second = await bounded(watcher.tick(), 1_500, '恢复后的第二拍 tick')
    assert.equal(second, 1, 'busy 已释放，下一拍必须能自愈')
    const healed = store.load(QA_RUN)
    assert.equal(taskOf(healed, 'qa-hang')?.status, 'done', '下一拍必须把 gate+exit0 收尾为 done')
    assert.equal(dispatchCalls, 3, '第二拍开头一次派发 + 自愈后补推一次')
  })
})

test('QA③ tick 开头派发反复抛错也不恒 busy：每拍都返回、自愈照常落盘', async () => {
  await withQaStore(async (store) => {
    store.save(qaState([qaTask('qa-throw', { evidence: qaEvidence(0, 'qa-throw', QA_NOW - 80) })]))
    let calls = 0
    const watcher = qaWatcher(store, {
      onDispatchTick: async () => {
        calls += 1
        throw new Error(`dispatch boom #${calls}`)
      },
    })
    assert.equal(await bounded(watcher.tick(), 1_000, '抛错版 tick'), 1)
    assert.equal(taskOf(store.load(QA_RUN), 'qa-throw')?.status, 'done', '派发连抛两次也不得阻止自愈落盘')
    assert.equal(await bounded(watcher.tick(), 1_000, '第二拍 tick'), 0, '下一拍不得因上一拍异常而恒 busy')
    assert.equal(taskOf(store.load(QA_RUN), 'qa-throw')?.status, 'done', '终态不得被回滚')
  })
})

test('QA③ run 锁被长期占住：tick 在等待上限内返回 0（不永久 busy），锁释放后仍能自愈', async () => {
  await withQaStore(async (store) => {
    store.save(qaState([qaTask('qa-lock', { evidence: qaEvidence(0, 'qa-lock', QA_NOW - 20) })]))
    let releaseHold!: () => void
    const hold = store.withRunLock(QA_RUN, () => new Promise<void>((resolve) => (releaseHold = resolve)))
    await delay(10) // 确保持锁回调已经进入并真的占住锁

    let dispatchCalls = 0
    const watcher = qaWatcher(store, {
      awaitTimeoutMs: QA_AWAIT_MS,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })
    assert.equal(await bounded(watcher.tick(), 1_000, '锁被占时的 tick'), 0, '拿不到锁的 tick 必须在超时后返回 0')
    assert.equal((await store.list()).length, 1, 'list 必须仍能读到该 run（仅锁被占）')

    releaseHold()
    await hold
    assert.equal(dispatchCalls, 1, '被占期间只发生过一次开头派发')

    // 释放后：之前超时但仍在排队的锁回调会补做自愈；再补几拍确保推进完成
    const deadline = Date.now() + 800
    let cur = taskOf(store.load(QA_RUN), 'qa-lock')
    while (cur?.status === 'gate' && Date.now() < deadline) {
      await delay(15)
      await bounded(watcher.tick(), 1_000, '释放后的 tick')
      cur = taskOf(store.load(QA_RUN), 'qa-lock')
    }
    assert.equal(cur?.status, 'done', '锁释放后必须完成自愈（不得永久 busy）')
  })
})

test('QA③ 锁释放：锁内回调抛错后，下一把 withRunLock 必须立刻拿到锁（不泄漏/不死锁）', async () => {
  await withQaStore(async (store) => {
    await assert.rejects(
      store.withRunLock(QA_RUN, async () => {
        throw new Error('锁内业务抛错')
      }),
      /锁内业务抛错/,
    )
    const value = await bounded(
      store.withRunLock(QA_RUN, async () => 'after-error-ok'),
      500,
      '抛错后的下一把 withRunLock（锁未释放会一直挂住）',
    )
    assert.equal(value, 'after-error-ok', '锁必须在 finally 释放')
  })
})

/* ───────────────────────── QA④ 幂等 / 暂停 / 修订 / 已 done / review 策略 ───────────────────────── */

test('QA④ 幂等键已在账本但任务仍停在 gate：必须推进且不重复写消息', async () => {
  await withQaStore(async (store, dir) => {
    const task = qaTask('qa-idem', { evidence: qaEvidence(0, 'qa-idem', QA_NOW - 100) })
    const key = stuckGateKeyOf(task)
    const alive = aliveFor(['qa-idem'])
    store.save(
      qaState([task], {
        bindings: alive.bindings,
        messages: [
          {
            ...makeMessage({
              from: 'captain',
              to: 'user',
              taskId: 'qa-idem',
              at: QA_NOW - 200,
              body: `${STUCK_MARK}qa-idem 已有 exit 0 证据，自动收尾为 done`,
            }),
            messageId: key,
          },
        ],
      }),
    )
    const watcher = qaWatcher(store, { members: alive.members })
    assert.equal(await watcher.tick(), 1, '键已存在也必须真的把任务带离 gate')
    const healed = store.load(QA_RUN)
    assert.equal(taskOf(healed, 'qa-idem')?.status, 'done', '不得凭 messageId 已存在就跳过推进')
    assert.equal((healed?.messages ?? []).filter((message) => message.messageId === key).length, 1, '同键消息只能有一条')
    assert.equal(
      (healed?.messages ?? []).filter((message) => message.body.startsWith(STUCK_MARK)).length,
      1,
      '不得补写第二条悬空收口活动',
    )
    const before = diskBytes(dir)
    assert.equal(await watcher.tick(), 0)
    assert.deepEqual(diskBytes(dir), before, '已推进后的下一拍零写盘')
  })
})

test('QA④ 暂停（计划级 / 任务级）不误收尾；未暂停的兄弟任务照常自愈', async () => {
  // 计划级 pause 字段
  await withQaStore(async (store, dir) => {
    const alive = aliveFor(['qa-p0'])
    store.save(
      qaState([qaTask('qa-p0', { evidence: qaEvidence(0, 'qa-p0', QA_NOW - 100) })], {
        bindings: alive.bindings,
        pause: { at: QA_NOW - 50, planStatus: 'dispatching', tasks: { 'qa-p0': 'gate' } },
      }),
    )
    const before = diskBytes(dir)
    assert.equal(await qaWatcher(store, { members: alive.members }).tick(), 0, 'state.pause 存在时不得自愈')
    assert.equal(taskOf(store.load(QA_RUN), 'qa-p0')?.status, 'gate', '暂停中的 gate 任务必须保持原状')
    assert.equal((store.load(QA_RUN)?.messages ?? []).length, 0, '暂停中不得写自愈活动')
    assert.deepEqual(diskBytes(dir), before, '暂停中不得写盘')
  })
  // 计划级 status='paused'
  await withQaStore(async (store, dir) => {
    const alive = aliveFor(['qa-p1'])
    store.save(
      qaState(
        [qaTask('qa-p1', { evidence: qaEvidence(0, 'qa-p1', QA_NOW - 100) })],
        { bindings: alive.bindings },
        { status: 'paused' },
      ),
    )
    const before = diskBytes(dir)
    assert.equal(await qaWatcher(store, { members: alive.members }).tick(), 0, 'plan.status=paused 时不得自愈')
    assert.equal(taskOf(store.load(QA_RUN), 'qa-p1')?.status, 'gate')
    assert.deepEqual(diskBytes(dir), before)
  })
  // 任务级暂停：只掐暂停的任务，兄弟任务照常
  await withQaStore(async (store) => {
    const alive = aliveFor(['qa-p2', 'qa-p3'])
    store.save(
      qaState(
        [
          qaTask('qa-p2', { evidence: qaEvidence(0, 'qa-p2', QA_NOW - 100) }),
          qaTask('qa-p3', { evidence: qaEvidence(0, 'qa-p3', QA_NOW - 100) }),
        ],
        { bindings: alive.bindings, taskPauses: { 'qa-p2': { at: QA_NOW - 50, from: 'gate' } } },
      ),
    )
    assert.equal(await qaWatcher(store, { members: alive.members }).tick(), 1, '只允许未暂停的 qa-p3 自愈')
    const after = store.load(QA_RUN)
    assert.equal(taskOf(after, 'qa-p2')?.status, 'gate', '任务级暂停的任务不得被自动收尾')
    assert.equal(taskOf(after, 'qa-p3')?.status, 'done', '未暂停的兄弟任务必须照常自愈')
  })
})

test('QA④ 用户修订边界：revisedAt 晚于证据 → 不按旧证据收尾；revisedAt 早于证据 → 正常收尾；已 done 不动', async () => {
  await withQaStore(async (store) => {
    const alive = aliveFor(['qa-rev-late', 'qa-rev-early'])
    store.save(
      qaState(
        [
          qaTask('qa-rev-late', {
            revisedAt: QA_NOW - 50,
            evidence: qaEvidence(0, 'qa-rev-late', QA_NOW - 200),
          }),
          qaTask('qa-rev-early', {
            revisedAt: QA_NOW - 400,
            evidence: qaEvidence(0, 'qa-rev-early', QA_NOW - 100),
          }),
        ],
        { bindings: alive.bindings },
      ),
    )
    assert.equal(await qaWatcher(store, { members: alive.members }).tick(), 1, '只有修订早于证据的那个任务能自愈')
    const after = store.load(QA_RUN)
    assert.equal(taskOf(after, 'qa-rev-late')?.status, 'gate', '修订晚于证据时必须留在 gate 等人工')
    assert.equal(
      (after?.messages ?? []).some((message) => message.body.includes('qa-rev-late')),
      false,
      '修订晚于证据时不得写自愈活动',
    )
    assert.equal(taskOf(after, 'qa-rev-early')?.status, 'done', '修订早于证据时必须正常收尾')
  })
  await withQaStore(async (store, dir) => {
    store.save(
      qaState([
        qaTask('qa-already-done', { status: 'done', evidence: qaEvidence(0, 'qa-already-done', QA_NOW - 100) }),
      ]),
    )
    const before = diskBytes(dir)
    assert.equal(await qaWatcher(store).tick(), 0, '已 done 任务不得被再次推进')
    assert.deepEqual(diskBytes(dir), before, '已 done 的盘面不得被重写')
  })
})

test('QA④ reviewPolicy=code：写域含 src 的自愈为 review（by gate）、仅 docs 的为 done，review 不解除下游阻塞', async () => {
  await withQaStore(async (store) => {
    store.save(
      qaState([
        qaTask('qa-src', {
          evidence: qaEvidence(0, 'qa-src', QA_NOW - 100),
          writeScopes: ['src/host/team/watcher.ts'],
        }),
        qaTask('qa-doc', {
          evidence: qaEvidence(0, 'qa-doc', QA_NOW - 100),
          writeScopes: ['docs/guide.md'],
        }),
        qaTask('qa-down', { status: 'blocked', dependsOn: ['qa-src'] }),
      ]),
    )
    let dispatchCalls = 0
    const watcher = qaWatcher(store, {
      reviewPolicy: 'code',
      members: QA_MEMBERS,
      onDispatchTick: async () => {
        dispatchCalls += 1
      },
    })
    assert.equal(await watcher.tick(), 2, '两条 exit0 证据都必须收尾')
    assert.equal(dispatchCalls, 2, '自愈后必须补推一次派发')
    const after = store.load(QA_RUN)
    const src = taskOf(after, 'qa-src')
    const doc = taskOf(after, 'qa-doc')
    assert.equal(src?.status, 'review', 'writeScopes 含 src 且 reviewPolicy=code 必须转 review')
    assert.equal(src?.review?.by, 'gate', 'review 必须标注判定者 gate')
    assert.equal(src?.review?.verdict, 'pass', '门禁通过进 review 必须记 pass')
    assert.ok(
      (src?.review?.reasons ?? []).some((reason) => reason.includes('门禁通过')),
      'review 理由必须说明门禁通过',
    )
    assert.equal(doc?.status, 'done', '仅 docs 写域必须直接 done')
    assert.equal(taskOf(after, 'qa-down')?.status, 'blocked', 'review 不是终态，下游必须保持阻塞')
  })
})

/* ───────────────────────── QA⑤ 残留 gate / 旧证据边界 ───────────────────────── */

test('QA⑤ 残留 gate：无本次证据超宽限期退回原状态（不判 done）；旧证据不当代次证据；宽限期内不动', async () => {
  await withQaStore(async (store, dir) => {
    const expiredAt = QA_NOW - 50_000
    const alive = aliveFor(['qa-expired', 'qa-oldev', 'qa-grace'])
    const bindings = alive.bindings.map((binding) =>
      binding.taskId === 'qa-expired'
        ? { ...binding, memberId: 'm-qa-expired' }
        : binding.taskId === 'qa-oldev'
          ? { ...binding, memberId: 'm-qa-oldev' }
          : { ...binding, memberId: 'm-qa-grace' },
    )
    const members: HostMember[] = [
      { id: 'm-qa-expired', name: 'dev-qa-expired', status: 'alive' },
      { id: 'm-qa-oldev', name: 'dev-qa-oldev', status: 'alive' },
      { id: 'm-qa-grace', name: 'dev-qa-grace', status: 'alive' },
    ]
    store.save(
      qaState(
        [
          qaTask('qa-expired', {
            status: 'gate',
            gateAttemptAt: expiredAt,
            gatePrevStatus: 'running',
            evidence: qaEvidence(0, 'qa-expired', expiredAt - 5_000),
          }),
          qaTask('qa-oldev', {
            status: 'gate',
            gateAttemptAt: expiredAt,
            gatePrevStatus: 'running',
            evidence: qaEvidence(0, 'qa-oldev', expiredAt - 20_000),
          }),
          qaTask('qa-grace', {
            status: 'gate',
            gateAttemptAt: QA_NOW - 10_000,
            evidence: qaEvidence(0, 'qa-grace', QA_NOW - 20_000),
          }),
          qaTask('qa-old-run', { status: 'gate' }),
        ],
        {
          bindings,
          plannedAt: QA_NOW - 60_000,
          // qa-grace 的 gateAttemptAt 在 10s 前，宽限期 40s → 在途不动
        },
      ),
    )
    const warnings: string[] = []
    const watcher = qaWatcher(store, {
      gateTimeoutMs: 10_000, // 宽限期 = 10s + 30s = 40s
      members,
      onWarn: (text) => warnings.push(text),
    })
    assert.equal(await watcher.tick(), 3, '过期残留（qa-expired/qa-oldev）与旧 run（qa-old-run）共 3 条退回；qa-grace 在途不动')
    const after = store.load(QA_RUN)
    const expired = taskOf(after, 'qa-expired')
    assert.equal(expired?.status, 'running', '超宽限期必须退回 gatePrevStatus，绝不能判 done')
    assert.equal(expired?.gateAttemptAt, undefined, '退回后必须清掉 gateAttemptAt')
    assert.equal(expired?.gatePrevStatus, undefined, '退回后必须清掉 gatePrevStatus')
    const oldEv = taskOf(after, 'qa-oldev')
    assert.equal(oldEv?.status, 'running', '旧证据（at 早于 gateAttemptAt）不得当成本次通过；必须按残留退回')
    assert.equal(oldEv?.evidence?.exitCode, 0, '退回不得抹掉既有证据对象（只是不再采信）')
    assert.equal(taskOf(after, 'qa-grace')?.status, 'gate', '宽限期内的在途 gate 不得被误退')
    assert.equal(taskOf(after, 'qa-old-run')?.status, 'pending', '旧 run 无 gateAttemptAt/taskTimes 时按 plannedAt 判龄退回，且无存活 binding 退回 pending')
    const stuckMessages = (after?.messages ?? []).filter((message) => message.body.startsWith(STUCK_MARK))
    assert.equal(stuckMessages.length, 3, '每条退回必须留一条悬空活动')
    assert.ok(
      stuckMessages.every((message) => message.body.includes('无本次门禁证据')),
      '退回文案必须说明缺本次门禁证据',
    )
    assert.equal(
      stuckMessages.some((message) => message.body.includes('自动收尾为 done')),
      false,
      '残留 gate 不得被说成 done',
    )

    const before = diskBytes(dir)
    assert.equal(await watcher.tick(), 0, '退回已完成后的下一拍零改动')
    assert.deepEqual(diskBytes(dir), before, '退回后重放不得重写盘面')
    assert.equal((store.load(QA_RUN)?.messages ?? []).length, 3, '退回消息不得重复追加')
    void warnings
  })
})

/* ───────────────────────── QA⑥ 锁内陈旧裸 save 必须撞 CAS ───────────────────────── */

test('QA⑥ 锁内 save(陈旧快照) 必须抛 StaleWriteError，且盘上终态/外部消息不被覆盖', async () => {
  await withQaStore(async (store) => {
    store.save(
      qaState([qaTask('qa-cas', { status: 'done', evidence: qaEvidence(0, 'qa-cas', QA_NOW - 10) })]),
    )
    let releaseExternal!: () => void
    const waitExternal = new Promise<void>((resolve) => (releaseExternal = resolve))
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => (lockAcquired = resolve))
    let caught: unknown
    const holding = store.withRunLock(QA_RUN, async () => {
      const stale = store.load(QA_RUN)
      assert.ok(stale, '锁内必须能读到状态')
      lockAcquired()
      await waitExternal
      try {
        store.save(stale) // 无 expectRev 的整份写：锁外已有人写过盘 → 必须抛
      } catch (error) {
        caught = error
      }
    })
    await acquired
    const fresh = store.load(QA_RUN)
    assert.ok(fresh)
    const external = makeMessage({ from: 'captain', to: 'user', taskId: 'qa-cas', at: QA_NOW, body: '锁外写入的新事实' })
    store.save({ ...fresh, messages: [...fresh.messages, external] })
    releaseExternal()
    await holding

    assert.ok(
      caught instanceof StaleWriteError,
      `陈旧裸写必须抛 StaleWriteError，实际：${caught === undefined ? '未抛错（静默重基覆盖）' : String(caught)}`,
    )
    const final = store.load(QA_RUN)
    assert.equal(taskOf(final, 'qa-cas')?.status, 'done', '盘上终态不得被陈旧快照覆盖')
    assert.ok((final?.messages ?? []).some((message) => message.body === '锁外写入的新事实'), '锁外消息必须存活')
  })
})

/* ───────────────────────── QA⑦ bridge 终态先落盘再做上游交接 await ───────────────────────── */

test('QA⑦ bridge 回执：慢 sendMessage 不挡 done 落盘，下游被解锁', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r90-qa-bridge-'))
  try {
    const store = new RunsStore(join(dir, 'runs'))
    const roles = createRoleRepo({ dir: join(dir, 'roles'), now: () => QA_NOW })
    roles.seed()
    store.save(
      qaState(
        [
          qaTask('qa-a', {
            status: 'running',
            acceptance: 'node -e "process.exit(0)"',
            writeScopes: ['docs/x.md'],
            memberId: 'm-qa-a',
          }),
          qaTask('qa-b', {
            status: 'blocked',
            dependsOn: ['qa-a'],
            memberId: 'm-qa-b',
          }),
        ],
        { bindings: [qaBinding('qa-a', 'm-qa-a'), qaBinding('qa-b', 'm-qa-b')] },
      ),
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
      // 模拟宿主端口挂起：上游交接实发永不返回
      sendMessage: async () => {
        sendCalls += 1
        return await new Promise(() => {})
      },
      gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
      now: () => QA_NOW,
      interruptMember: async () => ({ ok: true }),
    })
    bridge.setEnabled(QA_SESSION, true)

    void bridge.act(QA_SESSION, { type: 'receipt', taskId: 'qa-a' }, QA_RUN).catch(() => {})
    const deadline = Date.now() + 3_000
    let settled: PlanTask | undefined
    while (Date.now() < deadline) {
      settled = taskOf(store.load(QA_RUN), 'qa-a')
      if (settled?.status === 'done') break
      await delay(10)
    }
    assert.equal(
      settled?.status,
      'done',
      '终态必须先落盘：上游交接实发挂起不得把任务留在 gate（旧实现先 await 再 saveState）',
    )
    assert.equal(settled?.evidence?.exitCode, 0, '落盘的终态必须带本次 exit 0 证据')
    assert.equal(settled?.gateAttemptAt, undefined, '终态落盘必须清掉 gate 尝试标记')
    assert.equal(settled?.gatePrevStatus, undefined)
    assert.equal(sendCalls, 1, '上游交接实发仍必须尝试一次（只是不得挡在落盘之前）')
    assert.equal(taskOf(store.load(QA_RUN), 'qa-b')?.status, 'pending', 'done 后下游必须已解锁')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
