/**
 * r84 · QA 独立验收：依赖层级流程图（依赖层级分行 + 层内角色容器 + 容器级箭头 + r82 平移保留）。
 *
 * 口径：docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md §11 D（1–10）。
 * 独立夹具 `r84q-*`：不 import 实现方测试工具（test/flow-r84-kit.ts / r84-flow-dag-*.test.ts），
 * 只 import 产品源码（viewmodel 纯函数 + FlowCanvas 组件在自建最小 React/Fake DOM 运行时里真调 handler）。
 * 覆盖：QA-R84-01..16 纯布局/纯函数；QA-R84-17..24 渲染/交互/样式/旧文案。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_CONTAINER_TWO_COL_MIN,
  FLOW_KEY_STEP,
  clampFlowPan,
  flowDragMoved,
  flowLayoutOf,
  flowPanByKey,
  flowPanMaxOf,
  flowRevealPan,
} from '../src/client/viewmodel.ts'
import type { FlowLayout } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, MemberView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/* ───────────────────────────── 夹具与辅助 ───────────────────────────── */

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const duration: FlowNodeView['duration'] =
    opts.startAt === undefined
      ? { state: 'not-started', text: '—' }
      : {
          state: 'done',
          text: '1 分钟',
          startAt: opts.startAt,
          ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
          ...(opts.ms === undefined ? {} : { ms: opts.ms }),
        }
  return {
    id,
    title: `任务 ${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration,
  }
}

/** 构造一条边；`upstreamDone` 省略 = 旧快照缺省（按已完成）。 */
function edgeOf(from: string, to: string, upstreamDone?: boolean): FlowEdgeView {
  return (upstreamDone === undefined ? { from, to } : { from, to, upstreamDone }) as unknown as FlowEdgeView
}

function flowOf(nodes: FlowNodeView[], edges?: FlowEdgeView[]): FlowView {
  return { nodes, edges: edges as FlowEdgeView[], columns: 1, rows: 1 }
}

function near(actual: number, expected: number, label: string): void {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= 0.011,
    `${label}: 期望 ${expected}，实际 ${actual}`,
  )
}

type Stage = FlowLayout['stages'][number]
type Card = FlowLayout['nodes'][number]
type Link = FlowLayout['stageLinks'][number]
type Level = FlowLayout['levels'][number]

function stageRow(s: Stage): Record<string, unknown> {
  return {
    index: s.index,
    key: s.key,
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
    mainKey: s.mainKey,
    allDone: s.allDone,
  }
}

function cardRow(c: Card): Record<string, unknown> {
  return {
    id: c.node.id,
    stageKey: c.stageKey,
    stageIndex: c.stageIndex,
    row: c.row,
    col: c.col,
    x: c.x,
    y: c.y,
    width: c.width,
    height: c.height,
  }
}

function linkRow(k: Link): Record<string, unknown> {
  return {
    key: k.key,
    kind: k.kind,
    fromStage: k.fromStage,
    toStage: k.toStage,
    fromIndex: k.fromIndex,
    toIndex: k.toIndex,
    fromLevel: k.fromLevel,
    toLevel: k.toLevel,
    fromCol: k.fromCol,
    toCol: k.toCol,
    fromTask: k.fromTask,
    toTask: k.toTask,
    edges: k.edges,
    d: k.d,
    upstreamDone: k.upstreamDone,
  }
}

function levelRow(v: Level): Record<string, unknown> {
  return { level: v.level, y: v.y, height: v.height, containerCount: v.containerCount, count: v.count }
}

/** 黄金夹具 F：14 任务 / 5 角色 / 10 条相邻层任务边 → 3 层 / 7 容器 / 5 条容器级箭头。 */
function fixtureF(extra: FlowEdgeView[] = []): FlowView {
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
    edgeOf('T1', 'T6'),
    edgeOf('T2', 'T7'),
    edgeOf('T3', 'T8'),
    edgeOf('T4', 'T8'),
    edgeOf('T6', 'T9'),
    edgeOf('T7', 'T10'),
    edgeOf('T8', 'T11'),
    edgeOf('T8', 'T12'),
    edgeOf('T8', 'T13'),
    edgeOf('T8', 'T14'),
    ...extra,
  ]
  return flowOf(nodes, edges)
}

/** K 个根角色（r0..r{k-1}），每角色 perRoot 个无依赖任务 → K 个容器占满列 0..K-1。 */
function rootsFlow(k: number, perRoot = 1): FlowView {
  const nodes: FlowNodeView[] = []
  for (let r = 0; r < k; r += 1) {
    for (let i = 0; i < perRoot; i += 1) {
      nodes.push(nodeOf(`r${r}-${i}`, { roleId: `role${r}`, roleName: `角色${r}` }))
    }
  }
  return flowOf(nodes, [])
}

/** 从 path d 抽折线采样点（支持 M x y / L x y / V y / H x，绝对坐标）。 */
function samplePath(d: string): { x: number; y: number }[] {
  const tokens = d.trim().split(/\s+/)
  const pts: { x: number; y: number }[] = []
  let i = 0
  let x = 0
  let y = 0
  let prev: { x: number; y: number } | null = null
  const push = (nx: number, ny: number): void => {
    if (prev !== null) {
      for (let t = 0.05; t < 1; t += 0.05) {
        pts.push({ x: prev.x + (nx - prev.x) * t, y: prev.y + (ny - prev.y) * t })
      }
    }
    x = nx
    y = ny
    prev = { x, y }
  }
  while (i < tokens.length) {
    const cmd = tokens[i++]!
    if (cmd === 'M' || cmd === 'L') {
      const nx = Number(tokens[i++]!)
      const ny = Number(tokens[i++]!)
      if (cmd === 'M') {
        x = nx
        y = ny
        prev = { x, y }
      } else push(nx, ny)
    } else if (cmd === 'V') {
      push(x, Number(tokens[i++]!))
    } else if (cmd === 'H') {
      push(Number(tokens[i++]!), y)
    } else {
      throw new Error(`未知 path 命令 "${cmd}" in ${d}`)
    }
  }
  return pts
}

/* ───────────────────────────── 1. 黄金夹具 F ───────────────────────────── */

test('QA-R84-01 黄金夹具 F @1600：容器/层/卡片/箭头全几何与设计 §4.5 逐值一致', () => {
  const L = flowLayoutOf(fixtureF(), 1600)
  assert.equal(L.width, 1600)
  assert.equal(L.height, 624)
  assert.deepEqual(L.levels.map(levelRow), [
    { level: 0, y: 12, height: 240, containerCount: 2, count: 5 },
    { level: 1, y: 280, height: 152, containerCount: 2, count: 3 },
    { level: 2, y: 460, height: 152, containerCount: 3, count: 6 },
  ])
  assert.deepEqual(
    L.levels.map((l) => l.key),
    ['tier:0', 'tier:1', 'tier:2'],
  )
  assert.deepEqual(L.stages.map(stageRow), [
    { index: 0, key: 'stage:0:0:a', level: 0, col: 0, x: 12, y: 38, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色1', mainKey: null, allDone: true },
    { index: 1, key: 'stage:0:1:b', level: 0, col: 1, x: 546.67, y: 38, width: 506.67, height: 214, cols: 2, rows: 2, count: 3, name: '角色2', mainKey: null, allDone: true },
    { index: 2, key: 'stage:1:0:c', level: 1, col: 0, x: 12, y: 306, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色3', mainKey: 'stage:0:0:a', allDone: true },
    { index: 3, key: 'stage:1:1:c', level: 1, col: 1, x: 546.67, y: 306, width: 506.67, height: 126, cols: 1, rows: 1, count: 1, name: '角色3', mainKey: 'stage:0:1:b', allDone: true },
    { index: 4, key: 'stage:2:0:a', level: 2, col: 0, x: 12, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色1', mainKey: 'stage:1:0:c', allDone: true },
    { index: 5, key: 'stage:2:1:d', level: 2, col: 1, x: 546.67, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色4', mainKey: 'stage:1:1:c', allDone: true },
    { index: 6, key: 'stage:2:2:e', level: 2, col: 2, x: 1081.33, y: 486, width: 506.67, height: 126, cols: 2, rows: 1, count: 2, name: '角色5', mainKey: 'stage:1:1:c', allDone: true },
  ])

  // 同层同角色被不同主父拆成两个容器：角色3 ×2（index 2 / 3），不合并
  const role3 = L.stages.filter((s) => s.roleKey === 'c')
  assert.equal(role3.length, 2)
  assert.deepEqual(
    role3.map((s) => [s.level, s.col, s.count, s.mainKey]),
    [
      [1, 0, 2, 'stage:0:0:a'],
      [1, 1, 1, 'stage:0:1:b'],
    ],
  )
  // 同容器多卡 2 列 row-major：角色2 三卡 T5 落下一行第 1 列
  const stage1 = L.stages[1]!
  assert.deepEqual(
    stage1.nodes.map((c) => [c.node.id, c.row, c.col]),
    [
      ['T3', 0, 0],
      ['T4', 0, 1],
      ['T5', 1, 0],
    ],
  )
  // 根/子列对齐与向右溢出：角色5 占列 2
  assert.equal(L.stages[6]!.col, 2)

  assert.deepEqual(L.nodes.map(cardRow), [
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
  ])

  assert.deepEqual(L.stageLinks.map(linkRow), [
    { key: 'stage:0:0:a->stage:1:0:c', kind: 'straight', fromStage: 'stage:0:0:a', toStage: 'stage:1:0:c', fromIndex: 0, toIndex: 2, fromLevel: 0, toLevel: 1, fromCol: 0, toCol: 0, fromTask: 'T1', toTask: 'T6', edges: ['T1->T6', 'T2->T7'], d: 'M 265.34 164 L 265.34 306', upstreamDone: true },
    { key: 'stage:0:1:b->stage:1:1:c', kind: 'straight', fromStage: 'stage:0:1:b', toStage: 'stage:1:1:c', fromIndex: 1, toIndex: 3, fromLevel: 0, toLevel: 1, fromCol: 1, toCol: 1, fromTask: 'T3', toTask: 'T8', edges: ['T3->T8', 'T4->T8'], d: 'M 800.01 252 L 800.01 306', upstreamDone: true },
    { key: 'stage:1:0:c->stage:2:0:a', kind: 'straight', fromStage: 'stage:1:0:c', toStage: 'stage:2:0:a', fromIndex: 2, toIndex: 4, fromLevel: 1, toLevel: 2, fromCol: 0, toCol: 0, fromTask: 'T6', toTask: 'T9', edges: ['T6->T9', 'T7->T10'], d: 'M 265.34 432 L 265.34 486', upstreamDone: true },
    { key: 'stage:1:1:c->stage:2:1:d', kind: 'straight', fromStage: 'stage:1:1:c', toStage: 'stage:2:1:d', fromIndex: 3, toIndex: 5, fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 1, fromTask: 'T8', toTask: 'T11', edges: ['T8->T11', 'T8->T12'], d: 'M 800.01 432 L 800.01 486', upstreamDone: true },
    { key: 'stage:1:1:c->stage:2:2:e', kind: 'down', fromStage: 'stage:1:1:c', toStage: 'stage:2:2:e', fromIndex: 3, toIndex: 6, fromLevel: 1, toLevel: 2, fromCol: 1, toCol: 2, fromTask: 'T8', toTask: 'T13', edges: ['T8->T13', 'T8->T14'], d: 'M 800.01 432 V 446 H 1334.67 V 486', upstreamDone: true },
  ])
  // 10 条任务边 → 5 条容器级箭头；无一条画在容器内部
  assert.equal(L.stageLinks.length, 5)
  assert.equal(L.stageLinks.reduce((n, k) => n + k.edges.length, 0), 10)
})

test('QA-R84-02 黄金夹具 F @320：溢出分档、单列 cardW=240、层行/总高与路径字面值', () => {
  const L = flowLayoutOf(fixtureF(), 320)
  assert.equal(L.width, 854)
  assert.equal(L.height, 888)
  assert.deepEqual(L.levels.map(levelRow), [
    { level: 0, y: 12, height: 328, containerCount: 2, count: 5 },
    { level: 1, y: 368, height: 240, containerCount: 2, count: 3 },
    { level: 2, y: 636, height: 240, containerCount: 3, count: 6 },
  ])
  assert.deepEqual(
    L.stages.map((s) => ({ key: s.key, x: s.x, y: s.y, width: s.width, height: s.height, cols: s.cols, rows: s.rows, count: s.count })),
    [
      { key: 'stage:0:0:a', x: 12, y: 38, width: 258, height: 214, cols: 1, rows: 2, count: 2 },
      { key: 'stage:0:1:b', x: 298, y: 38, width: 258, height: 302, cols: 1, rows: 3, count: 3 },
      { key: 'stage:1:0:c', x: 12, y: 394, width: 258, height: 214, cols: 1, rows: 2, count: 2 },
      { key: 'stage:1:1:c', x: 298, y: 394, width: 258, height: 126, cols: 1, rows: 1, count: 1 },
      { key: 'stage:2:0:a', x: 12, y: 662, width: 258, height: 214, cols: 1, rows: 2, count: 2 },
      { key: 'stage:2:1:d', x: 298, y: 662, width: 258, height: 214, cols: 1, rows: 2, count: 2 },
      { key: 'stage:2:2:e', x: 584, y: 662, width: 258, height: 214, cols: 1, rows: 2, count: 2 },
    ],
  )
  assert.deepEqual(
    L.nodes.map((c) => ({ id: c.node.id, x: c.x, y: c.y, width: c.width, row: c.row })),
    [
      { id: 'T1', x: 21, y: 79, width: 240, row: 0 },
      { id: 'T2', x: 21, y: 167, width: 240, row: 1 },
      { id: 'T3', x: 307, y: 79, width: 240, row: 0 },
      { id: 'T4', x: 307, y: 167, width: 240, row: 1 },
      { id: 'T5', x: 307, y: 255, width: 240, row: 2 },
      { id: 'T6', x: 21, y: 435, width: 240, row: 0 },
      { id: 'T7', x: 21, y: 523, width: 240, row: 1 },
      { id: 'T8', x: 307, y: 435, width: 240, row: 0 },
      { id: 'T9', x: 21, y: 703, width: 240, row: 0 },
      { id: 'T10', x: 21, y: 791, width: 240, row: 1 },
      { id: 'T11', x: 307, y: 703, width: 240, row: 0 },
      { id: 'T12', x: 307, y: 791, width: 240, row: 1 },
      { id: 'T13', x: 593, y: 703, width: 240, row: 0 },
      { id: 'T14', x: 593, y: 791, width: 240, row: 1 },
    ],
  )
  assert.deepEqual(
    L.stageLinks.map((k) => k.d),
    [
      'M 141 252 L 141 394',
      'M 427 340 L 427 394',
      'M 141 608 L 141 662',
      'M 427 520 L 427 662',
      'M 427 520 V 622 H 713 V 662',
    ],
  )
  // 每张卡都在自己容器内（边框 1 + 内边距 8）
  for (const stage of L.stages) {
    for (const card of stage.nodes) {
      assert.ok(card.x >= stage.x + 9 - 0.01, `${card.node.id} 左越界`)
      assert.ok(card.x + card.width <= stage.x + stage.width - 9 + 0.01, `${card.node.id} 右越界`)
      assert.ok(card.y >= stage.y + 41 - 0.01, `${card.node.id} 上越界`)
      assert.ok(card.y + card.height <= stage.y + stage.height - 8 + 0.01, `${card.node.id} 下越界`)
    }
  }
})

/* ───────────────────────────── 2. 宽度分档与溢出 ───────────────────────────── */

test('QA-R84-03 宽度分档/溢出：K=1..4 阈值、NaN/过小回退 240、容器右缘不超 width-12', () => {
  // 常量锚定设计 §4.1
  assert.equal(FLOW_CONTAINER_MIN_WIDTH, 258)
  assert.equal(FLOW_CONTAINER_TWO_COL_MIN, 504)

  const check = (
    k: number,
    width: number,
    expectedWidth: number,
    expectedColW: number,
  ): FlowLayout => {
    const L = flowLayoutOf(rootsFlow(k), width)
    assert.equal(L.width, expectedWidth, `K=${k} W=${width} layout.width`)
    assert.equal(L.stages.length, k, `K=${k} 容器数`)
    L.stages.forEach((s, j) => {
      assert.equal(s.col, j, `K=${k} W=${width} col #${j}`)
      near(s.width, expectedColW, `K=${k} W=${width} stage[${j}].width`)
      near(s.x, 12 + j * (expectedColW + 28), `K=${k} W=${width} stage[${j}].x`)
      assert.ok(s.x + s.width <= L.width - 12 + 0.011, `K=${k} W=${width} stage[${j}] 超右缘`)
    })
    return L
  }

  // K=1：W=240/281 溢出 → 282；W=282 恰好；W=320 撑满
  check(1, 240, 282, 258)
  check(1, 281, 282, 258)
  check(1, 282, 282, 258)
  check(1, 320, 320, 296)
  // W 非有限或过小 → 240
  assert.equal(flowLayoutOf(rootsFlow(1), Number.NaN).width, 282)
  assert.equal(flowLayoutOf(rootsFlow(1), 0).width, 282)
  assert.equal(flowLayoutOf(rootsFlow(1), Number.POSITIVE_INFINITY).width, 282)

  // K=2：minTotal=544 → W=568 放得下；W=567 溢出撑到 568
  check(2, 567, 568, 258)
  check(2, 568, 568, 258)
  // W=1100 → C=1076 → colW=(1076-28)/2=524
  const fit2 = check(2, 1100, 1100, 524)
  near(fit2.stages[1]!.x, 12 + 524 + 28, 'K=2 W=1100 stage[1].x')
  // K=3：minTotal=830 → W=854 放得下；W=853 溢出撑到 854
  check(3, 853, 854, 258)
  check(3, 854, 854, 258)
  // K=4：minTotal=1116 → W=1140 放得下；W=1139 溢出撑到 1140
  check(4, 1139, 1140, 258)
  check(4, 1140, 1140, 258)

  // 放得下且 colW≥504（W=1100,K=2 → colW=524）：每角色 2 任务 → 2 列、cardW=250
  const wide = flowLayoutOf(rootsFlow(2, 2), 1100)
  const s0 = wide.stages[0]!
  assert.equal(s0.cols, 2)
  assert.equal(s0.rows, 1)
  assert.equal(s0.width, 524)
  assert.equal(s0.height, 126)
  assert.equal(s0.nodes[0]!.width, 250)
  assert.deepEqual(
    s0.nodes.map((c) => [c.x, c.y]),
    [
      [21, 79],
      [277, 79],
    ],
  )
})

