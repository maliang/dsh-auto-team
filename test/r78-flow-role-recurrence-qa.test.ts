/**
 * r78 · QA 独立验收（y3）：时间波次 + 角色块。
 *
 * 口径：docs/teamflow/2026-12-17-r78-flow-role-recurrence/01-design.md §2–§8。
 * 与实现方 test/r78-flow-role-recurrence.test.ts 独立：这里换用另一组 id/角色/时间夹具，
 * 并额外锁住几何不变量、宽度断点、跨波连接线的整波 upstreamDone、依赖边不改分组、
 * 以及带冒号/空角色 key 的唯一性。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { FLOW_ROLE_FALLBACK, flowLayoutOf } from '../src/client/viewmodel.ts'
import type {
  DurationCell,
  FlowEdgeView,
  FlowNodeView,
  FlowView,
  TaskStatus,
} from '../src/shared/types.ts'

interface NodeOpts {
  roleId?: string
  roleName?: string
  status?: TaskStatus
}

function node(
  id: string,
  startAt: number | undefined,
  endAt: number | undefined,
  opts: NodeOpts = {},
): FlowNodeView {
  const duration: DurationCell =
    startAt === undefined
      ? { state: 'not-started', text: '未开始' }
      : {
          state: 'done',
          text: '计时中',
          startAt,
          ...(endAt === undefined ? {} : { endAt }),
        }
  return {
    id,
    title: `任务-${id}`,
    status: opts.status ?? 'done',
    ...(opts.roleId === undefined ? {} : { roleId: opts.roleId }),
    ...(opts.roleName === undefined ? {} : { roleName: opts.roleName }),
    column: 0,
    row: 0,
    usage: { source: 'provider', tokens: { total: 0 } },
    duration,
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 7, rows: 7 }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 逐块复核 r75 沿用下来的几何契约（不是硬编码一段样例）：
 * - 宽度归一化/断点/列数与卡宽公式；
 * - 阶段 block 顺序、y 递增（H+28）、高度公式、总高；
 * - 卡片 row-major 坐标、阶段归属、无卡片重叠；
 * - 连接线仅检查已返回的 link 的索引/路径公式，不断言 link 数量（由各用例断言）。
 */
