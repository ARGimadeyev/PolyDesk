import {apiDisplay,describeSample,examplesFor,initialExamples,linkExamples,sampleArgs,type ApiDisplay} from './testSamples'
import {examplesChanged,openProject,saveProject} from './project'
import fs = require('node:fs/promises')
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {isDeepStrictEqual as equal} from 'node:util'
import {GroupsDisabledError,polygonFailures,withFailures,type Polygon,type Remote} from './polygon'
import type {Project} from './project'
import {checkOwner} from './testPush'
import {inputDiff,updates,prepareUpdate,selectedUpdates,validateBatch,type Update} from './testUpdate'
import {currentPackage,packagePairs} from './packages'
import type {PolygonCache} from './polygonCache'
import {parseJudging} from './testFiles'
import {parseTestSet} from './testGroups'
import {readTestState,sheetXml,testMetadata,type TestSheet} from './testEditor'
import {testDisk,TestHistory} from './testHistory'
import type {TestSnapshot} from './testAudit'
import {hash,type Choices} from './versions'

type Row=TestSheet['rows'][number]
type Group=TestSheet['groups'][number]
type Pair=Omit<Row,'id'> & {input:string;answer?:string}
type Api=Pick<Polygon,'progress'|'summary'|'call'|'saveTestData'|'generationScript'|'packageInfo'|'downloadPackage'|'cache'>
type ApiTest=ApiDisplay & {index:number;manual:boolean;useInStatements:boolean;input?:string;inputBase64?:string;scriptLine?:string;
  points?:number;description?:string;group?:string}
type ApiGroup={name:string;pointsPolicy:string;feedbackPolicy:string;dependencies:string[]}
type Conflict={id:string;label:string;local:string;other:string}
const stale=()=>Error('Набор изменился после сравнения. Сравните с Polygon заново.')
const invalid=()=>Error('Проверьте группы, команды и нумерацию тестов Polygon.')
const params=(remote:Remote)=>({problemId:String(remote.id),testset:'tests'})

// Linux packages use LF where the API serves CRLF. Only reuse a known text
// representation if its digest matches the imported input (or answer) exactly.
async function matchPackageText(path:string,temp:string,known:Set<string>){
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const digest=createHash('sha256')
  const out=await fs.open(temp,'wx',0o600)
  let carry='',crlf:boolean|undefined
  try {
    for await(const bytes of createReadStream(path)){
      const text=carry+decoder.decode(bytes,{stream:true})
      carry=text.endsWith('\r')?'\r':''
      const part=text.slice(0,text.length-carry.length)
      if(/\0|\r(?!\n)/.test(part)) return
      if(part.includes('\n')){
        crlf??=part.includes('\r\n')
        if(crlf?/(?<!\r)\n/.test(part):part.includes('\r')) return
      }
      const variant=crlf?part.replace(/\r\n/g,'\n'):part.replace(/\n/g,'\r\n')
      digest.update(variant)
      await out.writeFile(variant)
    }
    if(carry||decoder.decode()) return
  } catch(e){
    if((e as NodeJS.ErrnoException).code==='ERR_ENCODING_INVALID_ENCODED_DATA') return
    throw e
  } finally {await out.close()}
  const key=digest.digest('hex')
  if(known.has(key)) return key
}

export type RowMapping={local:string[];server:string[]}
export type MappingPlan={revision:string;rows:RowMapping}

function identities(base:TestSnapshot,ids:string[],size:number,offset:number){
  const known=new Map(base.rows.map((r,i)=>[r.id,i]))
  if(!Array.isArray(ids)||ids.length!==size) throw Error('Укажите прежний номер каждой строки или + для новой.')
  return Array.from(ids,(id,i)=>{
    if(id==='+') return base.rows.length+offset+i
    const index=known.get(id)
    if(index===undefined) throw Error('Неизвестный или повторный номер теста.')
    known.delete(id)
    return index
  })
}

