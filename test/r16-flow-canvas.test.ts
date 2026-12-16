/**
 * r16 · 任务流转画布（`flowLayoutOf` 派生 + FlowCanvas 钩子）的单测。
 *
 * r70 时间线布局取代 r16 AC-12 角色分列（用户 2026-12-15 裁决）。
 * 口径唯一来源：docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md
 * （§2 时间轴 × 角色泳道、§2.5 刻度、§2.6 固定区、§3 同泳道子行、§4 依赖边、§6.3 DOM 钩子）。
 *
 * 旧断言的去向（不删文件逃避）：
 * - 「列 = 角色 / 列序 / ×N / 节点 column」→ 重写为角色泳道 `lanes`（key/name/index/count/几何）与
 *   节点 `laneIndex/row/zone`；
 * - 「列间箭头（stageLinks）」→ r70 不再绘制，改为断言 `stageLinks` 恒为空、源码无旧 `data-flow-stage*`；
 * - 「画布宽高 412 / 204」→ 按 §2.7 公式重写（时间跨度 + 泳道行数；空计划 24×24）；
 * - 旧「仅旧快照/兜底」分组断言 → 按泳道重写（roleId ?? roleName ?? 兜底）；
 * - 节点 cell（`flowNodeViewOf`）与拖动/复位/键盘/图例（r14）行为 r70 未改，保留并更新图例文案。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  FLOW_AXIS_HEIGHT,
  FLOW_AXIS_TOP,
  FLOW_BACKLOG_PAD,
  FLOW_BACKLOG_WIDTH,
  FLOW_EDGE_TIP_GAP,
  FLOW_LANE_HEAD_HEIGHT,
  FLOW_LANE_HEAD_WIDTH,
  FLOW_NODE_HEIGHT,
  FLOW_NODE_TOP,
  FLOW_NODE_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_ROW_STEP,
  FLOW_TICK_SPACING,
  FLOW_TICK_TARGET_MAX,
  FLOW_TICK_TARGET_MIN,
  FLOW_ZONE_GAP,
  flowLayoutOf,
  flowNodeViewOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import type { DurationCell, FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ────────────────────────── 夹具 ────────────────────────── */

/** 本地时间 2026-12-15 的整分时刻（epoch ms）——不读真实时钟。 */
function at(hours: number, minutes = 0): number {
  return new Date(2026, 11, 15, hours, minutes).getTime()
}

/**
 * 单个流转节点。`column/row` 故意填 9：布局必须忽略它们（它们只是旧的依赖深度），
 * 任何「拿 node.column 当列号 / 当子行」的实现都会在本文件里露馅。
 * 默认 duration 没有 startAt → 进左侧固定区（旧快照/未开始口径）。
 */
function nodeOf(id: string, status: TaskStatus, extra: Partial<FlowNodeView> = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    column: 9,
    row: 9,
    usage: { source: 'provider', tokens: { total: 1230 } },
    duration: { text: '2 分 14 秒', state: 'done' },
    ...extra,
  }
}

/** 有起止时刻的 duration（本地时间，精确到分）。 */
function span(
  startH: number,
  startM: number,
  endH: number,
  endM: number,
  state: DurationCell['state'] = 'done',
): DurationCell {
  const startAt = at(startH, startM)
  const endAt = at(endH, endM)
  return { startAt, endAt, ms: endAt - startAt, text: '—', state }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  const columns = nodes.reduce((max, node) => Math.max(max, node.column + 1), 0)
  const rows = nodes.reduce((max, node) => Math.max(max, node.row + 1), 0)
  return { nodes, edges, columns, rows }
}

/** 解析 `M/L/Q` 路径点；Q 段同时取控制点与终点（与 r52 的几何工具同口径）。 */
function pointsOf(d: string): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = []
  const re = /([MLQ])([^MLQ]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(d)) !== null) {
    const nums = match[2]!.trim().split(/\s+/).filter(Boolean).map(Number)
    if (match[1] === 'Q') {
      points.push({ x: nums[0]!, y: nums[1]! })
      points.push({ x: nums[2]!, y: nums[3]! })
    } else {
      points.push({ x: nums[0]!, y: nums[1]! })
    }
  }
  return points
}

/** 第一条竖移段的 x（没有竖移返回 null）。 */
function verticalXOf(d: string): number | null {
  const points = pointsOf(d)
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!
    const cur = points[i]!
    if (prev.x === cur.x && prev.y !== cur.y) return cur.x
  }
  return null
}

const byIdOf = (layout: ReturnType<typeof flowLayoutOf>) =>
  new Map(layout.nodes.map((entry) => [entry.node.id, entry]))

/* ────────────────────────── 泳道 = 角色（取代旧「列 = 角色」） ────────────────────────── */

