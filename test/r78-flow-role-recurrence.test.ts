/**
 * r78 · 迁移（r81 泳道）：同角色反复出现与链路归属回归。
 *
 * r78 的「时间波次 + 角色块」口径已被 r81「按并行流转链路分线（泳道）」取代，本文件保留同类
 * 覆盖：同角色跨阶段仍在同一条链路、同角色不因反复出现而拆线、无时间退化、key 唯一、纯函数、
 * FlowCanvas 图例/aria 改「链路」口径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { flowLayoutOf, FLOW_ROLE_FALLBACK } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const T = 1_766_000_000_000
const MIN = 60_000

function n(
  id: string,
  roleId: string | undefined,
  roleName: string | undefined,
  startMin: number | null,
  endMin?: number | null,
  status: TaskStatus = 'done',
): FlowNodeView {
  const duration =
    startMin === null
      ? ({ state: 'not-started', text: '未开始' } as const)
      : ({
          state: 'done',
          text: '1 分钟',
          startAt: T + startMin * MIN,
          ...(endMin === null || endMin === undefined ? {} : { endAt: T + endMin * MIN }),
        } as const)
  return {
    id,
    title: `任务 ${id}`,
    status,
    ...(roleId === undefined ? {} : { roleId }),
    ...(roleName === undefined ? {} : { roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', text: '1K', tokens: { total: 1000 } },
    duration,
  }
}

function e(from: string, to: string): FlowEdgeView {
  return { from, to, upstreamDone: true }
}

function f(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 2, rows: 2 }
}

function ids(node: { node: { id: string } }[]): string[] {
  return node.map((c) => c.node.id)
}

function card(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const found = layout.nodes.find((c) => c.node.id === id)
  assert.ok(found !== undefined, `缺少卡 ${id}`)
  return found
}

function laneFlow(): FlowView {
  // 后端[任务1、任务2] → 测试[任务3] → 后端[任务4、任务5]
  return f(
    [
      n('t1', 'be', '后端', 0, 10),
      n('t2', 'be', '后端', 1, 11),
      n('t3', 'qa', '测试', 20, 30),
      n('t4', 'be', '后端', 40, 50),
      n('t5', 'be', '后端', 45, 55),
    ],
    [e('t1', 't3'), e('t2', 't3'), e('t3', 't4'), e('t3', 't5')],
  )
}

test('r78→r82 用户例：后端[1,2] → 测试[3] → 后端[4,5]：同角色反复出现仍在同一角色列', () => {
  const layout = flowLayoutOf(laneFlow(), 296)
  // r82：按角色分列——后端全并列（t1,t2,t4,t5 按时间/计划序），测试 t3 单独一列；列序按首次出现。
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map((s) => ids(s.nodes)), [['t1', 't2', 't4', 't5'], ['t3']])
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa'])
  const lane = layout.stages[0]!
  assert.equal(lane.laneIndex, 0)
  assert.equal(lane.name, '后端')
  assert.deepEqual(lane.laneRoles, ['后端'])
  assert.equal(lane.count, 4)
  // 2 列 @296：横滚 24+2*240+1*28=532；每列 240 宽、cols=1；后端 4 行（16+4*84=352）、测试 1 行 100。
  assert.equal(layout.width, 532)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240])
  assert.deepEqual(layout.stages.map((s) => s.cols), [1, 1])
  assert.deepEqual(layout.stages.map((s) => s.height), [352, 100])
  assert.equal(layout.height, 12 + 352 + 12)
  assert.equal(lane.rows, 4)
  assert.equal(card(layout, 't2').row, 1)
  assert.equal(card(layout, 't4').row, 2)
  assert.equal(card(layout, 't3').col, 0)
  assert.equal(card(layout, 't3').stageIndex, 1)
  const byKey = new Map(layout.stageLinks.map((l) => [l.key, l]))
  assert.deepEqual([...byKey.keys()], ['t1->t3', 't2->t3', 't3->t4', 't3->t5'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.kind, l.fromIndex, l.toIndex]), [
    ['cross', 0, 1],
    ['cross', 0, 1],
    ['cross', 1, 0],
    ['cross', 1, 0],
  ])
  assert.equal(layout.stages.every((s) => s.allDone), true)
})

test('r78→r82 无时间任务：全部无时间无 edges 时按角色首次出现分列；同角色多卡合并成一列', () => {
  const layout = flowLayoutOf(
    f([
      n('a1', 'be', '后端', null),
      n('a2', 'be', '后端', null),
      n('b1', 'qa', '测试', null),
      n('c1', 'be', '后端', null),
    ]),
    296,
  )
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa'])
  assert.deepEqual(layout.stages.map((s) => ids(s.nodes)), [['a1', 'a2', 'c1'], ['b1']])
  assert.equal(layout.stages[0]!.name, '后端')
  assert.deepEqual(layout.stageLinks, [])
})

test('r78→r82 部分无时间：无时间任务归所在角色列末尾；有依赖时不拆列', () => {
  const layout = flowLayoutOf(
    f(
      [n('t1', 'be', '后端', 0, 10), n('t2', 'qa', '测试', 10, 20), n('t3', 'be', '后端', null)],
      [e('t1', 't2'), e('t2', 't3')],
    ),
    800,
  )
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa'])
  assert.deepEqual(ids(layout.stages[0]!.nodes), ['t1', 't3'])
  assert.deepEqual(ids(layout.stages[1]!.nodes), ['t2'])
  assert.equal(layout.stages[0]!.name, '后端')
  for (const c of layout.nodes) {
    assert.equal([c.x, c.y, c.width, c.height].every(Number.isFinite), true)
  }
  // 所有无时间但带依赖链 → 按角色首次出现分列（后端 [u1,u3]、测试 [u2]）
  const untimed = flowLayoutOf(
    f([n('u1', 'be', '后端', null), n('u2', 'qa', '测试', null), n('u3', 'be', '后端', null)], [e('u1', 'u2'), e('u2', 'u3')]),
    800,
  )
  assert.equal(untimed.stages.length, 2)
  assert.deepEqual(ids(untimed.stages[0]!.nodes), ['u1', 'u3'])
  assert.deepEqual(ids(untimed.stages[1]!.nodes), ['u2'])
})

test('r78→r82 多角色并行：无 edges 时每角色一条独立列，按计划首次出现排序，列间无线', () => {
  const layout = flowLayoutOf(
    f([n('t1', 'be', '后端', 0, 10), n('t2', 'qa', '测试', 0, 10), n('t3', 'fe', '前端', 0, 10)]),
    800,
  )
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa', 'lane:2:fe'])
  assert.deepEqual(layout.stages.map((s) => s.name), ['后端', '测试', '前端'])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stageLinks, [])
  // 一个分叉链：r82 不按依赖拆列——后端全员同列、前端列在后；列间仍有依赖连线。
  const forked = flowLayoutOf(
    f(
      [n('r', 'pm', '产品', 0, 5), n('a', 'be', '后端', 10, 15), n('b', 'fe', '前端', 10, 15), n('a2', 'be', '后端', 20, 25), n('b2', 'be', '后端', 20, 25)],
      [e('r', 'a'), e('r', 'b'), e('a', 'a2'), e('b', 'b2')],
    ),
    800,
  )
  assert.deepEqual(forked.stages.map((s) => ids(s.nodes)), [['r'], ['a', 'a2', 'b2'], ['b']])
  assert.equal(card(forked, 'a2').stageIndex, 1)
  assert.equal(card(forked, 'b2').stageIndex, 1)
  assert.equal(card(forked, 'b').stageIndex, 2)
})

test('r78→r82 列内时间排序：输入乱序仍按角色列内时间排；同刻按计划序', () => {
  // 计划输入顺序 [C,B,A]，时间 A=0 < B=10 < C=20；按角色分列：后端[A,C]、测试[B]。
  const layout = flowLayoutOf(
    f(
      [n('C', 'be', '后端', 20, 30), n('B', 'qa', '测试', 10, 20), n('A', 'be', '后端', 0, 10)],
      [e('A', 'B'), e('B', 'C')],
    ),
    296,
  )
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa'])
  assert.deepEqual(ids(layout.stages[0]!.nodes), ['A', 'C'], '同一角色列内按时间而非计划输入顺序')
  assert.deepEqual(ids(layout.stages[1]!.nodes), ['B'])
  assert.equal(layout.stages[0]!.name, '后端')
  // 同刻两卡按 plan 序
  const tie = flowLayoutOf(
    f(
      [n('x', 'be', '后端', 0, 10), n('y', 'be', '后端', 0, 10), n('z', 'be', '后端', 0, 10)],
      [e('x', 'y'), e('y', 'z')],
    ),
    800,
  )
  assert.equal(tie.stages.length, 1)
  assert.deepEqual(ids(tie.stages[0]!.nodes), ['x', 'y', 'z'])
})

test('r78→r82 startAt=0 合法不当无时间；pending 带时间按时间、无时间排列尾', () => {
  const layout = flowLayoutOf(
    f(
      [n('a', 'be', '后端', 0, 10), n('b', 'qa', '测试', 20, 30, 'pending'), n('c', 'be', '后端', null)],
      [e('a', 'b'), e('b', 'c')],
    ),
    800,
  )
  assert.equal(layout.stages.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:be', 'lane:1:qa'])
  assert.deepEqual(ids(layout.stages[0]!.nodes), ['a', 'c'])
  assert.deepEqual(ids(layout.stages[1]!.nodes), ['b'])
  assert.equal(layout.stages[1]!.allDone, false, 'pending 卡让所在角色列 allDone=false')
  const zeroOnly = flowLayoutOf(f([n('z', 'be', '后端', 0, 10)]), 800)
  assert.equal(zeroOnly.stages[0]!.name, '后端')
  assert.equal(zeroOnly.stages[0]!.nodes[0]!.node.duration.state, 'done')
})

test('r78→r82 key 语义：同名不同 roleId 两列；同 roleId 不同 roleName 合并；空角色兜底；带冒号 roleId 不碰撞', () => {
  const layout = flowLayoutOf(
    f([
      n('a', 'x:1', '同名', 0, 10),
      n('b', 'x', '同名', 0, 10),
      n('c', 'x', '另一个名字', 20, 30),
      n('d', undefined, undefined, 40, 50),
      n('e', undefined, undefined, 50, 60),
    ]),
    800,
  )
  // x:1 与 x 是两条链（key 用 JSON.stringify 或转义避免 'x:1' 与 'x' 的 '1' 混淆）
  assert.equal(layout.stages.length, 3)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 3)
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 2, 2])
  assert.deepEqual(layout.stages.map((s) => ids(s.nodes)), [['a'], ['b', 'c'], ['d', 'e']])
  const last = layout.stages[2]!
  assert.equal(last.key.includes(FLOW_ROLE_FALLBACK), true)
  assert.equal(last.name, FLOW_ROLE_FALLBACK)
  // 同 roleId 的 b/c 合并在一条角色链内（按时间排序）
  assert.deepEqual(ids(layout.stages[1]!.nodes), ['b', 'c'])
})

test('r78→r82 退化：空计划 / 单任务 / 100 列序号 / 纯函数确定性', () => {
  assert.deepEqual(flowLayoutOf(f([]), 296), { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })
  const single = flowLayoutOf(f([n('solo', 'be', '后端', 0, 10)]), 296)
  assert.equal(single.stages.length, 1)
  assert.equal(single.stages[0]!.displayIndex, '01')
  assert.equal(single.height, 124)
  const nodes: FlowNodeView[] = []
  for (let i = 0; i < 100; i += 1) nodes.push(n(`n${i}`, `role${i}`, `角色${i}`, i, i + 1))
  const many = flowLayoutOf(f(nodes), 296)
  assert.equal(many.stages.length, 100)
  assert.equal(many.stages[99]!.displayIndex, '100')
  assert.equal(many.stages[0]!.x, 12)
  assert.equal(many.stages[99]!.x, 12 + 99 * 268)
  assert.equal(many.width, 24 + 100 * 240 + 99 * 28)
  const frozen = JSON.stringify(laneFlow())
  const a = flowLayoutOf(laneFlow(), 800)
  const b = flowLayoutOf(laneFlow(), 800)
  assert.equal(JSON.stringify(laneFlow()), frozen)
  assert.deepEqual(a, b)
  assert.equal(new Set(a.nodes.map((c) => c.node.id)).size, a.nodes.length, '每个节点恰出现一次')
})

/* ─── FlowCanvas 文案：图例/aria 用「链路」口径 ─── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const SOURCE = readFileSync(FILE, 'utf8')
const COMPILED = ts.transpileModule(SOURCE, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  fileName: FILE,
}).outputText
type HostNode = { type: string; props: Record<string, unknown> }
const reactShim: Record<string, unknown> = {
  createElement: react.createElement,
  Fragment: react.Fragment,
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
  useId: () => ':r78:',
  useRef: (v: unknown) => ({ current: v }),
  useState: (v: unknown) => [v, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
}
const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
new Function('require', 'module', 'exports', COMPILED)(
  (id: string) => (id === 'react' ? reactShim : id.startsWith('.') ? require(join(dirname(FILE), id)) : require(id)),
  moduleShim,
  moduleShim.exports,
)
const FlowCanvas = moduleShim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
function isEl(v: unknown): v is { type: unknown; props: Record<string, unknown> } {
  return typeof v === 'object' && v !== null && 'type' in v && 'props' in v
}
function collect(v: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(v)) {
    for (const c of v) collect(c, out)
    return out
  }
  if (!isEl(v)) return out
  if (typeof v.type === 'function') {
    collect((v.type as (p: Record<string, unknown>) => unknown)(v.props), out)
    return out
  }
  if (typeof v.type === 'string') out.push({ type: v.type, props: v.props })
  collect(v.props.children, out)
  return out
}
function text(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'boolean') return ''
  if (typeof v === 'string' || typeof v === 'number') return String(v)
  if (Array.isArray(v)) return v.map(text).join('')
  if (!isEl(v)) return ''
  return typeof v.type === 'function'
    ? text((v.type as (p: Record<string, unknown>) => unknown)(v.props))
    : text(v.props.children)
}

test('r78→r82 FlowCanvas 文案：「角色列」而非「上一波次/链路」；无并存旧文案；aria/图例按角色列计数', () => {
  for (const legacy of ['上一波次', '上一阶段', 'waveBlocks', 'waveLayout', 'fromWave', 'toWave']) {
    assert.equal(SOURCE.includes(legacy), false, `FlowCanvas 仍含 ${legacy}`)
  }
  const nodes = collect(FlowCanvas({ flow: laneFlow(), onSelectTask: () => {} }))
  const canvas = nodes.find((x) => x.props['data-flow-canvas'] !== undefined)!
  const aria = String(canvas.props['aria-label'])
  assert.match(aria, /角色流程/)
  assert.match(aria, /共 2 个角色列、5 个任务/)
  assert.match(aria, /同一角色的任务在同一列按时间自上而下排列/)
  assert.equal(/波次/.test(aria), false)
  const legend = nodes.find((x) => x.props['data-flow-legend'] !== undefined)!
  assert.match(String(legend.props.title), /同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成/)
  assert.match(text(legend), /实线 = 上游已完成/)
  const heads = nodes.filter((x) => x.props['data-flow-stage-head'] !== undefined)
  assert.equal(heads.length, 2)
  assert.equal(heads[0]!.props['aria-label'], '角色列 01：后端，共 4 个任务，全部完成')
  assert.equal(heads[1]!.props['aria-label'], '角色列 02：测试，共 1 个任务，全部完成')
  assert.equal(heads[0]!.props.role, 'heading')
  assert.equal(heads[0]!.props['aria-level'], 3)
})