async function downloadSet(api:Api,remote:Remote,root:string,width:number,base?:TestSnapshot,afterWrite=false,fallback?:{cache?:PolygonCache}){
  // Restoring the last changed field makes a Polygon working copy clean again.
  const modified=base?await checkOwner(api,remote,afterWrite?null:remote.modified):remote.modified
  const clean=!afterWrite&&modified===false
  const cache=clean?(fallback?fallback.cache:await api.cache?.(remote)):undefined
  let archive=clean&&!fallback?await currentPackage(api,remote,root,cache):undefined
  api.progress?.step('Список тестов и группы')
  // Never treat a missing answer as normal when the baseline already contains answers.
  const checkSolutions=!base||!base.files.some(([name])=>name.endsWith('.a'))
  async function metadata(){
    const list=()=>api.call('problem.tests',{...params(remote),noInputs:archive?'true':'false'}) as Promise<ApiTest[]>
    let tests=await list()
    // Polygon can retain non-contiguous indices after deletion. ZIP positions
    // are not evidence of which server indices they correspond to.
    if(archive&&Array.isArray(tests)&&tests.some((t,i)=>t.index!==i+1)){
      archive=undefined
      tests=await list()
    }
    if(!Array.isArray(tests)||tests.length>100000) throw invalid()
    if(!base) api.progress?.check()
    // A draft without a main solution has inputs but no generated answers.
    let solutions:{tag:string}[]|undefined
    if(checkSolutions){
      solutions=await api.call('problem.solutions',{problemId:String(remote.id)}) as {tag:string}[]
      if(!Array.isArray(solutions)||solutions.some(s=>typeof s?.tag!=='string')) throw invalid()
    }
    const script=tests.some(t=>!t.manual)?await api.generationScript():undefined
    let groups:ApiGroup[]
    try {groups=await api.call('problem.viewTestGroup',params(remote)) as ApiGroup[]}
    catch(e){
      if(!(e instanceof GroupsDisabledError)||base?.groups.length||tests.some(t=>t.group)) throw e
      return {tests,groups:[],disabled:true,script,solutions}
    }
    if(!Array.isArray(groups)||new Set(groups.map(g=>g.name)).size!==groups.length) throw invalid()
    return {tests,groups,disabled:false,script,solutions}
  }
  const first=await metadata()
  api.progress?.step('Загрузка тестов',0,first.tests.length)
  const hasAnswers=first.solutions===undefined||first.solutions.some(s=>s.tag==='MA')
  const rows:Row[]=[],dir=join(root,'tests')
  await fs.mkdir(dir)
  let xml:string|undefined
  if(archive){
    try {xml=await packagePairs(archive.file,remote.revision,dir,width,first.tests,hasAnswers,api.progress)}
    catch(error){
      api.progress?.check()
      await archive.invalidate()
      throw error
    }
  }
  const version=cache&&!archive?hash(JSON.stringify([first.tests,first.groups,first.script,hasAnswers])):''
  let reused=0
  async function obtain(index:number,answer:boolean,path:string){
    const key=version+'/'+index+(answer?'.a':'')
    if(await cache?.restore(key,path)){
      if(!reused++) api.progress?.step('Продолжение из кеша')
      return
    }
    await api.saveTestData(index,answer,path)
    await cache?.save(key,path)
  }
  let total=0
  for(const [i,t] of first.tests.entries()){
    api.progress?.check()
    if(!Number.isSafeInteger(t.index)||t.index<1||i>0&&first.tests[i-1].index>=t.index||typeof t.manual!=='boolean'||typeof t.useInStatements!=='boolean'||
      (!t.manual&&!t.scriptLine)||typeof (t.group??'')!=='string'||typeof (t.description??'')!=='string') throw invalid()
    const id=String(i+1).padStart(width,'0')
    const input=join(dir,id)
    if(!archive&&t.manual&&t.inputBase64!==undefined){
      if(typeof t.inputBase64!=='string') throw invalid()
      const bytes=Buffer.from(t.inputBase64,'base64')
      if(bytes.toString('base64')!==t.inputBase64) throw invalid()
      await fs.writeFile(input,bytes,{flag:'wx',mode:0o600})
    } else if(!archive) await obtain(t.index,false,input)
    if(!archive&&hasAnswers) await obtain(t.index,true,input+'.a')
    total+=(await fs.stat(input)).size+(hasAnswers?(await fs.stat(input+'.a')).size:0)
    if(total>4*1024**3) throw Error('Размер набора Polygon превышает 4 ГиБ.')
    if(!archive&&(i===first.tests.length-1||i%Math.max(1,Math.floor(first.tests.length/500))===0))
      api.progress?.step(reused?'Тесты · из кеша файлов: '+reused:'Загрузка тестов',i+1,first.tests.length)
    rows.push({...apiDisplay(t),id,group:t.group??'',points:String(t.points??''),sample:t.useInStatements,
      description:t.description??'',method:t.manual?'manual':'generated',cmd:t.manual?'':t.scriptLine!})
  }
  const points=new Map(base?.groups.map(g=>[g.name,g.points]))
  if(xml){
    const ids=rows.map(r=>r.id)
    const metadata=testMetadata(ids,parseTestSet(parseJudging(xml),ids))
    for(const g of metadata.groups) points.set(g.name,g.points)
  }
  const groups=first.groups.map(g=>{
    if(!g.name||!Array.isArray(g.dependencies)||g.dependencies.some(x=>typeof x!=='string')) throw invalid()
    // viewTestGroup does not expose a numeric group score. Do not clear the local value.
    return {name:g.name,id:g.name,points:points.get(g.name)??'',dependencies:g.dependencies,
      feedbackPolicy:g.feedbackPolicy.toLowerCase(),pointsPolicy:g.pointsPolicy.toLowerCase().replace('_','-')}
  })
  const recheck=async()=>{
    const checked=await metadata()
    if(!equal(first,checked)) throw stale()
    return checked
  }
  // A clean revision is immutable. Re-read mutable metadata and always recheck before writes.
  if(base){
    if(!clean) await recheck()
    try {await checkOwner(api,remote,modified)}
    catch(error){
      if(!polygonFailures(error).length) await cache?.discardAttempt()
      throw error
    }
  }
  const files=(await testDisk(root)).files
  if(files.size!==rows.length*(hasAnswers?2:1)) throw stale()
  return {first,modified,rows,groups,files,dir,hasAnswers,recheck,clean,cache,archive}
}

export async function importWorkingSet(api:Api,remote:Remote,root:string,fallback?:{cache?:PolygonCache}){
  const {first,rows,groups,files,dir,hasAnswers,recheck,clean,cache,archive}=await downloadSet(api,remote,root,2,undefined,false,fallback)
  const {timeLimitMs,memoryLimitMb}=remote.data
  const node=parseJudging('<judging><testset name="tests"><time-limit>'+timeLimitMs+'</time-limit>'+
    '<memory-limit>'+memoryLimitMb*1048576+'</memory-limit><input-path-pattern>tests/%02d</input-path-pattern>'+
    '<answer-path-pattern>tests/%02d.a</answer-path-pattern></testset></judging>')
  const judging=sheetXml({...parseTestSet(node,[]),ids:[]},{revision:'',
    rows:rows.map(r=>({...r,id:''})),groups:groups.map(g=>({...g,id:''}))})
  if(Buffer.byteLength(judging)>16*1024**2) throw Error('Размер judging.xml превышает 16 МиБ.')
  const examples=await initialExamples(rows,dir,hasAnswers)
  return {tests:{staged:true as const,path:dir,files,judging,script:first.script},examples,count:rows.length,hasAnswers,cache,first,archive,recheck:clean?undefined:recheck}
}

