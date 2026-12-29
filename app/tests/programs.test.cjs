const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {makeArchive}=require('./archive.cjs')
const {readArchive,exportArchive}=require('../dist/archive')
const {createProject,openProject}=require('../dist/project')
const {readPrograms,planAddProgram,applyProgramPlan,previewProgram}=require('../dist/programs')

async function folder(t){
  const root=await fs.mkdtemp(join(tmpdir(),'PolyDesk programs '))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  return root
}
async function unpack(dir,zip,name){
  const {data,tests}=await readArchive(zip)
  return (await createProject(join(dir,name),data,undefined,tests)).root
}
async function fixture(t,xml,extra={},tests='<test method="manual"/>'){
  const dir=await folder(t),zip=join(dir,'in.zip')
  await makeArchive(zip,'<problem><judging><testset name="tests"><time-limit>2000</time-limit>'+
    '<memory-limit>134217728</memory-limit><tests>'+tests+'</tests></testset></judging>'+xml+'</problem>',extra)
  return {dir,root:await unpack(dir,zip,'original')}
}
const source=path=>'<source path="'+path+'" type="cpp.g++17"/>'
const executable=path=>'<executable>'+source(path)+'</executable>'
const generated=cmd=>'<test method="generated" cmd="'+cmd+'"/>'
const disk=(root,item)=>join(root,'polygon/materials',item.file)

test('ZIP → IDE → копия → ZIP: назначения, зависимости и одноимённые файлы по полному пути',async t=>{
  const xml='<files><resources><file path="files/testlib.h" type="cpp.h"/>'+
    '<file path="files/dat" for-type="cpp.*" location="input/map"><stages><stage name="run"/></stages>'+
    '<assets><asset name="solution"/></assets></file></resources><executables>'+
    executable('files/main.cpp')+'<executable>'+source('files/maker.cpp')+'<binary path="files/gen.exe"/></executable>'+
    executable('files/unused.cpp')+'</executables></files>'+
    '<assets><checker type="testlib"><source path="files/main.cpp"/></checker>'+
    '<validators><validator>'+source('files/a')+'</validator><validator>'+source('files/b')+'</validator></validators>'+
    '<interactor>'+source('files/i')+'</interactor><solutions><solution tag="main">'+source('solutions/main.cpp')+
    '</solution><solution tag="wrong-answer">'+source('solutions/slow.cpp')+'</solution></solutions></assets>'+
    '<extension><checker>'+source('solutions/slow.cpp')+'</checker></extension>'
  const bytes=Buffer.from([255,0,13,10,128])
  const inputs={'files/main.cpp':'checker\r\n','solutions/main.cpp':'solution','solutions/slow.cpp':'slow',
    'files/testlib.h':'header','files/dat':bytes,'files/a':'a','files/b':'b','files/i':'i','files/gen.exe':bytes,
    'files/maker.cpp':'gen','files/unused.cpp':'unused','other/gen.cpp':'unused'}
  const {dir,root}=await fixture(t,xml,inputs,generated('gen 42'))
  const first=await readPrograms(root)
  assert.deepEqual(first.diagnostics,[])
  assert.deepEqual(first.programs.map(p=>[p.role,p.path,p.type,p.tag].join(' ')).sort(),[
    'checker files/main.cpp cpp.g++17 ','executable files/unused.cpp cpp.g++17 ','generator files/maker.cpp cpp.g++17 ',
    'interactor files/i cpp.g++17 ','solution solutions/main.cpp cpp.g++17 main','solution solutions/slow.cpp cpp.g++17 wrong-answer',
    'validator files/a cpp.g++17 ','validator files/b cpp.g++17 '])
  assert.deepEqual(first.commands,[{testset:'tests',index:1,cmd:'gen 42',path:'files/maker.cpp'}])
  const [header,data]=first.resources
  assert.equal(header.path,'files/testlib.h')
  assert.equal(header.type,'cpp.h')
  assert.equal(data.location,'input/map')
  assert.equal(data.forType,'cpp.*')
  assert.deepEqual(data.stages,['run'])
  assert.deepEqual(data.assets,['solution'])
  assert.deepEqual(await fs.readFile(disk(root,data)),bytes)
  const main=first.programs.find(p=>p.tag==='main')
  assert.equal(main.file,'solutions/main.cpp')
  assert.equal(await fs.readFile(disk(root,main),'utf8'),'solution')
  inputs[main.path]='changed\r\n'
  await fs.writeFile(disk(root,main),inputs[main.path])
  const judging=join(root,'tests/judging.xml')
  await fs.writeFile(judging,(await fs.readFile(judging,'utf8')).replace('gen 42','maker 17'))
  const original=await openProject(root)
  const copy=await createProject(join(dir,'copy'),original.data,original)
  const next=await readPrograms(copy.root)
  assert.deepEqual(next.programs,first.programs)
  assert.deepEqual(next.commands,[{testset:'tests',index:1,cmd:'maker 17',path:'files/maker.cpp'}])
  const out=join(dir,'out.zip')
  await exportArchive(copy,out)
  const restored=await unpack(dir,out,'restored')
  const last=await readPrograms(restored)
  assert.deepEqual(last.diagnostics,[])
  assert.deepEqual(last.commands,next.commands)
  assert.deepEqual(last.files.map(f=>f.path).sort(),Object.keys(inputs).sort())
  for(const f of last.files) assert.deepEqual(await fs.readFile(disk(restored,f)),Buffer.from(inputs[f.path]))
  for(const p of [...last.programs,...last.resources])
    assert.equal(p.file,last.files.find(f=>f.path===p.path).file)
})

