/**
 * Remaining quota for a model: the provider first in line for it, pooled
 * across that provider's accounts, read from the Quota page's cache.
 *
 * Each account is held to its tightest window that applies to the model (a
 * full weekly limit does not help while the 5-hour one is spent), and a pool
 * of accounts reports their average, the share of its total capacity left.
 *
 * Pure functions, no React and no clock of its own (`now` is always passed in).
 */

import type { QuotaCardState } from '@/features/quota/providers';
import type { QuotaProviderType } from '@/features/quota/providers/types';
import {
  resolveAntigravityBucketLabelKey,
  resolveAntigravityGroupModels,
} from '@/features/quota/providers/antigravity/labels';
import type { ProviderRoute } from './insights';

/** One credential's cached quota, keyed by the dashboard's provider group. */
export interface QuotaSource {
  /** Dashboard route provider key, such as `claude-oauth`. */
  provider: string;
  type: QuotaProviderType;
  quota: QuotaCardState | undefined;
}

export interface QuotaLimit {
  /** Display text, used when `labelKey` is absent. */
  label: string;
  labelKey?: string;
  /** Remaining percent, 0..100. */
  remaining: number;
}

export interface ModelQuota {
  providerLabel: string;
  /** Pooled remaining percent, 0..100. */
  remaining: number;
  /** Accounts that reported quota for this model. */
  accounts: number;
  /** The binding limit, when a single account reports it. */
  limit: QuotaLimit | null;
}

/** The dashboard groups Claude and Codex OAuth separately from their API keys. */
export function dashboardProviderKey(
  type: QuotaProviderType,
  file: { provider?: string; type?: string }
): string {
  if (type === 'claude') return 'claude-oauth';
  if (type === 'codex') return 'codex-oauth';
  return String(file.provider || file.type || type)
    .trim()
    .toLowerCase();
}

interface Reading extends QuotaLimit {
  resetAtMs: number | null;
}

const clamp = (value: number) => Math.min(100, Math.max(0, value));
const normalize = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

const fromUsed = (used: unknown) => (typeof used === 'number' ? clamp(100 - used) : null);

/** Claude model-scoped weekly windows, by the model family they limit. */
const CLAUDE_MODEL_WINDOWS: Record<string, string> = {
  'seven-day-opus': 'opus',
  'seven-day-sonnet': 'sonnet',
  'seven-day-fable': 'fable',
};
const CLAUDE_ACCOUNT_WINDOWS = new Set(['five-hour', 'seven-day']);
const CODEX_ACCOUNT_WINDOWS = new Set(['five-hour', 'weekly', 'monthly']);

interface WindowLike {
  id?: string;
  label?: string;
  usedPercent?: number | null;
  remainingPercent?: number | null;
  resetAtMs?: number | null;
}

interface BucketLike {
  label?: string;
  window?: string;
  remainingFraction?: number | null;
  resetAtMs?: number | null;
}

interface GroupLike {
  label?: string;
  description?: string;
  buckets?: BucketLike[];
}

const reading = (
  label: string,
  remaining: number | null,
  resetAtMs: number | null | undefined,
  labelKey?: string
): Reading | null =>
  remaining === null
    ? null
    : { label, remaining, resetAtMs: resetAtMs ?? null, ...(labelKey ? { labelKey } : {}) };

/** Groups that cover the model: by their model list, else by name; every group when none lists models. */
function groupsFor(groups: GroupLike[], model: { id: string; label: string }): GroupLike[] {
  const names = [normalize(model.label), normalize(model.id)];
  const listed = groups.map((group) =>
    resolveAntigravityGroupModels(group.label ?? '', group.description)
  );
  if (listed.every((models) => models === null)) return groups;
  return groups.filter((group, index) => {
    const models = listed[index]?.map(normalize) ?? [normalize(group.label ?? '')];
    return models.some((name) => names.includes(name));
  });
}

