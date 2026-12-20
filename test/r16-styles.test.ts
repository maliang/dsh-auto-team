/**
 * r16 样式契约（T3）：环 80 / 时间轴泳道 / tN / 胶囊 / refs / 内联库。
 *
 * r75 竖向阶段流程取代 r70/r71 的「横向时间轴 + 纵向角色泳道 + 未开始固定区」：
 * 断言已改写为阶段头（stage-*）/ 阶段连接线（stage-link / arrow）/ 任务卡 / 图例（文档流）钩子；
 * 旧 lane / axis / tick / backlog / gap / 任务级 edge 选择器计数必须为 0。
 *
 * 为什么这些断言值得写：本仓没有 react-dom，也没有浏览器跑 CSS，样式层的回归
 * 只能靠「读源码 + 断言关键声明」判死。这里只锁 r16 的设计数字（DESIGN §0.1/§2/§6）
 * 与两条硬纪律：
 *   ① 字号只能走 `font:` 简写（`font-size: var(--dsw-font…)` 是无效声明，静默继承父级字号）；
 *   ② 颜色只能引用宿主 token，不新增 `--dsw-*` 自定义属性（设计系统越权）。
 *
 * 选择器一律用真实 DOM 钩子（组件与 QA 探针共用），不锁组件内部类名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')

/** 去掉注释，避免注释里的数字/选择器把判据判绿。 */
const CSS = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')

interface Rule {
  selectors: string[]
  body: string
}

/** 极简规则扫描：CSS 无嵌套，`selector { body }` 正则已够（@media 内的内层规则同样命中）。 */
const RULES: Rule[] = []
{
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(CSS)) !== null) {
    const selectors = match[1]
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    RULES.push({ selectors, body: match[2] })
  }
}

function ruleOf(selector: string): string {
  const hit = RULES.find((rule) => rule.selectors.includes(selector))
  assert.ok(hit, `styles.ts 缺少选择器：${selector}`)
  return hit.body
}

function has(selector: string): boolean {
  return RULES.some((rule) => rule.selectors.includes(selector))
}

/** 断言某条规则里有该声明（按 `;` 切分后做前缀匹配，容忍空白与值里的空格）。 */
function expectDecl(selector: string, decl: string): void {
  const body = ruleOf(selector)
  const normalized = body
    .split(';')
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter((item) => item.length > 0)
  assert.ok(
    normalized.includes(decl),
    `${selector} 缺少声明「${decl}」；实际为：${normalized.join('; ')}`,
  )
}

/** 断言规则体里有该片段（用于 font 简写这类带多个空格的复合值）。 */
function expectMatch(selector: string, re: RegExp): void {
  const body = ruleOf(selector).replace(/\s+/g, ' ')
  assert.match(body, re, `${selector} 未匹配 ${re}`)
}

test('r16 任务总览：80 + 8 + 208 网格（DESIGN §2.1 = 296 内容宽）', () => {
  expectDecl('[data-task-overview]', 'display: grid')
  expectDecl('[data-task-overview]', 'grid-template-columns: 80px minmax(0, 1fr)')
  expectDecl('[data-task-overview]', 'gap: 8px')
  expectDecl('[data-task-overview]', 'padding: 8px 12px 10px')
  expectDecl('[data-task-overview] [data-overview-ring]', 'width: 80px')
  expectDecl('[data-task-overview] [data-overview-ring]', 'height: 80px')
  expectDecl('[data-task-overview] [data-overview-list]', 'min-width: 0')

  // 列表 meta 行：角色名先让位、token/用时保持不省略（184px 的取舍）
  const meta = '[data-task-overview] [data-task-line="meta"]'
  expectDecl(meta, 'gap: 4px')
  expectDecl(meta, 'overflow: hidden')
  expectMatch('[data-task-overview] [data-task-role]', /text-overflow: ellipsis/)
  expectDecl('[data-task-overview] [data-task-line="meta"] [data-cell="token"]', 'flex: 0 0 auto')
  expectDecl('[data-task-overview] [data-task-line="meta"] [data-cell="duration"]', 'flex: 0 0 auto')
})

