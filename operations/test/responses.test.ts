import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {Responses, verifyRecovery, responseScenario, type ResponseContext, type ResponseScenario, type RecoveryObservation} from '../src/responses.js';

async function setup(work: (engine: Responses, context: ResponseContext, directory: string) => Promise<void>, scenario: ResponseScenario = 'recovered') {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-responses-'));
  const context: ResponseContext = {incidentId: randomUUID(), investigationId: randomUUID(), fingerprint: 'stable-evidence', active: true, version: 'simulated-v1', evidenceIds: ['trace', 'config', 'log']};
  try {const engine = new Responses(directory, async id => ({...structuredClone(context), incidentId: id}), scenario, 10);await engine.initialize();await work(engine, context, directory);} finally {await rm(directory, {recursive: true, force: true});}
}
test('proposal is reviewable, bounded, reusable, and cannot execute before explicit exact approval', async () => setup(async (engine, context) => {
  const action = await engine.propose(context.incidentId);assert.equal(action.status, 'proposed');assert.equal(action.before.inventoryUrl, 'http://inventory:9999');assert.equal(action.after.inventoryUrl, 'http://inventory:8081');
  assert.equal((await engine.propose(context.incidentId)).id, action.id);
  await assert.rejects(engine.execute(action.id, 'operator-session'), /approval/);
  await assert.rejects(engine.approve(action.id, 'wrong-digest', 'operator-session'), /exact proposal/);
  await assert.rejects(engine.approve(action.id, action.digest, ''), /exact proposal/);
  assert.equal((await engine.workload()).revision, 1);
  const approved = await engine.approve(action.id, action.digest, 'operator-session');
  assert.equal(approved.approval?.by, 'local-operator');assert.doesNotMatch(JSON.stringify(approved), /operator-session|sessionHash/);
  await assert.rejects(engine.execute(action.id, 'another-session'), /approval/);
}));
test('approved execution verifies 20 fresh requests and connected trace; retries cannot apply twice', async () => setup(async (engine, context) => {
  const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');
  const result = await engine.execute(action.id, 'session');assert.equal(result.status, 'completed');assert.equal(result.execution?.verification?.outcome, 'recovered');
  assert.equal((await engine.workload()).revision, 2);assert.equal(result.execution?.verification?.evidence.length, 4);
  const repeated = await engine.execute(action.id, 'session');assert.equal(repeated.execution?.id, result.execution?.id);assert.equal((await engine.workload()).revision, 2);
  const report = await engine.report(action.id);assert.equal(report.simulation, true);assert.ok(report.followUps.length);assert.match(report.cause, /not proof/);
}));
for (const scenario of ['failure', 'missing-evidence', 'execution-error', 'timeout'] as const) {
  test(`${scenario} cannot be reported as recovered`, async () => setup(async (engine, context) => {
    const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');
    const result = await engine.execute(action.id, 'session');
    if (scenario === 'execution-error' || scenario === 'timeout') {assert.equal(result.status, 'failed');assert.equal((await engine.workload()).revision, 1);}
    else {assert.equal(result.status, 'completed');assert.equal(result.execution?.verification?.outcome, scenario === 'failure' ? 'failed' : 'inconclusive');}
    assert.notEqual(result.execution?.verification?.outcome, 'recovered');
    const repeated = await engine.execute(action.id, 'session');assert.equal(repeated.execution?.id, result.execution?.id);
  }, scenario));
}
test('rollback is a new proposal with separate approval and restores the prior configuration without claiming health', async () => setup(async (engine, context) => {
  const original = await engine.propose(context.incidentId);await engine.approve(original.id, original.digest, 'session');await engine.execute(original.id, 'session');
  const rollback = await engine.propose(context.incidentId, original.id);assert.equal(rollback.runbook, 'restore-prior-endpoint');assert.equal(rollback.after.inventoryUrl, 'http://inventory:9999');
  await assert.rejects(engine.execute(rollback.id, 'session'), /approval/);
  await assert.rejects(engine.approve(rollback.id, original.digest, 'session'), /exact proposal/);
  await engine.approve(rollback.id, rollback.digest, 'session');const result = await engine.execute(rollback.id, 'session');
  assert.equal(result.execution?.verification?.outcome, 'rolled-back');assert.equal((await engine.workload()).inventoryUrl, original.before.inventoryUrl);assert.equal((await engine.workload()).revision, 3);
}));
test('failed rollback preserves corrected configuration and records escalation', async () => setup(async (engine, context) => {
  const original = await engine.propose(context.incidentId);await engine.approve(original.id, original.digest, 'session');await engine.execute(original.id, 'session');
  const rollback = await engine.propose(context.incidentId, original.id);await engine.approve(rollback.id, rollback.digest, 'session');const result = await engine.execute(rollback.id, 'session');
  assert.equal(result.status, 'failed');assert.equal((await engine.workload()).inventoryUrl, 'http://inventory:8081');assert.ok((await engine.report(rollback.id)).followUps.length);
}, 'rollback-failure'));
test('changed incident evidence and a resolved incident invalidate the approval', async () => setup(async (engine, context) => {
  const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');context.fingerprint = 'new-evidence';
  await assert.rejects(engine.execute(action.id, 'session'), /evidence changed/);assert.equal((await engine.workload()).revision, 1);
  context.active = false;await assert.rejects(engine.propose(context.incidentId), /active request-failure/);
}));
test('two incidents cannot execute approvals for the same stale workload revision', async () => setup(async (engine, context) => {
  const first = await engine.propose(context.incidentId);const second = await engine.propose(randomUUID());
  await engine.approve(first.id, first.digest, 'session');await engine.approve(second.id, second.digest, 'session');await engine.execute(first.id, 'session');
  await assert.rejects(engine.execute(second.id, 'session'), /workload changed/);assert.equal((await engine.workload()).revision, 2);
}));
test('expired proposals fail closed and restart revokes unexecuted approvals', async () => setup(async (engine, context, directory) => {
  const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');
  const restarted = new Responses(directory, async () => context);await restarted.initialize();assert.equal((await restarted.get(action.id)).status, 'proposed');
  await assert.rejects(restarted.execute(action.id, 'session'), /approval/);
  const path = join(directory, 'state.json');const state = JSON.parse(await readFile(path, 'utf8'));state.actions[0].expiresAt = new Date(0).toISOString();await writeFile(path, JSON.stringify(state));
  const expired = new Responses(directory, async () => context);await expired.initialize();await assert.rejects(expired.approve(action.id, action.digest, 'new-session'), /expired/);
}));
test('restart records an interrupted execution and never replays it', async () => setup(async (engine, context, directory) => {
  const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');
  const path = join(directory, 'state.json');const state = JSON.parse(await readFile(path, 'utf8'));state.actions[0].status = 'running';state.actions[0].execution = {id: randomUUID(), startedAt: new Date().toISOString()};await writeFile(path, JSON.stringify(state));
  const restarted = new Responses(directory, async () => context);await restarted.initialize();assert.equal((await restarted.get(action.id)).status, 'interrupted');
  assert.equal((await restarted.execute(action.id, 'session')).status, 'interrupted');assert.equal((await restarted.workload()).revision, 1);
}));
test('concurrent execution delivery produces at most one applied revision', async () => setup(async (engine, context) => {
  const action = await engine.propose(context.incidentId);await engine.approve(action.id, action.digest, 'session');
  const results = await Promise.allSettled([engine.execute(action.id, 'session'), engine.execute(action.id, 'session')]);
  assert.ok(results.some(result => result.status === 'fulfilled'));assert.equal((await engine.workload()).revision, 2);
}));
test('recovery requires fresh operation/version/endpoint, enough traffic, and a connected trace', () => {
  const action = {runbook: 'correct-inventory-endpoint' as const, after: {version: 'new-version', revision: 2, inventoryUrl: 'http://inventory:8081'}};
  const at = new Date().toISOString();
  const valid: RecoveryObservation = {operationId: 'execution-id', version: action.after.version, inventoryUrl: action.after.inventoryUrl, observedAt: at, requests: Array.from({length: 20}, (_, i) => ({id: String(i), success: true, ...(i === 0 ? {traceId: 'a'.repeat(32), spanId: 'b'.repeat(16)} : {})})), trace: {id: 'a'.repeat(32), rootService: 'checkout', dependencyService: 'inventory', endpoint: action.after.inventoryUrl, rootId: 'b'.repeat(16), dependencyId: 'c'.repeat(16), dependencyParentId: 'b'.repeat(16), error: false}};
  assert.equal(verifyRecovery(action, 'execution-id', at, valid).outcome, 'recovered');
  for (const patch of [{operationId: 'older-execution'}, {version: 'old-version'}, {inventoryUrl: 'http://inventory:9999'}, {observedAt: new Date(0).toISOString()}, {requests: []}, {requests: Array(20).fill({id: 'duplicate', success: true})}, {trace: undefined}, {trace: {...valid.trace!, id: 'f'.repeat(32)}}, {trace: {...valid.trace!, endpoint: 'http://inventory:9999'}}, {trace: {...valid.trace!, dependencyParentId: 'f'.repeat(16)}}]) assert.equal(verifyRecovery(action, 'execution-id', at, {...valid, ...patch}).outcome, 'inconclusive');
  assert.equal(verifyRecovery(action, 'execution-id', at, {...valid, requests: valid.requests.map(item => ({...item, success: false}))}).outcome, 'failed');
  assert.throws(() => responseScenario({OPS_RESPONSE_SCENARIO: 'arbitrary-command'}));
});

test('stored scope or parameter tampering cannot bypass the allowlist or displayed proposal digest', async () => setup(async (engine, context, directory) => {
  const action = await engine.propose(context.incidentId);
  const path = join(directory, 'state.json');const state = JSON.parse(await readFile(path, 'utf8'));
  state.actions[0].after.inventoryUrl = 'https://not-allowlisted.example';await writeFile(path, JSON.stringify(state));
  const tampered = new Responses(directory, async () => context);await tampered.initialize();
  await assert.rejects(tampered.approve(action.id, action.digest, 'session'), /scope or parameters/);
  assert.equal((await tampered.workload()).revision, 1);
}));
