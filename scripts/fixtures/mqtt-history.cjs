// Synthetic inputs for rust-anything record --inputs.
function add(text, query) {
  const request = typeof query === 'string' ? query : JSON.stringify(query)
  console.log(JSON.stringify({ fn: 'selectMessageLines', args: [text, request] }))
}
const record = (seq, topic = '设备/秒⚡️', payload = '温度\n"🪴"') => JSON.stringify({ seq, topic, payload })
const shard = ['\uFEFF' + record(3), record(8, 'a/b', 'ABC='), '', record(4), record(8, 'a/c', 'abc')].join('\r\n')
for (const latest of [true, false]) {
  for (const limit of [1, 2, 3, 300, 5000]) {
    for (const filter of [{}, { afterSeq: 4 }, { afterSeq: 8 }, { seq: 8 }, { seq: -1 }, { topic: 'a/' },
      { topic: 'b', search: 'abc' }, { search: 'b\nAB' }, { topic: '设备', search: '🪴' }, { search: '温度\n"' }]) {
      add(shard, { latest, limit, ...filter })
    }
  }
  for (const input of ['', '\u00a0\r\n', 'null', '[]', 'bad', '{"seq":1}', record(1.5), record(2 ** 53),
    record(null), record(0, 2), record(0, 'ok', {}), record(-1), record(9007199254740991),
    '{"seq":2,"seq":1.0,"topic":"hey","payload":"ok"}', record(1) + '\n{"seq":',
    '\u0085' + record(1), record(1) + '\u2029', record(10, 'x', '\u0000'), record(2, 'a', 'b'.repeat(8000))]) {
    add(input, { latest, limit: 1 })
  }
}
for (const options of [{ limit: 0 }, { limit: 1.1 }, { limit: 5001 }, { afterSeq: null },
  { seq: 2 ** 53 }, { topic: 42 }, { search: true }, { latest: null }]) {
  add(shard, { latest: true, limit: 1, ...options })
}
for (const bad of ['', 'null', '{}', '[3]', 'true', '1']) add(shard, bad)
add(record(1, '🌴'), { latest: true, limit: 1, topic: '\ud83c' })
add(record(1, 'a', '🌴'), { latest: true, limit: 1, search: '\udf34' })
const batch = Array.from({ length: 500 }, (_, i) => record(i, 'device/' + i % 10, 'x'.repeat(300))).join('\n')
add(batch, { latest: true, limit: 100 })
add(batch, { latest: false, afterSeq: 100, limit: 30 })
add(batch, { latest: false, seq: 400, limit: 1 })
add(batch, { latest: true, search: 'absent', limit: 10 })
