/**
 * r81 · 实现方测试：流程图按并行流转链路分线（泳道）。
 *
 * 口径：docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md。
 * 直接调纯函数 flowLayoutOf 锁定链路归属/几何/连线；FlowCanvas 用最小 React shim 求值元素树。
 *
 * 核心用户场景：A(前端)→C1(测试)、B(后端)→C2(测试)，C1/C2 同角色同列？不 —— 两张卡必须
 * 分属两条独立链路、x 不同、绝不合并到同一泳道。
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
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
  FLOW_LANE_ROW_GAP,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

const T = 1_700_000_000_000
const MIN = 60_000

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const startAt = opts.startAt
  const endAt = opts.endAt
  return {
    id,
    title: `任务 ${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration:
      startAt === undefined
        ? { state: 'not-started', text: '—' }
        : {
            state: 'done',
            text: '1 分钟',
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

function near(actual: number, expected: number, label: string, eps = 0.011): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: 期望 ${expected}，实际 ${actual}`)
}

function idsOf(stage: { nodes: Array<{ node: { id: string } }> }): string[] {
  return stage.nodes.map((c) => c.node.id)
}

function cardOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card !== undefined, `缺少卡片 ${id}`)
  return card
}

function stageOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const card = cardOf(layout, id)
  const stage = layout.stages.find((s) => s.key === card.stageKey)
  assert.ok(stage !== undefined, `缺少泳道 ${card.stageKey}`)
  return stage
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.01 &&
    b.x < a.x + a.width - 0.01 &&
    a.y < b.y + b.height - 0.01 &&
    b.y < a.y + a.height - 0.01
  )
}

/* ─────────── 用户核心场景 A：A→C1、B→C2（C1/C2 同角色） ─────────── */

function scenarioA(): FlowView {
  return flowOf(
    [
      nodeOf('A', { roleId: 'frontend', roleName: '前端', startAt: T, endAt: T + 10 * MIN }),
      nodeOf('B', { roleId: 'backend', roleName: '后端', startAt: T, endAt: T + 10 * MIN }),
      nodeOf('C1', { roleId: 'qa', roleName: '测试', startAt: T + 20 * MIN, endAt: T + 30 * MIN }),
      nodeOf('C2', { roleId: 'qa', roleName: '测试', startAt: T + 20 * MIN, endAt: T + 30 * MIN }),
    ],
    [edge('A', 'C1'), edge('B', 'C2')],
  )
}

test('r81 用户场景 A：A→C1 与 B→C2 分流；同角色 C1/C2 归同一角色列不拆列', () => {
  const layout = flowLayoutOf(scenarioA(), 800)
  // r82：按角色分列——前端[A] / 后端[B] / 测试[C1,C2]；列序按首次出现（时间→计划序）。
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map(idsOf), [['A'], ['B'], ['C1', 'C2']])
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:frontend', 'lane:1:backend', 'lane:2:qa'])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.laneIndex), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.name), ['前端', '后端', '测试'])
  assert.deepEqual(layout.stages.map((s) => s.laneRoles), [['前端'], ['后端'], ['测试']])
  // L=3 @800 恰好放下：laneW=240，x=[12,280,548]
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.equal(layout.width, 800)
  const c1 = cardOf(layout, 'C1')
  const c2 = cardOf(layout, 'C2')
  assert.equal(c1.stageIndex, 2)
  assert.equal(c2.stageIndex, 2)
  assert.equal(c1.x, c2.x, '同角色 C1/C2 同一列同 x')
  assert.equal(c2.y > c1.y, true, '同列内按时间/计划序自上而下')
  // 跨角色连线：A(列0)→C1(列2)、B(列1)→C2(列2)，走列间隙中线折线
  const ax = cardOf(layout, 'A')
  const bx = cardOf(layout, 'B')
  assert.equal(layout.stageLinks.length, 2)
  const linkA = layout.stageLinks.find((l) => l.key === 'A->C1')!
  const linkB = layout.stageLinks.find((l) => l.key === 'B->C2')!
  assert.equal(linkA.kind, 'cross')
  assert.equal(linkA.fromTask, 'A')
  assert.equal(linkA.toTask, 'C1')
  assert.equal(linkA.fromIndex, 0)
  assert.equal(linkA.toIndex, 2)
  assert.equal(linkB.kind, 'cross')
  assert.equal(linkB.fromIndex, 1)
  assert.equal(linkB.toIndex, 2)
  const g0 = round2(layout.stages[0]!.x + layout.stages[0]!.width + FLOW_LANE_GAP / 2)
  const g1 = round2(layout.stages[1]!.x + layout.stages[1]!.width + FLOW_LANE_GAP / 2)
  assert.equal(linkA.d, `M ${round2(ax.x + ax.width)} ${round2(ax.y + 28)} H ${g0} V ${round2(c1.y + 28)} H ${round2(c1.x)}`)
  assert.equal(linkB.d, `M ${round2(bx.x + bx.width)} ${round2(bx.y + 28)} H ${g1} V ${round2(c2.y + 28)} H ${round2(c2.x)}`)
})

