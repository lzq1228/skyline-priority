// Headless logic tests: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GAME_DURATION_MS,
  activeDirective,
  applyDecoyHit,
  applyExpire,
  applyHit,
  applyMiss,
  computeResults,
  createRng,
  createStats,
  difficultyAt,
  gradeForScore,
  hitTest,
  insertScore,
  isExpired,
  pickType,
  spawnTarget,
  stepTarget,
} from '../js/logic.js';

const field = { width: 960, height: 540 };

test('directives rotate in from t=10s every 13s, five full windows to 75s', () => {
  assert.equal(activeDirective(0), null);
  assert.equal(activeDirective(9_999), null);
  assert.equal(activeDirective(10_000).id, 'speeders');
  assert.equal(activeDirective(22_999).id, 'speeders');
  assert.equal(activeDirective(23_000).id, 'beacons');
  assert.equal(activeDirective(36_000).id, 'chain');
  assert.equal(activeDirective(49_000).id, 'speeders');
  assert.equal(activeDirective(62_000).id, 'beacons');
});

test('difficulty ramps spawn rate and speed', () => {
  const start = difficultyAt(0);
  const end = difficultyAt(GAME_DURATION_MS);
  assert.equal(start.spawnIntervalMs, 900);
  assert.equal(end.spawnIntervalMs, 420);
  assert.equal(start.speedScale, 1);
  assert.ok(Math.abs(end.speedScale - 1.5) < 1e-9);
});

test('pickType respects weights roughly and covers all types', () => {
  const rng = createRng(42);
  const counts = { drone: 0, speeder: 0, beacon: 0, decoy: 0 };
  for (let i = 0; i < 10_000; i++) counts[pickType(rng)] += 1;
  assert.ok(counts.drone > 5_000 && counts.drone < 6_000, `drone ${counts.drone}`);
  assert.ok(counts.decoy > 700 && counts.decoy < 1_300, `decoy ${counts.decoy}`);
  assert.ok(counts.speeder > 0 && counts.beacon > 0);
});

test('spawned targets stay inside the field and expire on schedule', () => {
  const rng = createRng(7);
  for (let i = 0; i < 200; i++) {
    const t = spawnTarget(rng, i, 5_000, field);
    assert.ok(t.x >= t.radius && t.x <= field.width - t.radius);
    assert.ok(t.y >= t.radius && t.y <= field.height - t.radius);
    assert.equal(isExpired(t, t.expiresAtMs - 1), false);
    assert.equal(isExpired(t, t.expiresAtMs), true);
  }
});

test('stepTarget moves and bounces off walls', () => {
  const t = { x: 950, y: 270, vx: 100, vy: 0, radius: 30 };
  stepTarget(t, 1000, field);
  assert.equal(t.x, field.width - 30);
  assert.equal(t.vx, -100);
});

test('hitTest returns the topmost target under the point', () => {
  const a = { id: 1, x: 100, y: 100, radius: 30 };
  const b = { id: 2, x: 110, y: 100, radius: 30 };
  assert.equal(hitTest([a, b], 105, 100).id, 2);
  assert.equal(hitTest([a, b], 500, 500), null);
});

test('priority hits score double during a directive', () => {
  const stats = createStats();
  const speeder = { type: 'speeder', spawnedAtMs: 10_000 };
  const drone = { type: 'drone', spawnedAtMs: 10_000 };
  const r1 = applyHit(stats, speeder, 11_000); // speeders directive
  assert.equal(r1.points, 40);
  assert.equal(r1.matchedPriority, true);
  const r2 = applyHit(stats, drone, 11_500);
  assert.equal(r2.points, 10);
  assert.equal(r2.matchedPriority, false);
  assert.equal(stats.score, 75); // 40 + 10 + 25 first-priority directive bonus
  assert.equal(stats.priorityHits, 1);
  assert.equal(stats.directiveHits, 2);
});

test('chain directive adds a streak bonus to drone hits', () => {
  const stats = createStats();
  stats.streak = 3;
  const drone = { type: 'drone', spawnedAtMs: 36_000 };
  const r = applyHit(stats, drone, 37_000); // chain window
  assert.equal(r.points, 10 + 3 * 2);
});

