const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {makeArchive}=require('./archive.cjs')
const {readArchive,exportArchive}=require('../dist/archive')
const {createProject,openProject}=require('../dist/project')
const {readPrograms}=require('../dist/programs')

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
  assert.match(main.file,/^\d{6}-main\.cpp$/)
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
    [{path:'files/other.cpp'},/неоднознач.*000001-check.cpp/i],[{path:'../lost'},/опасн.*\.\.\/lost/i],
    [{file:'../lost'},/\.\.\/lost/]]){
    await fs.writeFile(json,JSON.stringify({...index,files:[item,{...item,...change}]}))
    await assert.rejects(readPrograms(root),reason)
  }
  await fs.writeFile(json,JSON.stringify(index))
  await fs.unlink(disk(root,item))
  await assert.rejects(readPrograms(root),/files\/check.cpp.*000001-check.cpp/)
  await fs.symlink(join(dir,'in.zip'),disk(root,item))
  await assert.rejects(readPrograms(root),/обычный файл.*000001-check.cpp/)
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
