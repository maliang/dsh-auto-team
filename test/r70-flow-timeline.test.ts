/**
 * r70 · 原时间线布局测试 —— r84「依赖层级 + 角色容器」契约下的保留项。
 *
 * 横向时间轴（刻度/未开始区/空档压缩/任务级依赖路径）已被 r75 起的竖向流程与 r84 的层级容器取代；
 * r84 口径唯一来源 src/client/viewmodel.ts:3314 flowLayoutOf。
 * 旧断言逐条去向：
 * ①② 两泳道/同刻落不同泳道 → r84：同层按角色容器分组（同层首现顺序定容器列序），同刻不决定分组，只影响容器内顺序；
 * ③ 同泳道重叠堆叠 → 容器内为 row-major 网格（≥504 宽两列），无像素碰撞换行；
 * ④ 无 startAt 进未开始区 / axis=null → 无时间任务排在容器内末尾（保持计划序），不再有「未开始区」；
 * ⑤ 刻度 2–10 / HH:mm → 删除（无时间轴）；
 * ⑥ 确定性 → 保留并按 r84 布局复测；
 * ⑦ 空计划 → 保留：width=归一化 W、height=0、无阶段/连接线；单节点几何有限；
 * ⑧ 依赖边正交 path → 保留「只画容器级连线、依赖只进 upstream/upstreamPending 计数」；自环/悬空忽略；
 * ⑨⑩ 角色名回退 / key 以 roleId 为准 → 保留并按键 stage:level:col:roleKey 复测。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import * as viewmodel from '../src/client/viewmodel.ts'
import {
  FLOW_CARD_HEIGHT,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_TIER_LEAD,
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

/* ─────────────────── ①② r84 层级 + 角色容器 ─────────────────── */

test('r70①②（r84）：无依赖边同层按角色建容器（计划序首现定容器列序）；同角色容器内按时间排；多容器并排不重叠', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', at(0, 9), { roleId: 'pm', roleName: '产品经理' }),
      nodeOf('t2', at(0, 10), { roleId: 'dev', roleName: '开发' }),
      nodeOf('t3', at(0, 9), { roleId: 'dev', roleName: '开发' }),
      nodeOf('t4', undefined, { roleId: 'qa', roleName: 'QA 测试工程师' }),
    ]),
    320,
  )
  // 三容器同层并排，320 宽放不下 → 各 258 宽撑到 854。
  assert.equal(layout.width, 854)
  assert.equal(layout.height, 264)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.levels[0]!.height, 240)
  assert.deepEqual(layout.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width, s.height]), [
    ['stage:0:0:pm', 0, 0, 12, 38, 258, 126],
    ['stage:0:1:dev', 0, 1, 298, 38, 258, 214],
    ['stage:0:2:qa', 0, 2, 584, 38, 258, 126],
  ])
  // 同层容器互不重叠（x 间距 = 容器宽 + 28 gap）。
  for (let i = 1; i < layout.stages.length; i += 1) {
    const prev = layout.stages[i - 1]!
    assert.ok(layout.stages[i]!.x >= prev.x + prev.width, '同层容器不重叠')
  }
  // 容器内按时间：t3@9:00 在 t2@10:00 前。
  assert.deepEqual(layout.stages[1]!.nodes.map((c) => c.node.id), ['t3', 't2'])
  assert.deepEqual(layout.nodes.map((c) => [c.node.id, c.row, c.col]), [
    ['t1', 0, 0], ['t3', 0, 0], ['t2', 1, 0], ['t4', 0, 0],
  ])
  assert.deepEqual(layout.stageLinks, [])
  assert.ok(layout.stages.every((s) => s.cols === 1))
})

