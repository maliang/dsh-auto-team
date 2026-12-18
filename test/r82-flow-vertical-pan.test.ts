/**
 * r82 · 实现方测试：流程图按角色泳道（同角色同一列、列内恒定单列纵向）+ 画布拖拽平移。
 *
 * 口径：docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md
 * 直接调纯函数 flowLayoutOf / flowDragMoved / flowPanMaxOf / clampFlowPan / flowPanByKey；
 * FlowCanvas 用最小 React shim 求值元素树（node 无布局 → size={0,0} 的静态分支）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_HEIGHT,
  FLOW_DRAG_THRESHOLD,
  FLOW_KEY_STEP,
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
  FLOW_LANE_ROW_GAP,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  clampFlowPan,
  flowDragMoved,
  flowLayoutOf,
  flowPanByKey,
  flowPanMaxOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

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
  assert.equal(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    true,
    `${label}：期望 ${expected}，实际 ${actual}`,
  )
}

function cardOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card, `应存在卡片 ${id}`)
  return card
}

function stageOf(layout: ReturnType<typeof flowLayoutOf>, index: number) {
  const stage = layout.stages[index]
  assert.ok(stage, `应存在角色列 ${index}`)
  return stage
}

function linkOf(layout: ReturnType<typeof flowLayoutOf>, key: string) {
  const link = layout.stageLinks.find((l) => l.key === key)
  assert.ok(link, `应存在连线 ${key}`)
  return link
}

function idsOfStage(stage: { nodes: { node: FlowNodeView }[] }): string[] {
  return stage.nodes.map((c) => c.node.id)
}

/** 截图场景：r1/m1/a1 同为 devops，u2 为 qa；r1→a1、r1→u2。 */
function screenshotFlow(): FlowView {
  return flowOf(
    [
      nodeOf('r1', { roleId: 'devops', roleName: 'DevOps 工程师', startAt: 1000, endAt: 1100 }),
      nodeOf('m1', { roleId: 'devops', roleName: 'DevOps 工程师', startAt: 2000, endAt: 2100 }),
      nodeOf('a1', { roleId: 'devops', roleName: 'DevOps 工程师', startAt: 3000, endAt: 3100 }),
      nodeOf('u2', { roleId: 'qa', roleName: '测试', startAt: 4000, endAt: 4100 }),
    ],
    [edge('r1', 'a1'), edge('r1', 'u2')],
  )
}

/** L 个角色、各 1 张带时间卡（角色列顺序 = r0..r{L-1}）。 */
function rolesFlow(L: number): FlowView {
  return flowOf(
    Array.from({ length: L }, (_, i) =>
      nodeOf(`t${i}`, { roleId: `r${i}`, roleName: `角色${i}`, startAt: 1000 + i * 100 }),
    ),
  )
}

/* ───────────────────────────── R82-01 角色泳道基本规则 ───────────────────────────── */

test('R82-01 同角色全部任务同一列；依赖边不改变列归属与几何', () => {
  const nodes = [
    nodeOf('d1', { roleId: 'dev', roleName: '开发', startAt: 1000, endAt: 1100 }),
    nodeOf('q1', { roleId: 'qa', roleName: '测试', startAt: 2000, endAt: 2100 }),
    nodeOf('p1', { roleId: 'pm', roleName: '产品', startAt: 3000, endAt: 3100 }),
    nodeOf('d2', { roleId: 'dev', roleName: '开发', startAt: 4000, endAt: 4100 }),
  ]
  const variants: FlowEdgeView[][] = [
    [],
    [edge('d1', 'q1'), edge('q1', 'p1'), edge('p1', 'd2')],
    [edge('d1', 'q1'), edge('d1', 'p1')],
    [edge('d1', 'q1'), edge('d1', 'p1'), edge('q1', 'd2'), edge('p1', 'd2')],
    [edge('d1', 'q1'), edge('q1', 'p1'), edge('p1', 'd1')],
  ]
  const layouts = variants.map((edges) => flowLayoutOf(flowOf(nodes, edges), 800))
  const base = layouts[0]!
  assert.equal(base.stages.length, 3, '3 个不同 roleKey → 3 列')
  assert.deepEqual(base.stages.map((s) => s.name), ['开发', '测试', '产品'])
  for (const layout of layouts) {
    assert.deepEqual(
      layout.stages.map((s) => s.nodes.map((c) => c.node.id)),
      [['d1', 'd2'], ['q1'], ['p1']],
      '同角色所有卡在同一列，列内按时间',
    )
    assert.deepEqual(
      layout.stages.map((s) => s.nodes.map((c) => ({ x: c.x, y: c.y, w: c.width, h: c.height }))),
      base.stages.map((s) => s.nodes.map((c) => ({ x: c.x, y: c.y, w: c.width, h: c.height }))),
      '依赖边不改变几何',
    )
    for (const stage of layout.stages) {
      assert.equal(stage.cols, 1, '列内恒定单列')
      assert.equal(stage.rows, stage.count, 'rows = count')
      for (let i = 0; i < stage.nodes.length; i += 1) {
        const card = stage.nodes[i]!
        assert.equal(card.col, 0)
        assert.equal(card.row, i)
        assert.equal(card.width, stage.width)
        assert.equal(card.x, stage.x)
        assert.equal(card.height, FLOW_CARD_HEIGHT)
      }
    }
  }
  assert.equal(base.stageLinks.length, 0)
  assert.ok(layouts[3]!.stageLinks.length > 0, 'diamond 边仍生成连线')
  const entryCount = base.stages.flatMap((s) => s.nodes).length
  assert.equal(entryCount, nodes.length, '每任务恰出现一次')
})

/* ───────────────────────────── R82-02 截图场景（阻断级） ───────────────────────────── */

