/**
 * r75 · 竖向阶段流程布局（`flowLayoutOf` 纯逻辑）单测。
 *
 * 设计口径：docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md §2.1/§4/§5/§10.1。
 * 这里只验坐标公式与数据映射（不依赖 DOM）；渲染与样式由 r75 v3 的 FlowCanvas/styles 负责。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  FLOW_ARROW_SIZE,
  FLOW_BADGE_HEIGHT,
  FLOW_BADGE_MIN_WIDTH,
  FLOW_CARD_BAR_WIDTH,
  FLOW_CARD_GAP,
  FLOW_CARD_HEIGHT,
  FLOW_CARD_MIN_WIDTH,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
  FLOW_LANE_ROW_GAP,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  FLOW_STAGE_ICON_SIZE,
  flowEndOf,
  flowLayoutOf,
  flowNodeViewOf,
  flowStageIconOf,
  flowStartOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import type { FlowIconKind } from '../src/client/viewmodel.ts'
import type { DurationCell, FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
  title?: string
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const duration: DurationCell =
    opts.startAt === undefined
      ? { state: 'not-started', text: '未开始' }
      : {
          state: 'done',
          text: '已完成',
          startAt: opts.startAt,
          ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
          ...(opts.ms === undefined ? {} : { ms: opts.ms }),
        }
  return {
    id,
    title: opts.title ?? `任务${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

/** 按 counts 依次建阶段：第 i 个阶段 roleId=`r${i}`、同阶段卡同刻零时长（同波同块），阶段间 startAt=i*1000。 */
function flowWithCounts(counts: number[]): { flow: FlowView; ids: string[][] } {
  const nodes: FlowNodeView[] = []
  const ids: string[][] = []
  counts.forEach((count, stage) => {
    const stageIds: string[] = []
    for (let k = 0; k < count; k += 1) {
      const id = `s${stage}c${k}`
      stageIds.push(id)
      nodes.push(nodeOf(id, { roleId: `r${stage}`, startAt: stage * 1000 }))
    }
    ids.push(stageIds)
  })
  return { flow: flowOf(nodes), ids }
}

const FLOW_SOURCE = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')

/* ─────────────────────── 1. 分组 / 图标 ─────────────────────── */

test('r75/r81 泳道分组：无依赖边按角色分泳道（计划序首现）；同 roleId 合一条链、同名不同 roleId 分链、无角色单链', () => {
  const flow = flowOf([
    nodeOf('q1', { roleId: 'qa', roleName: 'QA', startAt: 1000, endAt: 9000 }),
    nodeOf('d1', { roleId: 'dev', roleName: '开发', startAt: 1000, endAt: 9000 }),
    nodeOf('q2', { roleId: 'qa', roleName: 'QA', startAt: 1000, endAt: 9000 }),
    nodeOf('d2', { roleId: 'dev', roleName: '前端', startAt: 1000, endAt: 9000 }),
    nodeOf('same1', { roleId: 'r1', roleName: '同名', startAt: 1000, endAt: 9000 }),
    nodeOf('same2', { roleId: 'r2', roleName: '同名', startAt: 1000, endAt: 9000 }),
    nodeOf('anon1', { startAt: 1000, endAt: 9000 }),
    nodeOf('anon2', { startAt: 1000, endAt: 9000 }),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:qa', 'lane:1:dev', 'lane:2:r1', 'lane:3:r2', `lane:4:${FLOW_ROLE_FALLBACK}`])
  assert.deepEqual(layout.stages.map((s) => s.name), ['QA', '开发 → 前端', '同名', '同名', FLOW_ROLE_FALLBACK])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 2, 1, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2, 3, 4])
  assert.deepEqual(layout.stages.map((s) => s.laneIndex), [0, 1, 2, 3, 4])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03', '04', '05'])
  assert.deepEqual(layout.stages.map((s) => s.roleId), ['qa', 'dev', 'r1', 'r2', undefined])
  // r81：泳道名 = 链内角色名去重序列（同 roleId 的 d1/d2 同链，名字不同 → 「开发 → 前端」）
  assert.equal(layout.stages[1]!.name, '开发 → 前端')
  assert.deepEqual(layout.stages[1]!.laneRoles, ['开发', '前端'])
  assert.deepEqual(layout.stages[1]!.nodes.map((c) => c.node.id), ['d1', 'd2'])
  // 无角色信息 → 单泳道兜底「角色未记录」，图标 generic
  assert.equal(layout.stages[4]!.icon, 'generic')
  assert.equal(layout.stages[4]!.roleId, undefined)
  // r81：同角色跨时间点（无依赖边）仍并入自己那条泳道、按时间排；不会按时间波拆成多条线。
  const scattered = flowLayoutOf(flowOf([
    nodeOf('q1', { roleId: 'qa', roleName: 'QA', startAt: 9000 }),
    nodeOf('d1', { roleId: 'dev', roleName: '开发', startAt: 1000 }),
    nodeOf('d2', { roleId: 'dev', roleName: '前端', startAt: 2000 }),
  ]), 296)
  assert.deepEqual(scattered.stages.map((s) => s.key), ['lane:0:qa', 'lane:1:dev'])
  assert.deepEqual(scattered.stages.map((s) => s.name), ['QA', '开发 → 前端'])
  assert.deepEqual(scattered.stages.map((s) => s.count), [1, 2])
  assert.deepEqual(scattered.stages[1]!.nodes.map((c) => c.node.id), ['d1', 'd2'], '同一泳道内按时间排序')
})

