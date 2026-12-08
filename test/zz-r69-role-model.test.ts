/**
 * r69 回归：设置页「改内置角色的默认模型保存没有效果、重开设置也丢」。
 *
 * 真机复现（克隆 profile 宿主 + playwright 驱动设置页，2026-12-08）：设置页是 root 作用域座位
 * （`settings.section`），宿主不会给它会话 id，客户端只能发 `sessionId: 'current'`；而
 * `flags` 按真实会话 id 记开关（`session-…` / uuid），永远没有 'current' 这一条。旧
 * `preflightGate` 对「除 toggle 外的所有动作」都要求 `flags[sessionId].enabled === true`，
 * 于是设置页的 **每一次** saveRole / saveSettings 都被判 NOT_ENABLED（HTTP 200 +
 * `data.rejected = {code:'NOT_ENABLED'}`），磁盘一字不改；角色卡又无条件写「已提交」，
 * 用户看到「提交成功」再打开设置却发现改动丢了。
 *
 * 覆盖两条要求：
 *  ① 保存 model-only 的改动必须落盘、快照回读带 model —— 且**未启用**也要能保存（配置是全局的）。
 *  ② 被拒绝时必须给出可读原因，且磁盘一字不改（校验语义不放宽：只填一半照旧报错）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PanelAction, Role } from '../src/shared/types.ts'
import { createBridge, type Bridge } from '../src/host/bridge.ts'
import { BUILTIN_ROLES } from '../src/host/roles/builtin.ts'
import { createRoleRepo } from '../src/host/roles/repo.ts'
import { createSettingsRepo } from '../src/host/settings.ts'
import { RunsStore } from '../src/host/store.ts'
import {
  applySkillMutation,
  feedbackOf,
  restoreConfirmAfter,
  roleSaveOutcome,
} from '../src/client/viewmodel.ts'
import { restoreConfirmView } from '../src/client/ui.ts'

const NOW = 1_700_000_000_000
/** 设置页真实发出的会话 id（见 `src/client/slots.ts#sessionIdArg`：无参座位 → 'current'）。 */
const SETTINGS_SESSION = 'current'
/** 真实会话 id：用户在输入框启用自动团队时记的是这个。 */
const REAL_SESSION = 'session-9d8f6a0d-0000-4000-8000-000000000069'

const MODEL = { provider: 'magpie', model: 'group/deppseekv4.1-flash' }

interface Harness {
  dir: string
  rolesDir: string
  bridge: Bridge
}

function roleOf(id: string, name: string, over: Partial<Role> = {}): Role {
  return { id, name, duty: `${name}的职责`, skillIds: [], builtin: true, updatedAt: NOW, ...over }
}

function setup(): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'auto-team-r69-'))
  const rolesDir = join(dir, 'roles')
  const skillsDir = join(dir, 'skills')
  mkdirSync(skillsDir, { recursive: true })
  const roles = createRoleRepo({ dir: rolesDir, skillsDir, now: () => NOW })
  roles.seed()
  const store = new RunsStore(join(dir, 'runs'))
  const settingsRepo = createSettingsRepo({ file: join(dir, 'settings.json') })
  const bridge = createBridge({
    store,
    roles,
    settingsRepo,
    memoryRoots: { publicDir: join(dir, 'memory-public'), projectDir: join(dir, 'memory-project') },
    dataRoot: join(dir, 'data'),
    dispatch: async (state) => ({ started: [], skipped: [], errors: [] }),
    resume: async () => ({ resumed: 0, skipped: 0, unchanged: false }),
    applyReceipt: (state) => state,
    sendMessage: async () => ({ ok: true }),
    gate: { cwd: dir, artifactsDir: join(dir, 'artifacts') },
    now: () => NOW,
  })
  return { dir, rolesDir, bridge }
}

/** 直接读盘上的角色文件（不经过 repo 的读取缓存）：证据必须是「真的落了盘」。 */
function onDisk(rolesDir: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(rolesDir, `${id}.json`), 'utf8')) as Record<string, unknown>
}

