/**
 * r77 run 卡回落选中 + 内容跟随 · QA 独立验收（x3）。
 *
 * 独立性：夹具、断言、React 垫片与 hooks 运行时全部自带，不 import 实现方测试
 * `test/r77-run-card-selection.test.ts`，也不复用其它测试文件的 helper。
 *
 * 覆盖（任务卡 ①–⑤）：
 *  - ① activeRunRowsOf：选中 run 完成后回落到候选默认项，rows[].selected 与 selectedRunId 一致；
 *  - ② TasksTab（真实组件源码 + 真实 RunSwitcher，子视图为记录型桩）：A 完成只剩 B 时
 *       顶部高亮 B、下方先加载 B 再渲染 B 的内容，任何一次渲染都不出现 A 的任务标题；
 *  - ③ 历史显式打开的 run 详情（detailRunId=HIST，不在顶部候选）不被强行切换；
 *  - ④ 详情加载失败不循环（openRun 调用次数 / 渲染次数有界）、不把旧 run 的失败原因带进新 run 的加载态；
 *  - ⑤ taskOverviewOf 全量分组与 TaskTable(grouped) 渲染不回归；activeRunRowsOf 原口径
 *       （进行中 >0 才列、全无进行中只列最新一条）不回归。
 *
 * 变异自检（写入 02-qa-report.md）：把 src/client/nav.ts 的有效选中改回
 * `selectedRunId = storeSelected || currentRunId` 后，本文件必须变红。
 *
 * 说明：
 *  - 仓库没有 react-dom，渲染走 module.registerHooks + 自带 React 垫片 + 自带 hooks 运行时；
 *    验证的是组件对真实 props 的渲染产出与状态迁移，不是浏览器挂载。
 *  - 夹具刻意让 snapshot.planStatus 在各次快照间保持 'dispatching'：避免触发 TasksTab 里
 *    与本次验收无关的 3s 派发成功提示定时器，让失败/循环只可能来自被验收的 effect。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

import type {
  PanelSnapshot,
  PlanStatus,
  PlanTask,
  RunSummary,
  RunDetailView,
  TaskDetailView,
  TaskStatus,
} from '../src/shared/types.ts'
import type { PanelApi } from '../src/client/api.ts'
import type { ActiveRunsView, ActiveRunRow } from '../src/client/nav.ts'
import type { PanelView } from '../src/client/state.ts'
import type { TabProps } from '../src/client/Panel.tsx'
import { buildRunDetail, taskOverviewOf, runProgressOf } from '../src/client/viewmodel.ts'
import { activeRunRowsOf } from '../src/client/nav.ts'
import { createPanelStore } from '../src/client/state.ts'

/* ───────────────────────── 独立夹具 ───────────────────────── */

const T0 = 1_780_000_000_000
const CUR = 'run-qa-current'
const A = 'run-qa-a'
const B = 'run-qa-b'
const C = 'run-qa-c'
const HIST = 'run-qa-hist'

function panelSnapshotOf(overrides: Record<string, unknown> = {}): PanelSnapshot {
  return {
    sessionId: 'sess-qa',
    runId: CUR,
    planStatus: 'dispatching',
    plannedAt: T0,
    tasks: [],
    members: [],
    messages: [],
    routeAudits: [],
    roles: [{ id: 'dev', name: '开发' }],
    runs: [],
    ...overrides,
  } as unknown as PanelSnapshot
}

function planTaskOf(id: string, title: string, status: TaskStatus): PlanTask {
  return {
    id,
    title,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    status,
    usage: { source: 'unavailable' },
    duration: { state: 'unavailable', text: '不可得' },
    messageCount: 0,
  } as unknown as PlanTask
}

function detailTaskOf(id: string, title: string, status: TaskStatus): TaskDetailView {
  return {
    id,
    title,
    roleId: 'dev',
    roleName: '开发',
    status,
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    usage: { source: 'unavailable' },
    duration: { state: 'unavailable', text: '不可得' },
    messageCount: 0,
  }
}

function runOf(
  runId: string,
  opts: {
    plannedAt: number
    ongoing?: number
    tasks?: number
    done?: number
    status?: PlanStatus
    active?: boolean
    finishedAt?: number
  },
): RunSummary {
  const summary: Record<string, unknown> = {
    runId,
    sessionId: 'sess-qa',
    createdAt: opts.plannedAt,
    plannedAt: opts.plannedAt,
    tasks: opts.tasks ?? Math.max(1, opts.ongoing ?? 1),
    done: opts.done ?? 0,
    status: opts.status ?? (opts.ongoing !== undefined && opts.ongoing > 0 ? 'dispatching' : 'terminated'),
  }
  if (opts.ongoing !== undefined) summary.ongoing = opts.ongoing
  if (opts.active !== undefined) summary.active = opts.active
  if (opts.finishedAt !== undefined) summary.finishedAt = opts.finishedAt
  return summary as unknown as RunSummary
}

/** 由快照装配一份 run 详情（相当于宿主下发的历史 detail）。 */
function detailFor(runId: string, titles: readonly string[], planStatus: PlanStatus = 'dispatching'): RunDetailView {
  const snapshot = panelSnapshotOf({
    runId,
    planStatus,
    tasks: titles.map((title, index) => planTaskOf(`${runId}-task-${index + 1}`, title, planStatus === 'terminated' ? 'done' : 'running')),
  })
  const detail = buildRunDetail({ snapshot })
  assert.ok(detail !== null, `夹具：${runId} 的 run 详情装配失败`)
  return detail
}

function assertRowInvariant(view: ActiveRunsView): void {
  const selected = view.rows.filter((row) => row.selected)
  assert.equal(selected.length, 1, `rows 必须恰有一条 selected，实际 ${selected.length}`)
  assert.equal(selected[0].runId, view.selectedRunId, 'rows[].selected 必须与 selectedRunId 一致')
  assert.ok(view.rows.some((row) => row.runId === view.selectedRunId), 'selectedRunId 必须落在候选 rows 内（不得是已消失的 run）')
  for (const row of view.rows) {
    assert.equal(row.current, row.runId === view.currentRunId, `row ${row.runId} 的 current 标志异常`)
  }
}

/* ───────────────────────── React 垫片 + hooks 运行时 ───────────────────────── */

const FRAGMENT = Symbol.for('r77qa.fragment')

interface R77Element {
  __r77qa: true
  type: unknown
  props: Record<string, unknown>
  key: unknown
}

interface RenderedElement {
  tag: string
  attrs: Record<string, unknown>
  handlers: Record<string, (...args: unknown[]) => unknown>
  text: string
}

interface Rendered {
  html: string
  text: string
  elements: RenderedElement[]
}

type Setter = (next: unknown) => void

interface HookApi {
  begin(): void
  commit(): void
  useState(initial: unknown): [unknown, Setter]
  useRef(initial: unknown): { current: unknown }
  useMemo(fn: () => unknown, deps?: readonly unknown[]): unknown
  useCallback(fn: unknown, deps?: readonly unknown[]): unknown
  useEffect(create: () => unknown, deps?: readonly unknown[]): void
}

declare global {
  // eslint-disable-next-line no-var
  var __R77QA_HOOKS__: HookApi | undefined
  // eslint-disable-next-line no-var
  var __R77QA_REACT__: { createElement: (...args: unknown[]) => unknown } | undefined
}

const REACT_SHIM_SOURCE = `
const FRAGMENT = Symbol.for('r77qa.fragment')
function rt() {
  const h = globalThis.__R77QA_HOOKS__
  if (!h) throw new Error('r77qa: hooks 运行时未安装')
  return h
}
export const Fragment = FRAGMENT
export function createElement(type, props, ...children) {
  const p = props ? Object.assign({}, props) : {}
  if (children.length === 1) p.children = children[0]
  else if (children.length > 1) p.children = children
  return { __r77qa: true, type: type, props: p, key: p.key === undefined ? null : p.key }
}
export function useState(initial) { return rt().useState(initial) }
export function useRef(initial) { return rt().useRef(initial) }
export function useMemo(fn, deps) { return rt().useMemo(fn, deps) }
export function useCallback(fn, deps) { return rt().useCallback(fn, deps) }
export function useEffect(create, deps) { rt().useEffect(create, deps) }
globalThis.__R77QA_REACT__ = { createElement: createElement }
`

function dataUrlOf(source: string): string {
  return `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`
}

const REACT_SHIM_URL = dataUrlOf(REACT_SHIM_SOURCE)

/** TasksTab 的子视图桩：只把收到的关键 props 转成可断言的文本/属性，不参与任何状态推导。 */
const STUB_SOURCES = {
  RunHeader: `
const R = globalThis.__R77QA_REACT__
export function RunHeader(props) {
  const d = props.detail
  const tasks = d && Array.isArray(d.tasks) ? d.tasks : []
  return R.createElement('div', { 'data-stub': 'run-header', 'data-detail-run-id': d && typeof d.runId === 'string' ? d.runId : '' },
    tasks.map(function (t) { return R.createElement('span', { key: t.id, 'data-detail-task-id': t.id }, String(t.title || '')) }))
}
`,
  RunCloseAction: `export function RunCloseAction() { return null }`,
  RoleCard: `export function RoleGrid() { return null }`,
  TaskOverview: `
const R = globalThis.__R77QA_REACT__
export function TaskOverview(props) {
  const tasks = Array.isArray(props.tasks) ? props.tasks : []
  return R.createElement('div', { 'data-stub': 'task-overview' },
    tasks.map(function (t) { return R.createElement('span', { key: t.id, 'data-overview-task-id': t.id }, String(t.title || '')) }))
}
`,
  FlowCanvas: `export function FlowCanvas() { return null }`,
  RunDetails: `
const R = globalThis.__R77QA_REACT__
export function RunDetails(props) {
  const s = props.snapshot
  return R.createElement('div', { 'data-stub': 'run-details' }, s && typeof s.runId === 'string' ? s.runId : '')
}
`,
  EmptyState: `
const R = globalThis.__R77QA_REACT__
export function EmptyState(props) {
  return R.createElement('div', { 'data-stub': 'empty-state', 'data-title': String(props.title || '') },
    R.createElement('div', { 'data-empty-title': '' }, String(props.title || '')),
    props.hint ? R.createElement('p', { 'data-empty-hint': '' }, String(props.hint)) : null)
}
`,
  rows: `
import * as React from 'react'
export function useTabScroll() {
  const ref = React.useRef(null)
  const onScroll = React.useCallback(function () {}, [])
  return { ref: ref, onScroll: onScroll }
}
export function useExpandedTask() {
  return [undefined, function () {}, function () {}]
}
export function scrollToTaskRow() {}
`,
} as const

