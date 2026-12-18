/**
 * r33 QA 回归（t3）：**点击跳成员会话**。
 *
 * 为什么单独成文件：本文件锁的是 r33 的三条用户可见承诺，每条都要能用
 * 「改回错误实现 → 变红」自证（变异矩阵见
 * docs/teamflow/2026-11-13-r33-jump-to-member/QA-REPORT.md §3）：
 *
 *  ① 判定全分支：有成员可跳（含 taskId 绑定优先）；任务无成员 / 节点无角色 /
 *     retired 绑定已被宿主过滤 / 会话 id 非法或空 → 一律 `available=false` + 人话原因；
 *  ② 三处入口（角色卡 / 任务行 / 流程图节点）只调 `memberJumpOf`，不各写一套判断；
 *  ③ 渲染层：卡片 role=button + Enter/Space，任务行按钮与流程节点是原生 button，
 *     title/aria-label 都来自判定结果；没有成员时 title 含原因（禁止点了没反应）。
 *
 * 断言有效性：每条都对应一处可回退的实现点；「只跑绿了」的恒真断言不放在这里。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MemberView } from '../src/shared/types.ts'
import {
  MEMBER_JUMP_NO_MEMBER_REASON,
  MEMBER_JUMP_NO_MEMBER_ROLE_REASON,
  MEMBER_JUMP_NO_MEMBER_TEXT,
  MEMBER_JUMP_NO_ROLE_REASON,
  MEMBER_JUMP_NOT_READY_TEXT,
  MEMBER_JUMP_REJECTED_TEXT,
  MEMBER_JUMP_SERVICE_MISSING_TEXT,
  memberForRole,
  memberJumpNoticeOf,
  memberJumpOf,
  roleCardJumpOf,
  roleJumpLabelOf,
  taskJumpLabelOf,
} from '../src/client/viewmodel.ts'
import {
  createMemberSessionOpener,
  registerMemberSession,
  requestMemberSession,
  resetMemberSessionOpener,
} from '../src/client/session.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 去掉注释再断言源码钩子（注释里出现关键词不算实现）。 */
function codeOf(rel: string): string {
  const source = readFileSync(join(ROOT, rel), 'utf8')
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const AT = 1_700_000_000_000

function memberOf(overrides: Partial<MemberView> = {}): MemberView {
  return {
    memberId: 'm1',
    name: '开发-1',
    roleId: 'dev',
    taskId: 't1',
    status: 'running',
    lastEventAt: AT,
    modelRoute: '会话默认',
    canResume: true,
    stalled: false,
    stalledForMs: 0,
    stalledSecondsText: '',
    ...overrides,
  }
}

/* ───────────────────────── ① memberJumpOf 全分支 ───────────────────────── */

test('r33 ① 角色有成员：可跳、带 memberId，title/label 由同一判定给出', () => {
  const member = memberOf({ memberId: 'm-dev', name: '开发-1', roleId: 'dev', taskId: 't1' })
  const jump = memberJumpOf(
    { kind: 'role', roleId: 'dev', taskId: 't1' },
    [member],
    { label: roleJumpLabelOf('开发') },
  )
  assert.equal(jump.available, true)
  assert.equal(jump.memberId, 'm-dev', 'memberId 必须与宿主会话 id 同源，直接交给 uiWorkspace')
  assert.equal(jump.member?.memberId, 'm-dev', '成员态 chip 复用同一次查找结果，不再二次检索')
  // t2：运行中成员可跳，但文案必须先说清「正在运行」，否则多成员角色卡看起来还是在猜。
  assert.equal(jump.title, '打开子智能体会话：开发-1 · 正在运行')
  assert.equal(jump.label, '角色：开发，打开子智能体会话：开发-1 · 正在运行', 'base.label 必须与跳转结果合并，不能覆盖')
  assert.match(jump.actionText, /开发-1/)
  assert.match(jump.actionText, /正在运行/)
})

test('r33 ① 任务：明确绑定 taskId 的成员优先于同角色 running 成员', () => {
  const running = memberOf({ memberId: 'm-running', taskId: 't2', lastEventAt: AT + 500 })
  const bound = memberOf({ memberId: 'm-bound', taskId: 't1', status: 'idle', lastEventAt: AT })
  const jump = memberJumpOf(
    { kind: 'task', roleId: 'dev', taskId: 't1' },
    [running, bound],
    { label: taskJumpLabelOf('t1') },
  )
  assert.equal(jump.available, true)
  assert.equal(jump.memberId, 'm-bound', 'taskId 绑定优先：不能按「最近活跃」跳到别的任务的成员')
  // r47（t4）推翻了旧的「回退」语义：给了 taskId 但没有任何成员拥有它 → 不可跳，
  // 绝不回退到同角色其它任务的成员（那会让未派发任务看起来可跳，点开是别人的会话）。
  const unowned = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't9' }, [running, bound])
  assert.equal(unowned.available, false)
  assert.equal(unowned.memberId, undefined)
  assert.equal(unowned.reason, MEMBER_JUMP_NO_MEMBER_REASON)
  // 没有 taskId 时（成员页/旧入口）才允许按 running → 最近活跃挑一个。
  assert.equal(memberForRole([running, bound], 'dev', undefined)?.memberId, 'm-running')
})

