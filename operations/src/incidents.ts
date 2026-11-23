import {writePrivateJson, privateDirectory} from './storage.js';
import {randomUUID} from 'node:crypto';
import {mkdir, readFile, writeFile, rename, lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {detectAlerts} from './detection.js';
import {ASSUMED_AWS_SCOPE} from './aws-telemetry.js';

export type Signal = 'error-ratio' | 'dependency-unavailable' | 'latency-p95' | 'telemetry-missing' | 'ai-tool-failure' | 'ai-model-throttling' | 'ai-quality-regression';
export interface AlertEvent {
  id: string; source: 'simulation'; account: string; region: string; environment: 'aws-mock';
  service: 'checkout' | 'inventory' | 'ai-assistant'; runId?: string; evaluationId?: string; signal: Signal; state: 'ALARM' | 'OK' | 'INSUFFICIENT_DATA'; occurredAt: string; value: number;
}
export interface Incident {
  id: string; environment: 'aws-mock'; account: string; region: string;
  family: 'request-failure' | 'latency' | 'telemetry' | 'ai-tools' | 'ai-model' | 'ai-quality'; title: string; firstSeen: string; lastSeen: string;
  status: 'open' | 'acknowledged' | 'resolved'; owner: string; feedback?: 'useful' | 'not-useful' | 'needs-evidence';
  priority: 'P1' | 'P2' | 'P3'; reasons: string[]; alertIds: string[]; activeSignals: string[];
  investigation: {status: 'pending' | 'running' | 'completed' | 'failed' | 'deferred' | 'interrupted' | 'not-supported'; id?: string; note?: string};
  history: {at: string; action: string}[];
}
interface State {version: 1; events: AlertEvent[]; incidents: Incident[]}
export class IncidentError extends Error {constructor(message: string, readonly status = 400) {super(message);}}
const states = ['ALARM', 'OK', 'INSUFFICIENT_DATA'];
const signals = ['error-ratio', 'dependency-unavailable', 'latency-p95', 'telemetry-missing', 'ai-tool-failure', 'ai-model-throttling', 'ai-quality-regression'];
const allowed = ['id', 'source', 'account', 'region', 'environment', 'service', 'signal', 'state', 'occurredAt', 'value'];
const family = (event: AlertEvent): Incident['family'] => event.signal === 'ai-tool-failure' ? 'ai-tools' : event.signal === 'ai-model-throttling' ? 'ai-model' : event.signal === 'ai-quality-regression' ? 'ai-quality' : event.state === 'INSUFFICIENT_DATA' || event.signal === 'telemetry-missing' ? 'telemetry' : event.signal === 'latency-p95' ? 'latency' : 'request-failure';
const key = (event: AlertEvent) => `${event.service}:${event.signal}`;
export function parseAlert(raw: unknown, now = Date.now()): AlertEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new IncidentError('Expected a normalized alert object.');
  const event = raw as AlertEvent;
  if (allowed.some(field => !Object.hasOwn(event, field)) || Object.keys(event).some(field => ![...allowed,'runId','evaluationId'].includes(field)) || typeof event.id !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(event.id)
    || event.source !== 'simulation' || event.environment !== 'aws-mock' || event.account !== ASSUMED_AWS_SCOPE.account || event.region !== ASSUMED_AWS_SCOPE.region
    || !['checkout', 'inventory', 'ai-assistant'].includes(event.service) || !signals.includes(event.signal) || !states.includes(event.state)
    || typeof event.occurredAt !== 'string' || !Number.isFinite(Date.parse(event.occurredAt)) || Date.parse(event.occurredAt) > now + 60000 || Date.parse(event.occurredAt) < now - 86400000
    || typeof event.value !== 'number' || !Number.isFinite(event.value) || event.value < 0 || event.value > (event.signal === 'latency-p95' ? 60000 : 1)) throw new IncidentError('Alert scope, identity, time, signal, or value is unsupported.');
  const ai = event.signal.startsWith('ai-');
  if ((event.service === 'ai-assistant') !== ai || (ai && (typeof event.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(event.runId)))
    || (!ai && (event.runId !== undefined || event.evaluationId !== undefined))
    || (event.evaluationId !== undefined && !/^[a-f0-9-]{36}$/.test(event.evaluationId))
    || (event.signal === 'ai-quality-regression' && !event.evaluationId)) throw new IncidentError('AI alerts require a supported service and generated run/evaluation evidence.');
  if (event.signal === 'dependency-unavailable' && event.service !== 'inventory') throw new IncidentError('Dependency alerts target inventory only.');
  return {...event, occurredAt: new Date(event.occurredAt).toISOString()};
}
function refresh(incident: Incident, all: AlertEvent[]) {
  const events = all.filter(event => incident.alertIds.includes(event.id)).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || states.indexOf(b.state) - states.indexOf(a.state));
  const latest = new Map<string, AlertEvent>();
  // Alarm wins conflicting timestamps rather than silently accepting recovery.
  for (const event of events) {
    const prior = latest.get(key(event));
    if (!prior || prior.occurredAt < event.occurredAt || (prior.occurredAt === event.occurredAt && event.state === 'ALARM')) latest.set(key(event), event);
  }
  const active = [...latest.values()].filter(event => event.state !== 'OK');
  incident.activeSignals = active.map(event => `${event.service} · ${event.signal} · ${event.state}`);
  const errorRatio = Math.max(0, ...active.filter(event => event.signal === 'error-ratio' && event.state === 'ALARM').map(event => event.value));
  incident.priority = active.length === 0 ? 'P3' : errorRatio >= 0.2 ? 'P1' : incident.family === 'request-failure' || incident.family.startsWith('ai-') || active.some(event => event.signal === 'latency-p95' && event.value >= 1000) ? 'P2' : 'P3';
  const ai = incident.family.startsWith('ai-');
  incident.reasons = [active.length ? ai ? `${active.length} active AI signal(s); inspect the linked simulated run or matched-case evaluation before attributing cause.` : `${active.length} active signal(s); checkout is the reference workload's critical user path.` : 'All observed alert signals cleared; recovery has not been independently verified.'];
  if (errorRatio > 0) incident.reasons.push(`Observed error ratio ${(errorRatio * 100).toFixed(1)}%; reference availability objective 99%. This is context, not a measured burn-rate window.`);
  if (incident.family === 'telemetry') incident.reasons.push('Missing telemetry is not evidence that the application is healthy or failing.');
  incident.reasons.push(ai ? 'AI tools, model availability, and quality alerts stay in separate incident families. All evidence is simulated.' : 'Grouping uses service dependencies, signal family, and a fixed ten-minute window; related alerts do not establish a shared cause.');
}
export class Incidents {
  private state: State = {version: 1, events: [], incidents: []};
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private async persist(state: State) {
    const content = JSON.stringify(state);
    if (Buffer.byteLength(content) > 1048576) throw new IncidentError('Incident storage size limit reached.', 409);
    await writePrivateJson(join(this.directory, 'state.json'), state);
  }
  async drain() {await this.tail;}
  async initialize() {
    await privateDirectory(this.directory);
    try {
      const file = join(this.directory, 'state.json');
      const stat = await lstat(file);
      if (!stat.isFile() || stat.size > 1048576) throw new Error('Invalid incident storage.');
      const state = JSON.parse(await readFile(file, 'utf8')) as State;
      if (state.version !== 1 || !Array.isArray(state.events) || !Array.isArray(state.incidents) || state.events.length > 1000 || state.incidents.length > 100) throw new Error('Invalid incident storage.');
      this.state = state;
      for (const incident of state.incidents) if (incident.investigation.status === 'running') incident.investigation = {status: 'interrupted', note: 'Backend restarted during investigation; retry explicitly.'};
    } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    await this.mutate(() => undefined);
  }
  private mutate<T>(action: (state: State) => T): Promise<T> {
    const pending = this.tail.then(async () => {
      const next = structuredClone(this.state);
      const cutoff = Date.now() - 30 * 86400000;
      next.incidents = next.incidents.filter(item => Date.parse(item.lastSeen) >= cutoff);
      const retained = new Set(next.incidents.flatMap(item => item.alertIds));
      next.events = next.events.filter(item => retained.has(item.id) || Date.parse(item.occurredAt) >= cutoff);
      const result = action(next);
      await this.persist(next);this.state = next;return structuredClone(result);
    });
    this.tail = pending.catch(() => undefined);return pending;
  }
  async list() {await this.tail;return structuredClone(this.state.incidents).sort((a, b) => a.priority.localeCompare(b.priority) || b.lastSeen.localeCompare(a.lastSeen));}
  async get(id: string) {return (await this.list()).find(item => item.id === id);}
  async events(id: string) {await this.tail;const item = this.state.incidents.find(item => item.id === id);return structuredClone(this.state.events.filter(event => item?.alertIds.includes(event.id)));}
  async ingest(input: unknown[]) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 20) throw new IncidentError('Send one to twenty normalized alert events.');
    const parsed = input.map(event => parseAlert(event));
    return this.mutate(state => {
      const created: string[] = [];let accepted = 0;let duplicates = 0;
      for (const event of parsed.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
        // Event identity is immutable; replay never triggers another investigation.
        if (state.events.some(item => item.id === event.id)) {duplicates++;continue;}
        if (state.events.length >= 1000) throw new IncidentError('The incident store holds at most 1000 alerts.', 409);
        state.events.push(event);accepted++;
        const related = state.incidents.find(item => item.status !== 'resolved' && (event.state === 'OK' ? state.events.some(prior => item.alertIds.includes(prior.id) && key(prior) === key(event)) : item.family === family(event))
          && Math.max(Date.parse(event.occurredAt), Date.parse(item.lastSeen)) - Math.min(Date.parse(event.occurredAt), Date.parse(item.firstSeen)) <= 600000);
        if (event.state === 'OK' && !related) continue;
        let incident = related;
        if (!incident) {
          if (state.incidents.length >= 100) throw new IncidentError('The incident store holds at most 100 incidents.', 409);
          incident = {id: randomUUID(), environment: 'aws-mock', account: event.account, region: event.region, family: family(event),
            title: family(event) === 'ai-tools' ? 'AI assistant repeated tool failures' : family(event) === 'ai-model' ? 'AI assistant model throttling' : family(event) === 'ai-quality' ? 'AI assistant quality regression' : family(event) === 'request-failure' ? 'Checkout and inventory request failures' : family(event) === 'latency' ? 'Checkout latency alert' : 'Telemetry coverage needs attention',
            firstSeen: event.occurredAt, lastSeen: event.occurredAt, status: 'open', owner: '', priority: 'P3', reasons: [], alertIds: [], activeSignals: [],
            investigation: {status: family(event) === 'request-failure' ? 'pending' : 'not-supported', note: family(event) === 'request-failure' ? undefined : 'Automatic diagnosis currently supports request failures only.'},
            history: [{at: new Date().toISOString(), action: 'Created from simulated alert evidence.'}]};
          state.incidents.push(incident);created.push(incident.id);
        }
        incident.alertIds.push(event.id);incident.firstSeen = event.occurredAt < incident.firstSeen ? event.occurredAt : incident.firstSeen;incident.lastSeen = event.occurredAt > incident.lastSeen ? event.occurredAt : incident.lastSeen;
        refresh(incident, state.events);
      }
      return {accepted, duplicates, created};
    });
  }
  async update(id: string, patch: unknown) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new IncidentError('Expected incident updates.');
    const data = patch as Record<string, unknown>;
    if (!Object.keys(data).length || Object.keys(data).some(field => !['status', 'owner', 'feedback'].includes(field))
      || (data.status !== undefined && !['open', 'acknowledged', 'resolved'].includes(String(data.status)))
      || (data.owner !== undefined && (typeof data.owner !== 'string' || !/^[a-zA-Z0-9 ._@-]{0,80}$/.test(data.owner)))
      || (data.feedback !== undefined && !['useful', 'not-useful', 'needs-evidence'].includes(String(data.feedback)))) throw new IncidentError('Unsupported status, owner, or feedback.');
    return this.mutate(state => {
      const incident = state.incidents.find(item => item.id === id);if (!incident) throw new IncidentError('Incident not found.', 404);
      Object.assign(incident, data);
      incident.history.push({at: new Date().toISOString(), action: `Operator updated ${Object.keys(data).join(', ')}${data.status === 'resolved' ? '; this does not verify recovery' : ''}.`});
      incident.history = incident.history.slice(-100);return incident;
    });
  }
  async investigation(id: string, update: Incident['investigation'], claim = false) {
    return this.mutate(state => {
      const incident = state.incidents.find(item => item.id === id);if (!incident) throw new IncidentError('Incident not found.', 404);
      if (claim && (incident.status === 'resolved' || !incident.activeSignals.length || incident.family !== 'request-failure' || ['running', 'completed'].includes(incident.investigation.status))) return false;
      incident.investigation = update;
      incident.history.push({at: new Date().toISOString(), action: `Investigation ${update.status}.`});
      incident.history = incident.history.slice(-100);return true;
    });
  }
}
export function simulatedAlerts(now = Date.now()): AlertEvent[] {
  return detectAlerts({id: 'demo', at: now - 60000, requests: 100, errors: 40, latencyP95Ms: 1500,
    baselineLatencyMs: [100, 110, 115, 120, 130], inventoryAvailable: false, telemetryComplete: false});
}
