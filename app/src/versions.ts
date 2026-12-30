import type {Parts} from './importProgress'
import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import {diffLines} from 'diff'
import {checkExamples, type LocalExamples, type Problem, keys, fields, checkFields, type Fields, type Key} from './model'
import {diff3Merge,diffIndices} from 'node-diff3'

// Terminate every logical line, including an empty last line, for display only.
// Appending a new line must not turn the previous last line into a deletion.
function displayLines(value:string|number) {
  return value===''?'':String(value)+'\n'
}

export function lineChanges(left:string,right:string){
  return diffLines(left,right,{timeout:100,maxEditLength:1000}) ??
    [{removed:true,value:left},{added:true,value:right}]
}

export function changes(a:Fields,b:Fields) {
  return keys.filter(k=>a[k]!==b[k]).map(key=>{
    const left=displayLines(a[key]),right=displayLines(b[key])
    return {key,lines:lineChanges(left,right)}
  })
}

type Fragment = string[] | {id:string;line:number;local:string[];other:string[]}
const lineLimit=1500

function mergeLines(key:Key,[local,base,other]:string[][]):Fragment[] {
  const parts:Fragment[]=[]
  for(const {ok,conflict} of diff3Merge(local,base,other)) {
    if(ok) { parts.push(ok); continue }
    const {a,b,o,oIndex}=conflict
    function addConflict(start:number,end?:number) {
      const line=oIndex+start+1
      parts.push({id:key+':'+line,line,local:a.slice(start,end),other:b.slice(start,end)})
    }
    // diff3 groups adjacent edits. Only refine replacements that preserve line alignment.
    if([a,b].some(lines=>lines.length!==o.length ||
        diffIndices(o,lines).some(d=>d.buffer1[1]!==d.buffer2[1]))) {
      addConflict(0)
      continue
    }
    let start=0
    for(let i=0;i<o.length;i++) {
      if(a[i]!==b[i] && a[i]!==o[i] && b[i]!==o[i]) continue
      if(start<i) addConflict(start,i)
      parts.push([a[i]===o[i]?b[i]:a[i]])
      start=i+1
    }
    if(start<o.length) addConflict(start)
  }
  return parts
}

export function mergeFields(base:Fields|null,local:Fields,other:Fields) {
  const result=fields(local), conflicts:Key[]=[]
  const fragments:Partial<Record<Key,Fragment[]>>={}
  for(const key of keys) {
    if(local[key]===other[key] || base && other[key]===base[key]) continue
    if(base && local[key]===base[key]) {
      Object.assign(result,{[key]:other[key]})
      continue
    }
    if(base && (key==='legend'||key==='input'||key==='output'||key==='notes')) {
      const parts=[local[key],base[key],other[key]].map(s=>s.split('\n',lineLimit+1))
      if(parts.every(lines=>lines.length<=lineLimit)) {
        const pieces=mergeLines(key,parts)
        if(pieces.every(Array.isArray)) { result[key]=pieces.flat().join('\n'); continue }
        fragments[key]=pieces
      }
    }
    conflicts.push(key)
  }
  return {result,conflicts,local,other,fragments}
}

export type Merge = ReturnType<typeof mergeFields>
export type Choices = Partial<Record<string,'local'|'other'|{text:string}>>
export function resolveFields(m:Merge,choices:Choices) {
  const result=fields(m.result)
  function pick<T>(id:string,local:T,other:T,manual:(text:string)=>T){
    const value=choices[id]
    if(value==='local') return local
    if(value==='other') return other
    if(value&&typeof value.text==='string') return manual(value.text)
    throw Error('Выберите вариант для каждого конфликта.')
  }
  for(const k of m.conflicts) {
    const pieces=m.fragments[k]
    const value=pieces?pieces.flatMap((part,i)=>{
      if(!Array.isArray(part)) return pick(part.id,part.local,part.other,text=>text.split('\n'))
      const id=k+'@'+i
      return choices[id]===undefined?part:pick(id,part,part,text=>text.split('\n'))
    }).join('\n'):pick(k,m.local[k],m.other[k],text=>{
      if(typeof m.local[k]!=='string') throw Error('Выберите значение лимита.')
      return text
    })
    Object.assign(result,{[k]:value})
  }
  checkFields(result)
  return result
}

