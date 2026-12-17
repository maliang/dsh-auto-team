/**
 * r77 x1 回归：顶部 run 卡回落选中 + 任务页内容跟随有效选中。
 *
 * 缺陷：当选中 / 默认的 run A 先完成、顶部候选只剩 B 时
 *   ① `activeRunRowsOf` 仍把 A 当 selectedRunId（不在 rows 里），没有任何一行被选中；
 *   ② `TasksTab` 下方内容仍取 `detailRunId=null` 的快照（=A）或旧 `detailRunId`（=A）。
 *
 * 本文件锁四件事：
 *   1. 有效选中回落顺序：storeSelected（在 rows 内）→ currentRunId（在 rows 内）→ rows[0]，
 *      rows[].selected 与 selectedRunId 一致；rows 之外的 id 永远不会被当作选中。
 *   2. TasksTab 让内容跟随有效选中：有效项 ≠ snapshot.runId 时走既有 `props.openRun`，
 *      加载中 / 失败显示既有加载 / 错误态，绝不显示 A 的详情。
 *   3. 不能打断历史页显式打开的历史 run 详情（不在顶部 rows 且不是刚从顶部候选消失的项）。
 *   4. detail 加载失败后保持选中，轮询 / 重渲染不反复 openRun（无 effect 死循环）。
 *
 * TasksTab 用真实的源文件（typescript.transpileModule 就地编译）渲染，配一个
 * 迷你 hooks 运行时（useState / useRef / useMemo / useEffect / useCallback），
 * 子组件用字符串桩以便读 props；`nav.ts` / `viewmodel.ts` 用真实实现。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  PanelSnapshot,
  PlanStatus,
  PlanTask,
  LibraryView,
  Result,
  RunDetailView,
  RunSummary,
  TaskStatus,
} from '../src/shared/types.ts'
import type { TabProps } from '../src/client/Panel.tsx'
import type { PanelApi } from '../src/client/api.ts'
import { createPanelStore } from '../src/client/state.ts'
import * as nav from '../src/client/nav.ts'
import * as viewmodel from '../src/client/viewmodel.ts'
import * as memberNav from '../src/client/member-nav.ts'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)
const ts = require('typescript') as typeof import('typescript')
const reactCjs = require('react') as unknown as {
  createElement: (...args: unknown[]) => unknown
  Fragment: unknown
}

/* ───────────────────────────── 夹具 ───────────────────────────── */

const T1 = Date.parse('2026-12-17T09:00:00+08:00')
const T2 = T1 + 60_000
const T3 = T2 + 60_000

const RUN_CUR = 'run-cur'
const RUN_A = 'run-a'
const RUN_B = 'run-b'
const RUN_C = 'run-c'
const RUN_D = 'run-d'
const RUN_HIST = 'run-hist'

function taskOf(id: string, title: string, status: TaskStatus): PlanTask {
  return {
    id,
    title,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status,
  }
}

function summaryOf(runId: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    runId,
    sessionId: 'sess-1',
    createdAt: T1,
    plannedAt: T1,
    status: 'dispatching',
    tasks: 1,
    done: 0,
    ongoing: 1,
    ...overrides,
  }
}

/** 有进行中任务的 run（会出现在顶部候选里）。 */
function ongoingOf(runId: string, plannedAt: number): RunSummary {
  return summaryOf(runId, { plannedAt, ongoing: 1, tasks: 2, done: 0, status: 'dispatching' })
}

/** 已结束的 run（不再出现在顶部候选里）。 */
function finishedOf(runId: string, plannedAt: number, finishedAt = plannedAt + 30_000): RunSummary {
  return summaryOf(runId, {
    plannedAt,
    ongoing: 0,
    tasks: 1,
    done: 1,
    status: 'terminated',
    finishedAt,
  })
}

function snapshotOf(overrides: Record<string, unknown> = {}): PanelSnapshot {
  return {
    enabled: true,
    runId: RUN_CUR,
    planStatus: 'terminated',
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

/** 当前 run=CUR（已结束）；顶部候选含 A、B，A 更新时间更晚 → 排第一。 */
function snapshotCurWithBoth(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_CUR,
    runs: [finishedOf(RUN_CUR, T1), ongoingOf(RUN_A, T2), ongoingOf(RUN_B, T1)],
  })
}

