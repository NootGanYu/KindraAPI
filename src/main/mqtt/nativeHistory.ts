import { loadNativeAddon } from '../nativeAddon'
import { supportsHistoryQuery, type HistoryQuery } from './historyFilter'

// On small shards transferring the selected lines can cost more than parsing in V8.
const MIN_HISTORY_BYTES = 1024 * 1024

type ReadHistory = (files: string[], request: string) => Promise<{
  rows: string[]
  legacy: string[]
}>

export function loadHistoryReader(query: HistoryQuery, bytes: number): ReadHistory | undefined {
  const mode = process.env.KINDRA_MQTT_READ
  if (mode === 'typescript' || (mode !== 'rust' && bytes < MIN_HISTORY_BYTES)) return
  if (!supportsHistoryQuery(query)) return
  try {
    const binding = loadNativeAddon('mqtt-export')
    if (typeof binding.readMessageHistory !== 'function') {
      throw new Error('MQTT 消息读取模块版本不兼容')
    }
    return binding.readMessageHistory
  } catch (error) {
    if (mode === 'rust') throw error
    console.warn('[mqtt] 原生读取模块不可用，回退至 TypeScript', String(error))
  }
}
