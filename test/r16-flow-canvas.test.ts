/**
 * r16 · 任务流转画布（r84 依赖层级 + 角色容器版）。
 *
 * r70/r71 的「横向时间轴 + 角色泳道」、r75 的阶段栈、r78 的时间波次、r81 的依赖链路分列、r82 的「同角色单列」
 * 都已被 r84「依赖层级 + 角色容器」取代：口径唯一来源 src/client/viewmodel.ts:3314 flowLayoutOf。
 *
 * 本文件覆盖三层：
 * ① `flowNodeViewOf` 的 cell（含 statusIcon / 角色 / token 备注）；
 * ② `flowLayoutOf` 的 r84 契约（层级 Kahn、容器分组、网格、容器级连线、依赖计数、空计划）；
 * ③ FlowCanvas 真实元素树（空态 / 容器渲染 / 多层连线 / 图例 / 依赖 / 无障碍属性）
 *    与源码钩子卫生（新钩子在、旧钩子归零、三个调用方零改动）及平移/键盘/样式契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_HEIGHT,
  FLOW_MIN_WIDTH,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_HEAD_HEIGHT,
  durationTitleOf,
  flowLayoutOf,
  flowNodeViewOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import type {
  DurationCell,
  FlowEdgeView,
  FlowNodeView,
  FlowView,
  TaskStatus,
  UsageCell,
} from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ────────────────────────── 夹具 ────────────────────────── */

const USAGE: UsageCell = { source: 'provider', text: '1.20K', tokens: { total: 1230 } }
const DONE_DURATION: DurationCell = { text: '2 分 14 秒', state: 'done' }

function nodeOf(id: string, status: TaskStatus, extra: Partial<FlowNodeView> = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId: 'dev',
    roleName: '开发',
    // 旧字段故意填 9：新布局不得再拿 column/row 当坐标。
    column: 9,
    row: 9,
    usage: USAGE,
    duration: DONE_DURATION,
    ...extra,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

/* ─────────────────── ① cell 视图 ─────────────────── */

test('r16 cell：token/时长/状态词与状态图标只从 statusBadge 取（done = ✓）', () => {
  const done = flowNodeViewOf(nodeOf('t1', 'done', { title: '写设计文档' }))
  assert.equal(done.tokenText, '1.20K')
  assert.equal(done.durationText, '2 分 14 秒')
  assert.equal(done.statusText, statusBadge('done').text)
  assert.equal(done.tone, statusBadge('done').tone)
  assert.equal(done.statusIcon, statusBadge('done').icon)
  assert.equal(done.statusIcon, '✓')
  assert.equal(done.roleText, '开发')
  assert.equal(done.taskTitle, '写设计文档')
  assert.equal(done.text, '1.20K · 2 分 14 秒')
  assert.match(done.title, /写设计文档/)
  assert.match(done.title, /角色 开发/)
  assert.match(done.title, /token 1\.20K/)
  assert.match(done.title, /用时 2 分 14 秒/)
  assert.match(done.label, /^t1：写设计文档，角色 开发，/)

  // 13 态逐一与唯一词表对齐，状态图标不再是组件层自造。
  const allStatuses: TaskStatus[] = [
    'pending', 'ready', 'running', 'blocked', 'rework', 'gate', 'waiting', 'done', 'failed', 'interrupted',
    'cancelled', 'skipped', 'paused',
  ]
  for (const status of allStatuses) {
    const view = flowNodeViewOf(nodeOf('t1', status))
    const badge = statusBadge(status)
    assert.equal(view.statusIcon, badge.icon, status)
    assert.equal(view.statusText, badge.text, status)
    assert.equal(view.tone, badge.tone, status)
  }
})

test('r16 cell：角色名 roleName → roleId → FLOW_ROLE_FALLBACK；token 不可得带原因进 title/label', () => {
  assert.equal(flowNodeViewOf(nodeOf('t1', 'pending', { roleId: 'qa', roleName: 'QA 测试工程师' })).roleText, 'QA 测试工程师')
  assert.equal(flowNodeViewOf(nodeOf('t2', 'pending', { roleId: 'qa', roleName: '  ' })).roleText, 'qa')
  const fallback = flowNodeViewOf(nodeOf('t3', 'pending', { roleId: undefined, roleName: '   ' }))
  assert.equal(fallback.roleText, FLOW_ROLE_FALLBACK)

  const unavailable = flowNodeViewOf(
    nodeOf('t4', 'failed', { usage: { source: 'unavailable', reason: 'provider_missing' } }),
  )
  assert.ok(unavailable.tokenText.length > 0)
  assert.match(unavailable.title, /token .*（/)
  assert.match(unavailable.label, /token .*（/)
})

/* ─────────────────── ② 布局 r84 契约 ─────────────────── */

// t1(pm) → t2(dev), t1 → t3(dev), t2 → t4(qa), t3 → t4(qa)；t5(dev) 无入边（游离根）。
function dagFlow(): FlowView {
  return flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理' }),
      nodeOf('t2', 'running'),
      nodeOf('t3', 'pending'),
      nodeOf('t4', 'pending', { roleId: 'qa', roleName: 'QA 测试工程师' }),
      nodeOf('t5', 'pending'),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't2', to: 't4', upstreamDone: true },
      { from: 't3', to: 't4', upstreamDone: false },
    ],
  )
}

