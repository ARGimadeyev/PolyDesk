const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {mergeFields, changes, resolveFields, Storage} = require('../dist/versions')
const {createProject,saveProject,openProject} = require('../dist/project')
const {readArchive} = require('../dist/archive')
const {Polygon, signed, pushChanges} = require('../dist/polygon')
const base = {title:'Пример',legend:'one\ntwo\nthree\n',input:'A',output:'B',notes:'',timeLimitMs:1000,memoryLimitMb:256}
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PolyDesk версия '))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  return dir
}
test('независимые изменения в полях и строках, конфликт и явный выбор',()=>{
  const a={...base,legend:'A\ntwo\nthree\n',title:'наш',timeLimitMs:1500}
  const b={...base,legend:'one\ntwo\nB\n',title:'их',notes:'новое'}
  const m=mergeFields(base,a,b)
  assert.deepEqual(m.conflicts,['title'])
  assert.throws(()=>resolveFields(m,{}))
  assert.deepEqual(resolveFields(m,{title:'other'}),{...a,title:'их',notes:'новое',legend:'A\ntwo\nB\n'})
  assert.deepEqual(mergeFields(null,a,b).conflicts.sort(),['legend','notes','timeLimitMs','title'])
  assert.equal(mergeFields(base,{...a,legend:'x'},{...b,legend:'y'}).conflicts.includes('legend'),true)
  assert.equal(changes(base,a).find(d=>d.key==='title').lines[0].removed,true)
})
test('импорт, сохранение всех секций, история и база обмена независимы от автосохранений',async t=>{
  const dir=await temp(t), root=path.join(dir,'тест')
  const store=new Storage(path.join(dir,'профиль'))
  const p=await createProject(root,{...base,examples:[{input:'a',output:'b'}]})
  assert.equal(p.data.input,'A')
  assert.equal(p.data.examples[0].input,'a')
  await store.record(root,p.data,'Начало')
  await store.bind(root,'user/123',base)
  await saveProject(p,{...base,notes:'Правка'})
  const saved=await openProject(root)
  assert.equal(saved.data.notes,'Правка')
  await store.record(root,saved.data,'Авто')
  await store.record(root,saved.data,'Авто')
  const list=await store.list(root)
  assert.equal(list.length,2)
  assert.deepEqual(await store.version(root,list[1].id),base)
  assert.deepEqual(await store.common(root,'user/123'),{data:base,revision:null})
  assert.equal(await store.common(root,'other/123'),null)
  await assert.rejects(store.version(root,'../secret'))
})
test('подпись кодирует параметры только после подписания',()=>{
  const args=signed('problem.saveStatement',{legend:'текст + &=',lang:'russian'},'key','secret',123,'abcdef')
  const hash=require('node:crypto').createHash('sha512').update('abcdef/problem.saveStatement?apiKey=key&lang=russian&legend=текст + &=&time=123#secret').digest('hex')
  assert.equal(args.get('apiSig'),'abcdef'+hash)
  assert.equal(args.get('legend'),'текст + &=')
  assert.ok(!args.toString().includes('secret'))
})
test('отправка только изменённых полей, сверка до и после, отказ при изменении копии',async()=>{
  const snapshot={id:123,name:'demo',owner:'teacher',access:'WRITE',revision:3,working:3,modified:false,data:base}
  let remote=snapshot
  const calls=[]
  const api={read:async()=>remote,call:async(method,args)=>{
    calls.push([method,args])
    remote={...remote,modified:true,data:{...base,legend:args.legend}}
  }}
  const updated={...base,legend:'текст'}
  await pushChanges(api,snapshot,updated)
  assert.deepEqual(calls,[['problem.saveStatement',{problemId:'123',lang:'russian',legend:'текст'}]])
  await assert.rejects(pushChanges(api,snapshot,updated))
  assert.equal(calls.length,1)
  await assert.rejects(pushChanges(api,{...remote,access:'READ'},base))
  assert.equal(calls.length,1)
})
test('ZIP Polygon из локального образца', {skip:!process.env.POLYDESK_ZIP}, async()=>{
  const result=await readArchive(process.env.POLYDESK_ZIP)
  assert.ok(result.data.title.length && result.data.legend.length)
  assert.ok(result.data.memoryLimitMb>0)
  assert.ok(Array.isArray(result.data.examples))
  assert.ok(result.revision===null || result.revision>0)
})
const {makeArchive}=require('./archive.cjs')
test('ZIP с CRLF, лимитами и примером, запрет DTD, исходный файл не изменяется',async t=>{
  const dir=await temp(t),file=path.join(dir,'задача.zip')
  await makeArchive(file)
  const before=await fs.readFile(file)
  const {data,revision}=await readArchive(file)
  assert.equal(revision,7)
  assert.equal(data.legend,'Первая\nСередина\nПоследняя')
  assert.equal(data.memoryLimitMb,128)
  assert.deepEqual(data.examples,[{input:'1 2\n',output:'3\n'}])
  assert.deepEqual(await fs.readFile(file),before)
  assert.deepEqual(await fs.readdir(dir),['задача.zip'])
  await makeArchive(file,'<!DOCTYPE problem><problem/>')
  await assert.rejects(readArchive(file),/problem.xml/)
})
test('доступ к API только по HTTPS, ключ и PIN не попадают в адрес или текст ошибки',async t=>{
  const requests=[]
  t.mock.method(global,'fetch',async(url,params)=>{
    requests.push({url,params})
    const method=url.split('/').pop()
    const result={
      'problems.list':[{id:123,name:'demo',owner:'me',revision:4,workingCopyRevision:4,accessType:'WRITE',modified:false}],
      'problem.info':{timeLimit:1000,memoryLimit:256},
      'problem.statements':{russian:{name:'Пример',legend:'one\r\ntwo\r\nthree\r\n',input:'A',output:'B',notes:''}}
    }[method]
    return Response.json({status:'OK',result})
  })
  const api=new Polygon({id:'123',key:'testkey',secret:'testsecret',pin:'1234'})
  assert.deepEqual((await api.read()).data,base)
  assert.equal(requests.length,4)
  for(const {url,params} of requests){
    assert.match(url,/^https:\/\/polygon\.codeforces\.com\/api\/[a-z.]+$/i)
    assert.equal(params.method,'POST')
    assert.equal(params.redirect,'error')
    assert.equal(params.body.has('pin'),!url.endsWith('problems.list'))
    assert.ok(!params.body.toString().includes('testsecret'))
  }
})
test('частичная запись не повторяется после потери ответа',async()=>{
  const remote={id:123,owner:'me',name:'demo',revision:1,working:1,modified:false,access:'WRITE',data:base}
  let count=0
  const api={read:async()=>remote,call:async()=>{count++;throw Error('timeout')}}
  await assert.rejects(pushChanges(api,remote,{...base,title:'Другое',timeLimitMs:2000}),/не подтверждена/)
  assert.equal(count,1)
})
test('черновики без папки переживают перезапуск, новый ввод обновляет одну запись',async t=>{
  const dir=await temp(t)
  const storage=new Storage(dir)
  const draft={...base,title:'',legend:'Только начал'}
  const id=await storage.writeDraft(undefined,draft)
  await storage.writeDraft(id,{...draft,legend:'Продолжил'})
  const restarted=new Storage(dir)
  const rows=await restarted.drafts()
  assert.equal(rows.length,1)
  assert.equal((await restarted.readDraft(id)).legend,'Продолжил')
  await assert.rejects(restarted.readDraft('../versions'))
  await restarted.clearDraft(id)
  assert.equal((await restarted.drafts()).length,0)
})
test('изменение того же черновика без смены ревизии блокирует отправку до первого запроса записи', async()=>{
  const plan={id:123,name:'demo',owner:'me',revision:4,working:4,access:'WRITE',modified:true,data:base}
  let written=false
  const api={read:async()=>({...plan,data:{...base,notes:'Правка на сайте'}}),call:async()=>{written=true}}
  await assert.rejects(pushChanges(api,plan,{...base,title:'Изменено'}),/новые правки/)
  assert.equal(written,false)
})
test('два запроса записи разделены проверкой, неподдерживаемые поля не отправляются',async()=>{
  let state={id:123,name:'demo',owner:'me',revision:4,working:4,access:'WRITE',modified:false,data:base}
  const actions=[]
  const api={read:async()=>{actions.push('read');return state},call:async(method,params)=>{
    actions.push(method)
    if(method==='problem.saveStatement'){
      assert.deepEqual(params,{problemId:'123',lang:'russian',input:'Новый ввод'})
      state={...state,modified:true,data:{...state.data,input:params.input}}
    }else{
      assert.deepEqual(params,{problemId:'123',timeLimit:'1500'})
      state={...state,data:{...state.data,timeLimitMs:Number(params.timeLimit)}}
    }
  }}
  await pushChanges(api,state,{...base,input:'Новый ввод',timeLimitMs:1500})
  assert.deepEqual(actions,['read','problem.saveStatement','read','problem.updateInfo','read'])
})

