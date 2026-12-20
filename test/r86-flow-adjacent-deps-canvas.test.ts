/**
 * r86 · 实现方测试：流程图卡片渲染（三行：编号+角色+标题 / 依赖行 / 元信息行）+ 图例/aria 相邻层句 + 样式契约。
 *
 * 口径：docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md §11.B（R86-B1–B10）。
 * 沿用 r84：自建最小 React hooks + 假 DOM 运行时，真实调用 FlowCanvas 渲染与事件处理器。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_KEY_STEP,
  flowCodeTextOf,
  flowCodeTitleOf,
  flowLayoutOf,
  flowPanMaxOf,
  flowRevealPan,
} from '../src/client/viewmodel.ts'
import type { FlowLayout } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, MemberView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration:
      opts.startAt === undefined
        ? { state: 'not-started', text: '—' }
        : { state: 'done', text: '1 分钟', startAt: opts.startAt },
  }
}

function edge(from: string, to: string, upstreamDone?: boolean): FlowEdgeView {
  return (upstreamDone === undefined
    ? { from, to }
    : { from, to, upstreamDone }) as unknown as FlowEdgeView
}

function flowOf(nodes: FlowNodeView[], edges?: FlowEdgeView[]): FlowView {
  return { nodes, edges: (edges ?? []) as FlowEdgeView[], columns: 1, rows: 1 }
}

/** 黄金夹具 F：14 任务、5 角色、10 条相邻层任务边 → 3 层 / 7 容器 / 5 条容器级箭头。 */
function fixtureF(): FlowView {
  const roles: [string, string][] = [
    ['a', '角色1'],
    ['b', '角色2'],
    ['c', '角色3'],
    ['d', '角色4'],
    ['e', '角色5'],
  ]
  const spec: [string, number][] = [
    ['T1', 0],
    ['T2', 0],
    ['T3', 1],
    ['T4', 1],
    ['T5', 1],
    ['T6', 2],
    ['T7', 2],
    ['T8', 2],
    ['T9', 0],
    ['T10', 0],
    ['T11', 3],
    ['T12', 3],
    ['T13', 4],
    ['T14', 4],
  ]
  const nodes = spec.map(([id, r]) => nodeOf(id!, { roleId: roles[r]![0], roleName: roles[r]![1] }))
  const edges = [
    edge('T1', 'T6'),
    edge('T2', 'T7'),
    edge('T3', 'T8'),
    edge('T4', 'T8'),
    edge('T6', 'T9'),
    edge('T7', 'T10'),
    edge('T8', 'T11'),
    edge('T8', 'T12'),
    edge('T8', 'T13'),
    edge('T8', 'T14'),
  ]
  return flowOf(nodes, edges)
}

/** 邻接门夹具 G（A6）：含跨层 A→C 与同层环 E↔F，只应画 A→B、B→C、C→D 三条。 */
function fixtureG(): FlowView {
  const nodes = [
    nodeOf('A', { roleId: 'r1', roleName: '角色1' }),
    nodeOf('B', { roleId: 'r1', roleName: '角色1' }),
    nodeOf('C', { roleId: 'r1', roleName: '角色1' }),
    nodeOf('D', { roleId: 'r2', roleName: '角色2' }),
    nodeOf('E', { roleId: 'r1', roleName: '角色1' }),
    nodeOf('F', { roleId: 'r2', roleName: '角色2' }),
  ]
  const edges = [
    edge('A', 'B', true),
    edge('B', 'C', true),
    edge('C', 'D', true),
    edge('A', 'C', true),
    edge('E', 'F', false),
    edge('F', 'E', true),
  ]
  return flowOf(nodes, edges)
}

/** 简单 pending 夹具：P1 → P2（upstreamDone=false）。 */
function fixturePending(): FlowView {
  return flowOf(
    [
      nodeOf('P1', { roleId: 'a', roleName: '角色1' }),
      nodeOf('P2', { roleId: 'b', roleName: '角色2' }),
    ],
    [edge('P1', 'P2', false)],
  )
}

/** 环夹具（有依赖、无相邻层线）：A↔B 同角色。 */
function fixtureRing(): FlowView {
  return flowOf(
    [
      nodeOf('R1', { roleId: 'a', roleName: '角色1' }),
      nodeOf('R2', { roleId: 'a', roleName: '角色1' }),
    ],
    [edge('R1', 'R2', true), edge('R2', 'R1', true)],
  )
}

/** 无依赖夹具：两个不同角色、无边。 */
function fixtureNoDeps(): FlowView {
  return flowOf([
    nodeOf('N1', { roleId: 'a', roleName: '角色1' }),
    nodeOf('N2', { roleId: 'b', roleName: '角色2' }),
  ])
}

function memberOf(overrides: Partial<MemberView> = {}): MemberView {
  return {
    memberId: 'm1',
    name: '角色1-1',
    roleId: 'a',
    taskId: 'T1',
    status: 'running',
    lastEventAt: 1_700_000_000_000,
    modelRoute: '会话默认',
    canResume: true,
    stalled: false,
    stalledForMs: 0,
    stalledSecondsText: '',
    ...overrides,
  }
}

function byHook(rt: { hosts: HostNode[] }, hook: string): HostNode[] {
  return rt.hosts.filter((h) => h.props[hook] !== undefined)
}

/* ───────────────────────────── 元素树工具（作用于 React element props.children） ───────────────────────────── */

type AnyProps = Record<string, any>

