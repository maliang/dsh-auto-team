/**
 * r81 → r84 迁移 · QA 独立验收：流程图「依赖层级 + 角色容器」契约。
 *
 * 夹具全部独立（r81q-*），以最小 React shim 求值 FlowCanvas 元素树；只锁对外行为/几何/语义。
 * 保留 r81 QA 的覆盖：分流/同角色跨主父拆容器、时间排序、菱形、走廊几何、宽度退化、无依赖/无时间退化、
 * 状态与 upstreamDone、非法/重复依赖、空流/非法宽、纯函数不变量、渲染 aria/图例/角色名、源码守卫与拖拽平移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具（r81q-*） ───────────────────────────── */

const T = 1_780_000_000_000
const MIN = 60_000

const ROLES = {
  build: { id: 'r81q-build', name: '研发' },
  ops: { id: 'r81q-ops', name: '运维' },
  audit: { id: 'r81q-audit', name: '验收' },
  lead: { id: 'r81q-lead', name: '统筹' },
  qa5: { id: 'r81q-qa5', name: '质保' },
  qa6: { id: 'r81q-qa6', name: '安全' },
} as const
type RoleKey = keyof typeof ROLES

interface TaskSpec {
  id: string
  role: RoleKey
  start?: number
  end?: number
  status?: TaskStatus
  noTime?: boolean
}

function task(spec: TaskSpec): FlowNodeView {
  const role = ROLES[spec.role]
  const timed = spec.noTime !== true && spec.start !== undefined
  const startAt = timed ? T + spec.start! * MIN : undefined
  const endAt = timed ? T + (spec.end ?? spec.start! + 5) * MIN : undefined
  const duration: FlowNodeView['duration'] =
    startAt === undefined || endAt === undefined
      ? { state: 'not-started', text: '—' }
      : { state: 'done', text: '1 分钟', startAt, endAt, ms: endAt - startAt }
  return {
    id: spec.id,
    title: `任务 ${spec.id}`,
    status: spec.status ?? 'done',
    roleId: role.id,
    roleName: role.name,
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 }, text: '0' },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 1, rows: 1 }
}

function link(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return { from, to, upstreamDone }
}

function cards(stage: { nodes: Array<{ node: { id: string } }> }): string[] {
  return stage.nodes.map((c) => c.node.id)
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

/** r81q 独立核心夹具：R(统筹)→A(研发)→C1(验收)、R→B(运维)→C2(验收)，R→C1 多级依赖。 */
function corridorFlow(): FlowView {
  return flowOf(
    [
      task({ id: 'qR', role: 'lead', start: 0, end: 10 }),
      task({ id: 'qA', role: 'build', start: 10, end: 20 }),
      task({ id: 'qB', role: 'ops', start: 10, end: 20 }),
      task({ id: 'qC1', role: 'audit', start: 20, end: 30 }),
      task({ id: 'qC2', role: 'audit', start: 20, end: 30 }),
    ],
    [link('qR', 'qA'), link('qR', 'qB'), link('qA', 'qC1'), link('qB', 'qC2'), link('qR', 'qC1')],
  )
}

function kContainers(k: number): FlowView {
  const keys: RoleKey[] = ['build', 'ops', 'audit', 'lead', 'qa5', 'qa6']
  return flowOf(Array.from({ length: k }, (_, j) => task({ id: `kb${j}`, role: keys[j]!, start: j * 10, end: j * 10 + 5 })))
}

test('QA01 场景 A：同角色 C1/C2 分属不同主父 → 第 2 层两个「验收」容器各自安放、不合并；角色名可见', () => {
  const flowA = flowOf(
    [
      task({ id: 'aA', role: 'build', start: 0, end: 10 }),
      task({ id: 'aB', role: 'ops', start: 0, end: 10 }),
      task({ id: 'aC1', role: 'audit', start: 20, end: 30 }),
      task({ id: 'aC2', role: 'audit', start: 20, end: 30 }),
    ],
    [link('aA', 'aC1'), link('aB', 'aC2')],
  )
  const l = flowLayoutOf(flowA, 296)
  assert.equal(l.width, 568)
  assert.equal(l.height, 356)
  assert.deepEqual(
    l.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width, s.name, cards(s)]),
    [
      ['stage:0:0:r81q-build', 0, 0, 12, 38, 258, '研发', ['aA']],
      ['stage:0:1:r81q-ops', 0, 1, 298, 38, 258, '运维', ['aB']],
      ['stage:1:0:r81q-audit', 1, 0, 12, 218, 258, '验收', ['aC1']],
      ['stage:1:1:r81q-audit', 1, 1, 298, 218, 258, '验收', ['aC2']],
    ],
  )
  assert.notEqual(l.stages[2]!.key, l.stages[3]!.key, '同角色跨主父不得合并')
  assert.deepEqual(l.stageLinks.map((k) => [k.kind, k.fromTask, k.toTask, k.d]), [
    ['straight', 'aA', 'aC1', 'M 141 164 L 141 218'],
    ['straight', 'aB', 'aC2', 'M 427 164 L 427 218'],
  ])
  const w = flowLayoutOf(flowA, 860)
  assert.equal(w.width, 860)
  assert.deepEqual(w.stages.map((s) => s.x), [12, 444, 12, 444])
  assert.deepEqual(w.stageLinks.map((k) => k.d), ['M 214 164 L 214 218', 'M 646 164 L 646 218'])
})

