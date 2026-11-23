# AWS AI Observability & AIOps

An evolving knowledge hub and local investigation workspace for understanding
applications, telemetry, and AI-powered operations, with live AWS integration planned.

The goal is to connect telemetry to operational decisions: detect an issue, gather evidence, investigate likely causes, recommend a response, and verify recovery.

## Current status

**The current local release is complete.** The repository includes the
redesigned Docusaurus knowledge site, structured AWS solutions catalog, learning
labs, and an authenticated local investigation workspace. It also includes
guidance on GenAI workload monitoring and coding-agent telemetry.

Phase 1 now includes a redesigned homepage, a Learn landing page with seven
subject tracks, Foundations, a runnable OpenTelemetry lab, a complete checkout
incident walkthrough, and a glossary. The learning sequence is available under
`/learn/`; the lab source can be downloaded directly from its lesson.
The searchable catalog is at `/solutions/`;
existing solution URLs are preserved. Advanced lessons and live AWS integration
are future enhancements beyond this release.

The `/investigate/` screen and separate `operations/` backend can query the local
checkout lab, produce evidence-linked observations/hypotheses, and save or export
summaries. Guided analysis is the default. An optional Bedrock adapter is
implemented but disabled by default and tested with mocks, not a live AWS account.
Simulated proactive incidents now group and prioritize alerts, automatically save
supported investigations, and retain ownership, status, and feedback at `/incidents/`.
Controlled response simulation adds exact-proposal approval, endpoint correction,
separately approved rollback, fresh recovery checks, and persistent response reports.
The AI workload workspace adds connected simulated agent stages, fixture usage,
fictional cost estimates, default-off redacted capture, matched-case version
comparisons, and linked tool/model/quality incidents.
The platform health screen adds measured local readiness/SLIs, admission limits,
private durable storage, environment and writer isolation, encrypted offline
backup/restore, and checksummed local release/rollback tooling.
Deployment/read-only access preparation and offline evaluation runners are included.
Future enhancements include live AWS telemetry, production identity/account
isolation, live proactive incident correlation, and controlled remediation.

AWS preparation includes bounded CloudWatch metrics/logs, X-Ray traces, and
structured deployment/configuration-event adapters tested
with injected responses, plus a website lesson on the assumed telemetry contract.
Run `npm run verify:aws:mock` from `operations/` to inspect sample evidence.
It uses no AWS credentials. `OPS_TELEMETRY_MODE=aws-mock` connects it to the
authenticated investigation API and UI using explicitly labeled in-memory responses.
Scope overrides are rejected and saved evidence retains simulation attribution.
Version, time, endpoint, and request identity checks support cited configuration
hypotheses; mismatches and missing sources prevent attribution. Trace and change
events appear in the saved timeline. Live AWS validation remains pending.

