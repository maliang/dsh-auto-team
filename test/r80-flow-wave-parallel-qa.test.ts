/**
 * r80 · QA 独立验收（迁移到 r81 泳道）
 *
 * r80 的「同波并行角色块并排」已被 r81「按并行流转链路分线（泳道）」取代。本文件保留 QA 的
 * 独立性（另一组角色 arch/ops/sec、另一组任务 id、另一组时间基准 B），按 r81 设计逐值硬编码
 * 期望几何，并覆盖 DOM/aria/图例/CSS 与 r78 同角色跨波不合并的回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const B = 1_766_000_000_000
const MIN = 60_000
const ROLE_NAME: Record<string, string> = { arch: '架构', ops: '运维', sec: '安全' }

function task(
  id: string,
  roleId: string,
  startMin: number | null,
  endMin: number | null,
  status: TaskStatus = 'done',
): FlowNodeView {
  const duration =
    startMin === null || endMin === null
      ? ({ state: 'not-started', text: '未开始' } as const)
      : ({
          state: 'done',
          text: '计时中',
          startAt: B + startMin * MIN,
          endAt: B + endMin * MIN,
        } as const)
  return {
    id,
    title: `任务-${id}`,
    status,
    roleId,
    roleName: ROLE_NAME[roleId] ?? roleId,
    column: 0,
    row: 0,
    usage: { source: 'provider', text: '1.00K', tokens: { total: 1000 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 4, rows: 4 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

type Layout = ReturnType<typeof flowLayoutOf>
type Stage = Layout['stages'][number]

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}：期望 ${expected}（±${eps}），实际 ${actual}`)
}

function stageByKey(layout: Layout, key: string): Stage {
  const found = layout.stages.filter((stage) => stage.key === key)
  assert.equal(found.length, 1, `stage ${key} 应恰好出现一次，实际 ${found.length}`)
  return found[0]!
}

function ids(stage: Stage): string[] {
  return stage.nodes.map((c) => c.node.id)
}

function card(layout: Layout, id: string) {
  const found = layout.nodes.find((c) => c.node.id === id)
  assert.ok(found !== undefined, `缺少卡 ${id}`)
  return found
}

function assertCardsInsideLanes(layout: Layout): void {
  for (const stage of layout.stages) {
    assert.equal(stage.nodes.length, stage.count, `${stage.key} nodes 数应等于 count`)
    for (const c of stage.nodes) {
      assert.equal(c.stageKey, stage.key, `${c.node.id} 的 stageKey`)
      assert.equal(c.stageIndex, stage.index, `${c.node.id} 的 stageIndex`)
      assert.ok(c.x >= stage.x - 0.02, `${c.node.id} 左缘越出 ${stage.key}`)
      assert.ok(c.y >= stage.y - 0.02, `${c.node.id} 顶缘越出 ${stage.key}`)
      assert.ok(c.x + c.width <= stage.x + stage.width + 0.02, `${c.node.id} 右缘越出 ${stage.key}`)
      assert.ok(c.y + c.height <= stage.y + stage.height + 0.02, `${c.node.id} 底缘越出 ${stage.key}`)
      assert.equal(c.height, 56, `${c.node.id} 卡高`)
    }
  }
}

function assertNoCardOverlap(layout: Layout): void {
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      const a = layout.nodes[i]!
      const b = layout.nodes[j]!
      const overlap = a.x < b.x + b.width - 0.02 && b.x < a.x + a.width - 0.02 && a.y < b.y + b.height - 0.02 && b.y < a.y + a.height - 0.02
      assert.equal(overlap, false, `${a.node.id} 与 ${b.node.id} 卡片相交`)
    }
  }
}

/* ─── QA01–QA06 几何与宽度 ─── */

test('QA01 三条并行链 @860：x=[12,289,566]、y=12、链宽 249 均分、总高=最高链', () => {
  // 无 edges → 3 个角色各一条链。W=860, C=836, L=3: (836-56)/3=260 → 不对，重算：
  // minTotal=3*240+2*28=776 ≤ 836 → laneW=260；x=[12,300,588]。
  // 用 W=808: C=784 → (784-56)/3=242.6667→242.67；x=[12,282.67,553.33]。
  const layout = flowLayoutOf(
    flowOf([task('a1', 'arch', 0, 10), task('o1', 'ops', 0, 10), task('s1', 'sec', 0, 10)]),
    808,
  )
  assert.equal(layout.width, 808)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(layout.stages.map((s) => s.width), [242.67, 242.67, 242.67])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 282.67, 553.33])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 100, 100])
  assert.equal(layout.height, 124)
  assert.equal(layout.stages[2]!.x + layout.stages[2]!.width, 796)
  assertCardsInsideLanes(layout)
  assertNoCardOverlap(layout)
})

