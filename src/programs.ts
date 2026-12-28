import type {Element} from '@xmldom/xmldom'
import {readMaterials,safeMaterialPath,type MaterialFile} from './materials'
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
  for(const set of children(judging,'testset')){
    const testset=set.getAttribute('name')??''
    for(const [i,test] of nested(set,'tests','test').entries()){
      if(test.getAttribute('method')!=='generated') continue
      const cmd=test.getAttribute('cmd')??''
      const command:Command={testset,index:i+1,cmd}
      commands.push(command)
      const token=cmd.trim().split(/\s+/,1)[0]
      const match=byCommand.get(token)
      const where='tests/judging.xml · '+testset.slice(0,100)+' №'+(i+1)+' · '+cmd.slice(0,200)+': '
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
  }
  const assigned=new Set(programs.map(p=>p.path))
  for(const file of executables.values()){
    if(generators.has(file.path)) programs.push({...file,role:'generator'})
    else if(!assigned.has(file.path)) programs.push({...file,role:'executable'})
  }
  for(const program of programs) program.type=types.get(program.path)??undefined
  return {files,programs,resources,commands,diagnostics}
}
