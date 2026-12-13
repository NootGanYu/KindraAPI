/**
 * Throwaway runtime smoke test.
 * Run with: node_modules/.bin/esbuild scripts/smoke.ts --bundle --platform=node \
 *   --format=cjs --external:electron --external:postman-runtime \
 *   --external:postman-collection --outfile=scripts/.smoke.cjs && \
 *   node_modules/.bin/electron scripts/.smoke.cjs
 */
import { app } from 'electron'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  copyModel,
  createDocShare,
  createModelInProject,
  createProjectWithDefaults,
  createTargetInProject,
  deleteDbConnection,
  deleteDictionaryEntry,
  deleteDocShares,
  deleteModel,
  deleteTarget,
  ensureDefaultProject,
  findModelReferences,
  getDocServiceConfig,
  getMcpConfig,
  getModel,
  getPaths,
  getSettings,
  getTarget,
  listDbConnections,
  listDictionaryEntries,
  listDictionarySuggestions,
  listDocShares,
  listModels,
  listTargets,
  listTargetVersions,
  mcpInfoPath,
  moveModel,
  previewTargetTransfer,
  redactDbConnection,
  saveDbConnection,
  saveDictionaryEntry,
  saveDictionarySettings,
  saveDocServiceConfig,
  saveEnvironment,
  saveFlow,
  saveMcpConfig,
  saveModel,
  saveSettings,
  saveTarget,
  transferTargetToProject
} from '../src/main/storage/store'
import {
  createApiCase,
  createCaseAssertion,
  createDbConnection,
  createDocSettings,
  createEnvironment,
  createFlow,
  createFlowEvent,
  createParam
} from '../src/shared/factories'
import { evaluateCaseAssertions, getJsonPath, parseJsonPath } from '../src/shared/cases'
import { runFlow } from '../src/main/flow/engine'
import { startMcpServer, stopMcpServer } from '../src/main/mcp/server'
import {
  generateFromSchema,
  generateModelExample,
  generateSchemaExample
} from '../src/main/schema/example'
import { importDbTables, listDbTables, mapMysqlType, testDbConnection } from '../src/main/db/mysql'
import { produceShareContent, startDocServer, stopDocServer } from '../src/main/docs/server'
import * as mqttStore from '../src/main/mqtt/store'
import * as mqttSessions from '../src/main/mqtt/sessionManager'
import {
  buildAttemptExport,
  buildMessageExport,
  buildProfileExport
} from '../src/main/mqtt/export'
import {
  createDefaultMqttProfile,
  isValidTopicFilter,
  mqttReasonText
} from '../src/shared/mqtt'

// aedes 是纯 JS devDependency，通过外部依赖在运行时加载。
// eslint-disable-next-line @typescript-eslint/no-var-requires
const createAedes = require('aedes') as () => any

function assert(condition: unknown, label: string): void {
  if (!condition) throw new Error(`断言失败：${label}`)
}

function zipEntryNames(bytes: Buffer): string[] {
  let eocd = bytes.length - 22
  while (eocd >= 0 && bytes.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1
  assert(eocd >= 0, 'zip end record exists')
  const count = bytes.readUInt16LE(eocd + 10)
  let offset = bytes.readUInt32LE(eocd + 16)
  const names: string[] = []
  for (let index = 0; index < count; index += 1) {
    assert(bytes.readUInt32LE(offset) === 0x02014b50, 'zip central entry exists')
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    names.push(bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'))
    offset += 46 + nameLength + extraLength + commentLength
  }
  return names
}

function bridgeCall(
  port: number,
  token: string,
  tool: string,
  args: Record<string, unknown>
): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let buffer = ''
    let settled = false
    const finish = (error: Error | null, value?: unknown): void => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    socket.setEncoding('utf8')
    socket.setTimeout(15000)
    socket.on('connect', () => {
      socket.write(JSON.stringify({ id: 1, tool, args, token }) + '\n')
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      const index = buffer.indexOf('\n')
      if (index < 0) return
      try {
        finish(null, JSON.parse(buffer.slice(0, index)))
      } catch (error) {
        finish(new Error('invalid bridge response'))
      }
    })
    socket.on('timeout', () => finish(new Error('bridge timeout')))
    socket.on('error', (error) => finish(error))
  })
}

async function testCrossProjectMove(): Promise<void> {
  const source = createProjectWithDefaults('move-source')
  const destination = createProjectWithDefaults('move-dest')

  const root = createTargetInProject(source.project_id, '0', 'folder')
  root.name = '模块A'
  root.description = '跨项目移动'
  saveTarget(source.project_id, root)

  const child = createTargetInProject(source.project_id, root.target_id, 'folder')
  child.name = '子目录'
  saveTarget(source.project_id, child)

  const model = createModelInProject(source.project_id, '0', 'model')
  model.name = '用户模型'
  saveModel(source.project_id, model)

  const api = createTargetInProject(source.project_id, child.target_id, 'api')
  api.name = '查询用户'
  api.method = 'GET'
  api.url = '{{baseUrl}}/users'
  api.source_key = 'move.user'
  api.server_id = 'missing-server'
  api.request!.body = { ...api.request!.body, model_id: model.model_id }
  saveTarget(source.project_id, api)

  const keep = createTargetInProject(source.project_id, '0', 'api')
  keep.name = '保留接口'
  keep.url = '{{baseUrl}}/keep'
  saveTarget(source.project_id, keep)

  const destinationFolder = createTargetInProject(destination.project_id, '0', 'folder')
  destinationFolder.name = '模块A'
  saveTarget(destination.project_id, destinationFolder)
  const destinationApi = createTargetInProject(destination.project_id, '0', 'api')
  destinationApi.name = '目标已有接口'
  destinationApi.source_key = 'move.user'
  destinationApi.url = '{{baseUrl}}/dest'
  saveTarget(destination.project_id, destinationApi)

  const share = createDocShare(source.project_id, {
    name: '移动前分享',
    scope: 'api',
    target_ids: [api.target_id],
    settings: createDocSettings({})
  })
  const flow = createFlow(source.project_id, '移动前流程')
  flow.events = [createFlowEvent('api', { target_id: api.target_id })]
  saveFlow(source.project_id, flow)

  const sourceBefore = JSON.stringify(listTargets(source.project_id))
  const destinationBefore = JSON.stringify(listTargets(destination.project_id))

  const blocked = previewTargetTransfer(
    source.project_id,
    root.target_id,
    destination.project_id,
    'move'
  )
  assert(blocked.can_transfer === false, 'missing destination model blocks move')
  assert(blocked.model_blockers.length === 1, 'model blocker listed')
  assert(blocked.target_ids.length === 3, 'subtree includes folder, child and api')
  assert(blocked.api_count === 1 && blocked.folder_count === 2, 'move counts')
  assert(blocked.root_name_after === '模块A (2)', 'name conflict renamed')
  assert(blocked.shares.length === 1 && blocked.shares[0].affected === 1, 'source share warning')
  assert(blocked.flows.length === 1 && blocked.flows[0].affected === 1, 'source flow warning')
  assert(blocked.source_key_conflicts.length === 1, 'source_key conflict warning')
  assert(blocked.server_reset_ids.length === 1, 'server reset warning')

  let refused = ''
  try {
    transferTargetToProject(source.project_id, root.target_id, destination.project_id, 'move')
  } catch (error) {
    refused = (error as Error).message
  }
  assert(refused.includes('数据模型'), 'blocked move throws')
  assert(JSON.stringify(listTargets(source.project_id)) === sourceBefore, 'blocked move leaves source untouched')
  assert(
    JSON.stringify(listTargets(destination.project_id)) === destinationBefore,
    'blocked move leaves destination untouched'
  )

  saveModel(destination.project_id, { ...model, project_id: destination.project_id })
  const allowed = previewTargetTransfer(
    source.project_id,
    root.target_id,
    destination.project_id,
    'move'
  )
  assert(allowed.can_transfer === true, 'move allowed after destination model exists')

  const result = transferTargetToProject(
    source.project_id,
    root.target_id,
    destination.project_id,
    'move'
  )
  assert(
    result.target_ids.length === 3 && result.api_count === 1 && result.folder_count === 2,
    'move result counts'
  )
  assert(result.root_name === '模块A (2)', 'moved root renamed')

  const sourceIds = new Set(listTargets(source.project_id).map((item) => item.target_id))
  assert(
    !sourceIds.has(root.target_id) && !sourceIds.has(child.target_id) && !sourceIds.has(api.target_id),
    'source subtree removed'
  )
  assert(sourceIds.has(keep.target_id), 'unrelated source target kept')

  const destinationRoot = listTargets(destination.project_id).find(
    (item) => item.target_id === root.target_id
  )
  assert(
    destinationRoot?.parent_id === '0' && destinationRoot?.name === '模块A (2)',
    'moved root at destination root'
  )
  const movedChild = listTargets(destination.project_id).find(
    (item) => item.target_id === child.target_id
  )
  assert(movedChild?.parent_id === root.target_id, 'child keeps parent link')
  const movedApi = getTarget(destination.project_id, api.target_id)!
  assert(movedApi.project_id === destination.project_id, 'moved target project id')
  assert(movedApi.parent_id === child.target_id, 'moved target parent id')
  assert(movedApi.source_key === undefined, 'source_key conflict cleared')
  assert(movedApi.server_id === '0', 'missing server reset')
  assert(
    listTargetVersions(destination.project_id, api.target_id).length > 0,
    'version history moved'
  )
  assert(
    listTargetVersions(source.project_id, api.target_id).length === 0,
    'source version history removed'
  )
  assert(getModel(destination.project_id, model.model_id) !== null, 'destination model retained')
  assert(
    listDocShares(source.project_id).some((item) => item.share_id === share.share_id),
    'source share kept'
  )

  // --- 复制到项目：源项目保留，目标项目使用新 ID ---
  createDocShare(destination.project_id, {
    name: '复制源分享',
    scope: 'folder',
    target_ids: [root.target_id],
    settings: createDocSettings({})
  })
  const destinationIdsBeforeCopy = new Set(
    listTargets(destination.project_id).map((item) => item.target_id)
  )
  const copyPreview = previewTargetTransfer(
    destination.project_id,
    root.target_id,
    source.project_id,
    'copy'
  )
  assert(copyPreview.mode === 'copy' && copyPreview.can_transfer, 'copy preview allowed')
  assert(
    copyPreview.shares.length === 0 && copyPreview.flows.length === 0,
    'copy does not report source impacts'
  )

  const copyResult = transferTargetToProject(
    destination.project_id,
    root.target_id,
    source.project_id,
    'copy'
  )
  assert(copyResult.mode === 'copy', 'copy result mode')
  assert(
    copyResult.source_target_ids.length === 3 && copyResult.target_ids.length === 3,
    'copy result counts'
  )
  assert(
    copyResult.target_ids.every((id) => !copyResult.source_target_ids.includes(id)),
    'copy generates new target ids'
  )
  assert(
    copyResult.target_ids.every((id) => !destinationIdsBeforeCopy.has(id)),
    'copy ids do not collide with source project'
  )

  const sourceAfterCopy = listTargets(source.project_id)
  assert(copyResult.root_name === '模块A (2)', 'copy keeps the moved root name')
  const copiedRoot = sourceAfterCopy.find(
    (item) => item.name === copyResult.root_name && item.parent_id === '0'
  )
  assert(copiedRoot, 'copied root exists')
  const copiedChild = sourceAfterCopy.find(
    (item) => item.name === '子目录' && item.parent_id === copiedRoot!.target_id
  )
  assert(copiedChild, 'copied child keeps subtree link')
  const copiedApi = sourceAfterCopy.find(
    (item) => item.name === '查询用户' && item.parent_id === copiedChild!.target_id
  )
  assert(copiedApi, 'copied api keeps subtree link')
  assert(
    getTarget(source.project_id, copiedApi!.target_id)?.project_id === source.project_id,
    'copied target belongs to destination project'
  )
  assert(
    listTargets(destination.project_id).filter((item) => destinationIdsBeforeCopy.has(item.target_id))
      .length === destinationIdsBeforeCopy.size,
    'copy leaves source project content intact'
  )
}

