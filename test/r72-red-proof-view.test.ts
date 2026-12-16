/**
 * r72 先红证明：视图投影（宿主 library → TaskDetailView → 客户端 TaskDetailPanelView）。
 *
 * 反假绿要点：
 *  - 任务上确有合法红证才投影/透传，字段深等于存储值；
 *  - 缺席（旧快照 / 未标注任务）不出现该字段，不得补默认值或伪造红证；
 *  - 非法红证（exitCode 0、未来时间等）不进入视图，避免把假红证展示成真证据。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import type { PlanTask, RedProofEvidence } from '../src/shared/types.ts'
import type { RunState } from '../src/host/store.ts'
import { RUN_STATE_VERSION } from '../src/host/store.ts'
import { runDetailOf } from '../src/host/library.ts'
import { buildTaskDetail, formatStamp, tailLines, taskDetailOf } from '../src/client/viewmodel.ts'

const NOW = 10_000
const PROOF: RedProofEvidence = {
  command: 'node --test test/x.test.ts',
  exitCode: 1,
  tail: 'TAP version 13\nnot ok 1 - x\n  expected 1 to equal 2',
  at: 9_000,
}

function taskOf(id: string, over: Partial<PlanTask> = {}): PlanTask {
  return {
    id,
    title: `任务 ${id}`,
    roleId: 'dev',
    dependsOn: [],
    acceptance: 'true',
    status: 'done',
    ...over,
  }
}

function stateOf(tasks: PlanTask[]): RunState {
  return {
    version: RUN_STATE_VERSION,
    plannedAt: 1_100,
    messages: [],
    bindings: [],
    routeAudits: [],
    plan: { runId: 'run-r72', sessionId: 's1', createdAt: 1_000, status: 'dispatching', tasks, maxConcurrent: 3 },
  }
}

function panelOf(task: PlanTask) {
  return taskDetailOf(buildTaskDetail(task, { roleName: 'dev', messageCount: 0 }))
}

test('R14 宿主投影：合法红证与 requireRedProof 进入 TaskDetailView，且是拷贝', () => {
  const task = taskOf('t1', { requireRedProof: true, redProof: { ...PROOF } })
  const [view] = runDetailOf(stateOf([task]), NOW).tasks
  assert.ok(view)
  assert.equal(view.requireRedProof, true)
  assert.deepEqual(view.redProof, PROOF, '红证四字段必须深等于任务上落盘的有效红证')
  assert.notEqual(view.redProof, task.redProof, '投影必须是拷贝，客户端改视图不得回写状态对象')
})

test('R14 宿主投影：没有红证 / 未严格标注 / 未标注的任务不出现新字段（不补默认值）', () => {
  const [plain, falseFlag, requiredNoProof, repoFlag] = runDetailOf(
    stateOf([
      taskOf('t1'),
      taskOf('t2', { requireRedProof: false }),
      taskOf('t3', { requireRedProof: true }),
      taskOf('t4', { requireRedProof: 'true' as unknown as boolean }),
    ]),
    NOW,
  ).tasks
  for (const view of [plain, falseFlag, requiredNoProof, repoFlag]) {
    assert.equal(Object.prototype.hasOwnProperty.call(view, 'redProof'), false, `${view.id}: 无红证时 redProof 必须缺席`)
  }
  for (const view of [plain, falseFlag, repoFlag]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(view, 'requireRedProof'),
      false,
      `${view.id}: 非严格 true 的 requireRedProof 不得投影`,
    )
  }
  assert.equal(requiredNoProof.requireRedProof, true, '严格 true 的标注必须投影，即使还没有红证')
})

test('R14 宿主投影：非法红证不进入视图（exitCode 0 / 空命令 / 未来时间）', () => {
  const invalid: RedProofEvidence[] = [
    { command: 'node --test test/x.test.ts', exitCode: 0, tail: 'ok', at: 9_000 },
    { command: '   ', exitCode: 1, tail: 'not ok', at: 9_000 },
    { command: 'node --test test/x.test.ts', exitCode: 1, tail: 'not ok', at: NOW + 6 * 60_000 },
  ]
  const views = runDetailOf(
    stateOf(invalid.map((proof, i) => taskOf(`bad${i}`, { requireRedProof: true, redProof: proof }))),
    NOW,
  ).tasks
  for (const view of views) {
    assert.equal(Object.prototype.hasOwnProperty.call(view, 'redProof'), false, `${view.id}: 非法红证不得投影`)
    assert.equal(view.requireRedProof, true, '仍要保留「要求红证」的标注')
  }
})

test('R15 客户端面板：有红证才赋 redProof，四字段按设计口径转换', () => {
  const panel = panelOf(taskOf('t1', { requireRedProof: true, redProof: { ...PROOF } }))
  assert.equal(panel.requireRedProof, true)
  assert.deepEqual(panel.redProof, {
    command: PROOF.command,
    exitText: '退出码 1',
    exitOk: false,
    tail: PROOF.tail,
    atText: formatStamp(PROOF.at),
  })
})

test('R15 客户端面板：tail 复用 tailLines(…, 6) 口径，末行空白不占名额', () => {
  const lines = Array.from({ length: 10 }, (_, i) => `line-${i + 1}`)
  const proof: RedProofEvidence = { command: 'node --test test/x.test.ts', exitCode: 2, tail: `${lines.join('\n')}\n\n`, at: 9_000 }
  const panel = panelOf(taskOf('t1', { redProof: proof }))
  assert.deepEqual(tailLines(proof.tail, 6), lines.slice(-6))
  assert.equal(panel.redProof?.tail, lines.slice(-6).join('\n'), '只留最后 6 行并用换行拼接，供 <pre> 直接渲染')
})

test('R15 客户端面板：exitCode null 显示「退出码 null」且 exitOk=false', () => {
  const panel = panelOf(taskOf('t1', { redProof: { command: 'node --test test/x.test.ts', exitCode: null, tail: 'timeout', at: 9_000 } }))
  assert.equal(panel.redProof?.exitText, '退出码 null')
  assert.equal(panel.redProof?.exitOk, false)
})

test('R15 客户端面板：缺红证不伪造（未标注 / requireRedProof 但无红证 / 无红证但有要求）', () => {
  const plain = panelOf(taskOf('t1'))
  const falseFlag = panelOf(taskOf('t2', { requireRedProof: false }))
  const required = panelOf(taskOf('t3', { requireRedProof: true }))
  for (const panel of [plain, falseFlag, required]) {
    assert.equal(Object.prototype.hasOwnProperty.call(panel, 'redProof'), false, '无红证时 panel.redProof 必须缺席')
  }
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'requireRedProof'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(falseFlag, 'requireRedProof'), false)
  assert.equal(required.requireRedProof, true, '只透传标注，不补红证')
  assert.equal(Object.prototype.hasOwnProperty.call(required, 'redProof'), false)
})

test('R15 客户端面板：旧快照（无新字段）保持缺席，buildTaskDetail 不伪造', () => {
  const detail = buildTaskDetail(taskOf('t1', { status: 'done' }), { roleName: 'dev', messageCount: 0 })
  assert.equal(Object.prototype.hasOwnProperty.call(detail, 'redProof'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(detail, 'requireRedProof'), false)
  const panel = taskDetailOf(detail)
  assert.equal(Object.prototype.hasOwnProperty.call(panel, 'redProof'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(panel, 'requireRedProof'), false)
})

test('当前快照路径：buildTaskDetail 从 PlanTask 带入红证事实，taskDetailOf 可完整展示', () => {
  const detail = buildTaskDetail(taskOf('t1', { requireRedProof: true, redProof: { ...PROOF } }), { roleName: 'dev', messageCount: 0 })
  assert.deepEqual(detail.redProof, PROOF)
  assert.equal(detail.requireRedProof, true)
  const panel = taskDetailOf(detail)
  assert.equal(panel.redProof?.command, PROOF.command)
  assert.equal(panel.redProof?.exitText, '退出码 1')
  assert.equal(panel.requireRedProof, true)
})
