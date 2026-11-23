import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {packageRelease,verifyRelease,selectRelease,selectedRelease} from '../src/release.js';
test('reviewed release inventories detect tampering and support a storage-compatible previous selection',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'aiops-releases-'));const source=join(directory,'source'),root=join(directory,'releases');
  try{
    for(const folder of ['operations/src','operations/scripts','docusaurus/build'])await mkdir(join(source,folder),{recursive:true});
    for(const [path,content]of Object.entries({'operations/src/server.ts':'// version one','operations/package.json':'{}','operations/package-lock.json':'{}','operations/scripts/storage.ts':'// offline CLI','operations/scripts/release.ts':'// release CLI','docusaurus/build/index.html':'<html>reviewed site</html>'}))await writeFile(join(source,path),content);
    await writeFile(join(source,'operations/src','.env'),'DO-NOT-PACK');const first=await packageRelease(source,root);assert.equal((await verifyRelease(first.path)).storeVersion,1);assert.equal((await packageRelease(source,root)).id,first.id);
    assert(!(await verifyRelease(first.path)).files.some(file=>file.path.endsWith('.env')));
    await writeFile(join(source,'operations/src/server.ts'),'// version two');const second=await packageRelease(source,root);assert.notEqual(first.id,second.id);
    await selectRelease(root,first.id);await selectRelease(root,second.id);assert.equal((await selectedRelease(root)).manifest.id,second.id);await selectRelease(root);assert.equal((await selectedRelease(root)).manifest.id,first.id);
    await writeFile(join(second.path,'operations/src/server.ts'),'tampered');await assert.rejects(verifyRelease(second.path),/checksum/);await assert.rejects(selectRelease(root,second.id),/checksum/);
    await writeFile(join(first.path,'operations/src/override.js'),'unexpected runtime module');await assert.rejects(verifyRelease(first.path),/unexpected runtime/);
  }finally{await rm(directory,{recursive:true,force:true});}
});
