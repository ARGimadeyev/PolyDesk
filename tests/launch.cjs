const { _electron } = require('playwright-core')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

exports.launch = async function launch() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'polydesk-ui-'))
  const start = performance.now()
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['--user-data-dir=' + profile, '.'],
    timeout: 15000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  return { app, page, errors, start, async close() {
    await app.evaluate(({dialog}) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
    await app.close()
    await fs.rm(profile, {recursive:true, force:true, maxRetries:3})
  }}
}
