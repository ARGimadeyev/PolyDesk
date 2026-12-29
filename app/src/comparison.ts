type Delta=PreviewData['diff']
const impact=byId('impact')
const scrollArea=panel.querySelector('.scroll')!
let reviewButtons:string[]=[]

function countBreaks(text:string){
  let count=0
  for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1)) count++
  return count
}
function renderLines(article:HTMLElement,lines:Delta[number]['lines']) {
  const view=add(article,'div','')
  view.className='unified'
  let before=1,after=1
  for(const line of lines){
    const prefix=line.added?'+ ':line.removed?'− ':'  '
    const text=line.value.replace(/\n$/,'')
    const values=text.split('\n',1501)
    // Keep pathological replacements as a single selectable block.
    const blocks=values.length>1500?[text]:values
    const size=values.length>1500?1+countBreaks(text):1
    for(const value of blocks){
      const row=add(view,'div','')
      row.className='diffLine'
      row.dataset.before=line.added?'':String(before)
      row.dataset.after=line.removed?'':String(after)
      const span=add(row,'span',prefix+(value||'⟨пустая строка⟩'))
      span.className=line.added?'plus':line.removed?'minus':''
      if(!line.added) before+=size
      if(!line.removed) after+=size
    }
  }
}

function group(parent:HTMLElement,id:string,title:string,diff:Delta,selectable=false) {
  const box=add(parent,'div','')
  box.id=id
  box.className='diffGroup'
  add(box,'h3',title)
  if(!diff.length) add(box,'small','Без изменений')
  for(const {key,lines} of diff) {
    const article=add(box,'article','')
    if(selectable) {
      const label=add(article,'label','')
      const box=add(label,'input','')
      box.type='checkbox'
      box.value=key
      box.checked=true
      add(label,'b',labels[key])
    } else add(article,'b',labels[key])
    renderLines(article,lines)
  }
}

function choice(article:HTMLElement,key:string,source:string,local:string|number,other:string|number,
                fragments:PreviewData['merge']['fragments'][keyof EditorFields],hasBase=true) {
  const parts=fragments??[{id:key,line:0,local:[String(local)],other:[String(other)]}]
  const label=article.querySelector('b')!.textContent
  if(!fragments && sections.some(k=>k===key) && hasBase)
    add(article,'small','Больше 1500 строк. Выберите раздел целиком или отредактируйте его.')
  const view=add(article,'div','')
  view.className='unified'
  add(view,'div','− В редакторе     + Результат · выберите вариант каждого конфликта').className='diffTitle'
  const disk=source==='диск'
  function editor(parent:HTMLElement,value:string,name:string){
    const area=add(parent,'textarea','')
    area.setAttribute('aria-label',label+' · '+name)
    area.value=value
    area.rows=1
    area.spellcheck=false
    return area
  }
  for(const [index,part] of parts.entries()){
    if(Array.isArray(part)){
      const area=editor(view,part.join('\n'),'Общий текст '+(index+1))
      area.className='context'
      area.oninput=()=>{area.dataset.manual=key+'@'+index}
      continue
    }
    const heading=part.line?'Строка '+part.line+' общей версии':'Поле целиком'
    add(view,'small',heading).className='diffTitle'
    const old=add(view,'div','')
    old.className='minus'
    add(old,'span','−')
    add(old,'span',part.local.length?part.local.join('\n')||'⟨пустая строка⟩':'⟨удалено⟩')
    const result=add(view,'div','')
    result.className='plus'
    add(result,'span','+')
    const area=editor(result,part.other.join('\n'),heading)
    area.placeholder=part.other.length?'⟨пустая строка⟩':'⟨удалено⟩'
    area.readOnly=typeof local==='number'
    const actions=add(view,'div','')
    actions.className='resolution'
    actions.dataset.key=part.id
    const hint=add(actions,'small',disk?'Показан текст с диска':'Показан вариант Polygon')
    let manual:string|undefined
    const select=(side:'local'|'other'|'manual')=>{
      actions.dataset.choice=side
      for(const button of actions.querySelectorAll('button'))
        button.setAttribute('aria-pressed',String(button.value===side))
      if(side==='manual'){
        area.dataset.manual=part.id
        manual=area.value
        area.placeholder='⟨пустая строка⟩'
        hint.textContent='Свой текст'
      } else {
        delete area.dataset.manual
        area.value=part[side].join('\n')
        area.placeholder=part[side].length?'⟨пустая строка⟩':'⟨удалено⟩'
        hint.textContent=side==='local'?'Свой вариант':disk?'С диска':'Из Polygon'
      }
    }
    area.oninput=()=>select('manual')
    for(const [side,title] of [['local','Оставить своё'],['other',disk?'Взять с диска':'Взять из Polygon'],['manual','Править вручную']] as const){
      if(side==='manual'&&area.readOnly) continue
      const button=add(actions,'button',title)
      button.value=side
      button.setAttribute('aria-pressed','false')
      button.onclick=()=>{
        if(side==='manual'){
          if(manual!==undefined) area.value=manual
          area.focus()
        }
        select(side)
      }
    }
  }
}