test('r70：泳道 = 有任务的角色，按首次出现顺序（laneIndex 取代旧 column）', () => {
  const flow = flowOf([
    nodeOf('t1', 'done', { roleId: 'qa', roleName: '测试', duration: span(10, 0, 10, 20) }),
    nodeOf('t2', 'running', {
      roleId: 'dev',
      roleName: '开发',
      // running 无 endAt：布局只用 startAt + ms，不读 now
      duration: { startAt: at(10, 10), ms: at(10, 30) - at(10, 10), text: '—', state: 'running' },
    }),
    nodeOf('t3', 'gate', { roleId: 'qa', roleName: '测试', duration: span(10, 20, 10, 30) }),
  ])
  const layout = flowLayoutOf(flow)

  assert.equal(layout.lanes.length, 2, '两个角色 → 两条泳道')
  assert.deepEqual(layout.lanes.map((lane) => lane.key), ['qa', 'dev'], '泳道 key 用 roleId')
  assert.deepEqual(layout.lanes.map((lane) => lane.name), ['测试', '开发'], '泳道序 = 首次出现')
  assert.deepEqual(layout.lanes.map((lane) => lane.count), [2, 1], '×N = 该角色任务数')
  assert.deepEqual(layout.lanes.map((lane) => lane.index), [0, 1])
  assert.deepEqual(layout.lanes.map((lane) => lane.roleId), ['qa', 'dev'])
  // 兼容别名 stages 语义 = 角色泳道（不再是「列」），与 lanes 一一对应
  assert.deepEqual(layout.stages.map((stage) => stage.name), ['测试', '开发'])
  assert.deepEqual(layout.stages.map((stage) => stage.count), [2, 1])
  assert.deepEqual(layout.stages.map((stage) => stage.laneIndex), [0, 1])

  // 泳道几何（§2.3）：x=padding；y 从 54 逐条累加 rows*80；height=rows*80-16；headY 垂直居中
  assert.deepEqual(layout.lanes.map((lane) => lane.x), [FLOW_PADDING, FLOW_PADDING])
  assert.deepEqual(layout.lanes.map((lane) => lane.rows), [1, 1])
  assert.deepEqual(layout.lanes.map((lane) => lane.y), [FLOW_NODE_TOP, FLOW_NODE_TOP + FLOW_ROW_STEP])
  assert.deepEqual(layout.lanes.map((lane) => lane.height), [FLOW_NODE_HEIGHT, FLOW_NODE_HEIGHT])
  assert.deepEqual(layout.lanes.map((lane) => lane.headY), [
    FLOW_NODE_TOP + (FLOW_NODE_HEIGHT - FLOW_LANE_HEAD_HEIGHT) / 2,
    FLOW_NODE_TOP + FLOW_ROW_STEP + (FLOW_NODE_HEIGHT - FLOW_LANE_HEAD_HEIGHT) / 2,
  ])

  // 节点归属：laneIndex 是泳道索引（旧 column 只是兼容别名），row 是泳道内子行，zone 区分时间轴/固定区
  const byId = byIdOf(layout)
  assert.deepEqual(layout.nodes.map((entry) => entry.node.id), ['t1', 't2', 't3'], '节点保持计划序')
  for (const entry of layout.nodes) {
    assert.equal(entry.zone, 'timeline')
    assert.equal(entry.row, 0)
    assert.equal(entry.column, entry.laneIndex, 'column 是 laneIndex 的旧兼容别名')
    assert.equal(entry.laneIndex, entry.node.roleId === 'qa' ? 0 : 1, '按角色归泳道，不读 node.column(9)')
  }
  assert.equal(byId.get('t1')!.y, FLOW_NODE_TOP)
  assert.equal(byId.get('t3')!.y, FLOW_NODE_TOP)
  assert.equal(byId.get('t2')!.y, FLOW_NODE_TOP + FLOW_ROW_STEP)

  // x 按开始时刻投影：10:00 → 10:10 → 10:20 严格递增；时间域 10:00–10:30、step 5m → plotWidth 672
  const axis = layout.axis
  assert.ok(axis !== null)
  assert.equal(axis.from, at(10, 0))
  assert.equal(axis.to, at(10, 30))
  assert.equal(axis.stepMs, 300_000)
  assert.equal(axis.width, 672)
  assert.equal(byId.get('t1')!.x, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP)
  assert.equal(byId.get('t2')!.x, byId.get('t1')!.x + 224)
  assert.equal(byId.get('t3')!.x, byId.get('t1')!.x + 448)
  // 时间域 10:00–10:30、无固定区：§2.7 宽高公式（旧 412 已不适用）
  assert.equal(layout.width, axis.x + 672 + FLOW_NODE_WIDTH + FLOW_PADDING)
  // 两条 1 行泳道：lanesBottom = 54 + 1*80 + 64 = 198，height = 198 + 12 = 210
  assert.equal(
    layout.height,
    FLOW_NODE_TOP + FLOW_ROW_STEP + FLOW_NODE_HEIGHT + FLOW_PADDING,
  )
})

test('r70：泳道出现顺序由节点数组决定（角色先出现的先成道）；同刻开始分道但 x 相同', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 20) }),
      nodeOf('t2', 'done', { roleId: 'qa', roleName: '测试', duration: span(10, 0, 10, 20) }),
    ]),
  )
  assert.deepEqual(layout.lanes.map((lane) => lane.name), ['开发', '测试'])
  assert.deepEqual(layout.lanes.map((lane) => lane.index), [0, 1])
  assert.equal(layout.nodes[0]!.laneIndex, 0)
  assert.equal(layout.nodes[1]!.laneIndex, 1)
  // 同一开始时刻 → 相同 x；不同角色 → 不同泳道（y 相差一行）
  assert.equal(layout.nodes[0]!.x, layout.nodes[1]!.x)
  assert.equal(layout.nodes[1]!.y - layout.nodes[0]!.y, FLOW_ROW_STEP)
})

test('r70：没有任务的角色不出泳道（泳道只从节点派生）', () => {
  const layout = flowLayoutOf(flowOf([nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发' })]))
  assert.equal(layout.lanes.length, 1, '只有 dev 有任务 → 只有一条泳道')
  assert.deepEqual(layout.lanes.map((lane) => lane.name), ['开发'])
  assert.equal(layout.lanes.reduce((sum, lane) => sum + lane.count, 0), layout.nodes.length)
})

test('r70：同 roleName 不同 roleId 不并道（key 用 roleId）', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleId: 'dev-a', roleName: '开发' }),
      nodeOf('t2', 'running', { roleId: 'dev-b', roleName: '开发' }),
    ]),
  )
  assert.equal(layout.lanes.length, 2, '同名角色但 id 不同 → 两条泳道')
  assert.deepEqual(layout.lanes.map((lane) => lane.key), ['dev-a', 'dev-b'])
  assert.deepEqual(layout.lanes.map((lane) => lane.name), ['开发', '开发'])
  assert.deepEqual(layout.lanes.map((lane) => lane.count), [1, 1])
})

