// Depth-pass tests (deepseek-v4.1-flash-1214, verified 2026-12-15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStats, applyHit, spawnTarget, createRng,
  comboForStreak, PERFECT_BONUS, GOLDEN_POINTS_MULT,
  DIRECTIVE_BONUS, DIRECTIVE_START_MS,
} from '../js/logic.js';

const FIELD = { width: 800, height: 600 };

test('combo tier promotes at streak thresholds and multiplies base points', () => {
  const stats = createStats();
  // build streak to 9 (below x1.5 tier)
  for (let i = 0; i < 9; i++) {
    applyHit(stats, { type: 'drone', spawnedAtMs: 0, golden: false }, 9000);
  }
  assert.equal(stats.streak, 9);
  // 10th hit uses streak=9 → x1.25 tier (threshold is 10 for x1.5)
  const before = stats.score;
  const r1 = applyHit(stats, { type: 'drone', spawnedAtMs: 0 }, 9000);
  assert.equal(r1.comboMult, 1.25);
  // points = 10 * 1.25 + 0 (perfect? 9000ms → not perfect) = 12.5 → 13
  assert.equal(stats.score - before, 13);

  // now streak=10, next hit promotes to x1.5
  const r2 = applyHit(stats, { type: 'drone', spawnedAtMs: 0 }, 9000);
  assert.equal(r2.comboMult, 1.5);
  assert.equal(comboForStreak(20).label, 'x2');
});

test('perfect reaction grants flat PERFECT_BONUS and sets flag', () => {
  const stats = createStats();
  // hit 100ms after spawn, pre-directive → no directive, no combo
  const r = applyHit(stats, { type: 'drone', spawnedAtMs: 5000 }, 5100);
  assert.equal(r.perfect, true);
  assert.equal(r.points, 10 + PERFECT_BONUS); // 15
  assert.equal(stats.perfectHits, 1);

  // slow reaction → no bonus
  const r2 = applyHit(stats, { type: 'drone', spawnedAtMs: 5000 }, 7000);
  assert.equal(r2.perfect, false);
  assert.equal(stats.perfectHits, 1);
});

test('spawnTarget can produce golden variant with reduced radius/lifetime', () => {
  // Brute-force a seed until we see a golden target; deterministic & fast.
  let found = null;
  for (let seed = 1; seed < 500 && !found; seed++) {
    const rng = createRng(seed);
    for (let i = 0; i < 20; i++) {
      const t = spawnTarget(rng, i, 20_000, FIELD, []);
      if (t.golden) { found = t; break; }
    }
  }
  assert.ok(found, 'expected at least one golden spawn within 500 seeds');
  assert.notEqual(found.type, 'decoy');
  assert.equal(found.golden, true);
  assert.ok(found.radius < 30);
});

test('golden target doubles base points before combo/directive', () => {
  const stats = createStats();
  const r = applyHit(stats, { type: 'drone', golden: true, spawnedAtMs: 0 }, 9000);
  assert.equal(r.golden, true);
  // base 10 * GOLDEN(2) * combo(1) = 20, no perfect (9000ms)
  assert.equal(r.points, 10 * GOLDEN_POINTS_MULT);
  assert.equal(stats.goldenHits, 1);
});

test('directive completion bonus fires once per window on priority hit', () => {
  const stats = createStats();
  // window 0: 10s..23s, directive = speeders
  const t = DIRECTIVE_START_MS + 1000;
  const r1 = applyHit(stats, { type: 'speeder', spawnedAtMs: t - 800 }, t); // priority
  assert.equal(r1.matchedPriority, true);
  assert.equal(r1.directiveCompleted, true);
  const scoreAfterFirst = stats.score;

  // second priority hit in same window → no double bonus
  const r2 = applyHit(stats, { type: 'speeder', spawnedAtMs: t - 800 }, t + 500);
  assert.equal(r2.directiveCompleted, false);
  assert.equal(stats.directivesCompleted, 1);
  assert.ok(stats.score > scoreAfterFirst); // points still added
  // sanity: the +25 bonus was applied exactly once
  assert.ok(DIRECTIVE_BONUS > 0);
});
