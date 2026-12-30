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
const dialog={showMessageBoxSync:()=>1}
require.cache[electron]={loaded:true,exports:{dialog,app:{getPath:()=>profile}}}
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
  api.packageInfo=async()=>readyPackage([],remote)
  await assert.rejects(download(),/Нет готового пакета с тестами.*Соберите/)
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

async function workingCopy(t){
  const f=await setup(t)
  const {api,remote}=f
  const {Polygon}=require('../dist/polygon')
  Object.assign(remote,{owner:'me',access:'OWNER',name:'sum',revision:0,working:0,modified:true})
  const rows=[
    {index:1,manual:true,useInStatements:true,inputBase64:'MSAyDQo=',group:'A',outputForStatement:'three',interactionLogForStatement:'log'},
    {index:3,manual:false,useInStatements:false,scriptLine:'gen 7',group:'B',points:2.5}
  ]
  const groups=['A','B'].map((name,i)=>({name,pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:i?['A']:[]}))
  const solutions=[{tag:'MA'}]
  const packages=[]
  const client=new Polygon({id:'5',key:'fake',secret:'fake'})
  api.packageInfo=(...args)=>client.packageInfo(...args)
  client.summary=api.summary=async()=>({owner:'me',accessType:remote.access,id:5,name:'sum',revision:remote.revision,
    workingCopyRevision:remote.working,modified:remote.modified})
  client.call=api.call=async method=>{
    const values={'problem.packages':packages,'problem.tests':rows,'problem.viewTestGroup':groups,'problem.solutions':solutions}
    assert.ok(Object.hasOwn(values,method),'Неожиданный вызов '+method)
    return structuredClone(values[method])
  }
  api.generationScript=async()=>'gen 7 > 3'
  api.imageNames=async()=>new Set()
  api.saveTestData=async(index,answer,file)=>{
    const bytes=answer?{1:'3\r\n',3:'7\n'}[index]:index===3?Buffer.from([255,0,13,10]):undefined
    await fs.writeFile(file,bytes,{flag:'wx'})
  }
  return {...f,rows,solutions,packages}
}

test('импорт рабочей копии r0 без пакета сохраняет пары, показ примера, группы и базу',async t=>{
  const {workspace,download,root}=await workingCopy(t)
  const {data,warning}=await download()
  assert.match(warning,/рабочей копии/)
  assert.deepEqual(data.examples,[{input:'1 2\r\n',output:'three',interactionLog:'log'}])
  const dir=join(root,'tests')
  assert.equal(await fs.readFile(join(dir,'01.a'),'utf8'),'3\r\n')
  assert.deepEqual(await fs.readFile(join(dir,'02')),Buffer.from([255,0,13,10]))
  assert.equal(await fs.readFile(join(dir,'02.a'),'utf8'),'7\n')
  const {openProject}=require('../dist/project')
  const {readTestSheet}=require('../dist/testEditor')
  const project=await openProject(root)
  const {exportArchive,readArchive}=require('../dist/archive')
  const archive=join(root,'local.zip')
  await exportArchive(project,archive)
  assert.deepEqual((await readArchive(archive)).data.examples,data.examples)
  const sheet=await readTestSheet(project)
  assert.deepEqual(sheet.groups[1].dependencies,['A'])
  assert.deepEqual(sheet.rows[1],{id:'02',method:'generated',cmd:'gen 7',sample:false,points:'2.5',group:'B',description:''})
  const audit=await workspace.handle('checkTests',{draft:data})
  assert.equal(audit.revision,0)
  assert.deepEqual(audit.differences,[])
  await fs.writeFile(join(dir,'01'),'IDE')
  assert.equal((await download()).kind,'existing')
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'IDE')
})

test('без основного решения импортирует входы и не создаёт пустые ответы или устаревший ZIP',async t=>{
  const {download,root,packages,solutions,remote,workspace}=await workingCopy(t)
  remote.revision=remote.working=8
  packages.push({id:42,revision:7,type:'linux',state:'READY'})
  solutions.length=0
  const {warning,data}=await download()
  assert.match(warning,/без ответов/i)
  assert.equal(data.examples[0].output,'three')
  assert.deepEqual((await fs.readdir(join(root,'tests'))).sort(),['01','02','README.md','generation.txt','judging.xml'])
  assert.ok(!(await fs.readdir(root)).some(name=>name.endsWith('.zip')))
  const request={draft:data,auth:{id:'5'}}
  await workspace.handle('polygon',request)
  const report=await workspace.handle('compareTests',request)
  assert.deepEqual(report.theirs,[])
  assert.deepEqual(report.mine,[])
})

test('сбой ответа и изменение рабочей копии во время импорта не оставляют проект',async t=>{
  const {api,folder,rows,download}=await workingCopy(t)
  const save=api.saveTestData
  api.saveTestData=async()=>{throw Error('Сбой сети')}
  await assert.rejects(download(),/Сбой сети/)
  api.saveTestData=async(...args)=>{await save(...args);rows[0].description='changed'}
  await assert.rejects(download(),/изменился/)
  assert.deepEqual(await fs.readdir(folder),[])
})

test('подмена временного входа после сверки останавливает импорт рабочей копии с откатом',async t=>{
  const {api,download,folder}=await workingCopy(t)
  const save=api.saveTestData
  let input
  api.saveTestData=async(index,answer,file)=>{
    await save(index,answer,file)
    if(!answer) input=file
  }
  api.imageNames=async()=>{
    await fs.writeFile(input,'replaced')
    return new Set()
  }
  await assert.rejects(download(),/изменил/)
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

test('сверка набора после перезапуска отличает правки IDE от обновления базы условия',async t=>{
  const {workspace,download,root,file}=await setup(t)
  const xml=await fs.readFile('../docs/examples/judging.xml','utf8')
  await makeArchive(file,'<problem revision="7">'+xml+'</problem>',{
    'tests/01.a':'НЕ ВЫВОД ДЛЯ УСЛОВИЯ','tests/02':'secret','tests/02.a':'ok'
  })
  const {data}=await download()
  const restarted=new Workspace({},()=>true)
  restarted.project=await require('../dist/project').openProject(root)
  const check=()=>restarted.handle('checkTests',{draft:data})
  const before=await check()
  assert.equal(before.revision,7)
  assert.deepEqual(before.differences,[])
  assert.deepEqual(before.warnings,[])
  assert.deepEqual(before.samples,['01'])
  assert.doesNotMatch(JSON.stringify(before),/secret|НЕ ВЫВОД/)
  await workspace.store.bind(root,'key/5',data,8)
  const dir=join(root,'tests')
  await fs.writeFile(join(dir,'01'),'secret')
  await fs.writeFile(join(dir,'02'),'1 2\n')
  await fs.unlink(join(dir,'02.a'))
  await fs.writeFile(join(dir,'01.a'),'3')
  await fs.writeFile(join(dir,'judging.xml'),xml.replace('method="manual" group="B"','method="generated" cmd="gen" group="B"').replace('feedback-policy="complete"','feedback-policy="none"'))
  const after=await check()
  assert.equal(after.revision,7)
  assert.match(after.differences.join('\n'),/01.*02/)
  assert.match(after.differences.join('\n'),/01\.a/)
  assert.match(after.differences.join('\n'),/02\.a/)
  assert.match(after.differences.join('\n'),/Параметры теста 02/)
  assert.match(after.differences.join('\n'),/Группа A/)
  assert.match(after.warnings.join('\n'),/Пример 1.*01/)
  assert.doesNotMatch(JSON.stringify(after),/secret|НЕ ВЫВОД/)
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'secret')
  await workspace.store.bind(root,'other/5',data,7)
  assert.equal((await check()).revision,undefined)
})

test('проверка без привязки различает пустые и отсутствующие файлы и сверяет только открытые входы',async t=>{
  const {workspace,root,remote}=await setup(t)
  workspace.project=await createProject(root,remote.data)
  const dir=join(root,'tests')
  await fs.mkdir(dir)
  await fs.copyFile('../docs/examples/judging.xml',join(dir,'judging.xml'))
  await fs.writeFile(join(dir,'01'),'1 2\r\n')
  await fs.writeFile(join(dir,'01.a'),'')
  await fs.writeFile(join(dir,'02'),'')
  const draft={...remote.data,examples:[{input:'1 2\n',output:'другой вывод'}]}
  const check=()=>workspace.handle('checkTests',{draft})
  const result=await check()
  assert.equal(result.revision,undefined)
  assert.deepEqual(result.samples,['01'])
  assert.deepEqual(result.warnings,['Пустые входы: 02','Нет ответов: 02','Пустые ответы: 01.a'])
  draft.examples.push({input:'',output:''})
  assert.match((await check()).warnings.join('\n'),/отмечено.*1.*условии.*2/i)
  await fs.writeFile(join(dir,'02'),'x'.repeat(65536)+'!\n')
  await fs.writeFile(join(dir,'02.a'),'ok')
  await fs.writeFile(join(dir,'judging.xml'),'<judging>')
  await assert.rejects(check(),/judging.xml/)
})

test('после перестановки, удаления и перезапуска история возвращает пары и их служебные поля',async t=>{
  const {workspace,root,remote}=await setup(t)
  const examples=[{input:'11',output:'111',info:{id:1}},{input:'22',output:'222',info:{id:2}}]
  const original={...remote.data,examples}
  workspace.project=await createProject(root,original)
  const moved={...remote.data,examples:[examples[1],examples[0]],exampleSources:[1,0]}
  await workspace.handle('save',{draft:moved})
  const read=async()=>JSON.parse(await fs.readFile(join(root,'problem.json'),'utf8')).examples
  assert.deepEqual(await read(),moved.examples)
  const edit={...remote.data,examples:[{input:'33',output:'333'}],exampleSources:[1]}
  await workspace.handle('save',{draft:edit})
  assert.deepEqual(await read(),[{input:'33',output:'333',info:{id:1}}])
  const restarted=new Workspace({},()=>true)
  restarted.project=await require('../dist/project').openProject(root)
  const draft={...remote.data,examples:edit.examples,exampleSources:[0]}
  const {list}=await restarted.handle('history',{draft})
  const history=await restarted.handle('version',{draft,version:list.at(-1).id})
  assert.equal(history.additional.length,4)
  assert.equal((await read()).length,1)
  await restarted.handle('accept',{draft})
  assert.deepEqual(await read(),examples)
})

test('восстановление старого снимка без примеров не стирает новые пары и их поля',async t=>{
  const {workspace,root,remote}=await setup(t)
  const examples=[{input:'a',output:'b',tag:'original'}]
  workspace.project=await createProject(root,{...remote.data,examples})
  await workspace.store.record(root,{...remote.data,title:'Старая версия'})
  const draft={...remote.data,examples:[{input:'a',output:'b'}],exampleSources:[0]}
  const {list}=await workspace.handle('history',{draft})
  const preview=await workspace.handle('version',{draft,version:list[0].id})
  assert.deepEqual(preview.additional,[])
  const restored=await workspace.handle('accept',{draft})
  assert.equal(restored.data.title,'Старая версия')
  assert.deepEqual(restored.data.examples,examples)
})

test('сверка видит потерю XML и правки неизвестных полей даже при совпадении таблицы',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data}=await download()
  const check=async()=>(await workspace.handle('checkTests',{draft:data})).differences
  const path=join(root,'tests/judging.xml')
  const original=await fs.readFile(path,'utf8')
  assert.deepEqual(await check(),[])
  await fs.writeFile(path,original.replace('<judging','<judging extension="yes"'))
  assert.match((await check()).join('\n'),/Изменён judging\.xml/)
  await fs.unlink(path)
  assert.match((await check()).join('\n'),/Удалён judging\.xml/)
})

