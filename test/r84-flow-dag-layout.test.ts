/**
 * r84 · 实现方测试：分层 DAG 布局引擎（依赖层级 + 层内角色容器 + 容器内网格 + 容器级连线）。
 *
 * 口径：docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md §11.A（A1–A18）。
 * 全部直接调纯函数 flowLayoutOf / flowRevealPan / flowStageIconOf（不渲染 FlowCanvas）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FLOW_CARD_GAP,
  FLOW_CARD_MIN_WIDTH,
  FLOW_CARD_HEIGHT,
  FLOW_CARD_ROW_GAP,
  FLOW_CARD_ROW_STEP,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_CONTAINER_TWO_COL_MIN,
  FLOW_LEVEL_HEAD_GAP,
  FLOW_LEVEL_HEAD_HEIGHT,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_BORDER,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  FLOW_STAGE_PAD_BOTTOM,
  FLOW_STAGE_PAD_X,
  FLOW_TIER_GAP,
  FLOW_TIER_LEAD,
  clampFlowPan,
  flowLayoutOf,
  flowRevealPan,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowLayout } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const startAt = opts.startAt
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
            ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
            ...(opts.ms === undefined ? {} : { ms: opts.ms }),
          },
  }
}

/** upstreamDone 缺省 = 未给（design 规定按已完成处理），因此这里不强制填。 */
function edge(from: string, to: string, upstreamDone?: boolean): FlowEdgeView {
  return (upstreamDone === undefined
    ? { from, to }
    : { from, to, upstreamDone }) as unknown as FlowEdgeView
}

function flowOf(nodes: FlowNodeView[], edges?: FlowEdgeView[]): FlowView {
  return { nodes, edges: (edges ?? []) as FlowEdgeView[], columns: 1, rows: 1 }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function cardOf(layout: FlowLayout, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card, `应存在卡片 ${id}`)
  return card
}

function stageOf(layout: FlowLayout, id: string) {
  const card = cardOf(layout, id)
  const stage = layout.stages[card.stageIndex]
  assert.ok(stage, `卡片 ${id} 的 stageIndex=${card.stageIndex} 应指向容器`)
  return stage
}

function stageIds(layout: FlowLayout, ids: string[]): string[] {
  return ids.map((id) => stageOf(layout, id).key)
}

/** 黄金夹具 F（design §4.5）：14 任务、5 角色、10 条有效任务边 → 7 容器 / 5 条容器级箭头。 */
function fixtureF(): FlowView {
  const roles: [string, string][] = [
    ['a', '角色1'],
    ['b', '角色2'],
    ['c', '角色3'],
    ['d', '角色4'],
    ['e', '角色5'],
  ]
  const spec: [string, number][] = [
    ['T1', 0],
    ['T2', 0],
    ['T3', 1],
    ['T4', 1],
    ['T5', 1],
    ['T6', 2],
    ['T7', 2],
    ['T8', 2],
    ['T9', 0],
    ['T10', 0],
    ['T11', 3],
    ['T12', 3],
    ['T13', 4],
    ['T14', 4],
  ]
  const nodes = spec.map(([id, r]) => nodeOf(id, { roleId: roles[r]![0], roleName: roles[r]![1] }))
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

/** k 个根角色容器、每个角色 n 个根任务（无边）。用于 K 列 / 宽度分档。 */
function rootRoles(roleIds: string[], perRole = 1): FlowView {
  const nodes: FlowNodeView[] = []
  for (const roleId of roleIds) {
    for (let i = 0; i < perRole; i += 1) nodes.push(nodeOf(`${roleId}${i + 1}`, { roleId }))
  }
  return flowOf(nodes, [])
}

/** 几何完整性：所有坐标有限、卡片在容器内、容器在层行内、不越过右边距、公式一致。 */
function assertGeometry(layout: FlowLayout): void {
  const finite = (value: number, label: string): void => {
    assert.equal(Number.isFinite(value), true, `${label} 应为有限数：${value}`)
  }
  finite(layout.width, 'layout.width')
  finite(layout.height, 'layout.height')
  assert.equal(layout.levels.length > 0, true, '非空计划至少一层')
  assert.equal(layout.levels[0]!.y, FLOW_PADDING)
  for (let i = 1; i < layout.levels.length; i += 1) {
    const prev = layout.levels[i - 1]!
    assert.equal(layout.levels[i]!.y, round2(prev.y + prev.height + FLOW_TIER_GAP))
  }
  const last = layout.levels[layout.levels.length - 1]!
  assert.equal(layout.height, round2(last.y + last.height + FLOW_PADDING))
  assert.equal(layout.stages.length > 0, true)
  layout.stages.forEach((stage, i) => assert.equal(stage.index, i, 'stage.index 应连续'))
  assert.deepEqual(layout.nodes, layout.stages.flatMap((s) => s.nodes), 'nodes 应为 stages 展开')

  for (const level of layout.levels) {
    finite(level.y, 'level.y')
    finite(level.height, 'level.height')
    assert.equal(level.level, layout.levels.indexOf(level))
    assert.equal(level.containerCount, level.stages.length)
    let levelCount = 0
    for (const stage of level.stages) levelCount += stage.count
    assert.equal(level.count, levelCount)
    for (let j = 1; j < level.stages.length; j += 1) {
      assert.equal(
        level.stages[j - 1]!.col < level.stages[j]!.col,
        true,
        '同层容器应按 col 升序且每列至多一个',
      )
    }
  }

  for (const stage of layout.stages) {
    finite(stage.x, 'stage.x')
    finite(stage.y, 'stage.y')
    finite(stage.width, 'stage.width')
    finite(stage.height, 'stage.height')
    assert.equal(stage.width > 0 && stage.height > 0, true, `${stage.key} 宽高应为正`)
    // r87：头是边框内侧 left:0 的 absolute 子元素，宽需扣两侧 1px 边框
    assert.equal(stage.headWidth, round2(stage.width - 2 * FLOW_STAGE_BORDER))
    assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
    assert.equal(stage.cols === 1 || stage.cols === 2, true, '容器内列数只能是 1 或 2')
    assert.equal(stage.rows, Math.ceil(stage.count / stage.cols))
    assert.equal(stage.count, stage.nodes.length)
    assert.equal(
      stage.height,
      2 * FLOW_STAGE_BORDER +
        FLOW_STAGE_HEAD_HEIGHT +
        FLOW_STAGE_HEAD_GAP +
        stage.rows * FLOW_CARD_HEIGHT +
        (stage.rows - 1) * FLOW_CARD_ROW_GAP +
        FLOW_STAGE_PAD_BOTTOM,
      `${stage.key} 高度应为 38+88*rows`,
    )
    const level = layout.levels[stage.level]!
    assert.equal(stage.x + stage.width <= layout.width - FLOW_PADDING + 0.011, true, `${stage.key} 越过右边距`)
    assert.equal(stage.x >= FLOW_PADDING - 0.011, true, `${stage.key} 越过左边距`)
    assert.equal(stage.y >= level.y - 0.011, true, `${stage.key} 越过层顶`)
    assert.equal(stage.y + stage.height <= level.y + level.height + 0.011, true, `${stage.key} 越过层底`)
    assert.equal(stage.level, level.level)
    for (const card of stage.nodes) {
      finite(card.x, 'card.x')
      finite(card.y, 'card.y')
      finite(card.width, 'card.width')
      finite(card.height, 'card.height')
      assert.equal(card.width > 0 && card.height > 0, true, `${card.node.id} 宽高应为正`)
      assert.equal(card.height, FLOW_CARD_HEIGHT)
      assert.equal(card.stageKey, stage.key)
      assert.equal(card.stageIndex, stage.index)
      assert.equal(card.row >= 0 && card.row < stage.rows, true, `${card.node.id} row 越界`)
      assert.equal(card.col >= 0 && card.col < stage.cols, true, `${card.node.id} col 越界`)
      assert.equal(card.x >= stage.x - 0.011, true, `${card.node.id} 越过容器左缘`)
      assert.equal(card.x + card.width <= stage.x + stage.width + 0.011, true, `${card.node.id} 越过容器右缘`)
      assert.equal(card.y >= stage.y - 0.011, true, `${card.node.id} 越过容器顶`)
      assert.equal(card.y + card.height <= stage.y + stage.height + 0.011, true, `${card.node.id} 越过容器底`)
      assert.equal(
        card.y,
        round2(
          stage.y +
            FLOW_STAGE_BORDER +
            FLOW_STAGE_HEAD_HEIGHT +
            FLOW_STAGE_HEAD_GAP +
            card.row * FLOW_CARD_ROW_STEP,
        ),
      )
    }
  }
  for (const link of layout.stageLinks) {
    finite(link.fromIndex, 'link.fromIndex')
    finite(link.toIndex, 'link.toIndex')
    assert.equal(link.edges.length > 0, true, `${link.key} 至少一条贡献边`)
  }
}

/* ───────────────────────────── A1–A3 ───────────────────────────── */

test('r84-A1 最长路径分层：A→B→C 且 A→C 时 C 仍在第 3 层（level=2），越层边不压层', () => {
  const flow = flowOf(
    [nodeOf('A', { roleId: 'r' }), nodeOf('B', { roleId: 'r' }), nodeOf('C', { roleId: 'r' })],
    [edge('A', 'B'), edge('B', 'C'), edge('A', 'C')],
  )
  const layout = flowLayoutOf(flow, 600)
  assert.equal(layout.levels.length, 3)
  assert.equal(stageOf(layout, 'A').level, 0)
  assert.equal(stageOf(layout, 'B').level, 1)
  assert.equal(stageOf(layout, 'C').level, 2, 'C 的层号取最长路 2+1=2 而非捷径 0+1=1')
  assert.deepEqual(
    layout.levels.map((l) => ({ level: l.level, count: l.count, containerCount: l.containerCount })),
    [
      { level: 0, count: 1, containerCount: 1 },
      { level: 1, count: 1, containerCount: 1 },
      { level: 2, count: 1, containerCount: 1 },
    ],
  )
})

test('r84-A2 菱形/多父：B,C 都在 level1，D 在 level2 且主父取 (col, orderKey, key) 最小的容器', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'a' }),
      nodeOf('B', { roleId: 'b' }),
      nodeOf('C', { roleId: 'c' }),
      nodeOf('D', { roleId: 'd' }),
    ],
    [edge('A', 'B'), edge('A', 'C'), edge('B', 'D'), edge('C', 'D')],
  )
  const layout = flowLayoutOf(flow, 1600)
  const a = stageOf(layout, 'A')
  const b = stageOf(layout, 'B')
  const c = stageOf(layout, 'C')
  const d = stageOf(layout, 'D')
  assert.equal(b.level, 1)
  assert.equal(c.level, 1)
  assert.equal(d.level, 2)
  assert.equal(b.col, 0)
  assert.equal(c.col, 1, 'C 的主父 A 在 col0，但 col0 已被同层 B 占用 → 向右取 col1')
  assert.equal(c.mainKey, a.key)
  assert.equal(d.col, 0)
  assert.equal(d.mainKey, b.key, 'D 的主父是 col 最小的 B 容器（0<1）')
  // 同层无父任务：按首次出现顺序占最左空列（0,1,2）
  const roots = flowLayoutOf(
    rootRoles(['x', 'y', 'z']).nodes.length > 0
      ? flowOf(
          [nodeOf('R1', { roleId: 'x' }), nodeOf('R2', { roleId: 'y' }), nodeOf('R3', { roleId: 'z' })],
          [],
        )
      : flowOf([], []),
    1600,
  )
  assert.deepEqual(roots.stages.map((s) => s.col), [0, 1, 2])
  assert.deepEqual(roots.stages.map((s) => s.mainKey), [null, null, null])
})