test('r16 布局（r84）：依赖层级分层、同层同角色同主父聚合为容器；296 撑宽几何按公式', () => {
  const flow = dagFlow()
  const layout = flowLayoutOf(flow, 296)
  // K=2 列（level0 dev 游离根占 col1）→ C=272 < 2×258+28 → 撑宽 568。
  assert.equal(layout.width, 568)
  assert.equal(layout.height, 624)
  assert.deepEqual(layout.levels.map((l) => [l.key, l.level, l.y, l.height, l.count, l.containerCount]), [
    ['tier:0', 0, 12, 152, 2, 2],
    ['tier:1', 1, 192, 240, 2, 1],
    ['tier:2', 2, 460, 152, 1, 1],
  ])
  assert.deepEqual(layout.stages.map((s) => [s.key, s.index, s.level, s.col, s.x, s.y, s.width, s.height]), [
    ['stage:0:0:pm', 0, 0, 0, 12, 38, 258, 126],
    ['stage:0:1:dev', 1, 0, 1, 298, 38, 258, 126],
    ['stage:1:0:dev', 2, 1, 0, 12, 218, 258, 214],
    ['stage:2:0:qa', 3, 2, 0, 12, 486, 258, 126],
  ])
  // t5 是无入边的游离 dev 根（level0），不与 level1 的 dev 容器合并；同层同角色不同主父不聚合。
  assert.deepEqual(layout.stages.map((s) => s.mainKey), [null, null, 'stage:0:0:pm', 'stage:1:0:dev'])
  const dev1 = layout.stages[2]!
  assert.equal(dev1.cols, 1)
  assert.equal(dev1.rows, 2)
  assert.deepEqual(dev1.nodes.map((c) => c.node.id), ['t2', 't3'])
  // DOM/展平顺序 = 层级 → 容器 → 容器内网格（level → col → role）。
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['t1', 't5', 't2', 't3', 't4'])
  const t4 = layout.nodes[4]!
  assert.deepEqual(t4.upstream, ['t2', 't3'])
  assert.equal(t4.upstreamPending, 1, 't2 已 done、t3 pending → 1 项未完成')
  assert.deepEqual(layout.nodes[2]!.upstream, ['t1'])
  assert.equal(layout.nodes[2]!.upstreamPending, 0)
  assert.equal(t4.stageKey, 'stage:2:0:qa')
  assert.equal(t4.row, 0)
  assert.equal(t4.col, 0)
  assert.deepEqual([t4.x, t4.y, t4.width, t4.height], [21, 527, 240, 76])
  // 容器头尺寸。
  for (const s of layout.stages) {
    assert.equal(s.headHeight, FLOW_STAGE_HEAD_HEIGHT)
    assert.equal(s.headHeight, 32)
    // r87：头宽 = 容器宽 − 2×1px 边框
    assert.equal(s.headWidth, s.width - 2)
  }
  // 定位口径：x 取列宽（含 gap），y 按层累加。
  assert.equal(layout.levels[1]!.y, layout.levels[0]!.y + layout.levels[0]!.height + 28)
  assert.equal(layout.levels[2]!.y, layout.levels[1]!.y + layout.levels[1]!.height + 28)
  assert.equal(dev1.y, layout.levels[1]!.y + 26)
})

test('r16 布局（r86）：单容器宽度 <282 撑宽、≥282 均分、≥504 才两列；卡行距 88', () => {
  const flow = flowOf(['a', 'b', 'c', 'd'].map((id) => nodeOf(id, 'pending')))
  // 单角色宽 240 → 内容 216 不够 → 撑到 258（整图 282）；卡 240 宽单列 4 行。
  const narrow = flowLayoutOf(flow, 240)
  assert.equal(narrow.width, 282)
  assert.equal(narrow.height, 440)
  assert.deepEqual([narrow.stages[0]!.x, narrow.stages[0]!.y, narrow.stages[0]!.width, narrow.stages[0]!.height], [12, 38, 258, 390])
  assert.equal(narrow.stages[0]!.cols, 1)
  assert.equal(narrow.stages[0]!.rows, 4)
  assert.deepEqual(narrow.nodes.map((c) => [c.x, c.y, c.width]), [
    [21, 79, 240], [21, 167, 240], [21, 255, 240], [21, 343, 240],
  ])
  // 320 → 296 容器，单列卡宽 278（296-18）。
  const w320 = flowLayoutOf(flow, 320)
  assert.equal(w320.width, 320)
  assert.deepEqual([w320.stages[0]!.width, w320.stages[0]!.cols, w320.stages[0]!.rows], [296, 1, 4])
  assert.equal(w320.nodes[0]!.width, 278)
  // 530 → 506 容器 ≥504 → 两列网格：卡宽 (506-18-6)/2=241，行高 88。
  const two = flowLayoutOf(flow, 530)
  assert.equal(two.height, 264)
  assert.deepEqual([two.stages[0]!.cols, two.stages[0]!.rows, two.stages[0]!.height], [2, 2, 214])
  assert.deepEqual(two.nodes.map((c) => [c.row, c.col, c.x, c.y, c.width]), [
    [0, 0, 21, 79, 241], [0, 1, 268, 79, 241], [1, 0, 21, 167, 241], [1, 1, 268, 167, 241],
  ])
  // 760 → 736 容器，两列卡宽 (736-18-6)/2=356；仍 2 行 214 高。
  const wide = flowLayoutOf(flow, 760)
  assert.equal(wide.height, 264)
  assert.deepEqual(wide.nodes.map((c) => [c.x, c.y, c.width]), [
    [21, 79, 356], [383, 79, 356], [21, 167, 356], [383, 167, 356],
  ])
  // 非有限宽度回退 240（同样撑到 282）。
  for (const bad of [Number.NaN, undefined as unknown as number]) {
    const l = flowLayoutOf(flowOf([nodeOf('t1', 'pending')]), bad)
    assert.equal(l.width, FLOW_MIN_WIDTH + 42)
    assert.equal(l.stages[0]!.width, 258)
  }
})