async function fetchSet(api:Api,remote:Remote,root:string,width:number,base:TestSnapshot,mapping?:RowMapping|'preview',afterWrite=false){
  const {first,modified,rows,groups,files,dir,recheck}=await downloadSet(api,remote,root,width,base,afterWrite)
  const rawHash=hash(JSON.stringify([...files]))
  const inputs=new Set<string>(),answers=new Set<string>()
  for(const [name,key] of base.files) (name.endsWith('.a')?answers:inputs).add(key)
  const variants=new Map<string,string>()
  for(const [name,key] of files){
    const known=name.endsWith('.a')?answers:inputs
    if(!known.size||known.has(key)) continue
    const temp=join(root,'lf-'+name)
    const matched=await matchPackageText(join(dir,name),temp,known)
    if(matched) variants.set(name,matched)
    else await fs.rm(temp,{force:true})
  }
  const prior=new Map(base.files)
  const order=mapping==='preview'?rows.map((_,i)=>i):mapping?identities(base,mapping.server,rows.length,mapping.local.length):
    align(pairs(base.rows,prior),pairs(rows,new Map([...files,...variants])))
  for(const [i,key] of order.entries()){
    const old=base.rows[key]
    if(!old) continue
    for(const suffix of ['','.a']){
      const name=rows[i].id+suffix,variant=variants.get(name)
      if(variant&&variant===prior.get(old.id+suffix)){
        await fs.rename(join(root,'lf-'+name),join(dir,name))
        files.set(name,variant)
      }
    }
    if(score(old.points)===score(rows[i].points)) rows[i].points=old.points
  }
  // Include statement overrides and unknown fields in post-write verification.
  // The text view of an input is lossy. Its exact bytes are checked via files.
  const extras={
    tests:first.tests.map(({input,inputBase64,description,group,points,scriptLine,useInStatements,inputForStatement,outputForStatement,interactionLogForStatement,verifyInputOutputForStatements,...rest})=>rest),
    groups:first.groups.map(({feedbackPolicy,pointsPolicy,dependencies,...rest})=>rest)
  }
  return {rows,groups,files,order,extras,modified,script:first.script,disabled:first.disabled,metadata:hash(JSON.stringify([first,rawHash])),recheck}
}

const score=(points:string)=>points.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')

function pairs(rows:Row[],files:Map<string,string>){
  return rows.map(({id,...row})=>{
    const input=files.get(id)
    if(!input) throw Error('Нет входа для теста '+id+'. Повторите импорт или проверьте общую версию.')
    return {...row,input,answer:files.get(id+'.a')}
  })
}

// Assign a previous identity only for an unambiguous exact match. For an edit in
// place retain the old position; do not infer a move from a duplicated input.
function align(base:Pair[],items:Pair[]){
  const keys=items.map<number|undefined>(()=>undefined)
  const used=new Set<number>()
  let missingDuplicates=false
  const ambiguous=()=>Error('Неоднозначная перенумерация тестов. Разделите замену и перестановку или уточните описания тестов и сравните заново.')
  function match(signature:(p:Pair)=>string,exact=false){
    const positions=new Map<string,number>(),seen=new Set<string>(),repeated=new Set<string>()
    for(const [i,pair] of base.entries()){
      if(used.has(i)) continue
      const key=signature(pair)
      if(positions.has(key)) repeated.add(key)
      positions.set(key,i)
    }
    for(const [i,pair] of items.entries()){
      if(keys[i]!==undefined) continue
      const key=signature(pair)
      if(seen.has(key)) repeated.add(key)
      seen.add(key)
    }
    // Equal API rows can carry different, local-only XML attributes. Preserve
    // them by position only if the entire set of duplicate positions is stable.
    if(exact&&repeated.size){
      for(const [i,pair] of base.entries()){
        const key=signature(pair)
        if(!repeated.has(key)) continue
        if(!seen.has(key)) missingDuplicates=true
        else if(!items[i]||key!==signature(items[i])) throw ambiguous()
      }
    }
    for(const [i,pair] of items.entries()){
      if(keys[i]!==undefined) continue
      const key=signature(pair),pos=positions.get(key)
      if(pos===undefined) continue
      if(repeated.has(key)){
        if(!exact) continue
        if(!base[i]||key!==signature(base[i])) throw ambiguous()
        keys[i]=i
        used.add(i)
        continue
      }
      keys[i]=pos
      used.add(pos)
    }
    return repeated
  }
  match(p=>JSON.stringify([p.input,p.answer,p.method,p.cmd,p.group,score(p.points),p.description,p.sample,p.display]),true)
  match(p=>JSON.stringify([p.input,p.answer]))
  const repeated=match(p=>p.input)
  // Whole duplicate sets can disappear, but an unmatched replacement cannot
  // inherit the XML of an arbitrary member of such a set.
  if(missingDuplicates&&keys.includes(undefined)) throw ambiguous()
  if(items.length!==base.length&&items.some((p,i)=>keys[i]===undefined&&repeated.has(p.input)))
    throw ambiguous()
  const result=keys.map((key,i)=>key??(i<base.length&&!used.has(i)?i:base.length+i))
  // An unmatched addition and deletion could be one moved and edited test.
  const retained=result.filter(key=>key<base.length).length
  if(retained<base.length&&retained<items.length) throw ambiguous()
  return result
}

