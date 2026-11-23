import type {AwsReaders} from './aws-telemetry.js';
import type {AwsScenario} from './aws-investigation.js';

const xrayId = (at: number, suffix: string) => `1-${Math.floor(at / 1000).toString(16).padStart(8, '0')}-${suffix.repeat(24)}`;
/** SDK-shaped in-memory responses only. No clients, credentials, or profiles. */
export function mockAwsReaders(scenario: AwsScenario, eventTime?: number, configuration?: {version: string; inventoryUrl: string; requestFailure: boolean}): AwsReaders {
  const sourceStart = (start: number) => eventTime === undefined ? start : eventTime - 61000;
  const metadata = {$metadata: {httpStatusCode: 200}};
  const healthy = configuration ? !configuration.requestFailure : scenario === 'healthy';
  const version = configuration?.version ?? (scenario === 'version-mismatch' ? 'simulated-v2' : 'simulated-v1');
  const fail = async () => {
    if (scenario === 'denied') throw Object.assign(new Error('Simulated denial'), {name: 'AccessDeniedException'});
    if (scenario === 'timeout') await new Promise(() => {});
  };
  return {
    metrics: {send: async command => {
      await fail();
      const time = new Date(sourceStart(command.input.StartTime!.getTime()) + 60000);
      return {...metadata, MetricDataResults: scenario === 'empty' ? [] : [
        {Id: 'requests', StatusCode: 'Complete' as const, Timestamps: [time], Values: [10]},
        {Id: 'errors', StatusCode: 'Complete' as const, Timestamps: [time], Values: [healthy ? 0 : 4]},
      ]};
    }},
    logs: {send: async command => {
      await fail();
      const at = sourceStart(command.input.startTime!) + 61000;
      return {...metadata, events: scenario === 'empty' ? [] : [{eventId: 'simulated-checkout', timestamp: at,
        message: JSON.stringify({'service.name': 'checkout', 'service.version': version,
          message: healthy ? 'checkout.completed' : 'checkout.failed', trace_id: xrayId(at, 'a').slice(2).replace('-', ''), span_id: 'b'.repeat(16)})}]};
    }},
    changes: {send: async command => {
      await fail();
      const records = [{at: sourceStart(command.input.startTime!) + 30000, version: configuration?.version ?? 'simulated-v1', target: configuration?.inventoryUrl ?? (healthy ? 'http://inventory:8081' : 'http://inventory:9999')}];
      if (scenario === 'recovery') records.push({at: sourceStart(command.input.startTime!) + 90000, version: 'simulated-recovered', target: 'http://inventory:8081'});
      return {...metadata, events: ['empty', 'missing-changes'].includes(scenario) ? [] : records.map((record, index) => ({eventId: `change-${index}`, timestamp: record.at,
        message: JSON.stringify({'service.name': 'checkout', 'service.version': record.version, message: 'deployment.configured', change_id: `simulated-change-${index}`, inventory_url: record.target})}))};
    }},
    traces: {
      summaries: async command => {
        await fail();
        const at = sourceStart(command.input.StartTime!.getTime());
        return {...metadata, TraceSummaries: ['empty', 'missing-traces'].includes(scenario) ? [] : [
          {Id: xrayId(at + 61000, 'a')}, ...(scenario === 'recovery' ? [{Id: xrayId(at + 121000, 'c')}] : []),
        ]};
      },
      batch: async command => {
        await fail();
        return {...metadata, Traces: (command.input.TraceIds ?? []).map(id => {
          const recovered = id.endsWith('c'.repeat(24));
          const at = parseInt(id.split('-')[1], 16);
          const failed = !healthy && !recovered;
          return {Id: id, Segments: [{Id: 'b'.repeat(16), Document: JSON.stringify({
            id: 'b'.repeat(16), trace_id: id, name: 'checkout', start_time: at, end_time: at + 0.1,
            fault: failed, annotations: {service_version: recovered ? 'simulated-recovered' : version},
            subsegments: [{id: 'd'.repeat(16), name: 'inventory', start_time: at + 0.01, end_time: at + 0.09,
              fault: failed, http: {request: {url: configuration?.inventoryUrl ?? (failed ? 'http://inventory:9999' : 'http://inventory:8081')}, response: {status: failed ? 503 : 200}}}],
          })}]};
        })};
      },
    },
  };
}
