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
 * 三套层级样本（r84）：prd-writing[t1 done, t3 done] 层0 → dev[t2 running, t4 pending] 层1 → testing[t5 done] 层2。
 * 296 宽：容器宽 272、卡宽 254；层 y=12/240/468，H=200/200/132；容器 y=38/266/494。
 * 连线：prd 容器→dev 容器（3 条依赖归并、done 实线）与 dev→testing（undone 虚线）。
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
      { from: 't3', to: 't2', upstreamDone: true },
      { from: 't1', to: 't4', upstreamDone: true },
      { from: 't2', to: 't5', upstreamDone: false },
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

/* ═══════════════════════ ① 层级自上而下 ═══════════════════════ */

test('r75→r84 v4 ①：依赖层级自上而下排布，层行互不重叠，DOM 顺序 = 视觉 top 顺序', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)
  assert.equal(layout.levels.length, 3, '三跳链 → 三层')
  assert.deepEqual(layout.levels.map((l) => l.level), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => [s.level, s.col, s.roleKey]), [
    [0, 0, 'prd-writing'],
    [1, 0, 'dev'],
    [2, 0, 'testing'],
  ])
  const nodes = renderFlow(flow)
  const tiers = byHook(nodes, 'data-flow-tier')
  assert.equal(tiers.length, 3)
  assert.deepEqual(tiers.map((t) => t.props['data-flow-level']), ['0', '1', '2'])
  for (let i = 0; i < tiers.length; i += 1) {
    const style = styleOf(tiers[i]!)
    assert.equal(tiers[i]!.props['data-flow-tier'], layout.levels[i]!.key)
    assert.equal(style.left, 0)
    assert.equal(style.top, layout.levels[i]!.y)
    assert.equal(style.width, layout.width)
    assert.equal(style.height, layout.levels[i]!.height)
    if (i > 0) {
      const prev = styleOf(tiers[i - 1]!)
      assert.ok((style.top as number) >= (prev.top as number) + (prev.height as number), '层行不重叠')
    }
  }
  // 容器内联坐标相对本层；绝对 y = 层 y + 容器相对 y。
  const stages = byHook(nodes, 'data-flow-stage')
  assert.deepEqual(stages.map((s) => s.props['data-flow-stage']), layout.stages.map((s) => s.key))
  let prevAbsY = Number.NEGATIVE_INFINITY
  for (let i = 0; i < stages.length; i += 1) {
    const st = layout.stages[i]!
    const style = styleOf(stages[i]!)
    const level = layout.levels.find((l) => l.level === st.level)!
    assert.equal(style.left, st.x)
    assert.equal(style.top, st.y - level.y)
    assert.equal(style.width, st.width)
    assert.equal(style.height, st.height)
    assert.equal(stages[i]!.props['data-flow-level'], String(st.level))
    assert.equal(stages[i]!.props['data-flow-container-col'], String(st.col))
    const absY = st.y
    assert.ok(absY > prevAbsY, 'DOM 顺序 = 视觉 top 顺序')
    prevAbsY = absY
  }
  // 层头与容器头在 DOM 中按层序出现。
  assert.deepEqual(byHook(nodes, 'data-flow-tier-head').map((t) => textOf(t)), ['第 1 层', '第 2 层', '第 3 层'])
  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(
    heads.map((h) => h.props['aria-label']),
    [
      '第 1 层角色容器：需求，共 2 个任务，全部完成',
      '第 2 层角色容器：开发，共 2 个任务',
      '第 3 层角色容器：测试，共 1 个任务，全部完成',
    ],
  )
})

/* ═══════════════════════ ② 容器网格几何 ═══════════════════════ */

