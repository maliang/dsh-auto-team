/**
 * r80 · QA 独立验收（迁移到 r84 依赖层级 + 角色容器）
 *
 * 原 r80「同波次并行角色块并排」→ r81 泳道 → r82 角色列 → r84 依赖层级 + 角色容器。
 * 本文件保留 QA 独立性：另一组角色 r0..rK、另一组任务 id、另一组时间基准 B，按 r84 设计
 * 逐值硬编码期望几何，并覆盖 DOM/aria/图例/CSS、同角色合并、diamond、100 容器与纯函数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_DRAG_THRESHOLD,
  flowLayoutOf,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const B = 1_766_000_000_000
const MIN = 60_000

function task(
  id: string,
  roleId: string,
  startMin: number | null,
  endMin: number | null,
  status: TaskStatus = 'done',
  roleName?: string,
): FlowNodeView {
  const duration =
    startMin === null || endMin === null
      ? ({ state: 'not-started', text: '未开始' } as const)
      : ({
          state: 'done',
          text: '计时中',
          startAt: B + startMin * MIN,
          endAt: B + endMin * MIN,
        } as const)
  return {
    id,
    title: `任务-${id}`,
    status,
    roleId,
    roleName: roleName ?? (roleId.startsWith('r') ? `角色${roleId.slice(1)}` : roleId),
    column: 0,
    row: 0,
    usage: { source: 'provider', text: '1.00K', tokens: { total: 1000 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 4, rows: 4 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

type Layout = ReturnType<typeof flowLayoutOf>

/** k 个互不相同的角色各 1 卡（无 edges → 同层 k 个角色容器，列序 = 首次出现顺序）。 */
function kContainers(k: number): FlowView {
  const nodes: FlowNodeView[] = []
  for (let j = 0; j < k; j += 1) {
    nodes.push(task(`q${j}`, `r${j}`, j, j + 1))
  }
  return flowOf(nodes)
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

function diamondFlow(): FlowView {
  return flowOf(
    [
      task('A', 'r0', 0, 5),
      task('B', 'r1', 10, 15),
      task('C', 'r1', 10, 15),
      task('D', 'r2', 20, 25),
    ],
    [edge('A', 'B'), edge('A', 'C'), edge('B', 'D', false), edge('C', 'D', false)],
  )
}

/* ───────────────────────────── 几何 ───────────────────────────── */

test('QA01 三个同层容器 @860：x=[12,300,588]、宽 260 均分、y=38、总高 176', () => {
  const layout = flowLayoutOf(kContainers(3), 860)
  assert.equal(layout.width, 860)
  assert.equal(layout.height, 176)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:r0', 'stage:0:1:r1', 'stage:0:2:r2'])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 300, 588])
  assert.deepEqual(layout.stages.map((s) => s.width), [260, 260, 260])
  assert.deepEqual(layout.stages.map((s) => s.y), [38, 38, 38])
  assert.deepEqual(layout.stages.map((s) => s.height), [126, 126, 126])
  assert.deepEqual(layout.nodes.map((c) => [c.node.id, c.x, c.y, c.width]), [
    ['q0', 21, 79, 242],
    ['q1', 309, 79, 242],
    ['q2', 597, 79, 242],
  ])
  assert.equal(layout.stageLinks.length, 0)
})

test('QA02 容器宽公式：K=2@1006→477；K=4@1248→285；K=5@1500→272.8；均分整宽并扣 28 间隙', () => {
  const w1006 = flowLayoutOf(kContainers(2), 1006)
  assert.equal(w1006.width, 1006)
  assert.deepEqual(w1006.stages.map((s) => s.width), [477, 477])
  assert.deepEqual(w1006.stages.map((s) => s.x), [12, 517])
  assert.deepEqual(w1006.nodes.map((c) => [c.x, c.width]), [[21, 459], [526, 459]])
  const w1248 = flowLayoutOf(kContainers(4), 1248)
  assert.equal(w1248.width, 1248)
  assert.deepEqual(w1248.stages.map((s) => s.width), [285, 285, 285, 285])
  assert.deepEqual(w1248.stages.map((s) => s.x), [12, 325, 638, 951])
  assert.deepEqual(w1248.nodes.map((c) => [c.x, c.width]), [[21, 267], [334, 267], [647, 267], [960, 267]])
  const w1500 = flowLayoutOf(kContainers(5), 1500)
  assert.equal(w1500.width, 1500)
  assert.deepEqual(w1500.stages.map((s) => s.width), [272.8, 272.8, 272.8, 272.8, 272.8])
  assert.deepEqual(w1500.stages.map((s) => s.x), [12, 312.8, 613.6, 914.4, 1215.2])
  near(w1500.nodes[0]!.width, 254.8, 'K=5@1500 卡宽')
  near((w1500.nodes[0]!.x), 21, 'K=5@1500 首卡 x')
  // K=3@1000 与公式 (1000-24-2*28)/3 = 306.67 一致。
  near(flowLayoutOf(kContainers(3), 1000).stages[0]!.width, 306.67, 'K=3@1000 宽')
  void FLOW_CARD_GAP
  void FLOW_COL_GAP
})

test('QA03 容器宽阈值：K=2/3/4/5 临界 568/854/1140/1426；临界下方撑宽，临界恰好均分', () => {
  const cases: Array<[number, number]> = [[2, 568], [3, 854], [4, 1140], [5, 1426]]
  for (const [k, min] of cases) {
    assert.equal(min, 24 + k * FLOW_CONTAINER_MIN_WIDTH + (k - 1) * FLOW_COL_GAP, `K=${k} 公式`)
    const below = flowLayoutOf(kContainers(k), min - 1)
    assert.equal(below.width, min, `K=${k} 临界下方 → ${min}`)
    assert.deepEqual(below.stages.map((s) => s.width), Array(k).fill(258))
    const atMin = flowLayoutOf(kContainers(k), min)
    assert.equal(atMin.width, min)
    assert.deepEqual(atMin.stages.map((s) => s.width), Array(k).fill(258))
    assert.deepEqual(atMin.stages.map((s) => s.x), Array.from({ length: k }, (_, j) => 12 + j * 286))
    assert.equal(atMin.height, 176)
    const wider = flowLayoutOf(kContainers(k), min + 200)
    assert.equal(wider.width, min + 200)
    assert.ok(wider.stages[0]!.width > 258)
    near(wider.stages[0]!.width, (min + 200 - 24 - (k - 1) * 28) / k, `K=${k} 均分`)
  }
})

test('QA04 W=296 侧栏：2 容器撑宽 568 排开可拖拽平移查看；容器不重叠、卡片全在容器内、卡宽 ≥240', () => {
  const layout = flowLayoutOf(kContainers(3), 296)
  assert.equal(layout.width, 854)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 298, 584])
  assert.deepEqual(layout.stages.map((s) => s.width), [258, 258, 258])
  assert.deepEqual(layout.nodes.map((c) => [c.x, c.width]), [[21, 240], [307, 240], [593, 240]])
  for (const c of layout.nodes) {
    const s = layout.stages.find((st) => st.key === c.stageKey)!
    assert.ok(c.x >= s.x && c.x + c.width <= s.x + s.width + 0.01)
    assert.ok(c.y >= s.y && c.y + c.height <= s.y + s.height + 0.01)
    assert.ok(c.width >= 240)
  }
  const two = flowLayoutOf(kContainers(2), 296)
  assert.equal(two.width, 568)
  assert.ok(!rectOverlap(two.stages[0]!, two.stages[1]!))
  assert.equal(flowLayoutOf(kContainers(2), 320).width, 568)
})

