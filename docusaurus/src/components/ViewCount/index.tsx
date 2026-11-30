import React, {useEffect, useState} from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import styles from './styles.module.css';

/**
 * "1,234 views" for a catalog entry or lesson, read from the hourly snapshot the deploy writes to
 * /data/page-views.json (scripts/page-views.py). One fetch per page, shared by every card. Shows
 * nothing until the snapshot has a number for the path, so a missing snapshot never shows "0".
 */

type Snapshot = {updatedAt: string; views: Record<string, number | null>};

let snapshot: Promise<Snapshot | null> | null = null;

function loadSnapshot(url: string): Promise<Snapshot | null> {
  if (!snapshot) {
    snapshot = fetch(url, {cache: 'no-cache'})
      .then((r) => (r.ok ? (r.json() as Promise<Snapshot>) : null))
      .catch(() => null);
  }
  return snapshot;
}

const format = new Intl.NumberFormat('en');

export default function ViewCount({path, className}: {path: string; className?: string}) {
  const url = useBaseUrl('/data/page-views.json');
  const [state, setState] = useState<{count: number; updatedAt: string} | null>(null);

  useEffect(() => {
    let live = true;
    loadSnapshot(url).then((data) => {
      const count = data?.views?.[path];
      if (live && data && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
        setState({count, updatedAt: data.updatedAt});
      }
    });
    return () => {
      live = false;
    };
  }, [url, path]);

  if (!state) return null;
  const label = `${format.format(state.count)} ${state.count === 1 ? 'view' : 'views'}`;
  return (
    <span
      className={`${styles.views}${className ? ' ' + className : ''}`}
      title={`Page views on this site. Updated ${new Date(state.updatedAt).toLocaleString()}; totals refresh hourly.`}
    >
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      {label}
    </span>
  );
}