function describe(item:Pair|Group|undefined){
  if(!item) return 'удалено'
  if('input' in item) return ['вход '+item.input.slice(0,12),item.answer?'ответ '+item.answer.slice(0,12):'без ответа',
    item.group&&'группа '+item.group,item.points&&'баллы '+item.points,describeSample(item),
    item.cmd||item.method,item.description].filter(Boolean).join(' · ')
  return [item.name,item.pointsPolicy,item.feedbackPolicy,item.points,item.dependencies.join(', ')].filter(Boolean).join(' · ')
}

// Compare only shared names. Keep each side's extra groups after their nearest
// preceding shared group, including groups retained by a dependency.
function orderGroups(base:Group[],local:Group[],server:Group[],picked:Map<string,Group>,
  report:{mine:string[];theirs:string[]},choose:(id:string,label:string,left:string,right:string)=>boolean){
  const names=(groups:Group[])=>groups.map(g=>g.name)
  const before=names(base),mine=names(local),theirs=names(server)
  if(!equal(mine,before)) report.mine.push('Порядок групп: '+(mine.join(', ')||'пусто'))
  if(!equal(theirs,before)) report.theirs.push('Порядок групп: '+(theirs.join(', ')||'пусто'))
  const here=new Set(mine),there=new Set(theirs)
  const shared=(name:string)=>here.has(name)&&there.has(name)
  const old=before.filter(shared),left=mine.filter(shared),right=theirs.filter(shared)
  const useServer=!equal(right,old)&&!equal(left,right)&&
    (equal(left,old)||choose('groupOrder','Порядок общих групп',left.join(', '),right.join(', ')))
  const after=new Map<string,string[]>()
  for(const list of [mine,theirs]){
    let anchor=''
    for(const name of list){
      if(shared(name)) anchor=name
      else if(picked.has(name)){
        if(!after.has(anchor)) after.set(anchor,[])
        after.get(anchor)!.push(name)
      }
    }
  }
  const result:Group[]=[]
  for(const name of ['',...(useServer?right:left)]){
    if(name) result.push(picked.get(name)!)
    for(const extra of after.get(name)??[]) result.push(picked.get(extra)!)
  }
  return result
}

function combine(base:TestSnapshot,state:Awaited<ReturnType<typeof readTestState>>,disk:Awaited<ReturnType<typeof testDisk>>,
  remote:Awaited<ReturnType<typeof fetchSet>>,choices?:Choices,mapping?:RowMapping){
  const before=pairs(base.rows,new Map(base.files)),local=pairs(state.sheet.rows,disk.files),other=pairs(remote.rows,remote.files)
  const old=before.map((_,i)=>i),mine=mapping?identities(base,mapping.local,local.length,0):align(before,local),theirs=remote.order
  const report={mine:[] as string[],theirs:[] as string[],conflicts:[] as Conflict[],notes:[] as string[]}
  if(mapping) report.notes.push('Проверьте выбранное сопоставление и порядок перед Pull. Для Push потребуется обычное сравнение.')
  function choose(id:string,label:string,left:string,right:string){
    report.conflicts.push({id,label,local:left,other:right})
    const side=choices?.[id]
    if(choices&&side!=='local'&&side!=='other') throw Error('Выберите вариант для каждого конфликта набора.')
    return side==='other'
  }
  function merge<T extends Pair|Group>(id:string,label:string,b:T|undefined,l:T|undefined,r:T|undefined){
    const changedHere=!equal(b,l),changedThere=!equal(b,r)
    if(changedHere) report.mine.push(label+' · '+(b&&!l?describe(b)+' → ':'')+describe(l))
    if(changedThere) report.theirs.push(label+' · '+(b&&!r?describe(b)+' → ':'')+describe(r))
    if(!changedThere||equal(l,r)) return l
    if(!changedHere) return r
    return choose(id,label,describe(l),describe(r))?r:l
  }
  const identity=(keys:number[])=>keys.map(k=>base.rows[k]?.id??'новый').join(', ')||'пусто'
  const orderHere=!equal(mine,old),orderThere=!equal(theirs,old)
  if(orderHere) report.mine.push('Порядок: '+identity(mine))
  if(orderThere) report.theirs.push('Порядок: '+identity(theirs))
  const ambiguous=orderHere&&orderThere&&!equal(mine,theirs)
  const takeServer=ambiguous?choose('order','Порядок общих тестов',identity(mine),identity(theirs)):orderThere
  const order=takeServer?theirs:mine
  const localIndex=new Map(mine.map((key,i)=>[key,i])),remoteIndex=new Map(theirs.map((key,i)=>[key,i]))
  const rows:Row[]=[],sources:Pair[]=[]
  const selected=new Map<number,Pair>()
  for(const key of new Set([...old,...mine,...theirs])){
    const index=remoteIndex.get(key)??-1
    const l=local[localIndex.get(key)??-1],r=other[index]
    // A previous mode switch can have succeeded before we saved the new base.
    // Keep the XML spelling when both sides reached the same numeric score.
    if(l&&r&&l.points!==r.points&&/^\d+(?:\.\d+)?$/.test(l.points)&&
      score(l.points)===score(r.points)&&before[key]?.points!==r.points){
      r.points=l.points
      remote.rows[index].points=l.points
    }
    const label='Тест '+(base.rows[key]?.id??'новый № '+(key-before.length+1))
    const row=merge('row:'+key,label,before[key],l,r)
    if(row) selected.set(key,row)
  }
  const result=order.filter(k=>selected.has(k))
  // A user may keep a changed row deleted on the other side.
  const ordered=new Set(result)
  for(const key of selected.keys()) if(!ordered.has(key)) result.splice(Math.min(key,result.length),0,key)
  for(const key of result){
    const pair=selected.get(key)!
    const {input,answer,...row}=pair
    rows.push({...row,id:state.ids[localIndex.get(key)??-1]??''})
    sources.push(pair)
  }
  const byName=(groups:Group[])=>new Map(groups.map(g=>[g.name,g]))
  const b=byName(base.groups),l=byName(state.sheet.groups),r=byName(remote.groups)
  if([...l.keys()].some(name=>!r.has(name))||[...r.keys()].some(name=>!l.has(name))){
    report.notes.push('Пустые группы, переименование и удаление доступны в папке. В API нет отдельных команд для этих действий. Новую группу можно добавить с новым тестом.')
  }
  const picked=new Map<string,Group>()
  for(const name of new Set([...l.keys(),...r.keys(),...b.keys()])){
    const local=l.get(name),prior=b.get(name),server=r.get(name)
    // A policy change can coexist with local points, but a deletion would discard them.
    const comparable=local&&prior&&server?{...local,points:prior.points}:local
    if(local&&prior&&server&&local.points!==prior.points) report.mine.push('Группа '+name+' · локальные баллы '+(local.points||'—'))
    const group=merge('group:'+name,'Группа '+name,prior,comparable,server)
    if(group) picked.set(name,{...group,id:local?name:'',points:local?.points??group.points})
  }
  // Retain the dependency closure of rows kept after a delete/edit conflict.
  const pending=[...rows.map(row=>row.group),...[...picked.values()].flatMap(g=>g.dependencies)]
  while(pending.length){
    const name=pending.pop()!
    if(!name||picked.has(name)) continue
    const group=l.get(name)??r.get(name)
    if(!group) throw invalid()
    picked.set(name,{...group,id:l.has(name)?name:''})
    pending.push(...group.dependencies)
  }
  const groups=orderGroups(base.groups,state.sheet.groups,remote.groups,picked,report,choose)
  return {report,rows,groups,sources,mine,identities:result,stable:!mapping&&!orderHere&&!orderThere}
}

