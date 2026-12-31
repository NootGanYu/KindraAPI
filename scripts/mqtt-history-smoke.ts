import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { getMessage, listMessages, listMessagesAfter } from '../src/main/mqtt/store'
import { loadNativeAddon } from '../src/main/nativeAddon'
import { MQTT_PREVIEW_BYTES, type MqttMessageRecord } from '../src/shared/mqtt'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-mqtt-history-'))
app.setPath('userData', home)
app.setPath('sessionData', home)
const dir = path.join(home, 'offline-data-local', 'projects/demo/mqtt/messages/local')
const index = path.join(dir, 'index.json')
const file = (n: number) => path.join(dir, `shard-${n}.jsonl`)
const row = (seq: number, payload = '温度\n☁️', topic = '设备/🌴'): MqttMessageRecord => ({
  seq, connection_id: 'local', session_id: 's', direction: 'in', topic, payload,
  payload_encoding: 'utf8', payload_bytes: Buffer.byteLength(payload), qos: 0,
  retain: false, received_at: '2026-12-13T12:00:00.000Z'
})
const line = (seq: number, payload?: string) => JSON.stringify(row(seq, payload)) + '\n'
const list = (options = {}) => listMessages('demo', 'local', options)
const after = (cursor: number, limit: number) => listMessagesAfter('demo', 'local', cursor, limit)
const detail = (seq: number) => getMessage('demo', 'local', seq)
const ids = (items: { seq: number }[]) => items.map(item => item.seq)

function seed(...texts: string[]) {
  fs.mkdirSync(dir, { recursive: true })
  const shards = texts.map((text, i) => {
    fs.writeFileSync(file(i + 1), text)
    const seqs = [...text.matchAll(/"seq":(\d+)/g)].map(m => Number(m[1]))
    return { file: path.basename(file(i + 1)), from_seq: seqs[0], to_seq: seqs.at(-1) }
  })
  fs.writeFileSync(index, JSON.stringify({ shards }))
  return shards
}

async function check() {
  const long = 'a'.repeat(MQTT_PREVIEW_BYTES - 1) + '🪴余下'
  const binary = { ...row(3, 'AP8=', 'bin'), payload_encoding: 'base64', payload_bytes: 2 }
  for (const engine of ['typescript', 'rust']) {
    process.env.KINDRA_MQTT_READ = engine
    seed('\uFEFF' + line(1) + line(2), JSON.stringify(binary) + '\r\n\n' + line(4, long), line(5))
    assert.deepEqual(ids(await list({ limit: 3 })), [3, 4, 5])
    assert.deepEqual(ids(await list({ limit: 0 })), [5])
    assert.deepEqual(ids(await list({ limit: 1.1 })), [4, 5])
    assert.deepEqual(ids(await list({ topic: ' 设备 ', afterSeq: 1, search: ' 🌴\n温度 ' })), [2, 5])
    assert.deepEqual(ids(await list({ topic: '\ud83c', search: '\udf34' })), [1, 2, 4, 5])
    assert.deepEqual(ids(await list({ search: '余下' })), [4])
    assert.deepEqual(ids(await list({ search: 'not here' })), [])
    assert.deepEqual(ids(await after(1, 1.1)), [2, 3])
    assert.deepEqual(ids(await after(2.5, 2)), [3, 4])
    assert.deepEqual(ids(await after(0, NaN)), [1, 2, 3, 4, 5])
    assert.deepEqual(await after(5, 2), [])
    assert.deepEqual(await detail(3), binary)
    assert.equal((await list({ search: 'AP8=' }))[0].preview, binary.payload)
    assert.equal((await after(3, 1))[0].preview, long.slice(0, MQTT_PREVIEW_BYTES))
    assert.deepEqual(await detail(4), row(4, long))
    assert.equal(await detail(42), null)
    assert.deepEqual(await listMessages('other', 'local'), [])
    await assert.rejects(listMessages('demo', '../local'), /connection_id/)

    // Preserve an already selected prefix and use only the remainder of the page.
    for (const extra of ['"\\ud800"', '1e400', '['.repeat(127) + '0' + ']'.repeat(127)]) {
      const odd = line(3).trim().slice(0, -1) + ',"extra":' + extra + '}\n'
      seed(line(1) + line(2), odd + line(4), line(5) + line(6))
      assert.deepEqual(ids(await list({ limit: 5 })), [2, 3, 4, 5, 6])
      assert.deepEqual(ids(await after(1, 4)), [2, 3, 4, 5])
      assert.deepEqual(await detail(3), JSON.parse(odd))
    }
    seed(line(1), line(2, '\ud800') + '{"seq":', line(3))
    assert.equal((await list())[1].preview, '\ud800')
    fs.unlinkSync(file(2))
    assert.deepEqual(ids(await list()), [1, 3])
    assert.equal(await detail(2), null)

    const shards = seed(line(1), line(2))
    const invalid = { ...shards[0], file: '../shard-1.jsonl' }
    fs.writeFileSync(index, JSON.stringify({ shards: [invalid, shards[1]] }))
    assert.deepEqual(ids(await list({ limit: 1 })), [2])
    await assert.rejects(list({ limit: 2 }), /无效的消息分片/)
    await assert.rejects(detail(1), /无效的消息分片/)
    fs.writeFileSync(index, JSON.stringify({ shards: [shards[0], invalid] }))
    assert.deepEqual(ids(await after(0, 1)), [1])
    await assert.rejects(after(0, 2), /无效的消息分片/)
    seed(line(1))
    fs.unlinkSync(file(1))
    fs.mkdirSync(file(1))
    await assert.rejects(list(), /无效的消息分片/)
    fs.rmdirSync(file(1))
    if (process.platform !== 'win32') {
      fs.symlinkSync(file(2), file(1))
      await assert.rejects(list(), /无效的消息分片/)
      fs.unlinkSync(file(1))
    }
  }

  seed(line(1), line(2) + 'bad\n', line(3))
  const pending = list()
  fs.appendFileSync(file(3), line(4))
  fs.unlinkSync(file(1))
  fs.writeFileSync(file(1), line(9))
  assert.deepEqual(ids(await pending), [1, 2, 3])
  assert.deepEqual(ids(await list()), [9, 2, 3, 4])

  const native = loadNativeAddon('mqtt-export')
  const read = native.readMessageHistory
  try {
    delete process.env.KINDRA_MQTT_READ
    let calls = 0
    native.readMessageHistory = (...args: unknown[]) => { calls++; return read(...args) }
    seed(line(1))
    assert.deepEqual(ids(await list()), [1])
    assert.equal(calls, 0)
    seed(line(1, long.repeat(8)), line(2, long.repeat(8)))
    assert.deepEqual(ids(await list()), [1, 2])
    assert.equal(calls, 1)
    native.readMessageHistory = undefined
    assert.deepEqual(ids(await list()), [1, 2])
    process.env.KINDRA_MQTT_READ = 'rust'
    await assert.rejects(list(), /模块版本不兼容/)
  } finally {
    native.readMessageHistory = read
  }
  console.log('PASS MQTT list, cursor, detail, filters, UTF-16, legacy, rotation, paths and fallback')
}