test('опасные и неполные ссылки XML не разрешаются по имени, команда без однозначного генератора сохраняется',async t=>{
  const {root}=await fixture(t,'<files><executables>'+executable('a/gen.cpp')+executable('b/gen.py')+
    '</executables><resources><file path="../secret"/><file path="files/data" location="/tmp/map"/></resources></files>'+
    '<assets><checker>'+source('main.cpp')+'</checker><interactor/><validators><validator>'+source('C:\\bad')+
    '</validator></validators><solutions><solution tag="main">'+source('solutions/main.cpp')+'</solution></solutions></assets>',
    {'a/gen.cpp':'a','b/gen.py':'b','files/data':'x','solutions/main.cpp':'main'},
    generated('gen 1')+generated('absent 42')+generated('../gen 5')+generated('a/gen 4')+'<test method="manual" cmd="ignored"/>')
  const {programs,resources,diagnostics,commands}=await readPrograms(root)
  assert.deepEqual(programs.filter(p=>p.role!=='executable').map(p=>p.path).sort(),['a/gen.cpp','solutions/main.cpp'])
  assert.deepEqual(resources,[])
  assert.deepEqual(commands.map(c=>c.path),[undefined,undefined,undefined,'a/gen.cpp'])
  for(const [name,reason] of [['main.cpp',/files.json/],['interactor',/source/],['../secret',/опасн/i],['C:\\bad',/опасн/i],
    ['/tmp/map',/опасн/i],['gen 1',/неоднознач/i],['absent 42',/не найден/i],['../gen 5',/опасн/i]])
    assert.ok(diagnostics.some(d=>d.includes(name)&&reason.test(d)),name+' '+diagnostics.join('\n'))
})

test('повреждённый индекс и потерянный материал дают путь и причину до выдачи каталога',async t=>{
  const {root,dir}=await fixture(t,'<assets><checker>'+source('files/check.cpp')+'</checker></assets>',{'files/check.cpp':'check'})
  const json=join(root,'polygon/files.json')
  const index=JSON.parse(await fs.readFile(json))
  const item=index.files[0]
  for(const [change,reason] of [[{file:'000099-copy.cpp'},/неоднознач.*files\/check.cpp/i],
    [{path:'files/other.cpp'},/неоднознач.*check.cpp/i],[{path:'../lost'},/опасн.*\.\.\/lost/i],
    [{file:'../lost'},/\.\.\/lost/]]){
    await fs.writeFile(json,JSON.stringify({...index,files:[item,{...item,...change}]}))
    await assert.rejects(readPrograms(root),reason)
  }
  await fs.writeFile(json,JSON.stringify(index))
  await fs.unlink(disk(root,item))
  await assert.rejects(readPrograms(root),/files\/check.cpp.*check.cpp/)
  await fs.symlink(join(dir,'in.zip'),disk(root,item))
  await assert.rejects(readPrograms(root),/обычный файл.*check.cpp/)
})

