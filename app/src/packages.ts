import fs = require('node:fs/promises')
import {randomUUID} from 'node:crypto'
import {dirname,join} from 'node:path'
import {openPromise} from 'yauzl'
import {crc32} from 'node:zlib'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'
import {CreatedFiles} from './createdFiles'
import {extractFiles,type Target} from './zipEntries'
import {polygonFailures,type Polygon,type Remote} from './polygon'
import type {PolygonCache} from './polygonCache'
import {testFile,inputIds,inputWidth,parseJudging,type TestPlan} from './testFiles'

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
export function checkImportTests(plan:TestPlan,count:number,paths:Iterable<string>=plan.materials?.entries.keys()??[]){
  // inspect() also counts nested inputs. These are carried separately, never exposed as editable rows.
  const auxiliary=[...paths].filter(name=>packageInput.test(name))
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
async function inspect(path:string,revision:number,plan?:Extract<TestPlan,{staged?:false}>) {
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  let tests=0,manifest=false,bytesTotal=0
  try {
    if(zip.entryCount>200000) throw Error('Слишком много файлов в архиве.')
    for await(const entry of zip.eachEntry()){
      if(packageInput.test(entry.fileName)) tests++
      if(plan&&entry.fileName.startsWith('tests/')&&testFile.test(entry.fileName.slice(6))){
        const name=entry.fileName.slice(6)
        bytesTotal+=entry.uncompressedSize
        if(plan.files.has(name)||entry.uncompressedSize>512*1024**2||bytesTotal>4*1024**3||
          ((entry.externalFileAttributes>>>16)&0xf000)===0xa000) throw Error('Проверьте файлы тестов в ZIP.')
        plan.files.set(name,{size:entry.uncompressedSize,crc:entry.crc32})
      }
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
      if(plan){
        const nodes=Array.from(root.children).filter(el=>el.tagName==='judging')
        if(nodes.length!==1) throw Error('Проверьте раздел judging в пакете.')
        plan.judging=new XMLSerializer().serializeToString(nodes[0])
      }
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
      let size=0
      for(;;){
        const {done,value}=await reader.read()
        if(done) break
        if((size+=value.length)>9*1024**3){await reader.cancel();throw Error('Размер ZIP превышает 9 ГиБ.')}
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

type PackageReader=Pick<Polygon,'progress'|'packageInfo'|'downloadPackage'>

// A package is immutable, but the user's working copy need not match it.
export async function currentPackage(api:PackageReader,remote:Remote,root:string,cache?:PolygonCache){
  if(remote.modified!==false||remote.revision!==remote.working||remote.revision<=0) return
  api.progress?.step('Поиск актуального ZIP')
  const file=join(root,'package.zip')
  try {
    const plan=await api.packageInfo(remote)
    if(plan.revision!==remote.revision) return
    const key='zip/'+plan.id+'/'+plan.type
    const invalidate=async()=>cache?.discard(key)
    if(await cache?.restore(key,file)){
      api.progress?.step('Проверка ZIP из кеша')
      return {file,count:await inspect(file,plan.revision),invalidate}
    }
    api.progress?.step('Загрузка ZIP с тестами')
    const count=await api.downloadPackage(plan,file)
    await cache?.save(key,file)
    return {file,count,invalidate}
  } catch(error){
    api.progress?.check()
    const status=polygonFailures(error).at(-1)?.status
    if(remote.access!=='OWNER'||!(error instanceof NoPackageError||status===404||status===410||status!==undefined&&status>=500&&status<=504)) throw error
    api.progress?.step('Нет доступного ZIP · чтение через API')
  }
}

// Do not parse statements, PDFs, programs or resources for a tests-only action.
export async function packagePairs(file:string,revision:number,dir:string,width:number,
  tests:{index:number}[],answers:boolean,progress?:Polygon['progress']){
  const plan:Extract<TestPlan,{staged?:false}>={path:file,files:new Map()}
  await inspect(file,revision,plan)
  const ids=inputIds([...plan.files.keys()])
  checkImportTests(plan,ids.length)
  if(ids.length!==tests.length||tests.some((t,i)=>t.index!==i+1)||
    ids.some(id=>plan.files.has(id+'.a')!==answers)) throw Error('Набор входов и ответов в ZIP не совпадает с Polygon.')
  const targets=new Map<string,Target>()
  let count=0
  const completed=new Set<number>()
  for(const [i,id] of ids.entries()){
    for(const suffix of answers?['','.a']:['']){
      targets.set('tests/'+id+suffix,{...plan.files.get(id+suffix)!,
        path:join(dir,String(i+1).padStart(width,'0')+suffix),beforeOpen:async()=>progress?.check(),
        onDigest:()=>{
          if(answers&&!completed.has(i)){completed.add(i);return}
          count++
          if(count===ids.length||count%Math.max(1,Math.floor(ids.length/500))===0)
            progress?.step('Распаковка тестов',count,ids.length)
        }})
    }
  }
  await extractFiles(file,targets,new CreatedFiles())
  return plan.judging!
}