type StubKey = keyof typeof STUB_SOURCES

const STUB_URLS: Record<StubKey, string> = {
  RunHeader: dataUrlOf(STUB_SOURCES.RunHeader),
  RunCloseAction: dataUrlOf(STUB_SOURCES.RunCloseAction),
  RoleCard: dataUrlOf(STUB_SOURCES.RoleCard),
  TaskOverview: dataUrlOf(STUB_SOURCES.TaskOverview),
  FlowCanvas: dataUrlOf(STUB_SOURCES.FlowCanvas),
  RunDetails: dataUrlOf(STUB_SOURCES.RunDetails),
  EmptyState: dataUrlOf(STUB_SOURCES.EmptyState),
  rows: dataUrlOf(STUB_SOURCES.rows),
}

const CLIENT_DIR_URL = new URL('../src/client/', import.meta.url).href
const TASKS_TAB_URL = new URL('../src/client/tabs/TasksTab.tsx', import.meta.url).href
const TASK_TABLE_URL = new URL('../src/client/views/TaskTable.tsx', import.meta.url).href

/** 仅替换被 TasksTab 导入的「纯展示子视图」与 rows 状态钩子；nav/viewmodel/shared 全是真实源码。 */
function stubFor(specifier: string, parentURL: string | undefined): string | null {
  if (parentURL === undefined) return null
  const fromTasksTab = parentURL === TASKS_TAB_URL
  const fromTaskTable = parentURL === TASK_TABLE_URL
  if (fromTasksTab && specifier === './rows.ts') return STUB_URLS.rows
  if (fromTasksTab) {
    const map: Record<string, StubKey> = {
      '../views/RunHeader.tsx': 'RunHeader',
      '../views/RunCloseAction.tsx': 'RunCloseAction',
      '../views/RoleCard.tsx': 'RoleCard',
      '../views/TaskOverview.tsx': 'TaskOverview',
      '../views/FlowCanvas.tsx': 'FlowCanvas',
      '../views/RunDetails.tsx': 'RunDetails',
      '../views/EmptyState.tsx': 'EmptyState',
    }
    const key = map[specifier]
    if (key !== undefined) return STUB_URLS[key]
  }
  if (fromTaskTable && specifier === './EmptyState.tsx') return STUB_URLS.EmptyState
  return null
}

// 需要 TS 编译器来转译 .tsx（仓库没有 JSX 运行时，tsconfig 走 classic "react"）。
// 用 createRequire 读本仓库的 typescript，避免依赖测试被外部 cwd 启动。
import { createRequire } from 'node:module'
const requireFromHere = createRequire(import.meta.url)
const ts = requireFromHere('typescript') as typeof import('typescript')

const hooksHandle = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: REACT_SHIM_URL, shortCircuit: true }
    const stub = stubFor(specifier, context.parentURL)
    if (stub !== null) return { url: stub, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx') && url.startsWith(CLIENT_DIR_URL)) {
      const filePath = new URL(url)
      const source = readFileSync(filePath, 'utf8')
      const out = ts.transpileModule(source, {
        fileName: filePath.pathname,
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          inlineSourceMap: false,
        },
      })
      return { format: 'module', source: out.outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

test.after(() => {
  hooksHandle.deregister()
  delete globalThis.__R77QA_HOOKS__
  delete globalThis.__R77QA_REACT__
})

function sameDeps(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

type Slot =
  | { kind: 'state'; value: unknown }
  | { kind: 'ref'; ref: { current: unknown } }
  | { kind: 'memo'; value: unknown; deps?: readonly unknown[] }
  | { kind: 'effect'; deps?: readonly unknown[]; cleanup?: unknown }

/** 自带 hooks 运行时：依赖比较、setState 调度（交给 onAfterSet 决定同步/延后重渲染）、effect 清理。 */
function createHooks(onAfterSet: () => void): HookApi {
  const slots: Slot[] = []
  let cursor = 0
  let pending: Array<{ slot: Extract<Slot, { kind: 'effect' }>; create: () => unknown; deps?: readonly unknown[] }> = []

  const useMemo = (fn: () => unknown, deps?: readonly unknown[]): unknown => {
    const i = cursor++
    const existing = slots[i]
    if (existing !== undefined && existing.kind === 'memo' && sameDeps(existing.deps, deps)) return existing.value
    const value = fn()
    slots[i] = { kind: 'memo', value, deps }
    return value
  }

  return {
    begin() {
      cursor = 0
      pending = []
    },
    commit() {
      const run = pending
      pending = []
      for (const item of run) {
        item.slot.deps = item.deps
        if (typeof item.slot.cleanup === 'function') (item.slot.cleanup as () => void)()
        item.slot.cleanup = undefined
        const out = item.create()
        if (typeof out === 'function') item.slot.cleanup = out
      }
    },
    useState(initial: unknown): [unknown, Setter] {
      const i = cursor++
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'state') {
        const value = typeof initial === 'function' ? (initial as () => unknown)() : initial
        slot = { kind: 'state', value }
        slots[i] = slot
      }
      const stateSlot = slot
      const set: Setter = (next) => {
        const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(stateSlot.value) : next
        if (Object.is(value, stateSlot.value)) return
        stateSlot.value = value
        onAfterSet()
      }
      return [stateSlot.value, set]
    },
    useRef(initial: unknown) {
      const i = cursor++
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'ref') {
        slot = { kind: 'ref', ref: { current: initial } }
        slots[i] = slot
      }
      return slot.ref
    },
    useMemo,
    useCallback(fn: unknown, deps?: readonly unknown[]) {
      return useMemo(() => fn, deps)
    },
    useEffect(create: () => unknown, deps?: readonly unknown[]) {
      const i = cursor++
      let slot = slots[i]
      if (slot === undefined || slot.kind !== 'effect') {
        slot = { kind: 'effect' }
        slots[i] = slot
      }
      if (sameDeps(slot.deps, deps)) return
      pending.push({ slot, create, deps })
    },
  }
}