/** 当前 run=CUR；A 先完成 → 顶部只剩 B。 */
function snapshotCurOnlyB(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_CUR,
    runs: [
      finishedOf(RUN_CUR, T1),
      finishedOf(RUN_A, T2, T3),
      ongoingOf(RUN_B, T1),
      finishedOf(RUN_HIST, T1, T2),
    ],
  })
}

/** 当前 run = A（刚完成，快照里是 A 的内容）；顶部只剩 B。 */
function snapshotAOnlyB(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_A,
    planStatus: 'terminated',
    tasks: [taskOf('t-a', '任务 A-1', 'done')],
    runs: [
      finishedOf(RUN_A, T1, T3),
      ongoingOf(RUN_B, T1),
      finishedOf(RUN_HIST, T1, T2),
    ],
  })
}

/** r79：顶部选中 = A 且快照也是 A（A 与 B 都在进行中；之后 A 完成只剩 B）。 */
function snapshotAWithBoth(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_A,
    planStatus: 'dispatching',
    tasks: [taskOf('t-a', '任务 A-1', 'running')],
    runs: [ongoingOf(RUN_A, T2), ongoingOf(RUN_B, T1)],
  })
}

/** 当前 run=B（进行中）；顶部候选含 A、B（A 更晚 → 排第一）。 */
function snapshotBWithBoth(): PanelSnapshot {
  return snapshotOf({
    runId: RUN_B,
    planStatus: 'dispatching',
    tasks: [taskOf('t-b', '任务 B-1', 'running')],
    runs: [ongoingOf(RUN_B, T1), ongoingOf(RUN_A, T2)],
  })
}

/** 当前 run=B（进行中）；A 先完成只剩 B。 */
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

/* ───────────────────────── 1. 纯函数：activeRunRowsOf 回落 ───────────────────────── */

test('activeRunRowsOf：选中的 run A 先完成、顶部只剩 B → selectedRunId 回落到 B，selected 标志与之一致', () => {
  const snapshot = snapshotOf({
    runId: RUN_CUR,
    runs: [finishedOf(RUN_A, T2, T3), ongoingOf(RUN_B, T1)],
  })
  const view = nav.activeRunRowsOf({ snapshot, selectedRunId: RUN_A })
  assert.ok(view, '夹具应产出非空投影')
  assert.deepEqual(view.rows.map((row) => row.runId), [RUN_B])
  assert.equal(view.selectedRunId, RUN_B, '不在 rows 里的 storeSelected 必须回落到候选默认项')
  assert.equal(view.rows[0].selected, true)
  assert.equal(view.rows[0].current, false, '当前 run 仍是 CUR，不是 B')
  assert.equal(view.rows.filter((row) => row.selected).length, 1, '同一时刻只能有一行被选中')
})

