const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const asar = require('@electron/asar')
const pkg = require('../package.json')
const lock = require('../package-lock.json')
assert.equal(lock.version,pkg.version)
assert.equal(lock.packages[''].version,pkg.version)
const file = process.argv[2]
const resources = path.dirname(file)
const tracked = execFileSync('git',['ls-files','-z','src','examples/sum'],{encoding:'utf8'}).split('\0').filter(Boolean)
const expected = new Set(tracked.filter(n=>!n.endsWith('/problem.tex.ftl')).map(name=>name.replace(/^src\/(\w+)\.ts$/,'dist/$1.js')))
const modules = Object.entries(lock.packages).filter(([name,p])=>name && !p.dev).map(([name])=>name+'/')
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[\w]{36}|github_pat_\w{50}|AKIA[A-Z0-9]{16}|(?:api[_-]?(?:key|secret)|password|token)["']?\s*[:=]\s*['"][\w+./=-]{12,}/i
const tex = path.join(resources,'tex')
const staged = path.resolve('.work/runtime/tex')
const entries = fs.readdirSync(tex,{recursive:true})
assert.deepEqual(entries.sort(),fs.readdirSync(staged,{recursive:true}).sort())
for (const name of entries) {
  const file = path.join(tex,name)
  if (fs.lstatSync(file).isDirectory()) continue
  assert.ok(fs.lstatSync(file).isFile(),name)
  assert.match(name,/^(?:inputs[\\/][\w.-]+\.(?:sty|def|cfg|tex|ldf|ltx|fd|cls|clo|ini|dfu|trsl|mkii)|[\w-]+\.(?:pfb|tfm|enc)|pdftex(?:\.(?:map|dll|exe))?|pdflatex\.fmt|texmf\.cnf|(?:kpathsealibw64|msvcr100)\.dll|LICENSE\.(?:TL|CTAN)|L?GPL-[.0-9]+|(?:lppl|OFL|NOTICE)\.txt)$/)
  const data = fs.readFileSync(file)
  if (!/^(pdftex|pdftex\.exe)$/.test(name) || process.platform==='linux')
    assert.ok(data.equals(fs.readFileSync(path.join(staged,name))),name)
  if (name.startsWith('inputs')) assert.ok(!secret.test(data.toString('utf8')),name)
}
const root = path.dirname(resources)
for (const name of fs.readdirSync(root,{recursive:true})) {
  const relative = name.replaceAll('\\','/')
  if (path.join(root,name)===path.join(tex,'pdftex.map')) continue
  assert.doesNotMatch(relative,/(^|\/)(?:test[s]?|scripts|node_modules|docs|examples|src|dist|cache|logs?|\.work|\.git|\.env|problem\.json)(?:$|\/)|\.(?:zip|log|map|ts|p12|pfx|pem|key)$/i)
}
for (const name of fs.readdirSync(resources)) {
  assert.ok(['tex','app.asar','apparmor-profile','elevate.exe','icon.icns','LICENSE.electron.txt','LICENSES.chromium.html'].includes(name)||/^[\w-]+\.lproj$/.test(name),name)
}
for (const entry of asar.listPackage(file)) {
  // ASAR walks directories using path.sep. Compare against Git only after lookup.
  const native = entry.slice(1)
  const info = asar.statFile(file,native,false)
  const name = native.replaceAll('\\','/')
  if (info.files) continue
  assert.ok(!info.link && !info.unpacked && info.size<8*1024**2,name)
  const bytes = asar.extractFile(file,native,false)
  if (name==='package.json') {
    const meta = JSON.parse(bytes)
    assert.equal(meta.version,pkg.version)
    assert.equal(meta.main,pkg.main)
    assert.deepEqual(meta.dependencies,pkg.dependencies)
  } else if (expected.delete(name)) {
    assert.ok(bytes.equals(fs.readFileSync(name)),name)
  } else {
    assert.ok(modules.some(prefix=>name.startsWith(prefix)),name)
    assert.match(name,/(?:^|\/)(?:LICENSE(?:\.md)?|package\.json|[\w.-]+\.[cm]?js)$/)
    assert.doesNotMatch(name,/\/(?:test(?:s|\.)|eslint|libesm|diff\/dist|.*\.iife\.)/i)
    assert.doesNotMatch(name,/(^|\/)(\.env|\.work|problem\.json|vault\.json)|\.(zip|pem|key|pfx|p12)$/i)
  }
  assert.ok(!secret.test(bytes.toString('utf8')),'Возможный секрет в '+name)
}
assert.deepEqual([...expected],[])
console.log('Проверены ASAR, ресурсы, образец и зависимости',pkg.version)