test('r81 用户场景 B：R 分叉到 A/B，A→C1、B→C2；四角色列（产品/前端/后端/测试）', () => {
  const flow = flowOf(
    [
      nodeOf('R', { roleId: 'pm', roleName: '产品', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('A', { roleId: 'frontend', roleName: '前端', startAt: T + 10 * MIN, endAt: T + 20 * MIN }),
      nodeOf('B', { roleId: 'backend', roleName: '后端', startAt: T + 10 * MIN, endAt: T + 20 * MIN }),
      nodeOf('C1', { roleId: 'qa', roleName: '测试', startAt: T + 30 * MIN, endAt: T + 40 * MIN }),
      nodeOf('C2', { roleId: 'qa', roleName: '测试', startAt: T + 30 * MIN, endAt: T + 40 * MIN }),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('A', 'C1'), edge('B', 'C2')],
  )
  // 4 个角色列 @800 放不下 → 240 宽横向滚动 1068（24+4*240+3*28）。
  const layout = flowLayoutOf(flow, 800)
  assert.deepEqual(layout.stages.map(idsOf), [['R'], ['A'], ['B'], ['C1', 'C2']])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240, 240])
  assert.equal(layout.width, 1068)
  assert.equal(layout.stages[0]!.cols, 1)
  // 全部为跨列折线：R→A 0→1、R→B 0→2、A→C1 1→3、B→C2 2→3。
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual([...byKey.keys()], ['R->A', 'R->B', 'A->C1', 'B->C2'])
  assert.equal(byKey.get('R->A')!.kind, 'cross')
  assert.equal(byKey.get('R->B')!.kind, 'cross')
  assert.equal(byKey.get('A->C1')!.kind, 'cross')
  assert.equal(byKey.get('B->C2')!.kind, 'cross')
  assert.equal(byKey.get('R->A')!.fromIndex, 0)
  assert.equal(byKey.get('R->A')!.toIndex, 1)
  assert.equal(byKey.get('R->B')!.toIndex, 2)
  assert.deepEqual([byKey.get('A->C1')!.fromIndex, byKey.get('A->C1')!.toIndex], [1, 3])
  assert.deepEqual([byKey.get('B->C2')!.fromIndex, byKey.get('B->C2')!.toIndex], [2, 3])
  assert.equal(cardOf(layout, 'C1').stageIndex, 3)
  assert.equal(cardOf(layout, 'C2').stageIndex, 3)
  assert.equal(cardOf(layout, 'C1').x, cardOf(layout, 'C2').x)
  const r = cardOf(layout, 'R')
  // R→A 跨线：源右缘中点 → 走廊中线 (12+240+14=266) → 目标左缘中点。
  assert.equal(byKey.get('R->A')!.d, `M ${round2(r.x + r.width)} ${round2(r.y + 28)} H 266 V ${round2(cardOf(layout, 'A').y + 28)} H 280`)
})

test('r81 diamond 汇合：D 在文档列只出现一次，四条边全跨列走列间隙走廊', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'frontend', roleName: '前端', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'backend', roleName: '后端', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('C1', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('C2', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('D', { roleId: 'docs', roleName: '文档', startAt: T + 20 * MIN, endAt: T + 30 * MIN }),
    ],
    [edge('A', 'C1'), edge('B', 'C2'), edge('C1', 'D'), edge('C2', 'D')],
  )
  const layout = flowLayoutOf(flow, 1000)
  // 4 角色列（前端/后端/测试/文档）@1000 放不下 → x=[12,280,548,816]，宽 240，整图 1068。
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:frontend', 'lane:1:backend', 'lane:2:qa', 'lane:3:docs'])
  assert.deepEqual(layout.stages.map(idsOf), [['A'], ['B'], ['C1', 'C2'], ['D']])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240, 240])
  assert.equal(layout.width, 1068)
  const d = cardOf(layout, 'D')
  assert.equal(d.stageIndex, 3, 'D 归文档角色列')
  assert.equal(layout.nodes.filter((c) => c.node.id === 'D').length, 1)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.equal(byKey.get('A->C1')!.kind, 'cross')
  assert.deepEqual([byKey.get('A->C1')!.fromIndex, byKey.get('A->C1')!.toIndex], [0, 2])
  assert.equal(byKey.get('B->C2')!.kind, 'cross')
  assert.deepEqual([byKey.get('B->C2')!.fromIndex, byKey.get('B->C2')!.toIndex], [1, 2])
  assert.equal(byKey.get('C1->D')!.kind, 'cross')
  assert.deepEqual([byKey.get('C1->D')!.fromIndex, byKey.get('C1->D')!.toIndex], [2, 3])
  const cross = byKey.get('C2->D')!
  assert.equal(cross.kind, 'cross')
  assert.equal(cross.fromIndex, 2)
  assert.equal(cross.toIndex, 3)
  const c2 = cardOf(layout, 'C2')
  const g2 = round2(layout.stages[2]!.x + layout.stages[2]!.width + FLOW_LANE_GAP / 2)
  assert.equal(
    cross.d,
    `M ${round2(c2.x + c2.width)} ${round2(c2.y + 28)} H ${g2} V ${round2(d.y + 28)} H ${round2(d.x)}`,
  )
  // D 的上游仍是两条入边（按 flow.edges 原顺序）
  assert.deepEqual(d.upstream, ['C1', 'C2'])
})

test('r81 汇入同一张卡：C 只出现一次；两条父边都从开发列跨到测试列', () => {
  const flow = flowOf(
    [
      nodeOf('P1', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('P2', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('C', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 20 * MIN }),
    ],
    [edge('P1', 'C'), edge('P2', 'C')],
  )
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.nodes.filter((c) => c.node.id === 'C').length, 1)
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map(idsOf), [['P1', 'P2'], ['C']])
  const c = cardOf(layout, 'C')
  assert.equal(c.stageIndex, 1, 'C 归测试角色列')
  assert.deepEqual(c.upstream, ['P1', 'P2'])
  assert.equal(layout.stageLinks.find((l) => l.key === 'P1->C')!.kind, 'cross')
  assert.deepEqual([layout.stageLinks.find((l) => l.key === 'P1->C')!.fromIndex, layout.stageLinks.find((l) => l.key === 'P1->C')!.toIndex], [0, 1])
  const link = layout.stageLinks.find((l) => l.key === 'P2->C')!
  assert.equal(link.kind, 'cross')
  assert.equal(link.fromIndex, 0)
  assert.equal(link.toIndex, 1)
})

/* ─────────── 分叉多孩子 / 顺序链 / 同角色跨波 ─────────── */

