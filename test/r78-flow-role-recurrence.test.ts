/**
 * r78 · 流程图按时间波次分组，角色可重复出现。
 *
 * 设计口径：docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md §3–§5。
 * 核心：先按半开区间 [startAt, endAt) 重叠切成时间波次，波内再按角色归块；
 * stage.key = `${waveIndex}:${roleKey}` 全局唯一，同角色跨波次各自成块。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { flowLayoutOf, FLOW_ROLE_FALLBACK } from '../src/client/viewmodel.ts'
import type { DurationCell, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
  startAt?: number
  endAt?: number
  ms?: number
}

function nodeOf(id: string, opts: NodeOpts = {}): FlowNodeView {
  const duration: DurationCell =
    opts.startAt === undefined
      ? { state: 'not-started', text: '未开始' }
      : {
          state: 'done',
          text: '已完成',
          startAt: opts.startAt,
          ...(opts.endAt === undefined ? {} : { endAt: opts.endAt }),
          ...(opts.ms === undefined ? {} : { ms: opts.ms }),
        }
  return {
    id,
    title: `任务${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[]): FlowView {
  return { nodes, edges: [], columns: 9, rows: 9 }
}

test('r78 用户例：后端[任务1、任务2] → 测试[任务3] → 后端[任务4、任务5] 同角色跨波重复成块', () => {
  const flow = flowOf([
    nodeOf('t1', { roleId: 'dev', roleName: '后端工程师', startAt: 0, endAt: 10 }),
    nodeOf('t2', { roleId: 'dev', roleName: '后端工程师', startAt: 5, endAt: 15 }),
    nodeOf('t3', { roleId: 'qa', roleName: '测试', startAt: 20, endAt: 30 }),
    nodeOf('t4', { roleId: 'dev', roleName: '后端工程师', startAt: 40, endAt: 50 }),
    nodeOf('t5', { roleId: 'dev', roleName: '后端工程师', startAt: 45, endAt: 55 }),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '1:qa', '2:dev'])
  assert.deepEqual(layout.stages.map((s) => s.name), ['后端工程师', '测试', '后端工程师'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id)), ['t1', 't2', 't3', 't4', 't5'])
  assert.equal(layout.nodes.length, 5)
  // 同波同角色合并为一头多卡，同角色跨波是两块（不是 ×4）
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.stageKey), ['0:dev', '0:dev'])
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, layout.stages.length, 'stage.key 全局唯一')
  // 几何/连接线沿用 r75：3 波 3 块、2 条线，跨波整波判定
  assert.deepEqual(layout.stages.map((s) => [s.y, s.height]), [[12, 162], [202, 100], [330, 162]])
  assert.equal(layout.height, 504)
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.fromIndex, l.toIndex]), [
    ['0:dev->1:qa', 0, 1],
    ['1:qa->2:dev', 1, 2],
  ])
  assert.deepEqual(layout.stages[2]!.nodes.map((c) => c.y), [374, 436])
})

test('r78 无时间任务：全部无时间合并为末尾唯一波次，按角色首次出现分组', () => {
  const layout = flowLayoutOf(flowOf([
    nodeOf('u1', { roleId: 'dev', roleName: '开发' }),
    nodeOf('u2', { roleId: 'qa', roleName: '测试' }),
    nodeOf('u3', { roleId: 'dev', roleName: '开发' }),
  ]), 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1])
  assert.deepEqual(layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id)), ['u1', 'u3', 'u2'])
  assert.deepEqual(layout.stageLinks, [], '单波次无连接线/无图例')
})

test('r78 部分无时间：末尾「时间待定」波次；与定时波之间仍有一条连接线', () => {
  const layout = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'qa', startAt: 20, endAt: 30 }),
    nodeOf('u1', { roleId: 'dev' }),
    nodeOf('u2', { roleId: 'qa' }),
  ]), 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '1:qa', '2:dev', '2:qa'])
  assert.deepEqual(layout.stages.map((s) => s.count), [1, 1, 1, 1])
  assert.deepEqual(layout.stageLinks.map((l) => [l.key, l.fromIndex, l.toIndex]), [
    ['0:dev->1:qa', 0, 1],
    ['1:qa->2:dev', 1, 2],
  ])
  // 同波的两块之间不画线（索引 2 → 3 无 link）
  assert.equal(layout.stageLinks.some((l) => l.fromIndex === 2), false)
})

test('r78 同波次多角色：每角色一块，按计划首次出现排序，块间无线', () => {
  const layout = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', roleName: '开发', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'qa', roleName: '测试', startAt: 0, endAt: 100 }),
    nodeOf('c', { roleId: 'dev', roleName: '开发', startAt: 0, endAt: 20 }),
  ]), 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['a', 'c'])
  assert.deepEqual(layout.stageLinks, [], '同波多块不画连接线')
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 202])
})

test('r78 波次边界：链式重叠同波；先后脚分波；零时长内部并入、上边界归下一波', () => {
  // 链式重叠 [0,10) / [5,8) / [9,20) → 单波
  const chain = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', startAt: 5, endAt: 8 }),
    nodeOf('c', { roleId: 'dev', startAt: 9, endAt: 20 }),
  ]), 296)
  assert.deepEqual(chain.stages.map((s) => s.key), ['0:dev'])
  assert.deepEqual(chain.stages[0]!.nodes.map((c) => c.node.id), ['a', 'b', 'c'])

  // 先后脚 [0,10) / [10,20) → 两波（不合并）
  const adjacent = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', startAt: 10, endAt: 20 }),
  ]), 296)
  assert.deepEqual(adjacent.stages.map((s) => s.key), ['0:dev', '1:dev'])
  assert.deepEqual(adjacent.stageLinks.map((l) => [l.key, l.upstreamDone]), [['0:dev->1:dev', true]])

  // 零时长落在正时长内部 → 并入；落在上边界 → 下一波
  const inside = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', startAt: 5 }),
  ]), 296)
  assert.deepEqual(inside.stages.map((s) => s.key), ['0:dev'])
  const edge = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', startAt: 10 }),
  ]), 296)
  assert.deepEqual(edge.stages.map((s) => s.key), ['0:dev', '1:dev'])

  // 同刻零时长簇 → 即时波次；同刻零时长 + 正时长同波
  const instant = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 5 }),
    nodeOf('b', { roleId: 'qa', startAt: 5 }),
    nodeOf('c', { roleId: 'dev', startAt: 5, endAt: 15 }),
  ]), 296)
  assert.deepEqual(instant.stages.map((s) => s.key), ['0:dev', '0:qa'])
  assert.deepEqual(instant.stages[0]!.nodes.map((c) => c.node.id), ['a', 'c'])
})

test('r78 startAt=0 合法不当无时间；pending 带时间按时间、无时间归末尾', () => {
  const zero = flowLayoutOf(flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'dev', startAt: 5 }),
  ]), 296)
  assert.deepEqual(zero.stages.map((s) => s.key), ['0:dev'])
  assert.equal(zero.stages[0]!.count, 2)

  const pending = flowLayoutOf(flowOf([
    nodeOf('p', { roleId: 'dev', status: 'pending', startAt: 100, endAt: 110 }),
    nodeOf('d', { roleId: 'qa', status: 'done', startAt: 0, endAt: 10 }),
    nodeOf('u', { roleId: 'dev', status: 'pending' }),
  ]), 296)
  assert.deepEqual(pending.stages.map((s) => s.key), ['0:qa', '1:dev', '2:dev'])
  assert.deepEqual(pending.stageLinks.map((l) => [l.key, l.upstreamDone]), [
    ['0:qa->1:dev', true],
    ['1:dev->2:dev', false],
  ])
})

test('r78 key 语义：同名不同 roleId 两块；同 roleId 不同 roleName 合并；空角色兜底带波次前缀', () => {
  const sameName = flowLayoutOf(flowOf([
    nodeOf('r1', { roleId: 'a', roleName: '同名', startAt: 0, endAt: 10 }),
    nodeOf('r2', { roleId: 'b', roleName: '同名', startAt: 0, endAt: 10 }),
  ]), 296)
  assert.deepEqual(sameName.stages.map((s) => s.key), ['0:a', '0:b'])
  assert.deepEqual(sameName.stages.map((s) => s.name), ['同名', '同名'])

  const sameId = flowLayoutOf(flowOf([
    nodeOf('x', { roleId: 'dev', roleName: '开发', startAt: 0, endAt: 10 }),
    nodeOf('y', { roleId: 'dev', roleName: '前端', startAt: 0, endAt: 10 }),
  ]), 296)
  assert.deepEqual(sameId.stages.map((s) => s.key), ['0:dev'])
  assert.equal(sameId.stages[0]!.count, 2)

  const anon = flowLayoutOf(flowOf([
    nodeOf('n1', { startAt: 0, endAt: 10 }),
    nodeOf('n2', {}),
  ]), 296)
  assert.deepEqual(anon.stages.map((s) => s.key), [`0:${FLOW_ROLE_FALLBACK}`, `1:${FLOW_ROLE_FALLBACK}`])
  assert.equal(anon.stages[0]!.roleId, undefined)
  assert.equal(anon.stages[0]!.icon, 'generic')
})

test('r78 退化：空计划 / 单任务 / 100 个波次序号 / 纯函数确定性', () => {
  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296)
  assert.deepEqual(empty, { width: 296, height: 0, nodes: [], stages: [], stageLinks: [] })

  const single = flowLayoutOf(flowOf([nodeOf('only', { roleId: 'dev', startAt: 1, endAt: 2 })]), 296)
  assert.deepEqual(single.stages.map((s) => [s.key, s.displayIndex, s.count, s.height]), [['0:dev', '01', 1, 100]])
  assert.deepEqual(single.stageLinks, [])

  const hundred = flowOf(Array.from({ length: 100 }, (_, i) => nodeOf(`n${i}`, { roleId: `z${i}`, startAt: i })))
  const hundredLayout = flowLayoutOf(hundred, 296)
  assert.equal(hundredLayout.stages.length, 100)
  assert.equal(hundredLayout.stages[99]!.displayIndex, '100')
  assert.equal(hundredLayout.stages[99]!.key, '99:z99')
  assert.equal(new Set(hundredLayout.stages.map((s) => s.key)).size, 100)

  const flow = flowOf([
    nodeOf('a', { roleId: 'dev', startAt: 0, endAt: 10 }),
    nodeOf('b', { roleId: 'qa', startAt: 5, endAt: 15 }),
  ])
  const first = flowLayoutOf(flow, 510)
  assert.deepEqual(flowLayoutOf(flow, 510), first)
  assert.deepEqual(flow.nodes.map((n) => n.title), ['任务a', '任务b'], '不修改入参节点')
})

test('r78 FlowCanvas 文案：图例/无障碍使用「上一波次」而非「上一阶段」', () => {
  const src = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
  assert.equal(src.includes('上一阶段'), false, 'FlowCanvas 不得残留「上一阶段」文案')
  assert.equal((src.match(/上一波次/g) ?? []).length >= 4, true, '图例/aria 4 处应为「上一波次」')
})
