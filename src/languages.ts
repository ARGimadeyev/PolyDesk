type TranslationText=import('./book').Translation
const extras=['scoring','interaction','tutorial'] as const
const langLabels:Record<string,string>={russian:'Русский',english:'English',ukrainian:'Українська',kazakh:'Қазақша'}
let lang='russian'
let visibleNotes=new Set<string>()
function primary(){return texts.book?.primary??'russian'}
function languageText():TranslationText{return lang===primary()?texts:texts.book!.translations[lang]}
function extrasOfLanguage(){
  if(lang!==primary()) return languageText()
  if(texts.book) return texts.book.extra
  const p=texts.printSections
  return {...(p?.scoring?{scoring:p.scoring}:{}),...(p?.interaction?{interaction:p.interaction}:{})}
}
function ensureBook(){
  return texts.book??={primary:primary(),extra:extrasOfLanguage(),translations:{}}
}
function sectionText(key:Section){
  return key==='scoring'||key==='tutorial'||key==='interaction'?extrasOfLanguage()[key]??'':languageText()[key]
}
function writeSection(key:Section,value:string){
  if(key==='scoring'||key==='tutorial'||key==='interaction'){
    const extra=lang===primary()?ensureBook().extra:languageText()
    extra[key]=value
  }else languageText()[key]=value
}
function refreshTabs(){
  for(const key of ['notes',...extras] as const){
    const show=key==='notes'?!!languageText().notes||visibleNotes.has(lang):extrasOfLanguage()[key]!==undefined
    byId(key).hidden=!show
    byId('remove-'+key).hidden=readOnly||!show
    byId('add-'+key).hidden=show
  }
  byId('insert').hidden=readOnly||['notes',...extras].every(key=>!byId(key).hidden)
  byId('inlineInsert').hidden=readOnly
}
function switchLanguage(next:string,section:Section='legend'){
  const select=byId('language') as HTMLSelectElement
  const all=[primary(),...Object.keys(texts.book?.translations??{})]
  lang=all.includes(next)?next:primary()
  select.replaceChildren()
  for(const name of all) select.add(new Option(langLabels[name]??name,name))
  if(!readOnly && all.length<64) select.add(new Option('Добавить язык…','+'))
  if(!readOnly && lang!==primary()) select.add(new Option('Удалить перевод…','-'))
  select.value=lang
  titleField.value=languageText().title
  refreshTabs()
  selectTab(byId(section).hidden?'legend':section)
}
function previewData(){
  const data=draft()
  const t=languageText()
  const extra=extrasOfLanguage()
  return {...data,legend:t.legend,input:t.input,output:t.output,notes:t.notes,title:titleField.value,book:{primary:lang,extra,translations:{},packages:data.book?.packages},
    tutorialPreview:active==='tutorial'&&!byId('editor').hidden}
}
function setupLanguages(){
  const select=byId('language') as HTMLSelectElement
  const dialog=byId('languageDialog') as HTMLDialogElement
  const menu=byId('insertMenu')
  const name=field('languageName')
  select.onchange=()=>{
    if(select.value!=='+'&&select.value!=='-') return switchLanguage(select.value)
    const remove=select.value==='-'
    select.value=lang
    name.value=remove?lang:!texts.book?.translations.english&&primary()!=='english'?'english':''
    name.readOnly=remove
    byId('langHeading').textContent=remove?'Удалить перевод и его разделы?':'Добавить язык'
    byId('createLanguage').textContent=remove?'Удалить':'Добавить'
    byId('langError').textContent=''
    dialog.showModal()
    name.select()
  }
  byId('cancelLanguage').onclick=()=>dialog.close()
  byId('createLanguage').onclick=()=>{
    const value=name.value.trim().toLowerCase()
    if(name.readOnly){
      if(lang===primary()) return
      delete texts.book!.translations[lang]
      visibleNotes.delete(lang)
      switchLanguage(primary())
    }else{
      if(!/^[a-z][a-z0-9_-]{1,39}$/.test(value)||/^(ru|en|resources|con|aux|nul|prn|com\d|lpt\d|constructor)$/.test(value)
        ||value===primary()||texts.book?.translations[value]){
        byId('langError').textContent='Укажите новый язык латиницей, например english.'
        return
      }
      ensureBook().translations[value]={title:texts.title,legend:'',input:'',output:'',notes:''}
      switchLanguage(value)
    }
    dialog.close()
    titleField.select()
    edited()
  }
  for(const key of ['notes',...extras] as const){
    byId(key).onclick=()=>selectTab(key)
    byId('add-'+key).onclick=()=>{
      menu.hidePopover()
      if(key==='notes') visibleNotes.add(lang)
      else writeSection(key,'')
      refreshTabs()
      selectTab(key)
      textArea.focus()
      edited()
    }
  }
  byId('table').onclick=()=>{
    byId('inlineMenu').hidePopover()
    ;(byId('tableDialog') as HTMLDialogElement).showModal()
  }
  byId('cancelTable').onclick=()=>(byId('tableDialog') as HTMLDialogElement).close()
  byId('makeTable').onclick=()=>{
    for(const id of ['rows','cols']) if(!field(id).reportValidity()) return
    const n=field('rows').valueAsNumber,m=field('cols').valueAsNumber
    const row=Array(m).fill(' ').join('&')+'\\\\ \\hline'
    const code=['\\begin{center}','\\begin{tabular}{|'+'c|'.repeat(m)+'}','\\hline',
      ...Array(n).fill(row),'\\end{tabular}','\\end{center}'].join('\n')
    ;(byId('tableDialog') as HTMLDialogElement).close()
    insertCode(code)
  }
}
