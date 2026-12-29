import {createHash} from 'node:crypto'
import {open} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {apiDisplay,type ApiDisplay} from './testSamples'
import {readTestSheet,readTestState,sheetXml,testMetadata,type TestSheet} from './testEditor'
import {inputIds,parseJudging,type TestPlan} from './testFiles'
import {parseTestSet} from './testGroups'
import type {Project} from './project'
import {hash} from './versions'

export function importSamples(plan:TestPlan,examples:Project['data']['examples'],tests:(ApiDisplay & {index:number;useInStatements:boolean})[]){
  if(!plan.judging) throw Error('Нет XML для привязки примеров.')
  const ids=inputIds([...plan.files.keys()])
  const state=parseTestSet(parseJudging(plan.judging),ids)
  const sheet={revision:'',...testMetadata(ids,state)}
  if(!Array.isArray(tests)||tests.length!==ids.length) throw Error('Количество тестов в API и ZIP различается.')
  let index=0,changed=false
  for(const [i,row] of sheet.rows.entries()){
    const item=tests[i]
    if(item.index!==i+1||item.useInStatements!==row.sample) throw Error('Порядок примеров в API и ZIP различается.')
    const {display}=apiDisplay(item)
    if(display){row.display=display;changed=true}
    if(!row.sample) continue
    const pair=examples[index++]
    if(!pair) throw Error('В пакете не хватает открытых примеров.')
    if(display?.log!==undefined) Object.assign(pair,{interactionLog:display.log})
    if(display?.input!==undefined) pair.input=display.input
    if(display?.output!==undefined) pair.output=display.output
  }
  if(index!==examples.length) throw Error('Проверьте число примеров в пакете.')
  if(changed) plan.judging=sheetXml({...state,ids},sheet)
}

// Use the verified archive stream or private staging area, never editable files.
export function packageSnapshot(plan:TestPlan,revision:number){
  const files=plan.staged?plan.files:plan.digests
  if(!plan.judging||!files||files.size!==plan.files.size) throw Error('Нет полного снимка тестов.')
  const ids=inputIds([...files.keys()])
  const metadata=testMetadata(ids,parseTestSet(parseJudging(plan.judging),ids))
  return {revision,xml:plan.judging,xmlHash:hash(plan.judging),files:[...files],...metadata}
}
// Profiles created before XML-aware Push only contain xmlHash.
export type TestSnapshot=Omit<ReturnType<typeof packageSnapshot>,'xml'> & {xml?:string}

function compare(base:TestSnapshot,sheet:TestSheet,files:Map<string,string>){
  const differences:string[]=[]
  const old=new Map(base.files)
  // Matching bytes are evidence for a possible move, not an instruction to rename.
  const positions=new Map<string,string|null>()
  for(const [name,digest] of old) if(!name.endsWith('.a'))
    positions.set(digest,positions.has(digest)?null:name)
  for(const [name,digest] of files){
    if(old.get(name)===digest) continue
    const source=!name.endsWith('.a')&&positions.get(digest)
    const hint=source?' · совпадает с прежним входом '+source:''
    differences.push((old.has(name)?'Изменён ':'Добавлен ')+name+hint)
  }
  for(const name of old.keys()) if(!files.has(name)) differences.push('Удалён '+name)
  for(const [i,row] of sheet.rows.entries()){
    if(base.rows[i]&&!isDeepStrictEqual(base.rows[i],row)) differences.push('Параметры теста '+row.id+' изменены')
  }
  const groups=new Map(base.groups.map(g=>[g.name,g]))
  for(const group of sheet.groups){
    const previous=groups.get(group.name)
    if(!isDeepStrictEqual(previous,group)) differences.push('Группа '+group.name+(previous?' изменена':' добавлена'))
    groups.delete(group.name)
  }
  for(const name of groups.keys()) differences.push('Группа '+name+' удалена')
  if(!isDeepStrictEqual(base.groups.map(g=>g.name),sheet.groups.map(g=>g.name))&&
     base.groups.length===sheet.groups.length&&sheet.groups.every(g=>base.groups.some(b=>b.name===g.name)))
    differences.push('Изменён порядок групп')
  return differences
}

export async function auditTests(p:Project,examples:Project['data']['examples'],base?:TestSnapshot){
  const {sheet,original}=await readTestState(p)
  const files=new Map<string,string>()
  const empty:string[]=[],missing:string[]=[],blankAnswers:string[]=[]
  const warnings:string[]=[],samples:string[]=[]
  const buffer=Buffer.allocUnsafe(128*1024)
  async function scan(name:string){
    const handle=await open(join(p.root,'tests',name),'r')
    try {
      const stat=await handle.stat()
      if(!stat.isFile()) throw Error('Проверьте файл '+name)
      const digest=createHash('sha256')
      let size=0
      while(size<stat.size){
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,stat.size-size),size)
        if(!bytesRead) throw Error('Файл изменился во время проверки: '+name)
        digest.update(buffer.subarray(0,bytesRead))
        size+=bytesRead
      }
      files.set(name,digest.digest('hex'))
      return size
    } finally {await handle.close()}
  }
  for(const {id,sample} of sheet.rows){
    if(sample) samples.push(id)
    if(!await scan(id)) empty.push(id)
    const size=await scan(id+'.a').catch(e=>{if(e.code!=='ENOENT') throw e})
    if(size===undefined) missing.push(id)
    else if(!size) blankAnswers.push(id+'.a')
  }
  if((await readTestSheet(p)).revision!==sheet.revision)
    throw Error('Набор изменился во время проверки. Обновите вкладку и повторите проверку.')
  if(empty.length) warnings.push('Пустые входы: '+empty.join(', '))
  if(missing.length) warnings.push('Нет ответов: '+missing.join(', '))
  if(blankAnswers.length) warnings.push('Пустые ответы: '+blankAnswers.join(', '))
  if(samples.length!==examples.length)
    warnings.push('В XML отмечено примеров: '+samples.length+', в условии: '+examples.length+'.')
  samples.forEach((id,i)=>{
    if(!examples[i]||sheet.rows[Number(id)-1]?.display?.input===examples[i].input) return
    const input=examples[i].input.replace(/\r\n/g,'\n')
    if(files.get(id)!==hash(input)&&files.get(id)!==hash(input.replace(/\n/g,'\r\n')))
      warnings.push('Пример '+(i+1)+' и вход '+id+' различаются. Проверьте порядок и специальную разметку примера.')
  })
  const differences=base?compare(base,sheet,files):[]
  if(base&&original===undefined) differences.push('Удалён judging.xml')
  else if(base?.xmlHash&&original&&base.xmlHash!==hash(original)) differences.push('Изменён judging.xml')
  return {revision:base?.revision,count:sheet.rows.length,samples,warnings,differences}
}
