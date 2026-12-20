/**
 * r86 · 实现方测试：依赖层级布局引擎（只画相邻层箭头 + 依赖/编号字段 + 新卡片几何）。
 *
 * 口径：docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md §11.A（R86-A1–A16）。
 * 全部直接调纯函数 flowLayoutOf / flowRevealPan / flowPanMaxOf / 文案纯函数（不渲染 FlowCanvas）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import * as viewmodel from '../src/client/viewmodel.ts'
import {
  FLOW_CARD_HEIGHT,
  FLOW_CARD_ROW_GAP,
  FLOW_CARD_ROW_STEP,
  flowCodeTextOf,
  flowCodeTitleOf,
  flowDepBadgeTitleOf,
  flowDependencySummaryOf,
  flowDependencyTextOf,
  flowDependencyTitleOf,
  flowLayoutOf,
  flowPanMaxOf,
  flowRevealPan,
} from '../src/client/viewmodel.ts'
import type { FlowCardView, FlowLayout, FlowStageLinkKind } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

interface NodeOpts {
  roleId?: string
  status?: TaskStatus
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration: { state: 'not-started', text: '—' },
  }
}

function edge(from: string, to: string, upstreamDone?: boolean): FlowEdgeView {
  return (upstreamDone === undefined
    ? { from, to }
    : { from, to, upstreamDone }) as unknown as FlowEdgeView
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[]): FlowView {
  return { nodes, edges, columns: 1, rows: 1 } as unknown as FlowView
}

function cardOf(layout: FlowLayout, id: string): FlowCardView {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card, `应存在卡片 ${id}`)
  return card
}

/** F 黄金夹具（design §4.3）：14 任务、5 角色、10 条相邻层边，全部已完成。 */
function fixtureF(): FlowView {
  const roles: Record<string, string> = {
    T1: '角色1',
    T2: '角色1',
    T3: '角色2',
    T4: '角色2',
    T5: '角色2',
    T6: '角色3',
    T7: '角色3',
    T8: '角色3',
    T9: '角色1',
    T10: '角色1',
    T11: '角色4',
    T12: '角色4',
    T13: '角色5',
    T14: '角色5',
  }
  const ids = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12', 'T13', 'T14']
  const nodes = ids.map((id) => nodeOf(id, { roleId: roles[id]! }))
  const edges = [
    edge('T1', 'T6'),
    edge('T2', 'T7'),
    edge('T3', 'T8'),
    edge('T4', 'T8'),
    edge('T6', 'T9'),
    edge('T7', 'T10'),
    edge('T8', 'T11'),
    edge('T8', 'T12'),
    edge('T8', 'T13'),
    edge('T8', 'T14'),
  ]
  return flowOf(nodes, edges)
}

const F_CARDS_1600: Record<string, [number, number, number]> = {
  T1: [21, 79, 241.34],
  T2: [268.34, 79, 241.34],
  T3: [555.67, 79, 241.34],
  T4: [803.01, 79, 241.34],
  T5: [555.67, 167, 241.34],
  T6: [21, 347, 241.34],
  T7: [268.34, 347, 241.34],
  T8: [555.67, 347, 488.67],
  T9: [21, 527, 241.34],
  T10: [268.34, 527, 241.34],
  T11: [555.67, 527, 241.34],
  T12: [803.01, 527, 241.34],
  T13: [1090.33, 527, 241.34],
  T14: [1337.67, 527, 241.34],
}

const F_CARDS_320: Record<string, [number, number, number]> = {
  T1: [21, 79, 240],
  T2: [21, 167, 240],
  T3: [307, 79, 240],
  T4: [307, 167, 240],
  T5: [307, 255, 240],
  T6: [21, 435, 240],
  T7: [21, 523, 240],
  T8: [307, 435, 240],
  T9: [21, 703, 240],
  T10: [21, 791, 240],
  T11: [307, 703, 240],
  T12: [307, 791, 240],
  T13: [593, 703, 240],
  T14: [593, 791, 240],
}

/* ───────────────────────────── A1 常量/类型 ───────────────────────────── */

