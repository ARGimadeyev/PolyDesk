import {openPromise} from 'yauzl'
import {DOMParser} from '@xmldom/xmldom'
import {crc32} from 'node:zlib'
import {checkFields, type Problem} from './model'

const section='statement-sections/russian/'
const props='statements/russian/problem-properties.json'
const pick=/^(?:problem\.xml|statements\/russian\/problem-properties\.json|statement-sections\/russian\/(?:(?:name|legend|input|output|notes|scoring|interaction)\.tex|example\.\d+(?:\.a)?))$/

// Only read allowlisted sections and the original PDF. No path supplied by the ZIP is used on disk.
export async function readArchive(path:string) {
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  const files=new Map<string,string>()
  let pdf:Buffer|undefined
  let total=0
  try {
    if(zip.entryCount>200000) throw Error('Слишком много записей в ZIP.')
    for await(const entry of zip.eachEntry()) {
      const name=entry.fileName
      const original=name==='statements/.pdf/russian/problem.pdf'
      if(original ? pdf || entry.uncompressedSize>16*1024**2 : !pick.test(name)) continue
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
  const sets=Array.from(root.getElementsByTagName('judging')[0]?.getElementsByTagName('testset')??[])
  const suite=sets.find(x=>x.getAttribute('name')==='tests')??sets[0]
  const prop=JSON.parse(files.get(props) || '{}')
  const read=(key:string)=>files.get(section+key+'.tex')??prop[key]
  if(typeof read('legend')!=='string') throw Error('В пакете не найден русский исходный текст условия.')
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
    title:(read('name')??root.getAttribute('short-name')??'').trim(),
    timeLimitMs:Number(suite?.getElementsByTagName('time-limit')[0]?.textContent??prop.timeLimit),
    memoryLimitMb:Number(suite?.getElementsByTagName('memory-limit')[0]?.textContent??prop.memoryLimit)/1048576,
    legend:read('legend'),input:read('input')??'',output:read('output')??'',notes:read('notes')??'',examples
  }
  const printSections={inputFile:prop.inputFile||'stdin',outputFile:prop.outputFile||'stdout',
    scoring:read('scoring')??'',interaction:read('interaction')??''}
  if(!Object.values(printSections).every(v=>typeof v==='string')) throw Error('Некорректные разделы PDF в архиве.')
  data.printSections=printSections
  checkFields(data)
  return {data,pdf,revision:Number(root.getAttribute('revision'))||null}
}
