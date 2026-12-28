import {nativeTheme,app} from 'electron'
import {join} from 'node:path'
import {load,store} from './versions'

const path=()=>join(app.getPath('userData'),'appearance.json')
function valid(value:unknown):value is 'system'|'light'|'dark'{
  return value==='system'||value==='light'||value==='dark'
}
export async function restoreTheme(){
  const theme:unknown=await load(path())
  if(theme===null) return
  if(!valid(theme)) throw Error('Настройка темы повреждена.')
  nativeTheme.themeSource=theme
}
export async function theme(value:unknown){
  if(value!==undefined){
    if(!valid(value)) throw Error('Неизвестное оформление.')
    await store(path(),value)
    nativeTheme.themeSource=value
  }
  return nativeTheme.themeSource
}
