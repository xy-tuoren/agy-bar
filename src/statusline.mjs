import { fork } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countRunningSubagents, extractNativeCostUsd } from './agent-state.mjs';
import { loadConfig } from './config.mjs';
import { getOrRefreshUsageSummary, isUsageSummaryFresh, readUsageSummary } from './history-scan.mjs';
import { renderFallback, renderStatusline } from './render.mjs';
import { maybeCaptureRedactedPayload, peekSessionState, recordTelemetry } from './telemetry.mjs';

// Keep the hook well inside AGY's deadline even when a native SQLite query or a workspace read blocks.
const PROBE_BUDGET_MS = 500;
const probeScript = new URL('./statusline-probes.mjs', import.meta.url);

function readProbes(request, env) {
  return new Promise((resolve) => {
    const result = {};
    let child;
    try {
      child = fork(probeScript, [], {
        env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      });
    } catch {
      resolve(result);
      return;
    }
    let done = false;
    const timer = setTimeout(() => finish(true), PROBE_BUDGET_MS);
    function finish(cancel = false) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cancel) {
        child.kill('SIGKILL');
        if (child.connected) child.disconnect();
      }
      child.unref();
      resolve(result);
    }
    child.on('message', (fields) => Object.assign(result, fields));
    child.once('disconnect', () => finish());
    child.on('error', () => finish(true));
    child.send(request, (err) => { if (err) finish(true); });
  });
}

export async function runStatusline({ stdin = process.stdin, stdout = process.stdout, env = process.env, argv = process.argv } = {}) {
  let raw = '';
  for await (const chunk of stdin) {
    raw += chunk;
  }

  const config = loadConfig();
  const plain = argv.includes('--plain');
  const color = !('NO_COLOR' in env) && String(env.TERM || '').toLowerCase() !== 'dumb' && !plain && config.theme !== 'mono';

  try {
    const payload = JSON.parse(raw);
    const now = Date.now();
    maybeCaptureRedactedPayload(payload);
    const prevSession = peekSessionState(payload);
    const showUsage = config.show.todayTokens || config.show.weekTokens || config.show.monthTokens ||
      config.show.totalTokens || config.show.todayCost || config.show.cost;
    const hasRunningSubagents = countRunningSubagents(payload) > 0;
    const refreshHistory = showUsage && config.dbTiming && !isUsageSummaryFresh(readUsageSummary(), { now, hasRunningSubagents });
    const probes = await readProbes({ payload, config, prevSession, hostPid: process.ppid, now, plain, refreshHistory }, env);
    const { stepTiming, summaryTitle, tabSync, sessionAccount } = probes;
    const cwd = payload?.workspace?.current_dir || payload?.cwd || null;
    let git = probes.git;
    if (git === undefined && config.show.git && cwd && prevSession?.cwd === cwd && prevSession.branch) {
      git = { branch: prevSession.branch, dirty: prevSession.dirty, added: prevSession.gitAdded, removed: prevSession.gitRemoved };
    }
    const livePayload = { ...payload };
    if (probes.quota) livePayload.quota = probes.quota;
    if (stepTiming?.waitingForInput) livePayload.waiting_for_input = true;

    // Read current counters at commit time, since another tick may have finished during the probes.
    const telemetry = recordTelemetry(livePayload, {
      now,
      git,
      stepTiming,
      summaryTitle,
      tabSync,
      sessionAccount,
      quotaAccountKey: probes.quotaAccountKey,
      quotaInput: payload.quota,
      cacheTtlSec: config.cacheTtlSec,
      enableLedger: config.ledger,
    });
    let usageSummary = null;
    if (showUsage) {
      // A worker may have finished a full scan during this tick. Don't add the same turn to its snapshot.
      const useDeltas = !refreshHistory || probes.historyAvailable === false;
      usageSummary = await getOrRefreshUsageSummary({
        now,
        sessionId: telemetry.sessionId,
        deltaTokens: useDeltas ? telemetry.turnTokensDelta : 0,
        deltaCostUsd: useDeltas ? telemetry.turnCostDeltaUsd : 0,
        hasRunningSubagents,
        allowScan: config.dbTiming,
        // If the probe timed out, keep the last complete snapshot and retry on the next tick.
        requestRefresh: () => probes.historyAvailable !== false,
      });
    }

    const nativeCostUsd = extractNativeCostUsd(livePayload);
    const effectiveSessionCostUsd = Math.max(telemetry.sessionCostUsd || 0, usageSummary?.sessionCostUsd || 0, nativeCostUsd || 0);
    const effectiveTelemetry =
      effectiveSessionCostUsd !== telemetry.sessionCostUsd
        ? { ...telemetry, sessionCostUsd: effectiveSessionCostUsd }
        : telemetry;

    const rendered = renderStatusline(livePayload, {
      config: config.theme === 'auto' ? { ...config, theme: probes.theme ?? 'slate-dark' } : config,
      now,
      color,
      git,
      telemetry: effectiveTelemetry,
      usageSummary,
      swapHint: probes.swapHint,
      sessionAccount: probes.showAccount ? sessionAccount : null,
      env,
    });
    stdout.write(`${rendered}\n`);
  } catch {
    const fallback = renderFallback(config, { color });
    stdout.write(`${fallback}\n`);
  }
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectInvocation()) {
  await runStatusline();
}
