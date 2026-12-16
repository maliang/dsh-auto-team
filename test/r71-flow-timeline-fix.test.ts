/**
 * r71 · 任务流转图时间线「四问题」修复验收（r12 QA）。
 *
 * 口径：docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md
 * 覆盖：
 *   ① 节点卡第三行角色名（data-flow-node-role，title / aria-label 同源，节点与泳道名一致）；
 *   ② 同泳道按开始时间排序、行内不重叠、x 随开始时间单调（乱序计划不再乱排）；
 *   ③ 边/箭头的层序与线宽对比、done/未完成同色双色箭头、端点 gap 不被节点遮、hover 高亮仍在；
 *   ④ 长时任务/长空档压缩：plotWidth 有界、断轴标记数据与渲染存在、长任务覆盖处不压缩。
 *
 * 仓库没有 react-dom，组件层沿用既有做法按源码钩子断言（FlowCanvas.tsx 只读）；纯逻辑
 * （flowLayoutOf / flowNodeViewOf / flowXOfTime）直接 import 真实实现。时间夹具固定为
 * 本地 2026-12-15 起（不读真实时钟、不依赖当前目录与执行顺序）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { AUTO_TEAM_CSS } from '../src/client/styles.ts'
import {
  FLOW_EDGE_SOURCE_STUB,
  FLOW_EDGE_TARGET_STUB,
  FLOW_EDGE_TIP_GAP,
  FLOW_GAP_THRESHOLD_MS,
  FLOW_GAP_WIDTH,
  FLOW_LANE_HEAD_WIDTH,
  FLOW_NODE_GAP_X,
  FLOW_NODE_HEIGHT,
  FLOW_NODE_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_TICK_SPACING,
  FLOW_TICK_TARGET_MAX,
  FLOW_TIMELINE_MIN_WIDTH,
  FLOW_ZONE_GAP,
  flowLayoutOf,
  flowNodeViewOf,
  flowRoleNameOf,
  flowXOfTime,
  memberJumpOf,
} from '../src/client/viewmodel.ts'
import type {
  DurationCell,
  FlowEdgeView,
  FlowNodeView,
  FlowView,
  TaskStatus,
} from '../src/shared/types.ts'

/* ────────────────────────── 只读源码钩子 ────────────────────────── */

/** 去注释后的组件源码：注释里的旧字符串/旧选择器不能把判据判绿。 */
const FLOW_CANVAS_SRC = readFileSync(
  new URL('../src/client/views/FlowCanvas.tsx', import.meta.url),
  'utf8',
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

const CSS = AUTO_TEAM_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

interface CssRule {
  selectors: string[]
  body: string
}

const CSS_RULES: CssRule[] = []
{
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(CSS)) !== null) {
    const selectors = match[1]!
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    CSS_RULES.push({ selectors, body: match[2]! })
  }
}

function ruleBody(selector: string): string | undefined {
  return CSS_RULES.find((rule) => rule.selectors.includes(selector))?.body
}

function hasSelector(selector: string): boolean {
  return CSS_RULES.some((rule) => rule.selectors.includes(selector))
}

/** 精确读一条声明的值（不靠子串匹配数字，断言里用 Number() 比较）。 */
function decl(selector: string, prop: string): string {
  const body = ruleBody(selector)
  assert.ok(body !== undefined, `styles.ts 缺少选择器：${selector}`)
  const declarations = body
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  const hit = declarations.find((item) => item.startsWith(`${prop}:`))
  assert.ok(hit !== undefined, `${selector} 缺少声明 ${prop}；实际：${declarations.join('; ')}`)
  return hit.slice(prop.length + 1).trim()
}

/* ────────────────────────── 夹具 ────────────────────────── */

/** 本地 2026-12-15 的整分时刻（epoch ms）；dayOffset 用于数天跨度。 */
function at(hours: number, minutes = 0, dayOffset = 0): number {
  return new Date(2026, 11, 15 + dayOffset, hours, minutes).getTime()
}

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
}

const DEV = { roleId: 'dev', roleName: '开发' } as const

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const { roleId, roleName, status = 'done', startAt, endAt, ms } = opts
  const duration: DurationCell = {
    text: '—',
    state: startAt === undefined ? 'not-started' : 'done',
    ...(startAt === undefined ? {} : { startAt }),
    ...(endAt === undefined ? {} : { endAt }),
    ...(ms === undefined ? {} : { ms }),
  }
  const node: FlowNodeView = {
    id,
    title: `任务 ${id}`,
    status,
    // 旧依赖深度字段故意写脏值：时间线布局必须忽略它。
    column: 9,
    row: 9,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
  }
  if (roleId !== undefined) node.roleId = roleId
  if (roleName !== undefined) node.roleName = roleName
  return node
}

