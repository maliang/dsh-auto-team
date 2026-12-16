/**
 * r71（QA 验收）：客户端「任务结束大白话总结」—— viewmodel 计算 + TaskTable 渲染。
 *
 * 覆盖 AC：
 *  (e) taskRowOf / taskDetailOf：终态任务有 plainSummary（成员自述优先，缺省用终态模板）；
 *      非终态任务行不给 plainSummary、详情不伪造总结；非终态已有真实总结时详情投影该总结。
 *  (e) TaskTable 渲染出 data-task-plain-summary 与 data-detail-plain-summary（有值才渲染）。
 *  r7 返工回归：PanelSnapshot.tasks 里的自定义 plainSummary 经
 *      buildRunDetail({snapshot}) → buildTaskDetail → taskRowOf/taskDetailOf
 *      必须是成员自述，而不是通用模板（buildTaskDetail 去掉 plainSummary 透传 → 红）。
 *
 * 关于渲染方式（QA 说明）：仓库 devDependencies **没有** react-dom（也没有 react-dom/server），
 * 现有测试里没有任何 renderToStaticMarkup 实现。所以这里用 Node 的 module.registerHooks：
 *   - resolve：把 'react' 指到一个 data: 模块垫片（createElement / Fragment / useState 等
 *     最小实现，足够 TaskTable 的纯静态渲染）；
 *   - load：把 .tsx 用仓库已安装的 typescript.transpileModule 转成 ESM（经典 JSX → React.createElement）；
 * 再把元素树按「调用函数组件、展开 Fragment、字符串化宿主元素」序列化成 HTML 字符串。
 * 它验证的是「组件按给定 props 实际产出哪些 data-* 属性与文本」，**不是**真浏览器挂载/交互。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

import type { PanelSnapshot, PlanStatus, PlanTask, TaskStatus } from '../src/shared/types.ts'
import { plainSummaryOf } from '../src/shared/plain-summary.ts'
import {
  buildRunDetail,
  buildTaskDetail,
  taskDetailOf,
  taskRowOf,
  type TaskCardSource,
} from '../src/client/viewmodel.ts'

/* ───────────────────────── 极小 React 垫片 + .tsx 加载器 ───────────────────────── */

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
 * 把 TaskTable 产出的元素树序列化成 HTML 字符串。只支持本测试用到的子集：
 * 函数组件（每次调用前重置 hook 槽位）、Fragment、宿主元素、字符串/数字/数组。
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

/* ───────────────────────── 夹具 ───────────────────────── */

function planTaskOf(id: string, title: string, status: TaskStatus, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status,
    ...extra,
  }
}

function cardOf(task: PlanTask): TaskCardSource {
  return buildTaskDetail(task, { roleName: '全栈工程师', messageCount: 0 })
}

function snapshotOf(tasks: PlanTask[], over: Record<string, unknown> = {}): PanelSnapshot {
  return {
    enabled: true,
    runId: 'run-1',
    planStatus: 'dispatching' as PlanStatus,
    tasks,
    members: [],
    messages: [],
    roles: [{ id: 'dev', name: '全栈工程师' }],
    activity: [],
    ...over,
  } as unknown as PanelSnapshot
}

const NON_TERMINAL: TaskStatus[] = ['pending', 'blocked', 'ready', 'running', 'paused', 'gate', 'review', 'rework', 'waiting']

/* ───────────────────────── (e) viewmodel 计算 ───────────────────────── */

test('(e) taskRowOf / taskDetailOf：终态有成员自述时归一化后用自述（不是通用模板）', () => {
  const source = cardOf(planTaskOf('t1', '修登录', 'done', { plainSummary: '  把登录  修好了\n并补了测试  ' }))
  const row = taskRowOf(source, false)
  const panel = taskDetailOf(source)
  assert.equal(row.plainSummary, '把登录 修好了 并补了测试', '行视图取成员自述并归一化')
  assert.equal(panel.plainSummary, '把登录 修好了 并补了测试', '详情视图取成员自述并归一化')
  assert.notEqual(row.plainSummary, plainSummaryOf({ title: '修登录', status: 'done' }), '不能是通用模板')
  assert.notEqual(panel.plainSummary, plainSummaryOf({ title: '修登录', status: 'done' }), '不能是通用模板')
})