export function origins(common:Fields|null,local:Fields,remote:Fields) {
  return common && {mine:changes(common,local),theirs:changes(common,remote)}
}

export function selectChanges(remote:Fields,local:Fields,selected:Key[]):Fields {
  if(!Array.isArray(selected)||!selected.length) throw Error('Выберите поля для отправки.')
  const target=fields(remote)
  for(const key of selected) {
    if(!keys.includes(key)||local[key]===remote[key]) throw Error('Выбор полей устарел. Сравните заново.')
    Object.assign(target,{[key]:local[key]})
  }
  return target
}

export function effects(merge:Merge,choices:Choices,disk:Fields,selected?:Key[]) {
  const result=resolveFields(merge,choices)
  const target=selected && selectChanges(merge.other,result,selected)
  return {result,target,server:target?changes(merge.other,target):[],
    disk:changes(disk,result),editor:changes(merge.local,result)}
}

export const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const fileId=/^\d{13}-[\da-f-]{36}$/
export async function load(path:string) {
  try {return JSON.parse(await fs.readFile(path,'utf8'))}
  catch(e) {if ((e as NodeJS.ErrnoException).code==='ENOENT') return null; throw e}
}
export async function store(path:string,value:unknown) {
  const temp=path+'.'+randomUUID()
  await fs.writeFile(temp,JSON.stringify(value),{mode:0o600,flag:'wx'})
  try {await fs.rename(temp,path)} finally {await fs.unlink(temp).catch(()=>{})}
}

