type EditorFields=import('./model').Fields
type EditorProblem=import('./model').Problem
type RequestData=import('./workspace').Request
type Reply=NonNullable<Awaited<ReturnType<import('./workspace').Workspace['handle']>>>
type Section='legend'|'input'|'output'|'notes'|'tutorial'|'interaction'|'scoring'
type PreviewData=Extract<Reply,{kind:'preview'}>
interface Window {
  desk:{
    run(action:string,request:RequestData):Promise<Reply|{kind:'error';error:string}|undefined>
    preview(data:EditorProblem):Promise<string|undefined>
    cancelImport():void
    onImportProgress(listener:(value:import('./importProgress').Progress)=>void):void
    onArchiveName(choose:import('./materials').ChooseName):void
    status():Promise<LocalStatus|{error:string}>
    theme(value?:string):Promise<Theme>
    dirty(value:string):void
  }
}
const byId=(id:string)=>document.getElementById(id)!
const field=(id:string)=>byId(id) as HTMLInputElement
const titleField=field('title'),timeField=field('time'),memoryField=field('memory')
const textArea=byId('text') as HTMLTextAreaElement
const panel=byId('panel') as HTMLDialogElement
const saveError=byId('saveError') as HTMLDialogElement
const saveErrorOk=byId('saveErrorOk') as HTMLButtonElement
saveErrorOk.onclick=()=>saveError.close()
function showSaveError(reason:string) {
  byId('saveErrorReason').textContent=reason
  if(!saveError.open) saveError.showModal()
  saveErrorOk.focus()
}
const details=byId('details')
const message=byId('alert')
const statusText=byId('status')
const empty:EditorProblem={title:'',timeLimitMs:1000,memoryLimitMb:256,legend:'',input:'',output:'',notes:'',examples:[]}
const sections=['legend','input','output','notes'] as const
const labels={legend:'Условие',input:'Входные данные',output:'Выходные данные',notes:'Примечание',
  scoring:'Система оценки',tutorial:'Разбор',interaction:'Взаимодействие',title:'Название',timeLimitMs:'Время, мс',memoryLimitMb:'Память, МБ'}
let base=empty, texts={...empty}
let active:Section='legend'
let folderName='', bundled=false, readOnly=false, changed=false, pending=false
let autoTimer:number|undefined
let autoSaving:Promise<void>|undefined
let autoFailed=false
let drafted=false
let previousState=''