function isR77Element(node: unknown): node is R77Element {
  return typeof node === 'object' && node !== null && (node as { __r77qa?: unknown }).__r77qa === true
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const VOID_TAGS = new Set(['input', 'br', 'img', 'hr'])

function renderNode(node: unknown, elements: RenderedElement[]): { html: string; text: string } {
  if (node === null || node === undefined || typeof node === 'boolean') return { html: '', text: '' }
  if (Array.isArray(node)) {
    let html = ''
    let text = ''
    for (const child of node) {
      const part = renderNode(child, elements)
      html += part.html
      text += part.text
    }
    return { html, text }
  }
  if (typeof node === 'string' || typeof node === 'number') {
    const s = String(node)
    return { html: escapeHtml(s), text: s }
  }
  if (!isR77Element(node)) return { html: '', text: '' }
  const { type, props } = node
  if (type === FRAGMENT) return renderNode(props.children, elements)
  if (typeof type === 'function') return renderNode((type as (p: Record<string, unknown>) => unknown)(props), elements)
  if (typeof type !== 'string') return { html: '', text: '' }

  const attrs: Record<string, unknown> = {}
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  for (const key of Object.keys(props)) {
    if (key === 'children' || key === 'key' || key === 'ref') continue
    const value = props[key]
    if (typeof value === 'function') {
      handlers[key] = value as (...args: unknown[]) => unknown
      continue
    }
    if (value === undefined || value === null || value === false) continue
    attrs[key === 'className' ? 'class' : key] = value
  }
  const inner = renderNode(props.children, elements)
  const attrHtml = Object.keys(attrs)
    .map((key) => ` ${key}="${escapeHtml(String(attrs[key]))}"`)
    .join('')
  elements.push({ tag: type, attrs, handlers, text: inner.text })
  const html = VOID_TAGS.has(type) ? `<${type}${attrHtml}>` : `<${type}${attrHtml}>${inner.html}</${type}>`
  return { html, text: inner.text }
}

/* ───────────────────────── TasksTab 驾驶器 ───────────────────────── */

interface DriverView {
  snapshot: PanelSnapshot | undefined
  detail: RunDetailView | null
  detailRunId: string | null
  /** r79：顶部 run 卡选中的唯一真值（null = 跟随最新）。历史 drill-in 仍只看 detailRunId。 */
  selectedRunId: string | null
  libraryError: string | null
}

type Outcome =
  | { kind: 'pending' }
  | { kind: 'success'; detail: RunDetailView }
  | { kind: 'fail'; error: string }

interface Driver {
  view: DriverView
  log: { renders: number; openRun: string[]; selectRun: string[]; closeRun: number; markups: string[] }
  markup(): string
  elements(): RenderedElement[]
  find(tag: string, attrs?: Record<string, unknown>): RenderedElement[]
  click(runId: string): boolean
  resolvePending(final: Outcome): void
  setSnapshot(next: PanelSnapshot | undefined): void
  setLibraryError(error: string | null): void
  set(patch: Partial<DriverView>): void
}

const MAX_RENDERS_PER_FLUSH = 50

function createTasksDriver(
  TasksTabComponent: (props: TabProps) => unknown,
  initialView: DriverView,
  outcomes: Outcome[] = [],
): Driver {
  const view: DriverView = { ...initialView }
  const log = { renders: 0, openRun: [] as string[], selectRun: [] as string[], closeRun: 0, markups: [] as string[] }
  const queue: Outcome[] = [...outcomes]
  const pendingResolvers: Array<(final: Outcome) => void> = []
  let dirty = true
  let flushing = false
  let tree: unknown = null
  let rendered: Rendered = { html: '', text: '', elements: [] }

  const hooks = createHooks(notify)

  function notify(): void {
    dirty = true
    if (!flushing) flush()
  }

  // 与 Panel 传入的 store 方法同形：函数身份跨渲染稳定（真实 Panel 里是 store 的方法）。
  function props(): TabProps {
    return {
      sessionId: 'sess-qa',
      snapshot: view.snapshot,
      act: actFn,
      readMemory: readMemoryFn,
      loadLibrary: loadLibraryFn,
      openRun: openRunFn,
      closeRun: closeRunFn,
      selectedRunId: view.selectedRunId,
      selectRun: selectRunFn,
      library: null,
      libraryError: view.libraryError,
      detail: view.detail,
      detailRunId: view.detailRunId,
      paused: false,
      pauseBusy: false,
      onTogglePause: onTogglePauseFn,
    } as unknown as TabProps
  }

  // —— 模拟 store.openRun 的同步语义（src/client/state.ts）：
  //    切到新 run 先清 detail 与 libraryError 并写入 detailRunId，再发请求；同 run 重试先清错误；
  //    成功写 detail/detailRunId；失败只写 libraryError、detail 保持 null。
  function openRun(runId: string): Promise<void> {
    log.openRun.push(runId)
    if (view.detailRunId !== runId) {
      view.detail = null
      view.detailRunId = runId
      view.libraryError = null
    } else if (view.libraryError !== null) {
      view.libraryError = null
    }
    notify()
    const outcome = queue.shift() ?? { kind: 'pending' as const }
    if (outcome.kind === 'pending') {
      // 请求保持「在飞」：加载态可被断言；随后由测试用 resolvePending(...) 交付成功/失败。
      return new Promise<void>((resolve) => {
        pendingResolvers.push((final) => {
          applyOutcome(final)
          resolve()
        })
      })
    }
    return Promise.resolve().then(() => applyOutcome(outcome))
  }
  function applyOutcome(outcome: Outcome): void {
    if (outcome.kind === 'success') {
      view.detail = outcome.detail
      view.detailRunId = outcome.detail.runId
      view.libraryError = null
    } else if (outcome.kind === 'fail') {
      view.libraryError = outcome.error
      view.detail = null
    }
    notify()
  }
  const openRunFn = (runId: string): Promise<void> => openRun(runId)
  function closeRun(): void {
    log.closeRun += 1
    view.detail = null
    view.detailRunId = null
    view.libraryError = null
    notify()
  }
  const closeRunFn = (): void => closeRun()
  // —— 模拟 store.selectRun（src/client/state.ts r79）：selectedRunId 是顶部选中的唯一真值；
  //    再次点击当前有效选中的卡（或传 null）= 回到跟随最新（selectedRunId=null）；
  //    切走历史 drill-in 时先清掉残留 detail/detailRunId/libraryError。
  //    选中后 store 会 schedule(0) 重新拉取该 run 的快照——测试用 setSnapshot(...) 交付这次回包。
  function selectRun(runId: string | null): void {
    log.selectRun.push(runId ?? '<null>')
    const effective = view.selectedRunId ?? view.snapshot?.runId ?? null
    const nextSel: string | null = runId !== null && runId === effective ? null : runId
    view.selectedRunId = nextSel
    if (view.detailRunId !== null) {
      view.detail = null
      view.detailRunId = null
      view.libraryError = null
    }
    notify()
  }
  const selectRunFn = (runId: string | null): void => selectRun(runId)
  const actFn = (): Promise<unknown> => Promise.resolve(undefined)
  const readMemoryFn = (): Promise<unknown> => Promise.resolve({ data: undefined, error: undefined })
  const loadLibraryFn = (): Promise<unknown> => Promise.resolve(undefined)
  const onTogglePauseFn = (): void => {}

  function flush(): void {
    if (flushing) return
    flushing = true
    try {
      let rendersThisFlush = 0
      while (dirty) {
        dirty = false
        rendersThisFlush += 1
        if (rendersThisFlush > MAX_RENDERS_PER_FLUSH) {
          throw new Error(`TasksTab 单次刷新重渲染超过 ${MAX_RENDERS_PER_FLUSH} 次：疑似 effect 死循环`)
        }
        globalThis.__R77QA_HOOKS__ = hooks
        log.renders += 1
        hooks.begin()
        tree = TasksTabComponent(props())
        hooks.commit()
        // 这一轮渲染的产出（记录每次渲染，便于断言中间渲染没有闪出旧 run 内容）。
        const elements: RenderedElement[] = []
        rendered = { ...renderNode(tree, elements), elements }
        log.markups.push(rendered.html)
      }
    } finally {
      flushing = false
    }
  }

  flush()

  return {
    view,
    log,
    markup: () => rendered.html,
    elements: () => rendered.elements,
    find(tag: string, attrs: Record<string, unknown> = {}) {
      return rendered.elements.filter(
        (el) => el.tag === tag && Object.keys(attrs).every((key) => el.attrs[key] === attrs[key]),
      )
    },
    click(runId: string): boolean {
      const card = rendered.elements.find((el) => el.tag === 'button' && el.attrs['data-run-id'] === runId)
      assert.ok(card !== undefined, `找不到 run 卡 button[data-run-id=${runId}]`)
      if (card.attrs.disabled === true) return false
      const onClick = card.handlers.onClick
      assert.equal(typeof onClick, 'function', `run 卡 ${runId} 缺少 onClick`)
      ;(onClick as () => void)()
      return true
    },
    resolvePending(final: Outcome): void {
      const resolve = pendingResolvers.shift()
      assert.ok(resolve !== undefined, '没有在飞的详情请求可交付（openRun 未发生或已解决）')
      resolve(final)
    },
    setSnapshot(next: PanelSnapshot | undefined): void {
      view.snapshot = next
      notify()
    },
    setLibraryError(error: string | null): void {
      view.libraryError = error
      notify()
    },
    set(patch: Partial<DriverView>): void {
      Object.assign(view, patch)
      notify()
    },
  }
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

let tasksTabComponent: ((props: TabProps) => unknown) | null = null
async function tasksTab(): Promise<(props: TabProps) => unknown> {
  if (tasksTabComponent === null) {
    const mod = (await import(TASKS_TAB_URL)) as { TasksTab: (props: TabProps) => unknown }
    assert.equal(typeof mod.TasksTab, 'function', 'TasksTab 应为函数组件')
    tasksTabComponent = mod.TasksTab
  }
  return tasksTabComponent
}

let taskTableComponent: ((props: unknown) => unknown) | null = null
async function taskTable(): Promise<(props: unknown) => unknown> {
  if (taskTableComponent === null) {
    const mod = (await import(TASK_TABLE_URL)) as { TaskTable: (props: unknown) => unknown }
    assert.equal(typeof mod.TaskTable, 'function', 'TaskTable 应为函数组件')
    taskTableComponent = mod.TaskTable
  }
  return taskTableComponent
}

/** TaskTable/TaskRow 的静态渲染：状态钩子返回初值（展开态=收起），不跑 effect。 */
const STATIC_HOOKS: HookApi = {
  begin() {},
  commit() {},
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}],
  useRef: (initial: unknown) => ({ current: initial }),
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
}

function renderStatic(Component: (props: never) => unknown, props: unknown): Rendered {
  const used = (Component as unknown as (p: unknown) => unknown)(props)
  const elements: RenderedElement[] = []
  const out = renderNode(used, elements)
  return { html: out.html, text: out.text, elements }
}

/** 选中高亮的卡：run 卡是真实 RunSwitcher 渲染的 button[data-run-id]。 */
function selectedCardRunIds(driver: Driver): string[] {
  return driver
    .find('button')
    .filter((el) => el.attrs['data-run-id'] !== undefined && el.attrs['data-selected'] === 'true')
    .map((el) => String(el.attrs['data-run-id']))
}

function cardRunIds(driver: Driver): string[] {
  return driver.find('button').filter((el) => el.attrs['data-run-id'] !== undefined).map((el) => String(el.attrs['data-run-id']))
}

/* ───────────────────────── ① activeRunRowsOf ───────────────────────── */

test('① activeRunRowsOf：选中的 A 完成、顶部只剩 B → selectedRunId=B 且 B.selected=true，A 不被塞回 rows', () => {
  const snapshot = panelSnapshotOf({
    runId: A,
    runs: [
      runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, finishedAt: T0 + 900 }),
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0 }),
    ],
  })
  const view = activeRunRowsOf({ snapshot, selectedRunId: A })
  assert.ok(view !== null, '有 runs 时 activeRunRowsOf 应返回视图')
  assert.equal(view.selectedRunId, B, '选中的 A 已不在候选内，应回落到唯一候选 B')
  assert.deepEqual(view.rows.map((row) => row.runId), [B])
  assert.equal(view.rows[0].selected, true)
  assert.equal(view.rows[0].hasOngoing, true)
  assert.equal(view.currentRunId, A)
  assert.equal(view.fallback, false)
  assertRowInvariant(view)
})

test('① activeRunRowsOf：全无进行中时仍只列最新一条，选中/默认项都回落到这条', () => {
  const snapshot = panelSnapshotOf({
    runId: A,
    runs: [
      runOf(A, { ongoing: 0, plannedAt: T0 + 100, finishedAt: T0 + 150 }),
      runOf(B, { ongoing: 0, plannedAt: T0 + 300, finishedAt: T0 + 350 }),
      runOf(C, { ongoing: 0, plannedAt: T0 + 200, finishedAt: T0 + 250 }),
    ],
  })
  const view = activeRunRowsOf({ snapshot, selectedRunId: A })
  assert.ok(view !== null)
  assert.equal(view.fallback, true, '无进行中 run 应走兜底行')
  assert.deepEqual(view.rows.map((row) => row.runId), [B], '兜底只列最新一条（plannedAt 最大）')
  assert.equal(view.selectedRunId, B)
  assert.equal(view.rows[0].selected, true)
  assert.equal(view.rows.length, 1)
  assertRowInvariant(view)

  // 选中本来就是最新那条时也保持原状
  const again = activeRunRowsOf({ snapshot, selectedRunId: B })
  assert.ok(again !== null)
  assert.equal(again.selectedRunId, B)
  assertRowInvariant(again)
})

