import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectAssumedAws, type AwsReaders} from '../src/aws-telemetry.js';
import {investigateAws, mockAwsReaders} from '../src/aws-investigation.js';
import {CHANGE_LOG_GROUP, type AwsTrace} from '../src/aws-cross-signals.js';

const start = Date.parse('2026-11-23T12:00:00Z');
const end = start + 900000;
const metadata = {$metadata: {httpStatusCode: 200}};

test('trace and configuration evidence correlate with request logs and retain sanitized fields only', async () => {
  const readers = mockAwsReaders('failure');
  const originalBatch = readers.traces!.batch;
  readers.traces!.batch = async (command, options) => {
    assert.equal(command.input.TraceIds?.length, 1);
    const response = await originalBatch(command, options);
    const segment = response.Traces![0].Segments![0];
    const doc = JSON.parse(segment.Document!);
    doc.metadata = {password: 'DO-NOT-RETAIN'};
    doc.subsegments[0].http.request.headers = {authorization: 'DO-NOT-RETAIN'};
    segment.Document = JSON.stringify(doc);
    return response;
  };
  const originalChanges = readers.changes!.send;
  readers.changes!.send = async (command, options) => {
    assert.equal(command.input.logGroupName, CHANGE_LOG_GROUP);
    assert.equal(command.input.unmask, false);
    const response = await originalChanges(command, options);
    const record = JSON.parse(response.events![0].message!);
    response.events![0].message = JSON.stringify({...record, secret: 'DO-NOT-RETAIN'});
    return response;
  };
  const result = await investigateAws('Why did checkout fail?', 15, readers);
  const finding = result.findings.find(item => item.type === 'hypothesis');
  assert(finding);
  assert.equal(finding.evidenceIds.length, 3);
  assert.deepEqual(finding.evidenceIds.map(id => result.evidence.find(item => item.id === id)?.kind).sort(), ['configuration', 'logs', 'traces']);
  assert.doesNotMatch(JSON.stringify(result), /DO-NOT-RETAIN/);
  assert.equal(result.timeline.length, 3);
  assert.deepEqual(result.timeline.map(item => item.timestamp), result.timeline.map(item => item.timestamp).sort());
  assert(result.timeline.every(item => result.evidence.some(entry => entry.id === item.evidenceId)));
});

for (const scenario of ['version-mismatch', 'missing-traces', 'missing-changes'] as const) {
  test(`${scenario} preserves failures but prevents deployment attribution`, async () => {
    const result = await investigateAws('Why did checkout fail?', 15, mockAwsReaders(scenario));
    assert.equal(result.outcome, 'failures-observed');
    assert.equal(result.findings.some(item => item.type === 'hypothesis'), false);
    assert.ok(result.gaps.length);
  });
}

test('recovery preserves historical attribution without blaming the new configuration or declaring health', async () => {
  const result = await investigateAws('Has checkout recovered?', 15, mockAwsReaders('recovery'));
  assert.equal(result.outcome, 'failures-observed');
  const hypothesis = result.findings.find(item => item.type === 'hypothesis');
  assert(hypothesis);
  assert.match(hypothesis.detail, /simulated-v1/);
  assert.doesNotMatch(hypothesis.detail, /simulated-recovered/);
  assert(result.timeline.some(item => item.title.includes('Successful checkout trace · simulated-recovered')));
  assert(result.timeline.some(item => item.title.includes('deployment.configured · simulated-recovered')));
  assert.match(hypothesis.detail, /does not confirm.*current recovery/);
});

