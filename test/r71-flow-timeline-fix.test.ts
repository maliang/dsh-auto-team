/**
 * r71 · 原时间线四问题修复的测试 —— 新形态（r75 竖向阶段流程）下的保留/改写项。
 *
 * 旧四问题（每节点角色名 / 同泳道有序不重叠 / 边与节点层级与 done 配色 / 长空白断轴压缩）
 * 在新设计 docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md 中的去向：
 * ① 节点角色名 → 保留：flowNodeViewOf.roleText（roleName → roleId → FLOW_ROLE_FALLBACK）进卡片首行，
 *    阶段头另给阶段名；两处同源 flowRoleNameOf。
 * ② 同泳道按开始时间有序不重叠 → 改为阶段内规则：已计时按 (startAt, endAt, 计划序) 升序在前，
 *    无时间保持计划序在后；网格 row-major、卡片矩形互不重叠（不再有「时间重叠堆叠」）。
 * ③ 边/箭头层级与 done 配色 → 画布只剩阶段连接线：CSS 层级 节点 z3 > 连线层 z2 > 阶段头 z1；
 *    线宽 2、未完成虚线 6 4 + label-secondary，上一阶段全完成实线 + success-primary；
 *    done/undone 两枚 marker 双色；图例写清两色两线型。
 * ④ 长时/长空白断轴压缩 → 取消时间轴：布局无 axis/ticks/gaps 字段与导出常量；时间跨度（1 分钟 vs 30 天）
 *    不改变任何几何；长任务时长也不改变高度。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import * as viewmodel from '../src/client/viewmodel.ts'
import {
  FLOW_CARD_HEIGHT,
  FLOW_ROLE_FALLBACK,
  FLOW_STAGE_HEAD_GAP,
  FLOW_STAGE_HEAD_HEIGHT,
  flowLayoutOf,
  flowNodeViewOf,
  flowRoleNameOf,
  statusBadge,
} from '../src/client/viewmodel.ts'
import type { FlowNodeView, FlowView, TaskStatus } from '../src/shared/types.ts'

const ROOT = new URL('../', import.meta.url)
const SOURCE = readFileSync(new URL('../src/client/viewmodel.ts', import.meta.url), 'utf8')
const CSS = readFileSync(new URL('../src/client/styles.ts', import.meta.url), 'utf8')

function flowCssBlock(): string {
  const start = CSS.indexOf('/* ── 阶段流程画布（r75）')
  assert.ok(start >= 0, 'styles.ts 缺少 r75 阶段流程画布样式段')
  const end = CSS.indexOf('/* ── 记忆列表', start)
  assert.ok(end > start)
  return CSS.slice(start, end)
}

function at(day: number, hour: number, minute = 0): number {
  return new Date(2026, 10, 10 + day, hour, minute).getTime()
}

/** column/row 填垃圾值：顺序/坐标只能来自阶段分组、开始时间与网格。 */
function nodeOf(id: string, startAt: number | undefined, extra: Partial<FlowNodeView> = {}): FlowNodeView {
  return {
    id,
    title: `任务 ${id}`,
    status: 'pending',
    roleId: 'dev',
    roleName: '开发',
    column: 55,
    row: 66,
    usage: { source: 'provider', text: '2.00K', tokens: { total: 2000 } },
    duration:
      startAt === undefined
        ? { text: '—', state: 'not-started' }
        : { text: '5 分钟', state: 'done', startAt, endAt: startAt + 300_000 },
    ...extra,
  }
}

function flowOf(nodes: FlowNodeView[]): FlowView {
  return { nodes, edges: [], columns: 1, rows: 1 }
}

function geomOf(layout: ReturnType<typeof flowLayoutOf>) {
  return {
    width: layout.width,
    height: layout.height,
    stages: layout.stages.map((s) => [s.key, s.name, s.icon, s.x, s.y, s.width, s.height, s.headWidth, s.headHeight, s.cols, s.rows, s.count, s.allDone]),
    nodes: layout.nodes.map((c) => [c.node.id, c.stageKey, c.stageIndex, c.row, c.col, c.x, c.y, c.width, c.height]),
    links: layout.stageLinks,
  }
}

