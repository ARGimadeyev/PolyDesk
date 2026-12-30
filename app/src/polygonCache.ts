import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fileStamp} from './createdFiles'
import type {Remote} from './polygon'

const limit=4*1024**3
const lifetime=48*3600*1000
const copy=fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE
const key=(value:string)=>createHash('sha256').update(value).digest('hex')
type Entry={name:string;size:number;time:number}

async function digest(path:string,signal?:AbortSignal){
  const before=await fs.lstat(path,{bigint:true})
  if(!before.isFile()||before.size>limit) throw Error('Проверьте файл кеша Polygon.')
  const file=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const hash=createHash('sha256')
    if(fileStamp(await file.stat({bigint:true}))!==fileStamp(before)) throw Error('Файл заменён.')
    for await(const part of file.createReadStream({signal,autoClose:false})) hash.update(part)
    if(fileStamp(await file.stat({bigint:true}))!==fileStamp(before)) throw Error('Файл изменился.')
    return hash.digest('hex')
  } finally {await file.close()}
}

// One private, flat directory. A completed filename binds a request to its
// exact bytes. Interrupted copies never become candidates for reuse.
export class PolygonCache {
  private entries=new Map<string,Entry>()
  private size=0
  private added=new Set<string>()
  private constructor(private dir:string,private scope:string,private signal?:AbortSignal){}
  static async open(dir:string,identity:string,remote:Remote,signal?:AbortSignal){
    if(remote.modified!==false||remote.working!==remote.revision||remote.access!=='OWNER') return
    const scope=JSON.stringify([key(identity),remote.id,remote.name,remote.owner,remote.revision])
    const cache=new PolygonCache(dir,scope,signal)
    await fs.mkdir(dir,{recursive:true,mode:0o700})
    if(!(await fs.lstat(dir)).isDirectory()) throw Error('Ожидалась папка кеша Polygon без ссылок.')
    const files:Entry[]=[]
    for(const entry of await fs.readdir(dir,{withFileTypes:true})){
      signal?.throwIfAborted()
      if(!entry.isFile()) continue
      const {name}=entry,path=join(dir,name)
      if(!/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(name)&&!/^\.part-[a-f0-9-]{36}$/.test(name)) continue
      const stat=await fs.lstat(path)
      if(!stat.isFile()) continue
      if(Date.now()-stat.mtimeMs>lifetime||name.startsWith('.part-')) await fs.unlink(path)
      else files.push({name,size:stat.size,time:stat.mtimeMs})
    }
    for(const entry of files.sort((a,b)=>a.time-b.time)){
      const id=entry.name.slice(0,64)
      await cache.remove(id)
      cache.entries.set(id,entry)
      cache.size+=entry.size
    }
    await cache.trim(0)
    return cache
  }
  private async remove(id:string){
    const entry=this.entries.get(id)
    if(!entry) return
    await fs.unlink(join(this.dir,entry.name))
    this.entries.delete(id)
    this.size-=entry.size
  }
  private async trim(extra:number){
    for(const id of this.entries.keys()){
      if(this.size+extra<=limit&&this.entries.size<20000) break
      await this.remove(id)
    }
  }
  async restore(request:string,path:string){
    const id=key(this.scope+request),entry=this.entries.get(id)
    if(!entry) return false
    const source=join(this.dir,entry.name)
    const stat=await fs.lstat(source)
    if(stat.isFile()&&stat.size===entry.size){
      await fs.copyFile(source,path,copy)
      if(await digest(path,this.signal)===entry.name.slice(65)) return true
      await fs.unlink(path)
    }
    await this.remove(id)
    return false
  }
  async discard(request:string){
    await this.remove(key(this.scope+request))
  }
  async discardAttempt(){
    for(const id of this.added) await this.remove(id)
    this.added.clear()
  }
  async save(request:string,path:string){
    const id=key(this.scope+request)
    const {size}=await fs.stat(path)
    if(size>limit||this.entries.has(id)) return
    await this.trim(size)
    const name=id+'.'+await digest(path,this.signal)
    const temp=join(this.dir,'.part-'+randomUUID())
    try {
      await fs.copyFile(path,temp,copy)
      await fs.rename(temp,join(this.dir,name))
    } finally {await fs.rm(temp,{force:true})}
    this.entries.set(id,{name,size,time:Date.now()})
    this.added.add(id)
    this.size+=size
  }
}
