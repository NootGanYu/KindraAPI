import { app } from 'electron'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as storage from '../src/main/storage/store'
import * as drafts from '../src/main/agent/drafts'
import { writeLocal } from '../src/main/agent/store'
import { captureRequestDefinition, sendRequest } from '../src/main/request/executor'
import { nearestServerId, splitEnvironmentUrl } from '../src/shared/environmentUrl'
import { createApiCase } from '../src/shared/factories'
import { beginTreeEdit, useApp } from '../src/renderer/src/store'
import { applyRestoredTabs, connectUiSessionRecorder, flushUiSession, getProjectSession, loadUiSession } from '../src/renderer/src/session'
import type { Target } from '../src/shared/types'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-session-tabs-'))
app.setPath('userData', home)
const state = useApp.getState
const ok = <T>(data: T) => ({ ok: true as const, data })
function barrier() {
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  return { blocked, release }
}

async function run(): Promise<void> {
  await app.whenReady()
  const project = storage.ensureDefaultProject(), pid = project.project_id
  const other = storage.createProjectWithDefaults('另一个项目')
  const ids = Array.from({ length: 6 }, () => storage.createTargetInProject(pid, '0', 'api').target_id)
  const [a, b, c, d, e, f] = ids
  const opens: string[] = [], reads: string[] = []
  const summaryBatches: string[][] = []
  const canceled: string[] = [], disconnected: string[] = []
  let sessionWrites = 0
  const api = {
    session: {
      get: async () => ok({}),
      save: async () => { sessionWrites++; return ok(true) }
    },
    projects: {
      list: async () => ok(storage.listProjects()),
      rename: async (p: string, name: string) => ok(storage.renameProject(p, name)),
      ensureDefault: async () => ok(project)
    },
    mcp: { getConfig: async () => ok(storage.getMcpConfig()), status: async () => ok({}), tools: async () => ok([]) },
    settings: { get: async () => ok(storage.getSettings()) },
    paths: async () => ok(storage.getPaths()),
    envs: { list: async (p: string) => ok(storage.listEnvironments(p)) },
    http: { cancel: async (id: string) => { canceled.push(id); return ok(true) } },
    mqtt: { disconnectAll: async (p: string) => { disconnected.push(p); return ok(true) } },
    targets: {
      list: async (p: string) => ok(storage.listEditorTargets(p)),
      create: async (p: string, parent: string, type: 'api' | 'folder') => ok(storage.createTargetInProject(p, parent, type)),
      reorder: async (p: string, parent: string, ids: string[]) => ok(storage.reorderTargets(p, parent, ids)),
      draftIds: async (p: string) => ok(drafts.listEditorDraftIds(p)),
      checkSummaries: async (p: string, ids: string[]) => {
        summaryBatches.push(ids)
        return ok(storage.checkEditorSummaries(p, ids))
      },
      saveChecked: async (p: string, target: Target, revision: string) => ok(storage.saveTargetChecked(p, target, revision)),
      open: async (p: string, id: string) => {
        opens.push(id)
        return ok(drafts.readEditorTarget(p, id))
      },
      read: async (p: string, id: string, mode?: 'refresh') => {
        reads.push(id)
        return ok(mode === 'refresh' ? storage.readEditorFileSnapshot(p, id) : storage.readEditorSnapshot(p, id))
      }
    }
  }
  ;(globalThis as any).window = { api }
  await loadUiSession()
  const off = connectUiSessionRecorder()
  const original = api.targets.open
  const delay = (id: string) => {
    const gate = barrier()
    api.targets.open = async (p, requested) => {
      const snapshot = await original(p, requested)
      if (requested === id) await gate.blocked
      return snapshot
    }
    return () => { api.targets.open = original; gate.release() }
  }
  try {
    const folder = storage.createTargetInProject(pid, '0', 'folder')
    const inner = storage.createTargetInProject(pid, folder.target_id, 'folder')
    const child = storage.createTargetInProject(pid, inner.target_id, 'api')
    const sibling = storage.createTargetInProject(pid, inner.target_id, 'api')
    storage.saveTarget(pid, { ...folder, server_id: '2' })
    storage.saveTarget(pid, { ...child, url: '/users', server_id: '0' })
    const env = { ...storage.listEnvironments(pid)[0], server_list: [
      { server_id: '1', name: 'first', uri: 'https://first.invalid', sort: 1 },
      { server_id: '2', name: 'second', uri: 'https://second.invalid', sort: 2 }
    ] }
    const legacyPath = path.join(storage.getPaths().projectRoot, pid, 'apis', 'index.json')
    const modern = fs.readFileSync(legacyPath, 'utf8')
    for (const legacy of [true, false]) {
      fs.writeFileSync(legacyPath, legacy ? JSON.stringify(JSON.parse(modern), (key, v) => key === 'server_id' ? undefined : v) : modern)
      applyRestoredTabs(pid, [folder.target_id, inner.target_id, child.target_id], child.target_id)
      await state().selectProject(pid)
      const checkServer = (server = 'second') => {
        const { drafts, targets } = state()
        const draft = drafts[child.target_id]
        const serverId = nearestServerId(draft, drafts, targets)
        assert(serverId)
        const parts = splitEnvironmentUrl(draft.url!, env, serverId)
        const resolved = captureRequestDefinition(pid, draft, env).resolved.url
        assert.equal(resolved, 'https://' + server + '.invalid/users')
        assert.equal(parts.prefix + parts.path, resolved, 'inherited URL must match the executor before opening folders')
      }
      checkServer()
      await state().refreshProject()
      checkServer()
      storage.saveTarget(pid, { ...storage.getTarget(pid, child.target_id)!, server_id: '1' })
      await state().refreshProject()
      checkServer('first')
      storage.saveTarget(pid, { ...storage.getTarget(pid, child.target_id)!, server_id: '0' })
      const slowRead = barrier(), read = api.targets.read
      api.targets.read = async (...args) => { await slowRead.blocked; return read(...args) }
      const refresh = state().refreshProject()
      await new Promise<void>(resolve => setImmediate(resolve))
      slowRead.release()
      await refresh
      api.targets.read = read
      checkServer()
      await state().reorderTargets(inner.target_id, [child.target_id])
      checkServer()
      const parentFile = path.join(path.dirname(legacyPath), folder.target_id + '.json')
      const parent = fs.readFileSync(parentFile, 'utf8')
      fs.writeFileSync(parentFile, JSON.stringify({ ...JSON.parse(parent), server_id: '1' }))
      await state().refreshProject()
      checkServer('first')
      assert.equal(await state().refreshProject(), 'current')
      fs.writeFileSync(parentFile, parent)
      await state().syncTargets()
      checkServer()
      assert.deepEqual(Object.keys(state().drafts), [child.target_id])
      await state().openTarget(sibling.target_id)
      summaryBatches.length = 0
      await state().refreshProject()
      assert.deepEqual(summaryBatches, [[inner.target_id, folder.target_id]], 'siblings must share a single ancestor check')
      fs.writeFileSync(parentFile, '{broken')
      try {
        state().patchDraft(sibling.target_id, { server_id: '1' })
        const created = await state().createTarget('0', 'api')
        assert.equal(state().activeId, created.target_id)
        assert(state().targets.some(item => item.target_id === created.target_id))
        assert.equal(nearestServerId(state().drafts[created.target_id], state().drafts, state().targets), '0')
        assert.equal(nearestServerId(state().drafts[child.target_id], state().drafts, state().targets), undefined)
        assert.equal(nearestServerId(state().drafts[sibling.target_id], state().drafts, state().targets), '1')
        await assert.rejects(state().sendActive(child.target_id), /父目录/)
        await assert.rejects(state().refreshProject(), /父目录/)
      } finally { fs.writeFileSync(parentFile, parent) }
      await state().refreshProject()
      checkServer()
      console.log('PASS unreadable ancestor isolates only dependent requests and recovery restores the prefix')
      await state().selectProject(other.project_id)
    }
    opens.length = reads.length = 0
    console.log('PASS nested server inheritance, reordering and file-only edits with current and legacy indexes')

    const requests: string[] = []
    const server = http.createServer((req, res) => { requests.push(req.url!); res.end('ok') })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      assert(address && typeof address !== 'string')
      const base = 'http://127.0.0.1:' + address.port
      storage.saveEnvironment(pid, { ...env, server_list: env.server_list.map(item => ({
        ...item, uri: base + '/' + item.name
      })) })
      const target = storage.getTarget(pid, child.target_id)!
      await sendRequest(pid, target, env.env_id, { displayedPrefix: base + '/second' })
      storage.saveTarget(pid, { ...folder, server_id: '1' })
      await assert.rejects(sendRequest(pid, target, env.env_id, { displayedPrefix: base + '/second' }), /前置地址已变化/)
      assert.deepEqual(requests, ['/second/users'])
      console.log('PASS matching preview reaches the local server, changed parent blocks dispatch')
    } finally { server.close() }

    applyRestoredTabs(pid, ids, b)
    await state().selectProject(pid)
    assert.deepEqual(opens, [b], 'restore must read only the active definition')
    assert.deepEqual(state().tabs.map(tab => tab.id), ids)
    assert.deepEqual(Object.keys(state().drafts), [b])
    await state().refreshProject()
    assert.deepEqual(reads, [b])
    assert.deepEqual(opens, [b])
    const release = delay(a)
    const opening = state().openTarget(a)
    const again = state().openTarget(a)
    assert.equal(state().activeId, a)
    await assert.rejects(state().sendActive(), /草稿|读取/)
    await assert.rejects(state().saveTarget(a), /读取/)
    await state().openTarget(c)
    release()
    await Promise.all([opening, again])
    assert.equal(opens.filter(id => id === a).length, 1)
    assert.equal(state().activeId, c, 'an older read cannot take focus')
    assert(state().drafts[a] && state().drafts[c])
    console.log('PASS current tab first, placeholders, concurrent activation and duplicate reads')

    const closeRead = delay(d)
    const late = state().openTarget(d)
    state().closeTab(d)
    api.targets.open = original
    await state().openTarget(d)
    state().patchDraft(d, { name: '新会话内的输入' })
    closeRead()
    await late
    assert.equal(state().drafts[d].name, '新会话内的输入')
    const edit = await beginTreeEdit(e)
    assert.equal(edit.revision, state().baselines[e].revision)
    assert.equal(state().activeId, d)
    console.log('PASS late results ignore a reopened tab and tree edit resolves an unloaded baseline')

    const file = path.join(storage.getPaths().projectRoot, pid, 'apis', f + '.json')
    const saved = fs.readFileSync(file)
    fs.writeFileSync(file, '{broken')
    const checked = storage.checkEditorSummaries(pid, [f, a, 'removed'])
    assert.deepEqual(checked.deleted, ['removed'])
    assert.deepEqual(checked.found.map(item => item.target_id), [a])
    assert(!('request' in checked.found[0]), 'summary must omit API content')
    await state().openTarget(f)
    assert(state().tabs.find(tab => tab.id === f)?.syncError)
    assert(getProjectSession(pid).tabs.includes(f))
    assert(!state().drafts[f])
    fs.writeFileSync(file, saved)
    await state().openTarget(f)
    assert(state().drafts[f])
    assert(!state().tabs.find(tab => tab.id === f)?.syncError)
    const beforeFailure = state().drafts[f]
    fs.renameSync(file, file + '.tmp')
    assert.deepEqual(storage.checkEditorSummaries(pid, [f]).deleted, [])
    await assert.rejects(state().refreshProject(), /读取/)
    assert.equal(state().drafts[f], beforeFailure)
    assert(state().tabs.find(tab => tab.id === f)?.syncError)
    fs.renameSync(file + '.tmp', file)
    await state().refreshProject()
    assert(!state().tabs.find(tab => tab.id === f)?.syncError)
    const indexPath = path.join(path.dirname(file), 'index.json')
    const savedIndex = fs.readFileSync(indexPath, 'utf8')
    fs.writeFileSync(indexPath, 'broken')
    assert.throws(() => storage.checkEditorSummaries(pid, ['removed']), /索引/)
    await assert.rejects(state().refreshProject(), /索引/)
    assert(getProjectSession(pid).tabs.includes(f))
    fs.writeFileSync(indexPath, savedIndex)
    console.log('PASS invalid definition, temporarily missing file and broken index keep work for retry')

    state().closeTab(f)
    const finishOld = delay(f)
    const pending = state().openTarget(f)
    const openingCount = opens.length
    storage.saveTarget(pid, { ...beforeFailure, name: '加载中的修改' })
    const change = { projectId: pid, source: 'mcp' as const, operationId: 'updated',
      changes: [{ targetId: f, kind: 'definition' as const }], modelsChanged: false }
    await state().syncTargets(change)
    await state().syncTargets(change)
    finishOld()
    await pending
    assert.equal(opens.length, openingCount + 1)
    assert.equal(state().drafts[f].name, '加载中的修改')
    console.log('PASS repeated changes during an open trigger one fresh read before resolving')

    for (const manual of [true, false]) {
      state().closeTab(f)
      const release = delay(f)
      const opening = state().openTarget(f)
      const name = manual ? '手动刷新期间修改' : '聚焦时修改'
      storage.saveTarget(pid, { ...storage.getTarget(pid, f)!, name })
      const refresh = manual ? state().refreshProject() : state().syncTargets()
      release()
      await Promise.all([opening, refresh])
      assert.equal(state().drafts[f].name, name)
      assert(!state().drafts[folder.target_id])
    }
    console.log('PASS manual and focus refresh invalidate only in-flight opens without change events')

    const apiCase = createApiCase()
    storage.saveTarget(pid, { ...storage.getTarget(pid, a)!, cases: [apiCase] })
    await state().refreshProject()
    for (const dirty of [false, true]) {
      const name = dirty ? '冲突的外部版本' : '较新的定义'
      if (dirty) state().patchDraft(a, { description: '保留我的修改' })
      const baseline = state().baselines[a]
      storage.saveTarget(pid, { ...storage.getTarget(pid, a)!, name })
      const gate = barrier(), originalRead = api.targets.read
      api.targets.read = async (p, id, mode) => {
        const result = await originalRead(p, id, mode)
        if (id === b) await gate.blocked
        return result
      }
      const refresh = state().refreshProject()
      await new Promise<void>(resolve => setImmediate(resolve))
      const ran_at = dirty ? '2026-12-01' : '2026-11-01'
      storage.saveCaseRun(pid, a, apiCase.case_id, { status: 'passed', ran_at })
      await state().syncTargets({ ...change, source: 'ui', changes: [{ targetId: a, kind: 'runtime' }] })
      gate.release()
      api.targets.read = originalRead
      const result = await refresh
      assert.equal(state().drafts[a].cases![0].last_run?.ran_at, ran_at)
      if (dirty) {
        assert.equal(result, 'pending')
        assert.equal(state().pendingUpdates[a].target?.name, name)
        assert.equal(state().baselines[a], baseline)
        assert.equal(state().drafts[a].description, '保留我的修改')
      } else {
        assert.equal(state().drafts[a].name, name)
      }
    }
    console.log('PASS runtime during a slow refresh preserves newer definitions, dirty baselines and conflict notices')

    const renameGate = barrier(), listBefore = api.targets.list, readBefore = api.targets.read, envBefore = api.envs.list
    storage.saveTarget(pid, { ...storage.getTarget(pid, f)!, name: '同步时改项目名' })
    const environment = storage.listEnvironments(pid)[0]
    storage.saveEnvironment(pid, { ...environment, name: '新的环境名' })
    api.targets.list = async p => { await renameGate.blocked; return listBefore(p) }
    api.targets.read = async (...args) => { await renameGate.blocked; return readBefore(...args) }
    api.envs.list = async p => { await renameGate.blocked; return envBefore(p) }
    const renaming = state().refreshProject()
    await state().renameProject(pid, '重命名后')
    renameGate.release()
    assert.equal(await renaming, 'pending')
    api.targets.list = listBefore
    api.targets.read = readBefore
    api.envs.list = envBefore
    assert.equal(state().project?.name, '重命名后')
    assert.equal(state().drafts[f].name, '同步时改项目名')
    assert.equal(state().targets.find(item => item.target_id === f)?.name, '同步时改项目名')
    assert.equal(state().environments[0].name, '新的环境名')
    console.log('PASS same-project rename keeps pending tree, definition and environment reads valid')

    await state().selectProject(other.project_id)
    const draftFile = path.join(storage.getPaths().localRoot, 'agent/projects', pid, 'drafts', e + '.json')
    const initial = storage.readTargetSnapshot(pid, e)
    writeLocal(draftFile, { project_id: pid, target_id: e, target: { ...initial.target, name: '后台 Agent 草稿' },
      agent_owned: true, base_revision: initial.revision, updated_at: new Date().toISOString() })
    storage.saveTarget(pid, { ...initial.target!, name: '后来的外部修改' })
    applyRestoredTabs(pid, [a, e, f], a)
    await state().selectProject(pid)
    assert(state().tabs.find(tab => tab.id === e)?.dirty)
    assert(!state().drafts[e])
    await assert.rejects(state().saveTarget(e), /保存冲突/)
    assert.equal(state().activeId, a, 'save and close must not steal focus')
    assert.equal(storage.getTarget(pid, e)?.name, '后来的外部修改')
    await state().openTarget(e)
    assert.equal(state().baselines[e].revision, initial.revision)
    assert.equal(state().pendingUpdates[e].target?.name, '后来的外部修改')
    assert.equal(state().drafts[e].name, '后台 Agent 草稿')
    assert(fs.existsSync(draftFile))
    console.log('PASS background Agent draft keeps its marker, original revision and pending update')

    const releaseF = delay(f)
    const delayed = state().openTarget(f)
    await state().selectProject(other.project_id)
    api.targets.open = original
    await state().selectProject(pid)
    state().patchDraft(f, { name: '切回后新输入' })
    releaseF()
    await delayed
    assert.equal(state().drafts[f].name, '切回后新输入')
    const originalList = api.targets.list
    const gate = barrier(), started = barrier()
    canceled.length = disconnected.length = 0
    useApp.setState({ sendingId: f, sendingRequestId: 'request-before-switch' })
    api.targets.list = async p => {
      if (p === other.project_id) { started.release(); await gate.blocked }
      return originalList(p)
    }
    const slow = state().selectProject(other.project_id)
    await started.blocked
    await state().selectProject(pid)
    gate.release()
    await slow
    assert.equal(state().project?.project_id, pid)
    assert.equal(state().activeId, f)
    assert.equal(state().drafts[f].name, '切回后新输入')
    api.targets.list = async () => { throw new Error('索引被占用') }
    await assert.rejects(state().selectProject(other.project_id), /占用/)
    assert.equal(state().project?.project_id, pid)
    assert.deepEqual(canceled, [])
    assert.deepEqual(disconnected, [])
    assert.equal(state().sendingRequestId, 'request-before-switch')
    api.targets.list = originalList

    await state().selectProject(other.project_id)
    assert.deepEqual(canceled, ['request-before-switch'])
    assert.deepEqual(disconnected, [pid])
    console.log('PASS cancelled and failed switches keep HTTP and MQTT until a successful switch')
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    const incomplete = { ...index, items: index.items.filter((item: Target) => item.target_id !== c) }
    fs.writeFileSync(indexPath, JSON.stringify(incomplete))
    applyRestoredTabs(pid, [a, b, c, 'removed'], a)
    await state().selectProject(pid)
    assert.deepEqual(state().tabs.map(tab => tab.id), [a, b, c])
    state().closeTab(a)
    assert.equal(state().activeId, b)
    await state().openTarget(b)
    assert(state().drafts[b])
    fs.writeFileSync(indexPath, JSON.stringify(index))
    await state().reloadTargets()
    fs.writeFileSync(indexPath, JSON.stringify(incomplete))
    await state().reloadTargets()
    assert(state().tabs.some(tab => tab.id === c))
    fs.writeFileSync(indexPath, JSON.stringify(index))
    storage.deleteTarget(pid, c)
    await state().refreshProject()
    assert(!state().tabs.some(tab => tab.id === c))
    console.log('PASS confirm deletion against disk, keep unindexed files and activate adjacent tabs')

    await state().selectProject(other.project_id)
    const actualIndex = fs.readFileSync(indexPath)
    const large = JSON.parse(actualIndex.toString('utf8'))
    const template = large.items.find((item: Target) => item.target_id === a)
    while (large.items.length < 5000) large.items.push({ ...template, target_id: 'fixture' + large.items.length })
    fs.writeFileSync(indexPath, JSON.stringify(large))
    const gone = Array.from({ length: 59 }, (_, i) => 'removed' + i)
    applyRestoredTabs(pid, [a, ...gone], a)
    let indexReads = 0
    const readFile = fs.readFileSync
    fs.readFileSync = ((file, ...args) => {
      if (file === indexPath) indexReads++
      return readFile(file, ...args)
    }) as typeof fs.readFileSync
    try {
      await state().selectProject(pid)
      assert.deepEqual(state().tabs.map(tab => tab.id), [a])
      assert(indexReads <= 2, '59 missing tabs caused ' + indexReads + ' index reads')
      console.log('PASS 5000 entries and 59 missing tabs restored with', indexReads, 'total index reads')
      const dir = path.dirname(indexPath)
      for (const id of gone) {
        fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ ...state().drafts[a], target_id: id }))
        await state().openTarget(id)
      }
      state().patchDraft(gone[0], { name: '保留我的修改' })
      for (const id of gone) fs.unlinkSync(path.join(dir, id + '.json'))
      indexReads = 0
      assert.equal(await state().refreshProject(), 'pending')
      assert.deepEqual(state().tabs.map(tab => tab.id), [a, gone[0]])
      assert.equal(state().pendingUpdates[gone[0]].target, null)
      assert.equal(state().drafts[gone[0]].name, '保留我的修改')
      assert(indexReads <= 2, 'refresh of deleted tabs caused ' + indexReads + ' index reads')
      console.log('PASS batch removal after opening all tabs keeps dirty edits with', indexReads, 'total index reads')
    } finally {
      fs.readFileSync = readFile
      fs.writeFileSync(indexPath, actualIndex)
    }
    await state().selectProject(other.project_id)
    const many = Array.from({ length: 60 }, () => storage.createTargetInProject(pid, '0', 'api').target_id)
    for (const count of [1, 10, 30, 60]) {
      applyRestoredTabs(pid, many.slice(0, count), many[0])
      await state().selectProject(pid)
      for (const id of many.slice(1, count)) await state().openTarget(id)
      assert.equal(Object.keys(state().drafts).length, count)
      await flushUiSession()
      const savedCount = sessionWrites
      let updates = 0
      const unsubscribe = useApp.subscribe(() => { updates++ })
      const readCount = reads.length
      assert.equal(await state().refreshProject(), 'current')
      unsubscribe()
      assert.equal(reads.length - readCount, count)
      assert.equal(updates, 0, 'unchanged refresh must not publish a new store state')
      await new Promise(resolve => setTimeout(resolve, 550))
      assert.equal(sessionWrites, savedCount)
      console.log('PASS', count, 'loaded tabs, 0 store changes and 0 session writes')
      await state().selectProject(other.project_id)
    }
    await flushUiSession()
    off()
    useApp.setState(useApp.getInitialState(), true)
    const stop = connectUiSessionRecorder()
    const writesBefore = sessionWrites
    const savedFile = fs.readFileSync(indexPath)
    try {
      fs.writeFileSync(indexPath, '{broken')
      await assert.rejects(state().init(), /索引/)
      assert.equal(state().ready, false)
      assert(state().projects.some(p => p.project_id === other.project_id))
      await flushUiSession()
      assert.equal(sessionWrites, writesBefore)
      await state().init(other.project_id)
      assert.equal(state().ready, true)
      assert.equal(state().project?.project_id, other.project_id)
      assert.equal(fs.readFileSync(indexPath, 'utf8'), '{broken')
      console.log('PASS startup can open another project without writing the failed session or index')
    } finally {
      fs.writeFileSync(indexPath, savedFile)
      await flushUiSession()
      stop()
    }
  } finally { off() }
}

run().finally(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  .then(() => app.exit(0), error => { console.error(error); app.exit(1) })
