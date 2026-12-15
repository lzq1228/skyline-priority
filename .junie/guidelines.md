# Skyline Priority — Junie project guidelines

## Project
75-second browser reaction/priority game for the Cloud9 × JetBrains hackathon
(Category 3, Event Mini Game). Original name, art, and code; no Riot or
Cloud9 assets. Static site, no build step, no runtime dependencies.

## Architecture rules
- `js/logic.js` is pure game logic: no DOM, no timers, no localStorage.
  Every rule change must land with a test in `tests/logic.test.mjs`.
- `js/game.js` is presentation only: canvas, input, HUD, screens. It forwards
  events to logic functions; it never re-implements scoring or spawn rules.
- Run tests with `npm test` (Node's built-in runner) before and after changes.

## Gameplay invariants
- One run is exactly 75 seconds; single input (mouse/touch tap).
- Decoys are never correct to click. Coach directives rotate from t=10s
  every 12s and double priority-type points (chain directive adds streak bonus).
- Results skill card always shows grade, score, avg reaction, accuracy,
  priority-call %, and best streak.
- Colorblind mode must keep target types separable by shape, not color alone.

## Style
- ES modules, no frameworks, no external requests at runtime (offline-safe).
- Keep functions small; prefer pure helpers in logic.js over stateful code.
