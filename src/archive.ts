import {templatePackages,withPackages} from './texPackages'
import {openPromise} from 'yauzl'
import {checkImage,imageName,readResources,type Resources} from './resources'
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
const pick=/^(?:problem\.xml|statements\/[a-z][a-z0-9_-]*\/problem-properties\.json|statement-sections\/[a-z][a-z0-9_-]*\/(?:(?:name|legend|input|output|notes|scoring|interaction|tutorial)\.tex|example\.\d+(?:\.a)?))$/

// Only read allowlisted sections and the original PDF. No path supplied by the ZIP is used on disk.
export async function readArchive(path:string) {
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  const files=new Map<string,string>()
  const resources:Resources=new Map()
  let imageBytes=0
  let pdf:Buffer|undefined
  const tests:TestPlan={path,files:new Map()}
  let testBytes=0
  let total=0
  try {
    if(zip.entryCount>200000) throw Error('Слишком много записей в ZIP.')
    for await(const entry of zip.eachEntry()) {
      const name=entry.fileName
      if(name.startsWith('tests/')&&testFile.test(name.slice(6))){
        const file=name.slice(6)
        testBytes+=entry.uncompressedSize
        if(tests.files.has(file)||testBytes>4*1024**3||entry.uncompressedSize>512*1024**2)
          throw Error('Слишком большие или повторяющиеся тесты в ZIP.')
        tests.files.set(file,{size:entry.uncompressedSize,crc:entry.crc32})
        continue
      }
      const original=name==='statements/.pdf/russian/problem.pdf'
      const image=/^(?:statement\/resources|(?:statements|statement-sections)\/(?:\.?resources|[a-z][a-z0-9_-]*))\/([^/]+)$/.exec(name)?.[1]
      if(image&&imageName.test(image)){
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
      if(original ? pdf || entry.uncompressedSize>16*1024**2 : name!=='files/statements.ftl'&&!pick.test(name)) continue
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
  const judging=root.getElementsByTagName('judging')[0]
  if(judging&&(tests.files.size||judging.getElementsByTagName('test').length||judging.getElementsByTagName('group').length))
    tests.judging=new XMLSerializer().serializeToString(judging)
  const sets=Array.from(root.getElementsByTagName('judging')[0]?.getElementsByTagName('testset')??[])
  const suite=sets.find(x=>x.getAttribute('name')==='tests')??sets[0]
  const languages=[...new Set([...files.keys()].filter(k=>k.includes('/')&&!k.startsWith('files/')).map(k=>k.split('/')[1]))]
  const primary=root.getAttribute('polydesk-primary')||(languages.includes('russian')?'russian':languages[0])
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
  const examples=samples.sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).map(k=>{
    if(!files.has(k+'.a')) throw Error('Отсутствует ответ к примеру '+k)
    return {input:files.get(k)!,output:files.get(k+'.a')!}
  })
  if(!samples.length) for(const pair of prop.sampleTests??[]) {
    if(typeof pair.input!=='string'||typeof pair.output!=='string') throw Error('Некорректный пример.')
    examples.push({input:pair.input,output:pair.output})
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
  return {data,pdf,tests,resources,revision:Number(root.getAttribute('revision'))||null}
}

export async function exportArchive(project:Project,destination:string){
  const p=project.data
  checkFields(p)
  if(p.book) validateBook(p.book)
  const primary=p.book?.primary??'russian'
  const {ZipFile}=require('yazl')
  const zip=new ZipFile()
  const add=(name:string,text:string)=>zip.addBuffer(Buffer.from(text),name)
  if(p.book?.packages?.length){
    const template=await fs.readFile(join(__dirname,'../src/polygon-template/statements.ftl'),'utf8')
    add('files/statements.ftl',withPackages(template,p.book.packages))
  }
  const memory=p.memoryLimitMb*1048576
  for(const [name,bytes] of await readResources(project.root)) zip.addBuffer(bytes,'statement/resources/'+name)
  const tests=await testExport(project.root,p.timeLimitMs,memory)
  add('problem.xml','<problem polydesk-primary="'+primary+'">'+tests.judging+'</problem>')
  for(const [lang,t] of Object.entries({[primary]:primaryText(p),...p.book?.translations})){
    const section='statement-sections/'+lang+'/'
    const {title:name,...parts}=t
    for(const [key,value] of Object.entries({name,...parts})) add(section+key+'.tex',value)
    p.examples.forEach((pair,i)=>{
      const prefix=section+'example.'+String(i+1).padStart(2,'0')
      add(prefix,pair.input)
      add(prefix+'.a',pair.output)
    })
    add('statements/'+lang+'/problem-properties.json',JSON.stringify({name,...parts,
      inputFile:p.printSections?.inputFile??'stdin',outputFile:p.printSections?.outputFile??'stdout',
      timeLimit:p.timeLimitMs,memoryLimit:memory,sampleTests:p.examples},null,2))
  }
  const temp=destination+'.'+randomUUID()+'.tmp'
  const file=await fs.open(temp,'wx',0o600)
  try {
    zip.on('error',(e:Error)=>zip.outputStream.destroy(e))
    for(const name of tests.files) zip.addFile(join(project.root,'tests',name),'tests/'+name)
    zip.end()
    await pipeline(zip.outputStream,file.createWriteStream())
    await readArchive(temp)
    await fs.copyFile(temp,destination,fs.constants.COPYFILE_EXCL)
  } finally {await file.close();await fs.unlink(temp).catch(()=>{})}
}