/* ───────────────────────────── 3. 分层与主父 ───────────────────────────── */

test('QA-R84-04 最长路分层（shortcut 抬层）与菱形主父按 (col, orderKey, key) 取最小', () => {
  // A→B→C 且 A→C：C 的最长路 = 2（不是最短路 1）
  const chain = flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' })],
      [edgeOf('A', 'B'), edgeOf('B', 'C'), edgeOf('A', 'C')],
    ),
    800,
  )
  assert.deepEqual(
    chain.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width, s.height]),
    [
      ['stage:0:0:a', 0, 0, 12, 38, 776, 126],
      ['stage:1:0:b', 1, 0, 12, 218, 776, 126],
      ['stage:2:0:c', 2, 0, 12, 398, 776, 126],
    ],
  )
  // 越层边 A→C 不画箭头（只连相邻层），C 仍按最长路在第 2 层，依赖写进卡片
  assert.deepEqual(
    chain.stageLinks.map((k) => [k.key, k.kind, k.edges, k.d]),
    [
      ['stage:0:0:a->stage:1:0:b', 'straight', ['A->B'], 'M 400 164 L 400 218'],
      ['stage:1:0:b->stage:2:0:c', 'straight', ['B->C'], 'M 400 344 L 400 398'],
    ],
  )
  assert.equal(chain.width, 800)
  assert.equal(chain.height, 536)
  const chainC = chain.nodes.find((c) => c.node.id === 'C')!
  assert.deepEqual(chainC.upstream, ['B', 'A'])
  assert.deepEqual(chainC.dependencyText, '依赖 B、A')
  assert.equal(
    chain.stageLinks.every((k) => (k.kind === 'straight' || k.kind === 'down') && k.toLevel === k.fromLevel + 1),
    true,
    'r86：跨层/同层不画线，只有相邻层 straight/down',
  )

  // 菱形 A→{B,C}→D：B 列 0、C 列 1；D 主父取 col 最小者 B（不是 C）
  const diamond = flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' }), nodeOf('D', { roleId: 'd' })],
      [edgeOf('A', 'B'), edgeOf('A', 'C'), edgeOf('B', 'D'), edgeOf('C', 'D')],
    ),
    1600,
  )
  assert.deepEqual(
    diamond.stages.map((s) => [s.key, s.level, s.col, s.mainKey, s.count]),
    [
      ['stage:0:0:a', 0, 0, null, 1],
      ['stage:1:0:b', 1, 0, 'stage:0:0:a', 1],
      ['stage:1:1:c', 1, 1, 'stage:0:0:a', 1],
      ['stage:2:0:d', 2, 0, 'stage:1:0:b', 1],
    ],
  )
  const c = diamond.stages[2]!
  const d = diamond.stages[3]!
  assert.ok(c.x > diamond.stages[1]!.x, 'C 应在 B 右侧列')
  assert.equal(d.x, diamond.stages[1]!.x, 'D 应对齐主父 B 的列（不是 C）')
  assert.equal(diamond.stageLinks.length, 4)
  // D 的两条入边各自成箭头：B→D straight（同列），C→D down（跨列）
  const toD = diamond.stageLinks.filter((k) => k.toStage === 'stage:2:0:d')
  assert.deepEqual(
    toD.map((k) => [k.key, k.kind]),
    [
      ['stage:1:0:b->stage:2:0:d', 'straight'],
      ['stage:1:1:c->stage:2:0:d', 'down'],
    ],
  )
  assert.deepEqual(d.nodes[0]!.upstream, ['B', 'C'])
})

test('QA-R84-05 有效边过滤：自环/悬空/重复 pair 剔除；edges 缺省/非数组与 [] 深等价；upstream 按有效边首现去重', () => {
  const nodes = [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' })]
  const raw = [
    edgeOf('A', 'A'),
    edgeOf('A', 'X'),
    edgeOf('X', 'A'),
    edgeOf('A', 'B'),
    edgeOf('A', 'B'),
  ]
  const dirty = flowLayoutOf(flowOf(nodes, raw), 800)
  // 有效边只有 A→B：A=0，B=1；C 仍是根在 0 层
  assert.deepEqual(
    dirty.stages.map((s) => [s.key, s.level, s.col]),
    [
      ['stage:0:0:a', 0, 0],
      ['stage:0:1:c', 0, 1],
      ['stage:1:0:b', 1, 0],
    ],
  )
  assert.equal(dirty.nodes.length, 3, '悬空边不得凭空造出 X 节点')
  assert.deepEqual(
    dirty.stageLinks.map((k) => [k.key, k.edges, k.d]),
    [['stage:0:0:a->stage:1:0:b', ['A->B'], 'M 199 164 L 199 218']],
  )
  // upstream 按有效边首现去重（重复 A→B 只计一次）；自环/悬空跳过
  assert.deepEqual(dirty.nodes.find((c) => c.node.id === 'B')!.upstream, ['A'])
  assert.equal(dirty.nodes.find((c) => c.node.id === 'B')!.upstreamPending, 0)

  // edges 缺失/undefined/null/非数组 → 与 [] 完全一致
  const plain = flowLayoutOf(flowOf(nodes, []), 800)
  const variants: FlowView[] = [
    { nodes, edges: undefined as unknown as FlowEdgeView[], columns: 1, rows: 1 },
    { nodes, edges: null as unknown as FlowEdgeView[], columns: 1, rows: 1 },
    { nodes, edges: 'nope' as unknown as FlowEdgeView[], columns: 1, rows: 1 },
    { nodes, columns: 1, rows: 1 } as unknown as FlowView,
  ]
  for (const v of variants) assert.deepEqual(flowLayoutOf(v, 800), plain)
  // 无依赖退化：全部第 0 层，每个角色一个容器、按首现向右排
  assert.deepEqual(
    plain.stages.map((s) => [s.key, s.level, s.col, s.count]),
    [
      ['stage:0:0:a', 0, 0, 1],
      ['stage:0:1:b', 0, 1, 1],
      ['stage:0:2:c', 0, 2, 1],
    ],
  )
  assert.deepEqual(plain.stageLinks, [])
  assert.equal(plain.levels.length, 1)
})

test('QA-R84-06 主父只取紧邻上一层（level-1）有效边父容器：夹具 G / H，越层/同层边只进卡片依赖不画箭头', () => {
  const W = 800
  // 夹具 G：A(a,根)、B(b, A→B)、C(r, A→C,B→C)、D(r, B→D)
  const G = flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'r' }), nodeOf('D', { roleId: 'r' })],
      [edgeOf('A', 'B'), edgeOf('A', 'C'), edgeOf('B', 'C'), edgeOf('B', 'D')],
    ),
    W,
  )
  assert.deepEqual(
    G.stages.map((s) => [s.key, s.level, s.col, s.mainKey, s.count, s.x, s.y, s.width, s.height]),
    [
      ['stage:0:0:a', 0, 0, null, 1, 12, 38, 776, 126],
      ['stage:1:0:b', 1, 0, 'stage:0:0:a', 1, 12, 218, 776, 126],
      ['stage:2:0:r', 2, 0, 'stage:1:0:b', 2, 12, 398, 776, 126],
    ],
  )
  assert.equal(G.levels.length, 3, 'G 不应因越层父边把 C 并入 A 同层或拆容器')
  assert.deepEqual(G.stages[2]!.nodes.map((c) => c.node.id), ['C', 'D'], 'C/D 必须合并为单容器')
  assert.deepEqual(
    G.stageLinks.map(linkRow),
    [
      { key: 'stage:0:0:a->stage:1:0:b', kind: 'straight', fromStage: 'stage:0:0:a', toStage: 'stage:1:0:b', fromIndex: 0, toIndex: 1, fromLevel: 0, toLevel: 1, fromCol: 0, toCol: 0, fromTask: 'A', toTask: 'B', edges: ['A->B'], d: 'M 400 164 L 400 218', upstreamDone: true },
      { key: 'stage:1:0:b->stage:2:0:r', kind: 'straight', fromStage: 'stage:1:0:b', toStage: 'stage:2:0:r', fromIndex: 1, toIndex: 2, fromLevel: 1, toLevel: 2, fromCol: 0, toCol: 0, fromTask: 'B', toTask: 'C', edges: ['B->C', 'B->D'], d: 'M 400 344 L 400 398', upstreamDone: true },
    ],
  )
  // 越层边 A→C 不生成 span 箭头，仍计入 C 的 upstream
  assert.deepEqual(G.nodes.find((c) => c.node.id === 'C')!.upstream, ['A', 'B'])
  assert.equal(
    G.stageLinks.every((k) => (k.kind === 'straight' || k.kind === 'down') && k.toLevel === k.fromLevel + 1),
    true,
    'r86：越层/同层边不生成 path',
  )

  // 夹具 H：A(a)、B(b)、C(c)、D(d)；A→B、A→C、C→D、D→C（C/D 互为环 → 尾行第 2 层）
  const H = flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' }), nodeOf('C', { roleId: 'c' }), nodeOf('D', { roleId: 'd' })],
      [edgeOf('A', 'B'), edgeOf('A', 'C'), edgeOf('C', 'D'), edgeOf('D', 'C')],
    ),
    W,
  )
  assert.equal(H.levels.length, 3, 'H：A=0,B=1，C/D 同落尾行第 2 层')
  assert.deepEqual(
    H.stages.map((s) => [s.key, s.level, s.col, s.mainKey, s.count]),
    [
      ['stage:0:0:a', 0, 0, null, 1],
      ['stage:1:0:b', 1, 0, 'stage:0:0:a', 1],
      ['stage:2:0:c', 2, 0, null, 1],
      ['stage:2:1:d', 2, 1, null, 1],
    ],
  )
  // 若把 A 容器 (level 0) 当 C 的主父候选，C 的 mainKey 会变成 stage:0:0:a 且 C/D 合并 → 本断言判红
  assert.deepEqual(
    H.stageLinks.map((k) => [k.key, k.kind, k.edges, k.d]),
    [
      ['stage:0:0:a->stage:1:0:b', 'straight', ['A->B'], 'M 199 164 L 199 218'],
    ],
  )
  // C 的卡片 upstream 仍记 A（跨层父）与 D（同层环 partner）；跨层与同层边都不画箭头
  assert.deepEqual(H.nodes.find((c) => c.node.id === 'C')!.upstream, ['A', 'D'])
  assert.deepEqual(H.nodes.find((c) => c.node.id === 'D')!.upstream, ['C'])
  assert.equal(H.stageLinks.some((k) => k.fromLevel === k.toLevel || k.toLevel - k.fromLevel > 1), false)

  // A13：F + 越层边 T1→T9 —— 不新增 arrow；7 容器/14 卡/5 条相邻层链接几何完全不变，T9 卡片依赖记入 T1
  const base = flowLayoutOf(fixtureF(), 1600)
  const extra = flowLayoutOf(fixtureF([edgeOf('T1', 'T9')]), 1600)
  assert.deepEqual(extra.stages.map(stageRow), base.stages.map(stageRow), '越层边不得拆动 T9/T10 容器')
  assert.deepEqual(extra.nodes.map(cardRow), base.nodes.map(cardRow))
  const t9 = extra.nodes.find((c) => c.node.id === 'T9')!
  const t10 = extra.nodes.find((c) => c.node.id === 'T10')!
  assert.equal(t9.stageKey, 'stage:2:0:a')
  assert.equal(t9.stageKey, t10.stageKey)
  assert.deepEqual(t9.upstream, ['T6', 'T1'])
  assert.deepEqual(extra.stageLinks, base.stageLinks)
  assert.equal(extra.stageLinks.length, 5)
  assert.equal(extra.stageLinks.some((k) => k.toStage === t9.stageKey && k.fromStage !== 'stage:1:0:c'), false)
  assert.equal(t9.upstreamPending, 0)
  // 越层边标 false → 不画第 6 条虚线；箭头仍全为实线，T9 卡片记 1 项未完成
  const extraUndone = flowLayoutOf(fixtureF([edgeOf('T1', 'T9', false)]), 1600)
  const eu9 = extraUndone.nodes.find((c) => c.node.id === 'T9')!
  assert.equal(extraUndone.stageLinks.length, 5)
  assert.deepEqual(extraUndone.stageLinks, base.stageLinks)
  assert.equal(extraUndone.stageLinks.every((k) => k.upstreamDone), true)
  assert.equal(eu9.upstreamPending, 1)
  assert.deepEqual(eu9.upstream, ['T6', 'T1'])
  assert.equal(eu9.dependencyText, '依赖 T6、T1')
  assert.equal(eu9.dependencyTitle, '依赖 T6、T1（共 2 项，1 项未完成）')
  assert.equal(eu9.dependencySummary, '依赖 T6、T1（1 项未完成）')
  // 新增 T1→T13（目标列 2>0）：跨层仍不画 span，只进 T13 卡片依赖
  const toCol2 = flowLayoutOf(fixtureF([edgeOf('T1', 'T13')]), 1600)
  const t13 = toCol2.nodes.find((c) => c.node.id === 'T13')!
  assert.equal(toCol2.stageLinks.length, 5)
  assert.equal(
    toCol2.stageLinks.every((k) => (k.kind === 'straight' || k.kind === 'down') && k.toLevel === k.fromLevel + 1),
    true,
    'r86：越层/同层边不生成 path',
  )
  assert.deepEqual(toCol2.stageLinks, base.stageLinks)
  assert.deepEqual(t13.upstream, ['T8', 'T1'])
  assert.equal(t13.upstreamPending, 0)
  assert.deepEqual(t13.stageKey, 'stage:2:2:e')
})

/* ───────────────────────────── 4. 两列阈值与网格 ───────────────────────────── */

