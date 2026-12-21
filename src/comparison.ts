type Delta=PreviewData['diff']
const impact=byId('impact')
const scrollArea=panel.querySelector('.scroll')!
let reviewButtons:string[]=[]

function renderLines(article:HTMLElement,lines:Delta[number]['lines']) {
  const pre=add(article,'pre','')
  for(const line of lines) {
    const prefix=line.added?'+ ':line.removed?'− ':'  '
    const value=line.value.replace(/\n$/,'')
    const marked=value.replace(/^$/gm,'⟨пустая строка⟩').replace(/^/gm,prefix)
    const span=add(pre,'span',marked)
    span.className=line.added?'plus':line.removed?'minus':''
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

function choice(article:HTMLElement,key:keyof EditorFields,other:string) {
  const select=add(article,'select','')
  select.dataset.key=key
  select.setAttribute('aria-label',labels[key])
  select.add(new Option('Выберите версию поля целиком',''))
  select.add(new Option('Оставить мой вариант','local'))
  select.add(new Option('Взять вариант из источника «'+other+'»','other'))
}

function overview() {
  details.hidden=false
  impact.replaceChildren()
  impact.hidden=true
  notice('')
  panelActions('Сравнение с Polygon',reviewButtons)
}
byId('back').onclick=overview

function comparison(plan:Extract<Reply,{kind:'comparison'}>) {
  const {remote,origins,conflicts,sync}=plan
  reviewButtons=sync.pull?['reviewPull']:sync.push?['reviewPush']:[]
  showPanel('Сравнение с Polygon',[])
  overview()
  const rev=(n:number)=>Number.isSafeInteger(n)&&n>0?'r'+n:'неизвестна'
  const summary=add(details,'div','')
  summary.className='remote'
  add(summary,'b',remote.owner+'/'+remote.name+' · #'+remote.id)
  add(summary,'div','Последняя ревизия '+rev(remote.revision)+' · Рабочая копия '+rev(remote.working)+
    (remote.modified?' · Есть правки в черновике':''))
  add(summary,'div','Общая ревизия '+rev(sync.baseRevision??0)+' · '+sync.status)
  if(sync.blocked) add(details,'p','Push недоступен. '+sync.blocked).className='blocked'
  if(sync.pull) add(details,'p','Pull объединит версии в локальной папке. Для отправки своих правок сравните задачу ещё раз после Pull.')
  if(sync.push) add(details,'p','Отметьте поля для отправки в черновик Polygon. Остальные правки сохранятся только в локальной папке.')
  if(origins) {
    add(details,'small','Обе стороны сравниваются с последней общей версией. Минус означает удаление, плюс — добавление.')
    group(details,'mine','Твои правки',origins.mine,sync.push)
    group(details,'theirs','Правки в Polygon',origins.theirs)
  } else add(details,'p','Нет общей версии для этой папки, ключа и ID. Для каждого различия выберите вариант.').className='blocked'
  add(details,'h3','Конфликты · '+conflicts.length)
  for(const {key,local,other} of conflicts) {
    const article=add(details,'article','')
    add(article,'b',labels[key])
    const sides=add(article,'div','')
    sides.className='sides'
    for(const [name,value] of [['В редакторе',local],['В Polygon',other]] as const) {
      const col=add(sides,'div','')
      add(col,'small',name)
      add(col,'pre',String(value)||'⟨пусто⟩')
    }
    choice(article,key,'Polygon')
  }
}

function showImpact(plan:Extract<Reply,{kind:'impact'}>) {
  const {push,server,disk,editor}=plan
  details.hidden=true
  impact.hidden=false
  impact.replaceChildren()
  const buttons=['back']
  if(!push) buttons.push('accept')
  else if(server.length) buttons.push('push')
  panelActions(push?'Push · Проверка перед отправкой':'Pull · Проверка перед сохранением',buttons)
  byId('accept').textContent='Pull в локальную папку'
  add(impact,'div',details.querySelector('.remote b')!.textContent!).className='remote'
  if(push) {
    add(impact,'p','В черновик Polygon попадут только отмеченные поля. Новая ревизия не создаётся.')
    const kept=Array.from(details.querySelectorAll<HTMLInputElement>('#mine input:not(:checked)'),el=>labels[el.value as keyof EditorFields])
    if(kept.length) add(impact,'p','Останутся только в папке — '+kept.join(', ')+'.')
  }
  else add(impact,'p','Сохранится объединённый результат. В Polygon ничего не отправится.')
  add(impact,'small','− Что исчезнет · + Что добавится')
  if(push) group(impact,'impactServer','Что поменяется в Polygon',server)
  group(impact,'impactDisk','Что поменяется на диске',disk)
  if(editor) group(impact,'impactEditor','Что поменяется в редакторе',editor)
}