test('r75 分组：count/allDone 与状态一致；displayIndex 两位起、≥100 三位', () => {
  const mixed = flowOf([
    nodeOf('a', { roleId: 'done-stage', status: 'done', startAt: 1 }),
    nodeOf('b', { roleId: 'done-stage', status: 'done', startAt: 1 }),
    nodeOf('c', { roleId: 'mixed', status: 'running', startAt: 100 }),
    nodeOf('d', { roleId: 'mixed', status: 'done', startAt: 100 }),
    nodeOf('e', { roleId: 'cancelled', status: 'cancelled', startAt: 200 }),
    nodeOf('f', { roleId: 'cancelled', status: 'done', startAt: 200 }),
  ])
  const layout = flowLayoutOf(mixed, 296)
  assert.deepEqual(layout.stages.map((s) => [s.key, s.count, s.allDone]), [
    ['lane:0:done-stage', 2, true],
    ['lane:1:mixed', 2, false],
    ['lane:2:cancelled', 2, false],
  ])
  // 10 个阶段：01..10；100 个阶段：最后一个是 '100'
  const eleven = flowOf(Array.from({ length: 11 }, (_, i) => nodeOf(`n${i}`, { roleId: `z${i}`, startAt: i })))
  const elevenLayout = flowLayoutOf(eleven, 296)
  assert.deepEqual(elevenLayout.stages.map((s) => s.displayIndex), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'])
  const hundred = flowOf(Array.from({ length: 100 }, (_, i) => nodeOf(`n${i}`, { roleId: `z${i}`, startAt: i })))
  const hundredLayout = flowLayoutOf(hundred, 296)
  assert.equal(hundredLayout.stages.length, 100)
  assert.equal(hundredLayout.stages[99]!.displayIndex, '100')
})

test('r75 图标：roleId 查表六类 + 未知回退 generic；无 roleId 时用 stageKey 查表', () => {
  const cases: Array<[string, FlowIconKind]> = [
    ['prd-writing', 'doc'],
    ['pm', 'doc'],
    ['docs', 'doc'],
    ['ui-ux-design', 'design'],
    ['designer', 'design'],
    ['architecture', 'code'],
    ['architect', 'code'],
    ['implementation', 'code'],
    ['dev', 'code'],
    ['frontend', 'code'],
    ['frontend-ui', 'code'],
    ['backend', 'code'],
    ['backend-api', 'code'],
    ['data-modeling', 'code'],
    ['devops-release', 'code'],
    ['security-audit', 'code'],
    ['testing', 'check'],
    ['qa', 'check'],
    ['review', 'review'],
    ['reviewer', 'review'],
  ]
  for (const [roleId, expected] of cases) {
    assert.equal(flowStageIconOf(roleId, 'whatever'), expected, `roleId=${roleId}`)
  }
  assert.equal(flowStageIconOf('architect', 'qa'), 'code', 'roleId 命中时忽略 stageKey')
  assert.equal(flowStageIconOf('unknown-role', 'qa'), 'generic', '已给 roleId 时未命中不再看 stageKey')
  assert.equal(flowStageIconOf('  DEV  ', 'x'), 'code', 'roleId 大小写与空白归一')
  assert.equal(flowStageIconOf(undefined, 'prd-writing'), 'doc')
  assert.equal(flowStageIconOf(undefined, 'review'), 'review')
  assert.equal(flowStageIconOf(undefined, 'whatever'), 'generic')
  // 阶段上的 icon 即 flowStageIconOf(roleId, key)
  const layout = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'qa', startAt: 1 })]), 296)
  assert.equal(layout.stages[0]!.icon, 'check')
})

