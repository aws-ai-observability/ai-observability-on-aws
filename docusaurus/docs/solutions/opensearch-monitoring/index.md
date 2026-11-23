---
title: Amazon OpenSearch Service Monitoring
sidebar_label: OpenSearch Monitoring
---

# Amazon OpenSearch Service Monitoring

## Overview

Amazon OpenSearch Service publishes cluster and node metrics to CloudWatch in the `AWS/ES` namespace automatically. For deeper Prometheus-compatible monitoring — including per-node JVM, indexing rates, search latencies, and shard-level detail — the **AWS Managed Collector** can scrape your VPC-access domain and export metrics to Amazon Managed Service for Prometheus (AMP) or CloudWatch's PromQL store.

This combination gives you both the native CloudWatch alarms path and the full PromQL query capability with Grafana dashboards, without running any self-managed Prometheus infrastructure.

OpenSearch also functions as a log analytics backend itself (ingesting logs from ECS, EKS, EC2 via Fluent Bit or Logstash), but this entry focuses on monitoring the OpenSearch *service* health rather than using it as a logging destination.

For complete reference material, see [Monitoring Amazon OpenSearch Service](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/monitoring.html).

## Prerequisites

- Amazon OpenSearch Service domain with **VPC access** (public-access domains are not supported by the managed collector)
- At least two subnets in different Availability Zones (same VPC as the domain)
- Security group allowing the collector to reach the domain endpoint over HTTPS (port 443)
- IAM permissions: `aps:CreateScraper`, `es:DescribeDomain`, `es:ESHttpGet`
- (Optional) AMP workspace for PromQL-based querying
- (Optional) AMG workspace with AMP or CloudWatch data source configured

## Architecture

![OpenSearch pipeline architecture with managed collector](../../patterns/images/os.png)

```
┌──────────────────────────────────────────────────────────────┐
│              OpenSearch Domain (VPC access)                   │
│                                                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐             │
│  │  Data Node │  │  Data Node │  │  Data Node │             │
│  │  (metrics) │  │  (metrics) │  │  (metrics) │             │
│  └─────┬──────┘  └─────┬──────┘  └─────┬──────┘             │
│        └────────────────┼────────────────┘                   │
│                         │ :443 HTTPS                         │
└─────────────────────────┼────────────────────────────────────┘
                          │ Pull (private VPC)
                          ▼
             ┌──────────────────────────┐
             │  AWS Managed Collector   │
             │  (fully managed)         │
             └────────────┬─────────────┘
                          │
             ┌────────────┼────────────┐
             ▼                         ▼
┌──────────────────────┐  ┌──────────────────────┐
│ Amazon Managed       │  │ Amazon CloudWatch    │
│ Prometheus (AMP)     │  │ (PromQL store)       │
└──────────┬───────────┘  └──────────────────────┘
           │
           ▼
┌──────────────────────┐
│ Amazon Managed       │
│ Grafana (AMG)        │
└──────────────────────┘
```

## Deploy

### Step 1: Configure the domain security group

Add an inbound rule allowing HTTPS from the collector's security group:

| Protocol | Port | Source | Purpose |
|----------|------|--------|---------|
| TCP | 443 | Scraper SG | Metric collection endpoint |

### Step 2: Create scrape configuration

Create `opensearch-config.yaml`:

```yaml
global:
  external_labels:
    domain_name: my-opensearch-domain

scrape_configs:
  - job_name: opensearch-exporter
    scrape_interval: 60s
```

The managed collector resolves domain endpoints automatically — you do not specify targets manually.

### Step 3: Create the managed collector scraper

```bash
aws amp create-scraper \
  --alias "opensearch-metrics-scraper" \
  --source '{
    "vpcConfiguration": {
      "subnetIds": ["subnet-abc123", "subnet-def456"],
      "securityGroupIds": ["sg-0123456789abcdef0"]
    }
  }' \
  --exporters '[
    {
      "openSearchConfiguration": {
        "domainArn": "arn:aws:es:us-west-2:123456789012:domain/my-opensearch-domain"
      }
    }
  ]' \
  --scrape-configuration configurationBlob=$(base64 -w 0 opensearch-config.yaml) \
  --destination '{
    "ampConfiguration": {
      "workspaceArn": "arn:aws:aps:us-west-2:123456789012:workspace/ws-abc123"
    }
  }'
```

Replace `ampConfiguration` with `cloudWatchConfiguration` (using a dataset ARN) to send metrics to CloudWatch PromQL store.

### Step 4: Set up CloudWatch alarms on native metrics

```bash
aws cloudwatch put-metric-alarm \
  --alarm-name "OpenSearch-ClusterRed" \
  --namespace AWS/ES \
  --metric-name "ClusterStatus.red" \
  --dimensions Name=DomainName,Value=my-opensearch-domain Name=ClientId,Value=123456789012 \
  --statistic Maximum \
  --period 60 \
  --threshold 1 \
  --comparison-operator GreaterThanOrEqualToThreshold \
  --evaluation-periods 1 \
  --alarm-actions arn:aws:sns:us-west-2:123456789012:ops-alerts
```

