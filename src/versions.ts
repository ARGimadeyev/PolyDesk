import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import {diffLines} from 'diff'
import {merge} from 'node-diff3'
import {keys, fields, checkFields, type Fields, type Key} from './model'

// Terminate every logical line, including an empty last line, for display only.
// Appending a new line must not turn the previous last line into a deletion.
function displayLines(value:string|number) {
  return value===''?'':String(value)+'\n'
}

export function changes(a:Fields,b:Fields) {
  return keys.filter(k=>a[k]!==b[k]).map(key=>{
    const left=displayLines(a[key]),right=displayLines(b[key])
    const lines=diffLines(left,right,{timeout:100,maxEditLength:1000}) ??
      [{removed:true,value:left},{added:true,value:right}]
    return {key,lines}
  })
}

export function mergeFields(base:Fields|null,local:Fields,other:Fields) {
  const result=fields(local), conflicts:Key[]=[]
  for(const key of keys) {
    if(local[key]===other[key] || base && other[key]===base[key]) continue
    if(base && local[key]===base[key]) {
      Object.assign(result,{[key]:other[key]})
      continue
    }
    if(base && (key==='legend'||key==='input'||key==='output'||key==='notes')) {
      const parts=[local[key],base[key],other[key]].map(s=>s.split('\n'))
      if(parts.every(lines=>lines.length<=1500)) {
        const merged=merge(parts[0],parts[1],parts[2])
        if(!merged.conflict) { result[key]=merged.result.join('\n'); continue }
      }
    }
    conflicts.push(key)
  }
  return {result,conflicts,local,other}
}

export type Merge = ReturnType<typeof mergeFields>
export type Choices = Partial<Record<Key,'local'|'other'>>
export function resolveFields(m:Merge,choices:Choices) {
  const result=fields(m.result)
  for(const k of m.conflicts) {
    const side=choices[k]
    if(side!=='local' && side!=='other') throw Error('Выберите версию каждого спорного поля.')
    Object.assign(result,{[k]:m[side][k]})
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
async function load(path:string) {
  try {return JSON.parse(await fs.readFile(path,'utf8'))}
  catch(e) {if ((e as NodeJS.ErrnoException).code==='ENOENT') return null; throw e}
}
async function store(path:string,value:unknown) {
  const temp=path+'.'+randomUUID()
  await fs.writeFile(temp,JSON.stringify(value),{mode:0o600,flag:'wx'})
  try {await fs.rename(temp,path)} finally {await fs.unlink(temp).catch(()=>{})}
}

// Application-private data. No online binding is ever read from an imported folder.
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
    if (!fileId.test(id)) throw Error('Неизвестная версия.')
    const data=await load(join(await this.folder(root),id))
    if(!data) throw Error('Версия недоступна.')
    checkFields(data)
    return fields(data)
  }
  async record(root:string,data:Fields) {
    const list=await this.list(root)
    const snapshot=fields(data)
    if(list.length && JSON.stringify(await this.version(root,list[0].id))===JSON.stringify(snapshot)) return
    const id=Math.max(Date.now(),(list[0]?.time??0)+1)+'-'+randomUUID()
    const folder=await this.folder(root)
    await store(join(folder,id),snapshot)
    for (const item of list.slice(49)) await fs.unlink(join(folder,item.id)).catch(()=>{})
  }
  private draftPath(id:string) {
    if(!fileId.test(id)) throw Error('Неизвестный черновик.')
    return join(this.dir,'drafts',id)
  }
  async writeDraft(id:string|undefined,data:Fields) {
    const name=id??(Date.now()+'-'+randomUUID())
    await fs.mkdir(join(this.dir,'drafts'),{recursive:true,mode:0o700})
    await store(this.draftPath(name),fields(data))
    return name
  }
  async drafts() {
    const dir=join(this.dir,'drafts')
    await fs.mkdir(dir,{recursive:true,mode:0o700})
    const names=(await fs.readdir(dir)).filter(n=>fileId.test(n))
    const rows=await Promise.all(names.map(async id=>({id,time:(await fs.stat(this.draftPath(id))).mtimeMs})))
    return rows.sort((a,b)=>b.time-a.time)
  }
  async readDraft(id:string):Promise<Fields> {
    const data=await load(this.draftPath(id))
    if(!data || keys.some(k=>k!=='timeLimitMs'&&k!=='memoryLimitMb'&&typeof data[k]!=='string'))
      throw Error('Повреждён черновик.')
    return fields(data)
  }
  async clearDraft(id:string) {
    await fs.unlink(this.draftPath(id))
  }
  async bind(root:string,identity:string,data:Fields,revision?:number) {
    await store(join(await this.folder(root),'polygon.json'),{identity,data:fields(data),revision})
  }
  async common(root:string,identity:string) {
    const ref=await load(join(await this.folder(root),'polygon.json'))
    if(!ref || ref.identity!==identity) return null
    checkFields(ref.data)
    const revision:number|null=Number.isSafeInteger(ref.revision)&&ref.revision>0?ref.revision:null
    return {data:fields(ref.data),revision}
  }
}
