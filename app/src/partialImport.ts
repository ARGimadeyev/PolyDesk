import fs = require('node:fs/promises')
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {allImages,fetchImages} from './imageSync'
import {sameRemote,type Polygon,type Remote} from './polygon'
import {openProject,saveProject,type Project} from './project'
import {sameDisk} from './projectStatus'
import {saveResources,type Resources} from './resources'
import {entries,fillTests,type TestPlan} from './testFiles'
import {packageSnapshot} from './testAudit'
import {importWorkingSet} from './testPull'
import type {Storage} from './versions'
import type {Parts} from './importProgress'
import type {Problem} from './model'

type Existing={project:Project;parts?:Parts}
type Create=(data:Problem,tests:TestPlan|undefined,resources:Resources,bind:(root:string)=>Promise<void>)=>Promise<Project>

async function statementFiles(api:Polygon,remote:Remote){
  api.progress?.step('Переводы и изображения')
  if(remote.book){
    const packages=await api.statementPackages()
    if(packages.length) remote.book.packages=packages
  }
  return fetchImages(api,allImages(remote.data,remote.book))
}

async function checkLocal(p:Project,add:Parts){
  if(p.readonly||!sameDisk(p,await openProject(p.root))) throw Error('Папка изменилась. Сначала сравните с диском.')
  if(add.statement&&(p.data.book||p.data.printSections||[...p.original].some(([name,text])=>name!=='problem.json'&&text!=='')))
    throw Error('В условии есть локальные данные. Сохраните их отдельно перед доимпортом.')
  if(add.tests){
    if(p.data.examples.length) throw Error('В задаче есть локальные примеры. Доимпорт не заменяет их.')
    if((await entries(p.root)).some(name=>name!=='README.md')) throw Error('В tests есть локальные данные. Доимпорт не заменяет их.')
  }
}

// Never refresh a previously imported baseline from a request for the other part.
export async function partialImport(api:Polygon,store:Storage,identity:string,add:Parts,create:Create,existing?:Existing){
  const p=existing?.project
  // A legacy binding with no test snapshot or files predates explicit selection.
  const prior=existing&&(existing.parts??{statement:true,tests:false})
  const binding=p?await store.binding(p.root,identity):undefined
  const base=binding?.base
  if(p){
    if(!base) throw Error(binding?.reason||'Проверьте привязку к Polygon.')
    await checkLocal(p,add)
  }
  const read=()=>add.statement?api.read(true):api.metadata()
  api.progress?.step('Проверка задачи и лимитов')
  const remote=await read()
  if(remote.access!=='OWNER'||!remote.owner||remote.working!==remote.revision||!Number.isSafeInteger(remote.revision)||remote.revision<0)
    throw Error('Проверьте владельца и ревизию рабочей копии Polygon.')
  const testBase=p&&prior?.tests?await store.testBase(p.root):undefined
  const revision=prior?.tests?testBase?.revision:base?.revision
  if((prior?.statement||prior?.tests)&&revision!==remote.revision)
    throw Error('Разные ревизии: в папке '+(revision==null?'неизвестна':'r'+revision)+', в Polygon r'+remote.revision+
      '. Сначала сравните '+(prior.tests?'тесты':'условие')+' с Polygon и выполните Pull.')
  const temp=await fs.mkdtemp(join(tmpdir(),'polydesk-import-'))
  try {
    const resources=add.statement?await statementFiles(api,remote):new Map()
    const working=add.tests?await importWorkingSet(api,remote,temp):undefined
    api.progress?.step('Повторная сверка')
    await working?.recheck()
    if(!sameRemote(remote,await read())) throw Error('Во время загрузки задача изменилась. Повторите импорт.')
    const parts={statement:add.statement||!!prior?.statement,tests:add.tests||!!prior?.tests}
    const snapshot=working&&packageSnapshot(working.tests,remote.revision)
    const data={...remote.data,book:remote.book,printSections:remote.printSections,examples:working?.examples??[]}
    const common=prior?.statement&&base?base:remote
    const bind=async(root:string)=>{
      if(snapshot) await store.bindTests(root,identity,snapshot)
      try {await store.bind(root,identity,common.data,remote.revision,common.book,parts)}
      catch(error){
        // A legacy binding would otherwise expose a snapshot for rolled-back files.
        if(snapshot) await store.bindTests(root,identity,null)
        throw error
      }
    }
    let project:Project
    if(!p){
      api.progress?.installing()
      project=await create(data,working?.tests,resources,bind)
    } else {
      await checkLocal(p,add)
      if(!equal(binding,await store.binding(p.root,identity))||!equal(existing?.parts,await store.parts(p.root))||
        prior?.tests&&!equal(testBase,await store.testBase(p.root))) throw Error('Привязка изменилась. Сравните с Polygon заново.')
      api.progress?.installing()
      const undo=await saveResources(p.root,resources)
      const finish=async()=>{
        if(!sameDisk(p,await openProject(p.root))) throw Error('Папка изменилась. Сначала сравните с диском.')
        const draft={...p.data,...(add.statement?data:{}),
          title:add.statement&&p.data.title===base?.data.title?data.title:p.data.title,
          timeLimitMs:p.data.timeLimitMs,memoryLimitMb:p.data.memoryLimitMb,
          examples:working?.examples??p.data.examples}
        // Retain interaction logs and future sample fields alongside the text.
        const exampleExtras=working?.examples.map(({input,output,...extra})=>JSON.stringify(extra))
        return saveProject(p,{...draft,exampleExtras},()=>bind(p.root))
      }
      try {
        project=working?(await fillTests(p.root,working.tests,finish))!:await finish()
      } catch(error){await undo?.();throw error}
    }
    const message=[add.statement?'Условие загружено.':'',working?'Импортировано тестов: '+working.count+'.':'',
      working&&!working.hasAnswers?'Без ответов — нет основного решения.':'',
      !add.statement&&!working?'Загружены название и лимиты.':''].filter(Boolean).join(' ')
    return {project,message}
  } finally {await fs.rm(temp,{recursive:true,force:true})}
}
