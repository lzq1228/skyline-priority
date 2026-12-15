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
  spawnTarget,
  stepTarget,
} from './logic.js';

const FIELD = { width: 960, height: 540 };
const LS_BOARD = 'skyline.leaderboard.v1';
const LS_SETTINGS = 'skyline.settings.v1';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const el = (id) => document.getElementById(id);
const hudTime = el('hud-time');
const hudScore = el('hud-score');
const hudStreak = el('hud-streak');
const hudDirective = el('hud-directive');

// Palettes: shape already differs per type; colorblind mode also swaps hues
// to a blue/orange/white set that stays separable under common deficiencies.
const PALETTES = {
  normal:     { drone: '#37e0ff', speeder: '#ffd23f', beacon: '#7dff8a', decoy: '#ff5470' },
  colorblind: { drone: '#56b4e9', speeder: '#e69f00', beacon: '#f0e442', decoy: '#ffffff' },
};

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
let floaters = []; // {x,y,text,color,untilMs}
let audioCtx = null;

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

function beep(freq, ms = 70) {
  if (settings.muted) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + ms / 1000);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + ms / 1000);
  } catch { /* audio is decorative; never break the loop */ }
}

function elapsedMs(now) {
  return now - startStamp - pauseTotalMs;
}

function startRun() {
  targets = [];
  floaters = [];
  stats = createStats();
  rng = createRng(Date.now() % 2 ** 31);
  nextId = 1;
  spawnAccMs = 0;
  pauseTotalMs = 0;
  lastDirectiveId = null;
  startStamp = performance.now();
  state = 'playing';
  el('overlay-menu').classList.add('hidden');
  el('overlay-results').classList.add('hidden');
  el('overlay-pause').classList.add('hidden');
}

function endRun() {
  state = 'results';
  const r = computeResults(stats);
  el('skill-card').innerHTML = `
    <div class="stat grade"><b>${r.grade}</b><span>GRADE</span></div>
    <div class="stat"><b>${r.score}</b><span>SCORE</span></div>
    <div class="stat"><b>${r.avgReactionMs}ms</b><span>AVG REACTION</span></div>
    <div class="stat"><b>${r.accuracyPct}%</b><span>ACCURACY</span></div>
    <div class="stat"><b>${r.priorityPct}%</b><span>PRIORITY CALLS</span></div>
    <div class="stat"><b>×${r.bestStreak}</b><span>BEST STREAK</span></div>`;
  el('save-score').style.display = '';
  renderBoard(el('results-board'), loadBoard());
  el('overlay-results').classList.remove('hidden');
}

function pauseRun() {
  if (state !== 'playing') return;
  state = 'paused';
  pausedAt = performance.now();
  el('overlay-pause').classList.remove('hidden');
}
function resumeRun() {
  if (state !== 'paused') return;
  pauseTotalMs += performance.now() - pausedAt;
  state = 'playing';
  el('overlay-pause').classList.add('hidden');
}
function quitToMenu() {
  state = 'menu';
  targets = [];
  el('overlay-pause').classList.add('hidden');
  el('overlay-results').classList.add('hidden');
  renderBoard(el('menu-board'), loadBoard());
  el('overlay-menu').classList.remove('hidden');
}

