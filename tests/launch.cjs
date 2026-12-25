const { _electron } = require('playwright-core')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

exports.launch = async function launch(sharedProfile) {
  const profile = sharedProfile ?? await fs.mkdtemp(path.join(os.tmpdir(), 'polydesk-ui-'))
  const start = performance.now()
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['--user-data-dir=' + profile, '.'],
    timeout: 15000,
  })
  const page = await app.firstWindow()
  await app.evaluate(({app},dir)=>app.setPath('documents',dir),profile)
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  return { app, page, errors, start, tasks:path.join(profile,'PolyDesk','Задачи'), async close() {
    await app.evaluate(({dialog}) => { dialog.showMessageBoxSync = () => 1 }).catch(() => {})
    await app.close()
    if(!sharedProfile) await fs.rm(profile, {recursive:true, force:true, maxRetries:3})
  }}
}
