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
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_CARD_ROW_GAP,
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

/* ───────────────────────────── R82-01..09 r84 布局契约（依赖层级 + 角色容器） ───────────────────────────── */

test('R82→r84-01 依赖决定层级；同层同角色并一个容器、跨层同角色各成容器', () => {
  const layout = flowLayoutOf(screenshotFlow(), 296)
  assert.deepEqual(layout.levels.map((l) => l.level), [0, 1])
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:devops', 'stage:1:0:devops', 'stage:1:1:qa'])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 0, 1])
  assert.deepEqual(layout.stages.map((s) => idsOfStage(s)), [['r1', 'm1'], ['a1'], ['u2']])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1])
  assert.equal(layout.stageLinks.length, 2)
  // r1/m1 同层同角色无依赖 → 合一个容器；a1 与 r1 同角色但跨层 → 不合并。
  assert.equal(stageOf(layout, 0).key !== stageOf(layout, 1).key, true)
})

test('R82→r84-02 截图场景几何：0 层 272 宽单容器；1 层两容器并排撑宽；straight/down 连线 d', () => {
  const layout = flowLayoutOf(screenshotFlow(), 296)
  const s0 = stageOf(layout, 0)
  const s1 = stageOf(layout, 1)
  const s2 = stageOf(layout, 2)
  near(s0.width, 258, 's0 width')
  near(s0.x, 12, 's0 x')
  near(s1.width, 258, 's1 width')
  near(s1.x, 12, 's1 x')
  near(s2.width, 258, 's2 width')
  near(s2.x, 298, 's2 x')
  near(layout.width, 568, '画布宽（1 层需要 2 列 → 撑宽）')
  near(s0.height, 214, 's0 高（2 行）')
  near(s0.y, 38, 's0 y')
  near(s1.height, 126, 's1 高（1 行）')
  near(s1.y, 306, 's1 y')
  near(s2.y, 306, 's2 y')
  const r1 = cardOf(layout, 'r1')
  const m1 = cardOf(layout, 'm1')
  const a1 = cardOf(layout, 'a1')
  near(r1.x, 21, 'r1 x')
  near(r1.y, 79, 'r1 y')
  near(m1.y, 79 + 88, 'm1 y')
  near(a1.x, s1.x + 9, 'a1 x')
  near(a1.y, s1.y + 41, 'a1 y')
  assert.equal(a1.stageIndex, s1.index)
  const l1 = layout.stageLinks.find((l) => l.fromTask === 'r1' && l.toTask === 'a1')!
  assert.equal(l1.kind, 'straight')
  assert.equal(l1.d, 'M 141 252 L 141 306')
  const l2 = layout.stageLinks.find((l) => l.fromTask === 'r1' && l.toTask === 'u2')!
  assert.equal(l2.kind, 'down')
  assert.equal(l2.d, 'M 141 252 V 266 H 427 V 306')
  assert.equal(l2.fromCol, 0)
  assert.equal(l2.toCol, 1)
})

test('R82→r84-03 容器列序按角色在时间序中的首次出现；容器内按时间（无时间排末）', () => {
  const flow = flowOf([
    nodeOf('r2', { roleId: 'api', roleName: '接口', startAt: 300, endAt: 310 }),
    nodeOf('r1', { roleId: 'qa', roleName: '验收', startAt: 100, endAt: 110 }),
    nodeOf('r3', { roleId: 'api', roleName: '接口', startAt: 200, endAt: 210 }),
    nodeOf('r4', { roleId: 'qa', roleName: '验收' }),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['qa', 'api'])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1])
  assert.deepEqual(idsOfStage(layout.stages[0]!), ['r1', 'r4'])
  assert.deepEqual(idsOfStage(layout.stages[1]!), ['r3', 'r2'])
})