test('r16 布局（r84）：连线是容器级的——同列上下直线、边合并/去重、upstreamDone 取本对边 every', () => {
  const flow = dagFlow()
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.kind, l.fromStage, l.toStage, l.fromTask, l.toTask]), [
    ['stage:0:0:pm->stage:1:0:dev', 'straight', 'stage:0:0:pm', 'stage:1:0:dev', 't1', 't2'],
    ['stage:1:0:dev->stage:2:0:qa', 'straight', 'stage:1:0:dev', 'stage:2:0:qa', 't2', 't4'],
  ])
  assert.deepEqual(layout.stageLinks[0]!.edges, ['t1->t2', 't1->t3'], '同一容器对的第二条边并入同一条连线')
  assert.deepEqual(layout.stageLinks[1]!.edges, ['t2->t4', 't3->t4'])
  assert.equal(layout.stageLinks[0]!.upstreamDone, true)
  assert.equal(layout.stageLinks[1]!.upstreamDone, false, '本对贡献边有一条 upstreamDone=false → 虚线')
  assert.equal(layout.stageLinks[0]!.d, 'M 141 164 L 141 218')
  assert.equal(layout.stageLinks[1]!.d, 'M 141 432 L 141 486')
  // 760 宽（容器 354 宽 → 中心 189）。
  const wide = flowLayoutOf(flow, 760)
  assert.equal(wide.width, 760)
  assert.equal(wide.stageLinks[0]!.d, 'M 189 164 L 189 218')
  // 无依赖边零连线；单容器零连线。
  assert.deepEqual(flowLayoutOf(flowOf([nodeOf('a', 'pending'), nodeOf('b', 'pending')]), 296).stageLinks, [])
})

