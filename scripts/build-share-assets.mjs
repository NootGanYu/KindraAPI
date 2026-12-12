import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'resources', 'share-assets')
const outFile = path.join(outDir, 'mermaid.min.js')

function findMermaidPackageRoot() {
  try {
    return path.dirname(require.resolve('mermaid/package.json'))
  } catch {
    // exports 可能限制子路径；从入口文件向上找 name === 'mermaid' 的 package.json。
    const entry = require.resolve('mermaid')
    let current = path.dirname(entry)
    while (current && current !== path.dirname(current)) {
      const pkgPath = path.join(current, 'package.json')
      if (fs.existsSync(pkgPath)) {
        try {
          if (JSON.parse(fs.readFileSync(pkgPath, 'utf8')).name === 'mermaid') return current
        } catch {
          // 忽略损坏的中间 package.json，继续向上。
        }
      }
      current = path.dirname(current)
    }
    throw new Error('无法定位 mermaid 包目录')
  }
}

fs.mkdirSync(outDir, { recursive: true })

const packageRoot = findMermaidPackageRoot()
const umdSource = path.join(packageRoot, 'dist', 'mermaid.min.js')

if (fs.existsSync(umdSource)) {
  fs.copyFileSync(umdSource, outFile)
  console.log(`[share-assets] copied ${path.relative(root, umdSource)}`)
} else {
  // 某些版本不提供 UMD 产物时，用 esbuild 打成 IIFE 全局 mermaid。
  const { build } = await import('esbuild')
  const entry = require.resolve('mermaid', { paths: [root] })
  await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName: 'mermaid',
    platform: 'browser',
    minify: true,
    outfile: outFile,
    logLevel: 'info'
  })
  console.log(`[share-assets] bundled ${path.relative(root, entry)}`)
}

const size = fs.statSync(outFile).size
if (!size) throw new Error('mermaid 运行时产物为空')
console.log(
  `[share-assets] -> ${path.relative(root, outFile)} (${(size / 1024 / 1024).toFixed(2)} MiB)`
)
