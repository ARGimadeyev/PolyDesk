const {spawnSync} = require('node:child_process')
const {readdirSync, existsSync} = require('node:fs')

const node = [
  'polygon-cache.test', 'polygon-import.test', 'api-languages.test', 'test-files.test', 'full-import.test', 'programs.test', 'test-editor.test',
  'test-push.test', 'languages.test', 'project.test', 'sync.test', 'next.test',
  'pdf.test', 'save-dialog',
]
const ui = ['selective', 'close-busy', 'window', 'files', 'navigation', 'workflow', 'preview', 'library', 'languages', 'insert', 'polygon-images']
const all = [...node, ...ui]
const [mode, ...names] = process.argv.slice(2)
const selected = new Map([['node', node], ['ui', ui], ['all', all], ['only', names]]).get(mode)
if (!selected?.length || selected.some(name => !all.includes(name)) || (mode !== 'only' && names.length)) {
  console.error('npm run test:only -- <имя> […]\n' + all.join(' '))
  process.exit(1)
}

function run(script) {
  const {status, signal, error} = spawnSync(process.execPath, [script], {stdio: 'inherit'})
  if (error) throw error
  if (signal) throw Error(script + ': ' + signal)
  if (status !== 0) process.exit(status ?? 1)
}

// tsc обновляет исходники, но оставляет JS от удалённых или переименованных модулей.
run(require.resolve('typescript/bin/tsc'))
for (const file of readdirSync('dist')) {
  if (file.endsWith('.js') && !existsSync('src/' + file.slice(0, -3) + '.ts')) {
    throw Error('Устаревший файл сборки: dist/' + file)
  }
}
for (const name of selected) {
  console.log('▶ ' + name)
  run('tests/' + name + '.cjs')
}
