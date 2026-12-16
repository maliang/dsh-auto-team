/**
 * r72 先红证明：TaskTable 详情区渲染（R15 / R16）。
 *
 * 覆盖：
 *  - 有合法红证 → 展开详情渲染 data-detail-red-proof，含退出码（data-exit-ok）/命令/输出尾/时间，
 *    且位于绿门禁证据（data-gate-evidence）之后；
 *  - requireRedProof 为真但缺红证 → 渲染「未提交先红证明」缺失提示，不伪造命令/输出尾；
 *  - 旧快照（两字段缺席）→ 不渲染 data-detail-red-proof，不占位；
 *  - 有红证但未标 requireRedProof → 仍然渲染；
 *  - 命令/输出中的 HTML 被转义，不注入。
 *
 * 渲染方式同 test/r71-plain-summary-client.test.ts：仓库 devDependencies 没有 react-dom，
 * 用 Node 的 module.registerHooks 把 'react' 指到 data: 垫片、.tsx 用已安装的 typescript
 * transpileModule 转 ESM，再按 r71 的同一份纯函数 renderToStaticMarkup 把元素树序列化为 HTML。
 * 它验证「组件按给定 props 实际产出哪些 data-* 属性与文本」，不是真浏览器挂载/交互。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

import type { GateEvidence, PlanTask, RedProofEvidence, TaskStatus } from '../src/shared/types.ts'
import {
  buildTaskDetail,
  formatStamp,
  tailLines,
  taskDetailOf,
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

/** 与 test/r71-plain-summary-client.test.ts 同口径的静态渲染：函数组件 / Fragment / 宿主元素 / 文本。 */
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

const PROOF_AT = 1_767_000_000_000
const GATE_AT = 1_767_000_060_000

const RED: RedProofEvidence = {
  command: 'node --test test/x.test.ts',
  exitCode: 1,
  tail: 'TAP version 13\nnot ok 1 - x\n  expected 1 to equal 2',
  at: PROOF_AT,
}

const GREEN: GateEvidence = {
  taskId: 't1',
  command: 'pnpm typecheck && node --test test/x.test.ts',
  exitCode: 0,
  tail: 'ok 1 - x',
  artifacts: ['.auto-team/artifacts/t1.log'],
  at: GATE_AT,
}

function planTaskOf(id: string, status: TaskStatus, extra: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status,
    ...extra,
  }
}

function cardOf(task: PlanTask) {
  return buildTaskDetail(task, { roleName: '全栈工程师', messageCount: 0 })
}

function renderTask(task: PlanTask): string {
  return renderToStaticMarkup(
    TaskTable({ tasks: [cardOf(task)], expandedTaskId: task.id, onToggleTask: () => {} }),
  )
}

/** 取出某个 data-* 宿主元素的完整开标签（属性串）。 */
function openTagOf(html: string, hook: string): string | undefined {
  const match = new RegExp(`<[a-z]+[^>]*\\b${hook}\\b[^>]*>`).exec(html)
  return match?.[0]
}

/* ───────────────────────── R15：有红证 ───────────────────────── */

test('R15 有红证：展开详情渲染 data-detail-red-proof（退出码/命令/输出尾/时间），且排在绿门禁证据之后', () => {
  const task = planTaskOf('t1', 'done', {
    requireRedProof: true,
    redProof: { ...RED },
    evidence: { ...GREEN },
  })
  const panel = taskDetailOf(cardOf(task))
  assert.ok(panel.redProof, '前置：viewmodel 已投影红证')
  assert.equal(panel.redProof.exitText, '退出码 1')
  assert.equal(panel.redProof.exitOk, false)
  assert.equal(panel.redProof.command, RED.command)
  assert.equal(panel.redProof.tail, tailLines(RED.tail, 6).join('\n'))
  assert.equal(panel.redProof.atText, formatStamp(RED.at))

  const html = renderTask(task)
  const redTag = openTagOf(html, 'data-detail-red-proof')
  assert.ok(redTag, '必须渲染 data-detail-red-proof')
  assert.match(redTag!, /data-red-proof-missing="false"/, '有红证时不得标成缺失')
  assert.match(html, /<dt>红证<\/dt>/, '红证行有对应的 dt 标签')
  assert.match(html, /<span[^>]*data-red-proof-exit[^>]*data-exit-ok="false"[^>]*>退出码 1<\/span>/)
  assert.match(html, /<code[^>]*data-red-proof-command[^>]*>node --test test\/x\.test\.ts<\/code>/)
  assert.match(html, /<pre[^>]*data-red-proof-tail[^>]*>TAP version 13\nnot ok 1 - x\n {2}expected 1 to equal 2<\/pre>/)
  const atReg = new RegExp(`<span[^>]*data-red-proof-at[^>]*>${escapeHtml(formatStamp(PROOF_AT)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</span>`)
  assert.match(html, atReg, '红证时间与门禁证据同一格式（formatStamp）')

  const gateIndex = html.indexOf('data-gate-evidence')
  const redIndex = html.indexOf('data-detail-red-proof')
  assert.ok(gateIndex >= 0 && redIndex > gateIndex, '红证块必须紧跟绿门禁证据（门禁在前，红证在后）')
  assert.ok(html.indexOf('data-gate-evidence') < html.indexOf('data-gate-tail'), '前置：门禁证据本身已渲染')
})