test('пакет API → IDE → копия → ZIP → папка: роли, исходники, шаблон и вложения не теряются',async t=>{
  const {download,file,root,folder}=await setup(t)
  const {openProject,saveProject}=require('../dist/project')
  const {readPrograms}=require('../dist/programs')
  const {exportArchive,readArchive}=require('../dist/archive')
  const xml='<problem revision="7" short-name="sum" custom="keep"><names><name language="russian" value="Сумма"/></names>'+
    '<judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit><tests><test method="manual"/></tests></testset></judging>'+
    '<assets><checker type="testlib"><source path="files/check.cpp"/></checker><solutions><solution tag="main"><source path="solutions/main.cpp" type="cpp.g++17"/><extra id="keep"/></solution></solutions></assets></problem>'
  const bytes=Buffer.from([0,255,1,6,9,13,10])
  const inputs={'solutions/main.cpp':'// old','files/check.cpp':'// check\r\n','files/gen.cpp':'// gen',
    'files/statements.ftl':'% custom\r\n\\begin{document}','files/data/binary.dat':bytes,'tests/sub/02.in':bytes,
    'statements/russian/problem-properties.json':'{"custom":{"part":2,"token":9007199254740993}}'}
  await makeArchive(file,xml,inputs)
  const before=await fs.readFile(file)
  await download()
  const directory=join(root,'polygon')
  const json=join(directory,'files.json')
  const raw=(await fs.readFile(json,'utf8')).replace('"files":','"local":9007199254740993,"files":')
    .replace('"file":','"local-note":"keep","file":')
  await fs.writeFile(json,raw)
  const index=JSON.parse(raw)
  const target=(dir,path)=>join(dir,'polygon','materials',index.files.find(x=>x.path===path).file)
  const catalog=await readPrograms(root)
  assert.deepEqual(catalog.diagnostics,[])
  assert.equal(catalog.programs.find(p=>p.tag==='main').file,index.files.find(f=>f.path==='solutions/main.cpp').file)
  inputs['solutions/main.cpp']='// changed in IDE\r\n'
  await fs.writeFile(target(root,'solutions/main.cpp'),inputs['solutions/main.cpp'])
  await fs.writeFile(join(directory,'materials','private.txt'),'unlisted')
  await fs.writeFile(join(root,'tests/01'),'updated')
  const opened=await openProject(root)
  await saveProject(opened,{...opened.data,title:'Правка условия'})
  const original=await openProject(root)
  assert.equal(original.data.title,'Правка условия')
  const copy=await createProject(join(folder,'copy'),{...original.data,timeLimitMs:3000},original)
  assert.deepEqual(await readPrograms(copy.root),catalog)
  assert.equal(await fs.readFile(join(copy.root,'polygon/files.json'),'utf8'),raw)
  const dest=join(folder,'result.zip')
  await exportArchive(copy,dest)
  const next=await readArchive(dest)
  assert.equal(next.revision,null)
  assert.equal(next.data.timeLimitMs,3000)
  const restored=await createProject(join(folder,'restored'),next.data,undefined,next.tests)
  const restoredJson=await fs.readFile(join(restored.root,'polygon/files.json'),'utf8')
  const second=JSON.parse(restoredJson)
  assert.equal(second.properties.russian.custom.part,2)
  assert.match(restoredJson,/"token":\s*9007199254740993/)
  const restoredCatalog=await readPrograms(restored.root)
  assert.deepEqual(restoredCatalog.diagnostics,[])
  assert.equal(restoredCatalog.programs.find(p=>p.role==='checker').path,'files/check.cpp')
  assert.deepEqual(second.files.map(x=>x.path).sort(),Object.keys(inputs).filter(x=>!x.endsWith('.json')).sort())
  for(const [path,value] of Object.entries(inputs)){
    if(path.endsWith('.json')) continue
    const name=second.files.find(x=>x.path===path).file
    assert.deepEqual(await fs.readFile(join(restored.root,'polygon/materials',name)),Buffer.from(value))
  }
  assert.equal(await fs.readFile(join(restored.root,'tests/01'),'utf8'),'updated')
  const manifest=await fs.readFile(join(restored.root,'polygon/problem.xml'),'utf8')
  assert.match(manifest,/custom="keep"/)
  assert.match(manifest,/solution tag="main".*path="solutions\/main.cpp" type="cpp.g\+\+17"/)
  assert.match(manifest,/checker type="testlib"/)
  assert.match(manifest,/<extra id="keep"\/>/)
  assert.match(manifest,/<judging\/>/)
  assert.match(await fs.readFile(join(restored.root,'tests/judging.xml'),'utf8'),/<time-limit>3000<\/time-limit>/)
  assert.equal(await fs.readFile(json,'utf8'),raw)
  assert.deepEqual(await fs.readFile(file),before)
})

test('материалы: подмена файла, пути, ссылки и изменение ZIP не публикуют результат',async t=>{
  const {download,file,root,folder}=await setup(t)
  const {readArchive,exportArchive}=require('../dist/archive')
  const src=await readArchive(file)
  await download()
  const project=await require('../dist/project').openProject(root)
  const manifest=join(root,'polygon/files.json')
  const index=JSON.parse(await fs.readFile(manifest))
  const path=join(root,'polygon/materials',index.files[0].file)
  const out=join(folder,'bad.zip')
  await fs.unlink(path)
  await fs.symlink(file,path)
  await assert.rejects(exportArchive(project,out),/обычный файл/)
  index.files[0].file='../../problem.json'
  await fs.writeFile(manifest,JSON.stringify(index))
  await assert.rejects(exportArchive(project,out),/материал/i)
  await assert.rejects(fs.stat(out),{code:'ENOENT'})
  await makeArchive(file,undefined,{'solutions/main.cpp':'// swapped'})
  const dest=join(folder,'incomplete')
  await assert.rejects(createProject(dest,src.data,undefined,src.tests),/ZIP/)
  assert.deepEqual(await fs.readdir(dest),[])
})

test('сбой дозагрузки не удаляет правки учителя в материалах',async t=>{
  const {workspace,download,root,remote,api}=await setup(t)
  await createProject(root,remote.data)
  await workspace.store.bind(root,'key/5',remote.data,7)
  const file=join(root,'polygon/materials/solutions/main.cpp')
  const copy=fs.copyFile
  t.mock.method(fs,'copyFile',async(src,target,...args)=>{
    if(target===join(root,'tests/01')){
      await fs.writeFile(file,'IDE')
      throw Error('Нет места')
    }
    return copy(src,target,...args)
  })
  await assert.rejects(download(),/Нет места/)
  assert.equal(await fs.readFile(file,'utf8'),'IDE')
  await assert.rejects(fs.stat(join(root,'tests')),{code:'ENOENT'})
})

test('изображение остаётся на исходном пути, большие числа не округляются, старый PDF не выдаётся за новый',async t=>{
  const {file,root,folder}=await setup(t)
  const {readArchive,exportArchive}=require('../dist/archive')
  const image=Buffer.from('89504e470d0a1a0a','hex')
  await makeArchive(file,undefined,{
    'statements/.resources/img.png':image,
    'statements/.pdf/russian/problem.pdf':'%PDF-old',
    'statements/russian/problem-properties.json':'{"opaque":9007199254740993}'
  })
  const src=await readArchive(file)
  assert.equal(src.skipped,1)
  const p=await createProject(root,src.data,undefined,src.tests,src.resources)
  const out=join(folder,'edited.zip')
  await exportArchive(p,out)
  const next=await readArchive(out)
  assert.equal(next.pdf,undefined)
  assert.deepEqual(next.resources.get('img.png'),image)
  assert.deepEqual(next.tests.materials.index.images,['statements/.resources/img.png'])
  assert.match(JSON.stringify(next.tests.materials.index.properties),/9007199254740993/)
})

test('дозагрузка берёт даже неиспользуемое изображение из ZIP и не подменяет локальное',async t=>{
  const {workspace,download,root,remote,file,folder}=await setup(t)
  const {readArchive,exportArchive}=require('../dist/archive')
  const project=await createProject(root,remote.data)
  await workspace.store.bind(root,'key/5',remote.data,7)
  const image=Buffer.from('89504e470d0a1a0a','hex')
  await makeArchive(file,undefined,{'statements/.resources/logo.png':image})
  const dir=join(root,'statement/resources'),logo=join(dir,'logo.png')
  await fs.mkdir(dir)
  const local=Buffer.concat([image,Buffer.from('IDE')])
  await fs.writeFile(logo,local)
  await assert.rejects(download(),/logo.png/)
  assert.deepEqual(await fs.readFile(logo),local)
  await assert.rejects(fs.stat(join(root,'polygon')),{code:'ENOENT'})
  await fs.unlink(logo)
  await download()
  const dest=join(folder,'result.zip')
  await exportArchive(project,dest)
  assert.deepEqual((await readArchive(dest)).resources.get('logo.png'),image)
})

test('вложенные пары без числовых строк сохраняют judging и служебные поля примеров',async t=>{
  const {file,root,folder}=await setup(t)
  const {readArchive,exportArchive}=require('../dist/archive')
  const {ZipFile}=require('yazl')
  const zip=new ZipFile()
  zip.addBuffer(Buffer.from('<problem><judging custom="yes"><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit><input-path-pattern>tests/sub/%02d.in</input-path-pattern></testset></judging></problem>'),'problem.xml')
  zip.addBuffer(Buffer.from('1 2'),'tests/sub/01.in')
  zip.addBuffer(Buffer.from('old'),'statements/russian/tutorial.html')
  zip.addBuffer(Buffer.from(JSON.stringify({name:'Sum',legend:'Test',sampleTests:[{input:'a',output:'b',custom:'keep'}]})),'statements/russian/problem-properties.json')
  zip.end()
  await require('node:stream/promises').pipeline(zip.outputStream,require('node:fs').createWriteStream(file))
  const src=await readArchive(file)
  const p=await createProject(root,src.data,undefined,src.tests)
  const dest=join(folder,'edited.zip')
  await exportArchive(p,dest)
  const next=await readArchive(dest)
  assert.match(next.tests.judging,/custom="yes"/)
  assert.match(next.tests.judging,/tests\/sub\/%02d.in/)
  assert.equal(next.data.examples[0].custom,'keep')
  assert.deepEqual([...next.tests.materials.entries.keys()],['tests/sub/01.in'])
})

test('подмена исходника ссылкой после проверки не попадает в ZIP',async t=>{
  const {download,root,folder,file}=await setup(t)
  const {exportArchive}=require('../dist/archive')
  await download()
  const project=await require('../dist/project').openProject(root)
  const source=join(root,'polygon/materials/solutions/main.cpp')
  const open=fs.open
  t.mock.method(fs,'open',async(path,...args)=>{
    if(path.endsWith('.tmp')){
      await fs.unlink(source)
      await fs.symlink(file,source)
    }
    return open(path,...args)
  })
  const dest=join(folder,'swapped.zip')
  await assert.rejects(exportArchive(project,dest),/файл|изменил/i)
  await assert.rejects(fs.stat(dest),{code:'ENOENT'})
})

test('история набора после перезапуска возвращает XML и двоичные пары, не меняя базу и посторонние файлы',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data:draft}=await download()
  const dir=join(root,'tests')
  const original=await fs.readFile(join(dir,'judging.xml'))
  const binary=Buffer.from([0,105,255,13,10])
  await fs.writeFile(join(dir,'01'),binary)
  await fs.unlink(join(dir,'01.a'))
  await fs.writeFile(join(dir,'notes.txt'),'IDE')
  await fs.writeFile(join(dir,'judging.xml'),original.toString().replace('<judging','<judging custom="yes"'))
  const {sheet}=await workspace.handle('tests',{draft})
  sheet.rows[0].sample=true
  await workspace.handle('saveTests',{draft,sheet})
  const restarted=new Workspace({},()=>true)
  restarted.project=await require('../dist/project').openProject(root)
  const act=(action,version)=>restarted.handle(action,{draft,version})
  const {list}=await act('testHistory')
  assert.equal(list.length,2)
  const before=await restarted.store.testBase(root)
  const preview=await act('testVersion',list[1].id)
  assert.deepEqual(preview.changed,['01','judging.xml'])
  assert.deepEqual(preview.added,['01.a'])
  assert.deepEqual(await fs.readFile(join(dir,'01')),binary)
  await act('restoreTests',list[1].id)
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'1 2\n')
  assert.equal(await fs.readFile(join(dir,'01.a'),'utf8'),'3\r\n')
  assert.deepEqual(await fs.readFile(join(dir,'judging.xml')),original)
  assert.deepEqual(await restarted.store.testBase(root),before)
  assert.equal((await act('testHistory')).list.length,3)
  assert.deepEqual((await act('testVersion',list[0].id)).removed,['01.a'])
  await act('restoreTests',list[0].id)
  assert.deepEqual(await fs.readFile(join(dir,'01')),binary)
  await assert.rejects(fs.stat(join(dir,'01.a')),{code:'ENOENT'})
  assert.match(await fs.readFile(join(dir,'judging.xml'),'utf8'),/custom="yes"/)
  assert.equal(await fs.readFile(join(dir,'notes.txt'),'utf8'),'IDE')
})

test('история не заменяет правки после сравнения и откатывает сбой второй записи',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data:draft}=await download()
  const act=(action,version)=>workspace.handle(action,{draft,version})
  const dir=join(root,'tests')
  const input=join(dir,'01'),answer=join(dir,'01.a')
  const {list}=await act('checkpointTests')
  assert.equal(list.length,1)
  const id=list[0].id
  await assert.rejects(act('restoreTests',id),/сравн/i)
  await fs.writeFile(input,'first')
  await act('testVersion',id)
  await fs.writeFile(input,'second')
  await assert.rejects(act('restoreTests',id),/изменил/i)
  assert.equal(await fs.readFile(input,'utf8'),'second')
  await fs.writeFile(answer,'new')
  await act('testVersion',id)
  const copy=fs.copyFile
  let failed=false
  t.mock.method(fs,'copyFile',async(src,target,...args)=>{
    if(!failed&&target===answer){failed=true;throw Error('Нет места')}
    return copy(src,target,...args)
  })
  await assert.rejects(act('restoreTests',id),/Нет места/)
  assert.equal(await fs.readFile(input,'utf8'),'second')
  assert.equal(await fs.readFile(answer,'utf8'),'new')
  assert.deepEqual((await fs.readdir(dir)).sort(),['01','01.a','README.md','judging.xml'])
})

test('повреждённые байты истории и подмена пути не меняют папку проекта',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data:draft}=await download()
  const act=(action,version)=>workspace.handle(action,{draft,version})
  const id=(await act('testHistory')).list[0].id
  const hash=require('../dist/versions').hash
  const history=join(profile,'versions',hash(root),'test-history')
  const input=join(root,'tests/01')
  await fs.writeFile(input,'IDE')
  await act('testVersion',id)
  await fs.writeFile(join(history,'files',hash('1 2\n')),'bad')
  await assert.rejects(act('restoreTests',id),/повреждён/)
  await fs.writeFile(join(history,id),JSON.stringify([['../problem.json',hash('bad')]]))
  await assert.rejects(act('testVersion',id),/повреждён/)
  assert.equal(await fs.readFile(input,'utf8'),'IDE')
  assert.equal((await require('../dist/project').openProject(root)).data.title,draft.title)
})

test('история хранит одинаковые байты один раз, ограничивает длину и восстанавливает самый старый снимок',async t=>{
  const {workspace,root,remote}=await setup(t)
  workspace.project=await createProject(root,remote.data)
  const act=(action,version)=>workspace.handle(action,{draft:remote.data,version})
  const hash=require('../dist/versions').hash
  const dir=join(root,'tests')
  await fs.mkdir(dir)
  for(let i=0;i<22;i++){
    await fs.writeFile(join(dir,'01'),String(i))
    await fs.writeFile(join(dir,'01.a'),String(i))
    await act('checkpointTests')
  }
  const {list}=await act('testHistory')
  assert.equal(list.length,20)
  const files=join(profile,'versions',hash(root),'test-history/files')
  assert.equal((await fs.readdir(files)).length,20)
  const id=list.at(-1).id
  await fs.writeFile(join(dir,'01'),'IDE')
  await act('testVersion',id)
  const copy=fs.copyFile
  let fail=true
  t.mock.method(fs,'copyFile',async(src,target,...args)=>{
    if(fail&&target===join(dir,'01.a')){fail=false;throw Error('Нет места')}
    return copy(src,target,...args)
  })
  await assert.rejects(act('restoreTests',id),/Нет места/)
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'IDE')
  await act('testVersion',id)
  await act('restoreTests',id)
  assert.equal((await act('testHistory')).list.length,20)
  assert.equal(await fs.readFile(join(dir,'01'),'utf8'),'2')
  assert.equal(await fs.readFile(join(dir,'01.a'),'utf8'),'2')
})

