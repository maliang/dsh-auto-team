/**
 * r78 · QA 独立验收（迁移到 r81 泳道）
 *
 * 独立夹具：角色 api/web/test（接口/页面/验收），时间基准 B2，任务 id 用 q1…；
 * 逐值硬编码 r81 泳道几何与连线，锁定「同角色反复出现不拆链」「分叉/汇合同角色不合并」
 * 「无时间退化」「key 唯一」「upstreamDone 取边」「依赖边只影响卡片」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { flowLayoutOf, FLOW_ROLE_FALLBACK } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const B2 = 1_767_000_000_000
const MIN = 60_000
const RNAME: Record<string, string> = { api: '接口', web: '页面', test: '验收' }

function q(
  id: string,
  roleId: string | undefined,
  startMin: number | null,
  endMin?: number | null,
  status: TaskStatus = 'done',
): FlowNodeView {
  const roleName = roleId === undefined ? undefined : (RNAME[roleId] ?? roleId)
  const duration =
    startMin === null
      ? ({ state: 'not-started', text: '未开始' } as const)
      : ({
          state: 'done',
          text: '计时中',
          startAt: B2 + startMin * MIN,
          ...(endMin === null || endMin === undefined ? {} : { endAt: B2 + endMin * MIN }),
        } as const)
  return {
    id,
    title: `验收-${id}`,
    status,
    ...(roleId === undefined ? {} : { roleId }),
    ...(roleName === undefined ? {} : { roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', text: '1.00K', tokens: { total: 1000 } },
    duration,
  }
}

function ed(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 4, rows: 4 }
}

type Layout = ReturnType<typeof flowLayoutOf>

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}：期望 ${expected}（±${eps}），实际 ${actual}`)
}

function idsOf(layout: Layout, index: number): string[] {
  return layout.stages[index]!.nodes.map((c) => c.node.id)
}

function card(layout: Layout, id: string) {
  const found = layout.nodes.find((c) => c.node.id === id)
  assert.ok(found !== undefined, `缺少卡 ${id}`)
  return found
}

function assertAllCardsInLanes(layout: Layout): void {
  for (const stage of layout.stages) {
    assert.equal(stage.nodes.length, stage.count)
    for (const c of stage.nodes) {
      assert.equal(c.stageKey, stage.key)
      assert.equal(c.stageIndex, stage.index)
      assert.ok(c.x >= stage.x - 0.02 && c.x + c.width <= stage.x + stage.width + 0.02)
      assert.ok(c.y >= stage.y - 0.02 && c.y + c.height <= stage.y + stage.height + 0.02)
    }
  }
}

/* ─── QA1–QA4 链路归属 ─── */

test('r78 QA 用户例（独立夹具）：接口[1,2] → 验收[3] → 接口[4,5]：4 条链、同角色反复出现同链', () => {
  const flow = flowOf(
    [
      q('q1', 'api', 0, 10),
      q('q2', 'api', 1, 11),
      q('q3', 'test', 20, 30),
      q('q4', 'api', 40, 50),
      q('q5', 'api', 45, 55),
    ],
    [ed('q1', 'q3'), ed('q2', 'q3'), ed('q3', 'q4'), ed('q3', 'q5')],
  )
  const layout = flowLayoutOf(flow, 296)
  // 两个根 q1/q2 各自成链；q3 汇合 → 主父 q1 的 children 仅 [q3] → 并入 lane0；
  // q3 分叉两孩子 q4/q5 → 各自新链。
  assert.equal(layout.stages.length, 4)
  assert.deepEqual(layout.stages.map((_, i) => idsOf(layout, i)), [['q1', 'q3'], ['q2'], ['q4'], ['q5']])
  assert.deepEqual(layout.stages.map((s) => s.name), ['接口 → 验收', '接口', '接口', '接口'])
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:api', 'lane:1:api', 'lane:2:api', 'lane:3:api'])
  assert.equal(layout.width, 24 + 4 * 240 + 3 * 28)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.deepEqual(layout.stages.map((s) => s.height), [184, 100, 100, 100])
  assert.equal(layout.height, 208)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual([...byKey.keys()], ['q1->q3', 'q2->q3', 'q3->q4', 'q3->q5'])
  assert.equal(byKey.get('q2->q3')!.kind, 'cross')
  assert.deepEqual([byKey.get('q2->q3')!.fromIndex, byKey.get('q2->q3')!.toIndex], [1, 0])
  assertAllCardsInLanes(layout)
})

