import {join,basename} from 'node:path'
import {app,dialog,type BrowserWindow} from 'electron'
import {checkFields, fields, keys, type Key, type Fields} from './model'
import {createProject,openProject,saveProject,type Project} from './project'
import {changes,origins,effects,hash,mergeFields,resolveFields,Storage,type Choices,type Merge} from './versions'
import {Polygon,syncStatus,pushBlock,pushChanges,sameRemote,type Remote,type Credentials} from './polygon'

type Preview = {
  source:'history'|'disk'|'polygon'
  merge:Merge
  disk:Project
  remote?:Remote
  identity?:string
  sync?:ReturnType<typeof syncStatus>
  reviewed?:{result:Fields;target?:Fields}
}
export type Request = {
  draft:Fields
  version?:string
  choices?:Choices
  selected?:Key[]
  auth?:Credentials
}

export class Workspace {
  project?:Project
  example=false
  private store=new Storage(join(app.getPath('userData'),'versions'))
  private preview?:Preview
  private draftId?:string
  private auth?:Credentials
  private warning=''

  constructor(private win:BrowserWindow,private canDiscard:()=>boolean) {}

  private async pick(create:boolean) {
    const result=await dialog.showOpenDialog(this.win,{
      title:create?'Выберите пустую папку для задачи':'Открыть папку задачи',
      buttonLabel:create?'Сохранить в папке':'Открыть',
      properties:create?['openDirectory','createDirectory']:['openDirectory']
    })
    return result.canceled?undefined:result.filePaths[0]
  }
  private async record(p:Project,data:Fields=p.data) {
    await this.store.record(p.root,data)
  }
  private async saved(p:Project) {
    this.draftId=undefined
    this.project=p
    this.example=false
    this.preview=undefined
    try {await this.record(p)} catch {this.warning='Файлы сохранены, но история временно недоступна.'}
    return this.state()
  }
  private state() {
    const {project,example}=this
    const warning=this.warning
    this.warning=''
    return {kind:'state' as const,data:project?.data,readonly:project?.readonly,
      folder:project && basename(project.root),example,warning}
  }
  private async replace(p:Project,draft:Fields) {
    await this.record(p)
    return this.saved(await saveProject(p,draft))
  }
  private async importZip() {
    const selected=await dialog.showOpenDialog(this.win,{title:'Архив Polygon',properties:['openFile'],
      filters:[{name:'ZIP',extensions:['zip']}]})
    if(selected.canceled || !this.canDiscard()) return
    const {readArchive}=await import('./archive.js')
    const {data,revision}=await readArchive(selected.filePaths[0])
    const choice=dialog.showMessageBoxSync(this.win,{type:'question',message:data.title,
      detail:'Ревизия '+(revision??'—')+' · Примеров: '+data.examples.length+
        '\nИмпортируем русское условие, лимиты и примеры. Другие языки, разбор, оценивание, вложения, решения и тесты останутся в исходном ZIP.',
      buttons:['Отмена','Выбрать пустую папку'],cancelId:0,defaultId:1})
    if(choice!==1) return
    const root=await this.pick(true)
    if(root) return this.saved(await createProject(root,data))
  }
  private connect(auth?:Credentials) {
    if(!auth) throw Error('Укажите параметры подключения.')
    const key=auth.key || this.auth?.key
    const secret=auth.secret || this.auth?.secret
    if(!key||!secret||Boolean(auth.key)!==Boolean(auth.secret)) throw Error('Введите ключ и секрет вместе.')
    const credentials={key,secret,id:auth.id,pin:auth.pin}
    const api=new Polygon(credentials)
    return {api,identity:hash(key)+'/'+auth.id,session:{id:auth.id,key,secret}}
  }
  private async compare(source:Preview['source'],request:Request,p:Project) {
    const disk=await openProject(p.root)
    if(disk.readonly) throw Error('Папка теперь доступна только для чтения.')
    if(source!=='disk') ensureDisk(p,disk)
    const local=fields(request.draft)
    checkFields(local)
    let common:Fields|null=p.data
    let other:Fields=fields(disk.data)
    let remote:Remote|undefined,identity:string|undefined
    let sync:Preview['sync']
    if(source==='history') {
      other=await this.store.version(p.root,request.version!)
      common=local
    }
    if(source==='polygon') {
      const conn=this.connect(request.auth)
      remote=await conn.api.read()
      this.auth=conn.session
      identity=conn.identity
      const base=await this.store.common(p.root,identity)
      common=base?.data??null
      sync=syncStatus(base,local,remote)
      other=remote.data
    }
    const merge=mergeFields(common,local,other)
    this.preview={source,merge,disk,remote,identity,sync}
    if(remote && sync) return {kind:'comparison' as const,remote,sync,
      origins:origins(common,local,other),conflicts:merge.conflicts.map(key=>({key,local:local[key],other:other[key]}))}
    return {kind:'preview' as const,source,merge,diff:changes(local,other)}
  }
  private current(request:Request,p:Project) {
    const plan=this.preview
    if(!plan || plan.disk.root!==p.root || keys.some(k=>plan.merge.local[k]!==request.draft[k]))
      throw Error('Сравнение устарело. Откройте его заново.')
    return plan
  }
  private review(request:Request,p:Project,push:boolean) {
    const plan=this.current(request,p)
    if(!plan.remote || !plan.sync) throw Error('Сначала сравните с Polygon.')
    plan.reviewed=undefined
    if(!(push?plan.sync.push:plan.sync.pull)) throw Error(plan.sync.blocked||plan.sync.status)
    const {result,target,server,disk,editor}=effects(plan.merge,request.choices??{},plan.disk.data,
      push?request.selected??[]:undefined)
    const blocked=pushBlock(plan.remote,target)
    if(push && blocked) throw Error(blocked)
    plan.reviewed={result,target}
    const unsaved=keys.some(k=>plan.merge.local[k]!==plan.disk.data[k])
    return {kind:'impact' as const,push,server,disk,editor:unsaved?editor:null}
  }
  private async apply(request:Request,p:Project,push:boolean) {
    const plan=this.current(request,p)
    if(plan.remote && (!plan.reviewed || !!plan.reviewed.target!==push)) throw Error('Сначала проверьте результат слияния.')
    const result=plan.reviewed?.result??resolveFields(plan.merge,request.choices??{})
    const {disk,remote,identity}=plan
    ensureDisk(disk,await openProject(disk.root))
    let base=remote
    if(remote && identity) {
      const conn=this.connect(request.auth)
      if(conn.identity!==identity) throw Error('Выбран другой ключ или ID. Сравните повторно.')
      const target=plan.reviewed?.target
      if(push && target) {
        const updated=keys.filter(k=>remote.data[k]!==target[k])
        if(!updated.length) throw Error('Для отправки нет изменений. Примените результат локально.')
        const labels={title:'Название',timeLimitMs:'Время',memoryLimitMb:'Память',legend:'Условие',
          input:'Ввод',output:'Вывод',notes:'Примечание'}
        const choice=dialog.showMessageBoxSync(this.win,{type:'question',
          message:'Записать изменения в черновик Polygon?',
          detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+
            '\n'+updated.map(k=>labels[k]).join(', ')+
            (remote.modified?'\nВ рабочей копии есть незавершённые правки.':'')+
            '\nРевизия не будет зафиксирована. Результат сохранится и в локальной папке.',
          buttons:['Отмена','Отправить в черновик'],cancelId:0,defaultId:0})
        if(choice!==1) return
        await this.record(disk)
        await this.record(disk,request.draft)
        ensureDisk(disk,await openProject(disk.root))
        this.preview=undefined
        base=await pushChanges(conn.api,remote,target)
      } else if(!sameRemote(remote,await conn.api.read())) {
        throw Error('В Polygon уже есть новые правки. Сравните повторно.')
      }
    } else if(push) throw Error('Для отправки сначала сравните с Polygon.')
    try {
      ensureDisk(disk,await openProject(disk.root))
      await this.record(disk)
      await this.record(disk,request.draft)
      const next=await saveProject(disk,result)
      if(identity && base) {
        try {await this.store.bind(p.root,identity,base.data,base.working)}
        catch {this.warning='Не удалось сохранить общую версию. При следующем сравнении проверьте все различия.'}
      }
      return this.saved(next)
    } catch (e) {
      if(push) throw Error('Polygon принял изменения, но локальное сохранение не завершилось. Сравните заново.')
      throw e
    }
  }