test('правка из IDE между публикацией и проверкой переживает откат восстановления',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data:draft}=await download()
  const act=(action,version)=>workspace.handle(action,{draft,version})
  const id=(await act('testHistory')).list[0].id
  const input=join(root,'tests/01')
  await fs.writeFile(input,'local')
  await act('testVersion',id)
  const copy=fs.copyFile
  let replaced=false
  t.mock.method(fs,'copyFile',async(src,target,...args)=>{
    await copy(src,target,...args)
    if(!replaced&&target===input){
      replaced=true
      await fs.writeFile(input,'from IDE')
    }
  })
  await assert.rejects(act('restoreTests',id),/резервные копии/)
  assert.equal(await fs.readFile(input,'utf8'),'from IDE')
  const backup=(await fs.readdir(join(root,'tests'))).find(name=>name.startsWith('.polydesk-restore-'))
  assert.equal(await fs.readFile(join(root,'tests',backup,'old-01'),'utf8'),'local')
})

test('поздняя запись через открытый дескриптор исходника не теряется при восстановлении',async t=>{
  const {workspace,download,root}=await setup(t)
  const {data:draft}=await download()
  const act=(action,version)=>workspace.handle(action,{draft,version})
  const id=(await act('testHistory')).list[0].id
  const input=join(root,'tests/01')
  await fs.writeFile(input,'local')
  await act('testVersion',id)
  const handle=await fs.open(input,'a')
  t.after(()=>handle.close())
  const copy=fs.copyFile
  let edited=false
  t.mock.method(fs,'copyFile',async(src,target,...args)=>{
    if(!edited&&target===input){
      edited=true
      await handle.writeFile(' + IDE')
    }
    await copy(src,target,...args)
  })
  await assert.rejects(act('restoreTests',id),/изменил/i)
  assert.equal(await fs.readFile(input,'utf8'),'local + IDE')
})

async function syncedTests(t,duplicate=false,closed=false){
  const f=await setup(t)
  const {workspace,api,remote,download,root,file}=f
  const identical=duplicate==='identical'
  const xml=(await fs.readFile('../docs/examples/judging.xml','utf8')).replace(' sample="true"',closed?'':' sample="true"')
    .replace('method="manual" group="B"',
    identical?'method="manual" group="A" sample="true" extra="keep"':'method="manual" group="B" extra="keep"')
  const answers=['3\n',identical?'3\n':'5\n']
  await makeArchive(file,'<problem revision="7">'+xml+'</problem>',{'tests/01.a':answers[0],'tests/02':duplicate?'1 2\n':'2 3\n','tests/02.a':answers[1]})
  const {data:draft}=await download()
  Object.assign(remote,{owner:'me',access:'OWNER',name:'sum'})
  const rows=['1 2\n',duplicate?'1 2\n':'2 3\n'].map((input,i)=>({index:i+1,manual:true,inputBase64:Buffer.from(input).toString('base64'),
    group:i&&!identical?'B':'A',useInStatements:!closed&&(i===0||identical)}))
  const groups=['A','B'].map((name,i)=>({name,pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:i?['A']:[]}))
  const actions=[]
  api.packageInfo=async()=>readyPackage([],{accessType:'OWNER'})
  api.summary=async()=>({owner:remote.owner,accessType:remote.access,id:5,name:'sum',revision:7,workingCopyRevision:7,modified:remote.modified})
  api.call=async method=>{
    actions.push(method)
    if(method==='problem.tests') return structuredClone(rows)
    if(method==='problem.viewTestGroup') return structuredClone(groups)
    assert.fail('Unexpected call '+method)
  }
  api.saveTestData=async(index,answer,path)=>{
    assert.equal(answer,true)
    await fs.writeFile(path,answers[index-1],{flag:'wx'})
  }
  const act=(action,choices)=>workspace.handle(action,{draft,choices,auth:{id:'5'}})
  const folder=join(root,'tests')
  const write=(name,value)=>fs.writeFile(join(folder,name),value)
  const read=name=>fs.readFile(join(folder,name),'utf8')
  return {...f,rows,answers,groups,actions,act,write,read,draft}
}

test('Pull набора без новой ревизии объединяет разные тесты, ответы и группы и хранит серверную базу',async t=>{
  const {remote,act,write,read,rows,answers,groups,actions,root,workspace}=await syncedTests(t)
  await write('01','mine')
  remote.modified=true
  rows[1].inputBase64=Buffer.from('20 30\n').toString('base64')
  rows[1].description='new'
  answers[1]='50\n'
  groups[1].feedbackPolicy='POINTS'
  await act('polygon')
  const preview=await act('compareTests')
  assert.equal(preview.conflicts.length,0)
  assert.ok(preview.mine.some(x=>x.includes('01')))
  assert.ok(preview.theirs.some(x=>x.includes('02')))
  assert.equal(await read('02'),'2 3\n')
  await act('pullTests',{})
  assert.equal(await read('01'),'mine')
  assert.equal(await read('02'),'20 30\n')
  assert.equal(await read('02.a'),'50\n')
  assert.match(await read('judging.xml'),/extra="keep".*description="new"/)
  assert.match(await read('judging.xml'),/feedback-policy="points"/)
  assert.equal((await workspace.store.testBase(root)).revision,7)
  assert.deepEqual((await act('checkTests')).differences,['Изменён 01'])
  await act('polygon')
  const after=await act('compareTests')
  assert.deepEqual(after.theirs,[])
  assert.equal(after.mine.length,1)
  assert.equal(actions.some(s=>/save|commit|preview/i.test(s)),false)
})

test('Pull отклоняет тот же modified с новыми байтами, требует решения конфликта и повторно проверяет владельца',async t=>{
  const {act,write,read,remote,rows,answers,api,actions}=await syncedTests(t)
  remote.modified=true
  await write('02','IDE')
  rows[1].inputBase64=Buffer.from('server').toString('base64')
  await act('polygon')
  const plan=await act('compareTests')
  assert.equal(plan.conflicts.length,1)
  await assert.rejects(act('pullTests',{}),/вариант/)
  const choices={[plan.conflicts[0].id]:'other'}
  await act('compareTests')
  answers[1]='new answer'
  await assert.rejects(act('pullTests',choices),/изменил|устарел/)
  assert.equal(await read('02'),'IDE')
  await act('compareTests')
  await act('pullTests',choices)
  assert.equal(await read('02'),'server')
  assert.equal(await read('02.a'),'new answer')
  await act('polygon')
  const count=actions.length
  api.summary=async()=>({accessType:'WRITE',owner:'other'})
  await assert.rejects(act('compareTests'),/владел/i)
  assert.equal(actions.length,count)
})

test('перенумерация в Polygon не теряет локальную правку другого файла или неизвестный атрибут XML',async t=>{
  const {act,write,read,rows,answers}=await syncedTests(t)
  await write('02.a','IDE')
  rows.reverse().forEach((row,i)=>row.index=i+1)
  answers.reverse()
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts,[])
  await act('pullTests',{})
  assert.equal(await read('01'),'2 3\n')
  assert.equal(await read('01.a'),'IDE')
  assert.equal(await read('02'),'1 2\n')
  assert.match(await read('judging.xml'),/<test method="manual" group="B" extra="keep"\/>\s*<test method="manual" group="A"/)
})

test('после чистой перестановки сверка не показывает ложную правку XML',async t=>{
  const {act,rows,answers}=await syncedTests(t)
  rows.reverse().forEach((row,i)=>row.index=i+1)
  answers.reverse()
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  assert.deepEqual((await act('checkTests')).differences,[])
})

test('выбор порядка не затирает независимые правки пар и локальное добавление',async t=>{
  const {act,rows,answers,write,read}=await syncedTests(t)
  const xml=await read('judging.xml')
  await write('judging.xml',xml.replace('2</test-count>','3</test-count>').replace('</tests>','<test method="manual"/></tests>'))
  await write('03','added')
  await write('01.a','local')
  rows.reverse().forEach((row,i)=>row.index=i+1)
  answers.reverse()
  answers[0]='remote'
  await act('polygon')
  const plan=await act('compareTests')
  assert.ok(plan.conflicts.some(x=>x.id==='order'))
  assert.ok(plan.mine.some(x=>x.includes('Тест 01')))
  await act('pullTests',{order:'other'})
  assert.equal(await read('01.a'),'remote')
  assert.equal(await read('02.a'),'local')
  assert.equal(await read('03'),'added')
})

test('удаление изменённой пары из рабочей копии требует выбора, принятие удаления сохраняет историю',async t=>{
  const {act,rows,answers,write,read}=await syncedTests(t)
  await write('02','локально')
  rows.pop()
  answers.pop()
  await act('polygon')
  const plan=await act('compareTests')
  assert.equal(plan.conflicts.length,1)
  assert.equal(plan.conflicts[0].other,'удалено')
  await act('pullTests',{[plan.conflicts[0].id]:'other'})
  await assert.rejects(read('02'),{code:'ENOENT'})
  await assert.rejects(read('02.a'),{code:'ENOENT'})
  assert.equal((await act('testHistory')).list.length,2)
})

test('одинаковые входы различаются по ответу и свойствам, остаётся правильная строка XML',async t=>{
  const {act,rows,answers,read}=await syncedTests(t,true)
  rows.shift()
  rows[0].index=1
  answers.shift()
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts,[])
  await act('pullTests',{})
  assert.equal(await read('01.a'),'5\n')
  assert.match(await read('judging.xml'),/group="B" extra="keep"/)
})

test('локальные баллы группы остаются при Pull политики с сайта',async t=>{
  const {act,groups,write,read}=await syncedTests(t)
  const xml=await read('judging.xml')
  await write('judging.xml',xml.replace('<group name="B"','<group name="B" points="50"'))
  groups[1].feedbackPolicy='NONE'
  await act('polygon')
  assert.deepEqual((await act('compareTests')).conflicts,[])
  await act('pullTests',{})
  assert.match(await read('judging.xml'),/<group name="B" points="50".*feedback-policy="none"/)
})

test('решение оставить правку после удаления сохраняет связанную группу',async t=>{
  const {act,groups,rows,answers,write,read}=await syncedTests(t)
  await write('02.a','IDE')
  rows.pop()
  answers.pop()
  groups.pop()
  await act('polygon')
  const plan=await act('compareTests')
  await act('pullTests',Object.fromEntries(plan.conflicts.map(c=>[c.id,'local'])))
  assert.equal(await read('02.a'),'IDE')
  assert.match(await read('judging.xml'),/<group name="B"/)
})

test('удаление группы в Polygon требует выбора при локальной правке только баллов',async t=>{
  const {act,groups,rows,write,read}=await syncedTests(t)
  const xml=(await read('judging.xml')).replace('<group name="B"','<group name="B" points="50"')
  await write('judging.xml',xml)
  rows[1].group='A'
  groups.pop()
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts.map(c=>c.id),['group:B'])
  assert.match(plan.conflicts[0].local,/50/)
  await assert.rejects(act('pullTests',{}),/вариант/)
  assert.equal(await read('judging.xml'),xml)
  await act('compareTests')
  await act('pullTests',{'group:B':'local'})
  assert.match(await read('judging.xml'),/<group name="B" points="50"/)
  assert.match(await read('judging.xml'),/<test method="manual" group="A" extra="keep"/)
})

test('при конфликте баллов можно подтвердить удаление группы и восстановить баллы из истории',async t=>{
  const {act,groups,rows,write,read,workspace,remote}=await syncedTests(t)
  const xml=(await read('judging.xml')).replace('<group name="B"','<group name="B" points="50"')
  await write('judging.xml',xml)
  rows[1].group='A'
  groups.pop()
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{'group:B':'other'})
  assert.doesNotMatch(await read('judging.xml'),/<group name="B"/)
  const {id:version}=(await act('testHistory')).list[0]
  const request={draft:remote.data,version}
  await workspace.handle('testVersion',request)
  await workspace.handle('restoreTests',request)
  assert.equal(await read('judging.xml'),xml)
})

const groupNames=xml=>Array.from(xml.matchAll(/<group name="([^"]+)"/g),m=>m[1])

test('Pull показывает и переносит перестановку групп без изменения параметров',async t=>{
  const {act,groups,read}=await syncedTests(t)
  groups.reverse()
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.theirs,['Порядок групп: B, A'])
  assert.deepEqual(plan.conflicts,[])
  await act('pullTests',{})
  const xml=await read('judging.xml')
  assert.deepEqual(groupNames(xml),['B','A'])
  assert.match(xml,/<group name="B"[^>]*>\s*<dependencies>\s*<dependency group="A"/)
  assert.deepEqual((await act('checkTests')).differences,[])
  await act('polygon')
  assert.deepEqual((await act('compareTests')).theirs,[])
})

test('локальный порядок групп сохраняется при смене политики в Polygon и вставке новой группы',async t=>{
  const {act,groups,write,read}=await syncedTests(t)
  const xml=await read('judging.xml')
  await write('judging.xml',xml.replace(/(<group name="A"[^>]*\/>)(\s*)(<group name="B"[\s\S]*?<\/group>)/,'$3$2$1'))
  groups[1].feedbackPolicy='NONE'
  groups.splice(1,0,{...groups[0],name:'C'})
  await act('polygon')
  const plan=await act('compareTests')
  assert.ok(plan.mine.includes('Порядок групп: B, A'))
  assert.deepEqual(plan.conflicts,[])
  await act('pullTests',{})
  const result=await read('judging.xml')
  assert.deepEqual(groupNames(result),['B','A','C'])
  assert.match(result,/<group name="B"[^>]*feedback-policy="none"/)
})

