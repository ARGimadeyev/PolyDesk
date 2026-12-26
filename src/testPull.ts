import fs = require('node:fs/promises')
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import type {Polygon,Remote} from './polygon'
import type {Project} from './project'
import {checkOwner} from './testPush'
import {readTestState,sheetXml,type TestSheet} from './testEditor'
import {testDisk,TestHistory} from './testHistory'
import type {TestSnapshot} from './testAudit'
import {hash,type Choices} from './versions'

type Row=TestSheet['rows'][number]
type Group=TestSheet['groups'][number]
type Pair=Omit<Row,'id'> & {input:string;answer?:string}
type Api=Pick<Polygon,'summary'|'call'|'saveTestData'>
type ApiTest={index:number;manual:boolean;useInStatements:boolean;inputBase64?:string;scriptLine?:string;
  points?:number;description?:string;group?:string}
type ApiGroup={name:string;pointsPolicy:string;feedbackPolicy:string;dependencies:string[]}
type Conflict={id:string;label:string;local:string;other:string}
const stale=()=>Error('Набор изменился после сравнения. Сравните с Polygon заново.')
const invalid=()=>Error('Проверьте группы, команды и нумерацию тестов Polygon.')
const params=(remote:Remote)=>({problemId:String(remote.id),testset:'tests'})

