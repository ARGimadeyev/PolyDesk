import {contextBridge, ipcRenderer} from 'electron'

contextBridge.exposeInMainWorld('printView',{
  statement:()=>ipcRenderer.invoke('statement'),
  save:()=>ipcRenderer.invoke('pdf')
})
