/**
 * r78 QA 独立验收（r84 迁移）：独立夹具 api/ui/qa，覆盖依赖层级 + 角色容器契约。
 * 旧「同角色全局一列 / 角色列」断言按 r84 改写，不删覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { flowLayoutOf, FLOW_ROLE_FALLBACK } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'
import { edgeOf, flowOf, nodeOf, idsOf, near } from './flow-r84-kit.ts'

const B2 = 1_777_000_000_000
const MIN = 60_000
const RNAME: Record<string, string> = { api: '接口', ui: '页面', qa: '验收' }

function q(
  id: string,
  roleId: string | undefined,
  startMin: number | null,
  endMin?: number | null,
  status: TaskStatus = 'done',
): FlowNodeView {
  return nodeOf(id, {
    status,
    ...(roleId === undefined ? {} : { roleId }),
    ...(roleId === undefined ? {} : { roleName: RNAME[roleId] ?? roleId }),
    ...(startMin === null ? {} : { startAt: B2 + startMin * MIN }),
    ...(startMin === null || endMin === undefined || endMin === null
      ? {}
      : { endAt: B2 + endMin * MIN }),
  })
}

function ed(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return edgeOf(from, to, upstreamDone)
}

function flowOfX(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return flowOf(nodes, edges)
}

type Layout = ReturnType<typeof flowLayoutOf>

function idsAt(layout: Layout, index: number): string[] {
  return idsOf(layout.stages[index]!)
}

function cardAt(layout: Layout, id: string) {
  const found = layout.nodes.find((c) => c.node.id === id)
  assert.ok(found !== undefined, `缺少卡 ${id}`)
  return found
}

function assertAllCardsInside(layout: Layout): void {
  for (const stage of layout.stages) {
    assert.equal(stage.nodes.length, stage.count)
    for (const c of stage.nodes) {
      assert.equal(c.stageKey, stage.key)
      assert.equal(c.stageIndex, stage.index)
      assert.ok(c.x >= stage.x - 0.02 && c.x + c.width <= stage.x + stage.width + 0.02, `${c.node.id} 越容器左右`)
      assert.ok(c.y >= stage.y - 0.02 && c.y + c.height <= stage.y + stage.height + 0.02, `${c.node.id} 越容器上下`)
    }
  }
}

/* ─── QA1–QA4 容器归属 ─── */

test('r78 QA 用户例（独立夹具）：接口[1,2] → 验收[3] → 接口[4,5]：跨层按层分容器、同层合并', () => {
  const layout = flowLayoutOf(
    flowOfX(
      [q('1', 'api', 0, 10), q('2', 'api', 1, 8), q('3', 'qa', 10, 20), q('4', 'api', 20, 30), q('5', 'api', 21, 25)],
      [ed('1', '3'), ed('2', '3'), ed('3', '4'), ed('3', '5')],
    ),
    800,
  )
  assert.equal(layout.levels.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:api', 'stage:1:0:qa', 'stage:2:0:api'])
  assert.deepEqual([0, 1, 2].map((i) => idsAt(layout, i)), [['1', '2'], ['3'], ['4', '5']])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 0, 0])
  // 同角色跨层不再合并成「一条角色列」：接口在 0 层、2 层各一个容器。
  assert.notEqual(layout.stages[0]!.key, layout.stages[2]!.key)
  assert.equal(layout.stageLinks.length, 2)
  assert.equal(layout.stageLinks[0]!.fromStage, layout.stages[0]!.key)
  assert.equal(layout.stageLinks[0]!.toStage, layout.stages[1]!.key)
  assert.equal(layout.stageLinks[1]!.fromStage, layout.stages[1]!.key)
  assert.equal(layout.stageLinks[1]!.toStage, layout.stages[2]!.key)
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'straight'])
  assertAllCardsInside(layout)
})

