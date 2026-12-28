const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const {join}=require('node:path')
const {pathToFileURL}=require('node:url')
const {launch,command,capture}=require('./launch.cjs')
const {makeArchive}=require('./archive.cjs')

async function test(){
  const profile=await fs.mkdtemp(join(os.tmpdir(),'pd-files '))
  const src=join(profile,'main.cpp'),zip=join(profile,'files.zip')
  await fs.writeFile(src,'int main() {}\r\n')
  await makeArchive(zip,'<problem><judging><testset name="tests"><time-limit>1000</time-limit><memory-limit>134217728</memory-limit></testset></judging><files><resources><file path="files/testlib.h" for-type="cpp.*"/></resources></files>'+
    '<assets><solutions><solution tag="main"><source path="solutions/main.cpp" type="cpp.g++17"/></solution></solutions></assets></problem>',
    {'solutions/main.cpp':'solution','files/main.cpp':'check','files/testlib.h':'header',
      ...Object.fromEntries(Array.from({length:1000},(_,i)=>['files/'+i+'.txt','data']))})
  try {
    for(const restart of [false,true]){
      const {app,page,close,tasks,errors}=await launch(profile)
      const root=join(tasks,'Программы'),target=join(root,'polygon/materials/Ответ #1.cpp')
      const at=id=>page.locator('#'+id)
      const click=async id=>{await command(page,id);await at('statement:enabled').waitFor()}
      const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      const choose=file=>app.evaluate(({dialog,shell},path)=>{
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})
        dialog.showMessageBoxSync=()=>1
        shell.openExternal=async url=>{globalThis.lastURL=url}
      },file)
      try {
        page.setDefaultTimeout(7500)
        if(restart){
          await choose(root)
          await click('open')
          await click('files')
          assert.equal(await at('programText').textContent(),'из IDE')
          await choose(zip)
          await command(page,'zip')
          await at('archiveName').fill('check.cpp')
          await click('acceptName')
          await click('files')
          await at('programInfo').filter({hasText:'testlib.h'}).waitFor()
          assert.match(await at('programInfo').innerText(),/Основное решение/i)
          assert.equal(await at('programList option').count(),1003)
          await at('programList').selectOption('files/main.cpp')
          await at('programPath').filter({hasText:'check.cpp'}).waitFor()
          await click('tests')
          await at('testPage').waitFor()
          assert.ok(!await at('filePage').isVisible())
        } else {
          await click('new')
          await at('title').fill('Программы')
          await click('save')
          await at('files').press('Enter')
          await at('addProgram:enabled').waitFor()
          await choose(src)
          await click('addProgram')
          await page.keyboard.press('Escape')
          await assert.rejects(fs.stat(join(root,'polygon')),{code:'ENOENT'})
          await click('addProgram')
          await at('programPurpose').selectOption('solution')
          await at('programFile').fill('Ответ #1.cpp')
          await click('planProgram')
          await capture(page,'plan')
          await click('applyProgram')
          await at('programText').filter({hasText:'int main'}).waitFor()
          assert.equal(await fs.readFile(target,'utf8'),'int main() {}\r\n')
          await click('openProgram')
          assert.equal(await app.evaluate(()=>globalThis.lastURL),'vscode://file'+pathToFileURL(target).pathname)
          await fs.writeFile(target,'из IDE')
          await focus()
          await at('programText').filter({hasText:'из IDE'}).waitFor()
          await capture(page,'wide')
          await page.emulateMedia({colorScheme:'dark'})
          await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(770,530))
          await page.waitForFunction(()=>innerWidth<=780)
          await capture(page,'files-narrow')
          assert.ok(await at('filePage').evaluate(el=>el.clientWidth>=el.scrollWidth))
          await click('addProgram')
          await at('programPurpose').selectOption('solution')
          await at('programFile').fill('Ответ #1.cpp')
          await click('planProgram')
          await at('programCompare').filter({hasText:'из IDE'}).waitFor()
          await fs.writeFile(src,'another')
          await click('applyProgram')
          await at('programError').filter({hasText:/изменил/i}).waitFor()
          await page.keyboard.press('Escape')
          assert.equal(await fs.readFile(target,'utf8'),'из IDE')
          await click('addProgram')
          await at('programPurpose').selectOption('solution')
          await at('programFile').fill('Ответ #1.cpp')
          await click('planProgram')
          await at('applyProgram').filter({hasText:/замену/}).waitFor()
          await click('applyProgram')
          assert.equal(await fs.readFile(target,'utf8'),'another')
          await fs.writeFile(target,'из IDE')
          await click('statement')
          assert.ok(!await at('filePage').isVisible())
        }
        assert.deepEqual(errors,[])
      } catch(error){
        console.error((await page.locator('body').innerText()).slice(-900))
        throw error
      } finally {await close()}
    }
  } finally {await fs.rm(profile,{recursive:true,force:true})}
  console.log('Файлы: добавление, отмена, IDE, конфликт, перезапуск, 1003 файла ZIP и два размера окна — OK')
}
test().catch(error=>{console.error(error);process.exitCode=1})
