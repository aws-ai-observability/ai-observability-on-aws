import {recordLog, readEvidence, sdk, serviceName, tracer, meter, version} from './telemetry.js';
import {createServer, type ServerResponse} from 'node:http';
import {context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode} from '@opentelemetry/api';

const port = Number(process.env.PORT ?? (serviceName === 'checkout' ? 8080 : 8081));
const inventoryUrl = process.env.INVENTORY_URL ?? 'http://inventory:8081';
const requests = meter.createCounter('checkout.requests', {description: 'Checkout requests'});
const failures = meter.createCounter('checkout.errors', {description: 'Failed checkout requests'});
const durations = meter.createHistogram('checkout.request.duration', {
  description: 'Checkout request duration', unit: 's',
  advice: {explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5]},
});

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {'content-type': 'application/json'});
  res.end(JSON.stringify(body));
}

async function callInventory() {
  return tracer.startActiveSpan('GET inventory /stock', {
    kind: SpanKind.CLIENT,
    attributes: {'server.address': 'inventory', 'http.request.method': 'GET'},
  }, async span => {
    const headers: Record<string, string> = {};
    // Teach the wire boundary explicitly; most HTTP instrumentation does this for you.
    propagation.inject(context.active(), headers);
    try {
      const result = await fetch(`${inventoryUrl}/stock`, {
        headers, signal: AbortSignal.timeout(2000),
      });
      span.setAttribute('http.response.status_code', result.status);
      if (!result.ok) throw new Error(`Inventory returned HTTP ${result.status}`);
      return await result.json();
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error('Inventory call failed');
      span.recordException(error);
      span.setStatus({code: SpanStatusCode.ERROR, message: 'Inventory unavailable'});
      recordLog('inventory.request.failed', {'error.type': error.name, inventory_url: inventoryUrl}, true);
      throw error;
    } finally {
      span.end();
    }
  });
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/telemetry/logs' && req.method === 'GET') {
    const start = Number(url.searchParams.get('start'));
    const end = Number(url.searchParams.get('end'));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end < start || end - start > 7200000) {
      return reply(res, 400, {error: 'Specify epoch-millisecond start/end within a two-hour window.'});
    }
    return reply(res, 200, readEvidence(start, end));
  }
  if (req.url === '/healthz') return reply(res, 200, {status: 'ready', service: serviceName, version});
  const expected = serviceName === 'checkout' ? '/checkout' : '/stock';
  const method = serviceName === 'checkout' ? 'POST' : 'GET';
  if (req.url !== expected || req.method !== method) return reply(res, 404, {error: 'Not found'});

  const parentContext = propagation.extract(ROOT_CONTEXT, req.headers);
  context.with(parentContext, () => tracer.startActiveSpan(`${method} ${expected}`, {
    kind: SpanKind.SERVER,
    attributes: {'http.request.method': method, 'http.route': expected},
  }, async span => {
    const started = performance.now();
    let status = 200;
    res.setHeader('x-trace-id', span.spanContext().traceId);
    try {
      if (serviceName === 'inventory') {
        await new Promise(resolve => setTimeout(resolve, 20));
        recordLog('inventory.stock.checked', {available: true});
        reply(res, status, {available: true});
      } else {
        const stock = await callInventory();
        recordLog('checkout.completed');
        reply(res, status, {status: 'confirmed', stock, trace_id: span.spanContext().traceId});
      }
    } catch {
      status = 502;
      span.setStatus({code: SpanStatusCode.ERROR, message: 'Inventory unavailable'});
      recordLog('checkout.failed', {'http.response.status_code': status}, true);
      reply(res, status, {error: 'Inventory unavailable', trace_id: span.spanContext().traceId});
    } finally {
      span.setAttribute('http.response.status_code', status);
      if (serviceName === 'checkout') {
        const attributes = {'http.route': '/checkout', 'http.response.status_code': status};
        requests.add(1, attributes);
        failures.add(status >= 500 ? 1 : 0, attributes);
        durations.record((performance.now() - started) / 1000, attributes);
      }
      span.end();
    }
  }));
});

server.listen(port, '0.0.0.0', () => recordLog('deployment.configured', {
  port,
  ...(serviceName === 'checkout' ? {inventory_url: inventoryUrl} : {}),
}));

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const timer = setTimeout(() => process.exit(1), 5000);
  timer.unref();
  server.close(async () => {
    try { await sdk.shutdown(); } finally { clearTimeout(timer); }
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