function flatElements(node: unknown, out: any[] = []): any[] {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) flatElements(child, out)
    return out
  }
  if (typeof node === 'object' && 'props' in (node as AnyProps)) {
    out.push(node)
    flatElements((node as { props: { children?: unknown } }).props.children, out)
  }
  return out
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node !== null && typeof node === 'object' && 'props' in (node as AnyProps)) {
    return textOf((node as { props: { children?: unknown } }).props.children)
  }
  return ''
}

function descendantsOf(h: HostNode): any[] {
  return flatElements(h.props.children)
}

function findDesc(h: HostNode, attr: string, value?: string): any | undefined {
  return descendantsOf(h).find(
    (el) =>
      el.type === 'span' &&
      el.props[attr] !== undefined &&
      (value === undefined || el.props[attr] === value),
  )
}

function cssRuleBlock(css: string, selector: string): string {
  const i = css.indexOf(selector)
  if (i < 0) return ''
  const open = css.indexOf('{', i)
  const close = css.indexOf('}', open)
  if (open < 0 || close < 0) return ''
  return css.slice(i, close + 1)
}

/* ───────────────────────────── 自建最小 React 运行时（真调 handler） ───────────────────────────── */

interface FakeEl {
  tag: string
  key: string
  props: AnyProps
  style: Record<string, string>
  clientWidth: number
  clientHeight: number
  focused: boolean
  pointerCaptureCalls: number[]
  capture: Set<number>
  focus(): void
  setPointerCapture(id: number): void
  hasPointerCapture(id: number): boolean
  releasePointerCapture(id: number): void
  closest(selector: string): FakeEl | null
}

interface HostNode {
  type: string
  props: AnyProps
  el: FakeEl
}

let activeHooks: Record<string, (...args: any[]) => any> | null = null

const realReact = require('react') as { createElement: (...args: any[]) => any; Fragment: unknown }

const reactShim: Record<string, unknown> = {
  createElement: realReact.createElement,
  Fragment: realReact.Fragment,
  useMemo: (fn: () => unknown, deps: unknown[]) => activeHooks!.useMemo(fn, deps),
  useCallback: (fn: unknown, deps: unknown[]) => activeHooks!.useCallback(fn, deps),
  useRef: (init: unknown) => activeHooks!.useRef(init),
  useState: (init: unknown) => activeHooks!.useState(init),
  useEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useEffect(fn, deps),
  useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useLayoutEffect(fn, deps),
  useId: () => ':r86c:',
}

