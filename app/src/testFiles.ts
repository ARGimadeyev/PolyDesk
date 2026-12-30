import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {CreatedFiles,readCheckedFile} from './createdFiles'
import {extractFiles,type EntryInfo,type Target} from './zipEntries'
import type {MaterialPlan} from './materials'
import {DOMParser,XMLSerializer,type Element} from '@xmldom/xmldom'

export type TestPlan={script?:string} & (
  | {staged?:false;path:string;files:Map<string,EntryInfo>;materials?:MaterialPlan;judging?:string;digests?:Map<string,string>}
  | {staged:true;path:string;files:Map<string,string>;materials?:MaterialPlan;judging:string})
export const testFile=/^\d{1,12}(?:\.a)?$/
export const testGuide=[
  '# Тесты задачи','',
  '01 — вход, 01.a — правильный ответ. Сохраняйте номера, пробелы и переводы строк.',
  'Например, для исправления ответа первого теста измените только 01.a и снова откройте «Тесты».',
  'Не путайте эти данные с примерами условия. Отсутствие ответа отличается от пустого файла.',
  'Отметки sample="true" по порядку связаны с examples в ../problem.json. Переносите пару вместе с отметкой.',
  'В polydesk-display хранится JSON с необязательными input, output, log и verify. Сохраняйте экранирование XML.',
  'Вводу и выводу открытого примера соответствуют input и output в examples. Журнал log не заменяет ответ .a.',
  'В judging.xml из Polygon порядок элементов test соответствует номерам, начиная с 1.',
  'Атрибут group ссылается на group name, dependency задаёт зависимость. cmd — исходная команда генерации.',
  'Имя группы должно быть уникальным. При замене A на B поменяйте также test group="A" и dependency group="A" на group="B".',
  'В «Тесты» → «Группы» меняются баллы, правила и зависимости. Порядок тестов задаётся в «Тесты».',
  'Перед перестановкой сохраните файлы в IDE. Вместе с номером входа поменяется номер ответа.',
  'После добавления теста сохраните набор, заполните пустой вход в IDE и нажмите «Обновить».',
  'Исключённые пары остаются в подпапках excluded-… и не попадают в экспорт.',
  'При правке входа с method="generated" обновите и способ генерации перед переносом на сайт.',
  'generation.txt — исходный сценарий Polygon на момент импорта. Не исполняется и не отправляется. Для правок используйте cmd в judging.xml.',
  'Приложение не запускает команды и не пересчитывает ответы. ZIP переносит файлы и XML без запуска.',
  ''
].join('\n')

export async function entries(root:string){
  const dir=join(root,'tests')
  if(!(await fs.lstat(root)).isDirectory()) throw Error('Ожидалась папка задачи без ссылок.')
  const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e})
  if(!stat) return []
  if(!stat.isDirectory()) throw Error('tests должна быть папкой без ссылок.')
  const result:string[]=[]
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
    if(!testFile.test(entry.name)&&entry.name!=='judging.xml'&&entry.name!=='README.md'&&entry.name!=='generation.txt') continue
    if(!entry.isFile()) throw Error('Нужен обычный файл tests/'+entry.name)
    result.push(entry.name)
  }
  return result
}
export function inputIds(names:string[]){
  return names.filter(n=>/^\d+$/.test(n)).sort((a,b)=>Number(a)-Number(b)||a.length-b.length)
}
export async function testList(root:string){
  return inputIds(await entries(root))
}
const pageSize=64*1024
export type TestPages={input:number;answer:number}

export async function testView(root:string,id:string,pages?:TestPages){
  if(!(await testList(root)).includes(id)) throw Error('Тест не найден.')
  return readPair(root,id,pages)
}
async function readPair(root:string,id:string,requested:TestPages={input:0,answer:0}){
  if(!requested||[requested.input,requested.answer].some(n=>!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(n*pageSize)))
    throw Error('Неверный номер страницы.')
  async function peek(file:string,index:number){
    const handle=await fs.open(join(root,'tests',file),'r')
    try {
      const {size,mtimeMs}=await handle.stat()
      const pages=Math.max(1,Math.ceil(size/pageSize))
      const page=Math.min(index,pages-1)
      const start=page*pageSize,end=Math.min(size,start+pageSize)
      // Both adjacent pages round the same boundary back to the UTF-8 lead byte.
      const offset=Math.max(0,start-3)
      const buf=Buffer.allocUnsafe(Math.min(size,end+1)-offset)
      const changed=()=>Error('Файл '+file+' изменился во время чтения. Обновите вкладку.')
      for(let pos=0;pos<buf.length;){
        const {bytesRead}=await handle.read(buf,pos,buf.length-pos,offset+pos)
        if(!bytesRead) throw changed()
        pos+=bytesRead
      }
      const after=await handle.stat()
      if(after.size!==size||after.mtimeMs!==mtimeMs) throw changed()
      function boundary(byte:number){
        let i=byte-offset
        if(byte!==size) while(i>0&&i>byte-offset-3&&(buf[i]&0xc0)===0x80) i--
        return i
      }
      return {text:buf.toString('utf8',boundary(start),boundary(end)),page,pages,truncated:end<size}
    } finally {await handle.close()}
  }
  const input=await peek(id,requested.input)
  const answer=await peek(id+'.a',requested.answer).catch(e=>{if(e.code!=='ENOENT') throw e;return null})
  return {input,answer}
}

