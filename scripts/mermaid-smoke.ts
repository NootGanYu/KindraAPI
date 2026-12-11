import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { startDocServer, stopDocServer } from '../src/main/docs/server'
import * as store from '../src/main/storage/store'
import { createDocSettings, createTarget } from '../src/shared/factories'

async function freePort(): Promise<number> {
  const socket = net.createServer()
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject).listen(0, '127.0.0.1', resolve)
  })
  const port = (socket.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => socket.close(() => resolve()))
  return port
}

function zipEntries(bytes: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  let offset = 0
  while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, 'expected STORE compression')
    const size = bytes.readUInt32LE(offset + 18)
    const nameLength = bytes.readUInt16LE(offset + 26)
    const start = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28)
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength)
    assert(start + size <= bytes.length, 'entry must fit in the archive')
    entries.set(name, bytes.subarray(start, start + size))
    offset = start + size
  }
  return entries
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url)
  assert.equal(response.status, 200, url)
  return response
}

async function assertRendered(window: BrowserWindow, svg: number, fallback: number): Promise<void> {
  const stats = await window.webContents.executeJavaScript(`new Promise((resolve) => {
    const started = Date.now();
    function check() {
      const svg = document.querySelectorAll('div[data-kindra-mermaid="svg"] svg').length;
      const errors = Array.from(document.querySelectorAll('div[data-kindra-mermaid="error"]'));
      const anchors = Array.from(document.querySelectorAll('div[data-kindra-mermaid="svg"] svg a'));
      const navigationAttrs = ['href', 'xlink:href', 'target'].map((name) =>
        anchors.filter((el) => el.hasAttribute(name)).length);
      const state = { svg, errors: errors.map((el) => el.querySelector('code').textContent),
        pending: document.querySelectorAll('pre.mermaid').length, navigationAttrs,
        anchorContents: anchors.filter((el) => el.childElementCount).length };
      if (state.pending === 0 || Date.now() - started >= 8000) resolve(state);
      else setTimeout(check, 50);
    }
    check();
  })`)
  assert.equal(stats.svg, svg, JSON.stringify(stats))
  assert.equal(stats.errors.length, fallback, JSON.stringify(stats))
  assert.equal(stats.pending, 0, JSON.stringify(stats))
  assert.deepEqual(stats.navigationAttrs, [0, 0, 0], JSON.stringify(stats))
  assert(stats.anchorContents > 0, 'SVG links retain their visual contents')
  if (fallback) assert(stats.errors.some((value: string) => value.includes('graph TB\nA -->')))
}

