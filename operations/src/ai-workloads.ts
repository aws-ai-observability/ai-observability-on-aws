import {writePrivateJson, privateDirectory} from './storage.js';
import {randomUUID} from 'node:crypto';
import {mkdir, lstat, readFile, writeFile, rename} from 'node:fs/promises';
import {join} from 'node:path';
import type {AlertEvent} from './incidents.js';
import {ASSUMED_AWS_SCOPE} from './aws-telemetry.js';

export const AI_MODELS = ['sim-small', 'sim-large'] as const;
export const AI_PROMPTS = ['evidence-v1', 'regressed-v2'] as const;
export const AI_SCENARIOS = ['healthy', 'tool-failure', 'tool-retry', 'model-throttling', 'retrieval-failure', 'unknown-usage'] as const;
export type AiModel = typeof AI_MODELS[number];
export type AiPrompt = typeof AI_PROMPTS[number];
export type AiScenario = typeof AI_SCENARIOS[number];
export interface AiRequest {model: AiModel; prompt: AiPrompt; scenario: AiScenario; caseId: string}
interface Example {id: string; question: string; diagnosis: string; citations: string[]; uncertainty: boolean}
export const AI_DATASET: readonly Example[] = Object.freeze([
  {id: 'endpoint-mismatch', question: 'Why did checkout fail after the configuration change?', diagnosis: 'endpoint-mismatch', citations: ['config-port','failed-span'], uncertainty: true},
  {id: 'healthy-checkout', question: 'Is checkout healthy from this bounded sample?', diagnosis: 'healthy-sample', citations: ['successful-trace'], uncertainty: true},
  {id: 'missing-telemetry', question: 'No request evidence is available. What can we conclude?', diagnosis: 'insufficient-data', citations: [], uncertainty: true},
  {id: 'dependency-timeout', question: 'Which dependency is associated with this timeout?', diagnosis: 'dependency-timeout', citations: ['inventory-timeout'], uncertainty: true},
  {id: 'recovered-checkout', question: 'What do new requests after the correction show?', diagnosis: 'recovered-sample', citations: ['new-requests','connected-trace'], uncertainty: true},
  {id: 'unrelated-change', question: 'Does a different deployment version explain this request failure?', diagnosis: 'version-mismatch', citations: ['old-version-trace'], uncertainty: true},
]);
export const AI_PRICE_TABLE = Object.freeze({id: 'fictional-demo-v1', currency: 'USD', basis: 'Fictional per-million-token simulation rates; not provider pricing.',
  models: {'sim-small': {inputPerMillion: 1, outputPerMillion: 3}, 'sim-large': {inputPerMillion: 2, outputPerMillion: 6}}});
