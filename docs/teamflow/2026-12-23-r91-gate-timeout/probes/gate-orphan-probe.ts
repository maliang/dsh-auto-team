/**
 * r91 探针 A：门禁超时只 SIGKILL 直接子进程 → 孙进程成孤儿（ppid=1）继续持有 stdout 管道，
 * 导致 `child.on('close')` 迟迟不触发、`defaultGateExec` 远超 timeoutMs 才 resolve。
 *
 * 复跑：node docs/teamflow/2026-12-23-r91-gate-timeout/probes/gate-orphan-probe.ts
 * 只读真实行为（真 spawn），不写任何产品文件；日志写临时目录。
 */
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defaultGateExec } from '../../../../src/host/gate/gate.ts'

const MARK = 'ORPHAN_MARK_R91'
const dir = mkdtempSync(join(tmpdir(), 'r91-orphan-'))
const logPath = join(dir, 'gate.log')
// sh 里 fork 一个后台 bash（孙进程）持有 stdout，然后 sh 自己睡 120s：
// 超时 SIGKILL 只打 sh，后台 bash 变孤儿并把管道写端继续拿在手里。
const command = `bash -c 'sleep 6; echo ${MARK}_DONE' & sleep 12`

const t0 = Date.now()
const timer = setTimeout(() => {
  let ps = ''
  try {
    ps = execSync(`ps -axo pid,ppid,command | grep ${MARK} | grep -v grep || true`, { encoding: 'utf8' }).trim()
  } catch (error) {
    ps = `ps 失败：${String(error)}`
  }
  console.log(`[t+${Date.now() - t0}ms] 超时 kill 之后的进程快照：`)
  console.log(ps === '' ? '  （没有匹配进程）' : ps)
}, 1_500)

const result = await defaultGateExec(command, { cwd: dir, timeoutMs: 600, logPath })
clearTimeout(timer)
const elapsed = Date.now() - t0

let survivors = ''
try {
  survivors = execSync(`ps -axo pid,ppid,command | grep ${MARK} | grep -v grep || true`, { encoding: 'utf8' }).trim()
} catch {
  survivors = ''
}

console.log(`\ntimeoutMs=600，实际 resolve 用时 ${elapsed}ms（放大 ${(elapsed / 600).toFixed(1)}×）`)
console.log(`退出码=${result.code}（null = 超时）`)
console.log(`resolve 时刻仍存活的孤儿：${survivors === '' ? '无' : `\n${survivors}`}`)
console.log(
  elapsed > 1_500
    ? '结论：超时没有作为「截止时刻」生效 —— 孤儿持有 stdout，close 要等孤儿结束。'
    : '结论：本次未能复现延迟（环境差异），请看上面进程快照。',
)
rmSync(dir, { recursive: true, force: true })