// Application-private data. No online binding is ever read from an imported folder.
function bindingId(identity:unknown){
  return typeof identity==='string'?identity.match(/\/([1-9]\d{0,14})$/)?.[1]:undefined
}
function importParts(value:unknown):Parts|undefined {
  if(value===undefined) return
  if(!value||typeof value!=='object'||!('statement' in value)||!('tests' in value)||
    typeof value.statement!=='boolean'||typeof value.tests!=='boolean') throw Error('Повреждены сведения об импорте.')
  const programs='programs' in value?value.programs:undefined
  if(programs!==undefined&&typeof programs!=='boolean') throw Error('Повреждены сведения об импорте файлов.')
  return {statement:value.statement,tests:value.tests,...(programs!==undefined&&{programs})}
}
export class Storage {
  constructor(private dir:string) {}
  private async folder(root:string) {
    const folder=join(this.dir,hash(root))
    await fs.mkdir(folder,{recursive:true,mode:0o700})
    return folder
  }
  async list(root:string) {
    const folder=await this.folder(root)
    const names=(await fs.readdir(folder)).filter(n=>fileId.test(n)).sort().reverse()
    return names.map(id=>({id,time:Number(id.slice(0,13))}))
  }
  async version(root:string,id:string):Promise<Fields> {
    return fields(await this.snapshot(root,id))
  }
  async snapshot(root:string,id:string):Promise<Fields & LocalExamples> {
    if (!fileId.test(id)) throw Error('Неизвестная версия.')
    const data=await load(join(await this.folder(root),id))
    if(!data) throw Error('Версия недоступна.')
    checkFields(data)
    if(data.examples!==undefined) checkExamples(data.examples)
    return data
  }
  async record(root:string,data:Fields & LocalExamples) {
    const list=await this.list(root)
    const snapshot={...fields(data),book:data.book,examples:data.examples,exampleExtras:data.exampleExtras}
    if(list.length && JSON.stringify(await this.snapshot(root,list[0].id))===JSON.stringify(snapshot)) return
    const id=Math.max(Date.now(),(list[0]?.time??0)+1)+'-'+randomUUID()
    const folder=await this.folder(root)
    await store(join(folder,id),snapshot)
    for (const item of list.slice(49)) await fs.unlink(join(folder,item.id)).catch(()=>{})
  }
  private draftPath(id:string) {
    if(!fileId.test(id)) throw Error('Неизвестный черновик.')
    return join(this.dir,'drafts',id)
  }
  async writeDraft(id:string|undefined,data:Fields & LocalExamples) {
    const name=id??(Date.now()+'-'+randomUUID())
    await fs.mkdir(join(this.dir,'drafts'),{recursive:true,mode:0o700})
    const examples=data.examples===undefined?[]:data.examples
    checkExamples(examples)
    await store(this.draftPath(name),{...fields(data),book:data.book,examples,exampleExtras:data.exampleExtras})
    return name
  }
  async drafts() {
    const dir=join(this.dir,'drafts')
    await fs.mkdir(dir,{recursive:true,mode:0o700})
    const names=(await fs.readdir(dir)).filter(n=>fileId.test(n))
    const rows=await Promise.all(names.map(async id=>({id,time:(await fs.stat(this.draftPath(id))).mtimeMs})))
    return rows.sort((a,b)=>b.time-a.time)
  }
  async readDraft(id:string):Promise<Problem & LocalExamples> {
    const data=await load(this.draftPath(id))
    if(!data || keys.some(k=>k!=='timeLimitMs'&&k!=='memoryLimitMb'&&typeof data[k]!=='string'))
      throw Error('Повреждён черновик.')
    const examples=data.examples===undefined?[]:data.examples
    checkExamples(examples)
    return {...fields(data),...(data.book&&{book:data.book}),examples,...(data.exampleExtras && {exampleExtras:data.exampleExtras})}
  }
  async clearDraft(id:string) {
    await fs.unlink(this.draftPath(id))
  }
  async cachePdf(root:string,key:string,pdf:Buffer) {
    await fs.writeFile(join(await this.folder(root),key+'.pdf'),pdf,{mode:0o600})
  }
  async pdf(root:string,key:string) {
    return fs.readFile(join(this.dir,hash(root),key+'.pdf')).catch(()=>undefined)
  }
  async problemId(root:string):Promise<string|undefined> {
    const ref=await load(join(this.dir,hash(root),'polygon.json'))
    return bindingId(ref?.identity)
  }
  async parts(root:string){
    return importParts((await load(join(this.dir,hash(root),'polygon.json')))?.parts)
  }
  async bindTests(root:string,identity:string,snapshot:import('./testAudit').TestSnapshot|null){
    await store(join(await this.folder(root),'polygon-tests.json'),{identity,snapshot})
  }
  async testBase(root:string):Promise<import('./testAudit').TestSnapshot|undefined>{
    const dir=await this.folder(root)
    const ref=await load(join(dir,'polygon-tests.json'))
    if(!ref?.snapshot||!ref.identity) return
    const binding=await load(join(dir,'polygon.json'))
    if(binding?.identity===ref.identity&&importParts(binding.parts)?.tests!==false) return ref.snapshot
  }
  async bind(root:string,identity:string,data:Fields,revision?:number|null,book?:import('./book').Book,parts?:Parts) {
    const file=join(await this.folder(root),'polygon.json')
    if(!parts){
      const previous=await load(file)
      if(previous?.identity===identity) parts=importParts(previous.parts)
    }
    await store(file,{identity,data:fields(data),revision,book,parts})
  }
  async common(root:string,identity:string) {
    const {base}=await this.binding(root,identity)
    return base?{data:base.data,revision:base.revision}:null
  }
  async localBinding(root:string){
    const ref=await load(join(this.dir,hash(root),'polygon.json'))
    const id=bindingId(ref?.identity)
    if(!id) return {id,base:null}
    checkFields(ref.data)
    return {id,parts:importParts(ref.parts),revision:ref.revision as number|null,base:{data:fields(ref.data),book:ref.book as import('./book').Book|undefined}}
  }
  async binding(root:string,identity:string) {
    const ref=await load(join(await this.folder(root),'polygon.json'))
    if(!ref) return {base:null,reason:'В этой папке нет привязки. Перенос или копирование проекта её не переносит.'}
    if(ref.identity!==identity) return {base:null,reason:ref.identity.split('/')[1]!==identity.split('/')[1]
      ?'Папка была связана с другим ID задачи.':'Для этой задачи использовался другой ключ API.'}
    checkFields(ref.data)
    const revision:number|null=Number.isSafeInteger(ref.revision)&&ref.revision>=0?ref.revision:null
    return {base:{data:fields(ref.data),revision,book:ref.book as import('./book').Book|undefined},reason:''}
  }
}