test('r81 分叉多孩子：R 的 3 个孩子各自新开链路；A2 并入 A 所在链路', () => {
  const flow = flowOf(
    [
      nodeOf('R', { roleId: 'pm', roleName: '产品', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('A', { roleId: 'frontend', roleName: '前端', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('B', { roleId: 'backend', roleName: '后端', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('C', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('A2', { roleId: 'frontend', roleName: '前端', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('R', 'C'), edge('A', 'A2')],
  )
  const layout = flowLayoutOf(flow, 1000)
  assert.deepEqual(layout.stages.map(idsOf), [['R'], ['A', 'A2'], ['B'], ['C']])
  assert.equal(layout.stages.length, 4)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.equal(byKey.get('R->A')!.kind, 'cross')
  assert.equal(byKey.get('R->B')!.kind, 'cross')
  assert.equal(byKey.get('R->C')!.kind, 'cross')
  assert.equal(byKey.get('A->A2')!.kind, 'same')
  // A2 在 A 所在链路（index 1）第二行。
  assert.equal(cardOf(layout, 'A2').stageIndex, 1)
})

test('r81 顺序链按角色分列：R→A→B→C 得开发列[R,B]与测试列[A,C]，同角色同列不拆', () => {
  const timed = flowOf(
    [
      nodeOf('R', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('A', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('B', { roleId: 'dev', roleName: '开发', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
      nodeOf('C', { roleId: 'qa', roleName: '测试', startAt: T + 30 * MIN, endAt: T + 35 * MIN }),
    ],
    [edge('R', 'A'), edge('A', 'B'), edge('B', 'C')],
  )
  const layout = flowLayoutOf(timed, 510)
  // L=2 @510 放不下 → 240 宽横向滚动 532；x=[12,280]
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map(idsOf), [['R', 'B'], ['A', 'C']])
  assert.equal(layout.stages[0]!.key, 'lane:0:dev')
  assert.equal(layout.stages[1]!.key, 'lane:1:qa')
  assert.equal(layout.stages[0]!.laneIndex, 0)
  assert.deepEqual(layout.stages.map((s) => s.name), ['开发', '测试'])
  assert.deepEqual(layout.stages.map((s) => s.laneRoles), [['开发'], ['测试']])
  assert.equal(layout.width, 532)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  // r82：角色列恒单列纵向（cols=1）
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.rows, 2)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [1, 0]])
  assert.deepEqual(layout.stages[1]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [1, 0]])
  assert.equal(layout.stageLinks.length, 3)
  assert.deepEqual(
    layout.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex]),
    [['R->A', 'cross', 0, 1], ['A->B', 'cross', 1, 0], ['B->C', 'cross', 0, 1]],
  )
  // 同角色 B/B2 同列（同 x、上下按计划序），不拆列。
  const twoChains = flowOf(
    [
      nodeOf('A', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('B2', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
    ],
    [edge('A', 'B')],
  )
  const split = flowLayoutOf(twoChains, 800)
  assert.deepEqual(split.stages.map(idsOf), [['A'], ['B', 'B2']])
  assert.equal(cardOf(split, 'B').stageIndex, cardOf(split, 'B2').stageIndex)
  assert.equal(cardOf(split, 'B').x, cardOf(split, 'B2').x)
  assert.equal(cardOf(split, 'B2').y > cardOf(split, 'B').y, true)
})

test('r81 孤立/无有效边任务归角色列；环不死循环且每任务恰出现一次', () => {
  // 只有 A→B 一条边，C 是孤立任务（无父无子）→ 新开一条链路。
  const isolated = flowLayoutOf(
    flowOf(
      [
        nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
        nodeOf('B', { roleId: 'qa', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
        nodeOf('C', { roleId: 'qa', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
      ],
      [edge('A', 'B')],
    ),
    800,
  )
  assert.deepEqual(isolated.stages.map(idsOf), [['A'], ['B', 'C']])

  const cycle = flowOf(
    [
      nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('C', { roleId: 'dev', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
    ],
    [edge('A', 'B'), edge('B', 'C'), edge('C', 'A')],
  )
  const cyc = flowLayoutOf(cycle, 800)
  assert.equal(cyc.nodes.length, 3)
  assert.equal(new Set(cyc.nodes.map((c) => c.node.id)).size, 3)
  assert.equal(cyc.stageLinks.length, 3)
  assert.equal(cyc.stages.length >= 1 && cyc.stages.every((s) => s.nodes.length >= 1), true)
  for (const link of cyc.stageLinks) assert.equal(/NaN|Infinity/.test(link.d), false)
  for (const stage of cyc.stages) {
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.equal(Number.isFinite(stage[key as 'x' | 'y' | 'width' | 'height']), true)
    }
  }
})

/* ─────────── 退化：无 edges / 无依赖 / 无时间 / 缺角色 ─────────── */

test('r81 退化：无 edges / 缺 edges / 非数组 → 按角色分列，stageLinks=[]，输出一致', () => {
  const nodes = [
    nodeOf('u1', { roleId: 'dev', roleName: '开发', startAt: T + 20 * MIN, endAt: T + 30 * MIN }),
    nodeOf('u2', { roleId: 'qa', roleName: '测试', startAt: T, endAt: T + 5 * MIN }),
    nodeOf('u3', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
    nodeOf('u4', { roleId: 'frontend', roleName: '前端' }),
  ]
  const emptyEdges = flowLayoutOf(flowOf(nodes, []), 800)
  // 角色列序 = 时间序（startAt→endAt→计划序）扫描首次出现：u2 qa@T(plan1) → u3 dev@T(plan2) → u4 frontend(无时间)；
  // 列内同样按时间排序，无时间排在列末。
  assert.deepEqual(emptyEdges.stages.map((s) => s.key), ['lane:0:qa', 'lane:1:dev', 'lane:2:frontend'])
  assert.deepEqual(emptyEdges.stages.map(idsOf), [['u2'], ['u3', 'u1'], ['u4']])
  assert.deepEqual(emptyEdges.stageLinks, [])
  // 3 个角色列 @800 → 恰好放下 laneW=240 x=[12,280,548]
  assert.deepEqual(emptyEdges.stages.map((s) => s.x), [12, 280, 548])
  assert.equal(emptyEdges.width, 800)

  const undefinedEdges = flowLayoutOf({ ...flowOf(nodes), edges: undefined as unknown as FlowEdgeView[] }, 800)
  assert.deepEqual(undefinedEdges, emptyEdges)
  const nonArray = flowLayoutOf({ ...flowOf(nodes), edges: 'nope' as unknown as FlowEdgeView[] }, 800)
  assert.deepEqual(nonArray, emptyEdges)
})

test('r81 并列根（无 edges、3 个不同角色）：3 列并排、x 递增、序号 01/02/03、图例只显示并行段', () => {
  const flow = flowOf([
    nodeOf('A', { roleId: 'frontend', roleName: '前端', startAt: T, endAt: T + 5 * MIN }),
    nodeOf('B', { roleId: 'backend', roleName: '后端', startAt: T, endAt: T + 5 * MIN }),
    nodeOf('C', { roleId: 'qa', roleName: '测试', startAt: T, endAt: T + 5 * MIN }),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.deepEqual(layout.stages.map((s) => s.laneIndex), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id)), layout.nodes.map((c) => c.node.id))
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['A', 'B', 'C'])
})

test('r81 缺角色兜底与空串：roleName 回退、都缺用 FLOW_ROLE_FALLBACK 合并同一泳道', () => {
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('a', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('b', { roleName: '仅名称', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('c', { startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
      nodeOf('d', { roleName: '仅名称', startAt: T + 30 * MIN, endAt: T + 35 * MIN }),
    ]),
    800,
  )
  assert.deepEqual(layout.stages.map((s) => s.key), [`lane:0:dev`, 'lane:1:仅名称', `lane:2:${FLOW_ROLE_FALLBACK}`])
  assert.deepEqual(layout.stages.map(idsOf), [['a'], ['b', 'd'], ['c']])
  assert.equal(layout.nodes.length, 4)
  assert.equal(layout.stages[1]!.roleId, undefined)
  assert.equal(layout.stages[2]!.name, FLOW_ROLE_FALLBACK)
})

test('r81 无时间/部分无时间：仍按角色归列，无时间排在所在列末尾、无 NaN', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', roleName: '测试', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('C', { roleId: 'dev', roleName: '开发' }), // 无时间叶子，靠依赖归到 B 的链路末尾
    ],
    [edge('A', 'B'), edge('B', 'C')],
  )
  const layout = flowLayoutOf(flow, 800)
  // dev 列 [A(T), C(无时间)]；qa 列 [B(T+10)]
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:dev', 'lane:1:qa'])
  assert.deepEqual(layout.stages.map(idsOf), [['A', 'C'], ['B']])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['A', 'C'], '无时间任务排在所在角色列末尾')
  for (const c of layout.nodes) {
    assert.equal([c.x, c.y, c.width, c.height].every((v) => Number.isFinite(v)), true)
  }
  // 全部无时间：按 planIndex 稳定排序（C, A, B）→ qa 列[C, B]、dev 列[A]
  const untimed = flowLayoutOf(
    flowOf(
      [
        nodeOf('C', { roleId: 'qa' }),
        nodeOf('A', { roleId: 'dev' }),
        nodeOf('B', { roleId: 'qa' }),
      ],
      [edge('A', 'B'), edge('B', 'C')],
    ),
    800,
  )
  assert.deepEqual(untimed.stages.map((s) => s.key), ['lane:0:qa', 'lane:1:dev'])
  assert.deepEqual(untimed.stages.map(idsOf), [['C', 'B'], ['A']])
})

/* ─────────── 状态 / 过滤 / key / 纯函数 ─────────── */

test('r81 cancelled/skipped/allDone/upstreamDone：状态不丢卡，allDone 只认 done，upstreamDone 取边', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'dev', roleName: '开发', status: 'done', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', roleName: '测试', status: 'cancelled', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('C', { roleId: 'dev', roleName: '开发', status: 'skipped', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
    ],
    [edge('A', 'B', false), edge('B', 'C')],
  )
  const layout = flowLayoutOf(flow, 800)
  // dev 列 [A, C(skipped)]；qa 列 [B(cancelled)] —— cancelled/skipped 仍保留在角色列内
  assert.deepEqual(layout.stages.map(idsOf), [['A', 'C'], ['B']], 'cancelled/skipped 仍保留在所属角色列')
  assert.equal(layout.stages[0]!.count, 2)
  assert.equal(layout.stages[0]!.allDone, false, 'skipped 不算 done')
  assert.equal(layout.stages[1]!.allDone, false, 'cancelled 不算 done')
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.equal(byKey.get('A->B')!.upstreamDone, false, '边 upstreamDone=false 即使源卡 done 也是虚线')
  assert.equal(byKey.get('B->C')!.upstreamDone, true)
  // upstreamDone undefined 缺省为 true
  const defaultDone = flowLayoutOf(
    flowOf(
      [nodeOf('X', { roleId: 'dev' }), nodeOf('Y', { roleId: 'qa' })],
      [{ from: 'X', to: 'Y', upstreamDone: undefined as unknown as boolean }],
    ),
    800,
  )
  assert.equal(defaultDone.stageLinks[0]!.upstreamDone, true)
})

test('r81 有效边过滤：自环/悬空/重复不产生重复连线，顺序=首次出现序，upstream 仍按原始规则', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
    ],
    [
      edge('A', 'A'),
      edge('A', 'ghost'),
      edge('ghost', 'A'),
      edge('A', 'B', false),
      edge('A', 'B', true),
      edge('B', 'B'),
    ],
  )
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.stageLinks.length, 1)
  const link = layout.stageLinks[0]!
  assert.equal(link.key, 'A->B')
  assert.equal(link.upstreamDone, false, '重复 (from,to) 保留首次出现的 upstreamDone')
  assert.equal(link.fromTask, 'A')
  assert.equal(link.toTask, 'B')
  // upstream/upstreamPending 仍按原始口径（不因去重改变）：A→B 两条 + 悬空 ghost→A 被忽略。
  assert.deepEqual(cardOf(layout, 'B').upstream, ['A', 'A'])
  assert.equal(cardOf(layout, 'B').upstreamPending, 1)
})

test('r81 key/displayIndex/count/allDone/展平顺序：全局唯一、与所属 stage 一致', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('B', { roleId: 'qa', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('C', { roleId: 'dev', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('D', { roleId: 'dev', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
    ],
    [edge('A', 'C'), edge('B', 'D')],
  )
  const layout = flowLayoutOf(flow, 1000)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, layout.stages.length)
  layout.stages.forEach((stage, i) => {
    assert.equal(stage.index, i)
    assert.equal(stage.laneIndex, i)
    assert.equal(stage.displayIndex, String(i + 1).padStart(2, '0'))
    assert.equal(stage.count, stage.nodes.length)
    assert.equal(stage.allDone, stage.nodes.every((c) => c.node.status === 'done'))
    assert.equal(stage.key, `lane:${i}:${stage.nodes[0]!.node.roleId ?? stage.nodes[0]!.node.roleName ?? FLOW_ROLE_FALLBACK}`)
    for (const card of stage.nodes) {
      assert.equal(card.stageKey, stage.key)
      assert.equal(card.stageIndex, i)
    }
  })
  assert.equal(new Set(layout.nodes.map((c) => c.node.id)).size, layout.nodes.length)
  assert.deepEqual(
    layout.nodes.map((c) => c.node.id),
    layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id)),
  )
  // r82：dev 列 [A, C, D]（C,D 同刻按计划序）、qa 列 [B]；列序按时间扫描首现 dev(A@T,plan0) → qa(B@T,plan1)
  assert.deepEqual(layout.stages.map(idsOf), [['A', 'C', 'D'], ['B']])
})

/* ─────────── 宽度、几何与连线 ─────────── */

function laneFlow(count: number): FlowView {
  const nodes: FlowNodeView[] = []
  const edges: FlowEdgeView[] = []
  for (let i = 0; i < count; i += 1) {
    nodes.push(nodeOf(`r${i}`, { roleId: `role${i}`, roleName: `角色${i}`, startAt: T + i * MIN, endAt: T + i * MIN + 10 }))
    nodes.push(nodeOf(`s${i}`, { roleId: `role${i}`, roleName: `角色${i}`, startAt: T + (i + count) * MIN, endAt: T + (i + count) * MIN + 10 }))
    edges.push(edge(`r${i}`, `s${i}`))
  }
  return flowOf(nodes, edges)
}

test('r81 宽度与几何公式：L=1..4 × W=[0,NaN,100,240,296,320,509,510,532,560,760,800,1000]', () => {
  for (const raw of [0, Number.NaN, 100, 240, 296, 320, 509, 510, 532, 560, 760, 800, 1000]) {
    const W = Number.isFinite(raw) ? Math.max(240, Math.floor(raw)) : 240
    const C = W - 24
    for (const L of [1, 2, 3, 4]) {
      const flow = laneFlow(L)
      const layout = flowLayoutOf(flow, raw)
      let laneW: number
      let contentW = W
      let exact: number
      if (L === 1) {
        laneW = C
        exact = C
      } else {
        const minTotal = L * FLOW_LANE_MIN_WIDTH + (L - 1) * FLOW_LANE_GAP
        if (C >= minTotal) {
          exact = (C - (L - 1) * FLOW_LANE_GAP) / L
          laneW = round2(exact)
        } else {
          exact = FLOW_LANE_MIN_WIDTH
          laneW = FLOW_LANE_MIN_WIDTH
          contentW = 24 + L * FLOW_LANE_MIN_WIDTH + (L - 1) * FLOW_LANE_GAP
        }
      }
      assert.equal(layout.width, contentW, `W=${raw} L=${L} width`)
      assert.equal(layout.stages.length, L)
      layout.stages.forEach((stage, j) => {
        near(stage.width, laneW, `W=${raw} L=${L} lane ${j} width`)
        near(stage.x, round2(12 + j * (exact + FLOW_LANE_GAP)), `W=${raw} L=${L} lane ${j} x`)
        assert.equal(stage.y, 12)
        assert.equal(stage.headWidth, laneW)
        assert.equal(stage.headHeight, 36)
        // r82：角色列恒单列纵向
        const cols = 1
        assert.equal(stage.cols, cols)
        const rows = Math.max(1, Math.ceil(stage.count / cols))
        assert.equal(stage.rows, rows)
        const cardW = round2(laneW)
        assert.equal(stage.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + rows * 56 + (rows - 1) * FLOW_LANE_ROW_GAP)
        stage.nodes.forEach((card, i) => {
          assert.equal(card.height, 56)
          assert.equal(card.width, cardW)
          assert.equal(card.row, i)
          assert.equal(card.col, 0)
          near(card.x, round2(stage.x), `W=${raw} L=${L} card x`)
          near(card.y, round2(12 + 36 + 8 + card.row * 84), `W=${raw} L=${L} card y`)
          assert.equal(card.x >= stage.x - 0.01, true)
          assert.equal(card.x + card.width <= stage.x + stage.width + 0.01, true)
          assert.equal(card.y >= stage.y + 44 - 0.01, true)
          assert.equal(card.y + card.height <= stage.y + stage.height + 0.01, true)
        })
        for (let a = 0; a < stage.nodes.length; a += 1) {
          for (let b = a + 1; b < stage.nodes.length; b += 1) {
            assert.equal(rectOverlap(stage.nodes[a]!, stage.nodes[b]!), false, `W=${raw} L=${L} 卡重叠`)
          }
        }
      })
      for (let j = 1; j < layout.stages.length; j += 1) {
        const prev = layout.stages[j - 1]!
        const cur = layout.stages[j]!
        near(cur.x - (prev.x + prev.width), FLOW_LANE_GAP, `W=${raw} L=${L} 泳道间距`)
        assert.equal(cur.x > prev.x, true)
      }
      const maxH = Math.max(...layout.stages.map((s) => s.height))
      assert.equal(layout.height, 24 + maxH, `W=${raw} L=${L} 总高`)
      assert.equal(layout.nodes.length, flow.nodes.length)
      assert.equal(Number.isFinite(layout.height) && Number.isFinite(layout.width), true)
    }
  }
})

test('r81 指定宽度点：320 横向滚动、532 临界、560/800 均分、单列 240/510/760（r82 cols 恒 1）', () => {
  // L=2 @320 → 横向滚动 532
  let layout = flowLayoutOf(laneFlow(2), 320)
  assert.equal(layout.width, 532)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240])
  // L=2 @510 → 仍放不下
  layout = flowLayoutOf(laneFlow(2), 510)
  assert.equal(layout.width, 532)
  // L=2 @532 → 恰好 240
  layout = flowLayoutOf(laneFlow(2), 532)
  assert.equal(layout.width, 532)
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  assert.equal(layout.stages[0]!.cols, 1)
  // L=2 @560 → laneW=254, x=[12,294]
  layout = flowLayoutOf(laneFlow(2), 560)
  assert.deepEqual(layout.stages.map((s) => s.width), [254, 254])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 294])
  // L=3 @800 → laneW=240 x=[12,280,548]
  layout = flowLayoutOf(laneFlow(3), 800)
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.equal(layout.width, 800)
  // 单链
  layout = flowLayoutOf(laneFlow(1), 240)
  assert.equal(layout.stages[0]!.width, 216)
  assert.equal(layout.stages[0]!.cols, 1)
  layout = flowLayoutOf(laneFlow(1), 510)
  assert.equal(layout.stages[0]!.width, 486)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 486)
  layout = flowLayoutOf(laneFlow(1), 760)
  assert.equal(layout.stages[0]!.width, 736)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 736)
  // L=4 @1000 → 横向滚动 1068
  layout = flowLayoutOf(laneFlow(4), 1000)
  assert.equal(layout.width, 1068)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
})

