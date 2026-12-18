/**
 * r70 · 原时间线布局测试 —— 新形态（r75 竖向阶段流程）下的保留项。
 *
 * 横向时间轴（刻度/未开始区/同泳道子行/空白压缩/任务级依赖路径）已被
 * docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md 取代。
 * 旧断言逐条去向：
 * ①② 两泳道/同刻落不同泳道 → r75 阶段 = 角色分组（首次出现顺序），同刻不决定分组，只决定阶段内顺序；
 * ③ 同泳道重叠堆叠 → 删除时间重叠概念：阶段内为 row-major 网格，不再有像素碰撞换行；
 * ④ 无 startAt 进未开始区 / axis=null → 无时间任务排在阶段内末尾（保持计划序），不再有「未开始区」；
 * ⑤ 刻度 2–10 / HH:mm → 删除（无时间轴）；
 * ⑥ 确定性 → 保留并按新布局复测；
 * ⑦ 空计划 → 保留：width=归一化 W、height=0、无阶段/连接线；单节点几何有限；
 * ⑧ 依赖边正交 path → 删除任务级路径：改为「依赖只进 upstream/upstreamPending 计数，流程图只画阶段连接线」；
 * ⑨⑩ 角色名回退 / key 以 roleId 为准 → 保留并按新阶段分组复测。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import * as viewmodel from '../src/client/viewmodel.ts'
import {
  FLOW_CARD_GAP,
  FLOW_CARD_HEIGHT,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_LANE_GAP,
  FLOW_LANE_ROW_GAP,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
  flowRoleNameOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

function at(day: number, hours: number, minutes = 0): number {
  // 本地时间，精确到分；固定基准日避免依赖「今天」。
  return new Date(2026, 10, 10 + day, hours, minutes).getTime()
}

/** column/row 故意填垃圾值：新布局只看 role/startAt/计划序。 */
function nodeOf(id: string, startAt: number | null | undefined, extra: Partial<FlowNodeView> = {}): FlowNodeView {
  const duration =
    startAt === null || startAt === undefined
      ? { text: '—', state: 'not-started' as const }
      : { text: '10 分钟', state: 'done' as const, startAt, endAt: startAt + 600_000 }
  return {
    id,
    title: `任务 ${id}`,
    status: 'pending',
    roleId: 'dev',
    roleName: '开发',
    column: 77,
    row: 88,
    usage: { source: 'provider', text: '1.00K', tokens: { total: 1000 } },
    duration,
    ...extra,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

/* ─────────────────── ①② r81 并行流转链路（泳道） ─────────────────── */

test('r70①②（r81）：无依赖边按角色分泳道（计划序首现定列序）；同角色同链按时间排；多条泳道并排', () => {
  const flow = flowOf([
    nodeOf('a1', at(0, 9), { roleId: 'pm', roleName: '产品经理' }),
    nodeOf('b1', at(0, 9), { roleId: 'dev', roleName: '开发' }),
    nodeOf('a2', at(0, 11), { roleId: 'pm', roleName: '产品经理' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  // 无依赖边 → 退化按角色分泳道：pm 在前（计划首现）、dev 在后；同角色 a1/a2 同一条泳道。
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev'])
  assert.deepEqual(layout.stages.map((s) => s.name), ['产品经理', '开发'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1])
  assert.equal(layout.width, 24 + 2 * 240 + 28)
  const pm = layout.stages[0]!
  const dev = layout.stages[1]!
  assert.deepEqual(pm.nodes.map((c) => c.node.id), ['a1', 'a2'])
  assert.deepEqual(dev.nodes.map((c) => c.node.id), ['b1'])
  // 泳道并排顶对齐、水平间距 28；无依赖边 → 无任务级连线。
  assert.equal(dev.y, pm.y)
  assert.equal(dev.x, pm.x + pm.width + FLOW_LANE_GAP)
  assert.equal(pm.height, 36 + 8 + 2 * 56 + 28)
  assert.deepEqual(layout.stageLinks, [])
  // 同角色（a2 提前到 9:05 与 a1 重叠）仍同一条泳道（无依赖边不拆链），链内按时间排序。
  const merged = flowLayoutOf(flowOf([
    nodeOf('a1', at(0, 9), { roleId: 'pm', roleName: '产品经理' }),
    nodeOf('b1', at(0, 9), { roleId: 'dev', roleName: '开发' }),
    nodeOf('a2', at(0, 9, 5), { roleId: 'pm', roleName: '产品经理' }),
  ]), 296)
  assert.deepEqual(merged.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev'])
  assert.deepEqual(merged.stages.map((s) => s.count), [2, 1])
  assert.deepEqual(merged.stageLinks, [])
})

test('r70③④：同/异开始时间都由阶段内网格 row-major 排；无时间任务排末尾保持计划序（无未开始区）', () => {
  const flow = flowOf([
    nodeOf('n1', null),
    nodeOf('n2', at(0, 10)),
    nodeOf('n3', null),
    nodeOf('n4', at(0, 9)),
    nodeOf('n5', at(0, 9)),
  ])
  for (const width of [296, 510, 760]) {
    const layout = flowLayoutOf(flow, width)
    // r81：无依赖边 → 同角色 dev 全部落一条泳道：已计时按时间升序（n4/n5 同刻按计划序、n2），无时间排尾（n1,n3）。
    assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:dev'], `w=${width}`)
    assert.deepEqual(layout.stages.map((s) => s.count), [5], `w=${width}`)
    assert.deepEqual(layout.nodes.map((c) => c.node.id), ['n4', 'n5', 'n2', 'n1', 'n3'], `w=${width}`)
    // 每个阶段块内网格 row-major：下标 = row * cols + col，最后一行左对齐。
    for (const stage of layout.stages) {
      stage.nodes.forEach((card, i) => {
        assert.equal(card.row, Math.floor(i / stage.cols))
        assert.equal(card.col, i % stage.cols)
      })
      assert.equal(stage.rows, Math.ceil(stage.nodes.length / stage.cols))
      assert.equal(stage.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + stage.rows * FLOW_CARD_HEIGHT + (stage.rows - 1) * FLOW_LANE_ROW_GAP)
    }
    // 没有「未开始区 / 时间轴」：布局对象对新旧消费方只保留 stages/nodes/stageLinks。
    assert.deepEqual(Object.keys(layout).sort(), ['height', 'nodes', 'stageLinks', 'stages', 'width'])
  }
})

test('r70⑤：无时间轴、刻度、空档压缩——旧常量与旧字段不再导出/存在', () => {
  const removedExports = [
    'FLOW_TICK_SPACING', 'FLOW_TICK_TARGET_MIN', 'FLOW_TICK_TARGET_MAX', 'FLOW_TICK_STEPS_MS',
    'FLOW_AXIS_HEIGHT', 'FLOW_AXIS_TOP', 'FLOW_BACKLOG_WIDTH', 'FLOW_BACKLOG_PAD', 'FLOW_ZONE_GAP',
    'FLOW_LANE_HEAD_WIDTH', 'FLOW_LANE_HEAD_HEIGHT', 'FLOW_ROW_STEP', 'FLOW_NODE_WIDTH', 'FLOW_NODE_TOP',
    'FLOW_NODE_HEIGHT', 'FLOW_EDGE_TIP_GAP', 'FLOW_GAP_WIDTH',
  ]
  for (const name of removedExports) {
    assert.ok(!(name in viewmodel), `viewmodel 仍导出已删除常量 ${name}`)
  }
  const source = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')
  for (const symbol of ['flowXOfTime', 'FLOW_TICK_STEPS_MS', 'FLOW_GAP_WIDTH', 'FlowAxisView', 'FlowLaneView', 'FlowBacklogView', 'FlowTickView', 'FlowGapView']) {
    assert.ok(!source.includes(symbol), `viewmodel 仍残留旧符号 ${symbol}`)
  }
  const layout = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9))]), 296)
  for (const field of ['axis', 'ticks', 'gaps', 'backlog', 'lanes', 'edges']) {
    assert.equal(field in layout, false, `FlowLayout 不应再有 ${field}`)
  }
  // r81：时间只影响泳道内排序，不产生时间轴/空档拉伸；无依赖边时同角色两任务永远同一条泳道，间隔大小不改变几何。
  const geomOf = (layout: ReturnType<typeof flowLayoutOf>) => ({
    width: layout.width,
    height: layout.height,
    stages: layout.stages.map((s) => [s.key, s.x, s.y, s.width, s.height]),
    nodes: layout.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height, c.row, c.col]),
    links: layout.stageLinks,
  })
  const near = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9)), nodeOf('t2', at(0, 9, 1))]), 296)
  const far = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9)), nodeOf('t2', at(30, 9))]), 296)
  assert.equal(near.stages.length, 1, '无依赖边 → 同角色一条泳道（两卡）')
  assert.equal(near.stageLinks.length, 0)
  assert.equal(far.stages.length, 1, '相隔 30 天仍同角色同泳道（不按时间拆链）')
  assert.equal(far.stageLinks.length, 0)
  assert.deepEqual(geomOf(far), geomOf(near), '时间跨度不影响任何几何')
  // 不画时间轴、不压/不拉空档：间隔 30 天与 300 天的两任务几何完全一致。
  const far300 = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9)), nodeOf('t2', at(300, 9))]), 296)
  assert.deepEqual(geomOf(far300), geomOf(far))
  assert.deepEqual(Object.keys(far).sort(), Object.keys(near).sort())
  // 长任务时长（12 小时）不改变任何几何。
  const longTask = nodeOf('t1', at(0, 9), {
    duration: { text: '12 小时', state: 'done', startAt: at(0, 9), endAt: at(0, 21) },
  })
  assert.deepEqual(geomOf(flowLayoutOf(flowOf([longTask]), 296)), geomOf(flowLayoutOf(flowOf([nodeOf('t1', at(0, 9))]), 296)))
})