test('QA02 容器内按时间排序（计划顺序打乱仍按 startAt→endAt→计划序；无时间排末尾）', () => {
  const flow = flowOf(
    [
      task({ id: 'tA', role: 'ops', start: 10, end: 15 }),
      task({ id: 'tB', role: 'ops', start: 5, end: 8 }),
      task({ id: 'tC', role: 'ops', noTime: true }),
      task({ id: 'tD', role: 'ops', start: 5, end: 7 }),
      task({ id: 'root', role: 'lead', start: 0, end: 2 }),
    ],
    [link('root', 'tA'), link('root', 'tB'), link('root', 'tC'), link('root', 'tD')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.deepEqual(cards(l.stages[1]!), ['tD', 'tB', 'tA', 'tC'])
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.y]), [
    ['root', 79],
    ['tD', 259],
    ['tB', 347],
    ['tA', 435],
    ['tC', 523],
  ])
})

test('QA03 菱形分叉/汇聚：同角色 B/C 同主父同层 → 一个容器两张卡；汇合点 D 只出现一次', () => {
  const flow = flowOf(
    [
      task({ id: 'dA', role: 'lead', start: 0, end: 5 }),
      task({ id: 'dB', role: 'audit', start: 10, end: 15 }),
      task({ id: 'dC', role: 'audit', start: 10, end: 15 }),
      task({ id: 'dD', role: 'build', start: 20, end: 25 }),
    ],
    [link('dA', 'dB'), link('dA', 'dC'), link('dB', 'dD'), link('dC', 'dD')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.stages.length, 3)
  assert.deepEqual(cards(l.stages[1]!), ['dB', 'dC'])
  assert.deepEqual(cards(l.stages[2]!), ['dD'])
  assert.equal(l.nodes.filter((c) => c.node.id === 'dD').length, 1)
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.y]), [['dA', 79], ['dB', 259], ['dC', 347], ['dD', 527]])
  assert.deepEqual(l.stageLinks.map((k) => [k.kind, k.edges, k.d]), [
    ['straight', ['dA->dB', 'dA->dC'], 'M 148 164 L 148 218'],
    ['straight', ['dB->dD', 'dC->dD'], 'M 148 432 L 148 486'],
  ])
})

test('QA04 跨列走廊几何：14px 层缝；r86 跨层不画线，逐值锁定', () => {
  const l = flowLayoutOf(corridorFlow(), 296)
  assert.equal(l.width, 568)
  assert.equal(l.height, 536)
  assert.deepEqual(
    l.stages.map((s) => [s.key, s.level, s.col, s.x, s.y, s.width, cards(s)]),
    [
      ['stage:0:0:r81q-lead', 0, 0, 12, 38, 258, ['qR']],
      ['stage:1:0:r81q-build', 1, 0, 12, 218, 258, ['qA']],
      ['stage:1:1:r81q-ops', 1, 1, 298, 218, 258, ['qB']],
      ['stage:2:0:r81q-audit', 2, 0, 12, 398, 258, ['qC1']],
      ['stage:2:1:r81q-audit', 2, 1, 298, 398, 258, ['qC2']],
    ],
  )
  assert.deepEqual(
    l.stageLinks.map((k) => [k.key, k.kind, k.fromTask, k.toTask, k.fromLevel, k.toLevel, k.fromCol, k.toCol, k.d]),
    [
      ['stage:0:0:r81q-lead->stage:1:0:r81q-build', 'straight', 'qR', 'qA', 0, 1, 0, 0, 'M 141 164 L 141 218'],
      ['stage:0:0:r81q-lead->stage:1:1:r81q-ops', 'down', 'qR', 'qB', 0, 1, 0, 1, 'M 141 164 V 178 H 427 V 218'],
      ['stage:1:0:r81q-build->stage:2:0:r81q-audit', 'straight', 'qA', 'qC1', 1, 2, 0, 0, 'M 141 344 L 141 398'],
      ['stage:1:1:r81q-ops->stage:2:1:r81q-audit', 'straight', 'qB', 'qC2', 1, 2, 1, 1, 'M 427 344 L 427 398'],
    ],
  )
  assert.equal(l.nodes.find((c) => c.node.id === 'qC1')!.upstream.includes('qR'), true, '跨两层 qR→qC1 不画线，但仍在依赖标签')
  const w = flowLayoutOf(corridorFlow(), 860)
  assert.equal(w.width, 860)
  assert.deepEqual(
    w.stageLinks.map((k) => [k.kind, k.d]),
    [
      ['straight', 'M 214 164 L 214 218'],
      ['down', 'M 214 164 V 178 H 646 V 218'],
      ['straight', 'M 214 344 L 214 398'],
      ['straight', 'M 646 344 L 646 398'],
    ],
  )
})

