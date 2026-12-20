/**
 * r52 · 流程画布「清晰度」回归（r75 竖向阶段流程口径）。
 *
 * r70/r71 的横向时间轴、角色泳道、走廊依赖边、悬停降噪已被 r75 设计取代
 * （docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md）。
 *
 * 旧断言去向（不删文件逃避，逐条换到新形态）：
 * ① 泳道序 = 首次出现 / 计划序驱动子行 → 阶段序仍按首次出现、自上而下；阶段内按 row-major 网格；
 * ② 同泳道回绕路径 / 跨泳道自由走廊 → 删除任务级路径；改为锁「阶段内网格不重叠 + 阶段间一条居中竖线」；
 * ③ 多边共用通道 → 改为锁「相邻阶段各一条连接线、端点避开阶段头 4px、无跨阶段长线」；
 * ④ 环依赖/缺失端点/空计划 → 保留：不再抛异常、d 无 NaN/Infinity、自环/悬空不进上游计数；
 * ⑤ 悬停聚焦降噪（data-from/data-to/edge 透明度）→ 改为新的无关项：卡片 :focus-visible /
 *    data-member-jump 不可跳时隐藏 ↗、依赖徽标只染 pending>0、两色连接线 + 图例文字区分实/虚线。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { AUTO_TEAM_CSS } from '../src/client/styles.ts'
import {
  FLOW_ARROW_SIZE,
  FLOW_CARD_GAP,
  FLOW_CARD_HEIGHT,
  FLOW_CARD_MIN_WIDTH,
  FLOW_MIN_WIDTH,
  FLOW_PADDING,
  FLOW_COL_GAP,
  FLOW_CARD_ROW_GAP,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
} from '../src/client/viewmodel.ts'
import type { FlowEdgeView, FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = new URL('../', import.meta.url)
const FLOW_SOURCE = readFileSync(new URL('src/client/views/FlowCanvas.tsx', ROOT), 'utf8')
const VIEWMODEL_SOURCE = readFileSync(new URL('src/client/viewmodel.ts', ROOT), 'utf8')

/* ────────────────────────── 夹具 ────────────────────────── */

function at(hours: number, minutes = 0): number {
  return new Date(2026, 11, 15, hours, minutes).getTime()
}

function nodeOf(id: string, roleId: string, roleName: string, status: TaskStatus = 'pending'): FlowNodeView {
  // r78：10 卡共用同一时间窗 [9:00,9:01) → 同属一个时间波次，波内按角色首次出现成 5 个角色块。
  const start = at(9)
  return {
    id,
    title: `任务 ${id}`,
    status,
    roleId,
    roleName,
    column: 9,
    row: 9,
    usage: { source: 'provider', text: '1.20K', tokens: { total: 1200 } },
    duration: { text: '1 分钟', state: 'done', startAt: start, endAt: start + 60_000 },
  }
}

function flowOf(nodes: FlowNodeView[], edges: FlowEdgeView[] = []): FlowView {
  return { nodes, edges, columns: 9, rows: 9 }
}

function num(value: unknown, what: string): number {
  assert.equal(typeof value, 'number', `${what} 应为有限数字`)
  assert.ok(Number.isFinite(value as number), `${what} 不得为 NaN/Infinity`)
  return value as number
}

/** 一个典型五阶段计划：1 / 3 / 2 / 1 / 2。 */
function sampleFlow(): FlowView {
  return flowOf([
    nodeOf('t1', 'pm', '产品经理', 'done'),
    nodeOf('t2', 'dev', '开发', 'running'),
    nodeOf('t3', 'dev', '开发', 'pending'),
    nodeOf('t4', 'dev', '开发', 'pending'),
    nodeOf('t5', 'qa', 'QA 测试工程师', 'pending'),
    nodeOf('t6', 'qa', 'QA 测试工程师', 'pending'),
    nodeOf('t7', 'review', '评审', 'pending'),
    nodeOf('t8', 'review', '评审', 'pending'),
    nodeOf('t9', 'ops', '发布', 'pending'),
    nodeOf('t10', 'ops', '发布', 'pending'),
  ])
}

/* ─────────────────── ① 阶段序与阅读序 ─────────────────── */