export async function readJudging(root:string){
  const file=join(root,'tests/judging.xml')
  const bytes=await readCheckedFile(file,16*1024**2,'Проверьте размер judging.xml.')
  const xml=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  if(/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Проверьте judging.xml.')
  return {node:parseJudging(xml),xml}
}

export function parseJudging(xml:string){
  const doc=new DOMParser({onError:()=>{throw Error('Ошибка judging.xml.')}}).parseFromString(xml,'application/xml')
  const node=doc.documentElement
  if(node?.tagName!=='judging') throw Error('Ожидался раздел judging.')
  return node
}

export function inputWidth(set:Element){
  const fields=Array.from(set.children)
  function pattern(name:string){
    const nodes=fields.filter(el=>el.tagName===name)
    if(nodes.length>1) throw Error('В judging.xml повторяется элемент '+name+'.')
    return nodes[0]?.textContent?.trim()
  }
  const input=pattern('input-path-pattern')
  const answer=pattern('answer-path-pattern')
  if(input===undefined&&answer===undefined) return undefined
  const match=input?.match(/^tests\/%(?:0([1-9]|1[0-2]))?d$/)
  if(!match||(answer!==undefined&&answer!==input+'.a'))
    throw Error('Неподдерживаемый шаблон имён файлов в judging.xml.')
  return Number(match[1]??1)
}

function compareJudging(node:Element,ids:string[],warnings:string[]){
  const sets=Array.from(node.children).filter(el=>el.tagName==='testset')
  if(sets.length!==1){
    warnings.push(sets.length?'Сверка пропущена: в judging.xml несколько наборов.':'В judging.xml нет набора testset.')
    return
  }
  const fields=Array.from(sets[0].children)
  for(const name of ['tests','test-count']){
    if(fields.filter(el=>el.tagName===name).length>1){
      warnings.push('Сверка пропущена: в judging.xml повторяется элемент '+name+'.')
      return
    }
  }
  const field=(name:string)=>fields.find(el=>el.tagName===name)
  const tests=field('tests')
  const count=Array.from(tests?.children??[]).filter(el=>el.tagName==='test').length
  const declared=field('test-count')?.textContent?.trim()
  if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)!==count))
    warnings.push('В judging.xml указано test-count = '+declared.slice(0,20)+', элементов test — '+count+'.')
  if(!tests){
    if(ids.length||declared) warnings.push('В judging.xml нет списка tests. Сверка номеров пропущена.')
    return
  }
  let width:number|undefined
  try {width=inputWidth(sets[0])} catch(e){
    warnings.push('Сверка пропущена. '+(e as Error).message)
    return
  }
  // With no pattern only the number is known. Never use XML paths to open files.
  const expectedName=(number:number)=>String(number).padStart(width??1,'0')
  const present=new Set(width?ids:ids.map(id=>String(Number(id))))
  const missing:string[]=[]
  for(let i=1;i<=count;i++) if(!present.has(expectedName(i))) missing.push(expectedName(i))
  const extra=ids.filter(id=>Number(id)<1||Number(id)>count||(width&&id!==expectedName(Number(id))))
  if(missing.length) warnings.push('Нет входов из judging.xml: '+missing.join(', '))
  if(extra.length) warnings.push('Нет в judging.xml: '+extra.join(', '))
}

export async function inspectTests(root:string,selected?:string,fallback=false){
  const names=await entries(root)
  const ids=inputIds(names)
  if(selected!==undefined&&!ids.includes(selected)){
    if(!fallback) throw Error('Тест не найден.')
    selected=undefined
  }
  const id=selected??ids[0]
  const warnings:string[]=[]
  const inputs=new Set(ids)
  const orphan=names.filter(name=>name.endsWith('.a')&&!inputs.has(name.slice(0,-2)))
  if(orphan.length) warnings.push('Ответы без входа: '+orphan.sort().join(', '))
  const duplicates=ids.filter((name,i)=>i>0&&Number(name)===Number(ids[i-1])).map(Number)
  if(duplicates.length) warnings.push('Повторяются номера тестов: '+[...new Set(duplicates)].join(', '))
  if(names.includes('judging.xml')){
    const judging=await readJudging(root).catch(()=>null)
    if(judging) compareJudging(judging.node,ids,warnings)
    else warnings.push('Не удалось прочитать judging.xml. Проверьте XML и размер файла (до 16 МиБ).')
  }
  return {ids,id,warnings,pair:id?await readPair(root,id):undefined}
}

