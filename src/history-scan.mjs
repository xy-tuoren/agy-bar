import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { configDir } from './config.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { createCostEstimator } from './pricing.mjs';
import { decodePbFields, getDbVersionStamp, parseStepTimingMetadata } from './step-timing.mjs';

const MODEL_ENUM_MAP = Object.freeze({
  1535: 'Gemini 4 Neon',     // XHigh
  1532: 'Gemini 4 Neon',     // High
  1530: 'Gemini 4 Hydrogen', // High (tiered)
  1527: 'Gemini 4 Hydrogen', // Low
  1525: 'Gemini 4 Hydrogen', // High
  1437: 'Gemini 4 Carbon',   // Medium
  1427: 'Gemini 4 Carbon',   // High
  1417: 'Gemini 4 Argon',
  1402: 'Claude Opus 5.5',   // High
  1401: 'Claude Opus 5.5',   // Medium
  1318: 'Gemini 3.8 Flash',
  1319: 'Gemini 3.8 Flash',
});

const CACHE_SCHEMA_VERSION = 2;
const ROW_BATCH_SIZE = 256;
const UNRESOLVED_MODEL_RE = /^Model #(\d+)$/;
const EFFORT_SUFFIX_RE = /\s*\((?:low|medium|high|xhigh|max|latest)\)\s*$/i;
const UPPERCASE_MODEL_TOKENS = new Set(['gpt', 'oss', 'ai']);

