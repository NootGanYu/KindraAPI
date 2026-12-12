import assert from 'node:assert/strict'
import { containsMermaid, extractMermaidBlocks } from '../src/shared/mermaid'
import {
  descriptionToHtml,
  descriptionToTextPreservingMermaid,
  sanitizeRichHtml
} from '../src/shared/richText'

// No DOMParser in Node: these assertions deliberately exercise the regex fallback.
assert.equal(typeof Reflect.get(globalThis, 'DOMParser'), 'undefined')

const first = '   ````MeRmAiD title="diagram"\r\nflowchart TD\r\n\r\n  A --> B\r\n```\r\n `````\t'
const second = '~~~MERMAID info `allowed`\r\ngraph LR\r\n  X --> Y\r\n~~~~'
const input = `前言\r\n${first}\r\n\r\n中间\r\n${second}\r\n尾声`
const blocks = extractMermaidBlocks(input)
assert.deepEqual(blocks, [
  { source: 'flowchart TD\n\n  A --> B\n```', start: 4, end: 4 + first.length },
  { source: 'graph LR\n  X --> Y', start: input.indexOf(second), end: input.indexOf(second) + second.length }
])
assert.deepEqual(blocks.map(({ start, end }) => input.slice(start, end)), [first, second])
assert.equal(containsMermaid(input), true)
for (const invalid of [
  '```mermaid\ngraph TD',
  '```mermaid\ngraph TD\n~~~',
  '````mermaid\ngraph TD\n```',
  '```mermaid\ngraph TD\n``` extra',
  '    ```mermaid\ngraph TD\n```',
  '```mermaid info `not allowed`\ngraph TD\n```',
  '```mermaidx\ngraph TD\n```'
]) {
  assert.deepEqual(extractMermaidBlocks(invalid), [])
  assert.equal(containsMermaid(invalid), false)
}
assert.deepEqual(extractMermaidBlocks('````mermaid\nmissing\n~~~mermaid\ngraph TD\n~~~').map((b) => b.source), ['graph TD'])

const diagram = 'flowchart TD\n  A["<b>甲 & 乙</b>"] --> B[\'丙\']'
const placeholder = '<pre class="mermaid">flowchart TD\n  A[&quot;&lt;b&gt;甲 &amp; 乙&lt;/b&gt;&quot;] --&gt; B[&#39;丙&#39;]</pre>'
assert.equal(descriptionToHtml(`第一行\n第二行\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\n末尾`),
  `<p>第一行<br />第二行</p>${placeholder}<p>末尾</p>`)
assert.equal(descriptionToHtml(`<div>头</div>\n\`\`\`mermaid\n${diagram}\n\`\`\`\n<div>尾</div>`),
  `<div>头</div>\n${placeholder}\n<div>尾</div>`)
assert.equal(descriptionToHtml('<div>```mermaid</div><div>graph TD</div><div>A --&gt; B</div><div>```</div>'),
  '<div><pre class="mermaid">graph TD\nA --&gt; B</pre></div>')
assert.equal(descriptionToHtml('<div>~~~mermaid<br>graph LR<br>A --&gt; B<br>~~~</div>'),
  '<div><pre class="mermaid">graph LR\nA --&gt; B</pre></div>')
assert.equal(containsMermaid('<div>~~~mermaid<br>graph LR<br>~~~</div>'), true)
assert.equal(descriptionToHtml('<div>头</div>\n~~~mermaid\nA[<script>label</script> & <div>text</div>]\n~~~'),
  '<div>头</div>\n<pre class="mermaid">A[&lt;script&gt;label&lt;/script&gt; &amp; &lt;div&gt;text&lt;/div&gt;]</pre>')

const stored = '<pre class="mermaid">A &amp; B</pre>'
assert.equal(containsMermaid(stored), true)
assert.equal(containsMermaid("<PRE CLASS='other mermaid  extra'>A</PRE>"), true)
assert.equal(containsMermaid('<pre data-class="mermaid" class="not-mermaid">A</pre>'), false)
assert.equal(containsMermaid('<div class="mermaid">A</div>'), false)
assert.equal(sanitizeRichHtml(stored), stored)
assert.equal(descriptionToHtml(stored), stored)
const preWithFenceText = '<pre class="mermaid">text\n```mermaid\na\n```\n</pre>'
assert.equal(descriptionToHtml(preWithFenceText), preWithFenceText)
assert.equal(descriptionToHtml(`${preWithFenceText}\n~~~mermaid\nb\n~~~`), `${preWithFenceText}\n<pre class="mermaid">b</pre>`)
assert.equal(sanitizeRichHtml(
  '<PRE CLASS="custom mermaid other" style="color:red" data-x="1" title="hint">A &amp; B</PRE>' +
  '<pre class="other">B</pre><pre class="Mermaid">C</pre><div class="mermaid">D</div>' +
  '<pre data-class="mermaid" other:class="mermaid">E</pre>' +
  '<svg>svg</svg><script>script</script><style>style</style>'
), '<pre title="hint" class="mermaid">A &amp; B</pre><pre>B</pre><pre>C</pre><div>D</div><pre>E</pre>')
assert.equal(sanitizeRichHtml('<pre class="code&#9;mermai&#100;">A</pre>'), '<pre class="mermaid">A</pre>')
assert.equal(sanitizeRichHtml('<pre class="x" class="mermaid">A</pre>'), '<pre>A</pre>')

assert.equal(descriptionToHtml('  # 标题\\n一 & 二\r\n\r\n**三**  '), '<p># 标题<br />一 &amp; 二</p><p>**三**</p>')
assert.equal(descriptionToHtml('<p class="legacy">原样<strong>粗体</strong><br>下一行</p><!-- removed -->'),
  '<p>原样<strong>粗体</strong><br />下一行</p>')
assert.equal(descriptionToHtml('首行\n```mermaid\n未闭合'), '<p>首行<br />```mermaid<br />未闭合</p>')

assert.equal(descriptionToTextPreservingMermaid(`头\n\n~~~MERMAID info\n${diagram}\n~~~\n\n尾`),
  `头\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\n尾`)
assert.equal(descriptionToTextPreservingMermaid(`<p>头</p>${stored}<p>尾</p>`), '头\n\n```mermaid\nA & B\n```\n\n尾')
assert.equal(descriptionToTextPreservingMermaid('<p>普通<strong>内容</strong><br>换行</p>'), '普通内容\n换行')
assert.equal(descriptionToTextPreservingMermaid('<pre>普通代码</pre><pre class="mermaid">A &amp;lt; &#60; B</pre>'),
  '普通代码\n\n```mermaid\nA &lt; < B\n```')
assert.deepEqual(extractMermaidBlocks(descriptionToTextPreservingMermaid(input)).map((b) => b.source), blocks.map((b) => b.source))

console.log('Mermaid unit smoke passed (Node fallback)')
