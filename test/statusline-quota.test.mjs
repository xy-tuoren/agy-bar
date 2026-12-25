import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractAccountKey, readSharedQuota, replaceAccountQuotaSnapshot } from '../src/quota-sync.mjs';
import { recordTelemetry } from '../src/telemetry.mjs';

const entry = fileURLToPath(new URL('../src/statusline.mjs', import.meta.url));
const email = 'person@example.com';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'agy-bar-status-quota-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const baseDir = join(home, '.gemini', 'config', 'agy-bar');
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(join(baseDir, 'config.json'), JSON.stringify({
    dbTiming: false, pricingAutoSync: false, tabTitle: false, theme: 'mono',
  }));
  const accountKey = extractAccountKey({ email });
  function tick(conversation_id, quota, extra = {}, env = {}) {
    const payload = {
      conversation_id, email, quota, agent_state: 'idle', terminal_width: 200,
      model: { display_name: 'Gemini Neon' }, ...extra,
    };
    const run = spawnSync(process.execPath, [entry], {
      cwd: home, encoding: 'utf8', timeout: 4000, input: JSON.stringify(payload),
      env: { ...process.env, HOME: home, USERPROFILE: home, AGY_BAR_NO_AUTO_SYNC: '1', ...env },
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  }
  return { home, baseDir, accountKey, tick };
}

test('a refill is visible immediately and a waking terminal cannot undo it on subsequent redraws', (t) => {
  const { baseDir, accountKey, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 2 * 86400_000).toISOString();
  const weekly = (remaining_fraction, reset_in_seconds = 172800) => ({
    'gemini-weekly': { remaining_fraction, reset_time, reset_in_seconds },
  });
  assert.match(tick('idle', weekly(0.52)), /7d .*52%/);
  assert.match(tick('active', weekly(0.52)), /7d .*52%/);
  assert.match(tick('active', weekly(0.97), { agent_state: 'working' }), /7d .*97%/);
  assert.match(tick('idle', weekly(0.52, 172790)), /7d .*97%/);
  assert.match(tick('idle', weekly(0.52, 172780)), /7d .*97%/);
  assert.equal(readSharedQuota({ baseDir, accountKey }).buckets['gemini-weekly'].remaining_fraction, 0.97);
  assert.match(tick('active', weekly(0.96)), /7d .*96%/);
  assert.match(tick('idle', weekly(0.52)), /7d .*96%/);
});

test('a dormant pre-upgrade session cannot undo a newer account refresh when it first wakes', (t) => {
  const { baseDir, accountKey, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 2 * 86400_000).toISOString();
  const weekly = (remaining_fraction) => ({ 'gemini-weekly': { remaining_fraction, reset_time } });
  // Older versions only recorded the merged output. AGY can still have a
  // slightly different local value when the terminal gets a resize event.
  recordTelemetry({ conversation_id: 'legacy', quota: weekly(0.548) }, { baseDir, now: Date.now() - 17 * 3600_000 });
  replaceAccountQuotaSnapshot(accountKey, weekly(0.97), { baseDir });
  assert.match(tick('legacy', weekly(0.55)), /7d .*97%/);
  assert.match(tick('legacy', weekly(0.55)), /7d .*97%/);
  assert.match(tick('legacy', weekly(0.96)), /7d .*96%/);
});

test('an older terminal with a higher balance stays on the refreshed value after the grace period', (t) => {
  const { baseDir, accountKey, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 2 * 86400_000).toISOString();
  const weekly = (remaining_fraction) => ({ 'gemini-weekly': { remaining_fraction, reset_time } });
  recordTelemetry({ conversation_id: 'legacy', quota: weekly(0.52) }, { baseDir, now: Date.now() - 3600_000 });
  replaceAccountQuotaSnapshot(accountKey, weekly(0.97), { baseDir });
  assert.match(tick('legacy', weekly(0.99)), /7d .*97%/);
  const clock = join(baseDir, 'clock.cjs');
  writeFileSync(clock, 'const now = Date.now; Date.now = () => now() + 120000;');
  assert.match(tick('legacy', weekly(0.99), {}, { NODE_OPTIONS: '--require=' + JSON.stringify(clock) }), /7d .*97%/);
});

test('switching accounts in the same conversation keeps refill and replay history separate', (t) => {
  const { baseDir, accountKey, tick } = fixture(t);
  const other = { email: 'second@example.com' };
  const reset_time = new Date(Date.now() + 3_600_000).toISOString();
  const quota = (remaining_fraction) => ({ 'gemini-5h': { remaining_fraction, reset_time } });
  tick('shared', quota(0.12));
  assert.match(tick('shared', quota(0.99)), /5h .*99%/);
  assert.match(tick('shared', quota(0.12), other), /5h .*12%/);
  assert.equal(readSharedQuota({ baseDir, accountKey }).buckets['gemini-5h'].remaining_fraction, 0.99);
  assert.equal(readSharedQuota({ baseDir, accountKey: extractAccountKey(other) }).buckets['gemini-5h'].remaining_fraction, 0.12);
});

test('a failed cache commit cannot make the next live reading look like a stale redraw', (t) => {
  const { baseDir, accountKey, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 2 * 86400_000).toISOString();
  const weekly = (remaining_fraction) => ({ 'gemini-weekly': { remaining_fraction, reset_time } });
  tick('live', weekly(0.52));
  const blocked = join(baseDir, 'readonly.cjs');
  writeFileSync(blocked, `
    const fs = require('node:fs');
    const original = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      if (String(path).includes('quota-cache')) throw new Error('read-only');
      return original(path, ...args);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  assert.match(tick('live', weekly(0.97), {}, { NODE_OPTIONS: '--require=' + JSON.stringify(blocked) }), /7d .*97%/);
  assert.equal(readSharedQuota({ baseDir, accountKey }).buckets['gemini-weekly'].remaining_fraction, 0.52);
  assert.match(tick('live', weekly(0.97)), /7d .*97%/);
  assert.equal(readSharedQuota({ baseDir, accountKey }).buckets['gemini-weekly'].remaining_fraction, 0.97);
});

test('the monitor shows the same refill as the statusline while a peer still has the old balance', (t) => {
  const { home, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 2 * 86400_000).toISOString();
  const weekly = (remaining_fraction) => ({ 'gemini-weekly': { remaining_fraction, reset_time } });
  tick('peer', weekly(0.52));
  tick('live', weekly(0.52));
  assert.match(tick('live', weekly(0.97)), /7d .*97%/);
  const cli = fileURLToPath(new URL('../bin/agy-bar.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [cli, 'monitor', '--once', '--plain'], {
    cwd: home, encoding: 'utf8', timeout: 4000,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGY_BAR_NO_AUTO_SYNC: '1' },
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /7d .*97%/);
});

test('a live reset to an unused window persists across redraws, partial input and old active timers', (t) => {
  const { tick } = fixture(t);
  const reset_time = new Date(Date.now() + 3_600_000).toISOString();
  const old = { 'gemini-5h': { remaining_fraction: 0.12, reset_time } };
  const fresh = { 'gemini-5h': { remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' } };
  assert.match(tick('old', old), /5h .*12%/);
  assert.match(tick('live', old), /5h .*12%/);
  assert.match(tick('live', fresh), /5h .*100%/);
  tick('old', { 'gemini-weekly': { remaining_fraction: 0.7 } });
  assert.match(tick('old', old), /5h .*100%/);
  assert.match(tick('live', { 'gemini-5h': { remaining_fraction: 0.98, reset_time } }), /5h .*98%/);
});

test('countdown-only payloads keep the new balance on later renders without freezing the timer', (t) => {
  const { tick } = fixture(t);
  const quota = (remaining_fraction, reset_in_seconds) => ({ 'gemini-5h': { remaining_fraction, reset_in_seconds } });
  assert.match(tick('one', quota(0.25, 120)), /5h .*25%/);
  assert.match(tick('one', quota(1, 7200)), /5h .*100%/);
  assert.match(tick('one', quota(1, 3600)), /5h .*100% \(1h\)/);
});

test('a refill asks only verified idle AGY terminals on the same account to redraw once', (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('POSIX terminal signals only');
  const { baseDir, accountKey, tick } = fixture(t);
  const reset_time = new Date(Date.now() + 3_600_000).toISOString();
  const low = { 'gemini-5h': { remaining_fraction: 0.12, reset_time } };
  const full = { 'gemini-5h': { remaining_fraction: 0.99, reset_time } };
  tick('live', low);
  const now = Date.now() - 120_000;
  const uid = process.getuid();
  const rows = [];
  for (let pid = 101; pid <= 107; pid++) {
    recordTelemetry({ conversation_id: 'peer-' + pid, agent_state: pid === 102 ? 'working' : 'idle', quota: low }, {
      baseDir, now, quotaInput: low, quotaAccountKey: pid === 103 ? 'other' : accountKey,
      tabSync: { hostPid: pid, tty: '/dev/pts/' + pid, title: 'peer', written: true },
    });
    const start = new Date(pid === 106 ? Date.now() : now - 60000).toUTCString().replace(' GMT', '');
    rows.push([pid, pid === 104 ? uid + 1 : uid, 'pts/' + (pid === 105 ? 999 : pid), start, pid === 107 ? 'vim' : 'agy'].join(' '));
  }
  const log = join(baseDir, 'signals');
  writeFileSync(log, '');
  const shim = join(baseDir, 'terminal.cjs');
  writeFileSync(shim, `
    const cp = require('node:child_process');
    const exec = cp.execFileSync;
    cp.execFileSync = (cmd, ...args) => cmd === '/bin/ps' ? ${JSON.stringify(rows.join('\n'))} : exec(cmd, ...args);
    require('node:module').syncBuiltinESMExports();
    process.kill = (pid, sig) => require('node:fs').appendFileSync(${JSON.stringify(log)}, pid + ':' + sig + '\\n');
  `);
  const env = { NODE_OPTIONS: '--require=' + JSON.stringify(shim) };
  tick('live', full, {}, env);
  tick('live', full, {}, env);
  assert.equal(readFileSync(log, 'utf8'), '101:SIGWINCH\n');
});
