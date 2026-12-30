import {lossless} from './lossless'
import fs = require('node:fs/promises')
import {join} from 'node:path'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'
import {CreatedFiles,readCheckedFile} from './createdFiles'
import {extractFiles,type EntryInfo,type Target} from './zipEntries'
import {imageName} from './resources'
import {installStaged,parseJudging,testFile,type TestPlan} from './testFiles'

export type MaterialFile={path:string;file:string;kind?:string;polygon?:object}
type Index={
  files:MaterialFile[]
  properties:Record<string,object>
  images:string[]
  workingCopy?:{commands:{index:number;position:number;scriptLine:string}[];script:string;[key:string]:unknown}
}
export type MaterialPlan={index:Index;xml:string} & (
  | {staged?:false;entries:Map<string,EntryInfo>;zip:string}
  | {staged:true;entries:Map<string,{source:string;size:number;hash:string}>})
export const sections=/^(?:problem\.xml|statements\/[a-z][a-z0-9_-]*\/problem-properties\.json|statement-sections\/[a-z][a-z0-9_-]*\/(?:(?:name|legend|input|output|notes|scoring|interaction|tutorial)\.tex|example\.\d+(?:\.a)?))$/
export function resourceName(path:string){
  const name=/^(?:statement\/resources|(?:statements|statement-sections)\/(?:\.?resources|[a-z][a-z0-9_-]*))\/([^/]+)$/.exec(path)?.[1]
  return name&&imageName.test(name)?name:undefined
}
export const rendered=/^statements\/(?:\.(?:pdf|html)\/|[^/]+\/(?:problem|tutorial)\.(?:html?|pdf)$)/
export const guide=[
  '# Дополнительные материалы Polygon','',
  'files.json: для каждой записи files[] поле path — путь в ZIP, file — относительный путь в materials/.',
  'Обязательны files (массив), properties (объект) и images (массив). Порядок файлов свободный.',
  'Для solutions/main.cpp используйте file = solutions/main.cpp или, например, solutions/slow.cpp.',
  'Оставьте старые имена вроде 000001-main.cpp без изменений. Не удаляйте неизвестные поля.',
  'Разделяйте подпапки знаком /. Не используйте .., абсолютные пути и служебные имена ОС.',
  'Имена могут повторяться в разных подпапках. В одной папке учитывайте регистр и форму Unicode.',
  'Если массив files пуст, папка materials/ может отсутствовать после переноса.',
  'В materials/ храните исходные байты, без ссылок. Не заменяйте чужие файлы.',
  'Например, для правки solutions/main.cpp найдите его path и измените только соответствующий file.',
  'В problem.xml сохранены назначения и типы файлов. Пути в XML относятся к ZIP, а не к этой папке.',
  'Вместо <judging/> при экспорте подставляется актуальный tests/judging.xml и лимиты задачи.',
  'properties — дополнительные поля по языкам, images — исходные пути изображений из statement/resources.',
  'После импорта через API kind задаёт категорию файла, polygon хранит исходные поля Polygon.',
  'workingCopy — необязательный снимок при импорте. Сохраняйте его при правках в IDE.',
  'В нём script — текст сценария tests, commands — команды в порядке тестов. Не запускайте сценарий.',
  'В commands поле index — исходный номер Polygon, position — позиция с 1 при импорте, scriptLine — команда.',
  'После изменения набора используйте текущие cmd из tests/judging.xml.',
  'Не запускайте незнакомые программы. Не добавляйте ссылки и посторонние файлы в список экспорта.',''
].join('\n')
export const limit=16*1024**2
function invalid(reason=''){return Error('Проверьте список материалов polygon/files.json и имена файлов.'+(reason?' '+reason:''))}
export function safeMaterialPath(path:string){
  return typeof path==='string'&&path.length<=1024&&!path.split('/').some(part=>!part||/[. ]$|[\\:\x00-\x1f\ud800-\udfff\u007f\u202a-\u202e\u2066-\u2069"*?<>|]/u.test(part)||
    /^(?:con|nul|prn|aux|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part)||/^\.(?:git|vscode|idea|hg|svn)$/i.test(part))
}
function checkPath(path:string){
  if(!safeMaterialPath(path)) throw invalid('Опасный или неверный путь '+JSON.stringify(typeof path==='string'?path.slice(0,1024):null))
}
export function addMaterial(entries:Map<string,EntryInfo>,path:string,info:EntryInfo){
  checkPath(path)
  if(entries.has(path)||info.size>512*1024**2||entries.size>=50000) throw invalid()
  entries.set(path,info)
}
export function nameKey(value:string){
  return value.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC')
}
export function localName(file:string){
  return typeof file==='string'&&safeMaterialPath(file)&&!file.includes('/')&&Buffer.byteLength(file)<=255
}
export function localPath(file:string){
  return safeMaterialPath(file)&&file.split('/').every(part=>Buffer.byteLength(part)<=255)
}
export function inFolder(path:string,name:string){
  return path.slice(0,path.lastIndexOf('/')+1)+name
}

// Reserve files and their parent directories separately. A file cannot also be a directory.
class MaterialPaths {
  private files=new Map<string,string>()
  private folders=new Map<string,string>()
  reserve({path,file}:MaterialFile){
    const key=nameKey(file)
    const parents:string[]=[]
    for(let i=key.indexOf('/');i>=0;i=key.indexOf('/',i+1)){
      const parent=key.slice(0,i)
      if(this.files.has(parent)) return this.files.get(parent)
      parents.push(parent)
    }
    const other=this.files.get(key)??this.folders.get(key)
    if(other) return other
    for(const parent of parents) this.folders.set(parent,path)
    this.files.set(key,path)
  }
}

// Walk only registered ancestors. Neither recursive mkdir nor lstat of the leaf
// alone excludes a link in an intermediate component.
export async function materialFolder(base:string,file:string,created?:string[],checked?:Set<string>){
  if(!localPath(file)) throw invalid('Недопустимый путь '+file)
  let dir=base
  for(const part of file.split('/').slice(0,-1)){
    dir=join(dir,part)
    if(checked?.has(dir)) continue
    const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e})
    if(!stat&&created){
      await fs.mkdir(dir)
      created.push(dir)
    } else if(!stat?.isDirectory()) throw invalid('Нужна папка без ссылок: '+dir)
    checked?.add(dir)
  }
  return dir
}