test('r75→r84 v4 ②：容器内卡片在任意宽度两两不重叠、不越容器；宽容器两列网格、层级不随宽度变化', () => {
  const flow = demoFlow()
  const nodes = renderFlow(flow)
  const buttons = cardButtons(nodes)
  const rendered = flowLayoutOf(flow, 296)
  assert.equal(buttons.length, rendered.nodes.length)
  const byId = new Map(buttons.map((b) => [b.props['data-flow-node'] as string, b]))
  // 渲染树（shim 无真实量宽 → FLOW_DEFAULT_WIDTH=296）：坐标必须与 296 布局一致。
  for (const card of rendered.nodes) {
    const st = rendered.stages[card.stageIndex]!
    const style = styleOf(byId.get(card.node.id)!)
    assert.equal(style.left, card.x - st.x)
    assert.equal(style.top, card.y - st.y)
    assert.equal(style.width, card.width)
    assert.equal(style.height, card.height)
  }
  for (const W of [240, 296, 420, 510, 760, 1000]) {
    const layout = flowLayoutOf(flow, W)
    assert.deepEqual(layout.stages.map((s) => s.roleKey), ['prd-writing', 'dev', 'testing'], `W=${W} 层级归属不随宽度变化`)
    for (const card of layout.nodes) {
      const st = layout.stages[card.stageIndex]!
      assert.ok(card.x - st.x >= 9, '卡片不越容器左内边距')
      assert.ok(card.x - st.x + card.width <= st.width - 9 + 0.02, `W=${W} ${card.node.id} 不越右缘`)
      assert.ok(card.y - st.y >= 41, '卡片不越容器头')
      assert.ok(card.y - st.y + card.height <= st.height - 8 + 0.02, `W=${W} ${card.node.id} 不越底缘`)
    }
    // 同一容器内两两不重叠（绝对坐标）。
    for (const stage of layout.stages) {
      for (let i = 0; i < stage.nodes.length; i += 1) {
        for (let j = i + 1; j < stage.nodes.length; j += 1) {
          const a = stage.nodes[i]!
          const b = stage.nodes[j]!
          const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
          assert.equal(overlap, false, `W=${W} ${a.node.id} 与 ${b.node.id} 重叠`)
        }
      }
    }
  }
  const at296 = flowLayoutOf(flow, 296)
  assert.deepEqual(at296.stages.map((s) => [s.cols, s.rows]), [[1, 2], [1, 2], [1, 1]])
  const at760 = flowLayoutOf(flow, 760)
  assert.deepEqual(at760.stages.map((s) => [s.cols, s.rows]), [[2, 1], [2, 1], [1, 1]], '760 宽：2 卡容器两列并排')
  assert.deepEqual(at760.stages[1]!.nodes.map((c) => [c.row, c.col]), [[0, 0], [0, 1]])
})

/* ═══════════════════════ ③ 容器级连线 ═══════════════════════ */

test('r75→r84 v4 ③：容器级连线与箭头路径存在、d 来自布局、done 实线/undone 虚线双色、层级 卡3>线2>头1 且 svg 不吃指针', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 296)
  assert.equal(layout.stageLinks.length, 2, 'prd→dev（三条依赖归并）与 dev→testing')
  const nodes = renderFlow(flow)
  const edges = byHook(nodes, 'data-flow-edges')
  assert.equal(edges.length, 1)
  assert.equal(String(edges[0]!.props['aria-hidden']), 'true')
  const paths = byHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, layout.stageLinks.length)
  for (let i = 0; i < paths.length; i += 1) {
    const link = layout.stageLinks[i]!
    const path = paths[i]!
    assert.equal(path.type, 'path')
    assert.equal(path.props['data-flow-stage-link'], link.key)
    assert.equal(path.props.d, link.d)
    assert.equal(path.props['data-flow-link-kind'], link.kind)
    assert.equal(path.props['data-flow-link-from-stage'], link.fromStage)
    assert.equal(path.props['data-flow-link-to-stage'], link.toStage)
    assert.equal(path.props['data-flow-link-from-level'], String(link.fromLevel))
    assert.equal(path.props['data-flow-link-to-level'], String(link.toLevel))
    assert.equal(path.props['data-flow-link-from'], link.fromTask)
    assert.equal(path.props['data-flow-link-to'], link.toTask)
    assert.equal(path.props['data-upstream-done'], link.upstreamDone ? 'true' : 'false')
    assert.equal(path.props.markerEnd, `url(#auto-team-flow-arrow-r75v4-${link.upstreamDone ? 'done' : 'undone'})`)
  }
  // 固定样本的路径值（straight 垂直、从容器底到下一容器顶）。
  assert.equal(paths[0]!.props.d, 'M 148 252 L 148 306')
  assert.equal(paths[1]!.props.d, 'M 148 520 L 148 574')
  assert.equal(paths[0]!.props['data-upstream-done'], 'true')
  assert.equal(paths[1]!.props['data-upstream-done'], 'false')
  assert.deepEqual(byHook(nodes, 'data-flow-arrow').map((m) => m.props['data-flow-arrow']), ['done', 'undone'])

  const css = flowCss()
  assert.equal(zIndexOf(cssRule(css, '[data-flow-node]')), 3, '卡片 z3')
  assert.equal(zIndexOf(cssRule(css, '[data-flow-edges]')), 2, '连线层 z2')
  assert.equal(zIndexOf(cssRule(css, '[data-flow-stage-head]')), 1, '容器头 z1')
  assert.equal(zIndexOf(cssRule(css, '[data-flow-tier-head]')), 4, '层头 z4 不被连线盖住')
  assert.match(cssRule(css, '[data-flow-edges]'), /pointer-events:\s*none/, 'svg 不吃指针')
  assert.match(css, /\[data-flow-edges\]\s*\{[^}]*inset:\s*0/, '连线层铺满画布')
})