/** Windows of one account that limit this model. */
export function readLimits(
  type: QuotaProviderType,
  quota: QuotaCardState | undefined,
  model: { id: string; label: string }
): Reading[] {
  if (!quota || quota.status !== 'success') return [];
  const state = quota as unknown as Record<string, unknown>;
  const windows = (Array.isArray(state.windows) ? state.windows : []) as WindowLike[];
  const id = model.id.toLowerCase();
  let out: (Reading | null)[] = [];

  if (type === 'claude') {
    out = windows
      .filter((window) => {
        const family = CLAUDE_MODEL_WINDOWS[window.id ?? ''];
        return CLAUDE_ACCOUNT_WINDOWS.has(window.id ?? '') || (family && id.includes(family));
      })
      .map((window) => reading(window.label ?? '', fromUsed(window.usedPercent), window.resetAtMs));
  } else if (type === 'codex') {
    out = windows
      .filter((window) => CODEX_ACCOUNT_WINDOWS.has(window.id ?? ''))
      .map((window) => reading(window.label ?? '', fromUsed(window.usedPercent), window.resetAtMs));
  } else if (type === 'devin') {
    out = windows.map((window) =>
      reading(
        window.label ?? window.id ?? '',
        typeof window.remainingPercent === 'number' ? clamp(window.remainingPercent) : null,
        window.resetAtMs
      )
    );
  } else if (type === 'antigravity' || type === 'plugin') {
    const groups = (Array.isArray(state.groups) ? state.groups : []) as GroupLike[];
    out = groupsFor(groups, model).flatMap((group) =>
      (group.buckets ?? []).map((bucket) => {
        const key = resolveAntigravityBucketLabelKey(bucket.label ?? '', bucket.window);
        return reading(
          bucket.label ?? '',
          typeof bucket.remainingFraction === 'number'
            ? clamp(Math.round(bucket.remainingFraction * 100))
            : null,
          bucket.resetAtMs,
          type === 'antigravity' && key ? `antigravity_quota.${key}` : undefined
        );
      })
    );
  } else if (type === 'kimi') {
    const rows = (Array.isArray(state.rows) ? state.rows : []) as {
      label?: string;
      labelKey?: string;
      used: number;
      limit: number;
      resetAtMs?: number | null;
    }[];
    out = rows.map((row) =>
      reading(
        row.label ?? '',
        row.limit > 0 ? clamp(((row.limit - row.used) / row.limit) * 100) : null,
        row.resetAtMs,
        row.label ? undefined : row.labelKey
      )
    );
  } else if (type === 'xai') {
    const billing = state.billing as
      | { periodType?: string; usagePercent?: number | null; resetAtMs?: number | null }
      | null
      | undefined;
    // Only the weekly limit is rate-limited capacity; the monthly figure is a spend cap.
    if (billing?.periodType === 'weekly') {
      out = [
        reading('', fromUsed(billing.usagePercent), billing.resetAtMs, 'xai_quota.weekly_limit'),
      ];
    }
  } else if (type === 'meta') {
    const data = state.data as
      { windows?: { id: string; usedPercent: number | null; resetAt?: number }[] } | undefined;
    out = (data?.windows ?? []).map((window) =>
      reading(
        '',
        fromUsed(window.usedPercent),
        typeof window.resetAt === 'number' ? window.resetAt * 1000 : null,
        `meta_quota.${window.id}`
      )
    );
  }
  return out.filter((item): item is Reading => item !== null);
}

/** The tightest limit right now; a window whose reset has passed counts as full. */
function bindingLimit(readings: Reading[], now: number): QuotaLimit | null {
  let best: QuotaLimit | null = null;
  for (const { resetAtMs, ...limit } of readings) {
    const remaining = resetAtMs !== null && resetAtMs <= now ? 100 : limit.remaining;
    if (!best || remaining < best.remaining) best = { ...limit, remaining };
  }
  return best;
}

/**
 * Quota left for a model on the provider that serves it: the first route,
 * which `collapseRoutes` orders serving first. Null when that provider reports
 * no quota for the model, or none has loaded yet.
 */
export function modelQuota(
  model: { id: string; label: string },
  routes: readonly ProviderRoute[],
  sources: readonly QuotaSource[],
  now: number
): ModelQuota | null {
  const route = routes[0];
  if (!route) return null;
  const limits = sources
    .filter((source) => source.provider === route.provider)
    .map((source) => bindingLimit(readLimits(source.type, source.quota, model), now))
    .filter((limit): limit is QuotaLimit => limit !== null);
  if (limits.length === 0) return null;
  const remaining = limits.reduce((sum, limit) => sum + limit.remaining, 0) / limits.length;
  return {
    providerLabel: route.label,
    remaining,
    accounts: limits.length,
    limit: limits.length === 1 ? limits[0] : null,
  };
}

/** Whether the serving provider still has quota on its way, so "none" is not yet known. */
export function quotaPending(
  routes: readonly ProviderRoute[],
  sources: readonly QuotaSource[] | null
): boolean {
  if (!sources) return true;
  const provider = routes[0]?.provider;
  return sources.some(
    (source) =>
      source.provider === provider &&
      (!source.quota || source.quota.status === 'idle' || source.quota.status === 'loading')
  );
}
