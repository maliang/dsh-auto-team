/**
 * r80 · 迁移（r84 依赖层级 + 角色容器）：同层多容器并排几何 / 容器高 / 网格 / 宽度归一 / 分叉层级 / 渲染覆盖。
 *
 * r80 原「同波次并行角色块并排」→ r81 泳道 → r82 角色列 → r84 `docs/teamflow/...` 依赖层级 + 角色容器。
 * 保留同类覆盖：并排宽度表、宽度退化（整图横向撑宽 + 拖拽平移）、容器高随内容、
 * 容器编号/key/count/allDone、依赖层级 geometry、纯函数、渲染 aria/图例/样式守卫。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_CARD_MIN_WIDTH,
  FLOW_CARD_ROW_GAP,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const T = new Date(2026, 11, 17, 9, 0, 0).getTime()
const MIN = 60_000
const USAGE = { source: 'provider' as const, text: '2.00K', tokens: { total: 2000 } }

function cardOf(
  id: string,
  roleId: string,
  roleName: string,
  startAt: number | undefined,
  endAt: number | undefined,
  status: TaskStatus = 'done',
): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId,
    roleName,
    column: 0,
    row: 0,
    usage: USAGE,
    duration:
      startAt === undefined
        ? { text: '—', state: 'not-started' }
        : {
            text: '1 分钟',
            state: 'done',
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

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: 期望 ${expected}，实际 ${actual}`)
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
    Object.freeze(value)
  }
  return value
}

const ROLE = ['arch', 'ops', 'sec', 'pm', 'docs'] as const
const NAME = ['架构', '运维', '安全', '产品', '文档'] as const

/** k 个同层角色各 1 卡（无依赖边 → 同一层 k 个角色容器）。 */
function multiRoleFlow(k: number, startAt = T): FlowView {
  const nodes: FlowNodeView[] = []
  for (let j = 0; j < k; j += 1) {
    nodes.push(cardOf(`m${j}`, ROLE[j % ROLE.length]!, NAME[j % NAME.length]!, startAt, startAt + 10 * MIN))
  }
  return flowOf(nodes)
}

/** 同层 k 个角色容器，第 j 个装 counts[j] 张卡（同角色无依赖 → 同层级同容器）。 */
function sizedContainers(counts: number[]): FlowView {
  const nodes: FlowNodeView[] = []
  counts.forEach((count, j) => {
    for (let i = 0; i < count; i += 1) {
      nodes.push(cardOf(`l${j}c${i}`, ROLE[j]!, NAME[j]!, T + i * MIN, T + i * MIN + 30_000))
    }
  })
  return flowOf(nodes)
}

/** R(pm) → A(arch), B(ops)；A→C1(sec), B→C2(sec)：3 层 5 容器。 */
function branchFlow(): FlowView {
  return flowOf(
    [
      cardOf('R', 'pm', '产品', T, T + 5 * MIN),
      cardOf('A', 'arch', '架构', T + 10 * MIN, T + 20 * MIN),
      cardOf('B', 'ops', '运维', T + 10 * MIN, T + 20 * MIN),
      cardOf('C1', 'sec', '安全', T + 30 * MIN, T + 40 * MIN),
      cardOf('C2', 'sec', '安全', T + 30 * MIN, T + 40 * MIN),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('A', 'C1'), edge('B', 'C2')],
  )
}

/* ───────────────────────────── 几何 ───────────────────────────── */

