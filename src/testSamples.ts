import fs = require('node:fs/promises')
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import type {TestSheet} from './testEditor'
import {snapshotExamples,type Project} from './project'
import {lossless} from './lossless'
import {hash} from './versions'

type Row=TestSheet['rows'][number]
export type Display={input?:string;output?:string;log?:string;verify?:boolean}
export type ApiDisplay={inputForStatement?:string;outputForStatement?:string;interactionLogForStatement?:string;verifyInputOutputForStatements?:boolean}
export function display(fields:Display){
  if(!fields||typeof fields!=='object'||Array.isArray(fields)) throw Error('Проверьте polydesk-display в judging.xml.')
  const {input,output,log,verify}=fields
  const value:Display={}
  for(const [key,text] of Object.entries({input,output,log})){
    if(text===undefined||text==='') continue
    if(typeof text!=='string'||text.includes('\0')) throw Error('Проверьте текст примера.')
    Object.assign(value,{[key]:text})
  }
  if(verify!==undefined){
    if(typeof verify!=='boolean') throw Error('Проверьте флаг проверки примера.')
    value.verify=verify
  }
  return Object.keys(value).length?{display:value}:{}
}
export function apiDisplay(t:ApiDisplay){
  return display({input:t.inputForStatement,output:t.outputForStatement,log:t.interactionLogForStatement,verify:t.verifyInputOutputForStatements})
}

function cases(text=''){
  const lines=text.split(/\r?\n/)
  let count=0,start=-1
  const fail=()=>{throw Error('Проверьте строки \\multitest и \\testcase и непустые блоки примера.')}
  for(const [i,line] of lines.entries()){
    if(!/^\\(multitest|testcase)$/i.test(line.trim())) continue
    if(!i&&line==='\\multitest') continue
    if(line!=='\\testcase'||lines[0]!=='\\multitest'||start>=0&&i===start) fail()
    start=i+1
    count++
  }
  if(lines[0]==='\\multitest'&&(!count||!lines.slice(start).join('\n'))) fail()
  return count
}
export function sampleArgs(old:Row,row:Row){
  const args:Record<string,string>={}
  if(old.sample!==row.sample) args.testUseInStatements=String(row.sample)
  const before=old.display??{},after=row.display??{}
  const fields={input:'testInputForStatements',output:'testOutputForStatements',log:'testInteractionLogForStatements',verify:'verifyInputOutputForStatements'}
  for(const key of Object.keys(fields) as (keyof Display)[]){
    if(before[key]===after[key]) continue
    if(key==='verify'&&after.verify===undefined) throw Error('Явно укажите проверку примера.')
    args[fields[key]]=String(after[key]??'')
  }
  const a=cases(after.input),b=cases(after.output)
  if(a&&b&&a!==b) throw Error('Число блоков примера во вводе и выводе различается.')
  return args
}
export function describeSample(row:Pick<Row,'sample'|'display'>){
  const d=row.display
  return [row.sample?'пример':'закрытый',d?.input!==undefined&&'ввод '+JSON.stringify(d.input),
    d?.output!==undefined&&'вывод '+JSON.stringify(d.output),d?.log!==undefined&&'журнал '+JSON.stringify(d.log),
    d?.verify!==undefined&&'проверка '+(d.verify?'включена':'выключена')].filter(Boolean).join(' · ')
}

const variants=(text:string)=>[text,text.replace(/\r?\n/g,'\r\n'),text.replace(/\r\n/g,'\n')]

// Keep edits made in the statement after the last XML save when hiding a sample.
export async function keepHiddenExamples(p:Project,old:Row[],rows:Row[],files:ReadonlyMap<string,unknown>){
  const visible=old.filter(r=>r.sample)
  if(visible.length!==p.data.examples.length) return
  const pairs=new Map(visible.map((r,i)=>[r.id,p.data.examples[i]]))
  for(const row of rows){
    const pair=pairs.get(row.id)
    if(!pair||row.sample) continue
    const value={...row.display}
    for(const key of ['input','output'] as const){
      const text=pair[key],name=row.id+(key==='input'?'':'.a')
      if(value[key]===undefined&&files.has(name)){
        const path=join(p.root,'tests',name)
        const stat=await fs.lstat(path)
        if(!stat.isFile()) throw Error('Проверьте файл '+name)
        if(stat.size<=2*Buffer.byteLength(text)){
          const data=await fs.readFile(path)
          if(variants(text).some(s=>data.equals(Buffer.from(s)))) continue
        }
      }
      value[key]=text
    }
    delete row.display
    Object.assign(row,display(value))
  }
}

