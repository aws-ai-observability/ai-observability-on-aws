import {randomUUID} from 'node:crypto';
import {collect} from './telemetry.js';
import type {Collection, Finding, Investigation, LogRecord} from './types.js';

export function analyze(question: string, minutes: number, start: number, end: number, data: Collection, durationMs = 0): Investigation {
  const findings: Finding[] = [];
  const gaps = [...data.gaps];
  const find = (kind: string) => data.evidence.find(item => item.kind === kind);
  const add = (type: Finding['type'], title: string, detail: string, evidenceIds: string[]) => {
    if (evidenceIds.length) findings.push({id: randomUUID(), type, title, detail, evidenceIds});
  };
  const failed = data.traces.filter(trace => trace.error);
  const peakError = Math.max(0, ...data.errorSeries.flatMap(series => series.values.map(value => Number(value[1]))));
  const hasFailedLog = data.logs.some(log => log.message === 'checkout.failed');
  const failureSeen = failed.length > 0 || peakError > 0 || hasFailedLog;
  const requestEvidence = data.evidence.filter(item => item.kind === 'traces' && (item.data as any)?.error).map(item => item.id);
  const logEvidence = find('logs');
  const metricEvidence = data.evidence.find(item => item.title === 'Checkout error ratio by version');
  if (failed.length) add('observation', 'Failed requests appear in the selected window', `${failed.length} of the ${data.traces.length} retrieved traces contain an error. This bounded trace sample is not a population failure rate.`, requestEvidence);
  if (peakError > 0 && metricEvidence) add('observation', 'Error-ratio metrics show impact', `The highest finite ratio retrieved was ${(peakError * 100).toFixed(1)}% for a deployment-version series in the selected window. Historical errors do not establish that failure is still ongoing.`, [metricEvidence.id]);
  if (hasFailedLog && logEvidence) add('observation', 'Checkout logged request failures', 'Structured records report checkout failures. Trace IDs connect these observations to individual requests.', [logEvidence.id]);
  const configEvidence = find('configuration');
  const deployment = data.deployment;
  if (deployment?.inventoryUrl && configEvidence) {
    add('observation', 'Latest endpoint configuration is available', `Version ${deployment.version} recorded inventory endpoint ${deployment.inventoryUrl} at ${deployment.timestamp}. This is the latest process configuration, which can differ from an older failing deployment.`, [configEvidence.id]);
    const sameVersionFailed = failed.some(trace => trace.version && trace.version === deployment.version && Date.parse(trace.start) >= Date.parse(deployment.timestamp));
    if (deployment.inventoryUrl === 'http://inventory:9999' && sameVersionFailed) {
      add('hypothesis', 'Investigate the inventory endpoint configuration', 'The current configuration targets port 9999 while the reference inventory service is configured for port 8081. Failing traces from this same version support checking this mismatch. Confirm inventory health before treating it as the sole cause.', [configEvidence.id, ...requestEvidence.filter(id => (data.evidence.find(item => item.id === id)?.data as any)?.version === deployment.version)]);
    }
  } else gaps.push('An allowlisted inventory endpoint was not available; endpoint-related causes cannot be established.');
  if (failed.some(trace => !trace.version)) gaps.push('Some failing traces lack deployment-version identity; do not attribute them to the latest configuration.');
  const positiveEvidence = data.traces.some(trace => !trace.error) || data.errorSeries.some(series => series.values.length);
  if (!failureSeen && positiveEvidence) {
    const evidence = data.evidence.find(item => item.kind === 'traces') ?? metricEvidence;
    if (evidence) add('observation', 'No failures were observed in the retrieved evidence', 'The bounded sample did not show errors. This does not prove that every request succeeded or that dependencies are healthy.', [evidence.id]);
  }
  if (!failureSeen && !positiveEvidence) gaps.push('There is not enough request evidence to assess failures. Generate checkout traffic and check telemetry export.');
  if (/slow|latency|duration/i.test(question)) gaps.push('This initial workflow has individual trace durations but no latency baseline or percentile comparison. It cannot establish a latency regression.');
  gaps.push('Inventory is not actively probed by this read-only workflow. Current dependency health and recovery require separate validation.');
  const timelineRecords: {record: LogRecord; evidenceId: string}[] = data.logs.map(record => ({record, evidenceId: logEvidence?.id ?? ''}));
  if (deployment && configEvidence && Date.parse(deployment.timestamp) >= start && Date.parse(deployment.timestamp) <= end) timelineRecords.push({record: deployment, evidenceId: configEvidence.id});
  const timeline = timelineRecords.filter(({record, evidenceId}) => evidenceId && ['deployment.configured', 'checkout.failed', 'inventory.request.failed', 'checkout.completed'].includes(record.message)).sort((a, b) => a.record.timestamp.localeCompare(b.record.timestamp));
  const unique = timeline.filter((item, index) => timeline.findIndex(other => other.record.timestamp === item.record.timestamp && other.record.message === item.record.message) === index).slice(-30);
  const outcome = failureSeen ? 'failures-observed' : positiveEvidence ? 'no-failures-observed' : 'inconclusive';
  return {
    id: randomUUID(), createdAt: new Date().toISOString(), question, environment: 'local-lab', service: 'checkout', mode: 'guided-evidence',
    window: {start: new Date(start).toISOString(), end: new Date(end).toISOString(), minutes}, outcome,
    headline: failureSeen ? 'Checkout failures were observed in this window.' : positiveEvidence ? 'No failures were observed in the retrieved sample.' : 'More telemetry is needed to investigate checkout.',
    findings, evidence: data.evidence, gaps: [...new Set(gaps)],
    nextSteps: failureSeen ? ['Inspect the failed dependency spans and their deployment version.', 'Compare that version’s endpoint configuration with inventory’s listening endpoint.', 'If a correction is authorized, apply it separately and verify new traffic and a connected trace.'] : ['Generate representative checkout traffic and keep the service/time window consistent.', 'Inspect the telemetry pipeline if expected evidence is missing.', 'Use a separate recovery check before declaring the service healthy.'],
    timeline: unique.map(({record, evidenceId}) => ({timestamp: record.timestamp, title: `${record.message} · ${record.version}`, evidenceId})),
    usage: {toolCalls: data.toolCalls, durationMs, modelCalls: 0},
  };
}

export async function investigate(question: string, minutes: number) {
  const started = performance.now();
  const end = Date.now();
  const start = end - minutes * 60000;
  const data = await collect(start, end);
  return analyze(question, minutes, start, end, data, Math.round(performance.now() - started));
}