/* ─────────────────────── 2. 阶段内排序 ─────────────────────── */

test('r75 排序：已计时按 startAt 升序；同 start 按 endAt（含 start+ms 回退）；再按计划序；无时间靠后', () => {
  const flow = flowOf([
    nodeOf('untimed1', { roleId: 'dev' }),
    nodeOf('late', { roleId: 'dev', startAt: 1000, endAt: 9000 }),
    nodeOf('untimed2', { roleId: 'dev' }),
    nodeOf('early', { roleId: 'dev', startAt: 500, endAt: 9500 }),
    nodeOf('tie1', { roleId: 'dev', startAt: 1000, endAt: 2000, ms: 4000 }),
    nodeOf('tie2', { roleId: 'dev', startAt: 1000, endAt: 2000, ms: 4000 }),
    nodeOf('msFallback', { roleId: 'dev', startAt: 1000, ms: 500 }),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:dev'], '无依赖边 → 同角色同一条泳道')
  assert.deepEqual(
    layout.stages[0]!.nodes.map((c) => c.node.id),
    ['early', 'msFallback', 'tie1', 'tie2', 'late', 'untimed1', 'untimed2'],
    'startAt 升序 → 同 start 按 endAt（缺 endAt 用 start+ms）→ 同值按计划序；无时间按计划序排最后',
  )
  assert.deepEqual(
    layout.nodes.map((c) => c.node.id),
    ['early', 'msFallback', 'tie1', 'tie2', 'late', 'untimed1', 'untimed2'],
  )
  // 无时间节点的 startAt=null 不影响排序；未开始节点也能排进网格且坐标有限
  for (const c of layout.nodes) {
    assert.equal(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.width) && Number.isFinite(c.height), true)
  }
  // 部分无时间：仅一张有时间的阶段，有时间的在前
  const partial = flowLayoutOf(flowOf([
    nodeOf('noTime', { roleId: 'dev' }),
    nodeOf('timed', { roleId: 'dev', startAt: 10 }),
  ]), 296)
  assert.deepEqual(partial.stages.map((s) => s.key), ['lane:0:dev'])
  assert.deepEqual(partial.nodes.map((c) => c.node.id), ['timed', 'noTime'], '同泳道内：定时在前、无时间在后')
})

test('r75 空计划：不产出任何节点/阶段/连接线，宽高有限（height=0）', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
  const emptyAt240 = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 100)
  assert.deepEqual(emptyAt240, { width: 240, height: 0, nodes: [], stages: [], stageLinks: [] })
})

/* ─────────────────────── 3. 几何公式 ─────────────────────── */

