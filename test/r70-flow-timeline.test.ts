/**
 * r70 · 任务流转图时间线布局（`flowLayoutOf` 纯逻辑）单测。
 *
 * 口径来源：docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md，
 * 以及 r71 修复设计 06-flow-timeline-fix-design.md（§3 行间隙/泳道顺序、§4.5 自由走廊路由、
 * §5 空白压缩、§7 取值总表）。
 * 时间夹具一律由本地 `new Date(y, m, d, h, min)` 构造，不读真实时钟、不依赖当前目录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FLOW_AXIS_HEIGHT,
  FLOW_AXIS_TOP,
  FLOW_BACKLOG_PAD,
  FLOW_BACKLOG_WIDTH,
  FLOW_EDGE_RAIL_OFFSET,
  FLOW_EDGE_SOURCE_STUB,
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
  FLOW_TIMELINE_MIN_WIDTH,
  FLOW_ZONE_GAP,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { DurationCell, FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ────────────────────────── 夹具 ────────────────────────── */

/** 2026-12-15 当天本地时刻的 epoch ms。 */
function at(hours: number, minutes = 0): number {
  return new Date(2026, 11, 15, hours, minutes).getTime()
}

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const { roleId, roleName, status = 'done', startAt, endAt, ms } = opts
  const duration: DurationCell = {
    text: '—',
    state: startAt === undefined ? 'not-started' : 'done',
    ...(startAt === undefined ? {} : { startAt }),
    ...(endAt === undefined ? {} : { endAt }),
    ...(ms === undefined ? {} : { ms }),
  }
  const node: FlowNodeView = {
    id,
    title: `任务 ${id}`,
    status,
    // 旧依赖深度字段故意写脏值：时间线布局必须忽略它。
    column: 9,
    row: 9,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
  }
  if (roleId !== undefined) node.roleId = roleId
  if (roleName !== undefined) node.roleName = roleName
  return node
}

function timed(id: string, startAt: number, endAt: number, opts: NodeOpts = {}): FlowNodeView {
  return nodeOf(id, { ...opts, startAt, endAt })
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

function entryOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const entry = layout.nodes.find((item) => item.node.id === id)
  assert.ok(entry !== undefined, `布局里必须有节点 ${id}`)
  return entry
}

/* ────────────────────────── ① 角色泳道 ────────────────────────── */

test('① 两角色两泳道、首次出现顺序 = 泳道顺序、泳道 bounds 正确；stages 兼容别名与 stageLinks=[]', () => {
  const layout = flowLayoutOf(
    flowOf([
      timed('q1', at(10, 0), at(10, 10), { roleId: 'qa', roleName: '测试' }),
      timed('d1', at(10, 5), at(10, 15), { roleId: 'dev', roleName: '开发' }),
      timed('q2', at(10, 20), at(10, 30), { roleId: 'qa', roleName: '测试' }),
    ]),
  )

  assert.equal(layout.lanes.length, 2, '两个角色 → 两条泳道')
  assert.deepEqual(
    layout.lanes.map((lane) => lane.name),
    ['测试', '开发'],
    '泳道顺序 = 首次出现顺序',
  )
  assert.deepEqual(
    layout.lanes.map((lane) => [lane.key, lane.index, lane.count, lane.roleId]),
    [
      ['qa', 0, 2, 'qa'],
      ['dev', 1, 1, 'dev'],
    ],
    'key/index/count/roleId 取首次出现',
  )
  assert.equal(layout.lanes[0]!.x, FLOW_PADDING)
  assert.equal(layout.lanes[0]!.y, FLOW_NODE_TOP)
  assert.equal(layout.lanes[0]!.rows, 1)
  assert.equal(layout.lanes[0]!.height, FLOW_NODE_HEIGHT, '1 行泳道高 = 64')
  assert.equal(
    layout.lanes[0]!.headY,
    FLOW_NODE_TOP + (FLOW_NODE_HEIGHT - FLOW_LANE_HEAD_HEIGHT) / 2,
    '泳道头在泳道内垂直居中',
  )
  assert.equal(layout.lanes[1]!.y, FLOW_NODE_TOP + FLOW_ROW_STEP, '第二条泳道在第一行 80px 之后')

  assert.deepEqual(
    layout.nodes.map((entry) => [entry.node.id, entry.column, entry.laneIndex, entry.row, entry.zone]),
    [
      ['q1', 0, 0, 0, 'timeline'],
      ['d1', 1, 1, 0, 'timeline'],
      ['q2', 0, 0, 0, 'timeline'],
    ],
    '输出保持计划序；column 是 laneIndex 的兼容别名；zone=timeline',
  )
  assert.equal(entryOf(layout, 'd1').y, layout.lanes[1]!.y, '节点 y 落在自己泳道的第 0 行')

  // FlowCanvas 暂不迁移：stages 沿用且语义 = 角色泳道；stageLinks 置 []。
  assert.deepEqual(
    layout.stages.map((stage) => [stage.key, stage.name, stage.index, stage.count, stage.laneIndex]),
    [
      ['qa', '测试', 0, 2, 0],
      ['dev', '开发', 1, 1, 1],
    ],
    'stages 兼容别名与 lanes 一一对应',
  )
  assert.deepEqual(layout.stageLinks, [])
  assert.equal(layout.stages[0]!.width, layout.width - FLOW_PADDING * 2)
  assert.equal(layout.stages[0]!.height, layout.lanes[0]!.height)
})

