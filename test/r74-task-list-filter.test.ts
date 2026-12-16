/**
 * r74 · 任务列表过滤独立验收（QA-u2）。
 *
 * 全部使用本文件自建的夹具（直接构造 TaskDetailView，不复用其它测试的 helper），覆盖：
 *  1. 14 个 TaskStatus 的归属：11 个进行中态 / done / cancelled / skipped（`Record<TaskStatus,…>`
 *     让类型检查负责「一态不漏」；上游交接写的「15 态」与当前 `src/shared/types.ts:16` 不符，以源码为准）；
 *  2. 混合状态：open 只列进行中、保计划顺序；有进行中时 done 为空；cancelled/skipped 不出现；
 *  3. 无进行中：只列 1 个最近 done；evidence.at 有限正数大者胜；缺失/非法回退计划索引靠后；时间相同后者胜；
 *  4. 环仍按全量 runProgressOf 口径（done/total/ratio 与列表过滤无关）；
 *  5. 空任务、全取消/全跳过不崩；
 *  6. TaskTable 真实渲染（React 垫片 + typescript 转 JSX，非 react-dom）：组头文案「进行中 / 最近完成」、
 *     空组不渲染、全部完成只出「最近完成 · 1」、cancelled/skipped 行不出现。
 *
 * 渲染方式说明：仓库没有 react-dom/react-dom/server，沿用 test/r71-plain-summary-client.test.ts 的
 * module.registerHooks 垫片；这里验证的是组件对给定 props 的真实产出（文本 + data-* 钩子），
 * 不是真浏览器挂载与交互。环境限制会在 QA 报告「未验证项」中写明。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

import type { TaskDetailView, TaskStatus } from '../src/shared/types.ts'
import {
  PROGRESS_RING_CIRCUMFERENCE,
  isOngoingTaskStatus,
  recentCompletedTaskOf,
  runProgressOf,
  taskOverviewOf,
} from '../src/client/viewmodel.ts'

/* ───────────────────────── 独立夹具 ───────────────────────── */

const CIRC = PROGRESS_RING_CIRCUMFERENCE

/**
 * 直接构造 TaskDetailView（不走 buildTaskDetail，避免与实现共用夹具逻辑）。
 * `at === undefined` 且未显式 `{ evidence: true }` 时没有 evidence 对象；
 * 显式 `{ evidence: true }` 可构造「evidence 在但 at 缺失」。
 */