export function extractUnresolvedEnumId(modelName) {
  if (typeof modelName !== 'string') return null;
  const match = UNRESOLVED_MODEL_RE.exec(modelName.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function formatModelIdToName(rawModelId) {
  const raw = typeof rawModelId === 'string' ? rawModelId.trim() : '';
  if (!raw || raw.length > 160 || /[\x00-\x1f\x7f]/.test(raw) || /^MODEL_PLACEHOLDER_/i.test(raw)) {
    return null;
  }
  let cleaned = raw.replace(/^(?:google|gemini-api|anthropic|vertex_ai)\//i, '').trim();
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned
      .replace(/-(?:tiered-(?:low|medium|high|xhigh|max)|low|medium|high|xhigh|max|trial|preview|latest|exp|n)$/i, '')
      .replace(/-20\d{6}$/i, '');
  } while (cleaned !== prev);
  // Merge hyphenated version pairs like claude-opus-5-5 -> claude-opus-5.5.
  cleaned = cleaned.replace(/(^|-)(\d+)-(\d+)(?=-|$)/g, '$1$2.$3');
  const parts = cleaned.split(/[-_\s]+/).filter(Boolean);
  if (parts.length === 0) return null;
  return parts
    .map((tok) => {
      const lower = tok.toLowerCase();
      if (/^\d/.test(tok)) return tok;
      if (UPPERCASE_MODEL_TOKENS.has(lower)) return lower.toUpperCase();
      return lower[0].toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

export function normalizeDiscoveredModelName(displayName, modelId = null) {
  if (typeof displayName === 'string') {
    const cleaned = displayName.trim().replace(EFFORT_SUFFIX_RE, '').trim();
    if (
      cleaned &&
      cleaned.length <= 160 &&
      !/[\x00-\x1f\x7f]/.test(cleaned) &&
      !UNRESOLVED_MODEL_RE.test(cleaned) &&
      cleaned.toLowerCase() !== 'unknown' &&
      !/^MODEL_PLACEHOLDER_/i.test(cleaned)
    ) {
      return cleaned;
    }
  }
  return formatModelIdToName(modelId);
}

// Extracts ONLY model enum -> display name/model ID from gen_metadata (never reads prompt or chat text).
export function parseGenMetadataModelEntry(data) {
  if (!data) return null;
  try {
    const top = decodePbFields(data);
    if (!Buffer.isBuffer(top[1])) return null;
    const inner = decodePbFields(top[1]);
    let enumId = typeof inner[3] === 'number' && Number.isSafeInteger(inner[3]) && inner[3] > 0 ? inner[3] : null;
    if (!enumId && Buffer.isBuffer(inner[4])) {
      try {
        const usage = decodePbFields(inner[4]);
        if (typeof usage[1] === 'number' && Number.isSafeInteger(usage[1]) && usage[1] > 0) enumId = usage[1];
      } catch {
        // Ignore malformed nested usage sub-message.
      }
    }
    if (!enumId) return null;
    const rawDisplay =
      Buffer.isBuffer(inner[21]) && inner[21].length > 0 && inner[21].length <= 160
        ? inner[21].toString('utf8')
        : null;
    const rawModelId =
      Buffer.isBuffer(inner[19]) && inner[19].length > 0 && inner[19].length <= 160
        ? inner[19].toString('utf8')
        : null;
    const name = normalizeDiscoveredModelName(rawDisplay, rawModelId);
    return name ? { enumId, name } : null;
  } catch {
    return null;
  }
}

function sanitizeLearnedEnums(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const id = Number(k);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const name = normalizeDiscoveredModelName(v, null);
    if (name) out[id] = name;
  }
  return out;
}

export function resolveModelEnum(enumId, learnedEnums = null) {
  if (typeof enumId !== 'number' || !Number.isFinite(enumId)) return 'Unknown';
  const learned =
    learnedEnums && typeof learnedEnums[enumId] === 'string' && learnedEnums[enumId].trim()
      ? learnedEnums[enumId].trim()
      : null;
  return learned || MODEL_ENUM_MAP[enumId] || `Model #${enumId}`;
}

// Pure parser: extracts ONLY numeric timestamps and token counts from step_type=15 metadata.
// Never inspects prompt or reply content.
export function parseStepUsageMetadata(metadata, { session = 'unknown', source = 'cli', modelEnums = null } = {}) {
  if (!metadata) return null;
  try {
    const f = decodePbFields(metadata);
    if (!Buffer.isBuffer(f[9])) return null;
    const u = decodePbFields(f[9]);

    const input = typeof u[2] === 'number' && u[2] >= 0 ? u[2] : 0;
    const output = typeof u[3] === 'number' && u[3] >= 0 ? u[3] : 0;
    const cacheRead = typeof u[5] === 'number' && u[5] >= 0 ? u[5] : 0;
    const visibleOutput = typeof u[9] === 'number' && u[9] >= 0 ? u[9] : 0;
    const thinking = typeof u[10] === 'number' && u[10] >= 0 ? u[10] : 0;
    if (input + output + cacheRead === 0) return null;

    // Reuse f and u already decoded above instead of decoding metadata and f[9] a second time.
    const timing = parseStepTimingMetadata(metadata, null, { fields: f, usage: u });
    const ts = timing?.completedAtMs ?? timing?.createdAtMs ?? null;
    if (!ts || ts <= 0) return null;

    let tokPerSec = null;
    if (timing?.streamMs >= 400) {
      const streamTokens = visibleOutput > 0 ? visibleOutput : output;
      const rate = streamTokens / (timing.streamMs / 1000);
      if (rate > 0 && rate < 600) tokPerSec = Math.round(rate * 10) / 10;
    }
    if (tokPerSec === null && output > 0 && timing?.totalMs >= 200) {
      const rate = output / (timing.totalMs / 1000);
      if (rate > 0 && rate < 600) tokPerSec = Math.round(rate * 10) / 10;
    }

    return {
      ts,
      session: String(session).slice(0, 16),
      source,
      model: resolveModelEnum(u[1], modelEnums),
      effort: null,
      input,
      output,
      cacheRead,
      cacheWrite: 0,
      thinking,
      ttftMs: timing?.ttftMs ?? null,
      durationMs: timing?.totalMs ?? null,
      tokPerSec,
    };
  } catch {
    return null;
  }
}

export function scanCachePath(baseDir = configDir(homedir())) {
  return join(baseDir, 'scan-cache.json');
}

export function usageSummaryPath(baseDir = configDir(homedir())) {
  return join(baseDir, 'usage-summary.json');
}

function localDateKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function normalizeParentMap(parentMap) {
  const map = new Map();
  if (!parentMap) return map;
  const entries = parentMap instanceof Map ? parentMap.entries() : Object.entries(parentMap);
  for (const [child, parent] of entries) {
    const c = child ? String(child).trim().slice(0, 16) : '';
    const p = parent ? String(parent).trim().slice(0, 16) : '';
    if (c && p && c !== p) map.set(c, p);
  }
  return map;
}

export async function readConversationParentMap({ home = homedir(), dbPaths = null } = {}) {
  const map = new Map();
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return map;
  }

  const targets = dbPaths || [
    join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'),
    join(home, '.gemini', 'antigravity', 'conversation_summaries.db'),
  ];

  for (const dbPath of targets) {
    if (!existsSync(dbPath)) continue;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      // Read ONLY conversation ID parent links (never reads titles, previews, or chat text).
      try {
        const rows = db
          .prepare("SELECT conversation_id, parent_conversation_id FROM conversation_summaries WHERE parent_conversation_id IS NOT NULL AND parent_conversation_id != ''")
          .all();
        for (const r of rows) {
          const c = r?.conversation_id ? String(r.conversation_id).trim().slice(0, 16) : '';
          const p = r?.parent_conversation_id ? String(r.parent_conversation_id).trim().slice(0, 16) : '';
          if (c && p && c !== p) map.set(c, p);
        }
      } catch {
        // Ignore if table/column does not exist in this AGY version.
      }
      try {
        const rows = db.prepare('SELECT conversation_id, parent_id FROM conversation_parents').all();
        for (const r of rows) {
          const c = r?.conversation_id ? String(r.conversation_id).trim().slice(0, 16) : '';
          const p = r?.parent_id ? String(r.parent_id).trim().slice(0, 16) : '';
          if (c && p && c !== p && !map.has(c)) map.set(c, p);
        }
      } catch {
        // Ignore if table does not exist.
      }
    } catch {
      // Skip locked or unreadable summary DBs cleanly.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  return map;
}

export function computeUsageSummary(
  entries,
  {
    now = Date.now(),
    parentMap = null,
    home = homedir(),
    baseDir = configDir(home),
    customPricing = undefined,
    pricingCache = undefined,
    useLocalSources = true,
  } = {},
) {
  const nowDate = new Date(now);
  const todayKey = localDateKey(now);
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const tomorrowStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1).getTime();
  const weekStart = todayStart - 6 * 24 * 60 * 60 * 1000;
  const monthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();
  const recentCutoff = now - 48 * 60 * 60 * 1000;
  const parents = normalizeParentMap(parentMap);
  const estimate = createCostEstimator({ home, baseDir, customPricing, pricingCache, useLocalSources });
  const lineageCache = new Map();

  const sessionLineage = (sid) => {
    const cached = lineageCache.get(sid);
    if (cached) return cached;
    const chain = [];
    const seen = new Set();
    let cur = sid;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      cur = parents.get(cur) || null;
    }
    lineageCache.set(sid, chain);
    return chain;
  };

  let todayTokens = 0;
  let weekTokens = 0;
  let monthTokens = 0;
  let totalTokens = 0;
  let todayCostUsd = 0;
  const sessionCosts = new Map();
  const recentSessions = new Set();

  for (const e of entries || []) {
    const tok = (Number(e.input) || 0) + (Number(e.output) || 0) + (Number(e.cacheRead) || 0) + (Number(e.cacheWrite) || 0);
    if (tok <= 0) continue;
    totalTokens += tok;
    const isToday = typeof e.ts === 'number' && e.ts >= todayStart && e.ts < tomorrowStart;
    if (typeof e.ts === 'number') {
      if (isToday) todayTokens += tok;
      if (e.ts >= weekStart) weekTokens += tok;
      if (e.ts >= monthStart) monthTokens += tok;
    }

    const sid = e.session ? String(e.session).slice(0, 16) : null;
    const lineage = sid ? sessionLineage(sid) : [];
    if (lineage.length > 0 && typeof e.ts === 'number' && e.ts >= recentCutoff) {
      for (const id of lineage) recentSessions.add(id);
    }

    const est = estimate(e);
    if (est.priced && est.costUsd > 0) {
      if (isToday) todayCostUsd += est.costUsd;
      for (const id of lineage) {
        sessionCosts.set(id, (sessionCosts.get(id) || 0) + est.costUsd);
      }
    }
  }

  const recentSessionCosts = {};
  for (const sid of recentSessions) {
    const cost = sessionCosts.get(sid);
    if (cost && cost > 0) {
      recentSessionCosts[sid] = Math.round(cost * 10_000) / 10_000;
    }
  }

  return {
    updatedAt: now,
    date: todayKey,
    todayTokens,
    weekTokens,
    monthTokens,
    totalTokens,
    todayCostUsd: Math.round(todayCostUsd * 10_000) / 10_000,
    recentSessionCosts,
  };
}

export function readUsageSummary({ baseDir = configDir(homedir()) } = {}) {
  const path = usageSummaryPath(baseDir);
  try {
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (
      parsed &&
      typeof parsed.totalTokens === 'number' &&
      typeof parsed.todayTokens === 'number' &&
      typeof parsed.weekTokens === 'number' &&
      typeof parsed.monthTokens === 'number' &&
      typeof parsed.todayCostUsd === 'number'
    ) {
      return parsed;
    }
  } catch {
    // Ignore corrupt or legacy summary snapshot so it refreshes cleanly.
  }
  return null;
}

export function saveUsageSummary(summary, { baseDir = configDir(homedir()) } = {}) {
  const path = usageSummaryPath(baseDir);
  try {
    writeFileAtomic(path, JSON.stringify(summary) + '\n');
  } catch {
    // Ignore write failures silently.
  }
  return summary;
}

function attachSessionCost(summary, sessionId) {
  if (!summary) return null;
  const sid = sessionId ? String(sessionId).slice(0, 16) : null;
  const sessionCostUsd =
    sid && summary.recentSessionCosts && typeof summary.recentSessionCosts[sid] === 'number'
      ? summary.recentSessionCosts[sid]
      : null;
  return sessionCostUsd !== null ? { ...summary, sessionCostUsd } : summary;
}

function snapshotWhileScanning(existing, todayKey, sessionId) {
  if (!existing || existing.partial) return { partial: true };
  if (existing.date === todayKey) return attachSessionCost(existing, sessionId);
  // Across midnight only the all-time total from the previous snapshot is still applicable.
  return { totalTokens: existing.totalTokens };
}

export function isUsageSummaryFresh(summary, { now = Date.now(), maxAgeMs = 5 * 60_000, hasRunningSubagents = false } = {}) {
  const ttl = hasRunningSubagents ? Math.min(maxAgeMs, 20_000) : maxAgeMs;
  return Boolean(
    summary && !summary.partial && summary.date === localDateKey(now) &&
    typeof summary.updatedAt === 'number' && now - summary.updatedAt < ttl,
  );
}

export async function getOrRefreshUsageSummary({
  home = homedir(),
  baseDir = configDir(home),
  now = Date.now(),
  maxAgeMs = 5 * 60_000,
  sessionId = null,
  deltaTokens = 0,
  deltaCostUsd = 0,
  hasRunningSubagents = false,
  allowScan = true,
  requestRefresh = null,
  fallbackEntries = null,
  parentMap = null,
} = {}) {
  const todayKey = localDateKey(now);
  const existing = readUsageSummary({ baseDir });
  const shortSid = sessionId ? String(sessionId).slice(0, 16) : null;
  if (isUsageSummaryFresh(existing, { now, maxAgeMs, hasRunningSubagents })) {
    if (deltaTokens > 0 || deltaCostUsd > 0) {
      const nextRecent = { ...(existing.recentSessionCosts || {}) };
      if (shortSid && deltaCostUsd > 0) {
        nextRecent[shortSid] = Math.round(((nextRecent[shortSid] || 0) + deltaCostUsd) * 10_000) / 10_000;
      }
      const bumped = {
        ...existing,
        todayTokens: existing.todayTokens + deltaTokens,
        weekTokens: existing.weekTokens + deltaTokens,
        monthTokens: existing.monthTokens + deltaTokens,
        totalTokens: existing.totalTokens + deltaTokens,
        todayCostUsd: Math.round((existing.todayCostUsd + deltaCostUsd) * 10_000) / 10_000,
        recentSessionCosts: nextRecent,
      };
      return attachSessionCost(saveUsageSummary(bumped, { baseDir }), sessionId);
    }
    return attachSessionCost(existing, sessionId);
  }

  if (allowScan) {
    if (requestRefresh) {
      if (await requestRefresh({ home, baseDir, now })) {
        return snapshotWhileScanning(existing, todayKey, sessionId);
      }
    } else {
      const scan = await scanConversationHistory({ home, baseDir });
      if (scan.incomplete) return snapshotWhileScanning(existing, todayKey, sessionId);
      if (scan.supported && (scan.entries.length || !fallbackEntries?.length)) {
        const resolvedParents = parentMap || (scan.entries.length ? await readConversationParentMap({ home }) : null);
        const summary = computeUsageSummary(scan.entries, { now, parentMap: resolvedParents, home, baseDir });
        return attachSessionCost(saveUsageSummary(summary, { baseDir }), sessionId);
      }
    }
  }

  if (Array.isArray(fallbackEntries) && fallbackEntries.length > 0) {
    const summary = computeUsageSummary(fallbackEntries, { now, parentMap, home, baseDir });
    return attachSessionCost(saveUsageSummary(summary, { baseDir }), sessionId);
  }

  if (existing) {
    const rolled =
      existing.date === todayKey
        ? { ...existing, recentSessionCosts: { ...(existing.recentSessionCosts || {}) } }
        : { ...existing, date: todayKey, todayTokens: 0, todayCostUsd: 0, recentSessionCosts: { ...(existing.recentSessionCosts || {}) }, updatedAt: now };
    if (deltaTokens > 0 || deltaCostUsd > 0) {
      rolled.todayTokens += deltaTokens;
      rolled.weekTokens += deltaTokens;
      rolled.monthTokens += deltaTokens;
      rolled.totalTokens += deltaTokens;
      rolled.todayCostUsd = Math.round((rolled.todayCostUsd + deltaCostUsd) * 10_000) / 10_000;
      if (shortSid && deltaCostUsd > 0) {
        rolled.recentSessionCosts[shortSid] = Math.round(((rolled.recentSessionCosts[shortSid] || 0) + deltaCostUsd) * 10_000) / 10_000;
      }
    }
    return attachSessionCost(saveUsageSummary(rolled, { baseDir }), sessionId);
  }

  return null;
}

function loadScanCache(cacheFile) {
  try {
    if (!existsSync(cacheFile)) return { version: CACHE_SCHEMA_VERSION, modelEnums: {}, files: {} };
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (parsed?.version === CACHE_SCHEMA_VERSION && parsed.files && typeof parsed.files === 'object') {
      return {
        version: CACHE_SCHEMA_VERSION,
        modelEnums: sanitizeLearnedEnums(parsed.modelEnums),
        files: parsed.files,
      };
    }
  } catch {
    // Ignore corrupted cache and rebuild cleanly.
  }
  return { version: CACHE_SCHEMA_VERSION, modelEnums: {}, files: {} };
}

function saveScanCache(cacheFile, cache) {
  try {
    writeFileAtomic(cacheFile, JSON.stringify(cache));
  } catch {
    // Ignore write failures silently.
  }
}

function healEntriesWithEnums(entries, learnedEnums) {
  let healed = false;
  let hasUnresolved = false;
  for (const e of entries || []) {
    const id = extractUnresolvedEnumId(e?.model);
    if (id === null) continue;
    const resolved = resolveModelEnum(id, learnedEnums);
    if (resolved !== e.model) {
      e.model = resolved;
      healed = true;
    } else {
      hasUnresolved = true;
    }
  }
  return { healed, hasUnresolved };
}

function* genMetadataRows(db) {
  const sql = 'SELECT data FROM gen_metadata';
  const statement = db.prepare(sql);
  if (typeof statement.iterate === 'function') {
    yield* statement.iterate();
    return;
  }
  const paged = db.prepare(`${sql} LIMIT ? OFFSET ?`);
  for (let offset = 0; ; offset += ROW_BATCH_SIZE) {
    const rows = paged.all(ROW_BATCH_SIZE, offset);
    yield* rows;
    if (rows.length < ROW_BATCH_SIZE) return;
  }
}

async function discoverDbModelEnums(db, neededEnums) {
  const discovered = {};
  if (!neededEnums || neededEnums.size === 0) return discovered;
  const remaining = new Set(neededEnums);
  let rows = 0;
  try {
    for (const row of genMetadataRows(db)) {
      const parsed = parseGenMetadataModelEntry(row?.data);
      if (parsed) {
        discovered[parsed.enumId] = parsed.name;
        remaining.delete(parsed.enumId);
        if (remaining.size === 0) break;
      }
      if (++rows % ROW_BATCH_SIZE === 0) await yieldToEventLoop();
    }
  } catch {
    // Older or synthetic DBs may not have a gen_metadata table; ignore cleanly.
  }
  return discovered;
}

// Fallback correlator when a future AGY schema omits/changes gen_metadata:
// matches still-unresolved `Model #<id>` entries against statusline telemetry in ledger.jsonl / sessions/*.json.
export function learnModelEnumsFromLocalTelemetry(entries, { baseDir = configDir(homedir()), learnedEnums = {} } = {}) {
  const unresolvedBySession = new Map();
  const sessionEnums = new Map();
  for (const e of entries || []) {
    const sid = e?.session ? String(e.session).slice(0, 16) : null;
    if (!sid) continue;
    const id = extractUnresolvedEnumId(e.model);
    if (id !== null) {
      if (!unresolvedBySession.has(sid)) unresolvedBySession.set(sid, []);
      unresolvedBySession.get(sid).push({ id, ts: e.ts, output: e.output });
    }
    if (!sessionEnums.has(sid)) sessionEnums.set(sid, new Set());
    sessionEnums.get(sid).add(id !== null ? `enum:${id}` : e.model);
  }
  if (unresolvedBySession.size === 0) return {};

  const votes = new Map(); // enumId -> Map(modelName -> count)
  const addVote = (enumId, modelName, weight = 1) => {
    const name = normalizeDiscoveredModelName(modelName, null);
    if (!name) return;
    if (!votes.has(enumId)) votes.set(enumId, new Map());
    const counts = votes.get(enumId);
    counts.set(name, (counts.get(name) || 0) + weight);
  };

  // 1) Correlate against ledger.jsonl by (session, timestamp +/- 30s, output token match).
  const ledgerFile = join(baseDir, 'ledger.jsonl');
  if (existsSync(ledgerFile)) {
    try {
      const ledgerBySession = new Map();
      const lines = readFileSync(ledgerFile, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const rec = JSON.parse(trimmed);
          const sid = rec?.session ? String(rec.session).slice(0, 16) : null;
          if (!sid || !unresolvedBySession.has(sid) || typeof rec.ts !== 'number' || !rec.model) continue;
          if (!ledgerBySession.has(sid)) ledgerBySession.set(sid, []);
          ledgerBySession.get(sid).push(rec);
        } catch {
          // Skip malformed lines.
        }
      }

      for (const [sid, list] of unresolvedBySession.entries()) {
        const ledgerList = ledgerBySession.get(sid);
        if (!ledgerList || ledgerList.length === 0) continue;
        for (const item of list) {
          let best = null;
          let bestScore = Infinity;
          for (const rec of ledgerList) {
            const diff = Math.abs(rec.ts - item.ts);
            if (diff > 30_000) continue;
            const exactOut = typeof rec.output === 'number' && rec.output > 0 && rec.output === item.output;
            const score = exactOut ? diff : diff + 100_000;
            if (score < bestScore) {
              bestScore = score;
              best = rec;
            }
          }
          if (best) addVote(item.id, best.model, bestScore < 100_000 ? 2 : 1);
        }
      }
    } catch {
      // Ignore unreadable ledger.
    }
  }

  // 2) Fallback to sessions/*.json for single-model sessions still unresolved.
  const sessDir = join(baseDir, 'sessions');
  if (existsSync(sessDir)) {
    try {
      for (const file of readdirSync(sessDir)) {
        if (!file.endsWith('.json')) continue;
        const sid = file.slice(0, 16);
        if (!unresolvedBySession.has(sid)) continue;
        // Only infer from session snapshot when every step in that session used the same enum.
        const distinct = sessionEnums.get(sid);
        if (!distinct || distinct.size !== 1) continue;
        const onlyId = unresolvedBySession.get(sid)[0]?.id;
        if (!onlyId || votes.has(onlyId)) continue;
        try {
          const snap = JSON.parse(readFileSync(join(sessDir, file), 'utf8'));
          if (snap?.model) addVote(onlyId, snap.model, 1);
        } catch {
          // Skip malformed session snapshot.
        }
      }
    } catch {
      // Ignore unreadable sessions dir.
    }
  }

  const discovered = {};
  for (const [enumId, counts] of votes.entries()) {
    if (learnedEnums[enumId]) continue;
    let total = 0;
    let topName = null;
    let topVotes = 0;
    for (const [name, c] of counts.entries()) {
      total += c;
      if (c > topVotes) {
        topVotes = c;
        topName = name;
      }
    }
    if (topName && total > 0 && topVotes / total >= 0.75) {
      discovered[enumId] = topName;
    }
  }
  return discovered;
}

export function defaultConversationRoots(home = homedir()) {
  return [
    { source: 'cli', dir: join(home, '.gemini', 'antigravity-cli', 'conversations') },
    { source: 'desktop', dir: join(home, '.gemini', 'antigravity', 'conversations') },
  ];
}

// The native iterator holds a SQLite read snapshot and streams metadata without materializing a whole DB.
// The paged fallback also runs in the same read transaction on early experimental node:sqlite builds.
function* usageRows(db) {
  const sql = 'SELECT metadata FROM steps WHERE step_type = 15 AND status = 3';
  const statement = db.prepare(sql);
  if (typeof statement.iterate === 'function') {
    yield* statement.iterate();
    return;
  }
  const paged = db.prepare(`${sql} LIMIT ? OFFSET ?`);
  for (let offset = 0; ; offset += ROW_BATCH_SIZE) {
    const rows = paged.all(ROW_BATCH_SIZE, offset);
    yield* rows;
    if (rows.length < ROW_BATCH_SIZE) return;
  }
}

async function readDbUsage(DatabaseSync, path, session, source, { learnedEnums = null } = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const entries = [];
    const unresolvedEnums = new Set();
    let rows = 0;
    for (const row of usageRows(db)) {
      const entry = parseStepUsageMetadata(row.metadata, { session, source, modelEnums: learnedEnums });
      if (entry) {
        entries.push(entry);
        const unresolvedId = extractUnresolvedEnumId(entry.model);
        if (unresolvedId !== null) unresolvedEnums.add(unresolvedId);
      }
      if (++rows % ROW_BATCH_SIZE === 0) await yieldToEventLoop();
    }

    let discoveredEnums = {};
    if (unresolvedEnums.size > 0) {
      discoveredEnums = await discoverDbModelEnums(db, unresolvedEnums);
      if (Object.keys(discoveredEnums).length > 0) {
        const merged = learnedEnums ? Object.assign(learnedEnums, discoveredEnums) : discoveredEnums;
        healEntriesWithEnums(entries, merged);
      }
    }
    return { entries, discoveredEnums, enumProbed: true };
  } finally {
    db.close(); // Releases the read transaction, including on parse/query failure.
  }
}

