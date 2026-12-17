/**
 * r76 任务列表全量口径恢复 · QA 独立验收（w3）。
 *
 * 背景：r74 把任务列表过滤成「只列进行中任务 / 无进行中时只留最近完成一个」，cancelled/skipped 不再出现。
 * r76 恢复 r18b 全量口径：`groups.open` = 全部非 done（含 cancelled/skipped），`groups.done` = 全部 done，
 * 环（done/total/ratio/cancelled）仍按全量 runProgressOf；顶部任务卡 `activeRunRowsOf` 的既有口径不动。
 *
 * 独立性：夹具、断言与 React 静态渲染垫片均自带，不 import 其它测试文件，也不复用 r74/r76 的测试 helper。
 * 断言要求：把 taskOverviewOf 改回 r74 过滤（只留进行中 / 无进行中时只留最近一个 done），
 * 本文件必须变红（见 02-qa-report.md 的变异自检记录）。
 *
 * 说明：仓库没有 react-dom/react-dom/server，渲染走 module.registerHooks + React 垫片，
 * 验证的是 TaskTable 对真实 props 的产出（DOM 结构、组头文案、行集合），不是浏览器挂载。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

import type { PanelSnapshot, RunSummary, TaskDetailView, TaskStatus } from '../src/shared/types.ts'
import {
  PROGRESS_RING_CIRCUMFERENCE,
  runProgressOf,
  taskOverviewOf,
} from '../src/client/viewmodel.ts'
import { activeRunRowsOf } from '../src/client/nav.ts'

/* ───────────────────────── 独立夹具 ───────────────────────── */

/** 14 个 TaskStatus 的唯一归属：除 done 外全部属于 open（含 cancelled/skipped）。 */
const GROUP_OF: Record<TaskStatus, 'open' | 'done'> = {
  pending: 'open',
  blocked: 'open',
  ready: 'open',
  running: 'open',
  paused: 'open',
  gate: 'open',
  review: 'open',
  rework: 'open',
  failed: 'open',
  interrupted: 'open',
  waiting: 'open',
  done: 'done',
  cancelled: 'open',
  skipped: 'open',
}

function task(
  id: string,
  status: TaskStatus,
  evidenceAt?: number,
): TaskDetailView {
  const base: TaskDetailView = {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    roleName: '开发',
    status,
    dependsOn: [],
    acceptance: 'pnpm typecheck',
    usage: { source: 'unavailable' },
    duration: { text: '不可得', state: 'unavailable' },
    messageCount: 0,
  }
  if (evidenceAt === undefined) return base
  return {
    ...base,
    evidence: { taskId: id, command: 'pnpm typecheck', exitCode: 0, tail: '', artifacts: [], at: evidenceAt },
  }
}

function idsOf(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id)
}

function assertFinite(values: readonly number[], label: string): void {
  for (const value of values) {
    assert.ok(Number.isFinite(value), `${label} 必须是有限数，实际 ${String(value)}`)
  }
}

/* ───────────────────────── AC-1 全量分组 ───────────────────────── */

test('全量分组：14 个 TaskStatus 逐一判定，除 done 外全部进 open，cancelled/skipped 不丢', () => {
  const statuses = Object.keys(GROUP_OF) as TaskStatus[]
  assert.equal(statuses.length, 14, 'TaskStatus 应为 14 态（缺态时类型检查会先在 GROUP_OF 报错）')
  assert.equal(statuses.filter((s) => GROUP_OF[s] === 'open').length, 13)
  assert.equal(statuses.filter((s) => GROUP_OF[s] === 'done').length, 1)

  for (const status of statuses) {
    const overview = taskOverviewOf([task(`only-${status}`, status)])
    const expectedOpen = GROUP_OF[status] === 'open' ? [`only-${status}`] : []
    const expectedDone = GROUP_OF[status] === 'done' ? [`only-${status}`] : []
    assert.deepEqual(idsOf(overview.groups.open), expectedOpen, `${status}: open 组归属错误（非 done 必须全部留在 open）`)
    assert.deepEqual(idsOf(overview.groups.done), expectedDone, `${status}: done 组归属错误`)
    assert.equal(
      overview.groups.open.length + overview.groups.done.length,
      1,
      `${status}: 任务必须在两组之一出现（列表不能丢行）`,
    )
  }
})

