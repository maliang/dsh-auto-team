/**
 * r16 · 任务流转画布（r75 竖向阶段流程版）。
 *
 * r70/r71 的「横向时间轴 + 角色泳道 + 任务级依赖边」已被 r75 设计取代：
 * 口径唯一来源 docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md
 * （§3 阶段头与卡片、§4 纵向布局、§6 信息取舍、§8 DOM 钩子）。
 *
 * 本文件覆盖三层：
 * ① `flowNodeViewOf` 的 cell（含 statusIcon / 角色 / token 备注）；
 * ② `flowLayoutOf` 的新形态契约（阶段、阶段内网格、阶段连接线、依赖计数、空计划）；
 * ③ FlowCanvas 真实元素树（空态 / 单阶段 / 三阶段两色连接线 / 图例 / 依赖 / 无障碍属性）
 *    与源码钩子卫生（新钩子在、旧钩子归零、三个调用方零改动）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_CARD_HEIGHT,
  FLOW_CARD_MIN_WIDTH,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_LANE_GAP,
  FLOW_LANE_ROW_GAP,
  FLOW_STAGE_HEAD_GAP,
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

/* ─────────────────── ② 布局新契约（画布消费面） ─────────────────── */

test('r16 布局：无依赖边按角色分泳道、计划序首现定列序；阶段头 count/allDone/displayIndex/icon', () => {
  const flow = flowOf([
    nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理' }),
    nodeOf('t2', 'running', { roleId: 'dev', roleName: '开发' }),
    nodeOf('t3', 'pending', { roleId: 'dev', roleName: '开发' }),
    nodeOf('t4', 'failed', { roleId: 'qa', roleName: 'QA 测试工程师' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  // r81：全部无时间、无依赖边 → 退化按角色分泳道，计划序首次出现的角色决定列序；key = lane:序号:角色。
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev', 'lane:2:qa'])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, false])
  assert.deepEqual(layout.stages.map((s) => s.icon), ['doc', 'code', 'check'])
  // 296 宽放不下 3 条 240px 泳道 → 整图横向滚动：宽 24 + 3*240 + 2*28，泳道并排顶对齐、间距 28。
  assert.equal(layout.width, 24 + 3 * 240 + 2 * FLOW_LANE_GAP)
  for (const stage of layout.stages) {
    assert.equal(stage.width, 240)
    assert.equal(stage.x, 12 + stage.laneIndex * (240 + FLOW_LANE_GAP))
    assert.equal(stage.y, FLOW_PADDING)
  }
  // 阶段头定高 36，阶段高 = 36 + 8 + rows*56 + (rows-1)*28。
  for (const stage of layout.stages) {
    assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
    assert.equal(stage.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + stage.rows * FLOW_CARD_HEIGHT + (stage.rows - 1) * FLOW_LANE_ROW_GAP)
  }
})

test('r16 布局：296 窄宽单列，阶段内 row/col 0 起、row-major 展平、卡片不出画布', () => {
  const flow = flowOf([
    nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发' }),
    nodeOf('t2', 'pending', { roleId: 'dev', roleName: '开发' }),
    nodeOf('t3', 'pending', { roleId: 'dev', roleName: '开发' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  const stage = layout.stages[0]!
  assert.equal(stage.cols, 1)
  assert.equal(stage.rows, 3)
  assert.deepEqual(stage.nodes.map((c) => [c.row, c.col]), [[0, 0], [1, 0], [2, 0]])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['t1', 't2', 't3'])
  for (const card of layout.nodes) {
    assert.equal(card.height, FLOW_CARD_HEIGHT)
    assert.equal(card.width, 296 - FLOW_PADDING * 2)
    assert.ok(card.x >= stage.x && card.x + card.width <= stage.x + stage.width)
    assert.ok(card.y >= stage.y + stage.headHeight + FLOW_STAGE_HEAD_GAP)
  }
  // r82：再宽也是单列纵向——列数只随角色数，不随宽度换行。
  const wide = flowLayoutOf(flow, 510)
  const wideStage = wide.stages[0]!
  assert.equal(wideStage.cols, 1)
  assert.equal(wideStage.rows, 3)
  assert.deepEqual(wideStage.nodes.map((c) => [c.node.id, c.row, c.col]), [
    ['t1', 0, 0],
    ['t2', 1, 0],
    ['t3', 2, 0],
  ])
  for (const card of wide.nodes) {
    assert.equal(card.width, 510 - FLOW_PADDING * 2)
    assert.equal(card.x, wideStage.x)
    assert.ok(card.x + card.width <= wide.width - FLOW_PADDING + 0.01)
  }
})

test('r16 布局：每条依赖边一条任务级连线（同链/跨链），实/虚线取 upstreamDone；单阶段为空', () => {
  const at10 = (startAt: number, endAt: number): DurationCell => ({ ...DONE_DURATION, startAt, endAt })
  const done = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理', duration: at10(0, 10) }),
      nodeOf('t2', 'pending', { duration: at10(20, 30) }),
    ],
    [{ from: 't1', to: 't2', upstreamDone: true }],
  )
  const doneLayout = flowLayoutOf(done, 296)
  // r82 角色泳道：pm 与 dev 各一列；t2 无 roleId → 默认 dev 角色，跨列连线走列间走廊。
  assert.deepEqual(doneLayout.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev'])
  assert.equal(doneLayout.stageLinks.length, 1)
  const [link] = doneLayout.stageLinks
  assert.ok(link)
  assert.equal(link.kind, 'cross')
  assert.equal(link.fromTask, 't1')
  assert.equal(link.toTask, 't2')
  assert.equal(link.fromIndex, 0)
  assert.equal(link.toIndex, 1)
  assert.equal(link.upstreamDone, true)
  assert.equal(link.key, 't1->t2')
  // 跨列：W=296 放不下 2 列 240 → laneW=240、x=[12,280]；源卡右缘中点 → 列缝中线 → 目标卡左缘中点。
  const prev = doneLayout.nodes[0]!
  const next = doneLayout.nodes[1]!
  const srcStage = doneLayout.stages[0]!
  const dstStage = doneLayout.stages[1]!
  const points = link.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
  assert.deepEqual(points, [srcStage.x + srcStage.width, prev.y + 28, srcStage.x + srcStage.width + 14, next.y + 28, dstStage.x])

  // 三角色三列：t1→t2 已完成、t2→t3 未完成 → 两条跨列连线、upstreamDone 逐边取值。
  const mixed = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理', duration: at10(0, 10) }),
      nodeOf('t2', 'running', { roleId: 'dev', roleName: '开发', duration: at10(20, 30) }),
      nodeOf('t3', 'pending', { roleId: 'qa', roleName: 'QA 测试工程师', duration: at10(40, 50) }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't2', to: 't3', upstreamDone: false },
    ],
  )
  const mixedLayout = flowLayoutOf(mixed, 296)
  assert.deepEqual(mixedLayout.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev', 'lane:2:qa'])
  assert.deepEqual(mixedLayout.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex, l.upstreamDone]), [
    ['t1->t2', 'cross', 0, 1, true],
    ['t2->t3', 'cross', 1, 2, false],
  ])

  // 分叉：t1 同时给 t2、t3 → pm/dev 两角色列，t2/t3 同列上下两行；两条跨列连线止于各自卡边。
  const forked = flowLayoutOf(
    flowOf(
      [
        nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理' }),
        nodeOf('t2', 'running', { roleId: 'dev', roleName: '开发' }),
        nodeOf('t3', 'pending', { roleId: 'dev', roleName: '开发' }),
      ],
      [
        { from: 't1', to: 't2', upstreamDone: true },
        { from: 't1', to: 't3', upstreamDone: false },
      ],
    ),
    296,
  )
  assert.deepEqual(forked.stages.map((s) => [s.key, s.count]), [['lane:0:pm', 1], ['lane:1:dev', 2]])
  assert.deepEqual(forked.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex, l.upstreamDone]), [
    ['t1->t2', 'cross', 0, 1, true],
    ['t1->t3', 'cross', 0, 1, false],
  ])
  const forkSrc = forked.nodes.find((c) => c.node.id === 't1')!
  for (const link of forked.stageLinks) {
    const src = forked.stages[0]!
    const dst = forked.stages[link.toIndex]!
    const dstCard = forked.nodes.find((c) => c.node.id === link.toTask)!
    assert.equal(
      link.d,
      `M ${src.x + src.width} ${forkSrc.y + 28} H ${src.x + src.width + 14} V ${dstCard.y + 28} H ${dst.x}`,
    )
  }

  const single = flowLayoutOf(flowOf([nodeOf('t1', 'done')]), 296)
  assert.deepEqual(single.stageLinks, [])
})

test('r16 布局：依赖只进卡片计数（upstream/upstreamPending），自环悬空忽略，不画任务级边', () => {
  const flow = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理', duration: { ...DONE_DURATION, startAt: 0, endAt: 10 } }),
      nodeOf('t2', 'running', { duration: { ...DONE_DURATION, startAt: 20, endAt: 30 } }),
      nodeOf('t3', 'pending', { duration: { ...DONE_DURATION, startAt: 20, endAt: 30 } }),
    ],
    [
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't2', to: 't3', upstreamDone: false },
      { from: 't3', to: 't3', upstreamDone: false },
      { from: 'ghost', to: 't3', upstreamDone: false },
      { from: 't1', to: 'ghost', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  const byId = new Map(layout.nodes.map((c) => [c.node.id, c]))
  assert.deepEqual(byId.get('t3')!.upstream, ['t1', 't2'])
  assert.equal(byId.get('t3')!.upstreamPending, 1)
  assert.deepEqual(byId.get('t1')!.upstream, [])
  assert.equal(byId.get('t1')!.upstreamPending, 0)
  // r82：pm 列 [t1]、dev 列 [t2,t3]（同角色同列，按时间/计划序）；t1→t3 跨列、t2→t3 同列纵向连线。
  assert.deepEqual(layout.stages.map((s) => [s.key, s.count]), [['lane:0:pm', 1], ['lane:1:dev', 2]])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['t1'])
  assert.deepEqual(layout.stages[1]!.nodes.map((c) => c.node.id), ['t2', 't3'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex]), [
    ['t1->t3', 'cross', 0, 1],
    ['t2->t3', 'same', 1, 1],
  ])
  assert.ok(layout.stageLinks.every((l) => l.d.startsWith('M')))
})

