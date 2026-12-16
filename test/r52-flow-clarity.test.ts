/**
 * r52 · 流程图排版与降噪回归（r70 时间线口径）。
 *
 * r70 时间线布局取代 r16 AC-12 角色分列（用户 2026-12-15 裁决）。
 * 口径唯一来源：docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md
 * （§3 同泳道子行、§4 依赖边、§10 确定性）。
 *
 * 旧断言去向（不删文件逃避）：
 * ① 重心（barycenter）行序 → 删除：r70 无重心算法，子行只由同泳道时间/像素重叠决定；
 *    改为锁「泳道序 = 首次出现、计划序驱动子行、有没有边都不改节点位置、同输入深等」。
 * ② 同列回绕 → 改写为新布局「同泳道不同子行」从右侧回绕：wrap = max(rightA,rightB)+10，
 *    路径不进入任何节点内部。
 * ③ 跨列多边分 lane、间距 ≥6 → 删除：r70 v1 不做通道分散（FLOW_EDGE_LANE_GAP 已删）；
 *    改为同一通道多边共用时路径仍合法（边键 from->to、端点合法、无 NaN、确定）。
 * ④ 环依赖/缺失端点/空计划 → 保留并按新布局断言：环各自成形、缺端点跳过、空布局 24×24 且
 *    lanes/axis/backlog 为空。
 * ⑤ 悬停降噪（默认 0.45 / 聚焦 1 / 其余 0.12，data-from / data-to 取自 edgeEndpointsOf(key)）
 *    → 保留：r70 未改样式与交互（图例文案由 test/r16-flow-canvas.test.ts 按 §8 锁定）。
 *
 * 组件层不 import FlowCanvas.tsx：node --test 不转 JSX，沿用仓库既有做法，
 * 用源码钩子锁住 `data-edge-focus` 与悬停/聚焦事件契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { AUTO_TEAM_CSS } from '../src/client/styles.ts'
import {
  FLOW_EDGE_TIP_GAP,
  FLOW_NODE_HEIGHT,
  FLOW_NODE_WIDTH,
  FLOW_PADDING,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { DurationCell, FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ────────────────────────── 夹具与几何工具 ────────────────────────── */

/** 本地时间 2026-12-15 的整分时刻（epoch ms）——不读真实时钟。 */
function at(hours: number, minutes = 0): number {
  return new Date(2026, 11, 15, hours, minutes).getTime()
}

/** 有起止时刻的 duration（本地时间，精确到分）。 */
function span(startH: number, startM: number, endH: number, endM: number): DurationCell {
  const startAt = at(startH, startM)
  const endAt = at(endH, endM)
  return { startAt, endAt, ms: endAt - startAt, text: '—', state: 'done' }
}

function nodeOf(
  id: string,
  roleId: 'dev' | 'qa',
  duration: DurationCell = span(10, 0, 10, 20),
  status: TaskStatus = 'done',
): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    column: 9, // 旧依赖深度：时间线布局必须忽略它
    row: 9,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
    roleId,
    roleName: roleId === 'dev' ? '开发' : '测试',
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

interface Point {
  x: number
  y: number
}

/** 解析 `M/L/Q` 正交圆角路径；Q 段同时收控制点与终点，几何断言够用。 */
function pointsOf(d: string): Point[] {
  const points: Point[] = []
  const re = /([MLQ])([^MLQ]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(d)) !== null) {
    const nums = match[2]!
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
    if (match[1] === 'Q') {
      points.push({ x: nums[0]!, y: nums[1]! })
      points.push({ x: nums[2]!, y: nums[3]! })
    } else {
      points.push({ x: nums[0]!, y: nums[1]! })
    }
  }
  return points
}

/** 第一条竖移段的 x（没有竖移返回 null）；同泳道回绕与跨泳道通道都用它。 */
function verticalXOf(d: string): number | null {
  const points = pointsOf(d)
  // 路由有多段竖移：源 stub 抬到 railA、自由走廊里 railA→railB 的长竖移、目标 stub 落到 cyB。
  // 这里取 |Δy| 最大的一段，即自由走廊（stub 的竖移是短段，不参与「不穿卡」判定）。
  let last: number | null = null
  let longest = 0
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!
    const cur = points[i]!
    if (prev.x === cur.x && prev.y !== cur.y && Math.abs(cur.y - prev.y) > longest) {
      longest = Math.abs(cur.y - prev.y)
      last = cur.x
    }
  }
  return last
}

