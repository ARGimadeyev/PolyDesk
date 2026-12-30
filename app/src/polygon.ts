import {setTimeout as delayMs} from 'node:timers/promises'
import {PolygonCache} from './polygonCache'
import type {ImportProgress} from './importProgress'
import {createHash,randomBytes} from 'node:crypto'
import {checkFields,fields,keys,type Fields} from './model'

import {templatePackages} from './texPackages'
import {checkImage,imageName} from './resources'
import type {Book} from './book'
import {languageChanges,remoteBook,resolveLanguages} from './languageSync'
type Params=Record<string,string>
export class GroupsDisabledError extends Error {
  constructor(){super('В Polygon отключены группы тестов. Проверьте настройки набора перед обменом группами.')}
}
class RateLimitError extends Error {
  constructor(){super('Polygon · HTTP 429. Слишком много запросов. Подождите и сравните задачу заново.')}
}
const retryReads=new Set(['problems.list','problem.info','problem.statements','problem.tests',
  'problem.viewTestGroup','problem.testInput','problem.testAnswer','problem.packages','problem.solutions',
  'problem.viewSolution','problem.checker','problem.validator','problem.extraValidators','problem.interactor',
  'problem.checkerTests','problem.validatorTests','problem.materials',
  'problem.package','problem.files','problem.viewFile','problem.statementResources','problem.viewStatementResource','problem.script'])
// Serialize admission through response headers. Sign only after the wait.
// A limit applies to the whole process, including clients created for a new action.
let queue=Promise.resolve()
let nextRequest=0,cooldown=0
const nextMethod=new Map<string,number>()
const frequent=new Set(['problems.list','problem.testInput','problem.testAnswer'])
function retryDelay(header:string|null,attempt:number){
  const seconds=header?.trim()
  if(seconds&&/^\d+$/.test(seconds)) return Math.max(2000,Number(seconds)*1000)
  if(seconds?.endsWith(' GMT')&&Number.isFinite(Date.parse(seconds)))
    return Math.max(2000,Date.parse(seconds)-Date.now())
  return 4000*2**attempt
}

export type Credentials={id:string; key:string; secret:string; pin?:string}
export type Remote={
  id:number; name:string; owner:string; revision:number; working:number|null; modified:boolean
  access:string; data:Fields; info?:object; book?:Book; printSections?:import('./model').PrintSections
}

export function signed(method:string, values:Params, key:string, secret:string,
  time=Math.floor(Date.now()/1000), prefix=randomBytes(3).toString('hex'),file?:Buffer) {
  const params:Params={...values,apiKey:key,time:String(time)}
  const hash=createHash('sha512').update(prefix+'/'+method+'?')
  const parts:Record<string,string|Buffer>=file?{...params,file}:params
  for(const [i,k] of Object.keys(parts).sort().entries())
    hash.update((i?'&':'')+k+'=').update(parts[k])
  const digest=hash.update('#'+secret).digest('hex')
  return new URLSearchParams({...params,apiSig:prefix+digest})
}

// Keep only transport metadata. Response bodies, request parameters and exception text may contain credentials.
type Failure={method:string;status?:number;retryAfter?:string;code?:string}
const networkCodes=new Set(['ECONNRESET','ECONNREFUSED','ECONNABORTED','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTFOUND',
  'ENETUNREACH','EHOSTUNREACH','ENETDOWN','EHOSTDOWN','EADDRNOTAVAIL','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED'])
const diagnostics=new WeakMap<Error|Response,Failure[]>()
export function polygonFailures(error:unknown):Failure[]{
  return error instanceof Error?diagnostics.get(error)??[]:[]
}

export function withFailures(error:Error,...sources:unknown[]){
  diagnostics.set(error,sources.flatMap(polygonFailures))
  return error
}