test('правки относительно общей версии, в том числе одинаковые и без базы',()=>{
  const {origins}=require('../dist/versions')
  const mine={...base,legend:base.legend+'моя строка\n',title:'вместе'}
  const other={...base,notes:'на сайте',title:'вместе'}
  const review=origins(base,mine,other)
  assert.deepEqual(review.mine.map(d=>d.key),['title','legend'])
  assert.deepEqual(review.theirs.map(d=>d.key),['title','notes'])
  assert.equal(review.mine[1].lines.find(l=>l.added).value,'моя строка\n')
  assert.equal(origins(null,mine,other),null)
})
test('итоговый diff сравнивает каждое место записи с результатом выбора',()=>{
  const {effects}=require('../dist/versions')
  const local={...base,legend:base.legend+'моя строка\n',title:'мой'}
  const remote={...base,title:'сайт',notes:'примечание'}
  const m=mergeFields(base,local,remote)
  assert.throws(()=>effects(m,{},base,['legend']),/Выберите/)
  const push=effects(m,{title:'other'},base,['legend'])
  assert.deepEqual(push.server.map(d=>d.key),['legend'])
  assert.equal(push.server[0].lines.find(l=>l.added).value,'моя строка\n')
  assert.deepEqual(push.disk.map(d=>d.key),['title','legend','notes'])
  assert.deepEqual(push.editor.map(d=>d.key),['title','notes'])
  assert.equal(push.result.title,'сайт')
  const pull=effects(m,{title:'local'},local)
  assert.deepEqual(pull.server,[])
  assert.deepEqual(pull.disk.map(d=>d.key),['notes'])
  assert.equal(pull.result.title,'мой')
  assert.deepEqual(effects(mergeFields(base,base,remote),{},base).server,[])
  assert.deepEqual(effects(mergeFields(base,local,base),{},local).disk,[])
})
test('причина недоступности Push соответствует реальному запрету отправки',async()=>{
  const {pushBlock}=require('../dist/polygon')
  const r={revision:2,working:2,access:'WRITE',data:base}
  assert.equal(pushBlock(r),'')
  assert.equal(pushBlock({...r,access:'OWNER'}),'')
  for(const [patch,re] of [[{access:'READ'},/WRITE/],[{working:1},/Update working copy/],
    [{working:0},/неизвестна/i],[{revision:undefined},/неизвестна/i],[{working:3},/не совпадают/]]) {
    const blocked={...r,...patch}
    assert.match(pushBlock(blocked),re)
    await assert.rejects(pushChanges({},blocked,base),re)
  }
})
test('добавление строки после текста без перевода не удаляет прежнюю строку',()=>{
  const delta=(a,b)=>changes({...base,legend:a},{...base,legend:b})[0].lines
  const lines=delta('Раз','Раз\nДва\nТри')
  assert.equal(lines.some(l=>l.removed),false)
  assert.equal(lines.find(l=>l.added).value,'Два\nТри\n')
  assert.equal(delta('Раз','Раз\n').find(l=>l.added).value,'\n')
})
test('недопустимые новые лимиты блокируют уже предварительную проверку Push',async()=>{
  const {pushBlock}=require('../dist/polygon')
  const r={revision:1,working:1,access:'OWNER',data:base}
  for(const [patch,re] of [[{timeLimitMs:251},/шагом 50/],[{memoryLimitMb:1025},/1024/]]) {
    const target={...base,...patch}
    assert.match(pushBlock(r,target),re)
    await assert.rejects(pushChanges({},r,target),re)
    assert.equal(pushBlock({...r,data:target},target),'')
  }
})
test('состояние синхронизации: Push только поверх известной актуальной базы',()=>{
  const {syncStatus}=require('../dist/polygon')
  const common={data:base,revision:7}
  const local={...base,legend:'Правка на ноутбуке'}
  const server={working:7,revision:7,access:'WRITE',data:base}
  const site={...server,data:{...base,notes:'Правка в Polygon'}}
  const status=(b,l,r)=>{const s=syncStatus(b,l,r);return [s.pull,s.push]}
  assert.deepEqual(status(common,base,server),[false,false])
  assert.deepEqual(status(common,local,server),[false,true])
  assert.deepEqual(status(common,base,site),[true,false])
  assert.deepEqual(status(common,local,site),[true,false])
  assert.deepEqual(status(common,local,{...server,working:8,revision:8}),[true,false])
  assert.deepEqual(status(common,local,{...server,revision:8}),[false,false])
  assert.deepEqual(status(common,local,{...server,access:'READ'}),[false,false])
  assert.deepEqual(status({data:base,revision:null},local,server),[true,false])
  assert.deepEqual(status(null,local,server),[true,false])
  const merged=resolveFields(mergeFields(base,local,site.data),{})
  assert.deepEqual(status({data:site.data,revision:7},merged,site),[false,true])
  assert.deepEqual(changes(site.data,merged).map(d=>d.key),['legend'])
})
test('ревизия общей версии переживает перезапуск, старая база без номера читается',async t=>{
  const dir=await temp(t)
  const store=new Storage(dir)
  await store.bind('project','id',base,7)
  const restarted=new Storage(dir)
  assert.deepEqual(await restarted.common('project','id'),{data:base,revision:7})
  await store.bind('project','id',base)
  assert.deepEqual(await restarted.common('project','id'),{data:base,revision:null})
})
test('выборочная отправка сохраняет неотправленные правки локально и не откатывает сайт',async()=>{
  const {selectChanges}=require('../dist/versions')
  const site={...base,notes:'от коллеги',input:'новый ввод'}
  const local={...site,legend:'моё условие',memoryLimitMb:512}
  const target=selectChanges(site,local,['legend'])
  assert.deepEqual(target,{...site,legend:'моё условие'})
  assert.deepEqual(changes(target,local).map(d=>d.key),['memoryLimitMb'])
  assert.throws(()=>selectChanges(site,local,[]))
  assert.throws(()=>selectChanges(site,local,['notes']))
  assert.throws(()=>selectChanges(site,local,['unknown']))
  let server={id:123,name:'demo',owner:'me',access:'WRITE',revision:7,working:7,modified:true,data:site}
  const calls=[]
  const api={read:async()=>server,call:async(method,body)=>{
    calls.push({method,body})
    server={...server,data:{...site,legend:body.legend}}
  }}
  await pushChanges(api,server,target)
  assert.deepEqual(calls,[{method:'problem.saveStatement',body:{problemId:'123',lang:'russian',legend:'моё условие'}}])
  assert.deepEqual(server.data,target)
})

