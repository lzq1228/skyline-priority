// Skyline Priority — browser shell: canvas rendering, input, HUD, screens.
// All rules live in logic.js; this file only presents and forwards events.
import {
  GAME_DURATION_MS,
  activeDirective,
  applyDecoyHit,
  applyExpire,
  applyHit,
  applyMiss,
  comboForStreak,
  computeResults,
  DIRECTIVE_BONUS,
  createRng,
  createStats,
  difficultyAt,
  hitTest,
  insertScore,
  isExpired,
  moveReticle,
  shareText,
  spawnTarget,
  stepTarget,
} from './logic.js';

const FIELD = { width: 960, height: 540 };
const LS_BOARD = 'skyline.leaderboard.v1';
const LS_SETTINGS = 'skyline.settings.v1';
const LS_TUTORIAL = 'skyline.tutorial.v1';
const RETICLE_SPEED_PX_S = 620;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const el = (id) => document.getElementById(id);
const hudTime = el('hud-time');
const hudScore = el('hud-score');
const hudStreak = el('hud-streak');
const hudDirective = el('hud-directive');
const timeBarFill = el('time-bar-fill');

// Palettes: shape already differs per type; colorblind mode also swaps hues
// to a blue/orange/white set that stays separable under common deficiencies.
const PALETTES = {
  normal:     { drone: '#37e0ff', speeder: '#ffd23f', beacon: '#7dff8a', decoy: '#ff5470' },
  colorblind: { drone: '#56b4e9', speeder: '#e69f00', beacon: '#f0e442', decoy: '#ffffff' },
};
const GOLD = '#ffd23f';

const settings = loadSettings();
let state = 'menu'; // menu | playing | paused | results
let targets = [];
let stats = createStats();
let rng = createRng(Date.now() % 2 ** 31);
let nextId = 1;
let startStamp = 0;
let pausedAt = 0;
let pauseTotalMs = 0;
let lastFrame = 0;
let spawnAccMs = 0;
let lastDirectiveId = null;
let floaters = []; // {x,y,text,color,bornMs,untilMs}
let particles = []; // {x,y,vx,vy,r,color,bornMs,lifeMs}
let shockwaves = []; // {x,y,color,bornMs,lifeMs,maxR}
let shakeUntilMs = 0;
let shakeAmp = 0;
let audioCtx = null;
let lastTickSecond = null;
const reticle = { x: FIELD.width / 2, y: FIELD.height / 2, visible: false };
const heldKeys = new Set();
const ARROW_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function loadSettings() {
  try {
    return { colorblind: false, muted: false, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') };
  } catch { return { colorblind: false, muted: false }; }
}
function saveSettings() {
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch { /* storage may be unavailable */ }
}

function loadBoard() {
  try { return JSON.parse(localStorage.getItem(LS_BOARD) || '[]'); } catch { return []; }
}
function saveBoard(board) {
  try { localStorage.setItem(LS_BOARD, JSON.stringify(board)); } catch { /* storage may be unavailable */ }
}

function renderBoard(node, board) {
  node.innerHTML = '<h3>LOCAL LEADERBOARD</h3>' + (board.length === 0
    ? '<p class="empty">No runs yet — set the pace.</p>'
    : '<ol>' + board.map((e, i) =>
        `<li><span>${i + 1}. ${escapeHtml(e.name)}</span><span>${e.score} · ${e.grade}</span></li>`).join('') + '</ol>');
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- Synth sound: short oscillator tones, no audio assets. Mute respected. ---
function tone(freq, ms = 70, { type = 'sine', delayMs = 0, volume = 0.06, slideTo = null } = {}) {
  if (settings.muted) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime + delayMs / 1000;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + ms / 1000);
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + ms / 1000);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  } catch { /* audio is decorative; never break the loop */ }
}
const sfx = {
  // Hit pitch climbs with the streak so a chain is audible.
  hit(streak) { tone(520 + Math.min(streak, 20) * 30, 70, { type: 'triangle' }); },
  priority() { tone(880, 80, { type: 'triangle' }); tone(1320, 110, { type: 'triangle', delayMs: 70 }); },
  miss() { tone(220, 70, { slideTo: 160 }); },
  decoy() { tone(140, 200, { type: 'sawtooth', volume: 0.05 }); tone(147, 200, { type: 'sawtooth', volume: 0.04 }); },
  directive() { tone(784, 90, { type: 'triangle' }); tone(1046, 130, { type: 'triangle', delayMs: 90 }); },
  tick() { tone(1050, 45, { volume: 0.045 }); },
  end() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 160, { type: 'triangle', delayMs: i * 115 })); },
};

function elapsedMs(now) {
  return now - startStamp - pauseTotalMs;
}

function tutorialSeen() {
  try { return localStorage.getItem(LS_TUTORIAL) === '1'; } catch { return false; }
}
function showTutorial() {
  el('overlay-tutorial').classList.remove('hidden');
  el('btn-tutorial-start').focus({ preventScroll: true });
}
// First START detours through the tutorial; after that it starts directly.
function requestStart() {
  if (!tutorialSeen()) { showTutorial(); return; }
  startRun();
}

function startRun() {
  targets = [];
  floaters = [];
  particles = [];
  shockwaves = [];
  shakeUntilMs = 0;
  stats = createStats();
  rng = createRng(Date.now() % 2 ** 31);
  nextId = 1;
  spawnAccMs = 0;
  pauseTotalMs = 0;
  lastDirectiveId = null;
  lastTickSecond = null;
  heldKeys.clear();
  reticle.x = FIELD.width / 2;
  reticle.y = FIELD.height / 2;
  reticle.visible = false;
  startStamp = performance.now();
  state = 'playing';
  el('overlay-menu').classList.add('hidden');
  el('overlay-results').classList.add('hidden');
  el('overlay-pause').classList.add('hidden');
  el('overlay-tutorial').classList.add('hidden');
  el('share-status').textContent = '';
  hudDirective.textContent = '';
  hudDirective.classList.remove('flash');
  syncHud(0);
  canvas.focus({ preventScroll: true });
}

function endRun() {
  state = 'results';
  heldKeys.clear();
  sfx.end();
  const r = computeResults(stats);
  el('skill-card').innerHTML = `
    <div class="stat grade"><b>${r.grade}</b><span>GRADE</span></div>
    <div class="stat"><b>${r.score}</b><span>SCORE</span></div>
    <div class="stat"><b>${r.avgReactionMs}ms</b><span>AVG REACTION</span></div>
    <div class="stat"><b>${r.accuracyPct}%</b><span>ACCURACY</span></div>
    <div class="stat"><b>${r.priorityPct}%</b><span>PRIORITY CALLS</span></div>
    <div class="stat"><b>×${r.bestStreak}</b><span>BEST STREAK</span></div>
    <div class="stat"><b>${r.perfectHits}</b><span>PERFECT HITS</span></div>
    <div class="stat"><b>${r.goldenHits}</b><span>GOLDEN HITS</span></div>
    <div class="stat"><b>x${r.bestComboMult}</b><span>BEST FEVER</span></div>`;
  el('save-score').style.display = '';
  el('share-status').textContent = '';
  renderBoard(el('results-board'), loadBoard());
  el('overlay-results').classList.remove('hidden');
}

function pauseRun() {
  if (state !== 'playing') return;
  state = 'paused';
  pausedAt = performance.now();
  heldKeys.clear();
  el('overlay-pause').classList.remove('hidden');
}
function resumeRun() {
  if (state !== 'paused') return;
  pauseTotalMs += performance.now() - pausedAt;
  state = 'playing';
  el('overlay-pause').classList.add('hidden');
  canvas.focus({ preventScroll: true });
}
function quitToMenu() {
  state = 'menu';
  targets = [];
  particles = [];
  heldKeys.clear();
  el('overlay-pause').classList.add('hidden');
  el('overlay-results').classList.add('hidden');
  renderBoard(el('menu-board'), loadBoard());
  el('overlay-menu').classList.remove('hidden');
}

function syncHud(elapsed) {
  const remainingMs = Math.max(0, GAME_DURATION_MS - elapsed);
  hudTime.textContent = (remainingMs / 1000).toFixed(1);
  hudScore.textContent = String(stats.score);
  const combo = comboForStreak(stats.streak);
  hudStreak.textContent = combo.mult > 1 ? `×${stats.streak} · ${combo.label}` : `×${stats.streak}`;
  hudStreak.classList.toggle('hot', stats.streak >= 8);
  const urgent = remainingMs <= 10_000 && state === 'playing';
  hudTime.classList.toggle('urgent', urgent);
  timeBarFill.style.width = `${(remainingMs / GAME_DURATION_MS) * 100}%`;
  timeBarFill.classList.toggle('urgent', urgent);
}

