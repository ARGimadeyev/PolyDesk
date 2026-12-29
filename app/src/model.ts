export type Draft = {
  title: string
  timeLimitMs: number
  memoryLimitMb: number
  legend: string
}
export type Fields = Draft & {
  input: string
  output: string
  notes: string
}
export type PrintSections = {scoring:string; interaction:string; inputFile:string; outputFile:string}
export type Problem = Fields & {
  tutorialPreview?:boolean
  book?:import('./book').Book
  printSections?: PrintSections
  examples: { input: string; output: string }[]
}
// Row positions refer to the current project only, never to Polygon.
export type LocalExamples = {book?:import('./book').Book; examples?: Problem['examples']; exampleSources?: (number|null)[]; exampleExtras?: (string|null)[]}
export function checkExamples(value:unknown): asserts value is Problem['examples'] {
  if (!Array.isArray(value) || !value.every(pair =>
    typeof pair?.input === 'string' && typeof pair?.output === 'string'))
    throw Error('Проверьте поле examples в problem.json.')
}
export function checkDraft(d: Draft) {
  if (typeof d.title !== 'string' || !d.title.trim() || /[\r\n]/.test(d.title))
    throw Error('Укажите название в одну строку.')
  if (![d.timeLimitMs, d.memoryLimitMb].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error('Лимиты должны быть целыми положительными числами.')
  if (typeof d.legend !== 'string') throw Error('Некорректный текст условия.')
}
export function parseMeta(text: string) {
  let obj
  try { obj = JSON.parse(text) } catch { throw Error('Ошибка JSON в problem.json.') }
  if (!Number.isSafeInteger(obj?.formatVersion) || obj.formatVersion < 1)
    throw Error('Неизвестная версия проекта. Проверьте поле formatVersion.')
  if (obj.language !== 'ru' && !(obj.formatVersion>=2 && obj.layout?.primary===obj.language)) throw Error('В этой версии поддерживаются условия на русском языке.')
  if (obj.printSections!==undefined && ['scoring','interaction','inputFile','outputFile'].some(k=>typeof obj.printSections?.[k]!=='string'))
    throw Error('Проверьте разделы PDF в problem.json.')
  checkExamples(obj.examples)
  checkDraft({...obj, legend:''})
  return obj as Omit<Draft,'legend'> & Pick<Problem,'printSections'> & { layout?:import('./book').Layout; formatVersion:number; examples: Problem['examples'] }
}


export const keys = ['title','timeLimitMs','memoryLimitMb','legend','input','output','notes'] as const
export type Key = typeof keys[number]
export function fields(p: Fields): Fields {
  return Object.fromEntries(keys.map(k => [k,p[k]])) as Fields
}
export function checkFields(d: Fields) {
  checkDraft(d)
  for (const k of ['legend','input','output','notes'] as const)
    if (typeof d[k] !== 'string') throw Error('Некорректный раздел: ' + k)
}
