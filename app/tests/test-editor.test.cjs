const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const {join}=require('node:path')
const {readArchive,exportArchive}=require('../dist/archive')
const {createProject,openProject}=require('../dist/project')
const {readTestSheet,saveTestSheet}=require('../dist/testEditor')
const {inspectTests}=require('../dist/testFiles')
const {makeArchive}=require('./archive.cjs')

const binary=Buffer.from([0,255,1,13,10])
const manual={id:'',group:'',points:'',method:'manual',description:'',cmd:'',sample:false}
const group={id:'',name:'A',points:'',pointsPolicy:'each-test',feedbackPolicy:'complete',dependencies:[]}
async function fixture(t){
  const dir=await fs.mkdtemp(join(os.tmpdir(),'Редактор тестов '))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=join(dir,'input.zip')
  await makeArchive(file,undefined,{'tests/01.a':'','tests/02':binary})
  const src=await readArchive(file)
  const p=await createProject(join(dir,'Задача'),src.data,undefined,src.tests)
  const folder=join(p.root,'tests')
  return {dir,p,folder,xml:join(folder,'judging.xml')}
}

test('неполный XML, перестановка пар, групп и неизвестных полей, правка в IDE и ZIP',async t=>{
  const {p,dir,xml,folder}=await fixture(t)
  const initial=await readTestSheet(p)
  assert.deepEqual(initial.rows,[{...manual,id:'01'},{...manual,id:'02'}])
  const text=(await fs.readFile(xml,'utf8')).replace('</testset>',
    '<input-path-pattern>tests/%02d</input-path-pattern><tests><!--keep--><test custom="z"><extra/></test><test group="B"/></tests>'+
    '<groups><group name="A" custom="a"/><group name="B"><dependencies><dependency group="A" custom="link"/></dependencies></group></groups>'+
    '<other><test group="A"/></other></testset>')
  await fs.writeFile(xml,text)
  const sheet=await readTestSheet(p)
  sheet.rows.reverse()
  Object.assign(sheet.rows[1],{group:'C & D',points:'3.25',method:'generated',cmd:'gen 1 > "$"',description:'<новый>',sample:true})
  sheet.groups.reverse()
  Object.assign(sheet.groups[0],{dependencies:['C & D'],points:'25',pointsPolicy:'complete-group',feedbackPolicy:'icpc'})
  sheet.groups[1].name='C & D'
  sheet.groups.push({...group,name:'Пустая'})
  await saveTestSheet(p,sheet)
  assert.deepEqual(await fs.readFile(join(folder,'01')),binary)
  await assert.rejects(fs.stat(join(folder,'01.a')),{code:'ENOENT'})
  assert.equal((await fs.stat(join(folder,'02.a'))).size,0)
  const saved=await fs.readFile(xml,'utf8')
  assert.match(saved,/<!--keep-->/)
  assert.match(saved,/<test custom="z"[^>]*><extra\/><\/test>/)
  assert.match(saved,/<dependency group="C &amp; D" custom="link"/)
  assert.match(saved,/<group name="C &amp; D" custom="a"/)
  assert.match(saved,/<other><test group="A"\/><\/other>/)
  await fs.writeFile(xml,saved.replace('points="25"','points="30"'))
  await fs.writeFile(join(folder,'02'),'правка\r\n')
  const target=join(dir,'out.zip')
  await exportArchive(await openProject(p.root),target)
  const src=await readArchive(target)
  const copy=await createProject(join(dir,'Копия'),src.data,undefined,src.tests)
  const next=await readTestSheet(copy)
  assert.deepEqual(next.groups,[{...sheet.groups[0],points:'30'},{...sheet.groups[1],id:'C & D'},{...sheet.groups[2],id:'Пустая'}])
  assert.deepEqual(next.rows,[{...sheet.rows[0],id:'01'},{...sheet.rows[1],id:'02'}])
  assert.deepEqual((await inspectTests(copy.root)).warnings,[])
  assert.deepEqual(await fs.readFile(join(copy.root,'tests/01')),binary)
  assert.equal(await fs.readFile(join(copy.root,'tests/02'),'utf8'),'правка\r\n')
})

test('исключение оставляет пару вне набора, несколько новых входов создаются пустыми',async t=>{
  const {p,folder,xml}=await fixture(t)
  const original=await fs.readFile(xml)
  const sheet=await readTestSheet(p)
  sheet.rows.shift()
  sheet.rows.push(manual,manual)
  await saveTestSheet(p,sheet)
  const excluded=(await fs.readdir(folder)).find(n=>n.startsWith('excluded-'))
  assert.equal(await fs.readFile(join(folder,excluded,'01'),'utf8'),'1 2\n')
  assert.equal((await fs.stat(join(folder,excluded,'01.a'))).size,0)
  assert.deepEqual(await fs.readFile(join(folder,excluded,'judging.xml')),original)
  assert.deepEqual(await fs.readFile(join(folder,'01')),binary)
  const next=await readTestSheet(p)
  assert.deepEqual(next.rows.map(r=>r.id),['01','02','03'])
  for(const name of ['02','03']) assert.equal((await fs.stat(join(folder,name))).size,0)
  assert.deepEqual((await inspectTests(p.root)).warnings,[])
})

