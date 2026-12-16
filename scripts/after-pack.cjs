const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')

// electron-builder skips signing when mac.identity is null. Without any
// signature the packaged bundle only carries Electron's linker signature,
// which no longer matches the added resources and makes Gatekeeper report
// the app as damaged. Re-sign ad-hoc so the bundle is internally valid.
module.exports = async function afterPack(context) {
  const mac = context.electronPlatformName === 'darwin'
  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`
  )
  const resources = mac
    ? path.join(appPath, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources')
  if (mac || context.electronPlatformName === 'win32') {
    for (const file of ['mqtt-export.node', 'json-fields.node', mac ? 'kindra-mcp' : 'kindra-mcp.exe']) {
      if (!existsSync(path.join(resources, 'native', file))) {
        throw new Error(`Missing ${file}. Run npm run build:native on the target platform before packaging.`)
      }
    }
  }
  if (!mac) return
  console.log(`ad-hoc signing ${appPath}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit'
  })
}