test('r70③④：容器内网格 row-major（≥504 两列）；无时间任务排末尾保持计划序（无未开始区）', () => {
  // dev 同层：a 无时间、b@9:00、c@8:00 → 容器内 c,b,a；W=530 → 容器 506 ≥504 → 两列。
  const layout = flowLayoutOf(flowOf([nodeOf('a', undefined), nodeOf('b', at(0, 9)), nodeOf('c', at(0, 8))]), 530)
  assert.equal(layout.width, 530)
  assert.equal(layout.height, 264)
  const stage = layout.stages[0]!
  assert.deepEqual([stage.cols, stage.rows, stage.width, stage.height], [2, 2, 506, 214])
  assert.deepEqual(stage.nodes.map((c) => [c.node.id, c.row, c.col, c.x, c.y, c.width]), [
    ['c', 0, 0, 21, 79, 241],
    ['b', 0, 1, 268, 79, 241],
    ['a', 1, 0, 21, 167, 241],
  ])
  // 容器内任意两张卡片矩形不重叠。
  for (let i = 0; i < stage.nodes.length; i += 1) {
    for (let j = i + 1; j < stage.nodes.length; j += 1) {
      const a = stage.nodes[i]!
      const b = stage.nodes[j]!
      const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      assert.equal(overlap, false, `${a.node.id} 与 ${b.node.id} 不得重叠`)
    }
  }
  // 窄宽（320）单列：无时间任务仍在末尾，行距 88。
  const narrow = flowLayoutOf(flowOf([nodeOf('a', undefined), nodeOf('b', at(0, 9)), nodeOf('c', at(0, 8))]), 320)
  const s = narrow.stages[0]!
  assert.deepEqual([s.cols, s.rows, s.height], [1, 3, 302])
  assert.deepEqual(s.nodes.map((c) => [c.node.id, c.row, c.col, c.y - s.y]), [
    ['c', 0, 0, 41], ['b', 1, 0, 129], ['a', 2, 0, 217],
  ])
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
  // r84：时间只影响容器内排序，不产生时间轴/空档拉伸；无依赖边时同角色同层同容器，间隔大小不改变几何。
  const geomOf = (layout: ReturnType<typeof flowLayoutOf>) => ({
    width: layout.width,
    height: layout.height,
    stages: layout.stages.map((s) => [s.key, s.x, s.y, s.width, s.height]),
    nodes: layout.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height, c.row, c.col]),
    links: layout.stageLinks,
  })
  const near = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9)), nodeOf('t2', at(0, 9, 1))]), 296)
  const far = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9)), nodeOf('t2', at(30, 9))]), 296)
  assert.equal(near.stages.length, 1, '无依赖边 → 同角色同层一个容器')
  assert.equal(near.stageLinks.length, 0)
  assert.equal(far.stages.length, 1, '相隔 30 天仍同角色同层同容器')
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

test('r70⑥：确定性——同输入两次 deepEqual；无依赖边按角色容器同层并排，有依赖边决定层级与容器主父', () => {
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
  // r84 无依赖边：同层按角色建容器（计划首现序 pm/dev/qa），dev 容器内 t3@9:00 在 t2@10:00 前。
  assert.deepEqual(withoutEdges.stages.map((s) => s.key), ['stage:0:0:pm', 'stage:0:1:dev', 'stage:0:2:qa'])
  assert.deepEqual(withoutEdges.stages[1]!.nodes.map((c) => c.node.id), ['t3', 't2'])
  assert.deepEqual(withoutEdges.stageLinks, [])
  // r84 有依赖边：t4→t1 让 t1 落到 level1（主父 = t4 的 qa 容器）；t2→t3 让 t3 落到 level1（主父 = t2 的 dev 容器）。
  // 容器列序：同层先按父容器列（dev 容器 col0、qa 容器 col1）→ 子容器 dev col0、pm col1。
  assert.deepEqual(withEdges.stages.map((s) => [s.key, s.level, s.col]), [
    ['stage:0:0:dev', 0, 0], ['stage:0:1:qa', 0, 1], ['stage:1:0:dev', 1, 0], ['stage:1:1:pm', 1, 1],
  ])
  assert.deepEqual(withEdges.stages.map((s) => s.mainKey), [null, null, 'stage:0:0:dev', 'stage:0:1:qa'])
  assert.deepEqual(withEdges.stages.map((s) => s.nodes.map((c) => c.node.id)), [['t2'], ['t4'], ['t3'], ['t1']])
  assert.equal(withEdges.width, 568)
  assert.equal(withEdges.height, 356)
  assert.deepEqual(withEdges.stageLinks.map((l) => [l.key, l.kind, l.fromLevel, l.toLevel, l.fromTask, l.toTask, l.upstreamDone, l.d]), [
    ['stage:0:1:qa->stage:1:1:pm', 'straight', 0, 1, 't4', 't1', false, 'M 427 164 L 427 218'],
    ['stage:0:0:dev->stage:1:0:dev', 'straight', 0, 1, 't2', 't3', true, 'M 141 164 L 141 218'],
  ])
  // 同开始时刻 → 按计划序稳定；换计划序 → 同一容器内显示序随之变化。
  const tie = flowOf([
    nodeOf('x1', at(0, 9), { roleId: 'dev' }),
    nodeOf('x2', at(0, 9), { roleId: 'dev' }),
  ])
  assert.deepEqual(flowLayoutOf(tie, 320).stages[0]!.nodes.map((c) => c.node.id), ['x1', 'x2'])
  const tieSwapped = flowOf([tie.nodes[1]!, tie.nodes[0]!])
  assert.deepEqual(flowLayoutOf(tieSwapped, 320).stages[0]!.nodes.map((c) => c.node.id), ['x2', 'x1'])
})

