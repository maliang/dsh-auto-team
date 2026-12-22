/**
 * r87 · 角色容器头不得盖住容器右边框。
 *
 * 口径：`[data-flow-stage]` 是 1px border 的 border-box；`[data-flow-stage-head]` 是容器内
 * `position:absolute; left:0` 的子元素，定位基准是容器的 padding box（边框内侧）。
 * 因此头宽必须是 `round2(width − 2 × FLOW_STAGE_BORDER)`，头右缘才能停在容器外右缘 − 1px；
 * 改回 `colW` 时头右缘 = 容器外右缘 + 1px（越过 1px 边框并溢出 1px）→ 本文件必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FLOW_STAGE_BORDER,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowLayout, FlowStageView } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function nodeOf(id: string, roleId: string, status: TaskStatus = 'done'): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId,
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration: { state: 'not-started', text: '—' },
  }
}

function edge(from: string, to: string): FlowEdgeView {
  return { from, to } as unknown as FlowEdgeView
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[]): FlowView {
  return { nodes, edges, columns: 1, rows: 1 } as unknown as FlowView
}

/** 单列：1 角色 1 任务（320 宽下单列）。 */
function fixtureSingle(): FlowView {
  return flowOf([nodeOf('S1', 'dev')], [])
}

/** 多列宽：2 角色同层、2 任务 + 1 任务（900 宽下两列并排等分）。 */
function fixtureWide(): FlowView {
  return flowOf([nodeOf('W1', 'a'), nodeOf('W2', 'a'), nodeOf('W3', 'b')], [])
}

/** 320 宽多角色：2 角色同层，放不下 → colW 恒 258、画布横向撑宽到 568。 */
function fixtureNarrow(): FlowView {
  return flowOf([nodeOf('N1', 'a'), nodeOf('N2', 'a'), nodeOf('N3', 'b')], [])
}

/** F 黄金夹具（与 r86 对齐）：14 任务、5 角色、10 条相邻层边 → 3 层 3 列。 */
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
  const nodes = Object.entries(roles).map(([id, role]) => nodeOf(id, role))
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

const FIXTURES: Array<{ name: string; flow: () => FlowView; width: number }> = [
  { name: 'single@320', flow: fixtureSingle, width: 320 },
  { name: 'wide@900', flow: fixtureWide, width: 900 },
  { name: 'narrow@320', flow: fixtureNarrow, width: 320 },
  { name: 'F@1600', flow: fixtureF, width: 1600 },
  { name: 'F@320', flow: fixtureF, width: 320 },
]

interface Boxes {
  stage: FlowStageView
  containerLeft: number
  containerRight: number
  headLeft: number
  headRight: number
}

/**
 * 按 FlowCanvas 真实渲染的样式换算绝对坐标：
 * - `[data-flow-tier]` absolute left:0 top:level.y
 * - `[data-flow-stage]` 层内 absolute left:stage.x top:stage.y−level.y（border-box，含 1px 边框）
 * - `[data-flow-stage-head]` 容器内 absolute left:0（CSS）→ 从容器 padding box 左缘开始
 */
function boxesOf(layout: FlowLayout): Boxes[] {
  return layout.stages.map((stage) => {
    const level = layout.levels.find((l) => l.level === stage.level)
    assert.ok(level, `缺层 ${stage.level}`)
    const tierLeft = 0 // [data-flow-tier] 样式 left: 0
    const containerLeft = tierLeft + stage.x
    const containerRight = containerLeft + stage.width
    const headLeft = containerLeft + FLOW_STAGE_BORDER
    const headRight = headLeft + stage.headWidth
    return { stage, containerLeft, containerRight, headLeft, headRight }
  })
}

function stageByRole(layout: FlowLayout, roleKey: string, level?: number): FlowStageView {
  const found = layout.stages.find(
    (s) => s.roleKey === roleKey && (level === undefined || s.level === level),
  )
  assert.ok(found, `缺容器 ${roleKey}`)
  return found
}

function cardOf(layout: FlowLayout, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card, `缺卡片 ${id}`)
  return card
}

/* ───────────────────────────── 常量 ───────────────────────────── */

