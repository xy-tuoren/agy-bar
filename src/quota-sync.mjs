import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { configDir } from './config.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';

// Go / protobuf zero timestamp ("1970-01-01T00:00:00Z") indicates an unused window, not an expired one.
export const EPOCH_SENTINEL_MS = 86_400_000;
export const RESET_TOLERANCE_MS = 5_000;
export const ACTIVE_WINDOW_TOLERANCE_MS = 60_000;
export const CLOCK_SKEW_TOLERANCE_MS = 5_000;
export const MAX_CACHE_AGE_MS = 6 * 60 * 60 * 1000;
export const MAX_ACCOUNT_QUOTA_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const FRACTION_EPSILON = 1e-6;
// Separate windows can receive the same update a few ticks apart.
const PROPAGATION_GRACE_MS = 60_000;

const WEEKLY_SIBLING_BUCKET = Object.freeze({
  'gemini-5h': 'gemini-weekly',
  '3p-5h': '3p-weekly',
});

function nonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readFraction(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const f = nonNeg(bucket.remaining_fraction ?? bucket.remaining);
  return f !== null ? Math.min(1, f) : null;
}

export function quotaCachePath(baseDir = configDir(homedir())) {
  return join(baseDir, 'quota-cache.json');
}

export function parseRealResetTs(bucket) {
  if (!bucket || typeof bucket !== 'object' || typeof bucket.reset_time !== 'string') return null;
  const ts = Date.parse(bucket.reset_time);
  return Number.isFinite(ts) && ts > EPOCH_SENTINEL_MS ? ts : null;
}

export function isEpochSentinelReset(bucket) {
  if (!bucket || typeof bucket !== 'object' || typeof bucket.reset_time !== 'string') return false;
  const ts = Date.parse(bucket.reset_time);
  return Number.isFinite(ts) && ts <= EPOCH_SENTINEL_MS;
}

export function isBucketResetDue(bucket, now = Date.now()) {
  if (!bucket || typeof bucket !== 'object' || bucket.disabled === true) return false;
  if (isEpochSentinelReset(bucket)) return false;
  const resetTs = parseRealResetTs(bucket);
  if (resetTs !== null) return resetTs <= now;
  const resetSec = nonNeg(bucket.reset_in_seconds);
  return resetSec !== null && resetSec <= 0;
}

export function isWeeklyBucketBlocking(bucketId, quotaMap, now = Date.now()) {
  const weeklyId = WEEKLY_SIBLING_BUCKET[bucketId];
  if (!weeklyId || !quotaMap || typeof quotaMap !== 'object') return false;
  const weekly = quotaMap[weeklyId];
  if (!weekly || typeof weekly !== 'object' || weekly.disabled === true) return false;
  const weeklyFrac = readFraction(weekly);
  if (weeklyFrac === null || weeklyFrac > 0.005) return false;
  return !isBucketResetDue(weekly, now);
}

export function hashAccountIdentifier(raw) {
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!cleaned) return null;
  return createHash('sha1').update(cleaned).digest('hex').slice(0, 12);
}

export function extractAccountKey(payload, { fallbackAccountKey = null } = {}) {
  const raw =
    payload?.email ||
    payload?.account?.email ||
    payload?.user_email ||
    payload?.account?.id ||
    payload?.account_id ||
    payload?.user_id ||
    '';
  const hashed = hashAccountIdentifier(raw);
  if (hashed) return hashed;
  if (typeof fallbackAccountKey === 'string' && fallbackAccountKey.trim()) {
    return fallbackAccountKey.trim();
  }
  return 'default';
}

export function normalizeQuotaBucket(raw, observedAt = Date.now()) {
  if (!raw || typeof raw !== 'object' || raw.disabled === true) return null;
  const remaining_fraction = readFraction(raw);
  const remaining_amount = nonNeg(raw.remaining_amount);
  if (remaining_fraction === null && remaining_amount === null) return null;

  const reset_time = typeof raw.reset_time === 'string' && raw.reset_time.trim() ? raw.reset_time.trim() : null;
  const reset_ts = parseRealResetTs({ reset_time });
  const reset_in_seconds = nonNeg(raw.reset_in_seconds);
  const obs = nonNeg(raw.observedAt) ?? observedAt;

  return {
    remaining_fraction,
    remaining_amount,
    reset_time,
    reset_ts,
    reset_in_seconds,
    observedAt: obs,
  };
}

