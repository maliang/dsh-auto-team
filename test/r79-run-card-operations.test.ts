/**
 * r79：选中哪张顶部 run 卡就能操作哪条 run（client 侧）。
 *
 * 覆盖：
 *  1. api：run 级动作显式带 runId；缺省 / 空串不带 runId 字段（旧调用字节级兼容）；snapshot 带 runId 拉所选 run。
 *  2. store：selectRun 选中旧 run 后 refresh / act 都以该 run 为目标；act 成功后详情来自该 run 自身；
 *     r77 的回落语义（选中 run 从顶部候选消失 → 回落最新并清选中）与防倒灌（迟到的旧 run 响应不覆盖新选中）保留；
 *     会话级动作（toggle 等）不带 runId —— 即便调用方显式传了。
 *  3. TasksTab：顶部选中的旧 run 卡（非当前快照 run、非资料库 drill-in）onTaskAction / onTogglePause 可用且带该 runId；
 *     historyDrillIn 仍只读；closedRun 仍不显示团队暂停入口。
 *  4. Panel：暂停/继续与确认弹窗把选中 run 的 runId 交给 act；pauseBusy 按选中 run 自身判定（源码级契约）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  ActResult,
  PanelAction,
  PanelSnapshot,
  PlanStatus,
  PlanTask,
  RunDetailView,
  RunSummary,
  TaskStatus,
} from '../src/shared/types.ts'
import type { TabProps } from '../src/client/Panel.tsx'
import type { PanelApi } from '../src/client/api.ts'
import { createPanelApi } from '../src/client/api.ts'
import { createPanelStore } from '../src/client/state.ts'
import * as nav from '../src/client/nav.ts'
import * as viewmodel from '../src/client/viewmodel.ts'
import * as memberNav from '../src/client/member-nav.ts'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)
const ts = require('typescript') as typeof import('typescript')
const reactCjs = require('react') as unknown as { createElement: (...args: unknown[]) => unknown; Fragment: unknown }

const SESSION = 'sess-r79'
const RUN_A = 'run-a'
const RUN_B = 'run-b'
const RUN_HIST = 'run-hist'
const T1 = Date.parse('2026-12-17T09:00:00+08:00')
const T2 = T1 + 60_000
const T3 = T2 + 60_000

/* ───────────────────────── 夹具 ───────────────────────── */

function taskOf(id: string, title: string, status: TaskStatus): PlanTask {
  return { id, title, roleId: 'dev', dependsOn: [], acceptance: 'pnpm typecheck', status }
}

function summaryOf(runId: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    runId,
    sessionId: SESSION,
    createdAt: T1,
    plannedAt: T1,
    status: 'dispatching',
    tasks: 1,
    done: 0,
    ongoing: 1,
    ...overrides,
  }
}

function ongoingOf(runId: string, plannedAt: number): RunSummary {
  return summaryOf(runId, { plannedAt, ongoing: 1, tasks: 2, done: 0, status: 'dispatching' })
}

function finishedOf(runId: string, plannedAt: number, finishedAt = plannedAt + 30_000): RunSummary {
  return summaryOf(runId, { plannedAt, ongoing: 0, tasks: 1, done: 1, status: 'terminated', finishedAt })
}

function snapshotOf(overrides: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    enabled: true,
    runId: RUN_B,
    planStatus: 'dispatching',
    plannedAt: T1,
    tasks: [],
    members: [],
    messages: [],
    routeAudits: [],
    roles: [{ id: 'dev', name: '全栈工程师' }],
    activity: [],
    runs: [],
    ...overrides,
  } as unknown as PanelSnapshot
}

/** 当前最新 run = B；顶部候选 B(当前) + A(旧，仍在进行中)。快照内容属于 A —— 选中旧 run 后的样子。 */
function snapshotAWithBoth(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_A,
    planStatus: 'dispatching',
    tasks: [taskOf('t-a', '任务 A-1', 'running')],
    runs: [ongoingOf(RUN_B, T1), ongoingOf(RUN_A, T2)],
  })
}

