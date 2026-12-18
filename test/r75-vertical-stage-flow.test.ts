/**
 * r75 v4 · QA 独立验收：竖向阶段流时间线（口径唯一来源：
 * docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md §3/§4/§7/§8/§9/§10.2）。
 *
 * 本文件是独立于实现方测试（test/r16-* / r70 / r71 / r52 / r75-vertical-flow-layout）的验收层：
 * 直接从 `flowLayoutOf` 的纯函数结果、FlowCanvas 的元素树、styles.ts 的 flow 段源码复核
 * ① 阶段自上而下（首次出现顺序、互不重叠、DOM 顺序 = 视觉 top 顺序）；
 * ② 同阶段多卡片不重叠、不越阶段块、宽画布多列 row-major 换行；
 * ③ 阶段间箭头/连线路径存在、d 由布局给出、done 实线/undone 虚线双色、层级 卡3>线2>头1；
 * ④ 阶段头 序号徽标/阶段名/×N、卡片角色前缀 + 标题截断/时长/状态胶囊/↗；
 * ⑤ 角色名保留可见；⑥ 空态/单阶段/全取消/无开始时间退化；⑦ 键盘可达（原生 button、Tab 顺序、focus-visible）。
 *
 * 注：这里没有 jsdom；FlowCanvas 用 TypeScript 转译后用最小 React shim 直接求值元素树，
 * 因此「焦点恢复 / ResizeObserver / 真实按键」不在本文件证明范围（写进 02-qa-report.md 未验证项）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_HEIGHT,
  durationTitleOf,
  flowLayoutOf,
  flowRoleNameOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import { TASK_STATUS_LABELS } from '../src/shared/task-actions.ts'
import type {
  DurationCell,
  FlowEdgeView,
  FlowNodeView,
  FlowView,
  MemberView,
  TaskStatus,
  UsageCell,
} from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

const USAGE: UsageCell = { source: 'provider', text: '1.20K', tokens: { total: 1230 } }

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
  title?: string
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const duration: DurationCell =
    opts.startAt === undefined
      ? { state: 'not-started', text: '未开始' }
      : {
          state: 'done',
          text: '1m00s',
          startAt: opts.startAt,
          ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
          ...(opts.ms === undefined ? {} : { ms: opts.ms }),
        }
  return {
    id,
    title: opts.title ?? `任务${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: USAGE,
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

const AT = 1_700_000_000_000

function memberOf(overrides: Partial<MemberView> = {}): MemberView {
  return {
    memberId: 'm-dev',
    name: '开发-1',
    roleId: 'dev',
    taskId: 't2',
    status: 'running',
    lastEventAt: AT,
    modelRoute: '会话默认',
    canResume: true,
    stalled: false,
    stalledForMs: 0,
    stalledSecondsText: '',
    ...overrides,
  }
}

/**
 * 三阶段样本（r78 时间波次）：prd-writing[t1 done, t3 done]@[0,10) → dev[t2 running(绑成员), t4 pending]@[20,30) → testing[t5 done]@[40,50)。
 * 296 宽下几何：y=12/202/392，H=162/162/100，总高 504；连线 d=`M 148 178 L 148 198` / `M 148 368 L 148 388`。
 */
function demoFlow(): FlowView {
  return flowOf(
    [
      nodeOf('t1', { roleId: 'prd-writing', roleName: '需求', status: 'done', startAt: 0, endAt: 10, title: '写 PRD' }),
      nodeOf('t2', { roleId: 'dev', roleName: '开发', status: 'running', startAt: 20, endAt: 30, title: '实现布局' }),
      nodeOf('t3', { roleId: 'prd-writing', roleName: '需求', status: 'done', startAt: 0, endAt: 10, title: '补验收标准' }),
      nodeOf('t4', { roleId: 'dev', roleName: '开发', status: 'pending', startAt: 20, endAt: 30, title: '联调' }),
      nodeOf('t5', { roleId: 'testing', roleName: '测试', status: 'done', startAt: 40, endAt: 50, title: '回归' }),
    ],
    [
      { from: 't1', to: 't2', upstreamDone: true },
      { from: 't2', to: 't4', upstreamDone: false },
    ],
  )
}

/* ─────────────────────── FlowCanvas 元素树 shim ─────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>

interface HostNode {
  type: string
  props: Record<string, unknown>
}

function reactWithHooks(): Record<string, unknown> {
  return {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r75v4:',
    useRef: (value: unknown) => ({ current: value }),
    useState: (value: unknown) => [value, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
}

function loadFlowCanvas(): (props: Record<string, unknown>) => unknown {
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

function byHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((node) => node.props[hook] !== undefined)
}

function styleOf(node: HostNode): Record<string, unknown> {
  return (node.props.style ?? {}) as Record<string, unknown>
}

function renderFlow(flow: FlowView, extraProps: Record<string, unknown> = {}): HostNode[] {
  const tree = FlowCanvas({ flow, onSelectTask: () => {}, ...extraProps })
  return elementsOf(tree)
}

function cardButtons(nodes: HostNode[]): HostNode[] {
  return nodes.filter((n) => n.type === 'button' && n.props['data-flow-node'] !== undefined)
}

/* ───────────────────────────── 样式源码 ───────────────────────────── */

const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const FLOW_CSS_START = STYLES_SOURCE.indexOf('/* ── 阶段流程画布（r75）')
const FLOW_CSS_END = STYLES_SOURCE.indexOf('/* ── 记忆列表：44px')
const FLOW_CSS =
  FLOW_CSS_START >= 0 && FLOW_CSS_END > FLOW_CSS_START
    ? STYLES_SOURCE.slice(FLOW_CSS_START, FLOW_CSS_END)
    : ''

function flowCss(): string {
  assert.ok(FLOW_CSS.length > 0, 'styles.ts 未找到「阶段流程画布（r75）」到「记忆列表」之间的 flow 样式段')
  return FLOW_CSS
}

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `缺少 CSS 规则：${selector}`)
  return match![1]!
}

function zIndexOf(rule: string): number {
  const match = rule.match(/z-index:\s*(-?\d+)/)
  assert.ok(match, '规则缺少显式 z-index')
  return Number(match![1])
}

/* ═══════════════════════ ① 阶段自上而下 ═══════════════════════ */

