/**
 * 分享页单接口复制脚本（同源静态资源）。
 * 复制文本由服务端导出端点生成；局域网 HTTP 属于非安全上下文，
 * navigator.clipboard 不可用时回退到 textarea + execCommand。
 */
export const SHARE_SCRIPT = `(function () {
  'use strict'
  var toast = null
  var toastTimer = 0

  function showToast(text, failed) {
    if (!toast) {
      toast = document.createElement('div')
      toast.className = 'copy-toast'
      toast.setAttribute('role', 'status')
      toast.setAttribute('aria-live', 'polite')
      document.body.appendChild(toast)
    }
    toast.textContent = text
    toast.classList.toggle('error', Boolean(failed))
    toast.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { toast.classList.remove('show') }, 1800)
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, area.value.length)
    var ok = false
    try { ok = document.execCommand('copy') } catch (error) { ok = false }
    document.body.removeChild(area)
    if (!ok) throw new Error('copy failed')
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(function () {
        legacyCopy(text)
      })
    }
    try {
      legacyCopy(text)
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(error)
    }
  }

  function handle(button) {
    if (button.dataset.copying === '1') return
    var endpoint = button.dataset.copyEndpoint
    if (!endpoint) return
    button.dataset.copying = '1'
    button.disabled = true
    fetch(endpoint, {
      credentials: 'same-origin',
      headers: { Accept: 'text/plain, application/json' }
    })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.text()
      })
      .then(function (text) {
        return copyText(text)
      })
      .then(function () {
        showToast(button.dataset.copyLabel || '已复制', false)
      })
      .catch(function () {
        showToast('复制失败，请重试', true)
      })
      .then(function () {
        delete button.dataset.copying
        button.disabled = false
      })
  }

  document.addEventListener('click', function (event) {
    var target = event.target
    if (!target || !target.closest) return
    var button = target.closest('[data-copy-endpoint]')
    if (!button) return
    event.preventDefault()
    handle(button)
  })

  // 侧栏导航搜索：按接口名称与路径做忽略大小写的子串过滤。
  function escapeNavText(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function highlightNavText(text, needle) {
    if (!needle) return escapeNavText(text)
    var lower = text.toLowerCase()
    var out = ''
    var from = 0
    var at = lower.indexOf(needle, from)
    while (at >= 0) {
      out += escapeNavText(text.slice(from, at))
      out += '<mark>' + escapeNavText(text.slice(at, at + needle.length)) + '</mark>'
      from = at + needle.length
      at = lower.indexOf(needle, from)
    }
    return out + escapeNavText(text.slice(from))
  }

  function setupNavSearch() {
    var input = document.getElementById('nav-search-input')
    var nav = document.querySelector('.doc-nav')
    var empty = document.getElementById('nav-search-empty')
    if (!input || !nav) return
    var apis = Array.prototype.slice.call(nav.querySelectorAll('.nav-api'))
    var folders = Array.prototype.slice.call(nav.querySelectorAll('.nav-folder'))
    var term = ''
    var savedOpen = null

    function apply() {
      var needle = term.trim().toLowerCase()
      var searching = needle.length > 0
      nav.classList.toggle('nav-searching', searching)
      if (searching && !savedOpen) {
        savedOpen = folders.map(function (folder) {
          return folder.open
        })
      } else if (!searching && savedOpen) {
        folders.forEach(function (folder, index) {
          folder.open = savedOpen[index]
        })
        savedOpen = null
      }
      var visible = 0
      apis.forEach(function (item) {
        var name = item.getAttribute('data-name') || ''
        var path = item.getAttribute('data-path') || ''
        var nameHit = name.toLowerCase().indexOf(needle) >= 0
        var pathHit = path.toLowerCase().indexOf(needle) >= 0
        var hit = !searching || nameHit || pathHit
        item.style.display = hit ? '' : 'none'
        var nameEl = item.querySelector('.nav-api-name')
        var pathEl = item.querySelector('.nav-api-path')
        if (nameEl) nameEl.innerHTML = highlightNavText(name, needle)
        if (pathEl) pathEl.innerHTML = highlightNavText(path, needle)
        if (hit) visible++
      })
      folders.forEach(function (folder) {
        var children = folder.querySelectorAll('.nav-api')
        var any = false
        for (var i = 0; i < children.length; i++) {
          if (children[i].style.display !== 'none') {
            any = true
            break
          }
        }
        var show = !searching || any
        folder.style.display = show ? '' : 'none'
        if (searching && any) folder.open = true
      })
      if (empty) empty.hidden = !(searching && visible === 0)
    }

    var key = 'kindra:navSearch:' + (location.pathname.split('/')[2] || '')
    function save(value) {
      try {
        if (value) sessionStorage.setItem(key, value)
        else sessionStorage.removeItem(key)
      } catch (error) {
        /* 隐私模式等场景忽略 */
      }
    }

    try {
      var saved = sessionStorage.getItem(key)
      if (saved) {
        input.value = saved
        term = saved
      }
    } catch (error) {
      /* ignore */
    }

    input.addEventListener('input', function () {
      term = input.value
      save(term)
      apply()
    })
    input.addEventListener('search', function () {
      term = input.value
      save(term)
      apply()
    })
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        input.value = ''
        term = ''
        save('')
        apply()
        event.preventDefault()
      }
    })
    apply()
  }

  // 响应示例注解表：点击行高亮左右两栏，并在拖选时隔离另一列，避免复制混入。
  function setupAnnotRows() {
    const tables = document.querySelectorAll('table.annot')
    if (!tables.length) return

    function clearActive() {
      const rows = document.querySelectorAll('.annot tr.annot-active')
      for (let i = 0; i < rows.length; i++) rows[i].classList.remove('annot-active')
    }

    function releaseIsolation() {
      const active = document.querySelectorAll('.annot.select-json, .annot.select-desc')
      for (let i = 0; i < active.length; i++) {
        active[i].classList.remove('select-json')
        active[i].classList.remove('select-desc')
      }
    }

    Array.prototype.forEach.call(tables, function (table) {
      table.addEventListener('click', function (event) {
        const target = event.target
        if (!target || !target.closest) return
        const cell = target.closest('td')
        if (!cell || !table.contains(cell)) return
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed) return
        const row = cell.parentElement
        if (!row || row.tagName !== 'TR') return
        const wasActive = row.classList.contains('annot-active')
        clearActive()
        if (!wasActive) row.classList.add('annot-active')
      })
    })

    document.addEventListener('mousedown', function (event) {
      const target = event.target
      if (!target || !target.closest) return
      const cell = target.closest('.annot td')
      if (!cell) return
      const table = cell.closest('table.annot')
      if (!table) return
      table.classList.remove('select-json')
      table.classList.remove('select-desc')
      table.classList.add(cell.classList.contains('annot-desc') ? 'select-desc' : 'select-json')
    })
    document.addEventListener('mouseup', releaseIsolation)
    document.addEventListener('mouseleave', releaseIsolation)
    window.addEventListener('blur', releaseIsolation)
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') clearActive()
    })
  }

  setupAnnotRows()
  setupNavSearch()
})()`
