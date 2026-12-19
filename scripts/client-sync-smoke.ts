import { app } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as storage from '../src/main/storage/store'
import { readEditorTarget } from '../src/main/agent/drafts'
import { callTool } from '../src/main/mcp/tools'
import { onTargetChanges, withTargetChanges } from '../src/main/storage/changes'
import { useApp, hasLocalEdits, beginTreeEdit, saveTreeEdit } from '../src/renderer/src/store'
import { createApiCase } from '../src/shared/factories'
import type { TargetChangeEvent, TargetSnapshot } from '../src/shared/targetSync'

const ui = (): ReturnType<typeof useApp.getState> => useApp.getState()
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

async function main(): Promise<void> {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-client-sync-')))
  await app.whenReady()
  const project = storage.ensureDefaultProject(), projectId = project.project_id
  const config = { ...storage.getMcpConfig(), enabled: true, allow_write: true, allow_execute: true, allowed_project_ids: [projectId] }
  storage.saveMcpConfig(config)
  const events: TargetChangeEvent[] = [], pending = new Set<Promise<void>>()
  const failures: unknown[] = []
  const read = async (pid: string, id: string, mode?: 'refresh') => ({ ok: true as const,
    data: mode === 'refresh' ? storage.readEditorFileSnapshot(pid, id) : storage.readEditorSnapshot(pid, id) })
  const api = { targets: {
    open: async (pid: string, id: string) => ({ ok: true as const, data: readEditorTarget(pid, id) }),
    read,
    list: async (pid: string) => ({ ok: true as const, data: storage.listEditorTargets(pid) }),
    checkSummaries: async (pid: string, ids: string[]) => ({ ok: true as const, data: storage.checkEditorSummaries(pid, ids) }),
    saveChecked: async (pid: string, target: any, revision: string, op: string) => ({ ok: true as const,
      data: await withTargetChanges('ui', op, () => storage.saveTargetChecked(pid, target, revision)) }),
    reorder: async (pid: string, parentId: string, orderedIds: string[]) => ({ ok: true as const,
      data: await withTargetChanges('ui', undefined, () => storage.reorderTargets(pid, parentId, orderedIds)) }),
    saveCopy: async (pid: string, draft: any) => ({ ok: true as const,
      data: await withTargetChanges('ui', undefined, () => storage.saveTargetCopy(pid, draft)) })
  }, envs: {
    list: async (pid: string) => ({ ok: true as const, data: storage.listEnvironments(pid) })
  } }
  ;(globalThis as any).window = { api }
  useApp.setState({ project, environments: storage.listEnvironments(projectId), ready: true, tabs: [], drafts: {}, baselines: {}, pendingUpdates: {}, editLocks: {}, activeId: null })
  const off = onTargetChanges(event => {
    events.push(event)
    const task = ui().syncTargets(event)
    pending.add(task)
    void task.catch(error => failures.push(error)).finally(() => pending.delete(task))
  })
  const settle = async (): Promise<void> => {
    do { await Promise.all([...pending]); await pause() } while (pending.size)
    if (failures.length) throw failures.shift()
  }
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await callTool(name, { project_id: projectId, ...args }, config)
    assert(result.ok, result.ok ? '' : result.error)
    await settle()
    return result.result
  }
  const create = async (name: string): Promise<string> => (await call('upsert_api', {
    source_key: name, name, method: 'GET', url: 'https://example.invalid/before', description: `${name} 接口`, body: { mode: 'none' }
  })).target_id
  try {
    const id = await create('sync-main'), other = await create('sync-background')
    await ui().openTarget(id); await ui().openTarget(other)
    await call('upsert_api', { target_id: id, name: 'MCP 最新名称', url: 'https://example.invalid/after',
      query: [{ key: 'id', type: 'string', required: false, nullable: true, enum: null, description: '新的查询说明' }],
      success_response: { raw: { state: 1 }, field_docs: [{ path: 'state', description: '新的响应说明', type: 'integer', required: true, nullable: false, enum: null }] } })
    assert.equal(ui().drafts[id].name, 'MCP 最新名称')
    assert.equal(ui().tabs.find(tab => tab.id === id)!.name, 'MCP 最新名称')
    assert.equal(ui().drafts[id].request!.query.parameter[0].description, '新的查询说明')
    assert.equal(ui().drafts[id].response!.example![0].field_docs![0].description, '新的响应说明')
    assert.equal(ui().tabs.find(tab => tab.id === id)!.dirty, false)
    assert.equal(ui().tabs.find(tab => tab.id === id)!.syncedBy, 'MCP')
    assert.equal(ui().activeId, other, 'background update must not select the tab')
    console.log('PASS MCP persisted changes refresh open clean tabs, definitions, title and feedback')

    assert.equal(await ui().refreshProject(), 'current')
    assert.equal(ui().tabs.find(tab => tab.id === id)!.syncedBy, undefined)
    const unchanged = ui()
    assert.equal(await ui().refreshProject(), 'current')
    assert.equal(ui().tabs === unchanged.tabs, true, 'unchanged refresh must not publish new tabs')
    assert.equal(ui().targets === unchanged.targets, true, 'unchanged refresh must not rebuild the tree')
    assert.equal(ui().environments === unchanged.environments, true)
    useApp.setState({ tabs: ui().tabs.map(tab => ({ ...tab, syncedBy: 'MCP' })) })
    let publications = 0
    const stop = useApp.subscribe((state, prev) => { if (state.tabs !== prev.tabs) publications++ })
    try { assert.equal(await ui().refreshProject(), 'current') } finally { stop() }
    assert.equal(publications, 1, 'all acknowledgements belong to one refresh')
    assert(ui().tabs.every(tab => !tab.syncedBy))
    console.log('PASS unchanged refresh preserves references and acknowledges all tabs in a single update')
    const originalRefreshRead = api.targets.read
    try {
      api.targets.read = async (pid, targetId, mode) => {
        const result = await originalRefreshRead(pid, targetId, mode)
        if (targetId === id) throw new Error('读盘失败')
        return result
      }
      await assert.rejects(ui().refreshProject(), /读盘失败/)
      api.targets.read = async (pid, targetId, mode) => {
        const result = await originalRefreshRead(pid, targetId, mode)
        return targetId === other && result.data?.target ? { ...result, data: {
          ...result.data, revision: 'manual-refresh-test',
          target: { ...result.data.target, description: '手动刷新读到的新内容' }
        } } : result
      }
      assert.equal(await ui().refreshProject(), 'updated')
      assert.equal(ui().drafts[other].description, '手动刷新读到的新内容')
      assert.equal(ui().tabs.find(tab => tab.id === other)!.syncedBy, undefined)
    } finally {
      api.targets.read = originalRefreshRead
    }
    await ui().refreshProject()

    ui().patchDraft(id, { description: '本地未保存内容' })
    await call('upsert_api', { target_id: id, description: 'MCP 修改' })
    assert.equal(ui().drafts[id].description, '本地未保存内容')
    assert.equal(ui().pendingUpdates[id].target!.description, 'MCP 修改')
    assert.equal(await ui().refreshProject(), 'pending')
    assert.equal(ui().drafts[id].description, '本地未保存内容')
    assert.equal(ui().tabs.find(tab => tab.id === id)!.externalSource, 'MCP')
    console.log('PASS manual refresh reports current, changed and error; acknowledges MCP without discarding drafts')
    await assert.rejects(ui().saveTarget(id), /保存冲突/)
    const confirmed = ui().saveConflict!.snapshot.revision!
    await call('upsert_api', { target_id: id, description: '确认期间又修改' })
    await assert.rejects(ui().saveTarget(id, confirmed), /保存冲突/)
    assert.equal(storage.getTarget(projectId, id)!.description, '确认期间又修改')
    await ui().saveTarget(id, ui().saveConflict!.snapshot.revision!)
    await settle()
    assert.equal(storage.getTarget(projectId, id)!.description, '本地未保存内容')
    assert.equal(ui().tabs.find(tab => tab.id === id)!.dirty, false)
    assert.equal(ui().pendingUpdates[id], undefined)
    console.log('PASS draft protection, stale-save rejection, repeated conflict and explicit overwrite')

    ui().lockEditing(id, 1)
    assert(hasLocalEdits(id))
    await call('upsert_api', { target_id: id, description: '弹窗期间的 MCP 更新' })
    assert.notEqual(ui().drafts[id].description, '弹窗期间的 MCP 更新')
    assert(ui().pendingUpdates[id])
    ui().lockEditing(id, -1)
    await settle()
    assert.equal(ui().drafts[id].description, '弹窗期间的 MCP 更新')
    assert(!hasLocalEdits(id))
    ui().patchDraft(id, {})
    assert(!hasLocalEdits(id), 'no-op updates must not create false dirty state')
    console.log('PASS unsubmitted-editor locks and cancel-to-apply pending update')

    const runTarget = storage.getTarget(projectId, id)!
    const apiCase = createApiCase({ name: 'runtime-preservation' })
    runTarget.cases = [apiCase]
    storage.saveTarget(projectId, runTarget); await settle()
    const revision = ui().baselines[id].revision
    ui().patchDraft(id, { description: '运行期间继续编辑' })
    storage.saveCaseRun(projectId, id, apiCase.case_id, { status: 'passed', ran_at: '2026-11-01T00:00:00Z' })
    await settle()
    assert.equal(ui().drafts[id].description, '运行期间继续编辑')
    assert.equal(ui().drafts[id].cases![0].last_run!.status, 'passed')
    assert.equal(storage.readTargetSnapshot(projectId, id).revision, revision)
    await ui().saveTarget(id); await settle()
    assert.equal(storage.getTarget(projectId, id)!.cases![0].last_run!.status, 'passed')
    await ui().refreshProject()
    const withRun = ui().drafts[id]
    await ui().refreshProject()
    assert.equal(ui().drafts[id] === withRun, true, 'identical case results must not republish a draft')
    console.log('PASS runtime-only updates preserve local edits and do not cause definition conflicts')

    ui().patchDraft(id, { description: '拖拽后保留本地编辑' })
    await ui().reorderTargets('0', [id, other])
    await settle()
    assert.equal(ui().tabs.find(tab => tab.id === id)!.externalSource, undefined)
    assert.equal(ui().pendingUpdates[id], undefined)
    assert.equal(ui().tabs.find(tab => tab.id === id)!.dirty, true)
    await ui().saveTarget(id)
    await settle()
    assert.equal(ui().tabs.find(tab => tab.id === id)!.dirty, false)
    console.log('PASS UI reorder refreshes the baseline without false external updates')

    const originalRead = api.targets.read
    let release: (() => void) | undefined
    let capture: TargetSnapshot | undefined
    api.targets.read = async (pid, targetId, mode) => {
      if (targetId !== id || capture) return originalRead(pid, targetId, mode)
      capture = storage.readTargetSnapshot(pid, targetId)
      await new Promise<void>(resolve => { release = resolve })
      return { ok: true, data: capture! }
    }
    const first = ui().syncTargets()
    await pause()
    ui().patchDraft(id, { description: '读取期间开始输入' })
    release!(); await first
    assert.equal(ui().drafts[id].description, '读取期间开始输入')
    api.targets.read = originalRead
    await ui().loadLatest(id)
    console.log('PASS edits started during an asynchronous refresh are not overwritten')

    const start = events.length
    await call('create_api', { name: 'legacy-create', url: 'http://localhost/legacy', description: '客户端同步测试接口' })
    assert.equal(events.slice(start).filter(event => event.source === 'mcp').length, 1)
    const partialStart = events.length
    await assert.rejects(withTargetChanges('mcp', 'partial-batch', () => {
      const target = storage.getTarget(projectId, id)!
      storage.saveTarget(projectId, { ...target, description: '部分写入已完成' })
      throw new Error('later failure')
    }), /later failure/)
    await settle()
    assert(events.slice(partialStart).some(event => event.operationId === 'partial-batch'))
    assert.equal(ui().drafts[id].description, '部分写入已完成')
    console.log('PASS multiple saves coalesce and partial batch failures still publish committed changes')

    const caseId = ui().drafts[id].cases?.[0]?.case_id
    assert(caseId)
    const originalSaveChecked = api.targets.saveChecked
    api.targets.saveChecked = async (pid, target, revision, op) => {
      const result = await originalSaveChecked(pid, target, revision, op)
      storage.saveCaseRun(pid, target.target_id, caseId, { status: 'passed', ran_at: '2026-11-01T00:00:01Z' })
      await settle()
      return result
    }
    try {
      ui().patchDraft(id, { description: '保存期间运行用例' })
      await ui().saveTarget(id)
    } finally {
      api.targets.saveChecked = originalSaveChecked
    }
    assert.equal(ui().tabs.find(tab => tab.id === id)!.dirty, false)
    assert.equal(ui().drafts[id].cases![0].last_run!.status, 'passed')
    assert.equal(ui().drafts[id].cases![0].last_run!.ran_at, '2026-11-01T00:00:01Z')
    console.log('PASS runtime updates during a save do not mark the tab dirty or lose the latest run')

    const originalList = api.targets.list
    let lists = 0, reads = 0
    api.targets.list = async pid => { lists++; return originalList(pid) }
    api.targets.read = async (...args) => { reads++; return originalRead(...args) }
    try {
      const otherSummary = ui().targets.find(item => item.target_id === other)!
      ui().patchDraft(id, { url: 'https://example.invalid/edited', name: '本地新名称' })
      await ui().saveTarget(id)
      await settle()
      const echo = events.at(-1)!
      assert.equal(echo.source, 'ui')
      await ui().syncTargets(echo)
      assert.equal(lists, 0)
      assert.equal(reads, 0)
      assert.equal(ui().targets.find(item => item.target_id === other), otherSummary)
      assert.deepEqual(ui().targets, storage.listTargets(projectId))
      console.log('PASS local checked save updates one summary without re-fetching the tree or target')

      ui().closeTab(other)
      const untouched = ui().targets.find(item => item.target_id === id)
      await saveTreeEdit(await beginTreeEdit(other), { name: '树内重命名' })
      await saveTreeEdit(await beginTreeEdit(other), { description: '树内编辑说明' })
      await settle()
      assert.equal(lists, 0, 'editing an unopened target must not fetch the whole tree')
      assert.equal(reads, 2)
      assert.equal(ui().targets.find(item => item.target_id === id), untouched)
      assert.deepEqual(ui().targets, storage.listTargets(projectId))
      assert(!ui().tabs.some(tab => tab.id === other))
      api.targets.saveChecked = async (pid, payload, revision, op) => {
        await ui().openTarget(other)
        ui().patchDraft(other, { description: '等待期间的新输入' })
        return originalSaveChecked(pid, payload, revision, op)
      }
      await saveTreeEdit(await beginTreeEdit(other), { name: '同时打开' })
      await settle()
      assert.equal(ui().drafts[other].description, '等待期间的新输入')
      assert.equal(ui().pendingUpdates[other]?.target?.name, '同时打开')
      await ui().loadLatest(other)
      api.targets.saveChecked = originalSaveChecked
      console.log('PASS tree edits update one summary and protect a tab opened while saving')

      let finishRead!: () => void
      api.targets.list = async pid => {
        const captured = await originalList(pid)
        api.targets.list = originalList
        await new Promise<void>(resolve => { finishRead = resolve })
        return captured
      }
      const delayed = ui().reloadTargets()
      await pause()
      ui().patchDraft(id, { name: '旧索引不得覆盖' })
      await ui().saveTarget(id)
      finishRead()
      await delayed
      assert.deepEqual(ui().targets, storage.listTargets(projectId))

      api.targets.saveChecked = async (pid, payload, revision, op) => {
        const saved = await originalSaveChecked(pid, payload, revision, op)
        ui().patchDraft(id, { description: '保存期间的新输入' })
        await call('upsert_api', { target_id: id, description: '保存期间的外部更新' })
        return saved
      }
      ui().patchDraft(id, { description: '本次保存' })
      await ui().saveTarget(id)
      await settle()
      assert.equal(ui().drafts[id].description, '保存期间的新输入')
      assert.equal(ui().baselines[id].target!.description, '本次保存')
      assert.equal(ui().pendingUpdates[id].target!.description, '保存期间的外部更新')
      assert.equal(ui().tabs.find(tab => tab.id === id)!.externalSource, 'MCP')
      assert.equal(hasLocalEdits(id), true)
      assert.deepEqual(ui().targets, storage.listTargets(projectId))
      await ui().loadLatest(id)
      console.log('PASS late tree response and overlapping MCP edit cannot overwrite a newer draft')

      api.targets.saveChecked = async (pid, payload, revision, op) => {
        ui().closeTab(other)
        return originalSaveChecked(pid, payload, revision, op)
      }
      ui().patchDraft(other, { name: '异步保存完成时标签已关闭' })
      await ui().saveTarget(other)
      await settle()
      assert(!ui().tabs.some(tab => tab.id === other))
      assert.deepEqual(ui().targets, storage.listTargets(projectId))
      await ui().openTarget(other)
      assert.equal(ui().drafts[other].name, '异步保存完成时标签已关闭')
    } finally {
      api.targets.list = originalList
      api.targets.read = originalRead
      api.targets.saveChecked = originalSaveChecked
    }

    const modalId = await create('tree-modal')
    const edit = await beginTreeEdit(modalId)
    const patch = { name: '弹窗中的输入' }
    await call('upsert_api', { target_id: modalId, name: '第一次外部更新' })
    const firstConflict = await saveTreeEdit(edit, patch)
    assert.equal(firstConflict?.target?.name, '第一次外部更新')
    assert.equal(storage.getTarget(projectId, modalId)?.name, '第一次外部更新')
    await call('upsert_api', { target_id: modalId, description: '确认期间的更新' })
    const secondConflict = await saveTreeEdit(edit, patch, firstConflict!)
    assert.equal(secondConflict?.target?.description, '确认期间的更新')
    assert.equal(storage.getTarget(projectId, modalId)?.name, '第一次外部更新')
    assert.equal(await saveTreeEdit(edit, patch, secondConflict!), null)
    assert.equal(storage.getTarget(projectId, modalId)?.name, patch.name)
    assert.equal(storage.getTarget(projectId, modalId)?.description, '确认期间的更新')
    assert(!ui().tabs.some(tab => tab.id === modalId))
    const folder = storage.createTargetInProject(projectId, '0', 'folder')
    const desc = await beginTreeEdit(folder.target_id)
    await withTargetChanges('mcp', undefined, () => storage.saveTarget(projectId, { ...folder, description: '外部说明' }))
    await settle()
    const changed = await saveTreeEdit(desc, { description: '保留我的输入' })
    assert.equal(changed?.target?.description, '外部说明')
    await call('delete_apis', { target_ids: [folder.target_id, modalId], confirm: true })
    assert.equal((await saveTreeEdit(desc, { description: '再次保存' }, changed!))?.target, null)
    assert.equal((await saveTreeEdit(edit, patch))?.target, null)
    assert.equal(storage.getTarget(projectId, folder.target_id), null)
    await assert.rejects(beginTreeEdit(modalId), /删除/)
    console.log('PASS tree dialogs pin revisions before typing, recheck confirmation, preserve unrelated fields and reject deletion')

    const tabEdit = await beginTreeEdit(other)
    ui().lockEditing(other, 1)
    await call('upsert_api', { target_id: other, name: '已打开标签的外部更改' })
    await saveTreeEdit(tabEdit, { name: '已打开标签的弹窗输入' })
    ui().lockEditing(other, -1)
    assert.equal(ui().saveConflict?.id, other)
    assert.equal(ui().drafts[other].name, '已打开标签的弹窗输入')
    assert.equal(storage.getTarget(projectId, other)?.name, '已打开标签的外部更改')
    await ui().loadLatest(other)
    assert.equal(ui().saveConflict, null)
    assert.equal(ui().drafts[other].name, '已打开标签的外部更改')
    console.log('PASS editing an open tab retains the input in its draft and uses the existing conflict dialog')

    ui().patchDraft(id, { description: '删除后保留我' })
    await call('upsert_api', { target_id: id, description: '删除前的 MCP 更新' })
    await assert.rejects(ui().saveTarget(id), /保存冲突/)
    assert(ui().saveConflict)
    await call('delete_apis', { target_ids: [id], confirm: true })
    assert(ui().tabs.some(tab => tab.id === id))
    assert.equal(ui().pendingUpdates[id].target, null)
    assert.equal(ui().saveConflict?.snapshot.target, null)
    await ui().loadLatest(id)
    assert(ui().tabs.some(tab => tab.id === id), 'loadLatest must not discard a deleted draft')
    assert.equal(ui().drafts[id].description, '删除后保留我')
    assert.equal(ui().saveConflict?.snapshot.target, null)
    await assert.rejects(ui().saveTarget(id), /已被删除/)
    assert.equal(storage.getTarget(projectId, id), null)
    const beforeCopy = new Set(ui().tabs.map(tab => tab.id))
    await ui().saveCopy(id)
    const copyId = ui().tabs.map(tab => tab.id).find(tabId => !beforeCopy.has(tabId))
    assert(copyId)
    assert.equal(storage.getTarget(projectId, copyId!)!.description, '删除后保留我')
    await call('delete_apis', { target_ids: [other], confirm: true })
    assert(!ui().tabs.some(tab => tab.id === other))
    assert(ui().syncNotice.includes('删除'))
    console.log('PASS deletion closes clean tabs, retains dirty drafts and prevents resurrection')
    console.log('CLIENT SYNC SMOKE PASSED')
  } finally { off() }
}
main().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
