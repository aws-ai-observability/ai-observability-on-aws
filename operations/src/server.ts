import {acquireStorage, bindStorage, StorageError, storageFaulted} from './storage.js';
import {Platform, routeLabel} from './platform.js';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {readFile, realpath, stat} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {AiWorkloads, AiError, AI_DATASET, AI_MODELS, AI_PROMPTS, AI_SCENARIOS, AI_PRICE_TABLE} from './ai-workloads.js';
import {Sessions} from './auth.js';
import {Store} from './store.js';
import {ASSUMED_AWS_SCOPE} from './aws-telemetry.js';
import {Responses, ResponseError, responseScenario} from './responses.js';
import {Incidents, IncidentError, simulatedAlerts} from './incidents.js';
import {investigate} from './analyze.js';
import {investigateAws, mockAwsReaders, telemetrySettings} from './aws-investigation.js';
import {modelSettings, bedrockReasoner, enrich} from './model.js';
import {API, BASE, BUILD, DATA, MAX_BODY} from './config.js';
import type {Investigation} from './types.js';

process.on('uncaughtException',()=>{console.error(JSON.stringify({error:'backend_uncaught_exception',reviewRequired:true}));process.exit(1);});
process.on('unhandledRejection',()=>{console.error(JSON.stringify({error:'backend_unhandled_rejection',reviewRequired:true}));process.exit(1);});
const port = Number(process.env.OPS_PORT ?? 4300);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('OPS_PORT must be an integer from 1024 to 65535.');
const telemetry = telemetrySettings();
const awsReaders = telemetry.environment === 'aws-mock' ? mockAwsReaders(telemetry.scenario) : undefined;
const model = modelSettings();
const reasoner = model ? bedrockReasoner(model) : undefined;
const sessions = new Sessions(process.env.OPS_OPERATOR_PASSWORD ?? '');
delete process.env.OPS_OPERATOR_PASSWORD;
const lease=await acquireStorage(DATA);
await bindStorage(DATA,telemetry.environment);
const maximumInflight=Number(process.env.OPS_MAX_INFLIGHT??16);
const minimumFreeBytes=Number(process.env.OPS_MIN_FREE_BYTES??16777216);
const drainDeadlineMs=Number(process.env.OPS_DRAIN_TIMEOUT_MS??45000);
const releaseId=process.env.OPS_RELEASE_ID??'workspace';
if(!Number.isInteger(maximumInflight)||maximumInflight<1||maximumInflight>64||!Number.isSafeInteger(minimumFreeBytes)||minimumFreeBytes<0||!Number.isInteger(drainDeadlineMs)||drainDeadlineMs<100||drainDeadlineMs>55000||!/^[a-zA-Z0-9._-]{1,80}$/.test(releaseId))throw new Error('Invalid platform limits or release ID.');
const platform=new Platform(DATA,telemetry.environment,releaseId,maximumInflight,minimumFreeBytes);

const store = new Store(DATA);
await store.initialize();
const incidents = new Incidents(resolve(DATA, 'incidents'));
await incidents.initialize();
const aiWorkloads = new AiWorkloads(resolve(DATA, 'ai-workloads'), events => incidents.ingest(events));
await aiWorkloads.initialize();
if (telemetry.environment === 'aws-mock') await aiWorkloads.flushAlerts();
const responses = new Responses(resolve(DATA, 'responses'), async id => {
  const incident = await incidents.get(id);
  if (!incident || incident.environment !== 'aws-mock' || incident.family !== 'request-failure' || !incident.investigation.id) throw new ResponseError('A supported saved request-failure investigation is required.');
  const investigation = await store.load(incident.investigation.id);
  const hypothesis = investigation?.findings.find(item => item.type === 'hypothesis' && item.title === 'Investigate the inventory endpoint configuration' && item.origin !== 'bedrock');
  const cited = investigation?.evidence.filter(item => hypothesis?.evidenceIds.includes(item.id)) ?? [];
  const trace = cited.find(item => item.kind === 'traces')?.data as {version?: string} | undefined;
  if (!investigation || investigation.environment !== 'aws-mock' || investigation.aws?.validation !== 'mock-only' || investigation.aws.scope.account !== ASSUMED_AWS_SCOPE.account || investigation.aws.scope.region !== ASSUMED_AWS_SCOPE.region || !hypothesis || !['traces','logs','configuration'].every(kind => cited.some(item => item.kind === kind)) || !trace?.version) throw new ResponseError('The saved evidence does not support the allowlisted endpoint-correction proposal.');
  return {incidentId: id, investigationId: investigation.id, active: incident.status !== 'resolved' && incident.activeSignals.length > 0,
    version: trace.version, evidenceIds: hypothesis.evidenceIds,
    fingerprint: createHash('sha256').update(JSON.stringify({incidentId: id, lastSeen: incident.lastSeen, active: incident.activeSignals, history: incident.history, status: incident.status, investigationId: investigation.id, evidence: cited})).digest('hex')};
}, responseScenario());
await responses.initialize();
async function currentReaders() {
  const current = await responses.currentSimulation();
  if (current.revision === 1) return awsReaders!;
  const scenario = current.outcome === 'inconclusive' ? 'missing-traces' : current.outcome === 'failed' ? 'failure' : 'healthy';
  return mockAwsReaders(scenario, undefined, {version: current.version, inventoryUrl: current.inventoryUrl,
    requestFailure: current.inventoryUrl === 'http://inventory:9999' || current.outcome === 'failed'});
}