test('r75 v4 ①：阶段按首次出现顺序自上而下排布，阶段块互不重叠，DOM 顺序 = 视觉 top 顺序', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)

  // r82：按角色分列，列序按时间/计划首现：prd-writing @0（t1,t3）→ dev @20（t2,t4）→ testing @40（t5）。
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:prd-writing', 'lane:1:dev', 'lane:2:testing'])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.name), ['需求', '开发', '测试'])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true])

  // 296 宽下 3 条 240px 角色列放不下 → 整图横滚：x=12/280/548，宽 800，H=184/184/100（单列纵向），总高 208。
  assert.equal(layout.width, 800)
  assert.equal(layout.height, 208)
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 280, 548])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 12])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 240])
  assert.deepEqual(layout.stages.map((s) => s.height), [184, 184, 100])
  for (let i = 1; i < layout.stages.length; i += 1) {
    const prev = layout.stages[i - 1]!
    const cur = layout.stages[i]!
    assert.ok(
      cur.x >= prev.x + prev.width + 28,
      `阶段 ${cur.key}(x=${cur.x}) 与上一阶段 ${prev.key}(x=${prev.x},W=${prev.width}) 间距不足 28，泳道重叠`,
    )
    assert.equal(cur.y, prev.y, '泳道并排顶对齐')
  }

  // 渲染树：角色列 wrapper 的先后 = 布局角色列序；left 按列递增。
  const nodes = renderFlow(flow)
  const wrappers = nodes.filter((n) => typeof n.props['data-flow-stage'] === 'string')
  assert.deepEqual(wrappers.map((w) => w.props['data-flow-stage']), ['lane:0:prd-writing', 'lane:1:dev', 'lane:2:testing'])
  wrappers.forEach((w, i) => {
    const stage = layout.stages[i]!
    assert.equal(styleOf(w).left, 12 + i * (240 + 28))
    assert.equal(styleOf(w).top, stage.y)
    assert.equal(styleOf(w).width, stage.width)
    assert.equal(styleOf(w).height, stage.height)
    assert.equal(w.props['data-flow-stage-index'], String(i))
    assert.equal(w.props['data-flow-lane-index'], String(i))
  })
  const lefts = wrappers.map((w) => styleOf(w).left as number)
  assert.deepEqual([...lefts].sort((a, b) => a - b), lefts, 'DOM 中的泳道顺序必须与视觉 left 自左而右顺序一致')

  // r82：无依赖边 → 按角色分列；同角色分散时间也仍落回自己那条角色列（3 列）
  const scattered = flowLayoutOf(flowOf([
    nodeOf('t1', { roleId: 'prd-writing', roleName: '需求', startAt: 10 }),
    nodeOf('t2', { roleId: 'dev', roleName: '开发', startAt: 20 }),
    nodeOf('t3', { roleId: 'prd-writing', roleName: '需求', startAt: 30 }),
    nodeOf('t4', { roleId: 'dev', roleName: '开发', startAt: 40 }),
    nodeOf('t5', { roleId: 'testing', roleName: '测试', startAt: 50 }),
  ]), 296)
  assert.deepEqual(scattered.stages.map((s) => s.key), ['lane:0:prd-writing', 'lane:1:dev', 'lane:2:testing'])
  assert.deepEqual(scattered.stages.map((s) => s.count), [2, 2, 1])
  assert.deepEqual(scattered.nodes.map((c) => c.node.id), ['t1', 't3', 't2', 't4', 't5'])
})

/* ═══════════════════════ ② 同阶段多卡片不重叠 / 换行 ═══════════════════════ */

test('r75 v4 ②（r82）：同角色列多卡片在任意宽度两两不重叠、不越列块；列内恒单列纵向', () => {
  // 单阶段（同一波次）5 张卡，开始时间重叠、计划顺序打乱 → 显示顺序 w1,w4,w2,w3,w0。
  const flow = flowOf([
    nodeOf('w0', { roleId: 'implementation', roleName: '实现', status: 'done', startAt: 50, endAt: 60 }),
    nodeOf('w1', { roleId: 'implementation', roleName: '实现', status: 'done', startAt: 10, endAt: 60 }),
    nodeOf('w2', { roleId: 'implementation', roleName: '实现', status: 'running', startAt: 40, endAt: 60 }),
    nodeOf('w3', { roleId: 'implementation', roleName: '实现', status: 'pending', startAt: 45, endAt: 60 }),
    nodeOf('w4', { roleId: 'implementation', roleName: '实现', status: 'done', startAt: 20, endAt: 60 }),
  ])
  const expectedOrder = ['w1', 'w4', 'w2', 'w3', 'w0']

  for (const W of [296, 320, 509, 510, 760, 1000]) {
    const layout = flowLayoutOf(flow, W)
    assert.equal(layout.stages.length, 1)
    assert.equal(layout.width, W)
    const stage = layout.stages[0]!
    assert.equal(stage.nodes.length, 5)
    assert.deepEqual(stage.nodes.map((c) => c.node.id), expectedOrder)
    assert.deepEqual(layout.nodes.map((c) => c.node.id), expectedOrder)

    for (const [k, card] of stage.nodes.entries()) {
      assert.equal(card.stageKey, stage.key)
      assert.equal(card.stageIndex, stage.index)
      assert.equal(card.row, Math.floor(k / stage.cols), `${W}px 第 ${k} 张卡应为 row-major 的第 ${Math.floor(k / stage.cols)} 行`)
      assert.equal(card.col, k % stage.cols)
      assert.ok(card.width >= 240, `${W}px 卡片宽 ${card.width} < 240（内容会被裁切）`)
      assert.ok(Number.isFinite(card.x) && Number.isFinite(card.y), `${W}px 出现非有限坐标`)
      assert.ok(card.x >= stage.x, `${W}px 卡片左缘越过阶段块`)
      assert.ok(
        card.x + card.width <= stage.x + stage.width + 1e-6,
        `${W}px 卡片右缘 ${card.x + card.width} 越过阶段块右缘 ${stage.x + stage.width}`,
      )
      assert.ok(
        card.y >= stage.y + 36 + 8 - 1e-6,
        `${W}px 卡片压到阶段头（card.y=${card.y}）`,
      )
      assert.ok(
        card.y + card.height <= stage.y + stage.height + 1e-6,
        `${W}px 卡片底缘越过阶段块底缘`,
      )
    }

    // 两两不重叠（矩形相交面积必须为 0）
    for (let i = 0; i < stage.nodes.length; i += 1) {
      for (let j = i + 1; j < stage.nodes.length; j += 1) {
        const a = stage.nodes[i]!
        const b = stage.nodes[j]!
        const overlap =
          a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
        assert.equal(
          overlap,
          false,
          `${W}px 卡片 ${a.node.id}(${a.x},${a.y},${a.width}x${a.height}) 与 ${b.node.id}(${b.x},${b.y},${b.width}x${b.height}) 重叠`,
        )
      }
    }
  }

  // 最小画布宽 240（W−24=216 → cardW=216，设计公式本身给出的值）：不崩、其它不变量仍成立。
  const tiny = flowLayoutOf(flow, 240)
  assert.equal(tiny.width, 240)
  assert.equal(tiny.stages[0]!.cols, 1)
  assert.equal(tiny.stages[0]!.nodes[0]!.width, 216)

  // 760 宽（r82）：仍恒单列纵向，cardW=736、5 行、y=56+84k、阶段高 16+5*84=436。
  const wide = flowLayoutOf(flow, 760)
  const st = wide.stages[0]!
  assert.equal(st.cols, 1)
  assert.equal(st.rows, 5)
  assert.equal(st.x, 12)
  assert.equal(st.width, 736)
  assert.equal(st.height, 436)
  assert.equal(wide.height, 12 + 436 + 12)
  const [a0, a1, a2, b0, b1] = st.nodes
  assert.equal(a0!.width, 736)
  assert.equal(a0!.row, 0)
  assert.equal(a0!.col, 0)
  assert.equal(a1!.row, 1)
  assert.equal(a1!.col, 0)
  assert.equal(a2!.row, 2)
  assert.equal(a2!.col, 0)
  assert.equal(a0!.y, 56)
  assert.equal(a1!.y, 140)
  assert.equal(a2!.y, 224)
  assert.equal(b0!.row, 3)
  assert.equal(b0!.col, 0)
  assert.equal(b1!.row, 4)
  assert.equal(b1!.col, 0)
  assert.equal(b0!.y, 308)
  assert.equal(b1!.y, 392)
  assert.equal(b0!.x, 12)
  assert.equal(b1!.x, 12)

  // 296 宽：单列 5 行；H=16+5*84=436（r82 卡高 56 + 行距 28）。
  const narrow = flowLayoutOf(flow, 296)
  assert.equal(narrow.stages[0]!.cols, 1)
  assert.equal(narrow.stages[0]!.rows, 5)
  assert.equal(narrow.stages[0]!.height, 436)
  assert.deepEqual(narrow.stages[0]!.nodes.map((c) => c.col), [0, 0, 0, 0, 0])
  assert.deepEqual(narrow.stages[0]!.nodes.map((c) => c.row), [0, 1, 2, 3, 4])
  assert.deepEqual(narrow.stages[0]!.nodes.map((c) => c.y), [56, 140, 224, 308, 392])

  // 渲染后的卡片 DOM 顺序 = row-major 展平顺序，style 使用同一套绝对坐标。
  const nodes = renderFlow(flow)
  const buttons = cardButtons(nodes)
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), expectedOrder)
})