test('QA-R84-07 容器两列阈值 colW=504 边界、n=1 单列、row-major 网格与容器高公式', () => {
  // K=1, W=528 → C=504 → colW=504
  const two = flowLayoutOf(rootsFlow(1, 2), 528)
  const s2 = two.stages[0]!
  assert.equal(s2.width, 504, 'W=528 时容器宽 504')
  assert.equal(s2.cols, 2, 'colW=504 且 n=2 → 2 列')
  assert.equal(s2.rows, 1)
  assert.equal(s2.height, 126)
  assert.equal(s2.nodes[0]!.width, 240, 'cardW=round2((504-24)/2)=240')
  assert.deepEqual(
    s2.nodes.map((c) => [c.row, c.col, c.x, c.y, c.width]),
    [
      [0, 0, 21, 79, 240],
      [0, 1, 267, 79, 240],
    ],
  )

  // n=1 即使 colW≥504 也是单列 cardW=colW-18=486
  const one = flowLayoutOf(rootsFlow(1, 1), 528)
  const s1 = one.stages[0]!
  assert.equal(s1.width, 504)
  assert.equal(s1.cols, 1)
  assert.equal(s1.rows, 1)
  assert.equal(s1.nodes[0]!.width, 486)
  assert.equal(s1.nodes[0]!.x, 21)

  // W=527 → C=503 → colW=503 < 504 → 单列（即使 n=2），cardW=485、rows=2、高=214
  const narrow = flowLayoutOf(rootsFlow(1, 2), 527)
  const sn = narrow.stages[0]!
  assert.equal(sn.width, 503)
  assert.equal(sn.cols, 1)
  assert.equal(sn.rows, 2)
  assert.equal(sn.height, 214)
  assert.equal(sn.nodes[0]!.width, 485)
  assert.deepEqual(
    sn.nodes.map((c) => [c.node.id, c.row, c.col, c.x, c.y]),
    [
      ['r0-0', 0, 0, 21, 79],
      ['r0-1', 1, 0, 21, 167],
    ],
  )

  // n=3 两列 → rows2，网格 row-major：(0,0),(0,1),(1,0)
  const three = flowLayoutOf(rootsFlow(1, 3), 528)
  const st3 = three.stages[0]!
  assert.equal(st3.cols, 2)
  assert.equal(st3.rows, 2)
  assert.equal(st3.height, 214)
  assert.deepEqual(
    st3.nodes.map((c) => [c.row, c.col, c.x, c.y, c.width]),
    [
      [0, 0, 21, 79, 240],
      [0, 1, 267, 79, 240],
      [1, 0, 21, 167, 240],
    ],
  )
  // n=5 两列 → rows3，高=38+3*88=302（r86 行距 88）
  const five = flowLayoutOf(rootsFlow(1, 5), 528)
  const st5 = five.stages[0]!
  assert.equal(st5.cols, 2)
  assert.equal(st5.rows, 3)
  assert.equal(st5.height, 302)
  assert.deepEqual(
    st5.nodes.map((c) => [c.row, c.col]),
    [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [2, 0],
    ],
  )
})

/* ───────────────────────────── 5. 环兜底与同层路由 ───────────────────────────── */

test('QA-R84-08 环兜底：Kahn 剩余全入尾行、纯环全第 0 层、同层 same 路由 yA（首层 6 / 非首层 tier.y-14）、确定性与不抛错', () => {
  // 设计 §11 A10：R→A, A→B, B→A, B→C
  const flow = flowOf(
    [nodeOf('R', { roleId: 'r' }), nodeOf('A', { roleId: 'x' }), nodeOf('B', { roleId: 'y' }), nodeOf('C', { roleId: 'x' })],
    [edgeOf('R', 'A'), edgeOf('A', 'B'), edgeOf('B', 'A'), edgeOf('B', 'C')],
  )
  const L = flowLayoutOf(flow, 800)
  assert.equal(L.levels.length, 2, 'R=0；A/B/C 环内与被阻塞者统一尾行 level 1')
  assert.deepEqual(L.levels.map(levelRow), [
    { level: 0, y: 12, height: 152, containerCount: 1, count: 1 },
    { level: 1, y: 192, height: 152, containerCount: 3, count: 3 },
  ])
  assert.deepEqual(
    L.stages.map((s) => [s.key, s.level, s.col, s.mainKey, s.count]),
    [
      ['stage:0:0:r', 0, 0, null, 1],
      ['stage:1:0:x', 1, 0, 'stage:0:0:r', 1],
      ['stage:1:1:y', 1, 1, null, 1],
      ['stage:1:2:x', 1, 2, null, 1],
    ],
  )
  // 只画相邻层 R→A；同层环边 A→B / B→A / B→C 不画箭头，关系只进卡片 upstream
  assert.deepEqual(
    L.stageLinks.map((k) => [k.key, k.kind, k.edges, k.d]),
    [['stage:0:0:r->stage:1:0:x', 'straight', ['R->A'], 'M 141 164 L 141 218']],
  )
  assert.equal(
    L.stageLinks.every((k) => (k.kind === 'straight' || k.kind === 'down') && k.toLevel === k.fromLevel + 1),
    true,
    'r86：同层依赖只进卡片 upstream',
  )
  assert.deepEqual(L.nodes.find((c) => c.node.id === 'A')!.upstream, ['R', 'B'])
  assert.deepEqual(L.nodes.find((c) => c.node.id === 'B')!.upstream, ['A'])
  assert.deepEqual(L.nodes.find((c) => c.node.id === 'C')!.upstream, ['B'])
  // 确定性：同输入两次调用深相等
  assert.deepEqual(flowLayoutOf(flow, 800), L)

  // 纯环无 root：全部第 0 层；两角色不同列；同层环边零箭头，只进卡片依赖
  const pure = flowOf(
    [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' })],
    [edgeOf('A', 'B'), edgeOf('B', 'A')],
  )
  const P = flowLayoutOf(pure, 800)
  assert.equal(P.width, 800)
  assert.equal(P.height, 176, '单层 26+126=152 → 24+152')
  assert.equal(P.levels.length, 1)
  assert.deepEqual(
    P.stages.map((s) => [s.key, s.col, s.mainKey, s.x, s.width, s.y, s.height]),
    [
      ['stage:0:0:a', 0, null, 12, 374, 38, 126],
      ['stage:0:1:b', 1, null, 414, 374, 38, 126],
    ],
  )
  assert.deepEqual(
    P.nodes.map((c) => [c.node.id, c.x, c.y, c.width, c.height]),
    [
      ['A', 21, 79, 356, 76],
      ['B', 423, 79, 356, 76],
    ],
  )
  assert.deepEqual(P.stageLinks, [])
  assert.deepEqual(P.nodes.find((c) => c.node.id === 'A')!.upstream, ['B'])
  assert.deepEqual(P.nodes.find((c) => c.node.id === 'B')!.upstream, ['A'])
  assert.deepEqual(flowLayoutOf(pure, 800), P)
})

/* ───────────────────────────── 6. upstreamDone 合并与归并 ───────────────────────────── */

test('QA-R84-09 归并：同容器对多边合一条、fromTask/toTask 取首条、upstreamDone every（缺省 true）、同容器内边不画', () => {
  const nodes = [
    nodeOf('A1', { roleId: 'a' }),
    nodeOf('A2', { roleId: 'a' }),
    nodeOf('B1', { roleId: 'b' }),
    nodeOf('B2', { roleId: 'b' }),
  ]
  const mk = (edges: FlowEdgeView[]): Link => {
    const L = flowLayoutOf(flowOf(nodes, edges), 800)
    assert.equal(L.stages.length, 2)
    assert.equal(L.stageLinks.length, 1, '4 条任务边必须归并成 1 条容器级箭头')
    return L.stageLinks[0]!
  }
  // 全缺省 → 实线 true；edges 保序
  const allDefault = mk([edgeOf('A1', 'B1'), edgeOf('A2', 'B2'), edgeOf('A1', 'B2')])
  assert.deepEqual(allDefault, {
    key: 'stage:0:0:a->stage:1:0:b',
    kind: 'straight',
    fromStage: 'stage:0:0:a',
    toStage: 'stage:1:0:b',
    fromTask: 'A1',
    toTask: 'B1',
    edges: ['A1->B1', 'A2->B2', 'A1->B2'],
    fromIndex: 0,
    toIndex: 1,
    fromLevel: 0,
    toLevel: 1,
    fromCol: 0,
    toCol: 0,
    d: 'M 400 164 L 400 218',
    upstreamDone: true,
  })
  // 中间一条 false + 首条 true → false（不是取首条）
  const middleFalse = mk([edgeOf('A1', 'B1', true), edgeOf('A2', 'B2', false), edgeOf('A1', 'B2', true)])
  assert.equal(middleFalse.upstreamDone, false)
  assert.equal(middleFalse.fromTask, 'A1')
  assert.equal(middleFalse.toTask, 'B1')
  assert.deepEqual(middleFalse.edges, ['A1->B1', 'A2->B2', 'A1->B2'])
  // 首条 false + 其余 true → false
  assert.equal(mk([edgeOf('A1', 'B1', false), edgeOf('A2', 'B2', true)])!.upstreamDone, false)
  // 全 true → true
  assert.equal(mk([edgeOf('A1', 'B1', true), edgeOf('A2', 'B2', true)])!.upstreamDone, true)
  // 缺省 + 显式 true → true
  assert.equal(mk([edgeOf('A1', 'B1'), edgeOf('A2', 'B2', true)])!.upstreamDone, true)

  // 同容器内环边（A↔B 与父 P 同容器合并）：不产生额外箭头，关系只进卡片 upstream
  const cc = flowLayoutOf(
    flowOf(
      [nodeOf('P', { roleId: 'p' }), nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'a' })],
      [edgeOf('P', 'A'), edgeOf('P', 'B'), edgeOf('A', 'B'), edgeOf('B', 'A')],
    ),
    800,
  )
  assert.deepEqual(
    cc.stages.map((s) => [s.key, s.level, s.count, s.mainKey]),
    [
      ['stage:0:0:p', 0, 1, null],
      ['stage:1:0:a', 1, 2, 'stage:0:0:p'],
    ],
  )
  assert.deepEqual(
    cc.stageLinks.map((k) => [k.key, k.kind, k.edges, k.d]),
    [['stage:0:0:p->stage:1:0:a', 'straight', ['P->A', 'P->B'], 'M 400 164 L 400 218']],
  )
  assert.deepEqual(cc.nodes.find((c) => c.node.id === 'A')!.upstream, ['P', 'B'])
  assert.deepEqual(cc.nodes.find((c) => c.node.id === 'B')!.upstream, ['P', 'A'])
})

/* ───────────────────────────── 7. 路由与走廊安全性 ───────────────────────────── */

test('QA-R84-10 路由两档（straight/down）：路径只走容器外间隙，不穿容器/卡片；跨层/同层不画箭头', () => {
  // straight / down 字面值覆盖在 01/04/06/08 已锁；此处再验 kind 计数、无 span/same 与走廊约束
  const F = flowLayoutOf(fixtureF(), 1600)
  assert.deepEqual(
    F.stageLinks.map((k) => k.kind),
    ['straight', 'straight', 'straight', 'straight', 'down'],
  )
  // 每条 path 的采样点（段内 5%..95%）都不得落在任何容器/卡片内部（边界端点除外）
  const checkOutside = (L: FlowLayout): void => {
    for (const link of L.stageLinks) {
      assert.ok(!/NaN|undefined|Infinity/.test(link.d), `路径含非有限数: ${link.d}`)
      for (const p of samplePath(link.d)) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), '采样点必须有限')
        for (const s of L.stages) {
          const inside =
            p.x > s.x + 0.01 && p.x < s.x + s.width - 0.01 && p.y > s.y + 0.01 && p.y < s.y + s.height - 0.01
          assert.ok(!inside, `路径 ${link.d} 采样点 (${p.x.toFixed(2)},${p.y.toFixed(2)}) 穿入容器 ${s.key}`)
        }
        for (const c of L.nodes) {
          const inside =
            p.x > c.x + 0.01 && p.x < c.x + c.width - 0.01 && p.y > c.y + 0.01 && p.y < c.y + c.height - 0.01
          assert.ok(!inside, `路径 ${link.d} 采样点 (${p.x.toFixed(2)},${p.y.toFixed(2)}) 穿入卡片 ${c.node.id}`)
        }
      }
    }
  }
  checkOutside(F)
  checkOutside(flowLayoutOf(fixtureF([edgeOf('T1', 'T9'), edgeOf('T1', 'T13')]), 1600))
  checkOutside(flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'b' })],
      [edgeOf('A', 'B'), edgeOf('B', 'A')],
    ),
    800,
  ))
  // F 的 down 箭头：水平段走源层下方行间隙中线 yc = tier.y[1]+tier.height[1]+14 = 280+152+14 = 446
  const down = F.stageLinks[4]!
  assert.equal(down.d, 'M 800.01 432 V 446 H 1334.67 V 486')
  assert.equal(down.toCol, 2)
  assert.equal(down.fromCol, 1)
  // F 的 straight：源容器底边中点 y=432 → 目标容器顶边 486，x 同为 265.34
  assert.equal(F.stageLinks[2]!.d, 'M 265.34 432 L 265.34 486')
  assert.ok(F.stageLinks[4]!.d.includes('H 1334.67'), 'down 箭头水平段走目标列中心 x')
  assert.equal(
    F.stageLinks.every((k) => (k.kind === 'straight' || k.kind === 'down') && k.toLevel === k.fromLevel + 1),
    true,
    'r86 只有相邻层 straight/down',
  )
  // 越层 T1→T9 / T1→T13 不新增箭头（无 span 走廊 H 532.67 / H 1067.33），布局与 base 相同
  const F13 = flowLayoutOf(fixtureF([edgeOf('T1', 'T9'), edgeOf('T1', 'T13')]), 1600)
  assert.equal(F13.stageLinks.length, 5)
  assert.deepEqual(F13.stageLinks, F.stageLinks)
  assert.ok(!F13.stageLinks.some((k) => /H (532\.67|1067\.33)/.test(k.d)), '跨层边不得走 span 走廊')
  assert.deepEqual(F13.nodes.find((c) => c.node.id === 'T9')!.upstream, ['T6', 'T1'])
  assert.deepEqual(F13.nodes.find((c) => c.node.id === 'T13')!.upstream, ['T8', 'T1'])
})

/* ───────────────────────────── 8. 时间、退化与顺序 ───────────────────────────── */

