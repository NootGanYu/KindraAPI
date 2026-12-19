import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { createApiCase, createTarget } from '../src/shared/factories'
import { sameTargetDefinition, stableJson, targetDefinition } from '../src/shared/targetSync'
import type { Target } from '../src/shared/types'
import { importProjectFile } from '../src/main/project/importer'
import { writeApiDocumentation } from '../src/main/mcp/apiDocumentation'
import { onTargetChanges, withTargetChanges } from '../src/main/storage/changes'
import * as store from '../src/main/storage/store'

const home = process.env.KINDRA_STORAGE_SMOKE_HOME

function checkComparisons(): void {
  const target = createTarget('p', '0', 'api')
  target.cases = [createApiCase({ name: 'case' })]
  target.request!.body.raw = 'x'.repeat(1024 * 1024)
  target.custom_attributes = { first: 'one', second: 2, empty: null }
  const variants: Partial<Target>[] = [
    {}, { updated_at: 'later', version: 999, created_at: 'before' }, { source_key: undefined },
    { custom_attributes: { second: 2, first: 'one', empty: null } },
    { custom_attributes: { second: 2, first: 'one' } },
    { cases: [{ ...target.cases[0], last_run: { status: 'passed', ran_at: 'today' } }] },
    { cases: [{ ...target.cases[0], name: 'changed' }] }, { sort: -1 }, { tags: ['中文'] },
    { request: { ...target.request!, body: { ...target.request!.body, raw: target.request!.body.raw + '!' } } }
  ]
  for (const patch of variants) {
    const next = { ...target, ...patch }
    const expected = stableJson(targetDefinition(target)) === stableJson(targetDefinition(next))
    assert.equal(sameTargetDefinition(target, next), expected)
    assert.equal(sameTargetDefinition(structuredClone(next), target), expected)
  }
  console.log('PASS definition comparisons match canonical JSON for shared and cloned edits')
}

function historyFile(pid: string, id: string): string {
  return path.join(store.getPaths().localRoot, 'projects', pid, 'api_versions', id + '.json')
}

function historyFixture(target: Target, count: number): string {
  const file = historyFile(target.project_id, target.target_id)
  const versions = Array.from({ length: count }, (_, i) => ({
    version_id: 'old' + (count - i), version: count - i, signature: 'old signature',
    created_at: target.created_at, snapshot: { ...target, version: count - i, name: i ? 'name' + i : target.name },
    ...(i === count - 1 ? { label: '最早', tagged_at: target.created_at } : {})
  }))
  fs.writeFileSync(file, JSON.stringify({ target_id: target.target_id, versions }))
  return file
}