test('r84-A3 有效边过滤：自环/悬空/重复 pair 不进层级与箭头；upstream 仍按 raw 口径', () => {
  const nodes = [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' })]
  const raw: FlowEdgeView[] = [
    edge('A', 'A'),
    edge('A', 'X'),
    edge('X', 'B'),
    edge('A', 'B'),
    edge('A', 'B', false),
    edge('B', 'C'),
    edge('C', 'C'),
    edge('B', 'Y'),
  ]
  const layout = flowLayoutOf(flowOf(nodes, raw), 1600)
  assert.equal(stageOf(layout, 'A').level, 0)
  assert.equal(stageOf(layout, 'B').level, 1)
  assert.equal(stageOf(layout, 'C').level, 2)
  assert.deepEqual(
    layout.stageLinks.map((l) => ({ key: l.key, edges: l.edges, upstreamDone: l.upstreamDone })),
    [
      {
        key: 'stage:0:0:a->stage:1:0:b',
        edges: ['A->B'],
        upstreamDone: true,
      },
      {
        key: 'stage:1:0:b->stage:2:0:c',
        edges: ['B->C'],
        upstreamDone: true,
      },
    ],
  )
  // r86 卡片口径：B 的重复上游按 id 去重为 ['A']；任一有效边 false 仍计 pending=1
  assert.deepEqual(cardOf(layout, 'B').upstream, ['A'])
  assert.equal(cardOf(layout, 'B').upstreamPending, 1)
  assert.deepEqual(cardOf(layout, 'C').upstream, ['B'])
  assert.deepEqual(cardOf(layout, 'A').upstream, [])

  // edges 缺失 / undefined / null / 非数组 → 与 [] 完全一致（全部 level0、无箭头）
  const base = { nodes, columns: 1, rows: 1 }
  const withEmpty = flowLayoutOf(flowOf(nodes, []), 1600)
  for (const bad of [undefined, null, 'oops', 42, {}]) {
    const flow = { ...base, ...(bad === undefined ? {} : { edges: bad }) } as unknown as FlowView
    const layoutBad = flowLayoutOf(flow, 1600)
    assert.deepEqual(layoutBad, withEmpty, `edges=${String(bad)} 应与 [] 退化一致`)
    assert.equal(layoutBad.stageLinks.length, 0)
    assert.equal(layoutBad.levels.length, 1)
  }
})

/* ───────────────────────────── A4–A5 黄金夹具 ───────────────────────────── */

test('r84-A4 黄金夹具 F @1600：容器/层级/卡片/5 条容器级箭头逐值一致', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.equal(layout.width, 1600)
  assert.equal(layout.height, 624)
  assert.deepEqual(
    layout.stages.map((s) => ({
      key: s.key,
      index: s.index,
      level: s.level,
      col: s.col,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      cols: s.cols,
      rows: s.rows,
      count: s.count,
      name: s.name,
      roleKey: s.roleKey,
      mainKey: s.mainKey,
      headWidth: s.headWidth,
      headHeight: s.headHeight,
    })),
    [
      { key: 'stage:0:0:a', index: 0, level: 0, col: 0, x: 12, y: 38, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色1', roleKey: 'a', mainKey: null, headWidth: 504.67, headHeight: 32 },
      { key: 'stage:0:1:b', index: 1, level: 0, col: 1, x: 546.67, y: 38, width: 506.67, height: 214, cols: 2, rows: 2, count: 3, name: '角色2', roleKey: 'b', mainKey: null, headWidth: 504.67, headHeight: 32 },
      { key: 'stage:1:0:c', index: 2, level: 1, col: 0, x: 12, y: 306, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色3', roleKey: 'c', mainKey: 'stage:0:0:a', headWidth: 504.67, headHeight: 32 },
      { key: 'stage:1:1:c', index: 3, level: 1, col: 1, x: 546.67, y: 306, width: 506.67, height: 126, cols: 1, rows: 1, count: 1, name: '角色3', roleKey: 'c', mainKey: 'stage:0:1:b', headWidth: 504.67, headHeight: 32 },
      { key: 'stage:2:0:a', index: 4, level: 2, col: 0, x: 12, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色1', roleKey: 'a', mainKey: 'stage:1:0:c', headWidth: 504.67, headHeight: 32 },
      { key: 'stage:2:1:d', index: 5, level: 2, col: 1, x: 546.67, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色4', roleKey: 'd', mainKey: 'stage:1:1:c', headWidth: 504.67, headHeight: 32 },
      { key: 'stage:2:2:e', index: 6, level: 2, col: 2, x: 1081.33, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色5', roleKey: 'e', mainKey: 'stage:1:1:c', headWidth: 504.67, headHeight: 32 },
    ],
  )
  assert.deepEqual(
    layout.levels.map((l) => ({ level: l.level, y: l.y, height: l.height, count: l.count, containerCount: l.containerCount })),
    [
      { level: 0, y: 12, height: 240, count: 5, containerCount: 2 },
      { level: 1, y: 280, height: 152, count: 3, containerCount: 2 },
      { level: 2, y: 460, height: 152, count: 6, containerCount: 3 },
    ],
  )
  // 角色2 3 卡两列：T5 在 row1 col0；同层角色3 两容器不合并
  const role2 = stageOf(layout, 'T3')
  assert.equal(role2.count, 3)
  assert.equal(cardOf(layout, 'T5').row, 1)
  assert.equal(cardOf(layout, 'T5').col, 0)
  assert.equal(stageOf(layout, 'T6').key, 'stage:1:0:c')
  assert.equal(stageOf(layout, 'T8').key, 'stage:1:1:c')
  assert.notEqual(stageOf(layout, 'T8').key, stageOf(layout, 'T6').key)
  assert.equal(stageOf(layout, 'T11').col, 1)
  assert.equal(stageOf(layout, 'T13').col, 2)

  // 卡片绝对几何（width 随容器列数变化）
  assert.deepEqual(
    layout.nodes.map((c) => ({
      id: c.node.id,
      stageKey: c.stageKey,
      stageIndex: c.stageIndex,
      row: c.row,
      col: c.col,
      x: c.x,
      y: c.y,
      width: c.width,
      height: c.height,
    })),
    [
      { id: 'T1', stageKey: 'stage:0:0:a', stageIndex: 0, row: 0, col: 0, x: 21, y: 79, width: 241.34, height: 76 },
      { id: 'T2', stageKey: 'stage:0:0:a', stageIndex: 0, row: 0, col: 1, x: 268.34, y: 79, width: 241.34, height: 76 },
      { id: 'T3', stageKey: 'stage:0:1:b', stageIndex: 1, row: 0, col: 0, x: 555.67, y: 79, width: 241.34, height: 76 },
      { id: 'T4', stageKey: 'stage:0:1:b', stageIndex: 1, row: 0, col: 1, x: 803.01, y: 79, width: 241.34, height: 76 },
      { id: 'T5', stageKey: 'stage:0:1:b', stageIndex: 1, row: 1, col: 0, x: 555.67, y: 167, width: 241.34, height: 76 },
      { id: 'T6', stageKey: 'stage:1:0:c', stageIndex: 2, row: 0, col: 0, x: 21, y: 347, width: 241.34, height: 76 },
      { id: 'T7', stageKey: 'stage:1:0:c', stageIndex: 2, row: 0, col: 1, x: 268.34, y: 347, width: 241.34, height: 76 },
      { id: 'T8', stageKey: 'stage:1:1:c', stageIndex: 3, row: 0, col: 0, x: 555.67, y: 347, width: 488.67, height: 76 },
      { id: 'T9', stageKey: 'stage:2:0:a', stageIndex: 4, row: 0, col: 0, x: 21, y: 527, width: 241.34, height: 76 },
      { id: 'T10', stageKey: 'stage:2:0:a', stageIndex: 4, row: 0, col: 1, x: 268.34, y: 527, width: 241.34, height: 76 },
      { id: 'T11', stageKey: 'stage:2:1:d', stageIndex: 5, row: 0, col: 0, x: 555.67, y: 527, width: 241.34, height: 76 },
      { id: 'T12', stageKey: 'stage:2:1:d', stageIndex: 5, row: 0, col: 1, x: 803.01, y: 527, width: 241.34, height: 76 },
      { id: 'T13', stageKey: 'stage:2:2:e', stageIndex: 6, row: 0, col: 0, x: 1090.33, y: 527, width: 241.34, height: 76 },
      { id: 'T14', stageKey: 'stage:2:2:e', stageIndex: 6, row: 0, col: 1, x: 1337.67, y: 527, width: 241.34, height: 76 },
    ],
  )

  // 10 条任务边 → 5 条容器级箭头（首现顺序）；edges 组内保序；path 逐字
  assert.deepEqual(
    layout.stageLinks.map((l) => ({
      key: l.key,
      kind: l.kind,
      fromStage: l.fromStage,
      toStage: l.toStage,
      fromIndex: l.fromIndex,
      toIndex: l.toIndex,
      fromLevel: l.fromLevel,
      toLevel: l.toLevel,
      fromCol: l.fromCol,
      toCol: l.toCol,
      fromTask: l.fromTask,
      toTask: l.toTask,
      edges: l.edges,
      d: l.d,
      upstreamDone: l.upstreamDone,
    })),
    [
        { key: 'stage:0:0:a->stage:1:0:c', kind: 'straight', fromStage: 'stage:0:0:a', toStage: 'stage:1:0:c', fromIndex: 0, toIndex: 2, fromLevel: 0, toLevel: 1, fromCol: 0, toCol: 0, fromTask: 'T1', toTask: 'T6', edges: ['T1->T6', 'T2->T7'], d: 'M 265.34 164 L 265.34 306', upstreamDone: true },
        { key: 'stage:0:1:b->stage:1:1:c', kind: 'straight', fromStage: 'stage:0:1:b', toStage: 'stage:1:1:c', fromIndex: 1, toIndex: 3, fromLevel: 0, toLevel: 1, fromCol: 1, toCol: 1, fromTask: 'T3', toTask: 'T8', edges: ['T3->T8', 'T4->T8'], d: 'M 800.01 252 L 800.01 306', upstreamDone: true },
        { key: 'stage:1:0:c->stage:2:0:a', kind: 'straight', fromStage: 'stage:1:0:c', toStage: 'stage:2:0:a', fromIndex: 2, toIndex: 4, fromLevel: 1, toLevel: 2, fromCol: 0, toCol: 0, fromTask: 'T6', toTask: 'T9', edges: ['T6->T9', 'T7->T10'], d: 'M 265.34 432 L 265.34 486', upstreamDone: true },
        { key: 'stage:1:1:c->stage:2:1:d', kind: 'straight', fromStage: 'stage:1:1:c', toStage: 'stage:2:1:d', fromIndex: 3, toIndex: 5, fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 1, fromTask: 'T8', toTask: 'T11', edges: ['T8->T11', 'T8->T12'], d: 'M 800.01 432 L 800.01 486', upstreamDone: true },
        { key: 'stage:1:1:c->stage:2:2:e', kind: 'down', fromStage: 'stage:1:1:c', toStage: 'stage:2:2:e', fromIndex: 3, toIndex: 6, fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 2, fromTask: 'T8', toTask: 'T13', edges: ['T8->T13', 'T8->T14'], d: 'M 800.01 432 V 446 H 1334.67 V 486', upstreamDone: true },
    ],
  )
  assert.equal(layout.stageLinks.filter((l) => l.kind === 'straight').length, 4)
  assert.equal(layout.stageLinks.filter((l) => l.kind === 'down').length, 1)
  assertGeometry(layout)
})

test('r84-A5 黄金夹具 F @320：三列溢出、全单列 240 宽卡、层级行 y/height 与总高 888', () => {
  const layout = flowLayoutOf(fixtureF(), 320)
  assert.equal(layout.width, 854)
  assert.equal(layout.height, 888)
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 0, 1, 0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 298, 12, 298, 12, 298, 584])
  for (const stage of layout.stages) {
    assert.equal(stage.width, 258)
    assert.equal(stage.cols, 1)
  }
  assert.deepEqual(
    layout.stages.map((s) => ({ key: s.key, rows: s.rows, height: s.height })),
    [
      { key: 'stage:0:0:a', rows: 2, height: 214 },
      { key: 'stage:0:1:b', rows: 3, height: 302 },
      { key: 'stage:1:0:c', rows: 2, height: 214 },
      { key: 'stage:1:1:c', rows: 1, height: 126 },
      { key: 'stage:2:0:a', rows: 2, height: 214 },
      { key: 'stage:2:1:d', rows: 2, height: 214 },
      { key: 'stage:2:2:e', rows: 2, height: 214 },
    ],
  )
  assert.deepEqual(
    layout.levels.map((l) => ({ y: l.y, height: l.height })),
    [
      { y: 12, height: 328 },
      { y: 368, height: 240 },
      { y: 636, height: 240 },
    ],
  )
  // 全部卡片 240 宽；单列后 T3/T4/T5 竖排三行
  for (const card of layout.nodes) {
    assert.equal(card.width, 240)
    assert.equal(card.col, 0)
  }
  assert.deepEqual(
    ['T3', 'T4', 'T5'].map((id) => {
      const c = cardOf(layout, id)
      return { id, row: c.row, col: c.col, x: c.x, y: c.y, width: c.width }
    }),
    [
      { id: 'T3', row: 0, col: 0, x: 307, y: 79, width: 240 },
      { id: 'T4', row: 1, col: 0, x: 307, y: 167, width: 240 },
      { id: 'T5', row: 2, col: 0, x: 307, y: 255, width: 240 },
    ],
  )
  assertGeometry(layout)
})

/* ───────────────────────────── A6–A8 ───────────────────────────── */

test('r84-A6 容器内两列阈值：colW=504 且 n≥2 才两列 cardW=240；colW=503 退回单列；n=1 永远单列', () => {
  assert.equal(FLOW_CONTAINER_TWO_COL_MIN, 504)
  assert.equal(FLOW_CONTAINER_MIN_WIDTH, 258)
  assert.equal(FLOW_CARD_GAP, 6)
  const two = flowOf([nodeOf('A1', { roleId: 'r' }), nodeOf('A2', { roleId: 'r' })], [])
  const l504 = flowLayoutOf(two, 528) // C=504 → colW=504
  assert.equal(l504.stages[0]!.width, 504)
  assert.equal(l504.stages[0]!.cols, 2)
  assert.equal(l504.stages[0]!.rows, 1)
  assert.equal(cardOf(l504, 'A1').width, 240)
  assert.equal(cardOf(l504, 'A1').x, 21)
  assert.equal(cardOf(l504, 'A2').x, 267)
  assert.equal(cardOf(l504, 'A1').y, 79)

  const l503 = flowLayoutOf(two, 527) // C=503 → colW=503
  assert.equal(l503.stages[0]!.width, 503)
  assert.equal(l503.stages[0]!.cols, 1)
  assert.equal(l503.stages[0]!.rows, 2)
  assert.equal(cardOf(l503, 'A1').width, 485)
  assert.equal(cardOf(l503, 'A2').row, 1)
  assert.equal(cardOf(l503, 'A2').col, 0)
  assert.equal(cardOf(l503, 'A2').y, 167)

  const single = flowLayoutOf(flowOf([nodeOf('A1', { roleId: 'r' })], []), 528)
  assert.equal(single.stages[0]!.cols, 1)
  assert.equal(single.stages[0]!.rows, 1)
  assert.equal(cardOf(single, 'A1').width, 486)

  const three = flowLayoutOf(
    flowOf([nodeOf('A1', { roleId: 'r' }), nodeOf('A2', { roleId: 'r' }), nodeOf('A3', { roleId: 'r' })], []),
    528,
  )
  assert.equal(three.stages[0]!.cols, 2)
  assert.equal(three.stages[0]!.rows, 2)
  assert.equal(three.stages[0]!.height, 214)
  assert.deepEqual(
    ['A1', 'A2', 'A3'].map((id) => {
      const c = cardOf(three, id)
      return [c.node.id, c.row, c.col]
    }),
    [
      ['A1', 0, 0],
      ['A2', 0, 1],
      ['A3', 1, 0],
    ],
  )

  const fiveNodes: FlowNodeView[] = []
  for (let i = 1; i <= 5; i += 1) fiveNodes.push(nodeOf(`A${i}`, { roleId: 'r' }))
  const five = flowLayoutOf(flowOf(fiveNodes, []), 528)
  assert.equal(five.stages[0]!.cols, 2)
  assert.equal(five.stages[0]!.rows, 3)
  assert.equal(five.stages[0]!.height, 38 + 88 * 3)
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => {
      const c = cardOf(five, `A${i + 1}`)
      return [c.row, c.col]
    }),
    [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [2, 0],
    ],
  )
})

test('r84-A7 宽度分档与溢出：K=1/2/3 阈值 282/568/854；溢出宽 = 24+258K+28(K-1)；大宽 colW 均分', () => {
  // K=1
  const k1 = flowOf([nodeOf('A', { roleId: 'a' })], [])
  const cases1: [number, number, number][] = [
    [282, 282, 258],
    [281, 282, 258],
    [240, 282, 258],
    [Number.NaN, 282, 258],
    [Number.POSITIVE_INFINITY, 282, 258],
    [320, 320, 296],
  ]
  for (const [width, expectedW, expectedColW] of cases1) {
    const layout = flowLayoutOf(k1, width)
    assert.equal(layout.width, expectedW, `K=1 W=${width} width`)
    assert.equal(layout.stages[0]!.width, expectedColW, `K=1 W=${width} colW`)
    assert.equal(layout.stages[0]!.x, 12)
  }

  // K=2（每角色 2 卡，放大宽时验证 2 列）
  const k2 = rootRoles(['a', 'b'], 2)
  const l568 = flowLayoutOf(k2, 568)
  assert.equal(l568.width, 568)
  assert.equal(l568.stages[0]!.width, 258)
  assert.equal(l568.stages[0]!.cols, 1)
  assert.deepEqual(l568.stages.map((s) => s.x), [12, 298])
  const l567 = flowLayoutOf(k2, 567)
  assert.equal(l567.width, 568)
  assert.equal(l567.stages[0]!.width, 258)
  const l1100 = flowLayoutOf(k2, 1100)
  assert.equal(l1100.width, 1100)
  assert.equal(l1100.stages[0]!.width, 524)
  assert.equal(l1100.stages[0]!.cols, 2)
  assert.equal(l1100.stages[0]!.rows, 1)
  assert.equal(cardOf(l1100, 'a1').width, 250)
  assert.equal(cardOf(l1100, 'b1').width, 250)
  assert.equal(l1100.stages[1]!.x, 564)
  assert.equal(l1100.stages[1]!.x + l1100.stages[1]!.width <= l1100.width - 12 + 0.01, true)

  // K=3
  const k3 = rootRoles(['a', 'b', 'c'])
  const l854 = flowLayoutOf(k3, 854)
  assert.equal(l854.width, 854)
  assert.equal(l854.stages[0]!.width, 258)
  assert.deepEqual(l854.stages.map((s) => s.x), [12, 298, 584])
  const l853 = flowLayoutOf(k3, 853)
  assert.equal(l853.width, 854)
  assert.equal(l853.stages[0]!.width, 258)
  // W=320（K=1 / K=2 / K=3）
  assert.equal(flowLayoutOf(k1, 320).width, 320)
  assert.equal(flowLayoutOf(rootRoles(['a', 'b']), 320).width, 568)
  assert.equal(flowLayoutOf(k3, 320).width, 854)
  // width 向下取整
  assert.equal(flowLayoutOf(k1, 320.9).width, 320)
  assert.equal(flowLayoutOf(k1, 320.9).stages[0]!.width, 296)
})

test('r84-A8 空计划与退化：空/非数组 nodes、NaN 宽、无边全 level0 角色容器、无 links', () => {
  const empty = flowLayoutOf(flowOf([], []), 300)
  assert.deepEqual(empty, { width: 300, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  const emptyNaN = flowLayoutOf(flowOf([], []), Number.NaN)
  assert.deepEqual(emptyNaN, { width: 240, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  const emptyInf = flowLayoutOf(flowOf([], []), Number.NEGATIVE_INFINITY)
  assert.deepEqual(emptyInf, { width: 240, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  const weird = flowLayoutOf(
    { nodes: null, edges: 'x', columns: 0, rows: 0 } as unknown as FlowView,
    500,
  )
  assert.deepEqual(weird, { width: 500, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })

  // 无边（edges 全缺省）：全部 level0；同角色一容器；列按角色首现顺序 0,1,…；无 links；仍有层头
  const nodes = [
    nodeOf('A1', { roleId: 'a' }),
    nodeOf('B1', { roleId: 'b' }),
    nodeOf('A2', { roleId: 'a' }),
    nodeOf('C1', { roleId: 'c' }),
  ]
  const layout = flowLayoutOf(flowOf(nodes, []), 1600)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.levels[0]!.level, 0)
  assert.equal(layout.levels[0]!.count, 4)
  assert.equal(layout.levels[0]!.containerCount, 3)
  assert.equal(layout.stageLinks.length, 0)
  assert.deepEqual(
    layout.stages.map((s) => ({ key: s.key, col: s.col, level: s.level, count: s.count, ids: s.nodes.map((n) => n.node.id) })),
    [
      { key: 'stage:0:0:a', col: 0, level: 0, count: 2, ids: ['A1', 'A2'] },
      { key: 'stage:0:1:b', col: 1, level: 0, count: 1, ids: ['B1'] },
      { key: 'stage:0:2:c', col: 2, level: 0, count: 1, ids: ['C1'] },
    ],
  )
  // 无边多容器 → 仍渲染容器框与层行（W=1600 放得下 3 列 → 宽 1600、列宽 506.67；W=320 溢出 → 854 / 258）
  assert.equal(layout.stages.every((s) => s.height > 0 && s.width === 506.67), true)
  assert.equal(layout.width, 1600)
  const narrow = flowLayoutOf(flowOf(nodes, []), 320)
  assert.equal(narrow.stages.every((s) => s.height > 0 && s.width === 258), true)
  assert.deepEqual(
    { width: narrow.width, links: narrow.stageLinks.length },
    { width: 24 + 3 * 258 + 2 * 28, links: 0 },
  )
})

/* ───────────────────────────── A9–A10 ───────────────────────────── */

test('r84-A9 单角色：每层一容器 col0、K=1；同层同主父合并且卡片按时间序；allDone 仅全 done，取消/跳过保留', () => {
  const statuses: Record<string, TaskStatus> = { A: 'done', A2: 'cancelled', B: 'done', B2: 'skipped', C: 'done', D: 'done' }
  const build = (statusMap: Record<string, TaskStatus> = statuses): FlowView => {
    const nodes = [
      nodeOf('A', { roleId: 'r', status: statusMap.A }),
      nodeOf('A2', { roleId: 'r', status: statusMap.A2 }),
      nodeOf('B', { roleId: 'r', status: statusMap.B, startAt: 200 }),
      nodeOf('B2', { roleId: 'r', status: statusMap.B2, startAt: 100 }),
      nodeOf('C', { roleId: 'r', status: statusMap.C }),
      nodeOf('D', { roleId: 'r', status: statusMap.D }),
    ]
    return flowOf(nodes, [edge('A', 'B'), edge('A', 'B2'), edge('B', 'C'), edge('C', 'D')])
  }
  const layout = flowLayoutOf(build(), 320)
  assert.equal(layout.width, 320)
  assert.equal(layout.stages.length, 4)
  assert.deepEqual(
    layout.stages.map((s) => ({ key: s.key, level: s.level, col: s.col, count: s.count, allDone: s.allDone })),
    [
      { key: 'stage:0:0:r', level: 0, col: 0, count: 2, allDone: false },
      { key: 'stage:1:0:r', level: 1, col: 0, count: 2, allDone: false },
      { key: 'stage:2:0:r', level: 2, col: 0, count: 1, allDone: true },
      { key: 'stage:3:0:r', level: 3, col: 0, count: 1, allDone: true },
    ],
  )
  // 同层同主父同角色 [B2(100), B(200)] 合并，容器内按时间
  assert.deepEqual(stageOf(layout, 'B').nodes.map((c) => c.node.id), ['B2', 'B'])
  assert.deepEqual(stageOf(layout, 'A').nodes.map((c) => c.node.id), ['A', 'A2'])
  assert.equal(stageOf(layout, 'B').mainKey, 'stage:0:0:r')
  // 取消/跳过节点保留，数量不变
  assert.equal(layout.nodes.length, 6)
  assert.deepEqual(layout.nodes.map((c) => c.node.id).sort(), ['A', 'A2', 'B', 'B2', 'C', 'D'])
  // W=281 → 溢出 258 列宽，layout.width=282；W=320 → 296
  assert.equal(flowLayoutOf(build(), 281).width, 282)
  assert.equal(flowLayoutOf(build(), 281).stages[0]!.width, 258)
  assert.equal(flowLayoutOf(build(), 320).stages[0]!.width, 296)
  // 全部 done → 每容器 allDone=true（取消/跳过换成 done）
  const allDone = flowLayoutOf(
    build({ A: 'done', A2: 'done', B: 'done', B2: 'done', C: 'done', D: 'done' }),
    320,
  )
  assert.equal(allDone.stages.every((s) => s.allDone), true)
})

test('r84-A10 环兜底：Kahn 剩余节点统一入尾行、只画相邻层链接（同层边不产线）、无向上链接、无抛错、可重复；容器内环边不产生链接', () => {
  const flow = flowOf(
    [
      nodeOf('R', { roleId: 'r' }),
      nodeOf('A', { roleId: 'a' }),
      nodeOf('B', { roleId: 'b' }),
      nodeOf('C', { roleId: 'c' }),
    ],
    [edge('R', 'A'), edge('A', 'B'), edge('B', 'A'), edge('B', 'C')],
  )
  const layout = flowLayoutOf(flow, 1600)
  assert.deepEqual(
    layout.levels.map((l) => ({ level: l.level, count: l.count, containerCount: l.containerCount })),
    [
      { level: 0, count: 1, containerCount: 1 },
      { level: 1, count: 3, containerCount: 3 },
    ],
  )
  assert.equal(stageOf(layout, 'R').level, 0)
  assert.equal(stageOf(layout, 'A').level, 1)
  assert.equal(stageOf(layout, 'B').level, 1)
  assert.equal(stageOf(layout, 'C').level, 1)
  assert.deepEqual(stageIds(layout, ['R', 'A', 'B', 'C']), [
    'stage:0:0:r',
    'stage:1:0:a',
    'stage:1:1:b',
    'stage:1:2:c',
  ])
  // 同层边（A→B、B→A、B→C）被相邻层门丢弃，只剩 R→A 一条相邻层链接
  assert.deepEqual(
    layout.stageLinks.map((l) => ({ key: l.key, kind: l.kind, fromLevel: l.fromLevel, toLevel: l.toLevel })),
    [
      { key: 'stage:0:0:r->stage:1:0:a', kind: 'straight', fromLevel: 0, toLevel: 1 },
    ],
  )
  assert.equal(layout.stageLinks.every((l) => l.toLevel === l.fromLevel + 1), true, '只画相邻层链接')
  // A/B/C 在尾行 level=1（tier.y=192）；同层边只进卡片 upstream/pending
  assert.equal(layout.levels[1]!.y, 192)
  assert.equal(layout.stageLinks[0]!.d, 'M 265.34 164 L 265.34 218')
  assert.deepEqual(cardOf(layout, 'A').upstream, ['R', 'B'])
  assert.deepEqual(cardOf(layout, 'B').upstream, ['A'])
  assert.deepEqual(cardOf(layout, 'C').upstream, ['B'])
  assert.equal(cardOf(layout, 'A').upstreamPending, 0)
  // 确定性：两次调用深相等
  assert.deepEqual(flowLayoutOf(flow, 1600), layout)

  // 纯环（无 root）：全部放第 0 层（尾行 = 0）；两任务同层互指，零链接
  const pure = flowOf([nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' })], [edge('A', 'B'), edge('B', 'A')])
  const pureLayout = flowLayoutOf(pure, 600)
  assert.equal(pureLayout.levels.length, 1)
  assert.equal(pureLayout.levels[0]!.count, 2)
  assert.equal(pureLayout.levels[0]!.containerCount, 2)
  assert.equal(pureLayout.levels[0]!.y, 12)
  assert.equal(pureLayout.stageLinks.length, 0)
  assert.deepEqual(cardOf(pureLayout, 'A').upstream, ['B'])
  assert.deepEqual(cardOf(pureLayout, 'B').upstream, ['A'])
  assert.deepEqual(flowLayoutOf(pure, 600), pureLayout)

  // 容器内环依赖（同容器两任务互指）不产生链接，但卡片 upstream 仍计
  const inner = flowOf(
    [nodeOf('X', { roleId: 'r' }), nodeOf('Y', { roleId: 'r' })],
    [edge('X', 'Y'), edge('Y', 'X')],
  )
  const innerLayout = flowLayoutOf(inner, 320)
  assert.equal(innerLayout.stages.length, 1)
  assert.equal(innerLayout.stageLinks.length, 0)
  assert.deepEqual(cardOf(innerLayout, 'X').upstream, ['Y'])
  assert.deepEqual(cardOf(innerLayout, 'Y').upstream, ['X'])
  assert.equal(cardOf(innerLayout, 'X').upstreamPending, 0)
})

/* ───────────────────────────── A11–A14 归并 / 路由 ───────────────────────────── */

test('r84-A11 容器级归并：F 10 任务边→5 链接；首现贡献边 fromTask/toTask；只画相邻层（straight/down）；越层/同容器边不新增链接', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.equal(layout.stageLinks.length, 5)
  assert.equal(layout.stageLinks.reduce((sum, l) => sum + l.edges.length, 0), 10)
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromTask, l.toTask]), [
    ['T1', 'T6'],
    ['T3', 'T8'],
    ['T6', 'T9'],
    ['T8', 'T11'],
    ['T8', 'T13'],
  ])
  // kind 只剩 straight/down 两档
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'straight', 'straight', 'straight', 'down'])
  // 追加越层直达边 T1→T9：F 的容器/列/几何保持不变（shortcut 不参与容器定位），不新增链接，只进卡片 upstream
  {
    const withShortcut = flowLayoutOf(flowOf(fixtureF().nodes, [...fixtureF().edges, edge('T1', 'T9')]), 1600)
    assert.deepEqual(
      withShortcut.stages.map((st) => st.key),
      layout.stages.map((st) => st.key),
      '追加 shortcut 边不得重排 F 的容器',
    )
    assert.equal(withShortcut.stageLinks.length, 5)
    assert.equal(withShortcut.stageLinks.some((l) => l.key === 'stage:0:0:a->stage:2:0:a'), false, '跨层边不得产出链接')
    assert.equal(withShortcut.stageLinks.every((l) => l.toLevel === l.fromLevel + 1), true)
    assert.deepEqual(cardOf(withShortcut, 'T9').upstream, ['T6', 'T1'])
    assert.equal(cardOf(withShortcut, 'T9').upstreamPending, 0)
  }
  // 同容器内环边不产生额外 path
  const inner = flowOf(
    [nodeOf('X', { roleId: 'r' }), nodeOf('Y', { roleId: 'r' })],
    [edge('X', 'Y'), edge('Y', 'X')],
  )
  assert.equal(flowLayoutOf(inner, 600).stageLinks.length, 0)
})

test('r84-A12 upstreamDone 合并：3 条贡献边全 true/缺省→true；任一 false→false；首条 false 也 false；fromTask 仍首条', () => {
  const nodes = [
    nodeOf('A1', { roleId: 'a' }),
    nodeOf('A2', { roleId: 'a' }),
    nodeOf('A3', { roleId: 'a' }),
    nodeOf('B1', { roleId: 'b' }),
    nodeOf('C1', { roleId: 'c' }),
  ]
  const make = (done: (boolean | undefined)[]) =>
    flowOf(nodes, [
      edge('A1', 'C1', done[0]),
      edge('A2', 'C1', done[1]),
      edge('A3', 'C1', done[2]),
      edge('B1', 'C1', done[3]),
    ])
  const aToC = { key: 'stage:0:0:a->stage:1:0:c', fromIndex: 0, toIndex: 2 }
  const bToC = { key: 'stage:0:1:b->stage:1:0:c', fromIndex: 1, toIndex: 2 }
  const read = (done: (boolean | undefined)[]) => {
    const layout = flowLayoutOf(make(done), 600)
    const ac = layout.stageLinks.find((l) => l.key === aToC.key)!
    const bc = layout.stageLinks.find((l) => l.key === bToC.key)!
    return { layout, ac, bc }
  }
  const allDefault = read([undefined, undefined, undefined, undefined])
  assert.equal(allDefault.layout.stageLinks.length, 2)
  assert.equal(allDefault.ac.fromIndex, aToC.fromIndex)
  assert.equal(allDefault.ac.toIndex, aToC.toIndex)
  assert.equal(allDefault.ac.upstreamDone, true)
  assert.deepEqual(allDefault.ac.edges, ['A1->C1', 'A2->C1', 'A3->C1'])
  assert.equal(allDefault.ac.fromTask, 'A1')
  assert.equal(allDefault.ac.toTask, 'C1')
  assert.equal(allDefault.bc.upstreamDone, true)
  assert.equal(read([true, true, true, true]).ac.upstreamDone, true)
  assert.equal(read([false, true, true, true]).ac.upstreamDone, false)
  assert.equal(read([false, true, true, true]).ac.fromTask, 'A1')
  assert.equal(read([true, false, true, true]).ac.upstreamDone, false)
  assert.equal(read([true, true, false, true]).ac.upstreamDone, false)
  // b→c 只有一条缺省边：不受 a→c 的 false 影响
  const mixed = read([true, false, true, true])
  assert.equal(mixed.bc.upstreamDone, true)
  assert.deepEqual(mixed.bc.edges, ['B1->C1'])
})

test('r84-A13 路由几何：F 的 straight/down；越层边不再产线（原 span 走廊删除）；K=1 链路只保留相邻层两条 straight、坐标有限', () => {
  const f = fixtureF()
  const layout = flowLayoutOf(f, 1600)
  assert.equal(layout.stageLinks[0]!.d, 'M 265.34 164 L 265.34 306')
  assert.equal(layout.stageLinks[1]!.d, 'M 800.01 252 L 800.01 306')
  assert.equal(layout.stageLinks[2]!.d, 'M 265.34 432 L 265.34 486')
  assert.equal(layout.stageLinks[3]!.d, 'M 800.01 432 L 800.01 486')
  assert.equal(layout.stageLinks[4]!.d, 'M 800.01 432 V 446 H 1334.67 V 486')
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'straight', 'straight', 'straight', 'down'])

  // 追加跨层边 T1→T9：只进卡片依赖标签，不产出 path
  const shortcutA = flowLayoutOf(flowOf(f.nodes, [...f.edges, edge('T1', 'T9')]), 1600)
  assert.equal(shortcutA.stageLinks.length, 5)
  assert.equal(shortcutA.stageLinks.some((l) => l.key === 'stage:0:0:a->stage:2:0:a'), false)
  assert.equal(shortcutA.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false)
  assert.deepEqual(cardOf(shortcutA, 'T9').upstream, ['T6', 'T1'])

  // 追加跨层边 T1→T13（toCol=2）：同样不产出 path，只进卡片依赖标签
  const shortcutB = flowLayoutOf(flowOf(f.nodes, [...f.edges, edge('T1', 'T13')]), 1600)
  assert.equal(shortcutB.stageLinks.length, 5)
  assert.equal(shortcutB.stageLinks.some((l) => l.key === 'stage:0:0:a->stage:2:2:e'), false)
  assert.equal(shortcutB.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false)
  assert.deepEqual(cardOf(shortcutB, 'T13').upstream, ['T8', 'T1'])

  // K=1：跨层边 R1→R3 不画线，只剩相邻层两条同列垂直 straight
  const chain = flowOf(
    [nodeOf('R1', { roleId: 'r' }), nodeOf('R2', { roleId: 'r' }), nodeOf('R3', { roleId: 'r' })],
    [edge('R1', 'R2'), edge('R2', 'R3'), edge('R1', 'R3')],
  )
  const k1 = flowLayoutOf(chain, 320)
  assert.equal(k1.width, 320)
  assert.equal(k1.stages.length, 3)
  assert.deepEqual(k1.stageLinks.map((l) => l.key), ['stage:0:0:r->stage:1:0:r', 'stage:1:0:r->stage:2:0:r'])
  assert.deepEqual(k1.stageLinks.map((l) => l.kind), ['straight', 'straight'])
  assert.equal(k1.stageLinks[0]!.d, 'M 160 164 L 160 218')
  assert.equal(k1.stageLinks[1]!.d, 'M 160 344 L 160 398')
  assert.deepEqual(cardOf(k1, 'R3').upstream, ['R2', 'R1'])
  assert.equal(cardOf(k1, 'R3').upstreamPending, 0)

  // 所有 path 坐标有限且不以 NaN 开头；正交折线只含 M/V/H/L 命令
  const allLayouts = [layout, shortcutA, shortcutB, k1]
  for (const l of allLayouts) {
    for (const link of l.stageLinks) {
      assert.equal(link.toLevel, link.fromLevel + 1, `${link.key} 只连相邻层`)
      assert.equal(link.kind === 'straight' || link.kind === 'down', true, `${link.key} kind 只允许 straight/down`)
      assert.equal(link.d.startsWith('M '), true, `${link.key} path 应以 M 开头`)
      assert.equal(/NaN|Infinity|undefined/.test(link.d), false, `${link.key} path 含非法坐标：${link.d}`)
      const nums = (link.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
      assert.equal(nums.length > 0, true)
      for (const n of nums) assert.equal(Number.isFinite(n), true, `${link.key} 坐标非有限`)
      // M 带 x y；L 带 x y；V/H 带单值
      assert.equal(
        /^M\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?(?:\s+(?:[VH]\s+-?\d+(?:\.\d+)?|L\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?))+$/.test(link.d),
        true,
        `${link.key} 路由应为 M 数字 (V/H/L 数字)+：${link.d}`,
      )
    }
  }
})

test('r84-A14 r86 相邻层门：同层/越层边不产出 path（原 same 走廊删除），卡片 upstream/pending 照常', () => {
  const pure = flowOf([nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' })], [edge('A', 'B'), edge('B', 'A')])
  const pureLayout = flowLayoutOf(pure, 600)
  assert.equal(pureLayout.levels[0]!.y, 12)
  assert.equal(pureLayout.stageLinks.length, 0, '同层互指边不得产出链接')
  assert.deepEqual(cardOf(pureLayout, 'A').upstream, ['B'])
  assert.deepEqual(cardOf(pureLayout, 'B').upstream, ['A'])
  assert.equal(cardOf(pureLayout, 'A').upstreamPending, 0)
  assert.equal(cardOf(pureLayout, 'B').upstreamPending, 0)

  const tail = flowLayoutOf(
    flowOf(
      [nodeOf('R', { roleId: 'r' }), nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' })],
      [edge('R', 'A'), edge('A', 'B'), edge('B', 'A'), edge('B', 'C')],
    ),
    1600,
  )
  assert.equal(tail.levels[1]!.y, 192)
  assert.deepEqual(tail.stageLinks.map((l) => l.key), ['stage:0:0:r->stage:1:0:a'])
  assert.equal(tail.stageLinks[0]!.kind, 'straight')
  assert.equal(tail.stageLinks[0]!.d, 'M 265.34 164 L 265.34 218')
  assert.equal(tail.stageLinks.every((l) => l.kind === 'straight' || l.kind === 'down'), true)
  assert.equal(tail.stageLinks.some((l) => l.fromLevel === l.toLevel), false)
  // 同层边仍在卡片依赖口径中
  assert.deepEqual(cardOf(tail, 'A').upstream, ['R', 'B'])
  assert.deepEqual(cardOf(tail, 'B').upstream, ['A'])
  assert.deepEqual(cardOf(tail, 'C').upstream, ['B'])
})

/* ───────────────────────────── A15–A18 ───────────────────────────── */

test('r84-A15 时间只排序：层/容器/列不变，容器内 tasks 与卡片坐标随序交换；无时间末尾按计划序；startAt=0 有效；endAt<startAt 用 start+ms', () => {
  const build = (starts: { T1: number; T2: number }): FlowView =>
    flowOf(
      [
        nodeOf('P1', { roleId: 'p' }),
        nodeOf('P2', { roleId: 'p' }),
        nodeOf('T1', { roleId: 'c', startAt: starts.T1 }),
        nodeOf('T2', { roleId: 'c', startAt: starts.T2 }),
        nodeOf('T3', { roleId: 'c' }),
        nodeOf('T4', { roleId: 'c', startAt: 0 }),
      ],
      ['T1', 'T2', 'T3', 'T4'].map((id) => edge('P1', id)),
    )
  const before = flowLayoutOf(build({ T1: 2000, T2: 1000 }), 600)
  const stage = stageOf(before, 'T1')
  assert.equal(stage.key, 'stage:1:0:c')
  assert.equal(stage.level, 1)
  assert.equal(stage.col, 0)
  assert.equal(stage.cols, 2)
  assert.equal(stage.rows, 2)
  assert.deepEqual(
    stage.nodes.map((c) => ({ id: c.node.id, row: c.row, col: c.col, x: c.x, y: c.y })),
    [
      { id: 'T4', row: 0, col: 0, x: 21, y: 259 },
      { id: 'T2', row: 0, col: 1, x: 303, y: 259 },
      { id: 'T1', row: 1, col: 0, x: 21, y: 347 },
      { id: 'T3', row: 1, col: 1, x: 303, y: 347 },
    ],
  )
  const after = flowLayoutOf(build({ T1: 500, T2: 1500 }), 600)
  assert.deepEqual(
    after.stages.map((s) => ({ key: s.key, level: s.level, col: s.col })),
    before.stages.map((s) => ({ key: s.key, level: s.level, col: s.col })),
  )
  assert.deepEqual(stageOf(after, 'T1').nodes.map((c) => c.node.id), ['T4', 'T1', 'T2', 'T3'])
  assert.equal(cardOf(after, 'T1').x, 303)
  assert.equal(cardOf(after, 'T2').x, 21)
  assert.equal(cardOf(after, 'T1').y, 259)
  assert.equal(cardOf(after, 'T2').y, 347)
  // 未给 startAt 的 T3 永远在末尾（无时间排后，按计划序）
  assert.equal(cardOf(after, 'T3').row, 1)
  assert.equal(cardOf(after, 'T3').col, 1)

  // endAt < startAt → 按 start + ms；同 start 时 end 小者在前
  const endCase = flowLayoutOf(
    flowOf(
      [
        nodeOf('A', { roleId: 'r', startAt: 1000, endAt: 500, ms: 2000 }),
        nodeOf('B', { roleId: 'r', startAt: 1000, endAt: 1500 }),
      ],
      [],
    ),
    600,
  )
  assert.deepEqual(endCase.stages[0]!.nodes.map((c) => c.node.id), ['B', 'A'])
  assert.equal(endCase.levels.length, 1)
})

test('r84-A16 顺序与索引：stages=层→col、index 0..S-1、nodes=层→容器→row-major、levels 数量/count、card 指向容器', () => {
  const layout = flowLayoutOf(fixtureF(), 1600)
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'stage:0:0:a',
    'stage:0:1:b',
    'stage:1:0:c',
    'stage:1:1:c',
    'stage:2:0:a',
    'stage:2:1:d',
    'stage:2:2:e',
  ])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), [
    'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12', 'T13', 'T14',
  ])
  assert.deepEqual(layout.nodes, layout.stages.flatMap((s) => s.nodes))
  assert.equal(layout.levels.length, 3)
  for (let l = 0; l < layout.levels.length; l += 1) {
    const level = layout.levels[l]!
    assert.equal(level.level, l)
    const expected = layout.stages.filter((s) => s.level === l)
    assert.deepEqual(level.stages.map((s) => s.key), expected.map((s) => s.key))
    assert.equal(level.containerCount, expected.length)
    assert.equal(level.count, expected.reduce((sum, s) => sum + s.count, 0))
    assert.equal(level.stages.every((s) => s.level === l), true)
  }
  for (const stage of layout.stages) {
    for (const card of stage.nodes) {
      assert.equal(card.stageKey, stage.key)
      assert.equal(card.stageIndex, stage.index)
      assert.equal(card.row * stage.cols + card.col, stage.nodes.indexOf(card))
      assert.equal(card.row >= 0 && card.row < stage.rows, true)
      assert.equal(card.col >= 0 && card.col < stage.cols, true)
    }
  }
  assert.deepEqual(
    layout.stages.map((s) => s.nodes.map((c) => c.node.id)),
    [
      ['T1', 'T2'],
      ['T3', 'T4', 'T5'],
      ['T6', 'T7'],
      ['T8'],
      ['T9', 'T10'],
      ['T11', 'T12'],
      ['T13', 'T14'],
    ],
  )
})

