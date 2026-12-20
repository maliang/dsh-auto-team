/**
 * r81 → r84 迁移 · 实现方测试：流程图「依赖层级 + 角色容器」契约。
 *
 * 原 r81 锁「并行流转链路分线（泳道）」；r84 改为：先按依赖深度分层（level），层内按
 * roleId/roleName 归角色容器（同层 + 同角色；同层同角色多主父时各自成容器，不跨层合并）。
 * 本文件保留 r81 的覆盖：分流/汇合/菱形/多孩子/顺序链/孤立/环/退化/并列根/缺角色/无时间/
 * 状态与 upstreamDone/有效边过滤/key 唯一/宽度几何/同列直连/跨列走廊/多级 span/纯函数/渲染/源码守卫。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_MIN_WIDTH,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

const T = 1_700_000_000_000
const MIN = 60_000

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

function timed(id: string, roleId: string, roleName: string, fromMin: number, toMin: number, status: TaskStatus = 'done'): FlowNodeView {
  return nodeOf(id, { roleId, roleName, status, startAt: T + fromMin * MIN, endAt: T + toMin * MIN })
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

function edge(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function idsOf(stage: { nodes: Array<{ node: { id: string } }> }): string[] {
  return stage.nodes.map((c) => c.node.id)
}

function cardOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const card = layout.nodes.find((c) => c.node.id === id)
  assert.ok(card !== undefined, `缺少卡片 ${id}`)
  return card
}

function stageOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const card = cardOf(layout, id)
  const stage = layout.stages.find((s) => s.key === card.stageKey)
  assert.ok(stage !== undefined, `缺少容器 ${card.stageKey}`)
  return stage
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width - 0.01 &&
    b.x < a.x + a.width - 0.01 &&
    a.y < b.y + b.height - 0.01 &&
    b.y < a.y + a.height - 0.01
  )
}

/** K 个互不相同的角色容器（root 或同层并列都可以）。 */
function kContainers(k: number): FlowView {
  return flowOf(
    Array.from({ length: k }, (_, j) => timed(`q${j}`, `r${j}`, `角色${j}`, j * 10, j * 10 + 5)),
  )
}

/* ─────────── 用户核心场景 A：A→C1、B→C2（C1/C2 同角色不同主父） ─────────── */

function scenarioA(): FlowView {
  return flowOf(
    [
      timed('A', 'frontend', '前端', 0, 10),
      timed('B', 'backend', '后端', 0, 10),
      timed('C1', 'qa', '测试', 20, 30),
      timed('C2', 'qa', '测试', 20, 30),
    ],
    [edge('A', 'C1'), edge('B', 'C2')],
  )
}

test('r81→r84 ① 场景 A：同角色 C1/C2 分属不同主父 → 第 2 层两个 qa 容器各自安放，不合并成一块', () => {
  const l = flowLayoutOf(scenarioA(), 296)
  assert.equal(l.width, 568)
  assert.equal(l.height, 356)
  assert.deepEqual(
    l.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width, idsOf(s)]),
    [
      ['stage:0:0:frontend', 0, 0, 12, 38, 258, ['A']],
      ['stage:0:1:backend', 0, 1, 298, 38, 258, ['B']],
      ['stage:1:0:qa', 1, 0, 12, 218, 258, ['C1']],
      ['stage:1:1:qa', 1, 1, 298, 218, 258, ['C2']],
    ],
  )
  assert.deepEqual(
    l.nodes.map((c) => [c.node.id, c.x, c.y, c.width]),
    [
      ['A', 21, 79, 240],
      ['B', 307, 79, 240],
      ['C1', 21, 259, 240],
      ['C2', 307, 259, 240],
    ],
  )
  assert.deepEqual(
    l.stageLinks.map((k) => [k.kind, k.fromTask, k.toTask, k.fromStage, k.toStage, k.fromLevel, k.toLevel, k.fromIndex, k.toIndex, k.upstreamDone, k.d]),
    [
      ['straight', 'A', 'C1', 'stage:0:0:frontend', 'stage:1:0:qa', 0, 1, 0, 2, true, 'M 141 164 L 141 218'],
      ['straight', 'B', 'C2', 'stage:0:1:backend', 'stage:1:1:qa', 0, 1, 1, 3, true, 'M 427 164 L 427 218'],
    ],
  )
  const w = flowLayoutOf(scenarioA(), 860)
  assert.equal(w.width, 860)
  assert.deepEqual(w.stages.map((s) => [s.x, s.width]), [[12, 404], [444, 404], [12, 404], [444, 404]])
  assert.deepEqual(w.nodes.map((c) => [c.node.id, c.x, c.width]), [
    ['A', 21, 386],
    ['B', 453, 386],
    ['C1', 21, 386],
    ['C2', 453, 386],
  ])
  assert.deepEqual(w.stageLinks.map((k) => k.d), ['M 214 164 L 214 218', 'M 646 164 L 646 218'])
})

