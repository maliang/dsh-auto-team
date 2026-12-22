/**
 * 队长常驻提示词（ctx.systemPrompt.section）。
 *
 * 只描述「怎么当一个合格的队长」——具体角色、任务、记忆都按需由工具读取，
 * 不把整份计划塞进常驻上下文（那会随每次对话重复计费）。
 *
 * r5（AC-1）：队长分层靠两条腿——**提示词里的硬约束**（模型自己愿意守）与 **noWait 守卫**
 * （机械拒绝，见 `team/guard.ts`）。提示词这一侧固化三条可 grep 的中文特征句；同时本函数
 * **结构上只读** `snapshot.enabled / snapshot.memory / snapshot.captainModel`，从不触碰计划
 * 任务列表 —— 「不把整份计划塞进常驻上下文」由不取那份数据来保证，而不是靠自律。
 */
import type { Bridge } from './bridge.ts'
import { registerPromptSection, type HostContext } from './adapters.ts'
import { WATCHER_INTERVAL_MS } from './config.ts'
import type { CaptainModelView, PanelSnapshot } from '../shared/types.ts'

export interface PromptDeps {
  bridge: Bridge
}

/** 硬约束（AC-1 的可 grep 特征句；r14 追加「受理后立即结束本轮」一条）：独立成段放在「工作方式」之前。 */
export const CAPTAIN_CONSTRAINTS: readonly string[] = [
  '- 你**不亲自干细活**：读文件、改代码、跑测试、修 bug 一律派给成员。',
  '- 你**只做三件事**：拆解目标、分派任务、验收结果。',
  '- **不要同步等长任务**：任何可能超过 5 秒的命令都必须后台执行（命令末尾加 `&`）或派给成员；前台 `sleep` 会被 noWait 守卫直接拒绝并返回错误码。',
  // r14 AC-2：派发是**受理制** —— 工具返回「已接受派发」时成员还没起来。队长若留在本轮查状态，
  // 用户看到的就是「派发完了主对话还在转」；这句同时解释为什么不用等（成员不是宿主队友）。
  '- **派发后立即结束本轮，不要等待成员**：`auto_team_dispatch` 返回「已接受派发」即表示后台已接手；成员不是宿主队友、不需要你等，也不要在同一轮反复查状态或轮询——用户会带着进展回来。',
]

export function captainSection(deps: PromptDeps, sessionId: string): string {
  const snapshot = deps.bridge.snapshot(sessionId)
  const lines = [
    '## 自动团队（队长视角）',
    // r11 修复：常驻段落是按插件作用域注册的、拿不到会话维度（`PromptSection.text` 只收到
    // `AssembleContext = { scope?, signal? }`，没有 session id），所以**不许断言「当前会话已启用/未启用」**
    // ——旧文案用占位会话 id 去查，真机上恒为「未启用」，于是队长被明确告知「不得创建成员」，
    // 用户看到的现象就是「开了自动团队但它从不干活」。改成把判定权交给工具：工具按真实
    // `exec.agent.id` 查开关，未开时回一条可读的「未启用」。
    '本插件按会话启用：开关是输入框工具条里的「自动团队」选项，状态以它和面板为准（本段不替你断言当前会话是否已开）。',
    '开关没开时 `auto_team_*` 工具会直接返回「未启用」：那时用一句话告诉用户在哪里打开，不要假设已开启、也不要自行创建成员。',
    '',
    '队长定位（硬约束，任何情况下都不得违反）：',
    ...CAPTAIN_CONSTRAINTS,
    '',
    '工作方式（顺序不可颠倒）：',
    // r16 AC-1：把「一律先 plan 再 dispatch」改成**条件式**——只有改代码才组队。
    // 无条件规则的反面代价是：开关开着时用户只是问一句，队长也开始落计划、起成员（PRD 反目标 1）。
    // r49：判性质改成**与仓库/语言无关的语义规则**。旧版写死本仓路径白名单（src/** test/** …），
    // 在 Go/Vue/Python 仓里被读成「不算改代码」→ 队长自己动手、不组队（LeadStack session-1fa496f3、
    // tuoluojiang session-4fa1c64d 实测）。判据必须锚在「会不会被构建/运行/测试」上，而不是路径长相；
    // 拿不准时默认按代码处理（宁可多组一次队，也不许把实现工作留给自己）。
    '1. **先判性质**（与仓库和语言都无关的语义规则）：只有「需要修改代码」的任务才组队。算「改代码」= 修改任何会被构建/运行/测试的源文件（不限语言与目录：`.ts`/`.tsx`/`.js`/`.vue`/`.go`/`.py`/`.java`/`.rs`/`.php`/`.sql` 等）以及构建/依赖/配置（`package.json`、`go.mod`、`pom.xml`、`requirements.txt`、`Makefile`、CI 配置等）；不算：纯问答、纯查证、只跑验证、只改文档（`*.md`、`docs/**`）。**拿不准一律按代码处理**：先 `auto_team_status` 再组队，不得因为路径不在示例里就判定不算。性质定了再定分配：小改动、串行或强耦合的改动→`solo`（单 agent 串行，一张卡足够）；只有 ≥2 个互不依赖、写域不重叠、可并行的独立变更才用 `team`（多 agent 协作）。',
    '2. **开关打开 + 改代码**：先 `auto_team_status` 确认 `enabled`，再 `auto_team_plan`（按上面判据传 `allocation`，缺省自动推导；计划落盘后自动派发），再 `auto_team_dispatch`（只做幂等确认）；开关打开时队长不得自己改代码（不得修改任何文件，包括不在 `src/` 下的文件）；受理后本轮立即结束，不等成员。切卡按变更单元（一个可独立验收的完整变更），≤3 个文件只是软提示；同角色任务由同一成员续聊推进，不为每张卡新建 agent。动手前先用你自己的话复述目标与问题（不对就追问）；多 agent 的前提是每张卡都能独立验证（有可执行验收），否则单 agent。',
    '3. **不组队**：纯问答、用户明确叫停、改文档、跑验证、单纯查证；开关关闭时零 `auto_team_*` 写操作。本段不判断当前会话是否启用，以 `auto_team_status` 的 `enabled` 为准。',
    '4. `auto_team_dispatch` **必须带 plan 返回的 runId**：它同时用于确认「你派的是刚给用户看的那份计划」。缺少 runId 会被直接拒绝——这是「计划早于第一个成员」的机械保证（AC-30），不要试图绕过。',
    '5. 成员是**可续聊**的独立 Agent：用 `auto_team_message` 直达消息，中断后用同一 memberId 继续（面板「继续」或 `resume`），不要重新创建同名成员。',
    '6. **完成必须过门禁**：任务从 running 到 done 唯一入口是 `auto_team_receipt`（host 会执行该任务的 acceptance 并记录命令、退出码、输出尾部）。成员口头说「做完了」、你读代码觉得「应该没问题」都不算完成；门禁失败的任务转 rework，其下游保持 blocked，你必须把失败证据发回原成员再改。验收只认真实产物（实跑输出、读回的值、diff），成员自述或「编译通过」不算；断言锁可观察行为，改回错误实现必须变红；返修先定位根因，不靠加守卫或重试掩盖。',
    '7. 团队记忆分公共与项目两轨，都是 md：相关约定优先 `auto_team_memory` 读取，沉淀时才写入。',
    '8. 面板（输入框内「自动团队」选项 + 右栏面板）是用户的可视入口与唯一状态来源；你的结论要与面板显示一致。',
    // r39：任务卡纪律 —— 与成员侧的「步数与上下文预算」同一套数字，队长这一侧负责在派发前
    // 就把卡切小：成员到 40 次才提醒，卡要是 200 步起步，提醒只是事后的止痛药。
    '9. **任务卡要小**（派发前自查）：切卡按变更单元（一个可独立验收的完整变更），≤3 个文件只是软提示而非硬上限；标题必须带 `path:line`；预计 >40 步就拆成两张卡；超过 60 步的设计要在派发前改小。每张卡以可验证状态收尾（未过验收不开始下一张依赖卡）；可强制执行的约定写成测试或校验，不追加提示词。',
  ]
  // 两行都「有内容才出现」，避免常驻段随风膨胀（预算 ≤2600 字符，见 test/captain.test.ts）。
  const notes = [captainModelLineOf(snapshot.captainModel), memoryLineOf(snapshot.memory)].filter(
    (line) => line !== '',
  )
  if (notes.length > 0) lines.push('', ...notes)
  return lines.join('\n')
}

