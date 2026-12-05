import assert from 'node:assert/strict'
import {
  createDefaultProjectSession,
  createEmptyUiSession,
  isRectVisibleOnWorkAreas,
  normalizeSessionMode,
  normalizeSessionRoute,
  normalizeUiProjectSession,
  normalizeUiSession,
  resolveRestoredActiveId,
  resolveWindowState
} from '../src/shared/uiSession'

function testNormalizeEmpty(): void {
  const session = normalizeUiSession(null)
  assert.deepEqual(session, createEmptyUiSession())
}

function testNormalizeProjectCapsAndDedupe(): void {
  const project = normalizeUiProjectSession({
    tabs: ['a', 'a', 'b', 'bad id', 123, 'c'],
    activeId: 'b',
    mode: '不存在',
    splitDir: 'horizontal',
    route: '/unknown',
    expanded: ['f1', 'f1', 'f2'],
    treeScrollTop: -5,
    tabUi: {
      a: { requestTab: 'Body', responseTab: '实时响应', viewMode: 'raw' },
      'bad id': { requestTab: 'Query' }
    }
  })
  assert.deepEqual(project.tabs, ['a', 'b', 'c'])
  assert.equal(project.activeId, 'b')
  assert.equal(project.mode, '调试')
  assert.equal(project.splitDir, 'horizontal')
  assert.equal(project.route, '/apis')
  assert.deepEqual(project.expanded, ['f1', 'f2'])
  assert.equal(project.treeScrollTop, 0)
  assert.deepEqual(Object.keys(project.tabUi), ['a'])
  assert.deepEqual(project.tabUi.a, {
    requestTab: 'Body',
    responseTab: '实时响应',
    viewMode: 'raw'
  })
}

function testNormalizeWindow(): void {
  const session = normalizeUiSession({
    lastProjectId: 'p1',
    window: { width: 1200.4, height: 800.6, x: 10, y: 20, maximized: true },
    projects: { p1: createDefaultProjectSession() }
  })
  assert.equal(session.lastProjectId, 'p1')
  assert.deepEqual(session.window, {
    width: 1200,
    height: 801,
    x: 10,
    y: 20,
    maximized: true
  })
  assert.deepEqual(Object.keys(session.projects), ['p1'])
}

function testRestoredActiveId(): void {
  const existing = new Set(['a', 'c', 'd'])
  // 原激活项仍存在。
  assert.equal(resolveRestoredActiveId(['a', 'b', 'c'], existing, 'c'), 'c')
  // 原激活项被删除，回退到前一个存活标签。
  assert.equal(resolveRestoredActiveId(['a', 'b', 'c', 'd'], existing, 'b'), 'a')
  // 前一个也不存在时继续向前，直到第一个。
  assert.equal(resolveRestoredActiveId(['b', 'c', 'd'], existing, 'b'), 'c')
  // 激活项不在原列表里，取第一个存活项。
  assert.equal(resolveRestoredActiveId(['a', 'b'], existing, 'zzz'), 'a')
  // 没有存活项。
  assert.equal(resolveRestoredActiveId(['x', 'y'], existing, 'y'), null)
  assert.equal(resolveRestoredActiveId([], existing, 'a'), null)
}

function testWindowVisibility(): void {
  const primary = { x: 0, y: 0, width: 1920, height: 1080 }
  assert.equal(
    isRectVisibleOnWorkAreas({ x: 100, y: 100, width: 800, height: 600 }, [primary]),
    true
  )
  assert.equal(
    isRectVisibleOnWorkAreas({ x: 3000, y: 3000, width: 800, height: 600 }, [primary]),
    false
  )
  // 只有边缘一小条可见不算可见。
  assert.equal(
    isRectVisibleOnWorkAreas({ x: 1900, y: 100, width: 800, height: 600 }, [primary]),
    false
  )
}

function testResolveWindowState(): void {
  const primary = { x: 0, y: 0, width: 1920, height: 1080 }
  const defaults = { width: 1180, height: 760, minWidth: 960, minHeight: 640 }

  const offscreen = resolveWindowState(
    { width: 1200, height: 800, x: 5000, y: 5000, maximized: false },
    [primary],
    defaults
  )
  // 越界时回退默认尺寸并居中。
  assert.equal(offscreen.width, 1180)
  assert.equal(offscreen.height, 760)
  assert.equal(offscreen.x, 370)
  assert.equal(offscreen.y, 160)
  assert.equal(offscreen.maximized, false)

  const visible = resolveWindowState(
    { width: 1200, height: 800, x: 200, y: 100, maximized: true },
    [primary],
    defaults
  )
  assert.equal(visible.x, 200)
  assert.equal(visible.y, 100)
  assert.equal(visible.maximized, true)

  const tooSmall = resolveWindowState(
    { width: 100, height: 100, x: 0, y: 0, maximized: false },
    [primary],
    defaults
  )
  assert.equal(tooSmall.width, 960)
  assert.equal(tooSmall.height, 640)
}

function testRouteAndModeValidation(): void {
  assert.equal(normalizeSessionRoute('/mqtt'), '/mqtt')
  assert.equal(normalizeSessionRoute('/nope'), '/apis')
  assert.equal(normalizeSessionRoute(42), '/apis')
  assert.equal(normalizeSessionMode('设计'), '设计')
  assert.equal(normalizeSessionMode('nope'), '调试')
}

testNormalizeEmpty()
testNormalizeProjectCapsAndDedupe()
testNormalizeWindow()
testRestoredActiveId()
testWindowVisibility()
testResolveWindowState()
testRouteAndModeValidation()
console.log('ui-session-smoke: all assertions passed')