test('r80→r84① 同层三容器并排：W≤854 恒 258 宽（x=12/298/584）、W=1000 均分、W=1139/1140 临界', () => {
  const at = (w: number) => flowLayoutOf(multiRoleFlow(3), w)
  for (const w of [240, 296, 509, 510, 760, 800, 853, 854]) {
    const layout = at(w)
    assert.equal(layout.width, 854, `W=${w} → 撑宽 854 (24+3*258+2*28)`)
    assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:arch', 'stage:0:1:ops', 'stage:0:2:sec'])
    assert.deepEqual(layout.stages.map((s) => s.x), [12, 298, 584])
    assert.deepEqual(layout.stages.map((s) => s.width), [258, 258, 258])
    assert.deepEqual(layout.stages.map((s) => s.y), [38, 38, 38])
    assert.deepEqual(layout.stages.map((s) => s.height), [126, 126, 126])
    assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 2])
    assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
    assert.deepEqual(layout.nodes.map((c) => c.x), [21, 307, 593])
    assert.deepEqual(layout.nodes.map((c) => c.y), [79, 79, 79])
    assert.deepEqual(layout.nodes.map((c) => c.width), [240, 240, 240])
    assert.equal(layout.height, 176, '12(顶) + 152(层高 26+126) + 12(底)')
  }
  const w1000 = at(1000)
  assert.equal(w1000.width, 1000)
  near(w1000.stages[0]!.width, 306.67, '1000 → colW')
  assert.deepEqual(w1000.stages.map((s) => s.x), [12, 346.67, 681.33])
  near(w1000.stages[0]!.width, 306.67, '1000 → colW #2')
  assert.equal(w1000.height, 176)
  const w1139 = at(1139)
  assert.equal(w1139.width, 1139)
  assert.deepEqual(w1139.stages.map((s) => s.x), [12, 393, 774])
  assert.deepEqual(w1139.stages.map((s) => s.width), [353, 353, 353])
  const w1140 = at(1140)
  assert.equal(w1140.width, 1140)
  near(w1140.stages[0]!.width, 353.33, '1140 → colW')
  // 三容器同层顶对齐、互不重叠、间距恒 28。
  for (const w of [296, 800, 1000, 1139, 1140]) {
    const ss = at(w).stages
    for (let i = 1; i < ss.length; i += 1) {
      near(ss[i]!.x - (ss[i - 1]!.x + ss[i - 1]!.width), FLOW_COL_GAP, `W=${w} 容器间距`)
    }
  }
})

test('r80→r84② 容器宽阈值字面量表：K*258+(K-1)*28+24 = 568/854/1140/1426，临界下方撑宽、临界恰好均分', () => {
  const cases: Array<{ k: number; min: number }> = [
    { k: 2, min: 24 + 2 * FLOW_CONTAINER_MIN_WIDTH + 1 * FLOW_COL_GAP },
    { k: 3, min: 24 + 3 * FLOW_CONTAINER_MIN_WIDTH + 2 * FLOW_COL_GAP },
    { k: 4, min: 24 + 4 * FLOW_CONTAINER_MIN_WIDTH + 3 * FLOW_COL_GAP },
    { k: 5, min: 24 + 5 * FLOW_CONTAINER_MIN_WIDTH + 4 * FLOW_COL_GAP },
  ]
  assert.deepEqual(cases.map((c) => c.min), [568, 854, 1139 + 1, 1425 + 1])
  for (const { k, min } of cases) {
    const below = flowLayoutOf(multiRoleFlow(k), min - 1)
    assert.equal(below.width, min, `K=${k} 临界下方 → 撑宽 ${min}`)
    assert.deepEqual(below.stages.map((s) => s.width), Array(k).fill(258))
    const exact = flowLayoutOf(multiRoleFlow(k), min)
    assert.equal(exact.width, min)
    assert.deepEqual(exact.stages.map((s) => s.width), Array(k).fill(258))
    assert.deepEqual(exact.stages.map((s) => s.x), Array.from({ length: k }, (_, j) => 12 + j * (258 + 28)))
    const wide = flowLayoutOf(multiRoleFlow(k), min + 300)
    assert.equal(wide.width, min + 300)
    assert.ok(wide.stages[0]!.width > 258, 'K 容器放得下时均分整宽')
    near(
      wide.stages[0]!.width,
      (min + 300 - 24 - (k - 1) * 28) / k,
      `K=${k} 均分宽`,
    )
  }
})