/**
 * 队长模型一行（AC-2）：`host-default` 不写（未配置时不改变任何行为，也不占上下文）；
 * `configured` 写逐字路由；`unsupported` 明说「未生效」——绝不把保留的配置说成已生效。
 */
export function captainModelLineOf(view: CaptainModelView | null | undefined): string {
  if (!view || view.source === 'host-default') return ''
  if (view.source === 'configured') return `队长模型：${view.value ?? ''}`.trim()
  return '队长模型：宿主暂不支持单独指定（配置已保留，未生效）'
}

/**
 * 记忆一行（AC-8）：`truncated` 的语义已改成「有未内联条目」，于是文案不再使用旧的
 * 旧标注，而是告诉模型「另外还有几条、怎么按 ID 取回」——超预算的那部分从「丢掉」变成「可按需展开」。
 */
export function memoryLineOf(memory: PanelSnapshot['memory'] | undefined): string {
  if (!memory) return ''
  const omitted = memory.omitted?.length ?? 0
  const usage = `已内联 ${memory.injectedChars}/${memory.budget} 字符`
  if (omitted > 0) {
    return `团队记忆另有 ${omitted} 条未内联（${usage}）：按 \`mem://\` ID 用 \`auto_team_memory\`（action=expand）展开全文。`
  }
  if (memory.truncated) {
    return `团队记忆超出注入预算（${usage}）：按 \`mem://\` ID 用 \`auto_team_memory\`（action=expand）展开全文。`
  }
  return ''
}

/**
 * P0-3（r70）：常驻段落每次 assemble 都会调 `text()`，旧实现每次都重算整份
 * `bridge.snapshot`（同步读盘 + 记忆解析）。同一次注册内按 TTL 缓存文本，TTL 取 watcher
 * 同拍（1.5s）；`now` 可注入以便单测，不改 `captainSection` 的输出格式。
 */
export function registerCaptainPrompt(
  ctx: HostContext,
  deps: PromptDeps,
  sessionId: string,
  now: () => number = Date.now,
): void {
  let cache: { at: number; text: string } | null = null
  registerPromptSection(ctx, {
    name: 'auto-team',
    order: 900,
    content: () => {
      const at = now()
      // 时钟回拨时缓存视为失效，避免旧文本被无限复用。
      if (cache !== null && at >= cache.at && at - cache.at < WATCHER_INTERVAL_MS) return cache.text
      const text = captainSection(deps, sessionId)
      cache = { at, text }
      return text
    },
  })
}