test('черновик хранит примеры локально, в общую версию Polygon они не входят',async t=>{
  const dir=await temp(t), storage=new Storage(dir)
  const examples=[{input:'\n42 ',output:'\n'}]
  const id=await storage.writeDraft(undefined,{...base,examples})
  assert.deepEqual((await new Storage(dir).readDraft(id)).examples,examples)
  await storage.bind(dir,'demo/1',{...base,examples})
  assert.deepEqual((await storage.common(dir,'demo/1')).data,base)
  await storage.writeDraft(id,base)
  assert.deepEqual((await storage.readDraft(id)).examples,[])
})
test('два спорных фрагмента выбираются отдельно, независимые правки обеих сторон остаются',()=>{
  const text=legend=>({...base,legend})
  const original=text('1\n2\n3\n4\n5\n6\n7\n')
  const mine=text('начало\n2\nмой 3\n4\nмой 5\n6\n7\n')
  const theirs=text('1\n2\nих 3\n4\nих 5\n6\nконец\n')
  const m=mergeFields(original,mine,theirs)
  assert.throws(()=>resolveFields(m,{legend:'local'}),/Выберите/)
  assert.throws(()=>resolveFields(m,{'legend:3':'local'}),/Выберите/)
  assert.throws(()=>resolveFields(m,{'legend:3':'local','legend:5':'unknown'}),/Выберите/)
  const choices={'legend:3':'other','legend:5':'local'}
  const want='начало\n2\nих 3\n4\nмой 5\n6\nконец\n'
  assert.equal(resolveFields(m,choices).legend,want)
  assert.equal(require('../dist/versions').effects(m,choices,original).result.legend,want)
})
test('удаление и пустая строка в спорном фрагменте различаются',()=>{
  const m=mergeFields(base,{...base,legend:'one\nthree\n'},{...base,legend:'one\n\nthree\n'})
  assert.equal(resolveFields(m,{'legend:2':'local'}).legend,'one\nthree\n')
  assert.equal(resolveFields(m,{'legend:2':'other'}).legend,'one\n\nthree\n')
})
test('без базы и при превышении лимита строк выбор относится к целому разделу',()=>{
  for(const common of [null,{...base,legend:'a\n'.repeat(1500)}]) {
    const m=mergeFields(common,{...base,legend:'моя'},{...base,legend:'их'})
    assert.deepEqual(m.fragments,{})
    assert.throws(()=>resolveFields(m,{'legend:1':'local'}),/Выберите/)
    assert.equal(resolveFields(m,{legend:'other'}).legend,'их')
  }
})
test('соседние замены без сдвига не расширяют спорный фрагмент',()=>{
  const m=mergeFields(base,{...base,legend:'A\nнаш\nthree\n'},{...base,legend:'one\nих\nB\n'})
  assert.equal(resolveFields(m,{'legend:2':'local'}).legend,'A\nнаш\nB\n')
  assert.equal(resolveFields(m,{'legend:2':'other'}).legend,'A\nих\nB\n')
  const adjacent=mergeFields(base,{...base,legend:'A\ntwo\nthree\n'},{...base,legend:'one\nB\nthree\n'})
  assert.equal(resolveFields(adjacent,{}).legend,'A\nB\nthree\n')
})

