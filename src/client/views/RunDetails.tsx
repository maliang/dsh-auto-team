/**
 * 运行细节（r11 数据在、界面长期缺失之后补齐的一层）：
 * 写域占用（谁占着哪条路径、谁在等）+ 队长亲手写文件的执行痕迹。
 *
 * 为什么放在任务页末尾而不是再来一个页签：这两块都是「解释当前 run 为什么这样走」的
 * 辅助审计信息，不是日常主操作；默认不折叠、**空数据整块不渲染**，所以没有噪音成本。
 *
 * 数据与文案全部来自已有纯函数（`scopeLockRowsOf` / `deviationRowsOf`），本组件只铺 DOM：
 * 宿主给的 reason / 路径原样展示，不做二次格式化（零格式化铁律）。
 */
import * as React from 'react'
import type { PanelSnapshot } from '../../shared/types.ts'
import { deviationRowsOf, recentTriggersOf, scopeLockRowsOf } from '../viewmodel.ts'

export interface RunDetailsProps {
  snapshot: PanelSnapshot | undefined
}

export function RunDetails(props: RunDetailsProps): React.ReactElement | null {
  const locks = scopeLockRowsOf(props.snapshot)
  const deviations = deviationRowsOf(props.snapshot)
  const triggers = recentTriggersOf(props.snapshot)
  if (locks.length === 0 && deviations.length === 0 && triggers.length === 0) return null

  return (
    <div data-region="run-details">
      {triggers.length === 0 ? null : (
        <section data-trigger-list aria-label="最近推进">
          <div data-trigger-head>最近推进 · 最新 {triggers.length} 条</div>
          <ul data-trigger-rows>
            {triggers.map((row) => (
              <li
                key={`${row.at}:${row.kind}:${row.text}`}
                data-auto-team-trigger={row.kind}
                data-source={row.sourceLabel}
              >
                <span data-trigger-clock>{row.clock}</span>
                <span data-trigger-source>{row.sourceLabel}</span>
                <span data-trigger-text>{row.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {locks.length === 0 ? null : (
        <section data-scope-locks aria-label="写域占用">
          <div data-locks-head>写域占用 · {locks.length}</div>
          <ul data-lock-list>
            {locks.map((lock) => (
              <li key={lock.path} data-lock-row>
                <span data-lock-path title={lock.path}>
                  {lock.path}
                </span>
                <span data-lock-holder title={`占用任务 ${lock.holderTaskId}`}>
                  {lock.holderLabel}
                </span>
                {lock.waiters.length === 0 ? null : (
                  <ul data-lock-waiters aria-label="等待该写域的任务">
                    {lock.waiters.map((waiter) => (
                      <li key={`${lock.path}:${waiter.taskId}:${waiter.member}`} data-lock-waiter title={waiter.reason}>
                        {waiter.label}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {deviations.length === 0 ? null : (
        <section data-deviation aria-label="队长执行痕迹">
          <div data-deviation-head>队长执行痕迹 · 本机最近 {deviations.length} 条</div>
          <ul data-deviation-list>
            {deviations.map((row, index) => (
              <li key={`${row.at}:${row.toolName}:${index}`} data-deviation-row>
                <span data-deviation-at>{row.at}</span>
                <span data-deviation-tool>{row.toolName}</span>
                <span data-deviation-paths title={row.paths}>
                  {row.paths}
                </span>
                {row.countLabel === '' ? null : <span data-deviation-count>{row.countLabel}</span>}
                {row.reason === '' ? null : (
                  <span data-deviation-reason title={row.reason}>
                    {row.reason}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export default RunDetails