/* ────────────────────────── ② 同刻开始分道 ────────────────────────── */

test('② 不同角色同刻开始：x 相同、落不同泳道（laneIndex/y 不同）', () => {
  const layout = flowLayoutOf(
    flowOf([
      timed('a', at(10, 0), at(10, 10), { roleId: 'dev', roleName: '开发' }),
      timed('b', at(10, 0), at(10, 10), { roleId: 'qa', roleName: '测试' }),
    ]),
  )
  const a = entryOf(layout, 'a')
  const b = entryOf(layout, 'b')
  assert.equal(a.x, b.x, '同一开始时刻 → 同一 x')
  assert.notEqual(a.laneIndex, b.laneIndex, '不同角色分道')
  assert.deepEqual([a.laneIndex, b.laneIndex], [0, 1])
  assert.notEqual(a.y, b.y, '不同泳道的 y 不同')
  assert.deepEqual([a.row, b.row], [0, 0], '各自在泳道第 0 行')
})

/* ────────────────────────── ③ 同泳道子行堆叠 ────────────────────────── */

test('③ 同泳道重叠任务堆叠子行；时间/像素不重叠任务同行（含像素相撞必须换行的 T6）', () => {
  // 设计 §3.2 的夹具：时间域 10:00–10:55、step 10m、plotWidth 616、11.2px/分钟。
  const layout = flowLayoutOf(
    flowOf([
      timed('T1', at(10, 0), at(10, 20), { roleId: 'dev', roleName: '开发' }),
      timed('T2', at(10, 10), at(10, 30), { roleId: 'dev', roleName: '开发' }),
      timed('T3', at(10, 30), at(10, 40), { roleId: 'dev', roleName: '开发' }),
      timed('T4', at(10, 50), at(10, 55), { roleId: 'dev', roleName: '开发' }),
      nodeOf('T5', { roleId: 'dev', roleName: '开发' }),
      timed('T6', at(10, 41), at(10, 42), { roleId: 'dev', roleName: '开发' }),
    ]),
  )

  const rowOf = (id: string) => entryOf(layout, id).row
  assert.deepEqual(
    ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map(rowOf),
    [0, 1, 0, 0, 0, 1],
    'T2 与 T1 时间重叠 → row1；T3 首尾相接 → row0；T6 与 T4 时间不重叠但像素相撞 → row1',
  )
  assert.deepEqual(
    ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((id) => entryOf(layout, id).zone),
    ['timeline', 'timeline', 'timeline', 'timeline', 'backlog', 'timeline'],
    '无 startAt 的 T5 进固定区',
  )
  // 不重叠任务同一子行：y 相同（T1/T3/T4 都在 row0）。
  assert.equal(entryOf(layout, 'T1').y, entryOf(layout, 'T3').y)
  assert.equal(entryOf(layout, 'T3').y, entryOf(layout, 'T4').y)
  assert.equal(entryOf(layout, 'T2').y, entryOf(layout, 'T1').y + FLOW_ROW_STEP)
  assert.equal(entryOf(layout, 'T6').y, entryOf(layout, 'T2').y, 'T6 与 T2 共享 row1')

  // 泳道高由贪心行数决定：2 行 → 2*80-16 = 144。
  assert.equal(layout.lanes.length, 1)
  assert.equal(layout.lanes[0]!.rows, 2)
  assert.equal(layout.lanes[0]!.height, 2 * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT))
  assert.equal(layout.height, FLOW_NODE_TOP + layout.lanes[0]!.height + FLOW_PADDING)
  // 画布宽由时间域 + 固定区 + 节点宽 + padding 决定。
  assert.ok(layout.axis !== null)
  assert.equal(layout.axis.stepMs, 600_000, '55 分钟跨度 → 10 分钟 nice 间隔')
  assert.equal(layout.axis.width, FLOW_TIMELINE_MIN_WIDTH > 616 ? FLOW_TIMELINE_MIN_WIDTH : 616)
  const timeX0 = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_ZONE_GAP
  assert.equal(layout.axis.x, timeX0)
  assert.equal(layout.width, timeX0 + layout.axis.width + FLOW_NODE_WIDTH + FLOW_PADDING)
  // 相对 timeX0 的 x 缩放：T4 10:50（50/55）→ 560。
  assert.equal(entryOf(layout, 'T4').x, timeX0 + 560)
  assert.equal(entryOf(layout, 'T6').x, timeX0 + 459.2, 'x 按时间比例 round2')
})

