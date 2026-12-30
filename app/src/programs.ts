import fs = require('node:fs/promises')
import {basename,join} from 'node:path'
import {fileStamp,readCheckedFile} from './createdFiles'
import {installProgram,digest,inspectSource,previewLimit} from './programWrite'
import {XMLSerializer,type Element} from '@xmldom/xmldom'
import {readMaterials,safeMaterialPath,parseManifest,validate,limit,materialConflict,localName,localPath,materialFolder,inFolder,type MaterialFile} from './materials'
import {entries,readJudging} from './testFiles'
import {children} from './testGroups'

type Source=MaterialFile & {type?:string}
type Role='solution'|'validator'|'checker'|'interactor'|'generator'|'executable'
type Program=Source & {role:Role;tag?:string;name?:string}
type Resource=Source & {location?:string;forType?:string;stages:string[];assets:string[]}
type Command={testset:string;index:number;cmd:string;path?:string}
export type ProgramCatalog={
  files:MaterialFile[]
  programs:Program[]
  resources:Resource[]
  commands:Command[]
  diagnostics:string[]
}

function nested(parent:Element|undefined,section:string,tag:string){
  return children(parent,section).flatMap(el=>children(el,tag))
}
function names(parent:Element,section:string,tag:string){
  return nested(parent,section,tag).map(el=>el.getAttribute('name')??'')
}

// Only command tokens can abbreviate executable names. XML references always use the full ZIP path.
function aliases(path:string){
  const name=path.slice(path.lastIndexOf('/')+1)
  const stem=name.replace(/\.[^.]+$/,'')
  return [path,name,stem,path.slice(0,path.length-name.length)+stem]
}