function checkVersions(pid: string): void {
  const target = store.createTargetInProject(pid, '0', 'api')
  const id = target.target_id
  const file = historyFixture(target, 100)
  const dir = file + '.d'
  const list = () => store.listTargetVersions(pid, id)
  const save = (name: string) => store.saveTarget(pid, { ...target, name })
  assert.equal(list().length, 100)
  assert.equal(store.getTargetVersion(pid, id, 'old1')!.snapshot.name, 'name99')
  assert.equal(fs.existsSync(dir), false, 'reading legacy data does not rewrite it')
  assert.equal(save(target.name).version, 100)
  assert.equal(list().length, 100, 'an obsolete signature must not create a new version')
  assert.equal(fs.existsSync(file), false)
  assert.equal(fs.readdirSync(dir).length, 101)
  const held = path.join(dir, 'snapshot-old1.json')
  fs.renameSync(held, held + '.hold')
  try {
    assert.equal(list()[99].label, '最早')
    assert.equal(store.tagTargetVersion(pid, id, 'old1', '  长期保留  ').label, '长期保留')
    assert.equal(save('v101').version, 101)
    assert.equal(save('v102').version, 102)
    assert.equal(list().length, 101)
    assert.equal(store.getTargetVersion(pid, id, 'old2'), null)
    assert(!fs.existsSync(path.join(dir, 'snapshot-old2.json')))
    assert.equal(store.getTargetVersion(pid, id, 'old99')!.snapshot.name, 'name1')
    assert.throws(() => store.getTargetVersion(pid, id, 'old1'), /ENOENT/)
  } finally { fs.renameSync(held + '.hold', held) }
  const restored = store.restoreTargetVersion(pid, id, 'old1')
  assert.equal(restored.name, 'name99')
  assert.equal(restored.version, 103)
  assert.equal(list()[0].name, restored.name)
  assert.equal(list().at(-1)?.label, '长期保留')
  store.tagTargetVersion(pid, id, 'old1', '')
  save('v104')
  assert.equal(list().length, 100)
  assert(!fs.existsSync(held))
  assert.equal(fs.readdirSync(dir).length, 101)

  // An earlier release may write a fresh single-file history on the same profile.
  const older = { ...target, name: 'legacy-client', version: 1 }
  fs.writeFileSync(file, JSON.stringify({ target_id: id, versions: [
    { version_id: 'oldAgain', version: 1, created_at: target.created_at, signature: 'old', snapshot: older }
  ] }))
  assert.equal(list()[0].name, 'legacy-client')
  assert.equal(list()[0].version, 105)
  assert.equal(save('after-rollback').version, 106)
  assert.equal(list()[1].name, 'legacy-client')
  assert.equal(store.getTargetVersion(pid, id, 'oldAgain')!.snapshot.name, older.name)
  assert.equal(new Set(list().map(item => item.version_id)).size, 100)
  assert.equal(fs.existsSync(file), false)
  console.log('PASS legacy upgrade, independent snapshots, tagging, retention, restore and old-client writes')

  const dest = store.createProjectWithDefaults('目标').project_id
  const copy = store.transferTargetToProject(pid, id, dest, 'copy')
  const copied = copy.target_ids[0]
  assert.deepEqual(store.listTargetVersions(dest, copied), list())
  assert.equal(store.restoreTargetVersion(dest, copied, 'oldAgain').target_id, copied)
  assert.equal(list()[0].name, 'after-rollback')
  const history = list()
  store.transferTargetToProject(pid, id, dest, 'move')
  assert.deepEqual(store.listTargetVersions(dest, id), history)
  assert.deepEqual(list(), [])
  store.deleteTarget(dest, id)
  assert.equal(fs.existsSync(historyFile(dest, id) + '.d'), false)
  console.log('PASS cross-project copy, move and deletion of split history')

  const folder = store.createTargetInProject(pid, '0', 'folder')
  const child = store.createTargetInProject(pid, folder.target_id, 'api')
  const original = store.listTargetVersions(pid, child.target_id)[0]
  store.saveTarget(pid, { ...child, name: '改名后' })
  const transfer = store.transferTargetToProject(pid, folder.target_id, dest, 'copy')
  const copyChild = store.listTargets(dest).find(t => transfer.target_ids.includes(t.target_id) && t.target_type === 'api')!
  const reloaded = store.restoreTargetVersion(dest, copyChild.target_id, original.version_id)
  assert.equal(reloaded.parent_id, copyChild.parent_id)
  assert.equal(store.getTarget(dest, reloaded.parent_id)?.parent_id, '0')
  assert.equal(reloaded.name, child.name)
  console.log('PASS restoring a copied child keeps its destination folder')
}