test('activeRunRowsOf：storeSelected 在 rows 内优先；否则 currentRunId 在 rows 内优先；都不在则 rows[0]', () => {
  const snapshot = snapshotOf({
    runId: RUN_B,
    runs: [ongoingOf(RUN_B, T1), ongoingOf(RUN_C, T3), ongoingOf(RUN_D, T2)],
  })
  const rowIds = [RUN_C, RUN_D, RUN_B] // 按 plannedAt 倒序
  const selectedFlags = (view: { rows: Array<{ selected: boolean }> }): boolean[] =>
    view.rows.map((row) => row.selected)

  // 未指定 storeSelected：currentRunId=B 在候选内 → 选 B（不是 rows[0]=C）
  let view = nav.activeRunRowsOf({ snapshot })
  assert.ok(view)
  assert.deepEqual(view.rows.map((row) => row.runId), rowIds)
  assert.equal(view.selectedRunId, RUN_B)
  assert.deepEqual(selectedFlags(view), [false, false, true])

  // storeSelected 在 rows 内 → 以 storeSelected 为准
  view = nav.activeRunRowsOf({ snapshot, selectedRunId: RUN_D })
  assert.ok(view)
  assert.equal(view.selectedRunId, RUN_D)
  assert.deepEqual(selectedFlags(view), [false, true, false])

  // storeSelected 不在 rows 内、currentRunId 在 rows 内 → currentRunId
  view = nav.activeRunRowsOf({ snapshot, selectedRunId: RUN_A })
  assert.ok(view)
  assert.equal(view.selectedRunId, RUN_B)
  assert.deepEqual(selectedFlags(view), [false, false, true])

  // 两者都不在 rows 内 → rows[0]
  view = nav.activeRunRowsOf({ snapshot: { ...snapshot, runId: RUN_A } })
  assert.ok(view)
  assert.equal(view.selectedRunId, RUN_C)
  assert.deepEqual(selectedFlags(view), [true, false, false])

  // 没有进行中 run（回落为最新一条）时同样保证选中落在该行
  const idle = snapshotOf({
    runId: RUN_CUR,
    runs: [finishedOf(RUN_A, T2, T3), finishedOf(RUN_B, T1, T2)],
  })
  view = nav.activeRunRowsOf({ snapshot: idle })
  assert.ok(view)
  assert.deepEqual(view.rows.map((row) => row.runId), [RUN_A])
  assert.equal(view.selectedRunId, RUN_A)
  assert.equal(view.rows[0].selected, true)
})

/* ───────────────────── 2. 组件夹具：迷你 hooks 运行时 ───────────────────── */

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

interface PendingOpen {
  resolve: (detail: RunDetailView) => void
  reject: (error: string) => void
}

type QueueOutcome =
  | { kind: 'pending' }
  | { kind: 'success'; detail: RunDetailView }
  | { kind: 'fail'; error: string }

interface TasksTabHarness {
  /** 当前这次挂载的 hooks 运行时（供注入 react 的代理调用）。 */
  hooks: HookRuntime
  log: { openRun: string[]; closeRun: number; selectRun: Array<string | null>; refresh: number; renders: number }
  store: {
    snapshot: PanelSnapshot | undefined
    detail: RunDetailView | null
    detailRunId: string | null
    libraryError: string | null
  }
  queueOutcomes(...outcomes: QueueOutcome[]): void
  pendingCount(): number
  resolvePending(index: number, detail: RunDetailView): void
  rejectPending(index: number, error: string): void
  setSnapshot(next: PanelSnapshot): void
  mount(): void
  tree(): unknown
  find(type: string): ElementLike[]
}

let activeHarness: TasksTabHarness | null = null

function sameDeps(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (prev === undefined || next === undefined) return false
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return false
  return true
}

