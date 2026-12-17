/**
 * r74 撤销 · 任务列表「全量」口径独立验收（w2 迁移自 test/r74-task-list-filter.test.ts）。
 *
 * r74 曾把列表过滤成「只列进行中 / 无进行中时只放最近完成一个」。用户随后要求恢复 r18b 全量口径，
 * w1 把 `src/client/viewmodel.ts` 的 taskOverviewOf 改回全量。本文件用自建夹具（直接构造
 * TaskDetailView，不复用其它测试的 helper）锁定恢复后的语义：
 *  1. 14 个 TaskStatus 的归属（`Record<TaskStatus,…>` 让类型检查负责「一态不漏」）：除 done 外
 *     全部进 open —— cancelled / skipped 留在 open，不消失；
 *  2. 混合状态：open = 全部非 done 且保计划顺序；done = 全部 done 且保计划顺序；列表行数 = 任务数；
 *  3. 环仍是全量 runProgressOf 口径（done/total/ratio 与列表分组无关）；
 *  4. 空任务 / 全取消 / 全跳过不崩、环字段均为有限数；
 *  5. TaskTable 真实渲染（React 垫片 + typescript 转 JSX，非 react-dom）：组头「未完成 / 已完成」、
 *     两组都按全量渲染、空组不渲染（全 done 时不出「未完成 · 0」）；
 *  6. 源码契约：r74 过滤助手（isOngoingTaskStatus / recentCompletedTaskOf / evidenceAtScoreOf）已删，
 *     TaskTable GROUP_LABEL 恢复「未完成 / 已完成」；
 *  7. 不变量：顶部任务卡 `src/client/nav.ts` 的 activeRunRowsOf 仍只列有进行中任务的 run，
 *     全无进行中时只列最新一条（与该函数同文件无关的 r74 列表过滤不得影响它）。
 *
 * 渲染方式说明：仓库没有 react-dom/react-dom/server，沿用 test/r71-plain-summary-client.test.ts 的
 * module.registerHooks 垫片；这里验证的是组件对给定 props 的真实产出（文本 + data-* 钩子），
 * 不是真浏览器挂载与交互。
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

const CIRC = PROGRESS_RING_CIRCUMFERENCE

function task(id: string, status: TaskStatus): TaskDetailView {
  return {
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
}

/** 有限数判定的窄断言：两组怎么变，环的字段都必须仍是有限数。 */
function assertAllFinite(values: readonly number[], label: string): void {
  for (const value of values) {
    assert.ok(Number.isFinite(value), `${label} 必须是有限数，实际 ${String(value)}`)
  }
}

function idsOf(tasks: readonly { id: string }[]): string[] {
  return tasks.map((row) => row.id)
}

/* ───────────────────────── 状态归属 ───────────────────────── */