// Project supported changes onto the imported XML, never onto unsubmitted IDE
// edits. For an older profile keep its last known hash if the XML has drifted.
function serverXml(base:TestSnapshot,original:string|undefined,order:number[],rows:Row[],groups:Group[]){
  const source=base.xml??original
  if(!source||hash(source)!==base.xmlHash) return {xmlHash:base.xmlHash}
  const ids=base.rows.map(r=>r.id)
  const state=parseTestSet(parseJudging(source),ids)
  const xml=sheetXml({...state,ids},{revision:'',
    rows:rows.map((r,i)=>({...r,id:ids[order[i]]??''})),
    groups:groups.map(g=>({...g,id:state.groups.has(g.name)?g.name:''}))})
  return {xml,xmlHash:hash(xml)}
}

type ApplySet={
  revision:string;choices?:Choices;history:TestHistory;bind:(snapshot:TestSnapshot)=>Promise<void>
  confirmRemoval?:(ids:string[])=>boolean
  update?:string[];readBase:()=>Promise<TestSnapshot|undefined>;beforePush:()=>void
}

function failureText(error:unknown){
  return polygonFailures(error).map(({method,status,retryAfter,code})=>
    [method,status&&'HTTP '+status,retryAfter&&'Retry-After '+retryAfter,code].filter(Boolean).join(' · ')
  ).join('. ')
}

class InterruptedPush extends Error {
  readonly remaining:Set<string>
  constructor(completed:number,selected:Update[],reason:unknown){
    super('Подтверждено '+completed+' из '+selected.length+'. '+(reason instanceof Error?reason.message:'Отправка остановлена.'))
    withFailures(this,reason)
    this.remaining=new Set(selected.slice(completed).map(c=>c.key))
  }
}

function interrupted(message:string,failures:unknown[]){
  const details=failures.map((error,i)=>(i?' Сверка — ':' Первый сбой — ')+(failureText(error)||'нет данных запроса')+'.')
  return withFailures(Error(message+details.join('')),...failures)
}

type Server=Awaited<ReturnType<typeof fetchSet>>
type Removal=Update & {index:number}
function removals(server:Server,mine:number[],files:Map<string,string>,rows:Row[],notes:string[]){
  const result:Removal[]=[]
  if(mine.length>=server.rows.length) return result
  const retained=new Set(mine)
  const inputs=new Set(server.rows.map(row=>server.files.get(row.id)))
  if(server.script||inputs.size!==server.rows.length||mine.some((k,i)=>!server.rows[k]||i>0&&mine[i-1]>=k||
    files.get(rows[i].id)!==server.files.get(server.rows[k].id))){
    notes.push('Удаление остановлено. Нужны однозначные ручные входы в прежнем порядке без одновременной замены.')
    return result
  }
  const groups=new Set(mine.map(k=>server.rows[k].group))
  const previous=pairs(server.rows,server.files)
  for(const [index,row] of server.rows.entries()){
    if(retained.has(index)) continue
    const label='Удалить тест № '+server.extras.tests[index].index+' (база '+row.id+')'
    if(row.group&&!groups.has(row.group)){
      const dependent=server.groups.filter(g=>g.dependencies.includes(row.group)).map(g=>g.name)
      notes.push(label+' нельзя. Исчезнет группа '+row.group+'. Зависимые группы: '+(dependent.join(', ')||'—')+'. Сначала сохраните в группе другой тест.')
      continue
    }
    result.push({key:'delete:'+previous[index].input,index,label,detail:describe(previous[index])+
      (row.sample?'\nИз условия исчезнет пример этого теста.':'')+
      (index+1<server.rows.length?'\nВ папке следующие пары сдвинутся. В Polygon возможны пропуски номеров.':'')})
  }
  return result
}