test('R86-A1 常量与类型：76/88/12、FLOW_PAD_ROUTE_X 删除、旧 kind 被类型拒绝', () => {
  assert.equal(FLOW_CARD_HEIGHT, 76)
  assert.equal(FLOW_CARD_ROW_STEP, 88)
  assert.equal(FLOW_CARD_ROW_STEP - FLOW_CARD_HEIGHT, FLOW_CARD_ROW_GAP)
  assert.equal(FLOW_CARD_ROW_GAP, 12)
  assert.equal('FLOW_PAD_ROUTE_X' in viewmodel, false)
  // @ts-expect-error r86：'span' 已从 FlowStageLinkKind 删除
  const removedSpanKind: FlowStageLinkKind = 'span'
  // @ts-expect-error r86：'same' 已从 FlowStageLinkKind 删除
  const removedSameKind: FlowStageLinkKind = 'same'
  assert.equal(removedSpanKind, 'span')
  assert.equal(removedSameKind, 'same')
})

/* ───────────────────────────── A2–A4 F@1600 ───────────────────────────── */

test('R86-A2 F@1600：宽高 1600×624、层 y/h、7 容器 x/y/h、全部卡片高 76', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.equal(layout.width, 1600)
  assert.equal(layout.height, 624)
  assert.deepEqual(
    layout.levels.map((l) => [l.y, l.height]),
    [
      [12, 240],
      [280, 152],
      [460, 152],
    ],
  )
  assert.deepEqual(
    layout.stages.map((s) => [s.x, s.y, s.height]),
    [
      [12, 38, 126],
      [546.67, 38, 214],
      [12, 306, 126],
      [546.67, 306, 126],
      [12, 486, 126],
      [546.67, 486, 126],
      [1081.33, 486, 126],
    ],
  )
  for (const card of layout.nodes) assert.equal(card.height, 76)
  const t1 = cardOf(layout, 'T1')
  assert.deepEqual([t1.x, t1.y, t1.width, t1.height], [21, 79, 241.34, 76])
  const t5 = cardOf(layout, 'T5')
  assert.deepEqual([t5.x, t5.y], [555.67, 167])
  const t8 = cardOf(layout, 'T8')
  assert.deepEqual([t8.x, t8.y, t8.width, t8.height], [555.67, 347, 488.67, 76])
  const t14 = cardOf(layout, 'T14')
  assert.deepEqual([t14.x, t14.y], [1337.67, 527])
})

test('R86-A3 F@1600：14 张卡片坐标/宽逐项等于 §4.3 表', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.equal(layout.nodes.length, 14)
  for (const [id, [x, y, w]] of Object.entries(F_CARDS_1600)) {
    const card = cardOf(layout, id)
    assert.deepEqual([card.x, card.y, card.width, card.height], [x, y, w, 76], `卡片 ${id}`)
  }
})

