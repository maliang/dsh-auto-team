/**
 * r87 QA 独立验收：角色容器头宽 = 容器宽 − 2×border，头部不再盖住右边框。
 *
 * 口径（任务卡 q1）：
 *   1) 布局：`headWidth = width − 2×FLOW_STAGE_BORDER`（跨多列 / 单列 / 320 宽 / 多角色 / 多层级）；
 *   2) DOM：`[data-flow-stage-head]` 的 inline style.width === headWidth，
 *      头部右缘 = stage.x + 1 + headWidth = stage.x + stage.width − 1（恰留 1px 右边框）；
 *   3) CSS：容器 border 1px，头 `overflow: hidden`、含 `border-radius`；
 *   4) 负向：把 headWidth 改回 colW 时本文件必红（手动变异 M1 见 QA 报告 §4；
 *      文件内另有不依赖实现改动的旧值模拟断言，防止判据本身假绿）。
 *
 * 夹具全部独立自建（`r87q-*` 前缀），不复用实现方测试的夹具/运行时不 import 任何测试工具。
 * 结构：自建最小 React hooks 调度器 + 假 DOM，transpile 真实 FlowCanvas.tsx 渲染并读宿主元素 props。
 * 运行：node --test test/r87-stage-head-border-qa.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_STAGE_BORDER,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowLayout, FlowStageView } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 独立夹具（r87q-*） ───────────────────────────── */

function qNode(id: string, role: string): FlowNodeView {
  return {
    id: `r87q-${id}`,
    title: `验收任务 ${id}`,
    status: 'done',
    roleId: `r87q-${role}`,
    roleName: `r87q 角色 ${role}`,
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration: { state: 'not-started', text: '—' },
  } as FlowNodeView
}

function edge(from: string, to: string): FlowEdgeView {
  return { from: `r87q-${from}`, to: `r87q-${to}`, upstreamDone: true } as unknown as FlowEdgeView
}

function mk(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 0, rows: 0 }
}

/** A：单角色单任务（单列）。 */
function fixtureSolo(): FlowView {
  return mk([qNode('s1', 'solo')])
}

/** B：2 角色同层、3 任务（alpha 2 个 / beta 1 个）。 */
function fixtureTwoRoles(): FlowView {
  return mk([qNode('m1', 'alpha'), qNode('m2', 'alpha'), qNode('m3', 'beta')])
}

/** C：3 角色同层各 1 任务（alpha 额外 1 个 → 2 行）——900 宽下 3 列等分带小数。 */
function fixtureThreeRoles(): FlowView {
  return mk([
    qNode('t1', 'alpha'),
    qNode('t2', 'beta'),
    qNode('t3', 'gamma'),
    qNode('t4', 'alpha'),
  ])
}

/**
 * D：多角色多层（7 容器 / 4 层）：
 *   L0 alpha, beta
 *   L1 gamma(a1→b1,b2), delta(a2→b3)
 *   L2 epsilon(b1,b3→c1), alpha(b2→c2 角色复现)
 *   L3 zeta(c1→d1)
 */
function fixtureMultiLevel(): FlowView {
  return mk(
    [
      qNode('a1', 'alpha'),
      qNode('a2', 'beta'),
      qNode('b1', 'gamma'),
      qNode('b2', 'gamma'),
      qNode('b3', 'delta'),
      qNode('c1', 'epsilon'),
      qNode('c2', 'alpha'),
      qNode('d1', 'zeta'),
    ],
    [
      edge('a1', 'b1'),
      edge('a1', 'b2'),
      edge('a2', 'b3'),
      edge('b1', 'c1'),
      edge('b3', 'c1'),
      edge('b2', 'c2'),
      edge('c1', 'd1'),
    ],
  )
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function stageOf(layout: FlowLayout, roleKey: string, level?: number): FlowStageView {
  const found = layout.stages.find(
    (s) => s.roleKey === roleKey && (level === undefined || s.level === level),
  )
  assert.ok(found, `缺容器 ${roleKey}@${level}`)
  return found!
}

/** 头部右缘（由容器左缘 + 1px 左边框 + 头宽推算）。 */
function headRightOf(stage: FlowStageView, headWidth: number): number {
  return round2(stage.x + FLOW_STAGE_BORDER + headWidth)
}

/** 判据：头部右缘必须恰好落在容器外右缘 − 1px（不侵入右边框）。 */
function headFits(stage: FlowStageView, headWidth: number): boolean {
  return headRightOf(stage, headWidth) === round2(stage.x + stage.width - FLOW_STAGE_BORDER)
}

function assertHeadGeometry(layout: FlowLayout, tag: string): void {
  assert.ok(layout.stages.length > 0, `${tag} 应有容器`)
  for (const stage of layout.stages) {
    assert.equal(
      stage.headWidth,
      round2(stage.width - 2 * FLOW_STAGE_BORDER),
      `${tag} ${stage.key} headWidth 应等于 width − 2×border`,
    )
    assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT, `${tag} ${stage.key} headHeight`)
    assert.ok(stage.headWidth > 0 && stage.headWidth < stage.width, `${tag} ${stage.key} headWidth 必须在 (0,width)`)
    assert.equal(
      headRightOf(stage, stage.headWidth),
      round2(stage.x + stage.width - FLOW_STAGE_BORDER),
      `${tag} ${stage.key} 头右缘应等于 stage.x + 1 + headWidth = stage.x + width − 1`,
    )
    assert.equal(headFits(stage, stage.headWidth), true, `${tag} ${stage.key} 判据应接受现行值`)
  }
}