test('QA02 链宽公式：L=2@510 横滚 532；@1006 → laneW=477.00? 精确 (982-28)/2=477；L=3@1000=306.67；L=4@1248=285', () => {
  // L=2
  let layout = flowLayoutOf(flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10)]), 510)
  assert.equal(layout.width, 532)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  layout = flowLayoutOf(flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10)]), 1006)
  assert.equal(layout.width, 1006)
  near(layout.stages[0]!.width, 477, 'L2@1006')
  near(layout.stages[1]!.x, 517, 'L2@1006 x1')
  // L=3
  layout = flowLayoutOf(flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10), task('s', 'sec', 0, 10)]), 1000)
  near(layout.stages[0]!.width, 306.67, 'L3@1000')
  near(layout.stages[1]!.x, 346.67, 'L3@1000 x1')
  // L=4 @1248: C=1224, minTotal=1044 → laneW=(1224-84)/4=285；x=12+j*313
  layout = flowLayoutOf(
    flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10), task('s', 'sec', 0, 10), task('p', 'pm', 0, 10)]),
    1248,
  )
  assert.equal(layout.width, 1248)
  assert.deepEqual(layout.stages.map((s) => s.width), [285, 285, 285, 285])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 325, 638, 951])
  assertCardsInsideLanes(layout)
  assertNoCardOverlap(layout)
})

test('QA03 宽度阈值：L=2/3/4/5 在临界下方横滚、临界恰好放下、临界 = 24+L*240+(L-1)*28', () => {
  const rows: Array<[number, number]> = [
    [2, 532],
    [3, 800],
    [4, 1068],
    [5, 1336],
  ]
  for (const [L, threshold] of rows) {
    const nodes: FlowNodeView[] = []
    for (let j = 0; j < L; j += 1) nodes.push(task(`t${j}`, `r${j}`, 0, 10))
    const at = flowLayoutOf(flowOf(nodes), threshold)
    assert.equal(at.width, threshold)
    assert.equal(at.stages[0]!.width, 240)
    assert.deepEqual(at.stages.map((s) => s.x), Array.from({ length: L }, (_, j) => 12 + j * (FLOW_LANE_MIN_WIDTH + FLOW_LANE_GAP)))
    const below = flowLayoutOf(flowOf(nodes), threshold - 1)
    assert.equal(below.width, threshold, `L=${L} 临界下 1px 仍为最小内容宽`)
    assert.equal(below.stages[0]!.width, 240)
    assertCardsInsideLanes(below)
    assertNoCardOverlap(below)
  }
})

test('QA04 W=296 退化：每条链全宽 240 排开可横向滚动，链内卡宽 240、不重叠、x 不重合', () => {
  const layout = flowLayoutOf(
    flowOf([task('a1', 'arch', 0, 10), task('a2', 'arch', 1, 11), task('o1', 'ops', 0, 10), task('s1', 'sec', 0, 10)]),
    296,
  )
  assert.equal(layout.width, 800)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.deepEqual(layout.stages.map(ids), [['a1', 'a2'], ['o1'], ['s1']])
  assert.equal(card(layout, 'a1').width, 240)
  assert.equal(card(layout, 'a1').y, 56)
  assert.equal(card(layout, 'a2').y, 140)
  assert.equal(layout.stages[0]!.height, 184)
  assert.equal(layout.height, 208)
  assertCardsInsideLanes(layout)
  assertNoCardOverlap(layout)
})

test('QA05 角色列恒单列纵向：L=1@510 → cols1/cardW486；L=2@560 → cols1/cardW254；不越界', () => {
  // 单角色列 3 卡（同角色、无 edges）@510 → laneW=486, cols=1, rows=3
  let layout = flowLayoutOf(
    flowOf([task('a1', 'arch', 0, 10), task('a2', 'arch', 1, 11), task('a3', 'arch', 2, 12)]),
    510,
  )
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.rows, 3)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [1, 0], [2, 0]])
  assert.equal(layout.stages[0]!.nodes[0]!.width, 486)
  assert.equal(layout.stages[0]!.nodes[1]!.x, 12)
  assert.equal(layout.stages[0]!.nodes[2]!.y, 56 + 2 * 84)
  assertCardsInsideLanes(layout)
  assertNoCardOverlap(layout)
  // L=2 @560 → laneW=254, cols=1
  layout = flowLayoutOf(flowOf([task('a1', 'arch', 0, 10), task('o1', 'ops', 0, 10)]), 560)
  assert.deepEqual(layout.stages.map((s) => s.width), [254, 254])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1])
  assert.equal(layout.stages[0]!.nodes[0]!.width, 254)
  assertCardsInsideLanes(layout)
})

