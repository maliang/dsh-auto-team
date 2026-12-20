/**
 * r82 · QA 独立验收：角色泳道纵向单列 + 画布拖拽平移。
 *
 * 口径：docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md
 * 夹具全部独立（r82q-*），不复用实现方测试的夹具/断言；
 * 除布局纯函数外，另用自建的最小 React hooks + 假 DOM 运行时真实调用
 * FlowCanvas 的事件处理器（不是只 grep 源码），锁拖拽阈值、点击抑制、
 * 夹紧、复位、键盘、aria/光标。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_DRAG_THRESHOLD,
  FLOW_KEY_STEP,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_ROLE_FALLBACK,
  clampFlowPan,
  flowDragMoved,
  flowLayoutOf,
  flowPanByKey,
  flowPanMaxOf,
} from '../src/client/viewmodel.ts'
import type { FlowLayout } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 独立夹具（r82q-*） ───────────────────────────── */

interface QSpec {
  id: string
  roleId?: string
  roleName?: string
  start?: number
  end?: number
  status?: TaskStatus
}

function qnode(s: QSpec): FlowNodeView {
  const node: FlowNodeView = {
    id: s.id,
    title: `任务 ${s.id}`,
    status: s.status ?? 'done',
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration:
      s.start === undefined
        ? { state: 'not-started', text: '—' }
        : {
            state: 'done',
            text: '1 分钟',
            startAt: s.start,
            ...(s.end === undefined ? {} : { endAt: s.end, ms: s.end - s.start }),
          },
  }
  if (s.roleId !== undefined) node.roleId = s.roleId
  if (s.roleName !== undefined) node.roleName = s.roleName
  return node
}

function qedge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function qlayout(specs: QSpec[], edges: unknown, width: number): FlowLayout {
  const flow = { nodes: specs.map(qnode), edges, columns: 1, rows: 1 } as unknown as FlowView
  return flowLayoutOf(flow, width)
}

const DEVOPS = { roleId: 'r82q-devops', roleName: 'DevOps 工程师' }
const QA_ROLE = { roleId: 'r82q-qa', roleName: '测试' }
const FE = { roleId: 'r82q-fe', roleName: '前端' }
const BE = { roleId: 'r82q-be', roleName: '后端' }
const PM = { roleId: 'r82q-pm', roleName: '产品' }
const AUDIT = { roleId: 'r82q-audit', roleName: '验收' }

function idsOfStage(stage: { nodes: { node: FlowNodeView }[] }): string[] {
  return stage.nodes.map((c) => c.node.id)
}

function cardIn(layout: FlowLayout, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card, `应存在卡片 ${id}`)
  return card
}

function stageRoles(layout: FlowLayout): string[] {
  return layout.stages.map((s) => (s.roleId ?? s.name))
}

function near(actual: number, expected: number, what: string, eps = 0.011): void {
  assert.equal(Number.isFinite(actual) && Math.abs(actual - expected) <= eps, true, `${what}：期望 ${expected}，实际 ${actual}`)
}

/** 截图场景（plan 顺序：两个 DevOps 根 r1/m1，r1 分叉出 DevOps 的 a1 与 QA 的 u2）。 */
function screenshotSpecs(): QSpec[] {
  return [
    { id: 'r1', ...DEVOPS, start: 1_000, end: 1_100 },
    { id: 'm1', ...DEVOPS, start: 2_000, end: 2_100 },
    { id: 'a1', ...DEVOPS, start: 3_000, end: 3_100 },
    { id: 'u2', ...QA_ROLE, start: 4_000, end: 4_100 },
  ]
}
const SHOT_EDGES = [qedge('r1', 'a1'), qedge('r1', 'u2')]

/** 单角色 n 张卡（默认 done）。 */
function oneRole(id: string, n: number): QSpec[] {
  return Array.from({ length: n }, (_, i) => ({ id: `${id}${i + 1}`, ...DEVOPS, start: 1_000 * (i + 1), end: 1_000 * (i + 1) + 100 }))
}

/* ───────────────────────────── QA-R82-01..09 r84 布局（依赖层级 + 角色容器） ───────────────────────────── */

test('QA-R82→r84-01 截图场景：r1/m1 同层同容器、a1 跨层另容器、u2 同层另角色容器；几何字面量', () => {
  const layout = qlayout(screenshotSpecs(), SHOT_EDGES, 296)
  assert.deepEqual(layout.levels.map((l) => l.level), [0, 1])
  assert.deepEqual(layout.stages.map((s) => s.key), [
    `stage:0:0:${DEVOPS.roleId}`,
    `stage:1:0:${DEVOPS.roleId}`,
    `stage:1:1:${QA_ROLE.roleId}`,
  ])
  assert.deepEqual(layout.stages.map((s) => [s.level, s.col]), [[0, 0], [1, 0], [1, 1]])
  assert.deepEqual(layout.stages.map(idsOfStage), [['r1', 'm1'], ['a1'], ['u2']])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1])
  // W=296：K=2 → 需要 544、只有 272 → 整图撑宽到 568，两个容器各 258。
  near(layout.width, 568, 'layout.width')
  near(layout.stages[0]!.x, 12, 's0.x')
  near(layout.stages[0]!.width, 258, 's0.w')
  near(layout.stages[1]!.x, 12, 's1.x')
  near(layout.stages[1]!.width, 258, 's1.w')
  near(layout.stages[2]!.x, 298, 's2.x')
  near(layout.stages[0]!.height, 214, '0 层容器 2 行高')
  near(layout.stages[0]!.y, 38, 's0.y')
  near(layout.stages[1]!.y, 306, 's1.y')
  near(layout.stages[2]!.y, 306, 's2.y')
  near(layout.height, 24 + (26 + 214) + 28 + (26 + 126), 'layout.height')
  const r1 = cardIn(layout, 'r1')
  const m1 = cardIn(layout, 'm1')
  const a1 = cardIn(layout, 'a1')
  near(r1.x, 21, 'r1.x')
  near(r1.y, 79, 'r1.y')
  near(m1.y, 79 + 88, 'm1.y')
  near(a1.x, 21, 'a1.x')
  near(a1.y, 347, 'a1.y')
  assert.equal(layout.stageLinks.length, 2)
  const l1 = layout.stageLinks.find((l) => l.toTask === 'a1')!
  assert.equal(l1.kind, 'straight')
  assert.equal(l1.d, 'M 141 252 L 141 306')
  const l2 = layout.stageLinks.find((l) => l.toTask === 'u2')!
  assert.equal(l2.kind, 'down')
  assert.equal(l2.d, 'M 141 252 V 266 H 427 V 306')
})

