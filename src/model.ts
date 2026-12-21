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
export type Problem = Fields & {
  examples: { input: string; output: string }[]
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
  if (obj.language !== 'ru') throw Error('В этой версии поддерживаются условия на русском языке.')
  if (!Array.isArray(obj.examples) || !obj.examples.every((pair: Problem['examples'][number]) =>
    typeof pair?.input === 'string' && typeof pair?.output === 'string'))
    throw Error('Проверьте поле examples в problem.json.')
  checkDraft({...obj, legend:''})
  return obj as Omit<Draft,'legend'> & { formatVersion:number; examples: Problem['examples'] }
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
