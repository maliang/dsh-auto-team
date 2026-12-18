/**
 * r80 · 迁移（r81 泳道）：并行流转链路分线后的几何 / 连线 / 渲染覆盖。
 *
 * r80 原测「同波次内并行角色块并排（waveBlocks/waveLayout/fromWave/toWave）」已被
 * r81 `docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md` 取代：
 * 这里保留同类覆盖（并排宽度表、宽度退化/横向滚动、单链退化、连线几何、
 * 序号/key/count/allDone、纯函数、渲染 aria/图例/样式守卫），断言全部改为 r81 泳道口径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_CARD_MIN_WIDTH,
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
  FLOW_LANE_ROW_GAP,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const T = new Date(2026, 11, 17, 9, 0, 0).getTime()
const MIN = 60_000
const USAGE = { source: 'provider' as const, text: '2.00K', tokens: { total: 2000 } }

function cardOf(
  id: string,
  roleId: string,
  roleName: string,
  startAt: number | undefined,
  endAt: number | undefined,
  status: TaskStatus = 'done',
): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId,
    roleName,
    column: 0,
    row: 0,
    usage: USAGE,
    duration:
      startAt === undefined
        ? { text: '—', state: 'not-started' }
        : {
            text: '1 分钟',
            state: 'done',
            startAt,
            ...(endAt === undefined ? {} : { endAt, ms: endAt - startAt }),
          },
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: 期望 ${expected}，实际 ${actual}`)
}

function stageByKey(layout: ReturnType<typeof flowLayoutOf>, key: string) {
  const stage = layout.stages.find((s) => s.key === key)
  assert.ok(stage !== undefined, `缺少链路 ${key}`)
  return stage
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
    Object.freeze(value)
  }
  return value
}

function roleOf(j: number): string {
  const roles = ['arch', 'ops', 'sec', 'pm', 'docs']
  return roles[j % roles.length]!
}

/** m 条并行链路（每链 1 卡，无 edges → 按角色分泳道）。 */
function multiRoleFlow(m: number, startAt = T): FlowView {
  const nodes: FlowNodeView[] = []
  for (let j = 0; j < m; j += 1) {
    nodes.push(cardOf(`m${j}`, roleOf(j), `角色${j}`, startAt, startAt + 10 * MIN))
  }
  return flowOf(nodes)
}

/** m 个单卡泳道在各链内加卡数（无 edges 同角色 → 同泳道）。 */
function sizedLanes(counts: number[]): FlowView {
  const nodes: FlowNodeView[] = []
  counts.forEach((count, j) => {
    for (let i = 0; i < count; i += 1) {
      nodes.push(cardOf(`l${j}c${i}`, roleOf(j), `角色${j}`, T + i * MIN, T + i * MIN + 30_000))
    }
  })
  return flowOf(nodes)
}

const ROLE = ['arch', 'ops', 'sec', 'pm', 'docs'] as const
const NAME = ['架构', '运维', '安全', '产品', '文档'] as const

/* ───────────────────────────── 几何 ───────────────────────────── */

test('r80→r81① 三条并行链路 W=800：L=3、链宽 240、x=[12,280,548]、间距 28、三列全顶对齐', () => {
  const layout = flowLayoutOf(multiRoleFlow(3), 800)
  assert.equal(layout.width, 800)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(layout.stages.map((s) => s.laneIndex), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 100, 100])
  assert.equal(layout.height, 124)
  assert.equal(548 + 240, 788, '末链右缘不越界（W-12）')
  // 无 edges → 零连线
  assert.deepEqual(layout.stageLinks, [])
})

