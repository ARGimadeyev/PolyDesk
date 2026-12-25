const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const {join}=require('node:path')
const {makeArchive}=require('./archive.cjs')
const {savePackage,readyPackage}=require('../dist/packages')
const {createProject}=require('../dist/project')

// Each test gets a disposable profile. No Electron windows or Polygon requests.
let profile
const electron=require.resolve('electron')
require.cache[electron]={loaded:true,exports:{app:{getPath:()=>profile}}}
const {Workspace}=require('../dist/workspace')
delete require.cache[electron]

async function setup(t){
  profile=await fs.mkdtemp(join(os.tmpdir(),'PolyDesk import '))
  const dir=profile
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const workspace=new Workspace({},()=>true)
  const folder=await workspace.library.ensureFolder(dir)
  const root=join(folder,'polygon-5')
  const file=join(dir,'source.zip')
  await makeArchive(file,undefined,{'tests/01.a':'3\r\n','solutions/main.cpp':'// source'})
  const auth={id:'5',key:'fake',secret:'fake'}
  const data={title:'Пример',legend:'Текст',input:'A',output:'B',notes:'',timeLimitMs:2000,memoryLimitMb:128}
  const remote={id:5,revision:7,working:7,modified:false,data,book:{primary:'russian',translations:{},extra:{}}}
  const api={
    read:async()=>structuredClone(remote),
    statementPackages:async()=>[],
    packageInfo:async()=>({revision:7}),
    downloadPackage:async(plan,path)=>savePackage(new Response(await fs.readFile(file)),path,plan.revision)
  }
  workspace.connect=()=>({api,identity:'key/5',session:auth})
  const download=()=>workspace.handle('download',{auth,withTests:false})
  return {workspace,api,remote,download,folder,root,file}
}

test('по ID всегда скачивается полный пакет, повторное открытие сохраняет правки в тестах',async t=>{
  const {api,download,root,file}=await setup(t)
  const state=await download()
  assert.deepEqual(state.data.examples,[{input:'1 2\n',output:'3\n'}])
  assert.deepEqual(await fs.readFile(join(root,'polygon-5-r7.zip')),await fs.readFile(file))
  assert.equal(await fs.readFile(join(root,'tests/01.a'),'utf8'),'3\r\n')
  assert.match(await fs.readFile(join(root,'tests/judging.xml'),'utf8'),/testset/)
  assert.equal(await fs.stat(join(root,'solutions')).catch(e=>e.code),'ENOENT')
  await fs.writeFile(join(root,'tests/01'),'из IDE')
  api.packageInfo=async()=>assert.fail('повторная загрузка поверх своих тестов')
  assert.equal((await download()).kind,'existing')
  assert.equal(await fs.readFile(join(root,'tests/01'),'utf8'),'из IDE')
})

test('ошибка пакета, неполный набор и смена ревизии не оставляют пустую задачу',async t=>{
  const {api,remote,download,folder,file}=await setup(t)
  const original=api.packageInfo
  const read=api.read
  api.read=async()=>assert.fail('нет пакета, читать пустое условие не нужно')
  api.packageInfo=async()=>readyPackage([],remote)
  await assert.rejects(download(),/Нет готового пакета с тестами.*Соберите/)
  api.read=read
  api.packageInfo=original
  remote.modified=true
  await assert.rejects(download(),/рабочей копии/)
  remote.modified=false
  remote.working=6
  await assert.rejects(download(),/ревизи/)
  remote.working=7
  let reads=0
  api.read=async()=>({...remote,revision:++reads===2?8:7})
  await assert.rejects(download(),/изменилась/)
  await makeArchive(file,'<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit><test-count>2</test-count><tests><test/><test/></tests></testset></judging></problem>')
  await assert.rejects(download(),/тест|вход/i)
  await fs.writeFile(file,'invalid')
  await assert.rejects(download())
  assert.deepEqual(await fs.readdir(folder),[])
})

