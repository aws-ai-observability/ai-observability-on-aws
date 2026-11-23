"""Refine the Autopilot baseline using the fixed telemetry contract; no AWS calls."""
import json
from pathlib import Path
root = Path(__file__).resolve().parents[1]
baseline = json.loads((root / 'deployment/read-only-policy.generated.json').read_text())
policy = baseline['Policies'][0]['Policy']
expected = {'cloudwatch:GetMetricData', 'logs:FilterLogEvents', 'logs:Unmask', 'sts:GetCallerIdentity', 'xray:GetTraceSummaries', 'xray:BatchGetTraces'}
found = {action for statement in policy['Statement'] for action in statement['Action']}
if found != expected:
    raise SystemExit('Autopilot action inventory changed; review the baseline before rendering.')
for statement in policy['Statement']:
    # Unmask=false is a tool inference false positive; the probe never requests it.
    statement['Action'] = [action for action in statement['Action'] if action != 'logs:Unmask']
    if statement['Action'] == ['logs:FilterLogEvents']:
        statement['Resource'] = [{'Fn::GetAtt': ['RequestLogs', 'Arn']}, {'Fn::GetAtt': ['ChangeLogs', 'Arn']}]
    else:
        # Classic metrics and these X-Ray APIs do not support per-metric/trace ARNs.
        statement['Resource'] = '*'
    statement['Condition'] = {'StringEquals': {'aws:RequestedRegion': {'Ref': 'AWS::Region'}}}

def context(why, must):
    return {'com.aws.cloudformation.Context': {'why': why, 'must': must}}
resources = {}
for logical, name in [('RequestLogs', '/aiops/development/checkout'), ('ChangeLogs', '/aiops/development/changes')]:
    resources[logical] = {'Type': 'AWS::Logs::LogGroup', 'DeletionPolicy': 'Retain', 'UpdateReplacePolicy': 'Retain',
        'Metadata': context('Fixed telemetry contract consumed by bounded readers; retain evidence independently of stack lifetime.', ['Retain logs on removal/replacement.', 'Log group names must match the application/CI publisher contract.']),
        'Properties': {'LogGroupName': name, 'RetentionInDays': 30}}
resources['ReadOnlyPolicy'] = {'Type': 'AWS::IAM::ManagedPolicy',
    'Metadata': context('Autopilot baseline narrowed to two log groups, read-only actions, and deployment Region; attach to an existing isolated development role.',
        ['Never grant logs:Unmask or telemetry write/remediation actions.', 'Metric and trace APIs require account-level read scope; application queries remain fixed.', 'Existing role trust must be reviewed before deployment.']),
    'Properties': {'Description': 'Read-only telemetry probe permissions for isolated development validation.', 'Roles': [{'Ref': 'ExistingReadOnlyRoleName'}], 'PolicyDocument': policy}}
template = {'AWSTemplateFormatVersion': '2010-09-09', 'Description': 'Development telemetry log groups and a generated read-only policy for an existing role; no workload, model, public API, or automatic remediation.',
    'Metadata': {'AWSToolsMetrics': {'AWSAgentToolkit': 'aws-cloudformation@3'}},
    'Parameters': {'ExistingReadOnlyRoleName': {'Type': 'String', 'AllowedPattern': '[a-zA-Z0-9+=,.@_-]{1,64}', 'Description': 'Existing IAM role name in this development account; trust is managed separately.'}},
    'Resources': resources,
    'Outputs': {'Account': {'Value': {'Ref': 'AWS::AccountId'}}, 'Region': {'Value': {'Ref': 'AWS::Region'}}, 'ReadOnlyPolicyArn': {'Value': {'Ref': 'ReadOnlyPolicy'}}}}
output = root / 'deployment/telemetry-preparation.template.json'
output.write_text(json.dumps(template, indent=2) + '\n')
print(f'Prepared {output.name}: {output.stat().st_size} bytes. No AWS calls.')