function balanceDelta(incoming, cached) {
  if (incoming.remaining_fraction !== null && cached.remaining_fraction !== null) {
    const diff = incoming.remaining_fraction - cached.remaining_fraction;
    return Math.abs(diff) <= FRACTION_EPSILON ? 0 : diff;
  }
  if (incoming.remaining_amount !== null && cached.remaining_amount !== null) {
    return incoming.remaining_amount - cached.remaining_amount;
  }
  return null;
}

export function pickFresherBucket(incoming, cached, now = Date.now(), previous = null) {
  if (!incoming && !cached) return { bucket: null, source: 'none', changedCache: false };
  if (!incoming) return { bucket: cached, source: 'cached', changedCache: false };
  if (!cached) return { bucket: incoming, source: 'incoming', changedCache: true };

  if (cached.observedAt - now > CLOCK_SKEW_TOLERANCE_MS) {
    return { bucket: incoming, source: 'incoming', changedCache: true };
  }

  const inTs = incoming.reset_ts;
  const caTs = cached.reset_ts;
  const diff = balanceDelta(incoming, cached);
  const ageDelta = incoming.observedAt - cached.observedAt;
  // AGY replays the last quota on UI events, even while the countdown advances.
  // Compare with this session's original input, never its merged display value.
  const replay = previous && balanceDelta(incoming, previous) === 0 &&
    (previous.reset_ts === inTs ||
      (previous.reset_ts > now && inTs > now && Math.abs(previous.reset_ts - inTs) <= ACTIVE_WINDOW_TOLERANCE_MS));
  // After a long idle period keep a still-active week only against a known
  // replay. A changed live reading still supersedes an aged cache immediately.
  if (now - cached.observedAt > MAX_CACHE_AGE_MS && !(replay && caTs > now && diff)) {
    return { bucket: incoming, source: 'incoming', changedCache: true };
  }
  if (inTs === caTs && diff === 0) {
    return { bucket: incoming, source: 'incoming', changedCache: false };
  }
  // A new terminal's first reading may have lost a close race with another
  // terminal. Reconsider it once, but only if no newer usage has since arrived.
  const confirmed = diff > 0 && previous?.observedAt > cached.observedAt && ageDelta > PROPAGATION_GRACE_MS;
  if (replay && !confirmed) return { bucket: cached, source: 'cached', changedCache: false };

  // Case 1 & 2: Both buckets carry real reset timestamps.
  if (inTs !== null && caTs !== null) {
    const bothActive = inTs > now && caTs > now;
    const tolerance = bothActive ? ACTIVE_WINDOW_TOLERANCE_MS : RESET_TOLERANCE_MS;

    if (bothActive && Math.abs(caTs - inTs) > tolerance) {
      // A single account cannot legitimately hold two distinct unexpired reset windows for the same bucket.
      // This occurs after an external account switch without payload.email or a transient bogus reset_time.
      // Prefer the more recently observed snapshot so live AGY payloads immediately self-heal the cache.
      if (incoming.observedAt >= cached.observedAt) {
        return { bucket: incoming, source: 'incoming', changedCache: true };
      }
      return { bucket: cached, source: 'cached', changedCache: false };
    }

    if (caTs > inTs + tolerance) {
      return { bucket: cached, source: 'cached', changedCache: false };
    }
    if (inTs > caTs + tolerance) {
      return { bucket: incoming, source: 'incoming', changedCache: true };
    }

    // The provider can replenish quota without advancing reset_time. For close
    // observations from different terminals, still prefer evidence of consumption.
    if (!diff) return { bucket: incoming, source: 'incoming', changedCache: false };
    const preferNewer = (inTs === caTs || bothActive) && (previous || Math.abs(ageDelta) > PROPAGATION_GRACE_MS);
    return (preferNewer ? ageDelta >= 0 : diff < 0)
      ? { bucket: incoming, source: 'incoming', changedCache: true }
      : { bucket: cached, source: 'cached', changedCache: false };
  }

  // Case 3a: Incoming is an unused/sentinel bucket (e.g. 100%, 1970-01-01) while cache has a real window.
  if (inTs === null && caTs !== null) {
    const inFull = incoming.remaining_fraction !== null && incoming.remaining_fraction >= 0.999;
    if (caTs > now && inFull && !previous && ageDelta <= PROPAGATION_GRACE_MS &&
        (cached.remaining_fraction === null || cached.remaining_fraction < 0.999)) {
      return { bucket: cached, source: 'cached', changedCache: false };
    }
    return { bucket: incoming, source: 'incoming', changedCache: true };
  }

  // Case 3b: Incoming has a real window while cache is an unused/sentinel bucket.
  if (inTs !== null && caTs === null) {
    if (inTs > now) {
      return { bucket: incoming, source: 'incoming', changedCache: true };
    }
    const caFull = cached.remaining_fraction !== null && cached.remaining_fraction >= 0.999;
    if (caFull && cached.observedAt > inTs) {
      return { bucket: cached, source: 'cached', changedCache: false };
    }
    return { bucket: incoming, source: 'incoming', changedCache: false };
  }

  // Case 4: Neither has a real reset_time (e.g. synthetic fixtures with only reset_in_seconds).
  return { bucket: incoming, source: 'incoming', changedCache: true };
}

