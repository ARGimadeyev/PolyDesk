import {sampleArgs,describeSample} from './testSamples'
import fs = require('node:fs/promises')
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {validateDependencies} from './testGroups'
import {checkGroupPolicy,type TestSheet} from './testEditor'
import {generationChange} from './testGeneration'
import {hash,lineChanges} from './versions'

type SetData=Pick<TestSheet,'rows'|'groups'> & {files:Map<string,string>;disabled?:boolean;script?:string}
export type Update={key:string;label:string;detail:string;lines?:ReturnType<typeof lineChanges>}

// The preview has its own budget. Sending still reads and verifies the entire input.
async function previewText(path:string,digest:string){
  if(!(await fs.lstat(path)).isFile()) return
  const file=await fs.open(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const {size}=await file.stat()
    if(size>32*1024) return
    const buffer=Buffer.alloc(size+1)
    if((await file.read(buffer)).bytesRead!==size) return
    const text=buffer.toString('utf8',0,size)
    if(text.includes('\0')||hash(text)!==digest||text.split('\n',501).length>500) return
    return text
  } finally {await file.close()}
}
export async function inputDiff(server:string,before:string,disk:string,after:string){
  const left=await previewText(server,before)
  if(left===undefined) return
  const right=await previewText(disk,after)
  if(right!==undefined) return lineChanges(left,right)
}
type Change=Update & {args:Record<string,string>} & (
  {method:'problem.saveScript';indices:number[]} |
  {method:'problem.enableGroups'|'problem.enablePoints'} |
  {method:'problem.saveTest';input?:string;sample?:boolean} |
  {method:'problem.saveTestGroup';group:TestSheet['groups'][number]}
)