test('① activeRunRowsOf：选中优先级 = 候选内 store 选中 > 候选内 current > rows[0]，全程满足 rows 不变量', () => {
  const runs = [
    runOf(A, { ongoing: 0, plannedAt: T0 + 100, finishedAt: T0 + 150 }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 300, tasks: 1, done: 0 }),
    runOf(C, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0 }),
  ]

  // (a) store 选中在候选内（且不是 current）→ 尊重 store 选中；进行中候选按时间倒序
  const a = activeRunRowsOf({ snapshot: panelSnapshotOf({ runId: A, runs }), selectedRunId: C })
  assert.ok(a !== null)
  assert.equal(a.selectedRunId, C)
  assert.deepEqual(a.rows.map((row) => row.runId), [B, C])
  assertRowInvariant(a)

  // (b) store 选中已不在候选，但 current 在候选 → 取 current（不是 rows[0]）
  const b = activeRunRowsOf({ snapshot: panelSnapshotOf({ runId: C, runs }), selectedRunId: A })
  assert.ok(b !== null)
  assert.equal(b.selectedRunId, C)
  assert.equal(b.rows[0].runId, B, '候选顺序不受选中回落影响（rows[0] 仍是 B）')
  assertRowInvariant(b)

  // (c) 选中与 current 都不在候选 → rows[0]
  const c = activeRunRowsOf({ snapshot: panelSnapshotOf({ runId: CUR, runs }), selectedRunId: A })
  assert.ok(c !== null)
  assert.equal(c.selectedRunId, B)
  assert.equal(c.rows[0].runId, B)
  assertRowInvariant(c)

  // (d) 没有任何选中（null / ''）→ rows[0]
  for (const none of [null, '', '   ']) {
    const d = activeRunRowsOf({ snapshot: panelSnapshotOf({ runId: CUR, runs }), selectedRunId: none })
    assert.ok(d !== null)
    assert.equal(d.selectedRunId, B)
    assertRowInvariant(d)
  }

  // (e) 无 runs → null（调用方不渲染顶部切换器）
  assert.equal(activeRunRowsOf({ snapshot: panelSnapshotOf({ runs: [] }), selectedRunId: A }), null)
  assert.equal(activeRunRowsOf({ snapshot: null, selectedRunId: A }), null)
})

test('⑤ 顶部任务卡原口径：只有 ongoing>0 的 run 才列（paused 但 ongoing>0 也算）；无进行中只列最新一条', () => {
  const snapshot = panelSnapshotOf({
    runId: 'run-zero',
    runs: [
      runOf('run-zero', { plannedAt: T0 + 300, status: 'dispatching', tasks: 2, done: 2 }), // 显式 ongoing 缺省 → 0
      runOf('run-active-but-done', { plannedAt: T0 + 250, status: 'dispatching', active: true, tasks: 1, done: 1 }), // active 但 done==total → 0
      runOf('run-done', { plannedAt: T0 + 400, ongoing: 0, tasks: 2, done: 2, finishedAt: T0 + 500 }),
      runOf('run-paused', { plannedAt: T0 + 100, ongoing: 1, status: 'paused', tasks: 2, done: 1 }),
    ],
  })
  const view = activeRunRowsOf({ snapshot, selectedRunId: null })
  assert.ok(view !== null)
  assert.deepEqual(view.rows.map((row) => row.runId), ['run-paused'], '只有 ongoing>0 的 run 应出现在顶部')
  assert.equal(view.fallback, false)
  assert.equal(view.selectedRunId, 'run-paused')
  assertRowInvariant(view)

  // 全无进行中 → 只列最新一条（含显式 ongoing=0 与 active 但已完成的）
  const noOngoing = panelSnapshotOf({
    runId: 'run-zero',
    runs: [
      runOf('run-zero', { plannedAt: T0 + 300, status: 'dispatching', tasks: 2, done: 2, finishedAt: T0 + 900 }),
      runOf('run-active-but-done', { plannedAt: T0 + 250, status: 'dispatching', active: true, tasks: 1, done: 1, finishedAt: T0 + 800 }),
    ],
  })
  const fallback = activeRunRowsOf({ snapshot: noOngoing, selectedRunId: 'run-paused' })
  assert.ok(fallback !== null)
  assert.equal(fallback.fallback, true)
  assert.deepEqual(fallback.rows.map((row) => row.runId), ['run-zero'])
  assert.equal(fallback.selectedRunId, 'run-zero')
  assertRowInvariant(fallback)
})

/* ───────────────────────── ② TasksTab 内容跟随 ───────────────────────── */