/* ────────────────────────── 旧快照回退 ────────────────────────── */

test('r70：旧快照无 roleId → 按 roleName 回退归道', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleName: '开发' }),
      nodeOf('t2', 'running', { roleName: '测试' }),
      nodeOf('t3', 'waiting', { roleName: '开发' }),
    ]),
  )
  assert.deepEqual(layout.lanes.map((lane) => lane.name), ['开发', '测试'])
  assert.deepEqual(layout.lanes.map((lane) => lane.key), ['开发', '测试'])
  assert.deepEqual(layout.lanes.map((lane) => lane.count), [2, 1])
  assert.equal(layout.lanes[0]?.roleId, undefined, '回退泳道没有 roleId')
  assert.equal('roleId' in layout.lanes[0]!, false, '不把 undefined 写进泳道字段')
  // 旧快照没有 startAt → 全部进固定区，axis 为 null
  assert.equal(layout.axis, null)
  assert.equal(layout.backlog?.count, 3)
})

test('r70：roleId/roleName 都没有 → 单泳道「角色未记录」，无时间时宽 380', () => {
  const layout = flowLayoutOf(flowOf([nodeOf('t1', 'done'), nodeOf('t2', 'running')]))
  assert.equal(layout.lanes.length, 1)
  assert.equal(layout.lanes[0]?.key, FLOW_ROLE_FALLBACK)
  assert.equal(layout.lanes[0]?.name, FLOW_ROLE_FALLBACK)
  assert.equal(layout.lanes[0]?.count, 2)
  assert.equal(layout.axis, null, '没有任何带 startAt 的任务 → 不画轴')
  // 无时间全部进固定区，宽 = 172 + 196 + 12 = 380
  assert.equal(layout.width, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_PADDING)
  assert.equal(layout.backlog?.count, 2)
  // 泳道 rows = max(1, 0, 2 个固定区任务) = 2
  assert.equal(layout.lanes[0]?.rows, 2)
  assert.equal(layout.lanes[0]?.height, 2 * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT))
  assert.equal(layout.height, FLOW_NODE_TOP + 2 * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT) + FLOW_PADDING)
})

/* ────────────────────────── 列间箭头（已删除） / 空计划 ────────────────────────── */

test('r70：旧列间箭头不再存在（stageLinks 恒为空）；空计划 24×24 且无任何几何', () => {
  // 旧 AC-12「3 列 → 2 条列间箭头」不再适用：r70 无列间箭头，stageLinks 仅为兼容字段恒 []。
  const threeRoles = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发' }),
      nodeOf('t2', 'running', { roleId: 'qa', roleName: '测试' }),
      nodeOf('t3', 'waiting', { roleId: 'ops', roleName: '运维' }),
    ]),
  )
  assert.equal(threeRoles.lanes.length, 3, '三个角色 → 三条泳道')
  assert.deepEqual(threeRoles.stageLinks, [], '不再画列间箭头')
  assert.deepEqual(threeRoles.edges, [], '没有依赖边输入 → 没有边')

  const single = flowLayoutOf(flowOf([nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发' })]))
  assert.deepEqual(single.stageLinks, [])

  const empty = flowLayoutOf(flowOf([]))
  assert.deepEqual(empty.nodes, [])
  assert.deepEqual(empty.lanes, [])
  assert.deepEqual(empty.stages, [], '兼容别名也空')
  assert.deepEqual(empty.stageLinks, [])
  assert.deepEqual(empty.edges, [])
  assert.deepEqual(empty.ticks, [])
  assert.equal(empty.axis, null, '空计划不画轴')
  assert.equal(empty.backlog, null, '空计划无固定区')
  assert.equal(empty.width, FLOW_PADDING * 2, '空计划 24×24（§2.7）')
  assert.equal(empty.height, FLOW_PADDING * 2)
  assert.ok(Number.isFinite(empty.width) && Number.isFinite(empty.height), '空计划不得 NaN')
})

/* ────────────────────────── 左侧「未开始 / 无时间记录」固定区 ────────────────────────── */

test('r70：无 startAt 任务进左侧固定区，按泳道 + 计划序逐行，x = backlog.x + pad', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 10) }),
      nodeOf('t2', 'waiting', { roleId: 'dev', roleName: '开发' }),
      nodeOf('t3', 'waiting', { roleId: 'qa', roleName: '测试' }),
      nodeOf('t4', 'waiting', { roleId: 'dev', roleName: '开发' }),
    ]),
  )
  const byId = byIdOf(layout)
  const backlog = layout.backlog
  assert.ok(backlog !== null, '存在无 startAt 任务 → 固定区必存在')
  assert.equal(backlog.x, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP, '固定区 x = 172')
  assert.equal(backlog.y, FLOW_AXIS_TOP)
  assert.equal(backlog.width, FLOW_BACKLOG_WIDTH)
  assert.equal(backlog.count, 3, '3 个无 startAt 任务')
  assert.equal(backlog.height, layout.height - FLOW_AXIS_TOP)

  // 有固定区 → timeX0 = 400；t1 独占时间轴，x = timeX0
  const timeX0 = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_ZONE_GAP
  assert.equal(byId.get('t1')!.zone, 'timeline')
  assert.equal(byId.get('t1')!.x, timeX0)
  assert.equal(byId.get('t1')!.y, FLOW_NODE_TOP)
  assert.equal(layout.axis?.x, timeX0)

  // 固定区任务：x = backlog.x + pad；按所在泳道与计划序竖排，row 从 0 起每任务一行
  for (const id of ['t2', 't3', 't4']) {
    const entry = byId.get(id)!
    assert.equal(entry.zone, 'backlog', `${id} 无 startAt → 固定区`)
    assert.equal(entry.x, backlog.x + FLOW_BACKLOG_PAD, `${id} 固定区 x = 180`)
  }
  assert.deepEqual([byId.get('t2')!.row, byId.get('t4')!.row], [0, 1], 'dev 泳道按计划序 t2、t4 各占一行')
  assert.equal(byId.get('t2')!.y, FLOW_NODE_TOP)
  assert.equal(byId.get('t4')!.y, FLOW_NODE_TOP + FLOW_ROW_STEP)
  assert.equal(byId.get('t3')!.row, 0, 'qa 泳道内第一个无时间任务 → row 0')
  assert.equal(byId.get('t3')!.y, layout.lanes[1]!.y, 'qa 泳道起点 = dev 泳道 y + dev 的行数*80')
  assert.equal(layout.lanes[1]!.y, FLOW_NODE_TOP + 2 * FLOW_ROW_STEP)

  // 泳道高度 rows = max(1, 时间区行数, 固定区任务数)
  assert.deepEqual(layout.lanes.map((lane) => lane.rows), [2, 1])
  assert.equal(layout.lanes[0]!.height, 2 * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT))

  // §2.7 宽高公式：width = timeX0 + plotWidth + 180 + 12；height = 最后泳道底 + 12
  const axis = layout.axis!
  assert.ok(axis.width >= 320, 'plotWidth ≥ FLOW_TIMELINE_MIN_WIDTH')
  assert.equal(layout.width, timeX0 + axis.width + FLOW_NODE_WIDTH + FLOW_PADDING)
  const lastLane = layout.lanes[layout.lanes.length - 1]!
  assert.equal(layout.height, lastLane.y + lastLane.height + FLOW_PADDING)

  // 只有固定区（全部任务无时间）：axis=null，width = 172 + 196 + 12 = 380
  const onlyBacklog = flowLayoutOf(
    flowOf([nodeOf('t1', 'waiting', { roleId: 'dev', roleName: '开发' }), nodeOf('t2', 'waiting', { roleId: 'qa', roleName: '测试' })]),
  )
  assert.equal(onlyBacklog.axis, null)
  assert.deepEqual(onlyBacklog.ticks, [])
  assert.equal(
    onlyBacklog.width,
    FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_PADDING,
  )
  assert.equal(onlyBacklog.backlog?.count, 2)
})