async function deleteTests(api:Api,p:Project,remote:Remote,base:TestSnapshot,apply:ApplySet,
  state:Awaited<ReturnType<typeof readTestState>>,server:Server,selected:Removal[],width:number,tmp:string){
  const indices=selected.map(c=>c.index)
  const wanted=new Set(indices)
  await checkOwner(api,remote)
  await server.recheck()
  if(!equal(await apply.readBase(),base)||(await readTestState(p)).sheet.revision!==state.sheet.revision||
    (await openProject(p.root)).original.get('problem.json')!==p.original.get('problem.json')) throw stale()
  apply.beforePush()
  const failures:unknown[]=[]
  try {await api.call('problem.deleteTest',{...params(remote),testIndices:indices.map(i=>server.extras.tests[i].index).join(',')})}
  catch(e){failures.push(e)}
  const stop=()=>interrupted('Удаление не подтверждено. Проверьте набор и группы в Polygon. Старые номера повторно не отправлялись.',failures)
  let saved:Server
  try {saved=await fetchSet(api,remote,await fs.mkdtemp(join(tmp,'delete-')),width,base,undefined,true)}
  catch(e){failures.push(e);throw stop()}
  const retained=new Set(saved.order)
  const removed=server.rows.flatMap((_,i)=>retained.has(i)?[]:[i])
  if(removed.some(i=>!wanted.has(i))||saved.disabled!==server.disabled||saved.script!==server.script||
    !equal(saved.groups,server.groups)||!equal(saved.extras.groups,server.extras.groups)) throw stop()
  const compact=saved.extras.tests.every((t,i)=>t.index===i+1)
  for(const [i,k] of saved.order.entries()){
    const old=server.rows[k],row=saved.rows[i]
    if(!old||i>0&&saved.order[i-1]>=k||!equal({...old,id:row.id},row)||
      !equal(compact?{...server.extras.tests[k],index:i+1}:server.extras.tests[k],saved.extras.tests[i])||
      ['','.a'].some(s=>server.files.get(old.id+s)!==saved.files.get(row.id+s))) throw stop()
  }
  if(removed.length){
    if(!equal(await apply.readBase(),base)) throw stop()
    try {
      await apply.bind({revision:remote.revision,rows:saved.rows,groups:saved.groups,files:[...saved.files],
        ...serverXml(base,state.original,saved.order,saved.rows,saved.groups)})
    } catch {throw Error('После удаления не удалось обновить общую версию. Сравните набор заново.')}
  }
  if(removed.length!==indices.length){
    const ordered=selected.filter(c=>!retained.has(c.index)).concat(selected.filter(c=>retained.has(c.index)))
    throw new InterruptedPush(removed.length,ordered,interrupted('Оставшиеся тесты проверены по содержимому. Подтвердите новый список.',failures))
  }
}

async function pushSet(api:Api,p:Project,remote:Remote,base:TestSnapshot,apply:ApplySet,
  state:Awaited<ReturnType<typeof readTestState>>,files:Map<string,string>,server:Awaited<ReturnType<typeof fetchSet>>,
  changes:ReturnType<typeof updates>,width:number,tmp:string){
  const selected=selectedUpdates(changes,apply.update)
  for(const c of selected) if(c.method==='problem.saveTest'&&c.sample){
    const i=Number(c.args.testIndex)-1
    sampleArgs(server.rows[i],state.sheet.rows[i])
  }
  await validateBatch(p.root,selected,files,server)
  async function checkBase(){
    if(!equal(await apply.readBase(),base)) throw Error('Общая версия изменилась. Сравните набор заново.')
  }
  let completed=0,attempted=false
  try {
    for(const change of selected){
      const {expected,args}=await prepareUpdate(p.root,change,state.sheet,files,server)
      if(change.method==='problem.saveTest') args.testIndex=String(server.extras.tests[Number(args.testIndex)-1].index)
      const projectSnapshot=():TestSnapshot=>({revision:remote.revision,files:[...expected.files],
        ...serverXml(base,state.original,server.order,expected.rows,expected.groups),
        rows:expected.rows,groups:expected.groups})
      let snapshot=projectSnapshot()
      await checkOwner(api,remote)
      await server.recheck()
      await checkBase()
      if((await readTestState(p)).sheet.revision!==state.sheet.revision) throw stale()
      if((await openProject(p.root)).original.get('problem.json')!==p.original.get('problem.json')) throw stale()
      if(!attempted) apply.beforePush()
      attempted=true
      const failures:unknown[]=[]
      const unverified=()=>interrupted('Не удалось подтвердить запись, ответ .a или неизменность остальных тестов. Проверьте черновик Polygon. Запись не повторялась.',failures)
      const target=change.method==='problem.enablePoints'?{problemId:String(remote.id)}:params(remote)
      try {await api.call(change.method,{...target,...args})}
      catch(error){failures.push(error)}
      // A transport error can follow a successful write. Only retry reading.
      const verify=async()=>{
        const dir=await fs.mkdtemp(join(tmp,'verify-'))
        try {return await fetchSet(api,remote,dir,width,snapshot,undefined,true)}
        finally {await fs.rm(dir,{recursive:true,force:true})}
      }
      let saved:typeof server
      try {saved=await verify()}
      catch(error){
        failures.push(error)
        if(failures.length>1||selected.length===1) throw unverified()
        try {saved=await verify()} catch(recheck){
          failures.push(recheck)
          throw unverified()
        }
      }
      // Re-enabling points can reveal the previous scores. A fresh setup may instead
      // start at zero. Confirm only these outcomes and leave other values for Pull.
      if(change.method==='problem.enablePoints'&&args.enable==='true'&&
        saved.rows.length===expected.rows.length&&saved.rows.every(row=>score(row.points)==='0')){
        expected.rows=expected.rows.map((row,i)=>({...row,points:saved.rows[i].points}))
        snapshot=projectSnapshot()
      }
      const disabled=change.method==='problem.enableGroups'?args.enable==='false':server.disabled
      // Polygon can restore the old assignments and policies when re-enabled.
      // Only accept the exact XML group state, keeping all other server fields.
      if(change.method==='problem.enableGroups'&&!disabled&&saved.groups.length){
        expected.groups=state.sheet.groups
        expected.rows=expected.rows.map((row,i)=>({...row,group:state.sheet.rows[i].group}))
        snapshot=projectSnapshot()
      }
      const groupExtras=change.method==='problem.enableGroups'?expected.groups.map(({name})=>({name})):server.extras.groups
      const script=change.method==='problem.saveScript'?args.source:server.script
      if(saved.script!==script||saved.disabled!==disabled||!equal(saved.rows,expected.rows)||!equal(saved.groups,expected.groups)||
        !equal(saved.files,expected.files)||!equal(saved.extras,{tests:server.extras.tests,groups:groupExtras})) throw unverified()
      await checkBase()
      try {await apply.bind(snapshot)}
      catch {throw interrupted('Черновик Polygon обновлён, но общая версия не сохранена. Сравните набор заново.',failures)}
      remote={...remote,modified:saved.modified}
      server=saved
      base=snapshot
      completed++
      if(failures.length&&completed<selected.length)
        throw interrupted('Изменение подтверждено повторным чтением после сбоя. Проверьте оставшиеся правки.',failures)
    }
  } catch(e){
    if(attempted&&selected.length>1) throw new InterruptedPush(completed,selected,e)
    throw e
  }
}