function snapshotBOnlyB(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_B,
    planStatus: 'dispatching',
    tasks: [taskOf('t-b', '任务 B-1', 'running')],
    runs: [ongoingOf(RUN_B, T1), finishedOf(RUN_A, T2, T3)],
  })
}

function detailOf(runId: string, titles: string[], planStatus: PlanStatus = 'dispatching'): RunDetailView {
  const snapshot = snapshotOf({
    runId,
    planStatus,
    tasks: titles.map((title, i) =>
      taskOf(`${runId}-t${i + 1}`, title, planStatus === 'terminated' ? 'done' : 'running'),
    ),
  })
  const detail = viewmodel.buildRunDetail({ snapshot })
  assert.ok(detail, `夹具：${runId} 的详情应当能装配出来`)
  return detail
}

function okResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data }),
  } as unknown as Response
}

/* ───────────────────── 1. api：runId 上送契约 ───────────────────── */

test('api.act：三个参数 → 请求体 { sessionId, action, runId }（run 级动作的目标 run 必须显式上送）', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return okResponse({ snapshot: snapshotAWithBoth(), notices: [] })
  }) as unknown as typeof fetch
  const api = createPanelApi({ baseUrl: 'http://x', fetchImpl })
  const action: PanelAction = { type: 'pauseTask', taskId: 't-a' }

  await api.act(SESSION, action, RUN_A)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://x/api/auto-team/act')
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { sessionId: SESSION, action, runId: RUN_A })
})

test('api.act：不传 runId 或传空串 → 请求体只有 { sessionId, action }（旧调用字节级兼容）', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return okResponse({ snapshot: snapshotBOnlyB(), notices: [] })
  }) as unknown as typeof fetch
  const api = createPanelApi({ baseUrl: 'http://x', fetchImpl })
  const action: PanelAction = { type: 'toggle', enabled: false }

  await api.act(SESSION, action)
  await api.act(SESSION, action, '')

  assert.deepEqual(bodies[0], { sessionId: SESSION, action })
  assert.deepEqual(bodies[1], { sessionId: SESSION, action })
  assert.equal('runId' in bodies[0], false)
  assert.equal('runId' in bodies[1], false)
})

test('api.snapshot：带 runId → query 追加 &runId=<编码后的 run>；缺省 → 旧 query 不变', async () => {
  const urls: string[] = []
  const fetchImpl = (async (url: unknown) => {
    urls.push(String(url))
    return okResponse(snapshotBOnlyB())
  }) as unknown as typeof fetch
  const api = createPanelApi({ baseUrl: 'http://x', fetchImpl })

  const selected = await api.snapshot(SESSION, 'run a/b')
  assert.equal('error' in selected, false)
  await api.snapshot(SESSION)

  assert.equal(urls[0], `http://x/api/auto-team/snapshot?sessionId=${SESSION}&runId=run%20a%2Fb`)
  assert.equal(urls[1], `http://x/api/auto-team/snapshot?sessionId=${SESSION}`)
})

test('api.act：宿主返回 error → 以 { error } 返回，不抛（失败不许静默）', async () => {
  const fetchImpl = (async () =>
    ({ ok: true, status: 200, json: async () => ({ error: 'RUN_NOT_FOUND：run-x' }) }) as unknown as Response) as unknown as typeof fetch
  const api = createPanelApi({ baseUrl: 'http://x', fetchImpl })
  const result = await api.act(SESSION, { type: 'pause' }, 'run-x')
  assert.equal(result.data, undefined)
  assert.match(String(result.error), /RUN_NOT_FOUND/)
})

/* ───────────────────── 2. store：选中 run 的目标与刷新 ───────────────────── */

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

interface FakeApiOptions {
  act?: (args: { sessionId: string; action: PanelAction; runId?: string }) => Promise<{ data?: ActResult; error?: string }>
}

