const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const {join}=require('node:path')
const {createHash}=require('node:crypto')
const {makeArchive}=require('./archive.cjs')
const timers=require('node:timers/promises')
let profile
const electron=require.resolve('electron')
require.cache[electron]={loaded:true,exports:{dialog:{},app:{getPath:()=>profile}}}
const {Workspace}=require('../dist/workspace')
const {openProject}=require('../dist/project')
delete require.cache[electron]

async function fixture(t,state='READY',size=3){
  const dir=profile=await fs.mkdtemp(join(os.tmpdir(),'polydesk-api-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const auth={id:'5',key:'test',secret:'test'}
  const calls=[],events=[]
  const item={id:5,owner:'user',accessType:'OWNER',name:'test',revision:7,workingCopyRevision:7,modified:state==='dirty'}
  const rows=Array.from({length:size},(_,i)=>({index:i+1,manual:false,useInStatements:i===0,group:'A',scriptLine:'gen '+(i+1)}))
  const xml='<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit>'+
    '<test-count>'+size+'</test-count><tests>'+rows.map(r=>'<test method="generated" group="A" cmd="'+r.scriptLine+'" sample="'+r.useInStatements+'"/>').join('')+
    '</tests><groups><group name="A" feedback-policy="complete" points-policy="each-test"/></groups></testset></judging></problem>'
  const bytes=(i,a)=>i===1?(a?'3\n':'1 2\n'):(a?'answer':'input')+i+'\n'
  const extra={'solutions/main.cpp':'code'}
  for(const {index:i} of rows)for(const a of [false,true])extra['tests/'+String(i).padStart(2,'0')+(a?'.a':'')]=bytes(i,a)
  const file=join(dir,'fixture.zip')
  await makeArchive(file,xml,extra)
  const pack=await fs.readFile(file)
  const data={
    'problems.list':[item],'problem.files':{resourceFiles:[]},'problem.info':{timeLimit:2000,memoryLimit:128},
    'problem.statements':{russian:{name:'Название',legend:'Текст',input:'a',output:'b'}},
    'problem.packages':state==='none'?[]:[{id:31,revision:state==='old'?6:7,type:state==='standard'?'standard':'linux',
      state:['RUNNING','PENDING','FAILED'].includes(state)?state:'READY'}],
    'problem.tests':rows,'problem.solutions':[{tag:'MA'}],'problem.statementResources':[],
    'problem.viewTestGroup':[{name:'A',dependencies:[],pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE'}]
  }
  const opts={}
  t.mock.method(global,'fetch',async(url,{body,signal})=>{
    const method=url.split('/').pop(),i=Number(body.get('testIndex'))
    calls.push(method+(i?'/'+i:''))
    const override=await opts.intercept?.(method,i,signal)
    if(override)return override
    if(method==='problem.package')return new Response(state==='unavailable'?null:pack,{status:state==='unavailable'?404:200})
    if(method==='problem.script')return new Response(rows.map(r=>r.scriptLine+' > '+r.index).join('\n'))
    if(i&&['problem.testInput','problem.testAnswer'].includes(method))return new Response(bytes(i,method==='problem.testAnswer'))
    assert.ok(Object.hasOwn(data,method),method)
    return Response.json({status:'OK',result:data[method]})
  })
  if(!process.env.POLYDESK_BENCH_IMPORT)t.mock.method(timers,'setTimeout',async(_ms,_,options)=>options?.signal?.throwIfAborted())
  const start=()=>new Workspace({webContents:{send:(_,event)=>events.push(event)}},()=>true)
  const w=start()
  const run=async(action,parts,ws=w)=>{
    const offset=calls.length,begin=performance.now(),index=events.length
    const result=await ws.handle(action,{auth,parts,draft:ws.project?.data})
    if(process.env.POLYDESK_BENCH_IMPORT)console.log(action,parts,Math.round(performance.now()-begin),calls.length-offset,
      events.slice(index).filter((e,i,a)=>e.stage!==a[i-1]?.stage).map(e=>[e.stage,e.elapsed,e.requests]))
    return result
  }
  const get=(statement,tests,ws)=>run('download',{statement,tests},ws)
  async function verify(ws=w){
    const p=await openProject(ws.project.root)
    const snapshot=await ws.store.testBase(p.root)
    assert.equal(snapshot.revision,item.revision)
    assert.equal(snapshot.rows.length,size)
    assert.equal(snapshot.groups[0].name,'A')
    assert.deepEqual(p.data.examples,[{input:'1 2\n',output:'3\n'}])
    for(const [name,digest] of snapshot.files){
      const b=await fs.readFile(join(p.root,'tests',name))
      assert.equal(b.toString(),bytes(parseInt(name),name.endsWith('.a')))
      assert.equal(createHash('sha256').update(b).digest('hex'),digest)
    }
    assert.equal(snapshot.files.length,size*2)
  }
  return {get,run,verify,w,start,calls,events,item,opts,dir,data}
}
for(const mode of ['tests','fill','full','reverse'])test('46 пар, импорт и сравнение · '+mode,async t=>{
  const {w,get,run,verify,calls}=await fixture(t,'READY',46)
  if(mode==='fill')await get(true,false)
  await get(mode==='full',true)
  if(mode!=='full'){
    assert.equal((await fs.readdir(w.project.root)).some(n=>n.endsWith('.zip')||n==='polygon'),false)
    if(mode!=='fill')assert.equal(w.project.data.legend,'')
  }
  if(mode==='reverse')await get(true,false)
  await verify()
  await run('polygon')
  const report=await run('compareTests')
  assert.deepEqual(report.theirs,[])
  assert.deepEqual(report.mine,[])
  assert.equal(calls.filter(s=>s==='problem.package').length,1)
  assert.equal(calls.filter(s=>s.includes('/')).length,0)
})

for(const state of ['none','old','PENDING','RUNNING','FAILED','standard','dirty','unavailable']){
  for(const mode of ['tests','full','fill','reverse'])test(state+' · '+mode,async t=>{
    const {get,verify,calls,run,w}=await fixture(t,state)
    if(mode==='fill'){
      await get(true,false)
      assert.ok(!calls.includes('problem.packages')&&!calls.includes('problem.tests'))
    }
    await get(mode==='full',true)
    if(mode==='reverse')await get(true,false)
    await verify()
    assert.equal(w.project.data.legend,mode==='tests'?'':'Текст')
    assert.equal(calls.includes('problem.package'),state==='unavailable')
    assert.equal(calls.filter(s=>s.includes('/')).length,6)
    calls.length=0
    await run('polygon')
    const report=await run('compareTests')
    assert.deepEqual(report.theirs,[])
    assert.equal(calls.filter(s=>s.includes('/')).length,state==='dirty'?6:0)
    assert.equal((await get(false,true)).kind,'existing')
  })
}

for(const failure of ['network','429','cancel','revision','corruption','access','space','truncated'])test('продолжение · '+failure,async t=>{
  const {w,start,get,verify,calls,item,opts,dir,events}=await fixture(t,'none')
  opts.intercept=(method,i)=>{
    if(method==='problem.testAnswer'&&i===2){
      if(failure==='cancel')w.cancelImport()
      if(failure==='429')return new Response(null,{status:429})
      if(failure==='truncated')return new Response('cut',{headers:{'Content-Length':'999'}})
      throw Error('network')
    }
  }
  await assert.rejects(get(false,true),/network|429|отмен|полностью/)
  assert.equal(w.project,undefined)
  assert.deepEqual(await fs.readdir(await w.library.ensureFolder(dir)),[])
  opts.intercept=undefined
  const next=start()
  calls.length=0
  if(failure==='revision')item.revision=item.workingCopyRevision=8
  if(failure==='access'){
    item.accessType='READ'
    await assert.rejects(get(false,true,next),/владел/)
    assert.deepEqual(calls,['problems.list'])
    return
  }
  if(failure==='corruption'){
    const cache=join(dir,'polygon-cache')
    const file=(await fs.readdir(cache))[0]
    await fs.writeFile(join(cache,file),'broken')
  }
  if(failure==='space'){
    const copy=fs.copyFile
    const mock=t.mock.method(fs,'copyFile',async(src,...args)=>{
      if(src.includes('polygon-cache'))throw Object.assign(Error('no space'),{code:'ENOSPC'})
      return copy(src,...args)
    })
    await assert.rejects(get(false,true,next),{code:'ENOSPC'})
    assert.equal(next.project,undefined)
    mock.mock.restore()
  }
  await get(false,true,next)
  await verify(next)
  const files=calls.filter(s=>s.includes('/'))
  assert.equal(files.length,failure==='revision'?6:failure==='corruption'?4:3)
  if(failure!=='revision')assert.ok(events.some(e=>/кеш|продолж/i.test(e.stage)))
})

test('отмена доимпорта после получения ответа сохраняет локальную задачу и предыдущий кеш',async t=>{
  const {w,get,dir,calls,start,verify}=await fixture(t,'none')
  await get(true,false)
  const {root}=w.project
  const local=join(root,'problem.json')
  const original=await fs.readFile(local)
  const stat=fs.stat
  const hook=t.mock.method(fs,'stat',async(path,...args)=>{
    if(String(path).endsWith(join('tests','02.a'))&&calls.at(-1)==='problem.testAnswer/2')w.cancelImport()
    return stat(path,...args)
  })
  await assert.rejects(get(false,true),/Загрузка отменена/)
  hook.mock.restore()
  assert.deepEqual(await fs.readFile(local),original)
  assert.equal((await w.status()).parts.tests,false)
  assert.equal(await w.store.testBase(root),undefined)
  await assert.rejects(fs.stat(join(root,'tests/01')),{code:'ENOENT'})
  const saved=await fs.readdir(join(dir,'polygon-cache'))
  assert.equal(saved.length,3)
  assert.ok(saved.every(name=>/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(name)))
  calls.length=0
  const next=start()
  await get(false,true,next)
  await verify(next)
  assert.deepEqual(calls.filter(s=>s.includes('/')),['problem.testAnswer/2','problem.testInput/3','problem.testAnswer/3'])
})

test('смена ревизии в ходе импорта останавливает публикацию',async t=>{
  const {get,item,opts,w}=await fixture(t)
  opts.intercept=method=>{if(method==='problem.tests')item.revision=item.workingCopyRevision=8}
  await assert.rejects(get(false,true),/измени/)
  assert.equal(w.project,undefined)
})

test('полный импорт откатывает папку при ошибке записи базы',async t=>{
  const {w,get,dir}=await fixture(t)
  w.store.bind=async()=>{throw Object.assign(Error('no space'),{code:'ENOSPC'})}
  await assert.rejects(get(true,true),{code:'ENOSPC'})
  assert.deepEqual(await fs.readdir(await w.library.ensureFolder(dir)),[])
})

test('неполный комплект ответов нельзя объявлять полным',async t=>{
  const {opts,dir,w,get}=await fixture(t)
  const file=join(dir,'incomplete.zip')
  await makeArchive(file,'<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit><tests><test sample="true"/><test/><test/></tests></testset></judging></problem>',
    {'tests/01.a':'3\n','tests/02':'2\n','tests/03':'3\n'})
  opts.intercept=async method=>method==='problem.package'?new Response(await fs.readFile(file)):undefined
  await assert.rejects(get(true,true),/ответ/)
  assert.equal(w.project,undefined)
})

test('ответ из отклонённой рабочей копии не переживает откат черновика',async t=>{
  const {item,opts,get,verify}=await fixture(t,'none')
  opts.intercept=(method,i)=>{
    if(method==='problem.testAnswer'&&i===2){
      item.modified=true
      return new Response('draft')
    }
  }
  await assert.rejects(get(false,true),/измени/)
  item.modified=false
  opts.intercept=undefined
  await get(false,true)
  await verify()
})

test('после удаления с пропуском номеров ZIP не меняет связь ответов с тестами',async t=>{
  const {get,w,data,calls}=await fixture(t)
  data['problem.tests'][2].index=5
  await get(false,true)
  assert.ok(calls.includes('problem.testAnswer/5'))
  assert.equal(await fs.readFile(join(w.project.root,'tests/03.a'),'utf8'),'answer5\n')
})

test('новый пакет Linux после импорта через API не создаёт изменений CRLF',async t=>{
  const {get,opts,data,run}=await fixture(t,'none')
  opts.intercept=(method,i)=>{
    if(method==='problem.testAnswer'&&i===1)return new Response('3\r\n')
  }
  await get(false,true)
  data['problem.packages']=[{id:31,revision:7,type:'linux',state:'READY'}]
  await run('polygon')
  assert.deepEqual((await run('compareTests')).theirs,[])
})

test('ошибка авторизации при проверке ресурсов не публикует неполное условие',async t=>{
  const {w,get,opts,calls}=await fixture(t)
  opts.intercept=method=>method==='problem.files'?Response.json({status:'FAILED'},{status:403}):undefined
  await assert.rejects(get(true,true),/403/)
  assert.equal(w.project,undefined)
  assert.equal(calls.filter(s=>s==='problem.files').length,1)
})

test('архив с ошибкой состава не остаётся источником следующего импорта',async t=>{
  const {opts,dir,w,get,verify}=await fixture(t)
  const file=join(dir,'short.zip')
  await makeArchive(file)
  opts.intercept=async method=>method==='problem.package'?new Response(await fs.readFile(file)):undefined
  await assert.rejects(get(false,true),/ZIP/)
  assert.equal(w.project,undefined)
  opts.intercept=undefined
  await get(false,true)
  await verify()
})

test('при потере авторизации 401 кеш недоступен',async t=>{
  const {get,opts,start,calls}=await fixture(t)
  opts.intercept=method=>{if(method==='problem.tests')throw Error('offline')}
  await assert.rejects(get(false,true),/offline/)
  calls.length=0
  opts.intercept=()=>Response.json({status:'FAILED'},{status:401})
  await assert.rejects(get(false,true,start()),/401/)
  assert.deepEqual(calls,['problems.list'])
})

test('кеш изолирует пользователя, ID и ревизию, удаляет старые данные и незавершённые копии',async t=>{
  const {PolygonCache}=require('../dist/polygonCache')
  const {dir}=await fixture(t)
  const cache=join(dir,'cache'),file=join(dir,'one'),dest=join(dir,'two')
  const source={id:5,revision:7,working:7,access:'OWNER',owner:'me',name:'test',modified:false}
  await fs.writeFile(file,'abc')
  await (await PolygonCache.open(cache,'key',source)).save('test',file)
  for(const [key,override] of [['key',{id:4}],['key2',{}],['key',{working:8,revision:8}]]){
    assert.equal(await (await PolygonCache.open(cache,key,{...source,...override})).restore('test',dest),false)
  }
  assert.equal(await PolygonCache.open(cache,'key',{...source,modified:true}),undefined)
  const old=join(cache,(await fs.readdir(cache))[0])
  await fs.utimes(old,0,0)
  await fs.writeFile(join(cache,'.part-'+require('node:crypto').randomUUID()),'x')
  await PolygonCache.open(cache,'key',source)
  assert.deepEqual(await fs.readdir(cache),[])
})

test('пакет Windows, IDE и повторная сверка без повторной загрузки архива',async t=>{
  const {w,get,run,verify,data,calls}=await fixture(t)
  data['problem.packages'][0].type='windows'
  await get(false,true)
  await verify()
  await fs.writeFile(join(w.project.root,'tests/02.a'),'IDE')
  await run('polygon')
  for(let i=0;i<2;i++){
    const report=await run('compareTests')
    assert.ok(report.mine.length)
    assert.deepEqual(report.theirs,[])
  }
  assert.equal(await fs.readFile(join(w.project.root,'tests/02.a'),'utf8'),'IDE')
  assert.equal(calls.filter(s=>s==='problem.package').length,1)
  assert.ok(!calls.some(s=>s.includes('/')))
})

test('пустой набор при отсутствии пакета не вызывает чтение пар и не считается удалением',async t=>{
  const {w,get,run,data,calls}=await fixture(t,'none',0)
  data['problem.viewTestGroup']=[]
  await get(false,true)
  assert.deepEqual((await w.store.testBase(w.project.root)).files,[])
  await run('polygon')
  const comparison=await run('compareTests')
  assert.deepEqual(comparison.mine,[])
  assert.deepEqual(comparison.theirs,[])
  assert.ok(!calls.some(s=>s.includes('/')))
})