/* ═══════════════════════ ③ 阶段间连线 / 箭头与层级 ═══════════════════════ */

test('r75 v4 ③（r82）：角色列间/列内连接线与箭头路径存在、双色 done/undone、层级 卡3 > 线2 > 头1 且 svg 不吃指针', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)

  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['t1->t2', 't2->t4'])
  assert.deepEqual(layout.stageLinks.map((l) => l.d), ['M 252 84 H 266 V 84 H 280', 'M 400 112 L 400 140'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [true, false])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromIndex, l.toIndex]), [[0, 1], [1, 1]])
  assert.deepEqual(layout.stageLinks.map((l) => l.kind), ['cross', 'same'])
  // t1→t2 跨角色列走列间走廊；t2→t4 同角色列上下相邻：竖线贴卡中线，起于上卡底、止于下卡顶。
  for (const [i, link] of layout.stageLinks.entries()) {
    const from = layout.nodes.find((c) => c.node.id === link.fromTask)!
    const to = layout.nodes.find((c) => c.node.id === link.toTask)!
    if (link.kind === 'same') {
      const m = link.d.match(/^M (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) L (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/)
      assert.ok(m, `同列连线 d 不符 M x y1 L x y2 格式：${link.d}`)
      assert.equal(Number(m![1]), from.x + from.width / 2, '竖线 x = 卡片水平中线')
      assert.equal(Number(m![3]), to.x + to.width / 2)
      assert.equal(Number(m![2]), from.y + FLOW_CARD_HEIGHT)
      assert.equal(Number(m![4]), to.y)
      assert.ok(Number(m![2]) < Number(m![4]), `第 ${i} 条同列连线 yStart 必须小于 yEnd`)
    } else {
      const m = link.d.match(/^M (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) H (\d+(?:\.\d+)?) V (\d+(?:\.\d+)?) H (\d+(?:\.\d+)?)$/)
      assert.ok(m, `跨列连线 d 不符 M x1 y1 H gx V y2 H x2 格式：${link.d}`)
      assert.equal(Number(m![1]), from.x + from.width, '跨列线起于源卡右缘中点')
      assert.equal(Number(m![2]), from.y + from.height / 2)
      assert.equal(Number(m![5]), to.x, '跨列线止于目标卡左缘中点')
      assert.equal(Number(m![4]), to.y + to.height / 2)
      assert.ok(Number(m![3]) > from.x + from.width && Number(m![3]) < to.x, '走廊 x 落在两角色列之间')
    }
  }

  const nodes = renderFlow(flow)
  const svg = byHook(nodes, 'data-flow-edges')[0]
  assert.ok(svg, '缺少阶段连接线层 [data-flow-edges]')
  assert.equal(svg!.type, 'svg')
  assert.equal(svg!.props.width, 800)
  assert.equal(svg!.props.height, 208)
  assert.equal(svg!.props.viewBox, '0 0 800 208')
  assert.equal(svg!.props['aria-hidden'], 'true')

  const arrows = byHook(nodes, 'data-flow-arrow')
  assert.deepEqual(arrows.map((a) => a.props['data-flow-arrow']).sort(), ['done', 'undone'], '必须有 done / undone 两枚箭头 marker')
  for (const arrow of arrows) {
    assert.equal(arrow.type, 'marker')
    assert.equal(arrow.props.viewBox, '0 0 8 8')
    assert.equal(String(arrow.props.refX), '8')
    assert.equal(String(arrow.props.refY), '4')
    assert.equal(String(arrow.props.markerWidth), '8')
    assert.equal(String(arrow.props.markerHeight), '8')
    const shapes = elementsOf(arrow.props.children as unknown)
    assert.ok(shapes.length >= 1, `${String(arrow.props['data-flow-arrow'])} 箭头 marker 缺少 path`)
    assert.equal(shapes[0]!.props.d, 'M 0 0 L 8 4 L 0 8 Z')
  }
  const doneArrow = arrows.find((a) => a.props['data-flow-arrow'] === 'done')!
  const undoneArrow = arrows.find((a) => a.props['data-flow-arrow'] === 'undone')!
  const doneId = String(doneArrow.props.id)
  const undoneId = String(undoneArrow.props.id)
  assert.ok(doneId.endsWith('-done') && undoneId.endsWith('-undone'), '两枚 marker id 必须区分 done/undone')
  assert.notEqual(doneId, undoneId)

  const paths = byHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, layout.stageLinks.length, '每个相邻阶段对必须恰有一条连接线 path')
  paths.forEach((p, i) => {
    const link = layout.stageLinks[i]!
    assert.equal(p.type, 'path')
    assert.equal(p.props['data-flow-stage-link'], link.key)
    assert.equal(p.props.d, link.d)
    assert.equal(p.props['data-upstream-done'], link.upstreamDone ? 'true' : 'false')
    assert.equal(
      p.props.markerEnd,
      `url(#${link.upstreamDone ? doneId : undoneId})`,
      `${link.key} 的箭头颜色必须跟随 upstreamDone`,
    )
  })
  // 任务级连线已彻底删除（依赖只进卡片 ↑N）
  assert.equal(byHook(nodes, 'data-flow-edge').length, 0, '不应再渲染任务级 data-flow-edge')
  assert.equal(byHook(nodes, 'data-from').length, 0)
})