async function fetchSet(api:Api,remote:Remote,root:string,width:number,base:TestSnapshot){
  await checkOwner(api,remote)
  async function metadata(){
    const tests=await api.call('problem.tests',{...params(remote),noInputs:'false'}) as ApiTest[]
    const groups=await api.call('problem.viewTestGroup',params(remote)) as ApiGroup[]
    if(!Array.isArray(tests)||!Array.isArray(groups)||tests.length>100000||
      new Set(groups.map(g=>g.name)).size!==groups.length) throw invalid()
    return {tests,groups}
  }
  const first=await metadata()
  const rows:Row[]=[],dir=join(root,'tests')
  await fs.mkdir(dir)
  let total=0
  for(const [i,t] of first.tests.entries()){
    if(t.index!==i+1||typeof t.manual!=='boolean'||typeof t.useInStatements!=='boolean'||
      (!t.manual&&!t.scriptLine)||typeof (t.group??'')!=='string'||typeof (t.description??'')!=='string') throw invalid()
    const id=String(i+1).padStart(width,'0')
    const input=join(dir,id)
    if(t.manual&&t.inputBase64!==undefined){
      if(typeof t.inputBase64!=='string') throw invalid()
      const bytes=Buffer.from(t.inputBase64,'base64')
      if(bytes.toString('base64')!==t.inputBase64) throw invalid()
      await fs.writeFile(input,bytes,{flag:'wx',mode:0o600})
    } else await api.saveTestData(i+1,false,input)
    await api.saveTestData(i+1,true,input+'.a')
    total+=(await fs.stat(input)).size+(await fs.stat(input+'.a')).size
    if(total>4*1024**3) throw Error('Размер набора Polygon превышает 4 ГиБ.')
    rows.push({id,group:t.group??'',points:String(t.points??''),sample:t.useInStatements,
      description:t.description??'',method:t.manual?'manual':'generated',cmd:t.manual?'':t.scriptLine!})
  }
  const points=new Map(base.groups.map(g=>[g.name,g.points]))
  const groups=first.groups.map(g=>{
    if(!g.name||!Array.isArray(g.dependencies)||g.dependencies.some(x=>typeof x!=='string')) throw invalid()
    // viewTestGroup does not expose a numeric group score. Do not clear the local value.
    return {name:g.name,id:g.name,points:points.get(g.name)??'',dependencies:g.dependencies,
      feedbackPolicy:g.feedbackPolicy.toLowerCase(),pointsPolicy:g.pointsPolicy.toLowerCase().replace('_','-')}
  })
  if(!equal(first,await metadata())) throw stale()
  await checkOwner(api,remote)
  const files=(await testDisk(root)).files
  return {rows,groups,files,metadata:hash(JSON.stringify(first))}
}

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
        else if(!equal(pair,items[i])) throw ambiguous()
      }
    }
    for(const [i,pair] of items.entries()){
      if(keys[i]!==undefined) continue
      const key=signature(pair),pos=positions.get(key)
      if(pos===undefined) continue
      if(repeated.has(key)){
        if(!exact) continue
        if(!equal(pair,base[i])) throw ambiguous()
        keys[i]=i
        used.add(i)
        continue
      }
      keys[i]=pos
      used.add(pos)
    }
    return repeated
  }
  match(p=>JSON.stringify([p.input,p.answer,p.method,p.cmd,p.group,p.points,p.description,p.sample]),true)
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
    item.group&&'группа '+item.group,item.points&&'баллы '+item.points,item.sample?'пример':'закрытый',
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
  remote:Awaited<ReturnType<typeof fetchSet>>,choices?:Choices){
  const before=pairs(base.rows,new Map(base.files)),local=pairs(state.sheet.rows,disk.files),other=pairs(remote.rows,remote.files)
  const old=before.map((_,i)=>i),mine=align(before,local),theirs=align(before,other)
  const report={mine:[] as string[],theirs:[] as string[],conflicts:[] as Conflict[]}
  function choose(id:string,label:string,left:string,right:string){
    report.conflicts.push({id,label,local:left,other:right})
    const side=choices?.[id]
    if(choices&&side!=='local'&&side!=='other') throw Error('Выберите вариант для каждого конфликта набора.')
    return side==='other'
  }
  function merge<T extends Pair|Group>(id:string,label:string,b:T|undefined,l:T|undefined,r:T|undefined){
    const changedHere=!equal(b,l),changedThere=!equal(b,r)
    if(changedHere) report.mine.push(label+' · '+describe(l))
    if(changedThere) report.theirs.push(label+' · '+describe(r))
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
    const l=local[localIndex.get(key)??-1],r=other[remoteIndex.get(key)??-1]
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
  const remoteRows=remote.rows.map((row,i)=>({...row,id:state.ids[localIndex.get(theirs[i])??-1]??''}))
  const groups=orderGroups(base.groups,state.sheet.groups,remote.groups,picked,report,choose)
  return {report,rows,groups,sources,remoteRows}
}

export async function compareSet(api:Api,p:Project,remote:Remote,base:TestSnapshot,apply?:{
  revision:string;choices:Choices;history:TestHistory;bind:(snapshot:TestSnapshot)=>Promise<void>
}){
  const state=await readTestState(p)
  if(p.readonly||state.set.getAttribute('name')!=='tests'||base.revision>remote.revision)
    throw Error('Для сравнения нужен доступный для записи набор tests и актуальная рабочая копия.')
  const width=state.width??state.ids[0]?.length??base.rows[0]?.id.length??2
  const tmp=await fs.mkdtemp(join(tmpdir(),'polydesk-pull-'))
  try {
    const server=await fetchSet(api,remote,tmp,width,base)
    const disk=await testDisk(p.root)
    const current=await readTestState(p)
    if(current.sheet.revision!==state.sheet.revision) throw stale()
    const revision=hash(JSON.stringify([p.root,base,remote.id,remote.revision,remote.modified,
      state.sheet.revision,[...disk.files],server.metadata,[...server.files]]))
    if(apply&&apply.revision!==revision) throw stale()
    const {report,rows,groups,sources,remoteRows}=combine(base,state,disk,server,apply?.choices)
    if(!apply) return {revision,...report}
    const xml=sheetXml(state,{revision:state.sheet.revision,rows,groups})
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
    const remoteGroups=server.groups.map(g=>({...g,id:state.groups.has(g.name)?g.name:''}))
    const remoteXml=sheetXml(current,{revision:current.sheet.revision,rows:remoteRows,groups:remoteGroups})
    await apply.history.replace(disk,target,(_name,key)=>paths.get(key)!)
    try {
      await apply.bind({revision:remote.revision,xmlHash:hash(remoteXml),files:[...server.files],rows:server.rows,groups:server.groups})
    } catch {throw Error('Набор сохранён в папке, но общая версия не обновлена. Сравните заново.')}
    return {revision,...report}
  } finally {await fs.rm(tmp,{recursive:true,force:true})}
}
