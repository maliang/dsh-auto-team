/**
 * r78 角色反复出现回归（r84 迁移）：依赖层级 + 同层角色容器。
 *
 * r78「时间波次 + 角色块」、r81「依赖链路分列」、r82「同角色全局一列」均已退役；
 * 本文件保留同类覆盖并锁 r84 口径：层级由依赖决定，同层同主父角色合一个容器，
 * 跨层同角色各自成容器，无时间/空角色/宽窄退化与 FlowCanvas 文案。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { flowLayoutOf, FLOW_ROLE_FALLBACK } from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'
import { edgeOf, flowOf, nodeOf, stageOf, cardOf, idsOf } from './flow-r84-kit.ts'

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
  return nodeOf(id, {
    status,
    ...(roleId === undefined ? {} : { roleId }),
    ...(roleName === undefined ? {} : { roleName }),
    ...(startMin === null ? {} : { startAt: T + startMin * MIN }),
    ...(startMin === null || endMin === undefined || endMin === null
      ? {}
      : { endAt: T + endMin * MIN }),
  })
}

function e(from: string, to: string, upstreamDone = true): FlowEdgeView {
  return edgeOf(from, to, upstreamDone)
}

function f(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return flowOf(nodes, edges)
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

test('r78→r84 用户例：后端[1,2] → 测试[3] → 后端[4,5]：同角色跨层各成容器、同层合并', () => {
  const layout = flowLayoutOf(laneFlow(), 800)
  assert.equal(layout.levels.length, 3)
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['be', 'qa', 'be'])
  assert.deepEqual(layout.stages.map((s) => s.level), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => idsOf(s)), [['t1', 't2'], ['t3'], ['t4', 't5']])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 2])
  // 同角色跨层不合并：backend 在 0 层与 2 层各自一个容器，key 唯一。
  assert.notEqual(layout.stages[0]!.key, layout.stages[2]!.key)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 3)
  assert.deepEqual(
    layout.stages.map((s) => s.key),
    ['stage:0:0:be', 'stage:1:0:qa', 'stage:2:0:be'],
  )
  // 容器级箭头：两层关系各一条，source 取首条边的 from、target 取首条边的 to。
  assert.equal(layout.stageLinks.length, 2)
  assert.equal(layout.stageLinks[0]!.fromStage, layout.stages[0]!.key)
  assert.equal(layout.stageLinks[0]!.toStage, layout.stages[1]!.key)
  assert.equal(layout.stageLinks[0]!.fromTask, 't1')
  assert.equal(layout.stageLinks[0]!.toTask, 't3')
  assert.equal(layout.stageLinks[1]!.fromTask, 't3')
  assert.equal(layout.stageLinks[1]!.toTask, 't4')
  assert.equal(layout.stageLinks.every((l) => l.kind === 'straight'), true, '同一列 → 竖直连线')
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, true, true])
})

test('r78→r84 无时间任务：全部无时间无 edges 时按角色首次出现分容器；同角色多卡合并', () => {
  const flow = f([
    n('b1', 'be', '后端', null),
    n('q1', 'qa', '测试', null),
    n('b2', 'be', '后端', null),
    n('p1', 'pm', '产品', null),
    n('q2', 'qa', '测试', null),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.stages.length, 3)
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['be', 'qa', 'pm'])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => idsOf(s)), [['b1', 'b2'], ['q1', 'q2'], ['p1']])
  assert.equal(layout.stageLinks.length, 0)
  assert.equal(layout.stages.every((s) => s.level === 0), true)
})

test('r78→r84 部分无时间：无时间排容器末尾，层级由依赖定、不按时间拆容器', () => {
  const flow = f(
    [
      n('a', 'be', '后端', 0, 10),
      n('b', 'be', '后端', null),
      n('c', 'qa', '测试', null),
      n('d', 'qa', '测试', 5, 15),
    ],
    [e('a', 'c'), e('a', 'd')],
  )
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.levels.length, 2)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:be', 'stage:1:0:qa'])
  // 0 层 be 容器：有时间的 a 在前、无时间的 b 在末尾；1 层 qa 容器：有时间的 d 在前、无时间的 c 在末尾。
  assert.deepEqual(idsOf(layout.stages[0]!), ['a', 'b'])
  assert.deepEqual(idsOf(layout.stages[1]!), ['d', 'c'])
  assert.equal(idsOf(layout.stages[0]!).includes('b'), true, '无时间任务不另开容器')
  assert.equal(layout.stageLinks.length, 1)
})

test('r78→r84 多角色并行：无 edges 时每角色一个独立容器，按计划首次出现排序，容器间无线', () => {
  const flow = f([
    n('a', 'fe', '前端', 5, 10),
    n('b', 'be', '后端', 1, 4),
    n('c', 'qa', '测试', 8, 9),
    n('d', 'fe', '前端', 0, 2),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.levels.length, 1)
  assert.equal(layout.stages.length, 3)
  // 列序：按计划首次出现（a 是 fe 第一次出现）；容器内按时间排序（d 早于 a）。
  assert.deepEqual(layout.stages.map((s) => s.roleKey), ['fe', 'be', 'qa'])
  assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => idsOf(s)), [['d', 'a'], ['b'], ['c']])
  assert.equal(layout.stageLinks.length, 0)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 3)
})

test('r78→r84 容器内时间排序：输入乱序仍按 startAt→endAt→计划序；无时间排末', () => {
  const flow = f([
    n('a', 'be', '后端', 30, 40),
    n('b', 'be', '后端', 0, 10),
    n('c', 'be', '后端', 10, 20),
    n('d', 'be', '后端', 10, 15),
    n('e', 'be', '后端', null),
    n('f', 'be', '后端', 30, 35),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.equal(layout.stages.length, 1)
  assert.deepEqual(idsOf(layout.stages[0]!), ['b', 'd', 'c', 'f', 'a', 'e'])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => [c.row, c.col]), [
    [0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0],
  ])
})

test('r78→r84 startAt=0 合法不当无时间；pending 带时间按时间、无时间排列尾', () => {
  const flow = f([
    n('p', 'be', '后端', 2, 8, 'pending'),
    n('q', 'be', '后端', null, null, 'pending'),
    n('a', 'be', '后端', 0, 5, 'done'),
  ])
  const layout = flowLayoutOf(flow, 800)
  assert.equal(layout.stages.length, 1)
  assert.deepEqual(idsOf(layout.stages[0]!), ['a', 'p', 'q'])
  const a = cardOf(layout, 'a')
  assert.equal(a.node.duration.startAt, T, 'startAt=T+0 是合法开始时间，不能当无时间')
  assert.notEqual(a.node.duration.state, 'not-started')
  const p = cardOf(layout, 'p')
  assert.equal(p.node.duration.startAt, T + 2 * MIN)
  assert.equal(cardOf(layout, 'q').node.duration.state, 'not-started')
  assert.equal(layout.stages[0]!.allDone, false, '有 pending → 容器不算全部完成')
})

test('r78→r84 key 语义：同名不同 roleId 两容器；同 roleId 不同 roleName 合并；空角色兜底；带冒号 roleId 不碰撞', () => {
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
  assert.equal(layout.stages.length, 3)
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, 3)
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 2, 2])
  assert.deepEqual(layout.stages.map((s) => idsOf(s)), [['a'], ['b', 'c'], ['d', 'e']])
  const last = layout.stages[2]!
  assert.equal(last.key.includes(FLOW_ROLE_FALLBACK), true)
  assert.equal(last.name, FLOW_ROLE_FALLBACK)
  // 同 roleId 的 b/c 合并在一个容器内（按时间排序）。
  assert.deepEqual(idsOf(layout.stages[1]!), ['b', 'c'])
})

test('r78→r84 退化：空计划 / 单任务 / 100 个角色容器下标 / 纯函数确定性', () => {
  const empty = flowLayoutOf(f([]), 800)
  assert.deepEqual([empty.levels.length, empty.stages.length, empty.nodes.length, empty.stageLinks.length], [0, 0, 0, 0])
  assert.equal(empty.width, 800)
  assert.equal(empty.height, 0)

  const single = flowLayoutOf(f([n('solo', 'be', '后端', 0, 5)]), 800)
  assert.equal(single.levels.length, 1)
  assert.equal(single.stages.length, 1)
  assert.equal(single.stages[0]!.index, 0)
  assert.equal(single.stages[0]!.col, 0)
  assert.equal(single.stageLinks.length, 0)

  const many = flowLayoutOf(
    f(Array.from({ length: 100 }, (_, i) => n(`k${i}`, `role-${i}`, `角色${i}`, i, i + 1))),
    800,
  )
  assert.equal(many.levels.length, 1, '无依赖即全部 0 层')
  assert.equal(many.stages.length, 100)
  assert.deepEqual(many.stages.map((s) => s.index), Array.from({ length: 100 }, (_, i) => i))
  assert.deepEqual(many.stages.map((s) => s.col), Array.from({ length: 100 }, (_, i) => i))
  assert.equal(many.width, 24 + 100 * 258 + 99 * 28)
  for (const s of many.stages) s.nodes.forEach((c) => assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y)))
  assert.equal(many.stages[0]!.nodes[0]!.x, 12 + 9)

  const flow = laneFlow()
  const frozen = JSON.parse(JSON.stringify(flow)) as FlowView
  const first = flowLayoutOf(frozen, 800)
  const second = flowLayoutOf(frozen, 800)
  assert.deepEqual(second, first, '纯函数：同输入两次调用 deepEqual')
  assert.equal(frozen.nodes.length, 5)
})

/* ─── FlowCanvas 文案：依赖层级 / 角色容器 口径 ─── */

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