test('QA-R82→r84-02 依赖形状：链式逐层拆容器、同层同主父角色合并、diamond 容器级箭头去重、环 finite', () => {
  // 链式同角色 A→B→C：每层一个容器（同角色跨层不合并）。
  const chain = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...FE }, { id: 'c', ...FE } ],
    [ qedge('a', 'b'), qedge('b', 'c') ],
    800,
  )
  assert.deepEqual(chain.stages.map((s) => s.level), [0, 1, 2])
  assert.deepEqual(chain.stages.map(idsOfStage), [['a'], ['b'], ['c']])
  assert.deepEqual(chain.stageLinks.map((l) => l.kind), ['straight', 'straight'])
  // 分叉 A→B、A→C，B/C 同角色且同主父 → 同一容器。
  const fork = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE }, { id: 'c', ...QA_ROLE } ],
    [ qedge('a', 'b'), qedge('a', 'c') ],
    800,
  )
  assert.equal(fork.stages.length, 2)
  assert.deepEqual(idsOfStage(fork.stages[1]!), ['b', 'c'])
  assert.equal(fork.stageLinks.length, 1)
  assert.deepEqual(fork.stageLinks[0]!.edges, ['a->b', 'a->c'])
  // diamond A→B/C→D：B/C 同层同角色同主父合并；容器级箭头 4 条边折 2 条。
  const diamond = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE }, { id: 'c', ...QA_ROLE }, { id: 'd', ...PM } ],
    [ qedge('a', 'b'), qedge('a', 'c'), qedge('b', 'd'), qedge('c', 'd') ],
    800,
  )
  assert.deepEqual(diamond.stages.map((s) => s.level), [0, 1, 2])
  assert.deepEqual(diamond.stages.map(idsOfStage), [['a'], ['b', 'c'], ['d']])
  assert.equal(diamond.stageLinks.length, 2)
  assert.deepEqual(diamond.stageLinks[0]!.edges, ['a->b', 'a->c'])
  assert.deepEqual(diamond.stageLinks[1]!.edges, ['b->d', 'c->d'])
  // 环 A→B→A：两节点同在 0 层，各自容器；r86 同层依赖不画线，不抛错不死循环。
  const cyc = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE } ],
    [ qedge('a', 'b'), qedge('b', 'a') ],
    800,
  )
  assert.deepEqual(cyc.stages.map((s) => s.level), [0, 0])
  assert.equal(cyc.stageLinks.length, 0, 'r86：同层依赖只在卡片标签体现，无 path')
  // 缺 edges 字段 → 全部 0 层按角色分组。
  const missing = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE }, { id: 'c', ...FE } ],
    undefined,
    800,
  )
  assert.equal(missing.levels.length, 1)
  assert.deepEqual(missing.stages.map((s) => s.roleKey), [FE.roleId, QA_ROLE.roleId])
  assert.deepEqual(missing.stages.map(idsOfStage), [['a', 'c'], ['b']])
})

test('QA-R82→r84-03 并列 A/B → 同角色 C：C1/C2 按主父容器分属两列不合并（r82 同角色一列已撤销）', () => {
  const layout = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...BE }, { id: 'c1', ...QA_ROLE }, { id: 'c2', ...QA_ROLE } ],
    [ qedge('a', 'c1'), qedge('b', 'c2') ],
    860,
  )
  assert.equal(layout.levels.length, 2)
  assert.equal(layout.stages.length, 4)
  const api = layout.stages[0]!
  const ui = layout.stages[1]!
  const q1 = layout.stages[2]!
  const q2 = layout.stages[3]!
  assert.deepEqual([api.col, ui.col], [0, 1])
  assert.deepEqual([q1.roleKey, q2.roleKey], [QA_ROLE.roleId, QA_ROLE.roleId])
  assert.deepEqual([q1.level, q1.col], [1, 0])
  assert.deepEqual([q2.level, q2.col], [1, 1])
  assert.equal(q1.mainKey, api.key)
  assert.equal(q2.mainKey, ui.key)
  assert.deepEqual(idsOfStage(q1), ['c1'])
  assert.deepEqual(idsOfStage(q2), ['c2'])
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['straight', 'straight'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromTask, l.toTask]), [['a', 'c1'], ['b', 'c2']])
})

test('QA-R82→r84-04 容器列序 = 角色在时间序中的首次出现；容器内按 startAt→endAt→计划序、无时间排末', () => {
  const layout = qlayout(
    [
      { id: 'x2', ...BE, start: 300, end: 310 },
      { id: 'x1', ...QA_ROLE, start: 100, end: 110 },
      { id: 'x3', ...BE, start: 200, end: 210 },
      { id: 'x4', ...QA_ROLE },
    ],
    [],
    800,
  )
  assert.deepEqual(layout.stages.map((s) => s.roleKey), [QA_ROLE.roleId, BE.roleId])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1])
  assert.deepEqual(layout.stages.map(idsOfStage), [['x1', 'x4'], ['x3', 'x2']])
  // 同刻按 endAt 再按计划序。
  const same = qlayout(
    [
      { id: 's1', ...FE, start: 100, end: 500 },
      { id: 's2', ...FE, start: 100, end: 200 },
      { id: 's3', ...FE, start: 100, end: 200 },
    ],
    [],
    800,
  )
  assert.deepEqual(idsOfStage(same.stages[0]!), ['s2', 's3', 's1'])
})

test('QA-R82→r84-05 单容器骨架：y=41+88i、H=38+88·rows、整图高 24+26+H；宽容器两列网格；空计划', () => {
  for (const c of [
    { w: 240, layoutW: 282, colW: 258, cols: 1, rows: 3, cardW: 240 },
    { w: 296, layoutW: 296, colW: 272, cols: 1, rows: 3, cardW: 254 },
    { w: 760, layoutW: 760, colW: 736, cols: 2, rows: 2, cardW: 356 },
  ]) {
    const layout = qlayout(oneRole('r', 3), [], c.w)
    const s = layout.stages[0]!
    assert.equal(layout.stages.length, 1, `W=${c.w} 单容器`)
    near(layout.width, c.layoutW, `W=${c.w} layout.width`)
    near(s.width, c.colW, `W=${c.w} colW`)
    assert.equal(s.cols, c.cols, `W=${c.w} cols`)
    assert.equal(s.rows, c.rows, `W=${c.w} rows`)
    const h = 38 + 88 * c.rows
    near(s.height, h, `W=${c.w} container h`)
    near(layout.height, 24 + 26 + h, `W=${c.w} layout h`)
    s.nodes.forEach((card, i) => {
      near(card.width, c.cardW, `W=${c.w} ${card.node.id} cardW`)
      assert.equal(card.row, Math.floor(i / c.cols))
      assert.equal(card.col, i % c.cols)
      near(card.x, s.x + 9 + card.col * (c.cardW + 6), `W=${c.w} ${card.node.id} x`)
      near(card.y, s.y + 41 + card.row * 88, `W=${c.w} ${card.node.id} y`)
    })
  }
  const empty = qlayout([], [], 800)
  assert.deepEqual([empty.levels.length, empty.stages.length, empty.nodes.length, empty.stageLinks.length], [0, 0, 0, 0])
  assert.equal(empty.width, 800)
  assert.equal(empty.height, 0)
})

test('QA-R82→r84-06 多角色并排：W=860 三容器均分 260；放不下整图撑宽到 854（不竖排不缩列）；四容器 1200 均分', () => {
  const three = (): QSpec[] => [
    { id: 'f1', ...FE, start: 1000, end: 1100 },
    { id: 'b1', ...BE, start: 2000, end: 2100 },
    { id: 'q1', ...QA_ROLE, start: 3000, end: 3100 },
  ]
  const l860 = qlayout(three(), [], 860)
  assert.equal(l860.stages.length, 3)
  assert.equal(l860.levels.length, 1)
  near(l860.width, 860, '860 均分不撑宽')
  near(l860.stages[0]!.width, 260, 'colW=(836-56)/3=260')
  near(l860.stages[0]!.x, 12, 'x0')
  near(l860.stages[1]!.x, 300, 'x1=12+260+28')
  near(l860.stages[2]!.x, 588, 'x2')
  near(l860.height, 24 + 26 + 126, 'height')
  const l829 = qlayout(three(), [], 829)
  near(l829.width, 24 + 3 * 258 + 2 * 28, '829 放不下 → 撑宽 854')
  near(l829.stages[0]!.width, 258, '放不下 colW=258')
  near(l829.stages[1]!.x, 298, 'x=12+258+28')
  near(l829.stages[2]!.x, 584, 'x2')
  const four = qlayout(
    [
      { id: 'f1', ...FE, start: 1000 },
      { id: 'b1', ...BE, start: 2000 },
      { id: 'q1', ...QA_ROLE, start: 3000 },
      { id: 'p1', ...PM, start: 4000 },
    ],
    [],
    1200,
  )
  near(four.width, 1200, '1200 均分')
  near(four.stages[0]!.width, 273, 'colW=(1176-84)/4=273')
  near(four.stages[1]!.x, 313, 'x1')
  near(four.stages[2]!.x, 614, 'x2')
  near(four.stages[3]!.x, 915, 'x3')
})

