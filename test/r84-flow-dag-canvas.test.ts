/**
 * r84 · f2 实现方测试：流程图渲染角色容器（层内角色容器 + 容器级箭头 + 保留 r82 平移）。
 *
 * 口径：docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md
 * 覆盖：B1 结构钩子与几何；B2 文案/图例条件；B3 容器级箭头；B4 旧 hook/文案清零；
 *       B5 点击语义；B6 r82 拖拽/键盘/复位；B7 onFocus 平移揭示；B8 退化/取消态；B9 样式守卫。
 * 用自建最小 React hooks + 假 DOM 运行时真实调用 FlowCanvas 事件处理器。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_KEY_STEP,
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

/** 黄金夹具 F：14 任务、5 角色、10 条有效任务边 → 3 层 / 7 容器 / 5 条容器级箭头。 */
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
  const nodes = spec.map(([id, r]) => nodeOf(id, { roleId: roles[r]![0], roleName: roles[r]![1] }))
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

function allText(rt: { hosts: HostNode[] }): string {
  const pieces: string[] = []
  const walk = (v: unknown): void => {
    if (typeof v === 'string' || typeof v === 'number') {
      pieces.push(String(v))
      return
    }
    if (Array.isArray(v)) {
      v.forEach(walk)
      return
    }
    if (v !== null && typeof v === 'object' && 'props' in (v as { props?: unknown })) {
      walk((v as { props: { children?: unknown } }).props.children)
    }
  }
  for (const h of rt.hosts) walk(h.props.children)
  return pieces.join('|')
}

function cssRule(css: string, selector: string): string {
  let i = css.indexOf(`${selector} {`)
  if (i < 0) i = css.indexOf(`${selector},`)
  if (i < 0) return ''
  const j = css.indexOf('}', i)
  return css.slice(i, j + 1)
}

/* ───────────────────────────── 自建最小 React 运行时（真调 handler） ───────────────────────────── */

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
  useId: () => ':r84c:',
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
  'data-flow-stage-link',
  'data-flow-node',
  'data-flow-legend',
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


/* ───────────────────────────── B1 黄金夹具 F @1600：结构 + 几何 ───────────────────────────── */