test('r81 同列连线几何：同角色列内上下卡用竖直线；目标在上方从源卡顶到目标卡底', () => {
  // 同角色 2 卡 @500 → 单列两行，竖直线。
  const chain = flowOf(
    [nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }), nodeOf('B', { roleId: 'dev', startAt: T + 10 * MIN, endAt: T + 15 * MIN })],
    [edge('A', 'B')],
  )
  let layout = flowLayoutOf(chain, 500) // laneW=476 → cols=1，A/B 上下两行
  assert.equal(layout.stages[0]!.cols, 1)
  const a = cardOf(layout, 'A')
  const b = cardOf(layout, 'B')
  const cx = round2(a.x + a.width / 2)
  assert.equal(layout.stageLinks[0]!.d, `M ${cx} ${a.y + 56} L ${cx} ${b.y}`)

  // 4 卡同角色 @800 单列 4 行（r82 恒单列纵向）：A/B/C/D 依次向下。
  const wide = flowOf(
    [
      nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 }),
      nodeOf('B', { roleId: 'dev', startAt: T + 10, endAt: T + 15 }),
      nodeOf('C', { roleId: 'dev', startAt: T + 20, endAt: T + 25 }),
      nodeOf('D', { roleId: 'dev', startAt: T + 30, endAt: T + 35 }),
    ],
    [edge('A', 'B'), edge('B', 'C'), edge('C', 'D')],
  )
  layout = flowLayoutOf(wide, 800)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.cols, 1)
  assert.equal(layout.stages[0]!.rows, 4)
  const ca = cardOf(layout, 'A')
  const cb = cardOf(layout, 'B')
  const acx = round2(ca.x + ca.width / 2)
  const bcx = round2(cb.x + cb.width / 2)
  const sameRow = layout.stageLinks.find((l) => l.key === 'A->B')!
  assert.equal(acx, bcx)
  assert.equal(sameRow.d, `M ${acx} ${ca.y + 56} L ${bcx} ${cb.y}`)
  // C→D 同样竖直线
  const cc = cardOf(layout, 'C')
  const cd = cardOf(layout, 'D')
  const ccx = round2(cc.x + cc.width / 2)
  const dcx = round2(cd.x + cd.width / 2)
  const down = layout.stageLinks.find((l) => l.key === 'C->D')!
  assert.equal(ccx, dcx)
  assert.equal(down.d, `M ${ccx} ${cc.y + 56} L ${dcx} ${cd.y}`)

  // 目标在源上方（回指边）：A 在 row1，B 在 row0，同一泳道同列 → 从源卡顶到目标卡底。
  const upwardFlow = flowOf(
    [
      nodeOf('B', { roleId: 'dev', startAt: T, endAt: T + 5 }),
      nodeOf('C', { roleId: 'dev', startAt: T + 10, endAt: T + 15 }),
      nodeOf('D', { roleId: 'dev', startAt: T + 20, endAt: T + 25 }),
      nodeOf('A', { roleId: 'dev', startAt: T + 30, endAt: T + 35 }),
    ],
    [edge('D', 'A'), edge('A', 'B'), edge('B', 'C'), edge('C', 'D')],
  )
  const upLayout = flowLayoutOf(upwardFlow, 800)
  assert.deepEqual(upLayout.stages.map((s) => s.nodes.map((c) => c.node.id)), [['B', 'C', 'D', 'A']])
  const ua = cardOf(upLayout, 'A')
  const ub = cardOf(upLayout, 'B')
  const ucx = round2(ua.x + ua.width / 2)
  assert.equal(ucx, round2(ub.x + ub.width / 2))
  const upward = upLayout.stageLinks.find((l) => l.key === 'A->B')!
  assert.equal(upward.d, `M ${ucx} ${ua.y} L ${ucx} ${ub.y + 56}`)

  // 单链 2 卡 @240：cols=1，直线，midY 不参与。
  layout = flowLayoutOf(chain, 240)
  const a2 = cardOf(layout, 'A')
  const b2 = cardOf(layout, 'B')
  const cx2 = round2(a2.x + a2.width / 2)
  assert.equal(layout.stageLinks[0]!.d, `M ${cx2} ${a2.y + 56} L ${cx2} ${b2.y}`)
})