test('QA-R82→r84-07 连线：直下/环 same；自环/悬空/重复边过滤；upstreamDone 取边；upstream 原序计 pending', () => {
  const layout = qlayout(
    [
      { id: 'a', ...FE },
      { id: 'b', ...QA_ROLE },
      { id: 'c', ...PM },
    ],
    [ qedge('a', 'a'), qedge('zz', 'a'), qedge('a', 'b', false), qedge('a', 'b', true), qedge('a', 'c', true), qedge('b', 'c', false) ],
    800,
  )
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromTask, l.toTask, l.kind]), [
    ['a', 'b', 'straight'],
    ['b', 'c', 'straight'],
  ])
  assert.equal(layout.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false, 'r86：跨层 a→c 不画线')
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [false, false], '取贡献边 upstreamDone !== false')
  assert.deepEqual(layout.stageLinks[0]!.edges, ['a->b'], '重复边只留首条')
  assert.deepEqual(cardIn(layout, 'b').upstream, ['a'], 'upstream 按 id 去重（r86）')
  assert.equal(cardIn(layout, 'b').upstreamPending, 1, '首条 false 计 1 项未完成')
  assert.deepEqual(cardIn(layout, 'c').upstream, ['a', 'b'])
  assert.equal(cardIn(layout, 'c').upstreamPending, 1, 'a→c true + b→c false → 1 项未完成')
  const cyc = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE } ],
    [ qedge('a', 'b'), qedge('b', 'a') ],
    800,
  )
  assert.equal(cyc.stageLinks.length, 0, 'r86：同层环不画线')
})

test('QA-R82→r84-08 跨列 down 走源层下方走廊、同列 straight 直线；跨层不画线', () => {
  const fork = qlayout(
    [ { id: 'a', ...FE }, { id: 'd', ...BE }, { id: 'c', ...QA_ROLE } ],
    [ qedge('a', 'c'), qedge('d', 'c') ],
    800,
  )
  assert.deepEqual(fork.stages.map((s) => [s.level, s.col]), [[0, 0], [0, 1], [1, 0]])
  near(fork.height, 356, 'fork height')
  const down = fork.stageLinks.find((l) => l.kind === 'down')!
  assert.deepEqual([down.fromTask, down.toTask, down.fromCol, down.toCol], ['d', 'c', 1, 0])
  assert.equal(down.d, 'M 601 164 V 178 H 199 V 218')
  const straight = fork.stageLinks.find((l) => l.kind === 'straight')!
  assert.equal(straight.d, 'M 199 164 L 199 218')

  const chain = qlayout(
    [ { id: 'a', ...FE }, { id: 'b', ...QA_ROLE }, { id: 'c', ...PM } ],
    [ qedge('a', 'b'), qedge('b', 'c'), qedge('a', 'c') ],
    296,
  )
  assert.equal(chain.stageLinks.length, 2, 'r86：只保留相邻层两条（a→b、b→c）')
  assert.deepEqual(chain.stageLinks.map((l) => [l.fromTask, l.toTask, l.kind, l.d]), [
    ['a', 'b', 'straight', 'M 148 164 L 148 218'],
    ['b', 'c', 'straight', 'M 148 344 L 148 398'],
  ])
  assert.equal(chain.stageLinks.some((l) => l.toLevel !== l.fromLevel + 1), false, '无跨层/同层 path')
  assert.deepEqual(cardIn(chain, 'c').upstream, ['b', 'a'], '跨层边仍记入依赖标签')
  assert.equal(cardIn(chain, 'c').upstreamPending, 0)
})

test('QA-R82→r84-09 角色键：roleId 优先（trim）、空白回退 roleName、都空回退「角色未记录」；卡片不丢；入参不被改', () => {
  const specs: QSpec[] = [
    { id: 'a', roleId: '  r82q-fe  ', roleName: '前端' },
    { id: 'b', roleId: 'r82q-fe', roleName: '另一个名字' },
    { id: 'c', roleId: '   ', roleName: '  验收  ' },
    { id: 'd', roleId: '', roleName: '' },
    { id: 'e' },
  ]
  const layout = qlayout(specs, undefined, 800)
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['r82q-fe', '验收', FLOW_ROLE_FALLBACK])
  assert.deepEqual(layout.stages.map(idsOfStage), [['a', 'b'], ['c'], ['d', 'e']])
  assert.deepEqual(layout.stages.map((s) => s.name), ['前端', '验收', FLOW_ROLE_FALLBACK], '容器名用 trim 后的角色名')
  assert.equal(layout.nodes.length, 5, '空角色任务不丢')
  // 冻结入参仍可计算、内容不变。
  const flow = { nodes: specs.map(qnode), edges: [], columns: 1, rows: 1 } as unknown as FlowView
  const before = JSON.stringify(flow)
  Object.freeze(flow.nodes)
  assert.doesNotThrow(() => flowLayoutOf(flow, 800))
  assert.equal(JSON.stringify(flow), before)
  for (const c of layout.nodes) assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y), `${c.node.id} finite`)
})

/* ───────────────────────────── QA-R82-10 平移纯函数边界 ───────────────────────────── */