test('QA05 宽度退化：K 容器 = 24 + K×258 + (K−1)×28；不足按 258 撑宽可平移；足够按比例均分', () => {
  const minOf = (k: number): number => 2 * FLOW_PADDING + k * FLOW_CONTAINER_MIN_WIDTH + (k - 1) * FLOW_COL_GAP
  for (const k of [2, 3, 4, 5, 6]) {
    const w = minOf(k)
    assert.equal(w, [0, 0, 568, 854, 1140, 1426, 1712][k])
    const below = flowLayoutOf(kContainers(k), w - 1)
    assert.equal(below.width, w, `k=${k} 放不下撑宽`)
    assert.deepEqual(below.stages.map((s) => s.x), Array.from({ length: k }, (_, j) => 12 + j * (258 + 28)))
    assert.deepEqual(below.stages.map((s) => s.width), Array.from({ length: k }, () => 258))
    assert.deepEqual(below.nodes.map((c) => c.width), Array.from({ length: k }, () => 240))
    const wide = flowLayoutOf(kContainers(k), w + 100)
    const colW = (w + 100 - 24 - (k - 1) * 28) / k
    wide.stages.forEach((s, j) => {
      assert.ok(Math.abs(s.width - colW) < 0.011, `k=${k} colW`)
      assert.ok(Math.abs(s.x - (12 + j * (colW + 28))) < 0.02, `k=${k} x${j}`)
    })
    assert.equal(wide.width, w + 100)
  }
  // 单容器 2 列阈值：容器宽 ≥ 504（W = 528）；504 以上双列、以下单列
  const two = (width: number) => flowLayoutOf(flowOf(
    Array.from({ length: 2 }, (_, j) => task({ id: `two${j}`, role: 'build', start: j * 10, end: j * 10 + 5 })),
  ), width)
  assert.equal(two(527).stages[0]!.cols, 1)
  assert.equal(two(528).stages[0]!.cols, 2)
  assert.equal(two(860).stages[0]!.width, 836)
  assert.equal(two(860).nodes[0]!.width, 406)
})

test('QA06 同角色同父同层合并、跨层不合并：R→A/B/C（同角色）落一个容器三张卡；链式同角色跨层各自容器', () => {
  const flow = flowOf(
    [
      task({ id: 'mR', role: 'lead', start: 0, end: 5 }),
      task({ id: 'mA', role: 'audit', start: 10, end: 15 }),
      task({ id: 'mB', role: 'audit', start: 10, end: 15 }),
      task({ id: 'mC', role: 'audit', start: 10, end: 15 }),
    ],
    [link('mR', 'mA'), link('mR', 'mB'), link('mR', 'mC')],
  )
  const l = flowLayoutOf(flow, 296)
  assert.equal(l.stages.length, 2)
  assert.deepEqual(cards(l.stages[1]!), ['mA', 'mB', 'mC'])
  assert.deepEqual(l.stages[1]!.nodes.map((c) => [c.node.id, c.x, c.y, c.width]), [
    ['mA', 21, 259, 254],
    ['mB', 21, 347, 254],
    ['mC', 21, 435, 254],
  ])
  assert.equal(l.stages[1]!.height, 302)
  assert.equal(l.height, 532)
  assert.deepEqual(l.stageLinks.map((k) => [k.kind, k.toTask, k.edges]), [['straight', 'mA', ['mR->mA', 'mR->mB', 'mR->mC']]])
  // 链式：同角色一串依赖逐层成容器，不合并
  const chain = flowOf(
    [
      task({ id: 'c1', role: 'ops', start: 0, end: 5 }),
      task({ id: 'c2', role: 'ops', start: 10, end: 15 }),
      task({ id: 'c3', role: 'ops', start: 20, end: 25 }),
    ],
    [link('c1', 'c2'), link('c2', 'c3')],
  )
  const cl = flowLayoutOf(chain, 296)
  assert.deepEqual(cl.stages.map((s) => [s.key, s.level, cards(s)]), [
    ['stage:0:0:r81q-ops', 0, ['c1']],
    ['stage:1:0:r81q-ops', 1, ['c2']],
    ['stage:2:0:r81q-ops', 2, ['c3']],
  ])
  assert.equal(cl.nodes.every((c) => c.col === 0), true)
  assert.equal(cl.stageLinks.length, 2)
})