test('r52①（r84）：无依赖边同层按角色建容器（计划序首现定列序）；容器/卡片 DOM 顺序与布局展平顺序一致', () => {
  const flow = sampleFlow()
  const roles = ['pm', 'dev', 'qa', 'review', 'ops']
  for (const width of [240, 296, 320, 509, 760, 1000]) {
    const layout = flowLayoutOf(flow, width)
    assert.deepEqual(layout.stages.map((s) => s.name), ['产品经理', '开发', 'QA 测试工程师', '评审', '发布'], `w=${width}`)
    assert.deepEqual(layout.stages.map((s) => s.key), roles.map((r, i) => `stage:0:${i}:${r}`), `w=${width}`)
    assert.equal(layout.levels.length, 1, `w=${width} 无依赖边 → 单层`)
    assert.equal(layout.levels[0]!.containerCount, 5)
    assert.equal(layout.width, 24 + 5 * 258 + 4 * FLOW_COL_GAP, `w=${width} 5 个 258px 容器放不下 → 整图撑宽`)
    for (let i = 0; i < layout.stages.length; i += 1) {
      const stage = layout.stages[i]!
      assert.equal(stage.index, i)
      assert.equal(stage.level, 0)
      assert.equal(stage.col, i)
      assert.equal('displayIndex' in stage, false, 'r84 容器不再有 displayIndex')
      assert.equal('laneIndex' in stage, false, 'r84 容器不再有 laneIndex')
      assert.equal(stage.count, stage.nodes.length)
      assert.equal(stage.width, 258, `w=${width} 容器 ${i} 最小宽 258`)
      assert.equal(stage.x, 12 + i * (258 + FLOW_COL_GAP), `w=${width} 容器 ${i} 的 x`)
      assert.equal(stage.y, 38, `w=${width} 容器 ${i} 同层顶对齐`)
    }
    assert.deepEqual(
      layout.nodes.map((c) => c.node.id),
      layout.stages.flatMap((s) => s.nodes.map((c) => c.node.id)),
      'layout.nodes 是层 → 容器 → 显示顺序的展平',
    )
    // 同一容器内：网格坐标按 row-major 递增，DOM 顺序 = Tab 顺序。
    for (const stage of layout.stages) {
      stage.nodes.forEach((card, i) => {
        assert.equal(card.stageKey, stage.key)
        assert.equal(card.stageIndex, stage.index)
        if (i > 0) {
          const prev = stage.nodes[i - 1]!
          assert.ok(prev.row < card.row || (prev.row === card.row && prev.col < card.col), 'row-major 顺序')
        }
      })
    }
  }
})

/* ─────────────────── ② 容器内不重叠 · 不越界 ─────────────────── */

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

test('r52②：任意面板宽度下，容器内卡片两两不重叠、不越过容器块，同层容器并排不重叠', () => {
  const flow = sampleFlow()
  for (const width of [240, 296, 320, 400, 509, 510, 760, 1000]) {
    const layout = flowLayoutOf(flow, width)
    assert.equal(layout.width, 24 + 5 * 258 + 4 * FLOW_COL_GAP, `w=${width} 放不下 → 整图撑宽 1426`)
    for (const stage of layout.stages) {
      assert.equal(stage.cols, 1, `w=${width} 258 宽容器恒单列`)
      assert.equal(stage.rows, stage.count)
      assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
      assert.equal(stage.height, 38 + 88 * stage.rows)
      for (const [i, a] of stage.nodes.entries()) {
        num(a.x, 'card.x'); num(a.y, 'card.y'); num(a.width, 'card.width'); num(a.height, 'card.height')
        assert.equal(a.height, FLOW_CARD_HEIGHT)
        assert.ok(a.width >= FLOW_CARD_MIN_WIDTH - 0.01, `w=${width} 卡片宽 ${a.width} 过窄`)
        assert.ok(a.x >= stage.x - 0.01, '不越过容器左界')
        assert.ok(a.x + a.width <= stage.x + stage.width + 0.01, '不越过容器右界')
        assert.ok(a.y >= stage.y + stage.headHeight + FLOW_STAGE_HEAD_GAP - 0.01, '不压容器头')
        assert.ok(a.y + a.height <= stage.y + stage.height + 0.01, '不越过容器底')
        for (const b of stage.nodes.slice(i + 1)) {
          assert.equal(overlaps(a, b), false, `w=${width} ${a.node.id} 与 ${b.node.id} 不得重叠`)
        }
      }
      // 最后一行的卡片左对齐（不足一行不居中留洞）；卡 left = 容器 x + 9 + 列号 ×(卡宽+6)。
      const lastRow = stage.nodes.filter((c) => c.row === stage.rows - 1)
      lastRow.forEach((card, col) => {
        assert.equal(card.col, col)
        assert.ok(Math.abs(card.x - (stage.x + 9 + col * (card.width + FLOW_CARD_GAP))) < 0.05)
      })
      assert.ok(stage.x >= 0 && stage.x + stage.width <= layout.width + 0.01)
    }
  }
})

