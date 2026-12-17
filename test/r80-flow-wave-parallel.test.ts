/**
 * r80 · 实现方测试：同一波次内并行角色块并排布局。
 *
 * 口径：docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md §2–§8。
 * 直接调纯函数 flowLayoutOf 锁定几何/连线；FlowCanvas 用最小 React shim 求值元素树锁定文案/属性。
 *
 * 边界口径回顾：
 * - 同波块数 m>1 且 C ≥ m*240+(m-1)*6（C = W-24）→ parallel：同 y、块宽均分、块内 cols 按块宽重算；
 * - 否则 stacked：块全宽、x=12、y 逐块 +H+28；
 * - m=1 → single，几何与 r78 逐值一致；
 * - 连线：上一波底中线 → 下一波每块顶中线（stacked 目标只连首块），同波块间不连线。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_CARD_GAP,
  FLOW_CARD_HEIGHT,
  FLOW_CARD_MIN_WIDTH,
  FLOW_CONNECTOR_INSET,
  FLOW_PADDING,
  FLOW_STAGE_GAP,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  FLOW_STAGE_PARALLEL_MIN,
  FLOW_WAVE_BLOCK_GAP,
  flowLayoutOf,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 夹具 ───────────────────────────── */

const T = new Date(2026, 11, 17, 9, 0, 0).getTime()
const MIN = 60_000

const USAGE = { source: 'provider' as const, text: '2.00K', tokens: { total: 2000 } }

function cardOf(
  id: string,
  roleId: string,
  roleName: string,
  startAt: number | undefined,
  endAt: number | undefined,
  status: TaskStatus = 'done',
): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId,
    roleName,
    column: 0,
    row: 0,
    usage: USAGE,
    duration:
      startAt === undefined
        ? { text: '—', state: 'not-started' }
        : {
            text: '1 分钟',
            state: 'done',
            startAt,
            ...(endAt === undefined ? {} : { endAt, ms: endAt - startAt }),
          },
  }
}

/** 同一角色同一时间窗的一批卡。 */
function cardsOf(
  prefix: string,
  roleId: string,
  roleName: string,
  count: number,
  startAt: number | undefined = T,
  endAt: number | undefined = T + 10 * MIN,
  status: TaskStatus = 'done',
): FlowNodeView[] {
  const out: FlowNodeView[] = []
  for (let i = 0; i < count; i += 1) out.push(cardOf(`${prefix}${i}`, roleId, roleName, startAt, endAt, status))
  return out
}

function flowOf(nodes: FlowNodeView[]): FlowView {
  return { nodes, edges: [], columns: 1, rows: 1 }
}

