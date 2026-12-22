let removeKey:'notes'|keyof import('./book').Extra='notes'
function removeSection(){
  const key=removeKey
  if(readOnly||pending) return
  if(key==='notes'){
    languageText().notes=''
    visibleNotes.delete(lang)
  }else if(lang===primary()) delete ensureBook().extra[key]
  else delete languageText()[key]
  refreshTabs()
  selectTab(active===key?'legend':active)
  edited()
  textArea.focus()
}

function insertCode(code:string){
  textArea.setRangeText(code,textArea.selectionStart,textArea.selectionEnd,'end')
  writeSection(active,textArea.value)
  textArea.focus()
  edited()
}
function setupInserts(){
  const remove=byId('removeDialog') as HTMLDialogElement
  const menu=byId('inlineMenu')
  const photo=byId('imageDialog') as HTMLDialogElement
  for(const key of ['notes',...extras] as const){
    byId('remove-'+key).onclick=()=>{
      removeKey=key
      if(!sectionText(key)) return removeSection()
      byId('removeHeading').textContent='Удалить раздел «'+labels[key]+'»?'
      remove.showModal()
    }
  }
  byId('confirmRemove').onclick=()=>{remove.close();removeSection()}
  byId('cancelRemove').onclick=()=>remove.close()
  byId('image').onclick=async()=>{
    menu.hidePopover()
    if(pending||readOnly) return
    const reply=await window.desk.run('image',{draft:draft()})
    if(reply?.kind==='error') return notice(reply.error)
    if(reply?.kind!=='image') return
    ;(byId('photo') as HTMLImageElement).src=reply.preview
    byId('imageTitle').textContent=reply.label
    byId('saveImageNote').hidden=linked()
    field('imageWidth').value='6'
    field('imageHeight').value=''
    field('keepRatio').checked=true
    field('centerImage').checked=false
    photo.showModal()
  }
  byId('cancelImage').onclick=()=>photo.close()
  byId('makeImage').onclick=async()=>{
    const w=field('imageWidth'),h=field('imageHeight')
    if(!w.reportValidity()||!h.reportValidity()) return
    const opts=[w.value?'width='+w.valueAsNumber+'cm':'',h.value?'height='+h.valueAsNumber+'cm':'',
      field('keepRatio').checked?'keepaspectratio':''].filter(Boolean)
    const start=textArea.selectionStart,end=textArea.selectionEnd
    photo.close()
    if(!linked()) await run('save')
    if(!linked()) return
    await autoSaving
    if(pending) return
    const reply=await window.desk.run('attach',{draft:draft()})
    if(reply?.kind==='error') return notice(reply.error)
    if(reply?.kind!=='attached') return
    textArea.setSelectionRange(start,end)
    const code='\\includegraphics['+opts.join(',')+']{'+reply.name+'}'
    insertCode(field('centerImage').checked?'\n\\begin{center}\n'+code+'\n\\end{center}\n':code)
  }
}
