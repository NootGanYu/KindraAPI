/**
 * Issue #16: 调试实时响应 JSON 增加设计字段说明列 — UI 端到端验证。
 * 全新 profile、回环接口，不触碰用户窗口。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { _electron: electron } = require('playwright-core')

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-issue16-ui-'))
let app
let page
let server

async function send() {
  await page.locator('.send-btn').click()
  await page.locator('.send-btn:enabled').waitFor({ timeout: 15000 })
}

async function main() {
  server = http.createServer((req, res) => {
    if (req.url === '/detections') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(
        JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            list: [
              {
                algorithm_id: 'pest',
                bbox: null,
                id: 'PEST-DET-30',
                photo_no: '#30',
                species_name: '蚜虫',
                severity: 'high'
              },
              {
                algorithm_id: 'pest',
                bbox: null,
                id: 'PEST-DET-40',
                photo_no: '#40',
                species_name: '红蜘蛛',
                severity: 'low'
              }
            ]
          }
        })
      )
      return
    }
    if (req.url === '/plain') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('plain text response')
      return
    }
    if (req.url === '/large-plain-log') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('[2026-12-09] INFO ' + 'log-entry '.repeat(25000))
      return
    }
    if (req.url === '/error-400') {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: 4001, err_detail: '参数校验失败' }))
      return
    }
    if (req.url === '/broken-json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{"code": 0, "broken":')
      return
    }
    if (req.url === '/large') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      const list = Array.from({ length: 600 }, (_, idx) => ({
        algorithm_id: 'pest',
        id: `PEST-${idx}`,
        species_name: `物种${idx}`,
        severity: 'high'
      }))
      res.end(JSON.stringify({ code: 0, message: 'ok', data: { list } }))
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  app = await electron.launch({
    executablePath: require('electron'),
    args: ['.'],
    env: {
      ...process.env,
      KINDRAAPI_USER_DATA: userData,
      KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1'
    }
  })

  page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))

  await app.evaluate(({ BrowserWindow, clipboard }) => {
    BrowserWindow.getAllWindows().forEach((win) => {
      win.setPosition(-20000, -20000)
    })
    clipboard.writeText = (text) => {
      globalThis.__issue16Copied = text
    }
  })

  await page.waitForSelector('.app-shell')
  await page.locator('.rail-btn').filter({ hasText: 'APIs' }).click()
  await page.locator('.tab-add').click()
  await page.locator('.url-input input').waitFor()

  // 创建带设计字段说明（多期望 200/400）、模型引用、无说明接口
  const created = await page.evaluate(async (baseUrl) => {
    const projects = (await window.api.projects.list()).data
    const projectId = projects[0].project_id
    const t1 = (await window.api.targets.create(projectId, '0', 'api')).data
    await window.api.targets.save(projectId, {
      ...t1,
      name: 'Issue16-有说明接口',
      method: 'POST',
      url: `${baseUrl}/detections`,
      request: { ...t1.request, url: `${baseUrl}/detections`, method: 'POST' },
      response: {
        ...(t1.response ?? {}),
        example: [
          {
            example_id: 'ex-issue16-1',
            raw: JSON.stringify({
              code: 0,
              message: 'success',
              data: { list: [{ algorithm_id: 'pest', species_name: '蚜虫' }] }
            }),
            expect: {
              name: '成功',
              code: 200,
              content_type: 'application/json',
              is_default: 1,
              schema: {
                type: 'object',
                properties: {
                  message: { type: 'string', description: '响应提示信息' }
                }
              }
            },
            field_docs: [
              { pointer: '/code', type: 'integer', description: '业务状态码，0 表示成功' },
              { pointer: '/data/list/*/species_name', type: 'string', description: '识别到的病虫害名称' },
              { pointer: '/data/list/*/algorithm_id', type: 'string', description: '   ' },
              { pointer: '/data/list/*/severity', type: 'string', description: '严重程度等级' }
            ]
          },
          {
            example_id: 'ex-issue16-400',
            raw: JSON.stringify({ code: 4001, err_detail: '参数错误' }),
            expect: {
              name: '参数错误',
              code: 400,
              content_type: 'application/json',
              is_default: 0
            },
            field_docs: [
              { pointer: '/code', type: 'integer', description: '错误码' },
              { pointer: '/err_detail', type: 'string', description: '参数错误详情' }
            ]
          }
        ]
      }
    })
    const createdModel = (await window.api.models.create(projectId, '0', 'model')).data
    await window.api.models.save(projectId, {
      ...createdModel,
      name: 'Issue16DetectionModel',
      data: {
        ...(createdModel.data ?? { description: '' }),
        schema: {
          type: 'object',
          properties: {
            code: { type: 'integer', description: '来自数据模型的状态码' },
            message: { type: 'string', description: '来自数据模型的提示' }
          }
        }
      }
    })
    const modelId = createdModel.model_id
    const tModel = (await window.api.targets.create(projectId, '0', 'api')).data
    await window.api.targets.save(projectId, {
      ...tModel,
      name: 'Issue16-模型引用接口',
      method: 'POST',
      url: `${baseUrl}/detections`,
      request: { ...tModel.request, url: `${baseUrl}/detections`, method: 'POST' },
      response: {
        ...(tModel.response ?? {}),
        example: [
          {
            example_id: 'ex-issue16-model',
            raw: '',
            expect: {
              name: '模型成功',
              code: 200,
              content_type: 'application/json',
              is_default: 1,
              model_id: modelId
            },
            field_docs: []
          }
        ]
      }
    })
    const t2 = (await window.api.targets.create(projectId, '0', 'api')).data
    await window.api.targets.save(projectId, {
      ...t2,
      name: 'Issue16-无说明接口',
      method: 'GET',
      url: `${baseUrl}/detections`,
      request: { ...t2.request, url: `${baseUrl}/detections`, method: 'GET' },
      response: {
        ...(t2.response ?? {}),
        example: [
          {
            example_id: 'ex-issue16-2',
            raw: '{"code":0}',
            expect: { name: '成功', code: 200, content_type: 'application/json', is_default: 1 },
            field_docs: [{ pointer: '/code', type: 'integer', description: '' }]
          }
        ]
      }
    })
    return {
      withDocsId: t1.target_id,
      modelTargetId: tModel.target_id,
      withoutDocsId: t2.target_id
    }
  }, base)

  assert(created.withDocsId && created.withoutDocsId, 'created test apis')

  // 刷新树并打开有设计说明的接口，切到调试页
  await page.getByRole('button', { name: '刷新接口树', exact: true }).click()
  await page.locator('.tree-search input').fill('Issue16-有说明接口')
  await page.locator('.ant-tree-treenode').filter({ hasText: 'Issue16-有说明接口' }).first().click()
  await page.locator('.mode-row .segmented').getByText('调试', { exact: true }).click()
  await send()

  // 1. 验证三列注解表格存在且有语法高亮
  const annotTable = page.locator('.debug-response-code table.debug-annot')
  await annotTable.waitFor({ timeout: 5000 })
  const rows = await annotTable.locator('tbody tr').evaluateAll((trs) =>
    trs.map((tr) => ({
      ln: tr.querySelector('.debug-annot-ln')?.textContent ?? '',
      json: tr.querySelector('.debug-annot-json')?.textContent ?? '',
      desc: tr.querySelector('.debug-annot-desc')?.textContent ?? ''
    }))
  )
  assert(rows.length > 10, `expected >10 JSON rows, got ${rows.length}`)
  assert.equal(rows[0].ln, '1')
  assert.equal(rows.at(-1).ln, String(rows.length))
  assert((await annotTable.locator('.json-code-key').count()) > 0, 'JSON key highlight preserved')
  assert((await annotTable.locator('.json-code-string').count()) > 0, 'JSON string highlight preserved')
  assert((await annotTable.locator('.json-code-number').count()) > 0, 'JSON number highlight preserved')

  // 2. 验证已维护字段展示说明（含 field_docs 与 schema 合并）、数组多元素复用 *、未维护与空白说明留空、闭合行留空
  const codeRow = rows.find((r) => r.json.includes('"code":'))
  assert.equal(codeRow?.desc, '业务状态码，0 表示成功')

  const msgRow = rows.find((r) => r.json.includes('"message":'))
  assert.equal(msgRow?.desc, '响应提示信息', 'schema description merged into field docs')

  const speciesRows = rows.filter((r) => r.json.includes('"species_name":'))
  assert.equal(speciesRows.length, 2, 'two array elements with species_name')
  assert.equal(speciesRows[0].desc, '识别到的病虫害名称')
  assert.equal(speciesRows[1].desc, '识别到的病虫害名称', 'array elements reuse wildcard * description')

  const algoRows = rows.filter((r) => r.json.includes('"algorithm_id":'))
  assert.equal(algoRows.length, 2)
  assert.equal(algoRows[0].desc, '', 'whitespace-only description must render empty')
  assert.equal(algoRows[1].desc, '', 'whitespace-only description must render empty')

  const photoRows = rows.filter((r) => r.json.includes('"photo_no":'))
  assert.equal(photoRows.length, 2)
  assert.equal(photoRows[0].desc, '', 'undocumented field must remain empty without guessing')

  const closingRows = rows.filter((r) => ['}', '},', ']', '],'].includes(r.json.trim()))
  assert(closingRows.length > 0)
  for (const closing of closingRows) {
    assert.equal(closing.desc, '', `closing line ${closing.json} must have empty desc`)
  }

  // 3. 验证说明列与 JSON 列均支持跨行真实拖选并在 mouseup 后保持列隔离不混入另一列
  const codeDescBox = await annotTable.locator('tbody tr').nth(1).locator('.debug-annot-desc').boundingBox()
  const msgDescBox = await annotTable.locator('tbody tr').nth(2).locator('.debug-annot-desc').boundingBox()
  assert(codeDescBox && msgDescBox, 'description cells have bounding boxes')
  await page.mouse.move(codeDescBox.x + 8, codeDescBox.y + codeDescBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(msgDescBox.x + 120, msgDescBox.y + msgDescBox.height / 2, { steps: 6 })
  await page.mouse.up()
  const multiDescSelected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  assert(multiDescSelected.includes('业务状态码'), `expected code desc in selection: ${multiDescSelected}`)
  assert(multiDescSelected.includes('响应提示信息'), `expected msg desc in selection: ${multiDescSelected}`)
  assert(!multiDescSelected.includes('"message"'), `description selection must not include JSON column: ${multiDescSelected}`)

  const codeJsonBox = await annotTable.locator('tbody tr').nth(1).locator('.debug-annot-json').boundingBox()
  const msgJsonBox = await annotTable.locator('tbody tr').nth(2).locator('.debug-annot-json').boundingBox()
  assert(codeJsonBox && msgJsonBox, 'json cells have bounding boxes')
  await page.mouse.move(codeJsonBox.x + 8, codeJsonBox.y + codeJsonBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(msgJsonBox.x + 140, msgJsonBox.y + msgJsonBox.height / 2, { steps: 6 })
  await page.mouse.up()
  const multiJsonSelected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  assert(multiJsonSelected.includes('"code"'), `expected code json in selection: ${multiJsonSelected}`)
  assert(multiJsonSelected.includes('"message"'), `expected message json in selection: ${multiJsonSelected}`)
  assert(!multiJsonSelected.includes('业务状态码'), `json selection must not include description column: ${multiJsonSelected}`)
  await page.evaluate(() => window.getSelection()?.removeAllRanges())

  // 3b. 切到「响应示例」点选 400 期望后再切回「实时响应」，200 实时响应仍按状态码匹配 200 说明
  await page.locator('.resp-tabs').getByRole('tab', { name: '响应示例', exact: true }).click()
  await page.locator('.resp-expect-tabs button').filter({ hasText: '参数错误' }).click()
  await page.locator('.resp-tabs').getByRole('tab', { name: '实时响应', exact: true }).click()
  const afterSwitchDesc = await annotTable.locator('tbody tr').nth(1).locator('.debug-annot-desc').innerText()
  assert.equal(afterSwitchDesc, '业务状态码，0 表示成功', 'switching example tab must not clobber 200 live response docs')

  // 4. 验证搜索与换行兼容
  await page.getByRole('button', { name: '搜索响应', exact: true }).click()
  await page.getByRole('textbox', { name: '搜索响应内容', exact: true }).fill('蚜虫')
  assert.equal(await page.locator('.debug-response-code mark').count(), 1)
  await page.getByRole('button', { name: '关闭搜索', exact: true }).click()
  await page.getByRole('button', { name: '换行展示', exact: true }).click()
  assert((await page.locator('.debug-response-code').getAttribute('class')).includes('wrap'))

  // 5. 验证原生视图不展示注解表
  await page.getByRole('button', { name: '原生', exact: true }).click()
  assert.equal(await page.locator('table.debug-annot').count(), 0)
  await page.getByRole('button', { name: '美化', exact: true }).click()
  assert.equal(await page.locator('table.debug-annot').count(), 1)

  // 6. 验证非 JSON 降级为现有展示
  const urlInput = page.locator('.url-input input')
  await urlInput.fill(`${base}/plain`)
  await send()
  assert.equal(await page.locator('table.debug-annot').count(), 0, 'non-JSON must not render annotated table')
  assert((await page.locator('.debug-response-code').innerText()).includes('plain text response'))

  // 6b. 验证大于 200KB 且以 `[` 开头的非 JSON 日志不误报「纯 JSON」降级提示
  await urlInput.fill(`${base}/large-plain-log`)
  await send()
  assert.equal(await page.locator('table.debug-annot').count(), 0)
  assert.equal(await page.locator('.debug-response-notice').count(), 0, 'large non-JSON text must not show JSON fallback notice')

  // 6c. 验证返回 400 JSON 时自动匹配 400 期望说明
  await urlInput.fill(`${base}/error-400`)
  await send()
  await annotTable.waitFor({ timeout: 5000 })
  assert((await annotTable.innerText()).includes('参数错误详情'), '400 response should match 400 expectation field docs')

  // 7. 验证 JSON 解析失败降级为现有展示
  await urlInput.fill(`${base}/broken-json`)
  await send()
  assert.equal(await page.locator('table.debug-annot').count(), 0, 'invalid JSON must not render annotated table')
  assert((await page.locator('.debug-response-code').innerText()).includes('"broken":'))

  // 8. 验证大响应（> 2000 行）自动降级为纯 JSON 并提示，不卡顿
  await urlInput.fill(`${base}/large`)
  await send()
  assert.equal(await page.locator('table.debug-annot').count(), 0, 'large JSON must degrade to plain view')
  assert((await page.locator('.debug-response-notice').innerText()).includes('纯 JSON'))

  // 8b. 验证引用数据模型（expect.model_id）且未存本地 field_docs 的接口在调试模式下实时解析模型字段说明
  await page.locator('.tree-search input').fill('Issue16-模型引用接口')
  await page.locator('.ant-tree-treenode').filter({ hasText: 'Issue16-模型引用接口' }).first().click()
  await page.locator('.mode-row .segmented').getByText('调试', { exact: true }).click()
  await send()
  await annotTable.waitFor({ timeout: 5000 })
  const modelText = await annotTable.innerText()
  assert(modelText.includes('来自数据模型的状态码'), 'model-referenced example must display live model field docs in debug')
  assert(modelText.includes('来自数据模型的提示'), 'model-referenced example must display all model field docs')

  // 9. 验证无设计说明的接口保持现有展示
  await page.locator('.tree-search input').fill('Issue16-无说明接口')
  await page.locator('.ant-tree-treenode').filter({ hasText: 'Issue16-无说明接口' }).first().click()
  await page.locator('.mode-row .segmented').getByText('调试', { exact: true }).click()
  await send()
  assert.equal(await page.locator('table.debug-annot').count(), 0, 'no field docs must keep plain JSON view')
  assert((await page.locator('.debug-response-code .json-code-key').count()) > 0)

  assert.deepEqual(errors, [], 'no renderer page errors')
  console.log('PASS Issue #16 调试实时响应 JSON 设计字段说明列全场景验证')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
        .catch(() => {})
      await app.close()
    }
    if (server) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
    fs.rmSync(userData, { recursive: true, force: true })
  })