function makeHookRuntime(
  schedule: () => void,
): HookRuntime & {
  begin(): void
  commit(): Array<() => void>
  bumpRenderCount(): void
  cleanupAll(): void
} {
  let slots: HookSlot[] = []
  let index = 0
  let pendingEffects: Array<{ slot: HookSlot; create: () => void | (() => void); deps?: readonly unknown[] }> = []

  const runtime: HookRuntime & {
    begin(): void
    commit(): Array<() => void>
    bumpRenderCount(): void
    cleanupAll(): void
  } = {
    begin() {
      index = 0
      pendingEffects = []
    },
    commit() {
      const created: Array<() => void> = []
      for (const effect of pendingEffects) {
        effect.slot.deps = effect.deps
        const cleanup = effect.slot.cleanup
        if (typeof cleanup === 'function') cleanup()
        const nextCleanup = effect.create()
        effect.slot.cleanup = nextCleanup
        if (typeof nextCleanup === 'function') created.push(nextCleanup)
      }
      return created
    },
    bumpRenderCount() {
      /* 由 harness 的渲染循环计数 */
    },
    cleanupAll() {
      for (const slot of slots) {
        if (typeof slot.cleanup === 'function') slot.cleanup()
        slot.cleanup = undefined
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

function createTasksTabHarness(initial: {
  snapshot: PanelSnapshot | undefined
  detail: RunDetailView | null
  detailRunId: string | null
  libraryError: string | null
}): TasksTabHarness {
  const store = { ...initial }
  const log = { openRun: [] as string[], closeRun: 0, selectRun: [] as Array<string | null>, refresh: 0, renders: 0 }
  const queue: QueueOutcome[] = []
  const pending: PendingOpen[] = []
  let tree: unknown = null
  let dirty = false
  let draining = false

  function schedule(): void {
    dirty = true
    if (!draining) drain()
  }

  const hooks = makeHookRuntime(schedule)

  function openRun(runId: string): Promise<void> {
    log.openRun.push(runId)
    store.detailRunId = runId
    store.detail = null
    store.libraryError = null
    schedule()
    const outcome = queue.shift() ?? { kind: 'pending' as const }
    if (outcome.kind === 'success') {
      return Promise.resolve().then(() => {
        store.detail = outcome.detail
        store.detailRunId = runId
        store.libraryError = null
        schedule()
      })
    }
    if (outcome.kind === 'fail') {
      return Promise.resolve().then(() => {
        store.libraryError = outcome.error
        store.detail = null
        store.detailRunId = runId
        schedule()
      })
    }
    return new Promise<void>((res) => {
      pending.push({
        resolve: (detail) => {
          store.detail = detail
          store.detailRunId = runId
          store.libraryError = null
          schedule()
          res()
        },
        reject: (error) => {
          store.libraryError = error
          store.detail = null
          store.detailRunId = runId
          schedule()
          res()
        },
      })
    })
  }

  function closeRun(): void {
    log.closeRun += 1
    store.detail = null
    store.detailRunId = null
    schedule()
  }

  function propsFor(): TabProps {
    return {
      sessionId: 'sess-1',
      snapshot: store.snapshot,
      act: () => Promise.resolve(undefined),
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
      openRun,
      closeRun,
      library: null,
      libraryError: store.libraryError,
      detail: store.detail,
      detailRunId: store.detailRunId,
      paused: false,
      pauseBusy: false,
      onTogglePause: () => {},
    }
  }

  function doRender(): void {
    log.renders += 1
    if (log.renders > MAX_RENDERS) {
      throw new Error(`r77 测试夹具：渲染次数超过 ${MAX_RENDERS}，疑似 effect 死循环`)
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
    hooks,
    log,
    store,
    queueOutcomes(...outcomes: QueueOutcome[]) {
      queue.push(...outcomes)
    },
    pendingCount: () => pending.length,
    resolvePending(index: number, detail: RunDetailView) {
      const entry = pending[index]
      assert.ok(entry, `没有第 ${index} 个待决 openRun`)
      entry.resolve(detail)
    },
    rejectPending(index: number, error: string) {
      const entry = pending[index]
      assert.ok(entry, `没有第 ${index} 个待决 openRun`)
      entry.reject(error)
    },
    setSnapshot(next: PanelSnapshot) {
      store.snapshot = next
      schedule()
    },
    mount() {
      activeHarness = harness
      dirty = true
      drain()
    },
    tree: () => tree,
    find(type: string) {
      return elementsOf(tree).filter(
        (el) => typeof el.type === 'string' && el.type === type,
      )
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

function requireActive(): TasksTabHarness {
  assert.ok(activeHarness, 'r77 测试夹具：没有挂载中的 TasksTab harness')
  return activeHarness
}

/* 子组件一律用字符串桩：渲染树里保留 props，便于断言「屏幕上实际有什么」。 */
const CHILD_STUBS: Record<string, Record<string, string>> = {
  '../views/RunHeader.tsx': { RunHeader: 'r77-stub-run-header' },
  '../views/RunSwitcher.tsx': { RunSwitcher: 'r77-stub-run-switcher' },
  '../views/RunCloseAction.tsx': { RunCloseAction: 'r77-stub-run-close-action' },
  '../views/RoleCard.tsx': { RoleGrid: 'r77-stub-role-grid' },
  '../views/TaskOverview.tsx': { TaskOverview: 'r77-stub-task-overview' },
  '../views/FlowCanvas.tsx': { FlowCanvas: 'r77-stub-flow-canvas' },
  '../views/RunDetails.tsx': { RunDetails: 'r77-stub-run-details' },
  '../views/EmptyState.tsx': { EmptyState: 'r77-stub-empty-state' },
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
    throw new Error(`r77 测试夹具：TasksTab 出现了未预期的依赖 ${request}`)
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

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

/* ───────────────────── 3. TasksTab：内容跟随有效选中 ───────────────────── */

test('r79：detailRunId=null 时 TasksTab 直接展示快照 run 的详情，不再因顶部选择自动 openRun', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotBOnlyB(),
    detail: null,
    detailRunId: null,
    libraryError: null,
  })
  harness.queueOutcomes({ kind: 'pending' })
  harness.mount()

  assert.deepEqual(harness.log.openRun, [], '顶部选中走 selectRun/快照，不触发资料库 openRun')
  const header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_B)
  assert.equal(typeof header.props.onTogglePause, 'function', '顶部选中的 run 可暂停团队')
  const overview = single(harness.find('r77-stub-task-overview'))
  assert.deepEqual(
    (overview.props.tasks as Array<{ title: string }>).map((task) => task.title),
    ['任务 B-1'],
  )
  assert.equal(typeof overview.props.onTaskAction, 'function', '顶部选中的 run 任务可操作')
  assert.equal(harness.find('r77-stub-empty-state').length, 0, '有数据时不显示空/加载态')
  assert.deepEqual(harness.log.openRun, [], '挂载后仍不 openRun')
})

test('r79：顶部有效选中 B ≠ 快照 run A（切卡在途）→ 下方显示加载态，绝不渲染 A 的内容', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotAOnlyB(),
    detail: null,
    detailRunId: null,
    libraryError: null,
  })
  harness.mount()
  assert.deepEqual(harness.log.openRun, [], '顶部选中只走 selectRun，不触发资料库 openRun')
  const switcher = single(harness.find('r77-stub-run-switcher'))
  assert.equal((switcher.props.view as { selectedRunId: string }).selectedRunId, RUN_B, '顶部高亮回落后的 B')
  const loading = single(harness.find('r77-stub-empty-state'))
  assert.equal(loading.props.title, '正在读取历史 run…')
  assert.equal(harness.find('r77-stub-run-header').length, 0, '加载中不得显示旧快照 A 的 run 头')
  assert.deepEqual(harness.find('r77-stub-task-overview'), [], '加载中不得渲染 A 的任务列表')
  assert.ok(!JSON.stringify(harness.tree()).includes('任务 A-1'), '加载中不得出现 A 的内容')

  // 快照切到 B 后 → 渲染 B 的内容
  harness.setSnapshot(snapshotBOnlyB())
  const header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_B)
  assert.equal(harness.find('r77-stub-empty-state').length, 0)
  assert.ok(!JSON.stringify(harness.tree()).includes('任务 A-1'), '切到 B 后也不得出现 A 的内容')
  assert.deepEqual(harness.log.openRun, [], '全程不调用 openRun')
})

test('r79：A 完成只剩 B → 快照切到 B 后内容跟随快照 B，不调用 openRun，并 closeRun 掉旧的资料库选中', () => {
  const detailA = detailOf(RUN_A, ['任务 A-1'])
  const harness = createTasksTabHarness({
    snapshot: snapshotAWithBoth(),
    detail: detailA,
    detailRunId: RUN_A,
    libraryError: null,
  })
  harness.queueOutcomes({ kind: 'pending' })
  harness.mount()
  // 初始：A 在顶部候选里（storeSelected=A），详情就是 A → 不应发起 openRun
  assert.deepEqual(harness.log.openRun, [])
  assert.equal((single(harness.find('r77-stub-run-header')).props.detail as RunDetailView).runId, RUN_A)

  // A 完成：顶部只剩 B（A 刚从顶部候选消失）
  harness.setSnapshot(snapshotBOnlyB())
  assert.deepEqual(harness.log.openRun, [], '顶部选中一律不发 openRun（选中态由 store 维护）')
  assert.equal(harness.log.closeRun, 1, '旧的资料库 detailRunId 不再属于当前快照 run → 关掉')
  const header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_B)
  const overview = single(harness.find('r77-stub-task-overview'))
  assert.deepEqual(
    (overview.props.tasks as Array<{ title: string }>).map((task) => task.title),
    ['任务 B-1'],
  )
  assert.equal(harness.find('r77-stub-empty-state').length, 0)
  assert.ok(!JSON.stringify(harness.tree()).includes('任务 A-1'), '加载完成后也不得出现 A 的内容')
})