/* ─────────────────── ① 节点角色名 ─────────────────── */

test('r71①：角色名 roleName → roleId → 兜底；阶段名与卡片 roleText 同源 flowRoleNameOf', () => {
  assert.equal(flowRoleNameOf({ roleId: 'reviewer', roleName: '代码审查员' }), '代码审查员')
  assert.equal(flowRoleNameOf({ roleId: 'reviewer', roleName: '' }), 'reviewer')
  // roleName 全空白 trim 后视作缺失 → 落到兜底。
  assert.equal(flowRoleNameOf({ roleId: undefined, roleName: '  ' }), FLOW_ROLE_FALLBACK)
  assert.equal(flowRoleNameOf({ roleId: undefined, roleName: '   QA   ' }), 'QA')
  assert.equal(flowRoleNameOf({ roleId: undefined, roleName: undefined }), FLOW_ROLE_FALLBACK)

  const named = flowNodeViewOf(nodeOf('t1', at(0, 9), { roleId: 'qa', roleName: 'QA 测试工程师', status: 'done' }))
  assert.equal(named.roleText, 'QA 测试工程师')
  assert.match(named.title, /角色 QA 测试工程师/)
  assert.match(named.label, /角色 QA 测试工程师/)
  assert.match(named.label, /^t1：任务 t1，角色 QA 测试工程师，/)
  // 状态图标/文案与唯一词表一致（r70 起卡片合并显示）。
  assert.equal(named.statusIcon, statusBadge('done').icon)
  assert.equal(named.statusText, statusBadge('done').text)

  const roleIdOnly = flowNodeViewOf(nodeOf('t2', undefined, { roleId: 'dev', roleName: '  ' }))
  assert.equal(roleIdOnly.roleText, 'dev')
  const fallback = flowNodeViewOf(nodeOf('t3', undefined, { roleId: undefined, roleName: undefined }))
  assert.equal(fallback.roleText, FLOW_ROLE_FALLBACK)

  // 阶段名 = 组内首节点的 flowRoleNameOf；卡片各自带自己的 roleText。
  const layout = flowLayoutOf(
    flowOf([
      nodeOf('a', at(0, 9), { roleId: 'dev', roleName: '前端工程师', duration: { text: '2 小时', state: 'done', startAt: at(0, 9), endAt: at(0, 11) } }),
      nodeOf('b', at(0, 10), { roleId: 'dev', roleName: '后端工程师' }),
      nodeOf('c', undefined, { roleId: undefined, roleName: undefined }),
    ]),
    296,
  )
  // r78：a[9:00,11:00) 覆盖 b@10:00 → 同波同角色合并一块（阶段名取首节点）；无时间 c 归末尾波。
  assert.deepEqual(layout.stages.map((s) => [s.key, s.name]), [['0:dev', '前端工程师'], [`1:${FLOW_ROLE_FALLBACK}`, FLOW_ROLE_FALLBACK]])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.cell.roleText), ['前端工程师', '后端工程师'])
  assert.equal(layout.stages[1]!.nodes[0]!.cell.roleText, FLOW_ROLE_FALLBACK)
  // FlowCanvas 首行角色前缀与阶段名同用 cell.roleText / stage.name。
  const canvas = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
  assert.match(canvas, /data-flow-node-role title=\{cell\.roleText\}[\s\S]*?\{cell\.roleText\}/)
  assert.match(canvas, /data-flow-stage-name title=\{stage\.name\}[\s\S]*?\{stage\.name\}/)
})

/* ─────────────────── ② 阶段内有序且不重叠 ─────────────────── */

