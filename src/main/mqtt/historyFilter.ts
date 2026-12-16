import type { MqttMessageRecord } from '../../shared/mqtt'

export interface HistoryQuery {
  latest: boolean
  limit: number
  seq?: number
  afterSeq?: number
  topic?: string
  search?: string
}

// JS accepts fractional cursors and searches for unmatched UTF-16 surrogates.
export function supportsHistoryQuery(query: HistoryQuery): boolean {
  const validFilter = (value?: string) =>
    value === undefined || (typeof value === 'string' && !/[\ud800-\udfff]/u.test(value))
  return !!query && typeof query.latest === 'boolean' &&
    Number.isSafeInteger(query.limit) && query.limit >= 1 && query.limit <= 5000 &&
    (query.seq === undefined || Number.isSafeInteger(query.seq)) &&
    (query.afterSeq === undefined || Number.isSafeInteger(query.afterSeq)) &&
    validFilter(query.topic) && validFilter(query.search)
}

export function matchesMessage(record: MqttMessageRecord, query: HistoryQuery): boolean {
  if (query.seq !== undefined && record.seq !== query.seq) return false
  if (query.afterSeq !== undefined && record.seq <= query.afterSeq) return false
  if (query.topic && !record.topic.includes(query.topic)) return false
  return !query.search || `${record.topic}\n${record.payload}`.includes(query.search)
}
