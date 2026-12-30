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
    const override=await opts.intercept?.(method,i,signal,body)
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

const programsOnly={statement:false,tests:false,programs:true}
const everything={statement:true,tests:true,programs:true}
const {readPrograms,previewProgram}=require('../dist/programs')
const {readMaterials}=require('../dist/materials')
async function programs(t,state='none'){
  const f=await fixture(t,state,1)
  const {opts,data}=f
  const files={
    'resource/lib/testlib.h':Buffer.from('header\r\n'),
    'source/gen.cpp':Buffer.from('generator\r\n'),
    'source/check.cpp':Buffer.from('checker'),
    'source/val.cpp':Buffer.from('validator'),
    'source/val2.cpp':Buffer.from('second'),
    'aux/data.bin':Buffer.from([255,0,13,10]),
    'solution/main.cpp':Buffer.from('solution\r\n'),
    'solution/slow.cpp':Buffer.from('slow')
  }
  const list=type=>Object.entries(files).filter(([name])=>name.startsWith(type+'/')).map(([path,b])=>({
    name:path.slice(type.length+1),length:b.length,modificationTimeSeconds:123,
    ...(['solution','source'].includes(type)&&{sourceType:'cpp.g++17'}),
    ...(type==='solution'&&{tag:path.endsWith('main.cpp')?'MA':'WA',extraTags:{A:'TL'}})
  }))
  const resourceFiles=list('resource')
  resourceFiles[0].resourceAdvancedProperties={forTypes:'java.*;cpp.*',main:false,stages:['COMPILE','RUN'],assets:['SOLUTION']}
  Object.assign(data,{
    'problem.files':{resourceFiles,sourceFiles:list('source'),auxFiles:list('aux')},
    'problem.solutions':list('solution'),'problem.checker':'check.cpp','problem.validator':'val.cpp',
    'problem.extraValidators':['val2.cpp'],'problem.interactor':null,
    'problem.checkerTests':[{index:1,input:'x',answer:'a',output:'b',expectedVerdict:'WRONG_ANSWER'}],
    'problem.validatorTests':[{index:1,input:'x',expectedVerdict:'VALID'}],
    'problem.materials':[{name:'samples',publishStrategy:'NONE',items:[{type:'AUX_FILES',names:['data.bin']}]}]
  })
  data['problem.info'].runTwice=true
  const views=[]
  opts.intercept=(method,i,signal,body)=>{
    if(!['problem.viewFile','problem.viewSolution'].includes(method))return
    const path=(method==='problem.viewFile'?body.get('type'):'solution')+'/'+body.get('name')
    assert.ok(files[path],path)
    views.push(path)
    return opts.view?.(path,views.length)??new Response(files[path])
  }
  return {...f,files,views}
}
test('программы · неинтерактивная задача не поддерживает problem.interactor',async t=>{
  const {run,data,calls,w,opts}=await programs(t)
  data['problem.info'].interactive=false
  const intercept=opts.intercept
  opts.intercept=(method,...args)=>method==='problem.interactor'
    ?Response.json({status:'FAILED',comment:'problem: Problem is not interactive'},{status:400}):intercept(method,...args)
  await run('download',programsOnly)
  assert.ok(!calls.includes('problem.interactor'))
  const {raw}=await readMaterials(w.project.root)
  assert.equal(JSON.parse(raw).workingCopy.interactor,null)
})

test('программы · интерактор проверяется повторно, отказ API не скрывается',async t=>{
  const {run,data,calls,w,opts}=await programs(t)
  data['problem.info'].interactive=true
  data['problem.interactor']='gen.cpp'
  const intercept=opts.intercept
  opts.intercept=(method,...args)=>method==='problem.interactor'
    ?Response.json({status:'FAILED',comment:'Access denied'},{status:400}):intercept(method,...args)
  await assert.rejects(run('download',programsOnly),/problem.interactor · HTTP 400/)
  assert.equal(w.project,undefined)
  opts.intercept=intercept
  calls.length=0
  await run('download',programsOnly)
  assert.equal(calls.filter(s=>s==='problem.interactor').length,2)
  const catalog=await readPrograms(w.project.root)
  assert.ok(catalog.programs.some(p=>p.role==='interactor'&&p.path==='files/gen.cpp'))
})

