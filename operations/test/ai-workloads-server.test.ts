import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';

test('AI API enforces capture and source boundaries and preserves trace/evaluation incident links across restart', async()=>{
  const directory=await mkdtemp(join(tmpdir(),'aiops-phase5-api-'));const password=randomBytes(24).toString('base64url');const origin='http://127.0.0.1:4396';
  let server: ReturnType<typeof spawn>|undefined;let cookie='';
  const start=async(mode='aws-mock')=>{
    server=spawn(process.execPath,['--import','tsx','src/server.ts'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPS_OPERATOR_PASSWORD:password,OPS_PORT:'4396',OPS_DATA_DIR:mode==='local-lab'?join(directory,'local-only'):directory,OPS_REASONING_MODE:'guided',OPS_TELEMETRY_MODE:mode,OPS_AWS_MOCK_SCENARIO:'failure',OPS_RESPONSE_SCENARIO:'recovered'},stdio:['ignore','pipe','pipe']});
    await Promise.race([once(server.stdout!,'data'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Startup timed out')),10000).unref())]);
  };
  const stop=async()=>{if(server){const exited=once(server,'exit');server.kill('SIGTERM');await exited;server=undefined;}};
  const request=(path:string,data?:unknown,session=cookie,requestOrigin=origin)=>fetch(`${origin}/api/ops${path}`,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',origin:requestOrigin,cookie:session},body:data===undefined?undefined:JSON.stringify(data)});
  const login=async()=>{const response=await request('/login',{password});assert.equal(response.status,200);cookie=response.headers.get('set-cookie')!.split(';')[0];};
  const input={model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'};
  try{
    await start();assert.equal((await request('/ai-workloads')).status,401);assert.equal((await request('/ai-workloads/runs',input)).status,401);await login();
    const initial=await(await request('/ai-workloads')).json();assert.equal(initial.policy.mode,'off');assert.equal(initial.dataset.length,6);
    assert.equal((await request('/ai-workloads/runs',input,cookie,'https://foreign.example')).status,403);
    assert.equal((await request('/ai-workloads/runs',{...input,model:'live-provider'})).status,400);
    assert.equal((await request('/ai-workloads/runs',{...input,promptText:'secret prompt'})).status,400);
    assert.equal((await request('/ai-workloads/capture',{mode:'raw',contentRetentionHours:24,metadataRetentionDays:7})).status,400);
    const healthyResponse=await request('/ai-workloads/runs',input);assert.equal(healthyResponse.status,200);const healthy=await healthyResponse.json();assert.equal(healthy.run.capture,undefined);
    assert.equal((await request('/ai-workloads/capture',{mode:'redacted',contentRetentionHours:1,metadataRetentionDays:7})).status,200);
    const tool=await(await request('/ai-workloads/runs',{...input,scenario:'tool-failure'})).json();assert.equal(tool.run.status,'error');assert.equal(tool.run.quality.available,false);
    assert.match(tool.run.capture.prompt,/REDACTED/);assert.doesNotMatch(JSON.stringify(tool),/learner@example.invalid|synthetic-secret-do-not-store|synthetic-demo-token/);
    const comparisonResponse=await request('/ai-workloads/evaluations',{baseline:{model:'sim-small',prompt:'evidence-v1'},candidate:{model:'sim-large',prompt:'regressed-v2'}});assert.equal(comparisonResponse.status,200);const comparison=await comparisonResponse.json();assert.equal(comparison.evaluation.regressed,true);
    const root=await(await request('/ai-workloads')).json();assert.equal(root.runs.length,14);assert.ok(root.runs.every((run:{capture?:unknown})=>run.capture===undefined));
    const incidents=await(await request('/incidents')).json();assert.equal(incidents.items.length,2);const tools=incidents.items.find((item:{family:string})=>item.family==='ai-tools');const quality=incidents.items.find((item:{family:string})=>item.family==='ai-quality');
    const detail=await(await request(`/incidents/${quality.id}`)).json();assert.equal(detail.events[0].evaluationId,comparison.evaluation.id);
    assert.equal((await request('/alerts',{events:detail.events})).status,400);
    assert.equal((await request(`/incidents/${tools.id}/responses`,{runbook:'correct-inventory-endpoint'})).status,409);
    await stop();cookie='';await start();assert.equal((await request(`/ai-workloads/runs/${tool.run.id}`)).status,401);await login();
    const persisted=await(await request(`/ai-workloads/runs/${tool.run.id}`)).json();assert.deepEqual(persisted.item.spans,tool.run.spans);
    assert.equal((await(await request(`/ai-workloads/evaluations/${comparison.evaluation.id}`)).json()).item.qualityDrop,.5);
    assert.equal((await request('/ai-workloads/capture',{mode:'off',contentRetentionHours:1,metadataRetentionDays:7})).status,200);
    assert.equal((await(await request(`/ai-workloads/runs/${tool.run.id}`)).json()).item.capture,undefined);
    assert.doesNotMatch(await readFile(join(directory,'ai-workloads','state.json'),'utf8'),/learner@example.invalid|synthetic-secret-do-not-store|synthetic-demo-token|"capture"/);
    await stop();cookie='';await start('local-lab');await login();assert.equal((await request('/ai-workloads')).status,409);assert.equal((await request('/ai-workloads/runs',input)).status,409);
  }finally{await stop();await rm(directory,{recursive:true,force:true});}
});