test('r33 ① 任务无成员：available=false + 人话原因，title/label 都含原因', () => {
  for (const members of [[], undefined, null]) {
    const jump = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, members, {
      label: taskJumpLabelOf('t1'),
    })
    assert.equal(jump.available, false, '没有成员绝不能伪装成可跳')
    assert.equal(jump.memberId, undefined, '不可跳时不得下发 memberId')
    assert.equal(jump.reason, MEMBER_JUMP_NO_MEMBER_REASON)
    assert.equal(jump.actionText, MEMBER_JUMP_NO_MEMBER_TEXT)
    assert.match(jump.title, new RegExp(MEMBER_JUMP_NO_MEMBER_REASON), '悬停必须说明为什么点不动')
    assert.match(jump.label, new RegExp(MEMBER_JUMP_NO_MEMBER_REASON))
  }
})

test('r33 ① 角色无成员 / 节点没有记录角色：分别给出对应原因，绝不静默', () => {
  const role = memberJumpOf({ kind: 'role', roleId: 'qa' }, [])
  assert.equal(role.available, false)
  assert.equal(role.reason, MEMBER_JUMP_NO_MEMBER_ROLE_REASON)

  const node = memberJumpOf({ kind: 'node', taskId: 't1' }, [memberOf()], { title: '任务 t1' })
  assert.equal(node.available, false)
  assert.equal(node.reason, MEMBER_JUMP_NO_ROLE_REASON)
  assert.match(node.title, new RegExp(`${MEMBER_JUMP_NO_ROLE_REASON}`), '节点原有 title 必须与原因合并')
  assert.match(node.title, /任务 t1/)
})

test('r33 ① 成员已 retired：宿主已把它从 members 过滤掉 → 不可跳且给同一句原因', () => {
  // 宿主投影（src/host/bridge.ts:1212-1217）只保留「已确认停止」的 retired 成员；
  // 完全回收的绑定不会出现在快照 members 里，客户端拿到的就是「没有这个成员」。
  // 注意：同角色还有 running 成员时 memberForRole 会回退到它（r17 起的既有语义，
  // 见 QA-REPORT §2 可接受项），所以这里用「该角色一个成员都没有」构造已回收现场。
  const otherRole = memberOf({ memberId: 'm2', taskId: 't2', roleId: 'qa' })
  const jump = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [otherRole])
  assert.equal(jump.available, false)
  assert.equal(jump.reason, MEMBER_JUMP_NO_MEMBER_REASON)
  assert.equal(jump.memberId, undefined, '已回收成员不得被客户端「复活」成跳转目标')
  assert.match(jump.title, new RegExp(MEMBER_JUMP_NO_MEMBER_REASON))
})

