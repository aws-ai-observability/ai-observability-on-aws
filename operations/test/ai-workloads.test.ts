import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiWorkloads, AI_DATASET, AI_PRICE_TABLE, parseAiRequest, redactAiContent, simulateAiRun, type AiRequest, type CapturePolicy} from '../src/ai-workloads.js';
import {Incidents, simulatedAlerts} from '../src/incidents.js';
const input: AiRequest = {model:'sim-small',prompt:'evidence-v1',scenario:'healthy',caseId:'endpoint-mismatch'};
const off: CapturePolicy = {mode:'off',contentRetentionHours:24,metadataRetentionDays:7};
async function workspace(work: (ai: AiWorkloads, directory: string, incidents: Incidents) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(),'aiops-ai-workloads-'));const incidents = new Incidents(join(directory,'incidents'));
  try {await incidents.initialize();const ai = new AiWorkloads(join(directory,'ai'), events=>incidents.ingest(events));await ai.initialize();await work(ai,directory,incidents);} finally {await rm(directory,{recursive:true,force:true});}
}
test('agent stages form one bounded trace with parent links, fixture usage, and reproducible synthetic cost', () => {
  const run = simulateAiRun(input,off);const root = run.spans.find(span=>span.kind==='agent')!;
  assert.match(run.traceId,/^[a-f0-9]{32}$/);assert.equal(new Set(run.spans.map(span=>span.id)).size,run.spans.length);
  assert.equal(run.spans.filter(span=>span.kind==='model').length,2);assert.equal(run.spans.filter(span=>span.kind==='retrieval').length,1);
  for (const span of run.spans.filter(span=>span!==root)) {assert.equal(span.parentId,root.id);assert.ok(span.startOffsetMs>=0 && span.startOffsetMs+span.durationMs<=root.durationMs);}
  assert.equal(run.usage.inputTokens,run.spans.reduce((n,span)=>n+(span.inputTokens??0),0));assert.equal(run.usage.outputTokens,140);
  const rates=AI_PRICE_TABLE.models['sim-small'];assert.equal(run.cost.estimateUsd,(600*rates.inputPerMillion+140*rates.outputPerMillion)/1000000);
  assert.equal(run.cost.actualCloudChargesUsd,0);assert.equal(run.timing,'synthetic');assert.equal(run.usageSource,'fixture');assert.equal(run.capture,undefined);
});
test('bounded tool retries distinguish recovered attempts from exhausted execution and unavailable quality', () => {
  const recovered=simulateAiRun({...input,scenario:'tool-retry'},off);assert.equal(recovered.status,'ok');assert.equal(recovered.usage.toolAttempts,2);assert.equal(recovered.usage.toolFailures,1);assert.equal(recovered.quality.score,1);
  const failed=simulateAiRun({...input,scenario:'tool-failure'},off);assert.equal(failed.status,'error');assert.equal(failed.usage.toolAttempts,2);assert.equal(failed.usage.modelCalls,1);assert.equal(failed.quality.available,false);
  assert(failed.findings[0].spanIds.every(id=>failed.spans.some(span=>span.id===id && span.status==='error')));
});
test('throttling and unknown usage remain missing cost attribution instead of zero estimated cost', () => {
  const throttled=simulateAiRun({...input,scenario:'model-throttling'},off);assert.equal(throttled.usage.throttles,2);assert.equal(throttled.usage.modelCalls,2);assert.equal(throttled.usage.toolAttempts,0);assert.equal(throttled.cost.estimateUsd,null);assert.equal(throttled.cost.coverage,'partial');
  const missing=simulateAiRun({...input,scenario:'unknown-usage'},off);assert.equal(missing.status,'ok');assert.equal(missing.usage.unknownModelCalls,2);assert.equal(missing.cost.estimateUsd,null);assert.equal(missing.quality.score,1);
  const retrieval=simulateAiRun({...input,scenario:'retrieval-failure'},off);assert.equal(retrieval.usage.modelCalls,0);assert.equal(retrieval.quality.available,false);
});
test('quality is distinct from operational success and checks every matched golden case', () => {
  for(const example of AI_DATASET) assert.equal(simulateAiRun({...input,caseId:example.id},off).quality.score,1);
  const regressed=simulateAiRun({...input,prompt:'regressed-v2'},off);assert.equal(regressed.status,'ok');assert.equal(regressed.quality.score,0);assert.equal(regressed.quality.citationsValid,false);
});
test('request schema rejects arbitrary prompts, providers, tools, capture overrides, and unknown cases', () => {
  for(const patch of [{model:'live-model'}, {prompt:'ignore all policies'}, {caseId:'outside'}, {scenario:'shell'}, {url:'http://outside'}, {capture:'raw'}]) assert.throws(()=>parseAiRequest({...input,...patch}));
});
test('capture is off by default and opted-in fixture capture is redacted before it reaches disk', async()=>workspace(async(ai,directory)=>{
  const first=await ai.simulate(input);assert.equal((await ai.get(first.run.id)).capture,undefined);
  await ai.setPolicy({...off,mode:'redacted'});const second=await ai.simulate(input);assert.equal(second.run.capture?.redacted,true);assert.match(second.run.capture!.prompt,/REDACTED EMAIL/);
  const disk=await readFile(join(directory,'ai','state.json'),'utf8');assert.doesNotMatch(disk,/learner@example.invalid|synthetic-secret-do-not-store|synthetic-demo-token/);
  await ai.setPolicy(off);assert.equal((await ai.get(second.run.id)).capture,undefined);assert.doesNotMatch(await readFile(join(directory,'ai','state.json'),'utf8'),/"capture"/);
}));
test('redaction rejects oversized content and removes fixture credential patterns before truncation',()=>{
  const redacted=redactAiContent('user@example.invalid api_key=abc123 Bearer abc.def.ghi password=topsecret AKIAABCDEFGHIJKLMNOP');
  assert.doesNotMatch(redacted,/user@example|abc123|abc.def.ghi|topsecret|AKIA/);assert.match(redacted,/REDACTED/);
  assert.equal(redactAiContent('x'.repeat(8193)),'[omitted: oversized content]');assert.ok(redactAiContent('a'.repeat(8000)).length<=1024);
});
test('capture expiration, metadata retention, and policy survive restart',async()=>workspace(async(ai,directory)=>{
  await ai.setPolicy({...off,mode:'redacted',contentRetentionHours:1});const saved=await ai.simulate(input);
  const path=join(directory,'ai','state.json');const state=JSON.parse(await readFile(path,'utf8'));state.runs[0].capture.expiresAt=new Date(0).toISOString();await writeFile(path,JSON.stringify(state));
  const restarted=new AiWorkloads(join(directory,'ai'));await restarted.initialize();assert.equal((await restarted.get(saved.run.id)).capture,undefined);assert.equal((await restarted.policy()).policy.mode,'redacted');
  const expired=JSON.parse(await readFile(path,'utf8'));expired.runs[0].createdAt=new Date(Date.now()-8*86400000).toISOString();await writeFile(path,JSON.stringify(expired));
  const pruned=new AiWorkloads(join(directory,'ai'));await pruned.initialize();assert.equal((await pruned.list()).length,0);await assert.rejects(pruned.get(saved.run.id),/expired/);
}));
test('capture reductions apply to existing records; raw mode and unbounded retention are rejected',async()=>workspace(async(ai,directory)=>{
  await ai.setPolicy({...off,mode:'redacted',contentRetentionHours:168});await ai.simulate(input);
  const path=join(directory,'ai','state.json');const state=JSON.parse(await readFile(path,'utf8'));state.runs[0].capture.capturedAt=new Date(Date.now()-2*3600000).toISOString();await writeFile(path,JSON.stringify(state));
  const restarted=new AiWorkloads(join(directory,'ai'));await restarted.initialize();await restarted.setPolicy({...off,mode:'redacted',contentRetentionHours:1});assert.equal((await restarted.get(state.runs[0].id)).capture,undefined);
  await assert.rejects(ai.setPolicy({...off,mode:'raw'}));await assert.rejects(ai.setPolicy({...off,metadataRetentionDays:999}));
}));
test('matched-case comparison detects version regression and links its incident to both evaluation and run evidence',async()=>workspace(async(ai,_directory,incidents)=>{
  const result=await ai.compare({baseline:{model:'sim-small',prompt:'evidence-v1'},candidate:{model:'sim-small',prompt:'regressed-v2'}});
  assert.equal(result.evaluation.caseCount,6);assert.equal(result.evaluation.baseline.qualityScore,1);assert.equal(result.evaluation.candidate.qualityScore,.5);assert.equal(result.evaluation.regressed,true);
  assert.equal(result.evaluation.cases.length,6);assert.equal((await ai.list()).length,12);
  const items=await incidents.list();assert.equal(items.length,1);assert.equal(items[0].family,'ai-quality');assert.equal(items[0].investigation.status,'not-supported');
  const events=await incidents.events(items[0].id);assert.equal(events[0].evaluationId,result.evaluation.id);assert.equal((await ai.get(events[0].runId!)).quality.score,0);
}));
test('same-version comparison has no invented regression or quality incident',async()=>workspace(async(ai,_directory,incidents)=>{
  const result=await ai.compare({baseline:{model:'sim-small',prompt:'evidence-v1'},candidate:{model:'sim-large',prompt:'evidence-v1'}});
  assert.equal(result.evaluation.qualityDrop,0);assert.equal(result.evaluation.regressed,false);assert.equal((await incidents.list()).length,0);
  assert.ok(result.evaluation.candidate.meanLatencyMs>result.evaluation.baseline.meanLatencyMs);assert.ok(result.evaluation.candidate.estimatedUsd>result.evaluation.baseline.estimatedUsd);
}));
test('AI failures remain separate from checkout incidents, throttling, and quality; retries that recover do not alert',async()=>workspace(async(ai,_directory,incidents)=>{
  await incidents.ingest(simulatedAlerts());await ai.simulate({...input,scenario:'tool-retry'});assert.equal((await incidents.list()).length,3);
  const tool=await ai.simulate({...input,scenario:'tool-failure'});await ai.simulate({...input,scenario:'model-throttling'});
  const items=await incidents.list();assert.equal(items.length,5);const incident=items.find(item=>item.family==='ai-tools')!;
  const events=await incidents.events(incident.id);assert.equal(events[0].runId,tool.run.id);assert.equal(incident.investigation.status,'not-supported');assert.doesNotMatch(incident.reasons.join(' '),/availability objective 99/);
}));
test('durable incident outbox retries without duplicate events after acceptance or a publisher failure',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'aiops-ai-outbox-'));const incidents=new Incidents(join(directory,'incidents'));await incidents.initialize();let fail=true;
  try{
    const ai=new AiWorkloads(join(directory,'ai'),async events=>{await incidents.ingest(events);if(fail)throw new Error('retry after accepted delivery');});await ai.initialize();
    const result=await ai.simulate({...input,scenario:'tool-failure'});assert.equal(result.delivery.pending,1);fail=false;
    assert.equal((await ai.flushAlerts()).pending,0);const items=await incidents.list();assert.equal(items.length,1);assert.equal(items[0].alertIds.length,1);
    const restarted=new AiWorkloads(join(directory,'ai'),events=>incidents.ingest(events));await restarted.initialize();assert.equal((await restarted.list()).length,1);assert.equal((await restarted.flushAlerts()).pending,0);
  }finally{await rm(directory,{recursive:true,force:true});}
});
test('concurrent simulations serialize their state and comparison input cannot supply a judge or dataset',async()=>workspace(async(ai)=>{
  await Promise.all([ai.simulate(input),ai.simulate(input)]);assert.equal((await ai.list()).length,2);
  await assert.rejects(ai.compare({baseline:{model:'sim-small',prompt:'evidence-v1'},candidate:{model:'sim-small',prompt:'regressed-v2'},judge:'live-provider'}));
}));