test('R82→r84-04 单容器几何：cols/rows/cardW/行距 88/高随宽；宽容器 2 列网格', () => {
  const flow = flowOf([
    nodeOf('a', { roleId: 'dev', roleName: '开发' }),
    nodeOf('b', { roleId: 'dev', roleName: '开发' }),
    nodeOf('c', { roleId: 'dev', roleName: '开发' }),
    nodeOf('d', { roleId: 'dev', roleName: '开发' }),
  ])
  const cases = [
    { w: 240, colW: 258, layoutW: 282, cols: 1, rows: 4, h: 390 },
    { w: 296, colW: 272, layoutW: 296, cols: 1, rows: 4, h: 390 },
    { w: 510, colW: 486, layoutW: 510, cols: 1, rows: 4, h: 390 },
    { w: 528, colW: 504, layoutW: 528, cols: 2, rows: 2, h: 214 },
    { w: 760, colW: 736, layoutW: 760, cols: 2, rows: 2, h: 214 },
  ]
  for (const c of cases) {
    const layout = flowLayoutOf(flow, c.w)
    const s = layout.stages[0]!
    near(layout.width, c.layoutW, `W=${c.w} layout.width`)
    near(s.width, c.colW, `W=${c.w} colW`)
    assert.equal(s.cols, c.cols, `W=${c.w} cols`)
    assert.equal(s.rows, c.rows, `W=${c.w} rows`)
    near(s.height, c.h, `W=${c.w} container h`)
    near(layout.height, 24 + 26 + c.h, `W=${c.w} layout h`)
    const cardW = c.cols === 2 ? (c.colW - 18 - 6) / 2 : c.colW - 18
    s.nodes.forEach((card, i) => {
      near(card.width, cardW, `W=${c.w} ${card.node.id} cardW`)
      assert.equal(card.row, Math.floor(i / c.cols))
      assert.equal(card.col, i % c.cols)
      near(card.x, s.x + 9 + card.col * (cardW + 6), `W=${c.w} ${card.node.id} x`)
      near(card.y, s.y + 41 + card.row * 88, `W=${c.w} ${card.node.id} y`)
    })
  }
})

test('R82→r84-05 多角色容器并排：放得下均分、放不下整图撑宽（不竖排不缩列）', () => {
  const flow = flowOf([
    nodeOf('a1', { roleId: 'ra', roleName: '甲', startAt: 1000, endAt: 1100 }),
    nodeOf('b1', { roleId: 'rb', roleName: '乙', startAt: 2000, endAt: 2100 }),
    nodeOf('a2', { roleId: 'ra', roleName: '甲', startAt: 3000, endAt: 3100 }),
    nodeOf('b2', { roleId: 'rb', roleName: '乙', startAt: 4000, endAt: 4100 }),
  ])
  const cases = [
    { w: 296, layoutW: 568, colW: 258, x2: 298, rows: 2, h: 214 },
    { w: 568, layoutW: 568, colW: 258, x2: 298, rows: 2, h: 214 },
    { w: 800, layoutW: 800, colW: 374, x2: 414, rows: 2, h: 214 },
    { w: 1000, layoutW: 1000, colW: 474, x2: 514, rows: 2, h: 214 },
    { w: 1060, layoutW: 1060, colW: 504, x2: 544, rows: 1, h: 126 },
  ]
  for (const c of cases) {
    const layout = flowLayoutOf(flow, c.w)
    near(layout.width, c.layoutW, `W=${c.w} layoutW`)
    near(layout.height, 24 + 26 + c.h, `W=${c.w} layoutH`)
    const [s0, s1] = [stageOf(layout, 0), stageOf(layout, 1)]
    near(s0.width, c.colW, `W=${c.w} colW`)
    near(s0.x, 12, `W=${c.w} x0`)
    near(s1.x, c.x2, `W=${c.w} x1`)
    assert.equal(s0.rows, c.rows, `W=${c.w} rows`)
    assert.equal(s1.rows, c.rows, `W=${c.w} rows`)
    near(s0.height, c.h, `W=${c.w} h`)
  }
})