const {commitWorkingCopy}=require('../dist/polygon')
const draft={id:123,name:'demo',owner:'teacher',access:'WRITE',revision:3,working:3,modified:true,data:base}
const committed={...draft,working:4,revision:4,modified:false}
const success={committed:true,conflictOccurred:false}
test('коммит без рассылки проверяет рабочую копию и новую ревизию',async()=>{
  let state=draft
  const calls=[]
  const api={read:async()=>state,call:async(method,params)=>{
    calls.push([method,params])
    state=committed
    return success
  }}
  assert.deepEqual(await commitWorkingCopy(api,draft),committed)
  assert.deepEqual(calls,[['problem.commitChanges',{problemId:'123',minorChanges:'true'}]])
})
test('коммит запрещён без изменений, при чужих правках, старой ревизии или без прав',async()=>{
  let calls=0
  for(const diff of [{modified:false},{access:'READ'},{working:2},{working:0},{modified:undefined}]){
    const state={...draft,...diff}
    await assert.rejects(commitWorkingCopy({read:async()=>state,call:async()=>calls++},state))
  }
  for(const diff of [{id:124},{revision:4},{data:{...base,input:'новый ввод'}},{access:'READ'}]){
    await assert.rejects(commitWorkingCopy({read:async()=>({...draft,...diff}),call:async()=>calls++},draft))
  }
  assert.equal(calls,0)
})
test('нет ложного успеха и повтора при конфликте, пустом ответе, таймауте или несовпадении после коммита',async()=>{
  for(const [result,after] of [[{committed:false,conflictOccurred:false},committed],
    [{...success,conflictOccurred:true},committed],[{},committed],[null,committed],
    ['timeout',committed],[success,draft],[success,{...committed,modified:true}],
    [success,{...committed,data:{...base,title:'другое'}}],[success,null]]){
    let calls=0
    const api={read:async()=>{
      if(!calls) return draft
      if(!after) throw Error('offline')
      return after
    },call:async()=>{calls++;if(result==='timeout') throw Error('timeout');return result}}
    await assert.rejects(commitWorkingCopy(api,draft),/ревизи|коммит|конфликт/i)
    assert.equal(calls,1)
  }
})
test('первая ревизия r0 сохраняется в базе, пропущенная рабочая ревизия блокирует запись',async t=>{
  const {syncStatus,pushBlock}=require('../dist/polygon')
  const store=new Storage(await temp(t))
  await store.bind('project','id',base,0)
  const common=await store.common('project','id')
  assert.equal(common.revision,0)
  const initial={...draft,working:0,revision:0}
  assert.equal(syncStatus(common,{...base,title:'новое'},initial).push,true)
  const api=new Polygon({id:'123',key:'test',secret:'test'})
  api.call=async method=>({
    'problems.list':[{id:123,revision:0,modified:true,accessType:'OWNER'}],
    'problem.info':{timeLimit:1000,memoryLimit:256},
    'problem.statements':{russian:{name:'Название',legend:'Текст',input:'A',output:'B'}}
  })[method]
  assert.match(pushBlock(await api.read()),/неизвестна/i)
})
test('подпись multipart содержит исходные байты PNG между checkExisting и name',async t=>{
  const png=await fs.readFile('src/polydesk.png')
  const api=new Polygon({id:'123',key:'key',secret:'secret'})
  t.mock.method(global,'fetch',async(url,{body})=>{
    const sig=body.get('apiSig'),prefix=sig.slice(0,6)
    const expected=require('node:crypto').createHash('sha512')
      .update(prefix+'/problem.saveStatementResource?apiKey=key&checkExisting=true&file=')
      .update(png).update('&name=photo.png&problemId=123&time='+body.get('time')+'#secret').digest('hex')
    assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()),png)
    assert.equal(sig,prefix+expected)
    return Response.json({status:'OK'})
  })
  await api.addImage('photo.png',png)
})
test('ограничение частоты Polygon без JSON не приводит к повторной записи',async t=>{
  let requests=0
  t.mock.method(global,'fetch',async()=>{requests++;return new Response('Slow down',{status:429})})
  const api=new Polygon({id:'123',key:'key',secret:'secret'})
  await assert.rejects(api.call('problem.saveStatement',{problemId:'123',lang:'russian',legend:'Тест'}),/429.*запрос/i)
  assert.equal(requests,1)
})

