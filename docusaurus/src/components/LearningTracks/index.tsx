import React from 'react';
import Link from '@docusaurus/Link';
import ViewCount from '@site/src/components/ViewCount';
import {learningTracks} from '@site/src/data/learningTracks';

export function TrackIcon({kind}: {kind: string}) {
  const paths: Record<string, React.ReactNode> = {
    signals: <path d="M3 12h4l3-7 4 14 3-9 2 2h2" />,
    nodes: <><rect x="3" y="9" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="m9 12 6-6m-6 6 6 6"/></>,
    chart: <><path d="M4 3v17h17M8 15l4-6 4 3 5-7"/></>,
    logs: <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></>,
    trace: <><path d="M4 5h10M8 12h12M11 19h6M8 5v7m3 0v7"/></>,
    layers: <><path d="m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5"/></>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/></>,
  };
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind] || paths.signals}</svg>;
}

export default function LearningTracks() {
  return <div className="learning-grid">{learningTracks.map(track =>
    <Link key={track.id} className="learning-card" to={track.to}>
      <span className="track-icon"><TrackIcon kind={track.icon}/></span>
      <span className="track-content"><span className="eyebrow">{track.label}</span><h3>{track.title}</h3><p>{track.description}</p><span className="track-topics">{track.topics.join(' / ')}</span><span className="track-footer"><span className="track-link">{track.linkLabel}</span><ViewCount path={track.to}/></span></span>
    </Link>
  )}</div>;
}
