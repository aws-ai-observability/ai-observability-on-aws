import React, {useEffect} from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import LearningTracks from '@site/src/components/LearningTracks';
import LearningJourney from '@site/src/components/LearningJourney';
import SignalExplorer from '@site/src/components/SignalExplorer';
import SiteViews from '@site/src/components/SiteViews';
import styles from './home.module.css';

export default function Home() {
  const catalogUrl = useBaseUrl('/solutions/');
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // Preserve bookmarked catalog searches from the former homepage.
    if (params.has('q') || params.has('workload')) window.location.replace(`${catalogUrl}${window.location.search}`);
  }, [catalogUrl]);

  return <Layout title="From telemetry to understanding" description="Learn observability and OpenTelemetry. Explore AWS implementation guides and evidence-led AIOps workflows.">
    <main>
      <section className={styles.hero}>
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <p className={styles.heroEyebrow}><span/> OBSERVABILITY / OPENTELEMETRY / AIOPS</p>
            <h1>See the signals.<br/>Understand the system.<br/><em>Know what comes next.</em></h1>
            <p className={styles.heroDescription}>Build a clear picture of your systems. Learn the foundations, connect your telemetry, and bring AI into the way you investigate.</p>
            <div className={styles.actions}><Link className={styles.primaryButton} to="/learn/foundations/">Start with the foundations</Link><Link className={styles.secondaryButton} to="/solutions/">Explore AWS solutions</Link></div>
            <div className={styles.heroFootnote}>From your first trace to your next incident.</div>
          </div>
          <div className={styles.heroVisual}><SignalExplorer/></div>
        </div>
        <div className={styles.heroViews}><SiteViews inline className={styles.heroViewsCount}/></div>
        <div className={styles.heroBottom}><span>BUILD UNDERSTANDING ACROSS THE STACK</span><div><span>OpenTelemetry</span><span>Amazon CloudWatch</span><span>Prometheus</span><span>Grafana</span></div></div>
      </section>

      <section className={`site-section ${styles.intro}`} aria-labelledby="approach-title">
        <div><p className="eyebrow">A connected way to learn</p><h2 id="approach-title">Good operations begin<br/>with good questions.</h2></div>
        <p>What changed? Who is affected? Where did the request fail? Move from isolated dashboards to an understanding of how your system behaves—and the evidence behind it.</p>
      </section>

      <section className="site-section" aria-labelledby="tracks-title">
        <div className="section-heading"><div><p className="eyebrow">Your learning paths</p><h2 id="tracks-title">Build from the foundations.</h2><p>Follow the essentials, or go straight to the subject you need.</p></div><Link className="text-link" to="/learn/">Explore all tracks</Link></div>
        <LearningTracks/>
      </section>

      <section className={`site-section ${styles.otelSection}`} aria-labelledby="otel-title">
        <div><p className="eyebrow">The connective tissue</p><h2 id="otel-title">One language<br/>for your telemetry.</h2><p>OpenTelemetry gives your applications a common way to produce and move telemetry. Understand the pipeline before choosing where the data lives.</p><Link className="text-link" to="/learn/foundations/#where-opentelemetry-fits">Understand OpenTelemetry</Link></div>
        <div className={styles.pipeline} aria-label="Telemetry flows from application instrumentation through a Collector to an observability backend">
          <div><span className={styles.pipelineSymbol}>&lt;/&gt;</span><span><strong>Your application</strong><small>Instrumentation & context</small></span></div>
          <span className={styles.pipelineWire}>OTLP</span>
          <div><span className={styles.pipelineSymbol}>⎇</span><span><strong>OpenTelemetry Collector</strong><small>Receive · Process · Export</small></span></div>
          <span className={styles.pipelineWire}>TELEMETRY</span>
          <div><span className={styles.pipelineSymbol}>▥</span><span><strong>Your observability backend</strong><small>Store · Query · Investigate</small></span></div>
        </div>
      </section>

      <section className="site-section" aria-labelledby="practice-title"><div className="section-heading"><div><p className="eyebrow">Put your understanding to work</p><h2 id="practice-title">Follow a request. Investigate a failure.</h2><p>Build connected telemetry, introduce a configuration change, and verify recovery.</p></div><Link className="text-link" to="/learn/glossary/">Keep the glossary close</Link></div><LearningJourney/></section>

      <section className="site-section" aria-labelledby="ai-title">
        <div className="section-heading"><div><p className="eyebrow">Bring AI into the picture</p><h2 id="ai-title">Two perspectives. One clearer system.</h2><p>Understand how AI helps operations, and how to observe AI itself.</p></div></div>
        <div className={styles.aiGrid}>
          <Link className={styles.aiCard} to="/solutions/cw-omni-guide/"><span className="eyebrow">AI for observability</span><h3>Investigate with context.</h3><p>Explore AI-assisted analysis, connected telemetry, and evidence-led investigation workflows on AWS.</p><span className="text-link">Explore AIOps guidance</span></Link>
          <Link className={styles.aiCard} to="/solutions/genai-observability/"><span className="eyebrow">Observability for AI</span><h3>Understand your AI workloads.</h3><p>Follow model calls and agent behavior. Make sense of latency, token usage, errors, and cost.</p><span className="text-link">Explore AI workload monitoring</span></Link>
        </div>
      </section>

      <section className={`site-section ${styles.closing}`}><div><p className="eyebrow">Start small. Connect the dots.</p><h2>Your next insight starts<br/>with the right foundation.</h2></div><Link className={styles.darkButton} to="/learn/foundations/">Begin learning</Link></section>
    </main>
  </Layout>;
}
