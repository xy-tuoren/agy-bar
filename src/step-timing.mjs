import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const STEP_STATUS_WAITING = 9;

let cachedDatabaseSync;
function loadDatabaseSync() {
  if (cachedDatabaseSync !== undefined) return cachedDatabaseSync;
  try {
    const req = createRequire(import.meta.url);
    cachedDatabaseSync = req('node:sqlite').DatabaseSync || null;
  } catch {
    cachedDatabaseSync = null;
  }
  return cachedDatabaseSync;
}

// Cursor for readPbVarint; module-scoped so decoding does not allocate a closure per message.
// Synchronous and non-reentrant (readPbVarint never invokes callbacks), so this is race-free.
let pbVarintEnd = 0;

function readPbVarint(b, offset) {
  const len = b.length;
  let value = 0;
  let mult = 1;
  // Fast path: first 7 bytes stay below 2^49, where IEEE-754 doubles hold exact integers.
  for (let n = 0; n < 7; n++) {
    if (offset >= len) throw new Error('Incomplete protobuf varint');
    const byte = b[offset++];
    value += (byte & 127) * mult;
    if (byte < 128) {
      pbVarintEnd = offset;
      return value;
    }
    mult *= 128;
  }
  // Rare 8-10 byte varints: exact BigInt tail keeps Number(...) rounding identical to baseline.
  let big = BigInt(value);
  let shift = 49n;
  for (let n = 7; n < 10 && offset < len; n++, shift += 7n) {
    const byte = b[offset++];
    big |= BigInt(byte & 127) << shift;
    if (byte < 128) {
      pbVarintEnd = offset;
      return Number(big);
    }
  }
  throw new Error('Incomplete protobuf varint');
}