test('r81 跨列连线几何：右侧目标走源列右缘+14；左侧目标走源列左缘−14；marker/属性/层级', () => {
  const flow = flowOf(
    [
      nodeOf('P', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('Q', { roleId: 'qa', startAt: T, endAt: T + 5 * MIN }),
      nodeOf('R', { roleId: 'docs', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      nodeOf('S', { roleId: 'ops', startAt: T + 20 * MIN, endAt: T + 25 * MIN }),
    ],
    // P(lane0)→R(lane2?)，Q(lane1) 无出边，R→S? 让 R 是新链 lane2；再 Q→R 跨线？用两条边构造右侧跨线。
    [edge('P', 'R'), edge('Q', 'R')],
  )
  const layout = flowLayoutOf(flow, 1000)
  // r82：4 角色列（dev[P] / qa[Q] / docs[R] / ops[S]）@1000 放不下 → 240 宽横向滚动 1068，x=[12,280,548,816]
  assert.equal(layout.stages.length, 4)
  assert.deepEqual(layout.stages.map(idsOf), [['P'], ['Q'], ['R'], ['S']])
  assert.equal(layout.width, 1068)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548, 816])
  const p = cardOf(layout, 'P')
  const r = cardOf(layout, 'R')
  const q = cardOf(layout, 'Q')
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  const right = byKey.get('P->R')!
  assert.equal(right.kind, 'cross')
  assert.deepEqual([right.fromIndex, right.toIndex], [0, 2])
  const gp = round2(layout.stages[0]!.x + layout.stages[0]!.width + 14)
  assert.equal(right.d, `M ${round2(p.x + p.width)} ${round2(p.y + 28)} H ${gp} V ${round2(r.y + 28)} H ${round2(r.x)}`)
  const cross = byKey.get('Q->R')!
  assert.equal(cross.kind, 'cross')
  assert.equal(cross.fromIndex, 1)
  assert.equal(cross.toIndex, 2)
  const gx = round2(layout.stages[1]!.x + layout.stages[1]!.width + 14)
  assert.equal(cross.d, `M ${round2(q.x + q.width)} ${round2(q.y + 28)} H ${gx} V ${round2(r.y + 28)} H ${round2(r.x)}`)

  // 反向：R(lane0) → Q(lane1) 右侧目标
  const reverse = flowLayoutOf(
    flowOf(
      [
        nodeOf('X', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }),
        nodeOf('Y', { roleId: 'qa', startAt: T, endAt: T + 5 * MIN }),
        nodeOf('Z', { roleId: 'dev', startAt: T + 10 * MIN, endAt: T + 15 * MIN }),
      ],
      [edge('X', 'Z'), edge('Y', 'Z')],
    ),
    1000,
  )
  // r82：dev 列 [X, Z]、qa 列 [Y]；X→Z 同列，Y→Z 从 qa 列 1 → dev 列 0（左侧目标）
  assert.deepEqual(reverse.stages.map(idsOf), [['X', 'Z'], ['Y']])
  assert.deepEqual(reverse.stages.map((s) => s.x), [12, 514])
  const x = cardOf(reverse, 'X')
  const y = cardOf(reverse, 'Y')
  const z = cardOf(reverse, 'Z')
  const l2 = reverse.stageLinks.find((l) => l.key === 'Y->Z')!
  assert.equal(l2.kind, 'cross')
  assert.equal(l2.fromIndex, 1)
  assert.equal(l2.toIndex, 0)
  assert.equal(l2.d, `M ${round2(y.x)} ${round2(y.y + 28)} H ${round2(reverse.stages[1]!.x - 14)} V ${round2(z.y + 28)} H ${round2(z.x + z.width)}`)

  // DOM 顺序：边的 path 都在卡片 button 之前（edge layer 的 svg 先于 stage wrapper）
  const nodes = renderFlow(flow)
  const pathIndex = nodes.findIndex((n) => n.props['data-flow-stage-link'] !== undefined)
  const cardIndex = nodes.findIndex((n) => n.type === 'button' && n.props['data-flow-node'] !== undefined)
  assert.ok(pathIndex >= 0 && cardIndex > pathIndex, 'SVG 连线先于卡片层')
  const firstPath = nodes[pathIndex]!
  assert.equal(firstPath.type, 'path')
  assert.equal(firstPath.props['data-flow-link-kind'], right.kind)
  assert.equal(firstPath.props['data-flow-link-from'], 'P')
  assert.equal(firstPath.props['data-flow-link-to'], 'R')
  assert.equal(firstPath.props['data-upstream-done'], 'true')
  assert.equal(String(firstPath.props.markerEnd).startsWith('url(#'), true)
})