async function checkDeletion(): Promise<void> {
  const pid = store.createProjectWithDefaults('删除回滚').project_id
  const folder = store.createTargetInProject(pid, '0', 'folder')
  const legacy = store.createTargetInProject(pid, folder.target_id, 'api')
  const split = store.createTargetInProject(pid, folder.target_id, 'api')
  historyFixture(legacy, 2)
  store.saveTarget(pid, { ...split, name: '第二版' })
  const ids = [folder, legacy, split].map(t => t.target_id)
  const dir = path.join(store.resolveProjectDir(pid), 'apis')
  const index = path.join(dir, 'index.json')
  const snapshot = () => [
    fs.readdirSync(dir).sort(), fs.readFileSync(index),
    ...ids.map(id => [fs.readFileSync(path.join(dir, id + '.json')), store.listTargetVersions(pid, id)])
  ]
  const before = snapshot()
  const events: string[][] = []
  const off = onTargetChanges(event => {
    if (event.projectId === pid) events.push(event.changes.filter(change => change.kind === 'deleted').map(change => change.targetId))
  })
  const remove = () => withTargetChanges('mcp', undefined, () => store.deleteTarget(pid, folder.target_id))
  const rm = fs.rmSync, rename = fs.renameSync
  const busy = () => Object.assign(new Error('locked'), { code: 'EBUSY' })
  const directory = historyFile(pid, split.target_id) + '.d'
  let retired = ''
  try {
    for (const locked of [historyFile(pid, legacy.target_id), directory, path.join(dir, split.target_id + '.json'), index]) {
      fs.renameSync = (from, to) => {
        if (from === locked || (locked === index && to === index)) throw busy()
        rename(from, to)
      }
      fs.rmSync = (file, options) => {
        if (file === locked) throw busy()
        rm(file, options)
      }
      await assert.rejects(remove(), /locked/)
      assert.deepEqual(snapshot(), before, 'a failed delete must restore every definition and both forms of history')
      assert.deepEqual(events, [])
    }
    fs.renameSync = rename
    fs.rmSync = (file, options) => {
      if (options?.recursive && fs.existsSync(path.join(String(file), path.basename(directory)))) {
        retired = String(file)
        throw busy()
      }
      rm(file, options)
    }
    await remove()
    assert(retired && fs.existsSync(retired))
    assert.deepEqual(events, [ids])
    assert.deepEqual(store.listTargets(pid), [])
    for (const id of ids) {
      assert.equal(store.getTarget(pid, id), null)
      assert.deepEqual(store.listTargetVersions(pid, id), [])
    }
  } finally { fs.rmSync = rm; fs.renameSync = rename; off() }
  const replacement = store.saveTarget(pid, { ...split, name: '同编号新接口', parent_id: '0' })
  store.deleteTarget(pid, store.createTargetInProject(pid, '0', 'api').target_id)
  assert(!fs.existsSync(retired))
  assert.deepEqual(store.getTarget(pid, replacement.target_id), replacement)
  assert.equal(store.listTargetVersions(pid, replacement.target_id).length, 1)
  console.log('PASS recursive deletion rolls back locked histories, definitions and index, and retries committed cleanup safely')
}

function checkRestoredBindings(): void {
  const from = store.createProjectWithDefaults('来源').project_id
  const to = store.createProjectWithDefaults('接收').project_id
  const folder = store.createTargetInProject(from, '0', 'folder')
  const source = store.saveTarget(from, { ...store.createTargetInProject(from, folder.target_id, 'api'),
    name: '旧名', url: 'https://example.invalid/a', source_key: 'shared.api', server_id: 'source-only' })
  const version = store.listTargetVersions(from, source.target_id)[0].version_id
  store.saveTarget(from, { ...source, name: '新名' })
  const owner = store.saveTarget(to, { ...store.createTargetInProject(to, '0', 'api'),
    name: '现有接口', url: 'https://example.invalid/b', source_key: 'shared.api' })
  function withLockedOwner(id: string, attempt: () => void): void {
    const file = path.join(store.resolveProjectDir(to), 'apis', id + '.json')
    const read = fs.readFileSync
    const before = store.listTargets(to)
    try {
      fs.readFileSync = ((...args: Parameters<typeof read>) => {
        if (args[0] === file) throw new Error('文件被占用')
        return read(...args)
      }) as typeof read
      assert.throws(attempt, /无法核实/)
    } finally { fs.readFileSync = read }
    assert.deepEqual(store.listTargets(to), before)
  }
  for (const mode of ['copy', 'move'] as const) {
    withLockedOwner(owner.target_id, () => store.transferTargetToProject(from, folder.target_id, to, mode))
    const transfer = store.transferTargetToProject(from, folder.target_id, to, mode)
    const child = store.listTargets(to).find(t => transfer.target_ids.includes(t.target_id) && t.target_type === 'api')!
    const restored = store.restoreTargetVersion(to, child.target_id, version)
    assert.equal(restored.name, '旧名')
    assert.equal(restored.parent_id, child.parent_id)
    assert.equal(restored.source_key, undefined)
    assert.equal(restored.server_id, '0')
    const bound = store.saveTarget(to, { ...restored, source_key: mode + '.api', server_id: 'dest-only' })
    const again = store.restoreTargetVersion(to, child.target_id, version)
    assert.equal(again.source_key, bound.source_key)
    assert.equal(again.server_id, bound.server_id)
    writeApiDocumentation({ project_id: to, source_key: 'shared.api', name: mode })
    assert.equal(store.getTarget(to, owner.target_id)!.name, mode)
  }
  const previous = store.listTargetVersions(to, owner.target_id)[0].version_id
  store.saveTarget(to, { ...owner, source_key: 'renamed.key' })
  const successor = store.saveTarget(to, { ...store.createTargetInProject(to, '0', 'api'), source_key: 'shared.api' })
  withLockedOwner(successor.target_id, () => store.restoreTargetVersion(to, owner.target_id, previous))
  assert.equal(store.restoreTargetVersion(to, owner.target_id, previous).source_key, 'renamed.key')
  console.log('PASS foreign version restore keeps destination bindings and MCP upserts remain unambiguous')
  const index = path.join(store.resolveProjectDir(to), 'apis', 'index.json')
  const before = fs.readFileSync(index)
  const prior = store.readTargetSnapshot(to, owner.target_id)
  const versions = store.listTargetVersions(to, owner.target_id)
  try {
    fs.writeFileSync(index, '{')
    assert.throws(() => store.restoreTargetVersion(to, owner.target_id, previous), /索引/)
    assert.throws(() => store.saveTargetChecked(to, { ...prior.target!, name: '改名' }, prior.revision!), /索引/)
    assert.equal(fs.readFileSync(index, 'utf8'), '{')
    assert.deepEqual(store.readTargetSnapshot(to, owner.target_id), prior)
    assert.deepEqual(store.listTargetVersions(to, owner.target_id), versions)
  } finally { fs.writeFileSync(index, before) }
  console.log('PASS a damaged index stops restore and checked save before changing the definition or history')
}