/* ───────────────────────── AC-2 混合状态 + 顺序 + 行数 ───────────────────────── */

test('无进行中任务时仍全量：cancelled/skipped/failed 留在未完成组，全部 done 按计划顺序进已完成组（不打折成最近一个）', () => {
  // 刻意让 done 的 evidence.at 乱序且非计划顺序，回退 r74 时只会留下最近完成的 done-2。
  const tasks: TaskDetailView[] = [
    task('cancel-1', 'cancelled', 9000),
    task('done-1', 'done', 100),
    task('skip-1', 'skipped', 8888),
    task('done-2', 'done', 300),
    task('fail-1', 'failed', 7777),
    task('done-3', 'done', 200),
  ]
  const overview = taskOverviewOf(tasks)

  assert.deepEqual(
    idsOf(overview.groups.open),
    ['cancel-1', 'skip-1', 'fail-1'],
    '无进行中时 cancelled/skipped/failed 仍留在 open 组，且严格保持计划顺序',
  )
  assert.deepEqual(
    idsOf(overview.groups.done),
    ['done-1', 'done-2', 'done-3'],
    '无进行中时 done 组是全部 done（保计划顺序），不是最近完成的一个',
  )
  assert.equal(overview.groups.open.length, 3)
  assert.equal(overview.groups.done.length, 3)
  assert.equal(overview.groups.open.length + overview.groups.done.length, tasks.length, '列表行数必须等于任务总数')
  assert.deepEqual(
    new Set([...idsOf(overview.groups.open), ...idsOf(overview.groups.done)]),
    new Set(idsOf(tasks)),
    '每个任务都必须可见，无遗漏无重复',
  )
})

test('有进行中任务时也全量：done 组不被清空，cancelled/skipped 不被隐藏', () => {
  const tasks: TaskDetailView[] = [
    task('run-1', 'running', 1000),
    task('done-1', 'done', 100),
    task('done-2', 'done', 500),
    task('cancel-1', 'cancelled', 999),
    task('skip-1', 'skipped', 888),
    task('gate-1', 'gate', 777),
    task('paused-1', 'paused', 666),
  ]
  const overview = taskOverviewOf(tasks)

  assert.deepEqual(
    idsOf(overview.groups.open),
    ['run-1', 'cancel-1', 'skip-1', 'gate-1', 'paused-1'],
    'open 组含全部非 done（含 cancelled/skipped）并保持计划顺序',
  )
  assert.deepEqual(idsOf(overview.groups.done), ['done-1', 'done-2'], '有进行中任务时 done 组仍必须列出全部 done')
  assert.equal(overview.groups.open.length + overview.groups.done.length, tasks.length)
})

/* ───────────────────────── AC-3 环全量 ───────────────────────── */