test('r80→r84③ 容器高随内容：rows=ceil(n/cols)、height=38+88*rows；整层高取最高容器，较矮容器不拉伸', () => {
  const l = flowLayoutOf(sizedContainers([3, 4]), 296)
  assert.equal(l.width, 568)
  assert.equal(l.height, 440, '12 + 26 + 390 + 12')
  assert.deepEqual(l.stages.map((s) => s.height), [302, 390])
  assert.deepEqual(l.stages.map((s) => s.rows), [3, 4])
  assert.deepEqual(l.stages.map((s) => s.cols), [1, 1])
  assert.deepEqual(l.stages.map((s) => s.y), [38, 38])
  assert.equal(l.levels.length, 1)
  assert.equal(l.levels[0]!.height, 26 + 390)
  assert.deepEqual(
    l.nodes.map((c) => [c.node.id, c.row, c.col, c.y]),
    [
      ['l0c0', 0, 0, 79],
      ['l0c1', 1, 0, 167],
      ['l0c2', 2, 0, 255],
      ['l1c0', 0, 0, 79],
      ['l1c1', 1, 0, 167],
      ['l1c2', 2, 0, 255],
      ['l1c3', 3, 0, 343],
    ],
  )
  // 两容器 [2,1] @760：均分 354 宽，高度 214/126，k 卡宽 336。
  const l2 = flowLayoutOf(sizedContainers([2, 1]), 760)
  assert.equal(l2.width, 760)
  assert.equal(l2.height, 264, '12 + 26 + 214 + 12')
  assert.deepEqual(l2.stages.map((s) => s.width), [354, 354])
  assert.deepEqual(l2.stages.map((s) => s.height), [214, 126])
  assert.deepEqual(l2.stages.map((s) => s.x), [12, 394])
  assert.deepEqual(l2.nodes.map((c) => c.width), [336, 336, 336])
})

test('r80→r84④ 宽不足 = 整图撑宽由拖拽平移查看：W=296 时 3 容器 x=12/298/584 不重叠、卡片全在容器内且不越界', () => {
  const layout = flowLayoutOf(sizedContainers([2, 1, 3]), 296)
  assert.equal(layout.width, 854)
  assert.equal(layout.stages.length, 3)
  for (let i = 0; i < layout.nodes.length; i += 1) {
    const c = layout.nodes[i]!
    const s = layout.stages.find((st) => st.key === c.stageKey)!
    assert.ok(c.x >= s.x && c.x + c.width <= s.x + s.width + 0.01, `${c.node.id} 横向不越容器`)
    assert.ok(c.y >= s.y && c.y + c.height <= s.y + s.height + 0.01, `${c.node.id} 纵向不越容器`)
    assert.ok(c.width >= FLOW_CARD_MIN_WIDTH, `${c.node.id} 卡宽 ≥ ${FLOW_CARD_MIN_WIDTH}`)
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(rectOverlap(c, layout.nodes[j]!), false, `${c.node.id} 与 ${layout.nodes[j]!.node.id} 不重叠`)
    }
  }
  assert.ok(layout.stages[0]!.x + layout.stages[0]!.width < layout.stages[1]!.x)
  assert.ok(layout.stages[1]!.x + layout.stages[1]!.width < layout.stages[2]!.x)
  // 320px 窄宽路径同样全文撑宽（不裁切）。
  assert.equal(flowLayoutOf(sizedContainers([2, 1, 3]), 320).width, 854)
})

test('r80→r84⑤ 容器内网格列数/卡宽字面量表：单容器 527/528/530/760/1000，两列阈值 504', () => {
  const one = (n: number, w: number) => flowLayoutOf(sizedContainers([n]), w)
  const w527 = one(2, 527)
  assert.deepEqual([w527.stages[0]!.cols, w527.stages[0]!.rows], [1, 2])
  assert.equal(w527.stages[0]!.width, 503)
  assert.equal(w527.nodes[0]!.width, 485)
  const w528 = one(2, 528)
  assert.equal(w528.width, 528)
  assert.deepEqual([w528.stages[0]!.cols, w528.stages[0]!.rows], [2, 1])
  assert.equal(w528.nodes[0]!.width, 240)
  assert.deepEqual(w528.nodes.map((c) => [c.node.id, c.row, c.col, c.x]), [
    ['l0c0', 0, 0, 21],
    ['l0c1', 0, 1, 267],
  ])
  const w530 = one(3, 530)
  assert.deepEqual([w530.stages[0]!.cols, w530.stages[0]!.rows], [2, 2])
  assert.equal(w530.nodes[0]!.width, 241)
  assert.deepEqual(w530.nodes.map((c) => [c.node.id, c.row, c.col]), [
    ['l0c0', 0, 0],
    ['l0c1', 0, 1],
    ['l0c2', 1, 0],
  ])
  const w760 = one(3, 760)
  assert.deepEqual([w760.stages[0]!.cols, w760.stages[0]!.rows], [2, 2])
  assert.equal(w760.nodes[0]!.width, 356)
  assert.deepEqual(w760.nodes.map((c) => [c.node.id, c.row, c.col, c.x, c.y]), [
    ['l0c0', 0, 0, 21, 79],
    ['l0c1', 0, 1, 383, 79],
    ['l0c2', 1, 0, 21, 167],
  ])
  const w1000 = one(2, 1000)
  assert.deepEqual([w1000.stages[0]!.cols, w1000.stages[0]!.rows], [2, 1])
  assert.equal(w1000.nodes[0]!.width, 476)
  // 单容器宽 <282 撑宽到 282（colW 258 → 卡宽 240）。
  const tiny = one(1, 240)
  assert.equal(tiny.width, 282)
  assert.equal(tiny.stages[0]!.width, 258)
  assert.equal(tiny.nodes[0]!.width, 240)
  for (const w of [510, 760]) {
    const l = one(1, w)
    assert.equal(l.width, w)
    assert.equal(l.stages[0]!.width, w - 24)
    assert.equal(l.nodes[0]!.width, w - 24 - 18)
  }
})