test('R82→r84-06 连线 routing：同层环不画线（r86 只连相邻层）、相邻层直下 straight/down', () => {
  const cyc = flowLayoutOf(
    flowOf(
      [nodeOf('a', { roleId: 'api', roleName: '接口' }), nodeOf('b', { roleId: 'qa', roleName: '验收' })],
      [edge('a', 'b'), edge('b', 'a')],
    ),
    800,
  )
  assert.deepEqual(cyc.levels.map((l) => l.level), [0], '环上节点同在 0 层')
  assert.equal(cyc.stageLinks.length, 0, 'r86：同层依赖（环）只在卡片「依赖 …」体现，不画 path')
  // 两个父在不同列、主父取列小者：c 归 api 列 → api→c straight、ui→c down。
  const fork = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'api', roleName: '接口' }),
        nodeOf('d', { roleId: 'ui', roleName: '页面' }),
        nodeOf('c', { roleId: 'qa', roleName: '验收' }),
      ],
      [edge('a', 'c'), edge('d', 'c')],
    ),
    800,
  )
  assert.deepEqual(fork.stages.map((s) => [s.level, s.col]), [[0, 0], [0, 1], [1, 0]])
  assert.equal(stageOf(fork, 2).mainKey, stageOf(fork, 0).key)
  assert.equal(linkOf(fork, 'stage:0:0:api->stage:1:0:qa').kind, 'straight')
  assert.equal(linkOf(fork, 'stage:0:1:ui->stage:1:0:qa').kind, 'down')
})

test('R82→r84-07 跨列 down 走间隙走廊；同列 straight 直线；跨层不画线', () => {
  const fork = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'api', roleName: '接口' }),
        nodeOf('d', { roleId: 'ui', roleName: '页面' }),
        nodeOf('c', { roleId: 'qa', roleName: '验收' }),
      ],
      [edge('a', 'c'), edge('d', 'c')],
    ),
    800,
  )
  near(fork.width, 800, 'fork width')
  near(fork.height, 356, 'fork height')
  assert.equal(
    linkOf(fork, 'stage:0:1:ui->stage:1:0:qa').d,
    'M 601 164 V 178 H 199 V 218',
  )
  assert.equal(
    linkOf(fork, 'stage:0:0:api->stage:1:0:qa').d,
    'M 199 164 L 199 218',
  )
  const chain = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'api', roleName: '接口' }),
        nodeOf('b', { roleId: 'qa', roleName: '验收' }),
        nodeOf('c', { roleId: 'pm', roleName: '产品' }),
      ],
      [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')],
      ),
    296,
  )
  assert.equal(chain.stageLinks.length, 2, 'r86：只保留相邻层两条（a→b、b→c），跨层 a→c 不画线')
  assert.deepEqual(chain.stageLinks.map((l) => [l.fromTask, l.toTask, l.kind, l.d]), [
    ['a', 'b', 'straight', 'M 148 164 L 148 218'],
    ['b', 'c', 'straight', 'M 148 344 L 148 398'],
  ])
  assert.equal(chain.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false, '不存在跨层或同层 path')
  assert.deepEqual(cardOf(chain, 'c').upstream, ['b', 'a'], '跨层边仍记入依赖标签（按入边顺序）')
  assert.equal(cardOf(chain, 'c').upstreamPending, 0)
})

test('R82→r84-08 edges 缺失/非法/空输出一致；无时间/角色键回退不丢卡；不修改入参', () => {
  const nodes = [
    nodeOf('a', { roleId: '  dev  ', roleName: ' 开发 ' }),
    nodeOf('b', { roleId: 'dev', roleName: '开发' }),
    nodeOf('c', { roleId: '   ', roleName: '验收' }),
    nodeOf('d', { roleName: '   ' }),
  ]
  const base = flowLayoutOf({ nodes, edges: [], columns: 1, rows: 1 }, 800)
  for (const odd of [undefined, null, 'x', 42, {}] as unknown[]) {
    const layout = flowLayoutOf({ nodes, edges: odd as FlowEdgeView[], columns: 1, rows: 1 }, 800)
    assert.deepEqual(layout, base, `edges=${String(odd)} 与空 edges 输出一致`)
  }
  assert.equal(base.stages.length, 3, 'dev 合并、验收、兜底角色')
  assert.deepEqual(base.stages.map((s) => s.roleKey), ['dev', '验收', FLOW_ROLE_FALLBACK])
  assert.deepEqual(base.stages.map((s) => s.nodes.length), [2, 1, 1])
  assert.equal(base.stageLinks.length, 0)
  const frozen = JSON.stringify(nodes)
  flowLayoutOf({ nodes, edges: [], columns: 1, rows: 1 }, 800)
  assert.equal(JSON.stringify(nodes), frozen)
  assert.equal(flowLayoutOf({ nodes, edges: [], columns: 1, rows: 1 }, 800).width, 24 + 3 * 258 + 2 * 28)
})

