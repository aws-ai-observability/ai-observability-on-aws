import React, {useEffect, useRef, useState} from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import type {Evidence, Investigation} from '../../../operations/src/types';
import styles from './investigate.module.css';

type Saved = Pick<Investigation, 'id' | 'question' | 'outcome' | 'savedAt' | 'createdAt'>;
type Connection = 'checking' | 'offline' | 'signed-out' | 'signed-in';
const API = '/api/ops';
const labels = {'failures-observed': 'Failures in the selected window', 'no-failures-observed': 'No failures observed in the sample', inconclusive: 'Insufficient evidence'};
const date = (value: string) => new Date(value).toLocaleString();

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(`${API}${path}`, {credentials: 'same-origin', signal: AbortSignal.timeout(50000), ...options, headers: {'content-type': 'application/json', ...options.headers}});
  if (!response.headers.get('content-type')?.includes('json')) throw new Error('Operations backend is not connected. Follow the local workspace setup guide.');
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error ?? `Request failed (${response.status}).`) as Error & {status?: number};
    error.status = response.status;
    throw error;
  }
  return data;
}
function SourceLink({evidence}: {evidence: Evidence}) {
  if (!evidence.link) return null;
  return evidence.link.startsWith('/') ? <Link to={evidence.link}>Open the related guide</Link> : <a href={evidence.link} target="_blank" rel="noopener noreferrer">Open trace in Jaeger</a>;
}