test('чтение папки без материалов и проверка ссылок на judging.xml обходятся без записи',async t=>{
  const root=await folder(t)
  assert.deepEqual(await readPrograms(root),{programs:[],resources:[],files:[],commands:[],diagnostics:[]})
  assert.deepEqual(await fs.readdir(root),[])
  const project=await fixture(t,'<files/>')
  const judging=join(project.root,'tests/judging.xml')
  await fs.unlink(judging)
  await fs.symlink(join(project.dir,'in.zip'),judging)
  await assert.rejects(readPrograms(project.root),/обычный файл.*judging.xml/)
})

test('оборванная ссылка не делает второе совпадение уникальным, конфликт типов не разрешается порядком XML',async t=>{
  const {root}=await fixture(t,'<files><executables>'+executable('lost/gen.cpp')+executable('files/gen.cpp')+
    executable('files/check')+'<executable><source path="files/check" type="python.3"/></executable>'+
    '</executables></files><assets><checker><source path="files/check"/></checker>'+
    '<interactor>'+source('files/a')+source('files/b')+'</interactor></assets>',
    {'files/gen.cpp':'gen','files/check':'check','files/a':'a','files/b':'b'},generated('gen 1'))
  const {programs,commands,diagnostics}=await readPrograms(root)
  assert.equal(commands[0].path,undefined)
  assert.ok(diagnostics.some(d=>d.includes('gen 1')&&d.includes('неоднознач')))
  assert.ok(diagnostics.some(d=>d.includes('files/check')&&d.includes('тип')))
  assert.ok(diagnostics.some(d=>d.includes('files/a')&&d.includes('files/b')))
  assert.equal(programs.some(p=>p.role==='interactor'||p.role==='generator'),false)
  assert.equal(programs.find(p=>p.role==='checker').type,undefined)
})

test('каталог не исполняет команды и файлы, не меняет байты или время записи в папке',async t=>{
  const {root,dir}=await fixture(t,'<files><executables>'+executable('files/gen.js')+'</executables></files>',
    {'files/gen.js':'throw Error("do not run")'},generated('gen 1'))
  const marker=join(dir,'marker')
  const judging=join(root,'tests/judging.xml')
  await fs.writeFile(judging,(await fs.readFile(judging,'utf8')).replace('gen 1','touch '+marker))
  const snapshot=async()=>Promise.all((await fs.readdir(root,{recursive:true})).sort().map(async name=>{
    const file=join(root,name),stat=await fs.stat(file)
    return [name,stat.mtimeMs,stat.isFile()?await fs.readFile(file):null]
  }))
  const before=await snapshot()
  const catalog=await readPrograms(root)
  assert.equal(catalog.commands[0].path,undefined)
  assert.equal(catalog.commands[0].cmd,'touch '+marker)
  await assert.rejects(fs.stat(marker),{code:'ENOENT'})
  assert.deepEqual(await snapshot(),before)
})

test('недоступная программа отличается от неоднозначной, проверяются и служебные пути назначения',async t=>{
  const {root}=await fixture(t,'<files><executables>'+executable('lost/maker.cpp')+'</executables></files>'+
    '<assets><checker>'+source('files/check')+'<binary path="/bin/check"/><copy path="lost/copy"/></checker></assets>',
    {'files/check':'test'},generated('maker 10'))
  const {diagnostics,commands,programs}=await readPrograms(root)
  assert.equal(commands[0].path,undefined)
  assert.ok(diagnostics.some(d=>d.includes('maker 10')&&d.includes('lost/maker.cpp')&&!d.includes('неоднознач')))
  assert.ok(diagnostics.some(d=>d.includes('/bin/check')&&d.includes('опасный')))
  assert.ok(diagnostics.some(d=>d.includes('lost/copy')&&d.includes('files.json')))
  assert.equal(programs[0].path,'files/check')
})