test('r75 几何：W=240/296/509/510/760/1000 的 cols/cardW/坐标 round2 与列排布', () => {
  const { flow } = flowWithCounts([3])
  // [W, cols, cardW]：C=W-24；cols=max(1,floor((C+6)/246))；cardW=round2((C-(cols-1)*6)/cols)
  const table: Array<[number, number, number]> = [
    [240, 1, 216],
    [296, 1, 272],
    [509, 1, 485],
    [510, 2, 240],
    [760, 3, 241.33],
    [1000, 3, 321.33],
  ]
  for (const [width, cols, cardW] of table) {
    const layout = flowLayoutOf(flow, width)
    assert.equal(layout.width, width)
    const stage = layout.stages[0]!
    assert.deepEqual([stage.cols, stage.rows, stage.width, stage.height], [cols, Math.ceil(3 / cols), width - 24, 44 + Math.ceil(3 / cols) * 56 + (Math.ceil(3 / cols) - 1) * FLOW_LANE_ROW_GAP], `W=${width}`)
    assert.deepEqual(layout.nodes.map((c) => c.width), [cardW, cardW, cardW], `W=${width} cardW`)
    assert.equal(layout.height, stage.y + stage.height + FLOW_PADDING, `W=${width} 总高 = 末阶段底 + padding`)
    // row-major：row = k/cols, col = k%cols；x = 12 + col*(cardW+6)，y = 阶段 y + 44 + row*62
    for (let k = 0; k < 3; k += 1) {
      const c = layout.nodes[k]!
      assert.equal(c.row, Math.floor(k / cols))
      assert.equal(c.col, k % cols)
      assert.equal(c.x, Math.round((FLOW_PADDING + (k % cols) * (cardW + FLOW_CARD_GAP)) * 100) / 100)
      assert.equal(c.y, Math.round((stage.y + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + Math.floor(k / cols) * (FLOW_CARD_HEIGHT + FLOW_LANE_ROW_GAP)) * 100) / 100)
      assert.equal(c.height, FLOW_CARD_HEIGHT)
    }
    // 同阶段任意两张卡不重叠
    for (const a of layout.nodes) {
      for (const b of layout.nodes) {
        if (a === b) continue
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
        assert.equal(overlap, false, `W=${width}: ${a.node.id} 与 ${b.node.id} 重叠`)
      }
    }
  }
})

test('r75 几何（r81）：算例 [1,3,2]（3 条泳道/6 卡）与 [1,1,3,1,1]（5 条泳道/7 卡）@296 逐项对齐', () => {
  const a = flowWithCounts([1, 3, 2])
  const la = flowLayoutOf(a.flow, 296)
  // 3 条 240px 泳道并排：x = 12 + laneIndex*268，顶对齐 y=12；高 = 44 + rows*56 + (rows-1)*28。
  assert.deepEqual(
    la.stages.map((s) => [s.x, s.y, s.height, s.rows, s.width]),
    [[12, 12, 100, 1, 240], [280, 12, 268, 3, 240], [548, 12, 184, 2, 240]],
  )
  assert.equal(la.width, 24 + 3 * 240 + 2 * FLOW_LANE_GAP)
  assert.equal(la.height, 12 + 268 + 12)
  assert.deepEqual(la.nodes.map((c) => `${c.stageIndex}:${c.row}:${c.col}:${c.x}:${c.y}`), [
    '0:0:0:12:56',
    '1:0:0:280:56',
    '1:1:0:280:140',
    '1:2:0:280:224',
    '2:0:0:548:56',
    '2:1:0:548:140',
  ])
  assert.deepEqual(la.nodes.map((c) => c.node.id), a.ids.flat(), 'nodes 展平 = 泳道顺序 → 泳道内时间顺序')
  assert.deepEqual(la.stageLinks, [], '无依赖边不画连线')

  const b = flowWithCounts([1, 1, 3, 1, 1])
  const lb = flowLayoutOf(b.flow, 296)
  assert.equal(lb.width, 24 + 5 * 240 + 4 * FLOW_LANE_GAP)
  assert.deepEqual(lb.stages.map((s) => [s.y, s.height]), [[12, 100], [12, 100], [12, 268], [12, 100], [12, 100]])
  assert.equal(lb.height, 12 + 268 + 12)
  assert.equal(lb.stageLinks.length, 0)
  // 同泳道多卡（296 → 每泳道 240、单列）上下排列、间距 28
  const ys = lb.stages[2]!.nodes.map((c) => c.y)
  assert.deepEqual(ys, [56, 140, 224])
})

