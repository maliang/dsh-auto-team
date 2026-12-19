/**
 * r70 t8：性能/token P0 三条建议的守卫测试（依据 docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/03-perf-token-audit.md）。
 *
 * 断言钉住的是「每快照 load 次数」「每拍帮终态 run load 次数」「每次 assemble snapshot 调用次数」，
 * 不是文案或实现细节：
 *  - P0-1：latestForSession 单遍扫描，3 个 run 的夹具 load 3 次（旧实现 list+map 为 6）。
 *  - P0-2：summaryIsSettled 表驱动 + watcher.tick 计数 store.load/withRunLock；
 *          另走真实 apply() 的 tick，计数 scanAwaitingReceipts 是否对终态 run 多做 load。
 *  - P0-3：registerCaptainPrompt 的 1.5s TTL memo，snapshot 调用次数、返回文本与过期边界。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Bridge } from '../src/host/bridge.ts'
import type { HostContext } from '../src/host/adapters.ts'
import {
  captainSection,
  registerCaptainPrompt,
  type PromptDeps,
} from '../src/host/prompt.ts'
import {
  RUN_STATE_VERSION,
  RunsStore,
  type RunState,
} from '../src/host/store.ts'
import {
  createMemberWatcher,
  summaryIsSettled,
} from '../src/host/team/watcher.ts'
import { apply } from '../src/host/index.ts'
import { WATCHER_INTERVAL_MS } from '../src/host/config.ts'
import type { PanelSnapshot, Plan, PlanStatus, PlanTask, TaskStatus } from '../src/shared/types.ts'

const NOW = 1_800_000_000_000

function taskOf(id: string, status: TaskStatus = 'done'): PlanTask {
  return {
    id,
    title: `任务${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'true',
    status,
  }
}

function stateOf(
  runId: string,
  sessionId: string,
  status: PlanStatus,
  tasks: PlanTask[],
  createdAt = NOW,
): RunState {
  const plan: Plan = {
    runId,
    sessionId,
    createdAt,
    status,
    tasks,
    maxConcurrent: 3,
  }
  return {
    version: RUN_STATE_VERSION,
    plan,
    plannedAt: createdAt,
    messages: [],
    bindings: [],
    routeAudits: [],
  }
}

async function withTempStore(run: (dir: string, store: RunsStore) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r70-perf-'))
  try {
    await run(dir, new RunsStore(dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/* ───────────────────────────── P0-1 latestForSession 单遍扫描 ───────────────────────────── */

test('P0-1 latestForSession：3 个 run 只 load 3 次（旧实现 list+map = 6），返回 createdAt 最大者', async () => {
  await withTempStore(async (dir, store) => {
    store.save(stateOf('run-old', 's1', 'dispatching', [taskOf('t1', 'done')], NOW))
    store.save(stateOf('run-new', 's1', 'dispatching', [taskOf('t1', 'done')], NOW + 1000))
    store.save(stateOf('run-other', 's2', 'dispatching', [taskOf('t1', 'done')], NOW + 500))

    const loaded: string[] = []
    const original = store.load.bind(store)
    store.load = (runId: string): RunState | null => {
      loaded.push(runId)
      return original(runId)
    }

    const latest = store.latestForSession('s1')
    assert.equal(latest?.plan.runId, 'run-new')
    assert.equal(loaded.length, 3, '每个 .json 只允许 load 一次（旧实现 6 次）')
    assert.equal(new Set(loaded).size, 3, '不允许对同一 run 重复 load')

    // 与参考实现逐字段相等：list → load → filter → sort 取首（旧语义）。
    const reference = store
      .list()
      .map((summary) => store.load(summary.runId))
      .filter((state): state is RunState => state !== null && state.plan.sessionId === 's1')
      .sort((a, b) => b.plan.createdAt - a.plan.createdAt)[0]
    assert.deepEqual(latest, reference)

    const beforeMissing = loaded.length
    assert.equal(store.latestForSession('missing'), null)
    assert.equal(loaded.length - beforeMissing, 3, '无匹配也只扫描一遍（3 次 load）')
  })
})