test('R82→r84-09 cancelled/skipped 留在容器内；allDone 仅全 done；边过滤与 upstream 原序', () => {
  const flow = flowOf([
    nodeOf('a', { roleId: 'dev', roleName: '开发', status: 'done' }),
    nodeOf('b', { roleId: 'dev', roleName: '开发', status: 'cancelled' }),
    nodeOf('c', { roleId: 'dev', roleName: '开发', status: 'skipped' }),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.stages.length, 1)
  assert.equal(layout.stages[0]!.count, 3)
  assert.equal(layout.stages[0]!.allDone, false)
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.status), ['done', 'cancelled', 'skipped'])
  const allDone = flowLayoutOf(
    flowOf([
      nodeOf('x', { roleId: 'dev', roleName: '开发', status: 'done' }),
      nodeOf('y', { roleId: 'dev', roleName: '开发', status: 'done' }),
    ]),
    800,
  )
  assert.equal(allDone.stages[0]!.allDone, true)

  const g = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'api', roleName: '接口' }),
        nodeOf('b', { roleId: 'qa', roleName: '验收' }),
        nodeOf('c', { roleId: 'ui', roleName: '页面' }),
        nodeOf('d', { roleId: 'pm', roleName: '产品' }),
      ],
      [edge('a', 'a'), edge('zz', 'a'), edge('a', 'b'), edge('a', 'b'), edge('a', 'c', false), edge('b', 'd')],
    ),
    800,
  )
  assert.deepEqual(g.stages.map((s) => s.key), ['stage:0:0:api', 'stage:1:0:qa', 'stage:1:1:ui', 'stage:2:0:pm'])
  assert.deepEqual(g.stageLinks.map((l) => l.kind), ['straight', 'down', 'straight'], '自环与悬空边被过滤、重复边折叠')
  assert.deepEqual(cardOf(g, 'b').upstream, ['a'], 'upstream 按 id 去重（r86）')
  assert.equal(cardOf(g, 'b').upstreamPending, 0)
  assert.deepEqual(cardOf(g, 'c').upstream, ['a'])
  assert.equal(cardOf(g, 'c').upstreamPending, 1, '边 upstreamDone=false → 计入 pending')
  assert.deepEqual(cardOf(g, 'd').upstream, ['b'])
})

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