/* ─────────────────── ③ 容器连接线 ─────────────────── */

test('r52③（r84）：每条依赖边收入容器级连线——同列上下直线、分层切换取边实虚；无依赖边零连线', () => {
  // 无依赖边 → 5 个角色容器同层，零连线。
  const noEdges = sampleFlow()
  for (const width of [240, 296, 320, 509, 760, 1000]) {
    const layout = flowLayoutOf(noEdges, width)
    assert.equal(layout.stages.length, 5, `w=${width} 无依赖边 → 5 个角色容器`)
    assert.deepEqual(layout.stageLinks, [], `w=${width} 无依赖边 → 零连线`)
  }
  // t1(pm) → t2/t3(dev) → t5/t6(qa) → t7/t8(review) → t9/t10(ops)；t4 是游离的 dev 根，独占 0 层 dev 容器。
  const chained = sampleFlow()
  chained.edges = [
    { from: 't1', to: 't2', upstreamDone: true },
    { from: 't1', to: 't3', upstreamDone: true },
    { from: 't2', to: 't5', upstreamDone: true },
    { from: 't3', to: 't6', upstreamDone: false },
    { from: 't5', to: 't7', upstreamDone: true },
    { from: 't6', to: 't8', upstreamDone: true },
    { from: 't7', to: 't9', upstreamDone: false },
    { from: 't8', to: 't10', upstreamDone: true },
  ]
  const expectedKeys = ['stage:0:0:pm', 'stage:0:1:dev', 'stage:1:0:dev', 'stage:2:0:qa', 'stage:3:0:review', 'stage:4:0:ops']
  const expectedLinks: Array<[string, string, number, number, string, string, boolean, string[]]> = [
    ['stage:0:0:pm->stage:1:0:dev', 'straight', 0, 2, 't1', 't2', true, ['t1->t2', 't1->t3']],
    ['stage:1:0:dev->stage:2:0:qa', 'straight', 2, 3, 't2', 't5', false, ['t2->t5', 't3->t6']],
    ['stage:2:0:qa->stage:3:0:review', 'straight', 3, 4, 't5', 't7', true, ['t5->t7', 't6->t8']],
    ['stage:3:0:review->stage:4:0:ops', 'straight', 4, 5, 't7', 't9', false, ['t7->t9', 't8->t10']],
  ]
  for (const width of [240, 296, 320, 509, 760, 1000]) {
    const layout = flowLayoutOf(chained, width)
    assert.deepEqual(layout.stages.map((s) => s.key), expectedKeys, `w=${width} 层级 + 主父容器决定 6 个容器`)
    assert.deepEqual(layout.stages.map((s) => s.level), [0, 0, 1, 2, 3, 4], `w=${width}`)
    assert.deepEqual(layout.stages.map((s) => s.col), [0, 1, 0, 0, 0, 0], `w=${width}`)
    assert.deepEqual(layout.stages.map((s) => s.count), [1, 1, 2, 2, 2, 2], `w=${width}`)
    assert.deepEqual(layout.stages.map((s) => s.name), ['产品经理', '开发', '开发', 'QA 测试工程师', '评审', '发布'])
    assert.deepEqual(layout.stages.map((s) => s.allDone), [true, false, false, false, false, false])
    assert.equal(layout.levels.length, 5)
    // 8 条依赖边折成 4 条容器级箭头（每对相邻容器 2 条边合并；同容器内边不画）。
    assert.equal(layout.stageLinks.length, 4, `w=${width}`)
    assert.equal(new Set(layout.stageLinks.map((l) => l.key)).size, 4, '连接线 key 唯一')
    assert.deepEqual(
      layout.stageLinks.map((l) => [l.key, l.kind, l.fromIndex, l.toIndex, l.fromTask, l.toTask, l.upstreamDone, l.edges]),
      expectedLinks,
      `w=${width} 容器对、代表任务与实/虚取边（任一 false 即虚）`,
    )
    for (const link of layout.stageLinks) {
      const from = layout.stages[link.fromIndex]!
      const to = layout.stages[link.toIndex]!
      assert.equal(link.d, `M ${from.x + from.width / 2} ${from.y + from.height} L ${to.x + to.width / 2} ${to.y}`, `w=${width} 同列直上线`)
      assert.ok(!/NaN|undefined|Infinity/.test(link.d), `w=${width} d 串非法：${link.d}`)
    }
  }
  // 单容器：没有依赖边、没有连接线；W=296 时列宽 = 272（≥258 均分）。
  const single = flowLayoutOf(flowOf([nodeOf('t1', 'pm', '产品经理')]), 296)
  assert.deepEqual(single.stageLinks, [])
  assert.deepEqual([single.width, single.stages[0]!.width, single.stages[0]!.cols, single.stages[0]!.rows], [296, 272, 1, 1])
})
/* ─────────────────── ④ 环 / 缺失端点 / 自环 / 空计划 ─────────────────── */

