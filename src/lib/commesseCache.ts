import { fetchCommesseCatalog } from './firestoreService';
import type { CommesseCatalogPayload } from '../types/domain';

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minuti

let cachedCatalog: CommesseCatalogPayload | null = null;
let inflightPromise: Promise<CommesseCatalogPayload> | null = null;

export async function getCachedCommesseCatalog(
  forceRefresh = false
): Promise<CommesseCatalogPayload> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedCatalog &&
    now - cachedCatalog.fetchedAtMs < CACHE_TTL_MS
  ) {
    return cachedCatalog;
  }

  if (!forceRefresh && inflightPromise) {
    return inflightPromise;
  }

  inflightPromise = fetchCommesseCatalog()
    .then((data) => {
      cachedCatalog = { ...data, fetchedAtMs: Date.now() };
      return cachedCatalog;
    })
    .finally(() => {
      inflightPromise = null;
    });

  return inflightPromise;
}

export function invalidateCommesseCatalogCache(): void {
  cachedCatalog = null;
}