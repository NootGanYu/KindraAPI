import { app } from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'

const requireNative = createRequire(__filename)

export function loadNativeAddon(name: 'mqtt-export' | 'json-fields') {
  // Development bundles live in out/main, node_modules/.tmp or scripts.
  const base = app?.isPackaged
    ? path.join(process.resourcesPath, 'native')
    : path.resolve(__dirname, path.basename(__dirname) === 'scripts' ? '..' : '../..',
        'resources/native', `${process.platform}-${process.arch}`)
  return requireNative(path.join(base, name + '.node'))
}