function draft() {
  return {book:texts.book,title:lang===primary()?titleField.value:texts.title,timeLimitMs:timeField.valueAsNumber,memoryLimitMb:memoryField.valueAsNumber,
    legend:texts.legend,input:texts.input,output:texts.output,notes:texts.notes,
    examples:exampleRows.map(({input,output})=>({input,output})),exampleSources:exampleRows.map(row=>row.source),
    exampleExtras:exampleRows.some(row=>row.extra!==undefined)?exampleRows.map(row=>row.extra??null):undefined}
}
function linked() {return !!folderName && !bundled && !readOnly}
function update() {
  const d=draft()
  const edited=JSON.stringify(d.book)!==JSON.stringify(base.book)||d.title!==base.title || sections.some(k=>d[k]!==base[k]) ||
    d.timeLimitMs!==base.timeLimitMs || d.memoryLimitMb!==base.memoryLimitMb || examplesEdited()
  const state=testsDirty?'edited':!edited?'clean':drafted?'draft':'edited'
  if(state!==previousState) {window.desk.dirty(state);previousState=state}
  changed=edited
  statusText.className=testsDirty||changed?'edited':folderName?'saved':''
  statusText.textContent=testsDirty?'Тесты не сохранены':readOnly?'Только чтение':autoSaving?'Сохранение…':drafted?'Черновик сохранён':changed?'Есть изменения':
    bundled?'Образец':folderName?'Сохранено на диске':'Черновик'
  field('save').disabled=readOnly||pending||(!testsDirty&&!changed&&!bundled)
  field('copy').disabled=testsDirty||readOnly||pending||(!folderName&&!changed)
  for(const id of ['history','disk','polygon','tests']) field(id).disabled=pending||!linked()
  field('files').disabled=pending||testsDirty||!linked()
  field('export').disabled=testsDirty||pending||!linked()||changed
  field('polygon').disabled=pending||!linked()||primary()!=='russian'
  if(testsDirty) for(const id of ['tasks','cloud','new','sample','drafts','history','disk','polygon']) field(id).disabled=true
  else if(!pending) for(const id of ['tasks','cloud','new','sample','drafts']) field(id).disabled=false
  navigationState()
  importOptions()
  byId('length').textContent='Символов: '+textArea.value.length.toLocaleString('ru')
  document.title=(changed?'• ':'')+(d.title||'Новая задача')+' — PolyDesk'
}
function selectTab(key:Section) {
  active=key
  document.querySelectorAll('#editor nav button').forEach(el=>el.classList.toggle('selected',el.id===key))
  textArea.value=sectionText(key)
  byId(key).scrollIntoView?.({block:'nearest',inline:'nearest'})
  textArea.readOnly=readOnly
  textArea.placeholder='Введите текст раздела «'+labels[key]+'»…'
  textArea.setAttribute('aria-label',labels[key])
  byId('filename').textContent=key+'.tex'
  byId('readonly').hidden=!readOnly
  update()
}
function showExamples(show:boolean) {
  if(pending&&!byId('testPage').hidden&&testsDirty) return
  byId('filePage').hidden=true
  byId('files').classList.remove('selected')
  byId('testPage').hidden=true
  byId('statementPage').hidden=false
  byId('tests').classList.remove('selected')
  byId('samples').hidden=!show
  byId('editor').hidden=show
  byId('examples').classList.toggle('selected',show)
  byId('statement').classList.add('selected')
  navigationState()
}
function add<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text:string) {
  const element=document.createElement(tag)
  element.textContent=text
  parent.append(element)
  return element
}
function notice(text:string,info=false) {
  if(panel.open) {
    byId('problemError').textContent=text
    if(text) byId('problemError').scrollIntoView({block:'nearest'})
  }
  else {
    message.dataset.kind=info?'info':'error'
    message.querySelector('span')!.textContent=text
    message.hidden=!text
  }
}
function schedule(){
  clearTimeout(autoTimer)
  if(changed && !bundled && !readOnly && !drafted && !autoFailed && !pending && !panel.open && !autoSaving)
    autoTimer=window.setTimeout(()=>{autoSaving=autosave(); update()},1800)
}
async function autosave(){
  statusEpoch++
  try {
    // Rows can be added, changed or removed while the write is in flight.
    const rows=exampleRows.slice()
    const sent=draft()
    const reply=await window.desk.run('auto',{draft:sent})
    if(reply?.kind==='drafted') drafted=JSON.stringify(sent)===JSON.stringify(draft())
    if(reply?.kind==='error') throw Error(reply.error)
    if(reply?.kind==='state' && reply.data){
      base=reply.data
      externalStatement=false
      rows.forEach((row,i)=>{row.source=i;row.extra=undefined})
      notice(reply.warning)
    }
  } catch(e) {autoFailed=true;notice(String(e))}
  finally {
    autoSaving=undefined
    void checkLocal()
    update()
    schedule()
  }
}
function panelActions(title:string,buttons:string[]) {
  byId('heading').textContent=title
  for(const b of panel.querySelectorAll<HTMLButtonElement>('.actions button')) b.hidden=!buttons.includes(b.id)
  scrollArea.scrollTop=0
}
function showPanel(title:string,buttons:string[],auth=false) {
  clearTimeout(autoTimer)
  byId('problemError').textContent=''
  byId('catalogBar').hidden=true
  byId('auth').hidden=!auth
  details.hidden=false
  details.replaceChildren()
  impact.hidden=true
  impact.replaceChildren()
  panelActions(title,buttons)
  if(!panel.open) panel.showModal()
  else byId('dismiss').focus()
}
function importOptions(){
  if(byId('auth').hidden||byId('importHint').hidden) return
  const complete=accessMode==='complete'
  const statement=field('importStatement'),tests=field('importTests'),programs=field('importPrograms')
  field('problemId').readOnly=complete
  statement.disabled=pending||complete&&localInfo?.parts?.statement!==false
  tests.disabled=pending||complete&&localInfo?.parts?.tests!==false
  programs.disabled=pending||complete&&!localInfo?.programsMissing
  field('download').disabled=pending||complete&&!statement.checked&&!tests.checked&&!programs.checked
  byId('importDescription').textContent=(complete?'Уже загруженные части останутся без изменений. ':
    'ID, название и лимиты загружаются всегда. ')+(programs.checked||tests.checked?
    'Актуальный ZIP может остаться в кеше. В папку сохранятся выбранные части.':'Без скачивания ZIP.')
}
field('importStatement').onchange=field('importTests').onchange=field('importPrograms').onchange=importOptions
byId('cancelImport').onclick=()=>{
  field('cancelImport').disabled=true
  window.desk.cancelImport()
}
window.desk.onImportProgress(({stage,requests,elapsed,count,total,cancelable})=>{
  if(!pending) return
  field('cancelImport').hidden=!cancelable
  byId('importProgress').textContent=stage+(count===undefined?'':' · Тесты: '+count+' из '+total)+
    ' · API: '+requests+' · '+(elapsed/1000).toFixed(1)+' с'
})
byId('compareImport').onclick=()=>{accessMode='compare';void run('polygon')}