function transportError(error:unknown,method:string,response?:Response){
  const cause=error instanceof Error?error.cause:undefined
  const source=cause instanceof Error&&cause.cause?cause.cause:cause
  const code=source&&typeof source==='object'&&'code' in source?source.code:
    error instanceof Error&&'code' in error?error.code:undefined
  const retry=response?.headers.get('retry-after')
  const failure:Failure={method}
  if(response) failure.status=response.status
  if(retry&&(/^\d{1,12}$/.test(retry)||new Date(retry).toUTCString()===retry&&retry.endsWith(' GMT')))
    failure.retryAfter=retry
  if(typeof code==='string'&&networkCodes.has(code)) failure.code=code
  else if(error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)) failure.code=error.name
  const result=error instanceof Error?error:Error('Ошибка запроса Polygon.')
  const previous=response?diagnostics.get(response):undefined
  diagnostics.set(result,previous?[...previous,failure]:[failure])
  return result
}

async function matchesCrlfLength(path:string,expected:number,signal?:AbortSignal){
  const {createReadStream}=await import('node:fs')
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let size=0
  try {
    for await(const chunk of createReadStream(path)){
      signal?.throwIfAborted()
      const text=decoder.decode(chunk,{stream:true})
      if(/[\0\r]/.test(text)) return false
      size+=chunk.length
      for(const byte of chunk) if(byte===10) size++
      if(size>expected) return false
    }
    decoder.decode()
    return size===expected
  } catch(error){
    if((error as NodeJS.ErrnoException).code==='ERR_ENCODING_INVALID_ENCODED_DATA') return false
    throw error
  }
}