test('R82-02 截图场景：r1/m1/a1 同为 DevOps 同列同 x、y 递增；QA 单列；同/跨列连线', () => {
  const layout = flowLayoutOf(screenshotFlow(), 320)
  assert.equal(layout.stages.length, 2)
  assert.equal(layout.stages.filter((s) => s.name === 'DevOps 工程师').length, 1, 'DevOps 只占一列')
  const dev = stageOf(layout, 0)
  assert.equal(dev.name, 'DevOps 工程师')
  assert.deepEqual(dev.laneRoles, ['DevOps 工程师'])
  assert.deepEqual(idsOfStage(dev), ['r1', 'm1', 'a1'])
  assert.equal(dev.count, 3)
  assert.equal(dev.rows, 3)
  assert.equal(dev.cols, 1)
  assert.equal(dev.laneIndex, 0)
  assert.equal(dev.allDone, true)
  assert.equal(dev.key, 'lane:0:devops')
  assert.deepEqual(dev.nodes.map((c) => c.x), [12, 12, 12])
  assert.deepEqual(dev.nodes.map((c) => c.y), [56, 140, 224])
  assert.deepEqual(dev.nodes.map((c) => c.row), [0, 1, 2])
  assert.deepEqual(dev.nodes.map((c) => c.col), [0, 0, 0])
  assert.equal(dev.nodes[0]!.width, 240)
  assert.equal(dev.width, 240)
  assert.equal(dev.height, 268)

  const qa = stageOf(layout, 1)
  assert.equal(qa.name, '测试')
  assert.deepEqual(idsOfStage(qa), ['u2'])
  assert.equal(qa.x, 280)
  assert.equal(qa.y, 12)
  assert.equal(qa.width, 240)
  assert.equal(cardOf(layout, 'u2').y, 56)
  assert.equal(layout.width, 532, '放不下时整图宽 = 532')
  assert.equal(layout.height, 292)

  const same = linkOf(layout, 'r1->a1')
  assert.equal(same.kind, 'same')
  assert.equal(same.fromIndex, 0)
  assert.equal(same.toIndex, 0)
  assert.equal(same.d, 'M 132 112 L 132 224')
  const cross = linkOf(layout, 'r1->u2')
  assert.equal(cross.kind, 'cross')
  assert.equal(cross.fromIndex, 0)
  assert.equal(cross.toIndex, 1)
  assert.equal(cross.d, 'M 252 84 H 266 V 84 H 280')
  assert.equal(layout.nodes.filter((c) => c.node.roleId === 'devops').length, 3, '每任务恰出现一次')
  assert.equal(layout.stages.filter((s) => s.nodes.some((c) => c.node.roleId === 'devops')).length, 1)
})

/* ───────────────────────────── R82-03 列序 = 角色首次出现 ───────────────────────────── */

test('R82-03 列序按角色在时间序中的首次出现；列内按时间（无时间按计划序）', () => {
  // 计划序 devops(3000), devops(1000), qa(2000), pm(无时间)
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('r1', { roleId: 'devops', startAt: 3000, endAt: 3100 }),
      nodeOf('m1', { roleId: 'devops', startAt: 1000, endAt: 1100 }),
      nodeOf('a1', { roleId: 'qa', startAt: 2000, endAt: 2100 }),
      nodeOf('p1', { roleId: 'pm' }),
    ]),
    800,
  )
  assert.deepEqual(layout.stages.map((s) => s.name), ['devops', 'qa', 'pm'])
  assert.deepEqual(idsOfStage(stageOf(layout, 0)), ['m1', 'r1'], '列内按 startAt')
  assert.equal(cardOf(layout, 'm1').y, 56)
  assert.equal(cardOf(layout, 'r1').y, 140)
  assert.equal(cardOf(layout, 'a1').x, stageOf(layout, 1).x)
  assert.deepEqual(idsOfStage(stageOf(layout, 2)), ['p1'])

  // 全部无时间：按 planIndex 首次出现
  const noTime = flowLayoutOf(
    flowOf([
      nodeOf('n1', { roleId: 'beta' }),
      nodeOf('n2', { roleId: 'alpha' }),
      nodeOf('n3', { roleId: 'beta' }),
    ]),
    800,
  )
  assert.deepEqual(noTime.stages.map((s) => s.name), ['beta', 'alpha'])
  assert.deepEqual(idsOfStage(stageOf(noTime, 0)), ['n1', 'n3'])

  // 部分无时间：有时间的前排，仅无时间任务的新角色在末尾按 planIndex
  const partial = flowLayoutOf(
    flowOf([
      nodeOf('x1', { roleId: 'late' }),
      nodeOf('x2', { roleId: 'early', startAt: 5000 }),
      nodeOf('x3', { roleId: 'other' }),
      nodeOf('x4', { roleId: 'early', startAt: 1000 }),
    ]),
    800,
  )
  assert.deepEqual(partial.stages.map((s) => s.name), ['early', 'late', 'other'])
  assert.deepEqual(idsOfStage(stageOf(partial, 0)), ['x4', 'x2'])

  // 同 start：endAt 小者在前；全同则 planIndex
  const tie = flowLayoutOf(
    flowOf([
      nodeOf('t1', { roleId: 'd', startAt: 1000, endAt: 3000 }),
      nodeOf('t2', { roleId: 'd', startAt: 1000, endAt: 2000 }),
      nodeOf('t3', { roleId: 'd', startAt: 1000, endAt: 2000 }),
    ]),
    800,
  )
  assert.deepEqual(idsOfStage(stageOf(tie, 0)), ['t2', 't3', 't1'])
})

/* ───────────────────────────── R82-04 单列几何 / 高度 ───────────────────────────── */