test('r84-A17 角色键/显示名与图标：roleId 优先 trim、空则 roleName、都空落兜底；同角色不同主父不合并；图标映射', () => {
  const layout = flowLayoutOf(
    flowOf(
      [
        nodeOf('P1', { roleId: ' lead-a ', roleName: '组长甲' }),
        nodeOf('P2', { roleId: 'lead-b', roleName: '组长乙' }),
        nodeOf('A', { roleId: ' dev ', roleName: ' 前端 ' }),
        nodeOf('B', { roleId: 'dev', roleName: '后端' }),
      ],
      [edge('P1', 'A'), edge('P2', 'B')],
    ),
    1600,
  )
  const p1 = stageOf(layout, 'P1')
  const p2 = stageOf(layout, 'P2')
  const a = stageOf(layout, 'A')
  const b = stageOf(layout, 'B')
  assert.equal(p1.name, '组长甲')
  assert.equal(p1.roleKey, 'lead-a')
  assert.equal(p2.name, '组长乙')
  assert.equal(p2.roleKey, 'lead-b')
  assert.equal(a.roleKey, 'dev')
  assert.equal(a.name, '前端')
  assert.equal(a.mainKey, p1.key)
  assert.equal(a.col, 0)
  assert.equal(b.roleKey, 'dev')
  assert.equal(b.name, '后端')
  assert.equal(b.mainKey, p2.key)
  assert.equal(b.col, 1)
  assert.notEqual(a.key, b.key, '同角色不同主父不得合并')
  assert.equal(a.key, 'stage:1:0:dev')
  assert.equal(b.key, 'stage:1:1:dev')
  assert.equal(a.icon, flowStageIconOf('dev', 'dev'))
  assert.equal(a.icon, 'code')

  // roleId 仅空白 / 缺省 → 用 roleName；两者都空白 → 兜底「角色未记录」且合并
  assert.equal(FLOW_ROLE_FALLBACK, '角色未记录')
  const fallback = flowLayoutOf(
    flowOf(
      [
        nodeOf('R1', { roleId: '   ', roleName: ' 设计 ' }),
        nodeOf('R2', { roleId: '', roleName: '   ' }),
        nodeOf('R3'),
        nodeOf('R4', { roleId: '  ', roleName: '   ' }),
      ],
      [],
    ),
    1600,
  )
  assert.deepEqual(
    fallback.stages.map((s) => ({ key: s.key, name: s.name, roleKey: s.roleKey, count: s.count, ids: s.nodes.map((c) => c.node.id) })),
    [
      { key: 'stage:0:0:设计', name: '设计', roleKey: '设计', count: 1, ids: ['R1'] },
      { key: 'stage:0:1:角色未记录', name: '角色未记录', roleKey: '角色未记录', count: 3, ids: ['R2', 'R3', 'R4'] },
    ],
  )

  // 图标：dev→code、qa→check、designer→design、未知→generic；roleId 空时按 roleName 查表
  const icons = flowLayoutOf(
    flowOf(
      [
        nodeOf('I1', { roleId: 'dev' }),
        nodeOf('I2', { roleId: 'qa' }),
        nodeOf('I3', { roleId: 'designer' }),
        nodeOf('I4', { roleId: 'zzz-unknown' }),
        nodeOf('I5', { roleId: '  ', roleName: 'architecture' }),
      ],
      [],
    ),
    1600,
  )
  assert.deepEqual(
    icons.stages.map((s) => s.icon),
    ['code', 'check', 'design', 'generic', 'code'],
  )
  assert.equal(flowStageIconOf('DEV', 'x'), 'code')
  assert.equal(flowStageIconOf(undefined, 'nope'), 'generic')
  assert.equal(flowStageIconOf('', ''), 'generic')
})

