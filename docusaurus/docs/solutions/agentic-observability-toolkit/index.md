---
title: Agent Telemetry Toolkit for Strands, Bedrock and AgentCore
sidebar_label: Agent Telemetry Toolkit
---

import RelatedEvents from '@site/src/components/RelatedEvents';
import PackageDownloads from '@site/src/components/PackageDownloads';

# Agent Telemetry Toolkit for Strands, Bedrock and AgentCore

## Overview

[`agentic-observability-aws`](https://github.com/aws-ai-observability/dev-tools) is an open-source,
OpenTelemetry-native toolkit for agents built with the Strands Agents SDK, Amazon Bedrock and Amazon
Bedrock AgentCore. It works on the telemetry those frameworks already emit and makes it ready for
Amazon CloudWatch, CloudWatch Omni and any OTLP backend. It ships as a Python SDK and CLI on
[PyPI](https://pypi.org/project/agentic-observability-aws/) and a TypeScript SDK on
[npm](https://www.npmjs.com/package/agentic-observability-aws), both driven by the same versioned
mapping files.

<PackageDownloads pypi="agentic-observability-aws" npm="agentic-observability-aws" npmSince="2026-11-30" />

It does five things on every span, before it leaves the process or the Collector:

- **Reconcile** Strands and botocore spans to OpenTelemetry semantic-conventions-genai v0.1.0:
  renames pre-v0.1.0 attributes, replaces `strands-agents` as the provider with the real model
  provider, and stops agent spans double-counting their model calls' token usage.
- **Enrich** graph root spans with `session.id`, so CloudWatch Omni groups every turn of a session.
  The Python SDK also adds Bedrock Guardrail and Knowledge Base attributes, error classes, a failure
  category per failing trace, and Bedrock cost estimates from the AWS Price List.
- **Redact** prompts, completions, tool arguments and secrets in attributes, span events and stack
  traces, failing closed.
- **Validate** across spans: root `session.id`, parent integrity, CloudWatch OTLP endpoint limits and
  content exposure.
- **Export and route**: straight to the CloudWatch OTLP traces endpoint (SigV4 or an X-Ray API key),
  or through a generated Collector config that fans out to CloudWatch, Langfuse, Datadog, Grafana
  Tempo and Jaeger, with content removed before every exporter.

The toolkit attaches to the tracer provider you already have (ADOT in AgentCore Runtime, Strands
telemetry, the OpenTelemetry JS SDK) and never installs a second one. For the CloudWatch side of
GenAI monitoring (model invocation logging, dashboards), see
[GenAI Workload Observability](../genai-observability/).

## Prerequisites

- Python 3.10 or later, or Node.js 20 or later for the TypeScript SDK
- Step 1 needs nothing else: it runs on traces captured from Strands 1.68.0 and botocore 0.66b2
- Exporting to CloudWatch:
  - [CloudWatch Transaction Search](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Enable-TransactionSearch.html)
    enabled; the OTLP traces endpoint requires it
  - Credentials allowed `xray:PutTraceSegments` (SigV4), or an
    [X-Ray API key](https://docs.aws.amazon.com/xray/latest/devguide/xray-opentelemetry-bearer-token.html)
- Collector routing: Docker, and the endpoint and key of each backend you route to

## Architecture

```
 Strands agent / Bedrock calls / AgentCore Runtime / Node.js service
        │  spans (OpenTelemetry SDK, ADOT, Strands telemetry)
        ▼
 ┌─────────────────────────────── in-process ───────────────────────────────┐
 │ configure() wraps the existing exporters:                                │
 │   reconcile → enrich (session.id, guardrails, errors, cost) → redact     │
 └───────────────┬───────────────────────────────────────┬──────────────────┘
                 │ cloudwatch_span_exporter()            │ OTLP
                 │ (SigV4 or X-Ray API key)              ▼
                 │                     ┌──────── OpenTelemetry Collector ────────┐
                 │                     │ transform/genai → filter/content_events │
                 │                     │ → transform/redact → batch → fan-out    │
                 │                     └──┬──────────┬──────────┬──────────┬─────┘
                 ▼                        ▼          ▼          ▼          ▼
   CloudWatch (X-Ray traces, Logs)    CloudWatch  Langfuse   Datadog   Tempo / Jaeger
   → Transaction Search, Application Signals, CloudWatch Omni sessions
```

Use the in-process path when each service exports on its own; use the Collector when you want one
place to reconcile, redact and route for many services or several backends.

## Deploy

1. **Try it on captured traces (no AWS account).**

   ```bash
   pip install agentic-observability-aws
   git clone https://github.com/aws-ai-observability/dev-tools.git && cd dev-tools
   F=tests/fixtures/strands/1.68.0/default/multi_agent_graph.json

   agentic-observability-aws telemetry validate $F --profile omni --now 2026-11-28T10:00:00Z
   agentic-observability-aws telemetry normalize $F -o normalized.json --report changes.json
   agentic-observability-aws telemetry validate normalized.json --profile omni --now 2026-11-28T10:00:00Z --mode strict
   agentic-observability-aws telemetry inspect normalized.json
   ```

   The first `validate` reports the issues Strands output carries (`SESSION-ROOT-MISSING`,
   `GENAI-USAGE-DOUBLE-COUNT`, `GENAI-PROVIDER-IS-FRAMEWORK`, `CONTENT-EVENT-PRESENT`). After
   `normalize`, the strict validation passes.

2. **Add it to a Python agent.** Call `configure()` once, after your telemetry setup (ADOT
   auto-instrumentation in AgentCore Runtime, or `StrandsTelemetry().setup_otlp_exporter()`):

   ```python
   import agentic_observability_aws as aoa

   result = aoa.configure()  # default policy removes content before export
   print(result.wrapped, result.not_wrapped)
   ```

   With botocore instrumentation installed (`pip install 'agentic-observability-aws[bedrock]'`), it
   also adds guardrail and knowledge-base attributes to `ApplyGuardrail`, `Retrieve`,
   `RetrieveAndGenerate` and `Converse` spans.

3. **Export straight to CloudWatch (no Collector).**

   ```bash
   pip install 'agentic-observability-aws[cloudwatch]'
   export AWS_REGION=us-east-1
   ```

   ```python
   import agentic_observability_aws as aoa
   from agentic_observability_aws.integrations.cloudwatch import cloudwatch_span_exporter

   aoa.configure(exporter=cloudwatch_span_exporter())               # SigV4
   # aoa.configure(exporter=cloudwatch_span_exporter(api_key=key))  # X-Ray API key
   ```

4. **Add it to a Node.js service.**

   ```bash
   npm install agentic-observability-aws @opentelemetry/api @opentelemetry/sdk-trace-base
   ```

   ```ts
   import { configure } from "agentic-observability-aws";

   configure(); // after NodeSDK.start(): reconcile, enrich and redact on the export path
   ```

   Or build the provider with `reconcilingSpanProcessor(exporter)`.

5. **Route through a Collector to one or more backends.**

   ```bash
   agentic-observability-aws collector config -b cloudwatch -b langfuse -b tempo --write collector.yaml

   docker run --rm -p 4317:4317 -p 4318:4318 \
     -e AWS_REGION -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_SESSION_TOKEN \
     -e AGENTIC_OBSERVABILITY_AWS_LOG_GROUP=/agents/otlp \
     -e LANGFUSE_AUTH -e TEMPO_OTLP_ENDPOINT=tempo:4317 \
     -v "$PWD/collector.yaml:/etc/otelcol/config.yaml:ro" \
     otel/opentelemetry-collector-contrib:0.166.0 --config=/etc/otelcol/config.yaml
   ```

   Backends: `cloudwatch`, `langfuse`, `datadog`, `tempo`, `jaeger`. The header of each generated
   file lists the environment variables it reads. Ready-made configs and a local Tempo + Jaeger demo
   are in the repository's
   [`collector/config`](https://github.com/aws-ai-observability/dev-tools/tree/main/collector/config)
   and
   [`examples/collector-routing`](https://github.com/aws-ai-observability/dev-tools/tree/main/examples/collector-routing).

## Validate

- **Without AWS:** send a captured trace through the Collector and check it arrived reconciled and
  redacted:

  ```bash
  agentic-observability-aws telemetry send --retime --endpoint http://localhost:4318 \
    tests/fixtures/strands/1.68.0/default/multi_agent_graph.json
  ```

  The command prints `HTTP 200` per file. In Jaeger (`http://localhost:16686`) the spans carry
  `gen_ai.provider.name` instead of `gen_ai.system`, and have no `gen_ai.*.message` events.
- **In CloudWatch:** open **CloudWatch → Application Signals → Transaction Search**, filter on
  `attributes.session.id`, and check that the root span of each turn carries the session. Sessions
  then appear in CloudWatch Omni.
- **In your application:** print `result.wrapped` from `configure()`; it must list your exporter.
  `agentic-observability-aws doctor omni` checks the exporter endpoint, protocol, credentials and
  Transaction Search status, read-only.
- **On exported files:** `agentic-observability-aws telemetry validate traces.json --profile omni
  --mode strict` exits 0 when the telemetry meets the CloudWatch OTLP limits and the Omni session
  rule.

## Troubleshoot

| Symptom | Likely Cause | Fix |
|---|---|---|
| `result.wrapped` is empty and `not_wrapped` lists processors | The provider uses a custom span processor | Wrap that exporter in `ReconcilingSpanExporter` yourself |
| `ConfigurationError: no OpenTelemetry SDK TracerProvider is installed` | `configure()` ran before the telemetry setup | Call it after ADOT or Strands set up the provider, or pass `exporter=` |
| HTTP 403 from `xray.<region>.amazonaws.com/v1/traces` | Transaction Search is not enabled, or the credentials lack `xray:PutTraceSegments` | Enable Transaction Search; check the identity with `doctor omni` |
| Spans sent with `telemetry send` do not show up in the backend | The fixture timestamps are outside the backend's search window | Add `--retime` |
| `GENAI-PROVIDER-UNKNOWN` warning | The model ID is not a Bedrock model, inference profile or ARN | Set `gen_ai.provider.name` in your model client, or add a derivation to the mapping file |
| Prompts and completions missing in Langfuse | Generated configs remove content before export (privacy default) | Run a separate Collector generated with `--keep-content` for that route |

## Related Solutions

- [GenAI Workload Observability](../genai-observability/): Bedrock model invocation logging, agent
  traces and FinOps/DevOps dashboards in CloudWatch
- [Introducing Amazon CloudWatch Omni](../cw-omni-guide/): sessions, topology and investigations
  built on the telemetry this toolkit sends
- [Choosing a telemetry collection path](../telemetry-collection-paths/): SDK-only export or an
  OpenTelemetry Collector

## Related Events

<RelatedEvents topics={["genai", "ai-ml"]} />
