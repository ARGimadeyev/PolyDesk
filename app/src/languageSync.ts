import {basic,optional,validateBook,languageDir,type Book,type Translation,type Extra} from './book'
import {diffLines} from 'diff'

const empty=():Book=>({primary:'russian',extra:{},translations:{}})
const clean=(s:string)=>s.replace(/\r\n/g,'\n')
export function remoteBook(languages:Record<string,Record<string,string>>){
  const book=empty()
  for(const [lang,t] of Object.entries(languages)){
    languageDir(lang)
    const extra:Extra={}
    for(const k of optional) if(typeof t[k]==='string'&&(t[k]||k==='scoring')) extra[k]=clean(t[k])
    if(lang==='russian') book.extra=extra
    else book.translations[lang]={title:t.name,legend:clean(t.legend??''),input:clean(t.input??''),
      output:clean(t.output??''),notes:clean(t.notes??''),...extra}
  }
  validateBook(book)
  return book
}
type Part={lang:string;key:keyof Translation;value:string}
function parts(book?:Book){
  const map=new Map<string,Part>()
  if(!book) return map
  function item(lang:string,key:keyof Translation,value?:string){
    if(value===undefined||(!value&&(key==='interaction'||key==='tutorial'))) return
    map.set(lang+'.'+key,{lang,key,value})
  }
  for(const key of optional) item('russian',key,book.extra[key])
  for(const [lang,t] of Object.entries(book.translations))
    for(const key of ['title',...basic,...optional] as const) item(lang,key,t[key])
  return map
}
export function languageChanges(a?:Book,b?:Book){
  const before=parts(a),changes=[]
  for(const [id,part] of parts(b)){
    const old=before.get(id)?.value
    if(old===part.value) continue
    const left=old===undefined?'⟨нет раздела⟩':old||'⟨пусто⟩'
    const right=part.value||'⟨пусто⟩'
    const lines=diffLines(left+'\n',right+'\n',{timeout:80,maxEditLength:1000})??
      [{removed:true,value:left},{added:true,value:right}]
    changes.push({id,...part,lines})
  }
  return changes
}
export type LanguageChange=ReturnType<typeof languageChanges>[number]
export function languageDiff(base:Book|undefined,local:Book|undefined,remote:Book|undefined){
  const mine=languageChanges(base,local)
  const theirs=languageChanges(base,remote)
  const conflicts=theirs.filter(t=>mine.some(m=>t.id===m.id&&t.value!==m.value))
  const current=parts(remote)
  const removed=[...parts(base).keys()].filter(id=>!current.has(id))
  return {mine,theirs,conflicts,removed}
}
export function incomingLanguages(diff:ReturnType<typeof languageDiff>,choices:import('./versions').Choices){
  const conflicts=new Set(diff.conflicts.map(c=>c.id))
  const incoming:LanguageChange[]=[]
  for(const entry of diff.theirs){
    if(!conflicts.has(entry.id)){incoming.push(entry);continue}
    const choice=choices[entry.id]
    if(choice==='local') continue
    if(choice==='other') incoming.push(entry)
    else if(choice&&typeof choice.text==='string') incoming.push({...entry,value:choice.text})
    else throw Error('Выберите вариант раздела '+entry.id)
  }
  return incoming
}
export function resolveLanguages(book:Book|undefined,changes:LanguageChange[]){
  const result=book?structuredClone(book):empty()
  for(const {lang,key,value} of changes){
    if(lang==='russian') Object.assign(result.extra,{[key]:value})
    else {
      const t=result.translations[lang]??={title:'',legend:'',input:'',output:'',notes:''}
      t[key]=value
    }
  }
  validateBook(result)
  return result
}
