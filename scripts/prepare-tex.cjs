const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {bundledEngine} = require('../dist/pdf')
const platform = {linux:'x86_64-linux',win32:'windows',darwin:'universal-darwin'}[process.platform]
const resources = path.resolve('.work/runtime')
const target = path.join(resources,'tex')
fs.rmSync(target,{force:true,recursive:true})
fs.cpSync('.work/texlive/data',target,{recursive:true})
fs.cpSync('.work/texlive/'+platform,target,{recursive:true})
fs.copyFileSync('scripts/texmf.cnf',path.join(target,'texmf.cnf'))
const {file,env,args} = bundledEngine(resources)
fs.chmodSync(file,0o755)
const cwd = fs.mkdtempSync(path.resolve('.work/fmt-'))
try {
  execFileSync(file,['-ini','-no-shell-escape','-progname=pdflatex','-jobname=pdflatex',
    '-halt-on-error','-interaction=nonstopmode','*pdflatex.ini'],{cwd,env,stdio:'inherit'})
  fs.copyFileSync(path.join(cwd,'pdflatex.fmt'),path.join(target,'pdflatex.fmt'))
  // Track actual inputs after format creation. Exclude initialization sources,
  // other engines and package documentation from the installed application.
  const {problemTex} = require('../dist/pdf')
  const {supportedPackages,withPackages} = require('../dist/texPackages')
  const template = fs.readFileSync('src/polygon-template/statement.tex','utf8')
  fs.cpSync('src/polygon-template/fonts',cwd,{recursive:true})
  fs.copyFileSync('src/polygon-template/olymp.sty',path.join(cwd,'olymp.sty'))
  fs.copyFileSync('src/polydesk.png',path.join(cwd,'logo.png'))
  const used = new Set()
  for (const primary of ['russian','english']) {
    const source = primary==='english' ? template.replace('[english, russian]','[russian, english]').replace('[russian]{olymp}','{olymp}') : template
    fs.writeFileSync(path.join(cwd,'problem.tex'),problemTex({title:'Текст',legend:'$x$ \\includegraphics[width=1cm]{logo.png}',book:{primary},input:'A',output:'B',notes:'',timeLimitMs:1000,memoryLimitMb:256,examples:[]}))
    for (const packages of [[],supportedPackages]) {
      fs.writeFileSync(path.join(cwd,'statement.tex'),withPackages(source,packages))
      execFileSync(file,[...args,'-recorder','-no-shell-escape','-halt-on-error','-interaction=nonstopmode','statement.tex'],{cwd,env})
      for (const line of fs.readFileSync(path.join(cwd,'statement.fls'),'utf8').split(/\r?\n/))
        if (line.startsWith('INPUT ')) used.add(path.basename(line.slice(6).replaceAll('\\','/')))
    }
  }
  const inputs = path.join(target,'inputs')
  for (const name of fs.readdirSync(inputs)) {
    // Font definitions, encodings and language drivers load on demand.
    if (used.has(name)||/^(?:lstlang\d\.sty|se-[\w-]+\.def|(?:t2a|ot1|oml|oms|omx|ts1|u)\w+\.fd)$/.test(name)) continue
    fs.unlinkSync(path.join(inputs,name))
  }
} finally {fs.rmSync(cwd,{recursive:true,force:true})}