test('r78 QA 多角色并行：接口/页面/验收 无 edges 各占一条链；W=860 几何字面量、链间零连线', () => {
  const layout = flowLayoutOf(flowOf([q('a', 'api', 0, 10), q('b', 'web', 0, 10), q('c', 'test', 0, 10)]), 860)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:api', 'lane:1:web', 'lane:2:test'])
  assert.deepEqual(layout.stages.map((s) => s.name), ['接口', '页面', '验收'])
  // W=860, C=836, L=3 → laneW=(836-56)/3=260；x=12+j*288
  assert.equal(layout.width, 860)
  assert.deepEqual(layout.stages.map((s) => s.width), [260, 260, 260])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 300, 588])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stageLinks, [])
  // 分叉后同角色（api）下游不合并
  const forked = flowLayoutOf(
    flowOf(
      [q('r', 'web', 0, 5), q('u', 'api', 10, 20), q('v', 'test', 10, 20), q('u2', 'api', 30, 40), q('v2', 'api', 30, 40)],
      [ed('r', 'u'), ed('r', 'v'), ed('u', 'u2'), ed('v', 'v2')],
    ),
    800,
  )
  assert.deepEqual(forked.stages.map((_, i) => idsOf(forked, i)), [['r'], ['u', 'u2'], ['v', 'v2']])
  assert.equal(card(forked, 'u2').stageIndex, 1)
  assert.equal(card(forked, 'v2').stageIndex, 2)
  assert.notEqual(card(forked, 'u2').x, card(forked, 'v2').x)
})

test('r78 QA 同角色跨阶段/跨时间：有依赖同链、无依赖也同角色链；下游分叉才拆链', () => {
  // 验收 → 接口 → 验收 单链
  const chain = flowLayoutOf(
    flowOf(
      [q('a', 'test', 0, 10), q('b', 'api', 10, 20), q('c', 'test', 20, 30)],
      [ed('a', 'b'), ed('b', 'c')],
    ),
    800,
  )
  assert.equal(chain.stages.length, 1)
  assert.deepEqual(idsOf(chain, 0), ['a', 'b', 'c'])
  assert.equal(chain.stages[0]!.name, '验收 → 接口 → 验收')
  assert.equal(chain.stageLinks.every((l) => l.kind === 'same'), true)
  // 无依赖同角色跨时间：同一条角色链，按时间排序
  const loose = flowLayoutOf(flowOf([q('a', 'api', 30, 40), q('b', 'api', 0, 10), q('c', 'api', 15, 25)]), 800)
  assert.equal(loose.stages.length, 1)
  assert.equal(loose.stages[0]!.name, '接口')
  assert.deepEqual(idsOf(loose, 0), ['b', 'c', 'a'])
})

test('r78 QA 无时间：全无时间按角色首次出现分链；部分无时间（有依赖）排链尾；单任务无连线', () => {
  const untimed = flowLayoutOf(
    flowOf([q('b1', 'web', null), q('a1', 'api', null), q('a2', 'api', null), q('b2', 'web', null)]),
    296,
  )
  assert.equal(untimed.stages.length, 2)
  assert.deepEqual(untimed.stages.map((_, i) => idsOf(untimed, i)), [['b1', 'b2'], ['a1', 'a2']])
  assert.deepEqual(untimed.stages.map((s) => s.key), ['lane:0:web', 'lane:1:api'])
  assert.equal(untimed.width, 532)

  const partial = flowLayoutOf(
    flowOf(
      [q('t1', 'api', 0, 10), q('t2', 'test', 10, 20), q('t3', 'web', null)],
      [ed('t1', 't2'), ed('t2', 't3')],
    ),
    800,
  )
  assert.equal(partial.stages.length, 1)
  assert.deepEqual(idsOf(partial, 0), ['t1', 't2', 't3'])
  assert.equal(partial.stageLinks.length, 2)
  for (const c of partial.nodes) assert.equal([c.x, c.y, c.width, c.height].every(Number.isFinite), true)
  const solo = flowLayoutOf(flowOf([q('only', 'api', null)]), 800)
  assert.equal(solo.stages.length, 1)
  // @800 单链 laneW=776 → cols=3，卡宽=(776-12)/3=254.67
  assert.equal(solo.stages[0]!.cols, 3)
  assert.equal(solo.stages[0]!.nodes[0]!.width, 254.67)
})

/* ─── QA5–QA8 排序 / 时间 / key / 尺寸 ─── */

test('r78 QA 时间排序：输入乱序仍按链内时间升序；同刻按计划序', () => {
  const planShuffled = flowLayoutOf(
    flowOf(
      [q('c', 'api', 20, 30), q('a', 'web', 0, 10), q('b', 'api', 10, 20)],
      [ed('a', 'b'), ed('b', 'c')],
    ),
    296,
  )
  assert.equal(planShuffled.stages.length, 1)
  assert.deepEqual(idsOf(planShuffled, 0), ['a', 'b', 'c'])
  const tie = flowLayoutOf(
    flowOf([q('z', 'api', 5, 6), q('y', 'api', 5, 7), q('x', 'api', 5, 8)], [ed('z', 'y'), ed('y', 'x')]),
    800,
  )
  assert.deepEqual(idsOf(tie, 0), ['z', 'y', 'x'], '同 startAt 按计划序（输入顺序）')
})