/* ────────────────────────── ④ 固定区 ────────────────────────── */

test('④ 无 startAt 任务进未开始区，顺序 = 计划序；全部无时间时 axis=null、宽 356', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('b1', { roleId: 'dev', roleName: '开发' }),
      timed('t1', at(10, 0), at(10, 10), { roleId: 'dev', roleName: '开发' }),
      nodeOf('b2', { roleId: 'qa', roleName: '测试' }),
      nodeOf('b3', { roleId: 'dev', roleName: '开发' }),
    ]),
  )
  const backlogNodes = layout.nodes.filter((entry) => entry.zone === 'backlog')
  assert.deepEqual(
    backlogNodes.map((entry) => entry.node.id),
    ['b1', 'b2', 'b3'],
    '固定区按计划序输出',
  )
  const backlogX = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP
  const backlogY = FLOW_AXIS_TOP
  assert.deepEqual(
    backlogNodes.map((entry) => entry.x),
    [backlogX + FLOW_BACKLOG_PAD, backlogX + FLOW_BACKLOG_PAD, backlogX + FLOW_BACKLOG_PAD],
    '固定区节点 x = backlog.x + 8 = 156',
  )
  // 所在泳道内的第几个无时间任务 = row：dev 泳道 b1→row0、b3→row1；qa 泳道 b2→row0。
  assert.deepEqual(
    backlogNodes.map((entry) => [entry.node.id, entry.laneIndex, entry.row]),
    [
      ['b1', 0, 0],
      ['b2', 1, 0],
      ['b3', 0, 1],
    ],
  )
  const devLane = layout.lanes.find((lane) => lane.key === 'dev')!
  assert.equal(backlogNodes[0]!.y, devLane.y + 0 * FLOW_ROW_STEP)
  assert.equal(backlogNodes[2]!.y, devLane.y + 1 * FLOW_ROW_STEP)

  assert.ok(layout.backlog !== null)
  assert.deepEqual(
    {
      x: layout.backlog.x,
      y: layout.backlog.y,
      width: layout.backlog.width,
      height: layout.backlog.height,
      count: layout.backlog.count,
    },
    {
      x: backlogX,
      y: backlogY,
      width: FLOW_BACKLOG_WIDTH,
      height: layout.height - FLOW_AXIS_TOP,
      count: 3,
    },
    '固定区盒子 bounds/count 按 §2.6',
  )

  // 全部任务无时间：没有轴、没有网格线，只画泳道头 + 固定区盒，宽 = 172+196+12 = 380。
  const allBacklog = flowLayoutOf(flowOf([nodeOf('only', { roleId: 'dev', roleName: '开发' })]))
  assert.equal(allBacklog.axis, null)
  assert.deepEqual(allBacklog.ticks, [])
  assert.ok(allBacklog.backlog !== null)
  assert.equal(
    allBacklog.width,
    FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_WIDTH + FLOW_PADDING,
  )
  assert.equal(allBacklog.width, 380)
  assert.equal(allBacklog.height, FLOW_NODE_TOP + FLOW_NODE_HEIGHT + FLOW_PADDING)
  assert.equal(allBacklog.height, 130)
})

