// Exercise the built app's renderer, preload, IPC and packaged Node-API module.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright-core')
const { launch } = require('./helpers/mcp-client.cjs')
const { orderSample, orderDocs } = require('./fixtures/json-fields.cjs')

async function freePort() {
  const probe = net.createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  return port
}

async function checkAuthorizedCall(page, native, pid) {
  const sample = { code: 0, message: '成功', data: { value: '本地 🧪' } }
  let requests = 0
  const server = http.createServer((request, response) => {
    requests++
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(sample))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const call = async (name, args) => {
    const { result } = await native.rpc('tools/call', { name, arguments: { project_id: pid, ...args } }, name)
    assert.equal(result.isError, false, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  try {
    assert(await page.evaluate(async () => {
      const { data } = await window.api.mcp.getConfig()
      return (await window.api.mcp.saveConfig({ ...data, allow_write: true, allow_execute: true })).ok
    }))
    const created = await call('upsert_api', {
      source_key: 'package.local.probe', name: '本地连通性', description: '仅用于检查安装包与本机测试服务的连接。',
      url: `http://127.0.0.1:${server.address().port}/probe`, method: 'GET'
    })
    assert(created.created)
    const run = await call('execute_api', { target_id: created.target_id, save_response: true })
    assert.equal(run.status, 'passed')
    assert(run.response_saved)
    const { run: record } = await call('get_execution_result', { run_id: run.run_id })
    const body = record.response.body
    assert.deepEqual(typeof body === 'string' ? JSON.parse(body) : body, sample)
    assert.equal(requests, 1)
    console.log('PASS packaged Rust MCP create, execute, save and read back one local HTTP response')
  } finally {
    server.close()
  }
}

async function checkMcp(page, home) {
  const port = await freePort()
  const pid = await page.evaluate(async port => {
    const { data: project } = await window.api.projects.ensureDefault()
    const { data: current } = await window.api.mcp.getConfig()
    const saved = await window.api.mcp.saveConfig({ ...current, enabled: true, port,
      allowed_project_ids: [project.project_id], allow_write: false, allow_execute: false })
    if (!saved.ok || !saved.data.status.running) throw new Error('Isolated MCP service did not start')
    return project.project_id
  }, port)
  await page.locator('.rail-btn').filter({ hasText: '设置' }).click()
  await page.getByRole('tablist', { name: '设置分类' }).getByRole('tab').filter({ hasText: /^集成$/ }).click({ timeout: 6000 })
  const copy = page.getByRole('button', { name: '复制 Claude Desktop 配置' })
  // Exercise the copy handler without modifying the user's clipboard.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async value => { window.copiedMcp = value }
  })
  await copy.click({ timeout: 6000 })
  const text = await page.evaluate(() => window.copiedMcp)
  assert.equal(text, await page.locator('#mcp pre').textContent())
  const config = JSON.parse(text).mcpServers.KindraAPI
  const exe = process.platform === 'win32' ? 'kindra-mcp.exe' : 'kindra-mcp'
  assert(path.isAbsolute(config.command) && config.command.endsWith(path.join('native', exe)))
  assert.deepEqual(config.args, [])
  assert.deepEqual(config.env, { KINDRAAPI_MCP_INFO: path.join(home, 'mcp_info.json') })
  const script = path.join(path.dirname(config.command), '..', 'mcp-stdio.cjs')
  const native = launch(config, home)
  const legacy = launch({ command: process.execPath, args: [script], env: config.env }, home)
  try {
    async function same(method, params = {}) {
      const [old, current] = await Promise.all([legacy, native].map(c => c.rpc(method, params)))
      assert.deepEqual(current, old, params.name || method)
      return current.result
    }
    assert.equal((await same('initialize')).serverInfo.name, 'KindraAPI')
    const { tools } = await same('tools/list')
    assert.equal(tools.length, (await page.evaluate(() => window.api.mcp.tools())).data.length)
    for (const { name } of tools) {
      const result = await same('tools/call', { name, arguments: { project_id: 'outside-access-list' } })
      if (name === 'list_projects') assert.equal(JSON.parse(result.content[0].text).projects.length, 1)
      else assert.equal(result.isError, true, name)
    }
    for (const [name, denial] of [['create_dictionary_entry', /allow_write/], ['execute_api', /allow_execute/]]) {
      const blocked = await same('tools/call', { name, arguments: { project_id: pid } })
      assert.equal(blocked.isError, true)
      assert.match(blocked.content[0].text, denial)
    }
    const oldToken = JSON.parse(fs.readFileSync(config.env.KINDRAAPI_MCP_INFO)).token
    assert((await page.evaluate(() => window.api.mcp.regenerateToken())).ok)
    assert(oldToken !== JSON.parse(fs.readFileSync(config.env.KINDRAAPI_MCP_INFO)).token)
    const read = await same('tools/call', { name: 'list_data_models', arguments: { project_id: pid } })
    assert.equal(read.isError, false)
    await checkAuthorizedCall(page, native, pid)
    assert.deepEqual(await same('shutdown'), {})
    console.log(`PASS packaged MCP settings, empty PATH, ${tools.length} tools, project/write/execute restrictions and token rotation`)
  } finally {
    await Promise.all([native.close(), legacy.close()])
    await page.evaluate(async () => {
      const { data } = await window.api.mcp.getConfig()
      await window.api.mcp.saveConfig({ ...data, enabled: false })
    })
  }
}

async function checkFields(page) {
  const port = await freePort()
  const raw = orderSample(250)
  const { fields, shareId } = await page.evaluate(async ({ port, raw, docs }) => {
    const data = async task => {
      const result = await task
      if (!result.ok) throw new Error(result.error)
      return result.data
    }
    const api = window.api
    const { project_id: pid } = await data(api.projects.ensureDefault())
    const target = await data(api.targets.create(pid, '0', 'api'))
    target.url = 'https://example.invalid/orders'
    target.method = 'POST'
    Object.assign(target.request.body, { mode: 'json', raw, field_docs: docs })
    await data(api.targets.save(pid, target))
    const fields = await data(api.dictionary.apiFields(pid, [target.target_id]))
    const share = await data(api.docs.create(pid, {
      name: 'Synthetic fields', scope: 'project', target_ids: [], settings: { openapi: true }
    }))
    await data(api.docs.saveService({ enabled: true, port }))
    return { fields, shareId: share.share_id }
  }, { port, raw, docs: orderDocs })
  try {
    assert(fields.some(field => field.key === 'id' && field.description === '订单号'))
    const response = await fetch(`http://127.0.0.1:${port}/share/${shareId}/download?format=openapi`)
    assert(response.ok)
    const spec = await response.json()
    const json = spec.paths['/orders'].post.requestBody.content['application/json']
    assert.deepEqual(json.example, JSON.parse(raw))
    assert.deepEqual(json.schema.properties.orders.items.required, ['id'])
    assert.equal(json.schema.properties.orders.items.properties.detail.properties['x/y~'].type, 'string')
    assert.equal(json.schema.properties.total.type, 'integer')
  } finally {
    await page.evaluate(port => window.api.docs.saveService({ enabled: false, port }), port)
  }
}

async function run() {
  const mac = process.platform === 'darwin'
  const executablePath = path.resolve(mac
    ? 'release/mac-arm64/KindraAPI.app/Contents/MacOS/KindraAPI'
    : 'release/win-unpacked/KindraAPI.exe')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-native-package-'))
  const root = path.join(home, 'offline-data-local')
  const shards = path.join(root, 'projects', 'demo', 'mqtt', 'messages', 'local')
  fs.mkdirSync(shards, { recursive: true })
  fs.mkdirSync(path.join(root, 'settings'))
  fs.writeFileSync(path.join(root, 'settings', 'docs_config.json'), '{"enabled":false}')
  const message = '{"seq":1,"connection_id":"local","topic":"中文","payload":"one,two"}\n'
  fs.writeFileSync(path.join(shards, 'index.json'), '{"shards":[{"file":"shard-1.jsonl","from_seq":1,"to_seq":1}]}')
  fs.writeFileSync(path.join(shards, 'shard-1.jsonl'), message)

  let instance
  try {
    instance = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${home}`],
      env: {
        ...process.env, HOME: home, KINDRAAPI_USER_DATA: home,
        KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1', KINDRA_MQTT_EXPORT: 'rust',
        KINDRA_MQTT_READ: 'rust', KINDRA_JSON_FIELDS: 'rust'
      }
    })
    const page = await instance.firstWindow()
    await page.waitForSelector('.app-shell')
    assert(await instance.evaluate(({ app }) => app.isPackaged))
    const [list, detail] = await page.evaluate(() => Promise.all([
      window.api.mqtt.messages.list('demo', 'local', { topic: '中文', search: 'two' }),
      window.api.mqtt.messages.get('demo', 'local', 1)
    ]))
    assert(list.ok && detail.ok, JSON.stringify([list, detail]))
    assert.equal(list.data.length, 1)
    assert.equal(list.data[0].preview, 'one,two')
    assert.deepEqual(detail.data, JSON.parse(message))
    for (const format of ['jsonl', 'csv']) {
      const filePath = path.join(home, '导出.' + format)
      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, filePath)
      const result = await page.evaluate(format =>
        window.api.mqtt.messages.export('demo', { connection_ids: ['local'], format }), format)
      assert(result.ok, JSON.stringify(result))
      const text = fs.readFileSync(filePath, 'utf8')
      assert.deepEqual(result.data, { canceled: false, count: 1, path: filePath, bytes: Buffer.byteLength(text) })
      if (format === 'jsonl') assert.equal(text, message)
      else assert(text.endsWith('\n1,local,,,中文,"one,two",,,,,\n'))
    }
    await checkFields(page)
    await checkMcp(page, home)
    const loaded = await instance.evaluate(() =>
      Object.keys(process.getBuiltinModule('module')._cache).filter(name => name.endsWith('.node')))
    for (const file of ['mqtt-export.node', 'json-fields.node']) {
      const suffix = path.join(mac ? 'Resources' : 'resources', 'native', file)
      assert(loaded.some(name => name.endsWith(suffix)), file)
    }
    console.log('PASS packaged MQTT history and CSV/JSONL, dictionary fields and OpenAPI schema')
  } finally {
    if (instance) await instance.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
