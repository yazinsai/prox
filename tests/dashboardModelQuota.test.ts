import { describe, expect, test } from 'bun:test';
import {
  dashboardProviderKey,
  modelQuota,
  quotaPending,
  type QuotaSource,
} from '../src/features/dashboard/modelQuota';
import type { ProviderRoute } from '../src/features/dashboard/insights';

const NOW = Date.parse('2026-11-22T12:00:00Z');
const HOUR = 3_600_000;

const route = (provider: string, label: string): ProviderRoute => ({
  provider,
  label,
  status: 'ready',
  readyCredentials: 1,
  reason: null,
  retryAt: null,
  partial: false,
});

const claude = (windows: object[]): QuotaSource => ({
  provider: 'claude-oauth',
  type: 'claude',
  quota: { status: 'success', windows } as never,
});

describe('model quota', () => {
  test('maps quota providers onto dashboard provider groups', () => {
    expect(dashboardProviderKey('claude', { type: 'claude' })).toBe('claude-oauth');
    expect(dashboardProviderKey('codex', { type: 'codex' })).toBe('codex-oauth');
    expect(dashboardProviderKey('antigravity', { type: 'antigravity' })).toBe('antigravity');
    expect(
      dashboardProviderKey('plugin', { provider: 'openai-compatible-opencode-go', type: 'x' })
    ).toBe('openai-compatible-opencode-go');
  });

  test('holds an account to its tightest window, including model-scoped ones', () => {
    const source = claude([
      { id: 'five-hour', label: '5-hour limit', usedPercent: 10, resetAtMs: NOW + HOUR },
      { id: 'seven-day', label: '7-day limit', usedPercent: 40, resetAtMs: NOW + 48 * HOUR },
      { id: 'seven-day-opus', label: '7-day Opus', usedPercent: 80, resetAtMs: NOW + 48 * HOUR },
      { id: 'seven-day-cowork', label: 'Cowork', usedPercent: 100, resetAtMs: NOW + HOUR },
    ]);
    const routes = [route('claude-oauth', 'Claude OAuth')];
    expect(modelQuota({ id: 'claude-opus-5.5', label: 'Opus' }, routes, [source], NOW)).toEqual({
      providerLabel: 'Claude OAuth',
      remaining: 20,
      accounts: 1,
      limit: { label: '7-day Opus', remaining: 20 },
    });
    expect(
      modelQuota({ id: 'claude-sonnet-5.5', label: 'Sonnet' }, routes, [source], NOW)?.remaining
    ).toBe(60);
  });

  test('counts a window whose reset has passed as full and pools accounts', () => {
    const spent = claude([
      { id: 'five-hour', label: '5-hour limit', usedPercent: 100, resetAtMs: NOW - 1 },
      { id: 'seven-day', label: '7-day limit', usedPercent: 50, resetAtMs: NOW + HOUR },
    ]);
    const full = claude([{ id: 'seven-day', label: '7-day limit', usedPercent: 0 }]);
    const result = modelQuota(
      { id: 'claude-opus-5.5', label: 'Opus' },
      [route('claude-oauth', 'Claude OAuth')],
      [spent, full, { ...full, quota: { status: 'loading' } }],
      NOW
    );
    expect(result).toEqual({
      providerLabel: 'Claude OAuth',
      remaining: 75,
      accounts: 2,
      limit: null,
    });
  });

  test('reads only the Antigravity group that lists the model', () => {
    const source: QuotaSource = {
      provider: 'antigravity',
      type: 'antigravity',
      quota: {
        status: 'success',
        groups: [
          {
            label: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon',
            buckets: [{ label: 'Weekly Limit', remainingFraction: 0.28, resetAtMs: NOW + HOUR }],
          },
          {
            label: 'Claude and GPT Models',
            description: 'Models within this group: Claude Opus 5.5',
            buckets: [{ label: 'Weekly Limit', remainingFraction: 0, resetAtMs: NOW + HOUR }],
          },
        ],
      } as never,
    };
    const routes = [route('antigravity', 'Antigravity')];
    const neon = modelQuota({ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }, routes, [source], NOW);
    expect(neon?.remaining).toBe(28);
    expect(neon?.limit?.labelKey).toBe('antigravity_quota.weekly_limit');
    expect(
      modelQuota({ id: 'claude-opus-5.5', label: 'Claude Opus 5.5' }, routes, [source], NOW)
        ?.remaining
    ).toBe(0);
    expect(modelQuota({ id: 'other', label: 'Other' }, routes, [source], NOW)).toBeNull();
  });

  test('reports nothing when the serving provider has no quota', () => {
    const source = claude([{ id: 'seven-day', label: '7-day limit', usedPercent: 0 }]);
    expect(
      modelQuota(
        { id: 'm', label: 'm' },
        [route('openai-compatible-venice', 'venice')],
        [source],
        NOW
      )
    ).toBeNull();
    expect(modelQuota({ id: 'm', label: 'm' }, [], [source], NOW)).toBeNull();
  });

  test('is pending until the serving provider has settled', () => {
    const routes = [route('claude-oauth', 'Claude OAuth')];
    const loaded = claude([]);
    expect(quotaPending(routes, null)).toBe(true);
    expect(quotaPending(routes, [{ ...loaded, quota: { status: 'loading' } }])).toBe(true);
    expect(quotaPending(routes, [loaded])).toBe(false);
    expect(quotaPending([route('x', 'x')], [{ ...loaded, quota: undefined }])).toBe(false);
  });
});
