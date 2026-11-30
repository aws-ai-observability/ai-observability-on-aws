/** The hourly page-view snapshot (scripts/page-views.py), fetched once per page and shared. */

export type Snapshot = {updatedAt: string; views: Record<string, number | null>};

let pending: Promise<Snapshot | null> | null = null;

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
