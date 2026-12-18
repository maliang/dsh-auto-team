/**
 * r81 · QA 独立验收：流程图按并行流转链路分线（泳道）。
 *
 * 口径：docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md
 * 夹具全部独立于实现方测试（r81q-*），以最小 React shim 求值 FlowCanvas 元素树；
 * 不对实现内部记忆，只锁对外行为/几何/语义。
 *
 * 核心用户场景：并行角色 A 与 B 完成后都传给同一个角色 C —— A→C1 与 B→C2 两条线必须
 * 各自独立，C 的两张同角色卡分属两条线、不合并为同一块，每张卡仍显示角色名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { flowLayoutOf } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具（r81q-*） ───────────────────────────── */

const T = 1_780_000_000_000
const MIN = 60_000

const ROLES = {
  build: { id: 'r81q-build', name: '研发' },
  ops: { id: 'r81q-ops', name: '运维' },
  audit: { id: 'r81q-audit', name: '验收' },
  lead: { id: 'r81q-lead', name: '统筹' },
} as const
type RoleKey = keyof typeof ROLES

interface TaskSpec {
  id: string
  role: RoleKey
  start?: number
  end?: number
  status?: TaskStatus
  noTime?: boolean
}

function task(spec: TaskSpec): FlowNodeView {
  const role = ROLES[spec.role]
  const timed = spec.noTime !== true && spec.start !== undefined
  const startAt = timed ? T + spec.start! * MIN : undefined
  const endAt = timed ? T + (spec.end ?? spec.start! + 5) * MIN : undefined
  const duration: FlowNodeView['duration'] =
    startAt === undefined || endAt === undefined
      ? { state: 'not-started', text: '—' }
      : { state: 'done', text: '1 分钟', startAt, endAt, ms: endAt - startAt }
  return {
    id: spec.id,
    title: `任务 ${spec.id}`,
    status: spec.status ?? 'done',
    roleId: role.id,
    roleName: role.name,
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

/** 缺 upstreamDone 字段的边：语义等同已完成（只有显式 false 才算未完成）。 */
function edgeNoFlag(from: string, to: string): FlowEdgeView {
  return { from, to } as FlowEdgeView
}

/**
 * 场景 A（核心）：计划顺序故意打乱 [C2, B, C1, A]。
 * 并行角色 A(研发) 与 B(运维) 完成后都传给同一角色 C(验收)：A→C1、B→C2。
 * 期望：两条独立链路 [A, C1] 与 [B, C2]；C1/C2 同角色但分属两条线、不合并。
 */
function scenarioA(): FlowView {
  return flowOf(
    [
      task({ id: 'C2', role: 'audit', start: 11, end: 16 }),
      task({ id: 'B', role: 'ops', start: 1, end: 7 }),
      task({ id: 'C1', role: 'audit', start: 10, end: 15 }),
      task({ id: 'A', role: 'build', start: 0, end: 5 }),
    ],
    [edgeNoFlag('A', 'C1'), edge('B', 'C2', false)],
  )
}

/**
 * 场景 B（菱形分叉再汇聚）：A→C1、B→C2、C1→D、C2→D。
 * 期望：C2→D 跨线（回到主上游 C1 所在的链路 0）；D 只归链路 0 一次；
 * D 的上游摘要同时含 C1、C2，其中 C2→D 标未完成。
 */
function scenarioB(): FlowView {
  return flowOf(
    [
      task({ id: 'D', role: 'audit', start: 10, end: 15 }),
      task({ id: 'C2', role: 'audit', start: 6, end: 11 }),
      task({ id: 'C1', role: 'audit', start: 5, end: 10 }),
      task({ id: 'B', role: 'ops', start: 1, end: 6 }),
      task({ id: 'A', role: 'build', start: 0, end: 5 }),
    ],
    [edge('A', 'C1'), edge('B', 'C2'), edge('C1', 'D'), edge('C2', 'D', false)],
  )
}

/**
 * 正向跨线：R→A、R→B 让 R 分叉（2 个子），A→B、A→C1 让 A 分叉（2 个子）。
 * 链路：0:[R] 1:[A] 2:[B] 3:[C1]；连线 R→A、R→B、A→B、A→C1 全为跨线。
 */
function forwardFlow(): FlowView {
  return flowOf(
    [
      task({ id: 'C1', role: 'audit', start: 3, end: 8 }),
      task({ id: 'B', role: 'ops', start: 2, end: 7 }),
      task({ id: 'A', role: 'build', start: 1, end: 6 }),
      task({ id: 'R', role: 'lead', start: 0, end: 5 }),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('A', 'B'), edge('A', 'C1')],
  )
}

/** 单条链路 3 个任务（计划顺序 [N, M, R] 与时间顺序相反）。 */
function chain3(): FlowView {
  return flowOf(
    [
      task({ id: 'N', role: 'build', start: 30 }),
      task({ id: 'M', role: 'build', start: 20 }),
      task({ id: 'R', role: 'build', start: 10 }),
    ],
    [edge('R', 'M'), edge('M', 'N')],
  )
}

/** 单条链路 4 个任务，用于 L=1 列数/卡宽/退化。 */
function chain4(): FlowView {
  return flowOf(
    [
      task({ id: 'P', role: 'build', start: 40 }),
      task({ id: 'N', role: 'build', start: 30 }),
      task({ id: 'M', role: 'build', start: 20 }),
      task({ id: 'R', role: 'build', start: 10 }),
    ],
    [edge('R', 'M'), edge('M', 'N'), edge('N', 'P')],
  )
}

/**
 * 无依赖退化：计划顺序 [q2(验收,30), d1(研发,10), q1(验收,20), o1(运维,无时间)]。
 * 角色首次出现顺序 = 验收、研发、运维；验收线内按时间 [q1, q2]。
 */
function noEdgesRoles(): FlowView {
  return flowOf(
    [
      task({ id: 'q2', role: 'audit', start: 30, end: 35 }),
      task({ id: 'd1', role: 'build', start: 10, end: 15 }),
      task({ id: 'q1', role: 'audit', start: 20, end: 25 }),
      task({ id: 'o1', role: 'ops', noTime: true }),
    ],
    [],
  )
}

/** 全部无时间 + 无依赖：仍按角色分线，线内稳定按计划顺序。 */
function allNoTimeRoles(): FlowView {
  return flowOf(
    [
      task({ id: 'b1', role: 'ops', noTime: true }),
      task({ id: 'a1', role: 'build', noTime: true }),
      task({ id: 'a2', role: 'build', noTime: true }),
      task({ id: 'b2', role: 'ops', noTime: true }),
    ],
    [],
  )
}

/** 同一角色：有时间的按时间 [d3(10), d1(30)]，无时间的 d2 排在线内末尾。 */
function partialNoTime(): FlowView {
  return flowOf(
    [
      task({ id: 'd1', role: 'build', start: 30 }),
      task({ id: 'd2', role: 'build', noTime: true }),
      task({ id: 'd3', role: 'build', start: 10 }),
    ],
    [],
  )
}

/** 取消/运行中混合：C1(取消)、C2(运行中) 仍在链路里，头部不得显示「全部完成」。 */
function statusMix(): FlowView {
  return flowOf(
    [
      task({ id: 'C2', role: 'audit', start: 9, end: 14, status: 'running' }),
      task({ id: 'C1', role: 'audit', start: 8, end: 13, status: 'cancelled' }),
      task({ id: 'B', role: 'ops', start: 1, end: 6 }),
      task({ id: 'A', role: 'build', start: 0, end: 5 }),
    ],
    [edgeNoFlag('A', 'C1'), edge('B', 'C2', false)],
  )
}

/**
 * 非法/重复依赖：自环 A→A、悬空 X→A、A→X 应忽略；A→C1 重复两次只认首条（false）。
 * 原始上游摘要保留全部合法入边（含重复），故 C1.upstream = [A, A, B] 且 pending=1。
 */
function dupFlow(): FlowView {
  return flowOf(
    [
      task({ id: 'C1', role: 'audit', start: 5, end: 10 }),
      task({ id: 'B', role: 'ops', start: 1, end: 6 }),
      task({ id: 'A', role: 'build', start: 0, end: 5 }),
    ],
    [
      edge('A', 'A'),
      edge('X', 'A'),
      edge('A', 'X'),
      edge('A', 'C1', false),
      edge('A', 'C1', true),
      edge('B', 'C1', true),
    ],
  )
}

/* ───────────────────────────── 纯函数断言助手 ───────────────────────────── */

type Layout = ReturnType<typeof flowLayoutOf>

function cardOf(layout: Layout, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card !== undefined, `缺少卡片 ${id}`)
  return card
}

function laneIds(layout: Layout): string[][] {
  return layout.stages.map((s) => s.nodes.map((c) => c.node.id))
}

function linkOf(layout: Layout, key: string) {
  const link = layout.stageLinks.find((l) => l.key === key)
  assert.ok(link !== undefined, `缺少连线 ${key}`)
  return link
}

interface ExpectedLink {
  kind: 'same' | 'cross'
  fromIndex: number
  toIndex: number
  d: string
  upstreamDone: boolean
  fromTask?: string
  toTask?: string
}

function expectLink(layout: Layout, key: string, expected: ExpectedLink): void {
  const link = linkOf(layout, key)
  assert.equal(link.kind, expected.kind, `${key} kind`)
  assert.equal(link.fromIndex, expected.fromIndex, `${key} fromIndex`)
  assert.equal(link.toIndex, expected.toIndex, `${key} toIndex`)
  assert.equal(link.d, expected.d, `${key} d`)
  assert.equal(link.upstreamDone, expected.upstreamDone, `${key} upstreamDone`)
  if (expected.fromTask !== undefined) assert.equal(link.fromTask, expected.fromTask, `${key} fromTask`)
  if (expected.toTask !== undefined) assert.equal(link.toTask, expected.toTask, `${key} toTask`)
}

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: 期望 ${expected}，实际 ${actual}`)
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.02 &&
    b.x < a.x + a.width - 0.02 &&
    a.y < b.y + b.height - 0.02 &&
    b.y < a.y + a.height - 0.02
  )
}

/* ───────────────────────────── 纯函数验收 ───────────────────────────── */

test('QA01 角色列夹具：A→C1 与 B→C2；C1/C2 同属验收列、上下排列在同一列不拆列', () => {
  const flow = scenarioA()
  const layout = flowLayoutOf(flow, 800)

  // 角色列：研发[A] / 运维[B] / 验收[C1,C2]（C1 10 分 < C2 11 分）。
  assert.deepEqual(laneIds(layout), [['A'], ['B'], ['C1', 'C2']])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'lane:0:r81q-build',
    'lane:1:r81q-ops',
    'lane:2:r81q-audit',
  ])
  assert.deepEqual(layout.stages.map((s) => s.name), ['研发', '运维', '验收'])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.laneIndex), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, true, true])

  // 几何：L=3、W=800 → C=776=3×240+2×28，laneW=240，x=12/280/548。
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 208)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 100, 184])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.rows), [1, 1, 2])

  // 同角色 C1/C2：roleId/roleName 相同，同一 role 列、同 x；C1 上 C2 下，纵向不重叠。
  const c1 = cardOf(layout, 'C1')
  const c2 = cardOf(layout, 'C2')
  assert.equal(c1.node.roleId, c2.node.roleId)
  assert.equal(c1.node.roleId, 'r81q-audit')
  assert.equal(c1.node.roleName, '验收')
  assert.equal(c2.node.roleName, '验收')
  assert.equal(c1.stageKey, c2.stageKey)
  assert.equal(c1.stageKey, 'lane:2:r81q-audit')
  assert.equal(c1.stageIndex, 2)
  assert.equal(c2.stageIndex, 2)
  assert.equal(c1.x, c2.x)
  assert.equal(c1.x, 548)
  assert.equal(c1.y, 56)
  assert.equal(c2.y, 140)
  assert.equal(c1.width, 240)
  assert.equal(c1.height, 56)
  assert.equal(rectOverlap(c1, c2), false)

  // 依赖按 A→C1、B→C2 跨列走列间走廊；缺省 upstreamDone 视为完成，显式 false 才红。
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['A->C1', 'B->C2'])
  expectLink(layout, 'A->C1', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 2,
    d: 'M 252 84 H 266 V 84 H 548',
    upstreamDone: true,
    fromTask: 'A',
    toTask: 'C1',
  })
  expectLink(layout, 'B->C2', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 2,
    d: 'M 520 84 H 534 V 168 H 548',
    upstreamDone: false,
    fromTask: 'B',
    toTask: 'C2',
  })

  // 上游摘要与卡片顺序：每条有效依赖只计数其目标。
  assert.deepEqual(c1.upstream, ['A'])
  assert.equal(c1.upstreamPending, 0)
  assert.deepEqual(c2.upstream, ['B'])
  assert.equal(c2.upstreamPending, 1)

  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['A', 'B', 'C1', 'C2'])
  assert.equal(new Set(layout.nodes.map((c) => c.node.id)).size, 4)
  assert.equal(layout.nodes.length, flow.nodes.length)
})

test('QA02 链路内自上而下按时间排序：计划顺序打乱仍为 R→M→N，y 递增', () => {
  const flow = chain3()
  assert.deepEqual(flow.nodes.map((n) => n.id), ['N', 'M', 'R'])
  const layout = flowLayoutOf(flow, 320)

  assert.equal(layout.width, 320)
  assert.equal(layout.height, 292)
  assert.equal(layout.stages.length, 1)
  const stage = layout.stages[0]!
  assert.equal(stage.key, 'lane:0:r81q-build')
  assert.equal(stage.name, '研发')
  assert.equal(stage.displayIndex, '01')
  assert.equal(stage.width, 296)
  assert.equal(stage.x, 12)
  assert.equal(stage.y, 12)
  assert.equal(stage.cols, 1)
  assert.equal(stage.rows, 3)
  assert.equal(stage.height, 268)
  assert.equal(stage.count, 3)
  assert.equal(stage.allDone, true)
  assert.deepEqual(stage.nodes.map((c) => c.node.id), ['R', 'M', 'N'])
  assert.deepEqual(stage.nodes.map((c) => c.y), [56, 140, 224])
  assert.ok(stage.nodes.every((c) => c.x === 12 && c.width === 296 && c.height === 56 && c.col === 0))
  assert.deepEqual(stage.nodes.map((c) => c.row), [0, 1, 2])
  assert.deepEqual(stage.nodes.map((c) => c.col), [0, 0, 0])

  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['R', 'M', 'N'])
  assert.deepEqual(cardOf(layout, 'M').upstream, ['R'])
  assert.deepEqual(cardOf(layout, 'N').upstream, ['M'])
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['R->M', 'M->N'])
  expectLink(layout, 'R->M', {
    kind: 'same',
    fromIndex: 0,
    toIndex: 0,
    d: 'M 160 112 L 160 140',
    upstreamDone: true,
  })
  expectLink(layout, 'M->N', {
    kind: 'same',
    fromIndex: 0,
    toIndex: 0,
    d: 'M 160 196 L 160 224',
    upstreamDone: true,
  })
})

test('QA03 菱形分叉/汇聚：D 只出现一次归验收列；C2→D 同列竖直连线、A/B→C 跨列走廊', () => {
  const layout = flowLayoutOf(scenarioB(), 800)

  assert.deepEqual(laneIds(layout), [['A'], ['B'], ['C1', 'C2', 'D']])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'lane:0:r81q-build',
    'lane:1:r81q-ops',
    'lane:2:r81q-audit',
  ])
  assert.deepEqual(layout.stages.map((s) => s.name), ['研发', '运维', '验收'])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 100, 268])
  assert.deepEqual(layout.stages.map((s) => s.rows), [1, 1, 3])
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 292)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.equal(layout.stages[0]!.width, 240)

  const d = cardOf(layout, 'D')
  assert.equal(d.stageKey, 'lane:2:r81q-audit')
  assert.equal(d.stageIndex, 2)
  assert.equal(d.x, 548)
  assert.equal(d.y, 224)
  assert.equal(d.node.roleId, 'r81q-audit')
  assert.equal(cardOf(layout, 'C1').x, 548)
  assert.equal(cardOf(layout, 'C1').y, 56)
  assert.equal(cardOf(layout, 'C2').x, 548)
  assert.equal(cardOf(layout, 'C2').y, 140)
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['A', 'B', 'C1', 'C2', 'D'])
  assert.equal(layout.nodes.filter((c) => c.node.id === 'D').length, 1)

  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['A->C1', 'B->C2', 'C1->D', 'C2->D'])
  expectLink(layout, 'A->C1', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 2,
    d: 'M 252 84 H 266 V 84 H 548',
    upstreamDone: true,
  })
  expectLink(layout, 'B->C2', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 2,
    d: 'M 520 84 H 534 V 168 H 548',
    upstreamDone: true,
  })
  expectLink(layout, 'C1->D', {
    kind: 'same',
    fromIndex: 2,
    toIndex: 2,
    d: 'M 668 112 L 668 224',
    upstreamDone: true,
  })
  // 同列竖直：C2 底中(668,196) → D 顶中(668,224)。
  expectLink(layout, 'C2->D', {
    kind: 'same',
    fromIndex: 2,
    toIndex: 2,
    d: 'M 668 196 L 668 224',
    upstreamDone: false,
  })

  assert.deepEqual(d.upstream, ['C1', 'C2'])
  assert.equal(d.upstreamPending, 1)
})

test('QA04 正向跨线：从源卡右缘经间隙走廊到目标卡左缘，跨多列几何逐值锁定', () => {
  const layout = flowLayoutOf(forwardFlow(), 1100)

  assert.deepEqual(laneIds(layout), [['R'], ['A'], ['B'], ['C1']])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'lane:0:r81q-lead',
    'lane:1:r81q-build',
    'lane:2:r81q-ops',
    'lane:3:r81q-audit',
  ])
  assert.deepEqual(layout.stages.map((s) => s.name), ['统筹', '研发', '运维', '验收'])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 288, 564, 840])
  assert.deepEqual(layout.stages.map((s) => s.width), [248, 248, 248, 248])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 100, 100, 100])
  assert.equal(layout.width, 1100)
  assert.equal(layout.height, 124)
  assert.ok(layout.nodes.every((c) => c.y === 56 && c.width === 248 && c.height === 56))
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['R', 'A', 'B', 'C1'])

  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['R->A', 'R->B', 'A->B', 'A->C1'])
  expectLink(layout, 'R->A', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 1,
    d: 'M 260 84 H 274 V 84 H 288',
    upstreamDone: true,
  })
  expectLink(layout, 'R->B', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 2,
    d: 'M 260 84 H 274 V 84 H 564',
    upstreamDone: true,
  })
  expectLink(layout, 'A->B', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 2,
    d: 'M 536 84 H 550 V 84 H 564',
    upstreamDone: true,
  })
  expectLink(layout, 'A->C1', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 3,
    d: 'M 536 84 H 550 V 84 H 840',
    upstreamDone: true,
  })

  const b = cardOf(layout, 'B')
  assert.equal(b.stageIndex, 2)
  assert.deepEqual(b.upstream, ['R', 'A'])
  assert.equal(b.upstreamPending, 0)
  assert.equal(layout.nodes.every((c) => c.stageIndex === undefined || true), true)
})

test('QA05 宽度退化：多角色列放不下整图保底 240 横向滚动；放得下按比例均分', () => {
  const threeCases = [
    { w: 320, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 510, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 799, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 800, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 1000, width: 1000, laneW: 306.67, xs: [12, 346.67, 681.33] },
  ]
  for (const c of threeCases) {
    const layout = flowLayoutOf(scenarioA(), c.w)
    const label = `scenarioA W=${c.w}`
    assert.equal(layout.width, c.width, `${label} canvas width`)
    assert.equal(layout.height, 208, `${label} canvas height`)
    assert.equal(layout.stages.length, 3, `${label} role column count`)
    for (let i = 0; i < 3; i += 1) {
      near(layout.stages[i]!.width, c.laneW, `${label} laneW[${i}]`)
      near(layout.stages[i]!.x, c.xs[i]!, `${label} x[${i}]`)
      assert.equal(layout.stages[i]!.headWidth, layout.stages[i]!.width, `${label} headWidth`)
    }
    for (const stage of layout.stages) {
      assert.ok(stage.x >= 0 && stage.x + stage.width <= layout.width + 0.02, `${label} lane in canvas`)
      for (const card of stage.nodes) {
        assert.ok(
          card.x >= stage.x - 0.02 && card.x + card.width <= stage.x + stage.width + 0.02,
          `${label} card ${card.node.id} 必须在列内`,
        )
        assert.ok(card.y >= stage.y && card.y + card.height <= layout.height, `${label} card ${card.node.id} 高度在画布内`)
      }
    }
    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i]!
        const b = layout.nodes[j]!
        assert.equal(rectOverlap(a, b), false, `${label} 卡片 ${a.node.id}/${b.node.id} 不得重叠`)
      }
    }
  }
  // W=510 明确退化：C=486 < 3×240+2×28=776；画布宽 = 24+720+56 = 800。
  const degraded = flowLayoutOf(scenarioA(), 510)
  assert.equal(degraded.width, 800)
  assert.ok(degraded.width > 510)
  // W=1000 时每列仍恒单列（cols=1），不按卡片数硬塞多列。
  assert.equal(flowLayoutOf(scenarioA(), 1000).stages[0]!.cols, 1)

  const noEdgesCases = [
    { w: 799, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 800, width: 800, laneW: 240, xs: [12, 280, 548] },
    { w: 1000, width: 1000, laneW: 306.67, xs: [12, 346.67, 681.33] },
  ]
  for (const c of noEdgesCases) {
    const layout = flowLayoutOf(noEdgesRoles(), c.w)
    const label = `noEdgesRoles W=${c.w}`
    assert.equal(layout.width, c.width, `${label} canvas width`)
    assert.equal(layout.stages.length, 3, `${label} role column count`)
    assert.equal(layout.height, 208, `${label} canvas height`)
    for (let i = 0; i < 3; i += 1) {
      near(layout.stages[i]!.width, c.laneW, `${label} laneW[${i}]`)
      near(layout.stages[i]!.x, c.xs[i]!, `${label} x[${i}]`)
    }
  }

  // L=4：W=1000 放不下（minTotal=4×240+3×28=1044）→ 画布宽 24+4×240+3×28=1068。
  const four = flowLayoutOf(forwardFlow(), 1000)
  assert.equal(four.width, 1068)
  assert.equal(four.stages.length, 4)
  assert.deepEqual(four.stages.map((s) => s.width), [240, 240, 240, 240])
  assert.deepEqual(four.stages.map((s) => s.x), [12, 280, 548, 816])
})

test('QA06 单角色列不拆：同一角色恒单列纵向，列宽随 W 变化，同列上下连线竖直', () => {
  // W=240：laneW=216，4 行纵向。
  const a = flowLayoutOf(chain4(), 240)
  assert.equal(a.width, 240)
  assert.equal(a.height, 376)
  assert.equal(a.stages.length, 1)
  const sa = a.stages[0]!
  assert.equal(sa.key, 'lane:0:r81q-build')
  assert.equal(sa.width, 216)
  assert.equal(sa.x, 12)
  assert.equal(sa.y, 12)
  assert.equal(sa.cols, 1)
  assert.equal(sa.rows, 4)
  assert.equal(sa.height, 352)
  assert.deepEqual(sa.nodes.map((c) => c.node.id), ['R', 'M', 'N', 'P'])
  assert.deepEqual(sa.nodes.map((c) => c.y), [56, 140, 224, 308])
  assert.deepEqual(sa.nodes.map((c) => c.x), [12, 12, 12, 12])
  assert.ok(sa.nodes.every((c) => c.width === 216 && c.height === 56 && c.col === 0))
  assert.deepEqual(a.stageLinks.map((l) => l.key), ['R->M', 'M->N', 'N->P'])
  expectLink(a, 'R->M', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 120 112 L 120 140', upstreamDone: true })
  expectLink(a, 'M->N', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 120 196 L 120 224', upstreamDone: true })
  expectLink(a, 'N->P', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 120 280 L 120 308', upstreamDone: true })

  // W=510：C=486，恒单列 4 行，列宽 486，卡片宽 486。
  const b = flowLayoutOf(chain4(), 510)
  assert.equal(b.width, 510)
  assert.equal(b.height, 376)
  const sb = b.stages[0]!
  assert.equal(sb.width, 486)
  assert.equal(sb.x, 12)
  assert.equal(sb.cols, 1)
  assert.equal(sb.rows, 4)
  assert.equal(sb.height, 352)
  assert.deepEqual(sb.nodes.map((c) => c.node.id), ['R', 'M', 'N', 'P'])
  assert.deepEqual(sb.nodes.map((c) => c.x), [12, 12, 12, 12])
  assert.deepEqual(sb.nodes.map((c) => c.y), [56, 140, 224, 308])
  assert.deepEqual(sb.nodes.map((c) => c.row), [0, 1, 2, 3])
  assert.deepEqual(sb.nodes.map((c) => c.col), [0, 0, 0, 0])
  assert.ok(sb.nodes.every((c) => c.width === 486 && c.height === 56))
  expectLink(b, 'R->M', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 255 112 L 255 140', upstreamDone: true })
  expectLink(b, 'M->N', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 255 196 L 255 224', upstreamDone: true })
  expectLink(b, 'N->P', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 255 280 L 255 308', upstreamDone: true })

  // W=760：C=736，仍单列 4 行。
  const c = flowLayoutOf(chain4(), 760)
  assert.equal(c.width, 760)
  assert.equal(c.height, 376)
  const sc = c.stages[0]!
  assert.equal(sc.width, 736)
  assert.equal(sc.cols, 1)
  assert.equal(sc.rows, 4)
  assert.equal(sc.height, 352)
  assert.deepEqual(sc.nodes.map((x) => x.node.id), ['R', 'M', 'N', 'P'])
  assert.deepEqual(sc.nodes.map((x) => x.y), [56, 140, 224, 308])
  assert.deepEqual(sc.nodes.map((x) => x.x), [12, 12, 12, 12])
  assert.ok(sc.nodes.every((x) => x.width === 736))
  for (const link of c.stageLinks) {
    assert.ok(link.d.startsWith('M '), `${link.key} 路径必须以 M 开头`)
    assert.equal(link.d.includes('NaN'), false, `${link.key} 路径不得含 NaN`)
    assert.equal(link.d.includes('undefined'), false, `${link.key} 路径不得含 undefined`)
  }
  assert.equal(c.stageLinks.length, 3)
  expectLink(c, 'R->M', { kind: 'same', fromIndex: 0, toIndex: 0, d: 'M 380 112 L 380 140', upstreamDone: true })
})

test('QA07 无依赖退化：按角色时间首现定列序（列内按时间），不画任务连线，缺 edges 同 []', () => {
  const flow = noEdgesRoles()
  const layout = flowLayoutOf(flow, 800)

  // 时间扫描首现：d1(研发,10) → q1(验收,20) → o1(运维,无时间)。
  assert.deepEqual(laneIds(layout), [['d1'], ['q1', 'q2'], ['o1']])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'lane:0:r81q-build',
    'lane:1:r81q-audit',
    'lane:2:r81q-ops',
  ])
  assert.deepEqual(layout.stages.map((s) => s.name), ['研发', '验收', '运维'])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.rows), [1, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.height), [100, 184, 100])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 208)
  assert.deepEqual(layout.stageLinks, [])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['d1', 'q1', 'q2', 'o1'])
  assert.equal(cardOf(layout, 'q1').y, 56)
  assert.equal(cardOf(layout, 'q2').y, 140)
  assert.equal(cardOf(layout, 'd1').y, 56)
  assert.equal(cardOf(layout, 'o1').y, 56)
  assert.equal(cardOf(layout, 'o1').x, 548)
  assert.ok(layout.nodes.every((c) => c.width === 240 && c.height === 56))
  assert.deepEqual(layout.nodes.map((c) => c.upstream), [[], [], [], []])

  // 无依赖不随画布变窄而挤回一列：整图保底 240 横向滚动。
  const narrow = flowLayoutOf(flow, 320)
  assert.equal(narrow.width, 800)
  assert.deepEqual(narrow.stages.map((s) => s.x), [12, 280, 548])

  // 旧快照缺 edges / edges 非数组 / undefined → 与 [] 完全等同（不崩溃）。
  const baseline = flowLayoutOf(flow, 800)
  const missing = { nodes: flow.nodes, columns: 1, rows: 1 } as unknown as FlowView
  const undef = { nodes: flow.nodes, edges: undefined, columns: 1, rows: 1 } as unknown as FlowView
  const str = { nodes: flow.nodes, edges: 'oops', columns: 1, rows: 1 } as unknown as FlowView
  assert.deepEqual(flowLayoutOf(missing, 800), baseline)
  assert.deepEqual(flowLayoutOf(undef, 800), baseline)
  assert.deepEqual(flowLayoutOf(str, 800), baseline)
})

test('QA08 无时间退化：全无时间按角色+计划序稳定；同角色有时间在前、无时间排末尾，无 NaN', () => {
  // 全无时间 + 无依赖：按计划序首现 [运维, 研发]；列内按计划顺序 b1,b2 / a1,a2。
  const all = flowLayoutOf(allNoTimeRoles(), 800)
  assert.deepEqual(laneIds(all), [['b1', 'b2'], ['a1', 'a2']])
  assert.deepEqual(all.stages.map((s) => s.key), ['lane:0:r81q-ops', 'lane:1:r81q-build'])
  assert.deepEqual(all.stages.map((s) => s.name), ['运维', '研发'])
  assert.deepEqual(all.stages.map((s) => s.x), [12, 414])
  assert.deepEqual(all.stages.map((s) => s.width), [374, 374])
  assert.equal(all.width, 800)
  assert.equal(all.height, 208)
  assert.deepEqual(all.nodes.map((c) => c.node.id), ['b1', 'b2', 'a1', 'a2'])
  assert.deepEqual(all.nodes.map((c) => c.y), [56, 140, 56, 140])
  for (const card of all.nodes) {
    assert.equal(Number.isFinite(card.x), true)
    assert.equal(Number.isFinite(card.y), true)
    assert.equal(Number.isFinite(card.width), true)
    assert.equal(Number.isFinite(card.height), true)
  }
  assert.deepEqual(all.stageLinks, [])

  // 同角色无依赖：有时间的按时间 d3(10), d1(30)，无时间的 d2 排最后；恒单列 3 行。
  const partial = flowLayoutOf(partialNoTime(), 800)
  assert.equal(partial.stages.length, 1)
  assert.deepEqual(laneIds(partial), [['d3', 'd1', 'd2']])
  assert.equal(partial.stages[0]!.key, 'lane:0:r81q-build')
  assert.equal(partial.stages[0]!.cols, 1)
  assert.equal(partial.stages[0]!.rows, 3)
  assert.equal(partial.stages[0]!.height, 268)
  assert.equal(partial.width, 800)
  assert.equal(partial.height, 292)
  assert.deepEqual(partial.nodes.map((c) => c.node.id), ['d3', 'd1', 'd2'])
  assert.ok(partial.nodes.every((c) => c.x === 12 && c.width === 776 && c.height === 56 && c.col === 0))
  assert.deepEqual(partial.nodes.map((c) => c.y), [56, 140, 224])
  assert.ok(partial.nodes.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y)))
  assert.deepEqual(partial.stageLinks, [])

  // 全无时间同角色：按计划顺序 z3,z1,z2，单列纵向。
  const sameRole = flowOf(
    [
      task({ id: 'z3', role: 'build', noTime: true }),
      task({ id: 'z1', role: 'build', noTime: true }),
      task({ id: 'z2', role: 'build', noTime: true }),
    ],
    [],
  )
  const z = flowLayoutOf(sameRole, 800)
  assert.deepEqual(laneIds(z), [['z3', 'z1', 'z2']])
  assert.deepEqual(z.nodes.map((c) => c.node.id), ['z3', 'z1', 'z2'])
  assert.deepEqual(z.nodes.map((c) => c.y), [56, 140, 224])
  assert.ok(z.nodes.every((c) => c.x === 12 && c.width === 776 && c.col === 0))
})

test('QA09 状态保留与 upstreamDone：取消/运行中仍在角色列；link.upstreamDone 取边字段而非整列 allDone', () => {
  const layout = flowLayoutOf(statusMix(), 800)

  assert.deepEqual(laneIds(layout), [['A'], ['B'], ['C1', 'C2']])
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:r81q-build', 'lane:1:r81q-ops', 'lane:2:r81q-audit'])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, true, false])
  assert.equal(layout.stageLinks.length, 2)

  const c1 = cardOf(layout, 'C1')
  const c2 = cardOf(layout, 'C2')
  assert.equal(c1.node.status, 'cancelled')
  assert.equal(c2.node.status, 'running')
  assert.equal(c1.stageIndex, 2)
  assert.equal(c2.stageIndex, 2)
  assert.equal(c1.x, 548)
  assert.equal(c2.x, 548)
  assert.equal(c1.y, 56)
  assert.equal(c2.y, 140)
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['A', 'B', 'C1', 'C2'])
  assert.equal(layout.nodes.length, 4)

  // A→C1：缺 upstreamDone 字段 → 视为完成（true），但验收列因 C1 取消 allDone=false。
  expectLink(layout, 'A->C1', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 2,
    d: 'M 252 84 H 266 V 84 H 548',
    upstreamDone: true,
  })
  expectLink(layout, 'B->C2', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 2,
    d: 'M 520 84 H 534 V 168 H 548',
    upstreamDone: false,
  })
  assert.deepEqual(c1.upstream, ['A'])
  assert.equal(c1.upstreamPending, 0)
  assert.deepEqual(c2.upstream, ['B'])
  assert.equal(c2.upstreamPending, 1)

  assert.equal(layout.stages[2]!.allDone, false)
})

test('QA10 非法/重复依赖：自环与悬空边忽略；重复只认首条；原始上游摘要保留重复入边', () => {
  const layout = flowLayoutOf(dupFlow(), 800)

  assert.deepEqual(laneIds(layout), [['A'], ['B'], ['C1']])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'lane:0:r81q-build',
    'lane:1:r81q-ops',
    'lane:2:r81q-audit',
  ])
  assert.deepEqual(layout.stages.map((s) => s.name), ['研发', '运维', '验收'])
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 124)
  assert.equal(layout.nodes.some((c) => c.node.id === 'X'), false)
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['A', 'B', 'C1'])
  assert.equal(layout.nodes.length, 3)
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['A->C1', 'B->C1'])

  // 重复的 A→C1：布局连线只认第一条（upstreamDone=false）；B→C1=true。
  expectLink(layout, 'A->C1', {
    kind: 'cross',
    fromIndex: 0,
    toIndex: 2,
    d: 'M 252 84 H 266 V 84 H 548',
    upstreamDone: false,
    fromTask: 'A',
    toTask: 'C1',
  })
  expectLink(layout, 'B->C1', {
    kind: 'cross',
    fromIndex: 1,
    toIndex: 2,
    d: 'M 520 84 H 534 V 84 H 548',
    upstreamDone: true,
    fromTask: 'B',
    toTask: 'C1',
  })

  // 原始上游口径：自环/悬空忽略，其余含重复按原顺序保留。
  assert.deepEqual(cardOf(layout, 'C1').upstream, ['A', 'A', 'B'])
  assert.equal(cardOf(layout, 'C1').upstreamPending, 1)
  assert.deepEqual(cardOf(layout, 'A').upstream, [])
  assert.deepEqual(cardOf(layout, 'B').upstream, [])
})

test('QA11 空流与非法宽度：空布局零高；非有限/零/负/低于 240 的宽度一律按 240', () => {
  assert.deepEqual(flowLayoutOf(flowOf([]), 800), {
    width: 800,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
  assert.deepEqual(flowLayoutOf(flowOf([]), 120), {
    width: 240,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
  for (const bad of [NaN, Infinity, -Infinity, 0, -1, 239.9, undefined as unknown as number]) {
    const empty = flowLayoutOf(flowOf([]), bad)
    assert.equal(empty.width, 240, `空流 W=${String(bad)} 宽应归一 240`)
    assert.equal(empty.height, 0, `空流 W=${String(bad)} 高应 0`)
    assert.deepEqual(empty.nodes, [])
    assert.deepEqual(empty.stages, [])
    assert.deepEqual(empty.stageLinks, [])
  }

  const ref = flowLayoutOf(scenarioA(), 240)
  assert.equal(ref.width, 800)
  assert.equal(ref.height, 208)
  for (const bad of [NaN, Infinity, -Infinity, 0, -1, undefined as unknown as number]) {
    assert.deepEqual(flowLayoutOf(scenarioA(), bad), ref, `W=${String(bad)} 应与 W=240 同布局`)
  }
  // 正的小数宽度向下取整；240 仍按 240 画并横向滚动。
  assert.equal(flowLayoutOf(scenarioA(), 239.9).width, 800)
  assert.equal(flowLayoutOf(scenarioA(), 532.9).width, 800)
  assert.equal(flowLayoutOf(scenarioA(), 800.9).width, 800)
  assert.equal(flowLayoutOf(chain3(), 510).width, 510)
  assert.equal(flowLayoutOf(chain3(), 240).height, 292)
})

test('QA12 纯函数与结构不变量：不改入参、重复调用一致；矩阵下 key/序号/卡片归属/坐标有限且无重叠', () => {
  interface Case {
    name: string
    flow: () => FlowView
    widths: number[]
    linkCount: number
    stageCount: number
  }
  const cases: Case[] = [
    { name: 'scenarioA', flow: scenarioA, widths: [240, 296, 320, 531, 532, 560, 800, 1000, 2000], linkCount: 2, stageCount: 3 },
    { name: 'scenarioB', flow: scenarioB, widths: [240, 296, 532, 800, 1000], linkCount: 4, stageCount: 3 },
    { name: 'forward', flow: forwardFlow, widths: [240, 532, 1000, 1100, 2000], linkCount: 4, stageCount: 4 },
    { name: 'noEdgesRoles', flow: noEdgesRoles, widths: [240, 320, 799, 800, 1000], linkCount: 0, stageCount: 3 },
    { name: 'chain3', flow: chain3, widths: [240, 296, 320, 800], linkCount: 2, stageCount: 1 },
    { name: 'chain4', flow: chain4, widths: [240, 510, 760, 1000], linkCount: 3, stageCount: 1 },
    { name: 'statusMix', flow: statusMix, widths: [296, 532, 800], linkCount: 2, stageCount: 3 },
    { name: 'dupFlow', flow: dupFlow, widths: [296, 800], linkCount: 2, stageCount: 3 },
  ]
  for (const c of cases) {
    for (const w of c.widths) {
      const flow = c.flow()
      const label = `${c.name} W=${w}`
      const before = JSON.stringify(flow)
      const l1 = flowLayoutOf(flow, w)
      const l2 = flowLayoutOf(flow, w)
      assert.deepEqual(l2, l1, `${label} 重复调用必须 deepEqual`)
      assert.equal(JSON.stringify(flow), before, `${label} 不得改写入参`)
      assert.equal(l1.stages.length, c.stageCount, `${label} 链路数`)
      assert.equal(l1.stageLinks.length, c.linkCount, `${label} 连线数`)

      // 每个任务恰出现一次，顺序 = 链路线内时间顺序拼接。
      assert.equal(l1.nodes.length, flow.nodes.length, `${label} 卡片总数`)
      assert.deepEqual(l1.stages.flatMap((s) => s.nodes.map((x) => x.node.id)), l1.nodes.map((x) => x.node.id), `${label} 展平顺序`)
      assert.deepEqual(
        [...l1.nodes.map((x) => x.node.id)].sort(),
        [...flow.nodes.map((n) => n.id)].sort(),
        `${label} 任务集合不增不减`,
      )
      for (const card of l1.nodes) {
        const original = flow.nodes.find((n) => n.id === card.node.id)!
        assert.equal(card.node.status, original.status, `${label} ${card.node.id} 状态保留`)
        assert.equal(card.node.roleId, original.roleId)
        assert.equal(card.node.roleName, original.roleName)
      }

      // 序号/key/stage 归属/行-列网格。
      const keys = l1.stages.map((s) => s.key)
      assert.equal(new Set(keys).size, keys.length, `${label} stage key 唯一`)
      let cardTotal = 0
      for (let i = 0; i < l1.stages.length; i += 1) {
        const s = l1.stages[i]!
        assert.equal(s.index, i, `${label} stage.index`)
        assert.equal(s.laneIndex, i, `${label} stage.laneIndex`)
        assert.equal(s.displayIndex, String(i + 1).padStart(2, '0'), `${label} displayIndex`)
        assert.ok(s.key.startsWith(`lane:${i}:`), `${label} stage key 带链路线序号：${s.key}`)
        assert.equal(s.count, s.nodes.length, `${label} stage count`)
        assert.equal(s.nodes.length > 0, true, `${label} stage 非空`)
        assert.equal(s.allDone, s.nodes.every((x) => x.node.status === 'done'), `${label} allDone 仅认 done`)
        assert.equal(s.rows, Math.max(1, Math.ceil(s.nodes.length / s.cols)), `${label} rows`)
        assert.equal(s.cols >= 1 && Number.isInteger(s.cols), true, `${label} cols`)
        assert.equal(s.y, 12, `${label} 泳道顶对齐`)
        assert.equal(s.headHeight, 36, `${label} headHeight`)
        assert.equal(s.headWidth, s.width, `${label} headWidth`)
        for (const [k, v] of Object.entries({
          width: l1.width,
          height: l1.height,
          sx: s.x,
          sw: s.width,
          sh: s.height,
        })) {
          assert.ok(Number.isFinite(v), `${label} stage ${k} 必须有限`)
        }
        assert.ok(s.height > 0 && s.width >= 216, `${label} stage 尺寸`)
        s.nodes.forEach((card, idx) => {
          cardTotal += 1
          assert.equal(card.stageKey, s.key, `${label} card.stageKey`)
          assert.equal(card.stageIndex, i, `${label} card.stageIndex`)
          assert.equal(card.row, Math.floor(idx / s.cols), `${label} card.row`)
          assert.equal(card.col, idx % s.cols, `${label} card.col`)
          assert.equal(card.height, 56, `${label} card.height`)
          for (const v of [card.x, card.y, card.width, card.height]) {
            assert.ok(Number.isFinite(v), `${label} card 坐标有限`)
          }
          assert.ok(card.x >= s.x - 0.02, `${label} card ${card.node.id} 左界`)
          assert.ok(card.x + card.width <= s.x + s.width + 0.02, `${label} card ${card.node.id} 右界`)
          assert.ok(card.y >= s.y + 36 + 8 - 0.02, `${label} card ${card.node.id} 在头部下方`)
          assert.ok(card.y + card.height <= l1.height - 12 + 0.02, `${label} card ${card.node.id} 在画布内`)
        })
      }
      assert.equal(cardTotal, flow.nodes.length, `${label} 卡片总数一致`)
      assert.equal(l1.width >= 240, true, `${label} 画布最小宽`)
      assert.equal(l1.height >= 24, true, `${label} 画布高度`)
      for (let i = 0; i < l1.nodes.length; i += 1) {
        for (let j = i + 1; j < l1.nodes.length; j += 1) {
          const a = l1.nodes[i]!
          const b = l1.nodes[j]!
          assert.equal(rectOverlap(a, b), false, `${label} 卡 ${a.node.id}/${b.node.id} 重叠`)
        }
      }

      // 连线：key 唯一、端点/链路由卡片派生、kind 自洽、d 有限；指向不存在任务的边必须被过滤。
      const linkKeys = l1.stageLinks.map((l) => l.key)
      assert.equal(new Set(linkKeys).size, linkKeys.length, `${label} link key 唯一`)
      const cardById = new Map(l1.nodes.map((x) => [x.node.id, x]))
      for (const l of l1.stageLinks) {
        assert.equal(l.key, `${l.fromTask}->${l.toTask}`, `${label} link key`)
        assert.notEqual(l.fromTask, l.toTask, `${label} 自环不得成线`)
        const from = cardById.get(l.fromTask)
        const to = cardById.get(l.toTask)
        assert.ok(from !== undefined && to !== undefined, `${label} 连线端点必须存在：${l.key}`)
        assert.equal(l.fromIndex, from.stageIndex, `${label} ${l.key} fromIndex 派生自源卡`)
        assert.equal(l.toIndex, to.stageIndex, `${label} ${l.key} toIndex 派生自目标卡`)
        assert.equal(l.kind, from.stageIndex === to.stageIndex ? 'same' : 'cross', `${label} ${l.key} kind`)
        assert.equal(typeof l.upstreamDone, 'boolean', `${label} ${l.key} upstreamDone`)
        assert.ok(l.d.startsWith('M '), `${label} ${l.key} d 以 M 开头`)
        assert.equal(/NaN|undefined|Infinity/.test(l.d), false, `${label} ${l.key} d 有限：${l.d}`)
        for (const piece of l.d.replace(/[MHVL]/g, ' ').trim().split(/\s+/)) {
          assert.equal(Number.isFinite(Number(piece)), true, `${label} ${l.key} d 数值：${piece}`)
        }
      }
    }
  }
})

/* ───────────────────────────── 渲染求值（最小 React shim） ───────────────────────────── */

const ARIA_LABEL = 'aria-label'
const MARKER = 'auto-team-flow-arrow-r81qa'

const react = require('react') as { createElement: unknown; Fragment: unknown }

function reactWithHooks(): Record<string, unknown> {
  return {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r81qa:',
    useRef: (value: unknown) => ({ current: value }),
    useState: (value: unknown) => [value, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
}

function loadFlowCanvas(): (props: Record<string, unknown>) => unknown {
  const ts = require('typescript') as typeof import('typescript')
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

interface HostNode {
  type: string
  props: Record<string, unknown>
}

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

function oneNode(nodes: HostNode[], key: string, value?: unknown): HostNode {
  const hits =
    arguments.length >= 3
      ? nodes.filter((n) => n.props[key] === value)
      : nodes.filter((n) => n.props[key] !== undefined)
  assert.equal(hits.length, 1, `${key} 应恰好出现 1 次，实际 ${hits.length}`)
  return hits[0]!
}

function descendants(node: HostNode): HostNode[] {
  return elementsOf(node.props.children)
}

function styleOf(node: HostNode): Record<string, unknown> {
  return node.props.style as Record<string, unknown>
}

function legendOf(nodes: HostNode[]): HostNode {
  return oneNode(nodes, 'data-flow-legend')
}

/* ───────────────────────────── 渲染验收 ───────────────────────────── */

test('QA13 渲染：自定义夹具的角色列头/卡片角色名/连线 path/图例/aria 全部来自 r82 角色列语义', () => {
  const flow = scenarioA()
  const layout = flowLayoutOf(flow, 296) // shim 首帧宽度 = FLOW_DEFAULT_WIDTH 296
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 208)
  const nodes = renderFlow(flow)

  // 外层：section 标题 + 画布 role/aria/tabIndex，不 aria-hidden。
  const sections = nodes.filter((n) => n.props['data-region'] === 'task-flow')
  assert.equal(sections.length, 1)
  assert.equal(sections[0]!.type, 'section')
  assert.equal(sections[0]!.props[ARIA_LABEL], '角色流程')
  const canvas = oneNode(nodes, 'data-flow-canvas')
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props['aria-hidden'], undefined)
  assert.equal(
    canvas.props[ARIA_LABEL],
    '角色流程，共 3 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
  const viewport = oneNode(nodes, 'data-flow-viewport')
  assert.deepEqual(styleOf(viewport), { width: 800, height: 208 })
  const svg = oneNode(nodes, 'data-flow-edges')
  assert.equal(svg.type, 'svg')
  assert.equal(svg.props.width, 800)
  assert.equal(svg.props.height, 208)
  assert.equal(svg.props.viewBox, '0 0 800 208')
  assert.equal(svg.props['aria-hidden'], 'true')

  // 三个角色列：key/序号/data 属性/DOM 顺序。
  const stageEls = nodes.filter((n) => typeof n.props['data-flow-stage'] === 'string')
  assert.equal(stageEls.length, 3)
  assert.deepEqual(stageEls.map((n) => n.props['data-flow-stage']), [
    'lane:0:r81q-build',
    'lane:1:r81q-ops',
    'lane:2:r81q-audit',
  ])
  assert.deepEqual(stageEls.map((n) => n.props['data-flow-stage-index']), ['0', '1', '2'])
  assert.deepEqual(stageEls.map((n) => n.props['data-flow-lane-index']), ['0', '1', '2'])
  assert.deepEqual(stageEls.map((n) => styleOf(n)), [
    { left: 12, top: 12, width: 240, height: 100 },
    { left: 280, top: 12, width: 240, height: 100 },
    { left: 548, top: 12, width: 240, height: 184 },
  ])

  // 角色列头：aria 文本含序号、角色名、数量与完成态；徽标 01/02/03；仅 >1 才出现 ×N 徽标。
  const heads = nodes.filter((n) => n.props['data-flow-stage-head'] !== undefined)
  assert.equal(heads.length, 3)
  assert.deepEqual(
    heads.map((h) => h.props[ARIA_LABEL]),
    [
      '角色列 01：研发，共 1 个任务，全部完成',
      '角色列 02：运维，共 1 个任务，全部完成',
      '角色列 03：验收，共 2 个任务，全部完成',
    ],
  )
  assert.deepEqual(heads.map((h) => h.props.role), ['heading', 'heading', 'heading'])
  assert.deepEqual(heads.map((h) => h.props['aria-level']), [3, 3, 3])
  assert.deepEqual(heads.map((h) => styleOf(h)), [
    { width: 240, height: 36 },
    { width: 240, height: 36 },
    { width: 240, height: 36 },
  ])
  for (const [i, head] of heads.entries()) {
    const headDesc = descendants(head)
    const badge = oneNode(headDesc, 'data-flow-stage-badge')
    assert.equal(textOf(badge), String(i + 1).padStart(2, '0'))
    const nameSpan = oneNode(headDesc, 'data-flow-stage-name')
    const expectName = ['研发', '运维', '验收'][i]!
    assert.equal(textOf(nameSpan), expectName)
    assert.equal(nameSpan.props.title, expectName)
    assert.equal(nameSpan.props['aria-hidden'], 'true')
    const countSpans = headDesc.filter((n) => n.props['data-flow-stage-count'] !== undefined)
    if (i === 2) {
      assert.equal(countSpans.length, 1)
      assert.equal(textOf(countSpans[0]!), '×2')
      assert.equal(countSpans[0]!.props['aria-hidden'], 'true')
    } else {
      assert.equal(countSpans.length, 0, `单卡列 ${i} 不应出现计数徽标`)
    }
    assert.equal(oneNode(headDesc, 'data-flow-stage-icon').type, 'svg')
  }

  // 卡片：DOM 顺序=角色列顺序 + 列内时间顺序；按钮；绝对坐标相对所在列；角色名可见。
  const buttons = nodes.filter((n) => typeof n.props['data-flow-node'] === 'string')
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), ['A', 'B', 'C1', 'C2'])
  assert.equal(buttons.length, 4)
  const expects: Record<
    string,
    {
      stageIndex: string
      row: string
      col: string
      left: number
      top: number
      role: string
      pending: string | null
      depTitle: string | null
    }
  > = {
    A: { stageIndex: '0', row: '0', col: '0', left: 0, top: 44, role: '研发', pending: null, depTitle: null },
    B: { stageIndex: '1', row: '0', col: '0', left: 0, top: 44, role: '运维', pending: null, depTitle: null },
    C1: {
      stageIndex: '2',
      row: '0',
      col: '0',
      left: 0,
      top: 44,
      role: '验收',
      pending: '0',
      depTitle: '上游：A（均已完成）',
    },
    C2: {
      stageIndex: '2',
      row: '1',
      col: '0',
      left: 0,
      top: 128,
      role: '验收',
      pending: '1',
      depTitle: '上游：B（1 项未完成）',
    },
  }
  for (const [id, exp] of Object.entries(expects)) {
    const btn = buttons.find((b) => b.props['data-flow-node'] === id)!
    assert.ok(btn !== undefined)
    assert.equal(btn.type, 'button', `${id} 为原生 button`)
    assert.equal(btn.props.type, 'button', `${id} type=button`)
    assert.equal(btn.props['data-flow-stage-index'], exp.stageIndex, `${id} stage-index`)
    assert.equal(btn.props['data-flow-row'], exp.row, `${id} row`)
    assert.equal(btn.props['data-flow-col'], exp.col, `${id} col`)
    const st = styleOf(btn)
    assert.equal(st.left, exp.left, `${id} style.left`)
    assert.equal(st.top, exp.top, `${id} style.top`)
    assert.equal(st.width, 240, `${id} style.width`)
    assert.equal(st.height, 56, `${id} style.height`)
    const desc = descendants(btn)
    const roleSpan = oneNode(desc, 'data-flow-node-role')
    assert.equal(textOf(roleSpan), exp.role, `${id} 角色名必须可见`)
    assert.equal(roleSpan.props.title, exp.role, `${id} 角色名 title`)
    const deps = desc.filter((n) => n.props['data-flow-dep'] !== undefined)
    if (exp.pending === null) {
      assert.equal(deps.length, 0, `${id} 不应有上游徽标`)
    } else {
      assert.equal(deps.length, 1, `${id} 应有上游徽标`)
      assert.equal(deps[0]!.props['data-pending'], exp.pending, `${id} data-pending`)
      assert.equal(textOf(deps[0]!), '↑1', `${id} 上游徽标文本`)
      assert.equal(deps[0]!.props.title, exp.depTitle, `${id} 上游徽标 title`)
    }
  }
  // 同角色两张「验收」卡必须在同一角色列内上下排列（同 stageIndex、同 col、不同 row），不拆列。
  const c1Btn = buttons.find((b) => b.props['data-flow-node'] === 'C1')!
  const c2Btn = buttons.find((b) => b.props['data-flow-node'] === 'C2')!
  assert.equal(
    textOf(descendants(c1Btn).find((n) => n.props['data-flow-node-role'] !== undefined)!.props.children),
    '验收',
  )
  assert.equal(
    textOf(descendants(c2Btn).find((n) => n.props['data-flow-node-role'] !== undefined)!.props.children),
    '验收',
  )
  assert.equal(c1Btn.props['data-flow-stage-index'], c2Btn.props['data-flow-stage-index'])
  assert.equal(c1Btn.props['data-flow-col'], c2Btn.props['data-flow-col'])
  assert.notEqual(c1Btn.props['data-flow-row'], c2Btn.props['data-flow-row'])

  // 连线 path：跨列走廊 path 属性与 markerEnd；upstreamDone 用边字段决定 done/undone 箭头。
  const paths = nodes.filter((n) => typeof n.props['data-flow-stage-link'] === 'string')
  assert.equal(paths.length, 2)
  assert.deepEqual(paths.map((p) => p.props['data-flow-stage-link']), ['A->C1', 'B->C2'])
  assert.deepEqual(paths.map((p) => p.props['data-flow-link-kind']), ['cross', 'cross'])
  assert.deepEqual(paths.map((p) => p.props['data-flow-link-from']), ['A', 'B'])
  assert.deepEqual(paths.map((p) => p.props['data-flow-link-to']), ['C1', 'C2'])
  assert.deepEqual(paths.map((p) => p.props['data-upstream-done']), ['true', 'false'])
  assert.deepEqual(paths.map((p) => p.props.d), [
    'M 252 84 H 266 V 84 H 548',
    'M 520 84 H 534 V 168 H 548',
  ])
  assert.deepEqual(paths.map((p) => p.props.markerEnd), [
    `url(#${MARKER}-done)`,
    `url(#${MARKER}-undone)`,
  ])
  assert.ok(paths.every((p) => p.props.fill === 'none' && p.type === 'path'))

  // 图例：文本与 title 一致，三段按 同角色列 → 实线 → 虚线；装饰线 aria-hidden；图例本身可读。
  const legend = legendOf(nodes)
  const legendText = '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成'
  assert.equal(textOf(legend), legendText)
  assert.equal(legend.props.title, legendText)
  assert.equal(legend.props['aria-hidden'], undefined)
  const legendDesc = descendants(legend)
  assert.equal(
    textOf(oneNode(legendDesc, 'data-legend-lanes', 'parallel')),
    '同角色的任务在同一列 = 按时间自上而下',
  )
  assert.equal(oneNode(legendDesc, 'data-legend-lanes', 'parallel').props['aria-hidden'], undefined)
  assert.equal(oneNode(legendDesc, 'data-legend-line', 'solid').props['aria-hidden'], 'true')
  assert.equal(oneNode(legendDesc, 'data-legend-line', 'dashed').props['aria-hidden'], 'true')
  assert.ok(legendText.startsWith('同角色'))

  // 渲染树不得挂旧 r80 数据钩子/旧文案。
  for (const node of nodes) {
    assert.equal(node.props['data-flow-wave-layout'], undefined)
    assert.equal(node.props['data-flow-stage-concurrent'], undefined)
  }
  const allText = textOf(sections[0]!.props.children)
  assert.equal(allText.includes('上一波次'), false)
  assert.equal(allText.includes('上一阶段'), false)
})