async function main(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kindraapi-smoke-'))
  app.setPath('userData', tmp)
  ;(app as unknown as { dock?: { hide(): void } }).dock?.hide()
  await app.whenReady()

  const orderAuthorizations: Array<string | undefined> = []
  const httpServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const send = (code: number, value: unknown): void => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (req.url === '/login') return send(200, { token: 'smoke-token' })
      if (req.url === '/ping') return send(200, { ok: true })
      if (req.url === '/orders') {
        orderAuthorizations.push(req.headers.authorization)
        if (req.headers.authorization !== 'Bearer smoke-token') {
          return send(401, { error: 'unauthorized' })
        }
        return send(200, { orders: [{ id: 1 }, { id: 2 }] })
      }
      return send(404, { error: 'not found' })
    })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()))
  const httpPort = (httpServer.address() as net.AddressInfo).port

  const project = ensureDefaultProject()
  // 使用独立项目验证跨项目移动，先于文档相关断言执行。
  await testCrossProjectMove()
  const env = createEnvironment(project.project_id, 'smoke')
  env.server_list[0].uri = `http://127.0.0.1:${httpPort}`
  saveEnvironment(project.project_id, env)
  saveSettings({ ...getSettings(), environment_id: env.env_id })

  const login = createTargetInProject(project.project_id, '0', 'api')
  login.name = '登录'
  login.method = 'POST'
  login.url = '{{baseUrl}}/login'
  login.request!.body = { mode: 'raw', raw: '{"username":"ada","password":"secret"}' }
  saveTarget(project.project_id, login)

  const orders = createTargetInProject(project.project_id, '0', 'api')
  orders.name = '查询订单'
  orders.method = 'GET'
  orders.url = '{{baseUrl}}/orders'
  orders.request!.header.parameter = [
    createParam({ key: 'Authorization', value: 'Bearer {{token}}' })
  ]
  saveTarget(project.project_id, orders)

  const createOrder = createTargetInProject(project.project_id, '0', 'api')
  createOrder.name = '创建订单'
  createOrder.method = 'POST'
  createOrder.url = '{{baseUrl}}/orders/create'
  createOrder.request!.body = {
    ...createOrder.request!.body,
    mode: 'json',
    raw: JSON.stringify(
      { user: { name: '张三' }, amount: 99, tags: ['a', 'b'] },
      null,
      2
    ),
    field_docs: [
      { pointer: '/user', type: 'object', description: '下单用户' },
      { pointer: '/user/name', type: 'string', required: true, description: '用户姓名' },
      { pointer: '/amount', type: 'number', required: true, description: '订单金额' },
      { pointer: '/tags/*', type: 'string', description: '标签' },
      { pointer: '/remark', type: 'string', description: '备注（可选）', doc_only: true },
      { pointer: '/removed', type: 'string', description: '已删除字段' }
    ]
  }
  createOrder.response = {
    example: [{
      example_id: 'order_created',
      raw: '{"ok":true}',
      expect: { code: 200, schema: { properties: { next: { type: 'string', description: '后续操作' } } } },
      field_docs: [
        { pointer: '/ok', description: '下单结果' },
        { pointer: '/note', type: 'string', description: '下单提示', doc_only: true },
        { pointer: '/retired', type: 'string', description: '旧响应说明', example: '旧响应示例值' }
      ]
    }]
  }
  saveTarget(project.project_id, createOrder)

  // Cases · JSONPath 子集与断言求值
  assert(parseJsonPath('$.data.items[0].id') !== null, 'jsonpath parse')
  assert(parseJsonPath('data.items') === null, 'jsonpath rejects loose path')
  const sampleJson = { data: { items: [{ id: 7 }] }, ok: true, name: '订单' }
  assert(getJsonPath(sampleJson, '$.data.items[0].id').value === 7, 'jsonpath resolve')
  const assertionResults = evaluateCaseAssertions(
    [
      createCaseAssertion({ kind: 'status', op: 'equals', expected: '200' }),
      createCaseAssertion({ kind: 'duration', op: 'lt', expected: '500' }),
      createCaseAssertion({ kind: 'json', op: 'equals', path: '$.data.items[0].id', expected: '7' }),
      createCaseAssertion({ kind: 'json', op: 'contains', path: '$.name', expected: '订' }),
      createCaseAssertion({ kind: 'json', op: 'exists', path: '$.ok' })
    ],
    { status: 200, body: JSON.stringify(sampleJson), durationMs: 12 }
  )
  assert(assertionResults.every((item) => item.passed), 'assertion engine passes')
  const failing = evaluateCaseAssertions(
    [createCaseAssertion({ kind: 'json', op: 'equals', path: '$.missing', expected: '1' })],
    { status: 200, body: JSON.stringify(sampleJson) }
  )
  assert(failing.length === 1 && !failing[0].passed, 'assertion engine fails missing path')

  const flow = createFlow(project.project_id, 'smoke flow', env.env_id)
  flow.events = [
    createFlowEvent('api', { name: '登录', target_id: login.target_id }),
    createFlowEvent('script', {
      name: '保存 token',
      script:
        'pm.environment.set("token", pm.response.json().token);\npm.test("login 200", () => pm.expect(pm.response.code).to.eql(200));'
    }),
    createFlowEvent('assert', {
      name: 'token 存在',
      assertions: [{ assert_id: 'a1', type: 'json', path: 'token', op: 'exists' }]
    }),
    createFlowEvent('if', {
      name: '有 token 时查订单',
      condition: 'env.token !== undefined',
      children: [
        createFlowEvent('api', { name: '查询订单', target_id: orders.target_id }),
        createFlowEvent('assert', {
          name: '订单数 > 0',
          assertions: [
            { assert_id: 'a2', type: 'json', path: 'orders', op: 'length_gt', expected: 0 }
          ]
        })
      ]
    })
  ]
  saveFlow(project.project_id, flow)

  const run = await runFlow(project.project_id, flow, env.env_id)
  assert(run.status === 'passed', 'flow run passed')
  assert(orderAuthorizations.length === 1, 'flow dispatches one authorized orders request')
  assert(orderAuthorizations[0] === 'Bearer smoke-token', 'login token propagates to actual orders request')
  assert(run.variables.token === '[REDACTED]', 'returned token evidence is redacted')
  assert(!JSON.stringify(run).includes('smoke-token'), 'returned run evidence excludes raw token')
  console.log('PASS flow propagates login token to real orders request and redacts public evidence')

  // -------------------------------------------------------------------------
  // Issue 01 · shared schema example generation
  // -------------------------------------------------------------------------
  const pid = project.project_id
  assert(generateSchemaExample({ type: 'string', example: 'e', default: 'd', enum: ['x'] }).value === 'e', 'example priority')
  assert(generateSchemaExample({ type: 'string', default: 'd', enum: ['x'] }).value === 'd', 'default priority')
  assert(generateSchemaExample({ type: 'string', enum: ['x'] }).value === 'x', 'enum priority')
  const ordered = generateSchemaExample({
    type: 'object',
    'x-schema-orders': ['b', 'a'],
    properties: {
      a: { type: 'string' },
      b: { type: 'array', items: { type: 'integer' } }
    }
  })
  assert(JSON.stringify(ordered.value) === '{"b":[0],"a":""}', 'x-schema-orders and arrays')

  // -------------------------------------------------------------------------
  // Issues 03-04 · dictionary
  // -------------------------------------------------------------------------
  const allEntries = listDictionaryEntries(pid)
  assert(allEntries.filter((entry) => entry.source === 'builtin').length === 19, 'builtin dictionary 19')
  assert(allEntries.find((entry) => entry.key === 'page')?.field_type === 'number', 'page is number')
  assert(allEntries.find((entry) => entry.key === 'price')?.field_type === 'number', 'price is number')
  assert(allEntries.find((entry) => entry.key === 'token')?.field_type === 'string', 'token is string')
  const customEntry = saveDictionaryEntry(pid, {
    id: '',
    project_id: pid,
    key: 'order_no',
    field_type: 'string',
    description: '订单编号',
    remarks: '',
    default_value: '',
    created_at: '',
    updated_at: ''
  })
  assert(customEntry.id, 'custom dictionary saved')
  assert(listDictionarySuggestions(pid).some((entry) => entry.id === customEntry.id), 'custom suggestion present')
  saveDictionarySettings(pid, { builtin_enabled: false })
  assert(
    !listDictionarySuggestions(pid).some((entry) => entry.source === 'builtin'),
    'builtin suggestions disabled'
  )
  assert(listDictionaryEntries(pid).some((entry) => entry.source === 'builtin'), 'builtin still visible')
  saveDictionarySettings(pid, { builtin_enabled: true })
  deleteDictionaryEntry(pid, customEntry.id)
  assert(!listDictionaryEntries(pid).some((entry) => entry.id === customEntry.id), 'custom dictionary deleted')

  // -------------------------------------------------------------------------
  // Issues 05-08 · models, references, cycles
  // -------------------------------------------------------------------------
  const folder = createModelInProject(pid, '0', 'folder')
  folder.name = '业务模型'
  saveModel(pid, folder)

  const product = createModelInProject(pid, '0', 'model')
  product.name = 'Product'
  product.alias = '商品'
  product.data = {
    description: '商品模型',
    schema: {
      type: 'object',
      'x-schema-orders': ['id', 'price', 'status', 'tags', 'profile'],
      required: ['id'],
      properties: {
        id: { type: 'integer', example: 7 },
        price: { type: 'number', default: 9.9 },
        status: { type: 'string', enum: ['on', 'off'] },
        tags: { type: 'array', items: { type: 'string' } },
        profile: {
          type: 'object',
          'x-schema-orders': ['nickname'],
          properties: { nickname: { type: 'string' } }
        }
      }
    }
  }
  saveModel(pid, product)
  const productExample = generateModelExample(pid, product.model_id)
  const productValue = productExample.value as Record<string, unknown>
  assert(productValue.id === 7, 'model example uses example')
  assert(productValue.price === 9.9, 'model example uses default')
  assert(productValue.status === 'on', 'model example uses enum')
  assert(Array.isArray(productValue.tags) && (productValue.tags as unknown[]).length === 1, 'array one element')
  assert(
    JSON.stringify(Object.keys(productValue)) ===
      JSON.stringify(['id', 'price', 'status', 'tags', 'profile']),
    'model field order preserved'
  )

  const nested = createModelInProject(pid, folder.model_id, 'model')
  nested.name = 'Nested'
  nested.data = { description: '', schema: { type: 'object', properties: { name: { type: 'string' } } } }
  saveModel(pid, nested)
  const copied = copyModel(pid, nested.model_id, '0')
  assert(copied.model_id !== nested.model_id && copied.name.includes('副本'), 'copy model')
  moveModel(pid, copied.model_id, folder.model_id)
  assert(getModel(pid, copied.model_id)?.parent_id === folder.model_id, 'move model')

  const refTarget = createTargetInProject(pid, '0', 'api')
  refTarget.name = '商品接口'
  refTarget.request!.body = { mode: 'json', raw: '{}', model_id: product.model_id }
  refTarget.response = {
    example: [
      {
        example_id: 'ex_smoke',
        expect: { is_default: 1, model_id: product.model_id, code: 200 },
        raw: '{}'
      }
    ]
  }
  saveTarget(pid, refTarget)
  const references = findModelReferences(pid, product.model_id)
  assert(references.length === 2, 'model references found')
  assert(references.some((reference) => reference.kind === 'request-body'), 'request body reference')
  assert(references.some((reference) => reference.kind === 'response-example'), 'response reference')

  const cycleA = createModelInProject(pid, '0', 'model')
  cycleA.name = 'CycleA'
  const cycleB = createModelInProject(pid, '0', 'model')
  cycleB.name = 'CycleB'
  cycleA.data = {
    description: '',
    schema: { type: 'object', properties: { b: { $ref: `kindraapi://model/${cycleB.model_id}` } } }
  }
  cycleB.data = {
    description: '',
    schema: { type: 'object', properties: { a: { $ref: `kindraapi://model/${cycleA.model_id}` } } }
  }
  saveModel(pid, cycleA)
  saveModel(pid, cycleB)
  const cycle = generateModelExample(pid, cycleA.model_id)
  assert(cycle.warnings.some((warning) => warning.code === 'cycle'), 'cycle warning')

  const missing = generateFromSchema(pid, {
    type: 'object',
    properties: {
      ok: { type: 'string' },
      lost: { $ref: 'kindraapi://model/not-exists' }
    }
  })
  assert((missing.value as Record<string, unknown>).ok === '', 'partial result kept')
  assert(missing.warnings.some((warning) => warning.code === 'missing-model'), 'missing ref warning')

  const cascade = createModelInProject(pid, '0', 'folder')
  cascade.name = '级联目录'
  saveModel(pid, cascade)
  const childModel = createModelInProject(pid, cascade.model_id, 'model')
  childModel.name = 'Child'
  saveModel(pid, childModel)
  deleteModel(pid, cascade.model_id)
  assert(getModel(pid, childModel.model_id) === null, 'folder delete cascades')
  deleteModel(pid, copied.model_id)

  // -------------------------------------------------------------------------
  // Issues 10-11 · DB connection storage and type mapping
  // -------------------------------------------------------------------------
  assert(mapMysqlType('tinyint', 'tinyint(1)').type === 'boolean', 'tinyint(1) mapping')
  assert(mapMysqlType('bigint', 'bigint').type === 'integer', 'bigint mapping')
  assert(mapMysqlType('decimal', 'decimal(10,2)').type === 'number', 'decimal mapping')
  assert(mapMysqlType('json', 'json').type === 'object', 'json mapping')
  assert(mapMysqlType('varchar', 'varchar(32)').type === 'string', 'varchar mapping')

  const dbDraft = createDbConnection(pid)
  dbDraft.name = 'smoke mysql'
  dbDraft.config.default = {
    host: '127.0.0.1',
    port: 3306,
    user: 'smoke',
    password: 'secret-password',
    database: 'smoke'
  }
  dbDraft.ssh.password = 'ssh-secret'
  dbDraft.ssh.private_key = 'private-key'
  const savedDb = saveDbConnection(pid, dbDraft)
  assert(listDbConnections(pid).length === 1, 'db connection saved')
  const redacted = redactDbConnection(savedDb) as unknown as Record<string, unknown>
  const redactedText = JSON.stringify(redacted)
  assert(!redactedText.includes('secret-password'), 'db password redacted')
  assert(!redactedText.includes('ssh-secret'), 'ssh password redacted')
  assert(!redactedText.includes('private-key'), 'private key redacted')

  const sshDraft = createDbConnection(pid)
  sshDraft.name = 'ssh connection'
  sshDraft.ssh.enable = 1
  const sshSaved = saveDbConnection(pid, sshDraft)
  const sshTest = await testDbConnection(sshSaved.config.default, sshSaved.ssh)
  assert(!sshTest.ok && sshTest.message.includes('SSH 隧道后续支持'), 'ssh test not supported')
  let sshTablesError = ''
  try {
    await listDbTables(sshSaved.config.default, sshSaved.ssh)
  } catch (error) {
    sshTablesError = (error as Error).message
  }
  assert(sshTablesError.includes('SSH 隧道后续支持'), 'ssh table read not supported')
  deleteDbConnection(pid, sshSaved.db_id)

  const config = getMcpConfig()
  const port = 39199
  saveMcpConfig({
    ...config,
    enabled: true,
    allow_write: true,
    allow_execute: true,
    allowed_project_ids: [project.project_id],
    port,
    token: 'smoke-token-123'
  })
  const status = await startMcpServer()
  assert(status.running, 'mcp server running')

  const tools = await bridgeCall(port, 'smoke-token-123', '__tools', {})
  assert(tools.ok && tools.result.tools.length === 75, 'mcp tool list includes controlled Run additions')
  const toolNames = tools.result.tools.map((tool: { name: string }) => tool.name).sort()
  assert(['start_flow_run', 'get_flow_run', 'pause_flow_run', 'cancel_flow_run', 'execute_flow'].every(name => toolNames.includes(name)), 'mcp controlled Run and legacy tools available')
  assert(!toolNames.includes('resume_flow_run'), 'MCP cannot expose manual resume')

  const projects = await bridgeCall(port, 'smoke-token-123', 'list_projects', {})
  assert(projects.ok && projects.result.projects.length === 1, 'mcp list projects')

  const exec = await bridgeCall(port, 'smoke-token-123', 'execute_api', {
    project_id: project.project_id,
    target_id: login.target_id
  })
  assert(exec.ok && exec.result.status === 'passed', 'mcp execute api')

  const designUpdate = await bridgeCall(port, 'smoke-token-123', 'update_api_design', {
    project_id: project.project_id,
    target_id: orders.target_id,
    description: '订单接口说明',
    errors: [{ code: '401', message: '未授权', description: '缺少 token' }]
  })
  assert(designUpdate.ok, 'mcp update design')
  const designGet = await bridgeCall(port, 'smoke-token-123', 'get_api_design', {
    project_id: project.project_id,
    target_id: orders.target_id
  })
  assert(
    designGet.ok &&
      designGet.result.description === '订单接口说明' &&
      designGet.result.design.errors.length === 1,
    'mcp get design'
  )

  const createdCase = await bridgeCall(port, 'smoke-token-123', 'create_api_case', {
    project_id: project.project_id,
    target_id: login.target_id,
    name: '登录成功',
    description: '应返回 200',
    assertions: [{ kind: 'status', op: 'equals', expected: '200' }]
  })
  assert(createdCase.ok, 'mcp create case')
  const loginCaseId = createdCase.result.case.case_id

  const caseList = await bridgeCall(port, 'smoke-token-123', 'list_api_cases', {
    project_id: project.project_id,
    target_id: login.target_id
  })
  assert(caseList.ok && caseList.result.cases.length === 1, 'mcp list cases')

  const caseGet = await bridgeCall(port, 'smoke-token-123', 'get_api_case', {
    project_id: project.project_id,
    target_id: login.target_id,
    case_id: loginCaseId
  })
  assert(caseGet.ok && caseGet.result.case.name === '登录成功', 'mcp get case')

  const caseRun = await bridgeCall(port, 'smoke-token-123', 'run_api_case', {
    project_id: project.project_id,
    target_id: login.target_id,
    case_id: loginCaseId
  })
  assert(
    caseRun.ok && caseRun.result.result.status === 'passed',
    'mcp run case'
  )

  const caseRunAll = await bridgeCall(port, 'smoke-token-123', 'run_api_cases', {
    project_id: project.project_id,
    target_id: login.target_id
  })
  assert(
    caseRunAll.ok && caseRunAll.result.total === 1 && caseRunAll.result.passed === 1,
    'mcp run all cases'
  )

  const caseUpdate = await bridgeCall(port, 'smoke-token-123', 'update_api_case', {
    project_id: project.project_id,
    target_id: login.target_id,
    case_id: loginCaseId,
    name: '登录成功（改名）'
  })
  assert(
    caseUpdate.ok && caseUpdate.result.case.name === '登录成功（改名）',
    'mcp update case'
  )

  const servers = await bridgeCall(port, 'smoke-token-123', 'list_environment_servers', {
    project_id: project.project_id
  })
  assert(servers.ok && servers.result.servers.length >= 1, 'mcp list environment servers')
  const createdServer = await bridgeCall(
    port,
    'smoke-token-123',
    'create_environment_server',
    { project_id: project.project_id, name: 'extra', base_url: 'http://127.0.0.1:9999' }
  )
  assert(createdServer.ok, 'mcp create environment server')
  const serverId = createdServer.result.server.server_id
  const updatedServer = await bridgeCall(
    port,
    'smoke-token-123',
    'update_environment_server',
    { project_id: project.project_id, server_id: serverId, name: 'extra-2' }
  )
  assert(updatedServer.ok && updatedServer.result.server.name === 'extra-2', 'mcp update server')
  const deletedServer = await bridgeCall(
    port,
    'smoke-token-123',
    'delete_environment_server',
    { project_id: project.project_id, server_id: serverId, confirm: true }
  )
  assert(deletedServer.ok, 'mcp delete environment server')

  const sync = await bridgeCall(port, 'smoke-token-123', 'sync_openapi', {
    project_id: project.project_id,
    host_path: `http://127.0.0.1:${httpPort}`,
    openapi: {
      openapi: '3.0.0',
      paths: {
        '/ping': {
          post: {
            summary: 'Ping',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: {
                      name: { type: 'string', description: '名称' },
                      tags: { type: 'array', items: { type: 'string' } }
                    }
                  }
                }
              }
            },
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { ok: { type: 'boolean' } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  })
  assert(sync.ok && sync.result.created === 1, 'mcp sync openapi')
  const syncedApis = await bridgeCall(port, 'smoke-token-123', 'list_apis', {
    project_id: project.project_id,
    keyword: 'Ping'
  })
  assert(syncedApis.ok && syncedApis.result.apis.length === 1, 'mcp synced api visible')
  const syncedId = syncedApis.result.apis[0].target_id as string
  const syncedDetail = await bridgeCall(port, 'smoke-token-123', 'get_api_detail', {
    project_id: project.project_id,
    target_id: syncedId
  })
  const syncedDocs = (syncedDetail.result.api.request.body.field_docs ?? []) as Array<
    Record<string, unknown>
  >
  assert(
    syncedDocs.some(
      (doc) => doc.path === 'name' && doc.description === '名称' && doc.required === true
    ),
    'mcp sync imports field docs'
  )
  const docsWrite = await bridgeCall(port, 'smoke-token-123', 'update_api', {
    project_id: project.project_id,
    target_id: syncedId,
    body: {
      field_docs: [
        { path: 'meta.note', type: 'string', description: '备注', doc_only: true, required: false, nullable: true, enum: null }
      ]
    }
  })
  assert(docsWrite.ok, 'mcp update field docs')
  const afterDocs = await bridgeCall(port, 'smoke-token-123', 'get_api_detail', {
    project_id: project.project_id,
    target_id: syncedId
  })
  const writtenDocs = (afterDocs.result.api.request.body.field_docs ?? []) as Array<
    Record<string, unknown>
  >
  assert(
    writtenDocs.some(doc => doc.path === 'meta.note' && doc.doc_only === true) && writtenDocs.length > 1,
    'mcp field docs incremental merge'
  )

  // MCP · 目录 / 接口结构管理
  const folderA = await bridgeCall(port, 'smoke-token-123', 'create_folder', {
    project_id: pid,
    parent_id: '0',
    name: 'MCP 目录 A'
  })
  assert(folderA.ok && folderA.result.folder.target_type === 'folder', 'mcp create root folder')
  const folderAId = folderA.result.folder.target_id as string
  const folderB = await bridgeCall(port, 'smoke-token-123', 'create_folder', {
    project_id: pid,
    parent_id: folderAId,
    name: 'MCP 目录 B'
  })
  assert(
    folderB.ok && folderB.result.folder.parent_id === folderAId,
    'mcp create nested folder'
  )
  const folderBId = folderB.result.folder.target_id as string
  const childApi = await bridgeCall(port, 'smoke-token-123', 'create_api', {
    project_id: pid,
    parent_id: folderBId,
    name: 'MCP 子接口',
    method: 'post',
    url: '{{baseUrl}}/mcp/child',
    description: '结构管理测试'
  })
  assert(
    childApi.ok &&
      childApi.result.api.parent_id === folderBId &&
      childApi.result.api.method === 'POST',
    'mcp create api in folder'
  )
  const childApiId = childApi.result.api.target_id as string
  const movedApi = await bridgeCall(port, 'smoke-token-123', 'move_target', {
    project_id: pid,
    target_id: childApiId,
    parent_id: folderAId
  })
  assert(movedApi.ok && movedApi.result.target.parent_id === folderAId, 'mcp move api')
  const cycleMove = await bridgeCall(port, 'smoke-token-123', 'move_target', {
    project_id: pid,
    target_id: folderAId,
    parent_id: folderBId
  })
  assert(cycleMove.ok === false, 'mcp reject folder cycle')
  const renamedFolder = await bridgeCall(port, 'smoke-token-123', 'move_target', {
    project_id: pid,
    target_id: folderBId,
    name: 'MCP 目录 B 改名'
  })
  assert(
    renamedFolder.ok && renamedFolder.result.target.name === 'MCP 目录 B 改名',
    'mcp rename folder'
  )
  const movedRoot = await bridgeCall(port, 'smoke-token-123', 'move_target', {
    project_id: pid,
    target_id: childApiId,
    parent_id: '0'
  })
  assert(movedRoot.ok && movedRoot.result.target.parent_id === '0', 'mcp move api to root')
  const cleanupStructure = await bridgeCall(port, 'smoke-token-123', 'delete_apis', {
    project_id: pid,
    target_ids: [folderAId, childApiId],
    confirm: true
  })
  assert(cleanupStructure.ok, 'mcp cleanup structure test')

  // -------------------------------------------------------------------------
  // Issues 12-13 · MCP dictionary / model / database tools
  // -------------------------------------------------------------------------
  const builtinList = await bridgeCall(port, 'smoke-token-123', 'list_dictionary_entries', {
    project_id: pid,
    source: 'builtin'
  })
  assert(builtinList.ok && builtinList.result.total === 19, 'mcp builtin dictionary')
  const mcpDict = await bridgeCall(port, 'smoke-token-123', 'create_dictionary_entry', {
    project_id: pid,
    key: 'trace_id',
    field_type: 'string',
    description: '链路追踪 ID'
  })
  assert(mcpDict.ok && mcpDict.result.entry.id, 'mcp create dictionary')
  const mcpDictId = mcpDict.result.entry.id as string
  const mcpDictUpdated = await bridgeCall(port, 'smoke-token-123', 'update_dictionary_entry', {
    project_id: pid,
    id: mcpDictId,
    description: '链路追踪标识'
  })
  assert(mcpDictUpdated.ok && mcpDictUpdated.result.entry.description === '链路追踪标识', 'mcp update dictionary')
  const mcpBuiltinDelete = await bridgeCall(port, 'smoke-token-123', 'delete_dictionary_entry', {
    project_id: pid,
    id: 'builtin_page',
    confirm: true
  })
  assert(mcpBuiltinDelete.ok === false, 'mcp builtin delete rejected')

  const mcpModel = await bridgeCall(port, 'smoke-token-123', 'create_data_model', {
    project_id: pid,
    name: 'McpModel',
    schema: { type: 'object', properties: { id: { type: 'integer' } } }
  })
  assert(mcpModel.ok && mcpModel.result.model.model_id, 'mcp create model')
  const mcpModelId = mcpModel.result.model.model_id as string
  const mcpModelGet = await bridgeCall(port, 'smoke-token-123', 'get_data_model', {
    project_id: pid,
    model_id: mcpModelId
  })
  assert(mcpModelGet.ok && mcpModelGet.result.model.name === 'McpModel', 'mcp get model')
  const mcpModelUpdate = await bridgeCall(port, 'smoke-token-123', 'update_data_model', {
    project_id: pid,
    model_id: mcpModelId,
    alias: 'MCP'
  })
  assert(mcpModelUpdate.ok && mcpModelUpdate.result.model.alias === 'MCP', 'mcp update model')
  const mcpModelNoConfirm = await bridgeCall(port, 'smoke-token-123', 'delete_data_model', {
    project_id: pid,
    model_id: mcpModelId
  })
  assert(mcpModelNoConfirm.ok === false, 'mcp delete model requires confirm')
  const mcpModelDeleted = await bridgeCall(port, 'smoke-token-123', 'delete_data_model', {
    project_id: pid,
    model_id: mcpModelId,
    confirm: true
  })
  assert(mcpModelDeleted.ok && mcpModelDeleted.result.deleted, 'mcp delete model')
  const mcpDictDeleted = await bridgeCall(port, 'smoke-token-123', 'delete_dictionary_entry', {
    project_id: pid,
    id: mcpDictId,
    confirm: true
  })
  assert(mcpDictDeleted.ok, 'mcp delete dictionary')

  const mcpDb = await bridgeCall(port, 'smoke-token-123', 'create_db_connection', {
    project_id: pid,
    name: 'mcp mysql',
    host: '127.0.0.1',
    port: 3306,
    user: 'mcp',
    password: 'mcp-secret',
    database: 'mcp_db'
  })
  assert(mcpDb.ok && mcpDb.result.connection.db_id, 'mcp create db connection')
  assert(!JSON.stringify(mcpDb.result).includes('mcp-secret'), 'mcp create db redacted')
  const mcpDbId = mcpDb.result.connection.db_id as string
  const mcpDbUpdate = await bridgeCall(port, 'smoke-token-123', 'update_db_connection', {
    project_id: pid,
    db_id: mcpDbId,
    name: 'mcp mysql 2'
  })
  assert(mcpDbUpdate.ok && mcpDbUpdate.result.connection.name === 'mcp mysql 2', 'mcp update db')
  assert(!JSON.stringify(mcpDbUpdate.result).includes('mcp-secret'), 'mcp update db redacted')
  const mcpDbList = await bridgeCall(port, 'smoke-token-123', 'list_db_connections', {
    project_id: pid
  })
  assert(mcpDbList.ok, 'mcp list db')
  assert(!JSON.stringify(mcpDbList.result).includes('mcp-secret'), 'mcp list db redacted')
  const mcpDbNoConfirm = await bridgeCall(port, 'smoke-token-123', 'delete_db_connection', {
    project_id: pid,
    db_id: mcpDbId
  })
  assert(mcpDbNoConfirm.ok === false, 'mcp delete db requires confirm')
  const mcpDbDeleted = await bridgeCall(port, 'smoke-token-123', 'delete_db_connection', {
    project_id: pid,
    db_id: mcpDbId,
    confirm: true
  })
  assert(mcpDbDeleted.ok, 'mcp delete db')

  const mcpSsh = await bridgeCall(port, 'smoke-token-123', 'create_db_connection', {
    project_id: pid,
    name: 'mcp ssh',
    host: '127.0.0.1',
    user: 'root',
    database: 'x',
    ssh: { enable: 1, host: '127.0.0.1', port: 22, username: 'root' }
  })
  assert(mcpSsh.ok, 'mcp create ssh db')
  const mcpSshTest = await bridgeCall(port, 'smoke-token-123', 'test_db_connection', {
    project_id: pid,
    db_id: mcpSsh.result.connection.db_id
  })
  assert(
    mcpSshTest.ok === false && String(mcpSshTest.error).includes('SSH 隧道后续支持'),
    'mcp ssh test not supported'
  )
  const mcpSshDeleted = await bridgeCall(port, 'smoke-token-123', 'delete_db_connection', {
    project_id: pid,
    db_id: mcpSsh.result.connection.db_id,
    confirm: true
  })
  assert(mcpSshDeleted.ok, 'mcp delete ssh db')

  // Real MySQL integration (opt-in via env, set up by scripts/mysql-smoke.cjs)
  const mysqlHost = process.env.KINDRAAPI_SMOKE_MYSQL_HOST
  let mysqlSummary: Record<string, unknown> | null = null
  if (mysqlHost) {
    const mysqlConfig = {
      host: mysqlHost,
      port: Number(process.env.KINDRAAPI_SMOKE_MYSQL_PORT ?? 3307),
      user: process.env.KINDRAAPI_SMOKE_MYSQL_USER ?? 'root',
      password: process.env.KINDRAAPI_SMOKE_MYSQL_PASSWORD ?? '',
      database: process.env.KINDRAAPI_SMOKE_MYSQL_DATABASE ?? 'kindraapi_dict_test'
    }
    const mysqlTest = await testDbConnection(mysqlConfig, undefined)
    assert(mysqlTest.ok, `mysql test connection: ${mysqlTest.message}`)
    const mysqlConn = createDbConnection(pid)
    mysqlConn.name = 'real mysql'
    mysqlConn.config.default = mysqlConfig
    const mysqlSaved = saveDbConnection(pid, mysqlConn)
    const mysqlTables = await listDbTables(mysqlConfig, undefined)
    assert(mysqlTables.some((table) => table.name === 'smoke_types'), 'mysql tables read')
    const imported = await importDbTables(pid, mysqlSaved.db_id, {
      tables: ['smoke_types'],
      target_parent_id: '0',
      conflict: 'update'
    })
    assert(imported.created + imported.updated === 1, 'mysql import')
    const skippedImport = await importDbTables(pid, mysqlSaved.db_id, {
      tables: ['smoke_types'],
      target_parent_id: '0',
      conflict: 'skip'
    })
    assert(skippedImport.skipped === 1, 'mysql import skip strategy')
    const copiedImport = await importDbTables(pid, mysqlSaved.db_id, {
      tables: ['smoke_types'],
      target_parent_id: '0',
      conflict: 'copy'
    })
    assert(copiedImport.copied === 1, 'mysql import copy strategy')
    const updatedImport = await importDbTables(pid, mysqlSaved.db_id, {
      tables: ['smoke_types'],
      target_parent_id: '0',
      conflict: 'update'
    })
    assert(updatedImport.updated === 1, 'mysql import update strategy')
    const importedModel = listModels(pid).find((model) => model.name === 'smoke_types')
    assert(importedModel, 'mysql imported model visible')
    const importedDetail = getModel(pid, importedModel!.model_id)!
    const schema = importedDetail.data.schema
    const properties = schema.properties ?? {}
    assert(properties.flag?.type === 'boolean', 'mysql tinyint(1) -> boolean')
    assert(properties.amount?.type === 'number', 'mysql decimal -> number')
    assert(properties.payload?.type === 'object', 'mysql json -> object')
    assert(properties.title?.type === 'string', 'mysql varchar -> string')
    assert(
      (schema.required ?? []).includes('title') && !(schema.required ?? []).includes('note'),
      'mysql nullable -> required'
    )
    assert(properties.flag?.description === '启用标记', 'mysql column comment preserved')
    const mcpImport = await bridgeCall(port, 'smoke-token-123', 'import_db_schema', {
      project_id: pid,
      db_id: mysqlSaved.db_id,
      tables: ['smoke_types'],
      conflict: 'update'
    })
    assert(
      mcpImport.ok && mcpImport.result.updated === 1 && mcpImport.result.items.length === 1,
      'mcp import summary'
    )
    mysqlSummary = {
      server_version: mysqlTest.server_version,
      tables: mysqlTables.length,
      imported: imported.created + imported.updated,
      mcp_import: mcpImport.result.updated
    }
    deleteDbConnection(pid, mysqlSaved.db_id)
    for (const model of listModels(pid).filter((item) => item.name.startsWith('smoke_types'))) {
      deleteModel(pid, model.model_id)
    }
  }

  // Permission checks
  saveMcpConfig({
    ...getMcpConfig(),
    allow_write: false,
    allow_execute: false
  })
  await startMcpServer()
  const deniedWrite = await bridgeCall(port, 'smoke-token-123', 'create_dictionary_entry', {
    project_id: pid,
    key: 'denied',
    description: 'denied'
  })
  assert(deniedWrite.ok === false, 'mcp write denied without allow_write')
  const deniedExecute = await bridgeCall(port, 'smoke-token-123', 'test_db_connection', {
    project_id: pid,
    db_id: savedDb.db_id
  })
  assert(deniedExecute.ok === false, 'mcp execute denied without allow_execute')
  const deniedRead = await bridgeCall(port, 'smoke-token-123', 'list_data_models', {
    project_id: pid
  })
  assert(deniedRead.ok, 'mcp read allowed without write')

  const denied = await bridgeCall(port, 'wrong-token', 'list_projects', {})
  assert(denied.ok === false, 'mcp token rejected')

  const child = spawn(process.execPath, [path.join(process.cwd(), 'mcp-stdio.cjs')], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      KINDRAAPI_MCP_INFO: mcpInfoPath()
    },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const pending = new Map<number, (value: any) => void>()
  let stdoutBuffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk
    let index = stdoutBuffer.indexOf('\n')
    while (index >= 0) {
      const line = stdoutBuffer.slice(0, index)
      stdoutBuffer = stdoutBuffer.slice(index + 1)
      index = stdoutBuffer.indexOf('\n')
      if (!line.trim()) continue
      try {
        const message = JSON.parse(line)
        const resolve = pending.get(message.id)
        if (resolve) {
          pending.delete(message.id)
          resolve(message)
        }
      } catch {
        // ignore non-JSON output
      }
    }
  })
  const rpc = (id: number, method: string, params: Record<string, unknown>): Promise<any> =>
    new Promise((resolve) => {
      pending.set(id, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' })
  assert(init.result?.serverInfo?.name === 'KindraAPI', 'stdio initialize')
  const stdioTools = await rpc(2, 'tools/list', {})
  assert(JSON.stringify(stdioTools.result?.tools?.map((tool: { name: string }) => tool.name).sort()) === JSON.stringify(toolNames), 'stdio tools/list matches TCP catalog')
  const stdioCall = await rpc(3, 'tools/call', {
    name: 'list_projects',
    arguments: {}
  })
  const parsed = JSON.parse(stdioCall.result.content[0].text)
  assert(parsed.projects.length === 1, 'stdio tools/call')
  child.kill()

  // MQTT · 独立模块
  const mqttSummary = await runMqttSmoke(pid, port, 'smoke-token-123')

  // Docs · local share service
  const docPort = await new Promise<number>((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as net.AddressInfo).port
      probe.close(() => resolve(port))
    })
  })
  saveDocServiceConfig({ enabled: true, port: docPort })
  const docStatus = await startDocServer()
  assert(docStatus.running, 'doc server running')
  assert(docStatus.port === docPort, 'doc server port')
  const docBase = `http://127.0.0.1:${docPort}`

  const publicShare = createDocShare(project.project_id, {
    name: 'smoke 文档',
    scope: 'project',
    target_ids: [],
    settings: createDocSettings({ openapi: true, show_scripts: true })
  })
  const docPage = await fetch(`${docBase}/share/${publicShare.share_id}`)
  assert(docPage.status === 200, 'doc page 200')
  const docHtml = await docPage.text()
  assert(!docHtml.includes('mermaid.min.js') && !docHtml.includes('mermaid-init.js'), 'legacy doc omits Mermaid assets')
  for (const asset of ['mermaid.min.js', 'mermaid-init.js']) {
    const response = await fetch(`${docBase}/share-assets/${asset}`)
    assert(response.status === 200, `doc Mermaid asset ${asset} is available`)
    assert((await response.arrayBuffer()).byteLength > 100, `doc Mermaid asset ${asset} is non-empty`)
  }
  assert(docHtml.includes('smoke 文档'), 'doc page contains name')
  assert(docHtml.includes('查询订单'), 'doc page contains api')
  assert(docHtml.includes('未授权'), 'doc page contains design errors')
  assert(docHtml.includes('登录成功（改名）'), 'doc page contains cases')
  assert(docHtml.includes('请求体字段说明'), 'doc html contains field docs')
  assert(
    docHtml.includes('用户姓名') && docHtml.includes('备注（可选）'),
    'doc html contains field descriptions'
  )
  assert(docHtml.includes('user.name') && docHtml.includes('tags[]'), 'doc html uses readable paths')
  assert(!docHtml.includes('已删除字段'), 'doc html excludes orphan field docs')
  const offlineOrder = await fetch(`${docBase}/share/${publicShare.share_id}/a/${createOrder.target_id}/download?format=html`)
  assert(offlineOrder.ok, 'order offline HTML available')
  for (const html of [docHtml, await offlineOrder.text()]) {
    assert(!/已删除字段|旧响应说明|旧响应示例值|&quot;(removed|retired)&quot;/.test(html), 'share omits stale fields and values')
    assert(['备注（可选）', '下单结果', '下单提示', '后续操作'].every(text => html.includes(text)), 'share keeps raw, doc-only and schema fields')
  }
  assert(getTarget(project.project_id, createOrder.target_id)?.request?.body.field_docs?.some(doc => doc.pointer === '/removed'), 'sharing preserves orphan metadata for remapping')

  const md = await fetch(`${docBase}/share/${publicShare.share_id}/download?format=md`)
  assert(md.status === 200, 'doc markdown 200')
  const mdText = await md.text()
  assert(mdText.includes('# smoke 文档') && mdText.includes('查询订单'), 'doc markdown content')
  assert(
    mdText.includes('请求体字段说明') && mdText.includes('订单金额'),
    'doc markdown contains field docs'
  )
  assert(!mdText.includes('已删除字段'), 'doc markdown excludes orphan field docs')
  assert(!mdText.includes('旧响应说明') && mdText.includes('下单提示'), 'markdown distinguishes orphan and doc-only response fields')

  const openapiResponse = await fetch(
    `${docBase}/share/${publicShare.share_id}/download?format=openapi`
  )
  assert(openapiResponse.status === 200, 'doc openapi 200')
  const spec = (await openapiResponse.json()) as { openapi?: string; paths?: Record<string, unknown> }
  assert(spec.openapi === '3.0.3' && Boolean(spec.paths?.['/orders']), 'doc openapi content')
  const bodySchema = (
    spec as {
      paths?: Record<
        string,
        {
          post?: {
            requestBody?: {
              content?: Record<string, { schema?: Record<string, any> }>
            }
          }
        }
      >
    }
  ).paths?.['/orders/create']?.post?.requestBody?.content?.['application/json']?.schema
  assert(
    bodySchema?.properties?.user?.properties?.name?.description === '用户姓名',
    'openapi field description'
  )
  assert(
    Array.isArray(bodySchema?.properties?.user?.required) &&
      bodySchema.properties.user.required.includes('name'),
    'openapi nested required'
  )
  assert(bodySchema?.properties?.amount?.type === 'number', 'openapi field type')
  assert(
    bodySchema?.properties?.remark?.description === '备注（可选）',
    'openapi doc-only field'
  )
  assert(
    Array.isArray(bodySchema?.required) &&
      !bodySchema.required.includes('user') &&
      bodySchema.required.includes('amount'),
    'openapi required only applies within the containing object'
  )
  assert(!bodySchema?.properties?.removed, 'openapi excludes orphan field docs')
  const createdResponse = (spec.paths?.['/orders/create'] as any)?.post?.responses?.['200']?.content?.['application/json']
  assert(createdResponse?.schema?.properties?.note && createdResponse.schema.properties.next && !createdResponse.schema.properties.retired, 'openapi exports only active response rules')
  assert(bodySchema?.properties?.tags?.items?.type === 'string', 'openapi array items')

  const customAncestor = createTargetInProject(project.project_id, '0', 'folder')
  customAncestor.name = '未选祖先目录'
  customAncestor.description = '<p>祖先保密正文</p>'
  saveTarget(project.project_id, customAncestor)
  const customLeaf = createTargetInProject(project.project_id, customAncestor.target_id, 'api')
  customLeaf.name = '自定义叶子接口'
  saveTarget(project.project_id, customLeaf)
  const customShare = createDocShare(project.project_id, {
    name: 'custom 文档',
    scope: 'custom',
    target_ids: [customLeaf.target_id],
    settings: createDocSettings({ openapi: false })
  })
  const customPage = produceShareContent(customShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(customPage.kind === 'success', 'custom page produced')
  if (customPage.kind !== 'success') throw new Error('custom page unavailable')
  const customHtml = customPage.bytes.toString('utf8')
  assert(customHtml.includes('自定义叶子接口'), 'custom includes selected leaf')
  assert(
    !customHtml.includes('未选祖先目录') && !customHtml.includes('祖先保密正文'),
    'custom excludes unselected ancestor body and navigation'
  )

  const zipFolder = createTargetInProject(project.project_id, '0', 'folder')
  zipFolder.name = 'ZIP 根目录'
  saveTarget(project.project_id, zipFolder)
  const indexApi = createTargetInProject(project.project_id, zipFolder.target_id, 'api')
  indexApi.name = 'index'
  saveTarget(project.project_id, indexApi)
  const caseDuplicateApi = createTargetInProject(project.project_id, zipFolder.target_id, 'api')
  caseDuplicateApi.name = 'INDEX'
  saveTarget(project.project_id, caseDuplicateApi)
  const nestedZipFolder = createTargetInProject(project.project_id, zipFolder.target_id, 'folder')
  nestedZipFolder.name = '包内子目录'
  saveTarget(project.project_id, nestedZipFolder)
  const nestedZipApi = createTargetInProject(project.project_id, nestedZipFolder.target_id, 'api')
  nestedZipApi.name = '包内接口'
  saveTarget(project.project_id, nestedZipApi)
  const zipShare = createDocShare(project.project_id, {
    name: '布局文档',
    scope: 'folder',
    target_ids: [zipFolder.target_id],
    settings: createDocSettings()
  })
  const zipContent = produceShareContent(zipShare, {
    type: 'zip',
    selection: { type: 'share' }
  })
  assert(zipContent.kind === 'success', 'zip content produced')
  if (zipContent.kind !== 'success') throw new Error('zip content unavailable')
  const layoutZipPath = path.join(tmp, 'layout.zip')
  fs.writeFileSync(layoutZipPath, zipContent.bytes)
  const layoutDir = fs.mkdtempSync(path.join(tmp, 'layout-'))
  execFileSync('ditto', ['-x', '-k', layoutZipPath, layoutDir])
  const layoutEntries = zipEntryNames(zipContent.bytes)
  assert(
    new Set(layoutEntries.map((entry) => entry.toLowerCase())).size === layoutEntries.length,
    'zip paths unique case-insensitively'
  )
  assert(
    layoutEntries.some((entry) => entry.endsWith('/index (2).html')),
    'zip reserves root index filename'
  )
  const htmlFiles = layoutEntries.filter((entry) => entry.endsWith('.html'))
  for (const entry of htmlFiles) {
    const html = fs.readFileSync(path.join(layoutDir, entry), 'utf8')
    for (const match of html.matchAll(/href="([^"]+)"/g)) {
      const href = match[1]
      if (/^(?:[a-z]+:|#|\/)/i.test(href)) continue
      const linked = path.posix.normalize(
        path.posix.join(path.posix.dirname(entry), decodeURIComponent(href.split('#')[0]))
      )
      assert(fs.existsSync(path.join(layoutDir, linked)), `zip link closes: ${entry} -> ${href}`)
    }
  }
  const nestedZipContent = produceShareContent(zipShare, {
    type: 'zip',
    selection: { type: 'folder', targetId: nestedZipFolder.target_id }
  })
  assert(nestedZipContent.kind === 'success', 'folder zip content produced')
  if (nestedZipContent.kind !== 'success') throw new Error('folder zip content unavailable')
  assert(
    !nestedZipContent.bytes.includes(Buffer.from('自定义叶子接口', 'utf8')) &&
      !nestedZipContent.bytes.includes(Buffer.from('INDEX', 'utf8')),
    'folder zip excludes out-of-scope content and navigation'
  )

  const completeHtmlContent = produceShareContent(zipShare, {
    type: 'html',
    selection: { type: 'share' }
  })
  assert(completeHtmlContent.kind === 'success', 'complete html produced')
  if (completeHtmlContent.kind !== 'success') throw new Error('complete html unavailable')
  const completeHtml = completeHtmlContent.bytes.toString('utf8')
  assert(
    completeHtml.includes('包内接口') &&
      completeHtml.includes(`id="api-${nestedZipApi.target_id}"`) &&
      completeHtml.includes(`href="#api-${nestedZipApi.target_id}"`),
    'complete html contains nested bodies and page anchors'
  )
  const singleApiContent = produceShareContent(zipShare, {
    type: 'html',
    selection: { type: 'api', targetId: nestedZipApi.target_id }
  })
  assert(singleApiContent.kind === 'success', 'single api html produced')
  if (singleApiContent.kind !== 'success') throw new Error('single api html unavailable')
  const singleApiHtml = singleApiContent.bytes.toString('utf8')
  assert(singleApiHtml.includes('包内接口'), 'single api html includes selected api')
  assert(
    !singleApiHtml.includes('包内子目录') && !singleApiHtml.includes('INDEX'),
    'single api html excludes other content and navigation'
  )

  product.data.schema.properties!.id.example = 42
  saveModel(pid, product)
  refTarget.request!.body.raw = '{"id":7}'
  refTarget.response!.example![0].raw = '{"id":7}'
  saveTarget(pid, refTarget)
  const modelShare = createDocShare(pid, {
    name: '模型文档',
    scope: 'api',
    target_ids: [refTarget.target_id],
    settings: createDocSettings()
  })
  const targetFile = path.join(
    getPaths().projectRoot,
    pid,
    'apis',
    `${refTarget.target_id}.json`
  )
  const targetBeforeProduce = fs.readFileSync(targetFile)
  const liveModelPage = produceShareContent(modelShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(liveModelPage.kind === 'success', 'live model page produced')
  if (liveModelPage.kind !== 'success') throw new Error('live model page unavailable')
  const liveModelHtml = liveModelPage.bytes.toString('utf8')
  assert(liveModelHtml.includes('42'), 'share regenerates model on next result')
  assert(!liveModelHtml.includes('模型警告'), 'valid model has no warning')
  assert(fs.readFileSync(targetFile).equals(targetBeforeProduce), 'content generation has no writes')

  deleteModel(pid, product.model_id)
  const fallbackModelPage = produceShareContent(modelShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(fallbackModelPage.kind === 'success', 'fallback model page produced')
  if (fallbackModelPage.kind !== 'success') throw new Error('fallback model page unavailable')
  const fallbackModelHtml = fallbackModelPage.bytes.toString('utf8')
  assert(
    fallbackModelHtml.includes('&quot;id&quot;: 7') && fallbackModelHtml.includes('模型警告'),
    'missing model keeps old raw and shows warning'
  )

  refTarget.request!.body.raw = ''
  refTarget.response!.example![0].raw = ''
  saveTarget(pid, refTarget)
  const emptyModelPage = produceShareContent(modelShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(emptyModelPage.kind === 'success', 'empty fallback page produced')
  if (emptyModelPage.kind !== 'success') throw new Error('empty fallback page unavailable')
  const emptyModelHtml = emptyModelPage.bytes.toString('utf8')
  assert(
    emptyModelHtml.includes('模型警告') &&
      emptyModelHtml.includes('使用空示例') &&
      emptyModelHtml.includes('暂未提供响应体示例') &&
      !emptyModelHtml.includes('&quot;id&quot;: 7'),
    'missing model without old raw uses empty example and warning'
  )

  refTarget.request!.body = {
    ...refTarget.request!.body,
    model_id: cycleA.model_id,
    raw: '{"cycleFallbackValue":"cycle"}'
  }
  refTarget.response!.example![0].expect!.model_id = cycleA.model_id
  refTarget.response!.example![0].raw = '{"cycleFallbackValue":"cycle"}'
  saveTarget(pid, refTarget)
  const cycleModelPage = produceShareContent(modelShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(cycleModelPage.kind === 'success', 'cycle fallback page produced')
  if (cycleModelPage.kind !== 'success') throw new Error('cycle fallback page unavailable')
  const cycleModelHtml = cycleModelPage.bytes.toString('utf8')
  assert(
    cycleModelHtml.includes('cycleFallbackValue') && cycleModelHtml.includes('模型警告'),
    'cycle keeps old raw and shows warning'
  )
  const modelContractShare = createDocShare(pid, {
    name: '模型契约文档',
    scope: 'api',
    target_ids: [refTarget.target_id],
    settings: createDocSettings({ openapi: true })
  })
  const modelMarkdownResult = produceShareContent(modelContractShare, {
    type: 'markdown',
    selection: { type: 'share' }
  })
  assert(modelMarkdownResult.kind === 'success', 'model markdown produced')
  if (modelMarkdownResult.kind !== 'success') throw new Error('model markdown unavailable')
  const modelMd = modelMarkdownResult.bytes.toString('utf8')
  assert(
    modelMd.includes('模型警告') && modelMd.includes('cycleFallbackValue'),
    'markdown includes model warning and fallback'
  )
  const modelOpenApiResult = produceShareContent(modelContractShare, {
    type: 'openapi',
    selection: { type: 'share' }
  })
  assert(modelOpenApiResult.kind === 'success', 'model openapi produced')
  if (modelOpenApiResult.kind !== 'success') throw new Error('model openapi unavailable')
  const modelOpenApi = JSON.parse(modelOpenApiResult.bytes.toString('utf8')) as any
  const modelOperation = modelOpenApi.paths['/'].get
  assert(
    modelOperation.description.includes('模型警告') &&
      modelOperation.responses['200'].description.includes('模型警告') &&
      modelOperation.requestBody.content['application/json'].example.cycleFallbackValue === 'cycle',
    'openapi writes warnings to descriptions and keeps fallback example'
  )
  const hiddenModelContractShare = createDocShare(pid, {
    name: '隐藏模型契约文档',
    scope: 'api',
    target_ids: [refTarget.target_id],
    settings: createDocSettings({
      openapi: true,
      show_request: false,
      show_response: false
    })
  })
  const hiddenModelOpenApiResult = produceShareContent(hiddenModelContractShare, {
    type: 'openapi',
    selection: { type: 'share' }
  })
  assert(hiddenModelOpenApiResult.kind === 'success', 'hidden model openapi produced')
  if (hiddenModelOpenApiResult.kind !== 'success') {
    throw new Error('hidden model openapi unavailable')
  }
  const hiddenModelOpenApiText = hiddenModelOpenApiResult.bytes.toString('utf8')
  assert(
    !hiddenModelOpenApiText.includes('模型警告') &&
      !hiddenModelOpenApiText.includes('cycleFallbackValue'),
    'openapi hides warnings associated with hidden content'
  )
  const hiddenModelShare = createDocShare(pid, {
    name: '隐藏模型文档',
    scope: 'api',
    target_ids: [refTarget.target_id],
    settings: createDocSettings({ show_request: false, show_response: false })
  })
  const hiddenModelPage = produceShareContent(hiddenModelShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(hiddenModelPage.kind === 'success', 'hidden model page produced')
  if (hiddenModelPage.kind !== 'success') throw new Error('hidden model page unavailable')
  const hiddenModelHtml = hiddenModelPage.bytes.toString('utf8')
  assert(
    !hiddenModelHtml.includes('模型警告') &&
      !hiddenModelHtml.includes('模型定义待修复') &&
      !hiddenModelHtml.includes('检测到模型循环引用') &&
      !hiddenModelHtml.includes('cycleFallbackValue'),
    'hidden model content and warnings stay hidden'
  )

  const hiddenModelMd = produceShareContent(hiddenModelShare, {
    type: 'markdown',
    selection: { type: 'share' }
  })
  assert(
    hiddenModelMd.kind === 'success' &&
      !/模型定义待修复|模型警告|检测到模型循环引用|cycleFallbackValue/.test(hiddenModelMd.bytes.toString('utf8')),
    'markdown hides warnings and examples for hidden models'
  )

  const visibilityApi = createTargetInProject(pid, '0', 'api')
  visibilityApi.name = '可见性接口'
  visibilityApi.method = 'POST'
  visibilityApi.url = '/visibility?query_visible=INLINE_QUERY_VALUE'
  visibilityApi.description = '<p><img src="https://example.test/remote.png"></p>'
  visibilityApi.request!.restful.parameter = [
    createParam({ key: 'path_visible', value: 'path' })
  ]
  visibilityApi.request!.query.parameter = [
    createParam({ key: 'query_visible', value: 'query' })
  ]
  visibilityApi.request!.header.parameter = [
    createParam({ key: 'X-Request', value: 'REQUEST_HEADER_VISIBLE' })
  ]
  visibilityApi.request!.cookie.parameter = [
    createParam({ key: 'cookie_visible', value: 'cookie' })
  ]
  visibilityApi.request!.body = {
    ...visibilityApi.request!.body,
    mode: 'json',
    raw: '{"body_visible":true}'
  }
  visibilityApi.request!.pre_script = 'SCRIPT_VISIBLE'
  visibilityApi.design = {
    errors: [{ code: 'DESIGN_VISIBLE', message: '设计错误可见' }]
  }
  visibilityApi.cases = [
    createApiCase({
      name: 'CASE_VISIBLE',
      description: 'CASE_DESCRIPTION_VISIBLE',
      override: {
        headers: [createParam({ key: 'X-Override', value: 'OVERRIDE_SECRET' })],
        body: 'OVERRIDE_BODY_SECRET'
      },
      assertions: [createCaseAssertion({ kind: 'status', op: 'equals', expected: '200' })],
      last_run: {
        ran_at: '2026-11-01T00:00:00.000Z',
        status: 'passed',
        error: 'LAST_RUN_SECRET'
      }
    })
  ]
  visibilityApi.response = {
    example: [
      {
        example_id: 'visibility_example',
        expect: { code: 200, name: 'RESPONSE_VISIBLE', content_type: 'application/json' },
        raw: '{"response_visible":true}',
        headers: [createParam({ key: 'X-Response', value: 'RESPONSE_HEADER_VISIBLE' })],
        cookies: [createParam({ key: 'response_cookie', value: 'RESPONSE_COOKIE_VISIBLE' })],
        request: {
          method: 'POST',
          url: '/snapshot',
          headers: [createParam({ key: 'X-Snapshot', value: 'SNAPSHOT_HEADER_VISIBLE' })],
          body: 'SNAPSHOT_BODY_VISIBLE'
        }
      }
    ]
  }
  saveTarget(pid, visibilityApi)
  const visibilityShare = createDocShare(pid, {
    name: '可见性文档',
    scope: 'api',
    target_ids: [visibilityApi.target_id],
    settings: createDocSettings({ openapi: true, show_scripts: true })
  })
  const visibilityMarkdown = produceShareContent(visibilityShare, {
    type: 'markdown',
    selection: { type: 'share' }
  })
  assert(visibilityMarkdown.kind === 'success', 'markdown content produced')
  if (visibilityMarkdown.kind !== 'success') throw new Error('markdown content unavailable')
  const visibilityMd = visibilityMarkdown.bytes.toString('utf8')
  for (const marker of [
    'body_visible',
    'response_visible',
    'SNAPSHOT_HEADER_VISIBLE',
    'SNAPSHOT_BODY_VISIBLE',
    'DESIGN_VISIBLE',
    'CASE_VISIBLE',
    'CASE_DESCRIPTION_VISIBLE',
    '状态码 等于 200'
  ]) {
    assert(visibilityMd.includes(marker), `markdown includes visible content: ${marker}`)
  }
  assert(
    visibilityMd.includes('https://example.test/remote.png'),
    'markdown preserves remote image links'
  )
  assert(
    !visibilityMd.includes('OVERRIDE_SECRET') &&
      !visibilityMd.includes('OVERRIDE_BODY_SECRET') &&
      !visibilityMd.includes('LAST_RUN_SECRET'),
    'markdown excludes override secrets and last_run'
  )
  const visibilityOpenApiResult = produceShareContent(visibilityShare, {
    type: 'openapi',
    selection: { type: 'share' }
  })
  assert(visibilityOpenApiResult.kind === 'success', 'openapi content produced')
  if (visibilityOpenApiResult.kind !== 'success') throw new Error('openapi content unavailable')
  const visibilityOpenApi = JSON.parse(visibilityOpenApiResult.bytes.toString('utf8')) as any
  const visibilityOperation = visibilityOpenApi.paths['/visibility'].post
  assert(
    visibilityOperation.parameters.length === 4 && visibilityOperation.requestBody,
    'openapi includes visible request contract'
  )
  assert(
    visibilityOperation.responses['200'].content['application/json'].example.response_visible ===
      true && visibilityOperation.responses['200'].headers['X-Response'],
    'openapi includes visible response contract and headers'
  )
  const visibilityOpenApiText = JSON.stringify(visibilityOpenApi)
  assert(
    !visibilityOpenApiText.includes('CASE_VISIBLE') &&
      !visibilityOpenApiText.includes('DESIGN_VISIBLE') &&
      !visibilityOpenApiText.includes('OVERRIDE_SECRET') &&
      !visibilityOpenApiText.includes('LAST_RUN_SECRET'),
    'openapi contains contract only'
  )
  const visibilityPage = produceShareContent(visibilityShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  assert(visibilityPage.kind === 'success', 'remote image page produced')
  if (visibilityPage.kind !== 'success') throw new Error('remote image page unavailable')
  assert(
    visibilityPage.bytes.toString('utf8').includes('https://example.test/remote.png'),
    'remote image stays an external link'
  )
  const remoteImageResponse = await fetch(`${docBase}/share/${visibilityShare.share_id}`)
  assert(
    remoteImageResponse.headers.get('content-security-policy')?.includes('img-src data: http: https:'),
    'csp permits remote images without fetching them'
  )

  const hiddenShare = createDocShare(pid, {
    name: '父级开关文档',
    scope: 'api',
    target_ids: [visibilityApi.target_id],
    settings: createDocSettings({
      openapi: true,
      show_request: false,
      show_body: true,
      show_response: false,
      show_headers: true,
      show_scripts: false,
      show_design: false,
      show_cases: false
    })
  })
  const hiddenMarkdownResult = produceShareContent(hiddenShare, {
    type: 'markdown',
    selection: { type: 'share' }
  })
  assert(hiddenMarkdownResult.kind === 'success', 'hidden markdown produced')
  if (hiddenMarkdownResult.kind !== 'success') throw new Error('hidden markdown unavailable')
  const hiddenMd = hiddenMarkdownResult.bytes.toString('utf8')
  const hiddenPage = produceShareContent(hiddenShare, {
    type: 'page',
    selection: { type: 'share' }
  })
  if (hiddenPage.kind !== 'success') throw new Error('hidden page unavailable')
  const hiddenHtml = hiddenPage.bytes.toString('utf8')
  assert(hiddenMd.includes('POST /visibility') && hiddenHtml.includes('/visibility'), 'hidden request keeps the endpoint path')
  for (const marker of [
    'query_visible',
    'INLINE_QUERY_VALUE',
    'body_visible',
    'response_visible',
    'SNAPSHOT_HEADER_VISIBLE',
    'DESIGN_VISIBLE',
    'CASE_VISIBLE',
    'SCRIPT_VISIBLE'
  ]) {
    assert(!hiddenMd.includes(marker), `parent switches hide markdown content: ${marker}`)
    assert(!hiddenHtml.includes(marker), `parent switches hide HTML content: ${marker}`)
  }
  const hiddenOpenApiResult = produceShareContent(hiddenShare, {
    type: 'openapi',
    selection: { type: 'share' }
  })
  assert(hiddenOpenApiResult.kind === 'success', 'hidden openapi produced')
  if (hiddenOpenApiResult.kind !== 'success') throw new Error('hidden openapi unavailable')
  const hiddenSpec = hiddenOpenApiResult.bytes.toString('utf8')
  assert(!/INLINE_QUERY_VALUE|query_visible/.test(hiddenSpec), 'hidden query values and names stay out of OpenAPI paths')
  const hiddenOperation = JSON.parse(hiddenSpec).paths[
    '/visibility'
  ].post
  assert(
    !hiddenOperation.requestBody &&
      hiddenOperation.parameters.length === 0 &&
      !hiddenOperation.responses['200'].content &&
      !JSON.stringify(hiddenOperation).includes('RESPONSE_HEADER_VISIBLE'),
    'openapi obeys parent request and response switches'
  )

  const childSwitchShare = createDocShare(pid, {
    name: '子级开关文档',
    scope: 'api',
    target_ids: [visibilityApi.target_id],
    settings: createDocSettings({ show_body: false, show_headers: false })
  })
  const childSwitchResult = produceShareContent(childSwitchShare, {
    type: 'markdown',
    selection: { type: 'share' }
  })
  assert(childSwitchResult.kind === 'success', 'child switch markdown produced')
  if (childSwitchResult.kind !== 'success') throw new Error('child switch markdown unavailable')
  const childSwitchMd = childSwitchResult.bytes.toString('utf8')
  assert(
    childSwitchMd.includes('query_visible') &&
      childSwitchMd.includes('response_visible') &&
      childSwitchMd.includes('SNAPSHOT_HEADER_VISIBLE'),
    'enabled parent content remains visible'
  )
  assert(
    !childSwitchMd.includes('body_visible') &&
      !childSwitchMd.includes('SNAPSHOT_BODY_VISIBLE') &&
      !childSwitchMd.includes('RESPONSE_HEADER_VISIBLE') &&
      !childSwitchMd.includes('RESPONSE_COOKIE_VISIBLE'),
    'body and response header switches hide only their children'
  )
  const disabledOpenApi = produceShareContent(customShare, {
    type: 'openapi',
    selection: { type: 'share' }
  })
  assert(disabledOpenApi.kind === 'openapi-disabled', 'openapi feature gate result')
  const outOfScopeContent = produceShareContent(zipShare, {
    type: 'html',
    selection: { type: 'api', targetId: customLeaf.target_id }
  })
  assert(outOfScopeContent.kind === 'not-found', 'out-of-scope target returns not-found')
  const disabledOpenApiResponse = await fetch(
    `${docBase}/share/${customShare.share_id}/download?format=openapi`
  )
  assert(disabledOpenApiResponse.status === 403, 'http openapi feature gate')

  const routedCompleteResponse = await fetch(
    `${docBase}/share/${zipShare.share_id}/download?format=html`
  )
  const routedCompleteHtml = await routedCompleteResponse.text()
  assert(
    routedCompleteResponse.status === 200 &&
      routedCompleteHtml.includes('包内接口') &&
      routedCompleteHtml.includes(`href="#api-${nestedZipApi.target_id}"`),
    'http complete html uses unified content entry'
  )
  const routedSingleResponse = await fetch(
    `${docBase}/share/${zipShare.share_id}/a/${nestedZipApi.target_id}/download?format=html`
  )
  const routedSingleHtml = await routedSingleResponse.text()
  assert(
    routedSingleResponse.status === 200 &&
      routedSingleHtml.includes('包内接口') &&
      !routedSingleHtml.includes('包内子目录') &&
      !routedSingleHtml.includes('INDEX'),
    'http single api download uses scoped navigation'
  )

  const passwordShare = createDocShare(project.project_id, {
    name: '密码文档',
    scope: 'api',
    target_ids: [orders.target_id],
    settings: createDocSettings({ password: 'secret' })
  })
  const locked = await fetch(`${docBase}/share/${passwordShare.share_id}`)
  assert(locked.status === 401, 'doc password required')
  const lockedTarget = createTargetInProject(pid, '0', 'api')
  saveTarget(pid, lockedTarget)
  const lockedMissingShare = createDocShare(pid, {
    name: '鉴权短路文档',
    scope: 'api',
    target_ids: [lockedTarget.target_id],
    settings: createDocSettings({ password: 'secret' })
  })
  deleteTarget(pid, lockedTarget.target_id)
  const lockedMissingPage = await fetch(`${docBase}/share/${lockedMissingShare.share_id}`)
  const lockedMissingDownload = await fetch(
    `${docBase}/share/${lockedMissingShare.share_id}/download?format=html`
  )
  assert(
    lockedMissingPage.status === 401 && lockedMissingDownload.status === 401,
    'authentication runs before content resolution'
  )
  const wrong = await fetch(`${docBase}/share/${passwordShare.share_id}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'password=wrong',
    redirect: 'manual'
  })
  assert(wrong.status === 302, 'doc wrong password redirect')
  const right = await fetch(`${docBase}/share/${passwordShare.share_id}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'password=secret',
    redirect: 'manual'
  })
  assert(right.status === 302, 'doc auth redirect')
  const cookie = (right.headers.get('set-cookie') ?? '').split(';')[0]
  assert(cookie.startsWith('kindraapi_doc_token='), 'doc auth cookie')
  const unlocked = await fetch(`${docBase}/share/${passwordShare.share_id}`, {
    headers: { cookie }
  })
  assert(unlocked.status === 200, 'doc password accepted')

  // Docs · 实时渲染、分页与下载
  const liveFolder = createTargetInProject(project.project_id, '0', 'folder')
  liveFolder.name = '订单目录'
  liveFolder.description = '<p>目录说明文本</p>'
  saveTarget(project.project_id, liveFolder)

  const initialApi = createTargetInProject(project.project_id, liveFolder.target_id, 'api')
  initialApi.name = '初始接口'
  saveTarget(project.project_id, initialApi)

  const liveShare = createDocShare(project.project_id, {
    name: 'live 文档',
    scope: 'folder',
    target_ids: [liveFolder.target_id],
    settings: createDocSettings()
  })
  const folderRes = await fetch(`${docBase}/share/${liveShare.share_id}`)
  assert(folderRes.status === 200, 'live folder page 200')
  const folderHtml = await folderRes.text()
  assert(folderHtml.includes('目录说明文本'), 'folder description rendered')
  assert(folderHtml.includes('>All<') && folderHtml.includes('format=zip'), 'download all button')
  assert(folderHtml.includes('This Folder'), 'download folder button')
  assert(!folderHtml.includes('This API'), 'api download hidden on folder page')

  const liveApi = createTargetInProject(project.project_id, liveFolder.target_id, 'api')
  liveApi.name = '新建接口'
  liveApi.method = 'POST'
  liveApi.url = '{{baseUrl}}/new'
  saveTarget(project.project_id, liveApi)
  const afterAdd = await (await fetch(`${docBase}/share/${liveShare.share_id}`)).text()
  assert(afterAdd.includes('新建接口'), 'live share includes newly added api')

  liveApi.name = '改名接口'
  saveTarget(project.project_id, liveApi)
  const afterRename = await (await fetch(`${docBase}/share/${liveShare.share_id}`)).text()
  assert(
    afterRename.includes('改名接口') && !afterRename.includes('新建接口'),
    'live share reflects rename'
  )

  const folderPage = await fetch(
    `${docBase}/share/${liveShare.share_id}/f/${liveFolder.target_id}`
  )
  assert(
    folderPage.status === 200 && (await folderPage.text()).includes('改名接口'),
    'paged folder route'
  )
  const apiPage = await fetch(
    `${docBase}/share/${liveShare.share_id}/a/${liveApi.target_id}`
  )
  assert(
    apiPage.status === 200 && (await apiPage.text()).includes('改名接口'),
    'paged api route'
  )

  const zipRes = await fetch(
    `${docBase}/share/${liveShare.share_id}/download?scope=all&format=zip`
  )
  const zipBuf = Buffer.from(await zipRes.arrayBuffer())
  assert(
    zipRes.status === 200 && zipBuf.subarray(0, 2).toString() === 'PK',
    'zip download bytes'
  )
  const zipPath = path.join(tmp, 'share.zip')
  fs.writeFileSync(zipPath, zipBuf)
  const unzipTest = process.platform === 'win32'
    ? execFileSync('tar', ['-tf', zipPath], { encoding: 'utf8' })
    : execFileSync('unzip', ['-t', zipPath], { encoding: 'utf8' })
  assert(process.platform === 'win32' ? unzipTest.includes('index.html') : unzipTest.includes('No errors detected'), 'zip integrity')
  assert(zipBuf.includes(Buffer.from('index.html', 'utf8')), 'zip index entry')
  assert(
    zipBuf.includes(Buffer.from('改名接口.html', 'utf8')),
    'zip keeps directory tree and api page'
  )

  const folderZip = await fetch(
    `${docBase}/share/${liveShare.share_id}/f/${liveFolder.target_id}/download?format=zip`
  )
  assert(folderZip.status === 200, 'folder zip 200')

  const singleRes = await fetch(
    `${docBase}/share/${liveShare.share_id}/a/${liveApi.target_id}/download?format=html`
  )
  const singleHtml = await singleRes.text()
  assert(
    singleRes.status === 200 &&
      singleHtml.includes('改名接口') &&
      !singleHtml.includes('class="download-bar"'),
    'single api offline html'
  )

  deleteTarget(project.project_id, liveApi.target_id)
  const goneRes = await fetch(
    `${docBase}/share/${liveShare.share_id}/a/${liveApi.target_id}`
  )
  assert(goneRes.status === 404, 'deleted api returns 404')

  deleteDocShares(project.project_id, [
    publicShare.share_id,
    passwordShare.share_id,
    liveShare.share_id
  ])
  saveDocServiceConfig(getDocServiceConfig())
  await stopDocServer()
  await stopMcpServer()
  httpServer.close()

  process.stdout.write(
    JSON.stringify(
      {
        project_id: project.project_id,
        flow_status: run.status,
        flow_events: run.events.map((event) => `${event.name}:${event.status}`),
        variables: run.variables,
        mcp_status: status,
        mcp_tools: tools.result.tools.length,
        mcp_execute: exec.result.status,
        mcp_sync_created: sync.result.created,
        mcp_synced_api: syncedApis.result.apis[0]?.name,
        mcp_dictionary_builtin: builtinList.result.total,
        mcp_model_created: Boolean(mcpModelId),
        mcp_db_redacted: !JSON.stringify(mcpDbList.result).includes('mcp-secret'),
        mcp_permission_denied: deniedWrite.ok === false && deniedExecute.ok === false,
        mysql: mysqlSummary,
        stdio_tools: stdioTools.result.tools.length,
        stdio_call_projects: parsed.projects.length,
        doc_status: docStatus,
        doc_markdown_bytes: mdText.length,
        doc_openapi_paths: Object.keys(spec.paths ?? {}).length,
        mqtt: mqttSummary
      },
      null,
      2
    ) + '\n'
  )
  app.exit(0)
}

function mqttMark(label: string): void {
  process.stderr.write(`[mqtt-smoke] ${label}\n`)
}

async function waitUntil<T>(
  probe: () => T | undefined | null | false,
  timeoutMs: number,
  label: string
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value) return value as T
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function startMqttBroker(port = 0): Promise<{
  broker: any
  server: net.Server
  port: number
}> {
  const broker = createAedes()
  broker.authenticate = (
    _client: unknown,
    username: string,
    password: Buffer,
    done: (error: Error | null, success?: boolean) => void
  ): void => {
    if (username === 'tester' && password?.toString() === 'secret') {
      done(null, true)
      return
    }
    const error = Object.assign(new Error('bad username or password'), { returnCode: 4 })
    done(error, false)
  }
  broker.authorizePublish = (
    _client: unknown,
    packet: { topic: string },
    done: (error?: Error | null) => void
  ): void => {
    if (packet.topic.startsWith('denied/')) {
      done(Object.assign(new Error('not authorized'), { returnCode: 5 }))
      return
    }
    done(null)
  }
  broker.authorizeSubscribe = (
    _client: unknown,
    subscription: { topic: string },
    done: (error: Error | null, granted?: unknown) => void
  ): void => {
    if (subscription.topic.startsWith('denied/')) {
      done(Object.assign(new Error('not authorized'), { returnCode: 5 }), null)
      return
    }
    done(null, subscription)
  }
  const server = net.createServer(broker.handle)
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', () => resolve()))
  return {
    broker,
    server,
    port: (server.address() as net.AddressInfo).port
  }
}

function closeMqttBroker(handle: { broker: any; server: net.Server }): Promise<void> {
  return new Promise<void>((resolve) => {
    // 先断开会话，让 net.Server 的 close 回调不被既有连接阻塞。
    handle.broker.close(() => handle.server.close(() => resolve()))
  })
}

async function runMqttSmoke(
  pid: string,
  mcpPort: number,
  token: string
): Promise<Record<string, unknown>> {
  let brokerHandle = await startMqttBroker()
  const mqttPort = brokerHandle.port
  const summary: Record<string, unknown> = { port: mqttPort }

  // --- Connection Profile 存储 / 版本 / 克隆 / 导出 ---
  const profile = createDefaultMqttProfile(pid, {
    name: 'smoke-mqtt',
    host: '127.0.0.1',
    port: mqttPort,
    username: 'tester',
    password: 'secret',
    // aedes 0.51 不支持 MQTT 5；v5 的协议拒绝另做负向用例。
    protocol_version: 4,
    subscriptions: [{ filter: 'smoke/in', qos: 1 }]
  })
  const saved = mqttStore.createProfile(pid, profile)
  assert(mqttStore.listProfiles(pid).length === 1, 'mqtt profile create/list')
  assert(mqttStore.listProfiles('missing_project_id').length === 0, 'mqtt profile missing project empty')
  assert(mqttStore.listProfileVersions(pid, saved.connection_id).length === 1, 'mqtt auto version')
  const edited = mqttStore.saveProfile(pid, { ...saved, name: 'smoke-mqtt-edited' })
  assert(mqttStore.listProfileVersions(pid, saved.connection_id).length === 2, 'mqtt second version')
  const firstVersion = mqttStore
    .listProfileVersions(pid, saved.connection_id)
    .find((version) => version.name === 'smoke-mqtt')!
  const restored = mqttStore.restoreProfileVersion(pid, saved.connection_id, firstVersion.version_id)
  assert(restored.name === 'smoke-mqtt', 'mqtt version restore')
  assert(mqttStore.listProfileVersions(pid, saved.connection_id).length === 3, 'mqtt restore adds version')
  const cloned = mqttStore.cloneProfile(pid, saved.connection_id)
  assert(
    cloned.connection_id !== saved.connection_id && cloned.subscriptions.length === 1,
    'mqtt clone'
  )
  mqttStore.deleteProfile(pid, cloned.connection_id)
  assert(mqttStore.listProfiles(pid).length === 1, 'mqtt clone delete')
  // 版本上限：连续保存只保留最近 20 个。
  const versionProbe = mqttStore.createProfile(
    pid,
    createDefaultMqttProfile(pid, { name: 'version-probe' })
  )
  for (let index = 0; index < 24; index += 1) {
    mqttStore.saveProfile(pid, { ...versionProbe, name: `version-probe-${index}` })
  }
  assert(
    mqttStore.listProfileVersions(pid, versionProbe.connection_id).length === 20,
    'mqtt version limit'
  )
  mqttStore.deleteProfile(pid, versionProbe.connection_id)

  const profileExport = buildProfileExport(pid, { connection_ids: [saved.connection_id] })
  assert(profileExport.content.includes('"password": "secret"'), 'mqtt export credentials')
  assert(profileExport.content.includes('contains_plaintext_credentials'), 'mqtt export warning')
  const caFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mqtt-ca-')), 'ca.pem')
  fs.writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nSMOKE\n-----END CERTIFICATE-----\n')
  mqttStore.saveProfile(pid, {
    ...restored,
    tls: { reject_unauthorized: true, ca_path: caFile }
  })
  const embedded = buildProfileExport(pid, {
    connection_ids: [saved.connection_id],
    embed_pem: true
  })
  assert(embedded.content.includes('SMOKE'), 'mqtt export embedded pem')
  mqttStore.saveProfile(pid, { ...restored, tls: { reject_unauthorized: true } })

  mqttMark('storage done')
  // --- 测试连接 / 错误分类 ---
  const working = mqttStore.getProfile(pid, saved.connection_id)!
  const okAttempt = await mqttSessions.testConnection(pid, working, { round_trip: true })
  assert(okAttempt.success, `mqtt test success: ${JSON.stringify(okAttempt)}`)
  assert(
    (okAttempt.connack?.return_code ?? okAttempt.connack?.reason_code) === 0,
    `mqtt connack reason: ${JSON.stringify(okAttempt.connack)}`
  )
  const v5Attempt = await mqttSessions.testConnection(pid, {
    ...working,
    protocol_version: 5
  })
  assert(
    !v5Attempt.success && v5Attempt.error?.category === 'protocol',
    `mqtt v5 protocol rejection: ${JSON.stringify(v5Attempt.error)}`
  )
  assert(okAttempt.round_trip?.success === true, 'mqtt round trip success')
  const badAuth = await mqttSessions.testConnection(pid, { ...working, password: 'wrong' })
  assert(!badAuth.success && badAuth.error?.category === 'auth', 'mqtt auth classification')
  const badDns = await mqttSessions.testConnection(pid, {
    ...working,
    host: 'kindraapi-does-not-exist.invalid',
    connect_timeout_ms: 1500
  })
  assert(!badDns.success, 'mqtt dns attempt failed')
  assert(
    ['dns', 'timeout'].includes(badDns.error?.category ?? ''),
    `mqtt dns/timeout classification: ${JSON.stringify(badDns.error)}`
  )
  assert(
    mqttSessions.classifyError(
      Object.assign(new Error('getaddrinfo ENOTFOUND host'), { code: 'ENOTFOUND' }),
      5
    ).category === 'dns',
    'mqtt dns classification'
  )

  const refusedPort = await new Promise<number>((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as net.AddressInfo).port
      probe.close(() => resolve(port))
    })
  })
  const refused = await mqttSessions.testConnection(pid, {
    ...working,
    port: refusedPort,
    connect_timeout_ms: 1500
  })
  assert(!refused.success && refused.error?.category === 'tcp', 'mqtt tcp classification')

  const blackhole = net.createServer(() => undefined)
  await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()))
  const blackholePort = (blackhole.address() as net.AddressInfo).port
  const timedOut = await mqttSessions.testConnection(pid, {
    ...working,
    port: blackholePort,
    connect_timeout_ms: 600
  })
  blackhole.close()
  assert(!timedOut.success && timedOut.error?.category === 'timeout', 'mqtt timeout classification')

  mqttMark('test connections done')
  // --- 会话 / 自动重订阅 / 冲突 ---
  const connected = await mqttSessions.connectSession(pid, saved.connection_id, 'ui')
  assert(connected.state === 'connected', 'mqtt connect')
  const liveAfterConnect = await waitUntil(
    () =>
      mqttSessions
        .listSessions(pid)
        .find(
          (session) =>
            session.connection_id === saved.connection_id &&
            session.subscriptions.some(
              (sub) => sub.filter === 'smoke/in' && sub.state === 'subscribed'
            )
        ),
    5000,
    'mqtt auto subscribe'
  )
  assert(Boolean(liveAfterConnect), 'mqtt auto subscribe')
  let conflict = ''
  try {
    mqttSessions.startSession(pid, saved.connection_id, 'mcp')
  } catch (error) {
    conflict = (error as Error).message
  }
  assert(conflict.includes('已存在会话'), 'mqtt profile conflict')

  const pub = await mqttSessions.publish(pid, saved.connection_id, {
    topic: 'smoke/in',
    payload: 'hello mqtt',
    payload_view: 'plain',
    qos: 1,
    retain: false
  })
  assert(pub.ok, 'mqtt publish qos1')
  await waitUntil(
    () =>
      mqttStore
        .listMessages(pid, saved.connection_id, { limit: 100 })
        .some((message) => message.direction === 'in' && message.topic === 'smoke/in'),
    5000,
    'mqtt inbound message'
  )

  const subscribed = await mqttSessions.subscribe(pid, saved.connection_id, [
    { filter: 'smoke/bin', qos: 0 },
    { filter: 'smoke/big', qos: 0 },
    { filter: 'smoke/manual', qos: 2 }
  ])
  assert(
    subscribed.every((result) => result.ok) &&
      subscribed.find((result) => result.filter === 'smoke/manual')?.granted_qos === 2,
    'mqtt subscribe qos'
  )
  mqttMark('basic publish/subscribe done')
  const deniedSub = await mqttSessions.subscribe(pid, saved.connection_id, [
    { filter: 'denied/topic', qos: 1 }
  ])
  assert(deniedSub[0].ok === false, 'mqtt acl subscribe denied')
  const waitConnected = (): Promise<unknown> =>
    waitUntil(
      () =>
        mqttSessions
          .listSessions(pid)
          .some(
            (session) =>
              session.connection_id === saved.connection_id &&
              session.state === 'connected'
          ),
      10000,
      'mqtt connected again'
    )
  await waitConnected()
  let deniedPub: { ok: boolean; error?: string } = { ok: true }
  try {
    deniedPub = await mqttSessions.publish(pid, saved.connection_id, {
      topic: 'denied/publish',
      payload: 'x',
      payload_view: 'plain',
      qos: 1,
      retain: false
    })
  } catch (error) {
    deniedPub = { ok: false, error: (error as Error).message }
  }
  assert(deniedPub.ok === false, 'mqtt acl publish denied')
  assert(
    mqttSessions.classifyError(
      Object.assign(new Error('Not authorized'), { code: 0x87 }),
      5,
      undefined,
      'publish'
    ).category === 'acl',
    'mqtt acl classification'
  )
  await waitConnected()
  try {
    await mqttSessions.unsubscribe(pid, saved.connection_id, ['smoke/manual'])
  } catch {
    // ACL 拒绝可能触发 broker 断开，取消订阅失败不阻塞后续用例。
  }

  mqttMark('acl checks done')
  // 等会话从可能的 ACL 断线中恢复
  await waitUntil(
    () =>
      mqttSessions
        .listSessions(pid)
        .some(
          (session) =>
            session.connection_id === saved.connection_id && session.state === 'connected'
        ),
    10000,
    'mqtt acl recovery'
  )

  // 二进制与超大 payload
  brokerHandle.broker.publish(
    {
      cmd: 'publish',
      topic: 'smoke/bin',
      payload: Buffer.from([0xff, 0x00, 0xfe]),
      qos: 0,
      retain: false
    },
    () => undefined
  )
  const binary = await waitUntil(
    () =>
      mqttStore
        .listMessages(pid, saved.connection_id, { limit: 100 })
        .find((message) => message.topic === 'smoke/bin'),
    5000,
    'mqtt binary message'
  )
  assert(binary.payload_encoding === 'base64', 'mqtt binary base64')
  const binaryRecord = mqttStore.getMessage(pid, saved.connection_id, binary.seq)!
  assert(Buffer.from(binaryRecord.payload, 'base64').length === 3, 'mqtt binary bytes')

  brokerHandle.broker.publish(
    {
      cmd: 'publish',
      topic: 'smoke/big',
      payload: Buffer.alloc(1024 * 1024 + 16, 1),
      qos: 0,
      retain: false
    },
    () => undefined
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert(
    !mqttStore
      .listMessages(pid, saved.connection_id, { limit: 500 })
      .some((message) => message.topic === 'smoke/big'),
    'mqtt 1mb rejected'
  )
  const replayEvents = mqttSessions.replay(saved.connection_id, 0)
  assert(
    replayEvents.some(
      (event) =>
        event.type === 'error' && (event.payload as { truncated?: boolean }).truncated
    ),
    'mqtt 1mb error event'
  )
  assert(
    replayEvents.every((event, index) => index === 0 || event.seq > replayEvents[index - 1].seq),
    'mqtt event seq monotonic'
  )
  assert(
    mqttSessions.replay(saved.connection_id, replayEvents[replayEvents.length - 1].seq).length ===
      0,
    'mqtt replay after seq'
  )

  mqttMark('binary/oversize done')
  // 分片轮转与保留策略（直接写存储，避免刷屏 broker）
  const rotationId = 'mcrotationsmoke'
  for (let index = 1; index <= 2005; index += 1) {
    mqttStore.appendMessage(
      pid,
      {
        seq: index,
        connection_id: rotationId,
        session_id: 'msrotationsmoke',
        direction: 'in',
        topic: 'rotation/topic',
        payload_encoding: 'utf8',
        payload: 'x',
        payload_bytes: 1,
        qos: 0,
        retain: false,
        received_at: new Date().toISOString()
      },
      { max_messages: 100000, max_bytes: 100 * 1024 * 1024 }
    )
  }
  const rotatedStats = mqttStore.messageStats(pid, rotationId)
  assert(rotatedStats.shards >= 2, 'mqtt shard rotation')
  for (let index = 2006; index <= 2010; index += 1) {
    mqttStore.appendMessage(
      pid,
      {
        seq: index,
        connection_id: rotationId,
        session_id: 'msrotationsmoke',
        direction: 'in',
        topic: 'rotation/topic',
        payload_encoding: 'utf8',
        payload: 'x',
        payload_bytes: 1,
        qos: 0,
        retain: false,
        received_at: new Date().toISOString()
      },
      { max_messages: 500, max_bytes: 100 * 1024 * 1024 }
    )
  }
  assert(
    mqttStore.messageStats(pid, rotationId).count <= 500,
    'mqtt retention max messages'
  )
  mqttStore.clearMessages(pid, rotationId)

  mqttMark('rotation done')
  // 发布历史与循环发布
  const loopState = mqttSessions.startLoop(
    pid,
    saved.connection_id,
    {
      topic: 'smoke/in',
      payload: 'loop',
      payload_view: 'plain',
      qos: 0,
      retain: false
    },
    { interval_ms: 100, count: 3 }
  )
  assert(loopState.running, 'mqtt loop start')
  await waitUntil(
    () => mqttSessions.getLoopState(pid, saved.connection_id).sent >= 3,
    4000,
    'mqtt loop count'
  )
  await waitUntil(
    () => !mqttSessions.getLoopState(pid, saved.connection_id).running,
    2000,
    'mqtt loop auto stop'
  )
  let loopError = ''
  try {
    mqttSessions.startLoop(
      pid,
      saved.connection_id,
      { topic: 'smoke/in', payload: 'x', payload_view: 'plain', qos: 0, retain: false },
      { interval_ms: 50, count: 1 }
    )
  } catch (error) {
    loopError = (error as Error).message
  }
  assert(loopError.includes('100ms'), 'mqtt loop interval guard')

  // Attempt 持久化 / 导出 / 轮转
  const attempts = mqttStore.listAttempts(pid, saved.connection_id)
  assert(
    attempts.some((attempt) => attempt.success) &&
      attempts.some((attempt) => !attempt.success),
    'mqtt attempts'
  )
  assert(buildAttemptExport(pid, saved.connection_id).count >= 2, 'mqtt attempt export')
  const attemptsDir = path.join(
    getPaths().localRoot,
    'projects',
    pid,
    'mqtt',
    'attempts'
  )
  const activeAttemptLog = path.join(attemptsDir, `${saved.connection_id}.jsonl`)
  fs.mkdirSync(attemptsDir, { recursive: true })
  fs.writeFileSync(
    activeAttemptLog,
    Array.from({ length: 2005 }, () => JSON.stringify(attempts[0])).join('\n') + '\n'
  )
  mqttStore.appendAttempt(pid, attempts[0])
  assert(
    fs
      .readdirSync(attemptsDir)
      .filter((name) => name.startsWith(`${saved.connection_id}.`)).length >= 2,
    'mqtt attempt rotation'
  )

  // 消息导出
  const messageExport = buildMessageExport(pid, {
    connection_ids: [saved.connection_id],
    format: 'jsonl'
  })
  assert(messageExport.content.includes('smoke/in'), 'mqtt message jsonl export')
  const csvExport = buildMessageExport(pid, {
    connection_ids: [saved.connection_id],
    format: 'csv'
  })
  assert(csvExport.content.startsWith('seq,'), 'mqtt message csv export')

  mqttMark('loop/attempts done')
  // --- 断线重连与自动重订阅 ---
  await closeMqttBroker(brokerHandle)
  await waitUntil(
    () =>
      mqttSessions
        .listSessions(pid)
        .some(
          (session) =>
            session.connection_id === saved.connection_id && session.state === 'reconnecting'
        ),
    6000,
    'mqtt reconnecting'
  )
  brokerHandle = await startMqttBroker(mqttPort)
  await waitUntil(
    () =>
      mqttSessions
        .listSessions(pid)
        .some(
          (session) =>
            session.connection_id === saved.connection_id && session.state === 'connected'
        ),
    10000,
    'mqtt reconnected'
  )
  const reconnected = mqttSessions
    .listSessions(pid)
    .find((session) => session.connection_id === saved.connection_id)!
  assert(
    reconnected.subscriptions.some(
      (sub) => sub.filter === 'smoke/in' && sub.state === 'subscribed'
    ),
    'mqtt resubscribe after reconnect'
  )

  mqttMark('reconnect done')
  // --- 并发上限 ---
  const extraIds: string[] = []
  for (let index = 0; index < 7; index += 1) {
    const extra = mqttStore.createProfile(
      pid,
      createDefaultMqttProfile(pid, {
        name: `smoke-conc-${index}`,
        host: '127.0.0.1',
        port: mqttPort,
        username: 'tester',
        password: 'secret',
        protocol_version: 4
      })
    )
    extraIds.push(extra.connection_id)
    await mqttSessions.connectSession(pid, extra.connection_id, 'ui')
  }
  const ninth = mqttStore.createProfile(
    pid,
    createDefaultMqttProfile(pid, {
      name: 'smoke-conc-9',
      host: '127.0.0.1',
      port: mqttPort,
      username: 'tester',
      password: 'secret',
      protocol_version: 4
    })
  )
  let limitError = ''
  try {
    await mqttSessions.connectSession(pid, ninth.connection_id, 'ui')
  } catch (error) {
    limitError = (error as Error).message
  }
  assert(limitError.includes('最多连接 8'), 'mqtt concurrency limit')
  mqttSessions.disconnectAll(pid)
  assert(mqttSessions.listSessions(pid).length === 0, 'mqtt disconnectAll')
  for (const connectionId of [...extraIds, ninth.connection_id]) {
    mqttStore.deleteProfile(pid, connectionId)
  }

  mqttMark('concurrency done')
  // --- MCP 全量会话工具 ---
  saveMcpConfig({
    ...getMcpConfig(),
    enabled: true,
    allow_write: true,
    allow_execute: true,
    allowed_project_ids: [pid],
    port: mcpPort,
    token
  })
  await startMcpServer()

  const mcpCreated = await bridgeCall(mcpPort, token, 'mqtt_create_profile', {
    project_id: pid,
    name: 'mcp-created',
    host: '127.0.0.1',
    port: mqttPort,
    protocol_version: 4,
    username: 'tester',
    password: 'secret'
  })
  assert(mcpCreated.ok, `mcp mqtt create profile: ${JSON.stringify(mcpCreated)}`)
  const mcpCreatedId = mcpCreated.result.profile.connection_id as string
  const mcpUpdated = await bridgeCall(mcpPort, token, 'mqtt_update_profile', {
    project_id: pid,
    connection_id: mcpCreatedId,
    name: 'mcp-updated',
    subscriptions: [{ filter: 'smoke/mcp', qos: 1 }]
  })
  assert(
    mcpUpdated.ok && mcpUpdated.result.profile.name === 'mcp-updated',
    'mcp mqtt update profile'
  )
  const mcpTestCreated = await bridgeCall(mcpPort, token, 'mqtt_test_connection', {
    project_id: pid,
    connection_id: mcpCreatedId
  })
  assert(mcpTestCreated.ok && mcpTestCreated.result.success, 'mcp mqtt test created profile')
  const mcpDeleted = await bridgeCall(mcpPort, token, 'mqtt_delete_profile', {
    project_id: pid,
    connection_id: mcpCreatedId,
    confirm: true
  })
  assert(mcpDeleted.ok, 'mcp mqtt delete profile')
  assert(
    !mqttStore.listProfiles(pid).some((item) => item.connection_id === mcpCreatedId),
    'mcp mqtt delete verified'
  )

  const mcpProfiles = await bridgeCall(mcpPort, token, 'mqtt_list_profiles', {
    project_id: pid
  })
  assert(
    mcpProfiles.ok &&
      mcpProfiles.result.profiles.some(
        (item: { password?: string }) => item.password === 'secret'
      ),
    'mcp mqtt list profiles plaintext'
  )

  const mcpTest = await bridgeCall(mcpPort, token, 'mqtt_test_connection', {
    project_id: pid,
    connection_id: saved.connection_id
  })
  assert(mcpTest.ok && mcpTest.result.success, 'mcp mqtt test')

  const mcpConnect = await bridgeCall(mcpPort, token, 'mqtt_connect', {
    project_id: pid,
    connection_id: saved.connection_id
  })
  assert(mcpConnect.ok && mcpConnect.result.state === 'connected', 'mcp mqtt connect')
  const mcpSessionId = mcpConnect.result.session_id as string

  const mcpSubscribe = await bridgeCall(mcpPort, token, 'mqtt_subscribe', {
    project_id: pid,
    connection_id: saved.connection_id,
    filters: [{ filter: 'smoke/mcp', qos: 1 }]
  })
  assert(mcpSubscribe.ok && mcpSubscribe.result.results[0].ok, 'mcp mqtt subscribe')

  const mcpPublish = await bridgeCall(mcpPort, token, 'mqtt_publish', {
    project_id: pid,
    connection_id: saved.connection_id,
    topic: 'smoke/mcp',
    payload: 'mcp payload',
    qos: 1
  })
  assert(mcpPublish.ok && mcpPublish.result.ok, 'mcp mqtt publish')

  const drained = await bridgeCall(mcpPort, token, 'mqtt_drain_messages', {
    project_id: pid,
    session_id: mcpSessionId,
    cursor: 0,
    limit: 50
  })
  assert(
    drained.ok && drained.result.messages.length >= 1 && drained.result.nextCursor > 0,
    'mcp mqtt drain'
  )
  const drainedAgain = await bridgeCall(mcpPort, token, 'mqtt_drain_messages', {
    project_id: pid,
    session_id: mcpSessionId,
    cursor: drained.result.nextCursor
  })
  assert(
    drainedAgain.ok &&
      drainedAgain.result.messages.length === 0 &&
      drainedAgain.result.nextCursor === drained.result.nextCursor,
    'mcp mqtt drain empty'
  )

  const mcpUnsubscribe = await bridgeCall(mcpPort, token, 'mqtt_unsubscribe', {
    project_id: pid,
    connection_id: saved.connection_id,
    filters: ['smoke/mcp']
  })
  assert(mcpUnsubscribe.ok, 'mcp mqtt unsubscribe')

  const mcpSessions = await bridgeCall(mcpPort, token, 'mqtt_list_sessions', {
    project_id: pid
  })
  assert(mcpSessions.ok && mcpSessions.result.sessions.length >= 1, 'mcp mqtt list sessions')

  const mcpDisconnect = await bridgeCall(mcpPort, token, 'mqtt_disconnect', {
    project_id: pid,
    session_id: mcpSessionId
  })
  assert(mcpDisconnect.ok, 'mcp mqtt disconnect')
  const drainAfterClose = await bridgeCall(mcpPort, token, 'mqtt_drain_messages', {
    project_id: pid,
    session_id: mcpSessionId
  })
  assert(drainAfterClose.ok === false, 'mcp mqtt drain after close errors')

  saveMcpConfig({ ...getMcpConfig(), allow_write: false })
  await startMcpServer()
  const mcpWriteDenied = await bridgeCall(mcpPort, token, 'mqtt_create_profile', {
    project_id: pid,
    name: 'denied'
  })
  assert(
    mcpWriteDenied.ok === false && String(mcpWriteDenied.error).includes('allow_write'),
    'mcp mqtt allow_write'
  )

  saveMcpConfig({ ...getMcpConfig(), allow_execute: false })
  await startMcpServer()
  const mcpDenied = await bridgeCall(mcpPort, token, 'mqtt_connect', {
    project_id: pid,
    connection_id: saved.connection_id
  })
  assert(
    mcpDenied.ok === false && String(mcpDenied.error).includes('allow_execute'),
    'mcp mqtt allow_execute'
  )
  saveMcpConfig({ ...getMcpConfig(), allow_execute: true })
  await startMcpServer()

  mqttMark('mcp done')
  // --- 项目生命周期 / 级联删除 ---
  const other = createProjectWithDefaults('mqtt-other')
  assert(mqttStore.listProfiles(other.project_id).length === 0, 'mqtt project isolation')
  assert(
    mqttStore.listMessages(other.project_id, saved.connection_id, { limit: 10 }).length === 0,
    'mqtt missing local data empty'
  )
  const messagesDir = path.join(
    getPaths().localRoot,
    'projects',
    pid,
    'mqtt',
    'messages',
    saved.connection_id
  )
  mqttStore.deleteProfile(pid, saved.connection_id)
  assert(mqttStore.listProfiles(pid).length === 0, 'mqtt profile delete')
  assert(!fs.existsSync(messagesDir), 'mqtt delete cascades messages')
  assert(
    mqttStore.listProfileVersions(pid, saved.connection_id).length === 0,
    'mqtt delete cascades versions'
  )

  await closeMqttBroker(brokerHandle)

  summary.attempts = attempts.length
  summary.rotated_shards = rotatedStats.shards
  summary.export_bytes = messageExport.count
  summary.reason_text = mqttReasonText(0x87, 'connack', 5)
  summary.topic_filter_valid = isValidTopicFilter('$share/group/topic/+')
  return summary
}

main().catch((error) => {
  process.stderr.write(`${(error as Error).stack ?? error}\n`)
  app.exit(1)
})