test('r80→r81② 链宽字面量表：m=2@560/1000、m=3@1000、m=4@1044/1300、m=5@1312', () => {
  // L=2 @560: C=536 → 精确 (536-28)/2=254；x=[12,294]
  let layout = flowLayoutOf(multiRoleFlow(2), 560)
  assert.deepEqual(layout.stages.map((s) => s.width), [254, 254])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 294])
  // L=2 @1000: C=976 → 精确 474
  layout = flowLayoutOf(multiRoleFlow(2), 1000)
  assert.deepEqual(layout.stages.map((s) => s.width), [474, 474])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 514])
  // L=3 @1000: C=976 → 精确 (976-56)/3=306.6666→306.67；x=[12,346.67,681.33]
  layout = flowLayoutOf(multiRoleFlow(3), 1000)
  near(layout.stages[0]!.width, 306.67, 'L3@1000 w0')
  near(layout.stages[1]!.x, 346.67, 'L3@1000 x1')
  near(layout.stages[2]!.x, 681.33, 'L3@1000 x2')
  near(layout.stages[2]!.x + layout.stages[2]!.width, 988, 'L3@1000 右缘')
  // L=4 @1044: C=1020, minTotal=4*240+3*28=1044 → C=1020<1044 → 横向滚动 24+1044=1068
  layout = flowLayoutOf(multiRoleFlow(4), 1044)
  assert.equal(layout.width, 1068)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240, 240])
  // L=4 @1300: C=1276 ≥1044 → 精确 (1276-84)/4=298；x=[12,338,664,990]
  layout = flowLayoutOf(multiRoleFlow(4), 1300)
  assert.equal(layout.width, 1300)
  assert.deepEqual(layout.stages.map((s) => s.width), [298, 298, 298, 298])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 338, 664, 990])
  // L=5 @1312: C=1288, minTotal=5*240+4*28=1312 → 不够 → 横滚 24+1312=1336, x=12+j*268
  layout = flowLayoutOf(multiRoleFlow(5), 1312)
  assert.equal(layout.width, 1336)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816, 1084])
  // L=5 @1400: C=1376 → 精确 (1376-112)/5=252.8；x=12+j*280.8
  layout = flowLayoutOf(multiRoleFlow(5), 1400)
  near(layout.stages[0]!.width, 252.8, 'L5@1400 w')
  near(layout.stages[0]!.x, 12, 'L5 x0')
  near(layout.stages[1]!.x, 292.8, 'L5 x1')
  near(layout.stages[4]!.x, 1135.2, 'L5 x4')
})

test('r80→r81③ 链高=本链内容；总高=24+最高链高；较矮链不压缩、卡不重叠', () => {
  const layout = flowLayoutOf(sizedLanes([3, 1, 2]), 800) // L=3 → laneW=240 → cols=1
  assert.deepEqual(layout.stages.map((s) => s.count), [3, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.rows), [3, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.height), [16 + 3 * 84, 16 + 84, 16 + 2 * 84])
  assert.equal(layout.stages[0]!.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + 3 * 56 + 2 * FLOW_LANE_ROW_GAP)
  assert.equal(layout.height, 24 + 268)
  assert.equal(layout.stages[1]!.y, 12, '较矮链顶对齐，不被拉伸')
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(rectOverlap(layout.nodes[i]!, layout.nodes[j]!), false)
    }
  }
})

test('r80→r81④ 宽度不足退化：W=296（320px 侧栏路径）三链横向滚动，链内全宽 240/列 1，无重叠', () => {
  const flow = sizedLanes([2, 1, 1])
  const layout = flowLayoutOf(flow, 296)
  assert.equal(layout.width, 24 + 3 * 240 + 2 * 28)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.equal(layout.stages[0]!.nodes[0]!.width, 240)
  assert.equal(layout.stages[0]!.nodes[0]!.x, 12)
  assert.equal(layout.stages[0]!.nodes[1]!.y, 140)
  for (const card of layout.nodes) {
    assert.equal(card.x >= 12, true)
    assert.equal(card.y + card.height <= 12 + 184, true)
  }
})

test('r80→r81⑤ 阈值字面量表：L=2 临界 532、L=3 临界 800、L=4 临界 1068、L=5 临界 1336', () => {
  const cases: Array<[number, number, number, number]> = [
    // [L, 临界宽度, 临界 laneW, 临界 xLast]
    [2, 532, 240, 280],
    [3, 800, 240, 548],
    [4, 1068, 240, 816],
    [5, 1336, 240, 1084],
  ]
  for (const [L, threshold, laneW, xLast] of cases) {
    // 临界：恰好放下，不滚动
    const at = flowLayoutOf(multiRoleFlow(L), threshold)
    assert.equal(at.width, threshold, `L=${L} @${threshold} width`)
    assert.equal(at.stages[0]!.width, laneW, `L=${L} @${threshold} laneW`)
    assert.equal(at.stages[L - 1]!.x, xLast, `L=${L} @${threshold} xLast`)
    // 临界下 1px：横向滚动为最小内容宽 = threshold
    const below = flowLayoutOf(multiRoleFlow(L), threshold - 1)
    assert.equal(below.width, threshold, `L=${L} @${threshold - 1} 滚动宽`)
    assert.deepEqual(below.stages.map((s) => s.x), Array.from({ length: L }, (_, j) => 12 + j * (FLOW_LANE_MIN_WIDTH + FLOW_LANE_GAP)))
    // 临界上 28px：均分每链 +28/L
    const above = flowLayoutOf(multiRoleFlow(L), threshold + 28)
    assert.equal(above.width, threshold + 28, `L=${L} @${threshold + 28} 不滚动`)
    near(above.stages[0]!.width, laneW + 28 / L, `L=${L} @${threshold + 28} laneW`)
  }
})

