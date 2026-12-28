type TestData=Extract<Reply,{kind:'tests'}>
type Sheet=NonNullable<TestData['sheet']>
type TestRow=Sheet['rows'][number]
let testSheet:Sheet|undefined,testsDirty=false
let testData:TestData|undefined,groupMode=false
const selectedTests=new Set<TestRow>()

function clearTestPage(){
  testData=testSheet=undefined
  testsDirty=groupMode=false
  selectedTests.clear()
  byId('testPage').replaceChildren()
}
function openTestPage(){
  byId('filePage').hidden=true
  byId('files').classList.remove('selected')
  byId('testPage').hidden=false
  byId('statementPage').hidden=true
  for(const key of ['statement','examples','tests']) byId(key).classList.toggle('selected',key==='tests')
  navigationState()
}
function showTestPage(data:TestData,saved:boolean,refresh=false){
  const keepGroups=(saved||refresh)&&groupMode
  clearTestPage()
  testData=data
  testSheet=data.sheet
  groupMode=keepGroups&&!!testSheet
  openTestPage()
  drawTests()
  if(saved) byId('sheetStatus').textContent='Сохранено в папке задачи'
}
function touchTests(redraw=false){
  serverMessage=''
  testsDirty=true
  notice('')
  if(redraw) drawTests()
  field('checkTests').disabled=true
  field('testHistory').disabled=true
  byId('testAudit')?.remove()
  byId('resetTests').textContent='Отменить правки'
  byId('sheetStatus').textContent='Изменения попадут в файлы при сохранении'
  update()
}
function testButton(parent:HTMLElement,label:string,click:()=>void,id?:string){
  const button=add(parent,'button',label)
  button.type='button'
  if(id) button.id=id
  button.onclick=click
  return button
}
function testField(parent:HTMLElement,label:string,value:string,change:(text:string)=>void){
  const input=add(parent,'input','')
  input.setAttribute('aria-label',label)
  input.value=value
  input.autocomplete='off'
  input.oninput=()=>change(input.value)
  return input
}
function scoreField(parent:HTMLElement,label:string,data:{points:string}){
  const el=testField(parent,label,data.points,v=>{data.points=v.replace(',','.');touchTests()})
  el.inputMode='decimal'
  el.placeholder='—'
  el.className='score'
}
function testSelect(parent:HTMLElement,label:string,options:string[][],value:string,change:(v:string)=>void){
  const select=add(parent,'select','')
  select.setAttribute('aria-label',label)
  for(const [key,name] of options) select.add(new Option(name,key))
  if(!options.some(([k])=>k===value)) select.add(new Option(value,value))
  select.value=value
  select.onchange=()=>change(select.value)
  return select
}
function testCheck(parent:HTMLElement,label:string,checked:boolean,change:(v:boolean)=>void){
  const box=add(parent,'input','')
  box.type='checkbox'
  box.checked=checked
  box.setAttribute('aria-label',label)
  box.onchange=()=>change(box.checked)
  return box
}
function testGrid(parent:HTMLElement,titles:string[]){
  const wrap=add(parent,'div','')
  wrap.className='sheetScroll'
  const table=add(wrap,'table','')
  const head=table.createTHead().insertRow()
  for(const title of titles) add(head,'th',title).scope='col'
  return {head,body:table.createTBody()}
}
function orderControls<T>(parent:HTMLElement,items:T[],index:number,label:string){
  const box=add(parent,'div','')
  box.className='rowActions'
  for(const step of [-1,1]){
    const target=index+step
    const action=(step===-1?'Поднять ':'Опустить ')+label
    const b=testButton(box,step===-1?'↑':'↓',()=>{
      items.splice(target,0,...items.splice(index,1))
      touchTests(true)
    })
    b.setAttribute('aria-label',action)
    b.title=action
    b.disabled=target<0||target>=items.length
  }
  return box
}

