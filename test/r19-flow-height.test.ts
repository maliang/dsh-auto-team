/**
 * r19 样式契约：右侧面板流转图画布高度 300px → 600px（需求原话「高度增加为当前的两倍」）。
 *
 * r75 起改为竖向阶段流程：画布不再有固定像素高度与平移视口，高度由内容撑开（stage 自上而下堆叠），
 * 视口只保留 `position: relative`（SVG 连接线绝对定位的锚点）与 `isolation: isolate`（层级不外泄）。
 * （见 src/client/views/FlowCanvas.tsx），画布自己多高它就按多高算，没有写死的 300 依赖；
 * 节点 148×56、步进 188/72、字号全部不动——本次只改 `[data-flow-canvas]` 的静态高度。
 *
 * 本仓没有浏览器，样式回归只能「读源码 + 断言关键声明」。这里锁四条不变量：
 *   1) 画布基础规则 height: 600px，且全仓不再出现 `height: 300px`；
 *   2) 只有这一处给画布定高——外层 `[data-region="task-flow"]` 不得再挂 height/max-height，
 *      画布自身的其它命中规则也不得出现 max-height（两处高度互相打架时以谁为准说不清）；
 *   3) `overflow: hidden` 必须保留（r14 把画布改成「固定视口 + 可平移层」，改成 auto 会
 *      出现无意义的滚动条并把平移层移出可视区）；
 *   4) `position: relative` 必须保留（r14 D4：viewport 与「重置视图」是 position:absolute，
 *      画布不是定位上下文时会锚到宿主 pane 上）。
 *
 * 选择器一律用组件真实渲染的 DOM 钩子（FlowCanvas.tsx），不锁内部类名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
const CANVAS_SOURCE = readFileSync(join(ROOT, 'src/client/views/FlowCanvas.tsx'), 'utf8')

/** 去掉注释，避免注释里的数字/选择器把判据判绿。 */
const CSS = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')

interface Rule {
  selectors: string[]
  body: string
}

/** 按顶层逗号切选择器：`:is(a, b) [data-x]` 里的逗号属于函数参数，不能拆开。 */
function splitSelectors(source: string): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const char of source) {
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    if (char === ',' && depth === 0) {
      out.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  out.push(current.trim())
  return out.filter((item) => item.length > 0)
}

/** 极简规则扫描：CSS 无嵌套，`selector { body }` 正则已够（@media/@container 内层规则同样命中）。 */
const RULES: Rule[] = []
{
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(CSS)) !== null) {
    RULES.push({ selectors: splitSelectors(match[1]), body: match[2] })
  }
}

function declsOf(body: string): string[] {
  return body
    .split(';')
    .map((item) => item.replace(/\s+/g, ' ').trim())
    .filter((item) => item.length > 0)
}

/** 精确命中某选择器的全部规则体（同一选择器允许分成多条规则写）。 */
function bodiesOf(selector: string): string[] {
  const hits = RULES.filter((rule) => rule.selectors.includes(selector))
  assert.ok(hits.length > 0, `styles.ts 缺少选择器：${selector}`)
  return hits.map((rule) => rule.body)
}

function declsFor(selector: string): string[] {
  return bodiesOf(selector).flatMap((body) => declsOf(body))
}

/** 所有同时命中「task-flow 区域」与「flow-canvas」的规则（含 :focus-visible 等状态变体）。 */
function canvasRules(): Rule[] {
  return RULES.filter(
    (rule) =>
      rule.selectors.some((selector) => selector.includes('[data-region="task-flow"]')) &&
      rule.selectors.some((selector) => selector.includes('[data-flow-canvas]')),
  )
}

const CANVAS = '[data-region="task-flow"] [data-flow-canvas]'
const REGION = '[data-region="task-flow"]'