test('r80→r81⑥ 单角色列基准几何与 2 卡跨角色分列：240/296/509/510/760 的 cols 与 cardW', () => {
  // 1 卡、无 edges
  let layout = flowLayoutOf(flowOf([cardOf('a', 'arch', '架构', T, T + 10 * MIN)]), 296)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.key, 'lane:0:arch')
  assert.equal(layout.stages[0]!.displayIndex, '01')
  assert.equal(layout.stages[0]!.width, 272) // W-24
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 272)
  assert.equal(layout.height, 124)

  // r82：2 卡跨角色（arch/qa）→ 两个角色列；L=2 需 C≥508（W≥532）才并排放得下，否则 240 宽横向滚动。
  const chainNodes = [
    cardOf('t1', 'arch', '架构', T, T + 5 * MIN),
    cardOf('t2', 'qa', '测试', T + 10 * MIN, T + 15 * MIN),
  ]
  layout = flowLayoutOf(flowOf(chainNodes, [edge('t1', 't2')]), 240)
  assert.equal(layout.stages.length, 2)
  assert.equal(layout.width, 532)
  assert.equal(layout.stages[0]!.width, 240)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 240)
  layout = flowLayoutOf(flowOf(chainNodes, [edge('t1', 't2')]), 510)
  assert.equal(layout.width, 532)
  assert.equal(layout.stages[0]!.width, 240)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 240)
  assert.equal(layout.stages[0]!.rows, 1)
  layout = flowLayoutOf(flowOf(chainNodes, [edge('t1', 't2')]), 760)
  assert.equal(layout.stages[0]!.width, 354)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 354)
  assert.equal(layout.stages[0]!.nodes[0]!.x, 12)
  assert.equal(layout.stages[0]!.name, '架构')
  assert.equal(layout.stages[1]!.name, '测试')
  assert.equal(layout.stages[1]!.x, 12 + 354 + 28)
  assert.equal(layout.stages[1]!.nodes[0]!.x, 12 + 354 + 28)
})

test('r80→r81⑦ key/displayIndex/count/allDone/icon：按链首角色；序号 01/02/03；不因跨波同角色合并', () => {
  const flow = flowOf(
    [
      cardOf('a', 'arch', '架构', T, T + 10 * MIN),
      cardOf('b', 'ops', '运维', T, T + 10 * MIN),
      cardOf('c', 'sec', '安全', T, T + 10 * MIN),
    ],
    [],
  )
  const layout = flowLayoutOf(flow, 800)
  layout.stages.forEach((stage, i) => {
    assert.equal(stage.index, i)
    assert.equal(stage.laneIndex, i)
    assert.equal(stage.displayIndex, `0${i + 1}`)
    assert.equal(stage.count, 1)
    assert.equal(stage.allDone, true)
    assert.equal(stage.icon, flowStageIconOf(stage.nodes[0]!.node.roleId ?? stage.nodes[0]!.node.roleName, stage.key))
    assert.equal(stage.name, NAME[i])
    assert.equal(stage.key, `lane:${i}:${ROLE[i]}`)
  })
  // 某链有未完成卡 → 该链 allDone=false，其他链不受影响
  const partial = flowLayoutOf(
    flowOf([
      cardOf('a', 'arch', '架构', T, T + 10 * MIN, 'done'),
      cardOf('b', 'ops', '运维', T, T + 10 * MIN, 'running'),
      cardOf('c', 'sec', '安全', T, T + 10 * MIN, 'done'),
    ]),
    800,
  )
  assert.deepEqual(partial.stages.map((s) => s.allDone), [true, false, true])
})

/* ───────────────────────────── 连线 ───────────────────────────── */