/* ───────────────────────────── 语义 / 纯函数 ───────────────────────────── */

test('r80→r84⑥ key/index/count/allDone/name/icon 与角色容器口径', () => {
  const flow = flowOf(
    [
      cardOf('t1', 'pm', '产品经理', T, T + 5 * MIN, 'done'),
      cardOf('t2', 'dev', '开发', T + 10 * MIN, T + 20 * MIN, 'pending'),
      cardOf('t3', 'dev', '开发', T + 10 * MIN, T + 20 * MIN, 'done'),
      cardOf('t4', 'qa', 'QA 测试工程师', undefined, undefined, 'pending'),
    ],
  )
  const layout = flowLayoutOf(flow, 854)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:pm', 'stage:0:1:dev', 'stage:0:2:qa'])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, false], 'allDone 仅全部 done')
  assert.deepEqual(layout.stages.map((s) => s.name), ['产品经理', '开发', 'QA 测试工程师'])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 0, 0])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.icon), [
    flowStageIconOf('pm', 'pm'),
    flowStageIconOf('dev', 'dev'),
    flowStageIconOf('qa', 'qa'),
  ])
  assert.equal(layout.stages[1]!.headHeight, FLOW_STAGE_HEAD_HEIGHT)
  // r87：头宽 = 容器宽 − 2×1px 边框
  assert.equal(layout.stages[1]!.headWidth, layout.stages[1]!.width - 2)
  assert.deepEqual(layout.levels.map((lv) => [lv.key, lv.level, lv.containerCount, lv.count]), [
    ['tier:0', 0, 3, 4],
  ])
  // 无 edges 同角色多卡 → 同层同容器，不拆列。
  const sameRole = flowOf([
    cardOf('a', 'arch', '架构', T + 30 * MIN, T + 40 * MIN),
    cardOf('b', 'arch', '架构', T, T + 10 * MIN),
  ])
  const l2 = flowLayoutOf(sameRole, 800)
  assert.equal(l2.stages.length, 1)
  assert.deepEqual(l2.stages[0]!.nodes.map((c) => c.node.id), ['b', 'a'], '容器内按开始时间升序')
  assert.equal(l2.stages[0]!.count, 2)
})