test('QA05 容器内网格：宽不足单列、≥504 两列；任意宽度卡不越界、两卡不重叠', () => {
  const single = (n: number, w: number) =>
    flowLayoutOf(
      flowOf(Array.from({ length: n }, (_, i) => task(`s${i}`, 'r0', i, i + 1))),
      w,
    )
  const expect: Array<[number, number, number, number, number, number, number, number]> = [
    // w, cols, rows, stageW, cardW, stageH, layoutH, layoutW
    [240, 1, 2, 258, 240, 214, 264, 282],
    [296, 1, 2, 272, 254, 214, 264, 296],
    [509, 1, 2, 485, 467, 214, 264, 509],
    [510, 1, 2, 486, 468, 214, 264, 510],
    [760, 2, 1, 736, 356, 126, 176, 760],
  ]
  for (const [w, cols, rows, stageW, cardW, stageH, layoutH, layoutW] of expect) {
    const l = single(2, w)
    const s = l.stages[0]!
    assert.equal(s.cols, cols, `W=${w} cols`)
    assert.equal(s.rows, rows, `W=${w} rows`)
    assert.equal(s.width, stageW, `W=${w} stageW`)
    assert.equal(l.nodes[0]!.width, cardW, `W=${w} cardW`)
    assert.equal(s.height, stageH, `W=${w} stageH`)
    assert.equal(l.height, layoutH, `W=${w} layoutH`)
    assert.equal(l.width, layoutW, `W=${w} layoutW`)
    for (const c of l.nodes) {
      assert.ok(c.x >= s.x && c.x + c.width <= s.x + s.width + 0.01)
      assert.ok(c.y >= s.y && c.y + c.height <= s.y + s.height + 0.01)
    }
    if (cols === 2) assert.ok(!rectOverlap(l.nodes[0]!, l.nodes[1]!))
  }
  const three = single(3, 530)
  assert.deepEqual([three.stages[0]!.cols, three.stages[0]!.rows], [2, 2])
  assert.deepEqual(three.nodes.map((c) => [c.node.id, c.row, c.col, c.width]), [
    ['s0', 0, 0, 241],
    ['s1', 0, 1, 241],
    ['s2', 1, 0, 241],
  ])
})