test('опасное объявление блокирует короткое имя, но не полный путь другого генератора',async t=>{
  const {root}=await fixture(t,'<files><executables>'+executable('../gen.cpp')+executable('files/gen.cpp')+
    '</executables></files>',{'files/gen.cpp':'gen'},generated('gen 1')+generated('files/gen.cpp 1'))
  const {commands,diagnostics}=await readPrograms(root)
  assert.deepEqual(commands.map(c=>c.path),[undefined,'files/gen.cpp'])
  assert.ok(diagnostics.some(d=>d.includes('gen 1')&&d.includes('неоднознач')))
})

test('отсутствие path в индексе указывает на конкретный физический файл',async t=>{
  const {root}=await fixture(t,'',{'files/main.cpp':'main'})
  await fs.writeFile(join(root,'polygon/files.json'),JSON.stringify({
    files:[{file:'000001-main.cpp'}],images:[],properties:{}
  }))
  await assert.rejects(readPrograms(root),/path.*000001-main.cpp/)
})

for(const name of ['tests/judging.xml','polygon/problem.xml','polygon/files.json']){
  test('подмена '+name+' ссылкой после проверки не позволяет читать посторонний файл',async t=>{
    const {dir,root}=await fixture(t,'<files/>')
    const file=join(root,name),outside=join(dir,'outside')
    await fs.copyFile(file,outside)
    let replaced=false
    for(const method of ['open','readFile']){
      const original=fs[method]
      t.mock.method(fs,method,async(path,...args)=>{
        if(path===file&&!replaced){
          replaced=true
          await fs.unlink(file)
          await fs.symlink(outside,file)
        }
        return original(path,...args)
      })
    }
    await assert.rejects(readPrograms(root),/ELOOP|изменил|ссылк/i)
    assert.equal(replaced,true)
  })
}

test('коллизии ZIP возвращаются списком, отмена и выбор имени не меняют пути',async t=>{
  const dir=await folder(t),zip=join(dir,'in.zip')
  await makeArchive(zip,undefined,{'a/main.cpp':'a','a/MAIN.cpp':'b','a/Main.cpp':'c'})
  await assert.rejects(readArchive(zip),e=>e.conflicts.length===2&&e.message.includes('a/MAIN.cpp'))
  await assert.rejects(readArchive(zip,async()=>undefined),/отмен/i)
  const {tests,data}=await readArchive(zip,async({path})=>path==='a/MAIN.cpp'?'b.cpp':'c.cpp')
  const {root}=await createProject(join(dir,'task'),data,undefined,tests)
  assert.deepEqual((await fs.readdir(join(root,'polygon/materials/a'))).sort(),['b.cpp','c.cpp','main.cpp'])
})

const solution={path:'solutions/main.cpp',purpose:'solution',type:'cpp.g++17',tag:'main'}
async function local(t){
  const dir=await folder(t),root=join(dir,'local'),src=join(dir,'main.cpp')
  await fs.mkdir(root)
  await fs.writeFile(src,'исходник\r\n')
  return {dir,root,src,materials:join(root,'polygon/materials')}
}
test('план не пишет, первое добавление, отмена, сравнение и явная замена',async t=>{
  const {root,src,materials}=await local(t)
  const plan=await planAddProgram(root,src,solution)
  assert.deepEqual(plan.conflicts,[])
  assert.deepEqual(await fs.readdir(root),[])
  await applyProgramPlan(plan)
  assert.deepEqual(await fs.readdir(join(materials,'solutions')),['main.cpp'])
  assert.equal((await readPrograms(root)).programs[0].tag,'main')
  await assert.rejects(applyProgramPlan(plan),/изменил/i)
  await fs.writeFile(src,'new')
  const replace=await planAddProgram(root,src,solution)
  assert.equal(replace.before.text,'исходник\r\n')
  assert.equal(replace.after.text,'new')
  await assert.rejects(applyProgramPlan(replace),/подтверд/i)
  await fs.writeFile(join(materials,'solutions/main.cpp'),'IDE')
  await assert.rejects(applyProgramPlan(replace,true),/изменил/i)
  assert.equal((await previewProgram(root,solution.path)).text,'IDE')
  await applyProgramPlan(await planAddProgram(root,src,solution),true)
  assert.equal((await previewProgram(root,solution.path)).text,'new')
})