function checkHistoryFailures(pid: string): void {
  const target = store.createTargetInProject(pid, '0', 'api')
  const id = target.target_id
  const file = historyFixture(target, 100)
  const original = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete original.versions[99].label
  fs.writeFileSync(file, JSON.stringify(original))
  const list = () => store.listTargetVersions(pid, id)
  const save = (name: string) => store.saveTarget(pid, { ...target, name })
  const rm = fs.rmSync
  const held = path.join(file + '.d', 'snapshot-old1.json')
  let locked = file
  try {
    fs.rmSync = (name, options) => {
      if (name === locked) throw Object.assign(new Error('busy file'), { code: 'EBUSY' })
      rm(name, options)
    }
    assert.throws(() => save('不得出现在历史中'), /busy file/)
    assert.equal(store.getTarget(pid, id)!.name, target.name)
    assert.equal(list().length, 100)
    assert.equal(list()[0].version_id, 'old100')
    locked = held
    assert.equal(save('v101').version, 101)
    assert.equal(store.getTarget(pid, id)!.name, 'v101')
    assert.equal(list().length, 100)
    assert.equal(list()[0].name, 'v101')
    assert.equal(list().at(-1)?.version_id, 'old2')
    assert(fs.existsSync(held))
  } finally { fs.rmSync = rm }
  fs.writeFileSync(file, JSON.stringify(original))
  assert.equal(list()[0].name, 'v101', 'interrupted cleanup must not promote a pruned version')
  const unrelated = path.join(file + '.d', 'snapshot-spare.json')
  fs.writeFileSync(unrelated, 'spare')
  assert.equal(save('v102').version, 102)
  assert.equal(list().at(-1)?.version_id, 'old3')
  assert(!fs.existsSync(held), 'a later save retries retired snapshots')
  assert(!fs.existsSync(file))
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'spare')
  const rename = fs.renameSync
  const apiFile = path.join(store.resolveProjectDir(pid), 'apis', id + '.json')
  try {
    fs.renameSync = (source, destination) => {
      if (destination === apiFile) throw new Error('cannot publish definition')
      rename(source, destination)
    }
    assert.throws(() => save('unpublished'), /cannot publish definition/)
  } finally { fs.renameSync = rename }
  assert.equal(list()[0].name, 'v102')
  assert.equal(store.getTarget(pid, id)!.name, 'v102')
  assert.equal(store.getTargetVersion(pid, id, 'old3')?.version, 3)
  console.log('PASS interrupted cleanup preserves committed versions and retries locked snapshots')
}