test('r81→r84 ② 场景 B（菱形）：B/C 同角色同主父同层 → 合并成一个角色容器；汇合点 D 只出现一次', () => {
  const flow = flowOf(
    [
      timed('A', 'pm', '产品', 0, 5),
      timed('B', 'dev', '开发', 10, 15),
      timed('C', 'dev', '开发', 10, 15),
      timed('D', 'qa', '测试', 20, 25),
    ],
    [edge('A', 'B'), edge('A', 'C'), edge('B', 'D'), edge('C', 'D')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.width, 296)
  assert.equal(l.height, 624)
  assert.equal(l.stages.length, 3)
  assert.deepEqual(idsOf(l.stages[1]!), ['B', 'C'])
  assert.deepEqual(idsOf(l.stages[2]!), ['D'])
  assert.deepEqual(l.nodes.map((c) => c.node.id), ['A', 'B', 'C', 'D'])
  assert.deepEqual(l.nodes.map((c) => c.y), [79, 259, 347, 527])
  assert.deepEqual(l.stageLinks.map((k) => [k.kind, k.fromTask, k.toTask, k.edges, k.fromLevel, k.toLevel, k.d]), [
    ['straight', 'A', 'B', ['A->B', 'A->C'], 0, 1, 'M 148 164 L 148 218'],
    ['straight', 'B', 'D', ['B->D', 'C->D'], 1, 2, 'M 148 432 L 148 486'],
  ])
  const w = flowLayoutOf(flow, 860)
  assert.equal(w.height, 536, '860 宽两列网格 → 同层 B/C 只占一行，三层各 152 高')
  assert.deepEqual(w.stages.map((s) => [s.x, s.width, s.y]), [[12, 836, 38], [12, 836, 218], [12, 836, 398]])
  assert.deepEqual(w.nodes.map((c) => [c.node.id, c.x, c.width]), [
    ['A', 21, 818],
    ['B', 21, 406],
    ['C', 433, 406],
    ['D', 21, 818],
  ])
  assert.deepEqual(w.stageLinks.map((k) => k.d), ['M 430 164 L 430 218', 'M 430 344 L 430 398'])
})

test('r81→r84 ③ 汇入同一张卡：C 只出现一次；主父 A（同列）直连，B 跨列走 down 走廊', () => {
  const flow = flowOf(
    [timed('A', 'dev', '开发', 0, 5), timed('B', 'pm', '产品', 0, 5), timed('C', 'qa', '测试', 10, 15)],
    [edge('A', 'C'), edge('B', 'C')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.nodes.filter((c) => c.node.id === 'C').length, 1)
  assert.deepEqual(l.stages.map((s) => [s.key, s.col, idsOf(s)]), [
    ['stage:0:0:dev', 0, ['A']],
    ['stage:0:1:pm', 1, ['B']],
    ['stage:1:0:qa', 0, ['C']],
  ])
  assert.deepEqual(
    l.stageLinks.map((k) => [k.key, k.kind, k.fromTask, k.toTask, k.d]),
    [
      ['stage:0:0:dev->stage:1:0:qa', 'straight', 'A', 'C', 'M 141 164 L 141 218'],
      ['stage:0:1:pm->stage:1:0:qa', 'down', 'B', 'C', 'M 427 164 V 178 H 141 V 218'],
    ],
  )
})

test('r81→r84 ④ 分叉多孩子 + 同父同角色合并：R→A/A2(qa)、R→B(pm)、R→C(ops)', () => {
  const flow = flowOf(
    [
      timed('R', 'dev', '开发', 0, 5),
      timed('A', 'qa', '测试', 10, 15),
      timed('A2', 'qa', '测试', 10, 15),
      timed('B', 'pm', '产品', 10, 15),
      timed('C', 'ops', '运维', 10, 15),
    ],
    [edge('R', 'A'), edge('R', 'A2'), edge('R', 'B'), edge('R', 'C')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.width, 854)
  assert.equal(l.height, 444)
  assert.deepEqual(idsOf(l.stages[1]!), ['A', 'A2'])
  assert.deepEqual(l.stages.map((s) => [s.key, s.col]), [
    ['stage:0:0:dev', 0],
    ['stage:1:0:qa', 0],
    ['stage:1:1:pm', 1],
    ['stage:1:2:ops', 2],
  ])
  assert.deepEqual(
    l.stageLinks.map((k) => [k.kind, k.toTask, k.toStage, k.d]),
    [
      ['straight', 'A', 'stage:1:0:qa', 'M 141 164 L 141 218'],
      ['down', 'B', 'stage:1:1:pm', 'M 141 164 V 178 H 427 V 218'],
      ['down', 'C', 'stage:1:2:ops', 'M 141 164 V 178 H 713 V 218'],
    ],
  )
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.x, c.y]), [
    ['R', 21, 79],
    ['A', 21, 259],
    ['A2', 21, 347],
    ['B', 307, 259],
    ['C', 593, 259],
  ])
})

