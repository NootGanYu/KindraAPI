import { formatMessageRows, parseJsonlText } from './messageRows'
import type { MqttMessageRecord } from '../../shared/mqtt'

/** Pure reference for the native export and the TypeScript fallback. */
export function encodeMessageBatch(shards: string[], csv: boolean): { content: string; count: number } {
  const records: MqttMessageRecord[] = []
  for (const shard of shards) {
    records.push(...(parseJsonlText(shard) as MqttMessageRecord[]))
  }
  records.sort((a, b) => a.seq - b.seq)
  return formatMessageRows(records, csv)
}