test('QA-R82-10 阈值 4px 累计位移；夹紧范围 [-max,0]；键盘 24px、Home/r/R 复位、其余键 null', () => {
  assert.equal(FLOW_DRAG_THRESHOLD, 4)
  assert.equal(FLOW_KEY_STEP, 24)
  // 阈值
  assert.equal(flowDragMoved(3, 0), false)
  assert.equal(flowDragMoved(3.99, 0), false)
  assert.equal(flowDragMoved(2, 2), false, '2.828 < 4')
  assert.equal(flowDragMoved(0, 4), true)
  assert.equal(flowDragMoved(4, 0), true, '恰等于阈值也算移动')
  assert.equal(flowDragMoved(-4, 0), true)
  assert.equal(flowDragMoved(0, -4), true)
  assert.equal(flowDragMoved(3, 3), true)
  assert.equal(flowDragMoved(Number.NaN, 4), false)
  assert.equal(flowDragMoved(Number.POSITIVE_INFINITY, 0), false)
  // max 边界
  assert.deepEqual(flowPanMaxOf(532, 400, 320, 480), { maxX: 212, maxY: 0 })
  assert.deepEqual(flowPanMaxOf(318, 544, 318, 478), { maxX: 0, maxY: 66 })
  assert.deepEqual(flowPanMaxOf(100, 100, 320, 480), { maxX: 0, maxY: 0 })
  assert.deepEqual(flowPanMaxOf(Number.NaN, 544, 318, 478), { maxX: 0, maxY: 66 })
  const b = flowPanMaxOf(532, 544, 320, 478)
  assert.ok(b.maxX >= 0 && b.maxY >= 0)
  // clamp
  assert.deepEqual(clampFlowPan({ x: 50, y: -500 }, 212, 200), { x: 0, y: -200 })
  assert.deepEqual(clampFlowPan({ x: -300, y: 20 }, 212, 200), { x: -212, y: 0 })
  assert.deepEqual(clampFlowPan({ x: -10, y: -10 }, 0, 0), { x: 0, y: 0 })
  assert.deepEqual(clampFlowPan({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, 212, 200), { x: 0, y: 0 })
  assert.deepEqual(clampFlowPan({ x: -100, y: -50 }, Number.NaN, 200), { x: 0, y: -50 })
  for (const p of [
    { x: -999, y: -999 },
    { x: 999, y: 999 },
    { x: -100, y: -50 },
    { x: 0, y: 0 },
  ]) {
    const c = clampFlowPan(p, 212, 200)
    assert.ok(c.x <= 0 && c.x >= -212 && c.y <= 0 && c.y >= -200, `越界：${JSON.stringify(c)}`)
  }
  // 键盘
  const start = { x: -100, y: -50 }
  assert.deepEqual(flowPanByKey(start, 'ArrowLeft', 212, 200), { x: -76, y: -50 })
  assert.deepEqual(flowPanByKey(start, 'ArrowRight', 212, 200), { x: -124, y: -50 })
  assert.deepEqual(flowPanByKey(start, 'ArrowUp', 212, 200), { x: -100, y: -26 })
  assert.deepEqual(flowPanByKey(start, 'ArrowDown', 212, 200), { x: -100, y: -74 })
  for (const k of ['Home', 'r', 'R']) assert.deepEqual(flowPanByKey(start, k, 212, 200), { x: 0, y: 0 })
  assert.deepEqual(flowPanByKey({ x: 0, y: -50 }, 'ArrowLeft', 212, 200), { x: 0, y: -50 }, '上/左边界不越界')
  assert.deepEqual(flowPanByKey({ x: -212, y: -50 }, 'ArrowRight', 212, 200), { x: -212, y: -50 })
  assert.deepEqual(flowPanByKey({ x: -100, y: 0 }, 'ArrowUp', 212, 200), { x: -100, y: 0 })
  assert.deepEqual(flowPanByKey({ x: -100, y: -200 }, 'ArrowDown', 212, 200), { x: -100, y: -200 })
  for (const k of ['a', 'Enter', ' ', 'Tab', 'Escape']) assert.equal(flowPanByKey(start, k, 212, 200), null)
  // 设计“入参非有限分量按 0 处理”与“先步进再夹紧”有歧义；只锁结果有限且不越界（见 QA 报告可接受偏差）
  const fromNaN = flowPanByKey({ x: Number.NaN, y: -10 }, 'ArrowRight', 212, 200)!
  assert.ok(Number.isFinite(fromNaN.x) && fromNaN.x <= 0 && fromNaN.x >= -212, `非有限入参结果须有限且在界内：${JSON.stringify(fromNaN)}`)
  // 输入对象不被修改
  const input = { x: -100, y: -50 }
  flowPanByKey(input, 'ArrowDown', 212, 200)
  assert.deepEqual(input, { x: -100, y: -50 })
})

/* ───────────────────────────── 自建最小 React 运行时（真调 handler） ───────────────────────────── */

/* ───────────────────────────── 自建最小 React 运行时（真调 handler） ───────────────────────────── */

type AnyProps = Record<string, any>

interface FakeEl {
  tag: string
  key: string
  props: AnyProps
  style: Record<string, string>
  clientWidth: number
  clientHeight: number
  focused: boolean
  pointerCaptureCalls: number[]
  capture: Set<number>
  focus(): void
  setPointerCapture(id: number): void
  hasPointerCapture(id: number): boolean
  releasePointerCapture(id: number): void
  closest(selector: string): FakeEl | null
}

interface HostNode {
  type: string
  props: AnyProps
  el: FakeEl
}

let activeHooks: Record<string, (...args: any[]) => any> | null = null

const realReact = require('react') as { createElement: (...args: any[]) => any; Fragment: unknown }

const reactShim: Record<string, unknown> = {
  createElement: realReact.createElement,
  Fragment: realReact.Fragment,
  useMemo: (fn: () => unknown, deps: unknown[]) => activeHooks!.useMemo(fn, deps),
  useCallback: (fn: unknown, deps: unknown[]) => activeHooks!.useCallback(fn, deps),
  useRef: (init: unknown) => activeHooks!.useRef(init),
  useState: (init: unknown) => activeHooks!.useState(init),
  useEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useEffect(fn, deps),
  useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => activeHooks!.useLayoutEffect(fn, deps),
  useId: () => ':r82qa:',
}

function loadFlowCanvas(): (props: AnyProps) => unknown {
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
    if (id === 'react') return reactShim
    if (id.startsWith('.')) return require(join(dirname(file), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: AnyProps) => unknown
}

const FlowCanvas = loadFlowCanvas()

const KEY_ATTRS = [
  'data-region',
  'data-flow-toolbar',
  'data-flow-pan-hint',
  'data-flow-reset',
  'data-flow-canvas',
  'data-flow-viewport',
  'data-flow-edges',
  'data-flow-stage-head',
  'data-flow-stage',
  'data-flow-node',
  'data-flow-legend',
  'data-flow-empty',
]

interface RuntimeOptions {
  width: number
  height: number
  flow: FlowView
  onSelectTask?: (id: string) => void
}

function mountFlow(opts: RuntimeOptions) {
  const hooks: any[] = []
  let idx = 0
  let dirty = false
  let disposed = false
  let busy = false
  let pendingEffs: { slot: any; fn: () => unknown; deps: unknown[] | undefined }[] = []
  let hosts: HostNode[] = []
  const domByKey = new Map<string, FakeEl>()
  const props: AnyProps = { flow: opts.flow, onSelectTask: opts.onSelectTask ?? (() => {}) }

  function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
    if (prev === undefined || next === undefined) return true
    if (prev.length !== next.length) return true
    return prev.some((d, i) => !Object.is(d, next[i]))
  }

  function slotAt(kind: string): any {
    const i = idx++
    let s = hooks[i]
    if (s === undefined) {
      s = { kind }
      hooks[i] = s
    }
    return s
  }

  function makeEl(key: string, tag: string): FakeEl {
    const el: any = {
      tag,
      key,
      props: {},
      style: {},
      clientWidth: 0,
      clientHeight: 0,
      focused: false,
      pointerCaptureCalls: [],
      capture: new Set<number>(),
      focus() {
        el.focused = true
      },
      setPointerCapture(id: number) {
        el.pointerCaptureCalls.push(id)
        el.capture.add(id)
      },
      hasPointerCapture(id: number) {
        return el.capture.has(id)
      },
      releasePointerCapture(id: number) {
        el.capture.delete(id)
      },
      closest(selector: string) {
        return selector === '[data-flow-node]' && el.props['data-flow-node'] !== undefined ? el : null
      },
    }
    return el as FakeEl
  }

  function walk(node: unknown, out: HostNode[], counts: Map<string, number>): void {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (Array.isArray(node)) {
      for (const child of node) walk(child, out, counts)
      return
    }
    if (typeof node !== 'object' || !('type' in (node as AnyProps))) return
    const el = node as { type: unknown; props: AnyProps }
    if (typeof el.type === 'function') {
      walk((el.type as (p: AnyProps) => unknown)(el.props), out, counts)
      return
    }
    if (typeof el.type === 'string') {
      const p = el.props ?? {}
      let base = ''
      for (const attr of KEY_ATTRS) {
        if (p[attr] !== undefined) {
          base = `${attr}=${String(p[attr])}`
          break
        }
      }
      if (base === '') base = el.type
      const n = counts.get(base) ?? 0
      counts.set(base, n + 1)
      const key = `${base}#${n}`
      let dom = domByKey.get(key)
      if (dom === undefined) {
        dom = makeEl(key, el.type)
        domByKey.set(key, dom)
      }
      dom.props = p
      dom.tag = el.type
      if (dom.key.startsWith('data-flow-canvas=')) {
        dom.clientWidth = opts.width
        dom.clientHeight = opts.height
      }
      if (p.ref !== undefined) {
        if (typeof p.ref === 'function') p.ref(dom)
        else if (p.ref !== null && typeof p.ref === 'object') (p.ref as { current: unknown }).current = dom
      }
      out.push({ type: el.type, props: p, el: dom })
    }
    walk(el.props?.children, out, counts)
  }

  const hooksApi: Record<string, (...args: any[]) => any> = {
    useRef(init: unknown) {
      const s = slotAt('ref')
      if (!('value' in s)) s.value = { current: init }
      return s.value
    },
    useState(init: unknown) {
      const s = slotAt('state')
      if (!('value' in s)) s.value = typeof init === 'function' ? (init as () => unknown)() : init
      const set = (v: unknown): void => {
        if (disposed) return
        const next = typeof v === 'function' ? (v as (prev: unknown) => unknown)(s.value) : v
        if (Object.is(next, s.value)) return
        s.value = next
        dirty = true
        if (!busy) commit()
      }
      return [s.value, set]
    },
    useMemo(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('memo')
      if (!('value' in s) || depsChanged(s.deps, deps)) {
        s.value = fn()
        s.deps = deps
      }
      return s.value
    },
    useCallback(fn: unknown, deps: unknown[] | undefined) {
      const s = slotAt('callback')
      if (!('value' in s) || depsChanged(s.deps, deps)) {
        s.value = fn
        s.deps = deps
      }
      return s.value
    },
    useEffect(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('effect')
      pendingEffs.push({ slot: s, fn, deps })
    },
    useLayoutEffect(fn: () => unknown, deps: unknown[] | undefined) {
      const s = slotAt('layout')
      pendingEffs.push({ slot: s, fn, deps })
    },
  }

  function commit(): void {
    if (disposed) return
    let guard = 0
    while (guard++ < 40) {
      dirty = false
      idx = 0
      pendingEffs = []
      const nextHosts: HostNode[] = []
      const counts = new Map<string, number>()
      activeHooks = hooksApi
      busy = true
      try {
        walk(FlowCanvas({ ...props }), nextHosts, counts)
      } finally {
        busy = false
      }
      hosts = nextHosts
      const effs = pendingEffs
      pendingEffs = []
      busy = true
      try {
        for (const e of effs) {
          const s = e.slot
          if (s.mounted === true && e.deps !== undefined && !depsChanged(s.deps, e.deps)) continue
          if (typeof s.cleanup === 'function') {
            const cleanup = s.cleanup as () => void
            s.cleanup = undefined
            cleanup()
          }
          s.mounted = true
          s.deps = e.deps
          const res = e.fn()
          if (typeof res === 'function') s.cleanup = res
        }
      } finally {
        busy = false
      }
      if (!dirty) break
    }
  }

  const api = {
    get hosts(): HostNode[] {
      return hosts
    },
    canvas(): HostNode {
      const h = hosts.find((n) => n.props['data-flow-canvas'] !== undefined)
      assert.ok(h, '应渲染 [data-flow-canvas]')
      return h!
    },
    viewport(): HostNode {
      const h = hosts.find((n) => n.props['data-flow-viewport'] !== undefined)
      assert.ok(h, '应渲染 [data-flow-viewport]')
      return h!
    },
    find(pred: (h: HostNode) => boolean): HostNode | undefined {
      return hosts.find(pred)
    },
    card(id: string): HostNode {
      const h = hosts.find((n) => n.props['data-flow-node'] === id)
      assert.ok(h, `应渲染卡片 ${id}`)
      return h!
    },
    flush(): void {
      if (dirty) commit()
    },
    unmount(): void {
      disposed = true
      for (const s of hooks) {
        if (s !== undefined && typeof s.cleanup === 'function') {
          const cleanup = s.cleanup as () => void
          s.cleanup = undefined
          cleanup()
        }
      }
    },
  }

  dirty = true
  commit()
  return api
}

function pev(el: FakeEl, over: AnyProps = {}): AnyProps {
  const e: AnyProps = {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    currentTarget: el,
    target: el,
    prevented: false,
    stopped: false,
    preventDefault() {
      e.prevented = true
    },
    stopPropagation() {
      e.stopped = true
    },
    ...over,
  }
  return e
}

function mev(el: FakeEl, over: AnyProps = {}): AnyProps {
  const e: AnyProps = {
    currentTarget: el,
    target: el,
    key: '',
    prevented: false,
    stopped: false,
    preventDefault() {
      e.prevented = true
    },
    stopPropagation() {
      e.stopped = true
    },
    ...over,
  }
  return e
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const ARIA_ATTR = 'aria-label'

/* ───────────────────────────── QA-R82-11 静态渲染（无布局 → 不可平移） ───────────────────────────── */

test('QA-R82→r84-11 静态渲染（无布局宽高 → 不可平移）：aria/容器/卡片相对坐标/图例/空态；旧文案清零', () => {
  const flow = { nodes: screenshotSpecs().map(qnode), edges: SHOT_EDGES, columns: 1, rows: 1 } as FlowView
  const rt = mountFlow({ flow, width: 0, height: 0 })
  const canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(canvas.props['data-dragging'], 'false')
  assert.equal(canvas.props['data-resetting'], 'false')
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props.role, 'group')
  const label = String(canvas.props[ARIA_ATTR])
  assert.equal(
    label,
    '依赖流程图，共 2 层（依赖层级）、3 个角色容器、4 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  assert.equal(label.includes('可拖动平移'), false, '不可平移时 aria 不得声明可拖')
  assert.equal(rt.find((h) => h.props['data-flow-toolbar'] !== undefined), undefined, '不可平移不渲染工具栏')
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined), undefined)
  // 视口内容层尺寸 = layout(296 默认宽) 的 width/height
  const vp = rt.viewport()
  const expected = flowLayoutOf(flow, 296)
  assert.equal(vp.props.style.width, expected.width)
  assert.equal(vp.props.style.height, expected.height)
  assert.equal(expected.width, 568)
  assert.equal(expected.height, 444)
  // 依赖层级与语义化外层
  const tiers = rt.hosts.filter((h) => h.props['data-flow-tier'] !== undefined)
  assert.deepEqual(tiers.map((t) => t.props['data-flow-level']), ['0', '1'])
  const tierHeads = rt.hosts.filter((h) => h.props['data-flow-tier-head'] !== undefined)
  assert.equal(tierHeads.length, 2)
  assert.equal(tierHeads[0]!.props[ARIA_ATTR], '第 1 层：1 个角色容器，2 个任务')
  assert.equal(tierHeads[1]!.props[ARIA_ATTR], '第 2 层：2 个角色容器，2 个任务')
  // 卡片 DOM：容器内网格坐标 + 相对容器内联位置（不内联平移）
  const r1 = rt.card('r1')
  const m1 = rt.card('m1')
  const a1 = rt.card('a1')
  const u2 = rt.card('u2')
  assert.deepEqual([r1, m1, a1, u2].map((c) => c.props['data-flow-row']), ['0', '1', '0', '0'])
  assert.deepEqual([r1, m1, a1, u2].map((c) => c.props['data-flow-col']), ['0', '0', '0', '0'], 'data-flow-col 是容器内网格列号')
  assert.deepEqual([r1, m1, a1, u2].map((c) => c.props['data-flow-stage-index']), ['0', '0', '1', '2'])
  assert.deepEqual([r1, m1, a1, u2].map((c) => c.props.style.left), [9, 9, 9, 9], '卡 left = card.x - stage.x = 9（不内联平移）')
  assert.deepEqual([r1, m1, a1, u2].map((c) => c.props.style.top), [41, 129, 41, 41], '卡 top 相对容器（card.y - stage.y）')
  const heads = rt.hosts.filter((h) => h.props['data-flow-stage-head'] !== undefined)
  assert.equal(heads.length, 3)
  assert.equal(heads[0]!.props[ARIA_ATTR], '第 1 层角色容器：DevOps 工程师，共 2 个任务，全部完成')
  assert.equal(heads[1]!.props[ARIA_ATTR], '第 2 层角色容器：DevOps 工程师，共 1 个任务，全部完成')
  assert.equal(heads[2]!.props[ARIA_ATTR], '第 2 层角色容器：测试，共 1 个任务，全部完成')
  // 容器级连线：2 条（straight + down），不再有 per-edge 节点连线
  const links = rt.hosts.filter((h) => h.props['data-flow-stage-link'] !== undefined)
  assert.equal(links.length, 2)
  const stageKeys = expected.stages.map((st) => st.key)
  assert.deepEqual(links.map((l) => [l.props['data-flow-link-kind'], l.props['data-flow-link-from-stage'], l.props['data-flow-link-to-stage']]), [
    ['straight', stageKeys[0], stageKeys[1]],
    ['down', stageKeys[0], stageKeys[2]],
  ])
  assert.deepEqual(links.map((l) => l.props['data-upstream-done']), ['true', 'true'])
  // 全树文本：旧契约文案不出现；图例为新语义
  const pieces: string[] = []
  const collectText = (v: unknown): void => {
    if (typeof v === 'string' || typeof v === 'number') { pieces.push(String(v)); return }
    if (Array.isArray(v)) { v.forEach(collectText); return }
    if (v !== null && typeof v === 'object') {
      const pr = (v as { props?: Record<string, unknown> }).props
      if (pr !== undefined) collectText(pr.children)
    }
  }
  for (const h of rt.hosts) {
    collectText(h.props.children)
    if (h.props[ARIA_ATTR] !== undefined) pieces.push(String(h.props[ARIA_ATTR]))
    if (h.props.title !== undefined) pieces.push(String(h.props.title))
  }
  const allText = pieces.join('|')
  for (const old of ['角色列', '角色流程', '链路流程', '按链路列出任务', '并排的多条链路', '同角色的任务在同一列']) {
    assert.equal(allText.includes(old), false, `旧文案残留：${old}`)
  }
  const legend = rt.find((h) => h.props['data-flow-legend'] !== undefined)
  assert.ok(legend, '有图例')
  const legendContainers = rt.find((h) => h.props['data-legend-containers'] !== undefined)
  assert.ok(legendContainers)
  assert.equal(String(legendContainers!.props.children), '同层同一角色的任务 = 一个角色容器')
  rt.unmount()
  // 空态：仍有只读画布 + 空提示；无工具栏/图例/层级
  const emptyRt = mountFlow({ flow: { nodes: [], edges: [], columns: 1, rows: 1 } as FlowView, width: 320, height: 478 })
  const emptyCanvas = emptyRt.find((h) => h.props['data-flow-canvas'])
  assert.ok(emptyCanvas, '空态保留 data-flow-canvas')
  assert.equal(emptyCanvas!.props[ARIA_ATTR], '依赖流程图，暂无任务')
  assert.equal(emptyCanvas!.props.tabIndex, -1)
  assert.equal(emptyRt.find((h) => h.props['data-flow-toolbar']), undefined)
  const p = emptyRt.find((h) => h.props['data-flow-empty'] !== undefined)
  assert.ok(p, '空态提示存在')
  assert.equal(String(p!.props.children), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  emptyRt.unmount()
})

/* ───────────────────────────── QA-R82-12 拖拽阈值 + 点击语义 ───────────────────────────── */

test('QA-R82-12 拖拽（真调 handler）：<4px 不写 transform/不捕获/不吞 click；≥4px 才进入拖动并 1:1 跟随', () => {
  const flow = { nodes: screenshotSpecs().map(qnode), edges: SHOT_EDGES, columns: 1, rows: 1 } as FlowView
  const selected: string[] = []
  const rt = mountFlow({ flow, width: 320, height: 478, onSelectTask: (id) => selected.push(id) })
  // 320 视口：K=2、需要 544→整图撑宽到 568 → maxX=568-320=248, maxY=0 → 可平移
  let canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(canvas.props.tabIndex, 0)
  const viewport = rt.viewport()
  assert.equal(viewport.el.style.transform, undefined, '初始无 transform')
  // 工具栏存在，复位按钮初始 disabled
  const toolbar = rt.find((h) => h.props['data-flow-toolbar'] !== undefined)
  assert.ok(toolbar, '可平移时渲染工具栏')
  const hint = rt.find((h) => h.props['data-flow-pan-hint'] !== undefined)
  assert.ok(hint, '平移提示')
  let reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, true, '未平移时复位按钮禁用')

  // ── 未过阈值：pointerdown + 2px move + pointerup + 卡片 click 正常 ──
  const down = pev(canvas.el, { clientX: 100, clientY: 100 })
  canvas.props.onPointerDown(down)
  assert.equal(down.prevented, false, 'pointerdown 不得 preventDefault（保留原生焦点/点击）')
  const moveSmall = pev(canvas.el, { clientX: 102, clientY: 100 })
  rt.canvas().props.onPointerMove(moveSmall)
  assert.equal(rt.viewport().el.style.transform, undefined, '未过阈值不写 transform')
  assert.equal(rt.canvas().props['data-dragging'], 'false', '未过阈值不置 dragging')
  assert.deepEqual(rt.canvas().el.pointerCaptureCalls, [], '未过阈值不捕获指针')
  rt.canvas().props.onPointerUp(pev(canvas.el, { clientX: 102, clientY: 100 }))
  // click 到达卡片
  const capture1 = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(capture1)
  assert.equal(capture1.prevented, false, '未拖动时 click 放行')
  assert.equal(capture1.stopped, false)
  const cardR1 = rt.card('r1')
  cardR1.props.onClick(mev(cardR1.el))
  assert.deepEqual(selected, ['r1'], '未拖动时任务卡点击照常触发')
  // 恰好 3px 也不算拖动（累计位移）
  const down3 = pev(rt.canvas().el, { clientX: 100, clientY: 100 })
  rt.canvas().props.onPointerDown(down3)
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: 101, clientY: 100 }))
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: 103, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, undefined, '累计 3px 仍不过阈值')
  rt.canvas().props.onPointerUp(pev(rt.canvas().el, { clientX: 103, clientY: 100 }))

  // ── 过阈值：一次 move 到 dx=10（累计）→ 1:1 跟随（含阈值内那 4px，不跳） ──
  canvas = rt.canvas()
  rt.canvas().props.onPointerDown(pev(canvas.el, { clientX: 200, clientY: 100 }))
  const moveBig = pev(canvas.el, { clientX: 190, clientY: 100 })
  rt.canvas().props.onPointerMove(moveBig)
  assert.equal(rt.canvas().props['data-dragging'], 'true')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-10px, 0px, 0)', '过阈值后按全量位移 1:1 跟随')
  assert.deepEqual(rt.canvas().el.pointerCaptureCalls, [1], '过阈值才 setPointerCapture')
  // 再拖到 dx=300 → 夹紧到 -248
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: -100, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-248px, 0px, 0)', '夹紧到最大位移 -maxX=568-320')
  // 反向拖过头 → 夹回 0
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 1400, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)', '正向越界夹回 0')
  // 再拖到 dx=120（自起点 200）→ -120 后抬起
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: 80, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-120px, 0px, 0)')
  rt.canvas().props.onPointerUp(pev(canvas.el, { clientX: 80, clientY: 100 }))
  assert.equal(rt.canvas().props['data-dragging'], 'false', '抬起后 dragging=false')
  // 抬起后同 tick：首个 click 被抑制（capture 阶段），而且只抑制一次
  const capture2 = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(capture2)
  assert.equal(capture2.prevented, true, '拖动后的 click 被 preventDefault')
  assert.equal(capture2.stopped, true, '拖动后的 click 被 stopPropagation（不落到卡片）')
  const capture3 = mev(rt.canvas().el)
  rt.canvas().props.onClickCapture(capture3)
  assert.equal(capture3.prevented, false, '抑制只生效一次')
  // 复位按钮此时可用、aria 带平移后缀
  reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, false, '已平移后复位按钮可用')
  assert.ok(String(rt.canvas().props[ARIA_ATTR]).includes('；可拖动平移，方向键移动，Home 键复位'))
  // 0ms 兜底清理：之后 click 不再被吞
  return delay(15).then(() => {
    const capture4 = mev(rt.canvas().el)
    rt.canvas().props.onClickCapture(capture4)
    assert.equal(capture4.prevented, false, '0ms 兜底后不再抑制 click')
    rt.unmount()
  })
})