test('② TasksTab：当页 snapshot.runId=A，A 完成只剩 B → 顶部高亮 B、先加载 B 再渲染 B 内容，全程不出现 A 的任务', async () => {
  const TasksTab = await tasksTab()

  const runsBefore = [
    runOf(A, { ongoing: 1, plannedAt: T0 + 100, tasks: 2, done: 1, status: 'dispatching' }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  const runsAfter = [
    runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  const snapshotA = panelSnapshotOf({
    runId: A,
    planStatus: 'dispatching',
    tasks: [planTaskOf('a1', 'A-任务甲', 'done'), planTaskOf('a2', 'A-任务乙', 'running')],
    runs: runsBefore,
  })
  const snapshotAFinished = panelSnapshotOf({
    runId: A,
    planStatus: 'dispatching', // 夹具：保持派发态避免触发无关的 3s 提示定时器（见文件头）
    tasks: [planTaskOf('a1', 'A-任务甲', 'done'), planTaskOf('a2', 'A-任务乙', 'done')],
    runs: runsAfter,
  })
  const snapshotB = panelSnapshotOf({
    runId: B,
    planStatus: 'dispatching',
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: runsAfter,
  })

  // r79：selectedRunId=null 表示「跟随最新」→ 初始有效选中 = 快照 run A
  const driver = createTasksDriver(TasksTab, {
    snapshot: snapshotA,
    detail: null,
    detailRunId: null,
    selectedRunId: null,
    libraryError: null,
  })

  // 初始：A 还是候选，当前 run=A 的详情照常显示
  assert.deepEqual(cardRunIds(driver), [B, A], '进行中候选按 plannedAt 倒序（B 最新）')
  assert.deepEqual(selectedCardRunIds(driver), [A])
  assert.ok(driver.markup().includes('A-任务甲'), '初始应显示当前 run A 的内容')
  assert.deepEqual(driver.log.openRun, [], '顶部卡选中不走项目库 openRun')

  // A 完成 → 候选只剩 B → 有效选中回落 B；但快照仍是 A 的数据 → 下方必须是加载态
  const markupsBefore = driver.log.markups.length
  driver.setSnapshot(snapshotAFinished)
  await settle()

  // 顶部高亮 B；下方进入 B 的加载态；A 的任务不出现在任何一帧里
  assert.deepEqual(cardRunIds(driver), [B], 'A 完成后顶部只应剩 B')
  assert.deepEqual(selectedCardRunIds(driver), [B], '顶部高亮必须跟随有效选中回落到 B')
  assert.ok(driver.markup().includes('正在读取历史 run'), `有效选中 B 而快照还是 A 时应显示加载态，实际：${driver.markup().slice(0, 300)}`)
  assert.ok(!driver.markup().includes('A-任务甲'), '加载态不得出现 A 的任务内容')
  assert.ok(!driver.markup().includes('A-任务乙'), '加载态不得出现 A 的任务内容')
  // r77 核心不变量：顶部高亮 B 之后的每一帧都不许再出现 A 的任务
  for (const markup of driver.log.markups.slice(markupsBefore)) {
    assert.ok(!markup.includes('A-任务甲') && !markup.includes('A-任务乙'), '高亮 B 起任何一帧都不得出现 A 的任务内容')
  }

  // store 轮询交付 B 的快照 → 渲染 B 的内容
  driver.setSnapshot(snapshotB)
  await settle()
  assert.ok(driver.markup().includes('B-任务丙'), 'B 的快照到达后应渲染 B 的内容')
  assert.ok(!driver.markup().includes('A-任务甲'), 'B 的内容到达后仍不得出现 A 的任务')
  assert.ok(!driver.markup().includes('A-任务乙'), 'B 的内容到达后仍不得出现 A 的任务')
  assert.deepEqual(selectedCardRunIds(driver), [B])
  assert.deepEqual(driver.log.openRun, [], 'r79：顶部卡的回落/选中不走项目库 openRun')
  assert.equal(driver.log.closeRun, 0)
  // 重复交付同一快照不得改变选中或闪回旧内容
  driver.setSnapshot(snapshotB)
  assert.ok(driver.markup().includes('B-任务丙'))
  assert.deepEqual(selectedCardRunIds(driver), [B])
})

test('② TasksTab：从顶部选中 A（selectedRunId=A，snapshot.runId=A）进入，A 先完成只剩 B → 高亮与内容都跟到 B，不残留 A 或旧 CUR', async () => {
  const TasksTab = await tasksTab()

  const runsBefore = [
    runOf(CUR, { ongoing: 0, plannedAt: T0 + 50, tasks: 1, done: 1, finishedAt: T0 + 60 }),
    runOf(A, { ongoing: 1, plannedAt: T0 + 100, tasks: 2, done: 0, status: 'dispatching' }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  const runsAfter = [
    runOf(CUR, { ongoing: 0, plannedAt: T0 + 50, tasks: 1, done: 1, finishedAt: T0 + 60 }),
    runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  // r79：顶部选中 A 时 store 拉的是 A 自己的快照（snapshot.runId=A）
  const snapshotViewingA = panelSnapshotOf({
    runId: A,
    planStatus: 'dispatching',
    tasks: [planTaskOf('a1', 'A-任务甲', 'running'), planTaskOf('a2', 'A-任务乙', 'waiting')],
    runs: runsBefore,
  })
  const snapshotAFinished = panelSnapshotOf({
    runId: A,
    planStatus: 'dispatching',
    tasks: [planTaskOf('a1', 'A-任务甲', 'done'), planTaskOf('a2', 'A-任务乙', 'done')],
    runs: runsAfter,
  })
  const snapshotB = panelSnapshotOf({
    runId: B,
    planStatus: 'dispatching',
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: runsAfter,
  })
  const snapshotCur = panelSnapshotOf({
    runId: CUR,
    planStatus: 'dispatching',
    tasks: [planTaskOf('cur1', 'CUR-当前任务', 'done')],
    runs: runsAfter,
  })

  const driver = createTasksDriver(TasksTab, {
    snapshot: snapshotViewingA,
    detail: null,
    detailRunId: null,
    selectedRunId: A,
    libraryError: null,
  })

  // 初始：A 在候选内 → 显式选中 A，显示 A 自己的快照内容
  assert.deepEqual(cardRunIds(driver), [B, A], '进行中 run 按 plannedAt 倒序')
  assert.deepEqual(selectedCardRunIds(driver), [A])
  assert.ok(driver.markup().includes('A-任务甲'), '初始应显示 A 的内容')
  assert.ok(!driver.markup().includes('B-任务丙'), '选中 A 时不应显示 B 的快照内容')
  assert.deepEqual(driver.log.openRun, [], '顶部卡选中不走项目库 openRun')

  // A 完成 → 顶部只剩 B；store 的刷新（sel=A）发现 A 不在候选 → 清选中回落（快照暂仍是 A 的数据）
  const markupsBefore = driver.log.markups.length
  driver.set({ selectedRunId: null, snapshot: snapshotAFinished })
  await settle()

  assert.deepEqual(cardRunIds(driver), [B])
  assert.deepEqual(selectedCardRunIds(driver), [B])
  assert.ok(driver.markup().includes('正在读取历史 run'), `有效选中 B 而快照还是 A 时应显示加载态，实际：${driver.markup().slice(0, 300)}`)
  assert.ok(!driver.markup().includes('A-任务甲'), '加载期间不得残留 A 的任务内容')
  assert.ok(!driver.markup().includes('A-任务乙'), '加载期间不得残留 A 的任务内容')
  for (const markup of driver.log.markups.slice(markupsBefore)) {
    assert.ok(!markup.includes('A-任务甲') && !markup.includes('A-任务乙'), '高亮 B 起任何一帧都不得出现 A 的任务内容')
  }

  // store 交付 B 的快照 → 渲染 B 的内容
  driver.setSnapshot(snapshotB)
  await settle()
  assert.ok(driver.markup().includes('B-任务丙'), 'B 的快照到达后应渲染 B 的内容')
  assert.ok(!driver.markup().includes('A-任务甲'))
  assert.ok(!driver.markup().includes('A-任务乙'))
  assert.deepEqual(selectedCardRunIds(driver), [B])
  assert.deepEqual(driver.log.openRun, [], '顶部选中/回落均不走项目库 openRun')
  assert.equal(driver.log.closeRun, 0)

  // 另：即便 store 交付了另一条旧 run（CUR）的快照，有效选中仍是 B → 只显示加载态，绝不显示 CUR 的任务
  driver.setSnapshot(snapshotCur)
  await settle()
  assert.deepEqual(selectedCardRunIds(driver), [B], '选中不得漂到 CUR')
  assert.ok(!driver.markup().includes('CUR-当前任务'), '有效选中是 B 时不得显示 CUR 的快照内容')
  assert.ok(driver.markup().includes('正在读取历史 run'), '快照 run CUR ≠ 有效选中 B → 加载态')
  assert.deepEqual(driver.log.openRun, [])
})

test('② TasksTab：当前 run=B 正在跑，选中的 A（selectedRunId=A）完成后从顶部消失 → 内容回到 B 的当前快照并高亮 B，不渲染 A、不 openRun', async () => {
  const TasksTab = await tasksTab()

  const snapshotBefore = panelSnapshotOf({
    runId: A,
    planStatus: 'dispatching',
    tasks: [planTaskOf('a1', 'A-任务甲', 'running'), planTaskOf('a2', 'A-任务乙', 'waiting')],
    runs: [
      runOf(A, { ongoing: 1, plannedAt: T0 + 300, tasks: 2, done: 0, status: 'dispatching' }),
      runOf(B, { ongoing: 1, plannedAt: T0 + 100, tasks: 1, done: 0, status: 'dispatching' }),
    ],
  })
  const snapshotAfter = panelSnapshotOf({
    runId: B,
    planStatus: 'dispatching',
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(A, { ongoing: 0, plannedAt: T0 + 300, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 950 }),
      runOf(B, { ongoing: 1, plannedAt: T0 + 100, tasks: 1, done: 0, status: 'dispatching' }),
    ],
  })

  const driver = createTasksDriver(TasksTab, {
    snapshot: snapshotBefore,
    detail: null,
    detailRunId: null,
    selectedRunId: A,
    libraryError: null,
  })

  // 初始：A 是最新进行中且显式选中 → 高亮 A，显示 A 的内容
  assert.deepEqual(cardRunIds(driver), [A, B])
  assert.deepEqual(selectedCardRunIds(driver), [A])
  assert.ok(driver.markup().includes('A-任务甲'))
  assert.equal(driver.log.openRun.length, 0)
  assert.equal(driver.log.closeRun, 0)

  // A 完成后被移出候选（store 回落选中并交付下一份快照：runId=B）
  driver.set({ selectedRunId: null, snapshot: snapshotAfter })
  await settle()

  // 顶部只剩当前 run B → 选中 B；B 就是当前快照，直接渲染 B 的内容，不显示任何加载态
  assert.deepEqual(cardRunIds(driver), [B])
  assert.deepEqual(selectedCardRunIds(driver), [B])
  assert.ok(driver.markup().includes('B-任务丙'), `应显示 B 的当前快照内容，实际：${driver.markup().slice(0, 300)}`)
  assert.ok(!driver.markup().includes('A-任务甲'), '不得残留 A 的任务内容')
  assert.ok(!driver.markup().includes('A-任务乙'), '不得残留 A 的任务内容')
  assert.ok(!driver.markup().includes('正在读取历史 run'), '有效选中与快照一致（都是 B）时不应显示加载态')
  assert.deepEqual(driver.log.openRun, [], '当前 run 的详情来自快照，不需要 openRun')
  assert.equal(driver.log.closeRun, 0, 'r79 顶部选中不写 detailRunId，不需要 closeRun')
  assert.equal(driver.view.detailRunId, null)
})

/* ───────────────────────── ④ 失败不循环/不串旧 run ───────────────────────── */

test('④ TasksTab：历史 drill-in 详情加载中→失败：不自动重发 openRun、重渲染不循环；点顶部卡 B 切走后旧错误不串台', async () => {
  const TasksTab = await tasksTab()

  const errorA = '项目库不可达：历史 run A 的模拟失败'
  const snapshot = panelSnapshotOf({
    runId: B,
    planStatus: 'dispatching',
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    ],
  })
  const aDetail = detailFor(A, ['A-任务甲', 'A-任务乙'], 'terminated')

  // (1) 历史页显式打开历史 run A（不在顶部候选）：详情还在飞 → 显示加载态；TasksTab 自己不发起 openRun
  const driver = createTasksDriver(TasksTab, {
    snapshot,
    detail: null,
    detailRunId: A,
    selectedRunId: null,
    libraryError: null,
  })
  assert.ok(driver.markup().includes('正在读取历史 run'), '历史详情未到时应显示加载态')
  assert.ok(!driver.markup().includes('B-任务丙'), '历史 drill-in 加载中不得显示当前 run B 的快照内容')
  assert.deepEqual(driver.log.openRun, [], 'TasksTab 不自动 openRun（历史详情由历史页/store 负责）')

  // 父级反复重渲染（输入未变）：不触发任何请求，也不闪出 B
  for (let i = 0; i < 3; i++) driver.set({ detail: null, detailRunId: A, selectedRunId: null, libraryError: null })
  assert.deepEqual(driver.log.openRun, [], '加载态重渲染不得发送 openRun')
  assert.deepEqual(driver.log.selectRun, [], '加载态重渲染不得发送 selectRun')
  assert.ok(driver.log.renders <= 4, `无状态变化的 3 次重渲染只应各触发 1 次渲染，实际 ${driver.log.renders}`)
  assert.ok(driver.markup().includes('正在读取历史 run'))

  // (2) store 交付失败：只读错误页显示「读不到这条历史 run」+ A 的失败原因；不自动重试
  driver.setLibraryError(errorA)
  await settle()
  assert.ok(driver.markup().includes('读不到这条历史 run'), `失败后应显示错误态，实际：${driver.markup().slice(0, 400)}`)
  assert.ok(driver.markup().includes(errorA), '错误态应展示 A 的失败原因')
  assert.deepEqual(driver.log.openRun, [], '失败后不得自动重试 openRun')
  assert.equal(driver.log.closeRun, 0)

  // 失败后反复刷新快照 / 父组件重渲染：不重新发起任何请求、不闪回 B 的内容
  const rendersAtFailure = driver.log.renders
  for (let i = 0; i < 3; i++) driver.setSnapshot(snapshot)
  for (let i = 0; i < 2; i++) driver.setLibraryError(errorA)
  driver.set({})
  assert.deepEqual(driver.log.openRun, [], '失败后的重渲染不得再发 openRun（不循环）')
  assert.equal(driver.log.selectRun.length, 0)
  assert.ok(driver.log.renders - rendersAtFailure <= 6, `每次父级重建只应触发一次渲染，实际 +${driver.log.renders - rendersAtFailure}`)
  assert.ok(driver.markup().includes(errorA), '失败原因在重渲染后仍可见')
  assert.ok(!driver.markup().includes('B-任务丙'), '历史 drill-in 失败页不得混入 B 当前快照内容')
  assert.deepEqual(selectedCardRunIds(driver), [B], '顶部默认选中仍是当前 run B')

  // (3) 用户显式点顶部卡 B：走 store.selectRun(B)，清掉历史 drill-in 与旧错误，回到 B 的快照内容
  assert.equal(driver.click(B), true, '历史 drill-in 期间顶部卡应可点')
  assert.deepEqual(driver.log.selectRun, [B], '点顶部卡 B 走 props.selectRun(B)')
  assert.equal(driver.view.detailRunId, null)
  assert.equal(driver.view.libraryError, null)
  assert.ok(!driver.markup().includes(errorA), '切到 B 后不得带出 A 的失败原因')
  assert.ok(!driver.markup().includes('读不到这条历史 run'), '切到 B 后不得停留在「读不到」错误页')
  assert.ok(!driver.markup().includes('A-任务甲'), '切到 B 后不得出现 A 的任务内容')
  assert.ok(driver.markup().includes('B-任务丙'), '切到 B 后应显示当前 run B 的快照内容')
  assert.ok(!driver.markup().includes('正在读取历史 run'), 'B 的快照在手，不需要加载态')
  assert.equal(driver.log.closeRun, 0)
  assert.equal(driver.view.selectedRunId, null, '再点当前有效选中的 B = 回到跟随最新')
  // aDetail 仅用于保证夹具可用（历史详情到达后的成功路径由 ③ 组覆盖）
  assert.ok(aDetail !== null)
})

test('④ TasksTab：上一条 run（A）的失败原因不得串进新选中 run（B）的加载态（迟到细节：换选中必须清掉历史失败）', async () => {
  const TasksTab = await tasksTab()

  const errorA = '项目库不可达：A 的模拟失败'
  const snapshot = panelSnapshotOf({
    runId: B,
    planStatus: 'dispatching',
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(A, { ongoing: 0, plannedAt: T0 + 300, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    ],
  })

  // A 是历史页打开的历史 run（不在顶部候选），其详情读取失败 → libraryError=errorA、detail=null
  const driver = createTasksDriver(TasksTab, {
    snapshot,
    detail: null,
    detailRunId: A,
    selectedRunId: null,
    libraryError: errorA,
  })
  assert.ok(driver.markup().includes('读不到这条历史 run'), '初始应显示 A 的错误态')
  assert.ok(driver.markup().includes(errorA))
  assert.deepEqual(driver.log.openRun, [], 'A 的详情已失败（detailRunId 已是 A），不能自动重试 openRun')
  assert.deepEqual(selectedCardRunIds(driver), [B], '顶部默认选中当前 run B，不受历史失败影响')

  // 用户点顶部卡 B（回到跟随最新）：store.selectRun 清掉历史 drill-in 与旧错误；任何一帧都不得把 A 的错误当成 B 的错误
  const markupsBefore = driver.log.markups.length
  assert.equal(driver.click(B), true)
  await settle()
  const added = driver.log.markups.slice(markupsBefore)
  assert.ok(added.length >= 1)
  for (const markup of added) {
    assert.ok(!markup.includes(errorA), 'B 的加载/错误态不得出现 A 的失败原因')
    assert.ok(!markup.includes('读不到这条历史 run'), '选中 B 后不得沿用「读不到」错误页')
    assert.ok(!markup.includes('A-任务甲'), '不得残留 A 的内容')
  }
  assert.deepEqual(driver.log.selectRun, [B], '点顶部卡 B 走 selectRun(B)')
  assert.equal(driver.view.detailRunId, null)
  assert.equal(driver.view.libraryError, null)
  assert.ok(driver.markup().includes('B-任务丙'), 'B 的快照在手 → 直接显示 B 的内容')
  assert.ok(!driver.markup().includes('正在读取历史 run'))
  assert.deepEqual(driver.log.openRun, [], '顶部卡切换不走项目库 openRun')
  assert.equal(driver.log.closeRun, 0)
})

/* ───────────────────────── ③ 历史 drill-in 不被切走 ───────────────────────── */

test('③ TasksTab：历史页显式打开 HIST（不在顶部候选）→ 快照刷新/顶部变化都不切换详情、不 openRun/closeRun', async () => {
  const TasksTab = await tasksTab()

  const runsBefore = [
    runOf(CUR, { ongoing: 0, plannedAt: T0 + 50, tasks: 1, done: 1, finishedAt: T0 + 60 }),
    runOf(A, { ongoing: 1, plannedAt: T0 + 100, tasks: 2, done: 0, status: 'dispatching' }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  const runsAfter = [
    runOf(CUR, { ongoing: 0, plannedAt: T0 + 50, tasks: 1, done: 1, finishedAt: T0 + 60 }),
    runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
  ]
  const snapshotBoth = panelSnapshotOf({
    runId: CUR,
    tasks: [planTaskOf('cur1', 'CUR-当前任务', 'done')],
    runs: runsBefore,
  })
  const snapshotOnlyB = panelSnapshotOf({
    runId: CUR,
    tasks: [planTaskOf('cur1', 'CUR-当前任务', 'done')],
    runs: runsAfter,
  })
  const histDetail = detailFor(HIST, ['HIST-历史任务甲'], 'terminated')

  const driver = createTasksDriver(TasksTab, {
    snapshot: snapshotBoth,
    detail: histDetail,
    detailRunId: HIST,
    selectedRunId: null,
    libraryError: null,
  })

  assert.ok(driver.markup().includes('HIST-历史任务甲'), '显式打开的历史 run 详情应显示')
  assert.ok(!driver.markup().includes('A-任务甲'), '不得被候选 run A 的内容覆盖')
  assert.ok(!driver.markup().includes('B-任务丙'), '不得被候选 run B 的内容覆盖')
  assert.ok(!driver.markup().includes('CUR-当前任务'), '不得被当前 run 的内容覆盖')
  assert.ok(!driver.markup().includes('正在读取历史 run'), '已有历史详情时不应显示加载态')
  assert.deepEqual(driver.log.openRun, [], '历史详情已在手，不得自动 openRun')
  assert.equal(driver.log.closeRun, 0)

  // 顶部候选变化（A 完成消失）——仍不得切走历史详情
  driver.setSnapshot(snapshotOnlyB)
  await settle()
  assert.ok(driver.markup().includes('HIST-历史任务甲'), '候选变化后历史详情必须保留')
  assert.ok(!driver.markup().includes('A-任务甲'))
  assert.ok(!driver.markup().includes('B-任务丙'))
  assert.ok(!driver.markup().includes('CUR-当前任务'))
  assert.deepEqual(driver.log.openRun, [], '历史 drill-in 不应触发 openRun')
  assert.equal(driver.log.closeRun, 0, '历史 drill-in 不应被 closeRun')

  // 再来几次快照刷新（顶部行不变 / 同对象）——依旧不动
  for (let i = 0; i < 2; i++) driver.setSnapshot(snapshotOnlyB)
  driver.set({})
  assert.ok(driver.markup().includes('HIST-历史任务甲'), '多次刷新后历史详情仍应保留')
  assert.deepEqual(driver.log.openRun, [])
  assert.equal(driver.log.closeRun, 0)
})

test('③ TasksTab：历史 drill-in 时用户显式点顶部卡 B → 才切到 B；点当前 run 卡 → closeRun 回到当前快照', async () => {
  const TasksTab = await tasksTab()

  const snapshot = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' })],
  })
  const histDetail = detailFor(HIST, ['HIST-历史任务甲'], 'terminated')

  // (a) 点顶部当前 run 卡 B → store.selectRun(B)（当前有效选中即 B → 回到跟随最新），回到当前快照
  const d1 = createTasksDriver(TasksTab, {
    snapshot,
    detail: histDetail,
    detailRunId: HIST,
    selectedRunId: null,
    libraryError: null,
  })
  assert.ok(d1.markup().includes('HIST-历史任务甲'))
  assert.equal(d1.click(B), true, '历史 drill-in 期间顶部卡应可点')
  assert.deepEqual(d1.log.selectRun, [B], '点顶部卡应走 props.selectRun(B)（r79 顶部选中不再 openRun）')
  assert.equal(d1.view.selectedRunId, null, '再点当前有效选中的卡 = 回到跟随最新（selectedRunId=null）')
  assert.equal(d1.view.detailRunId, null, '切走历史 drill-in 应清掉 detailRunId')
  assert.equal(d1.view.detail, null, '切走历史 drill-in 应清掉旧详情')
  assert.deepEqual(d1.log.openRun, [], '当前 run 的详情来自快照，不需要 openRun')
  assert.equal(d1.log.closeRun, 0, 'r79 顶部选中不写 detailRunId，不需要 closeRun')
  assert.ok(d1.markup().includes('B-任务丙'), '切回后应显示当前 run B 的快照内容')
  assert.ok(!d1.markup().includes('HIST-历史任务甲'))

  // (b) 若候选里有别的 run（C），点 C → selectRun(C) 并等 store 拉回 C 的快照
  const snapshotWithC = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(C, { ongoing: 1, plannedAt: T0 + 300, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
    ],
  })
  const snapshotC = panelSnapshotOf({
    runId: C,
    planStatus: 'dispatching',
    tasks: [planTaskOf('c1', 'C-任务丁', 'running')],
    runs: [
      runOf(C, { ongoing: 1, plannedAt: T0 + 300, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
    ],
  })
  const d2 = createTasksDriver(
    TasksTab,
    { snapshot: snapshotWithC, detail: histDetail, detailRunId: HIST, selectedRunId: null, libraryError: null },
  )
  assert.deepEqual(selectedCardRunIds(d2), [B], '历史 drill-in 不影响顶部卡的默认选中（当前 run 在候选内时选 current B，而不是 rows[0]=C）')
  assert.ok(d2.markup().includes('HIST-历史任务甲'))
  assert.equal(d2.click(C), true)
  assert.deepEqual(d2.log.selectRun, [C], '点候选卡 C 应走 props.selectRun(C)')
  assert.equal(d2.view.selectedRunId, C, '显式选中 C 后 selectedRunId 应为 C')
  assert.equal(d2.view.detailRunId, null, '切走历史 drill-in 应清掉 detailRunId')
  assert.equal(d2.view.detail, null, '切走历史 drill-in 应清掉旧详情 HIST')
  assert.deepEqual(d2.log.openRun, [], '顶部卡选中不走项目库 openRun')
  assert.deepEqual(selectedCardRunIds(d2), [C], '顶部高亮应切到 C')
  assert.ok(d2.markup().includes('正在读取历史 run'), '快照仍是 B 的数据时，C 应显示加载态')
  assert.ok(!d2.markup().includes('HIST-历史任务甲'), '加载 C 期间不得继续显示 HIST 详情')
  assert.ok(!d2.markup().includes('B-任务丙'), '选中 C 后不得继续显示旧快照 B 的内容')
  // store 拉回 C 的快照后渲染 C 的内容
  d2.setSnapshot(snapshotC)
  await settle()
  assert.ok(d2.markup().includes('C-任务丁'), 'C 的快照到达后应显示 C 的内容')
  assert.ok(!d2.markup().includes('HIST-历史任务甲'))
  assert.ok(!d2.markup().includes('B-任务丙'))
  assert.deepEqual(selectedCardRunIds(d2), [C])
  assert.deepEqual(d2.log.openRun, [])
  assert.equal(d2.log.closeRun, 0)
})

test('③⑤ 当前 run=B 进行中，detailRunId=A 是历史 run（从未出现在顶部）→ 保持 HIST/A 历史详情，不 openRun 也不 closeRun', async () => {
  const TasksTab = await tasksTab()

  const snapshotB = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' })],
  })
  const snapshotBDone = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'done')],
    runs: [runOf(B, { ongoing: 0, plannedAt: T0 + 200, tasks: 1, done: 1, status: 'terminated', finishedAt: T0 + 900 })],
  })
  const aDetail = detailFor(A, ['A-任务甲'], 'terminated')

  const driver = createTasksDriver(TasksTab, {
    snapshot: snapshotB,
    detail: aDetail,
    detailRunId: A,
    selectedRunId: null,
    libraryError: null,
  })
  assert.ok(driver.markup().includes('A-任务甲'), '历史 run A 的详情应显示（它不在顶部候选里，是历史页打开的）')
  assert.ok(!driver.markup().includes('B-任务丙'), '有显式历史详情时不得显示当前 run 的快照内容')
  assert.deepEqual(driver.log.openRun, [], '历史详情已在手，不应自动 openRun')
  assert.equal(driver.log.closeRun, 0)
  assert.equal(driver.log.renders, 1, '首渲染不应引发额外 effect 重渲染')

  driver.setSnapshot(snapshotBDone)
  await settle()
  assert.ok(driver.markup().includes('A-任务甲'), '当前 run 结束后仍应保留显式打开的历史 run 详情')
  assert.ok(!driver.markup().includes('B-任务丙'))
  assert.deepEqual(driver.log.openRun, [], '历史 drill-in 不应触发 openRun')
  assert.equal(driver.log.closeRun, 0, '历史 drill-in 不应被 closeRun')
})