test('R82-04 单列几何：任何宽度都 cols=1、rows=n、cardW=laneW、y=56+84i、H=16+84n', () => {
  const widths = [0, Number.NaN, 100, 240, 296, 320, 509, 510, 532, 560, 760, 800, 1000, 1600]
  for (const W of widths) {
    for (const n of [1, 2, 3, 4]) {
      const nodes = Array.from({ length: n }, (_, i) =>
        nodeOf(`c${i}`, { roleId: 'solo', startAt: 1000 + i * 100, endAt: 1050 + i * 100 }),
      )
      const layout = flowLayoutOf(flowOf(nodes), W)
      const stage = layout.stages[0]!
      assert.equal(layout.stages.length, 1)
      assert.equal(stage.cols, 1, `W=${W} n=${n} cols`)
      assert.equal(stage.rows, n, `W=${W} n=${n} rows`)
      assert.equal(stage.key, 'lane:0:solo')
      assert.equal(stage.count, n)
      const expectedW = Math.max(240, Number.isFinite(W) ? Math.floor(W) : 240)
      assert.equal(stage.width, expectedW - 2 * FLOW_PADDING)
      assert.equal(stage.height, 16 + 84 * n)
      assert.equal(layout.height, 40 + 84 * n)
      for (let i = 0; i < n; i += 1) {
        const card = stage.nodes[i]!
        assert.equal(card.row, i)
        assert.equal(card.col, 0)
        assert.equal(card.x, stage.x)
        assert.equal(card.width, stage.width)
        assert.equal(card.height, 56)
        assert.equal(card.y, 56 + 84 * i)
      }
      for (let i = 1; i < n; i += 1) {
        assert.equal(stage.nodes[i]!.y - stage.nodes[i - 1]!.y, 84)
      }
    }
  }
  // W=1000、L=1、n=3：不再多列，卡宽 976
  const wide = flowLayoutOf(
    flowOf([0, 1, 2].map((i) => nodeOf(`w${i}`, { roleId: 'solo', startAt: 1000 + i }))),
    1000,
  )
  assert.deepEqual(wide.stages[0]!.nodes.map((c) => c.x), [12, 12, 12])
  assert.deepEqual(wide.stages[0]!.nodes.map((c) => c.y), [56, 140, 224])
  assert.equal(wide.stages[0]!.nodes[0]!.width, 976)
  assert.equal(wide.height, 292)

  // n=6 高度逐值
  const six = flowLayoutOf(
    flowOf(Array.from({ length: 6 }, (_, i) => nodeOf(`s${i}`, { roleId: 'solo', startAt: 1000 + i }))),
    318,
  )
  assert.equal(six.stages[0]!.height, 520)
  assert.equal(six.height, 544)
  assert.equal(six.nodes[5]!.y, 476)
  assert.equal(six.width, 318)
  // n=10
  const ten = flowLayoutOf(
    flowOf(Array.from({ length: 10 }, (_, i) => nodeOf(`z${i}`, { roleId: 'solo', startAt: 1000 + i }))),
    300,
  )
  assert.equal(ten.stages[0]!.height, 856)
  assert.equal(ten.height, 880)
  assert.equal(ten.nodes[9]!.y, 812)

  // 空计划
  const empty = flowLayoutOf(flowOf([]), 320)
  assert.deepEqual(empty, { width: 320, height: 0, nodes: [], stages: [], stageLinks: [] })
  assert.deepEqual(flowLayoutOf(flowOf([]), Number.NaN), {
    width: 240,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
})

/* ───────────────────────────── R82-05 宽度 / 并排 / 放不下 ───────────────────────────── */

test('R82-05 多角色列并排：放得下均分、放不下整图撑宽（不竖排不缩列）', () => {
  const w320l2 = flowLayoutOf(rolesFlow(2), 320)
  assert.equal(w320l2.stages[0]!.width, 240)
  assert.deepEqual(w320l2.stages.map((s) => s.x), [12, 280])
  assert.equal(w320l2.width, 532)

  const w510l2 = flowLayoutOf(rolesFlow(2), 510)
  assert.equal(w510l2.width, 532)
  assert.equal(w510l2.stages[0]!.width, 240)

  const w532l2 = flowLayoutOf(rolesFlow(2), 532)
  assert.equal(w532l2.stages[0]!.width, 240)
  assert.deepEqual(w532l2.stages.map((s) => s.x), [12, 280])
  assert.equal(w532l2.width, 532)

  const w560l2 = flowLayoutOf(rolesFlow(2), 560)
  near(w560l2.stages[0]!.width, 254, 'W=560 laneW')
  assert.deepEqual(w560l2.stages.map((s) => s.x), [12, 294])
  assert.equal(w560l2.width, 560)
  near(w560l2.stages[1]!.x + w560l2.stages[1]!.width, 548, 'W=560 末列右缘')

  const w800l3 = flowLayoutOf(rolesFlow(3), 800)
  assert.equal(w800l3.stages[0]!.width, 240)
  assert.deepEqual(w800l3.stages.map((s) => s.x), [12, 280, 548])
  assert.equal(w800l3.width, 800)

  const w1000l3 = flowLayoutOf(rolesFlow(3), 1000)
  near(w1000l3.stages[0]!.width, 306.67, 'W=1000 L=3 laneW')
  assert.deepEqual(w1000l3.stages.map((s) => s.x), [12, 346.67, 681.33])
  assert.equal(w1000l3.stages[0]!.nodes[0]!.width, 306.67)
  assert.equal(w1000l3.width, 1000)

  const w1000l4 = flowLayoutOf(rolesFlow(4), 1000)
  assert.equal(w1000l4.stages[0]!.width, 240)
  assert.deepEqual(w1000l4.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.equal(w1000l4.width, 1068)

  const w240l1 = flowLayoutOf(rolesFlow(1), 240)
  assert.equal(w240l1.stages[0]!.width, 216)
  assert.equal(w240l1.stages[0]!.nodes[0]!.width, 216)

  const w760l1 = flowLayoutOf(rolesFlow(1), 760)
  assert.equal(w760l1.stages[0]!.width, 736)
  assert.equal(w760l1.stages[0]!.nodes[0]!.width, 736)

  // 相邻列间距恒 28（放不下时）；放得下时 x 差 = laneWExact + 28
  for (const layout of [w320l2, w800l3, w1000l4]) {
    for (let i = 1; i < layout.stages.length; i += 1) {
      near(layout.stages[i]!.x - layout.stages[i - 1]!.x, 240 + FLOW_LANE_GAP, '放不下时列差 268')
    }
  }
  // 每卡不越出列/画布
  for (const layout of [w320l2, w560l2, w800l3, w1000l3, w1000l4]) {
    for (const stage of layout.stages) {
      assert.ok(stage.x >= 0)
      assert.ok(stage.x + stage.width <= layout.width)
      for (const card of stage.nodes) {
        assert.ok(card.x >= stage.x && card.x + card.width <= stage.x + stage.width + 0.001)
      }
    }
  }
  assert.equal(FLOW_LANE_MIN_WIDTH, 240)
  assert.equal(FLOW_LANE_ROW_GAP, 28)
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 36)
  assert.equal(FLOW_STAGE_HEAD_GAP, 8)
  assert.equal(FLOW_CARD_HEIGHT, 56)
})

/* ───────────────────────────── R82-06 同角色列连线 ───────────────────────────── */

test('R82-06 同列向下直线、反向向上直线、环不死循环且至少一条向上', () => {
  const nodes = [
    nodeOf('A', { roleId: 'dev', startAt: 1000, endAt: 1100 }),
    nodeOf('B', { roleId: 'dev', startAt: 2000, endAt: 2100 }),
    nodeOf('C', { roleId: 'dev', startAt: 3000, endAt: 3100 }),
  ]
  const layout = flowLayoutOf(
    flowOf(nodes, [edge('A', 'B'), edge('A', 'C'), edge('C', 'A', false)]),
    320,
  )
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.width, 296)
  assert.equal(cardOf(layout, 'A').y, 56)
  assert.equal(cardOf(layout, 'B').y, 140)
  assert.equal(cardOf(layout, 'C').y, 224)
  assert.equal(linkOf(layout, 'A->B').d, 'M 160 112 L 160 140')
  assert.equal(linkOf(layout, 'A->C').d, 'M 160 112 L 160 224')
  const up = linkOf(layout, 'C->A')
  assert.equal(up.kind, 'same')
  assert.equal(up.d, 'M 160 224 L 160 112')
  assert.equal(up.upstreamDone, false)
  for (const link of layout.stageLinks) {
    assert.equal(/[HV]/.test(link.d), false, '同列正常路径不含 H/V')
  }

  // 环 A→B→C→A
  const cycle = flowLayoutOf(
    flowOf(nodes, [edge('A', 'B'), edge('B', 'C'), edge('C', 'A')]),
    320,
  )
  assert.equal(cycle.nodes.length, 3)
  assert.equal(cycle.stageLinks.length, 3)
  assert.ok(cycle.stageLinks.some((l) => l.kind === 'same' && l.toTask === 'A' && l.fromTask === 'C'))
  assert.equal(linkOf(cycle, 'C->A').d, 'M 160 224 L 160 112')
})

/* ───────────────────────────── R82-07 跨角色列连线 ───────────────────────────── */

test('R82-07 跨角色列连线走列间隙中线（右/左/跨多列）', () => {
  // W=320, L=2：r0 列 c0(y=56)；r1 列 c1a(y=56)、c1b(y=140)
  const right = flowLayoutOf(
    flowOf(
      [
        nodeOf('c0', { roleId: 'r0', startAt: 1000 }),
        nodeOf('c1a', { roleId: 'r1', startAt: 2000 }),
        nodeOf('c1b', { roleId: 'r1', startAt: 3000 }),
      ],
      [edge('c0', 'c1b')],
    ),
    320,
  )
  assert.deepEqual(right.stages.map((s) => s.x), [12, 280])
  assert.equal(linkOf(right, 'c0->c1b').kind, 'cross')
  assert.equal(linkOf(right, 'c0->c1b').fromIndex, 0)
  assert.equal(linkOf(right, 'c0->c1b').toIndex, 1)
  assert.equal(linkOf(right, 'c0->c1b').d, 'M 252 84 H 266 V 168 H 280')

  // 向左：r1 列 c1(y=56)→r0 列 c0b(y=140)
  const left = flowLayoutOf(
    flowOf(
      [
        nodeOf('c0a', { roleId: 'r0', startAt: 1000 }),
        nodeOf('c1', { roleId: 'r1', startAt: 2000 }),
        nodeOf('c0b', { roleId: 'r0', startAt: 3000 }),
      ],
      [edge('c1', 'c0b')],
    ),
    320,
  )
  assert.equal(linkOf(left, 'c1->c0b').kind, 'cross')
  assert.equal(linkOf(left, 'c1->c0b').fromIndex, 1)
  assert.equal(linkOf(left, 'c1->c0b').toIndex, 0)
  assert.equal(linkOf(left, 'c1->c0b').d, 'M 280 84 H 266 V 168 H 252')

  // W=1000, L=3：列0→列2（目标 y=140）
  const wideRight = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'r0', startAt: 1000 }),
        nodeOf('b', { roleId: 'r1', startAt: 2000 }),
        nodeOf('c1', { roleId: 'r2', startAt: 3000 }),
        nodeOf('c2', { roleId: 'r2', startAt: 4000 }),
      ],
      [edge('a', 'c2')],
    ),
    1000,
  )
  assert.deepEqual(wideRight.stages.map((s) => s.x), [12, 346.67, 681.33])
  assert.equal(near(wideRight.stages[0]!.width, 306.67, 'laneW'), undefined)
  assert.equal(linkOf(wideRight, 'a->c2').d, 'M 318.67 84 H 332.67 V 168 H 681.33')

  // 列2→列0（目标 y=140）
  const wideLeft = flowLayoutOf(
    flowOf(
      [
        nodeOf('a1', { roleId: 'r0', startAt: 1000 }),
        nodeOf('b', { roleId: 'r1', startAt: 2000 }),
        nodeOf('c', { roleId: 'r2', startAt: 3000 }),
        nodeOf('a2', { roleId: 'r0', startAt: 4000 }),
      ],
      [edge('c', 'a2')],
    ),
    1000,
  )
  assert.equal(linkOf(wideLeft, 'c->a2').fromIndex, 2)
  assert.equal(linkOf(wideLeft, 'c->a2').toIndex, 0)
  assert.equal(linkOf(wideLeft, 'c->a2').d, 'M 681.33 84 H 667.33 V 168 H 318.67')

  // 有效边顺序 = 首现顺序；每条一条
  const many = flowLayoutOf(
    flowOf(
      [nodeOf('a', { roleId: 'r0', startAt: 1000 }), nodeOf('b', { roleId: 'r1', startAt: 2000 })],
      [edge('b', 'a'), edge('a', 'b'), edge('a', 'b')],
    ),
    320,
  )
  assert.deepEqual(many.stageLinks.map((l) => l.key), ['b->a', 'a->b'])
  assert.deepEqual(many.stageLinks.map((l) => l.kind), ['cross', 'cross'])
})

