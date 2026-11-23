export interface AwsScope {
  account: string; region: string; service: 'checkout'; namespace: string; logGroup: string;
}
export interface Evidence {
  id: string;
  kind: 'metrics' | 'traces' | 'logs' | 'configuration' | 'health' | 'guide';
  title: string;
  source: string;
  retrievedAt: string;
  query: string;
  summary: string;
  data: unknown;
  link?: string;
  scope?: AwsScope;
}
export interface Finding {
  id: string;
  type: 'observation' | 'hypothesis';
  origin?: 'bedrock';
  title: string;
  detail: string;
  evidenceIds: string[];
}
export interface Investigation {
  id: string;
  createdAt: string;
  savedAt?: string;
  question: string;
  environment: 'local-lab' | 'aws-mock';
  aws?: {scope: AwsScope; validation: 'mock-only'};
  service: 'checkout';
  mode: 'guided-evidence' | 'bedrock';
  model?: {provider: 'bedrock'; id: string; status: 'used' | 'failed'; inputTokens?: number; outputTokens?: number};
  window: {start: string; end: string; minutes: number};
  outcome: 'failures-observed' | 'no-failures-observed' | 'inconclusive';
  headline: string;
  findings: Finding[];
  evidence: Evidence[];
  gaps: string[];
  nextSteps: string[];
  timeline: {timestamp: string; title: string; evidenceId: string}[];
  usage: {toolCalls: number; durationMs: number; modelCalls: number};
}
export interface LogRecord {
  timestamp: string;
  message: string;
  version: string;
  traceId?: string;
  spanId?: string;
  inventoryUrl?: string;
  severity: string;
}
export interface TraceRecord {
  id: string;
  start: string;
  durationMs: number;
  error: boolean;
  version: string;
  spans: {id: string; parentId?: string; name: string; service: string; error: boolean; durationMs: number}[];
}
export interface MetricSeries {labels: Record<string, string>; values: [number, string][]}
export interface Collection {
  evidence: Evidence[];
  gaps: string[];
  logs: LogRecord[];
  deployment?: LogRecord;
  traces: TraceRecord[];
  errorSeries: MetricSeries[];
  toolCalls: number;
}
