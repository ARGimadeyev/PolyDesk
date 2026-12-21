import fs = require('node:fs/promises')
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {checkExamples, type LocalExamples, checkFields, checkDraft, parseMeta, type Draft, type Problem} from './model'

const meta = 'problem.json'
const sections = ['legend', 'input', 'output', 'notes'] as const
const section = (name: typeof sections[number]) => 'statement/ru/' + name + '.tex'
const lf = (s: string) => s.replace(/\r\n/g, '\n')
const json = (obj: object) => JSON.stringify(obj, null, 2) + '\n'
const limits = (d: Omit<Draft, 'legend'>) => ({title:d.title, timeLimitMs:d.timeLimitMs, memoryLimitMb:d.memoryLimitMb})

export type Project = {
  root: string
  readonly: boolean
  data: Problem
  original: Map<string, string>
}

async function checkFolder(dir: string) {
  if (!(await fs.lstat(dir)).isDirectory()) throw Error('Ожидалась папка без ссылок: ' + dir)
}

async function read(root: string, name: string) {
  await checkFolder(root)
  if (name !== meta) {
    await checkFolder(join(root, 'statement'))
    await checkFolder(join(root, 'statement/ru'))
  }
  const path = join(root, name)
  const info = await fs.lstat(path)
  if (!info.isFile() || info.size > 16 * 1024 * 1024)
    throw Error('Требуется обычный файл до 16 МиБ: ' + name)
  const bytes = await fs.readFile(path)
  try {
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes)
  } catch { throw Error('Файл должен быть в UTF-8: ' + name) }
}

export async function openProject(root: string): Promise<Project> {
  const raw = await read(root, meta)
  const info = parseMeta(raw.replace(/^\uFEFF/, ''))
  const original = new Map([[meta, raw]])
  const data: Problem = {...limits(info), examples:info.examples, legend:'', input:'', output:'', notes:''}
  if(info.printSections) data.printSections=info.printSections
  for (const key of sections) {
    const text = await read(root, section(key))
    data[key] = lf(text.replace(/^\uFEFF/, ''))
    original.set(section(key), text)
  }
  return {root, data, original, readonly:info.formatVersion > 1}
}

type LocalDraft = Draft & Partial<Problem> & LocalExamples

export function examplesChanged(d:LocalExamples, p:Project) {
  if (d.examples === undefined) return false
  checkExamples(d.examples)
  const old = p.data.examples
  return !!d.exampleExtras || d.examples.length !== old.length || d.examples.some(({input,output},i) =>
    input !== old[i].input || output !== old[i].output || (d.exampleSources && d.exampleSources[i] !== i))
}

// Keep original number tokens in extension fields, including integers outside JS precision.
function lossless(raw:string) {
  const native = JSON as JSON & { rawJSON(value:string):unknown }
  return JSON.parse(raw, (_key, value, context?: {source:string}) =>
    typeof value === 'number' && context ? native.rawJSON(context.source) : value)
}
function previous(source:Project) {
  return lossless(source.original.get(meta)!.replace(/^\uFEFF/, ''))
}
export function snapshotExamples(source:Project,draft:LocalExamples) {
  const rows=previous(source).examples
  return draft.examples?.map((_,i)=>{
    if(draft.exampleExtras) return draft.exampleExtras[i]
    const row=draft.exampleSources?draft.exampleSources[i]:i
    if(row===null || !rows[row]) return null
    const {input,output,...extra}=rows[row]
    return Object.keys(extra).length?JSON.stringify(extra):null
  })
}
function metadata(draft: LocalDraft, source?: Project) {
  if (draft.examples !== undefined) checkExamples(draft.examples)
  if (!source) return json({formatVersion:1,...limits(draft),language:'ru',examples:draft.examples??[],printSections:draft.printSections})
  const info=previous(source)
  if (draft.examples) {
    info.examples=draft.examples.map(({input,output},i)=>{
      const row=draft.exampleSources?draft.exampleSources[i]:i
      const extra=draft.exampleExtras?lossless(draft.exampleExtras[i]??'{}'):row===null?{}:info.examples[row]
      return {...extra,input,output}
    })
  }
  return json({...info,...limits(draft)})
}