test('r87-01 常量：容器边框 1px、头高 32（headWidth 需扣 2×border）', () => {
  assert.equal(FLOW_STAGE_BORDER, 1)
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 32)
})

/* ───────────────────────────── 单夹具显式值 ───────────────────────────── */

test('r87-02 单列夹具（320 宽 1 角色）：width=296 → headWidth=294', () => {
  const layout = flowLayoutOf(fixtureSingle(), 320)
  assert.equal(layout.stages.length, 1)
  const stage = layout.stages[0]!
  assert.equal(stage.width, 296)
  assert.equal(stage.headWidth, 294)
  assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
  assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
})

test('r87-03 多列宽夹具（900 宽 2 角色）：colW=424 → headWidth=422', () => {
  const layout = flowLayoutOf(fixtureWide(), 900)
  assert.equal(layout.stages.length, 2)
  assert.equal(layout.width, 900)
  for (const stage of layout.stages) {
    assert.equal(stage.width, 424)
    assert.equal(stage.headWidth, 422)
    assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
    assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
  }
})

test('r87-04 320 宽多角色夹具：放不下时 colW=258 → headWidth=256，画布撑宽到 568', () => {
  const layout = flowLayoutOf(fixtureNarrow(), 320)
  assert.equal(layout.stages.length, 2)
  assert.equal(layout.width, 568)
  for (const stage of layout.stages) {
    assert.equal(stage.width, 258)
    assert.equal(stage.headWidth, 256)
    assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
  }
  assert.deepEqual(
    layout.stages.map((s) => [s.roleKey, s.x]),
    [
      ['a', 12],
      ['b', 298],
    ],
  )
})

test('r87-05 多角色多层夹具（F）：1600 宽 3 列 colW=506.67 → headWidth=504.67；320 宽 colW=258 → 256', () => {
  const wide = flowLayoutOf(fixtureF(), 1600)
  assert.equal(wide.stages.length, 7)
  assert.equal(wide.levels.length, 3)
  for (const stage of wide.stages) {
    assert.equal(stage.width, 506.67)
    assert.equal(stage.headWidth, 504.67)
    assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
  }
  assert.equal(stageByRole(wide, '角色1', 0).headWidth, 504.67)
  assert.equal(stageByRole(wide, '角色3', 1).headWidth, 504.67)

  const narrow = flowLayoutOf(fixtureF(), 320)
  assert.equal(narrow.width, 854)
  for (const stage of narrow.stages) {
    assert.equal(stage.width, 258)
    assert.equal(stage.headWidth, 256)
    assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
  }
})

/* ───────────────────────────── 绝对坐标不变量（全夹具） ───────────────────────────── */

test('r87-06 绝对坐标：所有夹具、所有容器，头右缘 === 容器外右缘 − 1（不侵入右边框）', () => {
  for (const { name, flow, width } of FIXTURES) {
    const layout = flowLayoutOf(flow(), width)
    assert.ok(layout.stages.length > 0, `${name} 应有容器`)
    for (const box of boxesOf(layout)) {
      const { stage, containerLeft, containerRight, headLeft, headRight } = box
      const tag = `${name} / ${stage.key}`
      assert.equal(
        stage.headWidth,
        round2(stage.width - 2 * FLOW_STAGE_BORDER),
        `${tag} headWidth 应扣两侧边框`,
      )
      assert.equal(
        headLeft,
        containerLeft + FLOW_STAGE_BORDER,
        `${tag} 头起点应在容器边框内侧`,
      )
      assert.ok(
        headRight <= containerRight - FLOW_STAGE_BORDER,
        `${tag} 头右缘 ${headRight} 不得越过容器外右缘 − 1（${containerRight - FLOW_STAGE_BORDER}）`,
      )
      assert.equal(
        containerRight - headRight,
        FLOW_STAGE_BORDER,
        `${tag} 头右缘与容器外右缘应恰留 1px 边框`,
      )
    }
  }
})

