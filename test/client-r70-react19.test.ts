/**
 * r70：client 半对 DSH 0.3.0-rc.2 客户端面的兼容回归（React 19.3 + slot 标准 props / DOM 结构）。
 *
 * 为什么需要这个文件（依据 01-upgrade-audit.md §3.1/§3.2/§3.3）：
 *  1. 宿主浏览器模块表现在只保证 React 19；`react` 由宿主的 `require` 提供，
 *     产物绝不能再 require `react/jsx-runtime` / `react-dom`（`tsconfig` 的 classic `jsx:"react"`
 *     与 `tsdown.config.ts` 的 `external:['react']` 是这条契约的两个 owner）。
 *  2. `@types/react` 19 把 `useRef<T>(null)` 的返回类型改成 `RefObject<T | null>`；
 *     `RefObject<T>` 现在只表示 `current: T` 不可空。两个对外暴露 ref 的 hook 必须带 `| null`，
 *     否则 `ref.current` 的「可空」契约在类型层丢失。
 *  3. 0.2.3-alpha.2 起 slot 组件新增 `useTheme` / `useMediaQuery` / `useMobile` /
 *     `useDocumentPortal` / `useDocumentViewport` 标准 props，且插件不再注入私有主题源。
 *     本插件刻意**不消费**这些新 props（不注入 `theme` / `uiResponsive` 服务），
 *     所以它们出现不会改变组件收到的字段；这里钉死「不自造主题源 / 不读媒体查询」。
 *  4. `list` slot 的每个贡献多了一层 `[data-slot-item]` 行根（`display: contents`），
 *     `hoc` 层多了一层 `[data-slot-children]`。本插件的 CSS 与 DOM 查询只允许命中
 *     插件自有 `data-*` 属性；`data-slot*` 出现一次就说明直子/兄弟选择器又依赖宿主 DOM 了。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function read(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8')
}

interface PackageShape {
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

interface TsconfigShape {
  compilerOptions?: { jsx?: string; jsxImportSource?: string }
}

/** 去注释后的代码（避免注释里提到 hook/API 名就把判据判绿）。字符串原样保留。 */
function stripComments(source: string): string {
  let out = ''
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code'
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    const next = source[index + 1]
    if (state === 'code') {
      if (char === '/' && next === '/') { state = 'line'; index += 1; continue }
      if (char === '/' && next === '*') { state = 'block'; index += 1; continue }
      if (char === "'") { state = 'single'; out += char; continue }
      if (char === '"') { state = 'double'; out += char; continue }
      if (char === '`') { state = 'template'; out += char; continue }
      out += char
      continue
    }
    if (state === 'line') {
      if (char === '\n') { state = 'code'; out += char }
      continue
    }
    if (state === 'block') {
      if (char === '*' && next === '/') { state = 'code'; index += 1 }
      continue
    }
    if (state === 'single') {
      out += char
      if (char === '\\') { out += next ?? ''; index += 1; continue }
      if (char === "'") state = 'code'
      continue
    }
    if (state === 'double') {
      out += char
      if (char === '\\') { out += next ?? ''; index += 1; continue }
      if (char === '"') state = 'code'
      continue
    }
    out += char
    if (char === '\\') { out += next ?? ''; index += 1; continue }
    if (char === '`') state = 'code'
  }
  return out
}

/** src/client 下全部源码（.ts/.tsx），按路径排序保证断言稳定。 */
function clientSourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(name)) out.push(relative(ROOT, full))
    }
  }
  walk(join(ROOT, 'src/client'))
  return out.sort()
}

const SOURCES = clientSourceFiles().map((rel) => ({ rel, code: stripComments(read(rel)) }))

