type Theme='system'|'light'|'dark'
type LocalStatus=Awaited<ReturnType<import('./workspace').Workspace['status']>>
let accessMode:'complete'|'settings'|'import'|'compare'|'receive'|'send'='settings'
let serverMessage=''
let localInfo:LocalStatus
let previousTests:string|undefined
let externalTests=false,externalStatement=false,statusEpoch=0
let reading=false,readAgain=false,focusPending=false

function resetStatus(){
  statusEpoch++
  readAgain=focusPending=false
  localInfo=previousTests=undefined
  externalTests=externalStatement=false
  serverMessage=''
  byId('localStatus').hidden=true
  byId('boundId').textContent=''
}
function navigationState(){
  const unavailable=pending||testsDirty||!linked()
  for(const id of ['compareServer','receive','send']) field(id).disabled=unavailable||primary()!=='russian'
  const parts=localInfo?.parts
  const incomplete=!!parts&&(!parts.statement||!parts.tests)
  byId('completeImport').hidden=!incomplete&&!localInfo?.programsMissing
  const filesMissing=!byId('filePage').hidden&&!!localInfo?.programsMissing
  const missing=filesMissing||incomplete&&(!byId('testPage').hidden&&!parts.tests||
    !byId('statementPage').hidden&&!(byId('samples').hidden?parts.statement:parts.tests))
  byId('missingPart').hidden=!missing
  if(missing) byId('missingPart').querySelector('span')!.textContent=filesMissing?'Программы и материалы не импортированы':
    !byId('testPage').hidden||!byId('samples').hidden?'Тесты и примеры не импортированы':'Условие не импортировано'
  field('completeImport').disabled=field('fillPart').disabled=unavailable
  field('stash').disabled=field('disk').disabled=unavailable
  field('toTests').disabled=!linked()||pending
  field('save').classList.toggle('primary',!field('save').disabled)
  byId('serverStatus').textContent=!linked()?'Сначала сохраните задачу':serverMessage||'Сервер не проверен'
  for(const [id,dirty,local] of [
    ['files',false,false],
    ['statement',changed,localInfo?.diskChanged||localInfo?.statement||externalStatement],
    ['tests',testsDirty||examplesEdited(),externalTests||!!localInfo?.tests?.count||!!localInfo?.testError]
  ] as const){
    const el=byId(id)
    el.classList.toggle('modified',Boolean(dirty||local))
    el.title=dirty?'Не сохранено на диске':local?'Локальные изменения':''
    el.setAttribute('aria-description',el.title)
    el.setAttribute('aria-current',el.classList.contains('selected')?'page':'false')
  }
}
function reportLocal(message:string,action:string,inspect:()=>void){
  const banner=byId('localStatus')
  banner.hidden=!message
  banner.querySelector('span')!.textContent=message
  byId('inspectLocal').textContent=action
  byId('inspectLocal').onclick=inspect
}
function showLocal(info:NonNullable<LocalStatus>){
  const staleSheet=testsDirty&&testSheet?.revision!==info.tests?.revision
  if(staleSheet){
    reportLocal('Файлы тестов изменились. В редакторе остались несохранённые настройки. Проверьте их перед обновлением.',
      'К тестам',openTestPage)
  } else if(info.diskChanged){
    if(testsDirty) reportLocal('Папка изменилась. Проверьте несохранённые настройки тестов перед сверкой.','К тестам',openTestPage)
    else reportLocal('Папка изменилась. Сверьте правки перед сохранением.','Сравнить с диском',()=>run('disk'))
  } else if(info.testError){
    reportLocal('Проверка тестов: '+info.testError,'Открыть тесты',()=>run('tests'))
  } else {
    const items=[]
    if(info.statement||externalStatement) items.push('условие')
    if(info.tests?.count) items.push('тесты и группы ('+info.tests.count+')')
    else if(externalTests) items.push('тесты')
    const message=items.length?'Локальные изменения — '+items.join(', '):''
    if(testsDirty) reportLocal(message,'К тестам',openTestPage)
    else if(info.id&&primary()==='russian') reportLocal(message,'Сравнить с Polygon',()=>byId('compareServer').click())
    else if(externalTests) reportLocal(message,'Открыть тесты',()=>run('tests'))
    else reportLocal(message,'Скрыть',()=>{externalStatement=false;byId('localStatus').hidden=true;navigationState()})
  }
  navigationState()
}