test('miss and decoy break the streak; decoy costs points', () => {
  const stats = createStats();
  stats.streak = 5; stats.bestStreak = 5; stats.score = 100;
  applyMiss(stats);
  assert.equal(stats.streak, 0);
  assert.equal(stats.score, 100);
  stats.streak = 4;
  const r = applyDecoyHit(stats, { type: 'decoy' });
  assert.equal(r.points, -15);
  assert.equal(stats.score, 85);
  assert.equal(stats.streak, 0);
  assert.equal(stats.bestStreak, 5);
});

test('expired beacon is punished only during protect directive', () => {
  const stats = createStats();
  stats.score = 50; stats.streak = 3;
  const beacon = { type: 'beacon' };
  assert.equal(applyExpire(stats, beacon, 5_000).points, 0); // no directive yet
  assert.equal(stats.score, 50);
  assert.equal(applyExpire(stats, beacon, 25_000).points, -5); // beacons window
  assert.equal(stats.score, 45);
  assert.equal(stats.streak, 0);
  assert.equal(stats.escaped, 2);
});

test('computeResults derives accuracy, reaction, priority, grade', () => {
  const stats = createStats();
  // 3 hits (one priority), 1 miss, 1 decoy during speeders window.
  applyHit(stats, { type: 'speeder', spawnedAtMs: 10_000 }, 10_400);
  applyHit(stats, { type: 'drone', spawnedAtMs: 10_500 }, 11_100);
  applyHit(stats, { type: 'drone', spawnedAtMs: 11_200 }, 11_800);
  applyMiss(stats);
  applyDecoyHit(stats, { type: 'decoy' });
  const r = computeResults(stats);
  assert.equal(r.hits, 3);
  assert.equal(r.accuracyPct, 60); // 3 / 5 shots
  assert.equal(r.avgReactionMs, 533); // (400+600+600)/3
  assert.equal(r.priorityPct, 33);
});

test('grade thresholds', () => {
  assert.equal(gradeForScore(1600), 'S');
  assert.equal(gradeForScore(1599), 'A');
  assert.equal(gradeForScore(950), 'B');
  assert.equal(gradeForScore(650), 'C');
  assert.equal(gradeForScore(0), 'D');
});

test('insertScore sorts desc and caps the board', () => {
  let board = [];
  for (const score of [100, 300, 200, 50, 400, 250, 150, 350, 500, 450, 10]) {
    board = insertScore(board, { name: 'P', score }, 10);
  }
  assert.equal(board.length, 10);
  assert.equal(board[0].score, 500);
  assert.equal(board[9].score, 50);
});

import { moveReticle, shareText } from '../js/logic.js';

test('moveReticle moves and clamps to the field', () => {
  assert.deepEqual(moveReticle({ x: 100, y: 100 }, 30, -20, field), { x: 130, y: 80 });
  assert.deepEqual(moveReticle({ x: 5, y: 535 }, -50, 50, field), { x: 0, y: 540 });
  assert.deepEqual(moveReticle({ x: 955, y: 5 }, 50, -50, field), { x: 960, y: 0 });
});

test('shareText summarises a result card', () => {
  const text = shareText({ grade: 'A', score: 900, avgReactionMs: 420, accuracyPct: 88, priorityPct: 64, bestStreak: 12 });
  assert.match(text, /Grade A/);
  assert.match(text, /900 pts/);
  assert.match(text, /420ms/);
});

test('no decoys during the 8s warm-up', () => {
  const rng = createRng(7);
  for (let i = 0; i < 2000; i++) assert.notEqual(pickType(rng, 5000), 'decoy');
});

test('spawnTarget avoids stacking on existing targets when space allows', () => {
  const rng = createRng(99);
  const existing = [];
  for (let i = 0; i < 8; i++) {
    const t = spawnTarget(rng, i, 20000, field, existing);
    for (const other of existing) {
      const dx = t.x - other.x, dy = t.y - other.y;
      const minDistance = t.radius + other.radius + 16;
      assert.ok(dx * dx + dy * dy >= minDistance ** 2,
        `spawn ${i} overlaps an existing target`);
    }
    existing.push(t);
  }
});

test('hitTest slop widens pointer hits but exact test stays strict', () => {
  const t = { id: 1, type: 'speeder', x: 100, y: 100, radius: 22 };
  assert.equal(hitTest([t], 128, 100), null);
  assert.equal(hitTest([t], 128, 100, 8)?.id, 1);
});