function materializeBucket(baseRaw, winner, now) {
  const out = baseRaw && typeof baseRaw === 'object' ? { ...baseRaw } : {};
  if (winner.remaining_fraction !== null) {
    out.remaining_fraction = winner.remaining_fraction;
  } else {
    delete out.remaining_fraction;
  }
  if (winner.remaining_amount !== null) {
    out.remaining_amount = winner.remaining_amount;
  } else {
    delete out.remaining_amount;
  }
  if (winner.reset_time !== null) {
    out.reset_time = winner.reset_time;
  } else {
    delete out.reset_time;
  }
  if (winner.reset_ts !== null) {
    out.reset_in_seconds = Math.max(0, Math.round((winner.reset_ts - now) / 1000));
  } else if (winner.reset_in_seconds !== null) {
    out.reset_in_seconds = winner.reset_in_seconds;
  } else {
    delete out.reset_in_seconds;
  }
  return out;
}

function readRawQuotaCache(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeAccountBucketMap(rawBuckets, fallbackObservedAt, now, maxAgeMs) {
  const buckets = {};
  if (!rawBuckets || typeof rawBuckets !== 'object') return buckets;
  for (const [id, raw] of Object.entries(rawBuckets)) {
    const norm = normalizeQuotaBucket(raw, fallbackObservedAt);
    if (norm && now - norm.observedAt <= maxAgeMs) {
      buckets[id] = norm;
    }
  }
  return buckets;
}

export function readAllAccountQuotas({ baseDir = configDir(homedir()), now = Date.now(), maxAgeMs = MAX_ACCOUNT_QUOTA_RETENTION_MS } = {}) {
  return collectAccounts(readRawQuotaCache(quotaCachePath(baseDir)), now, maxAgeMs);
}

function collectAccounts(parsed, now, maxAgeMs) {
  if (!parsed) return {};

  const out = {};
  if (parsed.accounts && typeof parsed.accounts === 'object') {
    for (const [key, entry] of Object.entries(parsed.accounts)) {
      if (!entry || typeof entry !== 'object') continue;
      const updatedAt = nonNeg(entry.updatedAt) ?? nonNeg(parsed.updatedAt) ?? now;
      const buckets = normalizeAccountBucketMap(entry.buckets, updatedAt, now, maxAgeMs);
      if (Object.keys(buckets).length > 0) {
        out[key] = { accountKey: key, updatedAt, buckets };
      }
    }
  }

  // Backward compatibility: include legacy top-level buckets if absent from accounts map.
  if (parsed.buckets && typeof parsed.buckets === 'object') {
    const topKey = typeof parsed.accountKey === 'string' && parsed.accountKey.trim() ? parsed.accountKey.trim() : 'default';
    if (!out[topKey]) {
      const updatedAt = nonNeg(parsed.updatedAt) ?? now;
      const buckets = normalizeAccountBucketMap(parsed.buckets, updatedAt, now, maxAgeMs);
      if (Object.keys(buckets).length > 0) {
        out[topKey] = { accountKey: topKey, updatedAt, buckets };
      }
    }
  }

  return out;
}

export function readSharedQuota({
  baseDir = configDir(homedir()),
  now = Date.now(),
  accountKey = 'default',
  allowTopLevelFallback = false,
  maxAgeMs = MAX_CACHE_AGE_MS,
} = {}) {
  const parsed = readRawQuotaCache(quotaCachePath(baseDir));
  if (!parsed) return null;

  const requestedKey = typeof accountKey === 'string' && accountKey.trim() ? accountKey.trim() : 'default';
  const hasAccountsMap = Boolean(parsed.accounts && typeof parsed.accounts === 'object');

  // Prefer explicit per-account cache entry when present (multi-account safe).
  const accountEntry = hasAccountsMap ? parsed.accounts[requestedKey] : null;
  if (accountEntry && typeof accountEntry === 'object' && accountEntry.buckets && typeof accountEntry.buckets === 'object') {
    const updatedAt = nonNeg(accountEntry.updatedAt) ?? nonNeg(parsed.updatedAt) ?? now;
    const buckets = normalizeAccountBucketMap(accountEntry.buckets, updatedAt, now, maxAgeMs);
    return {
      accountKey: requestedKey,
      updatedAt,
      buckets,
    };
  }

  // In v2 multi-account caches, never cross-inherit another account's top-level buckets
  // (nor 'default' <-> named account) unless a read-only global viewer explicitly requests it.
  if (hasAccountsMap && !allowTopLevelFallback) {
    return null;
  }

  if (!parsed.buckets || typeof parsed.buckets !== 'object') return null;
  const cachedAccount =
    typeof parsed.accountKey === 'string' && parsed.accountKey.trim() ? parsed.accountKey.trim() : 'default';
  if (!allowTopLevelFallback && cachedAccount !== requestedKey) {
    return null;
  }
  const updatedAt = nonNeg(parsed.updatedAt) ?? now;
  const buckets = normalizeAccountBucketMap(parsed.buckets, updatedAt, now, maxAgeMs);
  return {
    accountKey: cachedAccount,
    updatedAt,
    buckets,
  };
}

export function mergeQuotaSnapshots(snapshots = [], now = Date.now()) {
  const merged = {};
  for (const item of snapshots) {
    if (!item || typeof item !== 'object') continue;
    const isWrapped = Object.hasOwn(item, 'quota');
    const snap = isWrapped ? item.quota : item;
    const obs = isWrapped ? nonNeg(item.observedAt) ?? now : now;
    if (!snap || typeof snap !== 'object') continue;
    for (const [id, raw] of Object.entries(snap)) {
      const incoming = normalizeQuotaBucket(raw, obs);
      if (!incoming) continue;
      const existing = merged[id] || null;
      const { bucket } = pickFresherBucket(incoming, existing, now);
      if (bucket) merged[id] = bucket;
    }
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

// Atomic rename protects readers, but two simultaneous read/modify/write cycles
// can still lose each other's changes. Lock only for writes and re-read inside.
function withQuotaWrite(baseDir, write) {
  mkdirSync(baseDir, { recursive: true });
  const lock = join(baseDir, '.quota-cache.lock');
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const deadline = performance.now() + 100;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: 'wx', mode: 0o600 });
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST' || performance.now() >= deadline) throw err;
      // An interrupted statusline worker can leave an orphaned lock.
      const stat = statSync(lock, { throwIfNoEntry: false });
      if (!stat) continue;
      if (Date.now() - stat.mtimeMs > 5000) rmSync(lock, { force: true });
      else Atomics.wait(wait, 0, 0, 2);
    }
  }
  try {
    return write();
  } finally {
    if (readFileSync(lock, 'utf8') === token) rmSync(lock, { force: true });
  }
}