## Validate

1. **Check scraper status:**
   ```bash
   aws amp describe-scraper --scraper-id s-1234abcd-5678-90ef
   ```
   Wait for `ACTIVE` status.

2. **Query cluster health** (CloudWatch Query Studio or AMP):
   ```promql
   opensearch_cluster_health_status
   ```

3. **Query node-level JVM heap:**
   ```promql
   opensearch_jvm_mem_heap_used_in_bytes / opensearch_jvm_mem_heap_max_in_bytes * 100
   ```

4. **Check the vended dashboard:** CloudWatch → Dashboards → Templates → **OpenSearch OTel**.

### Key metrics to monitor

| Metric | Meaning | Alert Threshold |
|--------|---------|-----------------|
| `ClusterStatus.red` (CW) | At least one primary shard unassigned | = 1 |
| `FreeStorageSpace` (CW) | Available disk per node | < 20% of total |
| `JVMMemoryPressure` (CW) | JVM heap utilization | > 80% |
| `opensearch_indices_search_query_time_in_millis` (Prom) | Search latency | Trending upward |
| `opensearch_cluster_health_number_of_nodes` (Prom) | Node count | < expected |

### Make it AI-assisted

AI features help you catch cluster problems early:

- **Anomaly detection alarms.** Instead of a fixed threshold, put an [anomaly detection](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Anomaly_Detection.html) band on `SearchLatency`, `IndexingLatency`, and `CPUUtilization`. The model learns hourly, daily, and weekly patterns, so it catches unusual changes without paging on normal peaks. Keep static alarms for states such as `ClusterStatus.red`.
- **Find unusual log patterns.** Run `pattern @message | anomaly` in Logs Insights on the OpenSearch slow log and error log groups, or create a [log anomaly detector](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/LogsAnomalyDetection.html) for continuous monitoring. It surfaces new slow-query patterns, without you writing filters first ([`anomaly` command](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_QuerySyntax-Anomaly.html)).
- **OpenSearch anomaly detection.** For data stored in OpenSearch, use the OpenSearch anomaly detection plugin to find anomalies in your indexed data.

**Example: anomaly detection alarm on `SearchLatency`.** The second alarm action starts a CloudWatch investigation; remove it if you don't use investigations.

```bash
aws cloudwatch put-metric-alarm \
  --alarm-name opensearch-search-latency-anomaly \
  --comparison-operator GreaterThanUpperThreshold \
  --evaluation-periods 3 \
  --threshold-metric-id ad1 \
  --treat-missing-data notBreaching \
  --alarm-actions arn:aws:sns:REGION:ACCOUNT_ID:ops-alerts \
                  arn:aws:aiops:REGION:ACCOUNT_ID:investigation-group:INVESTIGATION_GROUP_ID \
  --metrics '[
    {"Id": "m1", "ReturnData": true, "MetricStat": {"Metric": {"Namespace": "AWS/ES", "MetricName": "SearchLatency", "Dimensions": [{"Name": "DomainName", "Value": "my-domain"}, {"Name": "ClientId", "Value": "ACCOUNT_ID"}]}, "Period": 300, "Stat": "Average"}},
    {"Id": "ad1", "Expression": "ANOMALY_DETECTION_BAND(m1, 2)", "Label": "SearchLatency (expected)"}
  ]'
```

Replace the example values (`my-...` names, IDs, and words in capitals) with your own. Anomaly models need up to two weeks of data to learn normal behavior, so expect a learning period.

:::note
AI features are only as good as the telemetry behind them. Treat their output as a lead to verify, not a conclusion.
:::

## Troubleshoot

| Symptom | Likely Cause | Fix |
|---------|-------------|-----|
| Scraper stuck in `CREATING` | Security group blocks HTTPS from collector to domain | Add inbound rule for port 443 from scraper SG to domain SG |
| No Prometheus metrics, CW metrics work fine | Domain uses public access (unsupported) | Migrate domain to VPC access or rely on native CW metrics only |
| `ClusterStatus.red` alarm firing | Primary shard unassigned (node failure, disk full) | Check `FreeStorageSpace`; increase instance count or storage; see [Red cluster troubleshooting](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/handling-errors.html#handling-errors-red-cluster-status) |
| JVM memory pressure > 90% | Field data or aggregation cache pressure | Reduce field data usage; increase instance size; enable [circuit breakers](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/handling-errors.html#handling-errors-jvm_out_of_memory_error) |
| Indexing latency increasing | Bulk queue full or merge pressure | Check `ThreadpoolWriteQueue`; reduce bulk request size; add data nodes |

## Related Solutions

- [RDS & Aurora Monitoring](../rds-aurora-monitoring/) — Monitor databases that store structured data alongside your OpenSearch analytics
- [Amazon MSK Monitoring](../msk-monitoring/) — Monitor Kafka clusters that stream data into OpenSearch
