import {randomUUID} from 'node:crypto';
import {GetMetricDataCommand, type GetMetricDataCommandOutput} from '@aws-sdk/client-cloudwatch';
import {FilterLogEventsCommand, type FilterLogEventsCommandOutput} from '@aws-sdk/client-cloudwatch-logs';
import type {Evidence} from './types.js';
import {collectCrossSignals, type CrossReaders} from './aws-cross-signals.js';
import {MAX_RESPONSE} from './config.js';

// Planning contract only. No client, credential provider, or AWS request is created here.
export const ASSUMED_AWS_SCOPE = Object.freeze({
  account: 'ACCOUNT_ID_PENDING', region: 'us-east-1', service: 'checkout',
  namespace: 'AIOps/Checkout', logGroup: '/aiops/development/checkout',
});
export interface AwsReaders extends CrossReaders {
  metrics: {send(command: GetMetricDataCommand, options: {abortSignal: AbortSignal}): Promise<GetMetricDataCommandOutput>};
  logs: {send(command: FilterLogEventsCommand, options: {abortSignal: AbortSignal}): Promise<FilterLogEventsCommandOutput>};
}
export interface AwsEvidence {
  scope: typeof ASSUMED_AWS_SCOPE;
  validation: 'mock-only';
  evidence: Evidence[];
  gaps: string[];
  toolCalls: number;
}