test('P0-1 latestForSession：损坏文件被跳过、缺失目录返回 null 且零 load', async () => {
  await withTempStore(async (dir, store) => {
    store.save(stateOf('run-a', 's1', 'dispatching', [taskOf('t1', 'done')], NOW))
    writeFileSync(join(dir, 'run-broken.json'), '{ not json', 'utf8')

    const loaded: string[] = []
    const original = store.load.bind(store)
    store.load = (runId: string): RunState | null => {
      loaded.push(runId)
      return original(runId)
    }
    assert.equal(store.latestForSession('s1')?.plan.runId, 'run-a')
    assert.equal(loaded.length, 2, '损坏文件同样只尝试一次，并被跳过')

    const missing = new RunsStore(join(dir, 'nope'))
    let missingLoads = 0
    const originalMissing = missing.load.bind(missing)
    missing.load = (runId: string): RunState | null => {
      missingLoads += 1
      return originalMissing(runId)
    }
    assert.equal(missing.latestForSession('s1'), null)
    assert.equal(missingLoads, 0)
  })
})

/* ───────────────────────────── P0-2 终态 run 先跳过再 load ───────────────────────────── */

test('P0-2 summaryIsSettled：只有 active===false 且显式终态才跳过；旧数据/非终态一律不跳过', () => {
  assert.equal(summaryIsSettled({ active: false, status: 'terminated' }), true)
  assert.equal(summaryIsSettled({ active: false, status: 'cancelled' }), true)
  // active 缺失（旧数据）不跳过
  assert.equal(summaryIsSettled({ status: 'terminated' }), false)
  assert.equal(summaryIsSettled({ active: undefined, status: 'cancelled' }), false)
  // active 仍为 true（终态脏数据 / 仍被标活）不跳过
  assert.equal(summaryIsSettled({ active: true, status: 'terminated' }), false)
  // 非终态计划即使 active===false 也不跳过（保持保守）
  for (const status of ['draft', 'dispatching', 'paused'] as const) {
    assert.equal(summaryIsSettled({ active: false, status }), false, status)
    assert.equal(summaryIsSettled({ active: true, status }), false, status)
  }
})

test('P0-2 各任务状态由真实 store.list() 投影后：paused/rework/gate/interrupted 的 run 不被当终态', async () => {
  await withTempStore(async (dir, store) => {
    // [任务状态, list().active 投影]：interrupted 是任务级终态（active=false）但 plan 仍 dispatching，
    // 所以 summaryIsSettled 必须为 false —— 这正是「只按 active 判终态」会误跳过的反例。
    const cases: Array<[TaskStatus, boolean]> = [
      ['running', true],
      ['gate', true],
      ['interrupted', false],
      ['paused', true],
      ['rework', true],
      ['pending', true],
      ['blocked', true],
      ['ready', true],
      ['done', false],
      ['failed', false],
      ['cancelled', false],
      ['skipped', false],
    ]
    for (const [status] of cases) {
      const id = `run-${status}`
      store.save(stateOf(id, 's1', 'dispatching', [taskOf('t1', status)], NOW))
    }
    const summaries = store.list()
    for (const [status, expectActive] of cases) {
      const summary = summaries.find((item) => item.runId === `run-${status}`)
      assert.ok(summary, `缺少 summary: ${status}`)
      assert.equal(summary.active, expectActive, `${status} 的 active 投影`)
      assert.equal(summaryIsSettled(summary), false, `${status}：plan 仍 dispatching，不允许跳过`)
    }
    // 终态计划即便残留 running 任务（脏数据），list() 的 active 也是 false → 可跳过
    store.save(stateOf('run-dirty', 's1', 'terminated', [taskOf('t1', 'running')], NOW))
    const dirty = store.list().find((item) => item.runId === 'run-dirty')
    assert.ok(dirty)
    assert.equal(dirty.active, false)
    assert.equal(summaryIsSettled(dirty), true)
  })
})

