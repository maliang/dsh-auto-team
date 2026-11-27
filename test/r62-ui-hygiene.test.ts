/**
 * UI 规格守卫（本轮清理后固化）：
 *
 *  1. **样式里的每个 `data-*` 钩子都必须有真实 DOM 使用者**。r13 删掉旧「计划/角色/成员」页后，
 *     `styles.ts` 里长期留着 80+ 个没有宿主的钩子（构建全绿、样式永不生效），谁也不知道
 *     哪条规则还活着。这里用「CSS 钩子集合 ⊆ client 源码钩子集合」把它钉成机械判据。
 *  2. 字号 token 是 `font` 简写复合值：出现 `font-size: var(--dsw-font-*)` 必为无效声明。
 *  3. 设置项的 client 真值必须与宿主同源（数字域/缺省值）——见 `test/settings.test.ts`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, acc)
    else if (/\.tsx?$/.test(entry.name) && !path.endsWith('styles.ts')) acc.push(path)
  }
  return acc
}

/** 去掉注释：注释里出现的钩子不算「有使用者」。 */
function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function hooksOf(text: string): Set<string> {
  return new Set([...text.matchAll(/\b(data-[a-z0-9-]+)/g)].map((match) => match[1]))
}

test('styles.ts 里的每个 data-* 钩子都有真实 DOM 使用者（零死规则）', () => {
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  const cssHooks = hooksOf(css)
  const codeHooks = new Set<string>()
  for (const file of walk(join(ROOT, 'src/client'))) {
    for (const hook of hooksOf(codeOnly(readFileSync(file, 'utf8')))) codeHooks.add(hook)
  }
  const dead = [...cssHooks].filter((hook) => !codeHooks.has(hook)).sort()
  assert.deepEqual(dead, [], `styles.ts 有 ${dead.length} 个无 DOM 宿主的钩子（删规则或补渲染）`)
})

test('样式层不写 font-size: var(--dsw-font-*)（复合 token 必须用 font 简写）', () => {
  const css = readFileSync(join(ROOT, 'src/client/styles.ts'), 'utf8')
  assert.equal(/font-size:\s*var\(--dsw-font/.test(css), false)
})