function languageGroup(parent:HTMLElement,id:string,title:string,rows:import('./languageSync').LanguageChange[],selectable=false){
  if(!rows.length) return
  const box=add(parent,'div','')
  box.id=id
  add(box,'h3',title)
  for(const item of rows){
    const row=add(box,'article','')
    const label=add(row,'label','')
    if(selectable){
      const input=add(label,'input','')
      input.type='checkbox'
      input.value=item.id
      input.checked=true
    }
    add(label,'b',item.lang+' · '+labels[item.key])
    renderLines(row,item.lines)
  }
}
function comparisonTitle(){
  return accessMode==='receive'?'Получить изменения из Polygon':
    accessMode==='send'?'Отправить изменения в Polygon':'Сравнение с Polygon'
}
function overview() {
  details.hidden=false
  impact.replaceChildren()
  impact.hidden=true
  notice('')
  panelActions(comparisonTitle(),reviewButtons)
}
byId('back').onclick=overview

function comparison(plan:Extract<Reply,{kind:'comparison'}>) {
  const {remote,origins,conflicts,sync,actions}=plan
  const receive=accessMode==='receive',selectable=sync.push&&!receive
  reviewButtons=sync.pull?['reviewPull']:selectable?['reviewPush']:[]
  if(actions.commit&&!receive)
    reviewButtons.push('commit')
  showPanel(comparisonTitle(),[])
  overview()
  const rev=(n:number|null)=>n!==null&&Number.isSafeInteger(n)&&n>=0?'r'+n:'неизвестна'
  const summary=add(details,'div','')
  summary.className='remote'
  add(summary,'b',remote.owner+'/'+remote.name+' · #'+remote.id)
  add(summary,'div','Последняя ревизия '+rev(remote.revision)+' · Рабочая копия '+rev(remote.working)+
    (remote.modified?' · Есть правки в черновике':''))
  add(summary,'div','Общая ревизия '+rev(sync.baseRevision)+' · '+sync.status)
  if(actions.compareTests){
    const button=add(details,'button','Сравнить тесты и ответы')
    button.id='compareTests'
    button.onclick=()=>run('compareTests')
    testButton(details,'Сопоставить номера вручную',()=>run('mapTests'),'mapTests')
    add(details,'small','Чтение входов, ответов и групп tests из рабочей копии. Для большого набора потребуется время.')
  }
  if(actions.addTest&&!receive){
    const button=add(details,'button','Проверить новый тест и группу')
    button.id='reviewTest'
    button.onclick=()=>run('reviewTest')
    add(details,'small','Отдельная проверка следующего ручного входа. Сравнение условия тесты не учитывает.')
  }
  if(sync.blocked) add(details,'p','Push недоступен. '+sync.blocked).className='blocked'
  if(reviewButtons.includes('commit')) add(details,'p','Коммит создаст ревизию из всей рабочей копии на сайте без email-уведомлений. Локальные правки не отправятся.')
  if(sync.pull) add(details,'p','Pull объединит версии в локальной папке. Для отправки своих правок сравните задачу ещё раз после Pull.')
  if(receive&&!sync.pull&&!sync.blocked) add(details,'p','Новых изменений условия для получения нет.')
  if(selectable) add(details,'p','Отметьте поля для отправки в черновик Polygon. Остальные правки сохранятся только в локальной папке.')
  if(origins) {
    add(details,'small','Обе стороны сравниваются с последней общей версией. Минус означает удаление, плюс — добавление.')
    const separate=(rows:Delta)=>rows.filter(r=>!conflicts.some(c=>c.key===r.key))
    const mine=separate(origins.mine),theirs=separate(origins.theirs)
    if(mine.length||!conflicts.length) group(details,'mine','Мои правки',mine,selectable)
    if(theirs.length||!conflicts.length) group(details,'theirs','Правки в Polygon',theirs)
  } else add(details,'p','Нет общей версии. '+plan.bindingReason+' Выберите вариант для каждого различия. Pull свяжет папку с этим ключом и ID.').className='blocked'
  const changes=plan.translations
  if(changes){
    languageGroup(details,'languageMine','Мои переводы и разделы',changes.mine.filter(r=>!changes.conflicts.some(c=>c.id===r.id)),selectable)
    languageGroup(details,'languageTheirs','Разделы в Polygon',changes.theirs.filter(r=>!changes.conflicts.some(c=>c.id===r.id)))
    if(conflicts.length||changes.conflicts.length) add(details,'h3','Конфликты · '+(conflicts.length+changes.conflicts.length))
    for(const entry of changes.conflicts){
      const row=add(details,'article','')
      add(row,'b',entry.lang+' · '+labels[entry.key])
      const mine=changes.mine.find(x=>x.id===entry.id)!
      choice(row,entry.id,'Polygon',mine.value,entry.value,undefined,false)
    }
  }
  for(const {key,local,other,fragments} of conflicts) {
    const article=add(details,'article','')
    add(article,'b',labels[key])
    choice(article,key,'Polygon',local,other,fragments,!!origins)
  }
}