/** 轴对齐路径段是否与节点内部相交（端点在节点边界上，不算内部）。 */
function segmentHitsNode(a: Point, b: Point, node: { x: number; y: number }): boolean {
  const left = node.x
  const right = node.x + FLOW_NODE_WIDTH
  const top = node.y
  const bottom = node.y + FLOW_NODE_HEIGHT
  return (
    Math.max(a.x, b.x) > left &&
    Math.min(a.x, b.x) < right &&
    Math.max(a.y, b.y) > top &&
    Math.min(a.y, b.y) < bottom
  )
}

type Layout = ReturnType<typeof flowLayoutOf>

function byIdOf(layout: Layout): Map<string, Layout['nodes'][number]> {
  return new Map(layout.nodes.map((entry) => [entry.node.id, entry]))
}

/**
 * r70 通用边断言（§4）：每条边的 key 形如 `from->to`、两端都是布局内节点、无自环；
 * 路径至少两点、坐标全部有限、无 NaN/Infinity；首点在上游节点左/右缘的垂直中心，
 * 末点在下游节点垂直中心，且箭头尖端距下游入口边 FLOW_EDGE_TIP_GAP（8px）。
 */
function assertEdgesValid(layout: Layout): void {
  const byId = byIdOf(layout)
  assert.equal(new Set(layout.edges.map((edge) => edge.key)).size, layout.edges.length, '边 key 必须唯一')
  for (const edge of layout.edges) {
    const split = edge.key.indexOf('->')
    assert.ok(split > 0, `边 key 必须形如 from->to：${edge.key}`)
    const from = edge.key.slice(0, split)
    const to = edge.key.slice(split + 2)
    assert.ok(to.length > 0, `边 key 缺少终点：${edge.key}`)
    assert.notEqual(from, to, `自环必须跳过：${edge.key}`)
    const a = byId.get(from)
    const b = byId.get(to)
    assert.ok(a !== undefined, `${edge.key} 的上游必须是布局中的节点`)
    assert.ok(b !== undefined, `${edge.key} 的下游必须是布局中的节点`)
    assert.equal(/NaN|Infinity/.test(edge.d), false, `${edge.key} 不得含 NaN/Infinity`)
    const points = pointsOf(edge.d)
    assert.ok(points.length >= 2, `${edge.key} 路径至少两点`)
    for (const point of points) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${edge.key} 坐标必须有限`)
    }
    const cyA = a.y + FLOW_NODE_HEIGHT / 2
    const cyB = b.y + FLOW_NODE_HEIGHT / 2
    const first = points[0]!
    const last = points[points.length - 1]!
    assert.equal(first.y, cyA, `${edge.key} 起点必须在上游节点垂直中心`)
    assert.ok(
      first.x === a.x || first.x === a.x + FLOW_NODE_WIDTH,
      `${edge.key} 起点必须落在上游节点左/右缘（实际 x=${first.x}）`,
    )
    assert.equal(last.y, cyB, `${edge.key} 终点必须在下游节点垂直中心`)
    const enterFromLeft = last.x < b.x + FLOW_NODE_WIDTH / 2
    assert.equal(
      last.x,
      enterFromLeft ? b.x - FLOW_EDGE_TIP_GAP : b.x + FLOW_NODE_WIDTH + FLOW_EDGE_TIP_GAP,
      `${edge.key} 箭头尖端距下游入口边 8px（实际 x=${last.x}）`,
    )
  }
}

/* ────────────────────────── ① 泳道序与子行（取代重心行序） ────────────────────────── */

test('r70①：泳道序=首次出现，子行只由计划序与重叠决定（无重心重排），边不参与排布，同输入深等', () => {
  // 旧 r52① 的 5 下游 + 3 上游重心夹具改为：同角色任务全部同一时刻开始→完全重叠，各占一行。
  // 行号必须严格等于计划序；若实现仍按上游 barycenter 重排下游，d1..d5 的行号会与计划序不符。
  const plan = [
    nodeOf('d1', 'qa'),
    nodeOf('u0', 'dev'),
    nodeOf('d2', 'qa'),
    nodeOf('u1', 'dev'),
    nodeOf('d3', 'qa'),
    nodeOf('u2', 'dev'),
    nodeOf('d4', 'qa'),
    nodeOf('d5', 'qa'),
  ]
  // 刻意构造「重心会要求重排」的边：d5 的上游是 u0（第 0 行），d1 的上游是 u1（第 1 行）……
  const edges: FlowEdgeView[] = [
    { from: 'u1', to: 'd1', upstreamDone: true },
    { from: 'u0', to: 'd2', upstreamDone: true },
    { from: 'u2', to: 'd3', upstreamDone: true },
    { from: 'u1', to: 'd4', upstreamDone: false },
    { from: 'u2', to: 'd5', upstreamDone: false },
  ]
  const flow = flowOf(plan, edges)
  const layout = flowLayoutOf(flow)
  const byId = byIdOf(layout)

  // 泳道顺序 = 首次出现（d1 的 qa 先出现 → qa 是第 0 条泳道）
  assert.deepEqual(layout.lanes.map((lane) => lane.key), ['qa', 'dev'])
  assert.deepEqual(layout.lanes.map((lane) => lane.index), [0, 1])

  // 节点保持计划序，不受边拓扑影响
  assert.deepEqual(layout.nodes.map((entry) => entry.node.id), plan.map((node) => node.id))
  assert.deepEqual(
    ['d1', 'd2', 'd3', 'd4', 'd5'].map((id) => byId.get(id)!.row),
    [0, 1, 2, 3, 4],
    'qa 泳道 5 个完全重叠任务按计划序各占一行（无重心重排）',
  )
  assert.deepEqual(['u0', 'u1', 'u2'].map((id) => byId.get(id)!.row), [0, 1, 2])
  assert.ok(layout.lanes.find((lane) => lane.key === 'qa')!.rows === 5)
  assert.ok(layout.lanes.find((lane) => lane.key === 'dev')!.rows === 3)

  // 边不参与排布：同一批节点、有无边，节点位置与泳道几何必须完全相同
  const plain = flowLayoutOf(flowOf(plan))
  assert.deepEqual(layout.nodes, plain.nodes, '有没有依赖边，节点位置完全一致（无重心重排）')
  assert.deepEqual(layout.lanes, plain.lanes, '泳道几何与边无关')
  assert.equal(plain.edges.length, 0)
  assert.equal(layout.edges.length, edges.length, '5 条依赖边全部保留')
  assert.deepEqual(layout.edges.map((edge) => edge.key), edges.map((edge) => `${edge.from}->${edge.to}`))
  assert.deepEqual(layout.edges.map((edge) => edge.upstreamDone), edges.map((edge) => edge.upstreamDone))
  assertEdgesValid(layout)

  // 确定性：同一输入两次派生 deepEqual；结构化克隆输入也 deepEqual；边路径逐字相同
  const clone = JSON.parse(JSON.stringify(flow)) as FlowView
  assert.deepEqual(flowLayoutOf(clone), layout)
  assert.deepEqual(flowLayoutOf(flow), layout)
  assert.deepEqual(flowLayoutOf(flow).edges.map((edge) => edge.d), layout.edges.map((edge) => edge.d))
})

/* ────────────────────────── ② 同泳道不同子行回绕 ────────────────────────── */

test('r70②：同泳道不同子行走自由走廊，箭头距目标边 8px，路径不进入任何节点内部', () => {
  // 同一泳道 4 个时间重叠任务 → row0..row3（旧「同列」夹具迁移为同泳道）
  const flow = flowOf(
    [
      nodeOf('t1', 'dev', span(10, 0, 10, 20)),
      nodeOf('t2', 'dev', span(10, 5, 10, 25)),
      nodeOf('t3', 'dev', span(10, 10, 10, 30)),
      nodeOf('t4', 'dev', span(10, 15, 10, 35)),
    ],
    [
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't1', to: 't4', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow)
  const byId = byIdOf(layout)
  const t1 = byId.get('t1')!
  const t2 = byId.get('t2')!
  const t3 = byId.get('t3')!
  const t4 = byId.get('t4')!

  assert.deepEqual([t1.row, t2.row, t3.row, t4.row], [0, 1, 2, 3], '4 个同泳道重叠任务各占一行')
  assert.equal(t1.laneIndex, t3.laneIndex)
  assert.equal(t1.laneIndex, t4.laneIndex)
  assert.equal(layout.edges.length, 2)
  assertEdgesValid(layout)

  for (const target of [t3, t4] as const) {
    const edge = layout.edges.find((item) => item.key === `t1->${target.node.id}`)
    assert.ok(edge !== undefined, `t1→${target.node.id} 同泳道边必须存在`)
    const rightA = t1.x + FLOW_NODE_WIDTH
    const cyA = t1.y + FLOW_NODE_HEIGHT / 2
    const cyB = target.y + FLOW_NODE_HEIGHT / 2

    const points = pointsOf(edge.d)
    assert.deepEqual(points[0], { x: rightA, y: cyA }, '从上游节点右边出')
    assert.deepEqual(
      points[points.length - 1],
      { x: target.x - FLOW_EDGE_TIP_GAP, y: cyB },
      '目标在右 → 从左缘进入，箭头尖端距目标卡 8px',
    )
    const corridor = verticalXOf(edge.d)
    assert.ok(corridor !== null, '必须有一段落竖移走廊')
    for (const entry of layout.nodes) {
      assert.ok(
        corridor <= entry.x || corridor >= entry.x + FLOW_NODE_WIDTH,
        `t1→${target.node.id} 的竖移走廊 x=${corridor} 不得落入节点 ${entry.node.id} 的卡片 x 区间`,
      )
    }
    for (const point of points) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), '坐标必须有限')
    }
    assert.equal(/NaN|Infinity/.test(edge.d), false)

    // 逐段检查：路径不得进入任何节点内部（含源/目标与其他同泳道卡片）
    for (let i = 1; i < points.length; i += 1) {
      for (const entry of layout.nodes) {
        assert.equal(
          segmentHitsNode(points[i - 1]!, points[i]!, entry),
          false,
          `t1→${target.node.id} 的第 ${i} 段不得穿过 ${entry.node.id} 的节点内部`,
        )
      }
    }
  }

  // 路径确定：两次派生同一路径串；克隆输入也一致
  const again = flowLayoutOf(JSON.parse(JSON.stringify(flow)) as FlowView)
  assert.deepEqual(again.edges, layout.edges, '边路径必须确定')
})

/* ────────────────────────── ③ 同一通道多边共用（v1 不分散） ────────────────────────── */

test('r70③：指向同一目标的多条跨泳道边共用自由走廊，键/端点/路径合法且确定', () => {
  // 旧 r52③ 断言「多条中道互不相同、间距 ≥6」不再适用：r70 v1 不做通道分散，
  // 共用同一通道的边依赖 hover/focus 高亮区分。这里只锁共用通道时路径仍合法。
  const flow = flowOf(
    [
      nodeOf('s0', 'dev', span(10, 0, 10, 30)),
      nodeOf('s1', 'dev', span(10, 0, 10, 30)),
      nodeOf('s2', 'dev', span(10, 0, 10, 30)),
      nodeOf('t0', 'qa', span(10, 20, 10, 40)),
      nodeOf('t1', 'qa', span(10, 20, 10, 40)),
      nodeOf('t2', 'qa', span(10, 20, 10, 40)),
    ],
    [
      { from: 's0', to: 't2', upstreamDone: true },
      { from: 's1', to: 't2', upstreamDone: false },
      { from: 's2', to: 't2', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow)
  const byId = byIdOf(layout)

  assert.deepEqual(layout.edges.map((edge) => edge.key), ['s0->t2', 's1->t2', 's2->t2'])
  assert.deepEqual(layout.edges.map((edge) => edge.upstreamDone), [true, false, false])
  assertEdgesValid(layout)

  // 三条边共用同一走廊（r71 §4.5：候选 = 卡片自由空隙中点 + 左界 156 + 右界 width-4，确定性取最近可达者）。
  const expectedChannel = verticalXOf(layout.edges[0]!.d)
  assert.ok(expectedChannel !== null, '三条边必须经竖移走廊')
  for (const entry of layout.nodes) {
    assert.ok(
      expectedChannel <= entry.x || expectedChannel >= entry.x + FLOW_NODE_WIDTH,
      `竖移走廊 x=${expectedChannel} 不得落入节点 ${entry.node.id} 的卡片 x 区间`,
    )
  }
  assert.deepEqual(
    layout.edges.map((edge) => verticalXOf(edge.d)),
    [expectedChannel, expectedChannel, expectedChannel],
    '三条跨泳道边共用同一走廊，不做 lane 分散',
  )
  const target = byId.get('t2')!
  for (const edge of layout.edges) {
    const points = pointsOf(edge.d)
    assert.deepEqual(points[points.length - 1], {
      x: target.x - FLOW_EDGE_TIP_GAP,
      y: target.y + FLOW_NODE_HEIGHT / 2,
    })
  }

  for (const edge of layout.edges) {
    assert.equal(/NaN|Infinity/.test(edge.d), false)
  }
  // 确定性
  assert.deepEqual(flowLayoutOf(flow), layout)
  assert.deepEqual(flowLayoutOf(flow).edges, layout.edges)
})

/* ────────────────────────── ④ 异常输入 ────────────────────────── */

test('r70④：环依赖/缺失端点/自环/空计划不抛异常，路径不得出现 NaN/Infinity', () => {
  const cycle = flowOf(
    [nodeOf('c1', 'qa', span(10, 0, 10, 20)), nodeOf('c2', 'qa', span(10, 10, 10, 30))],
    [
      { from: 'c1', to: 'c2', upstreamDone: true },
      { from: 'c2', to: 'c1', upstreamDone: false },
      { from: 'c1', to: 'ghost', upstreamDone: false },
      { from: 'ghost', to: 'c2', upstreamDone: true },
      { from: 'c1', to: 'c1', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(cycle)
  const keys = layout.edges.map((edge) => edge.key)
  assert.equal(keys.includes('c1->ghost'), false, '缺失终点的边跳过')
  assert.equal(keys.includes('ghost->c2'), false, '缺失起点的边跳过')
  assert.equal(keys.includes('c1->c1'), false, '自环跳过')
  assert.deepEqual(keys, ['c1->c2', 'c2->c1'], '环依赖的两条边各自成形，不递归不丢边')
  assertEdgesValid(layout)
  for (const edge of layout.edges) {
    assert.equal(/NaN|Infinity/.test(edge.d), false, `${edge.key} 不得含 NaN/Infinity`)
    for (const point of pointsOf(edge.d)) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${edge.key} 坐标必须有限`)
    }
  }

  // 空计划：24×24；lanes/axis/backlog 全部为空（旧「stages []」口径迁移）
  const empty = flowLayoutOf(flowOf([]))
  assert.deepEqual(empty.nodes, [])
  assert.deepEqual(empty.edges, [])
  assert.deepEqual(empty.lanes, [])
  assert.deepEqual(empty.stages, [], '兼容别名也空')
  assert.deepEqual(empty.stageLinks, [])
  assert.deepEqual(empty.ticks, [])
  assert.equal(empty.axis, null)
  assert.equal(empty.backlog, null)
  assert.equal(empty.width, FLOW_PADDING * 2)
  assert.equal(empty.height, FLOW_PADDING * 2)
  assert.ok(Number.isFinite(empty.width) && Number.isFinite(empty.height))
})