/* ────────────────────────── 同泳道子行堆叠 / 像素不重叠 / x 单调 ────────────────────────── */

test('r70：同泳道重叠任务堆叠子行，不重叠同子行；像素相撞也换行（§3.2 样例）', () => {
  // §3.2：泳道「开发」6 个任务（t5 无时间），ops 泳道 t7 把时间域撑到 10:00–11:00 → step 10m、plotWidth 672
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 20) }),
      nodeOf('t2', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 10, 10, 30) }),
      nodeOf('t3', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 30, 10, 40) }),
      nodeOf('t4', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 50, 10, 55) }),
      nodeOf('t5', 'waiting', { roleId: 'dev', roleName: '开发' }),
      nodeOf('t6', 'running', { roleId: 'dev', roleName: '开发', duration: span(10, 41, 10, 42) }),
      nodeOf('t7', 'running', { roleId: 'ops', roleName: '运维', duration: span(10, 0, 11, 0) }),
    ]),
  )
  const byId = byIdOf(layout)
  const devLane = layout.lanes[0]!
  assert.equal(devLane.key, 'dev')
  assert.equal(layout.axis?.stepMs, 600_000)
  assert.equal(layout.axis?.width, 672, 'plotWidth = ceil(6*112) = 672')
  const timeX0 = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_ZONE_GAP
  assert.equal(layout.axis?.x, timeX0, '有固定区 → timeX0 = 400')

  // x 相对 timeX0（§3.2 表）：0 / 112 / 336 / 560 / 无时间 / 459.2
  assert.equal(byId.get('t1')!.x, timeX0)
  assert.equal(byId.get('t2')!.x, timeX0 + 112)
  assert.equal(byId.get('t3')!.x, timeX0 + 336)
  assert.equal(byId.get('t4')!.x, timeX0 + 560)
  assert.equal(byId.get('t6')!.x, timeX0 + 459.2)

  // 子行（§3.2）：t1/t3/t4 → row0；t2（时间重叠）与 t6（与 t4 时间不重叠但 row0 像素相撞）→ row1
  assert.equal(byId.get('t1')!.row, 0)
  assert.equal(byId.get('t2')!.row, 1, 't2 10:10 落在 t1 的 10:00–10:20 内 → 换行')
  assert.equal(byId.get('t3')!.row, 0, 't3 10:30 与 t1 首尾相接（end == start）→ 同行')
  assert.equal(byId.get('t4')!.row, 0, 't4 10:50 与 t3 不重叠且像素不撞 → 同行')
  assert.equal(
    byId.get('t6')!.row,
    1,
    't6 与 t4 时间不重叠，但 row0 右缘 + 32 间隙 > t6.x（像素相撞）→ row1',
  )

  // t5 无 startAt → 固定区 row0，不参与时间映射
  assert.equal(byId.get('t5')!.zone, 'backlog')
  assert.equal(byId.get('t5')!.row, 0)
  assert.equal(byId.get('t5')!.x, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_PAD)
  for (const id of ['t1', 't2', 't3', 't4', 't6']) {
    assert.equal(byId.get(id)!.zone, 'timeline', `${id} 有 startAt → 时间轴`)
  }

  // 泳道高度由子行数决定：dev rows=2 → 144；t2/t6 落在 y=134（row1）
  assert.equal(devLane.rows, 2)
  assert.equal(devLane.height, 2 * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT))
  assert.equal(byId.get('t2')!.y, FLOW_NODE_TOP + FLOW_ROW_STEP)
  assert.equal(byId.get('t6')!.y, FLOW_NODE_TOP + FLOW_ROW_STEP)
  assert.equal(byId.get('t1')!.y, FLOW_NODE_TOP)

  // x 按开始时刻单调（严格递增）：t1 10:00 < t2 10:10 < t3 10:30 < t6 10:41 < t4 10:50
  const orderedByStart = ['t1', 't2', 't3', 't6', 't4'].map((id) => byId.get(id)!)
  for (let i = 1; i < orderedByStart.length; i += 1) {
    assert.ok(
      orderedByStart[i]!.x > orderedByStart[i - 1]!.x,
      `${orderedByStart[i]!.node.id} 的开始时刻更晚 → x 必须更大：${orderedByStart[i - 1]!.x} → ${orderedByStart[i]!.x}`,
    )
  }
  assert.ok(byId.get('t5')!.x < byId.get('t1')!.x, '固定区在时间轴左侧')

  // 同一行卡片永不重叠：像素右缘 ≤ 下一个任务 x（row0: t1 532 ≤ t3 688 ≤ t4 912；row1: t2 644 ≤ t6 811.2）
  assert.ok(byId.get('t1')!.x + FLOW_NODE_WIDTH <= byId.get('t3')!.x)
  assert.ok(byId.get('t3')!.x + FLOW_NODE_WIDTH <= byId.get('t4')!.x)
  assert.ok(byId.get('t2')!.x + FLOW_NODE_WIDTH <= byId.get('t6')!.x)
})