/* ─────────── 纯函数 / 确定性 ─────────── */

test('r81 纯函数：不改入参（深拷贝前后 deepEqual）、重复调用一致、宽度非法归一', () => {
  const flow = scenarioA()
  const snapshot = JSON.parse(JSON.stringify(flow)) as FlowView
  const first = flowLayoutOf(flow, 800)
  assert.deepEqual(flow, snapshot)
  assert.deepEqual(flowLayoutOf(flow, 800), first)
  assert.equal(Object.isFrozen(flow), false)

  for (const bad of [Number.NaN, -1, 0]) {
    const layout = flowLayoutOf(flow, bad)
    assert.equal(Number.isFinite(layout.width) && layout.width >= 240, true)
    for (const stage of layout.stages) {
      assert.equal(Number.isFinite(stage.x) && Number.isFinite(stage.width), true)
    }
  }
  const huge = flowLayoutOf(flow, 1e9)
  assert.equal(Number.isFinite(huge.width) && Number.isFinite(huge.height), true)
  const undef = flowLayoutOf(flow, undefined as unknown as number)
  assert.equal(undef.width, 800)

  // 空计划
  assert.deepEqual(flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296), {
    width: 296,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
})

/* ─────────── FlowCanvas 渲染 / aria / 图例 / 样式守卫 ─────────── */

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
    useId: () => ':r81:',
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

function renderFlow(flow: FlowView): HostNode[] {
  return elementsOf(FlowCanvas({ flow, onSelectTask: () => {} }))
}

function byHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((n) => n.props[hook] !== undefined)
}