function near(actual: number, expected: number, label: string, eps = 0.011): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}: 期望 ${expected}，实际 ${actual}（容差 ${eps}）`,
  )
}

function stageByKey(layout: ReturnType<typeof flowLayoutOf>, key: string) {
  const stage = layout.stages.find((s) => s.key === key)
  assert.ok(stage !== undefined, `缺少阶段 ${key}`)
  return stage
}

function dPoints(d: string): { x1: number; y1: number; x2: number; y2: number } {
  const m = /^M (-?[\d.]+) (-?[\d.]+) L (-?[\d.]+) (-?[\d.]+)$/.exec(d)
  assert.ok(m !== null, `连线 d 不是 M x y L x y 两段直形: ${d}`)
  return { x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) }
}

function rectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
    Object.freeze(value)
  }
  return value
}

function waveLabelOf(index: number): string {
  return index === 0 ? 'dev' : index === 1 ? 'qa' : `r${index}`
}

/** m 个角色块同波（每块 1 卡），用于阈值/块宽表。 */
function multiRoleFlow(m: number, startAt = T): FlowView {
  const nodes: FlowNodeView[] = []
  for (let j = 0; j < m; j += 1) {
    nodes.push(cardOf(`m${j}`, waveLabelOf(j), `角色${j}`, startAt, startAt + 10 * MIN))
  }
  return flowOf(nodes)
}

/* ───────────────────────────── ① 并排几何 ───────────────────────────── */

test('r80① 同波两角色 W=510 并排：同 y、块宽 240、x=[12,258]、块内 cols/cardW 按块宽重算（算例 A）', () => {
  const flow = flowOf([
    ...cardsOf('dev', 'dev', '开发', 4, T, T + 10 * MIN),
    ...cardsOf('qa', 'qa', 'QA', 3, T, T + 10 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)

  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa'], '块序 = 本波首次出现的计划序')
  const [dev, qa] = layout.stages
  assert.equal(dev!.waveBlocks, 2)
  assert.equal(qa!.waveBlocks, 2)
  assert.equal(dev!.waveLayout, 'parallel')
  assert.equal(qa!.waveLayout, 'parallel')
  assert.equal(dev!.x, 12)
  assert.equal(qa!.x, 258)
  assert.equal(dev!.width, 240)
  assert.equal(qa!.width, 240)
  assert.equal(dev!.headWidth, 240, 'headWidth 与块宽一致')
  assert.equal(dev!.y, 12)
  assert.equal(qa!.y, 12, '并排块顶对齐（同一 y）')
  // 块内按块宽重算：240+6 < 246 → 1 列、卡宽 240（不是全局 cardW=486）。
  assert.equal(dev!.cols, 1)
  assert.equal(qa!.cols, 1)
  assert.equal(dev!.rows, 4)
  assert.equal(qa!.rows, 3)
  assert.equal(dev!.nodes[0]!.width, 240)
  assert.equal(qa!.nodes[0]!.width, 240)
  assert.equal(dev!.nodes[0]!.x, 12)
  assert.equal(qa!.nodes[0]!.x, 258)
  assert.equal(dev!.nodes[0]!.y, 56)
  assert.deepEqual(dev!.nodes.map((c) => c.y), [56, 118, 180, 242])
  assert.deepEqual(qa!.nodes.map((c) => c.y), [56, 118, 180])
  // 块高按本块行数：36+8+rows*56+(rows-1)*6。
  assert.equal(dev!.height, 286)
  assert.equal(qa!.height, 224)
  // 并排波高 = max(286,224) → 总高 12+286+12。
  assert.equal(layout.height, 310)
  assert.equal(layout.width, 510)
  // 卡片之间互不重叠（跨块也不会）。
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(rectOverlap(layout.nodes[i]!, layout.nodes[j]!), false, `${layout.nodes[i]!.node.id}×${layout.nodes[j]!.node.id} 重叠`)
    }
  }
  // 卡片都在本块矩形内。
  for (const card of layout.nodes) {
    const stage = stageByKey(layout, card.stageKey)
    assert.ok(card.x >= stage.x - 0.01 && card.x + card.width <= stage.x + stage.width + 0.01)
    assert.ok(card.y >= stage.y + stage.headHeight + FLOW_STAGE_HEAD_GAP - 0.01)
    assert.ok(card.y + card.height <= stage.y + stage.height + 0.01)
  }
})

test('r80② 并排块宽/位置字面量表：m=2@510/760/1000/1006、m=3@760/1000；末块右缘不越界、块间距 6', () => {
  const table: Array<{ m: number; w: number; blockW: number; xs: number[]; cols: number; cardW: number }> = [
    { m: 2, w: 510, blockW: 240, xs: [12, 258], cols: 1, cardW: 240 },
    { m: 2, w: 760, blockW: 365, xs: [12, 383], cols: 1, cardW: 365 },
    { m: 2, w: 1000, blockW: 485, xs: [12, 503], cols: 1, cardW: 485 },
    { m: 2, w: 1006, blockW: 488, xs: [12, 506], cols: 2, cardW: 241 },
    { m: 3, w: 760, blockW: 241.33, xs: [12, 259.33, 506.66], cols: 1, cardW: 241.33 },
    { m: 3, w: 1000, blockW: 321.33, xs: [12, 339.33, 666.66], cols: 1, cardW: 321.33 },
    { m: 4, w: 1002, blockW: 240, xs: [12, 258, 504, 750], cols: 1, cardW: 240 },
    { m: 5, w: 1248, blockW: 240, xs: [12, 258, 504, 750, 996], cols: 1, cardW: 240 },
  ]
  for (const row of table) {
    const layout = flowLayoutOf(multiRoleFlow(row.m), row.w)
    assert.equal(layout.stages.length, row.m, `m=${row.m}@${row.w} 块数`)
    assert.equal(layout.width, row.w)
    layout.stages.forEach((stage, j) => {
      assert.equal(stage.waveLayout, 'parallel', `m=${row.m}@${row.w} 第 ${j} 块应当并排`)
      assert.equal(stage.waveBlocks, row.m)
      near(stage.width, row.blockW, `m=${row.m}@${row.w} 第 ${j} 块块宽`)
      near(stage.x, row.xs[j]!, `m=${row.m}@${row.w} 第 ${j} 块 x`)
      assert.equal(stage.y, 12, `m=${row.m}@${row.w} 并排块同 y`)
      assert.equal(stage.cols, row.cols, `m=${row.m}@${row.w} 第 ${j} 块列数`)
      near(stage.nodes[0]!.width, row.cardW, `m=${row.m}@${row.w} 第 ${j} 块卡宽`)
      assert.equal(stage.headWidth, stage.width)
      assert.ok(stage.x + stage.width <= row.w - 12 + 0.02, `m=${row.m}@${row.w} 第 ${j} 块不越界`)
      assert.ok(stage.x >= 12 - 0.01)
    })
    for (let j = 1; j < layout.stages.length; j += 1) {
      const prev = layout.stages[j - 1]!
      const cur = layout.stages[j]!
      near(cur.x - (prev.x + prev.width), 6, `m=${row.m}@${row.w} 块间距`, 0.021)
      assert.equal(rectOverlap(prev, cur), false, `m=${row.m}@${row.w} 块 ${j - 1}/${j} 重叠`)
    }
  }
})

test('r80③ 波高 = 最高块，下一波让过最高块（并排较短块不推波次）', () => {
  const flow = flowOf([
    ...cardsOf('dev', 'dev', '开发', 4, T, T + 10 * MIN),
    ...cardsOf('qa', 'qa', 'QA', 1, T, T + 10 * MIN),
    cardOf('rev0', 'rev', '代码审查员', T + 20 * MIN, T + 30 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa', '1:rev'])
  assert.equal(layout.stages[0]!.height, 286)
  assert.equal(layout.stages[1]!.height, 100)
  assert.equal(layout.stages[1]!.y, 12, '较短块与最高块顶对齐')
  assert.equal(layout.stages[2]!.y, 12 + 286 + FLOW_STAGE_GAP, '下一波 y = 波高 286 + 28')
  assert.equal(layout.stages[2]!.y, 326)
  assert.equal(layout.stages[2]!.x, 12)
  assert.equal(layout.stages[2]!.width, 486)
  assert.equal(layout.height, 326 + 100 + 12)
  assert.equal(layout.height, 438)
})

/* ───────────────────────────── ② 退化与混合 ───────────────────────────── */

test('r80④ 退化竖排：W=296（320px 侧栏路径，算例 C）两角色全宽堆叠、y 递增、波高求和', () => {
  const flow = flowOf([
    ...cardsOf('dev', 'dev', '开发', 4, T, T + 10 * MIN),
    ...cardsOf('qa', 'qa', 'QA', 3, T, T + 10 * MIN),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa'])
  const [dev, qa] = layout.stages
  for (const stage of [dev!, qa!]) {
    assert.equal(stage.waveLayout, 'stacked')
    assert.equal(stage.waveBlocks, 2)
    assert.equal(stage.x, 12)
    assert.equal(stage.width, 272)
    assert.equal(stage.cols, 1)
    assert.equal(stage.nodes[0]!.width, 272)
  }
  assert.equal(dev!.y, 12)
  assert.equal(dev!.height, 286)
  assert.equal(qa!.y, 326, '下一块 y = 上一块 y + H + 28')
  assert.equal(qa!.height, 224)
  assert.equal(layout.height, 326 + 224 + 12, '总高 = 末块底 + 12')
  assert.equal(layout.height, 562)
})

test('r80⑤ 退化逐块按各自高度累加（y 非统一高度）；W=509 是 m=2 的临界退化', () => {
  const flow = flowOf([
    cardOf('dev0', 'dev', '开发', T, T + 10 * MIN),
    ...cardsOf('qa', 'qa', 'QA', 2, T, T + 10 * MIN),
  ])
  // W=509 → C=485 < 2*240+6=486 → 退化；块内 cols=floor((485+6)/246)=1、cardW=485。
  const layout = flowLayoutOf(flow, 509)
  const [dev, qa] = layout.stages
  assert.equal(dev!.waveLayout, 'stacked')
  assert.equal(qa!.waveLayout, 'stacked')
  assert.equal(dev!.x, 12)
  assert.equal(qa!.x, 12)
  assert.equal(dev!.width, 485)
  assert.equal(qa!.width, 485)
  assert.equal(dev!.cols, 1)
  assert.equal(qa!.cols, 1)
  assert.equal(dev!.nodes[0]!.width, 485)
  assert.equal(dev!.height, 100)
  assert.equal(qa!.height, 162)
  assert.equal(dev!.y, 12)
  assert.equal(qa!.y, 12 + 100 + 28)
  assert.equal(qa!.y, 140)
  assert.equal(layout.height, 140 + 162 + 12)
  assert.equal(layout.height, 314)
  // 同一夹具 W=510 刚好并排：C=486=2*240+6。
  const wide = flowLayoutOf(flow, 510)
  assert.equal(wide.stages[0]!.waveLayout, 'parallel')
  assert.equal(wide.stages[1]!.waveLayout, 'parallel')
  assert.equal(wide.stages[0]!.x, 12)
  assert.equal(wide.stages[1]!.x, 258)
})

test('r80⑥ W=510 的 m=3 退化：全宽块内仍按 r75 规则双列 cardW=240（不压成 1 列）', () => {
  const flow = flowOf([
    ...cardsOf('a', 'a', 'A', 2, T, T + 10 * MIN),
    ...cardsOf('b', 'b', 'B', 1, T, T + 10 * MIN),
    ...cardsOf('c', 'c', 'C', 1, T, T + 10 * MIN),
    cardOf('late', 'late', '后置', T + 20 * MIN, T + 30 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:a', '0:b', '0:c', '1:late'])
  for (const key of ['0:a', '0:b', '0:c']) {
    const stage = stageByKey(layout, key)
    assert.equal(stage.waveLayout, 'stacked')
    assert.equal(stage.waveBlocks, 3)
    assert.equal(stage.x, 12)
    assert.equal(stage.width, 486)
    assert.equal(stage.cols, 2, '全宽 C=486 时块内仍双列')
    assert.equal(stage.nodes[0]!.width, 240)
    assert.equal(stage.nodes[0]!.height, 56)
  }
  const a = stageByKey(layout, '0:a')
  const b = stageByKey(layout, '0:b')
  const c = stageByKey(layout, '0:c')
  assert.equal(a.y, 12)
  assert.equal(a.rows, 1)
  assert.equal(a.height, 100)
  assert.equal(b.y, 140)
  assert.equal(c.y, 268)
  assert.equal(a.nodes[1]!.x, 12 + 246, '第二列 x = 块 x + 240 + 6')
  assert.equal(a.nodes[1]!.y, a.nodes[0]!.y)
  // 波高 = 3*100 + 2*28 = 356；下一波 y = 12+356+28 = 396。
  const late = stageByKey(layout, '1:late')
  assert.equal(late.y, 396)
  assert.equal(late.waveLayout, 'single')
  assert.equal(late.waveBlocks, 1)
  assert.equal(layout.height, 396 + 100 + 12)
  assert.equal(layout.height, 508)
})

test('r80⑦ 退化只影响该波：W=510 同图 parallel→stacked→single 三种波并存', () => {
  const flow = flowOf([
    cardOf('p0dev', 'p0dev', '开发', T, T + 10 * MIN),
    cardOf('p0qa', 'p0qa', 'QA', T, T + 10 * MIN),
    cardOf('p1a', 'p1a', 'A', T + 20 * MIN, T + 30 * MIN),
    cardOf('p1b', 'p1b', 'B', T + 20 * MIN, T + 30 * MIN),
    cardOf('p1c', 'p1c', 'C', T + 20 * MIN, T + 30 * MIN),
    cardOf('p2rev', 'p2rev', '审查', T + 40 * MIN, T + 50 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)
  assert.deepEqual(layout.stages.map((s) => s.key), [
    '0:p0dev',
    '0:p0qa',
    '1:p1a',
    '1:p1b',
    '1:p1c',
    '2:p2rev',
  ])
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), [
    'parallel',
    'parallel',
    'stacked',
    'stacked',
    'stacked',
    'single',
  ])
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [2, 2, 3, 3, 3, 1])
  // 波 0：并排 y=12、H=100 → 下一波 y = 140。
  assert.equal(layout.stages[0]!.x, 12)
  assert.equal(layout.stages[1]!.x, 258)
  assert.equal(layout.stages[0]!.y, 12)
  assert.equal(layout.stages[1]!.y, 12)
  assert.equal(layout.stages[0]!.width, 240)
  // 波 1：三块 stacked 全宽，y=[140,268,396]。
  assert.equal(layout.stages[2]!.y, 140)
  assert.equal(layout.stages[2]!.x, 12)
  assert.equal(layout.stages[2]!.width, 486)
  assert.equal(layout.stages[3]!.y, 268)
  assert.equal(layout.stages[4]!.y, 396)
  // 波 2：single y=140+356+28=524。
  assert.equal(layout.stages[5]!.y, 524)
  assert.equal(layout.stages[5]!.x, 12)
  assert.equal(layout.stages[5]!.width, 486)
  assert.equal(layout.height, 524 + 100 + 12)
  // 同图无需连线断言之外，确认本夹具每波衔接。
  // 跨波连线：波 0（parallel）→ 波 1（stacked，仅首块）1 条；波 1（stacked）→ 波 2（single）1 条。
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['0:p0qa->1:p1a', '1:p1c->2:p2rev'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromWave, l.toWave, l.toIndex]), [
    [0, 1, 2],
    [1, 2, 5],
  ])
})

/* ───────────────────────────── ③ 阈值与单块不变 ───────────────────────────── */

test('r80⑧ 宽度阈值字面量表：m=2@509/510、m=3@755/756、m=4@1000/1002、m=5@1247/1248', () => {
  const table: Array<{ m: number; stackedW: number; parallelW: number }> = [
    { m: 2, stackedW: 509, parallelW: 510 },
    { m: 3, stackedW: 755, parallelW: 756 },
    { m: 4, stackedW: 1000, parallelW: 1002 },
    { m: 5, stackedW: 1247, parallelW: 1248 },
  ]
  for (const row of table) {
    const stacked = flowLayoutOf(multiRoleFlow(row.m), row.stackedW)
    assert.equal(stacked.stages[0]!.waveLayout, 'stacked', `m=${row.m}@${row.stackedW} 应退化`)
    assert.equal(stacked.stages[0]!.x, 12)
    assert.equal(stacked.stages[0]!.width, row.stackedW - 24)
    const parallel = flowLayoutOf(multiRoleFlow(row.m), row.parallelW)
    assert.equal(parallel.stages[0]!.waveLayout, 'parallel', `m=${row.m}@${row.parallelW} 应并排`)
    near(parallel.stages[0]!.width, 240, `m=${row.m} 临界并排块宽`)
    near(parallel.stages[0]!.x, 12, '临界并排首块 x')
  }
  // 导出常量本身（设计 §2.1）。
  assert.equal(FLOW_STAGE_PARALLEL_MIN, 240)
  assert.equal(FLOW_WAVE_BLOCK_GAP, 6)
  assert.equal(FLOW_PADDING, 12)
  assert.equal(FLOW_CONNECTOR_INSET, 4)
  assert.equal(FLOW_CARD_GAP, 6)
  assert.equal(FLOW_CARD_MIN_WIDTH, 240)
  assert.equal(FLOW_STAGE_HEAD_HEIGHT, 36)
  assert.equal(FLOW_STAGE_HEAD_GAP, 8)
  assert.equal(FLOW_CARD_HEIGHT, 56)
  assert.equal(FLOW_STAGE_GAP, 28)
})

test('r80⑨ 单块波与 r78 逐值一致：296 下三波单块（几何/序号/连线 d/upstreamDone）', () => {
  const flow = flowOf([
    ...cardsOf('dev', 'dev', '开发', 2, T, T + 10 * MIN),
    cardOf('qa', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
    ...cardsOf('rev', 'rev', '审查', 2, T + 40 * MIN, T + 50 * MIN),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '1:qa', '2:rev'])
  for (const stage of layout.stages) {
    assert.equal(stage.waveLayout, 'single')
    assert.equal(stage.waveBlocks, 1)
    assert.equal(stage.x, 12)
    assert.equal(stage.width, 272)
    assert.equal(stage.headWidth, 272)
    assert.equal(stage.headHeight, 36)
    assert.equal(stage.cols, 1)
    assert.equal(stage.nodes[0]!.width, 272)
  }
  const [dev, qa, rev] = layout.stages
  assert.equal(dev!.y, 12)
  assert.equal(dev!.height, 162)
  assert.equal(dev!.rows, 2)
  assert.equal(qa!.y, 202)
  assert.equal(qa!.height, 100)
  assert.equal(qa!.rows, 1)
  assert.equal(rev!.y, 330)
  assert.equal(rev!.height, 162)
  assert.equal(layout.height, 504)
  assert.deepEqual(dev!.nodes.map((c) => c.y), [56, 118])
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['0:dev->1:qa', '1:qa->2:rev'])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromIndex, l.toIndex]), [[0, 1], [1, 2]])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromWave, l.toWave]), [[0, 1], [1, 2]])
  assert.deepEqual(layout.stageLinks.map((l) => l.d), ['M 148 178 L 148 198', 'M 148 306 L 148 326'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [true, true])
})

test('r80⑩ 序号/key/count/allDone/图标/角色名不因并排或退化改变；块内顺序仍是时间序', () => {
  const nodes: FlowNodeView[] = [
    // 波 0 同波两角色块；dev 两块卡里 startAt 乱序以验证块内按时间排。
    cardOf('d1', 'dev', '开发', T + 5 * MIN, T + 20 * MIN, 'done'),
    cardOf('d0', 'dev', '开发', T, T + 20 * MIN, 'done'),
    cardOf('q0', 'qa', 'QA', T, T + 20 * MIN, 'pending'),
    // 波 1：dev 再次出现（跨波各自成块）+ review。
    cardOf('d2', 'dev', '开发', T + 30 * MIN, T + 40 * MIN, 'done'),
    cardOf('r0', 'rev', '代码审查员', T + 30 * MIN, T + 40 * MIN, 'done'),
  ]
  for (const [width, expected] of [
    [296, 'stacked'],
    [760, 'parallel'],
  ] as const) {
    const layout = flowLayoutOf(flowOf(nodes), width)
    assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '0:qa', '1:dev', '1:rev'])
    assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2, 3])
    assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03', '04'])
    assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1, 1])
    assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true, true])
    assert.deepEqual(layout.stages.map((s) => s.name), ['开发', 'QA', '开发', '代码审查员'])
    assert.deepEqual(
      layout.stages.map((s) => s.icon),
      [flowStageIconOf('dev', 'dev'), flowStageIconOf('qa', 'qa'), flowStageIconOf('dev', 'dev'), flowStageIconOf('rev', 'rev')],
    )
    assert.equal(layout.stages[0]!.waveLayout, expected)
    assert.equal(layout.stages[1]!.waveLayout, expected)
    assert.equal(layout.stages[2]!.waveLayout, expected, '第二波同样是同波两角色块')
    assert.equal(layout.stages[3]!.waveLayout, expected)
    // 同波同角色多任务仍是一块多卡；块内按 (startAt, endAt, planIndex) 升序。
    assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['d0', 'd1'])
    assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.col), [0, 0])
    assert.deepEqual(layout.nodes.map((c) => c.node.id), ['d0', 'd1', 'q0', 'd2', 'r0'])
    // 跨波各自成块、不合并：key 带波次前缀。
    assert.notEqual(layout.stages[0]!.key, layout.stages[2]!.key)
  }
})

/* ───────────────────────────── ④ 跨波连线 ───────────────────────────── */

test('r80⑪ 单块源 → 并排目标：每块一条分叉线、共享源锚点、fromWave/toWave 与 d 逐字', () => {
  const flow = flowOf([
    cardOf('d0', 'dev', '开发', T, T + 10 * MIN),
    cardOf('d1', 'dev', '开发', T + 20 * MIN, T + 30 * MIN),
    cardOf('q1', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
    cardOf('q2', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)
  assert.equal(layout.stageLinks.length, 2, '目标波 parallel 两块 → 两条分支线')
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['0:dev->1:dev', '0:dev->1:qa'])
  assert.deepEqual(layout.stageLinks.map((l) => l.fromIndex), [0, 0])
  assert.deepEqual(layout.stageLinks.map((l) => l.toIndex), [1, 2])
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromWave, l.toWave]), [[0, 1], [0, 1]])
  // 源块（single）y=12 H=100 → bottom=112；目标 y=140；cx=255；块中心 12+120=132、258+120=378。
  assert.deepEqual(layout.stageLinks.map((l) => l.d), ['M 255 116 L 132 136', 'M 255 116 L 378 136'])
  assert.deepEqual(layout.stageLinks.map((l) => l.upstreamDone), [true, true])
  // 每条分支的终点都落在目标块顶中线。
  for (const link of layout.stageLinks) {
    const target = stageByKey(layout, layout.stages[link.toIndex]!.key)
    const p = dPoints(link.d)
    near(p.x2, target.x + target.width / 2, '分支终点 x = 目标块中心')
    near(p.y2, target.y - FLOW_CONNECTOR_INSET, '分支终点 y = 目标块顶 - 4')
    near(p.y1, 112 + FLOW_CONNECTOR_INSET, '源锚点 y = 源波底 + 4')
    assert.equal(p.x1, 255)
  }
  // 同波块间无连线：每条线的 toWave === fromWave+1，没有同波对。
  for (const link of layout.stageLinks) assert.equal(link.toWave, link.fromWave + 1)

  // 源波有一个未完成 → 两条分支都 upstreamDone=false。
  const pending = flowOf([
    cardOf('d0', 'dev', '开发', T, T + 10 * MIN, 'pending'),
    cardOf('d1', 'dev', '开发', T + 20 * MIN, T + 30 * MIN),
    cardOf('q1', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
  ])
  const layoutPending = flowLayoutOf(pending, 510)
  assert.deepEqual(layoutPending.stageLinks.map((l) => l.upstreamDone), [false, false])
})

test('r80⑫ 并排源波：锚点取最高块底（波底）、fromIndex=源波最后一块、共享起点；upstreamDone 取整波', () => {
  // W=510：波 0 dev 4 卡（H=286）在左，qa 1 卡（H=100）在右（最后一块）；波 1 review single。
  const flow = flowOf([
    ...cardsOf('dev', 'dev', '开发', 4, T, T + 10 * MIN),
    ...cardsOf('qa', 'qa', 'QA', 1, T, T + 10 * MIN, 'pending'),
    cardOf('rev0', 'rev', '审查', T + 20 * MIN, T + 30 * MIN),
  ])
  const layout = flowLayoutOf(flow, 510)
  const [dev, qa, rev] = layout.stages
  assert.equal(dev!.height, 286)
  assert.equal(qa!.height, 100)
  assert.equal(qa!.y, 12)
  assert.equal(rev!.y, 326, '下一波 y = 并排波最高块底 298 + 28')
  assert.equal(layout.stageLinks.length, 1)
  const link = layout.stageLinks[0]!
  assert.equal(link.key, '0:qa->1:rev')
  assert.equal(link.fromIndex, 1, 'fromIndex = 源波最后一块（qa），不是首块')
  assert.equal(link.toIndex, 2)
  assert.equal(link.fromWave, 0)
  assert.equal(link.toWave, 1)
  // 源锚点 y = 波底 12+286+4 = 302（不是 qa 自身底 112+4）；目标 single 居中 x=255；目标 y-4=322。
  assert.equal(link.d, 'M 255 302 L 255 322')
  // 源波整体：最后一块 qa 是 pending → upstreamDone=false；把 qa 改 done、dev 改 pending 仍 false。
  assert.equal(link.upstreamDone, false)

  const otherPending = flowOf([
    ...cardsOf('dev', 'dev', '开发', 4, T, T + 10 * MIN, 'pending'),
    ...cardsOf('qa', 'qa', 'QA', 1, T, T + 10 * MIN, 'done'),
    cardOf('rev0', 'rev', '审查', T + 20 * MIN, T + 30 * MIN),
  ])
  const layoutOther = flowLayoutOf(otherPending, 510)
  assert.equal(layoutOther.stages[1]!.allDone, true, '源最后一块自身 allDone=true')
  assert.equal(layoutOther.stageLinks[0]!.upstreamDone, false, '整波含未完成 → 仍 false')

  // 目标并排时共享同一源锚点（W=760：波 0 single → 波 1 parallel）。
  const fanout = flowOf([
    cardOf('s0', 'dev', '开发', T, T + 10 * MIN),
    cardOf('d1', 'dev', '开发', T + 20 * MIN, T + 30 * MIN),
    cardOf('q1', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
  ])
  const fan = flowLayoutOf(fanout, 760)
  // 波 0 y=12 H=100 → bottom=112；波 1 y=140；块宽 365，x=[12,383]，中心 194.5/565.5；cx=380。
  assert.equal(fan.stageLinks.length, 2)
  assert.deepEqual(fan.stageLinks.map((l) => l.d), [
    'M 380 116 L 194.5 136',
    'M 380 116 L 565.5 136',
  ])
  assert.deepEqual(fan.stageLinks.map((l) => l.fromIndex), [0, 0])
  assert.deepEqual(fan.stageLinks.map((l) => [l.fromWave, l.toWave]), [[0, 1], [0, 1]])
  assert.equal(new Set(fan.stageLinks.map((l) => l.key)).size, 2)
})

test('r80⑬ 退化目标波只连首块（后续堆叠块无入线）；同波无连线', () => {
  const flow = flowOf([
    cardOf('d0', 'dev', '开发', T, T + 10 * MIN),
    cardOf('d1', 'dev', '开发', T + 20 * MIN, T + 30 * MIN),
    cardOf('q1', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
  ])
  // W=509 → 波 1 退化 stacked：C=485，块 y=[140,268]。
  const layout = flowLayoutOf(flow, 509)
  assert.equal(layout.stages[1]!.waveLayout, 'stacked')
  assert.equal(layout.stages[2]!.waveLayout, 'stacked')
  assert.equal(layout.stageLinks.length, 1, '退化目标只连首块')
  const link = layout.stageLinks[0]!
  assert.equal(link.key, '0:dev->1:dev')
  assert.equal(link.fromIndex, 0)
  assert.equal(link.toIndex, 1, 'toIndex = 目标波首块')
  assert.equal(link.fromWave, 0)
  assert.equal(link.toWave, 1)
  // cx = round2(509/2) = 254.5；首块 x=12 width=485 → 中心 254.5；yStart=116、yEnd=136。
  assert.equal(link.d, 'M 254.5 116 L 254.5 136')
  assert.equal(layout.stageLinks.some((l) => l.toIndex === 2), false, '第二块（后续堆叠块）无入线')
  // 目标退化时若首块是多卡也无所谓——只一条线（本例每块 1 卡）。
  // 同波块间无连线：单波多块计划 stageLinks 为空。
  const singleWave = flowLayoutOf(multiRoleFlow(3), 760)
  assert.equal(singleWave.stages.length, 3)
  assert.deepEqual(singleWave.stageLinks, [])
})

test('r80⑭ 连线不穿卡片、始终落在两波之间的空带（混合 parallel/stacked/single 夹具）', () => {
  const flow = flowOf([
    // 波 0：三块 parallel（W=760）。
    cardOf('a0', 'ra', 'A', T, T + 10 * MIN),
    cardOf('b0', 'rb', 'B', T, T + 10 * MIN),
    cardOf('c0', 'rc', 'C', T, T + 10 * MIN),
    // 波 1：两块 parallel，各 2 卡 → 每块 H=162。
    ...cardsOf('d', 'rd', 'D', 2, T + 20 * MIN, T + 30 * MIN),
    ...cardsOf('e', 're', 'E', 2, T + 20 * MIN, T + 30 * MIN),
    // 波 2：single。
    cardOf('f0', 'rf', 'F', T + 40 * MIN, T + 50 * MIN),
  ])
  const layout = flowLayoutOf(flow, 760)
  assert.equal(layout.stageLinks.length, 2 + 1, '波0→波1（parallel 目标）两条分支 + 波1→波2（single 目标）一条')
  // 按波次求波底（并排 = 最高块底；stacked = 最后块底，均等于 max(y+H)）。
  const waveTops = new Map<number, number>()
  const waveBottoms = new Map<number, number>()
  for (const stage of layout.stages) {
    const wave = Number(stage.key.split(':')[0])
    waveTops.set(wave, Math.min(waveTops.get(wave) ?? Infinity, stage.y))
    waveBottoms.set(wave, Math.max(waveBottoms.get(wave) ?? -Infinity, stage.y + stage.height))
  }
  for (const link of layout.stageLinks) {
    const p = dPoints(link.d)
    const sourceBottom = waveBottoms.get(link.fromWave)!
    const targetTop = waveTops.get(link.toWave)!
    near(p.y1, sourceBottom + FLOW_CONNECTOR_INSET, '线起点 = 源波底 + 4')
    near(p.y2, targetTop - FLOW_CONNECTOR_INSET, '线终点 = 目标波顶 - 4')
    near(p.y2 - p.y1, FLOW_STAGE_GAP - 2 * FLOW_CONNECTOR_INSET, '线只在 20px 波间带内')
    // 斜线采样 21 点，不落在任何卡片矩形内部。
    for (let t = 0; t <= 20; t += 1) {
      const k = t / 20
      const px = p.x1 + (p.x2 - p.x1) * k
      const py = p.y1 + (p.y2 - p.y1) * k
      for (const card of layout.nodes) {
        const inside =
          px > card.x + 0.01 && px < card.x + card.width - 0.01 && py > card.y + 0.01 && py < card.y + card.height - 0.01
        assert.equal(inside, false, `线 ${link.key} 穿过卡片 ${card.node.id}`)
      }
    }
  }
  // 源的 fromIndex 是源波最后一块（索引为波内最后一块的 stage.index）。
  const sourceLast = new Map<number, number>()
  for (const stage of layout.stages) {
    const wave = Number(stage.key.split(':')[0])
    sourceLast.set(wave, Math.max(sourceLast.get(wave) ?? -1, stage.index))
  }
  for (const link of layout.stageLinks) {
    assert.equal(link.fromIndex, sourceLast.get(link.fromWave), 'fromIndex = 源波最后一块 index')
    // 都是从源波底中线 cx=W/2 出发（共享锚点）。
    const p = dPoints(link.d)
    assert.equal(p.x1, 380, '源锚点 x = W/2')
  }
  // 目标 parallel 时每个块都有一条来自上一波的线。
  const incoming = new Set(layout.stageLinks.map((l) => l.toIndex))
  for (const stage of layout.stages) {
    const wave = Number(stage.key.split(':')[0])
    if (wave === 0) continue
    assert.ok(incoming.has(stage.index), `阶段 ${stage.key} 应有来自上一波的入线`)
  }
})

/* ───────────────────────────── ⑤ 归一化/纯函数/边界 ───────────────────────────── */

test('r80⑮ 宽度归一化不变：<240/非有限/负值按 240 布局；296.9 取 296；m=2 在 240 下退化', () => {
  const flow = multiRoleFlow(2)
  for (const raw of [100, 239.9, NaN, Infinity, -Infinity, 0, -50, undefined]) {
    const layout = flowLayoutOf(flow, raw as unknown as number)
    assert.equal(layout.width, 240, `宽度 ${String(raw)} 归一化为 240`)
    assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
    assert.equal(layout.stages[0]!.width, 216)
    assert.equal(layout.stages[0]!.x, 12)
  }
  const floor = flowLayoutOf(flow, 296.9)
  assert.equal(floor.width, 296)
  assert.equal(floor.stages[0]!.width, 272)
  assert.equal(floor.stages[0]!.waveLayout, 'stacked')
})

test('r80⑯ 纯函数：不改入参（深冻结快照）、确定性、nodes = stages.flatMap(nodes)、不丢节点', () => {
  const base = flowOf([
    cardOf('d0', 'dev', '开发', T, T + 20 * MIN),
    cardOf('q0', 'qa', 'QA', T, T + 20 * MIN),
    cardOf('d1', 'dev', '开发', T + 30 * MIN, T + 40 * MIN),
  ])
  for (const width of [296, 510, 760, 1000]) {
    const snapshot = JSON.parse(JSON.stringify(base)) as FlowView
    const frozen = deepFreeze(JSON.parse(JSON.stringify(base)) as FlowView)
    const layout = flowLayoutOf(frozen, width)
    assert.deepEqual(JSON.parse(JSON.stringify(frozen)), snapshot, `w=${width} 入参未被改写`)
    assert.deepEqual(flowLayoutOf(frozen, width), layout, `w=${width} 两次调用 deepEqual`)
    assert.deepEqual(layout.stages.flatMap((s) => s.nodes), layout.nodes, 'nodes 就是阶段内卡片的展平')
    assert.equal(layout.nodes.length, base.nodes.length)
    assert.equal(new Set(layout.nodes.map((c) => c.node.id)).size, base.nodes.length)
  }
})

test('r80⑰ 空计划精确形状；单任务 single；全无时间多角色单波可按宽度并排/退化', () => {
  assert.deepEqual(flowLayoutOf(flowOf([]), 296), {
    width: 296,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
  const single = flowLayoutOf(flowOf([cardOf('only', 'dev', '开发', T, T + 10 * MIN)]), 760)
  assert.equal(single.stages.length, 1)
  assert.equal(single.stages[0]!.waveBlocks, 1)
  assert.equal(single.stages[0]!.waveLayout, 'single')
  assert.equal(single.stages[0]!.x, 12)
  assert.equal(single.stages[0]!.y, 12)
  assert.equal(single.stages[0]!.width, 736)
  assert.equal(single.stageLinks.length, 0)
  assert.equal(single.height, 12 + 100 + 12)

  const untimed = flowOf([
    cardOf('u0', 'qa', 'QA', undefined, undefined),
    cardOf('u1', 'dev', '开发', undefined, undefined),
    cardOf('u2', 'qa', 'QA', undefined, undefined),
  ])
  const wide = flowLayoutOf(untimed, 510)
  assert.deepEqual(wide.stages.map((s) => s.key), ['0:qa', '0:dev'])
  assert.deepEqual(wide.stages.map((s) => s.count), [2, 1])
  assert.deepEqual(wide.stages.map((s) => s.waveLayout), ['parallel', 'parallel'])
  assert.equal(wide.stages[0]!.x, 12)
  assert.equal(wide.stages[1]!.x, 258)
  assert.equal(wide.stages[0]!.y, 12)
  assert.equal(wide.stages[1]!.y, 12)
  assert.equal(wide.stageLinks.length, 0)
  const narrow = flowLayoutOf(untimed, 296)
  assert.deepEqual(narrow.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
  assert.equal(narrow.stages[1]!.y, 12 + narrow.stages[0]!.height + 28)
  assert.equal(narrow.stageLinks.length, 0)
})

/* ───────────────────────────── ⑥ 渲染/文案/样式 ───────────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>

interface HostNode {
  type: string
  props: Record<string, unknown>
}

const FLOW_CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const FLOW_CANVAS_SOURCE = readFileSync(FLOW_CANVAS_FILE, 'utf8')
const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const COMPILED_CANVAS = ts.transpileModule(FLOW_CANVAS_SOURCE, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
  fileName: FLOW_CANVAS_FILE,
}).outputText

function loadCanvasAtWidth(width: number): (props: Record<string, unknown>) => unknown {
  const hooks: Record<string, unknown> = {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => ':r80:',
    useRef: (value: unknown) => ({ current: value }),
    // FlowCanvas 唯一的 useState 是量到的宽度：直接给目标宽度，免掉 ResizeObserver 路径。
    useState: () => [width, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
  const localRequire = (id: string): unknown => {
    if (id === 'react') return hooks
    if (id.startsWith('.')) return require(join(dirname(FLOW_CANVAS_FILE), id))
    return require(id)
  }
  const moduleShim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', COMPILED_CANVAS)(localRequire, moduleShim, moduleShim.exports)
  return moduleShim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
}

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

/** 直接子节点展平（去掉 null/boolean），用于检查「名字 → 同时 → 数量」的插入顺序。 */
function flatChildren(node: HostNode): unknown[] {
  const out: unknown[] = []
  const push = (child: unknown): void => {
    if (Array.isArray(child)) {
      for (const c of child) push(c)
      return
    }
    if (child === null || child === undefined || typeof child === 'boolean') return
    out.push(child)
  }
  push(node.props.children)
  return out
}

function byHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((node) => node.props[hook] !== undefined)
}

function renderFlow(flow: FlowView, width: number, extraProps: Record<string, unknown> = {}): HostNode[] {
  const FlowCanvas = loadCanvasAtWidth(width)
  return elementsOf(FlowCanvas({ flow, onSelectTask: () => {}, ...extraProps }))
}

test('r80⑱ 渲染（并排 W=760）：wave-layout 属性、阶段头 aria 同时后缀、图例同时文段与画布 aria', () => {
  const flow = flowOf([
    ...cardsOf('d', 'dev', '开发', 2, T, T + 10 * MIN),
    cardOf('q0', 'qa', 'QA', T, T + 10 * MIN),
    cardOf('r0', 'rev', '代码审查员', T + 20 * MIN, T + 30 * MIN),
  ])
  const layout = flowLayoutOf(flow, 760)
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['parallel', 'parallel', 'single'])
  const nodes = renderFlow(flow, 760)

  const stageEls = byHook(nodes, 'data-flow-stage')
  assert.deepEqual(stageEls.map((s) => s.props['data-flow-wave-layout']), ['parallel', 'parallel', 'single'])
  // 并排不渲染「同时」徽标（并置已自明）。
  assert.equal(byHook(nodes, 'data-flow-stage-concurrent').length, 0)

  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => String(h.props['aria-label'])), [
    '阶段 01：开发，共 2 个任务，全部完成，与同波次其他 1 块同时进行',
    '阶段 02：QA，共 1 个任务，全部完成，与同波次其他 1 块同时进行',
    '阶段 03：代码审查员，共 1 个任务，全部完成',
  ])

  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    String(canvas.props['aria-label']),
    '阶段流程，共 3 个阶段、4 个任务，自上而下；实线箭头表示上一波次全部完成，虚线表示未全部完成；并排或标「同时」的阶段块属于同一波次，同时进行',
  )

  const legend = byHook(nodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(
    legend[0]!.props.title,
    '实线 = 上一波次全部完成；虚线 = 上一波次未全部完成；并排或标「同时」的阶段块 = 同一波次同时进行',
  )
  assert.equal(
    textOf(legend[0]),
    '并排或标「同时」的阶段块 = 同一波次同时进行实线 = 上一波次全部完成虚线 = 上一波次未全部完成',
  )
  // 文段顺序：同时文段在最前、随后才是实线/虚线两段既有图例。
  const legendChildren = flatChildren(legend[0]!)
  assert.equal(legendChildren[0], '并排或标「同时」的阶段块 = 同一波次同时进行')
  assert.equal((legendChildren[1] as HostNode).props['data-legend-line'], 'solid')
  assert.equal(legendChildren[2], '实线 = 上一波次全部完成')
  assert.equal((legendChildren[3] as HostNode).props['data-legend-line'], 'dashed')
  assert.equal(legendChildren[4], '虚线 = 上一波次未全部完成')
})

test('r80⑲ 渲染（退化 W=296）：每块渲染可见「同时」徽标（名字后、数量前）、图例只显示同时文段、画布 aria', () => {
  const flow = flowOf([
    ...cardsOf('d', 'dev', '开发', 2, T, T + 10 * MIN),
    cardOf('q0', 'qa', 'QA', T, T + 10 * MIN),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
  const nodes = renderFlow(flow, 296)

  const stageEls = byHook(nodes, 'data-flow-stage')
  assert.deepEqual(stageEls.map((s) => s.props['data-flow-wave-layout']), ['stacked', 'stacked'])

  const concurrent = byHook(nodes, 'data-flow-stage-concurrent')
  assert.equal(concurrent.length, 2, '每个退化块各渲染一个「同时」徽标')
  for (const el of concurrent) {
    assert.equal(el.type, 'span')
    assert.equal(textOf(el), '同时')
    assert.equal(el.props['aria-hidden'], 'true')
  }

  const heads = byHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(heads.map((h) => String(h.props['aria-label'])), [
    '阶段 01：开发，共 2 个任务，全部完成，与同波次其他 1 块同时进行',
    '阶段 02：QA，共 1 个任务，全部完成，与同波次其他 1 块同时进行',
  ])
  // 徽标位于 [data-flow-stage-name] 之后、[data-flow-stage-count] 之前。
  const devHead = heads.find((h) => String(h.props['aria-label']).includes('开发'))!
  const devChildren = flatChildren(devHead)
  const hooksOfChild = devChildren.map((c) => (isElement(c) ? Object.keys(c.props) : []))
  const idxName = hooksOfChild.findIndex((keys) => keys.includes('data-flow-stage-name'))
  const idxConcurrent = hooksOfChild.findIndex((keys) => keys.includes('data-flow-stage-concurrent'))
  const idxCount = hooksOfChild.findIndex((keys) => keys.includes('data-flow-stage-count'))
  assert.ok(idxName >= 0 && idxConcurrent > idxName, '同时徽标必须在角色名之后')
  assert.ok(idxCount > idxConcurrent, '同时徽标必须在数量徽标之前')
  // 单卡块不渲染数量徽标。
  const qaHead = heads.find((h) => String(h.props['aria-label']).includes('QA'))!
  assert.equal(flatChildren(qaHead).some((c) => isElement(c) && 'data-flow-stage-count' in c.props), false)

  // 无跨波连线但 hasConcurrent → 图例仍渲染，且只有同时文段。
  const legend = byHook(nodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(legend[0]!.props.title, '并排或标「同时」的阶段块 = 同一波次同时进行')
  assert.equal(textOf(legend[0]), '并排或标「同时」的阶段块 = 同一波次同时进行')
  assert.equal(flatChildren(legend[0]!).some((c) => isElement(c) && 'data-legend-line' in c.props), false)

  const canvas = nodes.find((n) => n.props['data-flow-canvas'] !== undefined)!
  assert.equal(
    String(canvas.props['aria-label']),
    '阶段流程，共 2 个阶段、3 个任务，自上而下；并排或标「同时」的阶段块属于同一波次，同时进行',
  )
})

test('r80⑳ 渲染（单块/仅有连线）：不新增同时文案与徽标；仅连线时图例/画布 aria 逐字保持 r78', () => {
  // 单块单波：无连线、无并发 → 无图例、无徽标、无同时后缀。
  const singleWave = flowOf(cardsOf('d', 'dev', '开发', 2, T, T + 10 * MIN))
  const singleNodes = renderFlow(singleWave, 296)
  assert.equal(byHook(singleNodes, 'data-flow-stage-concurrent').length, 0)
  assert.equal(byHook(singleNodes, 'data-flow-legend').length, 0)
  assert.equal(
    String(byHook(singleNodes, 'data-flow-stage-head')[0]!.props['aria-label']),
    '阶段 01：开发，共 2 个任务，全部完成',
  )
  assert.equal(
    String(singleNodes.find((n) => n.props['data-flow-canvas'] !== undefined)!.props['aria-label']),
    '阶段流程，共 1 个阶段、2 个任务，自上而下',
  )

  // 两波、每波单块 → 有连线，但无 waveBlocks>1 → 旧文案逐字不变。
  const twoWaves = flowOf([
    cardOf('d0', 'dev', '开发', T, T + 10 * MIN),
    cardOf('q0', 'qa', 'QA', T + 20 * MIN, T + 30 * MIN),
  ])
  const twoNodes = renderFlow(twoWaves, 296)
  assert.equal(byHook(twoNodes, 'data-flow-stage-concurrent').length, 0)
  assert.equal(
    String(twoNodes.find((n) => n.props['data-flow-canvas'] !== undefined)!.props['aria-label']),
    '阶段流程，共 2 个阶段、2 个任务，自上而下；实线箭头表示上一波次全部完成，虚线表示未全部完成',
  )
  const legend = byHook(twoNodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(legend[0]!.props.title, '实线 = 上一波次全部完成；虚线 = 上一波次未全部完成')
  assert.equal(textOf(legend[0]), '实线 = 上一波次全部完成虚线 = 上一波次未全部完成')
  for (const head of byHook(twoNodes, 'data-flow-stage-head')) {
    assert.equal(String(head.props['aria-label']).includes('同时'), false, '单块波阶段头不得出现同时后缀')
  }
  // 源码里没有「上一阶段」旧文案残留。
  assert.equal(FLOW_CANVAS_SOURCE.includes('上一阶段'), false, 'FlowCanvas 不应再有「上一阶段」旧文案')
})

test('r80㉑ 样式规则仅用宿主 token（font 简写）：[data-flow-stage-concurrent] 位于 flow 段', () => {
  const rulePattern = /\[data-region="task-flow"\] \[data-flow-stage-concurrent\]\s*\{([^}]*)\}/
  const match = rulePattern.exec(STYLES_SOURCE)
  assert.ok(match !== null, 'styles.ts 缺少 [data-flow-stage-concurrent] 规则')
  const body = match[1]!
  assert.ok(body.includes('font: var(--dsw-font-xxxs-11'), '字号必须用 font: var(...) 简写')
  assert.equal(/font-size\s*:/.test(body), false, '不得使用 font-size: var(...)')
  assert.ok(body.includes('height: 18px'), '同时徽标高 18px')
  assert.ok(body.includes('flex: 0 0 auto'), '徽标不收缩')
  // 旧 stage-count 规则仍在（不删覆盖）。
  assert.ok(/\[data-region="task-flow"\] \[data-flow-stage-count\]\s*\{/.test(STYLES_SOURCE))
})