function drawTests(){
  const data=testData!,sheet=testSheet
  const page=byId('testPage')
  const scroll=page.querySelector('.sheetScroll')?.scrollTop??0
  page.replaceChildren()
  const top=add(page,'div','')
  top.className='sheetTop'
  add(top,'h1','Тесты')
  const options=add(top,'button','Действия ▾')
  options.id='testOptions'
  options.setAttribute('popovertarget','testMenu')
  const menu=add(top,'div','')
  menu.id='testMenu'
  menu.className='menu'
  menu.popover='auto'
  const tabs=add(top,'nav','')
  testButton(tabs,'Тесты · '+(sheet?.rows.length??data.ids.length),()=>{groupMode=false;drawTests()},'backToTests').classList.toggle('selected',!groupMode)
  if(sheet) testButton(tabs,'Группы · '+sheet.groups.length,()=>{groupMode=true;drawTests()},'testGroups').classList.toggle('selected',groupMode)
  testButton(tabs,'Примеры · '+exampleRows.length,()=>showExamples(true),'testExamples')
  const check=testButton(top,'Проверить набор',()=>run('checkTests'),'checkTests')
  check.className='primary'
  check.disabled=testsDirty||!sheet
  testButton(menu,'История набора',()=>run('testHistory'),'testHistory').disabled=testsDirty
  testButton(menu,'Открыть папку',()=>run('testFolder'),'openTestFolder')
  testButton(menu,testsDirty?'Отменить правки':'Обновить',()=>run('tests','reset'),'resetTests')
  const status=add(page,'div',testsDirty?'Изменения попадут в файлы при сохранении':'Входы и ответы редактируются в файлах. При возврате из IDE файлы обновляются автоматически.')
  status.id='sheetStatus'
  status.setAttribute('role','status')
  if(data.warnings.length){
    const warnings=add(page,'div','')
    warnings.className='blocked testWarnings'
    for(const warning of data.warnings) add(warnings,'div',warning)
  }
  if(groupMode&&sheet) drawGroups(page,sheet)
  else {
    if(sheet) drawRows(page,sheet)
    if(data.ids.length){
      const preview=add(page,'div','')
      preview.id='pairPreview'
      renderTestPair(data.id,data.pair!)
    }else if(!sheet) add(page,'p','Нет входных файлов. Проверьте папку tests.')
  }
  const grid=page.querySelector('.sheetScroll')
  if(grid) grid.scrollTop=scroll
}
function testReport(){
  byId('testAudit')?.remove()
  const box=document.createElement('section')
  box.id='testAudit'
  box.className='testWarnings'
  box.setAttribute('role','status')
  const bar=add(box,'div','')
  bar.className='sheetBar'
  byId('sheetStatus').after(box)
  return {box,bar}
}
function showTestHistory(result:Extract<Reply,{kind:'testHistory'|'testVersion'}>){
  const {box,bar}=testReport()
  if(result.kind==='testHistory'){
    add(bar,'b','История набора')
    testButton(bar,'Сохранить снимок',()=>run('checkpointTests'),'checkpointTests')
    testButton(bar,'Закрыть',()=>box.remove())
    add(box,'div','Последние 20 снимков тестов, judging.xml и примеров на этом устройстве. Восстановление не меняет Polygon.')
    for(const row of result.list){
      const label=new Date(row.time).toLocaleString('ru')+' · Сравнить'
      testButton(add(box,'div',''),label,()=>run('testVersion',row.id)).className='testVersion'
    }
    return
  }
  add(bar,'b','Изменения при восстановлении')
  testButton(bar,'К списку',()=>run('testHistory'))
  testButton(bar,'Отмена',()=>box.remove())
  const {added,changed,removed}=result
  if(result.exampleChanges){
    add(box,'pre',result.exampleDiff.join('\n'))
    const label=add(box,'label','')
    const choice=add(label,'input','')
    choice.id='restoreExamples'
    choice.type='checkbox'
    add(label,'span','Также заменить все примеры условия из снимка ('+result.priorCount+' → '+result.exampleCount+'). Без отметки примеры сохранятся.')
  }else if(result.exampleCount===undefined) add(box,'div','В старом снимке нет примеров условия.')
  if(!added.length&&!changed.length&&!removed.length&&!result.exampleChanges){
    add(box,'div','Снимок совпадает с файлами на диске.')
    return
  }
  if(added.length) add(box,'div','Добавить: '+added.join(', '))
  if(changed.length) add(box,'div','Заменить: '+changed.join(', '))
  if(removed.length) add(box,'div','Удалить: '+removed.join(', ')).className='danger'
  add(box,'div','Перед заменой текущие файлы сохранятся в истории.')
  testButton(box,'Восстановить набор',()=>run('restoreTests',result.id),'restoreTests')
}
function showTestAudit(result:Extract<Reply,{kind:'testAudit'}>){
  const {box,bar}=testReport()
  add(bar,'b','Проверено тестов: '+result.count)
  testButton(bar,'Закрыть отчёт',()=>box.remove())
  for(const warning of result.warnings) add(box,'div',warning).className='danger'
  if(result.samples.length) add(box,'div','Входы по порядку примеров в XML: '+result.samples.join(', ')+'. Вывод условия и .a проверяются отдельно вручную.')
  add(box,'div',result.revision===undefined?'Нет снимка импорта по ID. Проверены локальные файлы.':
    'Изменения относительно пакета r'+result.revision+': '+result.differences.length+'.')
  for(const line of result.differences) add(box,'div',line)
}
function renderTestPair(id:string,pair:NonNullable<TestData['pair']>){
  const preview=byId('pairPreview')
  const data=testData!
  data.id=id
  data.pair=pair
  preview.replaceChildren()
  const bar=add(preview,'div','')
  bar.className='sheetBar'
  testSelect(bar,'Номер теста',data.ids.map(n=>[n,'Файл '+n]),id,n=>run('testPair',n))
  add(bar,'span','Просмотр файлов до сохранения · tests/'+id+' и '+id+'.a')
  const cols=add(preview,'div','')
  cols.className='fileColumns'
  for(const [key,label] of [['input','Ввод'],['answer','Ответ']] as const){
    const file=pair[key]
    const col=add(cols,'div','')
    const heading=add(col,'div','')
    heading.className='sheetBar pageControls'
    add(heading,'b',label)
    if(file&&file.pages>1){
      const jump=(page:number)=>run('testPair',id,{input:pair.input.page,answer:pair.answer?.page??0,[key]:page})
      const arrow=(direction:number)=>{
        const target=file.page+direction
        const button=testButton(heading,direction<0?'←':'→',()=>jump(target))
        button.title=label+': '+(direction<0?'предыдущая':'следующая')+' страница'
        button.setAttribute('aria-label',button.title)
        button.disabled=target<0||target>=file.pages
      }
      arrow(-1)
      const number=add(heading,'input','')
      number.type='number'
      number.min='1'
      number.max=String(file.pages)
      number.value=String(file.page+1)
      number.setAttribute('aria-label',label+': страница')
      number.onkeydown=e=>{
        if(e.key==='Enter'&&number.reportValidity()&&number.value) jump(number.valueAsNumber-1)
      }
      number.onblur=()=>{number.value=String(file.page+1)}
      add(heading,'span','из '+file.pages)
      arrow(1)
    }
    add(col,'pre',file?file.text||'⟨пустой файл⟩':'Файл ответа отсутствует').className='testText'
  }
}