export default function Investigate() {
  const [connection, setConnection] = useState<Connection>('checking');
  const [password, setPassword] = useState('');
  const [modelConfigured, setModelConfigured] = useState(false);
  const [environment, setEnvironment] = useState<Investigation['environment']>('local-lab');
  const simulated = environment === 'aws-mock';
  const [question, setQuestion] = useState('Why are checkout requests failing?');
  const [minutes, setMinutes] = useState(15);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<Investigation | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [view, setView] = useState<'findings' | 'evidence' | 'timeline'>('findings');
  const [selectedEvidence, setSelectedEvidence] = useState('');
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const selected = result?.evidence.find(item => item.id === selectedEvidence) ?? result?.evidence[0];

  async function checkConnection() {
    setConnection('checking'); setError('');
    try {
      const data = await api('/session');
      setModelConfigured(!!data.modelConfigured);
      setEnvironment(data.environment);
      setConnection(data.authenticated ? 'signed-in' : 'signed-out');
    } catch {setConnection('offline');}
  }
  function fail(error: unknown) {
    if ((error as {status?: number})?.status === 401) {setConnection('signed-out');setResult(null);setSaved([]);}
    setError(error instanceof Error ? error.message : 'The request could not be completed.');
  }
  async function loadSaved(id: string) {
    setError('');setNotice('');
    try {
      const item: Investigation = await api(`/investigations/${id}`);
      setResult(item);setQuestion(item.question);setMinutes(item.window.minutes);setView('findings');setSelectedEvidence('');
      window.history.replaceState(null, '', `${window.location.pathname}?id=${encodeURIComponent(id)}`);
    } catch (error) {fail(error);}
  }
  async function refreshSaved() {setSaved((await api('/investigations')).items);}
  useEffect(() => {void checkConnection();}, []);
  useEffect(() => {
    if (connection === 'signed-in') {
      void refreshSaved().catch(fail);
      const id = new URLSearchParams(window.location.search).get('id');
      if (id) void loadSaved(id);
    }
  }, [connection]);
  useEffect(() => {if (result) resultHeading.current?.focus();}, [result?.id]);

  async function login(event: React.FormEvent) {
    event.preventDefault();setError('');setBusy(true);
    const entered = password;setPassword('');
    try {await api('/login', {method: 'POST', body: JSON.stringify({password: entered})});const session = await api('/session');setModelConfigured(!!session.modelConfigured);setEnvironment(session.environment);setConnection('signed-in');}
    catch (error) {fail(error);} finally {setBusy(false);}
  }
  async function logout() {
    try {await api('/logout', {method: 'POST'});setConnection('signed-out');setResult(null);setSaved([]);setNotice('');setError('');window.history.replaceState(null, '', window.location.pathname);}
    catch (error) {fail(error);}
  }
  async function run(event: React.FormEvent) {
    event.preventDefault();setBusy(true);setError('');setNotice('');setResult(null);
    window.history.replaceState(null, '', window.location.pathname);
    try {
      const item = await api('/investigations', {method: 'POST', body: JSON.stringify({question, minutes, service: 'checkout', environment})});
      setResult(item);setView('findings');setSelectedEvidence('');
    } catch (error) {fail(error);} finally {setBusy(false);}
  }
  async function save() {
    if (!result) return;
    setSaving(true);setError('');
    try {
      const item = await api(`/investigations/${result.id}/save`, {method: 'POST'});
      setResult(item);await refreshSaved();setNotice('Investigation saved with its evidence snapshot.');
      window.history.replaceState(null, '', `${window.location.pathname}?id=${item.id}`);
    } catch (error) {fail(error);} finally {setSaving(false);}
  }
  function exportJson() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], {type: 'application/json'}));
    const anchor = document.createElement('a');anchor.href = url;anchor.download = `investigation-${result.id}.json`;anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function inspect(id: string) {setSelectedEvidence(id);setView('evidence');}

  return <Layout title="Investigate checkout" description="Investigate local checkout telemetry with bounded read-only queries, inspect the evidence, and save your findings.">
    <main className={styles.workspace}>
      <header className={`${styles.header} console-header`}><div><p className="eyebrow">Operations / Investigate</p><h1>Follow the evidence.</h1><p>Connect the signals behind checkout failures and keep a record of what you find.</p></div><div className={styles.headerTools}><span className={styles.environment}>{simulated ? 'AWS simulation · no live access' : 'Local reference environment'}</span>{connection === 'signed-in' && <button type="button" className={styles.quietButton} onClick={() => void logout()} disabled={busy}>Sign out</button>}</div></header>
      <div role="alert" className={error ? styles.error : styles.hidden}>{error}</div>
      <div role="status" className={notice ? styles.notice : styles.hidden}>{notice}</div>
      {connection === 'checking' && <p role="status">Checking the operations connection…</p>}
      {connection === 'offline' && <section className={styles.connectionCard}><p className="eyebrow">Connect your workspace</p><h2>The local operations backend is not connected.</h2><p>Start the local workspace to investigate the reference application's telemetry. The knowledge site remains available independently.</p><div className={styles.buttonRow}><Link className="button button--primary" to="/learn/operations-workspace/">Open setup instructions</Link><button type="button" className={styles.secondaryButton} onClick={() => void checkConnection()}>Retry connection</button></div></section>}
      {connection === 'signed-out' && <section className={styles.loginCard}><p className="eyebrow">Operator access</p><h2>Sign in to local operations.</h2><p>Use the operator password configured when starting this backend. Your session is limited to this backend’s configured environment.</p><form onSubmit={event => void login(event)}><label htmlFor="operator-password">Operator password</label><input id="operator-password" type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={event => setPassword(event.target.value)}/><button className="button button--primary" disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button></form><Link to="/learn/operations-workspace/">Workspace setup and access</Link></section>}
      {connection === 'signed-in' && <>
        {simulated && <p role="status">Simulated CloudWatch metrics, logs, change events, and X-Ray traces. Account: ACCOUNT_ID_PENDING · Region: us-east-1. No live AWS requests.</p>}
        <div className={styles.mode}><div><strong>{modelConfigured ? 'Bedrock reasoning configured' : 'Guided evidence analysis'}</strong><span>{modelConfigured ? 'An investigation can invoke the configured Bedrock model. Its hypotheses require validation; model usage can incur charges.' : 'Fixed retrieval tools and explicit analysis rules. No language model is connected.'}</span></div><span className={styles.readOnly}>Read-only telemetry access</span></div>
        <div className={styles.layout}>
          <div className={styles.mainColumn}>
            <section className={styles.questionCard} aria-labelledby="question-heading"><h2 id="question-heading">What would you like to investigate?</h2>
              <form onSubmit={event => void run(event)}>
                <div className={styles.scope}><div><label htmlFor="service">Service</label><select id="service"><option value="checkout">Checkout</option></select></div><div><label htmlFor="window">Look-back window</label><select id="window" value={minutes} onChange={event => setMinutes(Number(event.target.value))} disabled={busy}>{[15, 30, 60, 120].map(value => <option key={value} value={value}>Last {value} minutes</option>)}</select></div></div>
                <label htmlFor="question">Investigation question</label><textarea id="question" value={question} onChange={event => setQuestion(event.target.value)} minLength={5} maxLength={500} required rows={3} disabled={busy}/>
                <div className={styles.suggestions}><span>Try asking</span>{['Why are checkout requests failing?', 'What changed in checkout?', 'Is checkout showing errors?'].map(text => <button key={text} type="button" onClick={() => setQuestion(text)} disabled={busy}>{text}</button>)}</div>
                <div className={styles.runRow}><span>{simulated ? 'Checkout · AWS simulation · Up to 8 bounded AWS requests' : 'Checkout · Local lab · Up to 6 bounded retrieval calls'}</span><button className="button button--primary" type="submit" disabled={busy}>{busy ? 'Investigating…' : 'Run investigation'}</button></div>
              </form>
            </section>
            {busy && <div className={styles.progress} role="status"><span className={styles.spinner}/><div><strong>Collecting evidence from the configured sources.</strong><p>{modelConfigured ? 'Evidence collection has a 20-second budget, followed by up to 20 seconds of model reasoning.' : 'Queries have a 20-second overall budget. Missing sources will be reported.'}</p></div></div>}
            {!result && !busy && <section className={styles.startState}><h2>Start with a question, then inspect the evidence.</h2><p>The workflow checks request metrics, traces, structured logs, and configuration events. It identifies uncertainty rather than filling gaps with generated answers.</p><Link to="/learn/checkout-incident/">Review the investigation walkthrough</Link></section>}
            {result && <section className={styles.result} aria-labelledby="result-heading">
              <header className={styles.resultHeader}><div><span className={`${styles.outcome} ${result.outcome === 'failures-observed' ? styles.warning : ''}`}>{labels[result.outcome]}</span><h2 id="result-heading" ref={resultHeading} tabIndex={-1}>{result.headline}</h2>{result.aws && <p>Simulated AWS evidence · {result.aws.scope.account} · {result.aws.scope.region} · {result.service}</p>}<p>{date(result.window.start)} – {date(result.window.end)}</p><p>{result.model?.status === 'used' ? 'Analysis includes model-generated hypotheses.' : result.model?.status === 'failed' ? 'Guided analysis · model response unavailable or rejected.' : 'Guided evidence analysis · no model invocation.'}</p><p>{result.savedAt ? `Saved snapshot · ${date(result.savedAt)}` : `Collected ${date(result.createdAt)} · Not yet saved`}</p></div><div className={styles.resultActions}><button type="button" className={styles.secondaryButton} onClick={() => void save()} disabled={saving || !!result.savedAt}>{result.savedAt ? 'Saved' : saving ? 'Saving…' : 'Save summary'}</button><button type="button" className={styles.quietButton} onClick={exportJson}>Export JSON</button></div></header>
              <div className={styles.usage}><span>{result.evidence.length} evidence records</span><span>{result.usage.toolCalls} retrieval calls</span><span>{(result.usage.durationMs / 1000).toFixed(1)} s</span><span>{result.usage.modelCalls} model request attempts</span></div>
              <nav className={styles.views} aria-label="Investigation views">{(['findings', 'evidence', 'timeline'] as const).map(tab => <button key={tab} type="button" aria-pressed={view === tab} onClick={() => setView(tab)}>{tab[0].toUpperCase() + tab.slice(1)}{tab === 'evidence' ? ` (${result.evidence.length})` : ''}</button>)}</nav>
              {view === 'findings' && <div className={styles.findings}>
                {result.findings.length === 0 && <p>No supported findings could be produced. Review the missing-data notes below.</p>}
                {result.findings.map(finding => <article className={styles.finding} key={finding.id}><span className={styles.findingType}>{finding.type === 'hypothesis' ? `${finding.origin === 'bedrock' ? 'AI hypothesis' : 'Hypothesis'} · requires validation` : 'Observation'}</span><h3>{finding.title}</h3><p>{finding.detail}</p><div className={styles.citations}>{finding.evidenceIds.map((id, index) => <button key={id} type="button" onClick={() => inspect(id)}>Evidence {index + 1}: {result.evidence.find(item => item.id === id)?.kind}</button>)}</div></article>)}
                <aside className={styles.gaps}><h3>What this evidence cannot establish</h3><ul>{result.gaps.map(gap => <li key={gap}>{gap}</li>)}</ul></aside>
                <section className={styles.next}><h3>Recommended next steps</h3><ol>{result.nextSteps.map(step => <li key={step}>{step}</li>)}</ol><Link to="/learn/checkout-incident/">Open the investigation and recovery guide</Link></section>
              </div>}
              {view === 'evidence' && <div className={styles.evidenceLayout}><nav className={styles.evidenceList} aria-label="Evidence records">{result.evidence.map(item => <button key={item.id} type="button" aria-pressed={selected?.id === item.id} onClick={() => setSelectedEvidence(item.id)}><span>{item.kind} · {item.source}</span><strong>{item.title}</strong></button>)}</nav><article className={styles.evidenceDetail}>{selected ? <><p className="eyebrow">{selected.kind} / {selected.source}</p><h3>{selected.title}</h3><p>{selected.summary}</p><dl><dt>Retrieved</dt><dd>{date(selected.retrievedAt)}</dd><dt>Query or retrieval</dt><dd><code>{selected.query}</code></dd></dl><SourceLink evidence={selected}/><h4>Retrieved data snapshot</h4><pre tabIndex={0} aria-label="Evidence data"><code>{JSON.stringify(selected.data, null, 2)}</code></pre></> : <p>No evidence records are available.</p>}</article></div>}
              {view === 'timeline' && <div className={styles.timeline}><h3>Events in the selected window</h3><p>Up to 30 relevant observations from bounded logs, traces, and configuration events. This is not a complete deployment history.</p>{result.timeline.length ? <ol>{result.timeline.map((item, index) => <li key={`${item.timestamp}-${index}`}><time dateTime={item.timestamp}>{date(item.timestamp)}</time><strong>{item.title}</strong><button type="button" onClick={() => inspect(item.evidenceId)}>Inspect source evidence</button></li>)}</ol> : <p>No timeline events were retrieved for this window.</p>}</div>}
            </section>}
          </div>
          <aside className={styles.sidebar}>
            <section className={styles.saved}><h2>Saved investigations</h2><p>Local evidence snapshots, retained for 30 days.</p>{saved.length ? <ul>{saved.map(item => <li key={item.id}><button type="button" onClick={() => void loadSaved(item.id)} disabled={busy}><strong>{item.question}</strong><span>{item.savedAt && date(item.savedAt)}</span><small>{labels[item.outcome]}</small></button></li>)}</ul> : <p className={styles.empty}>Save an investigation to return to its findings and evidence.</p>}</section>
            <section className={styles.boundaries}><h2>Workspace scope</h2><dl><dt>Environment</dt><dd>{simulated ? 'AWS simulation' : 'Local reference application'}</dd><dt>Service</dt><dd>Checkout</dd><dt>Analysis</dt><dd>Guided evidence rules</dd><dt>Model</dt><dd>{modelConfigured ? 'Bedrock configured' : 'Not connected'}</dd><dt>AWS telemetry</dt><dd>{simulated ? 'Simulated CloudWatch and X-Ray · us-east-1 · ACCOUNT_ID_PENDING' : 'Not connected'}</dd></dl><p>Telemetry is queried read-only. Investigation tools remain read-only. Approved simulated responses are available on the Incidents page.</p><Link to="/learn/operations-workspace/">Workspace guide</Link></section>
          </aside>
        </div>
      </>}
    </main>
  </Layout>;
}