/* ───────────────────────────── 常量 / CSS ───────────────────────────── */

function ruleBodyOf(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `样式表缺规则 ${selector}`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  assert.ok(open > at && close > open, `规则 ${selector} 不完整`)
  return css.slice(open + 1, close)
}

test('QA-R87-01 常量与 CSS：容器 border 1px box-border；头 absolute/left:0/overflow hidden/border-radius', () => {
  assert.equal(FLOW_STAGE_BORDER, 1, 'FLOW_STAGE_BORDER 必须是 1')
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 32, 'FLOW_STAGE_HEAD_HEIGHT 必须是 32')
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const box = ruleBodyOf(css, '[data-region="task-flow"] [data-flow-stage]')
  assert.match(box, /border:\s*1px solid\b/, '容器规则必须 border: 1px solid')
  assert.match(box, /box-sizing:\s*border-box/, '容器必须是 border-box（width 含边框）')
  assert.match(box, /position:\s*absolute/, '容器必须 absolute')
  const head = ruleBodyOf(css, '[data-region="task-flow"] [data-flow-stage-head]')
  assert.match(head, /position:\s*absolute/, '头必须 absolute')
  assert.match(head, /left:\s*0\s*;/, '头必须 left:0（相对容器 padding box，即 1px 边框内侧）')
  assert.match(head, /overflow:\s*hidden/, '头必须 overflow:hidden')
  assert.match(head, /border-radius:/, '头必须含 border-radius')
  assert.match(head, /box-sizing:\s*border-box/, '头必须 border-box')
  // 头的 left:0 定位基准是容器 padding box：容器绝对左缘 + 1px 左边框 = 头左缘。
  assert.equal(headRightOf({ x: 12 } as FlowStageView, 294), 307, '几何口径：12+1+294=307')
})

/* ───────────────────────────── 布局几何 ───────────────────────────── */

test('QA-R87-02 单列 320：单角色容器 width=296 → headWidth=294（字面量）', () => {
  const layout = flowLayoutOf(fixtureSolo(), 320)
  assert.equal(layout.stages.length, 1)
  const s = layout.stages[0]!
  assert.deepEqual(
    [s.x, s.y, s.width, s.headWidth, s.headHeight],
    [12, 38, 296, 294, 32],
    '单列 320 几何',
  )
  assert.equal(headRightOf(s, s.headWidth), 12 + 296 - 1)
  assert.equal(headRightOf(s, 296), 12 + 296 + 1, '旧值 296 会越过右缘 2px（红）')
  assert.equal(headFits(s, 296), false, '旧值 colW 必须不满足判据')
  assert.equal(headFits(s, s.headWidth), true)
  assertHeadGeometry(layout, 'solo@320')
})

test('QA-R87-03 多列 900：2 角色并排 colW=424 → headWidth=422（字面量）', () => {
  const layout = flowLayoutOf(fixtureTwoRoles(), 900)
  assert.equal(layout.width, 900)
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(
    layout.stages.map((s) => [s.roleKey, s.x, s.y, s.width, s.headWidth]),
    [
      ['r87q-alpha', 12, 38, 424, 422],
      ['r87q-beta', 464, 38, 424, 422],
    ],
    '多列 900 容器/头宽',
  )
  for (const s of layout.stages) {
    assert.equal(headRightOf(s, s.headWidth), s.x + s.width - 1)
    assert.equal(headFits(s, 424), false, '旧值 colW=424 必红')
    assert.equal(headFits(s, s.headWidth), true)
  }
  assertHeadGeometry(layout, 'two@900')
})

