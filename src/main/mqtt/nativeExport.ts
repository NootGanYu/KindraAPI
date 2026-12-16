import { loadNativeAddon } from '../nativeAddon'

interface NativeSnapshot {
  close(): void
  takeLegacyShards(): string[] | null
  writeTo(destination: string, csv: boolean): Promise<{ count: number; bytes: number }>
}

type Prepare = (paths: string[]) => Promise<NativeSnapshot>

export function loadMessageExport(): Prepare | undefined {
  const mode = process.env.KINDRA_MQTT_EXPORT
  if (mode === 'typescript') return
  try {
    const binding = loadNativeAddon('mqtt-export')
    if (typeof binding.prepareMessageExport !== 'function' ||
        typeof binding.MessageExport?.prototype?.takeLegacyShards !== 'function' ||
        typeof binding.MessageExport.prototype.writeTo !== 'function' ||
        typeof binding.MessageExport.prototype.close !== 'function') {
      throw new Error('MQTT 导出模块版本不兼容')
    }
    return binding.prepareMessageExport
  } catch (error) {
    if (mode === 'rust') throw error
    console.warn('[mqtt] 原生导出模块不可用，回退至 TypeScript', String(error))
  }
}
