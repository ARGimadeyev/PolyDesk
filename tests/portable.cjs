// Create one synthetic folder on Linux and hand its unchanged bytes to each runner.
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {makeArchive} = require('./archive.cjs')
const {readArchive} = require('../dist/archive')
const {createProject} = require('../dist/project')

async function fixture() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'polydesk-'))
  try {
    const file = path.join(temp,'sample.zip')
    await makeArchive(file,`<problem><judging><testset name="tests">
      <time-limit>2000</time-limit><memory-limit>134217728</memory-limit>
      <test-count>2</test-count><input-path-pattern>tests/%02d</input-path-pattern>
      <answer-path-pattern>tests/%02d.a</answer-path-pattern>
      <tests><test group="A" sample="true"/><test group="B"/></tests>
      <groups><group name="A" points="30"/><group name="B" points="70">
      <dependencies><dependency group="A"/></dependencies></group></groups>
    </testset></judging></problem>`,{
      'tests/01.a':'3\n','tests/02':'7 8\r\n','tests/02.a':'15\r\n',
      'statements/.resources/logo.png':await fs.readFile('src/polydesk.png')
    })
    const {data,tests,resources} = await readArchive(file)
    await createProject(process.argv[2],data,undefined,tests,resources)
  } finally {await fs.rm(temp,{recursive:true,force:true})}
}
fixture().catch(error=>{console.error(error);process.exitCode=1})