for (const mutation of ['after-request', 'conflicting', 'wrong-endpoint', 'wrong-trace', 'wrong-span', 'log-outside-request', 'missing-version', 'no-failed-dependency'] as const) {
  test(`${mutation} blocks a configuration hypothesis`, async () => {
    const readers = mockAwsReaders('failure');
    const changes = readers.changes!.send;
    readers.changes!.send = async (command, options) => {
      const response = await changes(command, options);
      const record = JSON.parse(response.events![0].message!);
      if (mutation === 'after-request') response.events![0].timestamp = command.input.startTime! + 120000;
      if (mutation === 'wrong-endpoint') record.inventory_url = 'http://inventory:8081';
      response.events![0].message = JSON.stringify(record);
      if (mutation === 'conflicting') response.events!.push({...response.events![0], message: JSON.stringify({...record, inventory_url: 'http://inventory:8081'})});
      return response;
    };
    const logs = readers.logs.send;
    readers.logs.send = async (command, options) => {
      const response = await logs(command, options);
      const record = JSON.parse(response.events![0].message!);
      if (mutation === 'wrong-trace') record.trace_id = 'f'.repeat(32);
      if (mutation === 'wrong-span') record.span_id = 'f'.repeat(16);
      if (mutation === 'log-outside-request') response.events![0].timestamp = command.input.startTime! + 120000;
      response.events![0].message = JSON.stringify(record);
      return response;
    };
    const batch = readers.traces!.batch;
    readers.traces!.batch = async (command, options) => {
      const response = await batch(command, options);
      const segment = response.Traces![0].Segments![0];
      const doc = JSON.parse(segment.Document!);
      if (mutation === 'missing-version') delete doc.annotations.service_version;
      if (mutation === 'no-failed-dependency') {doc.subsegments[0].fault = false; doc.subsegments[0].http.response.status = 200;}
      segment.Document = JSON.stringify(doc);
      return response;
    };
    const result = await investigateAws('Why did checkout fail?', 15, readers);
    assert.equal(result.outcome, 'failures-observed');
    assert.equal(result.findings.some(item => item.type === 'hypothesis'), false);
    assert.match(result.gaps.join(' '), /causation is not established/);
  });
}

test('malformed, wrong-service, mismatched, oversized, and out-of-window trace documents are omitted', async () => {
  for (const mutation of ['malformed', 'service', 'identity', 'time', 'oversized', 'unfinished']) {
    const readers = mockAwsReaders('failure');
    const batch = readers.traces!.batch;
    readers.traces!.batch = async (command, options) => {
      const response = await batch(command, options);
      const segment = response.Traces![0].Segments![0];
      const doc = JSON.parse(segment.Document!);
      if (mutation === 'service') doc.name = 'foreign-service';
      if (mutation === 'identity') doc.trace_id = '1-ffffffff-' + 'f'.repeat(24);
      if (mutation === 'time') {doc.start_time = start / 1000 - 10;doc.end_time = start / 1000 - 9;}
      if (mutation === 'unfinished') doc.in_progress = true;
      segment.Document = mutation === 'malformed' ? '{bad' : mutation === 'oversized' ? 'x'.repeat(65537) : JSON.stringify(doc);
      return response;
    };
    const result = await collectAssumedAws(start, end, readers);
    assert.equal(result.evidence.some(item => item.kind === 'traces'), false, mutation);
    assert.match(result.gaps.join(' '), /omitted|unsupported/);
  }
});

test('trace pagination, unprocessed IDs, and omitted spans expose incomplete coverage', async () => {
  const readers = mockAwsReaders('failure');
  const summaries = readers.traces!.summaries;
  readers.traces!.summaries = async (command, options) => ({...await summaries(command, options), NextToken: 'more'});
  const batch = readers.traces!.batch;
  readers.traces!.batch = async (command, options) => {
    const response = await batch(command, options);
    response.NextToken = 'more';response.UnprocessedTraceIds = command.input.TraceIds;
    response.Traces![0].LimitExceeded = true;
    const segment = response.Traces![0].Segments![0];
    const doc = JSON.parse(segment.Document!);
    doc.subsegments.push({id: 'e'.repeat(16), name: 'unrecognized'});
    segment.Document = JSON.stringify(doc);
    return response;
  };
  const result = await collectAssumedAws(start, end, readers);
  assert.match(result.gaps.join(' '), /one-page\/five-trace limit/);
  assert.match(result.gaps.join(' '), /unprocessed IDs/);
  assert.match(result.gaps.join(' '), /segment limit/);
  assert.match(result.gaps.join(' '), /omitted/);
});

test('all sources share eight calls even with paginated metrics, logs, and changes', async () => {
  const readers = mockAwsReaders('failure');
  for (const source of ['metrics', 'logs', 'changes'] as const) {
    const original = readers[source]!.send;
    // SDK command types differ, but each response uses the matching original reader.
    (readers[source] as any).send = async (command: any, options: any) => ({...await (original as any)(command, options), NextToken: 'more', nextToken: 'more'});
  }
  const result = await collectAssumedAws(start, end, readers);
  assert.equal(result.toolCalls, 8);
  assert.match(result.gaps.join(' '), /coverage is incomplete|page limit/);
});

