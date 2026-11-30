import React from 'react';
import Link from '@docusaurus/Link';
import ViewCount from '@site/src/components/ViewCount';

const lessons = [
  {label: 'Understand', title: 'Read the foundations', to: '/learn/foundations/', detail: 'Learn the signals and the questions they answer.'},
  {label: 'Instrument', title: 'Run the OpenTelemetry lab', to: '/learn/instrumentation-lab/', detail: 'Connect two services, a Collector, traces, logs, and metrics.'},
  {label: 'Investigate', title: 'Work through an incident', to: '/learn/checkout-incident/', detail: 'Find a configuration failure and verify recovery with evidence.'},
];

export default function LearningJourney() {
  return <nav aria-label="Suggested learning sequence" className="learning-journey">
    {lessons.map(lesson => <Link key={lesson.to} to={lesson.to} className="journey-lesson">
      <span className="eyebrow">{lesson.label}</span><h3>{lesson.title}</h3><p>{lesson.detail}</p><ViewCount path={lesson.to}/>
    </Link>)}
  </nav>;
}
