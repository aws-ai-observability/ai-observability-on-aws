# Local operations workspace

A password-protected, read-only investigation backend and the `/investigate/`
React screen in the shared Docusaurus website. The backend serves the built site
and its API on one local origin. This completed release supports local
single-operator use. Live AWS telemetry and production OIDC/account isolation
are future enhancements.

The AWS connector is implemented in `src/aws-telemetry.ts`.
It builds bounded CloudWatch metric/log requests using injected transports.
Set `OPS_TELEMETRY_MODE=aws-mock` to use it through the authenticated API and UI
with in-memory responses. The default remains `local-lab`. Its assumed scope is
`ACCOUNT_ID_PENDING` / `us-east-1`, namespace `AIOps/Checkout`, and log group
`/aiops/development/checkout`. No AWS profile is selected or used. Run
`npm run verify:aws:mock` to print in-memory evidence without credentials or
network requests. X-Ray and structured change-log adapters are implemented in
`src/aws-cross-signals.ts` with injected responses. Live validation remains pending.
The website lesson is `docusaurus/docs-learn/aws-evidence.mdx`.

## Run

Prerequisites: Node.js 22+, npm, Python 3 for site packaging, and Docker Compose
for the reference workload. From the repository root, build the site:

```bash
cd docusaurus
npm ci
npm run build
```

Start the reference workload from a separate terminal at the repository root:

```bash
cd labs/checkout-otel
docker compose up -d --build --wait --wait-timeout 180
```

Start this backend from another terminal at the repository root:

```bash
cd operations
npm ci
read -rsp "Local operator password (12–256 characters): " OPS_OPERATOR_PASSWORD
printf '\n'
export OPS_OPERATOR_PASSWORD
npm start
```

The password commands use Bash. Open
http://127.0.0.1:4300/observability-best-practices/investigate/ and sign in with
the password you chose. The regular documentation server does not implement
operations APIs; its Investigate page shows connection/setup instructions.

All browser and source connections in this release are local. No Docker socket
or command-execution tool is exposed through the operations API or model. Fault injection remains a separate
manual lab operation, documented in the website's incident walkthrough.

## What runs

- Six fixed retrieval tools: checkout readiness, error-ratio metrics, request-rate
  metrics, bounded Jaeger v3 traces, checkout logs/configuration, and curated guidance.
- Explicit observations and qualified rule-based hypotheses; missing sources are
  visible, not interpreted as healthy data.
- Optional Bedrock reasoning, disabled unless explicitly configured.
- Evidence snapshots with queries, source, retrieval timestamps, service, and window.
- Up to 50 saved records in `.data/`, with atomic writes and private file permissions.
  Records expire after 30 days; cleanup runs on startup, hourly, and during reads.
- Sessions expire after one hour and are invalidated when the backend restarts.
- Most recent 20 unsaved results remain in process memory only.

The log evidence endpoint in the lab retains 200 current-process records plus
the latest configuration event. It is not a durable log store. A restart removes
older request logs while other backends can still retain historical traces.

## AWS simulation through the workspace

After building the site and setting `OPS_OPERATOR_PASSWORD` as above, run:

```bash
OPS_TELEMETRY_MODE=aws-mock OPS_REASONING_MODE=guided npm start
```

Docker is not required for this mode. The Investigate page discovers the configured
source through the session endpoint and labels simulated results. The backend owns
account, Region, namespace, log group, service, and supported time windows; requests
cannot override them. This is request-scope enforcement for fixtures, not verified
AWS account authorization. No SDK client or credential provider is created.

`OPS_AWS_MOCK_SCENARIO` selects `failure` (default), `healthy`, `empty`, `denied`,
`timeout`, `version-mismatch`, `missing-traces`, `missing-changes`, or `recovery`
at startup. The simulation requires guided reasoning and rejects Bedrock
mode. It reports counts as counts, with evidence references and missing-data notes.
Saved snapshots retain scope and simulation labels across restarts. Listing,
opening, and saving records is restricted to the configured environment.