test('r75 几何：宽面板换行左对齐（W=510 双列 / W=760 三列），不溢出右缘', () => {
  const { flow } = flowWithCounts([5])
  const w510 = flowLayoutOf(flow, 510)
  assert.deepEqual([w510.stages[0]!.cols, w510.stages[0]!.rows, w510.stages[0]!.width, w510.stages[0]!.height], [2, 3, 486, 44 + 3 * 56 + 2 * FLOW_LANE_ROW_GAP])
  assert.deepEqual(w510.nodes.map((c) => [c.row, c.col, c.x]), [
    [0, 0, 12], [0, 1, 258], [1, 0, 12], [1, 1, 258], [2, 0, 12],
  ])
  assert.equal(w510.nodes.every((c) => c.x + c.width <= 498), true, '所有卡在阶段块内（x+w ≤ 12+486）')
  assert.equal(w510.stages[0]!.nodes.every((c) => c.stageKey === w510.stages[0]!.key), true)
  assert.equal(w510.nodes.every((c) => c.stageIndex === 0), true)
  assert.equal(w510.nodes.every((c) => c.stageKey === 'lane:0:r0'), true)

  const w760 = flowLayoutOf(flow, 760)
  assert.deepEqual([w760.stages[0]!.cols, w760.stages[0]!.rows, w760.stages[0]!.width, w760.stages[0]!.height], [3, 2, 736, 44 + 2 * 56 + 1 * FLOW_LANE_ROW_GAP])
  assert.deepEqual(w760.nodes.map((c) => [c.row, c.col, c.x]), [
    [0, 0, 12], [0, 1, 259.33], [0, 2, 506.66], [1, 0, 12], [1, 1, 259.33],
  ])
  assert.equal(w760.nodes.every((c) => c.x + c.width <= 748), true)
})

/* ─────────────────────── 4. 阶段间连接线 ─────────────────────── */