test('r52④：环依赖、缺失端点、自环、空计划都不抛异常；d 串与全部数字有限；只计合法上游', () => {
  const nodes = [
    nodeOf('a', 'pm', '产品经理', 'done'),
    nodeOf('b', 'dev', '开发', 'pending'),
    nodeOf('c', 'dev', '开发', 'pending'),
  ]
  const edges: FlowEdgeView[] = [
    { from: 'a', to: 'b', upstreamDone: true },
    { from: 'b', to: 'c', upstreamDone: false },
    { from: 'c', to: 'a', upstreamDone: false }, // 环
    { from: 'c', to: 'c', upstreamDone: false }, // 自环
    { from: 'ghost', to: 'c', upstreamDone: false }, // 缺 from
    { from: 'b', to: 'ghost', upstreamDone: false }, // 缺 to
  ]
  const layout = flowLayoutOf(flowOf(nodes, edges), 296)
  assert.doesNotThrow(() => JSON.stringify(layout))
  const byId = new Map(layout.nodes.map((c) => [c.node.id, c]))
  assert.deepEqual(byId.get('a')!.upstream, ['c'], '环边仍算 a 的上游')
  assert.equal(byId.get('a')!.upstreamPending, 1)
  assert.deepEqual(byId.get('b')!.upstream, ['a'])
  assert.equal(byId.get('b')!.upstreamPending, 0)
  assert.deepEqual(byId.get('c')!.upstream, ['b'], '自环/缺端点都不进上游')
  assert.equal(byId.get('c')!.upstreamPending, 1)
  for (const link of layout.stageLinks) {
    assert.ok(!/NaN|undefined|Infinity/.test(link.d))
    for (const n of link.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number)) num(n, 'd 内数字')
  }
  for (const card of layout.nodes) {
    num(card.x, 'x'); num(card.y, 'y'); num(card.width, 'width'); num(card.height, 'height')
  }

  // 空计划：宽取归一化 W，高 0，无阶段/无节点/无边。
  for (const width of [0, 120, FLOW_MIN_WIDTH, Number.NaN]) {
    const empty = flowLayoutOf(flowOf([]), width)
    assert.equal(empty.width, Math.max(FLOW_MIN_WIDTH, Number.isFinite(width) ? Math.floor(width) : FLOW_MIN_WIDTH))
    assert.equal(empty.height, 0)
    assert.deepEqual(empty.stages, [])
    assert.deepEqual(empty.nodes, [])
    assert.deepEqual(empty.stageLinks, [])
  }
})

