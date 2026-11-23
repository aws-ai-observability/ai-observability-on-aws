import React from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import LearningTracks from '@site/src/components/LearningTracks';
import LearningJourney from '@site/src/components/LearningJourney';

export default function Learn() {
  return <Layout title="Learn observability" description="Learn observability, OpenTelemetry, metrics, logs, tracing, Kubernetes, and SRE. Start with the foundations and explore AWS guides.">
    <main className="site-section learn-page">
      <header className="learn-header"><p className="eyebrow">The learning hub</p><h1>Understand the fundamentals.<br/>Connect them in practice.</h1><p>Begin with the signals, understand the pipeline, and build the confidence to investigate real systems.</p></header>
      <section className="foundations-feature" aria-labelledby="start-title"><div><span className="eyebrow">New to observability? Start here.</span><h2 id="start-title">From signals to understanding</h2><p>Learn what each signal tells you, where OpenTelemetry fits, and how to work through an incident with evidence.</p><div className="lesson-meta"><span>Foundations</span><span>No prerequisites</span><span>Reading + interactive example</span></div></div><Link className="button button--primary" to="/learn/foundations/">Read the first lesson</Link></section>
      <section className="learning-sequence" aria-labelledby="sequence-title"><div className="section-heading"><div><p className="eyebrow">From concepts to evidence</p><h2 id="sequence-title">A path you can put into practice.</h2><p>Read, instrument, then investigate the same reference application.</p></div><Link className="text-link" to="/learn/glossary/">Open the glossary</Link></div><LearningJourney/></section>
      <section aria-labelledby="learn-tracks"><div className="section-heading"><div><p className="eyebrow">Choose your subject</p><h2 id="learn-tracks">Seven paths into the system.</h2><p>Each path starts with a published lesson or implementation guide.</p></div></div><LearningTracks/></section>
      <aside className="learn-note"><h2>Learn concepts. Apply them on AWS.</h2><p>Start with vendor-neutral foundations, then use the AWS solutions catalog for service-specific setup, deployment instructions, and troubleshooting.</p><Link className="text-link" to="/solutions/">Browse AWS solutions</Link></aside>
    </main>
  </Layout>;
}
