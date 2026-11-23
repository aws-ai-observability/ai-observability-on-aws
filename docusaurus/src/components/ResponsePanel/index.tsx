import React, {useEffect, useState} from 'react';
import Link from '@docusaurus/Link';
import type {ResponseAction} from '../../../../operations/src/responses';
import styles from './styles.module.css';
async function api(path: string, body?: unknown) {
  const response = await fetch(`/api/ops${path}`, {method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(10000),
    headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
  if (!response.headers.get('content-type')?.includes('json')) throw new Error('Response backend unavailable.');
  const data = await response.json();if (!response.ok) throw new Error(data.error ?? 'Response request failed.');return data;
}
const date = (value: string) => new Date(value).toLocaleString();
export default function ResponsePanel({incidentId}: {incidentId: string}) {
  const [items, setItems] = useState<ResponseAction[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<unknown>(null);
  const item = items.find(entry => entry.id === selectedId) ?? items[0];
  async function refresh() {const data = await api(`/incidents/${incidentId}/responses`);setItems(data.items);}
  useEffect(() => {setItems([]);setSelectedId('');setReviewed(false);setReport(null);setError('');void refresh().catch(error => setError(error.message));}, [incidentId]);
  useEffect(() => {setReviewed(false);setReport(null);}, [item?.id, item?.digest]);
  async function run(action: () => Promise<void>) {setBusy(true);setError('');try {await action();} catch (error) {setError(error instanceof Error ? error.message : 'Request failed.');} finally {setBusy(false);}}
  async function propose() {const data = await api(`/incidents/${incidentId}/responses`, {runbook: 'correct-inventory-endpoint'});await refresh();setSelectedId(data.item.id);}
  async function operation(name: 'approve' | 'execute' | 'rollback') {
    if (!item) return;
    const data = await api(`/responses/${item.id}/${name}`, name === 'approve' ? {approve: true, digest: item.digest} : {});
    await refresh();setSelectedId(data.item.id);setReviewed(false);
  }
  async function exportReport() {
    if (!item) return;const data = await api(`/responses/${item.id}/report`);setReport(data);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
    const anchor = document.createElement('a');anchor.href = url;anchor.download = `incident-response-${item.id}.json`;anchor.click();setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const expired = item && Date.parse(item.expiresAt) <= Date.now();
  return <section className={styles.panel} aria-labelledby={`response-${incidentId}`}>
    <h3 id={`response-${incidentId}`}>Controlled response</h3><p>Review and approve a simulated configuration change. No AWS resource or Docker workload is modified.</p>
    <div role="alert">{error && <p className={styles.error}>{error}</p>}</div>
    <button type="button" disabled={busy} onClick={() => void run(propose)}>Prepare endpoint correction</button>
    {items.length > 1 && <><label htmlFor={`proposal-${incidentId}`}>Proposal history</label><select id={`proposal-${incidentId}`} value={item?.id ?? ''} disabled={busy} onChange={event => setSelectedId(event.target.value)}>{items.map(entry => <option value={entry.id} key={entry.id}>{entry.runbook} · {entry.status} · {date(entry.createdAt)}</option>)}</select></>}
    {item && <div className={styles.proposal}>
      <p><strong>{item.runbook === 'restore-prior-endpoint' ? 'Restore prior configuration' : 'Correct the inventory endpoint'}</strong> · {item.status}{expired && ['proposed','approved'].includes(item.status) ? ' · expired' : ''}</p>
      <dl><dt>Target</dt><dd>{item.environment} · {item.scope.account} · {item.scope.region} · {item.scope.service}</dd><dt>Current → proposed</dt><dd><code>{item.before.inventoryUrl}</code> → <code>{item.after.inventoryUrl}</code><br/>Version {item.before.version} → {item.after.version}; revision {item.before.revision} → {item.after.revision}</dd><dt>Impact</dt><dd>{item.impact}</dd><dt>Approval expires</dt><dd>{date(item.expiresAt)}</dd></dl>
      <h4>Prerequisites</h4><ul>{item.prerequisites.map(value => <li key={value}>{value}</li>)}</ul><h4>Rollback plan</h4><p>{item.rollbackPlan}</p>
      <Link to={`/investigate/?id=${item.investigationId}`}>Review the source investigation</Link>
      {item.status === 'proposed' && <div className={styles.approval}><label><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} disabled={busy || !!expired}/> I reviewed this exact target, change, impact, and rollback plan.</label><button type="button" disabled={!reviewed || busy || !!expired} onClick={() => void run(() => operation('approve'))}>Approve this simulated change</button></div>}
      {item.approval && <p>Approved by {item.approval.by} at {date(item.approval.at)}. Execution requires the approving session.</p>}
      {item.status === 'approved' && <button type="button" disabled={busy || !!expired} onClick={() => void run(() => operation('execute'))}>{busy ? 'Executing and checking…' : 'Execute approved simulation'}</button>}
      {item.execution && <><h4>Execution result</h4><p>{item.execution.output ?? 'Execution was interrupted or is still running.'}</p>{item.execution.verification && <div role="status"><strong>{item.execution.verification.outcome}</strong><p>{item.execution.verification.detail}</p><details><summary>Inspect fresh verification evidence</summary><pre tabIndex={0}>{JSON.stringify(item.execution.verification.evidence, null, 2)}</pre></details></div>}
        {item.status === 'completed' && item.runbook === 'correct-inventory-endpoint' && <button type="button" disabled={busy} onClick={() => void run(() => operation('rollback'))}>Prepare rollback for separate approval</button>}
        {['completed','failed','interrupted'].includes(item.status) && <button type="button" disabled={busy} onClick={() => void run(exportReport)}>Export response report</button>}
      </>}
      <details><summary>Approval and execution audit</summary><ol>{item.audit.map((entry, index) => <li key={index}><time dateTime={entry.at}>{date(entry.at)}</time> · {entry.actor}: {entry.event}</li>)}</ol><p className={styles.digest}>Proposal digest: {item.digest}</p></details>
      {report !== null && <p role="status">Report exported with the proposal, approval, execution result, verification evidence, and follow-up work.</p>}
    </div>}
    <p className={styles.note}>Failed or incomplete verification does not resolve the incident. Review the outcome and escalate or approve a separate rollback.</p>
  </section>;
}