test('r19→r75 画布高度由内容撑开：无固定高度声明、无 600/300px', () => {
  const decls = declsFor(CANVAS)
  const heights = canvasRules()
    .flatMap((rule) => declsOf(rule.body))
    .filter((decl) => /^(height|max-height|min-height):/.test(decl))
  // r82：固定最大高视口，只允许 max-height: 480px；不得有固定 height/min-height。
  assert.deepEqual(heights, ['max-height: 480px'], `r82 画布只允许 max-height: 480px：实际为：${heights.join('; ')}`)

  assert.ok(decls.includes('width: 100%'), `画布宽度占满容器；实际为：${decls.join('; ')}`)
  assert.equal(decls.some((decl) => /^height: (300|600)px$/.test(decl)), false, '画布规则不得再出现 height: 300px/600px')

  // 区块横幅注释不得引导后人改回固定高度。
  const banner = /\/\*[^*]*阶段流程画布[\s\S]*?\*\//.exec(SOURCE)
  assert.ok(banner !== null, 'styles.ts 缺少阶段流程画布区块注释')
  assert.equal(banner[0].includes('600px'), false, `阶段流程画布注释不得留固定高度：${banner[0]}`)
})

test('r19→r75 高度只有一处：外层 task-flow 不给画布设固定高度 / max-height', () => {
  const regionDecls = declsFor(REGION)
  assert.equal(
    regionDecls.some((decl) => /^(height|max-height|min-height):/.test(decl)),
    false,
    `外层 ${REGION} 不得设置高度类声明；实际为：${regionDecls.join('; ')}`,
  )

  for (const rule of canvasRules()) {
    const decls = declsOf(rule.body)
    const heightDecls = decls.filter((decl) => /^(height|max-height|min-height):/.test(decl))
    for (const decl of heightDecls) {
      assert.equal(
        decl,
        'max-height: 480px',
        `画布规则只允许 max-height: 480px（r82 固定视口），不得有 height/min-height：${rule.selectors.join(', ')}`,
      )
    }
  }

  // 画布高度不跟视口单位绑定：宿主面板高度不确定，vh 会让取景随窗口抖动。
  const canvasBodies = canvasRules()
    .map((rule) => rule.body)
    .join(';')
  assert.equal(/\b(100vh|100dvh)\b/.test(canvasBodies), false, '画布高度不得使用视口单位')
})

test('r19→r75 视口契约：overflow-x auto + overflow-y hidden + position relative + isolation isolate', () => {
  const decls = declsFor(CANVAS)
  // r82：固定最大高视口 + 溢出隐藏，内容由组件平移（拖拽/键盘/复位）查看。
  assert.ok(decls.includes('max-height: 480px'), `画布必须固定最大高 480px；实际为：${decls.join('; ')}`)
  assert.ok(decls.includes('overflow: hidden'), `画布必须 overflow: hidden（视口裁切，平移查看内容）；实际为：${decls.join('; ')}`)
  assert.equal(decls.includes('overflow-x: auto'), false, 'r82 不再用原生横向滚动承接溢出')
  assert.equal(decls.includes('overflow-y: hidden'), false, 'r82 不再单独声明 overflow-y')
  assert.ok(decls.includes('position: relative'), `画布必须保持 position: relative；实际为：${decls.join('; ')}`)
  assert.ok(decls.includes('isolation: isolate'), `画布必须 isolation: isolate 隔离层级；实际为：${decls.join('; ')}`)

  // 组件侧：r82 必须量视口并平移内容层。
  assert.equal(CANVAS_SOURCE.includes('300'), false, 'FlowCanvas 不得出现写死的 300')
  assert.equal(CANVAS_SOURCE.includes('600'), false, 'FlowCanvas 不得出现写死的 600')
  assert.equal(/clientHeight/.test(CANVAS_SOURCE), true, 'r82 FlowCanvas 必须读 clientHeight 量视口')
  assert.equal(/translate3d/.test(CANVAS_SOURCE), true, 'r82 FlowCanvas 必须有平移视口')
  assert.equal(/scrollTop/.test(CANVAS_SOURCE), false, 'r82 平移不靠 scrollTop')
  // 挂载面唯一：FlowCanvas 渲染 data-flow-canvas 且带 data-flow-stage-count 供宿主/QA 定位。
  assert.match(CANVAS_SOURCE, /data-flow-canvas/)
  assert.ok(CANVAS_SOURCE.includes('data-flow-stage-count'), 'FlowCanvas 应输出 data-flow-stage-count')
  assert.ok(CANVAS_SOURCE.includes('data-flow-viewport'), 'FlowCanvas 应渲染内联宽高的 data-flow-viewport 内容层')
})