test('r84-B1 黄金夹具 F @1600：层/层头/角色容器/卡片网格/容器级箭头钩子与坐标', () => {
  const flow = fixtureF()
  const rt = mountFlow({ flow, width: 1600, height: 480 })
  const layout = flowLayoutOf(flow, 1600)

  // 层与容器数量
  const tiers = byHook(rt, 'data-flow-tier')
  assert.equal(tiers.length, layout.levels.length)
  assert.equal(tiers.length, 3, 'F 应分 3 层')
  const tierHeads = byHook(rt, 'data-flow-tier-head')
  assert.equal(tierHeads.length, 3)
  const stages = byHook(rt, 'data-flow-stage')
  assert.equal(stages.length, layout.stages.length)
  assert.equal(stages.length, 7, 'F 应为 7 个角色容器')
  assert.equal(byHook(rt, 'data-flow-node').length, 14)
  const paths = byHook(rt, 'data-flow-stage-link')
  assert.equal(paths.length, layout.stageLinks.length)
  assert.equal(paths.length, 5, '10 条任务边归并为 5 条容器级箭头')

  // 层行几何 + 层头
  layout.levels.forEach((level, i) => {
    const tier = tiers[i]!
    assert.equal(tier.props['data-flow-tier'], level.key)
    assert.equal(tier.props['data-flow-level'], String(level.level))
    assert.equal(tier.props.style.left, 0)
    assert.equal(tier.props.style.top, level.y)
    assert.equal(tier.props.style.height, level.height)
    assert.equal(tier.props.style.width, layout.width)
    const head = tierHeads[i]!
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 3)
    assert.equal(String(head.props[ARIA_ATTR]), `第 ${level.level + 1} 层：${level.containerCount} 个角色容器，${level.count} 个任务`)
    assert.equal(head.props.children, `第 ${level.level + 1} 层`)
  })

  // 容器几何（相对层行：top = 26）、索引、层级、容器列
  const stageNodes = stages.map((h) => h)
  layout.stages.forEach((stage, i) => {
    const dom = stageNodes.find((h) => h.props['data-flow-stage'] === stage.key)
    assert.ok(dom, `应渲染容器 ${stage.key}`)
    assert.equal(dom!.props['data-flow-stage-index'], String(stage.index))
    assert.equal(dom!.props['data-flow-level'], String(stage.level))
    assert.equal(dom!.props['data-flow-container-col'], String(stage.col))
    assert.equal(dom!.props.style.left, stage.x)
    assert.equal(dom!.props.style.top, stage.y - stage.level * 0 - layout.levels[stage.level]!.y)
    assert.equal(dom!.props.style.width, stage.width)
    assert.equal(dom!.props.style.height, stage.height)
    const stageHead = rt.hosts.find((h) => h.props['data-flow-stage-head'] !== undefined && h.props.style.width === stage.headWidth && String(h.props[ARIA_ATTR]).includes(`第 ${stage.level + 1} 层角色容器：${stage.name}，共 ${stage.count} 个任务`))
    // 每层每个容器恰好一个头（用父-子关系不可得时，用容器内窗口顺序：头紧邻容器之后）
    const ci = rt.hosts.indexOf(dom!)
    assert.ok(rt.hosts[ci + 1] && rt.hosts[ci + 1]!.props['data-flow-stage-head'] !== undefined, '容器后紧跟容器头')
    assert.ok(stageHead, `应存在容器头：${stage.key}`)
    assert.equal(rt.hosts[ci + 1]!.props.role, 'heading')
    assert.equal(rt.hosts[ci + 1]!.props['aria-level'], 4)
    assert.equal(rt.hosts[ci + 1]!.props.style.height, stage.headHeight)
    assert.equal(rt.hosts[ci + 1]!.props.style.width, stage.headWidth)
    assert.ok(String(rt.hosts[ci + 1]!.props[ARIA_ATTR]).includes(stage.allDone ? '，全部完成' : ''))
  })

  // T5：容器内 row1 col0（容器内网格坐标）与相对坐标
  const t5 = layout.nodes.find((c) => c.node.id === 'T5')!
  assert.equal(t5.row, 1)
  assert.equal(t5.col, 0)
  const t5stage = layout.stages[t5.stageIndex]!
  assert.equal(t5stage.cols, 2)
  const t5dom = rt.card('T5')
  assert.equal(t5dom.props['data-flow-row'], '1')
  assert.equal(t5dom.props['data-flow-col'], '0')
  assert.equal(t5dom.props['data-flow-stage-index'], String(t5stage.index))
  assert.equal(t5dom.props.style.left, t5.x - t5stage.x)
  assert.equal(t5dom.props.style.top, t5.y - t5stage.y)
  assert.equal(t5dom.props.style.width, t5.width)
  assert.equal(t5dom.props.style.height, t5.height)
  assert.equal(t5dom.props['data-status'], 'done')
  assert.equal(t5dom.type, 'button')
  assert.equal(t5dom.props.type, 'button')
  // role/name/count 钩子（r75/r78 保留）：角色名、图标、×N
  const names = byHook(rt, 'data-flow-stage-name')
  const counts = byHook(rt, 'data-flow-stage-count')
  const icons = byHook(rt, 'data-flow-stage-icon')
  assert.equal(names.length, 7)
  assert.equal(icons.length, 7)
  for (const s of layout.stages) {
    assert.ok(names.some((n) => String(n.props.title) === s.name))
    assert.ok(icons.some((n) => n.props['data-icon'] === s.icon))
    if (s.count > 1) {
      assert.ok(counts.some((c) => c.props.children === `×${s.count}`), `应有 ×${s.count}`)
    }
  }
  assert.deepEqual(
    layout.levels.map((l) => l.stages.reduce((n, s) => n + s.count, 0)),
    [5, 3, 6],
  )
  rt.unmount()
})

/* ───────────────────────────── B2 文案与图例条件 ───────────────────────────── */