test('r80→r84⑦ 依赖层级：源容器分叉 → 各层容器（3 层 5 容器）；连线一条贡献边一组、kind straight/down', () => {
  const layout = flowLayoutOf(branchFlow(), 296)
  assert.equal(layout.width, 568)
  assert.equal(layout.height, 536)
  assert.deepEqual(layout.stages.map((s) => s.key), [
    'stage:0:0:pm',
    'stage:1:0:arch',
    'stage:1:1:ops',
    'stage:2:0:sec',
    'stage:2:1:sec',
  ])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 1, 1, 2, 2])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 0, 1, 0, 1])
  assert.deepEqual(layout.stages.map((s) => s.mainKey), [
    null,
    'stage:0:0:pm',
    'stage:0:0:pm',
    'stage:1:0:arch',
    'stage:1:1:ops',
  ])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 12, 298, 12, 298])
  assert.deepEqual(layout.stages.map((s) => s.y), [38, 218, 218, 398, 398])
  assert.deepEqual(layout.levels.map((lv) => [lv.key, lv.y, lv.height, lv.count, lv.containerCount]), [
    ['tier:0', 12, 152, 1, 1],
    ['tier:1', 192, 152, 2, 2],
    ['tier:2', 372, 152, 2, 2],
  ])
  assert.deepEqual(layout.nodes.map((c) => [c.node.id, c.stageKey, c.stageIndex]), [
    ['R', 'stage:0:0:pm', 0],
    ['A', 'stage:1:0:arch', 1],
    ['B', 'stage:1:1:ops', 2],
    ['C1', 'stage:2:0:sec', 3],
    ['C2', 'stage:2:1:sec', 4],
  ])
  const links = layout.stageLinks
  assert.deepEqual(links.map((l) => l.key), [
    'stage:0:0:pm->stage:1:0:arch',
    'stage:0:0:pm->stage:1:1:ops',
    'stage:1:0:arch->stage:2:0:sec',
    'stage:1:1:ops->stage:2:1:sec',
  ])
  assert.deepEqual(links.map((l) => l.kind), ['straight', 'down', 'straight', 'straight'])
  assert.deepEqual(links.map((l) => [l.fromTask, l.toTask]), [['R', 'A'], ['R', 'B'], ['A', 'C1'], ['B', 'C2']])
  assert.deepEqual(links.map((l) => [l.fromLevel, l.toLevel]), [[0, 1], [0, 1], [1, 2], [1, 2]])
  assert.deepEqual(links.map((l) => [l.fromCol, l.toCol]), [[0, 0], [0, 1], [0, 0], [1, 1]])
  assert.deepEqual(links.map((l) => l.edges), [['R->A'], ['R->B'], ['A->C1'], ['B->C2']])
  assert.deepEqual(links.map((l) => l.d), [
    'M 141 164 L 141 218',
    'M 141 164 V 178 H 427 V 218',
    'M 141 344 L 141 398',
    'M 427 344 L 427 398',
  ])
  assert.deepEqual(links.map((l) => l.upstreamDone), [true, true, true, true])
})

test('r80→r84⑧ upstreamDone 取贡献边（false → 虚线；缺省 true）；allDone 只算本容器', () => {
  const flow = flowOf(
    [
      cardOf('X', 'arch', '架构', T, T + 5 * MIN, 'done'),
      cardOf('Y', 'ops', '运维', T + 10 * MIN, T + 15 * MIN, 'pending'),
      cardOf('Z', 'sec', '安全', T + 20 * MIN, T + 25 * MIN, 'done'),
    ],
    [edge('X', 'Y', false), edge('Y', 'Z', true)],
  )
  const layout = flowLayoutOf(flow, 800)
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true])
  assert.deepEqual(layout.stages.map((s) => s.name), ['架构', '运维', '安全'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [false, true])
  assert.equal(layout.levels.length, 3)
  assert.deepEqual(layout.stageLinks.map((l) => l.d), [
    'M 400 164 L 400 218',
    'M 400 344 L 400 398',
  ])
  // 缺省 upstreamDone 视为 true；同容器对的多条贡献边合并为一条，任一 false → 整条虚线。
  const flow2 = flowOf(
    [
      cardOf('P', 'arch', '架构', T, T + 5 * MIN),
      cardOf('Q', 'arch', '架构', T, T + 5 * MIN),
      cardOf('R', 'ops', '运维', T + 10 * MIN, T + 15 * MIN),
    ],
    [{ from: 'P', to: 'R' } as FlowEdgeView, edge('Q', 'R', false)],
  )
  const l2 = flowLayoutOf(flow2, 800)
  assert.equal(l2.stageLinks.length, 1, '同容器对多条边合并成一条容器级箭头')
  assert.deepEqual(l2.stageLinks[0]!.edges, ['P->R', 'Q->R'])
  assert.equal(l2.stageLinks[0]!.fromTask, 'P')
  assert.equal(l2.stageLinks[0]!.upstreamDone, false)
  assert.equal(l2.stageLinks[0]!.kind, 'straight')
})