test('r81→r84 ⑤ 顺序链 R→A→B→C（角色 dev/qa/dev/qa）：按层角色容器，同角色跨层各自成容器', () => {
  const flow = flowOf(
    [
      timed('R', 'dev', '开发', 0, 5),
      timed('A', 'qa', '测试', 10, 15),
      timed('B', 'dev', '开发', 20, 25),
      timed('C', 'qa', '测试', 30, 35),
    ],
    [edge('R', 'A'), edge('A', 'B'), edge('B', 'C')],
  )
  const l = flowLayoutOf(flow, 860)
  assert.equal(l.width, 860)
  assert.equal(l.height, 716)
  assert.deepEqual(l.stages.map((s) => [s.key, s.level, s.col, s.y, idsOf(s)]), [
    ['stage:0:0:dev', 0, 0, 38, ['R']],
    ['stage:1:0:qa', 1, 0, 218, ['A']],
    ['stage:2:0:dev', 2, 0, 398, ['B']],
    ['stage:3:0:qa', 3, 0, 578, ['C']],
  ])
  assert.equal(new Set(l.stages.map((s) => s.key)).size, 4)
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.y]), [['R', 79], ['A', 259], ['B', 439], ['C', 619]])
  assert.deepEqual(l.stageLinks.map((k) => [k.kind, k.fromTask, k.toTask, k.fromLevel, k.toLevel, k.d]), [
    ['straight', 'R', 'A', 0, 1, 'M 430 164 L 430 218'],
    ['straight', 'A', 'B', 1, 2, 'M 430 344 L 430 398'],
    ['straight', 'B', 'C', 2, 3, 'M 430 524 L 430 578'],
  ])
})

