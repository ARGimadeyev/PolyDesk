// Read only literal package names. Never execute an imported FreeMarker template.
const builtIn=new Set('fontenc inputenc babel amsmath amssymb olymp comment epigraph expdlist graphicx multirow siunitx ulem import ifpdf xparse xcolor'.split(' '))
export const supportedPackages=[
  'array','booktabs','longtable','makecell','tabularx','multicol','enumitem','listings',
  'mathtools','amsthm','amsfonts','bm','cancel','physics','nicefrac','textcomp',
  'tikz','pgfplots','adjustbox','float','wrapfig','caption','subcaption','hyperref'
]
const valid=/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/
export function checkPackages(names?:string[]){
  if(names===undefined) return
  if(!Array.isArray(names)||names.length>64||names.some(n=>typeof n!=='string'||!valid.test(n))||new Set(names).size!==names.length)
    throw Error('Проверьте список пакетов LaTeX в layout.packages.')
}
export function templatePackages(template:string){
  const names=new Set<string>()
  const preamble=template.replace(/%[^\n]*/g,'').split(/\\begin\s*\{document\}/)[0]
  for(const match of preamble.matchAll(/\\usepackage\s*(?:\[[^\[\]]*\]\s*)?\{([^{}]*)\}/g)){
    for(const name of match[1].split(',').map(s=>s.trim()))
      if(valid.test(name)&&!builtIn.has(name)) names.add(name)
  }
  return [...names]
}
export function withPackages(template:string,names:string[]=[]){
  checkPackages(names)
  if(!names.length) return template
  const lines=names.map(name=>{
    if(!supportedPackages.includes(name))
      throw Error('Пакет '+name+' не поддерживается. Проверьте «+» → «Пакеты LaTeX» и исходный statements.ftl.')
    return '\\usepackage{'+name+'}'
  })
  return template.replace(/\\begin\s*\{document\}/,begin=>lines.join('\n')+'\n\n'+begin)
}