test('r80→r84⑨ 纯函数：冻结入参不改、两次 deepEqual、nodes=levels 展平、空计划精确形状', () => {
  const flow = deepFreeze(branchFlow())
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 800)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(flowLayoutOf(flow, 800), first)
  assert.deepEqual(
    first.nodes.map((c) => c.node.id),
    first.levels.flatMap((lv) => lv.stages.flatMap((s) => s.nodes.map((c) => c.node.id))),
  )
  assert.deepEqual(
    first.stages.map((s) => s.key),
    first.levels.flatMap((lv) => lv.stages.map((s) => s.key)),
  )
  assert.equal(new Set(first.nodes.map((c) => c.node.id)).size, 5)
  const empty = flowLayoutOf(flowOf([]), 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  assert.equal('axis' in empty, false)
  assert.equal('gaps' in empty, false)
  // 非法宽度归一：<240/NaN/负值 → 240（3 容器 → 撑宽 854）；296.9 → 296。
  for (const bad of [0, -100, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(flowLayoutOf(multiRoleFlow(3), bad).width, 854)
  }
  const frac = flowLayoutOf(multiRoleFlow(1), 296.9)
  assert.equal(frac.width, 296)
  assert.equal(frac.stages[0]!.width, 272)
})

/* ───────────────────────────── 渲染 / 样式 ───────────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const CANVAS_SOURCE = readFileSync(CANVAS_FILE, 'utf8')
const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const COMPILED_CANVAS = ts.transpileModule(CANVAS_SOURCE, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
  fileName: CANVAS_FILE,
}).outputText

type HostNode = { type: string; props: Record<string, unknown> }

function makeCanvas(): (props: Record<string, unknown>) => unknown {
  const reactShim: Record<string, unknown> = {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r84:',
    useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => [v, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
  const localRequire = (id: string): unknown => {
    if (id === 'react') return reactShim
    if (id.startsWith('.')) return require(join(dirname(CANVAS_FILE), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', COMPILED_CANVAS)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
}

function isEl(value: unknown): value is { type: unknown; props: Record<string, unknown> } {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function collect(value: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(value)) {
    for (const child of value) collect(child, out)
    return out
  }
  if (!isEl(value)) return out
  if (typeof value.type === 'function') {
    collect((value.type as (props: Record<string, unknown>) => unknown)(value.props), out)
    return out
  }
  if (typeof value.type === 'string') out.push({ type: value.type, props: value.props })
  collect(value.props.children, out)
  return out
}

function text(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'boolean') return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(text).join('')
  if (!isEl(value)) return ''
  if (typeof value.type === 'function') {
    return text((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  }
  return text(value.props.children)
}

function withHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((n) => n.props[hook] !== undefined)
}

/** 挂载面 = FlowCanvas；hook shim 下 useState(0) 固定走 FLOW_DEFAULT_WIDTH=296 布局（与 r80 原测一致）。 */
function render(flow: FlowView): HostNode[] {
  return collect(makeCanvas()({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'

test('r80→r84⑩ 渲染 3 容器 @296：data-flow-tier/stage/col、容器头 aria、图例、画布 aria、无旧字段', () => {
  const nodes = render(multiRoleFlow(3))
  const tiers = withHook(nodes, 'data-flow-tier')
  assert.equal(tiers.length, 1)
  assert.equal(tiers[0]!.props['data-flow-level'], '0')
  const tierHeads = withHook(nodes, 'data-flow-tier-head')
  assert.equal(tierHeads.length, 1)
  assert.equal(tierHeads[0]!.props[ARIA], '第 1 层：3 个角色容器，3 个任务')
  assert.equal(tierHeads[0]!.props.role, 'heading')
  assert.equal(tierHeads[0]!.props['aria-level'], 3)
  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), [
    'stage:0:0:arch',
    'stage:0:1:ops',
    'stage:0:2:sec',
  ])
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-container-col']), ['0', '1', '2'])
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-level']), ['0', '0', '0'])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.equal(heads.length, 3)
  const containerNames = ['架构', '运维', '安全']
  heads.forEach((h, i) => {
    assert.equal(h.props[ARIA], `第 1 层角色容器：${containerNames[i]}，共 1 个任务，全部完成`)
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 4)
  })
  const names = withHook(nodes, 'data-flow-stage-name')
  assert.deepEqual(names.map(text), containerNames)
  assert.equal(withHook(nodes, 'data-flow-stage-count').length, 0, 'count=1 不渲染数量徽标')
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 1 层（依赖层级）、3 个角色容器、3 个任务；每层自上而下，同一层内角色容器从左到右',
  )
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同层同一角色的任务 = 一个角色容器')
  assert.equal(text(legend), '同层同一角色的任务 = 一个角色容器')
  const all = JSON.stringify(nodes.map((n) => n.props))
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-lane-index', 'data-flow-stage-badge', '上一波次', '同时']) {
    assert.equal(all.includes(legacy), false, `渲染不得残留 ${legacy}`)
  }
})