test('r16 布局：空计划 → height 0、无阶段无连线；非有限宽度回退 FLOW_MIN_WIDTH', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
  for (const bad of [Number.NaN, undefined as unknown as number]) {
    const layout = flowLayoutOf(flowOf([nodeOf('t1', 'pending')]), bad)
    assert.equal(layout.width, FLOW_MIN_WIDTH)
  }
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
  assert.equal(textOf(empty[0]!.props.children), '计划里还没有任务，落盘后这里会按角色列出任务')
  assert.equal(nodes.length, 2)
  assert.equal(nodes.filter((n) => n.type === 'section' && n.props['data-region'] === 'task-flow').length, 1)
  assert.equal(byHook(nodes, 'data-flow-canvas').length, 0)
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0)
  // 外层区域壳仍在，aria-label 为「角色流程」。
  const section = nodes.find((n) => n.props['data-region'] === 'task-flow')
  assert.ok(section)
  assert.equal(section!.type, 'section')
  assert.equal(section!.props['aria-label'], '角色流程')
})

test('r16 渲染 · 单阶段：画布 aria、阶段头（序号/图标/名/×N）、卡片钩子与坐标、无图例', () => {
  const flow = flowOf([
    nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', title: '实现界面与交互' }),
    nodeOf('t2', 'pending', { roleId: 'dev', roleName: '开发', title: '补测试' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  const nodes = renderFlow(flow)

  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.type, 'div')
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props['aria-label'], '角色流程，共 1 个角色列、2 个任务，同一角色的任务在同一列按时间自上而下排列')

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

  // 阶段 wrapper 与阶段头。
  const stage = layout.stages[0]!
  const stageNode = nodes.find((n) => n.props['data-flow-stage'] !== undefined)!
  assert.equal(stageNode.props['data-flow-stage'], stage.key)
  assert.equal(stageNode.props['data-flow-stage-index'], '0')
  assert.equal(stageNode.props['data-flow-lane-index'], '0')
  assert.equal(styleOf(stageNode).left, stage.x)
  assert.equal(styleOf(stageNode).top, stage.y)
  assert.equal(styleOf(stageNode).width, stage.width)
  assert.equal(styleOf(stageNode).height, stage.height)

  const head = byHook(nodes, 'data-flow-stage-head')[0]!
  assert.equal(head.props.role, 'heading')
  assert.equal(head.props['aria-level'], 3)
  assert.equal(head.props['aria-label'], '角色列 01：开发，共 2 个任务')
  assert.equal(styleOf(head).width, stage.headWidth)
  assert.equal(styleOf(head).height, FLOW_STAGE_HEAD_HEIGHT)
  const badge = byHook(nodes, 'data-flow-stage-badge')[0]!
  assert.equal(textOf(badge.props.children), '01')
  assert.equal(badge.props['aria-hidden'], 'true')
  const icon = byHook(nodes, 'data-flow-stage-icon')[0]!
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props['data-icon'], stage.icon)
  assert.equal(icon.props.width, '16')
  assert.equal(icon.props.height, '16')
  assert.equal(icon.props['aria-hidden'], 'true')
  const name = byHook(nodes, 'data-flow-stage-name')[0]!
  assert.equal(textOf(name.props.children), '开发')
  assert.equal(name.props.title, '开发')
  const count = byHook(nodes, 'data-flow-stage-count')[0]!
  assert.equal(textOf(count.props.children), '×2')

  // 卡片：整卡 button、坐标来自 layout（stage-relative）、顺序一致。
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

  // 卡片内容：首行「角色 · 标题」，meta 行「时长 + 状态图标 + 状态词 + ↗」，无上游 → 无依赖徽标。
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

  // 单阶段没有连接线 → 图例不渲染。
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0)
})