function loadFlowCanvas(): (props: AnyProps) => unknown {
  const ts = require('typescript') as typeof import('typescript')
  const file = join(ROOT, 'src/client/views/FlowCanvas.tsx')
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText
  const localRequire = (id: string): unknown => {
    if (id === 'react') return reactShim
    if (id.startsWith('.')) return require(join(dirname(file), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: AnyProps) => unknown
}

const FlowCanvas = loadFlowCanvas()

const KEY_ATTRS = [
  'data-region',
  'data-flow-toolbar',
  'data-flow-pan-hint',
  'data-flow-reset',
  'data-flow-canvas',
  'data-flow-viewport',
  'data-flow-edges',
  'data-flow-tier-head',
  'data-flow-tier',
  'data-flow-stage-head',
  'data-flow-stage',
  'data-flow-stage-icon',
  'data-flow-stage-name',
  'data-flow-stage-count',
  'data-flow-stage-link',
  'data-flow-node',
  'data-flow-line',
  'data-flow-code',
  'data-flow-node-role',
  'data-flow-sep',
  'data-flow-node-title',
  'data-flow-deps',
  'data-flow-dep',
  'data-flow-status-icon',
  'data-flow-status',
  'data-flow-node-jump',
  'data-flow-legend',
  'data-legend-adjacent',
  'data-legend-levels',
  'data-legend-containers',
  'data-legend-line',
  'data-flow-empty',
]

interface RuntimeOptions {
  width: number
  height: number
  flow: FlowView
  onSelectTask?: (id: string) => void
  members?: MemberView[] | null
  onJump?: (jump: unknown) => void
  closedRun?: boolean
}

function mountFlow(opts: RuntimeOptions) {
  const hooks: any[] = []
  let idx = 0
  let dirty = false
  let disposed = false
  let busy = false
  let pendingEffs: { slot: any; fn: () => unknown; deps: unknown[] | undefined }[] = []
  let hosts: HostNode[] = []
  const domByKey = new Map<string, FakeEl>()
  const props: AnyProps = {
    flow: opts.flow,
    onSelectTask: opts.onSelectTask ?? (() => {}),
    members: opts.members,
    onJump: opts.onJump,
    closedRun: opts.closedRun,
  }

  function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
    if (prev === undefined || next === undefined) return true
    if (prev.length !== next.length) return true
    return prev.some((d, i) => !Object.is(d, next[i]))
  }

  function slotAt(kind: string): any {
    const i = idx++
    let s = hooks[i]
    if (s === undefined) {
      s = { kind }
      hooks[i] = s
    }
    return s
  }

  function makeEl(key: string, tag: string): FakeEl {
    const el: any = {
      tag,
      key,
      props: {},
      style: {},
      clientWidth: 0,
      clientHeight: 0,
      focused: false,
      pointerCaptureCalls: [],
      capture: new Set<number>(),
      focus() {
        el.focused = true
      },
      setPointerCapture(id: number) {
        el.pointerCaptureCalls.push(id)
        el.capture.add(id)
      },
      hasPointerCapture(id: number) {
        return el.capture.has(id)
      },
      releasePointerCapture(id: number) {
        el.capture.delete(id)
      },
      closest(selector: string) {
        return selector === '[data-flow-node]' && el.props['data-flow-node'] !== undefined ? el : null
      },
    }
    return el as FakeEl
  }

  function walk(node: unknown, out: HostNode[], counts: Map<string, number>): void {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (Array.isArray(node)) {
      for (const child of node) walk(child, out, counts)
      return
    }
    if (typeof node !== 'object' || !('type' in (node as AnyProps))) return
    const el = node as { type: unknown; props: AnyProps }
    if (typeof el.type === 'function') {
      walk((el.type as (p: AnyProps) => unknown)(el.props), out, counts)
      return
    }
    if (typeof el.type === 'string') {
      const p = el.props ?? {}
      let base = ''
      for (const attr of KEY_ATTRS) {
        if (p[attr] !== undefined) {
          base = `${attr}=${String(p[attr])}`
          break
        }
      }
      if (base === '') base = el.type
      const n = counts.get(base) ?? 0
      counts.set(base, n + 1)
      const key = `${base}#${n}`
      let dom = domByKey.get(key)
      if (dom === undefined) {
        dom = makeEl(key, el.type)
        domByKey.set(key, dom)
      }
      dom.props = p
      dom.tag = el.type
      if (dom.key.startsWith('data-flow-canvas=')) {
        dom.clientWidth = opts.width
        dom.clientHeight = opts.height
      }
      if (p.ref !== undefined) {
        if (typeof p.ref === 'function') p.ref(dom)
        else if (p.ref !== null && typeof p.ref === 'object') (p.ref as { current: unknown }).current = dom
      }
      out.push({ type: el.type, props: p, el: dom })
    }
    walk(el.props?.children, out, counts)
  }

  const hooksApi: Record<string, (...args: any[]) => any> = {
    useRef(init: unknown) {
      const s = slotAt('ref')
      if (!('value' in s)) s.value = { current: init }
      return s.value
    },
    useState(init: unknown) {
      const s = slotAt('state')
      if (!('value' in s)) s.value = typeof init === 'function' ? (init as () => unknown)() : init
      const set = (v: unknown): void => {
        if (disposed) return
        const next = typeof v === 'function' ? (v as (prev: unknown) => unknown)(s.value) : v
        if (Object.is(next, s.value)) return
        s.value = next
        dirty = true
        if (!busy) commit()
      }
      return [s.value, set]
    },
    useMemo(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('memo')
      if (!('value' in s) || depsChanged(s.deps, deps)) {
        s.value = fn()
        s.deps = deps
      }
      return s.value
    },
    useCallback(fn: unknown, deps: unknown[] | undefined) {
      const s = slotAt('callback')
      if (!('value' in s) || depsChanged(s.deps, deps)) {
        s.value = fn
        s.deps = deps
      }
      return s.value
    },
    useEffect(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('effect')
      pendingEffs.push({ slot: s, fn, deps })
    },
    useLayoutEffect(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('layout')
      pendingEffs.push({ slot: s, fn, deps })
    },
  }

  function commit(): void {
    if (disposed) return
    let guard = 0
    while (guard++ < 40) {
      dirty = false
      idx = 0
      pendingEffs = []
      const nextHosts: HostNode[] = []
      const counts = new Map<string, number>()
      activeHooks = hooksApi
      busy = true
      try {
        walk(FlowCanvas({ ...props }), nextHosts, counts)
      } finally {
        busy = false
      }
      hosts = nextHosts
      const effs = pendingEffs
      pendingEffs = []
      busy = true
      try {
        for (const e of effs) {
          const s = e.slot
          if (s.mounted === true && e.deps !== undefined && !depsChanged(s.deps, e.deps)) continue
          if (typeof s.cleanup === 'function') {
            const cleanup = s.cleanup as () => void
            s.cleanup = undefined
            cleanup()
          }
          s.mounted = true
          s.deps = e.deps
          const res = e.fn()
          if (typeof res === 'function') s.cleanup = res
        }
      } finally {
        busy = false
      }
      if (!dirty) break
    }
  }

  const api = {
    get hosts(): HostNode[] {
      return hosts
    },
    canvas(): HostNode {
      const h = hosts.find((n) => n.props['data-flow-canvas'] !== undefined)
      assert.ok(h, '应渲染 [data-flow-canvas]')
      return h!
    },
    viewport(): HostNode {
      const h = hosts.find((n) => n.props['data-flow-viewport'] !== undefined)
      assert.ok(h, '应渲染 [data-flow-viewport]')
      return h!
    },
    find(pred: (h: HostNode) => boolean): HostNode | undefined {
      return hosts.find(pred)
    },
    card(id: string): HostNode {
      const h = hosts.find((n) => n.props['data-flow-node'] === id)
      assert.ok(h, `应渲染卡片 ${id}`)
      return h!
    },
    flush(): void {
      if (dirty) commit()
    },
    unmount(): void {
      disposed = true
      for (const s of hooks) {
        if (s !== undefined && typeof s.cleanup === 'function') {
          const cleanup = s.cleanup as () => void
          s.cleanup = undefined
          cleanup()
        }
      }
    },
  }

  dirty = true
  commit()
  return api
}

function pev(el: FakeEl, over: AnyProps = {}): AnyProps {
  const e: AnyProps = {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    currentTarget: el,
    target: el,
    prevented: false,
    stopped: false,
    preventDefault() {
      e.prevented = true
    },
    stopPropagation() {
      e.stopped = true
    },
    ...over,
  }
  return e
}

function mev(el: FakeEl, over: AnyProps = {}): AnyProps {
  const e: AnyProps = {
    currentTarget: el,
    target: el,
    key: '',
    prevented: false,
    stopped: false,
    preventDefault() {
      e.prevented = true
    },
    stopPropagation() {
      e.stopped = true
    },
    ...over,
  }
  return e
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const ARIA_ATTR = 'aria-label'

/* ───────────────────────────── B1 编号 chip 与标题行顺序 ───────────────────────────── */

test('r86-B1 标题行：编号 chip（data-flow-code）→ 角色 → · → 标题；14 卡各有 chip，text/title 逐项正确', () => {
  const flow = fixtureF()
  const rt = mountFlow({ flow, width: 1600, height: 480 })
  const chips = byHook(rt, 'data-flow-code')
  assert.equal(chips.length, 14)
  assert.equal(chips.length, byHook(rt, 'data-flow-node').length)
  for (const h of chips) {
    const id = textOf(h.props.children)
    assert.equal(h.props['data-flow-code'], id)
    assert.equal(h.props.title, flowCodeTitleOf(id))
    assert.equal(h.props.tabIndex, undefined, 'chip 不是可聚焦元素')
    assert.equal(h.props.role, undefined)
    assert.equal(h.props.onClick, undefined)
  }
  // 标题行子元素顺序
  for (const h of byHook(rt, 'data-flow-node')) {
    const titleLine = descendantsOf(h).find((el) => el.props['data-flow-line'] === 'title')
    assert.ok(titleLine, `${h.props['data-flow-node']} 应有 title 行`)
    const kids = titleLine.props.children as any[]
    assert.equal(kids.length, 4, '标题行恰 4 个子元素：chip/role/sep/title')
    assert.ok(kids[0].props['data-flow-code'] !== undefined, '第一个是编号 chip')
    assert.ok(kids[1].props['data-flow-node-role'] !== undefined, '第二个是角色')
    assert.ok(kids[2].props['data-flow-sep'] !== undefined, '第三个是分隔符')
    assert.ok(kids[3].props['data-flow-node-title'] !== undefined, '第四个是任务标题')
    assert.equal(textOf(kids[2].props.children), '·', '分隔符去两侧空格')
    assert.equal(kids[2].props['aria-hidden'], 'true')
  }
  const t8 = rt.card('T8')
  const t8Chip = findDesc(t8, 'data-flow-code')
  assert.ok(t8Chip)
  assert.equal(textOf(t8Chip.props.children), 'T8')
  assert.equal(t8Chip.props.title, 'T8')
  rt.unmount()
})

/* ───────────────────────────── B2 依赖标签与徽标 ───────────────────────────── */

test('r86-B2 依赖行：14 卡都有 deps 行；标签逐字正确；有上游才有 ↑N；无上游无徽标', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const expected: Record<string, string> = {
    T1: '无依赖',
    T2: '无依赖',
    T3: '无依赖',
    T4: '无依赖',
    T5: '无依赖',
    T6: '依赖 T1',
    T7: '依赖 T2',
    T8: '依赖 T3、T4',
    T9: '依赖 T6',
    T10: '依赖 T7',
    T11: '依赖 T8',
    T12: '依赖 T8',
    T13: '依赖 T8',
    T14: '依赖 T8',
  }
  assert.equal(byHook(rt, 'data-flow-node').length, 14)
  assert.equal(byHook(rt, 'data-flow-line').filter((h) => h.props['data-flow-line'] === 'deps').length, 14)
  for (const [id, text] of Object.entries(expected)) {
    const card = rt.card(id)
    const depsLine = descendantsOf(card).find((el) => el.props['data-flow-line'] === 'deps')
    assert.ok(depsLine, `${id} 应有 data-flow-line="deps"`)
    const label = findDesc(card, 'data-flow-deps')
    assert.ok(label, `${id} 应有 [data-flow-deps]`)
    assert.equal(textOf(label.props.children), text, `${id} deps 文本`)
    const badge = findDesc(card, 'data-flow-dep')
    const hasUp = !text.startsWith('无依赖')
    assert.equal(badge !== undefined, hasUp, `${id} 徽标存在性`)
    assert.equal(descendantsOf(depsLine).filter((el) => el.props['data-flow-dep'] !== undefined).length, hasUp ? 1 : 0)
  }
  rt.unmount()
})

/* ───────────────────────────── B3 ↑N 徽标位置/文案/pending ───────────────────────────── */

test('r86-B3 ↑N 在依赖行不在 meta；T8=↑2 pending 0 且 title 完整；pending 夹具 ↑1 pending 1', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const t8 = rt.card('T8')
  const badge = findDesc(t8, 'data-flow-dep')!
  assert.ok(badge)
  assert.equal(textOf(badge.props.children), '↑2')
  assert.equal(badge.props['data-pending'], '0')
  assert.equal(badge.props.title, '上游：T3、T4（均已完成）')
  assert.equal(badge.props['aria-hidden'], 'true')
  const badgeHost = byHook(rt, 'data-flow-dep').find((h) => h.props['data-flow-dep'] !== undefined && textOf(h.props.children) === '↑2')
  assert.ok(badgeHost)
  // ↑N 不在 meta 行
  for (const h of byHook(rt, 'data-flow-node')) {
    const metaLine = descendantsOf(h).find((el) => el.props['data-flow-line'] === 'meta')
    assert.ok(metaLine)
    assert.equal(
      descendantsOf({ type: 'span', props: metaLine.props, el: h.el }).filter((el) => el.props['data-flow-dep'] !== undefined).length,
      0,
      `${h.props['data-flow-node']} 的 meta 行不得含 data-flow-dep`,
    )
  }
  rt.unmount()

  const rt2 = mountFlow({ flow: fixturePending(), width: 1600, height: 480 })
  const p2 = rt2.card('P2')
  const badge2 = findDesc(p2, 'data-flow-dep')!
  assert.ok(badge2)
  assert.equal(textOf(badge2.props.children), '↑1')
  assert.equal(badge2.props['data-pending'], '1')
  assert.equal(badge2.props.title, '上游：P1（1 项未完成）')
  const label2 = findDesc(p2, 'data-flow-deps')!
  assert.equal(textOf(label2.props.children), '依赖 P1')
  assert.equal(label2.props.title, '依赖 P1（共 1 项，1 项未完成）')
  const meta2 = descendantsOf(p2).find((el) => el.props['data-flow-line'] === 'meta')
  assert.ok(meta2)
  rt2.unmount()

  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  assert.ok(css.includes('[data-flow-dep][data-pending]:not([data-pending="0"])'))
  assert.ok(
    cssRuleBlock(css, '[data-region="task-flow"] [data-flow-dep][data-pending]:not([data-pending="0"])').includes(
      'var(--dsw-alias-state-warn-primary',
    ),
  )
})