test('r78 QA 多角色并行：接口/页面/验收 无 edges 各一容器；W=860 几何字面量、容器间零连线', () => {
  const flow = flowOfX([q('a', 'api', 0, 5), q('b', 'ui', 1, 4), q('c', 'qa', 2, 3)])
  const layout = flowLayoutOf(flow, 860)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['api', 'ui', 'qa'])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 2])
  assert.equal(layout.stageLinks.length, 0)
  // C=860-24=836；3 容器最小总宽 3*258+2*28=830 ≤ 836 → 均分 colW=(836-56)/3=260。
  assert.equal(layout.width, 860)
  near(layout.stages[0]!.x, 12, 'x0')
  near(layout.stages[1]!.x, 300, 'x1')
  near(layout.stages[2]!.x, 588, 'x2')
  for (const s of layout.stages) {
    near(s.width, 260, '容器宽')
    near(s.height, 126, '容器高')
    near(s.y, 38, '容器 y')
  }
  near(layout.height, 176, '画布高')
  for (const stage of layout.stages) {
    const c = stage.nodes[0]!
    near(c.width, 242, '卡宽')
    near(c.height, 76, '卡高')
    near(c.x, stage.x + 9, '卡 x 偏移')
    near(c.y, stage.y + 41, '卡 y 偏移')
  }
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, true, true])
})

test('r78 QA 同角色跨层/同层：有依赖跨层分容器；下游分叉不拆同层同角色容器', () => {
  const layout = flowLayoutOf(
    flowOfX(
      [q('a', 'api', 0, 10), q('b', 'api', 1, 5), q('c', 'qa', 10, 20), q('d', 'ui', 12, 22)],
      [ed('a', 'c'), ed('b', 'c'), ed('a', 'd')],
    ),
    800,
  )
  assert.equal(layout.levels.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:api', 'stage:1:0:qa', 'stage:1:1:ui'])
  assert.deepEqual([0, 1, 2].map((i) => idsAt(layout, i)), [['a', 'b'], ['c'], ['d']])
  // a 分叉到 qa/ui 两个不同角色：不拆 0 层 api 容器（同一容器 a,b），1 层两个容器并排。
  assert.equal(layout.stages[0]!.count, 2)
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 0, 1])
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'down'])
  assert.equal(layout.stageLinks.every((l) => l.upstreamDone === true), true)
})

test('r78 QA 无时间：全无时间按角色首次出现分容器；部分无时间不按时间拆容器；单任务无连线', () => {
  const all = flowLayoutOf(
    flowOfX([q('a', 'api', null), q('b', 'qa', null), q('c', 'api', null), q('d', 'ui', null)]),
    800,
  )
  assert.equal(all.levels.length, 1)
  assert.deepEqual(all.stages.map((s) => s.roleKey), ['api', 'qa', 'ui'])
  assert.deepEqual([0, 1, 2].map((i) => idsAt(all, i)), [['a', 'c'], ['b'], ['d']])

  const part = flowLayoutOf(
    flowOfX([q('a', 'api', 0, 10), q('b', 'api', null), q('c', 'qa', null)], [ed('a', 'c'), ed('b', 'c')]),
    800,
  )
  assert.equal(part.levels.length, 2)
  assert.deepEqual([0, 1].map((i) => idsAt(part, i)), [['a', 'b'], ['c']])
  assert.equal(part.stageLinks.length, 1)

  const single = flowLayoutOf(flowOfX([q('solo', 'api', null)]), 800)
  assert.equal(single.levels.length, 1)
  assert.equal(single.stages.length, 1)
  assert.equal(single.stageLinks.length, 0)
})

/* ─── QA5–QA8 排序 / key / 退化 ─── */

test('r78 QA 时间排序：输入乱序仍按容器内时间升序；同刻按结束早者在前、再按计划序', () => {
  const layout = flowLayoutOf(
    flowOfX([
      q('x1', 'api', 30, 40),
      q('x2', 'api', 0, 10),
      q('x3', 'api', 10, 20),
      q('x4', 'api', 10, 15),
      q('x5', 'api', 10, 20),
    ]),
    296,
  )
  assert.equal(layout.stages.length, 1)
  // x4 与 x3/x5 同起点但更早结束；x3/x5 完全同刻 → 计划序 x3 在 x5 前。
  assert.deepEqual(idsAt(layout, 0), ['x2', 'x4', 'x3', 'x5', 'x1'])
})

