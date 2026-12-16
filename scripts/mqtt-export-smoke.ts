import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, dialog } from 'electron'
import { registerIpc } from '../src/main/ipc'
import { prepareMessageExport } from '../src/main/mqtt/export'
import { loadMessageExport } from '../src/main/mqtt/nativeExport'
import { appendMessage, clearMessages, messageShardFiles } from '../src/main/mqtt/store'
import type { MqttMessageRecord } from '../src/shared/mqtt'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-mqtt-export-'))
app.setPath('userData', home)
app.setPath('sessionData', home)
const project = 'demo'
const records = path.join(home, 'offline-data-local', 'projects', project, 'mqtt', 'messages')
const output = path.join(home, 'exports', '消息导出')
const header = 'seq,connection_id,session_id,direction,topic,payload,payload_encoding,payload_bytes,qos,retain,received_at\n'
const first: MqttMessageRecord = {
  seq: 1, connection_id: 'local', session_id: 's', direction: 'in', topic: 'a,b',
  payload: '中"\r\n', payload_encoding: 'utf8', payload_bytes: 6, qos: 0,
  retain: false, received_at: '2026-12-13T12:00:00.000Z'
}
const second: MqttMessageRecord = {
  ...first, seq: 2, topic: 'x', payload: 'AP8=', payload_encoding: 'base64',
  payload_bytes: 2, qos: 2, retain: true, properties: { key: '😃' }
}

function seed(id: string, shards: string[]) {
  const dir = path.join(records, id)
  fs.mkdirSync(dir, { recursive: true })
  const index = shards.map((text, i) => {
    const file = `shard-${i + 1}.jsonl`
    fs.writeFileSync(path.join(dir, file), text)
    return { file }
  })
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ shards: index }))
  return dir
}

async function checkExport(win: BrowserWindow) {
  let choose = () => {}
  let destination = output
  let canceled = false
  let suggested: string | undefined
  type SaveArgs = [Electron.SaveDialogOptions] | [Electron.BaseWindow, Electron.SaveDialogOptions]
  dialog.showSaveDialog = async (...args: SaveArgs) => {
    suggested = (args.length === 2 ? args[1] : args[0]).defaultPath
    choose()
    return { canceled, filePath: destination }
  }
  const invoke = (format: 'jsonl' | 'csv', ids = ['local']) =>
    win.webContents.executeJavaScript(
      `require('electron').ipcRenderer.invoke('mqtt:messages:export', 'demo', ${JSON.stringify({ format, connection_ids: ids })})`
    )
  async function expectFile(format: 'jsonl' | 'csv', text: string, count: number, ids?: string[]) {
    const result = await invoke(format, ids)
    assert.deepEqual(result, { ok: true, data: {
      canceled: false, path: output, bytes: Buffer.byteLength(text), count
    } })
    assert(suggested?.startsWith('kindraapi-mqtt-messages-') && suggested.endsWith('.' + format))
    assert.equal(fs.readFileSync(output, 'utf8'), text)
  }

  process.env.KINDRA_MQTT_EXPORT = 'rust'
  const prepare = loadMessageExport()!
  const closed = await prepare([])
  closed.close()
  assert.throws(() => closed.writeTo(output, false), /已结束/)
  canceled = true
  assert.deepEqual(await invoke('jsonl'), { ok: true, data: { canceled: true } })
  assert(!fs.existsSync(output))
  canceled = false
  await expectFile('csv', header, 0)
  await expectFile('jsonl', '', 0)

  appendMessage(project, first)
  const a = JSON.stringify(first) + '\n'
  const b = JSON.stringify(second) + '\n'
  choose = () => { appendMessage(project, second) }
  await expectFile('jsonl', a, 1)
  choose = () => {}
  const csv = header +
    '1,local,s,in,"a,b","中""\r\n",utf8,6,0,false,2026-12-13T12:00:00.000Z\n' +
    '2,local,s,in,x,AP8=,base64,2,2,true,2026-12-13T12:00:00.000Z\n'
  await expectFile('csv', csv, 2)
  const pending = prepare(messageShardFiles(project, ['local']))
  appendMessage(project, { ...second, seq: 3 })
  const direct = await pending
  assert.equal(direct.takeLegacyShards(), null)
  assert.deepEqual(await direct.writeTo(output, true), { count: 2, bytes: Buffer.byteLength(csv) })
  assert.equal(fs.readFileSync(output, 'utf8'), csv)

  const c = JSON.stringify({ ...second, topic: 'tie' }) + '\n'
  const dir = seed('local', ['\ufeff ' + b, a + c])
  choose = () => { clearMessages(project, 'local') }
  await expectFile('jsonl', a + b + c, 3)
  choose = () => {}
  seed('local', [a, b])
  fs.unlinkSync(path.join(dir, 'shard-2.jsonl'))
  await expectFile('jsonl', a, 1)

  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    seed('local', [a, b])
    const denied = path.join(dir, 'shard-2.jsonl')
    fs.chmodSync(denied, 0)
    try {
      for (const mode of ['typescript', 'rust']) {
        process.env.KINDRA_MQTT_EXPORT = mode
        await expectFile('jsonl', a, 1)
      }
    } finally {
      fs.chmodSync(denied, 0o600)
    }
  }

  // Some historical files require JS string and number semantics. They must
  // use the same snapshot even when the connection is cleared in the dialog.
  const legacy = '{"seq":3,"payload":"\\ud800","properties":{"a":1.5,"0":0}}'
  seed('local', [a + legacy + '\n{"seq":'])
  choose = () => { clearMessages(project, 'local') }
  await expectFile('jsonl', a + JSON.stringify(JSON.parse(legacy)) + '\n', 2)
  choose = () => {}
  for (const text of [
    '{"seq":1,"payload":["a","b"]}',
    '{"seq":1,"payload":{"toString":1}}',
    '{"seq":2}\nnull',
    '{"seq":1,"payload":"\\ud800"}',
    '{"seq":1,"properties":{"9":1,"2":2}}',
    '{"seq":1,"payload_bytes":9007199254740993}',
    '{"seq":1,"payload_bytes":1e999}',
    '{"seq":2}\n{"seq":"4"}\n{"seq":1}'
  ]) {
    seed('local', [text])
    const fallback = await prepare(messageShardFiles(project, ['local']))
    assert.deepEqual(fallback.takeLegacyShards(), [text])
    for (const format of ['jsonl', 'csv'] as const) {
      let dialogs = 0
      choose = () => { dialogs++ }
      process.env.KINDRA_MQTT_EXPORT = 'typescript'
      const expected = await invoke(format)
      const contents = fs.readFileSync(output, 'utf8')
      process.env.KINDRA_MQTT_EXPORT = 'rust'
      assert.deepEqual(await invoke(format), expected)
      assert.equal(fs.readFileSync(output, 'utf8'), contents)
      assert.equal(dialogs, expected.ok ? 2 : 0)
    }
  }
  choose = () => {}
  seed('local', [a])
  seed('other', [b])
  await expectFile('jsonl', a + b, 2, ['other', 'local'])
  process.env.KINDRA_MQTT_EXPORT = 'typescript'
  assert.equal(loadMessageExport(), undefined)
  await expectFile('jsonl', a, 1)
  delete process.env.KINDRA_MQTT_EXPORT

  // Simulate an incompatible binary without replacing a live .node file.
  const binding = require(path.resolve(__dirname, '../../resources/native',
    process.platform + '-' + process.arch, 'mqtt-export.node'))
  const original = binding.prepareMessageExport
  try {
    binding.prepareMessageExport = undefined
    await expectFile('jsonl', a, 1)
  } finally {
    binding.prepareMessageExport = original
  }

  process.env.KINDRA_MQTT_EXPORT = 'rust'
  destination = path.dirname(output)
  const failed = await invoke('csv')
  assert(!failed.ok && failed.error.startsWith('写入文件失败'), JSON.stringify(failed))
  assert.deepEqual(fs.readdirSync(destination), [path.basename(output)])
  destination = output
  choose = () => { fs.truncateSync(path.join(dir, 'shard-1.jsonl'), 0) }
  await expectFile('jsonl', a, 1)
  assert.equal(fs.readFileSync(output, 'utf8'), a)
  choose = () => {}
  fs.writeFileSync(path.join(dir, 'index.json'), '{"shards":[{"file":"../other/shard-1.jsonl"}]}')
  assert.match((await invoke('jsonl')).error, /无效的消息分片/)
  console.log('PASS MQTT export IPC, native bytes, snapshot, fallback, cancellation and write failures')
}

