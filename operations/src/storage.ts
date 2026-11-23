import {open, mkdir, lstat, readFile, rename, unlink, readdir, chmod, statfs} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {hostname} from 'node:os';
import {randomUUID, randomBytes, createHash, scryptSync, createCipheriv, createDecipheriv} from 'node:crypto';

export type Environment = 'local-lab' | 'aws-mock';
export class StorageError extends Error {}
export const STORE_VERSION = 1;
export const STATE_NAMES = ['incidents/state.json','responses/state.json','ai-workloads/state.json'];
const UUID_FILE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export async function privateDirectory(directory: string) {
  await mkdir(directory,{recursive:true,mode:0o700});const stat=await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new StorageError('Storage directory must be a real private directory.');
  await chmod(directory,0o700);
}
/** POSIX local-filesystem commit: private temp, file fsync, rename, directory fsync. */
let faulted=false;
export function storageFaulted(){return faulted;}
export async function writePrivateJson(path: string, value: unknown) {
  try {await commitJson(path,value);}catch{faulted=true;throw new StorageError('A durable storage commit failed. Writes are disabled until restart and recovery review.');}
}
async function commitJson(path: string, value: unknown) {
  await privateDirectory(dirname(path));const temporary=join(dirname(path),`${randomUUID()}.tmp`);
  const file=await open(temporary,'wx',0o600);
  try {await file.writeFile(JSON.stringify(value));await file.sync();} catch(error) {await file.close();await unlink(temporary).catch(()=>undefined);throw error;}
  await file.close();
  try {await rename(temporary,path);const directory=await open(dirname(path),'r');try{await directory.sync();}finally{await directory.close();}}
  catch(error){await unlink(temporary).catch(()=>undefined);throw error;}
}
export async function readPrivateJson(path: string, maxBytes=1048576): Promise<any> {
  const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes)throw new StorageError('Storage file type or size is invalid.');
  try{return JSON.parse(await readFile(path,'utf8'));}catch{throw new StorageError('Storage JSON is invalid.');}
}
interface Lease {pid:number; host:string; id:string; purpose:string}
export async function acquireStorage(directory: string, purpose='server') {
  await privateDirectory(directory);
  const recovery=join(directory,'.ops.recovery.lock');
  try{await lstat(recovery);throw new StorageError('Offline lock recovery is in progress.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const path=join(directory,'.ops.lock');let handle;
  try{handle=await open(path,'wx',0o600);}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw new StorageError('Storage is locked. Stop its owner or use the explicit offline recover-lock command after a crash.');throw error;}
  const lease:Lease={pid:process.pid,host:hostname(),id:randomUUID(),purpose};
  try{await handle.writeFile(JSON.stringify(lease));await handle.sync();}finally{await handle.close();}
  const release=async()=>{const current=await readPrivateJson(path,4096);if(current.id!==lease.id)throw new StorageError('Storage lock ownership changed.');await unlink(path);};
  try{await lstat(recovery);await release();throw new StorageError('Offline lock recovery is in progress.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  return {release};
}
export async function recoverStorageLock(directory: string) {
  await privateDirectory(directory);const recovery=join(directory,'.ops.recovery.lock');const guard=await open(recovery,'wx',0o600);await guard.close();
  try{
    const path=join(directory,'.ops.lock');const lease=await readPrivateJson(path,4096) as Lease;
    if(lease.host!==hostname()||!Number.isInteger(lease.pid)||lease.pid<=0||typeof lease.id!=='string'||!/^[a-f0-9-]{36}$/.test(lease.id))throw new StorageError('Lock identity cannot be safely recovered.');
    try{process.kill(lease.pid,0);throw new StorageError('The lock owner is still running; recovery is refused.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
    if((await readPrivateJson(path,4096)).id!==lease.id)throw new StorageError('Lock changed during recovery.');await unlink(path);
    return {recovered:true};
  }finally{await unlink(recovery);}
}
export interface StorageManifest {schemaVersion:1; environment:Environment; storeVersion:1; storeId:string; createdAt:string}
export async function stateFiles(directory: string): Promise<string[]> {
  const files:string[]=[];
  for(const name of await readdir(directory)){
    if(['.ops.lock','.ops.recovery.lock'].includes(name)||/^[a-f0-9-]{36}\.tmp$/.test(name)||name.startsWith('.probe-'))continue;
    if(name==='ops-manifest.json'||UUID_FILE.test(name)){files.push(name);continue;}
    if(['incidents','responses','ai-workloads'].includes(name)){
      const stat=await lstat(join(directory,name));if(!stat.isDirectory()||stat.isSymbolicLink())throw new StorageError('Storage subdirectory is invalid.');
      for(const child of await readdir(join(directory,name))){if(child==='state.json')files.push(`${name}/${child}`);else if(!/^[a-f0-9-]{36}\.tmp$/.test(child))throw new StorageError('Unexpected file in state directory.');}
    }else throw new StorageError('Unexpected file in data directory; use a dedicated storage directory.');
  }
  if(files.filter(name=>UUID_FILE.test(name)).length>50)throw new StorageError('Summary storage count exceeds its budget.');return files.sort();
}
export function validateState(name:string, value:any, environment:Environment) {
  const same=(record:any)=>record?.environment===environment;
  let valid=false;
  if(name==='ops-manifest.json')valid=value?.schemaVersion===1&&value.storeVersion===STORE_VERSION&&value.environment===environment&&typeof value.storeId==='string';
  else if(UUID_FILE.test(name))valid=value?.schemaVersion===1&&same(value.investigation)&&`${value.investigation.id}.json`===name&&Array.isArray(value.investigation.evidence)&&Array.isArray(value.investigation.findings)&&Number.isFinite(Date.parse(value.investigation.savedAt));
  else if(name==='incidents/state.json')valid=value?.version===1&&Array.isArray(value.events)&&value.events.length<=1000&&Array.isArray(value.incidents)&&value.incidents.length<=100&&value.events.every(same)&&value.incidents.every(same);
  else if(name==='responses/state.json')valid=value?.schemaVersion===1&&Array.isArray(value.actions)&&value.actions.length<=100&&value.actions.every(same)&&Number.isInteger(value.workload?.revision)&&['http://inventory:8081','http://inventory:9999'].includes(value.workload?.inventoryUrl);
  else if(name==='ai-workloads/state.json')valid=value?.schemaVersion===1&&Array.isArray(value.runs)&&value.runs.length<=100&&value.runs.every(same)&&Array.isArray(value.evaluations)&&value.evaluations.length<=5&&Array.isArray(value.outbox)&&value.outbox.length<=100&&value.outbox.every(same)&&['off','redacted'].includes(value.policy?.mode)&&[1,24,168].includes(value.policy?.contentRetentionHours)&&[7,30].includes(value.policy?.metadataRetentionDays);
  if(!valid)throw new StorageError('State schema or environment is invalid.');
}
export async function bindStorage(directory:string, environment:Environment):Promise<StorageManifest>{
  if(!['local-lab','aws-mock'].includes(environment))throw new StorageError('Unsupported environment.');
  const path=join(directory,'ops-manifest.json');
  try{const manifest=await readPrivateJson(path);validateState('ops-manifest.json',manifest,environment);return manifest;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  // A legacy directory is adopted only if every existing record matches this environment.
  for(const name of await stateFiles(directory))validateState(name,await readPrivateJson(join(directory,name)),environment);
  const manifest:StorageManifest={schemaVersion:1,environment,storeVersion:STORE_VERSION,storeId:randomUUID(),createdAt:new Date().toISOString()};await writePrivateJson(path,manifest);return manifest;
}
export async function inspectStorage(directory:string, environment:Environment, minimumFreeBytes=16777216){
  let probe:string|undefined;
  try{
    const files=await stateFiles(directory);let bytes=0;
    if(!files.includes('ops-manifest.json'))throw new StorageError('Missing manifest.');
    for(const name of files){const path=join(directory,name);validateState(name,await readPrivateJson(path),environment);bytes+=(await lstat(path)).size;}
    const space=await statfs(directory);const freeBytes=space.bavail*space.bsize;if(freeBytes<minimumFreeBytes)throw new StorageError('Storage free-space floor reached.');
    probe=join(directory,`.probe-${randomUUID()}`);const file=await open(probe,'wx',0o600);try{await file.writeFile('ok');await file.sync();}finally{await file.close();}await unlink(probe);probe=undefined;
    return {status:'ready' as const,files:files.length,bytes,freeBytes};
  }catch{if(probe)await unlink(probe).catch(()=>undefined);return {status:'unavailable' as const,files:0,bytes:0,freeBytes:null};}
}
function sanitize(name:string, value:any, backup:boolean, now=Date.now()){
  value=structuredClone(value);
  if(UUID_FILE.test(name)&&Date.parse(value.investigation.savedAt)<now-30*86400000)return undefined;
  if(name==='incidents/state.json'){
    value.incidents=value.incidents.filter((item:any)=>Date.parse(item.lastSeen)>=now-30*86400000);const retained=new Set(value.incidents.flatMap((item:any)=>item.alertIds));value.events=value.events.filter((event:any)=>retained.has(event.id)||Date.parse(event.occurredAt)>=now-30*86400000);
  }
  if(name==='responses/state.json'){
    value.actions=value.actions.filter((item:any)=>Date.parse(item.createdAt)>=now-30*86400000);
    if(backup)for(const action of value.actions){if(action.approval)delete action.approval.sessionHash;if(action.status==='approved'){action.status='proposed';delete action.approval;}if(action.status==='running')action.status='interrupted';}
  }
  if(name==='ai-workloads/state.json'){
    value.runs=value.runs.filter((run:any)=>Date.parse(run.createdAt)+value.policy.metadataRetentionDays*86400000>now);
    for(const run of value.runs)if(run.capture&&(backup||value.policy.mode==='off'||Date.parse(run.capture.expiresAt)<=now||Date.parse(run.capture.capturedAt)+value.policy.contentRetentionHours*3600000<=now))delete run.capture;
    const retained=new Set(value.runs.map((run:any)=>run.id));value.evaluations=value.evaluations.filter((item:any)=>[...item.baseline.runIds,...item.candidate.runIds].every(id=>retained.has(id)));
    value.outbox=value.outbox.filter((event:any)=>retained.has(event.runId)&&Date.parse(event.occurredAt)>=now-86400000);
    if(backup)value.policy.mode='off';
  }
  return value;
}
export async function pruneStorage(directory:string, environment:Environment, eraseCapture=false){
  const lease=await acquireStorage(directory,'offline-prune');
  try{
    await bindStorage(directory,environment);let removed=0;
    for(const name of await stateFiles(directory)){
      const path=join(directory,name);const current=await readPrivateJson(path);validateState(name,current,environment);const next=sanitize(name,current,false);
      if(next===undefined){await unlink(path);removed++;continue;}
      if(eraseCapture&&name==='ai-workloads/state.json'){next.policy.mode='off';for(const run of next.runs)delete run.capture;}
      await writePrivateJson(path,next);
    }return {removed,contentErased:eraseCapture};
  }finally{await lease.release();}
}
export async function backupStorage(directory:string, environment:Environment, output:string, passphrase:string){
  if(passphrase.length<16)throw new StorageError('Backup passphrase must have at least 16 characters.');
  if(/(?:^|\/)docusaurus\/(?:build|static)(?:\/|$)/.test(resolve(output)))throw new StorageError('Backups must not be placed in public site directories.');
  if(resolve(output).startsWith(`${resolve(directory)}/`))throw new StorageError('Backup must be outside the live data directory.');
  const lease=await acquireStorage(directory,'offline-backup');
  try{
    const manifest=await bindStorage(directory,environment);const files=[];
    for(const name of await stateFiles(directory)){const raw=await readPrivateJson(join(directory,name));validateState(name,raw,environment);const clean=sanitize(name,raw,true);if(clean===undefined)continue;const content=JSON.stringify(clean);files.push({name,content,sha256:digest(content)});}
    const payload=JSON.stringify({format:1,createdAt:new Date().toISOString(),environment,storeVersion:STORE_VERSION,sourceStoreId:manifest.storeId,captureOmitted:true,files});
    const salt=randomBytes(16),iv=randomBytes(12),key=scryptSync(passphrase,salt,32);const cipher=createCipheriv('aes-256-gcm',key,iv);
    const encrypted=Buffer.concat([cipher.update(payload,'utf8'),cipher.final()]);key.fill(0);
    const file=await open(output,'wx',0o600);try{await file.writeFile(JSON.stringify({format:1,algorithm:'aes-256-gcm+scrypt',salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}));await file.sync();}finally{await file.close();}
    const parent=await open(dirname(output),'r');try{await parent.sync();}finally{await parent.close();}
    return {files:files.length,captureOmitted:true,encrypted:true};
  }finally{await lease.release();}
}
export async function restoreStorage(input:string, directory:string, environment:Environment, passphrase:string){
  if(passphrase.length<16)throw new StorageError('Backup passphrase must have at least 16 characters.');
  const envelope=await readPrivateJson(input,134217728);if(envelope.format!==1||envelope.algorithm!=='aes-256-gcm+scrypt')throw new StorageError('Backup format is unsupported.');
  let backup:any;
  try{
    const salt=Buffer.from(envelope.salt,'base64'),iv=Buffer.from(envelope.iv,'base64'),tag=Buffer.from(envelope.tag,'base64');if(salt.length!==16||iv.length!==12||tag.length!==16)throw new Error();
    const key=scryptSync(passphrase,salt,32);try{const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAuthTag(tag);backup=JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data,'base64')),decipher.final()]).toString('utf8'));}finally{key.fill(0);}
  }catch{throw new StorageError('Backup authentication failed; no files restored.');}
  if(backup.format!==1||backup.storeVersion!==STORE_VERSION||backup.environment!==environment||backup.captureOmitted!==true||!Array.isArray(backup.files)||backup.files.length>54)throw new StorageError('Backup environment, version, or inventory is invalid.');
  const names=new Set<string>();
  for(const file of backup.files){if(typeof file.name!=='string'||(!STATE_NAMES.includes(file.name)&&file.name!=='ops-manifest.json'&&!UUID_FILE.test(file.name))||names.has(file.name)||typeof file.content!=='string'||Buffer.byteLength(file.content)>1048576||digest(file.content)!==file.sha256)throw new StorageError('Backup file inventory or checksum is invalid.');names.add(file.name);validateState(file.name,JSON.parse(file.content),environment);}
  if(!names.has('ops-manifest.json'))throw new StorageError('Backup has no storage manifest.');
  try{if((await readdir(directory)).length)throw new StorageError('Restore requires a new empty destination; existing state is never overwritten.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  await privateDirectory(directory);
  const lease=await acquireStorage(directory,'offline-restore');const marker=join(directory,'RESTORE_INCOMPLETE');
  try{
    await writePrivateJson(marker,{status:'incomplete'});
    for(const file of backup.files){let value=sanitize(file.name,JSON.parse(file.content),true);if(value===undefined)continue;if(file.name==='ops-manifest.json')value={...value,storeId:randomUUID(),restoredAt:new Date().toISOString()};await writePrivateJson(join(directory,file.name),value);}
    await unlink(marker);return {restored:true,files:backup.files.length,environment,captureEnabled:false};
  }finally{await lease.release();}
}