test('r78 QA startAt=0 合法且 pending 带时间按时间排；无时间容器尾；容器 allDone 受 pending 影响', () => {
  const layout = flowLayoutOf(
    flowOfX([
      q('p', 'api', 2, 8, 'pending'),
      q('z', 'api', null, null, 'pending'),
      q('a', 'api', 0, 5, 'done'),
    ]),
    800,
  )
  assert.deepEqual(idsAt(layout, 0), ['a', 'p', 'z'])
  assert.equal(cardAt(layout, 'a').node.duration.startAt, B2)
  assert.equal(cardAt(layout, 'p').node.duration.startAt, B2 + 2 * MIN)
  assert.equal(cardAt(layout, 'z').node.duration.state, 'not-started')
  assert.equal(layout.stages[0]!.allDone, false)
})

test('r78 QA 空计划 / 单任务 / 无角色兜底 / 100 个角色容器下标', () => {
  const empty = flowLayoutOf(flowOfX([]), 800)
  assert.deepEqual([empty.levels.length, empty.stages.length, empty.nodes.length, empty.stageLinks.length], [0, 0, 0, 0])
  assert.equal(empty.height, 0)

  const single = flowLayoutOf(flowOfX([q('only', 'api', 0, 1)]), 800)
  assert.equal(single.stages.length, 1)
  assert.equal(single.stages[0]!.index, 0)
  assert.equal(single.stages[0]!.col, 0)
  assert.equal(single.stageLinks.length, 0)

  const fallback = flowLayoutOf(
    flowOfX([nodeOf('u1'), nodeOf('u2')]),
    800,
  )
  assert.equal(fallback.stages.length, 1)
  assert.deepEqual(idsAt(fallback, 0), ['u1', 'u2'])
  assert.equal(fallback.stages[0]!.key.includes(FLOW_ROLE_FALLBACK), true)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)

  const many = flowLayoutOf(
    flowOfX(Array.from({ length: 100 }, (_, i) => q(`r${i}`, `role-${i}`, i, i + 1))),
    800,
  )
  assert.equal(many.levels.length, 1)
  assert.equal(many.stages.length, 100)
  assert.deepEqual(many.stages.map((s) => s.index), Array.from({ length: 100 }, (_, i) => i))
  assert.deepEqual(many.stages.map((s) => s.col), Array.from({ length: 100 }, (_, i) => i))
  assert.equal(many.width, 24 + 100 * 258 + 99 * 28)
  assert.equal(many.stages[99]!.nodes[0]!.x, 12 + 99 * 286 + 9)
})

test('r78 QA key 唯一：同名不同 roleId / 带冒号 roleId / 同 roleId 不同 roleName / 兜底角色均不碰撞', () => {
  const layout = flowLayoutOf(
    flowOfX([
      q('a', 'x:1', 0, 10),
      q('b', 'x', 0, 10),
      q('c', 'x', 5, 15),
      nodeOf('d', { roleName: '另一个名' }),
      nodeOf('e'),
      nodeOf('f'),
    ]),
    800,
  )
  // x:1 与 x 分开；同 roleId x 的 b/c 合并；无 roleId 但 roleName 不同的 d 单独；d 的 roleName 与兜底不同不合并。
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, layout.stages.length)
  const byKey = new Map(layout.stages.map((s) => [s.key, s]))
  assert.equal(byKey.size, layout.stages.length)
  for (const s of layout.stages) {
    assert.equal(s.key, `stage:${s.level}:${s.col}:${s.roleKey}`, 'key 必须含层号+列号+roleKey，天然不碰撞')
  }
  const apiCols = layout.stages.filter((s) => s.roleKey === 'x').length
  assert.equal(apiCols, 1)
  const xStage = layout.stages.find((s) => s.roleKey === 'x')!
  assert.deepEqual(idsOf(xStage), ['b', 'c'])
  const fallbackStage = layout.stages.find((s) => s.roleKey === FLOW_ROLE_FALLBACK)!
  assert.deepEqual(idsOf(fallbackStage), ['e', 'f'])
})

/* ─── QA9–QA12 骨架 / 连线 / 依赖 / 纯函数 ─── */

