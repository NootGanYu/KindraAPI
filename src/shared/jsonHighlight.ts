/**
 * 把 JSON 文本渲染为带 key/string/number/literal 颜色标记的 HTML。
 * 大文本编辑器传入 mark 回调时只报告标记范围，省去 HTML 拼接。
 * 函数保持自包含（无模块依赖），以便分享页把同一实现注入浏览器脚本。
 */
export function highlightJsonHtml(
  text: string,
  response = false,
  mark?: (from: number, to: number, className: string) => void
): string {
  const escapeHtml = (value: string): string =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  const tokenPattern =
    /"(?:\\[\s\S]|[^"\\])*"?|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b/g
  let out = ''
  let cursor = 0
  let statusOffset = -1
  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(text))) {
    if (!mark) out += escapeHtml(text.slice(cursor, match.index))
    const token = match[0]
    let cls = 'literal'
    if (token.startsWith('"')) {
      let next = match.index + token.length
      while (next < text.length && /\s/.test(text[next])) next += 1
      cls = text[next] === ':' ? 'key' : 'string'
      // 美化后的响应顶层字段缩进两格。不要给嵌套对象里的编号或请求参数上状态色。
      if (response && cls === 'key' && /^"(code|status|statusCode|status_code)"$/.test(token) &&
          /(?:^|\n)  $/.test(text.slice(Math.max(0, match.index - 3), match.index))) {
        statusOffset = next + 1
        while (statusOffset < text.length && /\s/.test(text[statusOffset])) statusOffset++
      }
    } else if (/^-?\d/.test(token)) {
      cls = 'number'
    }
    if (match.index === statusOffset) {
      if (/^"?2\d\d"?$/.test(token)) cls += ' response-ok'
      if (/^"?[45]\d\d"?$/.test(token)) cls += ' response-error'
    }
    if (mark) mark(match.index, match.index + token.length, 'json-code-' + cls)
    else out += `<span class="json-code-${cls}">${escapeHtml(token)}</span>`
    cursor = match.index + token.length
  }
  out += escapeHtml(text.slice(cursor))
  return mark ? '' : out
}