test('r79：detailRunId=A 但 A 仍属顶部候选（非历史 drill-in）→ 立即回到快照 B 并 closeRun 掉残留选中', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotBWithBoth(),
    detail: detailOf(RUN_A, ['任务 A-1']),
    detailRunId: RUN_A,
    libraryError: null,
  })
  harness.mount()
  assert.deepEqual(harness.log.openRun, [])
  assert.equal(harness.log.closeRun, 1, 'detailRunId=A 不再属于历史 drill-in（A 还在顶部候选里）→ 清掉')
  assert.equal((single(harness.find('r77-stub-run-header')).props.detail as RunDetailView).runId, RUN_B)

  harness.setSnapshot(snapshotBOnlyB())
  assert.equal(harness.log.closeRun, 1, '再次推送快照不得重复 closeRun')
  assert.deepEqual(harness.log.openRun, [], '有效选中 = snapshot.runId 时不需要 openRun')
  const header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_B)
  const overview = single(harness.find('r77-stub-task-overview'))
  assert.deepEqual(
    (overview.props.tasks as Array<{ title: string }>).map((task) => task.title),
    ['任务 B-1'],
  )
  assert.ok(!JSON.stringify(harness.tree()).includes('任务 A-1'), '不得残留 A 的内容')

  // 再次推送快照不得重复 closeRun
  harness.setSnapshot(snapshotBOnlyB())
  assert.equal(harness.log.closeRun, 1)
})