test('старая привязка без тестов пополняется без изменения локального условия, примеров и исходного ZIP',async t=>{
  const {workspace,remote,download,root,api,file}=await setup(t)
  const project=await createProject(root,{...remote.data,legend:'Из IDE',examples:[{input:'4',output:'5'}]})
  await workspace.store.bind(root,'key/5',remote.data,7)
  await workspace.library.track(root,'Пример','5')
  const archive=join(root,'polygon-5-r7.zip')
  await fs.writeFile(archive,'свой ZIP')
  await fs.mkdir(join(root,'tests'))
  await fs.writeFile(join(root,'tests/README.md'),'моя инструкция')
  const meta=await fs.readFile(join(root,'problem.json'))
  api.packageInfo=async()=>({revision:remote.revision})
  remote.revision=remote.working=8
  await assert.rejects(download(),/ревизи/)
  assert.deepEqual(await fs.readdir(join(root,'tests')),['README.md'])
  remote.revision=remote.working=7
  const state=await download()
  assert.equal(state.data.legend,project.data.legend)
  assert.deepEqual(await fs.readFile(join(root,'problem.json')),meta)
  assert.equal(await fs.readFile(join(root,'tests/01'),'utf8'),'1 2\n')
  assert.equal(await fs.readFile(archive,'utf8'),'свой ZIP')
  assert.deepEqual(await fs.readFile(join(root,'polygon-5-r7-2.zip')),await fs.readFile(file))
  assert.equal(await fs.readFile(join(root,'tests/README.md'),'utf8'),'моя инструкция')
})

test('если во время скачивания архива в старой папке появились правки IDE, импорт останавливается',async t=>{
  const {workspace,remote,download,root,api}=await setup(t)
  await createProject(root,remote.data)
  await workspace.store.bind(root,'key/5',remote.data,7)
  const send=api.downloadPackage
  const legend=join(root,'statement/ru/legend.tex')
  api.downloadPackage=async(...args)=>{
    await fs.writeFile(legend,'Из IDE')
    return send(...args)
  }
  await assert.rejects(download(),/Папка изменилась/)
  assert.equal(await fs.readFile(legend,'utf8'),'Из IDE')
  await assert.rejects(fs.stat(join(root,'tests')),{code:'ENOENT'})
  api.downloadPackage=async(...args)=>{
    await fs.mkdir(join(root,'tests'))
    await fs.writeFile(join(root,'tests/02'),'Мой тест')
    return send(...args)
  }
  await assert.rejects(download(),/появились данные/)
  assert.deepEqual(await fs.readdir(join(root,'tests')),['02'])
  assert.equal(await fs.readFile(join(root,'tests/02'),'utf8'),'Мой тест')
})

test('ручной вход без ответа поддерживается, свой judging.xml не подменяется',async t=>{
  const {download,file,root}=await setup(t)
  await makeArchive(file)
  await download()
  assert.equal(await fs.readFile(join(root,'tests/01'),'utf8'),'1 2\n')
  await assert.rejects(fs.stat(join(root,'tests/01.a')),{code:'ENOENT'})
  await fs.unlink(join(root,'tests/01'))
  await fs.writeFile(join(root,'tests/judging.xml'),'из IDE')
  await assert.rejects(download(),/нет входов/i)
  assert.equal(await fs.readFile(join(root,'tests/judging.xml'),'utf8'),'из IDE')
  await assert.rejects(fs.stat(join(root,'tests/01')),{code:'ENOENT'})
})
test('откат дозагрузки не удаляет появившиеся во время записи файлы IDE',async t=>{
  const {root,remote,file}=await setup(t)
  const {installTests}=require('../dist/testFiles')
  const {readArchive}=require('../dist/archive')
  await createProject(root,remote.data)
  const dir=join(root,'tests')
  await fs.mkdir(dir)
  const {tests}=await readArchive(file)
  const open=fs.open,copy=fs.copyFile
  async function race(path){
    if(path!==join(dir,'01.a')) return
    await fs.unlink(join(dir,'01'))
    await fs.writeFile(join(dir,'01'),'IDE')
    await fs.writeFile(join(dir,'01.a'),'answer')
  }
  t.mock.method(fs,'open',async(path,...args)=>{await race(path);return open(path,...args)})
  t.mock.method(fs,'copyFile',async(src,path,...args)=>{await race(path);return copy(src,path,...args)})
  await assert.rejects(installTests(root,tests,undefined,true))
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'IDE')
  assert.equal(await fs.readFile(join(dir,'01.a'),'utf8'),'answer')
})