test('r16 进度环：80×80、stroke 8、C=213.628 对应的两档字号', () => {
  expectDecl('[data-progress-ring]', 'width: 80px')
  expectDecl('[data-progress-ring]', 'height: 80px')
  expectDecl('[data-progress-ring] [data-ring-track]', 'stroke-width: 8')
  expectDecl('[data-progress-ring] [data-ring-arc]', 'stroke-width: 8')
  expectDecl('[data-progress-ring] [data-ring-arc]', 'stroke: var(--dsw-alias-state-business-primary, currentColor)')
  expectDecl('[data-progress-ring] [data-ring-arc]', 'transition: stroke-dashoffset 240ms ease')
  expectDecl(
    '[data-progress-ring] [data-ring-arc][data-complete="true"]',
    'stroke: var(--dsw-alias-state-success-primary, currentColor)',
  )

  // 长档（999/999，≥6 字）= 13px；短档（99/99、3/9，≤5 字）= 16px；两档都 tabular
  const base = '[data-progress-ring] [data-progress-text]'
  expectMatch(base, /font: var\(--dsw-font-xs-13, 13px\/16px sans-serif\)/)
  expectDecl(base, 'font-weight: 600')
  expectDecl(base, 'font-variant-numeric: tabular-nums')
  expectMatch(
    '[data-progress-ring] [data-progress-text][data-text-tier="short"]',
    /font: var\(--dsw-font-h3-16, 16px\/20px sans-serif\)/,
  )
  expectDecl('[data-progress-ring] [data-progress-text][data-text-tier="short"]', 'font-variant-numeric: tabular-nums')
  expectMatch(
    '[data-progress-ring] [data-progress-text][data-text-tier="long"]',
    /font: var\(--dsw-font-xs-13, 13px\/16px sans-serif\)/,
  )
  expectDecl('[data-progress-ring] [data-progress-text][data-text-tier="long"]', 'font-variant-numeric: tabular-nums')

  // 旧几何必须彻底退场：64px 环、stroke 6、r28 都不许留下
  assert.equal(CSS.includes('stroke-width: 6'), false, '旧环 stroke-width: 6 未清理')
  assert.equal(CSS.includes('rotate(-90 32 32)'), false, '旧 64 环的旋转中心残留')
})

