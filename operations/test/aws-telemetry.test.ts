import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectAssumedAws, type AwsReaders} from '../src/aws-telemetry.js';

const start = Date.parse('2026-11-23T12:00:00Z');
const end = start + 15 * 60000;
const metadata = {$metadata: {httpStatusCode: 200}};
const empty: AwsReaders = {
  metrics: {send: async () => ({...metadata, MetricDataResults: []})},
  logs: {send: async () => ({...metadata, events: []})},
};

test('assumed AWS collection fixes scope and sanitizes correlation evidence', async () => {
  const result = await collectAssumedAws(start, end, {
    metrics: {send: async command => {
      assert.equal(command.input.MetricDataQueries?.[0].MetricStat?.Metric?.Namespace, 'AIOps/Checkout');
      assert.equal(command.input.MetricDataQueries?.[0].MetricStat?.Metric?.Dimensions?.[0].Value, 'checkout');
      return {...metadata, MetricDataResults: [{Id: 'errors', StatusCode: 'Complete', Timestamps: [new Date(start + 60000), new Date(start - 60000)], Values: [2, 99]}]};
    }},
    logs: {send: async command => {
      assert.equal(command.input.logGroupName, '/aiops/development/checkout');
      assert.equal(command.input.unmask, false);
      return {...metadata, events: [{eventId: 'one', timestamp: start + 1000, message: JSON.stringify({
        'service.name': 'checkout', 'service.version': '1.1', message: 'checkout.failed',
        trace_id: 'a'.repeat(32), span_id: 'b'.repeat(16), password: 'never-retain-this',
      })}]};
    }},
  });
  assert.equal(result.validation, 'mock-only');
  assert.equal(result.scope.account, 'ACCOUNT_ID_PENDING');
  assert.equal(result.toolCalls, 2);
  assert.equal((result.evidence.find(item => item.kind === 'metrics')!.data as unknown[]).length, 1);
  assert.match(JSON.stringify(result.evidence), /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  assert.doesNotMatch(JSON.stringify(result), /never-retain-this/);
});

test('empty log pages continue and repeated tokens stop with a visible gap', async () => {
  let calls = 0;
  const result = await collectAssumedAws(start, end, {...empty,
    logs: {send: async command => {
      calls++;
      assert.equal(command.input.nextToken, calls === 1 ? undefined : 'repeat');
      return {...metadata, events: [], nextToken: 'repeat'};
    }},
  });
  assert.equal(calls, 2);
  assert.match(result.gaps.join(' '), /repeated token/);
  assert.match(result.gaps.join(' '), /does not establish/);
});

test('partial metrics and page limits remain explicit; invalid points are omitted', async () => {
  let calls = 0;
  const result = await collectAssumedAws(start, end, {...empty,
    metrics: {send: async () => ({...metadata, NextToken: `page-${++calls}`, MetricDataResults: [
      {Id: 'requests', StatusCode: 'PartialData', Timestamps: [new Date(start + 1000), new Date(start + 2000)], Values: [NaN, -1]},
    ]})},
  });
  assert.equal(calls, 2);
  assert.equal(result.toolCalls, 3);
  assert.match(result.gaps.join(' '), /incomplete data.*page limit/);
  assert.deepEqual(result.evidence.find(item => item.kind === 'metrics')?.data, []);
});

test('access denial produces a source gap without leaking provider messages', async () => {
  const error = new Error('sensitive AWS error details');
  error.name = 'AccessDeniedException';
  const result = await collectAssumedAws(start, end, {...empty, metrics: {send: async () => {throw error;}}});
  assert.match(result.gaps.join(' '), /Metrics source failed \(AccessDeniedException\)/);
  assert.doesNotMatch(JSON.stringify(result), /sensitive AWS error/);
  assert.equal(result.evidence.some(item => item.kind === 'metrics'), false);
});

test('unsupported windows are rejected before any transport is called', async () => {
  let calls = 0;
  const readers: AwsReaders = {...empty, metrics: {send: async () => {calls++; return metadata;}}};
  await assert.rejects(collectAssumedAws(start, start + 121 * 60000, readers), /120 minutes/);
  await assert.rejects(collectAssumedAws(NaN, end, readers));
  assert.equal(calls, 0);
});

test('log record cap and invalid or oversized payloads expose missing coverage', async () => {
  const events = Array.from({length: 200}, (_, index) => ({eventId: `${index}`, timestamp: start + index,
    message: JSON.stringify({'service.name': 'checkout', message: 'checkout.completed'})}));
  const capped = await collectAssumedAws(start, end, {...empty, logs: {send: async () => ({...metadata, events})}});
  assert.match(capped.gaps.join(' '), /200-record cap/);
  const omitted = await collectAssumedAws(start, end, {...empty, logs: {send: async () => ({...metadata,
    events: [{timestamp: start, message: 'x'.repeat(8193)}, {timestamp: start, message: '{invalid'},
      {timestamp: start, message: JSON.stringify({'service.name': 'different', message: 'checkout.failed'})}],
  })}});
  assert.match(omitted.gaps.join(' '), /omitted/);
  assert.deepEqual(omitted.evidence.find(item => item.kind === 'logs')?.data, []);
});


test('oversized transport responses become coverage gaps before evidence parsing', async () => {
  const result = await collectAssumedAws(start, end, {...empty, logs: {send: async () => ({...metadata,
    events: [{timestamp: start, message: 'x'.repeat(1048577)}],
  })}});
  assert.equal(result.evidence.some(entry => entry.kind === 'logs'), false);
  assert.match(result.gaps.join(' '), /Logs source failed/);
});