test('r70⑦：空计划合法；单节点几何有限并符合 r84 公式', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  // 非有限宽度回退最小宽，不抛异常。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
    assert.equal(flowLayoutOf(flowOf([]), bad).width, FLOW_MIN_WIDTH)
  }
  const layout = flowLayoutOf(flowOf([nodeOf('only', at(0, 9))]), 320)
  assert.equal(layout.width, 320)
  assert.equal(layout.height, 176)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.nodes.length, 1)
  assert.deepEqual(layout.stageLinks, [])
  const stage = layout.stages[0]!
  const card = layout.nodes[0]!
  // 单节点：level0 y=12；容器 x=12、y=12+26、width=W−24、height=38+88*1=126；卡片 y=容器 y+41。
  assert.equal(stage.x, FLOW_PADDING)
  assert.equal(stage.y, FLOW_PADDING + FLOW_TIER_LEAD)
  assert.equal(stage.width, 320 - FLOW_PADDING * 2)
  // r87：头宽 = 容器宽 − 2×1px 边框
  assert.equal(stage.headWidth, stage.width - 2)
  assert.equal(stage.height, 38 + 88)
  assert.equal(card.width, stage.width - 18)
  assert.equal(card.x, stage.x + 9)
  assert.equal(card.y, stage.y + 41)
  assert.equal(card.height, FLOW_CARD_HEIGHT)
  assert.equal(layout.height, 24 + (26 + 126))
  for (const value of [card.x, card.y, card.width, card.height, stage.x, stage.y, stage.width, stage.height, layout.height]) {
    assert.ok(Number.isFinite(value))
  }
  // r84：≥504 宽的容器变两列网格（不再恒定单列）。
  const wide = flowLayoutOf(flowOf([nodeOf('a', null), nodeOf('b', null), nodeOf('c', null)]), 760)
  const ws = wide.stages[0]!
  assert.deepEqual([ws.cols, ws.rows, ws.width, ws.height], [2, 2, 736, 214])
  assert.deepEqual(ws.nodes.map((c) => [c.node.id, c.row, c.col, c.width, c.x, c.y]), [
    ['a', 0, 0, 356, 21, 79],
    ['b', 0, 1, 356, 383, 79],
    ['c', 1, 0, 356, 21, 167],
  ])
})