test('r84-B2 画布 aria / 图例条件分支（空态、单容器、仅容器段、全部段顺序 + title 拼接）', () => {
  const flow = fixtureF()
  const rt = mountFlow({ flow, width: 1600, height: 480 })
  const layout = flowLayoutOf(flow, 1600)
  const bounds = flowPanMaxOf(layout.width, layout.height, 1600, 480)
  const canPan = bounds.maxX > 0 || bounds.maxY > 0
  assert.equal(canPan, true, 'F@1600x480：高 624 > 480 → 可平移')
  const canvas = rt.canvas()
  const base = `依赖流程图，共 ${layout.levels.length} 层（依赖层级）、${layout.stages.length} 个角色容器、${layout.nodes.length} 个任务；每层自上而下，同一层内角色容器从左到右`
  const adjacentText = '；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里'
  const linkText = '；实线箭头表示上游已完成，虚线表示上游未完成'
  const panText = '；可拖动平移，方向键移动，Home 键复位'
  assert.equal(String(canvas.props[ARIA_ATTR]), `${base}${adjacentText}${linkText}${panText}`)
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, 0)
  assert.equal(canvas.props['data-can-pan'], 'true')

  // 图例：层 → 容器 → 相邻层说明 → solid/dashed（顺序）
  const legend = rt.find((h) => h.props['data-flow-legend'] !== undefined)!
  assert.ok(legend)
  assert.equal(
    legend.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )
  const legendHtml = JSON.stringify(legend.props.children)
  const iLevels = legendHtml.indexOf('data-legend-levels')
  const iContainers = legendHtml.indexOf('data-legend-containers')
  const iAdjacent = legendHtml.indexOf('data-legend-adjacent')
  const iSolid = legendHtml.indexOf('"data-legend-line":"solid"')
  const iDashed = legendHtml.indexOf('"data-legend-line":"dashed"')
  assert.ok(iLevels >= 0 && iContainers > iLevels && iAdjacent > iContainers && iSolid > iAdjacent && iDashed > iSolid, '图例段顺序：层→容器→相邻层→solid→dashed')
  assert.ok(String(byHook(rt, 'data-legend-adjacent')[0]!.props.children).includes('箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」'))
  assert.ok(String(byHook(rt, 'data-legend-levels')[0]!.props.children).includes('自上而下 = 依赖层级'))
  assert.ok(String(byHook(rt, 'data-legend-containers')[0]!.props.children).includes('同层同一角色的任务 = 一个角色容器'))
  rt.unmount()

  // 单节点单容器：无图例、无箭头、无平移；aria 无连线/平移后缀，tabIndex=-1、无工具栏
  const single = flowOf([nodeOf('S1', { roleId: 's', roleName: '单人' })])
  const one = mountFlow({ flow: single, width: 320, height: 480 })
  assert.equal(one.find((h) => h.props['data-flow-legend']), undefined, '单容器单层不得渲染图例')
  assert.equal(byHook(one, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(one, 'data-legend-line').length, 0)
  assert.equal(one.canvas().props.tabIndex, -1)
  assert.equal(one.canvas().props['data-can-pan'], 'false')
  assert.equal(one.find((h) => h.props['data-flow-toolbar']), undefined)
  assert.equal(
    String(one.canvas().props[ARIA_ATTR]),
    '依赖流程图，共 1 层（依赖层级）、1 个角色容器、1 个任务；每层自上而下，同一层内角色容器从左到右',
  )
  one.unmount()

  // 仅容器段：两个根角色（R=1，C=2，无 links）→ 图例仅容器段；aria 无连线后缀
  const roots = flowOf([
    nodeOf('r1', { roleId: 'a', roleName: '角色1' }),
    nodeOf('r2', { roleId: 'b', roleName: '角色2' }),
  ])
  const twoRoots = mountFlow({ flow: roots, width: 320, height: 480 })
  const lr = twoRoots.find((h) => h.props['data-flow-legend'] !== undefined)!
  assert.ok(lr, '多容器即使无连线也有图例')
  assert.equal(lr.props.title, '同层同一角色的任务 = 一个角色容器')
  assert.equal(byHook(twoRoots, 'data-legend-levels').length, 0, 'R=1 不显示层段')
  assert.equal(byHook(twoRoots, 'data-legend-containers').length, 1)
  assert.equal(byHook(twoRoots, 'data-legend-line').length, 0, '无 links 不显示线型段')
  const lrLayout = flowLayoutOf(roots, 320)
  assert.equal(
    String(twoRoots.canvas().props[ARIA_ATTR]),
    `依赖流程图，共 ${lrLayout.levels.length} 层（依赖层级）、${lrLayout.stages.length} 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右${twoRoots.canvas().props['data-can-pan'] === 'true' ? panText : ''}`,
  )
  assert.equal(String(twoRoots.canvas().props[ARIA_ATTR]).includes('实线箭头'), false)
  twoRoots.unmount()
})

