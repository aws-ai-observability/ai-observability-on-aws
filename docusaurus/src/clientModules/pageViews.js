/**
 * Count a page view for catalog entries and learning lessons (see scripts/page-views.py).
 *
 * Docusaurus navigates client-side, so this runs on every route change, not only on full loads.
 * Only the production host counts: local builds, previews and the old-URL redirect pages never
 * add views. The pixel is the only request that increments; the cards read an hourly snapshot.
 */
import countedPages from '@site/src/data/counted-pages.json';

const HOST = 'aws-ai-observability.github.io';
const counted = new Set(countedPages);

function normalize(pathname) {
  return pathname.replace(/index\.html$/, '').replace(/\/?$/, '/');
}

export function onRouteDidUpdate({location, previousLocation}) {
  if (typeof window === 'undefined' || window.location.hostname !== HOST) return;
  const path = normalize(location.pathname);
  // A hash or query change on the same page is not a new view.
  if (previousLocation && normalize(previousLocation.pathname) === path) return;
  if (!counted.has(path)) return;
  const pixel = new Image();
  pixel.referrerPolicy = 'no-referrer';
  pixel.src = `https://hits.sh/${HOST}${path.slice(0, -1)}.svg`;
}
