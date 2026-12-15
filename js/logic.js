// Skyline Priority — pure game logic. No DOM access in this module so the
// rules can be unit-tested headlessly (see tests/logic.test.mjs).
//
// Game summary: 75 seconds. Targets drift across the sky lane; click/tap the
// real ones, never the decoys. A "coach directive" rotates in from t=10s and
// changes which target type is the priority — priority hits score double.

export const GAME_DURATION_MS = 75_000;

export const TARGET_TYPES = {
  drone:   { points: 10,  radius: 30, lifetimeMs: 2600, speed: [40, 80],   weight: 55 },
  speeder: { points: 20,  radius: 22, lifetimeMs: 1700, speed: [130, 200], weight: 20 },
  beacon:  { points: 15,  radius: 26, lifetimeMs: 3400, speed: [25, 50],   weight: 15 },
  decoy:   { points: -15, radius: 28, lifetimeMs: 2400, speed: [40, 90],   weight: 10 },
};

export const DIRECTIVES = [
  { id: 'speeders', label: 'SPEEDERS FIRST',       priorityType: 'speeder', multiplier: 2 },
  { id: 'beacons',  label: 'PROTECT THE BEACONS',  priorityType: 'beacon',  multiplier: 2 },
  { id: 'chain',    label: 'CHAIN THE DRONES',     priorityType: 'drone',   multiplier: 1 },
];
export const DIRECTIVE_START_MS = 10_000;
export const DIRECTIVE_WINDOW_MS = 13_000; // 10s + 5x13s = 75s exactly, no truncated final directive

// Depth pass (2026-12-15, designed + coded by deepseek-v4.1-flash-1214 via
// Bailian free quota, verified/adopted by the entrant's agent): fever combo
// tiers, perfect-reaction bonus, golden target variant, directive bonus.
export const PERFECT_MS = 450;
export const PERFECT_BONUS = 5;
export const GOLDEN_CHANCE = 0.06;
export const GOLDEN_LIFETIME_MS = 1400;
export const GOLDEN_POINTS_MULT = 2;
export const DIRECTIVE_BONUS = 25;
export const COMBO_TIERS = [
  { minStreak: 0,  mult: 1,    label: 'x1' },
  { minStreak: 5,  mult: 1.25, label: 'x1.25' },
  { minStreak: 10, mult: 1.5,  label: 'x1.5' },
  { minStreak: 20, mult: 2,    label: 'x2' },
];
export function comboForStreak(streak) {
  let tier = COMBO_TIERS[0];
  for (const t of COMBO_TIERS) if (streak >= t.minStreak) tier = t;
  return tier;
}

// Deterministic RNG (mulberry32) so tests and seeded demo runs are stable.
export function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function activeDirective(elapsedMs) {
  if (elapsedMs < DIRECTIVE_START_MS) return null;
  const idx = Math.floor((elapsedMs - DIRECTIVE_START_MS) / DIRECTIVE_WINDOW_MS);
  return DIRECTIVES[idx % DIRECTIVES.length];
}

// Difficulty ramp: spawns get faster and targets move quicker over the run.
export function difficultyAt(elapsedMs) {
  const t = Math.min(1, Math.max(0, elapsedMs / GAME_DURATION_MS));
  return {
    spawnIntervalMs: Math.round(900 - 480 * t), // 900ms -> 420ms
    speedScale: 1 + 0.5 * t,                    // 1.0x -> 1.5x (capped: late speeders stay catchable)
  };
}

export function pickType(rng, elapsedMs = Infinity) {
  // No decoys during the 8s warm-up: booth players learn targets first.
  const entries = Object.entries(TARGET_TYPES)
    .filter(([type]) => type !== 'decoy' || elapsedMs >= 8_000);
  const total = entries.reduce((s, [, c]) => s + c.weight, 0);
  let roll = rng() * total;
  for (const [type, cfg] of entries) {
    roll -= cfg.weight;
    if (roll < 0) return type;
  }
  return 'drone';
}

