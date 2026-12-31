import { spawn } from 'node:child_process'
import path from 'node:path'

// Never let an inherited production endpoint or project default escape the test profile.
export function spawnTestBridge(infoPath: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(KINDRAAPI_MCP_|API_WORKBENCH_MCP_|KINDRA_DEFAULT_)/i.test(key)))
  env.KINDRAAPI_MCP_INFO = infoPath
  if (env.KINDRA_TEST_MCP_STDIO === 'rust') {
    const binary = process.platform === 'win32' ? 'kindra-mcp.exe' : 'kindra-mcp'
    return spawn(path.resolve('resources/native', `${process.platform}-${process.arch}`, binary), [], { env })
  }
  return spawn(process.execPath, [path.resolve('mcp-stdio.cjs')], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' } })
}
