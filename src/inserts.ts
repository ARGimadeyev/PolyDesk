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
  const packages=byId('packagesDialog') as HTMLDialogElement
  const list=byId('packageList')
  byId('texPackages').onclick=async()=>{
    menu.hidePopover()
    if(pending||readOnly) return
    const reply=await window.desk.run('texPackages',{draft:draft()})
    if(reply?.kind!=='texPackages') return
    const current=texts.book?.packages??[]
    list.replaceChildren()
    for(const name of new Set([...current,...reply.names])){
      const label=add(list,'label','')
      const box=add(label,'input','')
      box.type='checkbox'
      box.value=name
      box.checked=current.includes(name)
      label.append(name)
      if(!reply.names.includes(name)){
        label.className='unsupported'
        label.append(' — не поддерживается')
      }
    }
    packages.showModal()
  }
  byId('cancelPackages').onclick=()=>packages.close()
  byId('applyPackages').onclick=()=>{
    const names=Array.from(list.querySelectorAll<HTMLInputElement>('input:checked'),el=>el.value)
    if(names.length) ensureBook().packages=names
    else if(texts.book) delete texts.book.packages
    packages.close()
    edited()
    textArea.focus()
  }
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
    // Polygon HTML rejects keepaspectratio. One limiting dimension preserves the ratio.
    const opts=['width='+w.valueAsNumber+'cm']
    if(h.value) {
      const height='height='+h.valueAsNumber+'cm'
      if(!field('keepRatio').checked) opts.push(height)
      else {
        const image=byId('photo') as HTMLImageElement
        if(!image.naturalWidth||!image.naturalHeight) return notice('Не удалось определить размеры изображения.')
        if(w.valueAsNumber*image.naturalHeight>h.valueAsNumber*image.naturalWidth) opts[0]=height
      }
    }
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