test('r75→r84 v4 ③b：CSS 线型双色——done 实线 success 色、undone 虚线 secondary 色、两枚 marker 不描边', () => {
  const css = flowCss()
  const base = cssRule(css, '[data-flow-stage-link]')
  assert.match(base, /stroke:\s*var\(--dsw-alias-label-secondary, currentColor\)/)
  assert.match(base, /stroke-dasharray:\s*6 4/)
  assert.match(base, /stroke-width:\s*2/)
  assert.match(base, /fill:\s*none/)
  const done = cssRule(css, '[data-flow-stage-link][data-upstream-done="true"]')
  assert.match(done, /stroke:\s*var\(--dsw-alias-state-success-primary, currentColor\)/)
  assert.match(done, /stroke-dasharray:\s*none/)
  const arrowDone = cssRule(css, '[data-flow-arrow="done"]')
  assert.match(arrowDone, /fill:\s*var\(--dsw-alias-state-success-primary, currentColor\)/)
  assert.match(arrowDone, /stroke:\s*none/)
  const arrowUndone = cssRule(css, '[data-flow-arrow="undone"]')
  assert.match(arrowUndone, /fill:\s*var\(--dsw-alias-label-secondary, currentColor\)/)
  assert.match(arrowUndone, /stroke:\s*none/)
})

/* ═══════════════════════ ④ 容器头与卡片 ═══════════════════════ */

test('r75→r84 v4 ④：层头/容器头含层号、图标、角色名、×N；卡片含角色前缀+标题+时长+状态胶囊+↗（5 态同源）', () => {
  const nodes = renderFlow(demoFlow())
  const tierHeads = byHook(nodes, 'data-flow-tier-head')
  assert.equal(tierHeads.length, 3)
  for (const head of tierHeads) {
    assert.equal(head.type, 'div')
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 3)
  }
  assert.equal(tierHeads[1]!.props['aria-label'], '第 2 层：1 个角色容器，2 个任务')

  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.equal(heads.length, 3)
  for (const head of heads) {
    assert.equal(head.type, 'div')
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props['aria-level'], 4)
  }
  assert.equal(heads[0]!.props['aria-label'], '第 1 层角色容器：需求，共 2 个任务，全部完成')
  assert.deepEqual(byHook(nodes, 'data-flow-stage-name').map((n) => textOf(n)), ['需求', '开发', '测试'])
  assert.deepEqual(byHook(nodes, 'data-flow-stage-name').map((n) => n.props.title), ['需求', '开发', '测试'])
  const icons = byHook(nodes, 'data-flow-stage-icon')
  assert.deepEqual(icons.map((i) => i.props['data-icon']), ['doc', 'code', 'check'])
  assert.deepEqual(byHook(nodes, 'data-flow-stage-count').map((c) => textOf(c)), ['×2', '×2'], '仅 count>1 显示 ×N')

  const buttons = cardButtons(nodes)
  assert.equal(buttons.length, 5)
  const layout = flowLayoutOf(demoFlow(), 296)
  for (const card of layout.nodes) {
    const button = buttons.find((b) => b.props['data-flow-node'] === card.node.id)!
    assert.ok(button, `卡片 ${card.node.id} 存在`)
    assert.equal(button.props['data-status'], card.node.status)
    assert.equal(button.props['data-tone'], card.cell.tone)
    assert.equal(button.props['data-flow-stage-index'], String(card.stageIndex))
    const roleNode = elementsOf(button).find((n) => n.props['data-flow-node-role'] !== undefined)!
    assert.equal(textOf(roleNode), flowRoleNameOf(card.node), '角色名可见')
    assert.equal(roleNode.props.title, flowRoleNameOf(card.node))
    const titleNode = elementsOf(button).find((n) => n.props['data-flow-node-title'] !== undefined)!
    assert.equal(titleNode.props.title, card.node.title, '标题单行截断但 title 给全文')
    assert.equal(button.props.title !== undefined, true)
    const text = textOf(button)
    assert.ok(text.includes(card.cell.durationText), `${card.node.id} 时长原文`)
    assert.ok(text.includes(card.cell.statusText), `${card.node.id} 状态胶囊文案`)
    const jump = elementsOf(button).find((n) => n.props['data-flow-node-jump'] !== undefined)!
    assert.equal(textOf(jump), '↗')
    const statusNode = elementsOf(button).find((n) => n.props['data-flow-status'] !== undefined)!
    assert.equal(statusNode.props['data-tone'], card.cell.tone)
  }
  // t2 有 2 个上游（t1、t3）→ ↑2；t1/t3 无上游不渲染 dep。
  const t2 = buttons.find((b) => b.props['data-flow-node'] === 't2')!
  const dep = elementsOf(t2).find((n) => n.props['data-flow-dep'] !== undefined)!
  assert.equal(textOf(dep), '↑2')
  assert.equal(dep.props['data-pending'], '0')
  assert.equal(elementsOf(buttons.find((b) => b.props['data-flow-node'] === 't1')!).some((n) => n.props['data-flow-dep'] !== undefined), false)

  // 5 态来源单一：data-tone / 文案 / 图标全部取 statusBadge。
  for (const status of ['done', 'running', 'pending', 'cancelled', 'skipped'] as const) {
    const one = renderFlow(flowOf([nodeOf(`s-${status}`, { roleId: 'dev', roleName: '开发', status })]))
    const btn = cardButtons(one)[0]!
    const badge = statusBadge(status)
    assert.equal(btn.props['data-tone'], badge.tone, `${status} tone`)
    assert.ok(textOf(btn).includes(badge.text), `${status} 文案`)
    assert.ok(textOf(btn).includes(badge.icon), `${status} 图标`)
    assert.equal(btn.props['data-status'], status)
  }
})