test('r70⑥：确定性——同输入两次 deepEqual；无依赖边按角色分泳道，有依赖边由依赖关系决定链路', () => {
  const nodes = [
    nodeOf('t1', at(0, 9), { roleId: 'pm', roleName: '产品经理' }),
    nodeOf('t2', at(0, 10), { roleId: 'dev', roleName: '开发' }),
    nodeOf('t3', at(0, 9), { roleId: 'dev', roleName: '开发' }),
    nodeOf('t4', undefined, { roleId: 'qa', roleName: 'QA 测试工程师' }),
  ]
  const withoutEdges = flowLayoutOf(flowOf(nodes), 320)
  const withEdges = flowLayoutOf(
    flowOf(nodes, [{ from: 't4', to: 't1', upstreamDone: false }, { from: 't2', to: 't3', upstreamDone: true }]),
    320,
  )
  assert.deepEqual(flowLayoutOf(flowOf(nodes), 320), withoutEdges, '同一输入两次结果相同')
  // r81：无依赖边 → 按角色分泳道（计划首现序 pm/dev/qa），dev 泳道内 t3@9:00 在 t2@10:00 前。
  assert.deepEqual(withoutEdges.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev', 'lane:2:qa'])
  assert.deepEqual(withoutEdges.stages[1]!.nodes.map((c) => c.node.id), ['t3', 't2'])
  assert.deepEqual(withoutEdges.stageLinks, [])
  // r82 有依赖边也不再拆列：仍是 pm/dev/qa 三角色列；边只决定连线与箭头，列内顺序只由时间/计划序决定。
  assert.deepEqual(withEdges.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev', 'lane:2:qa'])
  assert.deepEqual(withEdges.stages.map((s) => s.nodes.map((c) => c.node.id)), [['t1'], ['t3', 't2'], ['t4']])
  assert.deepEqual(withEdges.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex, l.upstreamDone]), [
    ['t4->t1', 'cross', 2, 0, false],
    ['t2->t3', 'same', 1, 1, true],
  ])
  // 同开始时刻 → 按计划序稳定；换计划序 → 同一角色块内显示序随之变化。
  const tie = flowOf([
    nodeOf('x1', at(0, 9), { roleId: 'dev' }),
    nodeOf('x2', at(0, 9), { roleId: 'dev' }),
  ])
  assert.deepEqual(flowLayoutOf(tie, 320).stages[0]!.nodes.map((c) => c.node.id), ['x1', 'x2'])
  const tieSwapped = flowOf([tie.nodes[1]!, tie.nodes[0]!])
  assert.deepEqual(flowLayoutOf(tieSwapped, 320).stages[0]!.nodes.map((c) => c.node.id), ['x2', 'x1'])
})

