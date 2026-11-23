import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';

test('alert ingestion automatically saves one investigation, deduplicates delivery, and persists triage across restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-phase3-api-'));
  const password = randomBytes(24).toString('base64url');
  const origin = 'http://127.0.0.1:4394';
  let server: ReturnType<typeof spawn> | undefined;
  let cookie = '';
  const start = async (mode = 'aws-mock') => {
    server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {cwd: new URL('..', import.meta.url), env: {...process.env, OPS_OPERATOR_PASSWORD: password, OPS_PORT: '4394', OPS_DATA_DIR: mode === 'local-lab' ? join(directory, 'local-only') : directory, OPS_REASONING_MODE: 'guided', OPS_TELEMETRY_MODE: mode, OPS_AWS_MOCK_SCENARIO: 'failure'}, stdio: ['ignore', 'pipe', 'pipe']});
    await Promise.race([once(server.stdout!, 'data'), new Promise((_, reject) => setTimeout(() => reject(new Error('Startup timed out')), 10000).unref())]);
  };
  const stop = async () => {if (server) {const exited = once(server, 'exit');server.kill('SIGTERM');await exited;server = undefined;}};
  const request = (path: string, data?: unknown, requestOrigin = origin) => fetch(`${origin}/api/ops${path}`, {method: data === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json', origin: requestOrigin, cookie}, body: data === undefined ? undefined : JSON.stringify(data)});
  const login = async () => {const response = await request('/login', {password});assert.equal(response.status, 200);cookie = response.headers.get('set-cookie')!.split(';')[0];};
  try {
    await start();assert.equal((await request('/incidents')).status, 401);await login();
    assert.equal((await request('/incidents/simulate', {scenario: 'checkout-failure'}, 'https://foreign.example')).status, 403);
    assert.equal((await request('/incidents/simulate', {scenario: 'unsupported'})).status, 400);
    const response = await request('/incidents/simulate', {scenario: 'checkout-failure'});assert.equal(response.status, 200);
    const result = await response.json();assert.equal(result.accepted, 4);assert.equal(result.items.length, 3);
    const failure = result.items.find((item: {family: string}) => item.family === 'request-failure');
    assert.equal(failure.investigation.status, 'completed');assert.equal(failure.alertIds.length, 2);
    const evidence = await (await request(`/investigations/${failure.investigation.id}`)).json();
    assert.equal(evidence.environment, 'aws-mock');assert.ok(evidence.savedAt);assert.equal(evidence.usage.modelCalls, 0);
    assert.ok(evidence.findings.some((item: {type: string}) => item.type === 'hypothesis'));
    const replay = await (await request('/incidents/simulate', {scenario: 'checkout-failure'})).json();
    assert.equal(replay.duplicates, 4);assert.equal(replay.created.length, 0);
    const summaries = await (await request('/investigations')).json();assert.equal(summaries.items.length, 1);
    assert.equal((await request(`/incidents/${failure.id}`, {status: 'acknowledged', owner: 'platform-team', feedback: 'useful'})).status, 200);
    assert.equal((await request(`/incidents/${failure.id}`, {source: 'live'})).status, 400);
    assert.equal((await request(`/incidents/${failure.id}/investigate`, {model: 'arbitrary'})).status, 400);
    const detail = await (await request(`/incidents/${failure.id}`)).json();assert.equal(detail.events.length, 2);
    assert.equal((await request('/alerts', {events: [{...detail.events[0], id: 'wrong-account', account: '123456789012'}]})).status, 400);
    await stop();cookie = '';await start();await login();
    const persisted = await (await request(`/incidents/${failure.id}`)).json();
    assert.equal(persisted.item.owner, 'platform-team');assert.equal(persisted.item.status, 'acknowledged');
    assert.equal(persisted.item.investigation.id, failure.investigation.id);
    await stop();cookie = '';await start('local-lab');await login();assert.equal((await request('/incidents')).status, 409);
  } finally {await stop();await rm(directory, {recursive: true, force: true});}
});
