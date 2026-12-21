import fs = require('node:fs/promises')
import {join} from 'node:path'
import {openPromise} from 'yauzl'
import {crc32} from 'node:zlib'
import {pipeline} from 'node:stream/promises'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'

export type TestPlan={path:string;files:Map<string,{size:number;crc:number}>;judging?:string}
export const testFile=/^\d{1,12}(?:\.a)?$/
const guide=[
  '# Тесты задачи','',
  '01 — вход, 01.a — правильный ответ. Сохраняйте номера, пробелы и переводы строк.',
  'Например, для исправления ответа первого теста измените только 01.a и снова откройте «Тесты».',
  'Не путайте эти данные с примерами условия. Отсутствие ответа отличается от пустого файла.',
  'В judging.xml из Polygon порядок элементов test соответствует номерам, начиная с 1.',
  'Атрибут group ссылается на group name, dependency задаёт зависимость. cmd — исходная команда генерации.',
  'При правке входа с method="generated" обновите и способ генерации перед переносом на сайт.',
  'Приложение не запускает команды и не пересчитывает ответы. ZIP переносит файлы и XML без запуска.',
  ''
].join('\n')

async function entries(root:string){
  const dir=join(root,'tests')
  if(!(await fs.lstat(root)).isDirectory()) throw Error('Ожидалась папка задачи без ссылок.')
  const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e})
  if(!stat) return []
  if(!stat.isDirectory()) throw Error('tests должна быть папкой без ссылок.')
  const result:string[]=[]
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
    if(!testFile.test(entry.name)&&entry.name!=='judging.xml'&&entry.name!=='README.md') continue
    if(!entry.isFile()) throw Error('Нужен обычный файл tests/'+entry.name)
    result.push(entry.name)
  }
  return result
}
export async function testList(root:string){
  return (await entries(root)).filter(n=>/^\d+$/.test(n)).sort((a,b)=>Number(a)-Number(b))
}
export async function testView(root:string,id:string){
  if(!(await testList(root)).includes(id)) throw Error('Тест не найден.')
  async function peek(file:string){
    const handle=await fs.open(join(root,'tests',file),'r')
    try {
      const buf=Buffer.alloc(65537)
      const {bytesRead}=await handle.read(buf)
      return {text:buf.toString('utf8',0,Math.min(bytesRead,65536)),truncated:bytesRead>65536}
    } finally {await handle.close()}
  }
  const input=await peek(id)
  const answer=await peek(id+'.a').catch(e=>{if(e.code!=='ENOENT') throw e;return null})
  return {input,answer}
}

// Only create files owned by this import. Roll back those names on any read or CRC error.
export async function installTests(root:string,plan?:TestPlan,source?:string){
  const copy=source?await entries(source):[]
  if(!plan?.files.size&&!copy.length&&!plan?.judging) return
  const dir=join(root,'tests')
  await fs.mkdir(dir)
  const written:string[]=[]
  async function write(name:string,value:string){
    await fs.writeFile(join(dir,name),value,{flag:'wx'})
    written.push(name)
  }
  try {
    if(source) for(const name of copy){
      await fs.copyFile(join(source,'tests',name),join(dir,name),fs.constants.COPYFILE_EXCL)
      written.push(name)
    }
    if(!copy.includes('README.md')) await write('README.md',guide)
    if(plan?.judging) await write('judging.xml',plan.judging)
    if(!plan?.files.size) return
    const zip=await openPromise(plan.path,{strictFileNames:true,autoClose:false})
    const pending=new Map(plan.files)
    try {
      for await(const entry of zip.eachEntry()){
        if(!entry.fileName.startsWith('tests/')) continue
        const name=entry.fileName.slice(6)
        const expected=pending.get(name)
        if(!testFile.test(name)||!expected) continue
        if(expected.size!==entry.uncompressedSize||expected.crc!==entry.crc32) throw Error('ZIP изменился после просмотра.')
        const stream=await zip.openReadStreamPromise(entry)
        const handle=await fs.open(join(dir,name),'wx')
        written.push(name)
        let size=0,crc=0
        try {
          await pipeline(stream,async function*(chunks){
            for await(const chunk of chunks){
              size+=chunk.length
              if(size>expected.size) throw Error('Неверный размер теста '+name)
              crc=crc32(chunk,crc)
              yield chunk
            }
          },handle.createWriteStream())
        } finally {await handle.close()}
        if(size!==expected.size||crc!==expected.crc) throw Error('Повреждён тест '+name)
        pending.delete(name)
      }
      if(pending.size) throw Error('В ZIP пропали тесты.')
    } finally {zip.close()}
  } catch(e) {
    for(const name of written) await fs.unlink(join(dir,name)).catch(()=>{})
    await fs.rmdir(dir).catch(()=>{})
    throw e
  }
}

export async function testExport(root:string,time:number,memory:number){
  const names=await entries(root)
  const files=names.filter(name=>testFile.test(name))
  const xml=names.includes('judging.xml')?await fs.readFile(join(root,'tests/judging.xml'),'utf8'):
    '<judging><testset name="tests"><time-limit/><memory-limit/></testset></judging>'
  if(Buffer.byteLength(xml)>16*1024**2||/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Проверьте judging.xml.')
  const doc=new DOMParser({onError:()=>{throw Error('Ошибка judging.xml.')}}).parseFromString(xml,'application/xml')
  const node=doc.documentElement
  if(node?.tagName!=='judging') throw Error('Ожидался раздел judging.')
  const sets=Array.from(node.getElementsByTagName('testset'))
  const set=sets.find(s=>s.getAttribute('name')==='tests')??sets[0]
  for(const [name,value] of [['time-limit',time],['memory-limit',memory]] as const){
    const tag=set?.getElementsByTagName(name)[0]
    if(!tag) throw Error('В judging.xml нет '+name)
    if(Number(tag.textContent)!==value) tag.textContent=String(value)
  }
  return {files,judging:new XMLSerializer().serializeToString(node)}
}