function updateAccountCache(baseDir, key, now, updateTopLevel, edit) {
  return withQuotaWrite(baseDir, () => {
    const path = quotaCachePath(baseDir);
    const raw = readRawQuotaCache(path);
    const accounts = {};
    for (const [id, { updatedAt, buckets }] of Object.entries(collectAccounts(raw, now, MAX_ACCOUNT_QUOTA_RETENTION_MS))) {
      accounts[id] = { updatedAt, buckets };
    }
    const result = edit(accounts[key]);
    if (!result.changed) return result;
    accounts[key] = { updatedAt: now, buckets: result.buckets };
    const accountKey = !updateTopLevel && accounts[raw?.accountKey] ? raw.accountKey : key;
    const payload = { version: 2, accountKey, ...accounts[accountKey], accounts };
    writeFileAtomic(path, JSON.stringify(payload) + '\n');
    return result;
  });
}

function reconcileQuota(rawQuota, existingCache, { now, previousQuota, previousRenderAt, sessionStartedAt }) {
  const nextCacheBuckets = existingCache ? { ...existingCache.buckets } : {};
  const mergedQuota = { ...rawQuota };

  let anyAdopted = false;
  let cacheDirty = !existingCache;
  let replenished = false;

  for (const [id, rawBucket] of Object.entries(rawQuota)) {
    if (!rawBucket || typeof rawBucket !== 'object' || rawBucket.disabled === true) continue;
    const incoming = normalizeQuotaBucket(rawBucket, now);
    if (!incoming) continue;

    const cached = nextCacheBuckets[id] || null;
    const previous = normalizeQuotaBucket(previousQuota?.[id], 0);
    if (previous && sessionStartedAt != null) previous.observedAt = sessionStartedAt;
    // Old sessions only saved the displayed balance. On the first redraw after
    // upgrading, respect a newer account snapshot unless a new window started.
    if (cached && !previous && previousRenderAt != null && previousRenderAt < cached.observedAt &&
        cached.observedAt <= now && !isBucketResetDue(cached, now)) {
      mergedQuota[id] = materializeBucket(rawBucket, cached, now);
      anyAdopted = true;
      continue;
    }
    const { bucket: winner, source, changedCache } = pickFresherBucket(incoming, cached, now, previous);
    if (!winner) continue;

    if (source === 'cached') {
      mergedQuota[id] = materializeBucket(rawBucket, winner, now);
      anyAdopted = true;
    } else if (changedCache) {
      if (!cached || balanceDelta(winner, cached) > FRACTION_EPSILON ||
          (cached.reset_ts !== null && cached.reset_ts <= now && winner.reset_ts > now)) {
        replenished = true;
      }
      nextCacheBuckets[id] = winner;
      cacheDirty = true;
    }
  }

  return {
    quota: anyAdopted ? mergedQuota : rawQuota,
    buckets: nextCacheBuckets,
    changed: cacheDirty && Object.keys(nextCacheBuckets).length > 0,
    replenished,
  };
}

