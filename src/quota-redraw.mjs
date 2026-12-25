import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { MAX_ACCOUNT_QUOTA_RETENTION_MS } from './quota-sync.mjs';
import { listSessions } from './telemetry.mjs';

// An idle AGY process may stop invoking statusLine altogether. A terminal resize
// notification makes it ask for a new frame without writing to its input or TTY.
export function redrawIdleQuota({ baseDir, now = Date.now(), accountKey, accountId, sessionId } = {}) {
  if (!['darwin', 'linux'].includes(process.platform) || !accountKey || accountKey === 'default') return;
  try {
    const peers = new Map();
    const seen = new Set();
    // Newest session per host wins, including when a tab has switched accounts.
    for (const s of listSessions({ baseDir, now, maxAgeMs: MAX_ACCOUNT_QUOTA_RETENTION_MS })) {
      const pid = s.lastTabHostPid;
      if (!Number.isSafeInteger(pid) || pid <= 1 || seen.has(pid)) continue;
      seen.add(pid);
      if (s.sessionId === sessionId || s.agentState !== 'idle' || s.isBusy || s.ageMs < 5000) continue;
      if (s.quotaAccountKey ? s.quotaAccountKey !== accountKey : !accountId || s.accountId !== accountId) continue;
      if (/^\/dev\/(?:tty[a-z0-9]+|pts\/\d+)$/i.test(s.lastTabTty) && s.quota) peers.set(pid, s);
    }
    if (!peers.size) return;

    // Check the actual process immediately before signalling. Never trust a
    // saved PID alone: a closed tab's PID or terminal can have been recycled.
    const output = execFileSync('/bin/ps', ['-p', [...peers.keys()].join(','), '-o', 'pid=,uid=,tty=,lstart=,comm='], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'ignore'], timeout: 120,
    });
    for (const line of output.trim().split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+((?:\S+\s+){4}\S+)\s+(.+)$/);
      if (!match) continue;
      const [, pid, uid, tty, start, command] = match;
      const peer = peers.get(Number(pid));
      if (!peer || Number(uid) !== process.getuid() || basename(command) !== 'agy') continue;
      const startedAt = Date.parse(start + ' UTC');
      if (peer.lastTabTty !== '/dev/' + tty || !Number.isFinite(startedAt) || startedAt > peer.updatedAt) continue;
      try {
        process.kill(Number(pid), 'SIGWINCH');
      } catch {
        // A terminal can close after ps returns.
      }
    }
  } catch {
    // When inspection isn't available each terminal still syncs on its next tick.
  }
}
