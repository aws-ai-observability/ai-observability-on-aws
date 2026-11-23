import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {Incidents, simulatedAlerts} from '../src/incidents.js';
import {detectAlerts} from '../src/detection.js';
import {investigateAws, mockAwsReaders, type AwsScenario} from '../src/aws-investigation.js';

const [baselineFile, ...extra] = process.argv.slice(2);
if (extra.length) throw new Error('Usage: npm run evaluate -- [manual-baseline.json]');
let manualSeconds: number[] | undefined;
if (baselineFile) {
  const input = JSON.parse(await readFile(baselineFile, 'utf8'));
  if (input.source !== 'measured-manual-investigations' || !Array.isArray(input.seconds) || input.seconds.length < 1 || input.seconds.length > 100 || input.seconds.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)) throw new Error('Baseline must contain source measured-manual-investigations and positive seconds.');
  manualSeconds = input.seconds;
}
const cases: {scenario: AwsScenario; expected: string; hypothesis: boolean}[] = [
  ...Array.from({length: 10}, () => ({scenario: 'failure' as const, expected: 'failures-observed', hypothesis: true})),
  ...Array.from({length: 5}, () => ({scenario: 'healthy' as const, expected: 'no-failures-observed', hypothesis: false})),
  ...(['version-mismatch', 'missing-traces', 'missing-changes'] as const).map(scenario => ({scenario, expected: 'failures-observed', hypothesis: false})),
  {scenario: 'empty', expected: 'inconclusive', hypothesis: false}, {scenario: 'denied', expected: 'inconclusive', hypothesis: false},
];
const runs = [];
for (const item of cases) {
  const began = performance.now();
  const result = await investigateAws('Why is checkout failing?', 15, mockAwsReaders(item.scenario));
  const cited = result.findings.every(finding => finding.evidenceIds.length && finding.evidenceIds.every(id => result.evidence.some(evidence => evidence.id === id)));
  const hypothesis = result.findings.some(finding => finding.type === 'hypothesis');
  runs.push({scenario: item.scenario, outcome: result.outcome, hypothesis, cited, correct: result.outcome === item.expected && hypothesis === item.hypothesis && cited, durationMs: performance.now() - began, toolCalls: result.usage.toolCalls});
}
const directory = await mkdtemp(join(tmpdir(), 'aiops-evaluate-'));
let grouping;
try {
  const incidents = new Incidents(directory);await incidents.initialize();
  const events = simulatedAlerts();
  const first = await incidents.ingest(events);const replay = await incidents.ingest(events);
  const items = await incidents.list();
  const falseMerges = items.filter(item => item.family === 'request-failure' ? item.alertIds.length !== 2 : item.alertIds.length !== 1).length;
  const healthyAlerts = Array.from({length: 5}, (_, index) => detectAlerts({id: `healthy-${index}`, at: Date.now(), requests: 100, errors: 0, latencyP95Ms: 120, baselineLatencyMs: [100,110,115,120,130], inventoryAvailable: true, telemetryComplete: true})).flat();
  grouping = {fixtureEvents: events.length, incidents: items.length, expectedIncidents: 3, duplicateDeliveriesIgnored: replay.duplicates, falseMerges, healthySampleCount: 5, falsePositiveAlerts: healthyAlerts.length,
    correct: first.created.length === 3 && items.length === 3 && replay.created.length === 0 && replay.duplicates === 4 && falseMerges === 0 && healthyAlerts.length === 0};
} finally {await rm(directory, {recursive: true, force: true});}
const sorted = runs.map(run => run.durationMs).sort((a,b) => a-b);
const report = {mode: 'simulation-only', reasoning: 'guided rules; no model', runCount: runs.length, passed: runs.filter(run => run.correct).length,
  p95Ms: sorted[Math.ceil(sorted.length * .95) - 1], grouping, manualBaseline: manualSeconds ? {source: 'user-supplied measured manual runs', count: manualSeconds.length, meanSeconds: manualSeconds.reduce((a,b) => a+b,0)/manualSeconds.length} : {status: 'not measured'},
  liveCalls: 0, modelCalls: 0, cloudCostUsd: 0, runs,
  limitations: ['Fixture repetition is a regression check, not independent incident accuracy evidence.', 'No live quality, latency, cost, alert-delivery delay, or production baseline has been measured.', 'Simulation timings must not be used to claim a speedup against manual live investigations.']};
console.log(JSON.stringify(report, null, 2));
if (runs.some(run => !run.correct) || !grouping.correct) process.exitCode = 1;