function makeApi(snapshots: Record<string, PanelSnapshot>, options: FakeApiOptions = {}) {
  const log = {
    snapshot: [] as Array<[string, string | undefined]>,
    act: [] as Array<[string, PanelAction, string | undefined]>,
  }
  const api = {
    snapshot(sessionId: string, runId?: string) {
      log.snapshot.push([sessionId, runId])
      const data = snapshots[runId ?? 'latest']
      return Promise.resolve(
        data === undefined
          ? { error: `NOT_FOUND：${String(runId ?? 'latest')}` }
          : { data },
      )
    },
    act(sessionId: string, action: PanelAction, runId?: string) {
      log.act.push([sessionId, action, runId])
      if (options.act !== undefined) return options.act({ sessionId, action, runId })
      const snapshot = snapshots[runId ?? 'latest'] ?? snapshots.latest
      return Promise.resolve({ data: { snapshot, notices: [] } as ActResult })
    },
  } as unknown as PanelApi
  return { api, log }
}

test('store：选中旧 run A → refresh/act 都以 A 为目标；act 返回的 A 详情落到视图，选中不被重置', async () => {
  const snapshots: Record<string, PanelSnapshot> = {
    latest: snapshotBOnlyB(),
    [RUN_A]: snapshotAWithBoth(),
  }
  const { api, log } = makeApi(snapshots, {
    act: async ({ action, runId }) => {
      assert.equal(runId, RUN_A)
      const next = snapshotOf({
        runId: RUN_A,
        planStatus: 'dispatching',
        paused: true,
        tasks: [taskOf('t-a', '任务 A-1', action.type === 'pauseTask' ? 'paused' : 'running')],
        runs: [ongoingOf(RUN_B, T1), ongoingOf(RUN_A, T2)],
      })
      snapshots[RUN_A] = next
      return { data: { snapshot: next, notices: [] } as ActResult }
    },
  })
  const store = createPanelStore(api, { sessionId: SESSION })
  const off = store.subscribe(() => {})
  try {
    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, undefined], '未选中 → 跟随最新（不带 runId）')
    assert.equal(store.getView().snapshot?.runId, RUN_B)

    store.selectRun(RUN_A)
    assert.equal(store.getView().selectedRunId, RUN_A)
    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, RUN_A], '选中后 refresh 拉选中的 A')
    assert.equal(store.getView().snapshot?.runId, RUN_A)
    assert.equal(store.getView().selectedRunId, RUN_A)

    const result = await store.act({ type: 'pauseTask', taskId: 't-a' })
    assert.equal('error' in result, false)
    assert.deepEqual(log.act.at(-1), [SESSION, { type: 'pauseTask', taskId: 't-a' }, RUN_A], 'run 级动作带 A 的 runId')
    assert.equal(store.getView().snapshot?.runId, RUN_A, 'act 成功后视图仍是选中的 A（不是最新快照 B）')
    assert.equal(store.getView().snapshot?.paused, true, '详情来自选中 run 自身')
    assert.equal(
      (store.getView().snapshot?.tasks as PlanTask[])[0]?.status,
      'paused',
      'act 成功后落到 A 的详情刷新结果',
    )
    assert.equal(store.getView().selectedRunId, RUN_A)

    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, RUN_A], 'act 之后下一拍轮询继续拉选中的 A')
    assert.equal(store.getView().snapshot?.runId, RUN_A)
  } finally {
    off()
  }
})

test('store：会话级动作（toggle 等）不带 runId —— 即使选中了旧 run 或调用方显式传了 runId', async () => {
  const snapshots: Record<string, PanelSnapshot> = { latest: snapshotBOnlyB(), [RUN_A]: snapshotAWithBoth() }
  const { api, log } = makeApi(snapshots)
  const store = createPanelStore(api, { sessionId: SESSION })
  const off = store.subscribe(() => {})
  try {
    store.selectRun(RUN_A)
    await store.refresh()
    await store.act({ type: 'toggle', enabled: false })
    assert.deepEqual(log.act.at(-1), [SESSION, { type: 'toggle', enabled: false }, undefined], 'toggle 不带 runId')
    await store.act({ type: 'saveSettings', settings: {} } as PanelAction, RUN_A)
    assert.equal(log.act.at(-1)?.[2], undefined, '会话级动作显式传 runId 也被忽略')
  } finally {
    off()
  }
})