/* ───────────────────────────── B4 卡片 title / aria-label ───────────────────────────── */

test('r86-B4 卡片 title/aria：新后缀逐字，无旧「上游 N 项」拼接式；pending 含 1 项未完成', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const layout = flowLayoutOf(fixtureF(), 1600)
  const cardT8 = layout.nodes.find((c) => c.node.id === 'T8')!
  const t8 = rt.card('T8')
  assert.ok(String(t8.props.title).endsWith('；依赖 T3、T4（均已完成）'), `T8 title: ${t8.props.title}`)
  assert.ok(String(t8.props[ARIA_ATTR]).endsWith('，依赖 T3、T4（共 2 项，均已完成）'), `T8 aria: ${t8.props[ARIA_ATTR]}`)
  assert.ok(String(t8.props[ARIA_ATTR]).startsWith('T8：'), 'aria 以编号开头')
  assert.equal(cardT8.dependencySummary, '依赖 T3、T4（均已完成）')
  const t1 = rt.card('T1')
  assert.ok(String(t1.props.title).endsWith('；无依赖'), `T1 title: ${t1.props.title}`)
  assert.ok(String(t1.props[ARIA_ATTR]).endsWith('，无依赖'), `T1 aria: ${t1.props[ARIA_ATTR]}`)
  for (const h of byHook(rt, 'data-flow-node')) {
    assert.equal(/上游\s*\d+\s*项/.test(String(h.props.title)), false, `${h.props['data-flow-node']} title 不得旧拼接`)
    assert.equal(/上游\s*\d+\s*项/.test(String(h.props[ARIA_ATTR])), false, `${h.props['data-flow-node']} aria 不得旧拼接`)
    assert.equal(/，\d+\s*项未完成$/.test(String(h.props[ARIA_ATTR])), false, 'aria 不得旧 pending 后缀')
  }
  rt.unmount()

  const rt2 = mountFlow({ flow: fixturePending(), width: 1600, height: 480 })
  const p2 = rt2.card('P2')
  assert.ok(String(p2.props.title).endsWith('；依赖 P1（1 项未完成）'), `P2 title: ${p2.props.title}`)
  assert.ok(String(p2.props[ARIA_ATTR]).includes('1 项未完成'), `P2 aria: ${p2.props[ARIA_ATTR]}`)
  assert.ok(String(p2.props[ARIA_ATTR]).endsWith('，依赖 P1（共 1 项，1 项未完成）'))
  rt2.unmount()
})

