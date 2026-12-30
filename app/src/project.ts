import {CreatedFiles} from './createdFiles'
import {lossless} from './lossless'
import fs = require('node:fs/promises')
import {join,dirname} from 'node:path'
import {readResources,saveResources,type Resources} from './resources'
import {installMaterials} from './materials'
import {installTests,testGuide,type TestPlan} from './testFiles'
import {randomUUID} from 'node:crypto'
import {checkExamples, type LocalExamples, checkFields, checkDraft, parseMeta, type Draft, type Problem} from './model'

const meta = 'problem.json'
import {basic,bookTemplate,layout,textFiles,validateBook,walkTexts,type Translation} from './book'
const lf = (s: string) => s.replace(/\r\n/g, '\n')
const json = (obj: object) => JSON.stringify(obj, null, 2) + '\n'
const limits = (d: Omit<Draft, 'legend'>) => ({title:d.title, timeLimitMs:d.timeLimitMs, memoryLimitMb:d.memoryLimitMb})

export type Project = {
  root: string
  readonly: boolean
  data: Problem
  original: Map<string, string>
}

async function checkFolder(dir: string) {
  if (!(await fs.lstat(dir)).isDirectory()) throw Error('Ожидалась папка без ссылок: ' + dir)
}

async function read(root: string, name: string) {
  await checkFolder(root)
  if (name === 'tests/judging.xml') await checkFolder(join(root,'tests'))
  else if (name !== meta) {
    await checkFolder(join(root, 'statement'))
    await checkFolder(join(root, dirname(name)))
  }
  const path = join(root, name)
  const info = await fs.lstat(path)
  if (!info.isFile() || info.size > 16 * 1024 * 1024)
    throw Error('Требуется обычный файл до 16 МиБ: ' + name)
  const bytes = await fs.readFile(path)
  try {
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes)
  } catch { throw Error('Файл должен быть в UTF-8: ' + name) }
}

export async function openProject(root: string): Promise<Project> {
  const raw = await read(root, meta)
  const info = parseMeta(raw.replace(/^\uFEFF/, ''))
  const original = new Map([[meta, raw]])
  const data: Problem = {...limits(info), examples:info.examples, legend:'', input:'', output:'', notes:''}
  if(info.printSections) data.printSections=info.printSections
  if(info.layout) data.book=bookTemplate(info.layout)
  const entries:{file:string;obj:Translation;key:keyof Translation}[]=[]
  walkTexts(data,(file,obj,key)=>entries.push({file,obj:obj as Translation,key}))
  for(const {file,obj,key} of entries) {
    const raw=await read(root,file)
    obj[key]=lf(raw.replace(/^\uFEFF/,''))
    original.set(file,raw)
  }
  if(data.book) validateBook(data.book)
  return {root,data,original,readonly:info.formatVersion>1 && !(info.formatVersion===2 && info.layout)}
}

type LocalDraft = Draft & Partial<Problem> & LocalExamples

export function examplesChanged(d:LocalExamples, p:Project) {
  if (d.examples === undefined) return false
  checkExamples(d.examples)
  const old = p.data.examples
  return !!d.exampleExtras || d.examples.length !== old.length || d.examples.some(({input,output},i) =>
    input !== old[i].input || output !== old[i].output || (d.exampleSources && d.exampleSources[i] !== i))
}

function previous(source:Project) {
  return lossless(source.original.get(meta)!.replace(/^\uFEFF/, ''))
}
export function snapshotExamples(source:Project,draft:LocalExamples) {
  const rows=previous(source).examples
  return draft.examples?.map((_,i)=>{
    if(draft.exampleExtras) return draft.exampleExtras[i]
    const row=draft.exampleSources?draft.exampleSources[i]:i
    if(row===null || !rows[row]) return null
    const {input,output,...extra}=rows[row]
    return Object.keys(extra).length?JSON.stringify(extra):null
  })
}
function metadata(draft: LocalDraft, source?: Project) {
  if (draft.examples !== undefined) checkExamples(draft.examples)
  const book=draft.book??source?.data.book
  const format=book?{formatVersion:2,language:book.primary==='russian'?'ru':book.primary,layout:layout(book)}:{}
  if(!source) return json({formatVersion:1,language:'ru',...format,...limits(draft),examples:draft.examples??[],printSections:draft.printSections})
  const info=previous(source)
  // Updating samples must not rebuild a teacher's unchanged language layout.
  if(book&&JSON.stringify(format.layout)===JSON.stringify(layout(source.data.book))) format.layout=info.layout
  if (draft.examples) {
    info.examples=draft.examples.map(({input,output},i)=>{
      const row=draft.exampleSources?draft.exampleSources[i]:i
      const extra=draft.exampleExtras?lossless(draft.exampleExtras[i]??'{}'):row===null?{}:info.examples[row]
      return {...extra,input,output}
    })
  }
  return json({...info,...format,...limits(draft)})
}

