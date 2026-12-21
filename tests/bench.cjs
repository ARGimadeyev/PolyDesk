const {launch} = require('./launch.cjs')
const assert = require('node:assert/strict')
const median = values => [...values].sort((a,b)=>a-b)[2]

async function measure() {
  const ms=[], mib=[]
  for(let i=0;i<5;i++){
    const {app,page,start,close}=await launch()
    try {
      const field=page.locator('#title')
      await field.focus()
      await page.keyboard.type('x')
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
      ms.push(Math.round(performance.now()-start))
      assert.equal(await field.inputValue(),'x')
      await field.fill('')
      await new Promise(resolve=>setTimeout(resolve,30000))
      const kb = await app.evaluate(({app})=>app.getAppMetrics().reduce((sum,p)=>sum+p.memory.workingSetSize,0))
      mib.push(Math.round(kb/1024))
      console.log(i+1, ms.at(-1), 'ms', mib.at(-1), 'MiB')
    } finally { await close() }
  }
  console.log('median',median(ms),'ms',median(mib),'MiB')
}
measure().catch(e=>{ console.error(e); process.exitCode=1 })