function assertGeometry(
  layout: ReturnType<typeof flowLayoutOf>,
  requestedWidth: number,
): void {
  const W = Number.isFinite(requestedWidth) ? Math.max(240, Math.floor(requestedWidth)) : 240
  const C = W - 24
  const globalCols = Math.max(1, Math.floor((C + 6) / 246))

  assert.equal(layout.width, W, 'width 应归一化到 ≥240 且取整')

  const waveIndexes: number[] = []
  for (const stage of layout.stages) {
    const waveIndex = Number(stage.key.split(':')[0])
    if (waveIndexes[waveIndexes.length - 1] !== waveIndex) waveIndexes.push(waveIndex)
  }
  const stagesOfWave = (waveIndex: number): typeof layout.stages =>
    layout.stages.filter((stage) => Number(stage.key.split(':')[0]) === waveIndex)

  let expectedWaveY = 12
  let flatIndex = 0
  let stageOrder = 0
  for (const waveIndex of waveIndexes) {
    const blocks = stagesOfWave(waveIndex)
    const m = blocks.length
    const kind = blocks[0]!.waveLayout
    // r80：形态校验——单块必 single；多块在 C ≥ m×240+(m−1)×6 时 parallel，否则 stacked。
    if (m === 1) assert.equal(kind, 'single', 'm=1 必为 single')
    else {
      const fits = C >= m * 240 + (m - 1) * 6
      assert.equal(kind, fits ? 'parallel' : 'stacked', `m=${m} C=${C} 形态`)
    }
    const blockW = kind === 'parallel' ? round2((C - (m - 1) * 6) / m) : C
    const cols = kind === 'parallel' ? Math.max(1, Math.floor((blockW + 6) / 246)) : globalCols
    const cardW = round2((blockW - (cols - 1) * 6) / cols)
    let stackY = expectedWaveY
    let waveBottom = expectedWaveY
    for (const [j, stage] of blocks.entries()) {
      assert.equal(stage.waveLayout, kind, '同波块形态一致')
      assert.equal(stage.waveBlocks, m, '同波块 waveBlocks = m')
      assert.equal(stage.index, stageOrder, 'stage.index 应跨波全局连续')
      assert.equal(stage.displayIndex, String(stageOrder + 1).padStart(2, '0'))
      assert.equal(stage.width, blockW)
      if (kind === 'parallel') {
        assert.equal(stage.x, round2(12 + j * (blockW + 6)), 'parallel：x 按块序累加 blockW+6')
        assert.equal(stage.y, round2(expectedWaveY), 'parallel：同波同 y')
      } else {
        assert.equal(stage.x, 12)
        assert.equal(stage.y, round2(stackY), 'stacked/single：y 逐块累加或取波顶')
      }
      assert.equal(stage.cols, cols, '块内列数按块宽重算')
      const rows = Math.max(1, Math.ceil(stage.nodes.length / cols))
      assert.equal(stage.rows, rows)
      assert.equal(stage.height, 36 + 8 + rows * 56 + (rows - 1) * 6)
      assert.equal(stage.count, stage.nodes.length)
      assert.equal(stage.allDone, stage.nodes.every((card) => card.node.status === 'done'))

      for (const [k, card] of stage.nodes.entries()) {
        const row = Math.floor(k / cols)
        const col = k % cols
        assert.equal(card.node.id, layout.nodes[flatIndex]?.node.id, '展平顺序应与阶段→块内一致')
        assert.equal(card.stageKey, stage.key)
        assert.equal(card.stageIndex, stage.index)
        assert.equal(card.row, row)
        assert.equal(card.col, col)
        assert.equal(card.width, cardW)
        assert.equal(card.height, 56)
        assert.equal(card.x, round2(stage.x + col * (cardW + 6)))
        assert.equal(card.y, round2(stage.y + 36 + 8 + row * (56 + 6)))
        flatIndex += 1
      }
      waveBottom = Math.max(waveBottom, round2(stage.y + stage.height))
      if (kind !== 'parallel') stackY = round2(stackY + stage.height + 28)
      stageOrder += 1
    }
    expectedWaveY = round2(waveBottom + 28)
  }
  assert.equal(flatIndex, layout.nodes.length, '每张卡都应恰好进入一个阶段块')

  const cards = layout.nodes
  for (let i = 0; i < cards.length; i += 1) {
    for (let j = i + 1; j < cards.length; j += 1) {
      const a = cards[i]!
      const b = cards[j]!
      const overlap =
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      assert.equal(overlap, false, `卡片 ${a.node.id} 与 ${b.node.id} 不应重叠`)
    }
  }

  if (layout.stages.length === 0) {
    assert.equal(layout.height, 0)
  } else {
    const lastWave = stagesOfWave(waveIndexes[waveIndexes.length - 1]!)
    const bottom = Math.max(...lastWave.map((stage) => stage.y + stage.height))
    assert.equal(layout.height, round2(bottom + 12))
  }

  // r80 连接线：相邻波次之间，从源波底中线到目标波每块顶中线（stacked 仅首块）。
  assert.equal(
    new Set(layout.stageLinks.map((link) => link.key)).size,
    layout.stageLinks.length,
    '连接线 key 唯一',
  )
  for (const link of layout.stageLinks) {
    const from = layout.stages[link.fromIndex]!
    const to = layout.stages[link.toIndex]!
    assert.equal(link.fromWave, Number(from.key.split(':')[0]), 'fromWave = 源波序号')
    assert.equal(link.toWave, Number(to.key.split(':')[0]), 'toWave = 目标波序号')
    assert.equal(link.toWave, link.fromWave + 1, '仅相邻波次连线')
    const srcBlocks = stagesOfWave(link.fromWave)
    assert.equal(from.index, srcBlocks[srcBlocks.length - 1]!.index, 'fromIndex = 源波最后一块')
    assert.equal(link.key, `${from.key}->${to.key}`)
    const srcBottom = Math.max(...srcBlocks.map((stage) => stage.y + stage.height))
    assert.equal(
      link.d,
      `M ${round2(W / 2)} ${round2(srcBottom + 4)} L ${round2(to.x + to.width / 2)} ${round2(to.y - 4)}`,
    )
  }
  for (let w = 0; w + 1 < waveIndexes.length; w += 1) {
    const srcBlocks = stagesOfWave(waveIndexes[w]!)
    const tgtBlocks = stagesOfWave(waveIndexes[w + 1]!)
    const links = layout.stageLinks.filter((l) => l.fromWave === waveIndexes[w] && l.toWave === waveIndexes[w + 1])
    const expectedTargets = tgtBlocks[0]!.waveLayout === 'stacked' ? [tgtBlocks[0]!] : tgtBlocks
    assert.deepEqual(
      links.map((l) => l.toIndex),
      expectedTargets.map((s) => s.index),
      '目标波每块一条入线（退化仅首块）',
    )
    assert.ok(links.every((l) => l.fromIndex === srcBlocks[srcBlocks.length - 1]!.index), '源锚点 = 源波末块')
  }
}