/* ────────────────────────── 刻度 ────────────────────────── */

test('r70：刻度 2–10 个、epoch 对齐的 nice 步长、HH:mm 标签/YYYY-MM-DD HH:mm title，随跨度变化', () => {
  const pad2 = (value: number) => (value < 10 ? `0${value}` : String(value))
  const localLabel = (atMs: number) => {
    const d = new Date(atMs)
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }
  const localTitle = (atMs: number) => {
    const d = new Date(atMs)
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${localLabel(atMs)}`
  }

  const hour = flowLayoutOf(
    flowOf([nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 11, 0) })]),
  )
  const axis = hour.axis
  assert.ok(axis !== null, '有 startAt → 必有轴')
  assert.equal(axis.x, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP)
  assert.equal(axis.y, FLOW_AXIS_TOP)
  assert.equal(axis.height, FLOW_AXIS_HEIGHT)
  assert.equal(axis.from, at(10, 0))
  assert.equal(axis.to, at(11, 0))
  assert.equal(axis.stepMs, 600_000, '10:00–11:00 的最小 nice 步长 = 10m')
  assert.equal(axis.width, Math.max(320, Math.ceil(((axis.to - axis.from) / axis.stepMs) * FLOW_TICK_SPACING)))
  assert.equal(axis.width, 672)
  assert.ok(axis.ticks.length >= FLOW_TICK_TARGET_MIN && axis.ticks.length <= FLOW_TICK_TARGET_MAX)
  assert.equal(axis.ticks.length, 7, '10:00..11:00 每 10 分钟一个 → 7 个')
  assert.deepEqual(hour.ticks, axis.ticks, 'layout.ticks 是 axis.ticks 的便捷别名')
  assert.deepEqual(axis.ticks.map((tick) => tick.at), [0, 1, 2, 3, 4, 5, 6].map((k) => at(10, 0) + k * 600_000))
  assert.deepEqual(axis.ticks.map((tick) => tick.label), ['10:00', '10:10', '10:20', '10:30', '10:40', '10:50', '11:00'])
  axis.ticks.forEach((tick, index) => {
    assert.equal(tick.at % axis.stepMs, 0, `刻度必须 epoch 对齐：${tick.at} % ${axis.stepMs}`)
    assert.ok(tick.at >= axis.from && tick.at <= axis.to, '刻度必须落在时间域内')
    assert.equal(tick.label, localLabel(tick.at), 'label = 本地 HH:mm')
    assert.match(tick.label, /^\d{2}:\d{2}$/)
    assert.equal(tick.title, localTitle(tick.at), 'title = 本地 YYYY-MM-DD HH:mm')
    assert.equal(
      tick.x,
      Math.round((axis.x + ((tick.at - axis.from) / (axis.to - axis.from)) * axis.width) * 100) / 100,
      '刻度 x 与时间成正比（round2）',
    )
    const expectedAlign = index === 0 ? 'start' : index === axis.ticks.length - 1 ? 'end' : 'center'
    assert.equal(tick.align, expectedAlign, '首刻度 start、末刻度 end、其余 center')
  })

  // 短跨度：10:00–10:03 → 30s 步长（7 个），stepMs 与 1 小时档不同
  const short = flowLayoutOf(
    flowOf([nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 3) })]),
  )
  assert.equal(short.axis?.stepMs, 30_000, '3 分钟域的最小 2–10 刻度步长 = 30s')
  assert.equal(short.axis?.ticks.length, 7)
  assert.ok(short.axis!.ticks.length >= FLOW_TICK_TARGET_MIN && short.axis!.ticks.length <= FLOW_TICK_TARGET_MAX)
  for (const tick of short.axis!.ticks) assert.match(tick.label, /^\d{2}:\d{2}$/)
  assert.notEqual(short.axis?.stepMs, axis.stepMs, 'stepMs 随跨度变化')

  // 长跨度：72 小时 → 12h 档（7 个），硬上限 ≤ 10
  const longStart = at(10, 0)
  const long = flowLayoutOf(
    flowOf([
      nodeOf('t1', 'done', {
        roleId: 'dev',
        roleName: '开发',
        duration: { startAt: longStart, endAt: longStart + 72 * 3_600_000, ms: 72 * 3_600_000, text: '—', state: 'done' },
      }),
    ]),
  )
  assert.equal(long.axis?.stepMs, 43_200_000, '72 小时域的最小 2–10 刻度步长 = 12h')
  // 12h 是 epoch 对齐（UTC），本地 10:00 起 72h 内只有 6 个对齐点——与机器时区无关地只锁范围与对齐
  assert.ok(
    long.axis!.ticks.length >= FLOW_TICK_TARGET_MIN && long.axis!.ticks.length <= FLOW_TICK_TARGET_MAX,
    `刻度数应在 2–10，实际 ${long.axis!.ticks.length}`,
  )
  assert.ok(long.axis!.ticks.length <= FLOW_TICK_TARGET_MAX, '刻度数硬上限 10')
  assert.ok(long.axis!.ticks.every((tick) => tick.at % 43_200_000 === 0))
})

/* ────────────────────────── 确定性与「不读时钟」 ────────────────────────── */

test('r70：确定性（同输入两次 deepEqual、不改输入）且 running 结束取 startAt+ms 不读 now', () => {
  const flow = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 20) }),
      nodeOf('t2', 'running', {
        roleId: 'qa',
        roleName: '测试',
        duration: { startAt: at(10, 10), ms: at(10, 30) - at(10, 10), text: '—', state: 'running' },
      }),
      nodeOf('t3', 'waiting', { roleId: 'qa', roleName: '测试' }),
    ],
    [{ from: 't1', to: 't2', upstreamDone: true }],
  )
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow)
  const second = flowLayoutOf(flow)
  assert.deepEqual(first, second, '同一输入两次调用必须 deepEqual')
  assert.deepEqual(flowLayoutOf(JSON.parse(JSON.stringify(flow)) as FlowView), first, '结构化克隆也必须 deepEqual')
  assert.equal(JSON.stringify(flow), before, '布局不得改写输入')

  // running 无 endAt：时间域终点只能是 startAt + ms（10:30），不是真实 now
  assert.equal(first.axis?.from, at(10, 0))
  assert.equal(first.axis?.to, at(10, 30))
  assert.ok(first.axis!.to < Date.now(), 'r70 布局不读时钟（否则 running 的终点会落在 now）')

  // 零跨度：t1 = t0 → t1 归一化为 t0 + 60_000（§2.4），不产生 NaN
  const zeroSpan = flowLayoutOf(
    flowOf([nodeOf('t1', 'running', { roleId: 'dev', roleName: '开发', duration: { startAt: at(10, 0), ms: 0, text: '—', state: 'running' } })]),
  )
  assert.equal(zeroSpan.axis?.from, at(10, 0))
  assert.equal(zeroSpan.axis?.to, at(10, 0) + 60_000)
  assert.ok(zeroSpan.axis!.stepMs > 0)
  assert.ok(Number.isFinite(zeroSpan.width) && Number.isFinite(zeroSpan.height))
  assert.ok(Number.isFinite(zeroSpan.nodes[0]!.x) && Number.isFinite(zeroSpan.nodes[0]!.y))
})

/* ────────────────────────── 依赖边 ────────────────────────── */

test('r70：依赖边正交圆角折线；缺端点/自环跳过；自由走廊路由且路径无 NaN', () => {
  const flow = flowOf(
    [
      nodeOf('t1', 'done', { roleId: 'dev', roleName: '开发', duration: span(10, 0, 10, 20) }),
      nodeOf('t2', 'running', { roleId: 'dev', roleName: '开发', duration: span(10, 10, 10, 30) }),
      nodeOf('t3', 'running', { roleId: 'qa', roleName: '测试', duration: span(10, 15, 10, 25) }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't1', to: 't404', upstreamDone: false },
      { from: 't2', to: 't2', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow)
  const byId = byIdOf(layout)
  assert.equal(layout.edges.length, 2, '缺终点的边与自环的边都跳过')
  assert.deepEqual(layout.edges.map((edge) => edge.key), ['t1->t2', 't1->t3'], 'key 仍是 <from>-><to>，顺序 = 输入顺序')

  const sameLane = layout.edges[0]!
  assert.equal(sameLane.upstreamDone, true, 'upstreamDone 原样透传')
  const t1 = byId.get('t1')!
  const t2 = byId.get('t2')!
  assert.equal(t1.row, 0)
  assert.equal(t2.row, 1, '同泳道重叠 → t2 落在 row1')
  const rightA = t1.x + FLOW_NODE_WIDTH
  const cyA = t1.y + FLOW_NODE_HEIGHT / 2
  const cyB = t2.y + FLOW_NODE_HEIGHT / 2
  // r71 §4.5：同泳道不同子行、目标在右 → 源右出、目标左进，箭头尖端距目标左缘 8px。
  const points = pointsOf(sameLane.d)
  assert.deepEqual(points[0], { x: rightA, y: cyA }, '从上游节点右边出')
  assert.deepEqual(
    points[points.length - 1],
    { x: t2.x - FLOW_EDGE_TIP_GAP, y: cyB },
    '箭头尖端在目标卡左缘前 8px（不压卡）',
  )
  assert.match(sameLane.d, /^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ Q [\d.]+ [\d.]+ [\d.]+ [\d.]+ L /, '正交圆角：M/L + Q 收弧')
  assert.equal(sameLane.d.includes('C'), false, '不用三次贝塞尔')
  const sameCorridor = verticalXOf(sameLane.d)
  assert.ok(sameCorridor !== null, '必须有一段落竖移通道')
  assert.ok(sameCorridor < layout.width - 4, '竖移走廊在画布右边界内')
  for (const entry of layout.nodes) {
    assert.ok(
      sameCorridor <= entry.x || sameCorridor >= entry.x + FLOW_NODE_WIDTH,
      `竖移走廊 x=${sameCorridor} 不穿过节点 ${entry.node.id} 的卡片`,
    )
  }

  // 跨泳道边（t1 dev → t3 qa，t3.x ≥ rightA）：上游右出、下游左进，竖移在卡片自由空隙里。
  const cross = layout.edges[1]!
  const crossPoints = pointsOf(cross.d)
  const t3 = byId.get('t3')!
  assert.deepEqual(crossPoints[0], { x: rightA, y: cyA })
  assert.deepEqual(crossPoints[crossPoints.length - 1], {
    x: t3.x - FLOW_EDGE_TIP_GAP,
    y: t3.y + FLOW_NODE_HEIGHT / 2,
  })
  const crossCorridor = verticalXOf(cross.d)
  assert.ok(crossCorridor !== null, '跨泳道边必须有一段落竖移通道')
  for (const entry of layout.nodes) {
    assert.ok(
      crossCorridor <= entry.x || crossCorridor >= entry.x + FLOW_NODE_WIDTH,
      `跨泳道竖移走廊 x=${crossCorridor} 不穿过节点 ${entry.node.id} 的卡片`,
    )
  }

  for (const edge of layout.edges) {
    assert.equal(/NaN|Infinity/.test(edge.d), false, `${edge.key} 不得含 NaN/Infinity`)
    for (const point of pointsOf(edge.d)) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${edge.key} 坐标必须有限`)
    }
  }
})

