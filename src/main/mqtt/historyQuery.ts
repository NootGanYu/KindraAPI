import { matchesMessage, supportsHistoryQuery, type HistoryQuery } from './historyFilter'

/** Scan one shard in traversal order. null asks V8 to handle a legacy shard. */
export function selectMessageLines(text: string, request: string): string[] | null {
  try {
    const query: HistoryQuery = JSON.parse(request)
    if (!supportsHistoryQuery(query)) return null
    const lines = text.split('\n')
    if (query.latest) lines.reverse()
    const rows: string[] = []
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      const record = JSON.parse(line)
      if (!Number.isSafeInteger(record?.seq) ||
          typeof record.topic !== 'string' || typeof record.payload !== 'string') return null
      if (!matchesMessage(record, query)) continue
      rows.push(line)
      if (rows.length === query.limit) break
    }
    return rows
  } catch {
    return null
  }
}
