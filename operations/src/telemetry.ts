import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {ROOT, SOURCES, MAX_RESPONSE} from './config.js';
import type {Collection, Evidence, LogRecord, MetricSeries, TraceRecord} from './types.js';

type Fetcher = (url: string, signal: AbortSignal) => Promise<any>;
export const fetchJson: Fetcher = async (url, signal) => {
  const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), redirect: 'error'});
  if (!response.ok) throw new Error(`Source returned HTTP ${response.status}`);
  if (!response.headers.get('content-type')?.includes('json')) throw new Error('Source did not return JSON');
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > MAX_RESPONSE) throw new Error('Source exceeded the 1 MiB response budget');
      chunks.push(item.value);
    }
  } finally { await reader.cancel(); }
  const content = Buffer.concat(chunks).toString('utf8');
  try {return JSON.parse(content);} catch {return {stream: content.trim().split('\n').map(line => JSON.parse(line))};}
};

function text(value: unknown, max = 200): string {return typeof value === 'string' ? value.slice(0, max) : '';}
function log(raw: any): LogRecord | undefined {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(Date.parse(raw.timestamp))) return;
  return {
    timestamp: new Date(raw.timestamp).toISOString(), message: text(raw.message),
    version: text(raw['service.version'], 80), severity: text(raw.severity, 20),
    traceId: /^[a-f0-9]{32}$/.test(raw.trace_id) ? raw.trace_id : undefined,
    spanId: /^[a-f0-9]{16}$/.test(raw.span_id) ? raw.span_id : undefined,
    inventoryUrl: ['http://inventory:8081', 'http://inventory:9999'].includes(raw.inventory_url) ? raw.inventory_url : undefined,
  };
}
function parseTraces(data: any, start: number, end: number): TraceRecord[] {
  const envelopes = Array.isArray(data?.stream) ? data.stream : [data];
  const grouped = new Map<string, any[]>();
  for (const envelope of envelopes) {
    if (!envelope?.result || typeof envelope.result !== 'object') throw new Error('Unexpected v3 trace response');
    for (const resource of envelope.result.resourceSpans ?? []) {
      const attributes = resource.resource?.attributes ?? [];
      const service = text(attributes.find((item: any) => item.key === 'service.name')?.value?.stringValue, 80);
      const version = text(attributes.find((item: any) => item.key === 'service.version')?.value?.stringValue, 80);
      for (const scope of resource.scopeSpans ?? []) for (const span of scope.spans ?? []) {
        if (!/^[a-f0-9]{32}$/.test(span.traceId) || !/^[a-f0-9]{16}$/.test(span.spanId) || !/^[0-9]{1,20}$/.test(span.startTimeUnixNano) || !/^[0-9]{1,20}$/.test(span.endTimeUnixNano)) continue;
        if (!grouped.has(span.traceId) && grouped.size >= 10) continue;
        const spans = grouped.get(span.traceId) ?? [];
        if (spans.length < 20) spans.push({...span, service, version});
        grouped.set(span.traceId, spans);
      }
    }
  }
  return [...grouped].flatMap(([id, spans]) => {
    const root = spans.find(span => span.name === 'POST /checkout' && span.service === 'checkout');
    if (!root) return [];
    const time = Number(BigInt(root.startTimeUnixNano) / 1000000n);
    if (time < start || time > end) return [];
    const mapped = spans.map(span => ({
      id: span.spanId, parentId: /^[a-f0-9]{16}$/.test(span.parentSpanId) ? span.parentSpanId : undefined,
      name: text(span.name), service: span.service,
      error: span.status?.code === 2 || span.status?.code === 'STATUS_CODE_ERROR',
      durationMs: Math.max(0, Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1000000),
    }));
    return [{id, start: new Date(time).toISOString(), durationMs: Math.max(0, Number(BigInt(root.endTimeUnixNano) - BigInt(root.startTimeUnixNano)) / 1000000), error: mapped.some(span => span.error), version: root.version, spans: mapped}];
  }).sort((a, b) => b.start.localeCompare(a.start));
}
function parseMetrics(data: any): MetricSeries[] {
  if (data?.status !== 'success' || !Array.isArray(data.data?.result)) throw new Error('Unexpected metric response');
  return data.data.result.slice(0, 12).map((series: any) => ({
    labels: Object.fromEntries(Object.entries(series.metric ?? {}).filter(([key]) => ['service_version', 'service_name'].includes(key)).map(([key, value]) => [key, text(value, 80)])),
    values: (Array.isArray(series.values) ? series.values : []).slice(0, 121).filter((v: any) => Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(Number(v[1]))),
  }));
}

