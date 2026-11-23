import {test} from 'node:test';
import assert from 'node:assert/strict';
import {modelSettings, enrich, modelInput} from '../src/model.js';
import {analyze} from '../src/analyze.js';

function item() {
  const now = new Date().toISOString();
  return analyze('Why is checkout failing?', 15, Date.now() - 900000, Date.now(), {evidence: [{id: 'trace-1', kind: 'traces', title: 'Failed request', summary: 'Dependency error', query: 'fixed', source: 'Jaeger', retrievedAt: now, data: {error: true}}], traces: [], logs: [], errorSeries: [], gaps: [], toolCalls: 6});
}
const settings = {modelId: 'configured-test-model', region: 'us-east-1'};
test('model access is disabled unless explicitly configured', () => {
  assert.equal(modelSettings({}), undefined);
  assert.throws(() => modelSettings({OPS_REASONING_MODE: 'bedrock'}));
  assert.deepEqual(modelSettings({OPS_REASONING_MODE: 'bedrock', OPS_BEDROCK_MODEL_ID: settings.modelId}), {...settings, guardrailId: undefined, guardrailVersion: undefined});
});
test('accepted model hypotheses retain evidence references and remain qualified', async () => {
  const result = await enrich(item(), settings, async input => {
    assert.equal(JSON.parse(input).evidence[0].id, 'trace-1');
    return {text: JSON.stringify({hypotheses: [{title: 'Check the dependency', detail: 'The dependency call may be involved; validate it.', evidenceIds: ['trace-1']}]})};
  });
  assert.equal(result.mode, 'bedrock');assert.equal(result.model?.status, 'used');
  assert.equal(result.findings.at(-1)?.origin, 'bedrock');assert.equal(result.usage.modelCalls, 1);
  assert(result.gaps.some(gap => gap.includes('unverified')));
});
test('invented evidence IDs, invalid output, and provider failures fall back without AI findings', async () => {
  for (const reason of [
    async () => ({text: JSON.stringify({hypotheses: [{title: 'Invented cause', detail: 'Not supported.', evidenceIds: ['invented']}]})}),
    async () => ({text: '<script>not JSON</script>'}),
    async () => {throw new Error('provider unavailable');},
  ]) {
    const result = await enrich(item(), settings, reason);
    assert.equal(result.mode, 'guided-evidence');assert.equal(result.model?.status, 'failed');
    assert(!result.findings.some(finding => finding.origin === 'bedrock'));
    assert(result.gaps.some(gap => gap.includes('no model hypothesis was accepted')));
  }
});
test('model inputs carry a bounded evidence excerpt rather than arbitrary full payloads', () => {
  const data = item();data.evidence[0].data = {text: 'x'.repeat(50000)};
  assert(modelInput(data).length < 24000);
});
test('model reasoning is skipped without request evidence', async () => {
  const data = item();data.evidence = [];
  const result = await enrich(data, settings, async () => {throw new Error('must not be invoked');});
  assert.equal(result.usage.modelCalls, 0);
  assert(result.gaps.some(gap => gap.includes('skipped')));
});