test('r75→r84 阶段头/层头：32 高容器头 + 20 高层头、角色名 13/600 单行省略、×N 圆角计数', () => {
  const head = '[data-region="task-flow"] [data-flow-stage-head]'
  expectDecl(head, 'position: absolute')
  expectDecl(head, 'left: 0')
  expectDecl(head, 'top: 0')
  expectDecl(head, 'z-index: 1')
  expectDecl(head, 'box-sizing: border-box')
  expectDecl(head, 'width: 100%')
  expectDecl(head, 'height: 32px')
  expectDecl(head, 'display: flex')
  expectDecl(head, 'align-items: center')
  expectDecl(head, 'gap: 6px')
  expectDecl(head, 'padding: 0 8px')
  expectDecl(head, 'overflow: hidden')
  expectDecl(head, 'border-bottom: 1px solid var(--dsw-alias-border-l1, currentColor)')
  expectDecl(head, 'border-radius: var(--dsw-radius-sm, 8px) var(--dsw-radius-sm, 8px) 0 0')
  expectDecl(head, 'background: var(--dsw-alias-bg-layer-2, transparent)')

  const count = '[data-region="task-flow"] [data-flow-stage-count]'
  expectDecl(count, 'flex: 0 0 auto')
  expectDecl(count, 'min-width: 26px')
  expectDecl(count, 'height: 18px')
  expectDecl(count, 'padding: 0 6px')
  expectDecl(count, 'display: inline-flex')
  expectDecl(count, 'align-items: center')
  expectDecl(count, 'justify-content: center')
  expectDecl(count, 'white-space: nowrap')
  expectDecl(count, 'border-radius: 999px')
  expectDecl(count, 'background: var(--dsw-alias-bg-base, transparent)')
  expectDecl(count, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(count, /font: var\(--dsw-font-xxs-12, 12px\/18px sans-serif\)/)
  expectDecl(count, 'font-weight: 600')
  expectDecl(count, 'font-variant-numeric: tabular-nums')

  const icon = '[data-region="task-flow"] [data-flow-stage-icon]'
  expectDecl(icon, 'flex: 0 0 auto')
  expectDecl(icon, 'width: 16px')
  expectDecl(icon, 'height: 16px')
  expectDecl(icon, 'color: var(--dsw-alias-label-secondary, inherit)')

  const name = '[data-region="task-flow"] [data-flow-stage-name]'
  expectDecl(name, 'flex: 1 1 auto')
  expectDecl(name, 'min-width: 0')
  expectMatch(name, /text-overflow: ellipsis/)
  expectDecl(name, 'white-space: nowrap')
  expectMatch(name, /font: var\(--dsw-font-xs-13, 13px\/20px sans-serif\)/)
  expectDecl(name, 'font-weight: 600')

  // r84 层头：20 高、label-secondary、11/16 字、绝对定位在层行顶。
  const tierHead = '[data-region="task-flow"] [data-flow-tier-head]'
  expectDecl(tierHead, 'position: absolute')
  expectDecl(tierHead, 'left: 12px')
  expectDecl(tierHead, 'top: 0')
  expectDecl(tierHead, 'z-index: 4')
  expectDecl(tierHead, 'height: 20px')
  expectDecl(tierHead, 'display: inline-flex')
  expectDecl(tierHead, 'white-space: nowrap')
  expectDecl(tierHead, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(tierHead, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)

  const stage = '[data-region="task-flow"] [data-flow-stage]'
  expectDecl(stage, 'position: absolute')
  expectDecl(stage, 'border: 1px solid var(--dsw-alias-border-l2, currentColor)')
  expectDecl(stage, 'background: var(--dsw-alias-bg-layer-1, transparent)')
  // 旧泳道/时间轴/未开始区/旧齐次徽标选择器已随 r84 退场。
  for (const retired of ['data-flow-lane', 'data-flow-axis', 'data-flow-tick', 'data-flow-backlog', 'data-flow-zone', 'data-flow-stage-badge']) {
    assert.equal(CSS.includes(retired), false, `旧选择器 ${retired} 未清理`)
  }
})

test('r75 画布与连接线：画布圆角内滚、阶段连接线 done 实线 / undone 虚线、箭头两色、图例在文档流', () => {
  const canvas = '[data-region="task-flow"] [data-flow-canvas]'
  expectDecl(canvas, 'position: relative')
  expectDecl(canvas, 'isolation: isolate')
  expectDecl(canvas, 'box-sizing: border-box')
  expectDecl(canvas, 'width: 100%')
  // r82：固定最大高视口 + 溢出隐藏，平移由组件 translate3d 承担（不再原生横向滚动）。
  expectDecl(canvas, 'max-height: 480px')
  expectDecl(canvas, 'overflow: hidden')
  expectDecl(canvas, 'touch-action: none')
  expectDecl(canvas, 'user-select: none')
  expectDecl(canvas, '-webkit-user-select: none')
  expectDecl(canvas, 'border: 1px solid var(--dsw-alias-border-l1, currentColor)')
  expectDecl(canvas, 'border-radius: var(--dsw-radius-sm, 8px)')
  expectDecl(canvas, 'background: var(--dsw-alias-bg-base, transparent)')
  expectDecl('[data-region="task-flow"] [data-flow-viewport]', 'position: relative')

  const edges = '[data-region="task-flow"] [data-flow-edges]'
  expectDecl(edges, 'position: absolute')
  expectDecl(edges, 'inset: 0')
  expectDecl(edges, 'z-index: 2')
  expectDecl(edges, 'overflow: visible')
  expectDecl(edges, 'pointer-events: none')

  const link = '[data-region="task-flow"] [data-flow-stage-link]'
  expectDecl(link, 'fill: none')
  expectDecl(link, 'stroke-width: 2')
  expectDecl(link, 'stroke: var(--dsw-alias-label-secondary, currentColor)')
  expectDecl(link, 'stroke-dasharray: 6 4')
  expectDecl(link, 'stroke-linecap: round')
  const linkDone = '[data-region="task-flow"] [data-flow-stage-link][data-upstream-done="true"]'
  expectDecl(linkDone, 'stroke: var(--dsw-alias-state-success-primary, currentColor)')
  expectDecl(linkDone, 'stroke-dasharray: none')
  // 两枚 marker 双色：done success-primary，undone label-secondary；都不描边。
  expectDecl('[data-region="task-flow"] [data-flow-arrow="done"]', 'fill: var(--dsw-alias-state-success-primary, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-arrow="done"]', 'stroke: none')
  expectDecl('[data-region="task-flow"] [data-flow-arrow="undone"]', 'fill: var(--dsw-alias-label-secondary, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-arrow="undone"]', 'stroke: none')

  // 图例：画布下方文档流（不再绝对定位在画布内），两段线型。
  const legend = '[data-region="task-flow"] [data-flow-legend]'
  expectDecl(legend, 'display: flex')
  expectDecl(legend, 'align-items: center')
  expectDecl(legend, 'flex-wrap: wrap')
  expectDecl(legend, 'gap: 6px')
  expectDecl(legend, 'margin: 8px 0 0')
  expectDecl(legend, 'padding: 0')
  expectDecl(legend, 'border: 0')
  expectDecl(legend, 'background: none')
  expectDecl(legend, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(legend, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)
  const legendLine = '[data-region="task-flow"] [data-flow-legend] [data-legend-line]'
  expectDecl(legendLine, 'display: inline-block')
  expectDecl(legendLine, 'width: 14px')
  expectDecl(legendLine, 'height: 0')
  expectDecl(legendLine, 'margin-right: 4px')
  expectDecl(legendLine, 'border-top: 2px solid var(--dsw-alias-label-secondary, currentColor)')
  expectDecl(legendLine, 'vertical-align: middle')
  expectDecl('[data-region="task-flow"] [data-flow-legend] [data-legend-line="solid"]', 'border-top-color: var(--dsw-alias-state-success-primary, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-legend] [data-legend-line="dashed"]', 'border-top-style: dashed')

  // 空态提示
  const empty = '[data-region="task-flow"] [data-flow-empty]'
  expectDecl(empty, 'margin: 0')
  expectDecl(empty, 'padding: 12px')
  expectDecl(empty, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(empty, /font: var\(--dsw-font-xxs-12, 12px\/18px sans-serif\)/)
})

test('r75 任务卡：整卡按钮 flex 列、角色前缀+标题单行省略、meta 行时长+依赖+胶囊+↗', () => {
  const node = '[data-region="task-flow"] [data-flow-node]'
  expectDecl(node, 'position: absolute')
  expectDecl(node, 'z-index: 3')
  expectDecl(node, 'box-sizing: border-box')
  expectDecl(node, 'margin: 0')
  expectDecl(node, 'display: flex')
  expectDecl(node, 'flex-direction: column')
  expectDecl(node, 'justify-content: flex-start')
  expectDecl(node, 'gap: 2px')
  expectDecl(node, 'padding: 8px 10px 8px 14px')
  expectDecl(node, 'overflow: hidden')
  expectDecl(node, 'border: 1px solid var(--dsw-alias-border-l2, currentColor)')
  expectDecl(node, 'border-radius: var(--dsw-radius-sm, 8px)')
  expectDecl(node, 'background: var(--dsw-alias-bg-layer-1, transparent)')
  expectDecl(node, 'color: inherit')
  expectDecl(node, 'text-align: left')
  expectDecl(node, 'cursor: pointer')
  expectDecl(node, 'user-select: none')
  expectMatch('[data-region="task-flow"] [data-flow-node]', /transition: background-color 160ms ease, border-color 160ms ease/)
  // 卡片尺寸由布局内联给出，样式里不再写死 180×64。
  assert.equal(has('[data-region="task-flow"] [data-flow-node-id]'), false, '旧 tN 徽标节点已删除')
  assert.equal(has('[data-region="task-flow"] [data-flow-line="role"]'), false, '旧角色第三行已删除')
  assert.equal(has('[data-region="task-flow"] [data-flow-line="meta"] [data-cell="token"]'), false, 'token 已移出 meta 行')

  const bar = '[data-region="task-flow"] [data-flow-node]::before'
  expectDecl(bar, 'content: ""')
  expectDecl(bar, 'position: absolute')
  expectDecl(bar, 'left: 4px')
  expectDecl(bar, 'top: 8px')
  expectDecl(bar, 'bottom: 8px')
  expectDecl(bar, 'width: 3px')
  expectDecl(bar, 'border-radius: 2px')
  expectDecl(bar, 'background: var(--dsw-alias-label-tertiary, currentColor)')

  // 首行：编号 chip + 角色前缀 + 分隔点 + 标题（同高 20，gap 4）。
  const titleLine = '[data-region="task-flow"] [data-flow-line="title"]'
  expectDecl(titleLine, 'display: flex')
  expectDecl(titleLine, 'align-items: center')
  expectDecl(titleLine, 'gap: 4px')
  expectDecl(titleLine, 'height: 20px')
  expectDecl(titleLine, 'min-width: 0')
  expectDecl(titleLine, 'white-space: nowrap')
  expectMatch(titleLine, /font: var\(--dsw-font-xs-13, 13px\/20px sans-serif\)/)

  const role = '[data-region="task-flow"] [data-flow-node-role]'
  expectDecl(role, 'flex: 0 0 auto')
  expectDecl(role, 'max-width: 32%')

  // r86 编号 chip：16 高、48 上限、4px 圆角、xxxs 字号、bg-layer-2 底与 border-l1 边。
  const code = '[data-region="task-flow"] [data-flow-line="title"] [data-flow-code]'
  expectDecl(code, 'height: 16px')
  expectDecl(code, 'max-width: 48px')
  expectDecl(code, 'padding: 0 4px')
  expectDecl(code, 'border-radius: 4px')
  expectDecl(code, 'background: var(--dsw-alias-bg-layer-2, transparent)')
  expectDecl(code, 'border: 1px solid var(--dsw-alias-border-l1, currentColor)')
  expectDecl(code, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(code, /font: var\(--dsw-font-xxxs-11, 11px\/14px sans-serif\)/)

  // r86 依赖行：在 meta 之前独立一行，↑N 徽标 + 「依赖 …」标签。
  const depsLine = '[data-region="task-flow"] [data-flow-line="deps"]'
  expectDecl(depsLine, 'display: flex')
  expectDecl(depsLine, 'align-items: center')
  expectDecl(depsLine, 'gap: 4px')
  expectDecl(depsLine, 'height: 16px')
  expectMatch(depsLine, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)
  const depsText = '[data-region="task-flow"] [data-flow-line="deps"] [data-flow-deps]'
  expectDecl(depsText, 'min-width: 0')
  expectDecl(depsText, 'overflow: hidden')
  expectDecl(depsText, 'text-overflow: ellipsis')
  expectDecl(depsText, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectDecl(role, 'min-width: 0')
  expectDecl(role, 'overflow: hidden')
  expectDecl(role, 'text-overflow: ellipsis')
  expectDecl(role, 'white-space: nowrap')
  expectDecl(role, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectDecl(role, 'font-weight: 500')

  const sep = '[data-region="task-flow"] [data-flow-line="title"] [data-flow-sep]'
  expectDecl(sep, 'flex: 0 0 auto')
  expectDecl(sep, 'white-space: pre')
  expectDecl(sep, 'color: var(--dsw-alias-label-tertiary, inherit)')

  const title = '[data-region="task-flow"] [data-flow-node-title]'
  expectDecl(title, 'flex: 1 1 0')
  expectDecl(title, 'min-width: 0')
  expectDecl(title, 'overflow: hidden')
  expectDecl(title, 'text-overflow: ellipsis')
  expectDecl(title, 'white-space: nowrap')
  expectDecl(title, 'color: var(--dsw-alias-label-primary, inherit)')
  expectDecl(title, 'font-weight: 500')

  // meta 行：时长 + 状态胶囊 + ↗（不换行，数字等宽；r86 起 ↑N/依赖移到 deps 行）。
  const meta = '[data-region="task-flow"] [data-flow-line="meta"]'
  expectDecl(meta, 'display: flex')
  expectDecl(meta, 'align-items: center')
  expectDecl(meta, 'gap: 6px')
  expectDecl(meta, 'height: 18px')
  expectDecl(meta, 'min-width: 0')
  expectDecl(meta, 'white-space: nowrap')
  expectDecl(meta, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(meta, /font: var\(--dsw-font-xxs-12, 12px\/18px sans-serif\)/)
  expectDecl(meta, 'font-variant-numeric: tabular-nums')
  expectDecl('[data-region="task-flow"] [data-flow-line="meta"] [data-cell="duration"]', 'flex: 0 1 auto')
  expectDecl('[data-region="task-flow"] [data-flow-line="meta"] [data-cell="duration"]', 'min-width: 0')
  expectDecl('[data-region="task-flow"] [data-flow-line="meta"] [data-cell="duration"]', 'text-overflow: ellipsis')

  const dep = '[data-region="task-flow"] [data-flow-dep]'
  expectDecl(dep, 'flex: 0 0 auto')
  expectDecl(dep, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(dep, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)
  expectDecl(dep, 'font-weight: 500')
  expectDecl(dep, 'font-variant-numeric: tabular-nums')

  const jump = '[data-region="task-flow"] [data-flow-node-jump]'
  expectDecl(jump, 'flex: 0 0 auto')
  expectDecl(jump, 'width: 16px')
  expectDecl(jump, 'height: 18px')
  expectDecl(jump, 'line-height: 18px')
  expectDecl(jump, 'text-align: center')
  expectDecl(jump, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectMatch(jump, /font: var\(--dsw-font-xxs-12, 12px\/18px sans-serif\)/)
})

test('r75 层序与状态：阶段头 z1 < 连线 z2 < 节点 z3；hover/active/focus-visible；待完成依赖告警色；↗ 不可跳隐藏', () => {
  expectDecl('[data-region="task-flow"] [data-flow-canvas]', 'isolation: isolate')
  expectDecl('[data-region="task-flow"] [data-flow-stage-head]', 'z-index: 1')
  expectDecl('[data-region="task-flow"] [data-flow-edges]', 'z-index: 2')
  expectDecl('[data-region="task-flow"] [data-flow-edges]', 'overflow: visible')
  expectDecl('[data-region="task-flow"] [data-flow-edges]', 'pointer-events: none')
  expectDecl('[data-region="task-flow"] [data-flow-node]', 'z-index: 3')

  // 卡片左侧 3px 状态条五色（neutral 默认 + 4 tone）。
  const bar = '[data-region="task-flow"] [data-flow-node]::before'
  expectDecl(bar, 'background: var(--dsw-alias-label-tertiary, currentColor)')
  for (const [tone, token] of [
    ['business', '--dsw-alias-state-business-primary'],
    ['success', '--dsw-alias-state-success-primary'],
    ['warn', '--dsw-alias-state-warn-primary'],
    ['danger', '--dsw-alias-state-error-primary'],
  ] as Array<[string, string]>) {
    expectDecl(`[data-region="task-flow"] [data-flow-node][data-tone="${tone}"]::before`, `background: var(${token}, currentColor)`)
  }

  // 交互三态视觉可分。
  expectDecl('[data-region="task-flow"] [data-flow-node]:hover', 'background: var(--dsw-alias-interactive-bg-hover, transparent)')
  expectDecl('[data-region="task-flow"] [data-flow-node]:hover', 'border-color: var(--dsw-alias-border-l3, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-node]:active', 'background: var(--dsw-alias-interactive-bg-active, transparent)')
  expectDecl('[data-region="task-flow"] [data-flow-node]:focus-visible', 'outline: 2px solid var(--dsw-alias-state-business-primary, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-node]:focus-visible', 'outline-offset: 1px')
  expectDecl('[data-region="task-flow"] [data-flow-canvas]:focus-visible', 'outline: 2px solid var(--dsw-alias-state-business-primary, currentColor)')
  expectDecl('[data-region="task-flow"] [data-flow-canvas]:focus-visible', 'outline-offset: -2px')

  // 上游未完成 → 依赖徽标用 warn 色（只在 pending > 0 时）。
  expectDecl(
    '[data-region="task-flow"] [data-flow-dep][data-pending]:not([data-pending="0"])',
    'color: var(--dsw-alias-state-warn-primary, currentColor)',
  )
  // 不可跳转的卡片隐藏 ↗（只 visibility，不腾位抖动）。
  expectDecl(
    '[data-region="task-flow"] [data-flow-node][data-member-jump="unavailable"] [data-flow-node-jump]',
    'visibility: hidden',
  )
  // 旧时间轴/任务级边选择器不再有规则。
  for (const retired of ['[data-flow-edge]', '[data-flow-edge][', '[data-flow-gap]', '[data-flow-lane]', '[data-flow-axis]']) {
    const hit = RULES.some((rule) => rule.selectors.some((sel) => sel.includes(retired)))
    assert.equal(hit, false, `旧选择器 ${retired} 仍被定义`)
  }
})

test('r75 状态胶囊：18 高 / 999 / 图标+文案 / 76 上限 / 5 个 tone 的 10% 底与 40% 边', () => {
  const status = '[data-region="task-flow"] [data-flow-line="meta"] [data-flow-status]'
  expectDecl(status, 'flex: 0 0 auto')
  expectDecl(status, 'margin-left: auto')
  expectDecl(status, 'box-sizing: border-box')
  expectDecl(status, 'height: 18px')
  expectDecl(status, 'max-width: 76px')
  expectDecl(status, 'display: inline-flex')
  expectDecl(status, 'align-items: center')
  expectDecl(status, 'gap: 2px')
  expectDecl(status, 'padding: 0 6px')
  expectDecl(status, 'overflow: hidden')
  expectDecl(status, 'border-radius: 999px')
  expectDecl(status, 'white-space: nowrap')
  expectMatch(status, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)
  expectDecl(status, 'font-weight: 500')
  expectDecl('[data-region="task-flow"] [data-flow-status-icon]', 'flex: 0 0 auto')

  const tones: Array<[string, string]> = [
    ['business', '--dsw-alias-state-business-primary'],
    ['success', '--dsw-alias-state-success-primary'],
    ['warn', '--dsw-alias-state-warn-primary'],
    ['danger', '--dsw-alias-state-error-primary'],
  ]
  for (const [tone, token] of tones) {
    const selector = `[data-region="task-flow"] [data-flow-status][data-tone="${tone}"]`
    expectDecl(selector, `color: var(${token}, currentColor)`)
    expectDecl(
      selector,
      `border-color: color-mix(in srgb, var(${token}, currentColor) 40%, transparent)`,
    )
    expectDecl(
      selector,
      `background: color-mix(in srgb, var(${token}, currentColor) 10%, transparent)`,
    )
  }
  // neutral：文字仍可读（label-secondary），不用 color-mix
  const neutral = '[data-region="task-flow"] [data-flow-status][data-tone="neutral"]'
  expectDecl(neutral, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectDecl(neutral, 'border-color: var(--dsw-alias-border-l1, currentColor)')
  expectDecl(neutral, 'background: var(--dsw-alias-bg-layer-2, transparent)')
})

test('r16 角色卡 refs：tN chip + 6px 状态彩点（5 tone 全靠 currentColor）', () => {
  const line = '[data-role-grid] [data-role-line="refs"]'
  expectDecl(line, 'display: flex')
  expectDecl(line, 'flex-wrap: wrap')
  expectDecl(line, 'gap: 4px')
  expectDecl(line, 'min-height: 18px')
  expectDecl('[data-role-grid] [data-role-task-refs]', 'flex-wrap: wrap')
  expectDecl('[data-role-grid] [data-role-task-refs]', 'gap: 4px')
  expectDecl('[data-role-grid] [data-role-task-refs]', 'min-height: 18px')

  const chip = '[data-role-grid] [data-role-task-ref]'
  expectDecl(chip, 'display: inline-flex')
  expectDecl(chip, 'height: 18px')
  expectDecl(chip, 'padding: 0 4px')
  expectDecl(chip, 'border-radius: 999px')
  expectDecl(chip, 'border: 1px solid var(--dsw-alias-border-l1, currentColor)')
  expectDecl(chip, 'background: var(--dsw-alias-bg-layer-2, transparent)')
  expectDecl(chip, 'max-width: 100%')

  const dot = '[data-role-grid] [data-task-ref-dot]'
  expectDecl(dot, 'width: 6px')
  expectDecl(dot, 'height: 6px')
  expectDecl(dot, 'margin-right: 4px')
  expectDecl(dot, 'border-radius: 50%')
  expectDecl(dot, 'background: currentColor')

  const dotTones: Array<[string, string]> = [
    ['business', '--dsw-alias-state-business-primary'],
    ['success', '--dsw-alias-state-success-primary'],
    ['warn', '--dsw-alias-state-warn-primary'],
    ['danger', '--dsw-alias-state-error-primary'],
    ['neutral', '--dsw-alias-label-tertiary'],
  ]
  for (const [tone, token] of dotTones) {
    expectDecl(
      `[data-role-grid] [data-task-ref-dot][data-tone="${tone}"]`,
      `color: var(${token}, currentColor)`,
    )
  }

  const refId = '[data-role-grid] [data-task-ref-id]'
  expectMatch(refId, /font: 600 11px\/16px var\(--ds-font-family-code, ui-monospace, monospace\)/)
  expectDecl(refId, 'font-variant-numeric: tabular-nums')
  expectMatch(refId, /text-overflow: ellipsis/)
})

test('r16 左栏 glyph 与右栏内联库：32 条 / 28 返回键 / 11-500 提示', () => {
  const glyph = '[data-auto-team-panellist][data-panellist-glyph]'
  expectDecl(glyph, 'display: block')
  expectDecl(glyph, 'opacity: 0.9')
  expectDecl(glyph, 'color: inherit')
  expectDecl(`${glyph}:hover`, 'opacity: 1')
  expectDecl(`${glyph}:active`, 'transform: scale(0.92)')
  expectDecl(
    `${glyph}[data-open-error="true"]`,
    'color: var(--dsw-alias-state-error-primary, currentColor)',
  )

  const inline = '[data-auto-team-panel] [data-panel-library-inline]'
  expectDecl(inline, 'display: flex')
  // basis 0（r9）：auto 会让 basis 等于内容高度，面板溢出时页签条/头部被连带压缩；
  // 语义不变 —— 内联库仍是该分支唯一的 flex-grow 项，照样填满面板。
  expectDecl(inline, 'flex: 1 1 0')
  expectDecl(inline, 'flex-direction: column')
  expectDecl(inline, 'min-height: 0')
  expectDecl(inline, 'overflow: hidden')

  const bar = '[data-auto-team-panel] [data-panel-library-bar]'
  expectDecl(bar, 'height: 32px')
  expectDecl(bar, 'padding: 0 8px')
  expectDecl(bar, 'gap: 8px')
  expectDecl(bar, 'border-bottom: 1px solid var(--dsw-alias-border-l1, currentColor)')
  expectDecl(bar, 'background: var(--dsw-alias-bg-layer-2, transparent)')

  const back = '[data-auto-team-panel] [data-library-inline-back]'
  expectDecl(back, 'height: 28px')
  expectDecl(back, 'border-radius: var(--dsw-radius-xs, 4px)')
  expectDecl(back, 'border: 1px solid var(--dsw-alias-border-l2, currentColor)')
  expectDecl(back, 'cursor: pointer')
  expectMatch(back, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)
  assert.ok(has(`${back}:focus-visible`), '返回键缺 :focus-visible')
  assert.ok(has(`${back}:hover`), '返回键缺 :hover')

  const hint = '[data-auto-team-panel] [data-panel-library-hint]'
  expectDecl(hint, 'color: var(--dsw-alias-label-secondary, inherit)')
  expectDecl(hint, 'font-weight: 500')
  expectDecl(hint, 'white-space: nowrap')
  expectMatch(hint, /text-overflow: ellipsis/)
  expectMatch(hint, /font: var\(--dsw-font-xxxs-11, 11px\/16px sans-serif\)/)

  for (const selector of ['[data-auto-team-panel] [data-panel-library-warn]']) {
    expectDecl(selector, 'width: 6px')
    expectDecl(selector, 'height: 6px')
    expectDecl(selector, 'border-radius: 50%')
    expectDecl(selector, 'background: var(--dsw-alias-state-warn-primary, currentColor)')
  }

  // 内联库主体继续走 LibraryPage 自己的滚动，不产生第二个滚动容器
  expectDecl('[data-auto-team-panel] [data-panel-library-inline] [data-auto-team-library]', 'overflow: hidden')
})

test('r16 全局样式纪律：字号只走 font 简写、不新增设计 token、旧几何不回归', () => {
  // ① font-size: var(--dsw-font…) 是无效声明（该 token 是 font 简写），必须零命中
  assert.equal(
    /font-size:\s*var\(--dsw-font/.test(CSS),
    false,
    '出现 font-size: var(--dsw-font…)：该 token 是 font 简写，必须改用 font:',
  )
  // ② 不新增/覆盖 --dsw-* 自定义属性（只用、不定义）
  assert.equal(
    /(^|[;{\s])--dsw-[a-z0-9-]+\s*:/.test(CSS),
    false,
    '样式表里定义了 --dsw-* 变量：设计 token 只能由宿主提供',
  )
  // ③ 旧 r14 几何退场：76 节点、64 环、56 胶囊、列步进 220 的 node 高度
  assert.equal(/[\s;{]height: 76px/.test(CSS), false, '旧节点 76px 残留')
  assert.equal(CSS.includes('stroke-width: 6'), false, '旧环 stroke 6 残留')
  assert.equal(/\[data-progress-ring\][^}]*width: 64px/.test(CSS), false, '旧环 64px 残留')
  assert.equal(CSS.includes('max-width: 56px'), false, '旧状态文字 max-width 56 残留')
  // ④ 节点三行结构（r71）：角色名同时进泳道头与节点角色行
  assert.equal(has('[data-region="task-flow"] [data-flow-node-role]'), true, '节点内角色名选择器应存在')

  // ⑤ reduced-motion：新增的动效全部有降级
  const reduced = RULES.filter((rule) => rule.body.includes('transition: none'))
  assert.ok(reduced.length > 0, '缺少 prefers-reduced-motion 降级块')
  const reducedAll = reduced.map((rule) => rule.selectors.join(',')).join('\n')
  assert.match(reducedAll, /data-panellist-glyph/)
  assert.match(reducedAll, /data-panel-library-inline/)
  assert.match(reducedAll, /data-ring-arc/)
})

test('r16 样式表语法：花括号配对，且新增钩子只定义一次', () => {
  let depth = 0
  for (const ch of CSS) {
    if (ch === '{') depth += 1
    if (ch === '}') {
      depth -= 1
      assert.ok(depth >= 0, '出现多余的 }')
    }
  }
  assert.equal(depth, 0, '花括号未配对（构建会被静默吞掉一整段规则）')

  // 同一钩子写两处 = 后一处覆盖前一处，两处漂移时测试看不出来；新钩子必须单点定义
  const unique = [
    // r75 阶段流程新钩子：每条只定义一次
    '[data-region="task-flow"] [data-flow-canvas]',
    '[data-region="task-flow"] [data-flow-viewport]',
    '[data-region="task-flow"] [data-flow-edges]',
    '[data-region="task-flow"] [data-flow-stage]',
    '[data-region="task-flow"] [data-flow-stage-head]',
    '[data-region="task-flow"] [data-flow-tier]',
    '[data-region="task-flow"] [data-flow-tier-head]',
    '[data-region="task-flow"] [data-flow-toolbar]',
    '[data-region="task-flow"] [data-flow-pan-hint]',
    '[data-region="task-flow"] [data-flow-reset]',
    '[data-region="task-flow"] [data-flow-stage-icon]',
    '[data-region="task-flow"] [data-flow-stage-name]',
    '[data-region="task-flow"] [data-flow-stage-count]',
    '[data-region="task-flow"] [data-flow-stage-link]',
    '[data-region="task-flow"] [data-flow-node]',
    '[data-region="task-flow"] [data-flow-line="title"]',
    '[data-region="task-flow"] [data-flow-line="meta"]',
    '[data-region="task-flow"] [data-flow-node-role]',
    '[data-region="task-flow"] [data-flow-node-title]',
    '[data-region="task-flow"] [data-flow-node-jump]',
    '[data-region="task-flow"] [data-flow-dep]',
    '[data-region="task-flow"] [data-flow-legend]',
    '[data-region="task-flow"] [data-flow-legend] [data-legend-line]',
    '[data-region="task-flow"] [data-flow-empty]',
    '[data-role-grid] [data-role-task-ref]',
    '[data-role-grid] [data-task-ref-dot]',
    '[data-auto-team-panel] [data-panel-library-bar]',
    '[data-auto-team-panel] [data-panel-library-hint]',
    '[data-auto-team-panellist][data-panellist-glyph]',
    '[data-progress-ring] [data-progress-text][data-text-tier="short"]',
  ]
  for (const selector of unique) {
    // reduced-motion 块允许再列一次（只写 transition/animation: none），不算重复定义
    const count = RULES.filter(
      (rule) => rule.selectors.includes(selector) && !rule.body.includes('transition: none'),
    ).length
    assert.equal(count, 1, `选择器重复定义：${selector}（出现 ${count} 次）`)
  }
})