function canCheck(){
  return linked()&&!pending&&!autoSaving&&!panel.open&&!saveError.open&&!document.querySelector('.compact[open]')
}
// Coalesce focus events. A command invalidates an in-flight reply, even for the same folder.
async function checkLocal(onFocus=false){
  if(onFocus){
    focusPending=true
    // An earlier scan may already have read the file that the IDE just saved.
    if(reading) statusEpoch++
  }
  if(!canCheck()) return
  if(reading){readAgain=true;return}
  reading=true
  const epoch=++statusEpoch
  const current=()=>epoch===statusEpoch&&canCheck()
  try {
    const info=await window.desk.status()
    if(!current()||!info) return
    if('error' in info) throw Error(info.error)
    const refresh=focusPending
    focusPending=false
    localInfo=info
    byId('boundId').textContent=info.id?'№ '+info.id:''
    const revision=info.tests?.revision
    const newSet=previousTests!==undefined&&previousTests!==revision
    previousTests=revision
    if(newSet||info.diskChanged) serverMessage=''
    if(info.id) externalStatement=false
    if(info.tests?.bound) externalTests=false
    else if(newSet&&refresh) externalTests=true
    if(info.diskChanged&&!changed&&!testsDirty&&refresh){
      externalStatement=!info.id
      await run('refresh')
      return
    }
    if(refresh&&!testsDirty&&!byId('testPage').hidden&&testSheet?.revision!==revision){
      await run('tests','refresh')
      return
    }
    showLocal(info)
    if(refresh&&!byId('filePage').hidden) await refreshFiles()
  } catch(e){
    if(current()){
      focusPending=false
      localInfo=undefined
      reportLocal(e instanceof Error?e.message:'Ошибка чтения папки.','Проверить снова',()=>checkLocal(true))
      navigationState()
    }
  } finally {
    reading=false
    if(readAgain){readAgain=false;void checkLocal()}
  }
}

async function changeTheme(value?:string){
  const radios=document.querySelectorAll<HTMLInputElement>('[name=theme]')
  const focused=Array.from(radios).find(r=>r===document.activeElement)
  radios.forEach(r=>r.disabled=true)
  try {
    const selected=await window.desk.theme(value)
    radios.forEach(r=>r.checked=r.value===selected)
    byId('themeName').textContent={system:'Как в системе',light:'Светлая',dark:'Тёмная'}[selected]
  } catch {
    notice('Не удалось применить тему. Проверьте доступ к профилю.')
  } finally {
    radios.forEach(r=>r.disabled=false)
    if(document.activeElement===document.body) focused?.focus()
  }
}
function setupNavigation(){
  void changeTheme()
  for(const r of document.querySelectorAll<HTMLInputElement>('[name=theme]'))
    r.onchange=()=>void changeTheme(r.value)
  byId('toEditor').onclick=()=>panel.close()
  byId('toStatement').onclick=()=>showExamples(false)
  byId('toTests').onclick=()=>run('tests')
  byId('completeImport').onclick=byId('fillPart').onclick=()=>{
    if(changed){notice('Перед доимпортом сохраните локальные изменения.');return}
    accessMode='complete'
    void run('cloud')
  }
  byId('transfer').onclick=()=>{accessMode='import';void run('cloud')}
  byId('cloud').onclick=()=>{accessMode='settings';void run('cloud')}
  byId('compareServer').onclick=()=>{accessMode='compare';void run('cloud')}
  for(const id of ['receive','send'] as const) byId(id).onclick=()=>{accessMode=id;void run('transfer')}
  document.addEventListener('click',e=>{
    if(e.target instanceof Element) e.target.closest<HTMLElement>('.menu button')?.closest<HTMLElement>('.menu')?.hidePopover()
  },true)
  window.addEventListener('focus',()=>void checkLocal(true))
  for(const dialog of document.querySelectorAll('dialog.compact,#saveError'))
    dialog.addEventListener('close',()=>{if(focusPending) void checkLocal()})
}