test('QA07 无依赖退化：按角色在时间序中的首现定容器序（同角色按时间排），stageLinks 空', () => {
  const flow = flowOf([
    task({ id: 'nB', role: 'audit', start: 10, end: 15 }),
    task({ id: 'nA', role: 'build', start: 0, end: 5 }),
    task({ id: 'nC', role: 'lead', start: 5, end: 10 }),
    task({ id: 'nD', role: 'build', start: 20, end: 25 }),
  ])
  const l = flowLayoutOf(flow, 296)
  assert.deepEqual(l.stageLinks, [])
  assert.equal(l.levels.length, 1)
  assert.deepEqual(l.stages.map((s) => [s.key, s.col, cards(s)]), [
    ['stage:0:0:r81q-build', 0, ['nA', 'nD']],
    ['stage:0:1:r81q-lead', 1, ['nC']],
    ['stage:0:2:r81q-audit', 2, ['nB']],
  ])
  // 缺 edges / undefined 与 [] 等价
  for (const edges of [undefined, null, 'bad', 7]) {
    const view = { ...flow, edges } as unknown as FlowView
    assert.deepEqual(flowLayoutOf(view, 296), l, `edges=${String(edges)}`)
  }
})

test('QA08 无时间退化：有时间的角色在前、无时间的在后（按计划序）；同角色有时间在前无时间排末尾；无 NaN', () => {
  const flow = flowOf([
    task({ id: 'u1', role: 'ops', noTime: true }),
    task({ id: 'u2', role: 'build', start: 0, end: 5 }),
    task({ id: 'u3', role: 'ops', start: 2, end: 4 }),
    task({ id: 'u4', role: 'audit', noTime: true }),
    task({ id: 'u5', role: 'build', start: 1, end: 3 }),
  ])
  const l = flowLayoutOf(flow, 860)
  assert.deepEqual(l.stages.map((s) => [s.key, cards(s)]), [
    ['stage:0:0:r81q-build', ['u2', 'u5']],
    ['stage:0:1:r81q-ops', ['u3', 'u1']],
    ['stage:0:2:r81q-audit', ['u4']],
  ])
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.x, c.y]), [
    ['u2', 21, 79],
    ['u5', 21, 167],
    ['u3', 309, 79],
    ['u1', 309, 167],
    ['u4', 597, 79],
  ])
  for (const s of l.stages) {
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.width) && Number.isFinite(s.height))
  }
  // 全部无时间：按角色计划首现顺序、单层
  const allNoTime = flowLayoutOf(flowOf([task({ id: 'z1', role: 'ops', noTime: true }), task({ id: 'z2', role: 'build', noTime: true })]), 296)
  assert.deepEqual(allNoTime.stages.map((s) => [s.key, cards(s)]), [
    ['stage:0:0:r81q-ops', ['z1']],
    ['stage:0:1:r81q-build', ['z2']],
  ])
})

test('QA09 状态保留与 upstreamDone：取消/跳过/运行中仍在容器里；allDone 只认 done；连线取边字段', () => {
  const flow = flowOf(
    [
      task({ id: 'sA', role: 'build', start: 0, end: 5, status: 'cancelled' }),
      task({ id: 'sB', role: 'audit', start: 10, end: 15, status: 'skipped' }),
      task({ id: 'sC', role: 'ops', start: 20, end: 25, status: 'running' }),
      task({ id: 'sD', role: 'lead', start: 30, end: 35, status: 'done' }),
    ],
    [link('sA', 'sB'), link('sA', 'sC', false), link('sB', 'sD', false), { from: 'sC', to: 'sD' } as FlowEdgeView],
  )
  const l = flowLayoutOf(flow, 860)
  assert.deepEqual(l.nodes.map((c) => [c.node.id, c.node.status]), [
    ['sA', 'cancelled'],
    ['sB', 'skipped'],
    ['sC', 'running'],
    ['sD', 'done'],
  ])
  assert.deepEqual(l.stages.map((s) => [s.key, s.allDone]), [
    ['stage:0:0:r81q-build', false],
    ['stage:1:0:r81q-audit', false],
    ['stage:1:1:r81q-ops', false],
    ['stage:2:0:r81q-lead', true],
  ])
  assert.deepEqual(l.stageLinks.map((k) => [k.fromTask, k.toTask, k.upstreamDone]), [
    ['sA', 'sB', true],
    ['sA', 'sC', false],
    ['sB', 'sD', false],
    ['sC', 'sD', true],
  ])
  // 渲染层：done 边实线、未完成虚线 marker
  const nodes = render(flow)
  const paths = withHook(nodes, 'data-flow-link-kind')
  assert.deepEqual(paths.map((p) => [p.props['data-flow-link-from'], p.props['data-flow-link-to'], p.props['data-upstream-done']]), [
    ['sA', 'sB', 'true'],
    ['sA', 'sC', 'false'],
    ['sB', 'sD', 'false'],
    ['sC', 'sD', 'true'],
  ])
  assert.match(String(paths[1]!.props.markerEnd), /-undone\)$/)
  assert.equal(String(paths[0]!.props.markerEnd).endsWith('-done)'), true)
})