test('r52④：确定性与不改输入——同输入两次 deepEqual；计划/边/节点对象原样保留', () => {
  const flow = sampleFlow()
  flow.edges = [
    { from: 't1', to: 't2', upstreamDone: true },
    { from: 't2', to: 't5', upstreamDone: false },
    { from: 't5', to: 't9', upstreamDone: false },
  ]
  const snapshot = structuredClone(flow)
  const a = flowLayoutOf(flow, 320)
  const b = flowLayoutOf(flow, 320)
  assert.deepEqual(a, b)
  assert.deepEqual(flow, snapshot, '布局不得改写输入（含 edges 顺序、column/row）')

  // 打乱出现顺序：无依赖边时容器列序 = 计划首次出现顺序（r84：stage:level:col:roleKey）。
  const reordered = flowOf([
    nodeOf('x1', 'ops', '发布'),
    nodeOf('x2', 'dev', '开发'),
    nodeOf('x3', 'ops', '发布'),
    nodeOf('x4', 'pm', '产品经理'),
  ])
  const layout = flowLayoutOf(reordered, 296)
  assert.deepEqual(layout.stages.map((s) => s.key), ['stage:0:0:ops', 'stage:0:1:dev', 'stage:0:2:pm'])
  assert.deepEqual(layout.stages.map((s) => s.count), [2, 1, 1])
  // 同角色不因计划里不相邻而拆容器：同一 roleKey 聚合；布局不改写输入节点
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['x1', 'x3', 'x2', 'x4'])
  assert.deepEqual(reordered.nodes.map((n) => n.id), ['x1', 'x2', 'x3', 'x4'])
})

/* ─────────────────── ⑤ 去噪 / 聚焦 / 依赖与两色图例（样式 + 源码） ─────────────────── */

function flowCss(): string {
  const start = AUTO_TEAM_CSS.indexOf('/* ── 阶段流程画布（r75）')
  assert.ok(start >= 0)
  const end = AUTO_TEAM_CSS.indexOf('/* ── 记忆列表', start)
  assert.ok(end > start)
  return AUTO_TEAM_CSS.slice(start, end)
}

