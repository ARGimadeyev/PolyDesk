import {lossless} from './lossless'
import {display,examplesFor,keepHiddenExamples,localPath,type Display} from './testSamples'
import fs = require('node:fs/promises')
import type {BigIntStats} from 'node:fs'
import {join} from 'node:path'
import {XMLSerializer,type Element} from '@xmldom/xmldom'
import {saveJudging,type Project} from './project'
import {entries,parseJudging,testFile} from './testFiles'
import {children,loadTestSet,section,validateDependencies} from './testGroups'
import {hash} from './versions'

export type TestSheet={
  revision:string
  rows:Array<{id:string;group:string;points:string;sample:boolean;display?:Display;description:string;method:string;cmd:string}>
  groups:Array<{id:string;name:string;points:string;pointsPolicy:string;feedbackPolicy:string;dependencies:string[]}>
}

const conflict=()=>Error('Набор тестов изменён в другой программе. Откройте «Тесты» заново.')

// Reading a sheet must not load gigabytes of test data into the editor.
function fileStamp(s:BigIntStats){
  if(!s.isFile()) throw conflict()
  return {file:[s.dev,s.ino,s.size,s.mtimeNs].join('/'),change:String(s.ctimeNs)}
}
async function stamp(path:string){
  return fileStamp(await fs.lstat(path,{bigint:true}))
}

export function testMetadata(ids:string[],{tests,nodes,groups}:Pick<Awaited<ReturnType<typeof loadTestSet>>,'tests'|'nodes'|'groups'>){
  return {
    rows:ids.map((id,i)=>{
      const el=tests[i]
      const attr=(name:string)=>el?.getAttribute(name)??''
      return {...display(JSON.parse(attr('polydesk-display')||'{}')),id,group:attr('group'),points:attr('points'),sample:['true','1'].includes(attr('sample')),
        description:attr('description'),method:attr('method')||'manual',cmd:attr('cmd')}
    }),
    groups:nodes.map(el=>{
      const name=el.getAttribute('name')!
      return {id:name,name,points:el.getAttribute('points')??'',pointsPolicy:el.getAttribute('points-policy')||'each-test',
        feedbackPolicy:el.getAttribute('feedback-policy')||'complete',dependencies:groups.get(name)!.dependencies}
    })
  }
}

export async function readTestState(p:Project){
  const state=await loadTestSet(p)
  const {set,names,ids,width,tests}=state
  if(ids.some((id,i)=>Number(id)!==i+1||(width&&id!==String(i+1).padStart(width,'0'))))
    throw Error('Проверьте нумерацию входов с единицы и шаблон имён в judging.xml.')
  const inputs=new Set(ids)
  if(names.some(n=>n.endsWith('.a')&&!inputs.has(n.slice(0,-2))))
    throw Error('В папке tests есть ответы без входа. Сначала проверьте файлы.')
  const count=section(set,'test-count')?.textContent?.trim()
  if((tests.length&&tests.length!==ids.length)||(count!==undefined&&count!==String(ids.length)))
    throw Error('Согласуйте test-count, список test в judging.xml и количество входов.')
  const dir=join(p.root,'tests')
  const files=new Map<string,Awaited<ReturnType<typeof stamp>>>()
  for(const name of names.filter(n=>testFile.test(n)).sort()) files.set(name,await stamp(join(dir,name)))
  const sheet:TestSheet={
    revision:hash(JSON.stringify([state.revision,[...files]])),
    ...testMetadata(ids,state)
  }
  return {...state,sheet,files,dir}
}
type Snapshot=Awaited<ReturnType<typeof readTestState>>

export async function readTestSheet(p:Project):Promise<TestSheet>{
  return (await readTestState(p)).sheet
}

