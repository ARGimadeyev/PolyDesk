const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {readArchive}=require('../dist/archive')
const {createProject,saveProject}=require('../dist/project')
const {renderPdf,problemTex,previewKey}=require('../dist/pdf')
const {Storage}=require('../dist/versions')
const p={title:'Пример',legend:'Текст $a^2$',input:'A',output:'B',notes:'',timeLimitMs:1000,memoryLimitMb:256,examples:[]}
test('Русский шаблон Polygon, названия файлов и примеры',()=>{
  assert.match(problemTex(p),/стандартный ввод\}\{стандартный вывод\}\{1 секунда\}\{256 мегабайт\}/)
  const source=problemTex({...p,timeLimitMs:1500,memoryLimitMb:64,examples:[{input:'a',output:'b'}],
    printSections:{scoring:'Таблица',interaction:'Диалог',inputFile:'a.in',outputFile:'a.out'}})
  for(const s of ['{a.in}{a.out}{1.5 секунд}{64 мегабайта}','\\Interaction\nДиалог','\\Scoring\nТаблица','\\Example\n','\\exmpfile{example.01}{example.01.a}%']) assert.ok(source.includes(s),s)
})
test('опасные команды не передаются в TeX',async()=>{
  for(const legend of ['\\includegraphics{../a.png}','\\includegraphics[width=\\input{a}]{b.png}','\\input{other}','\\immediate\\write18{bad}','\\csname input\\endcsname','^^5cinput','\\openin1=foo'])
    await assert.rejects(renderPdf({...p,legend}),/команд/)
})
test('PDF пакета относится только к исходному содержимому',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pd-pdf-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const store=new Storage(dir)
  const data={...p,examples:[{input:'1',output:'2'}]}
  const pdf=Buffer.from('%PDF-1.5')
  await store.cachePdf(dir,previewKey(data),pdf)
  assert.deepEqual(await store.pdf(dir,previewKey({...data,exampleSources:[0]})),pdf)
  for(const change of [{title:'B'},{legend:'C'},{timeLimitMs:2000},{examples:[]},{printSections:{scoring:'X'}}])
    assert.equal(await store.pdf(dir,previewKey({...data,...change})),undefined)
})
test('Пересборка реального архива после сохранения в проект',{skip:!process.env.POLYDESK_ZIP},async t=>{
  const {data,pdf}=await readArchive(process.env.POLYDESK_ZIP)
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pd-render-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const project=await createProject(dir,data)
  const saved=await saveProject(project,{...data,title:data.title+'!'})
  assert.deepEqual(saved.data.printSections,data.printSections)
  const rebuilt=await renderPdf(project.data)
  assert.equal(rebuilt.subarray(0,5).toString(),'%PDF-')
  if(process.env.POLYDESK_COMPARE) {
    assert.ok(pdf,'Нет исходного PDF для сравнения')
    const {execFileSync}=require('node:child_process')
    const source=path.join(dir,'source.pdf'),local=path.join(dir,'local.pdf')
    await fs.writeFile(source,pdf)
    await fs.writeFile(local,rebuilt)
    for(const dpi of [90,180]){
      const pixels=file=>execFileSync('pdftoppm',['-r',String(dpi),'-png',file],{timeout:20000,maxBuffer:64*1024**2})
      const original=pixels(source)
      assert.ok(original.length>0 && original.equals(pixels(local)),'Изображения страниц отличаются при '+dpi+' dpi')
    }
  }
})

