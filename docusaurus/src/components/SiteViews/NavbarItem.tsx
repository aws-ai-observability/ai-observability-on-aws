import React from 'react';
import {useSiteViews, viewsTitle} from './index';
import styles from './styles.module.css';

const format = new Intl.NumberFormat('en');

/** Navbar item `custom-siteViews`: total page views, compact. Hidden until the snapshot loads. */
export default function SiteViewsNavbarItem({mobile}: {mobile?: boolean}) {
  const state = useSiteViews();
  if (!state) return null;
  const content = (
    <>
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span>
        <strong className={styles.navCount}>{format.format(state.total)}</strong> total views
      </span>
    </>
  );
  if (mobile) {
    return (
      <li className="menu__list-item">
        <span className={`menu__link ${styles.navItem}`} title={viewsTitle(state.updatedAt, state.live)}>{content}</span>
      </li>
    );
  }
  return (
    <span className={`navbar__item ${styles.navItem}`} title={viewsTitle(state.updatedAt, state.live)}>
      {content}
    </span>
  );
}