test('r16 渲染 · 三链路：两色连线 + 并排链路图例 + 原子泳道头 + 依赖徽标/完整 title 与 aria', () => {
  const flow = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'pm', roleName: '产品经理', title: '写需求', duration: { ...DONE_DURATION, startAt: 0, endAt: 10 } }),
      nodeOf('t2', 'running', { roleId: 'dev', roleName: '开发', title: '做实现', duration: { ...DONE_DURATION, startAt: 20, endAt: 30 } }),
      nodeOf('t3', 'pending', { roleId: 'dev', roleName: '开发', title: '等上游的收尾', duration: { ...DONE_DURATION, startAt: 20, endAt: 30 } }),
      nodeOf('t4', 'pending', { roleId: 'qa', roleName: 'QA 测试工程师', title: '验收', duration: { ...DONE_DURATION, startAt: 40, endAt: 50 } }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't2', to: 't3', upstreamDone: false },
      { from: 't3', to: 't3', upstreamDone: false },
      { from: 'ghost', to: 't3', upstreamDone: false },
      { from: 't3', to: 't4', upstreamDone: true },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, false])
  // r82：pm/dev/qa 三列；dev 列内 t2、t3 同起（20,30）按计划序，t4 在 qa 列。
  assert.deepEqual(layout.stages.map((s) => [s.key, s.count]), [['lane:0:pm', 1], ['lane:1:dev', 2], ['lane:2:qa', 1]])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['t1', 't2', 't3', 't4'])
  const nodes = renderFlow(flow)

  // 画布 aria：列数/任务数 + 连线语义 + 并排角色列语义。
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(
    canvas.props['aria-label'],
    '角色流程，共 3 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )

  // 泳道头：序号 01..03；只有 count>1 的泳道有 ×N；全完成泳道 aria 带「全部完成」。
  const stageNodes = nodes.filter((n) => n.props['data-flow-stage'] !== undefined)
  assert.deepEqual(stageNodes.map((s) => s.props['data-flow-stage']), layout.stages.map((s) => s.key))
  assert.deepEqual(stageNodes.map((s) => s.props['data-flow-lane-index']), ['0', '1', '2'])
  assert.equal(stageNodes.length, 3)
  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => h.props['aria-label']), [
    '角色列 01：产品经理，共 1 个任务，全部完成',
    '角色列 02：开发，共 2 个任务',
    '角色列 03：QA 测试工程师，共 1 个任务',
  ])
  assert.deepEqual(byHook(nodes, 'data-flow-stage-badge').map((b) => textOf(b.props.children)), ['01', '02', '03'])
  assert.deepEqual(byHook(nodes, 'data-flow-stage-icon').map((i) => i.props['data-icon']), ['doc', 'code', 'check'])
  assert.equal(byHook(nodes, 'data-flow-stage-count').length, 1)
  assert.equal(textOf(byHook(nodes, 'data-flow-stage-count')[0]!.props.children), '×2')

  // 连接线：4 条（每条依赖边一条），虚线/实线由 data-upstream-done 表达，markerEnd 与两枚 marker 的 id 对应。
  const links = byHook(nodes, 'data-flow-stage-link')
  assert.deepEqual(links.map((l) => l.props['data-flow-stage-link']), ['t1->t2', 't1->t3', 't2->t3', 't3->t4'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-kind']), ['cross', 'cross', 'same', 'cross'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-from']), ['t1', 't1', 't2', 't3'])
  assert.deepEqual(links.map((l) => l.props['data-flow-link-to']), ['t2', 't3', 't3', 't4'])
  assert.deepEqual(links.map((l) => l.props['data-upstream-done']), ['true', 'true', 'false', 'true'])
  assert.deepEqual(links.map((l) => l.props.d), layout.stageLinks.map((l) => l.d))
  const markers = byHook(nodes, 'data-flow-arrow')
  const doneId = String(markers.find((m) => m.props['data-flow-arrow'] === 'done')!.props.id)
  const undoneId = String(markers.find((m) => m.props['data-flow-arrow'] === 'undone')!.props.id)
  assert.equal(links[0]!.props.markerEnd, `url(#${doneId})`)
  assert.equal(links[1]!.props.markerEnd, `url(#${doneId})`)
  assert.equal(links[2]!.props.markerEnd, `url(#${undoneId})`)
  assert.equal(links[3]!.props.markerEnd, `url(#${doneId})`)
  assert.deepEqual(byHook(nodes, 'data-flow-arrow')[0]!.props.viewBox, '0 0 8 8')
  assert.deepEqual(byHook(nodes, 'data-flow-arrow')[0]!.props.refX, '8')
  assert.deepEqual(byHook(nodes, 'data-flow-arrow')[0]!.props.refY, '4')

  // 图例在画布之后（文档流）：并排链路并行语义 + 两段线型文案 + 语义 title。
  const canvasIndex = nodes.indexOf(canvas)
  const legendIndex = nodes.findIndex((n) => n.props['data-flow-legend'] !== undefined)
  assert.ok(legendIndex > canvasIndex)
  const legend = nodes[legendIndex]!
  assert.equal(legend.type, 'p')
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成')
  const legendText = textOf(legend.props.children)
  assert.match(legendText, /同角色的任务在同一列 = 按时间自上而下/)
  assert.match(legendText, /实线 = 上游已完成/)
  assert.match(legendText, /虚线 = 上游未完成/)
  assert.equal(byHook(nodes, 'data-legend-lanes')[0]!.props['data-legend-lanes'], 'parallel')
  assert.deepEqual(byHook(nodes, 'data-legend-line').map((l) => l.props['data-legend-line']), ['solid', 'dashed'])

  // 依赖徽标：t3 有 t1、t2 两个上游、其中 1 项未完成；t4 上游 t3 已完成（pending=0）。
  const buttons = byHook(nodes, 'data-flow-node')
  const buttonOf = (id: string) => buttons.find((b) => b.props['data-flow-node'] === id)!
  assert.equal(byHook([buttonOf('t1')], 'data-flow-dep').length, 0)
  const t3 = buttonOf('t3')
  const t3Nodes = elementsOf(FragmentShim({ children: t3.props.children }))
  const t3Dep = byHook(t3Nodes, 'data-flow-dep')[0]!
  assert.equal(t3Dep.props['data-pending'], '1')
  assert.equal(t3Dep.props['aria-hidden'], 'true')
  assert.equal(textOf(t3Dep.props.children), '↑2')
  assert.equal(t3Dep.props.title, '上游：t1、t2（1 项未完成）')
  assert.match(String(t3.props.title), /；上游 t1、t2（1 项未完成）$/)
  assert.match(String(t3.props['aria-label']), /，上游 2 项，1 项未完成$/)

  const t4 = buttonOf('t4')
  const t4Nodes = elementsOf(FragmentShim({ children: t4.props.children }))
  const t4Dep = byHook(t4Nodes, 'data-flow-dep')[0]!
  assert.equal(t4Dep.props['data-pending'], '0')
  assert.equal(t4Dep.props.title, '上游：t3（均已完成）')
  assert.match(String(t4.props.title), /；上游 t3（均已完成）$/)
  assert.match(String(t4.props['aria-label']), /，上游 1 项，0 项未完成$/)

  // DOM 顺序 = Tab 顺序 = layout.nodes 展平顺序（泳道 → 显示顺序）。
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), layout.nodes.map((c) => c.node.id))
})

