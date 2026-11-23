import {writePrivateJson, privateDirectory} from './storage.js';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, lstat, readFile, writeFile, rename} from 'node:fs/promises';
import {join} from 'node:path';
import type {Evidence} from './types.js';
import {ASSUMED_AWS_SCOPE} from './aws-telemetry.js';

export type ResponseScenario = 'recovered' | 'failure' | 'missing-evidence' | 'execution-error' | 'timeout' | 'rollback-failure';
export function responseScenario(env: NodeJS.ProcessEnv = process.env): ResponseScenario {
  const value = env.OPS_RESPONSE_SCENARIO ?? 'recovered';
  if (!['recovered', 'failure', 'missing-evidence', 'execution-error', 'timeout', 'rollback-failure'].includes(value)) throw new Error('Unsupported OPS_RESPONSE_SCENARIO.');
  return value as ResponseScenario;
}
export interface ResponseContext {incidentId: string; investigationId: string; fingerprint: string; active: boolean; version: string; evidenceIds: string[]}
interface Workload {revision: number; version: string; inventoryUrl: string}
export interface Verification {outcome: 'recovered' | 'failed' | 'inconclusive' | 'rolled-back'; detail: string; evidence: Evidence[]; checkedAt: string}
interface Action {
  id: string; incidentId: string; investigationId: string; contextFingerprint: string; sourceEvidenceIds: string[];
  environment: 'aws-mock'; scope: typeof ASSUMED_AWS_SCOPE; runbook: 'correct-inventory-endpoint' | 'restore-prior-endpoint'; parentId?: string;
  createdAt: string; expiresAt: string; digest: string; before: Workload; after: Workload;
  impact: string; prerequisites: string[]; rollbackPlan: string; status: 'proposed' | 'approved' | 'running' | 'completed' | 'failed' | 'interrupted';
  approval?: {by: 'local-operator'; at: string; sessionHash: string; digest: string};
  execution?: {id: string; startedAt: string; finishedAt?: string; output?: string; verification?: Verification};
  audit: {at: string; actor: 'system' | 'local-operator'; event: string}[];
}
export type ResponseAction = Omit<Action, 'approval'> & {approval?: Omit<NonNullable<Action['approval']>, 'sessionHash'>};
interface State {schemaVersion: 1; workload: Workload; actions: Action[]}
export class ResponseError extends Error {constructor(message: string, readonly status = 409) {super(message);}}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function proposalDigest(action: Action) {
  const {digest, status, approval, execution, audit, ...proposal} = action;
  return hash(proposal);
}
const isId = (value: string) => /^[a-f0-9-]{36}$/.test(value);
const publicAction = (action: Action): ResponseAction => {
  const result = structuredClone(action);if (result.approval) delete (result.approval as Partial<Action['approval']>)!.sessionHash;
  return result;
};
export interface RecoveryObservation {
  operationId: string; version: string; inventoryUrl: string; observedAt: string;
  requests: {id: string; success: boolean; traceId?: string; spanId?: string}[];
  trace?: {id: string; rootId: string; dependencyId: string; dependencyParentId: string; rootService: 'checkout'; dependencyService: 'inventory'; endpoint: string; error: boolean};
}
/** Verify new observations, never infer recovery from the command's success status. */
export function verifyRecovery(action: Pick<Action, 'after' | 'runbook'>, operationId: string, appliedAt: string, observation: RecoveryObservation): Verification {
  const observed = Date.parse(observation.observedAt);
  const fresh = observation.operationId === operationId && observation.version === action.after.version && observation.inventoryUrl === action.after.inventoryUrl
    && Number.isFinite(observed) && observed >= Date.parse(appliedAt) && observed <= Date.now() + 1000;
  const requests = Array.isArray(observation.requests) ? observation.requests : [];
  const enough = requests.length === 20 && new Set(requests.map(item => item.id)).size === 20 && requests.every(item => typeof item.id === 'string' && typeof item.success === 'boolean');
  const trace = observation.trace;
  const connected = !!trace && /^[a-f0-9]{32}$/.test(trace.id) && /^[a-f0-9]{16}$/.test(trace.rootId) && /^[a-f0-9]{16}$/.test(trace.dependencyId)
    && trace.rootId !== trace.dependencyId && trace.dependencyParentId === trace.rootId && trace.rootService === 'checkout' && trace.dependencyService === 'inventory'
    && trace.endpoint === action.after.inventoryUrl && requests.some(item => item.traceId === trace.id && item.spanId === trace.rootId) && typeof trace.error === 'boolean';
  const failed = requests.some(item => item.success === false) || trace?.error === true;
  const outcome = !fresh || !enough || !connected ? 'inconclusive' : action.runbook === 'restore-prior-endpoint' ? 'rolled-back' : failed ? 'failed' : 'recovered';
  const detail = outcome === 'recovered' ? 'All 20 fresh simulated requests succeeded and a connected checkout/inventory trace has no errors. This verifies this simulation sample, not live AWS recovery.'
    : outcome === 'rolled-back' ? 'The prior simulated configuration was restored and fresh traffic/traces were observed. The restored configuration can still fail; rollback does not establish healthy service.'
    : outcome === 'failed' ? 'The configuration changed, but fresh simulated requests or dependency spans still fail. Escalate or review the separately approved rollback.'
    : 'Fresh, matching request and connected-trace evidence is incomplete. Recovery cannot be established.';
  const evidence: Evidence[] = [];
  const add = (kind: Evidence['kind'], title: string, data: unknown) => evidence.push({id: randomUUID(), kind, title, source: 'Response simulator · no live AWS access', scope: ASSUMED_AWS_SCOPE,
    retrievedAt: new Date().toISOString(), query: `operation=${operationId}; version=${action.after.version}; post-execution observations only`, summary: detail, data});
  add('configuration', 'Post-execution simulated configuration', {operationId: observation.operationId, version: observation.version, inventoryUrl: observation.inventoryUrl, observedAt: observation.observedAt});
  add('metrics', 'Fresh simulated request checks', {requests: requests.length, errors: requests.filter(item => !item.success).length, observedAt: observation.observedAt, operationId: observation.operationId});
  add('logs', 'Fresh simulated request records', requests.slice(0, 20));
  if (trace) add('traces', 'Post-execution connected dependency trace', trace);
  return {outcome, detail, evidence, checkedAt: new Date().toISOString()};
}
function observe(action: Action, operationId: string, scenario: ResponseScenario): RecoveryObservation {
  const failed = action.after.inventoryUrl === 'http://inventory:9999' || scenario === 'failure';
  const rootId = randomUUID().replaceAll('-', '').slice(0, 16);
  const traceId = randomUUID().replaceAll('-', '');
  return {operationId, version: action.after.version, inventoryUrl: action.after.inventoryUrl, observedAt: new Date().toISOString(),
    requests: Array.from({length: 20}, (_, index) => ({id: randomUUID(), success: !failed, ...(index === 0 ? {traceId, spanId: rootId} : {})})),
    trace: scenario === 'missing-evidence' ? undefined : {id: traceId, rootId, rootService: 'checkout', dependencyService: 'inventory', endpoint: action.after.inventoryUrl, dependencyId: randomUUID().replaceAll('-', '').slice(0,16), dependencyParentId: rootId, error: failed}};
}
export class Responses {
  private state: State = {schemaVersion: 1, workload: {revision: 1, version: 'simulated-v1', inventoryUrl: 'http://inventory:9999'}, actions: []};
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private context: (id: string) => Promise<ResponseContext>, private scenario: ResponseScenario = 'recovered', private executionDeadlineMs = 1000) {
    if (!['recovered','failure','missing-evidence','execution-error','timeout','rollback-failure'].includes(scenario) || !Number.isInteger(executionDeadlineMs) || executionDeadlineMs < 1 || executionDeadlineMs > 1000) throw new Error('Invalid response simulator configuration.');
  }
  private async persist(state: State) {
    const content = JSON.stringify(state);if (Buffer.byteLength(content) > 1048576) throw new ResponseError('Response storage size limit reached.');
    await writePrivateJson(join(this.directory, 'state.json'), state);
  }
  async drain() {await this.tail;}
  async initialize() {
    await privateDirectory(this.directory);
    try {
      const file = join(this.directory, 'state.json');const stat = await lstat(file);
      if (!stat.isFile() || stat.size > 1048576) throw new Error('Invalid response storage.');
      const state = JSON.parse(await readFile(file, 'utf8')) as State;
      if (state.schemaVersion !== 1 || !state.workload || !Number.isInteger(state.workload.revision) || !['http://inventory:8081','http://inventory:9999'].includes(state.workload.inventoryUrl) || !Array.isArray(state.actions) || state.actions.length > 100) throw new Error('Invalid response storage.');
      this.state = state;
      for (const action of state.actions) {
        if (action.status === 'running') {action.status = 'interrupted';action.audit.push({at: new Date().toISOString(), actor: 'system', event: 'Execution interrupted by restart. No automatic replay; review simulator state.'});}
        if (action.status === 'approved') {action.status = 'proposed';delete action.approval;action.audit.push({at: new Date().toISOString(), actor: 'system', event: 'Approval revoked on restart; a new authenticated approval is required.'});}
      }
    } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    await this.mutate(() => undefined);
  }
  private mutate<T>(work: (state: State) => Promise<T> | T): Promise<T> {
    const pending = this.tail.then(async () => {
      const next = structuredClone(this.state);next.actions = next.actions.filter(action => Date.parse(action.createdAt) >= Date.now() - 30 * 86400000);
      const result = await work(next);await this.persist(next);this.state = next;return structuredClone(result);
    });this.tail = pending.catch(() => undefined);return pending;
  }
  private find(state: State, id: string) {const action = state.actions.find(item => item.id === id);if (!action || !isId(id)) throw new ResponseError('Response proposal not found.', 404);return action;}
  private async validate(action: Action, state: State) {
    if (Date.now() >= Date.parse(action.expiresAt)) throw new ResponseError('Proposal expired. Prepare a fresh proposal.');
    const validTarget = action.environment === 'aws-mock' && hash(action.scope) === hash(ASSUMED_AWS_SCOPE)
      && Number.isInteger(action.before.revision) && action.before.revision > 0 && action.after.revision === action.before.revision + 1
      && (action.runbook === 'correct-inventory-endpoint'
        ? action.before.inventoryUrl === 'http://inventory:9999' && action.after.inventoryUrl === 'http://inventory:8081' && action.after.version === `simulated-response-${action.after.revision}`
        : action.runbook === 'restore-prior-endpoint' && action.before.inventoryUrl === 'http://inventory:8081' && action.after.inventoryUrl === 'http://inventory:9999');
    if (!validTarget || proposalDigest(action) !== action.digest) throw new ResponseError('Stored proposal scope or parameters are invalid. Prepare a fresh proposal.', 403);
    const context = await this.context(action.incidentId);
    if (context.incidentId !== action.incidentId || !context.active || context.fingerprint !== action.contextFingerprint || context.investigationId !== action.investigationId) throw new ResponseError('Incident or source evidence changed. Prepare a fresh proposal.');
    if (hash(state.workload) !== hash(action.before)) throw new ResponseError('The simulated workload changed. Stale approvals cannot be executed.');
  }
  async list(incidentId: string) {await this.tail;return this.state.actions.filter(item => item.incidentId === incidentId).map(publicAction).reverse();}
  async get(id: string) {await this.tail;return publicAction(this.find(this.state, id));}
  async workload() {await this.tail;return structuredClone(this.state.workload);}
  async currentSimulation() {
    await this.tail;const last = this.state.actions.find(item => item.status === 'completed' && item.after.revision === this.state.workload.revision);
    return {...this.state.workload, outcome: last?.execution?.verification?.outcome};
  }
  async propose(incidentId: string, parentId?: string) {
    return this.mutate(async state => {
      if (!isId(incidentId)) throw new ResponseError('Unsupported incident identifier.', 400);
      const context = await this.context(incidentId);
      if (context.incidentId !== incidentId || !context.active || !context.evidenceIds.length) throw new ResponseError('An active request-failure incident with a supported saved investigation is required.');
      let parent: Action | undefined;
      if (parentId) {
        parent = this.find(state, parentId);
        if (parent.incidentId !== incidentId || parent.runbook !== 'correct-inventory-endpoint' || parent.status !== 'completed' || hash(state.workload) !== hash(parent.after)) throw new ResponseError('Rollback requires the completed correction and its unchanged resulting workload.');
      } else if (state.workload.inventoryUrl !== 'http://inventory:9999' || context.version !== state.workload.version) throw new ResponseError('The current simulated version and endpoint do not match the proposed correction.');
      const reusable = state.actions.find(item => item.incidentId === incidentId && item.parentId === parentId && ['proposed','approved'].includes(item.status) && Date.parse(item.expiresAt) > Date.now() && hash(item.before) === hash(state.workload) && item.contextFingerprint === context.fingerprint);
      if (reusable) return publicAction(reusable);
      if (state.actions.length >= 100) throw new ResponseError('The response store holds at most 100 proposals.');
      const id = randomUUID();const at = new Date().toISOString();
      const after: Workload = {revision: state.workload.revision + 1, version: parent ? parent.before.version : `simulated-response-${state.workload.revision + 1}`, inventoryUrl: parent ? parent.before.inventoryUrl : 'http://inventory:8081'};
      const action: Action = {id, incidentId, investigationId: context.investigationId, contextFingerprint: context.fingerprint, sourceEvidenceIds: context.evidenceIds,
        environment: 'aws-mock', scope: ASSUMED_AWS_SCOPE, runbook: parent ? 'restore-prior-endpoint' : 'correct-inventory-endpoint', parentId,
        createdAt: at, expiresAt: new Date(Date.now() + 600000).toISOString(), digest: '', before: {...state.workload}, after,
        impact: parent ? 'Restore the prior simulated endpoint on port 9999. This is expected to reintroduce the original request failures; it does not restore healthy service.' : 'Change only the simulated checkout inventory endpoint from port 9999 to port 8081 and advance the simulated deployment version. No AWS resource or local Docker workload is changed.',
        prerequisites: ['Authenticated operator reviews this exact proposal.', 'Incident and saved evidence remain unchanged and active.', 'Workload revision and previous endpoint match at execution.', 'Fresh request and connected-trace verification follows the change.'],
        rollbackPlan: parent ? 'If restoring the prior configuration is unsuitable, escalate; another correction needs a new proposal and approval.' : 'Prepare a separate rollback proposal to restore this exact previous configuration. Review and approve it separately; rollback can restore the known fault.',
        status: 'proposed', audit: [{at, actor: 'system', event: 'Prepared a scoped simulation proposal; no action executed.'}]};
      action.digest = proposalDigest(action);
      state.actions.push(action);return publicAction(action);
    });
  }
  async approve(id: string, digest: string, sessionHash: string) {
    return this.mutate(async state => {
      const action = this.find(state, id);await this.validate(action, state);
      if (!sessionHash || digest !== action.digest) throw new ResponseError('Approval must match this exact proposal and authenticated operator session.', 403);
      if (action.status === 'approved' && action.approval?.sessionHash === sessionHash) return publicAction(action);
      if (action.status !== 'proposed') throw new ResponseError('This proposal cannot accept another approval.');
      action.approval = {by: 'local-operator', at: new Date().toISOString(), sessionHash, digest};action.status = 'approved';
      action.audit.push({at: action.approval.at, actor: 'local-operator', event: 'Explicitly approved the displayed target, parameters, impact, and rollback plan.'});return publicAction(action);
    });
  }
  async execute(id: string, sessionHash: string) {
    // Persist the claim before running; a restart must never silently replay it.
    const claimed = await this.mutate(async state => {
      const action = this.find(state, id);
      if (!sessionHash || action.approval?.sessionHash !== sessionHash || action.approval.digest !== action.digest) throw new ResponseError('A matching approval from this authenticated session is required.', 403);
      if (['completed','failed','interrupted'].includes(action.status)) return {done: true, action};
      await this.validate(action, state);
      if (action.status !== 'approved') throw new ResponseError('Execution is already running or is not approved.');
      if (state.actions.some(item => item.status === 'running')) throw new ResponseError('A response execution is already running.');
      action.status = 'running';action.execution = {id: randomUUID(), startedAt: new Date().toISOString()};
      action.audit.push({at: action.execution.startedAt, actor: 'local-operator', event: 'Claimed approved simulation execution.'});return {done: false, action};
    });
    if (claimed.done) return publicAction(claimed.action);
    let failure: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.scenario === 'timeout' ? new Promise<never>(() => {}) : Promise.resolve().then(() => {
          if (this.scenario === 'execution-error' || (this.scenario === 'rollback-failure' && claimed.action.parentId)) throw new Error('Simulated execution failed.');
        }),
        new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new Error('Simulation deadline exceeded.')), this.executionDeadlineMs);}),
      ]);
    } catch {failure = this.scenario === 'timeout' ? 'Simulation deadline exceeded before applying the change. No automatic retry.' : 'The simulated executor rejected the change. No configuration was applied.';}
    finally {clearTimeout(timer);}
    return this.mutate(async state => {
      const action = this.find(state, id);
      if (action.status !== 'running' || !action.execution) throw new ResponseError('Execution claim is no longer valid.');
      // Recheck immediately before the atomic state/result commit.
      try {await this.validate(action, state);} catch {failure = 'Preconditions changed after approval; no configuration was applied.';}
      action.execution.finishedAt = new Date().toISOString();
      if (failure) {action.status = 'failed';action.execution.output = failure;}
      else {
        const appliedAt = new Date().toISOString();
        const observation = observe(action, action.execution.id, this.scenario);
        action.execution.verification = verifyRecovery(action, action.execution.id, appliedAt, observation);
        state.workload = {...action.after};action.status = 'completed';
        action.execution.output = 'The approved simulated endpoint and version were applied atomically. No shell, Docker, or AWS operation was performed.';
      }
      action.audit.push({at: action.execution.finishedAt, actor: 'system', event: action.status === 'failed' ? 'Execution failed; review and escalate or prepare a fresh proposal.' : `Execution completed; verification ${action.execution.verification!.outcome}.`});
      return publicAction(action);
    });
  }
  async report(id: string) {
    const action = await this.get(id);
    if (!action.execution || !['completed','failed','interrupted'].includes(action.status)) throw new ResponseError('A report is available after an execution attempt.');
    return {simulation: true, action, summary: action.execution.verification?.detail ?? action.execution.output ?? 'Execution was interrupted. Inspect state before any new proposal.',
      cause: 'The source investigation supports a configuration hypothesis; it is not proof of a sole root cause.',
      followUps: ['Validate endpoint configuration before deployment.', 'Add dependency configuration checks and telemetry coverage.', 'Review fresh evidence before closing the incident.', 'Keep live AWS validation and permission review separate.'],
      limitations: ['Simulator state only; no real service or AWS resource was modified.', 'Incident closure remains an operator decision. A failed or inconclusive verification must not be labeled recovered.']};
  }
}