test('после HTTP 429 чтение списка тестов повторяется с ограничением, постоянный лимит останавливает Pull',async t=>{
  let requests=0
  t.mock.method(global,'fetch',async()=>{
    requests++
    return requests===2?Response.json({status:'OK',result:[]}):new Response('Slow down',{status:429})
  })
  const api=new Polygon({id:'123',key:'key',secret:'secret'})
  t.mock.method(require('node:timers/promises'),'setTimeout',async()=>{})
  const read=()=>api.call('problem.tests',{problemId:'123',testset:'tests'})
  assert.deepEqual(await read(),[])
  assert.equal(requests,2)
  await assert.rejects(read(),error=>{
    assert.match(error.message,/429/)
    assert.deepEqual(require('../dist/polygon').polygonFailures(error),[
      {method:'problem.tests',status:429},{method:'problem.tests',status:429},{method:'problem.tests',status:429}
    ])
    return true
  })
  assert.equal(requests,5)
})

test('проверки владельца из разных подключений PolyDesk выдерживают общий интервал',async t=>{
  const times=[]
  t.mock.method(global,'fetch',async()=>{
    times.push(performance.now())
    return Response.json({status:'OK',result:[{id:123}]})
  })
  const auth={id:'123',key:'key',secret:'secret'}
  await Promise.all([new Polygon(auth).summary(),new Polygon(auth).summary()])
  assert.ok(times[1]-times[0]>=950)
})

