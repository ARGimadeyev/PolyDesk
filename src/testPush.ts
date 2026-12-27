import fs = require('node:fs/promises')
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {pushBlock,type Polygon,type Remote} from './polygon'
import {loadTestSet} from './testGroups'
import type {Project} from './project'

type Api=Pick<Polygon,'summary'|'call'>
type Test={index:number;manual:boolean;scriptLine?:string;group?:string;useInStatements:boolean;inputBase64?:string}
type Group={name:string;pointsPolicy:string;feedbackPolicy:string;dependencies:string[]}
const params=(remote:Remote)=>({problemId:String(remote.id),testset:'tests'})

export async function checkOwner(api:Api,remote:Remote,modified:boolean|null=remote.modified){
  const item=await api.summary()
  if(remote.access!=='OWNER'||item.accessType!=='OWNER'||!remote.owner||remote.owner!==item.owner)
    throw Error('Для обмена тестами нужен подтверждённый владелец задачи.')
  if(pushBlock(remote)||item.id!==remote.id||item.name!==remote.name||item.revision!==remote.revision||
    item.workingCopyRevision!==remote.working||typeof item.modified!=='boolean'||(modified!==null&&item.modified!==modified))
    throw Error('Рабочая копия изменилась. Сравните с Polygon заново.')
  return item.modified
}

async function list(api:Api,remote:Remote){
  const result=await api.call('problem.tests',{...params(remote),noInputs:'false'}) as Test[]
  if(!Array.isArray(result)||result.some((test,i)=>test.index!==i+1))
    throw Error('Нужны последовательные номера тестов Polygon с единицы.')
  return result
}

async function groupList(api:Api,remote:Remote){
  const result=await api.call('problem.viewTestGroup',params(remote)) as Group[]
  if(!Array.isArray(result)||result.some(g=>!g.name||!Array.isArray(g.dependencies))||
    new Set(result.map(g=>g.name)).size!==result.length) throw Error('Проверьте группы в Polygon.')
  return result
}

async function checkOrder(p:Project,ids:string[],nodes:Awaited<ReturnType<typeof loadTestSet>>['tests'],previous:Test[]){
  for(const [i,t] of previous.entries()){
    const el=nodes[i]
    const mismatch=()=>Error('Вход или порядок тестов расходится с Polygon с № '+(i+1)+'. Добавление остановлено.')
    if(!t.manual){
      if(!t.scriptLine||el?.getAttribute('method')!=='generated'||el.getAttribute('cmd')!==t.scriptLine) throw mismatch()
      continue
    }
    if(!t.inputBase64||el?.getAttribute('method')==='generated') throw mismatch()
    const file=join(p.root,'tests',ids[i])
    if((await fs.stat(file)).size>t.inputBase64.length) throw mismatch()
    const input=await fs.readFile(file)
    if(input.toString('base64')===t.inputBase64) continue
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(input)
    if(Buffer.from(text.replace(/\r?\n/g,'\r\n')).toString('base64')!==t.inputBase64) throw mismatch()
  }
}

