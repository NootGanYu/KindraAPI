import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { MERMAID_CONFIG, MERMAID_MAX_TEXT_SIZE } from '@shared/mermaidConfig'

export const MERMAID_RUNTIME_FILE = 'mermaid.min.js'
export const MERMAID_INIT_FILE = 'mermaid-init.js'

let runtime: Buffer | undefined
let warnedMissing = false

/** A share without diagrams never reads the runtime from disk. */
export function readMermaidRuntime(): Buffer | undefined {
  if (runtime) return runtime
  const appPath = app.getAppPath()
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'share-assets', MERMAID_RUNTIME_FILE)]
    : [appPath, path.dirname(appPath)].flatMap((root) => [
        path.join(root, 'resources', 'share-assets', MERMAID_RUNTIME_FILE),
        path.join(root, 'node_modules', 'mermaid', 'dist', MERMAID_RUNTIME_FILE)
      ])
  for (const candidate of candidates) {
    try {
      const bytes = fs.readFileSync(candidate)
      if (bytes.length) return (runtime = bytes)
    } catch {
      // Try the next development path; packaged builds never use development paths.
    }
  }
  if (!warnedMissing) {
    warnedMissing = true
    console.warn('[docs] Mermaid runtime missing; keeping diagram source visible')
  }
}

export const MERMAID_INIT_SCRIPT = String.raw`;(function () {
  var nextId = 0;
  var maxTextSize = ${MERMAID_MAX_TEXT_SIZE};

  async function render() {
    var mermaid = globalThis.mermaid && (globalThis.mermaid.default || globalThis.mermaid);
    if (!mermaid || typeof mermaid.render !== 'function') return;
    mermaid.initialize(${JSON.stringify(MERMAID_CONFIG)});
    for (var pre of document.querySelectorAll('pre.mermaid:not([data-kindra-mermaid])')) {
      pre.dataset.kindraMermaid = 'pending';
      var source = pre.textContent || '';
      var id = 'kindra-doc-mermaid-' + ++nextId;
      var replacement = document.createElement('div');
      try {
        if (source.length > maxTextSize) throw new Error('Mermaid 源码超过长度限制');
        // Flowchart image nodes preload URLs during layout, even in strict mode.
        if (source.includes('@{')) {
          var diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
          var vertices = diagram.db && diagram.db.getVertices && diagram.db.getVertices();
          if (vertices instanceof Map && Array.from(vertices.values()).some(function (vertex) { return vertex.img; })) {
            throw new Error('不支持 Mermaid 外部图像');
          }
        }
        var result = await mermaid.render(id, source);
        replacement.className = 'mermaid-block';
        replacement.dataset.kindraMermaid = 'svg';
        replacement.innerHTML = result.svg;
        var svg = replacement.querySelector('svg');
        // Strict mode can still produce SVG anchors. Disable navigation before mounting
        // the diagram, without touching <use>/<image> references or anchor contents.
        if (svg) for (var anchor of svg.querySelectorAll('a')) {
          anchor.removeAttribute('href');
          anchor.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
          anchor.removeAttribute('xlink:href');
          anchor.removeAttribute('target');
        }
      } catch (error) {
        replacement.className = 'mermaid-fallback';
        replacement.dataset.kindraMermaid = 'error';
        var message = document.createElement('div');
        message.className = 'mermaid-error';
        message.textContent = '渲染失败：' + (error && error.message ? error.message : String(error));
        var code = document.createElement('code');
        code.textContent = source;
        var fallback = document.createElement('pre');
        fallback.append(code);
        replacement.append(message, fallback);
      } finally {
        document.getElementById('d' + id)?.remove();
        document.getElementById(id)?.remove();
      }
      pre.replaceWith(replacement);
    }
  }

  function start() { void render().catch(function () { /* keep the source visible */ }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();`

/** Only build assets, never descriptions, go into inline script tags. */
export function inlineMermaidScripts(runtime: Buffer): string {
  const inline = (script: string): string =>
    `<script>${script.replace(/<\/script/gi, (closing) => `<\\/${closing.slice(2)}`)}\n</script>`
  return inline(runtime.toString('utf8')) + inline(MERMAID_INIT_SCRIPT)
}