  async handle(action:string,request:Request) {
    const p=this.project
    if(action==='drafts') return {kind:'drafts' as const,list:await this.store.drafts()}
    if(action==='recover') {
      if(!this.canDiscard()) return
      const data=await this.store.readDraft(request.version!)
      this.project=undefined
      this.draftId=request.version
      this.example=false
      this.preview=undefined
      return {...this.state(),recovery:data}
    }
    if(action==='auto'&&!p) {
      this.draftId=await this.store.writeDraft(this.draftId,request.draft)
      return {kind:'drafted' as const}
    }
    if(action==='forget') {this.auth=undefined; this.preview=undefined; return {kind:'forgot' as const}}
    if(action==='zip') return this.importZip()
    if(action==='download') {
      if(!this.canDiscard()) return
      const {api,identity,session}=this.connect(request.auth)
      const remote=await api.read()
      this.auth=session
      const root=await this.pick(true)
      if(!root) return
      const next=await createProject(root,remote.data)
      try {await this.store.bind(root,identity,remote.data,remote.working)}
      catch {this.warning='Общая версия недоступна. При следующем сравнении проверьте все различия.'}
      return this.saved(next)
    }
    if(action==='open'||action==='sample'||action==='new') {
      const root=action==='open'?await this.pick(false):undefined
      if((!root&&action==='open')||!this.canDiscard()) return
      this.project=action==='new'?undefined:await openProject(root??join(__dirname,'../examples/sum'))
      this.draftId=undefined
      this.example=action==='sample'
      this.preview=undefined
      return this.state()
    }
    if(p?.readonly) throw Error('Проект доступен только для чтения.')
    if(action==='copy'||(action==='save'&&(!p||this.example))) {
      const root=await this.pick(true)
      if(!root) return
      const created=await createProject(root,request.draft,p)
      if(!p && this.draftId) await this.store.clearDraft(this.draftId).catch(()=>{})
      return this.saved(created)
    }
    if(!p||this.example) throw Error('Сначала сохраните задачу в своей папке.')
    switch(action) {
      case 'save': case 'auto': return this.replace(p,request.draft)
      case 'history':return {kind:'history' as const,list:await this.store.list(p.root)}
      case 'version':return this.compare('history',request,p)
      case 'disk':case 'polygon':return this.compare(action,request,p)
      case 'reviewPull':case 'reviewPush':return this.review(request,p,action==='reviewPush')
      case 'accept':case 'push':return this.apply(request,p,action==='push')
      default:throw Error('Неизвестная операция.')
    }
  }
}

function ensureDisk(a:Project,b:Project) {
  if([...a.original].some(([name,text])=>b.original.get(name)!==text))
    throw Error('Папка изменилась. Выберите «Сравнить с диском» и повторите операцию.')
}
