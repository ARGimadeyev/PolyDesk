const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

async function test() {
  const elements = new Map()
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset:{},value: '', valueAsNumber: 1, hidden: true, open: false, textContent: '',
      classList:{toggle(){},contains(){return false}},querySelector: element, replaceChildren() {}, focus() {}, setAttribute() {},
      showModal() { this.open = true }, close() { this.open = false },
    })
    return elements.get(id)
  }
  let reply, request
  const context = vm.createContext({
    document: {
      querySelector:()=>null,getElementById: element, querySelectorAll: () => [], addEventListener() {},
    },
    window: {addEventListener(){},setTimeout() {}, desk: {onImportProgress(){},async theme(){return 'system'},dirty() {}, async run(action, args) { request = args; return reply }}},
    clearTimeout() {}, HTMLInputElement: class {}, HTMLTextAreaElement: class {},
  })
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/examples.js'), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/inserts.js'), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/languages.js'), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/groups.js'), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/navigation.js'), 'utf8'), context)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/editor.js'), 'utf8'), context)
  const save = () => vm.runInContext("run('save')", context)
  reply = undefined
  await save()
  assert.equal(request.draft.title, 'Новая задача')
  assert.equal(element('title').value, '')
  assert.equal(element('saveError').open, false)
  reply = {kind: 'error', error: 'Выберите пустую папку.'}
  await save()
  assert.equal(element('saveError').open, true)
  assert.equal(element('saveErrorReason').textContent, reply.error)
  element('saveErrorOk').onclick()
  assert.equal(element('saveError').open, false)
  console.log('OK: untitled save, cancel, and explicit failure reason')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
