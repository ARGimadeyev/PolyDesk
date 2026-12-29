import fs = require('node:fs/promises')
import {join,delimiter} from 'node:path'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {checkExamples,checkFields,fields,type Problem} from './model'
import {scanImages,readResources} from './resources'
import {primaryText} from './book'
import {withPackages} from './texPackages'
import {hash} from './versions'

const template=join(__dirname,'../src/polygon-template')
const runtime=join(__dirname,'../.work/tex',process.platform+'-'+process.arch)
const run=promisify(execFile)
function visibleExample(text:string){
  return /^\\multitest\r?\n/.test(text)?text.replace(/^\\multitest\r?\n/,'').replace(/^\\testcase(?:\r?\n|$)/gm,''):text
}
const sample=(i:number)=>'example.'+String(i+1).padStart(2,'0')

export function previewKey(p:Problem) {
  return hash(JSON.stringify([fields(p),p.book?.packages,p.examples.map(e=>[e.input,e.output]),p.printSections,p.book?.primary??'russian',primaryText(p).scoring,primaryText(p).interaction,p.tutorialPreview?primaryText(p).tutorial:null]))
}

// Russian, standalone branch of Polygon's files/problem.tex (see problem.tex.ftl).
export function problemTex(p:Problem) {
  const {inputFile='stdin',outputFile='stdout'}=p.printSections??{}
  const {interaction,scoring,tutorial}=primaryText(p)
  if(p.tutorialPreview) return '\\begin{tutorial}{'+p.title+'}\n\n'+(tutorial??'')+'\n\n\\end{tutorial}\n'
  const sec=p.timeLimitMs/1000,mb=p.memoryLimitMb
  const time=sec===1?'секунда':Number.isInteger(sec)&&sec<5?'секунды':'секунд'
  const memory=(mb%100<10||mb%100>=20)&&mb%10>=2&&mb%10<5?'мегабайта':'мегабайт'
  const args=p.book?.primary==='english'?[p.title,inputFile==='stdin'?'standard input':inputFile,
    outputFile==='stdout'?'standard output':outputFile,sec+' second'+(sec===1?'':'s'),mb+' megabyte'+(mb===1?'':'s')]:[p.title,inputFile==='stdin'?'стандартный ввод':inputFile,outputFile==='stdout'?'стандартный вывод':outputFile,
    sec+' '+time,mb+' '+memory]
  const parts=['\\begin{problem}{'+args.join('}{')+'}',p.legend]
  const section=(name:string,text?:string)=>{if(text) parts.push('\\'+name+'\n'+text)}
  section('InputFile',p.input)
  section('OutputFile',p.output)
  section('Interaction',interaction)
  section('Scoring',scoring)
  if(p.examples.length) {
    parts.push(p.examples.length===1?'\\Example':'\\Examples')
    const lines=p.examples.map((_,i)=>'\\exmpfile{'+sample(i)+'}{'+sample(i)+'.a}%')
    parts.push(['\\begin{example}',...lines,'\\end{example}'].join('\n'))
  }
  section('Note',p.notes)
  parts.push('\\end{problem}')
  return parts.join('\n\n')+'\n'
}

export function texPath(platform:NodeJS.Platform,path:string) {
  // Finder does not inherit the login shell's PATH.
  return platform==='darwin'?[path,'/Library/TeX/texbin'].filter(Boolean).join(':'):path
}
export function missingTex(platform:NodeJS.Platform) {
  const name=platform==='darwin'?'MacTeX':'TeX Live с поддержкой русского языка'
  return 'Не найден pdfLaTeX. Установите '+name+', проверьте PATH и перезапустите PolyDesk.'
}

const reinstall='Не удалось запустить встроенный pdfLaTeX. Переустановите PolyDesk.'
export function bundledEngine(resources:string) {
  const dir=join(resources,'tex')
  const root=dir.replaceAll('\\','/')
  const env:NodeJS.ProcessEnv={PATH:dir,TEXMFCNF:root,POLYDESKTEX:root,openin_any:'p',openout_any:'p',
    shell_escape:'f',MKTEXPK:'0',MKTEXTFM:'0',MKTEXFMT:'0'}
  for(const key of ['SystemRoot','WINDIR','TMPDIR','TMP','TEMP','LANG'])
    if(process.env[key]) env[key]=process.env[key]
  return {file:join(dir,process.platform==='win32'?'pdftex.exe':'pdftex'),args:['-progname=pdflatex','-fmt=pdflatex'],env}
}

async function engine(cwd:string) {
  if(process.resourcesPath&&!process.defaultApp) {
    // Kpathsea may decode absolute environment paths in the Windows ANSI code page.
    // Keep its search paths relative to the private job, even with a Unicode profile.
    if(process.platform==='win32'||/[^ -~]|[:$]/.test(process.resourcesPath)) {
      const target=join(process.resourcesPath,'tex')
      try {
        await fs.access(join(target,'texmf.cnf'))
        await fs.symlink(target,join(cwd,'tex'),'junction')
      } catch(error) {
        throw Error(reinstall,{cause:error})
      }
      const local=bundledEngine(cwd)
      local.env.TEXMFCNF=local.env.POLYDESKTEX='./tex'
      return local
    }
    return bundledEngine(process.resourcesPath)
  }
  const env:NodeJS.ProcessEnv={openin_any:'p',openout_any:'p',shell_escape:'f',MKTEXPK:'0',MKTEXTFM:'0',MKTEXFMT:'0'}
  for(const key of ['PATH','SystemRoot','WINDIR','HOME','USERPROFILE','TMPDIR','TMP','TEMP','LANG'])
    if(process.env[key]) env[key]=process.env[key]
  env.PATH=texPath(process.platform,env.PATH??'')
  const config=await fs.readFile(join(runtime,'config.txt'),'utf8').catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=='ENOENT') throw error
    return undefined
  })
  if(!config) return {file:'pdflatex',args:[],env}
  env.TEXMFCNF=config
  env.TEXFORMATS=runtime+delimiter
  return {file:join(runtime,process.platform==='win32'?'pdftex.exe':'pdftex'),args:['-progname=pdflatex','-fmt=pdflatex'],env}
}