// A case-sensitive disk can hold several directories that would merge on another OS.
// Follow only matching components, including names outside the index.
export async function materialConflict(base:string,file:string,replace:boolean){
  if(!localPath(file)) throw invalid('Недопустимый путь '+file)
  let parents=[base]
  const parts=file.split('/')
  for(const [i,part] of parts.entries()){
    const next:string[]=[],key=nameKey(part)
    for(const dir of parents){
      for(const entry of await fs.readdir(dir,{withFileTypes:true})){
        if(nameKey(entry.name)!==key) continue
        const path=join(dir,entry.name)
        if(i===parts.length-1){
          if(!replace||path!==join(base,file)) return 'Путь занят на диске: '+path
        } else if(!entry.isDirectory()) return 'Нужна папка без ссылок: '+path
        else next.push(path)
      }
    }
    parents=next
    if(!parents.length) break
  }
}

export type NameConflict=MaterialFile & {reason:string}
export type ChooseName=(conflict:NameConflict)=>Promise<string|undefined>
export class MaterialConflicts extends Error {
  constructor(readonly conflicts:NameConflict[]){
    super('Выберите другие имена файлов: '+conflicts.slice(0,10).map(c=>c.path+' — '+c.reason).join('; '))
  }
}
export async function chooseMaterialIndex(entries:ReadonlyMap<string,unknown>,properties:Index['properties'],images:string[],
  chooseName?:ChooseName,names=new Map<string,string>()){
  for(;;){
    try {return materialIndex(entries,properties,images,names)}
    catch(error){
      if(!(error instanceof MaterialConflicts)||!chooseName) throw error
      for(const conflict of error.conflicts){
        const file=await chooseName(conflict)
        if(file===undefined) throw Error('Импорт отменён.')
        names.set(conflict.path,file.includes('/')?file:inFolder(conflict.file,file))
      }
    }
  }
}
export function materialIndex(entries:ReadonlyMap<string,unknown>,properties:Index['properties'],images:string[],names=new Map<string,string>()):Index{
  const used=new MaterialPaths(),conflicts:NameConflict[]=[]
  const files=Array.from(entries.keys(),path=>({path,file:names.get(path)??path}))
  // A suggested replacement cannot displace another entry's original path.
  function reserve(item:MaterialFile){
    if(!localPath(item.file)){
      conflicts.push({...item,reason:'Недопустимый путь файла.'})
      return
    }
    const other=used.reserve(item)
    if(other) conflicts.push({...item,reason:'Путь конфликтует с '+other})
  }
  for(const item of files) if(!names.has(item.path)) reserve(item)
  for(const item of files) if(names.has(item.path)) reserve(item)
  if(conflicts.length) throw new MaterialConflicts(conflicts)
  const index={files,properties,images}
  validate(index)
  return index
}
export function validate(index:Index){
  if(!index||!Array.isArray(index.files)||index.files.length>50000||!Array.isArray(index.images)||
    !index.properties||typeof index.properties!=='object'||Array.isArray(index.properties)) throw invalid()
  const names=new MaterialPaths(),paths=new Set<string>()
  for(const path of index.images){
    if(!resourceName(path)||paths.has(path)) throw invalid()
    paths.add(path)
  }
  for(const [i,item] of index.files.entries()){
    if(!item||typeof item.file!=='string') throw invalid('Нужно имя file в files['+i+'].')
    const {path,file}=item
    if(!path||typeof path!=='string') throw invalid('Нужен path для '+file.slice(0,107))
    checkPath(path)
    checkPath(file)
    if(!localPath(file)) throw invalid('Недопустимый путь file для '+path+': '+file)
    if(names.reserve(item)) throw invalid('Неоднозначное имя материала '+file+' для '+path)
    if(paths.has(path)) throw invalid('Неоднозначный путь '+path)
    if(sections.test(path)||resourceName(path)||rendered.test(path)||
       (path.startsWith('tests/')&&testFile.test(path.slice(6)))) throw invalid('Путь занят разделом задачи: '+path)
    paths.add(path)
  }
}
export function parseManifest(xml:string){
  if(/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Недопустимый polygon/problem.xml.')
  const doc=new DOMParser({onError:()=>{throw Error('Повреждён polygon/problem.xml.')}}).parseFromString(xml,'application/xml')
  const root=doc.documentElement
  if(root?.tagName!=='problem'||Array.from(root.children).filter(el=>el.tagName==='judging').length!==1)
    throw Error('В polygon/problem.xml нужен один раздел judging.')
  return root
}
export function exportManifest(xml:string|undefined,primary:string,judging:string,titles:Map<string,string>){
  const root=parseManifest(xml??'<problem><judging/></problem>')
  root.removeAttribute('revision')
  root.setAttribute('polydesk-primary',primary)
  const placeholder=Array.from(root.children).find(el=>el.tagName==='judging')!
  root.replaceChild(root.ownerDocument!.importNode(parseJudging(judging),true),placeholder)
  const names=Array.from(root.children).find(el=>el.tagName==='names')
  for(const el of Array.from(names?.children??[])){
    const title=titles.get(el.getAttribute('language')??'')
    if(title&&el.tagName==='name') el.setAttribute('value',title)
  }
  return new XMLSerializer().serializeToString(root)
}
async function ordinary(path:string,max:number){
  const stat=await fs.lstat(path)
  if(!stat.isFile()||stat.nlink!==1||stat.size>max) throw Error('Нужен обычный файл допустимого размера: '+path)
  return stat.size
}
async function text(path:string){
  const bytes=await readCheckedFile(path,limit,'Превышен допустимый размер файла: '+path)
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes)
}
export async function readMaterials(root:string){
  const dir=join(root,'polygon')
  const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e})
  if(!stat) return
  if(!stat.isDirectory()) throw invalid('Нужна папка polygon без ссылок.')
  const raw=await text(join(dir,'files.json'))
  const index:Index=lossless(raw)
  validate(index)
  // Git and file-only archives omit empty directories.
  const folder=await fs.lstat(join(dir,'materials')).catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=='ENOENT') throw error
    return undefined
  })
  if(folder ? !folder.isDirectory() : index.files.length>0) throw invalid('Нужна папка polygon/materials без ссылок.')
  const xml=await text(join(dir,'problem.xml'))
  const manifest=parseManifest(xml)
  const paths=new Map<string,string>(),checked=new Set<string>()
  let total=0
  for(const {file,path} of index.files){
    const source=join(dir,'materials',file)
    try {
      await materialFolder(join(dir,'materials'),file,undefined,checked)
      total+=await ordinary(source,path==='files/statements.ftl'?limit:512*1024**2)
    } catch(e){
      throw Error('Материал '+path+' → polygon/materials/'+file+': '+(e instanceof Error?e.message:String(e)),{cause:e})
    }
    if(total>4*1024**3) throw invalid()
    paths.set(path,source)
  }
  return {index,xml,manifest,paths,raw,total,missingFolder:!folder,guide:await text(join(dir,'README.md')).catch(e=>{if(e.code!=='ENOENT') throw e;return guide})}
}