test('store：再点当前选中的卡（或 selectRun(null)）→ 回到跟随最新，下一次 refresh 不带 runId', async () => {
  const snapshots: Record<string, PanelSnapshot> = { latest: snapshotBOnlyB(), [RUN_A]: snapshotAWithBoth() }
  const { api, log } = makeApi(snapshots)
  const store = createPanelStore(api, { sessionId: SESSION })
  const off = store.subscribe(() => {})
  try {
    store.selectRun(RUN_A)
    await store.refresh()
    assert.equal(store.getView().snapshot?.runId, RUN_A)

    store.selectRun(RUN_A)
    assert.equal(store.getView().selectedRunId, null, '再点当前卡 = 取消选中')
    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, undefined])
    assert.equal(store.getView().snapshot?.runId, RUN_B)

    store.selectRun(RUN_A)
    await store.refresh()
    assert.equal(store.getView().selectedRunId, RUN_A)
    store.selectRun(null)
    assert.equal(store.getView().selectedRunId, null)
    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, undefined])
    assert.equal(store.getView().snapshot?.runId, RUN_B)
  } finally {
    off()
  }
})

test('store：r77 回落保留 —— 选中的 A 从顶部候选消失（已结束，只剩 B 进行中）→ 清掉选中、快照回 B', async () => {
  const aFinishedSnapshot = snapshotOf({
    runId: RUN_A,
    planStatus: 'terminated',
    tasks: [taskOf('t-a', '任务 A-1', 'done')],
    runs: [ongoingOf(RUN_B, T1), finishedOf(RUN_A, T2, T3)],
  })
  const snapshots: Record<string, PanelSnapshot> = { latest: snapshotBOnlyB(), [RUN_A]: aFinishedSnapshot }
  const { api, log } = makeApi(snapshots)
  const store = createPanelStore(api, { sessionId: SESSION })
  const off = store.subscribe(() => {})
  try {
    store.selectRun(RUN_A)
    await store.refresh()
    assert.equal(store.getView().selectedRunId, null, 'A 已不在顶部候选 → 清掉选中回落默认项 B')
    await store.refresh()
    assert.deepEqual(log.snapshot.at(-1), [SESSION, undefined], '回落之后轮询跟随最新，不再带 runId')
    assert.equal(store.getView().snapshot?.runId, RUN_B)
  } finally {
    off()
  }
})

test('store：防倒灌 —— 旧 run A 的动作响应迟到时，不覆盖已切到的 B 视图', async () => {
  const snapshots: Record<string, PanelSnapshot> = {
    latest: snapshotBOnlyB(),
    [RUN_A]: snapshotAWithBoth(),
    [RUN_B]: snapshotBOnlyB(),
  }
  const gate = deferred<{ data?: ActResult; error?: string }>()
  const { api } = makeApi(snapshots, { act: () => gate.promise })
  const store = createPanelStore(api, { sessionId: SESSION })
  const off = store.subscribe(() => {})
  try {
    store.selectRun(RUN_A)
    await store.refresh()
    assert.equal(store.getView().snapshot?.runId, RUN_A)

    const acting = store.act({ type: 'pause', runId: RUN_A } as PanelAction)
    // 动作在飞的同一刻，用户切到 B
    store.selectRun(RUN_B)
    await store.refresh()
    assert.equal(store.getView().snapshot?.runId, RUN_B)
    assert.equal(store.getView().selectedRunId, RUN_B)

    gate.resolve({
      data: {
        snapshot: snapshotOf({
          runId: RUN_A,
          paused: true,
          tasks: [taskOf('t-a', '任务 A-1', 'paused')],
          runs: [ongoingOf(RUN_B, T1), ongoingOf(RUN_A, T2)],
        }),
        notices: [],
      } as ActResult,
    })
    await acting
    assert.equal(store.getView().snapshot?.runId, RUN_B, '迟到的 A 响应不得覆盖 B')
    assert.equal(store.getView().selectedRunId, RUN_B)
    assert.equal(store.getView().snapshot?.paused, undefined, 'A 的 paused 字段不得倒灌进 B')
  } finally {
    off()
  }
})

