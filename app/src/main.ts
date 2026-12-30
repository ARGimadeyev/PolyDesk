import type {ChooseName} from './materials'
import {restoreTheme,theme} from './theme'
import {app, BrowserWindow, dialog, ipcMain, Menu} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Workspace, type Request} from './workspace'
import {showPreview} from './previewWindow'
const icon = join(__dirname, '../src/polydesk.png')
const index = join(__dirname, '../src/index.html')
const url = pathToFileURL(index).href
let win: BrowserWindow
let workspace: Workspace
let dirty='clean'
let busy = false

function canDiscard() {
  if(dirty==='clean') return true
  const draft=dirty==='draft'
  return dialog.showMessageBoxSync(win, {
    type:'question', message:draft?'Оставить сохранённый черновик?':'Остались несохранённые изменения',
    detail:draft?'Текст доступен в разделе «Черновики». В папку задачи эти правки ещё не записаны.':
      'Последние правки ещё не сохранены. Если продолжить, они могут потеряться.',
    buttons:['Вернуться в редактор',draft?'Оставить в черновиках':'Продолжить без сохранения'], defaultId:0, cancelId:0,
  }) === 1
}

function trusted(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame && e.senderFrame.url === url
}
// The ZIP reader can ask for a local basename while the project command is busy.
const chooseName:ChooseName=conflict=>new Promise(resolve=>{
  const sender=win.webContents
  function finish(name?:string){
    ipcMain.off('archive-name',reply)
    sender.off('render-process-gone',cancel)
    resolve(name)
  }
  function cancel(){finish()}
  function reply(e:Electron.IpcMainEvent,name:unknown){
    if(trusted(e)) finish(typeof name==='string'?name:undefined)
  }
  ipcMain.on('archive-name',reply)
  sender.once('render-process-gone',cancel)
  sender.send('archive-name',conflict)
})
ipcMain.handle('appearance',(e,value:unknown)=>{
  if(!trusted(e)) throw Error('Недоступно.')
  return theme(value)
})
ipcMain.handle('status',async e=>{
  if(!trusted(e)) return
  try {return await workspace.status()}
  catch(error){return {error:error instanceof Error?error.message:'Не удалось прочитать папку.'}}
})
let rendering=false
ipcMain.handle('preview', async (e, problem:import('./model').Problem) => {
  if(!trusted(e) || rendering) return
  rendering=true
  try {
    const pdf=await workspace.statement({...problem,title:problem.title.trim()?problem.title:'Новая задача'})
    if(!win.isDestroyed()) await showPreview(win,pdf,icon)
  } catch(e) {return e instanceof Error?e.message:'Не удалось открыть PDF.'}
  finally {rendering=false}
})
ipcMain.on('cancel-import',e=>{if(trusted(e)) workspace.cancelImport()})
ipcMain.on('dirty',(e, value) => { if (trusted(e)) dirty = value==='clean'||value==='draft'?value:'edited' })
ipcMain.handle('project', async (e, action:string, request:Request) => {
  if (!trusted(e) || busy) return {kind:'error',error:'Дождитесь завершения операции.'}
  busy=true
  try {
    const result=await workspace.handle(action,request)
    if(result?.kind==='state' && action!=='auto') dirty='recovery' in result?'draft':'clean'
    return result
  } catch(error) {
    const code=(error as NodeJS.ErrnoException | undefined)?.code
    let reason=error instanceof Error ? error.message : 'Не удалось выполнить операцию.'
    if(['save','copy','download','compareTests','mapTests','pullTests'].includes(action)) {
      if(code==='EACCES'||code==='EPERM') reason='Нет прав на запись в эту папку.'
      if(code==='EROFS') reason='Папка доступна только для чтения.'
      if(code==='ENOSPC'||code==='EDQUOT') reason='Недостаточно места для записи.'
    }
    return {kind:'error',error:reason}
  } finally {busy=false}
})

function createWindow() {
  win = new BrowserWindow({
    width:1160, height:780, minWidth:770, minHeight:530, title:'PolyDesk',
    icon, backgroundColor:'#ffffff', show:false,
    webPreferences:{preload:join(__dirname,'preload.js'), sandbox:true, contextIsolation:true, nodeIntegration:false}
  })
  workspace=new Workspace(win,canDiscard,chooseName)
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('before-input-event', (e, key) => {
    if ((key.control || key.meta) && key.key.toLowerCase() === 'r' || key.key === 'F5') e.preventDefault()
  })
  win.on('close', e => { if (busy || !canDiscard()) e.preventDefault() })
  win.once('ready-to-show', () => win.show())
  void win.loadFile(index)
}
app.whenReady().then(async () => {
  try {await restoreTheme()}
  catch {dialog.showErrorBox('Оформление','Не удалось прочитать настройку темы. Используется системная тема.')}
  app.dock?.setIcon(icon)
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{role:'appMenu'}, {role:'editMenu'}, {role:'windowMenu'}]) : null)
  createWindow()
})
app.on('window-all-closed', () => app.quit())