test('PD-35 синхронный сбой транспорта сохраняет метод и сетевой код',async t=>{
  const api=new Polygon({id:'5',key:'test',secret:'test'})
  t.mock.method(global,'fetch',()=>{throw Object.assign(Error('private'),{code:'EPIPE'})})
  await assert.rejects(api.call('problem.saveTest',{problemId:'5'}),error=>{
    assert.deepEqual(require('../dist/polygon').polygonFailures(error),[{method:'problem.saveTest',code:'EPIPE'}])
    return true
  })
})

test('PD-52 · ручная правка фрагмента и контекста в общем ядре',()=>{
  const m=mergeFields(base,{...base,legend:'one\nmine\nthree\n'},{...base,legend:'one\nremote\nthree\n'})
  const id=m.fragments.legend.find(p=>p.id).id
  assert.equal(resolveFields(m,{[id]:{text:'свой\nвариант'},'legend@0':{text:'начало'}}).legend,'начало\nсвой\nвариант\nthree\n')
  assert.throws(()=>resolveFields(m,{[id]:{text:3}}))
  assert.throws(()=>resolveFields(mergeFields(null,base,{...base,timeLimitMs:2}),{timeLimitMs:{text:'0'}}))
})

test('PD-52 · статус различает базу, правки IDE и сохранение на диск без сети',async t=>{
  const {projectStatus}=require('../dist/projectStatus')
  const dir=await temp(t),root=path.join(dir,'task'),store=new Storage(path.join(dir,'profile'))
  const p=await createProject(root,{...base,examples:[]})
  await store.bind(root,'key/123',base,7)
  const first=await projectStatus(p,store)
  assert.equal(first.statement,false)
  await fs.writeFile(path.join(root,'statement/ru/legend.tex'),'Из IDE')
  const external=await projectStatus(p,store)
  assert.equal(external.diskChanged,true)
  assert.equal(external.statement,true)
  const latest=await openProject(root)
  const status=await projectStatus(latest,store)
  assert.equal(status.diskChanged,false)
  assert.equal(status.statement,true)
  assert.equal(status.id,'123')
  assert.equal((await store.common(root,'key/123')).data.legend,base.legend)
})