test('r71②：阶段内已计时的按 startAt→endAt→计划序升序在前，无时间按计划序在后', () => {
  // r78：重设重叠窗使四张定时卡落入同一波（early[8:00,8:06) 覆盖 sameA/sameB/late），无时间两卡归末尾波。
  const dur = (startMin: number, endMin: number, text = 'x') => ({ text, state: 'done' as const, startAt: at(0, 8, startMin), endAt: at(0, 8, endMin) })
  const nodes = [
    nodeOf('late', at(0, 8, 3), { duration: dur(3, 4) }),
    nodeOf('none1', undefined),
    nodeOf('sameA', at(0, 8, 2), { duration: dur(2, 5, '2 小时') }),
    nodeOf('sameB', at(0, 8, 2), { duration: dur(2, 4, '1 小时') }),
    nodeOf('early', at(0, 8), { duration: dur(0, 6) }),
    nodeOf('none2', undefined),
  ]
  const layout = flowLayoutOf(flowOf(nodes), 510)
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '1:dev'])
  assert.deepEqual(layout.stages.map((s) => s.count), [4, 2])
  assert.deepEqual(layout.stages[0]!.nodes.map((c) => c.node.id), ['early', 'sameB', 'sameA', 'late'])
  assert.deepEqual(layout.stages[1]!.nodes.map((c) => c.node.id), ['none1', 'none2'])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['early', 'sameB', 'sameA', 'late', 'none1', 'none2'])
  // 同 startAt：endAt 早的在前。
  assert.equal(layout.stages[0]!.nodes[1]!.node.id, 'sameB')
  assert.equal(layout.stages[0]!.nodes[2]!.node.id, 'sameA')
  // 状态不参与排序：pending 但已计时（波0）仍排在 done 但无时间（末尾波）之前。
  const statusMix = flowLayoutOf(
    flowOf([
      nodeOf('undatedDone', undefined, { status: 'done' }),
      nodeOf('datedPending', at(0, 9), { status: 'pending' }),
    ]),
    296,
  )
  assert.deepEqual(statusMix.stages.map((s) => s.key), ['0:dev', '1:dev'])
  assert.deepEqual(statusMix.nodes.map((c) => c.node.id), ['datedPending', 'undatedDone'])
})

test('r71②：阶段内网格 row-major 且任意两张卡片矩形不重叠；阶段块自上而下不重叠', () => {
  const nodes: FlowNodeView[] = []
  // r78：7 卡同波（start 每 5 分钟递增，但全部 endAt 9:00 互相重叠）→ 一块 dev(4) + 一块 qa(3) 同一波内两角色块。
  for (let i = 0; i < 7; i += 1) nodes.push(nodeOf(`n${i}`, at(0, 8, i * 5), {
    roleId: i % 2 === 0 ? 'dev' : 'qa',
    roleName: i % 2 === 0 ? '开发' : 'QA',
    duration: { text: '1 小时', state: 'done', startAt: at(0, 8, i * 5), endAt: at(0, 9) },
  }))
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01
  for (const width of [240, 296, 510, 760, 1000]) {
    const layout = flowLayoutOf(flowOf(nodes), width)
    assert.deepEqual(layout.stages.map((s) => [s.key, s.count]), [['0:dev', 4], ['0:qa', 3]], `w=${width} 同波两角色块、计划序首节点决定块序`)
    assert.deepEqual(layout.stageLinks, [], `w=${width} 同波块间无连接线`)
    for (let i = 0; i < layout.nodes.length; i += 1) {
      const card = layout.nodes[i]!
      assert.ok(card.width > 0 && card.height === FLOW_CARD_HEIGHT)
      // 卡片不出阶段块/画布。
      const stage = layout.stages.find((s) => s.key === card.stageKey)!
      assert.ok(card.x >= stage.x - 0.01 && card.x + card.width <= stage.x + stage.width + 0.01)
      assert.ok(card.y >= stage.y + stage.headHeight + FLOW_STAGE_HEAD_GAP - 0.01)
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        assert.equal(overlap(card, layout.nodes[j]!), false, `w=${width} ${card.node.id}×${layout.nodes[j]!.node.id} 重叠`)
      }
    }
    for (let i = 0; i < layout.stages.length; i += 1) {
      const stage = layout.stages[i]!
      assert.equal(stage.headHeight, FLOW_STAGE_HEAD_HEIGHT)
      assert.equal(stage.height, FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + stage.rows * FLOW_CARD_HEIGHT + (stage.rows - 1) * 6)
      assert.equal(stage.nodes.length, stage.count)
      // 阶段内 row-major：row = floor(i/cols)，col = i%cols，最后一行左对齐。
      stage.nodes.forEach((card, index) => {
        assert.equal(card.row, Math.floor(index / stage.cols))
        assert.equal(card.col, index % stage.cols)
      })
      // r80：阶段块互不重叠——同波并排共享 y 且水平留 6px 间距；跨波/退化则竖向在上一波底 +28 之下。
      const waveOf = (key: string): number => Number(key.split(':')[0])
      for (let j = i + 1; j < layout.stages.length; j += 1) {
        const other = layout.stages[j]!
        if (waveOf(stage.key) === waveOf(other.key)) {
          assert.equal(stage.waveLayout, other.waveLayout, '同波块形态一致')
          if (stage.waveLayout === 'parallel') {
            assert.equal(stage.y, other.y, '并排同 y')
            assert.ok(stage.x + stage.width + 6 <= other.x + 0.01, '并排块水平不重叠、间距 6')
          } else {
            assert.equal(stage.waveLayout, 'stacked')
            assert.ok(other.y >= stage.y + stage.height + 28 - 0.01, '退化块竖向不重叠、间距 28')
          }
        } else {
          const prevWaveBottom = Math.max(
            ...layout.stages.filter((s) => waveOf(s.key) < waveOf(other.key)).map((s) => s.y + s.height),
          )
          assert.ok(other.y >= prevWaveBottom + 28 - 0.01, '跨波：下一波顶在上一波最高块底 +28 之下')
        }
      }
    }
  }
})

