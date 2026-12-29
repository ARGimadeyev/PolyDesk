const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const os = require('node:os')
const {supportedPackages} = require('../dist/texPackages')
const {renderPdf} = require('../dist/pdf')

async function test(){
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'PolyDesk проверка '))
  const problem = {title:'Пример',legend:'Текст $a^2$',input:'A',output:'B',notes:'',
    timeLimitMs:1000,memoryLimitMb:256,examples:[{input:'1',output:'2'}]}
  try {
    process.env.PATH = ''
    process.env.TEXMFCNF = dir
    process.resourcesPath = dir
    await assert.rejects(renderPdf(problem),/Переустановите PolyDesk/)
    await fs.cp(path.resolve('.work/runtime/tex'),path.join(dir,'tex'),{recursive:true})
    for (const packages of [[],supportedPackages]) {
      const legend = packages.length
        ? String.raw`Формула $\cancel{x}$. \tikz \draw (0,0) -- (1,1); \textbf{Тест} \textit{текст}`
        : problem.legend
      const pdf = await renderPdf({...problem,legend,book:{primary:'russian',packages}})
      assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
    }
    await fs.access(path.join(dir,'tex','pdflatex.fmt'))
    console.log('Встроенный pdfLaTeX, путь с пробелами и кириллицей, пакеты:',supportedPackages.length)
  } finally {await fs.rm(dir,{recursive:true,force:true})}
}
test().catch(error=>{console.error(error);process.exitCode=1})