// Validate the full archive in isolation before adding files to a teacher's existing folder.
export async function fillTests<T=void>(root:string,plan:TestPlan,finish?:()=>Promise<T>){
  const temp=await fs.mkdtemp(join(tmpdir(),'polydesk-fill-'))
  const written=new Map<string,string>()
  const dir=join(root,'tests')
  let created=false
  async function stamp(path:string){
    const s=await fs.lstat(path,{bigint:true})
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
  }
  try {
    await installTests(temp,plan)
    await entries(root)
    try {await fs.mkdir(dir);created=true}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
    const local=await entries(root)
    if(local.some(name=>name!=='README.md')) throw Error('В папке tests уже появились данные. Проверьте локальные изменения.')
    for(const name of (await entries(temp)).sort()){
      if(local.includes(name)) continue
      const path=join(dir,name)
      await fs.copyFile(join(temp,'tests',name),path,fs.constants.COPYFILE_EXCL)
      written.set(path,await stamp(path))
    }
    for(const [path,before] of written) if(await stamp(path)!==before) throw Error('Папка тестов изменилась во время импорта.')
    return await finish?.()
  } catch(e) {
    for(const [path,before] of written)
      if(await stamp(path).catch(()=>null)===before) await fs.unlink(path).catch(()=>{})
    if(created) await fs.rmdir(dir).catch(()=>{})
    throw e
  } finally {await fs.rm(temp,{recursive:true,force:true})}
}

// Recheck the staged bytes while copying, before publishing a baseline for them.
export async function installStaged(source:string,target:string,expected:string,written:CreatedFiles,length?:number){
  const input=await fs.open(source,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const changed=()=>Error((length===undefined?'Файл теста':'Материал')+' изменился во время импорта.')
    const stat=await input.stat()
    if(!stat.isFile()||stat.size>512*1024**2||length!==undefined&&stat.size!==length) throw changed()
    const output=await fs.open(target,'wx',0o600)
    const initial=await output.stat({bigint:true})
    const hash=createHash('sha256')
    let size=0
    try {
      for await(const part of input.createReadStream()){
        if((size+=part.length)>stat.size) throw changed()
        hash.update(part)
        await output.writeFile(part)
      }
    } finally {await output.close();await written.track(target,initial)}
    if(size!==stat.size||hash.digest('hex')!==expected) throw changed()
  } finally {await input.close()}
}

// Only create files owned by this import. Roll back those names on any read or CRC error.
export async function installTests(root:string,plan?:TestPlan,source?:string,fillMissing=false){
  const copy=source?await entries(source):[]
  if(!plan?.files.size&&!copy.length&&!plan?.judging) return
  const dir=join(root,'tests')
  if(fillMissing&&plan){await fillTests(root,plan);return}
  await fs.mkdir(dir)
  const written=new CreatedFiles()
  async function rollback(){
    await written.rollback()
    await fs.rmdir(dir).catch(()=>{})
  }
  async function write(name:string,value:string){
    await written.write(join(dir,name),value)
  }
  try {
    if(source) for(const name of copy){
      await fs.copyFile(join(source,'tests',name),join(dir,name),fs.constants.COPYFILE_EXCL)
      await written.track(join(dir,name))
    }
    if(!copy.includes('README.md')) await write('README.md',testGuide)
    if(plan?.script!==undefined) await write('generation.txt',plan.script)
    if(plan?.judging) await write('judging.xml',plan.judging)
    if(!plan?.files.size) return rollback
    if(plan.staged){
      for(const [name,digest] of plan.files){
        if(!testFile.test(name)) throw Error('Неверное имя теста.')
        await installStaged(join(plan.path,name),join(dir,name),digest,written)
      }
      return rollback
    }
    const targets=new Map<string,Target>()
    for(const [name,info] of plan.files){
      if(!testFile.test(name)) throw Error('Неверное имя теста.')
      targets.set('tests/'+name,{...info,path:join(dir,name),
        onDigest:plan.digests?(value:string)=>plan.digests!.set(name,value):undefined})
    }
    await extractFiles(plan.path,targets,written)
    return rollback
  } catch(e) {
    await rollback()
    throw e
  }
}

export async function testExport(root:string,time:number,memory:number){
  const names=await entries(root)
  const files=names.filter(name=>testFile.test(name))
  const node=names.includes('judging.xml')?(await readJudging(root)).node:
    new DOMParser().parseFromString('<judging><testset name="tests"><time-limit/><memory-limit/></testset></judging>','application/xml').documentElement!
  const sets=Array.from(node.getElementsByTagName('testset'))
  const set=sets.find(s=>s.getAttribute('name')==='tests')??sets[0]
  for(const [name,value] of [['time-limit',time],['memory-limit',memory]] as const){
    const tag=set?.getElementsByTagName(name)[0]
    if(!tag) throw Error('В judging.xml нет '+name)
    if(Number(tag.textContent)!==value) tag.textContent=String(value)
  }
  return {files,judging:new XMLSerializer().serializeToString(node)}
}