/* ───────────────────────────── B3 容器级箭头 ───────────────────────────── */

test('r84-B3 容器级箭头：path 与 stageLinks 一一对应、纯同容器边不新增 path、upstreamDone 实/虚线', () => {
  const flow = fixtureF()
  const withFalse = fixtureF()
  // T8→T11 传 upstreamDone=false（该条贡献边任一 false → 容器级箭头 false）
  withFalse.edges = withFalse.edges.map((e) =>
    e.from === 'T8' && e.to === 'T11' ? edge('T8', 'T11', false) : e,
  ) as FlowEdgeView[]
  const rt = mountFlow({ flow: withFalse, width: 1600, height: 480 })
  const layout = flowLayoutOf(withFalse, 1600)
  const paths = byHook(rt, 'data-flow-stage-link')
  assert.equal(paths.length, layout.stageLinks.length, '任务边按容器归并后一一对应')
  assert.equal(paths.length, 5, '10 条任务边 → 5 条容器级箭头')
  const markerId = 'auto-team-flow-arrow-r84c'
  layout.stageLinks.forEach((link, i) => {
    const p = paths[i]!
    assert.equal(p.type, 'path')
    assert.equal(p.props['data-flow-stage-link'], link.key)
    assert.equal(p.props['data-flow-link-kind'], link.kind)
    assert.equal(p.props['data-flow-link-from-stage'], link.fromStage)
    assert.equal(p.props['data-flow-link-to-stage'], link.toStage)
    assert.equal(p.props['data-flow-link-from-level'], String(link.fromLevel))
    assert.equal(p.props['data-flow-link-to-level'], String(link.toLevel))
    assert.equal(p.props['data-flow-link-from'], link.fromTask)
    assert.equal(p.props['data-flow-link-to'], link.toTask)
    assert.equal(p.props['data-upstream-done'], link.upstreamDone ? 'true' : 'false')
    assert.equal(p.props.d, link.d)
    assert.equal(p.props.fill, 'none')
    assert.equal(p.props.markerEnd, `url(#${markerId}-${link.upstreamDone ? 'done' : 'undone'})`)
  })
  // false 的那条：实/虚线口径取 link.upstreamDone（该条贡献边任一 false → false）
  const toT11 = paths.find((p) => p.props['data-flow-link-to'] === 'T11')!
  assert.ok(toT11)
  assert.equal(toT11.props['data-upstream-done'], 'false')
  assert.ok(String(toT11.props.markerEnd).endsWith('-undone)'))
  // 其余 4 条仍为 true/done
  assert.equal(paths.filter((p) => p.props['data-upstream-done'] === 'true').length, 4)
  // 箭头 marker 定义仍存在（done/undone 两只 + aria-hidden SVG）
  const arrows = byHook(rt, 'data-flow-arrow')
  assert.deepEqual(arrows.map((a) => a.props['data-flow-arrow']).sort(), ['done', 'undone'])
  const svg = rt.find((h) => h.props['data-flow-edges'] !== undefined)!
  assert.equal(svg.props['aria-hidden'], 'true')
  assert.equal(svg.props.focusable, 'false')
  assert.equal(svg.props.width, layout.width)
  assert.equal(svg.props.height, layout.height)
  rt.unmount()
})

/* ───────────────────────────── B4 旧 hook / 文案清零 + 空态 ───────────────────────────── */