test('r78 QA 用户例：后端工程师[任务1、任务2] → 测试[任务3] → 后端工程师[任务4、任务5]', () => {
  const layout = flowLayoutOf(
    flowOf([
      node('任务1', 100, 160, { roleId: 'backend', roleName: '后端工程师' }),
      node('任务2', 120, 180, { roleId: 'backend', roleName: '后端工程师' }),
      node('任务3', 300, 340, { roleId: 'qa', roleName: '测试' }),
      node('任务4', 500, 530, { roleId: 'backend', roleName: '后端工程师' }),
      node('任务5', 510, 550, { roleId: 'backend', roleName: '后端工程师' }),
    ]),
    360,
  )

  assert.deepEqual(
    layout.stages.map((stage) => [stage.key, stage.name, stage.count, stage.displayIndex]),
    [
      ['0:backend', '后端工程师', 2, '01'],
      ['1:qa', '测试', 1, '02'],
      ['2:backend', '后端工程师', 2, '03'],
    ],
  )
  assert.deepEqual(
    layout.nodes.map((card) => card.node.id),
    ['任务1', '任务2', '任务3', '任务4', '任务5'],
  )
  assert.deepEqual(
    layout.stageLinks.map((link) => [link.key, link.fromIndex, link.toIndex, link.upstreamDone]),
    [
      ['0:backend->1:qa', 0, 1, true],
      ['1:qa->2:backend', 1, 2, true],
    ],
  )
  assert.equal(new Set(layout.stages.map((stage) => stage.key)).size, 3)
  assertGeometry(layout, 360)
})

test('r78 QA 同波次多角色：块序按波内计划首次出现（不按最早 startAt），同波块间不画线', () => {
  const layout = flowLayoutOf(
    flowOf([
      node('d1', 50, 100, { roleId: 'dev', roleName: '开发' }),
      node('q1', 0, 80, { roleId: 'qa', roleName: '测试' }),
      node('d2', 60, 70, { roleId: 'dev', roleName: '开发' }),
      node('r1', 10, 20, { roleId: 'review', roleName: '评审' }),
    ]),
    296,
  )

  assert.deepEqual(
    layout.stages.map((stage) => [stage.key, stage.count, stage.y, stage.height]),
    [
      ['0:dev', 2, 12, 162],
      ['0:qa', 1, 202, 100],
      ['0:review', 1, 330, 100],
    ],
  )
  assert.deepEqual(
    layout.stages.flatMap((stage) => stage.nodes.map((card) => card.node.id)),
    ['d1', 'd2', 'q1', 'r1'],
  )
  assert.deepEqual(layout.stageLinks, [], '同波次多角色块之间不得产生连接线')
  assertGeometry(layout, 296)
})