test('r84-A18 数值完整性与大规模：200 任务链 @296/320/1600 全有限、无负宽高、卡片在容器内、容器在层行内、不越右边距、公式一致、可重复', () => {
  const nodes: FlowNodeView[] = []
  const edges: FlowEdgeView[] = []
  for (let i = 1; i <= 200; i += 1) nodes.push(nodeOf(`T${i}`, { roleId: 'r' }))
  for (let i = 1; i < 200; i += 1) edges.push(edge(`T${i}`, `T${i + 1}`))
  const flow = flowOf(nodes, edges)
  for (const width of [296, 320, 1600]) {
    const layout = flowLayoutOf(flow, width)
    assert.equal(layout.stages.length, 200)
    assert.equal(layout.nodes.length, 200)
    assert.equal(layout.stages.length === 200 ? layout.stageLinks.length : -1, 199)
    assert.equal(layout.levels.length, 200)
    assertGeometry(layout)
    for (const link of layout.stageLinks) {
      assert.equal(Number.isFinite(link.fromIndex) && Number.isFinite(link.toIndex), true)
      assert.equal(/NaN|Infinity|undefined/.test(link.d), false)
    }
    assert.deepEqual(flowLayoutOf(flow, width), layout, `W=${width} 两次调用深相等`)
  }
  // W=296：K=1，C=272≥258 → colW=272、cardW=254；W=1600：colW=1576、cardW=1558
  assert.equal(flowLayoutOf(flow, 296).stages[0]!.width, 272)
  assert.equal(flowLayoutOf(flow, 296).nodes[0]!.width, 254)
  assert.equal(flowLayoutOf(flow, 1600).stages[0]!.width, 1576)
  assert.equal(flowLayoutOf(flow, 1600).nodes[0]!.width, 1558)
  assert.equal(flowLayoutOf(flow, 320).width, 320)
})

