import fs = require('node:fs/promises')
import type {BigIntStats} from 'node:fs'

export function fileStamp(s:BigIntStats){
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
}

// Verify the opened file before reading any bytes, even if the name was replaced after lstat.
export async function readCheckedFile(path:string,limit:number,sizeError:string,prefix=limit){
  const before=await fs.lstat(path,{bigint:true})
  if(!before.isFile()) throw Error('Нужен обычный файл без ссылок: '+path)
  if(before.size>limit) throw Error(sizeError)
  const expected=fileStamp(before)
  const changed=()=>Error('Файл изменился во время чтения: '+path)
  const handle=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    if(fileStamp(await handle.stat({bigint:true}))!==expected) throw changed()
    const bytes=Buffer.alloc(Math.min(prefix,Number(before.size)))
    for(let offset=0;offset<bytes.length;){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset)
      if(!bytesRead) throw changed()
      offset+=bytesRead
    }
    if(fileStamp(await fs.lstat(path,{bigint:true}))!==expected) throw changed()
    return bytes
  } finally {await handle.close()}
}

// Roll back only our own unchanged files, not a teacher's replacements.
export class CreatedFiles {
  private files=new Map<string,string>()
  async track(path:string,initial?:BigIntStats){
    const current=await fs.lstat(path,{bigint:true})
    if(!current.isFile()||initial&&(initial.dev!==current.dev||initial.ino!==current.ino))
      throw Error('Файл изменился во время импорта: '+path)
    this.files.set(path,fileStamp(current))
  }
  async rollback(){
    for(const [path,before] of this.files)
      if(await fs.lstat(path,{bigint:true}).then(fileStamp).catch(()=>null)===before) await fs.unlink(path).catch(()=>{})
  }
  async write(path:string,value:string|Buffer){
    const handle=await fs.open(path,'wx')
    const initial=await handle.stat({bigint:true})
    try {await handle.writeFile(value)}
    finally {await handle.close();await this.track(path,initial)}
  }
}