test('QA-R84-11 退化：单角色链、无时间/startAt=0、全取消/跳过保留与 allDone、缺失角色字段、空 plan', () => {
  // 单角色 A→B→C→D：每层一个容器 K=1，列 0
  const single = flowLayoutOf(
    flowOf(
      [nodeOf('A', { roleId: 'a' }), nodeOf('B', { roleId: 'a' }), nodeOf('C', { roleId: 'a' }), nodeOf('D', { roleId: 'a' })],
      [edgeOf('A', 'B'), edgeOf('B', 'C'), edgeOf('C', 'D')],
    ),
    800,
  )
  assert.equal(single.levels.length, 4)
  assert.deepEqual(
    single.stages.map((s) => [s.key, s.level, s.col, s.width, s.cols, s.nodes[0]!.width]),
    [
      ['stage:0:0:a', 0, 0, 776, 1, 758],
      ['stage:1:0:a', 1, 0, 776, 1, 758],
      ['stage:2:0:a', 2, 0, 776, 1, 758],
      ['stage:3:0:a', 3, 0, 776, 1, 758],
    ],
  )
  assert.deepEqual(
    single.stageLinks.map((k) => k.kind),
    ['straight', 'straight', 'straight'],
  )
  assert.equal(single.width, 800)
  assert.equal(single.height, 24 + 152 * 4 + 28 * 3, '24 + Σtier(26+126=152) + 层间距')

  // 取消/跳过保留，allDone 仅全 done
  const statuses: [string, TaskStatus][] = [
    ['A', 'cancelled'],
    ['B', 'skipped'],
    ['C', 'done'],
  ]
  const mixed = flowLayoutOf(
    flowOf(
      statuses.map(([id, status]) => nodeOf(id, { roleId: 'a', status })),
      [],
    ),
    800,
  )
  assert.equal(mixed.nodes.length, 3)
  assert.equal(mixed.stages.length, 1)
  assert.equal(mixed.stages[0]!.count, 3)
  assert.equal(mixed.stages[0]!.allDone, false, '含 cancelled/skipped 不得 allDone')
  assert.deepEqual(
    mixed.stages[0]!.nodes.map((c) => [c.node.id, c.node.status]),
    [
      ['A', 'cancelled'],
      ['B', 'skipped'],
      ['C', 'done'],
    ],
  )
  for (const status of ['cancelled', 'skipped', 'running', 'failed', 'pending'] as TaskStatus[]) {
    const one = flowLayoutOf(flowOf([nodeOf('X', { roleId: 'a', status })], []), 800)
    assert.equal(one.stages[0]!.allDone, false, `status=${status} 不应 allDone`)
    assert.equal(one.nodes.length, 1, `status=${status} 仍保留在布局中`)
  }
  const allDone = flowLayoutOf(flowOf([nodeOf('X', { roleId: 'a', status: 'done' }), nodeOf('Y', { roleId: 'a', status: 'done' })], []), 800)
  assert.equal(allDone.stages[0]!.allDone, true)

  // 缺失角色字段：roleName 优先显示；roleKey 优先 roleId；都空 → 角色未记录；图标缺省 generic
  const rolesMissing = flowLayoutOf(
    flowOf(
      [
        nodeOf('n1', { roleName: '甲' }),
        nodeOf('n2', { roleId: 'pm', roleName: '产品经理' }),
        nodeOf('n3', { roleId: 'QA', roleName: '测试' }),
        nodeOf('n4'),
      ],
      [],
    ),
    1600,
  )
  assert.deepEqual(
    rolesMissing.stages.map((s) => [s.key, s.name, s.roleKey, s.icon]),
    [
      ['stage:0:0:甲', '甲', '甲', 'generic'],
      ['stage:0:1:pm', '产品经理', 'pm', 'doc'],
      ['stage:0:2:QA', '测试', 'QA', 'check'],
      ['stage:0:3:角色未记录', '角色未记录', '角色未记录', 'generic'],
    ],
  )
  // roleId 全空白时回退 roleName
  const blankId = flowLayoutOf(flowOf([nodeOf('n5', { roleId: '   ', roleName: ' 设计 ' })], []), 800)
  assert.deepEqual([blankId.stages[0]!.key, blankId.stages[0]!.name], ['stage:0:0:设计', '设计'])

  // 无时间任务：同容器内按 planIndex 稳定；startAt=0 是有效时间，排在正时间之前、无时间之后
  const timeless = flowLayoutOf(
    flowOf(
      [
        nodeOf('L', { roleId: 'a', startAt: 5000 }),
        nodeOf('Z', { roleId: 'a' }),
        nodeOf('Y', { roleId: 'a', startAt: 0 }),
        nodeOf('M', { roleId: 'a' }),
      ],
      [],
    ),
    800,
  )
  assert.deepEqual(
    timeless.stages[0]!.nodes.map((c) => c.node.id),
    ['Y', 'L', 'Z', 'M'],
  )
  // 全部无时间 → 仍可布局；单角色单容器 col0
  const noTime = flowLayoutOf(flowOf([nodeOf('P', { roleId: 'a' }), nodeOf('Q', { roleId: 'a' })], []), 800)
  assert.deepEqual(
    noTime.stages[0]!.nodes.map((c) => [c.node.id, c.row, c.col]),
    [
      ['P', 0, 0],
      ['Q', 0, 1],
    ],
  )

  // 空 plan：width=W、height=0、四个数组全空；W=NaN → 240
  const empty = flowLayoutOf(flowOf([]), 1600)
  assert.deepEqual(empty, { width: 1600, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  const emptySmall = flowLayoutOf(flowOf([]), Number.NaN)
  assert.deepEqual(emptySmall, { width: 240, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
})

test('QA-R84-12 时间只影响同容器内顺序，不改变层/列/容器；endAt 早于 startAt 时按 start+ms；坐标随序交换', () => {
  // P(p) 为父；A/B/C 同角色 a、同主父 → 同一容器
  const base = [
    nodeOf('P', { roleId: 'p' }),
    nodeOf('A', { roleId: 'a', startAt: 100, endAt: 500 }),
    nodeOf('B', { roleId: 'a', startAt: 100, endAt: 200 }),
    nodeOf('C', { roleId: 'a', startAt: 100, endAt: 50 }), // endAt < startAt → 忽略，ms 缺省 → end=100
  ]
  const edges = [edgeOf('P', 'A'), edgeOf('P', 'B'), edgeOf('P', 'C')]
  const L = flowLayoutOf(flowOf(base, edges), 800)
  // C(100) < B(200) < A(500)
  assert.deepEqual(
    L.stages[1]!.nodes.map((c) => [c.node.id, c.row, c.col, c.x, c.y]),
    [
      ['C', 0, 0, 21, 259],
      ['B', 0, 1, 403, 259],
      ['A', 1, 0, 21, 347],
    ],
  )
  // 改时间只交换卡位：容器/层/列/链接不变
  const flipped = flowLayoutOf(
    flowOf(
      [
        nodeOf('P', { roleId: 'p' }),
        nodeOf('A', { roleId: 'a', startAt: 900 }),
        nodeOf('B', { roleId: 'a', startAt: 300 }),
        nodeOf('C', { roleId: 'a', startAt: 600 }),
      ],
      edges,
    ),
    800,
  )
  assert.deepEqual(flipped.stages.map(stageRow), L.stages.map(stageRow))
  assert.deepEqual(flipped.stageLinks, L.stageLinks)
  assert.deepEqual(
    flipped.stages[1]!.nodes.map((c) => c.node.id),
    ['B', 'C', 'A'],
  )
  // 层/列不因时间改变：仍 P=0，A/B/C=1，col0
  assert.deepEqual(
    flipped.stages.map((s) => [s.key, s.level, s.col]),
    [
      ['stage:0:0:p', 0, 0],
      ['stage:1:0:a', 1, 0],
    ],
  )
  // 无时间任务排在同容器末尾（按 planIndex）
  const mixed = flowLayoutOf(
    flowOf(
      [
        nodeOf('P', { roleId: 'p' }),
        nodeOf('N1', { roleId: 'a' }),
        nodeOf('T2', { roleId: 'a', startAt: 100 }),
        nodeOf('N2', { roleId: 'a' }),
        nodeOf('T1', { roleId: 'a', startAt: 100 }),
      ],
      [edgeOf('P', 'N1'), edgeOf('P', 'T2'), edgeOf('P', 'N2'), edgeOf('P', 'T1')],
    ),
    1600,
  )
  assert.deepEqual(
    mixed.stages[1]!.nodes.map((c) => c.node.id),
    ['T2', 'T1', 'N1', 'N2'],
    '有 startAt 在前按 startAt/planIndex，无时间在后按 planIndex',
  )
})

test('QA-R84-13 顺序与索引不变量（F @1600）：stages 层升序→col 升序、index 连续、nodes=层→容器→row-major 展平、levels 计数', () => {
  const L = flowLayoutOf(fixtureF(), 1600)
  // stages 顺序：层升序再 col 升序
  for (let i = 1; i < L.stages.length; i += 1) {
    const a = L.stages[i - 1]!
    const b = L.stages[i]!
    assert.ok(a.level < b.level || (a.level === b.level && a.col < b.col), `stages[${i - 1}]→[${i}] 顺序错`)
  }
  assert.deepEqual(
    L.stages.map((s) => s.index),
    [0, 1, 2, 3, 4, 5, 6],
  )
  // layout.nodes === stages 展平
  const flattened = L.stages.flatMap((s) => s.nodes)
  assert.deepEqual(L.nodes, flattened)
  assert.deepEqual(
    L.nodes.map((c) => c.node.id),
    ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12', 'T13', 'T14'],
  )
  for (const s of L.stages) {
    for (const c of s.nodes) {
      assert.equal(c.stageKey, s.key)
      assert.equal(c.stageIndex, s.index)
      assert.ok(L.nodes.includes(c), '容器内卡片必须是 layout.nodes 的同一对象')
    }
  }
  // levels 与 stages 一致，计数正确
  assert.equal(L.levels.length, 3)
  for (const lv of L.levels) {
    const own = L.stages.filter((s) => s.level === lv.level)
    assert.deepEqual(lv.stages, own)
    assert.equal(lv.containerCount, own.length)
    assert.equal(lv.count, own.reduce((n, s) => n + s.count, 0))
  }
  assert.deepEqual(
    L.levels.map((l) => l.count),
    [5, 3, 6],
  )
  // 容器/卡片内部字段：卡片保留原 node 引用
  assert.equal(L.nodes[0]!.node.id, 'T1')
  assert.equal(L.nodes[0]!.node.title, '任务 T1')
  assert.equal(L.stages[0]!.nodes[0], L.nodes[0])
})

/* ───────────────────────────── 9. 大图与数值完整性 ───────────────────────────── */

test('QA-R84-15 200 任务链 @296/320/1600：坐标有限、卡片在容器内、容器右缘/层高公式、两次调用深相等', () => {
  const n = 200
  const nodes = Array.from({ length: n }, (_, i) => nodeOf(`T${i}`, { roleId: 'a', startAt: i }))
  const edges = Array.from({ length: n - 1 }, (_, i) => edgeOf(`T${i}`, `T${i + 1}`))
  const flow = flowOf(nodes, edges)
  for (const width of [296, 320, 1600]) {
    const L = flowLayoutOf(flow, width)
    assert.equal(L.nodes.length, n)
    assert.equal(L.stages.length, n, '每个依赖层一个容器（单角色链）')
    assert.equal(L.stageLinks.length, n - 1)
    assert.equal(L.levels.length, n)
    const expectedHeight = 24 + n * 152 + (n - 1) * 28
    assert.equal(L.height, expectedHeight, `W=${width} 总高公式`)
    for (const s of L.stages) {
      for (const v of [s.x, s.y, s.width, s.height]) assert.ok(Number.isFinite(v), 'stage 数值必须有限')
      assert.ok(s.width > 0 && s.height > 0, 'stage 宽高为正')
      assert.ok(s.x + s.width <= L.width - 12 + 0.011, `stage ${s.key} 超右缘 @${width}`)
      assert.equal(s.cols, 1)
      assert.equal(s.rows, 1)
      assert.equal(s.height, 2 * 1 + 32 + 8 + 76 + 8, '行高 76：126')
      assert.ok(s.y >= 12 && s.y + s.height <= L.height, 'stage 在画布内')
      for (const c of s.nodes) {
        for (const v of [c.x, c.y, c.width, c.height]) assert.ok(Number.isFinite(v), 'card 数值必须有限')
        assert.ok(c.width > 0 && c.height > 0, 'card 宽高为正')
        assert.ok(c.x >= s.x + 9 - 0.01 && c.x + c.width <= s.x + s.width - 9 + 0.01, '卡片水平在容器内')
        assert.ok(c.y >= s.y + 41 - 0.01 && c.y + c.height <= s.y + s.height - 8 + 0.01, '卡片垂直在容器内')
      }
    }
    for (const k of L.stageLinks) {
      assert.equal(k.kind, 'straight')
      assert.ok(!/NaN|Infinity/.test(k.d), 'path 数值有限')
    }
    // 确定性
    assert.deepEqual(flowLayoutOf(flow, width), L)
  }
})

/* ───────────────────────────── 10. flowRevealPan 纯函数 ───────────────────────────── */

test('QA-R84-16 flowRevealPan：右/下边界 reveal、已在视口内不变、越界先夹紧、目标大于视口对齐左上、非法输入', () => {
  const B = { maxX: 500, maxY: 300 }
  const size = { width: 300, height: 200 }
  // 1) 目标在视口外右侧：pan.x 需 ≤ lo = 4 - target.x；target x=800,w=100 → lo=-804 → 夹到 -500
  const p1 = flowRevealPan({ x: 0, y: 0 }, B, { x: 800, y: 0, width: 100, height: 50 }, size)
  assert.deepEqual(p1, { x: -500, y: 0 })
  // 2) 目标部分出右缘：target x=250,w=100 → 右缘 350>视口 300 → hi=300-(250+100+4)=-54 → pan.x=-54（右缘留 4px）
  const p2 = flowRevealPan({ x: 0, y: 0 }, B, { x: 250, y: 50, width: 100, height: 50 }, size)
  assert.deepEqual(p2, { x: -54, y: 0 })
  // 3) 目标在下方：target y=500,h=60 → lo=4-500=-496 → 夹到 -300
  const p3 = flowRevealPan({ x: 0, y: 0 }, B, { x: 20, y: 500, width: 60, height: 60 }, size)
  assert.deepEqual(p3, { x: 0, y: -300 })
  // 4) 目标已在视口（含 4px 余量）内：pan 不变
  const p4 = flowRevealPan({ x: -100, y: -50 }, B, { x: 120, y: 60, width: 80, height: 40 }, size)
  assert.deepEqual(p4, { x: -100, y: -50 })
  // 5) 目标贴近右缘 300-4=296：x=250,w=42 → 右缘 292 ≤ 296 已在视口内 → 不变
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, B, { x: 250, y: 0, width: 42, height: 20 }, size), { x: 0, y: 0 })
  // 6) 目标左侧已在视口外（target x=150,w=200, 当前 pan.x=-200 → 目标左缘 -50 < 4 → 需 pan.x ≥ lo=4-150=-146 → 当前 -200 < -146 → 取 -146）
  const p6 = flowRevealPan({ x: -200, y: 0 }, B, { x: 150, y: 0, width: 200, height: 20 }, size)
  assert.deepEqual(p6, { x: -146, y: 0 })
  // 7) pan 越界先夹紧：pan={x:100,y:999}（正向）→ 先夹成 0；目标在视口内 → 返回 0
  assert.deepEqual(flowRevealPan({ x: 100, y: 999 }, B, { x: 20, y: 20, width: 40, height: 20 }, size), { x: 0, y: 0 })
  // 8) 目标比视口大（宽 400>300）：对齐左缘 lo=4-0=4? target.x=0 → lo=4 → 当前 0 < 4 → 取 4 再夹到 ≤0 → 0
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, B, { x: 0, y: 0, width: 400, height: 20 }, size), { x: 0, y: 0 })
  // target.x=100,w=400 比视口宽 → lo=4-100=-96，hi=300-(100+400+4)=-204 → hi<lo → 取 lo=-96（左对齐）
  assert.deepEqual(flowRevealPan({ x: 0, y: 0 }, B, { x: 100, y: 0, width: 400, height: 20 }, size), { x: -96, y: 0 })
  // 9) size≤0 或非有限 target → 只做夹紧
  assert.deepEqual(flowRevealPan({ x: -50, y: -20 }, B, { x: 900, y: 900, width: 10, height: 10 }, { width: 0, height: 200 }), { x: -50, y: -20 })
  assert.deepEqual(flowRevealPan({ x: 20, y: -999 }, B, { x: 900, y: 900, width: 10, height: 10 }, { width: 300, height: 0 }), { x: 0, y: -300 })
  assert.deepEqual(
    flowRevealPan({ x: -10, y: -10 }, B, { x: Number.NaN, y: 0, width: 10, height: 10 }, size),
    { x: -10, y: -10 },
  )
  // 10) 返回值始终落在 [-maxX,0]×[-maxY,0] 且为 0 时归一化为 +0
  const r = flowRevealPan({ x: 50, y: 50 }, { maxX: 10, maxY: 10 }, { x: 0, y: 0, width: 10, height: 10 }, size)
  assert.deepEqual(r, { x: 0, y: 0 })
  assert.ok(Object.is(r.x, 0) && Object.is(r.y, 0))
  // 11) clampFlowPan / flowPanMaxOf / flowPanByKey / flowDragMoved 纯函数基线（r82 保留）
  assert.deepEqual(flowPanMaxOf(854, 888, 320, 480), { maxX: 534, maxY: 408 })
  assert.deepEqual(flowPanMaxOf(800, 300, 800, 480), { maxX: 0, maxY: 0 })
  assert.deepEqual(flowPanMaxOf(Number.NaN, 100, 50, 50), { maxX: 0, maxY: 50 })
  assert.deepEqual(clampFlowPan({ x: -600, y: 20 }, 534, 408), { x: -534, y: 0 })
  assert.deepEqual(clampFlowPan({ x: Number.NaN, y: -10 }, 534, 408), { x: 0, y: -10 })
  assert.equal(FLOW_KEY_STEP, 24)
  assert.deepEqual(flowPanByKey({ x: 0, y: 0 }, 'ArrowRight', 100, 100), { x: -24, y: 0 })
  assert.deepEqual(flowPanByKey({ x: 0, y: 0 }, 'ArrowDown', 100, 100), { x: 0, y: -24 })
  assert.deepEqual(flowPanByKey({ x: -96, y: 0 }, 'ArrowRight', 100, 100), { x: -100, y: 0 }, '键盘步进必须夹紧')
  assert.deepEqual(flowPanByKey({ x: -100, y: -100 }, 'Home', 100, 100), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -100 }, 'r', 100, 100), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -100 }, 'R', 100, 100), { x: 0, y: 0 })
  assert.equal(flowPanByKey({ x: 0, y: 0 }, 'Tab', 100, 100), null)
  assert.equal(flowDragMoved(3, 2), false, '累计位移 <4px 不起手')
  assert.equal(flowDragMoved(4, 0), true, '累计位移 =4px 起手')
  assert.equal(flowDragMoved(Number.NaN, 10), false)
})