test('r75 连接线（r81）：无依赖边零连线；有边时每条依赖边一条连线、两卡上下相接、upstreamDone 取边字段', () => {
  const base = [
    nodeOf('a1', { roleId: 'a', startAt: 0, endAt: 10 }),
    nodeOf('a2', { roleId: 'a', startAt: 0, endAt: 10 }),
    nodeOf('b1', { roleId: 'b', status: 'done', startAt: 20, endAt: 30 }),
    nodeOf('b2', { roleId: 'b', status: 'running', startAt: 20, endAt: 30 }),
    nodeOf('c1', { roleId: 'c', startAt: 40, endAt: 50 }),
  ]
  // 无依赖边 → 按角色 3 条泳道、零连线。
  const noEdges = flowLayoutOf(flowOf(base), 296)
  assert.deepEqual(noEdges.stages.map((s) => s.key), ['lane:0:a', 'lane:1:b', 'lane:2:c'])
  assert.deepEqual(noEdges.stageLinks, [])

  // a1→b1、a2→b2、b1→c1：a 分叉成 a1/b1/c1 链与 a2/b2 链两条并行链，每条边一条同链竖线。
  const flow = flowOf(base, [
    { from: 'a1', to: 'b1', upstreamDone: true },
    { from: 'a2', to: 'b2', upstreamDone: false },
    { from: 'b1', to: 'c1', upstreamDone: true },
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => [s.key, s.name, s.count]), [
    ['lane:0:a', 'a → b → c', 3],
    ['lane:1:a', 'a → b', 2],
  ])
  // 2 条 240px 泳道 + 28 走廊 → 整图横滚；x=12 / 280，泳道内单列、行距 28。
  assert.equal(layout.width, 24 + 2 * 240 + FLOW_LANE_GAP)
  assert.deepEqual(layout.nodes.map((c) => [c.node.id, c.stageIndex, c.row, c.col, c.x, c.y]), [
    ['a1', 0, 0, 0, 12, 56],
    ['b1', 0, 1, 0, 12, 140],
    ['c1', 0, 2, 0, 12, 224],
    ['a2', 1, 0, 0, 280, 56],
    ['b2', 1, 1, 0, 280, 140],
  ])
  assert.deepEqual(layout.stageLinks, [
    { key: 'a1->b1', kind: 'same', fromTask: 'a1', toTask: 'b1', fromIndex: 0, toIndex: 0, d: 'M 132 112 L 132 140', upstreamDone: true },
    { key: 'a2->b2', kind: 'same', fromTask: 'a2', toTask: 'b2', fromIndex: 1, toIndex: 1, d: 'M 400 112 L 400 140', upstreamDone: false },
    { key: 'b1->c1', kind: 'same', fromTask: 'b1', toTask: 'c1', fromIndex: 0, toIndex: 0, d: 'M 132 196 L 132 224', upstreamDone: true },
  ])
  // 非整数中心：W=241 → 单泳道宽 217、cx=120.5
  const odd = flowLayoutOf(flowOf([
    nodeOf('x1', { roleId: 'x', startAt: 1 }),
    nodeOf('y1', { roleId: 'y', startAt: 2 }),
  ], [{ from: 'x1', to: 'y1', upstreamDone: true }]), 241)
  assert.equal(odd.stageLinks[0]!.d, 'M 120.5 112 L 120.5 140')
  // 无依赖边单节点 → 零连线
  const single = flowLayoutOf(flowOf([nodeOf('only', { roleId: 'solo', startAt: 1 })]), 296)
  assert.deepEqual(single.stageLinks, [])
})

/* ─────────────────────── 5. 依赖计数 ─────────────────────── */

test('r75 依赖：upstream 按边序、只计 upstreamDone=false 的待定数；自环/悬空/非相邻跨阶段不画线不改顺序', () => {
  const flow = flowOf(
    [
      nodeOf('n1', { roleId: 'dev', startAt: 0, endAt: 10 }),
      nodeOf('n2', { roleId: 'qa', startAt: 20, endAt: 30 }),
      nodeOf('n3', { roleId: 'qa', startAt: 20, endAt: 30 }),
      nodeOf('n4', { roleId: 'dev', startAt: 0, endAt: 10 }),
    ],
    [
      { from: 'n1', to: 'n3', upstreamDone: false },
      { from: 'n2', to: 'n3', upstreamDone: true },
      { from: 'n1', to: 'n4', upstreamDone: false },
      { from: 'n1', to: 'n1', upstreamDone: false },
      { from: 'ghost', to: 'n3', upstreamDone: false },
      { from: 'n1', to: 'ghost2', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 296)
  // r81：有依赖边时按链路分配：n1 分叉给 n3、n4 → n3 与 n4 各自成链；n2 无父另起一链。
  assert.deepEqual(layout.stages.map((s) => [s.key, s.nodes.map((c) => c.node.id)]), [
    ['lane:0:dev', ['n1']],
    ['lane:1:dev', ['n4']],
    ['lane:2:qa', ['n2']],
    ['lane:3:qa', ['n3']],
  ])
  // 每条有效依赖边一条连线（n1→n3、n2→n3、n1→n4），全部跨链；自环/悬空边不画。
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex, l.upstreamDone]), [
    ['n1->n3', 'cross', 0, 3, false],
    ['n2->n3', 'cross', 2, 3, true],
    ['n1->n4', 'cross', 0, 1, false],
  ])
  const byId = new Map(layout.nodes.map((c) => [c.node.id, c]))
  assert.deepEqual([byId.get('n1')!.upstream, byId.get('n1')!.upstreamPending], [[], 0])
  assert.deepEqual([byId.get('n2')!.upstream, byId.get('n2')!.upstreamPending], [[], 0])
  assert.deepEqual([byId.get('n3')!.upstream, byId.get('n3')!.upstreamPending], [['n1', 'n2'], 1], '边序保持；已完成的 n2 不计数；自环/悬空源不计')
  assert.deepEqual([byId.get('n4')!.upstream, byId.get('n4')!.upstreamPending], [['n1'], 1])
  // 反向依赖（后阶段 → 前阶段）也不改顺序
  const reversed = flowLayoutOf(
    flowOf(
      [nodeOf('early', { roleId: 'qa', startAt: 0, endAt: 10 }), nodeOf('late', { roleId: 'dev', startAt: 20, endAt: 30 })],
      [{ from: 'late', to: 'early', upstreamDone: false }],
    ),
    296,
  )
  assert.deepEqual(reversed.stages.map((s) => s.key), ['lane:0:qa', 'lane:1:dev'])
  assert.deepEqual(reversed.nodes.find((c) => c.node.id === 'early')!.upstream, ['late'])
})

