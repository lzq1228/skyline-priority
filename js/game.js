// Skyline Priority — browser shell: canvas rendering, input, HUD, screens.
// All rules live in logic.js; this file only presents and forwards events.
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
function saveSettings() { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); }

function loadBoard() {
  try { return JSON.parse(localStorage.getItem(LS_BOARD) || '[]'); } catch { return []; }
}
function saveBoard(board) { localStorage.setItem(LS_BOARD, JSON.stringify(board)); }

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
    <div class="stat"><b>×${r.bestStreak}</b><span>BEST STREAK</span></div>`;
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
  hudStreak.textContent = `×${stats.streak}`;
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

// --- Scenery: precomputed once (seeded) so windows/stars don't flicker. ---
const sceneryRng = createRng(0x5eed);
const STARS = Array.from({ length: 110 }, () => ({
  x: sceneryRng() * FIELD.width,
  y: sceneryRng() * FIELD.height * 0.72,
  r: 0.7 + sceneryRng() * 1.5,
  phase: sceneryRng() * Math.PI * 2,
}));
function makeSkyline(baseH, varH, minW, maxW, litRatio) {
  const buildings = [];
  let x = -10;
  while (x < FIELD.width + 10) {
    const w = minW + sceneryRng() * (maxW - minW);
    const h = baseH + sceneryRng() * varH;
    const windows = [];
    for (let wy = FIELD.height - h + 12; wy < FIELD.height - 14; wy += 17) {
      for (let wx = x + 8; wx < x + w - 10; wx += 14) {
        if (sceneryRng() < litRatio) windows.push({ x: wx, y: wy });
      }
    }
    buildings.push({ x, w, h, windows });
    x += w + 4 + sceneryRng() * 10;
  }
  return buildings;
}
const SKYLINE_BACK = makeSkyline(120, 130, 60, 110, 0.32);
const SKYLINE_FRONT = makeSkyline(55, 95, 80, 140, 0.45);
let skyGradient = null;

function drawScenery(now) {
  if (!skyGradient) {
    skyGradient = ctx.createLinearGradient(0, 0, 0, FIELD.height);
    skyGradient.addColorStop(0, '#070d33');
    skyGradient.addColorStop(0.55, '#14215e');
    skyGradient.addColorStop(0.82, '#2a2a6e');
    skyGradient.addColorStop(1, '#0b1026');
  }
  ctx.fillStyle = skyGradient;
  ctx.fillRect(0, 0, FIELD.width, FIELD.height);

  // Twinkling stars (steady under reduced motion).
  ctx.fillStyle = '#dfe8ff';
  for (const s of STARS) {
    ctx.globalAlpha = REDUCED_MOTION.matches ? 0.75 : 0.45 + 0.4 * Math.sin(now / 650 + s.phase);
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Moon with halo and craters.
  const mx = FIELD.width - 105, my = 78, mr = 34;
  const halo = ctx.createRadialGradient(mx, my, mr * 0.6, mx, my, mr * 2.6);
  halo.addColorStop(0, 'rgba(240,244,255,0.28)');
  halo.addColorStop(1, 'rgba(240,244,255,0)');
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(mx, my, mr * 2.6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#f2f4e8';
  ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(180,186,200,0.55)';
  for (const [cx, cy, cr] of [[-11, -7, 7], [9, 4, 5.5], [-3, 13, 4.5], [14, -13, 4]]) {
    ctx.beginPath(); ctx.arc(mx + cx, my + cy, cr, 0, Math.PI * 2); ctx.fill();
  }

  // Sky lane guide.
  ctx.strokeStyle = 'rgba(55,224,255,0.16)';
  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  ctx.moveTo(0, FIELD.height * 0.45);
  ctx.lineTo(FIELD.width, FIELD.height * 0.45);
  ctx.stroke();
  ctx.setLineDash([]);

  // Two-layer skyline with lit windows.
  const layers = [
    { buildings: SKYLINE_BACK, body: 'rgba(22,30,74,0.85)', win: 'rgba(255,214,120,0.5)' },
    { buildings: SKYLINE_FRONT, body: 'rgba(6,10,34,0.95)', win: 'rgba(255,214,120,0.9)' },
  ];
  for (const layer of layers) {
    ctx.fillStyle = layer.body;
    for (const b of layer.buildings) ctx.fillRect(b.x, FIELD.height - b.h, b.w, b.h);
    ctx.fillStyle = layer.win;
    for (const b of layer.buildings) {
      for (const win of b.windows) ctx.fillRect(win.x, win.y, 5, 7);
    }
  }
}

function easeOutBack(t) {
  const c = 1.70158;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

function draw(now) {
  const palette = settings.colorblind ? PALETTES.colorblind : PALETTES.normal;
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
    ctx.globalAlpha = 0.35 + 0.65 * lifeLeft;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.shadowColor = color;
    ctx.shadowBlur = hot ? 26 : 16;
    ctx.beginPath();
    if (t.type === 'drone') {
      ctx.arc(t.x, t.y, r * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath(); ctx.arc(t.x, t.y, r, 0, Math.PI * 2); ctx.stroke();
    } else if (t.type === 'speeder') {
      const ang = Math.atan2(t.vy, t.vx);
      ctx.translate(t.x, t.y); ctx.rotate(ang);
      ctx.moveTo(r, 0); ctx.lineTo(-r * 0.8, r * 0.65); ctx.lineTo(-r * 0.8, -r * 0.65);
      ctx.closePath(); ctx.fill();
    } else if (t.type === 'beacon') {
      ctx.moveTo(t.x, t.y - r); ctx.lineTo(t.x + r * 0.72, t.y);
      ctx.lineTo(t.x, t.y + r); ctx.lineTo(t.x - r * 0.72, t.y);
      ctx.closePath(); ctx.fill();
    } else { // decoy: X mark
      const s = r * 0.75;
      ctx.lineWidth = 7;
      ctx.moveTo(t.x - s, t.y - s); ctx.lineTo(t.x + s, t.y + s);
      ctx.moveTo(t.x + s, t.y - s); ctx.lineTo(t.x - s, t.y + s);
      ctx.stroke();
    }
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
    burst(target.x, target.y, palette.decoy, 12, now);
    sfx.decoy();
  } else {
    const { points, matchedPriority } = applyHit(stats, target, elapsed);
    addFloater(target.x, target.y, `+${points}`, matchedPriority ? GOLD : '#eef1ff', now);
    burst(target.x, target.y, matchedPriority ? GOLD : palette[target.type], matchedPriority ? 22 : 15, now);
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
