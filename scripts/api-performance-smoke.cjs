/** Run after npm run build. --bench warms up then measures 20 times. --tree-1500 repeats the smaller tree baseline. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-api-performance-'))
const bench = process.argv.includes('--bench')
const treeOnly = process.argv.includes('--tree-1500')
const size = treeOnly ? 1500 : 5000
const packaged = process.argv.includes('--packaged')
const executablePath = packaged
  ? path.resolve(process.platform === 'win32' ? 'release/win-unpacked/KindraAPI.exe' : 'release/mac-arm64/KindraAPI.app/Contents/MacOS/KindraAPI')
  : require('electron')
const orders = count => JSON.stringify({ code: 200, orders: Array.from({ length: count }, (_, i) => ({
  id: i, name: 'item' + i, price: 1.25, active: true, data: { city: '北京', key: 'order/' + i }, note: 'x'.repeat(35)
})) })
const big = orders(6000)
const live = orders(3000)
const wide = JSON.stringify(Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['field_' + i, i])))
const single = JSON.stringify({ message: 'a'.repeat(870000) })
const scenarios = [
  ['大请求', big], ['大示例', null, big], ['多字段', null, wide], ['实时返回'], ['单行长字符串', single], ['多请求字段', wide]
]
const samples = new Map()
const errors = []
let instance, page, hits = 0
const server = http.createServer((req, res) => {
  hits++
  req.resume()
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(live)
})

async function measure(name, event, action) {
  await page.evaluate(event => {
    window.nextPaint = new Promise(resolve => {
      window.addEventListener(event, () => {
        const start = performance.now()
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)))
      }, { once: true, capture: true })
    })
  }, event)
  await action()
  const ms = await page.evaluate(() => window.nextPaint)
  if (!samples.has(name)) samples.set(name, [])
  samples.get(name).push(ms)
}

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const settings = path.join(home, 'offline-data-local/settings')
  fs.mkdirSync(settings, { recursive: true })
  fs.writeFileSync(path.join(settings, 'docs_config.json'), '{"enabled":false}')
  instance = await _electron.launch({
    executablePath, args: [...(packaged ? [] : ['.']), '--user-data-dir=' + home],
    env: { ...process.env, HOME: home, KINDRAAPI_USER_DATA: home, KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1' }
  })
  assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), home)
  await instance.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.copied = text } })
  page = await instance.firstWindow()
  page.setDefaultTimeout(9000)
  page.on('pageerror', err => errors.push(err.message.slice(0, 150)))
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 230)) })
  await page.waitForSelector('.app-shell')
  await page.locator('.rail-btn').filter({ hasText: 'APIs' }).click()
  const target = await page.evaluate(async () => {
    const pid = (await window.api.projects.list()).data[0].project_id
    return (await window.api.targets.create(pid, '0', 'api')).data
  })
  const dir = path.join(home, 'offline-data', target.project_id, 'apis')
  const items = []
  function add(id, parent, name, request, response) {
    const folder = id.startsWith('folder')
    const summary = {
      target_id: id, parent_id: parent, name, sort: items.length * 100, method: folder ? '' : 'POST',
      target_type: folder ? 'folder' : 'api', description: '', status: 1, updated_at: target.updated_at,
      url: folder ? '' : 'http://127.0.0.1:' + server.address().port + '/api/order/' + id
    }
    items.push(summary)
    const body = { ...target.request.body, raw: request || '{"id":1}', mode: 'json', raw_language: 'json' }
    const example = response ? [{ example_id: 'e1', expect: { name: '成功', code: 200, content_type: 'application/json' }, raw: response, headers: [], field_docs: [] }] : []
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ ...target, ...summary,
      request: folder ? undefined : { ...target.request, body }, response: folder ? undefined : { example } }))
  }
  for (let i = 0; i < size; i++) {
    const folder = 'folder' + Math.floor(i / 50)
    if (i % 50 === 0) add(folder, '0', folder)
    add('id' + i, folder, ...(scenarios[i] || ['订单' + i]))
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ project_id: target.project_id, items }))
  await page.getByLabel('刷新接口树').click()
  const names = page.locator('.tree-node-name')
  await names.filter({ hasText: '大请求' }).first().waitFor()
  assert(await names.count() < 100, 'tree mounted off-screen rows')
  const search = page.locator('.tree-search input')
  for (let i = 0; i < (bench ? 21 : 2); i++) {
    await search.fill('no-matches')
    await measure('search ' + size, 'input', () => search.fill('/API/'))
    assert(await names.count() > 2 && await names.count() < 100)
    await measure('all hits ' + size, 'input', () => search.fill('order'))
    assert(await names.count() > 2 && await names.count() < 100)
    await search.fill('订单' + (size - 1))
    assert.equal(await names.count(), 2)
    await measure('clear ' + size, 'input', () => search.fill(''))
  }
  const holder = page.locator('.tree-scroll .ant-tree-list-holder')
  const lastName = '订单' + (size - 1)
  const lastItem = names.filter({ hasText: lastName })
  await holder.evaluate(el => { el.scrollTop = el.scrollHeight })
  await lastItem.waitFor()
  await search.fill('大请求')
  await names.filter({ hasText: '大请求' }).waitFor()
  await search.fill('')
  await lastItem.waitFor()
  await lastItem.click()
  await page.waitForFunction(id => document.querySelector('.url-input input')?.value.endsWith(id), 'id' + (size - 1))
  await holder.evaluate(el => { el.scrollTop = 0 })
  await names.filter({ hasText: '大请求' }).waitFor()
  const collapse = page.locator('.tree-all button').last()
  await collapse.click()
  await names.filter({ hasText: '大请求' }).waitFor({ state: 'hidden' })
  await page.locator('.tree-search-filter').click()
  await page.getByRole('menuitem', { name: '仅接口' }).click()
  await search.focus()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'dingdan', selectionStart: 7, selectionEnd: 7 })
  await cdp.send('Input.insertText', { text: lastName })
  await cdp.detach()
  await names.filter({ hasText: lastName }).waitFor()
  assert.equal(await names.count(), 2, 'API filter must preserve the folder path')
  await search.fill('')
  await page.locator('.tree-search-filter').click()
  await page.getByRole('menuitem', { name: '全部', exact: true }).click()
  assert.equal(await names.filter({ hasText: '大请求' }).count(), 0, 'clearing search must restore collapsed folders')
  await collapse.click()
  await names.filter({ hasText: '大请求' }).waitFor()
  await search.pressSequentially('order')
  assert(await names.count() > 2)
  await search.fill('post')
  assert(await names.count() > 2)
  await search.fill('')
  if (!treeOnly) {
    const small = page.getByRole('textbox', { name: '请求 Body', exact: true })
    await small.fill(big)
    assert.equal(await small.inputValue(), big, 'full text survives a large paste')
    await small.blur()
    await page.locator('.json-body-input .cm-content').waitFor()
    await small.press('ControlOrMeta+a')
    await page.keyboard.insertText('{"id":1}')
    await small.blur()
    await page.locator('.json-body-input textarea').waitFor()
    assert.equal(JSON.parse(await small.inputValue()).id, 1)
  }
  const mode = text => page.locator('.mode-row .segmented').getByText(text, { exact: true })
  for (const [index, [name]] of (treeOnly ? [] : scenarios).entries()) {
    console.log('checking', name)
    await search.fill(name)
    await names.filter({ hasText: name }).click()
    await page.waitForFunction(id => document.querySelector('.url-input input')?.value.endsWith(id), 'id' + index)
    await search.fill('')
    if (name === '大示例' || name === '多字段') {
      await page.locator('.resp-tabs').getByRole('tab', { name: '响应示例' }).click()
      await page.locator('.debug-response-code').waitFor()
    }
    if (name === '实时返回') {
      await page.locator('.send-btn').click()
      await page.locator('.debug-response-code').waitFor()
      assert.equal(hits, 1)
    }
    for (let i = 0; i < (bench ? 21 : 2); i++) {
      await measure(name + ' design', 'click', () => mode('设计').click())
      await page.locator('.design-editor').waitFor()
      assert.equal(await page.locator('.json-field-compact .field-value-json').count(), 0)
      if ((name === '多字段' || name === '多请求字段') && i === 0) {
        const request = name === '多请求字段'
        const table = page.locator((request ? '.request-pane' : '.design-response') + ' .json-field-table')
        const mounted = await table.locator('.json-field-row').count()
        assert(mounted > 0 && mounted < 80, 'mounted fields: ' + mounted)
        await table.evaluate(el => { el.scrollTop = el.scrollHeight })
        const last = table.locator('.json-field-row').filter({ hasText: 'field_299' })
        await last.locator('textarea[placeholder="字段含义"]').fill('最后一项')
        await table.evaluate(el => { el.scrollTop = 0 })
        await table.locator('.json-field-row').filter({ hasText: 'field_0' }).waitFor()
        await page.locator('.save-btn').click()
        await page.waitForFunction(async ({ pid, id, request }) => {
          const data = (await window.api.targets.get(pid, id)).data
          const model = request ? data.request.body : data.response.example[0]
          return model.field_docs?.some(doc => doc.pointer === '/field_299' && doc.description === '最后一项')
        }, { pid: target.project_id, id: 'id' + index, request })
      }
      await measure(name + ' debug', 'click', () => mode('调试').click())
      await page.locator('.api-debug-toolbar').waitFor()
    }
    if (name === '大请求') {
      const input = page.getByRole('textbox', { name: '请求 Body', exact: true })
      assert(await page.locator('.json-body-input span').count() < 3000)
      await input.focus()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText('x')
      await page.locator('.json-error').click()
      assert.equal(await page.evaluate(() => window.getSelection().toString()), 'x')
      await page.keyboard.press('ControlOrMeta+z')
      await page.locator('.json-error').waitFor({ state: 'hidden' })
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.insertText(',"changed":"已编辑"')
      await mode('设计').click()
      await mode('调试').click()
      await input.focus()
      await page.keyboard.press('ControlOrMeta+End')
      await page.waitForFunction(() => document.querySelector('.json-body-input')?.textContent.includes('order/5999'))
      await page.locator('.debug-body-toolbar').getByRole('button', { name: '复制' }).click()
      const expected = JSON.stringify({ ...JSON.parse(big), changed: '已编辑' }, null, 2)
      assert(await instance.evaluate((_, text) => globalThis.copied === text, expected))
      await page.locator('.save-btn').click()
      await page.waitForFunction(async pid => {
        const saved = (await window.api.targets.get(pid, 'id0')).data
        return JSON.parse(saved.request.body.raw).changed === '已编辑'
      }, target.project_id)
    }
    if (name === '大示例' || name === '实时返回') {
      const response = page.locator('.debug-response-code')
      assert(await response.locator('span').count() < 3000)
      await page.getByRole('button', { name: '搜索响应', exact: true }).click()
      const query = page.getByRole('textbox', { name: '搜索响应内容' })
      await query.fill('x'.repeat(40000))
      await query.fill('item')
      await query.press('Shift+Enter')
      await response.locator('mark.current').waitFor()
      assert.equal(await page.locator('.debug-response-search [aria-live]').textContent(),
        name === '大示例' ? '5000/5000+' : '3000/3000')
      const needle = name === '大示例' ? 'item5999' : 'item2999'
      await query.fill(needle)
      const current = response.locator('mark.current').filter({ hasText: needle })
      await current.waitFor()
      assert.equal(await current.textContent(), needle)
      await page.waitForFunction(() => {
        const view = document.querySelector('.debug-response-code .cm-scroller')
        const mark = view.querySelector('mark.current')
        if (!mark || !view.scrollTop) return false
        const rect = mark.getBoundingClientRect(), panel = view.getBoundingClientRect()
        return rect.top >= panel.top && rect.bottom <= panel.bottom
      })
      await response.locator('.cm-scroller').evaluate(el => new Promise(resolve => requestAnimationFrame(() => {
        el.scrollTop = 0
        resolve()
      })))
      await current.waitFor({ state: 'hidden' })
      await query.press('Enter')
      await current.waitFor()
      await page.getByRole('button', { name: '换行展示' }).click()
      const original = name === '大示例' ? big : live
      const file = path.join(home, name + '.json')
      await instance.evaluate(({ session }, file) => {
        globalThis.download = new Promise(resolve => {
          const timer = setTimeout(() => resolve('timeout'), 9000)
          session.defaultSession.once('will-download', (_, item) => {
            item.setSavePath(file)
            item.once('done', (_, status) => { clearTimeout(timer); resolve(status) })
          })
        })
      }, file)
      await page.getByRole('button', { name: '下载响应', exact: true }).click()
      assert.equal(await instance.evaluate(() => globalThis.download), 'completed')
      assert(fs.readFileSync(file, 'utf8') === original)
      await page.getByRole('button', { name: '复制响应体' }).click()
      assert(await instance.evaluate((_, expected) => globalThis.copied === expected, original))
      await page.getByRole('button', { name: '原生', exact: true }).click()
      await current.waitFor()
      await page.getByRole('button', { name: '关闭搜索' }).click()
      await response.locator('.json-code-string').filter({ hasText: needle }).waitFor()
      assert(await response.locator('span').count() < 3000)
      if (name === '大示例') {
        await mode('设计').click()
        await page.locator('.design-body-toolbar').getByText('示例', { exact: true }).click()
        const input = page.getByRole('textbox', { name: '响应示例 JSON' })
        await input.focus()
        await page.keyboard.press('ControlOrMeta+End')
        await page.keyboard.press('ArrowLeft')
        await page.keyboard.insertText(',"edited":true')
        await page.locator('.save-btn').click()
        await page.waitForFunction(async pid => {
          const saved = (await window.api.targets.get(pid, 'id1')).data
          const example = JSON.parse(saved.response.example[0].raw)
          return example.edited && example.orders.length === 6000
        }, target.project_id)
        await mode('调试').click()
      }
    }
  }
  assert.equal(hits, treeOnly ? 0 : 1)
  assert.deepEqual(errors, [])
  for (const [name, times] of samples) {
    const measured = times.slice(1).sort((a, b) => a - b)
    const percentile = p => Math.round(measured[Math.ceil(measured.length * p) - 1])
    console.log(name, measured.length, 'p50', percentile(.5), 'p95', percentile(.95), 'ms',
      bench ? measured.map(Math.round).join(',') : '')
  }
  console.log(treeOnly ? 'PASS API tree' : 'PASS API tree, request, large examples, wide field table and loopback response')
}

run().catch(error => { console.error(String(error.stack).slice(0, 1200), errors); process.exitCode = 1 }).finally(async () => {
  if (instance) {
    await instance.evaluate(({ app }) => app.exit(0)).catch(() => {})
    await instance.close().catch(() => {})
  }
  server.closeAllConnections()
  server.close()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 180 })
})