test('QA10 非法/重复依赖：自环与悬空边忽略；重复只认首条（合并 upstreamDone=false 胜出）；节点不漏；upstream 按 id 去重、pending 取任一未完成', () => {
  const flow = flowOf(
    [
      task({ id: 'iY', role: 'ops', start: 10, end: 15 }),
      task({ id: 'iZ', role: 'lead', start: 20, end: 25 }),
      task({ id: 'iX', role: 'build', start: 0, end: 5 }),
    ],
    [
      link('iX', 'iX', false),
      link('iX', 'ghost', false),
      link('iY', 'iZ', true),
      link('iY', 'iZ', false),
    ],
  )
  const l = flowLayoutOf(flow, 296)
  assert.deepEqual(l.nodes.map((c) => c.node.id).sort(), ['iX', 'iY', 'iZ'])
  assert.equal(l.stageLinks.length, 1)
  const only = l.stageLinks[0]!
  assert.deepEqual(only.edges, ['iY->iZ'])
  assert.equal(only.upstreamDone, true, '同一容器对重复边去重取首条（首条 true）')
  assert.equal(only.kind, 'straight')
  // r86：卡片 upstream 按 id 去重（首现顺序），重复边合并为一条上游；任一 false → pending
  const z = l.nodes.find((c) => c.node.id === 'iZ')!
  assert.deepEqual(z.upstream, ['iY'])
  assert.equal(z.upstreamPending, 1)
  const x = l.nodes.find((c) => c.node.id === 'iX')!
  assert.deepEqual(x.upstream, [])
  // 环：两个节点各自出现一次，不无限递归；r86 同层环不画线（依赖标签仍保留）
  const cyc = flowLayoutOf(flowOf(
    [task({ id: 'p1', role: 'ops', start: 0, end: 5 }), task({ id: 'p2', role: 'lead', start: 10, end: 15 })],
    [link('p1', 'p2'), link('p2', 'p1')],
  ), 296)
  assert.equal(cyc.nodes.length, 2)
  assert.equal(new Set(cyc.nodes.map((c) => c.node.id)).size, 2)
  assert.deepEqual(cyc.stageLinks, [])
  assert.deepEqual(cyc.nodes.map((c) => [c.node.id, c.upstream]), [['p1', ['p2']], ['p2', ['p1']]])
  assert.deepEqual(flowLayoutOf(flow, 296), l, '重复调用一致')
})

test('QA11 空流与非法宽度：空布局零高；非有限/零/负/低于 240 一律按 240；小数宽度归一', () => {
  const empty = flowLayoutOf(flowOf([]), 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [], levels: [] })
  assert.equal('axis' in empty, false)
  assert.equal('gaps' in empty, false)
  // 3 容器按 240 输入 → 最小宽 854（容器 258 保底）
  for (const bad of [0, -100, Number.NaN, Number.NEGATIVE_INFINITY, 100, 239]) {
    const l = flowLayoutOf(kContainers(3), bad)
    assert.equal(l.width, 854, `width=${String(bad)}`)
    assert.equal(l.stages[0]!.width, 258)
  }
  assert.equal(flowLayoutOf(kContainers(1), 240).width, 282, '单容器 240 → 12+258+12')
  assert.equal(flowLayoutOf(kContainers(1), 296.9).width, 296, '小数截断')
  // 单任务 @296
  const single = flowLayoutOf(flowOf([task({ id: 'one', role: 'build', start: 0, end: 5 })]), 296)
  assert.equal(single.width, 296)
  assert.equal(single.height, 176)
  assert.equal(single.nodes[0]!.width, 254)
  assert.equal(single.stages[0]!.cols, 1)
  assert.equal(single.nodes[0]!.x, 21)
  assert.equal(single.nodes[0]!.y, 79)
})