/* ────────────────────────── 节点 cell ────────────────────────── */

test('AC-13：节点 cell 的 tN/标题/状态/第二行全部来自 flowNodeViewOf', () => {
  const node = nodeOf('t3', 'gate', {
    roleId: 'qa',
    roleName: '测试',
    title: '写门禁探针',
    duration: { text: '2 分 14 秒', state: 'done' },
  })
  const cell = flowNodeViewOf(node)
  const badge = statusBadge('gate')
  assert.equal(node.id, 't3')
  assert.match(node.id, /^t\d+$/, 'tN 编号是硬约束')
  assert.equal(cell.taskTitle, '写门禁探针')
  assert.equal(cell.statusText, badge.text)
  assert.equal(cell.tone, badge.tone)
  assert.match(cell.tokenText, /1\.23K/, 'token 走动态单位（1,230 → 1.23K）')
  assert.equal(cell.durationText, '2 分 14 秒')
  assert.equal(cell.text, `${cell.tokenText} · ${cell.durationText}`)
  // r71 ①：角色名进 title/aria 和节点 label（r11 负责节点内角色行渲染）
  assert.match(cell.title, /角色 测试/)
  assert.match(cell.label, /^t3：写门禁探针，/)
  assert.match(cell.label, /，角色 测试，/)
  assert.ok(
    cell.label.includes(`，角色 测试，${badge.text}，`),
    '角色段位于标题之后、状态之前',
  )
  assert.match(cell.label, /token 1\.23K/)
})