const EXPECTED_GROUP: Record<TaskStatus, 'open' | 'done'> = {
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
const ALL_STATUSES = Object.keys(EXPECTED_GROUP) as TaskStatus[]

test('14 个 TaskStatus 全量归属：除 done 外全部留在 open（cancelled/skipped 也在），done 进 done 组', () => {
  assert.equal(ALL_STATUSES.length, 14, '当前 TaskStatus 共 14 态（含 r42 的 review）')
  assert.equal(ALL_STATUSES.filter((s) => EXPECTED_GROUP[s] === 'open').length, 13)
  assert.equal(ALL_STATUSES.filter((s) => EXPECTED_GROUP[s] === 'done').length, 1)

  for (const status of ALL_STATUSES) {
    const overview = taskOverviewOf([task('only', status)])
    assert.deepEqual(
      idsOf(overview.groups.open) ,
      EXPECTED_GROUP[status] === 'open' ? ['only'] : [],
      `${status}: open 组归属错误（全量口径：非 done 都在 open）`,
    )
    assert.deepEqual(
      idsOf(overview.groups.done),
      EXPECTED_GROUP[status] === 'done' ? ['only'] : [],
      `${status}: done 组归属错误`,
    )
    assert.equal(overview.groups.open.length + overview.groups.done.length, 1, `${status}: 列表必须包含该任务`)
    assert.equal(overview.done, status === 'done' ? 1 : 0, `${status}: 环的分子口径错误`)
  }

  // 未知/缺省状态按「非 done」字面进 open（不得抛错）
  const unknown = taskOverviewOf([{ ...task('u1', 'pending'), status: 'some-future-status' as TaskStatus }])
  assert.deepEqual(idsOf(unknown.groups.open), ['u1'])
  assert.deepEqual(idsOf(unknown.groups.done), [])
})

test('混合状态：open 列全部非 done（含 cancelled/skipped，保计划顺序），done 列全部 done（保计划顺序），行数=任务数', () => {
  const mixed = [
    task('m01', 'cancelled'),
    task('m02', 'running'),
    task('m03', 'done'),
    task('m04', 'gate'),
    task('m05', 'skipped'),
    task('m06', 'pending'),
    task('m07', 'review'),
    task('m08', 'rework'),
    task('m09', 'waiting'),
    task('m10', 'failed'),
    task('m11', 'interrupted'),
    task('m12', 'blocked'),
    task('m13', 'ready'),
    task('m14', 'paused'),
    task('m15', 'done'),
  ]
  const overview = taskOverviewOf(mixed)

  assert.deepEqual(
    idsOf(overview.groups.open),
    ['m01', 'm02', 'm04', 'm05', 'm06', 'm07', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14'],
    'open 组必须含全部非 done（cancelled/skipped 留在 open）并严格保持计划索引顺序',
  )
  assert.deepEqual(idsOf(overview.groups.done), ['m03', 'm15'], 'done 组必须含全部 done 并保持计划顺序')
  assert.equal(overview.groups.open.length + overview.groups.done.length, mixed.length, '列表行数 = 任务总数')

  // 环仍按全量：2 done / 13 total（cancelled、skipped 不进分母）
  assert.equal(overview.done, 2)
  assert.equal(overview.total, 13)
  assert.equal(overview.cancelled, 1)
  assert.equal(overview.ratio, 2 / 13)
  assert.equal(overview.text, '2/13')
  assert.ok(Math.abs(overview.dashOffset - CIRC * (1 - 2 / 13)) < 1e-9, 'dashOffset 必须按全量 2/13 计算')
  const full = runProgressOf(mixed)
  assert.equal(overview.done, full.done)
  assert.equal(overview.total, full.total)
  assert.equal(overview.cancelled, full.cancelled)
  assert.equal(overview.ratio, full.ratio)
  assertAllFinite([overview.done, overview.total, overview.cancelled, overview.ratio, overview.dashOffset], '混合状态')
})

/* ───────────────────────── 环 / 边界 ───────────────────────── */

test('环仍按全量：2 done + 1 running + 1 cancelled + 1 skipped → 2/3，open 含 running/cancelled/skipped，done 含 2 条', () => {
  const tasks = [
    task('d1', 'done'),
    task('d2', 'done'),
    task('d3', 'running'),
    task('c1', 'cancelled'),
    task('s1', 'skipped'),
  ]
  const overview = taskOverviewOf(tasks)
  assert.equal(overview.done, 2)
  assert.equal(overview.total, 3, 'total 排除 cancelled/skipped，但不因列表分组而减少')
  assert.equal(overview.cancelled, 1)
  assert.equal(overview.ratio, 2 / 3)
  assert.equal(overview.text, '2/3')
  assert.ok(Math.abs(overview.dashOffset - CIRC * (1 - 2 / 3)) < 1e-9)
  assert.deepEqual(idsOf(overview.groups.open), ['d3', 'c1', 's1'], 'cancelled/skipped 留在 open')
  assert.deepEqual(idsOf(overview.groups.done), ['d1', 'd2'])

  const full = runProgressOf(tasks)
  assert.deepEqual(
    { done: overview.done, total: overview.total, ratio: overview.ratio, cancelled: overview.cancelled },
    { done: full.done, total: full.total, ratio: full.ratio, cancelled: full.cancelled },
  )
})

test('全部完成：环 3/3、dashOffset=0；done 组回全部 3 条（保计划顺序，不按时间重排），cancelled 留在 open', () => {
  const tasks = [
    task('d1', 'done'),
    task('d2', 'done'),
    task('d3', 'done'),
    task('c1', 'cancelled'),
  ]
  const overview = taskOverviewOf(tasks)
  assert.equal(overview.done, 3)
  assert.equal(overview.total, 3)
  assert.equal(overview.cancelled, 1)
  assert.equal(overview.ratio, 1)
  assert.equal(overview.text, '3/3')
  assert.equal(overview.dashOffset, 0)
  assert.deepEqual(idsOf(overview.groups.open), ['c1'], 'cancelled 仍在未完成组可见')
  assert.deepEqual(idsOf(overview.groups.done), ['d1', 'd2', 'd3'], '全部 done 都进已完成组')
})

test('全取消/全跳过：open 组仍列出它们、done 组为空、环 0、无 NaN/Infinity；空任务 0/0 不崩', () => {
  const allCancelled = taskOverviewOf([
    task('c1', 'cancelled'),
    task('c2', 'cancelled'),
    task('s1', 'skipped'),
  ])
  assert.deepEqual(idsOf(allCancelled.groups.open), ['c1', 'c2', 's1'], '终态未完成仍留在 open 组')
  assert.deepEqual(allCancelled.groups.done, [])
  assert.equal(allCancelled.done, 0)
  assert.equal(allCancelled.total, 0)
  assert.equal(allCancelled.cancelled, 2)
  assert.equal(allCancelled.ratio, 0)
  assert.equal(allCancelled.text, '取消 2')
  assert.ok(Math.abs(allCancelled.dashOffset - CIRC) < 1e-9)
  assert.match(allCancelled.ariaLabel, /全部被取消/)
  assertAllFinite([allCancelled.done, allCancelled.total, allCancelled.cancelled, allCancelled.ratio, allCancelled.dashOffset], '全取消')

  const onlySkipped = taskOverviewOf([task('s1', 'skipped')])
  assert.deepEqual(idsOf(onlySkipped.groups.open), ['s1'])
  assert.deepEqual(onlySkipped.groups.done, [])
  assert.equal(onlySkipped.done, 0)
  assert.equal(onlySkipped.total, 0)
  assert.equal(onlySkipped.cancelled, 0)
  assert.equal(onlySkipped.ratio, 0)
  assert.equal(onlySkipped.text, '0/0')
  assert.ok(Math.abs(onlySkipped.dashOffset - CIRC) < 1e-9)
  assertAllFinite([onlySkipped.done, onlySkipped.total, onlySkipped.cancelled, onlySkipped.ratio, onlySkipped.dashOffset], '全跳过')

  const empty = taskOverviewOf([])
  assert.deepEqual(empty.groups, { open: [], done: [] })
  assert.equal(empty.done, 0)
  assert.equal(empty.total, 0)
  assert.equal(empty.cancelled, 0)
  assert.equal(empty.ratio, 0)
  assert.equal(empty.text, '0/0')
  assert.ok(Math.abs(empty.dashOffset - CIRC) < 1e-9)
  assertAllFinite([empty.done, empty.total, empty.cancelled, empty.ratio, empty.dashOffset], '空任务')
  assert.doesNotThrow(() => taskOverviewOf([]))
})

/* ───────────────────────── TaskTable 真实渲染 ───────────────────────── */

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

/**
 * 把 TaskTable 产出的元素树序列化成 HTML 字符串（只支持本测试用到的子集：
 * 函数组件、Fragment、宿主元素、字符串/数字/数组）。同步、无副作用。
 */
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

function renderTable(tasks: TaskDetailView[], grouped = true): string {
  return renderToStaticMarkup(
    reactShim.createElement(TaskTable, { tasks, grouped, onToggleTask: () => {} }),
  )
}

function renderedRowIds(markup: string): string[] {
  return [...markup.matchAll(/data-task-id="([^"]+)"/g)].map((match) => match[1])
}

test('TaskTable 渲染（混合状态）：全量出「未完成 · 4」与「已完成 · 1」两组，cancelled/skipped 行仍在未完成组', () => {
  const markup = renderTable([
    task('done-1', 'done'),
    task('run-1', 'running'),
    task('cancel-1', 'cancelled'),
    task('skip-1', 'skipped'),
    task('gate-1', 'gate'),
  ])
  assert.equal(markup.includes('data-task-group="open"'), true)
  assert.equal(markup.includes('data-task-group="done"'), true)
  assert.equal(markup.includes('未完成 · 4'), true, '组头文案必须是「未完成 · 4」（全量非 done）')
  assert.equal(markup.includes('已完成 · 1'), true, '组头文案必须是「已完成 · 1」（全量 done）')
  assert.equal(markup.includes('进行中 · '), false, '旧的 r74 组头文案不得回流')
  assert.equal(markup.includes('最近完成'), false, '旧的 r74 组头文案不得回流')
  assert.equal(markup.includes('未完成 · 0'), false)
  assert.equal(markup.includes('已完成 · 0'), false)
  assert.deepEqual(
    renderedRowIds(markup),
    ['run-1', 'cancel-1', 'skip-1', 'gate-1', 'done-1'],
    'open 组在前、done 组在后，组内保计划顺序，全量 5 行都在',
  )
  assert.ok(markup.indexOf('data-task-group="open"') < markup.indexOf('data-task-group="done"'), '未完成组先于已完成组')
})

test('TaskTable 渲染（全部完成）：只出「已完成 · 3」、不出「未完成 · 0」组头，done 行按计划顺序全量渲染', () => {
  const markup = renderTable([
    task('done-1', 'done'),
    task('done-2', 'done'),
    task('done-3', 'done'),
  ])
  assert.equal(markup.includes('data-task-group="done"'), true)
  assert.equal(markup.includes('data-task-group="open"'), false, '全 done 时空 open 组连组头都不渲染')
  assert.equal(markup.includes('已完成 · 3'), true, '组头文案必须是「已完成 · 3」')
  assert.equal(markup.includes('未完成'), false, '空 open 组不得渲染')
  assert.equal(markup.includes('最近完成'), false)
  assert.deepEqual(renderedRowIds(markup), ['done-1', 'done-2', 'done-3'], '全部 done 按计划顺序渲染，不按时间重排')
})

test('TaskTable 渲染（全取消/全跳过/空任务）：全取消全跳过仍出「未完成 · 2」组；空任务走空态，不崩', () => {
  const empty = renderTable([])
  assert.equal(empty.includes('data-empty'), true, '空任务应走 EmptyState')
  assert.equal(empty.includes('尚未生成计划'), true)
  assert.equal(empty.includes('data-task-group'), false)
  assert.equal(empty.includes('未完成'), false)
  assert.equal(empty.includes('已完成'), false)

  const none = renderTable([task('c-1', 'cancelled'), task('s-1', 'skipped')])
  assert.equal(none.includes('data-task-group="open"'), true, 'cancelled/skipped 留在未完成组')
  assert.equal(none.includes('data-task-group="done"'), false, '无 done 任务时不得渲染已完成组')
  assert.equal(none.includes('未完成 · 2'), true, '组头文案必须是「未完成 · 2」')
  assert.equal(none.includes('已完成'), false)
  assert.deepEqual(renderedRowIds(none), ['c-1', 's-1'], 'cancelled/skipped 行仍可见且保计划顺序')
})

test('TaskTable 源码契约：GROUP_LABEL 为 未完成/已完成，空组在 map 之前被过滤，组件不做状态过滤', () => {
  const code = readFileSync(new URL('../src/client/views/TaskTable.tsx', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.match(code, /open:\s*'未完成'/, 'GROUP_LABEL.open 必须是「未完成」')
  assert.match(code, /done:\s*'已完成'/, 'GROUP_LABEL.done 必须是「已完成」')
  assert.equal(/open:\s*'进行中'/.test(code), false, 'r74 组头文案「进行中」不得回流')
  assert.equal(/done:\s*'最近完成'/.test(code), false, 'r74 组头文案「最近完成」不得回流')
  assert.equal(/isOngoingTaskStatus|recentCompletedTaskOf/.test(code), false, '组件不得引用已删除的 r74 过滤助手')

  const start = code.indexOf('if (grouped === true)')
  const end = code.indexOf('data-task-head', start)
  assert.ok(start >= 0, 'TaskTable 必须保留 grouped 分支')
  assert.ok(end > start, 'TaskTable 必须保留非 grouped（历史详情页全量）分支')
  const branch = code.slice(start, end)
  const filterAt = branch.indexOf('.filter((group) => group.rows.length > 0)')
  const mapAt = branch.indexOf('groups.map(')
  assert.ok(filterAt >= 0, '必须按 rows.length === 0 过滤空组')
  assert.ok(mapAt > filterAt, '渲染入口必须是过滤后的 groups')
  assert.match(branch, /overview\.groups\[key\]/, '分组数据必须直接消费 taskOverviewOf 的 groups，组件不做二次过滤')
  assert.equal(/\.filter\([^)]*status/.test(branch), false, '组件不得按 status 二次过滤任务')
})

/* ───────────────────────── viewmodel 源码契约 ───────────────────────── */

test('viewmodel 源码契约：r74 三个过滤助手已删除，taskOverviewOf 全量分组（done 进 done，其余进 open）', () => {
  const code = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  for (const removed of ['isOngoingTaskStatus', 'recentCompletedTaskOf', 'evidenceAtScoreOf']) {
    assert.equal(code.includes(removed), false, `r74 过滤助手 ${removed} 必须已删除/不再被引用`)
  }
  const start = code.indexOf('export function taskOverviewOf(')
  assert.ok(start >= 0, 'taskOverviewOf 必须存在')
  const next = code.indexOf('\nexport ', start + 1)
  const body = code.slice(start, next > start ? next : undefined)
  assert.match(body, /if \(task\.status === 'done'\) done\.push\(row\)/, 'done 必须进 done 组')
  assert.match(body, /else open\.push\(row\)/, '其余状态（含 cancelled/skipped）一律进 open 组')
  assert.equal(/\.filter\(/.test(body), false, 'taskOverviewOf 不得再按状态过滤任务')
})

/* ───────────────────────── 顶部任务卡不变量 ───────────────────────── */

const T1 = Date.parse('2026-11-04T10:00:00+08:00')
const T2 = Date.parse('2026-11-05T09:00:00+08:00')
const T3 = Date.parse('2026-11-05T10:00:00+08:00')

type RunSummaryFixture = RunSummary & { ongoing?: number }

function runOf(runId: string, overrides: Partial<RunSummaryFixture> = {}): RunSummaryFixture {
  return {
    runId,
    sessionId: 'sess-1',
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
    runId: 'r2',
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

test('不变量：顶部任务卡 activeRunRowsOf 只列有进行中任务的 run；全无进行中时只列最新一条', () => {
  const mixed = activeRunRowsOf({
    snapshot: snapshotWithRuns([
      runOf('closed', { status: 'terminated', ongoing: 0, plannedAt: T1 }),
      runOf('live-1', { ongoing: 2, plannedAt: T1 }),
      runOf('latest-closed', { status: 'terminated', ongoing: 0, plannedAt: T3 }),
      runOf('live-2', { ongoing: 1, plannedAt: T2 }),
    ]),
  })
  assert.ok(mixed, '有 runs 时必须返回视图')
  assert.equal(mixed.fallback, false)
  assert.deepEqual(
    mixed.rows.map((row) => row.runId),
    ['live-2', 'live-1'],
    '只列 ongoing > 0 的 run，按 plannedAt 倒序；已收口的最新 run 不得混入',
  )
  assert.equal(mixed.rows.every((row) => row.hasOngoing), true)
  assert.equal(mixed.rows.some((row) => row.runId === 'latest-closed'), false)

  const none = activeRunRowsOf({
    snapshot: snapshotWithRuns([
      runOf('old', { status: 'terminated', ongoing: 0, plannedAt: T1 }),
      runOf('latest', { status: 'terminated', ongoing: 0, plannedAt: T3 }),
      runOf('mid', { status: 'terminated', ongoing: 0, plannedAt: T2 }),
    ]),
  })
  assert.ok(none, '没有进行中 run 时仍要返回最新一条')
  assert.equal(none.fallback, true)
  assert.deepEqual(none.rows.map((row) => row.runId), ['latest'], '全无进行中时只列最新一条')
  assert.equal(none.rows[0]?.hasOngoing, false)
})