test('QA06 容器高按各自卡数：3 卡高 302、1 卡高 126 → 总高 352；3 层单卡链 → 总高 536、层 y=12/192/372', () => {
  const flow = flowOf([
    task('a0', 'r0', 0, 1),
    task('a1', 'r0', 1, 2),
    task('a2', 'r0', 2, 3),
    task('b0', 'r1', 0, 1),
  ])
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.width, 568)
  assert.equal(l.height, 352, '12 + 26 + max(302,126) + 12')
  assert.deepEqual(l.stages.map((s) => s.height), [302, 126])
  assert.deepEqual(l.levels.map((lv) => lv.height), [26 + 302])
  const chain = flowLayoutOf(
    flowOf(
      [task('c0', 'r0', 0, 1), task('c1', 'r1', 10, 11), task('c2', 'r2', 20, 21)],
      [edge('c0', 'c1'), edge('c1', 'c2')],
    ),
    296,
  )
  assert.equal(chain.height, 536)
  assert.deepEqual(chain.levels.map((lv) => [lv.key, lv.y, lv.height, lv.containerCount]), [
    ['tier:0', 12, 152, 1],
    ['tier:1', 192, 152, 1],
    ['tier:2', 372, 152, 1],
  ])
  assert.deepEqual(chain.stages.map((s) => s.y), [38, 218, 398])
})

test('QA07 根容器分叉两个角色容器：连线 straight/down、跨列走 28 间隙中线；W=860 与 W=296 两套几何', () => {
  const flow = flowOf(
    [task('root', 'r0', 0, 10), task('x1', 'r1', 10, 20), task('x2', 'r2', 10, 20)],
    [edge('root', 'x1'), edge('root', 'x2')],
  )
  const l860 = flowLayoutOf(flow, 860)
  assert.deepEqual(l860.stages.map((s) => s.key), ['stage:0:0:r0', 'stage:1:0:r1', 'stage:1:1:r2'])
  assert.deepEqual(l860.stages.map((s) => [s.x, s.y, s.width]), [[12, 38, 404], [12, 218, 404], [444, 218, 404]])
  assert.deepEqual(l860.stageLinks.map((l) => [l.kind, l.fromTask, l.toTask, l.edges, l.d]), [
    ['straight', 'root', 'x1', ['root->x1'], 'M 214 164 L 214 218'],
    ['down', 'root', 'x2', ['root->x2'], 'M 214 164 V 178 H 646 V 218'],
  ] as unknown as typeof l860.stageLinks.map extends never ? never : never)
  const l296 = flowLayoutOf(flow, 296)
  assert.equal(l296.width, 568)
  assert.deepEqual(l296.stageLinks.map((l) => l.d), ['M 141 164 L 141 218', 'M 141 164 V 178 H 427 V 218'])
  assert.deepEqual(l296.stageLinks.map((l) => [l.fromLevel, l.toLevel, l.fromCol, l.toCol]), [[0, 1, 0, 0], [0, 1, 0, 1]])
})

