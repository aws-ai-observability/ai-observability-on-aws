import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {packageRelease} from '../src/release.js';
const root=fileURLToPath(new URL('../../',import.meta.url));
async function check(command:string,args:string[],cwd:string){
  await new Promise<void>((resolve,reject)=>{const child=spawn(command,args,{cwd,env:{...process.env,OPS_REASONING_MODE:'guided',OPS_TELEMETRY_MODE:'aws-mock'},stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`Release check failed: ${command} ${args.join(' ')}`)));});
}
try{
  await check('npm',['run','typecheck'],resolve(root,'operations'));await check('npm',['test'],resolve(root,'operations'));
  for(const task of ['evaluate','evaluate:ai','verify:resilience'])await check('npm',['run',task],resolve(root,'operations'));
  await check('python3',['scripts/generate-catalog.py','--check'],resolve(root,'docusaurus'));await check('npm',['run','build'],resolve(root,'docusaurus'));
  console.log(JSON.stringify({checks:'passed',release:await packageRelease(root,resolve(process.argv[2]??`${root}/operations/.releases`)),liveCalls:0,productionReady:false},null,2));
}catch(error){console.error(error instanceof Error?error.message:'Release checks failed.');process.exitCode=1;}