function branchFlow(): FlowView {
  return flowOf(
    [
      cardOf('R', 'pm', '产品', T, T + 5 * MIN),
      cardOf('A', 'arch', '架构', T + 10 * MIN, T + 20 * MIN),
      cardOf('B', 'ops', '运维', T + 10 * MIN, T + 20 * MIN),
      cardOf('C1', 'sec', '安全', T + 30 * MIN, T + 40 * MIN),
      cardOf('C2', 'sec', '安全', T + 30 * MIN, T + 40 * MIN),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('A', 'C1'), edge('B', 'C2')],
  )
}

test('r80→r81⑧ 源列分叉 → 各角色列：R→A、R→B、A→C1、B→C2 全部跨列折线', () => {
  const layout = flowLayoutOf(branchFlow(), 800)
  assert.deepEqual(layout.stages.map((s) => s.nodes.map((c) => c.node.id)), [['R'], ['A'], ['B'], ['C1', 'C2']])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.equal(layout.width, 1068)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual([...byKey.keys()], ['R->A', 'R->B', 'A->C1', 'B->C2'])
  const R = layout.nodes.find((c) => c.node.id === 'R')!
  const A = layout.nodes.find((c) => c.node.id === 'A')!
  const B = layout.nodes.find((c) => c.node.id === 'B')!
  const C1 = layout.nodes.find((c) => c.node.id === 'C1')!
  const l0 = layout.stages[0]!
  const ra = byKey.get('R->A')!
  assert.equal(ra.kind, 'cross')
  assert.equal(ra.fromTask, 'R')
  assert.equal(ra.toTask, 'A')
  assert.equal(ra.fromIndex, 0)
  assert.equal(ra.toIndex, 1)
  assert.equal(ra.upstreamDone, true)
  assert.equal(ra.d, `M ${R.x + R.width} ${R.y + 28} H ${l0.x + l0.width + 14} V ${A.y + 28} H ${A.x}`)
  const rb = byKey.get('R->B')!
  assert.equal(rb.kind, 'cross')
  assert.equal(rb.toIndex, 2)
  assert.equal(rb.d, `M ${R.x + R.width} ${R.y + 28} H ${l0.x + l0.width + 14} V ${B.y + 28} H ${B.x}`)
  const ac = byKey.get('A->C1')!
  assert.equal(ac.kind, 'cross')
  assert.deepEqual([ac.fromIndex, ac.toIndex], [1, 3])
  assert.equal(ac.d, `M ${A.x + A.width} ${A.y + 28} H ${A.x + A.width + 14} V ${C1.y + 28} H ${C1.x}`)
  const C2 = layout.nodes.find((c) => c.node.id === 'C2')!
  const bc = byKey.get('B->C2')!
  assert.equal(bc.kind, 'cross')
  assert.deepEqual([bc.fromIndex, bc.toIndex], [2, 3])
  assert.equal(bc.d, `M ${B.x + B.width} ${B.y + 28} H ${B.x + B.width + 14} V ${C2.y + 28} H ${C2.x}`)
})

test('r80→r81⑨ upstreamDone 取依赖边：边 false → 虚线；源卡 done 不影响；缺省 true', () => {
  const flow = flowOf(
    [
      cardOf('X', 'arch', '架构', T, T + 5 * MIN, 'done'),
      cardOf('Y', 'ops', '运维', T + 10 * MIN, T + 15 * MIN, 'pending'),
      cardOf('Z', 'sec', '安全', T + 20 * MIN, T + 25 * MIN, 'done'),
    ],
    [edge('X', 'Y', false), edge('Y', 'Z', true)],
  )
  const layout = flowLayoutOf(flow, 800)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.equal(byKey.get('X->Y')!.upstreamDone, false)
  assert.equal(byKey.get('Y->Z')!.upstreamDone, true)
  // 角色 Y（ops）有一张 pending → 该角色列 allDone=false；其余列不受影响
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true])
  assert.equal(layout.stages[1]!.name, '运维')
  // 缺省 undefined 视为 true
  const flow2 = flowOf(
    [cardOf('P', 'arch', '架构', T, T + 5 * MIN), cardOf('Q', 'ops', '运维', T + 10 * MIN, T + 15 * MIN)],
    [{ from: 'P', to: 'Q' } as FlowEdgeView],
  )
  assert.equal(flowLayoutOf(flow2, 800).stageLinks[0]!.upstreamDone, true)
})