/* ───────────────────────────── R82-08 退化与角色键 ───────────────────────────── */

test('R82-08 edges 缺失/非法/空输出一致；无时间/角色键回退不丢卡；不修改入参', () => {
  const nodes = [
    nodeOf('a', { roleId: 'r0', startAt: 1000 }),
    nodeOf('b', { roleId: 'r1', startAt: 2000 }),
  ]
  const empty = flowLayoutOf(flowOf(nodes, []), 320)
  const withEdges = flowLayoutOf(flowOf(nodes, [edge('a', 'b')]), 320)
  assert.deepEqual(
    empty.stages.map((s) => s.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height])),
    withEdges.stages.map((s) => s.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height])),
  )
  const missing = { nodes, columns: 1, rows: 1 } as FlowView
  const layoutMissing = flowLayoutOf(missing, 320)
  assert.deepEqual(layoutMissing, empty, '缺 edges 与 [] 输出深等')
  assert.equal(layoutMissing.stageLinks.length, 0)
  for (const bad of [undefined, 'x', 42, null] as unknown[]) {
    const flow = { nodes, edges: bad, columns: 1, rows: 1 } as unknown as FlowView
    assert.deepEqual(flowLayoutOf(flow, 320).stages.map(idsOfStage), [['a'], ['b']])
  }
  const snapshot = JSON.stringify(flowOf(nodes, [edge('a', 'b')]))
  flowLayoutOf(flowOf(nodes, [edge('a', 'b')]), 320)
  assert.equal(JSON.stringify(flowOf(nodes, [edge('a', 'b')])), snapshot)

  // 无时间 -> planIndex
  const noTime = flowLayoutOf(
    flowOf([nodeOf('p1', { roleId: 'x' }), nodeOf('p2', { roleId: 'y' }), nodeOf('p3', { roleId: 'x' })]),
    800,
  )
  assert.deepEqual(noTime.stages.map((s) => s.name), ['x', 'y'])
  assert.deepEqual(idsOfStage(noTime.stages[0]!), ['p1', 'p3'])

  // 只有 roleName；空白 roleId 视为空
  const byName = flowLayoutOf(
    flowOf([
      nodeOf('n1', { roleId: '   ', roleName: ' 测试 ', startAt: 1000 }),
      nodeOf('n2', { roleName: ' 测试 ', startAt: 2000 }),
    ]),
    800,
  )
  assert.equal(byName.stages.length, 1)
  assert.equal(byName.stages[0]!.name, '测试')
  assert.equal(byName.stages[0]!.roleId, undefined)
  assert.deepEqual(idsOfStage(byName.stages[0]!), ['n1', 'n2'])

  // 缺 roleId/roleName 或纯空白 → 单一 fallback 列
  const fallback = flowLayoutOf(
    flowOf([
      nodeOf('f1', { roleId: ' ', roleName: '  ', startAt: 1000 }),
      nodeOf('f2', { startAt: 2000 }),
    ]),
    800,
  )
  assert.equal(fallback.stages.length, 1)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)
  assert.equal(fallback.stages[0]!.key, `lane:0:${FLOW_ROLE_FALLBACK}`)
  assert.equal(fallback.stages[0]!.count, 2)
})