function showCredentials(edit:boolean){
  for(const row of document.querySelectorAll<HTMLElement>('#auth .credentials')) row.hidden=!edit
  field('key').value=field('secret').value=''
  byId('keyState').hidden=edit
  byId('changeKey').textContent=edit?'Отменить смену':'Сменить ключ'
}
byId('changeKey').onclick=()=>{
  const edit=byId('remember').hidden
  showCredentials(edit)
  if(edit) field('key').focus()
}

function cloud(access:Extract<Reply,{kind:'access'}>,keepSelection:boolean) {
  const settings=accessMode==='settings',complete=accessMode==='complete',importing=accessMode==='import'||complete
  field('problemId').readOnly=complete
  if(importing&&!keepSelection){
    field('importStatement').checked=!complete||localInfo?.parts?.statement===false
    field('importPrograms').checked=false
    field('importTests').checked=!complete||localInfo?.parts?.tests===false
    byId('download').textContent=complete?'Доимпортировать':'Импорт по ID'
  }
  showPanel(settings?'Polygon API':complete?'Доимпортировать из Polygon':importing?'Импорт из Polygon':comparisonTitle(),
    settings?[]:complete?['download']:importing?['package','download']:['polygon'],true)
  for(const row of document.querySelectorAll<HTMLElement>('#auth .target')) row.hidden=settings
  byId('importHint').hidden=!importing
  byId('syncHint').hidden=settings||importing
  byId('changeKey').hidden=!access.available
  showCredentials(!access.available)
  byId('forget').hidden=!access.available&&!access.stored
  if(access.message) add(details,'p',access.message)

  update()
}
function library(data:Extract<Reply,{kind:'tasks'}>){
  showPanel('Мои задачи',[])
  byId('catalogBar').hidden=false
  add(details,'h3','Папка задач')
  add(details,'p',data.folder??'Выберите общую папку. При сохранении и импорте каждая задача получит свою подпапку.')
  byId('chooseFolder').textContent=data.folder?'Сменить папку':'Выбрать папку'
  add(details,'small','Смена папки не переносит существующие файлы.')
  if(data.warning) add(details,'p',data.warning)
  if(data.folder) add(details,'h3','В этой папке · '+data.projects.length)
  if(!data.tasks.length&&!data.projects.length) add(details,'p','Сохраните, откройте или скачайте первую задачу.')
  for(const task of [...data.projects,...data.tasks]) {
    if(task===data.tasks[0]) add(details,'h3',data.folder?'Из других папок':'Недавние задачи')
    const button=add(details,'button',task.title+(task.id?' · #'+task.id:''))
    button.className='task'
    add(button,'small',task.root)
    button.onclick=()=>run('task',task.token)
  }
}
function drafts(data:Extract<Reply,{kind:'drafts'}>){
  showPanel('Черновики',[])
  function group(rows:typeof data.list,scoped:boolean) {
    add(details,'h3',scoped?'Текущая задача · '+folderName:'Без папки')
    if(!rows.length) add(details,'p','Здесь пока нет черновиков.')
    for(const row of rows) {
      const button=add(details,'button',new Date(row.time).toLocaleString('ru'))
      if(scoped) button.className='taskDraft'
      add(button,'span','Открыть →')
      button.onclick=()=>run(scoped?'taskDraft':'recover',row.id)
    }
  }
  if(data.attached) group(data.attached,true)
  group(data.list,false)
}
function preview(plan:PreviewData) {
  const {source,merge,diff}=plan
  showPanel(source==='history'?'Восстановление версии':'Сравнение с диском',['accept'])
  byId('accept').textContent=source==='history'?'Восстановить версию':'Применить локально'
  const other=source==='history'?'версия из истории':'диск'
  for(const item of plan.additional){
    const article=add(details,'article','')
    add(article,'b',item.label)
    renderLines(article,item.lines)
  }
  add(details,'p',merge.conflicts.length?'Исправьте зелёные строки и общий текст прямо здесь. Красным показан исходный вариант.':
    diff.length||plan.additional.length?'Красным показан текст в редакторе, зелёным — '+other+'.':'Различий нет.')
  for(const {key,lines} of diff) {
    const article=add(details,'article','')
    add(article,'b',labels[key])
    if(!merge.conflicts.includes(key)) renderLines(article,lines)
    if(merge.conflicts.includes(key)){
      choice(article,key,other,merge.local[key],merge.other[key],merge.fragments[key])
    } else if(merge.result[key]===merge.local[key]) add(article,'small','Сохраняется местная правка')
    else if(merge.result[key]===merge.other[key]) add(article,'small','Будет применено · '+other)
    else {add(article,'small','Объединённый текст');add(article,'pre',String(merge.result[key]))}
  }
}
function request(action:string,version?:string):RequestData {
  const choices:RequestData['choices']={}
  if(action==='pullTests'||action==='accept'||action==='reviewPull'||action==='reviewPush'){
    for(const row of details.querySelectorAll<HTMLElement>('.resolution')){
      const {key,choice}=row.dataset
      if(!key||!choice) throw Error('Выберите вариант для каждого конфликта.')
      if(choice==='local'||choice==='other') choices[key]=choice
    }
    for(const select of details.querySelectorAll<HTMLSelectElement>('select[data-key]')){
      if(!select.value) throw Error('Выберите вариант для каждого конфликта.')
      if(select.value==='local'||select.value==='other') choices[select.dataset.key!]=select.value
    }
    for(const text of details.querySelectorAll<HTMLTextAreaElement>('textarea[data-manual]')){
      choices[text.dataset.manual!]={text:text.value}
    }
  }
  const auth=panel.open ? {id:field('problemId').value.trim(),key:field('key').value.trim(),
    secret:field('secret').value.trim(),pin:field('pin').value}:undefined
  const selected=action==='reviewPush'?Array.from(details.querySelectorAll<HTMLInputElement>('#mine input:checked'),
    el=>el.value as keyof EditorFields):undefined
  const translated=action==='reviewPush'?Array.from(details.querySelectorAll<HTMLInputElement>('#languageMine input:checked'),el=>el.value):undefined
  const parts=action==='download'?{statement:field('importStatement').checked,tests:field('importTests').checked,programs:field('importPrograms').checked}:undefined
  return {draft:draft(),version,choices,selected,translated,auth,parts}
}
async function run(action:string,version?:string,pages?:RequestData['pages']) {
  if(pending) return
  if(action==='save'&&testsDirty) action='saveTests'
  if(action==='tests'&&testsDirty&&version!=='reset'){openTestPage();return}
  if(testsDirty&&!['saveTests','tests','testPair','testFolder','texPackages','image','attach'].includes(action)){
    notice('Сначала сохраните изменения на вкладке «Тесты» или отмените их.')
    return
  }
  if(action==='save'&&field('save').disabled) return
  const writable=action==='save'||action==='copy'
  if(writable&&readOnly) return
  const unnamedDraft=writable&&!folderName&&!titleField.value.trim()
  if(writable&&!unnamedDraft&&!titleField.value.trim()) {
    showSaveError('Введите название задачи.')
    return
  }
  const previous=document.activeElement
  const input=previous instanceof HTMLInputElement||previous instanceof HTMLTextAreaElement?previous:null
  const from=input?.selectionStart,to=input?.selectionEnd
  pending=true
  statusEpoch++
  clearTimeout(autoTimer)
  notice('')
  const controls=document.querySelectorAll('input:enabled,button:enabled,textarea:enabled,select:enabled')
  controls.forEach(el=>el.setAttribute('disabled',''))
  let replaced=false
  let saveFailure=''
  try {
    await autoSaving
    const args=request(action,version)
    if(action==='updateTests') args.update=checkedUpdates()
    if(action==='compareTests'&&version==='mapped'){
      const ids=(name:string)=>byId(name).querySelector('textarea')!.value.trim().split(/\s+/).filter(Boolean)
      args.mapping={local:ids('localMapping'),server:ids('serverMapping')}
    }
    if(action==='planProgram') args.program=programInput()
    if(action==='applyProgram') args.confirmReplacement=replacingProgram
    if(action==='openProgram') args.programStamp=programStamp
    if(action==='files') byId('filePage').setAttribute('aria-busy','true')
    if(pages) args.pages=pages
    if(action==='restoreTests') args.restoreExamples=document.querySelector<HTMLInputElement>('#restoreExamples')?.checked
    if(action==='saveTests') args.sheet=testSheet
    if(action==='tests'&&version==='refresh') args.currentTest=testData?.id
    if(unnamedDraft) args.draft.title='Новая задача'
    if(action==='mapTests'||action==='compareTests'||action==='pullTests'||action==='updateTests'||action==='reviewTest'||action==='pushTest'||action==='transfer'||action==='polygon'||action==='download'||action==='push'||action==='pushCommit'||action==='commit'||action==='package') notice('Связь с Polygon…')
    if(['download','compareTests','mapTests'].includes(action)){
      byId('compareImport').hidden=true
      byId('importActivity').hidden=false
      byId('importProgress').textContent='Подключение…'
      field('cancelImport').hidden=field('cancelImport').disabled=false
      field('cancelImport').focus()
    }
    const reply=await window.desk.run(action,args)
    notice('')
    if(!reply){
      if(action==='open'||action==='zip') panel.close()
      return
    }
    if(reply.kind==='error') throw Error(reply.error)
    if(action==='polygon'||action==='download'||action==='package')
      field('key').value=field('secret').value=''
    if(reply.kind==='programPicked'){showProgramDialog(reply.file);return}
    if(reply.kind==='programPlan'){showProgramPlan(reply);return}
    if(reply.kind==='files'){showFilePage(reply,action);return}
    if(reply.kind==='access'){
      if(action==='cloud'||action==='transfer') field('problemId').value=version==='another'?'':reply.id??''
      if(action==='forget') field('pin').value=''
      cloud(reply,action==='remember'||action==='forget')
      return
    }
    if(reply.kind==='testMapping'){showTestMapping(reply);return}
    if(reply.kind==='setComparison'){
      serverMessage=reply.notice?'Частичная отправка':reply.conflicts.length?'Конфликт тестов':reply.theirs.length?'Изменения на сервере':'Тесты проверены'
      showSetComparison(reply);return
    }
    if(reply.kind==='testReview'){showTestReview(reply);return}
    if(reply.kind==='existing'||reply.kind==='committed'||reply.kind==='testSent'){
      if(reply.kind!=='existing') serverMessage='Проверено в Polygon'
      panel.close()
      notice(reply.message,action==='download')
      if('restoredExamples' in reply&&reply.restoredExamples){
        base={...base,examples:reply.restoredExamples}
        resetExamples(base)
      }
      if(action==='pullTests'&&!byId('testPage').hidden) queueMicrotask(()=>void run('tests','refresh'))
      return
    }
    if(reply.kind==='testHistory'||reply.kind==='testVersion'){showTestHistory(reply);return}
    if(reply.kind==='testAudit'){showTestAudit(reply);return}
    if(reply.kind==='testPair'){renderTestPair(reply.id,reply.pair);return}
    if(reply.kind==='tests'){
      if(reply.restoredExamples){
        base={...base,examples:reply.restoredExamples}
        resetExamples(base)
      }
      previousTests=reply.sheet?.revision
      if(action!=='tests'||version==='reset') externalTests=false
      showTestPage(reply,action==='saveTests',version==='refresh')
      if(action==='restoreTests') byId('sheetStatus').textContent='Набор восстановлен из истории.'
      return
    }
    if(reply.kind==='exported'){notice('Архив сохранён в '+reply.path);return}
    if(reply.kind==='archive'){
      add(details,'p','ZIP r'+reply.revision+' сохранён. Файлов тестов — '+reply.count+'.')
      byId('forget').hidden=byId('changeKey').hidden=false
      showCredentials(false)
      return
    }
    if(reply.kind==='tasks'){library(reply);return}
    if(reply.kind==='drafted') return
    if(reply.kind==='drafts'){if(action==='stash') drafted=changed;drafts(reply);return}
    if(reply.kind==='history'){
      showPanel('История изменений',[])
      add(details,'p','Последние 50 снимков условия, переводов, лимитов и примеров на этом устройстве. Для просмотра различий выберите дату.')
      if(!reply.list.length) add(details,'p','История появится после первого сохранения.')
      for(const row of reply.list) {
        const button=add(details,'button',new Date(row.time).toLocaleString('ru'))
        add(button,'span','Сравнить →')
        button.onclick=()=>run('version',row.id)
      }
      return
    }
    if(reply.kind==='comparison'){
      field('problemId').value=String(reply.remote.id)
      serverMessage=reply.conflicts.length||reply.translations?.conflicts.length?'Конфликт условия':
        reply.sync.pull?'Изменения на сервере':reply.sync.blocked?'Синхронизация недоступна':'Условие проверено'
      comparison(reply)
      return
    }
    if(reply.kind==='impact'){showImpact(reply);return}
    if(reply.kind==='preview'){preview(reply);return}
    if(reply.kind!=='state') return
    if(panel.open) panel.close()
    const refreshed=action==='refresh'
    const keepFiles=refreshed&&!byId('filePage').hidden
    const keepTests=refreshed&&!byId('testPage').hidden
    const keepExamples=refreshed&&!byId('samples').hidden
    if(!refreshed&&action!=='save') resetStatus()
    if(action==='save') externalStatement=false
    if(refreshed) serverMessage=''
    if(action==='push'||action==='pushCommit'||action==='accept'&&!impact.hidden) serverMessage='Условие проверено'
    replaced=!writable
    autoFailed=false
    readOnly=Boolean(reply.readonly)
    for(const el of [titleField,timeField,memoryField]) el.readOnly=readOnly
    base=reply.data??empty
    bundled=reply.example
    folderName=reply.folder??''
    byId('location').textContent=bundled?'Образец · Сумма чисел':folderName||'Новая задача'
    const visible='recovery' in reply?{...base,...reply.recovery}:base
    drafted='recovery' in reply
    titleField.value=visible.title
    timeField.value=String(visible.timeLimitMs??'')
    memoryField.value=String(visible.memoryLimitMb??'')
    texts=structuredClone(visible)
    if(!writable&&!refreshed) visibleNotes.clear()
    if(!keepTests&&!keepFiles&&(!writable||action==='copy'&&(!byId('testPage').hidden||!byId('filePage').hidden))){clearTestPage();showExamples(false)}
    if(writable) exampleRows.forEach((row,i)=>{row.source=i;row.extra=undefined})
    else resetExamples(visible)
    switchLanguage(writable||refreshed?lang:primary(),writable||refreshed?active:'legend')
    if(keepExamples) showExamples(true)
    if(keepFiles) queueMicrotask(()=>void refreshFiles())
    if(keepTests) queueMicrotask(()=>void run('tests','refresh'))
    notice(reply.warning,action==='download')
  } catch(e) {
    const reason=e instanceof Error?e.message:'Не удалось выполнить операцию.'
    if(['polygon','transfer','push','pushCommit','commit','compareTests','pullTests','updateTests','pushTest'].includes(action))
      serverMessage='Ошибка обмена с Polygon'
    if(action==='download'&&reason.includes('Разные ревизии')&&localInfo?.id===field('problemId').value.trim())
      byId('compareImport').hidden=false
    if(writable) {
      autoFailed=true
      saveFailure=reason
    } else if(action==='applyProgram'||action==='planProgram') programFailure(reason)
    else {
      if(action==='files'&&!byId('filePage').hidden) byId('programDetails').hidden=true
      notice(reason)
    }
  } finally {
    if(['download','compareTests','mapTests'].includes(action)) byId('importActivity').hidden=true
    pending=false
    controls.forEach(el=>el.removeAttribute('disabled'))
    if(!byId('reviewUpdates').hidden) updateSelectionCount()
    update()
    schedule()
    if((!replaced||action==='refresh')&&input&&input.isConnected) {
      input.focus()
      if(from!=null&&to!=null) input.setSelectionRange(from,to)
    }
    if(['download','compareTests','mapTests'].includes(action)&&panel.open&&previous instanceof HTMLButtonElement&&previous.isConnected)
      previous.focus()
    if(action==='files') byId('filePage').removeAttribute('aria-busy')
    if(action==='files'&&previous===byId('programList')) field('programList').focus()
    if(action==='addProgram'||action==='planProgram'||action==='applyProgram') focusProgram(action)
    if(replaced&&action==='new') titleField.focus()
    if(saveFailure) showSaveError(saveFailure)
    if(!saveFailure&&(focusPending||['refresh','save','copy','accept','open','task','download','zip','push','pushCommit','commit','pullTests','updateTests','saveTests','restoreTests','pushTest','tests'].includes(action))) void checkLocal()
  }
}

