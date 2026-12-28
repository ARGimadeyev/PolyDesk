const {test}=require('node:test')
const assert=require('node:assert/strict')
const {Polygon,pushChanges}=require('../dist/polygon')
const {languageDiff,resolveLanguages,remoteBook}=require('../dist/languageSync')
const ru={name:'Задача',input:'',output:'',legend:'Текст',notes:'',tutorial:'',scoring:''}
const en={name:'Task',input:'A',output:'B',legend:'Text',notes:'',tutorial:'Proof'}
const book=remoteBook({russian:ru,english:en})
test('импорт всех языков по API отличает пустой Scoring от отсутствующего',async()=>{
  const api=new Polygon({id:'55',key:'test',secret:'test'})
  api.call=async method=>({
    'problems.list':[{id:55,revision:1,workingCopyRevision:1,modified:false,accessType:'WRITE'}],
    'problem.info':{timeLimit:1000,memoryLimit:256},
    'problem.statements':{russian:ru,english:en}
  })[method]
  const read=await api.read()
  assert.deepEqual(read.book,book)
  assert.equal(book.extra.scoring,'')
  assert.equal(book.translations.english.scoring,undefined)
  assert.equal(book.translations.english.tutorial,'Proof')
})
test('только выбранный разбор уходит на сайт, чужая правка останавливает запись',async()=>{
  const local=structuredClone(book)
  local.translations.english.tutorial='New proof'
  local.extra.scoring='Баллы'
  const diff=languageDiff(book,local,book)
  assert.equal(diff.mine.length,2)
  const target=resolveLanguages(book,diff.mine.filter(e=>e.id==='english.tutorial'))
  const data={title:'Задача',timeLimitMs:1000,memoryLimitMb:256,legend:'Текст',input:'',output:'',notes:''}
  const before={id:55,access:'WRITE',revision:1,working:1,modified:false,data,book}
  let remote=before
  const calls=[]
  const api={read:async()=>remote,call:async(method,params)=>{
    calls.push([method,params])
    remote={...before,book:target}
  }}
  await pushChanges(api,before,data,target)
  assert.deepEqual(calls,[['problem.saveStatement',{problemId:'55',lang:'english',tutorial:'New proof'}]])
  assert.equal(remote.book.extra.scoring,'')
  await assert.rejects(pushChanges(api,before,data,local),/новые правки/)
  assert.equal(calls.length,1)
  const other=structuredClone(book)
  other.translations.english.tutorial='Online'
  assert.equal(languageDiff(book,local,other).conflicts.length,1)
})

test('PD-52 · ручная правка перевода применяется только к спорному разделу',()=>{
  const {incomingLanguages}=require('../dist/languageSync')
  const mine=remoteBook({russian:ru,english:{...en,tutorial:'My proof'}})
  const other=remoteBook({russian:ru,english:{...en,tutorial:'Online',legend:'Other'}})
  const diff=languageDiff(book,mine,other)
  assert.throws(()=>incomingLanguages(diff,{}),/выберите/i)
  const choices={'english.tutorial':{text:'Manual'},'english.legend':{text:'Ignored'}}
  const result=resolveLanguages(mine,incomingLanguages(diff,choices))
  assert.equal(result.translations.english.tutorial,'Manual')
  assert.equal(result.translations.english.legend,'Other')
  assert.equal(other.translations.english.tutorial,'Online')
})