function filesFor(data:Problem,source?:Project) {
  const files=textFiles(data)
  if(source) for(const [name,value] of files) {
    const raw=source.original.get(name)
    if(raw!==undefined&&lf(raw.replace(/^\uFEFF/,''))===value) files.set(name,raw)
  }
  return files
}

export async function createProject(root:string,draft:LocalDraft,source?:Project,tests?:TestPlan,resources?:Resources,finishImport?:(root:string)=>Promise<void>){
  if(source?.readonly) throw Error('Новая версия формата доступна только для чтения.')
  checkDraft(draft)
  const data:Problem={input:'',output:'',notes:'',examples:[],...source?.data,...draft}
  checkFields(data)
  const content=metadata({...draft,book:data.book},source)
  parseMeta(content)
  const files=filesFor(data,source)
  files.set(meta,content)
  checkSize([...files.values()])
  try {await fs.mkdir(root)} catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
  await checkFolder(root)
  if((await fs.readdir(root)).length) throw Error('Выберите пустую папку. Существующие файлы останутся на месте.')
  const created:string[]=[]
  const written=new CreatedFiles()
  let undoImages,undoMaterials,undoTests
  try {
    const dirs=new Set(['statement',...[...files.keys()].filter(k=>k!==meta).map(k=>dirname(k))])
    for(const dir of dirs){
      await fs.mkdir(join(root,dir))
      created.unshift(dir)
    }
    for(const [name,value] of files) await written.write(join(root,name),value)
    const images=resources??(source?await readResources(source.root):undefined)
    if(images?.size) undoImages=await saveResources(root,images)
    undoMaterials=await installMaterials(root,tests,source?.root)
    undoTests=await installTests(root,tests,source?.root)
    const project=await openProject(root)
    await finishImport?.(root)
    return project
  } catch(e) {
    await undoTests?.()
    await undoMaterials?.()
    await undoImages?.()
    await written.rollback()
    for(const name of created) await fs.rmdir(join(root,name)).catch(()=>{})
    throw e
  }
}

function checkSize(values: string[]) {
  if (values.some(v => Buffer.byteLength(v) > 16 * 1024 * 1024))
    throw Error('Размер файла превысил 16 МиБ. Сократите текст перед сохранением.')
}

// Stage all writes first. Keep the originals next to their files until every rename succeeds.
async function replaceFiles(p: Project, changes: Map<string,string>,finish?:()=>Promise<void>) {
  const tag = '.polydesk-' + randomUUID()
  const files = Array.from(changes, ([name, text]) => {
    const path = join(p.root, name)
    return {name, text, path, temp:path+tag+'.tmp', backup:path+tag+'.bak'}
  })
  async function ensureUnchanged(name: string) {
    if (await read(p.root,name) !== p.original.get(name))
      throw Error('Файл изменён в другой программе: ' + name + '. Сохраните копию или откройте папку заново.')
  }
  for (const f of files) {
    await ensureUnchanged(f.name)
    const {mode} = await fs.lstat(f.path)
    if (!(mode & 0o222)) throw Error('Файл только для чтения: ' + f.name)
    await fs.access(f.path, fs.constants.W_OK)
  }
  const replaced: typeof files = []
  const cleanup = new Set<string>()
  try {
    for (const f of files) {
      const {mode} = await fs.lstat(f.path)
      for (const [file, text] of [[f.temp, f.text], [f.backup, p.original.get(f.name)!]]) {
        const handle = await fs.open(file, 'wx', mode & 0o777)
        cleanup.add(file)
        try { await handle.writeFile(text); await handle.sync() }
        finally { await handle.close() }
      }
    }
    for (const f of files) {
      await ensureUnchanged(f.name)
      await fs.rename(f.temp, f.path)
      replaced.push(f)
    }
    await finish?.()
  } catch (error) {
    const failed: string[] = []
    for (const f of replaced.reverse()) {
      try {
        if (await read(p.root, f.name) !== f.text) throw Error()
        await fs.rename(f.backup, f.path)
      } catch {
        cleanup.delete(f.backup)
        failed.push(f.backup)
      }
    }
    if (failed.length) throw Error('Сохранение прервано. Резервные копии: ' + failed.join(', '))
    throw error
  } finally {
    for (const file of cleanup) await fs.unlink(file).catch(() => {})
  }
}