test('r70⑧（r84）：依赖边只画容器级连线（同一容器对合并、upstreamDone 取本对 every）；自环/缺失端点忽略', () => {
  const flow = flowOf(
    [
      nodeOf('t1', null, { roleId: 'pm', roleName: '产品经理' }),
      nodeOf('t2', null, { roleId: 'dev', roleName: '开发' }),
      nodeOf('t3', null, { roleId: 'dev', roleName: '开发' }),
      nodeOf('t4', null, { roleId: 'qa', roleName: 'QA 测试工程师' }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't1', to: 't3', upstreamDone: true },
      { from: 't2', to: 't4', upstreamDone: true },
      { from: 't3', to: 't4', upstreamDone: false },
      { from: 't4', to: 't4', upstreamDone: false },
      { from: 'ghost', to: 't4', upstreamDone: false },
      { from: 't2', to: 'ghost', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  const ids = layout.nodes.map((c) => c.node.id).sort()
  assert.deepEqual(ids, ['t1', 't2', 't3', 't4'])
  // 容器：level0 pm（t1）；level1 dev（t2,t3, mainKey=pm 容器）；level2 qa（t4, mainKey=dev 容器）。
  assert.deepEqual(layout.stages.map((s) => [s.key, s.level, s.mainKey]), [
    ['stage:0:0:pm', 0, null],
    ['stage:1:0:dev', 1, 'stage:0:0:pm'],
    ['stage:2:0:qa', 2, 'stage:1:0:dev'],
  ])
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.fromTask, l.toTask, l.edges, l.upstreamDone]), [
    ['stage:0:0:pm->stage:1:0:dev', 't1', 't2', ['t1->t2', 't1->t3'], true],
    ['stage:1:0:dev->stage:2:0:qa', 't2', 't4', ['t2->t4', 't3->t4'], false],
  ])
  assert.equal(layout.stageLinks[1]!.fromStage, 'stage:1:0:dev')
  assert.equal(layout.stageLinks[1]!.toStage, 'stage:2:0:qa')
  assert.equal(layout.stageLinks[1]!.kind, 'straight')
  assert.ok(layout.stageLinks.every((l) => l.d.startsWith('M') && Number.isFinite(l.toLevel)))
  // 自环与悬空边不产生任何连线，也不进入 upstream 计数。
  const self = flowLayoutOf(
    flowOf([nodeOf('x', null, { roleId: 'dev' }), nodeOf('y', null, { roleId: 'qa' })], [
      { from: 'x', to: 'x', upstreamDone: false },
      { from: 'ghost', to: 'y', upstreamDone: false },
    ]),
    296,
  )
  assert.equal(self.stageLinks.length, 0)
  assert.equal(self.nodes.find((c) => c.node.id === 'y')!.upstreamPending, 0)
})

test('r70⑨：角色名回退链 roleName → roleId → FLOW_ROLE_FALLBACK；容器名取容器内首卡角色名', () => {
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
  assert.equal(layout.stages[1]!.roleId, undefined)
  // r84：容器名 = 容器内首卡角色名；卡片 cell.roleText 仍是各节点自己的 roleName。
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.cell.roleText), ['前端工程师', '开发'])
  assert.equal(layout.stages[0]!.nodes[0]!.cell.roleText, layout.stages[0]!.name)
})

test('r70⑩：key 以 roleId 为准——同名不同 roleId 分容器；同 roleId 不同 roleName 同容器；allDone 只看 done', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('t1', null, { roleId: 'fe', roleName: '前端' }),
      nodeOf('t2', null, { roleId: 'be', roleName: '前端' }),
      nodeOf('t3', null, { roleId: 'fe', roleName: '客户端' }),
    ]),
    296,
  )
  assert.equal(layout.stages.length, 2, '同名不同 roleId 是两个容器')
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:fe', 'stage:0:1:be'])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['t1', 't3'])
  assert.equal(layout.stages[0]!.name, '前端', '同 roleId 容器名取容器内首卡 roleName')
  // 两者都缺 → 单容器「角色未记录」。
  const fallback = flowLayoutOf(
    flowOf([
      nodeOf('x1', null, { roleId: undefined, roleName: undefined }),
      nodeOf('x2', null, { roleId: undefined, roleName: undefined }),
    ]),
    296,
  )
  assert.equal(fallback.stages.length, 1)
  assert.equal(fallback.stages[0]!.key, `stage:0:0:${FLOW_ROLE_FALLBACK}`)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)
  // 容器 allDone：只由成员 state==='done' 决定；空角色计划不会误判全完成。
  const allDoneStates: TaskStatus[] = ['done', 'done']
  const done = flowLayoutOf(
    flowOf(allDoneStates.map((status, i) => nodeOf(`d${i}`, null, { status }))),
    296,
  )
  assert.equal(done.stages[0]!.allDone, true)
  const failed = flowLayoutOf(flowOf([nodeOf('f1', null, { status: 'failed' })]), 296)
  assert.equal(failed.stages[0]!.allDone, false)
})
