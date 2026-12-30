const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {join}=require('node:path')
const {launch,command,capture}=require('./launch.cjs')

async function test(){
  const {app,page,close,tasks,errors}=await launch()
  try {
    page.setDefaultTimeout(16000)
    const at=id=>page.locator('#'+id)
    const ready=()=>at('statement:enabled').waitFor()
    const click=async id=>{await command(page,id);await ready()}
    await app.evaluate(()=>{
      globalThis.calls=[]
      globalThis.fetch=async (url,{body,signal})=>{
        const method=url.split('/').pop()
        const id=Number(body.get('problemId')||body.get('id'))
        globalThis.calls.push(method)
        if(globalThis.limit&&method==='problem.tests'){
          globalThis.limit=false
          return new Response(null,{status:429,headers:{'Retry-After':'3'}})
        }
        if(id===103&&method==='problem.info') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
        if(method==='problem.viewFile')return new Response('check\r\n')
        if(method==='problem.script')return new Response('')
        const revision=globalThis.rev??7
        const result={
          'problems.list':[{id,owner:'user',name:'task',accessType:'OWNER',revision,workingCopyRevision:revision,modified:false}],
          'problem.files':{resourceFiles:[],sourceFiles:[{name:'check.cpp',length:7,sourceType:'cpp.g++17'}],auxFiles:[]},
          'problem.checker':'check.cpp','problem.interactor':null,'problem.validator':null,
          'problem.extraValidators':[],'problem.checkerTests':[],'problem.validatorTests':[],'problem.materials':[],'problem.info':{timeLimit:1000,memoryLimit:128},
          'problem.statements':{russian:{name:'Название',legend:'Текст',input:'a',output:'b'}},
          'problem.tests':Array.from({length:120},(_,i)=>({index:i+1,manual:true,useInStatements:i===0,
            inputBase64:'NDIK',outputForStatement:i===0?'ответ':undefined})),
          'problem.packages':[],'problem.solutions':[],'problem.viewTestGroup':[]
        }[method]
        if(result===undefined) throw Error(method)
        return Response.json({status:'OK',result})
      }
    })
    for(const [id,theme,w,h] of [[101,'light',1160,780],[102,'dark',770,530]]){
      await app.evaluate(({BrowserWindow,nativeTheme},[theme,w,h])=>{
        nativeTheme.themeSource=theme
        BrowserWindow.getAllWindows()[0].setSize(w,h)
        globalThis.calls=[]
      },[theme,w,h])
      await page.emulateMedia({colorScheme:null})
      await click('tasks')
      assert.equal(await at('addTask').count(),0)
      const bar=await at('catalogBar').boundingBox()
      for(const button of ['transfer','zip','open','sample']){
        const box=await at(button).boundingBox()
        assert.ok(box&&box.x>=bar.x&&box.x+box.width<=bar.x+bar.width&&box.y+box.height<=h)
        assert.ok(await at(button).evaluate(el=>el.scrollWidth<=el.clientWidth))
      }
      await capture(page,'menu-'+theme)
      await at('transfer').click()
      await ready()
      await at('problemId').fill(String(id))
      if(id===101){
        await at('key').fill('fake')
        await at('secret').fill('fake')
      } else {
        assert.ok(await at('key').isHidden()&&await at('secret').isHidden())
        await at('changeKey').click()
        assert.ok(await at('key').isVisible()&&await at('secret').isVisible())
        await at('key').fill('unused')
        await at('changeKey').click()
        assert.equal(await at('key').inputValue(),'')
      }
      assert.equal(await at('importPrograms').count(),1)
      assert.ok(!await at('importPrograms').isChecked())
      const statement=id===101
      await at(statement?'importTests':'importStatement').uncheck()
      if(statement){
        await click('remember')
        assert.equal(await at('importTests').isChecked(),false)
        assert.ok(await at('key').isHidden())
      }
      await capture(page,'choose-'+theme)
      await click('download')
      await at('completeImport').waitFor()
      const calls=await app.evaluate(()=>globalThis.calls)
      assert.equal(calls.includes('problem.statements'),statement)
      assert.equal(calls.includes('problem.tests'),!statement)
      assert.equal(calls.includes('problem.packages'),!statement)
      if(statement) await click('tests')
      await at('fillPart').waitFor()
      await capture(page,'missing-'+theme)
      await click(statement?'fillPart':'completeImport')
      assert.ok(await at('key').isHidden()&&await at('secret').isHidden())
      assert.equal(await at('problemId').isEditable(),false)
      assert.equal(await at('importStatement').isChecked(),!statement)
      assert.equal(await at('importTests').isChecked(),statement)
      if(!statement){
        await app.evaluate(()=>{globalThis.rev=8})
        await click('download')
        await at('compareImport').waitFor()
        await app.evaluate(()=>{globalThis.rev=7})
      }
      await at('download').click()
      await at('importProgress').waitFor()
      await ready()
      await at('completeImport').waitFor()
      await click('files')
      await at('fillPart').waitFor()
      await click('fillPart')
      assert.ok(await at('importStatement').isDisabled()&&await at('importTests').isDisabled())
      assert.ok(await at('download').isDisabled())
      await at('importPrograms').check()
      await click('download')
      await at('completeImport').waitFor({state:'hidden'})
      await click('files')
      assert.match(await at('programInfo').innerText(),/Чекер/)
      assert.equal(await at('programText').textContent(),'check\r\n')
      await click('statement')
      assert.equal(await at('text').inputValue(),'Текст')
      const root=join(tasks,'polygon-'+id)
      const meta=JSON.parse(await fs.readFile(join(root,'problem.json')))
      assert.equal(meta.examples[0].output,'ответ')
      assert.equal(await fs.readFile(join(root,'tests/120'),'utf8'),'42\n')
    }
    await click('receive')
    await app.evaluate(()=>{globalThis.limit=true})
    await at('compareTests').click()
    await page.waitForFunction(()=>document.querySelector('#importProgress').textContent.includes('429'))
    assert.ok(await at('cancelImport').isVisible())
    await page.keyboard.press('Escape')
    await ready()
    assert.match(await at('problemError').textContent(),/отмен/)
    await click('compareTests')
    await page.getByText('Тесты и группы совпадают.').waitFor()
    await click('dismiss')
    await click('transfer')
    await at('problemId').fill('103')
    await at('importTests').uncheck()
    await at('download').click()
    await page.waitForFunction(()=>document.querySelector('#importProgress').textContent.includes('API: 2'))
    await at('cancelImport').click()
    await ready()
    assert.match(await at('problemError').textContent(),/отмен/)
    await assert.rejects(fs.stat(join(tasks,'polygon-103')),{code:'ENOENT'})
    assert.deepEqual(errors,[])
    console.log('OK: selective import, both directions, 120 tests, revision warning, cancellation and both themes')
  } finally {await close()}
}