test('QA-R87-04 320 宽多角色：放不下时 colW=258 → headWidth=256、画布撑宽 568（字面量）', () => {
  const layout = flowLayoutOf(fixtureTwoRoles(), 320)
  assert.equal(layout.width, 568, '2 列放不下时画布宽 24+258×2+28=568')
  assert.deepEqual(
    layout.stages.map((s) => [s.roleKey, s.x, s.width, s.headWidth]),
    [
      ['r87q-alpha', 12, 258, 256],
      ['r87q-beta', 298, 258, 256],
    ],
    '320 多角色容器/头宽',
  )
  for (const s of layout.stages) {
    assert.equal(headRightOf(s, s.headWidth), s.x + s.width - 1)
    assert.equal(headFits(s, 258), false, '旧值 colW=258 必红')
  }
  assertHeadGeometry(layout, 'two@320')
})

test('QA-R87-05 多角色多层（1600 / 320）与 3 列小数（900）：headWidth 逐档 = width−2、四舍五入口径一致', () => {
  const wide = flowLayoutOf(fixtureMultiLevel(), 1600)
  assert.equal(wide.levels.length, 4, 'D 夹具应为 4 层')
  assert.equal(wide.stages.length, 7, 'D 夹具应为 7 个角色容器')
  assert.equal(wide.width, 1600)
  for (const s of wide.stages) {
    assert.equal(s.width, 774, '2 列均分 (1600−24−28)/2=774')
    assert.equal(s.headWidth, 772)
  }
  assert.deepEqual(
    wide.stages.map((s) => [s.level, s.col, s.y, s.headWidth]),
    [
      [0, 0, 38, 772],
      [0, 1, 38, 772],
      [1, 0, 218, 772],
      [1, 1, 218, 772],
      [2, 0, 398, 772],
      [2, 1, 398, 772],
      [3, 0, 578, 772],
    ],
    'D@1600 层级/列/容器 y/头宽（层高 26+容器高 126、间距 28，stage.y=level.y+26）',
  )
  assert.equal(stageOf(wide, 'r87q-alpha', 2).headWidth, 772, '角色复现容器同样扣边框')
  assertHeadGeometry(wide, 'multiLevel@1600')

  const narrow = flowLayoutOf(fixtureMultiLevel(), 320)
  assert.equal(narrow.width, 568)
  assert.equal(narrow.height, 804)
  for (const s of narrow.stages) {
    assert.equal(s.width, 258, '320 放不下 → colW 258')
    assert.equal(s.headWidth, 256)
  }
  assert.deepEqual(
    narrow.stages.map((s) => [s.level, s.y, s.width, s.headWidth]),
    [
      [0, 38, 258, 256],
      [0, 38, 258, 256],
      [1, 218, 258, 256],
      [1, 218, 258, 256],
      [2, 486, 258, 256],
      [2, 486, 258, 256],
      [3, 666, 258, 256],
    ],
    'D@320 容器 y/头宽（gamma 2 行→层高 240，320 下单列）',
  )
  assertHeadGeometry(narrow, 'multiLevel@320')

  const three = flowLayoutOf(fixtureThreeRoles(), 900)
  assert.equal(three.width, 900)
  assert.equal(three.stages.length, 3, '3 个角色同层 → 3 容器')
  assert.deepEqual(
    three.stages.map((s) => [s.col, s.x, s.width, s.headWidth]),
    [
      [0, 12, 273.33, 271.33],
      [1, 313.33, 273.33, 271.33],
      [2, 614.67, 273.33, 271.33],
    ],
    '3 列均分 colW=round2((900−24−56)/3)=273.33 → headWidth=271.33（先 round2 再减 2）',
  )
  assert.equal(three.stages[0]!.headWidth, round2(three.stages[0]!.width - 2 * FLOW_STAGE_BORDER))
  assertHeadGeometry(three, 'three@900')
})

/* ───────────────────────────── 不变量 / 外框与卡片坐标不回归 ───────────────────────────── */

