import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiKeyQuotaApi, authFilesApi } from '@/services/api';
import { useAuthStore, useQuotaStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { QUOTA_PAGE_SIZE } from '@/features/quota/constants';
import { classifyQuotaFiles, mergeQuotaFiles, type QuotaFileEntry } from '@/features/quota/logic';
import { QUOTA_ADAPTERS } from '@/features/quota/providers';
import type { QuotaStore } from '@/features/quota/providers/types';
import { useQuotaBatchLoader } from '@/features/quota/hooks/useQuotaBatchLoader';
import { dashboardProviderKey, type QuotaSource } from '../modelQuota';

/**
 * Every quota-capable credential with its cached quota, shared with the Quota
 * page. Loads on mount and on `refresh`, never on a timer: each read reaches
 * the upstream provider.
 */
export function useQuotaSources() {
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const generation = useQuotaStore((state) => state.cacheGeneration);
  const quotaState = useQuotaStore() as unknown as QuotaStore;
  const { loadQuota } = useQuotaBatchLoader();
  const [entries, setEntries] = useState<{ generation: number; list: QuotaFileEntry[] } | null>(
    null
  );
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    if (!connected) return;
    const isCurrent = () =>
      requestId === requestRef.current && generation === useQuotaStore.getState().cacheGeneration;
    try {
      // Config API keys with plugin quota are optional; never fail over them.
      const [data, apiKeyFiles] = await Promise.all([
        authFilesApi.list(),
        apiKeyQuotaApi.listQuotaFiles().catch(() => [] as AuthFileItem[]),
      ]);
      if (!isCurrent()) return;
      const list = classifyQuotaFiles(mergeQuotaFiles(data?.files || [], apiKeyFiles));
      setEntries({ generation, list });
      for (let index = 0; index < list.length && isCurrent(); index += QUOTA_PAGE_SIZE) {
        await loadQuota(list.slice(index, index + QUOTA_PAGE_SIZE));
      }
    } catch {
      // Quota is a secondary reading on the dashboard; rows simply show none.
      if (isCurrent()) setEntries({ generation, list: [] });
    }
  }, [connected, generation, loadQuota]);

  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
    };
  }, [refresh]);

  // Null until the credential list lands, so rows can say "loading" rather than "none".
  const sources = useMemo<QuotaSource[] | null>(() => {
    // A previous session's credentials must never feed this session's rows.
    if (!entries || entries.generation !== generation) return null;
    return entries.list.map(({ file, type }) => ({
      provider: dashboardProviderKey(type, file),
      type,
      quota: QUOTA_ADAPTERS[type].storeSelector(quotaState)[getQuotaCacheKey(file)],
    }));
  }, [entries, generation, quotaState]);

  return { sources, refresh };
}
