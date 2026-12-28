import type {CreatedFiles} from './createdFiles'
import fs = require('node:fs/promises')
import {openPromise} from 'yauzl'
import {createHash} from 'node:crypto'
import {crc32} from 'node:zlib'
import {pipeline} from 'node:stream/promises'

export type EntryInfo={size:number;crc:number}
export type Target=EntryInfo & {path:string;beforeOpen?:()=>Promise<void>;onDigest?:(digest:string)=>void}

// The caller supplies every destination; never use an archive name as a disk path.
export async function extractFiles(path:string,targets:Map<string,Target>,created:CreatedFiles){
  if(!targets.size) return
  const zip=await openPromise(path,{strictFileNames:true,autoClose:false})
  const pending=new Map(targets)
  try {
    if(zip.entryCount>200000) throw Error('Слишком много записей в ZIP.')
    for await(const entry of zip.eachEntry()){
      const name=entry.fileName
      const expected=targets.get(name)
      if(!expected) continue
      if(!pending.delete(name)||expected.size!==entry.uncompressedSize||expected.crc!==entry.crc32)
        throw Error('ZIP изменился после просмотра.')
      await expected.beforeOpen?.()
      const handle=await fs.open(expected.path,'wx',0o600)
      const initial=await handle.stat({bigint:true})
      const digest=expected.onDigest&&createHash('sha256')
      let size=0,crc=0
      try {
        await pipeline(await zip.openReadStreamPromise(entry),async function*(chunks){
          for await(const chunk of chunks){
            size+=chunk.length
            if(size>expected.size) throw Error('Неверный размер файла '+name)
            digest?.update(chunk)
            crc=crc32(chunk,crc)
            yield chunk
          }
        },handle.createWriteStream())
      } finally {await handle.close();await created.track(expected.path,initial)}
      if(size!==expected.size||crc!==expected.crc) throw Error('Повреждён файл в ZIP: '+name)
      if(digest) expected.onDigest!(digest.digest('hex'))
    }
    if(pending.size) throw Error('В ZIP пропали файлы.')
  } finally {zip.close()}
}
