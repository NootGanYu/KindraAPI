/**
 * Issue #17 验收：接口树多选拖动与插入目标提示。
 * 需要先 `npm run build`。使用 Playwright 驱动 Electron，HTML5 拖拽通过合成
 * DragEvent 走真实 rc-tree 回调（保留 clientX/clientY 与 DataTransfer）。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron } = require('playwright-core')

// macOS 上 Control 单击会触发上下文菜单。
const toggleModifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kindra-tree-drag-'))
const shotDir = process.env.KINDRA_SHOT_DIR || path.join(__dirname, '.ui-artifacts', 'tree-multiselect-drag')
let app = null
let page = null
let pid = null

function log(message) {
  process.stdout.write(`${message}\n`)
}

async function shot(name) {
  fs.mkdirSync(shotDir, { recursive: true })
  await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false })
  log(`SHOT ${path.join(shotDir, `${name}.png`)}`)
}

function row(name) {
  return page.locator('.tree-node').filter({ hasText: name }).first()
}

function treeRow(name) {
  return page
    .locator('.ant-tree-treenode')
    .filter({ has: page.locator('.tree-node-name', { hasText: name }) })
    .first()
}

async function selectedNames() {
  return page
    .locator('.ant-tree-node-content-wrapper.ant-tree-node-selected .tree-node-name')
    .allTextContents()
}

async function seed() {
  return page.evaluate(async () => {
    const unwrap = (result) => {
      if (!result || result.ok !== true) {
        throw new Error('IPC 调用失败: ' + (result && result.error ? result.error : JSON.stringify(result)))
      }
      return result.data
    }
    const project = unwrap(await window.api.projects.ensureDefault())
    const projectId = project.project_id
    const create = async (parentId, type, name) => {
      const target = unwrap(await window.api.targets.create(projectId, parentId, type))
      target.name = name
      if (type === 'api') target.url = `https://example.invalid/${encodeURIComponent(name)}`
      unwrap(await window.api.targets.save(projectId, target))
      return target.target_id
    }
    const targetFolder = await create('0', 'folder', '目标目录')
    const sourceFolder = await create('0', 'folder', '源目录')
    const emptyFolder = await create('0', 'folder', '空目录')
    const rootA = await create('0', 'api', '根接口 A')
    const rootB = await create('0', 'api', '根接口 B')
    const targetApi = await create(targetFolder, 'api', '目标接口 1')
    const sourceApi1 = await create(sourceFolder, 'api', '源接口 1')
    const sourceApi2 = await create(sourceFolder, 'api', '源接口 2')
    const sourceSub = await create(sourceFolder, 'folder', '源子目录')
    const deepApi = await create(sourceSub, 'api', '深层接口')
    unwrap(await window.api.targets.reorder(projectId, '0', [targetFolder, sourceFolder, rootA, rootB, emptyFolder]))
    unwrap(await window.api.targets.reorder(projectId, targetFolder, [targetApi]))
    unwrap(await window.api.targets.reorder(projectId, sourceFolder, [sourceApi1, sourceApi2, sourceSub]))
    unwrap(await window.api.targets.reorder(projectId, sourceSub, [deepApi]))
    return {
      projectId,
      ids: {
        targetFolder,
        sourceFolder,
        emptyFolder,
        rootA,
        rootB,
        targetApi,
        sourceApi1,
        sourceApi2,
        sourceSub,
        deepApi
      }
    }
  })
}

async function treeTargets() {
  return page.evaluate(async (projectId) => {
    const unwrap = (result) => {
      if (!result || result.ok !== true) {
        throw new Error('IPC 调用失败: ' + (result && result.error ? result.error : JSON.stringify(result)))
      }
      return result.data
    }
    return unwrap(await window.api.targets.list(projectId))
  }, pid)
}

function idsInOrder(targets, parentId) {
  return targets
    .filter((target) => target.parent_id === parentId)
    .sort((a, b) => a.sort - b.sort)
    .map((target) => target.name)
}

async function waitForOrder(parentId, expected, timeout = 5000) {
  const deadline = Date.now() + timeout
  let actual = []
  while (Date.now() < deadline) {
    actual = idsInOrder(await treeTargets(), parentId)
    if (actual.length === expected.length && actual.every((name, index) => name === expected[index])) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.deepEqual(actual, expected, '落位顺序未在超时内达到预期')
}

async function waitForRow(name, present = true) {
  await page.waitForFunction(
    ({ name, present }) => {
      const exists = [...document.querySelectorAll('.tree-node-name')].some(
        (element) => element.textContent === name
      )
      return exists === present
    },
    { name, present }
  )
}

async function waitForDragEnd() {
  await page.waitForFunction(
    () => !document.querySelector('.tree-panel')?.classList.contains('is-dragging'),
    null,
    { timeout: 3000 }
  )
}

async function setFilter(label) {
  await page.locator('.tree-search-filter').click()
  await page.locator('.ant-dropdown:visible').getByText(label, { exact: true }).click()
  await page.waitForFunction(
    (label) => (document.querySelector('.tree-search-filter')?.textContent ?? '').includes(label),
    label
  )
}

async function toggleFolder(name, expand) {
  await treeRow(name).locator('.ant-tree-switcher').click()
  await waitForRow('目标接口 1', expand)
}

async function dispatchDrag(type, name, ratio = 0.5, relatedTarget = null) {
  await page.evaluate(
    ({ type, name, ratio, relatedTarget }) => {
      const find = (text) =>
        [...document.querySelectorAll('.tree-node')].find(
          (element) => element.querySelector('.tree-node-name')?.textContent === text
        )
      const element = find(name)
      if (!element) throw new Error(`未找到树节点: ${name}`)
      if (!window.__treeDragDT) window.__treeDragDT = new DataTransfer()
      const rect = element.getBoundingClientRect()
      element.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: window.__treeDragDT,
          relatedTarget: relatedTarget ? document.querySelector(relatedTarget) : null,
          clientX: 320,
          clientY: rect.top + rect.height * ratio
        })
      )
    },
    { type, name, ratio, relatedTarget }
  )
}

async function dragOver(name, ratio) {
  await dispatchDrag('dragenter', name, ratio)
  await dragMove(name, ratio)
}

async function dragMove(name, ratio) {
  await dispatchDrag('dragover', name, ratio)
  // 合成事件返回时 React 可能还未提交新落点，等下一次绘制再检查提示或释放拖动。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function dragDrop(name, ratio, sourceName) {
  await dispatchDrag('drop', name, ratio)
  // 真实 HTML5 拖拽在 drop 后会在源节点触发 dragend，用于清除 rc-tree 的拖动高亮。
  if (sourceName) await dispatchDrag('dragend', sourceName, 0.5)
  await page.evaluate(() => {
    window.__treeDragDT = null
  })
}

async function dragCancel(sourceName) {
  await dispatchDrag('dragend', sourceName, 0.5)
  await page.evaluate(() => {
    window.__treeDragDT = null
  })
}

async function main() {
  app = await _electron.launch({
    args: [path.resolve(__dirname, '../out/main/index.js')],
    env: {
      ...process.env,
      KINDRAAPI_USER_DATA: userData,
      KINDRAAPI_DISABLE_SINGLE_INSTANCE: '1'
    }
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => log(`[pageerror] ${error.message}`))
  await page.waitForSelector('.app-shell', { timeout: 20000 })

  const seeded = await seed()
  pid = seeded.projectId
  await page.locator('button[aria-label="刷新接口树"]').click()
  await row('目标目录').waitFor({ timeout: 10000 })
  await row('深层接口').waitFor({ timeout: 10000 })
  await row('空目录').waitFor({ timeout: 10000 })

  log('STEP 普通单击打开接口')
  await row('根接口 A').click()
  assert.equal(await page.locator('.filetab.active .tab-name').textContent(), '根接口 A')
  assert.deepEqual(await selectedNames(), ['根接口 A'])

  log('STEP 多选键单击增减选中')
  await row('根接口 B').click({ modifiers: [toggleModifier] })
  assert.deepEqual((await selectedNames()).sort(), ['根接口 A', '根接口 B'].sort())
  await row('根接口 B').click({ modifiers: [toggleModifier] })
  assert.deepEqual(await selectedNames(), ['根接口 A'], '多选键再次单击应取消选中')
  await row('根接口 B').click({ modifiers: [toggleModifier] })
  assert.equal(
    await page.locator('.filetab.active .tab-name').textContent(),
    '根接口 A',
    '多选键单击不应切换当前打开的接口'
  )
  await shot('01-ctrl-multi-select')

  log('STEP Shift 单击按可见顺序连选')
  await row('源接口 2').click({ modifiers: ['Shift'] })
  assert.deepEqual(
    (await selectedNames()).sort(),
    ['源接口 2', '源子目录', '深层接口', '根接口 A', '根接口 B'].sort(),
    'Shift 应基于锚点按可见顺序连选（含文件夹与深层节点）'
  )
  await shot('02-shift-range-select')

  log('STEP 非法目标不显示可放置提示')
  await dispatchDrag('dragstart', '源目录', 0.5)
  await dragOver('源子目录', 0.75)
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 0, '拖入自身后代不应显示移入提示')
  assert.equal(await page.locator('.tree-drop-line').count(), 0, '拖入自身后代不应残留插入线')
  assert.equal(
    await page.locator('.tree-panel .ant-tree-drop-indicator:visible').count(),
    0,
    'antd 默认指示器不应出现'
  )
  await dragDrop('源子目录', 0.75, '源目录')
  await waitForDragEnd()
  let targets = await treeTargets()
  assert.equal(
    targets.find((target) => target.name === '源目录').parent_id,
    '0',
    '拖入自身后代应被拒绝'
  )
  await shot('03-invalid-drop')

  log('STEP 拖动选中组时整组移动并在文件夹上提示移入')
  await dispatchDrag('dragstart', '源接口 2', 0.5)
  await dragOver('源接口 2', 0.75)
  assert.equal(await page.locator('.tree-drop-line').count(), 0, '多选组拖起节点自身不应显示插入线')
  await dragOver('目标目录', 0.75)
  const insideHint = page.locator('.tree-node.is-drop-inside')
  assert.equal(await insideHint.count(), 1, '拖入文件夹应出现移入高亮')
  assert.equal(await insideHint.first().locator('.tree-drop-into-tag').textContent(), '移入')
  assert.equal(await page.locator('.tree-drag-badge').textContent(), '拖动 5 项')
  assert.equal(
    await page.locator('.tree-panel .ant-tree-drop-indicator:visible').count(),
    0,
    'antd 默认指示器不应与移入提示混淆'
  )
  await shot('04-drop-into-folder-hint')

  log('STEP 移出树内空白区后清空提示')
  await dispatchDrag('dragleave', '目标目录', 0.75, '.tree-scroll')
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 0, '离开节点进入空白区应清空提示')
  assert.equal(await page.locator('.tree-drop-line').count(), 0, '离开节点进入空白区应清空插入线')

  log('STEP 节点之间显示插入线')
  await dragOver('目标接口 1', 0.75)
  const lineHint = page.locator('.tree-node.is-drop-after .tree-drop-line')
  assert.equal(await lineHint.count(), 1, '同级插入应出现水平插入线')
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-node-name').textContent(),
    '目标接口 1',
    '插入线应落在悬停节点的下边界'
  )
  assert.equal(
    await page.locator('.tree-panel .ant-tree-drop-indicator:visible').count(),
    0,
    'antd 默认指示器不应与自定义插入线重叠'
  )
  await shot('05-insert-line-hint')

  log('STEP 无提示时不落位（防 rc-tree 陈旧落点）')
  await dragCancel('源接口 2')
  await dispatchDrag('dragstart', '根接口 A', 0.5)
  await dragOver('源子目录', 0.1)
  assert.equal(await page.locator('.tree-drop-line').count(), 1, '前向边界应显示插入线')
  await dragMove('源子目录', 0.75)
  assert.equal(await page.locator('.tree-drop-line').count(), 0, '同一行切到非法落点应清空插入线')
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 0, '不应残留移入提示')
  await dragDrop('源子目录', 0.75, '根接口 A')
  await waitForDragEnd()
  targets = await treeTargets()
  assert.equal(
    targets.find((target) => target.target_id === seeded.ids.sourceSub).parent_id,
    seeded.ids.sourceFolder,
    '无自定义提示时不得沿用 rc-tree 陈旧落点'
  )
  await shot('06-stale-drop-guard')

  log('STEP 批量落位并保持选中（后代随祖先移动，不拍平）')
  await dispatchDrag('dragstart', '源接口 2', 0.5)
  await dragOver('目标目录', 0.75)
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 1, '落库前应显示移入提示')
  await dragDrop('目标目录', 0.75, '源接口 2')
  await waitForOrder(seeded.ids.targetFolder, [
    '目标接口 1',
    '源接口 2',
    '源子目录',
    '根接口 A',
    '根接口 B'
  ])
  targets = await treeTargets()
  assert.equal(
    targets.find((target) => target.target_id === seeded.ids.sourceSub).parent_id,
    seeded.ids.targetFolder,
    '被选中的子目录应挂入目标目录'
  )
  assert.equal(
    targets.find((target) => target.target_id === seeded.ids.deepApi).parent_id,
    seeded.ids.sourceSub,
    '选中祖先的后代应保持原层级，不应被拍平'
  )
  assert.deepEqual(
    (await selectedNames()).sort(),
    ['源接口 2', '源子目录', '深层接口', '根接口 A', '根接口 B'].sort(),
    '批量移动后应保持选中'
  )
  await shot('07-after-batch-move')

  log('STEP 拖动未选中项只移动该项，并显示前向插入线')
  await dispatchDrag('dragstart', '源接口 1', 0.5)
  await dragOver('根接口 B', 0.1)
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-drop-line').count(),
    1,
    '位于边界上方的落点也应显示插入线'
  )
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-node-name').textContent(),
    '根接口 A',
    '前向插入线应落在上一可见节点的下边界'
  )
  await shot('08-before-gap-hint')
  await dragDrop('根接口 B', 0.1, '源接口 1')
  await waitForOrder(seeded.ids.targetFolder, [
    '目标接口 1',
    '源接口 2',
    '源子目录',
    '根接口 A',
    '源接口 1',
    '根接口 B'
  ])
  assert.equal((await selectedNames()).length, 5, '单项移动后原选中集合应保留')
  await shot('09-after-single-move')

  log('STEP 空文件夹与首位落位')
  await row('根接口 B').click()
  assert.deepEqual(await selectedNames(), ['根接口 B'])
  await dispatchDrag('dragstart', '根接口 B', 0.5)
  await dragOver('空目录', 0.75)
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-drop-line').count(),
    1,
    '空文件夹应按间隙插入显示插入线'
  )
  await dragDrop('空目录', 0.75, '根接口 B')
  await waitForOrder('0', ['目标目录', '源目录', '空目录', '根接口 B'])
  await shot('10-empty-folder-drop')

  await dispatchDrag('dragstart', '根接口 B', 0.5)
  await dragOver('目标目录', 0.1)
  assert.equal(
    await page.locator('.tree-node.is-drop-before .tree-drop-line').count(),
    1,
    '拖到首位节点上方应显示前向插入线'
  )
  assert.equal(
    await page.locator('.tree-node.is-drop-before .tree-node-name').textContent(),
    '目标目录',
    '前向插入线应落在首位节点的上边界'
  )
  await shot('11-before-first-hint')
  await dragDrop('目标目录', 0.1, '根接口 B')
  await waitForOrder('0', ['根接口 B', '目标目录', '源目录', '空目录'])
  assert.deepEqual(await selectedNames(), ['根接口 B'], '首位落位后应保持选中')
  await shot('12-after-first-move')

  log('STEP 折叠文件夹按间隙落位')
  await toggleFolder('目标目录', false)
  await dispatchDrag('dragstart', '根接口 B', 0.5)
  await dragOver('目标目录', 0.75)
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-drop-line').count(),
    1,
    '折叠文件夹应按间隙插入显示插入线'
  )
  assert.equal(
    await page.locator('.tree-node.is-drop-after .tree-node-name').textContent(),
    '目标目录',
    '折叠文件夹的间隙落点应落在其下边界'
  )
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 0, '折叠文件夹不应显示移入')
  await shot('13-collapsed-folder-hint')
  await dragDrop('目标目录', 0.75, '根接口 B')
  await waitForOrder('0', ['目标目录', '根接口 B', '源目录', '空目录'])
  await shot('14-after-collapsed-drop')

  log('STEP 降序排列下正确落位')
  await page.locator('.tree-all button.mini').nth(1).click()
  await page.waitForFunction(
    () => document.querySelector('.tree-node .tree-node-name')?.textContent === '空目录'
  )
  await dispatchDrag('dragstart', '根接口 B', 0.5)
  await dragOver('空目录', 0.1)
  assert.equal(
    await page.locator('.tree-node.is-drop-before .tree-drop-line').count(),
    1,
    '降序下首位上方应显示插入线'
  )
  assert.equal(
    await page.locator('.tree-node.is-drop-before .tree-node-name').textContent(),
    '空目录',
    '降序首位插入线应落在空目录上边界'
  )
  await shot('15-descending-hint')
  await dragDrop('空目录', 0.1, '根接口 B')
  await waitForOrder('0', ['目标目录', '源目录', '空目录', '根接口 B'])
  await page.waitForFunction(
    () => document.querySelector('.tree-node .tree-node-name')?.textContent === '根接口 B'
  )
  await shot('16-after-descending-drop')
  await page.locator('.tree-all button.mini').nth(1).click()
  await page.waitForFunction(
    () => document.querySelector('.tree-node .tree-node-name')?.textContent === '目标目录'
  )

  log('STEP 过滤隐藏的选中项不参与移动')
  await toggleFolder('目标目录', true)
  await row('目标接口 1').click()
  await row('空目录').click({ modifiers: [toggleModifier] })
  assert.deepEqual((await selectedNames()).sort(), ['目标接口 1', '空目录'].sort())
  await setFilter('仅目录')
  await waitForRow('目标接口 1', false)
  await shot('17-filter-hidden-before')
  await dispatchDrag('dragstart', '空目录', 0.5)
  await dragOver('目标目录', 0.1)
  await dragDrop('目标目录', 0.1, '空目录')
  await waitForOrder('0', ['空目录', '目标目录', '源目录', '根接口 B'])
  targets = await treeTargets()
  assert.equal(
    targets.find((target) => target.target_id === seeded.ids.targetApi).parent_id,
    seeded.ids.targetFolder,
    '过滤隐藏的选中接口不应被移动'
  )
  await shot('18-filter-hidden-after')
  await setFilter('全部')
  await waitForRow('目标接口 1', true)

  log('STEP 拖起节点自身不显示可放置提示')
  await dispatchDrag('dragstart', '根接口 B', 0.5)
  await dragOver('根接口 B', 0.75)
  assert.equal(await page.locator('.tree-drop-line').count(), 0, '自身间隙落点不应显示插入线')
  assert.equal(await page.locator('.tree-node.is-drop-inside').count(), 0, '自身不应显示移入提示')
  await dragCancel('根接口 B')

  log('STEP 搜索态仅单选且禁用拖动')
  await page.getByPlaceholder('关键字/URL').fill('接口')
  await waitForRow('空目录', false)
  const draggableCount = await page.locator('.ant-tree-treenode[draggable="true"]').count()
  assert.equal(draggableCount, 0, '搜索态不应允许拖动')
  await row('根接口 A').click()
  await row('根接口 B').click({ modifiers: [toggleModifier] })
  assert.equal((await selectedNames()).length, 1, '搜索态 多选键单击不应多选')
  await page.waitForFunction(
    () => document.querySelector('.filetab.active .tab-name')?.textContent === '根接口 B'
  )
  await shot('19-search-mode')

  await page.getByPlaceholder('关键字/URL').fill('   ')
  await waitForRow('空目录', true)
  assert.ok(
    (await page.locator('.ant-tree-treenode[draggable="true"]').count()) > 0,
    '纯空白关键字不应进入搜索态'
  )
  await page.getByPlaceholder('关键字/URL').fill('')

  log('STEP 双击目录和接口后，全选原名称，纯键盘重命名')
  for (const [oldName, nextName] of [['目标目录', 'Rename folder'], ['根接口 B', 'Rename API']]) {
    await row(oldName).locator('.tree-node-name').dblclick()
    await page.waitForFunction((name) => {
      const input = document.querySelector('.ant-modal input[placeholder="名称"]')
      return input && input === document.activeElement && input.value === name
        && input.selectionStart === 0 && input.selectionEnd === name.length
    }, oldName)
    await page.keyboard.type(nextName)
    await page.keyboard.press('Enter')
    await waitForRow(nextName, true)
    await waitForRow(oldName, false)
  }

  await page.getByRole('button', { name: '刷新项目', exact: true }).click()
  await page.getByText('项目已是最新', { exact: true }).waitFor()
  console.log('PASS 接口树多选拖动、键盘重命名与项目刷新反馈')
}

main()
  .catch(async (error) => {
    if (page) {
      try {
        await shot('failure')
        log((await page.locator('.tree-panel').innerText()).slice(0, 2000))
      } catch {
        // best effort
      }
    }
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    if (app) await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 500))
    try {
      fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      // Windows 下 Electron 退出后仍可能短暂占用目录，清理失败不影响结果。
    }
  })