async function benchmark() {
  const shards = Array.from({ length: 5 }, (_, shard) => {
    const rows = []
    for (let i = 0; i < 2000; i++) {
      const seq = shard * 2000 + i + 1
      const payload = JSON.stringify({ seq, note: 'text'.repeat(950), city: '北京' })
      rows.push(JSON.stringify({ ...first, seq, topic: 'line/' + (i % 50), payload, payload_bytes: Buffer.byteLength(payload) }))
    }
    return rows.join('\n') + '\n'
  })
  seed('local', shards)
  console.log('10,000 messages, input bytes', shards.reduce((n, s) => n + Buffer.byteLength(s), 0))
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1)
  for (const format of ['csv', 'jsonl'] as const) {
    for (const mode of ['typescript', 'rust']) {
      const times: number[] = []
      const prepare: number[] = []
      process.env.KINDRA_MQTT_EXPORT = mode
      for (let i = 0; i < 8; i++) {
        const start = performance.now()
        let tick = false
        setImmediate(() => { tick = true })
        const snapshot = await prepareMessageExport(project, { format, connection_ids: ['local'] })
        const ready = performance.now()
        if (mode === 'rust') assert(tick, 'main loop blocked while reading')
        tick = false
        setImmediate(() => { tick = true })
        const result = await snapshot.writeTo(output + mode)
        snapshot.close()
        if (i) {
          prepare.push(ready - start)
          times.push(performance.now() - start)
        }
        assert.equal(result.count, 10000)
        if (mode === 'rust') assert(tick, 'the main event loop must progress while exporting')
      }
      console.log(format, mode, 'median ms, prepare', median(prepare), 'total', median(times))
    }
    assert(fs.readFileSync(output + 'rust').equals(fs.readFileSync(output + 'typescript')), format)
  }
  console.log('PASS byte-for-byte comparison on 10,000 messages')
}

async function main() {
  await app.whenReady()
  app.dock?.hide()
  registerIpc()
  const win = new BrowserWindow({
    show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
  })
  await win.loadURL('about:blank')
  try {
    await checkExport(win)
    if (process.argv.includes('--bench')) await benchmark()
  } finally {
    win.destroy()
    fs.rmSync(path.join(home, 'offline-data-local'), { recursive: true, force: true })
    fs.rmSync(path.join(home, 'exports'), { recursive: true, force: true })
  }
}

main().then(() => app.exit(0), err => { console.error(err); app.exit(1) })