test('r52⑤：两色区分实/虚线连接线，图例文字给出含义（不只靠颜色）；待完成上游另用 warn 色 + 数字', () => {
  const css = flowCss()
  const link = css.match(/\[data-region="task-flow"\] \[data-flow-stage-link\]\s*\{[^}]*\}/)?.[0] ?? ''
  const doneLink = css.match(/\[data-flow-stage-link\]\[data-upstream-done="true"\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(link, /stroke-dasharray:\s*6 4/, '默认（上一波次未全完成）虚线')
  assert.match(link, /stroke:\s*var\(--dsw-alias-label-secondary/)
  assert.match(doneLink, /stroke-dasharray:\s*none/, '上一波次全完成可升级为实线')
  assert.match(doneLink, /stroke:\s*var\(--dsw-alias-state-success-primary/)
  assert.notEqual(link, doneLink, '实/虚线在颜色与线型两处都不同，不只靠颜色')
  // 箭头两色与线同 token。
  assert.match(css, /\[data-flow-arrow="done"\]\s*\{[^}]*fill:\s*var\(--dsw-alias-state-success-primary/)
  assert.match(css, /\[data-flow-arrow="undone"\]\s*\{[^}]*fill:\s*var\(--dsw-alias-label-secondary/)
  // 图例两段线型各自画出来 + 文案说明含义。
  assert.match(css, /\[data-flow-legend\] \[data-legend-line\]\s*\{[^}]*border-top:\s*2px solid var\(--dsw-alias-label-secondary/)
  assert.match(css, /\[data-legend-line="solid"\]\s*\{[^}]*border-top-color:\s*var\(--dsw-alias-state-success-primary/)
  assert.match(css, /\[data-legend-line="dashed"\]\s*\{[^}]*border-top-style:\s*dashed/)
  assert.match(FLOW_SOURCE, /实线 = 上游已完成/)
  assert.match(FLOW_SOURCE, /虚线 = 上游未完成/)
  // 依赖徽标：pending>0 用 warn 色 + 数字（↑N）+ title 全文；pending=0 不用警示色。
  assert.match(css, /\[data-flow-dep\]\[data-pending\]:not\(\[data-pending="0"\]\)\s*\{[^}]*color:\s*var\(--dsw-alias-state-warn-primary/)
  assert.match(FLOW_SOURCE, /data-flow-dep[\s\S]{0,200}?data-pending=\{String\(card\.upstreamPending\)\}/)
  assert.match(FLOW_SOURCE, /`↑\$\{card\.upstream\.length\}`/, 'r86：↑N 数全量有效上游任务')
  // r86：依赖徽标文案由 viewmodel 的纯函数给出（不再在组件里拼接）。
  assert.match(VIEWMODEL_SOURCE, /（\$\{\s*pending > 0\s*\?\s*`\$\{pending\} 项未完成`\s*:\s*'均已完成'\s*\}/) // 语义回退：只要含「项未完成 / 均已完成」两种文案
  assert.match(VIEWMODEL_SOURCE, /\$\{pending\} 项未完成/)
  assert.match(VIEWMODEL_SOURCE, /'均已完成'/)
})

test('r52⑤：聚焦只在卡片自身与画布上表达（outline），旧 data-edge-focus / 透明度降噪已删', () => {
  const css = flowCss()
  const nodeFocus = css.match(/\[data-flow-node\]:focus-visible\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(nodeFocus, /outline:\s*2px solid/)
  const canvasFocus = css.match(/\[data-flow-canvas\]:focus-visible\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(canvasFocus, /outline:\s*2px solid/)
  assert.match(canvasFocus, /outline-offset:\s*-2px/)
  assert.ok(!css.includes('data-edge-focus'))
  assert.ok(!/stroke-opacity/.test(css), '连接线常显，不再靠透明度做悬停降噪')
  // 源码不再有 hover 边过滤 / data-from / data-to。
  for (const gone of ['data-edge-focus', 'data-from', 'data-to=', 'hoverNodeId', 'edgeEndpointsOf']) {
    assert.ok(!FLOW_SOURCE.includes(gone), `FlowCanvas 仍残留 ${gone}`)
  }
})

test('r52⑤：不可跳转的卡片：↗ 用 visibility 隐藏（不改变布局），原生 button 可键盘聚焦/触发', () => {
  const css = flowCss()
  const hidden = css.match(/\[data-flow-node\]\[data-member-jump="unavailable"\] \[data-flow-node-jump\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(hidden, /visibility:\s*hidden/, '↗ 不可跳时隐藏但保留占位，meta 行不抖动')
  assert.ok(!/display:\s*none/.test(hidden), '不得 display:none（会改变点击命中区/布局）')
  // 卡片是原生 <button type="button">：Tab 聚焦、Enter/Space 触发由浏览器提供。
  assert.match(FLOW_SOURCE, /<button[\s\S]{0,200}?type="button"[\s\S]{0,200}?data-flow-node=\{node\.id\}/)
  // r82：只有画布按 canPan 条件进入 Tab 序（tabIndex={canPan ? 0 : -1}），卡片仍不接管 tabIndex。
  const nodeAt = FLOW_SOURCE.indexOf('data-flow-node={node.id}')
  const nodeButton = FLOW_SOURCE.slice(FLOW_SOURCE.lastIndexOf('<button', nodeAt), FLOW_SOURCE.indexOf('</button>', nodeAt))
  assert.equal(nodeButton.includes('tabIndex'), false, '卡片不接管 tabIndex（原生 button 自带键盘可达）')
  assert.match(FLOW_SOURCE, /tabIndex=\{canPan \? 0 : -1\}/, '画布按可平移条件进入 Tab 序')
  assert.match(FLOW_SOURCE, /data-member-jump=\{jump\.available \? 'available' : 'unavailable'\}/)
  assert.match(FLOW_SOURCE, /data-member-id=\{jump\.memberId\}/)
  // 可跳转的可用性由成员决定：传了成员就能跳。
  const layout = flowLayoutOf(flowOf([nodeOf('t1', 'pm', '产品经理', 'done')]), 296)
  assert.equal(layout.stages.length, 1)
})