test('PD-52 · построчный просмотр входа ограничен по размеру и проверяет обе версии',async t=>{
  const {inputDiff}=require('../dist/testUpdate')
  const {hash}=require('../dist/versions')
  const dir=await temp(t)
  const preview=async (left,right,digest=hash(right))=>{
    const paths=[path.join(dir,'server'),path.join(dir,'disk')]
    await fs.writeFile(paths[0],left)
    await fs.writeFile(paths[1],right)
    return inputDiff(paths[0],hash(left),paths[1],digest)
  }
  const lines=await preview('a\nb\n','a\nc\n')
  assert.deepEqual(lines.map(l=>l.value),['a\n','b\n','c\n'])
  assert.equal(await preview('a','b'.repeat(65537)),undefined)
  assert.equal(await preview('a','b\0'),undefined)
  assert.equal(await preview('a','b',hash('c')),undefined)
})

test('PD-52 · ядро ограничивает действия правами, ревизией и состоянием рабочей копии',()=>{
  const {syncStatus,syncActions}=require('../dist/polygon')
  const common={data:base,revision:7}
  const owner={working:7,revision:7,access:'OWNER',data:base,modified:true}
  function allowed(remote){
    return syncActions(syncStatus(common,base,remote),remote)
  }
  assert.deepEqual(allowed(owner),{compareTests:true,addTest:true,commit:true})
  assert.deepEqual(allowed({...owner,access:'READ'}),{compareTests:false,addTest:false,commit:false})
  assert.deepEqual(allowed({...owner,working:6}),{compareTests:false,addTest:false,commit:false})
  assert.deepEqual(allowed({...owner,data:{...base,title:'IDE'}}),{compareTests:true,addTest:false,commit:false})
})

test('Retry-After в секундах и HTTP-date распространяется на второй клиент',async t=>{
  const {ImportProgress}=require('../dist/importProgress')
  const auth={id:'123',key:'key',secret:'secret'}
  const api=new Polygon(auth),second=new Polygon(auth)
  const sent=[],waits=[],progress=[]
  api.progress=new ImportProgress(e=>progress.push(e.stage))
  const timers=require('node:timers/promises')
  t.mock.method(timers,'setTimeout',async ms=>waits.push(ms))
  t.mock.method(global,'fetch',async url=>{
    sent.push(url.split('/').pop())
    if(sent.length===1)return new Response(null,{status:429,headers:{'Retry-After':'12'}})
    if(sent.length===3)return new Response(null,{status:429,headers:{'Retry-After':new Date(Date.now()+22000).toUTCString()}})
    return Response.json({status:'OK',result:[]})
  })
  await Promise.all([api.call('problem.files',{}),second.call('problem.info',{})])
  assert.deepEqual(sent,['problem.files','problem.info','problem.files','problem.files'])
  assert.ok(waits.some(ms=>ms>11000)&&waits.some(ms=>ms>20000))
  assert.ok(progress.some(s=>s.includes('429')))
})
