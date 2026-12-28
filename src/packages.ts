import fs = require('node:fs/promises')
import {randomUUID} from 'node:crypto'
import {dirname,join} from 'node:path'
import {openPromise} from 'yauzl'
import {crc32} from 'node:zlib'
import {DOMParser} from '@xmldom/xmldom'
import {inputIds,inputWidth,parseJudging,type TestPlan} from './testFiles'

type Package={id:number;revision:number;state:string;type:string}
type Summary={accessType?:string;revision:number;workingCopyRevision?:number;modified:boolean}
export class NoPackageError extends Error {
  constructor(readonly owner:boolean){
    super('Нет готового пакета с тестами. Соберите полный пакет в Polygon и повторите поиск.')
  }
}

export function readyPackage(items:Package[],problem:Summary) {
  const ready=items.filter(p=>p.state==='READY' && ['linux','windows'].includes(p.type.toLowerCase()) &&
    Number.isSafeInteger(p.id)&&p.id>0&&Number.isSafeInteger(p.revision)&&p.revision>0)
  const pkg=ready.sort((a,b)=>b.revision-a.revision || a.type.localeCompare(b.type) || b.id-a.id)[0]
  if(!pkg) throw new NoPackageError(problem.accessType==='OWNER')
  const working=problem.workingCopyRevision
  const type=pkg.type.toLowerCase()
  const detail=[
    'ZIP r'+pkg.revision+' · Рабочая копия '+(working?'r'+working:'неизвестна')+' · Последняя ревизия r'+problem.revision,
    'В архиве будут тесты и материалы пакета.'+(type==='windows'?' Внутри также могут быть программы для Windows.':''),
    pkg.revision<(working??0)?'Пакет старее рабочей копии.':pkg.revision<problem.revision?'Пакет старее последней ревизии.':'',
    problem.modified?'Незавершённые изменения рабочей копии в архив не входят.':'',
    'ZIP сохранится отдельно. Открытая задача не изменится.'
  ].filter(Boolean).join('\n')
  return {id:pkg.id,revision:pkg.revision,type,detail}
}

const packageInput=/^tests\/(?:[^/]+\/)*\d+(?:\.in)?$/

// The standalone ZIP may use other paths. An editable import must account for every input.
export function checkImportTests(plan:TestPlan,count:number){
  // inspect() also counts nested inputs. These are carried separately, never exposed as editable rows.
  const auxiliary=[...plan.materials?.entries.keys()??[]].filter(name=>packageInput.test(name))
  count-=auxiliary.length
  const files=[...plan.files.keys()]
  const ids=inputIds(files)
  const sets=plan.judging?Array.from(parseJudging(plan.judging).children).filter(el=>el.tagName==='testset'):[]
  if(sets.length!==1||!ids.length||ids.length!==count)
    throw Error('Для импорта нужен один набор тестов с числовыми входами в tests/. Скачайте ZIP отдельно и проверьте его содержимое.')
  const set=sets[0],width=inputWidth(set)
  const sections=Array.from(set.children)
  const lists=sections.filter(el=>el.tagName==='tests')
  const counts=sections.filter(el=>el.tagName==='test-count')
  if(lists.length>1||counts.length>1||
    (counts.length&&Number(counts[0].textContent)!==count)||
    (lists.length&&Array.from(lists[0].children).filter(el=>el.tagName==='test').length!==count)||
    ids.some((id,i)=>Number(id)!==i+1||(width&&id!==String(i+1).padStart(width,'0')))||
    files.some(name=>name.endsWith('.a')&&!plan.files.has(name.slice(0,-2))))
    throw Error('Набор тестов в ZIP неполный или номера входов не совпадают с problem.xml. Проверьте пакет в Polygon.')
}

export async function keepPackage(file:string,root:string,id:number,revision:number){
  const stem='polygon-'+id+'-r'+revision
  for(let n=1;n<=1000;n++){
    const name=stem+(n===1?'':'-'+n)+'.zip'
    try {
      await fs.copyFile(file,join(root,name),fs.constants.COPYFILE_EXCL)
      return name
    } catch(e) {if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
  }
  throw Error('Не удалось подобрать имя исходного ZIP.')
}

// Inspect the directory and manifest only. No executable or test is extracted.
async function inspect(path:string,revision:number) {
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  let tests=0,manifest=false
  try {
    if(zip.entryCount>200000) throw Error('Слишком много файлов в архиве.')
    for await(const entry of zip.eachEntry()){
      if(packageInput.test(entry.fileName)) tests++
      if(entry.fileName!=='problem.xml') continue
      if(manifest||entry.uncompressedSize>16*1024**2) throw Error('Некорректный problem.xml.')
      const chunks:Buffer[]=[]
      for await(const part of await zip.openReadStreamPromise(entry)) chunks.push(part)
      const bytes=Buffer.concat(chunks)
      const xml=bytes.toString('utf8')
      if(crc32(bytes)!==entry.crc32 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Некорректный problem.xml.')
      const root=new DOMParser({onError:()=>{throw Error('Ошибка XML.')}}).parseFromString(xml,'application/xml').documentElement
      if(root?.tagName!=='problem'||Number(root.getAttribute('revision'))!==revision)
        throw Error('Ревизия архива не совпадает с выбранной.')
      manifest=true
    }
  } finally {zip.close()}
  if(!tests||!manifest) throw Error('В ZIP нет problem.xml или файлов тестов в tests/.')
  return tests
}

export async function savePackage(response:Response,destination:string,revision:number){
  if(!response.ok||!response.body||response.headers.get('content-type')?.includes('json'))
    throw Error('Polygon не вернул ZIP. Проверьте доступ и наличие полного пакета.')
  const temp=join(dirname(destination),'.polydesk-'+randomUUID()+'.part')
  const file=await fs.open(temp,'wx',0o600)
  try {
    try {
      const reader=response.body.getReader()
      for(;;){
        const {done,value}=await reader.read()
        if(done) break
        await file.writeFile(value)
      }
    } finally {await file.close()}
    const count=await inspect(temp,revision)
    await fs.copyFile(temp,destination,fs.constants.COPYFILE_EXCL)
    return count
  } catch(e) {
    if((e as NodeJS.ErrnoException).code==='EEXIST') throw Error('Такой файл уже есть. Укажите новое имя.')
    throw e
  } finally {await fs.unlink(temp).catch(()=>{})}
}
