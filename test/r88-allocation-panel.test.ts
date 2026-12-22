/**
 * r88 t3：分配模式（solo / team）在面板与快照里的可见性。
 *
 * 守的是「宿主记录 → 快照/历史详情 → 视图模型 → run 头徽标」这一条链：
 *  ① PanelSnapshot（bridge）与 RunDetailView（library）透出 allocation / allocationReason；
 *     旧 run 没有这两个字段时字段**缺席**（不是 undefined 值、不补猜默认）；
 *  ② runHeadOf 生成标签（solo = 单 agent · 串行，team = 多 agent · 并行），理由进 title；
 *  ③ buildRunDetail 从快照把两个字段透传进详情；
 *  ④ RunHeader 在 run 头渲染 data-run-allocation 徽标，旧 run 不渲染；
 *  ⑤ styles.ts 的徽标样式只用宿主 token，且 font 用简写（不写 font-size）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { createBridge, type Bridge, type BridgeDeps } from '../src/host/bridge.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { RUN_STATE_VERSION, RunsStore, type RunState } from '../src/host/store.ts'
import { runDetailOf } from '../src/host/library.ts'
import {
  ALLOCATION_LABELS,
  allocationBadgeOf,
  buildRunDetail,
  runHeadOf,
} from '../src/client/viewmodel.ts'
import type { AllocationMode, PanelSnapshot, Plan, PlanTask, RunDetailView } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const NOW = 1_700_000_000_000
const SESSION = 'sess-r88-panel'

/* ───────────────────────────── 夹具 ───────────────────────────── */

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'exit 0',
    status: 'pending',
    ...over,
  }
}

function stateOf(planOver: Partial<Plan> = {}): RunState {
  return {
    version: RUN_STATE_VERSION,
    plannedAt: NOW,
    messages: [],
    bindings: [],
    routeAudits: [],
    plan: {
      runId: 'run-r88',
      sessionId: SESSION,
      createdAt: NOW,
      status: 'draft',
      tasks: [taskOf('t1')],
      maxConcurrent: 1,
      ...planOver,
    },
  }
}

function setupBridge(): { bridge: Bridge; store: RunsStore } {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r88-'))
  const store = new RunsStore(join(dir, 'runs'))
  const skillsDir = join(dir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  const roles = createRoleRepo({ dir: join(dir, 'roles'), skillsDir, now: () => NOW })
  roles.seed()
  const deps: BridgeDeps = {
    store,
    roles,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async () => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: false }),
    applyReceipt: (state) => state,
    sendMessage: async () => ({ ok: true }),
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => NOW,
  }
  return { bridge: createBridge(deps), store }
}

/** 旧快照 / 详情夹具：RunDetailView 的必填字段给齐，allocation 相关字段可选。 */
function snapshotOf(extra: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    enabled: true,
    runId: 'run-r88',
    planStatus: 'draft',
    tasks: [taskOf('t1')],
    members: [],
    messages: [],
    roles: [{ id: 'dev', name: '开发' }],
    ...extra,
  } as PanelSnapshot
}

function detailOf(extra: Partial<RunDetailView> = {}): RunDetailView {
  return {
    runId: 'run-r88',
    sessionId: SESSION,
    planStatus: 'draft',
    usage: { source: 'unavailable', text: '不可得' },
    duration: { state: 'unavailable', text: '不可得' },
    roles: [],
    tasks: [],
    flow: { nodes: [], edges: [], columns: 0, rows: 0 },
    ...extra,
  }
}

/* ───────────────── ① 宿主投影：bridge 快照 + library 详情 ───────────────── */

test('r88 快照：新 run 透出 allocation / allocationReason', () => {
  const { bridge, store } = setupBridge()
  store.save(stateOf({ allocation: 'solo', allocationReason: '只有 1 张任务卡：按 solo 分配' }))
  const snap = bridge.snapshot(SESSION)
  assert.equal(snap.allocation, 'solo')
  assert.equal(snap.allocationReason, '只有 1 张任务卡：按 solo 分配')

  store.save(
    stateOf({
      runId: 'run-team',
      createdAt: NOW + 1000,
      allocation: 'team',
      allocationReason: '涉及 2 个角色（dev、qa）：按 team 分配',
      maxConcurrent: 3,
    }),
  )
  const team = bridge.snapshot(SESSION)
  assert.equal(team.runId, 'run-team')
  assert.equal(team.allocation, 'team')
  assert.equal(team.allocationReason, '涉及 2 个角色（dev、qa）：按 team 分配')
})

