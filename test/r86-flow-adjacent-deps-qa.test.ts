/**
 * r86 QA 独立验收：依赖层级流程图「只连相邻层」+ 卡片「依赖 …」标签 + 卡片自身编号 + 几何/平移/a11y。
 *
 * 口径：docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md（AC1–AC8）
 * 夹具：自建 Q（20 节点 / 16 边，r86q-* 前缀）与各退化小夹具；不复用实现方测试里的夹具函数。
 * 期望值：层/容器/卡片/箭头几何、依赖文案均按设计公式独立重算后写死为字面量（见各表）。
 * 结构：自建最小 React hooks + 假 DOM 运行时（transpile FlowCanvas.tsx 后真调事件处理器）。
 * 运行：node --test test/r86-flow-adjacent-deps-qa.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import * as vm from '../src/client/viewmodel.ts'
import type { FlowLayout } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 独立夹具 ───────────────────────────── */

function qNode(id: string, role: string, patch: Partial<FlowNodeView> = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status: 'done',
    roleId: `r86q-${role}`,
    roleName: `r86q 角色${role.replace(/^r/, '')}`,
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration: { state: 'not-started', text: '—' },
    ...patch,
  } as FlowNodeView
}

function buildFlow(nodes: FlowNodeView[], edges: FlowEdgeView[]): FlowView {
  return { nodes, edges, columns: 0, rows: 0 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function emptyFlow(): FlowView {
  return { nodes: [], edges: [], columns: 0, rows: 0 }
}

/** Q 夹具图：4 层（3+3+3+1 容器）；含跨层捷径 a→o、同层入边 j→r、同层环 s↔t、一条未完成入边 d→j。 */
const Q_NODES: Array<[string, string]> = [
  ['a', 'r1'], ['b', 'r1'], ['c', 'r2'], ['d', 'r2'], ['e', 'r2'], ['f', 'r3'], ['g', 'r3'],
  ['h', 'r1'], ['i', 'r1'], ['j', 'r2'], ['k', 'r4'], ['l', 'r4'],
  ['m', 'r1'], ['n', 'r1'], ['o', 'r4'], ['p', 'r4'], ['q', 'r5'], ['r', 'r5'],
  ['s', 'r5'], ['t', 'r5'],
]

/** [from, to, upstreamDone] —— 首现顺序即 upstream 顺序。 */
const Q_EDGES: Array<[string, string, boolean]> = [
  ['a', 'h', true], ['b', 'i', true], ['c', 'j', true], ['d', 'j', false],
  ['g', 'k', true], ['g', 'l', true],
  ['h', 'm', true], ['i', 'n', true], ['j', 'o', true], ['j', 'p', true], ['j', 'q', true], ['j', 'r', true],
  ['a', 'o', true], ['s', 't', true], ['t', 's', true], ['e', 'r', true],
]

function qFlow(): FlowView {
  return buildFlow(
    Q_NODES.map(([id, role]) => qNode(`r86q-${id}`, role)),
    Q_EDGES.map(([from, to, done]) => edge(`r86q-${from}`, `r86q-${to}`, done)),
  )
}

/** 每个节点的期望依赖（独立手算：首现顺序、去重、含跨层/同层、不含自环/悬空）。 */
const Q_DEPS: Record<string, { ids: string[]; pending: number }> = (() => {
  const map: Record<string, { ids: string[]; pending: number }> = {}
  for (const [id] of Q_NODES) map[id] = { ids: [], pending: 0 }
  for (const [from, to, done] of Q_EDGES) {
    const entry = map[to]!
    entry.ids.push(`r86q-${from}`)
    if (!done) entry.pending += 1
  }
  return map
})()

/** 层行 [y, height, count, containerCount] —— 按设计常量独立重算。 */
const Q_LEVELS_320 = [[12, 328, 7, 3], [368, 240, 5, 3], [636, 240, 6, 3], [904, 240, 2, 1]]

/** 容器 [key, x, y, width, height, cols, rows, count]。 */
const Q_STAGES_320: Array<[string, number, number, number, number, number, number, number]> = [
  ['stage:0:0:r86q-r1', 12, 38, 258, 214, 1, 2, 2],
  ['stage:0:1:r86q-r2', 298, 38, 258, 302, 1, 3, 3],
  ['stage:0:2:r86q-r3', 584, 38, 258, 214, 1, 2, 2],
  ['stage:1:0:r86q-r1', 12, 394, 258, 214, 1, 2, 2],
  ['stage:1:1:r86q-r2', 298, 394, 258, 126, 1, 1, 1],
  ['stage:1:2:r86q-r4', 584, 394, 258, 214, 1, 2, 2],
  ['stage:2:0:r86q-r1', 12, 662, 258, 214, 1, 2, 2],
  ['stage:2:1:r86q-r4', 298, 662, 258, 214, 1, 2, 2],
  ['stage:2:2:r86q-r5', 584, 662, 258, 214, 1, 2, 2],
  ['stage:3:0:r86q-r5', 12, 930, 258, 214, 1, 2, 2],
]

/** 卡片 [shortId, x, y, width, height, row, col]。 */
const Q_CARDS_320: Array<[string, number, number, number, number, number, number]> = [
  ['a', 21, 79, 240, 76, 0, 0], ['b', 21, 167, 240, 76, 1, 0],
  ['c', 307, 79, 240, 76, 0, 0], ['d', 307, 167, 240, 76, 1, 0], ['e', 307, 255, 240, 76, 2, 0],
  ['f', 593, 79, 240, 76, 0, 0], ['g', 593, 167, 240, 76, 1, 0],
  ['h', 21, 435, 240, 76, 0, 0], ['i', 21, 523, 240, 76, 1, 0], ['j', 307, 435, 240, 76, 0, 0],
  ['k', 593, 435, 240, 76, 0, 0], ['l', 593, 523, 240, 76, 1, 0],
  ['m', 21, 703, 240, 76, 0, 0], ['n', 21, 791, 240, 76, 1, 0], ['o', 307, 703, 240, 76, 0, 0],
  ['p', 307, 791, 240, 76, 1, 0], ['q', 593, 703, 240, 76, 0, 0], ['r', 593, 791, 240, 76, 1, 0],
  ['s', 21, 971, 240, 76, 0, 0], ['t', 21, 1059, 240, 76, 1, 0],
]

/** 箭头（容器级、只相邻层）：[fromStage, toStage, kind, fromLevel, toLevel, d@320, d@1600, edges, upstreamDone]。 */
const Q_LINKS: Array<{
  fromStage: string
  toStage: string
  kind: 'straight' | 'down'
  fromLevel: number
  toLevel: number
  fromCol: number
  toCol: number
  d320: string
  d1600: string
  edges: string[]
  upstreamDone: boolean
  fromTask: string
  toTask: string
}> = [
  {
    fromStage: 'stage:0:0:r86q-r1', toStage: 'stage:1:0:r86q-r1', kind: 'straight',
    fromLevel: 0, toLevel: 1, fromCol: 0, toCol: 0,
    d320: 'M 141 252 L 141 394', d1600: 'M 265.34 252 L 265.34 306',
    edges: ['r86q-a->r86q-h', 'r86q-b->r86q-i'], upstreamDone: true,
    fromTask: 'r86q-a', toTask: 'r86q-h',
  },
  {
    fromStage: 'stage:0:1:r86q-r2', toStage: 'stage:1:1:r86q-r2', kind: 'straight',
    fromLevel: 0, toLevel: 1, fromCol: 1, toCol: 1,
    d320: 'M 427 340 L 427 394', d1600: 'M 800.01 252 L 800.01 306',
    edges: ['r86q-c->r86q-j', 'r86q-d->r86q-j'], upstreamDone: false,
    fromTask: 'r86q-c', toTask: 'r86q-j',
  },
  {
    fromStage: 'stage:0:2:r86q-r3', toStage: 'stage:1:2:r86q-r4', kind: 'straight',
    fromLevel: 0, toLevel: 1, fromCol: 2, toCol: 2,
    d320: 'M 713 252 L 713 394', d1600: 'M 1334.67 252 L 1334.67 306',
    edges: ['r86q-g->r86q-k', 'r86q-g->r86q-l'], upstreamDone: true,
    fromTask: 'r86q-g', toTask: 'r86q-k',
  },
  {
    fromStage: 'stage:1:0:r86q-r1', toStage: 'stage:2:0:r86q-r1', kind: 'straight',
    fromLevel: 1, toLevel: 2, fromCol: 0, toCol: 0,
    d320: 'M 141 608 L 141 662', d1600: 'M 265.34 432 L 265.34 486',
    edges: ['r86q-h->r86q-m', 'r86q-i->r86q-n'], upstreamDone: true,
    fromTask: 'r86q-h', toTask: 'r86q-m',
  },
  {
    fromStage: 'stage:1:1:r86q-r2', toStage: 'stage:2:1:r86q-r4', kind: 'straight',
    fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 1,
    d320: 'M 427 520 L 427 662', d1600: 'M 800.01 432 L 800.01 486',
    edges: ['r86q-j->r86q-o', 'r86q-j->r86q-p'], upstreamDone: true,
    fromTask: 'r86q-j', toTask: 'r86q-o',
  },
  {
    fromStage: 'stage:1:1:r86q-r2', toStage: 'stage:2:2:r86q-r5', kind: 'down',
    fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 2,
    d320: 'M 427 520 V 622 H 713 V 662', d1600: 'M 800.01 432 V 446 H 1334.67 V 486',
    edges: ['r86q-j->r86q-q', 'r86q-j->r86q-r'], upstreamDone: true,
    fromTask: 'r86q-j', toTask: 'r86q-q',
  },
]

function ringFlow(): FlowView {
  return buildFlow(
    [qNode('ra', 'rx'), qNode('rb', 'ry'), qNode('rc', 'rx'), qNode('rd', 'rz')],
    [edge('ra', 'rb'), edge('rb', 'ra'), edge('ra', 'rc')],
  )
}

/* ───────────────────────────── 最小 React 运行时 / 假 DOM ───────────────────────────── */

type AnyProps = Record<string, any>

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

interface RNode {
  tag: unknown
  props: AnyProps
}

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
  'data-flow-stage-link',
  'data-flow-node',
  'data-flow-legend',
  'data-legend-levels',
  'data-legend-containers',
  'data-legend-adjacent',
  'data-legend-line',
  'data-flow-empty',
  'data-flow-deps',
  'data-flow-dep',
  'data-flow-code',
  'data-flow-node-role',
  'data-flow-node-title',
  'data-flow-line',
  'data-flow-status-icon',
  'data-flow-status',
  'data-flow-sep',
  'data-flow-node-jump',
  'data-flow-stage-name',
  'data-flow-stage-count',
  'data-flow-stage-icon',
]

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
  useId: () => ':r86qa:',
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

interface RuntimeOptions {
  flow: FlowView
  width: number
  height: number
  onSelectTask?: (id: string) => void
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
        if (selector === '[data-flow-node]' && el.props['data-flow-node'] !== undefined) return el
        return null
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
    update(next: Partial<RuntimeOptions>): void {
      Object.assign(props, next)
      dirty = true
      commit()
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

function byHook(rt: { hosts: HostNode[] }, hook: string): HostNode[] {
  return rt.hosts.filter((h) => h.props[hook] !== undefined)
}

function textOfProps(node: unknown): string {
  const pieces: string[] = []
  const walkText = (v: unknown): void => {
    if (typeof v === 'string' || typeof v === 'number') {
      pieces.push(String(v))
      return
    }
    if (Array.isArray(v)) {
      v.forEach(walkText)
      return
    }
    if (v !== null && typeof v === 'object' && 'props' in (v as { props?: unknown })) {
      walkText((v as { props: { children?: unknown } }).props.children)
    }
  }
  walkText(node)
  return pieces.join('')
}

/** 展开已渲染宿主节点的 React 子元素树（只用于取 props / 文本，不再调组件）。 */
function reactDescendants(node: unknown, out: RNode[] = []): RNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) reactDescendants(child, out)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') return out
  if (typeof node === 'object' && 'props' in (node as RNode)) {
    const typed = node as RNode
    out.push(typed)
    reactDescendants(typed.props.children, out)
  }
  return out
}

function pev(el: FakeEl, over: AnyProps = {}): AnyProps {
  const e: AnyProps = {
    button: 0,
    isPrimary: true,
    pointerId: 7,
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

/* ───────────────────────────── QA-R86-01 几何 ───────────────────────────── */

test('QA-R86-01 相邻层布局几何：Q 夹具 @320/@1600 逐值等于独立重算表，且纯函数无副作用', () => {
  const flow = qFlow()
  const l320 = vm.flowLayoutOf(flow, 320)
  const l1600 = vm.flowLayoutOf(flow, 1600)
  assert.deepEqual(vm.flowLayoutOf(flow, 320), l320, 'flowLayoutOf 必须确定且不修改输入')
  assert.equal(flow.nodes.length, 20)
  assert.equal(flow.edges.length, 16)

  assert.equal(l320.width, 854)
  assert.equal(l320.height, 1156)
  assert.equal(l1600.width, 1600)
  assert.equal(l1600.height, 804)

  assert.deepEqual(l320.levels.map((l) => [l.y, l.height, l.count, l.containerCount]), Q_LEVELS_320)
  assert.deepEqual(l320.levels.map((l) => l.level), [0, 1, 2, 3])
  assert.deepEqual(l320.levels.map((l) => l.key), ['tier:0', 'tier:1', 'tier:2', 'tier:3'])

  const stripStages = (lv: FlowLayout) =>
    lv.stages.map((s) => [s.key, s.x, s.y, s.width, s.height, s.cols, s.rows, s.count])
  assert.deepEqual(stripStages(l320), Q_STAGES_320)
  const stripCards = (lv: FlowLayout) =>
    lv.nodes.map((c) => [c.node.id.replace('r86q-', ''), c.x, c.y, c.width, c.height, c.row, c.col])
  assert.deepEqual(stripCards(l320), Q_CARDS_320)
  assert.deepEqual(l320.nodes.map((c) => c.node.id.replace('r86q-', '')), Q_NODES.map(([id]) => id))

  // 卡片自身编号字段
  for (const card of l320.nodes) {
    assert.equal(card.codeText, card.node.id)
    assert.equal(card.codeTitle, card.node.id)
  }

  // 独立重算不变量（两支宽度都跑）
  for (const [lv, W] of [[l320, 320], [l1600, 1600]] as Array<[FlowLayout, number]>) {
    assertLayoutInvariants(lv, W)
  }

  // @1600：容器列宽均分（C=1576,K=3 → 506.67），n=3 的容器双列
  assert.deepEqual(
    l1600.stages.map((s) => [s.key, s.x, s.cols, s.rows]),
    [
      ['stage:0:0:r86q-r1', 12, 2, 1],
      ['stage:0:1:r86q-r2', 546.67, 2, 2],
      ['stage:0:2:r86q-r3', 1081.33, 2, 1],
      ['stage:1:0:r86q-r1', 12, 2, 1],
      ['stage:1:1:r86q-r2', 546.67, 1, 1],
      ['stage:1:2:r86q-r4', 1081.33, 2, 1],
      ['stage:2:0:r86q-r1', 12, 2, 1],
      ['stage:2:1:r86q-r4', 546.67, 2, 1],
      ['stage:2:2:r86q-r5', 1081.33, 2, 1],
      ['stage:3:0:r86q-r5', 12, 2, 1],
    ],
  )
  const spot = (lv: FlowLayout, id: string) => {
    const c = lv.nodes.find((n) => n.node.id === id)!
    return [c.x, c.y, c.width]
  }
  assert.deepEqual(spot(l1600, 'r86q-d'), [803.01, 79, 241.34])
  assert.deepEqual(spot(l1600, 'r86q-e'), [555.67, 167, 241.34])
  assert.deepEqual(spot(l1600, 'r86q-j'), [555.67, 347, 488.67])
  assert.deepEqual(spot(l1600, 'r86q-l'), [1337.67, 347, 241.34])
  assert.deepEqual(spot(l1600, 'r86q-t'), [268.34, 707, 241.34])

  // 非整像素输入：floor 后再算；过小宽度下限 240 → 仍按 258 列宽撑到 854
  assert.equal(vm.flowLayoutOf(flow, 240).width, 854)
  assert.equal(vm.flowLayoutOf(flow, 320.9).width, 854)
  assert.deepEqual(vm.flowLayoutOf(flow, 240).nodes, l320.nodes)
})

function assertLayoutInvariants(layout: FlowLayout, W: number): void {
  const r2 = (v: number): number => Math.round(v * 100) / 100
  const stageByKey = new Map(layout.stages.map((s) => [s.key, s]))
  const occupied = new Set<string>()
  for (const s of layout.stages) {
    assert.equal(occupied.has(`${s.level}:${s.col}`), false, '同层同列不得出现两个容器')
    occupied.add(`${s.level}:${s.col}`)
  }
  const K = Math.max(...layout.stages.map((s) => s.col)) + 1
  const C = W - 24
  const fit = C >= K * 258 + (K - 1) * 28
  const colWExact = fit ? (C - (K - 1) * 28) / K : 258
  const colW = fit ? r2(colWExact) : 258
  assert.equal(layout.width, fit ? W : 24 + 258 * K + 28 * (K - 1))
  const colX = (col: number): number => r2(12 + col * (colWExact + 28))

  let y = 12
  layout.levels.forEach((level, i) => {
    const stages = layout.stages.filter((s) => s.level === i)
    assert.equal(level.key, `tier:${i}`)
    assert.equal(level.level, i)
    assert.deepEqual(level.stages.map((s) => s.key), stages.map((s) => s.key))
    assert.equal(level.y, y)
    assert.equal(level.containerCount, stages.length)
    assert.equal(level.count, stages.reduce((n, s) => n + s.count, 0))
    const tierH = 26 + Math.max(...stages.map((s) => s.height))
    assert.equal(level.height, tierH)
    y = r2(y + tierH + 28)
  })
  assert.equal(layout.height, y - 16, 'layout.height = 24 + Σ层高 + 28×(层数−1)')

  layout.stages.forEach((s, index) => {
    const level = layout.levels[s.level]!
    assert.equal(s.index, index)
    assert.ok(s.key.startsWith(`stage:${s.level}:${s.col}:`), `stage key 应含层与列：${s.key}`)
    assert.equal(s.x, colX(s.col))
    assert.equal(s.y, level.y + 26)
    assert.equal(s.width, colW)
    assert.equal(s.cols, s.count >= 2 && colW >= 504 ? 2 : 1)
    assert.equal(s.rows, Math.ceil(s.count / s.cols))
    assert.equal(s.height, 38 + 88 * s.rows)
    // r87：头宽 = 容器宽 − 2×1px 边框
    assert.equal(s.headWidth, r2(colW - 2))
    assert.equal(s.headHeight, 32)
    assert.equal(s.count, s.nodes.length)
    assert.equal(s.allDone, s.nodes.every((c) => c.node.status === 'done'))
    assert.equal(s.rows * s.cols >= s.count && (s.rows - 1) * s.cols < s.count, true)
    s.nodes.forEach((c, i) => {
      assert.equal(c.stageKey, s.key)
      assert.equal(c.stageIndex, index)
      assert.equal(c.row, Math.floor(i / s.cols))
      assert.equal(c.col, i % s.cols)
      assert.equal(c.height, 76)
      assert.equal(c.width, s.cols === 1 ? r2(colW - 18) : r2((colW - 24) / 2))
      assert.equal(c.x, r2(s.x + 9 + c.col * (c.width + 6)))
      assert.equal(c.y, r2(s.y + 41 + c.row * 88))
    })
  })
}

/* ───────────────────────────── QA-R86-02 只连相邻层 ───────────────────────────── */

test('QA-R86-02 箭头只连相邻层：链式捷径不画线但进卡片依赖；同层环/被阻塞节点退化到最后一行且零链接', () => {
  const chain = buildFlow(
    ['p1', 'p2', 'p3', 'p4'].map((id) => qNode(id, `cr${id.slice(1)}`)),
    [edge('p1', 'p4'), edge('p1', 'p2'), edge('p2', 'p3'), edge('p3', 'p4')],
  )
  const lc = vm.flowLayoutOf(chain, 320)
  const levelOf = (lv: FlowLayout, id: string): number => {
    const c = lv.nodes.find((n) => n.node.id === id)!
    return lv.stages.find((s) => s.key === c.stageKey)!.level
  }
  assert.deepEqual(['p1', 'p2', 'p3', 'p4'].map((id) => levelOf(lc, id)), [0, 1, 2, 3], '跨层边仍抬层级')
  assert.equal(lc.stageLinks.length, 3)
  assert.deepEqual(lc.stageLinks.map((l) => l.edges), [['p1->p2'], ['p2->p3'], ['p3->p4']])
  for (const l of lc.stageLinks) {
    assert.equal(l.kind, 'straight')
    assert.equal(l.toLevel, l.fromLevel + 1)
    assert.equal(lc.stageLinks.some((x) => x.edges.includes('p1->p4')), false, '跨层捷径不得成为链接')
  }
  const p4 = lc.nodes.find((c) => c.node.id === 'p4')!
  assert.deepEqual(p4.upstream, ['p1', 'p3'], '依赖含跨层上游（raw 首现顺序）')
  assert.equal(p4.dependencyText, '依赖 p1、p3')
  assert.equal(p4.upstreamPending, 0)
  assert.equal(lc.nodes.find((c) => c.node.id === 'p1')!.dependencyText, '无依赖')
  assert.deepEqual(lc.nodes.map((c) => c.codeText), ['p1', 'p2', 'p3', 'p4'])

  // 同层环（ra↔rb）+ 指向同层节点（ra→rc）：三者均无「上一层」父 → 被 Kahn 遗弃 → 统一放最后一行
  const lr = vm.flowLayoutOf(ringFlow(), 320)
  assert.deepEqual(['ra', 'rb', 'rc'].map((id) => levelOf(lr, id)), [1, 1, 1])
  assert.equal(levelOf(lr, 'rd'), 0)
  assert.equal(lr.stageLinks.length, 0, '同层边/环不产生任何容器级链接')
  assert.equal(lr.width, 568)
  assert.equal(lr.height, 444)
  assert.deepEqual(lr.levels.map((l) => [l.y, l.height, l.count, l.containerCount]), [[12, 152, 1, 1], [192, 240, 3, 2]])
  const card = (id: string) => lr.nodes.find((c) => c.node.id === id)!
  assert.equal(card('ra').stageKey, card('rc').stageKey, '同角色同层同容器')
  assert.notEqual(card('ra').stageKey, card('rb').stageKey)
  assert.deepEqual(card('ra').upstream, ['rb'])
  assert.deepEqual(card('rb').upstream, ['ra'])
  assert.deepEqual(card('rc').upstream, ['ra'])
  assert.deepEqual(card('rd').upstream, [])
  assert.equal(card('ra').dependencyText, '依赖 rb')
  assert.equal(card('rd').dependencyText, '无依赖')
  assert.deepEqual([card('rd').x, card('rd').y, card('rd').width], [21, 79, 240])
  assert.deepEqual([card('ra').x, card('ra').y, card('ra').width], [21, 259, 240])
  assert.deepEqual([card('rc').x, card('rc').y], [21, 347])
  assert.deepEqual([card('rb').x, card('rb').y, card('rb').width], [307, 259, 240])
})

/* ───────────────────────────── QA-R86-03 依赖语义 ───────────────────────────── */

test('QA-R86-03 依赖语义：多依赖/去重/自环/悬空边/pending 任一未完成/首现顺序', () => {
  const nodes = [qNode('A', 'dup'), qNode('B', 'dup'), qNode('C', 'dup'), qNode('D', 'dup')]
  const rawEdges = [
    edge('A', 'B', true),
    edge('A', 'B', false),
    edge('A', 'B', true),
    edge('B', 'B', true),
    edge('ghost', 'B', true),
    edge('C', 'B', true),
    edge('D', 'C', true),
  ] as FlowEdgeView[]
  const layout = vm.flowLayoutOf(buildFlow(nodes, rawEdges), 320)
  const card = (id: string) => layout.nodes.find((c) => c.node.id === id)!
  const b = card('B')
  assert.deepEqual(b.upstream, ['A', 'C'], 'upstream 按 from 去重、首现保序（含同名多边）')
  // 层级/箭头只留首条 (from,to) 边，但 pending 采取保守口径：任一有效入边 false 即该上游未完成（实现注释与设计一致）
  assert.equal(b.upstreamPending, 1)
  assert.equal(b.dependencyText, '依赖 A、C')
  assert.equal(b.dependencyTitle, '依赖 A、C（共 2 项，1 项未完成）')
  assert.equal(b.dependencySummary, '依赖 A、C（1 项未完成）')
  assert.equal(b.depBadgeTitle, '上游：A、C（1 项未完成）')
  assert.deepEqual(card('C').upstream, ['D'])
  assert.deepEqual(card('A').upstream, [])

  // 任一条有效入边 upstreamDone===false → 该上游计入 pending（按 id 去重）
  const falsy = [edge('A', 'B', true), edge('A', 'B', false), edge('C', 'B', true)]
  const layout2 = vm.flowLayoutOf(buildFlow(nodes, falsy), 320)
  const b2 = layout2.nodes.find((c) => c.node.id === 'B')!
  assert.deepEqual(b2.upstream, ['A', 'C'])
  assert.equal(b2.upstreamPending, 1, '同一上游多条边（一条 false）只计 1 项未完成')
  assert.equal(b2.dependencyTitle, '依赖 A、C（共 2 项，1 项未完成）')
  assert.equal(b2.dependencySummary, '依赖 A、C（1 项未完成）')
  assert.equal(b2.depBadgeTitle, '上游：A、C（1 项未完成）')

  // 全未完成
  const allPending = [edge('A', 'B', false), edge('C', 'B', false)]
  const b3 = vm.flowLayoutOf(buildFlow(nodes, allPending), 320).nodes.find((c) => c.node.id === 'B')!
  assert.equal(b3.upstreamPending, 2)
  assert.equal(b3.dependencyTitle, '依赖 A、C（共 2 项，2 项未完成）')
  assert.equal(b3.dependencySummary, '依赖 A、C（2 项未完成）')
  assert.equal(b3.depBadgeTitle, '上游：A、C（2 项未完成）')

  // 首现顺序（不是字典序）
  const ordered = [edge('Z', 'Y', true), edge('X', 'Y', true)]
  const oy = vm.flowLayoutOf(
    buildFlow([qNode('X', 'ord'), qNode('Y', 'ord'), qNode('Z', 'ord')], ordered),
    320,
  ).nodes.find((c) => c.node.id === 'Y')!
  assert.deepEqual(oy.upstream, ['Z', 'X'])
  assert.equal(oy.dependencyText, '依赖 Z、X')

  // 仅自环/悬空边 → 不计依赖、无 pending、不崩
  const junk = vm.flowLayoutOf(
    buildFlow([qNode('S', 'junk')], [edge('S', 'S', false), edge('nx', 'S', false)]),
    320,
  )
  const s = junk.nodes[0]!
  assert.deepEqual(s.upstream, [])
  assert.equal(s.upstreamPending, 0)
  assert.equal(s.dependencyText, '无依赖')
  assert.equal(s.dependencyTitle, '无依赖')
  assert.equal(s.dependencySummary, '无依赖')
  assert.equal(s.depBadgeTitle, '无依赖')
  assert.equal(junk.stageLinks.length, 0)
})

/* ───────────────────────────── QA-R86-04 文案纯函数 ───────────────────────────── */

test('QA-R86-04 文案纯函数：编号/依赖/无依赖/多依赖/长列表全量不截断', () => {
  // 编号：trim 判空但原文不动
  assert.equal(vm.flowCodeTextOf('q-12'), 'q-12')
  assert.equal(vm.flowCodeTextOf('  q-12  '), '  q-12  ')
  for (const blank of ['', '   ', '\t\n ', '\u3000']) {
    assert.equal(vm.flowCodeTextOf(blank), '（无编号）')
    assert.equal(vm.flowCodeTitleOf(blank), '该任务没有编号')
  }
  assert.equal(vm.flowCodeTitleOf('  q-12  '), '  q-12  ')
  assert.equal(vm.flowCodeTitleOf('q-12'), 'q-12')

  // 无依赖
  assert.equal(vm.flowDependencyTextOf([]), '无依赖')
  assert.equal(vm.flowDependencyTitleOf([], 0), '无依赖')
  assert.equal(vm.flowDependencySummaryOf([], 0), '无依赖')
  assert.equal(vm.flowDepBadgeTitleOf([], 0), '无依赖')

  // 单依赖：已完成 / 未完成
  assert.equal(vm.flowDependencyTextOf(['g1']), '依赖 g1')
  assert.equal(vm.flowDependencyTitleOf(['g1'], 0), '依赖 g1（共 1 项，均已完成）')
  assert.equal(vm.flowDependencySummaryOf(['g1'], 0), '依赖 g1（均已完成）')
  assert.equal(vm.flowDepBadgeTitleOf(['g1'], 0), '上游：g1（均已完成）')
  assert.equal(vm.flowDependencyTitleOf(['g1'], 1), '依赖 g1（共 1 项，1 项未完成）')
  assert.equal(vm.flowDependencySummaryOf(['g1'], 1), '依赖 g1（1 项未完成）')
  assert.equal(vm.flowDepBadgeTitleOf(['g1'], 1), '上游：g1（1 项未完成）')

  // 多依赖
  assert.equal(vm.flowDependencyTextOf(['g1', 'g2']), '依赖 g1、g2')
  assert.equal(vm.flowDependencyTitleOf(['g1', 'g2'], 1), '依赖 g1、g2（共 2 项，1 项未完成）')
  assert.equal(vm.flowDependencySummaryOf(['g1', 'g2'], 1), '依赖 g1、g2（1 项未完成）')
  assert.equal(vm.flowDepBadgeTitleOf(['g1', 'g2'], 1), '上游：g1、g2（1 项未完成）')
  assert.equal(vm.flowDependencyTitleOf(['g1', 'g2', 'g3'], 2), '依赖 g1、g2、g3（共 3 项，2 项未完成）')
  assert.equal(vm.flowDependencySummaryOf(['g1', 'g2', 'g3'], 2), '依赖 g1、g2、g3（2 项未完成）')
  assert.equal(vm.flowDepBadgeTitleOf(['g1', 'g2', 'g3'], 2), '上游：g1、g2、g3（2 项未完成）')

  // 长列表：全量、不出现省略号
  const longIds = Array.from({ length: 12 }, (_, i) => `id-${String(i + 1).padStart(2, '0')}`)
  const joined = longIds.join('、')
  assert.equal(vm.flowDependencyTextOf(longIds), `依赖 ${joined}`)
  assert.equal(vm.flowDependencyTitleOf(longIds, 3), `依赖 ${joined}（共 12 项，3 项未完成）`)
  assert.equal(vm.flowDependencySummaryOf(longIds, 3), `依赖 ${joined}（3 项未完成）`)
  assert.equal(vm.flowDepBadgeTitleOf(longIds, 3), `上游：${joined}（3 项未完成）`)
  for (const s of [vm.flowDependencyTextOf(longIds), vm.flowDependencyTitleOf(longIds, 3)]) {
    assert.equal(s.includes('…'), false)
    assert.equal(s.includes('...'), false)
    assert.ok(s.length > 60)
  }
})

/* ───────────────────────────── QA-R86-05 长依赖布局与渲染 ───────────────────────────── */

test('QA-R86-05 长依赖（12 上游）：布局逐值 + 渲染可见全量依赖、徽标 ↑12 与 title/aria 全量', () => {
  const priors = Array.from({ length: 12 }, (_, i) => `r86q-pre${String(i + 1).padStart(2, '0')}`)
  const target = 'r86q-join'
  const longFlow = buildFlow(
    [...priors.map((id) => qNode(id, 'pool')), qNode(target, 'joinrole')],
    priors.map((id, i) => edge(id, target, i !== 11)),
  )
  const lg = vm.flowLayoutOf(longFlow, 320)
  assert.equal(lg.stages.length, 2)
  assert.equal(lg.width, 320)
  assert.equal(lg.height, 1324)
  assert.deepEqual(lg.levels.map((l) => [l.y, l.height, l.count, l.containerCount]), [
    [12, 1120, 12, 1],
    [1160, 152, 1, 1],
  ])
  const poolStage = lg.stages[0]!
  assert.equal(poolStage.height, 1094)
  assert.equal(poolStage.rows, 12)
  assert.equal(poolStage.cols, 1)
  priors.forEach((id, i) => {
    const c = lg.nodes.find((n) => n.node.id === id)!
    assert.equal(c.y, 79 + 88 * i)
    assert.equal(c.x, 21)
    assert.equal(c.width, 278)
    assert.equal(c.row, i)
    assert.equal(c.dependencyText, '无依赖')
  })
  const jc = lg.nodes.find((n) => n.node.id === target)!
  const longIds = priors.join('、')
  assert.deepEqual(jc.upstream, priors)
  assert.equal(jc.upstreamPending, 1)
  assert.equal(jc.dependencyText, `依赖 ${longIds}`)
  assert.equal(jc.dependencyTitle, `依赖 ${longIds}（共 12 项，1 项未完成）`)
  assert.equal(jc.dependencySummary, `依赖 ${longIds}（1 项未完成）`)
  assert.equal(jc.depBadgeTitle, `上游：${longIds}（1 项未完成）`)
  assert.deepEqual([jc.x, jc.y, jc.width, jc.height], [21, 1227, 278, 76])

  assert.equal(lg.stageLinks.length, 1)
  const link = lg.stageLinks[0]!
  assert.equal(link.kind, 'straight')
  assert.equal(link.edges.length, 12)
  assert.deepEqual(link.edges, priors.map((id) => `${id}->${target}`))
  assert.equal(link.upstreamDone, false)
  assert.equal(link.d, 'M 160 1132 L 160 1186')

  const rt = mountFlow({ flow: longFlow, width: 320, height: 480 })
  const host = rt.card(target)
  const inner = reactDescendants(host.props.children)
  const depsEl = inner.find((n) => n.props['data-flow-deps'] !== undefined)!
  assert.ok(depsEl)
  assert.equal(textOfProps(depsEl.props.children), `依赖 ${longIds}`)
  assert.equal(textOfProps(depsEl.props.children).includes('…'), false)
  assert.equal(depsEl.props.title, `依赖 ${longIds}（共 12 项，1 项未完成）`)
  const badge = inner.find((n) => n.props['data-flow-dep'] !== undefined)!
  assert.ok(badge)
  assert.equal(textOfProps(badge.props.children), '↑12')
  assert.equal(badge.props['data-pending'], '1')
  assert.equal(badge.props.title, `上游：${longIds}（1 项未完成）`)
  assert.equal(host.props.title.endsWith(`；${jc.dependencySummary}`), true)
  assert.equal(host.props['aria-label'].endsWith(`，${jc.dependencyTitle}`), true)
  assert.equal(rt.viewport().props.style.width, 320)
  assert.equal(rt.viewport().props.style.height, 1324)
  rt.unmount()
})

/* ───────────────────────────── QA-R86-06 退化 ───────────────────────────── */

test('QA-R86-06 退化：edges 缺失/非数组/空、节点重复/非法、空计划、宽度下限', () => {
  const nodes = [qNode('d1', 'dr'), qNode('d2', 'dr')]
  const base = vm.flowLayoutOf(buildFlow(nodes, []), 320)
  const variants: unknown[] = [undefined, null, [], 'oops', {}, [null, { from: 'd1', to: 'd1' }, { from: 'ghost', to: 'd2' }]]
  for (const edges of variants) {
    const flow = { nodes, edges, columns: 0, rows: 0 } as unknown as FlowView
    const lv = vm.flowLayoutOf(flow, 320)
    assert.deepEqual(lv, base, `edges=${JSON.stringify(edges)} 应退化为无边布局`)
    assert.equal(lv.stageLinks.length, 0)
    for (const c of lv.nodes) {
      assert.deepEqual(c.upstream, [])
      assert.equal(c.upstreamPending, 0)
      assert.equal(c.dependencyText, '无依赖')
    }
  }
  assert.equal(base.width, 320)
  assert.equal(base.height, 264)
  assert.deepEqual(base.nodes.map((c) => [c.x, c.y, c.width]), [[21, 79, 278], [21, 167, 278]])

  // 空计划 / 缺字段 / 非有限宽度
  const blank = { width: 320, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] }
  assert.deepEqual(vm.flowLayoutOf(emptyFlow(), 320), blank)
  assert.deepEqual(vm.flowLayoutOf({} as unknown as FlowView, 320), blank)
  assert.equal(vm.flowLayoutOf(emptyFlow(), 100).width, 240)
  assert.equal(vm.flowLayoutOf(emptyFlow(), Number.NaN).width, 240)
  assert.equal(vm.flowLayoutOf(emptyFlow(), 0).width, 240)
  assert.equal(vm.flowLayoutOf(emptyFlow(), 239.9).width, 240)
  assert.equal(vm.flowLayoutOf(emptyFlow(), 320.9).width, 320)

  // 重复 id（留首现）、非对象/无 string id 节点剔除、非法边指针忽略
  const messy = vm.flowLayoutOf(
    {
      nodes: [null, qNode('ok1', 'z'), { id: 5, title: 'bad' }, qNode('ok1', 'z', { title: '重复应忽略' }), qNode('ok2', 'z')],
      edges: [edge('ok1', 'ok2'), null, { from: 'ok2' }, { from: 'ok2', to: 'nope' }],
      columns: 0,
      rows: 0,
    } as unknown as FlowView,
    320,
  )
  assert.deepEqual(messy.nodes.map((c) => c.node.id), ['ok1', 'ok2'])
  assert.equal(messy.nodes[0]!.node.title, '任务 ok1', '重复 id 保留首现节点（不是后出现的）')
  assert.deepEqual(messy.nodes[1]!.upstream, ['ok1'])
  assert.equal(messy.stageLinks.length, 1)
})

/* ───────────────────────────── QA-R86-07 渲染 @320 ───────────────────────────── */

test('QA-R86-07 渲染 @320：编号在自身卡 + 可见依赖行/↑N 徽标 + 相邻层箭头与图例/aria', () => {
  const flow = qFlow()
  const layout = vm.flowLayoutOf(flow, 320)
  const rt = mountFlow({ flow, width: 320, height: 480 })

  const canvas = rt.canvas()
  assert.equal(canvas.el.tag, 'div')
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(canvas.props['data-dragging'], 'false')
  assert.equal(canvas.props['data-resetting'], 'false')
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, 0)
  assert.equal(rt.viewport().props.style.width, 854)
  assert.equal(rt.viewport().props.style.height, 1156)

  // 层/容器头
  const tiers = byHook(rt, 'data-flow-tier')
  assert.equal(tiers.length, 4)
  assert.equal(byHook(rt, 'data-flow-tier-head').length, 4)
  assert.equal(byHook(rt, 'data-flow-stage').length, 10)
  assert.equal(byHook(rt, 'data-flow-stage-head').length, 10)
  tiers.forEach((tier, i) => {
    const level = layout.levels[i]!
    assert.equal(tier.props['data-flow-tier'], level.key)
    assert.equal(tier.props['data-flow-level'], String(level.level))
    assert.equal(tier.props.style.top, level.y)
    assert.equal(tier.props.style.height, level.height)
    assert.equal(tier.props.style.width, layout.width)
    const head = byHook(rt, 'data-flow-tier-head')[i]!
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 3)
    assert.equal(head.props['aria-label'], `第 ${level.level + 1} 层：${level.containerCount} 个角色容器，${level.count} 个任务`)
    assert.equal(textOfProps(head.props.children), `第 ${level.level + 1} 层`)
  })
  const stages = byHook(rt, 'data-flow-stage')
  layout.stages.forEach((s, i) => {
    const dom = stages[i]!
    assert.equal(dom.props['data-flow-stage'], s.key)
    assert.equal(dom.props['data-flow-stage-index'], String(i))
    assert.equal(dom.props['data-flow-level'], String(s.level))
    assert.equal(dom.props['data-flow-container-col'], String(s.col))
    assert.equal(dom.props.style.left, s.x)
    assert.equal(dom.props.style.top, s.y - layout.levels[s.level]!.y)
    assert.equal(dom.props.style.width, s.width)
    assert.equal(dom.props.style.height, s.height)
  })
  const heads = byHook(rt, 'data-flow-stage-head')
  layout.stages.forEach((s, i) => {
    const head = heads[i]!
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 4)
    assert.equal(
      head.props['aria-label'],
      `第 ${s.level + 1} 层角色容器：${s.name}，共 ${s.count} 个任务${s.allDone ? '，全部完成' : ''}`,
    )
    const desc = reactDescendants(head.props.children)
    const nameEl = desc.find((n) => n.props['data-flow-stage-name'] !== undefined)
    assert.ok(nameEl)
    assert.equal(textOfProps(nameEl!.props.children), s.name)
    assert.equal(nameEl!.props.title, s.name)
    const countEl = desc.find((n) => n.props['data-flow-stage-count'] !== undefined)
    if (s.count > 1) assert.equal(textOfProps(countEl!.props.children), `×${s.count}`)
    else assert.equal(countEl, undefined)
  })

  // 卡片：编号、角色、依赖、状态
  const cards = rt.hosts.filter((h) => h.el.tag === 'button' && h.props['data-flow-node'] !== undefined)
  assert.equal(cards.length, 20)
  assert.deepEqual(cards.map((h) => h.props['data-flow-node']), layout.nodes.map((c) => c.node.id))
  layout.nodes.forEach((c, i) => {
    const host = cards[i]!
    const short = c.node.id.replace('r86q-', '')
    const want = Q_DEPS[short]!
    assert.equal(host.props['data-flow-node'], c.node.id)
    assert.equal(host.props['data-member-jump'], 'unavailable')
    assert.equal(host.props['data-flow-stage-index'], String(c.stageIndex))
    assert.equal(host.props['data-flow-row'], String(c.row))
    assert.equal(host.props['data-flow-col'], String(c.col))
    assert.equal(host.props['data-status'], 'done')
    assert.equal(host.props['data-tone'], c.cell.tone)
    assert.equal(host.props.style.left, c.x - layout.stages[c.stageIndex]!.x)
    assert.equal(host.props.style.top, c.y - layout.stages[c.stageIndex]!.y)
    assert.equal(host.props.style.width, c.width)
    assert.equal(host.props.style.height, 76)
    assert.equal(host.props.title.endsWith(`；${c.dependencySummary}`), true)
    assert.equal(host.props['aria-label'].endsWith(`，${c.dependencyTitle}`), true)

    const inner = reactDescendants(host.props.children)
    const propsList = inner.map((n) => n.props)
    const line = (name: string): AnyProps => {
      const found = propsList.filter((p) => p['data-flow-line'] === name)
      assert.equal(found.length, 1, `${c.node.id} 应恰有一条 ${name} 行`)
      return found[0]!
    }
    // 标题行：编号在卡片自身（可见文本、值属性、title 都是编号），角色名仍在标题行
    const titleLine = line('title')
    const titleParts = reactDescendants(titleLine.children)
    assert.equal(titleParts.length, 4)
    assert.equal(titleParts[0]!.props['data-flow-code'], c.node.id)
    assert.equal(textOfProps(titleParts[0]!.props.children), c.node.id)
    assert.equal(titleParts[0]!.props.title, c.node.id)
    assert.equal(textOfProps(titleParts[1]!.props.children), c.cell.roleText)
    assert.equal(titleParts[1]!.props['data-flow-node-role'] !== undefined, true)
    assert.equal(textOfProps(titleParts[2]!.props.children), '·')
    assert.equal(titleParts[2]!.props['data-flow-sep'] !== undefined, true)
    assert.equal(textOfProps(titleParts[3]!.props.children), c.cell.taskTitle)
    assert.equal(titleParts[3]!.props.title, c.node.title)

    // 依赖行：可见「依赖 …」标签 + ↑N 徽标（仅自身有上游时）
    const depsLine = line('deps')
    const depsKids = reactDescendants(depsLine.children)
    const badge = depsKids.find((n) => n.props['data-flow-dep'] !== undefined)
    assert.deepEqual(c.upstream, want.ids)
    assert.equal(c.upstreamPending, want.pending)
    if (want.ids.length === 0) {
      assert.equal(badge, undefined)
      assert.equal(c.dependencyText, '无依赖')
    } else {
      assert.ok(badge, `${c.node.id} 应有 ↑N 徽标`)
      assert.equal(textOfProps(badge!.props.children), `↑${want.ids.length}`)
      assert.equal(badge!.props['data-pending'], String(want.pending))
      assert.equal(badge!.props['aria-hidden'], 'true')
      assert.ok(String(badge!.props.title).startsWith('上游：'))
    }
    const depsEl = depsKids.find((n) => n.props['data-flow-deps'] !== undefined)!
    assert.ok(depsEl)
    assert.equal(textOfProps(depsEl.props.children), c.dependencyText)
    assert.equal(depsEl.props.title, c.dependencyTitle)
    assert.equal(c.dependencyText, want.ids.length === 0 ? '无依赖' : `依赖 ${want.ids.join('、')}`)
    assert.equal(c.dependencyText.includes('…'), false)

    // meta 行：无 ↑N（旧契约已迁走）
    const metaLine = line('meta')
    const metaText = textOfProps(metaLine.children)
    assert.equal(metaText.includes('↑'), false)
    assert.equal(metaText.includes('依赖'), false)
    const dur = propsList.find((p) => p['data-cell'] === 'duration')
    assert.ok(dur)
    assert.equal(textOfProps(dur!.children), '—')
    const statusEl = propsList.find((p) => p['data-flow-status'] !== undefined)!
    assert.ok(statusEl)
    assert.equal(textOfProps(statusEl.children), `✓${c.cell.statusText}`)
    assert.equal(statusEl['data-tone'], c.cell.tone)
    const jumpEl = propsList.find((p) => p['data-flow-node-jump'] !== undefined)!
    assert.ok(jumpEl)
    assert.equal(textOfProps(jumpEl.children), '↗')
    assert.equal(jumpEl['aria-hidden'], 'true')
  })

  // 抽样卡片依赖文案肉眼可读
  const jHost = rt.card('r86q-j')
  const jDeps = reactDescendants(jHost.props.children).find((n) => n.props['data-flow-deps'] !== undefined)!
  assert.equal(textOfProps(jDeps.props.children), '依赖 r86q-c、r86q-d')
  assert.equal(jDeps.props.title, '依赖 r86q-c、r86q-d（共 2 项，1 项未完成）')
  const jBadge = reactDescendants(jHost.props.children).find((n) => n.props['data-flow-dep'] !== undefined)!
  assert.equal(textOfProps(jBadge.props.children), '↑2')
  assert.equal(jBadge.props['data-pending'], '1')
  const sDeps = reactDescendants(rt.card('r86q-s').props.children).find((n) => n.props['data-flow-deps'] !== undefined)!
  assert.equal(textOfProps(sDeps.props.children), '依赖 r86q-t')
  const aDeps = reactDescendants(rt.card('r86q-a').props.children).find((n) => n.props['data-flow-deps'] !== undefined)!
  assert.equal(textOfProps(aDeps.props.children), '无依赖')
  assert.equal(reactDescendants(rt.card('r86q-a').props.children).some((n) => n.props['data-flow-dep'] !== undefined), false)

  // 箭头：每个容器对一条 path，几何 = layout，且只相邻层
  const links = byHook(rt, 'data-flow-stage-link')
  assert.equal(links.length, Q_LINKS.length)
  assert.equal(links.length, layout.stageLinks.length)
  Q_LINKS.forEach((want, i) => {
    const dom = links[i]!
    const l = layout.stageLinks[i]!
    assert.equal(dom.el.tag, 'path')
    assert.equal(dom.props['data-flow-stage-link'], `${want.fromStage}->${want.toStage}`)
    assert.equal(dom.props['data-flow-stage-link'], l.key)
    assert.equal(dom.props['data-flow-link-kind'], want.kind)
    assert.equal(dom.props['data-flow-link-kind'], l.kind)
    assert.equal(dom.props['data-flow-link-from-stage'], want.fromStage)
    assert.equal(dom.props['data-flow-link-to-stage'], want.toStage)
    assert.equal(dom.props['data-flow-link-from-level'], String(want.fromLevel))
    assert.equal(dom.props['data-flow-link-to-level'], String(want.toLevel))
    assert.equal(dom.props['data-flow-link-from'], want.fromTask)
    assert.equal(dom.props['data-flow-link-to'], want.toTask)
    assert.equal(dom.props['data-upstream-done'], want.upstreamDone ? 'true' : 'false')
    assert.equal(dom.props.d, want.d320)
    assert.equal(l.d, want.d320)
    assert.equal(l.toLevel, l.fromLevel + 1, '链接只能相邻层')
    assert.deepEqual(l.edges, want.edges)
    assert.equal(dom.props.fill, 'none')
    assert.match(String(dom.props.markerEnd), /^url\(#auto-team-flow-arrow-r86qa-(done|undone)\)$/)
  })
  // 只有 j→c 对（含 d→j=false）一条虚线箭头
  assert.equal(links.filter((p) => p.props['data-upstream-done'] === 'false').length, 1)
  assert.equal(links.filter((p) => p.props['data-upstream-done'] === 'false')[0]!.props['data-flow-link-to'], 'r86q-j')
  // 无任何链接指向非相邻层
  for (const p of links) {
    assert.equal(Number(p.props['data-flow-link-to-level']), Number(p.props['data-flow-link-from-level']) + 1)
  }

  // 图例与画布 aria（hasLevels/hasContainers/hasDeps/hasLinks 全真）
  const legend = byHook(rt, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(
    legend[0]!.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )
  assert.equal(byHook(rt, 'data-legend-levels').length, 1)
  assert.equal(byHook(rt, 'data-legend-containers').length, 1)
  assert.equal(byHook(rt, 'data-legend-adjacent').length, 1)
  assert.equal(byHook(rt, 'data-legend-line').length, 2)
  assert.equal(
    textOfProps(byHook(rt, 'data-legend-adjacent')[0]!.props.children),
    '箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」',
  )
  assert.equal(
    rt.canvas().props['aria-label'],
    '依赖流程图，共 4 层（依赖层级）、10 个角色容器、20 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成；可拖动平移，方向键移动，Home 键复位',
  )
  // 旧文案/旧钩子清零
  for (const bad of ['上一阶段', '上一波次', '同一波次']) {
    assert.equal(JSON.stringify(rt.hosts.map((h) => h.props['aria-label'] ?? '')).includes(bad), false)
  }
  rt.unmount()
})

/* ───────────────────────────── QA-R86-08 图例/aria 条件 ───────────────────────────── */

test('QA-R86-08 图例与画布 aria 随条件变化：无链接环 / 无依赖 / 单容器不显示 / 空态与空→有更新', () => {
  // 环夹具：无相邻层链接但同层依赖存在 → 不出现实线/虚线图例，提示看卡片「依赖 …」
  const ring = ringFlow()
  const rt = mountFlow({ flow: ring, width: 320, height: 480 })
  assert.equal(byHook(rt, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(rt, 'data-flow-legend').length, 1)
  const legend = byHook(rt, 'data-flow-legend')[0]!
  assert.equal(
    legend.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」',
  )
  assert.equal(byHook(rt, 'data-legend-line').length, 0)
  assert.equal(byHook(rt, 'data-legend-levels').length, 1)
  assert.equal(byHook(rt, 'data-legend-containers').length, 1)
  assert.equal(byHook(rt, 'data-legend-adjacent').length, 1)
  const legendText = textOfProps(legend.props.children)
  assert.equal(legendText.includes('实线'), false)
  assert.equal(legendText.includes('虚线'), false)
  assert.equal(
    rt.canvas().props['aria-label'],
    '依赖流程图，共 2 层（依赖层级）、3 个角色容器、4 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；可拖动平移，方向键移动，Home 键复位',
  )
  // 同层依赖仍给出 ↑N 徽标
  const raHost = rt.card('ra')
  const raInner = reactDescendants(raHost.props.children)
  const raBadge = raInner.find((n) => n.props['data-flow-dep'] !== undefined)!
  assert.equal(textOfProps(raBadge.props.children), '↑1')
  assert.equal(raBadge.props['data-pending'], '0')
  assert.equal(raBadge.props.title, '上游：rb（均已完成）')
  assert.equal(
    textOfProps(raInner.find((n) => n.props['data-flow-deps'] !== undefined)!.props.children),
    '依赖 rb',
  )
  assert.equal(JSON.stringify(rt.hosts.map((h) => h.props['data-flow-deps'] ?? '')).includes('↑'), false)
  rt.unmount()

  // 无依赖：两容器并排、无链接、无相邻层图例；不出现实/虚线图例
  const noDeps = buildFlow([qNode('x1', 'k1'), qNode('x2', 'k2')], [])
  const rt2 = mountFlow({ flow: noDeps, width: 320, height: 480 })
  assert.equal(byHook(rt2, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(rt2, 'data-flow-legend').length, 1)
  const lg2 = byHook(rt2, 'data-flow-legend')[0]!
  assert.equal(lg2.props.title, '同层同一角色的任务 = 一个角色容器')
  assert.equal(textOfProps(lg2.props.children), '同层同一角色的任务 = 一个角色容器')
  assert.equal(byHook(rt2, 'data-legend-levels').length, 0)
  assert.equal(byHook(rt2, 'data-legend-containers').length, 1)
  assert.equal(byHook(rt2, 'data-legend-adjacent').length, 0)
  assert.equal(byHook(rt2, 'data-legend-line').length, 0)
  assert.equal(
    rt2.canvas().props['aria-label'],
    '依赖流程图，共 1 层（依赖层级）、2 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右；可拖动平移，方向键移动，Home 键复位',
  )
  rt2.unmount()

  // 单节点：无图例、无工具栏、不可平移
  const singleFlow = buildFlow([qNode('only1', 'solo')], [])
  const rt3 = mountFlow({ flow: singleFlow, width: 320, height: 480 })
  assert.equal(byHook(rt3, 'data-flow-tier').length, 1)
  assert.equal(byHook(rt3, 'data-flow-stage').length, 1)
  assert.equal(byHook(rt3, 'data-flow-legend').length, 0)
  assert.equal(byHook(rt3, 'data-flow-toolbar').length, 0)
  assert.equal(byHook(rt3, 'data-flow-stage-link').length, 0)
  const cv3 = rt3.canvas()
  assert.equal(cv3.props['aria-label'], '依赖流程图，共 1 层（依赖层级）、1 个角色容器、1 个任务；每层自上而下，同一层内角色容器从左到右')
  assert.equal(cv3.props['data-can-pan'], 'false')
  assert.equal(cv3.props.tabIndex, -1)
  assert.equal(rt3.viewport().props.style.width, 320)
  assert.equal(rt3.viewport().props.style.height, 176)
  assert.equal(byHook(rt3, 'data-flow-dep').length, 0)
  rt3.unmount()

  // 空态 + 空 → 有数据重渲染
  const rt4 = mountFlow({ flow: emptyFlow(), width: 320, height: 480 })
  const section = byHook(rt4, 'data-region')[0]!
  assert.equal(section.props['data-region'], 'task-flow')
  assert.equal(section.props['aria-label'], '依赖流程图')
  assert.equal(byHook(rt4, 'data-flow-empty').length, 1)
  assert.equal(
    textOfProps(byHook(rt4, 'data-flow-empty')[0]!.props.children),
    '计划里还没有任务，落盘后这里会按依赖层级列出任务',
  )
  for (const hook of ['data-flow-node', 'data-flow-stage', 'data-flow-tier', 'data-flow-stage-link', 'data-flow-legend', 'data-flow-toolbar']) {
    assert.equal(byHook(rt4, hook).length, 0, `空态不应出现 ${hook}`)
  }
  const cv4 = rt4.canvas()
  assert.equal(cv4.props['data-can-pan'], 'false')
  assert.equal(cv4.props.tabIndex, -1)
  assert.equal(cv4.props['aria-label'], '依赖流程图，暂无任务')

  rt4.update({ flow: qFlow() })
  assert.equal(byHook(rt4, 'data-flow-empty').length, 0)
  assert.equal(byHook(rt4, 'data-flow-node').length, 20)
  assert.equal(byHook(rt4, 'data-flow-stage').length, 10)
  assert.equal(byHook(rt4, 'data-flow-stage-link').length, 6)
  assert.equal(byHook(rt4, 'data-flow-toolbar').length, 1)
  assert.equal(byHook(rt4, 'data-flow-legend').length, 1)
  assert.equal(rt4.viewport().props.style.width, 854)
  assert.equal(rt4.viewport().props.style.height, 1156)
  assert.equal(rt4.canvas().props['data-can-pan'], 'true')
  assert.equal(rt4.canvas().props.tabIndex, 0)
  assert.deepEqual(
    byHook(rt4, 'data-flow-node').map((h) => h.props['data-flow-node']),
    vm.flowLayoutOf(qFlow(), 320).nodes.map((c) => c.node.id),
  )
  rt4.unmount()
})

/* ───────────────────────────── QA-R86-09 a11y / 点击 ───────────────────────────── */

test('QA-R86-09 a11y 与点击：卡片自身不再「上一阶段」链接、标题层级/aria-hidden/顺序/选择回调', () => {
  const flow = qFlow()
  const layout = vm.flowLayoutOf(flow, 320)
  const selected: string[] = []
  const rt = mountFlow({ flow, width: 320, height: 480, onSelectTask: (id) => selected.push(id) })

  // 语义结构：层头 heading 3、容器头 heading 4（均为非交互的朗读标题）
  const tierHeads = byHook(rt, 'data-flow-tier-head')
  const stageHeads = byHook(rt, 'data-flow-stage-head')
  assert.equal(tierHeads.every((h) => h.props.role === 'heading' && h.props['aria-level'] === 3), true)
  assert.equal(stageHeads.every((h) => h.props.role === 'heading' && h.props['aria-level'] === 4), true)
  assert.equal(tierHeads.some((h) => h.props.tabIndex !== undefined), false)
  assert.equal(stageHeads.some((h) => h.props.tabIndex !== undefined), false)

  // 装饰性元素 aria-hidden（不污染朗读：图标/×N/分隔点/↑N/↗/连线和 marker）
  const sep = byHook(rt, 'data-flow-sep')
  assert.equal(sep.length, 20)
  assert.equal(sep.every((h) => h.props['aria-hidden'] === 'true'), true)
  const sepTexts = sep.map((h) => textOfProps(h.props.children))
  assert.equal(sepTexts.every((t) => t === '·'), true)
  const icon = byHook(rt, 'data-flow-stage-icon')
  assert.equal(icon.length, 10)
  assert.equal(icon.every((h) => h.props['aria-hidden'] === 'true'), true)
  assert.equal(icon.every((h) => h.props.focusable === 'false'), true)
  const countEls = byHook(rt, 'data-flow-stage-count')
  assert.equal(countEls.length > 0, true)
  assert.equal(countEls.every((h) => h.props['aria-hidden'] === 'true'), true)
  const edgeSvg = byHook(rt, 'data-flow-edges')[0]!
  assert.equal(edgeSvg.props['aria-hidden'], 'true')
  assert.equal(edgeSvg.props.focusable, 'false')
  const marks = rt.hosts.filter(
    (h) => h.props.id !== undefined && String(h.props.id).startsWith('auto-team-flow-arrow-r86qa-'),
  )
  assert.equal(marks.length, 2)
  assert.equal(marks.every((m) => m.props['aria-hidden'] === undefined && m.props.role === undefined), true)

  // 卡片：原生 button、无 role 覆盖、无嵌套可聚焦后代
  const cards = rt.hosts.filter((h) => h.el.tag === 'button' && h.props['data-flow-node'] !== undefined)
  assert.equal(cards.length, 20)
  assert.deepEqual(
    cards.map((h) => h.props['data-flow-node']),
    layout.nodes.map((c) => c.node.id),
    'DOM / Tab 顺序 = 层→容器(col)→row-major 的 layout.nodes 顺序',
  )
  for (const host of cards) {
    assert.equal(host.el.tag, 'button')
    assert.equal(host.props.type, 'button')
    assert.equal(host.props.role, undefined)
    const nested = reactDescendants(host.props.children)
    assert.equal(nested.some((n) => n.tag === 'button' || n.tag === 'a' || n.tag === 'input'), false)
    assert.equal(nested.some((n) => n.props.tabIndex !== undefined || n.props.onClick !== undefined), false)
  }

  // 复位按钮（唯一其它可操作元素）——标题/无障碍说明齐全
  const reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)
  assert.ok(reset)
  assert.equal(reset!.el.tag, 'button')
  assert.equal(reset!.props.type, 'button')
  assert.equal(reset!.props.title, '复位视图（Home）')
  assert.equal(reset!.props.disabled, true)
  assert.equal(byHook(rt, 'data-flow-pan-hint')[0]!.props.title, '方向键平移 24px')
  assert.equal(textOfProps(byHook(rt, 'data-flow-pan-hint')[0]!.props.children), '拖动平移')

  // 点击：每张卡的 onClick 直接走 onSelectTask(node.id)；无「上一阶段」提示注入
  for (const host of cards) {
    const before = selected.length
    host.props.onClick(mev(host.el))
    assert.equal(selected.length, before + 1)
    assert.equal(selected[selected.length - 1], host.props['data-flow-node'])
  }
  assert.deepEqual(selected, layout.nodes.map((c) => c.node.id))
  assert.equal(JSON.stringify(rt.hosts.map((h) => h.props.title ?? '')).includes('上一阶段'), false)

  // 带 onJump 时：无成员 → 不可跳 → 仍回落到选择任务（不丢点击）
  const jumped: unknown[] = []
  const picked: string[] = []
  const rt2 = mountFlow({ flow, width: 320, height: 480, onJump: (j) => jumped.push(j), onSelectTask: (id) => picked.push(id) })
  const aHost = rt2.card('r86q-a')
  aHost.props.onClick(mev(aHost.el))
  assert.equal(jumped.length, 1)
  assert.equal((jumped[0] as { available?: boolean }).available, false)
  assert.deepEqual(picked, ['r86q-a'])
  rt.unmount()
  rt2.unmount()
})

/* ───────────────────────────── QA-R86-10 平移纯函数 ───────────────────────────── */

test('QA-R86-10 平移纯函数：max/夹紧/阈值/键盘步进/焦点显现与复位语义', () => {
  // 可平移范围
  assert.deepEqual(vm.flowPanMaxOf(854, 1156, 320, 480), { maxX: 534, maxY: 676 })
  assert.deepEqual(vm.flowPanMaxOf(1600, 804, 1600, 480), { maxX: 0, maxY: 324 })
  assert.deepEqual(vm.flowPanMaxOf(100, 100, 200, 200), { maxX: 0, maxY: 0 })
  assert.deepEqual(vm.flowPanMaxOf(Number.NaN, Number.NaN, 320, 480), { maxX: 0, maxY: 0 })
  assert.deepEqual(vm.flowPanMaxOf(854, 1156, 0, 0), { maxX: 854, maxY: 1156 })
  assert.deepEqual(vm.flowPanMaxOf(-5, 10, 320, 480), { maxX: 0, maxY: 0 })

  // 夹紧到 [-max, 0] 两轴
  assert.deepEqual(vm.clampFlowPan({ x: -600, y: 50 }, 534, 676), { x: -534, y: 0 })
  assert.deepEqual(vm.clampFlowPan({ x: 10, y: -700 }, 534, 676), { x: 0, y: -676 })
  assert.deepEqual(vm.clampFlowPan({ x: -100, y: -200 }, 0, 0), { x: 0, y: 0 })
  assert.deepEqual(vm.clampFlowPan({ x: -100, y: -200 }, -5, -5), { x: 0, y: 0 })

  // 拖拽阈值：欧氏距离 ≥ 4px 才起手
  assert.equal(vm.flowDragMoved(3, 0), false)
  assert.equal(vm.flowDragMoved(4, 0), true)
  assert.equal(vm.flowDragMoved(2, 2), false)
  assert.equal(vm.flowDragMoved(3, 3), true)
  assert.equal(vm.flowDragMoved(0, -4), true)

  assert.equal(vm.FLOW_KEY_STEP, 24)
  assert.equal(vm.FLOW_DRAG_THRESHOLD, 4)
  assert.equal(vm.FLOW_CARD_HEIGHT, 76)
  assert.equal(vm.FLOW_CARD_ROW_STEP, 88)
  assert.equal(vm.FLOW_ROUTE_INSET, 14)
  assert.equal(vm.FLOW_TIER_LEAD, 26)

  // 键盘步进（步长 24；方向语义：ArrowLeft 内容右移 x+24，ArrowRight 内容左移 x−24）
  assert.deepEqual(vm.flowPanByKey({ x: -100, y: -200 }, 'ArrowLeft', 534, 676), { x: -76, y: -200 })
  assert.deepEqual(vm.flowPanByKey({ x: -100, y: -200 }, 'ArrowRight', 534, 676), { x: -124, y: -200 })
  assert.deepEqual(vm.flowPanByKey({ x: -100, y: -200 }, 'ArrowUp', 534, 676), { x: -100, y: -176 })
  assert.deepEqual(vm.flowPanByKey({ x: -100, y: -200 }, 'ArrowDown', 534, 676), { x: -100, y: -224 })
  assert.deepEqual(vm.flowPanByKey({ x: -30, y: -40 }, 'ArrowLeft', 534, 676), { x: -6, y: -40 })
  assert.deepEqual(vm.flowPanByKey({ x: -534, y: -676 }, 'ArrowDown', 534, 676), { x: -534, y: -676 })
  assert.deepEqual(vm.flowPanByKey({ x: -30, y: -40 }, 'Home', 534, 676), { x: 0, y: 0 })
  assert.deepEqual(vm.flowPanByKey({ x: -30, y: -40 }, 'r', 534, 676), { x: 0, y: 0 })
  assert.deepEqual(vm.flowPanByKey({ x: -30, y: -40 }, 'R', 534, 676), { x: 0, y: 0 })
  assert.equal(vm.flowPanByKey({ x: -30, y: -40 }, 'q', 534, 676), null)
  assert.deepEqual(vm.flowPanByKey({ x: -30, y: -40 }, 'ArrowLeft', 0, 0), { x: 0, y: 0 })
  assert.deepEqual(vm.flowPanByKey({ x: 0, y: 0 }, 'ArrowRight', 534, 676), { x: -24, y: 0 })

  // 焦点显现：把目标移到视口内（4px 余量）；已可见不动；夹到范围；非法输入回 base
  const bounds = { maxX: 534, maxY: 676 }
  const view = { width: 320, height: 480 }
  assert.deepEqual(vm.flowRevealPan({ x: 0, y: 0 }, bounds, { x: 21, y: 971, width: 240, height: 76 }, view), { x: 0, y: -571 })
  assert.deepEqual(vm.flowRevealPan({ x: 0, y: 0 }, bounds, { x: 21, y: 1059, width: 240, height: 76 }, view), { x: 0, y: -659 })
  assert.deepEqual(vm.flowRevealPan({ x: 0, y: 0 }, bounds, { x: 593, y: 703, width: 240, height: 76 }, view), { x: -517, y: -303 })
  assert.deepEqual(vm.flowRevealPan({ x: -100, y: -200 }, bounds, { x: 21, y: 79, width: 240, height: 76 }, view), { x: -17, y: -75 })
  assert.deepEqual(vm.flowRevealPan({ x: -17, y: -75 }, bounds, { x: 21, y: 79, width: 240, height: 76 }, view), { x: -17, y: -75 })
  assert.deepEqual(vm.flowRevealPan({ x: -100, y: -100 }, bounds, { x: 0, y: 0, width: 900, height: 700 }, view), { x: 0, y: 0 })
  assert.deepEqual(vm.flowRevealPan({ x: 10, y: -700 }, bounds, { x: 21, y: 167, width: 240, height: 76 }, view), { x: 0, y: -163 })
  assert.deepEqual(vm.flowRevealPan({ x: 0, y: 0 }, bounds, { x: Number.NaN, y: 0, width: 10, height: 10 }, view), { x: 0, y: 0 })
  assert.deepEqual(vm.flowRevealPan({ x: 0, y: 0 }, bounds, { x: 21, y: 79, width: 240, height: 76 }, { width: 0, height: 0 }), { x: 0, y: 0 })
  assert.deepEqual(vm.flowRevealPan({ x: -50, y: -50 }, bounds, { x: 21, y: 79, width: 240, height: 76 }, { width: 0, height: 480 }), { x: -50, y: -50 })
})

/* ───────────────────────────── QA-R86-11 平移 DOM 交互 ───────────────────────────── */

test('QA-R86-11 真调 handler：拖拽起手阈值/1:1/夹紧/capture/点击抑制、键盘/复位/双击空白与卡片、焦点显现', async () => {
  const flow = qFlow()
  const rt = mountFlow({ flow, width: 320, height: 480 })
  const initial = rt.canvas()
  assert.equal(initial.props['data-can-pan'], 'true')
  assert.equal(initial.props.tabIndex, 0)
  assert.equal(rt.viewport().el.style.transform, undefined)
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined)!.props.disabled, true)

  const down = (x: number, y: number) => {
    const cv = rt.canvas()
    cv.props.onPointerDown(pev(cv.el, { clientX: x, clientY: y }))
  }
  const move = (x: number, y: number) => {
    const cv = rt.canvas()
    cv.props.onPointerMove(pev(cv.el, { clientX: x, clientY: y }))
  }
  const up = (x: number, y: number) => {
    const cv = rt.canvas()
    cv.props.onPointerUp(pev(cv.el, { clientX: x, clientY: y }))
  }
  const transform = () => rt.viewport().el.style.transform

  // 1) 3px 位移不起手：不写 transform、data-dragging 仍 false
  down(200, 100)
  move(197, 100)
  assert.equal(transform(), undefined)
  assert.equal(rt.canvas().props['data-dragging'], 'false')

  // 2) 过阈值起手：1:1 跟随 + 实时夹紧（超出范围立即夹到边界）
  move(170, 60)
  assert.equal(rt.canvas().props['data-dragging'], 'true')
  assert.equal(rt.canvas().el.capture.has(7), true)
  assert.equal(transform(), 'translate3d(-30px, -40px, 0)')
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined)!.props.disabled, false)
  move(-1000, -1000)
  assert.equal(transform(), 'translate3d(-534px, -676px, 0)')

  // 3) 松手：清 capture、data-dragging 回 false；随后一次点击被抑制（不误触卡片选择）
  let picked: string[] = []
  rt.update({ onSelectTask: (id: string) => picked.push(id) })
  up(-1000, -1000)
  assert.equal(rt.canvas().el.capture.has(7), false)
  assert.equal(rt.canvas().props['data-dragging'], 'false')
  const cvAfter = rt.canvas()
  const cap1 = mev(cvAfter.el)
  cvAfter.props.onClickCapture(cap1)
  assert.equal(cap1.prevented, true)
  assert.equal(cap1.stopped, true)
  const cap2 = mev(cvAfter.el)
  cvAfter.props.onClickCapture(cap2)
  assert.equal(cap2.prevented, false, '拖拽后的点击抑制只生效一次')
  assert.deepEqual(picked, [])

  // 4) 双击空白复位（带动画标记，180ms 后清）；复位后 disabled=true、焦点不抢
  const cvDbl = rt.canvas()
  cvDbl.props.onDoubleClick(mev(cvDbl.el))
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().props['data-resetting'], 'true')
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined)!.props.disabled, true)
  await delay(220)
  assert.equal(rt.canvas().props['data-resetting'], 'false')

  // 5) 键盘：方向键步进 24px、夹紧、未识别键忽略、Home/r/R 复位、焦点不在画布时忽略
  const press = (key: string, targetEl?: FakeEl) => {
    const cv = rt.canvas()
    const ev = mev(cv.el, { key, ...(targetEl === undefined ? {} : { target: targetEl }) })
    cv.props.onKeyDown(ev)
    return ev
  }
  press('ArrowDown')
  assert.equal(transform(), 'translate3d(0px, -24px, 0)')
  press('ArrowRight')
  assert.equal(transform(), 'translate3d(-24px, -24px, 0)')
  press('ArrowLeft')
  assert.equal(transform(), 'translate3d(0px, -24px, 0)')
  press('ArrowUp')
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  const ignored = press('End')
  assert.equal(ignored.prevented, false)
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  // 焦点在卡片上时画布 keydown 不处理（只处理画布自身聚焦）
  const evChild = press('ArrowDown', rt.card('r86q-a').el)
  assert.equal(evChild.prevented, false)
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  // 推到边界
  for (let i = 0; i < 30; i += 1) press('ArrowDown')
  for (let i = 0; i < 30; i += 1) press('ArrowRight')
  assert.equal(transform(), 'translate3d(-534px, -676px, 0)')
  const evR = press('r')
  assert.equal(evR.prevented, true)
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  await delay(220)
  press('ArrowDown')
  press('Home')
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  await delay(220)

  // 6) 复位按钮：复位并焦点回画布
  press('ArrowDown')
  const cvBeforeReset = rt.canvas()
  cvBeforeReset.el.focused = false
  const reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  reset.props.onClick(mev(reset.el))
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().el.focused, true)
  await delay(220)

  // 7) 双击卡片不触发复位；双击空白才复位
  press('ArrowDown')
  assert.equal(transform(), 'translate3d(0px, -24px, 0)')
  const cardEl = rt.card('r86q-a').el
  const cvOnCard = rt.canvas()
  cvOnCard.props.onDoubleClick(mev(cvOnCard.el, { target: cardEl }))
  assert.equal(transform(), 'translate3d(0px, -24px, 0)', '点在卡片上不复位')
  const cvBlank = rt.canvas()
  cvBlank.props.onDoubleClick(mev(cvBlank.el))
  assert.equal(transform(), 'translate3d(0px, 0px, 0)')
  await delay(220)

  // 8) 焦点进入视口外卡片 → 平移使其可见（不抢焦点）
  rt.card('r86q-t').props.onFocus(mev(rt.card('r86q-t').el))
  assert.equal(transform(), 'translate3d(0px, -659px, 0)', 'T 卡（y=1059）在 480 高视口外 → 显现到底')
  rt.card('r86q-q').props.onFocus(mev(rt.card('r86q-q').el))
  assert.equal(transform(), 'translate3d(-517px, -659px, 0)', 'Q 卡（x=593）→ 左移显现到 x=-517 保持 y')
  rt.card('r86q-a').props.onFocus(mev(rt.card('r86q-a').el))
  assert.equal(transform(), 'translate3d(-17px, -75px, 0)')
  rt.card('r86q-a').props.onFocus(mev(rt.card('r86q-a').el))
  assert.equal(transform(), 'translate3d(-17px, -75px, 0)', '已可见的卡片焦点不再抖动')
  rt.unmount()
})

