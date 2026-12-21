const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {makeArchive}=require('./archive.cjs')
const {Polygon,pushChanges}=require('../dist/polygon')
const {Storage}=require('../dist/versions')
const base={title:'Пример',legend:'Текст',input:'A',output:'B',notes:'',timeLimitMs:1000,memoryLimitMb:256}
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'PolyDesk локально '))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  return dir
}
test('потеря ответа после условия: повторное чтение с отчётом по полям без повторных записей',async()=>{
  const remote={id:5,revision:7,working:7,access:'WRITE',data:base}
  const target={...base,legend:'Новое',timeLimitMs:2000}
  for(const [result,reason] of [[{...base,legend:'Новое'},/Применилось.*Условие[\s\S]*Не применилось.*Время/],
    [null,/Не удалось проверить.*Время.*Условие/],[{...base,legend:'чужое'},/Не удалось проверить.*Условие/]]) {
    let count=0
    const api={read:async()=>{
      if(!count) return remote
      if(!result) throw Error('network')
      return {...remote,data:result}
    },call:async()=>{count++;throw Error('timeout')}}
    await assert.rejects(pushChanges(api,remote,target),reason)
    assert.equal(count,1)
  }
})
test('различает смену пути, ID и ключа, не подбирает базу автоматически',async t=>{
  const storage=new Storage(await temp(t))
  await storage.bind('one','key/5',base,7)
  assert.equal((await storage.binding('one','key/5')).base.revision,7)
  for(const [root,identity,why] of [['one','new/5',/ключ/],['one','key/9',/ID/],['two','key/5',/папк/]]){
    const row=await storage.binding(root,identity)
    assert.match(row.reason,why)
    assert.equal(row.base,null)
  }
})
test('выбор готового ZIP с тестами, диагностика старой ревизии и запрет сборки',async t=>{
  const api=new Polygon({id:'5',key:'fake',secret:'fiction'})
  const requests=[]
  const packages=[{type:'linux',state:'READY',revision:7,id:10},{type:'standard',state:'READY',revision:8,id:11},
    {type:'linux',state:'RUNNING',revision:9,id:12}]
  api.call=async method=>{
    requests.push(method)
    return method==='problems.list'?[{id:5,revision:9,workingCopyRevision:8,modified:true}]:packages
  }
  const plan=await api.packageInfo()
  assert.equal(plan.id,10)
  assert.match(plan.detail,/старее/)
  assert.match(plan.detail,/r7/)
  assert.match(plan.detail,/r8/)
  packages.shift()
  await assert.rejects(api.packageInfo(),/готового пакета/i)
  assert.ok(requests.every(m=>['problems.list','problem.packages'].includes(m)))
})
test('ZIP проверяется до сохранения, исходный файл и занятые пути защищены',async t=>{
  const dir=await temp(t),file=path.join(dir,'source.zip'),out=path.join(dir,'package.zip')
  await makeArchive(file)
  const {savePackage}=require('../dist/packages')
  const bytes=await fs.readFile(file)
  assert.equal(await savePackage(new Response(bytes),out,7),1)
  assert.deepEqual(await fs.readFile(out),bytes)
  await assert.rejects(savePackage(new Response(bytes),out,7))
  assert.deepEqual(await fs.readFile(out),bytes)
  for(const input of [new Response('not a zip'),new Response(bytes)]){
    await assert.rejects(savePackage(input,path.join(dir,'bad.zip'),8))
    assert.deepEqual((await fs.readdir(dir)).sort(),['package.zip','source.zip'])
  }
  if(process.env.POLYDESK_ZIP){
    const actual=await fs.readFile(process.env.POLYDESK_ZIP)
    const {revision}=await require('../dist/archive').readArchive(process.env.POLYDESK_ZIP)
    assert.ok(await savePackage(new Response(actual),path.join(dir,'test.zip'),revision)>0)
  }
})
test('рабочая папка и задачи живут между запусками, перенос не смешивает задачи',async t=>{
  const {Library}=require('../dist/library')
  const dir=await temp(t),library=new Library(dir)
  const folder=path.join(dir,'Рабочие задачи')
  await fs.mkdir(folder)
  await library.choose(folder)
  const item=await library.destination('55')
  assert.equal(item.root,path.join(folder,'polygon-55'))
  assert.equal(item.existing,false)
  await fs.mkdir(item.root)
  await library.track(item.root,'Первая','55')
  const restarted=new Library(dir)
  assert.equal((await restarted.destination('55')).existing,true)
  const data=await restarted.list()
  assert.equal(data.tasks[0].title,'Первая')
  assert.equal(data.folder,folder)
  await restarted.choose(dir)
  assert.equal((await restarted.destination('55')).root,item.root)
  assert.equal((await restarted.destination('56')).root,path.join(dir,'polygon-56'))
  await assert.rejects(restarted.destination('../bad'))
  await assert.rejects(restarted.resolve('unknown'))
})
test('доступ сохраняется только в зашифрованном виде и без PIN',async t=>{
  const {Vault}=require('../dist/vault')
  const dir=await temp(t)
  const auth={key:'sensitive-key',secret:'sensitive-secret',pin:'not-stored'}
  const backend={isAsyncEncryptionAvailable:async()=>true,getSelectedStorageBackend:()=>'basic_text',
    encryptStringAsync:async s=>Buffer.from(s.split('').reverse().join('')),
    decryptStringAsync:async bytes=>({result:bytes.toString().split('').reverse().join('')})}
  const vault=new Vault(dir,backend,'linux')
  assert.equal(await vault.save(auth),false)
  assert.deepEqual(await fs.readdir(dir),[])
  backend.getSelectedStorageBackend=()=>'gnome_libsecret'
  assert.equal(await vault.save(auth),true)
  const bytes=await fs.readFile(path.join(dir,(await fs.readdir(dir))[0]),'utf8')
  assert.ok(!bytes.includes('sensitive'))
  assert.deepEqual(await vault.read(),{key:auth.key,secret:auth.secret})
  backend.isAsyncEncryptionAvailable=async()=>false
  assert.equal(await vault.read(),undefined)
  await vault.forget()
  assert.deepEqual(await fs.readdir(dir),[])
})
test('черновик после удаления первой пары не переносит её служебные поля на следующую',async t=>{
  const dir=await temp(t)
  const {createProject,saveProject,snapshotExamples}=require('../dist/project')
  const root=path.join(dir,'задача')
  const first={input:'a',output:'1',extra:'первая'},second={input:'b',output:'2',extra:'вторая'}
  const p=await createProject(root,{...base,examples:[first,second]})
  const edited={...base,examples:[{input:'B',output:'2'}],exampleSources:[1]}
  const drafts=new Storage(path.join(dir,'профиль'))
  const id=await drafts.writeDraft(undefined,{...edited,exampleExtras:snapshotExamples(p,edited)})
  const revised=await saveProject(p,{...base,examples:[first],exampleSources:[0]})
  const recovered=await drafts.readDraft(id)
  const result=await saveProject(revised,{...recovered,exampleSources:[0]})
  assert.deepEqual(result.data.examples,[{input:'B',output:'2',extra:'вторая'}])
})
test('прежняя привязка сообщает ID без доступа к ключу и выбора новой рабочей папки',async t=>{
  const dir=await temp(t), root=path.join(dir,'раньше')
  await fs.mkdir(root)
  const storage=new Storage(path.join(dir,'versions'))
  await storage.bind(root,'hash/555',base,2)
  const {Library}=require('../dist/library')
  const lib=new Library(dir)
  await lib.track(root,'Старая задача',await storage.problemId(root))
  assert.deepEqual(await lib.destination('555'),{root,existing:true})
  assert.equal(await storage.problemId('нет папки'),undefined)
})

test('папка задач находит проекты из IDE, пропускает ссылки и не занимает чужой каталог',async t=>{
  const {Library}=require('../dist/library')
  const {createProject}=require('../dist/project')
  const dir=await temp(t),library=new Library(dir)
  const folder=path.join(dir,'Задачи')
  await fs.mkdir(folder)
  await library.choose(folder)
  const root=path.join(folder,'Первая')
  await createProject(root,{title:'Задача из IDE',timeLimitMs:1000,memoryLimitMb:256,legend:'Текст'})
  await fs.mkdir(path.join(folder,'Первая-2'))
  await fs.symlink(root,path.join(folder,'Ссылка'),'junction')
  const view=await library.catalog()
  assert.deepEqual(view.projects.map(p=>p.title),['Задача из IDE'])
  assert.equal((await library.resolve(view.projects[0].token)).root,root)
  const next=await library.reserve('Первая')
  assert.equal(next,path.join(folder,'Первая-3'))
  assert.equal(path.dirname(await library.reserve('../../выход')),folder)
  await assert.rejects(library.choose(root))
  await fs.rename(root,path.join(folder,'Перенесли'))
  assert.equal((await library.catalog()).projects[0].root,path.join(folder,'Перенесли'))
})