test('TasksTab：历史页显式打开的历史 run，详情不在顶部 rows 时不被强切到 B', () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotCurOnlyB(),
    detail: detailOf(RUN_HIST, ['任务 HIST-1'], 'terminated'),
    detailRunId: RUN_HIST,
    libraryError: null,
  })
  harness.queueOutcomes({ kind: 'pending' })
  harness.mount()

  assert.deepEqual(harness.log.openRun, [], '历史页显式打开的 run 不在顶部 rows 时不应触发 openRun(B)')
  assert.equal(harness.log.closeRun, 0)
  let header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_HIST)
  // 顶部卡片的有效选中仍按回落规则显示 B（卡片高亮与内容可以不同：内容属于历史 drill-in）
  const switcher = single(harness.find('r77-stub-run-switcher'))
  assert.equal((switcher.props.view as { selectedRunId: string }).selectedRunId, RUN_B)

  // 面板再次推送同一快照（轮询）→ 仍然停留在历史 run，不被切走
  harness.setSnapshot(snapshotCurOnlyB())
  harness.setSnapshot(snapshotCurOnlyB())
  assert.deepEqual(harness.log.openRun, [])
  header = single(harness.find('r77-stub-run-header'))
  assert.equal((header.props.detail as RunDetailView).runId, RUN_HIST)
})

