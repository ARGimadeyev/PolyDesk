import fs = require('node:fs/promises')
import type {BigIntStats} from 'node:fs'

export function fileStamp(s:BigIntStats){
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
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
