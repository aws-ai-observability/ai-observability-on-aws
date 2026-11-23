# Development AWS validation preparation

This directory is prepared for review and deployment. Nothing has been deployed.
The account ID and role ARN remain unknown. The website's incident release stays
in simulation mode while these account-specific checks remain open.

The template creates two fixed-contract CloudWatch log groups with 30-day
retention and a managed policy attached to an **existing** dedicated development
role. Log groups are retained on deletion/replacement. Existing groups must be
imported or handled separately; do not deploy over resources with these names.
The template does not deploy the workload, instrumentation, change-event
publisher, website hosting, identity provider, or notification delivery.

The existing role's trust policy and other permissions must be reviewed separately.
This policy does not remove permissions granted elsewhere. The isolated account
boundary matters: classic metric reads and X-Ray trace reads cannot be confined
to individual metrics or trace IDs with resource ARNs. The policy restricts those
read actions to the deployment Region; the backend/probe fixes its queries.
Log reads are restricted to the two exact groups. Unmask, telemetry writes, model
invocation, and remediation permissions are absent.

## Reproduce the permission preparation

IAM Policy Autopilot 0.4.0 produced `read-only-policy.generated.json` from the live
probe source. It is an unrefined baseline, **not a policy to attach**. Reproduce it
from the repository root (use your absolute checkout path):

```bash
DISABLE_IAM_POLICY_AUTOPILOT_TELEMETRY=true uvx iam-policy-autopilot@0.4.0 generate-policies \
  "$PWD/operations/src/live-probe.ts" \
  --region us-east-1 --service-hints sts cloudwatch logs xray --pretty \
  > operations/deployment/read-only-policy.generated.json
python3 operations/scripts/prepare-deployment.py
cfn-lint operations/deployment/telemetry-preparation.template.json
```

No account is invented in the generation command. The renderer consumes that
baseline, verifies its action inventory, removes an inferred Unmask permission
(the probe uses masked defaults), replaces a dataset-only ARN with classic metric
read scope, binds log reads to the actual stack log groups, and constrains the
Region. The refined policy is embedded in `telemetry-preparation.template.json`.

References: [CloudWatch permissions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/permissions-reference-cw.html),
[Logs actions/resources](https://docs.aws.amazon.com/service-authorization/latest/reference/list_logs.html),
and [X-Ray actions/resources](https://docs.aws.amazon.com/service-authorization/latest/reference/list_xray.html).

Review a CloudFormation change set for the selected account/Region and existing
role before deployment. Account-aware pre-deployment validation, Access Analyzer,
and deployment have not been run. The local `cfn-lint` check does not establish
account permissions, resource availability, or a priced deployment estimate.

## Probe access without an AWS profile

1. Copy `target.example.json` to a private local configuration and replace the
   placeholder account and role ARN. Keep Region `us-east-1` only if appropriate.
2. Confirm the workload publishes `AIOps/Checkout` request/error counts with
   `Service=checkout`, structured request logs, and deployment events in the two
   fixed log groups. See the website's AWS evidence contract.
3. Verify the environment uses X-Ray indexing. This probe intentionally rejects
   any other trace backend; Transaction Search requires a separate retrieval path.
4. Obtain a short-lived session for the dedicated read-only role through your
   established access process. Set `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
   and `AWS_SESSION_TOKEN` in the environment. No profiles or shared AWS config
   files are read by this probe. Never paste credentials into this repository.
5. Run the opt-in command:

```bash
cd operations
OPS_ENABLE_LIVE_PROBE=1 npm run probe:live -- /private/path/target.json
```

Identity is checked before telemetry: both account and assumed-role name must
match. The probe prints bounded source counts and gaps, not raw events, trace
payloads, or credentials. It performs read-only API calls that may incur query
charges; it does not fault or recover the workload. An empty source means more
validation is needed, not healthy service status. This is a CLI readiness probe,
not a live integration of the browser investigation workflow.

## Controlled live evaluation still required

Record a manual investigation time before assisted testing. Use the known bad
inventory endpoint in an isolated development workload, retain its change event,
observe failures, restore the correct endpoint, and verify new traffic and a
connected trace. Record target, versions, incident ground truth, missing evidence,
outcome, latency, query/model charges, and failures. Do not mark Phase 2 complete
from fixture tests or a successful readiness probe alone.

For the offline regression report:

```bash
cd operations
npm run evaluate
npm run evaluate -- /private/path/manual-baseline.json
```

A manual baseline file has `source: "measured-manual-investigations"` and a
`seconds` array of positive, actually measured durations. The runner reports those
measurements separately and makes no simulation-versus-live speedup claim.