/* ────────────────────────── ⑤ 刻度 ────────────────────────── */

test('⑤ 刻度数 2–10、标签 HH:mm、epoch 对齐、首尾对齐且随跨度变化', () => {
  const hour = flowLayoutOf(
    flowOf([timed('a', at(10, 0), at(11, 0), { roleId: 'dev', roleName: '开发' })]),
  ).axis!
  const long = flowLayoutOf(
    flowOf([timed('a', at(10, 0), at(15, 0), { roleId: 'dev', roleName: '开发' })]),
  ).axis!

  for (const axis of [hour, long]) {
    assert.ok(
      axis.ticks.length >= 2 && axis.ticks.length <= 10,
      `刻度数应在 2–10，实际 ${axis.ticks.length}`,
    )
    assert.equal(axis.height, FLOW_AXIS_HEIGHT)
    assert.equal(axis.y, FLOW_AXIS_TOP)
    for (const tick of axis.ticks) {
      assert.match(tick.label, /^\d{2}:\d{2}$/, `标签必须是 HH:mm，实际 ${tick.label}`)
      assert.equal(tick.at % axis.stepMs, 0, '刻度必须落在 nice 步长的 epoch 整数倍上')
      const date = new Date(tick.at)
      const expected = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      assert.equal(tick.label, expected, '标签 = 该时刻本地 HH:mm')
      assert.match(tick.title, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'title 带完整日期供跨天消歧')
      assert.ok(tick.x >= axis.x && tick.x <= axis.x + axis.width, '刻度 x 落在绘图区内')
      assert.ok(Number.isFinite(tick.x))
    }
    assert.equal(axis.ticks[0]!.align, 'start', '首刻度左对齐')
    assert.equal(axis.ticks[axis.ticks.length - 1]!.align, 'end', '末刻度右对齐')
    for (const tick of axis.ticks.slice(1, -1)) assert.equal(tick.align, 'center')
    assert.equal(axis.ticks[0]!.x, axis.x)
    assert.equal(axis.ticks[axis.ticks.length - 1]!.x, axis.x + axis.width)
    const expectedWidth = Math.max(
      FLOW_TIMELINE_MIN_WIDTH,
      Math.ceil(((axis.to - axis.from) / axis.stepMs) * FLOW_TICK_SPACING),
    )
    assert.equal(axis.width, expectedWidth, 'plotWidth = max(320, ceil(span/step*112))')
    assert.equal(axis.from, at(10, 0))
  }
  // 不同跨度 → 刻度密度/标签随跨度变化（1 小时 vs 5 小时）。
  assert.ok(long.ticks.length !== hour.ticks.length || long.stepMs !== hour.stepMs)
  assert.notDeepEqual(
    long.ticks.map((tick) => tick.label),
    hour.ticks.map((tick) => tick.label),
  )
  assert.equal(hour.to, at(11, 0))
  assert.equal(long.to, at(15, 0), 'span 由输入任务结束时刻决定')
  assert.equal(long.from, at(10, 0))
  assert.ok(long.ticks.length >= 2 && long.ticks.length <= 10)
})