/* ───────────────────────────── R82-09 状态 / 边语义不回归 ───────────────────────────── */

test('R82-09 cancelled/skipped 留在列内；allDone 仅全 done；边过滤与 upstreamDone', () => {
  const layout = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'r', status: 'done', startAt: 1000 }),
        nodeOf('b', { roleId: 'r', status: 'cancelled', startAt: 2000 }),
        nodeOf('c', { roleId: 'r', status: 'skipped', startAt: 3000 }),
      ],
      [edge('a', 'b', false), edge('a', 'c', true), edge('a', 'a'), edge('a', 'ghost'), edge('a', 'c', false)],
    ),
    800,
  )
  const stage = layout.stages[0]!
  assert.equal(stage.count, 3)
  assert.equal(stage.rows, 3)
  assert.equal(stage.allDone, false)
  assert.deepEqual(idsOfStage(stage), ['a', 'b', 'c'])
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['a->b', 'a->c'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [false, true])

  const allDone = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'r', status: 'done' })]), 800)
  assert.equal(allDone.stages[0]!.allDone, true)
  // 卡片 upstream/upstreamPending 沿用原口径（原边顺序、计 pending）
  const b = cardOf(layout, 'b')
  assert.deepEqual(b.upstream, ['a'])
  assert.equal(b.upstreamPending, 1)
  const c = cardOf(layout, 'c')
  assert.deepEqual(c.upstream, ['a', 'a'])
  assert.equal(c.upstreamPending, 1)
})

/* ───────────────────────────── R82-10/11/12 平移纯函数 ───────────────────────────── */