/* ────────────────────────── FlowCanvas 源码钩子（§6.3 新钩子清单） ────────────────────────── */

const CANVAS_SOURCE = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
const CANVAS_CODE = CANVAS_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

test('r70：FlowCanvas 渲染角色泳道（名字/×N）与固定区，不再渲染旧列头/列间箭头', () => {
  for (const hook of [
    'data-flow-lane',
    'data-flow-lane-head',
    'data-flow-lane-name',
    'data-flow-lane-count',
    'data-flow-lane-index',
    'data-flow-backlog',
    'data-flow-backlog-head',
    'data-flow-backlog-count',
  ]) {
    assert.equal(CANVAS_CODE.includes(hook), true, `缺少 §6.3 新钩子 ${hook}`)
  }
  assert.match(CANVAS_CODE, /layout\.lanes\.map/, '泳道从 lanes 派生')
  assert.match(CANVAS_CODE, /未开始 \/ 无时间记录/, '固定区头文案逐字')
  assert.match(CANVAS_CODE, /×\$\{[\w.]*count\}/, '泳道/固定区计数 ×N 用派生 count')
  // 旧列间箭头与旧列头钩子已删除（§6.3 删除清单）
  assert.equal(CANVAS_CODE.includes('layout.stageLinks'), false, '不再渲染 stageLinks')
  assert.equal(CANVAS_CODE.includes('data-flow-stage-link'), false)
  assert.equal(CANVAS_CODE.includes('data-flow-stage-arrow'), false)
  assert.equal(CANVAS_CODE.includes('stageLinks'), false, '不引用旧列间箭头字段')
  assert.equal(/data-flow-stage(?!-)/.test(CANVAS_CODE), false, '旧列头钩子 data-flow-stage 已删除')
  assert.equal(CANVAS_CODE.includes('data-flow-column'), false, '节点旧 data-flow-column 已删除')
})