/* ────────────────────────── ⑥ 确定性 ────────────────────────── */

test('⑥ 确定性：同一输入两次调用 deepEqual；泳道/子行/边路径只依赖输入顺序', () => {
  const nodes = [
    timed('n1', at(10, 0), at(10, 20), { roleId: 'dev', roleName: '开发' }),
    timed('n2', at(10, 10), at(10, 30), { roleId: 'qa', roleName: '测试' }),
    timed('n3', at(10, 15), at(10, 20), { roleId: 'dev', roleName: '开发' }),
    nodeOf('n4', { roleId: 'qa', roleName: '测试' }),
    timed('n5', at(10, 40), at(10, 50), { roleId: 'dev', roleName: '开发' }),
  ]
  const edges: FlowEdgeView[] = [
    { from: 'n1', to: 'n5', upstreamDone: true },
    { from: 'n2', to: 'n3', upstreamDone: false },
    { from: 'n5', to: 'n1', upstreamDone: true },
    { from: 'n1', to: 'missing', upstreamDone: false },
    { from: 'n1', to: 'n1', upstreamDone: false },
  ]
  const flow = flowOf(
    nodes.map((node) => ({ ...node })),
    edges.map((edge) => ({ ...edge })),
  )
  const first = flowLayoutOf(flow)
  const second = flowLayoutOf(flow)
  assert.deepEqual(first, second, '两次调用必须 deepEqual 完全一致')
  assert.equal(JSON.stringify(first), JSON.stringify(second), '序列化也一致')
  assert.ok(Number.isFinite(first.width) && Number.isFinite(first.height))
  for (const node of first.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), '所有节点坐标有限')
  }
})

/* ────────────────────────── ⑦ 空计划 / 单节点 ────────────────────────── */

test('⑦ 空计划合法（24×24、无泳道/轴/固定区/边）；单节点宽高有限且符合公式', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 })
  assert.deepEqual(
    {
      width: empty.width,
      height: empty.height,
      nodes: empty.nodes,
      edges: empty.edges,
      lanes: empty.lanes,
      stages: empty.stages,
      stageLinks: empty.stageLinks,
      axis: empty.axis,
      backlog: empty.backlog,
      ticks: empty.ticks,
    },
    {
      width: 24,
      height: 24,
      nodes: [],
      edges: [],
      lanes: [],
      stages: [],
      stageLinks: [],
      axis: null,
      backlog: null,
      ticks: [],
    },
  )

  // 单节点、无时间：1 泳道 1 行，只有固定区 → 380 × 130。
  const soloBacklog = flowLayoutOf(flowOf([nodeOf('solo', { roleId: 'dev', roleName: '开发' })]))
  assert.equal(soloBacklog.width, 380)
  assert.equal(soloBacklog.height, 130)
  assert.equal(soloBacklog.axis, null)
  assert.ok(soloBacklog.backlog !== null)
  for (const value of [
    soloBacklog.width,
    soloBacklog.height,
    soloBacklog.lanes[0]!.x,
    soloBacklog.lanes[0]!.y,
    soloBacklog.lanes[0]!.height,
    soloBacklog.lanes[0]!.headY,
    soloBacklog.nodes[0]!.x,
    soloBacklog.nodes[0]!.y,
  ]) {
    assert.ok(Number.isFinite(value) && value > 0, `单节点布局值必须有限为正，实际 ${value}`)
  }
  assert.equal(
    soloBacklog.nodes[0]!.x,
    FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + FLOW_BACKLOG_PAD,
  )
  assert.equal(soloBacklog.nodes[0]!.y, FLOW_NODE_TOP)

  // 单节点、零时长（start == end）→ 时间域视作 1 分钟；仍产出轴与刻度，宽高有限。
  const soloTimed = flowLayoutOf(
    flowOf([timed('solo-t', at(10, 0), at(10, 0), { roleId: 'dev', roleName: '开发' })]),
  )
  assert.ok(soloTimed.axis !== null)
  assert.equal(soloTimed.axis.from, at(10, 0))
  assert.equal(soloTimed.axis.to, at(10, 0) + 60_000, '零跨度归一为 1 分钟')
  assert.equal(soloTimed.backlog, null)
  assert.equal(soloTimed.height, FLOW_NODE_TOP + FLOW_NODE_HEIGHT + FLOW_PADDING)
  assert.equal(soloTimed.width, soloTimed.axis.x + soloTimed.axis.width + FLOW_NODE_WIDTH + FLOW_PADDING)
  assert.ok(soloTimed.axis.ticks.length >= 2 && soloTimed.axis.ticks.length <= 10)
  assert.ok(Number.isFinite(soloTimed.width) && soloTimed.width > 0)
  assert.ok(Number.isFinite(soloTimed.height) && soloTimed.height > 0)
})

