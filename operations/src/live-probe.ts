import {STSClient, GetCallerIdentityCommand} from '@aws-sdk/client-sts';
import {CloudWatchClient, GetMetricDataCommand} from '@aws-sdk/client-cloudwatch';
import {CloudWatchLogsClient, FilterLogEventsCommand} from '@aws-sdk/client-cloudwatch-logs';
import {XRayClient, GetTraceSummariesCommand, BatchGetTracesCommand} from '@aws-sdk/client-xray';

export interface LiveTarget {account: string; region: string; roleArn: string; traceBackend: 'xray-indexed'}
export function liveTarget(raw: unknown): LiveTarget {
  const target = raw as LiveTarget;
  if (!target || Object.keys(target).some(key => !['account', 'region', 'roleArn', 'traceBackend'].includes(key))
    || !/^\d{12}$/.test(target.account) || target.account === '000000000000' || !/^[a-z]{2}-[a-z]+-\d$/.test(target.region)
    || !new RegExp(`^arn:aws:iam::${target.account}:role/[a-zA-Z0-9+=,.@_/-]+$`).test(target.roleArn) || target.traceBackend !== 'xray-indexed') throw new Error('Supply a real account ID, Region, role ARN, and explicitly validated xray-indexed backend.');
  return target;
}
export function verifyCaller(target: LiveTarget, identity: {Account?: string; Arn?: string}) {
  const roleName = target.roleArn.split('/').at(-1)!;
  if (identity.Account !== target.account || !identity.Arn?.startsWith(`arn:aws:sts::${target.account}:assumed-role/${roleName}/`)) throw new Error('Caller account or role does not match the selected development target.');
}
/** Opt-in CLI probe only. Never imported by the web server; no profile/default provider chain. */
export async function probeLive(target: LiveTarget, env: NodeJS.ProcessEnv = process.env) {
  if (env.OPS_ENABLE_LIVE_PROBE !== '1') throw new Error('Live probe is disabled. Explicitly set OPS_ENABLE_LIVE_PROBE=1.');
  const {AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken} = env;
  if (!accessKeyId || !secretAccessKey || !sessionToken) throw new Error('Supply temporary role-session credentials through environment variables. AWS profiles are not read.');
  target = liveTarget(target);
  const config = {region: target.region, credentials: {accessKeyId, secretAccessKey, sessionToken}, maxAttempts: 1,
    requestHandler: {connectionTimeout: 3000, requestTimeout: 8000}};
  const sts = new STSClient(config);
  const metrics = new CloudWatchClient(config);
  const logs = new CloudWatchLogsClient(config);
  const traces = new XRayClient(config);
  const abortSignal = AbortSignal.timeout(20000);
  const options = {abortSignal};
  const end = new Date();const start = new Date(end.getTime() - 900000);
  try {
    const identity = await sts.send(new GetCallerIdentityCommand({}), options);
    verifyCaller(target, identity); // No telemetry call is permitted before identity matching.
    const checks = await Promise.allSettled([
      metrics.send(new GetMetricDataCommand({StartTime: start, EndTime: end, MaxDatapoints: 60, MetricDataQueries: ['Requests', 'Errors'].map((name, i) => ({Id: i ? 'errors' : 'requests',
        MetricStat: {Metric: {Namespace: 'AIOps/Checkout', MetricName: name, Dimensions: [{Name: 'Service', Value: 'checkout'}]}, Period: 60, Stat: 'Sum'}}))}), options).then(response => ({source: 'metrics',
        samples: response.MetricDataResults?.reduce((n, series) => n + (series.Values?.length ?? 0), 0) ?? 0,
        incomplete: !!response.NextToken || response.MetricDataResults?.some(series => series.StatusCode !== 'Complete')})),
      ...['/aiops/development/checkout', '/aiops/development/changes'].map(logGroupName => logs.send(new FilterLogEventsCommand({logGroupName, startTime: start.getTime(), endTime: end.getTime(), limit: 20,
        filterPattern: '{ $."service.name" = "checkout" }', unmask: false}), options).then(response => ({source: logGroupName.endsWith('changes') ? 'changes' : 'logs', records: response.events?.length ?? 0, incomplete: !!response.nextToken}))),
      (async () => {
        const summaries = await traces.send(new GetTraceSummariesCommand({StartTime: start, EndTime: end, FilterExpression: 'service("checkout")', Sampling: false, TimeRangeType: 'TraceId'}), options);
        const ids = (summaries.TraceSummaries ?? []).flatMap(item => item.Id && /^1-[a-f0-9]{8}-[a-f0-9]{24}$/.test(item.Id) ? [item.Id] : []).slice(0, 5);
        if (!ids.length) return {source: 'traces', records: 0, incomplete: !!summaries.NextToken};
        const response = await traces.send(new BatchGetTracesCommand({TraceIds: ids}), options);
        return {source: 'traces', records: response.Traces?.length ?? 0, incomplete: !!summaries.NextToken || !!response.NextToken || !!response.UnprocessedTraceIds?.length};
      })(),
    ]);
    return {mode: 'live-read-only-probe', target, window: {start, end}, identityVerified: true,
      checks: checks.map((result, index) => result.status === 'fulfilled' ? result.value : {source: ['metrics', 'logs', 'changes', 'traces'][index], status: 'unavailable'}),
      note: 'Access/readiness check only. Empty or incomplete data is not service health or incident validation. No raw telemetry or credentials are printed.'};
  } finally {sts.destroy();metrics.destroy();logs.destroy();traces.destroy();}
}
