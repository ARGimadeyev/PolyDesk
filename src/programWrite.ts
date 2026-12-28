import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {CreatedFiles,fileStamp} from './createdFiles'
import {guide,localPath,materialFolder,materialConflict,readMaterials} from './materials'

export const digest=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex')

export const previewLimit=64*1024

// Use a checked descriptor for the whole read, retaining at most the preview.
export async function inspectSource(path:string,output?:fs.FileHandle){
  const stat=await fs.lstat(path,{bigint:true})
  if(!stat.isFile()||stat.nlink!==1n||stat.size>512*1024**2)
    throw Error('Нужен обычный файл без ссылок до 512 МиБ: '+path)
  const expected=fileStamp(stat),size=Number(stat.size)
  const changed=()=>Error('Файл изменился: '+path)
  const handle=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    if(fileStamp(await handle.stat({bigint:true}))!==expected) throw changed()
    const hash=createHash('sha256'),prefix=Buffer.alloc(Math.min(previewLimit,size))
    const buffer=Buffer.alloc(Math.min(size,256*1024))
    for(let offset=0;offset<size;){
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-offset),offset)
      if(!bytesRead) throw changed()
      const chunk=buffer.subarray(0,bytesRead)
      hash.update(chunk)
      if(offset<prefix.length) chunk.copy(prefix,offset)
      if(output) await output.writeFile(chunk)
      offset+=bytesRead
    }
    if(fileStamp(await fs.lstat(path,{bigint:true}))!==expected) throw changed()
    return {prefix,size,hash:hash.digest('hex')}
  } finally {await handle.close()}
}

async function verify(path:string,hash:string){
  if((await inspectSource(path)).hash!==hash) throw Error('Файл изменился: '+path)
}

// Keep originals on the same filesystem. Never rename over a destination recreated by an IDE.
type WritePlan={
  root:string;file:string;source:string;hash:string;replace?:string
  raw:string;xml:string;missingFolder?:boolean;oldRaw?:string;oldXml?:string
}
export async function installProgram({root,file,source,hash,replace,raw,xml,missingFolder,oldRaw,oldXml}:WritePlan){
  if(!localPath(file)) throw Error('Недопустимое имя файла.')
  const dir=join(root,'polygon'),materials=join(dir,'materials'),target=join(materials,file)
  const created=new CreatedFiles(),dirs:string[]=[]
  const backups=new Map<string,{backup:string;hash:string}>()
  let stage:string|undefined
  async function checkDirs(){
    for(const path of [root,dir,materials])
      if(!(await fs.lstat(path)).isDirectory()) throw Error('Папка подменена ссылкой: '+path)
  }
  async function write(path:string,data:string|undefined,previous?:string){
    await checkDirs()
    if(previous){
      await verify(path,previous)
      stage??=await fs.mkdtemp(join(dir,'.backup-'))
      const backup=join(stage,String(backups.size))
      await fs.rename(path,backup)
      backups.set(path,{backup,hash:previous})
      await verify(backup,previous)
    }
    if(data!==undefined) await created.write(path,data)
    else {
      const handle=await fs.open(path,'wx',0o600)
      const initial=await handle.stat({bigint:true})
      try {
        if((await inspectSource(source,handle)).hash!==hash) throw Error('Исходник изменился во время копирования.')
      } finally {await handle.close();await created.track(path,initial)}
      await verify(path,hash)
    }
  }
  try {
    if(oldRaw===undefined){
      for(const path of [dir,materials]){
        await fs.mkdir(path)
        dirs.push(path)
      }
      await write(join(dir,'README.md'),guide)
    } else if(missingFolder){
      if(!(await fs.lstat(dir)).isDirectory()) throw Error('Нужна папка polygon без ссылок.')
      await fs.mkdir(materials)
      dirs.push(materials)
    }
    await checkDirs()
    await materialFolder(materials,file,dirs)
    await write(target,undefined,replace)
    if(!replace){
      await write(join(dir,'files.json'),raw,oldRaw===undefined?undefined:digest(oldRaw))
      await write(join(dir,'problem.xml'),xml,oldXml===undefined?undefined:digest(oldXml))
    }
    const result=await readMaterials(root)
    if(result?.raw!==raw||result.xml!==xml||await materialConflict(materials,file,true))
      throw Error('Файлы изменились во время записи.')
    await verify(target,hash)
    for(const {backup,hash} of backups.values()) await verify(backup,hash)
  } catch(error){
    await created.rollback()
    const failures:unknown[]=[]
    for(const [path,{backup}] of backups){
      try {
        await fs.link(backup,path)
        await fs.unlink(backup)
      } catch(e){failures.push(e)}
    }
    if(stage) dirs.push(stage)
    for(const path of dirs.reverse()){
      try {await fs.rmdir(path)}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOTEMPTY') failures.push(e)}
    }
    if(failures.length) throw new AggregateError([error,...failures],'Неполный откат. Проверьте '+(stage??dir))
    throw error
  }
  if(stage){
    for(const {backup} of backups.values()) await fs.unlink(backup)
    await fs.rmdir(stage)
  }
}
