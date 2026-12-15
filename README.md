# Skyline Priority

A 75-second browser reaction/priority game built for the
Cloud9 × JetBrains "Sky's The Limit" hackathon, Category 3 (Event Mini Game).
Original name, art, and code — no Riot or Cloud9 assets.

Guard the sky lane: tap drones, speeders, and beacons; never tap the decoys.
From 0:10 a coach directive rotates every 12 seconds and changes which target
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

## Status: skeleton (2026-12-11)

Playable end-to-end core loop with placeholder-grade visuals:

- [x] 75s timer, target spawning (drone/speeder/beacon/decoy), drift + bounce
- [x] Rotating coach directives with priority scoring
- [x] Scoring, streaks, reaction/accuracy/priority stats, results skill card
- [x] Local leaderboard (localStorage), clean reset, pause/resume/quit
- [x] Colorblind palette toggle (types also differ by shape), mute toggle
- [x] Mouse + touch input, responsive canvas
- [ ] Final art, animation, sound design (January)
- [ ] Tutorial polish, difficulty tuning, keyboard alternative (January)
- [ ] Deployment, demo video, Devpost materials (January)

## JetBrains tooling plan

- **Junie CLI** is the primary JetBrains tool: installed 2026-12-11
  (Junie 26.12.1 / build 4289.3, official installer, checksum verified).
  Authentication via a JetBrains account unlocks the free **Junie Lite**
  tier (no card required); account sign-in is the one pending step.
  `.junie/guidelines.md` holds the project rules Junie will work under;
  bounded Junie tasks (modules, tests, refactors) and their diffs will be
  recorded here and in `AI_SHOWCASE.md` as they happen — nothing is claimed
  before it is done.
- **`.idea/`** carries the WebStorm/IntelliJ project structure and inspection
  profile for CLI inspection runs during the January finish phase.
- No paid licenses, trials, or cards are required for this workflow.

## License

MIT — see `LICENSE`.