test('r81 渲染：section/空态/画布 aria/角色列头 aria/计数徽标/图例/path 属性', () => {
  const empty = renderFlow(flowOf([]))
  const emptySection = empty.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(emptySection.props['aria-label'], '角色流程')
  const emptyP = empty.find((n) => n.props['data-flow-empty'] !== undefined)!
  assert.equal(textOf(emptyP), '计划里还没有任务，落盘后这里会按角色列出任务')

  // 场景 A（3 个角色列 + 有连线），初始量宽 296 → 布局宽 800（横向滚动，整图 1068 中的 800）。
  const flow = scenarioA()
  const nodes = renderFlow(flow)
  const section = nodes.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props['aria-label'], '角色流程')
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props['aria-label'],
    '角色流程，共 3 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
  const viewport = nodes.find((n) => n.props['data-flow-viewport'] !== undefined)!
  assert.equal((viewport.props.style as Record<string, unknown>).width, 800)
  const wrappers = byHook(nodes, 'data-flow-stage').filter((n) => typeof n.props['data-flow-stage'] === 'string')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), ['lane:0:frontend', 'lane:1:backend', 'lane:2:qa'])
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-lane-index']), ['0', '1', '2'])
  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.equal(heads[0]!.props['aria-label'], '角色列 01：前端，共 1 个任务，全部完成')
  assert.equal(heads[2]!.props['aria-label'], '角色列 03：测试，共 2 个任务，全部完成')
  assert.equal(heads[0]!.props.role, 'heading')
  assert.equal(heads[0]!.props['aria-level'], 3)
  assert.equal(textOf(byHook(nodes, 'data-flow-stage-name')[0]), '前端')
  assert.equal(textOf(byHook(nodes, 'data-flow-stage-count')[0]), '×2')
  assert.equal(textOf(byHook(nodes, 'data-flow-stage-badge')[0]), '01')
  // 卡片属性
  const buttons = byHook(nodes, 'data-flow-node')
  assert.equal(buttons.length, 4)
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), ['A', 'B', 'C1', 'C2'])
  assert.deepEqual(buttons.map((b) => b.props['data-flow-stage-index']), ['0', '1', '2', '2'])
  assert.deepEqual(buttons.map((b) => b.props['data-flow-row']), ['0', '0', '0', '1'])
  // 图例
  const legend = byHook(nodes, 'data-flow-legend')[0]!
  assert.equal(
    legend.props.title,
    '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成',
  )
  const legendText = textOf(legend)
  assert.match(legendText, /同角色的任务在同一列 = 按时间自上而下/)
  assert.match(legendText, /实线 = 上游已完成/)
  assert.match(legendText, /虚线 = 上游未完成/)
  assert.equal(byHook(nodes, 'data-legend-lanes').length, 1)
  // path
  const paths = byHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, 2)
  assert.equal(paths[0]!.props['data-flow-link-kind'], 'cross')
  assert.equal(paths[0]!.props['data-flow-link-from'], 'A')
  assert.equal(paths[0]!.props['data-flow-link-to'], 'C1')
  assert.equal(paths[0]!.props['data-upstream-done'], 'true')
  // 旧字段/旧文案不出现
  const serialized = JSON.stringify(nodes.map((n) => n.props))
  for (const legacy of ['data-flow-wave-layout', 'data-flow-stage-concurrent', '上一波次', '同时']) {
    assert.equal(serialized.includes(legacy), false, `渲染不得残留 ${legacy}`)
  }
})

