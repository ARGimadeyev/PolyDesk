import fs = require('node:fs/promises')
import {isDeepStrictEqual as equal} from 'node:util'
import {openProject,type Project} from './project'
import {fields} from './model'
import {languageChanges} from './languageSync'
import {readTestSheet} from './testEditor'
import {auditTests} from './testAudit'
import {hash,type Storage} from './versions'

export function sameDisk(a:Project,b:Project){
  return a.root===b.root&&a.original.size===b.original.size&&
    [...a.original].every(([name,text])=>b.original.get(name)===text)
}

// Cache only the display summary. Pull and Push still verify the bytes independently.
export type TestSummary={key:string;revision:string;count:number;bound:boolean}
export async function projectStatus(open:Project,store:Storage,previous?:TestSummary){
  const disk=await openProject(open.root)
  const {base,id,parts,revision:common}=await store.localBinding(disk.root)
  const statement=!!base&&(!equal(fields(disk.data),base.data)||
    languageChanges(base.book,disk.data.book).length>0||languageChanges(disk.data.book,base.book).length>0)
  // Earlier profiles did not record whether a package installed materials.
  const programsMissing=!!id&&(parts?.programs===false||parts?.programs===undefined&&
    !(await fs.readdir(disk.root)).some(name=>name.toLowerCase()==='polygon'))
  const status={id,statement,diskChanged:!sameDisk(open,disk),parts,programsMissing,
    statementRevision:parts?.statement===false?null:common}
  if(parts?.tests===false) return {...status,tests:undefined,testError:undefined,testsRevision:null}
  try {
    const baseline=await store.testBase(disk.root)
    const {revision}=await readTestSheet(disk)
    const key=hash(JSON.stringify([disk.root,revision,baseline,disk.data.examples]))
    let tests=previous
    if(tests?.key!==key){
      const changes=baseline?(await auditTests(disk,disk.data.examples,baseline)).differences:[]
      tests={key,revision,count:changes.length,bound:!!baseline}
    }
    return {...status,tests,testError:undefined,testsRevision:baseline?.revision}
  } catch(error) {
    return {...status,tests:undefined,testError:error instanceof Error?error.message:'Не удалось проверить набор.'}
  }
}