test('r80→r84⑪ 渲染带依赖连线 @296：path 在卡前、data-flow-link-* 属性、实虚 marker、层/容器文案', () => {
  const nodes = render(branchFlow())
  const paths = withHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, 4)
  assert.equal(paths[0]!.type, 'path')
  assert.equal(paths[0]!.props['data-flow-link-kind'], 'straight')
  assert.equal(paths[1]!.props['data-flow-link-kind'], 'down')
  assert.equal(paths[0]!.props['data-flow-link-from-stage'], 'stage:0:0:pm')
  assert.equal(paths[0]!.props['data-flow-link-to-stage'], 'stage:1:0:arch')
  assert.equal(paths[0]!.props['data-flow-link-from-level'], '0')
  assert.equal(paths[0]!.props['data-flow-link-to-level'], '1')
  assert.equal(paths[0]!.props['data-flow-link-from'], 'R')
  assert.equal(paths[0]!.props['data-flow-link-to'], 'A')
  assert.equal(paths[1]!.props['data-flow-link-to'], 'B')
  assert.equal(paths[0]!.props['data-upstream-done'], 'true')
  assert.equal(String(paths[0]!.props.markerEnd).startsWith('url(#'), true)
  assert.match(String(paths[0]!.props.markerEnd), /-done\)$/)
  const pathIndex = nodes.indexOf(paths[0]!)
  const cardIndex = nodes.findIndex((n) => n.type === 'button' && n.props['data-flow-node'] !== undefined)
  assert.ok(pathIndex >= 0 && cardIndex > pathIndex, '连线在卡片之前渲染（卡 z3 > 线 z2）')
  const cards = withHook(nodes, 'data-flow-node')
  assert.deepEqual(cards.map((b) => b.props['data-flow-node']), ['R', 'A', 'B', 'C1', 'C2'])
  assert.deepEqual(cards.map((b) => b.props['data-flow-stage-index']), ['0', '1', '2', '3', '4'])
  // 节点卡保留可见角色名。
  const roleTexts = withHook(nodes, 'data-flow-node-role').map(text)
  assert.ok(roleTexts.some((t) => t.includes('产品')), '角色名 产品 可见')
  assert.ok(roleTexts.some((t) => t.includes('安全')), '角色名 安全 可见')
  const tiers = withHook(nodes, 'data-flow-tier')
  assert.equal(tiers.length, 3)
  assert.deepEqual(tiers.map((t) => t.props['data-flow-level']), ['0', '1', '2'])
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(
    legend.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )
  const legendText = text(legend)
  assert.match(legendText, /自上而下 = 依赖层级/)
  assert.match(legendText, /同层同一角色的任务 = 一个角色容器/)
  assert.match(legendText, /箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」/)
  assert.match(legendText, /实线 = 上游已完成/)
  assert.match(legendText, /虚线 = 上游未完成/)
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 3 层（依赖层级）、5 个角色容器、5 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
})

test('r80→r84⑫ 渲染单容器：无图例；空态文案；样式守卫（font 简写、overflow hidden、无旧 concurrent/lane）', () => {
  const single = render(flowOf([cardOf('only', 'arch', '架构', T, T + 5 * MIN)]))
  assert.equal(withHook(single, 'data-flow-legend').length, 0)
  const emptyNodes = render(flowOf([]))
  const section = emptyNodes.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props[ARIA], '依赖流程图')
  const p = emptyNodes.find((n) => n.props['data-flow-empty'] !== undefined)!
  assert.equal(text(p), '计划里还没有任务，落盘后这里会按依赖层级列出任务')

  const start = STYLES_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
  const end = STYLES_SOURCE.indexOf('/* ── 记忆列表：44px')
  const css = STYLES_SOURCE.slice(start, end)
  assert.equal(STYLES_SOURCE.includes('data-flow-stage-concurrent'), false)
  assert.equal(STYLES_SOURCE.includes('data-flow-stage-badge'), false)
  assert.equal(/font-size\s*:/.test(css), false, 'flow 段不允许 font-size')
  assert.match(css, /\[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  for (const legacy of ['waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-stage-concurrent', 'data-flow-lane-index', '上一波次', '上一阶段']) {
    assert.equal(CANVAS_SOURCE.includes(legacy), false, `FlowCanvas 不得残留 ${legacy}`)
  }
})