test('环按全量：done/total/ratio/cancelled/text/ariaLabel/dashOffset 与 runProgressOf 一致，不随列表分组缩小', () => {
  const cases: { name: string; tasks: TaskDetailView[]; done: number; total: number; cancelled: number; text: string }[] = [
    {
      name: '混合（进行中+done+取消+跳过）',
      tasks: [
        task('d1', 'done'),
        task('d2', 'done'),
        task('r1', 'running'),
        task('c1', 'cancelled'),
        task('s1', 'skipped'),
      ],
      done: 2,
      total: 3,
      cancelled: 1,
      text: '2/3',
    },
    {
      name: '全部完成+一条取消',
      tasks: [task('d1', 'done'), task('d2', 'done'), task('d3', 'done'), task('c1', 'cancelled')],
      done: 3,
      total: 3,
      cancelled: 1,
      text: '3/3',
    },
    {
      name: '全取消+全跳过',
      tasks: [task('c1', 'cancelled'), task('c2', 'cancelled'), task('s1', 'skipped')],
      done: 0,
      total: 0,
      cancelled: 2,
      text: '取消 2',
    },
    {
      name: '仅跳过',
      tasks: [task('s1', 'skipped')],
      done: 0,
      total: 0,
      cancelled: 0,
      text: '0/0',
    },
    {
      name: '空任务',
      tasks: [],
      done: 0,
      total: 0,
      cancelled: 0,
      text: '0/0',
    },
  ]

  for (const c of cases) {
    const overview = taskOverviewOf(c.tasks)
    const full = runProgressOf(c.tasks)
    assert.equal(overview.done, c.done, `${c.name}: done 分子错误`)
    assert.equal(overview.total, c.total, `${c.name}: total 分母错误（排除 cancelled/skipped）`)
    assert.equal(overview.cancelled, c.cancelled, `${c.name}: cancelled 计数错误`)
    assert.equal(overview.text, c.text, `${c.name}: 圆心文本错误`)
    assert.equal(overview.done, full.done, `${c.name}: 环与 runProgressOf.done 不一致`)
    assert.equal(overview.total, full.total, `${c.name}: 环与 runProgressOf.total 不一致`)
    assert.equal(overview.cancelled, full.cancelled, `${c.name}: 环与 runProgressOf.cancelled 不一致`)
    // 宿主 run 级在 total=0 时 ratio=1（已结清），环在 total=0 时画空弧 ratio=0——两者语义不同，
    // 只有 total>0 时才能与 runProgressOf.ratio 直接比；total=0 的期望值由 expectedRatio 锁定。
    if (c.total > 0) {
      assert.equal(overview.ratio, full.ratio, `${c.name}: 环与 runProgressOf.ratio 不一致`)
    }
    const expectedRatio = c.total === 0 ? 0 : c.done / c.total
    assert.equal(overview.ratio, expectedRatio, `${c.name}: ratio 必须为 done/total（total=0 时 0）`)
    const expectedOffset = PROGRESS_RING_CIRCUMFERENCE * (1 - expectedRatio)
    assert.ok(Math.abs(overview.dashOffset - expectedOffset) < 1e-9, `${c.name}: dashOffset 必须按全量比例算`)
    assertFinite([overview.done, overview.total, overview.cancelled, overview.ratio, overview.dashOffset], c.name)
    // 列表行数始终等于任务总数（与环口径解耦）
    assert.equal(
      overview.groups.open.length + overview.groups.done.length,
      c.tasks.length,
      `${c.name}: 列表必须包含全部任务`,
    )
  }
})

/* ───────────────────────── AC-4 TaskTable 组头文案与可见性 ───────────────────────── */

const REACT_SHIM_SOURCE = [
  'const ELEMENT = Symbol.for("react.element")',
  'export const Fragment = Symbol.for("react.fragment")',
  'export function createElement(type, config, ...children) {',
  '  const props = {}',
  '  let key = null',
  '  if (config) {',
  '    for (const name of Object.keys(config)) {',
  '      if (name === "key") { key = config[name]; continue }',
  '      if (name === "ref" || name === "__self" || name === "__source") continue',
  '      props[name] = config[name]',
  '    }',
  '  }',
  '  if (children.length === 1) props.children = children[0]',
  '  else if (children.length > 1) props.children = children',
  '  return { $$typeof: ELEMENT, type, key, props }',
  '}',
  'export function isValidElement(value) {',
  '  return typeof value === "object" && value !== null && value.$$typeof === ELEMENT',
  '}',
  'let hookStates = []',
  'let hookIndex = 0',
  'export function __beginComponent() { hookStates = []; hookIndex = 0 }',
  'export function useState(initial) {',
  '  const i = hookIndex++',
  '  if (i >= hookStates.length) hookStates.push(typeof initial === "function" ? initial() : initial)',
  '  return [hookStates[i], () => {}]',
  '}',
  'export function useEffect() {}',
  'export function useLayoutEffect() {}',
  'export function useMemo(factory) { return factory() }',
  'export function useCallback(fn) { return fn }',
  'export function useRef(initial) { return { current: initial } }',
  'export function useContext(context) { return context && context._currentValue }',
  'export function createContext(value) {',
  '  return { _currentValue: value, Provider: "Provider", Consumer: "Consumer" }',
  '}',
  'export function memo(component) { return component }',
  'export default { createElement, Fragment, isValidElement, useState, useEffect, useMemo, useCallback, useRef }',
].join('\n')

const REACT_SHIM_URL = `data:text/javascript;base64,${Buffer.from(REACT_SHIM_SOURCE).toString('base64')}`