test('R82-10 flowDragMoved：累积位移 ≥ 4 才进入拖动', () => {
  assert.equal(FLOW_DRAG_THRESHOLD, 4)
  assert.equal(flowDragMoved(3, 0), false)
  assert.equal(flowDragMoved(2, 2), false)
  assert.equal(flowDragMoved(0, 4), true)
  assert.equal(flowDragMoved(3, 3), true)
  assert.equal(flowDragMoved(-4, 0), true)
  assert.equal(flowDragMoved(0, -4), true)
  assert.equal(flowDragMoved(4, 0), true)
  assert.equal(flowDragMoved(Number.NaN, 4), false)
  assert.equal(flowDragMoved(Number.POSITIVE_INFINITY, 0), false)
})

test('R82-11 flowPanMaxOf / clampFlowPan：可平移范围且夹在 [-max, 0]', () => {
  assert.deepEqual(flowPanMaxOf(532, 400, 320, 480), { maxX: 212, maxY: 0 })
  assert.deepEqual(flowPanMaxOf(318, 544, 318, 478), { maxX: 0, maxY: 66 })
  assert.deepEqual(flowPanMaxOf(100, 100, 320, 480), { maxX: 0, maxY: 0 })
  assert.deepEqual(flowPanMaxOf(Number.NaN, 544, 318, 478), { maxX: 0, maxY: 66 })
  const both = flowPanMaxOf(532, 544, 320, 478)
  assert.ok(both.maxX >= 0 && both.maxY >= 0)

  assert.deepEqual(clampFlowPan({ x: 50, y: -500 }, 212, 200), { x: 0, y: -200 })
  assert.deepEqual(clampFlowPan({ x: -300, y: 20 }, 212, 200), { x: -212, y: 0 })
  assert.deepEqual(clampFlowPan({ x: -10, y: -10 }, 0, 0), { x: 0, y: 0 })
  assert.deepEqual(clampFlowPan({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, 212, 200), { x: 0, y: 0 })
  for (const pan of [
    { x: -50, y: -50 },
    { x: 100, y: -1000 },
    { x: -1000, y: 100 },
    { x: 0, y: 0 },
  ]) {
    const next = clampFlowPan(pan, 212, 200)
    assert.ok(next.x <= 0 && next.x >= -212)
    assert.ok(next.y <= 0 && next.y >= -200)
  }
})

test('R82-12 flowPanByKey：方向键 24px 单步、Home/r/R 复位、其它键 null', () => {
  assert.equal(FLOW_KEY_STEP, 24)
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'ArrowRight', 212, 200), { x: -124, y: -50 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'ArrowLeft', 212, 200), { x: -76, y: -50 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'ArrowDown', 212, 200), { x: -100, y: -74 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'ArrowUp', 212, 200), { x: -100, y: -26 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'Home', 212, 200), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'r', 212, 200), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -50 }, 'R', 212, 200), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: 0, y: -50 }, 'ArrowLeft', 212, 200), { x: 0, y: -50 })
  assert.deepEqual(flowPanByKey({ x: -212, y: -50 }, 'ArrowRight', 212, 200), { x: -212, y: -50 })
  assert.deepEqual(flowPanByKey({ x: -100, y: 0 }, 'ArrowUp', 212, 200), { x: -100, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -200 }, 'ArrowDown', 212, 200), { x: -100, y: -200 })
  assert.equal(flowPanByKey({ x: 0, y: 0 }, 'a', 212, 200), null)
  assert.equal(flowPanByKey({ x: 0, y: 0 }, 'Enter', 212, 200), null)
  assert.equal(flowPanByKey({ x: 0, y: 0 }, ' ', 212, 200), null)
  assert.deepEqual(flowPanByKey({ x: Number.NaN, y: Number.NaN }, 'ArrowRight', 212, 200), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: 0 }, 'ArrowUp', 212, 200), { x: -100, y: 0 })
  assert.deepEqual(clampFlowPan({ x: 0, y: 0 }, 212, 200), { x: 0, y: 0 })
})

/* ───────────────────────────── R82-13 渲染（最小 React shim） ───────────────────────────── */

const ARIA_LABEL = 'aria-label'

const react = require('react') as { createElement: unknown; Fragment: unknown }