test('R86-A4 F@1600：5 条相邻层容器箭头（pair/kind/level/col/d）逐项相等', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.equal(layout.stageLinks.length, 5)
  const expected = [
    {
      fromStage: 'stage:0:0:角色1',
      toStage: 'stage:1:0:角色3',
      fromTask: 'T1',
      toTask: 'T6',
      edges: ['T1->T6', 'T2->T7'],
      kind: 'straight',
      fromLevel: 0,
      toLevel: 1,
      fromCol: 0,
      toCol: 0,
      fromIndex: 0,
      toIndex: 2,
      d: 'M 265.34 164 L 265.34 306',
    },
    {
      fromStage: 'stage:0:1:角色2',
      toStage: 'stage:1:1:角色3',
      fromTask: 'T3',
      toTask: 'T8',
      edges: ['T3->T8', 'T4->T8'],
      kind: 'straight',
      fromLevel: 0,
      toLevel: 1,
      fromCol: 1,
      toCol: 1,
      fromIndex: 1,
      toIndex: 3,
      d: 'M 800.01 252 L 800.01 306',
    },
    {
      fromStage: 'stage:1:0:角色3',
      toStage: 'stage:2:0:角色1',
      fromTask: 'T6',
      toTask: 'T9',
      edges: ['T6->T9', 'T7->T10'],
      kind: 'straight',
      fromLevel: 1,
      toLevel: 2,
      fromCol: 0,
      toCol: 0,
      fromIndex: 2,
      toIndex: 4,
      d: 'M 265.34 432 L 265.34 486',
    },
    {
      fromStage: 'stage:1:1:角色3',
      toStage: 'stage:2:1:角色4',
      fromTask: 'T8',
      toTask: 'T11',
      edges: ['T8->T11', 'T8->T12'],
      kind: 'straight',
      fromLevel: 1,
      toLevel: 2,
      fromCol: 1,
      toCol: 1,
      fromIndex: 3,
      toIndex: 5,
      d: 'M 800.01 432 L 800.01 486',
    },
    {
      fromStage: 'stage:1:1:角色3',
      toStage: 'stage:2:2:角色5',
      fromTask: 'T8',
      toTask: 'T13',
      edges: ['T8->T13', 'T8->T14'],
      kind: 'down',
      fromLevel: 1,
      toLevel: 2,
      fromCol: 1,
      toCol: 2,
      fromIndex: 3,
      toIndex: 6,
      d: 'M 800.01 432 V 446 H 1334.67 V 486',
    },
  ]
  for (let i = 0; i < expected.length; i += 1) {
    const link = layout.stageLinks[i]!
    const exp = expected[i]!
    assert.equal(link.fromStage, exp.fromStage, `link ${i} fromStage`)
    assert.equal(link.toStage, exp.toStage, `link ${i} toStage`)
    assert.equal(link.fromTask, exp.fromTask, `link ${i} fromTask`)
    assert.equal(link.toTask, exp.toTask, `link ${i} toTask`)
    assert.deepEqual(link.edges, exp.edges, `link ${i} edges`)
    assert.equal(link.kind, exp.kind, `link ${i} kind`)
    assert.equal(link.fromLevel, exp.fromLevel, `link ${i} fromLevel`)
    assert.equal(link.toLevel, exp.toLevel, `link ${i} toLevel`)
    assert.equal(link.fromCol, exp.fromCol, `link ${i} fromCol`)
    assert.equal(link.toCol, exp.toCol, `link ${i} toCol`)
    assert.equal(link.fromIndex, exp.fromIndex, `link ${i} fromIndex`)
    assert.equal(link.toIndex, exp.toIndex, `link ${i} toIndex`)
    assert.equal(link.d, exp.d, `link ${i} d`)
    assert.equal(link.upstreamDone, true, `link ${i} upstreamDone`)
  }
  for (const link of layout.stageLinks) {
    assert.equal(link.toLevel, link.fromLevel + 1)
    assert.equal(link.kind === 'straight' || link.kind === 'down', true)
    assert.equal(link.toIndex > link.fromIndex, true)
  }
})

/* ───────────────────────────── A5 F@320 ───────────────────────────── */

test('R86-A5 F@320：宽高 854×888、层/容器几何、卡片 240×76 坐标表、5 条 d', () => {
  const layout = flowLayoutOf(fixtureF(), 320)
  assert.equal(layout.width, 854)
  assert.equal(layout.height, 888)
  assert.deepEqual(
    layout.levels.map((l) => [l.y, l.height]),
    [
      [12, 328],
      [368, 240],
      [636, 240],
    ],
  )
  assert.deepEqual(
    layout.stages.map((s) => [s.x, s.y, s.height, s.cols, s.rows]),
    [
      [12, 38, 214, 1, 2],
      [298, 38, 302, 1, 3],
      [12, 394, 214, 1, 2],
      [298, 394, 126, 1, 1],
      [12, 662, 214, 1, 2],
      [298, 662, 214, 1, 2],
      [584, 662, 214, 1, 2],
    ],
  )
  for (const [id, [x, y, w]] of Object.entries(F_CARDS_320)) {
    const card = cardOf(layout, id)
    assert.deepEqual([card.x, card.y, card.width, card.height], [x, y, w, 76], `卡片 ${id}`)
  }
  assert.deepEqual(
    layout.stageLinks.map((l) => {
      assert.equal(l.toLevel, l.fromLevel + 1)
      assert.equal(l.kind === 'straight' || l.kind === 'down', true)
      return l.d
    }),
    [
      'M 141 252 L 141 394',
      'M 427 340 L 427 394',
      'M 141 608 L 141 662',
      'M 427 520 L 427 662',
      'M 427 520 V 622 H 713 V 662',
    ],
  )
})

/* ───────────────────────────── A6–A7 邻接门 / 去重 ───────────────────────────── */