/* ───────────────────────────── B5 图例 ───────────────────────────── */

test('r86-B5 图例：F 顺序 levels→containers→adjacent→solid→dashed 且 title 以「；」连接；环/无依赖/空态条件正确', () => {
  const adjacentText = '箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」'
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const legend = rt.find((h) => h.props['data-flow-legend'] !== undefined)!
  assert.ok(legend)
  const spanOrder = rt.hosts
    .filter((h) =>
      h.props['data-legend-levels'] !== undefined ||
      h.props['data-legend-containers'] !== undefined ||
      h.props['data-legend-adjacent'] !== undefined ||
      h.props['data-legend-line'] !== undefined,
    )
    .map((h) =>
      h.props['data-legend-levels'] !== undefined
        ? 'levels'
        : h.props['data-legend-containers'] !== undefined
          ? 'containers'
          : h.props['data-legend-adjacent'] !== undefined
            ? 'adjacent'
            : `line:${h.props['data-legend-line']}`,
    )
  assert.deepEqual(spanOrder, ['levels', 'containers', 'adjacent', 'line:solid', 'line:dashed'])
  const adjacent = rt.find((h) => h.props['data-legend-adjacent'] !== undefined)!
  assert.equal(textOf(adjacent.props.children), adjacentText)
  assert.equal(
    legend.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )
  rt.unmount()

  // 环夹具：有依赖、无相邻层线 → 有 adjacent，无 solid/dashed
  const rtRing = mountFlow({ flow: fixtureRing(), width: 1600, height: 480 })
  const ringLegend = rtRing.find((h) => h.props['data-flow-legend'] !== undefined)!
  assert.ok(ringLegend)
  assert.ok(rtRing.find((h) => h.props['data-legend-adjacent'] !== undefined))
  assert.equal(rtRing.find((h) => h.props['data-legend-line'] !== undefined), undefined)
  assert.equal(String(ringLegend.props.title).includes('实线'), false)
  assert.ok(String(ringLegend.props.title).includes(adjacentText))
  rtRing.unmount()

  // 无依赖夹具：无 adjacent、无线型段
  const rtNo = mountFlow({ flow: fixtureNoDeps(), width: 1600, height: 480 })
  const noLegend = rtNo.find((h) => h.props['data-flow-legend'] !== undefined)!
  assert.ok(noLegend)
  assert.equal(rtNo.find((h) => h.props['data-legend-adjacent'] !== undefined), undefined)
  assert.equal(rtNo.find((h) => h.props['data-legend-line'] !== undefined), undefined)
  assert.equal(String(noLegend.props.title).includes('箭头只连相邻层'), false)
  rtNo.unmount()

  // 空计划：无 legend
  const rtEmpty = mountFlow({ flow: flowOf([]), width: 1600, height: 480 })
  assert.equal(rtEmpty.find((h) => h.props['data-flow-legend'] !== undefined), undefined)
  rtEmpty.unmount()
})