export function spawnTarget(rng, id, elapsedMs, field, existing = []) {
  const type = pickType(rng, elapsedMs);
  const cfg = TARGET_TYPES[type];
  // Golden variant (deepseek depth pass): real targets only, never in warm-up.
  const golden = type !== 'decoy' && elapsedMs >= 8_000 && rng() < GOLDEN_CHANCE;
  const radius = golden ? Math.max(18, cfg.radius - 6) : cfg.radius;
  const margin = radius + 8;
  // Reject stacked spawns (ambiguous taps): up to 8 candidates, then accept.
  let x = margin, y = margin;
  for (let attempt = 0; attempt < 8; attempt++) {
    x = margin + rng() * Math.max(1, field.width - margin * 2);
    y = margin + rng() * Math.max(1, field.height - margin * 2);
    const clear = existing.every((t) => {
      const dx = x - t.x, dy = y - t.y, min = radius + t.radius + 16;
      return dx * dx + dy * dy >= min * min;
    });
    if (clear) break;
  }
  const angle = rng() * Math.PI * 2;
  const speed = (cfg.speed[0] + rng() * (cfg.speed[1] - cfg.speed[0]))
    * difficultyAt(elapsedMs).speedScale;
  return {
    id,
    type,
    golden,
    x, y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    radius,
    spawnedAtMs: elapsedMs,
    expiresAtMs: elapsedMs + (golden ? GOLDEN_LIFETIME_MS : cfg.lifetimeMs),
  };
}

// Advance a target, bouncing off the field walls. Mutates and returns it.
export function stepTarget(target, dtMs, field) {
  const dt = dtMs / 1000;
  target.x += target.vx * dt;
  target.y += target.vy * dt;
  const r = target.radius;
  if (target.x < r) { target.x = r; target.vx = Math.abs(target.vx); }
  if (target.x > field.width - r) { target.x = field.width - r; target.vx = -Math.abs(target.vx); }
  if (target.y < r) { target.y = r; target.vy = Math.abs(target.vy); }
  if (target.y > field.height - r) { target.y = field.height - r; target.vy = -Math.abs(target.vy); }
  return target;
}

export function isExpired(target, elapsedMs) {
  return elapsedMs >= target.expiresAtMs;
}

// Topmost (most recently spawned) target under the point, or null.
export function hitTest(targets, x, y, slopPx = 0) {
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    const dx = x - t.x;
    const dy = y - t.y;
    const r = t.radius + slopPx;
    if (dx * dx + dy * dy <= r * r) return t;
  }
  return null;
}

export function createStats() {
  return {
    score: 0,
    hits: 0,
    misses: 0,
    decoyHits: 0,
    escaped: 0,
    streak: 0,
    bestStreak: 0,
    reactionTotalMs: 0,
    directiveHits: 0,
    priorityHits: 0,
    hitsByType: { drone: 0, speeder: 0, beacon: 0 },
    perfectHits: 0,
    goldenHits: 0,
    bestComboMult: 1,
    directivesCompleted: 0,
    _creditedWindow: -1,
  };
}

// Register a hit on a real target. Returns the points awarded and whether
// the hit matched the active coach directive's priority type.
export function applyHit(stats, target, elapsedMs) {
  const cfg = TARGET_TYPES[target.type];
  const directive = activeDirective(elapsedMs);
  const matchedPriority = !!directive && directive.priorityType === target.type;

  const golden = !!target.golden;
  let base = cfg.points;
  if (golden) base *= GOLDEN_POINTS_MULT;

  const combo = comboForStreak(stats.streak);
  let points = base * combo.mult;

  if (matchedPriority) {
    points = directive.id === 'chain'
      ? points + Math.min(stats.streak, 5) * 2
      : points * directive.multiplier;
  }

  const reactionMs = Math.max(0, elapsedMs - target.spawnedAtMs);
  const perfect = reactionMs <= PERFECT_MS;
  if (perfect) points += PERFECT_BONUS;

  points = Math.round(points);

  stats.score += points;
  stats.hits += 1;
  stats.hitsByType[target.type] += 1;
  stats.reactionTotalMs += reactionMs;
  stats.streak += 1;
  stats.bestStreak = Math.max(stats.bestStreak, stats.streak);
  if (perfect) stats.perfectHits += 1;
  if (golden) stats.goldenHits += 1;
  stats.bestComboMult = Math.max(stats.bestComboMult, combo.mult);
  if (directive) {
    stats.directiveHits += 1;
    if (matchedPriority) stats.priorityHits += 1;
  }

  const directiveCompleted = creditDirectiveCompletion(stats, elapsedMs, directive, matchedPriority);

  return { points, matchedPriority, golden, perfect, comboMult: combo.mult, directiveCompleted };
}