test('QA08 upstreamDone 取贡献边：false → 虚线，true/缺省 → 实线；目标 pending 不影响', () => {
  const l = flowLayoutOf(
    flowOf(
      [
        task('X', 'r0', 0, 5, 'done'),
        task('Y', 'r1', 10, 15, 'pending'),
        task('Z', 'r2', 20, 25, 'done'),
      ],
      [edge('X', 'Y', false), edge('Y', 'Z', true)],
    ),
    860,
  )
  assert.deepEqual(l.stageLinks.map((k) => k.upstreamDone), [false, true])
  const def = flowLayoutOf(
    flowOf([task('P', 'r0', 0, 5), task('Q', 'r1', 10, 15)], [{ from: 'P', to: 'Q' } as FlowEdgeView]),
    860,
  )
  assert.equal(def.stageLinks[0]!.upstreamDone, true)
  // 同一容器对多条贡献边，任一 false → false，且 fromTask/toTask 取首条贡献边。
  const merged = flowLayoutOf(
    flowOf(
      [task('P', 'r0', 0, 5), task('Q', 'r0', 0, 5), task('R', 'r1', 10, 15)],
      [edge('P', 'R', true), edge('Q', 'R', false)],
    ),
    860,
  )
  assert.equal(merged.stageLinks.length, 1)
  assert.deepEqual(merged.stageLinks[0]!.edges, ['P->R', 'Q->R'])
  assert.equal(merged.stageLinks[0]!.upstreamDone, false)
  assert.deepEqual([merged.stageLinks[0]!.fromTask, merged.stageLinks[0]!.toTask], ['P', 'R'])
})

test('QA09 同角色同层多卡合并一个容器：按时间/计划序；无时间排后；容器列序按时间序首现', () => {
  const l = flowLayoutOf(
    flowOf([
      task('late', 'r0', 8, 9),
      task('none1', 'r1', null, null),
      task('sameA', 'r0', 2, 5),
      task('sameB', 'r0', 2, 4),
      task('early', 'r0', 0, 3),
      task('none2', 'r1', null, null),
    ]),
    860,
  )
  assert.deepEqual(l.stages.map((s) => s.key), ['stage:0:0:r0', 'stage:0:1:r1'])
  assert.deepEqual(l.stages.map((s) => s.count), [4, 2])
  assert.deepEqual(l.stages[0]!.nodes.map((c) => c.node.id), ['early', 'sameB', 'sameA', 'late'])
  assert.deepEqual(l.stages[1]!.nodes.map((c) => c.node.id), ['none1', 'none2'])
  assert.deepEqual(l.nodes.map((c) => c.node.id), ['early', 'sameB', 'sameA', 'late', 'none1', 'none2'])
  // 状态不参与排序 / 分组。
  const statusMix = flowLayoutOf(
    flowOf([task('undatedDone', 'r0', null, null, 'done'), task('datedPending', 'r0', 0, 5, 'pending')]),
    860,
  )
  assert.deepEqual(statusMix.stages[0]!.nodes.map((c) => c.node.id), ['datedPending', 'undatedDone'])
})

test('QA10 diamond 汇合：同角色 B/C 合并为一个容器、D 只在角色容器出现一次；容器级连线 2 条', () => {
  const l = flowLayoutOf(diamondFlow(), 860)
  assert.equal(l.width, 860)
  assert.equal(l.height, 536)
  assert.deepEqual(l.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width]), [
    ['stage:0:0:r0', 0, 0, 12, 38, 836],
    ['stage:1:0:r1', 1, 0, 12, 218, 836],
    ['stage:2:0:r2', 2, 0, 12, 398, 836],
  ])
  assert.deepEqual(l.stages.map((s) => s.count), [1, 2, 1])
  assert.deepEqual(l.stages[1]!.nodes.map((c) => [c.node.id, c.row, c.col, c.x, c.width]), [
    ['B', 0, 0, 21, 406],
    ['C', 0, 1, 433, 406],
  ])
  assert.deepEqual(l.nodes.map((c) => c.node.id), ['A', 'B', 'C', 'D'])
  assert.deepEqual(l.stageLinks.map((k) => [k.key, k.kind, k.upstreamDone, k.d]), [
    ['stage:0:0:r0->stage:1:0:r1', 'straight', true, 'M 430 164 L 430 218'],
    ['stage:1:0:r1->stage:2:0:r2', 'straight', false, 'M 430 344 L 430 398'],
  ])
  assert.deepEqual(l.stageLinks.map((k) => [k.fromTask, k.toTask, k.edges]), [
    ['A', 'B', ['A->B', 'A->C']],
    ['B', 'D', ['B->D', 'C->D']],
  ])
})