test('r16 布局（r84）：依赖只进卡片计数；自环/悬空边不画线；空计划 height 0 且无 stages/levels', () => {
  const flow = flowOf(
    [nodeOf('a', 'done'), nodeOf('b', 'pending')],
    [
      { from: 'a', to: 'b', upstreamDone: true },
      { from: 'b', to: 'b', upstreamDone: false },
      { from: 'ghost', to: 'b', upstreamDone: false },
      { from: 'b', to: 'ghost', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  // a→b 跨 layer0→layer1 但两节点同角色 → a 在 stage:0:0:dev、b 在 stage:1:0:dev（mainKey 同角色上一层的容器）。
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:dev', 'stage:1:0:dev'])
  assert.equal(layout.stageLinks.length, 1)
  assert.equal(layout.stageLinks[0]!.upstreamDone, true)
  assert.deepEqual(layout.stageLinks[0]!.edges, ['a->b'], '自环/悬空边被忽略，不参与连线')
  const b = layout.nodes.find((c) => c.node.id === 'b')!
  assert.deepEqual(b.upstream, ['a'])
  assert.equal(b.upstreamPending, 0)
  // 仅自环/悬空：无连线、无有效上游计数。
  const self = flowLayoutOf(
    flowOf([nodeOf('x', 'pending')], [{ from: 'x', to: 'x' }, { from: 'ghost', to: 'x' }, { from: 'x', to: 'ghost' }] as unknown as FlowEdgeView[]),
    296,
  )
  assert.equal(self.stages.length, 1)
  assert.equal(self.stageLinks.length, 0)
  assert.deepEqual(self.nodes[0]!.upstream, [])
  assert.equal(self.nodes[0]!.upstreamPending, 0)
  // 空计划。
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
})

/* ─────────────────── ③ FlowCanvas 真实元素树 ─────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>

interface HostNode {
  type: string
  props: Record<string, unknown>
}

function reactWithHooks(): Record<string, unknown> {
  return {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r16:',
    useRef: (value: unknown) => ({ current: value }),
    useState: (value: unknown) => [value, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
}

function loadFlowCanvas(): (props: Record<string, unknown>) => unknown {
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
    if (id === 'react') return reactWithHooks()
    if (id.startsWith('.')) return require(join(dirname(file), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
}

const FlowCanvas = loadFlowCanvas()

function isElement(value: unknown): value is { type: unknown; props: Record<string, unknown> } {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function elementsOf(node: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, out)
    return out
  }
  if (!isElement(node)) return out
  if (typeof node.type === 'function') {
    elementsOf((node.type as (props: Record<string, unknown>) => unknown)(node.props), out)
    return out
  }
  if (typeof node.type === 'string') out.push({ type: node.type, props: node.props })
  elementsOf(node.props.children, out)
  return out
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!isElement(node)) return ''
  if (typeof node.type === 'function') {
    return textOf((node.type as (props: Record<string, unknown>) => unknown)(node.props))
  }
  return textOf(node.props.children)
}

function byHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((node) => node.props[hook] !== undefined)
}

function renderFlow(flow: FlowView, extraProps: Record<string, unknown> = {}): HostNode[] {
  const tree = FlowCanvas({
    flow,
    onSelectTask: () => {},
    ...extraProps,
  })
  return elementsOf(tree)
}

function styleOf(node: HostNode): Record<string, unknown> {
  return (node.props.style ?? {}) as Record<string, unknown>
}

test('r16 渲染 · 空态：只有一句文案，不渲染画布/图例/连接线', () => {
  const nodes = renderFlow(flowOf([]))
  const empty = byHook(nodes, 'data-flow-empty')
  assert.equal(empty.length, 1)
  assert.equal(empty[0]!.type, 'p')
  assert.equal(textOf(empty[0]!.props.children), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  assert.equal(byHook(nodes, 'data-flow-canvas').length, 1, '空态壳仍带 data-flow-canvas')
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.props['aria-label'], '依赖流程图，暂无任务')
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(byHook(nodes, 'data-flow-viewport').length, 0)
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0)
  // 外层区域壳仍在，aria 为「依赖流程图」。
  const section = nodes.find((n) => n.props['data-region'] === 'task-flow')
  assert.ok(section)
  assert.equal(section!.type, 'section')
  assert.equal(section!.props['aria-label'], '依赖流程图')
})

test('r16 渲染 · 单层单容器：画布 aria、层级/容器头（图标/名/×N）、卡片钩子与相对坐标、无图例', () => {
  const flow = flowOf([
    nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', title: '实现界面与交互' }),
    nodeOf('t2', 'pending', { roleId: 'dev', roleName: '开发', title: '补测试' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  const nodes = renderFlow(flow)

  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.type, 'div')
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, -1, '无布局量测（size 0）时不可平移 → 不在 Tab 序')
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(
    canvas.props['aria-label'],
    '依赖流程图，共 1 层（依赖层级）、1 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右',
  )

  // viewport 内联 width/height 来自 layout（首帧未量宽 → FLOW_DEFAULT_WIDTH=296）。
  const viewport = byHook(nodes, 'data-flow-viewport')[0]!
  assert.equal(styleOf(viewport).width, layout.width)
  assert.equal(styleOf(viewport).height, layout.height)
  assert.equal(viewport.props.width, undefined)
  assert.equal(viewport.props.height, undefined)

  // SVG 连接线层：无阶段连接线时为空；仍保留 aria-hidden 与两枚 marker。
  const edges = byHook(nodes, 'data-flow-edges')[0]!
  assert.equal(edges.type, 'svg')
  assert.equal(edges.props['aria-hidden'], 'true')
  assert.equal(edges.props.width, layout.width)
  assert.equal(edges.props.height, layout.height)
  assert.equal(edges.props.viewBox, `0 0 ${layout.width} ${layout.height}`)
  assert.equal(byHook(nodes, 'data-flow-stage-link').length, 0)
  assert.deepEqual(byHook(nodes, 'data-flow-arrow').map((m) => m.props['data-flow-arrow']), ['done', 'undone'])

  // 层级头（r84 新增）。
  const level = layout.levels[0]!
  const tier = byHook(nodes, 'data-flow-tier')[0]!
  assert.equal(tier.props['data-flow-tier'], 'tier:0')
  assert.equal(tier.props['data-flow-level'], '0')
  assert.deepEqual([styleOf(tier).left, styleOf(tier).top, styleOf(tier).width, styleOf(tier).height], [0, level.y, layout.width, level.height])
  const tierHead = byHook(nodes, 'data-flow-tier-head')[0]!
  assert.equal(tierHead.props.role, 'heading')
  assert.equal(tierHead.props['aria-level'], 3)
  assert.equal(tierHead.props['aria-label'], '第 1 层：1 个角色容器，2 个任务')
  assert.equal(textOf(tierHead.props.children), '第 1 层')

  // 容器 wrapper：坐标相对所属层级（tier）。
  const stage = layout.stages[0]!
  const stageNode = nodes.find((n) => n.props['data-flow-stage'] !== undefined)!
  assert.equal(stageNode.props['data-flow-stage'], stage.key)
  assert.equal(stageNode.props['data-flow-stage-index'], '0')
  assert.equal(stageNode.props['data-flow-level'], '0')
  assert.equal(stageNode.props['data-flow-container-col'], '0')
  assert.equal(stageNode.props['data-flow-lane-index'], undefined, 'r82 lane-index 已删')
  assert.deepEqual(
    [styleOf(stageNode).left, styleOf(stageNode).top, styleOf(stageNode).width, styleOf(stageNode).height],
    [stage.x, stage.y - level.y, stage.width, stage.height],
  )
  const head = byHook(nodes, 'data-flow-stage-head')[0]!
  assert.equal(head.props.role, 'heading')
  assert.equal(head.props['aria-level'], 4)
  assert.equal(head.props['aria-label'], '第 1 层角色容器：开发，共 2 个任务')
  assert.deepEqual([styleOf(head).width, styleOf(head).height], [stage.headWidth, FLOW_STAGE_HEAD_HEIGHT])
  assert.equal(byHook(nodes, 'data-flow-stage-badge').length, 0, 'r75 序号徽标已删')
  const icon = byHook(nodes, 'data-flow-stage-icon')[0]!
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props['data-icon'], stage.icon)
  assert.equal(icon.props['aria-hidden'], 'true')
  const name = byHook(nodes, 'data-flow-stage-name')[0]!
  assert.equal(textOf(name.props.children), '开发')
  assert.equal(name.props.title, '开发')
  const count = byHook(nodes, 'data-flow-stage-count')[0]!
  assert.equal(textOf(count.props.children), '×2')

  // 卡片：整卡 button、坐标相对容器（stage-relative）、顺序一致。
  const buttons = byHook(nodes, 'data-flow-node')
  assert.equal(buttons.length, 2)
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), layout.nodes.map((c) => c.node.id))
  for (const [index, card] of layout.nodes.entries()) {
    const button = buttons[index]!
    assert.equal(button.type, 'button')
    assert.equal(button.props.type, 'button')
    assert.equal(button.props['data-status'], card.node.status)
    assert.equal(button.props['data-tone'], card.cell.tone)
    assert.equal(button.props['data-flow-stage-index'], '0')
    assert.equal(button.props['data-flow-row'], String(card.row))
    assert.equal(button.props['data-flow-col'], String(card.col))
    assert.equal(styleOf(button).left, card.x - stage.x)
    assert.equal(styleOf(button).top, card.y - stage.y)
    assert.equal(styleOf(button).width, card.width)
    assert.equal(styleOf(button).height, FLOW_CARD_HEIGHT)
    // 没有成员时 title/aria 在 cell 文本后追加「不可跳转」的原因（memberJumpOf 唯一来源）。
    assert.ok(String(button.props.title).startsWith(card.cell.title), 'title 以 cell.title 开头')
    assert.ok(String(button.props['aria-label']).startsWith(card.cell.label), 'aria-label 以 cell.label 开头')
    assert.match(String(button.props.title), /没有可跳转的成员/)
  }

  // 卡片内容：首行「角色 · 标题」（角色名前缀），meta 行「时长 + 状态图标 + 状态词 + ↗」，无上游 → 无依赖徽标。
  const first = buttons[0]!
  const role = byHook(nodes, 'data-flow-node-role')[0]!
  assert.ok(role)
  assert.equal(textOf(role.props.children), '开发')
  assert.equal(role.props.title, '开发')
  const title = byHook(nodes, 'data-flow-node-title')[0]!
  assert.ok(title)
  assert.equal(textOf(title.props.children), '实现界面与交互')
  assert.equal(title.props.title, '实现界面与交互')
  assert.ok(byHook(nodes, 'data-flow-sep').length >= 2)

  const status = byHook(nodes, 'data-flow-status')
  assert.equal(status.length, 2)
  assert.equal(byHook(nodes, 'data-flow-status-icon').length, 2)
  assert.equal(textOf(byHook(nodes, 'data-flow-status-icon')[0]!.props.children), '✓')
  assert.equal(textOf(status[0]!.props.children).replace(/\s/g, ''), '✓已通过')

  const durations = nodes.filter((n) => n.props['data-cell'] === 'duration')
  assert.equal(durations.length, 2)
  assert.equal(durations[0]!.props['data-duration-state'], 'done')
  assert.equal(durations[0]!.props.title, durationTitleOf(layout.nodes[0]!.node.duration))

  assert.equal(byHook(nodes, 'data-flow-dep').length, 0)
  const jumps = byHook(nodes, 'data-flow-node-jump')
  assert.equal(jumps.length, 2)
  assert.equal(jumps[0]!.props['aria-hidden'], 'true')
  assert.equal(textOf(jumps[0]!.props.children), '↗')
  assert.equal(first.props['data-member-jump'], 'unavailable')
  assert.equal(first.props['data-member-id'], undefined)

  // 单层单容器：既无「层级」也非「多容器」→ 无图例、无箭头文案后缀。
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0)
  assert.ok(!String(canvas.props['aria-label']).includes('实线箭头'))
})

test('r16 渲染（r84）：多层多容器——层级头/容器头/容器级连线两色 + 图例 + 依赖徽标/完整 title 与 aria', () => {
  const flow = dagFlow()
  const layout = flowLayoutOf(flow, 296)
  const nodes = renderFlow(flow)

  // 容器顺序：level0 两容器并排（pm x12、dev x298），level1 dev 容器（mainKey pm）x12，level2 qa x12。
  const stageNodes = nodes.filter((n) => n.props['data-flow-stage'] !== undefined)
  assert.deepEqual(stageNodes.map((n) => n.props['data-flow-stage']), layout.stages.map((s) => s.key))
  assert.deepEqual(stageNodes.map((n) => n.props['data-flow-level']), ['0', '0', '1', '2'])
  assert.deepEqual(stageNodes.map((n) => n.props['data-flow-container-col']), ['0', '1', '0', '0'])
  const tierNodes = byHook(nodes, 'data-flow-tier')
  assert.deepEqual(tierNodes.map((n) => n.props['data-flow-tier']), ['tier:0', 'tier:1', 'tier:2'])
  assert.deepEqual(byHook(nodes, 'data-flow-tier-head').map((h) => textOf(h.props.children)), ['第 1 层', '第 2 层', '第 3 层'])
  assert.equal(
    byHook(nodes, 'data-flow-tier-head')[1]!.props['aria-label'],
    '第 2 层：1 个角色容器，2 个任务',
  )

  // 容器级连线：2 条（pm→dev、dev→qa），实/虚取本对边 every；data-flow-link-* 属性齐全。
  const links = byHook(nodes, 'data-flow-stage-link')
  assert.equal(links.length, 2)
  assert.deepEqual(links.map((l) => l.props['data-flow-stage-link']), layout.stageLinks.map((l) => l.key))
  assert.deepEqual(links.map((l) => l.props['data-flow-link-kind']), ['straight', 'straight'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-from-stage']), ['stage:0:0:pm', 'stage:1:0:dev'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-to-stage']), ['stage:1:0:dev', 'stage:2:0:qa'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-from-level']), ['0', '1'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-to-level']), ['1', '2'])
  assert.deepEqual(links.map((l) => l.props['data-upstream-done']), ['true', 'false'])
  assert.deepEqual(links.map((l) => l.props.d), ['M 141 164 L 141 218', 'M 141 432 L 141 486'])
  assert.deepEqual(byHook(nodes, 'data-flow-arrow').map((m) => m.props['data-flow-arrow']), ['done', 'undone'])
  assert.match(String(links[0]!.props.markerEnd), /-done\)$/)
  assert.match(String(links[1]!.props.markerEnd), /-undone\)$/)

  // 图例：层级/容器/相邻层说明/两色线四段（文字不只靠颜色）。
  const legend = byHook(nodes, 'data-flow-legend')[0]!
  assert.ok(legend)
  const legendText = textOf(legend.props.children)
  for (const part of ['自上而下 = 依赖层级', '同层同一角色的任务 = 一个角色容器', '箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」', '实线 = 上游已完成', '虚线 = 上游未完成']) {
    assert.ok(legendText.includes(part), `图例缺「${part}」`)
  }
  assert.equal(legend.props.title, '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成')
  assert.equal(byHook(nodes, 'data-legend-adjacent').length, 1)
  assert.equal(byHook(nodes, 'data-legend-levels').length, 1)
  assert.equal(byHook(nodes, 'data-legend-containers').length, 1)
  assert.deepEqual(nodes.filter((n) => n.props['data-legend-line'] !== undefined).map((n) => n.props['data-legend-line']), ['solid', 'dashed'])

  // 画布 aria：带连线后缀；容器头 aria 含层级；卡片 role 名可见。
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(
    canvas.props['aria-label'],
    '依赖流程图，共 3 层（依赖层级）、4 个角色容器、5 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.equal(heads[0]!.props['aria-label'], '第 1 层角色容器：产品经理，共 1 个任务，全部完成')
  assert.equal(heads[1]!.props['aria-label'], '第 1 层角色容器：开发，共 1 个任务')
  assert.deepEqual(byHook(nodes, 'data-flow-stage-name').map((n) => textOf(n.props.children)), ['产品经理', '开发', '开发', 'QA 测试工程师'])

  // 依赖徽标：t2/t3 ↑1（t1 done → 0 未完成），t4 ↑2（1 项未完成）。
  const buttons = byHook(nodes, 'data-flow-node')
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), ['t1', 't5', 't2', 't3', 't4'])
  const btnOf = (id: string): HostNode => buttons.find((b) => b.props['data-flow-node'] === id)!
  assert.equal(btnOf('t1').props['data-flow-dep'] === undefined && byHook(elementsOf(btnOf('t1').props.children), 'data-flow-dep').length === 0, true)
  const depOf = (id: string): HostNode => {
    const found = byHook(elementsOf(btnOf(id).props.children), 'data-flow-dep')[0]
    assert.ok(found, `${id} 应有依赖徽标`)
    return found!
  }
  const t4Dep = depOf('t4')
  assert.equal(t4Dep.props['data-pending'], '1')
  assert.equal(t4Dep.props.title, '上游：t2、t3（1 项未完成）')
  assert.equal(textOf(t4Dep.props.children), '↑2')
  assert.equal(depOf('t2').props.title, '上游：t1（均已完成）')
  assert.match(String(btnOf('t4').props.title), /；依赖 t2、t3（1 项未完成）$/)
  assert.match(String(btnOf('t4').props['aria-label']), /，依赖 t2、t3（共 2 项，1 项未完成）$/)
  // 卡片可见角色名前缀（r71 不回归）。
  const t4Role = byHook(elementsOf(btnOf('t4').props.children), 'data-flow-node-role')[0]!
  assert.equal(textOf(t4Role.props.children), 'QA 测试工程师')
  // DOM 顺序 = Tab 顺序 = layout.nodes 展平顺序。
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), layout.nodes.map((c) => c.node.id))
  assert.deepEqual(buttons.map((b) => b.props['data-flow-row']), ['0', '0', '0', '1', '0'])
})

/* ─────────────────── ④ 源码契约与钩子卫生 ─────────────────── */

const FLOW_SOURCE = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
const CSS_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')

function flowCssBlock(): string {
  const start = CSS_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
  assert.ok(start >= 0, 'styles.ts 缺少 r75 阶段流程画布样式段')
  const end = CSS_SOURCE.indexOf('/* ── 记忆列表', start)
  assert.ok(end > start, 'styles.ts 缺少 r75 流程样式段结束标记')
  return CSS_SOURCE.slice(start, end)
}

test('r16 源码（r84）：平移/量测契约仍在；r84 层级/容器钩子齐全，旧泳道/波次/时间轴/任务级边钩子归零', () => {
  assert.match(FLOW_SOURCE, /React\.useLayoutEffect\(/)
  assert.match(FLOW_SOURCE, /ResizeObserver/)
  assert.match(FLOW_SOURCE, /clientWidth/)
  assert.match(FLOW_SOURCE, /FLOW_DEFAULT_WIDTH\s*=\s*296/)
  assert.match(FLOW_SOURCE, /flowLayoutOf\(flow, size\.width > 0 \? size\.width : FLOW_DEFAULT_WIDTH\)/)
  assert.match(FLOW_SOURCE, /React\.useMemo\(/)
  assert.match(FLOW_SOURCE, /tabIndex=\{canPan \? 0 : -1\}/)
  // r82 拖拽平移/键盘/复位契约保留。
  for (const symbol of [
    'flowDragMoved', 'FLOW_KEY_STEP', 'flowPanMaxOf', 'clampFlowPan', 'flowPanByKey', 'data-dragging', 'data-resetting', 'translate3d',
    'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'setPointerCapture', 'releasePointerCapture',
    'onLostPointerCapture', 'data-flow-toolbar', 'data-flow-reset', 'data-can-pan', 'data-resetting', 'flowRevealPan',
  ]) {
    assert.ok(FLOW_SOURCE.includes(symbol), `FlowCanvas 缺少平移契约 ${symbol}`)
  }
  // r84 新钩子。
  for (const hook of [
    'data-flow-tier=', 'data-flow-tier-head', 'data-flow-level=', 'data-flow-container-col=',
    'data-flow-link-kind', 'data-flow-link-from-stage', 'data-flow-link-to-stage',
    'data-flow-link-from-level', 'data-flow-link-to-level', 'data-legend-levels', 'data-legend-containers',
  ]) {
    assert.ok(FLOW_SOURCE.includes(hook), `FlowCanvas 缺少 r84 钩子 ${hook}`)
  }
  // 旧钩子清零。
  for (const gone of [
    'data-flow-lane-index', 'data-flow-lane', 'data-flow-wave-layout', 'data-flow-stage-concurrent',
    'data-flow-stage-badge', 'data-flow-tick', 'data-flow-axis', 'data-flow-backlog', 'data-edge-focus',
    'data-canvas-reset', 'laneRoles', 'waveBlocks', 'laneIndex', 'displayIndex',
  ]) {
    assert.ok(!FLOW_SOURCE.includes(gone), `FlowCanvas 仍残留旧契约符号 ${gone}`)
  }
  // 必留的卡片/meta 钩子。
  for (const hook of [
    'data-region="task-flow"', 'data-flow-empty', 'data-flow-viewport', 'data-flow-edges',
    'data-flow-arrow="done"', 'data-flow-arrow="undone"', 'data-flow-node=', 'data-status=', 'data-member-jump',
    'data-member-id', 'data-flow-line="title"', 'data-flow-line="meta"', 'data-flow-node-role',
    'data-flow-node-title', 'data-flow-sep', 'data-flow-status-icon', 'data-cell="duration"', 'data-duration-state',
    'data-flow-row', 'data-flow-col', 'data-tone', 'data-flow-legend', 'data-legend-line="solid"',
    'data-legend-line="dashed"', 'data-flow-stage=', 'data-flow-stage-index', 'data-flow-stage-head',
    'data-flow-stage-icon', 'data-flow-stage-name', 'data-flow-stage-count', 'data-flow-stage-link=',
    'data-upstream-done', 'data-flow-node-jump', 'data-flow-dep', 'data-pending',
  ]) {
    assert.ok(FLOW_SOURCE.includes(hook), `FlowCanvas 缺少钩子 ${hook}`)
  }
})

test('r16 源码（r84）：层级头/容器头/图例/空态的无障碍语义与状态矩阵文案；路径名的可见 role 前缀', () => {
  // 无障碍：层级 heading level3、容器 heading level4、容器头 aria 带层级与 allDone、图例 title 完整。
  assert.match(FLOW_SOURCE, /data-flow-tier-head[\s\S]{0,240}?role="heading"[\s\S]{0,80}?aria-level=\{3\}/)
  assert.match(FLOW_SOURCE, /data-flow-stage-head[\s\S]{0,240}?role="heading"[\s\S]{0,80}?aria-level=\{4\}/)
  assert.match(FLOW_SOURCE, /\{\`第 \$\{level\.level \+ 1\} 层：\$\{level\.containerCount\} 个角色容器，\$\{level\.count\} 个任务\`\}/)
  assert.match(FLOW_SOURCE, /\{\`第 \$\{stage\.level \+ 1\} 层角色容器：\$\{stage\.name\}，共 \$\{stage\.count\} 个任务\$\{[\s\S]{0,80}?全部完成/)
  assert.match(FLOW_SOURCE, /依赖流程图，共 \$\{layout\.levels\.length\} 层（依赖层级）、\$\{layout\.stages\.length\} 个角色容器、\$\{layout\.nodes\.length\} 个任务；每层自上而下，同一层内角色容器从左到右/)
  assert.match(FLOW_SOURCE, /实线箭头表示上游已完成，虚线表示上游未完成/)
  assert.match(FLOW_SOURCE, /可拖动平移，方向键移动，Home 键复位/)
  assert.match(FLOW_SOURCE, /拖动平移/)
  assert.match(FLOW_SOURCE, /复位视图（Home）/)
  assert.match(FLOW_SOURCE, /计划里还没有任务，落盘后这里会按依赖层级列出任务/)
  assert.match(FLOW_SOURCE, /依赖流程图，暂无任务/)
  assert.match(FLOW_SOURCE, /同层同一角色的任务 = 一个角色容器/)
  assert.match(FLOW_SOURCE, /实线 = 上游已完成/)
  assert.match(FLOW_SOURCE, /虚线 = 上游未完成/)
  // 旧文案清零。
  for (const old of ['角色流程', '链路流程', '上一波次', '上一阶段', '角色列', '同一角色的任务在同一列']) {
    assert.ok(!FLOW_SOURCE.includes(old), `FlowCanvas 仍有旧文案「${old}」`)
  }
  // 卡片可见角色名前缀来自 cell.roleText（r71 不回归）。
  assert.match(FLOW_SOURCE, /data-flow-node-role[^>]*>\s*\{cell\.roleText\}/)
})

test('r16 源码（r84）：只读 layout.nodes/stages，不自己算几何；点击走 onJump/onSelectTask 真实回调', () => {
  assert.match(FLOW_SOURCE, /layout\.levels\.map\(/)
  assert.match(FLOW_SOURCE, /level\.stages\.map\(/)
  assert.match(FLOW_SOURCE, /layout\.stageLinks\.map\(/)
  assert.match(FLOW_SOURCE, /stage\.nodes\.map\(/)
  // 坐标一律来自 layout（relative to stage/tier），组件不写死数字坐标。
  assert.match(FLOW_SOURCE, /left:\s*card\.x - stage\.x/)
  assert.match(FLOW_SOURCE, /top:\s*card\.y - stage\.y/)
  assert.match(FLOW_SOURCE, /left:\s*stage\.x/)
  assert.match(FLOW_SOURCE, /top:\s*stage\.y - level\.y/)
  // 可跳转 → onJump；不可跳转 → 把原因给 onJump 并选中任务；没有 onJump 时仍选中任务。
  assert.match(FLOW_SOURCE, /if \(jump\.available\) \{\s*if \(onJump !== undefined\) \{\s*onJump\(jump\)\s*return\s*\}\s*\} else \{\s*onJump\?\.\(jump\)\s*\}\s*onSelectTask\(node\.id\)/)
})

test('r16 源码：三个调用方零改动——只传 flow/onSelectTask/members/onJump/closedRun，不传 width', () => {
  for (const rel of ['src/client/tabs/HistoryTab.tsx', 'src/client/tabs/TasksTab.tsx', 'src/client/LibraryPage.tsx']) {
    const source = readFileSync(join(ROOT, rel), 'utf8')
    const tag = source.match(/<FlowCanvas[\s\S]*?\/>/g) ?? []
    assert.ok(tag.length >= 1, `${rel} 应挂载 FlowCanvas`)
    for (const one of tag) {
      assert.match(one, /flow=\{/)
      assert.match(one, /onSelectTask=\{/)
      assert.ok(!/\bwidth=\{/.test(one), `${rel} 不应自己量宽传给 FlowCanvas`)
    }
  }
})

test('r16 样式：流程段无旧钩子、无 font-size、无新色值/新 token、无写死字号', () => {
  const css = flowCssBlock()
  const forbidden = [
    'data-flow-lane', 'data-flow-axis', 'data-flow-tick', 'data-flow-gap', 'data-flow-backlog', 'data-flow-edge[',
    'data-flow-node-id', 'data-flow-zone', 'data-flow-line="role"', 'data-cell="token"', 'data-edge-focus',
    'data-canvas-reset', 'data-flow-backlog', 'data-flow-stage-badge',
  ]
  for (const hook of forbidden) assert.ok(!css.includes(hook), `流程样式段仍引用旧钩子 ${hook}`)
  assert.ok(!/font-size\s*:/.test(css), '流程样式段不得出现 font-size（字号必须用 font 简写）')
  const fontDecls = css.match(/font\s*:\s*[^;]+;/g) ?? []
  assert.ok(fontDecls.length > 0)
  for (const decl of fontDecls) assert.match(decl, /font:\s*var\(--dsw-font-[a-z0-9-]+,\s*[^;]+\);/)
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), '流程样式段不得写死色值')
  assert.ok(!/\brgba?\(/.test(css), '流程样式段不得写死 rgb 色值')
  for (const token of css.match(/var\(--[a-z0-9-]+/g) ?? []) {
    assert.match(token, /^var\(--dsw-/, `流程样式段出现非宿主 token ${token}`)
  }
})

test('r16 样式：r84 层级/容器段存在且不破坏平移契约——连线 done 实线/undone 虚线、卡片 z3 > 连线 z2 > 容器头 z1、隐藏滚动+拖拽', () => {
  const css = flowCssBlock()
  // r82：固定最大高 + 溢出隐藏（拖拽平移代替原生横向滚动）；光标 grab/grabbing、复位控件、平移过渡。
  assert.match(css, /\[data-flow-canvas\]\s*\{[^}]*max-height:\s*480px[^}]*overflow:\s*hidden/)
  assert.match(css, /\[data-flow-canvas\]\s*\{[^}]*touch-action:\s*none[^}]*user-select:\s*none/)
  assert.match(css, /\[data-flow-canvas\]\[data-can-pan="true"\]\s*\{[^}]*cursor:\s*grab/)
  assert.match(css, /\[data-flow-canvas\]\[data-dragging="true"\]\s*\{[^}]*cursor:\s*grabbing/)
  assert.match(css, /\[data-flow-reset\]:disabled\s*\{[^}]*cursor:\s*not-allowed/)
  assert.match(css, /\[data-flow-canvas\]\[data-resetting="true"\] \[data-flow-viewport\]\s*\{[^}]*transition:\s*transform 180ms/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(css, /\[data-flow-viewport\]\s*\{[^}]*position:\s*relative/)
  assert.match(css, /\[data-flow-edges\]\s*\{[^}]*z-index:\s*2[^}]*pointer-events:\s*none/)
  assert.match(css, /\[data-flow-stage\]\s*\{\s*position:\s*absolute/)
  assert.match(css, /\[data-flow-stage-head\]\s*\{[^}]*z-index:\s*1/)
  assert.match(css, /\[data-flow-node\]\s*\{[^}]*z-index:\s*3/)
  // 容器级连接线：未完成虚线（默认），upstreamDone 实线 + success 色；箭头两色分开。
  assert.match(css, /\[data-flow-stage-link\]\s*\{[^}]*stroke-width:\s*2[^}]*stroke-dasharray:\s*6 4/)
  assert.match(css, /\[data-flow-stage-link\]\[data-upstream-done="true"\]\s*\{[^}]*stroke-dasharray:\s*none/)
  assert.match(css, /\[data-flow-arrow="done"\]\s*\{[^}]*stroke:\s*none/)
  assert.match(css, /\[data-flow-arrow="undone"\]\s*\{[^}]*stroke:\s*none/)
  // r84 层级头（tier/level 钩子有样式；层级头不占 pointer 事件）。
  assert.match(css, /\[data-region="task-flow"\] \[data-flow-tier\]\s*\{[^}]*position:\s*absolute/)
  assert.match(css, /\[data-region="task-flow"\] \[data-flow-tier-head\]\s*\{[^}]*position:\s*absolute[^}]*height:\s*20px/)
  assert.match(css, /\[data-flow-tier-head\][^{]*\{[^}]*font:\s*var\(--dsw-font-/)
  // 容器头名称单行省略、数量徽标 999 圆角；r75 序号徽标规则已删。
  assert.match(css, /\[data-flow-stage-name\]\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  assert.match(css, /\[data-flow-stage-count\]\s*\{[^}]*border-radius:\s*999px/)
  assert.ok(!css.includes('data-flow-stage-badge'), 'r75 序号徽标样式应已删除')
  // 卡片：整卡按钮、首行省略、meta 不换行、↗ 仅不可跳时隐藏（visibility，不占位移除）。
  const nodeRule = css.match(/\[data-region="task-flow"\] \[data-flow-node\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(nodeRule, /display:\s*flex/)
  assert.match(nodeRule, /cursor:\s*pointer/)
  assert.match(css, /\[data-flow-line="title"\]\s*\{[^}]*display:\s*flex[^}]*min-width:\s*0[^}]*white-space:\s*nowrap/)
  assert.match(css, /\[data-flow-node-role\]\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/)
  assert.match(css, /\[data-flow-node-title\]\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  assert.match(css, /\[data-flow-node\]\[data-member-jump="unavailable"\] \[data-flow-node-jump\]\s*\{[^}]*visibility:\s*hidden/)
  // 三种视觉态可分：hover / active / focus-visible 各有独立规则。
  for (const state of ['hover', 'active', 'focus-visible']) {
    assert.match(css, new RegExp(`\\[data-flow-node\\]:${state}\\s*\\{[^}]*\\}`), `卡片缺少 :${state}`)
  }
  assert.match(css, /\[data-flow-canvas\]:focus-visible\s*\{[^}]*outline:\s*2px solid/)
  assert.match(css, /\[data-flow-empty\]\s*\{[^}]*padding:\s*12px/)
})
