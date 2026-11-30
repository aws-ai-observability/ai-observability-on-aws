import React, {useEffect, useState} from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import styles from './styles.module.css';
import {best, liveCount, loadSnapshot, validCount} from './snapshot';

/**
 * "1,234 views" for a catalog entry or lesson, read from the hourly snapshot the deploy writes to
 * /data/page-views.json (scripts/page-views.py). One fetch per page, shared by every card. Shows
 * nothing until the snapshot has a number for the path, so a missing snapshot never shows "0".
 */

const format = new Intl.NumberFormat('en');

export default function ViewCount({path, className}: {path: string; className?: string}) {
  const url = useBaseUrl('/data/page-views.json');
  const [state, setState] = useState<{count: number; updatedAt: string; live: boolean} | null>(null);

  useEffect(() => {
    let active = true;
    loadSnapshot(url).then((data) => {
      const count = data?.views?.[path];
      if (active && data && validCount(count)) setState({count, updatedAt: data.updatedAt, live: false});
      if (!data || !(path in data.views)) return; // only counted pages
      liveCount(path).then((value) => {
        const merged = best(count, value);
        if (active && merged !== null && value !== null) {
          setState({count: merged, updatedAt: new Date().toISOString(), live: true});
        }
      });
    });
    return () => {
      active = false;
    };
  }, [url, path]);

  if (!state) return null;
  const label = `${format.format(state.count)} ${state.count === 1 ? 'view' : 'views'}`;
  return (
    <span
      className={`${styles.views}${className ? ' ' + className : ''}`}
      title={
        state.live
          ? 'Page views on this site, live (counts can take about two minutes to update).'
          : `Page views on this site. Updated ${new Date(state.updatedAt).toLocaleString()}; totals refresh hourly.`
      }
    >
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      {label}
    </span>
  );
}
