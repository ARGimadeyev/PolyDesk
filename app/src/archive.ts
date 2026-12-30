import {fileStamp} from './createdFiles'
import type {Readable} from 'node:stream'
import {lossless} from './lossless'
import {templatePackages,withPackages} from './texPackages'
import {openPromise} from 'yauzl'
import {checkImage,readResources,type Resources} from './resources'
import {join} from 'node:path'
import {testFile,testExport,type TestPlan} from './testFiles'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'
import {crc32} from 'node:zlib'
import {checkFields, type Problem} from './model'

import fs = require('node:fs/promises')
import {randomUUID} from 'node:crypto'
import {pipeline} from 'node:stream/promises'
import {primaryText,optional,validateBook,type Translation} from './book'
import type {Project} from './project'
import {addMaterial,exportManifest,chooseMaterialIndex,type ChooseName,readMaterials,rendered,resourceName,sections} from './materials'
import type {EntryInfo} from './zipEntries'

// Read the editable sections now. Stream remaining files only after the user accepts.
export async function readArchive(path:string,chooseName?:ChooseName,includeMaterials=true) {
  return inspectArchive(path,new Map(),chooseName,includeMaterials)
}
async function scanArchive(path:string,mode:'all'|'materials'|'withoutMaterials') {
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  const files=new Map<string,string>()
  const resources:Resources=new Map()
  let imageBytes=0
  let pdf:Buffer|undefined
  const tests:TestPlan={path,files:new Map()}
  const materials=new Map<string,EntryInfo>()
  const images=new Set<string>()
  let materialBytes=0,skipped=0
  let testBytes=0
  let total=0
  try {
    if(zip.entryCount>200000) throw Error('Слишком много записей в ZIP.')
    for await(const entry of zip.eachEntry()) {
      const name=entry.fileName
      if(name.endsWith('/')) continue
      if(mode==='materials'&&name!=='problem.xml'&&
        (sections.test(name)||rendered.test(name)||resourceName(name)||name.startsWith('tests/')&&testFile.test(name.slice(6)))) continue
      if(((entry.externalFileAttributes>>>16)&0xf000)===0xa000) throw Error('Ссылка в ZIP: '+name)
      if(name.startsWith('tests/')&&testFile.test(name.slice(6))){
        const file=name.slice(6)
        testBytes+=entry.uncompressedSize
        if(tests.files.has(file)||testBytes>4*1024**3||entry.uncompressedSize>512*1024**2)
          throw Error('Слишком большие или повторяющиеся тесты в ZIP.')
        tests.files.set(file,{size:entry.uncompressedSize,crc:entry.crc32})
        continue
      }
      const original=name==='statements/.pdf/russian/problem.pdf'
      const image=resourceName(name)
      if(image){
        if(images.has(name)) throw Error('Повторяется изображение в ZIP: '+name)
        images.add(name)
        imageBytes+=entry.uncompressedSize
        if(imageBytes>64*1024**2||(!resources.has(image)&&resources.size>=250)||entry.uncompressedSize>16*1024**2)
          throw Error('Проверьте размер и имена изображений.')
        const chunks:Buffer[]=[]
        for await(const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk)
        const bytes=Buffer.concat(chunks)
        if(crc32(bytes)!==entry.crc32) throw Error('Повреждено изображение '+image)
        checkImage(bytes)
        if(resources.has(image)&&!resources.get(image)!.equals(bytes)) throw Error('Разные изображения с одним именем: '+image)
        resources.set(image,bytes)
        continue
      }
      if(rendered.test(name)){
        skipped++
        if(!original||pdf||entry.uncompressedSize>16*1024**2) continue
      } else if(!sections.test(name)){
        if(mode==='withoutMaterials'&&name!=='files/statements.ftl'){
          // Count non-standard test paths for checkImportTests without reserving local names.
          if(name.startsWith('tests/')) materials.set(name,{size:entry.uncompressedSize,crc:entry.crc32})
          continue
        }
        materialBytes+=entry.uncompressedSize
        if(materialBytes>4*1024**3) throw Error('Суммарный размер материалов превышает 4 ГиБ.')
        addMaterial(materials,name,{size:entry.uncompressedSize,crc:entry.crc32})
        if(name!=='files/statements.ftl') continue
      }
      total+=entry.uncompressedSize
      if(files.has(name) || files.size>=1000 || total>32*1024**2 || entry.uncompressedSize>16*1024**2)
        throw Error('Повторяющийся или слишком большой файл условия в ZIP.')
      const stream=await zip.openReadStreamPromise(entry)
      const chunks:Buffer[]=[]
      let size=0
      for await(const chunk of stream) {
        size+=chunk.length
        if(size>entry.uncompressedSize) throw Error('Размер файла в архиве не совпадает.')
        chunks.push(chunk)
      }
      const bytes=Buffer.concat(chunks)
      if(crc32(bytes)!==entry.crc32) throw Error('Повреждён файл в ZIP: '+name)
      if(original){
        if(bytes.subarray(0,5).toString()==='%PDF-') pdf=bytes
        continue
      }
      files.set(name,new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n/g,'\n'))
    }
  } finally {zip.close()}
  const xml=files.get('problem.xml')
  if(!xml || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Нет пригодного problem.xml в корне ZIP.')
  const doc=new DOMParser({onError:()=>{throw Error('Повреждён problem.xml.')}}).parseFromString(xml,'application/xml')
  const root=doc.documentElement
  if(root?.tagName!=='problem') throw Error('Не удалось распознать пакет Polygon.')
  const nodes=Array.from(root.children).filter(el=>el.tagName==='judging')
  if(nodes.length>1) throw Error('В problem.xml несколько разделов judging.')
  const judging=nodes[0]
  if(judging)
    tests.judging=new XMLSerializer().serializeToString(judging)
  const revision=Number(root.getAttribute('revision'))||null
  root.removeAttribute('revision')
  const primaryName=root.getAttribute('polydesk-primary')
  root.removeAttribute('polydesk-primary')
  async function catalog(metadata:Record<string,object>,chooseName?:ChooseName,names?:Map<string,string>){
    const placeholder=doc.createElement('judging')
    if(judging) root!.replaceChild(placeholder,judging)
    else root!.appendChild(placeholder)
    const index=await chooseMaterialIndex(materials,metadata,[...images],chooseName,names)
    return {index,xml:new XMLSerializer().serializeToString(root!),entries:materials,zip:path}
  }
  return {files,tests,judging,root,primaryName,materials,images,resources,revision,pdf,skipped,catalog}
}