test('r75 v4 ③b：CSS 层级可见——卡片 z3 > 连接线 z2 > 阶段头 z1，done 实线 success 色、undone 虚线 secondary 色', () => {
  const css = flowCss()
  const nodeZ = zIndexOf(cssRule(css, '[data-region="task-flow"] [data-flow-node]'))
  const edgesZ = zIndexOf(cssRule(css, '[data-region="task-flow"] [data-flow-edges]'))
  const headZ = zIndexOf(cssRule(css, '[data-region="task-flow"] [data-flow-stage-head]'))

  assert.equal(nodeZ, 3, '任务卡必须 z-index:3')
  assert.equal(edgesZ, 2, '阶段连接线 SVG 层必须 z-index:2')
  assert.equal(headZ, 1, '阶段头必须 z-index:1')
  assert.ok(nodeZ > edgesZ, '卡片层级必须高于连接线（线不能盖住卡）')
  assert.ok(edgesZ > headZ, '连接线层级必须高于阶段头（线不能压在头上）')
  // 连接线 path 自己不另设 z-index，整层由 [data-flow-edges] 控层。
  const linkRule = cssRule(css, '[data-region="task-flow"] [data-flow-stage-link]')
  assert.doesNotMatch(linkRule, /z-index/)
  assert.ok(edgesZ > headZ && edgesZ < nodeZ, '连接线 SVG 层必须夹在阶段头与卡片之间')
  // 阶段 wrapper 不建层叠上下文，保证子元素 z-index 在画布 stacking context 内可比。
  const stageRule = cssRule(css, '[data-region="task-flow"] [data-flow-stage]')
  assert.doesNotMatch(stageRule, /z-index/, '阶段 wrapper 不得加 z-index（否则层级比较失效）')
  assert.doesNotMatch(stageRule, /isolation|transform|opacity/, '阶段 wrapper 不得新建层叠上下文')

  const edgesRule = cssRule(css, '[data-region="task-flow"] [data-flow-edges]')
  assert.match(edgesRule, /position:\s*absolute/)
  assert.match(edgesRule, /inset:\s*0/)
  assert.match(edgesRule, /overflow:\s*visible/)
  assert.match(edgesRule, /pointer-events:\s*none/, '连接线 SVG 不得拦截卡片点击')
  assert.match(edgesRule, /z-index:\s*2/)

  assert.match(linkRule, /fill:\s*none/)
  assert.match(linkRule, /stroke-width:\s*2/)
  assert.match(linkRule, /stroke-dasharray:\s*6 4/, '未全部完成的连接线必须是虚线')
  assert.match(linkRule, /stroke:\s*var\(--dsw-alias-label-secondary/, 'undone 线用 label-secondary')
  const doneLinkRule = cssRule(css, '[data-region="task-flow"] [data-flow-stage-link][data-upstream-done="true"]')
  assert.match(doneLinkRule, /stroke:\s*var\(--dsw-alias-state-success-primary/, 'done 线用 success-primary')
  assert.match(doneLinkRule, /stroke-dasharray:\s*none/, 'done 线必须是实线')

  const doneArrowRule = cssRule(css, '[data-region="task-flow"] [data-flow-arrow="done"]')
  const undoneArrowRule = cssRule(css, '[data-region="task-flow"] [data-flow-arrow="undone"]')
  assert.match(doneArrowRule, /fill:\s*var\(--dsw-alias-state-success-primary/)
  assert.match(undoneArrowRule, /fill:\s*var\(--dsw-alias-label-secondary/)
  assert.match(doneArrowRule, /stroke:\s*none/)
  assert.match(undoneArrowRule, /stroke:\s*none/)
  assert.notEqual(doneArrowRule.replace(/\s+/g, ''), undoneArrowRule.replace(/\s+/g, ''))

  // 图例在文档流里（不是叠在画布上的绝对定位）。
  const legendRule = cssRule(css, '[data-region="task-flow"] [data-flow-legend]')
  assert.doesNotMatch(legendRule, /position:\s*absolute/, '图例必须回到文档流，不能覆盖卡片')
  assert.match(legendRule, /margin:\s*8px 0 0/)
})

/* ═══════════════════════ ④ 阶段头与卡片内容 ═══════════════════════ */

test('r75 v4 ④（r82）：角色列头含序号徽标/图标/角色名/×N；卡片含角色前缀+标题+时长+状态胶囊+↗（含 5 态来源）', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)
  const nodes = renderFlow(flow, { members: [memberOf()] })

  const heads = byHook(nodes, 'data-flow-stage-head')
  const badges = byHook(nodes, 'data-flow-stage-badge')
  const icons = byHook(nodes, 'data-flow-stage-icon')
  const names = byHook(nodes, 'data-flow-stage-name')
  const counts = byHook(nodes, 'data-flow-stage-count')
  assert.equal(heads.length, 3)
  assert.deepEqual(badges.map((b) => textOf(b.props.children)), ['01', '02', '03'])
  badges.forEach((b) => assert.equal(b.props['aria-hidden'], 'true'))
  assert.deepEqual(icons.map((i) => i.props['data-icon']), ['doc', 'code', 'check'])
  const expectedPaths = [
    'M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3',
    'M5.5 5L2.5 8l3 3 M10.5 5l3 3-3 3 M9 3.5L7 12.5',
    'M2.5 8.5l3 3 7-7',
  ]
  icons.forEach((icon, i) => {
    assert.equal(icon.type, 'svg')
    assert.equal(icon.props['aria-hidden'], 'true')
    assert.equal(icon.props.focusable, 'false')
    assert.equal(icon.props.viewBox, '0 0 16 16')
    assert.equal(icon.props.stroke, 'currentColor')
    const [path] = elementsOf(icon.props.children as unknown)
    assert.equal(path!.props.d, expectedPaths[i])
  })
  assert.deepEqual(names.map((n) => textOf(n.props.children)), ['需求', '开发', '测试'])
  names.forEach((n, i) => assert.equal(n.props.title, layout.stages[i]!.name))
  assert.equal(counts.length, 2, '×N 只在 count>1 的角色列渲染；单任务列不渲染数量徽标')
  assert.deepEqual(counts.map((c) => textOf(c.props.children)), ['×2', '×2'])
  counts.forEach((c) => assert.equal(c.props['aria-hidden'], 'true'))

  heads.forEach((head, i) => {
    const stage = layout.stages[i]!
    assert.equal(head.type, 'div')
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 3)
    const expectedLabel = `角色列 ${stage.displayIndex}：${stage.name}，共 ${stage.count} 个任务${stage.allDone ? '，全部完成' : ''}`
    assert.equal(head.props['aria-label'], expectedLabel)
    // 阶段头静态、不可聚焦、不可点
    assert.equal(head.props.tabIndex, undefined)
    assert.equal(head.props.onClick, undefined)
  })

  const buttons = cardButtons(nodes)
  assert.equal(buttons.length, layout.nodes.length)
  layout.nodes.forEach((card, i) => {
    const b = buttons[i]!
    const stage = layout.stages[card.stageIndex]!
    assert.equal(b.props['data-flow-node'], card.node.id)
    assert.equal(b.props.type, 'button')
    assert.equal(b.props['data-status'], card.node.status)
    assert.equal(b.props['data-tone'], card.cell.tone)
    assert.equal(b.props['data-flow-stage-index'], String(card.stageIndex))
    assert.equal(b.props['data-flow-row'], String(card.row))
    assert.equal(b.props['data-flow-col'], String(card.col))

    const style = styleOf(b)
    assert.equal(style.left, card.x - stage.x)
    assert.equal(style.top, card.y - stage.y)
    assert.equal(style.width, card.width)
    assert.equal(style.height, 56)

    // 卡片 title / aria-label 携带 id、标题、状态与上游摘要（不重复 id 列表）
    const titleText = String(b.props.title ?? '')
    assert.ok(titleText.includes(card.node.id), `${card.node.id} 的 title 缺任务 id`)
    assert.ok(titleText.includes(card.node.title), `${card.node.id} 的 title 缺任务标题`)
    const labelText = String(b.props['aria-label'] ?? '')
    assert.ok(labelText.includes(card.node.title), `${card.node.id} 的 aria-label 缺任务标题`)
    assert.ok(labelText.includes(card.node.roleName ?? ''), `${card.node.id} 的 aria-label 缺角色名`)
    assert.ok(labelText.includes(card.cell.statusText), `${card.node.id} 的 aria-label 缺状态`)
    const depTitleBits = [titleText, labelText]
    assert.ok(depTitleBits.every((t) => t.length > 0))

    const descendants = elementsOf(b.props.children as unknown)

    // 角色名可见：保留卡片标题行里的 [data-flow-node-role]，文本来自 flowRoleNameOf。
    const role = descendants.find((d) => d.props['data-flow-node-role'] !== undefined)
    assert.ok(role, `卡片 ${card.node.id} 缺少可见的角色名前缀 [data-flow-node-role]（r71 角色名保留）`)
    assert.equal(role!.type, 'span')
    assert.equal(textOf(role!.props.children), card.cell.roleText)
    assert.equal(role!.props.title, card.cell.roleText)
    assert.equal(card.cell.roleText, flowRoleNameOf(card.node))
    assert.ok(textOf(role!.props.children).length > 0, '角色名前缀不得为空')
    assert.equal(role!.props['aria-hidden'], undefined, '角色名不得对读屏隐藏（是卡片可见文本）')

    const sep = descendants.find((d) => d.props['data-flow-sep'] !== undefined)
    assert.ok(sep, `卡片 ${card.node.id} 缺少标题行分隔符`)
    assert.equal(textOf(sep!.props.children), ' · ')

    const taskTitle = descendants.find((d) => d.props['data-flow-node-title'] !== undefined)
    assert.ok(taskTitle, `卡片 ${card.node.id} 缺少任务标题节点`)
    assert.equal(taskTitle!.type, 'span')
    assert.equal(textOf(taskTitle!.props.children), card.cell.taskTitle)
    assert.equal(taskTitle!.props.title, card.node.title)

    // 标题行在 meta 行之前（两行结构，第三行旧角色行已删除）
    const titleLine = descendants.find((d) => d.props['data-flow-line'] === 'title')
    const metaLine = descendants.find((d) => d.props['data-flow-line'] === 'meta')
    const roleLine = descendants.find((d) => d.props['data-flow-line'] === 'role')
    assert.ok(titleLine, `卡片 ${card.node.id} 缺少 [data-flow-line="title"]`)
    assert.ok(metaLine, `卡片 ${card.node.id} 缺少 [data-flow-line="meta"]`)
    assert.equal(roleLine, undefined, '旧角色第三行 data-flow-line="role" 必须已删除')
    assert.ok(descendants.indexOf(titleLine!) < descendants.indexOf(metaLine!), 'title 行必须在 meta 行之前')
    assert.ok(descendants.indexOf(role!) > descendants.indexOf(titleLine!), '角色前缀必须在标题行内部')
    assert.ok(descendants.indexOf(role!) < descendants.indexOf(metaLine!), '角色前缀不得落回 meta 行')
    assert.ok(descendants.indexOf(sep!) > descendants.indexOf(role!), '分隔符必须在角色名之后')
    assert.ok(descendants.indexOf(taskTitle!) > descendants.indexOf(sep!), '标题必须在分隔符之后')
    assert.equal(descendants.find((d) => d.props['data-flow-line'] === 'title' && d.type === 'span')!.props['aria-hidden'], undefined)

    // 时长：文本/状态/title 全部来自 duration cell
    const duration = descendants.find((d) => d.props['data-cell'] === 'duration')
    assert.ok(duration, `卡片 ${card.node.id} 缺少时长`)
    assert.equal(textOf(duration!.props.children), card.cell.durationText)
    assert.equal(duration!.props['data-duration-state'], card.node.duration.state)
    assert.equal(duration!.props.title, durationTitleOf(card.node.duration))

    // 状态胶囊：图标 + 文案与 statusBadge 单一来源一致，tone 上色，title 补全文
    const capsule = descendants.find((d) => d.props['data-flow-status'] !== undefined)
    assert.ok(capsule, `卡片 ${card.node.id} 缺少状态胶囊`)
    const badge = statusBadge(card.node.status)
    assert.equal(card.cell.statusIcon, badge.icon)
    assert.equal(card.cell.statusText, badge.text)
    assert.equal(capsule!.props['data-tone'], card.cell.tone)
    assert.equal(capsule!.props.title, card.cell.statusText)
    const statusIcon = descendants.find((d) => d.props['data-flow-status-icon'] !== undefined)
    assert.ok(statusIcon, `卡片 ${card.node.id} 的状态胶囊缺少图标节点`)
    assert.equal(textOf(statusIcon!.props.children), badge.icon)
    assert.equal(statusIcon!.props['aria-hidden'], 'true')
    assert.equal(
      textOf(capsule!.props.children),
      card.cell.statusIcon + card.cell.statusText,
      '状态胶囊必须同时渲染图标与文字（不只靠颜色）',
    )

    // ↗ 图标：aria-hidden、文本 ↗
    const jump = descendants.find((d) => d.props['data-flow-node-jump'] !== undefined)
    assert.ok(jump, `卡片 ${card.node.id} 缺少 ↗ 跳转图标`)
    assert.equal(textOf(jump!.props.children), '↗')
    assert.equal(jump!.props['aria-hidden'], 'true')
  })

  // 具体状态取值：done ✓ 已通过 / running ● 运行中 / pending · 待派发（与共享文案表一致）
  const cellOf = (id: string) => layout.nodes.find((c) => c.node.id === id)!.cell
  assert.equal(cellOf('t2').statusIcon, '●')
  assert.equal(cellOf('t2').statusText, TASK_STATUS_LABELS.running)
  assert.equal(cellOf('t3').statusIcon, '✓')
  assert.equal(cellOf('t3').statusText, TASK_STATUS_LABELS.done)
  assert.equal(cellOf('t4').statusIcon, '·')
  assert.equal(cellOf('t4').statusText, TASK_STATUS_LABELS.pending)
  assert.equal(cellOf('t3').statusText, '已通过')
  assert.equal(cellOf('t2').statusText, '运行中')

  // 依赖只进 ↑N 徽标 + 卡片 title/aria 摘要（t2 ← t1 均完成；t4 ← t2 未完成）
  const buttonOf = (id: string) => buttons.find((b) => b.props['data-flow-node'] === id)!
  const t2 = buttonOf('t2')
  assert.ok(String(t2.props.title).includes('；上游 t1（均已完成）'), `t2 的 title 缺上游摘要：${String(t2.props.title)}`)
  assert.ok(String(t2.props['aria-label']).includes('上游 1 项，0 项未完成'))
  const t4 = buttonOf('t4')
  assert.ok(String(t4.props.title).includes('；上游 t2（1 项未完成）'), `t4 的 title 缺上游摘要：${String(t4.props.title)}`)
  assert.ok(String(t4.props['aria-label']).includes('上游 1 项，1 项未完成'))
  assert.equal(elementsOf(t4.props.children).filter((d) => d.props['data-cell'] === 'token').length, 0, 'token 不得再出现在卡片可见区')
  const dep = elementsOf(t4.props.children).find((d) => d.props['data-flow-dep'] !== undefined)
  assert.ok(dep, '有上游的卡片必须渲染 ↑N 依赖徽标')
  assert.equal(textOf(dep!.props.children), '↑1')
  assert.equal(dep!.props['data-pending'], '1')
  assert.equal(dep!.props['aria-hidden'], 'true')

  // ↗ 可见性：可跳成员才可见（CSS 只对 unavailable 隐藏，且仍占 16px 宽）；可跳卡带 memberId。
  assert.equal(byHook(nodes, 'data-flow-node').find((b) => b.props['data-flow-node'] === 't2')!.props['data-member-jump'], 'available')
  assert.equal(t2.props['data-member-id'], 'm-dev')
  assert.equal(t4.props['data-member-jump'], 'unavailable')
  const css = flowCss()
  const jumpRule = cssRule(css, '[data-region="task-flow"] [data-flow-node-jump]')
  assert.match(jumpRule, /width:\s*16px/)
  assert.match(jumpRule, /height:\s*18px/)
  assert.match(jumpRule, /text-align:\s*center/)
  const hideJumpRule = cssRule(
    css,
    '[data-region="task-flow"] [data-flow-node][data-member-jump="unavailable"] [data-flow-node-jump]',
  )
  assert.match(hideJumpRule, /visibility:\s*hidden/, '不可跳成员时只隐藏箭头，仍占位 16px')
  assert.doesNotMatch(jumpRule, /visibility:\s*hidden|display:\s*none/, '箭头基础规则不得隐藏可跳卡片的 ↗')

  // 标题截断 / 两行不换行 / 胶囊靠右限宽 —— 样式层保证
  const titleRule = cssRule(css, '[data-region="task-flow"] [data-flow-node-title]')
  assert.match(titleRule, /flex:\s*1 1 0/)
  assert.match(titleRule, /min-width:\s*0/)
  assert.match(titleRule, /overflow:\s*hidden/)
  assert.match(titleRule, /text-overflow:\s*ellipsis/, '任务标题必须单行省略而不是硬裁')
  assert.match(titleRule, /white-space:\s*nowrap/)
  const roleRule = cssRule(css, '[data-region="task-flow"] [data-flow-node-role]')
  assert.match(roleRule, /max-width:\s*45%/)
  assert.match(roleRule, /overflow:\s*hidden/)
  assert.match(roleRule, /text-overflow:\s*ellipsis/)
  assert.match(roleRule, /white-space:\s*nowrap/)
  assert.doesNotMatch(roleRule, /position:\s*absolute/, '角色名前缀不得退回旧第三行绝对定位')
  assert.doesNotMatch(roleRule, /display:\s*none|visibility:\s*hidden/, '角色名必须保留可见')
  const titleLineRule = cssRule(css, '[data-region="task-flow"] [data-flow-line="title"]')
  assert.match(titleLineRule, /display:\s*flex/)
  assert.match(titleLineRule, /white-space:\s*nowrap/)
  const metaRule = cssRule(css, '[data-region="task-flow"] [data-flow-line="meta"]')
  assert.match(metaRule, /gap:\s*6px/)
  assert.match(metaRule, /white-space:\s*nowrap/)
  const capsuleRule = cssRule(css, '[data-region="task-flow"] [data-flow-line="meta"] [data-flow-status]')
  assert.match(capsuleRule, /margin-left:\s*auto/)
  assert.match(capsuleRule, /max-width:\s*76px/)
  assert.match(capsuleRule, /gap:\s*2px/)
})

/* ═══════════════════════ ⑤ 空态 / 单阶段 / 全取消 / 无开始时间 ═══════════════════════ */

test('r75 v4 ⑤a（r82）：空态只渲染新文案、不渲染画布/图例/连接线；单角色列无连线无图例、aria 不带箭头说明', () => {
  // 空计划
  const emptyFlow = flowOf([])
  const emptyLayout = flowLayoutOf(emptyFlow, 296)
  assert.deepEqual(emptyLayout, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })

  const emptyNodes = renderFlow(emptyFlow)
  assert.equal(emptyNodes.length, 2, '空态只有 section 壳 + 一句话')
  const section = emptyNodes.find((n) => n.type === 'section' && n.props['data-region'] === 'task-flow')
  assert.ok(section, '空态仍保留 [data-region="task-flow"] 区域壳')
  assert.equal(section!.props['aria-label'], '角色流程')
  const empty = byHook(emptyNodes, 'data-flow-empty')
  assert.equal(empty.length, 1)
  assert.equal(empty[0]!.type, 'p')
  assert.equal(textOf(empty[0]!.props.children), '计划里还没有任务，落盘后这里会按角色列出任务')
  assert.equal(byHook(emptyNodes, 'data-flow-canvas').length, 0, '空态不得渲染画布')
  assert.equal(byHook(emptyNodes, 'data-flow-legend').length, 0, '空态不得渲染图例')
  assert.equal(byHook(emptyNodes, 'data-flow-edges').length, 0, '空态不得渲染连接线')
  assert.equal(cardButtons(emptyNodes).length, 0)

  // 单阶段（同角色 3 卡，状态混合：done / running / cancelled）
  const singleFlow = flowOf([
    nodeOf('s1', { roleId: 'dev', roleName: '开发', status: 'done', startAt: 10 }),
    nodeOf('s2', { roleId: 'dev', roleName: '开发', status: 'running', startAt: 10 }),
    nodeOf('s3', { roleId: 'dev', roleName: '开发', status: 'cancelled', startAt: 10 }),
  ])
  const singleLayout = flowLayoutOf(singleFlow, 296)
  assert.equal(singleLayout.stages.length, 1)
  assert.equal(singleLayout.stageLinks.length, 0, '单阶段没有相邻阶段对，不得有连接线')
  assert.equal(singleLayout.stages[0]!.allDone, false)
  assert.equal(singleLayout.stages[0]!.name, '开发')
  const singleNodes = renderFlow(singleFlow)
  assert.equal(byHook(singleNodes, 'data-flow-legend').length, 0, '单阶段（stageLinks=0）不得渲染图例')
  assert.equal(byHook(singleNodes, 'data-flow-stage-link').length, 0)
  const singleCanvas = byHook(singleNodes, 'data-flow-canvas')[0]!
  assert.equal(singleCanvas.props['aria-label'], '角色流程，共 1 个角色列、3 个任务，同一角色的任务在同一列按时间自上而下排列')
  assert.equal(singleCanvas.props.role, 'group')
  assert.equal(singleCanvas.props.tabIndex, -1)
  // 阶段头：×3 徽标仍在，aria 不追加「全部完成」
  const singleHead = byHook(singleNodes, 'data-flow-stage-head')[0]!
  assert.equal(singleHead.props['aria-label'], '角色列 01：开发，共 3 个任务')
  assert.equal(textOf(byHook(singleNodes, 'data-flow-stage-count')[0]!.props.children), '×3')
})

