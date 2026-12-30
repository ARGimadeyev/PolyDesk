import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {XMLSerializer,type Element} from '@xmldom/xmldom'
import {chooseMaterialIndex,limit,parseManifest,type ChooseName,type MaterialPlan} from './materials'
import type {Polygon,Remote} from './polygon'
import type {PolygonCache} from './polygonCache'
import {inspectSource} from './programWrite'
import type {importWorkingSet} from './testPull'
import {templatePackages} from './texPackages'
import {readCheckedFile} from './createdFiles'

type Kind='solution'|'resource'|'source'|'aux'
type FileInfo={name:string;length:number;modificationTimeSeconds?:number;sourceType?:string;tag?:string
  resourceAdvancedProperties?:{forTypes:string;main:boolean;stages:string[];assets:string[]}}
type TestInfo={index:number;manual:boolean;scriptLine?:string}
type SetInfo=Awaited<ReturnType<typeof importWorkingSet>>['first']
type Staged=Extract<MaterialPlan,{staged:true}>
const invalid=(name:string)=>Error('Некорректные данные Polygon: '+name)
const strings=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(s=>typeof s==='string'&&s.length>0)

export async function generation(api:Polygon,id:number,set?:SetInfo){
  const tests=set?.tests??await api.call('problem.tests',{problemId:String(id),testset:'tests',noInputs:'true'}) as TestInfo[]
  if(!Array.isArray(tests)||tests.length>100000) throw invalid('problem.tests')
  const commands=[]
  let previous=0
  for(const [i,t] of tests.entries()){
    if(!Number.isSafeInteger(t?.index)||t.index<=previous||typeof t.manual!=='boolean') throw invalid('problem.tests')
    previous=t.index
    if(!t.manual){
      if(typeof t.scriptLine!=='string'||!t.scriptLine.trim()) throw invalid('scriptLine')
      commands.push({position:i+1,index:t.index,scriptLine:t.scriptLine})
    }
  }
  return {commands,script:set?.script??await api.generationScript()}
}

async function metadata(api:Polygon,remote:Remote,set?:SetInfo){
  const get=(name:string)=>api.call('problem.'+name,{problemId:String(remote.id)})
  const files=await get('files') as {resourceFiles:FileInfo[];sourceFiles:FileInfo[];auxFiles:FileInfo[]}
  const solutions=(set?.solutions??await get('solutions')) as FileInfo[]
  const info=remote.info??await get('info')
  if(!info||typeof info!=='object'||Array.isArray(info)) throw invalid('problem.info')
  const checker=await get('checker'),validator=await get('validator')
  // Polygon rejects problem.interactor for non-interactive problems.
  const interactor='interactive' in info&&info.interactive===false?null:await get('interactor')
  for(const name of [checker,validator,interactor]) if(name!=null&&typeof name!=='string') throw invalid('назначение программы')
  const extraValidators=await get('extraValidators')
  if(!strings(extraValidators)) throw invalid('extraValidators')
  const checkerTests=await get('checkerTests'),validatorTests=await get('validatorTests'),materials=await get('materials')
  if(!Array.isArray(checkerTests)||!Array.isArray(validatorTests)||!Array.isArray(materials)) throw invalid('самопроверки и материалы')
  const workingCopy={checker,validator,interactor,extraValidators,checkerTests,validatorTests,materials,
    ...await generation(api,remote.id,set),info,revision:remote.revision,modified:remote.modified}
  return {files,solutions,workingCopy}
}

function append(parent:Element,tag:string,attrs:Record<string,string|undefined>={}){
  const el=parent.ownerDocument!.createElement(tag)
  for(const [key,value] of Object.entries(attrs)) if(value!==undefined) el.setAttribute(key,value)
  parent.appendChild(el)
  return el
}