/* ───────────────────────────── QA-R82-13 复位 / 键盘 / 双击 ───────────────────────────── */

test('QA-R82→r84-13 复位（按钮）+ 键盘平移/复位 + 双击复位（卡片上双击不复位）+ 非画布目标不抢键', async () => {
  // 单角色 6 卡：W=320 → 单容器 296、6 行高 38+88*6=566；layout 高 24+26+566=616 > 视口 478 → maxY=138
  const flow = { nodes: oneRole('v', 6).map(qnode), edges: [], columns: 1, rows: 1 } as FlowView
  const rt = mountFlow({ flow, width: 320, height: 478 })
  const expected = flowLayoutOf(flow, 320)
  assert.equal(expected.width, 320)
  assert.equal(expected.height, 616)
  let canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(rt.viewport().el.style.transform, undefined)

  // r86：单容器 6 行高 616 → maxY=138
  // ArrowDown：一步 24（未到边界）
  let key = mev(canvas.el, { key: 'ArrowDown', target: canvas.el, currentTarget: canvas.el })
  canvas.props.onKeyDown(key)
  assert.equal(key.prevented, true, '方向键应 preventDefault')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)', '单步 24')
  // 继续按到边界：5 步共 -144 → 夹紧到 -138
  for (let i = 0; i < 5; i += 1) rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -138px, 0)', '夹紧到 -maxY=-138')
  // 继续按到边界：不动
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -138px, 0)', '越界后不变')
  // ArrowUp 往回 +24 → -114
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowUp' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -114px, 0)', 'ArrowUp 一步 +24')
  await delay(230)
  // ArrowDown 再一步回到 -138；ArrowLeft 在 maxX=0 时不动
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowLeft' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -138px, 0)', 'x 轴无空间不移动')
  // 其他键：不 preventDefault、不变
  const other = mev(rt.canvas().el, { key: 'a' })
  rt.canvas().props.onKeyDown(other)
  assert.equal(other.prevented, false, '无关键不得 preventDefault')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -138px, 0)')
  // 来自卡片（冒泡）的按键：target != currentTarget → 忽略
  const cardKey = mev(rt.card('v1').el, { key: 'ArrowDown', target: rt.card('v1').el, currentTarget: rt.canvas().el })
  rt.canvas().props.onKeyDown(cardKey)
  assert.equal(cardKey.prevented, false, '卡片上的按键不抢')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -138px, 0)')
  // Home 复位：transform 0、resetting=true
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'Home' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().props['data-resetting'], 'true', '复位开始置 resetting')
  assert.equal(rt.canvas().props['data-dragging'], 'false')
  let reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, true, '复位后按钮回到 disabled')
  await delay(230)
  assert.equal(rt.canvas().props['data-resetting'], 'false', '180ms 后 resetting 回到 false')

  // 复位按钮：先拖到 -60（在新 maxY=138 内），再点按钮 → 0 + 焦点回画布
  rt.canvas().props.onPointerDown(pev(rt.canvas().el, { clientX: 100, clientY: 100 }))
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: 100, clientY: 40 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -60px, 0)', '纵向拖 60 → -60')
  rt.canvas().props.onPointerUp(pev(rt.canvas().el, { clientX: 100, clientY: 40 }))
  reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, false)
  rt.canvas().el.focused = false
  reset.props.onClick(mev(reset.el))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)', '复位按钮把平移归零')
  assert.equal(rt.canvas().el.focused, true, '复位后焦点回画布（按钮变 disabled 不丢焦点）')
  assert.equal(rt.canvas().props['data-resetting'], 'true')
  await delay(230)
  assert.equal(rt.canvas().props['data-resetting'], 'false')

  // 双击画布空白 → 复位；双击卡片 → 不复位
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  const dblCard = mev(rt.canvas().el, { target: rt.card('v1').el })
  rt.canvas().props.onDoubleClick(dblCard)
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)', '双击卡片不复位')
  const dblCanvas = mev(rt.canvas().el, { target: rt.canvas().el })
  rt.canvas().props.onDoubleClick(dblCanvas)
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)', '双击画布空白复位')
  await delay(230)
  rt.unmount()
})