test('r75 v4 ⑤b：全取消阶段不算全部完成（连线 undone 虚线）、卡片仍可聚焦可读；多阶段图例在文档流', () => {
  const cancelledFlow = flowOf(
    [
      nodeOf('c1', { roleId: 'qa', roleName: '测试', status: 'cancelled', startAt: 0, endAt: 10 }),
      nodeOf('c2', { roleId: 'qa', roleName: '测试', status: 'cancelled', startAt: 0, endAt: 10 }),
      nodeOf('c3', { roleId: 'review', roleName: '评审', status: 'cancelled', startAt: 20, endAt: 30 }),
    ],
    // r81：依赖边 c1→c3 让「全取消上游 → 下一任务」仍有一条连线可断言 undone 虚线。
    [{ from: 'c1', to: 'c3', upstreamDone: false }],
  )
  const layout = flowLayoutOf(cancelledFlow, 296)
  assert.deepEqual(layout.stages.map((s) => s.allDone), [false, false], '全部取消不是全部完成')
  assert.deepEqual(layout.stages.map((s) => s.name), ['测试', '评审'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [false])
  assert.equal(layout.stageLinks.length, 1)

  const nodes = renderFlow(cancelledFlow)
  const path = byHook(nodes, 'data-flow-stage-link')[0]!
  assert.equal(path.props['data-upstream-done'], 'false')
  assert.match(String(path.props.markerEnd), /undone\)$/, '全取消阶段之后的连接线箭头必须用 undone 色')
  const cancelledBadge = statusBadge('cancelled')
  assert.equal(cancelledBadge.text, TASK_STATUS_LABELS.cancelled)
  assert.equal(cancelledBadge.text, '已取消')
  assert.equal(cancelledBadge.icon, '⊘')
  const buttons = cardButtons(nodes)
  assert.equal(buttons.length, 3)
  for (const b of buttons) {
    assert.equal(b.props['data-status'], 'cancelled')
    assert.equal(b.props['data-tone'], 'neutral')
    assert.equal(b.props.disabled, undefined, '取消的任务仍应可点开查看，不得 disabled')
    const descendants = elementsOf(b.props.children as unknown)
    const capsule = descendants.find((d) => d.props['data-flow-status'] !== undefined)!
    assert.equal(textOf(capsule.props.children), '⊘' + TASK_STATUS_LABELS.cancelled)
    assert.equal(textOf(capsule.props.children), '⊘已取消')
  }

  // 多阶段图例：出现、两段线型 + 新文案、在画布之后（文档流），不是绝对定位叠层。
  const multiNodes = renderFlow(demoFlow())
  const legend = byHook(multiNodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(legend[0]!.type, 'p')
  const legendText = textOf(legend[0]!.props.children)
  assert.ok(legendText.includes('实线 = 上游已完成'), '图例缺实线语义')
  assert.ok(legendText.includes('虚线 = 上游未完成'), '图例缺虚线语义')
  assert.ok(legendText.includes('同角色的任务在同一列 = 按时间自上而下'), '图例缺角色列纵向语义')
  assert.equal(legend[0]!.props.title, '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成')
  const legendLines = elementsOf(legend[0]!.props.children).filter((d) => d.props['data-legend-line'] !== undefined)
  assert.deepEqual(legendLines.map((d) => d.props['data-legend-line']), ['solid', 'dashed'])
  const canvasIndex = multiNodes.findIndex((n) => n.props['data-flow-canvas'] !== undefined)
  assert.ok(multiNodes.indexOf(legend[0]!) > canvasIndex, '图例必须渲染在画布之后（画布下方文档流）')
  const legendRule = cssRule(flowCss(), '[data-region="task-flow"] [data-flow-legend]')
  assert.doesNotMatch(legendRule, /position:\s*absolute|z-index/)
})

test('r75 v4 ⑤c：无开始时间退化——无时间全部排末尾且保持计划序、几何仍有限确定；渲染时长原文、无 NaN', () => {
  const flow = flowOf([
    nodeOf('n1', { roleId: 'dev', roleName: '开发', status: 'pending', title: '先计划' }),
    nodeOf('n2', { roleId: 'dev', roleName: '开发', status: 'pending', title: '后计划' }),
    nodeOf('n3', { roleId: 'dev', roleName: '开发', status: 'done', startAt: 500, endAt: 700, title: '晚开始' }),
    nodeOf('n4', { roleId: 'dev', roleName: '开发', status: 'done', startAt: 100, endAt: 600, title: '早开始' }),
    nodeOf('n5', { roleId: 'dev', roleName: '开发', status: 'pending', title: '最后计划' }),
  ])
  const layout = flowLayoutOf(flow, 296)
  // r81：同一角色落回同一条泳道；线内已计时按 startAt 升序在前，无时间保持计划序排后。
  assert.deepEqual(layout.stages.map((s) => s.key), ['lane:0:dev'])
  assert.deepEqual(layout.stages.map((s) => s.count), [5])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['n4', 'n3', 'n1', 'n2', 'n5'], '已计时按 startAt 升序在前；无时间保持计划序排后')
  assert.deepEqual(layout.nodes.map((c) => c.row), [0, 1, 2, 3, 4])
  assert.deepEqual(layout.nodes.map((c) => c.col), [0, 0, 0, 0, 0])
  assert.deepEqual(layout.nodes.map((c) => c.y), [56, 140, 224, 308, 392])
  assert.equal(layout.height, 460)
  assert.equal(layout.stages[0]!.allDone, false)
  for (const card of layout.nodes) {
    assert.ok(Number.isFinite(card.x) && Number.isFinite(card.y) && card.width === 272 && card.height === 56)
  }

  // 全无 startAt：保持计划序 a,b,c（不重排、不崩溃、高度按 3 行算）
  const allNoTime = flowOf([
    nodeOf('a', { roleId: 'dev', roleName: '开发', status: 'pending', title: '甲' }),
    nodeOf('b', { roleId: 'dev', roleName: '开发', status: 'pending', title: '乙' }),
    nodeOf('c', { roleId: 'dev', roleName: '开发', status: 'pending', title: '丙' }),
  ])
  const noTimeLayout = flowLayoutOf(allNoTime, 296)
  assert.deepEqual(noTimeLayout.nodes.map((c) => c.node.id), ['a', 'b', 'c'])
  assert.equal(noTimeLayout.stages[0]!.rows, 3)
  assert.equal(noTimeLayout.stages[0]!.height, 36 + 8 + 3 * 56 + 2 * 28)
  assert.ok(!JSON.stringify(noTimeLayout).includes('NaN'), '无时间退化不得产生 NaN')
  assert.ok(!JSON.stringify(noTimeLayout).includes('undefined'), '无时间退化不得漏出 undefined 字段')

  // 渲染：不崩溃；无时间卡片的时长仍是「未开始」原文，状态胶囊正常，且卡片可按默认顺序 Tab。
  const nodes = renderFlow(flow)
  const buttons = cardButtons(nodes)
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), ['n4', 'n3', 'n1', 'n2', 'n5'])
  const firstPending = elementsOf(buttons[2]!.props.children as unknown)
  const titleSpan = firstPending.find((d) => d.props['data-flow-node-title'] !== undefined)!
  assert.equal(textOf(titleSpan.props.children), '先计划')
  const duration = firstPending.find((d) => d.props['data-cell'] === 'duration')!
  assert.equal(textOf(duration.props.children), '未开始')
  assert.equal(duration.props['data-duration-state'], 'not-started')
  const status = firstPending.find((d) => d.props['data-flow-status'] !== undefined)!
  assert.equal(textOf(status.props.children), '·' + TASK_STATUS_LABELS.pending)
})

