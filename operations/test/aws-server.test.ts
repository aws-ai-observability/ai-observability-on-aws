import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Store} from '../src/store.js';
import {analyze} from '../src/analyze.js';

test('AWS API enforces scope and preserves evidence across restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-aws-api-'));
  const password = randomBytes(24).toString('base64url');
  const port = 4393;
  const origin = `http://127.0.0.1:${port}`;
  const store = new Store(directory);
  await store.initialize();
  const local = {id: '00000000-0000-4000-8000-000000000000'};
  let server: ReturnType<typeof spawn> | undefined;
  const start = async (scenario = 'failure') => {
    server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {cwd: new URL('..', import.meta.url), env: {...process.env,
      OPS_OPERATOR_PASSWORD: password, OPS_PORT: String(port), OPS_DATA_DIR: directory, OPS_REASONING_MODE: 'guided', OPS_TELEMETRY_MODE: 'aws-mock', OPS_AWS_MOCK_SCENARIO: scenario}, stdio: ['ignore', 'pipe', 'pipe']});
    await Promise.race([once(server.stdout!, 'data'), new Promise((_, reject) => setTimeout(() => reject(new Error('Server startup timed out')), 10000).unref())]);
  };
  const stop = async () => {if (server) {const exit = once(server, 'exit');server.kill('SIGTERM');await exit;server = undefined;}};
  const request = (path: string, body?: unknown, cookie = '') => fetch(`${origin}/api/ops${path}`, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json', origin, cookie}, body: body === undefined ? undefined : JSON.stringify(body)});
  const login = async () => {const response = await request('/login', {password});assert.equal(response.status, 200);return response.headers.get('set-cookie')!.split(';')[0];};
  try {
    await start();
    assert.equal((await request('/investigations')).status, 401);
    assert.equal((await (await request('/session')).json()).environment, 'aws-mock');
    let cookie = await login();
    const body = {question: 'Why is checkout failing?', service: 'checkout', environment: 'aws-mock', minutes: 15};
    for (const override of [{environment: 'local-lab'}, {service: 'inventory'}, {minutes: 121}, {account: '123456789012'}, {region: 'eu-west-1'}, {namespace: 'other'}, {logGroup: 'other'}]) {
      assert.equal((await request('/investigations', {...body, ...override}, cookie)).status, 400);
    }
    assert.equal((await request(`/investigations/${local.id}`, undefined, cookie)).status, 404);
    assert.equal((await request(`/investigations/${local.id}/save`, {}, cookie)).status, 404);
    const response = await request('/investigations', body, cookie);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.outcome, 'failures-observed');
    assert.equal(result.environment, 'aws-mock');
    assert.equal(result.aws.scope.account, 'ACCOUNT_ID_PENDING');
    assert.equal(result.evidence.length, 4);
    assert.ok(result.findings.some((item: {type: string}) => item.type === 'hypothesis'));
    assert.ok(result.timeline.some((item: {title: string}) => item.title.includes('deployment.configured')));
    assert.equal((await request(`/investigations/${result.id}/save`, {}, cookie)).status, 200);
    await stop();await start();
    assert.equal((await request(`/investigations/${result.id}`, undefined, cookie)).status, 401);
    cookie = await login();
    const reopened = await (await request(`/investigations/${result.id}`, undefined, cookie)).json();
    assert.deepEqual(reopened.evidence, result.evidence);
    assert.deepEqual(reopened.aws, result.aws);
    assert.ok(reopened.savedAt);
    const list = await (await request('/investigations', undefined, cookie)).json();
    assert.deepEqual(list.items.map((item: {id: string}) => item.id), [result.id]);
    for (const scenario of ['healthy', 'empty', 'denied', 'timeout', 'version-mismatch', 'missing-traces', 'missing-changes', 'recovery']) {
      await stop();await start(scenario);cookie = await login();
      const response = await request('/investigations', body, cookie);
      assert.equal(response.status, 200);
      const sample = await response.json();
      assert.equal(sample.outcome, scenario === 'healthy' ? 'no-failures-observed' : ['empty', 'denied', 'timeout'].includes(scenario) ? 'inconclusive' : 'failures-observed');
      assert.equal(sample.usage.modelCalls, 0);
      if (['version-mismatch', 'missing-traces', 'missing-changes'].includes(scenario)) assert.equal(sample.findings.some((item: {type: string}) => item.type === 'hypothesis'), false);
      if (scenario === 'denied' || scenario === 'timeout') {
        assert.equal(sample.evidence.length, 0);
        assert.match(sample.gaps.join(' '), /source failed/);
      }
    }
  } finally {await stop();await rm(directory, {recursive: true, force: true});}
});
