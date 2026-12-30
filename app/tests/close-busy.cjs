const assert = require('node:assert/strict')
const {launch,command} = require('./launch.cjs')

// Hold the catalog read until after Playwright gives up clicking the sample.
async function test(){
  const {app,page,close}=await launch()
  try {
    await app.evaluate(({app})=>{
      const fs=process.getBuiltinModule('fs/promises')
      const read=fs.readdir
      fs.readdir=(dir,...args)=>String(dir).endsWith('Задачи') ? new Promise(()=>{}) : read(dir,...args)
      setTimeout(()=>app.exit(74),12000).unref()
    })
    await command(page,'tasks')
    await page.locator('#tasks:disabled').waitFor()
    await assert.rejects(page.locator('#sample').click({timeout:200}),/Timeout/)
  } finally {
    await assert.rejects(close(),/Electron не закрылся за 5 с/)
  }
  console.log('OK: bounded Electron cleanup while catalog is busy')
}
test().catch(error=>{console.error(error);process.exitCode=1})