/* ───────────────────────────── QA-R86-12 空白编号/角色 ───────────────────────────── */

test('QA-R86-12 空白编号/角色退化：占位可见文案 + 角色未记录 + meta 行不回归 ↑N', () => {
  const blankId = '   '
  const flow = buildFlow([qNode(blankId, 'x', { title: '', roleId: '', roleName: '' })], [])
  const layout = vm.flowLayoutOf(flow, 320)
  const card = layout.nodes[0]!
  assert.equal(card.codeText, '（无编号）')
  assert.equal(card.codeTitle, '该任务没有编号')
  assert.equal(card.cell.roleText, '角色未记录')
  assert.equal(card.stageKey, 'stage:0:0:角色未记录')
  assert.equal(layout.stages[0]!.name, '角色未记录')
  assert.equal(card.width, 278)
  assert.equal(layout.width, 320)
  assert.equal(layout.height, 176)
  assert.equal(card.dependencyText, '无依赖')
  assert.equal(card.cell.taskTitle, '')

  const rt = mountFlow({ flow, width: 320, height: 480 })
  const host = rt.card(blankId)
  const inner = reactDescendants(host.props.children)
  const titleLine = inner.find((n) => n.props['data-flow-line'] === 'title')!
  const parts = reactDescendants(titleLine.props.children)
  const codeEl = parts[0]!.props
  assert.equal(textOfProps(codeEl.children), '（无编号）')
  assert.equal(codeEl['data-flow-code'], '（无编号）')
  assert.equal(codeEl.title, '该任务没有编号')
  assert.equal(textOfProps(parts[1]!.props.children), '角色未记录')
  assert.equal(textOfProps(parts[3]!.props.children), '')
  const depsEl = inner.find((n) => n.props['data-flow-deps'] !== undefined)!
  assert.equal(textOfProps(depsEl.props.children), '无依赖')
  assert.equal(host.props.title.includes('· 角色 角色未记录 ·'), true)
  assert.equal(host.props.title.endsWith('；无依赖'), true)
  assert.equal(host.props['aria-label'].endsWith('，无依赖'), true)
  assert.equal(host.props['aria-label'].includes('角色 角色未记录'), true)
  assert.equal(inner.some((n) => n.props['data-flow-dep'] !== undefined), false)
  // 单节点图例：无（无依赖/无链接/单容器）
  assert.equal(byHook(rt, 'data-flow-legend').length, 0)
  rt.unmount()
})