for(const side of ['local','other']) test('разные перестановки групп требуют выбора порядка · '+side,async t=>{
  const {act,groups,read,write}=await syncedTests(t)
  groups.push({...groups[0],name:'C'})
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  const xml=(await read('judging.xml')).replace(/(<group name="A"[^>]*\/>)(\s*)(<group name="B"[\s\S]*?<\/group>)/,'$3$2$1')
    .replace('<group name="B"','<group name="B" extra="keep" points="40"')
  await write('judging.xml',xml)
  groups.unshift(groups.pop())
  groups[2].feedbackPolicy='NONE'
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts.map(c=>c.id),['groupOrder'])
  await assert.rejects(act('pullTests',{}),/вариант/)
  assert.equal(await read('judging.xml'),xml)
  await act('compareTests')
  await act('pullTests',{groupOrder:side})
  const result=await read('judging.xml')
  assert.deepEqual(groupNames(result),side==='local'?['B','A','C']:['C','A','B'])
  assert.match(result,/<group name="B" extra="keep" points="40"[^>]*feedback-policy="none"/)
  await act('polygon')
  assert.deepEqual((await act('compareTests')).theirs,[])
})

test('при замене вместе с перестановкой Pull не решает сам, к какой строке привязать расширения XML',async t=>{
  const {act,rows,answers,read}=await syncedTests(t)
  const xml=await read('judging.xml')
  rows.reverse().forEach((row,i)=>row.index=i+1)
  answers.reverse()
  rows[0].inputBase64=Buffer.from('new').toString('base64')
  answers[0]='new answer'
  await act('polygon')
  await assert.rejects(act('compareTests'),/Неоднозначная перенумерация/)
  await assert.rejects(act('pullTests',{}),/Сначала сравните/)
  assert.equal(await read('judging.xml'),xml)
  assert.equal(await read('02.a'),'5\n')
})

test('полностью одинаковые строки с разными расширениями XML безопасны до неоднозначной замены',async t=>{
  const {act,rows,answers,write,read}=await syncedTests(t,'identical')
  const xml=(await read('judging.xml')).replace('<test method="manual"','<test custom="first" method="manual"')
  await write('judging.xml',xml)
  await act('polygon')
  assert.deepEqual((await act('compareTests')).theirs,[])
  rows[0].inputBase64=Buffer.from('other').toString('base64')
  answers[0]='changed'
  await assert.rejects(act('compareTests'),/Неоднозначная перенумерация/)
  await assert.rejects(act('pullTests',{}),/Сначала сравните/)
  assert.equal(await read('judging.xml'),xml)
})

test('недоступный ответ при повторной загрузке не меняет файлы, историю или базу',async t=>{
  const {act,api,answers,workspace,root,read}=await syncedTests(t)
  const base=await workspace.store.testBase(root)
  const history=await act('testHistory')
  answers[0]='new'
  await act('polygon')
  await act('compareTests')
  const {Polygon}=require('../dist/polygon')
  const client=new Polygon({id:'5',key:'fake',secret:'fake'})
  client.request=async(method,params)=>{
    assert.equal(method,'problem.testAnswer')
    return params.testIndex==='1'?new Response('new'):Response.json({status:'FAILED'})
  }
  api.saveTestData=client.saveTestData.bind(client)
  await assert.rejects(act('pullTests',{}),/не вернул ответ.*2/)
  assert.equal(await read('01.a'),'3\n')
  assert.equal(await read('02.a'),'5\n')
  assert.deepEqual(await workspace.store.testBase(root),base)
  assert.deepEqual(await act('testHistory'),history)
})

test('повторный Pull после сбоя записи базы сохраняет правку IDE и предыдущий снимок',async t=>{
  const {act,answers,workspace,root,read,write,draft}=await syncedTests(t)
  const base=await workspace.store.testBase(root)
  await write('02.a','IDE')
  answers[0]='new'
  await act('polygon')
  await act('compareTests')
  t.mock.method(workspace.store,'bindTests',async()=>{throw Error('ENOSPC')},{times:1})
  const partial=await act('pullTests',{})
  assert.match(partial.message,/сохранён.*общая версия не обновлена/)
  assert.equal(partial.restoredExamples[0].output,'new')
  draft.examples=partial.restoredExamples
  assert.deepEqual(await workspace.store.testBase(root),base)
  assert.equal(await read('01.a'),'new')
  const history=await act('testHistory')
  await act('polygon')
  assert.deepEqual((await act('compareTests')).conflicts,[])
  await act('pullTests',{})
  assert.equal(await read('02.a'),'IDE')
  assert.deepEqual(await act('testHistory'),history)
  assert.deepEqual((await act('checkTests')).differences,['Изменён 02.a'])
})

test('после удаления и замены одинаковых тестов нельзя выбирать строку XML по номеру',async t=>{
  const {act,rows,answers,read}=await syncedTests(t,'identical')
  const xml=await read('judging.xml')
  rows.pop()
  rows[0].inputBase64=Buffer.from('other').toString('base64')
  answers[0]='changed'
  await act('polygon')
  await assert.rejects(act('compareTests'),/Неоднозначная перенумерация/)
  assert.equal(await read('judging.xml'),xml)
})

test('изменение обоих описаний одинаковых тестов не даёт определить их порядок',async t=>{
  const {act,rows}=await syncedTests(t,'identical')
  rows[0].description='первая правка'
  rows[1].description='вторая правка'
  await act('polygon')
  await assert.rejects(act('compareTests'),/Неоднозначная перенумерация/)
})

function groupFailure(api,comment){
  const {Polygon}=require('../dist/polygon')
  const client=new Polygon({id:'5',key:'fake',secret:'fake'})
  client.request=async()=>Response.json({status:'FAILED',comment},{status:400})
  const call=api.call
  api.call=(method,args)=>method==='problem.viewTestGroup'?client.call(method,args):call(method,args)
}

const disabled='testset: Test groups are disabled for the specified testset'

test('Pull получает ответы при отключённых группах, остальные ошибки HTTP 400 не скрываются',async t=>{
  const {act,rows,answers,api,read}=await syncedTests(t)
  for(const row of rows) delete row.group
  const original=api.call
  api.call=(method,args)=>method==='problem.viewTestGroup'?[]:original(method,args)
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  answers[1]='6\r\n'
  await act('polygon')
  groupFailure(api,'testset: Another error')
  await assert.rejects(act('compareTests'),/HTTP 400/)
  groupFailure(api,disabled)
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts,[])
  assert.equal(plan.theirs.length,1)
  await act('pullTests',{})
  assert.equal(await read('02.a'),'6\r\n')
  assert.deepEqual((await act('checkTests')).differences,[])
})

test('отключение групп в Polygon не считается удалением прежних групп',async t=>{
  const {act,rows,api,read}=await syncedTests(t)
  const xml=await read('judging.xml')
  for(const row of rows) delete row.group
  groupFailure(api,disabled)
  await act('polygon')
  await assert.rejects(act('compareTests'),/отключены группы/)
  assert.equal(await read('judging.xml'),xml)
})

test('ответы и входы CRLF из API совпадают с LF в Linux ZIP, содержимое из IDE сохраняется',async t=>{
  const {act,rows,answers,write,read}=await syncedTests(t)
  for(const row of rows) row.inputBase64=Buffer.from(Buffer.from(row.inputBase64,'base64').toString().replace('\n','\r\n')).toString('base64')
  answers.splice(0,2,'3\r\n','5\r\n')
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.theirs,[])
  await write('01.a','IDE\r\n')
  rows.reverse().forEach((row,i)=>row.index=i+1)
  answers.reverse()
  const changed=await act('compareTests')
  assert.deepEqual(changed.conflicts,[])
  await act('pullTests',{})
  assert.equal(await read('02.a'),'IDE\r\n')
  assert.equal(await read('01.a'),'5\n')
  assert.equal(await read('02'),'1 2\n')
  assert.deepEqual((await act('checkTests')).differences,['Изменён 02.a'])
})

test('Pull сохраняет новые байты и не принимает двоичные данные за вариант текста LF',async t=>{
  const {act,rows,answers,read,root}=await syncedTests(t)
  rows[0].inputBase64=Buffer.from('1 3\r\n').toString('base64')
  answers[0]=Buffer.from([0,13,10,255])
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  assert.equal(await read('01'),'1 3\r\n')
  assert.deepEqual(await fs.readFile(join(root,'tests/01.a')),answers[0])
})

test('целые баллы API не меняют десятичную запись XML из пакета Polygon',async t=>{
  const {act,rows,read,write,workspace,root}=await syncedTests(t)
  const xml=(await read('judging.xml')).replace('group="A" sample','group="A" points="0.0" sample').replace('group="B" extra','group="B" points="30.0" extra')
  await write('judging.xml',xml)
  const base=await workspace.store.testBase(root)
  base.rows[0].points='0.0'
  base.rows[1].points='30.0'
  await workspace.store.bindTests(root,'key/5',base)
  rows[0].points=0
  rows[1].points=30
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.theirs,[])
  rows[0].points=0.25
  const next=await act('compareTests')
  assert.equal(next.theirs.length,1)
  await act('pullTests',{})
  assert.equal(await read('judging.xml'),xml.replace('points="0.0"','points="0.25"'))
})

test('перестановка одинаковых пар с разными баллами API переносит XML нужного теста',async t=>{
  const {act,rows,read,write,workspace,root}=await syncedTests(t,'identical')
  await write('judging.xml',(await read('judging.xml')).replace('sample="true"','sample="true" points="10.0"').replace('extra="keep"','extra="keep" points="20.0"'))
  const base=await workspace.store.testBase(root)
  base.rows[0].points='10.0'
  base.rows[1].points='20.0'
  await workspace.store.bindTests(root,'key/5',base)
  rows[0].points=20
  rows[1].points=10
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.theirs,['Порядок: 02, 01'])
  await act('pullTests',{})
  assert.match(await read('judging.xml'),/extra="keep" points="20.0"[\s\S]+points="10.0"/)
})

test('новый ответ сохраняет CRLF при совпадении текста с ответом другого теста',async t=>{
  const {act,answers,read}=await syncedTests(t)
  answers[1]='3\r\n'
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  assert.equal(await read('02.a'),'3\r\n')
})

async function changedSet(t,closed=false){
  const f=await syncedTests(t,false,closed)
  const {act,api,remote,workspace,rows,answers,groups,write,read}=f
  const calls=[]
  const original=api.call
  api.call=async(method,args)=>{
    if(!method.startsWith('problem.save')) return original(method,args)
    calls.push({method,args})
    remote.modified=true
    if(method==='problem.saveTest'){
      if(closed&&args.testIndex==='1'){
        rows[0].description=args.testDescription
        return
      }
      assert.equal(args.testIndex,'2')
      if(args.testInput){
        rows[1].inputBase64=Buffer.from(args.testInput.replace(/\r?\n/g,'\r\n')).toString('base64')
        answers[1]='15\r\n'
      }
      if(args.testGroup) rows[1].group=args.testGroup
      if(args.testDescription) rows[1].description=args.testDescription
    } else if(method==='problem.saveTestGroup'){
      assert.equal(args.group,'B')
      groups[1].feedbackPolicy=args.feedbackPolicy
    } else assert.fail(method)
  }
  await write('02','7 8\n')
  await write('02.a','15\n')
  await write('judging.xml',(await read('judging.xml')).replace('name="B" points-policy="each-test" feedback-policy="complete"','name="B" points-policy="each-test" feedback-policy="none"'))
  await act('polygon')
  const send=update=>workspace.handle('updateTests',{auth:{id:'5'},draft:f.draft,update})
  return {...f,send,calls}
}

test('выборочный Push изменяет закрытый вход, сверяет ответ и оставляет настройки группы для следующего шага',async t=>{
  const {act,send,read,calls}=await changedSet(t)
  const plan=await act('compareTests')
  assert.deepEqual(plan.updates.map(x=>x.key),['row:1','group:B'])
  await send('row:1')
  assert.deepEqual(calls,[{method:'problem.saveTest',args:{problemId:'5',testset:'tests',testIndex:'2',testInput:'7 8\n'}}])
  assert.equal(await read('02.a'),'15\n')
  await act('polygon')
  const next=await act('compareTests')
  assert.deepEqual(next.theirs,[])
  assert.deepEqual(next.updates.map(x=>x.key),['group:B'])
  await send('group:B')
  assert.deepEqual(calls[1],{method:'problem.saveTestGroup',args:{problemId:'5',testset:'tests',group:'B',feedbackPolicy:'NONE'}})
  assert.deepEqual((await act('checkTests')).differences,[])
})

test('Push не принимает произвольный номер, изменения IDE, устаревшие данные и отмену',async t=>{
  const {act,send,write,calls,rows}=await changedSet(t)
  await act('compareTests')
  await assert.rejects(send('row:0'),/Выберите|недоступ/)
  await act('compareTests')
  await write('02','поздно')
  await assert.rejects(send('row:1'),/изменил|устарел/)
  await act('compareTests')
  rows[1].description='new'
  await assert.rejects(send('row:1'),/изменил|устарел/)
  assert.deepEqual((await act('compareTests')).updates,[])
  delete rows[1].description
  await act('compareTests')
  t.mock.method(dialog,'showMessageBoxSync',()=>0)
  assert.equal(await send('row:1'),undefined)
  assert.deepEqual(calls,[])
})

test('Push не повторяет запись после потери ответа и не обновляет базу после сторонней правки',async t=>{
  const {act,send,calls,workspace,root,api,rows}=await changedSet(t)
  const base=await workspace.store.testBase(root)
  const call=api.call
  api.call=async(method,args)=>{
    const value=await call(method,args)
    if(method==='problem.saveTest') rows[0].description='side effect'
    return value
  }
  await act('compareTests')
  await assert.rejects(send('row:1'),/Проверьте черновик/)
  assert.deepEqual(await workspace.store.testBase(root),base)
  assert.equal(calls.length,1)
  await assert.rejects(send('row:1'),/сравн/i)
  assert.equal(calls.length,1)
})