const maintenance=setInterval(()=>{void store.list().catch(()=>undefined);void aiWorkloads.flushAlerts().catch(()=>undefined);},3600000);maintenance.unref();
const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const drafts = new Map<string, Investigation>();
let running = false;
let saving = false;
let investigationsStarted: number[] = [];
function reserveInvestigation(): string | undefined {
  if (running) return 'An investigation is already running.';
  investigationsStarted = investigationsStarted.filter(at => Date.now() - at < 60000);
  if (investigationsStarted.length >= 5) return 'At most five investigations may start per minute.';
  investigationsStarted.push(Date.now());running = true;
}
async function investigateIncident(id: string) {
  const incident = await incidents.get(id);
  if (!incident) throw new IncidentError('Incident not found.', 404);
  if (incident.investigation.status === 'completed' || incident.investigation.status === 'running' || incident.status === 'resolved' || incident.family !== 'request-failure' || !incident.activeSignals.length) return;
  const blocked = reserveInvestigation();
  if (blocked) {await incidents.investigation(id, {status: 'deferred', note: blocked});return;}
  try {
    if (!await incidents.investigation(id, {status: 'running'}, true)) return;
    // Alert content cannot select tools, questions, sources, or model invocation.
    const at = Date.parse(incident.firstSeen);
    const end = Math.min(Date.now(), at + 60000);
    const result = await investigateAws('Why are checkout requests failing?', 15, mockAwsReaders(telemetry.scenario, at), 8000, end);
    const saved = await store.save(result);
    await incidents.investigation(id, {status: 'completed', id: saved.id, note: 'Simulated read-only investigation. Alert grouping does not establish cause.'});
  } catch {
    await incidents.investigation(id, {status: 'failed', note: 'Evidence collection or summary persistence failed. Retry explicitly.'});
  } finally {running = false;}
}
function send(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
  res.end(JSON.stringify(data));
}
async function body(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected application/json.');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request body exceeds 8 KiB.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('Expected a JSON object.');
  return data;
}
const MIME: Record<string, string> = {'.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.zip': 'application/zip'};
async function staticFile(pathname: string, req: IncomingMessage, res: ServerResponse) {
  if (pathname === '/') {res.writeHead(302, {location: `${BASE}/investigate/`});res.end();return;}
  if (!pathname.startsWith(`${BASE}/`)) return send(res, 404, {error: 'Not found.'});
  const candidate = resolve(BUILD, `.${pathname.slice(BASE.length)}`);
  if (!candidate.startsWith(`${resolve(BUILD)}${sep}`) && candidate !== resolve(BUILD)) return send(res, 404, {error: 'Not found.'});
  try {
    let file = candidate;
    if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
    const real = await realpath(file);
    if (!real.startsWith(`${resolve(BUILD)}${sep}`)) return send(res, 404, {error: 'Not found.'});
    const info=await stat(real);
    res.writeHead(200, {'content-type': MIME[extname(real)] ?? 'application/octet-stream', 'content-length':info.size, 'x-content-type-options': 'nosniff'});
    if(req.method==='HEAD')res.end();else await pipeline(createReadStream(real),res);
  } catch {if(res.headersSent){res.destroy();return;}send(res, 404, {error: 'Page unavailable. Build the knowledge site with npm run build in docusaurus/.'});}
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const started = performance.now();
  const requestId = randomUUID();
  let path = `${API}/unknown`;
  res.setHeader('x-request-id', requestId);
  let finalized=false;let admitted=false;
  const finalize=(aborted=false)=>{if(finalized)return;finalized=true;if(admitted)platform.leave();if(path.startsWith(API))platform.record(path,req.method??'OTHER',res.statusCode,performance.now()-started,aborted);};
  res.on('close',()=>finalize(!res.writableFinished));
  res.on('finish', () => {
    finalize();
    if (path.startsWith(API)) console.log(JSON.stringify({requestId, route: routeLabel(path), method: req.method, status: res.statusCode, durationMs: Math.round(performance.now() - started)}));
  });
  try {
    path = new URL(req.url ?? '/', `http://127.0.0.1:${port}`).pathname;
    if (!hosts.has(req.headers.host ?? '')) return send(res, 403, {error: 'Host not allowed.'});
    res.setHeader('referrer-policy','same-origin');res.setHeader('x-frame-options','DENY');
    if(path==='/healthz'&&req.method==='GET')return send(res,200,{status:'alive'});
    if(path==='/readyz'&&req.method==='GET'){const ready=!platform.draining&&(await platform.readiness()).status==='ready';return send(res,ready?200:503,{status:ready?'ready':'not-ready'});}
    if (!path.startsWith(`${API}/`)) {
      if (!['GET', 'HEAD'].includes(req.method ?? '')) return send(res, 405, {error: 'Method not allowed.'});
      return await staticFile(decodeURIComponent(path), req, res);
    }
    if(platform.draining){res.setHeader('connection','close');return send(res,503,{error:'The backend is draining. Retry after restart.'});}
    if(!platform.admit())return send(res,429,{error:'The backend has reached its concurrent request limit.'});
    admitted=true;
    if (req.method !== 'GET' && !origins.has(req.headers.origin ?? '')) return send(res, 403, {error: 'Request origin not allowed.'});
    if (path === `${API}/session` && req.method === 'GET') return send(res, 200, {authenticated: sessions.authenticated(req), environment: telemetry.environment, analysisMode: model ? 'bedrock-configured' : 'guided-evidence', modelConfigured: !!model});
    if (path === `${API}/login` && req.method === 'POST') {
      const data = await body(req);
      const status = sessions.login(data.password, res);
      return send(res, status === 'ok' ? 200 : status === 'limited' ? 429 : 401, status === 'ok' ? {authenticated: true} : {error: status === 'limited' ? 'Too many sign-in attempts. Wait one minute.' : 'Password not accepted.'});
    }
    if (!sessions.authenticated(req)) return send(res, 401, {error: 'Sign in to use local operations.'});
    if (path === `${API}/logout` && req.method === 'POST') {sessions.logout(req, res);return send(res, 200, {authenticated: false});}
    if(path===`${API}/platform`&&req.method==='GET')return send(res,200,await platform.report());
    if(path===`${API}/platform/metrics`&&req.method==='GET'){res.writeHead(200,{'content-type':'text/plain; version=0.0.4; charset=utf-8','cache-control':'no-store'});res.end(platform.metrics());return;}
    if(storageFaulted()||(await platform.readiness()).status!=='ready')return send(res,503,{error:'Storage is unavailable. Inspect readiness and the operating runbook before retrying writes.'});
    if (path.startsWith(`${API}/ai-workloads`)) {
      if (telemetry.environment !== 'aws-mock') return send(res, 409, {error: 'AI workloads currently require AWS simulation mode.'});
      if (path === `${API}/ai-workloads` && req.method === 'GET') return send(res, 200, {runs: await aiWorkloads.list(), evaluations: await aiWorkloads.evaluations(), ...(await aiWorkloads.policy()),
        dataset: AI_DATASET.map(({question, ...item}) => item), models: AI_MODELS, prompts: AI_PROMPTS, scenarios: AI_SCENARIOS, prices: AI_PRICE_TABLE, simulation: true});
      if (path === `${API}/ai-workloads/runs` && req.method === 'POST') return send(res, 200, {...await aiWorkloads.simulate(await body(req)), simulation: true});
      if (path === `${API}/ai-workloads/evaluations` && req.method === 'POST') return send(res, 200, {...await aiWorkloads.compare(await body(req)), simulation: true});
      if (path === `${API}/ai-workloads/capture` && req.method === 'POST') return send(res, 200, await aiWorkloads.setPolicy(await body(req)));
      const aiMatch = new RegExp(`^${API}/ai-workloads/(runs|evaluations)/([a-f0-9-]{36})$`).exec(path);
      if (aiMatch && req.method === 'GET') return send(res, 200, {item: aiMatch[1] === 'runs' ? await aiWorkloads.get(aiMatch[2]) : await aiWorkloads.evaluation(aiMatch[2]), simulation: true});
      return send(res, 404, {error: 'AI workload endpoint not found.'});
    }
    const responseCollection = new RegExp(`^${API}/incidents/([a-f0-9-]{36})/responses$`).exec(path);
    if (path.startsWith(`${API}/responses`) || responseCollection) {
      if (telemetry.environment !== 'aws-mock') return send(res, 409, {error: 'Controlled response is available only in AWS simulation mode.'});
      if (responseCollection) {
        if (!await incidents.get(responseCollection[1])) throw new ResponseError('Incident not found.', 404);
        if (req.method === 'GET') return send(res, 200, {items: await responses.list(responseCollection[1]), workload: await responses.workload(), simulation: true});
        if (req.method === 'POST') {
          const data = await body(req);
          if (Object.keys(data).length !== 1 || data.runbook !== 'correct-inventory-endpoint') throw new ResponseError('Only the fixed endpoint-correction runbook is supported.', 400);
          return send(res, 200, {item: await responses.propose(responseCollection[1]), simulation: true});
        }
      }
      const responseMatch = new RegExp(`^${API}/responses/([a-f0-9-]{36})(/(approve|execute|rollback|report))?$`).exec(path);
      if (responseMatch) {
        const id = responseMatch[1];const operation = responseMatch[3];
        if (req.method === 'GET' && operation === 'report') return send(res, 200, await responses.report(id));
        if (req.method === 'GET' && !operation) return send(res, 200, {item: await responses.get(id), simulation: true});
        if (req.method === 'POST' && operation) {
          const data = await body(req);const actor = sessions.identity(req)!;
          if (operation === 'approve') {
            if (Object.keys(data).length !== 2 || data.approve !== true || typeof data.digest !== 'string') throw new ResponseError('Explicit approval of the displayed proposal digest is required.', 400);
            return send(res, 200, {item: await responses.approve(id, data.digest, actor), simulation: true});
          }
          if (Object.keys(data).length) throw new ResponseError('Response targets and execution parameters are server owned.', 400);
          if (operation === 'execute') return send(res, 200, {item: await responses.execute(id, actor), simulation: true});
          if (operation === 'rollback') {const parent = await responses.get(id);return send(res, 200, {item: await responses.propose(parent.incidentId, id), simulation: true});}
        }
      }
      return send(res, 404, {error: 'Response endpoint not found.'});
    }
    if (path.startsWith(`${API}/incidents`) || path === `${API}/alerts`) {
      if (telemetry.environment !== 'aws-mock') return send(res, 409, {error: 'Incident simulation requires OPS_TELEMETRY_MODE=aws-mock.'});
      if (path === `${API}/incidents` && req.method === 'GET') return send(res, 200, {items: await incidents.list(), simulation: true});
      if ((path === `${API}/alerts` || path === `${API}/incidents/simulate`) && req.method === 'POST') {
        const data = await body(req);
        const simulation = path.endsWith('/simulate');
        if (simulation ? Object.keys(data).length !== 1 || data.scenario !== 'checkout-failure' : Object.keys(data).length !== 1 || !Array.isArray(data.events)) throw new IncidentError('Use the supported simulation scenario or a normalized events batch.');
        if (!simulation && data.events.some((event: {service?: unknown}) => event?.service === 'ai-assistant')) throw new AiError('AI alerts are generated only by the instrumented simulation or matched-case evaluation.');
        const result = await incidents.ingest(simulation ? simulatedAlerts() : data.events);
        for (const id of result.created) await investigateIncident(id);
        return send(res, 200, {...result, items: await incidents.list(), simulation: true});
      }
      const incidentMatch = new RegExp(`^${API}/incidents/([a-f0-9-]{36})(/investigate)?$`).exec(path);
      if (incidentMatch) {
        if (req.method === 'GET' && !incidentMatch[2]) {
          const item = await incidents.get(incidentMatch[1]);
          return send(res, item ? 200 : 404, item ? {item, events: await incidents.events(item.id), simulation: true} : {error: 'Incident not found.'});
        }
        if (req.method === 'POST' && incidentMatch[2]) {
          const data = await body(req);if (Object.keys(data).length) throw new IncidentError('Investigation parameters are server owned.');
          await investigateIncident(incidentMatch[1]);return send(res, 200, {item: await incidents.get(incidentMatch[1])});
        }
        if (req.method === 'POST' && !incidentMatch[2]) return send(res, 200, {item: await incidents.update(incidentMatch[1], await body(req))});
      }
      return send(res, 404, {error: 'Incident endpoint not found.'});
    }
    if (path === `${API}/investigations` && req.method === 'GET') {
      const items = (await store.list()).filter(item => item.environment === telemetry.environment);
      return send(res, 200, {items: items.map(({id, question, outcome, savedAt, createdAt}) => ({id, question, outcome, savedAt, createdAt}))});
    }
    if (path === `${API}/investigations` && req.method === 'POST') {
      const data = await body(req);
      if (Object.keys(data).some(key => !['question', 'minutes', 'service', 'environment'].includes(key)) || data.service !== 'checkout' || data.environment !== telemetry.environment || ![15, 30, 60, 120].includes(data.minutes) || typeof data.question !== 'string' || data.question.trim().length < 5 || data.question.length > 500) return send(res, 400, {error: 'Use checkout in the configured environment, a 15–120 minute supported window, and a question of 5–500 characters.'});
      if (!/checkout|inventory|error|fail|latency|slow|health|deploy|request|changed/i.test(data.question)) return send(res, 400, {error: 'This workflow supports checkout errors, latency, and deployment questions.'});
      const blocked = reserveInvestigation();
      if (blocked) return send(res, blocked.startsWith('At most') ? 429 : 409, {error: blocked});
      try {
        const began = performance.now();
        let item = awsReaders ? await investigateAws(data.question.trim(), data.minutes, await currentReaders()) : await investigate(data.question.trim(), data.minutes);
        if (model && reasoner) item = await enrich(item, model, reasoner);
        item.usage.durationMs = Math.round(performance.now() - began);
        if (drafts.size >= 20) drafts.delete(drafts.keys().next().value!);
        drafts.set(item.id, item);
        return send(res, 200, item);
      } finally {running = false;}
    }
    const match = new RegExp(`^${API}/investigations/([a-f0-9-]{36})(/save)?$`).exec(path);
    if (match && req.method === 'GET' && !match[2]) {
      const item = drafts.get(match[1]) ?? await store.load(match[1]);
      return send(res, item?.environment === telemetry.environment ? 200 : 404, item?.environment === telemetry.environment ? item : {error: 'Investigation not found.'});
    }
    if (match && req.method === 'POST' && match[2]) {
      if (saving) return send(res, 409, {error: 'A summary is already being saved.'});
      const item = drafts.get(match[1]) ?? await store.load(match[1]);
      if (!item || item.environment !== telemetry.environment) return send(res, 404, {error: 'Investigation not found.'});
      saving = true;
      try {const saved = await store.save(item);drafts.set(saved.id, saved);return send(res, 200, saved);} finally {saving = false;}
    }
    send(res, 404, {error: 'Endpoint not found.'});
  } catch (error) {
    if (error instanceof StorageError) return send(res,503,{error:'Storage is unavailable. Review platform readiness and the recovery runbook.'});
    if (error instanceof AiError) return send(res, error.status, {error: error.message});
    if (error instanceof ResponseError) return send(res, error.status, {error: error.message});
    if (error instanceof IncidentError) return send(res, error.status, {error: error.message});
    const message = error instanceof Error ? error.message : 'Request failed.';
    const clientError = error instanceof SyntaxError || /Expected application\/json|8 KiB/.test(message);
    const budgetError = /at most 50 summaries|storage size limit/.test(message);
    send(res, clientError ? 400 : budgetError ? 409 : 500, {error: clientError || budgetError ? message : 'The request could not be completed. Check the local operations console.'});
    if (!clientError) console.error(JSON.stringify({requestId, error: 'operations_request_failed'}));
  }
}
const handlers=new Set<Promise<void>>();
const server=createServer((req,res)=>{const work=handle(req,res);handlers.add(work);void work.catch(()=>{if(!res.destroyed)res.destroy();}).finally(()=>handlers.delete(work));});
server.maxConnections=64;
server.requestTimeout = 50000;
server.headersTimeout = 10000;
server.listen(port, '127.0.0.1', () => console.log(`Local operations: http://127.0.0.1:${port}${BASE}/investigate/ (${model ? 'Bedrock configured; requests can incur model charges' : 'guided evidence mode; no model connected'})`));
async function shutdown(){
  if(platform.draining)return;platform.draining=true;clearInterval(maintenance);
  const timeout=setTimeout(()=>{console.error(JSON.stringify({error:'drain_deadline_exceeded',lockRetained:true}));server.closeAllConnections();process.exit(1);},drainDeadlineMs);
  server.close();server.closeIdleConnections();
  try{await Promise.allSettled([...handlers]);await Promise.all([store.drain(),incidents.drain(),responses.drain(),aiWorkloads.drain()]);await lease.release();clearTimeout(timeout);process.exit(0);}
  catch{console.error(JSON.stringify({error:'shutdown_storage_review_required',lockRetained:true}));process.exit(1);}
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{void shutdown();});