export class Polygon {
  progress?:ImportProgress
  constructor(private auth:Credentials,private cacheDir?:string) {
    if(!/^[1-9]\d{0,14}$/.test(auth.id) || !auth.key || !auth.secret)
      throw Error('Введите ID задачи, ключ и секрет API Polygon.')
  }
  private async request(method:string,values:Params,file?:Buffer):Promise<Response> {
    const failures:Error[]=[]
    for(let attempt=0;;attempt++){
      const task=queue.then(()=>this.send(method,values,attempt,file))
      queue=task.then(()=>undefined,()=>undefined)
      try {
        const response=await task
        if(failures.length) diagnostics.set(response,failures.flatMap(polygonFailures))
        return response
      } catch(error){
        this.progress?.check()
        if(!(error instanceof Error)) throw error
        if(!(error instanceof RateLimitError)||attempt>=2||file||!retryReads.has(method)||cooldown-performance.now()>120000)
          throw withFailures(error,...failures,error)
        failures.push(error)
      }
    }
  }
  private async send(method:string,values:Params,attempt:number,file?:Buffer){
    const {key,secret,pin}=this.auth
    const params=pin && method!=='problems.list' ? {...values,pin} : values
    const now=performance.now()
    const wait=Math.max(nextRequest,nextMethod.get(method)??0,cooldown)-now
    if(wait>120000) throw new RateLimitError()
    const restore=cooldown>now?this.progress?.waiting(wait):undefined
    if(wait>0) await delayMs(Math.ceil(wait),undefined,{signal:this.progress?.signal})
    restore?.()
    this.progress?.request()
    const start=performance.now()
    nextRequest=start+400
    if(frequent.has(method)) nextMethod.set(method,start+1100)
    const signedParams=signed(method,params,key,secret,undefined,undefined,file)
    let body:URLSearchParams|FormData=signedParams
    if(file){
      const form=new FormData()
      for(const [k,v] of signedParams) form.set(k,v)
      form.set('file',new Blob([new Uint8Array(file)],{type:checkImage(file)==='png'?'image/png':'image/jpeg'}),values.name)
      body=form
    }
    const timeout=AbortSignal.timeout(method==='problem.package'?300000:
      ['problem.testInput','problem.testAnswer','problem.viewFile','problem.viewSolution'].includes(method)?120000:25000)
    let response:Response
    try {
      response=await fetch('https://polygon.codeforces.com/api/'+method,{
        method:'POST',body,redirect:'error',
        signal:this.progress?AbortSignal.any([timeout,this.progress.signal]):timeout,credentials:'omit'
      })
    } catch(error){throw transportError(error,method)}
    if(response.status===429){
      cooldown=performance.now()+retryDelay(response.headers.get('retry-after'),attempt)
      await response.body?.cancel().catch(()=>undefined)
      throw transportError(new RateLimitError(),method,response)
    }
    return response
  }
  async call(method:string,values:Params,file?:Buffer) {
    const response=await this.request(method,values,file)
    try {return await this.decode(method,response)}
    catch(error){throw transportError(error,method,response)}
  }
  private async decode(method:string,response:Response){
    const limited=['problem.tests','problem.viewTestGroup','problem.files','problem.solutions','problem.checkerTests',
      'problem.validatorTests','problem.materials','problem.extraValidators'].includes(method)
      ?await this.readBytes(response,32*1024**2,method):undefined
    let body
    try { body=(limited?JSON.parse(limited.toString('utf8')):await response.json()) as {status:string;result:unknown;comment?:string} }
    catch(cause){throw Error('Polygon не вернул JSON. HTTP '+response.status,{cause})}
    if(!response.ok || body.status!=='OK') {
      if(method==='problem.viewTestGroup'&&response.status===400&&body.status==='FAILED'&&
        body.comment==='testset: Test groups are disabled for the specified testset') throw new GroupsDisabledError()
      const why = /pin/i.test(body.comment??'')?'Проверьте PIN.':
        /signature|apiKey|apiSig/i.test(body.comment??'')?'Проверьте ключ, секрет и часы компьютера.':'Проверьте данные и доступ к задаче.'
      throw Error(method+' · HTTP '+response.status+'. '+why)
    }
    return body.result
  }
  private async downloadFile(method:string,params:Params,limit:number) {
    const response=await this.request(method,{problemId:this.auth.id,...params})
    if(!response.ok||!response.body||response.headers.get('content-type')?.includes('json'))
      throw Error('Polygon не вернул файл '+params.name+'. Проверьте ресурсы задачи и права доступа.')
    return this.readBytes(response,limit,params.name)
  }
  private async readBytes(response:Response,limit:number,name:string){
    if(!response.body) throw Error('Нет данных Polygon: '+name)
    const reader=response.body.getReader(),chunks:Buffer[]=[]
    if(Number(response.headers.get('content-length'))>limit){
      await reader.cancel()
      throw Error('Превышен размер ответа Polygon: '+name)
    }
    let size=0
    for(;;){
      const {done,value}=await reader.read()
      if(done) break
      size+=value.length
      if(size>limit){await reader.cancel();throw Error('Превышен размер ответа Polygon: '+name)}
      chunks.push(Buffer.from(value))
    }
    const length=response.headers.get('content-length')
    if(length!==null&&!response.headers.has('content-encoding')&&size!==Number(length))
      throw Error('Неполный ответ Polygon: '+name)
    return Buffer.concat(chunks)
  }
  async saveTestData(index:number,answer:boolean,path:string){
    if(!Number.isSafeInteger(index)||index<1) throw Error('Неверный номер теста.')
    const method=answer?'problem.testAnswer':'problem.testInput'
    const response=await this.request(method,{problemId:this.auth.id,testset:'tests',testIndex:String(index)})
    if(!response.ok||!response.body||response.headers.get('content-type')?.includes('json'))
      throw transportError(Error('Polygon не вернул '+(answer?'ответ':'вход')+' для теста № '+index+'. Набор не изменён.'),method,response)
    await this.streamFile(method,response,path,'Файл теста')
  }
  async saveProgram(type:'resource'|'source'|'aux'|'solution',name:string,path:string,length:number){
    const method=type==='solution'?'problem.viewSolution':'problem.viewFile'
    const params:Params={problemId:this.auth.id,name}
    if(type!=='solution') params.type=type
    const read=async(target?:string)=>{
      const response=await this.request(method,params)
      try {
        if(response.status!==200||!response.body) throw Error('Не удалось получить '+name+'.')
        const saved=await this.streamFile(method,response,target,name,length)
        if(saved.size!==length&&(type==='aux'||!/^text\/plain(?:;|$)/i.test(response.headers.get('content-type')??'')))
          throw Error(name+' получен не полностью.')
        return saved
      } catch(error){throw transportError(error,method,response)}
    }
    const saved=await read(path)
    if(saved.size!==length){
      // Some text views use LF while the file list counts CRLF. Confirm the
      // shorter representation independently before admitting it to the cache.
      if(!await matchesCrlfLength(path,length,this.progress?.signal)) throw Error(name+' получен не полностью.')
      const again=await read()
      if(again.size!==saved.size||again.hash!==saved.hash) throw Error('Файл изменился при загрузке: '+name)
    }
    return saved
  }
  private async streamFile(method:string,response:Response,path:string|undefined,label:string,expected?:number){
    const fs=await import('node:fs/promises')
    const reader=response.body!.getReader()
    const file=path===undefined?undefined:await fs.open(path,'wx',0o600)
    const hash=expected===undefined?undefined:createHash('sha256')
    let size=0
    try {
      for(;;){
        const {done,value}=await reader.read().catch(error=>{throw transportError(error,method,response)})
        if(done) break
        size+=value.length
        if(size>512*1024**2) throw Error(label+' превышает 512 МиБ.')
        if(expected!==undefined&&size>expected) throw Error('Неверный размер файла '+label+'.')
        hash?.update(value)
        await file?.writeFile(value)
      }
      const length=response.headers.get('content-length')
      if(length!==null&&!response.headers.has('content-encoding')&&size!==Number(length))
        throw Error(label+' получен не полностью.')
      return {size,hash:hash?.digest('hex')}
    } finally {await reader.cancel().catch(()=>{});await file?.close()}
  }
  async generationScript(){
    const method='problem.script'
    const response=await this.request(method,{problemId:this.auth.id,testset:'tests'})
    try {
      if(!response.ok||response.headers.get('content-type')?.includes('json')) throw Error('Не удалось получить сценарий tests.')
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await this.readBytes(response,1024**2,method))
    } catch(error){throw transportError(error,method,response)}
  }
  async statementPackages(){
    const files=await this.call('problem.files',{problemId:this.auth.id}) as {resourceFiles:{name:string}[]}
    if(!files.resourceFiles.some(file=>file.name==='statements.ftl')) return []
    const bytes=await this.downloadFile('problem.viewFile',{type:'resource',name:'statements.ftl'},1024**2)
    return templatePackages(bytes.toString('utf8'))
  }
  async imageNames(){
    const items=await this.call('problem.statementResources',{problemId:this.auth.id}) as {name:string}[]
    return new Set(items.map(item=>item.name))
  }
  async image(name:string){
    if(!imageName.test(name)) throw Error('Недопустимое имя изображения.')
    const bytes=await this.downloadFile('problem.viewStatementResource',{name},16*1024**2)
    checkImage(bytes)
    return bytes
  }
  async addImage(name:string,bytes:Buffer){
    if(!imageName.test(name)) throw Error('Недопустимое имя изображения.')
    await this.call('problem.saveStatementResource',{problemId:this.auth.id,name,checkExisting:'true'},bytes)
  }
  async summary() {
    const items=await this.call('problems.list',{id:this.auth.id}) as Array<{
      id:number;name:string;owner:string;revision:number;workingCopyRevision?:number
      modified:boolean;accessType:string;deleted?:boolean
    }>
    const item=items.find(i=>String(i.id)===this.auth.id&&!i.deleted)
    if(!item) throw Error('Задача не найдена или нет доступа.')
    return item
  }
  async cache(remote:Remote){
    if(this.cacheDir&&String(remote.id)===this.auth.id)
      return PolygonCache.open(this.cacheDir,this.auth.key,remote,this.progress?.signal)
  }
  async packageInfo(remote?:Remote) {
    const {readyPackage}=await import('./packages.js')
    const summary=remote?{...remote,workingCopyRevision:remote.working??undefined,accessType:remote.access}:await this.summary()
    const packages=await this.call('problem.packages',{problemId:this.auth.id})
    return readyPackage(packages as Parameters<typeof readyPackage>[0],summary)
  }
  async downloadPackage(plan:{id:number;revision:number;type:string},destination:string) {
    const {savePackage}=await import('./packages.js')
    const response=await this.request('problem.package',{problemId:this.auth.id,packageId:String(plan.id),type:plan.type})
    try {return await savePackage(response,destination,plan.revision)}
    catch(error){throw transportError(error,'problem.package',response)}
  }
  async metadata():Promise<Remote> {
    const item=await this.summary()
    if(item.accessType!=='OWNER'||!item.owner) throw Error('Для выборочного импорта нужен владелец задачи.')
    const info=await this.call('problem.info',{problemId:this.auth.id}) as {timeLimit:number;memoryLimit:number}
    const data={title:item.name,timeLimitMs:info.timeLimit,memoryLimitMb:info.memoryLimit,
      legend:'',input:'',output:'',notes:''}
    checkFields(data)
    return {id:item.id,name:item.name,owner:item.owner,revision:item.revision,modified:item.modified,
      working:item.workingCopyRevision??null,access:item.accessType,data,info}
  }
  async read(ownerOnly=false,importing=false):Promise<Remote> {
    const before=await this.summary()
    if(ownerOnly&&(before.accessType!=='OWNER'||!before.owner)) throw Error('Для выборочного импорта нужен владелец задачи.')
    const params={problemId:this.auth.id}
    const info=await this.call('problem.info',params) as {timeLimit:number;memoryLimit:number;inputFile?:string;outputFile?:string}
    const languages=await this.call('problem.statements',params) as Record<string,Params>
    const ru=languages.russian
    if(!ru) throw Error('В задаче нет русского условия. Запись отключена.')
    const data={title:ru.name,legend:ru.legend,input:ru.input,output:ru.output,notes:ru.notes??'',
      timeLimitMs:info.timeLimit,memoryLimitMb:info.memoryLimit}
    checkFields(data)
    for(const k of ['legend','input','output','notes'] as const) data[k]=data[k].replace(/\r\n/g,'\n')
    // Import checks the clean revision again after all resources and tests.
    const after=importing&&before.modified===false&&before.workingCopyRevision===before.revision?before:await this.summary()
    if(before.revision!==after.revision || before.modified!==after.modified ||
      (before.workingCopyRevision!==undefined&&before.workingCopyRevision!==after.workingCopyRevision))
      throw Error('Рабочая копия изменилась во время чтения. Сравните повторно.')
    return {id:after.id,owner:after.owner,name:after.name,access:after.accessType,
      revision:after.revision,working:after.workingCopyRevision??null,modified:after.modified,info,data:fields(data),book:remoteBook(languages),
      printSections:{inputFile:info.inputFile||'stdin',outputFile:info.outputFile||'stdout',scoring:ru.scoring??'',interaction:ru.interaction??''}}
  }
}