function update(now, dtMs) {
  const elapsed = elapsedMs(now);
  if (elapsed >= GAME_DURATION_MS) { syncHud(GAME_DURATION_MS); endRun(); return; }

  // Held arrow keys glide the reticle (clamped by the pure helper).
  if (heldKeys.size > 0) {
    let dx = (heldKeys.has('ArrowRight') ? 1 : 0) - (heldKeys.has('ArrowLeft') ? 1 : 0);
    let dy = (heldKeys.has('ArrowDown') ? 1 : 0) - (heldKeys.has('ArrowUp') ? 1 : 0);
    if (dx !== 0 && dy !== 0) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
    const step = RETICLE_SPEED_PX_S * dtMs / 1000;
    const moved = moveReticle(reticle, dx * step, dy * step, FIELD);
    reticle.x = moved.x;
    reticle.y = moved.y;
  }

  spawnAccMs += dtMs;
  const interval = difficultyAt(elapsed).spawnIntervalMs;
  while (spawnAccMs >= interval) {
    spawnAccMs -= interval;
    targets.push(spawnTarget(rng, nextId++, elapsed, FIELD, targets));
  }

  const survivors = [];
  for (const t of targets) {
    stepTarget(t, dtMs, FIELD);
    if (isExpired(t, elapsed)) {
      const { points } = applyExpire(stats, t, elapsed);
      if (points !== 0) addFloater(t.x, t.y, `${points}`, '#ff5470', now);
    } else {
      survivors.push(t);
    }
  }
  targets = survivors;
  floaters = floaters.filter((f) => now < f.untilMs);
  particles = particles.filter((p) => now - p.bornMs < p.lifeMs);
  shockwaves = shockwaves.filter((w) => now - w.bornMs < w.lifeMs);
  for (const p of particles) {
    p.x += p.vx * dtMs / 1000;
    p.y += p.vy * dtMs / 1000;
    p.vy += 260 * dtMs / 1000; // gentle gravity
  }

  const directive = activeDirective(elapsed);
  if (directive?.id !== lastDirectiveId) {
    lastDirectiveId = directive?.id ?? null;
    if (directive) {
      sfx.directive();
      hudDirective.classList.remove('flash');
      void hudDirective.offsetWidth; // restart the CSS animation
      hudDirective.classList.add('flash');
    }
  }
  hudDirective.textContent = directive ? `COACH: ${directive.label}` : '';

  const remainingS = Math.ceil((GAME_DURATION_MS - elapsed) / 1000);
  if (remainingS <= 5 && remainingS >= 1 && remainingS !== lastTickSecond) {
    lastTickSecond = remainingS;
    sfx.tick();
  }
  syncHud(elapsed);
}

function addFloater(x, y, text, color, now) {
  floaters.push({ x, y, text, color, bornMs: now, untilMs: now + 750 });
}

function burst(x, y, color, count, now) {
  if (REDUCED_MOTION.matches) return;
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const speed = 60 + Math.random() * 220;
    particles.push({
      x, y,
      vx: Math.cos(ang) * speed,
      vy: Math.sin(ang) * speed - 60,
      r: 2 + Math.random() * 3,
      color,
      bornMs: now,
      lifeMs: 380 + Math.random() * 320,
    });
  }
}

// --- Scenery + target rendering v2 (deepseek-v4.1-flash-1214, 2026-12-15) ---
// --- Scenery v2: precomputed once (seeded) so windows/stars don't flicker. ---
const sceneryRng = createRng(0x5eed);

// Stars with per-star twinkle + a few bright "hero" stars for depth.
const STARS = Array.from({ length: 130 }, () => {
  const bright = sceneryRng() < 0.12;
  return {
    x: sceneryRng() * FIELD.width,
    y: sceneryRng() * FIELD.height * 0.74,
    r: bright ? 1.6 + sceneryRng() * 1.2 : 0.6 + sceneryRng() * 1.2,
    phase: sceneryRng() * Math.PI * 2,
    speed: 0.6 + sceneryRng() * 1.4,
    bright,
    tint: sceneryRng(),
  };
});

function v2MakeSkyline(baseH, varH, minW, maxW, litRatio, opts) {
  const buildings = [];
  let x = -12;
  while (x < FIELD.width + 12) {
    const w = minW + sceneryRng() * (maxW - minW);
    const h = baseH + sceneryRng() * varH;
    const windows = [];
    const colW = 13, rowH = 16;
    const warmRatio = 0.5 + sceneryRng() * 0.35;
    for (let wy = FIELD.height - h + 14; wy < FIELD.height - 16; wy += rowH) {
      for (let wx = x + 7; wx < x + w - 9; wx += colW) {
        if (sceneryRng() < litRatio) {
          const warm = sceneryRng() < warmRatio;
          windows.push({
            x: wx, y: wy,
            warm,
            a: 0.55 + sceneryRng() * 0.45,
            w: 5, h: 7,
            flick: sceneryRng() < 0.06 ? sceneryRng() * 1000 : 0,
          });
        }
      }
    }
    const roofType = sceneryRng();
    buildings.push({
      x, w, h, windows,
      roof: roofType < 0.22 ? 'antenna'
        : roofType < 0.42 ? 'spire'
        : roofType < 0.58 ? 'tank'
        : roofType < 0.72 ? 'step'
        : 'flat',
      roofSeed: sceneryRng(),
      awning: sceneryRng() < 0.35,
      tone: sceneryRng(),
    });
    x += w + 3 + sceneryRng() * 9;
  }
  return buildings;
}

const SKYLINE_BACK = v2MakeSkyline(120, 130, 60, 110, 0.32);
const SKYLINE_FRONT = v2MakeSkyline(55, 95, 80, 140, 0.45);

// Distant mountain ridge silhouette (precomputed polyline).
const V2_RIDGE = (() => {
  const pts = [];
  const rng = createRng(0x1234);
  let y = FIELD.height * 0.78;
  for (let x = -20; x <= FIELD.width + 20; x += 26) {
    y += (rng() - 0.5) * 26;
    y = Math.max(FIELD.height * 0.62, Math.min(FIELD.height * 0.82, y));
    pts.push({ x, y });
  }
  return pts;
})();

// Cloud sprites (parameterized, drawn as soft ellipses).
const V2_CLOUDS = (() => {
  const rng = createRng(0xc10d);
  return Array.from({ length: 9 }, () => ({
    x: rng() * (FIELD.width + 260) - 130,
    y: 40 + rng() * 190,
    s: 0.6 + rng() * 1.1,
    speed: 3 + rng() * 9,
    alpha: 0.06 + rng() * 0.12,
    seed: rng() * 10,
  }));
})();

// Aurora ribbon control state (smooth sine-driven, no allocations).
const V2_AURORA = {
  layers: [
    { y: 120, amp: 28, len: 0.0042, speed: 0.00021, width: 96, hue: 'rgba(70,255,205,', a: 0.16, phase: 0.0 },
    { y: 168, amp: 22, len: 0.0055, speed: 0.00016, width: 78, hue: 'rgba(120,170,255,', a: 0.13, phase: 1.7 },
    { y: 96,  amp: 18, len: 0.0068, speed: 0.00027, width: 62, hue: 'rgba(190,120,255,', a: 0.09, phase: 3.1 },
  ],
};

// Shooting star state (module-level, no alloc per frame).
const V2_SHOOT = {
  active: false,
  nextAt: 4200,
  startAt: 0,
  dur: 900,
  x0: 0, y0: 0, x1: 0, y1: 0,
};

let v2SkyGradient = null;
let v2Vignette = null;
let v2StreetGlow = null;
let v2MoonHalo = null;
let v2NebulaA = null;
let v2NebulaB = null;
let v2HorizonHaze = null;
const V2_MOON = { x: FIELD.width - 105, y: 78, r: 34 };