async function restart(){
  const profile=await fs.mkdtemp(join(require('node:os').tmpdir(),'PolyDesk повтор '))
  try {
    for(const phase of ['network','429','retry']){
      const {app,page,close,tasks,errors}=await launch(profile)
      try {
        page.setDefaultTimeout(16000)
        await app.evaluate((_,phase)=>{
          globalThis.answers=[]
          globalThis.fetch=async(url,{body,signal})=>{
            const method=url.split('/').pop()
            if(method==='problem.testAnswer'){
              const i=body.get('testIndex')
              globalThis.answers.push(i)
              if(phase==='network'&&i==='2')throw Error('Обрыв сети')
              if(phase==='429'&&i==='2')return new Response(null,{status:429,headers:{'Retry-After':'150'}})
              if(phase==='retry'&&i==='2'&&globalThis.answers.length===1){
                // Pause after the response file has closed. Release only on the real cancel IPC.
                const fs=process.getBuiltinModule('fs/promises'),stat=fs.stat
                fs.stat=async(path,...args)=>{
                  if(String(path).endsWith('02.a')){
                    fs.stat=stat
                    globalThis.savingAnswer=true
                    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
                  }
                  return stat(path,...args)
                }
              }
              return new Response('answer '+i)
            }
            const result={
              'problems.list':[{id:104,owner:'user',accessType:'OWNER',name:'task',revision:7,workingCopyRevision:7,modified:false}],
              'problem.info':{timeLimit:1000,memoryLimit:128},'problem.packages':[],
              'problem.tests':[1,2].map(index=>({index,manual:true,useInStatements:false,inputBase64:'NDIK'})),
              'problem.solutions':[{tag:'MA'}],'problem.viewTestGroup':[]
            }[method]
            if(!result)throw Error(method)
            return Response.json({status:'OK',result})
          }
        },phase)
        const at=id=>page.locator('#'+id)
        await command(page,'transfer')
        await at('problemId').fill('104')
        await at('key').fill('fake')
        await at('secret').fill('fake')
        await at('importStatement').uncheck()
        await at('download').click()
        const root=join(tasks,'polygon-104')
        if(phase!=='retry'){
          await at('problemError').filter({hasText:phase==='network'?/Обрыв сети/:/HTTP 429/}).waitFor()
          await assert.rejects(fs.stat(root),{code:'ENOENT'})
        } else {
          await app.evaluate(async()=>{
            for(let i=0;i<200&&!globalThis.savingAnswer;i++)await new Promise(r=>setTimeout(r,50))
            if(!globalThis.savingAnswer)throw Error('Ответ не дошёл до кеша')
          })
          await at('cancelImport').click()
          await page.getByText(/Загрузка отменена/).first().waitFor()
          await assert.rejects(fs.stat(root),{code:'ENOENT'})
          const entries=await fs.readdir(join(profile,'polygon-cache'))
          assert.equal(entries.length,1)
          assert.match(entries[0],/^[a-f0-9]{64}\.[a-f0-9]{64}$/)
          await at('download').click()
          await at('completeImport').waitFor()
          for(const i of [1,2])assert.equal(await fs.readFile(join(root,'tests/0'+i+'.a'),'utf8'),'answer '+i)
        }
        assert.deepEqual(await app.evaluate(()=>globalThis.answers),{network:['1','2'],'429':['2'],retry:['2','2']}[phase])
        assert.deepEqual(errors,[])
      } finally {await close()}
    }
    console.log('OK: Electron restart, cached answer after HTTP 429, cancel after response, retry in the same window')
  } finally {await fs.rm(profile,{recursive:true,force:true,maxRetries:3})}
}
test().then(restart).catch(error=>{console.error(error);process.exitCode=1})