function drawRows(page:HTMLElement,sheet:Sheet){
  const {rows,groups}=sheet
  const bar=add(page,'div','')
  bar.className='sheetBar'
  testButton(bar,'+ Добавить тест',()=>{
    rows.push({id:'',method:'manual',group:'',points:'',sample:false,description:'',cmd:''})
    touchTests(true)
    byId('sheetStatus').textContent='После сохранения заполните новый пустой вход в своём редакторе.'
    page.querySelector('tbody tr:last-child')?.scrollIntoView({block:'nearest'})
  },'addTest').className='primary'
  if(!rows.length){add(page,'p','Добавьте тест или создайте вход 01 и ответ 01.a в папке tests.');return}
  const groupOptions=groups.map(g=>[g.name,g.name])
  const bulk=add(bar,'div','')
  bulk.className='sheetBar bulk'
  const amount=add(bulk,'b','')
  const group=testSelect(bulk,'Группа выбранных тестов',[['','Группа'],...groupOptions],'',()=>{})
  group.id='bulkGroup'
  group.add(new Option('Без группы',''))
  const points=testField(bulk,'Баллы выбранных тестов','',()=>{})
  points.placeholder='Баллы'
  points.className='score'
  const clear=add(bulk,'label','Снять баллы')
  const clearPoints=testCheck(clear,'Снять баллы',false,v=>{points.disabled=v})
  testButton(bulk,'Применить',()=>{
    for(const row of selectedTests){
      if(group.selectedIndex>0) row.group=group.value
      if(clearPoints.checked||points.value) row.points=clearPoints.checked?'':points.value.replace(',','.')
    }
    selectedTests.clear()
    touchTests(true)
  },'applyTests')
  const {head,body}=testGrid(page,['','№','Файл','Способ / команда','Группа','Баллы','Пример','Порядок'])
  const boxes:HTMLInputElement[]=[]
  function refresh(){
    bulk.hidden=!selectedTests.size
    amount.textContent='Выбрано '+selectedTests.size
    all.checked=selectedTests.size===rows.length
    all.indeterminate=!!selectedTests.size&&!all.checked
  }
  const all=testCheck(head.cells[0],'Выбрать все тесты',false,on=>{
    selectedTests.clear()
    rows.forEach((r,i)=>{if(on) selectedTests.add(r);boxes[i].checked=on})
    refresh()
  })
  rows.forEach((row,i)=>{
    const tr=body.insertRow()
    const label=row.id||'новый '+(i+1)
    boxes.push(testCheck(tr.insertCell(),'Выбрать тест '+label,selectedTests.has(row),on=>{
      if(on) selectedTests.add(row)
      else selectedTests.delete(row)
      refresh()
    }))
    add(tr,'th',String(i+1)).scope='row'
    const file=tr.insertCell()
    if(row.id) testButton(file,row.id,()=>run('testPair',row.id)).title='Показать вход и ответ'
    else file.textContent='Новый'
    const info=tr.insertCell()
    const cmd=testField(info,'Команда теста '+label,row.cmd,v=>{row.cmd=v;row.method=v?'generated':'manual';touchTests()})
    cmd.placeholder='Ручной'
    cmd.title='Команда генерации. Для ручного теста оставьте пустой. Команды не запускаются.'
    testSelect(tr.insertCell(),'Группа теста '+label,[['','—'],...groupOptions],row.group,v=>{row.group=v;touchTests()})
    scoreField(tr.insertCell(),'Баллы теста '+label,row)
    testCheck(tr.insertCell(),'Пример '+label,row.sample,v=>{row.sample=v;touchTests()}).title='При сохранении добавит или уберёт пару в условии. Проверьте текст во вкладке «Примеры».'
    const actions=orderControls(tr.insertCell(),rows,i,'тест '+label)
    const more=testButton(actions,'…',()=>{
      const next=tr.nextElementSibling
      if(next?.classList.contains('rowDetail')){next.remove();return}
      const extra=body.insertRow(tr.sectionRowIndex+1)
      extra.className='rowDetail'
      const cell=extra.insertCell()
      cell.colSpan=8
      const line=add(cell,'div','')
      line.className='sheetBar'
      add(line,'span','Описание')
      testField(line,'Описание теста '+label,row.description,v=>{row.description=v;touchTests()})
      const log=add(cell,'label','Журнал взаимодействия для условия')
      const area=add(log,'textarea','')
      area.value=row.display?.log??''
      area.oninput=()=>{row.display={...row.display,log:area.value};touchTests()}
      testCheck(cell,'Проверять ввод и вывод '+label,row.display?.verify??false,v=>{
        row.display={...row.display,verify:v};touchTests()
      })
      add(cell,'span',' Проверять ввод и вывод для условия')
      add(line,'span','На позицию')
      const pos=testField(line,'Новая позиция '+label,String(i+1),()=>{})
      pos.className='score'
      testButton(line,'Переместить',()=>{
        const n=Number(pos.value)
        if(!Number.isInteger(n)||n<1||n>rows.length){notice('Введите номер от 1 до '+rows.length+'.');return}
        rows.splice(n-1,0,...rows.splice(i,1))
        touchTests(true)
      })
      testButton(line,'Исключить',()=>{
        if(row.id&&!confirm('Исключить тест '+row.id+(row.group?' из группы «'+row.group+'»':'')+
          (row.sample?' с отметкой примера':'')+'? После сохранения пара останется в tests/excluded-… Остальные файлы будут перенумерованы.')) return
        rows.splice(i,1)
        selectedTests.delete(row)
        touchTests(true)
      }).className='danger'
    })
    more.setAttribute('aria-label','Свойства теста '+label)
    more.title='Описание, перемещение и исключение'
  })
  refresh()
}

