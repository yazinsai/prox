import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sheet } from '@/components/ui/Sheet';
import type {
  DashboardLoadState,
  DashboardModel,
  DashboardSummary,
  DashboardWindow,
} from '@/services/api/dashboard';
import { collapseRoutes, topModels } from '../insights';
import { modelQuota, quotaPending, type ModelQuota, type QuotaSource } from '../modelQuota';
import { RouteChips, RouteLegend } from './RouteChips';
import {
  QUOTA_PROGRESS_HIGH_THRESHOLD,
  QUOTA_PROGRESS_MEDIUM_THRESHOLD,
} from '@/features/quota/components/QuotaMeter';
import styles from '../dashboard.module.scss';

const WINDOWS: DashboardWindow[] = ['1h', '8h', '24h'];
const LIMIT = 5;

interface Props {
  summary: DashboardSummary | null;
  models: DashboardModel[];
  window: DashboardWindow;
  onWindow: (value: DashboardWindow) => void;
  trafficState: DashboardLoadState;
  routesObservedAt: string | null;
  routesReceivedAt: number | null;
  /** Cached quota per credential; rows show what is left on their serving provider. */
  quota: readonly QuotaSource[] | null;
  now: number;
}

const quotaLevel = (remaining: number) =>
  remaining >= QUOTA_PROGRESS_HIGH_THRESHOLD
    ? 'high'
    : remaining >= QUOTA_PROGRESS_MEDIUM_THRESHOLD
      ? 'medium'
      : 'low';

export function TopModels({
  summary,
  models,
  window: timeWindow,
  onWindow,
  trafficState,
  routesObservedAt,
  routesReceivedAt,
  quota,
  now,
}: Props) {
  const { t, i18n } = useTranslation();
  const [browsing, setBrowsing] = useState(false);
  const rows = useMemo(
    () =>
      topModels(summary, models, LIMIT).map((row) => ({
        ...row,
        quota: modelQuota(row, row.routes, quota ?? [], now),
        pending: quotaPending(row.routes, quota),
      })),
    [summary, models, quota, now]
  );
  const quotaHint = (value: ModelQuota | null, pending: boolean, provider: string | undefined) => {
    if (!value && pending) return t('dashboard_live.quota_loading');
    if (!value) return t('dashboard_live.quota_unknown', { provider: provider ?? '—' });
    const scope = value.limit
      ? value.limit.labelKey
        ? t(value.limit.labelKey)
        : value.limit.label
      : t('dashboard_live.quota_accounts', { count: value.accounts });
    return `${value.providerLabel} · ${scope}`;
  };

  return (
    <section className={styles.card} aria-labelledby="dashboard-models-title">
      <header className={styles.cardHead}>
        <h2 id="dashboard-models-title">{t('dashboard_live.models_title')}</h2>
        <div className={styles.segmented} role="group" aria-label={t('dashboard_live.time_window')}>
          {WINDOWS.map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={timeWindow === value}
              onClick={() => onWindow(value)}
            >
              {t('dashboard_live.short_window', { hours: Number(value.slice(0, -1)) })}
            </button>
          ))}
        </div>
      </header>

      {rows.length ? (
        <ol className={styles.models} aria-busy={summary?.window !== timeWindow}>
          {rows.map((row) => (
            <li key={row.id} className={styles.modelRow}>
              <div className={styles.modelLine}>
                <span className={styles.modelName} title={row.id}>
                  {row.label}
                </span>
                {row.failed > 0 ? (
                  <span className={styles.modelFailed}>
                    {t('dashboard_live.failed_count', { count: row.failed })}
                  </span>
                ) : null}
                <span className={styles.modelCount}>{row.total.toLocaleString(i18n.language)}</span>
                <span
                  className={styles.modelQuota}
                  title={quotaHint(row.quota, row.pending, row.routes[0]?.label)}
                  data-unknown={!row.quota || undefined}
                >
                  {row.quota
                    ? t('dashboard_live.quota_left', { percent: Math.floor(row.quota.remaining) })
                    : '—'}
                </span>
              </div>
              <span
                className={styles.quotaTrack}
                data-level={row.quota ? quotaLevel(row.quota.remaining) : undefined}
                aria-hidden="true"
              >
                <span style={{ width: `${row.quota?.remaining ?? 0}%` }} />
              </span>
              <RouteChips
                routes={row.routes}
                observedAt={routesObservedAt}
                receivedAt={routesReceivedAt}
              />
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.empty}>
          {summary ? t('dashboard_live.no_requests') : t(`dashboard_live.state_${trafficState}`)}
        </p>
      )}

      <footer className={styles.cardFoot}>
        <RouteLegend />
        <button
          type="button"
          className={styles.textButton}
          disabled={!models.length}
          onClick={() => setBrowsing(true)}
        >
          {t('dashboard_live.all_models', { count: models.length })}
          <span aria-hidden="true"> →</span>
        </button>
      </footer>

      {browsing ? (
        <AllModels
          models={models}
          summary={summary}
          window={timeWindow}
          onClose={() => setBrowsing(false)}
          routesObservedAt={routesObservedAt}
          routesReceivedAt={routesReceivedAt}
        />
      ) : null}
    </section>
  );
}

function AllModels({
  models,
  summary,
  window: timeWindow,
  onClose,
  routesObservedAt,
  routesReceivedAt,
}: {
  models: DashboardModel[];
  summary: DashboardSummary | null;
  window: DashboardWindow;
  onClose: () => void;
  routesObservedAt: string | null;
  routesReceivedAt: number | null;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const usage = useMemo(
    () => new Map((summary?.byModel ?? []).map((row) => [row.id, row.total])),
    [summary]
  );
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return models
      .filter(
        (model) =>
          !needle ||
          model.label.toLowerCase().includes(needle) ||
          model.id.toLowerCase().includes(needle) ||
          model.routes.some((route) => route.providerLabel.toLowerCase().includes(needle))
      )
      .map((model) => ({
        model,
        requests: usage.get(model.id) ?? 0,
        routes: collapseRoutes(model.routes),
      }))
      .sort((a, b) => b.requests - a.requests || a.model.label.localeCompare(b.model.label));
  }, [models, usage, query]);

  return (
    <Sheet
      open
      size="lg"
      title={t('dashboard_live.all_models_title')}
      description={t('dashboard_live.default_policy')}
      onClose={onClose}
    >
      <input
        type="search"
        className={styles.search}
        value={query}
        placeholder={t('dashboard_live.filter_models')}
        aria-label={t('dashboard_live.filter_models')}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p className={styles.catalogHead}>
        <span>{t('dashboard_live.model')}</span>
        <span>
          {t('dashboard_live.requests_in', {
            window:
              timeWindow === '1h'
                ? t('dashboard_live.window_hour')
                : t('dashboard_live.window', { hours: Number(timeWindow.slice(0, -1)) }),
          })}
        </span>
      </p>
      {rows.length ? (
        <ul className={styles.catalog}>
          {rows.map(({ model, requests, routes }) => (
            <li key={model.id}>
              <div className={styles.modelLine}>
                <span className={styles.modelName} title={model.id}>
                  {model.label}
                </span>
                <span className={styles.modelCount} data-zero={requests === 0}>
                  {requests.toLocaleString(i18n.language)}
                </span>
              </div>
              <RouteChips
                routes={routes}
                observedAt={routesObservedAt}
                receivedAt={routesReceivedAt}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>{t('dashboard_live.no_match')}</p>
      )}
    </Sheet>
  );
}