/* ────────────────────────── ⑧ 依赖边 ────────────────────────── */

test('⑧ 依赖边 d 为合法正交圆角 path（无 NaN/undefined/Infinity、形如 M…L…），环/缺端点/自环安全', () => {
  // 时间域 10:00–10:30，step 5m → plotWidth 672，timeX0 148（无固定区）。
  const layout = flowLayoutOf(
    flowOf(
      [
        timed('a', at(10, 0), at(10, 10), { roleId: 'dev', roleName: '开发' }),
        timed('b', at(10, 20), at(10, 30), { roleId: 'dev', roleName: '开发' }),
        timed('c', at(10, 5), at(10, 15), { roleId: 'dev', roleName: '开发' }),
        timed('e', at(10, 1), at(10, 5), { roleId: 'qa', roleName: '测试' }),
        timed('d', at(10, 11), at(10, 15), { roleId: 'qa', roleName: '测试' }),
      ],
      [
        { from: 'a', to: 'b', upstreamDone: true }, // 同泳道同行、b 在右 → 直线
        { from: 'a', to: 'c', upstreamDone: false }, // 同泳道不同子行 → 右侧回绕
        { from: 'a', to: 'e', upstreamDone: true }, // 跨泳道、b.x>=a.x 但间距 <20 → 绕 e 右侧 lane
        { from: 'd', to: 'a', upstreamDone: false }, // 跨泳道、下游在左且间距够 → 从 d 左侧出、进 a 右侧
        { from: 'd', to: 'b', upstreamDone: true }, // 环的另一方向：跨泳道、下游在右
        { from: 'a', to: 'ghost', upstreamDone: false }, // 缺端点 → 跳过
        { from: 'a', to: 'a', upstreamDone: false }, // 自环 → 跳过
      ],
    ),
  )
  // 夹具自检：同泳道 a 在 row0，c 重叠落 row1；qa 两任务同行。
  assert.deepEqual(
    ['a', 'b', 'c', 'e', 'd'].map((id) => [entryOf(layout, id).laneIndex, entryOf(layout, id).row]),
    [
      [0, 0],
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 0],
    ],
  )

  assert.deepEqual(
    layout.edges.map((edge) => edge.key),
    ['a->b', 'a->c', 'a->e', 'd->a', 'd->b'],
    '缺端点与自环不产出边；环两个方向各自独立成边',
  )
  assert.deepEqual(
    layout.edges.map((edge) => edge.upstreamDone),
    [true, false, true, false, true],
    'upstreamDone 原样透传',
  )
  for (const edge of layout.edges) {
    assert.equal(typeof edge.d, 'string')
    assert.equal(/NaN|undefined|Infinity/.test(edge.d), false, `${edge.key} 的 d 不得含 NaN/undefined/Infinity`)
    assert.match(edge.d, /^M [-\d.]+ [-\d.]+ L /, `${edge.key} 的 d 形如 M…L…`)
    assert.ok(edge.d.length > 0)
  }

  // r71 §4.5：a → b 目标在右（b.x >= a.x+180）→ 右出、左进、箭头尖端距目标卡 8px。
  const a = entryOf(layout, 'a')
  const b = entryOf(layout, 'b')
  const ab = layout.edges.find((edge) => edge.key === 'a->b')!
  const cyA = a.y + FLOW_NODE_HEIGHT / 2
  const cyB = b.y + FLOW_NODE_HEIGHT / 2
  assert.ok(ab.d.startsWith(`M ${a.x + FLOW_NODE_WIDTH} ${cyA} L `), '从上游右边出口出发')
  assert.ok(ab.d.startsWith(`M ${a.x + FLOW_NODE_WIDTH} ${cyA} L ${a.x + FLOW_NODE_WIDTH + 4} ${cyA} Q `), '源 stub 8px（首拐角半径 8 前留 4px 直线）')
  assert.ok(ab.d.endsWith(`L ${b.x - FLOW_EDGE_TIP_GAP} ${cyB}`), '箭头尖端在目标卡左缘前 8px，不压卡')
  assert.ok(ab.d.includes(`Q ${b.x - 24 + 4} `) || ab.d.includes(` ${b.x - 24} `), '目标 stub 竖直到 (b.x-24, cyB)')
  assert.ok(ab.d.includes(` ${a.y + FLOW_EDGE_RAIL_OFFSET} `), '横向轨在节点顶 +72')
  assert.ok(ab.d.includes(' Q '), '折线拐角使用圆角 Q')

  // 同泳道不同子行（a 在 row0、c 在 row1）：水平重叠 → 右出右进，经自由走廊竖移。
  const c = entryOf(layout, 'c')
  const ac = layout.edges.find((edge) => edge.key === 'a->c')!
  assert.ok(ac.d.startsWith(`M ${a.x + FLOW_NODE_WIDTH} ${cyA} L `), '右出')
  assert.ok(ac.d.startsWith(`M ${a.x + FLOW_NODE_WIDTH} ${cyA} L ${a.x + FLOW_NODE_WIDTH + FLOW_EDGE_SOURCE_STUB - 4} ${cyA} Q `))
  assert.ok(
    ac.d.endsWith(`L ${c.x + FLOW_NODE_WIDTH + FLOW_EDGE_TIP_GAP} ${c.y + FLOW_NODE_HEIGHT / 2}`),
    '目标在左重叠 → 从其右侧进，箭头尖端距右缘 8px',
  )
  assert.ok(ac.d.includes(' Q '), '竖移拐角使用圆角 Q')
  // 路由竖移走廊必须落在该布局的卡片自由空隙候选里（这里取最右自由空隙中点）。
  const acPoints = ac.d.match(/[-\d.]+/g)!.map(Number)
  const acXs = acPoints.filter((_, index) => index % 2 === 0)
  const corridorX = Math.max(...acXs)
  assert.ok(corridorX < layout.width - 4, '走廊在画布右边界内')
  for (const entry of layout.nodes) {
    assert.ok(
      corridorX <= entry.x || corridorX >= entry.x + FLOW_NODE_WIDTH,
      `竖移走廊 x=${corridorX} 不穿过节点 ${entry.node.id} 的卡片`,
    )
  }

  // 环 A↔B 各自有非空合法路径，互不覆盖/不递归。
  assert.ok(layout.edges.some((edge) => edge.key === 'd->a'))
  assert.ok(layout.edges.some((edge) => edge.key === 'a->d') === false, '未声明的边不凭空产生')

  // 非有限端点坐标（脏数据）安全跳过：不产生 NaN path。
  const dirty = flowLayoutOf(
    flowOf(
      [
        nodeOf('x', { roleId: 'dev', roleName: '开发', startAt: Number.NaN, endAt: Number.NaN }),
        timed('y', at(10, 0), at(10, 5), { roleId: 'qa', roleName: '测试' }),
      ],
      [{ from: 'x', to: 'y', upstreamDone: true }],
    ),
  )
  assert.equal(dirty.nodes[0]!.zone, 'backlog', 'NaN startAt 视作无时间（可用开始时刻必须有限）')
  assert.equal(dirty.edges.length, 1, '端点坐标均为有限值，脏时间不阻止合法跨泳道边')
  for (const edge of dirty.edges) assert.equal(/NaN|undefined|Infinity/.test(edge.d), false)
})