test('r69 ①：未启用的设置页也能保存 model-only 改动，落盘 + 快照回读带 model', async () => {
  const { rolesDir, bridge } = setup()
  // 前置：设置页那条会话从未被 toggle 过（真机上 'current' 永远不在 flags 里）。
  assert.equal(bridge.enabled(SETTINGS_SESSION), false)

  const before = onDisk(rolesDir, 'architect')
  assert.equal(before.model, undefined, '内置角色出厂无模型')

  const action: PanelAction = {
    type: 'saveRole',
    // 只改模型，其余字段逐字沿用出厂定义（真机上卡片的操作就是这样：用户只挑了模型）。
    role: roleOf('architect', '架构师', { model: MODEL }),
  }
  const result = await bridge.act(SETTINGS_SESSION, action)

  assert.equal(result.rejected, undefined, `未启用时的配置保存不得被拒：${JSON.stringify(result.rejected)}`)
  assert.match(result.notices?.join('·') ?? '', /已保存角色 架构师（architect）/)

  // ① 真的落盘了
  assert.deepEqual(onDisk(rolesDir, 'architect').model, MODEL)
  // ② 快照回读带 model（面板/设置页重新打开看到的就是它）
  const snapshot = bridge.snapshot(SETTINGS_SESSION)
  const inSnapshot = snapshot.roles.find((role) => role.id === 'architect')
  assert.deepEqual(inSnapshot?.model, MODEL, '快照必须回读刚保存的模型')
  // ③ 新建 repo（等价于重启进程）再读也还在
  const reopened = createRoleRepo({ dir: rolesDir, skillsDir: join(rolesDir, '..', 'skills'), now: () => NOW })
  assert.deepEqual(reopened.get('architect')?.model, MODEL, '重启后仍然生效')
  // ④ 出厂定义没有被污染（保存只写这一个角色）
  assert.equal(BUILTIN_ROLES.find((role) => role.id === 'architect')?.model, undefined)
})

test('r69 ②：未启用时其余全局配置写入同样放行（saveSettings / restoreDefaultRoles 对照）', async () => {
  const { bridge } = setup()
  assert.equal(bridge.enabled(SETTINGS_SESSION), false)

  const saved = await bridge.act(SETTINGS_SESSION, {
    type: 'saveSettings',
    settings: { concurrencyLimit: 6, memoryBudget: 2500, stallMs: 45000, maxAttempts: 5, gateTimeoutMs: 180000 },
  })
  assert.equal(saved.rejected, undefined, '设置页保存设置不得被 NOT_ENABLED 拦掉（同一 root 座位同一会话 id）')
  assert.equal(bridge.snapshot(SETTINGS_SESSION).settings?.concurrencyLimit, 6)

  const restored = await bridge.act(SETTINGS_SESSION, { type: 'restoreDefaultRoles' })
  assert.equal(restored.rejected, undefined, '一键恢复出厂同样是全局配置动作')
})

test('r69 ③：未启用时推进类动作仍被 NOT_ENABLED 拦住（闸门不能被放宽过头）', async () => {
  const { bridge } = setup()
  for (const action of [{ type: 'dispatch' }, { type: 'resume' }, { type: 'cancel' }] as PanelAction[]) {
    const result = await bridge.act(SETTINGS_SESSION, action)
    assert.equal(result.rejected?.code, 'NOT_ENABLED', `${action.type} 属于推进类动作，未启用时必须拒绝`)
  }
  // 记忆写入按会话解析项目根，仍归闸门管（r69 只放行全局配置）。
  const memory = await bridge.act(SETTINGS_SESSION, { type: 'saveMemory', track: 'public', name: 'conv', body: '- a' })
  assert.equal(memory.rejected?.code, 'NOT_ENABLED')
})

test('r69 ④：被拒时给出可读原因且磁盘一字不改（校验语义不放宽）', async () => {
  const { rolesDir, bridge } = setup()
  const before = readFileSync(join(rolesDir, 'architect.json'), 'utf8')

  // 用户只用「手动填写」填了一半：provider 有值、model 空 → 必须报错，不许静默回退会话默认。
  const half = await bridge.act(SETTINGS_SESSION, {
    type: 'saveRole',
    role: roleOf('architect', '架构师', { model: { provider: 'magpie', model: '' } }),
  })
  assert.equal(half.rejected?.code, 'BAD_REQUEST')
  assert.match(half.rejected?.message ?? '', /模型指定不完整/, '拒绝原因必须是人能读懂的一句话')
  assert.equal(readFileSync(join(rolesDir, 'architect.json'), 'utf8'), before, '被拒时磁盘必须一字不改')

  // 含空白的 model id 同样被拒（宿主路由解析不了）。
  const spaced = await bridge.act(SETTINGS_SESSION, {
    type: 'saveRole',
    role: roleOf('architect', '架构师', { model: { provider: 'magpie', model: 'group deppseek' } }),
  })
  assert.equal(spaced.rejected?.code, 'BAD_REQUEST')
  assert.match(spaced.rejected?.message ?? '', /不能包含空白字符/)
  assert.equal(readFileSync(join(rolesDir, 'architect.json'), 'utf8'), before)
})