test('смешанный формат, кириллица, неизвестные поля, IDE, копия и новый импорт',async t=>{
  const {dir,root}=await fixture(t,'<extension keep="yes"/>',{'files/main.cpp':'old'})
  const json=join(root,'polygon/files.json'),materials=join(root,'polygon/materials')
  await fs.rename(join(materials,'files/main.cpp'),join(materials,'000001-main.cpp'))
  await fs.rmdir(join(materials,'files'))
  await fs.writeFile(json,(await fs.readFile(json,'utf8')).replace('"file": "files/main.cpp"','"file": "000001-main.cpp"').replace('{','{"big":9007199254740993,'))
  const src=join(dir,'main.cpp')
  await fs.writeFile(src,'text\r\n')
  await applyProgramPlan(await planAddProgram(root,src,{...solution,file:'ответ.cpp'}))
  assert.match(await fs.readFile(json,'utf8'),/9007199254740993/)
  assert.match(await fs.readFile(join(root,'polygon/problem.xml'),'utf8'),/extension keep="yes"/)
  const p=await openProject(root),copy=await createProject(join(dir,'copy'),p.data,p)
  for(const path of [root,copy.root]){
    assert.deepEqual((await fs.readdir(join(path,'polygon/materials'))).sort(),['000001-main.cpp','solutions'])
    assert.deepEqual(await fs.readdir(join(path,'polygon/materials/solutions')),['ответ.cpp'])
    assert.equal((await readPrograms(path)).programs[0].path,solution.path)
  }
  const out=join(dir,'out.zip')
  await exportArchive(copy,out)
  const restored=await unpack(dir,out,'restored')
  assert.equal((await previewProgram(restored,solution.path)).text,'text\r\n')
  assert.equal((await previewProgram(restored,'files/main.cpp')).text,'old')
})

test('диск, ссылки, регистр, Unicode, ограничения ОС и правка перед записью',async t=>{
  const {root,dir}=await fixture(t,'',{'solutions/a.cpp':'a'})
  const src=join(dir,'main.cpp'),materials=join(root,'polygon/materials/solutions')
  await fs.writeFile(src,'original')
  await fs.writeFile(join(materials,'Ёж.cpp'),'untracked')
  await fs.symlink(src,join(materials,'link'))
  for(const file of ['link','ёж.cpp','Ёж.CPP','A.cpp','../x','x/y','C:x','x.','aux.txt','COM¹.cpp','nul .h','.git','я'.repeat(130)]){
    const plan=await planAddProgram(root,src,{...solution,file})
    assert.ok(plan.conflicts.length,file)
    await assert.rejects(applyProgramPlan(plan,true))
  }
  for(const path of ['../file','problem.xml','tests/01','solutions/a.cpp']){
    const plan=await planAddProgram(root,src,{...solution,path})
    assert.ok(plan.conflicts.length,path)
  }
  for(const target of [src,join(root,'polygon/files.json'),join(root,'polygon/problem.xml'),join(materials,'MAIN.cpp')]){
    const plan=await planAddProgram(root,src,solution)
    await fs.appendFile(target,' ')
    await assert.rejects(applyProgramPlan(plan),/изменил/i)
  }
  assert.equal(await fs.readFile(join(materials,'Ёж.cpp'),'utf8'),'untracked')
  await assert.rejects(fs.stat(join(materials,'main.cpp')),{code:'ENOENT'})
})

