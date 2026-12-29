import {checkPackages} from './texPackages'
import type {Problem,Fields} from './model'

export const basic=['legend','input','output','notes'] as const
export const optional=['scoring','interaction','tutorial'] as const
export type Extra=Partial<Record<typeof optional[number],string>>
export type Translation=Pick<Fields,'title'|typeof basic[number]> & Extra
export type Book={primary:string;packages?:string[];extra:Extra;translations:Record<string,Translation>}
export type Layout={primary:string;packages?:string[];languages:Record<string,string[]>}
export function languageDir(lang:string){
  if(!/^[a-z][a-z0-9_-]{1,39}$/.test(lang)||/^(ru|en|resources|con|aux|nul|prn|com\d|lpt\d|constructor)$/.test(lang))
    throw Error('Недопустимый язык условия: '+lang)
  return 'statement/'+(lang==='russian'?'ru':lang==='english'?'en':lang)
}
export function validateBook(b:Book){
  checkPackages(b.packages)
  languageDir(b.primary)
  const list=Object.entries(b.translations)
  if(list.length>63||Object.hasOwn(b.translations,b.primary)) throw Error('Проверьте список языков.')
  for(const [lang,t] of list){
    languageDir(lang)
    if(typeof t.title!=='string'||!t.title.trim()||/[\r\n]/.test(t.title)||basic.some(k=>typeof t[k]!=='string'))
      throw Error('Проверьте название и разделы перевода '+lang+'.')
  }
  for(const e of [b.extra,...Object.values(b.translations)])
    for(const k of optional) if(e[k]!==undefined&&typeof e[k]!=='string') throw Error('Некорректный раздел '+k)
}
export function layout(book?:Book):Layout|undefined {
  if(!book) return
  validateBook(book)
  const languages:Record<string,string[]>={}
  for(const [lang,t] of Object.entries({[book.primary]:book.extra,...book.translations}))
    languages[lang]=optional.filter(k=>t[k]!==undefined)
  return {primary:book.primary,languages,...(book.packages?.length&&{packages:book.packages})}
}
export function bookTemplate(description:Layout):Book {
  const {primary,languages}=description
  if(!Object.hasOwn(languages,primary)||Object.keys(languages).length>64) throw Error('Проверьте языки проекта.')
  const book:Book={primary,extra:{},translations:{}}
  if(description.packages!==undefined) book.packages=description.packages
  for(const [lang,names] of Object.entries(languages)){
    languageDir(lang)
    if(!Array.isArray(names)||names.some(k=>!optional.some(x=>x===k))) throw Error('Неизвестный раздел условия.')
    const extra=Object.fromEntries(names.map(k=>[k,'']))
    if(lang===primary) book.extra=extra
    else book.translations[lang]={title:'',legend:'',input:'',output:'',notes:'',...extra}
  }
  return book
}

// All file names are derived from validated keys. No paths come from a manifest.
export function walkTexts(p:Problem,visit:(file:string,obj:Translation|Extra,key:keyof Translation)=>void) {
  function walk(lang:string,t:Translation,extra:Extra,primary:boolean){
    const dir=languageDir(lang)+'/'
    if(!primary) visit(dir+'name.tex',t,'title')
    for(const k of basic) visit(dir+k+'.tex',t,k)
    for(const k of optional) if(extra[k]!==undefined) visit(dir+k+'.tex',extra,k)
  }
  walk(p.book?.primary??'russian',p,p.book?.extra??{},true)
  for(const [lang,t] of Object.entries(p.book?.translations??{})) walk(lang,t,t,false)
}
export function textFiles(p:Problem) {
  if(p.book) validateBook(p.book)
  const files=new Map<string,string>()
  walkTexts(p,(file,obj,k)=>files.set(file,(obj as Translation)[k]!.replace(/\r\n/g,'\n')))
  return files
}
export function primaryText(p:Problem):Translation{
  const fallback=p.printSections
  const extra=p.book?.extra??{...(fallback?.scoring?{scoring:fallback.scoring}:{}),...(fallback?.interaction?{interaction:fallback.interaction}:{})}
  return {title:p.title,legend:p.legend,input:p.input,output:p.output,notes:p.notes,...extra}
}
