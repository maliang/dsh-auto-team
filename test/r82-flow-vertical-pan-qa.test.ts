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
  FLOW_LANE_GAP,
  FLOW_LANE_MIN_WIDTH,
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

/* ───────────────────────────── QA-R82-01 截图场景 ───────────────────────────── */

test('QA-R82-01 截图场景：r1/m1/a1 同为 DevOps → 同一角色列、同 x、y 严格递增；QA 另列', () => {
  const l = qlayout(screenshotSpecs(), SHOT_EDGES, 320)
  assert.equal(l.stages.length, 2, '应恰有 DevOps/QA 两列')
  assert.equal(l.width, 532)
  assert.equal(l.height, 292)
  const devops = l.stages[0]!
  assert.equal(devops.name, 'DevOps 工程师')
  assert.equal(devops.roleId, 'r82q-devops')
  assert.deepEqual(devops.laneRoles, ['DevOps 工程师'])
  assert.equal(devops.count, 3)
  assert.equal(devops.allDone, true)
  assert.deepEqual(idsOfStage(devops), ['r1', 'm1', 'a1'])
  // 分叉不能把 a1 拆走：DevOps 只能出现一次
  assert.equal(l.stages.filter((s) => s.nodes.some((c) => c.node.roleId === DEVOPS.roleId)).length, 1)
  const cards = ['r1', 'm1', 'a1'].map((id) => cardIn(l, id))
  assert.deepEqual(cards.map((c) => c.x), [12, 12, 12], '三卡同 x')
  assert.deepEqual(cards.map((c) => c.y), [56, 140, 224], 'y 按时间严格递增 84')
  assert.deepEqual(cards.map((c) => c.row), [0, 1, 2])
  assert.deepEqual(cards.map((c) => c.col), [0, 0, 0])
  assert.deepEqual(cards.map((c) => c.stageKey), [devops.key, devops.key, devops.key])
  assert.deepEqual(cards.map((c) => c.width), [240, 240, 240])
  assert.deepEqual(cards.map((c) => c.height), [56, 56, 56])
  // QA 列
  const qa = l.stages[1]!
  assert.equal(qa.name, '测试')
  assert.deepEqual(idsOfStage(qa), ['u2'])
  assert.equal(cardIn(l, 'u2').x, 280)
  assert.equal(cardIn(l, 'u2').y, 56)
  // 同列竖直连线（不做折线）与跨列走廊连线
  const r1a1 = l.stageLinks.find((k) => k.key === 'r1->a1')!
  assert.equal(r1a1.kind, 'same')
  assert.equal(r1a1.d, 'M 132 112 L 132 224')
  const r1u2 = l.stageLinks.find((k) => k.key === 'r1->u2')!
  assert.equal(r1u2.kind, 'cross')
  assert.equal(r1u2.fromIndex, 0)
  assert.equal(r1u2.toIndex, 1)
  assert.equal(r1u2.d, 'M 252 84 H 266 V 84 H 280')
  assert.equal(l.stageLinks.length, 2)
  assert.equal(cardIn(l, 'm1').upstream.length, 0)
  // 节点展平顺序 = 列序 + 列内自上而下（Tab 顺序）
  assert.deepEqual(l.nodes.map((c) => c.node.id), ['r1', 'm1', 'a1', 'u2'])
  // 每个任务恰出现一次
  assert.deepEqual([...l.nodes.map((c) => c.node.id)].sort(), ['a1', 'm1', 'r1', 'u2'])
  // 宽屏也不改列归属：同角色始终一列
  for (const w of [320, 560, 1000, 1600]) {
    const wide = qlayout(screenshotSpecs(), SHOT_EDGES, w)
    assert.deepEqual(wide.stages.map(idsOfStage), [['r1', 'm1', 'a1'], ['u2']], `W=${w}`)
    assert.deepEqual(['r1', 'm1', 'a1'].map((id) => cardIn(wide, id).x), [12, 12, 12], `W=${w}`)
  }
})

