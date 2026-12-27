import {contextBridge, ipcRenderer} from 'electron'
import type {Request} from './workspace'

const actions=['texPackages','image','attach','transfer','tasks','task','chooseFolder','stash','taskDraft','cloud','package','remember','drafts','recover','new','open','sample','save','copy','auto','tests','export','zip','history','version','disk',
  'testHistory','checkpointTests','testVersion','restoreTests','testFolder','checkTests','testPair','saveTests','polygon','download','reviewPull','reviewPush','mapTests','compareTests','pullTests','updateTests','reviewTest','pushTest','accept','push','pushCommit','commit','forget']
contextBridge.exposeInMainWorld('desk', {
  run(action:string,request:Request) {
    if(!actions.includes(action)) throw Error('Неизвестная команда.')
    return ipcRenderer.invoke('project',action,request)
  },
  preview:(problem:import('./model').Problem)=>ipcRenderer.invoke('preview',problem),
  dirty: (value: string) => ipcRenderer.send('dirty',value)
})
