import assert from 'node:assert/strict';
import {investigateAws, mockAwsReaders} from '../src/aws-investigation.js';

// Exercise the same four-source path as the API without clients or credentials.
const result = await investigateAws('Why are checkout requests failing?', 15, mockAwsReaders('failure'));
assert.equal(result.evidence.length, 4);
assert.equal(result.aws?.validation, 'mock-only');
assert.equal(result.usage.toolCalls, 5);
assert.equal(result.usage.modelCalls, 0);
assert(result.findings.some(item => item.type === 'hypothesis' && item.evidenceIds.length === 3));
assert(result.timeline.some(item => item.title.includes('deployment.configured')));
console.log(JSON.stringify(result, null, 2));