async function checkMigration(pid: string): Promise<void> {
  const t = store.createTargetInProject(pid, '0', 'api')
  const id = t.target_id
  t.request!.body.raw = 'a'.repeat(1024 * 1024)
  const file = historyFixture(t, 5)
  assert.deepEqual(await store.listEditorVersions(pid, id), store.listTargetVersions(pid, id))
  assert(fs.existsSync(file), 'opening history must not migrate it')
  const first = store.prepareTargetHistory(pid, id)
  const second = store.prepareTargetHistory(pid, id)
  // Simulate another client publishing a replacement while the worker is starting.
  historyFixture(t, 6)
  await Promise.all([first, second])
  assert.equal(store.listTargetVersions(pid, id)[0].version, 6)
  assert(fs.existsSync(file), 'superseded conversion must not replace the newer file')
  await Promise.all([store.prepareTargetHistory(pid, id), store.prepareTargetHistory(pid, id)])
  assert(!fs.existsSync(file))
  assert.equal(store.getTargetVersion(pid, id, 'old6')!.snapshot.request?.body.raw?.length, 1024 * 1024)
  assert(!fs.readdirSync(path.dirname(file)).some(f => f.includes('.stage-')))

  const other = store.createTargetInProject(pid, '0', 'api')
  const bad = historyFixture(other, 2)
  const original = fs.readFileSync(bad)
  const index = path.join(bad + '.d', 'index.json')
  const rename = fs.renameSync
  try {
    fs.renameSync = (src, dest) => {
      if (dest === index) throw new Error('index write failure')
      rename(src, dest)
    }
    assert.throws(() => store.saveTarget(pid, { ...other, name: 'not written' }), /index write failure/)
  } finally { fs.renameSync = rename }
  assert.deepEqual(fs.readFileSync(bad), original)
  assert.equal(store.listTargetVersions(pid, other.target_id).length, 2)
  assert.equal(store.getTarget(pid, other.target_id)!.name, other.name)
  const duplicate = JSON.parse(original.toString())
  duplicate.versions[1].version_id = duplicate.versions[0].version_id
  fs.writeFileSync(bad, JSON.stringify(duplicate))
  assert.throws(() => store.saveTarget(pid, other), /无效或重复/)
  fs.writeFileSync(bad, '{')
  assert.throws(() => store.saveTarget(pid, other))
  assert.equal(fs.readFileSync(bad, 'utf8'), '{')
  console.log('PASS concurrent history conversion, interrupted publication and damaged input preserve originals')
}

async function checkConcurrentEdits(pid: string): Promise<void> {
  const makeLarge = () => {
    const target = store.createTargetInProject(pid, '0', 'api')
    const revision = store.readTargetSnapshot(pid, target.target_id).revision!
    target.request!.body.raw = 'x'.repeat(1024 * 1024)
    const file = historyFixture(target, 5)
    return { target, id: target.target_id, revision, file }
  }
  const { target, id, revision, file } = makeLarge()
  const stale = await store.saveEditorTargetChecked(pid, target, 'outdated')
  assert.equal(stale.status, 'conflict')
  assert(fs.existsSync(file), 'a rejected save must not migrate history')
  const restore = store.restoreEditorVersion(pid, id, 'old3', revision)
  await withTargetChanges('mcp', undefined, () => store.saveTarget(pid, { ...target, name: 'MCP 更新' }))
  await assert.rejects(restore, /接口已更新/)
  assert.equal(store.getTarget(pid, id)!.name, 'MCP 更新')
  assert.equal(store.listTargetVersions(pid, id)[0].name, 'MCP 更新')
  const latest = store.readTargetSnapshot(pid, id).revision!
  await assert.rejects(store.restoreEditorVersion(pid, id, 'old3', revision), /接口已更新/)
  assert.equal((await store.restoreEditorVersion(pid, id, 'old3', latest)).name, 'name2')
  const corrupt = makeLarge()
  fs.appendFileSync(corrupt.file, '{')
  await assert.rejects(store.saveEditorTargetChecked(pid, corrupt.target, corrupt.revision), { name: 'SyntaxError' })
  assert(fs.existsSync(corrupt.file))
  assert(!fs.existsSync(corrupt.file + '.d'))

  for (const action of ['edit', 'delete']) {
    const other = makeLarge()
    const saving = store.saveEditorTargetChecked(pid, other.target, other.revision)
    // Retire the source while the worker is starting.
    if (action === 'delete') store.deleteTarget(pid, other.id)
    else store.saveTarget(pid, { ...other.target, name: '外部更新' })
    const outcome = await saving
    assert.equal(outcome.status, action === 'edit' ? 'conflict' : 'deleted')
    assert.equal(outcome.target?.name, action === 'edit' ? '外部更新' : undefined)
  }
  console.log('PASS concurrent edit, deletion and stale restore cannot overwrite a newer definition')
}

