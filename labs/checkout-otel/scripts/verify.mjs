import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const checkout = 'http://127.0.0.1:18080';
const jaeger = 'http://127.0.0.1:16686';
const prometheus = 'http://127.0.0.1:19090';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function compose(args, fault = false) {
  return execFileSync('docker', ['compose', '-f', 'compose.yaml', ...(fault ? ['-f', 'compose.fault.yaml'] : []), ...args], {
    cwd, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
async function json(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(3000)});
  assert(response.ok, `${url}: HTTP ${response.status}`);
  return response.json();
}
async function eventually(label, action, timeout = 30000) {
  const until = Date.now() + timeout;
  let last;
  do {
    try { return await action(); } catch (error) { last = error; }
    await sleep(500);
  } while (Date.now() < until);
  throw new Error(`${label}: ${last?.message ?? 'timed out'}`);
}
async function ready(version) {
  return eventually(`checkout ${version} ready`, async () => {
    const health = await json(`${checkout}/healthz`);
    assert.equal(health.version, version);
  });
}
async function traffic(count, expectedStatus, interval = 0) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const response = await fetch(`${checkout}/checkout`, {method: 'POST', signal: AbortSignal.timeout(4000)});
    const body = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    assert.match(body.trace_id, /^[0-9a-f]{32}$/);
    assert.equal(response.headers.get('x-trace-id'), body.trace_id);
    ids.push(body.trace_id);
    if (interval) await sleep(interval);
  }
  return ids;
}
async function trace(id, failed = false) {
  return eventually(`exported trace ${id}`, async () => {
    const result = await json(`${jaeger}/api/traces/${id}`);
    const item = result.data?.[0];
    assert(item?.spans?.length >= (failed ? 2 : 3), 'expected spans not exported');
    const names = item.spans.map(span => span.operationName);
    assert(names.includes('POST /checkout'));
    assert(names.includes('GET inventory /stock'));
    if (!failed) {
      assert(names.includes('GET /stock'));
      const services = Object.values(item.processes).map(process => process.serviceName);
      assert(services.includes('checkout') && services.includes('inventory'));
      const ids = new Set(item.spans.map(span => span.spanID));
      for (const span of item.spans.filter(s => s.operationName !== 'POST /checkout')) {
        assert(span.references.some(ref => ref.refType === 'CHILD_OF' && ids.has(ref.spanID)), 'broken parent relationship');
      }
    } else {
      const client = item.spans.find(span => span.operationName === 'GET inventory /stock');
      assert(client.tags.some(tag => tag.key === 'error' && tag.value === true), 'missing error status');
      assert(!names.includes('GET /stock'), 'failed connection should not reach inventory');
    }
    return item;
  });
}
async function metric(query, minimum) {
  return eventually(`metric ${query}`, async () => {
    const result = await json(`${prometheus}/api/v1/query?${new URLSearchParams({query})}`);
    const value = Number(result.data?.result?.[0]?.value?.[1]);
    assert(Number.isFinite(value) && value >= minimum, `expected >= ${minimum}; got ${value}`);
    return value;
  });
}
function logEntries(service) {
  return compose(['logs', '--no-color', '--no-log-prefix', service]).split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

console.log('Validating the local lab. Checkout will be recreated for a fault and then restored.');
try {
  compose(['up', '-d', '--no-deps', '--wait', 'checkout']);
  await ready('1.0');
  const healthy = await traffic(12, 200);
  await trace(healthy[0]);
  await metric('sum(checkout_requests_total{service_name="checkout",service_version="1.0"})', 12);
  await metric('sum(checkout_request_duration_seconds_count{service_name="checkout"})', 12);
  const healthyLogs = logEntries('checkout');
  assert(healthyLogs.some(entry => entry.message === 'checkout.completed' && entry.trace_id === healthy[0]));
  const inventoryLogs = logEntries('inventory');
  assert(inventoryLogs.some(entry => entry.trace_id === healthy[0]), 'inventory log lost trace context');
  console.log('PASS healthy traffic, cross-service parent relationships, correlated JSON logs, and exported metrics');

  compose(['up', '-d', '--no-deps', '--wait', 'checkout'], true);
  await ready('1.1-bad');
  const failed = await traffic(10, 502, 500);
  await trace(failed[0], true);
  await metric('sum(checkout_errors_total{service_name="checkout",service_version="1.1-bad"})', 10);
  const ratio = await metric('sum(rate(checkout_errors_total{service_name="checkout",service_version="1.1-bad"}[1m])) / sum(rate(checkout_requests_total{service_name="checkout",service_version="1.1-bad"}[1m]))', 0.99);
  assert(ratio <= 1, 'error ratio must not exceed one');
  const failedLogs = logEntries('checkout');
  assert(failedLogs.some(entry => entry.message === 'deployment.configured' && entry.inventory_url === 'http://inventory:9999'));
  assert(failedLogs.some(entry => entry.message === 'inventory.request.failed' && entry.trace_id === failed[0]));
  await eventually('OTLP logs received by Collector', async () => {
    const output = compose(['logs', '--no-color', 'collector']);
    assert(output.includes('inventory.request.failed') && output.includes(failed[0]));
  });
  // Inventory stays healthy while checkout is misconfigured: this distinguishes causes.
  compose(['exec', '-T', 'inventory', 'node', '-e', "fetch('http://127.0.0.1:8081/stock').then(r=>process.exit(r.ok?0:1))"]);
  console.log('PASS controlled fault, error spans, deployment/configuration evidence, and OTLP logs');
} finally {
  compose(['up', '-d', '--no-deps', '--wait', 'checkout']);
  await ready('1.0');
  console.log('Checkout configuration restored.');
}
const recovered = await traffic(20, 200);
await trace(recovered[0]);
await metric('sum(checkout_requests_total{service_name="checkout",service_version="1.0"})', 20);
console.log('PASS recovery across 20 requests and a new connected trace');
console.log('Verification passed. Containers remain running; clean up with docker compose down --volumes.');