test('change events reject wrong service, unknown endpoints, malformed payloads, and repeated tokens', async () => {
  const readers = mockAwsReaders('failure');
  const original = readers.changes!.send;
  let calls = 0;
  readers.changes!.send = async (command, options) => {
    calls++;
    const response = await original(command, options);
    const base = response.events![0];
    const record = JSON.parse(base.message!);
    return {...metadata, nextToken: 'repeat', events: [
      {...base, message: '{bad'}, {...base, message: 'x'.repeat(8193)},
      {...base, message: JSON.stringify({...record, 'service.name': 'foreign'})},
      {...base, message: JSON.stringify({...record, inventory_url: 'https://secret.example/credential'})},
      {...base, timestamp: end + 1},
    ]};
  };
  const result = await collectAssumedAws(start, end, readers);
  assert.equal(calls, 2);
  assert.deepEqual(result.evidence.find(item => item.kind === 'configuration')?.data, []);
  assert.match(result.gaps.join(' '), /repeated token/);
  assert.match(result.gaps.join(' '), /change events were omitted/);
  assert.doesNotMatch(JSON.stringify(result), /secret.example/);
});

test('trace-only evidence drives failures and successful samples with citations to the actual source', async () => {
  for (const scenario of ['failure', 'healthy'] as const) {
    const base = mockAwsReaders(scenario);
    const readers: AwsReaders = {...base, metrics: {send: async () => metadata}, logs: {send: async () => metadata}, changes: undefined};
    const result = await investigateAws('Is checkout failing?', 15, readers);
    assert.equal(result.outcome, scenario === 'failure' ? 'failures-observed' : 'no-failures-observed');
    const requestFinding = result.findings.find(item => /traces contain|Completed requests/.test(item.title));
    assert(requestFinding);
    assert(requestFinding.evidenceIds.every(id => result.evidence.find(item => item.id === id)?.kind === 'traces'));
  }
});

test('trace subsegments are bounded and do not retain arbitrary remote endpoints', async () => {
  const readers = mockAwsReaders('failure');
  const batch = readers.traces!.batch;
  readers.traces!.batch = async (command, options) => {
    const response = await batch(command, options);
    const segment = response.Traces![0].Segments![0];
    const doc = JSON.parse(segment.Document!);
    doc.subsegments = Array.from({length: 25}, (_, index) => ({...doc.subsegments[0], id: index.toString(16).padStart(16, '0'), http: {request: {url: 'https://private.invalid/secret'}}}));
    segment.Document = JSON.stringify(doc);return response;
  };
  const result = await collectAssumedAws(start, end, readers);
  const trace = result.evidence.find(item => item.kind === 'traces')?.data as AwsTrace;
  assert(trace.spans.length <= 20);
  assert.doesNotMatch(JSON.stringify(result), /private.invalid/);
  assert.match(result.gaps.join(' '), /omitted/);
});

test('incomplete change history cannot establish the latest configuration for attribution', async () => {
  for (const mutation of ['pagination', 'omitted-newer-configuration']) {
    const readers = mockAwsReaders('failure');
    const original = readers.changes!.send;
    readers.changes!.send = async (command, options) => {
      const response = await original(command, options);
      if (mutation === 'pagination') response.nextToken = 'more';
      else {
        const base = response.events![0];
        const raw = JSON.parse(base.message!);
        response.events!.push({...base, timestamp: command.input.startTime! + 45000, message: JSON.stringify({...raw, inventory_url: 'https://unsupported.invalid'})});
      }
      return response;
    };
    const result = await investigateAws('Why did checkout fail?', 15, readers);
    assert.equal(result.outcome, 'failures-observed');
    assert.equal(result.findings.some(item => item.type === 'hypothesis'), false, mutation);
  }
});

for (const source of ['traces', 'changes'] as const) {
  test(`${source} denial preserves other sources and prevents attribution`, async () => {
    const readers = mockAwsReaders('failure');
    const denied = async (): Promise<never> => {throw Object.assign(new Error('DO-NOT-LEAK-PROVIDER-DETAILS'), {name: 'AccessDeniedException'});};
    if (source === 'traces') readers.traces!.summaries = denied;
    else readers.changes!.send = denied;
    const result = await investigateAws('Why did checkout fail?', 15, readers);
    assert.equal(result.outcome, 'failures-observed');
    assert.ok(result.evidence.some(item => item.kind === 'metrics'));
    assert.equal(result.findings.some(item => item.type === 'hypothesis'), false);
    assert.match(result.gaps.join(' '), /AccessDeniedException/);
    assert.doesNotMatch(JSON.stringify(result), /DO-NOT-LEAK/);
  });
}