export async function verifyImport(api:Polygon,remote:Remote,read:()=>Promise<Remote>,cache?:PolygonCache){
  if(remote.modified===false&&remote.access==='OWNER'){
    const item=await api.summary()
    if(item.id===remote.id&&item.name===remote.name&&item.owner===remote.owner&&item.accessType===remote.access&&
      item.revision===remote.revision&&item.workingCopyRevision===remote.working&&item.modified===false) return
  } else if(sameRemote(remote,await read())) return
  await cache?.discardAttempt()
  throw Error('Во время загрузки задача изменилась. Повторите импорт.')
}

export function pushBlock(remote:Remote,target?:Fields) {
  if(!['WRITE','OWNER'].includes(remote.access)) return 'Для записи нужны права WRITE или OWNER.'
  if(remote.working===null||![remote.working,remote.revision].every(n=>Number.isSafeInteger(n)&&n>=0)||
    (remote.working===0&&remote.revision!==0))
    return 'Ревизия задачи или рабочей копии неизвестна. Проверьте копию на сайте и сравните заново.'
  if(remote.working<remote.revision)
    return 'Рабочая копия устарела. Проверьте правки на сайте, выполните Update working copy в Polygon и сравните заново.'
  if(remote.working!==remote.revision) return 'Ревизии не совпадают. Проверьте копию в Polygon и сравните заново.'
  if(target && target.timeLimitMs!==remote.data.timeLimitMs &&
     (target.timeLimitMs<250||target.timeLimitMs>15000||target.timeLimitMs%50))
    return 'Время в Polygon — 250–15000 мс с шагом 50.'
  if(target && target.memoryLimitMb!==remote.data.memoryLimitMb &&
     (target.memoryLimitMb<4||target.memoryLimitMb>1024))
    return 'Память в Polygon — 4–1024 МБ.'
  return ''
}
export function syncStatus(base:{data:Fields;revision:number|null}|null,local:Fields,remote:Remote) {
  const localChanges=base && keys.some(k=>local[k]!==base.data[k])
  const incoming=base && (base.revision===null || remote.working!==base.revision || keys.some(k=>remote.data[k]!==base.data[k]))
  const blocked=pushBlock(remote)
  const stale=remote.working!==null && remote.working>0 && remote.revision>0 && remote.working!==remote.revision
  const status=stale?'Рабочая копия Polygon не совпадает с последней ревизией.':
    !base?'Первая синхронизация. Выполните Pull для привязки папки.':
    base.revision===null?'Номер общей ревизии неизвестен. Сначала выполните Pull.':
    incoming?(localChanges?'Изменения с обеих сторон. Сначала объедините их через Pull.':
      'Локальная версия отстаёт. Получите изменения через Pull.'):
    localChanges?'Есть локальные правки.':remote.modified?'В Polygon остался черновик без коммита.':'Всё синхронизировано.'
  return {status,blocked,baseRevision:base?.revision??null,
    pull:!stale && (!base||!!incoming),push:!blocked && !!localChanges && !incoming}
}

