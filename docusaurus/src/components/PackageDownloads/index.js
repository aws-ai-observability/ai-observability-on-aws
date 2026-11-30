import React, {useEffect, useState} from 'react';
import styles from './styles.module.css';

/**
 * Live download counts for a package published to npm and PyPI.
 *
 * Fetched in the browser on page load, so the static site shows current numbers
 * without a rebuild. Both APIs allow cross-origin requests from the site:
 *
 * - npm: api.npmjs.org point counts, from the first publish date through
 *   yesterday UTC (npm publishes a day's counts once the day is over).
 * - PyPI: the cumulative total on the Pepy badge. pypistats.org would be
 *   finer-grained but sends no CORS header, so a browser cannot read it.
 */

function yesterdayUtc() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function npmDownloads(pkg, since) {
  const end = yesterdayUtc();
  if (end < since) return {pending: true};
  const url = `https://api.npmjs.org/downloads/point/${since}:${end}/${encodeURIComponent(pkg)}`;
  const response = await fetch(url);
  // A package published in the last day or two has no counts yet: npm answers 404.
  if (response.status === 404) return {pending: true};
  if (!response.ok) throw new Error(`npm API: HTTP ${response.status}`);
  const {downloads} = await response.json();
  return {value: downloads.toLocaleString()};
}

async function pypiDownloads(pkg) {
  const response = await fetch(`https://api.pepy.tech/badge/${encodeURIComponent(pkg)}`);
  if (!response.ok) throw new Error(`Pepy: HTTP ${response.status}`);
  const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
  const counts = [...svg.querySelectorAll('text')]
    .map((node) => node.textContent.trim())
    .filter((text) => /^\d+(?:,\d{3})*(?:\.\d+)?\s*[kmb]?$/i.test(text));
  if (!counts.length) throw new Error('Pepy: no count in badge');
  return {value: counts.at(-1)};
}

function useCount(load) {
  const [state, setState] = useState({loading: true});
  useEffect(() => {
    let live = true;
    load()
      .then((result) => live && setState(result))
      .catch((error) => live && setState({error: error.message}));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

function Stat({label, href, state, pendingText}) {
  let value = '…';
  let note = null;
  if (state.error) {
    value = '—';
    note = 'Unavailable right now';
  } else if (state.pending) {
    value = 'New';
    note = pendingText;
  } else if (!state.loading) {
    value = state.value;
  }
  return (
    <a className={styles.stat} href={href} title={state.error || undefined}>
      <span className={styles.value}>{value}</span>
      <span className={styles.label}>{label}</span>
      {note && <span className={styles.note}>{note}</span>}
    </a>
  );
}

export default function PackageDownloads({npm, pypi, npmSince}) {
  const npmState = useCount(() => npmDownloads(npm, npmSince));
  const pypiState = useCount(() => pypiDownloads(pypi));
  return (
    <div className={styles.container}>
      <div className={styles.stats}>
        <Stat
          label="PyPI downloads"
          href={`https://pypi.org/project/${pypi}/`}
          state={pypiState}
        />
        <Stat
          label="npm downloads"
          href={`https://www.npmjs.com/package/${npm}`}
          state={npmState}
          pendingText="Counts appear a day after publishing"
        />
      </div>
      <p className={styles.source}>
        Live from <a href="https://pepy.tech/">pepy.tech</a> (PyPI, all time) and the{' '}
        <a href="https://github.com/npm/registry/blob/main/docs/download-counts.md">npm download API</a>{' '}
        (since {npmSince}).
      </p>
    </div>
  );
}
