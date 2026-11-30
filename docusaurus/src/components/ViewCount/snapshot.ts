/**
 * Page-view counts, in two layers (scripts/page-views.py has the counting side):
 *
 * 1. The hourly snapshot, /data/page-views.json: same origin, loads at once, used for first paint.
 * 2. Live counts per page from Shields, which reads the hits.sh API server-side (that API sends
 *    no CORS header). Shields caches by full URL for at least 2 minutes, so each request carries
 *    a parameter that changes every LIVE_WINDOW_MS: counts are at most that old, while repeat
 *    renders inside one window share a single request. Shields never requests the counting pixel,
 *    so reading a count can never add a view.
 *
 * A live value only ever raises a count: a stale answer never makes a number go backwards.
 */

export type Snapshot = {updatedAt: string; views: Record<string, number | null>};

const HOST = 'aws-ai-observability.github.io';
const LIVE_CACHE_SECONDS = '120'; // Shields' minimum for dynamic badges
export const LIVE_WINDOW_MS = 15_000;
const LIVE_CONCURRENCY = 6;

let pending: Promise<Snapshot | null> | null = null;
const live = new Map<string, {slot: number; value: Promise<number | null>}>();
let queue: Array<() => void> = [];
let running = 0;

export function loadSnapshot(url: string): Promise<Snapshot | null> {
  if (!pending) {
    pending = fetch(url, {cache: 'no-cache'})
      .then((r) => (r.ok ? (r.json() as Promise<Snapshot>) : null))
      .catch(() => null);
  }
  return pending;
}

export function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          running -= 1;
          queue.shift()?.();
        });
    };
    if (running < LIVE_CONCURRENCY) run();
    else queue.push(run);
  });
}

async function fetchLive(path: string, slot: number): Promise<number | null> {
  const url = new URL('https://img.shields.io/badge/dynamic/json');
  url.search = new URLSearchParams({
    url: `https://hits.sh/api/urns/${HOST}${path.replace(/\/$/, '')}`,
    query: '$.total',
    label: 'views',
    cacheSeconds: LIVE_CACHE_SECONDS,
    v: String(slot), // a new URL each window, so Shields reads hits.sh again
  }).toString();
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
    const match = svg.documentElement.getAttribute('aria-label')?.match(/^views: (\d+)$/);
    const count = match ? Number(match[1]) : NaN;
    return validCount(count) ? count : null; // "resource not found": no views recorded yet
  } catch {
    return null;
  }
}

/** The live count of one page (at most LIVE_WINDOW_MS old), or null when it cannot be read. */
export function liveCount(path: string): Promise<number | null> {
  const slot = Math.floor(Date.now() / LIVE_WINDOW_MS);
  const cached = live.get(path);
  if (cached && cached.slot === slot) return cached.value;
  const value = schedule(() => fetchLive(path, slot));
  live.set(path, {slot, value});
  return value;
}

/** The larger of the snapshot and live values: live data only raises a count. */
export function best(snapshotValue: number | null | undefined, liveValue: number | null): number | null {
  const s = validCount(snapshotValue) ? snapshotValue : null;
  if (liveValue === null) return s;
  return s === null ? liveValue : Math.max(s, liveValue);
}