test('R15 红证存在但未标 requireRedProof：仍渲染红证，missing=false', () => {
  const html = renderTask(planTaskOf('t1', 'done', { redProof: { ...RED }, evidence: { ...GREEN } }))
  const redTag = openTagOf(html, 'data-detail-red-proof')
  assert.ok(redTag, '有红证就必须展示，不依赖 requireRedProof 标记')
  assert.match(redTag!, /data-red-proof-missing="false"/)
  assert.match(html, /data-red-proof-command/)
  assert.ok(!html.includes('data-red-proof-missing>'), '有红证时不渲染缺失提示')
  assert.ok(!html.includes('未提交先红证明'))
})

test('红证输出尾为空字符串时仍保留 data-red-proof-tail 空节点，不伪造文本', () => {
  const html = renderTask(
    planTaskOf('t1', 'done', { requireRedProof: true, redProof: { ...RED, tail: '' }, evidence: { ...GREEN } }),
  )
  assert.match(html, /<pre[^>]*data-red-proof-tail[^>]*><\/pre>/)
  const redTag = openTagOf(html, 'data-detail-red-proof')
  assert.match(redTag!, /data-red-proof-missing="false"/)
})

/* ───────────────────────── R15：缺红证且要求 → 缺失提示 ───────────────────────── */

test('R15 缺红证但 requireRedProof：渲染缺失提示，不出现命令/退出码/输出尾', () => {
  const html = renderTask(planTaskOf('t1', 'rework', { requireRedProof: true, evidence: { ...GREEN } }))
  const redTag = openTagOf(html, 'data-detail-red-proof')
  assert.ok(redTag, 'requireRedProof=true 且缺红证时必须渲染缺失状态')
  assert.match(redTag!, /data-red-proof-missing="true"/)
  assert.match(html, /<span[^>]*data-red-proof-missing[^>]*>未提交先红证明<\/span>/)
  assert.ok(!html.includes('data-red-proof-exit'), '缺红证不得伪造退出码')
  assert.ok(!html.includes('data-red-proof-command'), '缺红证不得伪造命令')
  assert.ok(!html.includes('data-red-proof-tail'), '缺红证不得伪造输出尾')
  assert.ok(html.indexOf('data-gate-evidence') < html.indexOf('data-detail-red-proof'), '缺失行同样位于门禁证据之后')
})

/* ───────────────────────── R16：旧快照 ───────────────────────── */

test('R16 旧快照（无 requireRedProof / redProof）：不渲染 data-detail-red-proof，也不出现红证文案', () => {
  const html = renderTask(planTaskOf('t1', 'done', { evidence: { ...GREEN } }))
  assert.ok(html.includes('data-task-detail'), '前置：详情块确实展开了')
  assert.ok(html.includes('data-gate-evidence'), '前置：绿门禁证据照常渲染')
  assert.ok(!html.includes('data-detail-red-proof'), '旧快照不得渲染红证块')
  assert.ok(!html.includes('data-red-proof-'), '旧快照不得出现任何红证子钩子')
  assert.ok(!html.includes('红证'), '旧快照不得出现红证占位文案')
  assert.ok(!html.includes('未提交先红证明'))
})

test('R16 未要求且无红证（只有 evidence）：与旧快照一致，不渲染红证块', () => {
  const task = planTaskOf('t1', 'running', { evidence: { ...GREEN } })
  const html = renderTask(task)
  assert.ok(!html.includes('data-detail-red-proof'))
  assert.ok(!html.includes('data-red-proof-'))
})

test('requireRedProof=false 显式给出且无红证：不渲染红证块', () => {
  const html = renderTask(planTaskOf('t1', 'running', { requireRedProof: false }))
  assert.ok(!html.includes('data-detail-red-proof'))
})

/* ───────────────────────── 安全：转义 ───────────────────────── */

test('红证命令/输出尾/门禁命令中的 HTML 被转义，不注入标签', () => {
  const html = renderTask(
    planTaskOf('t1', 'done', {
      requireRedProof: true,
      redProof: { ...RED, command: 'node -e "throw <img src=x>"', tail: '<script>alert(1)</script>' },
      evidence: { ...GREEN, command: 'echo <b>x</b>' },
    }),
  )
  assert.ok(!html.includes('<script>alert(1)</script>'), '输出尾里的 script 标签必须被转义')
  assert.ok(!html.includes('<img src=x>'), '命令里的 img 标签必须被转义')
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(html.includes('&lt;img src=x&gt;'))
})