/* ─────────────────────── 6. 确定性 / 纯函数 ─────────────────────── */

test('r75 确定性：同输入两次结果 deepEqual；不修改输入数组与节点对象', () => {
  const { flow } = flowWithCounts([1, 3, 2])
  flow.edges.push({ from: 's1c0', to: 's2c0', upstreamDone: false })
  const snapshot = structuredClone(flow)
  const first = flowLayoutOf(flow, 1400)
  const second = flowLayoutOf(flow, 1400)
  assert.deepEqual(first, second)
  assert.deepEqual(flow, snapshot, '布局后输入 FlowView 与调用前完全一致')
  // 同一输入的不同宽度互不污染
  const narrow = flowLayoutOf(flow, 296)
  assert.deepEqual(flow, snapshot)
  assert.notDeepEqual(narrow.stages[0]!.nodes.map((c) => c.width), first.stages[0]!.nodes.map((c) => c.width))
  // 不共享可变数组：改结果不影响输入
  first.nodes[0]!.upstream.push('mutated')
  assert.deepEqual(flow, snapshot)
})

/* ─────────────────────── 7. statusIcon ─────────────────────── */

test('r75 statusIcon：每张卡与 statusBadge(node.status).icon 一致，done 为 ✓', () => {
  const statuses: TaskStatus[] = ['pending', 'running', 'done', 'failed', 'cancelled']
  const flow = flowOf(statuses.map((status, i) => nodeOf(`n${i}`, { roleId: 'dev', status, startAt: i })))
  const layout = flowLayoutOf(flow, 296)
  for (const card of layout.nodes) {
    assert.equal(card.cell.statusIcon, statusBadge(card.node.status).icon, card.node.id)
  }
  assert.equal(layout.nodes.find((c) => c.node.id === 'n2')!.cell.statusIcon, '✓')
  assert.equal(flowNodeViewOf(nodeOf('x', { status: 'done' })).statusIcon, '✓')
  assert.equal(flowNodeViewOf(nodeOf('y', { status: 'running' })).statusIcon, statusBadge('running').icon)
})

/* ─────────────────────── 8. 宽度归一化 ─────────────────────── */