function task(
  id: string,
  status: TaskStatus,
  at?: unknown,
  opts: { evidence?: boolean } = {},
): TaskDetailView {
  const view: TaskDetailView = {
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
  if (at !== undefined || opts.evidence === true) {
    view.evidence = {
      taskId: id,
      command: 'pnpm typecheck',
      exitCode: status === 'done' ? 0 : 1,
      tail: 'tail',
      artifacts: [],
      at: at as number,
    }
  }
  return view
}

function recentIdOf(tasks: readonly TaskDetailView[] | undefined): string | undefined {
  return recentCompletedTaskOf(tasks)?.id
}

/** 有限正数/有限数判定的窄断言：列表过滤后环的字段必须仍是有限数。 */
function assertAllFinite(values: readonly number[], label: string): void {
  for (const value of values) {
    assert.ok(Number.isFinite(value), `${label} 必须是有限数，实际 ${String(value)}`)
  }
}

/* ───────────────────────── 状态归属 ───────────────────────── */

const EXPECTED_GROUP: Record<TaskStatus, 'open' | 'done' | 'none'> = {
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
  cancelled: 'none',
  skipped: 'none',
}
const ALL_STATUSES = Object.keys(EXPECTED_GROUP) as TaskStatus[]

test('14 个 TaskStatus 全部核对：11 个进行中 / done / cancelled、skipped 两组都不出现', () => {
  assert.equal(ALL_STATUSES.length, 14, '当前 TaskStatus 共 14 态（上游「15 态」为笔误，以源码 union 为准）')
  assert.equal(ALL_STATUSES.filter((s) => EXPECTED_GROUP[s] === 'open').length, 11)

  for (const status of ALL_STATUSES) {
    const expected = EXPECTED_GROUP[status]
    assert.equal(isOngoingTaskStatus(status), expected === 'open', `${status}: isOngoingTaskStatus 口径错误`)

    const overview = taskOverviewOf([task('only', status)])
    assert.deepEqual(
      overview.groups.open.map((row) => row.id),
      expected === 'open' ? ['only'] : [],
      `${status}: open 组归属错误`,
    )
    assert.deepEqual(
      overview.groups.done.map((row) => row.id),
      expected === 'done' ? ['only'] : [],
      `${status}: done 组归属错误`,
    )
  }

  // 非法/缺省状态按「非 done/cancelled/skipped」字面视为进行中（不得抛错）
  assert.equal(isOngoingTaskStatus(undefined), true)
  assert.equal(isOngoingTaskStatus(null), true)
  assert.equal(isOngoingTaskStatus('some-future-status'), true)
})

test('混合状态：open 只列 11 种进行中态并保持计划顺序；有进行中时 done 组为空；cancelled/skipped 不出现', () => {
  const mixed = [
    task('m01', 'cancelled'),
    task('m02', 'running'),
    task('m03', 'done', 500),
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
    task('m15', 'done', 900),
  ]
  const overview = taskOverviewOf(mixed)

  assert.deepEqual(
    overview.groups.open.map((row) => row.id),
    ['m02', 'm04', 'm06', 'm07', 'm08', 'm09', 'm10', 'm11', 'm12', 'm13', 'm14'],
    'open 组必须只含 11 个进行中态，且严格保持计划索引顺序',
  )
  assert.deepEqual(overview.groups.done, [], '存在进行中任务时 done 组必须为空（即使有更晚完成的 done）')

  const visibleIds = new Set([...overview.groups.open, ...overview.groups.done].map((row) => row.id))
  for (const hidden of ['m01', 'm05', 'm03', 'm15']) {
    assert.equal(visibleIds.has(hidden), false, `${hidden} 不得出现在任何分组`)
  }

  // 环仍按全量：2 done / 13 total（cancelled、skipped 不进分母），列表只有 11 行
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
  assert.equal(overview.groups.open.length, 11)
})

/* ───────────────────────── 最近完成判定 ───────────────────────── */

test('无进行中：done 组只放 1 个最近完成；evidence.at 大者胜（胜过更靠后的计划索引）', () => {
  const recentTasks = [task('d1', 'done', 100), task('d2', 'done', 300), task('d3', 'done', 200)]
  assert.equal(recentIdOf(recentTasks), 'd2')
  const overview = taskOverviewOf(recentTasks)
  assert.deepEqual(overview.groups.open, [])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['d2'])
  assert.equal(overview.groups.done.length, 1)

  // 返回的是原始任务对象（后续按 identity 取 row），不是克隆
  const d2 = recentTasks[1]
  assert.equal(recentCompletedTaskOf(recentTasks), d2)

  // 只要有一个有限正数时间，就优先于后面没有时间的 done
  assert.equal(recentIdOf([task('a', 'done', 5), task('b', 'done'), task('c', 'done')]), 'a')
})

test('最近完成回退：evidence.at 缺失/非法一律视为没有时间，按计划索引靠后者胜', () => {
  const invalidTimes: Array<[string, unknown]> = [
    ['0', 0],
    ['负数', -5],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['非数字字符串', '999'],
    ['null', null],
    ['evidence.at 缺失', undefined],
  ]
  for (const [label, bad] of invalidTimes) {
    // 三个 done 都「没有有效时间」：a 无 evidence，b 带非法 at，c 无 evidence → 索引最后的 c 胜
    const allInvalid = [task('a', 'done'), task('b', 'done', bad, { evidence: true }), task('c', 'done')]
    assert.equal(recentIdOf(allInvalid), 'c', `全部${label}：应回退计划索引，选最后一个 done`)
    assert.deepEqual(
      taskOverviewOf(allInvalid).groups.done.map((row) => row.id),
      ['c'],
      `全部${label}：done 组必须是计划索引靠后的 c`,
    )

    // 只有 b 的时间非法、a 有有效时间 10 → a 胜（非法值不得被当作 0/较大时间）
    const oneValid = [
      task('a', 'done', 10),
      task('b', 'done', bad, { evidence: true }),
      task('c', 'done', undefined, { evidence: true }),
    ]
    assert.equal(recentIdOf(oneValid), 'a', `${label}：不得压过有限正数 evidence.at=10`)
  }

  // 特别钉住：Infinity 不是有限正数，不能压过 10；NaN 也不能
  assert.equal(recentIdOf([task('a', 'done', 10), task('b', 'done', Infinity)]), 'a')
  assert.equal(recentIdOf([task('a', 'done', 10), task('b', 'done', NaN)]), 'a')

  // 有 evidence 但 at 字段根本没有（undefined）也按没有时间处理
  assert.equal(recentIdOf([task('a', 'done', 7), task('b', 'done', undefined, { evidence: true })]), 'a')
})

