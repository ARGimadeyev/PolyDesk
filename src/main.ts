import {app, BrowserWindow, dialog, ipcMain, Menu} from 'electron'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Workspace, type Request} from './workspace'
const index = join(__dirname, '../src/index.html')
const url = pathToFileURL(index).href
let win: BrowserWindow
let workspace: Workspace
let dirty = false
let busy = false

function canDiscard() {
  return !dirty || dialog.showMessageBoxSync(win, {
    type:'question', message:'Продолжить без сохранения?',
    detail:'Последние правки могут быть потеряны. Вернитесь в редактор, чтобы сохранить их в папке.',
    buttons:['Вернуться в редактор','Продолжить без сохранения'], defaultId:0, cancelId:0,
  }) === 1
}

function trusted(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame && e.senderFrame.url === url
}
ipcMain.on('dirty',(e, value) => { if (trusted(e)) dirty = value === true })
ipcMain.handle('project', async (e, action:string, request:Request) => {
  if (!trusted(e) || busy) return {kind:'error',error:'Дождитесь завершения операции.'}
  busy=true
  try {
    const result=await workspace.handle(action,request)
    if(result?.kind==='state' && action!=='auto') dirty=false
    return result
  } catch(error) {
    const code=(error as NodeJS.ErrnoException | undefined)?.code
    let reason=error instanceof Error ? error.message : 'Не удалось выполнить операцию.'
    if(action==='save'||action==='copy') {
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
    backgroundColor:'#fafbfe', show:false,
    webPreferences:{preload:join(__dirname,'preload.js'), sandbox:true, contextIsolation:true, nodeIntegration:false}
  })
  workspace=new Workspace(win,canDiscard)
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('before-input-event', (e, key) => {
    if ((key.control || key.meta) && key.key.toLowerCase() === 'r' || key.key === 'F5') e.preventDefault()
  })
  win.on('close', e => { if (busy || !canDiscard()) e.preventDefault() })
  win.once('ready-to-show', () => win.show())
  void win.loadFile(index)
}
app.whenReady().then(() => {
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{role:'appMenu'}, {role:'editMenu'}, {role:'windowMenu'}]) : null)
  createWindow()
})
app.on('window-all-closed', () => app.quit())