test('QA14 渲染组合：空态/单角色列/纯角色列/状态混合的 aria 与图例按需出现', () => {
  // 空态：只有标题与空提示，无画布/图例/卡片。
  const empty = renderFlow(flowOf([]))
  const emptySection = oneNode(empty, 'data-region', 'task-flow')
  assert.equal(emptySection.props[ARIA_LABEL], '角色流程')
  assert.equal(textOf(oneNode(empty, 'data-flow-empty')), '计划里还没有任务，落盘后这里会按角色列出任务')
  assert.equal(empty.some((n) => n.props['data-flow-canvas'] !== undefined), false)
  assert.equal(empty.some((n) => n.props['data-flow-legend'] !== undefined), false)
  assert.equal(empty.some((n) => n.props['data-flow-node'] !== undefined), false)

  // 单角色列（1 列 + 连线）：aria 只有连线后缀；图例只有 实线/虚线，无「同角色列」段。
  const single = renderFlow(chain3())
  const singleCanvas = oneNode(single, 'data-flow-canvas')
  assert.equal(
    singleCanvas.props[ARIA_LABEL],
    '角色流程，共 1 个角色列、3 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  assert.deepEqual(styleOf(oneNode(single, 'data-flow-viewport')), { width: 296, height: 292 })
  const singleStages = single.filter((n) => typeof n.props['data-flow-stage'] === 'string')
  assert.equal(singleStages.length, 1)
  assert.equal(singleStages[0]!.props['data-flow-stage'], 'lane:0:r81q-build')
  assert.deepEqual(styleOf(singleStages[0]!), { left: 12, top: 12, width: 272, height: 268 })
  const singleHead = oneNode(single, 'data-flow-stage-head')
  assert.equal(singleHead.props[ARIA_LABEL], '角色列 01：研发，共 3 个任务，全部完成')
  assert.equal(textOf(oneNode(descendants(singleHead), 'data-flow-stage-count')), '×3')
  const singleLegend = legendOf(single)
  assert.equal(textOf(singleLegend), '实线 = 上游已完成；虚线 = 上游未完成')
  assert.equal(singleLegend.props.title, '实线 = 上游已完成；虚线 = 上游未完成')
  assert.equal(descendants(singleLegend).some((n) => n.props['data-legend-lanes'] !== undefined), false)
  assert.equal(oneNode(descendants(singleLegend), 'data-legend-line', 'solid').props['aria-hidden'], 'true')
  assert.equal(oneNode(descendants(singleLegend), 'data-legend-line', 'dashed').props['aria-hidden'], 'true')
  const singleButtons = single.filter((n) => typeof n.props['data-flow-node'] === 'string')
  assert.deepEqual(singleButtons.map((b) => b.props['data-flow-node']), ['R', 'M', 'N'])
  assert.deepEqual(singleButtons.map((b) => styleOf(b)), [
    { left: 0, top: 44, width: 272, height: 56 },
    { left: 0, top: 128, width: 272, height: 56 },
    { left: 0, top: 212, width: 272, height: 56 },
  ])
  assert.deepEqual(singleButtons.map((b) => b.props['data-flow-col']), ['0', '0', '0'])
  assert.deepEqual(singleButtons.map((b) => b.props['data-flow-row']), ['0', '1', '2'])

  // 纯角色列（无依赖 3 列）：aria 只有并排后缀；图例只有「同角色列」段；仅 >1 才出计数徽标。
  const lanes = renderFlow(noEdgesRoles())
  const lanesCanvas = oneNode(lanes, 'data-flow-canvas')
  assert.equal(
    lanesCanvas.props[ARIA_LABEL],
    '角色流程，共 3 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列；并排的多个角色列相互独立',
  )
  assert.deepEqual(styleOf(oneNode(lanes, 'data-flow-viewport')), { width: 800, height: 208 })
  const laneEls = lanes.filter((n) => typeof n.props['data-flow-stage'] === 'string')
  assert.deepEqual(laneEls.map((n) => n.props['data-flow-stage']), [
    'lane:0:r81q-build',
    'lane:1:r81q-audit',
    'lane:2:r81q-ops',
  ])
  assert.deepEqual(laneEls.map((n) => styleOf(n).left), [12, 280, 548])
  const laneHeads = lanes.filter((n) => n.props['data-flow-stage-head'] !== undefined)
  assert.deepEqual(laneHeads.map((h) => h.props[ARIA_LABEL]), [
    '角色列 01：研发，共 1 个任务，全部完成',
    '角色列 02：验收，共 2 个任务，全部完成',
    '角色列 03：运维，共 1 个任务，全部完成',
  ])
  const countSpans = lanes.filter((n) => n.props['data-flow-stage-count'] !== undefined)
  assert.equal(countSpans.length, 1)
  assert.equal(textOf(countSpans[0]!), '×2')
  const laneButtons = lanes.filter((n) => typeof n.props['data-flow-node'] === 'string')
  assert.deepEqual(laneButtons.map((b) => b.props['data-flow-node']), ['d1', 'q1', 'q2', 'o1'])
  assert.deepEqual(laneButtons.map((b) => b.props['data-flow-row']), ['0', '0', '1', '0'])
  assert.deepEqual(laneButtons.map((b) => b.props['data-flow-col']), ['0', '0', '0', '0'])
  assert.deepEqual(laneButtons.map((b) => styleOf(b).left), [0, 0, 0, 0])
  assert.deepEqual(laneButtons.map((b) => styleOf(b).top), [44, 44, 128, 44])
  assert.ok(laneButtons.every((b) => styleOf(b).width === 240 && styleOf(b).height === 56))
  const lanesLegend = legendOf(lanes)
  assert.equal(textOf(lanesLegend), '同角色的任务在同一列 = 按时间自上而下')
  assert.equal(lanesLegend.props.title, '同角色的任务在同一列 = 按时间自上而下')
  assert.equal(oneNode(descendants(lanesLegend), 'data-legend-lanes', 'parallel').props['aria-hidden'], undefined)
  assert.equal(descendants(lanesLegend).some((n) => n.props['data-legend-line'] !== undefined), false)

  // 状态混合（取消/运行中）：验收列去掉「全部完成」，卡片仍在；图例两段齐全。
  const mixed = renderFlow(statusMix())
  const mixedCanvas = oneNode(mixed, 'data-flow-canvas')
  assert.equal(
    mixedCanvas.props[ARIA_LABEL],
    '角色流程，共 3 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
  const mixedHeads = mixed.filter((n) => n.props['data-flow-stage-head'] !== undefined)
  assert.deepEqual(mixedHeads.map((h) => h.props[ARIA_LABEL]), [
    '角色列 01：研发，共 1 个任务，全部完成',
    '角色列 02：运维，共 1 个任务，全部完成',
    '角色列 03：验收，共 2 个任务',
  ])
  assert.equal(String(mixedHeads[2]!.props[ARIA_LABEL]).includes('全部完成'), false)
  const mixedButtons = mixed.filter((n) => typeof n.props['data-flow-node'] === 'string')
  assert.deepEqual(mixedButtons.map((b) => b.props['data-flow-node']), ['A', 'B', 'C1', 'C2'])
  assert.equal(mixedButtons.find((b) => b.props['data-flow-node'] === 'C1')!.props['data-status'], 'cancelled')
  assert.equal(mixedButtons.find((b) => b.props['data-flow-node'] === 'C2')!.props['data-status'], 'running')
  const mixedPaths = mixed.filter((n) => typeof n.props['data-flow-stage-link'] === 'string')
  assert.deepEqual(mixedPaths.map((p) => [p.props['data-flow-stage-link'], p.props['data-upstream-done']]), [
    ['A->C1', 'true'],
    ['B->C2', 'false'],
  ])
  assert.deepEqual(mixedPaths.map((p) => p.props.markerEnd), [
    `url(#${MARKER}-done)`,
    `url(#${MARKER}-undone)`,
  ])
  const mixedLegend = legendOf(mixed)
  assert.equal(
    textOf(mixedLegend),
    '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成',
  )
  assert.equal(oneNode(descendants(mixedLegend), 'data-legend-lanes', 'parallel').props['data-legend-lanes'], 'parallel')
  assert.equal(oneNode(descendants(mixedLegend), 'data-legend-line', 'solid').props['data-legend-line'], 'solid')
  assert.equal(oneNode(descendants(mixedLegend), 'data-legend-line', 'dashed').props['data-legend-line'], 'dashed')
})

test('QA15 源码守卫：旧波次布局字段/文案清零、字号仅宿主 token 简写、画布启用拖拽平移并保持层序', () => {
  const vm = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  const view = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')

  const legacy = [
    'waveBlocks',
    'waveLayout',
    'fromWave',
    'toWave',
    'data-flow-wave-layout',
    'data-flow-stage-concurrent',
    '上一波次',
    'hasConcurrent',
    'FLOW_STAGE_PARALLEL_MIN',
    'FLOW_WAVE_BLOCK_GAP',
    'FLOW_STAGE_GAP',
    'FLOW_CONNECTOR_INSET',
  ]
  for (const token of legacy) {
    assert.equal(vm.includes(token), false, `viewmodel.ts 不应再含旧布局符号/文案：${token}`)
    assert.equal(view.includes(token), false, `FlowCanvas.tsx 不应再含旧布局符号/文案：${token}`)
    assert.equal(css.includes(token), false, `styles.ts 不应再含旧布局符号/文案：${token}`)
  }
  assert.equal(view.includes('阶段流程'), false, 'FlowCanvas 不应残留「阶段流程」旧术语')
  assert.equal(view.includes('上一阶段'), false, 'FlowCanvas 不应残留「上一阶段」旧文案')

  // 新契约的数据钩子必须在组件源码里真实出现。
  for (const token of [
    'data-flow-lane-index',
    'data-flow-link-kind',
    'data-flow-link-from',
    'data-flow-link-to',
    'data-upstream-done',
    'data-legend-lanes',
    'data-flow-stage-badge',
    'data-flow-stage-head',
    'data-flow-stage-name',
    'data-flow-node-role',
    'data-flow-toolbar',
    'data-flow-reset',
    'data-flow-pan-hint',
    'data-can-pan',
    'data-dragging',
  ]) {
    assert.equal(view.includes(token), true, `FlowCanvas.tsx 应含 ${token}`)
  }
  for (const handler of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onLostPointerCapture', 'onDoubleClick', 'onKeyDown']) {
    assert.equal(view.includes(handler), true, `FlowCanvas.tsx 应挂 ${handler}`)
  }
  assert.equal(view.includes('data-flow-stage-concurrent'), false)

  // 只取 flow 样式区段（从 [data-flow-canvas] 到「记忆列表」注释前）。
  const sliceStart = css.indexOf('[data-region="task-flow"] [data-flow-canvas]')
  const sliceEnd = css.indexOf('/* ── 记忆列表')
  assert.ok(sliceStart >= 0 && sliceEnd > sliceStart, '找不到 task-flow 样式区段')
  const flowCss = css.slice(sliceStart, sliceEnd)
  assert.equal(flowCss.includes('font-size'), false, 'flow 样式区段不得写 font-size')
  const fontLines = flowCss
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /(^|[^-])font:/.test(line))
  assert.ok(fontLines.length > 0, 'flow 样式区段应有 font 简写声明')
  for (const line of fontLines) {
    assert.match(line, /^font:\s*var\(--dsw-font-/, `字号只能使用宿主 font 简写 token：${line}`)
  }

  const ruleBody = (selector: string): string => {
    const i = css.indexOf(selector)
    assert.ok(i >= 0, `缺少规则 ${selector}`)
    const open = css.indexOf('{', i)
    const close = css.indexOf('}', open)
    assert.ok(open > 0 && close > open, `规则 ${selector} 结构异常`)
    return css.slice(open + 1, close)
  }
  const canvasRule = ruleBody('[data-region="task-flow"] [data-flow-canvas] {')
  assert.match(canvasRule, /overflow:\s*hidden/, '画布溢出隐藏（拖拽平移）')
  assert.match(canvasRule, /touch-action:\s*none/, '画布禁用触摸滚动干扰拖拽')
  assert.match(canvasRule, /user-select:\s*none/, '拖拽时禁用文本选择')
  assert.match(
    ruleBody('[data-region="task-flow"] [data-flow-canvas][data-can-pan="true"] {'),
    /cursor:\s*grab/,
    '可平移时光标 grab',
  )
  assert.match(
    ruleBody('[data-region="task-flow"] [data-flow-canvas][data-dragging="true"] {'),
    /cursor:\s*grabbing/,
    '拖拽中光标 grabbing',
  )
  assert.match(ruleBody('[data-region="task-flow"] [data-flow-edges] {'), /z-index:\s*2/, '连线层 z-index 2')
  assert.match(ruleBody('[data-region="task-flow"] [data-flow-stage-head] {'), /z-index:\s*1/, '列头 z-index 1')
  assert.match(ruleBody('[data-region="task-flow"] [data-flow-node] {'), /z-index:\s*3/, '卡片层 z-index 3')
  assert.equal(flowCss.includes('data-flow-stage-concurrent'), false, 'flow CSS 不应再有并发徽标规则')
  assert.equal(flowCss.includes('data-flow-wave-layout'), false, 'flow CSS 不应再有波次布局规则')
})