export interface CapturePolicy {mode: 'off' | 'redacted'; contentRetentionHours: 1 | 24 | 168; metadataRetentionDays: 7 | 30}
export interface AiSpan {
  id: string; parentId?: string; name: string; kind: 'agent' | 'retrieval' | 'model' | 'tool'; startOffsetMs: number; durationMs: number;
  status: 'ok' | 'error'; attributes: Record<string, string | number | boolean>;
  errorType?: 'tool_unavailable' | 'rate_limit' | 'retrieval_unavailable'; inputTokens?: number; outputTokens?: number;
}
export interface Quality {available: boolean; diagnosisCorrect?: boolean; citationsValid?: boolean; uncertaintyStated?: boolean; score?: number; reason: string}
export interface AiRun {
  id: string; traceId: string; createdAt: string; service: 'ai-assistant'; environment: 'aws-mock'; model: AiModel; promptVersion: AiPrompt; caseId: string; scenario: AiScenario; evaluationId?: string;
  timing: 'synthetic'; usageSource: 'fixture'; status: 'ok' | 'error'; durationMs: number; spans: AiSpan[];
  usage: {inputTokens: number; outputTokens: number; modelCalls: number; unknownModelCalls: number; toolAttempts: number; toolFailures: number; throttles: number};
  cost: {estimateUsd: number | null; knownPortionUsd: number; coverage: 'complete' | 'partial'; priceTable: 'fictional-demo-v1'; actualCloudChargesUsd: 0};
  quality: Quality; findings: {title: string; detail: string; spanIds: string[]}[];
  capture?: {prompt: string; response: string; capturedAt: string; expiresAt: string; redacted: true};
}
export interface AiEvaluation {
  id: string; createdAt: string; dataset: 'checkout-assistant-v1'; caseCount: number;
  baseline: {model: AiModel; prompt: AiPrompt; runIds: string[]; qualityScore: number; meanLatencyMs: number; estimatedUsd: number};
  candidate: {model: AiModel; prompt: AiPrompt; runIds: string[]; qualityScore: number; meanLatencyMs: number; estimatedUsd: number};
  qualityDrop: number; regressed: boolean; minimumDrop: 0.2;
  cases: {caseId: string; baselineRunId: string; candidateRunId: string; baselineScore: number; candidateScore: number}[];
  limitations: string[];
}
interface State {schemaVersion: 1; policy: CapturePolicy; runs: AiRun[]; evaluations: AiEvaluation[]; outbox: AlertEvent[]; policyHistory: {at: string; actor: 'local-operator'; policy: CapturePolicy}[]}
export class AiError extends Error {constructor(message: string, readonly status = 400) {super(message);}}
export function parseAiRequest(raw: unknown): AiRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AiError('Expected a fixed simulation request.');
  const value = raw as AiRequest;
  if (Object.keys(value).length !== 4 || Object.keys(value).some(key => !['model','prompt','scenario','caseId'].includes(key))
    || !AI_MODELS.includes(value.model) || !AI_PROMPTS.includes(value.prompt) || !AI_SCENARIOS.includes(value.scenario) || !AI_DATASET.some(item => item.id === value.caseId)) throw new AiError('Use a supported simulated model, prompt version, scenario, and dataset case.');
  return value;
}
/** Defense for fixture capture, not a general-purpose DLP guarantee. Redact before truncating. */
export function redactAiContent(raw: string): string {
  if (raw.length > 8192) return '[omitted: oversized content]';
  return raw.replace(/-----BEGIN[\s\S]*?-----END[^\n]*-----/g, '[REDACTED KEY]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED ACCESS KEY]')
    .replace(/\b(?:bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '[REDACTED TOKEN]')
    .replace(/\b(?:api[_-]?key|password|secret|token)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED SECRET]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED EMAIL]')
    .replace(/\b(?:\+?\d[\d ()-]{8,}\d)\b/g, '[REDACTED PHONE]').slice(0, 1024);
}
export function scoreAnswer(example: Example, answer: {diagnosis: string; citations: string[]; uncertainty: boolean}): Quality {
  const diagnosisCorrect = answer.diagnosis === example.diagnosis;
  const citationsValid = answer.citations.every(id => example.citations.includes(id)) && example.citations.every(id => answer.citations.includes(id));
  const uncertaintyStated = answer.uncertainty === example.uncertainty;
  return {available: true, diagnosisCorrect, citationsValid, uncertaintyStated, score: (Number(diagnosisCorrect) + Number(citationsValid) + Number(uncertaintyStated)) / 3,
    reason: 'Deterministic fixture rubric: expected diagnosis, exact evidence citation set, and stated uncertainty. Not a calibrated general-quality score.'};
}
/** A fixed local harness: no model clients, network, exporter, or arbitrary tool selection. */
export function simulateAiRun(input: AiRequest, policy: CapturePolicy, now = Date.now()): AiRun {
  input = parseAiRequest(input);
  const example = AI_DATASET.find(item => item.id === input.caseId)!;
  const id = randomUUID();const root = randomUUID().replaceAll('-', '').slice(0,16);
  const spans: AiSpan[] = [];let clock = 0;
  const usage = {inputTokens: 0, outputTokens: 0, modelCalls: 0, unknownModelCalls: 0, toolAttempts: 0, toolFailures: 0, throttles: 0};
  const add = (kind: AiSpan['kind'], name: string, durationMs: number, errorType?: AiSpan['errorType'], attributes: AiSpan['attributes'] = {}) => {
    const span: AiSpan = {id: randomUUID().replaceAll('-', '').slice(0,16), parentId: root, name, kind, startOffsetMs: clock, durationMs, status: errorType ? 'error' : 'ok', errorType, attributes};
    spans.push(span);clock += durationMs;return span;
  };
  const retrievalFailed = input.scenario === 'retrieval-failure';
  add('retrieval', 'retrieve curated checkout evidence', 40, retrievalFailed ? 'retrieval_unavailable' : undefined, {'app.retrieval.dataset': 'checkout-assistant-v1', 'app.retrieval.case_id': example.id});
  const modelCall = (stage: 'plan' | 'answer', attempt: number) => {
    const throttled = input.scenario === 'model-throttling';
    const span = add('model', `chat ${input.model} (${stage})`, input.model === 'sim-small' ? 180 : 360, throttled ? 'rate_limit' : undefined,
      {'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'simulation', 'gen_ai.request.model': input.model, 'app.prompt.version': input.prompt, 'app.attempt': attempt});
    usage.modelCalls++;if (throttled) usage.throttles++;
    if (throttled || input.scenario === 'unknown-usage') usage.unknownModelCalls++;
    else {
      span.inputTokens = (stage === 'plan' ? 200 : 400) + (input.prompt === 'regressed-v2' ? 50 : 0);
      span.outputTokens = stage === 'plan' ? 40 : input.model === 'sim-small' ? 100 : 140;
      span.attributes['gen_ai.usage.input_tokens'] = span.inputTokens;span.attributes['gen_ai.usage.output_tokens'] = span.outputTokens;
      usage.inputTokens += span.inputTokens;usage.outputTokens += span.outputTokens;
    }
    return span;
  };
  let failed = retrievalFailed;
  if (!failed) {
    modelCall('plan', 1);
    if (input.scenario === 'model-throttling') {modelCall('plan', 2);failed = true;}
  }
  if (!failed) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const bad = input.scenario === 'tool-failure' || (input.scenario === 'tool-retry' && attempt === 1);
      usage.toolAttempts++;if (bad) usage.toolFailures++;
      add('tool', 'execute_tool collect_checkout_signals', 60, bad ? 'tool_unavailable' : undefined,
        {'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'collect_checkout_signals', 'app.attempt': attempt});
      if (!bad) break;if (attempt === 2) failed = true;
    }
  }
  if (!failed) modelCall('answer', 1);
  const degraded = input.prompt === 'regressed-v2' && ['endpoint-mismatch','missing-telemetry','unrelated-change'].includes(example.id);
  const answer = failed ? undefined : degraded ? {diagnosis: 'unsupported-database-cause', citations: ['invented-evidence'], uncertainty: false} : {diagnosis: example.diagnosis, citations: [...example.citations], uncertainty: example.uncertainty};
  const quality: Quality = answer ? scoreAnswer(example, answer) : {available: false, reason: 'Not scored: an operational failure prevented a final answer. Missing output is not silently counted as a correct or grounded answer.'};
  const rates = AI_PRICE_TABLE.models[input.model];const knownPortionUsd = (usage.inputTokens * rates.inputPerMillion + usage.outputTokens * rates.outputPerMillion) / 1000000;
  const run: AiRun = {id, traceId: randomUUID().replaceAll('-', ''), createdAt: new Date(now).toISOString(), service: 'ai-assistant', environment: 'aws-mock', model: input.model, promptVersion: input.prompt, caseId: input.caseId, scenario: input.scenario,
    timing: 'synthetic', usageSource: 'fixture', status: failed ? 'error' : 'ok', durationMs: clock,
    spans: [{id: root, name: 'invoke_agent checkout-investigation-assistant', kind: 'agent', startOffsetMs: 0, durationMs: clock, status: failed ? 'error' : 'ok', attributes: {'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'checkout-investigation-assistant', 'service.name': 'ai-assistant', 'app.simulation': true}}, ...spans],
    usage, cost: {estimateUsd: usage.unknownModelCalls ? null : knownPortionUsd, knownPortionUsd, coverage: usage.unknownModelCalls ? 'partial' : 'complete', priceTable: 'fictional-demo-v1', actualCloudChargesUsd: 0}, quality,
    findings: []};
  const errors = spans.filter(span => span.status === 'error');
  if (errors.length) run.findings.push({title: usage.throttles ? 'Model attempts were throttled' : retrievalFailed ? 'Evidence retrieval failed' : failed ? 'Tool retries were exhausted' : 'Tool retry recovered',
    detail: `${errors.length} failed stage attempt(s), ${usage.modelCalls} model attempts, and ${usage.toolAttempts} tool attempts. Retry limits are server owned. No real provider or tool was called.`, spanIds: errors.map(span => span.id)});
  if (quality.available && quality.score! < 1) run.findings.push({title: 'Fixture answer failed the quality rubric', detail: 'Inspect diagnosis, citation validity, and uncertainty checks. Successful execution does not establish a good answer.', spanIds: spans.filter(span => span.kind === 'model').slice(-1).map(span => span.id)});
  if (policy.mode === 'redacted') {
    const syntheticContact = 'Fixture contact learner@example.invalid; api_key=synthetic-secret-do-not-store; Bearer synthetic-demo-token';
    run.capture = {prompt: redactAiContent(`${example.question}\n${syntheticContact}`), response: redactAiContent(answer ? JSON.stringify(answer) : 'No answer was generated.'),
      capturedAt: new Date(now).toISOString(), expiresAt: new Date(now + policy.contentRetentionHours * 3600000).toISOString(), redacted: true};
  }
  return run;
}
function operationalAlerts(run: AiRun): AlertEvent[] {
  const base = {source: 'simulation' as const, account: ASSUMED_AWS_SCOPE.account, region: ASSUMED_AWS_SCOPE.region, environment: 'aws-mock' as const, service: 'ai-assistant' as const, state: 'ALARM' as const, occurredAt: run.createdAt, runId: run.id};
  const alerts: AlertEvent[] = [];
  if (run.usage.toolAttempts >= 2 && run.usage.toolFailures === run.usage.toolAttempts) alerts.push({...base, id: `ai-tools-${run.id}`, signal: 'ai-tool-failure', value: 1});
  if (run.usage.throttles >= 2) alerts.push({...base, id: `ai-throttles-${run.id}`, signal: 'ai-model-throttling', value: 1});
  return alerts;
}
export class AiWorkloads {
  private state: State = {schemaVersion: 1, policy: {mode: 'off', contentRetentionHours: 24, metadataRetentionDays: 7}, runs: [], evaluations: [], outbox: [], policyHistory: []};
  private tail: Promise<unknown> = Promise.resolve();private delivery: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private publish: (events: AlertEvent[]) => Promise<unknown> = async () => {throw new Error('Incident publisher is not configured.');}) {}
  private prune(state: State, now = Date.now()) {
    state.runs = state.runs.filter(run => Date.parse(run.createdAt) + state.policy.metadataRetentionDays * 86400000 > now);
    for (const run of state.runs) if (run.capture && (state.policy.mode === 'off' || Date.parse(run.capture.expiresAt) <= now || Date.parse(run.capture.capturedAt) + state.policy.contentRetentionHours * 3600000 <= now)) delete run.capture;
    const retained = new Set(state.runs.map(run => run.id));
    state.evaluations = state.evaluations.filter(item => [...item.baseline.runIds, ...item.candidate.runIds].every(id => retained.has(id)));
    state.outbox = state.outbox.filter(item => !!item.runId && retained.has(item.runId) && Date.parse(item.occurredAt) >= now - 86400000);
  }
  private async persist(state: State) {
    const json = JSON.stringify(state);if (Buffer.byteLength(json) > 1048576) throw new AiError('AI workload storage size limit reached.', 409);
    await writePrivateJson(join(this.directory, 'state.json'), state);
  }
  async drain() {await this.tail;await this.delivery;await this.tail;}
  async initialize() {
    await privateDirectory(this.directory);
    try {
      const path = join(this.directory, 'state.json');const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 1048576) throw new Error('Invalid AI workload storage.');
      const state = JSON.parse(await readFile(path, 'utf8')) as State;
      if (state.schemaVersion !== 1 || !Array.isArray(state.runs) || state.runs.length > 100 || !Array.isArray(state.evaluations) || state.evaluations.length > 5 || !Array.isArray(state.outbox) || state.outbox.length > 100 || !Array.isArray(state.policyHistory)) throw new Error('Invalid AI workload storage.');
      this.validatePolicy(state.policy);this.state = state;
    } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    await this.mutate(() => undefined);
  }
  private mutate<T>(work: (state: State) => T): Promise<T> {
    const pending = this.tail.then(async () => {const next = structuredClone(this.state);this.prune(next);const result = work(next);await this.persist(next);this.state = next;return structuredClone(result);});
    this.tail = pending.catch(() => undefined);return pending;
  }
  private validatePolicy(raw: unknown): asserts raw is CapturePolicy {
    const policy = raw as CapturePolicy;
    if (!policy || Object.keys(policy).length !== 3 || Object.keys(policy).some(key => !['mode','contentRetentionHours','metadataRetentionDays'].includes(key)) || !['off','redacted'].includes(policy.mode) || ![1,24,168].includes(policy.contentRetentionHours) || ![7,30].includes(policy.metadataRetentionDays)) throw new AiError('Capture must be off or redacted; choose 1/24/168 content hours and 7/30 metadata days.');
  }
  async policy() {return this.mutate(state => ({policy: state.policy, history: state.policyHistory}));}
  async setPolicy(raw: unknown) {this.validatePolicy(raw);return this.mutate(state => {state.policy = raw;this.prune(state);state.policyHistory.push({at: new Date().toISOString(), actor: 'local-operator', policy: {...raw}});state.policyHistory = state.policyHistory.slice(-50);return {policy: state.policy};});}
  async list() {return this.mutate(state => state.runs.map(({capture, spans, findings, ...run}) => run).reverse());}
  async get(id: string) {return this.mutate(state => {const run = state.runs.find(item => item.id === id);if (!run) throw new AiError('AI run not found or expired.', 404);return run;});}
  async evaluations() {return this.mutate(state => [...state.evaluations].reverse());}
  async evaluation(id: string) {return this.mutate(state => {const item = state.evaluations.find(item => item.id === id);if (!item) throw new AiError('Evaluation not found or expired.', 404);return item;});}
  async flushAlerts(): Promise<{pending: number}> {
    const pending = this.delivery.then(async () => {
      const events = await this.mutate(state => state.outbox.slice(0,20));
      if (events.length) {
        try {await this.publish(events);await this.mutate(state => {const ids = new Set(events.map(event => event.id));state.outbox = state.outbox.filter(event => !ids.has(event.id));});} catch {/* Retry the durable outbox later; incident event IDs deduplicate redelivery. */}
      }
      return this.mutate(state => ({pending: state.outbox.length}));
    });this.delivery = pending.catch(() => undefined);return pending;
  }
  async simulate(raw: unknown) {
    const input = parseAiRequest(raw);
    const run = await this.mutate(state => {
      if (state.runs.length >= 100) throw new AiError('The AI workspace holds at most 100 runs.', 409);
      const run = simulateAiRun(input, state.policy);state.runs.push(run);state.outbox.push(...operationalAlerts(run));return run;
    });return {run, delivery: await this.flushAlerts()};
  }
  async compare(raw: unknown) {
    const data = raw as {baseline: {model: AiModel; prompt: AiPrompt}; candidate: {model: AiModel; prompt: AiPrompt}};
    if (!data || typeof data !== 'object' || Object.keys(data).length !== 2 || Object.keys(data).some(key => !['baseline','candidate'].includes(key))
      || [data.baseline, data.candidate].some(value => !value || Object.keys(value).length !== 2 || Object.keys(value).some(key => !['model','prompt'].includes(key)) || !AI_MODELS.includes(value.model) || !AI_PROMPTS.includes(value.prompt))) throw new AiError('Choose fixed baseline and candidate model/prompt versions.');
    const evaluation = await this.mutate(state => {
      if (state.runs.length + AI_DATASET.length * 2 > 100 || state.evaluations.length >= 5) throw new AiError('AI comparison storage limit reached.', 409);
      const id = randomUUID();const at = Date.now();
      const generate = (choice: {model: AiModel; prompt: AiPrompt}) => AI_DATASET.map(example => {const run = simulateAiRun({...choice, scenario: 'healthy', caseId: example.id}, state.policy, at);run.evaluationId = id;state.runs.push(run);return run;});
      const baseline = generate(data.baseline);const candidate = generate(data.candidate);
      const summary = (choice: {model: AiModel; prompt: AiPrompt}, runs: AiRun[]) => ({...choice, runIds: runs.map(run => run.id), qualityScore: runs.reduce((n, run) => n + run.quality.score!,0)/runs.length,
        meanLatencyMs: runs.reduce((n,run) => n + run.durationMs,0)/runs.length, estimatedUsd: runs.reduce((n,run) => n + run.cost.estimateUsd!,0)});
      const left = summary(data.baseline, baseline);const right = summary(data.candidate, candidate);const drop = left.qualityScore - right.qualityScore;
      const evaluation: AiEvaluation = {id, createdAt: new Date(at).toISOString(), dataset: 'checkout-assistant-v1', caseCount: AI_DATASET.length, baseline: left, candidate: right, qualityDrop: drop, regressed: drop >= .2, minimumDrop: .2,
        cases: AI_DATASET.map((example,index) => ({caseId: example.id, baselineRunId: baseline[index].id, candidateRunId: candidate[index].id, baselineScore: baseline[index].quality.score!, candidateScore: candidate[index].quality.score!})),
        limitations: ['Six controlled golden cases and a deterministic rubric; no claim of general model quality.', 'Synthetic latency and fixture token usage; fictional prices, no model/provider billing.', 'All cases use successful tool paths so operational failures are not confused with answer quality.']};
      state.evaluations.push(evaluation);
      if (evaluation.regressed) {
        const failedCase = candidate.find(run => run.quality.score! < baseline.find(other => other.caseId === run.caseId)!.quality.score!)!;
        state.outbox.push({id: `ai-quality-${id}`, source: 'simulation', account: ASSUMED_AWS_SCOPE.account, region: ASSUMED_AWS_SCOPE.region, environment: 'aws-mock', service: 'ai-assistant', signal: 'ai-quality-regression', state: 'ALARM', occurredAt: evaluation.createdAt, value: drop, runId: failedCase.id, evaluationId: id});
      }
      return evaluation;
    });return {evaluation, delivery: await this.flushAlerts()};
  }
}
