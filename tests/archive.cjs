const {ZipFile}=require('yazl')
const {pipeline}=require('node:stream/promises')
const {createWriteStream}=require('node:fs')

exports.makeArchive=async function makeArchive(file, xml, extra={}) {
  const zip=new ZipFile()
  const items={
    'problem.xml':xml??'<problem revision="7"><judging><testset name="tests"><time-limit>2000</time-limit><memory-limit>134217728</memory-limit></testset></judging></problem>',
    'statement-sections/russian/name.tex':'Кириллица и ZIP',
    'statement-sections/russian/legend.tex':'Первая\r\nСередина\r\nПоследняя',
    'statement-sections/russian/input.tex':'Два числа',
    'statement-sections/russian/output.tex':'Сумма',
    'statement-sections/russian/example.01':'1 2\n',
    'statement-sections/russian/example.01.a':'3\n',
    'tests/01':'Закрытые тесты не извлекаются',
    ...extra
  }
  for(const [k,v] of Object.entries(items)) zip.addBuffer(Buffer.from(v),k)
  zip.end()
  await pipeline(zip.outputStream,createWriteStream(file))
}
