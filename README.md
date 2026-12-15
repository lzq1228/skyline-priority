# Skyline Priority

A 75-second browser reaction/priority game built for the
Cloud9 × JetBrains "Sky's The Limit" hackathon, Category 3 (Event Mini Game).
Original name, art, and code — no Riot or Cloud9 assets.

Guard the sky lane: tap drones, speeders, and beacons; never tap the decoys.
From 0:10 a coach directive rotates every 13 seconds and changes which target
type is the priority — priority hits score double, so raw aim is not enough.
The run ends with a skill card (grade, score, average reaction time,
accuracy, priority-call %, best streak) and a local leaderboard.

## Run it

Static site, no build step. ES modules require HTTP (not `file://`):

```sh
npm run serve          # python3 -m http.server 8000
# open http://localhost:8000
```

## Test it

```sh
npm test               # node --test tests/logic.test.mjs
```

All game rules live in `js/logic.js` (pure, DOM-free) and are covered by
headless unit tests: directive rotation, difficulty ramp, spawn weights,
hit testing, scoring multipliers, streak/decoy/expiry rules, results math,
and leaderboard insertion. `js/game.js` is presentation only.

## Play it

**https://lzq1228.github.io/skyline-priority/** — no install, no account.

## Status: submission build (2026-12-15)

- [x] 75s timer, target spawning (drone/speeder/beacon/decoy), drift + bounce
- [x] Rotating coach directives (13s windows from 0:10) with priority scoring
- [x] Scoring, streaks, reaction/accuracy/priority stats, results skill card
- [x] Local leaderboard (localStorage), pause/resume/quit, share copy + PNG card
- [x] Colorblind palette toggle (types also differ by shape), mute toggle
- [x] Mouse + touch (hit-slop) + full keyboard reticle control, responsive
- [x] Night-sky art/animation, synth sound effects, tutorial overlay
- [x] Difficulty/grades calibrated by bot simulation; 18 unit tests
- [x] Deployed on GitHub Pages; headless full-game E2E verified

## JetBrains tooling plan

- **Junie CLI** is the primary JetBrains tool: installed 2026-12-11
  (Junie 26.12.1 / build 4289.3, official installer), authorised on the
  free **Junie Lite** tier (no card) and verified with a bounded task the
  same day. `.junie/guidelines.md` holds the project rules Junie works
  under. See [`AI_SHOWCASE.md`](AI_SHOWCASE.md) for the full, honest
  tooling/AI workflow record.
- **`.idea/`** carries the WebStorm/IntelliJ project structure and inspection
  profile for CLI inspection runs during the January finish phase.
- No paid licenses, trials, or cards are required for this workflow.

## License

MIT — see `LICENSE`.