test('r81→r84 ⑥ 孤立节点 / 环 / 自环 / 悬空边 / 重复边：每任务恰出现一次、不抛错、重复边只成一条连线', () => {
  const flow = flowOf(
    [
      timed('X', 'dev', '开发', 0, 5),
      timed('P', 'dev', '开发', 30, 35),
      timed('Q', 'pm', '产品', 30, 35),
      timed('Y', 'pm', '产品', 10, 15),
      timed('Z', 'qa', '测试', 20, 25),
    ],
    [edge('X', 'X'), edge('X', 'ghost'), edge('P', 'Q'), edge('Q', 'P'), edge('Y', 'Z'), edge('Y', 'Z')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.nodes.length, 5)
  assert.equal(new Set(l.nodes.map((c) => c.node.id)).size, 5)
  const placed = l.levels.flatMap((lv) => lv.stages.flatMap((s) => idsOf(s)))
  assert.equal(placed.length, 5)
  assert.deepEqual([...placed].sort(), ['P', 'Q', 'X', 'Y', 'Z'])
  // 自环/悬空被过滤
  assert.equal(l.stageLinks.some((k) => k.fromTask === 'X'), false)
  // 重复边只产生一条容器连线，edges 只记一次
  const yz = l.stageLinks.filter((k) => k.fromTask === 'Y' && k.toTask === 'Z')
  assert.equal(yz.length, 1)
  assert.deepEqual(yz[0]!.edges, ['Y->Z'])
  // r86：同层环（P↔Q 同层）不画线，容器内各自一张卡、依赖仍计入卡片 upstream，不死循环
  assert.deepEqual(l.stageLinks.filter((k) => k.fromTask === 'P' || k.fromTask === 'Q'), [])
  const ring = new Map(l.nodes.map((c) => [c.node.id, c]))
  assert.deepEqual(ring.get('P')!.upstream, ['Q'])
  assert.deepEqual(ring.get('Q')!.upstream, ['P'])
  assert.ok(l.nodes.every((c) => c.upstream.every((id) => typeof id === 'string')))
  assert.deepEqual(flowLayoutOf(flow, 296), l, '重复调用结果一致')
})

test('r81→r84 ⑦ 退化：edges 缺失/undefined/非数组 与 [] 等价（按角色列，stageLinks 空）', () => {
  const nodes = [timed('a', 'dev', '开发', 0, 5), timed('b', 'qa', '测试', 10, 15), timed('c', 'dev', '开发', 20, 25)]
  const base = flowLayoutOf(flowOf(nodes, []), 296)
  assert.deepEqual(base.stageLinks, [])
  assert.deepEqual(base.stages.map((s) => s.key), ['stage:0:0:dev', 'stage:0:1:qa'])
  assert.deepEqual(base.stages.map((s) => idsOf(s)), [['a', 'c'], ['b']])
  for (const edges of [undefined, null, 'oops', 42, {}]) {
    const view = { ...flowOf(nodes, []), edges } as unknown as FlowView
    assert.deepEqual(flowLayoutOf(view, 296), base, `edges=${String(edges)}`)
  }
})

test('r81→r84 ⑧ 缺角色兜底：roleId/roleName 都空 → FLOW_ROLE_FALLBACK 一个容器；有 roleName 取 roleName', () => {
  const flow = flowOf([nodeOf('f1', { roleId: '', roleName: '' }), nodeOf('f2', { roleId: '', roleName: '  ' }), nodeOf('f3', { roleId: 'x', roleName: '' })], [])
  const l = flowLayoutOf(flow, 296)
  assert.deepEqual(l.stages.map((s) => [s.key, s.name, idsOf(s)]), [
    [`stage:0:0:${FLOW_ROLE_FALLBACK}`, FLOW_ROLE_FALLBACK, ['f1', 'f2']],
    ['stage:0:1:x', 'x', ['f3']],
  ])
  assert.equal(l.height, 264)
})

test('r81→r84 ⑨ 并列根 3 角色：x 递增、序号 0/1/2、单层；无时间/部分无时间按层+角色+计划序稳定', () => {
  // 并列根（无依赖）
  const roots = kContainers(3)
  const rl = flowLayoutOf(roots, 860)
  assert.equal(rl.levels.length, 1)
  assert.deepEqual(rl.stages.map((s) => [s.index, s.col, s.x, s.name]), [
    [0, 0, 12, '角色0'],
    [1, 1, 300, '角色1'],
    [2, 2, 588, '角色2'],
  ])
  assert.equal(rl.stageLinks.length, 0)
  // 无时间/部分无时间
  const flow = flowOf(
    [
      nodeOf('p1', { roleId: 'ops', roleName: '运维' }),
      timed('p2', 'arch', '架构', 0, 5),
      timed('p3', 'ops', '运维', 2, 4),
      nodeOf('p4', { roleId: 'sec', roleName: '安全' }),
      timed('p5', 'arch', '架构', 1, 3),
    ],
    [],
  )
  const l = flowLayoutOf(flow, 860)
  assert.deepEqual(l.stages.map((s) => [s.key, idsOf(s)]), [
    ['stage:0:0:arch', ['p2', 'p5']],
    ['stage:0:1:ops', ['p3', 'p1']],
    ['stage:0:2:sec', ['p4']],
  ])
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.x, c.y]), [
    ['p2', 21, 79],
    ['p5', 21, 167],
    ['p3', 309, 79],
    ['p1', 309, 167],
    ['p4', 597, 79],
  ])
  assert.equal(l.nodes.some((c) => !Number.isFinite(c.x) || !Number.isFinite(c.y)), false)
})