test('R86-A6 邻接门夹具 G：只产出 3 条相邻层链接，跨层/同层边只进 upstream/依赖标签', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'r1' }),
      nodeOf('B', { roleId: 'r1' }),
      nodeOf('C', { roleId: 'r1' }),
      nodeOf('D', { roleId: 'r2' }),
      nodeOf('E', { roleId: 'r1' }),
      nodeOf('F', { roleId: 'r2' }),
    ],
    [
      edge('A', 'B', true),
      edge('B', 'C', true),
      edge('C', 'D', true),
      edge('A', 'C', true),
      edge('E', 'F', false),
      edge('F', 'E', true),
    ],
  )
  const layout = flowLayoutOf(flow, 1600)
  assert.deepEqual(
    layout.stageLinks.map((l) => [l.fromTask, l.toTask]),
    [
      ['A', 'B'],
      ['B', 'C'],
      ['C', 'D'],
    ],
  )
  const kinds = layout.stageLinks.map((l) => l.kind)
  assert.deepEqual(kinds, ['straight', 'straight', 'straight'])
  assert.equal(kinds.includes('span' as FlowStageLinkKind), false)
  assert.equal(kinds.includes('same' as FlowStageLinkKind), false)
  // 跨层 A→C 与同层 E↔F 没有 path，但都记录在 upstream / 依赖标签里。
  assert.equal(
    layout.stageLinks.some(
      (l) => (l.fromTask === 'A' && l.toTask === 'C') || l.fromTask === 'E' || l.fromTask === 'F',
    ),
    false,
  )
  const c = cardOf(layout, 'C')
  assert.deepEqual(c.upstream, ['B', 'A'])
  assert.equal(c.dependencyText, '依赖 B、A')
  const d = cardOf(layout, 'D')
  assert.deepEqual(d.upstream, ['C'])
  const e = cardOf(layout, 'E')
  assert.deepEqual(e.upstream, ['F'])
  assert.equal(e.upstreamPending, 0)
  const f = cardOf(layout, 'F')
  assert.deepEqual(f.upstream, ['E'])
  assert.equal(f.upstreamPending, 1)
  // C→D 的 yc = tierYs[2] + tierHeights[2] + 14；C→D 同列（col0→col0）→ straight。
  const linkCD = layout.stageLinks[2]!
  const tierYs = layout.levels.map((l) => l.y)
  const tierHeights = layout.levels.map((l) => l.height)
  const yc = Math.round((tierYs[2]! + tierHeights[2]! + 14) * 100) / 100
  const cStage = layout.stages[linkCD.fromIndex]!
  const dStage = layout.stages[linkCD.toIndex]!
  assert.equal(linkCD.kind, 'straight')
  const sx = Math.round((cStage.x + cStage.width / 2) * 100) / 100
  const tx = Math.round((dStage.x + dStage.width / 2) * 100) / 100
  const sBottom = Math.round((cStage.y + cStage.height) * 100) / 100
  const tTop = Math.round(dStage.y * 100) / 100
  assert.equal(linkCD.d, `M ${sx} ${sBottom} L ${tx} ${tTop}`)
  assert.equal(yc, layout.levels[2]!.y + layout.levels[2]!.height + 14)
  // 层级：A0,B1,C2,D3、尾行 E/F 同层（level 4）。
  assert.equal(cardOf(layout, 'A').stageKey, 'stage:0:0:r1')
  assert.equal(cardOf(layout, 'D').stageKey, 'stage:3:0:r2')
  assert.equal(cardOf(layout, 'E').stageKey, 'stage:4:0:r1')
  assert.equal(cardOf(layout, 'F').stageKey, 'stage:4:1:r2')
  assert.equal(layout.levels.length, 5)
})

test('R86-A7 去重/pending 口径：重复边只留首个上游 id，任一有效边 false 即计未完成', () => {
  const flow = flowOf(
    [nodeOf('A', { roleId: 'r1' }), nodeOf('B', { roleId: 'r1' })],
    [
      edge('A', 'B', true),
      edge('A', 'B', false),
      edge('A', 'B', true),
      edge('B', 'B', true),
      edge('X', 'B', true),
    ],
  )
  const layout = flowLayoutOf(flow, 800)
  const b = cardOf(layout, 'B')
  assert.deepEqual(b.upstream, ['A'])
  assert.equal(b.upstreamPending, 1)
  assert.equal(b.dependencyText, '依赖 A')
  assert.equal(b.dependencyTitle, '依赖 A（共 1 项，1 项未完成）')
  assert.equal(b.dependencySummary, '依赖 A（1 项未完成）')
  assert.equal(b.depBadgeTitle, '上游：A（1 项未完成）')
  // 重复且全部 true → pending 0
  const okFlow = flowOf(
    [nodeOf('A', { roleId: 'r1' }), nodeOf('B', { roleId: 'r1' })],
    [edge('A', 'B', true), edge('A', 'B', true), edge('A', 'B')],
  )
  const okB = cardOf(flowLayoutOf(okFlow, 800), 'B')
  assert.deepEqual(okB.upstream, ['A'])
  assert.equal(okB.upstreamPending, 0)
  assert.equal(okB.dependencyTitle, '依赖 A（共 1 项，均已完成）')
})