async function main(): Promise<void> {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-mermaid-'))
  app.setPath('userData', userData)
  await app.whenReady()
  let window: BrowserWindow | undefined
  try {
    const project = store.ensureDefaultProject()
    const click = 'href "https://example.invalid/" "test" _blank'
    const introSource = `flowchart LR\n  P --> Q\n  click P ${click}`
    const intro = `~~~MERMAID title=project\n${introSource}\n~~~`
    store.saveProject({ ...project, intro })
    const folder = createTarget(project.project_id, '0', 'folder', 'Group')
    folder.description = '<pre class="other mermaid">graph LR\nF --&gt; G</pre>'
    store.saveTarget(project.project_id, folder)
    const nested = store.saveTarget(
      project.project_id, createTarget(project.project_id, folder.target_id, 'folder', 'Nested')
    )
    const api = createTarget(project.project_id, nested.target_id, 'api', 'Orders')
    const apiSource = `flowchart TD\n  A["A & B"] --> C\n  click A ${click}`
    api.url = 'https://example.invalid/orders'
    const imageSource = 'flowchart LR\nA@{ img: "https://example.invalid/test.png" }'
    api.description = `前言\n\n\`\`\`mermaid\n${apiSource}\n\`\`\`\n\n~~~mermaid\ngraph TB\nA -->\n~~~\n\n~~~mermaid\n${imageSource}\n~~~\n\n尾声`
    store.saveTarget(project.project_id, api)
    const plain = createTarget(project.project_id, '0', 'api', 'Plain')
    plain.description = '普通说明'
    plain.url = 'https://example.invalid/plain'
    store.saveTarget(project.project_id, plain)
    const share = store.createDocShare(project.project_id, {
      name: 'Mermaid Docs', scope: 'project', target_ids: [], settings: createDocSettings({ openapi: true })
    })
    const plainShare = store.createDocShare(project.project_id, {
      name: 'Legacy Docs', scope: 'api', target_ids: [plain.target_id]
    })
    const port = await freePort()
    store.saveDocServiceConfig({ enabled: true, port })
    assert((await startDocServer()).running)
    const base = `http://127.0.0.1:${port}`
    const online = `${base}/share/${share.share_id}`
    const legacy = `${base}/share/${plainShare.share_id}`
    const htmlResponse = await fetchOk(online)
    const csp = htmlResponse.headers.get('content-security-policy') ?? ''
    assert.match(csp, /script-src 'self';/)
    assert.doesNotMatch(csp, /unsafe-eval|worker-src/)
    const html = await htmlResponse.text()
    assert.match(html, /<pre class="mermaid">flowchart LR/)
    assert.match(html, /<script src="\/share-assets\/mermaid\.min\.js"><\/script><script src="\/share-assets\/mermaid-init\.js"><\/script>/)
    assert.doesNotMatch(await (await fetchOk(legacy)).text(), /mermaid-(?:init|block)|mermaid\.min/)
    const assets = ['mermaid.min.js', 'mermaid-init.js']
    for (const asset of assets) {
      const assetUrl = `${base}/share-assets/${asset}`
      const response = await fetchOk(assetUrl)
      assert.equal(response.headers.get('content-type'), 'application/javascript; charset=utf-8')
      assert.match(response.headers.get('cache-control') ?? '', /max-age=\d+/)
      assert((await response.arrayBuffer()).byteLength > 100)
      assert.equal((await fetch(assetUrl, { method: 'POST' })).status, 405)
    }

    const file = path.join(userData, 'download.html')
    const standalone = await (await fetchOk(`${online}/download?format=html`)).text()
    assert.match(standalone, /<script>;\(function \(\)/)
    assert.doesNotMatch(standalone, /<script src=/)
    fs.writeFileSync(file, standalone)
    assert.doesNotMatch(await (await fetchOk(`${legacy}/download?format=html`)).text(), /mermaid-block|<script>/)

    const zip = zipEntries(Buffer.from(await (await fetchOk(`${online}/download?format=zip`)).arrayBuffer()))
    const prefix = 'Mermaid Docs/'
    for (const asset of assets) assert((zip.get(`${prefix}assets/${asset}`)?.length ?? 0) > 100)
    assert.match(zip.get(`${prefix}index.html`)!.toString(), /src="assets\/mermaid\.min\.js"/)
    assert.match(zip.get(`${prefix}Group/index.html`)!.toString(), /src="\.\.\/assets\/mermaid-init\.js"/)
    assert.match(zip.get(`${prefix}Group/Nested/Orders.html`)!.toString(), /src="\.\.\/\.\.\/assets\/mermaid\.min\.js"/)
    assert.doesNotMatch(zip.get(`${prefix}Plain.html`)!.toString(), /mermaid\.min|mermaid-init/)
    const legacyZip = zipEntries(Buffer.from(await (await fetchOk(`${legacy}/download?format=zip`)).arrayBuffer()))
    assert(![...legacyZip.keys()].some((name) => name.includes('/assets/')))
    const extractRoot = path.join(userData, 'zip')
    for (const [name, bytes] of zip) {
      const target = path.resolve(extractRoot, name)
      assert(target.startsWith(`${extractRoot}${path.sep}`))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, bytes)
    }

    const md = await (await fetchOk(`${online}/download?format=md`)).text()
    assert(md.includes(`\`\`\`mermaid\n${apiSource}\n\`\`\``))
    const openapi = await (await fetchOk(`${online}/download?format=openapi`)).json() as {
      info: { description: string }; paths: { '/orders': { get: { description: string } } }
    }
    assert.match(openapi.info.description, /```mermaid\nflowchart LR/)
    assert(openapi.paths['/orders'].get.description.includes(apiSource))

    let allowOnline = true
    const externalRequests: string[] = []
    const testSession = session.fromPartition('mermaid-smoke')
    testSession.webRequest.onBeforeRequest((details, done) => {
      const url = new URL(details.url)
      if (!['http:', 'https:'].includes(url.protocol) || (allowOnline && url.origin === base)) {
        done({})
      } else {
        externalRequests.push(details.url)
        done({ cancel: true })
      }
    })
    window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, session: testSession } })
    const cspViolations: string[] = []
    window.webContents.on('console-message', (event) => {
      if (/violates the following Content Security Policy/i.test(event.message)) cspViolations.push(event.message)
    })
    await window.loadURL(online)
    await assertRendered(window, 2, 0)
    await window.loadURL(`${online}/a/${api.target_id}`)
    await assertRendered(window, 1, 2)
    allowOnline = false
    await window.loadFile(file)
    await assertRendered(window, 3, 2)
    await window.loadFile(path.join(extractRoot, prefix, 'index.html'))
    await assertRendered(window, 2, 0)
    await window.loadFile(path.join(extractRoot, prefix, 'Group', 'Nested', 'Orders.html'))
    await assertRendered(window, 1, 2)
    assert.deepEqual(externalRequests, [], 'Mermaid and offline exports make no network requests')
    assert.deepEqual(cspViolations, [], 'existing share CSP allows Mermaid')
    console.log('Mermaid strict link probe passed (online root/API and offline HTML/ZIP: href/xlink:href/target all 0; anchor contents retained)')
    console.log('Mermaid docs smoke passed (online CSP, offline HTML/ZIP, fallbacks, Markdown/OpenAPI)')
  } finally {
    window?.destroy()
    await stopDocServer()
    // Chromium can retain a temporary profile lock until process exit on Windows.
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* test data only */ }
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