Simulation collects four sources: CloudWatch request/error counts, request logs,
X-Ray traces, and structured deployment/configuration events from the separate
`/aiops/development/changes` log group. These change records are an application/CI
contract, not a CloudTrail or EventBridge integration. A publisher must create
those events before live use.

The connector permits two pages each for metrics, request logs, and change logs;
one trace-summary page selects at most five trace IDs and one batch request.
All share eight SDK-shaped calls, an eight-second deadline, and a 1 MiB response
limit. Changes retain up to 50 records; traces retain at most 20 selected spans,
within depth four, per request. Trace documents are capped at 64 KiB and ten
segment documents per trace. Pagination, unprocessed trace IDs, unsupported
fields, and missing sources remain visible as gaps.

A configuration hypothesis requires a failed inventory dependency span, matching
checkout failure log trace/span identity, the same deployment version, a log time
within one second of the request interval, and the latest prior configuration for
that version. Conflicting simultaneous configurations prevent attribution. Only
the reference inventory endpoints on ports 8081 and 9999 are retained. These
checks support a hypothesis; they do not confirm cause or recovery. Traces, logs,
and changes appear together in the saved timeline with evidence references.

X-Ray API retrieval assumes X-Ray indexing. Transaction Search requires another
validated retrieval path; do not interpret an unavailable X-Ray response as health.
See [BatchGetTraces](https://docs.aws.amazon.com/xray/latest/api/API_BatchGetTraces.html).

Only `local-lab` and `aws-mock` are supported. Live telemetry requires verified
account identity, resource permissions, and separate validation.

## Optional model reasoning

Default mode is `OPS_REASONING_MODE=guided`, requiring no AWS credentials or
model invocation. To enable the adapter, set:

- `OPS_REASONING_MODE=bedrock`
- `OPS_BEDROCK_MODEL_ID`: an account-accessible, Converse-compatible foundation
  model or inference profile ID/ARN; prompt-management ARNs are not supported.
- `OPS_BEDROCK_REGION`: defaults to `us-east-1`.
- AWS credentials through the SDK's standard credential chain, kept on the backend.

Validate regional support, model access, scoped invocation permissions, and
pricing before enabling this mode. Each investigation then attempts at most one
Converse request, with 1,024 output tokens, at most 24,000 input characters,
a 20-second deadline, and no automatic retries. Evidence is sanitized and
excerpted before being sent. No request evidence means the model is skipped.
These controls are not a hard dollar spending cap.

The model cannot choose sources or execute tools. At most three returned
hypotheses can be accepted after schema and evidence-ID validation. They remain
unverified interpretations. A model failure or invalid output preserves the
rule-based findings with a visible fallback note. Request attempts and available
token usage are recorded; no cost estimate is invented.

Optional `OPS_BEDROCK_GUARDRAIL_ID` and a pinned numeric
`OPS_BEDROCK_GUARDRAIL_VERSION` must be set together. Guardrail tracing is disabled.
The adapter has automated mock coverage but has not been invoked against a live
AWS account during this implementation. Enabling it can incur model charges.

## API and boundaries

Every evidence/summary endpoint requires a session. Browser mutations require an
allowed same-origin header. Session cookies are HttpOnly and SameSite=Strict;
this HTTP loopback setup is not suitable as a public deployment.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/ops/session` | Returns session state and model configuration status, without telemetry |
| `POST /api/ops/login` | Password sign-in, throttled to five failed attempts/minute |
| `POST /api/ops/logout` | Invalidates the session |
| `POST /api/ops/investigations` | Collects bounded evidence for `checkout` in the configured environment |
| `GET /api/ops/investigations` | Lists saved summaries |
| `GET /api/ops/investigations/:id` | Opens an available draft or saved snapshot |
| `POST /api/ops/investigations/:id/save` | Persists a server-held result; caller-supplied findings are not accepted |

Question requests contain `question` (5–500 characters), `service: "checkout"`,
`environment: "local-lab"` (or `"aws-mock"` in simulation), and `minutes` (15, 30, 60, or 120). Unknown scope or
extra parameters are rejected. Callers cannot submit source URLs or arbitrary queries.

Collection has an eight-call hard limit (six local tools; up to eight AWS simulation calls), eight-second
per-source deadlines, a 20-second overall deadline (the AWS connector uses a shared eight-second deadline), and a 1 MiB source response
limit. Only one investigation runs at a time, with five starts/minute maximum.
Questions have an 8 KiB HTTP body limit. Saved snapshot size is capped at 1 MiB.

`OPS_PORT` defaults to 4300; the server always binds to `127.0.0.1`. `OPS_DATA_DIR`
can choose a local storage directory; the default `.data/` is ignored by Git.
Source service addresses are fixed in `src/config.ts` to the lab's loopback ports.

## Verify

```bash
npm run typecheck
npm test
```

Tests cover session boundaries, unsupported scope, model-output validation,
provider failure, evidence correlation, empty data, persistence, and the stable
Jaeger v3 response format. They do not invoke AWS.

With the lab running:

```bash
npm run verify:local
```

This check starts an isolated backend on port 4392 with a temporary password and
storage directory, introduces and restores the local lab fault, validates saved
snapshots across a backend restart, and cleans up its backend/storage. It forces
guided mode even if your environment enables Bedrock. It leaves the healthy lab
running; the verification does not perform cloud calls.

Stop the normal backend with Ctrl+C. Clean up lab resources from its directory
with `docker compose down --volumes --remove-orphans`. Saved investigation files
remain independent of the lab's Docker volumes.

## Proactive incident simulation

Open `/observability-best-practices/incidents/` with this backend in `aws-mock`
mode and select **Load alert scenario**. Four synthetic alerts become three
incidents: checkout/inventory request failure, latency, and telemetry coverage.
The request-failure incident automatically saves an evidence investigation aligned
to the alert time. Replays are deduplicated by immutable event ID. No model call,
external notification, or remediation is performed.

Authenticated, same-origin endpoints:

| Endpoint | Behavior |
| --- | --- |
| `POST /api/ops/alerts` | Ingest `{events: [...]}` containing 1–20 normalized simulated alerts |
| `POST /api/ops/incidents/simulate` | Load `{scenario: "checkout-failure"}` |
| `GET /api/ops/incidents` | List prioritized incidents |
| `GET /api/ops/incidents/:id` | Open details and normalized alert evidence |
| `POST /api/ops/incidents/:id` | Update status, owner, or feedback |
| `POST /api/ops/incidents/:id/investigate` | Explicitly retry supported deferred/failed/interrupted investigation; body `{}` |

Ingestion fixes account `ACCOUNT_ID_PENDING`, Region `us-east-1`, environment
`aws-mock`, source `simulation`, supported services/signals, and timestamps within
24 hours (up to one minute of future skew). Unknown fields are rejected. Accepted
IDs are immutable; newer observations require new IDs. All operations are disabled
for `local-lab`. Events and incidents are capped at 1,000 and 100, respectively,
and stored atomically in the private `.data/incidents/` directory, retained for
30 days at startup and mutation. An interrupted run requires explicit retry.

Grouping uses the known checkout/inventory dependency, signal family, and an
anchored ten-minute interval; successive alerts cannot extend it indefinitely.
Latency and missing-data signals remain separate. A newer OK clears only its
signal; clearing all signals reduces priority without claiming recovery or
closing the incident. Resolution is an operator decision, not a recovery check.

`src/detection.ts` uses a 20-request minimum, errors above 5%, and latency above
max(1 second, median + 4 median absolute deviations) from 5–120 baseline values.
These are demo policies, not calibrated production thresholds. Reference SLO
context is 99%; no multi-window burn rate is fabricated. All automatically
triggered runs share manual investigation concurrency and start-rate limits.

Run `npm run evaluate` for the offline regression report. For deployment and
read-only permission preparation, see [deployment/README.md](deployment/README.md).
The opt-in CLI probe never reads profiles and verifies account/role identity before
telemetry. Live integration and evaluation remain open.

## Controlled response simulation

The incident page's **Controlled response** panel proposes only
`correct-inventory-endpoint` (9999 → 8081) and a separate
`restore-prior-endpoint` rollback. It changes private persisted simulator state,
not AWS, the Docker lab, or a real endpoint. Model tools remain read-only.
New manual AWS-simulation investigations use that current state; saved incident
investigations remain historical snapshots.

A proposal requires an active request-failure incident and a supported saved
rule-based configuration hypothesis with log, trace, and configuration citations.
The proposal displays scope, current/proposed endpoints, versions and revision,
impact, prerequisites, expiry, and rollback plan. Its SHA-256 digest covers all
immutable proposal fields. Targets and parameters cannot be supplied by callers.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/ops/incidents/:id/responses` | List proposals and current simulator configuration |
| `POST /api/ops/incidents/:id/responses` | Prepare `{runbook: "correct-inventory-endpoint"}` |
| `GET /api/ops/responses/:id` | Inspect a proposal and audit/result |
| `POST /api/ops/responses/:id/approve` | Explicitly approve `{approve: true, digest: "displayed digest"}` |
| `POST /api/ops/responses/:id/execute` | Execute the approved simulation, body `{}` |
| `POST /api/ops/responses/:id/rollback` | Prepare a rollback requiring a separate approval, body `{}` |
| `GET /api/ops/responses/:id/report` | Export proposal, approval, result, evidence, and follow-ups |

Every endpoint requires a session; mutations require the allowed origin. The
entire API is disabled outside `aws-mock`. Proposals expire after ten minutes.
Approval and execution must use the same authenticated session; the backend
records `local-operator`, time, and exact parameters. This shared-password release
cannot attribute approvals to separate human identities. Session hashes are never
returned. Context, digest, allowlist, expiry, and workload revision are checked
before approval and immediately before applying the state/result commit.

Only one response may run at once. Execution claims are persisted before work;
simulator configuration and results commit atomically. Duplicate completed/failed
attempts return the original result, never retry. Restart revokes pending approvals
and marks running attempts interrupted without replay. Current configuration and
reports survive restart. Storage uses private permissions, atomic rename, a one-MiB
cap, at most 100 proposals, and 30-day retention at startup/mutation.

Recovery verification requires exactly 20 distinct successful fresh requests and
a connected error-free checkout/inventory trace that matches one of those request
records, execution identity, deployment version, endpoint, and post-change time.
Missing/stale/mismatched evidence is inconclusive. Failed requests are never called
recovered. Rollback restores the known prior configuration and may restore the
fault; its outcome is `rolled-back`, not recovered. Incident closure stays manual.

`OPS_RESPONSE_SCENARIO` is server owned: `recovered` (default), `failure`,
`missing-evidence`, `execution-error`, `timeout`, or `rollback-failure`. The timeout
exercise expires after one second without applying the change. Use a separate
`OPS_DATA_DIR` for independent exercises. Restart does not reset simulator state.
No shell, Docker socket, live AWS SDK executor, or arbitrary tool is exposed.
Production execution, identity, tamper-proof audit, and recovery probes remain open.

## AI workload observability simulation

Open `/observability-best-practices/ai-workloads/` (AIOps → AI workload workspace)
with this backend in `aws-mock` / guided mode. The fixed checkout-assistant harness
records connected agent/retrieval/model/tool stages, bounded retries, errors,
throttles, fixture token usage, and synthetic timings. No real model, external
network tool, exporter, or response executor is called by this harness.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/ops/ai-workloads` | Metadata run list, saved comparisons, capture policy/history, dataset, and fictional price table |
| `POST /api/ops/ai-workloads/runs` | Simulate exactly `{model, prompt, scenario, caseId}` from fixed menus |
| `GET /api/ops/ai-workloads/runs/:id` | Open connected stages, quality checks, findings, and unexpired optional capture |
| `POST /api/ops/ai-workloads/evaluations` | Compare `{baseline: {model, prompt}, candidate: {model, prompt}}` on six matched cases |
| `GET /api/ops/ai-workloads/evaluations/:id` | Open case scores and trace references |
| `POST /api/ops/ai-workloads/capture` | Set `{mode, contentRetentionHours, metadataRetentionDays}` |

Every endpoint requires an operator session; mutations require the allowed
same-origin header. The entire API is disabled outside `aws-mock`. Inputs cannot
select live providers, custom prompts, arbitrary tools, judges, datasets, capture
payloads, or model-call parameters. Fixed models are `sim-small` and `sim-large`;
prompts are `evidence-v1` and intentionally degraded `regressed-v2`. Scenarios are
`healthy`, `tool-failure`, `tool-retry`, `model-throttling`, `retrieval-failure`,
and `unknown-usage`. Model and tool attempts are capped at two each per run.

The local record uses selected OpenTelemetry-inspired GenAI attribute names,
parent span IDs, and synthetic offsets/durations; it is not an OTLP export or
pinned semantic-convention conformance claim. Provider instrumentation/exporter
integration remains open. Fixture model usage is tracked per call and aggregated;
throttled/missing usage leaves the total estimate null. The known cost portion
is retained separately. `fictional-demo-v1` uses invented input/output USD rates
per million tokens: 1/3 for small, 2/6 for large. Actual cloud charges are zero.
These are not AWS prices or performance measurements.

The deterministic `checkout-assistant-v1` dataset has six golden cases and three
checks: expected diagnosis, exact evidence citation set, and stated uncertainty.
Operational failures have unavailable quality, not a silently passing score.
Comparisons use healthy tool paths for all matched cases and raise a quality
incident for a mean score drop >= 0.20. This is a controlled regression exercise,
not general production accuracy. Run `npm run evaluate:ai` for 30 fixture checks
and separate AI tool/model/quality incident validation.

Capture defaults off. Only `off` and `redacted` are allowed. Redaction occurs
before persistence/truncation; oversized text is omitted. Known fixture email,
credential, bearer-token, phone, and key patterns are filtered, but this is not a
general DLP guarantee. No raw prompt/response, headers, or tool arguments are
stored in span attributes. The metadata run list excludes captured content.
Content can live for 1/24/168 hours, metadata for 7/30 days. Disabling capture
removes captured text from the current store; reducing retention prunes records.
Already downloaded copies are outside that store. All signed-in local operators
share access; production per-user authorization remains future work.

State lives in private `.data/ai-workloads/` with atomic rename, a one-MiB budget,
100-run limit, and five-comparison limit. Startup, successful reads/mutations, and
hourly maintenance prune expired records. Comparisons disappear if any linked run
expires. AI incidents use the separate incident store and can outlive run metadata.
A durable outbox retries on new run/comparison, restart, and hourly maintenance;
consumer event IDs deduplicate delivery after an accepted-but-unacknowledged send.
Undelivered alert references expire after 24 hours or when their run expires.

Generated AI alerts contain run/evaluation references and stay in separate
`ai-tools`, `ai-model`, and `ai-quality` incident families. Direct caller ingestion
of AI alerts is rejected; only this harness publishes them. Current incidents
identify repeated failure/throttling, not a measured statistical spike. Inspection
links open the corresponding trace or comparison; checkout investigation/runbook
automation is not applied to AI incident families. The existing optional live
Bedrock reasoner remains separate and is not instrumented by this simulation.

## Platform hardening and offline recovery

Open `/observability-best-practices/platform/` (AIOps → Platform health) for
process-local readiness, memory, limits, and request success/control-latency
observations. Engineering targets are 99.5% eligible request success and control
p95 <= 500 ms over 15 minutes; at least 100 samples are required. Counters reset
on restart, and samples cap at 10,000. 4xx, health/auth/platform polling are excluded;
latency also excludes long investigation/response workflows. These are not
verified production SLOs. Authenticated `/api/ops/platform/metrics` emits bounded
route/method/status-class labels without user text, resource IDs, or URLs.

Public loopback `/healthz` returns only liveness; `/readyz` returns only readiness.
State schemas/environment, private durable write access, and a 16-MiB default
free-space floor are checked with a two-second cache. Application requests fail
503 on bad readiness, while authentication/platform inspection remain available.
A failed durable commit is sticky until process restart and recovery review.
Static site files stream with backpressure instead of being buffered in memory.

Each data directory now has `ops-manifest.json` binding its environment and storage
version, plus a single-writer `.ops.lock`. Use separate directories for `local-lab`
and `aws-mock`. Legacy state is adopted only when all records match; mixed legacy
records require an explicit offline migration, never automatic relabeling. This
is local POSIX storage, not a distributed database or lock. Directories/files use
private permissions; commits fsync the file and directory around atomic rename.
Summary reads/saves are serialized to protect count and idempotency limits.

`OPS_MAX_INFLIGHT` defaults to 16 (1–64); excess API demand gets 429.
`OPS_MIN_FREE_BYTES` defaults to 16 MiB. `OPS_DRAIN_TIMEOUT_MS` defaults to 45,000
(100–55,000). SIGTERM/SIGINT stop admissions, drain handlers/queues, and release the
lock. Forced/failed shutdown retains the lock for explicit review. A dead same-host
owner can be cleared only by `npm run storage -- recover-lock DATA_DIR ENVIRONMENT`.
Live, foreign, changed, or uncertain ownership is refused. A failed startup can
also leave a review-required lock; inspect its owner before recovery.

Offline maintenance is a CLI only. Stop the backend before using `storage`:

```bash
# Set OPS_BACKUP_PASSPHRASE privately to a separate >=16-character passphrase.
npm run storage -- backup /private/data/aws-mock aws-mock /private/backups/state.enc
npm run storage -- restore /private/data/new-directory aws-mock /private/backups/state.enc
npm run storage -- prune /private/data/aws-mock aws-mock
npm run storage -- delete-ai-content /private/data/aws-mock aws-mock
```

Backups use AES-256-GCM/scrypt, private permissions, supported-file allowlists,
checksums, and environment/storage-version validation. Keep them outside data
and public-site directories and keep the passphrase separately. Captured AI text
and session hashes are omitted; capture restores off, unexecuted approvals are
revoked, and running responses are marked interrupted. Restore authenticates and
validates before writing, requires a new empty destination, never overwrites live
state, and leaves an incomplete marker on a partial failure. Start against the
new directory only after successful restore. Existing downloaded reports/backups
are outside current-store deletion. No cloud backup or key-management integration
has been implemented.

`npm run verify:resilience` exercises temporary isolated backends: request bursts,
protected metrics/origin boundaries, second-writer rejection, encrypted restore,
crash recovery, malformed storage, environment mismatch, and graceful shutdown
during an eight-second simulated telemetry timeout. It never invokes AWS or a model.
The normal tests also exercise mock provider outages and query/model/tool limits;
there is still no validated hard dollar cap.

`npm run check:release` orders typecheck, tests, both evaluations, resilience,
catalog validation, both site builds, and checksummed packaging. Low-level commands:

```bash
npm run release -- package /private/releases
npm run release -- verify /private/releases/RELEASE_ID
npm --prefix /private/releases/RELEASE_ID/operations ci --omit=dev
npm run release -- select /private/releases RELEASE_ID
# With an explicit OPS_DATA_DIR outside /private/releases:
npm run release -- run /private/releases
npm run release -- rollback /private/releases
```

A release ID hashes the runtime/site inventory and supported storage version.
Verification rejects altered or unexpected runtime files. Generated dependencies
must be installed from its lockfile. Selection changes a local pointer only; it
does not stop/start the service, migrate state, undo incident responses, or deploy
to AWS. Drain, back up, select a compatible package, restart, then check readiness
and a supported workflow. Source-only tests/build checks run from the checkout;
the runtime package includes only server/maintenance source, locked package files,
and the built site. CI uses read-only repository permissions and no cloud secrets.

See `docusaurus/docs-learn/platform-operations.mdx` for the full runbook. Local
hardening is complete. Future enhancements include production hosting/identity, external telemetry/alerts,
real account/provider tests, distributed durability, cross-account/Region support,
and measured production SLO/cost validation.