/* ═══════════════════════ ⑤ 空态/退化 ═══════════════════════ */

test('r75→r84 v4 ⑤a：空态只渲染新文案、不渲染画布/图例/连接线；单层单容器无连线无图例、aria 不带箭头与平移说明', () => {
  const empty = renderFlow(flowOf([]))
  const empties = byHook(empty, 'data-flow-empty')
  assert.equal(empties.length, 1)
  assert.equal(textOf(empties[0]), '计划里还没有任务，落盘后这里会按依赖层级列出任务')
  // r84 空态仍有一个带 data-flow-canvas 的只读容器（role=group，aria=暂无任务），其内只有 p[data-flow-empty]。
  const emptyCanvas = byHook(empty, 'data-flow-canvas')
  assert.equal(emptyCanvas.length, 1)
  assert.equal(emptyCanvas[0]!.props['aria-label'], '依赖流程图，暂无任务')
  assert.equal(emptyCanvas[0]!.props.tabIndex, -1)
  assert.equal(byHook(empty, 'data-flow-legend').length, 0)
  assert.equal(byHook(empty, 'data-flow-edges').length, 0)
  assert.equal(byHook(empty, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(empty, 'data-flow-toolbar').length, 0)
  assert.equal(byHook(empty, 'data-flow-tier').length, 0)

  const single = flowOf([
    nodeOf('a', { roleId: 'dev', roleName: '开发', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', roleName: '开发', startAt: 10, endAt: 20 }),
  ])
  const nodes = renderFlow(single)
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(
    canvas.props['aria-label'],
    '依赖流程图，共 1 层（依赖层级）、1 个角色容器、2 个任务；每层自上而下，同一层内角色容器从左到右',
  )
  assert.equal(canvas.props.role, 'group')
  assert.equal(canvas.props.tabIndex, -1, '单容器不溢出 → 不可平移、不进 Tab 序')
  assert.equal(byHook(nodes, 'data-flow-legend').length, 0, '无层差/无多容器/无连线 → 无图例')
  assert.equal(byHook(nodes, 'data-flow-stage-link').length, 0)
  assert.equal(byHook(nodes, 'data-flow-tier').length, 1)
  assert.equal(byHook(nodes, 'data-flow-toolbar').length, 0)
})

test('r75→r84 v4 ⑤b：全取消/含取消容器不算全部完成（连线 undone 虚线）、卡片仍可聚焦可读；多层级图例在文档流', () => {
  const flow = flowOf(
    [
      nodeOf('a', { roleId: 'dev', roleName: '开发', status: 'done', startAt: 0, endAt: 10 }),
      nodeOf('b', { roleId: 'qa', roleName: '测试', status: 'cancelled', startAt: 0, endAt: 10 }),
      nodeOf('c', { roleId: 'pm', roleName: '产品', status: 'pending', startAt: 20, endAt: 30 }),
    ],
    [
      { from: 'a', to: 'c', upstreamDone: false },
      { from: 'b', to: 'c', upstreamDone: false },
    ],
  )
  const layout = flowLayoutOf(flow, 600)
  assert.deepEqual(layout.stages.map((s) => [s.roleKey, s.allDone]), [
    ['dev', true],
    ['qa', false],
    ['pm', false],
  ])
  const nodes = renderFlow(flow)
  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.equal(heads[1]!.props['aria-label'], '第 1 层角色容器：测试，共 1 个任务', 'cancelled 容器不写全部完成')
  assert.equal(heads[2]!.props['aria-label'], '第 2 层角色容器：产品，共 1 个任务')
  const paths = byHook(nodes, 'data-flow-stage-link')
  assert.equal(paths.length, 2)
  for (const path of paths) {
    assert.equal(path.props['data-upstream-done'], 'false')
    assert.match(String(path.props.markerEnd), /-undone\)$/)
  }
  const buttons = cardButtons(nodes)
  assert.equal(buttons.length, 3)
  for (const b of buttons) {
    assert.equal(b.type, 'button')
    assert.equal(b.props.type, 'button')
    assert.ok(!b.props.disabled, '卡片不被禁用：仍可聚焦可读')
    assert.notEqual(b.props.tabIndex, -1)
    assert.ok(typeof b.props.title === 'string' && b.props.title.length > 0)
    assert.ok(typeof b.props['aria-label'] === 'string' && (b.props['aria-label'] as string).length > 0)
  }
  // 图例：层级差 + 多容器 + 连线三段齐；位于画布之后的文档流（CSS 不是绝对定位）。
  const legends = byHook(nodes, 'data-flow-legend')
  assert.equal(legends.length, 1)
  const legend = legends[0]!
  assert.equal(textOf(legend).includes('自上而下 = 依赖层级'), true)
  assert.equal(textOf(legend).includes('同层同一角色的任务 = 一个角色容器'), true)
  assert.equal(textOf(legend).includes('实线 = 上游已完成'), true)
  assert.equal(textOf(legend).includes('虚线 = 上游未完成'), true)
  assert.equal(legend.props['data-legend-line'], undefined)
  const legendLines = elementsOf(legend).map((n) => n.props['data-legend-line']).filter(Boolean)
  assert.deepEqual(legendLines, ['solid', 'dashed'])
  const legendCss = cssRule(flowCss(), '[data-region="task-flow"] [data-flow-legend]')
  assert.match(legendCss, /display:\s*flex/)
  assert.equal(/position:\s*absolute/.test(legendCss), false, '图例在文档流')
  // 图例在画布之后（section 子节点顺序）。
  const section = byHook(nodes, 'data-region')
  assert.equal(section.length, 1)
  const topChildren = elementsOf(section[0]!.props.children).map((n) => n.props)
  const legendIndex = topChildren.findIndex((p) => p['data-flow-legend'] !== undefined)
  const canvasIndex = topChildren.findIndex((p) => p['data-flow-canvas'] !== undefined)
  assert.ok(legendIndex > canvasIndex && canvasIndex >= 0, '图例渲染在画布之后')
})

test('r75→r84 v4 ⑤c：无开始时间退化——保持计划序与确定性，几何有限、d 无 NaN；时长原文直出', () => {
  const flow = flowOf(
    [
      nodeOf('p1', { roleId: 'dev', roleName: '开发', status: 'done', title: '甲' }),
      nodeOf('p2', { roleId: 'dev', roleName: '开发', status: 'pending', title: '乙' }),
      nodeOf('p3', { roleId: 'qa', roleName: '测试', status: 'pending' }),
      nodeOf('p4', { roleId: 'dev', roleName: '开发', status: 'done' }),
      nodeOf('p5', { roleId: 'qa', roleName: '测试', status: 'cancelled' }),
    ],
    [
      { from: 'p1', to: 'p4', upstreamDone: true },
      { from: 'p2', to: 'p4', upstreamDone: false },
    ],
  )
  const a = flowLayoutOf(flow, 360)
  const b = flowLayoutOf(flow, 360)
  assert.deepEqual(a, b, '确定性')
  assert.equal(a.levels.length, 2)
  assert.deepEqual(a.stages.map((s) => [s.level, s.col, s.roleKey]), [
    [0, 0, 'dev'],
    [0, 1, 'qa'],
    [1, 0, 'dev'],
  ])
  assert.deepEqual(a.stages[0]!.nodes.map((c) => c.node.id).slice(0, 2), ['p1', 'p2'], '无时间按计划序')
  const nodes = renderFlow(flow)
  const buttons = cardButtons(nodes)
  assert.deepEqual(buttons.map((x) => x.props['data-flow-node']), a.nodes.map((c) => c.node.id))
  for (const btn of buttons) {
    const st = styleOf(btn)
    for (const key of ['left', 'top', 'width', 'height']) {
      assert.equal(Number.isFinite(st[key]), true, `${String(btn.props['data-flow-node'])} ${key} 有限`)
    }
    const dur = elementsOf(btn).find((n) => n.props['data-cell'] === 'duration')!
    assert.equal(dur.props['data-duration-state'], 'not-started')
    assert.equal(textOf(dur), '未开始')
  }
  for (const path of byHook(nodes, 'data-flow-stage-link')) {
    const d = String(path.props.d)
    assert.equal(d.includes('NaN'), false, `路径无 NaN：${d}`)
    assert.equal(d.includes('undefined'), false)
  }
  assert.equal(JSON.stringify(a).includes('NaN'), false)
})

/* ═══════════════════════ ⑥ 键盘可达 ═══════════════════════ */

test('r75→r84 v4 ⑥：键盘可达——卡片原生 button type=button（非 disabled、无 tabIndex=-1），Tab 顺序=层→容器→row-major，focus-visible 2px', () => {
  const flow = demoFlow()
  const layout = flowLayoutOf(flow, 760)
  const nodes = renderFlow(flow)
  const buttons = cardButtons(nodes)
  assert.ok(buttons.length > 0)
  for (const btn of buttons) {
    assert.equal(btn.type, 'button', '原生 button')
    assert.equal(btn.props.type, 'button', 'type=button')
    assert.ok(!btn.props.disabled, '卡片不 disabled')
    assert.notEqual(btn.props.tabIndex, -1)
    assert.equal(btn.props.tabIndex, undefined, '按钮默认 Tab 序')
  }
  // Tab 顺序 = layout.nodes 顺序（层→容器→容器内 row-major）：两列时按行主序。
  assert.deepEqual(buttons.map((b) => b.props['data-flow-node']), layout.nodes.map((c) => c.node.id))
  assert.deepEqual(
    layout.nodes.map((c) => [c.node.id, c.row, c.col]),
    [['t1', 0, 0], ['t3', 0, 1], ['t2', 0, 0], ['t4', 0, 1], ['t5', 0, 0]],
    '760 宽：2 卡容器 row-major 两列',
  )
  // 画布不可平移时不进 Tab 序；层头/容器头是 heading（非按钮，不抢 Tab）。
  const canvas = byHook(nodes, 'data-flow-canvas')[0]!
  assert.equal(canvas.props.tabIndex, -1)
  assert.equal(byHook(nodes, 'data-flow-toolbar').length, 0)
  for (const head of [...byHook(nodes, 'data-flow-tier-head'), ...byHook(nodes, 'data-flow-stage-head')]) {
    assert.equal(head.type, 'div')
    assert.equal(head.props.role, 'heading')
    assert.equal(head.props.tabIndex, undefined)
  }
  // focus-visible 2px 轮廓（全局面板按钮规则覆盖 FlowCanvas 卡片）。
  const css = flowCss()
  const globalFocus = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  assert.match(globalFocus, /\[data-auto-team-panel\] button:focus-visible\s*\{[^}]*outline:\s*2px solid/, 'focus-visible 2px')
  // 卡片不在 pointer-events:none 的连线层内（DOM 上按钮在 svg 之后）。
  const edgesIdx = nodes.findIndex((n) => n.props['data-flow-edges'] !== undefined)
  const firstButtonIdx = nodes.findIndex((n) => n.type === 'button' && n.props['data-flow-node'] !== undefined)
  assert.ok(firstButtonIdx > edgesIdx)
  assert.match(css, /\[data-flow-node\][^{]*\{[^}]*cursor:\s*pointer/)
})

test('r75→r84 v4 附：三个挂载面仍只传既有 props（无 width 自量），调用方未越界改契约', () => {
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