/* ───────────────────────────── QA-R86-13 样式与死代码 ───────────────────────────── */

test('QA-R86-13 样式与契约：编号 chip/依赖行规则齐全、region 内无 font-size、旧 r81 路线与字段清零', () => {
  const stylesSrc = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const flowStart = stylesSrc.indexOf('[data-region="task-flow"] {')
  const flowEnd = stylesSrc.indexOf('[data-memory-list] {', flowStart)
  assert.ok(flowStart > 0 && flowEnd > flowStart, '应能切出 task-flow 样式区')
  const css = stylesSrc.slice(flowStart, flowEnd)

  const rule = (selector: string): string => {
    const i = css.indexOf(`${selector} {`)
    assert.ok(i >= 0, `task-flow 区应有规则 ${selector}`)
    const j = css.indexOf('}', i)
    return css.slice(i, j)
  }
  const codeRule = rule('[data-region="task-flow"] [data-flow-line="title"] [data-flow-code]')
  assert.match(codeRule, /overflow:\s*hidden/)
  assert.match(codeRule, /text-overflow:\s*ellipsis/)
  assert.match(codeRule, /font:\s*var\(--dsw-font-xxxs-11/)
  assert.match(codeRule, /white-space:\s*nowrap/)
  const roleRule = rule('[data-region="task-flow"] [data-flow-node-role]')
  assert.match(roleRule, /text-overflow:\s*ellipsis/)
  assert.match(roleRule, /max-width:\s*32%/)

  const depsLineRule = rule('[data-region="task-flow"] [data-flow-line="deps"]')
  assert.match(depsLineRule, /height:\s*16px/)
  assert.match(depsLineRule, /font:\s*var\(--dsw-font-xxxs-11/)
  assert.match(depsLineRule, /gap:\s*4px/)
  const depsRule = rule('[data-region="task-flow"] [data-flow-line="deps"] [data-flow-deps]')
  assert.match(depsRule, /overflow:\s*hidden/)
  assert.match(depsRule, /text-overflow:\s*ellipsis/)
  assert.match(depsRule, /white-space:\s*nowrap/)
  assert.match(depsRule, /min-width:\s*0/)
  const depBadgeRule = rule('[data-region="task-flow"] [data-flow-dep]')
  assert.match(depBadgeRule, /flex:\s*0 0 auto/)
  assert.match(depBadgeRule, /font-weight:\s*500/)
  const pendingRule = rule('[data-region="task-flow"] [data-flow-dep][data-pending]:not([data-pending="0"])')
  assert.match(pendingRule, /color:/)
  assert.equal(css.includes('[data-flow-legend] [data-legend-adjacent]'), true)

  // 整段只用 font 简写 token，不写 font-size（宿主字体 token 是简写复合值）
  assert.equal(css.includes('font-size:'), false, 'task-flow 区不得出现 font-size:')
  // 旧 r81 路线/旧字段清零
  for (const dead of [
    'data-flow-lane-index',
    'data-flow-wave-layout',
    'data-flow-stage-concurrent',
    'data-legend-lanes',
    'data-legend-waves',
    'data-flow-route-span',
    'data-flow-route-same',
  ]) {
    assert.equal(css.includes(dead), false, `styles 不应再含 ${dead}`)
  }

  // 源码契约：link kind 只 'straight' | 'down'；只连相邻层；无同层路线常量/分支
  const vmSrc = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  const tsSrc = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  assert.ok(vmSrc.includes("export type FlowStageLinkKind = 'straight' | 'down'"))
  assert.ok(vmSrc.includes('if (toStage.level !== fromStage.level + 1) continue'))
  for (const src of [vmSrc, tsSrc, css]) {
    for (const dead of ['FLOW_PAD_ROUTE_X', 'data-flow-route-span', 'data-flow-route-same', "'same'", "'span'", '上一阶段', '上一波次']) {
      assert.equal(src.includes(dead), false, `不得残留 ${dead}`)
    }
  }
  assert.equal(/kind:\s*'same'/.test(vmSrc), false)
  // FlowCanvas 渲染：核心字段仍在组件内消费（不是模板死钩子）
  for (const token of [
    'data-flow-stage-link={link.key}',
    'data-flow-link-from={link.fromTask}',
    'data-flow-link-to={link.toTask}',
    'data-upstream-done={link.upstreamDone ? \'true\' : \'false\'}',
    'data-flow-deps title={card.dependencyTitle}',
    'title={card.depBadgeTitle}',
    'data-flow-code={card.codeText}',
    'card.dependencySummary',
    'card.dependencyTitle',
  ]) {
    assert.equal(tsSrc.includes(token), true, `FlowCanvas 应消费 ${token}`)
  }
})