test('r75 宽度：非有限/过小宽度一律按 240 布局；小数向下取整', () => {
  const { flow } = flowWithCounts([2])
  const baseline = flowLayoutOf(flow, 240)
  assert.equal(baseline.width, 240)
  assert.deepEqual(flowLayoutOf(flow, Number.NaN), baseline)
  assert.deepEqual(flowLayoutOf(flow, undefined as unknown as number), baseline)
  assert.deepEqual(flowLayoutOf(flow, Number.POSITIVE_INFINITY), baseline)
  assert.deepEqual(flowLayoutOf(flow, Number.NEGATIVE_INFINITY), baseline)
  assert.deepEqual(flowLayoutOf(flow, 0), baseline)
  assert.deepEqual(flowLayoutOf(flow, -50), baseline)
  assert.deepEqual(flowLayoutOf(flow, 239.9), baseline)
  // 小数：floor 后按整宽算（296.9 → 296）
  assert.deepEqual(flowLayoutOf(flow, 296.9), flowLayoutOf(flow, 296))
  assert.equal(flowLayoutOf(flow, 296.9).width, 296)
})

/* ─────────────────────── 9. 常量与旧导出清理 ─────────────────────── */

test('r75 常量取值按设计 §2.1 固定；旧时间轴/泳道/backlog 符号已从 viewmodel 源码移除', () => {
  assert.equal(FLOW_PADDING, 12)
  assert.equal(FLOW_MIN_WIDTH, 240)
  assert.equal(FLOW_CARD_MIN_WIDTH, 240)
  assert.equal(FLOW_CARD_GAP, 6)
  assert.equal(FLOW_CARD_HEIGHT, 56)
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 36)
  assert.equal(FLOW_STAGE_HEAD_GAP, 8)
  assert.equal(FLOW_LANE_MIN_WIDTH, 240)
  assert.equal(FLOW_LANE_GAP, 28)
  assert.equal(FLOW_LANE_ROW_GAP, 28)
  assert.equal(FLOW_ARROW_SIZE, 8)
  assert.equal(FLOW_BADGE_MIN_WIDTH, 26)
  assert.equal(FLOW_BADGE_HEIGHT, 18)
  assert.equal(FLOW_STAGE_ICON_SIZE, 16)
  assert.equal(FLOW_CARD_BAR_WIDTH, 3)
  assert.equal(FLOW_ROLE_FALLBACK, '角色未记录')

  const removed = [
    'flowXOfTime',
    'FLOW_GAP_WIDTH',
    'FLOW_TICK_STEPS_MS',
    'FLOW_LANE_HEAD_WIDTH',
    'FlowLaneView',
    'FlowBacklogView',
    'FlowTickView',
    'FlowTimeSegment',
    'FlowLayoutNode',
    'FlowLayoutEdge',
    'FlowPlacement',
    'flowTickPlan',
    'flowTickRange',
    'orthoEdgePath',
    'flowEdgePointsOf',
    'flowGapDurationLabel',
  ]
  for (const symbol of removed) {
    assert.equal(FLOW_SOURCE.includes(symbol), false, `旧符号仍在 viewmodel.ts：${symbol}`)
  }
})

/* ─────────────────────── 10. 保留的辅助函数 ─────────────────────── */

test('r75 保留 flowStartOf/flowEndOf：startAt 有限数字才算开始；endAt 早于开始/缺失回退 start+ms 且不早于开始', () => {
  assert.equal(flowStartOf(nodeOf('none')), null)
  assert.equal(flowStartOf(nodeOf('zero', { startAt: 0 })), 0, '0 合法')
  assert.equal(flowStartOf(nodeOf('nan', { startAt: Number.NaN })), null)
  const at = (startAt: number, endAt?: number, ms?: number): FlowNodeView => nodeOf('x', { startAt, endAt, ms })
  assert.equal(flowEndOf(at(1000, 5000), 1000), 5000)
  assert.equal(flowEndOf(at(1000, undefined, 500), 1000), 1500, '无 endAt → start+ms')
  assert.equal(flowEndOf(at(1000, 800, 700), 1000), 1700, 'endAt 早于 start → start+ms')
  assert.equal(flowEndOf(at(1000, undefined, undefined), 1000), 1000, '都缺失 → 不早于 start')
  assert.equal(flowEndOf(at(1000, 500, 0), 1000), 1000)
  assert.equal(flowEndOf(at(1000, 1000, 999), 1000), 1000)
})