export function linkExamples(p:Project,rows:Row[],files:Map<string,string>,base:Map<string,string>){
  const visible=rows.filter(r=>r.sample)
  if(visible.length!==p.data.examples.length) return false
  for(const [i,row] of visible.entries()){
    const pair=p.data.examples[i]
    const value={...row.display}
    for(const key of ['input','output'] as const){
      const text=pair[key],name=row.id+(key==='input'?'':'.a')
      if(value[key]===undefined&&variants(text).map(hash).some(key=>key===files.get(name)||key===base.get(name))) continue
      value[key]=text
    }
    delete row.display
    Object.assign(row,display(value))
  }
  return true
}

function sampleReader(){
  let total=0
  return async(file:string,fallback?:string)=>{
    const stat=await fs.lstat(file)
    if(!stat.isFile()||(total+=stat.size)>8*1024**2) throw Error('Нужны текстовые примеры до 8 МиБ.')
    const bytes=await fs.readFile(file)
    try {
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
      if(text.includes('\0')) throw Error('Двоичный тест.')
      return text
    } catch {
      // An existing printable example is safe to retain for a binary replacement.
      if(fallback!==undefined) return fallback
      throw Error('Для двоичного теста задайте текст примера.')
    }
  }
}

export async function initialExamples(rows:Row[],dir:string,answers:boolean){
  const read=sampleReader(),examples=[]
  for(const {id,sample,display} of rows){
    if(!sample) continue
    if(!answers&&display?.output===undefined)
      throw Error('Для примера '+id+' нужен ответ. Задайте вывод примера или основное решение в Polygon.')
    examples.push({input:display?.input??await read(join(dir,id)),
      output:display?.output??await read(join(dir,id+'.a')),
      ...(display?.log!==undefined&&{interactionLog:display.log})})
  }
  return examples
}

// Read defaults only for explicitly visible tests. Never read a hidden pair into the statement.
export async function examplesFor(p:Project,old:Row[],rows:Row[],path:(row:Row,i:number,key:'input'|'output')=>string|undefined,
  refresh?:(row:Row,i:number,key:'input'|'output')=>boolean){
  const visible=old.filter(r=>r.sample)
  const positions=new Map(visible.map((r,i)=>[r.id,i]))
  if(visible.length!==p.data.examples.length){
    if(!visible.length&&rows.filter(r=>r.sample).length===p.data.examples.length) return
    if(equal(visible.map(r=>r.id).sort(),rows.filter(r=>r.sample).map(r=>r.id).sort())) return
    throw Error('Согласуйте количество примеров в problem.json и sample в judging.xml.')
  }
  const examples=[],exampleSources=[],exampleExtras=[]
  const extras=snapshotExamples(p,p.data)
  let logsChanged=false
  const read=sampleReader()
  for(const [i,row] of rows.entries()){
    if(!row.sample) continue
    const source=positions.get(row.id)
    const pair={input:'',output:''}
    for(const key of ['input','output'] as const){
      const override=row.display?.[key]
      const changedDefault=source!==undefined&&override===undefined&&visible[source].display?.[key]===undefined&&refresh?.(row,i,key)
      if(!changedDefault&&source!==undefined&&visible[source].display?.[key]===override) pair[key]=p.data.examples[source][key]
      else if(override!==undefined) pair[key]=override
      else {
        const file=path(row,i,key)
        if(!file) throw Error('Сначала подготовьте вход и ответ или задайте текст примера.')
        pair[key]=await read(file,changedDefault&&source!==undefined?p.data.examples[source][key]:undefined)
      }
    }
    const extra=source===undefined?null:extras?.[source]??null
    const fields=lossless(extra??'{}')
    if(row.display?.log!==visible[source??-1]?.display?.log){
      logsChanged=true
      if(row.display?.log===undefined) delete fields.interactionLog
      else fields.interactionLog=row.display.log
    }
    exampleExtras.push(Object.keys(fields).length?JSON.stringify(fields):null)
    examples.push(pair)
    exampleSources.push(source??null)
  }
  return {examples,exampleSources,...(logsChanged&&{exampleExtras})}
}
export const localPath=(p:Project)=>(row:Row,_i:number,key:'input'|'output')=>row.id?join(p.root,'tests',row.id+(key==='input'?'':'.a')):undefined
