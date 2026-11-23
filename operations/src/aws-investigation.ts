import {randomUUID} from 'node:crypto';
import {ASSUMED_AWS_SCOPE, collectAssumedAws, type AwsReaders} from './aws-telemetry.js';
import type {AwsTrace, AwsChange} from './aws-cross-signals.js';
export {mockAwsReaders} from './aws-fixtures.js';
import type {Finding, Investigation} from './types.js';

export type AwsScenario = 'failure' | 'healthy' | 'empty' | 'denied' | 'timeout' | 'version-mismatch' | 'missing-traces' | 'missing-changes' | 'recovery';
export function telemetrySettings(env: NodeJS.ProcessEnv = process.env) {
  const environment = env.OPS_TELEMETRY_MODE ?? 'local-lab';
  if (environment !== 'local-lab' && environment !== 'aws-mock') throw new Error('OPS_TELEMETRY_MODE must be local-lab or aws-mock. Live AWS access is not enabled.');
  const scenario = env.OPS_AWS_MOCK_SCENARIO ?? 'failure';
  if (!['failure', 'healthy', 'empty', 'denied', 'timeout', 'version-mismatch', 'missing-traces', 'missing-changes', 'recovery'].includes(scenario)) throw new Error('Invalid OPS_AWS_MOCK_SCENARIO.');
  if (environment === 'aws-mock' && env.OPS_REASONING_MODE && env.OPS_REASONING_MODE !== 'guided') throw new Error('AWS simulation requires guided reasoning; no AWS calls are allowed.');
  return {environment: environment as 'local-lab' | 'aws-mock', scenario: scenario as AwsScenario};
}