export async function createProject(root: string, draft: LocalDraft, source?: Project) {
  if (source?.readonly) throw Error('Новая версия формата доступна только для чтения.')
  checkDraft(draft)
  const content = metadata(draft, source)
  parseMeta(content)
  const files = new Map([[meta,content]])
  for (const key of sections) {
    const value = draft[key] ?? source?.data[key] ?? ''
    if (typeof value !== 'string') throw Error('Некорректный раздел ' + key)
    files.set(section(key),source && value === source.data[key] ? source.original.get(section(key))! : lf(value))
  }
  checkSize([...files.values()])
  try { await fs.mkdir(root) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  await checkFolder(root)
  if ((await fs.readdir(root)).length) throw Error('Выберите пустую папку. Существующие файлы останутся на месте.')
  const created: string[] = []
  try {
    for (const dir of ['statement', 'statement/ru']) {
      await fs.mkdir(join(root, dir))
      created.unshift(dir)
    }
    for (const name of [...sections.map(section), meta]) {
      const file = await fs.open(join(root, name), 'wx')
      created.unshift(name)
      try { await file.writeFile(files.get(name)!) }
      finally { await file.close() }
    }
  } catch (e) {
    for (const name of created) {
      const path = join(root, name)
      await (name.includes('.') ? fs.unlink(path) : fs.rmdir(path)).catch(() => {})
    }
    throw e
  }
  return openProject(root)
}

function checkSize(values: string[]) {
  if (values.some(v => Buffer.byteLength(v) > 16 * 1024 * 1024))
    throw Error('Размер файла превысил 16 МиБ. Сократите текст перед сохранением.')
}

// Stage all writes first. Keep the originals next to their files until every rename succeeds.
async function replaceFiles(p: Project, changes: Map<string,string>) {
  const tag = '.polydesk-' + randomUUID()
  const files = Array.from(changes, ([name, text]) => {
    const path = join(p.root, name)
    return {name, text, path, temp:path+tag+'.tmp', backup:path+tag+'.bak'}
  })
  async function ensureUnchanged(name: string) {
    if (await read(p.root,name) !== p.original.get(name))
      throw Error('Файл изменён в другой программе: ' + name + '. Сохраните копию или откройте папку заново.')
  }
  for (const f of files) {
    await ensureUnchanged(f.name)
    const {mode} = await fs.lstat(f.path)
    if (!(mode & 0o222)) throw Error('Файл только для чтения: ' + f.name)
    await fs.access(f.path, fs.constants.W_OK)
  }
  const replaced: typeof files = []
  const cleanup = new Set<string>()
  try {
    for (const f of files) {
      const {mode} = await fs.lstat(f.path)
      for (const [file, text] of [[f.temp, f.text], [f.backup, p.original.get(f.name)!]]) {
        const handle = await fs.open(file, 'wx', mode & 0o777)
        cleanup.add(file)
        try { await handle.writeFile(text); await handle.sync() }
        finally { await handle.close() }
      }
    }
    for (const f of files) {
      await ensureUnchanged(f.name)
      await fs.rename(f.temp, f.path)
      replaced.push(f)
    }
  } catch (error) {
    const failed: string[] = []
    for (const f of replaced.reverse()) {
      try {
        if (await read(p.root, f.name) !== f.text) throw Error()
        await fs.rename(f.backup, f.path)
      } catch {
        cleanup.delete(f.backup)
        failed.push(f.backup)
      }
    }
    if (failed.length) throw Error('Сохранение прервано. Резервные копии: ' + failed.join(', '))
    throw error
  } finally {
    for (const file of cleanup) await fs.unlink(file).catch(() => {})
  }
}

export async function saveProject(p: Project, d: LocalDraft): Promise<Project> {
  if (p.readonly) throw Error('Новая версия формата доступна только для чтения.')
  const data = {...p.data, ...limits(d)}
  for (const k of sections) data[k] = lf(d[k] ?? p.data[k])
  checkFields(data)
  const changes = new Map<string,string>()
  if (examplesChanged(d,p) || json(limits(d)) !== json(limits(p.data))) {
    const raw = metadata(d,p)
    data.examples = parseMeta(raw).examples
    changes.set(meta, raw)
  }
  for (const k of sections) if (data[k] !== p.data[k]) changes.set(section(k), data[k])
  if (!changes.size) return p
  checkSize([...changes.values()])
  await replaceFiles(p, changes)
  return {
    root:p.root, readonly:false, data,
    original:new Map([...p.original, ...changes])
  }
}