function checkIds(items:{id:string}[],known:Set<string>){
  for(const {id} of items) if(id!==''&&!known.delete(id)) throw Error('Неизвестный или повторяющийся номер теста или группы.')
}
function checkPoints(points:string){
  if(typeof points!=='string'||(points!==''&&(!/^\d+(?:\.\d+)?$/.test(points)||!Number.isFinite(Number(points)))))
    throw Error('Баллы должны быть неотрицательным числом. Дробную часть отделите точкой.')
}
export function checkGroupPolicy(g:TestSheet['groups'][number]){
  if(!['each-test','complete-group'].includes(g.pointsPolicy)||!['none','points','icpc','complete'].includes(g.feedbackPolicy))
    throw Error('Проверьте правила группы «'+g.name+'».')
}
type XmlState=Pick<Snapshot,'set'|'tests'|'nodes'|'ids'|'groups'|'container'>
function checkSheet(state:XmlState,sheet:TestSheet){
  checkIds(sheet.rows,new Set(state.ids))
  checkIds(sheet.groups,new Set(state.groups.keys()))
  const groups=new Map(sheet.groups.map(g=>[g.name,g]))
  if(groups.size!==sheet.groups.length) throw Error('Повторяется имя группы.')
  for(const g of sheet.groups){
    if(!g.name.trim()||g.name!==g.name.trim()||/[\x00-\x1f\u0085\u2028\u2029]/.test(g.name))
      throw Error('Введите имя группы в одну строку без пробелов по краям.')
    checkGroupPolicy(g)
    if(!Array.isArray(g.dependencies)) throw Error('Проверьте зависимости группы «'+g.name+'».')
    checkPoints(g.points)
  }
  validateDependencies(groups)
  for(const [i,row] of sheet.rows.entries()){
    if(typeof row.group!=='string'||(row.group&&!groups.has(row.group)))
      throw Error('Тест '+(i+1)+' ссылается на неизвестную группу.')
    if(typeof row.sample!=='boolean'||typeof row.description!=='string'||typeof row.cmd!=='string')
      throw Error('Проверьте свойства теста '+(i+1)+'.')
    if(!['manual','generated'].includes(row.method)||(row.method==='generated'?!row.cmd.trim():!!row.cmd))
      throw Error('Для сгенерированного теста нужна команда, для ручного оставьте её пустой. Тест '+(i+1)+'.')
    checkPoints(row.points)
  }
}

function ensure(parent:Element,tag:string){
  return section(parent,tag)??parent.appendChild(parent.ownerDocument!.createElement(tag))
}

// Replace only direct children of the requested kind. Keep comments, extension
// elements and the original nodes' attributes attached to the right identities.
function replaceList(parent:Element,tag:string,items:Element[]){
  const old=children(parent,tag)
  for(const [i,el] of old.entries()){
    if(!items[i]) parent.removeChild(el)
    else if(items[i]!==el) parent.replaceChild(items[i].cloneNode(true),el)
  }
  for(const el of items.slice(old.length)) parent.appendChild(el.cloneNode(true))
}
function attr(el:Element,key:string,value:string,implicit=''){
  if((el.getAttribute(key)??implicit)===value) return
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.test(value))
    throw Error('Недопустимый символ в поле '+key+'.')
  if(value) el.setAttribute(key,value)
  else el.removeAttribute(key)
}
export function sheetXml(state:XmlState,sheet:TestSheet,missing?:{
  rows:(Element|undefined)[];groups:Map<string,Element>
}){
  checkSheet(state,sheet)
  const {set,tests,nodes,ids}=state
  const doc=set.ownerDocument!
  const oldRows=new Map(ids.map((id,i)=>[id,tests[i]]))
  const rows=sheet.rows.map((row,i)=>{
    const original=!row.id&&missing?.rows[i]
    const previous=oldRows.get(row.id)??(original?doc.importNode(original,true):undefined)
    const el=previous??doc.createElement('test')
    attr(el,'method',row.method,previous?'manual':'')
    attr(el,'cmd',row.cmd)
    const raw=el.getAttribute('polydesk-display')
    if(raw||row.display){
      const {input,output,log,verify,...extra}=lossless(raw||'{}')
      const next={...extra,...display(row.display??{}).display}
      attr(el,'polydesk-display',Object.keys(next).length?JSON.stringify(next):'')
    }
    attr(el,'group',row.group)
    attr(el,'description',row.description)
    attr(el,'points',row.points)
    if(row.sample!==['true','1'].includes(el.getAttribute('sample')??'')) attr(el,'sample',String(row.sample))
    return el
  })
  const count=ensure(set,'test-count')
  if(count.textContent!==String(rows.length)) count.textContent=String(rows.length)
  replaceList(ensure(set,'tests'),'test',rows)
  const oldGroups=new Map(nodes.map(el=>[el.getAttribute('name')!,el]))
  const renamed=new Map(sheet.groups.filter(g=>g.id).map(g=>[g.id,g.name]))
  const groups=sheet.groups.map(g=>{
    const original=!g.id&&missing?.groups.get(g.name)
    const el=oldGroups.get(g.id)??(original?doc.importNode(original,true):doc.createElement('group'))
    attr(el,'name',g.name)
    attr(el,'points',g.points)
    attr(el,'points-policy',g.pointsPolicy,g.id?'each-test':'')
    attr(el,'feedback-policy',g.feedbackPolicy,g.id?'complete':'')
    if(g.dependencies.length||section(el,'dependencies')){
      const parent=ensure(el,'dependencies')
      const existing=new Map(children(parent,'dependency').map(d=>[renamed.get(d.getAttribute('group')!)??d.getAttribute('group')!,d]))
      replaceList(parent,'dependency',g.dependencies.map(name=>{
        const link=existing.get(name)??doc.createElement('dependency')
        attr(link,'group',name)
        return link
      }))
    }
    return el
  })
  if(groups.length||state.container) replaceList(ensure(set,'groups'),'group',groups)
  const serializer=new XMLSerializer()
  const xml=serializer.serializeToString(doc)
  if(serializer.serializeToString(parseJudging(xml).ownerDocument!)!==xml)
    throw Error('Не удалось сохранить символы judging.xml без изменений. Проверьте XML.')
  return xml
}

