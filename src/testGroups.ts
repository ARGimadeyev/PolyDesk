import {DOMParser,XMLSerializer,type Element} from '@xmldom/xmldom'
import {entries,inputIds,inputWidth,parseJudging,readJudging} from './testFiles'
import {saveJudging,type Project} from './project'
import {hash} from './versions'

export type GroupEdit={revision:string;previous?:string;name:string}
type Group={name:string;tests:string[];dependencies:string[]}

export function children(parent:Element|undefined,tag:string){
  return Array.from(parent?.children??[]).filter(el=>el.tagName===tag)
}
export function section(parent:Element,tag:string){
  const nodes=children(parent,tag)
  if(nodes.length>1) throw Error('В judging.xml повторяется раздел '+tag+'.')
  return nodes[0]
}

function initialJudging(p:Project,ids:string[]){
  if(ids.some((id,i)=>Number(id)!==i+1))
    throw Error('Для создания judging.xml нужны последовательные номера входов с 1 без повторов.')
  const xml='<judging>\n  <testset name="tests">\n    <time-limit>'+p.data.timeLimitMs+'</time-limit>\n'+
    '    <memory-limit>'+p.data.memoryLimitMb*1048576+'</memory-limit>\n    <test-count>'+ids.length+'</test-count>\n'+
    '    <tests>\n'+'      <test method="manual"/>\n'.repeat(ids.length)+'    </tests>\n  </testset>\n</judging>'
  return new DOMParser().parseFromString(xml,'application/xml').documentElement!
}

export function validateDependencies(groups:ReadonlyMap<string,Pick<Group,'name'|'dependencies'>>){
  const waiting=new Map<string,number>()
  const dependents=new Map<string,string[]>()
  const ready:string[]=[]
  for(const {name,dependencies} of groups.values()){
    if(!dependencies.length) ready.push(name)
    waiting.set(name,dependencies.length)
    if(new Set(dependencies).size!==dependencies.length) throw Error('Повтор зависимости у группы «'+name+'».')
    for(const dep of dependencies){
      if(!groups.has(dep)) throw Error('Группа «'+name+'» зависит от неизвестной группы «'+dep+'».')
      if(!dependents.has(dep)) dependents.set(dep,[])
      dependents.get(dep)!.push(name)
    }
  }
  // Process prerequisites first, including long chains imported from XML.
  for(const name of ready){
    for(const next of dependents.get(name)??[]){
      const left=waiting.get(next)!-1
      waiting.set(next,left)
      if(!left) ready.push(next)
    }
  }
  if(ready.length!==groups.size) throw Error('В judging.xml есть цикл зависимостей групп.')
}

export async function loadTestSet(p:Project){
  const names=await entries(p.root)
  const ids=inputIds(names)
  const stored=names.includes('judging.xml')?await readJudging(p.root):undefined
  const node=stored?.node??initialJudging(p,ids)
  const revision=hash(JSON.stringify([p.root,stored?.xml,ids]))
  return {original:stored?.xml,revision,ids,names,...parseTestSet(node,ids)}
}

export function parseTestSet(node:Element,ids:string[]){
  const sets=children(node,'testset')
  if(sets.length!==1) throw Error('Для редактирования групп нужен один набор в judging.xml.')
  const set=sets[0]
  const container=section(set,'groups')
  const nodes=children(container,'group')
  const groups=new Map<string,Group>()
  const refs:Element[]=[]
  for(const el of nodes){
    const name=el.getAttribute('name')
    if(!name?.trim()) throw Error('В judging.xml есть группа без имени.')
    if(groups.has(name)) throw Error('Повторяется имя группы «'+name+'».')
    const links=children(section(el,'dependencies'),'dependency')
    for(const link of links) refs.push(link)
    groups.set(name,{name,tests:[],dependencies:links.map(d=>d.getAttribute('group')??'')})
  }
  validateDependencies(groups)
  const width=inputWidth(set)
  const files=new Map(ids.map(id=>[width?id:String(Number(id)),id]))
  if(files.size!==ids.length) throw Error('В папке tests повторяются номера. Уточните шаблон имён в judging.xml.')
  const tests=children(section(set,'tests'),'test')
  tests.forEach((el,i)=>{
    const name=el.getAttribute('group')
    if(!name) return
    const group=groups.get(name)
    if(!group) throw Error('Тест '+(i+1)+' ссылается на неизвестную группу «'+name+'».')
    const key=String(i+1).padStart(width??1,'0')
    group.tests.push(files.get(key)??key+' (нет файла)')
    refs.push(el)
  })
  return {set,container,nodes,refs,groups,tests,width}
}

export async function readGroups(p:Project){
  const {groups,revision}=await loadTestSet(p)
  return {groups:[...groups.values()],revision}
}

export async function saveGroup(p:Project,edit:GroupEdit){
  const {previous}=edit
  const name=edit.name.trim()
  if(!name||/[\x00-\x1f\u0085\u2028\u2029\ud800-\udfff\ufffe\uffff]/u.test(name)) throw Error('Введите имя группы в одну строку.')
  const state=await loadTestSet(p)
  if(edit.revision!==state.revision) throw Error('Набор изменён в другой программе. Откройте «Группы» заново.')
  if(state.groups.has(name)) throw Error('Группа «'+name+'» уже существует.')
  const {set,original}=state
  const doc=set.ownerDocument!
  if(previous===undefined){
    let container=state.container
    if(!container){
      container=doc.createElement('groups')
      set.appendChild(container)
    }
    const group=doc.createElement('group')
    group.setAttribute('name',name)
    group.setAttribute('points-policy','each-test')
    group.setAttribute('feedback-policy','complete')
    container.appendChild(group)
  } else {
    const group=state.nodes.find(el=>el.getAttribute('name')===previous)
    if(!group) throw Error('Группа не найдена. Откройте «Группы» заново.')
    group.setAttribute('name',name)
    for(const el of state.refs) if(el.getAttribute('group')===previous) el.setAttribute('group',name)
  }
  const serializer=new XMLSerializer()
  const xml=serializer.serializeToString(doc)
  // Reject non-round-trippable XML (e.g. character references normalized to line breaks).
  if(serializer.serializeToString(parseJudging(xml).ownerDocument!)!==xml)
    throw Error('Не удалось сохранить символы judging.xml без изменений. Проверьте XML.')
  await saveJudging(p,original,xml)
}