export async function readPackageMaterials(path:string,revision:number,chooseName?:ChooseName){
  const archive=await scanArchive(path,'materials')
  if(archive.revision!==revision) throw Error('Ревизия архива не совпадает с задачей.')
  return {materials:await archive.catalog({},chooseName),packages:templatePackages(archive.files.get('files/statements.ftl')??'')}
}

async function inspectArchive(path:string,names:Map<string,string>,chooseName?:ChooseName,includeMaterials=true) {
  const {files,tests,judging,root,primaryName,materials,images,resources,revision,pdf,skipped,catalog}=
    await scanArchive(path,includeMaterials?'all':'withoutMaterials')
  const sets=Array.from(judging?.getElementsByTagName('testset')??[])
  const suite=sets.find(x=>x.getAttribute('name')==='tests')??sets[0]
  const languages=[...new Set([...files.keys()].filter(k=>k.includes('/')&&!k.startsWith('files/')).map(k=>k.split('/')[1]))]
  const primary=primaryName||(languages.includes('russian')?'russian':languages[0])
  if(!languages.includes(primary)) throw Error('В пакете не найден исходный текст условия.')
  const properties=(lang:string)=>JSON.parse(files.get('statements/'+lang+'/problem-properties.json')||'{}')
  const prop=properties(primary)
  function translation(lang:string):Translation{
    const meta=properties(lang)
    const file=(k:string)=>files.get('statement-sections/'+lang+'/'+k+'.tex')
    const read=(k:string)=>file(k)??meta[k]
    if(typeof read('legend')!=='string') throw Error('В пакете нет текста условия для '+lang+'.')
    const text:Translation={title:(read('name')??root!.getAttribute('short-name')??'').trim(),
      legend:read('legend'),input:read('input')??'',output:read('output')??'',notes:read('notes')??''}
    for(const k of optional) if(file(k)!==undefined||meta[k]) text[k]=read(k)
    return text
  }
  const {title,legend,input,output,notes,...extra}=translation(primary)
  const translations=Object.fromEntries(languages.filter(l=>l!==primary).map(l=>[l,translation(l)]))
  const section='statement-sections/'+primary+'/'
  const samples=[...files.keys()].filter(k=>k.startsWith(section+'example.')&&!k.endsWith('.a'))
  const pairs=lossless(files.get('statements/'+primary+'/problem-properties.json')??'{}').sampleTests??[]
  const examples=samples.sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).map((k,i)=>{
    if(!files.has(k+'.a')) throw Error('Отсутствует ответ к примеру '+k)
    const input=files.get(k)!,output=files.get(k+'.a')!
    const pair=pairs[i]
    // Section files are normalized to LF, but JSON keeps escaped CRLF and the interaction log.
    const matches=(value:unknown,text:string)=>typeof value==='string'&&value.replace(/\r\n/g,'\n')===text
    return pair&&matches(pair.input,input)&&matches(pair.output,output)?pair:{input,output}
  })
  if(!samples.length) for(const pair of pairs) {
    if(typeof pair.input!=='string'||typeof pair.output!=='string') throw Error('Некорректный пример.')
    examples.push(pair)
  }
  const data:Problem={
    title,
    timeLimitMs:Number(suite?.getElementsByTagName('time-limit')[0]?.textContent??prop.timeLimit),
    memoryLimitMb:Number(suite?.getElementsByTagName('memory-limit')[0]?.textContent??prop.memoryLimit)/1048576,
    legend,input,output,notes,examples
  }
  const packages=templatePackages(files.get('files/statements.ftl')??'')
  if(primary!=='russian'||languages.length>1||Object.keys(extra).length||packages.length) {
    data.book={primary,extra,translations,...(packages.length&&{packages})}
    validateBook(data.book)
  }
  const printSections={inputFile:prop.inputFile||'stdin',outputFile:prop.outputFile||'stdout',
    scoring:extra.scoring??'',interaction:extra.interaction??''}
  if(!Object.values(printSections).every(v=>typeof v==='string')) throw Error('Некорректные разделы PDF в архиве.')
  data.printSections=printSections
  checkFields(data)
  const metadata:Record<string,object>={}
  for(const lang of languages){
    const extra=lossless(files.get('statements/'+lang+'/problem-properties.json')??'{}')
    for(const key of ['name','legend','input','output','notes',...optional,'inputFile','outputFile','timeLimit','memoryLimit','sampleTests']) delete extra[key]
    if(Object.keys(extra).length) metadata[lang]=extra
  }
  if(includeMaterials&&(materials.size||[...images].some(name=>!name.startsWith('statement/resources/'))||Object.keys(metadata).length||
    root.attributes.length||Array.from(root.children).some(el=>el.tagName!=='judging')))
    tests.materials=await catalog(metadata,chooseName,names)
  return {data,pdf,tests,resources,revision,skipped,materialPaths:materials.keys()}
}