test('r81→r84 ⑩ cancelled/skipped 不丢卡；allDone 只认 done；upstreamDone 取边字段（缺省 true）', () => {
  const flow = flowOf(
    [
      timed('A', 'dev', '开发', 0, 5, 'cancelled'),
      timed('B', 'qa', '测试', 10, 15, 'skipped'),
      timed('C', 'ops', '运维', 20, 25, 'running'),
      timed('D', 'sec', '安全', 30, 35, 'done'),
    ],
    [edge('A', 'B'), edge('A', 'C', false), edge('B', 'D', false), { from: 'C', to: 'D' } as FlowEdgeView],
  )
  const l = flowLayoutOf(flow, 860)
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.node.status]), [
    ['A', 'cancelled'],
    ['B', 'skipped'],
    ['C', 'running'],
    ['D', 'done'],
  ])
  assert.deepEqual(l.stages.map((s) => [s.key, s.allDone]), [
    ['stage:0:0:dev', false],
    ['stage:1:0:qa', false],
    ['stage:1:1:ops', false],
    ['stage:2:0:sec', true],
  ], '只有 done 才算 allDone（cancelled/skipped/running 均 false）')
  assert.deepEqual(l.stageLinks.map((k) => [k.fromTask, k.toTask, k.upstreamDone]), [
    ['A', 'B', true],
    ['A', 'C', false],
    ['B', 'D', false],
    ['C', 'D', true],
  ])
  // 全部 done 时 allDone 才 true
  const done = flowLayoutOf(flowOf([timed('a', 'dev', '开发', 0, 5), timed('b', 'dev', '开发', 5, 9)]), 296)
  assert.equal(done.stages[0]!.allDone, true)
})

test('r81→r84 ⑪ key/index/count/displayIndex：全局唯一、与所属容器一致、展平顺序=节点顺序', () => {
  const flow = scenarioA()
  const l = flowLayoutOf(flow, 296)
  assert.equal(new Set(l.stages.map((s) => s.key)).size, l.stages.length)
  l.stages.forEach((s, i) => {
    assert.equal(s.index, i, '容器 index 全局顺延')
    assert.equal(s.count, s.nodes.length)
    assert.equal(s.name, s.nodes[0]!.node.roleName ?? '')
    assert.ok(s.key.startsWith(`stage:${s.level}:${s.col}:`))
  })
  for (const c of l.nodes) {
    const owner = l.stages.find((s) => s.key === c.stageKey)!
    assert.equal(owner.key, c.stageKey)
    assert.equal(owner.index, c.stageIndex)
    assert.ok(owner.nodes.some((x) => x.node.id === c.node.id))
  }
  assert.deepEqual(
    l.nodes.map((c) => c.node.id),
    l.levels.flatMap((lv) => lv.stages.flatMap((s) => idsOf(s))),
  )
  // 层结构：levels[].stages 与 stages 同序
  assert.deepEqual(l.levels.flatMap((lv) => lv.stages.map((s) => s.key)), l.stages.map((s) => s.key))
  assert.deepEqual(l.levels.map((lv) => lv.level), [0, 1])
})