test('r80→r81⑩ 退化：同角色 3 卡（即便时间窗重叠/跨时间）恒同列不拆；无 edges 同角色仍同列', () => {
  // 同角色 3 卡有依赖链 A→B→C → 1 个角色列 3 卡
  const chainFlow = flowOf(
    [
      cardOf('a', 'arch', '架构', T, T + 10 * MIN),
      cardOf('b', 'arch', '架构', T, T + 10 * MIN),
      cardOf('c', 'arch', '架构', T, T + 10 * MIN),
    ],
    [edge('a', 'b'), edge('b', 'c')],
  )
  let layout = flowLayoutOf(chainFlow, 800)
  assert.equal(layout.stages.length, 1)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['a', 'b', 'c'])
  assert.equal(layout.stages[0]!.name, '架构', '连续相同角色折叠展示')
  assert.equal(layout.stages[0]!.count, 3)
  // 同角色跨波（依赖）仍同链、时间有序；无依赖 → 两条链（各自一条）
  layout = flowLayoutOf(chainFlow, 240)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.row), [0, 1, 2])
  const loose = flowLayoutOf(
    flowOf([
      cardOf('a', 'arch', '架构', T, T + 10 * MIN),
      cardOf('b', 'arch', '架构', T + 20 * MIN, T + 30 * MIN),
    ]),
    800,
  )
  assert.equal(loose.stages.length, 1, '无 edges 且同角色 → 同一条角色链，按时间排序')
  assert.deepEqual(loose.stages[0]!.nodes.map((c) => c.node.id), ['a', 'b'])
})

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('r80→r81⑪ 宽度归一化：<240/NaN/负值按 240；296.9 取 296；L=2@240 横向滚动 532', () => {
  for (const bad of [0, -100, Number.NaN, Number.NEGATIVE_INFINITY]) {
    const layout = flowLayoutOf(multiRoleFlow(2), bad)
    assert.equal(layout.width, 532)
    assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  }
  const frac = flowLayoutOf(multiRoleFlow(1), 296.9)
  assert.equal(frac.width, 296)
  assert.equal(frac.stages[0]!.width, 272)
  assert.equal(flowLayoutOf(multiRoleFlow(2), 240).width, 532)
})

