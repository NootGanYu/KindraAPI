import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-ui-session-'))
const resultFile = path.join(os.tmpdir(), 'kindra-ui-session-store-smoke.result')
app.setPath('userData', userData)

function sessionFile(): string {
  return path.join(userData, 'offline-data-local', 'settings', 'ui_session.json')
}

function finish(ok: boolean, detail: string): void {
  try {
    fs.writeFileSync(resultFile, ok ? `PASS\n${detail}` : `FAIL\n${detail}`, 'utf8')
  } catch {
    // ignore
  }
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}\n${detail}\n`)
  // Electron 仍持有 userData 目录，清理是尽力而为，不能影响退出码。
  try {
    fs.rmSync(userData, { recursive: true, force: true })
  } catch {
    // ignore
  }
  app.exit(ok ? 0 : 1)
}

app.whenReady().then(async () => {
  try {
    const store = await import('../src/main/storage/store')
    const shared = await import('../src/shared/uiSession')
    const { createDefaultProjectSession, createEmptyUiSession } = shared

    // 首次启动：创建默认项目。
    const project = store.ensureDefaultProject()
    assert.equal(store.ensureDefaultProject().project_id, project.project_id)

    // 写入项目工作现场。
    const patch = {
      ...createDefaultProjectSession(),
      tabs: ['t1', 't2'],
      activeId: 't2',
      mode: '设计',
      splitDir: 'horizontal' as const,
      route: '/mqtt',
      expanded: ['f1'],
      treeScrollTop: 120,
      tabUi: { t1: { requestTab: 'Body', responseTab: '响应示例', viewMode: 'raw' } }
    }
    store.saveUiSessionProject({
      projectId: project.project_id,
      lastProjectId: project.project_id,
      patch
    })
    let session = store.getUiSession()
    assert.equal(session.lastProjectId, project.project_id)
    const savedProject = session.projects[project.project_id]
    assert.deepEqual(savedProject.tabs, ['t1', 't2'])
    assert.equal(savedProject.activeId, 't2')
    assert.equal(savedProject.mode, '设计')
    assert.equal(savedProject.splitDir, 'horizontal')
    assert.equal(savedProject.route, '/mqtt')
    assert.deepEqual(savedProject.expanded, ['f1'])
    assert.equal(savedProject.treeScrollTop, 120)
    assert.equal(savedProject.tabUi.t1?.requestTab, 'Body')

    // 窗口状态同文件保存。
    store.saveUiWindowState({ width: 1300, height: 900, x: 40, y: 50, maximized: true })
    assert.deepEqual(store.getUiSession().window, {
      width: 1300,
      height: 900,
      x: 40,
      y: 50,
      maximized: true
    })

    // 新项目被设为上次项目后，ensureDefaultProject 应优先返回它。
    const second = store.createProjectWithDefaults('项目 B')
    store.saveUiSessionProject({
      projectId: second.project_id,
      lastProjectId: second.project_id,
      patch: { ...createDefaultProjectSession(), tabs: ['x1'], activeId: 'x1' }
    })
    assert.equal(store.ensureDefaultProject().project_id, second.project_id)

    // 删除项目时清理其会话与上次项目指针。
    store.deleteProject(second.project_id)
    session = store.getUiSession()
    assert.equal(session.projects[second.project_id], undefined)
    assert.equal(session.lastProjectId, null)
    assert.deepEqual(session.projects[project.project_id].tabs, ['t1', 't2'])

    // 文件损坏时按默认值容错。
    fs.writeFileSync(sessionFile(), '{ not json', 'utf8')
    assert.deepEqual(store.getUiSession(), createEmptyUiSession())

    // 写路径不能把读取失败当作空会话：损坏文件先备份，再重建。
    store.saveUiSessionProject({
      projectId: project.project_id,
      lastProjectId: project.project_id,
      patch: { ...createDefaultProjectSession(), tabs: ['r1'], activeId: 'r1' }
    })
    assert.ok(
      fs.readdirSync(path.dirname(sessionFile())).some((name) =>
        name.startsWith('ui_session.json.corrupt-')
      ),
      'corrupt session should be backed up before rewrite'
    )
    session = store.getUiSession()
    assert.deepEqual(session.projects[project.project_id].tabs, ['r1'])

    // 保存旧项目现场时可单独指定“上次项目”，供切换项目时立即指向新项目。
    const third = store.createProjectWithDefaults('项目 C')
    store.saveUiSessionProject({
      projectId: third.project_id,
      lastProjectId: third.project_id,
      patch: createDefaultProjectSession()
    })
    store.saveUiSessionProject({
      projectId: project.project_id,
      lastProjectId: third.project_id,
      patch: { ...createDefaultProjectSession(), tabs: ['t1', 't2'], activeId: 't2' }
    })
    session = store.getUiSession()
    assert.equal(session.lastProjectId, third.project_id)
    assert.equal(session.projects[project.project_id].activeId, 't2')

    // 读取错误（非文件缺失）时不得写回空会话：本次写入应失败且原文件不变。
    const beforeUnreadable = fs.readFileSync(sessionFile(), 'utf8')
    fs.chmodSync(sessionFile(), 0o000)
    try {
      assert.throws(() =>
        store.saveUiSessionProject({
          projectId: project.project_id,
          lastProjectId: project.project_id,
          patch: createDefaultProjectSession()
        })
      )
    } finally {
      fs.chmodSync(sessionFile(), 0o600)
    }
    assert.equal(fs.readFileSync(sessionFile(), 'utf8'), beforeUnreadable)

    finish(true, 'ui-session-store-smoke: all assertions passed')
  } catch (error) {
    finish(false, error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error))
  }
})