async function localTest(p:Project,index:number,previous:Test[]){
  const {set,tests,ids,width,revision,groups,nodes}=await loadTestSet(p)
  if(set.getAttribute('name')!=='tests'||ids.some((id,i)=>Number(id)!==i+1||
    (width!==undefined&&id!==String(i+1).padStart(width,'0'))))
    throw Error('Проверьте набор tests, шаблон имён и нумерацию входов с 1.')
  const file=ids[index-1]
  if(!file) throw Error('Нет нового входа № '+index+'. Изменение и удаление существующих тестов пока недоступны.')
  const counts=Array.from(set.children).filter(el=>el.tagName==='test-count')
  if(counts.length>1||(counts.length&&counts[0].textContent?.trim()!==String(tests.length)))
    throw Error('Проверьте test-count и список тестов в judging.xml.')
  if(tests.length&&tests.length!==ids.length)
    throw Error('Сначала согласуйте список test в judging.xml с файлами входов.')
  await checkOrder(p,ids,tests,previous)
  const test=tests[index-1]
  if(test&&(test.getAttribute('method')!=='manual'||test.hasAttribute('cmd')||
    (test.hasAttribute('sample')&&test.getAttribute('sample')!=='false')))
    throw Error('Можно добавить только закрытый ручной тест без команды генерации.')
  const group=test?.getAttribute('group')||undefined
  const path=join(p.root,'tests',file)
  const handle=await fs.open(path,'r')
  let bytes:Buffer
  try {
    const stat=await handle.stat()
    if(!stat.isFile()||stat.size>1024**2) throw Error('Для Push нужен обычный вход до 1 МиБ.')
    bytes=await handle.readFile()
    if(bytes.length!==stat.size) throw Error('Вход изменился при чтении.')
  } finally {await handle.close()}
  let input:string
  try {input=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch {throw Error('Для Push нужен текстовый вход в UTF-8.')}
  if(!input||input.includes('\0')) throw Error('Для Push нужен непустой текстовый вход без нулевых байтов.')
  const node=nodes.find(el=>el.getAttribute('name')===group)
  const settings=group&&node?{
    name:group,dependencies:groups.get(group)!.dependencies,
    feedbackPolicy:(node.getAttribute('feedback-policy')||'complete').toUpperCase(),
    pointsPolicy:(node.getAttribute('points-policy')||'each-test').replace('-','_').toUpperCase()
  }:undefined
  return {file,revision,input,group,settings}
}

export async function reviewTest(api:Api,p:Project,remote:Remote){
  if(p.readonly) throw Error('Папка доступна только для чтения.')
  await checkOwner(api,remote)
  const tests=await list(api,remote)
  const index=tests.length+1
  const local=await localTest(p,index,tests)
  const groups=local.group?await groupList(api,remote):[]
  const create=local.settings&&!groups.some(g=>g.name===local.group)?local.settings:undefined
  if(create){
    if(!['COMPLETE_GROUP','EACH_TEST'].includes(create.pointsPolicy)||
      !['NONE','POINTS','ICPC','COMPLETE'].includes(create.feedbackPolicy)||
      create.dependencies.some(name=>name.includes(',')||!groups.some(g=>g.name===name)))
      throw Error('Проверьте параметры новой группы и наличие её зависимостей в Polygon.')
  }
  return {...local,tests,groups,index,create}
}

type Plan=Awaited<ReturnType<typeof reviewTest>>

async function verify(api:Api,remote:Remote,plan:Plan){
  await checkOwner(api,remote,true)
  const tests=await list(api,remote)
  const test=tests[plan.index-1]
  // Polygon can normalize LF in a manual input to CRLF. Keep all other bytes significant.
  const normalized=test?.inputBase64!==Buffer.from(plan.input).toString('base64')
  if(tests.length!==plan.index||!isDeepStrictEqual(tests.slice(0,-1),plan.tests)||
     test.manual!==true||test.useInStatements!==false||
     (test.group||undefined)!==plan.group||
     (normalized&&test.inputBase64!==Buffer.from(plan.input.replace(/\r?\n/g,'\r\n')).toString('base64')))
    throw Error('Вход или группа не совпали.')
  if(!plan.group) return {normalized,group:undefined}
  const groups=await groupList(api,remote)
  const group=groups.find(g=>g.name===plan.group)
  if(!group||groups.length!==plan.groups.length+(plan.create?1:0)||
     plan.groups.some(old=>!isDeepStrictEqual(old,groups.find(g=>g.name===old.name))))
    throw Error('Состав групп изменился.')
  return {normalized,group}
}

function matches(group:Group,expected:Group){
  return group.feedbackPolicy===expected.feedbackPolicy&&group.pointsPolicy===expected.pointsPolicy&&
    isDeepStrictEqual([...group.dependencies].sort(),[...expected.dependencies].sort())
}

export async function pushTest(api:Api,p:Project,remote:Remote,plan:Plan,confirmGroup:(before:Group,after:Group)=>boolean){
  const current=await reviewTest(api,p,remote)
  if(!isDeepStrictEqual(plan,current)) throw Error('Тест или группа изменились. Сравните заново.')
  const {index,input,group,create}=plan
  const target=params(remote)
  let result:Awaited<ReturnType<typeof verify>>
  try {
    await api.call('problem.saveTest',{...target,testIndex:String(index),testInput:input,
      checkExisting:'true',...(group?{testGroup:group}:{})})
    result=await verify(api,remote,plan)
  } catch {
    throw Error('Не удалось подтвердить добавление теста. Проверьте черновик Polygon и сравните заново. Запись не повторялась.')
  }
  const {group:saved,normalized}=result
  if(!create||!saved||matches(saved,create)) return {normalized}
  const partial='Тест № '+index+' уже добавлен в черновик. '
  if(saved.dependencies.length||!confirmGroup(saved,create))
    throw Error(partial+'Настройки группы не отправлены. Проверьте их на сайте.')
  try {
    const fresh=await verify(api,remote,plan)
    if(!isDeepStrictEqual(result,fresh)||!isDeepStrictEqual(await localTest(p,index,plan.tests),{
      file:plan.file,revision:plan.revision,input,group,settings:plan.settings
    })) throw Error('Группа изменилась.')
    await api.call('problem.saveTestGroup',{...target,group:create.name,pointsPolicy:create.pointsPolicy,
      feedbackPolicy:create.feedbackPolicy,...(create.dependencies.length?{dependencies:create.dependencies.join(',')}:{})})
    const verified=await verify(api,remote,plan)
    if(!verified.group||verified.normalized!==normalized||!matches(verified.group,create)) throw Error('Параметры группы не совпали.')
    return {normalized}
  } catch {
    throw Error(partial+'Не удалось подтвердить настройки новой группы. Проверьте их на сайте. Запись не повторялась.')
  }
}