test('最近完成 tie-break：evidence.at 相等时回退计划索引，靠后者胜', () => {
  assert.equal(recentIdOf([task('t1', 'done', 500), task('t2', 'done', 500), task('t3', 'done', 500)]), 't3')
  assert.equal(recentIdOf([task('x', 'done', 42), task('y', 'done', 42)]), 'y')
  const overview = taskOverviewOf([task('x', 'done', 42), task('y', 'done', 42)])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['y'])
})

test('最近完成只在 done 里挑：cancelled/skipped/running/gate 带更大的 evidence.at 也不参与', () => {
  const withOngoing = [
    task('d1', 'done', 50),
    task('c1', 'cancelled', 9999),
    task('s1', 'skipped', 8888),
    task('r1', 'running', 7777),
    task('g1', 'gate', 6666),
    task('d2', 'done', 60),
  ]
  assert.equal(recentIdOf(withOngoing), 'd2')
  const overview = taskOverviewOf(withOngoing)
  assert.deepEqual(overview.groups.open.map((row) => row.id), ['r1', 'g1'], '有 running/gate 时只列进行中')
  assert.deepEqual(overview.groups.done, [], '有进行中时 done 组为空')

  // 没有进行中、只有 done + cancelled/skipped：done 组只放最近 done（d2），终态两种不出现
  const terminalMix = [
    task('d1', 'done', 50),
    task('c1', 'cancelled', 9999),
    task('s1', 'skipped', 8888),
    task('d2', 'done', 60),
  ]
  assert.equal(recentIdOf(terminalMix), 'd2')
  const onlyDone = taskOverviewOf(terminalMix)
  assert.deepEqual(onlyDone.groups.open, [])
  assert.deepEqual(onlyDone.groups.done.map((row) => row.id), ['d2'])
  const visible = [...onlyDone.groups.open, ...onlyDone.groups.done].map((row) => row.id)
  assert.equal(visible.includes('c1'), false)
  assert.equal(visible.includes('s1'), false)
  assert.equal(onlyDone.done, 2)
  assert.equal(onlyDone.total, 2)
  assert.equal(onlyDone.cancelled, 1)
  assert.equal(onlyDone.ratio, 1)
  assert.equal(onlyDone.text, '2/2')
})

/* ───────────────────────── 环 / 边界 ───────────────────────── */

test('环仍按全量：2 done + 1 running + 1 cancelled + 1 skipped → 2/3、ratio=2/3、列表只 1 行', () => {
  const tasks = [
    task('d1', 'done', 10),
    task('d2', 'done', 20),
    task('d3', 'running'),
    task('c1', 'cancelled'),
    task('s1', 'skipped'),
  ]
  const overview = taskOverviewOf(tasks)
  assert.equal(overview.done, 2)
  assert.equal(overview.total, 3, 'total 排除 cancelled/skipped，但不因列表过滤而减少')
  assert.equal(overview.cancelled, 1)
  assert.equal(overview.ratio, 2 / 3)
  assert.equal(overview.text, '2/3')
  assert.ok(Math.abs(overview.dashOffset - CIRC * (1 - 2 / 3)) < 1e-9)
  assert.deepEqual(overview.groups.open.map((row) => row.id), ['d3'])
  assert.deepEqual(overview.groups.done, [])

  const full = runProgressOf(tasks)
  assert.equal(overview.done, full.done)
  assert.equal(overview.total, full.total)
  assert.equal(overview.cancelled, full.cancelled)
  assert.equal(overview.ratio, full.ratio)
  assert.deepEqual({ done: overview.done, total: overview.total, ratio: overview.ratio, cancelled: overview.cancelled }, full)
})

test('全部完成：环 3/3、dashOffset=0，列表仍只出最近完成 1 行', () => {
  const tasks = [
    task('d1', 'done', 10),
    task('d2', 'done', 30),
    task('d3', 'done', 20),
    task('c1', 'cancelled'),
  ]
  const overview = taskOverviewOf(tasks)
  assert.equal(overview.done, 3)
  assert.equal(overview.total, 3)
  assert.equal(overview.cancelled, 1)
  assert.equal(overview.ratio, 1)
  assert.equal(overview.text, '3/3')
  assert.equal(overview.dashOffset, 0)
  assert.deepEqual(overview.groups.open, [])
  assert.deepEqual(overview.groups.done.map((row) => row.id), ['d2'])
  assert.equal(overview.groups.done.length, 1)
})

