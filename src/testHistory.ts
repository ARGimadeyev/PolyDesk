import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fileStamp} from './createdFiles'
import {entries,testFile} from './testFiles'
import {hash,load,store} from './versions'

type Manifest=Map<string,string>
const snapshotName=/^\d{13}-[0-9a-f-]{36}$/
const digestName=/^[0-9a-f]{64}$/
const allowed=(name:string)=>name==='judging.xml'||testFile.test(name)
const copyMode=fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE
const changed=()=>Error('Набор изменился. Сравните файлы заново.')
const damaged=()=>Error('Снимок тестов повреждён. Файлы задачи не заменены.')

async function inspect(path:string){
  const stat=await fs.lstat(path,{bigint:true})
  if(!stat.isFile()) throw Error('Нужен обычный файл без ссылок: '+path)
  return fileStamp(stat)
}
async function scan(root:string){
  const files=new Map<string,string>()
  for(const name of (await entries(root)).filter(allowed).sort())
    files.set(name,await inspect(join(root,'tests',name)))
  return files
}
const token=(files:Manifest)=>hash(JSON.stringify([...files]))
async function digest(path:string,expected:string){
  const handle=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    if(fileStamp(await handle.stat({bigint:true}))!==expected) throw changed()
    const result=createHash('sha256')
    for await(const part of handle.createReadStream()) result.update(part)
    return result.digest('hex')
  } finally {await handle.close()}
}
export async function testDisk(root:string){
  const stamps=await scan(root)
  const files:Manifest=new Map()
  for(const [name,stamp] of stamps) files.set(name,await digest(join(root,'tests',name),stamp))
  if(token(await scan(root))!==token(stamps)) throw changed()
  return {files,stamps}
}
function differences(current:Manifest,target:Manifest){
  const changed:string[]=[],added:string[]=[],removed:string[]=[]
  for(const [name,value] of target){
    if(!current.has(name)) added.push(name)
    else if(current.get(name)!==value) changed.push(name)
  }
  for(const name of current.keys()) if(!target.has(name)) removed.push(name)
  return {changed,added,removed}
}

