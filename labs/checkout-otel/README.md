# Checkout OpenTelemetry lab

A local reference application for the website's OpenTelemetry instrumentation lab
and checkout incident walkthrough. It produces real telemetry from controlled
requests; it does not connect to AWS or execute AI investigations.

## Start

Prerequisites: Docker Engine or Docker Desktop with the Compose plugin, free
localhost ports 18080, 16686, and 19090, and internet access for initial image and
npm downloads. Allow approximately 2 GB of available container memory.

From this directory:

```bash
docker compose up -d --build --wait --wait-timeout 180
curl -s -X POST http://localhost:18080/checkout
```

- Jaeger trace UI: http://localhost:16686
- Prometheus: http://localhost:19090
- Checkout health: http://localhost:18080/healthz

Host listeners bind to loopback. Inventory and Collector endpoints are internal
to the Compose network. No AWS credentials or cloud resources are needed.

## Fault and recovery

Only checkout is recreated; the inventory service remains healthy.

```bash
docker compose -f compose.yaml -f compose.fault.yaml up -d --no-deps --wait checkout
curl -s -X POST http://localhost:18080/checkout
```

Expect HTTP 502 and an inventory connection failure. The override sets
`INVENTORY_URL=http://inventory:9999` and `APP_VERSION=1.1-bad`.

Restore the healthy configuration:

```bash
docker compose up -d --no-deps --wait checkout
```

## Verify

With the stack running and Node.js 22+ on the host:

```bash
node scripts/verify.mjs
```

This check recreates checkout to test healthy traffic, the fault, and recovery.
It validates cross-service span parent relationships, error status, structured
log correlation, OTLP log export, and metrics. It restores the healthy checkout
configuration in a `finally` block. It leaves containers running for inspection.
It does not require a host `npm install`.

For application development, use `npm ci` and `npm run typecheck`. The TypeScript
service intentionally uses manual spans and propagation to make context visible;
it does not enable automatic HTTP instrumentation too.

## Inspect

```bash
docker compose logs --no-color checkout inventory
docker compose logs --no-color collector
```

Search Jaeger for service `checkout`, or open `/trace/<trace_id>` in its UI using
the ID returned by checkout. Logs go to JSON stdout and OTLP; Collector debug
output is the log inspection destination, not a searchable log database.

Prometheus example expressions:

```promql
sum(checkout_requests_total{service_name="checkout"})
sum(rate(checkout_errors_total{service_name="checkout"}[1m]))
  / sum(rate(checkout_requests_total{service_name="checkout"}[1m]))
```

Allow a few seconds for metric export and scraping. Counters reset when checkout
is recreated. Deployment versions label separate series; old versions can remain
in history, so keep time windows and version filters consistent.

## Local operations evidence

The checkout service also provides `GET /telemetry/logs?start=...&end=...` for the
repository's read-only operations backend. Start/end are epoch milliseconds,
with a maximum two-hour window. It returns at most 200 current-process records
and the latest configuration event, with no mutation capability. The buffer
resets on restart; it is not a persistent log store. The operations backend is
separate from this downloadable lab and is documented in `operations/README.md`
in the full repository.

## Cleanup

```bash
docker compose down --volumes --remove-orphans
```

This removes this lab's containers, network, and volumes. Jaeger uses in-memory
storage. Images/build cache remain available for future runs; remove only the
lab's images separately if you need the disk space. Do not use a global Docker
prune as a lab cleanup step.

## Tested components

The implementation was exercised locally with Docker Compose 5.8.0, Node.js
22.23.5 inside the app image, Collector Contrib 0.165.0, Jaeger 2.23.0, Prometheus
3.16.0, and the exact npm dependencies in `package-lock.json`. This is an automated
local validation record, not validation of an AWS deployment.

Application counters/histograms use custom names. Their Prometheus names include
translation and type/unit suffixes. Log, trace, and metric export uses OTLP/HTTP.
The Collector batches and memory-limits each pipeline; traces go to Jaeger,
metrics to the Prometheus exporter, and logs to bounded debug output. All traces
are sampled for this small lab; evaluate sampling, volume, retention, access,
and data handling separately for production.