test('r78 QA 容器骨架（r84）：510/760/240 的 cols/rows/cardW/row/col/高度字面量', () => {
  const nodes = [q('n1', 'api', 0, 5), q('n2', 'api', 1, 6), q('n3', 'api', 2, 7)]

  const w510 = flowLayoutOf(flowOfX(nodes), 510)
  assert.equal(w510.width, 510)
  // C=486 < 504 → 单列；colW=486，cardW=486-18=468，rows=3，H=38+88*3=302，画布=24+26+302。
  assert.equal(w510.stages.length, 1)
  assert.equal(w510.stages[0]!.cols, 1)
  assert.equal(w510.stages[0]!.rows, 3)
  assert.equal(w510.stages[0]!.width, 486)
  near(w510.stages[0]!.height, 302, '510 容器高')
  near(w510.height, 352, '510 画布高')
  const c510 = w510.stages[0]!.nodes
  assert.deepEqual(c510.map((c) => [c.row, c.col]), [[0, 0], [1, 0], [2, 0]])
  for (const c of c510) {
    near(c.width, 468, '510 卡宽')
    near(c.height, 76, '卡高')
  }
  near(c510[1]!.x, w510.stages[0]!.x + 9, '510 卡 x')
  near(c510[1]!.y, w510.stages[0]!.y + 41 + 88, '510 第二行 y')

  const w760 = flowLayoutOf(flowOfX(nodes), 760)
  // C=736 ≥ 504 → 两列；colW=736，cardW=(736-18-6)/2=356，rows=2，H=2+32+8+2*76+12+8=214。
  assert.equal(w760.stages[0]!.cols, 2)
  assert.equal(w760.stages[0]!.rows, 2)
  assert.equal(w760.stages[0]!.width, 736)
  near(w760.stages[0]!.height, 214, '760 容器高')
  near(w760.height, 264, '760 画布高')
  const c760 = w760.stages[0]!.nodes
  assert.deepEqual(c760.map((c) => [c.row, c.col]), [[0, 0], [0, 1], [1, 0]])
  near(c760[0]!.x, w760.stages[0]!.x + 9, '760 卡 0 x')
  near(c760[1]!.x, w760.stages[0]!.x + 9 + 362, '760 卡 1 x')
  near(c760[2]!.y, w760.stages[0]!.y + 41 + 88, '760 第二行 y')
  for (const c of c760) near(c.width, 356, '760 卡宽')

  const w240 = flowLayoutOf(flowOfX(nodes), 240)
  // 宽度归一到最小 240，但容器最小 258 → 画布被撑到 24+258=282；单列 cardW=258-18=240。
  assert.equal(w240.width, 282)
  assert.equal(w240.stages[0]!.cols, 1)
  assert.equal(w240.stages[0]!.rows, 3)
  assert.equal(w240.stages[0]!.width, 258)
  for (const c of w240.stages[0]!.nodes) near(c.width, 240, '240 卡宽')
  near(w240.stages[0]!.height, 302, '240 容器高')
  near(w240.height, 352, '240 画布高')
  assertAllCardsInside(w240)
})

test('r78 QA 连线 upstreamDone 取贡献边而非源/目标容器 allDone：边 false → 虚线（即使两侧节点 done）', () => {
  const nodes = [q('a', 'api', 0, 5), q('b', 'qa', 5, 10)]
  const dashed = flowLayoutOf(flowOfX(nodes, [ed('a', 'b', false)]), 800)
  assert.equal(dashed.stageLinks.length, 1)
  assert.equal(dashed.stages.every((s) => s.allDone), true, '两侧容器都全部 done')
  assert.equal(dashed.stageLinks[0]!.upstreamDone, false, '边 false → 虚线，不看 allDone')
  assert.equal(dashed.stageLinks[0]!.kind, 'straight')

  const solid = flowLayoutOf(flowOfX(nodes, [ed('a', 'b', true)]), 800)
  assert.equal(solid.stageLinks[0]!.upstreamDone, true)
  const defaulted = flowLayoutOf(flowOfX(nodes, [{ from: 'a', to: 'b' }] as unknown as FlowEdgeView[]), 800)
  assert.equal(defaulted.stageLinks[0]!.upstreamDone, true, '缺省按已完成')

  // 多条贡献边：任一 false → 整条容器连线虚线。
  const mixed = flowLayoutOf(
    flowOfX(
      [q('a1', 'api', 0, 5), q('a2', 'api', 1, 6), q('b', 'qa', 5, 10)],
      [ed('a1', 'b', true), ed('a2', 'b', false)],
    ),
    800,
  )
  assert.equal(mixed.stageLinks.length, 1)
  assert.deepEqual(mixed.stageLinks[0]!.edges, ['a1->b', 'a2->b'])
  assert.equal(mixed.stageLinks[0]!.upstreamDone, false)
})

