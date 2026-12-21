type EditorFields=import('./model').Fields
type EditorProblem=import('./model').Problem
type RequestData=import('./workspace').Request
type Reply=NonNullable<Awaited<ReturnType<import('./workspace').Workspace['handle']>>>
type Section='legend'|'input'|'output'|'notes'
type PreviewData=Extract<Reply,{kind:'preview'}>
interface Window {
  desk:{
    run(action:string,request:RequestData):Promise<Reply|{kind:'error';error:string}|undefined>
    dirty(value:boolean):void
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
  title:'Название',timeLimitMs:'Время, мс',memoryLimitMb:'Память, МБ'}
let base=empty, texts={...empty}
let active:Section='legend'
let folderName='', bundled=false, readOnly=false, changed=false, pending=false
let autoTimer:number|undefined
let autoSaving:Promise<void>|undefined
let autoFailed=false
let drafted=false
let credentials=false

function draft():EditorFields {
  return {title:titleField.value,timeLimitMs:timeField.valueAsNumber,memoryLimitMb:memoryField.valueAsNumber,
    legend:texts.legend,input:texts.input,output:texts.output,notes:texts.notes}
}
function linked() {return !!folderName && !bundled && !readOnly}
function update() {
  const d=draft()
  const edited=d.title!==base.title || sections.some(k=>d[k]!==base[k]) ||
    d.timeLimitMs!==base.timeLimitMs || d.memoryLimitMb!==base.memoryLimitMb
  if(edited!==changed) window.desk.dirty(edited)
  changed=edited
  statusText.className=changed?'edited':folderName?'saved':''
  statusText.textContent=readOnly?'Только чтение':autoSaving?'Сохранение…':drafted?'Черновик сохранён':changed?'Есть изменения':
    bundled?'Образец':folderName?'Сохранено':'Черновик'
  field('save').disabled=readOnly||pending||(!changed&&!bundled)
  field('copy').disabled=readOnly||pending||(!folderName&&!changed)
  for(const id of ['history','disk','polygon']) field(id).disabled=pending||!linked()
  byId('length').textContent='Символов: '+textArea.value.length.toLocaleString('ru')
  document.title=(changed?'• ':'')+(d.title||'Новая задача')+' — PolyDesk'
}
function selectTab(key:Section) {
  active=key
  document.querySelectorAll('nav button').forEach(el=>el.classList.toggle('selected',el.id===key))
  textArea.value=texts[key]
  textArea.readOnly=readOnly
  textArea.placeholder='Введите текст раздела «'+labels[key]+'»…'
  textArea.setAttribute('aria-label',labels[key])
  byId('filename').textContent=key+'.tex'
  byId('readonly').hidden=!readOnly
  update()
}
function showExamples(show:boolean) {
  byId('samples').hidden=!show
  byId('editor').hidden=show
  byId('examples').classList.toggle('selected',show)
  byId('statement').classList.toggle('selected',!show)
}
function add<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text:string) {
  const element=document.createElement(tag)
  element.textContent=text
  parent.append(element)
  return element
}
function renderExamples() {
  const pairs=byId('pairs')
  pairs.replaceChildren()
  byId('count').textContent=String(base.examples.length)
  if(!base.examples.length) pairs.textContent='В задаче пока нет примеров.'
  for(const [i,pair] of base.examples.entries()) {
    for(const key of ['input','output'] as const) {
      const col=add(pairs,'div',(key==='input'?'Ввод ':'Вывод ')+(i+1))
      add(col,'pre',pair[key])
    }
  }
}

