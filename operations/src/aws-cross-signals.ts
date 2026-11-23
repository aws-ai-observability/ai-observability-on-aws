import {randomUUID} from 'node:crypto';
import {GetTraceSummariesCommand, BatchGetTracesCommand, type GetTraceSummariesCommandOutput, type BatchGetTracesCommandOutput} from '@aws-sdk/client-xray';
import {FilterLogEventsCommand, type FilterLogEventsCommandOutput} from '@aws-sdk/client-cloudwatch-logs';
import type {AwsEvidence} from './aws-telemetry.js';

export const CHANGE_LOG_GROUP = '/aiops/development/changes';
export const INVENTORY_ENDPOINTS = ['http://inventory:8081', 'http://inventory:9999'] as const;
export interface AwsTrace {
  id: string; traceId: string; timestamp: string; version: string; error: boolean;
  spans: {id: string; parentId?: string; service: 'checkout' | 'inventory'; error: boolean; durationMs: number; endpoint?: string}[];
}
export interface AwsChange {id: string; timestamp: string; version: string; message: 'deployment.configured'; inventoryUrl: string}
export interface CrossReaders {
  traces?: {
    summaries(command: GetTraceSummariesCommand, options: {abortSignal: AbortSignal}): Promise<GetTraceSummariesCommandOutput>;
    batch(command: BatchGetTracesCommand, options: {abortSignal: AbortSignal}): Promise<BatchGetTracesCommandOutput>;
  };
  changes?: {send(command: FilterLogEventsCommand, options: {abortSignal: AbortSignal}): Promise<FilterLogEventsCommandOutput>};
}
const traceId = (value: unknown): value is string => typeof value === 'string' && /^1-[a-f0-9]{8}-[a-f0-9]{24}$/.test(value);
const spanId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
const version = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value);
export const endpoint = (value: unknown): value is string => typeof value === 'string' && (INVENTORY_ENDPOINTS as readonly string[]).includes(value);
type Bound = <T>(action: () => Promise<T>) => Promise<T>;

