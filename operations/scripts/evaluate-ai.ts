import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AI_DATASET, AI_MODELS, AI_PROMPTS, AI_SCENARIOS, AI_PRICE_TABLE, AiWorkloads, simulateAiRun, type CapturePolicy} from '../src/ai-workloads.js';
import {Incidents} from '../src/incidents.js';
const policy: CapturePolicy={mode:'off',contentRetentionHours:24,metadataRetentionDays:7};const runs=[];
for(const model of AI_MODELS) for(const prompt of AI_PROMPTS) for(const example of AI_DATASET){
  const run=simulateAiRun({model,prompt,caseId:example.id,scenario:'healthy'},policy);
  const degraded=prompt==='regressed-v2'&&['endpoint-mismatch','missing-telemetry','unrelated-change'].includes(example.id);
  assert.equal(run.quality.score,degraded?0:1);assert.equal(run.status,'ok');assert.equal(run.capture,undefined);
  runs.push({caseId:example.id,model,prompt,scenario:'healthy',quality:run.quality.score,syntheticDurationMs:run.durationMs,fixtureInputTokens:run.usage.inputTokens,fixtureOutputTokens:run.usage.outputTokens,fictionalEstimateUsd:run.cost.estimateUsd});
}
for(const scenario of AI_SCENARIOS){
  const run=simulateAiRun({model:'sim-small',prompt:'evidence-v1',caseId:'endpoint-mismatch',scenario},policy);
  assert.ok(run.usage.toolAttempts<=2&&run.usage.modelCalls<=2);assert.equal(run.quality.available,!['tool-failure','model-throttling','retrieval-failure'].includes(scenario));
  if(['unknown-usage','model-throttling'].includes(scenario))assert.equal(run.cost.estimateUsd,null);
  runs.push({caseId:run.caseId,model:run.model,prompt:run.promptVersion,scenario,quality:run.quality.score,syntheticDurationMs:run.durationMs,fixtureInputTokens:run.usage.inputTokens,fixtureOutputTokens:run.usage.outputTokens,fictionalEstimateUsd:run.cost.estimateUsd});
}
const directory=await mkdtemp(join(tmpdir(),'aiops-ai-evaluation-'));
try{
  const incidents=new Incidents(join(directory,'incidents'));await incidents.initialize();const ai=new AiWorkloads(join(directory,'ai'),events=>incidents.ingest(events));await ai.initialize();
  await ai.simulate({model:'sim-small',prompt:'evidence-v1',caseId:'endpoint-mismatch',scenario:'tool-failure'});
  await ai.simulate({model:'sim-small',prompt:'evidence-v1',caseId:'endpoint-mismatch',scenario:'model-throttling'});
  const comparison=await ai.compare({baseline:{model:'sim-small',prompt:'evidence-v1'},candidate:{model:'sim-small',prompt:'regressed-v2'}});
  const queue=await incidents.list();assert.deepEqual(queue.map(item=>item.family).sort(),['ai-model','ai-quality','ai-tools']);assert.equal(comparison.evaluation.qualityDrop,.5);
  console.log(JSON.stringify({mode:'simulation-only',fixtureChecks:runs.length,passed:runs.length,matchedCases:AI_DATASET.length,comparison:comparison.evaluation,incidentFamilies:queue.map(item=>item.family),
    priceTable:AI_PRICE_TABLE,liveCalls:0,actualCloudChargesUsd:0,runs,
    limitations:['Fixture timing and usage are synthetic, not measured provider performance.','Golden-case rubric results do not establish general agent quality.','Cost estimates use fictional prices; unknown usage remains null.']},null,2));
}finally{await rm(directory,{recursive:true,force:true});}
