const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {readArchive,exportArchive}=require('../dist/archive')
const {createProject,saveProject,openProject}=require('../dist/project')
const {Storage}=require('../dist/versions')
const {makeArchive}=require('./archive.cjs')
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'Языки PolyDesk '))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  return dir
}
const en={title:'Sum',legend:'Sum $a+b$',input:'A',output:'B',notes:'',tutorial:'Proof'}
const data={...en,title:'Сумма',legend:'Найти сумму',examples:[{input:'1 2\n',output:'3\n'}],
  timeLimitMs:1000,memoryLimitMb:256,book:{primary:'russian',extra:{scoring:'',interaction:'Диалог'},translations:{english:en}}}
test('двуязычный ZIP → папка → редактирование → ZIP сохраняет разделы и отсутствие Scoring',async t=>{
  const dir=await temp(t),file=path.join(dir,'задача.zip')
  await makeArchive(file,undefined,{'statement-sections/english/name.tex':'Sum','statement-sections/english/legend.tex':'Find',
    'statement-sections/english/tutorial.tex':'Proof','statement-sections/russian/scoring.tex':''})
  const src=await readArchive(file)
  assert.equal(src.data.book.translations.english.tutorial,'Proof')
  const p=await createProject(path.join(dir,'задача'),src.data)
  const book=structuredClone(p.data.book)
  book.translations.english.tutorial='New proof'
  book.extra.interaction='Обмен'
  const saved=await saveProject(p,{...p.data,book})
  assert.equal(await fs.readFile(path.join(p.root,'statement/en/tutorial.tex'),'utf8'),'New proof')
  const out=path.join(dir,'новый.zip')
  await exportArchive(saved,out)
  await assert.rejects(exportArchive(saved,out))
  const {data:again}=await readArchive(out)
  assert.deepEqual(again.book,book)
  assert.deepEqual(again.examples,p.data.examples)
  assert.equal(again.book.extra.scoring,'')
  assert.equal(again.book.translations.english.scoring,undefined)
})
test('добавление языка не перезаписывает внешний перевод и не допускает выход из папки',async t=>{
  const dir=await temp(t)
  const p=await createProject(dir,{...data,book:undefined})
  const saved=await saveProject(p,data)
  const target=path.join(dir,'statement/en/tutorial.tex')
  await fs.writeFile(target,'IDE')
  const changed=structuredClone(data)
  changed.book.translations.english.tutorial='локально'
  await assert.rejects(saveProject(saved,changed),/другой программ/)
  assert.equal((await openProject(dir)).data.book.translations.english.tutorial,'IDE')
  changed.book.translations['../bad']=en
  await assert.rejects(saveProject(saved,changed),/язык/i)
})
test('снимок и черновик сохраняют языки и примеры отдельно от базы Push',async t=>{
  const dir=await temp(t),store=new Storage(dir)
  await store.record(dir,data)
  await store.record(dir,{...data,examples:[]})
  const versions=await store.list(dir)
  assert.equal(versions.length,2)
  const old=await store.snapshot(dir,versions[1].id)
  assert.deepEqual(old.book,data.book)
  assert.deepEqual(old.examples,data.examples)
  assert.deepEqual((await store.readDraft(await store.writeDraft(undefined,data))).book,data.book)
  await store.bind(dir,'key/123',data,1)
  assert.equal((await store.common(dir,'key/123')).data.book,undefined)
})
test('проект только на английском без фиктивного русского перевода',async t=>{
  const dir=await temp(t)
  const p=await createProject(path.join(dir,'english'),{...data,...en,book:{primary:'english',extra:{tutorial:'Proof'},translations:{}}})
  const zip=path.join(dir,'en.zip')
  await exportArchive(p,zip)
  const restored=await readArchive(zip)
  assert.equal(restored.data.book.primary,'english')
  assert.deepEqual(restored.data.book.translations,{})
  assert.equal(restored.data.book.extra.tutorial,'Proof')
})
