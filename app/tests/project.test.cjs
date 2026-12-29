const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {openProject, createProject, saveProject} = require('../dist/project.js')

async function fixture(t, empty = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Поле ① '))
  t.after(() => fs.rm(root, {recursive:true, force:true}))
  if (!empty) await fs.cp('examples/sum', root, {recursive:true})
  return root
}
const draft = {title:'Два числа', timeLimitMs:2000, memoryLimitMb:512, legend:'Найдите $a+b$.\n'}
const edit = p => ({...draft, title:p.data.title, timeLimitMs:p.data.timeLimitMs, memoryLimitMb:p.data.memoryLimitMb, legend:p.data.legend})
const legend = root => path.join(root,'statement/ru/legend.tex')
const manifest = root => path.join(root,'problem.json')

test('открытие всех полей, разделов и примеров из образца', async t => {
  const {data} = await openProject(await fixture(t))
  assert.equal(data.title,'Сумма чисел')
  assert.equal(data.timeLimitMs,1000)
  assert.equal(data.memoryLimitMb,256)
  assert.match(data.legend,/Найдите их сумму/)
  assert.match(data.input,/единственной строке/)
  assert.match(data.output,/Выведите/)
  assert.equal(data.notes,'')
  assert.deepEqual(data.examples,[{input:'2 3\n',output:'5\n'}])
})
test('повреждённые или неизвестные данные не перезаписываются', async t => {
  const root = await fixture(t)
  for(const text of ['{','null','{"formatVersion":2}', '{"formatVersion":1,"language":"../"}']) {
    await fs.writeFile(manifest(root),text)
    await assert.rejects(openProject(root))
    assert.equal(await fs.readFile(manifest(root),'utf8'),text)
  }
  await fs.copyFile('examples/sum/problem.json',manifest(root))
  await fs.writeFile(legend(root),Buffer.from([255]))
  await assert.rejects(openProject(root))
})
test('создание в пустой или новой папке и повторное открытие', async t => {
  const dir = await fixture(t,true)
  for (const root of [dir,path.join(dir,'Вторая задача')]) {
    await createProject(root,draft)
    assert.deepEqual(edit(await openProject(root)),draft)
    await assert.rejects(createProject(root,draft))
  }
})
test('проверка лимитов и названия до записи',async t=>{
  const dir = await fixture(t,true)
  for(const bad of [{title:' '},{timeLimitMs:0},{memoryLimitMb:0.1},{timeLimitMs:Infinity}])
    await assert.rejects(createProject(dir,{...draft,...bad}))
  assert.deepEqual(await fs.readdir(dir),[])
})
test('смена названия и лимитов сохраняет неизвестные поля и байты остальных файлов',async t=>{
  const root = await fixture(t)
  const json = JSON.parse(await fs.readFile(manifest(root),'utf8'))
  json.future = {color:'violet'}
  await fs.writeFile(manifest(root),JSON.stringify(json))
  await fs.writeFile(legend(root),'Дано\r\n')
  const p = await openProject(root)
  assert.equal(p.data.legend,'Дано\n')
  await saveProject(p,{...edit(p),title:'А',memoryLimitMb:128})
  assert.deepEqual(JSON.parse(await fs.readFile(manifest(root),'utf8')),{...json,title:'А',memoryLimitMb:128})
  assert.equal(await fs.readFile(legend(root),'utf8'),'Дано\r\n')
})
test('повторное сохранение не переписывает неизменённые файлы',async t=>{
  const root = await fixture(t)
  const p = await saveProject(await openProject(root),draft)
  await fs.utimes(manifest(root),1,1)
  await fs.utimes(legend(root),1,1)
  await saveProject(p,draft)
  for(const file of [manifest(root),legend(root)]) assert.equal((await fs.stat(file)).mtimeMs,1000)
})
test('внешние изменения блокируют всю запись, включая первый файл',async t=>{
  const root = await fixture(t)
  const p = await openProject(root)
  const before = await fs.readFile(manifest(root),'utf8')
  await fs.writeFile(legend(root),'IDE')
  await assert.rejects(saveProject(p,draft),/изменён/)
  assert.equal(await fs.readFile(manifest(root),'utf8'),before)
  assert.equal(await fs.readFile(legend(root),'utf8'),'IDE')
  const next = await saveProject(p,{...edit(p),title:'Б'})
  assert.equal(await fs.readFile(legend(root),'utf8'),'IDE')
  await assert.rejects(saveProject(next,draft),/изменён/)
})
test('сбой замены второго файла возвращает первый к исходной версии',async t=>{
  const root = await fixture(t)
  const p = await openProject(root)
  const rename = fs.rename
  let failed = false
  t.mock.method(fs,'rename', async (src,dst) => {
    if(!failed && dst === legend(root)) { failed = true; throw Error('диск заполнен') }
    return rename(src,dst)
  })
  await assert.rejects(saveProject(p,draft),/диск заполнен/)
  assert.equal(failed,true)
  assert.deepEqual((await openProject(root)).data,p.data)
  assert.deepEqual((await fs.readdir(root)).sort(),['problem.json','statement'])
})
test('подмена каталога символической ссылкой блокирует запись',async t=>{
  const root = await fixture(t)
  const other = await fixture(t)
  const p = await openProject(root)
  await fs.rename(path.join(root,'statement'),path.join(root,'previous'))
  await fs.symlink(path.join(other,'statement'),path.join(root,'statement'),'junction')
  await assert.rejects(saveProject(p,draft))
  await assert.rejects(openProject(root))
  assert.equal((await openProject(other)).data.title,'Сумма чисел')
})
test('сохранение копии сохраняет примеры, остальные разделы и дополнительные поля',async t=>{
  const root = await fixture(t)
  const dest = await fixture(t,true)
  const p = await openProject(root)
  await createProject(dest,draft,p)
  const copy = await openProject(dest)
  assert.deepEqual(copy.data.examples,p.data.examples)
  assert.equal(copy.data.input,p.data.input)
  assert.equal(copy.data.legend,draft.legend)
})
test('перенос папки четыре раза с кириллицей, пробелами и смешанными LF и CRLF',async t=>{
  let root = await fixture(t)
  const files = ['statement/ru/input.tex','statement/ru/output.tex','statement/ru/notes.tex','other.txt']
  const content = ['Формат\r\n', 'Ответ\n','  Примечание \r\n', 'Не менять']
  for(const [i,name] of files.entries()) await fs.writeFile(path.join(root,name),content[i])
  for(const key of ['title','timeLimitMs','memoryLimitMb','legend']) {
    const dir = await fixture(t,true)
    await fs.cp(root,dir,{recursive:true})
    const p = await openProject(dir)
    await saveProject(p,{...edit(p),[key]:draft[key]})
    for(const [i,name] of files.entries()) assert.equal(await fs.readFile(path.join(dir,name),'utf8'),content[i])
    root = dir
  }
  assert.deepEqual(edit(await openProject(root)),draft)
})
test('отказ в доступе во время подготовки сохраняет исходные данные',async t=>{
  const root = await fixture(t)
  const p = await openProject(root)
  const open = fs.open
  t.mock.method(fs,'open',async (file,...args)=>{
    if (file.endsWith('.tmp')) throw Object.assign(Error('отказ в доступе'),{code:'EACCES'})
    return open(file,...args)
  })
  await assert.rejects(saveProject(p,draft),{code:'EACCES'})
  assert.deepEqual((await openProject(root)).data,p.data)
})
test('файл только для чтения нельзя подменить через переименование',async t=>{
  const root = await fixture(t)
  const p = await openProject(root)
  await fs.chmod(legend(root),0o444)
  try {
    await assert.rejects(saveProject(p,draft))
    assert.deepEqual((await openProject(root)).data,p.data)
  } finally { await fs.chmod(legend(root),0o644) }
})
test('длинные числа в неизвестных полях не округляются при записи и копировании',async t=>{
  const root = await fixture(t)
  const dest = await fixture(t,true)
  const raw = await fs.readFile(manifest(root),'utf8')
  await fs.writeFile(manifest(root),raw.replace('{','{"ids":[9007199254740993,0.1000000000000000111],'))
  const next = await saveProject(await openProject(root),draft)
  await createProject(dest,draft,next)
  for(const dir of [root,dest]){
    const result = await fs.readFile(manifest(dir),'utf8')
    assert.match(result,/9007199254740993/)
    assert.match(result,/0\.1000000000000000111/)
  }
})
test('новая совместимая версия открывается только для чтения',async t=>{
  const root = await fixture(t)
  const raw = await fs.readFile(manifest(root),'utf8')
  const newer = raw.replace('"formatVersion": 1','"formatVersion": 2')
  await fs.writeFile(manifest(root),newer)
  const p = await openProject(root)
  assert.equal(p.readonly,true)
  await assert.rejects(saveProject(p,draft))
  await assert.rejects(createProject(await fixture(t,true),draft,p))
  assert.equal(await fs.readFile(manifest(root),'utf8'),newer)
})

test('правка, удаление и копирование примеров сохраняют пробелы и расширения оставшейся пары',async t=>{
  const root=await fixture(t), dest=await fixture(t,true)
  const raw=await fs.readFile(manifest(root),'utf8')
  await fs.writeFile(manifest(root),raw.replace('[','[{"input":"a","output":"b","id":9},').replace('"input": "2','"id":9007199254740993,"input": "2'))
  const p=await openProject(root)
  const examples=[{input:'  \n2 3\n',output:'5\n'},{input:'',output:'\t'}]
  const edited={...edit(p),examples,exampleSources:[1,null]}
  await createProject(dest,edited,p)
  const saved=await saveProject(p,edited)
  for(const dir of [root,dest]){
    const text=await fs.readFile(manifest(dir),'utf8')
    assert.match(text,/9007199254740993/)
    assert.deepEqual(JSON.parse(text).examples,[{...examples[0],id:Number('9007199254740993')},examples[1]])
  }
  assert.deepEqual(saved.data,(await openProject(root)).data)
  await assert.rejects(saveProject(saved,{...draft,examples:[{input:3}]}),/examples/)
  await saveProject(saved,{...draft,examples:[]})
  assert.deepEqual((await openProject(root)).data.examples,[])
})