async function checkImports(): Promise<void> {
  const pid = store.createProjectWithDefaults('导入').project_id
  const existing = store.createTargetInProject(pid, '0', 'api')
  const count = process.argv.includes('--bench') ? 1000 : 30
  const rows = Array.from({ length: count }, (_, i) => 'query' + i)
  const samples = {
    openapi: { openapi: '3.0.0', info: { title: '接口' }, paths: Object.fromEntries(rows.map(name => [
      '/' + name, { get: { tags: ['订单'], summary: name, responses: {} } }
    ])) },
    postman: { info: { name: '接口' }, item: [{ name: '订单', item: rows.map(name => ({
      name, request: { method: 'POST', url: 'https://example.invalid/' + name }
    })) }] }
  }
  const index = path.join(store.resolveProjectDir(pid), 'apis', 'index.json')
  const read = fs.readFileSync, rename = fs.renameSync
  for (const [format, data] of Object.entries(samples)) {
    const file = path.join(app.getPath('userData'), format + '.json')
    fs.writeFileSync(file, JSON.stringify(data))
    const before = store.listTargets(pid)
    let writes = 0, reads = 0, changes = 0
    const off = onTargetChanges(event => { if (event.projectId === pid) changes += event.changes.length })
    const start = performance.now()
    try {
      fs.readFileSync = ((...args: Parameters<typeof read>) => {
        if (args[0] === index) reads++
        return read(...args)
      }) as typeof read
      fs.renameSync = (src, dest) => { if (dest === index) writes++; rename(src, dest) }
      const result = await withTargetChanges('ui', undefined, () =>
        importProjectFile({ mode: 'existing', project_id: pid, file_path: file }))
      assert.equal(result.format, format)
      assert.equal(result.api_count, count)
      assert.equal(changes, count + result.folder_count)
    } finally { off(); fs.readFileSync = read; fs.renameSync = rename }
    assert.equal(reads, 1)
    assert.equal(writes, 1)
    const ids = new Set(before.map(item => item.target_id))
    const added = store.listTargets(pid).filter(t => !ids.has(t.target_id))
    const folder = added.find(t => t.target_type === 'folder')!
    assert(folder.sort > Math.max(...before.filter(t => t.parent_id === '0').map(t => t.sort)))
    const requests = added.filter(t => t.parent_id === folder.target_id)
    assert.equal(requests.length, count)
    assert.equal(requests[0].sort, 100)
    assert.equal(requests.at(-1)!.sort, count * 100)
    assert.equal(store.listTargetVersions(pid, requests.at(-1)!.target_id).length, 1)
    console.log('PASS', format, count, 'APIs, one index read and write,', Math.round(performance.now() - start), 'ms')
  }
  const first = createTarget(pid, '0', 'api')
  const before = fs.readFileSync(index)
  assert.throws(() => store.appendImportedTargets(pid, [first, existing]), /重复/)
  assert.deepEqual(fs.readFileSync(index), before)
  assert.equal(store.getTarget(pid, first.target_id), null)
  assert.equal(store.listTargetVersions(pid, first.target_id).length, 0)
  assert.deepEqual(store.getTarget(pid, existing.target_id), existing)
  console.log('PASS failed import rolls back only its newly created files')
}

async function run(): Promise<void> {
  if (!home) throw new Error('请通过 npm run test:api-storage 启动隔离测试')
  app.setPath('userData', home)
  await app.whenReady()
  const pid = store.ensureDefaultProject().project_id
  checkComparisons()
  checkHistoryFailures(pid)
  await checkDeletion()
  checkRestoredBindings()
  checkVersions(pid)
  await checkMigration(pid)
  await checkConcurrentEdits(pid)
  await checkImports()
}

if (process.versions.electron) {
  run().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
} else {
  // Windows may keep Chromium files locked until the Electron process exits.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-storage-'))
  try {
    execFileSync(require('electron'), [__filename, '--user-data-dir=' + directory, ...process.argv.slice(2)], {
      stdio: 'inherit', env: { ...process.env, KINDRA_STORAGE_SMOKE_HOME: directory }
    })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