// yazl opens paths lazily. Verify the descriptor, not just the earlier directory listing.
async function exportSource(path:string){
  const before=await fs.lstat(path,{bigint:true})
  if(!before.isFile()) throw Error('Нужен обычный файл: '+path)
  const expected=fileStamp(before)
  async function open(){
    const handle=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
    try {
      if(fileStamp(await handle.stat({bigint:true}))!==expected) throw Error('Файл изменился при экспорте: '+path)
      return handle.createReadStream()
    } catch(e){await handle.close();throw e}
  }
  return {size:Number(before.size),open}
}

export async function exportArchive(project:Project,destination:string){
  const p=project.data
  checkFields(p)
  if(p.book) validateBook(p.book)
  const primary=p.book?.primary??'russian'
  const {ZipFile}=require('yazl')
  const zip=new ZipFile()
  const add=(name:string,text:string)=>zip.addBuffer(Buffer.from(text),name)
  const materials=await readMaterials(project.root)
  const custom=materials?.paths.get('files/statements.ftl')
  if(custom){
    const known=templatePackages(await fs.readFile(custom,'utf8'))
    const selected=p.book?.packages??[]
    if(known.some(name=>!selected.includes(name)))
      throw Error('В исходном statements.ftl есть удалённые пакеты. Согласуйте шаблон в polygon/materials с настройками LaTeX.')
    const missing=selected.filter(name=>!known.includes(name))
    if(missing.length){
      const template=await fs.readFile(custom,'utf8')
      const updated=withPackages(template,missing)
      if(updated===template) throw Error('Не удалось добавить пакеты в исходный statements.ftl.')
      add('files/statements.ftl',updated)
      materials!.paths.delete('files/statements.ftl')
    }
  } else if(p.book?.packages?.length){
    const template=await fs.readFile(join(__dirname,'../src/polygon-template/statements.ftl'),'utf8')
    add('files/statements.ftl',withPackages(template,p.book.packages))
  }
  const memory=p.memoryLimitMb*1048576
  const resources=await readResources(project.root)
  const mapped=new Set<string>()
  for(const path of materials?.index.images??[]){
    const name=resourceName(path)!
    const bytes=resources.get(name)
    if(!bytes) throw Error('Не найдено изображение из polygon/files.json: '+name)
    zip.addBuffer(bytes,path)
    mapped.add(name)
  }
  for(const [name,bytes] of resources) if(!mapped.has(name)) zip.addBuffer(bytes,'statement/resources/'+name)
  const tests=await testExport(project.root,p.timeLimitMs,memory)
  const stored=project.original.get('problem.json')
  const sampleTests=stored?lossless(stored.replace(/^\uFEFF/,'')).examples:p.examples
  const translations=Object.entries({[primary]:primaryText(p),...p.book?.translations})
  add('problem.xml',exportManifest(materials?.xml,primary,tests.judging,new Map(translations.map(([lang,t])=>[lang,t.title]))))
  for(const [lang,t] of translations){
    const section='statement-sections/'+lang+'/'
    const {title:name,...parts}=t
    for(const [key,value] of Object.entries({name,...parts})) add(section+key+'.tex',value)
    p.examples.forEach((pair,i)=>{
      const prefix=section+'example.'+String(i+1).padStart(2,'0')
      add(prefix,pair.input)
      add(prefix+'.a',pair.output)
    })
    add('statements/'+lang+'/problem-properties.json',JSON.stringify({...materials?.index.properties[lang],name,...parts,
      inputFile:p.printSections?.inputFile??'stdin',outputFile:p.printSections?.outputFile??'stdout',
      timeLimit:p.timeLimitMs,memoryLimit:memory,sampleTests},null,2))
  }
  const sources=new Map<string,Awaited<ReturnType<typeof exportSource>>>()
  for(const [name,path] of materials?.paths??[]) sources.set(name,await exportSource(path))
  for(const name of tests.files) sources.set('tests/'+name,await exportSource(join(project.root,'tests',name)))
  const temp=destination+'.'+randomUUID()+'.tmp'
  const file=await fs.open(temp,'wx',0o600)
  try {
    zip.on('error',(e:Error)=>zip.outputStream.destroy(e))
    for(const [name,source] of sources){
      zip.addReadStreamLazy(name,{size:source.size},(ready:(error:Error|null,stream?:Readable)=>void)=>{
        source.open().then(stream=>{
          stream.on('error',e=>zip.outputStream.destroy(e))
          ready(null,stream)
        },()=>ready(Error('Не удалось открыть файл при экспорте: '+name)))
      })
    }
    zip.end()
    await pipeline(zip.outputStream,file.createWriteStream())
    // Export checks the existing mapping. A fresh import may choose different local names.
    await inspectArchive(temp,new Map(materials?.index.files.map(f=>[f.path,f.file])))
    await fs.copyFile(temp,destination,fs.constants.COPYFILE_EXCL)
  } finally {await file.close();await fs.unlink(temp).catch(()=>{})}
}