/* ────────────────────────── ⑤ 悬停降噪 ────────────────────────── */

/** 去掉 CSS 注释再找规则：注释会夹在 `;` 与属性名之间，让声明解析漏项。 */
const CSS = AUTO_TEAM_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

function ruleBlock(selector: string): string {
  const at = CSS.indexOf(selector)
  assert.notEqual(at, -1, `缺少样式规则：${selector}`)
  const open = CSS.indexOf('{', at)
  const close = CSS.indexOf('}', open)
  assert.ok(open > at && close > open, `样式规则不完整：${selector}`)
  return CSS.slice(open + 1, close)
}

function decl(block: string, prop: string): string | null {
  const match = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(block)
  return match === null ? null : match[1]!.trim()
}

function effectiveOpacity(block: string): number {
  return Number(decl(block, 'stroke-opacity') ?? 1) * Number(decl(block, 'opacity') ?? 1)
}

test('r52⑤：边默认宽 2 / 不透明 1、聚焦相关边 2.5、其余 0.2，组件补 data-from/data-to（键 from->to 一致）', () => {
  const base = ruleBlock('[data-region="task-flow"] [data-flow-edge]')
  const off = ruleBlock('[data-flow-edge][data-edge-focus="off"]')
  const on = ruleBlock('[data-flow-edge][data-edge-focus="on"]')

  assert.ok(Math.abs(effectiveOpacity(base) - 1) < 1e-9, `默认边不透明度应为 1，实际 ${effectiveOpacity(base)}`)
  assert.equal(decl(base, 'stroke-width'), '2', '默认边宽 2px')
  assert.equal(decl(base, 'stroke-opacity'), '1', '默认 stroke-opacity 1')
  assert.ok(Math.abs(effectiveOpacity(off) - 0.2) < 1e-9, `非聚焦边不透明度应为 0.2，实际 ${effectiveOpacity(off)}`)
  assert.equal(decl(off, 'stroke-width'), '2', '非聚焦边仍宽 2px')
  assert.ok(Math.abs(effectiveOpacity(on) - 1) < 1e-9, `聚焦相关边不透明度应为 1，实际 ${effectiveOpacity(on)}`)
  assert.equal(decl(on, 'stroke-width'), '2.5', '聚焦相关边加粗到 2.5')
  assert.equal(CSS.includes('stroke-opacity: 0.45'), false, '旧 0.45 降噪已移除')

  const source = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.match(source, /export function edgeEndpointsOf\(/)
  assert.match(source, /key\.indexOf\('->'\)/)
  // 悬停键 = 边的 from->to：组件按 edge.key 用 edgeEndpointsOf 切出 from/to 写 data-from/data-to，
  // 并用同一 from/to 判定聚焦（与布局边 key 口径一致；布局层的 key 与端点合法性见 assertEdgesValid）。
  assert.match(source, /const ends = edgeEndpointsOf\(edge\.key\)/)
  assert.match(source, /data-from=\{ends\.from\}/)
  assert.match(source, /data-to=\{ends\.to\}/)
  assert.match(source, /data-edge-focus=\{focusNodeId === null \? undefined : related \? 'on' : 'off'\}/)
  assert.match(source, /ends\.from === focusNodeId \|\| ends\.to === focusNodeId/)
  assert.match(source, /onPointerEnter=\{\(\) => setHoverNodeId\(node\.id\)\}/)
  assert.match(source, /onFocus=\{\(\) => setHoverNodeId\(node\.id\)\}/)
  assert.match(source, /onPointerLeave=\{/)
  assert.match(source, /onBlur=\{/)
  // r71：双 marker 按 upstreamDone 区分 done/undone，箭头随边状态同色（CSS 见 r16-styles 的层序用例）
  assert.match(source, /data-flow-arrow="done"/)
  assert.match(source, /data-flow-arrow="undone"/)
  assert.equal(
    source.includes("markerEnd={`url(#${markerId}-${edge.upstreamDone ? 'done' : 'undone'})`}"),
    true,
    'markerEnd 按 upstreamDone 选 done/undone',
  )
  assert.equal(decl(ruleBlock('[data-region="task-flow"] [data-flow-edges]'), 'z-index'), '2', '边层 z-index 2')
  assert.equal(decl(ruleBlock('[data-region="task-flow"] [data-flow-node]'), 'z-index'), '3', '节点层 z-index 3')
})