for(const name of ['files.json','problem.xml']) test('откат при отказе записи '+name,async t=>{
  const {dir,root}=await fixture(t,'<extension/>',{'files/check.cpp':'check'})
  const src=join(dir,'main.cpp'),base=join(root,'polygon')
  await fs.writeFile(src,'text')
  const snapshot=async()=>Promise.all(['files.json','problem.xml','README.md'].map(n=>fs.readFile(join(base,n))))
  const before=await snapshot(),plan=await planAddProgram(root,src,solution),open=fs.open
  let failed=false
  t.mock.method(fs,'open',async(path,flags,...args)=>{
    if(path===join(base,name)&&flags==='wx'&&!failed){failed=true;throw Error('нет места')}
    return open(path,flags,...args)
  })
  await assert.rejects(applyProgramPlan(plan),/нет места/)
  assert.deepEqual(await snapshot(),before)
  assert.deepEqual(await fs.readdir(join(base,'materials')),['files'])
  assert.deepEqual(await fs.readdir(join(base,'materials/files')),['check.cpp'])
})

test('ограниченный просмотр UTF-8 и двоичных файлов только по индексу',async t=>{
  const {root}=await fixture(t,'',{'files/a':'x'+'я'.repeat(50000),'files/b':Buffer.from([0,255])})
  const view=await previewProgram(root,'files/a')
  assert.ok(view.truncated&&Buffer.byteLength(view.text)<=65536&&!view.text.includes('�'))
  assert.equal((await previewProgram(root,'files/b')).text,undefined)
  await assert.rejects(previewProgram(root,'../secret'))
})

test('большая зависимость копируется целиком, предпросмотр ограничен, замена сверяет хвост',async t=>{
  const {root,src,materials}=await local(t)
  const data=Buffer.alloc(17*1024**2,65)
  await fs.writeFile(src,data)
  const dep={path:'files/data.bin',file:'data.bin',purpose:'resource'}
  const plan=await planAddProgram(root,src,dep)
  assert.equal(plan.after.text.length,65536)
  await applyProgramPlan(plan)
  const target=join(materials,'files/data.bin')
  assert.deepEqual(await fs.readFile(target),data)
  assert.equal((await readPrograms(root)).resources[0].path,dep.path)
  const next=await planAddProgram(root,src,dep)
  const handle=await fs.open(target,'r+')
  try {await handle.write(Buffer.from('B'),0,1,data.length-1)} finally {await handle.close()}
  await assert.rejects(applyProgramPlan(next,true),/изменил/i)
  assert.equal((await fs.readFile(target)).at(-1),66)
})

test('при отказе XML откат оставляет изменённый в IDE исходник и чужую инструкцию',async t=>{
  const {dir,root}=await fixture(t,'<extension/>',{'files/other':'other'})
  const src=join(dir,'main.cpp'),base=join(root,'polygon'),target=join(base,'materials/solutions/main.cpp')
  await fs.writeFile(src,'new')
  await fs.writeFile(join(base,'README.md'),'моя инструкция')
  const plan=await planAddProgram(root,src,solution),open=fs.open
  t.mock.method(fs,'open',async(path,flags,...args)=>{
    if(path===join(base,'problem.xml')&&flags==='wx'){
      await fs.writeFile(target,'IDE')
      throw Error('нет места')
    }
    return open(path,flags,...args)
  })
  await assert.rejects(applyProgramPlan(plan),/нет места/)
  assert.equal(await fs.readFile(target,'utf8'),'IDE')
  assert.equal(await fs.readFile(join(base,'README.md'),'utf8'),'моя инструкция')
  assert.deepEqual((await readPrograms(root)).files,[{path:'files/other',file:'files/other'}])
})