test('r33 ① 已停止（retired 但有 stoppedAt）的成员仍在列表里：可跳，失败由宿主抛错兜底', () => {
  // bridge.ts 的 membersOf 对 retired + stoppedAt 保留一行「已停止」位，会话仍在。
  const stopped = memberOf({ memberId: 'm-stopped', status: 'stopped', stoppedAt: AT, canResume: true })
  const jump = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [stopped])
  assert.equal(jump.available, true, '会话仍可查看；宿主 retain 失败会走 rejected 的可见文案')
  assert.equal(jump.memberId, 'm-stopped')
})

test('r33 ① 节点有角色：与角色卡/任务行走同一套绑定优先规则', () => {
  const bound = memberOf({ memberId: 'm-qa', roleId: 'qa', taskId: 't3', status: 'idle' })
  const other = memberOf({ memberId: 'm-qa2', roleId: 'qa', taskId: 't4', status: 'running', lastEventAt: AT + 1 })
  const jump = memberJumpOf({ kind: 'node', roleId: 'qa', taskId: 't3' }, [bound, other])
  assert.equal(jump.available, true)
  assert.equal(jump.memberId, 'm-qa', '绑定该任务的成员优先，避免流程节点跳到相邻任务')
})

/* ────────── t5：无运行成员的角色卡多人 → r9 起改跳「最后开启者」，不再导到任务行 ────────── */

test('t5 角色卡：没有运行中成员且名下不止一个 → 可跳，落点是同一三级键的「最后开启者」', () => {
  const a = memberOf({ memberId: 'm-a', roleId: 'dev', taskId: 't1', status: 'idle' })
  const b = memberOf({
    memberId: 'm-b',
    name: '开发-2',
    roleId: 'dev',
    taskId: 't2',
    status: 'done',
    stoppedAt: AT + 1,
    lastEventAt: AT + 1,
  })
  const jump = memberJumpOf({ kind: 'role', roleId: 'dev', taskId: 't1' }, [a, b], { label: roleJumpLabelOf('开发') })
  assert.equal(
    jump.available,
    true,
    'r9：任务 done 后成员会话其实还在，角色卡必须还能直接打开最后开启者，不再退回「请从任务行进入」',
  )
  assert.equal(jump.memberId, 'm-b', '落点按三级键：openedAt 更大（b 缺 spawnedAt → lastEventAt=AT+1 > a 的 AT）')
  assert.equal(jump.member?.memberId, 'm-b', '成员态 chip 与落点必须是同一个成员')
  assert.equal(jump.reason, undefined, '可跳时不得再给「N 个子智能体，请从任务行进入」')
  assert.equal(jump.actionText.includes('正在运行'), false, '非运行成员不能复用运行中的文案')
  assert.match(jump.actionText, /开发-2/, '按钮文案要点名将要打开的那个成员')
  assert.equal(jump.title, '打开子智能体会话：开发-2', '走 memberJumpViewOf 的通用口径')
  assert.equal(jump.label, '角色：开发，打开子智能体会话：开发-2', 'aria-label 与打开文案合并而不是互相覆盖')
  // 同一批成员下任务行依旧可跳：那里有 taskId，能唯一定位成员。
  const viaTask = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't2' }, [a, b])
  assert.equal(viaTask.available, true)
  assert.equal(viaTask.memberId, 'm-b')
})

/* ─────────────────── t2：有运行中成员 → 跳「最后开启」的那个 ─────────────────── */