test('Push сохраняет отдельное отличие XML из IDE при изменении политики группы',async t=>{
  const {act,read,write,send}=await changedSet(t)
  await write('judging.xml',(await read('judging.xml')).replace('extra="keep"','extra="IDE"'))
  await act('compareTests')
  await send('group:B')
  assert.deepEqual((await act('checkTests')).differences,['Изменён 02','Изменён 02.a','Изменён judging.xml'])
  assert.match(await read('judging.xml'),/extra="IDE"/)
})

test('Push проверяет правку в том же черновике после последней проверки владельца',async t=>{
  const {act,api,calls,remote,send,rows}=await changedSet(t)
  remote.modified=true
  await act('polygon')
  await act('compareTests')
  const summary=api.summary
  let count=0
  api.summary=async()=>{
    if(++count===3) rows[1].description='late change'
    return summary()
  }
  await assert.rejects(send('row:1'),/изменил|устарел/)
  assert.deepEqual(calls,[])
})

test('изменение только описания теста не переписывает его вход и ответ',async t=>{
  const {act,write,read,send,calls}=await changedSet(t)
  await write('02','2 3\n')
  await write('02.a','5\n')
  await write('judging.xml',(await read('judging.xml')).replace('extra="keep"','extra="keep" description="two"'))
  await act('compareTests')
  await send('row:1')
  assert.deepEqual(calls,[{method:'problem.saveTest',args:{problemId:'5',testset:'tests',testIndex:'2',testDescription:'two'}}])
  assert.equal(await read('02.a'),'5\n')
})

test('несовпадающий ответ Polygon не скрывается после Push входа',async t=>{
  const {act,write,send,calls,workspace,root}=await changedSet(t)
  await write('02.a','999\n')
  const base=await workspace.store.testBase(root)
  await act('compareTests')
  await assert.rejects(send('row:1'),/ответ .a/)
  assert.equal(calls.length,1)
  assert.deepEqual(await workspace.store.testBase(root),base)
})

const batch=['row:1','group:B']

test('массовый Push проверяет выбор и показывает только отмеченные правки в порядке плана',async t=>{
  const {act,send,read,write,calls,rows,groups,workspace,root}=await changedSet(t)
  const xml=(await read('judging.xml')).replace('extra="keep"','extra="IDE"')
    .replace('name="A" points-policy="each-test"','name="A" points-policy="complete-group"')
  await write('judging.xml',xml)
  await write('01.a','локальная правка')
  rows[0].custom={keep:true}
  groups[1].extension='unchanged'
  const plan=await act('compareTests')
  assert.deepEqual(plan.updates.map(x=>x.key),['row:1','group:A','group:B'])
  let confirmed=0
  t.mock.method(dialog,'showMessageBoxSync',(_,options)=>{
    assert.match(options.detail,/#5.*\nТест 02\nВход 02.*\n+Группа B\nОбратная связь/)
    assert.doesNotMatch(options.detail,/Группа A/)
    return confirmed++
  })
  for(const keys of [[],['row:1','row:1'],['row:1','group:Z'],[null],{}])
    await assert.rejects(send(keys),/Выберите|недоступ/)
  assert.equal(await send(batch),undefined)
  assert.equal(calls.length,0)
  assert.equal((await send([...batch].reverse())).kind,'testSent')
  assert.deepEqual(calls.map(c=>c.args),[
    {problemId:'5',testset:'tests',testIndex:'2',testInput:'7 8\n'},
    {problemId:'5',testset:'tests',group:'B',feedbackPolicy:'NONE'}])
  assert.equal(await read('judging.xml'),xml)
  assert.equal(await read('01.a'),'локальная правка')
  assert.deepEqual(rows[0].custom,{keep:true})
  assert.equal(groups[1].extension,'unchanged')
  const base=await workspace.store.testBase(root)
  assert.match(base.xml,/extra="keep"/)
  assert.equal(base.groups[0].pointsPolicy,'each-test')
  await act('polygon')
  const next=await act('compareTests')
  assert.deepEqual(next.theirs,[])
  assert.deepEqual(next.updates.map(x=>x.key),['group:A'])
})

test('массовый Push после отказа второго запроса перечитывает набор и после перезапуска отправляет только остаток',async t=>{
  const {act,send,calls,api,workspace,root,draft,actions}=await changedSet(t)
  const call=api.call
  let reads
  api.call=async(method,args)=>{
    if(method==='problem.saveTestGroup'){
      reads=actions.length
      throw Error('соединение закрыто')
    }
    return call(method,args)
  }
  await act('compareTests')
  const retry=await send(batch)
  assert.equal(retry.kind,'setComparison')
  assert.match(retry.notice,/1 из 2/)
  assert.deepEqual(retry.updates.map(x=>x.key),['group:B'])
  assert.ok(actions.slice(reads).includes('problem.tests'))
  api.call=call
  const restarted=new Workspace({},()=>true)
  restarted.project=await require('../dist/project').openProject(root)
  restarted.connect=workspace.connect
  const run=(action,update)=>restarted.handle(action,{draft,auth:{id:'5'},update})
  await run('polygon')
  const next=await run('compareTests')
  assert.deepEqual(next.theirs,[])
  assert.deepEqual(next.updates.map(x=>x.key),['group:B'])
  await run('updateTests',['group:B'])
  assert.deepEqual(calls.map(c=>c.method),['problem.saveTest','problem.saveTestGroup'])
  assert.deepEqual((await run('checkTests')).differences,[])
})

test('массовый Push после потери подтверждения учитывает записанный вход и ждёт нового выбора',async t=>{
  const {act,send,calls,api,read,write}=await changedSet(t)
  await write('judging.xml',(await read('judging.xml')).replace('name="A" points-policy="each-test"','name="A" points-policy="complete-group"'))
  const call=api.call
  api.call=async(method,args)=>{
    const value=await call(method,args)
    if(method==='problem.saveTest') throw Error('потерян ответ')
    return value
  }
  await act('compareTests')
  const retry=await send(batch)
  assert.deepEqual(retry.updates.map(x=>x.key),['group:B'])
  assert.deepEqual(retry.theirs,[])
  assert.equal(calls.length,1)
  await send(['group:B'])
  assert.deepEqual(calls.map(c=>c.method),['problem.saveTest','problem.saveTestGroup'])
})

test('массовый Push останавливается после правки IDE между запросами и не меняет чужие байты',async t=>{
  const {act,send,calls,workspace,read,write}=await changedSet(t)
  const bind=workspace.store.bindTests.bind(workspace.store)
  t.mock.method(workspace.store,'bindTests',async(...args)=>{
    await bind(...args)
    await write('01.a','новый ответ IDE')
  })
  await act('compareTests')
  const retry=await send(batch)
  assert.match(retry.notice,/изменил/i)
  assert.equal(calls.length,1)
  assert.equal(await read('01.a'),'новый ответ IDE')
  assert.deepEqual(retry.updates.map(x=>x.key),['group:B'])
})

test('массовый Push при конфликте между запросами показывает сравнение без дальнейшей записи',async t=>{
  const {act,send,calls,workspace,groups,read}=await changedSet(t)
  const bind=workspace.store.bindTests.bind(workspace.store)
  t.mock.method(workspace.store,'bindTests',async(...args)=>{
    await bind(...args)
    groups[1].feedbackPolicy='POINTS'
  })
  await act('compareTests')
  const retry=await send(batch)
  assert.deepEqual(retry.updates,[])
  assert.deepEqual(retry.conflicts.map(c=>c.id),['group:B'])
  assert.equal(calls.length,1)
  assert.equal(groups[1].feedbackPolicy,'POINTS')
  assert.match(await read('judging.xml'),/feedback-policy="none"/)
})

test('массовый Push не принимает потерю неизвестного поля сервера при проверке первой записи',async t=>{
  const {act,api,send,groups,calls,workspace,root}=await changedSet(t)
  groups[0].custom='keep'
  const base=await workspace.store.testBase(root)
  const call=api.call
  api.call=async(method,args)=>{
    const value=await call(method,args)
    if(method==='problem.saveTest') delete groups[0].custom
    return value
  }
  await act('compareTests')
  const retry=await send(batch)
  assert.match(retry.notice,/не удалось подтвердить/i)
  assert.equal(calls.length,1)
  assert.deepEqual(retry.updates,[])
  assert.deepEqual(await workspace.store.testBase(root),base)
})

test('массовый Push до записи запрещает опустошить группу и создать цикл выбранным подмножеством',async()=>{
  const {updates,validateBatch}=require('../dist/testUpdate')
  const rows=['A','A','B'].map((group,i)=>({id:String(i+1),method:'manual',group}))
  const groups=['A','B','C','D'].map(name=>({name,pointsPolicy:'each-test',feedbackPolicy:'complete',dependencies:name==='C'?['A']:[]}))
  const server={rows,groups,files:new Map()}
  const sheet={rows:rows.map(r=>({...r,group:'B'})),groups:groups.map((g,i)=>({...g,dependencies:[['B'],['C'],['D'],[]][i]}))}
  const choices=updates(sheet,server.files,server)
  assert.deepEqual(choices.map(c=>c.key),['row:0','row:1','group:A','group:B','group:C'])
  await assert.rejects(validateBatch('',choices.slice(0,2),server.files,server),/последн|пуст/i)
  await assert.rejects(validateBatch('',choices.slice(2,4),server.files,server),/цикл/)
})

test('массовый Push двух тестов и группы валидирует поздний вход до первого запроса и сверяет каждую запись',async t=>{
  const {act,send,write,read,calls,api,workspace,root}=await changedSet(t,true)
  const keys=['row:0',...batch]
  await write('judging.xml',(await read('judging.xml')).replace('group="A"/>','group="A" description="first"/>'))
  await write('02','\0')
  await act('compareTests')
  await assert.rejects(send(keys),/UTF-8/)
  assert.equal(calls.length,0)
  await write('02','7 8\n')
  await act('compareTests')
  const answer=api.saveTestData
  let answers=0
  api.saveTestData=async(...args)=>{answers++;await answer(...args)}
  await send(keys)
  assert.equal(answers,8) // initial comparison and one full verification per change
  assert.deepEqual(calls.map(c=>c.args.testIndex??c.args.group),['1','2','B'])
  const base=await workspace.store.testBase(root)
  assert.equal(base.rows[0].description,'first')
  assert.equal(base.groups[1].feedbackPolicy,'none')
  assert.deepEqual((await act('checkTests')).differences,[])
})

test('массовый Push при потере прав останавливается и не читает тесты без владельца',async t=>{
  const {act,send,workspace,remote,actions,calls}=await changedSet(t)
  const bind=workspace.store.bindTests.bind(workspace.store)
  let count
  t.mock.method(workspace.store,'bindTests',async(...args)=>{
    await bind(...args)
    count=actions.length
    remote.access='WRITE'
  })
  await act('compareTests')
  await assert.rejects(send(batch),/владел/i)
  assert.equal(calls.length,1)
  assert.equal(actions.length,count)
  await assert.rejects(send(batch),/сравн/i)
})

test('массовый Push после разрыва во время проверки записи вновь сверяет результат до предложения остатка',async t=>{
  const {act,send,calls,api}=await changedSet(t)
  const answer=api.saveTestData
  let offline=true
  api.saveTestData=async(...args)=>{
    if(calls.length&&offline){
      offline=false
      throw Error('обрыв чтения')
    }
    await answer(...args)
  }
  await act('compareTests')
  const retry=await send(batch)
  assert.equal(calls.length,1)
  assert.deepEqual(retry.updates.map(c=>c.key),['group:B'])
  assert.deepEqual(retry.theirs,[])
})

test('после отказа до первой записи выбор можно исправить без потери сравнения',async t=>{
  const {act,send,write,calls}=await changedSet(t)
  await write('02','\0')
  await act('compareTests')
  await assert.rejects(send(batch),/UTF-8/)
  await send(['group:B'])
  assert.deepEqual(calls.map(c=>c.method),['problem.saveTestGroup'])
})

test('сбой сохранения общей версии после Push не запускает вторую запись и требует Pull',async t=>{
  const {act,send,calls,workspace,root}=await changedSet(t)
  const base=await workspace.store.testBase(root)
  t.mock.method(workspace.store,'bindTests',async()=>{throw Error('диск заполнен')})
  await act('compareTests')
  const retry=await send(batch)
  assert.match(retry.notice,/общая версия не сохранена/)
  assert.equal(calls.length,1)
  assert.deepEqual(retry.updates,[])
  assert.ok(retry.theirs.length)
  assert.deepEqual(await workspace.store.testBase(root),base)
})

test('ядро определяет остаток по порядку предпросмотра независимо от порядка ключей клиента',async t=>{
  const {compareSet}=require('../dist/testPull')
  const {api,workspace,root,remote,calls}=await changedSet(t)
  const readBase=()=>workspace.store.testBase(root)
  const base=await readBase()
  const plan=await compareSet(api,workspace.project,remote,base)
  const call=api.call
  api.call=async(method,args)=>{
    if(method==='problem.saveTestGroup') throw Error('обрыв')
    return call(method,args)
  }
  const retry=await compareSet(api,workspace.project,remote,base,{
    revision:plan.revision,update:['group:B','row:1'],history:workspace.testHistory(workspace.project),
    readBase,bind:snapshot=>workspace.store.bindTests(root,'key/5',snapshot),beforePush:()=>{}
  })
  assert.equal(calls.length,1)
  assert.deepEqual(retry.updates.map(c=>c.key),['group:B'])
})

test('массовый Push до первой записи проверяет правила выбранной группы из IDE',async t=>{
  const {act,send,read,write,calls,workspace,root}=await changedSet(t)
  const base=await workspace.store.testBase(root)
  for(const [field,value] of [['feedback-policy','none'],['points-policy','each-test']]){
    const xml=(await read('judging.xml')).replace('name="B" points-policy="each-test" feedback-policy="none"',match=>
      match.replace(field+'="'+value+'"',field+'="typo"'))
    await write('judging.xml',xml)
    const plan=await act('compareTests')
    assert.deepEqual(plan.updates.map(c=>c.key),batch)
    await assert.rejects(send(batch),/правила группы «B»/)
    assert.deepEqual(calls,[])
    assert.deepEqual(await workspace.store.testBase(root),base)
    assert.equal(await read('judging.xml'),xml)
    await write('judging.xml',xml.replace(field+'="typo"',field+'="'+value+'"'))
  }
  await act('compareTests')
  await send(batch)
  assert.deepEqual(calls.map(c=>c.method),['problem.saveTest','problem.saveTestGroup'])
})

for(const failedWrite of [true,false]){
  test('массовый Push сохраняет причину сбоя '+(failedWrite?'записи':'чтения')+' отдельно от неудачной сверки',async t=>{
    const {Polygon}=require('../dist/polygon')
    const {api,act,send,read,workspace,root,draft,calls}=await changedSet(t)
    const xml=await read('judging.xml')
    const client=new Polygon({id:'5',key:'PRIVATE',secret:'PRIVATE',pin:'PRIVATE'})
    const methods=[]
    t.mock.method(global,'fetch',async url=>{
      methods.push(url.split('/').pop())
      if(methods.length===1) return new Response('PRIVATE',{status:failedWrite?429:503,headers:{'Retry-After':failedWrite?'3':'19'}})
      if(methods.length===2) throw Object.assign(Error('PRIVATE'),{cause:{code:'ECONNRESET'}})
      return new Response('PRIVATE',{status:502,headers:{'Retry-After':'PRIVATE'}})
    })
    const {call,summary}=api
    let blocked=false
    api.call=async(method,args)=>{
      if(failedWrite&&method==='problem.saveTestGroup'){
        blocked=true
        return client.call(method,args)
      }
      if(!failedWrite&&calls.length&&method==='problem.tests'){
        blocked=true
        return client.call(method,args)
      }
      return call(method,args)
    }
    api.summary=()=>blocked?client.summary():summary()
    await act('compareTests')
    await assert.rejects(send(batch),e=>{
      assert.match(e.message,failedWrite?/problem\.saveTestGroup.*HTTP 429.*Retry-After 3/:/problem\.tests.*HTTP 503.*Retry-After 19/)
      assert.match(e.message,/сверка.*problems\.list.*ECONNRESET.*обновить сравнение.*problems\.list.*HTTP 502/i)
      const details=require('../dist/polygon').polygonFailures(e)
      assert.deepEqual(details,[
        {method:failedWrite?'problem.saveTestGroup':'problem.tests',status:failedWrite?429:503,retryAfter:failedWrite?'3':'19'},
        {method:'problems.list',code:'ECONNRESET'},
        {method:'problems.list',status:502}
      ])
      assert.doesNotMatch(e.message+JSON.stringify(details),/PRIVATE/)
      return true
    })
    assert.deepEqual(methods,[failedWrite?'problem.saveTestGroup':'problem.tests','problems.list','problems.list'])
    assert.deepEqual(calls.map(c=>c.method),['problem.saveTest'])
    assert.equal(await read('judging.xml'),xml)
    assert.equal(await read('02'),'7 8\n')
    assert.equal(await read('02.a'),'15\n')
    Object.assign(api,{call,summary})
    const reopened=new Workspace({},()=>true)
    reopened.project=await require('../dist/project').openProject(root)
    reopened.connect=workspace.connect
    const run=action=>reopened.handle(action,{draft,auth:{id:'5'}})
    await run('polygon')
    let next=await run('compareTests')
    if(!failedWrite){
      assert.ok(next.theirs.some(row=>row.includes('02')))
      assert.deepEqual(next.updates,[])
      assert.deepEqual(next.conflicts.map(c=>c.id),['row:1']) // Polygon вернул CRLF
      await reopened.handle('pullTests',{draft,auth:{id:'5'},choices:{'row:1':'other'}})
      await run('polygon')
      next=await run('compareTests')
    }
    assert.deepEqual(next.updates.map(c=>c.key),['group:B'])
    assert.deepEqual(next.conflicts,[])
    assert.equal(calls.length,1)
  })
}

test('PD-35 баллы, состав и очистка зависимостей сверяются без правки описания',async t=>{
  const {act,rows,api,groups,write,read,workspace,draft,remote}=await syncedTests(t)
  rows[1].points=30
  rows[0].group='B'
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  await write('judging.xml',(await read('judging.xml')).replace('group="B" extra="keep"','group="A" extra="keep"').replace('points="30"','points="35"').replace('<dependency group="A"/>',''))
  const {call}=api
  const sent=[]
  api.call=async(method,args)=>{
    if(method==='problem.saveTest'){
      remote.modified=true
      sent.push(args)
      rows[1].group=args.testGroup
      rows[1].points=Number(args.testPoints)
    }else if(method==='problem.saveTestGroup'){
      sent.push(args)
      groups[1].dependencies=[]
    }else return call(method,args)
  }
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.updates.map(c=>c.key),batch)
  await workspace.handle('updateTests',{auth:{id:'5'},draft,update:batch})
  assert.deepEqual(sent,[
    {problemId:'5',testset:'tests',testIndex:'2',testGroup:'A',testPoints:'35'},
    {problemId:'5',testset:'tests',group:'B',dependencies:''}
  ])
})