export async function readPrograms(root:string):Promise<ProgramCatalog>{
  const tests=await entries(root)
  const judging=tests.includes('judging.xml')?(await readJudging(root)).node:undefined
  const materials=await readMaterials(root)
  const manifest=materials?.manifest
  const files=(materials?.index.files??[]).map(({path,file})=>({path,file}))
  const index=new Map(files.map(f=>[f.path,f]))
  const programs:Program[]=[],resources:Resource[]=[],commands:Command[]=[],diagnostics:string[]=[]
  const executables=new Map<string,Source>()
  const types=new Map<string,string|null>()
  const byCommand=new Map<string,{path?:string;other?:string}>()

  function reference(el:Element,context:string):Source|undefined{
    const path=el.getAttribute('path')??''
    const item=index.get(path)
    if(!path) diagnostics.push('polygon/problem.xml · '+context+': отсутствует path.')
    else if(!safeMaterialPath(path)) diagnostics.push('polygon/problem.xml · '+context+': опасный путь '+path.slice(0,1024))
    else if(!item) diagnostics.push('polygon/problem.xml · '+context+': '+path+' отсутствует в polygon/files.json.')
    else return {...item,type:el.getAttribute('type')||undefined}
  }
  function source(el:Element){
    for(const tag of ['binary','copy'])
      for(const node of children(el,tag)) reference(node,el.tagName+'/'+tag)
    const nodes=children(el,'source')
    if(nodes.length!==1){
      diagnostics.push('polygon/problem.xml · '+el.tagName+': '+(nodes.length?
        'неоднозначный source: '+nodes.map(n=>n.getAttribute('path')).join(', '):'отсутствует source.'))
      return
    }
    const file=reference(nodes[0],el.tagName+'/source')
    if(file?.type){
      const previous=types.get(file.path)
      if(previous===undefined) types.set(file.path,file.type)
      else if(previous&&previous!==file.type){
        diagnostics.push('polygon/problem.xml · '+file.path+': неоднозначный тип исходника '+previous+' / '+file.type)
        types.set(file.path,null)
      }
    }
    return file
  }

  for(const section of children(manifest,'files')){
    for(const el of nested(section,'resources','file')){
      const file=reference(el,'resources/file')
      if(!file) continue
      const location=el.getAttribute('location')??undefined
      if(location!==undefined&&!safeMaterialPath(location)){
        diagnostics.push('polygon/problem.xml · '+file.path+': опасный location '+location.slice(0,1024))
        continue
      }
      resources.push({...file,location,forType:el.getAttribute('for-type')??undefined,
        stages:names(el,'stages','stage'),assets:names(el,'assets','asset')})
    }
    for(const el of nested(section,'executables','executable')){
      const file=source(el)
      if(file) executables.set(file.path,file)
      // Even an unresolved declaration can make a short command ambiguous.
      const sources=children(el,'source')
      const declared=sources.length===1?sources[0].getAttribute('path'):null
      const candidate=declared&&safeMaterialPath(declared)?declared:undefined
      for(const node of [...sources,...children(el,'binary')]){
        const path=node.getAttribute('path')
        if(!path) continue
        // An unsafe path can only block a shorthand, never resolve to a file.
        const valid=safeMaterialPath(path)
        const keys=valid?aliases(path):aliases(path.split(/[\\/]/).at(-1)!)
        for(const key of keys){
          const previous=byCommand.get(key)
          if(!valid||!candidate) byCommand.set(key,{})
          else if(!previous) byCommand.set(key,{path:candidate})
          else if(previous.path!==candidate) previous.other=candidate
        }
      }
    }
  }

  function asset(el:Element,role:Role){
    const file=source(el)
    if(!file) return
    programs.push({...file,role,name:el.getAttribute('name')??undefined,tag:el.getAttribute('tag')??undefined})
  }
  for(const assets of children(manifest,'assets')){
    for(const role of ['checker','interactor','validator'] as const)
      for(const el of children(assets,role)) asset(el,role)
    for(const el of nested(assets,'validators','validator')) asset(el,'validator')
    for(const el of nested(assets,'solutions','solution')) asset(el,'solution')
  }

  const generators=new Set<string>()
  function resolve(testset:string,index:number,cmd:string,source:string){
    const command:Command={testset,index,cmd}
    commands.push(command)
    const token=cmd.trim().split(/\s+/,1)[0]
    const match=byCommand.get(token)
    const where=source+' · '+testset.slice(0,100)+' №'+index+' · '+cmd.slice(0,200)+': '
    if(!token) diagnostics.push(where+'отсутствует cmd.')
    else if(!safeMaterialPath(token)) diagnostics.push(where+'опасный путь генератора.')
    else if(!match) diagnostics.push(where+'генератор не найден в files/executables.')
    else if(!match.path) diagnostics.push(where+'неоднозначный или опасный source в files/executables.')
    else if(match.other) diagnostics.push(where+'неоднозначное имя генератора: '+match.path+', '+match.other)
    else if(!executables.has(match.path)) diagnostics.push(where+'недоступен исходник '+match.path)
    else {
      command.path=match.path
      generators.add(match.path)
    }
  }
  for(const set of children(judging,'testset')){
    for(const [i,test] of nested(set,'tests','test').entries()){
      if(test.getAttribute('method')==='generated')
        resolve(set.getAttribute('name')??'',i+1,test.getAttribute('cmd')??'','tests/judging.xml')
    }
  }
  if(materials?.index.workingCopy){
    // The editable test sheet wins once present. Until then use original Polygon indices.
    const {commands,unavailable}=JSON.parse(materials.raw).workingCopy
    if(!judging&&Array.isArray(commands)) for(const item of commands){
      if(!Number.isSafeInteger(item?.index)||item.index<1||typeof item.scriptLine!=='string') throw Error('Проверьте workingCopy.commands.')
      resolve('tests',item.index,item.scriptLine,'polygon/files.json')
    }
    if(Array.isArray(unavailable)) for(const name of unavailable)
      if(typeof name==='string') diagnostics.push('Нет исходника в API Polygon: '+name)
  }
  const assigned=new Set(programs.map(p=>p.path))
  for(const file of executables.values()){
    if(generators.has(file.path)) programs.push({...file,role:'generator'})
    else if(!assigned.has(file.path)) programs.push({...file,role:'executable'})
  }
  for(const program of programs) program.type=types.get(program.path)??undefined
  return {files,programs,resources,commands,diagnostics}
}

