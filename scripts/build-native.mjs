import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const host = `${process.platform}-${process.arch}`
const target = process.argv[2] || host
if (!['darwin-arm64', 'win32-x64', host].includes(target)) throw new Error(`Unsupported target: ${target}`)

for (const name of ['mqtt-export', 'json-fields', 'mcp-stdio']) {
  const cwd = join(root, 'rust', name)
  const cli = name === 'mcp-stdio'
  const filename = cli ? (target.startsWith('win32-') ? 'kindra-mcp.exe' : 'kindra-mcp') : name + '.node'
  const output = join(root, 'resources', 'native', target, filename)

  // A cross-platform pack may reuse an addon built and tested on the target OS.
  // Reject a stale source tree, a different platform or a mixed pair of files.
  function fingerprint() {
    const hash = createHash('sha256').update(target)
    const sources = cli
      ? ['src/port.rs', 'src/main.rs', 'src/transport.rs', 'src/js.rs', '../../mcp-stdio.cjs']
      : ['src/lib.rs', 'src/port.rs']
    if (name === 'mqtt-export') sources.push('src/history.rs')
    for (const file of ['Cargo.lock', 'Cargo.toml', 'build.rs', ...sources]) {
      hash.update(readFileSync(join(cwd, file), 'utf8').replace(/\r\n/g, '\n'))
    }
    return hash.update(readFileSync(output)).digest('hex')
  }

  if (target !== host) {
    if (!existsSync(output) || !existsSync(output + '.sha256') ||
        readFileSync(output + '.sha256', 'utf8').trim() !== fingerprint()) {
      throw new Error(`Missing or stale ${filename}. Build with npm run build:native on ${target} and copy resources/native/${target}/ before packaging.`)
    }
    console.log(`Verified ${name} for ${target}`)
  } else {
    const log = execFileSync('cargo', [
      'build', '--locked', '--release', '--message-format=json-render-diagnostics'
    ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    const targetName = cli ? 'kindra-mcp' : 'kindra_' + name.replaceAll('-', '_')
    const artifact = log.trim().split('\n').map(line => JSON.parse(line))
      .find(item => item.reason === 'compiler-artifact' && item.target.name === targetName)
    const binary = cli ? artifact?.executable : artifact?.filenames.find(file => /\.(dylib|dll|so)$/.test(file))
    if (!binary) throw new Error(`Missing Cargo artifact for ${host}`)

    mkdirSync(dirname(output), { recursive: true })
    const staging = `${output}.${process.pid}.tmp`
    try {
      copyFileSync(binary, staging)
      renameSync(staging, output)
    } finally {
      rmSync(staging, { force: true })
    }
    if (cli) {
      const pong = execFileSync(output, [], { encoding: 'utf8', timeout: 5000,
        input: '{"jsonrpc":"2.0","method":"ping","id":1}\n' })
      if (JSON.parse(pong).id !== 1) throw new Error('Invalid MCP executable')
    } else {
      const binding = createRequire(import.meta.url)(output)
      if (name === 'mqtt-export') {
        const snapshot = await binding.prepareMessageExport([])
        snapshot.close()
        const page = await binding.readMessageHistory([], JSON.stringify({ latest: true, limit: 1 }))
        if (page.rows.length || page.legacy.length) throw new Error('Invalid MQTT history module')
      } else {
        const { rows } = JSON.parse(binding.projectDocumentFields('{"x":1}', '[]', false))
        if (rows?.[0]?.[1] !== 'integer') throw new Error('Invalid JSON fields module')
      }
    }
    writeFileSync(output + '.sha256', fingerprint() + '\n')
    console.log(`Built and loaded ${name} for ${host}`)
  }
}