/* ────────────────────────── ⑨ 兜底角色 ────────────────────────── */

test('⑨ roleId 缺失时按 roleName 回退；两者都缺 → FLOW_ROLE_FALLBACK 单泳道；空白名回落 roleId', () => {
  const legacy = flowLayoutOf(
    flowOf([
      nodeOf('old', { roleName: '测试' }),
      nodeOf('bare'),
    ]),
  )
  assert.deepEqual(
    legacy.lanes.map((lane) => [lane.key, lane.name, lane.roleId]),
    [
      ['测试', '测试', undefined],
      [FLOW_ROLE_FALLBACK, FLOW_ROLE_FALLBACK, undefined],
    ],
    'roleId 缺失：有 roleName 用 roleName，否则落兜底',
  )
  assert.equal('roleId' in legacy.lanes[1]!, false, '缺省 roleId 不写 undefined 属性')

  const bare = flowLayoutOf(flowOf([nodeOf('bare')]))
  assert.equal(bare.lanes.length, 1)
  assert.equal(bare.lanes[0]!.key, FLOW_ROLE_FALLBACK)
  assert.equal(bare.lanes[0]!.name, FLOW_ROLE_FALLBACK)

  const blankName = flowLayoutOf(flowOf([nodeOf('x', { roleId: 'dev', roleName: '   ' })]))
  assert.equal(blankName.lanes.length, 1)
  assert.equal(blankName.lanes[0]!.name, 'dev', '名字全空白 → 回落 roleId')
  assert.equal(blankName.lanes[0]!.roleId, 'dev')
})