/* ─────────────────── ③ 连接线层级与配色 ─────────────────── */

test('r71③：阶段连接线 z2 在阶段头 z1 与卡片 z3 之间；卡片不能遮不住线（z3 > z2）', () => {
  const css = flowCssBlock()
  const zOf = (selector: string): number => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`))
    assert.ok(match !== null, `缺少 ${selector} 的 z-index`)
    return Number(match[1])
  }
  assert.equal(zOf('[data-region="task-flow"] [data-flow-stage-head]'), 1)
  assert.equal(zOf('[data-region="task-flow"] [data-flow-edges]'), 2)
  assert.equal(zOf('[data-region="task-flow"] [data-flow-node]'), 3)
  // SVG 连线层不接收指针（点击穿到卡片/滚动）。
  assert.match(css, /\[data-flow-edges\]\s*\{[^}]*pointer-events:\s*none/)
})

test('r71③：未完成 = 虚线 label-secondary，上一阶段全完成 = 实线 success-primary；箭头两色分开', () => {
  const css = flowCssBlock()
  // 两波之间一条线；上一波不是全 done → upstreamDone=false。
  const pendingLink = flowLayoutOf(flowOf([nodeOf('a', at(0, 9), { roleId: 'pm', roleName: '产品经理' }), nodeOf('b', at(0, 10))]), 296).stageLinks[0]!
  assert.equal(pendingLink.upstreamDone, false)
  // 上一阶段全 done → 实线。
  const doneLink = flowLayoutOf(
    flowOf([
      nodeOf('a', at(0, 9), { roleId: 'pm', roleName: '产品经理', status: 'done' }),
      nodeOf('b', at(0, 10), { status: 'pending' }),
    ]),
    296,
  ).stageLinks[0]!
  assert.equal(doneLink.upstreamDone, true)
  assert.notEqual(pendingLink.upstreamDone, doneLink.upstreamDone)

  const linkRule = css.match(/\[data-flow-stage-link\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(linkRule, /stroke-width:\s*2/)
  assert.match(linkRule, /stroke:\s*var\(--dsw-alias-label-secondary, currentColor\)/)
  assert.match(linkRule, /stroke-dasharray:\s*6 4/)
  const doneRule = css.match(/\[data-flow-stage-link\]\[data-upstream-done="true"\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(doneRule, /stroke:\s*var\(--dsw-alias-state-success-primary, currentColor\)/)
  assert.match(doneRule, /stroke-dasharray:\s*none/)
  // 两枚 marker 的 fill 分别是 success-primary / label-secondary，且都不描边。
  const doneArrow = css.match(/\[data-flow-arrow="done"\]\s*\{[^}]*\}/)?.[0] ?? ''
  const undoneArrow = css.match(/\[data-flow-arrow="undone"\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(doneArrow, /fill:\s*var\(--dsw-alias-state-success-primary, currentColor\)/)
  assert.match(doneArrow, /stroke:\s*none/)
  assert.match(undoneArrow, /fill:\s*var\(--dsw-alias-label-secondary, currentColor\)/)
  assert.match(undoneArrow, /stroke:\s*none/)
  assert.notEqual(doneArrow, undoneArrow)

  // 画布与图例文案解释两种线型；FlowCanvas 依据 layout.stageLinks 渲染并给 done/undone markerEnd。
  const canvas = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
  assert.match(canvas, /实线箭头表示上一波次全部完成，虚线表示未全部完成/)
  // r80：两段图例文案仍在（title 改为按并集用「；」拼接），并新增「同时」语义段。
  assert.match(canvas, /'实线 = 上一波次全部完成'/)
  assert.match(canvas, /'虚线 = 上一波次未全部完成'/)
  assert.match(canvas, /并排或标「同时」的阶段块 = 同一波次同时进行/)
  assert.match(canvas, /\.join\('；'\)/)
  assert.match(canvas, /data-upstream-done=\{link\.upstreamDone \? 'true' : 'false'\}/)
  assert.match(canvas, /markerEnd=\{`url\(#\$\{markerId\}-\$\{link\.upstreamDone \? 'done' : 'undone'\}\)`\}/)
})

/* ─────────────────── ④ 长空白/长时：不再断轴压缩 ─────────────────── */

test('r71④：无时间轴/刻度/空档导出；任意时间跨度几何逐字段相同', () => {
  for (const symbol of ['FLOW_TICK_SPACING', 'FLOW_TICK_TARGET_MAX', 'FLOW_TICK_TARGET_MIN', 'FLOW_TICK_STEPS_MS', 'FLOW_AXIS_HEIGHT', 'FLOW_AXIS_TOP', 'FLOW_ZONE_GAP', 'FLOW_BACKLOG_WIDTH', 'flowXOfTime']) {
    assert.equal(symbol in viewmodel, false, `viewmodel 仍导出 ${symbol}`)
  }
  for (const symbol of ['flowXOfTime', 'FLOW_TICK_SPACING', 'FLOW_GAP_WIDTH']) {
    assert.ok(!SOURCE.includes(symbol), `viewmodel 源码仍含 ${symbol}`)
  }

  const make = (startOfSecond: number, durationMs: number) =>
    flowOf([
      nodeOf('t1', startOfSecond, { roleId: 'pm', roleName: '产品经理', status: 'done' }),
      nodeOf('t2', startOfSecond + durationMs, {
        duration: { text: 'x', state: 'done', startAt: startOfSecond + durationMs, endAt: startOfSecond + durationMs + durationMs },
      }),
    ])
  const oneMinute = flowLayoutOf(make(at(0, 9), 60_000), 296)
  const thirtyDays = flowLayoutOf(make(at(0, 9), 30 * 24 * 60 * 60 * 1000), 296)
  const halfYear = flowLayoutOf(make(at(0, 9), 180 * 24 * 60 * 60 * 1000), 296)
  // r78：重叠 1 分钟窗 → 同波两角色块无连线；30 天/180 天间隔 → 两波两块一条线（几何与空档大小无关）。
  assert.equal(oneMinute.stages.length, 2)
  assert.equal(oneMinute.stageLinks.length, 0)
  assert.equal(thirtyDays.stages.length, 2)
  assert.equal(thirtyDays.stageLinks.length, 1)
  assert.deepEqual(thirtyDays.stages.map((s) => [s.key, s.y, s.height]), halfYear.stages.map((s) => [s.key, s.y, s.height]))
  assert.deepEqual(geomOf(thirtyDays), geomOf(halfYear))
  assert.notDeepEqual(geomOf(thirtyDays), geomOf(oneMinute))
  // 布局对象没有旧时间轴字段。
  for (const field of ['axis', 'ticks', 'gaps', 'backlog', 'lanes', 'edges']) {
    assert.equal(field in oneMinute, false, `FlowLayout 不应再有 ${field}`)
  }
  // 长任务时长不改变高度。
  const short = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9), { duration: { text: '1 分', state: 'done', startAt: at(0, 9), endAt: at(0, 9) + 60_000 } })]), 296)
  const long = flowLayoutOf(flowOf([nodeOf('t1', at(0, 9), { duration: { text: '12 小时', state: 'done', startAt: at(0, 9), endAt: at(0, 9) + 12 * 3600_000 } })]), 296)
  assert.deepEqual(geomOf(long), geomOf(short))
  assert.equal(long.height, short.height)
})