test('r70 React 19：外部 ref hook 的 RefObject 必须含 null（@types/react 19 语义）', () => {
  const skillDialogs = read('src/client/SkillDialogs.tsx')
  const rows = read('src/client/tabs/rows.ts')
  assert.match(
    skillDialogs,
    /panelRef: React\.RefObject<HTMLDivElement \| null>/,
    'useModalShell 的 panelRef 必须声明为 React.RefObject<HTMLDivElement | null>',
  )
  assert.match(
    rows,
    /ref: React\.RefObject<HTMLDivElement \| null>/,
    'useTabScroll 的 ref 必须声明为 React.RefObject<HTMLDivElement | null>',
  )
  // 反向：源码里不允许再出现「不含 null」的 DOM RefObject（那会把 current 说成永不为空）。
  for (const { rel, code } of SOURCES) {
    const bare = code.match(/RefObject<[^>|]+>/g) ?? []
    assert.deepEqual(
      bare,
      [],
      `${rel} 仍有不含 | null 的 RefObject：${bare.join(', ')}`,
    )
  }
})

test('r70 React 19：tsconfig 保持 classic jsx=react，产物以 react 为唯一运行时 require', () => {
  const tsconfig = JSON.parse(read('tsconfig.json')) as TsconfigShape
  assert.equal(tsconfig.compilerOptions?.jsx, 'react', 'jsx 必须是 classic "react"（宿主只保证解析 react）')
  assert.equal(tsconfig.compilerOptions?.jsxImportSource, undefined, '不得引入 jsxImportSource')

  const tsdown = read('tsdown.config.ts')
  const external = tsdown.match(/external:\s*\[([^\]]*)\]/)
  assert.ok(external, 'tsdown.config.ts 必须显式声明 external')
  const externals = [...external[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()
  assert.deepEqual(externals, ['react'], 'client 产物只 external react')

  const bundle = read('lib/client.js')
  assert.match(bundle, /typeof window !== "undefined" && window\.__ModuleLoader__/, '缺失 __ModuleLoader__ 守卫')
  assert.match(bundle, /id:\s*"dsh-auto-team"/, 'ModuleLoader id 必须仍是包根名')
  const requires = [...bundle.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((m) => m[2])
  assert.deepEqual([...new Set(requires)], ['react'], 'lib/client.js 的 require 只能有 react（由宿主提供）')
  // 产物里保留了源码注释（会提到 react-dom / jsx-runtime 字样），所以只查代码级引用。
  assert.ok(!bundle.includes('react/jsx-runtime'), 'lib/client.js 不得引用 jsx-runtime')
  assert.ok(!/\brequire\(\s*['"]react-dom(?:\/[^'"]*)?['"]\s*\)/.test(bundle), 'lib/client.js 不得 require react-dom')
  assert.ok(!/\bimport\s+[^;]*['"]react-dom(?:\/[^'"]*)?['"]/.test(bundle), 'lib/client.js 不得 import react-dom')
})

test('r70 React 19：peer/dev 类型声明与安装版本都已在 19.3 线上', () => {
  const pkg = JSON.parse(read('package.json')) as PackageShape
  assert.match(pkg.peerDependencies?.react ?? '', /^\^19\.3\./, 'peerDependencies.react 应为 ^19.3.x')
  assert.match(pkg.devDependencies?.react ?? '', /^\^19\.3\./, 'devDependencies.react 应为 ^19.3.x')
  assert.match(pkg.devDependencies?.['@types/react'] ?? '', /^~?19\.3\./, 'devDependencies.@types/react 应为 ~19.3.x')
  const installed = 'node_modules/@types/react/package.json'
  if (existsSync(join(ROOT, installed))) {
    const version = (JSON.parse(read(installed)) as { version?: string }).version ?? ''
    assert.match(version, /^19\.3\./, `本地安装的 @types/react 是 ${version}，应为 19.3.x`)
  }
})

test('r70 React 19：client 源码不含已移除 API，也不使用无参 useRef<T>()', () => {
  const forbidden: Array<[RegExp, string]> = [
    [/\bReactDOM\b/, 'ReactDOM'],
    [/\.findDOMNode\b/, 'findDOMNode'],
    [/\bunmountComponentAtNode\b/, 'unmountComponentAtNode'],
    [/\bdefaultProps\b/, 'defaultProps'],
    [/\bpropTypes\b/, 'propTypes'],
    [/\bJSX\.Element\b/, 'JSX.Element（全局 JSX 命名空间已移除）'],
    [/\bcreateFactory\b/, 'createFactory'],
    [/react-dom\/test-utils/, 'react-dom/test-utils'],
    [/useRef\s*<[^>]*>\s*\(\s*\)/, '无参 useRef<T>()'],
  ]
  for (const { rel, code } of SOURCES) {
    for (const [pattern, label] of forbidden) {
      assert.ok(!pattern.test(code), `${rel} 出现 React 19 已移除用法：${label}`)
    }
  }
})

test('r70 标准 props：不消费主题/响应式/文档 hook，也不自造私有主题源', () => {
  const hooks = [
    'useTheme', 'useResponsive', 'useMediaQuery', 'useMobile',
    'useDocumentPortal', 'useDocumentViewport', 'uiResponsive',
    'sessionActivities', 'sessionPanelActivities',
  ]
  for (const { rel, code } of SOURCES) {
    for (const hook of hooks) {
      assert.ok(!new RegExp(`\\b${hook}\\b`).test(code), `${rel} 引用了 ${hook}：新标准 props 需明确评估并同步 client inject`)
    }
    assert.ok(!/\bisMobileDevice\b/.test(code), `${rel} 自行探测设备类型`)
    // 只允许无障碍用的 prefers-reduced-motion（RunDrawer 退出动画），不允许响应式断点探测。
    const queries = [...code.matchAll(/matchMedia\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])
    for (const query of queries) {
      assert.equal(query, '(prefers-reduced-motion: reduce)', `${rel} 出现响应式/设备媒体查询：${query}`)
    }
    // 视口尺寸只允许用于浮层定位（ModelPicker 按可用宽度收窄弹层），不允许作为响应式布局源。
    const viewportReads = code.match(/window\.(?:innerWidth|innerHeight|orientation)\b/g) ?? []
    if (viewportReads.length > 0) {
      assert.equal(rel, 'src/client/ModelPicker.tsx', `${rel} 读取视口尺寸做响应式判断`)
    }
  }
  const slots = stripComments(read('src/client/slots.ts'))
  assert.ok(!/hooks\s*[:?]/.test(slots), 'slots.ts 不得再向宿主注入 hooks 源（主题/响应式源已由宿主标准 props 提供）')
  assert.ok(!/\btheme\s*:/.test(slots), 'slots.ts 不得出现私有 theme 注入字段')
  const entry = stripComments(read('src/client/index.ts'))
  assert.match(entry, /export const inject = \['slots'\]/, 'client entry 只 inject slots（不新增 uiResponsive/theme 声明）')
})

test('r70 DOM 结构：选择器与空态判断只作用在插件自有 data-* 上，不依赖 list-item/hoc 出口', () => {
  for (const { rel, code } of SOURCES) {
    assert.ok(!/data-slot(?![\w-])|data-slot-item|data-slot-children/.test(code), `${rel} 出现 data-slot* 选择器/查询`)
    const parent = code.match(/\.parentElement\b/g) ?? []
    if (parent.length > 0) {
      // 唯一允许的 parentElement 是 ConfirmDialog 检查自己的 fixed 覆盖层。
      assert.equal(rel, 'src/client/views/ConfirmDialog.tsx', `新增了 parentElement 遍历：${rel}`)
      assert.equal(parent.length, 1, 'ConfirmDialog 只允许检查自己的覆盖层一次')
    }
    assert.ok(!/\.firstElementChild\b|\.lastElementChild\b|\.nextElementSibling\b|\.previousElementSibling\b/.test(code),
      `${rel} 依赖了兄弟/首尾子节点（list 行根会插入一层）`)
  }
  // CSS 的 :last-child 只能落在插件自有行属性上（宿主行根可能为空 / 多包一层）。
  const styleLines = read('src/client/styles.ts').split('\n')
  for (const line of styleLines) {
    if (!line.includes(':last-child')) continue
    assert.match(line, /^\[data-[a-z-]+/, `:last-child 规则必须以插件自有 data-* 选择器开头：${line.trim()}`)
  }
})