/* ═══════════════ 独立最小 React hooks + Fake DOM 运行时（QA-17..23） ═══════════════ */

type AnyProps = Record<string, unknown>

interface FakeEl {
  tag: string
  props: AnyProps
  style: Record<string, unknown>
  clientWidth: number
  clientHeight: number
  focused: boolean
  capture: Set<number>
  captureCalls: number[]
  focus: () => void
  setPointerCapture: (pointerId: number) => void
  hasPointerCapture: (pointerId: number) => boolean
  releasePointerCapture: (pointerId: number) => void
  closest: (selector: string) => FakeEl | null
}

interface FakeNode {
  tag: string
  key: string
  props: AnyProps
  el: FakeEl
  text: string
}

interface MountOpts {
  width: number
  height: number
  flow: FlowView
  onSelectTask?: (taskId: string) => void
  onJump?: (jump: AnyProps) => void
  members?: readonly MemberView[] | null
  closedRun?: boolean
}

interface FlowRuntime {
  readonly hosts: FakeNode[]
  canvas: () => FakeNode
  viewport: () => FakeEl
  card: (id: string) => FakeNode
  update: (patch: Partial<MountOpts>) => void
  unmount: () => void
}

interface HookSlot {
  inited: boolean
  value: unknown
  deps: unknown[] | undefined
  pending: (() => unknown) | null
  cleanup: (() => void) | null
}

interface HooksImpl {
  useMemo: (fn: () => unknown, deps?: unknown[]) => unknown
  useCallback: (fn: unknown, deps?: unknown[]) => unknown
  useRef: (init: unknown) => unknown
  useState: (init: unknown) => unknown
  useEffect: (run: () => unknown, deps?: unknown[]) => void
  useLayoutEffect: (run: () => unknown, deps?: unknown[]) => void
  useId: () => string
}

const ARIA_LABEL = 'ar' + 'ia-label'
const ARIA_LEVEL = 'ar' + 'ia-level'
const ARIA_HIDDEN = 'ar' + 'ia-hidden'
const R84Q_FRAGMENT = 'r84q-fragment'
const IDENTITY_ATTRS = [
  'data-flow-node',
  'data-flow-stage-link',
  'data-flow-stage',
  'data-flow-tier',
  'data-flow-viewport',
  'data-flow-toolbar',
  'data-flow-reset',
  'data-flow-edges',
  'data-flow-legend',
  'data-flow-empty',
  'data-flow-canvas',
  'data-flow-pan-hint',
  'data-flow-tier-head',
  'data-flow-stage-head',
  'data-flow-arrow',
]

let activeHooks: HooksImpl | null = null

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (prev === undefined || next === undefined) return true
  if (prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return true
  return false
}

function r84qCreateElement(type: unknown, config: AnyProps | null, ...children: unknown[]): unknown {
  const props: AnyProps = {}
  let key: unknown = null
  if (config !== null && config !== undefined) {
    for (const name of Object.keys(config)) {
      if (name === 'key') {
        key = config[name]
        continue
      }
      if (name === 'ref') {
        if (config[name] !== undefined && config[name] !== null) props.__ref = config[name]
        continue
      }
      props[name] = config[name]
    }
  }
  if (children.length === 1) props.children = children[0]
  else if (children.length > 1) props.children = children
  return { type, key, props }
}

const REACT_SHIM: AnyProps = {
  createElement: r84qCreateElement,
  Fragment: R84Q_FRAGMENT,
  useMemo: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useMemo(fn, deps),
  useCallback: (fn: unknown, deps?: unknown[]) => activeHooks!.useCallback(fn, deps),
  useRef: (init: unknown) => activeHooks!.useRef(init),
  useState: (init: unknown) => activeHooks!.useState(init),
  useEffect: (run: () => unknown, deps?: unknown[]) => activeHooks!.useEffect(run, deps),
  useLayoutEffect: (run: () => unknown, deps?: unknown[]) => activeHooks!.useLayoutEffect(run, deps),
  useId: () => activeHooks!.useId(),
}

function makeFakeEl(tag: string, props: AnyProps): FakeEl {
  const el: FakeEl = {
    tag,
    props,
    style: { ...((props.style as Record<string, unknown> | undefined) ?? {}) },
    clientWidth: 0,
    clientHeight: 0,
    focused: false,
    capture: new Set<number>(),
    captureCalls: [],
    focus: () => {
      el.focused = true
    },
    setPointerCapture: (pointerId: number) => {
      el.capture.add(pointerId)
      el.captureCalls.push(pointerId)
    },
    hasPointerCapture: (pointerId: number) => el.capture.has(pointerId),
    releasePointerCapture: (pointerId: number) => {
      el.capture.delete(pointerId)
    },
    closest: (selector: string) => (selector === '[data-flow-node]' && el.props['data-flow-node'] !== undefined ? el : null),
  }
  return el
}

let FlowCanvasComponent: ((props: AnyProps) => unknown) | null = null