test('(e) taskRowOf / taskDetailOf：终态任务没有成员自述时用终态模板（含标题）', () => {
  const cases: Array<{ status: TaskStatus; extra: Partial<PlanTask>; expected: string }> = [
    { status: 'done', extra: {}, expected: '任务「修登录」已经做完了。' },
    { status: 'failed', extra: {}, expected: '任务「修登录」没有做成，需要人工看一下。' },
    { status: 'cancelled', extra: {}, expected: '任务「修登录」被取消了。' },
    { status: 'cancelled', extra: { cancelledBy: 'upstream' }, expected: '任务「修登录」没有执行，因为前面的任务没做成。' },
    { status: 'skipped', extra: {}, expected: '任务「修登录」跳过了，没有执行。' },
    { status: 'interrupted', extra: {}, expected: '任务「修登录」中途断了，没有跑完。' },
  ]
  for (const { status, extra, expected } of cases) {
    const source = cardOf(planTaskOf('t1', '修登录', status, extra))
    assert.equal(taskRowOf(source, false).plainSummary, expected, `${status}${extra.cancelledBy ? `(${extra.cancelledBy})` : ''} 行模板`)
    assert.equal(taskDetailOf(source).plainSummary, expected, `${status}${extra.cancelledBy ? `(${extra.cancelledBy})` : ''} 详情模板`)
  }
  // 写错模板（删掉终态模板分支 / 改文案）时上面断言必红。
})

test('(e) taskRowOf / taskDetailOf：非终态任务不伪造总结（盘上无总结时两个视图都没有 plainSummary）', () => {
  for (const status of NON_TERMINAL) {
    const source = cardOf(planTaskOf('t1', `任务-${status}`, status))
    assert.equal(taskRowOf(source, false).plainSummary, undefined, `非终态 ${status} 的行不得有总结`)
    assert.equal(taskDetailOf(source).plainSummary, undefined, `非终态 ${status} 的详情不得伪造总结`)
  }
})

test('(e) taskDetailOf 投影非终态任务已有的真实总结，而 taskRowOf 仍不给行加总结', () => {
  const source = cardOf(planTaskOf('t1', '修登录', 'running', { plainSummary: '  还在改登录页  ' }))
  assert.equal(taskRowOf(source, false).plainSummary, undefined, '行只对终态任务展示总结')
  assert.equal(taskDetailOf(source).plainSummary, '还在改登录页', '详情不丢已有总结，并归一化')
})

/* ───────────────────────── (e) TaskTable 渲染 ───────────────────────── */

test('(e) TaskTable：终态行渲染 data-task-plain-summary，展开详情渲染 data-detail-plain-summary', () => {
  const views = [
    cardOf(planTaskOf('t1', '修登录', 'done', { plainSummary: '登录页已经修好' })),
    cardOf(planTaskOf('t2', '改支付', 'running')),
  ]
  const html = renderToStaticMarkup(
    TaskTable({ tasks: views, expandedTaskId: 't1', onToggleTask: () => {} }),
  )

  const rowMatch = /<span[^>]*data-task-plain-summary[^>]*>总结：登录页已经修好<\/span>/.exec(html)
  assert.ok(rowMatch, '终态任务行必须有 data-task-plain-summary 的总结 span')
  assert.match(rowMatch![0], /title="登录页已经修好"/, '总结节点带 title 悬停全文')
  assert.ok(html.includes('data-task-line="note"'), '总结 span 复用行内 note 钩子')

  const detailMatch = /<p[^>]*data-detail-plain-summary[^>]*>一句话总结：登录页已经修好<\/p>/.exec(html)
  assert.ok(detailMatch, '展开详情必须有 data-detail-plain-summary 的一句话总结')

  assert.equal(plainSummaryOf({ title: '修登录', status: 'done' }), '任务「修登录」已经做完了。')
  assert.ok(!html.includes('任务「修登录」已经做完了。'), '成员自述存在时不得再渲染通用模板')
})

