import {test} from 'node:test';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,stat,mkdir,symlink,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,randomUUID} from 'node:crypto';
import {hostname} from 'node:os';
import {acquireStorage,bindStorage,backupStorage,restoreStorage,pruneStorage,inspectStorage,recoverStorageLock,readPrivateJson,writePrivateJson} from '../src/storage.js';
import {Platform,routeLabel} from '../src/platform.js';
import {AiWorkloads} from '../src/ai-workloads.js';
import {Incidents,simulatedAlerts} from '../src/incidents.js';
async function fixture(work:(directory:string)=>Promise<void>){const directory=await mkdtemp(join(tmpdir(),'aiops-hardening-'));try{await work(directory);}finally{await rm(directory,{recursive:true,force:true});}}
test('storage lock blocks second writer and online maintenance; manifest rejects another environment',async()=>fixture(async directory=>{
  const lease=await acquireStorage(directory);await bindStorage(directory,'aws-mock');
  await assert.rejects(acquireStorage(directory),/locked/);await assert.rejects(pruneStorage(directory,'aws-mock'),/locked/);await assert.rejects(bindStorage(directory,'local-lab'),/environment/);
  await assert.rejects(recoverStorageLock(directory),/still running/);await lease.release();const next=await acquireStorage(directory);await next.release();
}));
test('legacy mixed environment records are rejected rather than silently adopted',async()=>fixture(async directory=>{
  const id=randomUUID();await writePrivateJson(join(directory,`${id}.json`),{schemaVersion:1,investigation:{id,environment:'local-lab',evidence:[],findings:[],savedAt:new Date().toISOString()}});
  await assert.rejects(bindStorage(directory,'aws-mock'),/environment/);await bindStorage(directory,'local-lab');
}));
test('durable writes replace atomically with private permissions; symlink state is rejected',async()=>fixture(async directory=>{
  const path=join(directory,'state.json');await writePrivateJson(path,{revision:1});await writePrivateJson(path,{revision:2});assert.deepEqual(await readPrivateJson(path),{revision:2});assert.equal((await stat(path)).mode&0o777,0o600);
  await symlink(path,join(directory,'linked.json'));await assert.rejects(readPrivateJson(join(directory,'linked.json')),/type or size/);
  await symlink(directory,join(directory,'linked-dir'));await assert.rejects(acquireStorage(join(directory,'linked-dir')),/real private directory/);
}));
test('readiness detects malformed state, wrong environment, and the free-space floor without exposing file contents',async()=>fixture(async directory=>{
  await bindStorage(directory,'aws-mock');const incidents=new Incidents(join(directory,'incidents'));await incidents.initialize();
  assert.equal((await inspectStorage(directory,'aws-mock',0)).status,'ready');assert.equal((await inspectStorage(directory,'local-lab',0)).status,'unavailable');assert.equal((await inspectStorage(directory,'aws-mock',Number.MAX_SAFE_INTEGER)).status,'unavailable');
  await writeFile(join(directory,'incidents','state.json'),'sensitive malformed payload');const result=await inspectStorage(directory,'aws-mock',0);assert.equal(result.status,'unavailable');assert.doesNotMatch(JSON.stringify(result),/sensitive/);
}));
test('encrypted backup/restore preserves records while excluding capture, approvals, and session material',async()=>fixture(async directory=>{
  const source=join(directory,'source'),target=join(directory,'restored'),backup=join(directory,'snapshot.enc');await mkdir(source);await bindStorage(source,'aws-mock');
  const incidents=new Incidents(join(source,'incidents'));await incidents.initialize();await incidents.ingest(simulatedAlerts());
  const ai=new AiWorkloads(join(source,'ai-workloads'));await ai.initialize();await ai.setPolicy({mode:'redacted',contentRetentionHours:24,metadataRetentionDays:7});await ai.simulate({model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'});
  await writePrivateJson(join(source,'responses','state.json'),{schemaVersion:1,workload:{revision:1,version:'simulated-v1',inventoryUrl:'http://inventory:9999'},actions:[{id:randomUUID(),environment:'aws-mock',createdAt:new Date().toISOString(),status:'approved',approval:{by:'local-operator',sessionHash:'DO-NOT-RETAIN-SESSION'},audit:[]}]});
  const passphrase=randomBytes(32).toString('hex');await assert.rejects(backupStorage(source,'aws-mock',join(directory,'docusaurus/build/state.enc'),passphrase),/public site/);const saved=await backupStorage(source,'aws-mock',backup,passphrase);assert.equal(saved.encrypted,true);assert.equal((await stat(backup)).mode&0o777,0o600);assert.doesNotMatch(await readFile(backup,'utf8'),/DO-NOT-RETAIN|endpoint-mismatch/);
  await assert.rejects(restoreStorage(backup,target,'local-lab',passphrase),/environment/);await assert.rejects(restoreStorage(backup,target,'aws-mock','wrong-passphrase-long-enough'),/authentication/);
  await restoreStorage(backup,target,'aws-mock',passphrase);const aiState=await readPrivateJson(join(target,'ai-workloads','state.json'));assert.equal(aiState.runs.length,1);assert.equal(aiState.runs[0].capture,undefined);assert.equal(aiState.policy.mode,'off');
  const actions=await readPrivateJson(join(target,'responses','state.json'));assert.equal(actions.actions[0].status,'proposed');assert.equal(actions.actions[0].approval,undefined);
  assert.equal((await readPrivateJson(join(target,'incidents','state.json'))).incidents.length,3);await assert.rejects(restoreStorage(backup,target,'aws-mock',passphrase),/empty destination/);
}));
test('backup authentication detects corruption before writing a restore target',async()=>fixture(async directory=>{
  const source=join(directory,'source');await mkdir(source);await bindStorage(source,'aws-mock');const path=join(directory,'backup.enc');const password='long-backup-test-passphrase';await backupStorage(source,'aws-mock',path,password);
  const payload=JSON.parse(await readFile(path,'utf8'));const data=Buffer.from(payload.data,'base64');data[0]^=1;payload.data=data.toString('base64');await writeFile(path,JSON.stringify(payload));await assert.rejects(restoreStorage(path,join(directory,'target'),'aws-mock',password),/authentication/);
  await assert.rejects(lstat(join(directory,'target')));
}));
test('offline pruning deletes expired summaries and captured text without erasing current metadata',async()=>fixture(async directory=>{
  await bindStorage(directory,'aws-mock');const id=randomUUID();await writePrivateJson(join(directory,`${id}.json`),{schemaVersion:1,investigation:{id,environment:'aws-mock',evidence:[],findings:[],savedAt:new Date(Date.now()-31*86400000).toISOString()}});
  const ai=new AiWorkloads(join(directory,'ai-workloads'));await ai.initialize();await ai.setPolicy({mode:'redacted',contentRetentionHours:24,metadataRetentionDays:7});await ai.simulate({model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'});
  const result=await pruneStorage(directory,'aws-mock',true);assert.equal(result.removed,1);const state=await readPrivateJson(join(directory,'ai-workloads','state.json'));assert.equal(state.runs.length,1);assert.equal(state.runs[0].capture,undefined);assert.equal(state.policy.mode,'off');
}));
test('explicit stale-lock recovery verifies a dead same-host process and refuses unknown ownership',async()=>fixture(async directory=>{
  // A child that has already exited provides a demonstrably dead PID without guessing one.
  const {spawn}=await import('node:child_process');const child=spawn(process.execPath,['-e','process.exit(0)']);await once(child,'exit');
  await writePrivateJson(join(directory,'.ops.lock'),{pid:child.pid,host:hostname(),id:randomUUID(),purpose:'server'});assert.equal((await recoverStorageLock(directory)).recovered,true);
  await writePrivateJson(join(directory,'.ops.lock'),{pid:child.pid,host:'foreign-host',id:randomUUID(),purpose:'server'});await assert.rejects(recoverStorageLock(directory),/identity/);
}));
test('platform metrics use bounded route labels, process-local samples, and insufficient-data SLO states',async()=>fixture(async directory=>{
  await bindStorage(directory,'aws-mock');const platform=new Platform(directory,'aws-mock','test-release',2,0);assert.equal(platform.admit(),true);assert.equal(platform.admit(),true);assert.equal(platform.admit(),false);platform.leave();platform.leave();
  assert.equal(routeLabel('/api/ops/ai-workloads/runs/12345678-1234-4234-8234-123456789abc'),'/ai-workloads/runs/:id');assert.equal(routeLabel('/api/ops/private-secret'),'other');
  for(let i=0;i<99;i++)platform.record('/api/ops/incidents','GET',200,10);let report=await platform.report();assert.equal(report.sli.availabilityStatus,'insufficient-data');
  platform.record('/api/ops/incidents','GET',500,600);report=await platform.report();assert.equal(report.sli.eligibleRequests,100);assert.equal(report.sli.availabilityStatus,'breached');assert.equal(report.sli.controlP95Ms,10);
  platform.record('/api/ops/private-secret','UNBOUNDED_METHOD',403,1);const metrics=platform.metrics();assert.doesNotMatch(metrics,/private-secret|UNBOUNDED_METHOD/);assert.match(metrics,/route="other",method="OTHER"/);
}));

test('a failed durable commit disables readiness until process restart and recovery review',async()=>fixture(async directory=>{
  await bindStorage(directory,'aws-mock');await mkdir(join(directory,'cannot-replace-directory'));
  await assert.rejects(writePrivateJson(join(directory,'cannot-replace-directory'),{revision:1}),/durable storage commit failed/);
  const platform=new Platform(directory,'aws-mock','faulted',2,0);assert.equal((await platform.readiness()).status,'unavailable');
}));
