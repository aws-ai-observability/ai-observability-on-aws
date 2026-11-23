import {test} from 'node:test';
import assert from 'node:assert/strict';
import {investigateAws, mockAwsReaders, telemetrySettings} from '../src/aws-investigation.js';
import {ASSUMED_AWS_SCOPE} from '../src/aws-telemetry.js';

for (const scenario of ['failure', 'healthy', 'empty', 'denied', 'timeout'] as const) {
  test(`AWS investigation handles ${scenario} without inventing causes`, async () => {
    const keepAlive = setTimeout(() => {}, 1000);
    try {
      const result = await investigateAws('Why are checkout requests failing?', 15, mockAwsReaders(scenario), 30);
      assert.equal(result.environment, 'aws-mock');
      assert.deepEqual(result.aws, {scope: ASSUMED_AWS_SCOPE, validation: 'mock-only'});
      assert.equal(result.outcome, scenario === 'failure' ? 'failures-observed' : scenario === 'healthy' ? 'no-failures-observed' : 'inconclusive');
      assert.equal(result.usage.modelCalls, 0);
      assert.equal(result.usage.toolCalls, ['failure', 'healthy'].includes(scenario) ? 5 : 4);
      assert.ok(result.findings.every(finding => finding.evidenceIds.every(id => result.evidence.some(entry => entry.id === id))));
      for (const evidence of result.evidence) {
        assert.deepEqual(evidence.scope, ASSUMED_AWS_SCOPE);
        assert.match(evidence.source, /Simulated/);
        assert.ok(Date.parse(evidence.retrievedAt));
      }
      if (scenario === 'timeout' || scenario === 'denied') {
        assert.equal(result.evidence.length, 0);
        assert.match(result.gaps.join(' '), /source failed/);
      }
      if (scenario === 'failure') assert.match(result.findings.find(finding => finding.title.includes('error counts'))!.detail, /do not establish a population error ratio/);
    } finally {clearTimeout(keepAlive);}
  });
}

test('configuration rejects live access, arbitrary environments, and model calls in simulation', () => {
  assert.equal(telemetrySettings({}).environment, 'local-lab');
  assert.throws(() => telemetrySettings({OPS_TELEMETRY_MODE: 'aws'}), /Live AWS access is not enabled/);
  assert.throws(() => telemetrySettings({OPS_TELEMETRY_MODE: 'aws-mock', OPS_REASONING_MODE: 'bedrock'}), /no AWS calls/);
  assert.throws(() => telemetrySettings({OPS_TELEMETRY_MODE: 'aws-mock', OPS_AWS_MOCK_SCENARIO: 'arbitrary'}));
});