export function syncActions(sync:ReturnType<typeof syncStatus>,remote:Remote){
  const current=!sync.pull&&!sync.blocked&&sync.baseRevision===remote.revision
  const compareTests=sync.baseRevision!==null&&remote.access==='OWNER'&&remote.working===remote.revision
  return {compareTests,addTest:current&&compareTests,commit:current&&remote.modified===true}
}

export function sameRemote(a:Remote,b:Remote) {
  return a.id===b.id && a.owner===b.owner && a.name===b.name && a.revision===b.revision &&
    a.working===b.working && a.modified===b.modified && a.access===b.access &&
    !languageChanges(a.book,b.book).length&&!languageChanges(b.book,a.book).length&&
    keys.every(k=>a.data[k]===b.data[k])
}

// Commit covers the entire working copy. Never retry a write on an ambiguous response.
export async function commitWorkingCopy(api:Pick<Polygon,'read'|'call'>, remote:Remote) {
  const blocked=pushBlock(remote)
  if(blocked) throw Error(blocked)
  if(remote.modified!==true) throw Error('Нет подтверждённых изменений для коммита.')
  if(!sameRemote(remote,await api.read())) throw Error('Перед коммитом рабочая копия изменилась. Сравните заново.')
  const uncertain='Проверьте ревизию в Polygon и сравните заново. Автоматического повтора не было.'
  const result=await api.call('problem.commitChanges',{problemId:String(remote.id),minorChanges:'true'})
    .catch(e=>{throw Error('Результат коммита неизвестен. '+(e instanceof RateLimitError?e.message:uncertain))}) as {committed?:boolean;conflictOccurred?:boolean}|null
  if(result?.conflictOccurred===true) throw Error('Конфликт при коммите. '+uncertain)
  if(result?.committed!==true||result.conflictOccurred!==false) throw Error('Polygon не подтвердил коммит. '+uncertain)
  const after=await api.read().catch(()=>null)
  const revision=remote.revision+1
  if(!after||!sameRemote({...remote,revision,working:revision,modified:false},after))
    throw Error('Polygon сообщил об успешном коммите, но сверить новую ревизию не удалось. '+uncertain)
  return after
}