test('QA-R82-02 依赖形状（无/链式/分叉/diamond/环/缺字段）不改变角色列归属与几何', () => {
  const specs: QSpec[] = [
    { id: 'p1', ...DEVOPS, start: 1_000, end: 1_100 },
    { id: 'p2', ...QA_ROLE, start: 2_000, end: 2_100 },
    { id: 'p3', ...DEVOPS, start: 3_000, end: 3_100 },
    { id: 'p4', ...QA_ROLE, start: 4_000, end: 4_100 },
  ]
  const shapes: unknown[] = [
    [],
    undefined,
    'not-an-array',
    [qedge('p1', 'p2'), qedge('p2', 'p3'), qedge('p3', 'p4')],
    [qedge('p1', 'p3'), qedge('p1', 'p4')],
    [qedge('p1', 'p2'), qedge('p1', 'p4'), qedge('p2', 'p3'), qedge('p4', 'p3')],
    [qedge('p1', 'p2'), qedge('p2', 'p3'), qedge('p3', 'p1')],
  ]
  const base = qlayout(specs, [], 800)
  assert.equal(base.stages.length, 2, '2 个角色 = 2 列（不是 4 条依赖链路）')
  assert.deepEqual(base.stages.map(idsOfStage), [['p1', 'p3'], ['p2', 'p4']])
  const geometry = base.nodes.map((c) => `${c.node.id}@${c.x},${c.y},${c.width},${c.height},${c.row},${c.col}`)
  for (const edges of shapes) {
    const l = qlayout(specs, edges, 800)
    assert.equal(l.stages.length, 2, `edges=${JSON.stringify(edges)} 不应拆列`)
    assert.deepEqual(l.stages.map(idsOfStage), [['p1', 'p3'], ['p2', 'p4']], `edges=${JSON.stringify(edges)}`)
    assert.deepEqual(
      l.nodes.map((c) => `${c.node.id}@${c.x},${c.y},${c.width},${c.height},${c.row},${c.col}`),
      geometry,
      `edges=${JSON.stringify(edges)} 不应改变几何`,
    )
  }
  assert.deepEqual(qlayout(specs, undefined, 800), qlayout(specs, [], 800), '缺 edges 与 [] 输出一致')
})

/* ───────────────────────────── QA-R82-03 并列角色汇入同角色 ───────────────────────────── */

test('QA-R82-03 并列 A/B → 同角色 C：C1/C2 同列纵向排列（r81 的“同角色跨链路分列”已撤销）', () => {
  const specs: QSpec[] = [
    { id: 'A', ...FE, start: 1_000, end: 1_100 },
    { id: 'B', ...BE, start: 1_100, end: 1_200 },
    { id: 'C1', ...QA_ROLE, start: 2_000, end: 2_100 },
    { id: 'C2', ...QA_ROLE, start: 3_000, end: 3_100 },
  ]
  const edges = [qedge('A', 'C1'), qedge('B', 'C2')]
  const l = qlayout(specs, edges, 800)
  assert.equal(l.stages.length, 3, '前端/后端/测试 三列；C1、C2 不能拆成两列')
  assert.deepEqual(stageRoles(l), ['r82q-fe', 'r82q-be', 'r82q-qa'])
  const cStage = l.stages[2]!
  assert.deepEqual(idsOfStage(cStage), ['C1', 'C2'])
  assert.equal(cStage.count, 2)
  assert.equal(cStage.cols, 1)
  assert.equal(cStage.rows, 2)
  assert.equal(cardIn(l, 'C1').stageKey, cStage.key)
  assert.equal(cardIn(l, 'C2').stageKey, cStage.key)
  assert.equal(cardIn(l, 'C1').x, cardIn(l, 'C2').x)
  assert.deepEqual([cardIn(l, 'C1').y, cardIn(l, 'C2').y], [56, 140])
  assert.deepEqual([cardIn(l, 'C1').row, cardIn(l, 'C2').row], [0, 1])
  assert.deepEqual([cardIn(l, 'C1').col, cardIn(l, 'C2').col], [0, 0])
  // 两条跨列连线都落在同一 QA 列
  const aC1 = l.stageLinks.find((k) => k.key === 'A->C1')!
  const bC2 = l.stageLinks.find((k) => k.key === 'B->C2')!
  assert.equal(aC1.kind, 'cross')
  assert.equal(aC1.fromIndex, 0)
  assert.equal(aC1.toIndex, 2)
  assert.equal(bC2.kind, 'cross')
  assert.equal(bC2.fromIndex, 1)
  assert.equal(bC2.toIndex, 2)
  // 同 x 的 QA 列在宽屏是整宽一列（cols 恒 1）
  const wide = qlayout(specs, edges, 1600)
  assert.equal(wide.stages[2]!.cols, 1)
  assert.equal(wide.stages[2]!.nodes.length, 2)
  assert.equal(cardIn(wide, 'C1').width, wide.stages[2]!.width)
})