test('программы · размер с CRLF в списке, байты LF из API и повтор из кеша',async t=>{
  const {w,start,run,views,files,opts}=await programs(t)
  const raw=new Map(['resource/lib/testlib.h','source/gen.cpp','solution/main.cpp'].map(path=>
    [path,Buffer.from(files[path].toString().replaceAll('\r\n','\n'))]))
  opts.view=path=>{
    if(path==='solution/slow.cpp')throw Error('network')
    if(raw.has(path))return new Response(raw.get(path),{headers:{'Content-Type':'text/plain;charset=UTF-8'}})
  }
  await assert.rejects(run('download',programsOnly),/network/)
  assert.equal(w.project,undefined)
  const next=start()
  views.length=0
  opts.view=undefined
  await run('download',programsOnly,next)
  assert.deepEqual(views,['solution/slow.cpp'])
  const {paths,raw:json}=await readMaterials(next.project.root)
  const index=JSON.parse(json)
  for(const [key,bytes] of raw){
    const path=key.replace(/^solution\//,'solutions/').replace(/^(source|resource)\//,'files/')
    assert.equal(index.files.find(f=>f.path===path).polygon.length,bytes.length+1)
    assert.deepEqual(await fs.readFile(paths.get(path)),bytes)
  }
})

test('программы · отказ при обрыве, неверном размере двоичных данных или смешанных переводах строк',async t=>{
  const {run,opts,w,data}=await programs(t)
  const source=data['problem.files'].sourceFiles[0]
  for(const [bytes,headers] of [
    ['строка\n',{'Content-Length':'999'}],['a\n',{'Content-Type':'application/octet-stream'}],
    ['a\0\n',{}],[Buffer.from([255,10]),{}],['a\r\nb\n',{}],['abc',{}]
  ]){
    source.length=Buffer.byteLength(bytes)+1
    opts.view=path=>path==='source/gen.cpp'?new Response(bytes,{headers:{'Content-Type':'text/plain',...headers}}):undefined
    await assert.rejects(run('download',programsOnly),/полностью/)
    assert.equal(w.project,undefined)
  }
})

test('программы · несовпадение SHA-256 при перепроверке LF не попадает в кеш',async t=>{
  const {run,opts,w,data,views}=await programs(t)
  data['problem.files'].sourceFiles[0].length=3
  let count=0
  opts.view=path=>path==='source/gen.cpp'?new Response(++count===1?'a\n':'b\n'):undefined
  await assert.rejects(run('download',programsOnly),/Файл изменился/)
  assert.equal(w.project,undefined)
  views.length=0
  await run('download',programsOnly)
  assert.equal(views.filter(path=>path==='source/gen.cpp').length,2)
  assert.equal(await fs.readFile(join(w.project.root,'polygon/materials/files/gen.cpp'),'utf8'),'b\n')
})

for(const state of ['none','old','dirty'])test('программы без ZIP · '+state,async t=>{
  const {run,w,files,views,calls,data}=await programs(t,state)
  data['problem.tests'][0].index=7
  await run('download',programsOnly)
  const {root}=w.project
  assert.ok(!calls.includes('problem.package')&&!calls.includes('problem.statements')&&!calls.some(s=>s.includes('/')))
  assert.equal(views.length,Object.keys(files).length)
  assert.equal(calls.filter(s=>s==='problem.files').length,2)
  assert.equal(await w.store.testBase(root),undefined)
  const count=calls.length
  const catalog=await readPrograms((await openProject(root)).root)
  const {raw,paths}=await readMaterials(root)
  const index=JSON.parse(raw)
  assert.equal(index.workingCopy.commands[0].index,7)
  assert.equal(index.workingCopy.commands[0].position,1)
  assert.equal(index.workingCopy.script,'gen 1 > 7')
  assert.equal(index.workingCopy.info.runTwice,true)
  assert.equal(index.workingCopy.checkerTests[0].answer,'a')
  assert.equal(index.workingCopy.materials[0].name,'samples')
  assert.equal(index.files.find(f=>f.path==='solutions/main.cpp').polygon.extraTags.A,'TL')
  for(const [key,value] of Object.entries(files)){
    const path=key.replace('aux/', 'auxiliary/').replace(/^solution\//,'solutions/').replace(/^(source|resource)\//,'files/')
    assert.equal(paths.get(path),join(root,'polygon/materials',path))
    assert.deepEqual(await fs.readFile(paths.get(path)),value)
  }
  assert.deepEqual(catalog.programs.map(p=>p.role).sort(),['checker','generator','solution','solution','validator','validator'])
  const view=await previewProgram(root,'solutions/main.cpp')
  assert.equal(view.assigned[0].tag,'main')
  assert.deepEqual(view.dependencies[0].stages,['compile','run'])
  assert.deepEqual(catalog.diagnostics,[])
  assert.equal(calls.length,count)
})
test('материалы отключены и доимпортированы из кеша ZIP без замены локальных правок',async t=>{
  const {w,run,calls,start}=await programs(t,'READY')
  await run('download',{...everything,programs:false})
  const {root}=w.project
  assert.equal(await readMaterials(root),undefined)
  assert.ok(!(await fs.readdir(root)).some(n=>n.endsWith('.zip')))
  await fs.writeFile(join(root,'tests/01'),'IDE')
  const ws=start()
  await run('download',programsOnly,ws)
  assert.equal(await fs.readFile(join(root,'tests/01'),'utf8'),'IDE')
  const file=join(root,'polygon/materials/solutions/main.cpp')
  assert.equal(await fs.readFile(file,'utf8'),'code')
  await fs.writeFile(file,'changed')
  await run('download',programsOnly,ws)
  assert.equal(await fs.readFile(file,'utf8'),'changed')
  assert.equal(calls.filter(s=>s==='problem.package').length,1)
  assert.ok(!calls.includes('problem.viewSolution'))
})

for(const failure of ['network','429','cancel','short','long','revision','assignment','list','owner','script']){
  test('программы · отказ и повтор после перезапуска · '+failure,async t=>{
    const {w,start,run,views,opts,item,data,dir}=await programs(t)
    opts.view=(path,i)=>{
      if(i<3)return
      if(failure==='network')throw Error('network')
      if(failure==='429')return new Response(null,{status:429})
      if(failure==='cancel')w.cancelImport()
      if(failure==='short')return new Response('cut')
      if(failure==='long')return new Response('wrong length')
      if(failure==='revision')item.revision=item.workingCopyRevision=8
      if(failure==='owner')item.accessType='READ'
      if(failure==='assignment')data['problem.checker']='val.cpp'
      if(failure==='list')data['problem.files'].sourceFiles[0].modificationTimeSeconds=124
      if(failure==='script')data['problem.tests'][0].scriptLine='gen changed'
    }
    await assert.rejects(run('download',programsOnly),/network|429|отмен|полностью|размер|измени/)
    assert.equal(w.project,undefined)
    assert.deepEqual(await fs.readdir(await w.library.ensureFolder(dir)),[])
    opts.view=undefined
    const next=start()
    views.length=0
    if(failure==='owner'){
      await assert.rejects(run('download',programsOnly,next),/владел/)
      assert.equal(views.length,0)
      return
    }
    await run('download',programsOnly,next)
    assert.equal((await readMaterials(next.project.root)).paths.size,8)
    if(['network','short','long','429'].includes(failure))assert.equal(views.length,6)
    if(['revision','list','script','assignment'].includes(failure))assert.equal(views.length,8)
  })
}
test('программы · снятие 429 на viewSolution, нет MA и нет ответов',async t=>{
  const {run,w,data,opts,calls,events}=await programs(t)
  data['problem.solutions'].shift()
  data['problem.tests'][0].outputForStatement='3\n'
  let limited=false
  opts.view=path=>{
    if(!limited&&path.startsWith('solution/')){
      limited=true
      return new Response(null,{status:429,headers:{'Retry-After':'2'}})
    }
  }
  const state=await run('download',everything)
  assert.match(state.warning,/нет основного решения/)
  assert.equal(calls.filter(s=>s==='problem.viewSolution').length,2)
  assert.ok(events.some(e=>e.stage.includes('429')))
  assert.ok(!calls.some(s=>s.startsWith('problem.testAnswer')))
  assert.ok(!(await fs.readdir(join(w.project.root,'tests'))).includes('01.a'))
  assert.equal((await readPrograms(w.project.root)).programs.find(p=>p.role==='solution').tag,'wrong-answer')
})
test('программы · доимпорт с тестами откатывается при отказе привязки и сохраняет локальный файл',async t=>{
  const {run,w,views}=await programs(t)
  await run('download',{statement:true,tests:false,programs:false})
  const {root}=w.project
  const bind=t.mock.method(w.store,'bind',async()=>{throw Error('disk')})
  await assert.rejects(run('download',everything),/disk/)
  bind.mock.restore()
  assert.equal(await readMaterials(root),undefined)
  assert.equal(await w.store.testBase(root),undefined)
  assert.deepEqual((await w.status()).parts,{statement:true,tests:false,programs:false})
  const path=join(root,'polygon/materials/files')
  await fs.mkdir(path,{recursive:true})
  await fs.writeFile(join(path,'gen.cpp'),'IDE')
  views.length=0
  await assert.rejects(run('download',everything),/локальные материалы/)
  assert.equal(views.length,0)
  assert.equal(await fs.readFile(join(path,'gen.cpp'),'utf8'),'IDE')
})
test('программы · конфликт имени до загрузки и отмена выбора',async t=>{
  const {w,run,views,data}=await programs(t)
  const list=data['problem.files'].sourceFiles
  list.push({...list[0],name:'GEN.cpp'})
  await assert.rejects(run('download',programsOnly),/GEN.cpp/)
  w.chooseName=async()=>undefined
  await assert.rejects(run('download',programsOnly),/отмен/)
  assert.deepEqual(views,[])
})
test('программы · при изменении staged-файла той же длины откатывается весь проект',async t=>{
  const {run,w,dir}=await programs(t)
  const create=w.createLocal.bind(w)
  w.createLocal=async(...args)=>{
    const staged=args[2].materials.entries.get('solutions/main.cpp')
    await fs.writeFile(staged.source,Buffer.alloc(staged.size))
    return create(...args)
  }
  await assert.rejects(run('download',everything),/изменился/)
  assert.deepEqual(await fs.readdir(await w.library.ensureFolder(dir)),[])
})
test('программы · доимпорт условия и тестов сохраняет IDE, повторная сверка без различий',async t=>{
  const {run,w,views}=await programs(t,'dirty')
  await run('download',programsOnly)
  const file=join(w.project.root,'polygon/materials/solutions/main.cpp')
  await fs.writeFile(file,'IDE')
  views.length=0
  await run('download',everything)
  assert.equal(await fs.readFile(file,'utf8'),'IDE')
  assert.deepEqual(views,[])
  assert.deepEqual((await w.status()).parts,everything)
  await run('polygon')
  const result=await run('compareTests')
  assert.deepEqual(result.mine,[])
  assert.deepEqual(result.theirs,[])
})
test('программы · каталог и SHA-256 всех материалов совпадают с эквивалентным ZIP',async t=>{
  const {run,dir,w,files}=await programs(t)
  await run('download',everything)
  const xml='<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit>'+
    '<tests><test method="generated" cmd="gen 1" sample="true"/></tests></testset></judging>'+
    '<files><resources><file path="files/lib/testlib.h" for-type="java.*;cpp.*"><stages><stage name="compile"/><stage name="run"/></stages>'+
    '<assets><asset name="solution"/></assets></file></resources><executables><executable><source path="files/gen.cpp" type="cpp.g++17"/>'+
    '</executable></executables></files><assets><checker><source path="files/check.cpp" type="cpp.g++17"/></checker>'+
    '<validators><validator><source path="files/val.cpp" type="cpp.g++17"/></validator><validator><source path="files/val2.cpp" type="cpp.g++17"/></validator></validators>'+
    '<solutions><solution tag="main"><source path="solutions/main.cpp" type="cpp.g++17"/></solution>'+
    '<solution tag="wrong-answer"><source path="solutions/slow.cpp" type="cpp.g++17"/></solution></solutions></assets></problem>'
  const zip=join(dir,'same.zip'),copy=join(dir,'same')
  await makeArchive(zip,xml,{'tests/01.a':'3\n',...Object.fromEntries(Object.entries(files).map(([name,value])=>[
    name.replace(/^solution\//,'solutions/').replace(/^(source|resource)\//,'files/').replace(/^aux\//,'auxiliary/'),value]))})
  const archive=await require('../dist/archive').readArchive(zip)
  await require('../dist/project').createProject(copy,archive.data,undefined,archive.tests)
  async function hashes(root){
    const {paths}=await readMaterials(root)
    const {programs,commands,resources}=await readPrograms(root)
    const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
    const result={metadata:hash(JSON.stringify({programs,commands,resources}))}
    for(const [name,path] of paths)result[name]=hash(await fs.readFile(path))
    return result
  }
  assert.deepEqual(await hashes(w.project.root),await hashes(copy))
})

test('программы · старая привязка без parts сохраняет снимок тестов и правки условия',async t=>{
  const {w,dir,run}=await programs(t)
  await run('download',{...everything,programs:false})
  const {root}=w.project
  const snapshot=await w.store.testBase(root)
  const file=join(dir,'versions',require('../dist/versions').hash(root),'polygon.json')
  const binding=JSON.parse(await fs.readFile(file))
  delete binding.parts
  await fs.writeFile(file,JSON.stringify(binding))
  assert.equal((await w.status()).programsMissing,true)
  await w.handle('save',{draft:{...w.project.data,legend:'Правка'}})
  await run('download',programsOnly)
  assert.deepEqual(await w.store.testBase(root),snapshot)
  assert.deepEqual((await w.status()).parts,everything)
  assert.equal((await openProject(root)).data.legend,'Правка')
  assert.equal((await w.status()).statement,true)
})

test('программы · только файлы из актуального ZIP не требуют разбора условия',async t=>{
  const {w,run,opts,dir,calls}=await programs(t,'READY')
  const zip=join(dir,'files.zip')
  await makeArchive(zip,undefined,{'statement-sections/russian/legend.tex':Buffer.from([255]),'files/lib.h':'lib'})
  opts.intercept=async method=>method==='problem.package'?new Response(await fs.readFile(zip)):undefined
  await run('download',programsOnly)
  assert.equal(await fs.readFile(join(w.project.root,'polygon/materials/files/lib.h'),'utf8'),'lib')
  assert.ok(!calls.includes('problem.statements')&&!calls.includes('problem.viewFile'))
})

test('программы · конфликт пропущенных файлов ZIP не мешает загрузить условие и тесты',async t=>{
  const {w,run,opts,dir}=await programs(t,'READY')
  const zip=join(dir,'collision.zip')
  const xml='<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit>'+
    '<tests><test method="generated" cmd="gen 1" sample="true"/></tests></testset></judging></problem>'
  await makeArchive(zip,xml,{'tests/01.a':'3\n','files/gen.cpp':'1','files/GEN.cpp':'2'})
  opts.intercept=async method=>method==='problem.package'?new Response(await fs.readFile(zip)):undefined
  await run('download',{...everything,programs:false})
  assert.equal(await readMaterials(w.project.root),undefined)
  await assert.rejects(run('download',programsOnly),/GEN.cpp/)
  assert.equal(w.project.data.legend,'Текст')
})

test('программы · общие запросы тестов и файлов в черновике не дублируются',async t=>{
  const {w,run,calls,data}=await programs(t,'dirty')
  data['problem.checker']='std::ncmp.cpp'
  await run('download',everything)
  for(const name of ['tests','script','solutions','files'])
    assert.equal(calls.filter(s=>s==='problem.'+name).length,2,name)
  const {diagnostics}=await readPrograms(w.project.root)
  assert.match(diagnostics.join(' '),/std::ncmp.cpp/)
  assert.equal(JSON.parse((await readMaterials(w.project.root)).raw).files[0].kind,'resource')
})

test('программы · после смены ревизии нельзя дополнить старые программы новыми тестами',async t=>{
  const {w,run,item}=await programs(t)
  await run('download',programsOnly)
  item.revision=item.workingCopyRevision=8
  await assert.rejects(run('download',everything),/ревизи/i)
  assert.equal(await w.store.testBase(w.project.root),undefined)
})

test('программы · после сбоя в черновике не используем старые байты при том же размере',async t=>{
  const {w,run,views,opts,files,start}=await programs(t,'dirty')
  opts.view=path=>path==='solution/main.cpp'?new Response(null,{status:403}):undefined
  await assert.rejects(run('download',programsOnly),/main.cpp/)
  assert.equal(w.project,undefined)
  opts.view=undefined
  files['source/gen.cpp'].fill(65)
  const next=start()
  await run('download',programsOnly,next)
  assert.equal(views.filter(s=>s==='source/gen.cpp').length,2)
  assert.deepEqual(await fs.readFile(join(next.project.root,'polygon/materials/files/gen.cpp')),files['source/gen.cpp'])
})
test('программы · условие, тесты и материалы в два этапа используют один ZIP',async t=>{
  const {w,run,calls}=await programs(t,'READY')
  await run('download',{statement:true,tests:false,programs:false})
  await run('download',everything)
  assert.equal(calls.filter(s=>s==='problem.package').length,1)
  assert.equal(calls.filter(s=>s==='problem.packages').length,1)
  assert.equal(calls.filter(s=>s==='problem.viewSolution'||s==='problem.viewFile').length,0)
  assert.equal(await fs.readFile(join(w.project.root,'polygon/materials/solutions/main.cpp'),'utf8'),'code')
  assert.deepEqual((await w.status()).parts,everything)
})

test('программы · повреждённый материал не остаётся в кеше после отката ZIP',async t=>{
  const {w,dir,opts,run,calls}=await programs(t,'READY')
  const file=join(dir,'damaged.zip')
  await makeArchive(file,undefined,{'solutions/main.cpp':'code'})
  const damaged=await fs.readFile(file)
  const central=damaged.lastIndexOf('solutions/main.cpp')-46
  assert.equal(damaged.readUInt32LE(central),0x02014b50)
  damaged[central+16]^=1
  opts.intercept=method=>method==='problem.package'?new Response(damaged):undefined
  await assert.rejects(run('download',programsOnly),/Повреждён файл/)
  assert.equal(w.project,undefined)
  opts.intercept=undefined
  await run('download',programsOnly)
  assert.equal(calls.filter(s=>s==='problem.package').length,2)
  assert.equal(await fs.readFile(join(w.project.root,'polygon/materials/solutions/main.cpp'),'utf8'),'code')
})