test('r81→r84 ⑫ 宽度与几何公式：K 容器最小宽 = 24+K×258+(K−1)×28；放不下撑宽，放下均分', () => {
  const minOf = (k: number): number => 2 * FLOW_PADDING + k * FLOW_CONTAINER_MIN_WIDTH + (k - 1) * FLOW_COL_GAP
  assert.deepEqual([2, 3, 4, 5].map(minOf), [568, 854, 1140, 1426])
  for (const k of [2, 3, 4, 5]) {
    const tight = flowLayoutOf(kContainers(k), minOf(k))
    assert.equal(tight.width, minOf(k))
    assert.deepEqual(tight.stages.map((s) => s.width), Array.from({ length: k }, () => FLOW_CONTAINER_MIN_WIDTH))
    assert.deepEqual(tight.stages.map((s) => s.x), Array.from({ length: k }, (_, j) => FLOW_PADDING + j * (FLOW_CONTAINER_MIN_WIDTH + FLOW_COL_GAP)))
    // 比最小宽少 1px → 仍按最小宽撑开（横向滚动由拖拽平移承接）
    assert.equal(flowLayoutOf(kContainers(k), minOf(k) - 1).width, minOf(k))
    // 更宽 → 均分：colW = (W − 24 − (k−1)×28) / k
    const wide = flowLayoutOf(kContainers(k), minOf(k) + 200)
    const colW = (minOf(k) + 200 - 24 - (k - 1) * FLOW_COL_GAP) / k
    wide.stages.forEach((s, j) => {
      assert.ok(Math.abs(s.width - colW) < 0.011, `k=${k} colW`)
      assert.ok(Math.abs(s.x - (12 + j * (colW + FLOW_COL_GAP))) < 0.02, `k=${k} x${j}`)
    })
    assert.equal(wide.width, minOf(k) + 200)
  }
  // 卡片宽 = 容器宽 − 2×8 − 2×1；单容器双列阈值（容器宽 ≥ 504）
  const two = flowLayoutOf(flowOf([timed('a', 'dev', '开发', 0, 5), timed('b', 'dev', '开发', 10, 15)]), 296)
  assert.equal(two.stages[0]!.width, 272)
  assert.equal(two.nodes[0]!.width, 272 - 18)
  assert.equal(two.nodes[0]!.width >= FLOW_CARD_MIN_WIDTH, true)
  assert.equal(two.height, 264)
})