test('r88 快照：旧 run 没有 allocation 字段 → 快照不写这两个字段', () => {
  const { bridge, store } = setupBridge()
  store.save(stateOf())
  const snap = bridge.snapshot(SESSION)
  assert.equal('allocation' in snap, false, '旧 run 不许补写 allocation')
  assert.equal('allocationReason' in snap, false, '旧 run 不许补写 allocationReason')
})

test('r88 快照：allocation 有值但理由为空串时，只透出 allocation，不写空理由', () => {
  const { bridge, store } = setupBridge()
  store.save(stateOf({ allocation: 'solo', allocationReason: '   ' }))
  const snap = bridge.snapshot(SESSION)
  assert.equal(snap.allocation, 'solo')
  assert.equal('allocationReason' in snap, false, '空白理由不是记录，不得写成空串')
})

test('r88 历史详情：library.runDetailOf 透出 allocation / allocationReason，旧 run 字段缺席', () => {
  const withAllocation = runDetailOf(
    stateOf({ allocation: 'team', allocationReason: '两条独立变更可并行' }),
    NOW + 1000,
  )
  assert.equal(withAllocation.allocation, 'team')
  assert.equal(withAllocation.allocationReason, '两条独立变更可并行')

  const legacy = runDetailOf(stateOf(), NOW + 1000)
  assert.equal('allocation' in legacy, false)
  assert.equal('allocationReason' in legacy, false)
})

/* ───────────────── ② 视图模型：标签 / title / 透传 ───────────────── */

test('r88 标签文案唯一来源：solo=单 agent · 串行，team=多 agent · 并行', () => {
  assert.equal(ALLOCATION_LABELS.solo, '单 agent · 串行')
  assert.equal(ALLOCATION_LABELS.team, '多 agent · 并行')
  const solo = allocationBadgeOf('solo', '只有 1 张任务卡')
  assert.deepEqual(solo, { allocation: 'solo', label: '单 agent · 串行', title: '只有 1 张任务卡' })
  const team = allocationBadgeOf('team', '  涉及 2 个角色  ')
  assert.deepEqual(team, { allocation: 'team', label: '多 agent · 并行', title: '涉及 2 个角色' })
})

test('r88 标签边界：缺 allocation / 非法值不生成徽标；理由缺省时 title 退回标签', () => {
  assert.equal(allocationBadgeOf(undefined, '只有理由没有模式'), undefined)
  assert.equal(allocationBadgeOf('auto' as AllocationMode, '非法值'), undefined)
  assert.equal(allocationBadgeOf('solo', undefined)?.title, '分配模式：单 agent · 串行')
  assert.equal(allocationBadgeOf('team', '   ')?.title, '分配模式：多 agent · 并行')
})

test('r88 runHeadOf：透传标签，理由进 title；旧详情无徽标', () => {
  const solo = runHeadOf(detailOf({ allocation: 'solo', allocationReason: '单卡串行' }))
  assert.deepEqual(solo.allocationBadge, {
    allocation: 'solo',
    label: '单 agent · 串行',
    title: '单卡串行',
  })
  const team = runHeadOf(detailOf({ allocation: 'team', allocationReason: '写域不冲突可并行' }))
  assert.equal(team.allocationBadge?.label, '多 agent · 并行')
  assert.equal(team.allocationBadge?.title, '写域不冲突可并行')
  assert.equal(runHeadOf(detailOf()).allocationBadge, undefined)
})

test('r88 buildRunDetail：快照的 allocation / allocationReason 透传进详情，旧快照不写字段', () => {
  const full = buildRunDetail({
    snapshot: snapshotOf({ allocation: 'team', allocationReason: '多角色协作' }),
  })
  assert.equal(full?.allocation, 'team')
  assert.equal(full?.allocationReason, '多角色协作')
  const head = runHeadOf(full as RunDetailView)
  assert.equal(head.allocationBadge?.allocation, 'team')
  assert.equal(head.allocationBadge?.title, '多角色协作')

  const legacy = buildRunDetail({ snapshot: snapshotOf() })
  assert.equal(legacy !== null, true)
  assert.equal('allocation' in (legacy as RunDetailView), false)
  assert.equal('allocationReason' in (legacy as RunDetailView), false)
  assert.equal(runHeadOf(legacy as RunDetailView).allocationBadge, undefined)
})

test('r88 buildRunDetail：快照只带理由不带合法 allocation 时不生成徽标', () => {
  const detail = buildRunDetail({ snapshot: snapshotOf({ allocationReason: '旧字段' }) })
  assert.equal(detail?.allocation, undefined)
  assert.equal(detail?.allocationReason, '旧字段', '理由原样透传')
  assert.equal(runHeadOf(detail as RunDetailView).allocationBadge, undefined)
})

