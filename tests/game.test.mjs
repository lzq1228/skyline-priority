import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME_DURATION_MS } from '../js/logic.js';

test('tapAt ends the run at its deadline and storage write failures do not throw', async () => {
  let now = 10_000;
  const elements = new Map();
  const makeElement = (id) => {
    const classes = new Set();
    const listeners = new Map();
    return {
      id,
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle(name, force = !classes.has(name)) {
          if (force) classes.add(name); else classes.delete(name);
          return force;
        },
      },
      style: {},
      value: '',
      addEventListener: (type, listener) => listeners.set(type, listener),
      dispatch(type, event = {}) { listeners.get(type)?.(event); },
      setAttribute() {},
      focus() {},
      getContext: () => ({ setTransform() {} }),
    };
  };
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    addEventListener() {},
    createElement: (id) => makeElement(id),
    body: { appendChild() {} },
  };
  const writes = [];
  globalThis.document = document;
  globalThis.window = {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
  };
  globalThis.localStorage = {
    getItem: () => null,
    setItem(key) { writes.push(key); throw new Error('storage unavailable'); },
  };
  globalThis.performance = { now: () => now };
  globalThis.requestAnimationFrame = () => {};

  await import('../js/game.js?browser-test');
  const game = window.__skyline;
  game.startRun();
  game.targets.push({ id: 1, type: 'drone', x: 100, y: 100, radius: 30, spawnedAtMs: 0 });
  now += GAME_DURATION_MS;
  game.tapAt(100, 100);
  const tapOutcome = { state: game.state, hits: game.stats.hits, score: game.stats.score };

  let settingsThrew = false;
  try { elements.get('btn-colorblind').dispatch('click'); } catch { settingsThrew = true; }
  assert.ok(writes.includes('skyline.settings.v1'));
  let boardThrew = false;
  try { elements.get('save-score').dispatch('submit', { preventDefault() {} }); } catch { boardThrew = true; }
  assert.ok(writes.includes('skyline.leaderboard.v1'));

  assert.deepEqual(tapOutcome, { state: 'results', hits: 0, score: 0 });
  assert.equal(settingsThrew, false);
  assert.equal(boardThrew, false);
});