/* ───────────────────────── ④ store.openRun 语义 ───────────────────────── */

test('④ createPanelStore.openRun：切 run 先清旧错误/旧详情；同 run 重试先清错误；失败不缓存、可重试成功', async () => {
  const aError = '项目库不可达：A 的模拟失败'
  const bError = '项目库不可达：B 的模拟失败'
  const bDetail = detailFor(B, ['B-任务丙'], 'dispatching')
  const calls: string[] = []
  let resolveNext: ((value: { data?: unknown; error?: string }) => void) | null = null
  let mode: 'fail' | 'manual' = 'fail'

  const api = {
    snapshot: async () => ({ data: panelSnapshotOf() }),
    act: async () => ({ data: undefined }),
    readMemory: async () => ({ data: undefined }),
    library: async (_sessionId: string, runId?: string) => {
      calls.push(runId ?? '')
      if (mode === 'fail') return { error: runId === A ? aError : bError }
      return new Promise((resolve) => {
        resolveNext = resolve
      })
    },
    readSkill: async () => ({ data: undefined }),
  } as unknown as PanelApi

  const store = createPanelStore(api, { sessionId: 'sess-qa' })
  try {
    const view = (): PanelView => store.getView()

    // 1) 打开 A 失败：错误落在 A 上，detail 仍为 null
    await store.openRun(A)
    assert.equal(view().detailRunId, A)
    assert.equal(view().libraryError, aError)
    assert.equal(view().detail, null)

    // 2) 切到 B：同步阶段就必须清掉 A 的错误与旧 detail（不能把 A 的失败原因带进 B 的加载态）
    await store.openRun(B)
    assert.equal(calls.length, 2)
    await store.openRun(A)
    assert.equal(view().libraryError, aError, 'A 的失败原因应重新呈现')
    assert.equal(calls[calls.length - 1], A, '失败的 run 不得被缓存：再点 A 必须重新请求')

    // 3) 切到 B 并挂起：同步阶段 libraryError 必须已经清空、detail 清空、detailRunId=B
    mode = 'manual'
    const pendingB = store.openRun(B)
    assert.equal(view().detailRunId, B)
    assert.equal(view().libraryError, null, '切换 run 必须先清掉上一条的错误')
    assert.equal(view().detail, null)
    assert.ok(resolveNext !== null, 'B 的请求应已发出')
    ;(resolveNext as unknown as (value: { data?: unknown; error?: string }) => void)({ error: bError })
    await pendingB
    assert.equal(view().detailRunId, B)
    assert.equal(view().libraryError, bError)
    assert.equal(view().detail, null)

    // 4) 同 run（B）重试：同步阶段先清错误回到加载态，再等请求
    const retryB = store.openRun(B)
    assert.equal(view().libraryError, null, '同一 run 重试应先清掉上一次的失败原因')
    assert.equal(view().detail, null)
    assert.equal(view().detailRunId, B)
    ;(resolveNext as unknown as (value: { data?: unknown; error?: string }) => void)({ data: { detail: bDetail } })
    await retryB
    assert.equal(view().libraryError, null)
    assert.equal(view().detailRunId, B)
    assert.deepEqual(view().detail?.tasks.map((task) => task.title), ['B-任务丙'])
    assert.deepEqual(calls, [A, B, A, B, B], '请求序列应恰好是 A、B、A（失败重试）、B、B（同 run 重试）')

    // 5) 已成功的 run 再打开走 detailCache：不等刷新、不再请求
    await store.openRun(B)
    assert.deepEqual(calls, [A, B, A, B, B], '已缓存的成功详情不应重复打请求')
    assert.deepEqual(view().detail?.tasks.map((task) => task.title), ['B-任务丙'])
  } finally {
    store.dispose()
  }
})