/* ───────────────────────────── A8–A10 文案/长列表/空白 id ───────────────────────────── */

test('R86-A8 文案纯函数与卡片字段：g3 两上游（pending 1 与 0 两态）逐字相等', () => {
  assert.equal(flowCodeTextOf('g3'), 'g3')
  assert.equal(flowCodeTitleOf('g3'), 'g3')
  assert.equal(flowDependencyTextOf(['g1', 'g2']), '依赖 g1、g2')
  assert.equal(flowDependencyTitleOf(['g1', 'g2'], 1), '依赖 g1、g2（共 2 项，1 项未完成）')
  assert.equal(flowDependencyTitleOf(['g1', 'g2'], 0), '依赖 g1、g2（共 2 项，均已完成）')
  assert.equal(flowDependencySummaryOf(['g1', 'g2'], 1), '依赖 g1、g2（1 项未完成）')
  assert.equal(flowDependencySummaryOf(['g1', 'g2'], 0), '依赖 g1、g2（均已完成）')
  assert.equal(flowDepBadgeTitleOf(['g1', 'g2'], 1), '上游：g1、g2（1 项未完成）')
  assert.equal(flowDepBadgeTitleOf(['g1', 'g2'], 0), '上游：g1、g2（均已完成）')
  // 无上游：四项均为「无依赖」
  assert.equal(flowDependencyTextOf([]), '无依赖')
  assert.equal(flowDependencyTitleOf([], 0), '无依赖')
  assert.equal(flowDependencySummaryOf([], 0), '无依赖')
  assert.equal(flowDepBadgeTitleOf([], 0), '无依赖')

  const nodes = [nodeOf('g1', { roleId: 'r1' }), nodeOf('g2', { roleId: 'r1' }), nodeOf('g3', { roleId: 'r1' })]
  const onePending = flowLayoutOf(flowOf(nodes, [edge('g1', 'g3', false), edge('g2', 'g3', true)]), 800)
  const g3 = cardOf(onePending, 'g3')
  assert.equal(g3.codeText, 'g3')
  assert.equal(g3.codeTitle, 'g3')
  assert.equal(g3.dependencyText, '依赖 g1、g2')
  assert.equal(g3.dependencyTitle, '依赖 g1、g2（共 2 项，1 项未完成）')
  assert.equal(g3.dependencySummary, '依赖 g1、g2（1 项未完成）')
  assert.equal(g3.depBadgeTitle, '上游：g1、g2（1 项未完成）')
  assert.equal(g3.upstreamPending, 1)
  const allDone = flowLayoutOf(flowOf(nodes, [edge('g1', 'g3', true), edge('g2', 'g3', true)]), 800)
  const g3Done = cardOf(allDone, 'g3')
  assert.equal(g3Done.dependencyTitle, '依赖 g1、g2（共 2 项，均已完成）')
  assert.equal(g3Done.dependencySummary, '依赖 g1、g2（均已完成）')
  assert.equal(g3Done.depBadgeTitle, '上游：g1、g2（均已完成）')
  // 无上游卡片（g1）
  const g1 = cardOf(allDone, 'g1')
  assert.equal(g1.dependencyText, '无依赖')
  assert.equal(g1.dependencyTitle, '无依赖')
  assert.equal(g1.dependencySummary, '无依赖')
  assert.equal(g1.depBadgeTitle, '无依赖')
})

test('R86-A9 长列表：8 个上游保持边首现顺序、全量不截断、共 8 项', () => {
  const order = ['g8', 'g2', 'g1', 'g3', 'g7', 'g4', 'g6', 'g5']
  const nodes = [...order, 'gt'].map((id) => nodeOf(id, { roleId: 'r1' }))
  const edges = order.map((id) => edge(id, 'gt', true))
  const layout = flowLayoutOf(flowOf(nodes, edges), 800)
  const target = cardOf(layout, 'gt')
  assert.deepEqual(target.upstream, order)
  assert.equal(target.upstream.length, 8)
  assert.equal(target.upstreamPending, 0)
  assert.equal(target.dependencyText, '依赖 g8、g2、g1、g3、g7、g4、g6、g5')
  assert.equal(target.dependencyTitle, '依赖 g8、g2、g1、g3、g7、g4、g6、g5（共 8 项，均已完成）')
  assert.equal(target.dependencySummary, '依赖 g8、g2、g1、g3、g7、g4、g6、g5（均已完成）')
  assert.equal(target.depBadgeTitle, '上游：g8、g2、g1、g3、g7、g4、g6、g5（均已完成）')
  assert.equal(target.dependencyTitle.includes('共 8 项'), true)
})