function loadFlowCanvas(): (props: AnyProps) => unknown {
  if (FlowCanvasComponent !== null) return FlowCanvasComponent
  const req = createRequire(import.meta.url)
  const ts = req('typescript') as typeof import('typescript')
  const file = join(ROOT, 'src/client/views/FlowCanvas.tsx')
  const source = readFileSync(file, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText
  const localRequire = createRequire(file)
  const moduleObj: { exports: AnyProps } = { exports: {} }
  const fakeRequire = (id: string): unknown => (id === 'react' ? REACT_SHIM : localRequire(id))
  new Function('require', 'module', 'exports', js)(fakeRequire, moduleObj, moduleObj.exports)
  const comp = moduleObj.exports.FlowCanvas
  assert.equal(typeof comp, 'function', 'FlowCanvas 导出必须是函数')
  FlowCanvasComponent = comp as (props: AnyProps) => unknown
  return FlowCanvasComponent
}

function mountFlowCanvas(initial: MountOpts): FlowRuntime {
  const FlowCanvas = loadFlowCanvas()
  let opts: MountOpts = { ...initial }
  const slots: HookSlot[] = []
  const elCache = new Map<string, FakeEl>()
  let cursor = 0
  let busy = false
  let dirty = false
  let latestHosts: FakeNode[] = []

  function slotAt(): HookSlot {
    let s = slots[cursor]
    if (s === undefined) {
      s = { inited: false, value: undefined, deps: undefined, pending: null, cleanup: null }
      slots[cursor] = s
    }
    cursor += 1
    return s
  }

  function scheduleEffect(run: () => unknown, deps: unknown[] | undefined): void {
    const s = slotAt()
    if (!s.inited || deps === undefined || depsChanged(s.deps, deps)) {
      s.inited = true
      s.deps = deps === undefined ? undefined : [...deps]
      s.pending = run
    }
  }

  const hooks: HooksImpl = {
    useMemo(fn, deps) {
      const s = slotAt()
      if (!s.inited || deps === undefined || depsChanged(s.deps, deps)) {
        s.inited = true
        s.value = fn()
        s.deps = deps === undefined ? undefined : [...deps]
      }
      return s.value
    },
    useCallback(fn, deps) {
      const s = slotAt()
      if (!s.inited || deps === undefined || depsChanged(s.deps, deps)) {
        s.inited = true
        s.value = fn
        s.deps = deps === undefined ? undefined : [...deps]
      }
      return s.value
    },
    useRef(init) {
      const s = slotAt()
      if (!s.inited) {
        s.inited = true
        s.value = { current: init }
      }
      return s.value
    },
    useState(init) {
      const s = slotAt()
      if (!s.inited) {
        s.inited = true
        s.value = typeof init === 'function' ? (init as () => unknown)() : init
      }
      const set = (next: unknown): void => {
        const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(s.value) : next
        if (Object.is(value, s.value)) return
        s.value = value
        if (busy) dirty = true
        else commit()
      }
      return [s.value, set]
    },
    useEffect(run, deps) {
      scheduleEffect(run, deps)
    },
    useLayoutEffect(run, deps) {
      scheduleEffect(run, deps)
    },
    useId() {
      return 'r84q'
    },
  }

  function textOf(children: unknown): string {
    if (children === null || children === undefined || typeof children === 'boolean') return ''
    if (Array.isArray(children)) return children.map(textOf).join('')
    if (typeof children === 'string' || typeof children === 'number') return String(children)
    if (typeof children === 'object') return textOf((children as { props?: { children?: unknown } }).props?.children)
    return ''
  }

  function walkTree(node: unknown, path: string, out: FakeNode[]): void {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (Array.isArray(node)) {
      node.forEach((child, i) => walkTree(child, `${path}[${i}]`, out))
      return
    }
    if (typeof node === 'string' || typeof node === 'number') return
    const elNode = node as { type: unknown; key: unknown; props: AnyProps }
    if (elNode.type === R84Q_FRAGMENT) {
      walkTree(elNode.props.children, `${path}#f`, out)
      return
    }
    if (typeof elNode.type !== 'string') return
    const props = elNode.props
    if (typeof props.__ref === 'object' && props.__ref !== null) {
      ;(props.__ref as { current: unknown }).current = null
    }
    let ident: string | null = elNode.key !== null && elNode.key !== undefined ? `k:${String(elNode.key)}` : null
    if (ident === null) {
      for (const attr of IDENTITY_ATTRS) {
        if (props[attr] !== undefined) {
          ident = `${attr}:${String(props[attr])}`
          break
        }
      }
    }
    if (ident === null) ident = `tag:${elNode.type}:${path}`
    let el = elCache.get(ident)
    if (el === undefined) {
      el = makeFakeEl(elNode.type, props)
      elCache.set(ident, el)
    } else {
      const prevTransform = el.style.transform
      const nextStyle: Record<string, unknown> = { ...((props.style as Record<string, unknown> | undefined) ?? {}) }
      if (nextStyle.transform === undefined && prevTransform !== undefined) nextStyle.transform = prevTransform
      el.style = nextStyle
      el.props = props
      el.tag = elNode.type
    }
    const ref = props.__ref
    if (typeof ref === 'object' && ref !== null) (ref as { current: unknown }).current = el
    else if (typeof ref === 'function') (ref as (target: FakeEl) => void)(el)
    if (props['data-flow-canvas'] !== undefined) {
      el.clientWidth = opts.width
      el.clientHeight = opts.height
    }
    out.push({ tag: elNode.type, key: ident, props, el, text: textOf(props.children) })
    walkTree(props.children, `${path}/${ident}`, out)
  }

  function commit(): void {
    for (let guard = 0; guard < 80; guard += 1) {
      dirty = false
      cursor = 0
      busy = true
      try {
        const prevHooks = activeHooks
        activeHooks = hooks
        let tree: unknown
        try {
          tree = FlowCanvas({ ...opts })
        } finally {
          activeHooks = prevHooks
        }
        const out: FakeNode[] = []
        walkTree(tree, 'root', out)
        latestHosts = out
        for (const s of slots) {
          if (s.pending !== null) {
            const run = s.pending
            s.pending = null
            if (typeof s.cleanup === 'function') {
              s.cleanup()
              s.cleanup = null
            }
            const cleanup = run()
            if (typeof cleanup === 'function') s.cleanup = cleanup as () => void
          }
        }
      } finally {
        busy = false
      }
      if (!dirty) return
    }
    throw new Error('r84q hooks 更新未收敛（>80 轮）')
  }

  const runtime: FlowRuntime = {
    get hosts(): FakeNode[] {
      return latestHosts
    },
    canvas: () => latestHosts.find((h) => h.props['data-flow-canvas'] !== undefined)!,
    viewport: () => latestHosts.find((h) => h.props['data-flow-viewport'] !== undefined)!.el,
    card: (id: string) => latestHosts.find((h) => h.props['data-flow-node'] === id)!,
    update: (patch: Partial<MountOpts>) => {
      opts = { ...opts, ...patch }
      commit()
    },
    unmount: () => {
      for (const s of slots) {
        if (typeof s.cleanup === 'function') s.cleanup()
        s.cleanup = null
        s.pending = null
      }
    },
  }
  commit()
  return runtime
}

function withAttr(rt: FlowRuntime, attr: string): FakeNode[] {
  return rt.hosts.filter((h) => h.props[attr] !== undefined)
}

function fire(node: FakeNode, name: string, ev: AnyProps): void {
  const fn = node.props[name]
  assert.equal(typeof fn, 'function', `缺少事件处理函数 ${name}`)
  ;(fn as (event: AnyProps) => void)(ev)
}

function pointerEv(el: FakeEl, x: number, y: number, extra: AnyProps = {}): AnyProps {
  const ev: AnyProps = {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
    target: el,
    currentTarget: el,
    ...extra,
  }
  return ev
}

function keyEv(el: FakeEl, key: string, target: FakeEl = el): AnyProps {
  const ev: AnyProps = {
    key,
    target,
    currentTarget: el,
    prevented: false,
    preventDefault: () => {
      ev.prevented = true
    },
  }
  return ev
}

function mouseEv(target: FakeEl): AnyProps {
  const ev: AnyProps = {
    target,
    prevented: false,
    stopped: false,
    preventDefault: () => {
      ev.prevented = true
    },
    stopPropagation: () => {
      ev.stopped = true
    },
  }
  return ev
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/* ───────────────────────────── 11. 渲染 / 交互 / 样式（QA-17..24） ───────────────────────────── */

test('QA-R84-17 渲染：F@320 层/容器/卡片/容器级箭头/图例与布局逐项一致，平移态与 aria 完整', () => {
  const flow = fixtureF()
  const rt = mountFlowCanvas({ width: 320, height: 480, flow, onSelectTask: () => {} })
  try {
    const L = flowLayoutOf(flow, 320)
    // 结构计数（r86 黄金夹具：行高 76、行距 88）
    assert.equal(L.width, 854)
    assert.equal(L.height, 888)
    assert.equal(L.levels.length, 3)
    assert.equal(flatStages(L).length, 7)
    assert.equal(L.nodes.length, 14)
    assert.equal(L.stageLinks.length, 5)

    const section = rt.hosts.find((h) => h.props['data-region'] === 'task-flow')!
    assert.equal(section.tag, 'section')
    assert.equal(section.props[ARIA_LABEL], '依赖流程图')

    const canvas = rt.canvas()
    assert.equal(canvas.props['data-can-pan'], 'true')
    assert.equal(canvas.props['data-dragging'], 'false')
    assert.equal(canvas.props['data-resetting'], 'false')
    assert.equal(canvas.props.tabIndex, 0)
    assert.equal(canvas.props.role, 'group')
    assert.equal(
      String(canvas.props[ARIA_LABEL]),
      '依赖流程图，共 3 层（依赖层级）、7 个角色容器、14 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成；可拖动平移，方向键移动，Home 键复位',
    )
    const vp = rt.viewport()
    assert.equal(vp.style.width, 854)
    assert.equal(vp.style.height, 888)
    assert.equal(vp.props['data-flow-viewport'], true)

    // toolbar
    const toolbars = withAttr(rt, 'data-flow-toolbar')
    assert.equal(toolbars.length, 1)
    const hint = rt.hosts.find((h) => h.props['data-flow-pan-hint'] !== undefined)!
    assert.equal(hint.text, '拖动平移')
    assert.equal(hint.props.title, `方向键平移 ${FLOW_KEY_STEP}px`)
    const reset = rt.hosts.find((h) => h.props['data-flow-reset'] !== undefined)!
    assert.equal(reset.tag, 'button')
    assert.equal(reset.props.type, 'button')
    assert.equal(reset.props.disabled, true)
    assert.equal(reset.props.title, '复位视图（Home）')
    assert.equal(reset.text, '复位视图')

    // svg + markers + 每条容器级箭头
    const edges = rt.hosts.find((h) => h.props['data-flow-edges'] !== undefined)!
    assert.equal(edges.tag, 'svg')
    assert.equal(edges.props[ARIA_HIDDEN], 'true')
    assert.equal(edges.props.width, 854)
    assert.equal(edges.props.height, 888)
    assert.equal(edges.props.viewBox, '0 0 854 888')
    const markers = withAttr(rt, 'data-flow-arrow')
    assert.deepEqual(
      markers.map((m) => [m.props['data-flow-arrow'], String(m.props.id)]),
      [
        ['done', 'auto-team-flow-arrow-r84q-done'],
        ['undone', 'auto-team-flow-arrow-r84q-undone'],
      ],
    )
    assert.equal(markers[0]!.props.refX, '8')
    assert.equal(markers[0]!.props.markerUnits, 'userSpaceOnUse')
    const paths = withAttr(rt, 'data-flow-stage-link')
    assert.deepEqual(paths.map((p) => p.props['data-flow-stage-link']), L.stageLinks.map((k) => k.key))
    for (const link of L.stageLinks) {
      const p = paths.find((x) => x.props['data-flow-stage-link'] === link.key)!
      assert.equal(p.tag, 'path')
      assert.equal(p.props['data-flow-link-kind'], link.kind)
      assert.equal(p.props['data-flow-link-from'], link.fromTask)
      assert.equal(p.props['data-flow-link-to'], link.toTask)
      assert.equal(p.props['data-flow-link-from-stage'], link.fromStage)
      assert.equal(p.props['data-flow-link-to-stage'], link.toStage)
      assert.equal(p.props['data-flow-link-from-level'], String(link.fromLevel))
      assert.equal(p.props['data-flow-link-to-level'], String(link.toLevel))
      assert.equal(p.props['data-upstream-done'], link.upstreamDone ? 'true' : 'false')
      assert.equal(p.props.d, link.d)
      assert.equal(p.props.fill, 'none')
      assert.equal(p.props.markerEnd, `url(#auto-team-flow-arrow-r84q-${link.upstreamDone ? 'done' : 'undone'})`)
    }

    // 层 / 容器 / 卡片
    const flat = flatStages(L)
    const tiers = withAttr(rt, 'data-flow-tier')
    assert.deepEqual(tiers.map((t) => t.props['data-flow-tier']), L.levels.map((l) => l.key))
    const tierHeads = withAttr(rt, 'data-flow-tier-head')
    assert.equal(tierHeads.length, L.levels.length)
    L.levels.forEach((level, i) => {
      const tier = tiers[i]!
      assert.equal(tier.props['data-flow-level'], String(level.level))
      assert.deepEqual(tier.el.style, { left: 0, top: level.y, width: L.width, height: level.height })
      assert.equal(tierHeads[i]!.props[ARIA_LEVEL], 3)
      assert.equal(tierHeads[i]!.props.role, 'heading')
      assert.equal(tierHeads[i]!.text, `第 ${level.level + 1} 层`)
      assert.equal(tierHeads[i]!.props[ARIA_LABEL], `第 ${level.level + 1} 层：${level.containerCount} 个角色容器，${level.count} 个任务`)
      // 层头在本层容器之前，层行在下一层行之前
      const ti = rt.hosts.indexOf(tier)
      const hi = rt.hosts.indexOf(tierHeads[i]!)
      assert.ok(ti < hi, '层头必须在层行内')
      for (const stage of level.stages) {
        const si = rt.hosts.indexOf(rt.hosts.find((h) => h.props['data-flow-stage'] === stage.key)!)
        assert.ok(hi < si, '层内容器必须在层头之后')
        if (i + 1 < tiers.length) assert.ok(si < rt.hosts.indexOf(tiers[i + 1]!), '容器不得跨出本层行')
      }
    })

    const stageEls = withAttr(rt, 'data-flow-stage')
    assert.deepEqual(stageEls.map((s) => s.props['data-flow-stage']), flat.map((s) => s.key))
    const stageHeads = withAttr(rt, 'data-flow-stage-head')
    assert.equal(stageHeads.length, flat.length)
    const icons = withAttr(rt, 'data-flow-stage-icon')
    assert.equal(icons.length, flat.length)
    assert.deepEqual(icons.map((s) => s.props['data-icon']), flat.map((s) => s.icon))
    assert.equal(icons[0]!.props[ARIA_HIDDEN], 'true')
    for (const stage of flat) {
      const sEl = stageEls.find((s) => s.props['data-flow-stage'] === stage.key)!
      assert.equal(sEl.props['data-flow-stage-index'], String(stage.index))
      assert.equal(sEl.props['data-flow-level'], String(stage.level))
      assert.equal(sEl.props['data-flow-container-col'], String(stage.col))
      assert.deepEqual(sEl.el.style, { left: stage.x, top: stage.y - stage.level_y, width: stage.width, height: stage.height })
      const headAria = `第 ${stage.level + 1} 层角色容器：${stage.name}，共 ${stage.count} 个任务${stage.allDone ? '，全部完成' : ''}`
      const head = stageHeads.find((h) => h.props[ARIA_LABEL] === headAria)
      assert.ok(head, `缺容器头：${headAria}`)
      assert.equal(head.props.role, 'heading')
      assert.equal(head.props[ARIA_LEVEL], 4)
      assert.deepEqual(head.el.style, { width: stage.headWidth, height: stage.headHeight })
      assert.equal(head.text, `${stage.name}${stage.count > 1 ? `×${stage.count}` : ''}`)
      const nameSpan = rt.hosts.find((h) => h.props['data-flow-stage-name'] !== undefined && h.props.title === stage.name)
      assert.ok(nameSpan !== undefined || flat.some((s) => s.name === stage.name))
      const cards = rt.hosts.filter(
        (h) => h.props['data-flow-node'] !== undefined && h.props['data-flow-stage-index'] === String(stage.index),
      )
      assert.deepEqual(cards.map((c) => c.props['data-flow-node']), stage.nodes.map((c) => c.node.id))
    }
    // 名称/计数徽标文本（按 DOM 顺序）
    const nameSpans = withAttr(rt, 'data-flow-stage-name')
    assert.deepEqual(nameSpans.map((s) => s.text), flat.map((s) => s.name))
    assert.deepEqual(nameSpans.map((s) => s.props.title), flat.map((s) => s.name))
    assert.equal(nameSpans[0]!.props[ARIA_HIDDEN], 'true')
    const countSpans = withAttr(rt, 'data-flow-stage-count')
    assert.deepEqual(
      countSpans.map((s) => s.text),
      flat.filter((s) => s.count > 1).map((s) => `×${s.count}`),
    )
    assert.ok(countSpans.every((s) => s.props[ARIA_HIDDEN] === 'true'))

    // 卡片：DOM 顺序 = layout.nodes（row-major），属性/位置/文案逐项一致
    const cardsAll = withAttr(rt, 'data-flow-node')
    assert.deepEqual(cardsAll.map((c) => c.props['data-flow-node']), L.nodes.map((c) => c.node.id))
    for (const card of L.nodes) {
      const id = card.node.id
      const stage = flat.find((s) => s.index === card.stageIndex)!
      const cEl = rt.card(id)
      assert.equal(cEl.tag, 'button')
      assert.equal(cEl.props.type, 'button')
      assert.equal(cEl.props['data-status'], card.node.status)
      assert.equal(cEl.props['data-tone'], card.cell.tone)
      assert.equal(cEl.props['data-flow-stage-index'], String(card.stageIndex))
      assert.equal(cEl.props['data-flow-row'], String(card.row))
      assert.equal(cEl.props['data-flow-col'], String(card.col))
      assert.equal(cEl.props['data-member-jump'], 'unavailable')
      assert.equal(cEl.props['data-member-id'], undefined)
      assert.deepEqual(cEl.el.style, {
        left: card.x - stage.x,
        top: card.y - stage.y,
        width: card.width,
        height: card.height,
      })
      assert.ok(String(cEl.props.title).includes(card.node.title), `${id} title 含任务名`)
      assert.ok(String(cEl.props.title).includes(card.dependencySummary), `${id} title 含依赖摘要`)
      assert.ok(String(cEl.props[ARIA_LABEL]).includes(card.cell.label))
      assert.ok(String(cEl.props[ARIA_LABEL]).includes(card.dependencyTitle), `${id} aria 含依赖全量`)
      assert.ok(cEl.text.includes(card.codeText), `${id} 标题行带编号`)
      assert.ok(cEl.text.includes(card.cell.roleText))
      assert.ok(cEl.text.includes(card.cell.taskTitle))
      assert.ok(cEl.text.includes(card.dependencyText), `${id} 依赖行文案`)
      assert.ok(cEl.text.includes(card.cell.durationText))
      assert.ok(cEl.text.includes(card.cell.statusText))
      assert.ok(cEl.text.includes(card.cell.statusIcon))
      assert.ok(cEl.text.includes(card.upstream.length > 0 ? `↑${card.upstream.length}` : '无依赖'))
    }
    // 卡片子结构计数与逐项
    const roleSpans = withAttr(rt, 'data-flow-node-role')
    assert.equal(roleSpans.length, L.nodes.length)
    assert.deepEqual(roleSpans.map((s) => s.props.title), L.nodes.map((c) => c.cell.roleText))
    const titleSpans = withAttr(rt, 'data-flow-node-title')
    assert.deepEqual(titleSpans.map((s) => s.props.title), L.nodes.map((c) => c.node.title))
    assert.deepEqual(titleSpans.map((s) => s.text), L.nodes.map((c) => c.cell.taskTitle))
    const statusEls = withAttr(rt, 'data-flow-status')
    assert.deepEqual(statusEls.map((s) => s.props['data-tone']), L.nodes.map((c) => c.cell.tone))
    assert.deepEqual(statusEls.map((s) => s.text), L.nodes.map((c) => c.cell.statusIcon + c.cell.statusText))
    assert.deepEqual(statusEls.map((s) => s.props.title), L.nodes.map((c) => c.cell.statusText))
    const jumpArrows = withAttr(rt, 'data-flow-node-jump')
    assert.equal(jumpArrows.length, L.nodes.length)
    assert.ok(jumpArrows.every((s) => s.text === '↗'))
    const durationEls = rt.hosts.filter((h) => h.props['data-cell'] === 'duration')
    assert.equal(durationEls.length, L.nodes.length)
    assert.deepEqual(durationEls.map((s) => s.text), L.nodes.map((c) => c.cell.durationText))
    assert.deepEqual(durationEls.map((s) => s.props['data-duration-state']), L.nodes.map((c) => c.node.duration.state))
    const depEls = withAttr(rt, 'data-flow-dep')
    const withUp = L.nodes.filter((c) => c.upstream.length > 0)
    assert.equal(depEls.length, withUp.length)
    assert.deepEqual(depEls.map((s) => s.text), withUp.map((c) => `↑${c.upstream.length}`))
    assert.deepEqual(depEls.map((s) => s.props.title), withUp.map((c) => c.depBadgeTitle))
    assert.deepEqual(depEls.map((s) => s.props['data-pending']), withUp.map((c) => String(c.upstreamPending)))
    // r86：依赖行所有卡片都渲染（无依赖写「无依赖」）
    const depsEls = withAttr(rt, 'data-flow-deps')
    assert.equal(depsEls.length, L.nodes.length)
    assert.deepEqual(depsEls.map((s) => s.text), L.nodes.map((c) => c.dependencyText))
    assert.deepEqual(depsEls.map((s) => s.props.title), L.nodes.map((c) => c.dependencyTitle))
    assert.deepEqual(L.nodes.filter((c) => c.upstream.length === 0).map((c) => c.dependencyText), Array(5).fill('无依赖'))
    assert.equal(L.nodes.filter((c) => c.upstream.length === 0).length, 5, 'F 中 5 张根任务卡无依赖（r86 全量渲染依赖行）')
    // 标题行带自身编号 chip（data-flow-code）
    const codeEls = withAttr(rt, 'data-flow-code')
    assert.equal(codeEls.length, L.nodes.length)
    assert.deepEqual(codeEls.map((s) => s.text), L.nodes.map((c) => c.codeText))
    assert.deepEqual(codeEls.map((s) => s.props.title), L.nodes.map((c) => c.codeTitle))
    assert.deepEqual(codeEls.map((s) => s.props['data-flow-code']), L.nodes.map((c) => c.codeText))
    // 三行：title / deps / meta
    const lineEls = withAttr(rt, 'data-flow-line')
    assert.deepEqual(lineEls.map((s) => s.props['data-flow-line']), L.nodes.flatMap(() => ['title', 'deps', 'meta']))
    const seps = withAttr(rt, 'data-flow-sep')
    assert.equal(seps.length, L.nodes.length)
    assert.ok(seps.every((s) => s.text === '·' && s.props[ARIA_HIDDEN] === 'true'))

    // 图例（5 段：行/容器/相邻层说明/实线/虚线）
    const legend = rt.hosts.find((h) => h.props['data-flow-legend'] !== undefined)!
    const legendText = '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成'
    assert.equal(legend.tag, 'p')
    assert.equal(legend.props.title, legendText)
    assert.equal(legend.text, legendText)
    const levelsSpan = withAttr(rt, 'data-legend-levels')
    assert.deepEqual(levelsSpan.map((s) => [s.text, s.props['data-legend-levels']]), [['自上而下 = 依赖层级', 'rows']])
    const containersSpan = withAttr(rt, 'data-legend-containers')
    assert.deepEqual(containersSpan.map((s) => [s.text, s.props['data-legend-containers']]), [['同层同一角色的任务 = 一个角色容器', 'role']])
    const adjacentSpan = withAttr(rt, 'data-legend-adjacent')
    assert.deepEqual(adjacentSpan.map((s) => [s.text, s.props['data-legend-adjacent']]), [
      ['箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」', 'deps'],
    ])
    assert.deepEqual(withAttr(rt, 'data-legend-line').map((s) => s.props['data-legend-line']), ['solid', 'dashed'])
    assert.ok(!section.text.includes('暂无任务'))
  } finally {
    rt.unmount()
  }
})

test('QA-R84-18 退化渲染：空计划文案、单层无图例、无边无箭头图例、清空回空态', () => {
  // 空计划
  const emptyRv = mountFlowCanvas({ width: 320, height: 480, flow: flowOf([], []), onSelectTask: () => {} })
  try {
    const section = emptyRv.hosts.find((h) => h.props['data-region'] === 'task-flow')!
    assert.equal(section.props[ARIA_LABEL], '依赖流程图')
    const canvas = emptyRv.canvas()
    assert.equal(canvas.props['data-can-pan'], 'false')
    assert.equal(canvas.props['data-dragging'], 'false')
    assert.equal(canvas.props['data-resetting'], 'false')
    assert.equal(canvas.props.tabIndex, -1)
    assert.equal(canvas.props.role, 'group')
    assert.equal(canvas.props[ARIA_LABEL], '依赖流程图，暂无任务')
    const emptyP = emptyRv.hosts.find((h) => h.props['data-flow-empty'] !== undefined)!
    assert.equal(emptyP.tag, 'p')
    assert.equal(emptyP.text, '计划里还没有任务，落盘后这里会按依赖层级列出任务')
    assert.equal(withAttr(emptyRv, 'data-flow-toolbar').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-legend').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-viewport').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-edges').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-stage').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-node').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-arrow').length, 0)
    // 空态 → 有数据：量测生效，画布可用
    emptyRv.update({ flow: fixtureF() })
    assert.equal(withAttr(emptyRv, 'data-flow-empty').length, 0)
    assert.equal(emptyRv.canvas().props['data-can-pan'], 'true')
    assert.equal(emptyRv.canvas().props.tabIndex, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-node').length, 14)
    // 有数据 → 空：无残留
    emptyRv.update({ flow: flowOf([], []) })
    assert.equal(emptyRv.canvas().props[ARIA_LABEL], '依赖流程图，暂无任务')
    assert.equal(withAttr(emptyRv, 'data-flow-legend').length, 0)
    assert.equal(withAttr(emptyRv, 'data-flow-toolbar').length, 0)
  } finally {
    emptyRv.unmount()
  }

  // 单层单容器、无边：levels=1 → 无图例；width/height 都在视口内 → 不可平移 / 无 toolbar
  const oneRv = mountFlowCanvas({ width: 320, height: 480, flow: rootsFlow(1, 2), onSelectTask: () => {} })
  try {
    const OL = flowLayoutOf(rootsFlow(1, 2), 320)
    assert.equal(OL.levels.length, 1)
    assert.equal(OL.stages.length, 1)
    assert.ok(OL.width <= 320 && OL.height <= 480)
    assert.equal(withAttr(oneRv, 'data-flow-tier').length, 1)
    assert.equal(withAttr(oneRv, 'data-flow-stage').length, 1)
    assert.equal(withAttr(oneRv, 'data-flow-node').length, 2)
    assert.equal(withAttr(oneRv, 'data-flow-stage-link').length, 0)
    assert.equal(withAttr(oneRv, 'data-flow-legend').length, 0, '单层单容器无边 → 图例整条不渲染')
    assert.equal(withAttr(oneRv, 'data-flow-toolbar').length, 0, '不可平移 → 不渲染 toolbar')
    assert.equal(oneRv.canvas().props['data-can-pan'], 'false')
    assert.equal(oneRv.canvas().props.tabIndex, -1)
    assert.equal(
      oneRv.canvas().props[ARIA_LABEL],
      '依赖流程图，共 1 层（依赖层级）、1 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右',
    )
    assert.equal(oneRv.viewport().style.transform, undefined)
  } finally {
    oneRv.unmount()
  }

  // 单层多容器、无边：图例只有容器段
  const multi = flowOf([nodeOf('A', { roleId: 'a', roleName: '角色1' }), nodeOf('B', { roleId: 'b', roleName: '角色2' })])
  const mRv = mountFlowCanvas({ width: 640, height: 480, flow: multi, onSelectTask: () => {} })
  try {
    const ML = flowLayoutOf(multi, 640)
    assert.equal(ML.levels.length, 1)
    assert.equal(ML.stages.length, 2)
    assert.equal(ML.stageLinks.length, 0)
    const legend = mRv.hosts.find((h) => h.props['data-flow-legend'] !== undefined)!
    assert.equal(legend.props.title, '同层同一角色的任务 = 一个角色容器')
    assert.equal(legend.text, '同层同一角色的任务 = 一个角色容器')
    assert.equal(withAttr(mRv, 'data-legend-levels').length, 0)
    assert.equal(withAttr(mRv, 'data-legend-containers').length, 1)
    assert.equal(withAttr(mRv, 'data-legend-line').length, 0)
    assert.equal(withAttr(mRv, 'data-flow-stage-count').length, 0, 'count=1 不渲染 ×N')
  } finally {
    mRv.unmount()
  }
})

