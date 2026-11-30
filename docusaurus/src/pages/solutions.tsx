import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import ViewCount from '@site/src/components/ViewCount';
import useBaseUrl from '@docusaurus/useBaseUrl';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import styles from './solutions.module.css';

interface Solution {
  name: string;
  slug: string;
  description: string;
  workload_type: string[];
  signals: string[];
  status: 'active' | 'deprecated' | 'preview' | 'needs-refresh';
  last_validated?: string;
  content_type?: 'solution' | 'guide';
  // Solution-only fields — guides legitimately omit these.
  compute_platform?: string[];
  backends?: string[];
  instrumentation?: string;
  time_to_value_minutes?: number;
  iac_available?: string[];
  // Free-text search terms appended to the haystack (aliases, covered products).
  search_keywords?: string[];
}

interface TaxonomyItem {
  id: string;
  label: string;
  icon?: string;
  color?: string;
}

interface RawTaxonomy {
  workload_types: TaxonomyItem[];
  compute_platforms: TaxonomyItem[];
  backends: TaxonomyItem[];
  instrumentation: TaxonomyItem[];
  signals: TaxonomyItem[];
}

interface Catalog {
  generated_at: string;
  schema_version: string;
  solutions: Solution[];
  taxonomy: RawTaxonomy;
}

// Monochrome line icons (24x24, stroke-based) used instead of emoji so the
// catalog reads as a product UI. Keyed by taxonomy id; unknown ids get no icon.
const ICON_PATHS: Record<string, string> = {
  // Workloads
  'ai-ml': 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM9 9h6v6H9z',
  compute: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  applications: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  'data-streaming': 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  security: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM9 12l2 2 4-4',
  network: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z',
  operations: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  // Misc
  filter: 'M3 4h18l-7 8.5V19l-4 2v-8.5z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  alert: 'M12 3l10 18H2zM12 10v4M12 17h.01',
};