export async function saveJudging(p:Project,original:string|undefined,text:string,linked?:LocalExamples) {
  if(p.readonly) throw Error('Задача доступна только для чтения.')
  checkSize([text])
  const name='tests/judging.xml'
  const changes=new Map<string,string>()
  if(linked&&examplesChanged(linked,p)){
    const raw=metadata({...p.data,...linked},p)
    checkSize([raw])
    changes.set(meta,raw)
  }
  if(original!==undefined){
    changes.set(name,text)
    return replaceFiles({...p,original:new Map([...p.original,[name,original]])},changes)
  }
  await checkFolder(p.root)
  const dir=join(p.root,'tests')
  await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
  await checkFolder(dir)
  await fs.writeFile(join(dir,'README.md'),testGuide,{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST') throw e})
  const path=join(p.root,name)
  const created=new CreatedFiles()
  try {
    await created.write(path,text)
    if(changes.size) await replaceFiles(p,changes)
  } catch(e) {
    await created.rollback()
    throw e
  }
}

// The profile update is the final step of an import, while file backups still exist.
export async function saveProject(p:Project,d:LocalDraft,finishImport?:()=>Promise<void>):Promise<Project> {
  if(p.readonly) throw Error('Новая версия формата доступна только для чтения.')
  const data={...p.data,...limits(d)}
  if(d.book) data.book=d.book
  for(const k of basic) data[k]=lf(d[k]??p.data[k])
  checkFields(data)
  const next=filesFor(data,p)
  const edits=new Map<string,string>()
  for(const [name,value] of next) if(p.original.get(name)!==value) edits.set(name,value)
  if(finishImport||examplesChanged(d,p)||json(limits(d))!==json(limits(p.data))||
    JSON.stringify(layout(data.book))!==JSON.stringify(layout(p.data.book))) {
    let raw=metadata({...d,book:data.book},p)
    if(finishImport&&d.printSections&&!p.data.printSections){
      data.printSections=d.printSections
      raw=json({...lossless(raw),printSections:data.printSections})
    }
    data.examples=parseMeta(raw).examples
    edits.set(meta,raw)
  }
  if(!edits.size) return p
  checkSize([...edits.values()])
  // A new translation must never overwrite files a teacher already created in an IDE.
  const added:string[]=[]
  const removed=[...p.original.keys()].filter(name=>name!==meta&&!next.has(name))
  const moved=new Map<string,string>()
  try {
    for(const [name,value] of edits) if(!p.original.has(name)){
      await checkFolder(p.root)
      await checkFolder(join(p.root,'statement'))
      const dir=join(p.root,dirname(name))
      try {await fs.mkdir(dir)} catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
      await checkFolder(dir)
      const handle=await fs.open(join(p.root,name),'wx')
      added.push(name)
      try {await handle.writeFile(value)} finally {await handle.close()}
    }
    for(const name of removed) {
      if(await read(p.root,name)!==p.original.get(name)) throw Error('Файл изменён в другой программе: '+name)
      const backup=join(p.root,name+'.'+randomUUID()+'.bak')
      await fs.rename(join(p.root,name),backup)
      moved.set(name,backup)
    }
    await replaceFiles(p,new Map([...edits].filter(([name])=>p.original.has(name))),finishImport)
  } catch(e) {
    const failed:string[]=[]
    for(const [name,backup] of moved) {
      try {await fs.copyFile(backup,join(p.root,name),fs.constants.COPYFILE_EXCL);await fs.unlink(backup)}
      catch {failed.push(backup)}
    }
    for(const name of added) {
      try {if(await read(p.root,name)===edits.get(name)) await fs.unlink(join(p.root,name))}
      catch {failed.push(name)}
    }
    if(failed.length) throw Error('Проверьте файлы после прерванной записи: '+failed.join(', '))
    throw e
  }
  for(const backup of moved.values()) await fs.unlink(backup).catch(()=>{})
  next.set(meta,edits.get(meta)??p.original.get(meta)!)
  return {root:p.root,readonly:false,data,original:next}
}