// Keep the original API descriptors as well as the equivalent catalog declarations.
// A built-in checker may have a name but no downloadable source.
function describe({files,solutions,workingCopy}:Awaited<ReturnType<typeof metadata>>){
  const root=parseManifest('<problem><judging/></problem>')
  const section=append(root,'files'),resources=append(section,'resources'),executables=append(section,'executables')
  const assets=append(root,'assets'),answers=append(assets,'solutions')
  const items=new Map<string,{kind:Kind;info:FileInfo}>()
  let total=0
  const tags=new Map([['MA','main'],['OK','accepted'],['WA','wrong-answer'],['TL','time-limit-exceeded'],
    ['RE','runtime-error'],['ML','memory-limit-exceeded'],['PE','presentation-error'],['RJ','rejected']])
  function add(kind:Kind,list:FileInfo[]){
    if(!Array.isArray(list)) throw invalid(kind)
    for(const info of list){
      if(!info||typeof info.name!=='string'||!info.name||!Number.isSafeInteger(info.length)||info.length<0||
        info.length>512*1024**2||items.size>=50000||(total+=info.length)>4*1024**3||
        info.sourceType!==undefined&&typeof info.sourceType!=='string') throw invalid(kind)
      const path=(kind==='solution'?'solutions/':kind==='aux'?'auxiliary/':'files/')+info.name
      if(items.has(path)) throw Error('Совпадают пути материалов Polygon: '+path)
      items.set(path,{kind,info})
      if(kind==='resource'){
        const props=info.resourceAdvancedProperties
        if(props&&(!strings(props.assets)||!strings(props.stages)||typeof props.forTypes!=='string')) throw invalid(path)
        const node=append(resources,'file',{path,'for-type':props?.forTypes})
        if(props){
          const stages=append(node,'stages'),targets=append(node,'assets')
          for(const name of props.stages) append(stages,'stage',{name:name.toLowerCase()})
          for(const name of props.assets) append(targets,'asset',{name:name.toLowerCase()})
        }
      } else if(kind==='source') append(append(executables,'executable'),'source',{path,type:info.sourceType})
      else if(kind==='solution'){
        if(typeof info.tag!=='string'||!info.tag.trim()) throw invalid(path)
        append(append(answers,'solution',{tag:tags.get(info.tag)??info.tag}),'source',{path,type:info.sourceType})
      }
    }
  }
  add('resource',files?.resourceFiles)
  add('source',files?.sourceFiles)
  add('aux',files?.auxFiles)
  add('solution',solutions)
  const unavailable:string[]=[]
  function assign(role:string,name:unknown){
    if(typeof name!=='string'||!name) return
    const path='files/'+name,item=items.get(path)
    if(item?.kind!=='source'){unavailable.push(role+' · '+name);return}
    append(append(assets,role),'source',{path,type:item.info.sourceType})
  }
  assign('checker',workingCopy.checker)
  assign('validator',workingCopy.validator)
  for(const name of workingCopy.extraValidators) assign('validator',name)
  assign('interactor',workingCopy.interactor)
  return {items,xml:new XMLSerializer().serializeToString(root),unavailable}
}

export async function importWorkingPrograms(api:Polygon,remote:Remote,temp:string,cache?:PolygonCache,
  chooseName?:ChooseName,set?:SetInfo){
  if(remote.access!=='OWNER'||!remote.owner||remote.working!==remote.revision) throw invalid('владелец и ревизия')
  api.progress?.step('Назначения и зависимости программ')
  const first=await metadata(api,remote,set)
  const {items,xml,unavailable}=describe(first)
  const index=await chooseMaterialIndex(items,{},[],chooseName)
  index.workingCopy={...first.workingCopy,unavailable}
  for(const item of index.files){
    const {info,kind}=items.get(item.path)!
    item.kind=kind
    item.polygon=info
  }
  if(Buffer.byteLength(JSON.stringify(index,null,2))+1>limit||Buffer.byteLength(xml)>limit) throw invalid('слишком большой каталог')
  const materials:Staged={staged:true,index,xml,entries:new Map()}
  let packages:string[]=[]
  for(const [path,{kind,info}] of items){
    api.progress?.step('Материалы · '+(materials.entries.size+1)+' из '+items.size)
    const source=join(temp,'program-'+materials.entries.size)
    const key='material/'+JSON.stringify([kind,info])
    const reused=await cache?.restore(key,source)
    const {size,hash}=reused?await inspectSource(source):await api.saveProgram(kind,info.name,source,info.length)
    if(!hash) throw invalid('нет контрольной суммы '+path)
    api.progress?.check()
    if(!reused) await cache?.save(key,source)
    materials.entries.set(path,{size,hash,source})
    if(path==='files/statements.ftl')
      packages=templatePackages((await readCheckedFile(source,limit,'Слишком большой шаблон.')).toString('utf8'))
  }
  async function recheck(checked?:SetInfo){
    if(!equal(first,await metadata(api,{...remote,info:undefined},checked))){
      await cache?.discardAttempt()
      throw Error('Список файлов, назначения или сценарий Polygon изменились. Повторите импорт.')
    }
  }
  const message='Из рабочей копии получено файлов: '+items.size+'.'+
    (unavailable.length?' Нет исходников в API: '+unavailable.slice(0,5).join(', ')+'.':'')
  return {materials,packages,recheck,message}
}
