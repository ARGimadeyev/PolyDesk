import fs = require('node:fs/promises')
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {validateDependencies} from './testGroups'
import type {TestSheet} from './testEditor'
import {hash} from './versions'

type SetData=Pick<TestSheet,'rows'|'groups'> & {files:Map<string,string>}
export type Update={key:string;label:string;detail:string}
type Change=Update & {method:'problem.saveTest'|'problem.saveTestGroup';args:Record<string,string>;input?:string}

// Each choice is a single API call. Never infer creation, removal or a move
// between test numbers from an edit. Parameters come only from the main process.
export function updates(sheet:TestSheet,files:Map<string,string>,server:SetData){
  const changes:Change[]=[]
  const names=new Map(server.groups.map(g=>[g.name,g]))
  const counts=new Map<string,number>()
  for(const {group} of server.rows) counts.set(group,(counts.get(group)??0)+1)
  for(const [i,row] of sheet.rows.entries()){
    const old=server.rows[i]
    if(!old||old.id!==row.id||old.sample||row.sample||old.method!=='manual'||row.method!=='manual'||row.cmd) continue
    const args:Record<string,string>={testIndex:String(i+1)}
    const lines:string[]=[]
    const input=files.get(row.id)!==server.files.get(row.id)?row.id:undefined
    if(input){
      if(!files.has(input+'.a')) continue
      lines.push('Вход '+input+' · '+server.files.get(input)!.slice(0,12)+' → '+files.get(input)!.slice(0,12))
    }
    if(row.group!==old.group){
      if(!names.has(row.group)||!old.group||counts.get(old.group)===1) continue
      args.testGroup=row.group
      lines.push('Группа '+old.group+' → '+row.group)
    }
    if(row.description!==old.description){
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
      if(!group.dependencies.length||group.dependencies.some(d=>d.includes(','))) continue
      const next=new Map(names)
      next.set(group.name,group)
      try {validateDependencies(next)} catch {continue}
      args.dependencies=group.dependencies.join(',')
      lines.push('Зависимости '+(old.dependencies.join(', ')||'—')+' → '+group.dependencies.join(', '))
    }
    if(lines.length) changes.push({key:'group:'+group.name,label:'Группа '+group.name,detail:lines.join('\n'),method:'problem.saveTestGroup',args})
  }
  return changes
}

export async function prepareUpdate(root:string,change:Change,sheet:TestSheet,files:Map<string,string>,server:SetData){
  const expected={rows:[...server.rows],groups:[...server.groups],files:new Map(server.files)}
  const args={...change.args}
  if(change.method==='problem.saveTest'){
    const index=Number(args.testIndex)-1
    expected.rows[index]=sheet.rows[index]
    const id=change.input
    if(id){
      const path=join(root,'tests',id)
      const stat=await fs.lstat(path)
      if(!stat.isFile()||stat.size>1024**2) throw Error('Для Push нужен обычный вход до 1 МиБ.')
      const bytes=await fs.readFile(path)
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
      if(!text||text.includes('\0')||bytes.length!==stat.size||hash(text)!==files.get(id))
        throw Error('Проверьте вход. Нужен неизменённый непустой текст UTF-8 без нулевых байтов.')
      args.testInput=text
      for(const name of [id,id+'.a']) expected.files.set(name,files.get(name)!)
    }
  } else {
    const index=server.groups.findIndex(g=>g.name===args.group)
    const group=sheet.groups.find(g=>g.name===args.group)!
    expected.groups[index]={...group,points:server.groups[index].points}
  }
  return {args,expected}
}