/** The collector shares its deadline, response limit, and eight-call budget with these adapters. */
export async function collectCrossSignals(start: number, end: number, readers: CrossReaders, result: AwsEvidence, bounded: Bound, signal: AbortSignal) {
  const add = (kind: 'traces' | 'configuration', title: string, query: unknown, data: unknown, summary: string) => {
    result.evidence.push({id: randomUUID(), kind, title, source: `Simulated AWS ${kind === 'traces' ? 'X-Ray' : 'CloudWatch change log'} · ${result.scope.region}`,
      scope: result.scope, retrievedAt: new Date().toISOString(), query: JSON.stringify(query), data, summary});
  };
  const tasks = await Promise.allSettled([
    (async () => {
      if (!readers.traces) {result.gaps.push('Trace adapter is unavailable.');return;}
      const query = {StartTime: new Date(start), EndTime: new Date(end), FilterExpression: 'service("checkout")', Sampling: false, TimeRangeType: 'TraceId' as const};
      const summaries = await bounded(() => readers.traces!.summaries(new GetTraceSummariesCommand(query), {abortSignal: signal}));
      const ids = [...new Set((summaries.TraceSummaries ?? []).map(item => item.Id).filter(traceId))].slice(0, 5);
      if (summaries.NextToken || (summaries.TraceSummaries?.length ?? 0) > 5) result.gaps.push('Trace summaries reached the one-page/five-trace limit; coverage is incomplete.');
      if (!ids.length) {result.gaps.push('No supported trace IDs were returned; missing traces do not establish health.');return;}
      const batch = await bounded(() => readers.traces!.batch(new BatchGetTracesCommand({TraceIds: ids}), {abortSignal: signal}));
      if (batch.NextToken || batch.UnprocessedTraceIds?.length) result.gaps.push('Trace batch has additional pages or unprocessed IDs; coverage is incomplete.');
      let omitted = false;
      const accepted = new Set<string>();
      for (const trace of (batch.Traces ?? []).slice(0, 5)) {
        if (!traceId(trace.Id) || !ids.includes(trace.Id) || accepted.has(trace.Id)) {omitted = true;continue;}
        if (trace.LimitExceeded) result.gaps.push('X-Ray marked a trace as exceeding its segment limit.');
        if ((trace.Segments?.length ?? 0) > 10) omitted = true;
        const roots: any[] = [];
        for (const segment of (trace.Segments ?? []).slice(0, 10)) {
          if (!segment.Document || Buffer.byteLength(segment.Document) > 65536) {omitted = true;continue;}
          try {
            const document = JSON.parse(segment.Document);
            if (document?.name === 'checkout' && document.trace_id === trace.Id && document.id === segment.Id) roots.push(document);
            else omitted = true;
          } catch {omitted = true;}
        }
        // One checkout server segment per supported request. Ambiguity is a gap, not a guess.
        if (roots.length !== 1) {omitted = true;continue;}
        const root = roots[0];
        const at = root.start_time * 1000;
        const until = root.end_time * 1000;
        if (!spanId(root.id) || typeof root.start_time !== 'number' || typeof root.end_time !== 'number' || !Number.isFinite(at) || !Number.isFinite(until) || at < start || at >= end || until < at || until > end || root.in_progress === true) {omitted = true;continue;}
        const spans: AwsTrace['spans'] = [];
        const seen = new Set<string>();
        const walk = (node: any, parentId: string | undefined, depth: number) => {
          if (spans.length >= 20 || depth > 4 || !node || !spanId(node.id) || seen.has(node.id)) {omitted = true;return;}
          seen.add(node.id);
          if (!['checkout', 'inventory'].includes(node.name) || typeof node.start_time !== 'number' || typeof node.end_time !== 'number' || !Number.isFinite(node.start_time) || !Number.isFinite(node.end_time) || node.start_time < root.start_time || node.end_time > root.end_time || node.end_time < node.start_time || node.in_progress === true) {omitted = true;return;}
          const target = node.http?.request?.url;
          const status = node.http?.response?.status;
          spans.push({id: node.id, parentId, service: node.name, error: node.error === true || node.fault === true || (typeof status === 'number' && status >= 400 && status <= 599),
            durationMs: (node.end_time - node.start_time) * 1000, ...(endpoint(target) ? {endpoint: target} : {})});
          if (node.name === 'inventory' && !endpoint(target)) omitted = true;
          if (node.subsegments !== undefined && !Array.isArray(node.subsegments)) {omitted = true;return;}
          for (const child of (node.subsegments ?? []).slice(0, 20)) walk(child, node.id, depth + 1);
          if ((node.subsegments?.length ?? 0) > 20) omitted = true;
        };
        walk(root, undefined, 0);
        const deploymentVersion = version(root.annotations?.service_version) ? root.annotations.service_version : '';
        if (!deploymentVersion) result.gaps.push('A trace lacks deployment-version identity; it cannot support deployment attribution.');
        if (!spans.length) continue;
        const record: AwsTrace = {id: trace.Id, traceId: trace.Id.slice(2).replace('-', ''), timestamp: new Date(at).toISOString(), version: deploymentVersion, error: spans.some(span => span.error), spans};
        accepted.add(trace.Id);
        add('traces', 'AWS checkout request trace', {...query, traceId: trace.Id}, record, `${spans.length} selected spans; ${record.error ? 'errors observed' : 'no errors observed in selected spans'}; version ${deploymentVersion || 'unknown'}.`);
      }
      if (ids.some(id => !accepted.has(id))) result.gaps.push('Some requested traces were missing or unsupported.');
      if (omitted) result.gaps.push('Trace fields, segments, or subsegments were omitted by identity, time, size, or structural limits.');
      result.gaps.push('X-Ray traces are a bounded sample, not a population error rate. Live retrieval requires X-Ray indexing; Transaction Search needs a separately validated retrieval path.');
    })(),
    (async () => {
      if (!readers.changes) {result.gaps.push('Deployment/configuration change adapter is unavailable.');return;}
      const records = new Map<string, AwsChange>();
      const seen = new Set<string>();
      let token: string | undefined;
      let omitted = false;
      const query = {logGroupName: CHANGE_LOG_GROUP, startTime: start, endTime: end, filterPattern: '{ $."service.name" = "checkout" && $.message = "deployment.configured" }', limit: 50, unmask: false};
      for (let page = 0; page < 2; page++) {
        const response = await bounded(() => readers.changes!.send(new FilterLogEventsCommand({...query, nextToken: token}), {abortSignal: signal}));
        if ((response.events?.length ?? 0) > 50) omitted = true;
        for (const event of (response.events ?? []).slice(0, 50)) {
          if (!Number.isFinite(event.timestamp) || event.timestamp! < start || event.timestamp! >= end || !event.message || Buffer.byteLength(event.message) > 8192) {omitted = true;continue;}
          try {
            const raw = JSON.parse(event.message);
            if (raw?.['service.name'] !== 'checkout' || raw.message !== 'deployment.configured' || !version(raw['service.version']) || !endpoint(raw.inventory_url) || typeof raw.change_id !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(raw.change_id)) {omitted = true;continue;}
            const record: AwsChange = {id: raw.change_id, timestamp: new Date(event.timestamp!).toISOString(), version: raw['service.version'], message: 'deployment.configured', inventoryUrl: raw.inventory_url};
            // Distinct records sharing an ID remain visible so contradictory events cannot be hidden.
            records.set(JSON.stringify(record), record);
          } catch {omitted = true;}
          if (records.size >= 50) break;
        }
        token = response.nextToken;
        if (records.size >= 50 || (token && (seen.has(token) || page === 1))) {result.gaps.push('Changes reached the page/record limit or a repeated token; coverage is incomplete.');break;}
        if (!token) break;
        seen.add(token);
      }
      if (omitted) result.gaps.push('Some change events were omitted by scope, field, time, or size allowlists.');
      if (!records.size) result.gaps.push('No supported change events were returned; deployment history is unavailable.');
      add('configuration', 'AWS checkout deployment/configuration events', query, [...records.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)), `${records.size} sanitized change events; no configuration changes are executed.`);
    })(),
  ]);
  tasks.forEach((task, index) => {
    if (task.status === 'rejected') {
      const name = task.reason instanceof Error && /^[A-Za-z]+$/.test(task.reason.name) ? task.reason.name : 'SourceError';
      result.gaps.push(`${index === 0 ? 'Traces' : 'Changes'} source failed (${name}); coverage is incomplete.`);
    }
  });
}
