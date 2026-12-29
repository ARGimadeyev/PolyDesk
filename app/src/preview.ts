interface Window {
  printView:{statement():Promise<Uint8Array<ArrayBuffer>>;save():Promise<string>}
}

const exportButton=document.querySelector<HTMLButtonElement>('#savePdf')!
const pdfStatus=document.querySelector<HTMLElement>('[role=status]')!
window.printView.statement().then(bytes=>{
  const pdf=document.createElement('embed')
  pdf.type='application/pdf'
  pdf.src=URL.createObjectURL(new Blob([bytes],{type:pdf.type}))+'#toolbar=0&view=FitH'
  document.body.append(pdf)
  exportButton.disabled=false
})
exportButton.onclick=async()=>{
  exportButton.disabled=true
  try {pdfStatus.textContent=await window.printView.save()}
  finally {exportButton.disabled=false}
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape') window.close()
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
    e.preventDefault()
    exportButton.click()
  }
})