test('t2 角色卡：运行中成员直接可跳；多个时按 spawnedAt 取最大，不被 lastEventAt 前移带走', () => {
  const older = memberOf({ memberId: 'm-old', name: '开发-1', taskId: 't1', status: 'running', spawnedAt: AT + 1000, lastEventAt: AT + 9000 })
  const newer = memberOf({ memberId: 'm-new', name: '开发-2', taskId: 't2', status: 'running', spawnedAt: AT + 2000, lastEventAt: AT + 2000 })
  const jump = memberJumpOf(
    { kind: 'role', roleId: 'dev', taskId: 't2' },
    [older, newer],
    { label: roleJumpLabelOf('开发'), taskTitle: '登录页开发' },
  )
  assert.equal(jump.available, true, '有运行中成员时角色卡必须可跳（不再按成员数一刀切）')
  assert.equal(jump.memberId, 'm-new', '最后开启 = spawnedAt 最大，不能按 lastEventAt 挑')
  assert.match(jump.actionText, /正在运行/, '按钮文案要说清点开的是正在运行的成员')
  assert.match(jump.actionText, /登录页开发/, '按钮文案要带任务名，不只成员名')
  assert.match(jump.title, /正在运行/)
  assert.match(jump.title, /登录页开发/)
  assert.match(jump.label, /^角色：开发，.*正在运行$/)
})

test('t2 角色卡：缺 spawnedAt 回退 lastEventAt；时间相等按 memberId 字典序保证确定性', () => {
  const legacy = memberOf({ memberId: 'm-legacy', taskId: 't1', status: 'running', lastEventAt: AT + 5000 })
  const spawned = memberOf({ memberId: 'm-spawned', taskId: 't2', status: 'running', spawnedAt: AT + 1000, lastEventAt: AT })
  assert.equal(
    roleCardJumpOf({ kind: 'role', roleId: 'dev' }, [legacy, spawned]).memberId,
    'm-legacy',
    '旧快照没有 spawnedAt 时用 lastEventAt 当「最后开启」的近似',
  )
  const x = memberOf({ memberId: 'm-b', taskId: 't1', status: 'running', spawnedAt: AT })
  const y = memberOf({ memberId: 'm-a', taskId: 't2', status: 'running', spawnedAt: AT })
  assert.equal(
    roleCardJumpOf({ kind: 'role', roleId: 'dev' }, [x, y]).memberId,
    'm-a',
    '时间相等时必须每次打开同一个会话（字典序最小）',
  )
})

test('t2 角色卡：status=running 但已有 stoppedAt 不算运行中，文案不得冒充「正在运行」', () => {
  const ghost = memberOf({ memberId: 'm-ghost', roleId: 'dev', taskId: 't1', status: 'running', stoppedAt: AT })
  const other = memberOf({ memberId: 'm-other', roleId: 'dev', taskId: 't2', status: 'idle' })
  const jump = memberJumpOf({ kind: 'role', roleId: 'dev' }, [ghost, other])
  assert.equal(jump.available, true, 'r9：无真运行成员但名下有成员，仍要能打开最后开启者')
  assert.equal(jump.memberId, 'm-ghost', '前两级并列（lastEventAt 都等于 AT）时按 memberId 升序，落点确定')
  assert.equal(jump.actionText.includes('正在运行'), false, '停止事实位优先于状态字符串，不能把已停成员当活人宣传')
  assert.equal(jump.title.includes('正在运行'), false)
})

test('t5 角色卡：单个非运行成员仍可跳，且与 roleCardJumpOf 是同一条路径（不分叉）', () => {
  const only = memberOf({ memberId: 'm-only', roleId: 'dev', taskId: 't1', status: 'idle' })
  const viaEnum = memberJumpOf({ kind: 'role', roleId: 'dev', taskId: 't1' }, [only], { label: roleJumpLabelOf('开发') })
  assert.equal(viaEnum.available, true)
  assert.equal(viaEnum.memberId, 'm-only')
  assert.deepEqual(
    roleCardJumpOf({ kind: 'role', roleId: 'dev', taskId: 't1' }, [only]),
    memberJumpOf({ kind: 'role', roleId: 'dev', taskId: 't1' }, [only]),
    'role 分支必须直接复用 roleCardJumpOf，否则两处规则会漂移',
  )
})

/* ───────────────────────── ② 会话打开：服务缺失 / 抛错 / 空 id ───────────────────────── */

test('r33 ② 服务缺失：回退 unavailable（不是静默 false），文案说明原因', () => {
  const opener = createMemberSessionOpener({})
  assert.equal(opener('m1'), 'unavailable')
  assert.equal(memberJumpNoticeOf('unavailable', memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [])), MEMBER_JUMP_SERVICE_MISSING_TEXT)
  assert.match(MEMBER_JUMP_SERVICE_MISSING_TEXT, /宿主未提供会话导航服务/)
})

