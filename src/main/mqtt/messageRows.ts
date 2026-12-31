import type { MqttMessageRecord } from '../../shared/mqtt'

function csvCell(value: unknown): string {
  const text = String(value ?? '')
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function parseJsonlText(text: string): unknown[] {
  const lines = text.split('\n')
  const out: unknown[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed))
    } catch {
      // 崩溃可能留下最后一行半截记录，跳过即可。
    }
  }
  return out
}

export function formatMessageRows(records: MqttMessageRecord[], csv: boolean) {
  let content: string
  if (csv) {
    const header = [
      'seq',
      'connection_id',
      'session_id',
      'direction',
      'topic',
      'payload',
      'payload_encoding',
      'payload_bytes',
      'qos',
      'retain',
      'received_at'
    ]
    const lines = [header.join(',')]
    for (const record of records) {
      lines.push(
        [
          record.seq,
          record.connection_id,
          record.session_id,
          record.direction,
          record.topic,
          record.payload,
          record.payload_encoding,
          record.payload_bytes,
          record.qos,
          record.retain,
          record.received_at
        ]
          .map(csvCell)
          .join(',')
      )
    }
    content = `${lines.join('\n')}\n`
  } else {
    content = records.map((record) => JSON.stringify(record)).join('\n')
    if (content) content += '\n'
  }
  return { content, count: records.length }
}
