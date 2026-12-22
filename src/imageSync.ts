import type {Fields} from './model'
import type {Book} from './book'
import {scanImages,readResources,saveResources,type Resources} from './resources'
import {type Polygon,type Remote,sameRemote} from './polygon'

export function references(parts:unknown[],strict=false){
  const names=new Set<string>()
  for(const text of parts) if(typeof text==='string'){
    const rest=scanImages(text,names)
    if(strict&&/\\includegraphics\b/.test(rest)) throw Error('Проверьте параметры изображения. Нужен PNG или JPEG из statement/resources без пути.')
  }
  if(names.size>250) throw Error('Слишком много изображений в условии.')
  return names
}
export function allImages(data:Fields,book?:Book){
  return references([...Object.values(data),...Object.values(book?.extra??{}),
    ...Object.values(book?.translations??{}).flatMap(t=>Object.values(t))])
}
export async function fetchImages(api:Pick<Polygon,'image'>,names:Set<string>,images:Resources=new Map()){
  let size=[...images.values()].reduce((s,b)=>s+b.length,0)
  for(const name of names){
    if(images.has(name)) continue
    const bytes=await api.image(name)
    size+=bytes.length
    if(size>64*1024**2||images.size>=250) throw Error('Общий лимит ресурсов — 250 файлов, 64 МиБ.')
    images.set(name,bytes)
  }
  return images
}

export async function repairImages(api:Polygon,root:string,names:Set<string>){
  if(!names.size) return 0
  const local=await readResources(root,names)
  const missing=new Set([...names].filter(n=>!local.has(n)))
  if(!missing.size) return 0
  const available=await api.imageNames()
  for(const name of missing) if(!available.has(name)) missing.delete(name)
  const images=await fetchImages(api,missing)
  await saveResources(root,images)
  return images.size
}

export async function pushImages(api:Pick<Polygon,'imageNames'|'image'|'addImage'|'read'>,remote:Remote,root:string,images:Resources){
  if(!images.size) return remote
  const current=await readResources(root,new Set(images.keys()))
  const existing=await api.imageNames()
  const pending:Resources=new Map()
  for(const [name,bytes] of images){
    if(!current.get(name)?.equals(bytes)) throw Error('Файл изменился после сравнения: '+name+'. Сравните заново.')
    if(!existing.has(name)) pending.set(name,bytes)
    else if(!(await api.image(name)).equals(bytes)) throw Error('В Polygon уже есть другое изображение '+name+'. Вставьте фото под новым именем.')
  }
  if(!pending.size) return remote
  if(!sameRemote(remote,await api.read())) throw Error('В Polygon уже есть новые правки. Сравните повторно.')
  try {
    for(const [name,bytes] of pending){
      await api.addImage(name,bytes)
      if(!(await api.image(name)).equals(bytes)) throw Error('Не удалось подтвердить содержимое '+name)
    }
    const after=await api.read()
    if(!sameRemote({...remote,modified:after.modified},after)) throw Error('Условие изменилось в Polygon.')
    return after
  } catch(e) {
    throw Error('Текст не отправлен. Часть изображений могла сохраниться в Polygon. Сравните заново. '+(e instanceof Error?e.message:''))
  }
}
