import React, {useEffect, useState} from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import {loadSnapshot, validCount} from '@site/src/components/ViewCount/snapshot';
import styles from './styles.module.css';

/**
 * Cumulative page views across every counted catalog entry and lesson, from the hourly snapshot.
 * Hidden until the snapshot loads, so the homepage never shows a placeholder or a false zero.
 */

const format = new Intl.NumberFormat('en');

export type SiteViewTotals = {total: number; guides: number; lessons: number; updatedAt: string};

/** Cumulative views across all counted pages, or null until the snapshot loads. */
export function useSiteViews(): SiteViewTotals | null {
  const url = useBaseUrl('/data/page-views.json');
  const [state, setState] = useState<SiteViewTotals | null>(null);

  useEffect(() => {
    let live = true;
    loadSnapshot(url).then((data) => {
      if (!live || !data?.views) return;
      const entries = Object.entries(data.views);
      setState({
        total: entries.reduce((sum, [, v]) => sum + (validCount(v) ? v : 0), 0),
        guides: entries.filter(([p]) => p.startsWith('/solutions/')).length,
        lessons: entries.filter(([p]) => p.startsWith('/learn/')).length,
        updatedAt: data.updatedAt,
      });
    });
    return () => {
      live = false;
    };
  }, [url]);

  return state;
}

export function viewsTitle(updatedAt: string): string {
  return `Page views on this site. Updated ${new Date(updatedAt).toLocaleString()}; totals refresh hourly.`;
}

export default function SiteViews({className, inline = false}: {className?: string; inline?: boolean}) {
  const state = useSiteViews();
  if (!state) return null;
  const Tag = inline ? 'span' : 'p';
  return (
    <Tag
      className={`${styles.siteViews}${inline ? ' ' + styles.inline : ''}${className ? ' ' + className : ''}`}
      title={viewsTitle(state.updatedAt)}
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