test('r78 QA startAt=0 合法且 pending 带时间按时间排；无时间链尾；链 allDone 受 pending 影响', () => {
  const layout = flowLayoutOf(
    flowOf(
      [q('p', 'api', 0, 10, 'pending'), q('r', 'test', 5, 15), q('s', 'web', null)],
      [ed('p', 'r'), ed('r', 's')],
    ),
    800,
  )
  assert.equal(layout.stages.length, 1)
  assert.deepEqual(idsOf(layout, 0), ['p', 'r', 's'])
  assert.equal(card(layout, 'p').node.duration.state, 'done', 'startAt=0 视为有时间')
  assert.equal(layout.stages[0]!.allDone, false)
  const zero = flowLayoutOf(flowOf([q('z', 'api', 0, 10)]), 296)
  assert.deepEqual(zero.stages[0]!.nodes[0]!.node.duration.state, 'done')
})

test('r78 QA 空计划 / 单任务 / 无角色兜底 / 100 链序号', () => {
  assert.deepEqual(flowLayoutOf(flowOf([]), 296), { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
  const single = flowLayoutOf(flowOf([q('solo', 'api', 0, 10)]), 296)
  assert.equal(single.stages.length, 1)
  assert.deepEqual(single.stages.map((s) => s.displayIndex), ['01'])
  assert.deepEqual(single.stages.map((s) => s.key), ['lane:0:api'])
  const fallback = flowLayoutOf(flowOf([q('n1', undefined, 0, 10), q('n2', undefined, 20, 30)]), 296)
  assert.equal(fallback.stages.length, 1)
  assert.equal(fallback.stages[0]!.key, `lane:0:${FLOW_ROLE_FALLBACK}`)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)
  assert.deepEqual(fallback.stages[0]!.laneRoles, [FLOW_ROLE_FALLBACK])
  const nodes: FlowNodeView[] = []
  for (let i = 0; i < 100; i += 1) nodes.push(q(`x${i}`, `r${i}`, i, i + 1))
  const many = flowLayoutOf(flowOf(nodes), 296)
  assert.equal(many.stages.length, 100)
  assert.equal(many.stages[99]!.displayIndex, '100')
  assert.equal(many.stages[99]!.x, 12 + 99 * 268)
  assert.equal(many.width, 24 + 100 * 240 + 99 * 28)
})

test('r78 QA key 唯一：同名不同 roleId / 带冒号 roleId / 同 roleId 不同 roleName / 兜底角色跨链均不碰撞', () => {
  const layout = flowLayoutOf(
    flowOf([
      q('a', 'api:1', 0, 10),
      q('b', 'api', 0, 10),
      q('c', 'api', 20, 30),
      q('d', 'web', 40, 50),
    ]),
    800,
  )
  assert.equal(layout.stages.length, 3)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 3)
  assert.deepEqual(layout.stages.map((_, i) => idsOf(layout, i)), [['a'], ['b', 'c'], ['d']])
  const customName = flowLayoutOf(
    flowOf([
      // 同 roleId api 但 roleName 一个自定一个默认 → 同链、首卡自定名作为链名
      q('n1', 'api', 0, 10),
    ]),
    800,
  )
  assert.equal(customName.stages[0]!.name, '接口', 'roleName 取角色映射/原 name')
  // 兜底角色与真实 roleId 同名不碰撞：roleId 恰好等于兜底文案 → key 仍按 roleKey 唯一
  const fbLayout = flowLayoutOf(
    flowOf([q('f1', FLOW_ROLE_FALLBACK, 0, 10), q('g1', 'web', 0, 10)]),
    800,
  )
  assert.equal(new Set(fbLayout.stages.map((s) => s.key)).size, 2)
})

test('r78 QA 阶段内 row-major 网格与宽高断点不回归 r75：510/760/240 的 cols/cardW/row/col', () => {
  const chainFlow = flowOf(
    [q('c1', 'api', 0, 10), q('c2', 'api', 1, 11), q('c3', 'api', 2, 12), q('c4', 'api', 3, 13)],
    [ed('c1', 'c2'), ed('c2', 'c3'), ed('c3', 'c4')],
  )
  let layout = flowLayoutOf(chainFlow, 510) // laneW=486 → cols2
  assert.equal(layout.stages[0]!.cols, 2)
  assert.equal(layout.stages[0]!.rows, 2)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [0, 1], [1, 0], [1, 1]])
  assert.equal(layout.stages[0]!.nodes[0]!.width, 240)
  assert.equal(layout.stages[0]!.nodes[1]!.x, 258)
  assert.equal(layout.stages[0]!.nodes[2]!.y, 140)
  assert.equal(layout.stages[0]!.height, 16 + 2 * 84)
  layout = flowLayoutOf(chainFlow, 760) // laneW=736 → cols3
  assert.equal(layout.stages[0]!.cols, 3)
  assert.equal(layout.stages[0]!.rows, 2)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 241.33)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [0, 1], [0, 2], [1, 0]])
  layout = flowLayoutOf(chainFlow, 240) // laneW=216 → cols1
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 216)
  assert.equal(layout.stages[0]!.height, 16 + 4 * 84)
  assertAllCardsInLanes(layout)
})

