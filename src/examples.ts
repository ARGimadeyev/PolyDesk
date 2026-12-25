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
      const actions=add(row,'div','')
      actions.className='exampleActions'
      for(const step of [-1,1]){
        const target=i+step
        const move=add(actions,'button',step<0?'↑':'↓')
        move.title=(step<0?'Поднять':'Опустить')+' пример '+(i+1)
        move.setAttribute('aria-label',move.title)
        move.disabled=target<0||target>=exampleRows.length
        move.onclick=()=>{
          exampleRows.splice(i,1)
          exampleRows.splice(target,0,pair)
          renderExamples()
          edited()
          const buttons=pairs.children[target].querySelectorAll('button')
          const next=step<0?0:1
          buttons[buttons[next].disabled?1-next:next].focus()
        }
      }
      const remove=add(actions,'button','Удалить')
      remove.className='removeExample'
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