/* ───────────────────── 3. TasksTab：顶部选中旧 run 可操作 vs 历史只读 ───────────────────── */

interface ElementLike {
  type: unknown
  props: Record<string, unknown>
}

function elementsOf(node: unknown, out: ElementLike[] = []): ElementLike[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, out)
    return out
  }
  if (node === null || typeof node !== 'object') return out
  const el = node as ElementLike
  if (!('type' in el) || !('props' in el)) return out
  out.push(el)
  elementsOf(el.props.children, out)
  return out
}

function single<T>(items: T[]): T {
  assert.equal(items.length, 1, `期望恰好 1 个元素，实际 ${items.length}`)
  return items[0]
}

const MAX_RENDERS = 30

interface HookSlot {
  kind: string
  deps?: readonly unknown[]
  value?: unknown
  state?: unknown
  current?: unknown
  cleanup?: unknown
}

interface HookRuntime {
  useMemo<T>(fn: () => T, deps?: readonly unknown[]): T
  useCallback<T>(fn: T, deps?: readonly unknown[]): T
  useRef<T>(initial: T): { current: T }
  useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void]
  useEffect(create: () => void | (() => void), deps?: readonly unknown[]): void
}

function sameDeps(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (prev === undefined || next === undefined) return false
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return false
  return true
}

function makeHookRuntime(schedule: () => void): HookRuntime & { begin(): void; commit(): void } {
  let slots: HookSlot[] = []
  let index = 0
  let pendingEffects: Array<{ slot: HookSlot; create: () => void | (() => void); deps?: readonly unknown[] }> = []

  const runtime: HookRuntime & { begin(): void; commit(): void } = {
    begin() {
      index = 0
      pendingEffects = []
    },
    commit() {
      for (const effect of pendingEffects) {
        effect.slot.deps = effect.deps
        const cleanup = effect.slot.cleanup
        if (typeof cleanup === 'function') cleanup()
        effect.slot.cleanup = effect.create()
      }
    },
    useMemo<T>(fn: () => T, deps?: readonly unknown[]): T {
      const i = index
      index += 1
      const existing = slots[i]
      if (existing !== undefined && existing.kind === 'memo' && sameDeps(existing.deps, deps)) {
        return existing.value as T
      }
      const value = fn()
      slots[i] = { kind: 'memo', value, deps }
      return value
    },
    useCallback<T>(fn: T, deps?: readonly unknown[]): T {
      return runtime.useMemo(() => fn, deps)
    },
    useRef<T>(initial: T): { current: T } {
      const i = index
      index += 1
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'ref') {
        slot = { kind: 'ref', current: initial }
        slots[i] = slot
      }
      return slot as unknown as { current: T }
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const i = index
      index += 1
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'state') {
        const value = typeof initial === 'function' ? (initial as () => T)() : initial
        slot = { kind: 'state', state: value }
        slots[i] = slot
      }
      const self = slot
      const set = (next: T | ((prev: T) => T)): void => {
        const value = typeof next === 'function' ? (next as (prev: T) => T)(self.state as T) : next
        if (Object.is(value, self.state)) return
        self.state = value
        schedule()
      }
      return [slot.state as T, set]
    },
    useEffect(create: () => void | (() => void), deps?: readonly unknown[]): void {
      const i = index
      index += 1
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'effect') {
        slot = { kind: 'effect' }
        slots[i] = slot
      }
      if (slot.deps !== undefined && deps !== undefined && sameDeps(slot.deps, deps)) return
      pendingEffects.push({ slot, create, deps })
    },
  }
  return runtime
}

