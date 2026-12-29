const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {reviewTest,pushTest}=require('../dist/testPush')

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'pd-push-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const folder=path.join(root,'tests')
  await fs.mkdir(folder)
  const write=(file,value)=>fs.writeFile(path.join(folder,file),value)
  const xml=await fs.readFile('../docs/examples/judging.xml','utf8')
  await write('judging.xml',xml)
  await write('01','old')
  await write('02','7 8\r\n')
  await write('02.a','ANSWER')
  const p={root,data:{timeLimitMs:1000,memoryLimitMb:128}}
  const remote={id:123,name:'task',owner:'me',access:'OWNER',revision:4,working:4,modified:false}
  const item={id:123,name:'task',owner:'me',accessType:'OWNER',revision:4,workingCopyRevision:4,modified:false}
  const tests=[{index:1,manual:true,useInStatements:true,group:'A',inputBase64:'b2xk'}]
  const groups=[{name:'A',pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:[]}]
  const writes=[]
  const api={summary:async()=>({...item}),async call(method,args){
    if(method==='problem.tests') return structuredClone(tests)
    if(method==='problem.viewTestGroup') return structuredClone(groups)
    writes.push({method,args})
    item.modified=true
    if(method==='problem.saveTest'){
      tests.push({index:2,manual:true,useInStatements:false,group:args.testGroup,inputBase64:Buffer.from(args.testInput).toString('base64')})
      if(args.testGroup==='B') groups.push({name:'B',pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:[]})
    }else if(method==='problem.saveTestGroup'){
      Object.assign(groups[1],{pointsPolicy:args.pointsPolicy,feedbackPolicy:args.feedbackPolicy,dependencies:args.dependencies.split(',')})
    }else throw Error(method)
  }}
  return {api,p,remote,item,groups,tests,writes,write,xml}
}
test('Push добавляет один вход и его новую группу, сверяет зависимости, не отправляет ответ',async t=>{
  const {api,p,remote,writes,groups}=await fixture(t)
  const plan=await reviewTest(api,p,remote)
  assert.equal(plan.file,'02')
  assert.deepEqual(writes,[])
  await pushTest(api,p,remote,plan,()=>true)
  assert.deepEqual(writes,[
    {method:'problem.saveTest',args:{problemId:'123',testset:'tests',testIndex:'2',testInput:'7 8\r\n',checkExisting:'true',testGroup:'B'}},
    {method:'problem.saveTestGroup',args:{problemId:'123',testset:'tests',group:'B',pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:'A'}}
  ])
  assert.deepEqual(groups[1].dependencies,['A'])
})
test('существующая группа не меняется, совпадение проверяется по полным байтам',async t=>{
  const {api,p,remote,writes,write,xml}=await fixture(t)
  await write('judging.xml',xml.replace('group="B"','group="A"'))
  await write('02','x'.repeat(70000))
  const plan=await reviewTest(api,p,remote)
  await pushTest(api,p,remote,plan,()=>true)
  assert.equal(writes.length,1)
  assert.equal(writes[0].args.testInput.length,70000)
  assert.equal(writes[0].args.testGroup,'A')
})
test('изменение диска, группы, ревизии или владельца останавливает Push до записи',async t=>{
  for(const change of [f=>f.write('02','other'),f=>f.write('judging.xml',f.xml+' '),f=>f.groups[0].feedbackPolicy='NONE',
    f=>f.item.workingCopyRevision=3,f=>f.item.owner='other',f=>f.item.accessType='WRITE',f=>f.tests.push({index:2})]){
    const f=await fixture(t)
    const plan=await reviewTest(f.api,f.p,f.remote)
    await change(f)
    await assert.rejects(pushTest(f.api,f.p,f.remote,plan,()=>true))
    assert.deepEqual(f.writes,[])
  }
})
test('неизвестный владелец, генератор, пример, неверный UTF-8 и пропуск номера не отправляются',async t=>{
  const f=await fixture(t)
  const inspect=()=>reviewTest(f.api,f.p,f.remote)
  f.item.accessType='WRITE'
  const call=f.api.call
  f.api.call=()=>assert.fail('Недопустимый запрос к задаче')
  await assert.rejects(inspect(),/владел/)
  f.api.call=call
  f.item.accessType='OWNER'
  for(const tag of ['method="generated"','sample="true"','cmd="gen 1"']){
    await f.write('judging.xml',f.xml.replace('method="manual" group="B"',tag+' group="B"'))
    await assert.rejects(inspect())
  }
  await f.write('judging.xml',f.xml)
  await f.write('02',Buffer.from([255]))
  await assert.rejects(inspect(),/UTF-8/)
  await fs.rename(path.join(f.p.root,'tests/02'),path.join(f.p.root,'tests/03'))
  await assert.rejects(inspect())
  assert.deepEqual(f.writes,[])
})
test('потерянный ответ или несовпадение после записи не вызывают повтор',async t=>{
  for(const reason of ['lost','input','group']){
    const f=await fixture(t)
    const plan=await reviewTest(f.api,f.p,f.remote)
    const call=f.api.call
    f.api.call=async(method,args)=>{
      const result=await call(method,args)
      if(method==='problem.saveTest'){
        if(reason==='lost') throw Error('timeout')
        if(reason==='input') f.tests[1].inputBase64='eA=='
      }
      if(method==='problem.saveTestGroup') f.groups[1].dependencies=[]
      return result
    }
    await assert.rejects(pushTest(f.api,f.p,f.remote,plan,()=>true),/черновик/i)
    assert.equal(f.writes.length,reason==='group'?2:1)
  }
})
test('обычный новый файл без XML добавляется без включения групп или отправки ответа',async t=>{
  const f=await fixture(t)
  await fs.unlink(path.join(f.p.root,'tests/judging.xml'))
  const plan=await reviewTest(f.api,f.p,f.remote)
  await pushTest(f.api,f.p,f.remote,plan,()=>true)
  assert.deepEqual(f.writes,[{method:'problem.saveTest',args:{problemId:'123',testset:'tests',testIndex:'2',testInput:'7 8\r\n',checkExisting:'true'}}])
})
test('изменение другого теста после добавления не разрешает второй запрос',async t=>{
  const f=await fixture(t)
  const plan=await reviewTest(f.api,f.p,f.remote)
  const call=f.api.call
  f.api.call=async(method,args)=>{
    const result=await call(method,args)
    if(method==='problem.saveTest') f.tests[0].group='B'
    return result
  }
  await assert.rejects(pushTest(f.api,f.p,f.remote,plan,()=>true),/черновик/i)
  assert.equal(f.writes.length,1)
})
test('слишком большой ответ со списком входов не загружается целиком',async t=>{
  const {Polygon}=require('../dist/polygon')
  const api=new Polygon({id:'123',key:'test',secret:'test'})
  t.mock.method(globalThis,'fetch',async()=>new Response('{"status":"OK","result":[]}',{headers:{'content-length':'1000000000'}}))
  await assert.rejects(api.call('problem.tests',{problemId:'123',testset:'tests'}),/размер/)
})
test('пропущенная запись теста в существующем XML не превращается в ручной вход',async t=>{
  const f=await fixture(t)
  await f.write('judging.xml',f.xml.replace('<test method="manual" group="B"/>',''))
  await assert.rejects(reviewTest(f.api,f.p,f.remote),/test-count/)
  assert.deepEqual(f.writes,[])
})
test('отмена настройки и правка группы во время подтверждения не затираются',async t=>{
  for(const cancel of [true,false]){
    const f=await fixture(t)
    const plan=await reviewTest(f.api,f.p,f.remote)
    await assert.rejects(pushTest(f.api,f.p,f.remote,plan,()=>{
      if(!cancel) f.groups[1].feedbackPolicy='NONE'
      return !cancel
    }),/черновик/i)
    assert.equal(f.writes.length,1)
  }
})
test('Polygon заменил LF на CRLF, проверка отличает это от изменения входа',async t=>{
  const f=await fixture(t)
  await f.write('02','7 8\n')
  const call=f.api.call
  f.api.call=async(method,args)=>{
    const result=await call(method,args)
    if(method==='problem.saveTest') f.tests[1].inputBase64=Buffer.from('7 8\r\n').toString('base64')
    return result
  }
  const plan=await reviewTest(f.api,f.p,f.remote)
  const result=await pushTest(f.api,f.p,f.remote,plan,()=>true)
  assert.equal(result.normalized,true)
  assert.equal(f.writes.length,2)
  assert.equal(await fs.readFile(path.join(f.p.root,'tests/02'),'utf8'),'7 8\n')
})
test('после вставки или перестановки в начале набора Push не дублирует прежний тест',async t=>{
  const f=await fixture(t)
  await f.write('01','другой')
  await f.write('02','old')
  await assert.rejects(reviewTest(f.api,f.p,f.remote),/порядок|вход/i)
  assert.deepEqual(f.writes,[])
})
