import {spawn, execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const lab = fileURLToPath(new URL('../../labs/checkout-otel/', import.meta.url));
const directory = await mkdtemp(`${tmpdir()}/aiops-workflow-`);
const password = randomBytes(24).toString('base64url');
const origin = 'http://127.0.0.1:4392';
let server;
let cookie = '';
let savedId;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function compose(fault = false) {
  execFileSync('docker', ['compose', '-f', 'compose.yaml', ...(fault ? ['-f', 'compose.fault.yaml'] : []), 'up', '-d', '--no-deps', '--wait', 'checkout'], {cwd: lab, stdio: 'pipe', timeout: 120000});
}
async function api(path, body) {
  const response = await fetch(`${origin}/api/ops${path}`, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json', origin, cookie}, body: body === undefined ? undefined : JSON.stringify(body)});
  const data = await response.json();
  assert(response.ok, `HTTP ${response.status}: ${data.error}`);
  return {response, data};
}
async function start() {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {cwd, env: {...process.env, OPS_OPERATOR_PASSWORD: password, OPS_PORT: '4392', OPS_DATA_DIR: directory, OPS_REASONING_MODE: 'guided', OPS_TELEMETRY_MODE: 'local-lab'}, stdio: ['ignore', 'pipe', 'pipe']});
  await Promise.race([once(server.stdout, 'data'), new Promise((_, reject) => setTimeout(() => reject(new Error('Backend startup timed out')), 10000).unref())]);
  const login = await api('/login', {password});cookie = login.response.headers.get('set-cookie').split(';')[0];
}
async function stop() {if (server && server.exitCode === null) {server.kill('SIGTERM');await once(server, 'exit');}}
async function traffic(expected, count) {
  for (let i = 0; i < count; i++) {
    const response = await fetch('http://127.0.0.1:18080/checkout', {method: 'POST'});
    assert.equal(response.status, expected);await response.json();await sleep(500);
  }
  await sleep(2500);
}
const question = {question: 'Why are checkout requests failing?', minutes: 15, service: 'checkout', environment: 'local-lab'};
console.log('Verifying local operations with the running lab; checkout will be faulted and restored. No model calls are enabled.');
try {
  compose();await start();await traffic(200, 12);
  const healthy = (await api('/investigations', question)).data;
  assert.equal(healthy.usage.modelCalls, 0);assert.equal(healthy.usage.toolCalls, 6);
  assert(healthy.evidence.some(item => item.kind === 'traces'));
  console.log('PASS authenticated retrieval from the live local lab');
  compose(true);await traffic(502, 12);
  const fault = (await api('/investigations', question)).data;
  assert.equal(fault.outcome, 'failures-observed');
  assert(fault.findings.some(finding => finding.type === 'hypothesis' && finding.title.includes('endpoint')));
  assert(fault.evidence.some(item => item.kind === 'configuration' && item.data.inventoryUrl === 'http://inventory:9999'));
  for (const finding of fault.findings) assert(finding.evidenceIds.every(id => fault.evidence.some(e => e.id === id)));
  const saved = (await api(`/investigations/${fault.id}/save`, {})).data;savedId = saved.id;
  assert(saved.savedAt);assert.equal((await api('/investigations')).data.items.length, 1);
  await stop();cookie = '';await start();
  const restored = (await api(`/investigations/${savedId}`)).data;
  assert.deepEqual(restored.evidence, saved.evidence);
  console.log('PASS failure evidence, grounded rule hypothesis, save, restart, and snapshot persistence');
  compose();await traffic(200, 12);
  const recovered = (await api('/investigations', question)).data;
  assert(!recovered.findings.some(finding => finding.type === 'hypothesis' && finding.title.includes('endpoint')));
  assert((await api(`/investigations/${savedId}`)).data.evidence.some(item => item.kind === 'configuration' && item.data.inventoryUrl === 'http://inventory:9999'));
  console.log('PASS recovery does not rewrite saved evidence or blame the current healthy configuration for old failures');
} finally {
  compose();await stop();await rm(directory, {recursive: true, force: true});
}
console.log('Local workflow verified. Healthy lab containers remain running for inspection.');