function checkedUpdates(){
  return Array.from(details.querySelectorAll<HTMLInputElement>('#testUpdates input:checked'),el=>el.value)
}

function updateSelectionCount(){
  const count=checkedUpdates().length
  field('reviewUpdates').disabled=!count
  byId('reviewUpdates').textContent='Проверить выбор ('+count+')'
}

function showTestMapping(plan:Extract<Reply,{kind:'testMapping'}>){
  showPanel('Сопоставление тестов',['returnToComparison'])
  add(details,'p','Для каждой строки укажите номер из общей версии через пробел, в текущем порядке. Для нового теста введите +. Например, 02 01 означает перестановку первых двух тестов.')
  add(details,'p','Пропущенные номера считаются удалёнными на этой стороне. Проверьте изменения перед Pull. Push при ручном сопоставлении отключён.').className='blocked'
  for(const [label,rows,key] of [['Общая версия',plan.base,''],['В папке',plan.local,'localMapping'],['В Polygon',plan.server,'serverMapping']] as const){
    add(details,'h3',label+' · '+rows.length)
    const list=add(details,'details','')
    add(list,'summary','Номера, хеши и свойства')
    add(list,'pre',rows.map(r=>r.id+' · '+r.text).join('\n'))
    if(!key) continue
    const box=add(details,'label','Номера общей версии · '+label)
    box.id=key
    const input=add(box,'textarea','')
    input.rows=2
    input.spellcheck=false
    input.placeholder='01 02 …'
    if(key==='localMapping') input.value=rows.map(r=>r.id).join(' ')
  }
  testButton(details,'Проверить сопоставление',()=>run('compareTests','mapped'),'checkMapping')
  byId('serverMapping').querySelector('textarea')!.focus()
}