test('r78 QA 同角色相邻波次：不合并为一块，各自计数并逐波连线', () => {
  const layout = flowLayoutOf(
    flowOf([
      node('a', 0, 10, { roleId: 'dev', roleName: '开发' }),
      node('b', 10, 20, { roleId: 'dev', roleName: '开发' }),
      node('c', 20, 30, { roleId: 'dev', roleName: '开发' }),
    ]),
    296,
  )

  assert.deepEqual(
    layout.stages.map((stage) => [stage.key, stage.count, stage.y, stage.height]),
    [
      ['0:dev', 1, 12, 100],
      ['1:dev', 1, 140, 100],
      ['2:dev', 1, 268, 100],
    ],
  )
  assert.deepEqual(
    layout.stageLinks.map((link) => [link.key, link.fromIndex, link.toIndex]),
    [
      ['0:dev->1:dev', 0, 1],
      ['1:dev->2:dev', 1, 2],
    ],
  )
  assertGeometry(layout, 296)
})

test('r78 QA 无时间任务：全部无时间归唯一波且按角色首次出现；部分无时间归末尾独立波', () => {
  const allUntimed = flowLayoutOf(
    flowOf([
      node('u1', undefined, undefined, { roleId: 'dev', roleName: '开发' }),
      node('u2', undefined, undefined, { roleId: 'qa', roleName: '测试' }),
      node('u3', undefined, undefined, { roleId: 'dev', roleName: '开发' }),
    ]),
    296,
  )
  assert.deepEqual(
    allUntimed.stages.map((stage) => [stage.key, stage.count]),
    [
      ['0:dev', 2],
      ['0:qa', 1],
    ],
  )
  assert.deepEqual(
    allUntimed.nodes.map((card) => card.node.id),
    ['u1', 'u3', 'u2'],
  )
  assert.equal(allUntimed.stageLinks.length, 0, '唯一无时间波不得有连接线')
  assertGeometry(allUntimed, 296)

  const partial = flowLayoutOf(
    flowOf([
      node('t1', 0, 10, { roleId: 'dev', roleName: '开发' }),
      node('t2', 20, 30, { roleId: 'qa', roleName: '测试' }),
      node('u1', undefined, undefined, { roleId: 'dev', roleName: '开发' }),
      node('u2', undefined, undefined, { roleId: 'qa', roleName: '测试' }),
      node('u3', undefined, undefined, { roleId: 'dev', roleName: '开发' }),
    ]),
    296,
  )
  assert.deepEqual(
    partial.stages.map((stage) => [stage.key, stage.count]),
    [
      ['0:dev', 1],
      ['1:qa', 1],
      ['2:dev', 2],
      ['2:qa', 1],
    ],
  )
  assert.deepEqual(
    partial.nodes.map((card) => card.node.id),
    ['t1', 't2', 'u1', 'u3', 'u2'],
  )
  assert.deepEqual(
    partial.stageLinks.map((link) => link.key),
    ['0:dev->1:qa', '1:qa->2:dev'],
  )
  assert.equal(partial.stageLinks.some((link) => link.fromIndex === 2), false, '无时间波内部不连线')
  assertGeometry(partial, 296)
})