/* ───────────────────────────── QA-R82-04 列序与列内时间序 ───────────────────────────── */

test('QA-R82-04 列序 = 角色在时间序中的首次出现；列内按 startAt→endAt→计划序', () => {
  const specs: QSpec[] = [
    { id: 'd1', ...DEVOPS, start: 3_000, end: 3_100 },
    { id: 'q1', ...QA_ROLE, start: 1_000, end: 1_200 },
    { id: 'd2', ...DEVOPS, start: 1_500, end: 1_600 },
    { id: 'q2', ...QA_ROLE, start: 1_500, end: 1_600 },
    { id: 'p1', ...PM },
    { id: 'q3', ...QA_ROLE },
    { id: 'd3', ...DEVOPS },
  ]
  const l = qlayout(specs, [], 1000)
  // 时间序：q1(1000) → d2(1500,1600) → q2(1500,1600) → d1(3000) → 无时间 p1/q3/d3（计划序）
  // 首现：qa, devops, pm
  assert.deepEqual(stageRoles(l), ['r82q-qa', 'r82q-devops', 'r82q-pm'])
  assert.deepEqual(idsOfStage(l.stages[0]!), ['q1', 'q2', 'q3'])
  assert.deepEqual(idsOfStage(l.stages[1]!), ['d2', 'd1', 'd3'])
  assert.deepEqual(idsOfStage(l.stages[2]!), ['p1'])
  // 同 startAt 时 endAt 小者在前
  const tie: QSpec[] = [
    { id: 't-late', ...DEVOPS, start: 5_000, end: 5_900 },
    { id: 't-early', ...DEVOPS, start: 5_000, end: 5_100 },
    { id: 't-plan', ...DEVOPS, start: 5_000, end: 5_900 },
  ]
  const tl = qlayout(tie, [], 600)
  assert.deepEqual(idsOfStage(tl.stages[0]!), ['t-early', 't-late', 't-plan'])
  // 全部无时间：角色列序 = 计划序首现，列内 = 计划序
  const untimed: QSpec[] = [
    { id: 'u1', ...QA_ROLE },
    { id: 'u2', ...DEVOPS },
    { id: 'u3', ...QA_ROLE },
    { id: 'u4', ...DEVOPS },
  ]
  const ul = qlayout(untimed, [], 800)
  assert.deepEqual(stageRoles(ul), ['r82q-qa', 'r82q-devops'])
  assert.deepEqual(ul.stages.map(idsOfStage), [['u1', 'u3'], ['u2', 'u4']])
  assert.deepEqual(ul.stages.flatMap((s) => s.nodes.map((c) => c.y)), [56, 140, 56, 140])
})

/* ───────────────────────────── QA-R82-05 几何/宽度/超宽横向 ───────────────────────────── */

test('QA-R82-05 每列恒定单列：y=56+84i、H=16+84n、整图高 40+84·maxN；空计划', () => {
  for (const n of [1, 2, 3, 4, 6, 10]) {
    for (const spec of [240, 296, 320, 510, 1000]) {
      const l = qlayout(oneRole('g', n), [], spec)
      assert.equal(l.stages.length, 1)
      const st = l.stages[0]!
      assert.equal(st.cols, 1, `n=${n} W=${spec} cols`)
      assert.equal(st.rows, n, `n=${n} W=${spec} rows`)
      assert.equal(st.height, 16 + 84 * n, `n=${n} H`)
      assert.equal(l.height, 40 + 84 * n, `n=${n} 整图高`)
      assert.equal(st.nodes.length, n)
      for (let i = 0; i < n; i += 1) {
        const c = st.nodes[i]!
        assert.equal(c.row, i)
        assert.equal(c.col, 0)
        assert.equal(c.x, st.x, '同列同 x')
        assert.equal(c.y, 56 + 84 * i, `n=${n} i=${i} y`)
        assert.equal(c.width, st.width, '卡宽=列宽')
        assert.equal(c.height, 56)
      }
      assert.equal(l.width, Math.max(240, spec), 'L=1 时 layout.width 归一为 W')
    }
  }
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 1, rows: 1 } as FlowView, 320)
  assert.deepEqual(empty, { width: 320, height: 0, nodes: [], stages: [], stageLinks: [] })
})