test('r81→r86 ⑬ 连线几何：同列直连 / 跨列 down（14px 走廊）/ 跨层不画线', () => {
  const flow = flowOf(
    [
      timed('R', 'pm', '产品', 0, 5),
      timed('A', 'dev', '开发', 10, 15),
      timed('B', 'qa', '测试', 10, 15),
      timed('C1', 'qa', '测试', 20, 25),
      timed('C2', 'qa', '测试', 20, 25),
    ],
    [edge('R', 'A'), edge('R', 'B'), edge('A', 'C1'), edge('B', 'C2'), edge('R', 'C1')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.deepEqual(
    l.stageLinks.map((k) => [k.kind, k.fromTask, k.toTask, k.fromTask + '->' + k.toTask, k.fromLevel, k.toLevel, k.fromCol, k.toCol, k.d]),
    [
      ['straight', 'R', 'A', 'R->A', 0, 1, 0, 0, 'M 141 164 L 141 218'],
      ['down', 'R', 'B', 'R->B', 0, 1, 0, 1, 'M 141 164 V 178 H 427 V 218'],
      ['straight', 'A', 'C1', 'A->C1', 1, 2, 0, 0, 'M 141 344 L 141 398'],
      ['straight', 'B', 'C2', 'B->C2', 1, 2, 1, 1, 'M 427 344 L 427 398'],
    ],
  )
  assert.deepEqual(l.stageLinks.map((k) => k.edges), [['R->A'], ['R->B'], ['A->C1'], ['B->C2']], 'r86：跨两层 R→C1 不产出 path，但仍在 C1.upstream')
  assert.deepEqual(l.nodes.find((c) => c.node.id === 'C1')!.upstream, ['A', 'R'])
  const w = flowLayoutOf(flow, 860)
  assert.deepEqual(w.stageLinks.map((k) => [k.kind, k.d]), [
    ['straight', 'M 214 164 L 214 218'],
    ['down', 'M 214 164 V 178 H 646 V 218'],
    ['straight', 'M 214 344 L 214 398'],
    ['straight', 'M 646 344 L 646 398'],
  ])
})

test('r81→r84 ⑭ 纯函数：不改入参、重复调用一致、空计划零高、非法宽度归一', () => {
  const flow = scenarioA()
  const before = JSON.stringify(flow)
  const first = flowLayoutOf(flow, 800)
  assert.equal(JSON.stringify(flow), before)
  assert.deepEqual(flowLayoutOf(flow, 800), first)
  const empty = flowLayoutOf(flowOf([]), 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  for (const bad of [0, -100, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(flowLayoutOf(kContainers(3), bad).width, 854)
  }
  assert.equal(flowLayoutOf(kContainers(1), 296.9).width, 296)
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

/** 挂载面 = FlowCanvas；shim 下 size=0 → FLOW_DEFAULT_WIDTH 296。 */
function render(flow: FlowView): HostNode[] {
  return collect(makeCanvas()({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'

test('r81→r84 ⑮ 渲染场景 A @296：层/容器 head aria、节点角色名、连线 path 属性与实虚 marker、图例、画布 aria', () => {
  const nodes = render(scenarioA())
  const tiers = withHook(nodes, 'data-flow-tier')
  assert.deepEqual(tiers.map((n) => n.props['data-flow-level']), ['0', '1'])
  const tierHeads = withHook(nodes, 'data-flow-tier-head')
  assert.deepEqual(tierHeads.map((h) => h.props[ARIA]), [
    '第 1 层：2 个角色容器，2 个任务',
    '第 2 层：2 个角色容器，2 个任务',
  ])
  tierHeads.forEach((h) => {
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 3)
  })
  const stages = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(stages.map((s) => s.props['data-flow-stage']), [
    'stage:0:0:frontend',
    'stage:0:1:backend',
    'stage:1:0:qa',
    'stage:1:1:qa',
  ])
  assert.deepEqual(stages.map((s) => s.props['data-flow-stage-index']), ['0', '1', '2', '3'])
  assert.deepEqual(stages.map((s) => s.props['data-flow-container-col']), ['0', '1', '0', '1'])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => h.props[ARIA]), [
    '第 1 层角色容器：前端，共 1 个任务，全部完成',
    '第 1 层角色容器：后端，共 1 个任务，全部完成',
    '第 2 层角色容器：测试，共 1 个任务，全部完成',
    '第 2 层角色容器：测试，共 1 个任务，全部完成',
  ])
  heads.forEach((h) => {
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 4)
  })
  assert.deepEqual(withHook(nodes, 'data-flow-stage-name').map(text), ['前端', '后端', '测试', '测试'])
  // 节点角色名（可见 + title）
  const roleEls = withHook(nodes, 'data-flow-node-role')
  assert.deepEqual(roleEls.map((e) => text(e.props.children)), ['前端', '后端', '测试', '测试'])
  assert.deepEqual(roleEls.map((e) => e.props.title), ['前端', '后端', '测试', '测试'])
  // 连线 path 在卡前
  const paths = withHook(nodes, 'data-flow-link-kind')
  assert.deepEqual(paths.map((p) => [p.props['data-flow-link-kind'], p.props['data-flow-link-from'], p.props['data-flow-link-to'], p.props['data-flow-link-from-level'], p.props['data-flow-link-to-level'], p.props['data-upstream-done']]), [
    ['straight', 'A', 'C1', '0', '1', 'true'],
    ['straight', 'B', 'C2', '0', '1', 'true'],
  ])
  assert.equal(paths.every((p) => String(p.props.markerEnd).startsWith('url(#')), true)
  const firstPath = nodes.findIndex((n) => n.props['data-flow-link-kind'] !== undefined)
  const firstCard = nodes.findIndex((n) => n.props['data-flow-node'] !== undefined)
  assert.ok(firstPath >= 0 && firstPath < firstCard, 'path 先于卡片渲染（线在下）')
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 2 层（依赖层级）、4 个角色容器、4 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(text(legend), '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成')
  const all = JSON.stringify(nodes.map((n) => n.props))
  for (const legacy of ['waveBlocks', 'waveLayout', 'data-flow-wave-layout', 'data-flow-lane-index', '上一波次', '链路', '并行链路']) {
    assert.equal(all.includes(legacy), false, `渲染不得残留 ${legacy}`)
  }
})

test('r81→r84 ⑯ 源码守卫：无旧字段/旧文案；styles 无并发徽标规则、字号仅 font 简写；平移/键盘/角色名保留', () => {
  for (const legacy of ['waveLayout', 'waveBlocks', 'waveLinks', 'data-flow-wave-layout', 'data-flow-lane-index', 'data-flow-stage-concurrent', '上一波次', '并行链路', '链路流程', 'data-flow-legend-lanes']) {
    assert.equal(CANVAS_SOURCE.includes(legacy), false, `FlowCanvas 不得含 ${legacy}`)
    assert.equal(STYLES_SOURCE.includes(legacy), false, `styles 不得含 ${legacy}`)
  }
  assert.equal(STYLES_SOURCE.includes('data-flow-stage-concurrent'), false)
  assert.match(CANVAS_SOURCE, /data-flow-legend/)
  assert.match(CANVAS_SOURCE, /data-legend-containers/)
  assert.match(CANVAS_SOURCE, /data-legend-levels/)
  // 平移 / 键盘 / 复位保留（r82 能力不回归）
  for (const token of ['flowDragMoved', 'FLOW_KEY_STEP', 'data-flow-reset', 'onKeyDown', 'translate3d', 'onPointerDown', 'data-flow-canvas', 'data-flow-viewport', 'data-flow-toolbar', 'data-dragging', 'flowRevealPan']) {
    assert.match(CANVAS_SOURCE, new RegExp(token), `FlowCanvas 缺少 ${token}`)
  }
  assert.match(CANVAS_SOURCE, /onKeyDown=\{onCanvasKeyDown\}|onKeyDown=/)
  assert.match(CANVAS_SOURCE, /aria-label="复位视图"|data-flow-reset/)
  // 图例段：同层同一角色 + 线型语义
  assert.match(CANVAS_SOURCE, /同层同一角色的任务 = 一个角色容器/)
  assert.match(CANVAS_SOURCE, /实线 = 上游已完成/)
  assert.match(CANVAS_SOURCE, /虚线 = 上游未完成/)
  // 字号只用 font 简写（flow 段内不得出现 font-size）
  const block = STYLES_SOURCE.slice(STYLES_SOURCE.indexOf('[data-flow-canvas]'), STYLES_SOURCE.indexOf('data-flow-legend'))
  assert.equal(/font-size\s*:/.test(block), false, 'flow 样式段不得写 font-size')
})
