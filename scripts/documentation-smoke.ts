import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import assert from 'node:assert/strict'
import { spawnTestBridge } from './helpers/mcp-stdio'
import * as store from '../src/main/storage/store'
import { buildFieldRows, buildFieldSchema, fieldDocsFromSchema, mergeFieldDocs, normalizeFieldDocs } from '../src/shared/jsonFields'
import { createCustomAttribute, createDocSettings, createTarget } from '../src/shared/factories'
import { startMcpServer, stopMcpServer } from '../src/main/mcp/server'
import { getDocServiceStatus, startDocServer, stopDocServer } from '../src/main/docs/server'
import { parseWindowsIpconfig, pickLanAddress } from '../src/shared/lanAddress'
import { createZip } from '../src/main/docs/zip'
import { fillResponseExample } from '../src/shared/responseExample'

async function freePort(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = (probe.address() as net.AddressInfo).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return port
}

function decodeHtmlText(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** 页面中所有「左 JSON / 右说明」注解表。 */
function annotatedBlocks(page: string): string[] {
  return [...page.matchAll(/<table class="annot">[\s\S]*?<\/table>/g)].map(match => match[0])
}

interface AnnotatedRow {
  line: string
  code: string
  desc: string
}

/** 取出包含指定片段的注解表，按行还原「行号 / 代码 / 说明」。 */
function annotatedRows(page: string, marker: string): AnnotatedRow[] {
  const block = annotatedBlocks(page).find(table => decodeHtmlText(table).includes(marker))
  assert(block, `annotated response block containing ${marker}`)
  return [
    ...block!.matchAll(
      /<tr><td class="annot-ln">([\s\S]*?)<\/td><td class="annot-json">([\s\S]*?)<\/td><td class="annot-desc">([\s\S]*?)<\/td><\/tr>/g
    )
  ].map(match => ({
    line: match[1],
    code: decodeHtmlText(match[2]),
    desc: decodeHtmlText(match[3])
  }))
}

/** 从注解视图（优先）或普通 <pre> 中取出包含指定片段的响应 JSON。 */
function displayedJson(page: string, marker: string): any {
  const block = annotatedBlocks(page).find(table => decodeHtmlText(table).includes(marker))
  if (block) {
    const lines = [...block.matchAll(/<td class="annot-json">([\s\S]*?)<\/td>/g)].map(match =>
      decodeHtmlText(match[1])
    )
    return JSON.parse(lines.join('\n'))
  }
  const blocks = [...page.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map(match => decodeHtmlText(match[1]))
  const pre = blocks.find(text => text.includes(marker))
  assert(pre, `response example pre containing ${marker}`)
  return JSON.parse(pre!)
}

/** 响应示例补全的纯函数回归：容器级 example/default 只作值来源，仍按文档补齐子字段；保留字段名不污染原型。 */
function testResponseExampleFilling(): void {
  const containerExample = fillResponseExample('{}', [
    { pointer: '/data', type: 'object', required: true, nullable: false, enum: null, description: '数据对象', example: { a: 1 } },
    { pointer: '/data/a', type: 'integer', required: true, nullable: false, enum: null, description: '甲' },
    { pointer: '/data/b', type: 'string', required: false, nullable: false, enum: null, description: '乙' }
  ])
  assert.deepEqual(
    containerExample.value,
    { data: { a: 1, b: '' } },
    'object example seeds documented values and still fills missing documented child fields'
  )

  const containerDefault = fillResponseExample('{}', [
    { pointer: '/meta', type: 'object', required: true, nullable: false, enum: null, description: '元数据', default: { total: 3 } },
    { pointer: '/meta/total', type: 'integer', required: true, nullable: false, enum: null, description: '总数' },
    { pointer: '/meta/note', type: 'string', required: false, nullable: false, enum: null, description: '备注', default: 'n/a' }
  ])
  assert.deepEqual(
    containerDefault.value,
    { meta: { total: 3, note: 'n/a' } },
    'object default seeds documented values and still fills missing documented child fields'
  )

  const elementExample = fillResponseExample('{}', [
    { pointer: '/rows', type: 'array', required: true, nullable: false, enum: null, description: '行' },
    { pointer: '/rows/*', type: 'object', required: true, nullable: false, enum: null, description: '行元素', example: { id: 1 } },
    { pointer: '/rows/*/id', type: 'integer', required: true, nullable: false, enum: null, description: '编号' },
    { pointer: '/rows/*/name', type: 'string', required: false, nullable: false, enum: null, description: '名称' }
  ])
  assert.deepEqual(
    elementExample.value,
    { rows: [{ id: 1, name: '' }] },
    'array element example seeds documented values and still fills missing documented child fields'
  )

  const proto = fillResponseExample('{}', [
    { pointer: '/__proto__', type: 'string', required: false, nullable: false, enum: null, description: '保留字字段' }
  ])
  const protoValue = proto.value as Record<string, unknown>
  assert.equal(Object.getPrototypeOf(protoValue), Object.prototype, '__proto__ field must not replace the instance prototype')
  assert.equal(Object.prototype.hasOwnProperty.call(protoValue, '__proto__'), true, '__proto__ field must be an own property')
  assert.equal((protoValue as { __proto__?: unknown }).__proto__, '', '__proto__ field keeps its filled value')
  assert.ok(JSON.stringify(protoValue).includes('"__proto__"'), '__proto__ field survives JSON serialization')
}

async function main(): Promise<void> {
  testResponseExampleFilling()
  assert.equal(
    pickLanAddress([
      { name: 'OpenVPN Wintun', address: '10.8.0.6', family: 'IPv4' },
      { name: '以太网', address: '192.168.1.100', family: 'IPv4' }
    ]),
    '192.168.1.100',
    'VPN adapter must not be selected'
  )
  assert.equal(
    pickLanAddress([
      { name: 'Clash', address: '198.18.0.1', family: 'IPv4' },
      { name: 'WLAN', address: '192.168.1.101', family: 'IPv4' }
    ]),
    '192.168.1.101',
    'Clash TUN address must be excluded'
  )
  assert.equal(
    pickLanAddress([
      { name: 'en0', address: '192.168.5.104', family: 'IPv4' },
      { name: 'utun3', address: '10.8.0.6', family: 'IPv4' }
    ]),
    '192.168.5.104',
    'physical adapter wins on macOS'
  )
  assert.equal(
    pickLanAddress([
      { name: '本地连接* 13', address: '192.168.137.1', family: 'IPv4' },
      { name: 'WLAN', address: '192.168.50.159', family: 'IPv4' }
    ]),
    '192.168.50.159',
    'Windows Wi-Fi Direct virtual adapter must not be selected'
  )
  assert.equal(
    pickLanAddress([
      { name: 'Local Area Connection* 13', address: '192.168.137.1', family: 'IPv4' },
      { name: 'Ethernet', address: '192.168.1.20', family: 'IPv4' }
    ]),
    '192.168.1.20',
    'English Windows Wi-Fi Direct adapter must not be selected'
  )
  assert.equal(
    pickLanAddress([
      { name: 'VMware Network Adapter VMnet1', address: '192.168.46.1', family: 'IPv4' },
      { name: 'WLAN', address: '192.168.50.159', family: 'IPv4' }
    ]),
    '192.168.50.159',
    'VMware adapter must not be selected'
  )
  assert.equal(
    pickLanAddress([{ name: 'tailscale0', address: '100.101.102.103', family: 'IPv4' }]),
    '127.0.0.1',
    'VPN-only addresses must fall back to loopback'
  )
  assert.equal(
    pickLanAddress([{ name: 'Clash', address: '198.18.0.1', family: 'IPv4' }]),
    '127.0.0.1',
    'Clash-only addresses must fall back to loopback'
  )
  assert.equal(
    pickLanAddress([{ name: 'en0', address: '169.254.10.10', family: 'IPv4' }]),
    '127.0.0.1',
    'link-local-only addresses must fall back to loopback'
  )
  assert.equal(
    pickLanAddress([
      { name: '本地连接', address: '192.168.255.6', family: 'IPv4', netmask: '255.255.255.252' },
      { name: 'WLAN', address: '192.168.50.159', family: 'IPv4', netmask: '255.255.254.0' }
    ]),
    '192.168.50.159',
    'point-to-point /30 tunnel adapter must not beat physical LAN subnet'
  )
  assert.equal(
    pickLanAddress([
      {
        name: '本地连接',
        address: '192.168.255.6',
        family: 'IPv4',
        netmask: '255.255.255.0',
        description: 'TAP-Windows Adapter V9 for OpenVPN Connect',
        hasDefaultGateway: true
      },
      {
        name: 'WLAN',
        address: '192.168.50.159',
        family: 'IPv4',
        netmask: '255.255.254.0',
        description: 'Intel(R) Wi-Fi 6 AX200 160MHz',
        hasDefaultGateway: true
      }
    ]),
    '192.168.50.159',
    'virtual adapter description must be excluded even with /24 and default gateway'
  )
  assert.equal(
    pickLanAddress([
      { name: '以太网', address: '192.168.100.5', family: 'IPv4', netmask: '255.255.255.0', hasDefaultGateway: false },
      { name: 'WLAN', address: '192.168.50.159', family: 'IPv4', netmask: '255.255.254.0', hasDefaultGateway: true }
    ]),
    '192.168.50.159',
    'physical adapter with default gateway beats isolated adapter without gateway'
  )
  assert.equal(
    pickLanAddress([
      { name: '本地连接', address: '192.168.255.6', family: 'IPv4', virtual: true, netmask: '255.255.255.0' },
      { name: '办公网络', address: '192.168.50.159', family: 'IPv4', virtual: false, netmask: '255.255.254.0' }
    ]),
    '192.168.50.159',
    'renamed physical adapter beats virtual adapter flagged by metadata'
  )
  const parsedEn = parseWindowsIpconfig([
    'Windows IP Configuration',
    '',
    'Unknown adapter 本地连接:',
    '',
    '   Description . . . . . . . . . . . : TAP-Windows Adapter V9 for OpenVPN Connect',
    '   IPv4 Address. . . . . . . . . . . : 192.168.255.6(Preferred)',
    '   Default Gateway . . . . . . . . . :',
    '',
    'Wireless LAN adapter WLAN:',
    '',
    '   Description . . . . . . . . . . . : Intel(R) Wi-Fi 6 AX200 160MHz',
    '   IPv4 Address. . . . . . . . . . . : 192.168.50.159(Preferred)',
    '   Default Gateway . . . . . . . . . : fe80::1%17',
    '                                       192.168.50.1'
  ].join('\r\n'))
  assert.equal(parsedEn.get('192.168.255.6')?.description, 'TAP-Windows Adapter V9 for OpenVPN Connect')
  assert.equal(parsedEn.get('192.168.255.6')?.hasDefaultGateway, false)
  assert.equal(parsedEn.get('192.168.50.159')?.description, 'Intel(R) Wi-Fi 6 AX200 160MHz')
  assert.equal(parsedEn.get('192.168.50.159')?.hasDefaultGateway, true)
  const parsedZh = parseWindowsIpconfig([
    'Windows IP 配置',
    '',
    '未知适配器 本地连接:',
    '',
    '   描述. . . . . . . . . . . . . . . : TAP-Windows Adapter V9 for OpenVPN Connect',
    '   IPv4 地址 . . . . . . . . . . . . : 192.168.255.6(首选)',
    '   默认网关. . . . . . . . . . . . . :',
    '',
    '无线局域网适配器 WLAN:',
    '',
    '   描述. . . . . . . . . . . . . . . : Intel(R) Wi-Fi 6 AX200 160MHz',
    '   IPv4 地址 . . . . . . . . . . . . : 192.168.50.159(首选)',
    '   默认网关. . . . . . . . . . . . . : 192.168.50.1'
  ].join('\r\n'))
  assert.equal(parsedZh.get('192.168.255.6')?.description, 'TAP-Windows Adapter V9 for OpenVPN Connect')
  assert.equal(parsedZh.get('192.168.255.6')?.hasDefaultGateway, false)
  assert.equal(parsedZh.get('192.168.50.159')?.hasDefaultGateway, true)
  const rootDocs = normalizeFieldDocs([{ pointer: '', nullable: true, description: '根对象' }, { pointer: '/id', type: 'integer', required: true }])!
  assert.equal(rootDocs[0].pointer, '')
  const rootSchema = buildFieldSchema('{"id":1}', rootDocs).schema
  assert.equal(rootSchema.nullable, true)
  assert.equal(rootSchema.description, '根对象')
  assert.deepEqual(rootSchema.required, ['id'])
  const rootRoundTrip = fieldDocsFromSchema(rootSchema).find(doc => doc.pointer === '')
  assert.equal(rootRoundTrip?.nullable, true)
  assert.equal(rootRoundTrip?.description, '根对象')
  assert.equal(mergeFieldDocs(fieldDocsFromSchema(rootSchema), rootDocs).find(doc => doc.pointer === '')?.nullable, true)
  const orderedDocs = normalizeFieldDocs([{ pointer: '/first', order: 1 }, { pointer: '/second', order: 0 }])!
  assert.deepEqual(buildFieldRows('{"first":1,"second":2}', orderedDocs).rows.map(row => row.name), ['second', 'first'])
  assert.deepEqual(Object.keys(buildFieldSchema('{"first":1,"second":2}', orderedDocs).schema.properties as object), ['second', 'first'])
  const archive = createZip([
    { path: '校验/数字.txt', data: '123456789' },
    { path: 'empty', data: '' },
    { path: 'bytes.bin', data: Buffer.from([0, 255, 128, 2]) }
  ])
  const end = archive.length - 22
  assert.equal(archive.readUInt32LE(end), 0x06054b50)
  let central = archive.readUInt32LE(end + 16)
  for (const expected of [0xcbf43926, 0, 0x4a511296]) {
    const local = archive.readUInt32LE(central + 42)
    assert.equal(archive.readUInt32LE(local), 0x04034b50)
    assert.equal(archive.readUInt32LE(local + 14), expected)
    assert.equal(archive.readUInt32LE(central), 0x02014b50)
    assert.equal(archive.readUInt32LE(central + 16), expected)
    central += 46 + archive.readUInt16LE(central + 28)
  }
  assert.equal(central, end)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-docs-'))
  app.setPath('userData', userData)
  // 关闭分享页验收窗口后继续跑余下的 MCP 回归，结束时由 main 显式退出。
  app.on('window-all-closed', () => {})
  await app.whenReady()
  const project = store.ensureDefaultProject()
  const config = { ...store.getMcpConfig(), enabled: true, port: await freePort(), allow_write: true, allow_execute: true, allowed_project_ids: [project.project_id] }
  store.saveMcpConfig(config)
  await startMcpServer()
  const child = spawnTestBridge(store.mcpInfoPath())
  let sequence = 0
  const pending = new Map<number, (value: any) => void>()
  let buffer = ''
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n'), line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      const value = JSON.parse(line)
      pending.get(value.id)?.(value)
    }
  })
  const rpc = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout: ${method}`)) }, 15000)
    pending.set(id, value => { clearTimeout(timer); pending.delete(id); resolve(value) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const response = await rpc('tools/call', { name, arguments: { project_id: project.project_id, ...args } })
    if (response.result?.isError || response.error) throw new Error(JSON.stringify(response.result ?? response.error))
    return JSON.parse(response.result.content[0].text)
  }
  try {
    const initialized = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'documentation-smoke', version: '1' } })
    assert(initialized.result.instructions.includes('交付硬性要求'))
    assert(initialized.result.instructions.includes('接口说明'))
    assert(initialized.result.instructions.includes('完整 http(s)://host/path'))
    assert(initialized.result.instructions.includes('记录与安全'))
    assert(initialized.result.instructions.includes('说明文本格式'), 'instructions 应要求说明分段')
    assert(initialized.result.instructions.includes('段落之间空一行'), 'instructions 应给出分段写法')
    const tools = await rpc('tools/list', {})
    assert(tools.result.tools.some((t: any) => t.name === 'upsert_api' && t.inputSchema.properties.success_response.properties.field_docs.items.properties.enum_descriptions))
    assert(tools.result.tools.some((t: any) => t.name === 'upsert_api' && t.description.includes('每个已知')))
    assert(tools.result.tools.some((t: any) => t.name === 'create_folder' && t.inputSchema.properties.description))
    assert(tools.result.tools.some((t: any) => t.name === 'create_api' && t.inputSchema.properties.url.description.includes('主机名')))
    assert(tools.result.tools.some((t: any) => t.name === 'upsert_api' && t.inputSchema.properties.custom_attributes.items.properties.value))
    const folder = await call('create_folder', { name: '文档目录', description: '订单相关接口' })
    assert.equal(folder.folder.description, '订单相关接口')
    const moved = await call('move_target', { target_id: folder.folder.target_id, description: '订单与支付接口' })
    assert.equal(moved.target.description, '订单与支付接口')
    const state = { path: 'data.items[].state', type: 'integer', required: true, nullable: false, description: '订单状态', enum: [0, 1, 2], enum_descriptions: ['待审核', '通过', '驳回'], default: 0, example: 1 }
    const created = await call('upsert_api', {
      source_key: 'smoke.order.detail', name: 'MCP 文档验证', method: 'GET', url: 'http://localhost/orders/detail?id=order_001',
      description: '订单详情接口',
      query: [
        { key: 'id', value: 'order_001', type: 'string', checked: true, required: true, nullable: false, description: '订单标识', enum: null },
        { key: 'disabled', value: 'x', type: 'string', checked: false, required: false, nullable: false, description: '未启用也应显示', enum: null }
      ],
      body: { mode: 'none' },
      success_response: { raw: { data: { items: [{ state: 1 }] } }, field_docs: [
        { path: 'data', type: 'object', required: false, nullable: false, enum: null, description: '响应数据' },
        { path: 'data.items', type: 'array', required: false, nullable: false, enum: null, description: '订单列表' },
        { path: 'data.items[]', type: 'object', required: false, nullable: false, enum: null, description: '订单项' },
        state,
        { path: 'data.note', type: 'string', required: false, description: '不在示例中的字段', nullable: true, enum: null }
      ] }
    })
    const id = created.target_id
    assert(created.created)
    assert(created.documentation.complete, JSON.stringify(created.documentation.issues))
    assert(!created.documentation.issues.some((issue: any) => issue.path === 'query.id'))
    const update = await call('upsert_api', { source_key: 'smoke.order.detail', success_response: { field_docs: [{ path: state.path, description: '新的状态说明' }] } })
    assert.equal(update.target_id, id)
    assert(!update.created)
    assert.equal(store.listTargets(project.project_id).filter(t => t.target_type === 'api').length, 1)
    assert.deepEqual(update.api.response.example[0].field_docs.find((d: any) => d.pointer.endsWith('/state')).enum, [0, 1, 2])
    const before = JSON.stringify(store.getTarget(project.project_id, id))
    await assert.rejects(() => call('upsert_api', { target_id: id, name: '必须回滚', success_response: { field_docs: [{ path: state.path, enum: ['wrong'] }] } }))
    assert.equal(JSON.stringify(store.getTarget(project.project_id, id)), before)
    await assert.rejects(() => call('upsert_api', { target_id: id, success_response: { raw: { data: { items: [{ state: 1 }, { state: 'wrong' }] } } } }))
    assert.equal(JSON.stringify(store.getTarget(project.project_id, id)), before)
    await assert.rejects(() => call('upsert_api', { source_key: 'bad.create', name: '非法接口', url: '/bad', body: { mode: 'json', raw: '{' } }))
    assert.equal(store.listTargets(project.project_id).filter(t => t.target_type === 'api').length, 1)
    const legacy = await call('update_api', { target_id: id, response_example: { raw: { data: { items: [] } } } })
    assert(legacy.api.response.example[0].field_docs.some((d: any) => d.description === '新的状态说明'))

    // 接口说明可内嵌原型图：MCP 写入后保留 <img>，危险标签被清洗，分享页能渲染。
    const bigData = 'data:image/webp;base64,' + 'A'.repeat(1_500_000)
    const withPrototype = await call('upsert_api', {
      target_id: id,
      description: '<p>原型位置</p><img src="' + bigData + '" alt="页面对应位置"><script>alert(1)</script>'
    })
    const rawDesc = String(withPrototype.api.description)
    assert(rawDesc.includes('<img') && rawDesc.includes(bigData.slice(0, 60)), 'MCP 应保留内嵌原型图 <img>')
    assert(!rawDesc.includes('<script'), 'MCP 应清洗 script 标签')
    const storedDesc = String(store.getTarget(project.project_id, id)?.description)
    assert(storedDesc.includes('<img') && !storedDesc.includes('<script'), '落盘说明应保留图片并去脚本')
    console.log('done')

    const docPort = await freePort()
    store.saveDocServiceConfig({ enabled: true, port: docPort })
    await startDocServer()
    store.saveDocServiceConfig({ ...store.getDocServiceConfig(), host_override: '192.168.1.50' })
    assert.equal(
      getDocServiceStatus().base_url,
      `http://192.168.1.50:${docPort}`,
      'manual share address override'
    )
    store.saveDocServiceConfig({ ...store.getDocServiceConfig(), host_override: '' })
    const expectedLan = pickLanAddress(
      Object.entries(os.networkInterfaces()).flatMap(([name, items]) =>
        (items ?? []).map(item => ({
          name,
          address: item.address,
          family: item.family,
          internal: item.internal,
          netmask: item.netmask
        }))
      )
    )
    assert.equal(
      getDocServiceStatus().base_url,
      `http://${expectedLan}:${docPort}`,
      'share address is resolved dynamically'
    )
    const share = store.createDocShare(project.project_id, { name: '文档验证', scope: 'project', target_ids: [], settings: createDocSettings({ openapi: true }) })
    const base = `http://127.0.0.1:${docPort}/share/${share.share_id}`
    const html = await (await fetch(`${base}/a/${id}`)).text()
    const docLayoutRule = html.match(/\.doc-layout\{([^}]*)\}/)?.[1] ?? ''
    const docNavRule = html.match(/\.doc-nav\{([^}]*)\}/)?.[1] ?? ''
    const docFooterRule = html.match(/\.doc-footer\{([^}]*)\}/)?.[1] ?? ''
    assert(!html.includes('max-width:1340px'), 'doc reader layout must not cap width at 1340px')
    assert(docLayoutRule.includes('display:flex') && docLayoutRule.includes('align-items:flex-start'), 'doc reader layout keeps full-width flex')
    assert(!/\bmax-width\b/.test(docLayoutRule) && !/margin\s*:\s*0\s+auto/.test(docLayoutRule), 'doc reader layout is neither width-capped nor auto-centered')
    assert(docNavRule.includes('width:274px'), 'doc nav keeps its 274px width')
    assert(docNavRule.includes('padding:22px 14px 60px 16px'), 'doc nav hugs the left edge')
    assert(docFooterRule.includes('padding:0 44px 40px 318px'), 'doc footer stays aligned with the article column')
    assert(!/\bmax-width\b/.test(docFooterRule), 'doc footer has no width cap')
    assert(html.includes('@media (max-width:900px)'), 'responsive breakpoint is preserved')
    assert(!html.includes('max-width:780px'), 'hero description text is full width')
    for (const text of ['响应字段说明', '新的状态说明', '待审核', '不在示例中的字段', '未启用也应显示', 'Query 参数', 'order_001', '无请求体', '可为 null', '待补充']) assert(html.includes(text), text)
    assert(html.includes('id="nav-search-input"'), 'share nav renders search input')
    assert(html.includes('data-path="/orders/detail"'), 'share nav exposes api path for search')
    assert(
      html.includes('class="top-github"') &&
        html.includes('href="https://github.com/NootGanYu/KindraAPI"') &&
        html.includes('target="_blank" rel="noopener noreferrer"') &&
        html.includes('viewBox="0 0 16 16"'),
      'share top bar links to the GitHub repository with the GitHub logo'
    )
    const markdown = await (await fetch(`${base}/download?format=md`)).text()
    assert(markdown.includes('新的状态说明') && markdown.includes('待审核'))
    const openapi: any = await (await fetch(`${base}/download?format=openapi`)).json()
    if (expectedLan !== '127.0.0.1') {
      assert(
        html.includes(`http://${expectedLan}/orders/detail`),
        'loopback request example uses the share LAN address'
      )
      assert(
        html.includes(`示例地址已替换为分享者内网地址（${expectedLan}）`),
        'replacement is explained on the share page'
      )
      assert(markdown.includes('示例地址已替换为分享者内网地址'), 'markdown explains the replacement')
      assert(
        openapi.servers.every((server: any) => !/localhost|127\.0\.0\.1/.test(server.url)),
        'openapi servers avoid loopback hosts'
      )
    }
    const operation = openapi.paths['/orders/detail'].get
    const schema = operation.responses['200'].content['application/json'].schema
    const importedState = schema.properties.data.properties.items.items.properties.state
    assert.deepEqual(importedState.enum, [0, 1, 2])
    assert.deepEqual(importedState['x-enum-descriptions'], ['待审核', '通过', '驳回'])
    assert.equal(importedState.nullable, false)
    assert.equal(importedState.default, 0)
    assert(!schema.required?.includes('data'), 'child requirement must not make optional ancestor required')
    assert(operation.parameters.some((p: any) => p.name === 'id'))
    assert(operation.parameters.some((p: any) => p.name === 'disabled' && p.required === false))
    assert(!operation.requestBody)

    // 响应示例补全：raw 优先、非必填补齐、空数组出元素、未登记字段保留；仅展示、不写回 raw。
    const filledDefinition = {
      source_key: 'smoke.filled.example',
      name: '响应补全验证',
      method: 'GET',
      url: 'http://localhost/filled/example',
      description: '验证分享响应示例按字段文档补全',
      body: { mode: 'none' },
      success_response: {
        raw: { success: true, data: { items: [], kept: 'raw-value', extra: 42 } },
        field_docs: [
          { path: 'success', type: 'boolean', required: true, nullable: false, enum: null, description: '成功标识' },
          { path: 'data', type: 'object', required: true, nullable: false, enum: null, description: '数据对象' },
          { path: 'data.items', type: 'array', required: true, nullable: false, enum: null, description: '条目列表' },
          { path: 'data.items[]', type: 'object', required: true, nullable: false, enum: null, description: '条目' },
          { path: 'data.items[].id', type: 'integer', required: true, nullable: false, enum: null, description: '条目标识' },
          { path: 'data.items[].label', type: 'string', required: false, nullable: true, enum: null, description: '条目名称', example: '示例标签' },
          { path: 'data.items[].kind', type: 'string', required: false, nullable: true, enum: ['alpha', 'beta'], enum_descriptions: ['甲', '乙'], description: '条目种类' },
          { path: 'data.items[].count', type: 'integer', required: false, nullable: true, enum: null, description: '条目数量', default: 7 },
          { path: 'data.items[].active', type: 'boolean', required: false, nullable: true, enum: null, description: '是否启用' },
          { path: 'data.kept', type: 'string', required: false, nullable: false, enum: null, description: '已有值' },
          { path: 'data.extra', type: 'integer', required: false, nullable: false, enum: null, description: '稍后移除文档的字段' },
          { path: 'data.note', type: 'string', required: false, nullable: true, enum: null, description: '补入的说明字段' },
          { path: 'page', type: 'integer', required: true, nullable: false, enum: null, description: '页码' }
        ]
      }
    }
    const filled = await call('upsert_api', filledDefinition)
    const filledId = filled.target_id
    // 构造真实历史数据：raw 中存在、字段文档未登记的字段必须原样保留。
    const documented = store.getTarget(project.project_id, filledId)!
    documented.response!.example![0].field_docs = documented.response!.example![0].field_docs!.filter(
      doc => doc.pointer !== '/data/extra'
    )
    store.saveTarget(project.project_id, documented)
    const filledPage = await (await fetch(`${base}/a/${filledId}`)).text()
    const filledShown = displayedJson(filledPage, '"extra": 42')
    assert.equal(filledShown.success, true, 'raw value is kept')
    assert.equal(filledShown.data.kept, 'raw-value', 'raw registered value wins')
    assert.equal(filledShown.data.extra, 42, 'raw field without documentation is kept')
    assert.equal(filledShown.page, 0, 'missing field is filled with its type placeholder')
    assert.equal(filledShown.data.note, '', 'nullable non-required string is not filled with null')
    assert.equal(filledShown.data.items.length, 1, 'empty array becomes one element')
    const filledItem = filledShown.data.items[0]
    assert.equal(filledItem.id, 0, 'integer element placeholder')
    assert.equal(filledItem.label, '示例标签', 'example beats default and enum')
    assert.equal(filledItem.kind, 'alpha', 'enum[0] is used when example/default are absent')
    assert.equal(filledItem.count, 7, 'default is used before type placeholder')
    assert.equal(filledItem.active, false, 'boolean placeholder is not null')
    const filledStored = store.getTarget(project.project_id, filledId)!
    assert.deepEqual(
      JSON.parse(filledStored.response!.example![0].raw!),
      { success: true, data: { items: [], kept: 'raw-value', extra: 42 } },
      'fill must not write back the persisted raw'
    )
    const filledTarget = store.getTarget(project.project_id, filledId)!
    filledTarget.response!.example!.push({
      example_id: 'existing-item',
      expect: { code: 200 },
      raw: JSON.stringify({ data: { items: [{ id: 9 }], kept: 'second' } }),
      field_docs: structuredClone(filledStored.response!.example![0].field_docs!)
    })
    store.saveTarget(project.project_id, filledTarget)
    const existingPage = await (await fetch(`${base}/a/${filledId}`)).text()
    const existingShown = displayedJson(existingPage, '"id": 9')
    assert.equal(existingShown.data.items.length, 1, 'existing array elements are kept')
    assert.equal(existingShown.data.items[0].id, 9, 'existing element value wins')
    assert.equal(existingShown.data.items[0].label, '示例标签', 'existing element missing fields are filled')
    assert.equal(existingShown.data.kept, 'second', 'second example keeps its own raw value')
    const filledHtmlExport = await (await fetch(`${base}/a/${filledId}/download?format=html`)).text()
    assert.deepEqual(
      displayedJson(filledHtmlExport, '"extra": 42'),
      filledShown,
      'HTML export uses the same filled response example'
    )

    // 注解视图：左带行号 JSON、右逐行 description；容器行取路径说明、闭合行留空；下方保留完整 8 列表。
    assert(filledPage.includes('class="annot-scroll"'), 'response example uses annotated left/right view')
    assert.equal(annotatedBlocks(filledPage).length, 1, 'single response example renders one annotated block')
    assert.equal(annotatedBlocks(existingPage).length, 2, 'each response example renders its own annotated block')
    const annotated = annotatedRows(filledPage, '"extra": 42')
    const rowFor = (needle: string): AnnotatedRow => {
      const row = annotated.find(candidate => candidate.code.trim().includes(needle))
      assert(row, `annotated row containing ${needle}`)
      return row!
    }
    assert.equal(rowFor('"success": true').desc, '成功标识', 'right column shows the field description')
    assert.equal(rowFor('"data": {').desc, '数据对象', 'container opening line carries its path description')
    assert.equal(rowFor('"items": [').desc, '条目列表', 'array opening line carries its path description')
    assert.equal(rowFor('"label": "示例标签"').desc, '条目名称', 'right column shows only the description text')
    assert.equal(rowFor('"page": 0').desc, '页码', 'filled placeholder field is annotated')
    assert(
      annotated.some(row => row.code.trim() === '{' && row.desc === '条目'),
      'array element opening line carries the element description'
    )
    const closingRows = annotated.filter(row => ['}', '},', ']', '],'].includes(row.code.trim()))
    assert(closingRows.length > 0, 'annotated view has closing lines')
    assert(closingRows.every(row => row.desc === ''), 'closing lines have empty description')
    assert.equal(annotated[0].line, '1', 'left column numbering starts at 1')
    assert.deepEqual(
      annotated.map(row => row.line),
      annotated.map((_row, index) => String(index + 1)),
      'left column line numbers are sequential'
    )
    for (const heading of ['字段', '类型', '必填/必有', '可为 null', '说明', '枚举及含义', '默认值', '示例值']) {
      assert(filledPage.includes(`<th>${heading}</th>`), `complete field table keeps column ${heading}`)
    }
    assert(filledPage.includes('.annot-scroll{overflow-x:auto'), 'annotated view scrolls horizontally on narrow screens')
    assert.equal(annotatedBlocks(filledHtmlExport).length, 2, 'HTML export renders the same annotated blocks')

    // 请求体注解视图：与响应示例同一套补全与逐行说明，仅展示不回写；可编辑态仍为文本框。
    const requestBodyApi = await call('upsert_api', {
      source_key: 'smoke.request.body.annotated',
      name: '请求体注解验证',
      method: 'POST',
      url: 'http://localhost/request/annotated',
      description: '验证请求体按字段文档补全并注解',
      body: {
        mode: 'json',
        raw: JSON.stringify({ name: '真实请求', nested: { kept: true } }),
        field_docs: [
          { path: 'name', type: 'string', required: true, nullable: false, enum: null, description: '请求名称' },
          { path: 'nested', type: 'object', required: true, nullable: false, enum: null, description: '嵌套对象' },
          { path: 'nested.kept', type: 'boolean', required: true, nullable: false, enum: null, description: '已有字段' },
          { path: 'nested.filled', type: 'integer', required: false, nullable: false, enum: null, description: '补入的整数字段', default: 3 },
          { path: 'requestOnly', type: 'string', required: false, nullable: true, enum: null, description: '仅请求体字段', example: 'req-only' }
        ]
      },
      success_response: {
        raw: { ok: true },
        field_docs: [{ path: 'ok', type: 'boolean', required: true, nullable: false, enum: null, description: '状态' }]
      }
    })
    const requestBodyId = requestBodyApi.target_id
    const requestPage = await (await fetch(`${base}/a/${requestBodyId}`)).text()
    assert(
      requestPage.includes('已按字段文档补全，仅用于展示，实际发送以真实请求体为准'),
      'request body shows the filled-only hint'
    )
    assert(requestPage.includes('请求体字段说明'), 'request body keeps the field documentation table')
    assert.equal(annotatedBlocks(requestPage).length, 2, 'request and response each render an annotated block')
    const requestRows = annotatedRows(requestPage, '"requestOnly"')
    const requestRow = (needle: string): AnnotatedRow => {
      const row = requestRows.find(candidate => candidate.code.trim().includes(needle))
      assert(row, `request annotated row containing ${needle}`)
      return row!
    }
    assert.equal(requestRow('"name": "真实请求"').desc, '请求名称', 'request row shows its field description')
    assert.equal(requestRow('"kept": true').desc, '已有字段', 'request raw value is kept')
    assert.equal(requestRow('"filled": 3').desc, '补入的整数字段', 'request missing field is filled from default')
    assert.equal(
      requestRow('"requestOnly": "req-only"').desc,
      '仅请求体字段',
      'request missing field is filled from example'
    )
    assert.deepEqual(
      JSON.parse(store.getTarget(project.project_id, requestBodyId)!.request!.body!.raw!),
      { name: '真实请求', nested: { kept: true } },
      'request body fill must not write back the persisted raw'
    )
    const requestHtmlExport = await (await fetch(`${base}/a/${requestBodyId}/download?format=html`)).text()
    assert.equal(annotatedBlocks(requestHtmlExport).length, 2, 'HTML export renders request and response annotated blocks')
    const offlineFile = path.join(userData, 'annotation.html')
    fs.writeFileSync(offlineFile, requestHtmlExport)
    const preview = new BrowserWindow({ show: false, width: 1024, webPreferences: { sandbox: true } })
    try {
      for (const offline of [false, true]) {
        if (offline) await preview.loadFile(offlineFile)
        else await preview.loadURL(`${base}/a/${requestBodyId}`)
        const result = await preview.webContents.executeJavaScript(`(async () => {
          const [request, response] = document.querySelectorAll('.annot-split')
          const divider = request.querySelector('.annot-divider')
          const desc = request.querySelector('.annot-desc')
          const before = desc.getBoundingClientRect().left
          divider.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft',bubbles:true}))
          const after = desc.getBoundingClientRect().left
          const copied = []
          Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => copied.push(text)}})
          request.querySelector('[data-column=json]').click()
          response.querySelector('[data-column=desc]').click()
          await new Promise(resolve => setTimeout(resolve, 0))
          const cleanCopy = !document.querySelector('.annot-head,.copy-toast') &&
            document.querySelectorAll('.annot-copy.copied').length === 2 &&
            [...document.querySelectorAll('.annot-copy')].every(el => !el.textContent && el.title && el.title === el.getAttribute('aria-label'))
          const cell = request.querySelector('.annot-json')
          cell.click()
          cell.textContent = 'x'.repeat(500)
          desc.textContent = '长说明'.repeat(200)
          return {moved:after < before, independent:response.querySelector('.annot-divider').getAttribute('aria-valuenow'),
            copied, cleanCopy, active:cell.parentElement.classList.contains('annot-active'),
            wrapped:[cell,desc].every(el=>el.scrollWidth<=el.clientWidth+1) && cell.offsetHeight===desc.offsetHeight}
        })()`)
        assert(result.moved && result.wrapped && result.active && result.cleanCopy, JSON.stringify(result))
        assert.equal(result.independent, '52')
        assert.equal(JSON.parse(result.copied[0]).name, '真实请求')
        assert.equal(result.copied[1], '状态')
      }
      console.log('PASS 在线文档及离线 HTML 请求与响应分栏独立调整、换行对齐、复制和行高亮')
    } finally {
      preview.destroy()
    }

    // 在线调试可编辑态：请求体保留文本框，不做注解。
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, allow_debug: true })
    })
    const debugRequestPage = await (await fetch(`${base}/a/${requestBodyId}`)).text()
    assert(debugRequestPage.includes('class="body-edit"'), 'editable request body keeps its textarea')
    assert(
      !annotatedBlocks(debugRequestPage).some(block => decodeHtmlText(block).includes('"requestOnly"')),
      'editable request body is not annotated'
    )
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, allow_debug: false })
    })

    // 非 JSON 请求体保持原样：普通代码块，不注解。
    const rawBodyApi = await call('upsert_api', {
      source_key: 'smoke.request.body.raw',
      name: '非 JSON 请求体',
      method: 'POST',
      url: 'http://localhost/request/raw',
      description: '非 JSON 请求体保持代码块',
      body: { mode: 'raw', raw: 'plain request body' },
      success_response: {
        raw: { ok: true },
        field_docs: [{ path: 'ok', type: 'boolean', required: true, nullable: false, enum: null, description: '状态' }]
      }
    })
    const rawBodyPage = await (await fetch(`${base}/a/${rawBodyApi.target_id}`)).text()
    assert(rawBodyPage.includes('<pre>plain request body</pre>'), 'non-JSON request body stays a code block')
    assert(
      !annotatedBlocks(rawBodyPage).some(block => decodeHtmlText(block).includes('plain request body')),
      'non-JSON request body is not annotated'
    )

    // JSON 请求体缺少字段文档时退回普通代码块，不显示补全提示、不做注解。
    const noDocsApi = await call('upsert_api', {
      source_key: 'smoke.request.body.no-docs',
      name: '无字段文档请求体',
      method: 'POST',
      url: 'http://localhost/request/no-docs',
      description: 'JSON 请求体缺少字段文档',
      body: {
        mode: 'json',
        raw: JSON.stringify({ legacyNoDocs: 'raw' }),
        field_docs: [
          { path: 'legacyNoDocs', type: 'string', required: true, nullable: false, enum: null, description: '临时说明' }
        ]
      },
      success_response: {
        raw: { ok: true },
        field_docs: [{ path: 'ok', type: 'boolean', required: true, nullable: false, enum: null, description: '状态' }]
      }
    })
    const noDocsTarget = store.getTarget(project.project_id, noDocsApi.target_id)!
    noDocsTarget.request!.body!.field_docs = []
    store.saveTarget(project.project_id, noDocsTarget)
    const noDocsPage = await (await fetch(`${base}/a/${noDocsApi.target_id}`)).text()
    assert(
      !noDocsPage.includes('已按字段文档补全，仅用于展示，实际发送以真实请求体为准'),
      'no field docs must not show the fill hint'
    )
    assert(
      !annotatedBlocks(noDocsPage).some(block => decodeHtmlText(block).includes('legacyNoDocs')),
      'no field docs must not annotate the request body'
    )
    assert(
      noDocsPage.includes('&quot;legacyNoDocs&quot;: &quot;raw&quot;'),
      'no field docs falls back to the raw code block'
    )

    // 非 JSON 响应体降级为普通代码块，不注解、不报错、不空白。
    const nonJson = await call('upsert_api', {
      source_key: 'smoke.nonjson.example',
      name: '非 JSON 响应',
      method: 'GET',
      url: 'http://localhost/nonjson/example',
      description: '非 JSON 响应体降级为代码块',
      body: { mode: 'none' },
      success_response: {
        raw: { ok: true },
        field_docs: [
          { path: 'ok', type: 'boolean', required: true, nullable: false, enum: null, description: '状态' }
        ]
      }
    })
    const nonJsonTarget = store.getTarget(project.project_id, nonJson.target_id)!
    nonJsonTarget.response!.example![0].raw = 'plain text response'
    store.saveTarget(project.project_id, nonJsonTarget)
    const nonJsonPage = await (await fetch(`${base}/a/${nonJson.target_id}`)).text()
    assert(nonJsonPage.includes('<pre>plain text response</pre>'), 'non-JSON response degrades to a code block')
    assert(!nonJsonPage.includes('class="annot"'), 'non-JSON response is not annotated')

    const filledMarkdown = await (await fetch(`${base}/a/${filledId}/download?format=md`)).text()
    assert(filledMarkdown.includes('"items": []'), 'Markdown keeps the real raw example')

    const setVersion = (openapi_version: '3.1' | '3.0' | '2.0'): void => {
      store.updateDocShare(project.project_id, share.share_id, {
        name: share.name,
        scope: share.scope,
        target_ids: share.target_ids,
        settings: createDocSettings({ ...share.settings, openapi: true, openapi_version })
      })
    }
    setVersion('3.1')
    const spec31: any = await (await fetch(`${base}/download?format=openapi`)).json()
    assert.equal(spec31.openapi, '3.1.0')
    const note31 = spec31.paths['/orders/detail'].get.responses['200'].content['application/json'].schema.properties.data.properties.note
    assert.deepEqual(note31.type, ['string', 'null'], '3.1 expresses nullable as type array')
    assert.equal(note31.nullable, undefined)
    setVersion('2.0')
    const spec20: any = await (await fetch(`${base}/download?format=openapi`)).json()
    assert.equal(spec20.swagger, '2.0')
    assert.equal(spec20.openapi, undefined)
    assert(spec20.paths['/orders/detail'].get.parameters.some((p: any) => p.name === 'id'))
    assert(spec20.paths['/orders/detail'].get.responses['200'].schema, 'swagger response schema')
    assert.equal(
      spec20.paths['/orders/detail'].get.responses['200'].schema.properties.data.properties.note['x-nullable'],
      true,
      'swagger keeps nullability'
    )
    assert(
      (spec20.paths['/orders/detail'].get.produces ?? []).includes('application/json'),
      'swagger produces follows response content type'
    )
    setVersion('3.0')

    const environment = store.listEnvironments(project.project_id)[0]
    store.saveEnvironment(project.project_id, {
      ...environment,
      env_var_list: {
        ...environment.env_var_list,
        baseUrl: { current_value: 'http://api.example.test', initial_value: '', is_checked: 1 }
      }
    })
    const probe = await call('upsert_api', { source_key: 'smoke.env.probe', name: '环境变量验证', description: '验证分享环境变量解析的接口', method: 'GET', url: '{{baseUrl}}/env/probe', body: { mode: 'none' } })
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, env_id: environment.env_id })
    })
    const envHtml = await (await fetch(`${base}/a/${probe.target_id}`)).text()
    assert(envHtml.includes('http://api.example.test/env/probe'), 'share page resolves environment variables')
    assert(envHtml.includes('环境：'), 'share page labels the active environment')
    const envMarkdown = await (await fetch(`${base}/download?format=md`)).text()
    assert(envMarkdown.includes('http://api.example.test/env/probe'))
    assert(envMarkdown.includes('展示环境'))
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings })
    })

    const logo ='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, logo })
    })
    const logoHtml = await (await fetch(`${base}/a/${id}`)).text()
    assert(logoHtml.includes('data:image/png;base64,'), 'custom share logo renders')
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, logo: 'javascript:alert(1)' })
    })
    assert.equal(store.getDocShare(project.project_id, share.share_id)!.settings.logo, '', 'invalid logo is dropped')

    const owner = store.saveCustomAttribute(
      project.project_id,
      createCustomAttribute(project.project_id, {
        field_name: '负责人',
        field_type: 'radio',
        extra: [{ key: 'o1', label: '张三', value: 'zhangsan' }]
      })
    )
    const withAttribute = await call('upsert_api', {
      target_id: id,
      custom_attributes: [{ attribute_id: owner.attribute_id, value: 'zhangsan' }]
    })
    assert.equal(withAttribute.api.custom_attributes[owner.attribute_id], 'zhangsan', 'MCP writes custom attributes')
    await assert.rejects(
      () => call('upsert_api', { target_id: id, custom_attributes: [{ attribute_id: owner.attribute_id, value: 'nobody' }] }),
      'invalid option rejected'
    )
    await assert.rejects(
      () => call('upsert_api', { target_id: id, custom_attributes: [{ attribute_id: 'missing', value: 'x' }] }),
      'unknown attribute rejected'
    )
    store.updateDocShare(project.project_id, share.share_id, {
      name: share.name,
      scope: share.scope,
      target_ids: share.target_ids,
      settings: createDocSettings({ ...share.settings, attribute_list: [owner.attribute_id] })
    })
    const attrHtml = await (await fetch(`${base}/a/${id}`)).text()
    assert(attrHtml.includes('负责人') && attrHtml.includes('张三'), 'share page shows custom attributes')
    const attrMarkdown = await (await fetch(`${base}/download?format=md`)).text()
    assert(attrMarkdown.includes('负责人：张三'), 'markdown shows custom attributes')
    const cleared = await call('upsert_api', {
      target_id: id,
      custom_attributes: [{ attribute_id: owner.attribute_id, value: null }]
    })
    assert.equal(cleared.api.custom_attributes[owner.attribute_id], undefined, 'null clears custom attribute')

    const echoPort = await freePort()
    const echoServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ debug: 'debug-ok' }))
    })
    await new Promise<void>(resolve => echoServer.listen(echoPort, '127.0.0.1', resolve))
    const debugTarget = createTarget(project.project_id, '0', 'api', '在线调试目标')
    debugTarget.url = `http://127.0.0.1:${echoPort}/echo`
    store.saveTarget(project.project_id, debugTarget)
    const debugShare = store.createDocShare(project.project_id, {
      name: '在线调试分享',
      scope: 'api',
      target_ids: [debugTarget.target_id],
      settings: createDocSettings({ allow_debug: true })
    })
    const executeBody = new URLSearchParams({ target_id: debugTarget.target_id }).toString()
    const executeResponse = await fetch(
      `http://127.0.0.1:${docPort}/share/${debugShare.share_id}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: executeBody
      }
    )
    const executeHtml = await executeResponse.text()
    assert.equal(executeResponse.status, 200)
    assert(executeHtml.includes('debug-ok'), 'share proxy executes the allowed interface')
    const jsonExecute = await fetch(
      `http://127.0.0.1:${docPort}/share/${debugShare.share_id}/execute`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json'
        },
        body: executeBody
      }
    )
    const jsonData: any = await jsonExecute.json()
    assert.equal(jsonData.ok, true)
    assert(String(jsonData.body).includes('debug-ok'), 'json execute response')
    const debugPage = await (
      await fetch(
        `http://127.0.0.1:${docPort}/share/${debugShare.share_id}/a/${debugTarget.target_id}`
      )
    ).text()
    assert(
      debugPage.includes('data-debug-form') &&
        debugPage.includes('/share-assets/debug.js') &&
        debugPage.includes(`/share/${debugShare.share_id}/execute`),
      'debug form is rendered when enabled'
    )
    const noDebugShare = store.createDocShare(project.project_id, {
      name: '未开启调试',
      scope: 'api',
      target_ids: [debugTarget.target_id],
      settings: createDocSettings({ allow_debug: false })
    })
    const blocked = await fetch(
      `http://127.0.0.1:${docPort}/share/${noDebugShare.share_id}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: executeBody
      }
    )
    assert.equal(blocked.status, 404, 'debug must be disabled by default')
    await new Promise<void>(resolve => echoServer.close(() => resolve()))
    const other = store.createProjectWithDefaults('round-trip')
    store.saveMcpConfig({ ...config, allowed_project_ids: [project.project_id, other.project_id] })
    // The running server holds its config; restart after extending this isolated test's allow list.
    await startMcpServer()
    await call('sync_openapi', { project_id: other.project_id, openapi })
    const imported = store.getTarget(other.project_id, store.listTargets(other.project_id).find(t => t.target_type === 'api')!.target_id)!
    assert.deepEqual(imported.response!.example![0].field_docs!.find(d => d.pointer.endsWith('/state'))!.enum_descriptions, ['待审核', '通过', '驳回'])
    assert.equal(imported.request!.query.parameter.find(p => p.key === 'id')!.required, true, 'documented required survives OpenAPI')
    assert.equal(imported.request!.query.parameter.find(p => p.key === 'disabled')!.required, false, 'explicit optional survives OpenAPI')
    const unknownKey = await rpc('tools/call', { name: 'upsert_api', arguments: { project_id: project.project_id, target_id: id, success_response: { field_docs: [{ path: state.path, enum_description: ['typo'] }] } } })
    assert(unknownKey.result.isError, 'unknown field metadata must not silently disappear')
    const noSample = await call('upsert_api', { source_key: 'smoke.no-sample', name: '尚未运行', url: 'http://localhost/no-sample', description: '尚未执行过的接口', body: { field_docs: [{ path: 'user.id', type: 'string', description: '用户标识', required: true, nullable: false, enum: null }] }, success_response: { field_docs: [{ path: 'ok', type: 'boolean', description: '成功标识', required: true, nullable: false, enum: null }] } })
    const noSampleHtml = await (await fetch(`${base}/a/${noSample.target_id}`)).text()
    assert(noSampleHtml.includes('用户标识') && noSampleHtml.includes('成功标识'), 'no raw/record required')
    const model = await call('create_data_model', { name: '状态模型', schema: { type: 'object', required: ['state'], properties: { state: { type: 'integer', description: '共享状态', enum: [0, 1], 'x-enum-descriptions': ['待处理', '完成'], example: 1 } } } })
    const linked = await call('upsert_api', { source_key: 'smoke.model', name: '引用模型', url: 'http://localhost/model', description: '引用数据模型的接口', body: { mode: 'json', model_id: model.model.model_id }, success_response: { model_id: model.model.model_id } })
    let modelHtml = await (await fetch(`${base}/a/${linked.target_id}`)).text()
    assert(modelHtml.includes('共享状态') && modelHtml.includes('待处理'))
    await call('update_data_model', { model_id: model.model.model_id, schema: { type: 'object', required: ['state'], properties: { state: { type: 'integer', description: '修改后的共享状态', enum: [0, 1], 'x-enum-descriptions': ['未完成', '已完成'], example: 1 } } } })
    modelHtml = await (await fetch(`${base}/a/${linked.target_id}`)).text()
    assert(modelHtml.includes('修改后的共享状态') && modelHtml.includes('已完成'), 'model documentation is live')
    const detached = await call('upsert_api', { target_id: linked.target_id, body: { model_id: null }, success_response: { model_id: null } })
    assert.equal(detached.api.request.body.field_docs[0].description, '修改后的共享状态')
    assert.deepEqual(detached.api.response.example[0].field_docs[0].enum_descriptions, ['未完成', '已完成'])
    const clone = store.cloneTarget(project.project_id, linked.target_id)
    assert.equal(clone.source_key, undefined)
    const multiple = store.getTarget(project.project_id, id)!
    multiple.response!.example!.push({ example_id: 'created-example', expect: { code: 201, name: '创建成功' }, raw: '{"id":1}' })
    store.saveTarget(project.project_id, multiple)
    const exact = await call('update_api_design', { target_id: id, response: { example: [{ example_id: 'created-example', expect: { name: '精确修改' }, field_docs: [{ path: 'id', description: '创建的标识' }] }] } })
    assert.equal(exact.response.example[0].expect.name, multiple.response!.example![0].expect!.name)
    assert.equal(exact.response.example[1].expect.name, '精确修改')
    let responseStatus = 200
    const endpoint = http.createServer((_request, response) => { response.writeHead(responseStatus, { 'content-type': 'application/json' }); response.end('{}') })
    await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve))
    try {
      const captured = await call('upsert_api', { source_key: 'smoke.capture', name: '显式保存响应', url: `http://127.0.0.1:${(endpoint.address() as net.AddressInfo).port}/capture`, description: '显式保存响应示例', success_response: { raw: { optional: 'example' }, field_docs: [{ path: 'optional', type: 'string', required: false, nullable: true, enum: null, description: '可选字段' }] } })
      const legacyDefinition = store.getTarget(project.project_id, captured.target_id)!
      legacyDefinition.response!.example![0].field_docs = [{ pointer: '/optional', type: 'string', description: '旧字段说明', required: false }]
      store.saveTarget(project.project_id, legacyDefinition)
      const savedCapture = await call('execute_api', { target_id: captured.target_id, save_response: true })
      assert(savedCapture.response_saved)
      const capturedHtml = await (await fetch(`${base}/a/${captured.target_id}`)).text()
      assert(capturedHtml.includes('旧字段说明'), 'a capture missing an optional field must retain its definition')
      const beforeError = JSON.stringify(store.getTarget(project.project_id, captured.target_id))
      responseStatus = 500
      const failedCapture = await call('execute_api', { target_id: captured.target_id, save_response: true })
      assert.equal(failedCapture.response_saved, false)
      assert.equal(JSON.stringify(store.getTarget(project.project_id, captured.target_id)), beforeError)
    } finally {
      endpoint.closeAllConnections()
      await new Promise<void>(resolve => endpoint.close(() => resolve()))
    }
    await call('upsert_api', { target_id: linked.target_id, body: { model_id: model.model.model_id } })
    await call('update_data_model', { model_id: model.model.model_id, schema: { type: 'object', properties: { known: { type: 'string', description: '保留字段' }, missing: { $ref: 'kindraapi://model/absent' } } } })
    const beforeDetach = JSON.stringify(store.getTarget(project.project_id, linked.target_id))
    await assert.rejects(() => call('upsert_api', { target_id: linked.target_id, body: { model_id: null } }))
    assert.equal(JSON.stringify(store.getTarget(project.project_id, linked.target_id)), beforeDetach, 'broken nested reference cannot silently lose definitions on detach')
    assert((await (await fetch(`${base}/a/${linked.target_id}`)).text()).includes('模型定义待修复'))
    const form = await call('upsert_api', { source_key: 'smoke.form', name: '表单', url: 'http://localhost/form', description: '表单接口', body: { mode: 'urlencoded', parameters: [{ key: 'state', type: 'integer', value: '1', enum: [0, 1], enum_descriptions: ['等待', '完成'], required: true, nullable: false, description: '表单状态' }] } })
    assert(!form.documentation.issues.some((issue: any) => issue.path.startsWith('body.')))
    const formBefore = JSON.stringify(store.getTarget(project.project_id, form.target_id))
    await assert.rejects(() => call('upsert_api', { target_id: form.target_id, body: { parameters: [{ key: 'note', value: '' }] } }))
    assert.equal(JSON.stringify(store.getTarget(project.project_id, form.target_id)), formBefore, 'incomplete field update must not be saved')
    const formDoc: any = await (await fetch(`${base}/download?format=openapi`)).json()
    await call('sync_openapi', { project_id: other.project_id, openapi: { ...formDoc, paths: { '/form': formDoc.paths['/form'] } } })
    const importedFormSummary = store.listTargets(other.project_id).find(t => t.url?.endsWith('/form'))!
    const importedForm = store.getTarget(other.project_id, importedFormSummary.target_id)!
    assert.deepEqual(importedForm.request!.body.urlencoded![0].enum_descriptions, ['等待', '完成'])
    const beforeCover = store.getTarget(other.project_id, imported.target_id)!
    await call('sync_openapi', { project_id: other.project_id, api_cover_mode: 'cover', openapi: { ...openapi, paths: { '/orders/detail': { get: { summary: '增量导入', parameters: [{ in: 'query', name: 'new', schema: { type: 'string' } }] } } } } })
    const afterCover = store.getTarget(other.project_id, imported.target_id)!
    assert.equal(afterCover.request!.query.parameter.length, beforeCover.request!.query.parameter.length + 1)
    assert.deepEqual(afterCover.response, beforeCover.response, 'omitted success definitions survive cover import')
    const invalidOperation = structuredClone(operation)
    invalidOperation.responses['200'].content['application/json'].schema = { type: 'object', properties: { state: { type: 'integer', enum: ['bad'] } } }
    const invalidImport = { openapi: '3.0.3', paths: { '/invalid-import': { get: invalidOperation } } }
    const countBeforeInvalid = store.listTargets(project.project_id).length
    await assert.rejects(() => call('sync_openapi', { openapi: invalidImport }))
    assert.equal(store.listTargets(project.project_id).length, countBeforeInvalid, 'invalid import leaves no empty API')
    const invalidRequest = {
      openapi: '3.0.3',
      paths: {
        '/invalid-request': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { type: 'object', properties: { state: { type: 'integer', enum: ['bad'] } } } } }
            }
          }
        }
      }
    }
    await assert.rejects(() => call('sync_openapi', { openapi: invalidRequest }))
    assert.equal(store.listTargets(project.project_id).length, countBeforeInvalid)
    const removed = await call('upsert_api', { target_id: id, success_response: { field_docs: [{ path: 'data.note', remove: true }, { path: state.path, unset: ['default'], enum: null, unset_dummy: undefined }] } })
    assert(!removed.api.response.example[0].field_docs.some((d: any) => d.pointer === '/data/note'))
    assert.equal(removed.api.response.example[0].field_docs.find((d: any) => d.pointer.endsWith('/state')).default, undefined)
    const saveFolder = (parentId: string, name: string) =>
      store.saveTarget(project.project_id, createTarget(project.project_id, parentId, 'folder', name))
    const saveApi = (parentId: string, name: string, url = '') => {
      const target = createTarget(project.project_id, parentId, 'api', name)
      target.url = url
      return store.saveTarget(project.project_id, target)
    }
    const container = saveFolder('0', '未分享容器')
    const rootA = saveFolder(container.target_id, '多根目录A')
    const childA1 = saveFolder(rootA.target_id, '子目录A1')
    const apiA = saveApi(rootA.target_id, '多根接口A', 'http://localhost/multi/a')
    const rootB = saveFolder(container.target_id, '多根目录B')
    const childB1 = saveFolder(rootB.target_id, '子目录B1')
    const apiB = saveApi(childB1.target_id, '多根接口B', 'http://localhost/multi/b')
    const multiFolderShare = store.createDocShare(project.project_id, {
      name: '目录多选分享',
      scope: 'folder',
      target_ids: [rootA.target_id, childA1.target_id, rootB.target_id],
      settings: createDocSettings()
    })
    assert.deepEqual(
      multiFolderShare.target_ids,
      [rootA.target_id, rootB.target_id],
      'parent/child selection is normalized to the ancestor root'
    )
    const multiBase = `http://127.0.0.1:${docPort}/share/${multiFolderShare.share_id}`
    const multiHome = await (await fetch(multiBase)).text()
    for (const text of ['多根目录A', '子目录A1', '多根接口A', '多根目录B', '子目录B1', '多根接口B']) {
      assert(multiHome.includes(text), `multi-root page contains ${text}`)
    }
    assert(multiHome.includes(`/f/${rootA.target_id}`), 'multi-root nav links root A')
    assert(multiHome.includes(`/f/${rootB.target_id}`), 'multi-root nav links root B')
    assert(!multiHome.includes('未分享容器'), 'unselected ancestor folder is not exposed')
    const multiSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === multiFolderShare.share_id)!
    assert.equal(multiSummary.target_count, 2, 'multi-root share counts APIs across all roots')
    assert.equal(multiSummary.type_label, '目录', 'multi-root folder share is labeled 目录')
    const multiMarkdown = await (await fetch(`${multiBase}/download?format=md`)).text()
    for (const text of ['多根接口A', '多根接口B']) {
      assert(multiMarkdown.includes(text), `multi-root markdown contains ${text}`)
    }
    const multiOpenapi: any = await (await fetch(`${multiBase}/download?format=openapi`)).json()
    assert(multiOpenapi.paths['/multi/a']?.get, 'multi-root openapi covers root A interface')
    assert(multiOpenapi.paths['/multi/b']?.get, 'multi-root openapi covers root B interface')
    const multiZipResponse = await fetch(`${multiBase}/download?format=zip`)
    assert.equal(multiZipResponse.status, 200, 'multi-root zip responds 200')
    const multiZip = Buffer.from(await multiZipResponse.arrayBuffer())
    assert.equal(multiZip.subarray(0, 2).toString('latin1'), 'PK', 'multi-root zip is a zip archive')
    const multiZipText = multiZip.toString('utf8')
    for (const entry of [
      '多根目录A/index.html',
      '多根目录A/多根接口A.html',
      '多根目录B/index.html',
      '多根目录B/子目录B1/index.html',
      '多根目录B/子目录B1/多根接口B.html'
    ]) {
      assert(multiZipText.includes(entry), `multi-root zip contains ${entry}`)
    }

    const singleFolderShare = store.createDocShare(project.project_id, {
      name: '单目录聚焦分享',
      scope: 'folder',
      target_ids: [rootA.target_id],
      settings: createDocSettings()
    })
    const singleBase = `http://127.0.0.1:${docPort}/share/${singleFolderShare.share_id}`
    const singleHome = await (await fetch(singleBase)).text()
    assert(singleHome.includes('<h1>多根目录A</h1>'), 'single-root share stays focused on the folder')
    assert(singleHome.includes('多根接口A'), 'single-root share includes its own APIs')
    assert(!singleHome.includes('多根目录B') && !singleHome.includes('多根接口B'), 'single-root share excludes other roots')
    assert(!singleHome.includes('未分享容器'), 'single-root share excludes unselected ancestors')
    const singleMarkdown = await (await fetch(`${singleBase}/download?format=md`)).text()
    assert(singleMarkdown.includes('多根接口A') && !singleMarkdown.includes('多根接口B'), 'single-root markdown stays scoped')
    const singleOpenapi: any = await (await fetch(`${singleBase}/download?format=openapi`)).json()
    assert(singleOpenapi.paths['/multi/a']?.get, 'single-root openapi includes its interface')
    assert.equal(singleOpenapi.paths['/multi/b'], undefined, 'single-root openapi excludes other roots')
    const singleZip = Buffer.from(await (await fetch(`${singleBase}/download?format=zip`)).arrayBuffer())
    assert.equal(singleZip.subarray(0, 2).toString('latin1'), 'PK', 'single-root zip is a zip archive')
    const singleZipText = singleZip.toString('utf8')
    assert(singleZipText.includes('多根接口A.html'), 'single-root zip contains its interface page')
    assert(!singleZipText.includes('多根接口B.html'), 'single-root zip excludes other roots')
    const topApi = saveApi('0', '顶层接口C', 'http://localhost/multi/c')
    const projectSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === share.share_id)!
    assert.equal(projectSummary.type_label, '项目', 'project share is labeled 项目')
    const customShare = store.createDocShare(project.project_id, {
      name: '自定义分享',
      scope: 'custom',
      target_ids: [topApi.target_id],
      settings: createDocSettings()
    })
    const customSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === customShare.share_id)!
    assert.equal(customSummary.type_label, '自定义', 'custom share is labeled 自定义')
    assert.equal(customSummary.target_count, 1, 'custom share counts selected interfaces')
    // custom 回归：目标集合仍平铺，但首目标作为 legacy 聚焦根，首页聚焦而非退化列表。
    const customResolved = store.resolveDocShareTargets(project.project_id, customShare)
    assert.deepEqual(
      customResolved.rootIds,
      [topApi.target_id],
      'custom share keeps first target as legacy focus root'
    )
    const customHome = await (await fetch(`http://127.0.0.1:${docPort}/share/${customShare.share_id}`)).text()
    assert(customHome.includes('顶层接口C'), 'custom share home page contains the focused interface')
    assert(
      customHome.includes('nav-api active'),
      'custom share home page is focused on the first target, not a flat listing'
    )
    // 接口范围多选：两个接口作为独立根并列展示，不暴露未选中的祖先目录。
    const apiMultiShare = store.createDocShare(project.project_id, {
      name: '接口多选分享',
      scope: 'api',
      target_ids: [apiA.target_id, topApi.target_id],
      settings: createDocSettings()
    })
    const apiMultiBase = `http://127.0.0.1:${docPort}/share/${apiMultiShare.share_id}`
    const apiMultiHome = await (await fetch(apiMultiBase)).text()
    for (const text of ['多根接口A', '顶层接口C']) {
      assert(apiMultiHome.includes(text), `api multi-root page contains ${text}`)
    }
    assert(apiMultiHome.includes(`/a/${apiA.target_id}`), 'api multi-root nav links interface A')
    assert(apiMultiHome.includes(`/a/${topApi.target_id}`), 'api multi-root nav links top-level C')
    assert(
      !apiMultiHome.includes('多根目录A') && !apiMultiHome.includes('未分享容器'),
      'api multi-root does not expose unselected ancestors'
    )
    assert(!apiMultiHome.includes('多根接口B'), 'api multi-root excludes unselected interface')
    const apiMultiSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === apiMultiShare.share_id)!
    assert.equal(apiMultiSummary.target_count, 2, 'api multi-root counts selected interfaces')
    assert.equal(apiMultiSummary.type_label, '接口', 'api multi-root share is labeled 接口')
    const apiMultiMarkdown = await (await fetch(`${apiMultiBase}/download?format=md`)).text()
    for (const text of ['多根接口A', '顶层接口C']) {
      assert(apiMultiMarkdown.includes(text), `api multi-root markdown contains ${text}`)
    }
    const apiMultiOpenapi: any = await (await fetch(`${apiMultiBase}/download?format=openapi`)).json()
    assert(apiMultiOpenapi.paths['/multi/a']?.get, 'api multi-root openapi covers interface A')
    assert(apiMultiOpenapi.paths['/multi/c']?.get, 'api multi-root openapi covers interface C')
    const apiMultiZip = Buffer.from(await (await fetch(`${apiMultiBase}/download?format=zip`)).arrayBuffer())
    assert.equal(apiMultiZip.subarray(0, 2).toString('latin1'), 'PK', 'api multi-root zip is a zip archive')
    const apiMultiZipText = apiMultiZip.toString('utf8')
    for (const entry of ['多根接口A.html', '顶层接口C.html']) {
      assert(apiMultiZipText.includes(entry), `api multi-root zip contains ${entry}`)
    }
    // 接口范围勾选目录：等价于递归包含该目录下全部接口。
    const apiFolderShare = store.createDocShare(project.project_id, {
      name: '接口目录快捷分享',
      scope: 'api',
      target_ids: [rootA.target_id],
      settings: createDocSettings()
    })
    assert.deepEqual(apiFolderShare.target_ids, [rootA.target_id], 'api scope accepts a folder target')
    const apiFolderResolved = store.resolveDocShareTargets(project.project_id, apiFolderShare)
    assert.deepEqual(apiFolderResolved.rootIds, [rootA.target_id], 'folder shortcut keeps the folder as root')
    assert(
      apiFolderResolved.targets.some(target => target.target_id === apiA.target_id),
      'folder shortcut recursively includes descendant interfaces'
    )
    const apiFolderHome = await (await fetch(`http://127.0.0.1:${docPort}/share/${apiFolderShare.share_id}`)).text()
    assert(apiFolderHome.includes('<h1>多根目录A</h1>'), 'folder shortcut renders the focused folder root')
    assert(apiFolderHome.includes('多根接口A'), 'folder shortcut page contains its interface')
    assert(!apiFolderHome.includes('顶层接口C'), 'folder shortcut excludes unrelated interfaces')
    const apiFolderSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === apiFolderShare.share_id)!
    assert.equal(apiFolderSummary.target_count, 1, 'folder shortcut counts descendant interfaces')
    assert.equal(apiFolderSummary.type_label, '接口', 'api folder shortcut is labeled 接口')
    const apiFolderMarkdown = await (await fetch(`http://127.0.0.1:${docPort}/share/${apiFolderShare.share_id}/download?format=md`)).text()
    assert(apiFolderMarkdown.includes('多根接口A') && !apiFolderMarkdown.includes('顶层接口C'), 'api folder shortcut markdown stays scoped')
    const apiFolderOpenapi: any = await (await fetch(`http://127.0.0.1:${docPort}/share/${apiFolderShare.share_id}/download?format=openapi`)).json()
    assert(apiFolderOpenapi.paths['/multi/a']?.get, 'api folder shortcut openapi includes descendant interfaces')
    assert.equal(apiFolderOpenapi.paths['/multi/c'], undefined, 'api folder shortcut openapi excludes unrelated interfaces')
    // 父子同选：归一到父目录，接口计数不重复。
    const apiPrunedShare = store.createDocShare(project.project_id, {
      name: '接口父子归一分享',
      scope: 'api',
      target_ids: [rootA.target_id, apiA.target_id],
      settings: createDocSettings()
    })
    assert.deepEqual(
      apiPrunedShare.target_ids,
      [rootA.target_id],
      'api parent/child selection is normalized to the ancestor folder'
    )
    const apiPrunedHome = await (await fetch(`http://127.0.0.1:${docPort}/share/${apiPrunedShare.share_id}`)).text()
    assert(apiPrunedHome.includes('接口数：<b>1</b>'), 'parent/child selection counts each interface once')
    const apiPrunedSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === apiPrunedShare.share_id)!
    assert.equal(apiPrunedSummary.target_count, 1, 'normalized share counts one interface')
    // 旧单接口分享行为不变。
    const legacyApiShare = store.createDocShare(project.project_id, {
      name: '单接口分享',
      scope: 'api',
      target_ids: [topApi.target_id],
      settings: createDocSettings()
    })
    assert.deepEqual(legacyApiShare.target_ids, [topApi.target_id], 'legacy single interface keeps one target')
    const legacyApiBase = `http://127.0.0.1:${docPort}/share/${legacyApiShare.share_id}`
    const legacyApiHome = await (await fetch(legacyApiBase)).text()
    assert(legacyApiHome.includes('顶层接口C'), 'legacy single interface page shows the interface')
    assert(!legacyApiHome.includes('多根接口A'), 'legacy single interface page excludes other interfaces')
    const legacyApiPage = await (await fetch(`http://127.0.0.1:${docPort}/share/${legacyApiShare.share_id}/a/${topApi.target_id}`)).text()
    assert(legacyApiPage.includes('顶层接口C'), 'legacy single interface detail page still renders')
    const legacyApiSummary = store.listDocShareSummaries(project.project_id).find(item => item.share_id === legacyApiShare.share_id)!
    assert.equal(legacyApiSummary.target_count, 1, 'legacy single interface counts one API')
    assert.equal(legacyApiSummary.type_label, 'HTTP', 'legacy single interface keeps protocol label')
    const legacyMarkdown = await (await fetch(`${legacyApiBase}/download?format=md`)).text()
    assert(legacyMarkdown.includes('顶层接口C') && !legacyMarkdown.includes('多根接口A'), 'legacy single interface markdown unchanged')
    const legacyOpenapi: any = await (await fetch(`${legacyApiBase}/download?format=openapi`)).json()
    assert(legacyOpenapi.paths['/multi/c']?.get, 'legacy single interface openapi unchanged')
    assert.equal(legacyOpenapi.paths['/multi/a'], undefined, 'legacy single interface openapi excludes others')
    const legacyZip = Buffer.from(await (await fetch(`${legacyApiBase}/download?format=zip`)).arrayBuffer())
    assert.equal(legacyZip.subarray(0, 2).toString('latin1'), 'PK', 'legacy single interface zip is a zip archive')
    assert(legacyZip.toString('utf8').includes('顶层接口C'), 'legacy single interface zip unchanged')
    const tempRoot = saveFolder('0', '待删除目录')
    const tempApi = saveApi(tempRoot.target_id, '待删除接口')
    const emptyShare = store.createDocShare(project.project_id, {
      name: '根缺失分享',
      scope: 'folder',
      target_ids: [tempRoot.target_id],
      settings: createDocSettings()
    })
    store.deleteTarget(project.project_id, tempApi.target_id)
    store.deleteTarget(project.project_id, tempRoot.target_id)
    const emptyRes = await fetch(`http://127.0.0.1:${docPort}/share/${emptyShare.share_id}`)
    assert.equal(emptyRes.status, 404, 'empty root set resolves to not-found')
    assert((await emptyRes.text()).includes('分享内容不存在'), 'empty root set does not crash rendering')

    console.log(JSON.stringify({ ok: true, transport: 'stdio', checks: ['one-call authoring', 'idempotency', 'incremental merge', 'atomic rejection', 'legacy preservation', 'HTML/Markdown/OpenAPI', 'OpenAPI 3.1 / Swagger 2.0', 'LAN address selection', 'share environment', 'share logo', 'custom attributes', 'share proxy debug', 'OpenAPI round trip', 'explicit removal', 'live models and safe detach', 'exact response update', 'form rules', 'api multi-select', 'api folder shortcut', 'api parent/child normalization', 'legacy single api share', 'multi-root exports', 'share type labels', 'deduplicated target count'], userData }))
  } finally {
    child.kill()
    await stopMcpServer()
    await stopDocServer()
  }
}
main().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
