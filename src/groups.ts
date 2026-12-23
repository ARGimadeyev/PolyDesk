function showGroups(data:Extract<Reply,{kind:'groups'}>,testId?:string,saved?:string){
  showPanel('Группы тестов · '+data.groups.length,[])
  const top=add(details,'div','')
  top.className='testTools'
  const back=add(top,'button','← К тестам')
  back.id='backToTests'
  back.onclick=()=>run('tests',testId)
  if(saved){
    const status=add(top,'span','Группа «'+saved+'» сохранена')
    status.setAttribute('role','status')
  }
  const form=add(details,'form','')
  form.className='groupForm'
  const label=add(form,'label','Новая группа')
  label.htmlFor='groupName'
  const input=add(form,'input','')
  input.id='groupName'
  input.placeholder='Название группы'
  input.autocomplete='off'
  input.required=true
  const submit=add(form,'button','Создать группу')
  submit.id='saveGroup'
  submit.className='primary'
  const cancel=add(form,'button','Отмена')
  cancel.id='cancelGroup'
  cancel.type='button'
  cancel.hidden=true
  let previous:string|undefined
  function edit(name?:string){
    notice('')
    previous=name
    label.textContent=name===undefined?'Новая группа':'Новое имя группы «'+name+'»'
    input.value=name??''
    submit.textContent=name===undefined?'Создать группу':'Сохранить'
    cancel.hidden=name===undefined
    input.focus()
    input.select()
  }
  cancel.onclick=()=>edit()
  form.onsubmit=e=>{
    e.preventDefault()
    void run('saveGroup',testId,{name:input.value,previous,revision:data.revision})
  }
  add(details,'small','Изменения сохраняются в tests/judging.xml. При переименовании обновятся ссылки тестов и зависимых групп.')
  if(!data.groups.length){
    add(details,'p','Групп пока нет. Новая группа создаётся без тестов.')
  } else {
    const table=add(details,'table','')
    table.className='groupTable'
    const head=table.createTHead().insertRow()
    for(const title of ['Группа','Тесты','Зависит от','']) add(head,'th',title).scope='col'
    const body=table.createTBody()
    for(const group of data.groups){
      const row=body.insertRow()
      row.className='groupRow'
      add(row,'th',group.name).scope='row'
      add(row,'td',group.tests.join(', ')||'—')
      add(row,'td',group.dependencies.join(', ')||'—')
      const rename=add(row.insertCell(),'button','Переименовать')
      rename.setAttribute('aria-label','Переименовать группу '+group.name)
      rename.onclick=()=>edit(group.name)
    }
  }
  input.focus()
}