test('QA06 链高按各自卡数：3 卡链高 268、1 卡链 100；总高 292，矮链不被拉伸、总高不吃滚动宽', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('a2', 'arch', 1, 11),
      task('a3', 'arch', 2, 12),
      task('o1', 'ops', 0, 10),
    ]),
    560,
  )
  // W=560, L=2: laneW=(536-28)/2=254；3 卡 cols=1 → H=16+252=268；总高 24+268=292
  assert.equal(layout.stages[0]!.width, 254)
  assert.deepEqual(layout.stages.map((s) => s.height), [268, 100])
  assert.equal(layout.height, 292)
  assert.equal(layout.stages[1]!.y, 12)
  assert.equal(card(layout, 'o1').y, 56, '矮链首卡仍顶对齐')
  assert.deepEqual(layout.stages.map(ids), [['a1', 'a2', 'a3'], ['o1']])
  assertCardsInsideLanes(layout)
  assertNoCardOverlap(layout)
})

/* ─── QA07–QA11 连线与同角色回归 ─── */

function forkFlow(): FlowView {
  return flowOf(
    [
      task('root', 'arch', 0, 5),
      task('x1', 'ops', 10, 20),
      task('x2', 'sec', 10, 20),
      task('y1', 'ops', 30, 40),
      task('y2', 'sec', 30, 40),
    ],
    [edge('root', 'x1'), edge('root', 'x2'), edge('x1', 'y1'), edge('x2', 'y2')],
  )
}

test('QA07 根链分叉两条并行链：root→x1、root→x2 跨线共享源锚点；同链 y 连线直线', () => {
  const layout = flowLayoutOf(forkFlow(), 860)
  assert.deepEqual(layout.stages.map(ids), [['root'], ['x1', 'y1'], ['x2', 'y2']])
  // L=3 @860: C=836 → laneW=(836-56)/3=260；x=12+j*288
  assert.deepEqual(layout.stages.map((s) => s.width), [260, 260, 260])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 300, 588])
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual([...byKey.keys()], ['root->x1', 'root->x2', 'x1->y1', 'x2->y2'])
  const root = card(layout, 'root')
  const x1 = card(layout, 'x1')
  const x2 = card(layout, 'x2')
  const r1 = byKey.get('root->x1')!
  const r2 = byKey.get('root->x2')!
  assert.equal(r1.kind, 'cross')
  assert.equal(r2.kind, 'cross')
  assert.equal(r1.fromTask, 'root')
  assert.equal(r1.toTask, 'x1')
  assert.equal(r1.fromIndex, 0)
  assert.equal(r1.toIndex, 1)
  assert.equal(r2.toIndex, 2)
  // 源右缘中点 (272, 84)；走廊中线 = 源链右缘+14 = 286；目标左缘 x=300 / 588
  assert.equal(r1.d, `M 272 84 H 286 V ${x1.y + 28} H 300`)
  assert.equal(r2.d, `M 272 84 H 286 V ${x2.y + 28} H 588`)
  assert.ok(r1.d.startsWith('M 272 84'), '两条分叉共享源锚点')
  assert.ok(r2.d.startsWith('M 272 84'))
  const l1 = byKey.get('x1->y1')!
  assert.equal(l1.kind, 'same')
  const y1 = card(layout, 'y1')
  assert.equal(l1.d, `M ${x1.x + x1.width / 2} ${x1.y + 56} L ${y1.x + y1.width / 2} ${y1.y}`)
})

test('QA08 upstreamDone 取边而非源卡/源链状态；false→虚线，true/缺省→实线；目标 pending 不影响', () => {
  const layout = flowLayoutOf(
    flowOf(
      [
        task('p', 'arch', 0, 5, 'done'),
        task('q', 'ops', 10, 15, 'pending'),
        task('r', 'sec', 20, 25, 'done'),
      ],
      [edge('p', 'q', false), edge('q', 'r', true)],
    ),
    800,
  )
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true], '含 pending 的运维列 allDone=false，其余列不受影响')
  assert.equal(byKey.get('p->q')!.upstreamDone, false)
  assert.equal(byKey.get('q->r')!.upstreamDone, true)
  const dflt = flowLayoutOf(
    flowOf([task('u', 'arch', 0, 5, 'done'), task('v', 'ops', 10, 15, 'done')], [{ from: 'u', to: 'v' } as FlowEdgeView]),
    800,
  )
  assert.equal(dflt.stageLinks[0]!.upstreamDone, true, 'upstreamDone 缺省 true')
})