test('r80→r81⑫ 纯函数：冻结入参不改、两次结果 deepEqual、nodes=stages 展平、空计划精确形状', () => {
  const flow = deepFreeze(branchFlow())
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 800)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(flowLayoutOf(flow, 800), first)
  assert.deepEqual(
    layoutIds(first),
    first.stages.flatMap((s) => s.nodes.map((c) => c.node.id)),
  )
  assert.equal(new Set(layoutIds(first)).size, 5)
  assert.equal(first.nodes.length, 5)
  assert.deepEqual(flowLayoutOf(flowOf([]), 296), {
    width: 296,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
})

function layoutIds(layout: ReturnType<typeof flowLayoutOf>): string[] {
  return layout.nodes.map((c) => c.node.id)
}

/* ───────────────────────────── 渲染 / 样式 ───────────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const CANVAS_SOURCE = readFileSync(CANVAS_FILE, 'utf8')
const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const COMPILED_CANVAS = ts.transpileModule(CANVAS_SOURCE, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
  fileName: CANVAS_FILE,
}).outputText

type HostNode = { type: string; props: Record<string, unknown> }

function makeCanvas(width: number): (props: Record<string, unknown>) => unknown {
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
  new Function('require', 'module', 'exports', COMPILED_CANVAS)(localRequire, moduleShim, moduleShim.exports)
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
  if (typeof value.type === 'function') {
    return text((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  }
  return text(value.props.children)
}

function withHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((n) => n.props[hook] !== undefined)
}

function render(flow: FlowView, width: number): HostNode[] {
  return collect(makeCanvas(width)({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'

test('r80→r81⑬ 渲染 3 角色列 W=800：data-flow-lane-index、角色列头 aria、图例、画布 aria、无旧字段', () => {
  // FlowCanvas 的 useState(0) 在 shim 下固定用 296 布局 → L=3 横滚 800
  const width = 296
  const nodes = render(multiRoleFlow(3), width)
  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), ['lane:0:arch', 'lane:1:ops', 'lane:2:sec'])
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-lane-index']), ['0', '1', '2'])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.equal(heads.length, 3)
  heads.forEach((h, i) => {
    assert.equal(h.props[ARIA], `角色列 0${i + 1}：角色${i}，共 1 个任务，全部完成`)
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 3)
  })
  const names = withHook(nodes, 'data-flow-stage-name')
  assert.deepEqual(names.map(text), ['角色0', '角色1', '角色2'])
  assert.equal(withHook(nodes, 'data-flow-stage-count').length, 0, 'count=1 不渲染数量徽标')
  assert.deepEqual(withHook(nodes, 'data-flow-stage-badge').map(text), ['01', '02', '03'])
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '角色流程，共 3 个角色列、3 个任务，同一角色的任务在同一列按时间自上而下排列；并排的多个角色列相互独立',
  )
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下')
  assert.equal(text(legend), '同角色的任务在同一列 = 按时间自上而下')
  const all = JSON.stringify(nodes.map((n) => n.props))
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-stage-concurrent', '上一波次', '同时']) {
    assert.equal(all.includes(legacy), false, `渲染不得残留 ${legacy}`)
  }
  assert.equal(divCount(nodes.filter((n) => n.props['data-flow-viewport'] !== undefined)), 1)
})

function divCount(nodes: HostNode[]): number {
  return nodes.length
}

test('r80→r81⑭ 渲染带连线 W=296：path 在卡前、data-flow-link-* 属性、实虚 marker、角色列计数徽标', () => {
  const nodes = render(branchFlow(), 296)
  const paths = withHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, 4)
  assert.equal(paths[0]!.type, 'path')
  assert.equal(paths[0]!.props['data-flow-link-kind'], 'cross')
  assert.equal(paths[0]!.props['data-flow-link-from'], 'R')
  assert.equal(paths[0]!.props['data-flow-link-to'], 'A')
  assert.equal(paths[0]!.props['data-upstream-done'], 'true')
  assert.equal(String(paths[0]!.props.markerEnd).startsWith('url(#'), true)
  const pathIndex = nodes.indexOf(paths[0]!)
  const cardIndex = nodes.findIndex((n) => n.type === 'button' && n.props['data-flow-node'] !== undefined)
  assert.ok(pathIndex >= 0 && cardIndex > pathIndex)
  const counts = withHook(nodes, 'data-flow-stage-count')
  assert.deepEqual(counts.map(text), ['×2'])
  const cards = withHook(nodes, 'data-flow-node')
  assert.deepEqual(cards.map((b) => b.props['data-flow-node']), ['R', 'A', 'B', 'C1', 'C2'])
  assert.deepEqual(cards.map((b) => b.props['data-flow-stage-index']), ['0', '1', '2', '3', '3'])
  // 每条链的卡头有可见角色名
  assert.equal(text(nodes.find((n) => n.props['data-flow-node'] === 'A')!).includes('架构'), true)
  // 图例：并行 + 实线 + 虚线
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成')
  const legendText = text(legend)
  assert.match(legendText, /同角色的任务在同一列 = 按时间自上而下/)
  assert.match(legendText, /实线 = 上游已完成/)
  assert.match(legendText, /虚线 = 上游未完成/)
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '角色流程，共 4 个角色列、5 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
})

test('r80→r81⑮ 渲染单角色列：无图例；空态文案；样式守卫（font 简写、overflow hidden、无 concurrent）', () => {
  const single = render(
    flowOf([cardOf('only', 'arch', '架构', T, T + 5 * MIN)]),
    296,
  )
  assert.equal(withHook(single, 'data-flow-legend').length, 0)
  const emptyNodes = render(flowOf([]), 296)
  const section = emptyNodes.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props[ARIA], '角色流程')
  const p = emptyNodes.find((n) => n.props['data-flow-empty'] !== undefined)!
  assert.equal(text(p), '计划里还没有任务，落盘后这里会按角色列出任务')

  const start = STYLES_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
  const end = STYLES_SOURCE.indexOf('/* ── 记忆列表：44px')
  const css = STYLES_SOURCE.slice(start, end)
  assert.equal(STYLES_SOURCE.includes('data-flow-stage-concurrent'), false)
  assert.equal(/font-size\s*:/.test(css), false, 'flow 段不允许 font-size')
  assert.match(css, /\[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-stage-concurrent', '上一波次', '上一阶段']) {
    assert.equal(CANVAS_SOURCE.includes(legacy), false, `FlowCanvas 不得残留 ${legacy}`)
  }
})