export class TestHistory {
  private folder:string
  private blobs:string
  constructor(profile:string,private root:string){
    this.folder=join(profile,'versions',hash(root),'test-history')
    this.blobs=join(this.folder,'files')
  }
  async list(){
    await fs.mkdir(this.blobs,{recursive:true,mode:0o700})
    return (await fs.readdir(this.folder)).filter(name=>snapshotName.test(name)).sort().reverse()
      .map(id=>({id,time:Number(id.slice(0,13))}))
  }
  private async manifest(id:string){
    if(!snapshotName.test(id)) throw damaged()
    const data=await load(join(this.folder,id))
    if(!Array.isArray(data)) throw damaged()
    const files:Manifest=new Map()
    for(const entry of data){
      if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||!allowed(entry[0])||
        typeof entry[1]!=='string'||!digestName.test(entry[1])||files.has(entry[0])) throw damaged()
      files.set(entry[0],entry[1])
    }
    return files
  }
  private async save(current:Awaited<ReturnType<typeof testDisk>>){
    const list=await this.list()
    const known=new Set<string>()
    for(const [name,key] of current.files){
      if(known.has(key)) continue
      known.add(key)
      const path=join(this.blobs,key)
      const found=await inspect(path).catch(e=>{if(e.code!=='ENOENT') throw e})
      if(!found){
        const tmp=join(this.blobs,randomUUID()+'.tmp')
        try {
          await fs.copyFile(join(this.root,'tests',name),tmp,copyMode)
          if(await digest(tmp,await inspect(tmp))!==key) throw changed()
          await fs.rename(tmp,path)
        } finally {await fs.unlink(tmp).catch(()=>{})}
      } else if(await digest(path,found)!==key) throw damaged()
    }
    if(token(await scan(this.root))!==token(current.stamps)) throw changed()
    if(list.length&&token(await this.manifest(list[0].id))===token(current.files)) return
    const id=Math.max(Date.now(),(list[0]?.time??0)+1)+'-'+randomUUID()
    await store(join(this.folder,id),[...current.files])
  }
  // Do not evict the selected version until its replacement has been verified.
  private async prune(){
    const list=await this.list()
    if(list.length<=20) return
    const known=new Set<string>()
    for(const row of list.slice(0,20)) for(const key of (await this.manifest(row.id)).values()) known.add(key)
    for(const row of list.slice(20)) await fs.unlink(join(this.folder,row.id))
    for(const key of await fs.readdir(this.blobs))
      if(digestName.test(key)&&!known.has(key)) await fs.unlink(join(this.blobs,key)).catch(()=>{})
  }
  async checkpoint(){
    await this.save(await testDisk(this.root))
    await this.prune()
  }
  async preview(id:string){
    const target=await this.manifest(id)
    const current=await testDisk(this.root)
    const revision=hash(JSON.stringify([this.root,id,token(current.stamps),token(current.files),token(target)]))
    return {id,revision,...differences(current.files,target)}
  }
  async restore(id:string,revision:string){
    const target=await this.manifest(id)
    const current=await testDisk(this.root)
    if(revision!==hash(JSON.stringify([this.root,id,token(current.stamps),token(current.files),token(target)]))) throw changed()
    await this.replace(current,target,(_name,key)=>join(this.blobs,key))
  }
  async replace(current:Awaited<ReturnType<typeof testDisk>>,target:Manifest,sourceFor:(name:string,key:string)=>string){
    for(const [name,key] of target) if(!allowed(name)||!digestName.test(key)) throw damaged()
    const diff=differences(current.files,target)
    if(!diff.changed.length&&!diff.added.length&&!diff.removed.length) return
    const dir=join(this.root,'tests')
    await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
    await entries(this.root)
    const stage=await fs.mkdtemp(join(dir,'.polydesk-restore-'))
    const backups:string[]=[]
    const moved=new Map<string,string>()
    const installed=new Map<string,string>()
    let keep=false
    try {
      // Verify private data before moving a single local file, even for the oldest snapshot.
      for(const name of [...diff.changed,...diff.added]){
        const key=target.get(name)!
        const path=join(stage,'new-'+name)
        const source=sourceFor(name,key)
        await inspect(source)
        await fs.copyFile(source,path,copyMode)
        if(await digest(path,await inspect(path))!==key) throw damaged()
      }
      await this.save(current)
      try {
        for(const name of [...diff.changed,...diff.removed]){
          const src=join(dir,name),backup=join(stage,'old-'+name)
          if(await inspect(src)!==current.stamps.get(name)) throw changed()
          await fs.rename(src,backup)
          backups.push(name)
          const stamp=await inspect(backup)
          moved.set(backup,stamp)
          if(await digest(backup,stamp)!==current.files.get(name)) throw changed()
        }
        for(const name of [...diff.changed,...diff.added]){
          const path=join(dir,name)
          await fs.copyFile(join(stage,'new-'+name),path,copyMode)
          const stamp=await inspect(path)
          if(await digest(path,stamp)!==target.get(name)) throw changed()
          installed.set(path,stamp)
        }
        const expected=new Map(current.stamps)
        for(const name of diff.removed) expected.delete(name)
        for(const name of [...diff.changed,...diff.added]) expected.set(name,installed.get(join(dir,name))!)
        const actual=await scan(this.root)
        if(actual.size!==expected.size||[...actual].some(([name,stamp])=>stamp!==expected.get(name))) throw changed()
        for(const [path,stamp] of moved) if(await inspect(path)!==stamp) throw changed()
      } catch(error){
        for(const [path,stamp] of installed){
          if(await inspect(path).catch(()=>null)===stamp) await fs.unlink(path).catch(()=>{keep=true})
        }
        for(const name of backups){
          try {await fs.copyFile(join(stage,'old-'+name),join(dir,name),copyMode)}
          catch {keep=true}
        }
        if(keep) throw Error('Не удалось вернуть все файлы. Сохранены резервные копии: '+stage)
        throw error
      }
    } finally {
      if(!keep){
        for(const name of backups) await fs.unlink(join(stage,'old-'+name)).catch(()=>{})
        for(const name of [...diff.changed,...diff.added]) await fs.unlink(join(stage,'new-'+name)).catch(()=>{})
        await fs.rmdir(stage).catch(()=>{})
      }
    }
    await this.prune().catch(()=>{})
  }
}
