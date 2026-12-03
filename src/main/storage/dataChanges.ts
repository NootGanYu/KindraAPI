import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import type { DataChangeDomain, DataChangeEvent, DataChangeSource } from '@shared/dataSync'

interface DataChangeContext {
  source: DataChangeSource
  operationId: string
  projects: Map<string, Set<DataChangeDomain>>
}

const context = new AsyncLocalStorage<DataChangeContext>()

function publish(current: DataChangeContext): void {
  for (const [projectId, domains] of current.projects) {
    const event: DataChangeEvent = {
      projectId,
      domains: [...domains],
      source: current.source,
      operationId: current.operationId
    }
    for (const win of BrowserWindow.getAllWindows()) {
      try { if (!win.isDestroyed()) win.webContents.send('data:changed', event) } catch { /* 窗口正在关闭。 */ }
    }
  }
  current.projects.clear()
}

/**
 * 在指定来源上下文中执行写入；同一上下文内多个领域只广播一次。
 * 同步函数会立即广播，返回 Promise 的函数在完成后广播。
 */
export function withDataChanges<T>(
  source: DataChangeSource,
  operationId: string | undefined,
  fn: () => Promise<T>
): Promise<T>
export function withDataChanges<T>(
  source: DataChangeSource,
  operationId: string | undefined,
  fn: () => T
): T
export function withDataChanges<T>(
  source: DataChangeSource,
  operationId: string | undefined,
  fn: () => T | Promise<T>
): T | Promise<T> {
  const current: DataChangeContext = { source, operationId: operationId || randomUUID(), projects: new Map() }
  let result: T | Promise<T>
  try {
    result = context.run(current, fn)
  } catch (error) {
    publish(current)
    throw error
  }
  if (result && typeof (result as Promise<T>).then === 'function') {
    return (result as Promise<T>).finally(() => publish(current))
  }
  publish(current)
  return result
}

export function recordDataChange(projectId: string, domain: DataChangeDomain): void {
  const current = context.getStore()
  if (!current) {
    publish({ source: 'system', operationId: randomUUID(), projects: new Map([[projectId, new Set([domain])]]) })
    return
  }
  const domains = current.projects.get(projectId)
  if (domains) domains.add(domain)
  else current.projects.set(projectId, new Set([domain]))
}
