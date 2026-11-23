import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {packageRelease,verifyRelease,selectRelease,selectedRelease} from '../src/release.js';
const [command,root,argument,...extra]=process.argv.slice(2);
try{
  if(!root||extra.length||!['package','verify','select','rollback','run'].includes(command))throw new Error('Usage: npm run release -- package|verify|select|rollback|run RELEASE_DIRECTORY [RELEASE_ID]');
  if(command==='select'?!argument:argument!==undefined)throw new Error('Select requires a release ID; other commands accept only their release directory.');
  if(command==='package')console.log(JSON.stringify(await packageRelease(fileURLToPath(new URL('../../',import.meta.url)),root),null,2));
  else if(command==='verify'){const manifest=await verifyRelease(root);console.log(JSON.stringify({id:manifest.id,files:manifest.files.length,verified:true}));}
  else if(command==='select'||command==='rollback')console.log(JSON.stringify(await selectRelease(root,command==='rollback'?undefined:argument),null,2));
  else{
    const {path,manifest}=await selectedRelease(root);const data=process.env.OPS_DATA_DIR;
    if(!data||resolve(data)===resolve(root)||resolve(data).startsWith(`${resolve(root)}/`))throw new Error('Set an explicit OPS_DATA_DIR outside the immutable releases directory.');
    const child=spawn(process.execPath,['--import','tsx','src/server.ts'],{cwd:resolve(path,'operations'),env:{...process.env,OPS_RELEASE_ID:manifest.id},stdio:'inherit'});
    for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>child.kill(signal));
    child.on('exit',(code)=>{process.exitCode=code??1;});child.on('error',()=>{console.error('Release process could not start. Install its locked runtime dependencies first.');process.exitCode=1;});
  }
}catch(error){console.error(error instanceof Error?error.message:'Release operation failed.');process.exitCode=1;}