test('R86-A10 空白 id：编号文案退化且不抛错，原始 id 保留', () => {
  assert.equal(flowCodeTextOf('  '), '（无编号）')
  assert.equal(flowCodeTitleOf('  '), '该任务没有编号')
  assert.equal(flowCodeTextOf(''), '（无编号）')
  assert.equal(flowCodeTitleOf(''), '该任务没有编号')
  const layout = flowLayoutOf(flowOf([nodeOf('  ', { roleId: 'r1' }), nodeOf('ok', { roleId: 'r1' })], []), 800)
  const blank = layout.nodes.find((c) => c.node.id === '  ')
  assert.ok(blank)
  assert.equal(blank.codeText, '（无编号）')
  assert.equal(blank.codeTitle, '该任务没有编号')
  assert.equal(blank.node.id, '  ')
  assert.equal(blank.dependencyText, '无依赖')
  assert.equal(blank.upstream.length, 0)
  const ok = cardOf(layout, 'ok')
  assert.equal(ok.codeText, 'ok')
  assert.equal(ok.codeTitle, 'ok')
})

/* ───────────────────────────── A11–A13 单节点 / 空计划 / 平移 ───────────────────────────── */

test('R86-A11 单节点无依赖：stage 126、tier 152、整图 176、卡片 y=79 高 76', () => {
  const layout = flowLayoutOf(flowOf([nodeOf('solo', { roleId: 'r1' })], []), 1600)
  assert.equal(layout.width, 1600)
  assert.equal(layout.height, 176)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.levels[0]!.height, 152)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.height, 126)
  assert.equal(layout.stageLinks.length, 0)
  const solo = cardOf(layout, 'solo')
  assert.equal(solo.y, 79)
  assert.equal(solo.height, 76)
  assert.deepEqual(solo.upstream, [])
  assert.equal(solo.upstreamPending, 0)
  assert.equal(solo.dependencyText, '无依赖')
})

test('R86-A12 空计划与 edges 缺失/非数组：空布局结构、无依赖且不抛错', () => {
  assert.deepEqual(flowLayoutOf({ nodes: [], edges: [] } as unknown as FlowView, 320), {
    width: 320,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
    levels: [],
  })
  assert.deepEqual(flowLayoutOf({ nodes: [], edges: [] } as unknown as FlowView, 100), {
    width: 240,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
    levels: [],
  })
  for (const badEdges of [undefined, null, 'oops', { length: 2 }]) {
    const flow = {
      nodes: [nodeOf('A', { roleId: 'r1' }), nodeOf('B', { roleId: 'r1' })],
      edges: badEdges,
      columns: 1,
      rows: 1,
    } as unknown as FlowView
    const layout = flowLayoutOf(flow, 800)
    assert.equal(layout.nodes.length, 2)
    assert.equal(layout.levels.length, 1)
    assert.equal(layout.stageLinks.length, 0)
    for (const card of layout.nodes) {
      assert.deepEqual(card.upstream, [])
      assert.equal(card.upstreamPending, 0)
      assert.equal(card.dependencyText, '无依赖')
      assert.equal(card.dependencyTitle, '无依赖')
      assert.equal(card.dependencySummary, '无依赖')
      assert.equal(card.depBadgeTitle, '无依赖')
    }
  }
})

