import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';

test('sessions protect evidence and reject unsupported scope, malformed bodies, and foreign origins', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-auth-test-'));
  const password = randomBytes(24).toString('base64url');
  const port = 4391;
  const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {cwd: new URL('..', import.meta.url), env: {...process.env, OPS_OPERATOR_PASSWORD: password, OPS_PORT: String(port), OPS_DATA_DIR: directory, OPS_REASONING_MODE: 'guided', OPS_TELEMETRY_MODE: 'local-lab'}, stdio: ['ignore', 'pipe', 'pipe']});
  const origin = `http://127.0.0.1:${port}`;
  try {
    await Promise.race([once(server.stdout, 'data'), new Promise((_, reject) => setTimeout(() => reject(new Error('Server startup timed out')), 10000).unref())]);
    const request = (path: string, body?: unknown, cookie = '', requestOrigin = origin) => fetch(`${origin}/api/ops${path}`, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json', origin: requestOrigin, cookie}, body: body === undefined ? undefined : JSON.stringify(body)});
    assert.equal((await request('/investigations')).status, 401);
    assert.equal((await request('/login', {password}, '', 'https://example.com')).status, 403);
    assert.equal((await request('/login', null)).status, 400);
    assert.equal((await request('/login', {password: 'incorrect'})).status, 401);
    const login = await request('/login', {password});
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await request('/investigations', {question: 'checkout', service: 'rds', environment: 'aws', minutes: 15}, cookie)).status, 400);
    assert.equal((await request('/investigations', {question: 'checkout', service: 'checkout', environment: 'local-lab', minutes: 999}, cookie)).status, 400);
    assert.equal((await request('/investigations', {question: 'checkout', service: 'checkout', environment: 'local-lab', minutes: 15, url: 'http://example.com'}, cookie)).status, 400);
    const list = await request('/investigations', undefined, cookie);
    assert.equal(list.status, 200);assert.deepEqual(await list.json(), {items: []});
    assert.equal((await fetch(`${origin}/api/ops/login`, {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: 'x'.repeat(9000)})).status, 400);
    assert.equal((await request('/logout', {}, cookie)).status, 200);
    assert.equal((await request('/investigations', undefined, cookie)).status, 401);
  } finally {server.kill('SIGTERM');await once(server, 'exit');await rm(directory, {recursive: true, force: true});}
});
