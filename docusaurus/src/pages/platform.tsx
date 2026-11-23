import React,{useEffect,useState} from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import styles from './ai-workloads.module.css';
interface Report {
  environment:string;releaseId:string;startedAt:string;uptimeSeconds:number;ready:boolean;draining:boolean;activeRequests:number;
  storage:{status:string;files:number;bytes:number;freeBytes:number|null};
  limits:{maximumInflight:number;investigationsPerMinute:number;concurrentInvestigations:number;responseDeadlineMs:number;sourceResponseBytes:number;bodyBytes:number};
  sli:{windowMinutes:number;minimumSamples:number;eligibleRequests:number;serverErrors:number;availability:number|null;availabilityTarget:number;availabilityStatus:string;controlRequests:number;controlP95Ms:number|null;controlP95TargetMs:number;latencyStatus:string};
  process:{rssBytes:number;heapUsedBytes:number};abortedRequests:number;limitations:string[];
}
async function api(path:string,data?:unknown){
  const response=await fetch(`/api/ops${path}`,{method:data===undefined?'GET':'POST',credentials:'same-origin',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  if(!response.headers.get('content-type')?.includes('json'))throw new Error('Operations backend is unavailable.');const body=await response.json();if(!response.ok)throw new Error(body.error??'Request failed.');return body;
}
const mib=(value:number)=>`${(value/1048576).toFixed(1)} MiB`;
export default function PlatformWorkspace(){
  const[connection,setConnection]=useState<'checking'|'offline'|'signed-out'|'ready'>('checking');const[password,setPassword]=useState('');const[busy,setBusy]=useState(false);const[error,setError]=useState('');const[report,setReport]=useState<Report|null>(null);
  async function connect(){try{const session=await api('/session');if(!session.authenticated){setConnection('signed-out');setReport(null);return;}setReport(await api('/platform'));setConnection('ready');}catch(error){setConnection('offline');setError(error instanceof Error?error.message:'Connection failed.');}}
  useEffect(()=>{void connect();},[]);
  async function login(event:React.FormEvent){event.preventDefault();setBusy(true);setError('');const entered=password;setPassword('');try{await api('/login',{password:entered});await connect();}catch(error){setError(error instanceof Error?error.message:'Sign-in failed.');}finally{setBusy(false);}}
  return <Layout title="Platform health" description="Inspect local process readiness, bounded request metrics, storage health, and engineering SLO observations."><main className={styles.workspace}>
    <header className={`${styles.header} console-header`}><div><p className="eyebrow">Operations / Platform</p><h1>Know whether the platform is ready.</h1><p>Inspect process measurements, storage readiness, and enforced limits.</p></div><Link to="/learn/platform-operations/">Operating and recovery runbook</Link></header>
    <div role="alert">{error&&<p className={styles.error}>{error}</p>}</div>
    {connection==='checking'&&<p role="status">Checking the backend…</p>}
    {connection==='signed-out'&&<section className={styles.panel}><h2>Sign in to operations</h2><form onSubmit={event=>void login(event)}><label htmlFor="platform-password">Operator password</label><input id="platform-password" type="password" autoComplete="current-password" required maxLength={256} value={password} onChange={event=>setPassword(event.target.value)}/><button disabled={busy}>Sign in</button></form></section>}
    {connection==='offline'&&<section className={styles.panel}><h2>Connect the operations backend</h2><Link to="/learn/operations-workspace/">Workspace setup</Link><button type="button" onClick={()=>void connect()}>Retry connection</button></section>}
    {connection==='ready'&&report&&<>
      <p className={styles.scope}>Local single-operator backend · {report.environment} · Process measurements are real; workload fixtures remain simulated. Live production readiness has not been validated.</p>
      <section className={styles.metrics} aria-label="Readiness overview"><div><strong>{report.ready?'Ready':'Not ready'}</strong><span>{report.draining?'Draining active work':`Storage ${report.storage.status}`}</span></div><div><strong>{report.uptimeSeconds}s</strong><span>Process uptime · resets on restart</span></div><div><strong>{report.sli.eligibleRequests}</strong><span>Eligible API requests in this process window</span></div><div><strong>{report.sli.serverErrors}</strong><span>Observed API server errors</span></div></section>
      <button type="button" disabled={busy} onClick={()=>{setError('');void connect();}}>Refresh measurements</button>
      <div className={styles.columns}>
        <section className={styles.panel}><h2>Availability objective</h2><p><strong>{report.sli.availabilityStatus}</strong></p><p>Observed: {report.sli.availability===null?'No eligible samples':`${(report.sli.availability*100).toFixed(2)}%`}</p><p>Local target: {(report.sli.availabilityTarget*100).toFixed(1)}% over {report.sli.windowMinutes} minutes, with at least {report.sli.minimumSamples} samples.</p><p className={styles.caption}>Caller 4xx responses, health checks, authentication, and platform polling are excluded. This observation does not establish uptime or a production SLA.</p></section>
        <section className={styles.panel}><h2>Control API latency</h2><p><strong>{report.sli.latencyStatus}</strong></p><p>Observed p95: {report.sli.controlP95Ms===null?'No eligible samples':`${report.sli.controlP95Ms.toFixed(1)} ms`}</p><p>Local target: p95 ≤ {report.sli.controlP95TargetMs} ms · {report.sli.controlRequests} control requests.</p><p className={styles.caption}>Long investigation and response execution workflows are excluded. Measurements are process-local and bounded to 10,000 samples.</p></section>
        <section className={styles.panel}><h2>Storage and process</h2><dl><dt>Validated state files</dt><dd>{report.storage.files}</dd><dt>State size</dt><dd>{mib(report.storage.bytes)}</dd><dt>Available storage</dt><dd>{report.storage.freeBytes===null?'Unavailable':mib(report.storage.freeBytes)}</dd><dt>Resident memory</dt><dd>{mib(report.process.rssBytes)}</dd><dt>Active requests</dt><dd>{report.activeRequests}</dd><dt>Aborted requests</dt><dd>{report.abortedRequests}</dd></dl></section>
      </div>
      <section className={styles.panel}><h2>Release and enforced limits</h2><p>Release <code>{report.releaseId}</code> · started {new Date(report.startedAt).toLocaleString()}</p><div className={styles.table}><table><thead><tr><th>Control</th><th>Limit</th></tr></thead><tbody><tr><td>Concurrent API requests</td><td>{report.limits.maximumInflight}</td></tr><tr><td>Concurrent investigations</td><td>{report.limits.concurrentInvestigations}</td></tr><tr><td>Investigation starts</td><td>{report.limits.investigationsPerMinute} per minute</td></tr><tr><td>Simulated response execution deadline</td><td>{report.limits.responseDeadlineMs} ms</td></tr><tr><td>Request body / source response budget</td><td>{report.limits.bodyBytes} / {report.limits.sourceResponseBytes} bytes</td></tr></tbody></table></div><ul>{report.limitations.map(item=><li key={item}>{item}</li>)}</ul><p><Link to="/learn/platform-operations/">Review backup, restore, deletion, restart, and release procedures</Link></p></section>
    </>}
  </main></Layout>;
}