function v2EnsureStaticGradients() {
  if (v2SkyGradient) return;
  const W = FIELD.width, H = FIELD.height;

  v2SkyGradient = ctx.createLinearGradient(0, 0, 0, H);
  v2SkyGradient.addColorStop(0.00, '#040822');
  v2SkyGradient.addColorStop(0.28, '#0a1447');
  v2SkyGradient.addColorStop(0.55, '#15255f');
  v2SkyGradient.addColorStop(0.76, '#2b2f6d');
  v2SkyGradient.addColorStop(0.90, '#3a2f63');
  v2SkyGradient.addColorStop(1.00, '#0a0d24');

  // Vignette drawn as a radial gradient overlay.
  v2Vignette = ctx.createRadialGradient(W * 0.5, H * 0.48, H * 0.35, W * 0.5, H * 0.5, H * 0.92);
  v2Vignette.addColorStop(0, 'rgba(0,0,0,0)');
  v2Vignette.addColorStop(0.72, 'rgba(0,0,0,0.10)');
  v2Vignette.addColorStop(1, 'rgba(0,0,0,0.48)');

  v2HorizonHaze = ctx.createLinearGradient(0, H * 0.52, 0, H);
  v2HorizonHaze.addColorStop(0, 'rgba(120,140,220,0)');
  v2HorizonHaze.addColorStop(0.62, 'rgba(120,140,220,0.10)');
  v2HorizonHaze.addColorStop(1, 'rgba(255,180,120,0.16)');

  v2NebulaA = ctx.createRadialGradient(W * 0.24, H * 0.26, 10, W * 0.24, H * 0.26, 260);
  v2NebulaA.addColorStop(0, 'rgba(90,140,255,0.20)');
  v2NebulaA.addColorStop(0.5, 'rgba(90,100,255,0.08)');
  v2NebulaA.addColorStop(1, 'rgba(90,100,255,0)');

  v2NebulaB = ctx.createRadialGradient(W * 0.78, H * 0.34, 10, W * 0.78, H * 0.34, 230);
  v2NebulaB.addColorStop(0, 'rgba(200,90,220,0.16)');
  v2NebulaB.addColorStop(0.5, 'rgba(180,80,200,0.07)');
  v2NebulaB.addColorStop(1, 'rgba(180,80,200,0)');

  v2MoonHalo = ctx.createRadialGradient(V2_MOON.x, V2_MOON.y, V2_MOON.r * 0.55, V2_MOON.x, V2_MOON.y, V2_MOON.r * 3.4);
  v2MoonHalo.addColorStop(0, 'rgba(232,240,255,0.34)');
  v2MoonHalo.addColorStop(0.4, 'rgba(190,210,255,0.12)');
  v2MoonHalo.addColorStop(1, 'rgba(190,210,255,0)');

  v2StreetGlow = ctx.createLinearGradient(0, H - 70, 0, H);
  v2StreetGlow.addColorStop(0, 'rgba(255,190,110,0)');
  v2StreetGlow.addColorStop(0.65, 'rgba(255,180,100,0.10)');
  v2StreetGlow.addColorStop(1, 'rgba(255,170,90,0.22)');
}

function v2DrawStars(now) {
  const rm = REDUCED_MOTION.matches;
  // Base pass.
  for (const s of STARS) {
    let a;
    if (rm) {
      a = s.bright ? 0.95 : 0.72;
    } else {
      const tw = 0.5 + 0.5 * Math.sin(now / (520 + s.speed * 300) + s.phase);
      a = s.bright ? 0.55 + 0.5 * tw : 0.28 + 0.55 * tw;
    }
    ctx.globalAlpha = a;
    // Cheap tint variety without per-star gradients.
    ctx.fillStyle = s.tint < 0.7 ? '#e6eeff' : (s.tint < 0.9 ? '#fff1d6' : '#bfe4ff');
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
    if (s.bright) {
      // Cross sparkle for hero stars.
      ctx.globalAlpha = a * 0.55;
      ctx.fillRect(s.x - s.r * 3.2, s.y - 0.5, s.r * 6.4, 1);
      ctx.fillRect(s.x - 0.5, s.y - s.r * 3.2, 1, s.r *6.4);
    }
  }
  ctx.globalAlpha = 1;
}

function v2DrawAurora(now) {
  if (REDUCED_MOTION.matches) {
    // Static, subtle ribbons.
    for (const L of V2_AURORA.layers) {
      v2AuroraBand(L, 0, now, 0.32);
    }
    return;
  }
  for (const L of V2_AURORA.layers) {
    v2AuroraBand(L, 1, now, 0.55);
  }
}