interface TasksTabHarness {
  log: { act: Array<[unknown, unknown]>; openRun: string[]; closeRun: number; selectRun: Array<string | null>; refresh: number }
  store: { snapshot: PanelSnapshot | undefined; detail: RunDetailView | null; detailRunId: string | null; libraryError: string | null }
  setSnapshot(next: PanelSnapshot): void
  mount(): void
  find(type: string): ElementLike[]
  hooks: HookRuntime
}

let activeHarness: TasksTabHarness | null = null
function requireActive(): TasksTabHarness {
  assert.ok(activeHarness, 'r79 测试夹具：没有挂载中的 TasksTab harness')
  return activeHarness
}

function createTasksTabHarness(initial: {
  snapshot: PanelSnapshot | undefined
  detail: RunDetailView | null
  detailRunId: string | null
  libraryError: string | null
}): TasksTabHarness {
  const store = { ...initial }
  const log = {
    act: [] as Array<[unknown, unknown]>,
    openRun: [] as string[],
    closeRun: 0,
    selectRun: [] as Array<string | null>,
    refresh: 0,
  }
  let tree: unknown = null
  let dirty = false
  let draining = false
  let renderCount = 0

  function schedule(): void {
    dirty = true
    if (!draining) drain()
  }

  const hooks = makeHookRuntime(schedule)

  function propsFor(): TabProps {
    return {
      sessionId: SESSION,
      snapshot: store.snapshot,
      act: (action: PanelAction, runId?: string) => {
        log.act.push([action, runId])
        return Promise.resolve(undefined)
      },
      selectedRunId: null,
      selectRun: (runId: string | null) => {
        log.selectRun.push(runId)
      },
      refresh: () => {
        log.refresh += 1
        return Promise.resolve()
      },
      readMemory: (() => Promise.resolve({ data: null, error: null })) as unknown as TabProps['readMemory'],
      loadLibrary: () => Promise.resolve(),
      openRun: (runId: string) => {
        log.openRun.push(runId)
        return Promise.resolve()
      },
      closeRun: () => {
        log.closeRun += 1
        store.detail = null
        store.detailRunId = null
        schedule()
      },
      library: null,
      libraryError: store.libraryError,
      detail: store.detail,
      detailRunId: store.detailRunId,
      paused: false,
      pauseBusy: false,
      onTogglePause: () => {},
    } as unknown as TabProps
  }

  function doRender(): void {
    renderCount += 1
    if (renderCount > MAX_RENDERS) {
      throw new Error(`r79 测试夹具：渲染次数超过 ${MAX_RENDERS}，疑似 effect 死循环`)
    }
    hooks.begin()
    tree = TasksTabComponent(propsFor())
    hooks.commit()
  }

  function drain(): void {
    if (draining) return
    draining = true
    try {
      while (dirty) {
        dirty = false
        doRender()
      }
    } finally {
      draining = false
    }
  }

  const harness: TasksTabHarness = {
    log,
    store,
    hooks,
    setSnapshot(next: PanelSnapshot) {
      store.snapshot = next
      schedule()
    },
    mount() {
      activeHarness = harness
      dirty = true
      drain()
    },
    find(type: string) {
      return elementsOf(tree).filter((el) => typeof el.type === 'string' && el.type === type)
    },
  }
  return harness
}

/* 模块级注入的 react 代理：hooks 一律委托给当前挂载的 harness。 */
const reactShim = {
  createElement: reactCjs.createElement,
  Fragment: reactCjs.Fragment,
  useMemo: <T,>(fn: () => T, deps?: readonly unknown[]) => requireActive().hooks.useMemo(fn, deps),
  useCallback: <T,>(fn: T, deps?: readonly unknown[]) => requireActive().hooks.useCallback(fn, deps),
  useRef: <T,>(initial: T) => requireActive().hooks.useRef(initial),
  useState: <T,>(initial: T | (() => T)) => requireActive().hooks.useState(initial),
  useEffect: (create: () => void | (() => void), deps?: readonly unknown[]) =>
    requireActive().hooks.useEffect(create, deps),
}