test('QA-R84-19 取消/跳过/未完成：保留卡片与容器、allDone 仅全 done、箭头按贡献边容错 upstreamDone', () => {
  const flow = flowOf(
    [
      nodeOf('A', { roleId: 'a', roleName: '角色1', status: 'done' }),
      nodeOf('B', { roleId: 'b', roleName: '角色2', status: 'cancelled' }),
      nodeOf('C', { roleId: 'c', roleName: '角色3', status: 'skipped' }),
      nodeOf('D', { roleId: 'a', roleName: '角色1', status: 'done' }),
    ],
    [edgeOf('A', 'B'), edgeOf('A', 'D', false)],
  )
  const L = flowLayoutOf(flow, 500)
  assert.equal(L.levels.length, 2)
  assert.equal(L.stageLinks.length, 2)
  const rt = mountFlowCanvas({ width: 500, height: 480, flow, onSelectTask: () => {} })
  try {
    // 四张卡都在（cancelled / skipped 不丢）
    assert.deepEqual(
      withAttr(rt, 'data-flow-node').map((c) => [c.props['data-flow-node'], c.props['data-status']]),
      L.nodes.map((c) => [c.node.id, c.node.status]),
    )
    assert.deepEqual(
      withAttr(rt, 'data-flow-node').map((c) => c.props['data-flow-node']),
      ['A', 'C', 'B', 'D'],
    )
    assert.equal(rt.card('B').props['data-status'], 'cancelled')
    assert.equal(rt.card('C').props['data-status'], 'skipped')
    // 容器 allDone：B 的容器（只有 cancelled）不是全部完成；A/C/D 的容器是
    const stageB = L.stages.find((s) => s.nodes.some((c) => c.node.id === 'B'))!
    assert.equal(stageB.allDone, false)
    assert.equal(stageB.count, 1)
    const stageA0 = L.stages.find((s) => s.nodes.some((c) => c.node.id === 'A'))!
    assert.equal(stageA0.allDone, true)
    const stageD = L.stages.find((s) => s.nodes.some((c) => c.node.id === 'D'))!
    assert.equal(stageD.allDone, true)
    const stageC = L.stages.find((s) => s.nodes.some((c) => c.node.id === 'C'))!
    assert.equal(stageC.allDone, false, '仅 skipped 不算全部完成')
    const headAria = (stage: typeof stageB): string =>
      `第 ${stage.level + 1} 层角色容器：${stage.name}，共 ${stage.count} 个任务${stage.allDone ? '，全部完成' : ''}`
    const heads = withAttr(rt, 'data-flow-stage-head')
    assert.ok(heads.some((h) => h.props[ARIA_LABEL] === headAria(stageB)))
    assert.ok(heads.some((h) => h.props[ARIA_LABEL] === headAria(stageD)))
    // B 容器头不带「全部完成」，D 容器头带
    const bHead = heads.find((h) => h.props[ARIA_LABEL] === headAria(stageB))!
    assert.ok(!String(bHead.props[ARIA_LABEL]).endsWith('全部完成'))
    const dHead = heads.find((h) => h.props[ARIA_LABEL] === headAria(stageD))!
    assert.ok(String(dHead.props[ARIA_LABEL]).endsWith('，全部完成'))

    // 容器级箭头：A→B 实线（缺省按已完成），A→D 虚线（upstreamDone=false）
    const paths = withAttr(rt, 'data-flow-stage-link')
    const pAB = paths.find((p) => p.props['data-flow-link-from'] === 'A' && p.props['data-flow-link-to'] === 'B')!
    const pAD = paths.find((p) => p.props['data-flow-link-from'] === 'A' && p.props['data-flow-link-to'] === 'D')!
    assert.equal(pAB.props['data-upstream-done'], 'true')
    assert.equal(pAB.props.markerEnd, 'url(#auto-team-flow-arrow-r84q-done)')
    assert.equal(pAD.props['data-upstream-done'], 'false')
    assert.equal(pAD.props.markerEnd, 'url(#auto-team-flow-arrow-r84q-undone)')
    // 图例含层/容器/实线/虚线
    const legend = rt.hosts.find((h) => h.props['data-flow-legend'] !== undefined)!
    const legendText19 = '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成'
    assert.equal(legend.props.title, legendText19)
    assert.equal(legend.text, legendText19)
    assert.deepEqual(withAttr(rt, 'data-legend-adjacent').map((s) => [s.text, s.props['data-legend-adjacent']]), [['箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」', 'deps']])
    // 卡片依赖徽标反映未完成上游数
    const cardD = L.nodes.find((c) => c.node.id === 'D')!
    assert.equal(cardD.upstreamPending, 1)
    assert.ok(rt.card('D').text.includes('↑1'))
    assert.ok(String(rt.card('D').props.title).includes('（1 项未完成）'))
    assert.ok(String(rt.card('D').props.title).includes(cardD.dependencySummary), 'r86：跨层/未完成依赖由卡片依赖行承载，button title 带 dependencySummary')
    assert.ok(String(rt.card('D').props[ARIA_LABEL]).includes(cardD.dependencyTitle))
    assert.equal(cardD.dependencyText, '依赖 A')
    assert.equal(cardD.dependencyTitle, '依赖 A（共 1 项，1 项未完成）')
    assert.equal(cardD.dependencySummary, '依赖 A（1 项未完成）')
    assert.equal(cardD.depBadgeTitle, '上游：A（1 项未完成）')
    assert.deepEqual(cardD.upstream, ['A'])
    assert.ok(rt.card('D').text.includes('↑1'))
    assert.ok(rt.card('D').text.includes(cardD.dependencyText), '卡片依赖行可见文本')
    assert.equal(cardD.codeText, 'D')
    assert.deepEqual(withAttr(rt, 'data-flow-dep').map((s) => [s.props['data-flow-dep'], s.text]), [[true, '↑1'], [true, '↑1']], '仅 B、D 有上游徽标 ↑1；无依赖卡片不渲染 [data-flow-dep]')
    // 箭头数量 = 容器级链接数（不是任务边数）
    assert.equal(paths.length, 2)
  } finally {
    rt.unmount()
  }
})

test('QA-R84-20 点击/跳转：可跳→onJump(memberId) 不选中；不可跳→onJump(reason)+onSelectTask 回退；无 onJump 退回选中', () => {
  const flow = flowOf([
    nodeOf('T1', { roleId: 'a', roleName: '角色1' }),
    nodeOf('T2', { roleId: 'a', roleName: '角色1' }),
    nodeOf('T3', { roleId: 'b', roleName: '角色2' }),
  ])
  const members = [
    { memberId: 'm1', name: '成员1', roleId: 'a', taskId: 'T1', taskIds: ['T1'], status: 'running', spawnedAt: 100, lastEventAt: 100 },
  ] as unknown as MemberView[]
  const jumps: AnyProps[] = []
  const selected: string[] = []
  const rt = mountFlowCanvas({
    width: 320,
    height: 480,
    flow,
    members,
    onJump: (j) => jumps.push(j),
    onSelectTask: (id) => selected.push(id),
  })
  try {
    assert.equal(rt.card('T1').props['data-member-jump'], 'available')
    assert.equal(rt.card('T1').props['data-member-id'], 'm1')
    assert.equal(rt.card('T2').props['data-member-jump'], 'unavailable')
    assert.equal(rt.card('T2').props['data-member-id'], undefined)
    assert.equal(rt.card('T3').props['data-member-jump'], 'unavailable', '别的角色没有成员')
    assert.ok(String(rt.card('T1').props.title).includes('打开子智能体会话：任务 T1（T1 · 成员1）'))
    assert.ok(String(rt.card('T1').props[ARIA_LABEL]).includes('打开子智能体会话：任务 T1（T1 · 成员1）'))
    assert.ok(String(rt.card('T2').props.title).includes('该任务还没有可跳转的成员'))
    assert.ok(!String(rt.card('T2').props[ARIA_LABEL]).includes('打开子智能体会话'))

    fire(rt.card('T1'), 'onClick', mouseEv(rt.card('T1').el))
    assert.equal(jumps.length, 1)
    assert.equal(jumps[0]!.available, true)
    assert.equal(jumps[0]!.memberId, 'm1')
    assert.deepEqual(selected, [], '可跳时不走选中兜底')
    fire(rt.card('T2'), 'onClick', mouseEv(rt.card('T2').el))
    assert.equal(jumps.length, 2)
    assert.equal(jumps[1]!.available, false)
    assert.equal(jumps[1]!.memberId, undefined)
    assert.equal(typeof jumps[1]!.reason, 'string')
    assert.deepEqual(selected, ['T2'], '不可跳时先报原因再选中任务')

    // 无 members：不可跳 → onJump + onSelectTask 都走
    jumps.length = 0
    selected.length = 0
    rt.update({ members: null })
    assert.equal(rt.card('T1').props['data-member-jump'], 'unavailable')
    fire(rt.card('T1'), 'onClick', mouseEv(rt.card('T1').el))
    assert.equal(jumps.length, 1)
    assert.equal(jumps[0]!.available, false)
    assert.equal(typeof jumps[0]!.reason, 'string')
    assert.deepEqual(selected, ['T1'])

    // 有 members 但无 onJump：可跳也退回 onSelectTask
    jumps.length = 0
    selected.length = 0
    rt.update({ members, onJump: undefined })
    assert.equal(rt.card('T1').props['data-member-jump'], 'available')
    fire(rt.card('T1'), 'onClick', mouseEv(rt.card('T1').el))
    assert.equal(jumps.length, 0)
    assert.deepEqual(selected, ['T1'])

    // closedRun：无成员时不可跳，仍把原因交给 onJump 并回退选中
    jumps.length = 0
    selected.length = 0
    rt.update({ members: null, closedRun: true, onJump: (j) => jumps.push(j) })
    assert.equal(rt.card('T1').props['data-member-jump'], 'unavailable')
    fire(rt.card('T1'), 'onClick', mouseEv(rt.card('T1').el))
    assert.equal(jumps.length, 1)
    assert.equal(jumps[0]!.available, false)
    assert.deepEqual(selected, ['T1'])
  } finally {
    rt.unmount()
  }
})

test('QA-R84-21 拖拽平移：<4px 不起手、≥4px 起手/捕获/1:1 跟手/夹紧、松手不跳、拖动后 click 只吞一次', async () => {
  const rt = mountFlowCanvas({ width: 320, height: 480, flow: fixtureF(), onSelectTask: () => {} })
  try {
    const transform = (): unknown => rt.viewport().style.transform
    const hint = rt.hosts.find((h) => h.props['data-flow-pan-hint'] !== undefined)!
    assert.equal(hint.text, '拖动平移')
    assert.equal(hint.props.title, '方向键平移 24px')
    const resetBtn = (): FakeNode => rt.hosts.find((h) => h.props['data-flow-reset'] !== undefined)!
    assert.equal(resetBtn().props.disabled, true)
    assert.equal(resetBtn().props.title, '复位视图（Home）')
    assert.equal(transform(), undefined)

    // 1) 位移 <4px：不起手、不捕获、不吞 click
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 200, 100))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 202, 102))
    assert.equal(transform(), undefined)
    assert.equal(rt.canvas().props['data-dragging'], 'false')
    assert.deepEqual(rt.canvas().el.captureCalls, [])
    fire(rt.canvas(), 'onPointerUp', pointerEv(rt.canvas().el, 202, 102))
    const plainClick = mouseEv(rt.card('T1').el)
    fire(rt.canvas(), 'onClickCapture', plainClick)
    assert.equal(plainClick.prevented, false, '<4px 不算拖动，不吞 click')

    // 2) ≥4px：起手 → 捕获 → 1:1 跟手 → 夹紧
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 200, 100))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 196, 99))
    assert.equal(transform(), 'translate3d(-4px, -1px, 0)')
    assert.equal(rt.canvas().props['data-dragging'], 'true')
    assert.deepEqual(rt.canvas().el.captureCalls, [1])
    assert.equal(resetBtn().props.disabled, false, '平移后复位按钮可点')
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 0, 0))
    assert.equal(transform(), 'translate3d(-200px, -100px, 0)')
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, -600, -500))
    assert.equal(transform(), 'translate3d(-534px, -408px, 0)', '越界夹紧到 [-534,0]×[-408,0]（r86 F@320 高 888）')
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 100, 100))
    assert.equal(transform(), 'translate3d(-100px, 0px, 0)')
    // 错 pointerId 的 move 不参与
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 400, 400, { pointerId: 9 }))
    assert.equal(transform(), 'translate3d(-100px, 0px, 0)')
    fire(rt.canvas(), 'onPointerUp', pointerEv(rt.canvas().el, 100, 100))
    assert.equal(rt.canvas().props['data-dragging'], 'false')
    assert.equal(rt.canvas().el.hasPointerCapture(1), false, '松手释放捕获')
    assert.equal(transform(), 'translate3d(-100px, 0px, 0)', '松手不跳动')
    // suppressClick 只拦一次
    const afterDrag = mouseEv(rt.card('T1').el)
    fire(rt.canvas(), 'onClickCapture', afterDrag)
    assert.equal(afterDrag.prevented, true)
    assert.equal(afterDrag.stopped, true)
    const afterDrag2 = mouseEv(rt.card('T1').el)
    fire(rt.canvas(), 'onClickCapture', afterDrag2)
    assert.equal(afterDrag2.prevented, false)
    await delay(5)
    const afterTimer = mouseEv(rt.card('T1').el)
    fire(rt.canvas(), 'onClickCapture', afterTimer)
    assert.equal(afterTimer.prevented, false)

    // 3) 非主键 / 非 primary down 不起手；拖拽中二次 down 被忽略；cancel 收尾
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 100, 100, { button: 1 }))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 0, 0))
    assert.equal(transform(), 'translate3d(-100px, 0px, 0)')
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 100, 100, { isPrimary: false }))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 0, 0))
    assert.equal(transform(), 'translate3d(-100px, 0px, 0)')
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 100, 100))
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 50, 50))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 60, 80))
    assert.equal(transform(), 'translate3d(-140px, -20px, 0)')
    assert.equal(rt.canvas().props['data-dragging'], 'true')
    fire(rt.canvas(), 'onPointerCancel', pointerEv(rt.canvas().el, 60, 80))
    assert.equal(rt.canvas().props['data-dragging'], 'false')
    assert.equal(rt.canvas().el.hasPointerCapture(1), false)
    const afterCancel = mouseEv(rt.card('T1').el)
    fire(rt.canvas(), 'onClickCapture', afterCancel)
    assert.equal(afterCancel.prevented, true, 'cancel 也算拖动过，吞一次 click')
    assert.equal(transform(), 'translate3d(-140px, -20px, 0)', 'cancel 不改平移')
  } finally {
    rt.unmount()
  }
})

