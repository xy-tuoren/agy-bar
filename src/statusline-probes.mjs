import { homedir } from 'node:os';
import { computeSwapHint } from './account-quota.mjs';
import { readAccountIndex, readActiveAccountState } from './account-store.mjs';
import { classifyAgentActivity } from './agent-state.mjs';
import { sanitizeText } from './ansi.mjs';
import { configDir } from './config.mjs';
import { readGitInfo } from './git.mjs';
import { requestHistoryRefresh } from './history-refresh.mjs';
import { maybeTriggerBackgroundPricingSync } from './pricing-sync.mjs';
import { redrawIdleQuota } from './quota-redraw.mjs';
import { extractAccountKey, syncSharedQuotaState } from './quota-sync.mjs';
import { readConversationSummaryTitle, readLatestStepTiming } from './step-timing.mjs';
import { buildTabTitle, syncTabTitle } from './tab-title.mjs';
import { deriveSessionId, resolveSessionTitles } from './telemetry.mjs';
import { resolvePalette } from './themes.mjs';
import { isNativeTitleActive, readNativeTitleMarker, shouldForceStatuslineTabSync, touchNativeTitleMarker } from './title.mjs';

const GIT_DIRTY_CACHE_MS = 3000;

// Only send completed lookups. The renderer can use these even if a later lookup stalls.
async function collect({ payload, config, prevSession, hostPid, now, plain, refreshHistory }, publish) {
  if (refreshHistory) {
    const home = homedir();
    const historyAvailable = await requestHistoryRefresh({ home, baseDir: configDir(home), now });
    publish({ historyAvailable });
  }
  if (config.pricingAutoSync) maybeTriggerBackgroundPricingSync({ now });
  if (config.theme === 'auto') publish({ theme: resolvePalette('auto').name });
  const activeAccountState = readActiveAccountState();
  const accountIndex = readAccountIndex();

  // Resolve and stick this window's owning account (ground-truth payload email match -> sticky session -> active fallback).
  let sessionAccount = null;
  const liveAccountKey = extractAccountKey(payload, { fallbackAccountKey: null });
  const hasLiveAccountIdentity = Boolean(liveAccountKey && liveAccountKey !== 'default');
  if (accountIndex.accounts.length > 0) {
    if (hasLiveAccountIdentity) {
      const byEmail = accountIndex.accounts.find(
        (a) => a.emailHash === liveAccountKey || a.quotaKey === liveAccountKey,
      );
      if (byEmail) sessionAccount = { id: byEmail.id, alias: byEmail.alias, quotaKey: byEmail.quotaKey };
    } else {
      if (prevSession?.accountId) {
        const sticky = accountIndex.accounts.find((a) => a.id === prevSession.accountId);
        if (sticky) sessionAccount = { id: sticky.id, alias: sticky.alias, quotaKey: sticky.quotaKey };
      }
      if (!sessionAccount && prevSession?.accountAlias) {
        sessionAccount = { id: prevSession.accountId || null, alias: prevSession.accountAlias, quotaKey: null };
      }
      if (!sessionAccount && activeAccountState?.activeAccountId) {
        const activeSlot = accountIndex.accounts.find((a) => a.id === activeAccountState.activeAccountId);
        if (activeSlot) sessionAccount = { id: activeSlot.id, alias: activeSlot.alias, quotaKey: activeSlot.quotaKey };
      }
    }
  }

  publish({ sessionAccount, showAccount: accountIndex.accounts.length >= 2 });
  const accountKey = extractAccountKey(payload, {
    fallbackAccountKey: sessionAccount?.quotaKey ?? activeAccountState?.activeQuotaKey ?? null,
  });
  const previousQuota = prevSession?.quotaAccountKey === accountKey ? prevSession.quotaInput : null;
  const { quota: syncedQuota, failed, replenished } = syncSharedQuotaState(payload?.quota, {
    now, accountKey, previousQuota,
    sessionStartedAt: prevSession?.startedAt,
    previousRenderAt: !prevSession?.quotaAccountKey && prevSession?.quota ? prevSession.updatedAt : null,
  });
  // Only remember the raw input once shared state has caught up. A failed
  // write must retry on the next tick even if the balance hasn't changed.
  if (syncedQuota) publish({ quota: syncedQuota, quotaAccountKey: failed ? null : accountKey });
  if (replenished && !plain) {
    redrawIdleQuota({ now, accountKey, accountId: sessionAccount?.id, sessionId: deriveSessionId(payload) });
  }
  const effectivePayload = syncedQuota && syncedQuota !== payload.quota ? { ...payload, quota: syncedQuota } : payload;
  const cwd = effectivePayload?.workspace?.current_dir || effectivePayload?.cwd || null;
  const wantGitStatus = Boolean(config.show.gitDirty || config.show.gitDiff);
  const canReuseGitStatus = Boolean(
    wantGitStatus &&
      prevSession &&
      prevSession.cwd === cwd &&
      typeof prevSession.gitCheckedAt === 'number' &&
      now - prevSession.gitCheckedAt < GIT_DIRTY_CACHE_MS &&
      (!config.show.gitDiff || (typeof prevSession.gitAdded === 'number' && typeof prevSession.gitRemoved === 'number')),
  );
  const git =
    config.show.git && cwd
      ? readGitInfo(cwd, {
          onBranch: (branch) => publish({ git: { branch } }),
          checkDirty: config.show.gitDirty,
          checkDiff: config.show.gitDiff,
          cachedDirty: canReuseGitStatus ? Boolean(prevSession.dirty) : null,
          cachedDiff:
            canReuseGitStatus && config.show.gitDiff
              ? { added: prevSession.gitAdded, removed: prevSession.gitRemoved }
              : null,
        })
      : null;

  publish({ git });

  const hasPayloadTitle = Boolean(sanitizeText(effectivePayload?.conversation_title || ''));
  const summaryTitle =
    config.tabTitle && !hasPayloadTitle && config.tabTitleSource !== 'dir' && config.dbTiming !== false
      ? readConversationSummaryTitle(effectivePayload, {
          prevDbStamp: prevSession?.summaryDbStamp ?? null,
          prevTitle: prevSession?.conversationTitle ?? null,
          prevCheckedAt: prevSession?.summaryTitleCheckedAt ?? null,
          now,
          recheckIntervalMs: 15_000,
        })
      : null;
  if (summaryTitle) publish({ summaryTitle });
  const { conversationTitle, customTitle } = resolveSessionTitles(effectivePayload, prevSession, {
    dbTitle: summaryTitle?.title ?? null,
  });
  const stepTiming = config.dbTiming
    ? await readLatestStepTiming(effectivePayload, {
        prevDbStamp: prevSession?.dbStamp ?? null,
        prevWaitingForInput: Boolean(prevSession?.dbWaitingForInput),
      })
    : null;

  if (stepTiming) publish({ stepTiming });

  // During ask_question prompts, AGY keeps agent_state="working" while steps.status=9 in local DB.
  const dbWaitingNow = Boolean(stepTiming?.waitingForInput);
  const dbWaitingPrev = Boolean(prevSession?.dbWaitingForInput);
  const livePayload =
    dbWaitingNow && effectivePayload.waiting_for_input !== true
      ? { ...effectivePayload, waiting_for_input: true }
      : effectivePayload;

  const activity = classifyAgentActivity(livePayload);

  // Keep terminal tab title locked in real time with live agent state:
  // even when AGY's native `settings.json.title` hook is active, AGY can lag or skip
  // invoking `title` on fast idle <-> working / tool / waiting transitions. Push a
  // fast cached-TTY OSC update whenever live state or title drifts from the last emitted title.
  let tabSync = null;
  const sessionIdForTitle = deriveSessionId(effectivePayload);
  if (!plain && config.tabTitle) {
    const liveTitlePayload =
      conversationTitle && !hasPayloadTitle
        ? { ...livePayload, conversation_title: conversationTitle }
        : livePayload;
    const nativeMarker = readNativeTitleMarker(sessionIdForTitle);
    const nativeActive = isNativeTitleActive(sessionIdForTitle, { now, hostPid, marker: nativeMarker });
    const newlyDiscoveredDbTitle = Boolean(!hasPayloadTitle && !prevSession?.conversationTitle && conversationTitle && !customTitle);
    const desiredTitle = buildTabTitle(liveTitlePayload, { config, git, customTitle });
    if (
      shouldForceStatuslineTabSync({
        nativeActive,
        nativeMarker,
        prevSession,
        nextActivity: activity,
        desiredTitle,
        newlyDiscoveredDbTitle,
        dbWaitingChanged: dbWaitingNow !== dbWaitingPrev,
      })
    ) {
      tabSync = syncTabTitle(liveTitlePayload, {
        config,
        git,
        customTitle,
        prevTabTitle: prevSession?.lastTabTitle || null,
        prevTabHostPid: prevSession?.lastTabHostPid ?? null,
        prevTabTty: prevSession?.lastTabTty || null,
        hostPidHint: hostPid,
        force: nativeActive,
        // Start at the renderer so the original AGY host stays within the TTY ancestor walk.
        resolveOpts: { pid: process.ppid },
      });
      if (nativeActive && tabSync?.written && tabSync.title) {
        touchNativeTitleMarker(sessionIdForTitle, { now, hostPid, title: tabSync.title });
      }
    }
  }

  if (tabSync) publish({ tabSync });

  const effectiveAccountId = hasLiveAccountIdentity
    ? sessionAccount?.id || null
    : sessionAccount?.id || activeAccountState?.activeAccountId || null;
  const swapHint =
    config.swapHint !== false && effectiveAccountId
      ? computeSwapHint({
          payload: livePayload,
          activeAccountId: effectiveAccountId,
          now,
        })
      : null;

  if (swapHint) publish({ swapHint });
}

if (process.send) {
  process.once('message', async (request) => {
    try {
      await collect(request, (fields) => process.send(fields));
    } finally {
      process.disconnect();
    }
  });
}