test('r71④：刻度/空档/未开始区/泳道 钩子与样式在 FlowCanvas 和 flow 样式段中计数为 0', () => {
  const canvas = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
  const css = flowCssBlock()
  for (const hook of ['data-flow-axis', 'data-flow-tick', 'data-flow-gap', 'data-gap-', 'data-flow-backlog', 'data-flow-lane', 'data-flow-zone', 'data-flow-edge-focus']) {
    assert.ok(!canvas.includes(hook), `FlowCanvas 仍含旧钩子 ${hook}`)
    assert.ok(!css.includes(hook), `flow 样式仍含旧钩子 ${hook}`)
  }
  assert.ok(!/data-flow-edge(?!s)/.test(canvas))
  // 画布不再固定 600 高、不再有 absolute+translate3d 的平移视口。
  assert.ok(!/height:\s*600px/.test(css))
  assert.ok(!canvas.includes('translate3d'))
})

test('r71：确定性——同输入两次 deepEqual；r78 布局阶段由时间波次与波内角色首现顺序决定，与状态/边无关', () => {
  const nodes = [
    nodeOf('a', at(3, 9), { roleId: 'qa', roleName: 'QA', status: 'done' }),
    nodeOf('b', at(0, 8), { roleId: 'dev', roleName: '开发' }),
    nodeOf('c', undefined, { roleId: 'qa', roleName: 'QA', status: 'failed' }),
  ]
  const layout = flowLayoutOf(flowOf(nodes), 400)
  assert.deepEqual(flowLayoutOf(flowOf(nodes), 400), layout)
  // r78：b(day0 8:00) → 0:dev；a(day3 9:00) → 1:qa；c 无时间 → 2:qa（同角色跨波重复，不合并）。
  assert.deepEqual(layout.stages.map((s) => s.key), ['0:dev', '1:qa', '2:qa'])
  assert.deepEqual(layout.stages.map((s) => s.nodes.map((c) => c.node.id)), [['b'], ['a'], ['c']])
  assert.deepEqual(layout.nodes.map((c) => c.node.id), ['b', 'a', 'c'])
  // 空计划恒等。
  assert.deepEqual(flowLayoutOf({ nodes: [], edges: [], columns: 0, rows: 0 }, 296), {
    width: 296,
    height: 0,
    nodes: [],
    stages: [],
    stageLinks: [],
  })
})