// Each choice is a single API call. Never infer creation, removal or a move
// between test numbers from an edit. Parameters come only from the main process.
export function updates(sheet:TestSheet,files:Map<string,string>,server:SetData,notes?:string[]){
  const changes:Change[]=[]
  if(server.script){
    const script=generationChange(server.script,server.rows,sheet.rows,files)
    if(script) changes.push({key:'script',method:'problem.saveScript',label:'Команды генерации',
      indices:script.indices,detail:script.detail,args:{source:script.source}})
  }
  const names=new Map(server.groups.map(g=>[g.name,g]))
  const members=new Map<string,number>()
  for(const {group} of server.rows) members.set(group,(members.get(group)??0)+1)
  const retained=new Set(sheet.rows.map(r=>r.group))
  // The XML describes the desired state. A mode change is always a separate confirmation.
  const disable=server.groups.length>0&&!sheet.groups.length&&sheet.rows.every(r=>!r.group)
  if(disable||server.disabled&&sheet.groups.length){
    changes.push({key:'mode:groups',label:(disable?'Отключить':'Включить')+' группы tests',
      detail:disable?'Будут отключены все группы и назначения: '+server.groups.map(g=>g.name).join(', '):
        'После включения проверьте состав групп. Назначения не отправляются.',
      method:'problem.enableGroups',args:{enable:String(!disable)}})
  }
  const scores=server.rows.filter(r=>r.points!=='').length
  const local=sheet.rows.filter(r=>r.points!=='').length
  if(server.rows.length&&((!scores&&local)||(scores===server.rows.length&&!local))){
    changes.push({key:'mode:points',label:(local?'Включить':'Отключить')+' баллы всей задачи',
      detail:local?'Значения баллов отправляются после повторного сравнения.':'Будут отключены баллы у всех тестов задачи.',
      method:'problem.enablePoints',args:{enable:String(!!local)}})
  }
  for(const [i,row] of sheet.rows.entries()){
    const old=server.rows[i]
    if(!old||old.id!==row.id) continue
    if(row.sample!==old.sample||!equal(row.display,old.display)){
      const mismatch=row.sample&&(!row.display?.input&&files.get(row.id)!==server.files.get(row.id)||
        !row.display?.output&&files.get(row.id+'.a')!==server.files.get(row.id+'.a'))
      if(mismatch) notes?.push('Показ теста '+row.id+' остановлен. Вход или ответ на сайте отличается от файла. Сначала согласуйте пару.')
      else {
        const detail=describeSample(old)+' → '+describeSample(row)
        changes.push({key:'sample:'+i,label:'Пример · тест '+row.id,detail,method:'problem.saveTest',
          args:{testIndex:String(i+1)},sample:true})
      }
    }
    if(row.method!==old.method||row.cmd!==old.cmd) continue
    // Polygon drops the group and its policies when its last member leaves.
    if(row.group!==old.group&&members.get(old.group)===1&&!retained.has(old.group)){
      if(old.group&&names.has(row.group))
        notes?.push('Перенос последнего теста из группы «'+old.group+'» заблокирован. Polygon может удалить группу и её настройки. Сначала добавьте в неё другой тест.')
      continue
    }
    const args:Record<string,string>={testIndex:String(i+1)}
    const lines:string[]=[]
    const input=files.get(row.id)!==server.files.get(row.id)?row.id:undefined
    if(input){
      if(row.sample||old.sample||old.method!=='manual'||!files.has(input+'.a')) continue
      lines.push('Вход '+input+' · '+server.files.get(input)!.slice(0,12)+' → '+files.get(input)!.slice(0,12))
    }
    if(row.group!==old.group){
      if(!names.has(row.group)) continue
      args.testGroup=row.group
      lines.push('Группа '+old.group+' → '+row.group)
    }
    if(row.description!==old.description){
      if(row.sample||old.sample||old.method!=='manual') continue
      args.testDescription=row.description
      lines.push('Описание «'+old.description+'» → «'+row.description+'»')
    }
    if(row.points!==old.points){
      if(!old.points||!/^\d+(?:\.\d{1,2})?$/.test(row.points)||Number(row.points)>=1e9) continue
      args.testPoints=row.points
      lines.push('Баллы '+old.points+' → '+row.points)
    }
    if(lines.length) changes.push({key:'row:'+i,label:'Тест '+row.id,detail:lines.join('\n'),method:'problem.saveTest',args,input})
  }
  for(const group of sheet.groups){
    const old=names.get(group.name)
    if(!old) continue
    const args:Record<string,string>={group:group.name}
    const lines:string[]=[]
    if(old.feedbackPolicy!==group.feedbackPolicy){
      args.feedbackPolicy=group.feedbackPolicy.toUpperCase()
      lines.push('Обратная связь '+old.feedbackPolicy+' → '+group.feedbackPolicy)
    }
    if(old.pointsPolicy!==group.pointsPolicy){
      args.pointsPolicy=group.pointsPolicy.toUpperCase().replace('-','_')
      lines.push('Начисление '+old.pointsPolicy+' → '+group.pointsPolicy)
    }
    if(!equal(old.dependencies,group.dependencies)){
      if(group.dependencies.some(d=>d.includes(','))) continue
      const next=new Map(names)
      next.set(group.name,group)
      try {validateDependencies(next)} catch {continue}
      args.dependencies=group.dependencies.join(',')
      lines.push('Зависимости '+(old.dependencies.join(', ')||'—')+' → '+group.dependencies.join(', '))
    }
    if(lines.length) changes.push({key:'group:'+group.name,label:'Группа '+group.name,detail:lines.join('\n'),method:'problem.saveTestGroup',args,group})
  }
  return changes
}

// Keep the preview order, even if the renderer supplied the keys in another order.
export function selectedUpdates<T extends Update>(available:T[],selection:unknown){
  const keys=typeof selection==='string'?[selection]:selection
  const invalid=()=>Error('Выберите доступные правки без повторов после сравнения.')
  if(!Array.isArray(keys)||!keys.length||keys.length>available.length) throw invalid()
  const wanted=new Set(keys)
  const result=available.filter(c=>wanted.has(c.key))
  if(result.length!==keys.length) throw invalid()
  return result
}