test('QA-R87-06 全夹具几何不变量：headWidth 只随容器宽变化；容器外框 / 卡片坐标未因修复漂移', () => {
  // 容器外框、卡片坐标保持 r84/r86 口径（手算字面量）：修复只允许动 headWidth。
  const solo = flowLayoutOf(fixtureSolo(), 320)
  assert.deepEqual(
    solo.stages.map((s) => [s.x, s.y, s.width, s.height]),
    [[12, 38, 296, 126]],
    'solo@320 容器外框不变',
  )
  assert.deepEqual(
    solo.nodes.map((c) => [c.node.id, c.x, c.y, c.width]),
    [['r87q-s1', 21, 79, 278]],
    'solo@320 卡片坐标不变（cardW=296−2−16=278）',
  )
  const two = flowLayoutOf(fixtureTwoRoles(), 900)
  assert.deepEqual(
    two.stages.map((s) => [s.roleKey, s.x, s.y, s.width, s.height, s.cols, s.rows]),
    [
      ['r87q-alpha', 12, 38, 424, 214, 1, 2],
      ['r87q-beta', 464, 38, 424, 126, 1, 1],
    ],
    'two@900 容器外框不变',
  )
  assert.deepEqual(
    two.nodes.map((c) => [c.node.id, c.x, c.y, c.width]),
    [
      ['r87q-m1', 21, 79, 406],
      ['r87q-m2', 21, 167, 406],
      ['r87q-m3', 473, 79, 406],
    ],
    'two@900 卡片坐标不变（cardW=424−2−16=406）',
  )
  const narrow = flowLayoutOf(fixtureTwoRoles(), 320)
  assert.deepEqual(
    narrow.stages.map((s) => [s.x, s.y, s.width, s.height]),
    [
      [12, 38, 258, 214],
      [298, 38, 258, 126],
    ],
    'two@320 容器外框不变',
  )
  assert.deepEqual(
    narrow.nodes.map((c) => [c.node.id, c.x, c.y, c.width]),
    [
      ['r87q-m1', 21, 79, 240],
      ['r87q-m2', 21, 167, 240],
      ['r87q-m3', 307, 79, 240],
    ],
    'two@320 卡片坐标不变（cardW=258−2−16=240）',
  )
  // 所有夹具、多档宽度的不变量（含头宽随 width 变化的一致性）。
  for (const width of [240, 296, 320, 375, 530, 900, 1200, 1600]) {
    for (const [name, flow] of [
      ['solo', fixtureSolo],
      ['two', fixtureTwoRoles],
      ['three', fixtureThreeRoles],
      ['multiLevel', fixtureMultiLevel],
    ] as const) {
      assertHeadGeometry(flowLayoutOf(flow(), width), `${name}@${width}`)
    }
  }
  // 非有限宽度回退 240（画布宽 282）同样满足。
  const fallback = flowLayoutOf(fixtureSolo(), Number.NaN)
  assert.equal(fallback.stages[0]!.width, 258)
  assert.equal(fallback.stages[0]!.headWidth, 256)
  assertHeadGeometry(fallback, 'solo@NaN')
})

/* ───────────────────────────── 真实 FlowCanvas 渲染（假 DOM） ───────────────────────────── */

type AnyProps = Record<string, any>

interface FakeEl {
  tag: string
  props: AnyProps
  style: Record<string, string>
  clientWidth: number
  clientHeight: number
  focus(): void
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
  useMemo: (fn: () => unknown, deps: unknown[] | undefined) => activeHooks!.useMemo(fn, deps),
  useCallback: (fn: unknown, deps: unknown[] | undefined) => activeHooks!.useCallback(fn, deps),
  useRef: (init: unknown) => activeHooks!.useRef(init),
  useState: (init: unknown) => activeHooks!.useState(init),
  useEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useEffect(fn, deps),
  useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useLayoutEffect(fn, deps),
  useId: () => ':r87qa:',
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

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (prev === undefined || next === undefined) return true
  if (prev.length !== next.length) return true
  return prev.some((d, i) => !Object.is(d, next[i]))
}