function v2AuroraBand(L, anim, now, amount) {
  const step = 40;
  const W = FIELD.width;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  // Draw a filled band: upper edge + lower edge via polygon.
  ctx.beginPath();
  const t = anim ? now * L.speed : 0;
  // Upper edge left->right
  let first = true;
  for (let x = -step; x <= W + step; x += step) {
    const yy = L.y
      + Math.sin(x * L.len + t + L.phase) * L.amp
      + Math.sin(x * L.len * 2.3 - t * 1.4 + L.phase * 0.5) * L.amp * 0.35;
    if (first) { ctx.moveTo(x, yy); first = false; }
    else ctx.lineTo(x, yy);
  }
  // Lower edge right->left (offset by width, varying)
  for (let x = W + step; x >= -step; x -= step) {
    const yy = L.y
      + Math.sin(x * L.len + t + L.phase) * L.amp
      + Math.sin(x * L.len * 2.3 - t * 1.4 + L.phase * 0.5) * L.amp * 0.35
      + L.width * (0.7 + 0.3 * Math.sin(x * 0.006 + t * 0.8));
    ctx.lineTo(x, yy);
  }
  ctx.closePath();
  // Use a vertical gradient? Cheap alternative: semi-transparent fill + stroke.
  ctx.fillStyle = L.hue + (L.a * amount).toFixed(3) + ')';
  ctx.fill();

  // Bright top edge line for ribbon sharpness.
  ctx.beginPath();
  first = true;
  for (let x = -step; x <= W + step; x += step) {
    const yy = L.y
      + Math.sin(x * L.len + t + L.phase) * L.amp
      + Math.sin(x * L.len * 2.3 - t * 1.4 + L.phase * 0.5) * L.amp * 0.35;
    if (first) { ctx.moveTo(x, yy); first = false; }
    else ctx.lineTo(x, yy);
  }
  ctx.strokeStyle = L.hue + (L.a * 1.6 * amount).toFixed(3) + ')';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function v2DrawClouds(now) {
  const rm = REDUCED_MOTION.matches;
  const H = FIELD.height;
  const W = FIELD.width;
  ctx.save();
  for (const c of V2_CLOUDS) {
    let x = c.x;
    if (!rm) {
      x = (c.x + (now * 0.001 * c.speed) + 260) % (W + 260) - 130;
    }
    const s = c.s;
    const px = x, py = c.y;
    ctx.globalAlpha = c.alpha;
    // Soft cloud made from a few overlapping ellipses (no gradient alloc).
    ctx.fillStyle = '#c8d6ff';
    ctx.beginPath();
    ctx.ellipse(px, py, 70 * s, 20 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(px - 40 * s, py + 6 * s, 42 * s, 16 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(px + 48 * s, py + 4 * s, 38 * s, 14 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(px + 6 * s, py - 12 * s, 34 * s, 18 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function v2DrawShootingStar(now) {
  if (REDUCED_MOTION.matches) return;
  if (!V2_SHOOT.active) {
    if (now >= V2_SHOOT.nextAt) {
      const rng = createRng(0x5a2 + Math.floor(now / 97));
      const x0 = rng() * FIELD.width * 0.75 + 40;
      const y0 = rng() * FIELD.height * 0.26 + 20;
      const angle = Math.PI * (0.25 + rng() * 0.25);
      const dist = 220 + rng() * 140;
      V2_SHOOT.x0 = x0;
      V2_SHOOT.y0 = y0;
      V2_SHOOT.x1 = x0 + Math.cos(angle) * dist;
      V2_SHOOT.y1 = y0 + Math.sin(angle) * dist;
      V2_SHOOT.startAt = now;
      V2_SHOOT.dur = 700 + rng() * 500;
      V2_SHOOT.active = true;
    }
    return;
  }
  const p = (now - V2_SHOOT.startAt) / V2_SHOOT.dur;
  if (p >= 1) {
    V2_SHOOT.active = false;
    V2_SHOOT.nextAt = now + 5000 + Math.random() * 7000;
    return;
  }
  const ease = 1 - Math.pow(1 - p, 2);
  const hx = V2_SHOOT.x0 + (V2_SHOOT.x1 - V2_SHOOT.x0) * ease;
  const hy = V2_SHOOT.y0 + (V2_SHOOT.y1 - V2_SHOOT.y0) * ease;
  const tailX = hx - (V2_SHOOT.x1 - V2_SHOOT.x0) * 0.22;
  const tailY = hy - (V2_SHOOT.y1 - V2_SHOOT.y0) * 0.22;
  ctx.save();
  const alpha = Math.sin(p * Math.PI);
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createLinearGradient(tailX, tailY, hx, hy);
  g.addColorStop(0, 'rgba(180,220,255,0)');
  g.addColorStop(1, 'rgba(240,250,255,' + (0.9 * alpha).toFixed(3) + ')');
  ctx.strokeStyle = g;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(tailX, tailY);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  // Head glow.
  ctx.fillStyle = 'rgba(255,255,255,' + (0.95 * alpha).toFixed(3) + ')';
  ctx.beginPath();
  ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function v2DrawMoon(now) {
  const { x: mx, y: my, r: mr } = V2_MOON;
  ctx.save();
  ctx.fillStyle = v2MoonHalo;
  ctx.beginPath(); ctx.arc(mx, my, mr * 3.4, 0, Math.PI * 2); ctx.fill();
  // Moon disc with subtle shading gradient (cached-ish: create per call is cheap once, but avoid: use flat + arc overlay).
  const grad = ctx.createRadialGradient(mx - mr * 0.4, my - mr * 0.4, mr * 0.15, mx, my, mr);
  grad.addColorStop(0, '#fdfcf0');
  grad.addColorStop(0.65, '#eef0e2');
  grad.addColorStop(1, '#c9cfd8');
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill();
  // Craters.
  ctx.fillStyle = 'rgba(150,158,178,0.55)';
  const craters = [[-11, -7, 7], [9, 4, 5.5], [-3, 13, 4.5], [14, -13, 4], [-16, 9, 3.2]];
  for (const [cx, cy, cr] of craters) {
    ctx.beginPath(); ctx.arc(mx + cx, my + cy, cr, 0, Math.PI * 2); ctx.fill();
  }
  // Thin rim light.
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(mx, my, mr - 0.8, Math.PI * 0.9, Math.PI * 1.55); ctx.stroke();
  ctx.restore();
}

function v2DrawRidge() {
  // Distant mountains with gradient haze.
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(-20, FIELD.height);
  for (const p of V2_RIDGE) ctx.lineTo(p.x, p.y);
  ctx.lineTo(FIELD.width + 20, FIELD.height);
  ctx.closePath();
  // Flat fill + haze overlay (no gradient allocation per frame).
  ctx.fillStyle = 'rgba(30,42,92,0.55)';
  ctx.fill();
  ctx.fillStyle = v2HorizonHaze;
  ctx.fill();
  // Rim light along ridge top.
  ctx.beginPath();
  for (let i = 0; i < V2_RIDGE.length; i++) {
    const p = V2_RIDGE[i];
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = 'rgba(120,150,235,0.22)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}

function v2DrawRooftop(b, baseY, now) { // now param added: deepseek original referenced undefined `now`
  // Draw rooftop details based on type.
  const cx = b.x + b.w * 0.5;
  const topY = baseY - b.h;
  if (b.roof === 'antenna') {
    const ax = cx + (b.roofSeed - 0.5) * b.w * 0.4;
    const ah = 16 + b.roofSeed * 22;
    ctx.beginPath();
    ctx.moveTo(ax, topY);
    ctx.lineTo(ax, topY - ah);
    ctx.strokeStyle = 'rgba(40,52,100,0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Crossbars.
    ctx.beginPath();
    ctx.moveTo(ax - 5, topY - ah * 0.6);
    ctx.lineTo(ax + 5, topY - ah * 0.6);
    ctx.moveTo(ax - 3.5, topY - ah * 0.85);
    ctx.lineTo(ax + 3.5, topY - ah * 0.85);
    ctx.stroke();
    // Blinking beacon light (red).
    const blink = REDUCED_MOTION.matches ? 0.75 : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(now * 0.004 + b.roofSeed * 10));
    ctx.fillStyle = 'rgba(255,90,90,' + blink.toFixed(2) + ')';
    ctx.beginPath();
    ctx.arc(ax, topY - ah - 1, 2.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (b.roof === 'spire') {
    const sx = cx;
    const sh = 20 + b.roofSeed * 18;
    ctx.fillStyle = 'rgba(14,20,56,0.95)';
    ctx.beginPath();
    ctx.moveTo(sx - 5, topY);
    ctx.lineTo(sx, topY - sh);
    ctx.lineTo(sx + 5, topY);
    ctx.closePath();
    ctx.fill();
  } else if (b.roof === 'tank') {
    const tx = cx + (b.roofSeed - 0.5) * b.w * 0.3;
    const tw = 12;
    const th = 14;
    ctx.fillStyle = 'rgba(24,32,72,0.95)';
    // Legs.
    ctx.fillRect(tx - tw * 0.4, topY - 6, 2, 6);
    ctx.fillRect(tx + tw * 0.4 - 2, topY - 6, 2, 6);
    // Body.
    ctx.fillRect(tx - tw * 0.5, topY - 6 - th, tw, th);
    // Cap.
    ctx.beginPath();
    ctx.moveTo(tx - tw * 0.5, topY - 6 - th);
    ctx.lineTo(tx, topY - 10 - th);
    ctx.lineTo(tx + tw * 0.5, topY - 6 - th);
    ctx.closePath();
    ctx.fill();
  } else if (b.roof === 'step') {
    const sw = b.w * 0.5;
    const sh = 10 + b.roofSeed * 14;
    ctx.fillStyle = 'rgba(18,26,64,0.95)';
    ctx.fillRect(cx - sw * 0.5, topY - sh, sw, sh);
    // tiny antenna on step.
    ctx.beginPath();
    ctx.moveTo(cx, topY - sh);
    ctx.lineTo(cx, topY - sh - 8);
    ctx.strokeStyle = 'rgba(40,52,100,0.95)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  if (b.awning) {
    // Small warm awning strip along the base.
    ctx.fillStyle = 'rgba(255,170,90,0.10)';
    ctx.fillRect(b.x + 3, baseY - 8, b.w - 6, 8);
  }
}

// Cached window colors (no gradient alloc).
const V2_WIN_COLORS = {
  warm: ['rgba(255,214,120,', 'rgba(255,180,90,', 'rgba(255,236,170,'],
  cool: ['rgba(150,200,255,', 'rgba(120,230,220,', 'rgba(190,180,255,'],
};

function v2DrawSkylineLayer(buildings, now, layerIdx) {
  const baseY = FIELD.height;
  const body = layerIdx === 0 ? 'rgba(20,28,72,0.88)' : 'rgba(6,10,32,0.96)';
  const rim = layerIdx === 0 ? 'rgba(70,90,170,0.25)' : 'rgba(90,120,220,0.18)';

  // Body pass.
  ctx.fillStyle = body;
  for (const b of buildings) {
    ctx.fillRect(b.x, baseY - b.h, b.w, b.h);
  }
  // Rim light pass on left edge (subtle depth).
  ctx.fillStyle = rim;
  for (const b of buildings) {
    ctx.fillRect(b.x, baseY - b.h, 2, b.h);
  }
  // Rooftop details.
  for (const b of buildings) v2DrawRooftop(b, baseY, now);

  // Windows: batch by color bucket to minimize state changes.
  for (const b of buildings) {
    for (const win of b.windows) {
      let a = win.a * (layerIdx === 0 ? 0.55 : 1);
      if (win.flick && !REDUCED_MOTION.matches) {
        a *= 0.75 + 0.25 * Math.sin(now * 0.003 + win.flick);
      }
      const bank = win.warm ? V2_WIN_COLORS.warm : V2_WIN_COLORS.cool;
      const c = bank[Math.floor(win.flick * 3) % bank.length];
      ctx.fillStyle = c + a.toFixed(2) + ')';
      ctx.fillRect(win.x, win.y, win.w, win.h);
      // Tiny highlight top edge for window depth.
      ctx.fillStyle = 'rgba(255,255,255,' + (a * 0.18).toFixed(2) + ')';
      ctx.fillRect(win.x, win.y, win.w, 1);
    }
  }
}

function v2DrawStreetGlow(now) {
  ctx.save();
  ctx.fillStyle = v2StreetGlow;
  ctx.fillRect(0, FIELD.height - 70, FIELD.width, 70);
  // A couple of street-light dots along bottom for life.
  const t = REDUCED_MOTION.matches ? 0 : now * 0.002;
  for (let i = 0; i < 8; i++) {
    const x = 80 + i * 112;
    const a = 0.14 + 0.06 * Math.sin(t + i * 1.3);
    ctx.fillStyle = 'rgba(255,200,120,' + a.toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(x, FIELD.height - 12, 26, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawScenery(now) {
  v2EnsureStaticGradients();
  const W = FIELD.width, H = FIELD.height;

  // Sky base.
  ctx.fillStyle = v2SkyGradient;
  ctx.fillRect(0, 0, W, H);

  // Nebula glows (soft, additive-ish).
  if (!REDUCED_MOTION.matches) {
    ctx.save();
    ctx.globalAlpha = 0.9 + 0.1 * Math.sin(now * 0.0005);
    ctx.fillStyle = v2NebulaA;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = v2NebulaB;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else {
    ctx.fillStyle = v2NebulaA; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = v2NebulaB; ctx.fillRect(0, 0, W, H);
  }

  // Aurora ribbons.
  v2DrawAurora(now);

  // Stars.
  v2DrawStars(now);

  // Moon.
  v2DrawMoon(now);

  // Shooting star (behind clouds).
  v2DrawShootingStar(now);

  // Clouds.
  v2DrawClouds(now);

  // Distant ridge + haze.
  v2DrawRidge();

  // Subtle lane guide (kept, but refined with a soft glow).
  ctx.save();
  ctx.strokeStyle = 'rgba(55,224,255,0.14)';
  ctx.lineWidth = 1;
  ctx.setLineDash([8, 12]);
  ctx.beginPath();
  ctx.moveTo(0, H * 0.45);
  ctx.lineTo(W, H * 0.45);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Skyline back then front.
  v2DrawSkylineLayer(SKYLINE_BACK, now, 0);
  // Atmospheric haze between layers.
  ctx.fillStyle = 'rgba(70,90,180,0.10)';
  ctx.fillRect(0, H * 0.62, W, H * 0.38);
  v2DrawSkylineLayer(SKYLINE_FRONT, now, 1);

  // Street glow at bottom.
  v2DrawStreetGlow(now);

  // Vignette overlay.
  ctx.fillStyle = v2Vignette;
  ctx.fillRect(0, 0, W, H);
}

function easeOutBack(t) {
  const c = 1.70158;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

// ============================================================================
// Target rendering v2: object-like, distinct shapes & silhouettes.
// Signature: drawTargetShape(t, r, color, now, hot, lifeLeft)
// ============================================================================

// Helper: cached-per-color target glow via shadowBlur (no gradient alloc).
function v2WithGlow(color, blur, fn) {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  fn();
  ctx.restore();
}

// Drone: quadcopter with 4 rotor arms, spinning props, body dome, blinking light.
function v2DrawDrone(t, r, color, now, hot, lifeLeft) {
  const x = t.x, y = t.y;
  const spin = REDUCED_MOTION.matches ? 0.4 : (now * 0.02);
  const blink = REDUCED_MOTION.matches ? 0.7 : (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(now * 0.012)));

  ctx.save();
  ctx.translate(x, y);

  // Soft ground/air shadow ellipse (gives object weight).
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(0, r * 0.85, r * 0.9, r * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();

  // Outer radius pulse ring for readability.
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.35 + 0.25 * lifeLeft;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.02, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Arms: 4 diagonal struts from body to rotors.
  const armLen = r * 0.62;
  const armAngles = [Math.PI * 0.75, Math.PI * 0.25, -Math.PI * 0.25, -Math.PI * 0.75];
  const rotorPoints = [];
  ctx.strokeStyle = 'rgba(20,26,60,0.95)';
  ctx.lineWidth = Math.max(2, r * 0.14);
  for (const a of armAngles) {
    const ex = Math.cos(a) * armLen;
    const ey = Math.sin(a) * armLen;
    ctx.beginPath();
    ctx.moveTo(0, ey * 0.18);
    const mx = ex * 0.55, my = ey * 0.55;
    ctx.quadraticCurveTo(mx, my + ey * 0.12, ex, ey);
    ctx.stroke();
    rotorPoints.push({ x: ex, y: ey });
  }

  // Rotor discs: blurred ellipse + spinning blades.
  for (const p of rotorPoints) {
    const rr = r * 0.36;
    const blur = REDUCED_MOTION.matches ? 0.75 : (0.55 + 0.35 * Math.sin(spin + p.x));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.fillStyle = 'rgba(180,200,255,' + (0.18 * blur).toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(0, 0, rr, rr * 0.45, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(200,220,255,' + (0.55 * blur).toFixed(3) + ')';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(0, 0, rr, rr * 0.45, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.rotate(spin + p.x * 0.7);
    ctx.strokeStyle = 'rgba(30,40,80,0.85)';
    ctx.lineWidth = Math.max(1.5, r * 0.06);
    for (let b = 0; b < 2; b++) {
      const ba = b * Math.PI;
      ctx.beginPath();
      ctx.moveTo(Math.cos(ba) * rr * 0.75, Math.sin(ba) * rr * 0.32);
      ctx.lineTo(-Math.cos(ba) * rr * 0.75, -Math.sin(ba) * rr * 0.32);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(60,72,120,0.95)';
    ctx.beginPath();
    ctx.arc(0, 0, rr * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Central body with radial gradient dome.
  const bodyR = r * 0.5;
  const grad = ctx.createRadialGradient(-bodyR * 0.35, -bodyR * 0.4, bodyR * 0.1, 0, 0, bodyR);
  grad.addColorStop(0, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.25, color);
  grad.addColorStop(0.85, 'rgba(20,26,60,0.95)');
  grad.addColorStop(1, 'rgba(8,10,28,1)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(0, 0, bodyR, bodyR * 0.82, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(8,10,28,0.85)';
  ctx.lineWidth = Math.max(1.5, r * 0.05);
  ctx.stroke();

  // Highlight sheen.
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.ellipse(-bodyR * 0.3, -bodyR * 0.38, bodyR * 0.32, bodyR * 0.16, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  // Camera eye.
  ctx.fillStyle = 'rgba(8,10,28,0.95)';
  ctx.beginPath();
  ctx.arc(0, bodyR * 0.18, bodyR * 0.26, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(-bodyR * 0.05, bodyR * 0.14, bodyR * 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.arc(-bodyR * 0.09, bodyR * 0.1, bodyR * 0.05, 0, Math.PI * 2);
  ctx.fill();

  // Blinking indicator light.
  ctx.globalAlpha = blink;
  ctx.fillStyle = 'rgb(255,80,80)';
  ctx.shadowColor = 'rgba(255,80,80,0.9)';
  ctx.shadowBlur = 8 * blink;
  ctx.beginPath();
  ctx.arc(bodyR * 0.32, -bodyR * 0.42, Math.max(1.5, r * 0.07), 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;

  // Landing skids.
  ctx.strokeStyle = 'rgba(20,26,60,0.9)';
  ctx.lineWidth = Math.max(2, r * 0.08);
  ctx.lineCap = 'round';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(s * bodyR * 0.55, bodyR * 0.6);
    ctx.lineTo(s * bodyR * 0.7, bodyR * 1.15);
    ctx.moveTo(s * bodyR * 0.4, bodyR * 1.18);
    ctx.lineTo(s * bodyR * 0.95, bodyR * 1.18);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';

  // Hot streak extra glow.
  if (hot) {
    const glow = ctx.createRadialGradient(0, 0, bodyR * 0.3, 0, 0, r * 1.3);
    glow.addColorStop(0, 'rgba(255,160,60,0.45)');
    glow.addColorStop(0.5, 'rgba(255,90,40,0.22)');
    glow.addColorStop(1, 'rgba(255,60,20,0)');
    ctx.globalAlpha = 0.6 + 0.4 * blink;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(255,180,90,0.6)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.12, spin * 0.5, spin * 0.5 + Math.PI * 1.6);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

function v2DrawSpeeder(t, r, color, now, hot, lifeLeft) {
  ctx.save();
  ctx.translate(t.x, t.y);
  const ang = Math.atan2(t.vy, t.vx);
  const speed = Math.hypot(t.vx, t.vy) || 1;
  ctx.rotate(ang);
  const s = r / 12;
  const flick = REDUCED_MOTION.matches ? 0.7 : 0.6 + 0.4 * Math.sin(now * 0.03 + t.spawnedAtMs * 0.01);
  // motion trail
  const trailLen = Math.min(46, 14 + speed * 0.16) * (r / 22); // trimmed: deepseek original read as a light-saber
  const tg = ctx.createLinearGradient(-trailLen, 0, -r * 0.4, 0);
  tg.addColorStop(0, 'rgba(255,255,255,0)');
  tg.addColorStop(0.5, color.replace(')', ',0.25)').replace('rgb', 'rgba'));
  tg.addColorStop(1, color.replace(')', ',0.55)').replace('rgb', 'rgba'));
  ctx.fillStyle = tg;
  ctx.beginPath();
  ctx.moveTo(-trailLen, -r * 0.18);
  ctx.lineTo(-r * 0.4, -r * 0.42);
  ctx.lineTo(-r * 0.4, r * 0.42);
  ctx.lineTo(-trailLen, r * 0.18);
  ctx.closePath();
  ctx.fill();
  // engine flame
  const fg = ctx.createLinearGradient(-r * 1.35, 0, -r * 0.45, 0);
  fg.addColorStop(0, 'rgba(255,240,140,0)');
  fg.addColorStop(0.55, `rgba(255,200,80,${0.5 * flick})`);
  fg.addColorStop(1, `rgba(255,255,220,${0.95 * flick})`);
  ctx.fillStyle = fg;
  ctx.beginPath();
  ctx.moveTo(-r * 0.45, -r * 0.22);
  ctx.lineTo(-r * (1.35 + 0.25 * flick), 0);
  ctx.lineTo(-r * 0.45, r * 0.22);
  ctx.closePath();
  ctx.fill();
  // wing fins
  ctx.fillStyle = 'rgba(20,28,40,0.9)';
  ctx.beginPath();
  ctx.moveTo(-r * 0.15, -r * 0.5);
  ctx.lineTo(r * 0.35, -r * 0.95);
  ctx.lineTo(r * 0.55, -r * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-r * 0.15, r * 0.5);
  ctx.lineTo(r * 0.35, r * 0.95);
  ctx.lineTo(r * 0.55, r * 0.35);
  ctx.closePath();
  ctx.fill();
  // body dart
  const bg = ctx.createLinearGradient(0, -r * 0.4, 0, r * 0.4);
  bg.addColorStop(0, hot ? '#ffffff' : color);
  bg.addColorStop(1, 'rgba(12,18,28,0.95)');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.moveTo(r * 1.15, 0);
  ctx.quadraticCurveTo(r * 0.5, -r * 0.48, -r * 0.4, -r * 0.3);
  ctx.lineTo(-r * 0.4, r * 0.3);
  ctx.quadraticCurveTo(r * 0.5, r * 0.48, r * 1.15, 0);
  ctx.closePath();
  ctx.fill();
  // canopy
  const cg = ctx.createRadialGradient(r * 0.35, -r * 0.12, 0, r * 0.35, -r * 0.12, r * 0.42);
  cg.addColorStop(0, 'rgba(220,255,255,0.95)');
  cg.addColorStop(1, 'rgba(80,160,220,0.05)');
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.ellipse(r * 0.32, -r * 0.1, r * 0.35, r * 0.16, -0.15, 0, Math.PI * 2);
  ctx.fill();
  // rim highlight
  ctx.strokeStyle = hot ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.35)';
  ctx.lineWidth = Math.max(1, r * 0.08);
  ctx.beginPath();
  ctx.moveTo(r * 1.05, -r * 0.06);
  ctx.quadraticCurveTo(r * 0.45, -r * 0.44, -r * 0.32, -r * 0.28);
  ctx.stroke();
  ctx.restore();
}

function v2DrawBeacon(t, r, color, now, hot, lifeLeft) {
  ctx.save();
  ctx.translate(t.x, t.y);
  const pulse = REDUCED_MOTION.matches ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.008 + t.spawnedAtMs * 0.001);
  // vertical beam
  const beamH = r * (3.5 + pulse * 1.2);
  const bm = ctx.createLinearGradient(0, -beamH, 0, beamH * 0.6);
  bm.addColorStop(0, 'rgba(255,255,255,0)');
  bm.addColorStop(0.35, color.replace(')', ',0.35)').replace('rgb', 'rgba'));
  bm.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = bm;
  ctx.beginPath();
  ctx.moveTo(-r * 0.14, -beamH);
  ctx.lineTo(r * 0.14, -beamH);
  ctx.lineTo(r * 0.4, beamH * 0.6);
  ctx.lineTo(-r * 0.4, beamH * 0.6);
  ctx.closePath();
  ctx.fill();
  // pulse rings
  for (let i = 0; i < 2; i++) {
    const ph = ((now * 0.0015 + i * 0.5 + t.spawnedAtMs * 0.0007) % 1);
    const rad = r * (0.5 + ph * 2.2);
    ctx.strokeStyle = color.replace(')', `,${0.55 * (1 - ph)})`).replace('rgb', 'rgba');
    ctx.lineWidth = Math.max(1.5, r * 0.1 * (1 - ph));
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.stroke();
  }
  // gem body — faceted diamond
  const topY = -r * 1.15, midY = -r * 0.25, botY = r * 1.1;
  const w = r * 0.85;
  const g1 = ctx.createLinearGradient(0, topY, 0, botY);
  g1.addColorStop(0, hot ? '#ffffff' : color);
  g1.addColorStop(0.55, color.replace(')', ',0.9)').replace('rgb', 'rgba'));
  g1.addColorStop(1, 'rgba(20,30,50,0.95)');
  ctx.fillStyle = g1;
  ctx.beginPath();
  ctx.moveTo(0, topY);
  ctx.lineTo(w, midY);
  ctx.lineTo(0, botY);
  ctx.lineTo(-w, midY);
  ctx.closePath();
  ctx.fill();
  // inner facets
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.beginPath();
  ctx.moveTo(0, topY);
  ctx.lineTo(w * 0.55, midY);
  ctx.lineTo(0, midY - r * 0.05);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath();
  ctx.moveTo(0, botY);
  ctx.lineTo(w * 0.55, midY);
  ctx.lineTo(0, midY + r * 0.3);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.15)';
  ctx.beginPath();
  ctx.moveTo(0, topY);
  ctx.lineTo(-w * 0.55, midY);
  ctx.lineTo(0, midY - r * 0.05);
  ctx.closePath();
  ctx.fill();
  // edge rim
  ctx.strokeStyle = hot ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.5)';
  ctx.lineWidth = Math.max(1, r * 0.07);
  ctx.beginPath();
  ctx.moveTo(0, topY); ctx.lineTo(w, midY);
  ctx.lineTo(0, botY); ctx.lineTo(-w, midY);
  ctx.closePath();
  ctx.stroke();
  // centerline
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath();
  ctx.moveTo(0, topY); ctx.lineTo(0, botY);
  ctx.stroke();
  // sparkle glint
  const glint = REDUCED_MOTION.matches ? 0.8 : 0.5 + 0.5 * Math.sin(now * 0.02 + t.spawnedAtMs);
  const gi = r * (0.28 + glint * 0.2);
  ctx.fillStyle = `rgba(255,255,255,${0.55 + glint * 0.4})`;
  ctx.beginPath();
  ctx.moveTo(w * 0.25, midY - gi * 1.5);
  ctx.lineTo(w * 0.25 + gi * 0.4, midY - gi * 0.2);
  ctx.lineTo(w * 0.25 + gi * 1.4, midY);
  ctx.lineTo(w * 0.25 + gi * 0.4, midY + gi * 0.2);
  ctx.lineTo(w * 0.25, midY + gi * 1.5);
  ctx.lineTo(w * 0.25 - gi * 0.4, midY + gi * 0.2);
  ctx.lineTo(w * 0.25 - gi * 1.4, midY);
  ctx.lineTo(w * 0.25 - gi * 0.4, midY - gi * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function v2DrawDecoy(t, r, color, now, hot, lifeLeft) {
  ctx.save();
  ctx.translate(t.x, t.y);
  const thick = Math.max(2, r * 0.28);
  const drawX = (ox, oy, col, alpha) => {
    ctx.save();
    ctx.translate(ox, oy);
    ctx.strokeStyle = col;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = thick;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-r, -r); ctx.lineTo(r, r);
    ctx.moveTo(r, -r); ctx.lineTo(-r, r);
    ctx.stroke();
    ctx.restore();
  };
  if (REDUCED_MOTION.matches) {
    drawX(0, 0, color, 1);
    drawX(0, 0, 'rgba(255,255,255,0.35)', 0.5);
    ctx.restore();
    return;
  }
  const step = Math.floor(now / 45);
  const jitterX = (Math.sin(step * 1.7 + t.spawnedAtMs * 0.013) * r * 0.12);
  const jitterY = (Math.cos(step * 2.3 + t.spawnedAtMs * 0.007) * r * 0.1);
  // RGB split copies
  const split = 2 + Math.abs(Math.sin(step * 0.9)) * r * 0.18;
  ctx.globalCompositeOperation = 'lighter';
  drawX(-split + jitterX, jitterY * 0.5, 'rgba(255,0,200,0.55)', 0.75);
  drawX(split + jitterX * 0.6, -jitterY * 0.5, 'rgba(0,240,255,0.55)', 0.75);
  ctx.globalCompositeOperation = 'source-over';
  drawX(jitterX * 0.3, jitterY * 0.3, color, 1);
  // white core flicker
  ctx.globalAlpha = 0.35 + 0.35 * Math.sin(step * 1.3);
  drawX(0, 0, 'rgba(255,255,255,0.8)', 1);
  ctx.globalAlpha = 1;
  // jitter slices
  for (let i = 0; i < 4; i++) {
    const sy = -r + (i + 0.5) * (r * 2 / 4);
    const sh = r * 0.22;
    const off = Math.sin(step * (0.7 + i * 0.4) + i * 1.9) * r * 0.4;
    ctx.save();
    ctx.beginPath();
    ctx.rect(-r * 1.3, sy - sh * 0.5, r * 2.6, sh);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    drawX(off, 0, i % 2 ? 'rgba(0,240,255,0.75)' : 'rgba(255,0,200,0.75)', 0.85);
    ctx.restore();
  }
  // scanline flicker bands
  ctx.globalCompositeOperation = 'lighter';
  const scanY = ((now * 0.15) % (r * 2.6)) - r * 1.3;
  const sg = ctx.createLinearGradient(0, scanY - r * 0.35, 0, scanY + r * 0.35);
  sg.addColorStop(0, 'rgba(0,255,255,0)');
  sg.addColorStop(0.5, 'rgba(120,255,255,0.22)');
  sg.addColorStop(1, 'rgba(0,255,255,0)');
  ctx.fillStyle = sg;
  ctx.fillRect(-r * 1.25, scanY - r * 0.35, r * 2.5, r * 0.7);
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}

function drawTargetShape(t, r, color, now, hot, lifeLeft) {
  r = Math.max(r, 0.1); // spawn scale-in can overshoot below 0; gradients reject negative radii
  ctx.save();
  // soft radial glow under target
  const glowR = r * 2.2;
  const gg = ctx.createRadialGradient(t.x, t.y, 0, t.x, t.y, glowR);
  const baseCol = color.startsWith('rgb') ? color : 'rgb(120,200,255)';
  gg.addColorStop(0, baseCol.replace(')', ',0.32)').replace('rgb', 'rgba'));
  gg.addColorStop(0.55, baseCol.replace(')', ',0.10)').replace('rgb', 'rgba'));
  gg.addColorStop(1, baseCol.replace(')', ',0)').replace('rgb', 'rgba'));
  ctx.fillStyle = gg;
  ctx.beginPath();
  ctx.arc(t.x, t.y, glowR, 0, Math.PI * 2);
  ctx.fill();
  // golden variant extra
  if (t.golden) {
    const goldRingR = r * (1.7 + 0.25 * Math.sin(now * 0.01));
    const halo = ctx.createRadialGradient(t.x, t.y, r * 0.6, t.x, t.y, goldRingR * 1.5);
    halo.addColorStop(0, 'rgba(255,215,90,0.0)');
    halo.addColorStop(0.5, 'rgba(255,215,90,0.30)');
    halo.addColorStop(1, 'rgba(255,215,90,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(t.x, t.y, goldRingR * 1.5, 0, Math.PI * 2);
    ctx.fill();
    // rotating sparkle ring
    const ringRot = REDUCED_MOTION.matches ? 0.4 : (now * 0.002) % (Math.PI * 2);
    const sparkCount = 6;
    ctx.fillStyle = '#ffe98a';
    ctx.shadowColor = GOLD || '#ffd24a';
    ctx.shadowBlur = 12;
    for (let i = 0; i < sparkCount; i++) {
      const a = ringRot + (i / sparkCount) * Math.PI * 2;
      const sx = t.x + Math.cos(a) * goldRingR;
      const sy = t.y + Math.sin(a) * goldRingR;
      const sz = r * (0.14 + 0.06 * Math.sin(now * 0.02 + i));
      ctx.beginPath();
      ctx.moveTo(sx, sy - sz);
      ctx.lineTo(sx + sz * 0.35, sy);
      ctx.lineTo(sx, sy + sz);
      ctx.lineTo(sx - sz * 0.35, sy);
      ctx.closePath();
      ctx.fill();
    }
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  // dispatch
  if (t.type === 'drone' && typeof v2DrawDrone === 'function') {
    v2DrawDrone(t, r, color, now, hot, lifeLeft);
  } else if (t.type === 'speeder') {
    v2DrawSpeeder(t, r, color, now, hot, lifeLeft);
  } else if (t.type === 'beacon') {
    v2DrawBeacon(t, r, color, now, hot, lifeLeft);
  } else if (t.type === 'decoy') {
    v2DrawDecoy(t, r, color, now, hot, lifeLeft);
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
}

function draw(now) {
  const palette = settings.colorblind ? PALETTES.colorblind : PALETTES.normal;
  ctx.save();
  if (!REDUCED_MOTION.matches && now < shakeUntilMs) {
    const k = (shakeUntilMs - now) / 220;
    ctx.translate((Math.random() - 0.5) * 2 * shakeAmp * k, (Math.random() - 0.5) * 2 * shakeAmp * k);
  }
  drawScenery(now);

  const elapsed = state === 'playing' || state === 'paused' ? elapsedMs(now) : 0;
  const directive = state === 'playing' || state === 'paused' ? activeDirective(elapsed) : null;
  const hot = stats.streak >= 8;

  for (const t of targets) {
    const lifeLeft = Math.max(0, (t.expiresAtMs - elapsed) / (t.expiresAtMs - t.spawnedAtMs));
    const ageMs = elapsed - t.spawnedAtMs;
    const pop = REDUCED_MOTION.matches ? 1 : easeOutBack(Math.min(1, ageMs / 180));
    const isPriority = !!directive && directive.priorityType === t.type;
    const color = palette[t.type];
    const r = t.radius * pop;

    // Priority: pulsing gold ring outside the lifetime arc.
    if (isPriority) {
      const pulse = REDUCED_MOTION.matches ? 0 : Math.sin(now / 150) * 3;
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 3;
      ctx.shadowColor = GOLD;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.radius + 13 + pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = 0.45 + 0.55 * lifeLeft;
    drawTargetShape(t, r, t.golden ? GOLD : color, now, hot, lifeLeft);
    ctx.restore();

    // Lifetime arc draining clockwise from the top.
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(t.x, t.y, t.radius + 6, -Math.PI / 2, -Math.PI / 2 + lifeLeft * Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Hit particles.
  for (const p of particles) {
    const fade = 1 - (now - p.bornMs) / p.lifeMs;
    ctx.save();
    ctx.globalAlpha = Math.max(0, fade);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Hit shockwave rings.
  for (const w of shockwaves) {
    const p = (now - w.bornMs) / w.lifeMs;
    ctx.save();
    ctx.globalAlpha = (1 - p) * 0.8;
    ctx.strokeStyle = w.color;
    ctx.lineWidth = 3 * (1 - p) + 1;
    ctx.beginPath();
    ctx.arc(w.x, w.y, 8 + p * w.maxR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Fever vignette at high streak.
  if (stats.streak >= 10 && state === 'playing' && !REDUCED_MOTION.matches) {
    const pulse = 0.10 + 0.05 * Math.sin(now / 180);
    const vg = ctx.createRadialGradient(FIELD.width/2, FIELD.height/2, FIELD.height*0.42, FIELD.width/2, FIELD.height/2, FIELD.height*0.95);
    vg.addColorStop(0, 'rgba(255,170,40,0)');
    vg.addColorStop(1, `rgba(255,140,30,${pulse})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, FIELD.width, FIELD.height);
  }

  // Rising, fading score floaters.
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const f of floaters) {
    const progress = Math.min(1, (now - f.bornMs) / (f.untilMs - f.bornMs));
    ctx.save();
    ctx.globalAlpha = 1 - progress;
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y - 34 - progress * 42);
    ctx.restore();
  }

  // Keyboard reticle.
  if (reticle.visible && (state === 'playing' || state === 'paused')) {
    ctx.save();
    ctx.strokeStyle = hot ? GOLD : '#eef1ff';
    ctx.lineWidth = 2.5;
    ctx.shadowColor = ctx.strokeStyle;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(reticle.x, reticle.y, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(reticle.x + dx * 10, reticle.y + dy * 10);
      ctx.lineTo(reticle.x + dx * 25, reticle.y + dy * 25);
    }
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.arc(reticle.x, reticle.y, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore(); // shake transform
}

function frame(now) {
  const dtMs = Math.min(50, now - lastFrame || 16); // clamp lag spikes
  lastFrame = now;
  if (state === 'playing') update(now, dtMs);
  draw(now);
  requestAnimationFrame(frame);
}

function fitCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = FIELD.width * dpr;
  canvas.height = FIELD.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// Single tap path shared by pointer and keyboard (Space/Enter at reticle).
function tapAt(x, y, slopPx = 0) {
  if (state !== 'playing') return;
  const palette = settings.colorblind ? PALETTES.colorblind : PALETTES.normal;
  const now = performance.now();
  const elapsed = elapsedMs(now);
  if (elapsed >= GAME_DURATION_MS) { syncHud(GAME_DURATION_MS); endRun(); return; }
  const target = hitTest(targets, x, y, slopPx);
  if (!target) {
    applyMiss(stats);
    addFloater(x, y, 'MISS', '#9aa6d8', now);
    burst(x, y, '#9aa6d8', 6, now);
    sfx.miss();
    syncHud(elapsed);
    return;
  }
  targets = targets.filter((t) => t.id !== target.id);
  if (target.type === 'decoy') {
    const { points } = applyDecoyHit(stats, target);
    addFloater(target.x, target.y, `${points}`, '#ff5470', now);
    burst(target.x, target.y, palette.decoy, 18, now);
    shockwaves.push({ x: target.x, y: target.y, color: '#ff5470', bornMs: now, lifeMs: 380, maxR: 70 });
    if (!REDUCED_MOTION.matches) { shakeAmp = 7; shakeUntilMs = now + 220; }
    sfx.decoy();
  } else {
    const res = applyHit(stats, target, elapsed);
    const { points, matchedPriority } = res;
    const hitColor = res.golden || matchedPriority ? GOLD : palette[target.type];
    addFloater(target.x, target.y, `+${points}`, res.golden || matchedPriority ? GOLD : '#eef1ff', now);
    if (res.perfect) addFloater(target.x, target.y - 26, 'PERFECT!', '#7dff8a', now);
    if (res.golden) addFloater(target.x, target.y + 30, 'GOLDEN', GOLD, now);
    if (res.directiveCompleted) {
      addFloater(FIELD.width / 2, 90, `DIRECTIVE +${DIRECTIVE_BONUS}`, GOLD, now);
      sfx.directive();
    }
    burst(target.x, target.y, hitColor, matchedPriority || res.golden ? 30 : 18, now);
    shockwaves.push({ x: target.x, y: target.y, color: hitColor, bornMs: now, lifeMs: 420, maxR: res.golden ? 95 : 62 });
    if (stats.streak > 0 && stats.streak % 10 === 0 && !REDUCED_MOTION.matches) {
      shakeAmp = 4; shakeUntilMs = now + 180;
      addFloater(FIELD.width / 2, 130, `FEVER x${comboForStreak(stats.streak).mult}`, GOLD, now);
    }
    if (matchedPriority) sfx.priority(); else sfx.hit(stats.streak);
  }
  syncHud(elapsed);
}

canvas.addEventListener('pointerdown', (ev) => {
  if (state !== 'playing') return;
  reticle.visible = false; // pointer takes over from the keyboard reticle
  const rect = canvas.getBoundingClientRect();
  const x = (ev.clientX - rect.left) / rect.width * FIELD.width;
  const y = (ev.clientY - rect.top) / rect.height * FIELD.height;
  tapAt(x, y);
});

el('btn-start').addEventListener('click', requestStart);
el('btn-howto').addEventListener('click', showTutorial);
el('btn-tutorial-start').addEventListener('click', () => {
  try { localStorage.setItem(LS_TUTORIAL, '1'); } catch { /* private mode: show again next time */ }
  startRun();
});
el('btn-restart').addEventListener('click', startRun);
el('btn-pause').addEventListener('click', () => (state === 'playing' ? pauseRun() : resumeRun()));
el('btn-resume').addEventListener('click', resumeRun);
el('btn-quit').addEventListener('click', quitToMenu);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'p' || ev.key === 'P' || ev.key === 'Escape') {
    if (state === 'playing') pauseRun();
    else if (state === 'paused') resumeRun();
    return;
  }
  if (ARROW_KEYS.has(ev.key)) {
    if (state !== 'playing') return;
    ev.preventDefault();
    reticle.visible = true;
    heldKeys.add(ev.key);
    return;
  }
  if (ev.key === ' ' || ev.key === 'Enter') {
    if (state === 'playing') {
      ev.preventDefault();
      if (ev.repeat) return;
      reticle.visible = true;
      tapAt(reticle.x, reticle.y);
    } else if (ev.key === ' ' && (state === 'menu' || state === 'results')
        && el('overlay-tutorial').classList.contains('hidden')) {
      ev.preventDefault();
      requestStart();
    }
  }
});
document.addEventListener('keyup', (ev) => { heldKeys.delete(ev.key); });
window.addEventListener('blur', () => heldKeys.clear());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseRun();
});

const btnColorblind = el('btn-colorblind');
const btnMute = el('btn-mute');
function syncToggles() {
  btnColorblind.setAttribute('aria-pressed', String(settings.colorblind));
  btnMute.setAttribute('aria-pressed', String(settings.muted));
  btnMute.textContent = settings.muted ? '🔇' : '🔊';
}
btnColorblind.addEventListener('click', () => {
  settings.colorblind = !settings.colorblind;
  saveSettings(); syncToggles();
});
btnMute.addEventListener('click', () => {
  settings.muted = !settings.muted;
  saveSettings(); syncToggles();
});

el('save-score').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = (el('player-name').value.trim() || 'PLAYER').toUpperCase();
  const r = computeResults(stats);
  const board = insertScore(loadBoard(), {
    name, score: r.score, grade: r.grade, date: new Date().toISOString().slice(0, 10),
  });
  saveBoard(board);
  renderBoard(el('results-board'), board);
  el('save-score').style.display = 'none';
});

// --- Results sharing: clipboard text + downloadable 1200×630 skill card. ---
el('btn-share-copy').addEventListener('click', async () => {
  const text = shareText(computeResults(stats));
  const status = el('share-status');
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = 'Result copied to clipboard.';
  } catch {
    // Clipboard API unavailable (permissions / insecure context): legacy path.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    status.textContent = ok ? 'Result copied to clipboard.' : `Copy failed — your result: ${text}`;
  }
});

function renderSkillCard(r) {
  const card = document.createElement('canvas');
  card.width = 1200;
  card.height = 630;
  const c = card.getContext('2d');
  const grad = c.createLinearGradient(0, 0, 0, 630);
  grad.addColorStop(0, '#070d33');
  grad.addColorStop(0.6, '#14215e');
  grad.addColorStop(1, '#0b1026');
  c.fillStyle = grad;
  c.fillRect(0, 0, 1200, 630);

  const cardRng = createRng(0xc0ffee);
  c.fillStyle = '#dfe8ff';
  for (let i = 0; i < 90; i++) {
    c.globalAlpha = 0.35 + cardRng() * 0.55;
    c.beginPath();
    c.arc(cardRng() * 1200, cardRng() * 400, 0.8 + cardRng() * 1.6, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
  c.fillStyle = '#f2f4e8';
  c.beginPath(); c.arc(1085, 92, 42, 0, Math.PI * 2); c.fill();

  // Skyline silhouette with lit windows along the bottom.
  let bx = -10;
  while (bx < 1210) {
    const w = 70 + cardRng() * 80;
    const h = 70 + cardRng() * 130;
    c.fillStyle = 'rgba(6,10,34,0.95)';
    c.fillRect(bx, 630 - h, w, h);
    c.fillStyle = 'rgba(255,214,120,0.9)';
    for (let wy = 630 - h + 14; wy < 612; wy += 20) {
      for (let wx = bx + 10; wx < bx + w - 12; wx += 17) {
        if (cardRng() < 0.42) c.fillRect(wx, wy, 6, 8);
      }
    }
    bx += w + 6;
  }

  c.textAlign = 'center';
  c.fillStyle = '#37e0ff';
  c.font = '800 64px system-ui, sans-serif';
  c.fillText('SKYLINE PRIORITY', 600, 118);
  c.fillStyle = '#9aa6d8';
  c.font = '500 28px system-ui, sans-serif';
  c.fillText('75 seconds · guard the sky lane', 600, 162);

  c.fillStyle = GOLD;
  c.font = '800 190px system-ui, sans-serif';
  c.fillText(r.grade, 330, 400);
  c.fillStyle = '#9aa6d8';
  c.font = '700 24px system-ui, sans-serif';
  c.fillText('GRADE', 330, 448);

  const rows = [
    [`${r.score}`, 'SCORE'],
    [`${r.avgReactionMs}ms`, 'AVG REACTION'],
    [`${r.accuracyPct}%`, 'ACCURACY'],
    [`${r.priorityPct}%`, 'PRIORITY CALLS'],
    [`×${r.bestStreak}`, 'BEST STREAK'],
  ];
  c.textAlign = 'left';
  rows.forEach(([value, label], i) => {
    const y = 238 + i * 62;
    c.fillStyle = '#eef1ff';
    c.font = '800 42px system-ui, sans-serif';
    c.fillText(value, 560, y);
    c.fillStyle = '#9aa6d8';
    c.font = '700 20px system-ui, sans-serif';
    c.fillText(label, 790, y - 4);
  });
  return card;
}

el('btn-share-card').addEventListener('click', () => {
  const status = el('share-status');
  const card = renderSkillCard(computeResults(stats));
  card.toBlob((blob) => {
    if (!blob) { status.textContent = 'Skill card export failed.'; return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'skyline-priority-card.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status.textContent = 'Skill card downloaded (1200×630 PNG).';
  }, 'image/png');
});

window.addEventListener('resize', fitCanvas);
fitCanvas();
syncToggles();
syncHud(0);
renderBoard(el('menu-board'), loadBoard());
requestAnimationFrame(frame);

// E2E / debugging handle. Getters because state/stats/targets are reassigned.
Object.defineProperty(window, '__skyline', {
  value: {
    get state() { return state; },
    get stats() { return stats; },
    get targets() { return targets; },
    get reticle() { return reticle; },
    tapAt,
    startRun,
  },
});
