import React, {useEffect, useState} from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import {useLocation} from '@docusaurus/router';
import {best, liveCount, loadSnapshot, validCount} from '@site/src/components/ViewCount/snapshot';
import styles from './styles.module.css';

/**
 * Cumulative page views across every counted catalog entry and lesson, from the hourly snapshot.
 * Hidden until the snapshot loads, so the homepage never shows a placeholder or a false zero.
 */

const format = new Intl.NumberFormat('en');

export type SiteViewTotals = {total: number; guides: number; lessons: number; updatedAt: string; live: boolean};

/** Cumulative views across all counted pages, or null until the snapshot loads. */
export function useSiteViews(): SiteViewTotals | null {
  const url = useBaseUrl('/data/page-views.json');
  const [state, setState] = useState<SiteViewTotals | null>(null);

  const {pathname} = useLocation();
  const [tick, setTick] = useState(0);

  // Refresh every 30 s while the tab is visible, as well as on every navigation.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((t) => t + 1);
    }, 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    loadSnapshot(url).then((data) => {
      if (!active || !data?.views) return;
      const entries = Object.entries(data.views);
      const totals = {
        guides: entries.filter(([p]) => p.startsWith('/solutions/')).length,
        lessons: entries.filter(([p]) => p.startsWith('/learn/')).length,
      };
      const sum = (values: Array<number | null>) => values.reduce<number>((t, v) => t + (v ?? 0), 0);
      const snapshotTotal = sum(entries.map(([, v]) => (validCount(v) ? v : null)));
      // Keep the last live total on screen while refreshing, instead of dropping back to the snapshot.
      setState((prev) => prev ?? {...totals, total: snapshotTotal, updatedAt: data.updatedAt, live: false});
      // Live layer: after the page has settled, read every counted page (shared, 6 at a time).
      const start = () =>
        Promise.all(entries.map(([path, v]) => liveCount(path).then((value) => best(v, value)))).then((values) => {
          if (active) {
            const total = sum(values);
            setState((prev) => ({...totals, total: Math.max(total, prev?.total ?? 0), updatedAt: new Date().toISOString(), live: true}));
          }
        });
      const idle = (window as Window & {requestIdleCallback?: (cb: () => void) => number}).requestIdleCallback;
      if (tick > 0) start();
      else if (idle) idle(start);
      else setTimeout(start, 1500);
    });
    return () => {
      active = false;
    };
  }, [url, pathname, tick]);
  return state;
}

export function viewsTitle(updatedAt: string, live = false): string {
  return live
    ? 'Page views on this site, live (updates within seconds).'
    : `Page views on this site. Updated ${new Date(updatedAt).toLocaleString()}; totals refresh hourly.`;
}

export default function SiteViews({className, inline = false}: {className?: string; inline?: boolean}) {
  const state = useSiteViews();
  if (!state) return null;
  const Tag = inline ? 'span' : 'p';
  return (
    <Tag
      className={`${styles.siteViews}${inline ? ' ' + styles.inline : ''}${className ? ' ' + className : ''}`}
      title={viewsTitle(state.updatedAt, state.live)}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <strong>{format.format(state.total)}</strong>
      <span>
        {state.total === 1 ? 'page view' : 'page views'} across {state.guides} AWS guides and {state.lessons} lessons
      </span>
    </Tag>
  );
}