function reactWithHooks(): Record<string, unknown> {
  return {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r82:',
    useRef: (value: unknown) => ({ current: value }),
    useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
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

function byAttr(nodes: HostNode[], attr: string): HostNode[] {
  return nodes.filter((n) => n.props[attr] !== undefined)
}

test('R82-13 渲染：角色流程 aria/空态/画布属性/视口尺寸/卡片单列/无旧文案', () => {
  // 空态
  const emptyNodes = renderFlow(flowOf([]))
  const emptySection = emptyNodes.find((n) => n.type === 'section')
  assert.ok(emptySection, '空态 section')
  assert.equal(emptySection.props[ARIA_LABEL], '角色流程')
  const emptyP = emptyNodes.find((n) => n.type === 'p')
  assert.ok(emptyP)
  assert.equal(textOf(emptyP.props.children), '计划里还没有任务，落盘后这里会按角色列出任务')
  assert.equal(byAttr(emptyNodes, 'data-flow-canvas').length, 0, '空态无 canvas')
  assert.equal(byAttr(emptyNodes, 'data-flow-toolbar').length, 0)

  // 非空（node 静态渲染：size=0，canPan=false）
  const flow = screenshotFlow()
  const nodes = renderFlow(flow)
  const section = nodes.find((n) => n.type === 'section')!
  assert.equal(section.props[ARIA_LABEL], '角色流程')
  const canvas = byAttr(nodes, 'data-flow-canvas')
  assert.equal(canvas.length, 1)
  const c = canvas[0]!
  assert.equal(c.props.role, 'group')
  assert.equal(c.props.tabIndex, -1)
  assert.equal(c.props['data-can-pan'], 'false')
  assert.equal(c.props['data-dragging'], 'false')
  assert.equal(c.props['data-resetting'], 'false')
  const label = String(c.props[ARIA_LABEL])
  assert.equal(
    label.includes('角色流程，共 2 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列'),
    true,
    `aria 基础段：${label}`,
  )
  assert.equal(label.includes('；实线箭头表示上游已完成，虚线表示上游未完成'), true)
  assert.equal(label.includes('；并排的多个角色列相互独立'), true)
  assert.equal(label.includes('可拖动平移'), false, 'canPan=false 时不带平移后缀')

  const viewport = byAttr(nodes, 'data-flow-viewport')[0]!
  const style = viewport.props.style as Record<string, unknown>
  assert.equal(style.width, 532)
  assert.equal(style.height, 292)
  assert.equal(byAttr(nodes, 'data-flow-toolbar').length, 0)
  assert.equal(byAttr(nodes, 'data-flow-reset').length, 0)

  const cardNodes = byAttr(nodes, 'data-flow-node')
  assert.equal(cardNodes.length, 4)
  const r1 = cardNodes.find((n) => n.props['data-flow-node'] === 'r1')!
  const m1 = cardNodes.find((n) => n.props['data-flow-node'] === 'm1')!
  const a1 = cardNodes.find((n) => n.props['data-flow-node'] === 'a1')!
  for (const card of [r1, m1, a1]) {
    assert.equal(card.props['data-flow-stage-index'], '0')
    assert.equal(card.props['data-flow-col'], '0')
    const st = card.props.style as Record<string, unknown>
    assert.equal(st.width, 240)
    assert.equal(st.height, 56)
  }
  assert.deepEqual([r1, m1, a1].map((n) => (n.props.style as Record<string, unknown>).top), [44, 128, 212])
  assert.equal((m1.props.style as Record<string, unknown>).left, 0)

  // 角色列头 aria
  const heads = byAttr(nodes, 'data-flow-stage-head')
  assert.equal(heads.length, 2)
  assert.equal(heads[0]!.props[ARIA_LABEL], '角色列 01：DevOps 工程师，共 3 个任务，全部完成')
  assert.equal(heads[1]!.props[ARIA_LABEL], '角色列 02：测试，共 1 个任务，全部完成')
  const legend = byAttr(nodes, 'data-legend-lanes')
  assert.equal(legend.length, 1)
  assert.equal(textOf(legend[0]!.props.children), '同角色的任务在同一列 = 按时间自上而下')
  const legendP = byAttr(nodes, 'data-flow-legend')[0]!
  assert.equal(legendP.props.title, '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成')

  // 旧 r81 文案清零
  const source = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const rendered = JSON.stringify(nodes.map((n) => n.props)) + textOf(section.props.children)
  for (const old of ['链路流程', '按链路列出任务', '链路 01', '并排的多条链路', '链路 {displayIndex}']) {
    assert.equal(source.includes(old), false, `FlowCanvas 源码不应含旧文案 ${old}`)
    assert.equal(rendered.includes(old), false, `渲染不应含旧文案 ${old}`)
  }
})

/* ───────────────────────────── R82-14/15 源码结构 ───────────────────────────── */

test('R82-14 FlowCanvas 源码：工具栏/aria/光标钩子/事件/纯函数调用', () => {
  const source = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const required = [
    'data-flow-toolbar',
    'data-flow-pan-hint',
    'data-flow-reset',
    '拖动平移',
    '复位视图',
    '角色流程',
    '角色列 ${stage.displayIndex}',
    '同角色的任务在同一列 = 按时间自上而下',
    'const canPan =',
    'canPan ? 0 : -1',
    '；可拖动平移，方向键移动，Home 键复位',
    'data-can-pan',
    'data-dragging',
    'data-resetting',
    'translate3d(',
    'onPointerDown',
    'onPointerMove',
    'onPointerUp',
    'onPointerCancel',
    'onLostPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
    'onClickCapture',
    'onDoubleClick',
    'onKeyDown',
    'flowDragMoved(',
    'clampFlowPan(',
    'flowPanByKey(',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'flowPanMaxOf(',
  ]
  for (const token of required) {
    assert.equal(source.includes(token), true, `FlowCanvas.tsx 应含 ${token}`)
  }
  assert.equal(source.includes('Math.hypot('), false, '不在组件内联 Math.hypot')
  assert.equal(/disabled=\{\s*!panned\s*\}/.test(source), true, '复位按钮 disabled={!panned}')
  for (const old of ['链路流程', '按链路列出任务', '链路 ${displayIndex}', '并排的多条链路']) {
    assert.equal(source.includes(old), false, `FlowCanvas.tsx 不应含旧文案 ${old}`)
  }
})

test('R82-15 点击不误触：suppress 仅在 moved 分支赋值、pointerdown 不 preventDefault、兜底 0ms 清除', () => {
  const source = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const suppressHits = source.split('\n').filter((line) => line.includes('suppressClickRef.current = true'))
  assert.equal(suppressHits.length, 1, 'suppressClickRef.current = true 只能出现一次')
  const moveCheck = source.indexOf('if (!drag.moved) return')
  assert.ok(moveCheck >= 0, '结束拖动应在 !moved 时提前 return')
  assert.ok(source.indexOf('suppressClickRef.current = true') > moveCheck, 'suppress 赋值在 moved 为真的分支内')
  assert.ok(/setTimeout\(\(\) => \{\s*suppressClickRef\.current = false/.test(source), 'setTimeout(0) 兜底清 suppress')
  assert.ok(source.includes('suppressClickRef.current = false'), '捕获消费后清 suppress')

  // pointerdown 处理器内不得有 preventDefault
  const start = source.indexOf('onPointerDown')
  assert.ok(start >= 0)
  const handlerStart = source.indexOf('const onPointerDown', 0) >= 0 ? source.indexOf('const onPointerDown', 0) : start
  const handlerEnd = source.indexOf('const onPointerMove', handlerStart)
  const downBody = source.slice(handlerStart, handlerEnd > handlerStart ? handlerEnd : handlerStart + 1200)
  assert.equal(downBody.includes('preventDefault'), false, 'pointerdown 不得 preventDefault')
  assert.equal(downBody.includes('setPointerCapture'), false, 'pointerdown 不立即捕获指针')

  assert.ok(source.includes('event.target !== event.currentTarget'), 'onKeyDown 仅画布自身聚焦时处理')
  assert.ok(source.includes("closest('[data-flow-node]')"), 'onDoubleClick 排除卡片')
})

/* ───────────────────────────── R82-16 样式守卫 ───────────────────────────── */

test('R82-16 styles.ts task-flow 段：固定视口/光标/工具栏/复位/过渡/reduced-motion/无 font-size', () => {
  const styles = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const start = styles.indexOf('/* ── 阶段流程画布')
  assert.ok(start >= 0)
  const end = styles.indexOf('/* ── 记忆列表', start)
  assert.ok(end > start)
  const block = styles.slice(start, end)

  assert.equal(block.includes('max-height: 480px'), true)
  assert.equal(block.includes('overflow: hidden'), true)
  assert.equal(block.includes('overflow-x: auto'), false, '不再原生横向滚动')
  assert.equal(block.includes('touch-action: none'), true)
  assert.equal(block.includes('user-select: none'), true)
  assert.equal(block.includes('[data-flow-canvas][data-can-pan="true"]'), true)
  assert.ok(/\[data-flow-canvas\]\[data-can-pan="true"\]\s*\{\s*cursor:\s*grab;/.test(block))
  assert.ok(/\[data-flow-canvas\]\[data-dragging="true"\]\s*\{\s*cursor:\s*grabbing;/.test(block))
  for (const token of [
    '[data-flow-toolbar]',
    '[data-flow-pan-hint]',
    '[data-flow-reset]',
    '[data-flow-reset]:hover:not(:disabled)',
    '[data-flow-reset]:focus-visible',
    '[data-flow-reset]:disabled',
    '[data-flow-canvas][data-resetting="true"] [data-flow-viewport]',
    'prefers-reduced-motion: reduce',
    'transition: transform 180ms ease',
    'transition: none',
  ]) {
    assert.equal(block.includes(token), true, `styles task-flow 段应含 ${token}`)
  }
  assert.equal(block.includes('font-size'), false, 'task-flow 段不得写 font-size')
  const fontLines = block.split('\n').filter((line) => /(^|[\s{;])font:/.test(line))
  assert.ok(fontLines.length > 0)
  for (const line of fontLines) {
    assert.match(line, /font:\s*var\(--dsw-font-[a-z0-9-]+/, `font 必须用宿主 token 简写：${line}`)
  }
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false, '不得出现 hex 颜色')
  assert.equal(/\brgba?\(/.test(block), false, '不得出现 rgb/rgba 颜色')

  // 新钩子在 FlowCanvas 源码中均有产出
  const view = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  for (const hook of [
    'data-flow-toolbar',
    'data-flow-pan-hint',
    'data-flow-reset',
    'data-can-pan',
    'data-dragging',
    'data-resetting',
  ]) {
    assert.equal(view.includes(hook), true, `FlowCanvas 应产出 ${hook}`)
  }
})

/* ───────────────────────────── R82-17 确定性与有限性 ───────────────────────────── */

test('R82-17 纯函数确定性、不读时钟/随机、非法宽度不产生 NaN/Infinity', () => {
  const source = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  const start = source.indexOf('export function flowLayoutOf')
  const end = source.indexOf('/* ───────────── 记忆行', start)
  const fnBody = source.slice(start, end > start ? end : start + 20000)
  assert.equal(fnBody.includes('Date.'), false)
  assert.equal(fnBody.includes('Math.random'), false)

  const flow = screenshotFlow()
  const a = flowLayoutOf(flow, 320)
  const b = flowLayoutOf(flow, 320)
  assert.deepEqual(a, b)
  assert.equal(JSON.stringify(flow), JSON.stringify(screenshotFlow()), '不修改入参')

  for (const w of [undefined, Number.NaN, -1, 0, 1e9] as unknown as number[]) {
    const layout = flowLayoutOf(flow, w)
    const values = [
      layout.width,
      layout.height,
      ...layout.nodes.flatMap((c) => [c.x, c.y, c.width, c.height]),
      ...layout.stages.flatMap((s) => [s.x, s.y, s.width, s.height]),
    ]
    for (const v of values) {
      assert.equal(Number.isFinite(v), true, `width=${String(w)} 产生非有限数 ${v}`)
    }
  }

  // 边顺序只影响 stageLinks 顺序，不影响角色列几何
  const baseFlow = screenshotFlow()
  const reversed = flowOf(baseFlow.nodes, baseFlow.edges.slice().reverse())
  const l1 = flowLayoutOf(baseFlow, 320)
  const l2 = flowLayoutOf(reversed, 320)
  assert.deepEqual(
    l1.stages.map((s) => s.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height])),
    l2.stages.map((s) => s.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height])),
  )
  assert.deepEqual(l2.stageLinks.map((l) => l.key), ['r1->u2', 'r1->a1'])

  // 同角色多根/分叉/diamond/环 finite
  const messy = flowLayoutOf(
    flowOf(
      [
        nodeOf('r1', { roleId: 'dev', startAt: 1000 }),
        nodeOf('r2', { roleId: 'dev', startAt: 2000 }),
        nodeOf('a', { roleId: 'qa', startAt: 1500 }),
        nodeOf('b', { roleId: 'pm', startAt: 2500 }),
        nodeOf('c', { roleId: 'qa', startAt: 3500 }),
      ],
      [edge('r1', 'a'), edge('r1', 'b'), edge('r2', 'b'), edge('a', 'c'), edge('b', 'c'), edge('c', 'r1')],
    ),
    900,
  )
  assert.equal(messy.nodes.length, 5)
  assert.equal(messy.stages.length, 3)
  for (const c of messy.nodes) {
    assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y))
  }
})
