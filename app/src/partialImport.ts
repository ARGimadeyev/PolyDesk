import fs = require('node:fs/promises')
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {allImages,fetchImages} from './imageSync'
import {polygonFailures,verifyImport,type Polygon,type Remote} from './polygon'
import {openProject,saveProject,type Project} from './project'
import {sameDisk} from './projectStatus'
import {saveResources,type Resources} from './resources'
import {entries,fillTests,type TestPlan} from './testFiles'
import {packageSnapshot} from './testAudit'
import {currentPackage} from './packages'
import {readPackageMaterials} from './archive'
import {installMaterials,type ChooseName} from './materials'
import {generation,importWorkingPrograms} from './programImport'
import {importWorkingSet} from './testPull'
import type {Storage} from './versions'
import type {Parts} from './importProgress'
import type {Problem} from './model'

type Existing={project:Project;parts?:Parts}
type Create=(data:Problem,tests:TestPlan|undefined,resources:Resources,bind:(root:string)=>Promise<void>)=>Promise<Project>

async function statementFiles(api:Polygon,remote:Remote,templates?:string[]){
  api.progress?.step('Переводы и изображения')
  if(remote.book){
    const packages=templates??await api.statementPackages()
    if(packages.length) remote.book.packages=packages
  }
  return fetchImages(api,allImages(remote.data,remote.book))
}

async function checkLocal(p:Project,add:Parts){
  if(p.readonly||!sameDisk(p,await openProject(p.root))) throw Error('Папка изменилась. Сначала сравните с диском.')
  if(add.statement&&(p.data.book||p.data.printSections||[...p.original].some(([name,text])=>name!=='problem.json'&&text!=='')))
    throw Error('В условии есть локальные данные. Сохраните их отдельно перед доимпортом.')
  if(add.programs&&(await fs.readdir(p.root)).some(name=>name.toLowerCase()==='polygon'))
    throw Error('В папке polygon уже есть локальные материалы. Доимпорт не заменяет их.')
  if(add.tests){
    if(p.data.examples.length) throw Error('В задаче есть локальные примеры. Доимпорт не заменяет их.')
    if((await entries(p.root)).some(name=>name!=='README.md')) throw Error('В tests есть локальные данные. Доимпорт не заменяет их.')
  }
}

// Never refresh a previously imported baseline from a request for the other part.
export async function partialImport(api:Polygon,store:Storage,identity:string,add:Parts,create:Create,existing?:Existing,chooseName?:ChooseName){
  const p=existing?.project
  // A legacy full binding may already have a test baseline even without explicit parts.
  const prior=existing&&(existing.parts??{statement:true,tests:!!await store.testBase(existing.project.root)})
  const binding=p?await store.binding(p.root,identity):undefined
  const base=binding?.base
  if(p){
    if(!base) throw Error(binding?.reason||'Проверьте привязку к Polygon.')
    await checkLocal(p,add)
  }
  const read=()=>add.statement?api.read(true,true):api.metadata()
  api.progress?.step('Проверка задачи и лимитов')
  const remote=await read()
  if(remote.access!=='OWNER'||!remote.owner||remote.working!==remote.revision||!Number.isSafeInteger(remote.revision)||remote.revision<0)
    throw Error('Проверьте владельца и ревизию рабочей копии Polygon.')
  const testBase=p&&prior?.tests?await store.testBase(p.root):undefined
  const revision=prior?.tests?testBase?.revision:base?.revision
  if(prior?.programs&&!prior.tests&&!prior.statement&&revision!==remote.revision)
    throw Error('Разные ревизии программ и задачи. Сохраните локальные файлы и импортируйте новую ревизию отдельно.')
  if(add.programs&&prior?.statement&&base?.revision!==remote.revision)
    throw Error('Разные ревизии условия и программ. Сначала сравните с Polygon.')
  if((prior?.statement||prior?.tests)&&revision!==remote.revision)
    throw Error('Разные ревизии: в папке '+(revision==null?'неизвестна':'r'+revision)+', в Polygon r'+remote.revision+
      '. Сначала сравните '+(prior.tests?'тесты':'условие')+' с Polygon и выполните Pull.')
  let current:Awaited<ReturnType<typeof currentPackage>>
  const temp=await fs.mkdtemp(join(tmpdir(),'polydesk-import-'))
  try {
    const working=add.tests?await importWorkingSet(api,remote,temp):undefined
    const cache=working?working.cache:add.programs?await api.cache(remote):undefined
    current=add.programs?(working?working.archive:await currentPackage(api,remote,temp,cache)):undefined
    const programs=add.programs&&!current?await importWorkingPrograms(api,remote,temp,cache,chooseName,working?.first):undefined
    const archive=current?await readPackageMaterials(current.file,remote.revision,chooseName):undefined
    const materials=programs?.materials??archive?.materials
    if(archive&&!working) archive.materials.index.workingCopy=await generation(api,remote.id)
    const plan:TestPlan|undefined=working?.tests??(materials?{path:temp,files:new Map()}:undefined)
    if(plan&&materials) plan.materials=materials
    const resources=add.statement?await statementFiles(api,remote,programs?.packages??archive?.packages):new Map()
    api.progress?.step('Повторная сверка')
    const checked=await working?.recheck?.()
    await programs?.recheck(checked)
    await verifyImport(api,remote,read,cache)
    const parts={statement:add.statement||!!prior?.statement,tests:add.tests||!!prior?.tests,
      ...(add.programs!==undefined||prior?.programs!==undefined?{programs:!!(add.programs||prior?.programs)}:{})}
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
      project=await create(data,plan,resources,bind)
    } else {
      await checkLocal(p,add)
      if(!equal(binding,await store.binding(p.root,identity))||!equal(existing?.parts,await store.parts(p.root))||
        prior?.tests&&!equal(testBase,await store.testBase(p.root))) throw Error('Привязка изменилась. Сравните с Polygon заново.')
      api.progress?.installing()
      const undo=await saveResources(p.root,resources)
      const finish=async()=>{
        if(!sameDisk(p,await openProject(p.root))) throw Error('Папка изменилась. Сначала сравните с диском.')
        if(!working&&!add.statement){
          await bind(p.root)
          return p
        }
        const draft={...p.data,...(add.statement?data:{}),
          title:add.statement&&p.data.title===base?.data.title?data.title:p.data.title,
          timeLimitMs:p.data.timeLimitMs,memoryLimitMb:p.data.memoryLimitMb,
          examples:working?.examples??p.data.examples}
        // Retain interaction logs and future sample fields alongside the text.
        const exampleExtras=working?.examples.map(({input,output,...extra})=>JSON.stringify(extra))
        return saveProject(p,{...draft,exampleExtras},()=>bind(p.root))
      }
      try {
        const rollback=await installMaterials(p.root,plan)
        try {project=working?(await fillTests(p.root,working.tests,finish))!:await finish()}
        catch(error){await rollback?.();throw error}
      } catch(error){await undo?.();throw error}
    }
    const message=[add.statement?'Условие загружено.':'',working?'Импортировано тестов: '+working.count+'.':'',
      working&&!working.hasAnswers?'Без ответов — нет основного решения.':'',
      programs?.message??(current?'Из ZIP получено файлов: '+(materials?.entries.size??0)+'.':''),
      !add.statement&&!working&&!add.programs?'Загружены название и лимиты.':''].filter(Boolean).join(' ')
    return {project,message}
  } catch(error){
    api.progress?.check()
    if(!polygonFailures(error).length) await current?.invalidate()
    throw error
  } finally {await fs.rm(temp,{recursive:true,force:true})}
}
