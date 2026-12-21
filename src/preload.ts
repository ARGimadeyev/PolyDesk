import {contextBridge, ipcRenderer} from 'electron'
import type {Request} from './workspace'

const actions=['drafts','recover','new','open','sample','save','copy','auto','zip','history','version','disk',
  'polygon','download','reviewPull','reviewPush','accept','push','forget']
contextBridge.exposeInMainWorld('desk', {
  run(action:string,request:Request) {
    if(!actions.includes(action)) throw Error('Неизвестная команда.')
    return ipcRenderer.invoke('project',action,request)
  },
  dirty: (value: boolean) => ipcRenderer.send('dirty',value)
})