/* ───────────────────────────── B6 画布 aria ───────────────────────────── */

test('r86-B6 画布 aria：相邻层句/线型句按 hasDeps/hasLinks 出现，canPan 后缀仍最后，空态不变', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const label = String(rt.canvas().props[ARIA_ATTR])
  assert.ok(
    label.includes('；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成'),
    label,
  )
  assert.ok(label.indexOf('箭头只连相邻层') < label.indexOf('实线箭头表示上游已完成'))
  rt.unmount()

  const rtRing = mountFlow({ flow: fixtureRing(), width: 1600, height: 480 })
  const ringLabel = String(rtRing.canvas().props[ARIA_ATTR])
  assert.ok(ringLabel.includes('；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里'))
  assert.equal(ringLabel.includes('实线箭头表示上游已完成'), false)
  rtRing.unmount()

  const rtNo = mountFlow({ flow: fixtureNoDeps(), width: 1600, height: 480 })
  const noLabel = String(rtNo.canvas().props[ARIA_ATTR])
  assert.equal(noLabel.includes('箭头只连相邻层'), false)
  assert.equal(noLabel.includes('实线箭头表示上游已完成'), false)
  rtNo.unmount()

  const rtPan = mountFlow({ flow: fixtureF(), width: 320, height: 480 })
  const panLabel = String(rtPan.canvas().props[ARIA_ATTR])
  assert.ok(panLabel.endsWith('；可拖动平移，方向键移动，Home 键复位'), panLabel)
  rtPan.unmount()

  const rtEmpty = mountFlow({ flow: flowOf([]), width: 1600, height: 480 })
  assert.equal(String(rtEmpty.canvas().props[ARIA_ATTR]), '依赖流程图，暂无任务')
  rtEmpty.unmount()
})

/* ───────────────────────────── B7 只画相邻层 path ───────────────────────────── */

test('r86-B7 只渲染相邻层容器 path：F=5 条 kind∈straight|down、层级差 1；夹具 G=3 条且无跨层/环边', () => {
  const flow = fixtureF()
  const layout = flowLayoutOf(flow, 1600)
  const rt = mountFlow({ flow, width: 1600, height: 480 })
  const paths = byHook(rt, 'data-flow-stage-link')
  assert.equal(paths.length, 5)
  assert.equal(paths.length, layout.stageLinks.length)
  for (const p of paths) {
    const kind = p.props['data-flow-link-kind']
    assert.ok(kind === 'straight' || kind === 'down', `kind=${kind}`)
    assert.equal(Number(p.props['data-flow-link-to-level']) - Number(p.props['data-flow-link-from-level']), 1)
    const key = p.props['data-flow-stage-link']
    const expected = layout.stageLinks.find((l) => l.key === key)!
    assert.ok(expected, `path key ${key} 应在 layout.stageLinks`)
    assert.equal(p.props.d, expected.d)
  }
  assert.equal(paths.filter((p) => p.props['data-flow-link-kind'] === 'span').length, 0)
  assert.equal(paths.filter((p) => p.props['data-flow-link-kind'] === 'same').length, 0)
  rt.unmount()

  const g = fixtureG()
  const rtG = mountFlow({ flow: g, width: 1600, height: 480 })
  const gPaths = byHook(rtG, 'data-flow-stage-link')
  assert.equal(gPaths.length, 3)
  const pairs = gPaths.map((p) => `${p.props['data-flow-link-from']}->${p.props['data-flow-link-to']}`).sort()
  assert.deepEqual(pairs, ['A->B', 'B->C', 'C->D'])
  for (const p of gPaths) {
    assert.equal(Number(p.props['data-flow-link-to-level']) - Number(p.props['data-flow-link-from-level']), 1)
  }
  for (const forbidden of ['A->C', 'E->F', 'F->E']) {
    assert.equal(pairs.includes(forbidden), false, `不得画 ${forbidden}`)
  }
  rtG.unmount()
})

/* ───────────────────────────── B8 样式契约 ───────────────────────────── */

