/** Compare session startup, manual refresh, switching projects and the next tab in isolated apps. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

const packaged = process.argv.includes('--packaged')
const loaded = process.argv.includes('--loaded')
const rounds = process.argv.includes('--bench') ? 20 : 1
const candidate = packaged
  ? path.resolve(process.platform === 'win32' ? 'release/win-unpacked/KindraAPI.exe' : 'release/mac-arm64/KindraAPI.app/Contents/MacOS/KindraAPI')
  : require('electron')
const programs = [{ name: 'candidate', executablePath: candidate, args: packaged ? [] : ['.'] }]
const baseline = process.argv.indexOf('--baseline')
if (baseline !== -1) programs.unshift({ name: 'baseline', executablePath: path.resolve(process.argv[baseline + 1]), args: [] })
const groups = {
  small60: ['case0', ...Array.from({ length: 59 }, (_, i) => 'case' + (i + 30))],
  mixed30: Array.from({ length: 30 }, (_, i) => 'case' + i)
}
if (loaded) {
  delete groups.mixed30
} else if (process.argv.includes('--matrix')) {
  for (const n of [1, 10, 30]) groups['small' + n] = groups.small60.slice(0, n)
  groups.mixed10 = groups.mixed30.slice(0, 10)
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-session-bench-'))
const samples = new Map()
const errors = []
let instance

async function start(program) {
  const { executablePath, args, home } = program
  instance = await _electron.launch({
    executablePath, args: [...args, '--user-data-dir=' + home],
    env: { ...process.env, HOME: home, KINDRAAPI_USER_DATA: home, KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1' }
  })
  assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), home)
  const page = await instance.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  return page
}

async function close() {
  if (instance) await instance.close()
  instance = null
}

async function seed(program) {
  const home = program.home = path.join(temp, program.name)
  const settings = program.settings = path.join(home, 'offline-data-local', 'settings')
  fs.mkdirSync(settings, { recursive: true })
  fs.writeFileSync(path.join(settings, 'docs_config.json'), '{"enabled":false}')
  const page = await start(program)
  await page.waitForSelector('.app-shell')
  const { base, target } = await page.evaluate(async () => {
    const base = (await window.api.projects.list()).data[0]
    const pid = (await window.api.projects.create('SessionCases')).data.project_id
    return { base, target: (await window.api.targets.create(pid, '0', 'api')).data }
  })
  console.log(program.name, await instance.evaluate(({ app }) => app.getVersion()), process.platform)
  await close()
  const pid = program.pid = target.project_id
  program.empty = base.name
  const dir = path.join(home, 'offline-data', pid, 'apis')
  const big = JSON.stringify({ orders: Array.from({ length: 5000 }, (_, i) => ({
    id: i, name: '订单' + i, note: 'x'.repeat(141)
  })) }, null, 2)
  assert.equal(Buffer.byteLength(big), 1082800)
  const items = []
  for (let i = 0; i < 5000; i++) {
    const id = 'case' + i
    const summary = {
      target_id: id, target_type: 'api', parent_id: '0', name: id, sort: 100 * (i + 1),
      url: 'https://example.invalid/' + id, method: 'POST', description: '', status: 1, updated_at: target.updated_at
    }
    items.push(summary)
    const body = { ...target.request.body, mode: 'json', raw_language: 'json', raw: i >= 1 && i <= 29 ? big : '{"ok":true}' }
    const row = { ...target, ...summary, request: { ...target.request, body } }
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(row))
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ project_id: pid, items }, null, 2))
}

async function ready(page, ids, active) {
  await page.waitForFunction(({ ids, active }) => {
    const url = document.querySelector('.url-input input')
    return url && !url.disabled && !url.readOnly && url.value === 'https://example.invalid/' + active &&
      document.querySelectorAll('.filetab').length === ids.length
  }, { ids, active })
  return page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())))))
}

async function selectProject(page, name) {
  await page.locator('.project-switch').evaluate(button => button.click())
  const item = page.locator('.ant-dropdown-menu-item:visible').filter({ hasText: name }).first()
  return item.evaluate(el => { const start = performance.now(); el.click(); return start })
}

async function visitAll(page, ids) {
  await page.evaluate(async ids => {
    for (const id of [...ids.slice(1), ids[0]]) {
      document.querySelector(`.filetab[data-tab-id="${id}"]`).click()
      const start = performance.now()
      while (document.querySelector('.url-input input')?.value !== 'https://example.invalid/' + id) {
        if (performance.now() - start > 10000) throw new Error('Tab failed to load ' + id)
        await new Promise(requestAnimationFrame)
      }
    }
  }, ids)
  await ready(page, ids, ids[0])
}

function writeSession(program, ids) {
  const { pid, settings } = program
  const session = { tabs: ids, activeId: ids[0], mode: '调试', route: '/apis', splitDir: 'vertical', tabUi: {} }
  fs.writeFileSync(path.join(settings, 'ui_session.json'), JSON.stringify({
    version: 1, lastProjectId: pid, window: null, projects: { [pid]: session }
  }))
}

async function quitThroughApp() {
  const closed = instance.waitForEvent('close', { timeout: 15000 })
  await instance.evaluate(({ app }) => { setTimeout(() => app.quit(), 10) })
  await closed
  instance = null
}

async function checkLockedFile(page, dir, ids) {
  const { spawn } = require('node:child_process')
  const { once } = require('node:events')
  const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f = [IO.File]::Open($env:KINDRA_TEST_API, 'Open', 'Read', 'None'); " +
    "try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }"
  ], { env: { ...process.env, KINDRA_TEST_API: path.join(dir, 'case30.json') }, timeout: 20000 })
  const closed = once(lock, 'close')
  const retry = page.getByText('重试读取', { exact: true })
  try {
    await Promise.race([once(lock.stdout, 'data'), closed.then(() => { throw new Error('Windows lock failed') })])
    await page.locator('.filetab[data-tab-id="case30"]').click()
    await retry.waitFor()
    assert.equal(await page.locator('.filetab').count(), ids.length)
    assert.equal(await page.locator('.url-input input').count(), 0)
  } finally {
    lock.stdin.end()
    await closed
  }
  await retry.click()
  await ready(page, ids, 'case30')
  console.log('PASS Windows exclusive file lock keeps the tab and retry reads the original API')
}

async function checkUi(program) {
  const { home, pid } = program
  const ids = ['case0', 'case30', 'case31', 'case32']
  const dir = path.join(home, 'offline-data', pid, 'apis')
  const file = path.join(dir, 'case31.json')
  const contents = fs.readFileSync(file)
  fs.writeFileSync(file, '{broken')
  writeSession(program, ids)
  let page = await start(program)
  await ready(page, ids, ids[0])
  if (process.platform === 'win32') await checkLockedFile(page, dir, ids)
  const tab = id => page.locator(`.filetab[data-tab-id="${id}"]`)
  await tab('case31').click()
  const retry = page.getByText('重试读取', { exact: true })
  await retry.waitFor()
  assert.equal(await page.locator('.url-input input').count(), 0)
  fs.writeFileSync(file, contents)
  await retry.click()
  await ready(page, ids, 'case31')
  const snapshot = await page.evaluate(async pid => (await window.api.targets.read(pid, 'case32')).data, pid)
  await quitThroughApp()

  const folder = path.join(home, 'offline-data-local', 'agent', 'projects', pid, 'drafts')
  fs.mkdirSync(folder, { recursive: true })
  const draft = path.join(folder, 'case32.json')
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'case32.json'), 'utf8'))
  fs.writeFileSync(draft, JSON.stringify({
    project_id: pid, target_id: 'case32', agent_owned: true, base_revision: snapshot.revision,
    target: { ...snapshot.target, name: 'Agent 未保存草稿' }, updated_at: new Date().toISOString()
  }))
  page = await start(program)
  await ready(page, ids, 'case31')
  await tab('case32').locator('.red-dot').waitFor()
  await tab('case31').click({ button: 'right' })
  await page.getByText('关闭未修改标签页', { exact: true }).click()
  await ready(page, ids.slice(2), 'case31')
  await quitThroughApp()
  assert.equal(saved().name, 'case32')
  assert.equal(JSON.parse(fs.readFileSync(draft, 'utf8')).base_revision, snapshot.revision)

  page = await start(program)
  await ready(page, ids.slice(2), 'case31')
  await tab('case32').locator('.red-dot').waitFor()
  await tab('case31').click({ button: 'right' })
  await page.getByText('关闭其他标签页', { exact: true }).click()
  await page.getByText('保存后关闭', { exact: true }).click()
  await ready(page, ['case31'], 'case31')
  await quitThroughApp()
  assert.equal(saved().name, 'Agent 未保存草稿')
  assert(!fs.existsSync(draft))
  assert.deepEqual(errors, [])
  console.log('PASS retry after corrupt JSON, quit and restart, tab menus and explicit save of an inactive Agent draft')
}

async function measure(program, ids) {
  writeSession(program, ids)
  const started = performance.now()
  const page = await start(program)
  const windowReady = Math.round(performance.now() - started)
  const navigation = Math.round(await ready(page, ids, ids[0]))
  const startup = Math.round(performance.now() - started)
  // 分开查看导航之前和页面内部的耗时。窗口连接与页面加载存在重叠。
  const launch = { startup, windowReady, beforeNavigation: startup - navigation, navigation }
  if (loaded) await visitAll(page, ids)
  const refresh = await page.evaluate(() => new Promise((resolve, reject) => {
    const start = performance.now()
    let previous = start, gap = 0
    document.querySelector('[aria-label="刷新项目"]').click()
    function check() {
      const now = performance.now()
      gap = Math.max(gap, now - previous)
      previous = now
      if (document.querySelector('.ant-message-notice')?.textContent?.includes('项目已是最新')) {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve({
          refresh: Math.round(performance.now() - start), frameGap: Math.round(gap)
        })))
      } else if (now - start > 10000) reject(new Error('No unchanged refresh acknowledgement'))
      else requestAnimationFrame(check)
    }
    check()
  }))
  if (loaded) {
    assert.deepEqual(errors, [])
    await close()
    return { ...launch, ...refresh }
  }
  await selectProject(page, program.empty)
  await page.waitForFunction(name => document.querySelector('.project-switch')?.textContent.includes(name) &&
    document.querySelectorAll('.filetab').length === 0, program.empty)
  await page.waitForTimeout(330)
  const selected = await selectProject(page, 'SessionCases')
  const switchProject = Math.round(await ready(page, ids, ids[0]) - selected)
  assert.deepEqual(await page.locator('.filetab').evaluateAll(tabs => tabs.map(t => t.dataset.tabId)), ids)
  const row = { ...launch, ...refresh, switchProject }
  if (ids.length > 1) {
    const clicked = await page.locator('.filetab').nth(1).evaluate(el => {
      const start = performance.now()
      el.click()
      return start
    })
    row.nextTab = Math.round(await ready(page, ids, ids[1]) - clicked)
  }
  assert.deepEqual(errors, [])
  await close()
  return row
}

async function run() {
  if (process.argv.includes('--check-ui')) {
    const program = programs.at(-1)
    await seed(program)
    return checkUi(program)
  }
  for (const program of programs) await seed(program)
  for (let round = rounds > 1 ? -1 : 0; round < rounds; round++) {
    for (const [group, ids] of Object.entries(groups)) {
      for (const program of round % 2 ? [...programs].reverse() : programs) {
        const row = await measure(program, ids)
        if (round < 0) continue
        const name = program.name + ' ' + group + (loaded ? '-visited' : '')
        if (!samples.has(name)) samples.set(name, [])
        samples.get(name).push(row)
      }
    }
    console.log('completed', round < 0 ? 'warmup' : round + 1)
  }
  for (const [key, rows] of samples) {
    for (const metric of Object.keys(rows[0])) {
      const values = rows.map(row => row[metric])
      const sorted = [...values].sort((a, b) => a - b)
      const p = q => sorted[Math.ceil(q * sorted.length) - 1]
      console.log(key, metric, rows.length, 'p50', p(0.5), 'p95', p(0.95), 'ms', values.join(','))
    }
  }
  console.log(loaded ? 'PASS unchanged refresh after visiting every tab'
    : 'PASS session restoration, unchanged refresh, project switching and next tab')
}

run().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  try { await close() } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }) }
})