test('r70⑦：空计划合法；单节点几何有限且符合公式', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
  // 非有限宽度回退最小宽，不抛异常。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
    assert.equal(flowLayoutOf(flowOf([]), bad).width, FLOW_MIN_WIDTH)
  }
  const layout = flowLayoutOf(flowOf([nodeOf('only', at(0, 9))]), 320)
  assert.equal(layout.width, 320)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.nodes.length, 1)
  assert.deepEqual(layout.stageLinks, [])
  const stage = layout.stages[0]!
  const card = layout.nodes[0]!
  // 单阶段：x=12, y=12, width=W−24, head=36, gap=8, card height=56。
  assert.equal(stage.x, FLOW_PADDING)
  assert.equal(stage.y, FLOW_PADDING)
  assert.equal(stage.width, 320 - FLOW_PADDING * 2)
  assert.equal(stage.headWidth, stage.width)
  assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
  assert.equal(stage.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + FLOW_CARD_HEIGHT)
  assert.equal(card.width, stage.width - 0)
  assert.equal(card.x, FLOW_PADDING)
  assert.equal(card.y, FLOW_PADDING + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP)
  assert.equal(layout.height, FLOW_PADDING + stage.height + FLOW_PADDING)
  for (const value of [card.x, card.y, card.width, card.height, stage.x, stage.y, stage.width, stage.height, layout.height]) {
    assert.ok(Number.isFinite(value))
  }
  // r82：单列恒定，宽度不再换行多列——三张同角色卡同 x、上下间距 84、卡宽 = 内容宽。
  const wide = flowLayoutOf(flowOf([nodeOf('a', null), nodeOf('b', null), nodeOf('c', null)]), 760)
  const ws = wide.stages[0]!
  assert.equal(ws.cols, 1)
  assert.deepEqual(ws.nodes.map((c) => c.node.id), ['a', 'b', 'c'])
  assert.equal(ws.nodes[0]!.width, 760 - FLOW_PADDING * 2)
  for (let i = 1; i < ws.nodes.length; i += 1) {
    assert.equal(ws.nodes[i]!.x, ws.nodes[i - 1]!.x)
    assert.equal(ws.nodes[i]!.y - ws.nodes[i - 1]!.y, 84)
  }
})