export async function installMaterials(root:string,plan?:TestPlan,source?:string){
  const copy=source?await readMaterials(source):undefined
  const prepared=plan?.materials
  const material=copy??prepared
  if(!material) return
  const {index,xml}=material
  validate(index)
  parseManifest(xml)
  const raw=copy?.raw??JSON.stringify(index,null,2)+'\n'
  if(Buffer.byteLength(raw)>limit||Buffer.byteLength(xml)>limit) throw invalid()
  const dir=join(root,'polygon'),files=join(dir,'materials')
  const created=new CreatedFiles()
  const dirs:string[]=[]
  async function rollback(){
    await created.rollback()
    for(const path of dirs.slice().reverse()) await fs.rmdir(path).catch(()=>{})
  }
  try {
    for(const path of [dir,files]){
      await fs.mkdir(path)
      dirs.push(path)
    }
    for(const [name,value] of [['files.json',raw],['problem.xml',xml],['README.md',copy?.guide??guide]]){
      const path=join(dir,name)
      await created.write(path,value)
    }
    const targets=new Map<string,Target>()
    for(const {file,path} of index.files){
      const dest=join(files,file)
      if(copy){
        await materialFolder(files,file,dirs)
        await materialFolder(join(source!,'polygon/materials'),file)
        await fs.copyFile(copy.paths.get(path)!,dest,fs.constants.COPYFILE_EXCL)
        await created.track(dest)
      } else if(prepared?.staged){
        const entry=prepared.entries.get(path)
        if(!entry) throw invalid('Не получен файл '+path)
        await materialFolder(files,file,dirs)
        await installStaged(entry.source,dest,entry.hash,created,entry.size)
      } else targets.set(path,{...prepared!.entries.get(path)!,path:dest,
        beforeOpen:async()=>{await materialFolder(files,file,dirs)}})
    }
    if(!copy&&prepared&&!prepared.staged) await extractFiles(prepared.zip,targets,created)
    return rollback
  } catch(e){await rollback();throw e}
}