test('r86-B8 样式：chip/deps/role/duration/node 规则与图例字体表；删除 non-running tertiary；无 font-size；卡片高 76', () => {
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const T = '[data-region="task-flow"]'
  const block = (sel: string): string => cssRuleBlock(css, sel)
  const need = (sel: string, parts: string[]): void => {
    const b = block(sel)
    assert.ok(b.length > 0, `应有规则 ${sel}`)
    for (const part of parts) assert.ok(b.includes(part), `${sel} 应包含 ${part}`)
  }
  need(`${T} [data-flow-line="title"] [data-flow-code]`, [
    'height: 16px',
    'max-width: 48px',
    'padding: 0 4px',
    'border-radius: 4px',
    'font: var(--dsw-font-xxxs-11',
    'text-overflow: ellipsis',
  ])
  need(`${T} [data-flow-line="deps"]`, ['height: 16px', 'gap: 4px', 'font: var(--dsw-font-xxxs-11'])
  need(`${T} [data-flow-node-role]`, ['max-width: 32%'])
  need(`${T} [data-flow-line="meta"] [data-cell="duration"]`, ['min-width: 0', 'text-overflow: ellipsis'])
  need(`${T} [data-flow-node]`, ['justify-content: flex-start'])
  need(`${T} [data-flow-line="deps"] [data-flow-deps]`, ['text-overflow: ellipsis', 'font: var(--dsw-font-xxxs-11'])
  // 图例字体选择器表含 data-legend-adjacent
  const legendIdx = css.indexOf('[data-flow-legend] [data-legend-levels],')
  assert.ok(legendIdx > 0)
  const legendRule = css.slice(legendIdx, css.indexOf('}', legendIdx) + 1)
  assert.ok(legendRule.includes('[data-legend-adjacent]'), '相邻层图例段并入图例字体表')
  assert.ok(legendRule.includes('font: var(--dsw-font-xxxs-11'))
  // non-running duration tertiary 规则已删
  assert.equal(css.includes('[data-duration-state]:not([data-duration-state="running"])'), false)
  // 该段不写 font-size
  const flowStart = css.indexOf(`${T} {`)
  const flowEnd = css.indexOf('[data-memory-list]', flowStart)
  const flowCss = flowStart >= 0 ? css.slice(flowStart, flowEnd > flowStart ? flowEnd : undefined) : ''
  assert.equal(/font-size\s*:/.test(flowCss), false, 'task-flow 段不得写 font-size')
  assert.equal(/rgba\(/.test(flowCss), false, 'task-flow 段不得写 rgba()')
  // 渲染卡片 inline style height=76
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  for (const h of byHook(rt, 'data-flow-node')) {
    assert.equal(h.props.style.height, 76)
  }
  rt.unmount()
})

/* ───────────────────────────── B9 交互不回归 ───────────────────────────── */

test('r86-B9 交互：点击语义不变、↗ 不可用隐藏；拖动阈值/键盘/复位；focus T14 平息到 -517/-391；无新增可聚焦子节点', async () => {
  // 点击：无成员 → 交不可跳原因 + 选中
  const selected: string[] = []
  const jumps: any[] = []
  const rt = mountFlow({
    flow: fixtureF(),
    width: 1600,
    height: 480,
    onSelectTask: (id) => selected.push(id),
    onJump: (j) => jumps.push(j),
  })
  const card = rt.card('T1')
  card.props.onClick(mev(card.el))
  assert.deepEqual(selected, ['T1'])
  assert.equal(jumps.length, 1)
  assert.equal(jumps[0].available, false)
  assert.equal(card.props['data-member-jump'], 'unavailable')
  // 子节点均非可聚焦/可点击/role
  for (const h of byHook(rt, 'data-flow-node')) {
    for (const el of descendantsOf(h)) {
      assert.equal(el.props.tabIndex, undefined, '子元素不得可聚焦')
      assert.equal(el.props.onClick, undefined, '子元素不得可点击')
      assert.notEqual(el.props.role, 'button')
    }
  }
  rt.unmount()

  // 有可跳成员 → onJump 且不选中
  const selected2: string[] = []
  const jumps2: any[] = []
  const rt2 = mountFlow({
    flow: fixtureF(),
    width: 1600,
    height: 480,
    members: [memberOf({ memberId: 'm-T1', roleId: 'a', taskId: 'T1' })],
    onSelectTask: (id) => selected2.push(id),
    onJump: (j) => jumps2.push(j),
  })
  const t1 = rt2.card('T1')
  assert.equal(t1.props['data-member-jump'], 'available')
  assert.equal(t1.props['data-member-id'], 'm-T1')
  t1.props.onClick(mev(t1.el))
  assert.equal(jumps2.length, 1)
  assert.equal(jumps2[0].available, true)
  assert.deepEqual(selected2, [])
  rt2.unmount()

  // 拖动/键盘/复位 @320
  const flow = fixtureF()
  const layout = flowLayoutOf(flow, 320)
  const bounds = flowPanMaxOf(layout.width, layout.height, 320, 480)
  const rt3 = mountFlow({ flow, width: 320, height: 480 })
  const canvas = rt3.canvas()
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(canvas.props.tabIndex, 0)
  assert.equal(rt3.viewport().el.style.transform, undefined)
  let reset = rt3.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, true)
  // <4px 不写 transform、不捕获指针、不吞 click
  canvas.props.onPointerDown(pev(canvas.el, { clientX: 100, clientY: 100 }))
  rt3.canvas().props.onPointerMove(pev(canvas.el, { clientX: 103, clientY: 100 }))
  assert.equal(rt3.viewport().el.style.transform, undefined)
  assert.equal(rt3.canvas().props['data-dragging'], 'false')
  assert.deepEqual(rt3.canvas().el.pointerCaptureCalls, [])
  rt3.canvas().props.onPointerUp(pev(canvas.el, { clientX: 103, clientY: 100 }))
  const pass = mev(rt3.canvas().el)
  rt3.canvas().props.onClickCapture(pass)
  assert.equal(pass.prevented, false)
  // ≥4px 1:1 跟随 + 夹紧
  rt3.canvas().props.onPointerDown(pev(canvas.el, { clientX: 200, clientY: 200 }))
  rt3.canvas().props.onPointerMove(pev(canvas.el, { clientX: 180, clientY: 190 }))
  assert.equal(rt3.canvas().props['data-dragging'], 'true')
  assert.equal(rt3.viewport().el.style.transform, 'translate3d(-20px, -10px, 0)')
  assert.deepEqual(rt3.canvas().el.pointerCaptureCalls, [1])
  rt3.canvas().props.onPointerMove(pev(canvas.el, { clientX: -2000, clientY: -2000 }))
  assert.equal(rt3.viewport().el.style.transform, `translate3d(${-bounds.maxX}px, ${-bounds.maxY}px, 0)`)
  rt3.canvas().props.onPointerUp(pev(canvas.el, { clientX: -2000, clientY: -2000 }))
  const cap1 = mev(rt3.canvas().el)
  rt3.canvas().props.onClickCapture(cap1)
  assert.equal(cap1.prevented, true)
  const cap2 = mev(rt3.canvas().el)
  rt3.canvas().props.onClickCapture(cap2)
  assert.equal(cap2.prevented, false)
  // 复位按钮
  reset = rt3.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, false)
  rt3.canvas().el.focused = false
  reset.props.onClick(mev(reset.el))
  assert.equal(rt3.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  assert.equal(rt3.canvas().el.focused, true)
  await delay(230)
  // 键盘步进 24 / Home
  rt3.canvas().props.onKeyDown(mev(rt3.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt3.viewport().el.style.transform, `translate3d(0px, -${FLOW_KEY_STEP}px, 0)`)
  rt3.canvas().props.onKeyDown(mev(rt3.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt3.viewport().el.style.transform, `translate3d(0px, -${FLOW_KEY_STEP * 2}px, 0)`)
  rt3.canvas().props.onKeyDown(mev(rt3.canvas().el, { key: 'ArrowUp' }))
  assert.equal(rt3.viewport().el.style.transform, `translate3d(0px, -${FLOW_KEY_STEP}px, 0)`)
  const home = mev(rt3.canvas().el, { key: 'Home' })
  rt3.canvas().props.onKeyDown(home)
  assert.equal(home.prevented, true)
  assert.equal(rt3.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  await delay(230)
  // focus T14 → 揭示平移 -517/-391（@320）
  const cardT14 = layout.nodes.find((c) => c.node.id === 'T14')!
  rt3.card('T14').props.onFocus()
  const expected = flowRevealPan({ x: 0, y: 0 }, bounds, { x: cardT14.x, y: cardT14.y, width: cardT14.width, height: cardT14.height }, { width: 320, height: 480 })
  assert.deepEqual(expected, { x: -517, y: -391 })
  assert.equal(rt3.viewport().el.style.transform, 'translate3d(-517px, -391px, 0)')
  rt3.unmount()
})

/* ───────────────────────────── B10 禁止残留 ───────────────────────────── */

test('r86-B10 禁止残留：无 span/same link kind、无 FLOW_PAD_ROUTE_X、无旧 dep 拼接；新钩子只在 FlowCanvas', () => {
  const canvasSrc = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const vmSrc = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  assert.equal(/'span'|"span"/.test(canvasSrc), false, 'FlowCanvas 不得出现 span kind 字面')
  assert.equal(/'same'|"same"/.test(canvasSrc), false, 'FlowCanvas 不得出现 same kind 字面')
  assert.equal(canvasSrc.includes('FLOW_PAD_ROUTE_X'), false)
  assert.equal(vmSrc.includes('FLOW_PAD_ROUTE_X'), false)
  assert.equal(vmSrc.includes("'span'") || vmSrc.includes('"span"'), false, 'viewmodel 不得出现 span kind 字面')
  assert.equal(vmSrc.includes("'same'") || vmSrc.includes('"same"'), false, 'viewmodel 不得出现 same kind 字面')
  assert.equal(canvasSrc.includes('data-flow-link-kind="span"'), false)
  assert.equal(canvasSrc.includes('data-flow-link-kind="same"'), false)
  // 旧 dep 拼接式（`，上游 ${…} 项`）已移除
  assert.equal(/，上游\s*\$\{/.test(canvasSrc), false)
  assert.equal(canvasSrc.includes('上游 ${card.upstream.join'), false)
  // 新钩子在 FlowCanvas 出现
  for (const hook of ['data-flow-code', 'data-flow-line="deps"', 'data-flow-deps', 'data-legend-adjacent']) {
    assert.ok(canvasSrc.includes(hook), `FlowCanvas 应含 ${hook}`)
  }
  // 旧 data-flow-node-id 不回归
  assert.equal(canvasSrc.includes('data-flow-node-id'), false)
})
