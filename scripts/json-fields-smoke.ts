import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { buildFieldRows, buildFieldSchema, type FieldMetadata } from '../src/shared/jsonFields'
import { projectDocumentFields } from '../src/main/docs/fieldProjection'
import { documentFields, documentSchema } from '../src/main/docs/documentFields'
import { loadNativeAddon } from '../src/main/nativeAddon'
import type { FieldDoc } from '../src/shared/types'

const { samples, orderSample, orderDocs } = require('./fixtures/json-fields.cjs') as {
  samples(): Iterable<[string, FieldDoc[]]>
  orderSample(count: number): string
  orderDocs: FieldDoc[]
}

function metadata({ pointer, name, path, type, synthetic, doc }: FieldMetadata) {
  return { pointer, name, path, type, synthetic, doc }
}

function check(raw: string, docs: FieldDoc[]) {
  const reference = buildFieldRows(raw, docs).exportedRows.map(metadata)
  const { ok, schema, hasFields } = buildFieldSchema(raw, docs)
  assert.deepEqual(documentFields(raw, docs).map(metadata), reference)
  const actual = documentSchema(raw, docs)
  assert.deepEqual(actual, { ok, schema, hasFields })
  assert.equal(JSON.stringify(actual.schema), JSON.stringify(schema), 'serialized key order')
}

function smoke() {
  const binding = loadNativeAddon('json-fields')
  const original = binding.projectDocumentFields
  const large = orderSample(10_000)
  process.env.KINDRA_JSON_FIELDS = 'rust'
  // An incompatible addon must report an error in strict mode and fall back in auto.
  try {
    binding.projectDocumentFields = undefined
    assert.throws(() => documentSchema(large, orderDocs), /版本不兼容/)
    delete process.env.KINDRA_JSON_FIELDS
    check(large, orderDocs)
  } finally {
    binding.projectDocumentFields = original
  }

  process.env.KINDRA_JSON_FIELDS = 'rust'
  let calls = 0
  binding.projectDocumentFields = (...args: [string, string, boolean]) => {
    calls++
    return original(...args)
  }
  let cases = 0
  for (const [raw, docs] of samples()) {
    for (const schema of [false, true]) {
      const docText = JSON.stringify(docs)
      const native = JSON.parse(original(raw, docText, schema))
      assert.deepEqual(native, projectDocumentFields(raw, docText, schema))
    }
    check(raw, docs)
    cases++
  }
  assert(calls > 0)
  const before = calls
  check('{"\ud800":1,"�":true}', [])
  assert.equal(calls, before, 'unpaired UTF-16 must never enter the UTF-8 binding')
  for (const text of ['{"a":"\\ud800"}', '{"a":1e400}', '{"__proto__":{"b":1}}',
    '['.repeat(128) + 'null' + ']'.repeat(128)]) {
    assert.deepEqual(JSON.parse(original(text, '[]', true)), {})
    check(text, [])
  }
  check('{}', [{ pointer: '/x'.repeat(101), doc_only: true }])
  check('{"a":{"b":1}}', [{ pointer: '/a~X', type: 'string' }])
  const beforeTs = calls
  process.env.KINDRA_JSON_FIELDS = 'typescript'
  check(large, orderDocs)
  assert.equal(calls, beforeTs)
  delete process.env.KINDRA_JSON_FIELDS
  check('{"id":1}', [])
  check(JSON.stringify([{ text: 'x'.repeat(10_000) }]), [])
  assert.equal(calls, beforeTs)
  check(large, orderDocs)
  assert.equal(calls, beforeTs + 2, 'one native call per projection')
  console.log(`PASS ${cases} field samples, schema key order, compatibility fallback and real native dispatch`)
}

// Each measurement runs in a fresh Electron Node process so the RSS high-water
// mark of one implementation cannot contaminate another.
function benchmark(mode: string, shape: string) {
  process.env.KINDRA_JSON_FIELDS = mode
  const raw = shape === 'wide'
    ? JSON.stringify({ items: [Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['f' + i, i]))] })
    : orderSample(Number(shape))
  const docs = shape === 'wide' ? [] : orderDocs
  const result: Record<string, number | string> = { shape, mode, bytes: Buffer.byteLength(raw) }
  for (const [name, project] of [['fields', documentFields], ['schema', documentSchema]] as const) {
    const times = []
    for (let i = 0; i < 14; i++) {
      const start = performance.now()
      const value = project(raw, docs)
      const duration = performance.now() - start
      if (i >= 3) times.push(duration)
      assert(Array.isArray(value) ? value.length : value.hasFields)
    }
    result[name + 'Ms'] = +times.sort((a, b) => a - b)[5].toFixed(3)
  }
  result.peakMiB = +(process.resourceUsage().maxRSS / 1024).toFixed(1)
  console.log(JSON.stringify(result))
}

if (process.argv[2] === '--measure') {
  benchmark(process.argv[3], process.argv[4])
} else {
  smoke()
  if (process.argv.includes('--bench')) {
    const results = []
    for (const shape of ['10', '100', '1000', '10000', 'wide']) {
      for (const mode of ['typescript', 'rust']) {
        const output = execFileSync(require('electron'), [__filename, '--measure', mode, shape], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8'
        })
        results.push(JSON.parse(output))
      }
    }
    console.table(results)
  }
}