test('QA-R82-06 多角色并排：放得下均分；放不下整图撑宽（横向平移承接，不竖排不缩列）', () => {
  const roles = [DEVOPS, QA_ROLE, FE, BE]
  const mk = (L: number): QSpec[] =>
    Array.from({ length: L }, (_, i) => ({ id: `m${i}`, ...roles[i]!, start: 1_000 * (i + 1) }))
  const at = (L: number, w: number) => qlayout(mk(L), [], w)

  // 关键阈值（L=2：minTotal=508，C=W-24）
  const w320 = at(2, 320)
  assert.equal(w320.width, 532)
  assert.deepEqual(w320.stages.map((s) => s.x), [12, 280])
  assert.deepEqual(w320.stages.map((s) => s.width), [240, 240])
  assert.equal(at(2, 510).width, 532, 'W=510 放不下')
  const w532 = at(2, 532)
  assert.equal(w532.width, 532)
  assert.deepEqual(w532.stages.map((s) => s.x), [12, 280])
  assert.deepEqual(w532.stages.map((s) => s.width), [240, 240])
  const w560 = at(2, 560)
  assert.equal(w560.width, 560)
  assert.deepEqual(w560.stages.map((s) => s.width), [254, 254])
  assert.deepEqual(w560.stages.map((s) => s.x), [12, 294])
  assert.equal(w560.stages[1]!.x + w560.stages[1]!.width, 548, '右侧留 12 内边距')

  // L=3
  const w800 = at(3, 800)
  assert.deepEqual(w800.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(w800.stages.map((s) => s.width), [240, 240, 240])
  assert.equal(w800.width, 800)
  const w799 = at(3, 799)
  assert.equal(w799.width, 800, '少 1px 整图撑宽到 800')
  const w1000 = at(3, 1000)
  assert.equal(w1000.width, 1000)
  const lane3 = (1000 - 24 - 2 * 28) / 3
  assert.deepEqual(w1000.stages.map((s) => s.x), [12, Number((12 + lane3 + 28).toFixed(2)), Number((12 + 2 * (lane3 + 28)).toFixed(2))])
  near(w1000.stages[0]!.width, lane3, 'W=1000 L=3 列宽')
  near(w1000.stages[2]!.x + w1000.stages[2]!.width, 1000 - 12, '末列右缘 = W-12')

  // L=4 放不下（minTotal=4*240+3*28=1044，W=1000 → C=976）
  const w1000L4 = at(4, 1000)
  assert.equal(w1000L4.width, 24 + 4 * 240 + 3 * 28, 'L=4 超宽图宽 1068')
  assert.equal(w1000L4.width, 1068)
  assert.deepEqual(w1000L4.stages.map((s) => s.x), [12, 280, 548, 816])
  assert.deepEqual(w1000L4.stages.map((s) => s.width), [240, 240, 240, 240])

  // L=1 例外：laneW = C
  assert.equal(at(1, 240).stages[0]!.width, 216)
  assert.equal(at(1, 760).stages[0]!.width, 736)
  // 任何宽度：同列卡不重叠、不越出本列
  for (const w of [320, 560, 800, 1000]) {
    for (const L of [1, 2, 3, 4]) {
      const l = at(L, w)
      for (const st of l.stages) {
        for (const c of st.nodes) {
          assert.equal(c.x, st.x)
          assert.ok(c.x >= 0 && c.x + c.width <= l.width - 12 + 0.011, `W=${w} L=${L} 卡不越出`)
        }
      }
      for (const s of l.stages) {
        assert.ok(s.x + s.width <= l.width - 12 + 0.011, `W=${w} L=${L} 列不越出`)
      }
    }
  }
  // 角色数变化（同角色多卡）不改变列宽公式：L 只数角色
  const twoEach: QSpec[] = [
    { id: 'f1', ...FE, start: 1_000 },
    { id: 'f2', ...FE, start: 2_000 },
    { id: 'b1', ...BE, start: 3_000 },
    { id: 'b2', ...BE, start: 4_000 },
  ]
  const l2 = qlayout(twoEach, [], 600)
  assert.equal(l2.stages.length, 2)
  assert.deepEqual(l2.stages.map((s) => s.width), [Number(((600 - 24 - 28) / 2).toFixed(2)), Number(((600 - 24 - 28) / 2).toFixed(2))])
  assert.equal(l2.height, 40 + 84 * 2)
  // 常量值
  assert.equal(FLOW_LANE_MIN_WIDTH, 240)
  assert.equal(FLOW_LANE_GAP, 28)
})

/* ───────────────────────────── QA-R82-07 连线几何 ───────────────────────────── */

test('QA-R82-07 同列上下直连/反向直连；自环/悬空/重复边过滤；upstreamDone 取边字段', () => {
  const specs = oneRole('c', 3) // 默认 DEVOPS，start 1000/2000/3000
  // 重命名便于读
  specs[0]!.id = 'cA'
  specs[1]!.id = 'cB'
  specs[2]!.id = 'cC'
  const l = qlayout(specs, [qedge('cA', 'cB'), qedge('cB', 'cC'), qedge('cC', 'cA'), qedge('cA', 'cA'), qedge('cA', 'nope'), qedge('cA', 'cB', false)], 320)
  assert.equal(l.stages.length, 1)
  assert.equal(l.stages[0]!.width, 296)
  assert.equal(l.stages[0]!.cols, 1)
  assert.deepEqual(l.stageLinks.map((k) => k.key), ['cA->cB', 'cB->cC', 'cC->cA'], '有效边去重、首现顺序')
  const ab = l.stageLinks[0]!
  assert.equal(ab.kind, 'same')
  assert.equal(ab.d, 'M 160 112 L 160 140', '向下直线（含 cx=12+296/2=160）')
  assert.equal(ab.upstreamDone, true, '同一 (from,to) 保留首条 → true')
  assert.equal(l.stageLinks[2]!.d, 'M 160 224 L 160 112', '反向：源顶缘 → 目标底缘')
  assert.match(l.stageLinks[0]!.d, /^M 160 112 L 160 140$/)
  // 虚线：upstreamDone=false
  const dashed = qlayout(specs, [qedge('cA', 'cB', false)], 320)
  assert.equal(dashed.stageLinks[0]!.upstreamDone, false)
  // 同一组卡有/无环不改变几何
  const nocycle = qlayout(specs, [], 320)
  assert.deepEqual(l.nodes.map((c) => [c.x, c.y]), nocycle.nodes.map((c) => [c.x, c.y]))
  // 状态：cancelled/skipped 保留在列内；allDone 仅全 done
  const st: QSpec[] = [
    { id: 's1', ...DEVOPS, start: 1_000, status: 'done' },
    { id: 's2', ...DEVOPS, start: 2_000, status: 'cancelled' },
    { id: 's3', ...DEVOPS, start: 3_000, status: 'skipped' },
    { id: 's4', ...DEVOPS, start: 4_000, status: 'done' },
  ]
  const sl = qlayout(st, [], 320)
  assert.deepEqual(idsOfStage(sl.stages[0]!), ['s1', 's2', 's3', 's4'])
  assert.equal(sl.stages[0]!.count, 4)
  assert.equal(sl.stages[0]!.rows, 4)
  assert.equal(sl.stages[0]!.allDone, false)
  const allDone = qlayout(st.map((s) => ({ ...s, status: 'done' as const })), [], 320)
  assert.equal(allDone.stages[0]!.allDone, true)
  const onePending = qlayout([{ ...st[0]! }, { id: 's9', ...DEVOPS, start: 9_000, status: 'running' }], [], 320)
  assert.equal(onePending.stages[0]!.allDone, false)
})

test('QA-R82-08 跨列连线：列间隙中线 14px，起止于源/目标卡侧缘中点；跨多列同样走源列旁走廊', () => {
  // W=320 L=2：列0 有 2 卡（a0 y=56,a1 y=140），列1 有 2 卡（b0 y=56,b1 y=140）
  const specs: QSpec[] = [
    { id: 'a0', ...FE, start: 1_000 },
    { id: 'a1', ...FE, start: 2_000 },
    { id: 'b0', ...QA_ROLE, start: 3_000 },
    { id: 'b1', ...QA_ROLE, start: 4_000 },
  ]
  const l = qlayout(specs, [qedge('a0', 'b1'), qedge('b0', 'a1')], 320)
  assert.deepEqual(l.stages.map((s) => s.x), [12, 280])
  assert.deepEqual(l.stages.map((s) => s.width), [240, 240])
  const a0b1 = l.stageLinks.find((k) => k.key === 'a0->b1')!
  assert.equal(a0b1.d, 'M 252 84 H 266 V 168 H 280', '列0→列1：右缘中点 → 走廊 gx=266 → 目标左缘 y=168')
  assert.equal(a0b1.kind, 'cross')
  const b0a1 = l.stageLinks.find((k) => k.key === 'b0->a1')!
  assert.equal(b0a1.d, 'M 280 84 H 266 V 168 H 252', '列1→列0：左缘中点 → 走廊 gx=266 → 目标右缘 y=168')
  assert.equal(b0a1.fromIndex, 1)
  assert.equal(b0a1.toIndex, 0)
  // 端点 = 卡片侧缘中点
  const sA0 = cardIn(l, 'a0')
  const tB1 = cardIn(l, 'b1')
  const seg = a0b1.d.split(' ')
  assert.equal(seg.length, 9, '格式：M sx sy H gx V ty H tx')
  assert.deepEqual([seg[0], seg[3], seg[5], seg[7]], ['M', 'H', 'V', 'H'], '格式：M sx sy H gx V ty H tx')
  assert.equal(Number(seg[1]), sA0.x + sA0.width)
  assert.equal(Number(seg[2]), sA0.y + sA0.height / 2)
  assert.equal(Number(seg[8]), tB1.x)
  assert.equal(Number(seg[6]), tB1.y + tB1.height / 2)

  // 跨多列：W=1000 L=3 → 列宽 306.67，x=[12,346.67,681.33]
  const three: QSpec[] = [
    { id: 't0', ...FE, start: 1_000 },
    { id: 't1', ...BE, start: 2_000 },
    { id: 't2', ...QA_ROLE, start: 3_000 },
    { id: 't3', ...QA_ROLE, start: 4_000 },
  ]
  const l3 = qlayout(three, [qedge('t0', 't3'), qedge('t3', 't0')], 1000)
  assert.deepEqual(l3.stages.map((s) => s.x), [12, 346.67, 681.33])
  assert.equal(cardIn(l3, 't3').y, 140)
  const fwd = l3.stageLinks.find((k) => k.key === 't0->t3')!
  assert.equal(fwd.d, 'M 318.67 84 H 332.67 V 168 H 681.33')
  assert.equal(fwd.fromIndex, 0)
  assert.equal(fwd.toIndex, 2)
  const back = l3.stageLinks.find((k) => k.key === 't3->t0')!
  assert.equal(back.d, 'M 681.33 168 H 667.33 V 84 H 318.67')
  assert.equal(back.fromIndex, 2)
  assert.equal(back.toIndex, 0)
})

/* ───────────────────────────── QA-R82-09 退化与角色键 ───────────────────────────── */

test('QA-R82-09 角色键：roleId 优先（trim）、空白回退 roleName、都空回退“角色未记录”；不丢卡', () => {
  const specs: QSpec[] = [
    { id: 'k1', roleId: ' r82q-a ', roleName: '别名1', start: 1_000 },
    { id: 'k2', roleId: 'r82q-a', roleName: '别名2', start: 2_000 },
    { id: 'k3', roleId: '   ', roleName: ' 质量 ', start: 3_000 },
    { id: 'k4', roleName: '质量', start: 4_000 },
    { id: 'k5', roleId: '', roleName: '', start: 5_000 },
    { id: 'k6', start: 6_000 },
  ]
  const l = qlayout(specs, [], 800)
  assert.equal(l.stages.length, 3, '角色键 = r82q-a / 质量 / 角色未记录')
  assert.deepEqual(l.stages.map(idsOfStage), [['k1', 'k2'], ['k3', 'k4'], ['k5', 'k6']])
  assert.equal(l.stages[0]!.key, 'lane:0:r82q-a')
  assert.equal(l.stages[0]!.name, '别名1', '显示名取列首卡 flowRoleNameOf')
  assert.equal(l.stages[0]!.roleId, 'r82q-a')
  assert.equal(l.stages[1]!.key, 'lane:1:质量')
  assert.equal(l.stages[1]!.name, '质量')
  assert.equal(l.stages[2]!.name, '角色未记录')
  assert.equal(l.stages[2]!.key, 'lane:2:角色未记录')
  assert.deepEqual([...l.nodes.map((c) => c.node.id)].sort(), ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'])
  // 不变入参
  const flow = { nodes: specs.map(qnode), edges: [], columns: 1, rows: 1 } as FlowView
  const snap = JSON.parse(JSON.stringify(flow))
  flowLayoutOf(flow, 800)
  assert.deepEqual(JSON.parse(JSON.stringify(flow)), snap, '不修改入参')
  // 确定性：两次调用 deepEqual
  assert.deepEqual(flowLayoutOf(flow, 800), flowLayoutOf(flow, 800))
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

test('QA-R82-11 静态渲染：无布局时 canPan=false、无工具栏、aria 无平移后缀；有数据时基础结构与文案', () => {
  const flow = { nodes: screenshotSpecs().map(qnode), edges: SHOT_EDGES, columns: 1, rows: 1 } as FlowView
  const rt = mountFlow({ flow, width: 0, height: 0 })
  const canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'false')
  assert.equal(canvas.props['data-dragging'], 'false')
  assert.equal(canvas.props['data-resetting'], 'false')
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props.role, 'group')
  const label = String(canvas.props[ARIA_ATTR])
  assert.ok(label.startsWith('角色流程，共 2 个角色列、4 个任务，同一角色的任务在同一列按时间自上而下排列'), `aria: ${label}`)
  assert.ok(label.includes('实线箭头表示上游已完成，虚线表示上游未完成'))
  assert.ok(label.includes('并排的多个角色列相互独立'))
  assert.equal(label.includes('可拖动平移'), false, '不可平移时 aria 不得声明可拖')
  assert.equal(rt.find((h) => h.props['data-flow-toolbar'] !== undefined), undefined, '不可平移不渲染工具栏')
  assert.equal(rt.find((h) => h.props['data-flow-reset'] !== undefined), undefined)
  // 视口内容层尺寸 = layout(296 默认宽) 的 width/height
  const vp = rt.viewport()
  const expected = flowLayoutOf(flow, 296)
  assert.equal(vp.props.style.width, expected.width)
  assert.equal(vp.props.style.height, expected.height)
  // 卡片 DOM：单列 + 角色列列、aria、旧文案清零
  const cardRows = ['r1', 'm1', 'a1'].map((id) => rt.card(id))
  assert.deepEqual(cardRows.map((c) => c.props['data-flow-row']), ['0', '1', '2'])
  assert.deepEqual(cardRows.map((c) => c.props['data-flow-col']), ['0', '0', '0'])
  assert.deepEqual(cardRows.map((c) => c.props['data-flow-stage-index']), ['0', '0', '0'])
  assert.deepEqual(cardRows.map((c) => c.props.style.left), [0, 0, 0], '卡 left 相对列 = 0（不内联平移）')
  assert.deepEqual(cardRows.map((c) => c.props.style.top), [44, 128, 212], '卡 vertical 相对列（56-12, 140-12, 224-12）')
  assert.equal(rt.card('u2').props['data-flow-stage-index'], '1')
  const heads = rt.hosts.filter((h) => h.props['data-flow-stage-head'] !== undefined)
  assert.equal(heads.length, 2)
  assert.ok(String(heads[0]!.props[ARIA_ATTR]).startsWith('角色列 01：DevOps 工程师，共 3 个任务'))
  assert.equal(heads[0]!.props[ARIA_ATTR].includes('全部完成'), true)
  assert.ok(String(heads[1]!.props[ARIA_ATTR]).startsWith('角色列 02：测试，共 1 个任务'))
  // 全树文本：旧“链路”文案不出现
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
  for (const old of ['链路流程', '按链路列出任务', '并排的多条链路', '链路 01']) {
    assert.equal(allText.includes(old), false, `旧文案残留：${old}`)
  }
  const legend = rt.find((h) => h.props['data-flow-legend'] !== undefined)
  assert.ok(legend, '有图例')
  rt.unmount()
  // 空态
  const emptyRt = mountFlow({ flow: { nodes: [], edges: [], columns: 1, rows: 1 } as FlowView, width: 320, height: 478 })
  assert.equal(emptyRt.find((h) => h.props['data-flow-canvas']), undefined, '空态无画布')
  assert.equal(emptyRt.find((h) => h.props['data-flow-toolbar']), undefined)
  const p = emptyRt.find((h) => h.props['data-flow-empty'] !== undefined)
  assert.ok(p, '空态提示存在')
  assert.equal(String(p!.props.children), '计划里还没有任务，落盘后这里会按角色列出任务')
  emptyRt.unmount()
})

/* ───────────────────────────── QA-R82-12 拖拽阈值 + 点击语义 ───────────────────────────── */

test('QA-R82-12 拖拽（真调 handler）：<4px 不写 transform/不捕获/不吞 click；≥4px 才进入拖动并 1:1 跟随', () => {
  const flow = { nodes: screenshotSpecs().map(qnode), edges: SHOT_EDGES, columns: 1, rows: 1 } as FlowView
  const selected: string[] = []
  const rt = mountFlow({ flow, width: 320, height: 478, onSelectTask: (id) => selected.push(id) })
  // 320 视口、两列 → 内容宽 532 → maxX=212, maxY=0 → 可平移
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
  // 再拖到 dx=300 → 夹紧到 -212
  rt.canvas().props.onPointerMove(pev(canvas.el, { clientX: -100, clientY: 100 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(-212px, 0px, 0)', '夹紧到最大位移 -maxX')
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

test('QA-R82-13 复位（按钮）+ 键盘平移/复位 + 双击复位（卡片上双击不复位）+ 非画布目标不抢键', async () => {
  // 单角色 6 卡：W=320 → 内容宽 320、高 544 > 视口 478 → maxY=66
  const flow = { nodes: oneRole('v', 6).map(qnode), edges: [], columns: 1, rows: 1 } as FlowView
  const rt = mountFlow({ flow, width: 320, height: 478 })
  let canvas = rt.canvas()
  assert.equal(canvas.props['data-can-pan'], 'true')
  assert.equal(rt.viewport().el.style.transform, undefined)

  // ArrowDown：视口向下看 → y -24
  let key = mev(canvas.el, { key: 'ArrowDown', target: canvas.el, currentTarget: canvas.el })
  canvas.props.onKeyDown(key)
  assert.equal(key.prevented, true, '方向键应 preventDefault')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -24px, 0)')
  // 继续按到边界：-48 → -66，再按不动
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -48px, 0)')
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -66px, 0)', '夹紧到 -maxY=-66')
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowDown' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -66px, 0)', '越界后不变')
  // ArrowUp 往回 +24 → -42
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowUp' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -42px, 0)')
  // ArrowLeft 在 maxX=0 时不动（x 仍 0）
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'ArrowLeft' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -42px, 0)', 'x 轴无空间不移动')
  // 其他键：不 preventDefault、不变
  const other = mev(rt.canvas().el, { key: 'a' })
  rt.canvas().props.onKeyDown(other)
  assert.equal(other.prevented, false, '无关键不得 preventDefault')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -42px, 0)')
  // 来自卡片（冒泡）的按键：target != currentTarget → 忽略
  const cardKey = mev(rt.card('v1').el, { key: 'ArrowDown', target: rt.card('v1').el, currentTarget: rt.canvas().el })
  rt.canvas().props.onKeyDown(cardKey)
  assert.equal(cardKey.prevented, false, '卡片上的按键不抢')
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -42px, 0)')
  // Home 复位：transform 0、resetting=true
  rt.canvas().props.onKeyDown(mev(rt.canvas().el, { key: 'Home' }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, 0px, 0)')
  assert.equal(rt.canvas().props['data-resetting'], 'true', '复位开始置 resetting')
  assert.equal(rt.canvas().props['data-dragging'], 'false')
  let reset = rt.find((h) => h.props['data-flow-reset'] !== undefined)!
  assert.equal(reset.props.disabled, true, '复位后按钮回到 disabled')
  await delay(230)
  assert.equal(rt.canvas().props['data-resetting'], 'false', '180ms 后 resetting 回到 false')

  // 复位按钮：先拖到 -60，再点按钮 → 0 + 焦点回画布
  rt.canvas().props.onPointerDown(pev(rt.canvas().el, { clientX: 100, clientY: 100 }))
  rt.canvas().props.onPointerMove(pev(rt.canvas().el, { clientX: 100, clientY: 40 }))
  assert.equal(rt.viewport().el.style.transform, 'translate3d(0px, -60px, 0)')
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
  assert.equal(vpStyle.width, 532)
  assert.equal(vpStyle.height, 292)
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
