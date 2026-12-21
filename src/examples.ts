type ExampleRow = EditorProblem['examples'][number] & {source:number|null;extra?:string|null}
let exampleRows:ExampleRow[]=[]

function resetExamples(data:EditorProblem & import("./model").LocalExamples) {
  exampleRows=data.examples.map(({input,output},source)=>({input,output,source,extra:data.exampleExtras?.[source]}))
  renderExamples()
}
function examplesEdited() {
  return exampleRows.length!==base.examples.length || exampleRows.some(({input,output,source},i)=>
    source!==i || input!==base.examples[i].input || output!==base.examples[i].output)
}

function renderExamples() {
  const pairs=byId('pairs')
  pairs.replaceChildren()
  byId('count').textContent=String(exampleRows.length)
  byId('addExample').hidden=readOnly
  if(!exampleRows.length) pairs.textContent='В задаче пока нет примеров.'
  for(const [i,pair] of exampleRows.entries()) {
    const row=add(pairs,'div','')
    row.className='exampleRow'
    for(const key of ['input','output'] as const) {
      const col=add(row,'label',(key==='input'?'Ввод ':'Вывод ')+(i+1))
      const area=add(col,'textarea','')
      area.value=pair[key]
      area.readOnly=readOnly
      area.spellcheck=false
      area.oninput=()=>{pair[key]=area.value}
    }
    if(!readOnly) {
      const remove=add(row,'button','Удалить')
      remove.setAttribute('aria-label','Удалить пример '+(i+1))
      remove.onclick=()=>{
        exampleRows.splice(i,1)
        renderExamples()
        edited()
      }
    }
  }
}

function addExample() {
  if(readOnly||pending) return
  exampleRows.push({input:'',output:'',source:null})
  renderExamples()
  edited()
  byId('pairs').lastElementChild?.querySelector('textarea')?.focus()
}