test('全取消/全跳过：两组皆空、环 0、无 NaN/Infinity；空任务 0/0 不崩', () => {
  const allCancelled = taskOverviewOf([
    task('c1', 'cancelled'),
    task('c2', 'cancelled'),
    task('s1', 'skipped'),
  ])
  assert.deepEqual(allCancelled.groups, { open: [], done: [] })
  assert.equal(allCancelled.done, 0)
  assert.equal(allCancelled.total, 0)
  assert.equal(allCancelled.cancelled, 2)
  assert.equal(allCancelled.ratio, 0)
  assert.equal(allCancelled.text, '取消 2')
  assert.ok(Math.abs(allCancelled.dashOffset - CIRC) < 1e-9)
  assert.match(allCancelled.ariaLabel, /全部被取消/)
  assertAllFinite([allCancelled.done, allCancelled.total, allCancelled.cancelled, allCancelled.ratio, allCancelled.dashOffset], '全取消')

  const onlySkipped = taskOverviewOf([task('s1', 'skipped')])
  assert.deepEqual(onlySkipped.groups, { open: [], done: [] })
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
  assert.equal(recentCompletedTaskOf([]), undefined)
  assert.equal(recentCompletedTaskOf(undefined), undefined)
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

test('TaskTable 渲染（混合状态）：只出「进行中 · N」组，done/cancelled/skipped 行不出现', () => {
  const markup = renderTable([
    task('done-1', 'done', 500),
    task('run-1', 'running'),
    task('cancel-1', 'cancelled'),
    task('skip-1', 'skipped'),
    task('gate-1', 'gate'),
  ])
  assert.equal(markup.includes('data-task-group="open"'), true)
  assert.equal(markup.includes('data-task-group="done"'), false, '有进行中任务时不得渲染「最近完成」组')
  assert.equal(markup.includes('进行中 · 2'), true, '组头文案必须是「进行中 · 2」')
  assert.equal(markup.includes('最近完成'), false, 'done 组为空时文案与组头都不出现')
  assert.equal(markup.includes('进行中 · 0'), false)
  assert.deepEqual(renderedRowIds(markup), ['run-1', 'gate-1'], '只渲染进行中行并保持计划顺序')
})

test('TaskTable 渲染（全部完成）：只出「最近完成 · 1」且只渲染最近 done 一行，无「进行中 · 0」', () => {
  const markup = renderTable([
    task('done-1', 'done', 100),
    task('done-2', 'done', 300),
    task('done-3', 'done', 200),
  ])
  assert.equal(markup.includes('data-task-group="done"'), true)
  assert.equal(markup.includes('data-task-group="open"'), false)
  assert.equal(markup.includes('最近完成 · 1'), true, '组头文案必须是「最近完成 · 1」')
  assert.equal(markup.includes('进行中'), false, '空 open 组连组头都不能渲染')
  assert.deepEqual(renderedRowIds(markup), ['done-2'], '只渲染 evidence.at 最大的那一个 done')
})

test('TaskTable 渲染（全取消/全跳过/空任务）：空组不渲染、空任务走空态，不崩', () => {
  const empty = renderTable([])
  assert.equal(empty.includes('data-empty'), true, '空任务应走 EmptyState')
  assert.equal(empty.includes('尚未生成计划'), true)
  assert.equal(empty.includes('data-task-group'), false)
  assert.equal(empty.includes('进行中'), false)
  assert.equal(empty.includes('最近完成'), false)

  const none = renderTable([task('c-1', 'cancelled'), task('s-1', 'skipped')])
  assert.equal(none.includes('data-task-group'), false, '两组都空时不得渲染任何分组')
  assert.equal(none.includes('data-task-row'), false, 'cancelled/skipped 行不得渲染')
  assert.equal(none.includes('进行中'), false)
  assert.equal(none.includes('最近完成'), false)
  assert.equal(none.trim(), '', '两组都空时 TaskTable 返回空片段（不渲染分组列表）')
})

test('TaskTable 源码契约：GROUP_LABEL 为 进行中/最近完成，空组在 map 之前被过滤', () => {
  const code = readFileSync(new URL('../src/client/views/TaskTable.tsx', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.match(code, /open:\s*'进行中'/, 'GROUP_LABEL.open 必须是「进行中」')
  assert.match(code, /done:\s*'最近完成'/, 'GROUP_LABEL.done 必须是「最近完成」')
  assert.equal(/open:\s*'未完成'/.test(code), false, '旧组头文案「未完成」不得回流')
  assert.equal(/done:\s*'已完成'/.test(code), false, '旧组头文案「已完成」不得回流')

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
})
