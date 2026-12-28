import {lossless} from './lossless'
import fs = require('node:fs/promises')
import {join} from 'node:path'
import {DOMParser,XMLSerializer} from '@xmldom/xmldom'
import {CreatedFiles,readCheckedFile} from './createdFiles'
import {extractFiles,type EntryInfo,type Target} from './zipEntries'
import {imageName} from './resources'
import {parseJudging,testFile,type TestPlan} from './testFiles'

export type MaterialFile={path:string;file:string}
type Index={files:MaterialFile[];properties:Record<string,object>;images:string[]}
export type MaterialPlan={index:Index;xml:string;entries:Map<string,EntryInfo>}
export const sections=/^(?:problem\.xml|statements\/[a-z][a-z0-9_-]*\/problem-properties\.json|statement-sections\/[a-z][a-z0-9_-]*\/(?:(?:name|legend|input|output|notes|scoring|interaction|tutorial)\.tex|example\.\d+(?:\.a)?))$/
export function resourceName(path:string){
  const name=/^(?:statement\/resources|(?:statements|statement-sections)\/(?:\.?resources|[a-z][a-z0-9_-]*))\/([^/]+)$/.exec(path)?.[1]
  return name&&imageName.test(name)?name:undefined
}
export const rendered=/^statements\/(?:\.(?:pdf|html)\/|[^/]+\/(?:problem|tutorial)\.(?:html?|pdf)$)/
export const guide=[
  '# Дополнительные материалы Polygon','',
  'files.json: для каждой записи files[] поле path — путь в ZIP, file — имя в materials/.',
  'Обязательны files (массив), properties (объект) и images (массив). Порядок файлов свободный.',
  'Для solutions/main.cpp используйте file = main.cpp или выбранное имя, например slow.cpp.',
  'Оставьте старые имена вроде 000001-main.cpp без изменений. Не удаляйте неизвестные поля.',
  'Укажите уникальные относительные пути и простые имена без каталогов, .. и служебных имён ОС.',
  'Имена должны различаться даже без учёта регистра и формы Unicode. Сначала проверьте диск.',
  'В materials/ храните исходные байты, без ссылок. Не заменяйте чужие файлы.',
  'Например, для правки solutions/main.cpp найдите его path и измените только соответствующий file.',
  'В problem.xml сохранены назначения и типы файлов. Пути в XML относятся к ZIP, а не к этой папке.',
  'Вместо <judging/> при экспорте подставляется актуальный tests/judging.xml и лимиты задачи.',
  'properties — дополнительные поля по языкам, images — исходные пути изображений из statement/resources.',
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
export type NameConflict=MaterialFile & {reason:string}
export type ChooseName=(conflict:NameConflict)=>Promise<string|undefined>
export class MaterialConflicts extends Error {
  constructor(readonly conflicts:NameConflict[]){
    super('Выберите другие имена файлов: '+conflicts.slice(0,10).map(c=>c.path+' — '+c.reason).join('; '))
  }
}
export function materialIndex(entries:Map<string,EntryInfo>,properties:Index['properties'],images:string[],names=new Map<string,string>()):Index{
  const used=new Map<string,string>(),conflicts:NameConflict[]=[]
  const files=Array.from(entries.keys(),path=>{
    const file=names.get(path)??path.split('/').at(-1)!
    return {path,file}
  })
  // A suggested replacement cannot displace another entry's original basename.
  function reserve(item:MaterialFile){
    const {path,file}=item
    const key=nameKey(file),other=used.get(key)
    if(!localName(file)) conflicts.push({...item,reason:'Недопустимое имя файла.'})
    else if(other) conflicts.push({...item,reason:'Имя занято файлом '+other})
    else used.set(key,path)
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
  const names=new Set<string>(),paths=new Set<string>()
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
    if(!localName(file)) throw invalid('Недопустимое имя file для '+path+': '+file)
    if(names.has(nameKey(file))) throw invalid('Неоднозначное имя материала '+file+' для '+path)
    if(paths.has(path)) throw invalid('Неоднозначный путь '+path)
    if(sections.test(path)||resourceName(path)||rendered.test(path)||
       (path.startsWith('tests/')&&testFile.test(path.slice(6)))) throw invalid('Путь занят разделом задачи: '+path)
    paths.add(path)
    names.add(nameKey(file))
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
  if(!(await fs.lstat(join(dir,'materials'))).isDirectory()) throw invalid('Нужна папка polygon/materials без ссылок.')
  const raw=await text(join(dir,'files.json'))
  const index:Index=lossless(raw)
  validate(index)
  const xml=await text(join(dir,'problem.xml'))
  const manifest=parseManifest(xml)
  const paths=new Map<string,string>()
  let total=0
  for(const {file,path} of index.files){
    const source=join(dir,'materials',file)
    try {
      total+=await ordinary(source,path==='files/statements.ftl'?limit:512*1024**2)
    } catch(e){
      throw Error('Материал '+path+' → polygon/materials/'+file+': '+(e instanceof Error?e.message:String(e)),{cause:e})
    }
    if(total>4*1024**3) throw invalid()
    paths.set(path,source)
  }
  return {index,xml,manifest,paths,raw,total,guide:await text(join(dir,'README.md')).catch(e=>{if(e.code!=='ENOENT') throw e;return guide})}
}

export async function installMaterials(root:string,plan?:TestPlan,source?:string){
  const copy=source?await readMaterials(source):undefined
  const material=copy??plan?.materials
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
    for(const path of dirs) await fs.rmdir(path).catch(()=>{})
  }
  try {
    for(const path of [dir,files]){
      await fs.mkdir(path)
      dirs.unshift(path)
    }
    for(const [name,value] of [['files.json',raw],['problem.xml',xml],['README.md',copy?.guide??guide]]){
      const path=join(dir,name)
      await created.write(path,value)
    }
    const targets=new Map<string,Target>()
    for(const {file,path} of index.files){
      const dest=join(files,file)
      if(copy){
        await fs.copyFile(copy.paths.get(path)!,dest,fs.constants.COPYFILE_EXCL)
        await created.track(dest)
      } else targets.set(path,{...plan!.materials!.entries.get(path)!,path:dest})
    }
    if(!copy) await extractFiles(plan!.path,targets,created)
    return rollback
  } catch(e){await rollback();throw e}
}