const CHILD_STUBS: Record<string, Record<string, string>> = {
  '../views/RunHeader.tsx': { RunHeader: 'r79-stub-run-header' },
  '../views/RunSwitcher.tsx': { RunSwitcher: 'r79-stub-run-switcher' },
  '../views/RunCloseAction.tsx': { RunCloseAction: 'r79-stub-run-close-action' },
  '../views/RoleCard.tsx': { RoleGrid: 'r79-stub-role-grid' },
  '../views/TaskOverview.tsx': { TaskOverview: 'r79-stub-task-overview' },
  '../views/FlowCanvas.tsx': { FlowCanvas: 'r79-stub-flow-canvas' },
  '../views/RunDetails.tsx': { RunDetails: 'r79-stub-run-details' },
  '../views/EmptyState.tsx': { EmptyState: 'r79-stub-empty-state' },
}

function loadTasksTabComponent(): (props: TabProps) => unknown {
  const filename = join(ROOT, 'src/client/tabs/TasksTab.tsx')
  const source = readFileSync(filename, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  })
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  const localRequire = (request: string): unknown => {
    if (request === 'react') return reactShim
    if (request === '../nav.ts') return nav
    if (request === '../viewmodel.ts') return viewmodel
    if (request === '../member-nav.ts') return memberNav
    if (request === './rows.ts') {
      return {
        useTabScroll: () => ({ ref: { current: null }, onScroll: () => {}, scrollTo: () => {} }),
        useExpandedTask: () => [null, () => {}, () => {}],
        scrollToTaskRow: () => {},
      }
    }
    const stubs = CHILD_STUBS[request]
    if (stubs !== undefined) return stubs
    throw new Error(`r79 测试夹具：TasksTab 出现了未预期的依赖 ${request}`)
  }
  const run = new Function('require', 'module', 'exports', outputText) as (
    req: (request: string) => unknown,
    mod: { exports: Record<string, unknown> },
    exp: Record<string, unknown>,
  ) => void
  run(localRequire, moduleShim, moduleShim.exports)
  const component = moduleShim.exports.TasksTab
  assert.equal(typeof component, 'function', 'TasksTab.tsx 应导出 TasksTab 组件')
  return component as (props: TabProps) => unknown
}

const TasksTabComponent = loadTasksTabComponent()

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

test('TasksTab：顶部选中的旧 run A（非当前快照 run、非资料库 drill-in）→ onTaskAction / onTogglePause 可用，动作带 A 的 runId', async () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotAWithBoth(),
    detail: null,
    detailRunId: null,
    libraryError: null,
  })
  harness.mount()

  assert.deepEqual(harness.log.openRun, [], '顶部选中不触发资料库 openRun')
  const switcher = single(harness.find('r79-stub-run-switcher'))
  assert.equal((switcher.props.view as { selectedRunId: string }).selectedRunId, RUN_A, '顶部选中 A')

  const header = single(harness.find('r79-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_A, '展示的是 A 的详情')
  assert.equal(typeof header.props.onTogglePause, 'function', 'A 是顶部选中的活跃 run → 可暂停团队')
  assert.equal(header.props.paused, false, 'paused 来自选中 run 的快照详情自身（A 未带 paused → false）')

  const overview = single(harness.find('r79-stub-task-overview'))
  assert.equal(typeof overview.props.onTaskAction, 'function', 'A 的任务卡可操作')
  const onTaskAction = overview.props.onTaskAction as (action: unknown) => void
  const action = { type: 'pauseTask', taskId: 't-a' }
  onTaskAction(action)
  await flush()
  assert.deepEqual(harness.log.act, [[action, RUN_A]], 'onTaskAction 把 A 的 runId 交给 act')

  const onTogglePause = header.props.onTogglePause as () => void
  onTogglePause()
  assert.equal(harness.log.act.length, 1)
})