for(const id of ['tasks','transfer','chooseFolder','stash','package','remember','drafts','new','open','sample','save','copy','zip','tests','export','cloud','disk','history','forget','polygon','download','reviewPull','reviewPush','accept','push','pushCommit','commit'])
  byId(id).onclick=()=>run(id)
for(const id of sections) byId(id).onclick=()=>selectTab(id)
byId('preview').onclick=async()=>{
  const button=field('preview')
  button.disabled=true
  notice('Подготовка PDF…')
  try {notice(await window.desk.preview(previewData())??'')}
  catch {notice('Не удалось открыть PDF.')}
  finally {button.disabled=false}
}
setupNavigation()
byId('examples').onclick=()=>showExamples(true)
byId('statement').onclick=()=>showExamples(false)
byId('dismiss').onclick=()=>panel.close()
byId('returnToComparison').onclick=()=>run('polygon')
byId('updateTests').onclick=()=>run('updateTests')
byId('pullTests').onclick=()=>run('pullTests')
byId('pushTest').onclick=()=>run('pushTest')
panel.oncancel=e=>{
  if(!pending) return
  e.preventDefault()
  if(!byId('importActivity').hidden&&!byId('cancelImport').hidden) byId('cancelImport').click()
}
panel.onclose=()=>{
  byId('reviewUpdates').onclick=byId('backToUpdates').onclick=null
  field('key').value=field('secret').value=field('pin').value=''
  details.replaceChildren()
  impact.replaceChildren()
  void checkLocal()
  schedule()
}
message.querySelector('button')!.onclick=()=>{message.hidden=true}
document.addEventListener('input',e=>{
  if(panel.open||byId('filePage').contains(e.target as Node)||byId('testPage').contains(e.target as Node)) return
  if((e.target as HTMLInputElement).name==='theme') return
  if(e.target===byId('language')||document.querySelector('.compact[open]')) return
  if(e.target===titleField) languageText().title=titleField.value
  if(e.target===textArea) writeSection(active,textArea.value)
  edited()
})
function edited() {
  serverMessage=''
  drafted=false
  autoFailed=false
  update()
  schedule()
}
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyS'){
    e.preventDefault()
    if(!e.repeat&&!panel.open&&!document.querySelector('.compact[open]')) void run(e.shiftKey?'copy':'save')
  }
})
byId('addExample').onclick=addExample
setupLanguages()
setupInserts()
renderExamples()
update()
