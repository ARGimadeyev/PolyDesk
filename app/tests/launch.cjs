const { _electron } = require('playwright-core')
const fs = require('node:fs/promises')
const {once} = require('node:events')
const os = require('node:os')
const path = require('node:path')

exports.launch = async function launch(sharedProfile) {
  const profile = sharedProfile ?? await fs.mkdtemp(path.join(os.tmpdir(), 'polydesk-ui-'))
  const start = performance.now()
  const app = await _electron.launch({
    chromiumSandbox: true,
    executablePath: process.env.POLYDESK_BINARY || require('electron'),
    args: ['--user-data-dir=' + profile, ...(process.env.POLYDESK_BINARY ? [] : ['.'])],
    timeout: 15000,
  })
  const page = await app.firstWindow()
  await app.evaluate(({app},dir)=>app.setPath('documents',dir),profile)
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  return { app, page, errors, start, tasks:path.join(profile,'PolyDesk','Задачи'), async close() {
    const child=app.process()
    const exited=child.exitCode===null && !child.signalCode ? once(child,'exit') : [child.exitCode,child.signalCode]
    // Playwright disconnects its main-process debugger after quit(), even if
    // an active project command vetoes closing. Arm the guard before that.
    await app.evaluate(({dialog,app})=>{
      dialog.showMessageBoxSync=()=>1
      setTimeout(()=>app.exit(73),5000).unref()
    })
    await app.close()
    const [code,signal]=await exited
    if(!sharedProfile) await fs.rm(profile, {recursive:true, force:true, maxRetries:3})
    if(code===73) throw Error('Electron не закрылся за 5 с, тестовый процесс остановлен')
    if(code!==0) throw Error('Electron завершился с ошибкой: '+(signal||code))
  }}
}

// Exercise the real menu path, including the keyboard-accessible popovers.
exports.command = async function command(page,id) {
  const click = key => page.locator('#'+key).click()
  if(['new','drafts','sample','open','zip','transfer'].includes(id)){
    if(!await page.locator('#catalogBar').isVisible()) await click('tasks')
  }
  if(['copy','export','disk','stash'].includes(id)) await click('more')
  if(['testHistory','resetTests','openTestFolder'].includes(id)) await click('testOptions')
  if(id==='cloud') await click('settings')
  await click(id)
}

exports.capture = async function capture(page,name){
  if(process.env.POLYDESK_SHOTS) await page.screenshot({path:path.join(process.env.POLYDESK_SHOTS,name+'.png'),scale:'css'})
}
