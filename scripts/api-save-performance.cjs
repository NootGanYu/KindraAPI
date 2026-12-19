/** Electron save benchmark. Run after build. --bench uses 20 measured saves per case. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-save-'))
const packaged = process.argv.includes('--packaged')
const rounds = process.argv.includes('--bench') ? 20 : 2
const executablePath = packaged
  ? path.resolve(process.platform === 'win32' ? 'release/win-unpacked/KindraAPI.exe' : 'release/mac-arm64/KindraAPI.app/Contents/MacOS/KindraAPI')
  : require('electron')
let instance

// Seed an actual old-format file without first doing 100 progressively larger writes.
function seed(target) {
  const pid = target.project_id
  const dir = path.join(home, 'offline-data', pid, 'apis')
  const versions = path.join(home, 'offline-data-local', 'projects', pid, 'api_versions')
  const big = JSON.stringify({ orders: Array.from({ length: 5000 }, (_, i) => ({
    id: i, name: '订单' + i, note: 'x'.repeat(141)
  })) }, null, 2)
  console.log('JSON bytes', Buffer.byteLength(big))
  assert(Buffer.byteLength(big) >= 1024 * 1024)
  const items = []
  for (let i = 0; i < 5000; i++) {
    const id = 'item' + i
    const summary = {
      target_id: id, target_type: 'api', parent_id: '0', name: id, sort: i * 100,
      url: 'https://example.invalid/' + id, method: 'POST', description: '', status: 1, updated_at: target.updated_at
    }
    items.push(summary)
    const body = { ...target.request.body, mode: 'json', raw_language: 'json', raw: i === 1 ? big : '{"ok":true}' }
    const row = { ...target, ...summary, request: { ...target.request, body }, version: i === 1 ? 100 : 1 }
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(row))
    if (i !== 1) continue
    const file = path.join(versions, id + '.json')
    fs.mkdirSync(versions, { recursive: true })
    fs.writeFileSync(file, '{"target_id":"item1","versions":[')
    for (let version = 100; version > 0; version--) {
      const snapshot = { ...row, version, description: version === 100 ? '' : String(version) }
      fs.appendFileSync(file, JSON.stringify({
        version_id: 'old' + version, created_at: target.created_at, signature: 'legacy', version, snapshot
      }) + (version === 1 ? ']}' : ','))
    }
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ project_id: pid, items }, null, 2))
}

async function checkWindowsDeletion(page, pid) {
  if (process.platform !== 'win32') return
  const { spawn } = require('node:child_process')
  const { once } = require('node:events')
  const id = 'item3'
  const history = path.join(home, 'offline-data-local', 'projects', pid, 'api_versions', id + '.json')
  fs.writeFileSync(history, JSON.stringify({ target_id: id, versions: [] }))
  const remove = () => page.evaluate(({ pid, id }) => window.api.targets.delete(pid, id), { pid, id })
  const exists = () => page.evaluate(async ({ pid, id }) => {
    const api = window.api.targets
    return [(await api.list(pid)).data.some(item => item.target_id === id), !!(await api.get(pid, id)).data]
  }, { pid, id })
  // Real Windows sharing violation. The handle lives only for this isolated test.
  const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f = [IO.File]::Open($env:KINDRA_TEST_HISTORY, 'Open', 'Read', 'Read'); " +
    "try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }"
  ], { env: { ...process.env, KINDRA_TEST_HISTORY: history }, timeout: 20000 })
  const closed = once(lock, 'close')
  try {
    await Promise.race([once(lock.stdout, 'data'), closed.then(() => { throw new Error('Windows lock failed') })])
    const result = await remove()
    assert.equal(result.ok, false)
    assert.match(result.error, /EPERM|EBUSY|EACCES/)
    assert.deepEqual(await exists(), [true, true])
    assert(fs.existsSync(history))
  } finally {
    lock.stdin.end()
    await closed
  }
  assert.equal((await remove()).ok, true)
  assert.deepEqual(await exists(), [false, false])
  assert(!fs.existsSync(history))
  console.log('PASS Windows file lock leaves tree, definition and history intact until deletion succeeds')
}

async function checkTreeDialogs(page, pid) {
  const open = async (name, label) => {
    const row = page.locator('.tree-node').filter({ has: page.locator('.tree-node-name[title="' + name + '"]') })
    await row.hover()
    const more = row.locator('.tree-node-actions button').last()
    await more.focus()
    await more.click()
    await page.getByText(label, { exact: true }).filter({ visible: true }).last().click()
  }
  const change = async (id, patch) => page.evaluate(async ({ pid, id, patch }) => {
    const api = window.api.targets
    const target = (await api.get(pid, id)).data
    const result = await api.save(pid, { ...target, ...patch })
    if (!result.ok) throw new Error(result.error)
  }, { pid, id, patch })
  const read = id => page.evaluate(async ({ pid, id }) => (await window.api.targets.get(pid, id)).data, { pid, id })
  const dialog = page.locator('.ant-modal:visible')
  await open('item2', '编辑')
  const input = dialog.getByPlaceholder('名称')
  await input.fill('本地输入')
  await change('item2', { name: '外部修改' })
  await dialog.locator('.ant-alert-info').filter({ hasText: '编辑期间' }).waitFor()
  assert.equal(await input.inputValue(), '本地输入')
  await dialog.locator('.ant-modal-footer .ant-btn-primary').click()
  await dialog.locator('.ant-alert').filter({ hasText: '外部修改' }).waitFor()
  assert.equal(await input.inputValue(), '本地输入')
  assert.equal((await read('item2')).name, '外部修改')
  await change('item2', { name: '确认前再次修改', description: '保留此字段' })
  await dialog.getByText('确认覆盖名称').click()
  await dialog.locator('.ant-alert').filter({ hasText: '确认前再次修改' }).waitFor()
  assert.equal((await read('item2')).name, '确认前再次修改')
  await dialog.getByText('确认覆盖名称').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await read('item2')).name, '本地输入')
  assert.equal((await read('item2')).description, '保留此字段')

  const folder = await page.evaluate(async pid => (await window.api.targets.create(pid, '0', 'folder')).data, pid)
  await change(folder.target_id, { name: '说明测试目录', sort: -1, description: '<p>原始说明</p>' })
  await open('说明测试目录', '编辑说明')
  const editor = dialog.locator('.api-desc-editor[contenteditable]')
  await editor.filter({ hasText: '原始说明' }).waitFor()
  await editor.focus()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText('A')
  await change(folder.target_id, { description: '<img alt="外部图片">' })
  await dialog.locator('.ant-alert-info').filter({ hasText: '编辑期间' }).waitFor()
  await dialog.locator('.ant-modal-close').click()
  await dialog.locator('.ant-alert-warning').filter({ hasText: '含图片' }).waitFor()
  await editor.focus()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Backspace')
  assert.equal(await editor.innerHTML(), '<p>原始说明</p>')
  await dialog.getByText('确认覆盖说明').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await read(folder.target_id)).description, '<p>原始说明</p>')
  console.log('PASS explicit confirmation writes the original description even after reverting input, and warns about images')

  await open('说明测试目录', '编辑说明')
  await editor.fill('这段文字需要保留')
  await change(folder.target_id, { description: '目录外部说明' })
  await dialog.locator('.ant-modal-close').click()
  await dialog.locator('.ant-alert').filter({ hasText: '目录外部说明' }).waitFor()
  assert.equal(await editor.innerText(), '这段文字需要保留')
  assert.equal((await read(folder.target_id)).description, '目录外部说明')
  await page.evaluate(({ pid, id }) => window.api.targets.delete(pid, id), { pid, id: folder.target_id })
  await dialog.locator('.ant-alert-info').filter({ hasText: '已被删除' }).waitFor()
  await dialog.getByText('确认覆盖说明').click()
  await dialog.locator('.ant-alert-warning').filter({ hasText: '已被删除' }).waitFor()
  assert.equal(await editor.innerText(), '这段文字需要保留')
  assert.equal(await read(folder.target_id), null)
  await dialog.getByText('放弃输入').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.filetab').count(), 2)
  assert.match(await page.locator('.filetab.active').innerText(), /item1/)
  console.log('PASS tree rename and description dialogs retain typed input on repeated conflicts and deletion')
}

async function checkVersionDrawer(page) {
  // Hold A's IPC response until B is visible. Only this isolated test process
  // uses the controlled handler, after all real storage calls have completed.
  await instance.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('target:versions:list')
    ipcMain.handle('target:versions:list', async (_event, pid, id) => {
      if (id === 'item1') await new Promise(resolve => { globalThis.releaseHistory = resolve })
      return { ok: true, data: [{ version_id: id, version: 1, name: id, created_at: new Date().toISOString() }] }
    })
  })
  const openHistory = async () => {
    await page.locator('button.mini:has(.anticon-more)').first().click()
    await page.getByText('版本管理', { exact: true }).click()
  }
  await openHistory()
  await page.locator('.version-loading').waitFor()
  await page.locator('.version-drawer .ant-drawer-close').click()
  await page.locator('.version-loading').waitFor({ state: 'hidden' })
  await page.locator('.tree-node-name').filter({ hasText: /^item0$/ }).first().click()
  await page.locator('.filetab.active').filter({ hasText: 'item0' }).waitFor()
  await openHistory()
  await page.locator('.version-name').filter({ hasText: /^item0$/ }).waitFor()
  await instance.evaluate(() => globalThis.releaseHistory())
  await page.evaluate(async () => {
    await window.api.app.version()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.deepEqual(await page.locator('.version-name').allTextContents(), ['item0'])
  console.log('PASS a late version list cannot replace the visible target history')
}

async function run() {
  const settings = path.join(home, 'offline-data-local/settings')
  fs.mkdirSync(settings, { recursive: true })
  fs.writeFileSync(path.join(settings, 'docs_config.json'), '{"enabled":false}')
  instance = await _electron.launch({
    executablePath, args: [...(packaged ? [] : ['.']), '--user-data-dir=' + home],
    env: { ...process.env, HOME: home, KINDRAAPI_USER_DATA: home, KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1' }
  })
  assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), home)
  const page = await instance.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(15000)
  await page.waitForSelector('.app-shell')
  await page.locator('.rail-btn').filter({ hasText: 'APIs' }).click()
  const target = await page.evaluate(async () => {
    const pid = (await window.api.projects.list()).data[0].project_id
    return (await window.api.targets.create(pid, '0', 'api')).data
  })
  seed(target)
  await page.getByLabel('刷新接口树').click()
  const pid = target.project_id
  for (const id of ['item0', 'item1']) {
    await page.locator('.tree-node-name').filter({ hasText: new RegExp('^' + id + '$') }).first().click()
    await page.waitForFunction(id => document.querySelector('.url-input input')?.value.endsWith('/' + id), id)
    if (id === 'item1') {
      const old = await page.evaluate(async pid => (await window.api.targets.versions.list(pid, 'item1')).data, pid)
      assert.equal(old.length, 100)
      assert.equal(old[0].version_id, 'old100')
      assert(fs.existsSync(path.join(home, 'offline-data-local', 'projects', pid, 'api_versions', 'item1.json')))
    }
    const times = []
    for (let i = 0; i <= rounds; i++) {
      const url = 'https://example.invalid/' + id + '/' + i
      const input = page.locator('.url-input input')
      await input.fill(url)
      await input.blur()
      await page.locator('.filetab.active .red-dot').waitFor()
      // Measure the real button cycle from the click to completion, including the renderer and IPC.
      const { elapsed, replies } = await page.evaluate(probe => new Promise((resolve, reject) => {
        let replies = 0
        // The application must keep servicing independent IPC during a large conversion.
        const ping = async () => {
          if ((await window.api.app.version()).ok) replies++
        }
        const interval = probe ? setInterval(ping, 50) : null
        const button = document.querySelector('.save-btn')
        const timer = setTimeout(() => {
          clearInterval(interval)
          observer.disconnect()
          reject(new Error(document.querySelector('.ant-message-error')?.textContent || 'save timed out'))
        }, 15000)
        const observer = new MutationObserver(() => {
          if (button.disabled || document.querySelector('.filetab.active .red-dot')) return
          observer.disconnect()
          clearTimeout(timer)
          clearInterval(interval)
          resolve({ elapsed: performance.now() - start, replies })
        })
        observer.observe(button, { attributes: true, attributeFilter: ['disabled'] })
        const start = performance.now()
        button.click()
      }), id === 'item1' && i === 0)
      if (i) times.push(elapsed)
      else {
        console.log(id, 'first save', Math.round(elapsed), 'ms', 'other IPC replies', replies)
        if (id === 'item1' && elapsed > 400) assert(replies >= 2, 'main process blocked during conversion')
      }
      assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'offline-data', pid, 'apis', id + '.json'))).url, url)
    }
    times.sort((a, b) => a - b)
    const p = q => Math.round(times[Math.ceil(times.length * q) - 1])
    console.log(id, 'saves', times.length, 'p50', p(0.5), 'p95', p(0.95), 'ms', times.map(Math.round).join(','))
    const history = await page.evaluate(async ({ pid, id }) => (await window.api.targets.versions.list(pid, id)).data, { pid, id })
    assert.equal(history.length, id === 'item1' ? 100 : rounds + 1)
    assert.equal(history[0].url, 'https://example.invalid/' + id + '/' + rounds)
    if (id === 'item1') {
      const count = await page.evaluate(async pid => {
        const old = await window.api.targets.versions.get(pid, 'item1', 'old99')
        return JSON.parse(old.data.snapshot.request.body.raw).orders.length
      }, pid)
      assert.equal(count, 5000)

      const body = page.getByRole('textbox', { name: '请求 Body', exact: true })
      await body.focus()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.insertText(',"修改末尾":true')
      await page.locator('.filetab.active .red-dot').waitFor()
      await page.locator('.save-btn').click()
      await page.locator('.filetab.active .red-dot').waitFor({ state: 'hidden' })
      const saved = await page.evaluate(async pid => {
        const versions = window.api.targets.versions
        const latest = (await versions.list(pid, 'item1')).data[0]
        const entry = (await versions.get(pid, 'item1', latest.version_id)).data
        const raw = JSON.parse(entry.snapshot.request.body.raw)
        return [raw.orders.length, raw.修改末尾, latest.version]
      }, pid)
      assert.deepEqual(saved, [5000, true, 102 + rounds])
    }
  }
  await checkWindowsDeletion(page, pid)
  await checkTreeDialogs(page, pid)
  await checkVersionDrawer(page)
  assert.deepEqual(errors, [])
  console.log('PASS API editor save, persisted URLs, old history and retention')
}

run().catch(e => { console.error(e); process.exitCode = 1 }).finally(async () => {
  if (instance) {
    await instance.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await instance.close().catch(() => {})
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})
