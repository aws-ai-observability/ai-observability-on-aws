import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {backupStorage,restoreStorage,recoverStorageLock,readPrivateJson} from '../src/storage.js';

const directory=await mkdtemp(join(tmpdir(),'aiops-resilience-'));const source=join(directory,'source'),restored=join(directory,'restored');
const password=randomBytes(24).toString('base64url');const passphrase=randomBytes(32).toString('hex');const origin='http://127.0.0.1:4397';
let server:ReturnType<typeof spawn>|undefined;let cookie='';const checks:string[]=[];
function launch(data=source,mode='aws-mock',scenario='failure',port='4397'){
  return spawn(process.execPath,['--import','tsx','src/server.ts'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPS_OPERATOR_PASSWORD:password,OPS_PORT:port,OPS_DATA_DIR:data,OPS_TELEMETRY_MODE:mode,OPS_REASONING_MODE:'guided',OPS_AWS_MOCK_SCENARIO:scenario,OPS_RESPONSE_SCENARIO:'recovered',OPS_MAX_INFLIGHT:'4',OPS_DRAIN_TIMEOUT_MS:'12000'},stdio:['ignore','pipe','pipe']});
}
async function start(data=source,scenario='failure'){
  server=launch(data,'aws-mock',scenario);let output='';server.stdout!.on('data',chunk=>{output+=String(chunk);});
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Resilience backend startup timed out.')),10000);server!.on('exit',()=>{clearTimeout(timer);reject(new Error('Resilience backend failed startup.'));});server!.stdout!.on('data',()=>{if(output.includes('Local operations:')){clearTimeout(timer);resolve();}});});
}
async function stop(signal:'SIGTERM'|'SIGKILL'='SIGTERM'){
  if(!server)return;const exit=once(server,'exit');server.kill(signal);const [code]=await exit;server=undefined;return code;
}
const request=(path:string,data?:unknown,session=cookie,requestOrigin=origin)=>fetch(`${origin}${path.startsWith('/api/')||path==='/readyz'||path==='/healthz'?path:`/api/ops${path}`}`,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',origin:requestOrigin,cookie:session},body:data===undefined?undefined:JSON.stringify(data)});
async function login(){const response=await request('/login',{password});assert.equal(response.status,200);cookie=response.headers.get('set-cookie')!.split(';')[0];}
async function rejectedStart(data:string,mode='aws-mock'){
  const child=launch(data,mode,'failure','4398');const [code]=await once(child,'exit');assert.notEqual(code,0);
}
try{
  await start();assert.equal((await request('/healthz')).status,200);assert.equal((await request('/readyz')).status,200);assert.equal((await request('/platform')).status,401);await login();
  assert.equal((await request('/ai-workloads/runs',{model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'},cookie,'https://foreign.example')).status,403);checks.push('protected metrics and cross-origin mutation rejection');
  await rejectedStart(source);checks.push('single writer rejects a second backend');
  const input={model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'};const began=performance.now();
  const burst=await Promise.all(Array.from({length:32},()=>request('/ai-workloads/runs',input)));const status=burst.map(response=>response.status);assert(status.every(code=>code===200||code===429));assert(status.includes(429));
  const latencies:number[]=[];
  for(let batch=0;batch<20;batch++)for(const duration of await Promise.all(Array.from({length:4},async()=>{const at=performance.now();assert.equal((await request('/incidents')).status,200);return performance.now()-at;})))latencies.push(duration);
  checks.push('32-request mutation burst sheds excess demand; 80 control reads succeed');
  const metrics=await request('/platform/metrics');assert.equal(metrics.status,200);assert.match(await metrics.text(),/ops_http_requests_total/);const platform=await(await request('/platform')).json();assert.equal(platform.ready,true);assert.equal(platform.limits.maximumInflight,4);
  await request('/ai-workloads/capture',{mode:'redacted',contentRetentionHours:24,metadataRetentionDays:7});await request('/ai-workloads/runs',input);const aiCount=(await(await request('/ai-workloads')).json()).runs.length;
  assert.equal(await stop(),0);checks.push('graceful shutdown releases the storage lease');
  const backup=join(directory,'state.enc');await backupStorage(source,'aws-mock',backup,passphrase);await restoreStorage(backup,restored,'aws-mock',passphrase);cookie='';await start(restored);await login();
  const recovered=await(await request('/ai-workloads')).json();assert.equal(recovered.runs.length,aiCount);assert.equal(recovered.policy.mode,'off');checks.push('encrypted restore retains metadata and disables captured content');
  await stop('SIGKILL');await rejectedStart(restored);await recoverStorageLock(restored);cookie='';await start(restored);await login();checks.push('crash requires explicit dead-owner lock recovery');
  const path=join(restored,'incidents','state.json');const original=await readFile(path,'utf8');await writeFile(path,'malformed state');await new Promise(resolve=>setTimeout(resolve,2100));assert.equal((await request('/readyz')).status,503);assert.equal((await request('/ai-workloads/runs',input)).status,503);await writeFile(path,original);await new Promise(resolve=>setTimeout(resolve,2100));assert.equal((await request('/readyz')).status,200);checks.push('corrupt storage fails readiness and application writes closed');
  await stop();await rejectedStart(restored,'local-lab');await recoverStorageLock(restored);checks.push('manifest rejects switching the same directory to another environment');
  cookie='';await start(restored,'timeout');await login();
  const pending=request('/investigations',{question:'Why are checkout requests failing?',service:'checkout',environment:'aws-mock',minutes:15});
  for(let i=0;i<100;i++){const report=await(await request('/platform')).json();if(report.activeRequests>=2)break;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal((await request('/investigations',{question:'Why are checkout requests failing?',service:'checkout',environment:'aws-mock',minutes:15})).status,409);
  const stopped=stop();const response=await pending;assert.equal(response.status,200);const investigation=await response.json();assert.equal(investigation.outcome,'inconclusive');assert.equal(investigation.usage.modelCalls,0);assert.equal(await stopped,0);checks.push('telemetry timeout is inconclusive; SIGTERM drains the admitted investigation');
  const times=[...latencies].sort((a,b)=>a-b);
  console.log(JSON.stringify({mode:'local-simulation-resilience',checks,passed:checks.length,burst:{attempted:32,accepted:status.filter(code=>code===200).length,shed:status.filter(code=>code===429).length},controlReadCount:latencies.length,controlP95Ms:times[Math.ceil(times.length*.95)-1],totalDurationMs:performance.now()-began,liveCalls:0,
    limitations:['Small local exercise, not production capacity or availability evidence.','No real model outage, cloud spending, external notification, or cross-account isolation was exercised.']},null,2));
}finally{await stop().catch(()=>undefined);await rm(directory,{recursive:true,force:true});}