export function decodePbFields(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  let offset = 0;
  const fields = {};

  while (offset < b.length) {
    const tag = readPbVarint(b, offset);
    offset = pbVarintEnd;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      fields[field] = readPbVarint(b, offset);
      offset = pbVarintEnd;
    } else if (wire === 1) {
      if (offset + 8 > b.length) throw new Error('Incomplete fixed64');
      offset += 8;
    } else if (wire === 5) {
      if (offset + 4 > b.length) throw new Error('Incomplete fixed32');
      offset += 4;
    } else if (wire === 2) {
      const len = readPbVarint(b, offset);
      offset = pbVarintEnd;
      if (len < 0 || offset + len > b.length) throw new Error('Incomplete length-delimited field');
      fields[field] = b.subarray(offset, offset + len);
      offset += len;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wire}`);
    }
  }
  return fields;
}

function decodeTimestampMs(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  try {
    // Timestamp only has varint fields 1 (seconds) and 2 (nanos). Walk and validate every wire
    // field like decodePbFields, but skip allocating a field map and Buffer slices per timestamp.
    let offset = 0;
    let m1;
    let m2;
    while (offset < buf.length) {
      const tag = readPbVarint(buf, offset);
      offset = pbVarintEnd;
      const field = tag >>> 3;
      const wire = tag & 7;
      if (wire === 0) {
        const v = readPbVarint(buf, offset);
        offset = pbVarintEnd;
        if (field === 1) m1 = v;
        else if (field === 2) m2 = v;
      } else if (wire === 1) {
        if (offset + 8 > buf.length) throw new Error('Incomplete fixed64');
        offset += 8;
      } else if (wire === 5) {
        if (offset + 4 > buf.length) throw new Error('Incomplete fixed32');
        offset += 4;
      } else if (wire === 2) {
        const len = readPbVarint(buf, offset);
        offset = pbVarintEnd;
        if (len < 0 || offset + len > buf.length) throw new Error('Incomplete length-delimited field');
        // Non-varint assignment overwrites m1/m2 with a non-number in decodePbFields parity.
        if (field === 1) m1 = undefined;
        else if (field === 2) m2 = undefined;
        offset += len;
      } else {
        throw new Error(`Unsupported protobuf wire type: ${wire}`);
      }
    }
    const seconds = typeof m1 === 'number' && Number.isFinite(m1) && m1 > 0 ? m1 : null;
    const nanos = typeof m2 === 'number' && Number.isFinite(m2) && m2 >= 0 ? m2 : 0;
    return seconds !== null ? Math.round(seconds * 1000 + nanos / 1e6) : null;
  } catch {
    return null;
  }
}

// Reads ONLY numeric timing & token-count metadata from a completed PlannerResponse (step_type=15).
// Never inspects prompt/response payloads.
export function parseStepTimingMetadata(metadata, idx = null, predecoded = null) {
  if (!metadata) return null;
  try {
    const f = predecoded?.fields ?? decodePbFields(metadata);
    const createdAtMs = decodeTimestampMs(f[1]);
    const firstTokenAtMs = decodeTimestampMs(f[6]);
    const finishedGenAtMs = decodeTimestampMs(f[7]);
    const completedAtMs = decodeTimestampMs(f[8]) ?? finishedGenAtMs;

    const ttftMs =
      createdAtMs !== null && firstTokenAtMs !== null && firstTokenAtMs >= createdAtMs && firstTokenAtMs - createdAtMs <= 600_000
        ? firstTokenAtMs - createdAtMs
        : null;

    const streamEnd = finishedGenAtMs ?? completedAtMs;
    const streamMs =
      firstTokenAtMs !== null && streamEnd !== null && streamEnd >= firstTokenAtMs && streamEnd - firstTokenAtMs <= 600_000
        ? streamEnd - firstTokenAtMs
        : null;

    const totalMs =
      createdAtMs !== null && completedAtMs !== null && completedAtMs >= createdAtMs && completedAtMs - createdAtMs <= 900_000
        ? completedAtMs - createdAtMs
        : null;

    let outputTokens = null;
    let visibleOutputTokens = null;
    if (Buffer.isBuffer(f[9])) {
      try {
        const usage = predecoded?.usage ?? decodePbFields(f[9]);
        if (typeof usage[3] === 'number' && usage[3] > 0) outputTokens = usage[3];
        if (typeof usage[9] === 'number' && usage[9] > 0) visibleOutputTokens = usage[9];
      } catch {
        // Ignore optional usage sub-message errors.
      }
    }

    if (ttftMs === null && completedAtMs === null) return null;
    return {
      idx,
      createdAtMs,
      firstTokenAtMs,
      completedAtMs,
      ttftMs,
      streamMs,
      totalMs,
      outputTokens,
      visibleOutputTokens,
    };
  } catch {
    return null;
  }
}

export function getDbVersionStamp(dbPath) {
  try {
    const main = statSync(dbPath);
    let walStamp = '0:0';
    const walPath = `${dbPath}-wal`;
    if (existsSync(walPath)) {
      try {
        const wal = statSync(walPath);
        walStamp = `${wal.mtimeMs}:${wal.size}`;
      } catch {
        // Ignore transient WAL removal between existsSync and statSync.
      }
    }
    return `${main.mtimeMs}:${main.size}:${walStamp}`;
  } catch {
    return null;
  }
}

export async function readLatestStepTiming(
  payload,
  { home = homedir(), prevDbStamp = null, prevWaitingForInput = undefined } = {},
) {
  const id = payload?.conversation_id || payload?.session_id;
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;

  const dbPath = join(home, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`);
  if (!existsSync(dbPath)) return null;

  const dbStamp = getDbVersionStamp(dbPath);
  if (prevDbStamp && dbStamp && dbStamp === prevDbStamp) {
    return typeof prevWaitingForInput === 'boolean'
      ? { unchanged: true, dbStamp, waitingForInput: prevWaitingForInput }
      : { unchanged: true, dbStamp };
  }

  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare('SELECT idx, metadata FROM steps WHERE step_type = 15 AND status = 3 ORDER BY idx DESC LIMIT 1')
      .get();
    // Indexed numeric enum lookup (status = 9 -> WAITING for ask_question/user input); zero chat text read.
    const waitingRow = db.prepare(`SELECT 1 AS w FROM steps WHERE status = ${STEP_STATUS_WAITING} LIMIT 1`).get();
    const waitingForInput = Boolean(waitingRow?.w);
    const parsed = row ? parseStepTimingMetadata(row.metadata, row.idx) : null;
    return parsed
      ? { ...parsed, dbStamp, waitingForInput }
      : dbStamp
        ? { unchanged: false, dbStamp, waitingForInput }
        : null;
  } catch {
    // Gracefully fall back on Node < 22.13, locked DBs, or schema changes.
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

// Synchronous indexed lookup for native title hook: checks ONLY whether any step in the
// active conversation currently has numeric status = 9 (WAITING, e.g. ask_question).
export function readConversationWaitingForInput(
  payload,
  { home = homedir(), prevDbStamp = null, prevWaitingForInput = false } = {},
) {
  const id = typeof payload === 'string' ? payload : payload?.conversation_id || payload?.session_id;
  if (typeof id !== 'string' || !UUID_RE.test(id)) return false;

  const dbPath = join(home, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`);
  if (!existsSync(dbPath)) return false;

  const dbStamp = getDbVersionStamp(dbPath);
  if (prevDbStamp && dbStamp && dbStamp === prevDbStamp) {
    return Boolean(prevWaitingForInput);
  }

  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) return false;

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const waitingRow = db.prepare(`SELECT 1 AS w FROM steps WHERE status = ${STEP_STATUS_WAITING} LIMIT 1`).get();
    return Boolean(waitingRow?.w);
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

export function summaryDbPath(home = homedir()) {
  return join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
}

// Reads ONLY the generated title column for the active conversation from AGY's local
// conversation_summaries.db (never reads previews, prompts, or replies) when AGY CLI
// omits conversation_title from live payloads on brand-new conversations.
export function readConversationSummaryTitle(
  payload,
  {
    home = homedir(),
    dbPath = null,
    prevDbStamp = null,
    prevTitle = null,
    prevCheckedAt = null,
    now = Date.now(),
    recheckIntervalMs = 15_000,
  } = {},
) {
  const id = typeof payload === 'string' ? payload : payload?.conversation_id || payload?.session_id;
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;

  const targetDb = dbPath || summaryDbPath(home);
  if (!existsSync(targetDb)) return null;

  const dbStamp = getDbVersionStamp(targetDb);
  if (prevDbStamp && dbStamp && dbStamp === prevDbStamp) {
    return { title: prevTitle || null, unchanged: true, dbStamp, checkedAt: prevCheckedAt ?? now };
  }

  // Once we already have a title for this session, throttle re-checks while other chats write to the shared WAL.
  if (
    prevTitle &&
    recheckIntervalMs > 0 &&
    typeof prevCheckedAt === 'number' &&
    now >= prevCheckedAt &&
    now - prevCheckedAt < recheckIntervalMs
  ) {
    return { title: prevTitle, unchanged: true, dbStamp: prevDbStamp || dbStamp, checkedAt: prevCheckedAt };
  }

  const DatabaseSync = loadDatabaseSync();
  if (!DatabaseSync) return null;

  let db;
  try {
    db = new DatabaseSync(targetDb, { readOnly: true });
    const row = db
      .prepare('SELECT title FROM conversation_summaries WHERE conversation_id = ? LIMIT 1')
      .get(id);
    const raw = typeof row?.title === 'string' ? row.title.trim() : '';
    return { title: raw || null, unchanged: false, dbStamp, checkedAt: now };
  } catch {
    // Gracefully fall back on Node < 22.13, locked DBs, or schema changes.
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}