test('пустой проект принимает ручные входы, удаление группы не меняет чужие файлы',async t=>{
  const {p,dir}=await fixture(t)
  const project=await createProject(join(dir,'Новая'),p.data)
  const sheet=await readTestSheet(project)
  sheet.rows.push({...manual,group:'A'})
  sheet.groups.push(group,{...group,name:'B',dependencies:['A']})
  await saveTestSheet(project,sheet)
  const folder=join(project.root,'tests')
  assert.equal((await fs.stat(join(folder,'01'))).size,0)
  const second=await readTestSheet(project)
  await fs.writeFile(join(folder,'README.md'),'моя инструкция')
  second.groups.shift()
  await assert.rejects(saveTestSheet(project,second),/групп/)
  second.rows[0].group='B'
  second.groups[0].dependencies=[]
  await saveTestSheet(project,second)
  assert.deepEqual((await readTestSheet(project)).groups.map(g=>g.name),['B'])
  assert.equal(await fs.readFile(join(folder,'README.md'),'utf8'),'моя инструкция')
})

test('ошибки ссылок, баллов, генерации, путей и циклы останавливают запись',async t=>{
  const {p,xml}=await fixture(t)
  const original=await fs.readFile(xml)
  for(const change of [
    s=>s.groups.push(group,{...group,name:'A'}),
    s=>s.groups.push({...group,dependencies:['B']},{...group,name:'B',dependencies:['A']}),
    s=>s.groups.push({...group,points:'-2'}),
    s=>s.rows[0].points='NaN',
    s=>s.rows[0].method='generated',
    s=>s.rows[0].id='../problem.json',
    s=>s.rows.push(s.rows[1]),
    s=>s.rows[0].description='\x00',
  ]){
    const sheet=await readTestSheet(p)
    change(sheet)
    await assert.rejects(saveTestSheet(p,sheet))
  }
  assert.deepEqual(await fs.readFile(xml),original)
})

test('конфликт с IDE для входа, ответа, XML и новых файлов',async t=>{
  const {p,xml,folder}=await fixture(t)
  for(const [name,data] of [['02',Buffer.from([0,254,1,13,10])],['01.a','1'],['02.a','2'],['judging.xml',(await fs.readFile(xml,'utf8'))+'\n']]){
    const sheet=await readTestSheet(p)
    sheet.rows.reverse()
    await fs.writeFile(join(folder,name),data)
    await assert.rejects(saveTestSheet(p,sheet),/измен/)
    assert.deepEqual(await fs.readFile(join(folder,name)),Buffer.from(data))
  }
  await fs.writeFile(join(folder,'03.a'),'сирота')
  await assert.rejects(readTestSheet(p),/без входа/)
})

test('откат перестановки и добавления при сбое замены XML',async t=>{
  const {p,folder,xml}=await fixture(t)
  const sheet=await readTestSheet(p)
  sheet.rows.reverse()
  sheet.rows.push(manual)
  const before=await fs.readdir(folder)
  const original=await fs.readFile(xml)
  const rename=fs.rename
  t.mock.method(fs,'rename',async(from,to)=>{
    if(to===xml) throw Error('сбой XML')
    return rename(from,to)
  })
  await assert.rejects(saveTestSheet(p,sheet),/сбой XML/)
  assert.deepEqual(await fs.readdir(folder),before)
  assert.deepEqual(await fs.readFile(xml),original)
  assert.deepEqual(await fs.readFile(join(folder,'02')),binary)
  assert.equal(await fs.readFile(join(folder,'01'),'utf8'),'1 2\n')
  assert.equal((await fs.stat(join(folder,'01.a'))).size,0)
})

test('правка из IDE между установкой пары и записью XML не удаляется при откате',async t=>{
  const {p,folder,xml}=await fixture(t)
  const sheet=await readTestSheet(p)
  sheet.rows.reverse()
  const original=await fs.readFile(xml)
  const link=fs.link
  const path=join(folder,'02')
  let edited=false
  t.mock.method(fs,'link',async(from,to)=>{
    await link(from,to)
    if(to===path&&!edited){
      edited=true
      await fs.unlink(to)
      await fs.writeFile(to,'правка в IDE')
    }
  })
  await assert.rejects(saveTestSheet(p,sheet),/резервные копии/)
  assert.equal(await fs.readFile(path,'utf8'),'правка в IDE')
  assert.deepEqual(await fs.readFile(xml),original)
  const backup=(await fs.readdir(folder)).find(n=>n.startsWith('.polydesk-'))
  assert.deepEqual(await fs.readFile(join(folder,backup,'02')),binary)
  assert.equal(await fs.readFile(join(folder,'01'),'utf8'),'1 2\n')
})

test('несовпадающий набор не перенумеровывается автоматически, шаблон задаёт новые имена',async t=>{
  const {p,folder,xml}=await fixture(t)
  const original=await fs.readFile(xml,'utf8')
  await fs.writeFile(xml,original.replace('</testset>','<tests><test/></tests></testset>'))
  await assert.rejects(readTestSheet(p),/количество/)
  await fs.writeFile(xml,original.replace('</testset>','<input-path-pattern>tests/%03d</input-path-pattern></testset>'))
  await assert.rejects(readTestSheet(p),/шаблон/)
  for(const name of ['01','01.a','02']) await fs.rename(join(folder,name),join(folder,'0'+name))
  const sheet=await readTestSheet(p)
  sheet.rows.push(manual)
  await saveTestSheet(p,sheet)
  assert.equal((await fs.stat(join(folder,'003'))).size,0)
})

test('изменение описания оставляет остальные атрибуты и неявные настройки как в исходном XML',async t=>{
  const {p,xml}=await fixture(t)
  const text=(await fs.readFile(xml,'utf8')).replace('</testset>',
    '<test-count>2</test-count><tests><test sample="1" group="A"/><test description="" custom="a"/></tests>'+
    '<groups><group name="A"/></groups></testset>')
  await fs.writeFile(xml,text)
  const sheet=await readTestSheet(p)
  sheet.rows[0].description='заголовок'
  await saveTestSheet(p,sheet)
  assert.equal(await fs.readFile(xml,'utf8'),text.replace('group="A"','group="A" description="заголовок"'))
})