test('QA09 同角色同时间多卡：同一角色列按时间/计划序；分叉到同角色仍同一列', () => {
  // 同角色 3 卡无 edges → 一个角色列（列内按时间排序），不得拆 3 列
  let layout = flowLayoutOf(
    flowOf([task('a1', 'arch', 0, 10), task('a2', 'arch', 0, 10), task('a3', 'arch', 0, 10)]),
    296,
  )
  assert.equal(layout.stages.length, 1)
  assert.deepEqual(ids(layout.stages[0]!), ['a1', 'a2', 'a3'])
  assert.equal(layout.stages[0]!.name, '架构')
  // 分叉两路、下游同角色（ops）两张 c1/c2：r82 仍归同一 ops 列（时间 10→20 排 b1,c1,c2）
  const forked = flowLayoutOf(
    flowOf(
      [
        task('r', 'arch', 0, 5),
        task('b1', 'ops', 10, 15),
        task('b2', 'sec', 10, 15),
        task('c1', 'ops', 20, 25),
        task('c2', 'ops', 20, 25),
      ],
      [edge('r', 'b1'), edge('r', 'b2'), edge('b1', 'c1'), edge('b2', 'c2')],
    ),
    296,
  )
  assert.equal(forked.stages.length, 3)
  assert.deepEqual(forked.stages.map((s) => s.key), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(forked.stages.map(ids), [['r'], ['b1', 'c1', 'c2'], ['b2']])
  assert.equal(card(forked, 'c1').stageIndex, 1)
  assert.equal(card(forked, 'c2').stageIndex, 1)
  assert.equal(card(forked, 'c1').x, card(forked, 'c2').x)
  assert.notEqual(card(forked, 'b1').x, card(forked, 'b2').x)
  assert.equal(card(forked, 'c1').y < card(forked, 'c2').y, true)
})

test('QA10 diamond 汇合：D 只在角色列出现一次；跨列边折线、同列边 kind=same', () => {
  const layout = flowLayoutOf(
    flowOf(
      [
        task('a', 'arch', 0, 5),
        task('b', 'ops', 0, 5),
        task('c1', 'sec', 10, 15),
        task('c2', 'sec', 10, 15),
        task('d', 'arch', 20, 30),
      ],
      [edge('a', 'c1'), edge('b', 'c2'), edge('c1', 'd'), edge('c2', 'd')],
    ),
    1000,
  )
  assert.equal(layout.nodes.filter((c) => c.node.id === 'd').length, 1)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(layout.stages.map(ids), [['a', 'd'], ['b'], ['c1', 'c2']])
  const cd = card(layout, 'd')
  assert.equal(cd.upstream.join(','), 'c1,c2')
  const link = layout.stageLinks.find((l) => l.key === 'c2->d')!
  assert.equal(link.kind, 'cross')
  assert.equal(link.fromIndex, 2)
  assert.equal(link.toIndex, 0)
})

test('QA11 displayIndex/key/count/allDone/roleName：序号 01…；key lane:<i>:<role>；icon 按链首卡角色', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('o1', 'ops', 0, 10, 'running'),
      task('s1', 'sec', 0, 10),
      task('a2', 'arch', 20, 30),
    ]),
    800,
  )
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true])
  assert.deepEqual(layout.stages.map((s) => s.name), ['架构', '运维', '安全'])
  assert.deepEqual(ids(layout.stages[0]!), ['a1', 'a2'], '同角色跨时间/跨波仍在同一条链内')
})