test('r69 ⑤：界面拿到的结果里有可读原因（roleSaveOutcome：成功/拒绝/传输失败三种）', () => {
  // 成功：宿主 notices 原样变成卡片上的「已保存…」
  const ok = roleSaveOutcome(feedbackOf({ data: { snapshot: {}, notices: ['已保存角色 架构师（architect）'] } }))
  assert.deepEqual(ok, { ok: true, message: '已保存角色 架构师（architect）' })

  // 拒绝：原因逐字来自宿主（旧实现卡片里永远显示「已提交」，这就是用户看到「保存成功」的原因）
  const rejected = roleSaveOutcome(
    feedbackOf({
      data: {
        snapshot: {},
        notices: [],
        rejected: { code: 'NOT_ENABLED', message: '自动团队未启用：请先在输入框内的「自动团队」选项处启用' },
      },
    }),
  )
  assert.equal(rejected.ok, false)
  assert.equal(rejected.message, '自动团队未启用：请先在输入框内的「自动团队」选项处启用')

  // 传输失败：message 来自 error，空则回一句能读懂的话
  const transport = roleSaveOutcome(feedbackOf({ error: 'HTTP 404 not found' }))
  assert.deepEqual(transport, { ok: false, message: 'HTTP 404 not found' })
  const silent = roleSaveOutcome(feedbackOf({ data: { snapshot: {}, rejected: { code: 'BAD_REQUEST' } } }))
  assert.equal(silent.ok, false)
  assert.equal(silent.message, 'BAD_REQUEST')
})

test('r69 ⑥：真实会话（已启用）上的保存与非设置页入口行为不变', async () => {
  const { bridge, rolesDir } = setup()
  await bridge.act(REAL_SESSION, { type: 'toggle', enabled: true })
  const result = await bridge.act(REAL_SESSION, {
    type: 'saveRole',
    role: roleOf('architect', '架构师', { model: MODEL }),
  })
  assert.equal(result.rejected, undefined)
  assert.deepEqual(onDisk(rolesDir, 'architect').model, MODEL)
  // 开关状态不受这次保存影响
  assert.equal(bridge.enabled(REAL_SESSION), true)
})