// +DIRECTIVE_BONUS the first time a directive window sees a priority hit.
export function creditDirectiveCompletion(stats, elapsedMs, directive, matchedPriority) {
  if (!directive || !matchedPriority) return false;
  const windowIdx = Math.floor((elapsedMs - DIRECTIVE_START_MS) / DIRECTIVE_WINDOW_MS);
  if (stats._creditedWindow === windowIdx) return false;
  stats._creditedWindow = windowIdx;
  stats.directivesCompleted += 1;
  stats.score += DIRECTIVE_BONUS;
  return true;
}

// Clicked empty sky: streak breaks, no point change.
export function applyMiss(stats) {
  stats.misses += 1;
  stats.streak = 0;
  return { points: 0 };
}

// Clicked a decoy: point penalty and streak break.
export function applyDecoyHit(stats, target) {
  const points = TARGET_TYPES[target.type].points; // negative
  stats.score += points;
  stats.decoyHits += 1;
  stats.streak = 0;
  return { points };
}

// A target timed out. Only punished when it was a beacon during the
// "protect the beacons" directive; otherwise it simply escapes.
export function applyExpire(stats, target, elapsedMs) {
  stats.escaped += 1;
  const directive = activeDirective(elapsedMs);
  if (target.type === 'beacon' && directive?.id === 'beacons') {
    stats.score -= 5;
    stats.streak = 0;
    return { points: -5 };
  }
  return { points: 0 };
}

export function gradeForScore(score) {
  // Recalibrated 2026-12-15 after depth pass (fever/perfect/golden inflate
  // scores ~+33% in 200-run bot sims: casual-bot median 1450 -> 1925).
  // Thresholds scaled +~30% so S stays aspirational for booth humans.
  if (score >= 1600) return 'S';
  if (score >= 1300) return 'A';
  if (score >= 950) return 'B';
  if (score >= 650) return 'C';
  return 'D';
}

// End-of-run skill card.
export function computeResults(stats) {
  const shots = stats.hits + stats.misses + stats.decoyHits;
  return {
    score: stats.score,
    grade: gradeForScore(stats.score),
    accuracyPct: shots === 0 ? 0 : Math.round((stats.hits / shots) * 100),
    avgReactionMs: stats.hits === 0 ? 0 : Math.round(stats.reactionTotalMs / stats.hits),
    priorityPct: stats.directiveHits === 0
      ? 0
      : Math.round((stats.priorityHits / stats.directiveHits) * 100),
    bestStreak: stats.bestStreak,
    perfectHits: stats.perfectHits ?? 0,
    goldenHits: stats.goldenHits ?? 0,
    bestComboMult: stats.bestComboMult ?? 1,
    directivesCompleted: stats.directivesCompleted ?? 0,
    hits: stats.hits,
    decoyHits: stats.decoyHits,
    escaped: stats.escaped,
  };
}

// Pure leaderboard insert: returns a new sorted (desc) board capped at limit.
export function insertScore(board, entry, limit = 10) {
  return [...board, entry]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// Keyboard reticle: move by (dx, dy) pixels, clamped inside the field.
// Pure so keyboard control is unit-testable without a DOM.
export function moveReticle(pos, dx, dy, field) {
  return {
    x: Math.min(field.width, Math.max(0, pos.x + dx)),
    y: Math.min(field.height, Math.max(0, pos.y + dy)),
  };
}

// Shareable one-line result summary (clipboard / social copy).
export function shareText(results) {
  return `SKYLINE PRIORITY — Grade ${results.grade} · ${results.score} pts · ` +
    `${results.avgReactionMs}ms avg reaction · ${results.accuracyPct}% accuracy · ` +
    `${results.priorityPct}% priority calls · best streak x${results.bestStreak}. ` +
    `75 seconds, guard the sky lane.`;
}