async function readInput(root:string,id:string,files:Map<string,string>){
  const path=join(root,'tests',id)
  const stat=await fs.lstat(path)
  if(!stat.isFile()||stat.size>1024**2) throw Error('Для Push нужен обычный вход до 1 МиБ.')
  const bytes=await fs.readFile(path)
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  if(!text||text.includes('\0')||bytes.length!==stat.size||hash(text)!==files.get(id))
    throw Error('Проверьте вход. Нужен неизменённый непустой текст UTF-8 без нулевых байтов.')
  return text
}

// Check every prefix before the first write. Two legal edits can together
// remove the last member of a group or create a cycle via an unselected group.
export async function validateBatch(root:string,changes:Change[],files:Map<string,string>,server:SetData){
  if(changes.some(c=>c.method==='problem.saveScript')&&changes.length!==1)
    throw Error('Проверьте сценарий генерации отдельно.')
  if(changes.some(c=>c.key.startsWith('mode:'))&&changes.length!==1)
    throw Error('Измените режим отдельно и сравните набор заново.')
  const remaining=new Map<string,number>()
  for(const {group} of server.rows) remaining.set(group,(remaining.get(group)??0)+1)
  const groups=new Map(server.groups.map(g=>[g.name,g]))
  for(const change of changes){
    if(change.method==='problem.saveTestGroup'){
      checkGroupPolicy(change.group)
      if(change.args.dependencies!==undefined){
        groups.set(change.group.name,change.group)
        validateDependencies(groups)
      }
      continue
    }
    if(change.method!=='problem.saveTest') continue
    const {args,input}=change
    if(args.testGroup){
      const from=server.rows[Number(args.testIndex)-1].group
      const count=from?remaining.get(from)!-1:Infinity
      if(!count) throw Error('Нельзя перенести последний тест группы «'+from+'». Измените выбор.')
      remaining.set(from,count)
      remaining.set(args.testGroup,(remaining.get(args.testGroup)??0)+1)
    }
    if(input) await readInput(root,input,files)
  }
}

export async function prepareUpdate(root:string,change:Change,sheet:TestSheet,files:Map<string,string>,server:SetData){
  const expected={rows:[...server.rows],groups:[...server.groups],files:new Map(server.files)}
  const args={...change.args}
  if(change.method==='problem.saveTest'){
    const index=Number(args.testIndex)-1
    const {sample,display,...rest}=server.rows[index]
    const {sample:visible,display:next,...local}=sheet.rows[index]
    expected.rows[index]=change.sample?{...rest,sample:visible,...(next&&{display:next})}:{...local,sample,...(display&&{display})}
    if(change.sample) Object.assign(args,sampleArgs(server.rows[index],sheet.rows[index]))
    const id=change.input
    if(id){
      args.testInput=await readInput(root,id,files)
      for(const name of [id,id+'.a']) expected.files.set(name,files.get(name)!)
    }
  } else if(change.method==='problem.saveTestGroup'){
    const index=server.groups.findIndex(g=>g.name===args.group)
    expected.groups[index]={...change.group,points:server.groups[index].points}
  }
  if(change.method==='problem.saveScript'){
    for(const i of change.indices){
      const {id,cmd}=sheet.rows[i]
      expected.rows[i]={...server.rows[i],cmd}
      for(const file of [id,id+'.a']) expected.files.set(file,files.get(file)!)
    }
  }
  if(change.method==='problem.enableGroups'){
    expected.groups=[]
    expected.rows=expected.rows.map(row=>({...row,group:''}))
  }
  if(change.method==='problem.enablePoints')
    expected.rows=expected.rows.map((row,i)=>({...row,points:args.enable==='true'?sheet.rows[i].points||'0':''}))
  return {args,expected}
}