test('r70：FlowCanvas 渲染时间轴与刻度（data-flow-axis / tick / tick-line），无轴时不画', () => {
  for (const hook of ['data-flow-axis', 'data-flow-tick', 'data-flow-tick-line', 'data-tick-align', 'data-tick-at']) {
    assert.equal(CANVAS_CODE.includes(hook), true, `缺少 §6.3 时间轴钩子 ${hook}`)
  }
  assert.match(CANVAS_CODE, /layout\.axis/, '轴来自派生布局')
  assert.match(CANVAS_CODE, /ticks\.map/, '刻度从 axis.ticks 派生')
  assert.match(CANVAS_CODE, /tick\.label/, '刻度文本 = tick.label（HH:mm）')
  assert.match(CANVAS_CODE, /tick\.title/, '刻度 title = tick.title（完整日期，消歧）')
  assert.match(CANVAS_CODE, /tick\.align/, 'data-tick-align 来自派生对齐')
  // r71：压缩空档带只消费 layout.axis.gaps（left 减 axis.x，宽度取 gap.width）
  assert.match(CANVAS_CODE, /data-flow-gap/, '压缩空档带钩子')
  assert.match(CANVAS_CODE, /axis\.gaps\.map/)
  assert.match(CANVAS_CODE, /data-gap-from=\{gap\.from\}/)
  assert.match(CANVAS_CODE, /data-gap-to=\{gap\.to\}/)
  assert.match(CANVAS_CODE, /data-gap-duration-ms=\{gap\.durationMs\}/)
  assert.match(CANVAS_CODE, /left: gap\.x - axis\.x/)
})

test('r71：双 marker 按上游完成态同色，8×8 不随线宽缩放，markerEnd 带状态后缀', () => {
  assert.match(CANVAS_CODE, /data-flow-arrow="done"/)
  assert.match(CANVAS_CODE, /data-flow-arrow="undone"/)
  assert.match(CANVAS_CODE, /markerUnits="userSpaceOnUse"/)
  assert.match(CANVAS_CODE, /refX="8"/)
  assert.match(CANVAS_CODE, /refY="4"/)
  assert.match(CANVAS_CODE, /markerWidth="8"/)
  assert.match(CANVAS_CODE, /markerHeight="8"/)
  assert.equal(
    CANVAS_CODE.includes("markerEnd={`url(#${markerId}-${edge.upstreamDone ? 'done' : 'undone'})`}"),
    true,
    'markerEnd 按 upstreamDone 选 done/undone',
  )
  assert.equal(CANVAS_CODE.includes('markerWidth="7"'), false, '旧 7×7 marker 已移除')
  // 有压缩空档时画布 aria-label 追加省略段数说明
  assert.match(CANVAS_CODE, /时间轴省略了 \$\{axis\.gaps\.length\} 段空白/)
})

test('AC-13：节点三行 tN + 标题 + 状态胶囊 / token·用时 / 角色名；位置用 laneIndex/zone/row', () => {
  assert.match(CANVAS_CODE, /data-flow-node-id>\{node\.id\}/)
  assert.match(CANVAS_CODE, /data-flow-node-title title=\{node\.title\}/)
  assert.match(CANVAS_CODE, /data-flow-status data-tone=\{cell\.tone\}/)
  assert.match(CANVAS_CODE, /data-flow-line="meta"/)
  assert.equal(CANVAS_CODE.includes('data-flow-node-role'), true, '节点内渲染角色名（与泳道头同源）')
  assert.match(CANVAS_CODE, /data-flow-line="role"/)
  assert.match(CANVAS_CODE, /data-flow-node-role title=\{cell\.roleText\}/)
  // 新钩子取代旧 data-flow-column：必须用派生值（laneIndex/zone/row），不能读 node.column / node.row
  assert.match(CANVAS_CODE, /data-flow-lane-index=\{String\((?:\w+\.)?laneIndex\)\}/)
  assert.match(CANVAS_CODE, /data-flow-zone=\{(?:\w+\.)?zone\}/)
  assert.match(CANVAS_CODE, /data-flow-row=\{String\((?:\w+\.)?row\)\}/)
  assert.equal(/node\.column/.test(CANVAS_CODE), false, '不信任旧 node.column')
  assert.equal(/node\.row/.test(CANVAS_CODE), false, '不信任旧 node.row')
})

test('AC-14：拖动/复位/键盘与图例沿用 r14，图例文案改为上游已完成/未完成', () => {
  assert.match(CANVAS_CODE, /requestAnimationFrame\(/)
  assert.match(CANVAS_CODE, /style\.transform = /)
  assert.match(CANVAS_CODE, /FLOW_DRAG_THRESHOLD/)
  assert.match(CANVAS_CODE, /FLOW_PAN_LIMIT/)
  assert.match(CANVAS_CODE, /FLOW_KEY_STEP/)
  assert.match(CANVAS_CODE, /data-canvas-reset/)
  assert.match(CANVAS_CODE, /data-flow-legend/)
  assert.match(CANVAS_CODE, /实线 = 上游已完成/)
  assert.match(CANVAS_CODE, /虚线 = 上游未完成/)
  // 画布/视口/任务边钩子是左栏与抽屉共用的外部契约，不能改名
  for (const hook of ['data-flow-canvas', 'data-flow-viewport', 'data-flow-edges', 'data-flow-edge=']) {
    assert.equal(CANVAS_CODE.includes(hook), true, `必须保留 ${hook}`)
  }
  assert.equal(/from '(d3|mermaid|reactflow|cytoscape)/.test(CANVAS_CODE), false, '不引图形库')
})