test('(e) TaskTable：终态任务没有自述时渲染终态模板', () => {
  const html = renderToStaticMarkup(
    TaskTable({
      tasks: [cardOf(planTaskOf('t1', '修登录', 'failed'))],
      onToggleTask: () => {},
    }),
  )
  assert.match(html, /<span[^>]*data-task-plain-summary[^>]*>总结：任务「修登录」没有做成，需要人工看一下。<\/span>/)
})

test('(e) TaskTable：非终态任务 + 无总结时，行与展开详情都不渲染总结节点', () => {
  const html = renderToStaticMarkup(
    TaskTable({
      tasks: [cardOf(planTaskOf('t2', '改支付', 'running'))],
      expandedTaskId: 't2',
      onToggleTask: () => {},
    }),
  )
  assert.ok(html.includes('data-task-detail'), '前置：详情块确实展开了')
  assert.ok(!html.includes('data-task-plain-summary'), '非终态行不得渲染总结')
  assert.ok(!html.includes('data-detail-plain-summary'), '非终态详情不得渲染总结')
  assert.ok(!html.includes('一句话总结'), '非终态详情不得出现总结文案')
})

test('(e) TaskTable：非终态任务已有真实总结时，详情渲染总结但行不渲染', () => {
  const html = renderToStaticMarkup(
    TaskTable({
      tasks: [cardOf(planTaskOf('t2', '改支付', 'running', { plainSummary: '还在改支付流程' }))],
      expandedTaskId: 't2',
      onToggleTask: () => {},
    }),
  )
  assert.match(html, /<p[^>]*data-detail-plain-summary[^>]*>一句话总结：还在改支付流程<\/p>/)
  assert.ok(!html.includes('data-task-plain-summary'), '非终态行不得渲染总结')
})

/* ───────────────────────── r7 返工回归：buildTaskDetail 透传自述 ───────────────────────── */

test('r7 回归：buildRunDetail({snapshot}) → buildTaskDetail → taskRowOf/taskDetailOf 保留成员自述 plainSummary（非模板）', () => {
  const template = plainSummaryOf({ title: '修登录', status: 'done' })
  assert.equal(template, '任务「修登录」已经做完了。')

  const detail = buildRunDetail({
    snapshot: snapshotOf([planTaskOf('t1', '修登录', 'done', { plainSummary: '成员说的 大白话总结' })]),
  })
  assert.ok(detail, '前置：buildRunDetail 必须由快照生成 RunDetailView')
  const taskView = detail.tasks[0]
  assert.equal(taskView.plainSummary, '成员说的 大白话总结', 'buildTaskDetail 必须把 task.plainSummary 透传进卡片来源')

  const row = taskRowOf(taskView, false)
  const panel = taskDetailOf(taskView)
  assert.equal(row.plainSummary, '成员说的 大白话总结', '行视图必须是成员自述')
  assert.notEqual(row.plainSummary, template, '行视图不得回落成通用模板（去掉 buildTaskDetail 透传 → 红）')
  assert.equal(panel.plainSummary, '成员说的 大白话总结', '详情视图必须是成员自述')
  assert.notEqual(panel.plainSummary, template, '详情视图不得回落成通用模板（去掉 buildTaskDetail 透传 → 红）')

  // 同一快照再走一次 TaskTable：渲染出的也必须是自述而非模板。
  const html = renderToStaticMarkup(
    TaskTable({ tasks: detail.tasks, expandedTaskId: 't1', onToggleTask: () => {} }),
  )
  assert.match(html, /data-task-plain-summary[^>]*title="成员说的 大白话总结"/)
  assert.match(html, /<p[^>]*data-detail-plain-summary[^>]*>一句话总结：成员说的 大白话总结<\/p>/)
  assert.ok(!html.includes(template), '整张任务表都不得渲染该终态任务的通用模板')
})