/** Every tool and destination is fixed by the server, never taken from a question. */
export async function collect(start: number, end: number, fetcher: Fetcher = fetchJson): Promise<Collection> {
  const result: Collection = {evidence: [], gaps: [], logs: [], traces: [], errorSeries: [], toolCalls: 0};
  const signal = AbortSignal.timeout(20000);
  const add = (entry: Omit<Evidence, 'id' | 'retrievedAt'>) => result.evidence.push({...entry, id: randomUUID(), retrievedAt: new Date().toISOString()});
  const tool = async (name: string, action: () => Promise<void>) => {
    if (++result.toolCalls > 8) throw new Error('Tool budget exceeded');
    try {await action();} catch (error) {
      result.gaps.push(`${name}: ${error instanceof Error ? error.message : 'source unavailable'}.`);
    }
  };
  const range = (query: string) => `${SOURCES.prometheus}/api/v1/query_range?${new URLSearchParams({query, start: String(start / 1000), end: String(end / 1000), step: String(Math.max(10, Math.ceil((end - start) / 120000)))})}`;
  const errorQuery = 'sum by (service_version) (rate(checkout_errors_total{service_name="checkout"}[1m])) / sum by (service_version) (rate(checkout_requests_total{service_name="checkout"}[1m]))';
  const trafficQuery = 'sum by (service_version) (rate(checkout_requests_total{service_name="checkout"}[1m]))';
  await Promise.all([
    tool('Service readiness', async () => {
      const data = await fetcher(`${SOURCES.checkout}/healthz`, signal);
      if (data.service !== 'checkout' || data.status !== 'ready') throw new Error('Unexpected service identity');
      add({kind: 'health', title: 'Checkout process readiness', source: 'Checkout', query: 'GET /healthz', summary: `Process is ready; current version ${text(data.version, 80)}. This does not verify dependency health.`, data: {service: 'checkout', version: text(data.version, 80), status: 'ready'}});
    }),
    tool('Error-rate metrics', async () => {
      result.errorSeries = parseMetrics(await fetcher(range(errorQuery), signal));
      const samples = result.errorSeries.flatMap(series => series.values.map(v => Number(v[1])));
      add({kind: 'metrics', title: 'Checkout error ratio by version', source: 'Prometheus', query: errorQuery, summary: samples.length ? `${samples.length} finite samples; highest observed ratio ${(Math.max(...samples) * 100).toFixed(1)}%.` : 'No finite error-ratio samples in this window.', data: result.errorSeries});
      if (!samples.length) result.gaps.push('Error-ratio data is empty or undefined; generate traffic and allow at least two scrapes.');
    }),
    tool('Traffic metrics', async () => {
      const series = parseMetrics(await fetcher(range(trafficQuery), signal));
      add({kind: 'metrics', title: 'Checkout request rate by version', source: 'Prometheus', query: trafficQuery, summary: `${series.flatMap(s => s.values).length} request-rate samples retrieved.`, data: series});
    }),
    tool('Request traces', async () => {
      const params = new URLSearchParams({'query.service_name': 'checkout', 'query.start_time_min': new Date(start).toISOString(), 'query.start_time_max': new Date(end).toISOString(), 'query.search_depth': '10'});
      result.traces = parseTraces(await fetcher(`${SOURCES.jaeger}/api/v3/traces?${params}`, signal), start, end);
      for (const item of result.traces) add({kind: 'traces', title: `${item.error ? 'Failed' : 'Successful'} checkout request`, source: 'Jaeger', query: `service=checkout; trace=${item.id}; limit=10`, summary: `${item.spans.length} spans, ${item.durationMs.toFixed(1)} ms, version ${item.version || 'unavailable'}.`, data: item, link: `${SOURCES.jaeger}/trace/${item.id}`});
      if (!result.traces.length) result.gaps.push('No checkout traces were found. Sampling/export loss or no traffic can explain missing traces.');
    }),
    tool('Logs and configuration', async () => {
      const data = await fetcher(`${SOURCES.checkout}/telemetry/logs?${new URLSearchParams({start: String(start), end: String(end)})}`, signal);
      if (!Array.isArray(data.logs)) throw new Error('Unexpected log response; rebuild the local lab image');
      result.logs = data.logs.slice(-200).map(log).filter((item: LogRecord | undefined): item is LogRecord => !!item).filter((item: LogRecord) => Date.parse(item.timestamp) >= start && Date.parse(item.timestamp) <= end);
      result.deployment = log(data.deployment);
      add({kind: 'logs', title: 'Checkout structured log records', source: 'Checkout evidence buffer', query: 'GET /telemetry/logs; limit=200; selected start/end', summary: `${result.logs.length} records retrieved. Buffer resets when the process restarts.`, data: result.logs});
      if (result.deployment) add({kind: 'configuration', title: 'Latest checkout configuration event', source: 'Checkout evidence buffer', query: 'Latest deployment.configured record', summary: `Version ${result.deployment.version}; inventory endpoint ${result.deployment.inventoryUrl ?? 'not allowlisted'}. Event time: ${result.deployment.timestamp}.`, data: result.deployment});
      result.gaps.push('Logs retain at most 200 records from the current process. Prior deployments and older request logs may be unavailable.');
    }),
    tool('Knowledge retrieval', async () => {
      const catalog = JSON.parse(await readFile(`${ROOT}/docusaurus/static/catalog.json`, 'utf8'));
      const guide = catalog.solutions.find((item: any) => item.slug === 'telemetry-collection-paths');
      if (!guide) throw new Error('Guide unavailable');
      add({kind: 'guide', title: 'Checkout incident investigation runbook', source: 'Knowledge hub', query: 'Curated checkout incident workflow and telemetry collection guide', summary: 'Inspect the dependency span and endpoint configuration, validate a correction, then check new traffic and a connected trace.', data: {guide: text(guide.name), steps: ['Inspect dependency spans', 'Compare endpoint configuration', 'Validate recovery using new traffic']}, link: '/learn/checkout-incident/'});
    }),
  ]);
  result.evidence.sort((a, b) => `${a.kind}:${a.title}`.localeCompare(`${b.kind}:${b.title}`));
  return result;
}