test('Фото из Polygon с bb и scale попадает в PDF из ZIP',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pd-photo-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const zip=path.join(dir,'source.zip')
  const png=await fs.readFile('src/polydesk.png')
  const legend='Фото\n\\begin{center}\n\\includegraphics[bb=-550 0 100 650,scale=0.25,width=6cm,width=6cm]{distance3.png}\n\\end{center}'
  await require('./archive.cjs').makeArchive(zip,undefined,{
    'statement-sections/russian/legend.tex':legend,
    'statements/russian/distance3.png':png,'statements/.resources/distance3.png':png
  })
  const {data,resources}=await readArchive(zip)
  assert.equal(resources.size,1)
  assert.ok(resources.get('distance3.png').equals(png))
  const project=await createProject(path.join(dir,'task'),data,undefined,undefined,resources)
  const pdf=await renderPdf(project.data,project.root)
  assert.ok(pdf.includes(Buffer.from('/Subtype /Image')))
  await assert.rejects(renderPdf({...p,legend:'\\includegraphics{missing.png}'},project.root),/missing\.png/)
})

test('Push не затирает одноимённое фото и проверяет локальную версию до отправки',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pd-images-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const {pushImages}=require('../dist/imageSync')
  const png=await fs.readFile('src/polydesk.png')
  const images=new Map([['a.png',png],['b.png',png]])
  const project=await createProject(dir,p,undefined,undefined,images)
  let writes=0
  const api={imageNames:async()=>new Set(['b.png']),image:async()=>Buffer.from('other'),addImage:async()=>writes++}
  await assert.rejects(pushImages(api,{},project.root,images),/другое изображение/)
  await fs.unlink(path.join(dir,'statement/resources/a.png'))
  await assert.rejects(pushImages(api,{},project.root,images),/изменился после сравнения/)
  assert.equal(writes,0)
})

test('Пакеты из files/statements.ftl доступны после сохранения, экспорта и импорта',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pd-tex-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const zip=path.join(dir,'source.zip')
  await require('./archive.cjs').makeArchive(zip,undefined,{
    'files/statements.ftl':'% \\usepackage{tikz}\n\\usepackage {amsmath}\n\\usepackage{booktabs,mathtools}\n\\usepackage{booktabs}\n\\begin {document}\n\\usepackage{array}',
    'statement-sections/russian/legend.tex':'\\begin{tabular}{c}\\toprule A \\\\ \\bottomrule\\end{tabular}'
  })
  const {data}=await readArchive(zip)
  assert.deepEqual(data.book.packages,['booktabs','mathtools'])
  const project=await createProject(path.join(dir,'task'),data)
  const pdf=await renderPdf(project.data)
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
  const target=path.join(dir,'export.zip')
  await require('../dist/archive').exportArchive(project,target)
  assert.deepEqual((await readArchive(target)).data.book.packages,data.book.packages)
  const changed={...data,book:{...data.book,packages:['tikz']}}
  assert.notEqual(previewKey(changed),previewKey(data))
  await assert.rejects(renderPdf({...data,book:{...data.book,packages:['shellesc']}}),/shellesc/)
  await assert.rejects(renderPdf({...data,book:{...data.book,packages:['../bad']}}),/пакет/i)
})

test('PD-11 · в PDF виден текст примера без служебной разметки',async()=>{
  const pdf=await renderPdf({...p,examples:[{input:'\\multitest\r\n2\r\n\\testcase\r\n12345\r\n\\testcase\r\n67890',output:'123'}]})
  const text=require('node:child_process').execFileSync('pdftotext',['-','-'],{input:pdf,encoding:'utf8'})
  assert.match(text,/12345[\s\S]*67890/)
  assert.doesNotMatch(text,/multitest|testcase/)
})

test('Запуск из Finder добавляет MacTeX, Windows сохраняет путь с пробелами',()=>{
  const {texPath,missingTex}=require('../dist/pdf')
  assert.equal(texPath('darwin','/usr/bin:/bin'),'/usr/bin:/bin:/Library/TeX/texbin')
  assert.equal(texPath('win32','C:\\TeX Live\\bin;C:\\Windows'),'C:\\TeX Live\\bin;C:\\Windows')
  assert.match(missingTex('win32'),/PATH.*перезапустите/)
  assert.match(missingTex('darwin'),/MacTeX/)
})
