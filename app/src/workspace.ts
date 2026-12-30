import {ImportProgress,type Parts} from './importProgress'
import {importWorkingPrograms} from './programImport'
import {partialImport} from './partialImport'
import {isDeepStrictEqual as equal} from 'node:util'
import {pathToFileURL} from 'node:url'
import {planAddProgram,applyProgramPlan,programPage,type AddProgram,type ProgramPlan} from './programs'
import type {ChooseName} from './materials'
import {projectStatus,sameDisk,type TestSummary} from './projectStatus'
import {compareSet,importWorkingSet,previewMapping,type MappingPlan,type RowMapping} from './testPull'
import {selectedUpdates} from './testUpdate'
import {TestHistory} from './testHistory'
import fs = require('node:fs/promises')
import {tmpdir} from 'node:os'
import {join,basename} from 'node:path'
import {supportedPackages} from './texPackages'
import {allImages,fetchImages,pushImages,references,repairImages} from './imageSync'
import {imageName,readImage,readResources,saveResources,type Resources} from './resources'
import {problemTex,previewKey,renderPdf} from './pdf'
import {entries,fillTests,inspectTests,testView,type TestPlan} from './testFiles'
import {readTestSheet,saveTestSheet,type TestSheet} from './testEditor'
import {auditTests,importSamples,packageSnapshot} from './testAudit'
import {reviewTest,pushTest} from './testPush'
import {Library} from './library'
import {Vault} from './vault'
import {app,safeStorage,dialog,shell,type BrowserWindow} from 'electron'
import {type LocalExamples, checkFields, fields, keys, type Key, type Fields} from './model'
import {snapshotExamples,examplesChanged,createProject,openProject,saveProject,type Project} from './project'
import {changes,origins,effects,hash,mergeFields,resolveFields,Storage,type Choices,type Merge} from './versions'
import {Polygon,polygonFailures,verifyImport,syncStatus,syncActions,pushBlock,pushChanges,commitWorkingCopy,sameRemote,type Remote,type Credentials} from './polygon'

import {languageDiff,incomingLanguages,resolveLanguages,languageChanges} from './languageSync'
type Preview = {
  test?:Awaited<ReturnType<typeof reviewTest>>
  mappingRevision?:string
  mapping?:MappingPlan
  setRevision?:string
  updates?:import('./testUpdate').Update[]
  translations?:ReturnType<typeof languageDiff>
  source:'history'|'disk'|'polygon'
  supplement?:LocalExamples
  before:string
  merge:Merge
  disk:Project
  remote?:Remote
  identity?:string
  sync?:ReturnType<typeof syncStatus>
  reviewed?:{images:Resources;result:Fields;target?:Fields;book?:Remote['book'];targetBook?:Remote['book']}
}
export type Request = {
  parts?:Parts
  draft:Fields & LocalExamples
  version?:string
  program?:AddProgram
  confirmReplacement?:boolean
  programStamp?:string
  currentTest?:string
  restoreExamples?:boolean
  mapping?:RowMapping
  update?:string|string[]
  pages?:import('./testFiles').TestPages
  choices?:Choices
  selected?:Key[]
  translated?:string[]
  sheet?:TestSheet
  auth?:Credentials
}

export class Workspace {
  project?:Project
  example=false
  private store=new Storage(join(app.getPath('userData'),'versions'))
  private library=new Library(app.getPath('userData'))
  private vault=new Vault(app.getPath('userData'),safeStorage)
  private progress?:ImportProgress
  cancelImport(){this.progress?.cancel()}
  private preview?:Preview
  private restorePlan?:{root:string;id:string;revision:string;examples:boolean}
  private testHistory(p:Project){return new TestHistory(app.getPath('userData'),p.root)}
  private async rememberTests(p:Project){
    try {await this.testHistory(p).checkpoint()}
    catch {return ' Не удалось сохранить начальный снимок тестов.'}
    return ''
  }
  private draftId?:string
  private auth?:Credentials
  private warning=''
  private image?:Awaited<ReturnType<typeof readImage>>

  private adding?:{project:Project;source:string;plan?:ProgramPlan}
  constructor(private win:BrowserWindow,private canDiscard:()=>boolean,private chooseName?:ChooseName) {}

  private async fileAction(p:Project,action:string,request:Request){
    if(action==='addProgram'){
      this.adding=undefined
      const picked=await dialog.showOpenDialog(this.win,{title:'Исходник или зависимость',properties:['openFile']})
      if(picked.canceled) return
      const source=picked.filePaths[0]
      this.adding={project:p,source}
      return {kind:'programPicked' as const,file:basename(source)}
    }
    let path=request.version
    if(action==='planProgram'||action==='applyProgram'){
      const adding=this.adding
      if(adding?.project!==p) throw Error('Выберите исходник заново.')
      const plan=adding.plan
      adding.plan=undefined
      if(action==='planProgram'){
        if(!request.program) throw Error('Укажите параметры файла.')
        adding.plan=await planAddProgram(p.root,adding.source,request.program)
        const {file,before,after,conflicts,revision}=adding.plan
        return {kind:'programPlan' as const,file,before,after,conflicts,revision}
      }
      if(!plan||plan.revision!==request.version) throw Error('Сначала сравните файлы.')
      await applyProgramPlan(plan,request.confirmReplacement)
      this.adding=undefined
      path=plan.input.path
    }
    const page=await programPage(p.root,path)
    if(action==='openProgram'){
      const {view}=page
      if(!view||!path||view.stamp!==request.programStamp) throw Error('Файл изменился. Обновите просмотр.')
      // Never pass a source or executable to the default OS file association.
      await shell.openExternal('vscode://file'+pathToFileURL(view.physical).pathname)
      return
    }
    return {kind:'files' as const,...page}
  }

  private testSummary?:TestSummary
  async status(){
    const p=this.project
    if(!p||this.example||p.readonly) return
    const result=await projectStatus(p,this.store,this.testSummary)
    if(p!==this.project) return
    this.testSummary=result.tests
    return result
  }