// Publish without replacing a file created by another program. Volumes without
// hard link support can still use exclusive copies.
async function publish(source:string,target:string,expected:string){
  try {
    await fs.link(source,target)
    return expected
  }
  catch(e){
    if(!['EPERM','ENOTSUP','ENOSYS','EXDEV'].includes((e as NodeJS.ErrnoException).code??'')) throw e
    await fs.copyFile(source,target,fs.constants.COPYFILE_EXCL)
    return (await stamp(target)).file
  }
}

async function commit(p:Project,state:Snapshot,sheet:TestSheet,xml:string,sync:boolean){
  const {dir,ids,files,original}=state
  const width=state.width??ids[0]?.length??2
  const linked=sync?await examplesFor(p,state.sheet.rows,sheet.rows,localPath(p)):undefined
  const moves=new Map<string,string>()
  const added:string[]=[]
  for(const [i,row] of sheet.rows.entries()){
    const target=ids[i]??String(i+1).padStart(width,'0')
    if(!row.id) added.push(target)
    else {
      moves.set(row.id,target)
      if(files.has(row.id+'.a')) moves.set(row.id+'.a',target+'.a')
    }
  }
  const changed=[...files.keys()].filter(name=>moves.get(name)!==name)
  if(!changed.length&&!added.length) return saveJudging(p,original,xml,linked)
  const excluded=changed.some(name=>!moves.has(name))
  await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
  await entries(p.root)
  const stage=await fs.mkdtemp(join(dir,excluded?'excluded-':'.polydesk-'))
  const staged:string[]=[]
  const installed=new Map<string,string>()
  try {
    if(excluded&&original!==undefined) await fs.writeFile(join(stage,'judging.xml'),original,{flag:'wx'})
    for(const name of changed){
      const backup=join(stage,name)
      await fs.rename(join(dir,name),backup)
      staged.push(name)
      if((await stamp(backup)).file!==files.get(name)!.file) throw conflict()
    }
    for(const name of staged){
      const target=moves.get(name)
      if(!target) continue
      installed.set(target,await publish(join(stage,name),join(dir,target),files.get(name)!.file))
    }
    for(const name of added){
      const handle=await fs.open(join(dir,name),'wx')
      try {installed.set(name,fileStamp(await handle.stat({bigint:true})).file)}
      finally {await handle.close()}
    }
    const expected=new Map(installed)
    for(const [name,target] of moves) if(name===target) expected.set(name,files.get(name)!.file)
    const actual=(await entries(p.root)).filter(n=>testFile.test(n))
    if(actual.length!==expected.size) throw conflict()
    for(const name of actual) if((await stamp(join(dir,name))).file!==expected.get(name)) throw conflict()
    await saveJudging(p,original,xml,linked)
  } catch(error) {
    // Roll back only our own files. If the IDE has taken a name, keep its
    // version and the displaced original for manual recovery.
    let failed=false
    for(const [name,file] of installed){
      try {
        const path=join(dir,name)
        if((await stamp(path)).file!==file) throw conflict()
        await fs.unlink(path)
      } catch {failed=true}
    }
    for(const name of staged){
      try {
        await publish(join(stage,name),join(dir,name),files.get(name)!.file)
        await fs.unlink(join(stage,name))
      } catch {failed=true}
    }
    if(failed) throw Error('Сохранение прервано. Проверьте файлы и резервные копии в '+stage)
    if(excluded&&original!==undefined) await fs.unlink(join(stage,'judging.xml')).catch(()=>{})
    await fs.rmdir(stage).catch(()=>{})
    throw error
  }
  for(const name of staged) if(moves.has(name)) await fs.unlink(join(stage,name)).catch(()=>{})
  if(!excluded) await fs.rmdir(stage).catch(()=>{})
}

const saving=new Set<string>()
export async function saveTestSheet(p:Project,sheet:TestSheet,sync=false):Promise<void>{
  if(p.readonly) throw Error('Задача доступна только для чтения.')
  if(saving.has(p.root)) throw Error('Дождитесь сохранения набора тестов.')
  saving.add(p.root)
  try {
    const state=await readTestState(p)
    if(state.sheet.revision!==sheet.revision) throw conflict()
    if(sync) await keepHiddenExamples(p,state.sheet.rows,sheet.rows,state.files)
    await commit(p,state,sheet,sheetXml(state,sheet),sync)
  } finally {saving.delete(p.root)}
}