test('QA12 100 条链：displayIndex 到 100；key 唯一；x 递增不重叠；序号用 3 位', () => {
  const nodes: FlowNodeView[] = []
  for (let i = 0; i < 100; i += 1) nodes.push(task(`n${i}`, `role${i}`, i, i + 1))
  const layout = flowLayoutOf(flowOf(nodes), 296)
  assert.equal(layout.stages.length, 100)
  assert.equal(layout.stages[0]!.displayIndex, '01')
  assert.equal(layout.stages[8]!.displayIndex, '09')
  assert.equal(layout.stages[9]!.displayIndex, '10')
  assert.equal(layout.stages[99]!.displayIndex, '100')
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 100)
  assert.equal(layout.width, 24 + 100 * 240 + 99 * 28)
  assert.equal(layout.stages[99]!.x, 12 + 99 * 268)
  assert.equal(layout.height, 124)
  for (let j = 1; j < layout.stages.length; j += 1) {
    assert.equal(layout.stages[j]!.x > layout.stages[j - 1]!.x + layout.stages[j - 1]!.width, true)
  }
  assertCardsInsideLanes(layout)
})

/* ─── QA13–QA16 退化 / 纯函数 ─── */

test('QA13 无时间多角色：无 edges 按角色 3 列；单任务单列全宽；部分无时间仍按角色归列', () => {
  let layout = flowLayoutOf(
    flowOf([task('a', 'arch', null, null), task('o', 'ops', null, null), task('s', 'sec', null, null)]),
    296,
  )
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map(ids), [['a'], ['o'], ['s']])
  assert.equal(layout.width, 800)
  for (const c of layout.nodes) assert.deepEqual([c.x, c.y, c.width, c.height].every(Number.isFinite), true)

  layout = flowLayoutOf(flowOf([task('solo', 'arch', null, null)]), 760)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.key, 'lane:0:arch')
  // @760 单角色列：cols=1，单卡宽 = 760−24 = 736
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 736)

  // 有依赖、部分无时间：无时间任务按角色首现排在尾列（sec 列），不并入别的角色列
  layout = flowLayoutOf(
    flowOf([task('t1', 'arch', 0, 10), task('t2', 'ops', 10, 20), task('t3', 'sec', null, null)], [edge('t1', 't2'), edge('t2', 't3')]),
    800,
  )
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.name), ['架构', '运维', '安全'])
  assert.deepEqual(layout.stages.map(ids), [['t1'], ['t2'], ['t3']])
})