function drawGroups(page:HTMLElement,sheet:Sheet){
  const {groups,rows}=sheet
  const form=add(page,'form','')
  form.className='sheetBar groupForm'
  const input=testField(form,'Имя группы','',()=>{})
  input.id='groupName'
  input.placeholder='Имя новой группы'
  input.required=true
  const submit=add(form,'button','Создать группу')
  submit.id='saveGroup'
  submit.className='primary'
  let editing:Sheet['groups'][number]|undefined
  const cancel=testButton(form,'Отмена',()=>{notice('');drawTests()},'cancelGroup')
  cancel.hidden=true
  form.onsubmit=e=>{
    e.preventDefault()
    const name=input.value.trim()
    if(!name){notice('Введите имя группы.');return}
    if(groups.some(g=>g!==editing&&g.name===name)){notice('Группа «'+name+'» уже существует.');return}
    if(editing){
      const old=editing.name
      for(const row of rows) if(row.group===old) row.group=name
      for(const g of groups) g.dependencies=g.dependencies.map(d=>d===old?name:d)
      editing.name=name
    }else groups.push({id:'',name,points:'',pointsPolicy:'each-test',feedbackPolicy:'complete',dependencies:[]})
    touchTests(true)
    field('groupName').focus()
  }
  if(!groups.length){add(page,'p','Создайте первую группу и назначьте её тестам.');return}
  const {body}=testGrid(page,['Группа','Тесты','Баллы','Начисление','Результат','Зависит от','Порядок'])
  for(const [i,g] of groups.entries()){
    const tr=body.insertRow()
    tr.className='groupRow'
    const title=add(tr,'th','')
    title.scope='row'
    add(title,'b',g.name)
    const rename=testButton(title,'Переименовать',()=>{
      editing=g
      input.value=g.name
      input.placeholder='Новое имя'
      submit.textContent='Переименовать'
      cancel.hidden=false
      input.focus()
      input.select()
    })
    rename.setAttribute('aria-label','Переименовать группу '+g.name)
    const members=rows.flatMap((r,n)=>r.group===g.name?[testData!.ids[n]??String(n+1)]:[])
    tr.insertCell().textContent=members.join(', ')||'—'
    scoreField(tr.insertCell(),'Баллы группы '+g.name,g)
    testSelect(tr.insertCell(),'Начисление группы '+g.name,[['each-test','За тест'],['complete-group','За группу']],g.pointsPolicy,v=>{g.pointsPolicy=v;touchTests()})
    testSelect(tr.insertCell(),'Обратная связь группы '+g.name,[['complete','Полный'],['icpc','Первая ошибка'],['points','Баллы'],['none','Скрыт']],g.feedbackPolicy,v=>{g.feedbackPolicy=v;touchTests()})
    const deps=tr.insertCell()
    if(groups.length===1) deps.textContent='—'
    for(const other of groups){
      if(other===g) continue
      const label=add(deps,'label','')
      testCheck(label,'Зависит от '+other.name,g.dependencies.includes(other.name),v=>{
        g.dependencies=v?[...g.dependencies,other.name]:g.dependencies.filter(n=>n!==other.name)
        touchTests()
      })
      label.append(other.name)
    }
    const actions=orderControls(tr.insertCell(),groups,i,'группу '+g.name)
    const remove=testButton(actions,'×',()=>{
      const affected=groups.filter(other=>other.dependencies.includes(g.name)).map(other=>other.name)
      if(!confirm('Удалить группу «'+g.name+'»? Без группы останутся тесты '+(members.join(', ')||'—')+
        '. Ссылки будут сняты у групп '+(affected.join(', ')||'—')+'. Файлы тестов сохранятся.')) return
      for(const row of rows) if(row.group===g.name) row.group=''
      for(const other of groups) other.dependencies=other.dependencies.filter(n=>n!==g.name)
      groups.splice(i,1)
      touchTests(true)
    })
    remove.setAttribute('aria-label','Удалить группу '+g.name)
    remove.title='Удалить группу'
  }
}
