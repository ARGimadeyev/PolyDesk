import type {TestSheet} from './testEditor'

type Row=TestSheet['rows'][number]

// Only edit literal commands with explicit target numbers. Never evaluate templates,
// guess a "$" position, add a generator or reinterpret an existing manual test.
const command=/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?: +[a-zA-Z0-9_.+-]+)*$/
export function generationChange(source:string,old:Row[],rows:Row[],files:Map<string,string>){
  const indices:number[]=[],lines:string[]=[]
  const seen=new Set<number>()
  const parts=source.split(/(\r\n|\n)/)
  for(let i=0;i<parts.length;i+=2){
    if(!parts[i].trim()) continue
    const match=/^([ \t]*)([^>\r\n]+?)([ \t]+>[ \t]+)([1-9]\d*)([ \t]*)$/.exec(parts[i])
    if(!match) return
    const index=Number(match[4])-1
    const before=old[index],row=rows[index]
    if(!before||!row||before.method!=='generated'||row.method!=='generated'||before.id!==row.id||
      seen.has(index)||before.cmd!==match[2]||!command.test(row.cmd)||!command.test(before.cmd)||
      before.cmd.split(' ')[0]!==row.cmd.split(' ')[0]) return
    seen.add(index)
    if(before.cmd===row.cmd) continue
    if(before.sample||row.sample||!files.has(row.id)||!files.has(row.id+'.a')) return
    parts[i]=match[1]+row.cmd+match[3]+match[4]+match[5]
    lines.push('Тест '+row.id+' · '+before.cmd+' → '+row.cmd)
    indices.push(index)
  }
  if(!indices.length||old.some((row,i)=>row.method==='generated'&&!seen.has(i))) return
  const next=parts.join('')
  if(Buffer.byteLength(next)>1024**2) return
  return {indices,source:next,detail:'Заменить сценарий tests целиком. Генераторы выполняются в Polygon. Входы и ответы сверяются с папкой.\n'+lines.join('\n')}
}
