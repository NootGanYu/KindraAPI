const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')

// Only the descriptor and synthetic settings supplied by the test may reach the child.
// An empty PATH also proves that the executable can run without a Node installation.
function launch({ command, args = [], env }, home) {
  const child = spawn(command, args, {
    windowsHide: true, cwd: home, stdio: 'pipe',
    env: { SystemRoot: process.env.SystemRoot, PATH: '', HOME: home, APPDATA: home, USERPROFILE: home,
      TMP: home, TEMP: home, ...env }
  })
  const pending = new Map()
  const unexpected = []
  let sequence = 0
  const onFailure = error => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  child.on('error', onFailure)
  child.stdin.on('error', onFailure)
  child.stderr.setEncoding('utf8').on('data', text => unexpected.push(text))
  const closed = new Promise(resolve => child.once('close', code => {
    onFailure(new Error(`MCP process exited with ${code}`))
    resolve(code)
  }))
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { unexpected.push(line); return }
    const request = pending.get(message.id)
    if (!request) { unexpected.push(line); return }
    pending.delete(message.id)
    request.resolve(message)
  })
  function send(line, id, split) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP reply timeout ${id}`)) }, 10000)
      pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value) },
        reject(error) { clearTimeout(timer); reject(error) }
      })
      if (split) {
        const bytes = Buffer.from(line)
        child.stdin.write(bytes.subarray(0, split))
        setTimeout(() => child.stdin.write(bytes.subarray(split)), 5)
      } else child.stdin.write(line)
    })
  }
  function rpc(method, params = {}, id = ++sequence) {
    return send(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', id)
  }
  async function close() {
    try {
      if (child.exitCode === null) child.stdin.end()
      const timer = setTimeout(() => child.kill(), 3000)
      try { assert.equal(await closed, 0) } finally { clearTimeout(timer) }
      assert.deepEqual(unexpected, [], 'unexpected output from MCP child')
    } finally {
      if (child.exitCode === null) child.kill()
    }
  }
  return { child, send, rpc, close }
}
module.exports = { launch }