/* ────────────────────────── ⑩ 泳道不合并 ────────────────────────── */

test('⑩ key 以 roleId 为准：同名不同 roleId 不并道；同 roleId 不同 roleName 归同一条泳道（设计 §2.3）', () => {
  // 同名（roleName 相同）但 roleId 不同 → 两条泳道，绝不按名字合并。
  const sameName = flowLayoutOf(
    flowOf([
      timed('a', at(10, 0), at(10, 5), { roleId: 'dev-a', roleName: '同名' }),
      timed('b', at(10, 20), at(10, 25), { roleId: 'dev-b', roleName: '同名' }),
    ]),
  )
  assert.equal(sameName.lanes.length, 2, '不同 roleId 不并道（即使 roleName 相同）')
  assert.deepEqual(
    sameName.lanes.map((lane) => [lane.roleId, lane.name]),
    [
      ['dev-a', '同名'],
      ['dev-b', '同名'],
    ],
  )
  assert.deepEqual(
    sameName.nodes.map((entry) => entry.laneIndex),
    [0, 1],
  )

  // key = roleId ?? roleName ?? fallback：同 roleId 的节点归同一条泳道，展示名取首节点。
  const sameId = flowLayoutOf(
    flowOf([
      timed('a', at(10, 0), at(10, 5), { roleId: 'dev', roleName: '开发' }),
      timed('b', at(10, 20), at(10, 25), { roleId: 'dev', roleName: '开发（旧名）' }),
    ]),
  )
  assert.equal(sameId.lanes.length, 1, '同 roleId 归同一条泳道（key 先取 roleId）')
  assert.equal(sameId.lanes[0]!.name, '开发', '泳道名取首节点 roleName')
  assert.equal(sameId.lanes[0]!.count, 2)
  assert.deepEqual(
    sameId.nodes.map((entry) => entry.laneIndex),
    [0, 0],
  )
})