function describe(bytes:Buffer,size=bytes.length){
  const prefix=bytes.subarray(0,previewLimit),truncated=size>prefix.length
  let text:string|undefined
  if(!prefix.includes(0)){
    try {text=new TextDecoder('utf-8',{fatal:true}).decode(prefix,{stream:truncated})}
    catch(error){if(!(error instanceof TypeError)) throw error} // Non-UTF-8 attachment.
  }
  return {size,text,truncated}
}

export async function programPage(root:string,path?:string){
  const catalog=await readPrograms(root)
  const selected=path??catalog.files[0]?.path
  const view=selected?await preview(root,selected,catalog):undefined
  return {files:catalog.files,diagnostics:catalog.diagnostics.slice(0,100),view}
}

export async function previewProgram(root:string,path:string){
  return preview(root,path,await readPrograms(root))
}
async function preview(root:string,path:string,catalog:ProgramCatalog){
  const item=catalog.files.find(f=>f.path===path)
  if(!item||!localPath(item.file)) throw Error('Нет файла в polygon/files.json: '+path)
  await materialFolder(join(root,'polygon','materials'),item.file)
  const physical=join(root,'polygon','materials',item.file)
  const stat=await fs.lstat(physical,{bigint:true})
  const bytes=await readCheckedFile(physical,512*1024**2,'Слишком большой файл.',previewLimit)
  if(fileStamp(stat)!==fileStamp(await fs.lstat(physical,{bigint:true}))) throw changed()
  const assigned=catalog.programs.filter(p=>p.path===path)
  const dependencies=catalog.resources.filter(r=>r.path===path||assigned.some(p=>
    (!r.assets.length||r.assets.includes(p.role))&&(!r.forType||!p.type||
      r.forType.split(/[;:]/).some(type=>type===p.type||type.endsWith('*')&&p.type!.startsWith(type.slice(0,-1))))))
  return {...item,physical,assigned,dependencies,stamp:fileStamp(stat),...describe(bytes,Number(stat.size))}
}

