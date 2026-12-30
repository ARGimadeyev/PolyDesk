// The Windows runner holds problem.json open without FileShare.Delete for the first save.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {join}=require('node:path')
const {openProject,saveProject}=require('../dist/project')

async function test(phase,root){
  assert.ok(['locked','retry'].includes(phase))
  const manifest=join(root,'problem.json')
  const project=await openProject(root)
  const draft={...project.data,title:'После снятия блокировки',legend:'Исправленное условие'}
  if(phase==='locked'){
    assert.equal(process.platform,'win32')
    await assert.rejects(saveProject(project,draft),error=>
      ['EBUSY','EPERM','EACCES'].includes(error.code)&&error.syscall==='rename'&&error.dest===manifest)
    for(const file of ['problem.json','statement/ru/legend.tex']){
      assert.deepEqual(await fs.readFile(join(root,file)),await fs.readFile(join('examples/sum',file)))
    }
  } else {
    await saveProject(project,draft)
    const {data}=await openProject(root)
    assert.equal(data.title,draft.title)
    assert.equal(data.legend,draft.legend)
  }
  assert.deepEqual((await fs.readdir(root,{recursive:true})).filter(name=>name.includes('.polydesk-')),[])
  console.log('OK: Windows file lock test,',phase)
}
test(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1})
