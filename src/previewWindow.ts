import {BrowserWindow, dialog} from 'electron'
import {writeFile} from 'node:fs/promises'
import {join, extname} from 'node:path'
import {pathToFileURL} from 'node:url'

const file = join(__dirname, '../src/preview.html')
const url = pathToFileURL(file).href

export async function showPreview(parent:BrowserWindow, pdf:Buffer, icon:string) {
  const view = new BrowserWindow({
    parent, icon, modal:true, show:false, width:870, height:830, minWidth:520, minHeight:380,
    webPreferences:{plugins:true,partition:'statement-pdf',preload:join(__dirname,'previewPreload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}
  })
  const page = view.webContents
  page.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}))
  page.setWindowOpenHandler(()=>({action:'deny'}))
  page.on('will-navigate',e=>e.preventDefault())
  const trusted = (e:Electron.IpcMainInvokeEvent) => e.senderFrame===page.mainFrame && e.senderFrame.url===url
  page.ipc.handle('statement',e=>trusted(e) ? pdf : undefined)
  let saving=false
  page.ipc.handle('pdf',async e=>{
    if(!trusted(e) || saving) return
    saving=true
    try {
      const result=await dialog.showSaveDialog(view,{
        title:'Сохранить PDF', defaultPath:'statement.pdf', filters:[{name:'PDF',extensions:['pdf']}],
        properties:['showOverwriteConfirmation']
      })
      if(result.canceled || !result.filePath) return 'Сохранение отменено.'
      if(extname(result.filePath).toLowerCase()!=='.pdf') return 'Укажите имя файла с расширением .pdf.'
      await writeFile(result.filePath,pdf,{flag:'wx'})
      return 'PDF сохранён.'
    } catch(e) {
      if((e as NodeJS.ErrnoException).code==='EEXIST') return 'Файл уже существует. Выберите другое имя.'
      return 'Не удалось сохранить PDF. Проверьте права на запись и свободное место.' }
    finally {saving=false}
  })
  try {
    await view.loadFile(file)
    view.show()
  } catch(error) {
    if(!view.isDestroyed()) view.destroy()
    throw error
  }
}
