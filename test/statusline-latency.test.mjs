import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeUsageSummary, readUsageSummary, saveUsageSummary } from '../src/history-scan.mjs';

const entry = fileURLToPath(new URL('../src/statusline.mjs', import.meta.url));
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/payloads.json', import.meta.url), 'utf8'));

function blockFileRead(path) {
  return `
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (file === ${JSON.stringify(path)}) stall();
      return read.call(this, file, ...args);
    };
    require('node:module').syncBuiltinESMExports();
  `;
}

function fixture(t, config, sessionId) {
  const home = mkdtempSync(join(tmpdir(), 'agy-bar-slow-status-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = join(home, '.gemini', 'config', 'agy-bar');
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, 'config.json'), JSON.stringify({ pricingAutoSync: false, tabTitle: false, theme: 'mono', ...config }));
  const payload = { ...fixtures.geminiNormal, conversation_id: sessionId, cwd: home, terminal_width: 200 };
  const sessionPath = join(base, 'sessions', `${sessionId}.json`);
  const session = () => JSON.parse(readFileSync(sessionPath, 'utf8'));
  const stalled = join(home, 'probe-started');

  function tick(simulateStall) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, AGY_BAR_NO_AUTO_SYNC: '1' };
    if (simulateStall) {
      const preload = join(home, 'slow-probe.cjs');
      writeFileSync(preload, `
        const fs = require('node:fs');
        function stall() {
          fs.writeFileSync(process.env.SLOW_PROBE_MARKER, String(process.pid));
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6500);
        }
        ${simulateStall}
      `);
      env.NODE_OPTIONS = `--require=${JSON.stringify(preload)}`;
      env.SLOW_PROBE_MARKER = stalled;
    }
    const run = spawnSync(process.execPath, [entry, '--plain'], {
      input: JSON.stringify(payload), env, cwd: home, encoding: 'utf8', timeout: 4000, killSignal: 'SIGKILL',
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    if (simulateStall) assert.ok(existsSync(stalled), 'the lookup must actually start');
    return run.stdout;
  }
  return { home, base, payload, sessionPath, session, tick };
}

test('a stalled build workspace cannot hold the statusline or lose a telemetry update', (t) => {
  const { home, base, payload, sessionPath, session, tick } = fixture(t, { dbTiming: false }, 'build-test');
  payload.cwd = join(home, 'build');
  const head = join(payload.cwd, '.git', 'HEAD');
  mkdirSync(join(payload.cwd, '.git'), { recursive: true });
  writeFileSync(head, 'ref: refs/heads/build-branch\n');
  assert.match(tick(), /build-branch/);
  writeFileSync(sessionPath, JSON.stringify({ ...session(), gitCheckedAt: 0 }));
  payload.context_window = { ...payload.context_window, total_input_tokens: 744489, total_output_tokens: 2400, used_percentage: 71 };
  const duringBuild = tick(blockFileRead(head));
  assert.match(duringBuild, /build-branch/);
  assert.match(duringBuild, /71\.0%/);
  assert.equal(session().totalOut, 2400);
  assert.equal(session().gitCheckedAt, 0, 'a failed lookup must remain eligible for retry');

  writeFileSync(head, 'ref: refs/heads/after-build\n');
  assert.match(tick(), /after-build/);
  const turns = readFileSync(join(base, 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(turns.map((it) => it.output), [600]);
});

test('a slow git status cannot hide a branch change or a live quota refill', (t) => {
  const { home, payload, session, tick } = fixture(t, { dbTiming: false }, 'slow-git');
  const head = join(home, '.git', 'HEAD');
  mkdirSync(join(home, '.git'));
  writeFileSync(head, 'ref: refs/heads/after-build\n');
  payload.quota = { 'gemini-5h': { remaining_fraction: 0.97, reset_in_seconds: 7200 } };
  const output = tick(`
    const cp = require('node:child_process');
    const exec = cp.execFileSync;
    cp.execFileSync = (command, args, ...rest) => {
      if (command === 'git' && args.includes('status')) stall();
      return exec(command, args, ...rest);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  assert.match(output, /after-build/);
  assert.match(output, /5h[^\n]*97%/);
  assert.equal(session().gitCheckedAt, null, 'an incomplete git status must remain eligible for retry');
});

test('a slow SQLite step query still renders live quota and history totals and retries on the next tick', async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return t.skip('SQLite unavailable on this Node version');
  }
  const sessionId = '00000000-1111-2222-3333-444444444444';
  const { home, base, session, tick } = fixture(t, { dbTiming: true }, sessionId);
  const conversations = join(home, '.gemini', 'antigravity-cli', 'conversations');
  mkdirSync(conversations, { recursive: true });
  const db = new DatabaseSync(join(conversations, `${sessionId}.db`));
  try {
    db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB); INSERT INTO steps VALUES(1, 20, 9, NULL)');
  } finally {
    db.close();
  }
  const summary = computeUsageSummary([{ ts: Date.now(), input: 3000 }], { useLocalSources: false });
  saveUsageSummary(summary, { baseDir: base });
  const output = tick(`
    const proto = require('node:sqlite').DatabaseSync.prototype;
    const prepare = proto.prepare;
    proto.prepare = function (sql, ...args) {
      if (sql.includes('SELECT idx, metadata FROM steps')) stall();
      return prepare.call(this, sql, ...args);
    };
  `);
  assert.match(output, /DAY\s+3(?:\.0)?k/i);
  assert.match(output, /5h[^\n]*85%/);
  assert.equal(session().dbStamp, null);
  assert.equal(readUsageSummary({ baseDir: base }).totalTokens, 3000);
  tick();
  assert.ok(session().dbStamp);
  assert.equal(session().dbWaitingForInput, true);
});

test('a stalled quota cache falls back to the current payload', (t) => {
  const { base, payload, tick } = fixture(t, { dbTiming: false }, 'quota-test');
  tick();
  payload.quota = { ...payload.quota, 'gemini-5h': { remaining_fraction: 0.17, reset_in_seconds: 9000 } };
  const output = tick(blockFileRead(join(base, 'quota-cache.json')));
  assert.match(output, /5h[^\n]*17%/);
});
