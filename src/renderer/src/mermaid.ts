import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import type { Mermaid, RenderResult } from 'mermaid'
import { MERMAID_CONFIG } from '@shared/mermaidConfig'

/**
 * 应用内 Mermaid 渲染。
 *
 * - 懒加载 mermaid，模块级只初始化一次；
 * - 逐块渲染 `pre.mermaid`，单块失败降级为源码 + 错误提示；
 * - `data-kindra-mermaid` 标记已处理节点，兼容 React StrictMode 双执行；
 * - 调用方通过 generation token 取消过期异步任务。
 */

let mermaidPromise: Promise<Mermaid> | null = null
let renderSequence = 0
// mermaid 的渲染共享全局状态；多个预览（如编辑器 + 文档弹窗）同时触发时串行执行。
let renderQueue: Promise<unknown> = Promise.resolve()

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(task, task)
  renderQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

/** 懒加载并初始化 mermaid；失败后允许下一次重试。 */
function loadMermaid(): Promise<Mermaid> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((module) => {
        const mermaid = module.default
        mermaid.initialize(MERMAID_CONFIG)
        return mermaid
      })
      .catch((error: unknown) => {
        mermaidPromise = null
        throw error
      })
  }
  return mermaidPromise
}

function nextId(): string {
  renderSequence += 1
  return `kindra-mermaid-${renderSequence}`
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/**
 * 清理 mermaid 渲染时可能残留在 document 上的临时节点。
 * 返回的 SVG 尚未插入，因此不会误删渲染结果。
 */
function cleanupTemporaryNodes(pre: HTMLPreElement, id: string): void {
  const doc = pre.ownerDocument
  if (!doc) return
  for (const candidate of [id, `d${id}`]) {
    const node = doc.getElementById(candidate)
    // 此时返回的 SVG 尚未插入文档，带这些 id 的节点只可能是 mermaid 的临时节点。
    if (!node || node === pre) continue
    node.remove()
  }
}

const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink'

/**
 * 禁用 SVG 内的导航：strict 模式已关闭 click，但节点里可能仍保留 href。
 * 只处理 <a>，保留子节点与布局，避免破坏 <use>/<image> 等非导航 href。
 */
function stripSvgNavigation(container: ParentNode): void {
  for (const anchor of Array.from(container.querySelectorAll('a'))) {
    anchor.removeAttribute('href')
    anchor.removeAttribute('xlink:href')
    anchor.removeAttributeNS(XLINK_NAMESPACE, 'href')
    anchor.removeAttribute('target')
  }
}

function renderSvg(pre: HTMLPreElement, result: RenderResult): void {
  const block = pre.ownerDocument.createElement('div')
  block.className = 'mermaid-block'
  block.setAttribute('data-kindra-mermaid', 'svg')
  block.innerHTML = result.svg
  if (typeof result.bindFunctions === 'function') {
    try {
      result.bindFunctions(block)
    } catch {
      // 交互绑定失败不影响静态图展示。
    }
  }
  stripSvgNavigation(block)
  pre.replaceWith(block)
}

function renderFallback(pre: HTMLPreElement, source: string, error: unknown): void {
  const doc = pre.ownerDocument
  const fallback = doc.createElement('div')
  fallback.className = 'mermaid-fallback'
  fallback.setAttribute('data-kindra-mermaid', 'error')

  const message = doc.createElement('div')
  message.className = 'mermaid-error'
  message.textContent = `渲染失败：${messageOf(error)}`
  fallback.appendChild(message)

  const codeBlock = doc.createElement('pre')
  const code = doc.createElement('code')
  code.textContent = source
  codeBlock.appendChild(code)
  fallback.appendChild(codeBlock)

  pre.replaceWith(fallback)
}

/**
 * 渲染 `root` 下所有尚未处理的 `pre.mermaid`。
 * 已带 `data-kindra-mermaid` 的节点会跳过；单块失败不影响其它块。
 */
export async function renderMermaidNodes(
  root: ParentNode,
  mermaid: Mermaid,
  isCancelled?: () => boolean
): Promise<void> {
  const nodes = Array.from(root.querySelectorAll<HTMLPreElement>('pre.mermaid'))
  for (const pre of nodes) {
    if (isCancelled?.()) return
    if (pre.hasAttribute('data-kindra-mermaid')) continue
    if (!pre.isConnected) continue

    const source = pre.textContent ?? ''
    const id = nextId()
    let result: RenderResult
    try {
      result = await enqueueRender(async () => {
        if (source.includes('@{')) {
          const diagram = (await mermaid.mermaidAPI.getDiagramFromText(source)) as {
            db?: { getVertices?: () => Map<string, { img?: unknown }> }
          }
          const vertices = diagram.db?.getVertices?.()
          if (vertices instanceof Map && Array.from(vertices.values()).some((v) => v.img)) {
            throw new Error('不支持 Mermaid 外部图像')
          }
        }
        return mermaid.render(id, source)
      })
    } catch (error) {
      cleanupTemporaryNodes(pre, id)
      if (isCancelled?.()) return
      renderFallback(pre, source, error)
      continue
    }
    cleanupTemporaryNodes(pre, id)
    if (isCancelled?.()) return
    renderSvg(pre, result)
  }
}

/**
 * React 接入：`active` 为 false 时不加载、不渲染。
 *
 * Antd Modal 的内容可能在本组件的 effect 执行之后才挂载到 portal，此时 ref 仍为
 * null；因此 ref 未就绪时监听 DOM 变化，等容器真正出现后再渲染。依赖变化或卸载
 * 时用 generation token 丢弃过期的渲染结果。
 */
export function useMermaidRender(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  deps: readonly unknown[]
): void {
  const generationRef = useRef(0)

  useEffect(() => {
    if (!active) return
    const doc = ref.current?.ownerDocument ?? (typeof document === 'undefined' ? null : document)
    if (!doc) return

    const generation = generationRef.current + 1
    generationRef.current = generation
    let cancelled = false
    let inFlight = false
    const isStale = (): boolean => cancelled || generationRef.current !== generation

    const attempt = (): void => {
      if (isStale() || inFlight) return
      const root = ref.current
      if (!root || !root.isConnected) return
      if (!root.querySelector('pre.mermaid:not([data-kindra-mermaid])')) return
      inFlight = true
      void loadMermaid()
        .then((mermaid) => {
          if (isStale()) return
          return renderMermaidNodes(root, mermaid, isStale)
        })
        .catch(() => {
          // 加载 / 初始化失败时保留源码占位，避免预览空白。
        })
        .finally(() => {
          inFlight = false
        })
    }

    attempt()

    // 容器晚于 effect 挂载时（Modal portal），等 DOM 变化后再尝试。
    let observer: MutationObserver | null = null
    if (typeof MutationObserver === 'function' && doc.body) {
      observer = new MutationObserver(() => attempt())
      observer.observe(doc.body, { childList: true, subtree: true })
    }

    return () => {
      cancelled = true
      observer?.disconnect()
      if (generationRef.current === generation) generationRef.current = generation + 1
    }
    // 调用方传入的依赖与 active/ref 共同决定渲染时机。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ref, ...deps])
}