function showSetComparison(plan:Extract<Reply,{kind:'setComparison'}>){
  const {remote,mine,theirs,conflicts}=plan
  const {canPull}=plan
  const receive=accessMode==='receive'
  const buttons=['returnToComparison']
  if(canPull) buttons.push('pullTests')
  if(plan.updates.length&&!receive) buttons.push('reviewUpdates')
  const title='Тесты и группы · Polygon'
  showPanel(title,buttons)
  if(plan.notice) add(details,'p',plan.notice).className='blocked'
  for(const note of plan.notes) add(details,'p',note).className='blocked'
  add(details,'div',remote.owner+'/'+remote.name+' · #'+remote.id+' · общая r'+plan.baseRevision+' → r'+remote.revision+
    (remote.modified?' · есть правки в черновике':'')).className='remote'
  add(details,'p','Сравнение с общей версией. Для входа и ответа показано начало SHA-256. Вход, ответ и свойства теста выбираются вместе.')
  for(const [label,lines] of [['В папке',mine],['В Polygon',theirs]] as const){
    add(details,'h3',label+' · '+lines.length)
    for(const line of lines) add(details,'p',line)
  }
  if(!mine.length&&!theirs.length) add(details,'p','Тесты и группы совпадают.')
  if(plan.updates.length&&!receive){
    add(details,'h3','Push в черновик')
    add(details,'p',plan.notice?'Отметьте оставшиеся правки для повторной проверки.':'Отметьте тесты и группы для отправки. Остальные изменения останутся в папке.')
    const list=add(details,'div','')
    list.id='testUpdates'
    list.className='diffGroup'
    list.onchange=updateSelectionCount
    for(const entry of plan.updates){
      const article=add(list,'article','')
      const label=add(article,'label','')
      const box=add(label,'input','')
      box.type='checkbox'
      box.value=entry.key
      add(label,'b',entry.label)
      add(article,'pre',entry.detail)
    }
    byId('reviewUpdates').onclick=()=>{
      const keys=new Set(checkedUpdates())
      details.hidden=true
      impact.hidden=false
      impact.replaceChildren()
      panelActions('Push · Проверка выбранных правок ('+keys.size+')',['backToUpdates','updateTests'])
      add(impact,'div',details.querySelector('.remote')!.textContent!).className='remote'
      add(impact,'p','Записи выполняются по очереди. При сбое подтверждённые правки останутся в черновике. Ответы .a только сверяются. Коммита нет.').className='blocked'
      for(const entry of plan.updates){
        if(!keys.has(entry.key)) continue
        const article=add(impact,'article','')
        add(article,'b',entry.label)
        add(article,'pre',entry.detail)
        if(entry.lines){
          add(article,'small','− В Polygon · + Будет в черновике')
          renderLines(article,entry.lines)
        }
      }
      byId('backToUpdates').focus()
    }
    byId('backToUpdates').onclick=()=>{
      notice('')
      details.hidden=false
      impact.hidden=true
      impact.replaceChildren()
      panelActions(title,buttons)
      byId('reviewUpdates').focus()
    }
  } else if(!canPull&&receive&&mine.length){
    add(details,'p','Новых правок набора для получения нет. Отправка доступна через «Отправить изменения».')
  } else if(!canPull&&mine.length){
    add(details,'p','Нет доступных правок для Push. Проверьте порядок, группы и наличие .a. Для удаления проверьте оставшиеся пары и состав групп.')
  }
  for(const item of conflicts){
    const article=add(details,'article','')
    add(article,'b',item.label)
    add(article,'pre','В папке: '+item.local+'\nPolygon: '+item.other)
    const select=add(article,'select','')
    select.dataset.key=item.id
    select.setAttribute('aria-label',item.label)
    select.add(new Option('Выберите вариант',''))
    select.add(new Option('Оставить в папке','local'))
    select.add(new Option('Взять из Polygon','other'))
  }
  if(canPull) add(details,'p','Pull применит изменения сайта, включая удаления, и сохранит исходное состояние в истории набора. Связанные примеры обновятся вместе с тестами. Файлы программ не изменятся. Записи в Polygon нет.').className='blocked'
}

