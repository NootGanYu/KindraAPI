// Compare two actual stdio processes against the same disposable desktop endpoint.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { launch } = require('./helpers/mcp-client.cjs')
const { tools, explicit, schema } = require('./fixtures/mcp-stdio.cjs')

const win = process.platform === 'win32'
const binary = path.resolve('resources/native', `${process.platform}-${process.arch}`, win ? 'kindra-mcp.exe' : 'kindra-mcp')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-mcp-'))
const file = path.join(home, '本地 bridge.json')
const env = { KINDRAAPI_MCP_INFO: file, KINDRA_DEFAULT_PROJECT_ID: '项目🍎', KINDRA_DEFAULT_ENVIRONMENT_ID: 'stage',
  KINDRA_DEFAULT_FOLDER_ID: 'dir', KINDRA_DEFAULT_HOST_PATH: '/服务', KINDRA_DEFAULT_BASE_PATH: '{{url}}' }
const node = { command: process.execPath, args: [path.resolve('mcp-stdio.cjs')], env }
const rust = { command: binary, env }
const sockets = new Set()
let requests = 0, catalog = tools.map(name => ({ name, description: name, input_schema: schema }))
const desktop = net.createServer(socket => {
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  socket.on('error', () => socket.destroy())
  let buffer = ''
  socket.setEncoding('utf8').on('data', chunk => {
    buffer += chunk
    if (!buffer.includes('\n')) return
    requests++
    const { token, tool, args } = JSON.parse(buffer)
    if (tool === 'hang') return
    if (tool === 'drop') return socket.end()
    if (tool === 'invalid') return socket.end('bad JSON\n')
    const result = tool === '__tools' ? { tools: catalog } : { tool, args }
    const payload = token !== 'test-token' ? { ok: false, error: 'token 无效' }
      : tool === 'deny' ? { ok: false, error: '未开启写入权限 allow_write' } : { ok: true, result }
    const data = Buffer.from(JSON.stringify({ id: 1, ...payload }) + '\n')
    if (tool === 'slow') {
      const i = data.indexOf('🍎') + 1
      socket.write(data.subarray(0, i))
      setTimeout(() => socket.end(data.subarray(i)), 60)
    } else socket.end(data)
  })
})
function descriptor(token) {
  fs.writeFileSync(file, JSON.stringify({ host: '127.0.0.1', port: String(desktop.address().port), token }))
}
async function withClient(config, check) {
  const client = launch(config, home)
  try { return await check(client) } finally { await client.close() }
}

async function compare() {
  const a = launch(node, home), b = launch(rust, home)
  try {
    async function same(method, params, id) {
      const [before, after] = await Promise.all([a, b].map(c => c.rpc(method, params, id)))
      assert.deepEqual(after, before, method + ' ' + (params?.name || ''))
      return after
    }
    assert((await same('initialize', { protocolVersion: '2025-06-18' }, '请求')).result.instructions.includes('项目🍎'))
    for (const client of [a,b]) client.child.stdin.write(' \n{"method":"notifications/initialized"}\r\n')
    assert.equal((await same('unknown', {}, 0)).error.code, -32601)
    assert.equal((await same('tools/call')).error.code, -32602)
    assert.equal((await same('tools/list')).error.code, -32603)
    const bad = await Promise.all([a,b].map(c => c.send('bad\n', null)))
    assert.equal(bad[1].error.code, -32700)
    assert.deepEqual(bad[0],bad[1])
    descriptor('test-token')
    const before = requests
    assert.equal((await same(['tools/call'], { name: 'fake_write' })).error.code, -32601)
    assert.equal(requests, before, 'a non-string method cannot dispatch a tool')
    assert.equal((await same('tools/list')).result.tools.length, tools.length)
    const saved = catalog
    for (const malformed of [[1], [null], 'invalid', [{ name: 'test', input_schema: { properties: { project_id: true } } }]]) {
      catalog = malformed
      for (let i = 0; i < 10; i++) await same('tools/list')
    }
    catalog = saved
    for (const name of tools) {
      for (const args of [{}, explicit]) {
        const value = await same('tools/call', { name, arguments: args })
        assert.equal(value.result.isError, false)
      }
    }
    for (const sample of [
      '😀c', { body: '文🙂'.repeat(180000) }, { value: 'a'.repeat(63) + '\ud83d' },
      { numbers: [0, 1e-7, 0.000001, 1e21], text: '[",\\n"}', '$utf16': [1234] },
      Array.from({ length: 160 }).reduce(x => ({ x }), 1)
    ]) {
      const params = { name: 'echo', arguments: sample }
      const text = JSON.stringify({ id: '流', method: 'tools/call', params }) + '\r\n'
      const pair = await Promise.all([a,b].map(c => c.send(text, '流', Buffer.from(text).indexOf('流') + 1)))
      assert.equal(pair[1].result?.isError, false, 'echo must succeed')
      assert.deepEqual(pair[1],pair[0])
    }
    for (const name of ['deny', 'invalid']) assert((await same('tools/call', { name })).result.isError)
    descriptor('new-token')
    assert((await same('tools/call', { name: 'echo' })).result.isError)
    descriptor('test-token')
    await Promise.all(Array.from({ length: 32 }, (_, i) => same('tools/call',
      { name: i % 5 === 0 ? 'slow' : 'echo', arguments: { i, text: '中文'.repeat(1000) } }, `parallel-${i}`)))
    assert((await b.rpc('tools/call', { name: 'drop' }, 'disconnect')).result.isError)
    assert.deepEqual((await same('shutdown')).result, {})
  } finally { await Promise.all([a.close(), b.close()]) }
  console.log('PASS handshake, catalog, defaults, errors, token rotation, split UTF-8, large/deep JSON and concurrent calls')
}

