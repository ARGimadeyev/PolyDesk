import fs = require('node:fs/promises')
import {join} from 'node:path'
import {load,store} from './versions'
import type {Credentials} from './polygon'

type Pair=Pick<Credentials,'key'|'secret'>
type Backend=Pick<Electron.SafeStorage,'isAsyncEncryptionAvailable'|'getSelectedStorageBackend'|'encryptStringAsync'|'decryptStringAsync'>

export class Vault {
  private path:string
  constructor(dir:string,private api:Backend,private platform=process.platform) {
    this.path=join(dir,'polygon-access.json')
  }
  private async available(){
    if(!await this.api.isAsyncEncryptionAvailable()) return false
    return this.platform!=='linux'||!['basic_text','unknown'].includes(this.api.getSelectedStorageBackend())
  }
  async save({key,secret}:Pair) {
    if(!key||!secret) throw Error('Введите ключ и секрет вместе.')
    try {
      if(!await this.available()) return false
      const encrypted=await this.api.encryptStringAsync(JSON.stringify({key,secret}))
      await store(this.path,encrypted.toString('base64'))
      return true
    } catch {return false}
  }
  async read():Promise<Pair|undefined>{
    const text=await load(this.path)
    if(!text||!await this.available()) return
    const {result}=await this.api.decryptStringAsync(Buffer.from(text,'base64'))
    const {key,secret}=JSON.parse(result)
    if(typeof key!=='string'||typeof secret!=='string'||!key||!secret) throw Error('Повреждён доступ.')
    return {key,secret}
  }
  async exists() {return fs.stat(this.path).then(()=>true,()=>false)}
  async forget(){await fs.rm(this.path,{force:true})}
}