function Icon({ name, className }: { name: string; className?: string }): React.ReactElement | null {
  const d = ICON_PATHS[name];
  if (!d) return null;
  return (
    <svg className={className} viewBox="0 0 24 24" width="16" height="16" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

// Human-friendly synonyms so search "just works" without users knowing our taxonomy.
// Keyed by tag value; the matching text is appended to that entry's search haystack.
// Extend this whenever a taxonomy value is added, renamed, or retired.
const SEARCH_SYNONYMS: Record<string, string> = {
  // Backends
  cloudwatch: 'cw cloud watch',
  amp: 'prometheus managed prometheus',
  amg: 'grafana managed grafana',
  xray: 'x-ray tracing',
  opensearch: 'elasticsearch search',
  // Instrumentation
  otel: 'opentelemetry open telemetry',
  adot: 'opentelemetry distro',
  cwagent: 'cloudwatch agent',
  prometheus: 'promql scrape exporter',
  // Compute platforms
  eks: 'kubernetes k8s elastic kubernetes',
  ecs: 'elastic container service containers',
  ec2: 'virtual machine vm instance instances',
  fargate: 'serverless containers',
  lambda: 'serverless function functions',
  sagemaker: 'machine learning ml training inference',
  // Workload groups. These carry only DOMAIN-level vocabulary that describes
  // the whole group. Specific technologies must not go here: putting
  // "kubernetes" on `compute` made every compute entry match it, so searching
  // kubernetes returned EC2 NGINX. Product-specific words come from
  // compute_platform, name, and description, which are per-entry and precise.
  compute: 'infrastructure nodes hosts instances workloads',
  'data-streaming': 'data tier datastore persistence database messaging streaming',
  security: 'compliance audit forensics governance',
  network: 'networking traffic vpc dns latency connectivity',
  operations: 'cloudops operational governance audit trail compliance patching landing zone accounts',
  applications: 'application apm services service code runtime',
  'ai-ml': 'ai ml machine learning genai llm model models agents inference',
};

const UI_STRINGS: Record<string, Record<string, string>> = {
  en: {
    pageTitle: 'Solutions Catalog',
    pageDescription: 'Discover pre-built AWS Observability solutions',
    headerTitle: 'Solutions Catalog',
    headerSubtitle: 'Pre-built observability solutions for common AWS workloads.',
    searchPlaceholder: 'Search anything: "kubernetes", "grafana", "tracing", "kafka"...',
    searchLabel: 'Search solutions',
    filterLabel: 'Filter by workload',
    clearButton: '✕ Clear',
    loading: 'Loading solutions...',
    errorPrefix: 'Error loading solutions:',
    noResults: 'No solutions match',
    noResultsHint: 'Try fewer words, or clear the workload filter.',
    needsRefresh: 'Needs refresh',
    needsRefreshTitle: 'Recommendation is behind current AWS guidance; rework pending',
    guide: 'Guide',
    solution: 'Solution',
    updated: 'Updated',
    previous: 'Previous',
    next: 'Next',
    page: 'Page',
    of: 'of',
    showing: 'Showing',
    solutions: 'solutions',
  },
  ja: {
    pageTitle: 'ソリューションカタログ',
    pageDescription: 'AWS オブザーバビリティソリューションを見つける',
    headerTitle: 'ソリューションカタログ',
    headerSubtitle: '一般的な AWS ワークロード向けのオブザーバビリティソリューション',
    searchPlaceholder: '検索: "kubernetes", "grafana", "tracing", "kafka"...',
    searchLabel: 'ソリューションを検索',
    filterLabel: 'ワークロードでフィルター',
    clearButton: '✕ クリア',
    loading: 'ソリューションを読み込み中...',
    errorPrefix: 'ソリューションの読み込みエラー：',
    noResults: '一致するソリューションがありません',
    noResultsHint: 'キーワードを減らすか、ワークロードフィルターをクリアしてください。',
    needsRefresh: '要更新',
    needsRefreshTitle: '推奨事項が現在の AWS ガイダンスより古くなっています。更新予定',
    guide: 'ガイド',
    solution: 'ソリューション',
    updated: '更新日',
    previous: '← 前へ',
    next: '次へ →',
    page: 'ページ',
    of: '/',
    showing: '表示中',
    solutions: 'ソリューション',
  },
};

/** Everything searchable about a solution, flattened into one lowercase haystack.
 *  All list fields are guarded: guide entries omit compute_platform, backends,
 *  instrumentation, and iac_available. */
function buildHaystack(sol: Solution): string {
  const backends = sol.backends ?? [];
  const platforms = sol.compute_platform ?? [];
  const instrumentation = sol.instrumentation ?? '';

  const parts: string[] = [
    sol.name,
    sol.description,
    sol.slug.replace(/-/g, ' '),
    ...(sol.workload_type ?? []),
    ...platforms,
    ...backends,
    ...(sol.signals ?? []),
    instrumentation,
    ...(sol.iac_available ?? []),
    sol.content_type || '',
    sol.status === 'needs-refresh' ? 'needs refresh rework outdated' : '',
    ...(sol.search_keywords ?? []),
  ];
  // Expand synonyms so "grafana" finds AMG entries, "kubernetes" finds EKS, etc.
  // Workload groups are included because consolidating the chips retired words
  // like "kubernetes" and "messaging" that users still search for.
  for (const term of [
    ...(sol.workload_type ?? []),
    ...backends,
    ...platforms,
    instrumentation,
  ]) {
    if (SEARCH_SYNONYMS[term]) parts.push(SEARCH_SYNONYMS[term]);
  }
  return parts.join(' ').toLowerCase();
}

function getInitialWorkloads(): string[] {
  if (typeof window === 'undefined') return [];
  const params = new URLSearchParams(window.location.search);
  return (params.get('workload') || '').split(',').filter(Boolean);
}

function getInitialSearch(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('q') || '';
}

function syncUrl(workloads: string[], search: string): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams();
  if (workloads.length > 0) params.set('workload', workloads.join(','));
  if (search) params.set('q', search);
  const newUrl = params.toString()
    ? `${window.location.pathname}?${params.toString()}`
    : window.location.pathname;
  window.history.replaceState(null, '', newUrl);
}

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

const PAGE_SIZE = 9;

/** Render "2026-07-15" as "Jul 2026". Parsed as UTC to avoid a local-timezone
 *  shift moving the date back a day west of Greenwich. */
function formatValidated(raw: string, dateLocale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return raw;
  const [, year, month, day] = match;
  const dt = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toLocaleDateString(dateLocale, {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export default function SolutionsPage(): React.ReactElement {
  const {i18n: {currentLocale}} = useDocusaurusContext();

  const catalogFile = currentLocale === 'ja' ? '/catalog.ja.json' : '/catalog.json';
  const catalogUrl = useBaseUrl(catalogFile);

  const t = UI_STRINGS[currentLocale] || UI_STRINGS.en;
  const dateLocale = currentLocale === 'ja' ? 'ja-JP' : 'en-US';

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [workloads, setWorkloads] = useState<string[]>(getInitialWorkloads);
  const [searchText, setSearchText] = useState<string>(getInitialSearch);
  const [page, setPage] = useState(0);

  const debouncedSearch = useDebounce(searchText, 200);

  // Any filter change puts you back on the first page.
  useEffect(() => {
    setPage(0);
  }, [workloads, debouncedSearch]);

  useEffect(() => {
    if (!catalogUrl) return;
    fetch(catalogUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load catalog: ${res.status}`);
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('json')) {
          throw new Error(`Expected JSON but got ${contentType}. URL: ${catalogUrl}`);
        }
        return res.json();
      })
      .then((data: Catalog) => {
        setCatalog(data);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [catalogUrl]);

  useEffect(() => {
    syncUrl(workloads, debouncedSearch);
  }, [workloads, debouncedSearch]);

  const toggleWorkload = useCallback((id: string) => {
    setWorkloads((prev) =>
      prev.includes(id) ? prev.filter((w) => w !== id) : [...prev, id],
    );
  }, []);

  // Precompute haystacks once per catalog load.
  const haystacks = useMemo(() => {
    if (!catalog) return new Map<string, string>();
    return new Map(catalog.solutions.map((sol) => [sol.slug, buildHaystack(sol)]));
  }, [catalog]);

  const filteredSolutions = useMemo(() => {
    if (!catalog) return [];
    const terms = debouncedSearch.toLowerCase().split(/\s+/).filter(Boolean);

    return catalog.solutions.filter((sol) => {
      // Workload chips: OR within the row.
      if (workloads.length > 0) {
        const hasWorkload = workloads.some((w) => (sol.workload_type ?? []).includes(w));
        if (!hasWorkload) return false;
      }
      // Search: every term must match somewhere in the metadata.
      if (terms.length > 0) {
        const haystack = haystacks.get(sol.slug) || '';
        if (!terms.every((t) => haystack.includes(t))) return false;
      }
      return true;
    });
  }, [catalog, workloads, debouncedSearch, haystacks]);

  const pageCount = Math.ceil(filteredSolutions.length / PAGE_SIZE);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  const pagedSolutions = filteredSolutions.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE,
  );

  if (loading) {
    return (
      <Layout title={t.pageTitle} description={t.pageDescription}>
        <div className={styles.container}>
          <p>{t.loading}</p>
        </div>
      </Layout>
    );
  }

  if (error) {
    return (
      <Layout title={t.pageTitle} description={t.pageDescription}>
        <div className={styles.container}>
          <p>{t.errorPrefix} {error}</p>
        </div>
      </Layout>
    );
  }

  const workloadTypes = catalog!.taxonomy.workload_types || [];
  const totalCount = catalog!.solutions.length;
  const signalLabels = new Map(
    (catalog!.taxonomy.signals || []).map((s) => [s.id, s.label] as [string, string]),
  );

  // Only render a chip that can actually return something. A taxonomy value may
  // be approved before its content is written (Operations was), and a chip that
  // yields an empty grid reads as a broken filter rather than an empty category.
  // Counting from the data means the chip appears the moment the first entry
  // lands, with no second change required here.
  const workloadCounts = new Map<string, number>();
  for (const sol of catalog!.solutions) {
    for (const w of sol.workload_type ?? []) {
      workloadCounts.set(w, (workloadCounts.get(w) ?? 0) + 1);
    }
  }
  const visibleWorkloads = workloadTypes.filter(
    (item) => (workloadCounts.get(item.id) ?? 0) > 0,
  );

  return (
    <Layout title={t.pageTitle} description={t.pageDescription}>
      <main className={styles.page}>
        <header className={styles.header}>
          <div className={styles.headerInner}>
          <div className={styles.headerText}>
          <h1 className={styles.title}>{t.headerTitle}</h1>
          <p className={styles.subtitle}>
            {t.headerSubtitle}
          </p>
          </div>
        {/* Search — the primary tool. Matches names, descriptions, backends,
            platforms, instrumentation, and common synonyms. */}
        <div className={styles.searchBar}>
          <input
            type="search"
            className={styles.searchInput}
            placeholder={t.searchPlaceholder}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            aria-label={t.searchLabel}
          />
        </div>

          </div>
        </header>

        <div className={styles.container}>
        <div className={styles.controls}>
        {/* One filter question: what are you running? */}
        <div className={styles.filters}>
          <span className={styles.filterLabel}><Icon name="filter" className={styles.filterLabelIcon} />{t.filterLabel}</span>
          <div className={styles.filterGroup} role="group" aria-label={t.filterLabel}>
            {visibleWorkloads.map((item) => {
              const isActive = workloads.includes(item.id);
              return (
                <button
                  key={item.id}
                  className={`${styles.filterChip} ${isActive ? styles.filterChipActive : ''}`}
                  onClick={() => toggleWorkload(item.id)}
                  aria-pressed={isActive}
                  type="button"
                >
                  <Icon name={item.id} className={styles.chipIcon} />{item.label}
                </button>
              );
            })}
            {(workloads.length > 0 || searchText) && (
              <button
                className={styles.filterChip}
                onClick={() => { setWorkloads([]); setSearchText(''); }}
                type="button"
              >
                {t.clearButton}
              </button>
            )}
          </div>
        </div>

        </div>

        <p className={styles.resultsCount} role="status" aria-live="polite">
          {filteredSolutions.length > PAGE_SIZE
            ? `${t.showing} ${currentPage * PAGE_SIZE + 1}–${currentPage * PAGE_SIZE + pagedSolutions.length} ${t.of} ${filteredSolutions.length} ${t.solutions}`
            : `${t.showing} ${filteredSolutions.length} ${t.of} ${totalCount} ${t.solutions}`}
        </p>

        {filteredSolutions.length === 0 ? (
          <div className={styles.emptyState}>
            <div className={styles.emptyStateIcon}><Icon name="search" /></div>
            <p className={styles.emptyStateText}>{t.noResults}</p>
            <p className={styles.emptyStateHint}>{t.noResultsHint}</p>
          </div>
        ) : (
          <>
            <div className={styles.grid}>
              {pagedSolutions.map((sol) => (
              <Link
                key={sol.slug}
                to={`/solutions/${sol.slug}/`}
                className={`${styles.card} ${sol.status === 'deprecated' ? styles.deprecated : ''}`}
              >
                <div className={styles.cardHeader}>
                  <h3 className={styles.cardName}>
                    {sol.status === 'deprecated' && <Icon name="alert" className={styles.deprecatedIcon} />}
                    {sol.name}
                  </h3>
                  <div className={styles.cardBadges}>
                    {/* Sets expectations before the click. These entries stay
                        published because the topics matter and the URLs are
                        live; the badge is what stops them reading as current. */}
                    {sol.status === 'needs-refresh' && (
                      <span className={styles.needsRefresh} title={t.needsRefreshTitle}>
                        {t.needsRefresh}
                      </span>
                    )}
                    {sol.content_type && (
                      <span className={`${styles.typeTag} ${sol.content_type === 'guide' ? styles.typeGuide : styles.typeSolution}`}>
                        {sol.content_type === 'guide' ? t.guide : t.solution}
                      </span>
                    )}
                  </div>
                </div>

                <p className={styles.cardDescription}>{sol.description}</p>

                <div className={styles.cardMeta}>
                  <span className={styles.signals} aria-label="Signals">
                    {(sol.signals ?? []).map((sig) => (
                      <span key={sig} className={`${styles.signalTag} ${styles['signal_' + sig] ?? ''}`}>{signalLabels.get(sig) ?? sig}</span>
                    ))}
                  </span>

                  {(sol.backends ?? []).map((backend) => (
                    <span key={backend} className={styles.backendPill}>{backend}</span>
                  ))}

                  {sol.instrumentation && (
                    <span className={styles.instrumentationBadge}>{sol.instrumentation}</span>
                  )}

                  {typeof sol.time_to_value_minutes === 'number' && (
                    <span className={styles.timeToValue}>
                      <Icon name="clock" className={styles.metaIcon} />{sol.time_to_value_minutes} min
                    </span>
                  )}

                  {/* Freshness. Month precision only: last_validated is a
                      re-test date, and day precision implies more than it means. */}
                  <ViewCount path={`/solutions/${sol.slug}/`} />

                  {sol.last_validated && (
                    <span className={styles.lastUpdated}>
                      {t.updated} {formatValidated(sol.last_validated, dateLocale)}
                    </span>
                  )}
                </div>
              </Link>
            ))}
            </div>

            {pageCount > 1 && (
              <nav className={styles.pagination} aria-label="Catalog pages">
                <button
                  className={styles.pageButton}
                  onClick={() => setPage(currentPage - 1)}
                  disabled={currentPage === 0}
                  type="button"
                >
                  {t.previous}
                </button>
                <span className={styles.pageIndicator}>
                  {t.page} {currentPage + 1} {t.of} {pageCount}
                </span>
                <button
                  className={styles.pageButton}
                  onClick={() => setPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  type="button"
                >
                  {t.next}
                </button>
              </nav>
            )}
          </>
        )}
        </div>
      </main>
    </Layout>
  );
}
