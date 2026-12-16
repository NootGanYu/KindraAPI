// Synthetic characterization cases shared by rust-anything and the native smoke test.

function orderSample(count) {
  return JSON.stringify({ code: 200, orders: Array.from({ length: count }, (_, i) => ({
    id: i, amount: 20 + i % 31, user: '用户' + i, paid: i % 2 === 0,
    detail: { city: i % 7 ? '北京' : null, item: '商品' + i % 100, 'x/y~': String(i) }
  })) })
}

const orderDocs = [
  { pointer: '/orders', description: '订单', required: true, type: 'array' },
  { pointer: '/orders/*/id', description: '订单号', type: 'integer', required: true },
  { pointer: '/orders/*/detail/city', description: '城市', type: 'string', nullable: true },
  { pointer: '/total', description: '条数', type: 'integer', doc_only: true }
]

function* samples() {
  for (const raw of [
    '', ' ', 'null', '42', 'invalid', '[]', '{}', '[', '[1] {}', '\r\n [null] ',
    '[1,2.2,null,{},[],true,"x"]', '[1,1.0,2e1,-0,1.5,0.03]', '[true,1,"{{x}}",null]',
    '{"a":["{{a}}",null], "b":"{{}}","c":"{{a\\nb}}","d":"{{{x}}}"}',
    '{"a/b":{"a~b":[{"":[]},{"x y":true}]},"a.b":["🌱",1]}',
    '{"中文🤔":{"a\\"b":[],"*":null},"constructor":"toString"}',
    '[{"x":1},{"y":true,"x":{"z":1}},{"x":[{"k":"v"}]}]',
    '{"z":"ok","2":1,"10":"a","01":1,"0":false}',
    '{"x":1,"y":2,"x":{"k":3}}', '[[[null],[]],[[{"x":1}]]]'
  ]) yield [raw, []]

  yield ['{"id":1}', [{ pointer: '', nullable: true, description: '根对象' }, { pointer: '/id', type: 'integer', required: true }]]
  yield ['{"first":1,"second":2}', [{ pointer: '/first', order: 1 }, { pointer: '/second', order: 0 }]]
  yield ['{"a":1,"b":true}', [
    { pointer: '/a', type: 'number', required: true, enum: [1, 2, 3], enum_descriptions: ['一', '二', '三'], example: 2, default: 1 },
    { pointer: '/b', type: 'boolean', description: ' ', nullable: false, default: false, enum: null, example: null }
  ]]
  yield ['[]', [{ pointer: '/*/name', doc_only: true, type: 'string' }, { pointer: '/*/other' }]]
  yield ['{}', [{ pointer: '/old', description: 'unused' }, { pointer: '/old/nested', doc_only: true, required: true }, { pointer: '/a/b/*/c', doc_only: true }]]
  yield ['{"a":null}', [{ pointer: '/a', description: 'old' }, { pointer: '/a', type: 'string', description: 'new', nullable: false }]]
  yield ['{"a":1,"b":2}', [{ pointer: '/b', order: -0, enum_descriptions: 'n/a' }]]
  yield ['{"a":1}', [{ pointer: '/a', type: 'array' }, { pointer: '/a/*', doc_only: true, type: 'object' }, { pointer: '/a/*/x', doc_only: true, required: true }]]
  yield ['{"x":1}', [{ pointer: '/other/child', doc_only: true, order: -1 }, { pointer: '/a~1b/~0', type: 'string', doc_only: true }]]
  for (const n of [1, 4, 10, 40, 100, 400]) yield [orderSample(n), orderDocs]
}

module.exports = { orderSample, orderDocs, samples }

if (require.main === module) {
  for (const [raw, docs] of samples()) {
    for (const schema of [false, true]) {
      console.log(JSON.stringify({ fn: 'projectDocumentFields', args: [raw, JSON.stringify(docs), schema] }))
    }
  }
}
