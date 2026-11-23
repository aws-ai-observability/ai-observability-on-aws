import type {AlertEvent} from './incidents.js';
import {ASSUMED_AWS_SCOPE} from './aws-telemetry.js';
export interface SignalSample {id: string; at: number; requests: number; errors: number; latencyP95Ms: number; baselineLatencyMs: number[]; inventoryAvailable: boolean; telemetryComplete: boolean}
const median = (values: number[]) => {const sorted = [...values].sort((a, b) => a - b);const n = sorted.length;return n % 2 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;};
/** Demo policy: at least 20 requests, 5% errors; latency > max(1s, median + 4 MAD). */
export function detectAlerts(sample: SignalSample): AlertEvent[] {
  if (!Number.isFinite(sample.at) || !Number.isInteger(sample.requests) || sample.requests < 0 || !Number.isInteger(sample.errors) || sample.errors < 0 || sample.errors > sample.requests
    || !Number.isFinite(sample.latencyP95Ms) || sample.latencyP95Ms < 0 || sample.latencyP95Ms > 60000 || sample.baselineLatencyMs.length < 5 || sample.baselineLatencyMs.length > 120
    || sample.baselineLatencyMs.some(value => !Number.isFinite(value) || value < 0 || value > 60000) || typeof sample.inventoryAvailable !== 'boolean' || typeof sample.telemetryComplete !== 'boolean') throw new Error('Invalid bounded detector sample.');
  const baseline = median(sample.baselineLatencyMs);
  const deviation = median(sample.baselineLatencyMs.map(value => Math.abs(value - baseline)));
  const result: AlertEvent[] = [];
  const add = (service: AlertEvent['service'], signal: AlertEvent['signal'], value: number, state: AlertEvent['state'] = 'ALARM') => result.push({
    id: `${sample.id}-${signal}`, source: 'simulation', account: ASSUMED_AWS_SCOPE.account, region: ASSUMED_AWS_SCOPE.region, environment: 'aws-mock', service, signal, value, state, occurredAt: new Date(sample.at).toISOString(),
  });
  if (sample.requests >= 20 && sample.errors / sample.requests > 0.05) add('checkout', 'error-ratio', sample.errors / sample.requests);
  if (!sample.inventoryAvailable) add('inventory', 'dependency-unavailable', 1);
  if (sample.latencyP95Ms > Math.max(1000, baseline + 4 * deviation)) add('checkout', 'latency-p95', sample.latencyP95Ms);
  if (!sample.telemetryComplete || sample.requests < 20) add('checkout', 'telemetry-missing', 1, 'INSUFFICIENT_DATA');
  return result;
}