export async function renderPdf(p:Problem,root?:string) {
  checkFields(p)
  checkExamples(p.examples)
  const source=problemTex(p)
  const names=new Set<string>()
  const safe=scanImages(source,names)
  if(/\^\^|\\(?:input|include|includegraphics|import|subimport|usepackage|documentclass|openin|openout|closein|closeout|read|readline|write|write18|special|csname|catcode|directlua|endlinechar|scantokens|everyjob|loop|newread|newwrite|filecontents|verbatiminput|IfFileExists|InputIfFileExists|pdf[a-zA-Z]+)(?![a-zA-Z])/i.test(safe))
    throw Error('В условии есть неподдерживаемая команда TeX для доступа к файлам или выполнения кода.')
  const cwd=await fs.mkdtemp(join(tmpdir(),'polydesk-pdf-'))
  try {
    if(names.size){
      if(!root) throw Error('Сохраните задачу и добавьте изображения в statement/resources.')
      const resources=await readResources(root,names)
      for(const name of names){
        const bytes=resources.get(name)
        if(!bytes) throw Error('Изображение не найдено: '+name)
        await fs.writeFile(join(cwd,name),bytes,{flag:'wx'})
      }
    }
    await fs.cp(join(template,'fonts'),cwd,{recursive:true})
    for(const name of ['olymp.sty','statement.tex']) await fs.copyFile(join(template,name),join(cwd,name))
    if(p.book?.packages?.length){
      const path=join(cwd,'statement.tex')
      await fs.writeFile(path,withPackages(await fs.readFile(path,'utf8'),p.book.packages))
    }
    if(p.book?.primary==='english'){
      const path=join(cwd,'statement.tex')
      await fs.writeFile(path,(await fs.readFile(path,'utf8')).replace('[english, russian]','[russian, english]').replace('[russian]{olymp}','{olymp}'))
    }
    await fs.writeFile(join(cwd,'problem.tex'),source)
    for(const [i,pair] of p.examples.entries()){
      await fs.writeFile(join(cwd,sample(i)),visibleExample(pair.input))
      await fs.writeFile(join(cwd,sample(i)+'.a'),visibleExample(pair.output))
    }
    const {file,args,env}=await engine(cwd)
    const flags=['-no-shell-escape','-halt-on-error','-interaction=nonstopmode','-file-line-error','statement.tex']
    const prepared=new Set<string>()
    for(let i=0;i<2;i++) {
      try {await run(file,[...args,...flags],{cwd,env,windowsHide:true,timeout:15000,maxBuffer:1024**2})}
      catch(e) {
        const err=e as NodeJS.ErrnoException & {stdout?:string;killed?:boolean}
        if(err.killed) throw Error('Превышено время сборки PDF.')
        const bundled=!!env.POLYDESKTEX
        if(bundled&&(!err.stdout||err.stdout.includes("can't find the format file"))) throw Error(reinstall,{cause:e})
        if(err.code==='ENOENT') throw Error(missingTex(process.platform))
        // TeX Live may lose generated Cyrillic metrics when its cache is cleared.
        // Generate only standard LH fonts, outside the document's working directory.
        const font=err.stdout?.replace(/\r?\n/g,'').match(/=(la(?:rm|bx|ss|sx|tt|ti|sl|bi)(?:0500|0600|0700|0800|0900|1000|1095|1200|1440|1728|2074|2488)) at [\d.]+pt not loadable: Metric \(TFM\)/)?.[1]
        if(font&&bundled) throw Error(reinstall)
        if(font&&!prepared.has(font)&&prepared.size<16){
          prepared.add(font)
          const dir=await fs.mkdtemp(join(tmpdir(),'polydesk-font-'))
          try {
            await run('mktextfm',[font],{cwd:dir,env,windowsHide:true,timeout:10000})
          } catch {throw Error('Не удалось подготовить шрифт '+font+'. Проверьте русский язык и mktextfm в TeX Live.')}
          finally {await fs.rm(dir,{recursive:true,force:true})}
          i--
          continue
        }
        const missing=err.stdout?.match(/File .([A-Za-z0-9-]+)\.sty. not found/)?.[1]
        if(missing&&bundled) throw Error('Во встроенном TeX отсутствует пакет '+missing+'. Проверьте «Пакеты LaTeX».')
        if(missing) throw Error('В TeX Live не найден пакет '+missing+' ('+missing+'.sty). Установите его или проверьте список «Пакеты LaTeX».')
        const reason=err.stdout?.match(/(?:^|\n)(?:.*\.tex:\d+:|! ).*(?:\n.*){0,2}/)?.[0].trim()
        throw Error('Не удалось собрать PDF. '+(reason||(bundled?'Проверьте исходный текст.':'Проверьте установку TeX Live и исходный текст.')))
      }
    }
    return await fs.readFile(join(cwd,'statement.pdf'))
  } finally {await fs.rm(cwd,{recursive:true,force:true,maxRetries:3})}
}