/* ───────────────────────────── r84 新增平移纯函数（保留 r82 语义） ───────────────────────────── */

test('r84-R flowRevealPan：可视目标不动/右缘下缘揭示 4px 余量/超宽对齐左上/越界先夹紧/size=0 不动/bounds=0 归零', () => {
  const bounds = { maxX: 500, maxY: 400 }
  const size = { width: 300, height: 480 }
  const rect = (x: number, y: number, width = 100, height = 56) => ({ x, y, width, height })
  // 可见目标：不变
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, bounds, rect(20, 20), size), { x: 0, y: 0 })
  // 右侧越界：hi = 300-(400+100+4) = -204；pan.x=0 > hi → -204
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, bounds, rect(400, 20), size), { x: -204, y: 0 })
  // 下侧越界：hi = 480-(500+56+4) = -80
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, bounds, rect(20, 500), size), { x: 0, y: -80 })
  // pan 越界先夹紧：base={0,-400}；y: lo=4-380=-376，base.y=-400 < lo → -376
  assert.deepEqual(flowRevealPan({ x: 100, y: -9999 }, bounds, rect(20, 380), size), { x: 0, y: -376 })
  // 目标比视口宽：hi<lo → want=lo=4-50=-46
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, bounds, rect(50, 0, 500), size), { x: -46, y: 0 })
  // size 任一为 0 → 返回夹紧后的当前 pan（不变）
  assert.deepEqual(flowRevealPan({ x: -10, y: -20 }, bounds, rect(1000, 1000), { width: 0, height: 480 }), { x: -10, y: -20 })
  assert.deepEqual(flowRevealPan({ x: -10, y: -20 }, bounds, rect(1000, 1000), { width: 300, height: 0 }), { x: -10, y: -20 })
  // 非有限 target → 夹紧后的当前 pan
  assert.deepEqual(flowRevealPan({ x: -1, y: -2 }, bounds, rect(Number.NaN, 0), size), { x: -1, y: -2 })
  assert.deepEqual(flowRevealPan({ x: -1, y: -2 }, bounds, rect(0, Number.POSITIVE_INFINITY), size), { x: -1, y: -2 })
  // bounds 全 0 → {0,0}
  assert.deepEqual(flowRevealPan({ x: -30, y: -40 }, { maxX: 0, maxY: 0 }, rect(100, 100), size), { x: 0, y: 0 })
  // 远右目标：want=4-2000=-1996 → clamp 到 -maxX=-500
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, bounds, rect(2000, 0), size), { x: -500, y: 0 })
  // 结果始终可由 clampFlowPan 复现（在 [-max,0] 内）
  const revealed = flowRevealPan({ x: 0, y: 0 }, bounds, rect(400, 500), size)
  assert.deepEqual(revealed, { x: -204, y: -80 })
  assert.deepEqual(clampFlowPan(revealed, bounds.maxX, bounds.maxY), revealed)
})