/* ───────────────────────── ④-补 迟到响应竞态（r79 契约：selectRun 清历史详情后不得被旧响应写回） ───────────────────────── */

test('④ createPanelStore：历史 drill-in 打开 A 后点顶部卡 B（selectRun）/closeRun → A 的迟到成功响应不得把 A 的详情写回视图', async () => {
  let resolveA: ((value: { data?: unknown; error?: string }) => void) | null = null
  const detailA = detailFor(A, ['A-任务甲', 'A-任务乙'], 'dispatching')
  const snapshot = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    ],
  })
  const api = {
    snapshot: async () => ({ data: snapshot }),
    act: async () => ({ data: undefined }),
    readMemory: async () => ({ data: undefined }),
    library: (_sessionId: string, runId?: string) =>
      runId === A
        ? new Promise((resolve) => { resolveA = resolve })
        : Promise.resolve({ data: { library: null, detail: null } }),
    readSkill: async () => ({ data: undefined }),
  } as unknown as PanelApi

  // (1) selectRun(B) 清掉历史详情后，A 的迟到成功响应不得把 A 写回去
  const s1 = createPanelStore(api, { sessionId: 'sess-qa' })
  try {
    const pendingA = s1.openRun(A)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(s1.getView().detailRunId, A, 'A 的请求已发出，处于历史详情读取中')
    s1.selectRun(B)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(s1.getView().detailRunId, null, 'selectRun(B) 同步清掉历史 drill-in')
    ;(resolveA as unknown as (value: { data?: unknown; error?: string }) => void)({ data: { library: null, detail: detailA } })
    await pendingA
    const v = s1.getView()
    assert.notEqual(v.detailRunId, A, `A 的迟到成功响应不得把 detailRunId 写回 A（实际 ${v.detailRunId}）`)
    assert.notEqual(v.detail?.runId ?? null, A, 'A 的迟到成功响应不得把 A 的详情写回视图')
    assert.equal(v.selectedRunId, B, '用户主动点选的 B 不得被迟到的 A 响应改掉')
  } finally {
    s1.dispose()
  }

  // (2) closeRun() 清掉历史详情后同样不得被迟到响应写回
  const s2 = createPanelStore(api, { sessionId: 'sess-qa' })
  try {
    const pendingA = s2.openRun(A)
    await new Promise((r) => setTimeout(r, 10))
    s2.closeRun()
    await new Promise((r) => setTimeout(r, 10))
    ;(resolveA as unknown as (value: { data?: unknown; error?: string }) => void)({ data: { library: null, detail: detailA } })
    await pendingA
    const v = s2.getView()
    assert.notEqual(v.detailRunId, A, `closeRun 后 A 的迟到成功响应不得把详情重新打开（实际 detailRunId=${v.detailRunId}）`)
    assert.equal(v.detail, null, 'closeRun 后 detail 应保持 null')
  } finally {
    s2.dispose()
  }
})