test('QA-R84-22 键盘/复位：方向键 24px 逐步夹紧、Home/r/R 复位 180ms 过渡、Tab/卡片上按键忽略、双击空白复位、复位按钮焦点回画布', async () => {
  const rt = mountFlowCanvas({ width: 320, height: 480, flow: fixtureF(), onSelectTask: () => {} })
  try {
    const transform = (): unknown => rt.viewport().style.transform
    const resetBtn = (): FakeNode => rt.hosts.find((h) => h.props['data-flow-reset'] !== undefined)!
    const key = (k: string, target: FakeEl = rt.canvas().el): AnyProps => {
      const ev = keyEv(rt.canvas().el, k, target)
      fire(rt.canvas(), 'onKeyDown', ev)
      return ev
    }
    let ev = key('ArrowRight')
    assert.equal(ev.prevented, true)
    assert.equal(transform(), 'translate3d(-24px, 0px, 0)')
    key('ArrowDown')
    assert.equal(transform(), 'translate3d(-24px, -24px, 0)')
    key('ArrowLeft')
    assert.equal(transform(), 'translate3d(0px, -24px, 0)')
    key('ArrowUp')
    assert.equal(transform(), 'translate3d(0px, 0px, 0)', '回到原点即复位')
    assert.equal(rt.canvas().props['data-resetting'], 'true')
    await delay(230)
    assert.equal(rt.canvas().props['data-resetting'], 'false')
    assert.equal(resetBtn().props.disabled, true)

    // Tab 不吞；卡片上的 keydown 不影响画布平移
    ev = key('Tab')
    assert.equal(ev.prevented, false)
    key('ArrowRight')
    key('ArrowRight')
    assert.equal(transform(), 'translate3d(-48px, 0px, 0)')
    ev = key('ArrowRight', rt.card('T1').el)
    assert.equal(ev.prevented, false)
    assert.equal(transform(), 'translate3d(-48px, 0px, 0)')

    // Home / r / R 复位
    key('Home')
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    assert.equal(rt.canvas().props['data-resetting'], 'true')
    await delay(230)
    assert.equal(rt.canvas().props['data-resetting'], 'false')
    key('ArrowRight')
    key('r')
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    await delay(230)
    key('ArrowRight')
    key('R')
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    await delay(230)

    // 推到右下极限
    for (let i = 0; i < 30; i += 1) key('ArrowRight')
    assert.equal(transform(), 'translate3d(-534px, 0px, 0)')
    for (let i = 0; i < 20; i += 1) key('ArrowDown')
    assert.equal(transform(), 'translate3d(-534px, -408px, 0)')

    // 双击：卡片上不复位；空白复位
    fire(rt.canvas(), 'onDoubleClick', mouseEv(rt.card('T1').el))
    assert.equal(transform(), 'translate3d(-534px, -408px, 0)')
    fire(rt.canvas(), 'onDoubleClick', mouseEv(rt.canvas().el))
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    assert.equal(rt.canvas().props['data-resetting'], 'true')
    await delay(230)
    assert.equal(rt.canvas().props['data-resetting'], 'false')
    fire(rt.canvas(), 'onDoubleClick', mouseEv(rt.canvas().el))
    assert.equal(rt.canvas().props['data-resetting'], 'false', '未平移时双击空白无动作')

    // 复位按钮：disabled 随平移翻转、点击后焦点回画布、180ms 后复位态清除
    assert.equal(resetBtn().props.disabled, true)
    key('ArrowDown')
    key('ArrowDown')
    assert.equal(transform(), 'translate3d(0px, -48px, 0)')
    assert.equal(resetBtn().props.disabled, false)
    assert.equal(rt.canvas().el.focused, false)
    fire(resetBtn(), 'onClick', mouseEv(resetBtn().el))
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    assert.equal(rt.canvas().props['data-resetting'], 'true')
    assert.equal(rt.canvas().el.focused, true, '复位后焦点回画布')
    assert.equal(resetBtn().props.disabled, true)
    await delay(230)
    assert.equal(rt.canvas().props['data-resetting'], 'false')

    // 复位后开始新拖动：复位态清掉，180ms 后也不会被旧定时器污染
    fire(rt.canvas(), 'onPointerDown', pointerEv(rt.canvas().el, 200, 100))
    fire(rt.canvas(), 'onPointerMove', pointerEv(rt.canvas().el, 190, 100))
    assert.equal(rt.canvas().props['data-dragging'], 'true')
    assert.equal(rt.canvas().props['data-resetting'], 'false')
    assert.equal(transform(), 'translate3d(-10px, 0px, 0)')
    fire(rt.canvas(), 'onPointerUp', pointerEv(rt.canvas().el, 190, 100))
    await delay(230)
    assert.equal(rt.canvas().props['data-resetting'], 'false')
    assert.equal(rt.canvas().props['data-dragging'], 'false')
  } finally {
    rt.unmount()
  }
})

test('QA-R84-23 焦点 reveal 与数据刷新：聚焦视口外卡片自动平移不抢焦点，布局变化只夹紧不重置、能力位随边界收敛', () => {
  const flow = fixtureF()
  const rt = mountFlowCanvas({ width: 320, height: 480, flow, onSelectTask: () => {} })
  try {
    const transform = (): unknown => rt.viewport().style.transform
    const L = flowLayoutOf(flow, 320)
    assert.deepEqual(flowPanMaxOf(L.width, L.height, 320, 480), { maxX: 534, maxY: 408 })
    // Tab 到右下 T14：视口外 → 平移让它可见，但不抢焦点
    fire(rt.card('T14'), 'onFocus', {})
    assert.equal(transform(), 'translate3d(-517px, -391px, 0)')
    assert.equal(rt.canvas().el.focused, false, 'focus 回调不抢焦点')
    // 同容器、已可见的邻居 T13：不动
    fire(rt.card('T13'), 'onFocus', {})
    assert.equal(transform(), 'translate3d(-517px, -391px, 0)')
    // 左上角 T1：反向拉回可见
    fire(rt.card('T1'), 'onFocus', {})
    assert.equal(transform(), 'translate3d(-17px, -75px, 0)')
    // 键盘推到 F@320 的四角极限
    for (let i = 0; i < 30; i += 1) fire(rt.canvas(), 'onKeyDown', keyEv(rt.canvas().el, 'ArrowRight'))
    for (let i = 0; i < 20; i += 1) fire(rt.canvas(), 'onKeyDown', keyEv(rt.canvas().el, 'ArrowDown'))
    assert.equal(transform(), 'translate3d(-534px, -408px, 0)')

    // 数据刷新：加一个更深的下游 U（第 4 层）→ 高度变大 → 只夹紧不重置（pan 保持）
    const deep = flowOf(
      [...flow.nodes, nodeOf('U', { roleId: 'a', roleName: '角色1' })],
      [...flow.edges, edgeOf('T14', 'U')],
    )
    const DL = flowLayoutOf(deep, 320)
    assert.equal(DL.width, 854)
    assert.equal(DL.height, 1068)
    assert.ok(DL.height > L.height)
    rt.update({ flow: deep })
    assert.equal(transform(), 'translate3d(-534px, -408px, 0)', 'bounds 变大保持平移')
    assert.equal(withAttr(rt, 'data-flow-node').length, 15)
    assert.equal(withAttr(rt, 'data-flow-tier').length, 4)

    // 切到更窄更矮的两容器布局：夹到新边界（W 568-320=248，H 264<480 → y 0）
    const medium = rootsFlow(2, 2)
    const ML = flowLayoutOf(medium, 320)
    assert.equal(ML.width, 568)
    assert.ok(ML.height <= 480)
    rt.update({ flow: medium })
    assert.equal(transform(), 'translate3d(-248px, 0px, 0)', '变窄后只夹紧')
    assert.equal(rt.viewport().style.width, 568)
    assert.equal(rt.viewport().style.height, ML.height)

    // 切到完全放得下的单容器：夹回 0，canPan 变 false → 无 toolbar、tabIndex -1、aria 无平移后缀
    const tiny = rootsFlow(1, 2)
    const TL = flowLayoutOf(tiny, 320)
    assert.ok(TL.width <= 320 && TL.height <= 480)
    rt.update({ flow: tiny })
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    assert.equal(rt.canvas().props['data-can-pan'], 'false')
    assert.equal(rt.canvas().props.tabIndex, -1)
    assert.equal(withAttr(rt, 'data-flow-toolbar').length, 0)
    assert.equal(
      rt.canvas().props[ARIA_LABEL],
      '依赖流程图，共 1 层（依赖层级）、1 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右',
    )

    // 回到 F：边界恢复 → canPan/toolbar 回来，pan 保持 0
    rt.update({ flow })
    assert.equal(rt.canvas().props['data-can-pan'], 'true')
    assert.equal(rt.canvas().props.tabIndex, 0)
    assert.equal(withAttr(rt, 'data-flow-toolbar').length, 1)
    assert.equal(transform(), 'translate3d(0px, 0px, 0)')
    assert.equal(rt.canvas().props['data-resetting'], 'false')
  } finally {
    rt.unmount()
  }
})

test('QA-R84-24 样式与旧契约清零：task-flow 段含 r84/r86 选择器与平移/箭线/图例规则，无 font-size/overflow-x:auto/旧泳道词', () => {
  const styles = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const start = styles.indexOf('[data-region="task-flow"] [data-flow-canvas] {')
  assert.ok(start >= 0, 'styles 缺 r84 task-flow 段')
  const end = styles.indexOf('/* ── 记忆列表', start)
  assert.ok(end > start + 2000, 'task-flow 样式段边界异常')
  const seg = styles.slice(start, end)
  for (const sel of [
    '[data-region="task-flow"] [data-flow-canvas] {',
    '[data-region="task-flow"] [data-flow-canvas]:focus-visible {',
    '[data-region="task-flow"] [data-flow-canvas][data-can-pan="true"] {',
    '[data-region="task-flow"] [data-flow-canvas][data-dragging="true"] {',
    '[data-region="task-flow"] [data-flow-toolbar] {',
    '[data-region="task-flow"] [data-flow-pan-hint] {',
    '[data-region="task-flow"] [data-flow-reset] {',
    '[data-region="task-flow"] [data-flow-reset]:hover:not(:disabled) {',
    '[data-region="task-flow"] [data-flow-reset]:focus-visible {',
    '[data-region="task-flow"] [data-flow-reset]:disabled {',
    '[data-region="task-flow"] [data-flow-canvas][data-resetting="true"] [data-flow-viewport] {',
    '[data-region="task-flow"] [data-flow-viewport] {',
    '[data-region="task-flow"] [data-flow-edges] {',
    '[data-region="task-flow"] [data-flow-stage-link] {',
    '[data-region="task-flow"] [data-flow-stage-link][data-upstream-done="true"] {',
    '[data-region="task-flow"] [data-flow-arrow="done"] {',
    '[data-region="task-flow"] [data-flow-arrow="undone"] {',
    '[data-region="task-flow"] [data-flow-tier] {',
    '[data-region="task-flow"] [data-flow-tier-head] {',
    '[data-region="task-flow"] [data-flow-stage] {',
    '[data-region="task-flow"] [data-flow-stage-head] {',
    '[data-region="task-flow"] [data-flow-stage-icon] {',
    '[data-region="task-flow"] [data-flow-stage-name] {',
    '[data-region="task-flow"] [data-flow-stage-count] {',
    '[data-region="task-flow"] [data-flow-legend] {',
    '[data-region="task-flow"] [data-flow-legend] [data-legend-line="solid"] {',
    '[data-region="task-flow"] [data-flow-legend] [data-legend-line="dashed"] {',
    '[data-region="task-flow"] [data-flow-empty] {',
    // r86：三行卡片（编号 chip/角色/标题、依赖行、元信息行）与相邻层图例
    '[data-region="task-flow"] [data-flow-line="title"] {',
    '[data-region="task-flow"] [data-flow-line="title"] [data-flow-code] {',
    '[data-region="task-flow"] [data-flow-node-role] {',
    '[data-region="task-flow"] [data-flow-node-title] {',
    '[data-region="task-flow"] [data-flow-line="title"] [data-flow-sep] {',
    '[data-region="task-flow"] [data-flow-line="deps"] {',
    '[data-region="task-flow"] [data-flow-line="deps"] [data-flow-deps] {',
    '[data-region="task-flow"] [data-flow-dep] {',
    '[data-region="task-flow"] [data-flow-dep][data-pending]:not([data-pending="0"]) {',
    '[data-region="task-flow"] [data-flow-line="meta"] {',
    '[data-region="task-flow"] [data-flow-legend] [data-legend-adjacent] {',
  ]) assert.ok(seg.includes(sel), `styles 缺选择器 ${sel}`)
  for (const decl of [
    'max-height: 480px;',
    'overflow: hidden;',
    'touch-action: none;',
    'user-select: none;',
    'cursor: grab;',
    'cursor: grabbing;',
    'transition: transform 180ms ease;',
    'transition: none;',
    '@media (prefers-reduced-motion: reduce) {',
    'z-index: 2;',
    'overflow: visible;',
    'pointer-events: none;',
    'stroke-dasharray: 6 4;',
    'stroke-dasharray: none;',
    'outline: 2px solid var(--dsw-alias-state-business-primary, currentColor);',
    'opacity: 0.5;',
    'cursor: not-allowed;',
    'font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);',
    'font: var(--dsw-font-xxs-12, 12px/18px sans-serif);',
    'border-top-style: dashed;',
  ]) assert.ok(seg.includes(decl), `styles 缺声明 ${decl}`)
  // 守护：task-flow 段不许 font-size:、不许 overflow-x: auto、不许旧数据钩子/旧词
  assert.ok(!seg.includes('font-size:'), '前端样式禁用 font-size')
  assert.ok(!/\bfont:\s+(?!var\(--dsw-font-)/.test(seg), 'font 必须走宿主 font 简写 token')
  assert.ok(!seg.includes('overflow-x: auto'))
  for (const stale of ['data-flow-lane', 'data-flow-wave', 'data-flow-stage-concurrent', 'laneRoles', 'waveLayout', '上一阶段', '上一波次', '泳道', '链路']) {
    assert.ok(!seg.includes(stale), `styles 旧词残留：${stale}`)
  }

  // FlowCanvas.tsx：旧泳道词/旧数据钩子清零
  const canvas = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  for (const stale of ['data-flow-lane', 'data-flow-wave', 'laneRoles', 'waveLayout', 'data-flow-stage-concurrent', '上一阶段', '上一波次', '泳道', '角色列', '链路']) {
    assert.ok(!canvas.includes(stale), `FlowCanvas 旧词残留：${stale}`)
  }
  assert.ok(canvas.includes('data-flow-lane-index') === false)
  // r86：三行卡片与相邻层图例钩子真实存在于 FlowCanvas
  for (const hook of ['data-flow-line="title"', 'data-flow-line="deps"', 'data-flow-line="meta"', 'data-flow-code', 'data-flow-deps', 'data-flow-dep', 'data-flow-sep', 'data-legend-adjacent']) {
    assert.ok(canvas.includes(hook), `FlowCanvas 缺 r86 钩子 ${hook}`)
  }
  assert.ok(canvas.includes('data-flow-link-kind={link.kind}'), 'FlowCanvas 箭头形状来自 link.kind（r86 仅 straight/down）')

  // viewmodel.ts：flowLayoutOf 函数体旧泳道词清零（r71 注释里的历史词不在函数体内）
  const vm = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  const vmStart = vm.indexOf('export function flowLayoutOf(')
  assert.ok(vmStart >= 0)
  const vmEnd = vm.indexOf('\nexport ', vmStart + 30)
  assert.ok(vmEnd > vmStart)
  const fn = vm.slice(vmStart, vmEnd)
  assert.ok(fn.length > 2000, 'flowLayoutOf 切片长度异常')
  for (const stale of ['data-flow-lane', 'data-flow-wave', 'laneRoles', 'waveLayout', 'data-flow-stage-concurrent', '上一阶段', '上一波次', '泳道', '角色列', '链路']) {
    assert.ok(!fn.includes(stale), `flowLayoutOf 旧词残留：${stale}`)
  }
})

/** 层→容器展平，并附上所在层行 top（用于断言容器相对层行的 top）。 */
interface FlatStage {
  key: string
  index: number
  level: number
  level_y: number
  col: number
  x: number
  y: number
  width: number
  height: number
  name: string
  icon: string
  count: number
  allDone: boolean
  headWidth: number
  headHeight: number
  nodes: ReturnType<typeof flowLayoutOf>['nodes']
}

function flatStages(L: ReturnType<typeof flowLayoutOf>): FlatStage[] {
  const out: FlatStage[] = []
  for (const level of L.levels) {
    for (const stage of level.stages) {
      out.push({ ...stage, level_y: level.y })
    }
  }
  return out
}
