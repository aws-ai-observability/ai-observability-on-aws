import {context, logs, metrics, SeverityNumber, trace, type Attributes} from '@opentelemetry/api';
import {NodeSDK} from '@opentelemetry/sdk-node';
import {resourceFromAttributes} from '@opentelemetry/resources';
import {PeriodicExportingMetricReader} from '@opentelemetry/sdk-metrics';
import {BatchLogRecordProcessor} from '@opentelemetry/sdk-logs';
import {OTLPTraceExporter} from '@opentelemetry/exporter-trace-otlp-http';
import {OTLPMetricExporter} from '@opentelemetry/exporter-metrics-otlp-http';
import {OTLPLogExporter} from '@opentelemetry/exporter-logs-otlp-http';

export const serviceName = process.env.SERVICE_NAME ?? 'checkout';
export const version = process.env.APP_VERSION ?? '1.0';
const endpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://localhost:4318').replace(/\/$/, '');

export const sdk = new NodeSDK({
  autoDetectResources: false,
  resource: resourceFromAttributes({
    'service.name': serviceName,
    'service.version': version,
    'deployment.environment.name': 'local-lab',
  }),
  traceExporter: new OTLPTraceExporter({url: `${endpoint}/v1/traces`}),
  metricReaders: [new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({url: `${endpoint}/v1/metrics`}),
    exportIntervalMillis: 1000,
    exportTimeoutMillis: 800,
  })],
  logRecordProcessors: [new BatchLogRecordProcessor({
    exporter: new OTLPLogExporter({url: `${endpoint}/v1/logs`}),
    scheduledDelayMillis: 500,
  })],
});
sdk.start();

export const tracer = trace.getTracer('checkout-lab', '1.0.0');
export const meter = metrics.getMeter('checkout-lab', '1.0.0');
const logger = logs.getLogger('checkout-lab', '1.0.0');
const recentLogs: Record<string, unknown>[] = [];
let deployment: Record<string, unknown> | null = null;

/** Bounded, process-local evidence for the local read-only operations backend. */
export function readEvidence(start: number, end: number) {
  return {
    logs: recentLogs.filter(entry => {
      const time = Date.parse(String(entry.timestamp));
      return time >= start && time <= end;
    }),
    deployment,
    retention: 'Last 200 records and the latest configuration event; resets on process restart.',
  };
}

/** Emit the same observation to JSON stdout and the Collector's OTLP log pipeline. */
export function recordLog(message: string, attributes: Attributes = {}, error = false) {
  const span = trace.getSpan(context.active())?.spanContext();
  const entry = {
    timestamp: new Date().toISOString(),
    'service.name': serviceName,
    'service.version': version,
    severity: error ? 'ERROR' : 'INFO',
    message,
    ...attributes,
    ...(span ? {trace_id: span.traceId, span_id: span.spanId} : {}),
  };
  console.log(JSON.stringify(entry));
  recentLogs.push(entry);
  if (recentLogs.length > 200) recentLogs.shift();
  if (message === 'deployment.configured') deployment = entry;
  logger.emit({
    body: message,
    severityText: entry.severity,
    severityNumber: error ? SeverityNumber.ERROR : SeverityNumber.INFO,
    attributes,
    context: context.active(),
  });
}