test('P0-2 watcher.tick：3 个终态 run 不进锁不 load（只 list 一次），只有 active run 对账', async () => {
  await withTempStore(async (_dir, store) => {
    store.save(stateOf('run-term-done', 'sess-t1', 'terminated', [taskOf('t1', 'done')], NOW + 3))
    store.save(stateOf('run-term-cancelled', 'sess-t2', 'cancelled', [taskOf('t1', 'done')], NOW + 2))
    store.save(stateOf('run-term-dirty', 'sess-t3', 'terminated', [taskOf('t1', 'running')], NOW + 1))
    store.save(stateOf('run-active-paused', 'sess-a', 'paused', [taskOf('t1', 'paused')], NOW))

    const loads: string[] = []
    const originalLoad = store.load.bind(store)
    store.load = (runId: string): RunState | null => {
      loads.push(runId)
      return originalLoad(runId)
    }
    const locks: string[] = []
    const originalLock = store.withRunLock.bind(store)
    store.withRunLock = async <T>(runId: string, fn: () => Promise<T> | T): Promise<T> => {
      locks.push(runId)
      return originalLock(runId, fn)
    }
    let memberLists = 0
    const watcher = createMemberWatcher({
      store,
      listMembers: async () => {
        memberLists += 1
        return []
      },
      now: () => NOW,
      intervalMs: WATCHER_INTERVAL_MS,
    })

    const changed = await watcher.tick()
    assert.equal(changed, 0)
    const count = (id: string): number => loads.filter((item) => item === id).length
    for (const id of ['run-term-done', 'run-term-cancelled', 'run-term-dirty']) {
      assert.equal(count(id), 1, `${id}: list() 的 1 次之外不得再 load（旧实现为 2 次）`)
    }
    // active run：list 1 次 + withRunLock 首次拿锁的基线 load 1 次 + 对账循环 load 1 次
    assert.equal(count('run-active-paused'), 3, 'active run：list + 锁基线 + 对账 load')
    assert.deepEqual(locks, ['run-active-paused'], '终态 run 连锁都不拿')
    assert.equal(memberLists, 1, '名单只对 active run 取一次')
    assert.equal(loads.length, 6, '总 load 次数上限 6（旧实现 12）')
  })
})

/* ───────────────────────────── P0-2 scanAwaitingReceipts（真实 apply + tick） ───────────────────────────── */

interface FakeRoute {
  kind?: string
  path?: string
  handler?: unknown
}