test('QA12 纯函数与结构不变量：不改入参、重复调用一致；矩阵下 key 唯一、卡片全属其容器、坐标有限且不重叠', () => {
  const flows = [corridorFlow(), kContainers(1), kContainers(4), flowOf([])]
  for (const flow of flows) {
    const before = JSON.stringify(flow)
    for (const width of [240, 296, 320, 480, 568, 860, 1000, 1500]) {
      const l = flowLayoutOf(flow, width)
      assert.equal(JSON.stringify(flow), before, '不得改入参')
      assert.deepEqual(flowLayoutOf(flow, width), l, '重复调用一致')
      assert.equal(new Set(l.stages.map((s) => s.key)).size, l.stages.length, '容器 key 唯一')
      assert.equal(new Set(l.nodes.map((c) => c.node.id)).size, l.nodes.length, '节点唯一')
      for (const c of l.nodes) {
        assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.width) && Number.isFinite(c.height))
        const owner = l.stages.find((s) => s.key === c.stageKey)
        assert.ok(owner !== undefined, `owner of ${c.node.id}`)
        assert.ok(c.x >= owner.x && c.x + c.width <= owner.x + owner.width + 0.02, `${c.node.id} 在容器内`)
        assert.ok(c.y >= owner.y, `${c.node.id} 在容器头之下`)
      }
      for (let a = 0; a < l.nodes.length; a += 1) {
        for (let b = a + 1; b < l.nodes.length; b += 1) {
          assert.equal(rectOverlap(l.nodes[a]!, l.nodes[b]!), false, `重叠 ${l.nodes[a]!.node.id}/${l.nodes[b]!.node.id} @${width}`)
        }
      }
      for (const s of l.stages) {
        assert.equal(s.count, s.nodes.length)
        assert.ok(s.x >= 0 && s.x + s.width <= l.width + 0.02, `容器 ${s.key} 在画布宽度内 @${width}`)
      }
      for (const k of l.stageLinks) {
        assert.ok(k.fromStage.length > 0 && k.toStage.length > 0)
        assert.ok(k.fromLevel <= k.toLevel, '边只能流向同层或更后层')
        assert.ok(k.d.startsWith('M '), 'path d 形状')
      }
    }
  }
})

test('QA13 渲染：自定义夹具的角色容器头 aria / 节点角色名 / 连线 path 属性与 marker / 图例 / 画布 aria 全部来自 r84 语义', () => {
  const nodes = render(corridorFlow())
  const tiers = withHook(nodes, 'data-flow-tier')
  assert.deepEqual(tiers.map((n) => n.props['data-flow-level']), ['0', '1', '2'])
  const tierHeads = withHook(nodes, 'data-flow-tier-head')
  assert.deepEqual(tierHeads.map((h) => h.props[ARIA]), [
    '第 1 层：1 个角色容器，1 个任务',
    '第 2 层：2 个角色容器，2 个任务',
    '第 3 层：2 个角色容器，2 个任务',
  ])
  tierHeads.forEach((h) => {
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 3)
  })
  const stages = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(stages.map((s) => s.props['data-flow-stage']), [
    'stage:0:0:r81q-lead',
    'stage:1:0:r81q-build',
    'stage:1:1:r81q-ops',
    'stage:2:0:r81q-audit',
    'stage:2:1:r81q-audit',
  ])
  assert.deepEqual(stages.map((s) => s.props['data-flow-container-col']), ['0', '0', '1', '0', '1'])
  assert.deepEqual(stages.map((s) => s.props['data-flow-level']), ['0', '1', '1', '2', '2'])
  assert.deepEqual(stages.map((s) => s.props['data-flow-stage-index']), ['0', '1', '2', '3', '4'])
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => h.props[ARIA]), [
    '第 1 层角色容器：统筹，共 1 个任务，全部完成',
    '第 2 层角色容器：研发，共 1 个任务，全部完成',
    '第 2 层角色容器：运维，共 1 个任务，全部完成',
    '第 3 层角色容器：验收，共 1 个任务，全部完成',
    '第 3 层角色容器：验收，共 1 个任务，全部完成',
  ])
  heads.forEach((h) => {
    assert.equal(h.props.role, 'heading')
    assert.equal(h.props['aria-level'], 4)
  })
  assert.deepEqual(withHook(nodes, 'data-flow-stage-name').map(text), ['统筹', '研发', '运维', '验收', '验收'])
  assert.deepEqual(withHook(nodes, 'data-flow-node-role').map((e) => [text(e.props.children), e.props.title]), [
    ['统筹', '统筹'],
    ['研发', '研发'],
    ['运维', '运维'],
    ['验收', '验收'],
    ['验收', '验收'],
  ])
  assert.deepEqual(withHook(nodes, 'data-flow-node').map((n) => n.props['data-flow-node']), ['qR', 'qA', 'qB', 'qC1', 'qC2'])
  const paths = withHook(nodes, 'data-flow-link-kind')
  assert.deepEqual(
    paths.map((p) => [p.props['data-flow-link-kind'], p.props['data-flow-link-from'], p.props['data-flow-link-to'], p.props['data-flow-link-from-level'], p.props['data-flow-link-to-level'], p.props['data-upstream-done']]),
    [
      ['straight', 'qR', 'qA', '0', '1', 'true'],
      ['down', 'qR', 'qB', '0', '1', 'true'],
      ['straight', 'qA', 'qC1', '1', '2', 'true'],
      ['straight', 'qB', 'qC2', '1', '2', 'true'],
    ],
  )
  assert.equal(paths.every((p) => String(p.props.markerEnd).startsWith('url(#')), true)
  const firstPath = nodes.findIndex((n) => n.props['data-flow-link-kind'] !== undefined)
  const firstCard = nodes.findIndex((n) => n.props['data-flow-node'] !== undefined)
  assert.ok(firstPath >= 0 && firstPath < firstCard, 'path 在卡前（线在下）')
  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    canvas.props[ARIA],
    '依赖流程图，共 3 层（依赖层级）、5 个角色容器、5 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成',
  )
  const legend = withHook(nodes, 'data-flow-legend')[0]!
  assert.equal(legend.props.title, '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成')
  assert.equal(text(legend), '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成')
  const all = JSON.stringify(nodes.map((n) => n.props))
  for (const legacy of ['waveBlocks', 'waveLayout', 'data-flow-wave-layout', 'data-flow-lane-index', 'data-flow-stage-concurrent', '上一波次', '链路', '并行链路']) {
    assert.equal(all.includes(legacy), false, `渲染不得残留 ${legacy}`)
  }
})