function timed(id: string, startAt: number, endAt: number, opts: NodeOpts = {}): FlowNodeView {
  return nodeOf(id, { ...opts, startAt, endAt })
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

function entryOf(layout: ReturnType<typeof flowLayoutOf>, id: string) {
  const entry = layout.nodes.find((item) => item.node.id === id)
  assert.ok(entry !== undefined, `布局里必须有节点 ${id}`)
  return entry!
}

function startOf(node: FlowNodeView): number {
  const start = node.duration.startAt
  assert.equal(typeof start, 'number', `夹具节点 ${node.id} 必须有 startAt`)
  return start as number
}

function endOf(node: FlowNodeView): number {
  const start = startOf(node)
  const { endAt, ms } = node.duration
  return Math.max(start, typeof endAt === 'number' ? endAt : start + (typeof ms === 'number' ? ms : 0))
}

/**
 * ② 的不变量（对任意布局输出都可复算）：
 * - 按开始时间升序遍历所有 timed 节点，x 单调不减；
 * - 同一泳道同一子行内，相邻节点 x 差 ≥ 180+32，且前任务结束时刻 ≤ 后任务开始时刻。
 */
function assertTimelineOrderInvariants(layout: ReturnType<typeof flowLayoutOf>): void {
  const timedEntries = layout.nodes.filter((entry) => entry.zone === 'timeline')
  const axisX = layout.axis === null ? Number.NEGATIVE_INFINITY : layout.axis.x
  const sorted = timedEntries.slice().sort((p, q) => {
    const startDiff = startOf(p.node) - startOf(q.node)
    if (startDiff !== 0) return startDiff
    const endDiff = endOf(p.node) - endOf(q.node)
    if (endDiff !== 0) return endDiff
    return p.node.id < q.node.id ? -1 : p.node.id > q.node.id ? 1 : 0
  })
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!
    const cur = sorted[i]!
    assert.ok(
      cur.x >= prev.x - 1e-6,
      `时间升序时 x 必须单调不减：${prev.node.id}(${prev.x}) → ${cur.node.id}(${cur.x})`,
    )
  }

  const groups = new Map<string, typeof timedEntries>()
  for (const entry of timedEntries) {
    assert.ok(Number.isFinite(entry.x) && Number.isFinite(entry.y), `节点坐标必须有限：${entry.node.id}`)
    assert.ok(entry.x >= axisX - 1e-6, `timed 节点 x 不得早于时间轴起点：${entry.node.id}`)
    const key = `${entry.laneIndex}:${entry.row}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [entry])
    else group.push(entry)
  }
  const minGap = FLOW_NODE_WIDTH + FLOW_NODE_GAP_X
  for (const [key, group] of groups) {
    group.sort((p, q) => p.x - q.x || startOf(p.node) - startOf(q.node))
    for (let i = 1; i < group.length; i += 1) {
      const prev = group[i - 1]!
      const cur = group[i]!
      assert.ok(
        cur.x - prev.x >= minGap - 1e-6,
        `同泳道同行相邻节点 x 间距必须 ≥ ${minGap}（${key}：${prev.node.id} → ${cur.node.id}，实际 ${cur.x - prev.x}）`,
      )
      assert.ok(
        endOf(prev.node) <= startOf(cur.node),
        `同行相邻节点时间不得重叠（${key}：${prev.node.id} → ${cur.node.id}）`,
      )
    }
  }
}

/** 按设计 §5.3 的宽度公式复算 plotWidth（linearWidth + k*96）。 */
function expectedPlotWidth(axis: NonNullable<ReturnType<typeof flowLayoutOf>['axis']>): number {
  const gapCount = axis.gaps.length
  const linearMs = axis.segments
    .filter((seg) => seg.kind === 'linear')
    .reduce((sum, seg) => sum + (seg.to - seg.from), 0)
  const minLinear = Math.max(0, FLOW_TIMELINE_MIN_WIDTH - gapCount * FLOW_GAP_WIDTH)
  const linearWidth = Math.max(
    minLinear,
    linearMs > 0 ? Math.ceil((linearMs / axis.stepMs) * FLOW_TICK_SPACING) : 0,
  )
  return linearWidth + gapCount * FLOW_GAP_WIDTH
}

interface Point {
  x: number
  y: number
}

/** 解析 `M/L/Q` 路径的所有点（Q 段含控制点与终点）；几何断言用。 */
function pathPoints(d: string): Point[] {
  const points: Point[] = []
  const re = /([MLQ])([^MLQ]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(d)) !== null) {
    const nums = match[2]!
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
    if (match[1] === 'Q') {
      points.push({ x: nums[0]!, y: nums[1]! })
      points.push({ x: nums[2]!, y: nums[3]! })
    } else {
      points.push({ x: nums[0]!, y: nums[1]! })
    }
  }
  return points
}

/* ────────────────────────── ① 节点角色名 ────────────────────────── */

test('① 节点角色：flowNodeViewOf 的 roleText 走 roleName→roleId→兜底，title/label/aria 都带角色名', () => {
  const named = flowNodeViewOf(
    nodeOf('t3', { roleId: 'qa', roleName: '测试', startAt: at(10), endAt: at(10, 20) }),
  )
  assert.equal(named.roleText, '测试')
  assert.match(named.label, /^t3：任务 t3，角色 测试，/)
  assert.ok(named.title.includes(' · 角色 测试 · '), `title 必须含角色段：${named.title}`)
  assert.ok(
    named.label.indexOf('角色 测试') < named.label.indexOf('已通过'),
    'aria-label 的角色段应在状态之前',
  )

  // 按钮 aria-label 走 jump.label（memberJumpOf 以 base.label 拼原因/跳转文案）：无成员时也必须带角色。
  const jump = memberJumpOf({ kind: 'node', roleId: 'qa', taskId: 't3' }, [], {
    title: named.title,
    label: named.label,
    taskTitle: named.taskTitle,
  })
  assert.equal(jump.available, false)
  assert.ok(jump.label.includes('角色 测试'), `无成员时 aria-label 仍须含角色：${jump.label}`)
  assert.ok(jump.title.includes('角色 测试'), `title 仍须含角色：${jump.title}`)

  const onlyId = flowNodeViewOf(nodeOf('t4', { roleId: 'dev', roleName: '   ' }))
  assert.equal(onlyId.roleText, 'dev', 'roleName 仅空白时必须回落 roleId')
  const none = flowNodeViewOf(nodeOf('t5', {}))
  assert.equal(none.roleText, FLOW_ROLE_FALLBACK)
  assert.equal(flowRoleNameOf(nodeOf('t6', { roleName: ' 测试 ' })), '测试', 'roleName 应去首尾空白')
})

test('① 节点与泳道同源：三种角色输入下 lane.name === cell.roleText；角色行在节点按钮第三行且带 title', () => {
  const cases: FlowNodeView[] = [
    nodeOf('t1', { roleId: 'qa', roleName: '测试', startAt: at(10), endAt: at(10, 20) }),
    nodeOf('t2', { roleId: 'dev', roleName: '  ', startAt: at(10), endAt: at(10, 20) }),
    nodeOf('t3', { startAt: at(10), endAt: at(10, 20) }),
  ]
  for (const node of cases) {
    const layout = flowLayoutOf(flowOf([node]))
    assert.equal(
      layout.nodes[0]!.cell.roleText,
      layout.lanes[0]!.name,
      `${node.id} 的节点角色必须与泳道名逐字相等（同一来源）`,
    )
    assert.equal(layout.nodes[0]!.cell.roleText, flowRoleNameOf(node))
    assert.equal(layout.lanes[0]!.name, flowNodeViewOf(node).roleText)
  }

  const source = FLOW_CANVAS_SRC
  const nodeStart = source.indexOf('data-flow-node={node.id}')
  assert.ok(nodeStart >= 0, 'FlowCanvas 必须渲染节点按钮')
  const nodeEnd = source.indexOf('</button>', nodeStart)
  const roleStart = source.indexOf('data-flow-node-role', nodeStart)
  assert.ok(roleStart > nodeStart && roleStart < nodeEnd, 'data-flow-node-role 必须在节点 button 内')
  const titleLine = source.indexOf('data-flow-line="title"', nodeStart)
  const metaLine = source.indexOf('data-flow-line="meta"', nodeStart)
  assert.ok(titleLine > nodeStart && metaLine > titleLine, '节点应有 title / meta 两行')
  assert.ok(roleStart > metaLine, '角色行位于 meta 行之后（第三行）')
  assert.match(source, /data-flow-line="role"/)
  assert.match(source, /<span data-flow-node-role title=\{cell\.roleText\}>/)
  assert.match(source, /\{cell\.roleText\}/)
  assert.match(source, /aria-label=\{jump\.label\}/)
  assert.match(source, /title=\{jump\.title\}/)
  assert.equal(
    source.includes('节点内不再渲染角色名'),
    false,
    '旧的「节点内不再渲染角色名」注释必须删除',
  )
})

/* ────────────────────────── ② 同泳道排序与不重叠 ────────────────────────── */

test('② 乱序计划排齐：按开始时间排序后行号正确，同行相邻 x ≥ 180+32，前任务结束 ≤ 后任务开始，x 随开始时间单调', () => {
  const a = timed('a', at(10), at(10, 20), DEV)
  const b = timed('b', at(10, 30), at(10, 40), DEV)
  const c = timed('c', at(10, 41), at(10, 42), DEV)
  const d = timed('d', at(10, 50), at(10, 55), DEV)

  // 计划序明显不是时间序（[b, a, d, c]）；修复前 b 会占 row0，把更早的 a 挤到 row1。
  const layout = flowLayoutOf(flowOf([b, a, d, c]))
  assert.equal(entryOf(layout, 'a').row, 0, '最早开始的任务应落 row0')
  assert.equal(entryOf(layout, 'b').row, 0, '10:30 的 b 应复用到 a 之后的 row0')
  assert.equal(entryOf(layout, 'c').row, 1, '10:41 的 c 在 row0 像素相撞，应落 row1')
  assert.equal(entryOf(layout, 'd').row, 0, '10:50 的 d 应回到 row0')
  assert.equal(entryOf(layout, 'a').zone, 'timeline')
  assert.equal(entryOf(layout, 'a').x, layout.axis!.x, '最早开始的任务对齐时间轴起点')
  assert.equal(layout.lanes[0]!.rows, 2, '该泳道最终应为 2 个子行')

  assertTimelineOrderInvariants(layout)
})

test('② 乱序输入结果稳定：同一组任务不同计划序得到相同的 (row,x,y,laneIndex)；泳道顺序仍按首次出现', () => {
  const a = timed('a', at(10), at(10, 20), DEV)
  const b = timed('b', at(10, 30), at(10, 40), DEV)
  const c = timed('c', at(10, 41), at(10, 42), DEV)
  const d = timed('d', at(10, 50), at(10, 55), DEV)
  const snap = (nodes: FlowNodeView[]) => {
    const layout = flowLayoutOf(flowOf(nodes))
    const map: Record<string, { x: number; y: number; row: number; laneIndex: number }> = {}
    for (const entry of layout.nodes) {
      map[entry.node.id] = {
        x: entry.x,
        y: entry.y,
        row: entry.row,
        laneIndex: entry.laneIndex,
      }
    }
    return map
  }
  const base = snap([a, b, c, d])
  for (const order of [
    [d, c, b, a],
    [b, a, d, c],
    [c, d, a, b],
  ]) {
    assert.deepEqual(snap(order), base, '起始时刻互不相同时，计划序不得改变节点的 (row,x,y,laneIndex)')
  }

  const mixed = flowLayoutOf(
    flowOf([
      timed('q1', at(10, 0), at(10, 20), { roleId: 'qa', roleName: '测试' }),
      timed('d1', at(10, 10), at(10, 30), DEV),
      timed('q2', at(10, 30), at(10, 40), { roleId: 'qa', roleName: '测试' }),
      timed('d2', at(10, 40), at(10, 50), DEV),
    ]),
  )
  assert.deepEqual(
    mixed.lanes.map((lane) => lane.key),
    ['qa', 'dev'],
    '泳道顺序 = 计划序首次出现，不按开始时间重排',
  )
  assert.deepEqual(
    mixed.lanes.map((lane) => lane.name),
    ['测试', '开发'],
  )
  assertTimelineOrderInvariants(mixed)
})

test('② 时间重叠必换行；时间不重叠但像素差在 [180,212) 的 32px 安全带内也必须换行', () => {
  const overlap = flowLayoutOf(
    flowOf([
      timed('a', at(10), at(10, 30), DEV),
      timed('b', at(10, 20), at(10, 40), DEV),
    ]),
  )
  assert.equal(entryOf(overlap, 'a').row, 0)
  assert.equal(entryOf(overlap, 'b').row, 1, '时间重叠的两个任务不得同一行')
  assertTimelineOrderInvariants(overlap)

  // a 10:00–10:01、b 10:17–10:18、c 10:59–11:00：时间域 10:00–11:00 → step 10m、plotWidth 672，
  // b.x − a.x = 190.4（≥180 但 <212）。去掉 FLOW_NODE_GAP_X 时旧判定会把 b 塞回 row0。
  const pixel = flowLayoutOf(
    flowOf([
      timed('a', at(10), at(10, 1), DEV),
      timed('b', at(10, 17), at(10, 18), DEV),
      timed('c', at(10, 59), at(11), DEV),
    ]),
  )
  const a = entryOf(pixel, 'a')
  const b = entryOf(pixel, 'b')
  const dx = b.x - a.x
  assert.ok(dx >= FLOW_NODE_WIDTH && dx < FLOW_NODE_WIDTH + FLOW_NODE_GAP_X, `夹具应落在 [180,212) 的像素相撞区，实际 dx=${dx}`)
  assert.notEqual(a.row, b.row, '时间不重叠但像素差 < 180+32 时必须换行')
  assert.equal(b.x, flowXOfTime(at(10, 17), pixel.axis!.segments))
  assertTimelineOrderInvariants(pixel)
})

/* ────────────────────────── ③ 边/箭头可见与状态 ────────────────────────── */

test('③ 层序/线宽对比度：edges z-index 2 < nodes 3，axis/backlog 1、lane 0；线宽 2、stroke-opacity 1，旧 0.45 已删', () => {
  const flow = '[data-region="task-flow"] '
  assert.equal(Number(decl(`${flow}[data-flow-lane]`, 'z-index')), 0)
  assert.equal(Number(decl(`${flow}[data-flow-axis]`, 'z-index')), 1)
  assert.equal(Number(decl(`${flow}[data-flow-backlog]`, 'z-index')), 1)
  assert.equal(Number(decl(`${flow}[data-flow-edges]`, 'z-index')), 2)
  assert.equal(Number(decl(`${flow}[data-flow-node]`, 'z-index')), 3)
  const zEdges = Number(decl(`${flow}[data-flow-edges]`, 'z-index'))
  const zNode = Number(decl(`${flow}[data-flow-node]`, 'z-index'))
  assert.ok(
    Number.isFinite(zEdges) && Number.isFinite(zNode) && zEdges < zNode,
    `边层必须在节点层之下：edges=${zEdges}, node=${zNode}`,
  )
  assert.equal(decl(`${flow}[data-flow-canvas]`, 'isolation'), 'isolate')
  assert.equal(decl(`${flow}[data-flow-viewport]`, 'isolation'), 'isolate')
  assert.equal(decl(`${flow}[data-flow-edges]`, 'position'), 'absolute')
  assert.equal(decl(`${flow}[data-flow-edges]`, 'overflow'), 'visible')
  assert.equal(decl(`${flow}[data-flow-edges]`, 'pointer-events'), 'none')

  const edge = `${flow}[data-flow-edge]`
  assert.equal(Number(decl(edge, 'stroke-width')), 2, '边默认线宽必须为 2px')
  assert.equal(Number(decl(edge, 'stroke-opacity')), 1, '边默认 stroke-opacity 必须为 1')
  assert.equal(Number(decl(edge, 'opacity')), 1)
  assert.equal(CSS.includes('stroke-opacity: 0.45'), false, '旧的 0.45 降噪必须删除')
  assert.equal(ruleBody(edge)!.includes('stroke-width: 1;'), false, '旧的 1px 线宽必须删除')
})

test('③ 箭头同色双色且 hover 高亮仍在：done/undone marker fill 与各自边颜色同 token 且互不相同；focus off 0.2 / on 2.5', () => {
  const flow = '[data-region="task-flow"] '
  const doneEdge = `${flow}[data-flow-edge][data-upstream-done="true"]`
  const undoneEdge = `${flow}[data-flow-edge][data-upstream-done="false"]`
  const doneArrow = `${flow}[data-flow-arrow="done"]`
  const undoneArrow = `${flow}[data-flow-arrow="undone"]`

  assert.equal(decl(doneEdge, 'stroke'), 'var(--dsw-alias-state-business-primary, currentColor)')
  assert.equal(decl(undoneEdge, 'stroke'), 'var(--dsw-alias-label-secondary, currentColor)')
  assert.equal(decl(undoneEdge, 'stroke-dasharray'), '6 4')
  assert.equal(decl(doneArrow, 'fill'), decl(doneEdge, 'stroke'), 'done 箭头必须与 done 边同色')
  assert.equal(decl(undoneArrow, 'fill'), decl(undoneEdge, 'stroke'), 'undone 箭头必须与 undone 边同色')
  assert.notEqual(decl(doneArrow, 'fill'), decl(undoneArrow, 'fill'), 'done 与未完成箭头颜色必须区分')
  assert.notEqual(decl(doneEdge, 'stroke'), decl(undoneEdge, 'stroke'), 'done 与未完成边颜色必须区分')
  assert.equal(hasSelector(`${flow}[data-flow-arrow]`), false, '旧的单色箭头规则必须删除')

  // hover/focus 高亮：命中边加粗到 2.5、非命中边整条（含箭头）降到 0.2
  assert.equal(Number(decl(`${flow}[data-flow-edge][data-edge-focus="off"]`, 'opacity')), 0.2)
  assert.equal(Number(decl(`${flow}[data-flow-edge][data-edge-focus="off"]`, 'stroke-width')), 2)
  assert.equal(Number(decl(`${flow}[data-flow-edge][data-edge-focus="on"]`, 'opacity')), 1)
  assert.equal(Number(decl(`${flow}[data-flow-edge][data-edge-focus="on"]`, 'stroke-width')), 2.5)

  const src = FLOW_CANVAS_SRC
  assert.match(src, /data-flow-arrow="done"/)
  assert.match(src, /data-flow-arrow="undone"/)
  assert.match(src, /markerEnd=\{`url\(#\$\{markerId\}-\$\{edge\.upstreamDone \? 'done' : 'undone'\}\)`\}/)
  assert.match(src, /data-edge-focus=\{focusNodeId === null \? undefined : related \? 'on' : 'off'\}/)
  assert.match(src, /ends\.from === focusNodeId \|\| ends\.to === focusNodeId/)
  assert.match(src, /onPointerEnter=\{\(\) => setHoverNodeId\(node\.id\)\}/)
  assert.match(src, /onFocus=\{\(\) => setHoverNodeId\(node\.id\)\}/)
  assert.match(src, /onPointerLeave=\{/)
  assert.match(src, /onBlur=\{/)
  assert.match(src, /setHoverNodeId/)
})

test('③ 端点 gap：a→b / b→a 的箭头尖端距目标卡 8px、末段直行 ≥8px（箭头长 8），marker 8×8 refX=8 userSpaceOnUse', () => {
  const a = timed('a', at(10), at(10, 10), DEV)
  const b = timed('b', at(10, 40), at(10, 50), DEV)
  const layout = flowLayoutOf(
    flowOf(
      [a, b],
      [
        { from: 'a', to: 'b', upstreamDone: true },
        { from: 'b', to: 'a', upstreamDone: false },
      ],
    ),
  )
  assert.equal(layout.edges.length, 2)
  const forward = layout.edges.find((edge) => edge.key === 'a->b')
  const backward = layout.edges.find((edge) => edge.key === 'b->a')
  assert.ok(forward !== undefined && backward !== undefined)
  assert.equal(forward!.upstreamDone, true)
  assert.equal(backward!.upstreamDone, false)

  const ea = entryOf(layout, 'a')
  const eb = entryOf(layout, 'b')
  assert.equal(ea.y, eb.y, '夹具两卡应同行')
  const cy = ea.y + FLOW_NODE_HEIGHT / 2
  // 目标在右
  assert.ok(eb.x >= ea.x + FLOW_NODE_WIDTH, '夹具 b 应整卡在 a 右侧')

  const fwdPts = pathPoints(forward!.d)
  const fwdTip = fwdPts[fwdPts.length - 1]!
  assert.deepEqual(fwdTip, { x: eb.x - FLOW_EDGE_TIP_GAP, y: cy }, '箭头尖端 = 目标卡左缘 − 8')
  assert.equal(eb.x - fwdTip.x, FLOW_EDGE_TIP_GAP)
  assert.deepEqual(fwdPts[0], { x: ea.x + FLOW_NODE_WIDTH, y: cy }, '出线锚点贴源卡右缘')
  assert.ok(
    fwdPts.some(
      (p) => p.x === ea.x + FLOW_NODE_WIDTH + FLOW_EDGE_SOURCE_STUB && Math.abs(p.y - cy) < 1e-6,
    ),
    '源 stub 折点应位于右缘 + 8 的中心线上',
  )
  assert.ok(
    fwdPts.some(
      (p) => Math.abs(p.x - (eb.x - FLOW_EDGE_TARGET_STUB)) < 1e-6 && Math.abs(p.y - cy) < 1e-6,
    ),
    '目标 stub 应落在目标卡左缘 − 24 的中心线上',
  )

  // 末段直行长度：从同一 y 上的拐点（或 Q 终点）到尖端 ≥ 箭头实长 8，整支箭头落在直线上且不进卡。
  const approachOf = (pts: Point[], tip: Point): number => {
    for (let i = pts.length - 2; i >= 0; i -= 1) {
      const p = pts[i]!
      if (Math.abs(p.y - tip.y) < 1e-6 && Math.abs(p.x - tip.x) > 1e-6) return Math.abs(tip.x - p.x)
    }
    return 0
  }
  const arrowLength = 8
  assert.ok(
    approachOf(fwdPts, fwdTip) >= arrowLength - 1e-6,
    `a→b 末段直行不足箭头实长：${approachOf(fwdPts, fwdTip)}`,
  )
  assert.ok(fwdTip.x + arrowLength <= eb.x, '整支箭头（尖端向左 8）不得进入目标卡')

  // 目标在左：b→a 左出右进，尖端 = a 右边界 + 8
  const bwdPts = pathPoints(backward!.d)
  const bwdTip = bwdPts[bwdPts.length - 1]!
  assert.deepEqual(bwdTip, { x: ea.x + FLOW_NODE_WIDTH + FLOW_EDGE_TIP_GAP, y: cy })
  assert.ok(bwdTip.x - (ea.x + FLOW_NODE_WIDTH) === FLOW_EDGE_TIP_GAP)
  assert.ok(
    approachOf(bwdPts, bwdTip) >= arrowLength - 1e-6,
    `b→a 末段直行不足箭头实长：${approachOf(bwdPts, bwdTip)}`,
  )

  // marker 几何（源码）：两个 marker 均 8×8、refX=8（尖端=路径终点）、userSpaceOnUse（不随线宽缩放）
  const src = FLOW_CANVAS_SRC
  assert.equal((src.match(/refX="8"/g) ?? []).length, 2)
  assert.equal((src.match(/markerWidth="8"/g) ?? []).length, 2)
  assert.equal((src.match(/markerHeight="8"/g) ?? []).length, 2)
  assert.equal((src.match(/markerUnits="userSpaceOnUse"/g) ?? []).length, 2)
  assert.equal((src.match(/viewBox="0 0 8 8"/g) ?? []).length, 2)
  assert.equal((src.match(/<path d="M 0 0 L 8 4 L 0 8 Z" \/>/g) ?? []).length, 2)
})

/* ────────────────────────── ④ 长时任务 / 长空白段压缩 ────────────────────────── */

test('④ 压缩阈值严格 >3h：空档恰 3h 不压缩（保持线性），3h+1ms 压缩成固定 96px 并生成断轴标记', () => {
  const exact = flowLayoutOf(
    flowOf([timed('a', at(9), at(9, 10), DEV), timed('b', at(12, 10), at(12, 20), DEV)]),
  )
  const exactAxis = exact.axis!
  assert.deepEqual(exactAxis.gaps, [], '恰 3h 不属于 > 3h，不得压缩')
  assert.equal(exactAxis.segments.length, 3)
  assert.ok(exactAxis.segments.every((seg) => seg.kind === 'linear'))
  const exactSpan = at(12, 20) - at(9)
  assert.equal(
    exactAxis.width,
    Math.max(FLOW_TIMELINE_MIN_WIDTH, Math.ceil((exactSpan / exactAxis.stepMs) * FLOW_TICK_SPACING)),
    '不压缩时 plotWidth 沿用线性宽度公式',
  )

  const over = flowLayoutOf(
    flowOf([timed('a', at(9), at(9, 10), DEV), timed('b', at(12, 10) + 1, at(12, 20) + 1, DEV)]),
  )
  const overAxis = over.axis!
  assert.equal(overAxis.gaps.length, 1, '3h+1ms 必须压缩')
  const gap = overAxis.gaps[0]!
  assert.equal(gap.durationMs, FLOW_GAP_THRESHOLD_MS + 1)
  assert.equal(gap.width, FLOW_GAP_WIDTH)
  assert.equal(gap.width, 96)
  assert.equal(gap.label, '⋯ 间隔 3 小时')
  assert.ok(gap.title.startsWith('已压缩的时间空档：'), `断轴 title 前缀：${gap.title}`)
  assert.ok(gap.title.includes('间隔 3 小时'))
  const gapSeg = overAxis.segments.find((seg) => seg.kind === 'gap')!
  assert.equal(gapSeg.width, FLOW_GAP_WIDTH)
  assert.equal(gapSeg.x, gap.x)
  assert.equal(gapSeg.from, gap.from)
  assert.equal(gapSeg.to, gap.to)
  // 压缩后有界：320 < 3h20m 全线性宽度 747
  assert.equal(overAxis.width, 320)
  assert.ok(overAxis.width < exactAxis.width, '压缩后总宽必须显著小于同长度不压缩')
  assert.equal(overAxis.width, expectedPlotWidth(overAxis), 'plotWidth 必须等于 linearWidth + k*96')
  assertTimelineOrderInvariants(over)
})

test('④ 多空档/超长空白：3 个 5h 空档各 96px、plotWidth 有界；30 天单空档仍 320（与空档时长无关）；segments 连续、xOfTime 边界/单调', () => {
  const nodes = [
    timed('a', at(0), at(0, 10), DEV),
    timed('b', at(5, 10), at(5, 20), DEV),
    timed('c', at(10, 20), at(10, 30), DEV),
    timed('d', at(15, 30), at(15, 40), DEV),
  ]
  const layout = flowLayoutOf(flowOf(nodes))
  const axis = layout.axis!
  assert.equal(axis.gaps.length, 3)
  for (const gap of axis.gaps) {
    assert.equal(gap.width, 96)
    assert.equal(gap.durationMs, 5 * 60 * 60 * 1000)
    assert.equal(gap.label, '⋯ 间隔 5 小时')
  }
  assert.equal(axis.width, 326, 'linearWidth 38 + 3×96 = 326')
  assert.equal(axis.width, expectedPlotWidth(axis))
  const fullLinearWidth = Math.max(
    FLOW_TIMELINE_MIN_WIDTH,
    Math.ceil(((at(15, 40) - at(0)) / axis.stepMs) * FLOW_TICK_SPACING),
  )
  assert.ok(axis.width < fullLinearWidth, `压缩后 ${axis.width} 必须小于全线性 ${fullLinearWidth}`)

  // 时间域：首末段覆盖 [t0,t1]，相邻连续（to===from），x 连续、宽求和 = axis.width
  assert.equal(axis.x, FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP)
  assert.equal(axis.segments[0]!.from, at(0))
  assert.equal(axis.segments[axis.segments.length - 1]!.to, at(15, 40))
  assert.equal(axis.segments[0]!.x, axis.x)
  let widthSum = 0
  let linearMs = 0
  for (let i = 0; i < axis.segments.length; i += 1) {
    const seg = axis.segments[i]!
    assert.ok(seg.width > 0, `段宽必须为正：${i}`)
    assert.ok(seg.to > seg.from, `段时间域必须为正：${i}`)
    if (i > 0) {
      const prev = axis.segments[i - 1]!
      assert.equal(seg.from, prev.to, `segments[${i}].from 必须接上一段 to`)
      assert.ok(
        Math.abs(seg.x - (prev.x + prev.width)) <= 0.02,
        `segments[${i}] x 必须与上一段连续（误差 ≤0.02）：${seg.x} vs ${prev.x + prev.width}`,
      )
      assert.ok(seg.x > prev.x - 1e-6)
    }
    if (seg.kind === 'gap') assert.equal(seg.width, FLOW_GAP_WIDTH, 'gap 段宽恒为 96')
    else linearMs += seg.to - seg.from
    widthSum += seg.width
  }
  assert.ok(Math.abs(widthSum - axis.width) <= 0.05, `Σwidth=${widthSum} 必须等于 axis.width=${axis.width}`)
  assert.equal(linearMs, 4 * 10 * 60 * 1000, 'linear 段总时长只含任务覆盖时段')
  assert.equal(layout.width, axis.x + axis.width + FLOW_NODE_WIDTH + FLOW_PADDING)
  assert.equal(axis.gaps.reduce((sum, gap) => sum + gap.width, 0), 3 * FLOW_GAP_WIDTH)

  // xOfTime：边界钳位、gap 两端、单调不减
  const first = axis.segments[0]!
  const last = axis.segments[axis.segments.length - 1]!
  assert.ok(Math.abs(flowXOfTime(at(0), axis.segments) - first.x) <= 0.02)
  assert.ok(Math.abs(flowXOfTime(at(15, 40), axis.segments) - (last.x + last.width)) <= 0.02)
  for (const gap of axis.gaps) {
    assert.ok(
      Math.abs(flowXOfTime(gap.from, axis.segments) - gap.x) <= 0.02,
      `gap.from → gap.x（误差 ≤0.02）`,
    )
    assert.ok(
      Math.abs(flowXOfTime(gap.to, axis.segments) - (gap.x + gap.width)) <= 0.02,
      `gap.to → gap.x + gap.width（误差 ≤0.02）`,
    )
  }
  let prevX = Number.NEGATIVE_INFINITY
  for (let t = at(0); t <= at(15, 40); t += 60_000) {
    const x = flowXOfTime(t, axis.segments)
    assert.ok(x >= prevX - 1e-6, `xOfTime 必须单调不减：t=${t} x=${x} prev=${prevX}`)
    prevX = x
  }
  // 节点 x 一律由同一份 segments 映射（不在渲染层重算）
  for (const entry of layout.nodes) {
    assert.equal(entry.x, flowXOfTime(startOf(entry.node), axis.segments))
  }
  assertTimelineOrderInvariants(layout)

  // 30 天单空档：与 3h+1ms 空档一样压到 320，总宽不随空档时长增长
  const far = flowLayoutOf(
    flowOf([
      timed('a', at(10), at(10, 10), DEV),
      timed('b', at(10, 0, 30), at(10, 20, 30), DEV),
    ]),
  )
  const farAxis = far.axis!
  assert.equal(farAxis.gaps.length, 1)
  assert.equal(farAxis.gaps[0]!.width, 96)
  assert.equal(farAxis.width, 320, '30 天空档的 plotWidth 不得随空档时长增长')
  assert.equal(farAxis.width, expectedPlotWidth(farAxis))
  const farFullLinear = Math.max(
    FLOW_TIMELINE_MIN_WIDTH,
    Math.ceil(((at(10, 20, 30) - at(10, 0, 0)) / farAxis.stepMs) * FLOW_TICK_SPACING),
  )
  assert.ok(farAxis.width < farFullLinear, `30 天域压缩后 ${farAxis.width} 必须远小于全线性 ${farFullLinear}`)
})

test('④ 长任务不压 + 单长任务有界：长任务覆盖处无断轴；单任务 6h plotWidth=672 ≤ 10×112 且节点对齐轴起点', () => {
  // 长任务 A 10:00–16:00 覆盖 B 13:00–13:10 周围的所有区间：active>0，不得切出断轴
  const covered = flowLayoutOf(
    flowOf([timed('a', at(10), at(16), DEV), timed('b', at(13), at(13, 10), DEV)]),
  )
  const cAxis = covered.axis!
  assert.deepEqual(cAxis.gaps, [], '长任务覆盖的区间 active>0，不得压缩')
  assert.ok(cAxis.segments.every((seg) => seg.kind === 'linear'))
  assert.equal(cAxis.segments.length, 3)
  assert.equal(cAxis.width, expectedPlotWidth(cAxis))
  assertTimelineOrderInvariants(covered)

  // 单长任务 6h：域即任务自身覆盖，无空档；plotWidth 受刻度上限约束有界（7 个 1h 刻度 → 672）
  const single = flowLayoutOf(flowOf([timed('a', at(10), at(16), DEV)]))
  const sAxis = single.axis!
  assert.equal(sAxis.gaps.length, 0)
  assert.equal(sAxis.segments.length, 1)
  assert.equal(sAxis.segments[0]!.kind, 'linear')
  assert.equal(sAxis.width, 672)
  assert.ok(
    sAxis.width <= FLOW_TICK_TARGET_MAX * FLOW_TICK_SPACING,
    `单长任务 plotWidth 有界（≤${FLOW_TICK_TARGET_MAX * FLOW_TICK_SPACING}），实际 ${sAxis.width}`,
  )
  assert.equal(
    sAxis.width,
    Math.max(FLOW_TIMELINE_MIN_WIDTH, Math.ceil(((at(16) - at(10)) / sAxis.stepMs) * FLOW_TICK_SPACING)),
  )
  assert.equal(single.nodes[0]!.x, sAxis.x, '单任务从时间轴起点开始映射')
  assert.equal(single.nodes[0]!.cell.roleText, '开发')
  assert.equal(single.width, sAxis.x + sAxis.width + FLOW_NODE_WIDTH + FLOW_PADDING)
  assert.equal(single.height > 0 && Number.isFinite(single.height), true)
})

test('④ 断轴带可渲染：FlowCanvas 按 axis.gaps 输出 data-flow-gap（from/to/duration-ms、left/width/title/label），画布 aria 追加省略段数；CSS 虚线边框存在', () => {
  const src = FLOW_CANVAS_SRC
  assert.match(src, /axis\.gaps\.map\(\(gap\) => \(/)
  assert.match(src, /data-flow-gap/)
  assert.match(src, /data-gap-from=\{gap\.from\}/)
  assert.match(src, /data-gap-to=\{gap\.to\}/)
  assert.match(src, /data-gap-duration-ms=\{gap\.durationMs\}/)
  assert.match(src, /style=\{\{ left: gap\.x - axis\.x, width: gap\.width \}\}/)
  assert.match(src, /title=\{gap\.title\}/)
  assert.match(src, /\{gap\.label\}/)
  // 断轴带必须在 data-flow-axis 块内、布局 backlog 之前（是时间轴的一部分，不是独立浮层）
  const axisBlock = src.indexOf('data-flow-axis')
  const gapBlock = src.indexOf('data-flow-gap')
  const backlogBlock = src.indexOf('data-flow-backlog', axisBlock)
  assert.ok(axisBlock > 0 && gapBlock > axisBlock, 'gap 渲染必须在时间轴块内')
  assert.ok(backlogBlock < 0 || gapBlock < backlogBlock, 'gap 渲染位于 backlog 之前')
  // 读屏文案：有压缩时才追加「时间轴省略了 N 段空白」
  assert.match(src, /axis !== null && axis\.gaps\.length > 0/)
  assert.match(src, /时间轴省略了 \$\{axis\.gaps\.length\} 段空白/)

  const gap = '[data-region="task-flow"] [data-flow-gap]'
  assert.equal(decl(gap, 'position'), 'absolute')
  assert.equal(decl(gap, 'top'), '0')
  assert.equal(decl(gap, 'height'), '32px')
  assert.match(decl(gap, 'border-left'), /dashed/)
  assert.match(decl(gap, 'border-right'), /dashed/)
  assert.equal(decl(gap, 'pointer-events'), 'auto')

  // 布局层文案/标题（本地时区 ISO 日期，不依赖运行时刻）
  const layout = flowLayoutOf(
    flowOf([timed('a', at(9), at(9, 10), DEV), timed('b', at(12, 10) + 1, at(12, 20) + 1, DEV)]),
  )
  const gapView = layout.axis!.gaps[0]!
  assert.equal(gapView.label, '⋯ 间隔 3 小时')
  assert.match(
    gapView.title,
    /^已压缩的时间空档：2026-12-15 09:10 → 2026-12-15 12:10，间隔 3 小时$/,
  )
  assert.equal(gapView.width, 96)
})
