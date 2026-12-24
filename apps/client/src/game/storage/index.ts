/**
 * 地図データ永続キャッシュ（Muse 16 / feature/r2-muse-storage）。
 * 使い方と統合手順は docs/r2-muse-storage.md。
 */
export {
  IndexedDbBackend,
  MemoryBackend,
  OpfsBackend,
  createDefaultBackend,
  requestPersistentStorage,
  sha256Hex,
  storageEstimate,
  storageFileName,
  type MapCacheBackend,
  type MapCacheBackendKind,
} from './backends.ts'
export {
  MapDataCache,
  sharedMapCache,
  type FetchCachedOptions,
  type ManifestFileLike,
  type ManifestLike,
  type ManifestSyncPlan,
  type MapCacheEntryMeta,
  type MapCacheOptions,
  type MapCacheStats,
} from './mapCache.ts'
export {
  DataLoadGuardError,
  JSON_MAX_BYTES,
  LEGACY_NETWORK_MAX_BYTES,
  LEGACY_TERRAIN_MAX_BYTES,
  MANIFEST_MAX_BYTES,
  assertLegacyFallbackAllowed,
  fetchBytesGuarded,
  isDataLoadGuardError,
  manifestFingerprint,
  probeManifest,
  probeRemoteFile,
  probeRemoteSize,
  readBodyGuarded,
  type DataLoadGuardCode,
  type GuardedFetchOptions,
  type ManifestParseResult,
  type ManifestProbe,
  type RemoteFileProbe,
} from './fetchGuard.ts'
export {
  MAP_CACHE_BUDGET_FRACTION,
  MAP_CACHE_MAX_BUDGET_BYTES,
  clearMapCache,
  getMapCache,
  mapCacheStats,
} from './mapCachePolicy.ts'
export {
  cachedFetch,
  createCachedFetch,
  isCacheableMapUrl,
  loadBinaryCached,
  loadJsonCachedPersistent,
  loadNetworkCached,
} from './adapter.ts'