test('PD-35 режимы групп и баллов требуют отдельного выбора и перечитывания',async t=>{
  const {act,api,groups,rows,workspace,draft,read,write,remote}=await syncedTests(t)
  const {GroupsDisabledError}=require('../dist/polygon')
  const call=api.call,log=[]
  let enabled=true
  api.call=async(method,args)=>{
    if(method==='problem.viewTestGroup'&&!enabled) throw new GroupsDisabledError()
    if(!method.startsWith('problem.enable')) return call(method,args)
    log.push([method,args])
    remote.modified=true
    if(method==='problem.enablePoints') for(const row of rows){
      if(args.enable==='true') row.points=0
      else delete row.points
    }else{
      enabled=args.enable==='true'
      groups.splice(0)
      for(const row of rows) delete row.group
    }
  }
  const send=update=>workspace.handle('updateTests',{auth:{id:'5'},draft,update})
  const xml=await read('judging.xml')
  const plain=xml.replace(/ group="[AB]"/g,'').replace(/<groups>[\s\S]*?<\/groups>/,'')
  await write('judging.xml',plain.replaceAll('<test method','<test points="0" method'))
  await act('polygon')
  const first=await act('compareTests')
  assert.deepEqual(first.updates.map(u=>u.key),['mode:groups','mode:points'])
  await assert.rejects(send(['mode:points','mode:groups']),/отдельно/)
  assert.equal(log.length,0)
  for(const [key,value] of [['groups','false'],['points','true'],['points','false'],['groups','true']]){
    if(log.length===2) await write('judging.xml',plain)
    if(log.length===3) await write('judging.xml',xml)
    await act('polygon')
    await act('compareTests')
    await send('mode:'+key)
    assert.deepEqual(log.at(-1),['problem.enable'+(key==='groups'?'Groups':'Points'),
      {problemId:'5',...(key==='groups'?{testset:'tests'}:{}),enable:value}])
  }
  assert.equal(log.length,4)
  assert.equal(await read('judging.xml'),xml)
})

for(const mismatch of [false,true]) test('PD-35 возврат групп при включении '+(mismatch?'с другой зависимостью':'точно как в XML'),async t=>{
  const {act,api,groups,rows,workspace,draft,read,write,remote}=await syncedTests(t)
  const {GroupsDisabledError}=require('../dist/polygon')
  const call=api.call,log=[]
  api.call=async(method,args)=>{
    if(method==='problem.enableGroups'){
      log.push(args.enable)
      remote.modified=args.enable==='false'
      if(!remote.modified&&mismatch) groups[1].dependencies=[]
      return
    }
    if(remote.modified&&method==='problem.viewTestGroup') throw new GroupsDisabledError()
    if(remote.modified&&method==='problem.tests') return rows.map(({group,...row})=>row)
    return call(method,args)
  }
  const xml=await read('judging.xml')
  const send=async value=>{
    await write('judging.xml',value)
    await act('polygon')
    await act('compareTests')
    await workspace.handle('updateTests',{auth:{id:'5'},draft,update:['mode:groups']})
  }
  await send(xml.replace(/ group="[AB]"/g,'').replace(/<groups>[\s\S]*?<\/groups>/,''))
  if(mismatch) await assert.rejects(send(xml),/Не удалось подтвердить/)
  else {
    await send(xml)
    await act('polygon')
    const plan=await act('compareTests')
    assert.deepEqual([plan.mine,plan.theirs,plan.conflicts,plan.updates],[[],[],[],[]])
  }
  assert.deepEqual(log,['false','true'])
})

test('PD-35 сначала пополнить группу, затем перенести её прежний последний тест',async()=>{
  const {updates,validateBatch}=require('../dist/testUpdate')
  const rows=['A','A','B'].map((group,i)=>({id:String(i+1),method:'manual',group,points:''}))
  const groups=['A','B'].map(name=>({name,pointsPolicy:'each-test',feedbackPolicy:'complete',dependencies:[]}))
  const server={rows,groups,files:new Map()}
  const sheet={rows:rows.map((r,i)=>({...r,group:['B','A','A'][i]})),groups}
  const choices=updates(sheet,server.files,server)
  await validateBatch('',choices,server.files,server)
  await assert.rejects(validateBatch('',choices.slice(1),server.files,server),/последн/)
})

test('PD-35 явное сопоставление одинаковых тестов сохраняет XML, проверяет повтор и устаревание',async t=>{
  const {act,rows,answers,write,read,workspace,draft}=await syncedTests(t,'identical')
  await write('judging.xml',(await read('judging.xml')).replace('<test method="manual"','<test custom="first" method="manual"'))
  rows[0].inputBase64=Buffer.from('other').toString('base64')
  answers[0]='changed'
  await act('polygon')
  const map=await act('mapTests')
  assert.equal(map.kind,'testMapping')
  const choose=(server)=>workspace.handle('compareTests',{draft,auth:{id:'5'},mapping:{local:['01','02'],server}})
  await assert.rejects(choose(['02','02']),/повтор/)
  answers[0]='late'
  await assert.rejects(choose(['02','01']),/изменил/)
  await act('mapTests')
  const plan=await choose(['02','01'])
  assert.deepEqual(plan.updates,[])
  assert.deepEqual(plan.conflicts,[])
  await act('pullTests',{})
  assert.equal(await read('01'),'other')
  assert.equal(await read('01.a'),'late')
  assert.match(await read('judging.xml'),/extra="keep"[\s\S]*custom="first"/)
  await act('polygon')
  assert.deepEqual((await act('compareTests')).theirs,[])
})

test('PD-35 восстановление примеров требует выбора и откатывает тесты при сбое условия',async t=>{
  const {workspace,root,download}=await setup(t)
  const {data:initial}=await download()
  const id=(await workspace.handle('testHistory',{draft:initial})).list[0].id
  const draft={...initial,examples:[{input:'mine',output:'changed'}]}
  workspace.project=await require('../dist/project').saveProject(workspace.project,draft)
  const file=join(root,'tests/01')
  await fs.writeFile(file,'IDE')
  const act=(action,restoreExamples=false)=>workspace.handle(action,{draft,version:id,restoreExamples})
  assert.equal((await act('testVersion')).exampleChanges,true)
  const project=require('../dist/project')
  const mock=t.mock.method(project,'saveProject',async()=>{throw Error('Нет места')})
  await assert.rejects(act('restoreTests',true),/Нет места/)
  assert.equal(await fs.readFile(file,'utf8'),'IDE')
  mock.mock.restore()
  await act('testVersion')
  await act('restoreTests')
  assert.equal((await project.openProject(root)).data.examples[0].input,'mine')
  const preview=await act('testVersion')
  assert.equal(preview.exampleChanges,true)
  assert.deepEqual(preview.changed,[])
  await act('restoreTests',true)
  assert.deepEqual((await project.openProject(root)).data.examples,initial.examples)
  assert.equal(await fs.readFile(file,'utf8'),'1 2\n')
})

for(const partial of [false,true]) test('PD-35 генерация и потерянный ответ, частичная запись '+partial,async t=>{
  const {act,rows,answers,api,workspace,draft,root,write,read,remote}=await syncedTests(t)
  Object.assign(rows[1],{manual:false,scriptLine:'gen 2',description:'second'})
  let script='gen 2 > 2\r\n'
  api.generationScript=async()=>script
  api.saveTestData=async(i,answer,path)=>fs.writeFile(path,answer?answers[i-1]:Buffer.from(rows[i-1].inputBase64,'base64'))
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  const prior=await workspace.store.testBase(root)
  const xml=(await read('judging.xml')).replace('cmd="gen 2"','cmd="gen 7"')
  assert.match(xml,/extra="keep"/)
  await write('judging.xml',xml)
  await write('02','7 8\n')
  await write('02.a','15\n')
  await act('polygon')
  const call=api.call
  let writes=0
  api.call=async(method,args)=>{
    if(method!=='problem.saveScript') return call(method,args)
    writes++
    assert.deepEqual(args,{source:'gen 7 > 2\r\n',problemId:'5',testset:'tests'})
    script=args.source
    remote.modified=true
    rows[1].scriptLine='gen 7'
    rows[1].inputBase64=Buffer.from('7 8\n').toString('base64')
    if(!partial) answers[1]='15\n'
    throw Error('lost')
  }
  const plan=await act('compareTests')
  assert.deepEqual(plan.updates.map(u=>u.key),['script'])
  const push=()=>workspace.handle('updateTests',{draft,auth:{id:'5'},update:['script']})
  if(partial){
    await assert.rejects(push(),/подтвердить/)
    assert.deepEqual(await workspace.store.testBase(root),prior)
    await assert.rejects(push(),/сравн/i)
    answers[1]='15\n'
    await act('polygon')
    await act('compareTests')
    await act('pullTests',{})
  }else await push()
  assert.equal(writes,1)
  assert.equal(await read('02.a'),'15\n')
  assert.match(await read('judging.xml'),/extra="keep"/)
  await act('polygon')
  assert.deepEqual((await act('compareTests')).updates,[])
})