test('r69 ⑦：客户端把保存结果当回事（旧行为「无条件已提交」必须不再出现）', () => {
  // 结构化守卫：纯逻辑单测测不到 JSX 组件，但这两处正是真机症状的直接来源，
  // 因此直接断言源码契约 —— 删掉任意一处，用例必须红。
  const editor = readFileSync(new URL('../src/client/RoleEditor.tsx', import.meta.url), 'utf8')
  const settings = readFileSync(new URL('../src/client/SettingsPage.tsx', import.meta.url), 'utf8')
  assert.match(editor, /await runSave\(id, \(\) => props\.onSave\(normalized\)/, '角色保存必须经过 runSave 收口')
  assert.doesNotMatch(editor, /props\.onSave\(normalized\)\s*\n\s*setHint\(`已提交/, '不得回到「无条件已提交」')
  assert.doesNotMatch(editor, /setNotice\(`已提交/, '技能变更不得乐观报成功')
  assert.match(settings, /\.then\(roleSaveOutcome\)/, '设置页必须把宿主结果交回角色卡')
  assert.match(editor, /data-role-error/, '角色卡必须有可读的错误位')
})

test('r69 ⑧：技能变更被拒时本地技能库原地不动（成功门），成功才应用一次', async () => {
  // 真实场景的三种失败：宿主 rejected、传输失败、Promise reject —— 一律不许动本地列表。
  const library = [{ id: 'ui-ux-design', title: '交互与视觉设计' }]
  const snapshotOf = (list: Array<{ id: string; title: string }>) => JSON.stringify(list)

  for (const send of [
    async () => ({ ok: false, message: '自动团队未启用：请先在输入框内的「自动团队」选项处启用' }) as const,
    async () => ({ ok: false, message: 'HTTP 404 not found' }) as const,
    async () => {
      throw new Error('路由未注册')
    },
  ]) {
    let applied = 0
    const before = snapshotOf(library)
    const outcome = await applySkillMutation(send, () => {
      applied += 1
      library.push({ id: 'mutated', title: '不该出现' })
    })
    assert.equal(outcome.ok, false)
    assert.equal(applied, 0, '宿主没点头时本地列表不得被应用（旧实现是先 setLibrary 再发请求）')
    assert.equal(snapshotOf(library), before, '技能库数据必须原样')
  }

  // 成功路径：恰好应用一次
  let applied = 0
  const ok = await applySkillMutation(async () => ({ ok: true, message: '已保存技能「x」' }), () => {
    applied += 1
    library.push({ id: 'new', title: '新技能' })
  })
  assert.equal(ok.ok, true)
  assert.equal(applied, 1)
  assert.equal(library.length, 2)
  assert.equal(library[1]?.id, 'new')
})

test('r69 ⑨：技能库四个写入口的 setLibrary 只能在 runSkillSave 的成功回调里（源码契约守卫）', () => {
  const source = readFileSync(new URL('../src/client/RoleEditor.tsx', import.meta.url), 'utf8')
  const bodyOf = (name: string): string => {
    const start = source.indexOf(`function ${name}(`)
    assert.ok(start >= 0, `找不到 ${name}，组件结构变了就更新这条守卫`)
    // 同级语句（两空格缩进）开始即视为函数体结束：`\n  function/async function/const/return`
    const candidates = ['\n  function ', '\n  async function ', '\n  const ', '\n  return (']
      .map((marker) => source.indexOf(marker, start + 1))
      .filter((index) => index > start)
    const end = candidates.length === 0 ? source.length : Math.min(...candidates)
    return source.slice(start, end)
  }

  for (const [name, callSites] of [
    ['submitSkill', 1],
    ['removeSkill', 1],
    ['restoreSkill', 1],
    ['importSystemSkills', 1],
  ] as const) {
    const body = bodyOf(name)
    const gate = body.indexOf('runSkillSave(')
    assert.ok(gate >= 0, `${name} 必须经由 runSkillSave`)
    const setLibraryIndexes = [...body.matchAll(/setLibrary\(/g)].map((match) => match.index ?? -1)
    assert.equal(setLibraryIndexes.length, callSites, `${name} 的 setLibrary 次数与预期不符`)
    for (const index of setLibraryIndexes) {
      assert.ok(
        index > gate,
        `${name} 里 setLibrary 出现在 runSkillSave 之前 —— 这是「先乐观改列表再发请求」的旧行为`,
      )
    }
  }
  // 技能库自身从快照同步（不是乐观更新）允许存在，且必须不在任何 runSkillSave 之前被当成写操作。
  assert.match(source, /setNotice\(done\)/, '成功提示只能在 success 分支里出现')
  // 模型选择器不得在 pick 之前改 draft：pick 只上抛 onChange 一次（由卡片 patch 到草稿）。
  const picker = readFileSync(new URL('../src/client/ModelPicker.tsx', import.meta.url), 'utf8')
  const pickBody = picker.slice(picker.indexOf('function pick('), picker.indexOf('function patchManual('))
  assert.equal((pickBody.match(/props\.onChange\(/g) ?? []).length, 1, 'pick 只能触发一次 onChange')
  assert.doesNotMatch(pickBody, /set[A-Z]/, 'pick 不许先改本地状态再上交（同类的乐观显示）')
})

test('r69 ⑩：恢复默认只在宿主确认后关对话框，失败留在原地并带原因（可运行行为断言）', () => {
  // 成功：关窗，提示优先用宿主 notices
  const ok = restoreConfirmAfter({ ok: true, message: '已恢复 11 个内置角色' }, '已把内置角色与内置技能恢复为出厂定义')
  assert.deepEqual(ok, { close: true, message: '已恢复 11 个内置角色' })
  // 成功但没有 notices：退回调用方给的那句话，不许空着
  const quiet = restoreConfirmAfter({ ok: true }, '已把内置角色与内置技能恢复为出厂定义')
  assert.equal(quiet.close, true)
  assert.equal(quiet.message, '已把内置角色与内置技能恢复为出厂定义')
  // 失败：**不关窗**，原因可读；宿主没给原因也不许静默
  const rejected = restoreConfirmAfter({ ok: false, message: '自动团队未启用：请先在输入框内的「自动团队」选项处启用' }, 'x')
  assert.equal(rejected.close, false)
  assert.match(rejected.message, /未启用/)
  const silent = restoreConfirmAfter({ ok: false }, 'x')
  assert.equal(silent.close, false)
  assert.match(silent.message, /恢复未生效/)
})

test('r69 ⑪：恢复默认必须「先确认再发」且只发一次，取消与在飞不得发请求（源码契约守卫）', () => {
  const source = readFileSync(new URL('../src/client/RoleEditor.tsx', import.meta.url), 'utf8')
  // 唯一发请求处：confirmRestoreNow 里的 props.onRestoreDefaults()
  const calls = [...source.matchAll(/props\.onRestoreDefaults\(/g)].map((match) => match.index ?? -1)
  assert.equal(calls.length, 1, '恢复默认的请求只能有一个发出点（多一处就意味着某条路径能绕过确认）')
  const handlerStart = source.indexOf('async function confirmRestoreNow(')
  assert.ok(handlerStart >= 0, 'confirmRestoreNow 不见了：确认流程被改坏就更新这条守卫')
  const handlerEnd = source.indexOf('\n  function ', handlerStart + 1)
  assert.ok(calls[0]! > handlerStart && calls[0]! < (handlerEnd > 0 ? handlerEnd : source.length), '请求必须在确认收口函数里发')

  // 触发按钮只开对话框，不许顺手发请求
  const trigger = source.slice(source.indexOf('data-roles-restore\n'), source.indexOf('data-roles-restore\n') + 400)
  assert.match(trigger, /setConfirmRestore\(true\)/)
  assert.doesNotMatch(trigger, /onRestoreDefaults/, '「一键恢复默认角色」按钮不得直接发请求')

  // 取消按钮不发请求；确认按钮经由收口函数；在飞禁用
  const okButton = source.slice(source.indexOf('data-roles-restore-ok'), source.indexOf('data-roles-restore-ok') + 400)
  assert.match(okButton, /onClick=\{\(\) => void confirmRestoreNow\(\)\}/)
  assert.match(okButton, /disabled=\{busy \|\| restoreBusy\}/, '在飞期间确认按钮必须禁用（防连点重复恢复）')
  const cancelButton = source.slice(source.indexOf('data-roles-restore-cancel'), source.indexOf('data-roles-restore-cancel') + 200)
  assert.doesNotMatch(cancelButton, /onRestoreDefaults/)
  assert.match(source, /data-restore-error role="alert"/, '失败原因要有可读位置')

  // 失败时不许关窗：收口函数里 setConfirmRestore(false) 只能出现在成功分支
  const handlerBody = source.slice(handlerStart, handlerEnd > 0 ? handlerEnd : source.length)
  assert.match(handlerBody, /if \(next\.close\) \{[\s\S]{0,120}setConfirmRestore\(false\)/, '成功分支才关窗（失败必须留在原地）')
  assert.doesNotMatch(handlerBody.replace(/if \(next\.close\) \{[\s\S]*?\n    \}/, ''), /setConfirmRestore\(false\)/,
    '成功分支之外不许关窗')
})

test('r69 ⑫：删除角色同样有二次确认（现状守卫），恢复默认文案写明模型会被清除', () => {
  const source = readFileSync(new URL('../src/client/RoleEditor.tsx', import.meta.url), 'utf8')
  // 删除：先点「删除」只置 pendingDelete，确认后才 props.onDelete
  assert.match(source, /data-role-delete[\s\S]{0,300}setPendingDelete\(confirming \? undefined : role\.id\)/)
  assert.equal([...source.matchAll(/props\.onDelete\(/g)].length, 1, '删除请求只能由「确认」发出')
  const okDelete = source.slice(source.indexOf('data-role-delete-ok'), source.indexOf('data-role-delete-ok') + 400)
  assert.match(okDelete, /setPendingDelete\(undefined\)[\s\S]*props\.onDelete\(role\.id\)/)

  const view = restoreConfirmView({
    builtinRoles: 11,
    customRoles: 2,
    userSkills: 3,
    builtinSkills: 12,
  })
  const text = view.lines.join(' ')
  assert.match(text, /已设置的默认模型会一并清除/, '必须明说默认模型会被清除（这次报障的场景）')
  assert.match(text, /跟随会话默认/, '必须说明恢复后模型回到「跟随会话默认」')
  assert.match(text, /2 个自建角色、3 条/, '自建内容不受影响的承诺仍在')
})