function update(now, dtMs) {
  const elapsed = elapsedMs(now);
  if (elapsed >= GAME_DURATION_MS) { endRun(); return; }

  spawnAccMs += dtMs;
  const interval = difficultyAt(elapsed).spawnIntervalMs;
  while (spawnAccMs >= interval) {
    spawnAccMs -= interval;
    targets.push(spawnTarget(rng, nextId++, elapsed, FIELD));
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

  const directive = activeDirective(elapsed);
  if (directive?.id !== lastDirectiveId) {
    lastDirectiveId = directive?.id ?? null;
    if (directive) beep(880, 90);
  }
  hudDirective.textContent = directive ? `COACH: ${directive.label}` : '';
  hudTime.textContent = Math.max(0, (GAME_DURATION_MS - elapsed) / 1000).toFixed(1);
  hudScore.textContent = String(stats.score);
  hudStreak.textContent = `×${stats.streak}`;
}

function addFloater(x, y, text, color, now) {
  floaters.push({ x, y, text, color, untilMs: now + 700 });
}

function draw(now) {
  const palette = settings.colorblind ? PALETTES.colorblind : PALETTES.normal;
  ctx.clearRect(0, 0, FIELD.width, FIELD.height);

  // Skyline silhouette (placeholder art)
  ctx.fillStyle = 'rgba(6,10,34,0.9)';
  const buildings = [70, 120, 90, 150, 80, 130, 100, 160, 85, 115, 140, 95];
  let bx = 0;
  for (let i = 0; bx < FIELD.width; i++) {
    const w = 90;
    const h = buildings[i % buildings.length];
    ctx.fillRect(bx, FIELD.height - h, w - 6, h);
    bx += w;
  }
  // Sky lane guide
  ctx.strokeStyle = 'rgba(55,224,255,0.18)';
  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  ctx.moveTo(0, FIELD.height * 0.45);
  ctx.lineTo(FIELD.width, FIELD.height * 0.45);
  ctx.stroke();
  ctx.setLineDash([]);

  const elapsed = state === 'playing' || state === 'paused' ? elapsedMs(now) : 0;
  for (const t of targets) {
    const lifeLeft = Math.max(0, (t.expiresAtMs - elapsed) / (t.expiresAtMs - t.spawnedAtMs));
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.65 * lifeLeft;
    ctx.fillStyle = palette[t.type];
    ctx.strokeStyle = palette[t.type];
    ctx.lineWidth = 3;
    const r = t.radius;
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
  }

  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const f of floaters) {
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y - 34);
  }
}

function frame(now) {
  const dtMs = Math.min(100, now - lastFrame || 16);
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

canvas.addEventListener('pointerdown', (ev) => {
  if (state !== 'playing') return;
  const rect = canvas.getBoundingClientRect();
  const x = (ev.clientX - rect.left) / rect.width * FIELD.width;
  const y = (ev.clientY - rect.top) / rect.height * FIELD.height;
  const now = performance.now();
  const elapsed = elapsedMs(now);
  const target = hitTest(targets, x, y);
  if (!target) {
    applyMiss(stats);
    addFloater(x, y, 'MISS', '#9aa6d8', now);
    beep(220, 60);
    return;
  }
  targets = targets.filter((t) => t.id !== target.id);
  if (target.type === 'decoy') {
    const { points } = applyDecoyHit(stats, target);
    addFloater(target.x, target.y, `${points}`, '#ff5470', now);
    beep(160, 120);
  } else {
    const { points, matchedPriority } = applyHit(stats, target, elapsed);
    addFloater(target.x, target.y, `+${points}`, matchedPriority ? '#ffd23f' : '#eef1ff', now);
    beep(matchedPriority ? 990 : 660, 60);
  }
});

el('btn-start').addEventListener('click', startRun);
el('btn-restart').addEventListener('click', startRun);
el('btn-pause').addEventListener('click', () => (state === 'playing' ? pauseRun() : resumeRun()));
el('btn-resume').addEventListener('click', resumeRun);
el('btn-quit').addEventListener('click', quitToMenu);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'p' || ev.key === 'P' || ev.key === 'Escape') {
    if (state === 'playing') pauseRun();
    else if (state === 'paused') resumeRun();
  }
  if (ev.key === ' ' && (state === 'menu' || state === 'results')) {
    ev.preventDefault();
    startRun();
  }
});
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

window.addEventListener('resize', fitCanvas);
fitCanvas();
syncToggles();
renderBoard(el('menu-board'), loadBoard());
requestAnimationFrame(frame);
