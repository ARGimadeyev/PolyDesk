import {CreatedFiles} from './createdFiles'
import fs = require('node:fs/promises')
import {join} from 'node:path'
import {createHash} from 'node:crypto'

export type Resources=Map<string,Buffer>
export const imageName=/^(?!con\.|prn\.|aux\.|nul\.|com\d\.|lpt\d\.)[a-zA-Z0-9][a-zA-Z0-9_-]{0,90}\.(?:png|jpe?g)$/i
// File names are shared by PDF, archive and API. Never interpret TeX as a path.
export function scanImages(text:string,names:Set<string>){
  return text.replace(/\\includegraphics\s*(?:\[([^\[\]{}]*)\]\s*)?\{([^{}]+)\}/g,(all,opts:string|undefined,name:string)=>{
    if(!imageName.test(name)) return all
    names.add(name)
    if(opts?.split(',').some(opt=>!/^(?:keepaspectratio|(?:width|height)=(?:\d+(?:\.\d+)?(?:mm|cm|pt)|\d*\.?\d+\\(?:textwidth|linewidth))|scale=\d*\.?\d+|bb=-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3})$/.test(opt.trim()))) return all
    return ''
  })
}

export function checkImage(bytes:Buffer){
  if(bytes.length>16*1024**2) throw Error('Размер изображения превышает 16 МиБ.')
  if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'png'
  if(bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) return 'jpg'
  throw Error('Выберите PNG или JPEG.')
}
export async function readImage(file:string){
  const info=await fs.lstat(file)
  if(!info.isFile()||info.size>16*1024**2) throw Error('Выберите обычный файл PNG или JPEG до 16 МиБ.')
  const bytes=await fs.readFile(file)
  const ext=checkImage(bytes)
  const name='img-'+createHash('sha256').update(bytes).digest('hex').slice(0,20)+'.'+ext
  return {bytes,name,ext}
}
async function folder(root:string,create=false){
  const statement=join(root,'statement'),dir=join(statement,'resources')
  for(const path of [root,statement]) if(!(await fs.lstat(path)).isDirectory()) throw Error('Недопустимый путь к ресурсам.')
  if(create) await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
  const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e})
  if(!stat) return
  if(!stat.isDirectory()) throw Error('Папка ресурсов не должна быть ссылкой.')
  return dir
}
export async function readResources(root:string,names?:Set<string>){
  const images:Resources=new Map()
  const dir=await folder(root)
  if(!dir) return images
  let size=0
  for(const name of names??await fs.readdir(dir)){
    if(!imageName.test(name)) continue
    const image=await readImage(join(dir,name)).catch(e=>{if(e.code!=='ENOENT') throw e})
    if(!image) continue
    const {bytes}=image
    size+=bytes.length
    if(size>64*1024**2||images.size>=250) throw Error('Общий лимит ресурсов — 250 файлов, 64 МиБ.')
    images.set(name,bytes)
  }
  return images
}
export async function saveResources(root:string,images:Resources){
  if(!images.size) return
  const existing=await folder(root)
  const dir=existing??(await folder(root,true))!
  const owned=new CreatedFiles()
  async function rollback(){
    await owned.rollback()
    if(!existing) await fs.rmdir(dir).catch(()=>{})
  }
  try {
    for(const [name,bytes] of images){
      if(!imageName.test(name)) throw Error('Проверьте имя изображения.')
      checkImage(bytes)
      const path=join(dir,name)
      try {
        await owned.write(path,bytes)
      } catch(e) {
        if((e as NodeJS.ErrnoException).code!=='EEXIST'||!(await readImage(path)).bytes.equals(bytes))
          throw Error('Не удалось записать изображение '+name+'. Проверьте имя и права доступа.')
      }
    }
    return rollback
  } catch(e) {
    await rollback()
    throw e
  }
}