test('r81 图例组合与画布 aria 后缀：无 edges 多角色列只显示并排段；单列无连线时无图例', () => {
  const parallel = flowOf([
    nodeOf('A', { roleId: 'dev', roleName: '开发', startAt: T, endAt: T + 5 * MIN }),
    nodeOf('B', { roleId: 'qa', roleName: '测试', startAt: T, endAt: T + 5 * MIN }),
  ])
  let nodes = renderFlow(parallel)
  let canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props['aria-label'],
    '角色流程，共 2 个角色列、2 个任务，同一角色的任务在同一列按时间自上而下排列；并排的多个角色列相互独立',
  )
  let legend = byHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同角色的任务在同一列 = 按时间自上而下')
  assert.equal(textOf(legend), '同角色的任务在同一列 = 按时间自上而下')

  const single = flowOf(
    [nodeOf('A', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN }), nodeOf('B', { roleId: 'dev', startAt: T + 10 * MIN, endAt: T + 15 * MIN })],
    [edge('A', 'B')],
  )
  nodes = renderFlow(single)
  canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props['aria-label'],
    '角色流程，共 1 个角色列、2 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  legend = byHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '实线 = 上游已完成；虚线 = 上游未完成')

  const noLinks = flowOf([nodeOf('only', { roleId: 'dev', startAt: T, endAt: T + 5 * MIN })])
  nodes = renderFlow(noLinks)
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0, '单角色列无连线不渲染图例')
  assert.equal(byHook(nodes, 'data-flow-stage-count').length, 0, 'count=1 不渲染数量徽标')
})

test('r81 源守卫：无旧字段/旧文案；styles 无 concurrent 规则、画布可横向滚动、字号仅 font 简写', () => {
  const canvasSrc = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-stage-concurrent', '上一波次', '上一阶段', 'hasConcurrent']) {
    assert.equal(canvasSrc.includes(legacy), false, `FlowCanvas 不得残留 ${legacy}`)
  }
  const styles = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  assert.equal(styles.includes('data-flow-stage-concurrent'), false)
  const start = styles.indexOf('/* ── 阶段流程画布（r75）')
  const end = styles.indexOf('/* ── 记忆列表：44px')
  const css = styles.slice(start, end)
  assert.match(css, /\[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  assert.equal(/font-size\s*:/.test(css), false, 'flow 段字号只能用 font: 简写')
  assert.match(css, /data-flow-stage-name[\s\S]*?text-overflow:\s*ellipsis/)
  const vm = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  for (const legacy of ['FLOW_STAGE_PARALLEL_MIN', 'FLOW_WAVE_BLOCK_GAP', 'FLOW_STAGE_GAP', 'FLOW_CONNECTOR_INSET', 'FlowWaveLayoutKind']) {
    assert.equal(vm.includes(legacy), false, `viewmodel 不得残留 ${legacy}`)
  }
})