export type AddProgram={
  path:string
  file?:string
  purpose:'solution'|'checker'|'validator'|'interactor'|'executable'|'resource'
  type?:string
  tag?:string
}
function declare(root:Element,input:AddProgram){
  const {path,purpose,type,tag}=input
  if(!['solution','checker','validator','interactor','executable','resource'].includes(purpose)||
    [type,tag].some(value=>value!==undefined&&(typeof value!=='string'||!/^[a-zA-Z0-9._+#-]{0,80}$/.test(value))))
    throw Error('Проверьте назначение, тип и тег программы.')
  function append(parent:Element,name:string){
    const node=root.ownerDocument!.createElement(name)
    parent.appendChild(node)
    return node
  }
  function section(parent:Element,name:string){
    const nodes=children(parent,name)
    if(nodes.length>1) throw Error('В polygon/problem.xml повторяется раздел '+name+'.')
    return nodes[0]??append(parent,name)
  }
  const files=purpose==='resource'||purpose==='executable'
  let container=section(root,files?'files':'assets')
  if(purpose==='checker'||purpose==='interactor'){
    if(children(container,purpose).length) throw Error('В polygon/problem.xml уже есть '+purpose+'.')
  } else container=section(container,purpose+'s')
  if(purpose==='solution'&&tag==='main'&&children(container,'solution').some(n=>n.getAttribute('tag')==='main'))
    throw Error('В задаче уже есть основное решение.')
  const node=append(container,purpose==='resource'?'file':purpose)
  if(purpose==='solution'&&tag) node.setAttribute('tag',tag)
  const source=purpose==='resource'?node:append(node,'source')
  source.setAttribute('path',path)
  if(type) source.setAttribute('type',type)
  const xml=new XMLSerializer().serializeToString(root.ownerDocument!)
  parseManifest(xml)
  return xml
}

function changed(){return Error('Файлы изменились. Сравните их заново.')}
async function prepare(root:string,source:string,input:AddProgram){
  if(!(await fs.lstat(root)).isDirectory()) throw Error('Нужна папка задачи без ссылок.')
  const dir=join(root,'polygon','materials')
  const current=await readMaterials(root)
  const index=current?.index??{files:[],properties:{},images:[]}
  const {path}=input,name=input.file??basename(source)
  const conflicts:string[]=[]
  const registered=index.files.find(item=>item.path===path)
  const safe=safeMaterialPath(path)
  if(!safe) conflicts.push('Недопустимый путь в ZIP.')
  const file=safe?inFolder(registered?.file??path,name):name
  const replace=!!registered&&registered.file===file
  if(!localName(name)||!localPath(file)) conflicts.push('Недопустимое имя файла. Выберите другое имя.')
  if(registered&&!replace) conflicts.push('Путь ZIP уже связан с '+registered.file+'. Измените путь или сравните файлы для замены.')
  if(current&&!current.missingFolder&&!conflicts.length){
    const conflict=await materialConflict(dir,file,replace)
    if(conflict) conflicts.push(conflict)
  }
  const read=async(name:string)=>{
    const {prefix,size,hash}=await inspectSource(name)
    return {...describe(prefix,size),hash}
  }
  const after=await read(source)
  const before=replace&&!conflicts.length?await read(join(dir,file)):undefined
  if(path==='files/statements.ftl'&&after.size>limit) conflicts.push('Шаблон превышает 16 МиБ.')
  let xml=current?.xml??'<problem><judging/></problem>',raw=current?.raw
  if(!replace&&!conflicts.length){
    try {
      index.files.push({path,file})
      validate(index)
      xml=declare(current?.manifest??parseManifest(xml),input)
      raw=JSON.stringify(index,null,2)+'\n'
      if(Buffer.byteLength(raw)>limit||Buffer.byteLength(xml)>limit) conflicts.push('Слишком большой индекс или XML.')
    } catch(e){
      if(!(e instanceof Error)) throw e
      conflicts.push(e.message)
    }
  }
  if((current?.total??0)+after.size-(before?.size??0)>4*1024**3) conflicts.push('Материалы превышают 4 ГиБ.')
  const revision=digest(JSON.stringify([root,source,input,current&&digest(current.raw),current&&digest(current.xml),current?.missingFolder,before?.hash,after.hash]))
  const plan={root,source,input,file,conflicts,before,after,revision}
  return {plan,raw,xml,missingFolder:current?.missingFolder,oldRaw:current?.raw,oldXml:current?.xml}
}

export async function planAddProgram(root:string,source:string,input:AddProgram){
  return (await prepare(root,source,input)).plan
}
export type ProgramPlan=Awaited<ReturnType<typeof planAddProgram>>
export async function applyProgramPlan(plan:ProgramPlan,confirmReplacement=false){
  if(plan.conflicts.length) throw Error(plan.conflicts.join('\n'))
  const next=await prepare(plan.root,plan.source,plan.input)
  if(next.plan.conflicts.length||next.plan.revision!==plan.revision||!next.raw) throw changed()
  const {file,before}=next.plan
  if(before&&confirmReplacement!==true) throw Error('Сравните файлы и подтвердите замену.')
  if(before?.hash===next.plan.after.hash) return
  await installProgram({root:plan.root,file,source:plan.source,hash:next.plan.after.hash,replace:before?.hash,
    raw:next.raw,xml:next.xml,missingFolder:next.missingFolder,oldRaw:next.oldRaw,oldXml:next.oldXml})
}