test('R86-A13 平移范围与焦点揭示：新高度下 maxY 144/408；T14 面板揭示到 clamp 内', () => {
  const f1600 = flowLayoutOf(fixtureF(), 1600)
  const f320 = flowLayoutOf(fixtureF(), 320)
  const bounds1600 = flowPanMaxOf(f1600.width, f1600.height, 1600, 480)
  assert.deepEqual(bounds1600, { maxX: 0, maxY: 144 })
  const bounds320 = flowPanMaxOf(f320.width, f320.height, 320, 480)
  assert.deepEqual(bounds320, { maxX: 534, maxY: 408 })
  const t14 = cardOf(f320, 'T14')
  assert.deepEqual([t14.x, t14.y, t14.width, t14.height], [593, 791, 240, 76])
  const revealed = flowRevealPan(
    { x: 0, y: 0 },
    bounds320,
    { x: t14.x, y: t14.y, width: t14.width, height: t14.height },
    { width: 320, height: 480 },
  )
  // 视口右/下边缘留 4px：x = 320 - (593+240+4) = -517；y = 480 - (791+76+4) = -391（都在 [-max,0] 内）。
  assert.deepEqual(revealed, { x: -517, y: -391 })
  assert.ok(t14.x + revealed.x >= 4)
  assert.ok(t14.x + t14.width + revealed.x <= 320 - 4)
  assert.ok(t14.y + revealed.y >= 4)
  assert.ok(t14.y + t14.height + revealed.y <= 480 - 4)
  // 已在视口内的目标：pan 不变
  const t1 = cardOf(f320, 'T1')
  assert.deepEqual(
    flowRevealPan(
      { x: 0, y: 0 },
      bounds320,
      { x: t1.x, y: t1.y, width: t1.width, height: t1.height },
      { width: 320, height: 480 },
    ),
    { x: 0, y: 0 },
  )
})

/* ───────────────────────────── A14 列宽/容器不回归 ───────────────────────────── */

test('R86-A14 列/宽/容器不回归：F@1600 K=3 colW 506.67、F@320 K=3 colW 258 单列', () => {
  const at1600 = flowLayoutOf(fixtureF(), 1600)
  const at320 = flowLayoutOf(fixtureF(), 320)
  // 列宽与 x（@1600）
  assert.equal(at1600.stages[0]!.width, 506.67)
  assert.deepEqual(
    at1600.stages.map((s) => s.x),
    [12, 546.67, 12, 546.67, 12, 546.67, 1081.33],
  )
  assert.equal(cardOf(at1600, 'T1').width, 241.34)
  assert.equal(cardOf(at1600, 'T8').width, 488.67)
  // @320：colW=258、全部单列
  for (const stage of at320.stages) {
    assert.equal(stage.width, 258)
    assert.equal(stage.cols, 1)
  }
  // 容器层级/列/主父/数量/全完成（沿用 r84）
  const expected = [
    { key: 'stage:0:0:角色1', level: 0, col: 0, main: null, count: 2, ids: ['T1', 'T2'] },
    { key: 'stage:0:1:角色2', level: 0, col: 1, main: null, count: 3, ids: ['T3', 'T4', 'T5'] },
    { key: 'stage:1:0:角色3', level: 1, col: 0, main: 'stage:0:0:角色1', count: 2, ids: ['T6', 'T7'] },
    { key: 'stage:1:1:角色3', level: 1, col: 1, main: 'stage:0:1:角色2', count: 1, ids: ['T8'] },
    { key: 'stage:2:0:角色1', level: 2, col: 0, main: 'stage:1:0:角色3', count: 2, ids: ['T9', 'T10'] },
    { key: 'stage:2:1:角色4', level: 2, col: 1, main: 'stage:1:1:角色3', count: 2, ids: ['T11', 'T12'] },
    { key: 'stage:2:2:角色5', level: 2, col: 2, main: 'stage:1:1:角色3', count: 2, ids: ['T13', 'T14'] },
  ]
  for (const layout of [at1600, at320]) {
    assert.equal(layout.stages.length, expected.length)
    for (let i = 0; i < expected.length; i += 1) {
      const stage = layout.stages[i]!
      const exp = expected[i]!
      assert.equal(stage.key, exp.key)
      assert.equal(stage.index, i)
      assert.equal(stage.level, exp.level)
      assert.equal(stage.col, exp.col)
      assert.equal(stage.mainKey, exp.main)
      assert.equal(stage.count, exp.count)
      assert.deepEqual(stage.nodes.map((n) => n.node.id), exp.ids)
      assert.equal(stage.allDone, true)
    }
    assert.deepEqual(
      layout.levels.map((l) => [l.level, l.count, l.containerCount]),
      [
        [0, 5, 2],
        [1, 3, 2],
        [2, 6, 3],
      ],
    )
  }
  // 卡片 row-major：b0 双列 @1600：T3(row0,col0)、T4(row0,col1)、T5(row1,col0)
  const b0 = at1600.stages[1]!
  assert.equal(b0.cols, 2)
  assert.equal(b0.rows, 2)
  assert.deepEqual(
    b0.nodes.map((n) => [n.node.id, n.row, n.col]),
    [
      ['T3', 0, 0],
      ['T4', 0, 1],
      ['T5', 1, 0],
    ],
  )
})