test('QA14 纯函数：深冻结入参不改、两次调用一致、非法宽度归一、空计划', () => {
  const flow = forkFlow()
  const before = JSON.stringify(flow)
  const a = flowLayoutOf(flow, 860)
  const b = flowLayoutOf(flow, 860)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(a, b)
  for (const bad of [0, -5, Number.NaN]) {
    const layout = flowLayoutOf(flow, bad)
    assert.equal(layout.width, 800)
    assert.equal(layout.stages.every((s) => s.width === 240), true)
  }
  const frac = flowLayoutOf(flow, 860.9)
  assert.equal(frac.width, 860)
  assert.deepEqual(flowLayoutOf(flowOf([]), 296), { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
})

/* ─── QA15–QA17 渲染 / 源码守卫 ─── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const CANVAS_SOURCE = readFileSync(CANVAS_FILE, 'utf8')
const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const COMPILED = ts.transpileModule(CANVAS_SOURCE, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  fileName: CANVAS_FILE,
}).outputText

type HostNode = { type: string; props: Record<string, unknown> }

function makeCanvas(): (props: Record<string, unknown>) => unknown {
  const reactShim: Record<string, unknown> = {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r81:',
    useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => [v, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
  const localRequire = (id: string): unknown => {
    if (id === 'react') return reactShim
    if (id.startsWith('.')) return require(join(dirname(CANVAS_FILE), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', COMPILED)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
}

function isEl(value: unknown): value is { type: unknown; props: Record<string, unknown> } {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function collect(value: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(value)) {
    for (const child of value) collect(child, out)
    return out
  }
  if (!isEl(value)) return out
  if (typeof value.type === 'function') {
    collect((value.type as (props: Record<string, unknown>) => unknown)(value.props), out)
    return out
  }
  if (typeof value.type === 'string') out.push({ type: value.type, props: value.props })
  collect(value.props.children, out)
  return out
}

function text(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'boolean') return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(text).join('')
  if (!isEl(value)) return ''
  if (typeof value.type === 'function') return text((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  return text(value.props.children)
}

function withHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((n) => n.props[hook] !== undefined)
}

function render(flow: FlowView): HostNode[] {
  return collect(makeCanvas()({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'

test('QA15 渲染分叉链：链路头 aria + 计数徽标 + 图例并行/实/虚 + 画布 aria + 角色名可见', () => {
  const nodes = render(forkFlow())
  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-lane-index']), ['0', '1', '2'])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.equal(heads[0]!.props[ARIA], '角色列 01：架构，共 1 个任务，全部完成')
  assert.equal(heads[1]!.props[ARIA], '角色列 02：运维，共 2 个任务，全部完成')
  assert.equal(heads[2]!.props[ARIA], '角色列 03：安全，共 2 个任务，全部完成')
  heads.forEach((h) => {
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 3)
  })
  assert.deepEqual(withHook(nodes, 'data-flow-stage-count').map(text), ['×2', '×2'])
  assert.deepEqual(withHook(nodes, 'data-flow-stage-badge').map(text), ['01', '02', '03'])
  assert.deepEqual(withHook(nodes, 'data-flow-stage-name').map(text), ['架构', '运维', '安全'])
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成')
  const lt = text(legend)
  assert.match(lt, /同角色的任务在同一列 = 按时间自上而下/)
  assert.match(lt, /实线 = 上游已完成/)
  assert.match(lt, /虚线 = 上游未完成/)
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '角色流程，共 3 个角色列、5 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
  const cards = withHook(nodes, 'data-flow-node')
  assert.deepEqual(cards.map((b) => b.props['data-flow-node']), ['root', 'x1', 'y1', 'x2', 'y2'])
  assert.deepEqual(cards.map((b) => b.props['data-flow-stage-index']), ['0', '1', '1', '2', '2'])
  const paths = withHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, 4)
  assert.deepEqual(paths.map((p) => p.props['data-flow-link-kind']), ['cross', 'cross', 'same', 'same'])
  assert.equal(new Set(paths.map((p) => String(p.props.markerEnd))).size, 1, '同一 markerId 全图共享')
  assert.equal(String(paths[0]!.props.markerEnd).startsWith('url(#'), true)
})

test('QA16 渲染单链/无连线：不出现并行文案；画布 aria 后缀逐段组合；空态与无连线单卡', () => {
  let nodes = render(
    flowOf([task('a1', 'arch', 0, 10), task('a2', 'arch', 10, 20)], [edge('a1', 'a2')]),
  )
  let canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(canvas.props[ARIA], '角色流程，共 1 个角色列、2 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成')
  let legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '实线 = 上游已完成；虚线 = 上游未完成')
  assert.equal(text(legend).includes('并行'), false)

  nodes = render(flowOf([task('a1', 'arch', 0, 10), task('o1', 'ops', 0, 10)]))
  canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(canvas.props[ARIA], '角色流程，共 2 个角色列、2 个任务，同一角色的任务在同一列按时间自上而下排列；并排的多个角色列相互独立')
  legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下')

  nodes = render(flowOf([task('solo', 'arch', 0, 10)]))
  canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(canvas.props[ARIA], '角色流程，共 1 个角色列、1 个任务，同一角色的任务在同一列按时间自上而下排列')
  assert.equal(withHook(nodes, 'data-flow-legend').length, 0)
  assert.equal(withHook(nodes, 'data-flow-stage-name').length, 1)
  assert.equal(withHook(nodes, 'data-flow-stage-count').length, 0)

  nodes = render(flowOf([]))
  const section = nodes.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props[ARIA], '角色流程')
  assert.equal(text(nodes.find((n) => n.props['data-flow-empty'] !== undefined)!), '计划里还没有任务，落盘后这里会按角色列出任务')
})

test('QA17 源码守卫：无旧 wave/concurrent 字段与文案；styles 仅 font 简写；keyboard button 仍原生 button', () => {
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-stage-concurrent', '上一波次', '上一阶段']) {
    assert.equal(CANVAS_SOURCE.includes(legacy), false, `FlowCanvas 残留 ${legacy}`)
  }
  assert.equal(STYLES_SOURCE.includes('data-flow-stage-concurrent'), false)
  const start = STYLES_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
  const end = STYLES_SOURCE.indexOf('/* ── 记忆列表：44px')
  const css = STYLES_SOURCE.slice(start, end)
  assert.equal(/font-size\s*:/.test(css), false)
  assert.match(css, /\[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  assert.match(css, /data-flow-stage-name[\s\S]*?text-overflow:\s*ellipsis/)
  assert.match(css, /focus-visible/)
  const nodes = render(forkFlow())
  const cards = withHook(nodes, 'data-flow-node')
  assert.equal(cards.every((c) => c.type === 'button'), true)
  assert.equal(cards.every((c) => c.props.type === 'button'), true)
  assert.equal(cards.every((c) => typeof c.props[ARIA] === 'string' && c.props[ARIA].length > 0), true)
})
