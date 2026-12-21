import fs = require('node:fs/promises')
import {join} from 'node:path'
import {hash,load,store} from './versions'

type Task={root:string;title:string;id?:string;token:string}
type Index={folder?:string;tasks:Task[]}
export class Library {
  private path:string
  constructor(dir:string){this.path=join(dir,'library.json')}
  async list():Promise<Index>{
    return await load(this.path)??{tasks:[]}
  }
  async choose(folder:string){
    if(!(await fs.lstat(folder)).isDirectory()) throw Error('Выберите рабочую папку без ссылок.')
    const index=await this.list()
    index.folder=folder
    await store(this.path,index)
  }
  async track(root:string,title:string,id?:string){
    const index=await this.list()
    const old=index.tasks.find(t=>t.root===root)
    if(old===index.tasks[0]&&old?.title===title&&(!id||old.id===id)) return
    index.tasks=index.tasks.filter(t=>t.root!==root)
    index.tasks.unshift({root,title,id:id??old?.id,token:hash(root)})
    await store(this.path,index)
  }
  async resolve(token:string){
    const task=(await this.list()).tasks.find(t=>t.token===token)
    if(!task) throw Error('Задача отсутствует в списке.')
    return task
  }
  async destination(id:string){
    if(!/^[1-9]\d{0,14}$/.test(id)) throw Error('Проверьте ID задачи.')
    const index=await this.list()
    const previous=index.tasks.find(t=>t.id===id)
    if(previous) {
      try {await fs.lstat(previous.root);return {root:previous.root,existing:true}}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e}
    }
    if(!index.folder) return
    if(!(await fs.lstat(index.folder)).isDirectory()) throw Error('Рабочая папка недоступна.')
    return {root:join(index.folder,'polygon-'+id),existing:false}
  }
}