export async function scanConversationHistory({
  home = homedir(),
  baseDir = configDir(home),
  roots = null,
  sourceFilter = 'all',
  useCache = true,
} = {}) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return { supported: false, entries: [], scannedDbs: 0, cachedDbs: 0, incomplete: false };
  }

  const cacheFile = scanCachePath(baseDir);
  const loadedCache = useCache ? loadScanCache(cacheFile) : { version: CACHE_SCHEMA_VERSION, modelEnums: {}, files: {} };
  const files = loadedCache.files;
  const learnedEnums = loadedCache.modelEnums;
  const listedDirs = new Set();
  const seen = new Set();
  const pending = [];
  const groups = [];
  let scannedDbs = 0;
  let cachedDbs = 0;
  let dirty = false;
  let enumsExpanded = false;
  let incomplete = false;

  // Freeze the work list once per pass. Writes to an active conversation cannot move it ahead of older DBs.
  for (const { source, dir } of roots || defaultConversationRoots(home)) {
    if (sourceFilter !== 'all' && source !== sourceFilter) continue;
    let names;
    try {
      names = readdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOENT') listedDirs.add(dir);
      else incomplete = true;
      continue;
    }
    listedDirs.add(dir);
    for (const name of names) {
      if (!name.endsWith('.db')) continue;
      const path = join(dir, name);
      seen.add(path);
      const stamp = getDbVersionStamp(path); // Includes SQLite WAL changes before checkpoint.
      const previous = files[path];
      if (stamp && previous?.stamp === stamp && Array.isArray(previous.entries)) {
        const { healed, hasUnresolved } = healEntriesWithEnums(previous.entries, learnedEnums);
        if (healed) dirty = true;
        if (hasUnresolved && !previous.enumProbed) {
          // Legacy cache entry has unresolved `Model #<id>` and has not probed gen_metadata yet.
          pending.push({ path, stamp, session: name.slice(0, -3), source });
        } else {
          cachedDbs++;
          groups.push(previous.entries);
        }
      } else {
        pending.push({ path, stamp, session: name.slice(0, -3), source });
      }
    }
  }

  for (const { path, stamp, session, source } of pending) {
    try {
      const { entries, discoveredEnums, enumProbed } = await readDbUsage(DatabaseSync, path, session, source, {
        learnedEnums,
      });
      if (Object.keys(discoveredEnums).length > 0) {
        enumsExpanded = true;
      }
      groups.push(entries);
      if (stamp) {
        files[path] = { stamp, entries, enumProbed };
        dirty = true;
      }
      scannedDbs++;
    } catch (err) {
      // A new/legacy DB may not have a usable steps table yet. Recheck it on the next pass.
      const code = err?.errcode & 0xff;
      const unknownSchema = code === 1 && /^no such (table|column):/i.test(err.message);
      if (!files[path] && (unknownSchema || code === 26 /* SQLITE_NOTADB */)) continue;
      // A transient read error must never cache an empty DB or publish an undercount.
      incomplete = true;
      if (Array.isArray(files[path]?.entries)) groups.push(files[path].entries);
    }
  }

  let allEntries = groups.flat();

  // Propagate newly discovered enum mappings to earlier-cached DBs in the same pass.
  if (enumsExpanded) {
    const { healed } = healEntriesWithEnums(allEntries, learnedEnums);
    if (healed) dirty = true;
  }

  // Layer 3 safety net: if any `Model #<id>` still remains unresolved (e.g. DB lacked gen_metadata),
  // correlate against statusline ledger.jsonl / sessions/*.json and heal automatically.
  if (allEntries.some((e) => extractUnresolvedEnumId(e?.model) !== null)) {
    const fromTelemetry = learnModelEnumsFromLocalTelemetry(allEntries, { baseDir, learnedEnums });
    if (Object.keys(fromTelemetry).length > 0) {
      Object.assign(learnedEnums, fromTelemetry);
      const { healed } = healEntriesWithEnums(allEntries, learnedEnums);
      if (healed) dirty = true;
    }
  }

  if (useCache) {
    for (const path of Object.keys(files)) {
      if (listedDirs.has(dirname(path)) && !seen.has(path)) {
        delete files[path];
        dirty = true;
      }
    }
    if (dirty) saveScanCache(cacheFile, { version: CACHE_SCHEMA_VERSION, modelEnums: learnedEnums, files });
  }
  return { supported: true, entries: allEntries, scannedDbs, cachedDbs, incomplete };
}