test('r79：历史 drill-in 的 detail 加载失败 → 错误态可读且不自动 openRun；轮询不重发，再点当前历史卡才重试', async () => {
  const harness = createTasksTabHarness({
    snapshot: snapshotBOnlyB(),
    detail: null,
    detailRunId: RUN_HIST,
    libraryError: '项目库不可达：boom',
  })
  harness.mount()
  assert.deepEqual(harness.log.openRun, [], 'TasksTab 不自动 openRun：历史详情由 LibraryPage 的轮询/打开驱动')

  const empty = single(harness.find('r77-stub-empty-state'))
  assert.equal(empty.props.title, '读不到这条历史 run')
  assert.equal(empty.props.hint, '项目库不可达：boom')
  assert.equal(empty.props.next, '返回当前 run 或换一条历史 run')
  assert.equal(harness.find('r77-stub-run-header').length, 0, '失败态不得显示任何 run 的内容')
  assert.deepEqual(harness.log.openRun, [], '失败后不得重发 openRun')

  // 模拟面板轮询：同一份快照重复推送 → 不得反复 openRun，也不得渲染风暴
  const rendersBefore = harness.log.renders
  harness.setSnapshot(snapshotBOnlyB())
  harness.setSnapshot(snapshotBOnlyB())
  harness.setSnapshot(snapshotBOnlyB())
  assert.deepEqual(harness.log.openRun, [], '轮询 / 重渲染不得重复 openRun')
  const renderDelta = harness.log.renders - rendersBefore
  assert.ok(renderDelta <= 20, `轮询不应引发渲染风暴（实际 +${renderDelta} 次）`)
  assert.equal(single(harness.find('r77-stub-empty-state')).props.title, '读不到这条历史 run')

  // 用户再点当前历史卡（仍指 RUN_HIST）→ 走 props.openRun 重试
  harness.queueOutcomes({ kind: 'pending' })
  const onSelect = single(harness.find('r77-stub-run-switcher')).props.onSelect as (runId: string) => void
  onSelect(RUN_HIST)
  assert.deepEqual(harness.log.openRun, [RUN_HIST], '用户显式重试才发起新的 openRun')
  harness.resolvePending(0, detailOf(RUN_HIST, ['任务 HIST-1'], 'terminated'))
  assert.equal((single(harness.find('r77-stub-run-header')).props.detail as RunDetailView).runId, RUN_HIST)

  // 点顶部 run 卡 B → 交给 store（selectRun），不直接 openRun
  const onSelectTop = single(harness.find('r77-stub-run-switcher')).props.onSelect as (runId: string) => void
  onSelectTop(RUN_B)
  assert.deepEqual(harness.log.openRun, [RUN_HIST], '点顶部卡不直接 openRun')
  assert.deepEqual(harness.log.selectRun, [RUN_B], '顶部切卡交给 store 的 selectRun')
  assert.equal(harness.log.refresh, 1, '点当前有效选中的卡会顺带触发一次 refresh')
})

test('state.openRun：切换 / 重试时先清掉上一条 run 的 libraryError（加载态不串旧错误）', async () => {
  const pending: Array<{ promise: Promise<Result<LibraryView>>; resolve: (v: Result<LibraryView>) => void }> = []
  const api = {
    library: () => {
      let resolve: (v: Result<LibraryView>) => void = () => {}
      const promise = new Promise<Result<LibraryView>>((done) => {
        resolve = done
      })
      pending.push({ promise, resolve })
      return promise
    },
  } as unknown as PanelApi
  const store = createPanelStore(api, { sessionId: 's-r77' })

  // ① A 的详情加载失败：错误留在 store 上，详情仍指向 A。
  const first = store.openRun(RUN_A)
  pending[0].resolve({ error: '项目库不可达：boom' })
  await first
  assert.equal(store.getView().libraryError, '项目库不可达：boom')
  assert.equal(store.getView().detailRunId, RUN_A)
  assert.equal(store.getView().detail, null)

  // ② 有效选中回落到 B：发起 openRun(B) 后立刻进入加载态，A 的失败原因不得带过来。
  const second = store.openRun(RUN_B)
  assert.equal(store.getView().detailRunId, RUN_B)
  assert.equal(store.getView().detail, null)
  assert.equal(store.getView().libraryError, null, 'B 的加载态不得显示 A 的旧错误')
  pending[1].resolve({ data: { runs: [], detail: detailOf(RUN_B, ['任务 B-1']) } as unknown as LibraryView })
  await second
  assert.equal(store.getView().detail?.runId, RUN_B)
  assert.equal(store.getView().libraryError, null)

  // ③ 切回失败的 A 重试：先回到加载态（清错误），成功后展示。
  const third = store.openRun(RUN_A)
  assert.equal(store.getView().libraryError, null, '重试同一 run 也先回到加载态')
  pending[2].resolve({ data: { runs: [], detail: detailOf(RUN_A, ['任务 A-1']) } as unknown as LibraryView })
  await third
  assert.equal(store.getView().detail?.runId, RUN_A)
  store.dispose()
})