test('r33 ② 注入未就绪 / 注入抛错 / 面缺 openSession：一律 unavailable', () => {
  // inject 存在但回调永远不来（服务未激活）。
  const never = createMemberSessionOpener({ inject: () => undefined })
  assert.equal(never('m1'), 'unavailable')

  // inject 本身抛错：不能把 apply 弄崩，调用方仍按 unavailable 提示。
  const warn = console.warn
  console.warn = () => {}
  try {
    const boom = createMemberSessionOpener({
      inject: () => {
        throw new Error('inject failed')
      },
    })
    assert.equal(boom('m1'), 'unavailable')
  } finally {
    console.warn = warn
  }

  // 服务面没有 openSession（旧宿主/形状漂移）。
  const noMethod = createMemberSessionOpener({
    inject: (_deps, cb) => {
      cb({})
      return undefined
    },
  })
  assert.equal(noMethod('m1'), 'unavailable')
})

test('r33 ② 会话 id 非法/空：requestMemberSession → no-member，opener → unavailable', () => {
  const opener = createMemberSessionOpener({
    inject: (_deps, cb) => {
      cb({ uiWorkspace: { openSession: () => undefined } })
      return undefined
    },
  })
  for (const bad of ['', '   ']) {
    assert.equal(opener(bad), 'unavailable', `非法会话 id ${JSON.stringify(bad)} 不得交给宿主`)
  }
  // 未注册时返回 null（单测/非浏览器宿主），注册后空 id 才是 no-member —— 两者不能混。
  assert.equal(requestMemberSession(undefined), null, '未注册优先级最高：调用方据此显示「未就绪」')
  registerMemberSession({
    inject: (_deps, cb) => {
      cb({ uiWorkspace: { openSession: () => undefined } })
      return undefined
    },
  })
  try {
    assert.equal(requestMemberSession(undefined), 'no-member')
    assert.equal(requestMemberSession(''), 'no-member')
    assert.equal(requestMemberSession('   '), 'no-member')
  } finally {
    resetMemberSessionOpener()
  }
  assert.equal(memberJumpNoticeOf('no-member', memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [])), MEMBER_JUMP_NO_MEMBER_REASON)
})

test('r33 ② 宿主拒绝（openSession 抛错）→ rejected，且提示可复试', () => {
  const opener = createMemberSessionOpener({
    inject: (_deps, cb) => {
      cb({
        uiWorkspace: {
          openSession: () => {
            throw new Error('retain failed')
          },
        },
      })
      return undefined
    },
  })
  const warn = console.warn
  console.warn = () => {}
  try {
    assert.equal(opener('m1'), 'rejected')
  } finally {
    console.warn = warn
  }
  const jump = memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [memberOf()])
  assert.equal(memberJumpNoticeOf('rejected', jump), MEMBER_JUMP_REJECTED_TEXT)
  assert.match(MEMBER_JUMP_REJECTED_TEXT, /请再点一次/)
})

test('r33 ② 注册/调用/复位：opened 只把 memberId 原样交给宿主', () => {
  const seen: string[] = []
  registerMemberSession({
    inject: (_deps, cb) => {
      cb({
        uiWorkspace: {
          openSession: (id: string) => {
            seen.push(id)
          },
        },
      })
      return undefined
    },
  })
  assert.equal(requestMemberSession('m-jump'), 'opened')
  assert.deepEqual(seen, ['m-jump'], '成员 id 与会话 id 同源，不得二次拼接/改写')
  assert.equal(memberJumpNoticeOf('opened', memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [memberOf()])), undefined, '成功不渲染空提示行')

  resetMemberSessionOpener()
  assert.equal(requestMemberSession('m-jump'), null, '未注册（非浏览器宿主）与「失败」必须可区分')
  assert.equal(memberJumpNoticeOf(null, memberJumpOf({ kind: 'task', roleId: 'dev', taskId: 't1' }, [])), MEMBER_JUMP_NOT_READY_TEXT)
})

