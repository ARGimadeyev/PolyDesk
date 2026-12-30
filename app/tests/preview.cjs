const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {launch,command} = require('./launch.cjs')

async function test() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'PolyDesk PDF '))
  const target = path.join(root, 'Задача.pdf')
  const {app,page,errors,close} = await launch()
  let failure
  try {
    if(process.env.POLYDESK_BINARY) await app.evaluate(({app})=>{
      if(!app.isPackaged) throw Error('Ожидался установленный PolyDesk')
      process.env.PATH=''
    })
    await page.context().setOffline(true)
    const requests = []
    page.context().on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()) })
    await command(page,'sample')
    await page.locator('#count').filter({hasText:'1'}).waitFor()
    await page.locator('#title').fill('Новая сумма')
    await page.locator('#time').fill('1234')
    await page.locator('#memory').fill('512')
    await page.locator('#text').fill('\\unknowncommand')
    await page.locator('#preview').click()
    const message = page.locator('#alert span')
    await message.filter({hasNotText:'Подготовка PDF'}).waitFor({timeout:30000})
    assert.match(await message.innerText(),/Не удалось собрать PDF/)
    await page.locator('#text').fill('Условие $x^2$ и $$\\frac{a}{b}$$')
    await page.locator('#insert').click()
    await page.locator('#add-notes').click()
    await page.locator('#text').fill('Подсказка')
    await page.locator('#examples').click()
    await page.getByLabel('Вывод 1',{exact:true}).fill('Новый ответ')
    await page.locator('#addExample').click()
    await page.getByLabel('Ввод 2',{exact:true}).fill('12345')
    await page.getByLabel('Вывод 2',{exact:true}).fill('54321')
    await page.getByRole('button',{name:'Опустить пример 1'}).click()
    const open = page.getByRole('button',{name:'Просмотр PDF'})
    assert.equal(await open.count(),1,'В редакторе нет кнопки предпросмотра')
    const [view] = await Promise.all([app.waitForEvent('window',{timeout:15000}),open.click()])
    view.on('pageerror', e => errors.push(e.message))
    view.setDefaultTimeout(6000)
    await view.locator('embed[type="application/pdf"]').waitFor()
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.isModal())),false,
      'Предпросмотр блокирует редактор')
    await page.bringToFront()
    await page.locator('#title').fill('Новая сумма с правкой')
    const first=await view.locator('embed').getAttribute('src')
    await open.click()
    await view.waitForFunction(old=>document.querySelector('embed')?.src && document.querySelector('embed').src!==old,first)
    assert.equal(app.windows().length,2)
    if(process.env.PREVIEW_SCREEN) {
      await view.waitForTimeout(1200)
      await view.screenshot({path:process.env.PREVIEW_SCREEN})
    }
    assert.equal(await view.evaluate(()=>typeof window.desk),'undefined')
    const save = view.getByRole('button',{name:'Сохранить PDF'})
    await app.evaluate(({dialog}, target) => {
      const paths = [null,target,target]
      dialog.showSaveDialog = async () => {
        const filePath = paths.shift()
        return {canceled:!filePath,filePath}
      }
    },target)
    assert.equal(await save.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(63, 85, 200)')
    await save.click()
    await view.getByRole('status').filter({hasText:/отмен/i}).waitFor()
    assert.deepEqual(await fs.readdir(root),[])
    await save.click()
    await view.getByRole('status').filter({hasText:/сохранён/i}).waitFor()
    assert.equal((await fs.readFile(target)).subarray(0,5).toString(),'%PDF-')
    if(process.env.POLYDESK_COMPARE) {
      const content=require('node:child_process').execFileSync('pdftotext',['-layout',target,'-'],{encoding:'utf8'})
      for(const token of ['Новая сумма с правкой','1.234','512','Условие','Подсказка','Новый ответ']) assert.ok(content.includes(token),token)
      assert.match(content,/12345\s+54321[\s\S]+Новый ответ/)
    }
    if(process.env.PREVIEW_PDF) await fs.copyFile(target,process.env.PREVIEW_PDF)
    await fs.writeFile(target,'Исходный документ')
    await save.click()
    await view.getByRole('status').filter({hasText:/уже существует/}).waitFor()
    assert.equal(await fs.readFile(target,'utf8'),'Исходный документ')
    await view.close()
    assert.equal(await page.locator('#title').inputValue(),'Новая сумма с правкой')
    assert.ok(await page.locator('#save').isEnabled())
    assert.deepEqual(requests,[])
    assert.deepEqual(errors,[])
    console.log('OK: offline preview, unsaved edits, math, literal samples, safe text, PDF export and cancel')
  } catch(error) {
    failure=error
    throw error
  } finally {
    try { await close() }
    catch(error) {
      if(failure) throw new AggregateError([failure,error],'Ошибка проверки PDF и закрытия Electron')
      throw error
    } finally { await fs.rm(root,{recursive:true,force:true}) }
  }
}
test().catch(error=>{console.error(error);process.exitCode=1})