test('④ createPanelStore：A 的迟到失败响应不得把 A 的错误写进已切到 B 的视图；A 的错误也不得覆盖 B 的错误', async () => {
  let resolveA: ((value: { data?: unknown; error?: string }) => void) | null = null
  const snapshot = panelSnapshotOf({
    runId: B,
    tasks: [planTaskOf('b1', 'B-任务丙', 'running')],
    runs: [
      runOf(B, { ongoing: 1, plannedAt: T0 + 200, tasks: 1, done: 0, status: 'dispatching' }),
      runOf(A, { ongoing: 0, plannedAt: T0 + 100, tasks: 2, done: 2, status: 'terminated', finishedAt: T0 + 900 }),
    ],
  })
  const errorA = '项目库不可达：A 的模拟失败'
  const api = {
    snapshot: async () => ({ data: snapshot }),
    act: async () => ({ data: undefined }),
    readMemory: async () => ({ data: undefined }),
    library: (_sessionId: string, runId?: string) =>
      runId === A
        ? new Promise((resolve) => { resolveA = resolve })
        : Promise.resolve({ error: '项目库不可达：B 的模拟失败' }),
    readSkill: async () => ({ data: undefined }),
  } as unknown as PanelApi

  // (1) 加载 A（挂起）→ 点顶部卡 B（selectRun，历史 drill-in 被清）→ A 失败迟到：B 的视图不应出现 A 的错误
  const s1 = createPanelStore(api, { sessionId: 'sess-qa' })
  try {
    const pendingA = s1.openRun(A)
    await new Promise((r) => setTimeout(r, 10))
    s1.selectRun(B)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(s1.getView().libraryError, null, '切到 B 后不该有待显示的错误')
    ;(resolveA as unknown as (value: { data?: unknown; error?: string }) => void)({ error: errorA })
    await pendingA
    const v = s1.getView()
    assert.equal(v.libraryError, null, `A 的迟到失败不得写进 B 的视图（实际 ${v.libraryError}）`)
    assert.equal(v.detailRunId, null)
  } finally {
    s1.dispose()
  }
})

/* ───────────────────────── ⑤ r76 任务列表全量分组不回归 ───────────────────────── */

const ALL_STATUSES: TaskStatus[] = [
  'pending',
  'blocked',
  'ready',
  'running',
  'paused',
  'gate',
  'review',
  'rework',
  'failed',
  'interrupted',
  'waiting',
  'done',
  'cancelled',
  'skipped',
]

test('⑤ taskOverviewOf 全量分组：14 种状态里只有 done 进已完成组，cancelled/skipped 仍在未完成组；环口径不变', () => {
  const tasks = ALL_STATUSES.map((status, index) => detailTaskOf(`s-${status}`, `状态-${status}-${index}`, status))
  const overview = taskOverviewOf(tasks)

  const expectedOpen = ALL_STATUSES.filter((status) => status !== 'done').map((status) => `s-${status}`)
  assert.deepEqual(overview.groups.open.map((row) => row.id), expectedOpen, '未完成组 = 全部非 done 任务（计划顺序、无过滤）')
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['s-done'], '已完成组 = 全部 done 任务')
  assert.equal(overview.groups.open.length, 13)
  assert.equal(overview.groups.done.length, 1)
  // 覆盖组 ids 并集 == 输入集合（一条都不丢）
  assert.deepEqual(
    [...overview.groups.open, ...overview.groups.done].map((row) => row.id).sort(),
    tasks.map((task) => task.id).sort(),
    '分组并集必须等于输入任务集合',
  )

  // 环口径：cancelled/skipped 不计入 total，cancelled 单列；done 计入 done
  const progress = runProgressOf(tasks)
  assert.equal(progress.done, 1)
  assert.equal(progress.cancelled, 1)
  assert.equal(progress.total, 12, 'total = 14 - cancelled(1) - skipped(1)')
  assert.equal(overview.done, progress.done)
  assert.equal(overview.total, progress.total)
  assert.equal(overview.cancelled, progress.cancelled)
})

test('⑤ TaskTable(grouped) 真实渲染：未完成/已完成组头与全量行都在；空组整组不渲染', async () => {
  const TaskTable = await taskTable()
  const Static = TaskTable as unknown as (props: unknown) => unknown

  const bodies = ALL_STATUSES.map((status) => detailTaskOf(`s-${status}`, `状态-${status}`, status))
  // TaskRow 的成员跳转/动作判定需要 roleId + 成员（可选）；用独立字面量模拟真实调用方 props
  const groupedProps = {
    tasks: bodies,
    grouped: true,
    onToggleTask: () => {},
  }

  const rendered = renderStatic(Static as never, groupedProps)
  const heads = rendered.elements.filter((el) => el.attrs['data-group-head'] !== undefined).map((el) => el.text)
  assert.deepEqual(heads, ['未完成 · 13', '已完成 · 1'], `组头应为全量计数，实际 ${JSON.stringify(heads)}`)
  const sections = rendered.elements.filter((el) => el.attrs['data-task-group'] !== undefined)
  assert.deepEqual(sections.map((el) => el.attrs['data-task-group']), ['open', 'done'])
  assert.ok(sections[0].text.includes('状态-cancelled'), 'cancelled 任务必须仍渲染在未完成组')
  assert.ok(sections[0].text.includes('状态-skipped'), 'skipped 任务必须仍渲染在未完成组')
  assert.ok(!sections[1].text.includes('状态-cancelled'), 'cancelled 不得被分到已完成组')
  for (const task of bodies) {
    assert.ok(rendered.html.includes(task.title), `全量渲染不得丢掉任务 ${task.id}（${task.title}）`)
  }
  const toggleButtons = rendered.elements.filter((el) => el.tag === 'button' && el.attrs['data-task-toggle'] !== undefined)
  assert.equal(toggleButtons.length, 14, `每个任务行都应有一个可展开按钮（14 种状态各一行），实际 ${toggleButtons.length}`)
  const rowIds = rendered.elements.filter((el) => el.tag === 'li' && el.attrs['data-task-row'] !== undefined).map((el) => el.attrs['data-task-id'])
  const expectedOrder = ALL_STATUSES.filter((status) => status !== 'done')
    .map((status) => `s-${status}`)
    .concat(['s-done'])
  assert.deepEqual(rowIds, expectedOrder, '14 行任务全部渲染：先未完成组（计划顺序），再已完成组，一条不丢')

  // 只剩 cancelled（open 1 + done 1）：两组都在，cancelled 仍可见
  const mixed = renderStatic(Static as never, {
    tasks: [detailTaskOf('m-done', '混合-完成任务', 'done'), detailTaskOf('m-cancelled', '混合-取消任务', 'cancelled')],
    grouped: true,
    onToggleTask: () => {},
  })
  assert.deepEqual(
    mixed.elements.filter((el) => el.attrs['data-group-head'] !== undefined).map((el) => el.text),
    ['未完成 · 1', '已完成 · 1'],
    '只剩 cancelled 在未完成组时仍要显示该组与组头',
  )
  assert.ok(mixed.html.includes('混合-取消任务') && mixed.html.includes('混合-完成任务'))

  // 全部 done：只渲染已完成组，不得出现「未完成 · 0」
  const allDone = renderStatic(Static as never, {
    tasks: [detailTaskOf('d1', '全部完成-甲', 'done'), detailTaskOf('d2', '全部完成-乙', 'done')],
    grouped: true,
    onToggleTask: () => {},
  })
  assert.deepEqual(
    allDone.elements.filter((el) => el.attrs['data-group-head'] !== undefined).map((el) => el.text),
    ['已完成 · 2'],
    '全完成时只应有已完成组头',
  )
  assert.ok(!allDone.html.includes('未完成 · 0'), '空组连同组头都不渲染')
  assert.equal(allDone.elements.filter((el) => el.attrs['data-task-group'] === 'open').length, 0)

  // 任务列表为空：走 EmptyState（不渲染分组块）
  const empty = renderStatic(Static as never, { tasks: [], grouped: true, onToggleTask: () => {} })
  assert.equal(empty.elements.filter((el) => el.attrs['data-task-group'] !== undefined).length, 0)
  assert.ok(empty.html.includes('尚未生成计划'), '空任务列表应显示空态')
})

/* ───────────────────────── ⑤ r77 改动未触碰 r76 的 TaskTable 源码契约 ───────────────────────── */

test('⑤ TaskTable 源码无二次过滤（grouped 分支只做空组过滤，不过滤任务状态）；r77 未改 TaskTable / viewmodel.taskOverviewOf', () => {
  const tableSource = readFileSync(new URL('../src/client/views/TaskTable.tsx', import.meta.url), 'utf8')
  assert.ok(tableSource.includes("const groups = (['open', 'done'] as const)"), 'grouped 分支应只按 open/done 分组')
  assert.ok(tableSource.includes('.filter((group) => group.rows.length > 0)'), 'grouped 分支只允许过滤空组')
  assert.ok(!tableSource.includes('isOngoingTaskStatus'), 'r74 的进行中过滤守卫应已不在此文件')
  assert.ok(!tableSource.includes('recentCompletedTaskOf'), 'r74 的最近一个已完成过滤应已不在此文件')

  const viewmodelSource = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')
  assert.ok(!viewmodelSource.includes('function isOngoingTaskStatus'), 'viewmodel 不应再有 r74 的进行中过滤函数')
  assert.ok(!viewmodelSource.includes('function recentCompletedTaskOf'), 'viewmodel 不应再有 r74 的最近已完成过滤函数')
  const overviewStart = viewmodelSource.indexOf('export function taskOverviewOf')
  assert.ok(overviewStart >= 0, 'taskOverviewOf 应存在')
  const overviewTail = viewmodelSource.slice(overviewStart, overviewStart + 4000)
  assert.ok(/open:\s*TaskRowView\[\]/.test(overviewTail) && /done:\s*TaskRowView\[\]/.test(overviewTail), 'taskOverviewOf 应有 open/done 两个分组累积器')
  assert.ok(/for \(const task of tasks\)/.test(overviewTail), 'taskOverviewOf 应遍历全量输入任务')
  assert.ok(/groups:\s*\{\s*open\s*,\s*done\s*\}/.test(overviewTail), 'taskOverviewOf 应原样产出 groups: { open, done }（不做二次过滤）')
})