test('r70⑧（r81）：依赖边每条画一条任务级连线；自环/缺失端点忽略；同链直连上下卡边', () => {
  const flow = flowOf(
    [
      nodeOf('t1', at(0, 9), { roleId: 'pm', roleName: '产品经理', status: 'done' }),
      nodeOf('t2', at(0, 10), { roleId: 'dev', roleName: '开发', status: 'running' }),
      nodeOf('t3', at(0, 11), { roleId: 'qa', roleName: 'QA 测试工程师' }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't2', to: 't3', upstreamDone: false },
      { from: 't3', to: 't3', upstreamDone: false },
      { from: 'ghost', to: 't3', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  // r82：有效边 t1→t2、t2→t3 各一条；三卡分属 pm/dev/qa 三列，两条连线都是跨列走廊。
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:pm', 'lane:1:dev', 'lane:2:qa'])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['t1', 't2', 't3'])
  layout.stageLinks.forEach((link, i) => {
    assert.equal(link.kind, 'cross')
    assert.equal(link.fromIndex, i)
    assert.equal(link.toIndex, i + 1)
    assert.equal(typeof link.d, 'string')
    assert.ok(!/NaN|Infinity|undefined/.test(link.d))
    assert.match(link.d, /^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? H -?\d+(?:\.\d+)? V -?\d+(?:\.\d+)? H -?\d+(?:\.\d+)?$/)
  })
  // W=296 放不下 3 列 240：x=[12,280,548]、卡宽 240；两卡同一行 y=56 → 水平走廊折线。
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromTask, l.toTask, l.d]), [
    ['t1', 't2', 'M 252 84 H 266 V 84 H 280'],
    ['t2', 't3', 'M 520 84 H 534 V 84 H 548'],
  ])
  const byId = new Map(layout.nodes.map((c) => [c.node.id, c]))
  assert.deepEqual(byId.get('t2')!.upstream, ['t1'])
  assert.equal(byId.get('t2')!.upstreamPending, 0)
  assert.deepEqual(byId.get('t3')!.upstream, ['t2'], '自环/缺端点不进上游')
  assert.equal(byId.get('t3')!.upstreamPending, 1)
  // 没有任何嵌套 tasks 级 edges 字段。
  assert.equal(layout.nodes.some((c) => 'edges' in c), false)
})