test('неоднозначный XML, повтор основного решения и ссылка не дают записать файл',async t=>{
  const {root,src,materials}=await local(t)
  await applyProgramPlan(await planAddProgram(root,src,solution))
  const other={...solution,path:'solutions/other.cpp',file:'other.cpp'}
  const duplicate=await planAddProgram(root,src,other)
  assert.match(duplicate.conflicts.join(' '),/основное решение/)
  const xml=join(root,'polygon/problem.xml')
  await fs.writeFile(xml,'<problem><judging/><assets/><assets/></problem>')
  const conflict=await planAddProgram(root,src,other)
  assert.match(conflict.conflicts.join(' '),/повторяется раздел/)
  await fs.writeFile(xml,'<problem><judging/><judging/></problem>')
  await assert.rejects(planAddProgram(root,src,other),/judging/)
  assert.deepEqual(await fs.readdir(join(materials,'solutions')),['main.cpp'])
})

test('сведения о зависимостях доступны ядру по назначению и типу выбранного файла',async t=>{
  const {root}=await fixture(t,'<files><resources><file path="files/testlib.h" for-type="cpp.*"/>'+
    '<file path="files/only.h"><assets><asset name="checker"/></assets></file></resources></files>'+
    '<assets><solutions><solution>'+source('solutions/main.cpp')+'</solution></solutions></assets>',
    {'files/testlib.h':'header','files/only.h':'other','solutions/main.cpp':'main'})
  const view=await previewProgram(root,'solutions/main.cpp')
  assert.deepEqual(view.dependencies.map(r=>r.path),['files/testlib.h'])
  assert.equal(view.assigned[0].role,'solution')
})

test('опасный путь XML нельзя спрятать за безопасным локальным именем',async t=>{
  const {root,src}=await local(t)
  for(const path of ['files/LPT¹.cpp','files/con .cpp','files/\ud800.cpp','files/.git/hooks/file']){
    const plan=await planAddProgram(root,src,{...solution,path,file:'good.cpp'})
    assert.ok(plan.conflicts.length,path)
  }
})

test('выбранное при конфликте имя не вытесняет свободное исходное имя из ZIP',async t=>{
  const dir=await folder(t),zip=join(dir,'in.zip')
  await makeArchive(zip,undefined,{'a/main.cpp':'a','a/Main.cpp':'b','a/slow.cpp':'c'})
  const asked=[]
  const result=await readArchive(zip,async({path})=>{
    asked.push(path)
    return asked.length===1?'slow.cpp':'other.cpp'
  })
  assert.deepEqual(asked,['a/Main.cpp','a/Main.cpp'])
  assert.deepEqual(result.tests.materials.index.files.map(f=>f.file),['a/main.cpp','a/other.cpp','a/slow.cpp'])
})

test('одноимённые problem.tex остаются в своих папках без диалога при импорте, копии и экспорте',async t=>{
  const dir=await folder(t),zip=join(dir,'in.zip'),out=join(dir,'out.zip')
  const files={'files/problem.tex':'template\r\n','statements/russian/problem.tex':'условие'}
  await makeArchive(zip,undefined,files)
  const {data,tests}=await readArchive(zip,async()=>assert.fail('Лишний запрос переименования'))
  const task=await createProject(join(dir,'task'),data,undefined,tests)
  const copy=await createProject(join(dir,'copy'),task.data,task)
  await exportArchive(copy,out)
  const restored=await unpack(dir,out,'restored')
  for(const root of [task.root,copy.root,restored]){
    for(const [path,value] of Object.entries(files)){
      assert.equal((await previewProgram(root,path)).file,path)
      assert.equal(await fs.readFile(join(root,'polygon/materials',path),'utf8'),value)
    }
  }
})