/* ───────────────────────────── QA-R82-14 光标/样式守卫 ───────────────────────────── */

test('QA-R82-14 样式守卫：cursor grab/grabbing、视口裁剪、复位控件、transition/reduced-motion、仅宿主 token 且无 font-size', () => {
  const styles = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const start = styles.indexOf('[data-region="task-flow"] {')
  assert.ok(start >= 0, '应存在 task-flow 样式段')
  // 片段：从 [data-region="task-flow"] { 到下一个非 task-flow 顶层选择器
  let end = styles.length
  let offset = 0
  for (const line of styles.slice(start).split('\n')) {
    if (offset > 0 && line.startsWith('[') && !line.startsWith('[data-region="task-flow"]')) {
      end = start + offset
      break
    }
    offset += line.length + 1
  }
  const seg = styles.slice(start, end)
  const rule = (selector: string): string => {
    const i = seg.indexOf(selector + ' {')
    assert.ok(i >= 0, `应存在规则 ${selector}`)
    const close = seg.indexOf('}', i)
    return seg.slice(i, close + 1)
  }
  const canvasRule = rule('[data-region="task-flow"] [data-flow-canvas]')
  assert.ok(canvasRule.includes('max-height: 480px'))
  assert.ok(canvasRule.includes('overflow: hidden'))
  assert.ok(canvasRule.includes('touch-action: none'))
  assert.ok(canvasRule.includes('user-select: none'))
  assert.equal(canvasRule.includes('overflow-x: auto'), false, '不得再用原生横向滚动')
  assert.equal(seg.includes('overflow-x: auto'), false, 'task-flow 段不得出现 overflow-x:auto')
  const panRule = rule('[data-region="task-flow"] [data-flow-canvas][data-can-pan="true"]')
  assert.ok(/cursor:\s*grab/.test(panRule), '可平移时 cursor:grab')
  const dragRule = rule('[data-region="task-flow"] [data-flow-canvas][data-dragging="true"]')
  assert.ok(/cursor:\s*grabbing/.test(dragRule), '拖动时 cursor:grabbing')
  assert.ok(rule('[data-region="task-flow"] [data-flow-toolbar]').includes('display: flex'))
  assert.ok(rule('[data-region="task-flow"] [data-flow-pan-hint]').includes('font: var(--dsw-font-'))
  const resetRule = rule('[data-region="task-flow"] [data-flow-reset]')
  assert.ok(resetRule.includes('font: var(--dsw-font-'), '字号用 font 简写 token')
  assert.ok(rule('[data-region="task-flow"] [data-flow-reset]:hover:not(:disabled)').length > 0)
  assert.ok(rule('[data-region="task-flow"] [data-flow-reset]:focus-visible').includes('outline'))
  assert.ok(rule('[data-region="task-flow"] [data-flow-reset]:disabled').includes('cursor: not-allowed'))
  const resetting = rule('[data-region="task-flow"] [data-flow-canvas][data-resetting="true"] [data-flow-viewport]')
  assert.ok(resetting.includes('transition: transform 180ms ease'))
  assert.ok(seg.includes('@media (prefers-reduced-motion: reduce)'))
  assert.ok(seg.includes('transition: none'))
  assert.equal(seg.includes('font-size'), false, 'task-flow 段不得写 font-size')
  for (const m of seg.matchAll(/font:\s*([^;]+);/g)) {
    assert.ok(m[1]!.trim().startsWith('var(--dsw-font-'), `font 必须用宿主 token：${m[0]}`)
  }
  // 颜色仅宿主 token/currentColor/transparent/inherit
  for (const m of seg.matchAll(/(?:^|[\s;{])(color|background|border(?:-[a-z]+)?|outline|fill|stroke)\s*:\s*([^;]+);/g)) {
    const val = m[2]!.trim()
    if (/^(#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()/.test(val)) assert.fail(`硬编码颜色：${m[0]}`)
  }
  // 新钩子都在 FlowCanvas 源码中产出（无孤立 CSS 钩子）
  const src = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  for (const hook of ['data-flow-canvas', 'data-flow-viewport', 'data-flow-toolbar', 'data-flow-pan-hint', 'data-flow-reset', 'data-can-pan', 'data-dragging', 'data-resetting', 'data-flow-node', 'data-flow-stage-link']) {
    assert.ok(src.includes(hook), `FlowCanvas 缺少钩子 ${hook}`)
  }
  // 源码不再含“链路”旧文案
  for (const old of ['链路流程', '按链路列出任务', '并排的多条链路', '链路 01']) {
    assert.equal(src.includes(old), false, `FlowCanvas 残留旧文案：${old}`)
  }
  // 卡片点击相关结构（防变异）：pointerdown 不 preventDefault；suppress 仅在 moved 分支
  assert.equal(/onPointerDown[\s\S]{0,600}?preventDefault/.test(src), false, 'pointerdown 不得 preventDefault')
  const upIdx = src.indexOf('const endDrag =')
  const upBlock = src.slice(upIdx, src.indexOf('const onPointerDown ='))
  const movedGuard = upBlock.indexOf('if (!drag.moved) return')
  const suppressIdx = upBlock.indexOf('suppressClickRef.current = true')
  assert.ok(movedGuard >= 0 && suppressIdx > movedGuard, 'suppress 仅在 moved 分支内赋值')
})

test('QA-R82-15 运行时：canPan 时 aria 带平移后缀/光标钩子数据、视口只内联 width/height、transform 由命令式写入，不靠 left/top', async () => {
  const flow = { nodes: screenshotSpecs().map(qnode), edges: SHOT_EDGES, columns: 1, rows: 1 } as FlowView
  const rt = mountFlow({ flow, width: 320, height: 478 })
  const canvas = rt.canvas()
  const label = String(canvas.props[ARIA_ATTR])
  assert.ok(label.endsWith('；可拖动平移，方向键移动，Home 键复位'), `aria 后缀：${label}`)
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(canvas.props['data-dragging'], 'false')
  assert.equal(canvas.props['data-resetting'], 'false')
  assert.equal(canvas.props.tabIndex, 0)
  // 视口 inline style 只有 width/height，不含 transform（transform 由 ref 命令式写，避免重渲染覆盖）
  const vpStyle = rt.viewport().props.style
  assert.deepEqual(Object.keys(vpStyle).sort(), ['height', 'width'])
  assert.equal(vpStyle.width, 568, 'r84：K=2 放不下 → 整图撑宽 24+2*258+28=568')
  assert.equal(vpStyle.height, 444, 'r86：24+(26+214)+28+(26+126)=444')
  // 卡 left/top 仍是列内相对坐标；平移前后不变
  const before = ['r1', 'm1', 'a1'].map((id) => [rt.card(id).props.style.left, rt.card(id).props.style.top])
  // 水平拖动 40px
  rt.canvas().props.onPointerDown(pev(rt.canvas().el, { clientX: 100, clientY: 100 }))
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: 60, clientY: 100 }))
  rt.canvas().props.onPointerUp(pev(rt.canvas().el, { clientX: 60, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-40px, 0px, 0)')
  assert.deepEqual(['r1', 'm1', 'a1'].map((id) => [rt.card(id).props.style.left, rt.card(id).props.style.top]), before, '平移不得改 left/top')
  rt.canvas().props.onClickCapture(mev(rt.canvas().el))
  // pointercancel 也结束拖动；lostpointercapture 同样
  rt.canvas().props.onPointerDown(pev(rt.canvas().el, { pointerId: 2, clientX: 200, clientY: 100 }))
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { pointerId: 2, clientX: 180, clientY: 100 }))
  assert.equal(rt.canvas().props['data-dragging'], 'true')
  rt.canvas().props.onPointerCancel(pev(rt.canvas().el, { pointerId: 2 }))
  assert.equal(rt.canvas().props['data-dragging'], 'false', 'pointercancel 结束拖动')
  // 非主键 / 非 primary 不启动拖动
  rt.canvas().props.onClickCapture(mev(rt.canvas().el))
  await delay(15)
  const t0 = rt.viewport().el.style.transform
  const rightBtn = pev(rt.canvas().el, { button: 2, clientX: 0, clientY: 0 })
  rt.canvas().props.onPointerDown(rightBtn)
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: -100, clientY: 0 }))
  assert.equal(rt.viewport().el.style.transform, t0, '非主键不启动拖动')
  rt.unmount()
})
