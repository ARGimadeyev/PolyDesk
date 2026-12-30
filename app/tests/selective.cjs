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
        if(id===103&&method==='problem.info') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
        const revision=globalThis.rev??7
        const result={
          'problems.list':[{id,owner:'user',name:'task',accessType:'OWNER',revision,workingCopyRevision:revision,modified:false}],
          'problem.files':{resourceFiles:[]},'problem.info':{timeLimit:1000,memoryLimit:128},
          'problem.statements':{russian:{name:'Название',legend:'Текст',input:'a',output:'b'}},
          'problem.tests':Array.from({length:120},(_,i)=>({index:i+1,manual:true,useInStatements:i===0,
            inputBase64:'NDIK',outputForStatement:i===0?'ответ':undefined})),
          'problem.solutions':[],'problem.viewTestGroup':[]
        }[method]
        if(!result) throw Error(method)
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
      assert.ok(!calls.includes('problem.packages'))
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
      await at('completeImport').waitFor({state:'hidden'})
      assert.equal(await at('text').inputValue(),'Текст')
      const root=join(tasks,'polygon-'+id)
      const meta=JSON.parse(await fs.readFile(join(root,'problem.json')))
      assert.equal(meta.examples[0].output,'ответ')
      assert.equal(await fs.readFile(join(root,'tests/120'),'utf8'),'42\n')
    }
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
test().catch(error=>{console.error(error);process.exitCode=1})