function makeHostCtx(): { ctx: HostContext; disposers: Array<() => void | Promise<void>> } {
  const routes: FakeRoute[] = []
  const disposers: Array<() => void | Promise<void>> = []
  const ctx: Record<string, unknown> = {
    tools: { register: () => {} },
    systemPrompt: { section: () => {} },
    webServer: { register: (spec: FakeRoute) => void routes.push(spec) },
    agents: {
      currentInitiator: () => ({ id: 'captain', name: 'captain' }),
      get: () => undefined,
    },
    get(name: string): unknown {
      return ctx[name]
    },
    agentTeams: {
      listMembers: async () => [],
      spawnTeammate: async () => {
        throw new Error('本用例不派发成员')
      },
      sendMessage: async () => {},
    },
    llm: { resolveCallConfig: (config: unknown) => config },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    effect: (dispose: () => void | Promise<void>) => void disposers.push(dispose),
    on: () => {},
    logger: { warn: () => {}, info: () => {} },
  }
  return { ctx: ctx as unknown as HostContext, disposers }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('P0-2 scanAwaitingReceipts：一拍 tick 内 3 个终态 run 各只 load 3 次（3 次 list），不被自动回执扫描多读', async () => {
  const home = mkdtempSync(join(tmpdir(), 'auto-team-r70-scan-'))
  const previousHome = process.env.HOME
  process.env.HOME = home
  const terminatedIds = ['run-term-1', 'run-term-2', 'run-term-3']
  const ACTIVE = 'run-active-scan'
  const loads: string[] = []
  const originalLoad = RunsStore.prototype.load
  const originalList = RunsStore.prototype.list
  let lists = 0
  let harness: ReturnType<typeof makeHostCtx> | null = null
  try {
    // 夹具先落盘（在 patch 之前，避免把夹具写入计入 load 计数）。
    const store = new RunsStore(join(home, '.dsh/auto-team/runs'))
    for (const id of terminatedIds) {
      store.save(stateOf(id, `sess-${id}`, 'terminated', [taskOf('t1', 'done')], NOW))
    }
    // 活跃但不用推进的 run：计划 paused、任务 paused（active===true，scan 只 load 后按 paused continue）。
    store.save(stateOf(ACTIVE, 'sess-active', 'paused', [taskOf('t1', 'paused')], NOW))
    assert.equal(loads.length, 0)

    RunsStore.prototype.load = function patchedLoad(runId: string): RunState | null {
      loads.push(runId)
      return originalLoad.call(this, runId)
    }
    // r85：同时数全局 list 次数 —— list 内部会对每个 run 调一次 load，
    // 「多一次全局枚举」就是「每个 run 多一次 load」的直接来源。
    RunsStore.prototype.list = function patchedList(): ReturnType<typeof originalList> {
      lists += 1
      return originalList.call(this)
    }

    harness = makeHostCtx()
    apply(harness.ctx, { workspace: home })
    // 装配期 createBridge 会做一次 r24/r25 残留对账（每个 dataRoot 每进程只做一次），它也会 list+load。
    // 这里量的是「每拍 tick 的新增 load」，所以先记下装配后的基线。
    const baseline = new Map<string, number>(terminatedIds.map((id) => [id, loads.filter((item) => item === id).length]))
    const activeBaseline = loads.filter((item) => item === ACTIVE).length
    const listBaseline = lists

    // 等第一拍 watcher tick（1500ms）落地：list 被调用 3 次（dispatch / scan / watcher），
    // 终态 run 每拍只被 3 次 list 各读 1 次 = 3 次；旧实现还会在 scan 循环 load 1 次、
    // watcher 循环因未跳过而拿锁基线 load 1 次 + 对账 load 1 次 → 每拍 6 次。
    // r85 首拍即「巡检到期」拍（receiptWatchdogDue 对 undefined 恒 true）：sweepStuckReceipts
    // 复用 scanAwaitingReceipts 刚读到的 summaries、不额外 store.list，且 summaryIsSettled 的
    // 终态 run 在 store.load 之前就被跳过 —— 所以终态 run 每拍仍恰 3 次 load、全局 list 恰 3 次。
    // 不变量：终态 run 不得因巡检多读；巡检的额外 load 只允许落在「到期拍的非终态 run」上，
    // 且不得新增全局 store.list（一旦新增，断言即红，不允许把 3 放宽成 4）。
    // 轮询到符合即关闭，避免第二拍干扰。
    const deadline = Date.now() + 6_000
    let reached = false
    while (Date.now() < deadline) {
      if (terminatedIds.every((id) => loads.filter((item) => item === id).length - (baseline.get(id) ?? 0) >= 3)) {
        reached = true
        break
      }
      await sleep(10)
    }
    const delta = (id: string): number => loads.filter((item) => item === id).length - (baseline.get(id) ?? 0)
    assert.ok(reached, `第一拍 tick 未在 6s 内落地（loads=${JSON.stringify(loads)}）`)
    assert.equal(
      lists - listBaseline,
      3,
      `一拍 tick 的全局 store.list 应恰为 3 次（dispatch / scan / watcher）；巡检不得再额外枚举一次`,
    )
    for (const id of terminatedIds) {
      assert.equal(delta(id), 3, `${id} 每拍只应被 3 次 list 各 load 一次（旧实现 6 次）；scan/watcher 循环不得再 load`)
    }
    assert.ok(
      loads.filter((item) => item === ACTIVE).length - activeBaseline >= 4,
      'active run 仍须被 scan 与 watcher 对账（load 不得被误跳）',
    )
  } finally {
    await harness?.disposers.reverse().reduce<Promise<unknown>>(
      async (chain, dispose) => chain.then(() => Promise.resolve(dispose()).catch(() => undefined)),
      Promise.resolve(),
    )
    RunsStore.prototype.load = originalLoad
    RunsStore.prototype.list = originalList
    process.env.HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})

/* ───────────────────────────── P0-3 captainSection TTL memo ───────────────────────────── */

interface CapturedSection {
  name: string
  order: number
  interpolate?: boolean
  text: () => string
}

function captureCtx(): { ctx: HostContext; sections: CapturedSection[] } {
  const sections: CapturedSection[] = []
  const ctx = {
    systemPrompt: { section: (section: unknown) => void sections.push(section as CapturedSection) },
  } as unknown as HostContext
  return { ctx, sections }
}

function snapshotWith(chars: number, truncated: boolean): PanelSnapshot {
  // captainSection 只读 enabled 与 memory（注入字数/预算/截断标记），其余字段不在断言范围内。
  return {
    enabled: true,
    memory: { injectedChars: chars, budget: 4000, truncated },
  } as unknown as PanelSnapshot
}

test('P0-3 registerCaptainPrompt：TTL 内多次 assemble 只 snapshot 一次，满 1500ms 过期重算，输出格式不变', () => {
  let snapshotCalls = 0
  let chars = 10
  const deps: PromptDeps = {
    bridge: {
      snapshot: () => {
        snapshotCalls += 1
        return snapshotWith(chars, true)
      },
    } as unknown as Bridge,
  }
  const expectedAt10 = captainSection(
    { bridge: { snapshot: () => snapshotWith(10, true) } as unknown as Bridge },
    'sess-a',
  )
  const expectedAt20 = captainSection(
    { bridge: { snapshot: () => snapshotWith(20, true) } as unknown as Bridge },
    'sess-a',
  )
  let clock = 1_000_000
  const { ctx, sections } = captureCtx()
  registerCaptainPrompt(ctx, deps, 'sess-a', () => clock)
  assert.equal(sections.length, 1)
  const section = sections[0]!

  const first = section.text()
  assert.equal(first, expectedAt10, '缓存不得改变 captainSection 的输出文本')
  assert.equal(first.length, expectedAt10.length)
  assert.equal(snapshotCalls, 1)
  // 同拍（含边界前 1ms）三次 assemble → 仍只有 1 次 snapshot
  clock += WATCHER_INTERVAL_MS - 1
  chars = 20
  assert.equal(section.text(), first, 'TTL 内即使源数据已变仍返回缓存（≤1.5s 滞后）')
  assert.equal(section.text(), first)
  assert.equal(snapshotCalls, 1, 'TTL 内 snapshot 调用次数上限 1')

  // 到达 TTL 边界（1500ms）→ 必须过期重算
  clock += 1
  const second = section.text()
  assert.equal(snapshotCalls, 2, '满 1500ms 必须重新 snapshot')
  assert.equal(second, expectedAt20)
  assert.notEqual(second, first, '源数据变化后 TTL 过期应产出新文本')
  assert.ok(second.includes('已内联 20/4000'))

  // 时钟回拨视为失效，不复用旧文本
  clock -= 5
  const third = section.text()
  assert.equal(snapshotCalls, 3, '时钟回拨不得让旧缓存被无限复用')
  assert.equal(third, expectedAt20)
})

test('P0-3 不同 session 的注册各自持有缓存，不串味', () => {
  const seen: string[] = []
  const deps: PromptDeps = {
    bridge: {
      snapshot: (sessionId: string) => {
        seen.push(sessionId)
        return snapshotWith(10, sessionId === 'sess-a')
      },
    } as unknown as Bridge,
  }
  const a = captureCtx()
  const b = captureCtx()
  let clock = 500
  registerCaptainPrompt(a.ctx, deps, 'sess-a', () => clock)
  registerCaptainPrompt(b.ctx, deps, 'sess-b', () => clock)
  const aText = a.sections[0]!.text()
  const bText = b.sections[0]!.text()
  assert.ok(aText.includes('已内联 10/4000'), 'sess-a 的快照含 truncated 记忆行')
  assert.ok(!bText.includes('已内联'), 'sess-b 不得拿到 sess-a 的缓存文本')
  assert.equal(seen.length, 2)
  assert.deepEqual([...seen].sort(), ['sess-a', 'sess-b'])
  // 第二次同拍 assemble 都命中各自缓存
  assert.equal(a.sections[0]!.text(), aText)
  assert.equal(b.sections[0]!.text(), bText)
  assert.equal(seen.length, 2, '两段各命中各自缓存，snapshot 不再增加')
})
