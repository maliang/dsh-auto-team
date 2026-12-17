/**
 * r80 · QA 独立验收（w3）：同一波次内并行角色块并排布局。
 *
 * 口径：docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md §2–§8。
 * 与实现方 test/r80-flow-wave-parallel.test.ts 独立：这里使用另一组角色（arch/ops/sec）、
 * 另一组任务 id、另一组时间基准（B = 1766000000000ms），按设计逐值硬编码期望几何，
 * 另锁「同时」语义在 DOM/aria/图例/CSS 的承载与 r78 单块回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  FLOW_STAGE_PARALLEL_MIN,
  FLOW_WAVE_BLOCK_GAP,
  flowLayoutOf,
  flowStageIconOf,
} from '../src/client/viewmodel.ts'
import type { FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/* ───────────────────────────── 独立夹具 ───────────────────────────── */

const B = 1_766_000_000_000
const MIN = 60_000
const ROLE_NAME: Record<string, string> = { arch: '架构', ops: '运维', sec: '安全' }

/** 任务卡：startMin/endMin 为相对 B 的分钟数；null 表示无时间。 */
function task(
  id: string,
  roleId: string,
  startMin: number | null,
  endMin: number | null,
  status: TaskStatus = 'done',
): FlowNodeView {
  const duration =
    startMin === null || endMin === null
      ? ({ state: 'not-started', text: '未开始' } as const)
      : ({
          state: 'done',
          text: '计时中',
          startAt: B + startMin * MIN,
          endAt: B + endMin * MIN,
        } as const)
  return {
    id,
    title: `任务-${id}`,
    status,
    roleId,
    roleName: ROLE_NAME[roleId] ?? roleId,
    column: 0,
    row: 0,
    usage: { source: 'provider', text: '1.00K', tokens: { total: 1000 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[]): FlowView {
  return { nodes, edges: [], columns: 4, rows: 4 }
}

type Layout = ReturnType<typeof flowLayoutOf>
type Stage = Layout['stages'][number]

function near(actual: number, expected: number, label: string, eps = 0.02): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}：期望 ${expected}（±${eps}），实际 ${actual}`,
  )
}

function stageByKey(layout: Layout, key: string): Stage {
  const found = layout.stages.filter((stage) => stage.key === key)
  assert.equal(found.length, 1, `stage ${key} 应恰好出现一次，实际 ${found.length}`)
  return found[0]!
}

function cardsOfStage(layout: Layout, key: string) {
  return stageByKey(layout, key).nodes
}

/** 每张卡必须落在自己的阶段块矩形内，且 stageIndex/stageKey 与所属块一致。 */
function assertCardsInsideBlocks(layout: Layout): void {
  for (const stage of layout.stages) {
    assert.equal(stage.nodes.length, stage.count, `${stage.key} nodes 数应等于 count`)
    for (const card of stage.nodes) {
      assert.equal(card.stageKey, stage.key, `${card.node.id} 的 stageKey`)
      assert.equal(card.stageIndex, stage.index, `${card.node.id} 的 stageIndex`)
      assert.ok(card.x >= stage.x - 0.02, `${card.node.id} 左缘越出 ${stage.key}`)
      assert.ok(card.y >= stage.y - 0.02, `${card.node.id} 顶缘越出 ${stage.key}`)
      assert.ok(
        card.x + card.width <= stage.x + stage.width + 0.02,
        `${card.node.id} 右缘越出 ${stage.key}`,
      )
      assert.ok(
        card.y + card.height <= stage.y + stage.height + 0.02,
        `${card.node.id} 底缘越出 ${stage.key}`,
      )
      assert.equal(card.height, 56, `${card.node.id} 卡高`)
    }
  }
}

/** 任意两张卡矩形不相交（含边界重叠也算失败）。 */
function assertNoCardOverlap(layout: Layout): void {
  for (let i = 0; i < layout.nodes.length; i += 1) {
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      const a = layout.nodes[i]!
      const b = layout.nodes[j]!
      const overlap =
        a.x < b.x + b.width &&
        b.x < a.x + a.width &&
        a.y < b.y + b.height &&
        b.y < a.y + a.height
      assert.equal(
        overlap,
        false,
        `${a.node.id} 与 ${b.node.id} 卡片矩形相交：${JSON.stringify([a.x, a.y, a.width, a.height])} / ${JSON.stringify([b.x, b.y, b.width, b.height])}`,
      )
    }
  }
}

/* ───────────────────────────── ① 同波并排 + 均分 + 波高 + 总高 ───────────────────────────── */

test('QA01 同波两角色 W=760：x 不同、y 相同、块宽均分、波高=最高块、总高按末波底+12', () => {
  const flow = flowOf([
    task('a1', 'arch', 0, 10),
    task('a2', 'arch', 1, 11),
    task('a3', 'arch', 2, 12),
    task('o1', 'ops', 0, 10),
    task('s1', 'sec', 20, 30),
  ])
  const layout = flowLayoutOf(flow, 760)
  assert.equal(layout.width, 760)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:arch', '0:ops', '1:sec'])
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [2, 2, 1])
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['parallel', 'parallel', 'single'])

  const [arch, ops, sec] = layout.stages as [Stage, Stage, Stage]
  // 并排：x 不同、y 相同；块宽 (736-6)/2 = 365；块间距 6；右缘 748 = W-12。
  assert.equal(arch.x, 12)
  assert.equal(ops.x, 383)
  assert.equal(arch.y, 12)
  assert.equal(ops.y, 12)
  assert.equal(arch.width, 365)
  assert.equal(ops.width, 365)
  assert.equal(ops.x - (arch.x + arch.width), 6)
  assert.equal(ops.x + ops.width, 748)
  assert.ok(arch.width >= FLOW_STAGE_PARALLEL_MIN, '并排块宽不得小于最小阈值')
  // 块内列/卡宽按块宽重算：365 < 486 → 单列、cardW=365。
  for (const stage of [arch, ops]) {
    assert.equal(stage.cols, 1)
    assert.equal(stage.headWidth, 365)
    assert.equal(stage.headHeight, 36)
    assert.equal(stage.nodes[0]!.width, 365)
  }
  // 块高：arch 3 卡 = 36+8+3*56+2*6 = 224；ops 1 卡 = 100。
  assert.equal(arch.height, 224)
  assert.equal(ops.height, 100)
  assert.equal(sec.height, 100)
  // 波高 = 最高块 224，下一波 y = 12+224+28 = 264（不取较短块底 112+28）。
  assert.equal(sec.y, 264)
  // 总高 = 末波 y 264 + 100 + 12 = 376。
  assert.equal(layout.height, 376)
  // 卡片：arch 三行 y=56/118/180，ops 单卡 y=56；并排块内 x 各自块左缘。
  assert.deepEqual(cardsOfStage(layout, '0:arch').map((c) => [c.x, c.y]), [
    [12, 56],
    [12, 118],
    [12, 180],
  ])
  assert.deepEqual(cardsOfStage(layout, '0:ops').map((c) => [c.x, c.y]), [[383, 56]])
  assert.equal(sec.nodes[0]!.x, 12)
  assert.equal(sec.nodes[0]!.y, 264 + 44)
  assertCardsInsideBlocks(layout)
  assertNoCardOverlap(layout)

  // 波高必须是 max(H) 而非首块高：首块 1 卡(100)、次块 3 卡(224) → 下一波 y 仍为 12+224+28=264。
  const shortFirst = flowLayoutOf(
    flowOf([
      task('arch1', 'arch', 0, 10),
      task('ops1', 'ops', 0, 10),
      task('ops2', 'ops', 1, 11),
      task('ops3', 'ops', 2, 12),
      task('sec1', 'sec', 20, 30),
    ]),
    760,
  )
  assert.deepEqual(shortFirst.stages.map((s) => [s.key, s.y, s.height]), [
    ['0:arch', 12, 100],
    ['0:ops', 12, 224],
    ['1:sec', 264, 100],
  ])
  assert.equal(shortFirst.height, 376, '下一波不得按首块 100 的高度提前摆放')
})

/* ───────────────────────────── ② 多宽度块宽均分 + 阈值表 ───────────────────────────── */

test('QA02 块宽均分公式：m=2@510/1006、m=3@760/1000、m=4@1248 的 x/宽/gap 逐值', () => {
  // m=2 @510：C=486 → blockW=240，x=[12,258]，卡宽 240。
  {
    const layout = flowLayoutOf(flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10)]), 510)
    const [a, o] = layout.stages as [Stage, Stage]
    assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['parallel', 'parallel'])
    assert.equal(a.width, 240)
    assert.equal(o.width, 240)
    assert.equal(a.x, 12)
    assert.equal(o.x, 258)
    assert.equal(a.y, 12)
    assert.equal(o.y, 12)
    assert.equal(a.cols, 1)
    assert.equal(a.nodes[0]!.width, 240)
    assert.equal(layout.height, 12 + 100 + 12)
    assertCardsInsideBlocks(layout)
  }
  // m=3 @760：C=736 → blockW=round2(724/3)=241.33，x=[12,259.33,506.66]。
  {
    const layout = flowLayoutOf(
      flowOf([
        task('a', 'arch', 0, 10),
        task('o', 'ops', 0, 10),
        task('s', 'sec', 0, 10),
      ]),
      760,
    )
    assert.deepEqual(
      layout.stages.map((s) => [s.x, s.width, s.y]),
      [
        [12, 241.33, 12],
        [259.33, 241.33, 12],
        [506.66, 241.33, 12],
      ],
    )
    assert.ok(layout.stages[2]!.x + layout.stages[2]!.width <= 760 - 12 + 0.02)
    assert.equal(layout.height, 12 + 100 + 12)
    assertCardsInsideBlocks(layout)
  }
  // m=2 @1006：C=982 → blockW=488（≥486 → 双列），cardW=round2(482/2)=241，x=[12,506]。
  {
    const layout = flowLayoutOf(
      flowOf([
        task('a1', 'arch', 0, 10),
        task('a2', 'arch', 1, 11),
        task('a3', 'arch', 2, 12),
        task('o1', 'ops', 0, 10),
        task('o2', 'ops', 1, 11),
      ]),
      1006,
    )
    const [a, o] = layout.stages as [Stage, Stage]
    assert.equal(a.x, 12)
    assert.equal(o.x, 506)
    assert.equal(a.width, 488)
    assert.equal(o.width, 488)
    assert.equal(a.cols, 2)
    assert.equal(o.cols, 2)
    assert.equal(a.nodes[0]!.width, 241)
    assert.equal(o.nodes[0]!.width, 241)
    assert.equal(a.height, 162) // 3 卡 2 列 → 2 行 = 36+8+112+6
    assert.equal(o.height, 100) // 2 卡 1 行
    // arch 行 0：x=12, 12+241+6=259；行 1：y=12+44+62=118。
    assert.deepEqual(a.nodes.map((c) => [c.x, c.y]), [
      [12, 56],
      [259, 56],
      [12, 118],
    ])
    assert.deepEqual(o.nodes.map((c) => [c.x, c.y]), [
      [506, 56],
      [753, 56],
    ])
    assert.equal(layout.height, 12 + 162 + 12)
    assertCardsInsideBlocks(layout)
    assertNoCardOverlap(layout)
  }
  // m=3 @1000：C=976 → blockW=round2(964/3)=321.33，x=[12,339.33,666.66]。
  {
    const layout = flowLayoutOf(
      flowOf([
        task('a', 'arch', 0, 10),
        task('o', 'ops', 0, 10),
        task('s', 'sec', 0, 10),
      ]),
      1000,
    )
    assert.deepEqual(
      layout.stages.map((s) => [s.x, s.width]),
      [
        [12, 321.33],
        [339.33, 321.33],
        [666.66, 321.33],
      ],
    )
    assert.ok(layout.stages[2]!.x + layout.stages[2]!.width <= 1000 - 12 + 0.02)
  }
  // m=4 @1248：C=1224 → blockW=round2(1206/4)=301.5，x=[12,319.5,627,934.5]。
  {
    const layout = flowLayoutOf(
      flowOf([
        task('a', 'arch', 0, 10),
        task('o', 'ops', 0, 10),
        task('s', 'sec', 0, 10),
        task('d', 'data', 0, 10),
      ]),
      1248,
    )
    assert.deepEqual(
      layout.stages.map((s) => [s.x, s.width]),
      [
        [12, 301.5],
        [319.5, 301.5],
        [627, 301.5],
        [934.5, 301.5],
      ],
    )
    assert.equal(layout.stages[3]!.x + layout.stages[3]!.width, 1236)
    assert.equal(layout.stages[0]!.y, 12)
    assert.equal(layout.stages[3]!.y, 12)
  }
})

test('QA03 宽度阈值表：m=2/3/4/5 各自在临界宽度下方 stacked、临界处 parallel 且块宽=240', () => {
  const cases: Array<[m: number, belowW: number, atW: number]> = [
    [2, 509, 510],
    [3, 755, 756],
    [4, 1000, 1002],
    [5, 1247, 1248],
  ]
  const rolePool = ['arch', 'ops', 'sec', 'data', 'review']
  for (const [m, belowW, atW] of cases) {
    const mk = () =>
      flowOf(rolePool.slice(0, m).map((r) => task(`${r}-1`, r, 0, 10)))
    const below = flowLayoutOf(mk(), belowW)
    assert.equal(below.width, belowW)
    assert.equal(below.stages.length, m)
    assert.deepEqual(
      below.stages.map((s) => s.waveLayout),
      Array(m).fill('stacked'),
      `m=${m} @${belowW} 必须退化竖排`,
    )
    for (let j = 0; j < m; j += 1) {
      const stage = below.stages[j]!
      assert.equal(stage.width, belowW - 24)
      assert.equal(stage.x, 12)
      assert.equal(stage.y, 12 + j * 128) // 全宽 1 卡 H=100，块间 28
      assert.equal(stage.waveBlocks, m)
    }
    // 总高 = 首块 y 12 + 堆叠波高 (m*100+(m-1)*28) + 12。
    assert.equal(below.height, 12 + m * 100 + (m - 1) * 28 + 12)
    assertCardsInsideBlocks(below)
    assertNoCardOverlap(below)

    const at = flowLayoutOf(mk(), atW)
    assert.equal(at.width, atW)
    assert.deepEqual(
      at.stages.map((s) => s.waveLayout),
      Array(m).fill('parallel'),
      `m=${m} @${atW} 必须并排`,
    )
    for (let j = 0; j < m; j += 1) {
      const stage = at.stages[j]!
      assert.equal(stage.width, 240, `m=${m} @${atW} 块宽应为 240`)
      assert.equal(stage.x, 12 + j * 246)
      assert.equal(stage.y, 12)
      assert.ok(stage.width >= FLOW_STAGE_PARALLEL_MIN)
      assert.equal(stage.cols, 1)
      assert.equal(stage.nodes[0]!.width, 240)
    }
    assert.equal(at.height, 12 + 100 + 12)
    assertCardsInsideBlocks(at)
    // 设计常量与阈值表一致：W ≥ 246m+18（C ≥ 240m+6(m-1)）。
    assert.equal(FLOW_STAGE_PARALLEL_MIN, 240)
    assert.equal(FLOW_WAVE_BLOCK_GAP, 6)
    assert.equal(240 * m + 6 * (m - 1), atW - 24)
  }
  // m=4 在 W=1001 时 C=977 → 候选 239.75 仍 <240 → 仍退化（临界是 1002 而非 1001）。
  const oneMore = flowLayoutOf(
    flowOf(['arch', 'ops', 'sec', 'data'].map((r) => task(`${r}-1`, r, 0, 10))),
    1001,
  )
  assert.deepEqual(oneMore.stages.map((s) => s.waveLayout), Array(4).fill('stacked'))
  assert.equal(oneMore.stages[0]!.width, 977)
})

/* ───────────────────────────── ③ 退化竖排 + 同时语义 + 逐波退化 ───────────────────────────── */

test('QA04 宽度不足 W=296 退化竖排：块全宽 x=12、y 按 H+28 累加、总高；同时标注字段仍在', () => {
  const flow = flowOf([
    task('a1', 'arch', 0, 10),
    task('a2', 'arch', 1, 11),
    task('a3', 'arch', 2, 12),
    task('a4', 'arch', 3, 13),
    task('o1', 'ops', 0, 10),
    task('o2', 'ops', 1, 11),
    task('s1', 'sec', 20, 30),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked', 'single'])
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [2, 2, 1])
  const [arch, ops, sec] = layout.stages as [Stage, Stage, Stage]
  assert.equal(arch.x, 12)
  assert.equal(ops.x, 12)
  assert.equal(arch.width, 272)
  assert.equal(ops.width, 272)
  assert.equal(arch.cols, 1)
  assert.equal(arch.nodes[0]!.width, 272)
  // arch 4 卡 H=286；ops 2 卡 H=162；stacked y = 12 / 12+286+28=326。
  assert.equal(arch.height, 286)
  assert.equal(ops.height, 162)
  assert.equal(arch.y, 12)
  assert.equal(ops.y, 326)
  // 退化块不是「一层」：第二块在首块下方并留 28px。
  assert.ok(ops.y >= arch.y + arch.height + 28 - 0.02)
  assert.equal(arch.allDone, true)
  // 下一波（sec）y = 12 + (286+28+162) + 28 = 516；总高 = 516+100+12 = 628。
  assert.equal(sec.y, 516)
  assert.equal(layout.height, 628)
  assert.deepEqual(arch.nodes.map((c) => c.y), [56, 118, 180, 242])
  assert.deepEqual(ops.nodes.map((c) => c.y), [370, 432])
  assert.equal(layout.stageLinks.length, 1)
  assert.equal(layout.stageLinks[0]!.toIndex, 2, '后续单块波应连到 sec')
  assertCardsInsideBlocks(layout)
  assertNoCardOverlap(layout)
})

test('QA05 退化波 W=510 m=3：块宽全宽 C、块内仍按 r75 双列（cols=2/cardW=240），不得压成 1 列', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('a2', 'arch', 1, 11),
      task('o1', 'ops', 0, 10),
      task('o2', 'ops', 1, 11),
      task('s1', 'sec', 0, 10),
    ]),
    510,
  )
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked', 'stacked'])
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [3, 3, 3])
  for (const stage of layout.stages) {
    assert.equal(stage.width, 486)
    assert.equal(stage.headWidth, 486)
    assert.equal(stage.x, 12)
    assert.equal(stage.cols, 2, `${stage.key} 退化后块内仍应按 C=486 双列`)
    assert.equal(stage.nodes[0]!.width, 240)
    assert.equal(stage.height, 100, '2 卡双列 = 1 行')
  }
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 140, 268])
  assert.deepEqual(cardsOfStage(layout, '0:arch').map((c) => [c.x, c.y]), [
    [12, 56],
    [258, 56],
  ])
  assert.equal(layout.height, 12 + 3 * 100 + 2 * 28 + 12)
  assertCardsInsideBlocks(layout)
  assertNoCardOverlap(layout)
})

test('QA06 逐波退化：W=510 同图波0(2角色)并排 → 波1(3角色)堆叠 → 波2单块，y/总高逐波衔接', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('o1', 'ops', 0, 10),
      task('a2', 'arch', 20, 30),
      task('o2', 'ops', 20, 30),
      task('s2', 'sec', 20, 30),
      task('s3', 'sec', 40, 50),
    ]),
    510,
  )
  assert.deepEqual(
    layout.stages.map((s) => s.key),
    ['0:arch', '0:ops', '1:arch', '1:ops', '1:sec', '2:sec'],
  )
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [2, 2, 3, 3, 3, 1])
  assert.deepEqual(
    layout.stages.map((s) => s.waveLayout),
    ['parallel', 'parallel', 'stacked', 'stacked', 'stacked', 'single'],
  )
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 12, 140, 268, 396, 524])
  assert.deepEqual(layout.stages.map((s) => s.x), [12, 258, 12, 12, 12, 12])
  assert.deepEqual(layout.stages.map((s) => s.width), [240, 240, 486, 486, 486, 486])
  // 波0 高 100 → 波1 y=140；波1 堆叠高 356 → 波2 y=524；总高 524+100+12=636。
  assert.equal(layout.height, 636)
  assert.deepEqual(layout.stageLinks.map((l) => l.key), ['0:ops->1:arch', '1:sec->2:sec'])
  assertCardsInsideBlocks(layout)
  assertNoCardOverlap(layout)
})

/* ───────────────────────────── ④ 跨波连线分叉 + upstreamDone 整波 ───────────────────────────── */

test('QA07 波0单块 → 波1并排两块：两条线共享源锚点、各自终点；fromWave/toWave/fromIndex/toIndex 逐值', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('o1', 'ops', 20, 30),
      task('o2', 'ops', 21, 31),
      task('s1', 'sec', 20, 30),
    ]),
    760,
  )
  assert.deepEqual(layout.stages.map((s) => [s.key, s.x, s.y]), [
    ['0:arch', 12, 12],
    ['1:ops', 12, 140],
    ['1:sec', 383, 140],
  ])
  assert.equal(layout.stageLinks.length, 2)
  assert.deepEqual(
    layout.stageLinks.map((l) => [
      l.key,
      l.fromWave,
      l.toWave,
      l.fromIndex,
      l.toIndex,
      l.upstreamDone,
      l.d,
    ]),
    [
      ['0:arch->1:ops', 0, 1, 0, 1, true, 'M 380 116 L 194.5 136'],
      ['0:arch->1:sec', 0, 1, 0, 2, true, 'M 380 116 L 565.5 136'],
    ],
  )
  assert.equal(new Set(layout.stageLinks.map((l) => l.key)).size, 2, 'link key 必须唯一')
  // 同波块间零连线：所有 link 都从波 0 到波 1。
  for (const link of layout.stageLinks) {
    assert.equal(link.toWave, link.fromWave + 1)
  }
})

test('QA08 upstreamDone 取源波整波而非源块 allDone：源块 done 但同波另一块未完成 → 两条分流线均虚线', () => {
  const mixed = flowOf([
    task('a1', 'arch', 0, 10, 'running'),
    task('o1', 'ops', 0, 10, 'done'),
    task('s1', 'sec', 20, 30, 'done'),
  ])
  const layout = flowLayoutOf(mixed, 760)
  const from = stageByKey(layout, '0:ops') // 源波最后一块（fromIndex 锚点块）
  assert.equal(from.allDone, true, '源锚点块自身全部完成')
  assert.equal(from.index, 1)
  assert.equal(layout.stageLinks.length, 1)
  const link = layout.stageLinks[0]!
  assert.equal(link.key, '0:ops->1:sec')
  assert.equal(link.fromIndex, 1)
  assert.equal(link.toIndex, 2)
  assert.equal(link.fromWave, 0)
  assert.equal(link.toWave, 1)
  assert.equal(link.upstreamDone, false, '源波还有 arch 未完成 → 整波未完成 → 虚线')
  assert.equal(link.d, 'M 380 116 L 380 136')

  const allDone = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10, 'done'),
      task('o1', 'ops', 0, 10, 'done'),
      task('s1', 'sec', 20, 30, 'done'),
    ]),
    760,
  )
  assert.deepEqual(
    allDone.stageLinks.map((l) => [l.key, l.upstreamDone]),
    [['0:ops->1:sec', true]],
    '源波全部 done → 实线',
  )
})

test('QA09 目标波 stacked 只连首块；退化目标波后续块无入线；连线只在两波间 20px 空带内', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('o1', 'ops', 20, 30),
      task('o2', 'ops', 21, 31),
      task('s1', 'sec', 20, 30),
    ]),
    509,
  )
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:arch', '1:ops', '1:sec'])
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['single', 'stacked', 'stacked'])
  assert.deepEqual(layout.stages.map((s) => s.y), [12, 140, 330])
  assert.equal(layout.stageLinks.length, 1, '退化目标波只连首块，不能每块一条')
  const link = layout.stageLinks[0]!
  assert.deepEqual(
    [link.key, link.fromWave, link.toWave, link.fromIndex, link.toIndex],
    ['0:arch->1:ops', 0, 1, 0, 1],
  )
  assert.equal(link.d, 'M 254.5 116 L 254.5 136')
  assert.equal(link.upstreamDone, true)
  assert.equal(
    layout.stageLinks.some((l) => l.toIndex === 2),
    false,
    'stacked 第二块 sec 不应有入线',
  )

  // 线段的 y 范围严格落在源波底与目标波顶之间的空带内，且不穿过任何卡片矩形。
  const yStart = 116
  const yEnd = 136
  assert.ok(yStart >= 12 + 100, '起点在源波底之后')
  assert.ok(yEnd <= 140, '终点在目标波顶之前')
  for (const card of layout.nodes) {
    const cardTop = card.y
    const cardBottom = card.y + card.height
    const intersectsY = cardBottom > yStart && cardTop < yEnd
    assert.equal(intersectsY, false, `${card.node.id} 被连线穿过 y 区间 [${cardTop},${cardBottom}]`)
  }
})

test('QA10 并排波里的卡片不被跨波连线穿过（线段 bbox 与卡片矩形不相交）', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('o1', 'ops', 20, 30),
      task('o2', 'ops', 21, 31),
      task('s1', 'sec', 20, 30),
    ]),
    760,
  )
  assert.equal(layout.stageLinks.length, 2)
  for (const link of layout.stageLinks) {
    const m = /^M ([\d.]+) ([\d.]+) L ([\d.]+) ([\d.]+)$/.exec(link.d)
    assert.ok(m, `d 应为两段直线：${link.d}`)
    const [x1, y1, x2, y2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
    const minX = Math.min(x1, x2)
    const maxX = Math.max(x1, x2)
    const minY = Math.min(y1, y2)
    const maxY = Math.max(y1, y2)
    for (const card of layout.nodes) {
      const hits =
        card.x < maxX && minX < card.x + card.width && card.y < maxY && minY < card.y + card.height
      assert.equal(hits, false, `${link.key} 的线段 bbox 穿过卡片 ${card.node.id}`)
    }
  }
  // 同波块间不画线：W=760 仅一个并排波时 stageLinks 必须为空。
  const singleWave = flowLayoutOf(
    flowOf([task('a1', 'arch', 0, 10), task('o1', 'ops', 0, 10)]),
    760,
  )
  assert.deepEqual(singleWave.stages.map((s) => s.waveLayout), ['parallel', 'parallel'])
  assert.deepEqual(singleWave.stageLinks, [], '同一波内块与块之间零连线')
})

/* ───────────────────────────── ⑤ 同波同角色多任务仍一块多卡 ───────────────────────────── */

test('QA11 同波同角色 3 个重叠任务仍合并为一块 3 卡；同角色跨波各自成块（r78 不回归）', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('o2', 'ops', 5, 15),
      task('o1', 'ops', 0, 10),
      task('o3', 'ops', 8, 18),
      task('s1', 'sec', 0, 10),
    ]),
    760,
  )
  assert.equal(layout.stages.length, 2, '同波同角色多任务不得拆成多块')
  const ops = stageByKey(layout, '0:ops')
  assert.equal(ops.count, 3)
  assert.equal(ops.nodes.length, 3)
  assert.equal(ops.waveBlocks, 2)
  assert.equal(ops.waveLayout, 'parallel')
  // 块内按 (startAt, endAt, planIndex) 升序：o1(0) → o2(5) → o3(8)。
  assert.deepEqual(ops.nodes.map((c) => c.node.id), ['o1', 'o2', 'o3'])
  assert.deepEqual(ops.nodes.map((c) => c.y), [56, 118, 180])
  assert.equal(ops.height, 224)
  assert.equal(ops.x, 12)
  assert.equal(stageByKey(layout, '0:sec').count, 1)
  assert.equal(stageByKey(layout, '0:sec').x, 383)
  assert.equal(layout.height, 12 + 224 + 12)

  // 同角色跨波各自成块：3 个波次都是 single，key 带波次前缀。
  const crossWave = flowLayoutOf(
    flowOf([
      task('oa', 'ops', 0, 10),
      task('ob', 'ops', 20, 30),
      task('oc', 'ops', 40, 50),
    ]),
    760,
  )
  assert.deepEqual(crossWave.stages.map((s) => s.key), ['0:ops', '1:ops', '2:ops'])
  assert.deepEqual(crossWave.stages.map((s) => s.count), [1, 1, 1])
  assert.deepEqual(crossWave.stages.map((s) => s.waveLayout), ['single', 'single', 'single'])
  assert.deepEqual(crossWave.stages.map((s) => s.y), [12, 140, 268])
  assert.equal(crossWave.height, 268 + 100 + 12)
})

/* ───────────────────────────── ⑥ 单角色波与 r78 行为不回归 ───────────────────────────── */

test('QA12 全单块波 W=296：几何/连线 d/fromIndex/toIndex/key/upstreamDone 与 r78 逐值一致（仅新增字段）', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('a1', 'arch', 0, 10),
      task('a2', 'arch', 4, 14),
      task('o1', 'ops', 20, 30, 'running'),
      task('a3', 'arch', 40, 50),
    ]),
    296,
  )
  assert.deepEqual(
    layout.stages.map((s) => [s.key, s.x, s.y, s.width, s.height, s.cols, s.count]),
    [
      ['0:arch', 12, 12, 272, 162, 1, 2],
      ['1:ops', 12, 202, 272, 100, 1, 1],
      ['2:arch', 12, 330, 272, 100, 1, 1],
    ],
  )
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [1, 1, 1])
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['single', 'single', 'single'])
  assert.deepEqual(layout.stages.map((s) => s.displayIndex), ['01', '02', '03'])
  assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, true])
  assert.deepEqual(layout.stages.map((s) => s.name), ['架构', '运维', '架构'])
  assert.equal(layout.height, 442)
  assert.equal(layout.stages[0]!.nodes[0]!.width, 272, '单块波卡宽仍按 C')
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['a1', 'a2', 'o1', 'a3'])
  assert.deepEqual(
    layout.stageLinks.map((l) => [
      l.key,
      l.fromWave,
      l.toWave,
      l.fromIndex,
      l.toIndex,
      l.upstreamDone,
      l.d,
    ]),
    [
      ['0:arch->1:ops', 0, 1, 0, 1, true, 'M 148 178 L 148 198'],
      ['1:ops->2:arch', 1, 2, 1, 2, false, 'M 148 306 L 148 326'],
    ],
  )
  assertCardsInsideBlocks(layout)
  // 宽屏单块波仍按 r75 的全局列数网格：C=736 → cols=3、cardW=241.33，不进入并排分支。
  const wideSingle = flowLayoutOf(
    flowOf([
      task('w1', 'arch', 0, 10),
      task('w2', 'arch', 1, 11),
      task('w3', 'arch', 2, 12),
      task('w4', 'arch', 3, 13),
    ]),
    760,
  )
  assert.equal(wideSingle.stages.length, 1)
  assert.equal(wideSingle.stages[0]!.waveLayout, 'single')
  assert.equal(wideSingle.stages[0]!.width, 736)
  assert.equal(wideSingle.stages[0]!.cols, 3)
  assert.equal(wideSingle.stages[0]!.rows, 2)
  assert.equal(wideSingle.stages[0]!.height, 162)
  assert.deepEqual(wideSingle.nodes.map((c) => [c.x, c.y, c.width]), [
    [12, 56, 241.33],
    [259.33, 56, 241.33],
    [506.66, 56, 241.33],
    [12, 118, 241.33],
  ])
  assertCardsInsideBlocks(wideSingle)
  assertNoCardOverlap(wideSingle)
})

test('QA13 无时间多角色单波：296 退化 stacked，760 并排 parallel；单任务仍 single', () => {
  const untimed = flowOf([
    task('a', 'arch', null, null),
    task('o', 'ops', null, null),
    task('s', 'sec', null, null),
  ])
  const narrow = flowLayoutOf(untimed, 296)
  assert.deepEqual(narrow.stages.map((s) => s.key), ['0:arch', '0:ops', '0:sec'])
  assert.deepEqual(narrow.stages.map((s) => s.waveLayout), ['stacked', 'stacked', 'stacked'])
  assert.deepEqual(narrow.stages.map((s) => [s.x, s.y, s.width]), [
    [12, 12, 272],
    [12, 140, 272],
    [12, 268, 272],
  ])
  assert.equal(narrow.height, 380)

  const wide = flowLayoutOf(untimed, 760)
  assert.deepEqual(wide.stages.map((s) => s.waveLayout), ['parallel', 'parallel', 'parallel'])
  assert.deepEqual(wide.stages.map((s) => [s.x, s.y, s.width]), [
    [12, 12, 241.33],
    [259.33, 12, 241.33],
    [506.66, 12, 241.33],
  ])
  assert.equal(wide.height, 124)

  const one = flowLayoutOf(flowOf([task('only', 'arch', 0, 10)]), 760)
  assert.equal(one.stages.length, 1)
  assert.equal(one.stages[0]!.waveLayout, 'single')
  assert.equal(one.stages[0]!.waveBlocks, 1)
  assert.equal(one.stages[0]!.x, 12)
  assert.equal(one.stages[0]!.width, 736)
  assert.deepEqual(one.stageLinks, [])
  assert.equal(one.height, 124)
})

/* ───────────────────────────── ⑦ displayIndex/key/count/allDone/icon ───────────────────────────── */

test('QA14 displayIndex 全局顺延、key 唯一、count/allDone 仅算本块、icon/name/roleId 按块首卡', () => {
  const layout = flowLayoutOf(
    flowOf([
      task('c1', 'arch', 0, 10),
      task('c2', 'arch', 1, 11, 'running'),
      task('c3', 'ops', 0, 10),
      task('c4', 'arch', 20, 30),
      task('c5', 'ops', 20, 30, 'running'),
      task('c6', 'ops', 21, 31),
      task('c7', 'sec', 20, 30),
      task('c8', 'sec', 40, 50),
      task('c9', 'arch', 60, 70),
      task('c10', 'ops', 60, 70),
    ]),
    760,
  )
  assert.deepEqual(
    layout.stages.map((s) => s.key),
    ['0:arch', '0:ops', '1:arch', '1:ops', '1:sec', '2:sec', '3:arch', '3:ops'],
  )
  assert.deepEqual(layout.stages.map((s) => s.index), [0, 1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(
    layout.stages.map((s) => s.displayIndex),
    ['01', '02', '03', '04', '05', '06', '07', '08'],
  )
  assert.equal(new Set(layout.stages.map((s) => s.key)).size, layout.stages.length)
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1, 2, 1, 1, 1, 1])
  // allDone 只看本块：波0 arch 有 running → false，但同波 ops 全 done → true。
  assert.deepEqual(layout.stages.map((s) => s.allDone), [
    false,
    true,
    true,
    false,
    true,
    true,
    true,
    true,
  ])
  assert.deepEqual(layout.stages.map((s) => s.waveBlocks), [2, 2, 3, 3, 3, 1, 2, 2])
  for (const stage of layout.stages) {
    const roleKey = stage.key.split(':')[1]!
    assert.equal(stage.roleId, roleKey)
    assert.equal(stage.name, ROLE_NAME[roleKey])
    assert.equal(stage.icon, flowStageIconOf(roleKey, roleKey))
    assert.equal(stage.nodes.length, stage.count)
  }
})

test('QA15 displayIndex 到三位数：100 个单块波 → 末块 displayIndex=100，y/总高按 H+28 顺延', () => {
  const nodes: FlowNodeView[] = []
  for (let i = 0; i < 100; i += 1) nodes.push(task(`t${i}`, 'arch', i * 10, i * 10 + 5))
  const layout = flowLayoutOf(flowOf(nodes), 296)
  assert.equal(layout.stages.length, 100)
  assert.deepEqual(layout.stages.map((s) => s.index), Array.from({ length: 100 }, (_, i) => i))
  assert.equal(layout.stages[0]!.displayIndex, '01')
  assert.equal(layout.stages[9]!.displayIndex, '10')
  assert.equal(layout.stages[98]!.displayIndex, '99')
  assert.equal(layout.stages[99]!.displayIndex, '100')
  assert.equal(layout.stages[99]!.key, '99:arch')
  assert.equal(layout.stages[99]!.y, 12 + 99 * 128)
  assert.equal(layout.stages[99]!.height, 100)
  assert.equal(layout.height, 12 + 99 * 128 + 100 + 12)
  assert.deepEqual(layout.stageLinks.map((l) => [l.fromWave, l.toWave]), Array.from({ length: 99 }, (_, i) => [i, i + 1]))
})

/* ───────────────────────────── ⑧ 纯函数/入参/确定性/空计划/宽度归一化 ───────────────────────────── */

test('QA16 纯函数：不改冻结入参、两次调用 deepEqual、stages 展平等于 nodes、空计划与宽度归一化', () => {
  const input = flowOf([
    task('a1', 'arch', 0, 10),
    task('a2', 'arch', 1, 11),
    task('o1', 'ops', 0, 10),
    task('s1', 'sec', 20, 30),
    task('x1', 'arch', 40, 50),
    task('x2', 'ops', 40, 50, 'running'),
  ])
  const snapshot = structuredClone(input)
  for (const node of input.nodes) Object.freeze(node)
  Object.freeze(input.nodes)
  Object.freeze(input.edges)
  Object.freeze(input)

  const first = flowLayoutOf(input, 760)
  const second = flowLayoutOf(input, 760)
  assert.deepEqual(first, second, '同输入两次调用必须完全一致')
  assert.deepEqual(input, snapshot, '不得修改入参')
  assert.deepEqual(
    first.stages.flatMap((stage) => stage.nodes),
    first.nodes,
    'stages 展平顺序必须等于 layout.nodes',
  )
  assert.equal(first.nodes.length, input.nodes.length)
  assert.equal(new Set(first.nodes.map((card) => card.node.id)).size, input.nodes.length)
  // displayIndex 与 index 的顺延关系。
  first.stages.forEach((stage, i) => {
    assert.equal(stage.index, i)
    assert.equal(stage.displayIndex, String(i + 1).padStart(2, '0'))
  })

  const empty = flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 760)
  assert.deepEqual(empty, { width: 760, height: 0, nodes: [], stages: [], stageLinks: [] })

  // 宽度归一化：<240 / 非有限数 → 240（C=216；m=2 退化 stacked）；296.9 → floor 296。
  for (const bad of [undefined, NaN, Infinity, -Infinity, 0, -50, 100, 239.9]) {
    const layout = flowLayoutOf(
      flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10)]),
      bad as unknown as number,
    )
    assert.equal(layout.width, 240, `width=${String(bad)} 应归一化为 240`)
    assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
    assert.equal(layout.stages[0]!.width, 216)
    assert.equal(layout.stages[1]!.width, 216)
    assert.equal(layout.stages[0]!.x, 12)
  }
  const fractional = flowLayoutOf(
    flowOf([task('a', 'arch', 0, 10), task('o', 'ops', 0, 10)]),
    296.9,
  )
  assert.equal(fractional.width, 296)
  assert.deepEqual(fractional.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
})

/* ───────────────────────────── ⑨ 渲染/DOM/文案/样式 ───────────────────────────── */

const ts = require('typescript') as typeof import('typescript')
const react = require('react') as unknown as Record<string, unknown>
const CANVAS_FILE = join(ROOT, 'src/client/views/FlowCanvas.tsx')
const CANVAS_SOURCE = readFileSync(CANVAS_FILE, 'utf8')
const STYLES_SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const COMPILED_CANVAS = ts.transpileModule(CANVAS_SOURCE, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
  fileName: CANVAS_FILE,
}).outputText

interface HostNode {
  type: string
  props: Record<string, unknown>
}

function canvasAt(width: number): (props: Record<string, unknown>) => unknown {
  const hooks: Record<string, unknown> = {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useId: () => 'r80-qa',
    useRef: (value: unknown) => ({ current: value }),
    // FlowCanvas 唯一的 useState 是量到的宽度：直接给定，跳过 ResizeObserver。
    useState: () => [width, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
  const localRequire = (id: string): unknown => {
    if (id === 'react') return hooks
    if (id.startsWith('.')) return require(join(dirname(CANVAS_FILE), id))
    return require(id)
  }
  const shim: { exports: Record<string, unknown> } = { exports: {} }
  new Function('require', 'module', 'exports', COMPILED_CANVAS)(
    localRequire,
    shim,
    shim.exports,
  )
  return shim.exports.FlowCanvas as (props: Record<string, unknown>) => unknown
}

function isEl(value: unknown): value is { type: unknown; props: Record<string, unknown> } {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function collect(value: unknown, out: HostNode[] = []): HostNode[] {
  if (Array.isArray(value)) {
    for (const child of value) collect(child, out)
    return out
  }
  if (!isEl(value)) return out
  if (typeof value.type === 'function') {
    collect((value.type as (props: Record<string, unknown>) => unknown)(value.props), out)
    return out
  }
  if (typeof value.type === 'string') out.push({ type: value.type, props: value.props })
  collect(value.props.children, out)
  return out
}

function text(value: unknown): string {
  if (value === null || value === undefined || typeof value === 'boolean') return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(text).join('')
  if (!isEl(value)) return ''
  if (typeof value.type === 'function') {
    return text((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  }
  return text(value.props.children)
}

function withHook(nodes: HostNode[], hook: string): HostNode[] {
  return nodes.filter((node) => node.props[hook] !== undefined)
}

/** 沿元素树按出现顺序收集子树上带指定 hook 的宿主元素名（用于锁定「名字 → 同时 → 数量」顺序）。 */
function hookOrder(value: unknown, wanted: readonly string[], out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const child of value) hookOrder(child, wanted, out)
    return out
  }
  if (!isEl(value)) return out
  for (const h of wanted) {
    if (value.props[h] !== undefined) out.push(h)
  }
  if (typeof value.type === 'function') {
    hookOrder((value.type as (props: Record<string, unknown>) => unknown)(value.props), wanted, out)
    return out
  }
  hookOrder(value.props.children, wanted, out)
  return out
}

function render(flow: FlowView, width: number): HostNode[] {
  const Canvas = canvasAt(width)
  return collect(Canvas({ flow, onSelectTask: () => {} }))
}

const ARIA = 'aria-label'
const CONCURRENT_TEXT = '并排或标「同时」的阶段块 = 同一波次同时进行'

test('QA17 渲染并排 W=760：无同时徽标、head aria 带同时后缀、图例同时文段+实线虚线、画布 aria 后缀、path 分支数', () => {
  const flow = flowOf([
    task('a1', 'arch', 0, 10),
    task('o1', 'ops', 20, 30),
    task('o2', 'ops', 21, 31),
    task('s1', 'sec', 20, 30),
  ])
  const layout = flowLayoutOf(flow, 760)
  assert.equal(layout.stageLinks.length, 2)
  const nodes = render(flow, 760)

  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(
    wrappers.map((w) => w.props['data-flow-wave-layout']),
    ['single', 'parallel', 'parallel'],
  )
  assert.deepEqual(
    wrappers.map((w) => w.props['data-flow-stage']),
    ['0:arch', '1:ops', '1:sec'],
  )
  // 并排块内联样式：同 top 不同 left。
  assert.equal((wrappers[0]!.props.style as Record<string, unknown>).top, 12)
  assert.equal((wrappers[1]!.props.style as Record<string, unknown>).top, 140)
  assert.equal((wrappers[2]!.props.style as Record<string, unknown>).top, 140)
  assert.equal((wrappers[1]!.props.style as Record<string, unknown>).left, 12)
  assert.equal((wrappers[2]!.props.style as Record<string, unknown>).left, 383)

  assert.equal(withHook(nodes, 'data-flow-stage-concurrent').length, 0, '并排不渲染可见同时徽标')
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(
    heads.map((h) => String(h.props[ARIA])),
    [
      '阶段 01：架构，共 1 个任务，全部完成',
      '阶段 02：运维，共 2 个任务，全部完成，与同波次其他 1 块同时进行',
      '阶段 03：安全，共 1 个任务，全部完成，与同波次其他 1 块同时进行',
    ],
  )
  // 并排块头内没有同时徽标：名字后直接是数量（有 count>1 时）。
  assert.deepEqual(
    hookOrder(heads[1]!.props.children, [
      'data-flow-stage-name',
      'data-flow-stage-concurrent',
      'data-flow-stage-count',
    ]),
    ['data-flow-stage-name', 'data-flow-stage-count'],
  )

  const canvas = withHook(nodes, 'data-flow-canvas')
  assert.equal(canvas.length, 1)
  assert.equal(
    String(canvas[0]!.props[ARIA]),
    '阶段流程，共 3 个阶段、4 个任务，自上而下；实线箭头表示上一波次全部完成，虚线表示未全部完成；并排或标「同时」的阶段块属于同一波次，同时进行',
  )

  const legend = withHook(nodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(
    legend[0]!.props.title,
    `实线 = 上一波次全部完成；虚线 = 上一波次未全部完成；${CONCURRENT_TEXT}`,
  )
  assert.equal(
    text(legend[0]),
    `${CONCURRENT_TEXT}实线 = 上一波次全部完成虚线 = 上一波次未全部完成`,
  )
  const legendChildren = legend[0]!.props.children as unknown[]
  assert.equal(legendChildren[0], CONCURRENT_TEXT, '同时文段必须排在最前')
  assert.deepEqual(
    withHook(collect(legend[0]!.props.children), 'data-legend-line').map(
      (n) => n.props['data-legend-line'],
    ),
    ['solid', 'dashed'],
  )

  // 连线 path 数 = layout.stageLinks.length，且 d 与布局一致。
  const links = withHook(nodes, 'data-flow-stage-link')
  assert.equal(links.length, 2)
  assert.deepEqual(
    links.map((p) => p.props['data-flow-stage-link']),
    layout.stageLinks.map((l) => l.key),
  )
  assert.deepEqual(
    links.map((p) => p.props.d),
    ['M 380 116 L 194.5 136', 'M 380 116 L 565.5 136'],
  )
  assert.deepEqual(
    links.map((p) => p.props['data-upstream-done']),
    ['true', 'true'],
  )
})

test('QA18 渲染退化 W=296：每块可见「同时」徽标（名字后、数量前，aria-hidden）、图例仅同时文段、画布 aria 无箭头后缀', () => {
  const flow = flowOf([
    task('a1', 'arch', 0, 10),
    task('a2', 'arch', 1, 11),
    task('o1', 'ops', 0, 10),
  ])
  const layout = flowLayoutOf(flow, 296)
  assert.deepEqual(layout.stages.map((s) => s.waveLayout), ['stacked', 'stacked'])
  assert.equal(layout.stageLinks.length, 0)
  const nodes = render(flow, 296)

  const wrappers = withHook(nodes, 'data-flow-stage')
  assert.deepEqual(
    wrappers.map((w) => w.props['data-flow-wave-layout']),
    ['stacked', 'stacked'],
  )
  assert.equal((wrappers[0]!.props.style as Record<string, unknown>).top, 12)
  assert.equal((wrappers[1]!.props.style as Record<string, unknown>).top, 12 + 162 + 28)

  const concurrent = withHook(nodes, 'data-flow-stage-concurrent')
  assert.equal(concurrent.length, 2, '每个退化块各渲染一个「同时」徽标')
  for (const el of concurrent) {
    assert.equal(el.type, 'span')
    assert.equal(text(el), '同时')
    assert.equal(el.props['aria-hidden'], 'true')
  }
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(
    heads.map((h) => String(h.props[ARIA])),
    [
      '阶段 01：架构，共 2 个任务，全部完成，与同波次其他 1 块同时进行',
      '阶段 02：运维，共 1 个任务，全部完成，与同波次其他 1 块同时进行',
    ],
  )
  const wanted = ['data-flow-stage-name', 'data-flow-stage-concurrent', 'data-flow-stage-count']
  assert.deepEqual(hookOrder(heads[0]!.props.children, wanted), [
    'data-flow-stage-name',
    'data-flow-stage-concurrent',
    'data-flow-stage-count',
  ])
  assert.deepEqual(hookOrder(heads[1]!.props.children, wanted), [
    'data-flow-stage-name',
    'data-flow-stage-concurrent',
  ])

  const canvas = withHook(nodes, 'data-flow-canvas')
  assert.equal(
    String(canvas[0]!.props[ARIA]),
    '阶段流程，共 2 个阶段、3 个任务，自上而下；并排或标「同时」的阶段块属于同一波次，同时进行',
  )
  // 无连线也要渲染图例（仅同时文段），不得出现实线/虚线段。
  const legend = withHook(nodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(legend[0]!.props.title, CONCURRENT_TEXT)
  assert.equal(text(legend[0]), CONCURRENT_TEXT)
  assert.equal(withHook(collect(legend[0]!.props.children), 'data-legend-line').length, 0)
  assert.equal(withHook(nodes, 'data-flow-stage-link').length, 0)
})

test('QA19 渲染单块回归：无同时徽标/后缀/图例文段；仅连线时图例逐字与 r78 一致；单波无连线无图例', () => {
  const twoWaves = flowOf([task('a1', 'arch', 0, 10), task('o1', 'ops', 20, 30)])
  const nodes = render(twoWaves, 296)
  assert.deepEqual(
    withHook(nodes, 'data-flow-stage').map((w) => w.props['data-flow-wave-layout']),
    ['single', 'single'],
  )
  assert.equal(withHook(nodes, 'data-flow-stage-concurrent').length, 0)
  const heads = withHook(nodes, 'data-flow-stage-head')
  assert.deepEqual(
    heads.map((h) => String(h.props[ARIA])),
    ['阶段 01：架构，共 1 个任务，全部完成', '阶段 02：运维，共 1 个任务，全部完成'],
  )
  const canvas = withHook(nodes, 'data-flow-canvas')
  assert.equal(
    String(canvas[0]!.props[ARIA]),
    '阶段流程，共 2 个阶段、2 个任务，自上而下；实线箭头表示上一波次全部完成，虚线表示未全部完成',
  )
  const legend = withHook(nodes, 'data-flow-legend')
  assert.equal(legend.length, 1)
  assert.equal(legend[0]!.props.title, '实线 = 上一波次全部完成；虚线 = 上一波次未全部完成')
  assert.equal(text(legend[0]), '实线 = 上一波次全部完成虚线 = 上一波次未全部完成')
  assert.deepEqual(
    withHook(collect(legend[0]!.props.children), 'data-legend-line').map(
      (n) => n.props['data-legend-line'],
    ),
    ['solid', 'dashed'],
  )
  assert.equal(text(withHook(nodes, 'data-flow-legend')[0]).includes('同时'), false)

  const oneWave = flowOf([task('only', 'arch', 0, 10)])
  const single = render(oneWave, 760)
  assert.equal(withHook(single, 'data-flow-legend').length, 0, '单块、无连线时不渲染图例')
  assert.equal(withHook(single, 'data-flow-stage-link').length, 0)
  assert.equal(withHook(single, 'data-flow-stage-concurrent').length, 0)
  assert.equal(
    String(withHook(single, 'data-flow-canvas')[0]!.props[ARIA]),
    '阶段流程，共 1 个阶段、1 个任务，自上而下',
  )
  const singleHead = withHook(single, 'data-flow-stage-head')[0]!
  assert.equal(String(singleHead.props[ARIA]), '阶段 01：架构，共 1 个任务，全部完成')
})

test('QA20 样式与源码守卫：「同时」徽标规则只用宿主 token 的 font 简写、位于 flow 段；FlowCanvas 无「上一阶段」旧文案', () => {
  const ruleMatch = /\[data-region="task-flow"\] \[data-flow-stage-concurrent\] \{([^}]*)\}/.exec(
    STYLES_SOURCE,
  )
  assert.ok(ruleMatch, '必须存在「同时」徽标样式规则')
  const body = ruleMatch[1]!
  assert.ok(/font:\s*var\(--dsw-font-/.test(body), '字号只能写 font 简写 token')
  assert.equal(/font-size:\s*var\(/.test(body), false, '禁止 font-size: var(...)')
  assert.ok(body.includes('font: var(--dsw-font-xxxs-11'), '同时徽标字号应为 xxxs-11')
  assert.ok(body.includes('height: 18px'))
  assert.ok(body.includes('padding: 0 5px'))
  assert.ok(body.includes('color: var(--dsw-alias-label-secondary'), '同时徽标用中性色')
  assert.ok(body.includes('background: var(--dsw-alias-bg-layer-1'))
  assert.ok(body.includes('border-radius: var(--dsw-radius-xs'))
  assert.ok(body.includes('flex: 0 0 auto'), '徽标不得被压缩')
  assert.equal(/font-size/.test(body), false, '规则内不得出现 font-size')

  // 规则位置：在 [data-flow-stage-count] 之后、[data-flow-node] 之前（flow 段内）。
  const countIdx = STYLES_SOURCE.indexOf('[data-region="task-flow"] [data-flow-stage-count]')
  const concurrentIdx = STYLES_SOURCE.indexOf(
    '[data-region="task-flow"] [data-flow-stage-concurrent]',
  )
  const nodeIdx = STYLES_SOURCE.indexOf('[data-region="task-flow"] [data-flow-node]')
  assert.ok(countIdx >= 0 && concurrentIdx > countIdx && nodeIdx > concurrentIdx, '规则应插在 flow 段计数徽标与节点规则之间')

  assert.equal(CANVAS_SOURCE.includes('上一阶段'), false, 'FlowCanvas 不再出现「上一阶段」旧文案')
  assert.ok(CANVAS_SOURCE.includes('data-flow-wave-layout={stage.waveLayout}'))
  assert.ok(CANVAS_SOURCE.includes("stage.waveLayout === 'stacked'"))
  assert.ok(CANVAS_SOURCE.includes('data-flow-stage-concurrent'))
  assert.ok(CANVAS_SOURCE.includes('并排或标「同时」的阶段块 = 同一波次同时进行'))
  assert.ok(CANVAS_SOURCE.includes('并排或标「同时」的阶段块属于同一波次，同时进行'))
  assert.equal(CANVAS_SOURCE.includes('上一阶段'), false)
})