export function syncSharedQuota(rawQuota, options) {
  return syncSharedQuotaState(rawQuota, options).quota;
}

export function syncSharedQuotaState(
  rawQuota,
  {
    baseDir = configDir(homedir()), now = Date.now(), accountKey = 'default', updateTopLevel = true,
    previousQuota = null, previousRenderAt = null, sessionStartedAt = null,
  } = {},
) {
  if (!rawQuota || typeof rawQuota !== 'object') return { quota: rawQuota };

  const resolvedKey = typeof accountKey === 'string' && accountKey.trim() ? accountKey.trim() : 'default';
  const reconcile = (entry) => reconcileQuota(rawQuota, entry, { now, previousQuota, previousRenderAt, sessionStartedAt });
  const preview = reconcile(readSharedQuota({ baseDir, now, accountKey: resolvedKey, maxAgeMs: MAX_ACCOUNT_QUOTA_RETENTION_MS }));
  if (!preview.changed) return preview;

  try {
    return updateAccountCache(baseDir, resolvedKey, now, updateTopLevel, reconcile);
  } catch {
    // Quota storage is optional. Always render a frame, even on a busy or read-only disk.
    return { quota: preview.quota, failed: true };
  }
}

export function replaceAccountQuotaSnapshot(
  accountKey,
  rawQuota,
  { baseDir = configDir(homedir()), now = Date.now() } = {},
) {
  const key = typeof accountKey === 'string' && accountKey.trim() ? accountKey.trim() : 'default';
  if (!rawQuota || typeof rawQuota !== 'object') return null;

  const nextBuckets = {};
  for (const [id, rawBucket] of Object.entries(rawQuota)) {
    if (!rawBucket || typeof rawBucket !== 'object' || rawBucket.disabled === true) continue;
    const norm = normalizeQuotaBucket(rawBucket, now);
    if (norm) nextBuckets[id] = norm;
  }
  if (Object.keys(nextBuckets).length === 0) return null;

  updateAccountCache(baseDir, key, now, false, () => ({ changed: true, buckets: nextBuckets }));
  return nextBuckets;
}