test('r84 常量取值与 design §4.1 一致（布局算式口径）', () => {
  assert.equal(FLOW_PADDING, 12)
  assert.equal(FLOW_CARD_HEIGHT, 76)
  assert.equal(FLOW_CARD_ROW_GAP, 12)
  assert.equal(FLOW_CARD_ROW_STEP, 88)
  assert.equal(FLOW_STAGE_BORDER, 1)
  assert.equal(FLOW_STAGE_PAD_X, 8)
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 32)
  assert.equal(FLOW_STAGE_HEAD_GAP, 8)
  assert.equal(FLOW_STAGE_PAD_BOTTOM, 8)
  assert.equal(FLOW_CONTAINER_MIN_WIDTH, 258)
  assert.equal(FLOW_CONTAINER_TWO_COL_MIN, 504)
  assert.equal(FLOW_LEVEL_HEAD_HEIGHT, 20)
  assert.equal(FLOW_LEVEL_HEAD_GAP, 6)
  assert.equal(FLOW_TIER_LEAD, 26)
  assert.equal(FLOW_LEVEL_HEAD_HEIGHT + FLOW_LEVEL_HEAD_GAP, FLOW_TIER_LEAD)
  assert.equal(FLOW_COL_GAP, 28)
  assert.equal(FLOW_TIER_GAP, 28)
  assert.equal(2 * FLOW_STAGE_BORDER + 2 * FLOW_STAGE_PAD_X + FLOW_CARD_MIN_WIDTH, FLOW_CONTAINER_MIN_WIDTH)
  assert.equal(2 * FLOW_STAGE_BORDER + 2 * FLOW_STAGE_PAD_X + 2 * FLOW_CARD_MIN_WIDTH + FLOW_CARD_GAP, FLOW_CONTAINER_TWO_COL_MIN)
})