test('r87-07 负向可判红：把 headWidth 改回 colW 时，头右缘越过容器外右缘（+1px），不变量不成立', () => {
  for (const { name, flow, width } of FIXTURES) {
    const layout = flowLayoutOf(flow(), width)
    for (const box of boxesOf(layout)) {
      const { stage, containerLeft, containerRight } = box
      // 旧实现：headWidth = colW = stage.width
      const legacyHeadLeft = containerLeft + FLOW_STAGE_BORDER
      const legacyHeadRight = legacyHeadLeft + stage.width
      const safeLimit = containerRight - FLOW_STAGE_BORDER
      assert.equal(legacyHeadRight, containerRight + FLOW_STAGE_BORDER, `${name} 旧值会溢出 1px`)
      assert.ok(
        legacyHeadRight > safeLimit,
        `${name} / ${stage.key} 旧值 ${legacyHeadRight} 必须越过安全上限 ${safeLimit}（改回 colW 必红）`,
      )
      // 现行值满足同一判据
      const currentHeadRight = legacyHeadLeft + stage.headWidth
      assert.ok(currentHeadRight <= safeLimit, `${name} / ${stage.key} 现行值应满足安全上限`)
    }
  }
})

/* ───────────────────────────── 不得改容器外框宽度 / 节点坐标 ───────────────────────────── */

test('r87-08 容器外框宽度与卡片坐标不变（单列/多列/320/多角色夹具）', () => {
  const single = flowLayoutOf(fixtureSingle(), 320)
  assert.deepEqual(
    single.stages.map((s) => [s.key, s.x, s.y, s.width, s.height]),
    [['stage:0:0:dev', 12, 38, 296, 126]],
  )
  assert.deepEqual([cardOf(single, 'S1').x, cardOf(single, 'S1').y], [21, 79])

  const wide = flowLayoutOf(fixtureWide(), 900)
  assert.deepEqual(
    wide.stages.map((s) => [s.roleKey, s.x, s.y, s.width, s.height, s.cols, s.rows]),
    [
      ['a', 12, 38, 424, 214, 1, 2],
      ['b', 464, 38, 424, 126, 1, 1],
    ],
  )
  assert.deepEqual(
    ['W1', 'W2', 'W3'].map((id) => {
      const c = cardOf(wide, id)
      return [c.x, c.y, c.width]
    }),
    [
      [21, 79, 406],
      [21, 167, 406],
      [473, 79, 406],
    ],
  )

  const narrow = flowLayoutOf(fixtureNarrow(), 320)
  assert.deepEqual(
    narrow.stages.map((s) => [s.roleKey, s.x, s.y, s.width, s.height]),
    [
      ['a', 12, 38, 258, 214],
      ['b', 298, 38, 258, 126],
    ],
  )
  assert.deepEqual(
    ['N1', 'N2', 'N3'].map((id) => {
      const c = cardOf(narrow, id)
      return [c.x, c.y, c.width]
    }),
    [
      [21, 79, 240],
      [21, 167, 240],
      [307, 79, 240],
    ],
  )

  const f = flowLayoutOf(fixtureF(), 1600)
  assert.equal(f.width, 1600)
  assert.deepEqual(
    f.stages.map((s) => [s.key, s.x, s.y, s.width]),
    [
      ['stage:0:0:角色1', 12, 38, 506.67],
      ['stage:0:1:角色2', 546.67, 38, 506.67],
      ['stage:1:0:角色3', 12, 306, 506.67],
      ['stage:1:1:角色3', 546.67, 306, 506.67],
      ['stage:2:0:角色1', 12, 486, 506.67],
      ['stage:2:1:角色4', 546.67, 486, 506.67],
      ['stage:2:2:角色5', 1081.33, 486, 506.67],
    ],
  )
  for (const [id, [x, y, w]] of Object.entries({
    T1: [21, 79, 241.34],
    T3: [555.67, 79, 241.34],
    T5: [555.67, 167, 241.34],
    T6: [21, 347, 241.34],
    T8: [555.67, 347, 488.67],
    T9: [21, 527, 241.34],
    T11: [555.67, 527, 241.34],
    T13: [1090.33, 527, 241.34],
    T14: [1337.67, 527, 241.34],
  } as Record<string, [number, number, number]>)) {
    const c = cardOf(f, id)
    assert.deepEqual([c.x, c.y, c.width], [x, y, w], `卡片 ${id}`)
  }
})