test('одно имя в двух папках при ручном добавлении, подмена подпапки ссылкой',async t=>{
  const {dir,root,src,materials}=await local(t)
  await applyProgramPlan(await planAddProgram(root,src,solution))
  await fs.writeFile(src,'checker')
  await applyProgramPlan(await planAddProgram(root,src,{path:'files/main.cpp',purpose:'checker'}))
  assert.equal(await fs.readFile(join(materials,'files/main.cpp'),'utf8'),'checker')
  assert.equal(await fs.readFile(join(materials,'solutions/main.cpp'),'utf8'),'исходник\r\n')
  const input={path:'nested/more/main.cpp',purpose:'resource'}
  const plan=await planAddProgram(root,src,input)
  await fs.symlink(dir,join(materials,'nested'))
  await assert.rejects(applyProgramPlan(plan),/изменил|ссылк/i)
  await assert.rejects(fs.stat(join(dir,'more')),{code:'ENOENT'})
  await fs.rename(join(materials,'files'),join(materials,'before'))
  await fs.symlink(dir,join(materials,'files'))
  await assert.rejects(readPrograms(root),/ссылок/i)
  await assert.rejects(previewProgram(root,'files/main.cpp'),/ссылок/i)
})

test('конфликт файла и подпапки и незарегистрированная цель с другим регистром пути',async t=>{
  const {root,dir}=await fixture(t,'',{'files/first':'existing'})
  const src=join(dir,'main.cpp')
  await fs.writeFile(src,'new')
  const materials=join(root,'polygon/materials')
  await fs.mkdir(join(materials,'Solutions'))
  await fs.writeFile(join(materials,'Solutions/Main.cpp'),'old')
  const plan=await planAddProgram(root,src,solution)
  assert.ok(plan.conflicts.length)
  await assert.rejects(applyProgramPlan(plan))
  assert.equal(await fs.readFile(join(materials,'Solutions/Main.cpp'),'utf8'),'old')
  const zip=join(dir,'bad.zip')
  await makeArchive(zip,undefined,{'a/path':'a','a/path/file':'b'})
  await assert.rejects(readArchive(zip),e=>e.conflicts.length===1)
})

test('сохранение и замена в старой плоской папке без префиксов',async t=>{
  const {dir,root}=await fixture(t,'',{'solutions/main.cpp':'old'})
  const json=join(root,'polygon/files.json'),materials=join(root,'polygon/materials')
  await fs.rename(join(materials,'solutions/main.cpp'),join(materials,'main.cpp'))
  await fs.writeFile(json,(await fs.readFile(json,'utf8')).replace('"file": "solutions/main.cpp"','"file": "main.cpp"'))
  const src=join(dir,'main.cpp')
  await fs.writeFile(src,'new')
  const plan=await planAddProgram(root,src,solution)
  assert.equal(plan.before.text,'old')
  await applyProgramPlan(plan,true)
  assert.equal(await fs.readFile(join(materials,'main.cpp'),'utf8'),'new')
  await assert.rejects(fs.stat(join(materials,'solutions/main.cpp')),{code:'ENOENT'})
})

test('после переноса без пустой materials работают экспорт и добавление, потеря вложения блокируется',async t=>{
  const dir=await folder(t),root=join(dir,'перенос'),source=join(dir,'main.cpp')
  const archive=join(dir,'input.zip'),target=join(dir,'out.zip')
  await makeArchive(archive,undefined,{'statements/.resources/logo.png':await fs.readFile('src/polydesk.png')})
  const {data,tests,resources}=await readArchive(archive)
  const project=await createProject(root,data,undefined,tests,resources)
  const materials=join(root,'polygon/materials')
  await fs.rmdir(materials)
  await exportArchive(project,target)
  assert.deepEqual((await readArchive(target)).resources,resources)
  await fs.writeFile(source,'// example')
  const plan=await planAddProgram(root,source,solution)
  await assert.rejects(fs.stat(materials),{code:'ENOENT'})
  await applyProgramPlan(plan)
  assert.equal(await fs.readFile(join(materials,'solutions/main.cpp'),'utf8'),'// example')
  await fs.rename(materials,join(dir,'outside'))
  await assert.rejects(exportArchive(project,join(dir,'missing.zip')),/materials/)
  await fs.symlink(join(dir,'outside'),materials,'dir')
  await assert.rejects(readPrograms(root),/materials/)
})
