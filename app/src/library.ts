import fs = require('node:fs/promises')
import {parseMeta} from './model'
import {join,dirname} from 'node:path'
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
    if(await fs.lstat(join(folder,'problem.json')).catch(()=>null)) throw Error('Выберите общую папку уровнем выше задачи.')
    index.folder=folder
    await store(this.path,index)
  }
  private async check(folder:string){
    if(!(await fs.lstat(folder)).isDirectory()) throw Error('Выбранная папка задач недоступна.')
  }
  async ensureFolder(documents:string){
    const {folder}=await this.list()
    if(folder){await this.check(folder);return folder}
    const parent=join(documents,'PolyDesk')
    await fs.mkdir(parent,{recursive:true})
    await this.check(parent)
    for(let i=1;i<=1000;i++){
      const path=join(parent,i===1?'Задачи':'Задачи-'+i)
      try {await fs.mkdir(path)}
      catch(e){
        if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e
        if(!(await fs.lstat(path)).isDirectory()||await fs.lstat(join(path,'problem.json')).catch(()=>null)) continue
      }
      await this.choose(path)
      return path
    }
    throw Error('Выберите другую папку в разделе «Задачи».')
  }
  async zipPath(documents:string,name:string){
    const folder=await this.ensureFolder(documents)
    const taken=new Set(await fs.readdir(folder))
    for(let n=1;n<10000;n++){
      const file=name+(n===1?'':'-'+n)+'.zip'
      if(!taken.has(file)) return join(folder,file)
    }
    throw Error('Не удалось подобрать имя ZIP.')
  }
  async reserve(title:string){
    const {folder}=await this.list()
    if(!folder) return
    await this.check(folder)
    const clean=Array.from(title.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu,' ').trim()).slice(0,55).join('').trim()
    const stem=!clean||/^(con|aux|nul|prn|com\d|lpt\d)$/i.test(clean)?'Задача':clean
    for(let i=1;i<=10000;i++){
      const path=join(folder,stem+(i===1?'':'-'+i))
      try {await fs.mkdir(path);return path}
      catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
    }
    throw Error('Не удалось подобрать свободное имя папки.')
  }
  async catalog(){
    const {folder,tasks}=await this.list()
    const projects:Task[]=[]
    const recent=tasks.filter(t=>dirname(t.root)!==folder)
    if(!folder) return {folder,tasks,projects}
    const known=new Map(tasks.map(t=>[t.root,t]))
    try {
      await this.check(folder)
      for(const entry of await fs.readdir(folder,{withFileTypes:true})){
        if(!entry.isDirectory()) continue
        const root=join(folder,entry.name),file=join(root,'problem.json')
        try {
          const info=await fs.lstat(file)
          if(!info.isFile()||info.size>16*1024**2) continue
          const {title}=parseMeta((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''))
          projects.push({root,title,token:hash(root),id:known.get(root)?.id})
        } catch {continue}
      }
    } catch {return {folder,tasks,projects,warning:'Папка недоступна. Выберите другую папку задач.'}}
    projects.sort((a,b)=>a.title.localeCompare(b.title,'ru',{numeric:true}))
    return {folder,tasks:recent,projects}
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
    const {projects,tasks}=await this.catalog()
    const task=[...projects,...tasks].find(t=>t.token===token)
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