The [upstream knowledge site](https://aws-observability.github.io/observability-best-practices/) hosts the existing guide; it is not a deployment of the planned platform.

## Vision

The project has two connected purposes:

- **AI for observability (AIOps):** help detect anomalies, correlate signals, investigate incidents, and recommend operational actions.
- **Observability for AI:** understand model and agent behavior through latency, token consumption, cost, errors, tool calls, and quality evaluations.

The intended audience is engineers, SREs, platform teams, and AI application builders operating workloads on AWS.

## Planned experience

| Area | Purpose |
| --- | --- |
| Learn | Observability and OpenTelemetry fundamentals, AIOps concepts, AWS guides, and incident walkthroughs |
| Investigate | Ask operational questions and inspect evidence-backed findings |
| Incidents | Review impact, correlated signals, timelines, and likely causes |
| Respond | Review runbooks, approve supported actions, and verify recovery |
| AI workloads | Monitor model and agent reliability, latency, cost, and quality |

### New website design

The planned website will have a complete visual redesign: a new homepage,
navigation, typography, colors, responsive layouts, and dedicated investigation
and incident screens. The knowledge hub and operations application will share a
consistent design system. Useful existing AWS guidance will support the new
experience.

The public site should feel like a complete learning product, without demo
branding, internal phase labels, or planning placeholders. Keep delivery status
in repository documentation and publish available experiences. Educational
scenarios appear as guided labs and incident walkthroughs; operational views
still distinguish sample/recorded data from live connected AWS telemetry.

### Start here: observability and OpenTelemetry

Place a beginner-friendly **Foundations** path under **Learn**, linked directly
from the homepage. Readers should be able to start without prior AWS or AIOps
experience and progress through:

1. **Observability basics:** monitoring and observability, metrics, logs, traces,
   service dependencies, and using signals together to investigate a problem.
2. **Reliability basics:** latency, traffic, errors, saturation, SLIs, SLOs,
   error budgets, and actionable alerts.
3. **OpenTelemetry (OTel) basics:** instrumentation, spans and traces, context
   propagation, resources and attributes, SDKs, automatic and manual
   instrumentation, and OTLP. Explain OTel's role in collecting and exporting
   telemetry separately from the backend that stores and queries it.
4. **Collector and pipeline basics:** receivers, processors, exporters,
   sampling, cardinality, sensitive-data handling, and collection costs.
5. **First hands-on walkthrough:** instrument a small application, send telemetry
   through a Collector, inspect a request and its related signals, and diagnose
   a deliberately introduced failure.
6. **AWS and AIOps next steps:** introduce AWS Distro for OpenTelemetry (ADOT),
   AWS telemetry destinations, and how reliable signals support AI investigations.

Use short explanations, diagrams, a glossary, and practical examples. Introduce
vendor-neutral concepts before AWS-specific setup, and link advanced guides back
to the relevant foundations lesson.

### Deeper learning tracks

Expand Foundations into seven tracks: **Core Observability**, **OpenTelemetry**,
**Metrics**, **Logging Architecture**, **Distributed Tracing**, **Kubernetes &
Cloud Observability**, and **SRE & Reliability Engineering**. Connect these to an
AIOps capstone with a controlled incident and evidence-backed investigation.

Explore the learning hub at `/learn/` for available lessons and labs.
The curriculum includes profiles
and change events alongside metrics, logs, and traces. Learning about a tool
does not imply a planned live integration with that tool.

### Example investigation

A user asks: **“Why are checkout requests failing?”**

The intended workflow is to:

1. Establish the affected service, environment, and time window.
2. Retrieve relevant metrics, logs, traces, dependencies, and deployment changes.
3. Present likely causes with supporting evidence, uncertainty, and missing data.
4. Recommend a documented next step or runbook.
5. Record the investigation and check whether the service recovers.

Early releases will provide read-only investigations. Operational changes will come later through explicitly approved, supported runbooks.

## Proposed architecture

Keep Docusaurus as the knowledge hub and introduce a separate authenticated operations application with shared branding and navigation.

```text
Knowledge hub (Docusaurus)        Operations application (planned)
Guides, catalog, runbooks         Investigations, incidents, approvals
           |                                   |
           +------ Curated knowledge ----------+
                                               |
                               Authenticated backend (planned)
                               Authorization and query budgets
                               Investigation orchestration
                               Model access and bounded tools
                               Evidence and incident storage
                                               |
                               AWS telemetry and change sources
                               Metrics, logs, traces, deployments
```

AWS credentials and model access belong in the backend. Tools must enforce account, Region, resource, time-window, and query limits. Findings should reference retrieved evidence and acknowledge insufficient data.

Hosting, authentication, model selection, orchestration, storage, and knowledge retrieval remain design decisions. Evaluate native AWS investigation capabilities before implementing overlapping custom behavior, and verify supported integration interfaces before committing to an architecture.

## First platform milestone

Investigate one realistic incident in one AWS account and Region against one instrumented workload. Deliver natural-language input, bounded read-only telemetry queries, evidence-backed hypotheses, recommended next steps, and a saved incident summary.

Measure investigation time, hypothesis accuracy against known causes, evidence coverage, response latency, and cost per investigation. Set numerical release targets after establishing a repeatable baseline.

## Run the existing knowledge site locally

Use a Node.js version compatible with [docusaurus/package.json](docusaurus/package.json) and npm.
Python 3 is also required for the build's standard-library lab packaging step.

```bash
cd docusaurus
npm install
npm run start
```

Build and preview the static site from the same directory:

```bash
npm run build
npm run serve
```

These commands run the knowledge website. For the connected investigation
workspace, follow [operations/README.md](operations/README.md); its backend serves
the built site and protected API together on port 4300. The documentation server
alone shows connection instructions on Investigate. The website is published in
English only, without a language selector. Translation sources are retained for
future use.

## Repository guide

| Path | Contents |
| --- | --- |
| `docusaurus/` | Current knowledge website and frontend configuration |
| `docusaurus/docs/solutions/` | Published guides, solutions, and catalog metadata |
| `docusaurus/docs-learn/` | Learning lessons, published separately from the solutions catalog |
| `docusaurus/static/catalog.json` | Generated, machine-readable catalog |
| `docusaurus/docs/events/` | Published event content |
| `solutions/` | Supporting implementations and infrastructure artifacts |
| `sandbox/` | Experiments and examples; assess each before reuse |
| `labs/checkout-otel/` | Runnable local instrumentation and incident lab, with automated verification |
| [operations/README.md](operations/README.md) | Local authenticated backend, investigation setup, optional Bedrock reasoning, and checks |
| [AGENTS.md](AGENTS.md) | Repository navigation and catalog rules for agents |

Legacy documentation trees remain on disk but are not published. Read [the content dispositions](docusaurus/docs/solutions/_catalog/DISPOSITIONS.md) before treating them as current guidance or removing them.

## Contributing and validation

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [catalog contribution contract](docusaurus/docs/solutions/_catalog/CONTRIBUTING.md) before editing published entries. Preserve required entry sections and the controlled taxonomy. Do not change `last_validated` without the required human validation.

When catalog metadata changes, install PyYAML if needed and regenerate the index from `docusaurus/`:

```bash
python3 -m pip install pyyaml
python3 scripts/generate-catalog.py
python3 scripts/generate-catalog.py --check
npm run build
```

Do not hand-edit `catalog.json`. Keep roadmap plans and prototypes distinguishable from working integrations.

The downloadable lab ZIP is also generated. After editing lab files, run
`python3 scripts/package-learning-lab.py` from `docusaurus/` and commit the
updated ZIP. `npm run build` runs this packaging step automatically;
`python3 scripts/package-learning-lab.py --check` detects stale downloads.

For the local lab, see [its README](labs/checkout-otel/README.md). Start it with
Docker Compose and run `node scripts/verify.mjs` from its directory to exercise
healthy traffic, a controlled configuration fault, telemetry correlation, and
recovery. No AWS access is required.

## Security and license

Follow the existing [security issue notification policy](CONTRIBUTING.md#security-issue-notifications). Do not include AWS credentials or sensitive telemetry in issues or examples.

This repository retains its [MIT-0 license](LICENSE) and [Code of Conduct](CODE_OF_CONDUCT.md).

AWS AI Observability · Based on the open-source [AWS Observability Best Practices](https://aws-observability.github.io/observability-best-practices/) guide ([MIT-0 license](https://github.com/aws-observability/observability-best-practices/blob/main/LICENSE)).
