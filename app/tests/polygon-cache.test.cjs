const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {spawnSync}=require('node:child_process')
const {PolygonCache}=require('../dist/polygonCache')
const {ImportProgress}=require('../dist/importProgress')

const remote={id:5,revision:7,working:7,access:'OWNER',owner:'me',name:'test',modified:false}
const open=(dir,signal)=>PolygonCache.open(dir,'key',remote,signal)

// Run without node:test's exception handlers. The original crash occurs outside
// the rejected promise and would otherwise also be caught by the test runner.
async function afterResponse(dir,file){
  const progress=new ImportProgress(()=>{})
  const cache=await open(dir,progress.signal)
  progress.cancel()
  await assert.rejects(cache.save('answer',file),error=>error===progress.signal.reason||error.code==='ABORT_ERR')
}

if(process.argv[2]==='after-response'){
  afterResponse(process.argv[3],process.argv[4])
  return
}

async function setup(t){
  const root=await fs.mkdtemp(join(tmpdir(),'polydesk-cache-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const dir=join(root,'cache'),file=join(root,'01.a'),target=join(root,'restored')
  await fs.writeFile(file,Buffer.alloc(600000,42))
  const progress=new ImportProgress(()=>{})
  const cache=await open(dir,progress.signal)
  return {dir,file,target,progress,cache}
}

test('отмена после ответа Polygon до сохранения в кеш не завершает процесс Node',async t=>{
  const {dir,file}=await setup(t)
  const child=spawnSync(process.execPath,[__filename,'after-response',dir,file],{encoding:'utf8',timeout:10000})
  assert.equal(child.status,0,child.error?.message??child.stderr)
  assert.deepEqual(await fs.readdir(dir),[])
})

test('уже отменённая операция не открывает файл',async t=>{
  const {cache,progress,file,target}=await setup(t)
  const opened=t.mock.method(fs,'open')
  progress.cancel()
  await assert.rejects(cache.save('answer',file),error=>error===progress.signal.reason)
  await assert.rejects(cache.restore('answer',target),error=>error===progress.signal.reason)
  assert.equal(opened.mock.callCount(),0)
})

for(const action of ['save','restore']){
  for(const phase of ['open','read','close','copy','readError','closeError']){
    test('кеш · '+action+' · '+phase,async t=>{
      const {dir,file,target,cache,progress}=await setup(t)
      const restoring=action==='restore'
      if(restoring)await cache.save('answer',file)
      const before=await fs.readdir(dir)
      const fault=Error(phase)
      let closed=0,reads=0
      const original=fs.open,copy=fs.copyFile
      const opened=t.mock.method(fs,'open',async(path,...args)=>{
        const handle=await original(path,...args)
        if(path!==(restoring?target:file))return handle
        if(phase==='open')progress.cancel()
        const read=handle.read.bind(handle),close=handle.close.bind(handle)
        handle.read=async(...args)=>{
          reads++
          if(phase==='readError')throw fault
          const part=await read(...args)
          if(phase==='read')progress.cancel()
          return part
        }
        handle.close=async()=>{
          closed++
          await close()
          if(phase==='closeError')throw fault
          if(phase==='close')progress.cancel()
        }
        return handle
      })
      const copied=t.mock.method(fs,'copyFile',async(...args)=>{
        await copy(...args)
        if(phase==='copy')progress.cancel()
      })
      await assert.rejects(cache[action]('answer',restoring?target:file),
        error=>error===(phase.endsWith('Error')?fault:progress.signal.reason))
      assert.equal(closed,restoring&&phase==='copy'?0:1)
      if(phase==='read')assert.equal(reads,1)
      if(!restoring&&phase==='close')assert.equal(copied.mock.callCount(),0)
      assert.deepEqual(await fs.readdir(dir),before)
      await assert.rejects(fs.stat(target),{code:'ENOENT'})
      opened.mock.restore()
      copied.mock.restore()
      const next=await open(dir)
      if(!restoring)await next.save('answer',file)
      assert.equal(await next.restore('answer',target),true)
      assert.deepEqual(await fs.readFile(target),await fs.readFile(file))
    })
  }
}
