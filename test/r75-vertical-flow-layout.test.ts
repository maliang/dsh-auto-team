/**
 * r75「竖向阶段流程时间线」→ r78 波次 → r81 链路 → r82 角色列 → **r84 依赖层级 + 角色容器**。
 *
 * 本文件原锁的是「阶段分组 / 单列纵向 / x 随宽度」的 r75 契约，r82 改成「角色分列」后，
 * 再随 r84 迁移为：依赖层级行（自上而下）+ 层内角色容器（同层同角色同主父才合并、网格排列、
 * 容器级箭头）。测试数与断言语义覆盖不删，只把旧几何/旧字段换成 r84 的真值。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FLOW_CARD_HEIGHT,
  FLOW_CARD_ROW_GAP,
  FLOW_CARD_ROW_STEP,
  FLOW_COL_GAP,
  FLOW_CONTAINER_MIN_WIDTH,
  FLOW_CONTAINER_TWO_COL_MIN,
  FLOW_LEVEL_HEAD_GAP,
  FLOW_LEVEL_HEAD_HEIGHT,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_HEAD_HEIGHT,
  FLOW_STAGE_PAD_BOTTOM,
  FLOW_TIER_GAP,
  FLOW_TIER_LEAD,
  flowEndOf,
  flowLayoutOf,
  flowRoleNameOf,
  flowStageIconOf,
  flowStartOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import { cardOf, edgeOf, flowOf, idsOf, near, nodeOf, stageOf } from './flow-r84-kit.ts'

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

test('r75→r84 ①：同层同角色合并为一个容器，跨层同角色各自成容器（不同 main 不合并）', () => {
  const l = flowLayoutOf(
    flowOf([
      nodeOf('a', { roleId: 'dev', roleName: '开发' }),
      nodeOf('b', { roleId: 'dev', roleName: '开发' }),
      nodeOf('c', { roleId: 'qa', roleName: '测试' }),
    ]),
    600,
  )
  assert.equal(l.levels.length, 1)
  assert.equal(l.levels[0]!.key, 'tier:0')
  assert.equal(l.levels[0]!.count, 3)
  assert.equal(l.levels[0]!.containerCount, 2)
  assert.deepEqual(l.stages.map((s) => s.roleKey), ['dev', 'qa'])
  assert.deepEqual(l.stages.map((s) => s.name), ['开发', '测试'])
  assert.deepEqual(l.stages.map((s) => s.col), [0, 1])
  assert.deepEqual(idsOf(l.stages[0]!), ['a', 'b'])
  assert.deepEqual(idsOf(l.stages[1]!), ['c'])

  // 同名不同 roleId：roleKey 取 roleId，不合并（同层同角色 = roleKey 相等）。
  const byId = flowLayoutOf(
    flowOf([
      nodeOf('x', { roleId: 'dev', roleName: '工程师' }),
      nodeOf('y', { roleId: 'qa', roleName: '工程师' }),
    ]),
    600,
  )
  assert.equal(byId.stages.length, 2, '同角色名但 roleId 不同 → 两个容器')
  assert.deepEqual(byId.stages.map((s) => s.roleKey), ['dev', 'qa'])

  // 无 roleId/roleName：兜底角色容器，同层兜底合并。
  const fallback = flowLayoutOf(flowOf([nodeOf('f1'), nodeOf('f2')]), 600)
  assert.equal(fallback.stages.length, 1)
  assert.equal(fallback.stages[0]!.roleKey, FLOW_ROLE_FALLBACK)
  assert.equal(fallback.stages[0]!.name, FLOW_ROLE_FALLBACK)
  assert.deepEqual(idsOf(fallback.stages[0]!), ['f1', 'f2'])

  // 跨层同 roleId：依赖层级不同 → 两行各自一个容器，不合并。
  const chained = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'dev', roleName: '开发' }),
      ],
      [edgeOf('a', 'b')],
    ),
    600,
  )
  assert.equal(chained.levels.length, 2)
  assert.deepEqual(chained.stages.map((s) => [s.level, s.roleKey]), [
    [0, 'dev'],
    [1, 'dev'],
  ])
  assert.deepEqual(idsOf(chained.stages[0]!), ['a'])
  assert.deepEqual(idsOf(chained.stages[1]!), ['b'])
})

test('r75→r84 ②：容器 index 全局顺延，count/allDone 只算本容器；cancelled/skipped 保留且不算完成', () => {
  const l = flowLayoutOf(
    flowOf(
      [
        nodeOf('d1', { roleId: 'dev', roleName: '开发' }),
        nodeOf('d2', { roleId: 'dev', roleName: '开发' }),
        nodeOf('q1', { roleId: 'qa', roleName: '测试' }),
        nodeOf('t1', { roleId: 'qa', roleName: '测试' }),
        nodeOf('t2', { roleId: 'qa', roleName: '测试', status: 'cancelled' }),
      ],
      [edgeOf('d1', 't1'), edgeOf('q1', 't2')],
    ),
    720,
  )
  assert.deepEqual(l.stages.map((s) => s.index), [0, 1, 2, 3])
  assert.deepEqual(l.stages.map((s) => [s.level, s.col, s.count]), [
    [0, 0, 2],
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 1],
  ])
  assert.deepEqual(l.stages.map((s) => s.allDone), [true, true, true, false])
  assert.equal(l.levels[0]!.containerCount, 2)
  assert.equal(l.levels[1]!.containerCount, 2)
  assert.equal(l.nodes.length, 5, 'cancelled 任务仍留在画布')
  assert.deepEqual(l.stages.map((s) => s.key), [
    'stage:0:0:dev',
    'stage:0:1:qa',
    'stage:1:0:qa',
    'stage:1:1:qa',
  ])
})

test('r75→r84 ③：flowStageIconOf 查表（roleId 优先、空则 stageKey、未知 generic），容器 icon 同步', () => {
  assert.equal(flowStageIconOf('pm', 'x'), 'doc')
  assert.equal(flowStageIconOf('dev', 'x'), 'code')
  assert.equal(flowStageIconOf('frontend', 'x'), 'code')
  assert.equal(flowStageIconOf('qa', 'x'), 'check')
  assert.equal(flowStageIconOf('reviewer', 'x'), 'review')
  assert.equal(flowStageIconOf('designer', 'x'), 'design')
  assert.equal(flowStageIconOf('nope', 'x'), 'generic')
  assert.equal(flowStageIconOf(undefined, 'qa'), 'check', 'roleId 空时用 stageKey')
  assert.equal(flowStageIconOf('', ' QA '), 'check')
  const l = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'qa', roleName: '测试' })]), 600)
  assert.equal(l.stages[0]!.icon, 'check')
  assert.equal(flowStageIconOf(l.stages[0]!.roleId, l.stages[0]!.roleKey), l.stages[0]!.icon)
})

test('r75→r84 ④：容器内卡片按开始时间排序（同刻按 endAt→计划序，无时间排末尾保持计划序）；容器列按首现顺序', () => {
  const l = flowLayoutOf(
    flowOf([
      nodeOf('late', { roleId: 'dev', roleName: '开发', startAt: 500, endAt: 600 }),
      nodeOf('early', { roleId: 'dev', roleName: '开发', startAt: 100, endAt: 400 }),
      nodeOf('mid', { roleId: 'dev', roleName: '开发', startAt: 300, endAt: 350 }),
      nodeOf('none2', { roleId: 'dev', roleName: '开发' }),
      nodeOf('none1', { roleId: 'dev', roleName: '开发' }),
    ]),
    600,
  )
  assert.deepEqual(idsOf(l.stages[0]!), ['early', 'mid', 'late', 'none2', 'none1'])
  assert.deepEqual(
    l.nodes.map((c) => c.node.id),
    ['early', 'mid', 'late', 'none2', 'none1'],
    'layout.nodes 按容器顺序展平（容器内是时间序）',
  )
  assert.deepEqual(l.nodes.map((c) => [c.row, c.col]), [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0]], '宽 600 → 容器内两列网格，时间序按行主序铺开')

  // 列序 = 角色在时间序中的首现：qa start=50 先出现 → col0，dev → col1。
  const cols = flowLayoutOf(
    flowOf([
      nodeOf('d', { roleId: 'dev', roleName: '开发', startAt: 100 }),
      nodeOf('q', { roleId: 'qa', roleName: '测试', startAt: 50 }),
    ]),
    600,
  )
  assert.deepEqual(cols.stages.map((s) => [s.col, s.roleKey]), [
    [0, 'qa'],
    [1, 'dev'],
  ])
})

test('r75→r84 ⑤：空计划 → 空布局（无 levels/stages/links），宽度归一化，不抛错', () => {
  const l = flowLayoutOf(flowOf([]), 400)
  assert.equal(l.width, 400)
  assert.equal(l.height, 0)
  assert.deepEqual(l.nodes, [])
  assert.deepEqual(l.stages, [])
  assert.deepEqual(l.stageLinks, [])
  assert.deepEqual(l.levels, [])
  assert.equal(flowLayoutOf(flowOf([]), Number.NaN).width, FLOW_MIN_WIDTH)
  assert.equal(flowLayoutOf(flowOf([]), -10).width, FLOW_MIN_WIDTH)
})

test('r75→r84 ⑥：单容器几何——宽度分档（<282 撑到最小容器宽）；卡片=容器内边距+单列', () => {
  for (const W of [240, 296, 509, 510, 760, 1000]) {
    const l = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'dev', roleName: '开发' })]), W)
    const effW = Math.max(W, FLOW_PADDING * 2 + FLOW_CONTAINER_MIN_WIDTH)
    const colW = Math.max(FLOW_CONTAINER_MIN_WIDTH, Math.floor(effW) - 24)
    const st = l.stages[0]!
    const card = cardOf(l, 'a')
    assert.equal(l.width, effW, `W=${W} layout.width`)
    assert.equal(st.width, colW, `W=${W} 容器宽`)
    assert.equal(st.x, 12)
    assert.equal(st.y, 12 + FLOW_TIER_LEAD)
    assert.equal(st.height, 126, '2+32+8+76+8 = 126')
    // r87：头宽 = 容器宽 − 2×1px 边框
    assert.equal(st.headWidth, colW - 2)
    assert.equal(st.headHeight, FLOW_STAGE_HEAD_HEIGHT)
    assert.equal(st.cols, 1)
    assert.equal(st.rows, 1)
    assert.equal(card.width, colW - 18, 'cardW = colW - 2*边框 - 2*8px 内边距')
    assert.equal(card.height, FLOW_CARD_HEIGHT)
    assert.equal(card.x, st.x + 9)
    assert.equal(card.y, st.y + FLOW_STAGE_HEAD_HEIGHT + 9)
    assert.equal(l.levels[0]!.y, FLOW_PADDING)
    assert.equal(l.levels[0]!.height, FLOW_TIER_LEAD + st.height)
    assert.equal(l.height, 24 + FLOW_TIER_LEAD + 126)
    assert.equal(l.height, 176 - 12 + 12)
  }
  // 高度常量自洽：层头 20 + 间距 6 才构成 26 的层前导；卡片行距常量陈旧时这里会红。
  assert.equal(FLOW_LEVEL_HEAD_HEIGHT + FLOW_LEVEL_HEAD_GAP, FLOW_TIER_LEAD)
  assert.equal(FLOW_CARD_HEIGHT + FLOW_CARD_ROW_GAP, FLOW_CARD_ROW_STEP)
})

test('r75→r84 ⑦：窄屏算例（W=296）——三容器按列横排、整图撑宽，卡片不越容器', () => {
  const nodes = [
    nodeOf('d1', { roleId: 'dev', roleName: '开发' }),
    nodeOf('d2', { roleId: 'dev', roleName: '开发' }),
    nodeOf('q1', { roleId: 'qa', roleName: '测试' }),
    nodeOf('p1', { roleId: 'pm', roleName: '产品' }),
    nodeOf('p2', { roleId: 'pm', roleName: '产品' }),
    nodeOf('p3', { roleId: 'pm', roleName: '产品' }),
  ]
  const l = flowLayoutOf(flowOf(nodes), 296)
  const K = 3
  assert.equal(l.width, 24 + K * FLOW_CONTAINER_MIN_WIDTH + (K - 1) * FLOW_COL_GAP)
  assert.equal(l.width, 854)
  assert.deepEqual(l.stages.map((s) => s.x), [12, 298, 584])
  assert.deepEqual(l.stages.map((s) => s.height), [214, 126, 302])
  assert.deepEqual(l.stages.map((s) => s.rows), [2, 1, 3])
  assert.deepEqual(l.stages.map((s) => s.x + s.width), [270, 556, 842])
  assert.equal(l.height, 24 + FLOW_TIER_LEAD + 302)
  assert.equal(l.height, 352)
  // 卡片在各自容器内：左内边距 9、行步长 88、宽 = 258 - 18。
  for (const card of l.nodes) {
    const st = l.stages[card.stageIndex]!
    assert.equal(card.width, 240)
    assert.equal(card.x, st.x + 9)
    assert.equal(card.y, st.y + 41 + card.row * 88)
    assert.ok(card.y + card.height <= st.y + st.height - FLOW_STAGE_PAD_BOTTOM + 1, `${card.node.id} 不越容器底`)
  }
  // 五个角色：整图等宽并列，x = 12 + 286j。
  const five = flowLayoutOf(
    flowOf([0, 1, 2, 3, 4].map((i) => nodeOf(`n${i}`, { roleId: `r${i}`, roleName: `R${i}` }))),
    296,
  )
  assert.equal(five.stages.length, 5)
  assert.equal(five.levels[0]!.containerCount, 5)
  assert.equal(five.width, 24 + 5 * 258 + 4 * 28)
  assert.deepEqual(five.stages.map((s) => s.x), [12, 298, 584, 870, 1156])
})

test('r75→r84 ⑧：宽面板容器内两列网格（colW ≥ 504 且 N ≥ 2）；窄回退单列', () => {
  const nodes = [1, 2, 3, 4, 5].map((i) => nodeOf(`a${i}`, { roleId: 'dev', roleName: '开发' }))
  const wide = flowLayoutOf(flowOf(nodes), 760)
  const sw = wide.stages[0]!
  assert.equal(sw.width, 736)
  assert.equal(sw.cols, 2)
  assert.equal(sw.rows, 3)
  assert.equal(sw.height, 38 + 3 * 88)
  const innerW = 736 - 2 - 16
  const cardW = (innerW - 6) / 2
  assert.equal(cardW, 356)
  assert.deepEqual(
    wide.nodes.map((c) => [c.row, c.col, c.x - sw.x, c.y - sw.y]),
    [
      [0, 0, 9, 41],
      [0, 1, 9 + cardW + 6, 41],
      [1, 0, 9, 41 + 88],
      [1, 1, 9 + cardW + 6, 41 + 88],
      [2, 0, 9, 41 + 176],
    ],
  )
  for (const c of wide.nodes) {
    assert.equal(c.width, cardW)
    assert.ok(c.x + c.width <= sw.x + sw.width - 9)
    assert.ok(c.y + c.height <= sw.y + sw.height - FLOW_STAGE_PAD_BOTTOM)
  }
  // 510：容器列宽 486 < 504 → 单列（旧 r82 的「宽度分段」断言迁移到容器内列数）。
  const narrow = flowLayoutOf(flowOf(nodes), 510)
  assert.equal(narrow.stages[0]!.width, 486)
  assert.equal(narrow.stages[0]!.cols, 1)
  assert.equal(narrow.stages[0]!.rows, 5)
  assert.equal(narrow.nodes[0]!.width, 486 - 18)
  // 528：容器宽 504 → 恰好两列，卡宽 240 = FLOW_CONTAINER_TWO_COL_MIN 的由来。
  const edge = flowLayoutOf(flowOf(nodes), FLOW_CONTAINER_TWO_COL_MIN + 24)
  assert.equal(edge.stages[0]!.width, FLOW_CONTAINER_TWO_COL_MIN)
  assert.equal(edge.stages[0]!.cols, 2)
  assert.equal(edge.nodes[0]!.width, 240)
})

test('r75→r84 ⑨：容器级箭头——同一上游容器的多条依赖合并为一条，多目标各自分叉；同容器内不画线', () => {
  const l = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'dev', roleName: '开发' }),
        nodeOf('c', { roleId: 'qa', roleName: '测试' }),
      ],
      [edgeOf('a', 'c'), edgeOf('b', 'c'), edgeOf('a', 'c')],
    ),
    600,
  )
  assert.equal(l.stages.length, 2, 'a,b（同层同角色）合并为一个容器；c 在下一层')
  assert.deepEqual(idsOf(l.stages[0]!), ['a', 'b'])
  assert.equal(l.stageLinks.length, 1, '同容器对只保留一条容器级箭头')
  const link = l.stageLinks[0]!
  assert.equal(link.key, 'stage:0:0:dev->stage:1:0:qa')
  assert.equal(link.fromStage, 'stage:0:0:dev')
  assert.equal(link.toStage, 'stage:1:0:qa')
  assert.equal(link.fromTask, 'a')
  assert.equal(link.toTask, 'c')
  assert.deepEqual(link.edges, ['a->c', 'b->c'], '重复边只记一次，按首现顺序')
  assert.equal(link.kind, 'straight')
  assert.equal(link.fromIndex, 0)
  assert.equal(link.toIndex, 1)
  assert.equal(link.fromLevel, 0)
  assert.equal(link.toLevel, 1)
  assert.equal(link.fromCol, 0)
  assert.equal(link.toCol, 0)
  const s = l.stages[0]!
  const t = l.stages[1]!
  const sx = s.x + s.width / 2
  const tx = t.x + t.width / 2
  assert.equal(link.d, `M ${sx} ${s.y + s.height} L ${tx} ${t.y}`)
  assert.equal(link.upstreamDone, true)
  // 同容器内边（环内节点被压进同一兜底行、同角色同容器）不产容器级箭头。
  const cyc = flowLayoutOf(
    flowOf(
      [nodeOf('x', { roleId: 'dev', roleName: '开发' }), nodeOf('y', { roleId: 'dev', roleName: '开发' })],
      [edgeOf('x', 'y'), edgeOf('y', 'x')],
    ),
    600,
  )
  assert.equal(cyc.stages.length, 1)
  assert.equal(cyc.stageLinks.length, 0, '起止同一容器的边不画线')
})

test('r75→r86 ⑨b：双源→单容器、单源→多容器（分叉）各一条；跨层不画线、错列走 down', () => {
  // 菱形：A(dev) → B(qa), C(pm)；B(dev?) → D(dev)；C → D（汇合到两个上游容器）
  const diamond = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'qa', roleName: '测试' }),
        nodeOf('c', { roleId: 'pm', roleName: '产品' }),
        nodeOf('d', { roleId: 'dev', roleName: '开发' }),
      ],
      [edgeOf('a', 'b'), edgeOf('a', 'c'), edgeOf('b', 'd'), edgeOf('c', 'd')],
    ),
    600,
  )
  assert.equal(diamond.levels.length, 3)
  assert.equal(diamond.stageLinks.length, 4, 'a 容器→b、a 容器→c（分叉两条），b→d、c→d（汇合两条）')
  assert.deepEqual(
    diamond.stageLinks.map((x) => [x.fromStage, x.toStage, x.kind]),
    [
      ['stage:0:0:dev', 'stage:1:0:qa', 'straight'],
      ['stage:0:0:dev', 'stage:1:1:pm', 'down'],
      ['stage:1:0:qa', 'stage:2:0:dev', 'straight'],
      ['stage:1:1:pm', 'stage:2:0:dev', 'down'],
    ],
  )
  for (const link of diamond.stageLinks) assert.equal(link.upstreamDone, true)

  // 三跳链 + 旁路 A→C：A、B、C 三层；r86 起跨层 A→C 不画线，只计入 C 的依赖标签。
  const span = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'qa', roleName: '测试' }),
        nodeOf('c', { roleId: 'pm', roleName: '产品' }),
      ],
      [edgeOf('a', 'b'), edgeOf('b', 'c'), edgeOf('a', 'c')],
    ),
    600,
  )
  assert.deepEqual(span.stages.map((s) => s.level), [0, 1, 2])
  const cross = span.stageLinks.find((x) => x.fromLevel === 0 && x.toLevel === 2)
  assert.equal(cross, undefined, 'r86：跨两层不再画 span 箭头')
  assert.equal(span.stageLinks.length, 2, '只保留 a→b、b→c 两条相邻层箭头')
  assert.ok(span.stageLinks.every((x) => x.toLevel === x.fromLevel + 1))
  assert.deepEqual(span.stageLinks.map((x) => x.kind), ['straight', 'straight'], '三跳链每层容器都在 col0，同列直下')
  assert.deepEqual(cardOf(span, 'c').upstream, ['b', 'a'], '跨层 A→C 仍在依赖标签（原序）')
  assert.equal(cardOf(span, 'c').dependencyText, '依赖 b、a')
})

test('r75→r86 ⑩：卡片上游口径——upstream 记全部有效上游（原顺序、按 id 去重、悬空/自环忽略），pending 数唯一未完成上游', () => {
  const l = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发', status: 'done' }),
        nodeOf('b', { roleId: 'dev', roleName: '开发', status: 'done' }),
        nodeOf('c', { roleId: 'qa', roleName: '测试', status: 'pending' }),
      ],
      [edgeOf('a', 'c'), edgeOf('b', 'c', false), edgeOf('a', 'c', false), edgeOf('c', 'c'), edgeOf('ghost', 'c'), edgeOf('c', 'ghost')],
    ),
    600,
  )
  const c = cardOf(l, 'c')
  assert.deepEqual(c.upstream, ['a', 'b'], '自环/悬空忽略，重复 (a→c) 按 id 去重保留首现')
  assert.equal(c.upstreamPending, 2)
  assert.equal(cardOf(l, 'a').upstream.length, 0)
  assert.equal(cardOf(l, 'a').upstreamPending, 0)
  // 自环不影响层级与容器
  assert.equal(l.levels.length, 2)
  assert.equal(l.stages.length, 2)
  // 上游全 done 但 upstreamDone=false 的边 → 链接仍画虚线（以边 flag 为准，不取源容器 allDone）。
  const link = l.stageLinks[0]!
  assert.equal(link.upstreamDone, false)
  assert.equal(l.stages[0]!.allDone, true)
  // 只有一条 false 边也够拉低整条容器箭头（r84 归并规则）。
  const mixed = flowLayoutOf(
    flowOf(
      [
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'dev', roleName: '开发' }),
        nodeOf('c', { roleId: 'qa', roleName: '测试' }),
      ],
      [edgeOf('a', 'c', true), edgeOf('b', 'c', false)],
    ),
    600,
  )
  assert.equal(mixed.stageLinks[0]!.upstreamDone, false, '任一边未完成 → 容器箭头虚线')
})

test('r75→r84 ⑪：确定性——深冻结输入、两次运行 deepEqual、不改输入', () => {
  const nodes = deepFreeze([
    nodeOf('a', { roleId: 'dev', roleName: '开发', startAt: 100, endAt: 200 }),
    nodeOf('b', { roleId: 'qa', roleName: '测试', startAt: 150, endAt: 260 }),
    nodeOf('c', { roleId: 'dev', roleName: '开发' }),
  ])
  const edges = deepFreeze([edgeOf('a', 'c'), edgeOf('b', 'c', false)])
  const flow = deepFreeze(flowOf(nodes, edges))
  const snapshot = JSON.stringify(flow)
  const one = flowLayoutOf(flow, 640)
  const two = flowLayoutOf(flow, 640)
  assert.deepEqual(one, two)
  assert.equal(JSON.stringify(flow), snapshot, '布局是纯函数，不改输入')
  assert.deepEqual(one.nodes.map((c) => c.node.id), ['a', 'b', 'c'])
})

test('r75→r84 ⑫：卡片状态图标/文案只取 statusBadge 表（13 态同源，无第二套映射）', () => {
  const statuses = ['done', 'running', 'pending', 'blocked', 'failed', 'cancelled', 'skipped'] as const
  for (const status of statuses) {
    const l = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'dev', roleName: '开发', status })]), 600)
    const card = cardOf(l, 'a')
    const badge = statusBadge(status)
    assert.equal(card.cell.statusIcon, badge.icon, `${status} 图标同源`)
    assert.equal(card.cell.statusText, badge.text, `${status} 文案同源`)
    assert.equal(card.cell.tone, badge.tone, `${status} 色调同源`)
  }
})

test('r75→r84 ⑬：宽度归一化——NaN/负/0 回退最小宽；小数向下取整；<240 按 240', () => {
  const single = (w: number) => flowLayoutOf(flowOf([nodeOf('a', { roleId: 'dev', roleName: '开发' })]), w)
  assert.equal(single(Number.NaN).width, 282, '最小宽 240 → 容器撑宽 282')
  assert.equal(single(Number.POSITIVE_INFINITY).width, 282)
  assert.equal(single(0).width, 282)
  assert.equal(single(-5).width, 282)
  assert.equal(single(296.9).width, 296, 'floor：296.9 → 296（列宽 272）')
  assert.equal(single(296.9).stages[0]!.width, 272)
  assert.equal(single(240).stages[0]!.width, 258)
  // 恰好跨过 282：282 - 24 = 258 刚好放下一个容器，不撑宽。
  assert.equal(single(282).width, 282)
  assert.equal(single(281).width, 282)
  // 两个容器最小总宽：24 + 2*258 + 28 = 568。
  const two = (w: number) =>
    flowLayoutOf(
      flowOf([
        nodeOf('a', { roleId: 'dev', roleName: '开发' }),
        nodeOf('b', { roleId: 'qa', roleName: '测试' }),
      ]),
      w,
    )
  assert.equal(two(568).stages[0]!.width, 258)
  assert.equal(two(567).width, 568)
})

test('r75→r84 ⑭：布局常量自洽（r82 的 240 列宽被 258 容器宽取代；旧 FLOW_LANE_* 不存在）', async () => {
  assert.equal(FLOW_MIN_WIDTH, 240)
  assert.equal(FLOW_CONTAINER_MIN_WIDTH, 258)
  assert.equal(FLOW_CONTAINER_TWO_COL_MIN, 504)
  assert.equal(FLOW_COL_GAP, 28)
  assert.equal(FLOW_TIER_GAP, 28)
  assert.equal(FLOW_CARD_ROW_GAP, 12)
  assert.equal(FLOW_CARD_ROW_STEP, 88)
  assert.equal(FLOW_STAGE_PAD_BOTTOM, 8)
  assert.equal(FLOW_MIN_WIDTH + 2 * 9, FLOW_CONTAINER_MIN_WIDTH, '240 卡 + 两侧 9（边框 1 + 内边距 8）= 258')
  assert.equal(2 * 9 + 2 * 240 + 6, FLOW_CONTAINER_TWO_COL_MIN, '两列 240 卡 + 间隙 6 + 内边距 18 = 504')
  const mod = await import('../src/client/viewmodel.ts')
  for (const retired of ['FLOW_LANE_GAP', 'FLOW_LANE_MIN_WIDTH', 'FLOW_LANE_ROW_GAP', 'FLOW_STAGE_GAP', 'FLOW_CONNECTOR_INSET', 'FLOW_WAVE_BLOCK_GAP']) {
    assert.equal(retired in mod, false, `旧常量 ${retired} 应已删除`)
  }
  const l = flowLayoutOf(flowOf([nodeOf('a', { roleId: 'dev', roleName: '开发' })]), 600)
  assert.equal('laneIndex' in l.stages[0]!, false)
  assert.equal('laneRoles' in l.stages[0]!, false)
  assert.equal('displayIndex' in l.stages[0]!, false)
  assert.equal('waveLayout' in l.stages[0]!, false)
})

test('r75→r84 ⑮：时间口径沿用——flowStartOf 只认 duration.startAt，flowEndOf 取 endAt 否则 start+ms 且不早于开始', () => {
  const a = nodeOf('a', { startAt: 1000, endAt: 1600 })
  const b = nodeOf('b', { startAt: 1000, ms: 500 })
  const c = nodeOf('c', { startAt: 1000, endAt: 900, ms: 700 })
  const d = nodeOf('d')
  assert.equal(flowStartOf(a), 1000)
  assert.equal(flowStartOf(d), null)
  assert.equal(flowEndOf(a, 1000), 1600)
  assert.equal(flowEndOf(b, 1000), 1500)
  assert.equal(flowEndOf(c, 1000), 1700, 'endAt 早于 startAt 不可用 → start+ms')
  assert.equal(flowEndOf(d, 1000), 1000)
  assert.equal(flowRoleNameOf({ roleId: 'dev', roleName: ' 开发 ' }), '开发')
  assert.equal(flowRoleNameOf({ roleId: 'dev' }), 'dev')
  assert.equal(flowRoleNameOf({}), FLOW_ROLE_FALLBACK)
  // 时间只影响容器内的排序与列序，不影响层级归属（层级只看依赖）。
  const l = flowLayoutOf(flowOf([a, b, c]), 600)
  assert.equal(l.levels.length, 1)
  assert.equal(l.stages.length, 1)
  assert.equal(l.stages[0]!.count, 3)
  assert.deepEqual(idsOf(l.stages[0]!), ['b', 'a', 'c'], '同刻开始按 endAt 升序：b(1500) 先于 a(1600)，无时间的 c 排末')
  near(l.stages[0]!.y, 38)
})