for(const kind of ['другая пара','та же пара','удаление']) test('PD-35 перезапуск, повторный импорт и Pull · '+kind,async t=>{
  const {act,write,read,workspace,root,api,remote,rows,answers,draft}=await syncedTests(t)
  const {openProject}=require('../dist/project')
  const base=await workspace.store.testBase(root)
  await write('02','моя правка')
  remote.modified=true
  if(kind==='удаление'){
    rows.pop()
    answers.pop()
  }else answers[kind==='другая пара'?0:1]='server'
  await act('polygon')
  const before=await act('compareTests')
  assert.equal(before.conflicts.length,kind==='другая пара'?0:1)
  const restarted=new Workspace({},()=>true)
  restarted.connect=workspace.connect
  api.packageInfo=async()=>assert.fail('подмена папки архивом')
  const run=(action,choices)=>restarted.handle(action,{auth:{id:'5'},draft,choices})
  await run('download')
  assert.equal(restarted.project.root,root)
  await run('polygon')
  const after=await run('compareTests')
  assert.deepEqual(after.conflicts,before.conflicts)
  if(after.conflicts.length){
    await assert.rejects(run('pullTests',{}),/вариант/)
    assert.equal(await read('02'),'моя правка')
    assert.deepEqual(await restarted.store.testBase(root),base)
    await run('compareTests')
  }
  draft.examples=(await run('pullTests',{'row:1':'local'})).restoredExamples
  assert.equal(await read('02'),'моя правка')
  if(kind==='другая пара') assert.equal(await read('01.a'),'server')
  assert.match(await read('judging.xml'),/extra="keep"/)
  restarted.project=await openProject(root)
  await run('download')
  await run('polygon')
  const last=await run('compareTests')
  assert.deepEqual(last.conflicts,[])
  assert.deepEqual(last.theirs,[])
  assert.ok(last.mine.length>0)
})

test('PD-35 сценарий не переписывает шаблоны, чужие команды или примеры',()=>{
  const {generationChange}=require('../dist/testGeneration')
  const row={id:'01',method:'generated',cmd:'gen 1'}
  const files=new Map([['01','in'],['01.a','out']])
  const plan=(source,cmd='gen 2',sample=false)=>generationChange(source,[row],[{...row,cmd,sample}],files)
  for(const s of ['gen 1 > $','gen 1 > 1\ngen 1 > 1','<#list>','gen 1 > 2','other > 1']) assert.equal(plan(s),undefined)
  for(const cmd of ['gen ; other','different 1','gen 1\ncmd','gen > 2']) assert.equal(plan('gen 1 > 1',cmd),undefined)
  assert.equal(plan('gen 1 > 1','gen 2',true),undefined)
  assert.equal(plan('gen 1 > 1').source,'gen 2 > 1')
})

test('PD-35 восстановление удалённой локально строки по выбору автора возвращает расширения из базы',async t=>{
  const {act,rows,read,workspace,draft}=await syncedTests(t)
  const {sheet}=await act('tests')
  sheet.rows.pop()
  await workspace.handle('saveTests',{draft,sheet})
  rows[1].description='new'
  await act('polygon')
  const preview=await act('compareTests')
  assert.equal(preview.conflicts[0].local,'удалено')
  await act('pullTests',{'row:1':'other'})
  assert.match(await read('judging.xml'),/extra="keep"[^>]*description="new"/)
  assert.equal(await read('02.a'),'5\n')
})

test('PD-35 возврат к чистой ревизии в последней строке не теряет подтверждённую базу',async t=>{
  const {act,send,api,remote,workspace,root,calls}=await changedSet(t)
  const call=api.call
  api.call=async(method,args)=>{
    const value=await call(method,args)
    if(method==='problem.saveTestGroup') remote.modified=false
    return value
  }
  await act('compareTests')
  assert.equal((await send(batch)).kind,'testSent')
  assert.deepEqual(calls.map(c=>c.method),['problem.saveTest','problem.saveTestGroup'])
  assert.equal((await workspace.store.testBase(root)).groups[1].feedbackPolicy,'none')
  await act('polygon')
  const after=await act('compareTests')
  assert.deepEqual([after.mine,after.theirs,after.updates],[[],[],[]])
})

test('PD-35 блокирует перенос единственного теста до потери группы в Polygon',async t=>{
  const {act,api,workspace,draft,read,write,groups,rows}=await syncedTests(t)
  groups[1].dependencies=[]
  groups[1].feedbackPolicy='NONE'
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  const xml=(await read('judging.xml')).replace('group="B" extra="keep"','group="A" extra="keep"')
  await write('judging.xml',xml)
  const {call}=api
  const writes=[]
  api.call=async(method,args)=>{
    if(method==='problem.setTestGroup'||method==='problem.saveTest') writes.push(method)
    return call(method,args)
  }
  for(const key of ['last:1','row:1']){
    await act('polygon')
    const plan=await act('compareTests')
    assert.deepEqual(plan.updates,[])
    assert.match(plan.notes.join(' '),/последн.*«B»/)
    await assert.rejects(workspace.handle('updateTests',{draft,auth:{id:'5'},update:[key]}),/доступные правки/)
  }
  assert.deepEqual(writes,[])
  assert.equal(rows[1].group,'B')
  assert.equal(await read('judging.xml'),xml)
})

for(const restored of [true,false]) test('PD-35 включение баллов, Polygon возвращает '+(restored?'прежние значения':'нули'),async t=>{
  const {act,rows,api,workspace,draft,read,write,remote}=await syncedTests(t)
  const {call}=api
  const requests=[]
  const xml=(await read('judging.xml')).replace('sample="true"','sample="true" points="0.0"').replace('extra="keep"','extra="keep" points="30.0"')
  await write('judging.xml',xml)
  api.call=async(method,args)=>{
    if(method!=='problem.enablePoints')return call(method,args)
    requests.push(args)
    rows[0].points=0
    rows[1].points=restored?30:0
    remote.modified=!restored
  }
  await act('polygon')
  await act('compareTests')
  await workspace.handle('updateTests',{draft,auth:{id:'5'},update:['mode:points']})
  await act('polygon')
  const after=await act('compareTests')
  assert.deepEqual(after.updates.map(u=>u.key),restored?[]:['row:1'])
  assert.deepEqual(after.theirs,[])
  assert.deepEqual(after.conflicts,[])
  assert.equal(await read('judging.xml'),xml)
  assert.deepEqual(requests,[{problemId:'5',enable:'true'}])
})

test('PD-35 Pull после сбоя включения не создаёт конфликт 30 и 30.0',async t=>{
  const {act,rows,read,write}=await syncedTests(t)
  const xml=(await read('judging.xml')).replace('extra="keep"','extra="keep" points="30.0"')
  await write('judging.xml',xml)
  rows[1].points=30
  await act('polygon')
  const plan=await act('compareTests')
  assert.deepEqual(plan.conflicts,[])
  assert.equal(plan.theirs.length,1)
  await act('pullTests',{})
  assert.equal(await read('judging.xml'),xml)
  await act('polygon')
  const after=await act('compareTests')
  assert.deepEqual([after.mine,after.theirs,after.updates],[[],[],[]])
})

test('PD-11 · Pull получает разметку и журнал, Push меняет только вывод примера',async t=>{
  const {act,rows,api,workspace,root,remote,read}=await syncedTests(t)
  Object.assign(rows[0],{inputForStatement:'\\multitest\n\\testcase\n11\n',outputForStatement:'4\n',interactionLogForStatement:'log\n',verifyInputOutputForStatements:false})
  await act('polygon')
  assert.match((await act('compareTests')).theirs.join(' '),/log/)
  await act('pullTests',{})
  assert.equal(workspace.project.data.examples[0].output,'4\n')
  assert.equal(await read('01.a'),'3\n')
  const draft={...workspace.project.data,examples:[{input:rows[0].inputForStatement,output:'new'}]}
  const run=action=>workspace.handle(action,{draft,auth:{id:'5'},update:['sample:0']})
  await run('save')
  await run('polygon')
  assert.match((await run('compareTests')).updates[0].detail,/new/)
  const call=api.call
  api.call=async(method,args)=>{
    if(method!=='problem.saveTest')return call(method,args)
    assert.deepEqual(args,{problemId:'5',testset:'tests',testIndex:'1',testOutputForStatements:'new'})
    rows[0].outputForStatement='new'
    remote.modified=true
  }
  await run('updateTests')
  await run('polygon')
  assert.deepEqual((await run('compareTests')).updates,[])
  assert.match(await read('judging.xml'),/log/)
})

for(const gaps of [true,false]) test('PD-11 · отмена и частичное удаление, пропуски в Polygon '+gaps,async t=>{
  const {workspace,api,remote,rows,answers,draft,act,write,read,root}=await syncedTests(t)
  for(const n of [3,4]){
    rows.push({...rows[1],index:n,inputBase64:Buffer.from('test'+n).toString('base64')})
    answers.push('ans'+n)
  }
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  const {sheet}=await workspace.handle('tests',{draft})
  sheet.rows.splice(1,2)
  await workspace.handle('saveTests',{draft,sheet})
  await act('polygon')
  const plan=await act('compareTests')
  assert.equal(plan.updates.length,2)
  assert.match(plan.updates[0].detail,/группа B/)
  if(gaps) api.saveTestData=async(index,answer,path)=>{
    const i=rows.findIndex(r=>r.index===index)
    assert.ok(i>=0)
    await fs.writeFile(path,answers[i],{flag:'wx'})
  }
  let ok=false,count=0
  t.mock.method(dialog,'showMessageBoxSync',(_,options)=>{
    assert.match(options.message,/Удалить/)
    assert.equal(options.defaultId,0)
    return Number(ok)
  })
  const push=p=>workspace.handle('updateTests',{draft,auth:{id:'5'},update:p.updates.map(c=>c.key)})
  const call=api.call
  api.call=async(method,args)=>{
    if(method!=='problem.deleteTest')return call(method,args)
    assert.equal(args.testIndices,count?(gaps?'3':'2'):'2,3')
    rows.splice(1,1)
    answers.splice(1,1)
    if(!gaps) rows.forEach((r,i)=>r.index=i+1)
    remote.modified=true
    if(!count++) throw Error('DELETE_FAILED')
  }
  await push(plan)
  assert.equal(count,0)
  ok=true
  const rest=await push(plan)
  assert.match(rest.notice,/1 из 2/)
  assert.equal(rest.updates.length,1)
  await push(rest)
  assert.equal(count,2)
  assert.equal(await read('02'),'test4')
  assert.equal((await workspace.store.testBase(root)).rows.length,2)
  await act('polygon')
  assert.deepEqual((await act('compareTests')).updates,[])
})

test('PD-11 · видимость в XML и условии, закрытый тест, отмена потери группы',async t=>{
  const {workspace,root,act,read,rows}=await syncedTests(t)
  const run=(action,args)=>workspace.handle(action,{auth:{id:'5'},draft:workspace.project.data,...args})
  const {sheet}=await run('tests')
  sheet.rows[0].sample=false
  sheet.rows[1].sample=true
  sheet.rows[1].display={log:'dialog\r\n',verify:false}
  await run('saveTests',{sheet})
  const reopened=await require('../dist/project').openProject(root)
  assert.deepEqual(reopened.data.examples,[{input:'2 3\n',output:'5\n',interactionLog:'dialog\r\n'}])
  await run('polygon')
  const plan=await run('compareTests')
  assert.deepEqual(plan.updates.map(c=>c.key),['sample:0','sample:1'])
  assert.match(plan.updates[1].detail,/dialog/)
  const state=await run('tests')
  state.sheet.rows.shift()
  await run('saveTests',{sheet:state.sheet})
  await run('polygon')
  const blocked=await run('compareTests')
  assert.match(blocked.notes.join(' '),/группа A.*B/)
  assert.equal(blocked.updates.length,0)
  assert.equal(rows[0].useInStatements,true)
  assert.equal(await read('01.a'),'5\n')
})

test('PD-11 · неверная разметка блокирует весь выбор до записи',async t=>{
  const {workspace,actions,draft}=await syncedTests(t)
  const run=(action,args)=>workspace.handle(action,{auth:{id:'5'},draft:workspace.project.data,...args})
  for(const input of ['\\Testcase','\\multitest\nheader','\\multitest\n\\testcase\n','\\multitest\n\\testcase\n1\n\\testcase\n2']){
    await run('save',{draft:{...draft,examples:[{input,output:'\\multitest\n\\testcase\n3'}]}})
    await run('polygon')
    await run('compareTests')
    await assert.rejects(run('updateTests',{update:['sample:0']}),/блок/)
  }
  assert.ok(!actions.includes('problem.saveTest'))
})