test('r84-B4 旧属性与旧文案清零；空态为 canvas(tabIndex=-1) > p[data-flow-empty]', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  for (const h of rt.hosts) {
    assert.equal(h.props['data-flow-lane-index'], undefined, 'data-flow-lane-index 必须清零')
    assert.equal(h.props['data-flow-stage-badge'], undefined, 'data-flow-stage-badge 必须清零')
    assert.equal(h.props['data-legend-lanes'], undefined, 'data-legend-lanes 必须清零')
  }
  const text = allText(rt)
  for (const old of ['角色流程', '角色列', '链路流程', '同一角色的任务在同一列', '并排的多个角色列', '按角色列出任务', '上一阶段', '上一波次']) {
    assert.equal(text.includes(old), false, `旧文案残留：${old}`)
  }
  assert.equal(text.includes('第 1 层'), true)
  rt.unmount()

  // 空态：canvas 存在但不可聚焦、aria 声明暂无任务；无层/容器/箭头/图例/工具栏
  const empty = mountFlow({ flow: flowOf([]), width: 320, height: 480 })
  const canvas = empty.canvas()
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(String(canvas.props[ARIA_ATTR]), '依赖流程图，暂无任务')
  assert.equal(empty.find((h) => h.props['data-flow-toolbar']), undefined)
  assert.equal(byHook(empty, 'data-flow-tier').length, 0)
  assert.equal(byHook(empty, 'data-flow-stage').length, 0)
  assert.equal(byHook(empty, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(empty, 'data-flow-legend').length, 0)
  assert.equal(byHook(empty, 'data-flow-viewport').length, 0)
  const p = empty.find((h) => h.props['data-flow-empty'] !== undefined)!
  assert.ok(p)
  assert.equal(p.props.children, '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  assert.equal(allText(empty).includes('链路'), false)
  empty.unmount()
})

/* ───────────────────────────── B5 点击语义（r82 保留） ───────────────────────────── */

test('r84-B5 点击：无成员先交不可跳原因再选中任务；有可跳成员走 onJump 且不选中', () => {
  const flow = fixtureF()
  const selected: string[] = []
  const jumps: any[] = []
  const rt = mountFlow({
    flow,
    width: 1600,
    height: 480,
    onSelectTask: (id) => selected.push(id),
    onJump: (j) => jumps.push(j),
  })
  const card = rt.card('T1')
  card.props.onClick(mev(card.el))
  assert.deepEqual(selected, ['T1'], '无成员：选中任务')
  assert.equal(jumps.length, 1)
  assert.equal(jumps[0].available, false)
  assert.ok(jumps[0].reason, '不可跳必须带回原因（禁止静默）')
  assert.equal(card.props['data-member-jump'], 'unavailable')
  rt.unmount()

  const selected2: string[] = []
  const jumps2: any[] = []
  const rt2 = mountFlow({
    flow,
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
  assert.equal(jumps2[0].memberId, 'm-T1')
  assert.deepEqual(selected2, [], '可跳时走 onJump，不重复选中')
  // T2 名下无成员 → 不可跳
  const t2 = rt2.card('T2')
  assert.equal(t2.props['data-member-jump'], 'unavailable')
  rt2.unmount()
})

/* ───────────────────────────── B6 r82 平移/键盘/复位保留 ───────────────────────────── */

test('r84-B6 拖拽阈值 + 1:1 跟随/夹紧 + 点击抑制一次 + 键盘步进/Home 复位 + 复位按钮焦点回画布', async () => {
  const flow = fixtureF()
  const rt = mountFlow({ flow, width: 320, height: 480 })
  const layout = flowLayoutOf(flow, 320)
  const bounds = flowPanMaxOf(layout.width, layout.height, 320, 480)
  assert.equal(layout.width, 854, 'W=320 → 3 容器溢出宽 854')
  assert.equal(bounds.maxX, 534)
  assert.equal(bounds.maxY, layout.height - 480)
  assert.equal(FLOW_KEY_STEP, 24)
  assert.equal(decodeURIComponent(ARIA_ATTR).length > 0, true)

  let canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(canvas.props.tabIndex, 0)
  assert.equal(rt.viewport().el.style.transform, undefined)
  let reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, true)
  assert.equal(reset.props.title, '复位视图（Home）')

  // <4px：不写 transform、不捕获指针、不吞 click
  const down = pev(canvas.el, { clientX: 100, clientY: 100 })
  canvas.props.onPointerDown(down)
  assert.equal(down.prevented, false, 'pointerdown 不得 preventDefault')
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 103, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, undefined)
  assert.equal(rt.canvas().props['data-dragging'], 'false')
  assert.deepEqual(rt.canvas().el.pointerCaptureCalls, [])
  rt.canvas().props.onPointerUp(pev(canvas.el, { clientX: 103, clientY: 100 }))
  const pass = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(pass)
  assert.equal(pass.prevented, false)

  // ≥4px：1:1 跟随，拖到边界外夹紧
  rt.canvas().props.onPointerDown(pev(canvas.el, { clientX: 200, clientY: 200 }))
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 180, clientY: 190 }))
  assert.equal(rt.canvas().props['data-dragging'], 'true')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-20px, -10px, 0)')
  assert.deepEqual(rt.canvas().el.pointerCaptureCalls, [1])
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: -2000, clientY: -2000 }))
  assert.equal(rt.viewport().el.style.transform, `translate3d(${-bounds.maxX}px, ${-bounds.maxY}px, 0)`, '夹紧到 [-maxX,0]x[-maxY,0]')
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 2000, clientY: 2000 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)', '正向越界夹回 0')
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 140, clientY: 180 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-60px, -20px, 0)')
  rt.canvas().props.onPointerUp(pev(canvas.el, { clientX: 140, clientY: 180 }))
  assert.equal(rt.canvas().props['data-dragging'], 'false')
  // 拖动后首个 click 被抑制且只抑制一次（0ms 兜底前后：capture 后立即捕获已被消费）
  const cap1 = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(cap1)
  assert.equal(cap1.prevented, true)
  assert.equal(cap1.stopped, true)
  const cap2 = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(cap2)
  assert.equal(cap2.prevented, false, '抑制只生效一次')
  reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, false)
  assert.ok(String(rt.canvas().props[ARIA_ATTR]).includes('；可拖动平移，方向键移动，Home 键复位'))

  // 复位按钮：归零 + 焦点回画布 + resetting 过渡
  rt.canvas().el.focused = false
  reset.props.onClick(mev(reset.el))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().el.focused, true)
  assert.equal(rt.canvas().props['data-resetting'], 'true')
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined)!.props.disabled, true)
  await delay(230)
  assert.equal(rt.canvas().props['data-resetting'], 'false')

  // 键盘：ArrowDown=-24、ArrowUp 回、卡片冒泡目标不抢键、Home 复位
  const key1 = mev(rt.canvas().el)
  rt.canvas().props.onKeyDown(key1)
  assert.equal(key1.prevented, false)
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -48px, 0)')
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowUp' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  const fromCard = mev(rt.card('T1').el, { key: 'ArrowDown', target: rt.card('T1').el, currentTarget: rt.canvas().el })
  rt.canvas().props.onKeyDown(fromCard)
  assert.equal(fromCard.prevented, false, '卡片上的方向键不抢')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  const home = mev(rt.canvas().el, { key: 'Home' })
  rt.canvas().props.onKeyDown(home)
  assert.equal(home.prevented, true)
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().props['data-resetting'], 'true')
  await delay(230)
  assert.equal(rt.canvas().props['data-resetting'], 'false')

  // 双击画布空白复位；双击卡片不复位
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  const dblCard = mev(rt.canvas().el, { target: rt.card('T1').el })
  rt.canvas().props.onDoubleClick(dblCard)
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  const dblCanvas = mev(rt.canvas().el, { target: rt.canvas().el })
  rt.canvas().props.onDoubleClick(dblCanvas)
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  rt.unmount()
})