function mappingRevision(base:TestSnapshot,sheet:TestSheet,server:string,remote:Remote){
  return hash(JSON.stringify([base,sheet.revision,server,remote.id,remote.revision,remote.modified]))
}

export async function previewMapping(api:Api,p:Project,remote:Remote,base:TestSnapshot){
  const {sheet,width}=await readTestState(p)
  const tmp=await fs.mkdtemp(join(tmpdir(),'polydesk-map-'))
  try {
    const server=await fetchSet(api,remote,tmp,width??base.rows[0]?.id.length??2,base,'preview')
    const disk=await testDisk(p.root)
    if((await readTestState(p)).sheet.revision!==sheet.revision) throw stale()
    const lines=(rows:Row[],files:Map<string,string>)=>pairs(rows,files).map((item,i)=>({id:rows[i].id,text:describe(item)}))
    return {revision:mappingRevision(base,sheet,server.metadata,remote),base:lines(base.rows,new Map(base.files)),
      local:lines(sheet.rows,disk.files),server:lines(server.rows,server.files)}
  } finally {await fs.rm(tmp,{recursive:true,force:true})}
}

export async function compareSet(api:Api,p:Project,remote:Remote,base:TestSnapshot,apply?:ApplySet,mapping?:MappingPlan){
  let notice:string|undefined
  let result:Awaited<ReturnType<typeof compareCurrent>>
  try {
    result=await compareCurrent(api,p,remote,base,apply,mapping)
  } catch(e){
    if(!(e instanceof InterruptedPush)||!apply?.update) throw e
    notice=e.message
    try {
      const latest=await apply.readBase()
      if(!latest) throw Error('Нет общей версии.')
      base=latest
      remote={...remote,modified:(await api.summary()).modified}
      result=await compareCurrent(api,p,remote,base)
      result.updates=result.updates.filter(c=>e.remaining.has(c.key))
    } catch(error){
      throw withFailures(Error(notice+' Не удалось обновить сравнение. '+(failureText(error)||'Сравните заново.')),e,error)
    }
  }
  return {...result,remote,baseRevision:base.revision,notice,
    canPull:result.theirs.length>0||base.revision!==remote.revision}
}

