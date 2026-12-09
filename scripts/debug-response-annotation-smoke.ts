import assert from 'node:assert/strict'
import {
  ANNOTATED_JSON_MAX_BYTES,
  ANNOTATED_JSON_MAX_LINES,
  buildAnnotatedJsonLines,
  buildAnnotatedJsonRows,
  descriptionByPath,
  prepareAnnotatedJson
} from '@shared/annotatedJson'
import { fieldDocsFromSchema, mergeFieldDocs } from '@shared/jsonFields'

// 1. buildAnnotatedJsonLines 等价于 JSON.stringify(value, null, 2) 且保留正确路径
const sample = {
  code: 0,
  message: 'success',
  emptyObj: {},
  emptyArr: [],
  'a/b~c': true,
  data: {
    list: [
      { algorithm_id: 'pest', species_name: '蚜虫', severity: 'high' },
      { algorithm_id: 'pest', species_name: '红蜘蛛', severity: 'low' }
    ]
  }
}
const lines = buildAnnotatedJsonLines(sample)
const rendered = lines.map((line) => '  '.repeat(line.indent) + line.text).join('\n')
assert.equal(rendered, JSON.stringify(sample, null, 2), 'lines must match JSON.stringify(..., null, 2)')

const closingLines = lines.filter((line) => ['}', '},', ']', '],'].includes(line.text))
assert(closingLines.length > 0)
for (const line of closingLines) {
  assert.equal(line.path, null, `closing line ${line.text} must have path=null`)
}

// 2. descriptionByPath 过滤空/纯空白说明，保留有效说明原文
const descMap = descriptionByPath([
  { pointer: '/code', description: '状态码' },
  { pointer: '/empty', description: '' },
  { pointer: '/blank', description: '   \t\n  ' },
  { pointer: '/data/list/*/species_name', description: '病虫害名称' },
  { pointer: '/a~1b~0c', description: '转义键说明' }
])
assert.equal(descMap.size, 3)
assert.equal(descMap.get('/code'), '状态码')
assert.equal(descMap.get('/data/list/*/species_name'), '病虫害名称')
assert.equal(descMap.get('/a~1b~0c'), '转义键说明')

// 3. prepareAnnotatedJson：合并 schema + field_docs，数组多元素复用 *，未维护字段留空
const schemaDocs = fieldDocsFromSchema({
  type: 'object',
  properties: {
    message: { type: 'string', description: '提示信息' },
    code: { type: 'integer', description: '旧说明' }
  }
})
const merged = mergeFieldDocs(schemaDocs, [
  { pointer: '/code', description: '业务状态码' },
  { pointer: '/data/list/*/species_name', description: '病虫害物种' },
  { pointer: '/data/list/*/algorithm_id', description: '  ' },
  { pointer: '/a~1b~0c', description: '包含斜杠与波浪号的键' }
])

const prepared = prepareAnnotatedJson(JSON.stringify(sample), merged)
assert.equal(prepared.mode, 'annotated')
assert.equal(prepared.rows[0].lineNumber, 1)
assert.equal(prepared.rows.at(-1)?.lineNumber, prepared.rows.length)

const rowBySubstr = (needle: string) => prepared.rows.find((row) => row.code.includes(needle))
assert.equal(rowBySubstr('"code":')?.description, '业务状态码')
assert.equal(rowBySubstr('"message":')?.description, '提示信息')
assert.equal(rowBySubstr('"a/b~c":')?.description, '包含斜杠与波浪号的键')
assert.equal(rowBySubstr('"emptyObj":')?.description, '')

const speciesRows = prepared.rows.filter((row) => row.code.includes('"species_name":'))
assert.equal(speciesRows.length, 2)
assert.equal(speciesRows[0].description, '病虫害物种')
assert.equal(speciesRows[1].description, '病虫害物种')

const algoRows = prepared.rows.filter((row) => row.code.includes('"algorithm_id":'))
assert.equal(algoRows.length, 2)
assert.equal(algoRows[0].description, '')
assert.equal(algoRows[1].description, '')

const severityRows = prepared.rows.filter((row) => row.code.includes('"severity":'))
assert.equal(severityRows.length, 2)
assert.equal(severityRows[0].description, '', 'undocumented field must not be guessed')

// 4. 降级场景：无设计说明、无任何命中路径、非 JSON、JSON 解析失败、原始标量、过大体积（含中文 UTF-8）、过多行数
assert.deepEqual(prepareAnnotatedJson(JSON.stringify(sample), []), { mode: 'plain', reason: 'no-docs' })
assert.deepEqual(
  prepareAnnotatedJson(JSON.stringify(sample), [{ pointer: '/code', description: '   ' }]),
  { mode: 'plain', reason: 'no-docs' }
)
assert.deepEqual(
  prepareAnnotatedJson(JSON.stringify({ error: 'unexpected', trace_id: 't1' }), merged),
  { mode: 'plain', reason: 'no-docs' },
  'zero matched descriptions must fall back to plain view'
)
assert.deepEqual(prepareAnnotatedJson('<html>hello</html>', merged), { mode: 'plain', reason: 'not-json' })
assert.deepEqual(prepareAnnotatedJson('{"code":', merged), { mode: 'plain', reason: 'not-json' })
assert.deepEqual(prepareAnnotatedJson('"plain string"', merged), { mode: 'plain', reason: 'not-json' })

// buildAnnotatedJsonRows 供文档分享页复用
const sharedRows = buildAnnotatedJsonRows({ code: 0 }, [{ pointer: '/code', description: '状态码' }])
assert.equal(sharedRows.length, 3)
assert.equal(sharedRows[1].lineNumber, 2)
assert.equal(sharedRows[1].description, '状态码')

const hugeByBytes = JSON.stringify({ payload: 'x'.repeat(ANNOTATED_JSON_MAX_BYTES + 1024) })
assert.equal(prepareAnnotatedJson(hugeByBytes, merged).mode, 'plain')
assert.equal(
  (prepareAnnotatedJson(hugeByBytes, merged) as { mode: 'plain'; reason: string }).reason,
  'too-large'
)

// 中文每字 3 字节 UTF-8：70_000 个汉字约 210 KB，即使 length < 200_000 也应触发字节上限
const hugeUtf8Json = JSON.stringify({ code: 0, text: '中'.repeat(70_000) })
assert(hugeUtf8Json.length < ANNOTATED_JSON_MAX_BYTES)
assert.deepEqual(prepareAnnotatedJson(hugeUtf8Json, merged), { mode: 'plain', reason: 'too-large' })

const manyLinesJson = JSON.stringify(Array.from({ length: ANNOTATED_JSON_MAX_LINES + 5 }, (_, i) => i))
const tooManyLines = prepareAnnotatedJson(manyLinesJson, [{ pointer: '/*', description: '元素' }])
assert.equal(tooManyLines.mode, 'plain')
assert.equal((tooManyLines as { mode: 'plain'; reason: string }).reason, 'too-large')

// 自定义较小上限也能准确触发 early abort
const customLimit = prepareAnnotatedJson(JSON.stringify(sample), merged, { maxLines: 5 })
assert.equal(customLimit.mode, 'plain')
assert.equal((customLimit as { mode: 'plain'; reason: string }).reason, 'too-large')

console.log('PASS shared annotatedJson unit checks')
