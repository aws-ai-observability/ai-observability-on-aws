import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Incidents, simulatedAlerts, parseAlert} from '../src/incidents.js';
import {detectAlerts} from '../src/detection.js';
import {liveTarget, verifyCaller, probeLive} from '../src/live-probe.js';
async function workspace(action: (incidents: Incidents, directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-incidents-'));
  try {const incidents = new Incidents(directory);await incidents.initialize();await action(incidents, directory);} finally {await rm(directory, {recursive: true, force: true});}
}
test('related alerts group without merging latency or missing data; replay never creates another incident', async () => workspace(async incidents => {
  const events = simulatedAlerts();const result = await incidents.ingest(events);assert.equal(result.created.length, 3);
  const items = await incidents.list();assert.equal(items.length, 3);
  assert.equal(items[0].priority, 'P1');assert.equal(items[0].alertIds.length, 2);
  assert.equal(items[0].investigation.status, 'pending');
  assert(items.filter(item => item.family !== 'request-failure').every(item => item.investigation.status === 'not-supported'));
  const replay = await incidents.ingest(events);assert.equal(replay.duplicates, 4);assert.equal(replay.created.length, 0);
}));
test('fixed grouping window prevents chained alert merges; out-of-order OK does not erase a later alarm', async () => workspace(async incidents => {
  const event = simulatedAlerts(Date.now() - 1800000)[0];
  await incidents.ingest([event]);
  await incidents.ingest([{...event, id: 'ten', occurredAt: new Date(Date.parse(event.occurredAt) + 600000).toISOString()}]);
  await incidents.ingest([{...event, id: 'eleven', occurredAt: new Date(Date.parse(event.occurredAt) + 660000).toISOString()}]);
  assert.equal((await incidents.list()).length, 2);
  await incidents.ingest([{...event, id: 'late-ok', state: 'OK', occurredAt: new Date(Date.parse(event.occurredAt) + 1000).toISOString()}]);
  assert((await incidents.list()).find(item => item.alertIds.includes('ten'))!.activeSignals.length);
}));
test('cleared signals reduce priority without asserting recovery; ownership and feedback survive restart', async () => workspace(async (incidents, directory) => {
  const event = simulatedAlerts()[0];const result = await incidents.ingest([event]);const id = result.created[0];
  await incidents.ingest([{...event, id: 'clear', state: 'OK', value: 0, occurredAt: new Date(Date.parse(event.occurredAt) + 1000).toISOString()}]);
  const cleared = await incidents.get(id);assert.equal(cleared!.priority, 'P3');assert.equal(cleared!.status, 'open');
  await incidents.update(id, {owner: 'platform-team', status: 'acknowledged', feedback: 'useful'});
  await incidents.investigation(id, {status: 'running'}, true); // Signals cleared: cannot claim a new run.
  assert.notEqual((await incidents.get(id))!.investigation.status, 'running');
  const reopened = new Incidents(directory);await reopened.initialize();
  assert.equal((await reopened.get(id))!.owner, 'platform-team');assert.equal((await reopened.get(id))!.feedback, 'useful');
}));
test('concurrent replays are serialized and interrupted investigations require explicit retry', async () => workspace(async (incidents, directory) => {
  const events = simulatedAlerts();await Promise.all([incidents.ingest(events), incidents.ingest(events)]);
  const items = await incidents.list();assert.equal(items.length, 3);const incident = items[0];
  assert(await incidents.investigation(incident.id, {status: 'running'}, true));
  const reopened = new Incidents(directory);await reopened.initialize();assert.equal((await reopened.get(incident.id))!.investigation.status, 'interrupted');
}));
test('malformed alerts, wrong scope, arbitrary tools, invalid updates, and oversized batches are rejected', async () => workspace(async incidents => {
  const event = simulatedAlerts()[0];
  for (const patch of [{account: '123456789012'}, {region: 'eu-west-1'}, {environment: 'live'}, {url: 'http://secret'}, {value: Infinity}, {occurredAt: 'bad'}]) assert.throws(() => parseAlert({...event, ...patch}));
  await assert.rejects(incidents.ingest(Array(21).fill(event)));
  await assert.rejects(incidents.update('missing', {tool: 'shell'}));
}));
test('detector uses minimum traffic and robust latency baseline; healthy fixtures produce no alerts', () => {
  const sample = {id: 'sample', at: Date.now(), requests: 100, errors: 0, latencyP95Ms: 120, baselineLatencyMs: [100,110,115,120,130], inventoryAvailable: true, telemetryComplete: true};
  assert.deepEqual(detectAlerts(sample), []);
  assert.equal(detectAlerts({...sample, requests: 1}).at(0)?.state, 'INSUFFICIENT_DATA');
  assert(detectAlerts({...sample, latencyP95Ms: 1500}).some(event => event.signal === 'latency-p95'));
  assert.throws(() => detectAlerts({...sample, errors: 101}));
});
test('live preparation rejects placeholders and wrong identities before telemetry; probing is opt-in', async () => {
  assert.throws(() => liveTarget({account: 'ACCOUNT_ID_PENDING'}));
  const target = liveTarget({account: '123456789012', region: 'us-east-1', roleArn: 'arn:aws:iam::123456789012:role/read-only', traceBackend: 'xray-indexed'});
  assert.throws(() => verifyCaller(target, {Account: '999999999999', Arn: 'arn:aws:sts::999999999999:assumed-role/read-only/test'}));
  assert.throws(() => verifyCaller(target, {Account: target.account, Arn: 'arn:aws:sts::123456789012:assumed-role/admin/test'}));
  verifyCaller(target, {Account: target.account, Arn: 'arn:aws:sts::123456789012:assumed-role/read-only/test'});
  await assert.rejects(probeLive(target, {}), /disabled/);
  await assert.rejects(probeLive(target, {OPS_ENABLE_LIVE_PROBE: '1'}), /temporary/);
});
