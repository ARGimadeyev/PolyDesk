// Optional per-machine TeX Live 2021 engine. No network or changes to the system TeX installation.
const {execFileSync}=require('node:child_process')
const fs=require('node:fs')
const path=require('node:path')
const source=process.argv[2]
if(!source || !/1\.40\.2[23] /.test(execFileSync(source,['--version'],{encoding:'utf8'})))
  throw Error('Укажите путь к pdftex из TeX Live 2021.')
const config=execFileSync('kpsewhich',['-all','texmf.cnf'],{encoding:'utf8'}).trim().split(/\r?\n/).map(x=>path.dirname(x)).join(path.delimiter)
const cwd=path.join(__dirname,'..','.work','tex',process.platform+'-'+process.arch)
fs.mkdirSync(cwd,{recursive:true})
const engine=path.join(cwd,process.platform==='win32'?'pdftex.exe':'pdftex')
fs.copyFileSync(source,engine)
execFileSync(engine,['-ini','-no-shell-escape','-progname=pdflatex','-jobname=pdflatex','-halt-on-error','-interaction=nonstopmode','*pdflatex.ini'],
  {cwd,env:{...process.env,TEXMFCNF:config},stdio:'inherit'})
fs.writeFileSync(path.join(cwd,'config.txt'),config)