export async function investigateAws(question: string, minutes: number, readers: AwsReaders, deadlineMs = 8000, endTime = Date.now()): Promise<Investigation> {
  if (![15, 30, 60, 120].includes(minutes)) throw new Error('Unsupported investigation window.');
  const began = performance.now();
  const end = endTime;
  const start = end - minutes * 60000;
  const data = await collectAssumedAws(start, end, readers, deadlineMs);
  const metric = data.evidence.find(item => item.kind === 'metrics');
  const log = data.evidence.find(item => item.kind === 'logs');
  const points = (metric?.data ?? []) as {metric: string; timestamp: string; value: number}[];
  const logs = (log?.data ?? []) as {timestamp: string; message: string; version?: string; traceId?: string; spanId?: string}[];
  const traceEvidence = data.evidence.filter(item => item.kind === 'traces');
  const traces = traceEvidence.map(item => ({record: item.data as AwsTrace, evidenceId: item.id}));
  const changeEvidence = data.evidence.find(item => item.kind === 'configuration');
  const changes = (changeEvidence?.data ?? []) as AwsChange[];
  const findings: Finding[] = [];
  const gaps = [...data.gaps];
  const changeCoverageComplete = !gaps.some(gap => /^(Changes |Some change events|No supported change|Deployment\/configuration change adapter)/.test(gap));
  const failedTraces = traces.filter(item => item.record.error);
  if (failedTraces.length) findings.push({id: randomUUID(), type: 'observation', title: 'X-Ray request traces contain errors',
    detail: `${failedTraces.length} selected checkout traces contain error spans. The sample cannot establish a population failure rate or ongoing failure.`, evidenceIds: failedTraces.map(item => item.evidenceId)});
  // Correlate only with the latest prior configuration for the same deployment version.
  // Contradictory events at the same time prevent attribution rather than choosing a winner.
  for (const trace of failedTraces) {
    const record = trace.record;
    const matchingLog = logs.some(item => item.message === 'checkout.failed' && item.version === record.version && item.traceId === record.traceId && Date.parse(item.timestamp) >= Date.parse(record.timestamp) - 1000 && Date.parse(item.timestamp) <= Date.parse(record.timestamp) + record.spans[0].durationMs + 1000 && record.spans.some(span => span.id === item.spanId));
    const prior = changes.filter(change => record.version && change.version === record.version && Date.parse(change.timestamp) <= Date.parse(record.timestamp)).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const latest = prior[0];
    const ambiguous = latest && prior.some(change => change.timestamp === latest.timestamp && change.inventoryUrl !== latest.inventoryUrl);
    const dependency = record.spans.find(span => span.service === 'inventory' && span.error && span.endpoint === latest?.inventoryUrl);
    if (changeCoverageComplete && latest && !ambiguous && latest.inventoryUrl === 'http://inventory:9999' && matchingLog && dependency && changeEvidence && log) {
      findings.push({id: randomUUID(), type: 'hypothesis', title: 'Investigate the inventory endpoint configuration',
        detail: `Version ${record.version} recorded port 9999 before this failed request; the inventory span targets that endpoint and a checkout failure log matches its trace and span identity. The reference workload expects port 8081. This supports checking configuration; it does not confirm sole cause, live dependency health, or current recovery.`,
        evidenceIds: [trace.evidenceId, log.id, changeEvidence.id]});
    } else gaps.push('A failed trace could not be attributed to a matching prior configuration, request log, and failed dependency endpoint; deployment causation is not established.');
  }
  if (changes.length && changeEvidence) findings.push({id: randomUUID(), type: 'observation', title: 'Deployment/configuration events are available',
    detail: `${changes.length} selected configuration events were retrieved. Their timing alone does not establish the cause of request failures.`, evidenceIds: [changeEvidence.id]});
  const errors = points.filter(point => point.metric === 'errors' && point.value > 0);
  const failed = logs.some(record => record.message === 'checkout.failed');
  const failureSeen = errors.length > 0 || failed || failedTraces.length > 0;
  if (errors.length && metric) findings.push({id: randomUUID(), type: 'observation', title: 'CloudWatch error counts show failures',
    detail: `Positive error counts occurred in ${errors.length} retrieved one-minute buckets. Counts do not establish a population error ratio, deployment attribution, or current health.`, evidenceIds: [metric.id]});
  if (failed && log) findings.push({id: randomUUID(), type: 'observation', title: 'Checkout logged request failures',
    detail: 'Sanitized structured events report checkout failures in the selected window. Their cause has not been established.', evidenceIds: [log.id]});
  const completed = logs.some(record => record.message === 'checkout.completed') || traces.some(item => !item.record.error);
  const successEvidence = logs.some(record => record.message === 'checkout.completed') ? log : traceEvidence.find(item => !(item.data as AwsTrace).error);
  if (!failureSeen && completed && successEvidence) findings.push({id: randomUUID(), type: 'observation', title: 'Completed requests appear in the bounded sample',
    detail: 'No failure was observed in the returned sample. Successful events and zero error counts do not prove service health or complete coverage.', evidenceIds: [successEvidence.id]});
  const outcome = failureSeen ? 'failures-observed' : completed ? 'no-failures-observed' : 'inconclusive';
  return {
    id: randomUUID(), createdAt: new Date().toISOString(), question, environment: 'aws-mock',
    aws: {scope: ASSUMED_AWS_SCOPE, validation: 'mock-only'}, service: 'checkout', mode: 'guided-evidence',
    window: {start: new Date(start).toISOString(), end: new Date(end).toISOString(), minutes}, outcome,
    headline: `Simulation: ${failureSeen ? 'checkout failures were observed.' : completed ? 'no failures were observed in the sample.' : 'more telemetry is needed.'}`,
    findings, evidence: data.evidence,
    gaps: [...new Set(gaps), 'Simulated AWS responses only; no account identity, credentials, or live AWS access was used.',
      ...(!failureSeen && !completed ? ['Insufficient request evidence to assess failures.'] : []),
      ...(/slow|latency|duration/i.test(question) ? ['No latency baseline or percentile evidence is available.'] : [])],
    nextSteps: ['Validate the telemetry contract and selected AWS account before live integration.',
      'Inspect matching request IDs, deployment versions, dependency spans, and prior configuration events.',
      'Use new traffic and dependency checks to verify recovery separately.'],
    timeline: [
      ...logs.map(record => ({timestamp: record.timestamp, title: `${record.message} · ${record.version ?? 'version unknown'}`, evidenceId: log!.id})),
      ...changes.map(record => ({timestamp: record.timestamp, title: `${record.message} · ${record.version} · ${record.inventoryUrl}`, evidenceId: changeEvidence!.id})),
      ...traces.map(({record, evidenceId}) => ({timestamp: record.timestamp, title: `${record.error ? 'Failed' : 'Successful'} checkout trace · ${record.version || 'version unknown'}`, evidenceId})),
    ].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-30),
    usage: {toolCalls: data.toolCalls, durationMs: Math.round(performance.now() - began), modelCalls: 0},
  };
}