/** Bounded connector; transports are supplied by the backend, never by API callers. */
export async function collectAssumedAws(start: number, end: number, readers: AwsReaders, deadlineMs = 8000): Promise<AwsEvidence> {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= start || end - start > 120 * 60000) {
    throw new Error('AWS evidence requires a positive window of at most 120 minutes.');
  }
  const result: AwsEvidence = {scope: ASSUMED_AWS_SCOPE, validation: 'mock-only', evidence: [], gaps: [
    'AWS account, resource existence, permissions, and telemetry contracts have not been validated.',
  ], toolCalls: 0};
  if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 8000) throw new Error('Invalid source deadline.');
  const signal = AbortSignal.timeout(deadlineMs);
  // Race also bounds injected transports that do not implement cancellation.
  const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    if (result.toolCalls >= 8) throw new Error('Tool budget exceeded');
    result.toolCalls++;
    let onAbort: () => void = () => {};
    try {
      const response = await Promise.race([operation(), new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Source deadline exceeded'));
        signal.addEventListener('abort', onAbort, {once: true});
        if (signal.aborted) onAbort();
      })]);
      signal.throwIfAborted();
      if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESPONSE) throw new Error('Source response exceeded budget');
      return response;
    } finally { signal.removeEventListener('abort', onAbort); }
  };
  const add = (kind: Evidence['kind'], title: string, query: string, data: unknown, summary: string) => {
    result.evidence.push({id: randomUUID(), kind, title, source: `Simulated AWS CloudWatch · ${ASSUMED_AWS_SCOPE.region} · assumed scope`, scope: ASSUMED_AWS_SCOPE,
      retrievedAt: new Date().toISOString(), query, summary, data});
  };
  const errorName = (error: unknown) => error instanceof Error && /^[A-Za-z]+$/.test(error.name) ? error.name : 'SourceError';
  const crossSignals = collectCrossSignals(start, end, readers, result, bounded, signal);
  const tasks = await Promise.allSettled([
    (async () => {
      const queries = ['Requests', 'Errors'].map((name, index) => ({
        Id: index === 0 ? 'requests' : 'errors', ReturnData: true,
        MetricStat: {Metric: {Namespace: ASSUMED_AWS_SCOPE.namespace, MetricName: name,
          Dimensions: [{Name: 'Service', Value: ASSUMED_AWS_SCOPE.service}]}, Period: 60, Stat: 'Sum'},
      }));
      const points = new Map<string, {metric: string; timestamp: string; value: number}>();
      const seen = new Set<string>();
      let token: string | undefined;
      for (let page = 0; page < 2; page++) {
        const response = await bounded(() => readers.metrics.send(new GetMetricDataCommand({
          StartTime: new Date(start), EndTime: new Date(end), MetricDataQueries: queries,
          ScanBy: 'TimestampAscending', MaxDatapoints: 244, NextToken: token,
        }), {abortSignal: signal}));
        for (const series of (response.MetricDataResults ?? []).slice(0, 2)) {
          if (!['requests', 'errors'].includes(series.Id ?? '')) continue;
          if (series.StatusCode !== 'Complete') result.gaps.push(`Metric ${series.Id} returned incomplete data (${series.StatusCode ?? 'unknown'}).`);
          for (let index = 0; index < Math.min(series.Values?.length ?? 0, 244); index++) {
            const time = series.Timestamps?.[index]?.getTime();
            const value = series.Values?.[index];
            if (time === undefined || !Number.isFinite(time) || time < start || time >= end || !Number.isFinite(value) || value! < 0) continue;
            points.set(`${series.Id}:${time}`, {metric: series.Id!, timestamp: new Date(time).toISOString(), value: value!});
          }
        }
        token = response.NextToken;
        if (!token) break;
        if (seen.has(token) || page === 1) { result.gaps.push('Metrics pagination stopped at the bounded page limit or a repeated token.'); break; }
        seen.add(token);
      }
      const data = [...points.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      if (!data.length) result.gaps.push('No metric points were returned; missing data does not establish service health.');
      add('metrics', 'AWS checkout request and error counts', JSON.stringify({namespace: ASSUMED_AWS_SCOPE.namespace, queries, start, end}), data,
        `${data.length} bounded metric points; no population error ratio or deployment attribution inferred.`);
    })(),
    (async () => {
      const records = new Map<string, {timestamp: string; message: string; traceId?: string; spanId?: string; version?: string}>();
      const seen = new Set<string>();
      let token: string | undefined;
      let omitted = false;
      for (let page = 0; page < 2; page++) {
        const response = await bounded(() => readers.logs.send(new FilterLogEventsCommand({
          logGroupName: ASSUMED_AWS_SCOPE.logGroup, startTime: start, endTime: end,
          filterPattern: '{ $."service.name" = "checkout" }', limit: 200, nextToken: token, unmask: false,
        }), {abortSignal: signal}));
        for (const event of (response.events ?? []).slice(0, 200)) {
          if (event.timestamp === undefined || event.timestamp < start || event.timestamp >= end || !Number.isFinite(event.timestamp)) continue;
          if (!event.message || Buffer.byteLength(event.message) > 8192) { omitted = true; continue; }
          try {
            const log = JSON.parse(event.message);
            if (!log || log['service.name'] !== 'checkout' || typeof log.message !== 'string') { omitted = true; continue; }
            // Retain known event names and correlation identity only, never arbitrary log payloads.
            if (!['checkout.failed', 'checkout.completed', 'deployment.configured', 'inventory.request.failed'].includes(log.message)) { omitted = true; continue; }
            const record = {timestamp: new Date(event.timestamp).toISOString(), message: log.message,
              traceId: typeof log.trace_id === 'string' && /^[a-f0-9]{32}$/.test(log.trace_id) ? log.trace_id : undefined,
              spanId: typeof log.span_id === 'string' && /^[a-f0-9]{16}$/.test(log.span_id) ? log.span_id : undefined,
              version: typeof log['service.version'] === 'string' ? log['service.version'].slice(0, 80) : undefined};
            records.set(event.eventId ?? JSON.stringify(record), record);
          } catch { omitted = true; }
          if (records.size >= 200) break;
        }
        token = response.nextToken;
        if (records.size >= 200) { result.gaps.push('Logs reached the 200-record cap; coverage may be incomplete.'); break; }
        if (!token) break;
        if (seen.has(token) || page === 1) { result.gaps.push('Logs pagination stopped at the bounded page limit or a repeated token.'); break; }
        seen.add(token);
      }
      if (omitted) result.gaps.push('Some log records were omitted by size, structure, or field allowlists.');
      if (!records.size) result.gaps.push('No supported log records were returned; this does not establish absence of failures.');
      add('logs', 'AWS checkout structured events', JSON.stringify({logGroup: ASSUMED_AWS_SCOPE.logGroup, start, end}),
        [...records.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)), `${records.size} sanitized events from a bounded sample.`);
    })(),
  ]);
  tasks.forEach((task, index) => {
    if (task.status === 'rejected') result.gaps.push(`${index === 0 ? 'Metrics' : 'Logs'} source failed (${errorName(task.reason)}); coverage is incomplete.`);
  });
  await crossSignals;
  result.gaps = [...new Set(result.gaps)];
  return result;
}