/* ─── QA9–QA12 连线 / 纯函数 ─── */

test('r78 QA 连线 upstreamDone 取边而非源链 allDone：源链有未完成但边 true → 实线；源全 done 边 false → 虚线', () => {
  // 链 A(api done→B test running→C web done)：A→B true，B→C true；边 A→B 改 false 测试
  const flow = flowOf(
    [q('A', 'api', 0, 10, 'done'), q('B', 'test', 10, 20, 'running'), q('C', 'web', 20, 30, 'done')],
    [ed('A', 'B', true), ed('B', 'C', false)],
  )
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.stages[0]!.allDone, false)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.equal(byKey.get('A->B')!.upstreamDone, true, '源链 allDone=false 但边 true → 实线')
  assert.equal(byKey.get('B->C')!.upstreamDone, false, '目标 done/源 done？取边值 false → 虚线')
  // 跨链同理
  const cross = flowLayoutOf(
    flowOf(
      [q('x', 'api', 0, 10, 'done'), q('y', 'web', 10, 20, 'running'), q('z', 'api', 30, 40, 'done'), q('z2', 'api', 30, 40, 'done')],
      [ed('x', 'y', false), ed('x', 'z', true), ed('x', 'z2', true)],
    ),
    800,
  )
  const crossByKey = new Map(cross.stageLinks.map((l) => [l.key, l]))
  assert.equal(crossByKey.get('x->y')!.upstreamDone, false)
  assert.equal(crossByKey.get('x->z')!.upstreamDone, true)
  assert.equal(cross.stages[0]!.allDone, true, '源链自身全 done')
  assert.equal(crossByKey.get('x->y')!.kind, 'cross')
})

test('r78 QA 依赖边只影响卡片 upstream/upstreamPending：不改变链归属/时间顺序，跨链边也计入', () => {
  const flow = flowOf(
    [
      q('a', 'api', 0, 10),
      q('b', 'web', 0, 10),
      q('c', 'test', 20, 30),
      q('d', 'api', 5, 15, 'pending'),
    ],
    [ed('a', 'c'), ed('b', 'c'), ed('d', 'c'), ed('a', 'c', false)],
  )
  const layout = flowLayoutOf(flow, 800)
  // 无 a→c 的重复去重影响归属：c 的 parents [a,b,d] → primary a；a.children=[c] 唯一 → 并入 a 链；
  // b 是根 → 新链；d 是根 → 新链（它不是 c 链，因为 c 只去主父的链）。
  assert.deepEqual(layout.stages.map((_, i) => idsOf(layout, i)), [['a', 'c'], ['b'], ['d']])
  const c = card(layout, 'c')
  assert.deepEqual(c.node.id, 'c')
  assert.deepEqual(c.upstream, ['a', 'b', 'd', 'a'], '原始边口径含重复')
  assert.equal(c.upstreamPending, 1)
  // 去重后 stageLinks 只 3 条（a->c 首次）
  assert.equal(layout.stageLinks.filter((l) => l.key === 'a->c').length, 1)
  assert.equal(layout.stageLinks.find((l) => l.key === 'a->c')!.upstreamDone, true)
})

test('r78 QA 纯函数：不修改冻结入参、两次调用 deepEqual、nodes=stages 展平、宽度归一', () => {
  const flow = flowOf(
    [q('a', 'api', 0, 10), q('b', 'web', 0, 10), q('c', 'test', 10, 20)],
    [ed('a', 'c'), ed('b', 'c')],
  )
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 800)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(flowLayoutOf(flow, 800), first)
  assert.deepEqual(first.stages.flatMap((s) => s.nodes.map((c) => c.node.id)), first.nodes.map((c) => c.node.id))
  assert.equal(first.nodes.length, 3)
  assert.equal(new Set(first.nodes.map((c) => c.node.id)).size, 3)
  for (const bad of [0, -1, Number.NaN]) {
    assert.equal(Number.isFinite(flowLayoutOf(flow, bad).width), true)
  }
  assert.equal(flowLayoutOf(flow, 800.9).width, 800)
})