test('TasksTab：historyDrillIn（资料库打开的历史 run）仍只读 —— 无 onTaskAction / onTogglePause，paused 不借用快照', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotBOnlyB(),
    detail: detailOf(RUN_HIST, ['任务 HIST-1'], 'terminated'),
    detailRunId: RUN_HIST,
    libraryError: null,
  })
  harness.mount()

  assert.deepEqual(harness.log.openRun, [], 'drill-in 已打开历史详情，不再重复 openRun')
  const header = single(harness.find('r79-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_HIST, '显示的是 drill-in 的历史 run')
  assert.equal(header.props.paused, false, '历史 run 的暂停态来自历史详情自身，不借用快照')
  assert.equal(header.props.onTogglePause, undefined, 'historyDrillIn 不提供团队暂停入口')
  const overview = single(harness.find('r79-stub-task-overview'))
  assert.equal(overview.props.onTaskAction, undefined, 'historyDrillIn 的任务卡只读')
  const flow = single(harness.find('r79-stub-flow-canvas'))
  assert.equal(typeof flow.props.onSelectTask, 'function', '只读详情仍可查看任务流程')
})

test('TasksTab：closedRun（顶部选中的 run 已关闭）→ 任务动作入口仍在（宿主裁决），但不显示团队暂停/继续', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotOf({
      runId: RUN_A,
      planStatus: 'terminated',
      tasks: [taskOf('t-a', '任务 A-1', 'done')],
      runs: [finishedOf(RUN_A, T2, T3)],
    }),
    detail: null,
    detailRunId: null,
    libraryError: null,
  })
  harness.mount()

  const header = single(harness.find('r79-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_A)
  assert.equal(header.props.onTogglePause, undefined, 'closedRun 不显示团队暂停入口')
  assert.equal(header.props.paused, false)
  const overview = single(harness.find('r79-stub-task-overview'))
  assert.equal(typeof overview.props.onTaskAction, 'function', '已关闭 run 的任务动作不在此处静默攫夺，交给宿主裁决')
})

/* ───────────────────── 4. Panel：runId 上送与 pauseBusy 来源（源码契约） ───────────────────── */

const panelSource = readFileSync(join(ROOT, 'src/client/Panel.tsx'), 'utf8')

test('Panel：暂停/继续以选中 run 的 runId 发送，pauseBusy/paused 来自选中 run 自身', () => {
  assert.match(panelSource, /const targetRunId = snapshot\?\.runId/, 'togglePause 的目标 run 是选中 run 的快照 runId')
  assert.match(
    panelSource,
    /actFeedback\(\s*act,\s*\{ type: paused \? 'resumeTeam' : 'pause' \} as ClientAction,\s*targetRunId,/,
    '暂停/继续把 targetRunId 交给 actFeedback → act',
  )
  assert.match(panelSource, /pauseBusyRunId !== null && snapshot\?\.runId === pauseBusyRunId/, 'pauseBusy 按选中 run 自身判定')
})

test('Panel：确认弹窗的确认/拒绝把 pendingConfirmation 所属 runId 交给 act', () => {
  assert.match(
    panelSource,
    /actFeedback\(\s*act,\s*\{ type: action, pendingId \} as PanelAction as ClientAction,\s*snapshot\?\.pendingConfirmation\?\.runId,/,
    '确认/拒绝带上待确认动作所属 runId',
  )
})

test('Panel：tabProps 把 ClientAct（含 runId 参数）与选中 run 选择器交给各页签', () => {
  assert.match(panelSource, /const act = view\.act as ClientAct/, 'Panel 使用带 runId 的 ClientAct')
  assert.match(panelSource, /selectedRunId: view\.selectedRunId,/, 'tabProps 传 store 选中的 runId')
  assert.match(panelSource, /selectRun: view\.selectRun,/, 'tabProps 传 selectRun（顶部选卡走 store 选中，不 openRun）')
})