/* ───────────────────────────── B7 onFocus 平移揭示 ───────────────────────────── */

test('r84-B7 卡片获得焦点时用 flowRevealPan 平移进可视区（不重置到 0）', () => {
  const flow = fixtureF()
  const rt = mountFlow({ flow, width: 320, height: 480 })
  const layout = flowLayoutOf(flow, 320)
  const bounds = flowPanMaxOf(layout.width, layout.height, 320, 480)
  const size = { width: 320, height: 480 }
  const cardT14 = layout.nodes.find((c) => c.node.id === 'T14')!
  rt.card('T14').props.onFocus()
  const expected = flowRevealPan({ x: 0, y: 0 }, bounds, { x: cardT14.x, y: cardT14.y, width: cardT14.width, height: cardT14.height }, size)
  assert.ok(expected.y < 0 || expected.x < 0, 'T14 初始在视口外，应发生平移')
  assert.equal(rt.viewport().el.style.transform, `translate3d(${expected.x}px, ${expected.y}px, 0)`)
  // 再聚焦到已可见的另一张卡：不跳到 0
  const cardT13 = layout.nodes.find((c) => c.node.id === 'T13')!
  rt.card('T13').props.onFocus()
  const expected2 = flowRevealPan(expected, bounds, { x: cardT13.x, y: cardT13.y, width: cardT13.width, height: cardT13.height }, size)
  assert.equal(rt.viewport().el.style.transform, `translate3d(${expected2.x}px, ${expected2.y}px, 0)`)
  // 聚焦回 T1：只做必要揭示，不会把视图整个弹回 0（已有平移保持）
  const cardT1 = layout.nodes.find((c) => c.node.id === 'T1')!
  rt.card('T1').props.onFocus()
  const expected3 = flowRevealPan(expected2, bounds, { x: cardT1.x, y: cardT1.y, width: cardT1.width, height: cardT1.height }, size)
  assert.equal(rt.viewport().el.style.transform, `translate3d(${expected3.x}px, ${expected3.y}px, 0)`)
  assert.notDeepEqual(expected3, { x: 0, y: 0 }, '聚焦不重置平移')
  assert.ok(expected3.y <= 0 && expected3.x <= 0 && expected3.x >= -bounds.maxX && expected3.y >= -bounds.maxY)
  rt.unmount()
})