test('r78 QA 依赖边决定层级与容器（r86）；卡片 upstream/upstreamPending 保序去重计数，时间不影响层级', () => {
  const layout = flowLayoutOf(
    flowOfX(
      [q('a', 'api', 0, 10), q('b', 'api', 20, 30), q('c', 'qa', 5, 15), q('d', 'api', 0, 5)],
      [ed('a', 'b'), ed('a', 'c'), ed('b', 'c')],
    ),
    800,
  )
  // 依赖决定层级：d/a 0 层；b 1 层；c 2 层（max(a0,b1)+1）；同角色 api 跨层分开。
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:api', 'stage:1:0:api', 'stage:2:0:qa'])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 1, 2])
  // 容器内仍按时间：d(0..5) 在 a(0..10) 前。
  assert.deepEqual(idsAt(layout, 0), ['d', 'a'])
  assert.deepEqual(idsAt(layout, 1), ['b'])
  assert.deepEqual(idsAt(layout, 2), ['c'])
  // 跨容器边计入卡片 upstream（原序），并折叠为容器级连线。
  assert.deepEqual(cardAt(layout, 'b').upstream, ['a'])
  assert.deepEqual(cardAt(layout, 'c').upstream, ['a', 'b'])
  assert.equal(cardAt(layout, 'c').upstreamPending, 0)
  // r86：容器级连线只画相邻层。a→b (0→1)、b→c (1→2) 各一条，共 2 条；跨层 a→c (0→2) 不画线但仍计入 c 的依赖标签。
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'straight'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromLevel, l.toLevel]), [[0, 1], [1, 2]])
  assert.equal(layout.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false, '跨层/同层无 path')
  // pending 上游计入 upstreamPending。
  const pendingFlow = flowLayoutOf(
    flowOfX([q('p', 'api', 0, 5, 'pending'), q('t', 'qa', 5, 10, 'done')], [ed('p', 't', false)]),
    800,
  )
  assert.equal(cardAt(pendingFlow, 't').upstreamPending, 1)
})

test('r78 QA 纯函数：不修改冻结入参、两次调用 deepEqual、nodes=stages 展平、宽度归一', () => {
  function deepFreeze<T>(v: T): T {
    if (v !== null && typeof v === 'object') {
      for (const k of Object.keys(v as Record<string, unknown>)) deepFreeze((v as Record<string, unknown>)[k])
      Object.freeze(v)
    }
    return v
  }
  const flow = deepFreeze(
    flowOfX(
      [q('a', 'api', 0, 10), q('b', 'api', 1, 4), q('c', 'qa', 5, 9)],
      [ed('a', 'c'), ed('b', 'c')],
    ),
  )
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 800)
  const second = flowLayoutOf(flow, 800)
  assert.deepEqual(second, first)
  assert.equal(JSON.stringify(flow), before, '入参冻结未被改动')
  assert.deepEqual(
    first.stages.flatMap((s) => s.nodes.map((c) => c.node.id)),
    first.nodes.map((c) => c.node.id),
    'nodes = stages 按容器顺序展平',
  )
  assert.equal(first.stages.flatMap((s) => s.nodes).length, 3)

  // 宽度归一：三容器并排最小宽 24+3*258+2*28=854；过窄 → 撑宽；足够宽 → 使用调用方宽度。
  const parallel = deepFreeze(flowOfX([q('a', 'api', 0, 1), q('b', 'ui', 0, 1), q('c', 'qa', 0, 1)]))
  assert.equal(flowLayoutOf(parallel, 100).width, 854)
  assert.equal(flowLayoutOf(parallel, 0).width, 854)
  assert.equal(flowLayoutOf(parallel, NaN).width, 854)
  assert.equal(flowLayoutOf(parallel, 860).width, 860)
  assert.equal(flowLayoutOf(parallel, 1000).width, 1000)
  near(flowLayoutOf(parallel, 1000).stages[0]!.width, 306.67, 'L=3 足够宽时均分：(976-56)/3=306.67')
})