function notice(text:string) {
  if(panel.open) {
    byId('problemError').textContent=text
    if(text) byId('problemError').scrollIntoView({block:'nearest'})
  }
  else {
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
  try {
    const sent=draft()
    const reply=await window.desk.run('auto',{draft:sent})
    if(reply?.kind==='drafted') drafted=JSON.stringify(sent)===JSON.stringify(draft())
    if(reply?.kind==='error') throw Error(reply.error)
    if(reply?.kind==='state' && reply.data){
      base=reply.data
      notice(reply.warning)
    }
  } catch(e) {autoFailed=true;notice(String(e))}
  finally {
    autoSaving=undefined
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
  byId('auth').hidden=!auth
  details.hidden=false
  details.replaceChildren()
  impact.hidden=true
  impact.replaceChildren()
  panelActions(title,buttons)
  if(!panel.open) panel.showModal()
}
function cloud() {
  showPanel('Подключение к Polygon',['forget','download','polygon'],true)
  field('key').placeholder=field('secret').placeholder=credentials?'В памяти до закрытия приложения':''
  byId('forget').hidden=!credentials
  if(!linked()) add(details,'p','Для сравнения сначала сохраните локальную задачу. Скачать новую можно сразу.')
  update()
}
function preview(plan:PreviewData) {
  const {source,merge,diff}=plan
  showPanel(source==='history'?'Восстановление версии':'Сравнение с диском',['accept'])
  byId('accept').textContent=source==='history'?'Восстановить версию':'Применить локально'
  const other=source==='history'?'версия из истории':'диск'
  add(details,'p',diff.length?'Красным показан текст в редакторе, зелёным — '+other+'.':'Различий нет.')
  for(const {key,lines} of diff) {
    const article=add(details,'article','')
    add(article,'b',labels[key])
    renderLines(article,lines)
    if(merge.conflicts.includes(key)){
      choice(article,key,other)
    } else if(merge.result[key]===merge.local[key]) add(article,'small','Сохраняется местная правка')
    else if(merge.result[key]===merge.other[key]) add(article,'small','Будет применено · '+other)
    else {add(article,'small','Объединённый текст');add(article,'pre',String(merge.result[key]))}
  }
}
function request(action:string,version?:string):RequestData {
  const choices:RequestData['choices']={}
  if(action==='accept'||action==='reviewPull'||action==='reviewPush'){
    for(const select of details.querySelectorAll('select')){
      if(!select.value) throw Error('Выберите вариант для каждого конфликта.')
      Object.assign(choices,{[select.dataset.key!]:select.value})
    }
  }
  const auth=panel.open ? {id:field('problemId').value.trim(),key:field('key').value.trim(),
    secret:field('secret').value.trim(),pin:field('pin').value}:undefined
  const selected=action==='reviewPush'?Array.from(details.querySelectorAll<HTMLInputElement>('#mine input:checked'),
    el=>el.value as keyof EditorFields):undefined
  return {draft:draft(),version,choices,selected,auth}
}
async function run(action:string,version?:string) {
  if(pending || (action==='save'&&field('save').disabled)) return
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
  clearTimeout(autoTimer)
  notice('')
  const controls=document.querySelectorAll('input,button,textarea,select')
  controls.forEach(el=>el.setAttribute('disabled',''))
  let replaced=false
  let saveFailure=''
  try {
    await autoSaving
    if(action==='cloud') {cloud();return}
    const args=request(action,version)
    if(unnamedDraft) args.draft.title='Новая задача'
    if(action==='polygon'||action==='download'||action==='push') notice('Связь с Polygon…')
    const reply=await window.desk.run(action,args)
    notice('')
    if(!reply) return
    if(reply.kind==='error') throw Error(reply.error)
    if(action==='polygon'||action==='download') {
      field('key').value=field('secret').value=''
      credentials=true
    }
    if(reply.kind==='forgot'){
      credentials=false
      field('key').value=field('secret').value=field('pin').value=''
      cloud()
      return
    }
    if(reply.kind==='drafted') return
    if(reply.kind==='drafts'){
      showPanel('Черновики',[])
      add(details,'p',reply.list.length?'Автосохранённые задачи без папки. Нажмите на дату, чтобы продолжить работу.':'Нет черновиков без папки.')
      for(const row of reply.list) {
        const button=add(details,'button',new Date(row.time).toLocaleString('ru'))
        add(button,'span','Открыть →')
        button.onclick=()=>run('recover',row.id)
      }
      return
    }
    if(reply.kind==='history'){
      showPanel('История изменений',[])
      add(details,'p','Последние 50 снимков условия и лимитов на этом устройстве. Для просмотра различий выберите дату.')
      if(!reply.list.length) add(details,'p','История появится после первого сохранения.')
      for(const row of reply.list) {
        const button=add(details,'button',new Date(row.time).toLocaleString('ru'))
        add(button,'span','Сравнить →')
        button.onclick=()=>run('version',row.id)
      }
      return
    }
    if(reply.kind==='comparison'){comparison(reply);return}
    if(reply.kind==='impact'){showImpact(reply);return}
    if(reply.kind==='preview'){preview(reply);return}
    if(panel.open) panel.close()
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
    texts={...visible}
    if(!writable) showExamples(false)
    renderExamples()
    selectTab(writable?active:'legend')
    notice(reply.warning)
  } catch(e) {
    const reason=e instanceof Error?e.message:'Не удалось выполнить операцию.'
    if(writable) {
      autoFailed=true
      saveFailure=reason
    } else notice(reason)
  } finally {
    pending=false
    controls.forEach(el=>el.removeAttribute('disabled'))
    update()
    schedule()
    if(!replaced&&input) {
      input.focus()
      if(from!=null&&to!=null) input.setSelectionRange(from,to)
    }
    if(replaced&&action==='new') titleField.focus()
    if(saveFailure) showSaveError(saveFailure)
  }
}

for(const id of ['drafts','new','open','sample','save','copy','zip','cloud','disk','history','forget','polygon','download','reviewPull','reviewPush','accept','push'])
  byId(id).onclick=()=>run(id)
for(const id of sections) byId(id).onclick=()=>selectTab(id)
byId('examples').onclick=()=>showExamples(true)
byId('statement').onclick=()=>showExamples(false)
byId('dismiss').onclick=()=>panel.close()
panel.oncancel=e=>{if(pending)e.preventDefault()}
panel.onclose=()=>{
  field('key').value=field('secret').value=field('pin').value=''
  details.replaceChildren()
  impact.replaceChildren()
  schedule()
}
message.querySelector('button')!.onclick=()=>{message.hidden=true}
document.addEventListener('input',e=>{
  if(panel.open) return
  if(e.target===textArea) texts[active]=textArea.value
  drafted=false
  autoFailed=false
  update()
  schedule()
})
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.code==='KeyS'){
    e.preventDefault()
    if(!e.repeat&&!panel.open) void run(e.shiftKey?'copy':'save')
  }
})
renderExamples()
update()