test('QA14 渲染组合：空态 / 单容器 / 多容器并排无线 / 状态混合的 legend 与 canvas aria 按需出现；无旧字段', () => {
  // 空态
  const empty = render(flowOf([]))
  const section = empty.find((n) => n.props['data-region'] === 'task-flow')!
  assert.equal(section.props[ARIA], '依赖流程图')
  const emptyP = empty.find((n) => n.props['data-flow-empty'] !== undefined)!
  assert.equal(text(emptyP), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  const emptyCanvas = empty.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(emptyCanvas.props[ARIA], '依赖流程图，暂无任务')
  assert.equal(withHook(empty, 'data-flow-legend').length, 0)

  // 单层单容器：无图例、canvas aria 无连线后缀、容器头 1 任务全部完成
  const single = render(flowOf([task({ id: 'only', role: 'build', start: 0, end: 5 })], []))
  const sCanvas = single.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(sCanvas.props[ARIA], '依赖流程图，共 1 层（依赖层级）、1 个角色容器、1 个任务；每层自上而下，同一层内角色容器从左到右')
  assert.deepEqual(withHook(single, 'data-flow-stage-head').map((h) => h.props[ARIA]), ['第 1 层角色容器：研发，共 1 个任务，全部完成'])
  assert.equal(withHook(single, 'data-flow-legend').length, 0)

  // 单层多容器无线：图例只含容器段
  const multi = render(flowOf([task({ id: 'm1', role: 'build', start: 0, end: 5 }), task({ id: 'm2', role: 'ops', start: 0, end: 5 })], []))
  const mLegend = withHook(multi, 'data-flow-legend')[0]!
  assert.equal(text(mLegend), '同层同一角色的任务 = 一个角色容器')
  const mCanvas = multi.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(mCanvas.props[ARIA], '依赖流程图，共 1 层（依赖层级）、2 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右')

  // 单层两容器 + 双向依赖（环，两个角色）：r86 不画线；图例含容器段与相邻层说明段（无线型段）
  const cyc = render(flowOf(
    [task({ id: 'c1', role: 'ops', start: 0, end: 5 }), task({ id: 'c2', role: 'lead', start: 5, end: 9 })],
    [link('c1', 'c2'), link('c2', 'c1')],
  ))
  const cLegend = withHook(cyc, 'data-flow-legend')[0]!
  assert.equal(text(cLegend), '同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」')
  const cCanvas = cyc.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(cCanvas.props[ARIA], '依赖流程图，共 1 层（依赖层级）、2 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里')
  assert.deepEqual(withHook(cyc, 'data-flow-link-kind'), [])
  assert.equal(withHook(cyc, 'data-legend-line').length, 0, '无线型段')
  // 同容器内互指的边不画（容器对自身零连线）
  const self = render(flowOf(
    [task({ id: 's1', role: 'ops', start: 0, end: 5 }), task({ id: 's2', role: 'ops', start: 5, end: 9 })],
    [link('s1', 's2'), link('s2', 's1')],
  ))
  assert.equal(withHook(self, 'data-flow-link-kind').length, 0)
  assert.equal(withHook(self, 'data-flow-legend').length, 1, '有同容器依赖 → 只渲染相邻层说明段')
  assert.equal(text(withHook(self, 'data-flow-legend')[0]!), '箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」')

  // 状态混合：取消/跳过卡仍在 DOM 中，状态标记存在
  const mixed = render(flowOf([
    task({ id: 'x1', role: 'build', start: 0, end: 5, status: 'cancelled' }),
    task({ id: 'x2', role: 'ops', start: 10, end: 15, status: 'skipped' }),
  ], []))
  const ids = withHook(mixed, 'data-flow-node').map((n) => n.props['data-flow-node'])
  assert.deepEqual(ids, ['x1', 'x2'])
  assert.equal(withHook(mixed, 'data-flow-status').length, 2)
  for (const legacy of ['waveBlocks', 'data-flow-wave-layout', 'data-flow-lane-index', '上一波次']) {
    assert.equal(JSON.stringify(empty.concat(single).map((n) => n.props)).includes(legacy), false)
    assert.equal(JSON.stringify(mixed.map((n) => n.props)).includes(legacy), false)
  }
})

test('QA15 源码守卫：旧布局字段/文案清零、字号仅 token 简写、画布启用拖拽平移并保持层级顺序', () => {
  const canvas = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')
  const styles = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const viewmodel = readFileSync(join(ROOT, 'src/client/viewmodel.ts'), 'utf8')
  for (const legacy of ['waveBlocks', 'waveLayout', 'waveBlocks', 'fromWave', 'toWave', 'data-flow-wave-layout', 'data-flow-lane-index', 'data-flow-stage-concurrent', '上一波次', '并行链路', '链路流程', 'data-flow-legend-lanes']) {
    for (const [name, src] of [['FlowCanvas', canvas], ['styles', styles], ['viewmodel', viewmodel]] as const) {
      assert.equal(src.includes(legacy), false, `${name} 不得残留 ${legacy}`)
    }
  }
  // 层级顺序：层 → 容器 → 卡；线 path 在卡之前；箭头 defs 在 path 之前
  const idxArrow = canvas.indexOf('data-flow-arrow="done"')
  const idxLine = canvas.indexOf('data-flow-stage-link')
  const idxTier = canvas.indexOf('data-flow-tier=')
  const idxStage = canvas.indexOf('data-flow-stage=')
  const idxNode = canvas.indexOf('data-flow-node=')
  assert.ok(idxArrow >= 0 && idxLine > idxArrow && idxTier > idxLine && idxStage > idxTier && idxNode > idxStage, '渲染顺序：箭头 defs → 连线 path → 层 → 容器 → 卡')
  // 图例钩子和文案
  assert.match(canvas, /data-legend-levels/)
  assert.match(canvas, /data-legend-containers/)
  assert.match(canvas, /data-legend-line="solid"/)
  assert.match(canvas, /data-legend-line="dashed"/)
  assert.match(canvas, /同层同一角色的任务 = 一个角色容器/)
  assert.match(canvas, /自上而下 = 依赖层级/)
  assert.match(canvas, /实线 = 上游已完成/)
  assert.match(canvas, /虚线 = 上游未完成/)
  // 拖拽平移 / 键盘 / 复位保留
  for (const token of ['flowLayoutOf', 'flowDragMoved', 'FLOW_KEY_STEP', 'flowRevealPan', 'onPointerDown', 'onPointerMove', 'onPointerUp', 'onKeyDown', 'onDoubleClick', 'data-flow-viewport', 'data-flow-canvas', 'data-flow-toolbar', 'data-flow-reset', 'data-dragging', 'data-resetting', 'translate3d', 'data-can-pan']) {
    assert.match(canvas, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `FlowCanvas 缺少 ${token}`)
  }
  assert.match(canvas, /复位视图/)
  assert.match(canvas, /拖动平移/)
  assert.match(canvas, /aria-keyshortcuts|方向键/)
  // 样式：flow 段无 font-size（只用 font: 简写 token）；无并发徽标规则；画布 overflow hidden + max-height
  for (const rule of styles.split('}')) {
    const selector = rule.split('{')[0] ?? ''
    if (/data-flow|data-legend|data-region="task-flow"/.test(selector)) {
      assert.equal(/font-size\s*:/.test(rule), false, `flow 相关规则不得写 font-size：${selector.trim().slice(0, 80)}`)
    }
  }
  const start = styles.indexOf('[data-region="task-flow"]')
  const end = styles.indexOf('[data-split-handle]', start)
  const block = styles.slice(start, end)
  assert.equal(block.includes('data-flow-stage-concurrent'), false)
  assert.equal(block.includes('data-flow-wave-layout'), false)
  assert.match(styles, /\[data-region="task-flow"\] \[data-flow-canvas\][\s\S]*?overflow:\s*hidden/)
  assert.match(styles, /\[data-region="task-flow"\] \[data-flow-canvas\][\s\S]*?max-height:\s*480px/)
  assert.match(styles, /\[data-region="task-flow"\] \[data-flow-canvas\][\s\S]*?touch-action:\s*none/)
})

/* ───────────────────────────── 最小 React shim（与实现无关的渲染求值） ───────────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const CANVAS_SOURCE = readFileSync(CANVAS_FILE, 'utf8')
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
    useId: () => ':r81q:',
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