  private async pick() {
    const result=await dialog.showOpenDialog(this.win,{title:'Открыть папку задачи',properties:['openDirectory']})
    return result.canceled?undefined:result.filePaths[0]
  }
  private async record(p:Project,data:Fields & LocalExamples=p.data) {
    await this.store.record(p.root,{...data,examples:data.examples?.map(({input,output})=>({input,output})),
      exampleExtras:snapshotExamples(p,data)})
  }
  private async track(p:Project,id?:string) {
    try {await this.library.track(p.root,p.data.title,id)}
    catch {this.warning='Список задач недоступен. Откройте задачу через «Открыть папку».'}
  }
  private async saved(p:Project,id?:string) {
    await this.track(p,id)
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
  async statement(draft:import('./model').Problem) {
    const p=this.project
    const data={...draft,printSections:p?.data.printSections}
    if(p&&!problemTex(data).includes('\\includegraphics')){
      const pdf=await this.store.pdf(p.root,previewKey(data))
      if(pdf) return pdf
    }
    return renderPdf(data,p?.root)
  }
  private async createLocal(data:Request['draft'] & Pick<import('./model').Problem,'printSections'>,source?:Project,tests?:TestPlan,folderName=data.title,resources?:Resources,bind?:(root:string)=>Promise<void>) {
    await this.library.ensureFolder(app.getPath('documents'))
    const root=await this.library.reserve(folderName)
    if(!root) throw Error('Выберите папку задач.')
    try {return await createProject(root,data,source,tests,resources,bind)}
    catch(e){
      await fs.rmdir(root).catch(()=>{})
      throw e
    }
  }
  private async importZip() {
    const selected=await dialog.showOpenDialog(this.win,{title:'Архив Polygon',properties:['openFile'],
      filters:[{name:'ZIP',extensions:['zip']}]})
    if(selected.canceled || !this.canDiscard()) return
    const {readArchive}=await import('./archive.js')
    const {data,revision,pdf,tests,resources,skipped}=await readArchive(selected.filePaths[0],this.chooseName)
    const folder=await this.library.ensureFolder(app.getPath('documents'))
    const choice=dialog.showMessageBoxSync(this.win,{type:'question',message:data.title,
      detail:'Ревизия '+(revision??'—')+' · Примеров: '+data.examples.length+
        '\nЯзыки: '+[data.book?.primary??'russian',...Object.keys(data.book?.translations??{})].join(', ')+
        '\nВходов: '+[...tests.files.keys()].filter(k=>!k.endsWith('.a')).length+' · Ответов: '+
        [...tests.files.keys()].filter(k=>k.endsWith('.a')).length+
        '\nПеренесём тексты, лимиты, примеры и числовые пары tests/NN и NN.a. Изображений: '+resources.size+'.'+
        '\nДополнительных файлов: '+(tests.materials?.entries.size??0)+'. Программы не запускаются.'+
        (skipped?'\nГотовые PDF и HTML не экспортируются: '+skipped+'.':'')+'\nНовая задача в '+folder,
      buttons:['Отмена','Импортировать'],cancelId:0,defaultId:1})
    if(choice!==1) return
    const project=await this.createLocal(data,undefined,tests,data.title,resources)
    if(!project) return
    const {root}=project
    if(tests.files.size||tests.judging) this.warning=await this.rememberTests(project)
    if(pdf && (data.book?.primary??'russian')==='russian') try {await this.store.cachePdf(root,previewKey(project.data),pdf)}
    catch {this.warning='Исходный PDF не сохранён. Предпросмотр потребует локальной сборки.'}
    return this.saved(project)
  }
  private connect(auth?:Credentials) {
    if(!auth) throw Error('Укажите параметры подключения.')
    const key=auth.key || this.auth?.key
    const secret=auth.secret || this.auth?.secret
    if(!key||!secret||Boolean(auth.key)!==Boolean(auth.secret)) throw Error('Введите ключ и секрет вместе.')
    const credentials={key,secret,id:auth.id,pin:auth.pin}
    const api=new Polygon(credentials,join(app.getPath('userData'),'polygon-cache'))
    return {api,identity:hash(key)+'/'+auth.id,session:{id:auth.id,key,secret}}
  }
  private async compare(source:Preview['source'],request:Request,p:Project) {
    const disk=await openProject(p.root)
    if(disk.readonly) throw Error('Папка теперь доступна только для чтения.')
    if(source!=='disk') ensureDisk(p,disk)
    if(source==='disk' && examplesChanged(request.draft,p) &&
      JSON.stringify(p.data.examples)!==JSON.stringify(disk.data.examples))
      throw Error('Примеры изменены и на диске, и в редакторе. Сохраните копию, чтобы не потерять правки.')
    const local=fields(request.draft)
    checkFields(local)
    let common:Fields|null=p.data
    let other:Fields=fields(disk.data)
    let remote:Remote|undefined,identity:string|undefined
    let parts:Parts|undefined
    let bindingReason=''
    let sync:Preview['sync'],translations:Preview['translations']
    const d=request.draft
    const supplement:LocalExamples={book:d.book}
    if(examplesChanged(d,p)) Object.assign(supplement,{examples:d.examples,exampleSources:d.exampleSources,exampleExtras:d.exampleExtras})
    if(source==='disk' && JSON.stringify(p.data.book)!==JSON.stringify(disk.data.book)){
      if(JSON.stringify(d.book)!==JSON.stringify(p.data.book)&&JSON.stringify(d.book)!==JSON.stringify(disk.data.book))
        throw Error('Переводы изменены и на диске, и в редакторе. Сохраните локальную копию перед сравнением.')
      supplement.book=disk.data.book
    }
    if(source==='history') {
      const snapshot=await this.store.snapshot(p.root,request.version!)
      other=fields(snapshot)
      if(snapshot.examples!==undefined){
        supplement.examples=snapshot.examples
        supplement.exampleExtras=snapshot.exampleExtras??snapshot.examples.map(()=>null)
        supplement.exampleSources=undefined
        supplement.book=snapshot.book??(d.book?{primary:'russian',extra:{},translations:{}}:undefined)
      }
      common=local
    }
    if(source==='polygon') {
      if((d.book?.primary??'russian')!=='russian') throw Error('Сравнение с Polygon доступно для основного русского условия.')
      const conn=this.connect(request.auth)
      parts=await this.store.parts(p.root)
      const binding=await this.store.binding(p.root,conn.identity)
      if(parts&&!binding.base) throw Error(binding.reason)
      remote=parts?.statement===false?await conn.api.metadata():await conn.api.read()
      this.auth=conn.session
      identity=conn.identity
      const {base,reason}=binding
      bindingReason=reason
      common=base?.data??null
      sync=syncStatus(base,local,remote)
      translations=languageDiff(base?.book,d.book,remote.book)
      if(translations.removed.length){
        sync={...sync,push:false,pull:false,blocked:'На сайте удалены разделы: '+translations.removed.join(', ')+'. Сохраните локальную копию и проверьте удаление.',status:'Изменился состав условия.'}
      } else if(translations.theirs.length&&remote.working===remote.revision){
        sync={...sync,push:false,pull:true,status:'На сайте изменились переводы или разделы. Сначала выполните Pull.'}
      } else if(base&&translations.mine.length&&!sync.pull&&!sync.blocked){
        sync={...sync,push:true,status:'Есть локальные правки переводов или разделов.'}
      }
      other=remote.data
      if(parts?.statement===false){
        common=other=local
        translations=undefined
        const baseRevision=parts.tests?(await this.store.testBase(p.root))?.revision??null:null
        sync={...sync,baseRevision,push:false,pull:false,status:parts.tests?
          'Условие не импортировано. Доступна сверка тестов.':parts.programs?
          'Программы загружены. Условие и тесты не импортированы.':'Загружены только название и лимиты.'}
      }
    }
    const merge=mergeFields(common,local,other)
    this.preview={source,merge,disk,remote,identity,sync,translations,supplement,before:JSON.stringify(d)}
    if(remote && sync) return {kind:'comparison' as const,remote,sync,actions:{...syncActions(sync,remote),
      ...(parts?.tests===false&&{compareTests:false,addTest:false}),
      ...(parts&&(!parts.statement||!parts.tests)&&{commit:false})},bindingReason,translations,
      origins:origins(common,local,other),conflicts:merge.conflicts.map(key=>({key,local:local[key],other:other[key],fragments:merge.fragments[key]}))}
    const additional=extraChanges(d,{book:supplement.book,examples:supplement.examples??disk.data.examples})
    return {kind:'preview' as const,source,merge,diff:changes(local,other),additional}
  }
  private current(request:Request,p:Project) {
    const plan=this.preview
    if(!plan || plan.disk.root!==p.root || plan.before!==JSON.stringify(request.draft))
      throw Error('Сравнение устарело. Откройте его заново.')
    return plan
  }
  private async transferSet(request:Request,p:Project,action:string){
    const plan=this.current(request,p)
    const {api,identity}=this.connect(request.auth)
    api.progress=this.progress
    const {remote}=plan
    if(plan.source!=='polygon'||!remote||identity!==plan.identity||remote.access!=='OWNER'||
      !(await this.store.binding(p.root,identity)).base) throw Error('Сначала сравните свою привязанную задачу.')
    const base=await this.store.testBase(p.root)
    if(!base) throw Error('Общей версии тестов нет. Для сравнения нужен импорт с тестами по ID.')
    ensureDisk(plan.disk,await openProject(p.root))
    if(examplesChanged(request.draft,p)) throw Error('Сначала сохраните примеры.')
    if(action==='mapTests'){
      plan.setRevision=undefined
      const {revision,...rows}=await previewMapping(api,p,remote,base)
      plan.mappingRevision=revision
      return {kind:'testMapping' as const,...rows}
    }
    const previous=plan.setRevision
    const apply=action!=='compareTests'
    if(!apply){
      plan.setRevision=undefined
      if(request.mapping&&!plan.mappingRevision) throw Error('Сначала откройте сопоставление тестов.')
      plan.mapping=request.mapping?{rows:structuredClone(request.mapping),revision:plan.mappingRevision!}:undefined
    }
    if(apply&&!previous) throw Error('Сначала сравните набор тестов.')
    const selected=action==='updateTests'?selectedUpdates(plan.updates??[],request.update):undefined
    if(selected){
      const deleting=selected.filter(c=>c.key.startsWith('delete:'))
      if(deleting.length&&deleting.length!==selected.length) throw Error('Подтвердите удаление отдельно.')
      const summary=selected.length<=4?selected.map(c=>c.label+'\n'+c.detail).join('\n\n'):''
      const detail=summary&&summary.length<=600&&summary.split('\n').length<=12
        ?summary:'Выбрано правок: '+selected.length+'. Полный список показан в окне проверки.'
      const choice=dialog.showMessageBoxSync(this.win,{type:'question',message:deleting.length?'Удалить тесты из Polygon?':'Изменить черновик Polygon?',
        detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+'\n'+(deleting.length?
          deleting.map(c=>c.label).join(', ')+'\nСвязанные примеры исчезнут, на сайте возможны пропуски номеров. Ревизия не создаётся.':
          detail+'\nФайлы .a не отправляются. Ревизия не создаётся.'),
        buttons:['Отмена',(deleting.length?'Удалить (':'Отправить (')+selected.length+')'],cancelId:0,defaultId:0})
      if(choice!==1) return
    }
    const invalidate=()=>{
      plan.setRevision=undefined
      plan.updates=undefined
    }
    // A rejected combination can be corrected until the first write starts.
    if(!selected) invalidate()
    const {revision,...report}=await compareSet(api,p,remote,base,apply?{
      revision:previous!,choices:selected?undefined:request.choices??{},update:selected?.map(c=>c.key),history:this.testHistory(p),
      confirmRemoval:ids=>dialog.showMessageBoxSync(this.win,{type:'warning',message:'Удалить тесты из папки при Pull?',
        detail:ids.join(', ')+'\nСвязанные примеры будут убраны. Прежние файлы сохранятся в истории набора.',
        buttons:['Отмена','Удалить из папки'],defaultId:0,cancelId:0})===1,
      readBase:()=>this.store.testBase(p.root),beforePush:invalidate,
      bind:snapshot=>this.store.bindTests(p.root,identity,snapshot)
    }:undefined,plan.mapping)
    if(apply&&!report.notice){
      this.preview=undefined
      if(selected) return {kind:'testSent' as const,message:'В черновике Polygon #'+remote.id+' проверено правок: '+selected.length+'.'}
      return {kind:'testSent' as const,restoredExamples:p.data.examples,message:'warning' in report?report.warning:'Набор tests и связанные примеры сохранены в папке. В Polygon ничего не отправлено.'}
    }
    if(report.notice){
      plan.remote=report.remote
      plan.test=undefined
      plan.reviewed=undefined
      plan.sync=undefined
    }
    plan.setRevision=revision
    plan.updates=report.updates
    return {kind:'setComparison' as const,...report}
  }
  private async testTransfer(request:Request,p:Project,send:boolean){
    const plan=this.current(request,p)
    const {remote,sync}=plan
    const {api,identity}=this.connect(request.auth)
    const common=await this.store.common(p.root,identity)
    const revision=(await this.store.parts(p.root))?.statement===false?
      (await this.store.testBase(p.root))?.revision:common?.revision
    if(plan.source!=='polygon'||!remote||!sync||!syncActions(sync,remote).addTest||identity!==plan.identity||
       !common||revision!==remote.revision)
      throw Error('Для Push теста сравните свою привязанную задачу и выполните Pull при необходимости.')
    ensureDisk(plan.disk,await openProject(p.root))
    if(!send){
      plan.test=undefined
      const test=await reviewTest(api,p,remote)
      plan.test=test
      return {kind:'testReview' as const,remote,file:test.file,index:test.index,group:test.group,
        create:test.create,input:test.input.slice(0,4096),cut:test.input.length>4096,bytes:Buffer.byteLength(test.input)}
    }
    const test=plan.test
    if(!test) throw Error('Сначала проверьте отправку теста.')
    const choice=dialog.showMessageBoxSync(this.win,{type:'question',message:'Добавить тест в черновик Polygon?',
      detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+
        '\nВход tests/'+test.file+' → tests, № '+test.index+
        (test.group?'\n'+(test.create?'Новая группа: ':'Группа: ')+test.group:'\nБез группы')+
        '\nБез ответа .a, изменения условия и коммита.',
      buttons:['Отмена','Добавить в черновик'],cancelId:0,defaultId:0})
    if(choice!==1) return
    this.preview=undefined
    const result=await pushTest(api,p,remote,test,(before,after)=>dialog.showMessageBoxSync(this.win,{
      type:'question',message:'Применить настройки новой группы «'+after.name+'»?',
      detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · Тест № '+test.index+' уже в черновике.'+
        '\nНачисление: '+before.pointsPolicy+' → '+after.pointsPolicy+
        '\nОбратная связь: '+before.feedbackPolicy+' → '+after.feedbackPolicy+
        '\nЗависимости: нет → '+(after.dependencies.join(', ')||'нет')+
        '\nПри отмене тест останется в черновике.',
      buttons:['Отмена','Применить настройки'],cancelId:0,defaultId:0
    })===1)
    return {kind:'testSent' as const,message:'В черновике Polygon #'+remote.id+' проверен тест № '+test.index+
      (test.group?' · группа «'+test.group+'»':'')+'. Ответ .a не отправлялся. Ревизия не создана.'+
      (result.normalized?' Polygon заменил переводы строк на CRLF. Файл на диске не изменён.':'')}
  }
  private async review(request:Request,p:Project,push:boolean) {
    const plan=this.current(request,p)
    if(!plan.remote || !plan.sync) throw Error('Сначала сравните с Polygon.')
    plan.reviewed=undefined
    if(!(push?plan.sync.push:plan.sync.pull)) throw Error(plan.sync.blocked||plan.sync.status)
    const translated=plan.translations!
    const chosen=translated.mine.filter(item=>request.translated?.includes(item.id))
    const local=plan.supplement?.book
    const incoming=incomingLanguages(translated,request.choices??{})
    const book=!push&&incoming.length?resolveLanguages(local,incoming):local
    const targetBook=push&&chosen.length?resolveLanguages(plan.remote.book,chosen):plan.remote.book
    const primary=push&&(!chosen.length||request.selected?.length)
    const impact=effects(plan.merge,request.choices??{},plan.disk.data,primary?request.selected??[]:undefined)
    const {result,server,disk,editor}=impact
    const target=impact.target??(push?fields(plan.remote.data):undefined)
    const names=push?references([...server.map(x=>target?.[x.key]),...chosen.map(x=>x.value)],true):new Set<string>()
    const images=await readResources(p.root,names)
    for(const name of names) if(!images.has(name)) throw Error('Нет изображения '+name+' в statement/resources. Повторите импорт по ID или вставьте файл заново.')
    const blocked=pushBlock(plan.remote,target)
    if(push && blocked) throw Error(blocked)
    plan.reviewed={result,target,book,targetBook,images}
    const unsaved=keys.some(k=>plan.merge.local[k]!==plan.disk.data[k])
    return {kind:'impact' as const,push,canPushCommit:push&&plan.remote.modified===false&&(await this.store.parts(p.root))?.tests!==false,server,disk,images:[...images.keys()],packages:book?.packages,languageServer:languageChanges(plan.remote.book,targetBook),
      languageDisk:languageChanges(plan.disk.data.book,book),editor:unsaved?editor:null}
  }
  private async commit(request:Request,p:Project) {
    const {remote,identity,sync,disk}=this.current(request,p)
    if(!remote||!sync||!syncActions(sync,remote).commit)
      throw Error('Сначала сравните рабочую копию с Polygon и получите изменения.')
    const conn=this.connect(request.auth)
    if(conn.identity!==identity) throw Error('Выбран другой ключ или ID. Сравните повторно.')
    const choice=dialog.showMessageBoxSync(this.win,{type:'question',
      message:'Создать ревизию из черновика Polygon?',
      detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+
        '\nВ ревизию войдёт вся рабочая копия на сайте, включая изменения тестов и файлов, которые PolyDesk не показывает.'+
        '\nЛокальные правки не отправятся. Коммит без email-уведомлений.',
      buttons:['Отмена','Создать ревизию'],cancelId:0,defaultId:0})
    if(choice!==1) return
    ensureDisk(disk,await openProject(disk.root))
    this.preview=undefined
    const base=await commitWorkingCopy(conn.api,remote)
    let message=commitMessage(base)
    try {await this.store.bind(p.root,conn.identity,base.data,base.working,base.book)}
    catch {message+=' Не удалось сохранить общую версию. Сравните заново.'}
    return {kind:'committed' as const,message}
  }
  private async apply(request:Request,p:Project,action:'accept'|'push'|'pushCommit') {
    const push=action!=='accept', commit=action==='pushCommit'
    const plan=this.current(request,p)
    if(plan.remote && (!plan.reviewed || !!plan.reviewed.target!==push)) throw Error('Сначала проверьте результат слияния.')
    const result=plan.reviewed?.result??resolveFields(plan.merge,request.choices??{})
    const {disk,remote,identity}=plan
    ensureDisk(disk,await openProject(disk.root))
    let serverResult=''
    let base=remote
    if(remote && identity) {
      const conn=this.connect(request.auth)
      if(conn.identity!==identity) throw Error('Выбран другой ключ или ID. Сравните повторно.')
      const target=plan.reviewed?.target
      if(push && target) {
        if(commit&&remote.modified!==false) throw Error('Сначала проверьте существующий черновик Polygon.')
        const updated=keys.filter(k=>remote.data[k]!==target[k])
        const changes=languageChanges(remote.book,plan.reviewed?.targetBook)
        if(!updated.length&&!changes.length) throw Error('Для отправки нет изменений. Примените результат локально.')
        const images=plan.reviewed!.images
        const labels={title:'Название',timeLimitMs:'Время',memoryLimitMb:'Память',legend:'Условие',
          input:'Ввод',output:'Вывод',notes:'Примечание'}
        const choice=dialog.showMessageBoxSync(this.win,{type:'question',
          message:commit?'Отправить изменения и создать ревизию Polygon?':'Записать изменения в черновик Polygon?',
          detail:remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+
            '\n'+updated.map(k=>labels[k]).concat(changes.map(x=>x.id)).join(', ')+
            (images.size?'\nИзображения: '+[...images.keys()].join(', '):'')+
            (remote.modified?'\nВ рабочей копии есть незавершённые правки.':'')+
            (commit?'\nПосле проверки будет создана ревизия всей рабочей копии без email-уведомлений.':
              '\nРевизия не будет зафиксирована.')+' Результат сохранится и в локальной папке.',
          buttons:['Отмена',commit?'Отправить и создать ревизию':'Отправить в черновик'],cancelId:0,defaultId:0})
        if(choice!==1) return
        await this.record(disk)
        await this.record(disk,request.draft)
        ensureDisk(disk,await openProject(disk.root))
        this.preview=undefined
        const verified=await pushImages(conn.api,remote,p.root,images)
        base=await pushChanges(conn.api,verified,target,plan.reviewed?.targetBook)
        if(commit) {
          try {base=await commitWorkingCopy(conn.api,base)}
          catch(e) {throw Error('Push в рабочую копию #'+remote.id+' проверен. '+(e instanceof Error?e.message:'Сравните заново.'))}
          serverResult=commitMessage(base)
        } else serverResult='Изменения проверены в черновике Polygon #'+remote.id+'. Чтобы создать ревизию, откройте сравнение и нажмите «Коммит черновика».'
      } else if(!sameRemote(remote,await conn.api.read())) {
        throw Error('В Polygon уже есть новые правки. Сравните повторно.')
      } else {
        const names=allImages(result,plan.reviewed?.book)
        const incoming=allImages(remote.data,remote.book)
        for(const name of names) if(!incoming.has(name)) names.delete(name)
        await saveResources(p.root,await fetchImages(conn.api,names))
      }
    } else if(push) throw Error('Для отправки сначала сравните с Polygon.')
    try {
      ensureDisk(disk,await openProject(disk.root))
      await this.record(disk)
      await this.record(disk,request.draft)
      const next=await saveProject(disk,{...result,...plan.supplement,book:plan.reviewed?.book??plan.supplement?.book})
      if(identity && base) {
        try {await this.store.bind(p.root,identity,base.data,base.working,base.book)}
        catch {this.warning='Не удалось сохранить общую версию. При следующем сравнении проверьте все различия.'}
      }
      const saved=await this.saved(next,remote && String(remote.id))
      return {...saved,warning:[serverResult,saved.warning].filter(Boolean).join(' ')}
    } catch (e) {
      if(push) throw Error(serverResult+' Локальное сохранение не завершилось. Сравните заново. '+(e instanceof Error?e.message:''))
      throw e
    }
  }

  private async chooseFolder(){
    const result=await dialog.showOpenDialog(this.win,{title:'Рабочая папка PolyDesk',
      buttonLabel:'Выбрать папку',properties:['openDirectory','createDirectory']})
    if(result.canceled) return false
    await this.library.choose(result.filePaths[0])
    return true
  }
  private async access() {
    const stored=await this.vault.exists()
    let message=''
    if(!this.auth && stored) {
      const pair=await this.vault.read().catch(()=>undefined)
      if(pair) this.auth={...pair,id:''}
      else message='Не удалось открыть сохранённый ключ. Введите данные вручную.'
    }
    const id=this.project&&!this.example?await this.store.problemId(this.project.root):undefined
    return {kind:'access' as const,available:!!this.auth,stored,message,id}
  }
  private async packageZip(auth?:Credentials) {
    const {api,session}=this.connect(auth)
    const plan=await api.packageInfo()
    this.auth=session
    const choice=dialog.showMessageBoxSync(this.win,{type:'question',message:'Готовый пакет задачи #'+session.id,
      detail:plan.detail,buttons:['Отмена','Скачать ZIP с тестами'],cancelId:0,defaultId:0})
    if(choice!==1) return
    const out=await dialog.showSaveDialog(this.win,{title:'Сохранить архив с тестами',
      defaultPath:'polygon-'+session.id+'-r'+plan.revision+'.zip',filters:[{name:'ZIP',extensions:['zip']}]})
    if(out.canceled||!out.filePath) return
    if(!out.filePath.toLowerCase().endsWith('.zip')) throw Error('Укажите имя с расширением .zip.')
    const count=await api.downloadPackage(plan,out.filePath)
    return {kind:'archive' as const,count,revision:plan.revision}
  }
  private async importWithTests(api:Polygon,identity:string,existing?:{project:Project;revision:number|null},programs?:boolean){
    const {checkImportTests,keepPackage,currentPackage}=await import('./packages.js')
    api.progress?.step('Условие и переводы')
    const remote=await api.read(programs===true,true)
    if(remote.working!==remote.revision||!Number.isSafeInteger(remote.revision)||remote.revision<0)
      throw Error('Проверьте ревизию рабочей копии Polygon.')
    if(existing&&existing.revision!==remote.revision)
      throw Error('Общая ревизия отличается от пакета. Сравните задачу с Polygon перед загрузкой тестов.')
    const temp=await fs.mkdtemp(join(tmpdir(),'polydesk-package-'))
    let current:Awaited<ReturnType<typeof currentPackage>>
    try {
      const cache=await api.cache?.(remote)
      current=await currentPackage(api,remote,temp,cache)
      if(!current&&remote.access!=='OWNER') throw Error('Для импорта нужен готовый пакет текущей ревизии без правок в рабочей копии.')

      let tests:TestPlan,examples:Project['data']['examples'],message:string
      let resources:Resources=new Map(),templates:string[]|undefined
      let recheck:(()=>Promise<void>)|undefined
      if(current){
        const {file,count}=current
        api.progress?.step('Проверка ZIP',count,count)
        const {readArchive}=await import('./archive.js')
        const archive=await readArchive(file,this.chooseName,programs!==false)
        if(archive.revision!==remote.revision) throw Error('Ревизия архива не совпадает с задачей.')
        tests=archive.tests
        examples=archive.data.examples
        resources=archive.resources
        templates=archive.data.book?.packages
        checkImportTests(tests,count,archive.materialPaths)
        if(remote.access==='OWNER'){
          const list=await api.call('problem.tests',{problemId:String(remote.id),testset:'tests',noInputs:'true'})
          importSamples(tests,examples,list as Parameters<typeof importSamples>[2])
          if(Array.isArray(list)&&list.some(t=>t.manual===false)) tests.script=await api.generationScript()
        }
        tests.digests=new Map()
        const editable=[...tests.files.keys()].filter(name=>!name.endsWith('.a')).length
        const answers=tests.files.size-editable
        if(answers&&answers!==editable) throw Error('В ZIP неполный набор ответов.')
        if(!answers&&remote.access==='OWNER'){
          const solutions=await api.call('problem.solutions',{problemId:String(remote.id)}) as {tag:string}[]
          if(!Array.isArray(solutions)||solutions.some(s=>typeof s?.tag!=='string'||s.tag==='MA'))
            throw Error('В ZIP нет ожидаемых ответов.')
        }
        message='Импортировано тестов: '+editable+'. Дополнительных файлов: '+(tests.materials?.entries.size??0)+'.'
        if(!answers) message+=remote.access==='OWNER'?' Без ответов — нет основного решения.':' В ZIP нет ответов.'
      } else {
        const working=await importWorkingSet(api,remote,temp,{cache})
        tests=working.tests
        examples=working.examples
        const imported=programs?await importWorkingPrograms(api,remote,temp,cache,this.chooseName,working.first):undefined
        recheck=async()=>{
          const checked=await working.recheck?.()
          await imported?.recheck(checked)
        }
        message='Из рабочей копии Polygon импортировано тестов: '+working.count+'. '+
          (working.hasAnswers?'':'Без ответов — нет основного решения. ')
        if(imported){
          tests.materials=imported.materials
          templates=imported.packages
          message+=imported.message
        } else message+='ZIP и материалы пакета не загружены.'
      }
      if(!existing){
        api.progress?.step('Ресурсы условия')
        if(remote.book){
          const packages=templates??await api.statementPackages()
          if(packages.length) remote.book.packages=packages
        }
        const names=allImages(remote.data,remote.book)
        if(!current) for(const name of await api.imageNames()) if(imageName.test(name)) names.add(name)
        await fetchImages(api,names,resources)
      }
      api.progress?.step('Повторная сверка')
      await recheck?.()
      await verifyImport(api,remote,()=>api.read(programs===true),cache)
      api.progress?.installing()
      const bind=async(root:string)=>{
        await this.store.bindTests(root,identity,packageSnapshot(tests,remote.revision))
        if(existing) return
        try {await this.store.bind(root,identity,remote.data,remote.revision,remote.book,{statement:true,tests:true,programs:programs??!!tests.materials})}
        catch(error){await this.store.bindTests(root,identity,null);throw error}
      }
      const project=existing?.project??await this.createLocal({...remote.data,printSections:remote.printSections,book:remote.book,examples},
        undefined,tests,'polygon-'+remote.id,resources,bind)
      if(existing){
        ensureDisk(project,await openProject(project.root))
        const {installMaterials}=await import('./materials.js')
        const rollback=await installMaterials(project.root,tests)
        try {
          const undoImages=await saveResources(project.root,resources)
          try {
            if(resources.size) await readResources(project.root)
            await fillTests(project.root,tests,()=>bind(project.root))
          } catch(e){await undoImages?.();throw e}
        } catch(e){await rollback?.();throw e}
      }
      message+=await this.rememberTests(project)
      if(current&&programs!==false) try {message+=' Исходный пакет: '+await keepPackage(current.file,project.root,remote.id,remote.revision)+'.'}
      catch {message+=' Не удалось сохранить исходный ZIP. Скачайте его отдельно.'}
      return {project,remote,message}
    } catch(error){
      api.progress?.check()
      if(!polygonFailures(error).length) await current?.invalidate()
      throw error
    } finally {await fs.rm(temp,{recursive:true,force:true})}
  }
  private async withProgress<T>(operation:(progress:ImportProgress)=>Promise<T>){
    const progress=this.progress=new ImportProgress(value=>this.win.webContents?.send('import-progress',value))
    try {
      const result=await operation(progress)
      progress.check()
      return result
    } catch(error){
      progress.check()
      throw error
    } finally {this.progress=undefined}
  }
  private download(request:Request){
    return this.withProgress(async progress=>{
      const result=await this.downloadParts(request,progress)
      if(result?.kind==='state') result.warning+=' '+progress.summary()
      if(result?.kind==='existing') result.message+=' '+progress.summary()
      return result
    })
  }
  private async downloadParts({auth,parts={statement:true,tests:true},draft}:Request,progress:ImportProgress) {
    if(typeof parts?.statement!=='boolean'||typeof parts.tests!=='boolean'||parts.programs!==undefined&&typeof parts.programs!=='boolean') throw Error('Проверьте выбор частей задачи.')
    if(!auth || !/^[1-9]\d{0,14}$/.test(auth.id)) throw Error('Укажите ID задачи.')
    await this.library.ensureFolder(app.getPath('documents'))
    const dest=this.project&&await this.store.problemId(this.project.root)===auth.id?
      {root:this.project.root,existing:true}:await this.library.destination(auth.id)
    if(!dest) return
    const {root}=dest
    const existing=dest.existing||await this.store.problemId(root)===auth.id&&await fs.lstat(root).then(s=>s.isDirectory(),()=>false)
    const active=existing&&this.project?.root===root
    if(!active&&!this.canDiscard()) return
    const projectHere=existing?(active?this.project!:await openProject(root)):undefined
    const prior=existing?await this.store.parts(root):undefined
    const add={statement:parts.statement&&!prior?.statement,tests:parts.tests&&!prior?.tests,
      programs:parts.programs===undefined?undefined:parts.programs&&!prior?.programs}
    if(existing&&!prior&&add.programs){
      add.statement=false
      add.tests=parts.tests&&!await this.store.testBase(root)&&(await entries(root)).every(name=>name==='README.md')
    }
    const legacyTests=existing&&!prior&&parts.tests&&!parts.statement&&
      (await entries(root)).every(name=>name==='README.md')&&!await this.store.testBase(root)
    const firstPartial=!existing&&(!parts.statement||!parts.tests)
    if(firstPartial||legacyTests||existing&&add.programs||prior&&(add.statement||add.tests)){
      if(active&&draft&&projectHere&&(keys.some(k=>draft[k]!==projectHere.data[k])||
        !equal(draft.book,projectHere.data.book)||examplesChanged(draft,projectHere)))
        throw Error('Сначала сохраните локальные изменения.')
      const {api,identity,session}=this.connect(auth)
      api.progress=progress
      const result=await partialImport(api,this.store,identity,add,
        (data,tests,images,bind)=>this.createLocal(data,undefined,tests,'polygon-'+auth.id,images,bind),
        projectHere?{project:projectHere,parts:prior}:undefined,this.chooseName)
      this.auth=session
      this.warning=result.message+(add.tests?await this.rememberTests(result.project):'')
      return this.saved(result.project,auth.id)
    }
    if(projectHere) {
      const project=projectHere
      const names=parts.statement&&prior?.statement!==false?allImages(project.data,project.data.book):new Set<string>()
      let message=''
      const checkTests=parts.tests&&prior?.tests!==false
      const files=checkTests?await entries(root):[]
      const empty=checkTests&&!files.some(name=>/^\d+$/.test(name))
      const baseline=empty?await this.store.testBase(root):undefined
      const missing=empty&&!prior&&!baseline&&files.every(name=>name==='README.md')
      if(empty&&(!missing||project.readonly)&&baseline?.rows.length!==0)
        throw Error('В задаче нет входов. Проверьте локальные файлы и judging.xml. Дозагрузка не заменяет ваши данные.')
      if(!project.readonly){
        if(missing||names.size&&(auth.key||this.auth)){
          const {api,identity,session}=this.connect(auth)
          api.progress=progress
          const {base,reason}=await this.store.binding(root,identity)
          if(missing){
            if(!base) throw Error(reason+' Загрузка тестов остановлена.')
            message=(await this.importWithTests(api,identity,{project,revision:base.revision},parts.programs)).message+' '
            this.auth=session
          }
          if(base&&names.size){
            const count=await repairImages(api,root,names)
            if(count) message+='Загружено изображений: '+count+'. '
          }
        }
      }
      message+='Задача уже открыта. Выберите «Сравнить с Polygon» для проверки изменений.'
      if(active) return {kind:'existing' as const,message}
      this.warning=message
      return this.saved(project,auth.id)
    }
    const {api,identity,session}=this.connect(auth)
    api.progress=progress
    const {project,message}=await this.importWithTests(api,identity,undefined,parts.programs)
    this.auth=session
    this.warning=message
    return this.saved(project,session.id)
  }
  async handle(action:string,request:Request) {
    const p=this.project
    if(action==='texPackages') return {kind:'texPackages' as const,names:supportedPackages}
    if(action==='image'){
      this.image=undefined
      const picked=await dialog.showOpenDialog(this.win,{title:'Вставить изображение',properties:['openFile'],
        filters:[{name:'PNG и JPEG',extensions:['png','jpg','jpeg']}]})
      if(picked.canceled) return
      const file=picked.filePaths[0]
      const image=this.image=await readImage(file)
      return {kind:'image' as const,label:basename(file),preview:'data:image/'+(image.ext==='png'?'png':'jpeg')+';base64,'+image.bytes.toString('base64')}
    }
    if(action==='attach'){
      if(!p||p.readonly||this.example||!this.image) throw Error('Сначала сохраните задачу и выберите изображение.')
      const {name,bytes}=this.image
      await saveResources(p.root,new Map([[name,bytes]]))
      this.image=undefined
      return {kind:'attached' as const,name}
    }
    if(action==='cloud') return this.access()
    if(action==='transfer'){
      const access=await this.access()
      if(!p||!access.id||!access.available||p.readonly||this.example) return access
      const auth={id:access.id,key:'',secret:''}
      return this.compare('polygon',{...request,auth},p)
    }
    if(action==='remember') {
      const pair=request.auth
      if(!pair?.key||!pair.secret) throw Error('Введите ключ и секрет, чтобы их запомнить.')
      const stored=await this.vault.save(pair)
      this.auth={id:pair.id,key:pair.key,secret:pair.secret}
      return {...await this.access(),message:stored?'Ключ защищён хранилищем ОС.':
        'Хранилище ОС недоступно. Новые данные используются только до закрытия приложения.'}
    }
    if(action==='forget'){
      this.auth=undefined
      this.preview=undefined
      await this.vault.forget()
      return this.access()
    }
    if(action==='package') return this.packageZip(request.auth)
    if(action==='tasks'||action==='chooseFolder') {
      if(action==='chooseFolder') await this.chooseFolder()
      if(!(await this.library.list()).folder) await this.library.ensureFolder(app.getPath('documents')).catch(()=>{})
      const boundId=p&&!this.example&&!p.readonly?await this.store.problemId(p.root):undefined
      return {kind:'tasks' as const,boundId,...await this.library.catalog()}
    }
    if(action==='drafts'||action==='stash'||action==='recover'||action==='taskDraft') {
      const scoped=p&&!this.example&&!p.readonly ? new Storage(join(app.getPath('userData'),'versions',hash(p.root))) : undefined
      if(action==='stash'){
        if(!scoped) throw Error('Сначала сохраните задачу в папку.')
        await scoped.writeDraft(undefined,{...request.draft,exampleExtras:snapshotExamples(p!,request.draft)})
      }
      if(action==='drafts'||action==='stash')
        return {kind:'drafts' as const,list:await this.store.drafts(),attached:await scoped?.drafts()}
      if(!this.canDiscard()) return
      if(action==='taskDraft'){
        if(!scoped) throw Error('Откройте папку задачи.')
        const data=await scoped.readDraft(request.version!)
        this.preview=undefined
        return {...this.state(),recovery:data}
      }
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
    if(action==='refresh'&&p&&!this.example){
      this.project=await openProject(p.root)
      this.preview=undefined
      return this.state()
    }
    if(['files','addProgram','planProgram','applyProgram','openProgram'].includes(action)){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      return this.fileAction(p,action,request)
    }
    if(action==='checkTests'){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      const result=await auditTests(p,request.draft.examples??p.data.examples,await this.store.testBase(p.root))
      return {kind:'testAudit' as const,...result}
    }
    if(action==='testFolder'){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      await entries(p.root)
      const dir=join(p.root,'tests')
      await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
      await entries(p.root)
      if(await shell.openPath(dir)) throw Error('Не удалось открыть папку тестов.')
      return
    }
    if(action==='testHistory'||action==='checkpointTests'||action==='testVersion'||action==='restoreTests'){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      const history=this.testHistory(p)
      const plan=this.restorePlan
      this.restorePlan=undefined
      if(action==='testVersion'){
        const {id,revision,...diff}=await history.preview(request.version??'')
        this.restorePlan={root:p.root,id,revision,examples:diff.exampleChanges}
        return {kind:'testVersion' as const,id,...diff}
      }
      if(action!=='restoreTests'){
        if(action==='checkpointTests') await history.checkpoint()
        return {kind:'testHistory' as const,list:await history.list()}
      }
      if(!plan||plan.root!==p.root||plan.id!==request.version) throw Error('Сначала сравните снимок с файлами.')
      const restore=request.restoreExamples===true
      if(restore){
        if(!plan.examples||examplesChanged(request.draft,p)) throw Error('Сначала сохраните примеры и сравните снимок заново.')
        ensureDisk(p,await openProject(p.root))
      }
      await history.restore(plan.id,plan.revision,restore?async linked=>{
        ensureDisk(p,await openProject(p.root))
        this.project=await saveProject(p,{...p.data,...linked})
      }:undefined)
      this.preview=undefined
    }
    if(action==='tests'||action==='saveTests'||action==='testPair'||action==='restoreTests'){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      if(action==='testPair'){
        if(!request.version) throw Error('Укажите номер теста.')
        return {kind:'testPair' as const,id:request.version,pair:await testView(p.root,request.version,request.pages)}
      }
      if(action==='saveTests'){
        if(!request.sheet) throw Error('Сначала откройте набор тестов.')
        await this.testHistory(p).checkpoint()
        ensureDisk(p,await openProject(p.root))
        if(examplesChanged(request.draft,p)) throw Error('Сначала сохраните примеры.')
        await saveTestSheet(p,request.sheet,true)
        this.project=await openProject(p.root)
        this.preview=undefined
      }
      const view=await inspectTests(p.root,request.currentTest,true)
      let sheet:TestSheet|undefined
      try {sheet=await readTestSheet(p)}
      catch(e){view.warnings.push('Редактирование недоступно. '+(e as Error).message)}
      return {kind:'tests' as const,...view,sheet,restoredExamples:action==='saveTests'||action==='restoreTests'&&request.restoreExamples===true?this.project?.data.examples:undefined}
    }
    if(action==='export'){
      if(!p||this.example||p.readonly) throw Error('Сначала сохраните задачу.')
      const path=await this.library.zipPath(app.getPath('documents'),basename(p.root))
      ensureDisk(p,await openProject(p.root))
      const {exportArchive}=await import('./archive.js')
      await exportArchive(p,path)
      return {kind:'exported' as const,path}
    }
    if(action==='zip') return this.importZip()
    if(action==='download') return this.download(request)
    if(action==='open'||action==='task'||action==='sample'||action==='new') {
      const root=action==='task'?(await this.library.resolve(request.version!)).root:action==='open'?await this.pick():undefined
      if((!root&&action==='open')||!this.canDiscard()) return
      this.project=action==='new'?undefined:await openProject(root??join(__dirname,'../examples/sum'))
      if(root&&this.project) await this.track(this.project,await this.store.problemId(root).catch(()=>undefined))
      this.draftId=undefined
      this.example=action==='sample'
      this.preview=undefined
      return this.state()
    }
    if(p?.readonly) throw Error('Проект доступен только для чтения.')
    if(action==='copy'||(action==='save'&&(!p||this.example))) {
      const created=await this.createLocal(request.draft,p)
      if(!created) return
      if(!p && this.draftId) await this.store.clearDraft(this.draftId).catch(()=>{})
      return this.saved(created)
    }
    if(!p||this.example) throw Error('Сначала сохраните задачу в своей папке.')
    if(['mapTests','compareTests','pullTests','updateTests','reviewTest','pushTest','commit','pushCommit','reviewPush','reviewPull','push'].includes(action)){
      const parts=await this.store.parts(p.root)
      if(parts&&!parts.tests&&['mapTests','compareTests','pullTests','updateTests','reviewTest','pushTest','commit','pushCommit'].includes(action))
        throw Error('Набор тестов не импортирован.')
      if(parts&&!parts.statement&&['reviewPush','reviewPull','push','commit','pushCommit'].includes(action))
        throw Error('Условие не импортировано.')
    }
    switch(action) {
      case 'save': case 'auto': return this.replace(p,request.draft)
      case 'history':return {kind:'history' as const,list:await this.store.list(p.root)}
      case 'version':return this.compare('history',request,p)
      case 'disk':case 'polygon':return this.compare(action,request,p)
      case 'reviewPull':case 'reviewPush':return this.review(request,p,action==='reviewPush')
      case 'commit':return this.commit(request,p)
      case 'mapTests':case 'compareTests':return this.withProgress(()=>this.transferSet(request,p,action))
      case 'pullTests':case 'updateTests':return this.transferSet(request,p,action)
      case 'reviewTest':case 'pushTest':return this.testTransfer(request,p,action==='pushTest')
      case 'accept':case 'push':case 'pushCommit':return this.apply(request,p,action)
      default:throw Error('Неизвестная операция.')
    }
  }
}

function commitMessage(remote:Remote) {
  return 'Polygon #'+remote.id+' · Создана и проверена ревизия r'+remote.revision+' без email-уведомлений.'
}

function ensureDisk(a:Project,b:Project) {
  if(!sameDisk(a,b))
    throw Error('Папка изменилась. Выберите «Сравнить с диском» и повторите операцию.')
}

function extraChanges(left:LocalExamples,right:LocalExamples){
  const show=(d:LocalExamples)=>{
    const rows=new Map<string,string>()
    const b=d.book
    if(b?.packages?.length) rows.set('Пакеты LaTeX',b.packages.join(', '))
    for(const [lang,t] of Object.entries(b?{[b.primary]:b.extra,...b.translations}:{}))
      for(const [key,value] of Object.entries(t)) rows.set(lang+' · '+key,String(value))
    d.examples?.forEach((pair,i)=>{
      rows.set('Пример '+(i+1)+' · Ввод',pair.input)
      rows.set('Пример '+(i+1)+' · Вывод',pair.output)
    })
    return rows
  }
  const a=show(left),b=show(right)
  const stub={title:'',timeLimitMs:1,memoryLimitMb:1,input:'',output:'',notes:''}
  return [...new Set([...a.keys(),...b.keys()])].filter(k=>a.get(k)!==b.get(k)).map(label=>{
    const format=(m:Map<string,string>)=>m.has(label)?m.get(label)||'⟨пусто⟩':'⟨нет раздела⟩'
    const lines=changes({...stub,legend:format(a)},{...stub,legend:format(b)})[0]?.lines??[]
    return {label,lines}
  })
}