async function edgeCases() {
  for (const prefix of ['KINDRAAPI', 'API_WORKBENCH']) {
    for (const options of [{ [prefix + '_MCP_INFO']: file }, {
      [prefix + '_MCP_HOST']: '127.0.0.1', [prefix + '_MCP_PORT']: desktop.address().port, [prefix + '_MCP_TOKEN']: 'test-token'
    }]) await withClient({ command: binary, env: options }, async c => {
      assert.equal((await c.rpc('tools/list')).result.tools.length, tools.length)
    })
  }
  for (const port of ['70000', '3.5', 'invalid', '0']) {
    const before = requests
    await withClient({ command: binary, env: { ...env, KINDRAAPI_MCP_HOST: '127.0.0.1', KINDRAAPI_MCP_PORT: port,
      KINDRAAPI_MCP_TOKEN: 'test-token' } }, async c => {
      assert.equal((await c.rpc('tools/call', { name: 'fake_write' })).result.isError, true)
    })
    assert.equal(requests, before, 'invalid explicit endpoint must never fall back to a descriptor')
  }
  await withClient(rust, async c => {
    const blocked = Promise.allSettled(Array.from({ length: 88 }, () => c.rpc('tools/call', { name: 'hang' })))
    assert.deepEqual((await c.rpc('ping')).result, {})
    assert.deepEqual((await c.rpc('shutdown')).result, {})
    const closed = await blocked
    assert(closed.some(x => x.status === 'fulfilled' && x.value.result.isError))
  })
  console.log('PASS legacy discovery, explicit endpoint validation and responsiveness at saturation')
}

function rss(pid) {
  if (win) return +execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command', `(Get-Process -Id ${pid}).WorkingSet64`]) / 1048576
  return +execFileSync('ps', ['-p', String(pid), '-o', 'rss=']) / 1024
}
const median = values => +values.sort((a,b) => a-b)[Math.floor(values.length/2)].toFixed(3)
async function benchmark(config) {
  const startup = [], latency = []
  for (let i=0; i<14; i++) {
    const start = performance.now()
    await withClient(config, async c => {
      assert((await c.rpc('initialize')).result.serverInfo)
      if (i >= 3) startup.push(performance.now() - start)
    })
  }
  return withClient(config, async c => {
    assert.equal((await c.rpc('tools/list')).result.tools.length, tools.length)
    for (let i=0; i<120; i++) {
      const start = performance.now()
      const result = await c.rpc('tools/call', { name: 'echo', arguments: { value: 'example' } })
      if (i >= 19) latency.push(performance.now() - start)
      assert.equal(result.result.isError,false)
    }
    return { initializeMs: median(startup), callMs: median(latency), residentMiB: +rss(c.child.pid).toFixed(1) }
  })
}
async function run() {
  await new Promise(resolve => desktop.listen(0, '127.0.0.1', resolve))
  await compare()
  await edgeCases()
  if (process.argv.includes('--bench')) console.table({ node: await benchmark(node), rust: await benchmark(rust) })
}
run().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => {
  sockets.forEach(socket => socket.destroy())
  desktop.close()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 })
})