function mountFlow(opts: { flow: FlowView; width: number; height: number }) {
  const hooks: any[] = []
  let idx = 0
  let dirty = false
  let disposed = false
  let busy = false
  let pendingEffs: { slot: any; fn: () => unknown; deps: unknown[] | undefined }[] = []
  let hosts: HostNode[] = []
  const domByKey = new Map<string, FakeEl>()
  const props: AnyProps = { flow: opts.flow, onSelectTask: () => {} }

  function slotAt(kind: string): any {
    const i = idx++
    let s = hooks[i]
    if (s === undefined) {
      s = { kind }
      hooks[i] = s
    }
    return s
  }

  function makeEl(tag: string): FakeEl {
    const el: FakeEl = {
      tag,
      props: {},
      style: {},
      clientWidth: 0,
      clientHeight: 0,
      focus() {},
      closest() {
        return null
      },
    }
    return el
  }

  const KEY_ATTRS = ['data-flow-canvas', 'data-flow-node', 'data-flow-stage', 'data-flow-stage-head']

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
      let base = el.type
      for (const attr of KEY_ATTRS) {
        if (p[attr] !== undefined) {
          base = `${attr}=${attr === 'data-flow-node' ? String(p[attr]) : ''}`
          break
        }
      }
      const n = counts.get(base) ?? 0
      counts.set(base, n + 1)
      const key = `${base}#${n}`
      let dom = domByKey.get(key)
      if (dom === undefined) {
        dom = makeEl(el.type)
        domByKey.set(key, dom)
      }
      dom.props = p
      dom.tag = el.type
      if (p['data-flow-canvas'] !== undefined) {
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
      pendingEffs.push({ slot: slotAt('effect'), fn, deps })
    },
    useLayoutEffect(fn: () => unknown, deps: unknown[] | undefined) {
      pendingEffs.push({ slot: slotAt('layout'), fn, deps })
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

  dirty = true
  commit()
  return {
    hosts,
    unmount(): void {
      disposed = true
      for (const s of hooks) {
        if (s !== undefined && typeof s.cleanup === 'function') {
          s.cleanup()
          s.cleanup = undefined
        }
      }
    },
  }
}

function hostsBy(rt: { hosts: HostNode[] }, hook: string): HostNode[] {
  return rt.hosts.filter((h) => h.props[hook] !== undefined)
}

test('QA-R87-07 DOM：FlowCanvas 真实渲染 · 头部 inline style.width === headWidth，头右缘 = stage.x+1+headWidth = stage.x+width−1', () => {
  const cases: Array<{ name: string; flow: () => FlowView; width: number }> = [
    { name: 'solo@320', flow: fixtureSolo, width: 320 },
    { name: 'two@900', flow: fixtureTwoRoles, width: 900 },
    { name: 'two@320', flow: fixtureTwoRoles, width: 320 },
    { name: 'three@900', flow: fixtureThreeRoles, width: 900 },
    { name: 'multiLevel@1600', flow: fixtureMultiLevel, width: 1600 },
    { name: 'multiLevel@320', flow: fixtureMultiLevel, width: 320 },
  ]
  for (const { name, flow, width } of cases) {
    const f = flow()
    const expected = flowLayoutOf(f, width)
    const rt = mountFlow({ flow: f, width, height: 480 })
    try {
      const stageHosts = hostsBy(rt, 'data-flow-stage')
      const headHosts = hostsBy(rt, 'data-flow-stage-head')
      assert.equal(stageHosts.length, expected.stages.length, `${name} DOM 容器数应等于布局容器数`)
      assert.equal(headHosts.length, expected.stages.length, `${name} DOM 头数应等于容器数（每容器恰 1 头）`)
      assert.equal(stageHosts[0]!.props['data-flow-stage'], expected.stages[0]!.key, `${name} 容器顺序=布局顺序`)
      expected.stages.forEach((s, i) => {
        const sh = stageHosts[i]!
        const hh = headHosts[i]!
        const tag = `${name} / ${s.key}`
        const dStyle = sh.props.style as Record<string, any>
        const hStyle = hh.props.style as Record<string, any>

        // 配对校验：容器 key + 头的 aria-label（层/角色/数量）对得上，排除错位假绿。
        assert.equal(sh.props['data-flow-stage'], s.key, `${tag} 容器 key`)
        assert.equal(hh.type, 'div', `${tag} 头应为 div`)
        assert.equal(
          hh.props['aria-label'],
          `第 ${s.level + 1} 层角色容器：${s.name}，共 ${s.count} 个任务${s.allDone ? '，全部完成' : ''}`,
          `${tag} 头 aria-label 配对`,
        )
        assert.equal(hh.props.role, 'heading', `${tag} 头 role=heading`)
        assert.equal(hh.props['aria-level'], 4, `${tag} 头 aria-level=4`)

        // 容器 inline 几何 = 布局。
        assert.equal(dStyle.left, s.x, `${tag} 容器 left`)
        assert.equal(dStyle.width, s.width, `${tag} 容器 inline width`)
        assert.equal(dStyle.height, s.height, `${tag} 容器 inline height`)

        // 核心：头的 inline style.width === headWidth（不是 100%、不是 colW）。
        assert.equal(hStyle.width, s.headWidth, `${tag} 头 inline style.width 应等于 headWidth`)
        assert.equal(hStyle.width, round2(s.width - 2 * FLOW_STAGE_BORDER), `${tag} 头宽 = width−2×1`)
        assert.equal(hStyle.height, FLOW_STAGE_HEAD_HEIGHT, `${tag} 头 inline height=32`)
        assert.notEqual(hStyle.width, s.width, `${tag} 头宽不得等于容器宽（旧 colW 实现）`)

        // 绝对坐标：头左缘 = 容器左缘 + 1px（left:0 相对 padding box）；右缘 = 容器外右缘 − 1。
        const headLeft = dStyle.left + FLOW_STAGE_BORDER
        const headRight = round2(headLeft + hStyle.width)
        assert.equal(
          headRight,
          round2(s.x + 1 + s.headWidth),
          `${tag} 头右缘 = stage.x + 1 + headWidth`,
        )
        assert.equal(
          headRight,
          round2(dStyle.left + dStyle.width - 1),
          `${tag} 头右缘 = stage.x + stage.width − 1`,
        )
        assert.equal(
          headRight,
          round2(s.x + s.width - 1),
          `${tag} 头右缘 = 布局 stage.x + layout width − 1`,
        )
        assert.equal(round2(headLeft + s.width) - headRight, 2, `${tag} 旧 colW 头会比安全位置宽 2px（红）`)
      })
    } finally {
      rt.unmount()
    }
  }
})

test('QA-R87-08 DOM 实测的宽度必须真的来自 canvas clientWidth（量测→重排生效，非默认 296 冒充）', () => {
  // 同一多角色夹具在 900（2 列 424 宽）与 320（2 列 258 宽）下，DOM 容器宽度应不同，
  // 与 flowLayoutOf(flow, 实测宽) 折算出的 headWidth 一起变化；防止假 DOM 尺寸写死造成假绿。
  const f = fixtureTwoRoles()
  const wide = mountFlow({ flow: f, width: 900, height: 480 })
  const narrow = mountFlow({ flow: f, width: 320, height: 480 })
  try {
    const wideHeads = hostsBy(wide, 'data-flow-stage-head').map((h) => h.props.style.width)
    const narrowHeads = hostsBy(narrow, 'data-flow-stage-head').map((h) => h.props.style.width)
    assert.deepEqual(wideHeads, [422, 422], '900 宽实测头宽 422')
    assert.deepEqual(narrowHeads, [256, 256], '320 宽实测头宽 256')
    const wideStages = hostsBy(wide, 'data-flow-stage').map((h) => h.props.style.width)
    assert.deepEqual(wideStages, [424, 424], '900 宽实测容器宽 424')
    const narrowStages = hostsBy(narrow, 'data-flow-stage').map((h) => h.props.style.width)
    assert.deepEqual(narrowStages, [258, 258], '320 宽实测容器宽 258')
    const wideViewport = hostsBy(wide, 'data-flow-viewport')[0]!
    assert.equal(wideViewport.props.style.width, 900, 'viewport inline width = layout.width(900)')
    const narrowViewport = hostsBy(narrow, 'data-flow-viewport')[0]!
    assert.equal(narrowViewport.props.style.width, 568, 'viewport inline width = layout.width(568)')
  } finally {
    wide.unmount()
    narrow.unmount()
  }
})

test('QA-R87-09 负向判据自检：旧实现 headWidth=colW 在全部夹具/宽度下都不满足头部不越框判据（必然判红）', () => {
  for (const width of [240, 296, 320, 375, 530, 900, 1200, 1600]) {
    for (const [name, flow] of [
      ['solo', fixtureSolo],
      ['two', fixtureTwoRoles],
      ['three', fixtureThreeRoles],
      ['multiLevel', fixtureMultiLevel],
    ] as const) {
      const layout = flowLayoutOf(flow(), width)
      for (const s of layout.stages) {
        const tag = `${name}@${width} / ${s.key}`
        const legacyRight = headRightOf(s, s.width) // 旧实现：headWidth = colW = stage.width
        const safeRight = round2(s.x + s.width - 1)
        assert.equal(legacyRight, round2(safeRight + 2), `${tag} 旧值右缘应超安全位置 2px（+1 后越过 1px）`)
        assert.equal(headFits(s, s.width), false, `${tag} 旧值必须判红`)
        assert.equal(headFits(s, s.headWidth), true, `${tag} 现行值必须判绿`)
        assert.equal(headRightOf(s, s.width) > round2(s.x + s.width - 1), true, `${tag} 旧值越过容器外右缘`)
      }
    }
  }
})