test('r78→r84 FlowCanvas 文案：「依赖层级/角色容器」而非「角色列/链路/波次」；aria/图例按层级+容器计数', () => {
  for (const legacy of ['角色列', '上一波次', '上一阶段', '链路流程', '泳道', 'data-flow-lane-index', 'data-flow-stage-badge', 'waveBlocks', 'waveLayout']) {
    assert.equal(SOURCE.includes(legacy), false, `FlowCanvas 仍含旧词 ${legacy}`)
  }
  for (const want of ['依赖层级', '角色容器', '同层同一角色的任务 = 一个角色容器', '第 ${level.level + 1} 层']) {
    assert.equal(SOURCE.includes(want), true, `FlowCanvas 缺少 ${want}`)
  }
  const nodes = collect(FlowCanvas({ flow: laneFlow(), onSelectTask: () => {} }))
  const canvas = nodes.find((x) => x.props['data-flow-canvas'] !== undefined)!
  const aria = String(canvas.props['aria-label'])
  assert.match(aria, /依赖流程图，共 3 层（依赖层级）、3 个角色容器、5 个任务；每层自上而下，同一层内角色容器从左到右/)
  assert.match(aria, /实线箭头表示上游已完成，虚线表示上游未完成/)
  assert.equal(/波次|链路|角色列/.test(aria), false)
  const legend = nodes.find((x) => x.props['data-flow-legend'] !== undefined)!
  assert.equal(legend.props.title, '自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」；实线 = 上游已完成；虚线 = 上游未完成')
  const legendText = text(legend)
  assert.match(legendText, /同层同一角色的任务 = 一个角色容器/)
  assert.match(legendText, /箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」/)
  assert.match(legendText, /实线 = 上游已完成/)
  assert.match(legendText, /虚线 = 上游未完成/)
  const tierHeads = nodes.filter((x) => x.props['data-flow-tier-head'] !== undefined)
  assert.equal(tierHeads.length, 3)
  assert.equal(text(tierHeads[0]), '第 1 层')
  assert.equal(tierHeads[0]!.props['aria-label'], '第 1 层：1 个角色容器，2 个任务')
  assert.equal(tierHeads[1]!.props.role, 'heading')
  assert.equal(tierHeads[1]!.props['aria-level'], 3)
  const heads = nodes.filter((x) => x.props['data-flow-stage-head'] !== undefined)
  assert.equal(heads.length, 3)
  assert.equal(heads[0]!.props['aria-label'], '第 1 层角色容器：后端，共 2 个任务，全部完成')
  assert.equal(heads[1]!.props['aria-label'], '第 2 层角色容器：测试，共 1 个任务，全部完成')
  assert.equal(heads[2]!.props['aria-label'], '第 3 层角色容器：后端，共 2 个任务，全部完成')
  assert.equal(heads[0]!.props.role, 'heading')
  assert.equal(heads[0]!.props['aria-level'], 4)
})