test('R82→r84-13 渲染：依赖流程 aria/空态/画布属性/视口尺寸/容器内卡片/无旧文案', () => {
  // 空态：只有一个只读画布容器 + p[data-flow-empty]。
  const emptyNodes = renderFlow(flowOf([]))
  const emptySection = emptyNodes.find((n) => n.type === 'section')!
  assert.equal(emptySection.props[ARIA_LABEL], '依赖流程图')
  const emptyP = emptyNodes.find((n) => n.props['data-flow-empty'] !== undefined)!
  assert.equal(textOf(emptyP.props.children), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  const emptyCanvas = byAttr(emptyNodes, 'data-flow-canvas')
  assert.equal(emptyCanvas.length, 1)
  assert.equal(emptyCanvas[0]!.props[ARIA_LABEL], '依赖流程图，暂无任务')
  assert.equal(emptyCanvas[0]!.props.tabIndex, -1)
  assert.equal(byAttr(emptyNodes, 'data-flow-toolbar').length, 0)
  assert.equal(byAttr(emptyNodes, 'data-flow-legend').length, 0)
  assert.equal(byAttr(emptyNodes, 'data-flow-tier').length, 0)

  // 非空（静态渲染：size=0 → FLOW_DEFAULT_WIDTH=296，canPan=false）
  const nodes = renderFlow(screenshotFlow())
  const canvas = byAttr(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(canvas.props['data-dragging'], 'false')
  assert.equal(canvas.props['data-resetting'], 'false')
  const label = String(canvas.props[ARIA_LABEL])
  assert.equal(
    label,
    '依赖流程图，共 2 层（依赖层级）、3 个角色容器、4 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  assert.equal(label.includes('可拖动平移'), false, 'canPan=false 时不带平移后缀')

  const viewport = byAttr(nodes, 'data-flow-viewport')[0]!
  const vstyle = viewport.props.style as Record<string, unknown>
  assert.equal(vstyle.width, 568)
  assert.equal(vstyle.height, 444)
  assert.equal(byAttr(nodes, 'data-flow-toolbar').length, 0)
  assert.equal(byAttr(nodes, 'data-flow-reset').length, 0)

  const tiers = byAttr(nodes, 'data-flow-tier')
  assert.equal(tiers.length, 2)
  assert.deepEqual(tiers.map((t) => t.props['data-flow-level']), ['0', '1'])
  const tierHeads = byAttr(nodes, 'data-flow-tier-head')
  assert.equal(tierHeads.length, 2)
  assert.equal(textOf(tierHeads[0]!.props.children), '第 1 层')
  assert.equal(tierHeads[1]!.props[ARIA_LABEL], '第 2 层：2 个角色容器，2 个任务')

  const cardNodes = byAttr(nodes, 'data-flow-node')
  assert.equal(cardNodes.length, 4)
  const r1 = cardNodes.find((n) => n.props['data-flow-node'] === 'r1')!
  const m1 = cardNodes.find((n) => n.props['data-flow-node'] === 'm1')!
  const a1 = cardNodes.find((n) => n.props['data-flow-node'] === 'a1')!
  const u2 = cardNodes.find((n) => n.props['data-flow-node'] === 'u2')!
  for (const card of [r1, m1]) {
    assert.equal(card.props['data-flow-stage-index'], '0')
    assert.equal(card.props['data-flow-col'], '0')
  }
  for (const card of [r1, m1, a1, u2]) {
    const st = card.props.style as Record<string, unknown>
    assert.equal(st.width, 240)
    assert.equal(st.height, 76)
    assert.equal(st.left, 9)
  }
  assert.deepEqual([r1, m1].map((n) => (n.props.style as Record<string, unknown>).top), [41, 129])
  assert.equal((a1.props.style as Record<string, unknown>).top, 41)
  assert.equal(a1.props['data-flow-stage-index'], '1')
  assert.equal(u2.props['data-flow-stage-index'], '2')
  assert.equal(a1.props['data-flow-col'], '0')
  assert.equal(u2.props['data-flow-col'], '0', 'data-flow-col 是容器内网格列号，不是全局列号')

  const heads = byAttr(nodes, 'data-flow-stage-head')
  assert.equal(heads.length, 3)
  assert.equal(heads[0]!.props[ARIA_LABEL], '第 1 层角色容器：DevOps 工程师，共 2 个任务，全部完成')
  assert.equal(heads[1]!.props[ARIA_LABEL], '第 2 层角色容器：DevOps 工程师，共 1 个任务，全部完成')
  assert.equal(heads[2]!.props[ARIA_LABEL], '第 2 层角色容器：测试，共 1 个任务，全部完成')
  assert.equal(byAttr(nodes, 'data-legend-containers')[0]!.props.children, '同层同一角色的任务 = 一个角色容器')
  const legendP = byAttr(nodes, 'data-flow-legend')[0]!
  assert.equal(
    legendP.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )

  // 旧契约文案清零
  const source = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const rendered = JSON.stringify(nodes.map((n) => n.props)) + textOf(canvas.props.children)
  for (const old of ['角色列', '角色流程', '链路流程', '按链路列出任务', '并排的多条链路', '同角色的任务在同一列']) {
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
    '依赖流程图',
    '第 ${level.level + 1} 层',
    '同层同一角色的任务 = 一个角色容器',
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
  for (const old of ['角色列', '角色流程', '链路流程', '按链路列出任务', '并排的多条链路', '同角色的任务在同一列']) {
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
  assert.deepEqual(l2.stageLinks.map((l) => l.fromTask), ['r1', 'r1'], '容器对按首现顺序')
  assert.deepEqual(l2.stageLinks.map((l) => l.toCol), [1, 0], '反转边序只影响 link 顺序，不影响容器几何')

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
  assert.equal(messy.stages.reduce((n, st) => n + st.nodes.length, 0), 5, '每个任务恰在一个容器里')
  for (const c of messy.nodes) {
    assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y))
  }
  for (const st of messy.stages) assert.ok(Number.isFinite(st.x) && Number.isFinite(st.y))
})
