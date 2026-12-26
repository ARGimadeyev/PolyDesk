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

test('сверка набора после перезапуска отличает правки IDE от обновления базы условия',async t=>{
  const {workspace,download,root,file}=await setup(t)
  const xml=await fs.readFile('docs/examples/judging.xml','utf8')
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
  await fs.copyFile('docs/examples/judging.xml',join(dir,'judging.xml'))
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
  const {openProject}=require('../dist/project')
  const {exportArchive,readArchive}=require('../dist/archive')
  const xml='<problem revision="7" short-name="sum" custom="keep"><names><name language="russian" value="Сумма"/></names>'+
    '<judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit><tests><test method="manual"/></tests></testset></judging>'+
    '<assets><checker type="testlib"><source path="files/check.cpp"/></checker><solutions><solution tag="main"><source path="solutions/main.cpp" type="cpp.g++17"/></solution></solutions></assets></problem>'
  const bytes=Buffer.from([0,255,1,6,9,13,10])
  const inputs={'solutions/main.cpp':'// old','files/check.cpp':'// check\r\n','files/gen.cpp':'// gen',
    'files/statements.ftl':'% custom\r\n\\begin{document}','files/data/binary.dat':bytes,'tests/sub/02.in':bytes,
    'statements/russian/problem-properties.json':JSON.stringify({custom:{part:2}})}
  await makeArchive(file,xml,inputs)
  const before=await fs.readFile(file)
  await download()
  const directory=join(root,'polygon')
  const index=JSON.parse(await fs.readFile(join(directory,'files.json')))
  const target=(dir,path)=>join(dir,'polygon','materials',index.files.find(x=>x.path===path).file)
  inputs['solutions/main.cpp']='// changed in IDE\r\n'
  await fs.writeFile(target(root,'solutions/main.cpp'),inputs['solutions/main.cpp'])
  await fs.writeFile(join(directory,'materials','private.txt'),'unlisted')
  await fs.writeFile(join(root,'tests/01'),'updated')
  const original=await openProject(root)
  const copy=await createProject(join(folder,'copy'),{...original.data,timeLimitMs:3000},original)
  const dest=join(folder,'result.zip')
  await exportArchive(copy,dest)
  const next=await readArchive(dest)
  assert.equal(next.revision,null)
  assert.equal(next.data.timeLimitMs,3000)
  const restored=await createProject(join(folder,'restored'),next.data,undefined,next.tests)
  const second=JSON.parse(await fs.readFile(join(restored.root,'polygon/files.json')))
  assert.deepEqual(second.properties.russian.custom,{part:2})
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
  const file=join(root,'polygon/materials/000001-main.cpp')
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
  const source=join(root,'polygon/materials/000001-main.cpp')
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

async function syncedTests(t,duplicate=false){
  const f=await setup(t)
  const {workspace,api,remote,download,root,file}=f
  const identical=duplicate==='identical'
  const xml=(await fs.readFile('docs/examples/judging.xml','utf8')).replace('method="manual" group="B"',
    identical?'method="manual" group="A" sample="true" extra="keep"':'method="manual" group="B" extra="keep"')
  const answers=['3\n',identical?'3\n':'5\n']
  await makeArchive(file,'<problem revision="7">'+xml+'</problem>',{'tests/01.a':answers[0],'tests/02':duplicate?'1 2\n':'2 3\n','tests/02.a':answers[1]})
  Object.assign(remote,{owner:'me',access:'OWNER',name:'sum'})
  const {data:draft}=await download()
  const rows=['1 2\n',duplicate?'1 2\n':'2 3\n'].map((input,i)=>({index:i+1,manual:true,inputBase64:Buffer.from(input).toString('base64'),
    group:i&&!identical?'B':'A',useInStatements:i===0||identical}))
  const groups=['A','B'].map((name,i)=>({name,pointsPolicy:'EACH_TEST',feedbackPolicy:'COMPLETE',dependencies:i?['A']:[]}))
  const actions=[]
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
  const {act,answers,workspace,root,read,write}=await syncedTests(t)
  const base=await workspace.store.testBase(root)
  await write('02.a','IDE')
  answers[0]='new'
  await act('polygon')
  await act('compareTests')
  t.mock.method(workspace.store,'bindTests',async()=>{throw Error('ENOSPC')},{times:1})
  await assert.rejects(act('pullTests',{}),/сохранён.*общая версия не обновлена/)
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

async function changedSet(t){
  const f=await syncedTests(t)
  const {act,api,remote,workspace,rows,answers,groups,write,read}=f
  const calls=[]
  const original=api.call
  api.call=async(method,args)=>{
    if(!method.startsWith('problem.save')) return original(method,args)
    calls.push({method,args})
    remote.modified=true
    if(method==='problem.saveTest'){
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