async function compareCurrent(api:Api,p:Project,remote:Remote,base:TestSnapshot,apply?:ApplySet,mapping?:MappingPlan){
  const state=await readTestState(p)
  if(p.readonly||state.set.getAttribute('name')!=='tests'||base.revision>remote.revision)
    throw Error('Для сравнения нужен доступный для записи набор tests и актуальная рабочая копия.')
  const width=state.width??state.ids[0]?.length??base.rows[0]?.id.length??2
  const tmp=await fs.mkdtemp(join(tmpdir(),'polydesk-pull-'))
  try {
    if(mapping&&(!Array.isArray(mapping.rows?.local)||!Array.isArray(mapping.rows?.server))) throw stale()
    const server=await fetchSet(api,remote,tmp,width,base,mapping?.rows)
    if(mapping&&mapping.revision!==mappingRevision(base,state.sheet,server.metadata,remote)) throw stale()
    const disk=await testDisk(p.root)
    const current=await readTestState(p)
    if(current.sheet.revision!==state.sheet.revision) throw stale()
    const revision=hash(JSON.stringify([p.root,base,remote.id,remote.revision,remote.modified,
      p.original.get('problem.json'),state.sheet.revision,mapping,[...disk.files],server.metadata,[...server.files]]))
    if(apply&&apply.revision!==revision) throw stale()
    const linked=linkExamples(p,state.sheet.rows,disk.files,new Map(base.files))
    const {report,rows,groups,sources,identities,stable,mine}=combine(base,state,disk,server,apply?.choices,mapping?.rows)
    const changes=stable&&!report.theirs.length&&base.revision===remote.revision
      ?updates(state.sheet,disk.files,server,report.notes):[]
    if(state.sheet.rows.some((row,i)=>row.method==='generated'&&row.cmd!==server.rows[i]?.cmd)&&!changes.some(c=>c.method==='problem.saveScript'))
      report.notes.push('Проверьте генерацию в Polygon. Автоматически меняются только параметры прежнего генератора для закрытых тестов с явным номером и готовой парой файлов.')
    if(!linked){
      report.notes.push('Число примеров не совпадает с отметками sample. Согласуйте их перед отправкой примеров.')
      for(let i=changes.length-1;i>=0;i--) if(changes[i].key.startsWith('sample:')) changes.splice(i,1)
    }
    const deletes=state.original&&!mapping&&linked&&!report.theirs.length&&base.revision===remote.revision
      ?removals(server,mine,disk.files,state.sheet.rows,report.notes):[]
    const gaps=server.extras.tests.some((t,i)=>t.index!==i+1)
    if(gaps){
      report.notes.push('В Polygon есть пропуски. Номера на сайте в порядке файлов папки после Pull: '+server.extras.tests.map(t=>t.index).join(', '))
      for(const change of changes) if(change.method==='problem.saveTest')
        change.label+=' · Polygon № '+server.extras.tests[Number(change.args.testIndex)-1].index
    }
    const samples=state.sheet.rows.filter(r=>r.sample)
    const samplePairs=new Map(samples.map((r,i)=>[r.id,p.data.examples[i]]))
    for(const change of changes) if(change.method==='problem.saveTest'&&change.sample){
      const row=state.sheet.rows[Number(change.args.testIndex)-1]
      const pair=samplePairs.get(row.id)
      if(pair) change.detail+='\nВ условии · ввод '+JSON.stringify(pair.input)+' · вывод '+JSON.stringify(pair.output)
    }
    if(!apply){
      const options:Update[]=[]
      let previews=8
      for(const change of [...changes,...deletes]){
        const {key,label,detail}=change
        const option:Update={key,label,detail}
        if('input' in change&&change.input){
          const id=change.input
          if(previews-- > 0) option.lines=await inputDiff(join(tmp,'tests',id),server.files.get(id)!,
            join(p.root,'tests',id),disk.files.get(id)!)
          if(!option.lines) option.detail+='\nТекстовый просмотр недоступен. Сверьте хеши перед отправкой.'
        }
        options.push(option)
      }
      return {revision,...report,updates:options}
    }
    if(apply.update!==undefined){
      if(deletes.length) await deleteTests(api,p,remote,base,apply,state,server,selectedUpdates(deletes,apply.update),width,tmp)
      else await pushSet(api,p,remote,base,apply,state,disk.files,server,changes,width,tmp)
      return {revision,...report,updates:[]}
    }
    const retained=new Set(rows.map(r=>r.id))
    const removed=state.ids.filter(id=>!retained.has(id))
    if(removed.length&&apply.confirmRemoval&&!apply.confirmRemoval(removed)) throw Error('Удаление отменено. Папка не изменена.')
    const prior=base.xml&&hash(base.xml)===base.xmlHash&&(rows.some(row=>!row.id)||groups.some(g=>!g.id))
      ?parseTestSet(parseJudging(base.xml),base.rows.map(r=>r.id)):undefined
    const xml=sheetXml(state,{revision:state.sheet.revision,rows,groups},prior?{
      rows:identities.map(key=>prior.tests[key]),
      groups:new Map(prior.nodes.map(node=>[node.getAttribute('name')!,node]))
    }:undefined)
    const paths=new Map<string,string>()
    for(const [name,key] of server.files) paths.set(key,join(tmp,'tests',name))
    for(const [name,key] of disk.files) paths.set(key,join(p.root,'tests',name))
    const target=new Map<string,string>()
    for(const [i,row] of sources.entries()){
      const id=String(i+1).padStart(width,'0')
      target.set(id,row.input)
      if(row.answer) target.set(id+'.a',row.answer)
    }
    const xmlFile=join(tmp,'judging.xml')
    await fs.writeFile(xmlFile,xml,{flag:'wx'})
    paths.set(hash(xml),xmlFile)
    target.set('judging.xml',hash(xml))
    const baseline=serverXml(base,current.original,server.order,server.rows,server.groups)
    const examples=await examplesFor(p,state.sheet.rows,rows,
      (_,i,key)=>paths.get(key==='input'?sources[i].input:sources[i].answer??''),
      (row,i,key)=>disk.files.get(row.id+(key==='input'?'':'.a'))!==(key==='input'?sources[i].input:sources[i].answer))
    await apply.history.replace(disk,target,(_name,key)=>paths.get(key)!,examples&&examplesChanged(examples,p)?async()=>{
      Object.assign(p,await saveProject(p,{...p.data,...examples}))
    }:undefined)
    try {
      await apply.bind({revision:remote.revision,...baseline,files:[...server.files],rows:server.rows,groups:server.groups})
    } catch {
      return {revision,...report,updates:[],warning:'Набор сохранён в папке, но общая версия не обновлена. Сравните заново.'}
    }
    return {revision,...report,updates:[]}
  } finally {await fs.rm(tmp,{recursive:true,force:true})}
}
