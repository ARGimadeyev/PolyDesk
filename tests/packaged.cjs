const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {launch,command} = require('./launch.cjs')
const {version} = require('../package.json')

async function smoke() {
  assert.ok(process.env.POLYDESK_BINARY)
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'PolyDesk проверка '))
  const folder = path.join(temp,'Общая папка')
  const title = 'Сумма после переноса'
  const open = async ({app,page},action,file)=>{
    await app.evaluate(({dialog},name)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[name]})
      dialog.showMessageBoxSync=()=>1
    },file)
    await command(page,action)
    await page.locator('#tasks:enabled').waitFor()
  }
  try {
    await fs.cp(process.argv[2],folder,{recursive:true})
    const first = await launch()
    try {
      const {app,page,errors} = first
      assert.deepEqual(await app.evaluate(({app})=>[app.isPackaged,app.getVersion(),process.arch,
        app.commandLine.hasSwitch('no-sandbox')]),[true,version,process.arch,false])
      await page.context().setOffline(true)
      await command(page,'sample')
      await page.locator('#count').filter({hasText:'1'}).waitFor()
      assert.equal(await page.locator('#title').inputValue(),'Сумма чисел')
      assert.ok(await page.evaluate(async()=>{
        const fonts = await Promise.all(['Onest','JetBrains Mono','Golos Text'].map(f=>document.fonts.load('14px "'+f+'"')))
        return fonts.every(list=>list.length>0) && document.querySelector('.brand img').naturalWidth===512
      }))
      await open(first,'open',folder)
      assert.equal(await page.locator('#title').inputValue(),'Кириллица и ZIP')
      await page.locator('#title').fill(title)
      await page.keyboard.press('ControlOrMeta+s')
      await page.locator('#status').filter({hasText:'Сохранено на диске'}).waitFor()
      assert.equal(JSON.parse(await fs.readFile(path.join(folder,'problem.json'))).title,title)
      assert.deepEqual(errors,[])
    } finally {await first.close()}
    const second = await launch()
    try {
      const {page,tasks,errors} = second
      await open(second,'open',folder)
      assert.equal(await page.locator('#title').inputValue(),title)
      await command(page,'export')
      const notice = page.locator('#alert span')
      await notice.waitFor({timeout:15000})
      assert.match(await notice.innerText(),/Архив сохранён в/)
      await open(second,'zip',path.join(tasks,'Общая папка.zip'))
      const imported = path.join(tasks,title)
      for (const file of ['tests/01','tests/01.a','tests/02','tests/02.a','tests/judging.xml','statement/resources/logo.png']) {
        assert.deepEqual(await fs.readFile(path.join(imported,file)),await fs.readFile(path.join(folder,file)),file)
      }
      assert.equal(JSON.parse(await fs.readFile(path.join(imported,'problem.json'))).title,title)
      assert.deepEqual(errors,[])
      console.log('OK',version,process.platform,process.arch,'образец, шрифты, сохранение, перезапуск, ZIP, тесты, группы и PNG')
    } finally {await second.close()}
  } finally {await fs.rm(temp,{recursive:true,force:true,maxRetries:3})}
}
smoke().catch(error=>{console.error(error);process.exitCode=1})