interface ReactShim {
  __beginComponent(): void
  Fragment: symbol
  createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): unknown
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') return { url: REACT_SHIM_URL, shortCircuit: true }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const filename = fileURLToPath(url)
      const source = readFileSync(filename, 'utf8')
      const output = ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      })
      return { format: 'module', source: output.outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const reactShim = (await import(REACT_SHIM_URL)) as unknown as ReactShim
const { TaskTable } = await import('../src/client/views/TaskTable.tsx')

const REACT_ELEMENT = Symbol.for('react.element')
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

type AnyElement = { $$typeof: symbol; type: unknown; props: Record<string, unknown> }

function renderToStaticMarkup(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string') return escapeHtml(node)
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((child) => renderToStaticMarkup(child)).join('')
  if (typeof node !== 'object') return ''
  const element = node as AnyElement
  if (element.$$typeof !== REACT_ELEMENT) return ''
  if (element.type === reactShim.Fragment) return renderToStaticMarkup(element.props.children)
  if (typeof element.type === 'function') {
    reactShim.__beginComponent()
    return renderToStaticMarkup((element.type as (props: Record<string, unknown>) => unknown)(element.props))
  }
  if (typeof element.type === 'string') {
    let attrs = ''
    for (const [key, value] of Object.entries(element.props)) {
      if (key === 'children' || key === 'key' || key === 'ref') continue
      if (typeof value === 'function' || value === undefined || value === null || value === false) continue
      if (key === 'style' && typeof value === 'object') continue
      const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for' : key
      let text: string
      if (value === true) text = name.startsWith('data-') || name.startsWith('aria-') ? 'true' : ''
      else if (typeof value === 'object') continue
      else text = String(value)
      attrs += ` ${name}="${escapeHtml(text)}"`
    }
    if (VOID_TAGS.has(element.type)) return `<${element.type}${attrs}>`
    return `<${element.type}${attrs}>${renderToStaticMarkup(element.props.children)}</${element.type}>`
  }
  return ''
}

function renderTable(tasks: TaskDetailView[]): string {
  return renderToStaticMarkup(
    reactShim.createElement(TaskTable, { tasks, grouped: true, onToggleTask: () => {} }),
  )
}

interface RenderedGroup {
  key: string
  head: string
  ids: string[]
}

/** 按 <section data-task-group> 切分，取每组组头文案与行 id（结构化，不做子串计数）。 */
function renderedGroupsOf(markup: string): RenderedGroup[] {
  return [...markup.matchAll(/<section data-task-group="(open|done)"[^>]*>([\s\S]*?)<\/section>/g)].map((match) => {
    const body = match[2] ?? ''
    const head = /data-group-head[^>]*>([^<]*)</.exec(body)?.[1] ?? ''
    const ids = [...body.matchAll(/data-task-id="([^"]+)"/g)].map((m) => m[1] ?? '')
    return { key: match[1] ?? '', head, ids }
  })
}

test('TaskTable 渲染（混合态）：组头为「未完成 · N」「已完成 · N」，cancelled/skipped 行真实出现在未完成组', () => {
  const tasks: TaskDetailView[] = [
    task('row-done-a', 'done', 100),
    task('row-run-a', 'running'),
    task('row-cancel-a', 'cancelled'),
    task('row-skip-a', 'skipped'),
    task('row-gate-a', 'gate'),
    task('row-done-b', 'done', 200),
  ]
  const markup = renderTable(tasks)
  const groups = renderedGroupsOf(markup)

  assert.deepEqual(
    groups.map((g) => g.key),
    ['open', 'done'],
    '必须只出现 open、done 两组，且未完成组在前',
  )
  assert.equal(groups[0]?.head, '未完成 · 4', 'open 组头必须是「未完成 · 4」（进行中+取消+跳过+gate 全算）')
  assert.equal(groups[1]?.head, '已完成 · 2', 'done 组头必须是「已完成 · 2」')
  assert.deepEqual(groups[0]?.ids, ['row-run-a', 'row-cancel-a', 'row-skip-a', 'row-gate-a'], '未完成组必须含 cancelled/skipped 且保计划顺序')
  assert.deepEqual(groups[1]?.ids, ['row-done-a', 'row-done-b'], '已完成组必须含全部 done 且保计划顺序')

  assert.equal(markup.includes('最近完成'), false, 'r74 组头文案「最近完成」不得出现在渲染结果')
  assert.equal(markup.includes('进行中 · '), false, 'r74 组头文案「进行中 · N」不得出现在渲染结果')
  assert.equal(markup.includes('未完成 · 0'), false, '空组不得渲染（不能出现「未完成 · 0」组头）')
  assert.equal(markup.includes('已完成 · 0'), false, '空组不得渲染（不能出现「已完成 · 0」组头）')
})

test('TaskTable 渲染（全完成）：只出「已完成 · 3」且三行都在，不出「未完成」组头', () => {
  const tasks: TaskDetailView[] = [task('row-done-a', 'done', 100), task('row-done-b', 'done', 300), task('row-done-c', 'done', 200)]
  const markup = renderTable(tasks)
  const groups = renderedGroupsOf(markup)

  assert.deepEqual(groups.map((g) => g.key), ['done'], '全 done 时不得渲染空的 open 组')
  assert.equal(groups[0]?.head, '已完成 · 3', '全部 done 必须全部列出（3 行），不是最近完成 1 行')
  assert.deepEqual(groups[0]?.ids, ['row-done-a', 'row-done-b', 'row-done-c'], 'done 行保计划顺序（不按 evidence.at 重排）')
  assert.equal(markup.includes('未完成'), false, '全 done 时不得出现「未完成」组头')
  assert.equal(markup.includes('最近完成'), false, 'r74 组头文案「最近完成」不得出现')
})

test('TaskTable 渲染（全取消/全跳过）：仍出「未完成 · 2」并渲染两行；全空任务走空态', () => {
  const none = renderTable([task('row-cancel-a', 'cancelled'), task('row-skip-a', 'skipped')])
  const groups = renderedGroupsOf(none)
  assert.deepEqual(groups.map((g) => g.key), ['open'], '只有 cancelled/skipped 时仍要渲染未完成组')
  assert.equal(groups[0]?.head, '未完成 · 2', '组头必须是「未完成 · 2」')
  assert.deepEqual(groups[0]?.ids, ['row-cancel-a', 'row-skip-a'], 'cancelled/skipped 两行都必须可见，保计划顺序')
  assert.equal(none.includes('已完成'), false, '无 done 时不得渲染已完成组')

  const empty = renderTable([])
  assert.equal(empty.includes('data-empty'), true, '空任务应走空态')
  assert.equal(empty.includes('data-task-group'), false, '空任务不得渲染分组')
  assert.equal(empty.includes('未完成'), false, '空任务不得出现组头')
  assert.equal(empty.includes('已完成'), false, '空任务不得出现组头')
})

/* ───────────────────────── AC-5 与顶部任务卡（activeRunRowsOf）口径解耦 ───────────────────────── */

const T1 = Date.parse('2026-11-04T10:00:00+08:00')
const T2 = Date.parse('2026-11-05T09:00:00+08:00')
const T3 = Date.parse('2026-11-05T10:00:00+08:00')

type RunSummaryFixture = RunSummary & { ongoing?: number }

function runOf(runId: string, overrides: Partial<RunSummaryFixture> = {}): RunSummaryFixture {
  return {
    runId,
    sessionId: 'sess-qa',
    createdAt: T1,
    plannedAt: T1,
    status: 'dispatching',
    tasks: 3,
    done: 1,
    goal: `目标 ${runId}`,
    ...overrides,
  }
}

function snapshotWithRuns(runs: RunSummary[]): PanelSnapshot {
  return {
    enabled: true,
    runId: 'qa-current',
    planStatus: 'dispatching',
    plannedAt: T1,
    tasks: [],
    members: [],
    messages: [],
    routeAudits: [],
    roles: [],
    activity: [],
    runs,
  } as unknown as PanelSnapshot
}

test('不变量（src/client/nav.ts activeRunRowsOf）：顶部任务卡只列有进行中任务的 run；全无进行中时只列最新一条，不随列表全量恢复而放大', () => {
  const mixed = activeRunRowsOf({
    snapshot: snapshotWithRuns([
      runOf('qa-closed', { status: 'terminated', ongoing: 0, plannedAt: T1 }),
      runOf('qa-live-a', { ongoing: 2, plannedAt: T1 }),
      runOf('qa-latest-closed', { status: 'terminated', ongoing: 0, plannedAt: T3 }),
      runOf('qa-live-b', { ongoing: 1, plannedAt: T2 }),
    ]),
  })
  assert.ok(mixed !== null, '有 runs 时必须返回视图')
  assert.equal(mixed.fallback, false, '存在进行中 run 时 fallback 必须为 false')
  assert.deepEqual(
    mixed.rows.map((row) => row.runId),
    ['qa-live-b', 'qa-live-a'],
    '只列 ongoing > 0 的 run，按 plannedAt 倒序；已收口 run（含最新一条）不得混入',
  )
  assert.equal(mixed.rows.every((row) => row.hasOngoing), true, '进行中卡片每行 hasOngoing 必须为 true')
  assert.equal(mixed.rows.some((row) => row.runId === 'qa-latest-closed'), false, '最新已收口 run 不得出现在进行中卡片')
  assert.equal(mixed.rows.some((row) => row.runId === 'qa-closed'), false, '旧已收口 run 不得出现在进行中卡片')

  const none = activeRunRowsOf({
    snapshot: snapshotWithRuns([
      runOf('qa-old', { status: 'terminated', ongoing: 0, plannedAt: T1 }),
      runOf('qa-latest', { status: 'terminated', ongoing: 0, plannedAt: T3 }),
      runOf('qa-mid', { status: 'terminated', ongoing: 0, plannedAt: T2 }),
    ]),
  })
  assert.ok(none !== null, '没有进行中 run 时仍要返回最新一条')
  assert.equal(none.fallback, true, '全无进行中时 fallback 必须为 true')
  assert.deepEqual(none.rows.map((row) => row.runId), ['qa-latest'], '全无进行中时只列最新一条（不是全部历史 run）')
  assert.equal(none.rows[0]?.hasOngoing, false, '回退行的 hasOngoing 必须为 false')

  const empty = activeRunRowsOf({ snapshot: snapshotWithRuns([]) })
  assert.equal(empty, null, 'runs 为空时返回 null')
})

/* ───────────────────────── AC-6 源码契约（防旧口径回流） ───────────────────────── */

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

test('源码契约：viewmodel 已删 r74 过滤助手，taskOverviewOf 无状态过滤且全量分组；TaskTable 组头为 未完成/已完成；产物 lib/client.js 无「最近完成」', () => {
  const viewmodel = stripComments(
    readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8'),
  )
  for (const removed of ['isOngoingTaskStatus', 'recentCompletedTaskOf', 'evidenceAtScoreOf']) {
    assert.equal(viewmodel.includes(removed), false, `r74 过滤助手 ${removed} 必须已删除或不再被引用`)
  }
  const start = viewmodel.indexOf('export function taskOverviewOf(')
  assert.ok(start >= 0, 'taskOverviewOf 必须存在')
  const next = viewmodel.indexOf('\nexport ', start + 1)
  const body = viewmodel.slice(start, next > start ? next : undefined)
  assert.match(body, /if \(task\.status === 'done'\) done\.push\(row\)/, 'done 必须进 done 组')
  assert.match(body, /else open\.push\(row\)/, '其余状态（含 cancelled/skipped）必须全部进 open 组')
  assert.equal(/\.filter\(/.test(body), false, 'taskOverviewOf 不得再对任务按状态做 filter 过滤')
  assert.equal(/evidence/.test(body), false, 'taskOverviewOf 不得再按 evidence/完成时间挑任务')

  const table = stripComments(
    readFileSync(new URL('../src/client/views/TaskTable.tsx', import.meta.url), 'utf8'),
  )
  assert.match(table, /open:\s*'未完成'/, 'GROUP_LABEL.open 必须是「未完成」')
  assert.match(table, /done:\s*'已完成'/, 'GROUP_LABEL.done 必须是「已完成」')
  assert.equal(/open:\s*'进行中'/.test(table), false, 'r74 组头文案「进行中」不得回流到源码')
  assert.equal(/done:\s*'最近完成'/.test(table), false, 'r74 组头文案「最近完成」不得回流到源码')
  assert.equal(table.includes('最近完成'), false, 'TaskTable 源码中不得残留「最近完成」（含注释）')

  const clientBundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(clientBundle.includes('最近完成'), false, '产物 lib/client.js 不得含 r74 组头文案「最近完成」（否则需 pnpm build）')
  // 注：「进行中 · N」在产物里另有合法用途（任务行状态元信息 `进行中 · done/total`），
  // 所以判据取产物里的 GROUP_LABEL 字面量本身，而不是全局禁用「进行中」。
  assert.match(
    clientBundle,
    /const GROUP_LABEL = \{\s*open: "未完成",\s*done: "已完成"\s*\}/,
    '产物 lib/client.js 的 GROUP_LABEL 必须为 { open: "未完成", done: "已完成" }（否则 lib 过期，需 pnpm build）',
  )
})