/* ───────────────────────────── A15 归并 upstreamDone ───────────────────────────── */

test('R86-A15 同一容器对归并：3 条贡献边 1 条 link、upstreamDone=AND、容器内上游去重', () => {
  const nodes = ['A0', 'A1', 'C0', 'C1'].map((id) => nodeOf(id, { roleId: 'r1' }))
  const flow = flowOf(nodes, [edge('A0', 'C0', true), edge('A1', 'C0', false), edge('A1', 'C1', true)])
  const layout = flowLayoutOf(flow, 800)
  // A0/A1 同容器；C0/C1 主父同 A 容器 → 同容器；两容器都在 col0。
  assert.equal(layout.stages.length, 2)
  assert.equal(layout.stages[0]!.key, 'stage:0:0:r1')
  assert.equal(layout.stages[1]!.key, 'stage:1:0:r1')
  assert.equal(layout.stages[1]!.mainKey, layout.stages[0]!.key)
  assert.equal(layout.stageLinks.length, 1)
  const link = layout.stageLinks[0]!
  assert.equal(link.fromStage, layout.stages[0]!.key)
  assert.equal(link.toStage, layout.stages[1]!.key)
  assert.deepEqual(link.edges, ['A0->C0', 'A1->C0', 'A1->C1'])
  assert.equal(link.edges.length, 3)
  assert.equal(link.fromTask, 'A0')
  assert.equal(link.toTask, 'C0')
  assert.equal(link.upstreamDone, false)
  assert.equal(link.kind, 'straight')
  assert.equal(link.toLevel, link.fromLevel + 1)
  const c0 = cardOf(layout, 'C0')
  assert.deepEqual(c0.upstream, ['A0', 'A1'])
  assert.equal(c0.upstreamPending, 1)
  const c1 = cardOf(layout, 'C1')
  assert.deepEqual(c1.upstream, ['A1'])
  assert.equal(c1.upstreamPending, 0)
})

/* ───────────────────────────── A16 只有跨层/同层依赖 ───────────────────────────── */

test('R86-A16 只有跨层/同层依赖：不画任何线，依赖行/pending 照常', () => {
  // 2 节点环 A↔B：同层尾行、0 条 path、双方 upstream 互记。
  const cycle = flowLayoutOf(
    flowOf([nodeOf('A', { roleId: 'r1' }), nodeOf('B', { roleId: 'r2' })], [edge('A', 'B', true), edge('B', 'A', true)]),
    800,
  )
  assert.equal(cycle.stageLinks.length, 0)
  assert.equal(cycle.levels.length, 1)
  assert.equal(cardOf(cycle, 'A').stageKey, 'stage:0:0:r1')
  assert.equal(cardOf(cycle, 'B').stageKey, 'stage:0:1:r2')
  assert.deepEqual(cardOf(cycle, 'A').upstream, ['B'])
  assert.deepEqual(cardOf(cycle, 'B').upstream, ['A'])
  assert.equal(cardOf(cycle, 'A').dependencyText, '依赖 B')
  assert.equal(cardOf(cycle, 'B').dependencyText, '依赖 A')
  assert.equal(cycle.nodes.every((n) => n.height === 76), true)

  // 只有跨层捷径：A→B→C→D + A→D → 3 条相邻 link；A→D 不产出；D.upstream=['C','A']。
  const chain = flowLayoutOf(
    flowOf(
      ['A', 'B', 'C', 'D'].map((id) => nodeOf(id, { roleId: 'r1' })),
      [edge('A', 'B', true), edge('B', 'C', true), edge('C', 'D', true), edge('A', 'D', true)],
    ),
    800,
  )
  assert.equal(chain.stageLinks.length, 3)
  assert.deepEqual(
    chain.stageLinks.map((l) => [l.fromTask, l.toTask]),
    [
      ['A', 'B'],
      ['B', 'C'],
      ['C', 'D'],
    ],
  )
  assert.equal(
    chain.stageLinks.some((l) => l.fromTask === 'A' && l.toTask === 'D'),
    false,
  )
  for (const link of chain.stageLinks) assert.equal(link.toLevel, link.fromLevel + 1)
  const d = cardOf(chain, 'D')
  assert.deepEqual(d.upstream, ['C', 'A'])
  assert.equal(d.upstreamPending, 0)
  assert.equal(d.dependencyText, '依赖 C、A')
  assert.equal(d.dependencyTitle, '依赖 C、A（共 2 项，均已完成）')
})