/* ───────────────── ③ RunHeader 真实元素树 + 样式 ───────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>

interface HostNode {
  type: string
  props: Record<string, unknown>
}

function loadRunHeader(): (props: Record<string, unknown>) => unknown {
  const file = join(ROOT, 'src/client/views/RunHeader.tsx')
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
    if (id === 'react') return { createElement: react.createElement, Fragment: react.Fragment }
    if (id.startsWith('.')) return require(join(dirname(file), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.RunHeader as (props: Record<string, unknown>) => unknown
}

const RunHeader = loadRunHeader()

function elementsOf(node: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, out)
    return out
  }
  if (node === null || node === undefined || typeof node !== 'object') return out
  const el = node as { type?: unknown; props?: Record<string, unknown> }
  if (!el.props) return out
  if (typeof el.type === 'function') {
    elementsOf((el.type as (props: Record<string, unknown>) => unknown)(el.props), out)
    return out
  }
  if (typeof el.type === 'string') out.push({ type: el.type, props: el.props })
  elementsOf(el.props.children, out)
  return out
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  const el = node as { props?: Record<string, unknown> }
  return el.props ? textOf(el.props.children) : ''
}

test('r88 RunHeader：渲染 data-run-allocation 徽标，文案与 title 来自 runHeadOf', () => {
  const detail = detailOf({ allocation: 'team', allocationReason: '两个独立变更可并行' })
  const tree = elementsOf(RunHeader({ detail, inflight: 'idle' }))
  const badges = tree.filter((node) => 'data-run-allocation' in node.props)
  assert.equal(badges.length, 1, '有 allocation 时恰渲染一枚徽标')
  assert.equal(badges[0].type, 'span')
  assert.equal(badges[0].props['data-run-allocation'], 'team')
  assert.equal(badges[0].props.title, '两个独立变更可并行')
  assert.equal(textOf(badges[0].props.children), '多 agent · 并行')
})

test('r88 RunHeader：旧 run（无 allocation）不渲染徽标；solo 文案与理由正确', () => {
  const legacy = elementsOf(RunHeader({ detail: detailOf(), inflight: 'idle' }))
  assert.equal(legacy.filter((node) => 'data-run-allocation' in node.props).length, 0)

  const solo = elementsOf(
    RunHeader({ detail: detailOf({ allocation: 'solo', allocationReason: '单卡串行' }), inflight: 'idle' }),
  )
  const badge = solo.find((node) => 'data-run-allocation' in node.props)
  assert.ok(badge, 'solo 也要渲染徽标')
  assert.equal(badge?.props['data-run-allocation'], 'solo')
  assert.equal(badge?.props.title, '单卡串行')
  assert.equal(textOf(badge?.props.children), '单 agent · 串行')
})

test('r88 样式：run 头徽标只用宿主 token，font 用简写且不写 font-size', () => {
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const rulePattern = /\[data-region="run-head"\] \[data-run-allocation(?:="[^"]*")?\]\s*\{([^}]*)\}/g
  const bodies: Array<{ selector: string; body: string }> = []
  for (const match of css.matchAll(rulePattern)) {
    bodies.push({ selector: match[0], body: match[1] })
  }
  assert.equal(bodies.length >= 2, true, '应有基础徽标规则与 team 着色规则')
  for (const { selector, body } of bodies) {
    if (selector.includes('[data-run-allocation]')) {
      assert.match(body, /font:\s*var\(--dsw-font-[a-z0-9-]+/, '字号/行高必须用 font 简写 token')
    }
    assert.equal(/font-size\s*:/.test(body), false, '禁止 font-size 声明')
    assert.equal(/(#[0-9a-fA-F]{3,8}\b|\brgba?\(\s*\d|\bhsla?\(\s*\d)/.test(body), false, '不得写死颜色')
    assert.equal(/var\(--(?!dsw-)/.test(body), false, '只使用宿主 --dsw-* token')
  }
  const header = readFileSync(join(ROOT, 'src/client/views/RunHeader.tsx'), 'utf8')
  assert.match(header, /data-run-allocation=/)
  assert.equal(header.includes('单 agent · 串行'), false, '文案只在 viewmodel 里定义，组件不复制第二份')
  assert.equal(header.includes('多 agent · 并行'), false, '文案只在 viewmodel 里定义，组件不复制第二份')
})