test('QA11 key/index/count/allDone/name/icon：按层+列+roleKey，序号全局顺延；allDone 仅全 done', () => {
  const l = flowLayoutOf(
    flowOf(
      [
        task('a', 'r0', 0, 5, 'done'),
        task('b', 'r1', 10, 15, 'pending'),
        task('c', 'r1', 10, 15, 'done'),
        task('d', 'r2', 20, 25, 'done'),
      ],
      [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')],
    ),
    860,
  )
  assert.deepEqual(l.stages.map((s) => s.key), [
    'stage:0:0:r0',
    'stage:1:0:r1',
    'stage:2:0:r2',
  ])
  assert.deepEqual(l.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(l.stages.map((s) => s.count), [1, 2, 1])
  assert.deepEqual(l.stages.map((s) => s.allDone), [true, false, true])
  assert.deepEqual(l.stages.map((s) => s.name), ['角色0', '角色1', '角色2'])
  assert.deepEqual(l.stages.map((s) => s.icon), [
    flowStageIconOf('r0', 'r0'),
    flowStageIconOf('r1', 'r1'),
    flowStageIconOf('r2', 'r2'),
  ])
})

test('QA12 100 个角色容器：宽度 28596、x 等差 286、key 唯一、序号 0..99、末容器 x=28326', () => {
  const l = flowLayoutOf(kContainers(100), 1000)
  assert.equal(l.stages.length, 100)
  assert.equal(l.width, 28596, '24 + 100*258 + 99*28')
  assert.equal(l.height, 176)
  assert.equal(l.stages[0]!.x, 12)
  assert.equal(l.stages[1]!.x, 298)
  assert.equal(l.stages[99]!.x, 28326)
  assert.equal(l.stages[99]!.key, 'stage:0:99:r99')
  assert.equal(l.stages[99]!.index, 99)
  assert.equal(l.stages[0]!.width, 258)
  assert.equal(new Set(l.stages.map((s) => s.key)).size, 100)
  for (let i = 1; i < l.stages.length; i += 1) {
    assert.equal(l.stages[i]!.x - l.stages[i - 1]!.x, 286)
    assert.equal(l.stages[i]!.col, i)
    assert.ok(!rectOverlap(l.stages[i - 1]!, l.stages[i]!))
  }
  assert.deepEqual(l.levels.map((lv) => [lv.key, lv.containerCount, lv.count]), [['tier:0', 100, 100]])
})

test('QA13 无时间多角色：无 edges 按角色归容器，列序 = 任务时间序首现（无时间排后），同容器内无时间排后', () => {
  const l = flowLayoutOf(
    flowOf([
      task('p1', 'r1', null, null),
      task('p2', 'r0', 0, 5),
      task('p3', 'r1', 2, 4),
      task('p4', 'r2', null, null),
      task('p5', 'r0', 1, 3),
    ]),
    860,
  )
  assert.deepEqual(l.stages.map((s) => s.key), ['stage:0:0:r0', 'stage:0:1:r1', 'stage:0:2:r2'])
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.stageKey, c.x, c.y]), [
    ['p2', 'stage:0:0:r0', 21, 79],
    ['p5', 'stage:0:0:r0', 21, 167],
    ['p3', 'stage:0:1:r1', 309, 79],
    ['p1', 'stage:0:1:r1', 309, 167],
    ['p4', 'stage:0:2:r2', 597, 79],
  ])
})