/* ───────────────────────── ③ 三入口复用同一判定（源码契约） ───────────────────────── */

test('r33 ③ 三个入口都只调 memberJumpOf，不各自 find/filter 成员', () => {
  const entries: Array<[string, string]> = [
    ['src/client/views/RoleCard.tsx', 'role'],
    ['src/client/views/TaskTable.tsx', 'task'],
    ['src/client/views/FlowCanvas.tsx', 'node'],
  ]
  for (const [file, kind] of entries) {
    const source = codeOf(file)
    assert.match(source, /memberJumpOf\(/, `${file} 必须调用唯一判定 memberJumpOf`)
    assert.match(source, new RegExp(`kind: '${kind}'`), `${file} 必须把自家数据装成 ${kind} 形状`)
    assert.match(source, /memberJumpOf\([\s\S]{0,220}?members,/, `${file} 必须把成员列表交给同一判定（不能自己查）`)
    assert.equal(source.includes('memberForRole('), false, `${file} 不得绕过 memberJumpOf 直接找成员`)
    assert.equal(/members\?\.(find|filter)|members\.(find|filter)/.test(source), false, `${file} 不得自带成员筛选`)
    assert.equal(/MEMBER_JUMP_[A-Z_]+_REASON\s*=/.test(source), false, `${file} 不得复制原因文案常量`)
    assert.equal(source.includes('status === \'running\''), false, `${file} 不得自带「谁能跳」的状态判断`)
  }
})

test('r33 ③ 落地动作唯一：member-nav 的 jumpToMemberSession，任务页与左栏抽屉共用', () => {
  // t2：逻辑从 TasksTab 抽到 member-nav.ts，两个入口共用，禁止任何一处复制一份。
  const nav = codeOf('src/client/member-nav.ts')
  assert.match(nav, /if \(!jump\.available \|\| jump\.memberId === undefined\)/, '不可跳分支必须先于调用服务')
  assert.match(nav, /memberJumpNoticeOf\('no-member', jump\)/, '不可跳也要留一行原因（禁止静默）')
  assert.match(nav, /requestMemberSession\(jump\.memberId\)/, '唯一落地动作：调用会话服务')
  assert.match(nav, /memberJumpNoticeOf\(requestMemberSession\(jump\.memberId\), jump\)/, '结局必须经同一处翻译')
  for (const file of ['src/client/tabs/TasksTab.tsx', 'src/client/LibraryPage.tsx']) {
    const source = codeOf(file)
    assert.match(source, /jumpToMemberSession\(/, `${file} 必须复用 member-nav 的唯一落地函数`)
    assert.equal(source.includes('memberForRole('), false, `${file} 只消费判定，不得再查一次成员`)
    assert.equal(source.includes('openSession('), false, `${file} 不得直接摸宿主服务（注册/调用集中在 session.ts）`)
  }
})

test('t2 左栏抽屉入口与任务页同一套：members / onJump / closedRun + live region，写操作仍只读', () => {
  const source = codeOf('src/client/LibraryPage.tsx')
  assert.equal(
    (source.match(/onJump=\{jumpToMember\}/g) ?? []).length,
    3,
    '角色卡 / 任务行 / 流程图三个入口必须都接上 onJump',
  )
  assert.equal(
    (source.match(/members=\{drawerMembers\}/g) ?? []).length,
    3,
    '三个入口都必须拿到同一份成员列表',
  )
  assert.equal(
    (source.match(/closedRun=\{drawerClosedRun\}/g) ?? []).length,
    3,
    'closedRun 必须透传给三个入口（判定只在下游做）',
  )
  assert.match(source, /isClosedRun\(\{ status: detailView\.planStatus \}\)/, '已结束判定复用任务页同一函数')
  assert.match(source, /detailView\.members \?\? \[\]/, '成员列表按任务卡约定取 detailView.members')
  assert.match(source, /data-member-jump-notice/, '抽屉内必须有跳转结局的 live region')
  assert.match(source, /role="status"/, 'live region 必须是 status')
  assert.equal(source.includes('onTaskAction'), false, '抽屉是只读快照：不传写操作入口')
})

test('r53 ③ 历史 run 也传同一 onJump：可跳性交给 closedRun，写操作仍只在当前 run', () => {
  const source = codeOf('src/client/tabs/TasksTab.tsx')
  // r53：不再整体置空 —— 历史 run 也走 jumpToMember，由 closedRun 决定「已结束/已回收」的文案。
  assert.match(source, /const onJump = jumpToMember/)
  assert.equal(
    source.includes('historicalRunId === null ? jumpToMember : undefined'),
    false,
    '不得回退成「历史 run 不传 onJump」',
  )
  assert.match(source, /const closedRun =/)
  assert.equal(
    (source.match(/closedRun=\{closedRun\}/g) ?? []).length,
    3,
    'closedRun 必须透传给角色卡 / 任务行 / 流程图三个入口',
  )
  // 写操作仍只属于当前 run：历史 run 的 onTaskAction 保持 undefined。
  assert.match(source, /const onTaskAction = historicalRunId === null \? runTaskAction : undefined/)
  // r9：成员名单按「正在看的那个 run」取 —— 当前 run 用快照，历史 run 用该 run 自己的详情
  // （`RunDetailView.members`），不得再一律给空数组（旧行会让三入口全判「不可跳」，而卡片还写着派发中）。
  assert.match(
    source,
    /historicalRunId === null \? \(snapshot\?\.members \?\? \[\]\) : \(detail\?\.members \?\? \[\]\)/,
    '历史 run 的成员必须来自该 run 的详情，不能恒为空数组',
  )
  // r9：结束判定只看该 run 自己的计划态，不得再把历史 run 一律当已结束。
  assert.equal(
    /const closedRun =[\s\S]{0,120}?historicalRunId !== null \|\|/.test(source),
    false,
    '不得把历史 run 一律判成已结束',
  )
  assert.match(
    source,
    /detail !== null && isClosedRun\(\{ status: detail\.planStatus \}\)/,
    '历史 run 的已结束判定必须按它自己的 planStatus（未派发的旧 run 不能误报「会话已回收」）',
  )
  assert.equal(/snapshot\.members\?\.filter/.test(source), false, '不得按状态二次过滤成员（已停止位要保留）')
})

/* ───────────────────────── ③ 渲染层：语义 / 键盘 / 原因 ───────────────────────── */

test('r33 ③ 角色卡：可点时 role=button + tabIndex + Enter/Space，label/title 来自判定', () => {
  const source = codeOf('src/client/views/RoleCard.tsx')
  for (const hook of [
    "role={onJump === undefined ? undefined : 'button'}",
    'tabIndex={onJump === undefined ? undefined : 0}',
    'aria-label={onJump === undefined ? undefined : jump.label}',
    'title={onJump === undefined ? undefined : jump.title}',
    'onClick={onJump === undefined ? undefined : () => onJump(jump)}',
    'onKeyDown=',
    "if (event.key !== 'Enter' && event.key !== ' ') return",
    'event.preventDefault()',
    'data-member-jump=',
    'data-member-id={jump.memberId}',
  ]) {
    assert.ok(source.includes(hook), `RoleCard 缺少可达性/判定钩子：${hook}`)
  }
  assert.equal(source.includes('stopPropagation'), false, '卡内没有嵌套可交互元素，不得无理由吞事件')
})

test('r33 ③ 任务行：独立 button 入口、不吞展开，title/aria-label 来自判定', () => {
  const source = codeOf('src/client/views/TaskTable.tsx')
  const openMemberAt = source.indexOf('data-task-open-member')
  const toggleAt = source.indexOf('data-task-toggle')
  assert.ok(toggleAt >= 0, '原有展开按钮必须保留')
  assert.ok(openMemberAt > toggleAt, '「子智能体」入口必须与展开按钮并列，且不替换它')
  const buttonRegion = source.slice(source.lastIndexOf('<button', openMemberAt), source.indexOf('</button>', openMemberAt))
  assert.match(buttonRegion, /type="button"/, '入口必须是原生 button（天然 Enter/Space 可达）')
  assert.match(buttonRegion, /title=\{jump\.title\}/)
  assert.match(buttonRegion, /aria-label=\{jump\.label\}/)
  assert.match(buttonRegion, /data-member-jump=\{jump\.available \? 'available' : 'unavailable'\}/)
  assert.match(source, /onClick=\{\(\) => onJump\(jump\)\}/)
  // t5：第二行第一列的角色标记是嵌在展开按钮**内部**的第二个入口，它必须自己吞事件，
  // 否则点角色会顺带把卡片展开/收起；「子智能体」入口仍是兄弟原生 button，不吞事件。
  assert.equal(buttonRegion.includes('stopPropagation'), false, '兄弟入口不吞事件')
  assert.match(source, /role=\{onJump === undefined \? undefined : 'button'\}/, '角色标记可跳时必须是按钮语义')
  assert.match(source, /tabIndex=\{onJump === undefined \? undefined : 0\}/, '角色标记必须进 Tab 序列')
  assert.match(
    source,
    /aria-label=\{onJump === undefined \? undefined : roleJump\.label\}/,
    '角色标记的 aria-label 必须来自 memberJumpOf（roleJump）',
  )
  assert.equal(
    (source.match(/event\.stopPropagation\(\)/g) ?? []).length >= 2,
    true,
    '点击与 Enter/Space 两条路径都要吞掉冒泡',
  )
})

test('r33 ③ 流程图节点：原生 button，可跳优先、不可跳给原因并保留选中回退', () => {
  const source = codeOf('src/client/views/FlowCanvas.tsx')
  assert.match(source, /data-flow-node=\{node\.id\}/)
  assert.match(source, /data-member-jump=\{jump\.available \? 'available' : 'unavailable'\}/)
  assert.match(source, /data-member-id=\{jump\.memberId\}/)
  // r75：节点 title/aria-label 在 jump 文案上追加「上游 N 项」补充，但同源来自 memberJumpOf。
  assert.ok(source.includes('depSummary === \'\' ? jump.title : `${jump.title}；${depSummary}`'), '节点 title 必须来自 jump.title')
  assert.ok(source.includes('depCount > 0\n                    ? `${jump.label}，上游 ${depCount} 项，${card.upstreamPending} 项未完成`\n                    : jump.label'), '节点 aria-label 必须来自 jump.label')
  assert.match(source, /title=\{titleText\}/)
  assert.match(source, /aria-label=\{labelText\}/)
  assert.match(source, /if \(jump\.available\) \{[\s\S]*?onJump\(jump\)[\s\S]*?return/, '可跳时必须真的调用落地动作')
  assert.match(source, /onJump\?\.\(jump\)/, '不可跳时也必须把原因交上去（禁止静默）')
  assert.match(source, /onSelectTask\(node\.id\)/, '原有选中任务回退必须保留')
  const nodeAt = source.indexOf('data-flow-node={node.id}')
  const nodeRegion = source.slice(source.lastIndexOf('<button', nodeAt), source.indexOf('</button>', nodeAt))
  assert.equal(nodeRegion.includes('stopPropagation'), false, '节点本身不吞事件')
  // r82：画布恢复拖动平移，click 捕获只用于抑制拖动后的误触；卡片仍是纯按钮语义。
  assert.match(source, /onClickCapture=\{onClickCapture\}/, 'r82 画布用 click 捕获抑制拖动后的误触')
  assert.ok(source.includes('suppressClickRef'), 'r82 拖动后必须抑制那一次 click')
  assert.equal(nodeRegion.includes('onClickCapture'), false, '卡片自身不挂 click 捕获')
  assert.match(source, /onFocus=\{\(\) => \{/, '聚焦卡片记录，供重绘后焦点归还')
  assert.match(source, /onBlur=\{\(\) => \{/)
})