test('r70⑨：角色名回退链 roleName → roleId → FLOW_ROLE_FALLBACK；角色列名取列内首卡首现角色名', () => {
  assert.equal(flowRoleNameOf({ roleId: 'dev', roleName: '开发工程师' }), '开发工程师')
  assert.equal(flowRoleNameOf({ roleId: 'dev', roleName: '   ' }), 'dev')
  assert.equal(flowRoleNameOf({ roleId: undefined, roleName: undefined }), FLOW_ROLE_FALLBACK)
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', null, { roleId: 'dev', roleName: '前端工程师' }),
      nodeOf('t2', null, { roleId: 'dev', roleName: '开发' }),
      nodeOf('t3', null, { roleId: undefined, roleName: '  ' }),
    ]),
    296,
  )
  assert.deepEqual(layout.stages.map((s) => s.name), ['前端工程师', FLOW_ROLE_FALLBACK])
  assert.equal(layout.stages[0]!.roleId, 'dev')
  assert.equal(layout.stages[1]!.name, FLOW_ROLE_FALLBACK)
  // r82：角色列名 = 列内首个角色的显示名；卡片 cell.roleText 仍是各节点自己的 roleName。
  assert.deepEqual(layout.stages[0]!.laneRoles, ['前端工程师'])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.cell.roleText), ['前端工程师', '开发'])
})

test('r70⑩：key 以 roleId 为准——同名不同 roleId 不合并；同 roleId 不同 roleName 归同一角色列', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', null, { roleId: 'fe', roleName: '前端' }),
      nodeOf('t2', null, { roleId: 'be', roleName: '前端' }),
      nodeOf('t3', null, { roleId: 'fe', roleName: '客户端' }),
    ]),
    296,
  )
  assert.equal(layout.stages.length, 2, '同名不同 roleId 是两条泳道')
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:fe', 'lane:1:be'])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['t1', 't3'])
  assert.equal(layout.stages[0]!.name, '前端', '同 roleId 列名取列内首卡 roleName')
  // 两者都缺 → 单阶段「角色未记录」。
  const fallback = flowLayoutOf(
    flowOf([
      nodeOf('x1', null, { roleId: undefined, roleName: undefined }),
      nodeOf('x2', null, { roleId: undefined, roleName: undefined }),
    ]),
    296,
  )
  assert.equal(fallback.stages.length, 1)
  assert.equal(fallback.stages[0]!.key, `lane:0:${FLOW_ROLE_FALLBACK}`)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)
  // 阶段 allDone：只由成员 state==='done' 决定；空角色计划不会误判全完成。
  const allDoneStates: TaskStatus[] = ['done', 'done']
  const done = flowLayoutOf(
    flowOf(allDoneStates.map((status, i) => nodeOf(`d${i}`, null, { status }))),
    296,
  )
  assert.equal(done.stages[0]!.allDone, true)
  const failed = flowLayoutOf(flowOf([nodeOf('f1', null, { status: 'failed' })]), 296)
  assert.equal(failed.stages[0]!.allDone, false)
})
