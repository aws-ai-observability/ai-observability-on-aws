import React, {useEffect, useState} from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import type {Incident, AlertEvent} from '../../../operations/src/incidents';
import styles from './incidents.module.css';
import ResponsePanel from '../components/ResponsePanel';

async function api(path: string, body?: unknown) {
  const response = await fetch(`/api/ops${path}`, {method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(50000),
    headers: {'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
  if (!response.headers.get('content-type')?.includes('json')) throw new Error('Operations backend is unavailable.');
  const data = await response.json();
  if (!response.ok) {const error = new Error(data.error ?? 'Request failed.') as Error & {status?: number};error.status = response.status;throw error;}
  return data;
}
const date = (value: string) => new Date(value).toLocaleString();
export default function IncidentWorkspace() {
  const [connection, setConnection] = useState<'checking' | 'offline' | 'signed-out' | 'local' | 'ready'>('checking');
  const [password, setPassword] = useState('');
  const [items, setItems] = useState<Incident[]>([]);
  const [selected, setSelected] = useState<Incident | null>(null);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [owner, setOwner] = useState('');
  const [filter, setFilter] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fail = (error: unknown) => {
    if ((error as {status?: number})?.status === 401) {setConnection('signed-out');setItems([]);setSelected(null);setEvents([]);}
    setError(error instanceof Error ? error.message : 'Request failed.');
  };
  async function refresh() {const data = await api('/incidents');setItems(data.items);}
  async function connect() {
    try {
      const session = await api('/session');
      if (!session.authenticated) {setConnection('signed-out');return;}
      if (session.environment !== 'aws-mock') {setConnection('local');return;}
      await refresh();setConnection('ready');
    } catch {setConnection('offline');}
  }
  useEffect(() => {void connect();}, []);
  async function login(event: React.FormEvent) {
    event.preventDefault();setBusy(true);setError('');const entered = password;setPassword('');
    try {await api('/login', {password: entered});await connect();} catch (error) {fail(error);} finally {setBusy(false);}
  }
  async function open(id: string) {
    try {const data = await api(`/incidents/${id}`);setSelected(data.item);setOwner(data.item.owner);setEvents(data.events);}
    catch (error) {fail(error);}
  }
  async function mutate(action: () => Promise<void>) {setBusy(true);setError('');setNotice('');try {await action();} catch (error) {fail(error);} finally {setBusy(false);}}
  async function simulate() {
    const data = await api('/incidents/simulate', {scenario: 'checkout-failure'});
    setItems(data.items);setNotice(`${data.accepted} new alert events; ${data.duplicates} duplicate deliveries ignored. Supported new incidents received an automatic investigation.`);
    if (data.items[0]) await open(data.items[0].id);
  }
  async function update(patch: Record<string, string>) {
    if (!selected) return;
    await api(`/incidents/${selected.id}`, patch);await refresh();await open(selected.id);setNotice('Incident updated.');
  }
  const visible = items.filter(item => filter === 'all' || item.status === filter);
  return <Layout title="Incidents" description="Triage related alerts, inspect incident evidence, and follow bounded investigations.">
    <main className={styles.workspace}>
      <header className={`${styles.header} console-header`}><div><p className="eyebrow">Operations / Incidents</p><h1>See the incident behind the alerts.</h1><p>Group related signals, understand their priority, and follow the evidence.</p></div><Link to="/investigate/">Open investigations</Link></header>
      <div role="alert">{error && <p className={styles.error}>{error}</p>}</div><div role="status">{notice && <p className={styles.notice}>{notice}</p>}</div>
      {connection === 'checking' && <p role="status">Checking the workspace…</p>}
      {connection === 'signed-out' && <section className={styles.panel}><h2>Sign in to operations</h2><form onSubmit={event => void login(event)}><label htmlFor="incident-password">Operator password</label><input id="incident-password" type="password" autoComplete="current-password" maxLength={256} required value={password} onChange={event => setPassword(event.target.value)}/><button disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button></form></section>}
      {(connection === 'offline' || connection === 'local') && <section className={styles.panel}><h2>{connection === 'offline' ? 'Connect the operations workspace' : 'Open the AWS simulation workspace'}</h2><p>Incident triage currently uses simulated alerts and AWS evidence. Start the simulation backend to explore the complete workflow.</p><Link to="/learn/proactive-incidents/">Setup and incident walkthrough</Link><button type="button" onClick={() => void connect()}>Retry connection</button></section>}
      {connection === 'ready' && <>
        <p className={styles.scope}>Simulation · ACCOUNT_ID_PENDING · us-east-1 · Checkout and inventory. No live alerts or AWS calls.</p>
        <section className={styles.toolbar} aria-label="Incident controls"><div><strong>{items.filter(item => item.status !== 'resolved').length} active incidents</strong><span>{items.reduce((total, item) => total + item.alertIds.length, 0)} grouped alert events</span></div><button type="button" disabled={busy} onClick={() => void mutate(simulate)}>{busy ? 'Working…' : 'Load alert scenario'}</button><button type="button" disabled={busy} onClick={() => void mutate(refresh)}>Refresh</button><label htmlFor="incident-filter">Status</label><select id="incident-filter" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All incidents</option>{['open', 'acknowledged', 'resolved'].map(status => <option key={status}>{status}</option>)}</select></section>
        <div className={styles.layout}>
          <section className={styles.panel} aria-label="Incident list"><h2>Incident queue</h2>{visible.length ? <ul className={styles.list}>{visible.map(item => <li key={item.id}><button type="button" disabled={busy} aria-pressed={selected?.id === item.id} onClick={() => void mutate(() => open(item.id))}><span className={styles.priority}>{item.priority}</span><strong>{item.title}</strong><span>{item.status} · {item.alertIds.length} events · {item.owner || 'Unassigned'}</span><small>{date(item.lastSeen)}</small></button></li>)}</ul> : <p>No incidents in this view. Load the scenario to see related checkout and inventory alerts grouped together, with latency and telemetry gaps kept separate.</p>}</section>
          <section className={styles.panel} aria-label="Incident details">{selected ? <>
            <p className="eyebrow">{selected.priority} / {selected.status}</p><h2>{selected.title}</h2><p>{date(selected.firstSeen)} – {date(selected.lastSeen)}</p>
            <h3>Why this priority</h3><ul>{selected.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
            <h3>Current signal states</h3>{selected.activeSignals.length ? <ul>{selected.activeSignals.map(signal => <li key={signal}>{signal}</li>)}</ul> : <p>All observed signals cleared. Recovery still needs independent verification.</p>}
            <div className={styles.actions}>{selected.status !== 'acknowledged' && <button type="button" disabled={busy} onClick={() => void mutate(() => update({status: 'acknowledged'}))}>Acknowledge</button>}{selected.status !== 'resolved' ? <button type="button" disabled={busy} onClick={() => void mutate(() => update({status: 'resolved'}))}>Mark resolved</button> : <button type="button" disabled={busy} onClick={() => void mutate(() => update({status: 'open'}))}>Reopen</button>}</div>
            <p className={styles.caption}>Resolving an incident records an operator decision; it does not verify service recovery.</p>
            <form onSubmit={event => {event.preventDefault();void mutate(() => update({owner}));}}><label htmlFor="incident-owner">Owner</label><input id="incident-owner" value={owner} maxLength={80} pattern="[a-zA-Z0-9 ._@-]*" onChange={event => setOwner(event.target.value)} placeholder="Team or operator"/><button type="submit" disabled={busy}>Assign owner</button></form>
            <h3>Investigation</h3><p>{selected.investigation.status} · {selected.investigation.note ?? 'Read-only evidence collection for request failures.'}</p>
            {selected.investigation.id && <Link className="button button--primary" to={`/investigate/?id=${selected.investigation.id}`}>Inspect saved findings and evidence</Link>}
            {['pending', 'deferred', 'failed', 'interrupted'].includes(selected.investigation.status) && <button disabled={busy} type="button" onClick={() => void mutate(async () => {await api(`/incidents/${selected.id}/investigate`, {});await open(selected.id);await refresh();})}>Run bounded investigation</button>}
            <label htmlFor="incident-feedback">Was this incident useful?</label><select id="incident-feedback" disabled={busy} value={selected.feedback ?? ''} onChange={event => {if (event.target.value) void mutate(() => update({feedback: event.target.value}));}}><option value="" disabled>Select feedback</option><option value="useful">Useful</option><option value="needs-evidence">Needs more evidence</option><option value="not-useful">Not useful</option></select>
            {selected.family === 'request-failure' && <ResponsePanel key={selected.id} incidentId={selected.id}/>}
            <h3>Alert evidence</h3><ol className={styles.timeline}>{events.map(event => <li key={event.id}><time dateTime={event.occurredAt}>{date(event.occurredAt)}</time><strong>{event.service} · {event.signal}</strong><span>{event.state} · observed value {event.value} · event {event.id}</span>{event.runId && <Link to={`/ai-workloads/?runId=${event.runId}`}>Inspect AI run evidence</Link>}{event.evaluationId && <Link to={`/ai-workloads/?evaluationId=${event.evaluationId}`}>Inspect matched-case comparison</Link>}</li>)}</ol>
            <h3>Operator history</h3><ol className={styles.timeline}>{selected.history.map((entry, index) => <li key={index}><time dateTime={entry.at}>{date(entry.at)}</time><span>{entry.action}</span></li>)}</ol>
          </> : <><h2>Choose an incident to triage</h2><p>Inspect grouping and priority reasons, review the alert timeline, and open the automatically saved investigation.</p><Link to="/learn/proactive-incidents/">How incident grouping works</Link></>}</section>
        </div>
      </>}
    </main>
  </Layout>;
}