/* ───────────────────────────── B8 退化 / 状态 ───────────────────────────── */

test('r84-B8 取消任务保留且容器不标全部完成；单容器/空/全 done 口径', () => {
  const flow = fixtureF()
  flow.nodes = flow.nodes.map((n) => (n.id === 'T14' ? { ...n, status: 'cancelled' as TaskStatus } : n))
  const rt = mountFlow({ flow, width: 1600, height: 480 })
  const layout = flowLayoutOf(flow, 1600)
  const t14 = layout.nodes.find((c) => c.node.id === 'T14')!
  const stage = layout.stages[t14.stageIndex]!
  assert.equal(stage.allDone, false)
  const dom = byHook(rt, 'data-flow-stage').find((h) => h.props['data-flow-stage'] === stage.key)!
  const ci = rt.hosts.indexOf(dom)
  const head = rt.hosts[ci + 1]!
  assert.equal(head.props['data-flow-stage-head'] !== undefined, true)
  assert.equal(String(head.props[ARIA_ATTR]), `第 ${stage.level + 1} 层角色容器：${stage.name}，共 ${stage.count} 个任务`)
  assert.equal(String(head.props[ARIA_ATTR]).includes('全部完成'), false)
  // 其他容器仍标全部完成
  assert.ok(rt.hosts.some((h) => h.props['data-flow-stage-head'] !== undefined && String(h.props[ARIA_ATTR]).endsWith('全部完成')))
  // 取消任务仍渲染且状态 tone 可见
  const c14 = rt.card('T14')
  assert.equal(c14.props['data-status'], 'cancelled')
  assert.ok(String(c14.props['data-tone']).length > 0)
  rt.unmount()

  // 全部 done → 每个容器尾部都带「全部完成」
  const doneRt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const doneHeads = byHook(doneRt, 'data-flow-stage-head')
  assert.equal(doneHeads.length, 7)
  assert.equal(doneHeads.every((h) => String(h.props[ARIA_ATTR]).endsWith('，全部完成')), true)
  doneRt.unmount()

  // 非数组/缺省 edges：不抛错，仍按角色根容器渲染
  const odd = { nodes: [nodeOf('o1', { roleId: 'a', roleName: '角色1' })] } as unknown as FlowView
  const oddRt = mountFlow({ flow: odd, width: 320, height: 480 })
  assert.equal(byHook(oddRt, 'data-flow-node').length, 1)
  assert.equal(byHook(oddRt, 'data-flow-stage-link').length, 0)
  oddRt.unmount()
})

/* ───────────────────────────── B9 样式守卫 ───────────────────────────── */