async function compare(label: string, fn: () => Promise<unknown>) {
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)].toFixed(3)
  let expected: unknown
  for (const engine of ['typescript', 'rust']) {
    process.env.KINDRA_MQTT_READ = engine
    const total: number[] = []
    const sync: number[] = []
    for (let i = -3; i < 11; i++) {
      const t = performance.now()
      const pending = fn()
      const submitted = performance.now()
      const result = await pending
      const elapsed = performance.now() - t
      if (i >= 0) {
        total.push(elapsed)
        sync.push(submitted - t)
      }
      if (expected === undefined) expected = result
      else assert.deepEqual(result, expected)
    }
    console.log(label, engine, 'median ms', median(total), 'before yield', median(sync))
  }
}

async function benchmark() {
  for (const size of [8, 64, 256, 512, 768, 1024]) {
    const payload = 'a'.repeat(800)
    const count = Math.ceil(size * 1024 / Buffer.byteLength(line(1, payload)))
    seed(Array.from({ length: count }, (_, i) => line(i + 1, payload)).join(''))
    await compare(`${size} KiB list`, () => list({ limit: 300 }))
    await compare(`${size} KiB detail`, () => detail(count))
  }
  const data = Array.from({ length: 5 }, (_, i) => {
    let text = ''
    for (let j = 0; j < 2000; j++) {
      const seq = 2000 * i + j + 1
      const payload = JSON.stringify({ seq, note: 'text'.repeat(950), city: '北京' })
      text += JSON.stringify(row(seq, payload, 'line/' + j % 50)) + '\n'
    }
    return text
  })
  seed(...data)
  console.log('10,000 messages, input bytes', data.reduce((n, s) => n + Buffer.byteLength(s), 0))
  await compare('recent 300', () => list({ limit: 300 }))
  await compare('cursor 9900', () => after(9900, 100))
  await compare('detail 9500', () => detail(9500))
  await compare('search miss', () => list({ search: 'never-match-578' }))
}

async function main() {
  await app.whenReady()
  app.dock?.hide()
  try {
    await check()
    if (process.argv.includes('--bench')) await benchmark()
  } finally {
    fs.rmSync(path.join(home, 'offline-data-local'), { recursive: true, force: true })
  }
}

main().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