/** elementsOf 只展开函数组件/字符串；用一个空 Fragment 把按钮 children 包成节点再收集。 */
function FragmentShim(props: { children: unknown }): unknown {
  return props.children
}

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

test('r16 源码：FlowCanvas 只用 flowLayoutOf + 宽度量测，不再有平移/拖拽/复位/边悬停', () => {
  assert.match(FLOW_SOURCE, /React\.useLayoutEffect\(/)
  assert.match(FLOW_SOURCE, /ResizeObserver/)
  assert.match(FLOW_SOURCE, /clientWidth/)
  assert.match(FLOW_SOURCE, /FLOW_DEFAULT_WIDTH\s*=\s*296/)
  assert.match(FLOW_SOURCE, /flowLayoutOf\(flow, size\.width > 0 \? size\.width : FLOW_DEFAULT_WIDTH\)/)
  assert.match(FLOW_SOURCE, /React\.useMemo\(/)
  // r82：画布按 canPan 条件进入 Tab 序（不可平移时 -1 兜底）；旧固定 -1 不再是唯一形态。
  assert.match(FLOW_SOURCE, /tabIndex=\{canPan \? 0 : -1\}/)

  const removed = [
    'FLOW_PAN_LIMIT', 'clampPan', 'edgeEndpointsOf', 'data-canvas-reset', 'data-edge-focus', 'anchorRef', 'panelRef',
  ]
  for (const symbol of removed) assert.ok(!FLOW_SOURCE.includes(symbol), `FlowCanvas 仍残留旧符号 ${symbol}`)
  // r82 恢复拖拽平移契约：阈值 / 24px 键盘步长 / 复位过渡 / 指针捕获 / translate3d 平移都必须存在。
  for (const symbol of [
    'flowDragMoved', 'FLOW_KEY_STEP', 'flowPanMaxOf', 'clampFlowPan', 'flowPanByKey', 'data-dragging', 'data-resetting', 'translate3d',
    'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'setPointerCapture', 'releasePointerCapture',
    'onLostPointerCapture', 'data-flow-toolbar', 'data-flow-reset', 'data-can-pan', 'data-resetting',
  ]) {
    assert.ok(FLOW_SOURCE.includes(symbol), `FlowCanvas 缺少 r82 平移契约 ${symbol}`)
  }
})

test('r16 源码：新钩子齐全；旧泳道/时间轴/任务级边钩子在 FlowCanvas 中计数为 0', () => {
  const required = [
    'data-region="task-flow"', 'data-flow-empty', 'data-flow-canvas', 'data-flow-viewport', 'data-flow-edges',
    'data-flow-arrow="done"', 'data-flow-arrow="undone"', 'data-flow-node=', 'data-status=', 'data-member-jump',
    'data-member-id', 'data-flow-line="title"', 'data-flow-line="meta"', 'data-flow-node-role',
    'data-flow-node-title', 'data-flow-sep', 'data-flow-status-icon', 'data-cell="duration"', 'data-duration-state',
    'data-flow-row', 'data-flow-col', 'data-tone', 'data-flow-legend', 'data-legend-line="solid"',
    'data-legend-line="dashed"', 'data-flow-stage=', 'data-flow-stage-index', 'data-flow-stage-head',
    'data-flow-stage-badge', 'data-flow-stage-icon', 'data-flow-stage-name', 'data-flow-stage-count',
    'data-flow-stage-link=', 'data-upstream-done', 'data-flow-node-jump', 'data-flow-dep', 'data-pending',
  ]
  for (const hook of required) assert.ok(FLOW_SOURCE.includes(hook), `FlowCanvas 缺少钩子 ${hook}`)

  // r82 新增的平移/复位/光标钩子。
  for (const hook of ['data-can-pan', 'data-dragging', 'data-resetting', 'data-flow-toolbar', 'data-flow-pan-hint', 'data-flow-reset', 'data-flow-viewport', 'translate3d']) {
    assert.ok(FLOW_SOURCE.includes(hook), `FlowCanvas 缺少 r82 钩子 ${hook}`)
  }
  // r81：旧 `data-flow-lane` 属性已被 `data-flow-lane-index` 取代，因此从「已删钩子」里移出，改为必选钩子。
  assert.ok(FLOW_SOURCE.includes('data-flow-lane-index'))
  const deletedInCanvas = [
    'data-flow-lane=', 'data-flow-lane ', 'data-flow-zone', 'data-flow-line="role"', 'data-cell="token"', 'data-flow-node-id',
    'data-flow-axis', 'data-flow-tick', 'data-flow-gap', 'data-gap-', 'data-flow-backlog', 'data-edge-focus',
    'data-canvas-reset', 'data-from=', 'data-to=',
  ]
  for (const hook of deletedInCanvas) assert.ok(!FLOW_SOURCE.includes(hook), `FlowCanvas 仍残留旧钩子 ${hook}`)
  // `data-flow-edge`（任务级边）已删；连接线层 `data-flow-edges` 保留。
  assert.ok(!/data-flow-edge(?!s)/.test(FLOW_SOURCE), 'FlowCanvas 仍残留任务级 data-flow-edge')
})

test('r16 源码：阶段头/卡片/图例的无障碍语义与状态矩阵文案', () => {
  // 阶段头是 heading level 3，且 aria-label 覆盖全部信息（名称、数量、全完成）。
  assert.match(FLOW_SOURCE, /data-flow-stage-head\s+role="heading"/)
  assert.match(FLOW_SOURCE, /aria-level=\{3\}/)
  assert.match(FLOW_SOURCE, /角色列 \$\{stage\.displayIndex\}：\$\{stage\.name\}，共 \$\{stage\.count\} 个任务\$\{/)
  assert.match(FLOW_SOURCE, /stage\.allDone \? '，全部完成' : ''/)
  // 阶段名/序号/图标/数量对读屏隐藏（信息已并入阶段头 aria-label）；名称 title 给全文。
  assert.match(FLOW_SOURCE, /data-flow-stage-badge aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /data-flow-stage-name title=\{stage\.name\} aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /data-flow-stage-icon[\s\S]*?aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /stage\.count > 1 \?/)
  // 状态 = 图标 + 文案，图标 aria-hidden；颜色不单独承担语义。
  assert.match(FLOW_SOURCE, /data-flow-status-icon aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /\{cell\.statusIcon\}/)
  assert.match(FLOW_SOURCE, /\{cell\.statusText\}/)
  // 依赖信息对读屏隐藏在 title/aria-label 中（徽标本身 aria-hidden）。
  assert.match(FLOW_SOURCE, /data-flow-dep[\s\S]*?aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /data-flow-node-jump aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /`上游：\$\{card\.upstream\.join\('、'\)\}（/)
  assert.match(FLOW_SOURCE, /`上游 \$\{card\.upstream\.join\('、'\)\}（/)
  assert.match(FLOW_SOURCE, /，上游 \$\{depCount\} 项，\$\{card\.upstreamPending\} 项未完成/)
  // 图例在有多条泳道或有连线时渲染；两段线型都说明含义。
  assert.match(FLOW_SOURCE, /const hasLanes = layout\.stages\.length > 1/)
  assert.match(FLOW_SOURCE, /const hasLinks = layout\.stageLinks\.length > 0/)
  assert.match(FLOW_SOURCE, /hasLinks \|\| hasLanes/)
  assert.match(FLOW_SOURCE, /'实线 = 上游已完成'/)
  assert.match(FLOW_SOURCE, /'虚线 = 上游未完成'/)
  // r82：图例与画布 aria 给出「同角色同列按时间自上而下、并排角色列相互独立」语义；wrapper 带 laneIndex，不再有 r80 的波次属性。
  assert.match(FLOW_SOURCE, /同角色的任务在同一列 = 按时间自上而下/)
  assert.match(FLOW_SOURCE, /并排的多个角色列相互独立/)
  assert.match(FLOW_SOURCE, /data-flow-lane-index=\{String\(stage\.laneIndex\)\}/)
  assert.ok(!FLOW_SOURCE.includes('waveLayout'))
  assert.ok(!FLOW_SOURCE.includes('data-flow-stage-concurrent'))
  assert.ok(!FLOW_SOURCE.includes('上一波次'))
  // SVG 连接线层对读屏隐藏、不接收指针。
  assert.match(FLOW_SOURCE, /data-flow-edges[\s\S]{0,160}?aria-hidden="true"/)
  assert.match(FLOW_SOURCE, /data-flow-empty>计划里还没有任务，落盘后这里会按角色列出任务</)
})

test('r16 源码：焦点不丢——聚焦卡片消失时焦点回到画布，点击走 onJump/onSelectTask 真实回调', () => {
  // onFocus 记录当前聚焦的卡片 id；onBlur 仅清自己。
  assert.match(FLOW_SOURCE, /onFocus=\{\(\) => \{\s*focusedNodeIdRef\.current = node\.id\s*\}\}/)
  assert.match(FLOW_SOURCE, /onBlur=\{\(\) => \{\s*if \(focusedNodeIdRef\.current === node\.id\) \{\s*focusedNodeIdRef\.current = null/)
  // 重绘后节点不在 layout → canvasRef.current?.focus() 并清 ref；仍存在则不动。
  assert.match(FLOW_SOURCE, /React\.useEffect\(\(\) => \{[\s\S]*?layout\.nodes\.some\(\(\{ node \}\) => node\.id === focusedId\)[\s\S]*?canvasRef\.current\?\.focus\(\)[\s\S]*?\}, \[layout\.nodes\]\)/)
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

test('r16 样式：r75 流程段无旧钩子、无 font-size、无新色值/新 token、无写死字号', () => {
  const css = flowCssBlock()
  const forbidden = [
    'data-flow-lane', 'data-flow-axis', 'data-flow-tick', 'data-flow-gap', 'data-flow-backlog', 'data-flow-edge[',
    'data-flow-node-id', 'data-flow-zone', 'data-flow-line="role"', 'data-cell="token"', 'data-edge-focus',
    'data-canvas-reset', 'data-flow-backlog',
  ]
  for (const hook of forbidden) assert.ok(!css.includes(hook), `流程样式段仍引用旧钩子 ${hook}`)
  assert.ok(!/font-size\s*:/.test(css), '流程样式段不得出现 font-size（字号必须用 font 简写）')
  // 字号只用宿主 token 的 font 简写。
  const fontDecls = css.match(/font\s*:\s*[^;]+;/g) ?? []
  assert.ok(fontDecls.length > 0)
  for (const decl of fontDecls) assert.match(decl, /font:\s*var\(--dsw-font-[a-z0-9-]+,\s*[^;]+\);/)
  // 颜色只用宿主 token 或 currentColor/transparent；不出现 #hex / rgb()。
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), '流程样式段不得写死色值')
  assert.ok(!/\brgba?\(/.test(css), '流程样式段不得写死 rgb 色值')
  for (const token of css.match(/var\(--[a-z0-9-]+/g) ?? []) {
    assert.match(token, /^var\(--dsw-/, `流程样式段出现非宿主 token ${token}`)
  }
})

test('r16 样式：新形态关键几何与状态——连接线 done 实线/undone 虚线、卡片 z3 > 连线 z2 > 阶段头 z1、窄宽横向滚动', () => {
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
  // 阶段连接线：未完成虚线（默认），上一阶段全完成实线 + success 色；箭头两色分开。
  assert.match(css, /\[data-flow-stage-link\]\s*\{[^}]*stroke-width:\s*2[^}]*stroke-dasharray:\s*6 4/)
  assert.match(css, /\[data-flow-stage-link\]\[data-upstream-done="true"\]\s*\{[^}]*stroke-dasharray:\s*none/)
  assert.match(css, /\[data-flow-arrow="done"\]\s*\{[^}]*stroke:\s*none/)
  assert.match(css, /\[data-flow-arrow="undone"\]\s*\{[^}]*stroke:\s*none/)
  // 阶段头内容：序号徽标定尺寸、名称单行省略、数量徽标 999 圆角。
  assert.match(css, /\[data-flow-stage-badge\]\s*\{[^}]*min-width:\s*26px[^}]*height:\s*18px/)
  assert.match(css, /\[data-flow-stage-name\]\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  assert.match(css, /\[data-flow-stage-count\]\s*\{[^}]*border-radius:\s*999px/)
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
  // 空态文案与 5 个状态图标色不靠单一颜色：状态胶囊有 icon + 文本。
  assert.match(css, /\[data-flow-empty\]\s*\{[^}]*padding:\s*12px 0/)
})
