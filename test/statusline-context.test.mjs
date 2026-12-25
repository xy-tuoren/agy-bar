import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/statusline.mjs', import.meta.url));

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'agy-bar-context-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const baseDir = join(home, '.gemini', 'config', 'agy-bar');
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(join(baseDir, 'config.json'), JSON.stringify({
    dbTiming: false, pricingAutoSync: false, tabTitle: false, theme: 'mono', show: { contextDelta: true },
  }));
  const options = {
    cwd: home, encoding: 'utf8', timeout: 4000,
    env: { ...process.env, HOME: home, USERPROFILE: home, AGY_BAR_NO_AUTO_SYNC: '1' },
  };
  function tick(context_window) {
    const input = JSON.stringify({
      conversation_id: 'ctx-test', agent_state: 'idle', terminal_width: 160,
      model: { display_name: 'Gemini Neon' }, context_window,
    });
    return execFileSync(process.execPath, [entry, '--plain'], { ...options, input });
  }
  return { tick };
}

test('CTX shows full-window occupancy while /compact follows AGY’s separate threshold', (t) => {
  const { tick } = fixture(t);
  const context = {
    context_window_size: 1_048_576, total_input_tokens: 529_408, total_output_tokens: 2_000_000,
    current_usage: { input_tokens: 4000, cache_read_input_tokens: 490_000 },
  };
  // Same input count, reported once against the compaction budget and once against the full window.
  const over = tick({ ...context, used_percentage: 103.4 });
  assert.match(over, /CTX ▮▮▮▮▯▯▯▯ 50\.5% \(529K\/1\.0M\) ⚠ \/compact/);
  assert.doesNotMatch(over, /103\.4%/);
  const full = tick({ ...context, used_percentage: 50.49 });
  assert.match(full, /CTX ▮▮▮▮▯▯▯▯ 50\.5% \(529K\/1\.0M\)/);
  assert.doesNotMatch(full, /compact/);
});

test('context growth uses token counts across a budget change and clears on compaction', (t) => {
  const { tick } = fixture(t);
  const context = { context_window_size: 1_048_576, total_output_tokens: 800 };
  tick({ ...context, total_input_tokens: 529_408, used_percentage: 50.49 });
  const next = tick({ ...context, total_input_tokens: 536_838, used_percentage: 104.851171875, total_output_tokens: 900 });
  assert.match(next, /51\.2% \+7\.4K \(537K\/1\.0M\) ⚠ \/compact/);
  // Compaction alone can shrink the prompt without producing output.
  const compacted = tick({ ...context, total_input_tokens: 16_384, used_percentage: 3.2, total_output_tokens: 900 });
  assert.match(compacted, /1\.6% \(16\.4K\/1\.0M\)/);
  assert.doesNotMatch(compacted, /compact|\+\d/);
});
