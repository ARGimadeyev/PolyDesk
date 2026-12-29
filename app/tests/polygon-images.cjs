const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {launch,command}=require('./launch.cjs')
const {makeArchive}=require('./archive.cjs')
const {openProject}=require('../dist/project')
const {renderPdf}=require('../dist/pdf')
async function test(){
  const {app,page,close,tasks,errors}=await launch()
  page.setDefaultTimeout(18000)
  const at=id=>page.locator('#'+id)
  const click=async id=>{await command(page,id);await at('tasks:enabled').waitFor()}
  const shot=async name=>{if(process.env.PHOTO_DEMO) await page.screenshot({path:path.join(process.env.PHOTO_DEMO,name+'.png')})}
  const png=await fs.readFile('src/polydesk.png')
  const root=path.join(tasks,'polygon-123')
  const dir=path.join(root,'statement/resources')
  try {
    const archive=path.join(tasks,'cubes.zip')
    await fs.mkdir(tasks,{recursive:true})
    await makeArchive(archive,'<problem revision="3"><judging><testset name="tests"><time-limit>1000</time-limit><memory-limit>134217728</memory-limit></testset></judging></problem>')
    await app.evaluate(({dialog},{image,file,zip})=>{
      const bytes=Buffer.from(image,'base64')
      const resource=new Map([['diagram.png',bytes]])
      const russian={name:'Рисунок',legend:'Найдите число кубиков на рисунке.\n\\includegraphics[width=2cm]{diagram.png}',input:'Одно число.',output:'Выведите ответ.'}
      globalThis.events=[]
      globalThis.revision=3
      globalThis.modified=false
      globalThis.remote=russian
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})
      dialog.showMessageBoxSync=()=>1
      globalThis.fetch=async (url,{body})=>{
        const method=url.split('/').pop()
        const name=body.get('name')
        const ok=result=>Response.json({status:'OK',result})
        switch(method){
          case 'problems.list':return ok([{id:123,name:'cubes',owner:'demo',revision,workingCopyRevision:revision,accessType:'WRITE',modified}])
          case 'problem.packages':return ok([{id:1,revision:3,type:'linux',state:'READY'}])
          case 'problem.package':return new Response(Buffer.from(zip,'base64'))
          case 'problem.files':return ok({resourceFiles:[{name:'statements.ftl'}]})
          case 'problem.viewFile':
            if(name!=='statements.ftl'||body.get('type')!=='resource') throw Error('template')
            return new Response('\\usepackage{booktabs}')
          case 'problem.info':return ok({timeLimit:1000,memoryLimit:128})
          case 'problem.statements':return ok({russian})
          case 'problem.statementResources':return ok([...resource.keys()].map(name=>({name})))
          case 'problem.viewStatementResource':return resource.has(name)?new Response(resource.get(name)):new Response(null,{status:404})
          case 'problem.saveStatementResource':{
            const upload=body.get('file')
            if(!body.get('apiSig')||body.get('checkExisting')!=='true'||upload.name!==name||resource.has(name)) throw Error('unsafe upload')
            const data=Buffer.from(await upload.arrayBuffer())
            if(!data.equals(bytes)) throw Error('wrong bytes')
            events.push(name)
            globalThis.modified=true
            resource.set(name,data)
            return ok(null)
          }
          case 'problem.saveStatement':
            if(body.has('input')||body.has('output')||body.get('lang')!=='russian') throw Error('unexpected fields')
            events.push('legend')
            globalThis.modified=true
            russian.legend=body.get('legend')
            return ok(null)
          case 'problem.commitChanges':
            if(globalThis.beforeCommit) await globalThis.beforeCommit()
            events.push([method,body.get('problemId'),body.get('minorChanges'),body.has('message')])
            globalThis.revision++
            globalThis.modified=false
            return ok({committed:true,conflictOccurred:false})
          default:throw Error(method)
        }
      }
    },{image:png.toString('base64'),file:path.resolve('src/polydesk.png'),zip:(await fs.readFile(archive)).toString('base64')})
    await click('tasks')
    await click('transfer')
    await at('problemId').fill('123')
    await at('key').fill('fake')
    await at('secret').fill('secret')
    await click('download')
    const diagram=path.join(dir,'diagram.png')
    assert.equal(await fs.readFile(path.join(root,'tests/01'),'utf8'),'1 2\n')
    await assert.rejects(fs.stat(path.join(root,'tests/01.a')),{code:'ENOENT'})
    assert.deepEqual(await fs.readFile(diagram),png)
    assert.deepEqual((await openProject(root)).data.book.packages,['booktabs'])
    await fs.unlink(diagram)
    await click('transfer')
    await click('download')
    assert.deepEqual(await fs.readFile(diagram),png)
    const [view]=await Promise.all([app.waitForEvent('window',{timeout:20000}),click('preview')])
    await view.locator('embed[type="application/pdf"]').waitFor()
    await view.close()
    await click('inlineInsert')
    await click('texPackages')
    assert.ok(await page.getByLabel('booktabs',{exact:true}).isChecked())
    await page.getByLabel('mathtools',{exact:true}).check()
    await shot('packages')
    await click('applyPackages')
    await at('text').fill('Найдите число кубиков на рисунке.')
    await click('inlineInsert')
    await click('image')
    assert.equal(await at('centerImage').isChecked(),false)
    await at('centerImage').check()
    await at('imageWidth').fill('4')
    await shot('center')
    await click('makeImage')
    // Вложение добавляется асинхронно. После автосохранения кнопка уже недоступна.
    await page.waitForFunction(()=>document.querySelector('#text').value.includes('\\begin{center}'))
    const code=await at('text').inputValue()
    assert.match(code,/\\begin\{center\}\n\\includegraphics\[width=4cm\]\{img-[a-f0-9]+\.png\}\n\\end\{center\}/)
    const name=code.match(/\{(img-.+\.png)\}/)[1]
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Сохранено на диске')
    assert.ok(await at('save').isDisabled())
    const saved=(await openProject(root)).data
    assert.equal(saved.legend,code)
    assert.deepEqual(saved.book.packages,['booktabs','mathtools'])
    if(process.env.PHOTO_DEMO){
      const p=await openProject(root)
      await fs.writeFile(path.join(process.env.PHOTO_DEMO,'preview.pdf'),await renderPdf(p.data,p.root))
    }
    await click('send')
    await click('reviewPush')
    assert.match(await at('impact').innerText(),/Изображения.*img-/)
    assert.ok(await at('pushCommit').isVisible())
    await shot('push')
    await click('push')
    assert.deepEqual(await app.evaluate(()=>globalThis.events),[name,'legend'])
    assert.equal(await app.evaluate(()=>globalThis.remote.legend),code)
    assert.match(await at('alert').innerText(),/черновик/i)
    await click('send')
    assert.equal(await at('reviewPush').isVisible(),false)
    await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=(_win,options)=>{globalThis.confirmation=options;return 0}})
    await click('commit')
    const confirmation=await app.evaluate(()=>globalThis.confirmation)
    assert.match(confirmation.detail,/demo\/cubes.*#123/)
    assert.match(confirmation.detail,/вс[юяе].*рабоч/i)
    assert.match(confirmation.detail,/без.*уведомлен/i)
    assert.equal(confirmation.defaultId,0)
    assert.deepEqual(await app.evaluate(()=>globalThis.events),[name,'legend'])
    await app.evaluate(({dialog})=>{dialog.showMessageBoxSync=()=>1})
    await click('commit')
    const commit=['problem.commitChanges','123','true',false]
    assert.deepEqual(await app.evaluate(()=>globalThis.events),[name,'legend',commit])
    assert.match(await at('alert').innerText(),/r4/)
    await at('text').fill('Новая версия')
    await click('send')
    assert.equal(await at('commit').isVisible(),false)
    await click('reviewPush')
    await click('pushCommit')
    assert.deepEqual(await app.evaluate(()=>globalThis.events),[name,'legend',commit,'legend',commit])
    assert.match(await at('alert').innerText(),/r5/)
    await click('send')
    assert.match(await at('details').innerText(),/Общая ревизия r5/)
    for(const id of ['commit','reviewPull','reviewPush']) assert.equal(await at(id).isVisible(),false)
    await click('dismiss')
    await at('text').fill('Изменение перед коммитом')
    await click('send')
    await click('reviewPush')
    const legend=path.join(root,'statement/ru/legend.tex')
    await app.evaluate((_,file)=>{
      globalThis.beforeCommit=()=>process.getBuiltinModule('fs/promises').writeFile(file,'Правка из IDE')
    },legend)
    await click('pushCommit')
    assert.match(await at('problemError').innerText(),/r6.*локальное сохранение/i)
    assert.equal(await fs.readFile(legend,'utf8'),'Правка из IDE')
    await click('dismiss')
    await click('new')
    assert.ok(await at('alert').isHidden())
    assert.deepEqual(errors,[])
    console.log('OK: Polygon images, repair, PDF, centered upload and selective verified Push (mock API)')
  }catch(e){console.error(await at('problemError').textContent(),await at('alert').textContent());throw e}
  finally {await close()}
}
test().catch(error=>{console.error(error);process.exitCode=1})
