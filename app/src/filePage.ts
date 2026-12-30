type FileReply=Extract<Reply,{kind:'files'}>
type PlanReply=Extract<Reply,{kind:'programPlan'}>
const programDialog=byId('programDialog') as HTMLDialogElement
const programList=byId('programList') as HTMLSelectElement
let programRevision='',programStamp='',originalName='',replacingProgram=false

function refreshFiles(){return run('files',programList.value||undefined)}
function showFilePage(data:FileReply,action:string){
  const {view,files,diagnostics}=data
  const updated=!byId('filePage').hidden&&programList.value===view?.path&&programStamp!==view.stamp
  if(programDialog.open) programDialog.close()
  byId('statementPage').hidden=byId('testPage').hidden=true
  byId('filePage').hidden=false
  for(const key of ['statement','tests','files']) byId(key).classList.toggle('selected',key==='files')
  const status=byId('programStatus')
  status.textContent=action==='applyProgram'?'Файл сохранён в папке задачи.':updated?'Файл изменился на диске. Просмотр обновлён.':''
  const warnings=byId('programWarnings')
  warnings.replaceChildren()
  for(const message of diagnostics) add(warnings,'div',message)
  programList.replaceChildren()
  byId('programDetails').hidden=!view
  if(!view){
    status.textContent='Здесь появятся исходники и зависимости. Добавьте файл с диска или импортируйте материалы из Polygon или ZIP.'
    return
  }
  programStamp=view.stamp
  const options=document.createDocumentFragment()
  for(const item of files) options.append(new Option(item.path,item.path))
  programList.append(options)
  programList.value=view.path
  const info=byId('programInfo')
  info.replaceChildren()
  function detail(label:string,value:string){
    add(info,'dt',label)
    return add(info,'dd',value)
  }
  detail('На диске',view.physical).id='programPath'
  const roles={solution:'Решение',checker:'Чекер',validator:'Валидатор',interactor:'Интерактор',generator:'Генератор',executable:'Программа'}
  const {assigned,dependencies}=view
  const purposes=assigned.map(p=>[p.role==='solution'&&p.tag==='main'?'Основное решение':roles[p.role],p.name,p.tag,p.type].filter(Boolean).join(' · '))
  for(const resource of dependencies.filter(r=>r.path===view.path)) purposes.push(['Зависимость',resource.type].filter(Boolean).join(' · '))
  detail('Назначение',purposes.join(', ')||'Не указано в XML')
  if(assigned.length||dependencies.length){
    const list=detail('Зависимости',dependencies.length?'':'Не объявлены')
    for(const r of dependencies) add(list,'div',[r.path,r.file!==r.path&&'('+r.file+')',r.location&&'→ '+r.location,r.forType,...r.stages,...r.assets].filter(Boolean).join(' · '))
  }
  byId('programSize').textContent=view.size.toLocaleString('ru')+' Б · '+(view.truncated?'Первые 64 КиБ':'Просмотр')+' · Для правки откройте файл в IDE'
  const text=byId('programText')
  text.textContent=view.text===undefined?'Двоичный файл или текст в другой кодировке.':view.text||'Пустой файл'
  if(!updated) text.scrollTop=0
}
function programInput():NonNullable<RequestData['program']>{
  const purpose=field('programPurpose').value as NonNullable<RequestData['program']>['purpose']
  return {purpose,type:field('programType').value,path:field('programZip').value,file:field('programFile').value,
    tag:purpose==='solution'?field('programTag').value:undefined}
}
function programFailure(reason:string){
  replacingProgram=false
  programRevision=''
  byId('programCompare').hidden=byId('applyProgram').hidden=true
  byId('planProgram').hidden=false
  byId('programError').textContent=reason
}
function showProgramDialog(file:string){
  originalName=file
  byId('programSource').textContent='Исходный файл · '+file
  field('programFile').value=file
  field('programPurpose').value='executable'
  field('programType').value=field('programTag').value=''
  field('programZip').value='files/'+file
  byId('solutionTag').hidden=true
  programFailure('')
  programDialog.showModal()
}
function showProgramPlan(plan:PlanReply){
  if(plan.conflicts.length){programFailure(plan.conflicts.join(' '));return}
  replacingProgram=!!plan.before
  programRevision=plan.revision
  byId('programError').textContent=''
  byId('planProgram').hidden=true
  const apply=byId('applyProgram')
  apply.hidden=false
  apply.textContent=plan.before?'Подтвердить замену':'Добавить'
  const review=byId('programCompare')
  review.hidden=false
  review.replaceChildren()
  add(review,'small','На диске · polygon/materials/'+plan.file)
  if(plan.before) add(review,'strong','Заменится только содержимое. Назначение в XML сохранится.')
  function show(label:string,file:PlanReply['after']){
    add(review,'h3',label+' · '+file.size+' Б'+(file.truncated?' · первые 64 КиБ':''))
    add(review,'pre',file.text===undefined?'Двоичный файл или другая кодировка':file.text||'Пустой файл')
    add(review,'small','SHA-256 · '+file.hash)
  }
  if(plan.before) show('В задаче',plan.before)
  show('Новый файл',plan.after)
}
function focusProgram(action:string){
  if(!programDialog.open){field(action==='applyProgram'?'programList':'addProgram').focus();return}
  field(action==='addProgram'?'programPurpose':programRevision?'applyProgram':'programFile').focus()
}
byId('files').onclick=()=>run('files')
byId('addProgram').onclick=()=>run('addProgram')
byId('openProgram').onclick=()=>run('openProgram',programList.value)
programList.onchange=refreshFiles
byId('reloadPrograms').onclick=()=>run('files',byId('programDetails').hidden?undefined:programList.value)
programDialog.onclose=()=>{programFailure('');if(!pending)field('addProgram').focus()}
programDialog.oninput=()=>programFailure('')
programDialog.oncancel=e=>{if(pending)e.preventDefault()}
byId('programPurpose').onchange=()=>{
  const solution=field('programPurpose').value==='solution'
  byId('solutionTag').hidden=!solution
  const zip=field('programZip')
  if(['files/'+originalName,'solutions/'+originalName].includes(zip.value)) zip.value=(solution?'solutions/':'files/')+originalName
}
byId('cancelProgram').onclick=()=>programDialog.close()
byId('planProgram').onclick=()=>run('planProgram')
byId('applyProgram').onclick=()=>run('applyProgram',programRevision)

window.desk.onArchiveName(({path,file,reason})=>new Promise(resolve=>{
  const dialog=byId('archiveDialog') as HTMLDialogElement
  byId('archiveReason').textContent=path+' · '+reason+' Путь в ZIP сохранится.'
  for(const id of ['archiveName','acceptName','cancelName']) field(id).disabled=false
  const input=field('archiveName')
  input.value=file
  dialog.returnValue=''
  dialog.onclose=()=>resolve(dialog.returnValue==='accept'?input.value:undefined)
  byId('acceptName').onclick=()=>dialog.close('accept')
  byId('cancelName').onclick=()=>dialog.close()
  input.onkeydown=e=>{if(e.key==='Enter')dialog.close('accept')}
  dialog.showModal()
  input.select()
}))