function showTestReview(plan:Extract<Reply,{kind:'testReview'}>){
  showPanel('Добавление теста в Polygon',['returnToComparison','pushTest'])
  const {remote,create,group}=plan
  add(details,'div',remote.owner+'/'+remote.name+' · #'+remote.id+' · r'+remote.revision+
    (remote.modified?' · Есть изменения в черновике':'')).className='remote'
  add(details,'h3','tests/'+plan.file+' → набор tests, № '+plan.index+' · '+plan.bytes+' байт')
  if(create){
    add(details,'p','Новая группа «'+create.name+'» · '+create.pointsPolicy+' · '+create.feedbackPolicy+
      '. Зависимости: '+(create.dependencies.join(', ')||'нет')+'.')
    add(details,'small','Настройки новой группы могут потребовать второго запроса. При сбое тест может остаться в черновике.')
  } else add(details,'p',group?'Группа «'+group+'». Её настройки не изменятся.':'Без группы.')
  if(group) add(details,'p','Группы должны быть включены в Polygon.')
  if(plan.cut) add(details,'small','Показано начало входа. Отправится весь файл.')
  add(details,'pre',plan.input).className='testText'
  add(details,'p','Только новый вход и его группа. Ответ .a, баллы теста, примеры и условие не отправляются. Без коммита.').className='blocked'
}

function showImpact(plan:Extract<Reply,{kind:'impact'}>) {
  const {push,server,disk,editor}=plan
  details.hidden=true
  impact.hidden=false
  impact.replaceChildren()
  const buttons=['back']
  if(!push) buttons.push('accept')
  else if(server.length||plan.languageServer.length) {
    buttons.push('push')
    if(plan.canPushCommit) buttons.push('pushCommit')
  }
  panelActions(push?'Push · Проверка перед отправкой':'Pull · Проверка перед сохранением',buttons)
  byId('accept').textContent='Pull в локальную папку'
  add(impact,'div',details.querySelector('.remote b')!.textContent!).className='remote'
  if(push) {
    add(impact,'p','Push отправит только отмеченные поля и связанные изображения. '+
      (plan.canPushCommit?'«Отправить и создать ревизию» после проверки создаст ревизию без email-уведомлений.':
        'В Polygon уже есть черновик. Для коммита всей рабочей копии откройте сравнение после отправки.'))
    if(plan.packages?.length) add(impact,'p','Пакеты PDF: '+plan.packages.join(', ')+'. Проверьте их в Files → statements.ftl. Push не изменяет шаблон.')
    if(plan.images.length) add(impact,'p','Изображения для проверки и загрузки: '+plan.images.join(', '))
    const kept=Array.from(details.querySelectorAll<HTMLInputElement>('#mine input:not(:checked)'),el=>labels[el.value as keyof EditorFields])
    if(kept.length) add(impact,'p','Останутся только в папке — '+kept.join(', ')+'.')
  }
  else add(impact,'p','Сохранится объединённый результат. В Polygon ничего не отправится.')
  if(examplesEdited()) add(impact,'p','Правки примеров сохранятся только в локальной папке.')
  add(impact,'small','− Что исчезнет · + Что добавится')
  if(push) group(impact,'impactServer','Что поменяется в Polygon',server)
  group(impact,'impactDisk','Что поменяется на диске',disk)
  if(push) languageGroup(impact,'serverSections','В Polygon по языкам',plan.languageServer)
  languageGroup(impact,'diskSections','В папке по языкам',plan.languageDisk)
  if(editor) group(impact,'impactEditor','Что поменяется в редакторе',editor)
}