test('QA14 纯函数：深冻结入参不改、两次调用 deepEqual、非法宽度归一、空计划 exact', () => {
  const flow = deepFreeze(diamondFlow())
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 860)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(flowLayoutOf(flow, 860), first)
  assert.deepEqual(
    first.nodes.map((c) => c.node.id),
    first.levels.flatMap((lv) => lv.stages.flatMap((s) => s.nodes.map((c) => c.node.id))),
  )
  for (const bad of [0, -10, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(flowLayoutOf(kContainers(2), bad).width, 568)
  }
  assert.equal(flowLayoutOf(kContainers(1), 296.9).width, 296)
  assert.deepEqual(flowLayoutOf(flowOf([]), 860), {
    width: 860,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
    levels: [],
  })
  const one = flowLayoutOf(kContainers(1), 296)
  assert.deepEqual([one.width, one.height, one.stages[0]!.x, one.stages[0]!.y, one.nodes[0]!.width], [296, 176, 12, 38, 254])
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
    useId: () => ':r84q:',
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

function render(flow: FlowView): HostNode[] {
  return collect(makeCanvas()({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'

test('QA15 渲染 diamond：容器头 aria + 计数徽标 ×2 + 图例四段 + 画布 aria + 可见角色名', () => {
  const nodes = render(diamondFlow())
  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), [
    'stage:0:0:r0',
    'stage:1:0:r1',
    'stage:2:0:r2',
  ])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => h.props[ARIA]), [
    '第 1 层角色容器：角色0，共 1 个任务，全部完成',
    '第 2 层角色容器：角色1，共 2 个任务，全部完成',
    '第 3 层角色容器：角色2，共 1 个任务，全部完成',
  ])
  assert.deepEqual(withHook(nodes, 'data-flow-stage-count').map(text), ['×2'])
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(
    legend.props.title,
    '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成',
  )
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 3 层（依赖层级）、3 个角色容器、4 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  const roles = withHook(nodes, 'data-flow-node-role').map(text)
  assert.ok(roles.some((t) => t.includes('角色0')))
  assert.ok(roles.some((t) => t.includes('角色1')))
  assert.ok(roles.some((t) => t.includes('角色2')))
  const paths = withHook(nodes, 'data-flow-stage-link')
  assert.deepEqual(paths.map((p) => [p.props['data-flow-link-kind'], p.props['data-upstream-done']]), [
    ['straight', 'true'],
    ['straight', 'false'],
  ])
  assert.match(String(paths[1]!.props.markerEnd), /-undone\)$/)
})

test('QA16 渲染单层单容器/空计划：无图例、aria 后缀逐段组合；空态文案与 aria', () => {
  const one = render(flowOf([task('only', 'r0', 0, 5)]))
  assert.equal(withHook(one, 'data-flow-legend').length, 0)
  const canvas = one.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 1 层（依赖层级）、1 个角色容器、1 个任务；每层自上而下，同一层内角色容器从左到右',
  )
  const two = render(kContainers(2))
  const legend = withHook(two, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '同层同一角色的任务 = 一个角色容器')
  assert.equal(withHook(two, 'data-flow-tier').length, 1)
  const empty = render(flowOf([]))
  const section = empty.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props[ARIA], '依赖流程图')
  assert.equal(text(empty.find((n) => n.props['data-flow-empty'] !== undefined)!), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  assert.equal(empty.find((n) => n.props['data-flow-canvas'] !== undefined)!.props[ARIA], '依赖流程图，暂无任务')
})

test('QA17 源码守卫：无旧 wave/lane/角色列残留；flow 样式只用 font 简写；拖拽平移/键盘/原生 button/图例仍在', () => {
  for (const legacy of [
    'waveBlocks', 'waveLayout', 'fromWave', 'toWave', 'data-flow-wave-layout',
    'data-flow-stage-concurrent', 'data-flow-lane-index', 'data-flow-stage-badge',
    '上一波次', '上一阶段', '角色列', '链路流程',
  ]) {
    assert.equal(CANVAS_SOURCE.includes(legacy), false, `FlowCanvas 残留 ${legacy}`)
    assert.equal(STYLES_SOURCE.includes(legacy), false, `styles 残留 ${legacy}`)
  }
  const start = STYLES_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
  const end = STYLES_SOURCE.indexOf('/* ── 记忆列表：44px')
  assert.ok(start >= 0 && end > start)
  const css = STYLES_SOURCE.slice(start, end)
  assert.equal(/font-size\s*:/.test(css), false, 'flow 段不允许 font-size')
  assert.match(css, /\[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  assert.match(css, /\[data-flow-canvas\][\s\S]*?max-height:\s*480px/)
  assert.match(css, /\[data-flow-canvas\][\s\S]*?touch-action:\s*none/)
  // 拖拽平移 / 键盘 / 复位 / 原生 button 仍在源码中。
  assert.equal(FLOW_DRAG_THRESHOLD, 4)
  assert.match(CANVAS_SOURCE, /flowDragMoved/)
  assert.match(CANVAS_SOURCE, /FLOW_KEY_STEP/)
  assert.match(CANVAS_SOURCE, /data-flow-reset/)
  assert.match(CANVAS_SOURCE, /onKeyDown/)
  assert.match(CANVAS_SOURCE, /translate3d\(/)
  assert.match(CANVAS_SOURCE, /<button[\s\S]*?data-flow-node=\{node\.id\}/)
  assert.match(CANVAS_SOURCE, /data-flow-stage-head[\s\S]*?role="heading"[\s\S]*?aria-level=\{4\}/)
  assert.match(CANVAS_SOURCE, /\.join\('；'\)/)
  assert.match(CANVAS_SOURCE, /实线箭头表示上游已完成，虚线表示上游未完成/)
  assert.equal(CANVAS_SOURCE.includes('data-flow-page-nav'), false)
})