/* ═══════════════════════ ⑥ 键盘可达 ═══════════════════════ */

test('r75 v4 ⑥：键盘可达——卡片是原生 button type=button（非 disabled、无 tabIndex=-1），Tab 顺序=阶段→row-major 展平，focus-visible 2px', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)
  const nodes = renderFlow(flow, { members: [memberOf()] })
  const buttons = cardButtons(nodes)

  // DOM / Tab 顺序 = 阶段顺序 → 阶段内 row-major（布局展平顺序）。
  const flattened = layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id))
  assert.deepEqual(layout.nodes.map((c) => c.node.id), flattened)
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), flattened)
  assert.equal(buttons.length, 5)

  for (const b of buttons) {
    assert.equal(b.type, 'button', '卡片必须是原生 button（Enter/Space 原生触发 click）')
    assert.equal(b.props.type, 'button', '必须显式 type="button"，避免在表单里变成 submit')
    assert.equal(b.props.disabled, undefined, '卡片不得有禁用态')
    assert.equal(b.props['aria-disabled'], undefined)
    assert.equal(b.props.tabIndex, undefined, '不得把卡片 tabIndex 设为 -1 而跳出 Tab 序')
    assert.equal(typeof b.props.onClick, 'function', '每张卡片必须有可触发的 onClick')
  }

  // 可交互的 button 只有任务卡；阶段头 / 徽标 / 图标 / ↗ / 连线都不是独立 Tab 停靠点。
  const allButtons = nodes.filter((n) => n.type === 'button')
  assert.equal(allButtons.length, buttons.length, '除卡片外不得再渲染其它 button')
  for (const head of byHook(nodes, 'data-flow-stage-head')) {
    assert.equal(head.type, 'div', '阶段头必须是非按钮 div（不可点、不参与 Tab）')
    assert.equal(head.props.tabIndex, undefined)
    assert.equal(head.props.onClick, undefined)
  }
  for (const svg of nodes.filter((n) => n.type === 'svg')) {
    assert.equal(svg.props.tabIndex, undefined)
    assert.equal(svg.props.onClick, undefined)
  }
  for (const icon of byHook(nodes, 'data-flow-node-jump')) {
    assert.equal(icon.props.tabIndex, undefined)
    assert.equal(icon.props.onClick, undefined)
  }
  for (const icon of byHook(nodes, 'data-flow-stage-icon')) {
    assert.equal(icon.props.focusable, 'false')
  }

  // 画布：tabIndex=-1 仅用于程序化焦点恢复，role=group + aria-label 说明整体内容。
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(canvas.props.role, 'group')
  assert.equal(
    canvas.props['aria-label'],
    '角色流程，共 3 个角色列、5 个任务，同一角色的任务在同一列按时间自上而下排列；实线箭头表示上游已完成，虚线表示上游未完成；并排的多个角色列相互独立',
  )
  assert.equal(
    byHook(nodes, 'data-flow-legend')[0]!.props.title,
    '同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成',
  )

  // 键盘焦点样式存在：卡片 2px business-primary 描边 + offset 1px；画布 2px 描边且内缩。
  const css = flowCss()
  const cardFocus = cssRule(css, '[data-region="task-flow"] [data-flow-node]:focus-visible')
  assert.match(cardFocus, /outline:\s*2px solid var\(--dsw-alias-state-business-primary/)
  assert.match(cardFocus, /outline-offset:\s*1px/)
  const canvasFocus = cssRule(css, '[data-region="task-flow"] [data-flow-canvas]:focus-visible')
  assert.match(canvasFocus, /outline:\s*2px solid var\(--dsw-alias-state-business-primary/)
  assert.match(canvasFocus, /outline-offset:\s*-2px/)

  // 图标/序号/×N 装饰对读屏隐藏；状态图标 aria-hidden，文案仍可读。
  for (const b of buttons) {
    const descendants = elementsOf(b.props.children as unknown)
    const status = descendants.find((d) => d.props['data-flow-status'] !== undefined)!
    assert.equal(status.props['aria-hidden'], undefined, '状态胶囊（文字）不能被 aria-hidden 隐藏')
  }
})

test('r75 v4 附：三个挂载面仍只传既有 props（无 width 自量），调用方未越界改契约', () => {
  for (const rel of [
    'src/client/tabs/HistoryTab.tsx',
    'src/client/tabs/TasksTab.tsx',
    'src/client/LibraryPage.tsx',
  ]) {
    const source = readFileSync(join(ROOT, rel), 'utf8')
    const tags = source.match(/<FlowCanvas[\s\S]*?\/>/g) ?? []
    assert.ok(tags.length >= 1, `${rel} 应挂载 FlowCanvas`)
    for (const tag of tags) {
      assert.match(tag, /flow=\{/)
      assert.match(tag, /onSelectTask=\{/)
      assert.ok(!/\bwidth=\{/.test(tag), `${rel} 不应自己量宽传给 FlowCanvas`)
      assert.ok(!/\bheight=\{/.test(tag), `${rel} 不应自己算高传给 FlowCanvas`)
    }
  }
})