test('r78 QA 波次边界：链式重叠合并、相邻正时长分波、零时长内部/上边界/同刻簇', () => {
  const chain = flowLayoutOf(
    flowOf([
      node('a', 0, 10, { roleId: 'dev' }),
      node('b', 8, 9, { roleId: 'dev' }),
      node('c', 9, 20, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(chain.stages.map((stage) => stage.key), ['0:dev'])
  assert.deepEqual(chain.nodes.map((card) => card.node.id), ['a', 'b', 'c'])

  const adjacent = flowLayoutOf(
    flowOf([
      node('a', 0, 10, { roleId: 'dev' }),
      node('b', 10, 20, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(adjacent.stages.map((stage) => stage.key), ['0:dev', '1:dev'])

  const inside = flowLayoutOf(
    flowOf([
      node('a', 0, 10, { roleId: 'dev' }),
      node('b', 5, 5, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(inside.stages.map((stage) => stage.key), ['0:dev'])
  assert.deepEqual(inside.nodes.map((card) => card.node.id), ['a', 'b'])

  const edge = flowLayoutOf(
    flowOf([
      node('a', 0, 10, { roleId: 'dev' }),
      node('b', 10, 10, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(edge.stages.map((stage) => stage.key), ['0:dev', '1:dev'])

  const instant = flowLayoutOf(
    flowOf([
      node('a', 7, 7, { roleId: 'dev' }),
      node('b', 7, 7, { roleId: 'dev' }),
      node('c', 7, 20, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(instant.stages.map((stage) => stage.key), ['0:dev'])
  assert.deepEqual(instant.nodes.map((card) => card.node.id), ['a', 'b', 'c'])

  for (const layout of [chain, adjacent, inside, edge, instant]) assertGeometry(layout, 296)
})

test('r78 QA startAt=0 合法且 pending 带时间按时间、无时间归末尾', () => {
  const zero = flowLayoutOf(
    flowOf([
      node('timedAtZero', 0, 10, { roleId: 'dev' }),
      node('neverStarted', undefined, undefined, { roleId: 'dev' }),
    ]),
    296,
  )
  assert.deepEqual(zero.stages.map((stage) => stage.key), ['0:dev', '1:dev'], 'startAt=0 不得并入无时间末尾波')
  assert.deepEqual(zero.stages.map((stage) => stage.count), [1, 1])

  const pending = flowLayoutOf(
    flowOf([
      node('pendingTimed', 30, 40, { roleId: 'qa', roleName: '测试', status: 'pending' }),
      node('doneEarlier', 0, 10, { roleId: 'dev', roleName: '开发', status: 'done' }),
      node('pendingUntimed', undefined, undefined, { roleId: 'qa', roleName: '测试', status: 'pending' }),
    ]),
    296,
  )
  assert.deepEqual(
    pending.stages.map((stage) => stage.key),
    ['0:dev', '1:qa', '2:qa'],
  )
  assert.deepEqual(
    pending.stageLinks.map((link) => [link.key, link.upstreamDone]),
    [
      ['0:dev->1:qa', true],
      ['1:qa->2:qa', false],
    ],
  )
  assertGeometry(pending, 296)
})

test('r78 QA 空计划 / 单任务 / 无角色：空返回、单块无连线、兜底角色同波合并跨波重复', () => {
  assert.deepEqual(flowLayoutOf(flowOf([]), 300), {
    width: 300,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
  assert.deepEqual(flowLayoutOf(flowOf([]), 120), {
    width: 240,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })

  const single = flowLayoutOf(
    flowOf([node('solo', 5, 8, { roleId: 'dev', roleName: '开发' })]),
    296,
  )
  assert.deepEqual(
    single.stages.map((stage) => [stage.key, stage.displayIndex, stage.count, stage.height, stage.allDone]),
    [['0:dev', '01', 1, 100, true]],
  )
  assert.deepEqual(single.stageLinks, [])
  assertGeometry(single, 296)

  const anonymous = flowLayoutOf(
    flowOf([
      node('n1', 0, 5),
      node('n2', 1, 4),
      node('n3', 50, 60),
    ]),
    296,
  )
  assert.deepEqual(
    anonymous.stages.map((stage) => [stage.key, stage.name, stage.count, stage.icon, stage.roleId]),
    [
      [`0:${FLOW_ROLE_FALLBACK}`, FLOW_ROLE_FALLBACK, 2, 'generic', undefined],
      [`1:${FLOW_ROLE_FALLBACK}`, FLOW_ROLE_FALLBACK, 1, 'generic', undefined],
    ],
  )
  assert.deepEqual(
    anonymous.stageLinks.map((link) => link.key),
    [`0:${FLOW_ROLE_FALLBACK}->1:${FLOW_ROLE_FALLBACK}`],
  )
  assertGeometry(anonymous, 296)
})

test('r78 QA stage.key 唯一：同名重复角色、带冒号 key 与兜底角色跨波均不碰撞', () => {
  const layout = flowLayoutOf(
    flowOf([
      node('p1', 0, 5, { roleId: 'a:b' }),
      node('p2', 0, 5, { roleId: 'a' }),
      node('p3', 0, 5, { roleName: 'a' }),
      node('p4', 10, 15, { roleId: 'a:b' }),
      node('p5', 20, 25),
      node('p6', 20, 25, { roleId: FLOW_ROLE_FALLBACK }),
      node('p7', 30, 35, { roleId: 'x:y' }),
      node('p8', 30, 35, { roleId: 'x' }),
      node('p9', 30, 35, { roleId: 'y' }),
      node('p10', 40, 45, { roleId: 'a' }),
    ]),
    296,
  )
  const keys = layout.stages.map((stage) => stage.key)
  assert.deepEqual(
    keys,
    ['0:a:b', '0:a', '1:a:b', `2:${FLOW_ROLE_FALLBACK}`, '3:x:y', '3:x', '3:y', '4:a'],
  )
  assert.equal(new Set(keys).size, keys.length, 'stage.key 必须全局唯一')
  const counts = new Map(layout.stages.map((stage) => [stage.key, stage.count]))
  assert.equal(counts.get('0:a'), 2, 'roleId=a 与无 roleId 的 roleName=a 同波应合并')
  assert.equal(counts.get(`2:${FLOW_ROLE_FALLBACK}`), 2, '兜底 key 与同值 roleId 同波应合并')
  assertGeometry(layout, 296)
})

test('r78 QA 阶段内排序、宽高断点与 row-major 网格不回归 r71/r75', () => {
  const flow = flowOf([
    node('n1', 300, 340, { roleId: 'eng' }),
    node('n2', 100, 400, { roleId: 'eng' }),
    node('n3', 100, 180, { roleId: 'eng' }),
    node('n4', 100, 180, { roleId: 'eng' }),
    node('n5', 200, 210, { roleId: 'eng' }),
  ])

  const cases: Array<[number, number, number]> = [
    // [请求宽, 归一化 W, 期望列数]
    [100, 240, 1],
    [239, 240, 1],
    [240, 240, 1],
    [296, 296, 1],
    [509, 509, 1],
    [510, 510, 2],
    [760, 760, 3],
    [1000, 1000, 3],
  ]
  for (const [requested, W, expectedCols] of cases) {
    const layout = flowLayoutOf(flow, requested)
    const stage = layout.stages[0]!
    assert.equal(layout.width, W, `请求 ${requested}px 归一化宽`)
    assert.equal(stage.cols, expectedCols, `请求 ${requested}px 列数`)
    assert.deepEqual(
      stage.nodes.map((card) => card.node.id),
      ['n3', 'n4', 'n2', 'n5', 'n1'],
      '块内按 (有开始时间, startAt, endAt, planIndex) 排序',
    )
    assertGeometry(layout, requested)
  }

  const wide = flowLayoutOf(flow, 760)
  assert.deepEqual(
    wide.stages[0]!.nodes.map((card) => [card.row, card.col]),
    [
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
    ],
  )
  assert.equal(wide.stages[0]!.height, 162)
  assert.equal(wide.nodes[3]!.x, wide.nodes[0]!.x, '最后一行左对齐')
  assert.equal(wide.nodes[3]!.y, wide.nodes[0]!.y + 62)
  // cardW 先 round2 到 241.33，三列累计 0.01px 舍入误差；右缘应在半个像素内贴齐内容宽。
  assert.ok(Math.abs(wide.nodes[2]!.x + wide.nodes[2]!.width - 748) <= 0.05, '第三列右缘贴齐内容宽')

  const narrow = flowLayoutOf(flow, 296)
  assert.equal(narrow.stages[0]!.height, 348, '296px 单列 5 卡高')
  assert.deepEqual(
    narrow.nodes.map((card) => card.y),
    [56, 118, 180, 242, 304],
  )
})

test('r78 QA 连接线 upstreamDone 取整波全部 done，不是源块 allDone', () => {
  const mixedWave = flowLayoutOf(
    flowOf([
      node('devEarly', 0, 20, { roleId: 'dev', roleName: '开发', status: 'running' }),
      node('qaEarly', 0, 20, { roleId: 'qa', roleName: '测试', status: 'done' }),
      node('devLate', 30, 40, { roleId: 'dev', roleName: '开发', status: 'done' }),
      node('qaLate', 30, 40, { roleId: 'qa', roleName: '测试', status: 'done' }),
    ]),
    296,
  )
  assert.deepEqual(
    mixedWave.stages.map((stage) => [stage.key, stage.allDone, stage.y]),
    [
      ['0:dev', false, 12],
      ['0:qa', true, 140],
      ['1:dev', true, 268],
      ['1:qa', true, 396],
    ],
  )
  assert.equal(mixedWave.stages[1]!.allDone, true, '源块自身全部完成')
  assert.deepEqual(
    mixedWave.stageLinks.map((link) => [link.key, link.fromIndex, link.toIndex, link.upstreamDone, link.d]),
    [['0:qa->1:dev', 1, 2, false, 'M 148 244 L 148 264']],
  )
  assertGeometry(mixedWave, 296)

  const allDone = flowLayoutOf(
    flowOf([
      node('devEarly', 0, 20, { roleId: 'dev', status: 'done' }),
      node('qaEarly', 0, 20, { roleId: 'qa', status: 'done' }),
      node('devLate', 30, 40, { roleId: 'dev', status: 'done' }),
    ]),
    296,
  )
  assert.deepEqual(
    allDone.stageLinks.map((link) => [link.key, link.upstreamDone]),
    [['0:qa->1:dev', true]],
    '上一波次所有块全部 done 时实线',
  )
  assertGeometry(allDone, 296)
})

test('r78 QA 依赖边只影响卡片 upstream/upstreamPending，不改变波次与块序', () => {
  const layout = flowLayoutOf(
    flowOf(
      [
        node('late', 30, 40, { roleId: 'dev' }),
        node('early', 0, 10, { roleId: 'dev' }),
        node('middle', 10, 20, { roleId: 'qa' }),
      ],
      [
        { from: 'late', to: 'early', upstreamDone: false },
        { from: 'early', to: 'early', upstreamDone: false },
        { from: 'ghost', to: 'early', upstreamDone: false },
      ],
    ),
    296,
  )
  assert.deepEqual(
    layout.stages.map((stage) => stage.key),
    ['0:dev', '1:qa', '2:dev'],
    '波次按时间先后而非计划顺序，反向依赖不得改顺序',
  )
  assert.deepEqual(
    layout.nodes.map((card) => card.node.id),
    ['early', 'middle', 'late'],
  )
  const byId = new Map(layout.nodes.map((card) => [card.node.id, card]))
  assert.deepEqual(byId.get('early')!.upstream, ['late'])
  assert.equal(byId.get('early')!.upstreamPending, 1)
  assert.deepEqual(byId.get('middle')!.upstream, [])
  assert.equal(byId.get('middle')!.upstreamPending, 0)
  assert.deepEqual(byId.get('late')!.upstream, [])
  assert.deepEqual(
    layout.stageLinks.map((link) => link.key),
    ['0:dev->1:qa', '1:qa->2:dev'],
  )
  assertGeometry(layout, 296)
})

test('r78 QA 纯函数：不修改冻结入参、两次调用 deepEqual、stages 展平等于 nodes', () => {
  const input = flowOf(
    [
      node('x', 0, 20, { roleId: 'dev', roleName: '开发' }),
      node('y', 10, 30, { roleId: 'qa', roleName: '测试' }),
      node('z', 40, 50, { roleId: 'dev', roleName: '开发' }),
      node('u', undefined, undefined, { roleId: 'qa', roleName: '测试' }),
    ],
    [{ from: 'x', to: 'y', upstreamDone: false }],
  )
  const snapshot = structuredClone(input)
  for (const n of input.nodes) Object.freeze(n)
  Object.freeze(input.nodes)
  Object.freeze(input.edges)
  Object.freeze(input)

  const first = flowLayoutOf(input, 510)
  const second = flowLayoutOf(input, 510)
  assert.deepEqual(first, second)
  assert.deepEqual(input, snapshot, 'flowLayoutOf 不得修改入参')
  assert.deepEqual(
    first.stages.flatMap((stage) => stage.nodes),
    first.nodes,
    'stages 展平顺序必须等于 layout.nodes',
  )
  assert.equal(new Set(first.stages.map((stage) => stage.key)).size, first.stages.length)
  assertGeometry(first, 510)
})