test('r84-B9 样式：角色容器/层头/图例/空态 token 与无 z-index 冲突；旧 badge 规则删除', () => {
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const src = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const rule = (sel: string): string => cssRule(css, sel)
  const T = '[data-region="task-flow"]'

  assert.equal(css.includes('[data-flow-stage-badge]'), false, '旧阶段徽标规则删除')
  assert.equal(/data-flow-lane-index/.test(src), false, 'FlowCanvas 不得再写 lane index')
  assert.equal(/data-flow-stage-badge/.test(src), false, 'FlowCanvas 不得再写 stage badge')
  assert.ok(src.includes('data-flow-tier-head'))
  assert.ok(src.includes('data-flow-level={String(level.level)}') || src.includes("data-flow-level={String(level.level)}"), '层行/容器带 data-flow-level')

  const tier = rule(`${T} [data-flow-tier]`)
  assert.ok(tier.includes('position: absolute'))
  assert.equal(/z-index/.test(tier), false, '依赖层级行不建 z-index 栈')
  const tierHead = rule(`${T} [data-flow-tier-head]`)
  assert.ok(tierHead.includes('z-index: 4'))
  assert.ok(tierHead.includes('font: var(--dsw-font-xxxs-11'))
  assert.ok(tierHead.includes('background: var(--dsw-alias-bg-base'))
  assert.ok(tierHead.includes('color: var(--dsw-alias-label-secondary'))
  assert.ok(tierHead.includes('left: 12px'))
  assert.ok(tierHead.includes('top: 0'))
  assert.ok(tierHead.includes('height: 20px'))
  const stage = rule(`${T} [data-flow-stage]`)
  assert.ok(stage.includes('border: 1px solid var(--dsw-alias-border-l2'))
  assert.ok(stage.includes('background: var(--dsw-alias-bg-layer-1'))
  const stageHead = rule(`${T} [data-flow-stage-head]`)
  assert.ok(stageHead.includes('height: 32px'))
  assert.ok(stageHead.includes('border-bottom: 1px solid var(--dsw-alias-border-l1'))
  assert.ok(stageHead.includes('background: var(--dsw-alias-bg-layer-2'))
  const count = rule(`${T} [data-flow-stage-count]`)
  assert.equal(/\bborder:/.test(count), false, '计数徽标无边框')
  assert.ok(count.includes('background: var(--dsw-alias-bg-base'))
  const empty = rule(`${T} [data-flow-empty]`)
  assert.ok(empty.includes('padding: 12px'))
  const link = rule(`${T} [data-flow-stage-link]`)
  assert.ok(link.includes('stroke-linejoin: round'))
  assert.ok(link.includes('stroke: var(--dsw-alias-label-secondary'))
  const linkDone = rule(`${T} [data-flow-stage-link][data-upstream-done="true"]`)
  assert.ok(linkDone.includes('var(--dsw-alias-state-success-primary'))
  assert.ok(linkDone.includes('stroke-dasharray: none'))
  const arrowDone = rule(`${T} [data-flow-arrow="done"]`)
  assert.ok(arrowDone.includes('fill: var(--dsw-alias-state-success-primary'))
  const arrowUndone = rule(`${T} [data-flow-arrow="undone"]`)
  assert.ok(arrowUndone.includes('fill: var(--dsw-alias-label-secondary'))
  const legendSpan = rule(`${T} [data-flow-legend] [data-legend-levels],`)
  assert.ok(legendSpan.length > 0 || rule(`${T} [data-flow-legend] [data-legend-levels]`).length > 0)
  // 字体只能用复合简写
  assert.equal(/font-size:\s*var\(--dsw/.test(css), false)
  // 悬停/焦点/禁用保留
  assert.ok(rule(`${T} [data-flow-node]:focus-visible`).includes('outline'))
  assert.ok(rule(`${T} [data-flow-node]:hover`).includes('border-color'))
  assert.ok(rule(`${T} [data-flow-reset]:focus-visible`).includes('outline'))
  // 图例文案各出现两处：legendParts（title 拼接）与可见段 span（同一真值）
  assert.equal(src.split('自上而下 = 依赖层级').length - 1, 2)
  assert.equal(src.split('同层同一角色的任务 = 一个角色容器').length - 1, 2)
})

/* ───────────────────────────── 收尾：直接跑 FlowCanvas 依赖与结构 ───────────────────────────── */

test('r84-B10 组件文本：新类名/新 props 缺省不崩（成员缺省、onJump 缺省、closedRun 缺省）', () => {
  const rt = mountFlow({ flow: fixtureF(), width: 1600, height: 480 })
  const card = rt.card('T1')
  const selected: string[] = []
  // mountFlow 默认 onSelectTask 为 noop，重挂一次带收集
  rt.unmount()
  const rt2 = mountFlow({ flow: fixtureF(), width: 1600, height: 480, onSelectTask: (id) => selected.push(id) })
  rt2.card('T1').props.onClick(mev(rt2.card('T1').el))
  assert.deepEqual(selected, ['T1'])
  assert.equal(card.props['data-flow-node'], 'T1')
  rt2.unmount()
})