test('PD-11 · при импорте с сайта исходная разметка совпадает с XML, журнал обновляется в обеих копиях',async t=>{
  const {workspace,api,remote,download,root,file}=await setup(t)
  const xml=(await fs.readFile('../docs/examples/judging.xml','utf8'))
  await makeArchive(file,'<problem revision="7">'+xml+'</problem>',{'tests/01.a':'3\n','tests/02':'2 3\n','tests/02.a':'5\n'})
  Object.assign(remote,{owner:'me',access:'OWNER',name:'sum'})
  api.summary=async()=>({...remote,accessType:remote.access,workingCopyRevision:remote.working})
  api.call=async method=>{
    assert.equal(method,'problem.tests')
    return [{index:1,useInStatements:true,inputForStatement:'\\multitest\n\\testcase\n1 2\n',interactionLogForStatement:'before'},
      {index:2,useInStatements:false,inputForStatement:'hidden'}]
  }
  const {data:draft}=await download()
  const {warnings}=await workspace.handle('checkTests',{draft})
  assert.deepEqual(warnings,[])
  assert.equal(draft.examples[0].interactionLog,'before')
  assert.doesNotMatch(JSON.stringify(draft.examples),/hidden/)
  const {sheet}=await workspace.handle('tests',{draft})
  sheet.rows[0].display.log='after'
  await workspace.handle('saveTests',{draft,sheet})
  const saved=JSON.parse(await fs.readFile(join(root,'problem.json'),'utf8'))
  assert.equal(saved.examples[0].interactionLog,'after')
  assert.match(await fs.readFile(join(root,'tests','judging.xml'),'utf8'),/after/)
})

test('PD-11 · при открытии теста нельзя показать другой вход из Polygon',async t=>{
  const {workspace,write}=await syncedTests(t)
  const run=(action,args)=>workspace.handle(action,{auth:{id:'5'},draft:workspace.project.data,...args})
  await write('02','safe')
  const {sheet}=await run('tests')
  sheet.rows[1].sample=true
  await run('saveTests',{sheet})
  await run('polygon')
  const diff=await run('compareTests')
  assert.deepEqual(diff.updates,[])
  assert.match(diff.notes.join(' '),/показ.*02/i)
})

test('PD-11 · изменение открытого теста без переопределений обновляет видимую пару',async t=>{
  const {act,rows,answers,workspace}=await syncedTests(t)
  rows[0].inputBase64=Buffer.from('10 20\n').toString('base64')
  answers[0]='30\n'
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  assert.deepEqual(workspace.project.data.examples,[{input:'10 20\n',output:'30\n'}])
  const run=action=>workspace.handle(action,{draft:workspace.project.data,auth:{id:'5'}})
  await run('polygon')
  assert.deepEqual((await run('compareTests')).updates,[])
})

test('PD-11 · отмена удаления при Pull оставляет пример и вход',async t=>{
  const {act,rows,answers,workspace,read}=await syncedTests(t)
  rows.shift()
  answers.shift()
  rows[0].index=1
  await act('polygon')
  await act('compareTests')
  t.mock.method(dialog,'showMessageBoxSync',(_,options)=>{
    assert.match(options.message,/Удалить тесты из папки/)
    return 0
  })
  await assert.rejects(act('pullTests',{}),/отменено/)
  assert.equal(await read('01'),'1 2\n')
  assert.equal(workspace.project.data.examples[0].input,'1 2\n')
})

test('PD-11 · при скрытии не возвращается устаревший вывод из XML, расширения не меняются',async t=>{
  const {workspace,act,read,write,rows}=await syncedTests(t)
  rows[0].outputForStatement='old'
  await act('polygon')
  await act('compareTests')
  await act('pullTests',{})
  await write('judging.xml',(await read('judging.xml')).replace('polydesk-display="{','polydesk-display="{&quot;future&quot;:9007199254740993,'))
  const run=(action,args)=>workspace.handle(action,{draft:workspace.project.data,...args})
  await run('save',{draft:{...workspace.project.data,examples:[{input:'1 2\n',output:'new'}]}})
  const {sheet}=await run('tests')
  sheet.rows[0].sample=false
  await run('saveTests',{sheet})
  assert.deepEqual(workspace.project.data.examples,[])
  assert.match(await read('judging.xml'),/9007199254740993/)
  const again=await run('tests')
  again.sheet.rows[0].sample=true
  await run('saveTests',{sheet:again.sheet})
  assert.equal(workspace.project.data.examples[0].output,'new')
})

async function selective(t){
  const f=await workingCopy(t)
  const {workspace,api,remote}=f
  const auth={id:'5',key:'fake',secret:'fake'}
  api.packageInfo=()=>assert.fail('изменённая рабочая копия обратилась к пакетам')
  api.metadata=async()=>({...structuredClone(remote),book:undefined,data:{...remote.data,title:remote.name,legend:'',input:'',output:'',notes:''}})
  const get=(statement,tests,w=workspace)=>w.handle('download',{auth,parts:{statement,tests},draft:w.project?.data})
  return {...f,get,auth}
}

test('выборочный импорт условия и доимпорт тестов после перезапуска сохраняют местные правки и примеры',async t=>{
  const {api,workspace,get,root,auth,remote}=await selective(t)
  const call=api.call
  api.call=()=>assert.fail('запрос тестов при импорте условия')
  remote.book.translations.english={title:'Task',legend:'Text',input:'',output:'',notes:''}
  const first=await get(true,false)
  assert.equal(first.data.book.translations.english.legend,'Text')
  assert.deepEqual(first.data.examples,[])
  assert.equal((await workspace.status()).tests,undefined)
  const request={draft:first.data,auth}
  const comparison=await workspace.handle('polygon',request)
  assert.equal(comparison.actions.compareTests,false)
  assert.equal(comparison.actions.addTest,false)
  await assert.rejects(workspace.handle('reviewTest',request),/не импортирован/)
  await workspace.handle('save',{draft:{...first.data,legend:'Моё'}})
  const w=new Workspace({},()=>true)
  w.connect=workspace.connect
  await w.handle('task',{version:(await w.library.list()).tasks[0].token})
  assert.deepEqual((await w.status()).parts,{statement:true,tests:false})
  api.call=call
  api.read=()=>assert.fail('повторное чтение условия')
  const result=await get(true,true,w)
  assert.equal(w.project.root,root)
  assert.equal(result.data.legend,'Моё')
  assert.equal(result.data.examples[0].interactionLog,'log')
  assert.equal((await w.status()).statement,true)
  assert.equal((await w.status()).tests.count,0)
  assert.equal(await fs.readFile(join(root,'tests/generation.txt'),'utf8'),'gen 7 > 3')
  assert.equal((await get(false,true,w)).kind,'existing')
})

test('выборочный импорт тестов исключает условие из сравнения и сохраняет IDE, лимиты и примеры при дополнении',async t=>{
  const {workspace,get,api,root,auth}=await selective(t)
  const read=api.read
  api.read=()=>assert.fail('запрос текстов без условия')
  const {data}=await get(false,true)
  assert.equal(data.title,'sum')
  assert.equal(data.legend,'')
  assert.equal(data.examples[0].output,'three')
  const request={draft:data,auth}
  const c=await workspace.handle('polygon',request)
  assert.equal(c.sync.push||c.sync.pull,false)
  assert.deepEqual(c.origins,{mine:[],theirs:[]})
  assert.equal(c.actions.compareTests,true)
  await assert.rejects(workspace.handle('reviewPush',request),/не импортирован/)
  assert.deepEqual((await workspace.handle('compareTests',request)).mine,[])
  await workspace.handle('save',{draft:{...data,title:'Моя',timeLimitMs:3000}})
  await fs.writeFile(join(root,'tests/02'),'IDE')
  api.read=read
  api.call=()=>assert.fail('повторная загрузка тестов')
  const next=await get(true,false)
  assert.equal(next.data.title,'Моя')
  assert.equal(next.data.timeLimitMs,3000)
  assert.equal(next.data.legend,'Текст')
  assert.deepEqual(next.data.examples,data.examples)
  assert.equal(await fs.readFile(join(root,'tests/02'),'utf8'),'IDE')
  assert.ok((await workspace.status()).tests.count)
})

test('выборочный импорт отличает пустой набор от пропущенного, даже после повтора',async t=>{
  const {workspace,get,rows,api}=await selective(t)
  rows.length=0
  await get(false,true)
  assert.equal((await workspace.status()).tests.count,0)
  api.call=()=>assert.fail('повтор пустого набора')
  assert.equal((await get(false,true)).kind,'existing')
  assert.equal((await get(true,true)).data.title,'Пример')
  assert.equal((await workspace.status()).statement,false)
})

test('выборочный импорт проверяет ревизию, отмену, сеть и конфликт с IDE до публикации',async t=>{
  const {workspace,get,remote,api,root}=await selective(t)
  await get(true,false)
  remote.revision=remote.working=1
  await assert.rejects(get(false,true),/ревизи.*сравн/i)
  remote.revision=remote.working=0
  const save=api.saveTestData
  api.saveTestData=async(...args)=>{await save(...args);workspace.cancelImport()}
  await assert.rejects(get(false,true),/отмен/)
  api.saveTestData=async(...args)=>{await save(...args);if(args[0]===3)throw Error('Сеть')}
  await assert.rejects(get(false,true),/Сеть/)
  await assert.rejects(fs.stat(join(root,'tests')),{code:'ENOENT'})
  assert.equal((await workspace.status()).parts.tests,false)
  api.saveTestData=save
  await fs.mkdir(join(root,'tests'))
  await fs.writeFile(join(root,'tests/01'),'из IDE')
  await assert.rejects(get(false,true),/локальн/)
  assert.equal(await fs.readFile(join(root,'tests/01'),'utf8'),'из IDE')
})

test('выборочный импорт не заменяет текст из IDE и локальные примеры',async t=>{
  const {workspace,get,root}=await selective(t)
  const {data}=await get(false,false)
  await workspace.handle('save',{draft:{...data,examples:[{input:'a',output:'b'}],legend:'из IDE'}})
  await assert.rejects(get(false,true),/пример/i)
  await assert.rejects(get(true,false),/услови/i)
  assert.equal(await fs.readFile(join(root,'statement/ru/legend.tex'),'utf8'),'из IDE')
})

test('выборочный импорт откатывает файлы при отказе записи привязки и допускает повтор',async t=>{
  const {workspace,get,root,folder}=await selective(t)
  const bind=workspace.store.bind.bind(workspace.store)
  workspace.store.bind=async()=>{throw Error('Сбой профиля')}
  await assert.rejects(get(false,true),/Сбой профиля/)
  assert.deepEqual(await fs.readdir(folder),[])
  workspace.store.bind=bind
  await get(true,false)
  const meta=await fs.readFile(join(root,'problem.json'))
  workspace.store.bind=async()=>{throw Error('Сбой профиля')}
  await assert.rejects(get(false,true),/Сбой профиля/)
  assert.deepEqual(await fs.readFile(join(root,'problem.json')),meta)
  await assert.rejects(fs.stat(join(root,'tests')),{code:'ENOENT'})
  assert.equal((await workspace.status()).parts.tests,false)
  workspace.store.bind=bind
  await get(false,true)
  assert.equal((await workspace.status()).tests.count,0)
})

test('выборочный импорт получает только нужные картинки, не затирает чужой ресурс и сверяет изменённую ревизию через Pull',async t=>{
  const {workspace,get,api,remote,root,auth}=await selective(t)
  remote.data.legend='\\includegraphics{graph.png}'
  const png=Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex')
  api.imageNames=()=>assert.fail('список лишних ресурсов')
  api.image=async name=>{assert.equal(name,'graph.png');return png}
  const {data}=await get(false,true)
  remote.revision=remote.working=1
  await assert.rejects(get(true,false),/ревизи/)
  const req={auth,draft:data}
  await workspace.handle('polygon',req)
  assert.ok((await workspace.handle('compareTests',req)).canPull)
  await workspace.handle('pullTests',req)
  const fresh=await workspace.handle('polygon',req)
  assert.equal(fresh.sync.baseRevision,1)
  assert.equal(fresh.actions.addTest,true)
  await assert.rejects(workspace.handle('reviewTest',req),/последовательные номера/)
  const dir=join(root,'statement/resources')
  await fs.mkdir(dir)
  await fs.writeFile(join(dir,'graph.png'),'из IDE')
  await assert.rejects(get(true,false),/изображени|PNG/i)
  assert.equal(await fs.readFile(join(dir,'graph.png'),'utf8'),'из IDE')
  await fs.unlink(join(dir,'graph.png'))
  await get(true,false)
  assert.deepEqual(await fs.readFile(join(dir,'graph.png')),png)
  assert.equal((await workspace.status()).testsRevision,1)
  assert.equal((await workspace.status()).statementRevision,1)
})

test('выборочный импорт без ZIP в прежнюю папку с одним условием',async t=>{
  const {workspace,remote,root,get}=await selective(t)
  await createProject(root,remote.data)
  await workspace.store.bind(root,'key/5',remote.data,0)
  await workspace.library.track(root,'Пример','5')
  const result=await get(false,true)
  assert.equal(result.data.legend,'Текст')
  assert.equal(result.data.examples[0].output,'three')
})

test('доимпорт оставляет расширения метаданных IDE в layout и printSections без округления',async t=>{
  const {workspace,get,root,remote}=await selective(t)
  remote.printSections={inputFile:'stdin',outputFile:'stdout',scoring:'',interaction:''}
  await get(true,false)
  const file=join(root,'problem.json')
  const meta=JSON.parse(await fs.readFile(file))
  meta.layout.teacher='keep'
  meta.printSections.extension='large'
  await fs.writeFile(file,JSON.stringify(meta).replace('"large"','9007199254740993'))
  await workspace.handle('refresh',{})
  await get(false,true)
  const text=await fs.readFile(file,'utf8')
  assert.equal(JSON.parse(text).layout.teacher,'keep')
  assert.match(text,/9007199254740993/)
})

test('повтор доимпорта в прежнюю папку после сбоя привязки не видит ложного снимка тестов',async t=>{
  const {workspace,get,root,remote}=await selective(t)
  await createProject(root,remote.data)
  await workspace.store.bind(root,'key/5',remote.data,0)
  await workspace.library.track(root,'Пример','5')
  const bind=workspace.store.bind.bind(workspace.store)
  workspace.store.bind=async()=>{throw Error('Сбой профиля')}
  await assert.rejects(get(false,true),/Сбой профиля/)
  assert.equal(await workspace.store.testBase(root),undefined)
  workspace.store.bind=bind
  await get(false,true)
  assert.equal((await workspace.status()).tests.count,0)
})