test('r71：FlowCanvas 图标/状态色语义仍来自唯一来源（statusBadge / flowStageIconOf）', () => {
  const canvas = readFileSync(new URL('../src/client/views/FlowCanvas.tsx', import.meta.url), 'utf8')
  // 状态图标/文案只读 cell（cell 由 statusBadge 派生），组件内不再自造词表。
  assert.match(canvas, /\{cell\.statusIcon\}/)
  assert.match(canvas, /\{cell\.statusText\}/)
  assert.match(canvas, /data-tone=\{cell\.tone\}/)
  // 阶段图标种类由 layout.stage.icon 给出（flowStageIconOf），组件只按 kind 查 path。
  assert.match(canvas, /data-icon=\{stage\.icon\}/)
  assert.match(canvas, /STAGE_ICON_PATHS\[stage\.icon\]/)
  for (const kind of ['doc', 'design', 'code', 'check', 'review', 'generic']) {
    assert.ok(canvas.includes(`${kind}:`), `FlowCanvas 缺少图标路径 ${kind}`)
  }
  for (const status of ['done', 'failed', 'running', 'pending'] as TaskStatus[]) {
    assert.match(statusBadge(status).icon, /\S/)
  }
  // 源码路径存在性（防止测试指向陈旧文件）。
  assert.ok(SOURCE.length > 0)
  assert.ok(ROOT.href.endsWith('/'))
})