export async function pushChanges(api:Pick<Polygon,'read'|'call'>, remote:Remote, target:Fields, targetBook=remote.book) {
  checkFields(target)
  const blocked=pushBlock(remote,target)
  if(blocked) throw Error(blocked)
  const statement:Params={problemId:String(remote.id),lang:'russian'}
  const info:Params={problemId:String(remote.id)}
  for(const key of keys) {
    if(remote.data[key]===target[key]) continue
    if(key==='timeLimitMs') {
      info.timeLimit=String(target[key])
    } else if(key==='memoryLimitMb') {
      info.memoryLimit=String(target[key])
    } else statement[key==='title'?'name':key]=target[key]
  }
  const additions=languageChanges(remote.book,targetBook)
  const batches=new Map<string,Params>([['russian',statement]])
  for(const {lang,key,value} of additions){
    const params=batches.get(lang)??{problemId:String(remote.id),lang}
    params[key==='title'?'name':key]=value
    batches.set(lang,params)
  }
  const fresh=await api.read()
  if(!sameRemote(remote,fresh)) throw Error('В Polygon уже есть новые правки. Сравните заново.')
  try {
    let expected={...remote,data:{...remote.data}}
    let after=fresh
    async function verify(){
      const read=await api.read()
      if(!sameRemote({...expected,modified:read.modified},read)) throw Error('Данные не совпали.')
      return read
    }
    for(const [lang,params] of batches){
      if(Object.keys(params).length<=2) continue
      await api.call('problem.saveStatement',params)
      if(lang==='russian') expected.data={...target,timeLimitMs:remote.data.timeLimitMs,memoryLimitMb:remote.data.memoryLimitMb}
      expected.book=resolveLanguages(expected.book,additions.filter(x=>x.lang===lang))
      after=await verify()
    }
    if(Object.keys(info).length>1){
      await api.call('problem.updateInfo',info)
      expected.data=target
      after=await verify()
    }
    return after
  } catch(error) {
    if(error instanceof RateLimitError) throw Error('Запись не подтверждена. '+error.message)
    const current=await api.read().catch(()=>null)
    const labels={title:'Название',timeLimitMs:'Время',memoryLimitMb:'Память',legend:'Условие',
      input:'Ввод',output:'Вывод',notes:'Примечание'}
    const rows:string[][]=[[],[],[]]
    for(const k of keys) {
      if(target[k]===remote.data[k]) continue
      const value=current?.id===remote.id?current.data[k]:undefined
      rows[value===target[k]?0:value===remote.data[k]?1:2].push(labels[k])
    }
    if(additions.length){
      const changed=languageChanges(remote.book,current?.book)
      for(const row of additions){
        const found=changed.find(x=>x.id===row.id)
        rows[!current?2:!found?1:found.value===row.value?0:2].push(row.id)
      }
    }
    const report=['Применилось','Не применилось','Не удалось проверить'].flatMap((label,i)=>
      rows[i].length?[label+' — '+rows[i].join(', ')]:[])
    throw Error(['Запись не подтверждена. Состояние после повторного чтения',...report,
      'Автоматического повтора не было. Сравните с Polygon заново.'].join('\n'))
  }
}
