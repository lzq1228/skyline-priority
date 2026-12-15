# AI Workflow Showcase — Skyline Priority

How this game was built with AI tooling, honestly labelled: what each tool
did, what the entrant decided, and what is still pending. Nothing here is
claimed before it happened.

## JetBrains tooling

- **Junie CLI** (JetBrains' command-line coding agent) is the primary
  JetBrains tool for this project: official installer, version 26.12.1
  (build 4289.3), running on the free **Junie Lite** tier via a JetBrains
  account — no card, no paid API key. Project rules for Junie live in
  [`.junie/guidelines.md`](.junie/guidelines.md): pure logic module,
  tests with every rule change, gameplay invariants, offline-safe runtime.
- **`.idea/`** carries the WebStorm/IntelliJ project structure and an
  inspection profile, so the repo opens as a first-class JetBrains project.
- Junie was authorised and verified end-to-end on 2026-12-11 (interactive
  JetBrains AI sign-in, free tier selected, a bounded non-interactive task
  completed against this codebase). On 2026-12-15 the stored authorisation
  was found expired/lost on the build machine; the entrant re-authorised
  the same day (free Lite tier, "Authenticated successfully"), and a
  non-interactive smoke task (`--max-steps 3`, "Reply AUTH OK") completed
  after fixing the build machine's TLS truststore for Junie build 4289.5.
- **Junie code-review task (2026-12-15, read-only, `--max-steps 25`)**:
  Junie reviewed `js/` and `tests/`, ran `npm test` (23/23 green), and
  reported three verified findings: (P2) `tapAt` in `js/game.js` does not
  check the 75s deadline, so a tap between deadline and the next frame
  update could still score; (P3) `saveSettings`/`saveBoard` localStorage
  writes are unguarded, so a storage exception could abort UI handlers;
  (P3) the spawn-spacing test assertion ends with always-true `|| i >= 0`
  and cannot detect overlapping spawns. All three were independently
  verified against the source. A follow-up Junie fix task was interrupted
  by a build-machine runtime restart that wiped Junie's stored
  authorisation before any edit landed.
- **Junie fix task (2026-12-15, `--max-steps 40`, after re-authorisation)**:
  Junie fixed all three findings itself: deadline guard in `tapAt`
  (elapsed ≥ 75 s ends the run before hit testing), `try/catch` around
  `saveSettings`/`saveBoard` localStorage writes, and the tautological
  spawn-spacing assertion replaced with pairwise clearance checks. It
  added `tests/game.test.mjs` (browser-mocked regression tests for the
  deadline guard and storage failures) and wired it into `npm test`.
  Diff reviewed by the integrating agent before commit: minimal, no
  unrelated refactor. Verified: 24/24 tests green, headless-Chromium
  full 75 s run reaching the results card with zero page errors (the
  run also surfaced one pre-existing DeepSeek-pass bug — a negative
  radial-gradient radius during spawn scale-in — fixed with a one-line
  radius clamp by the integrating agent, not Junie).

## AI-assisted development (disclosed)

An AI agent (Muse) wrote most of the code, tests, and documentation under
the entrant's direction; design decisions, scope cuts, and acceptance were
the entrant's. Concrete, checkable artefacts of that workflow in this repo:

- **Pure-logic architecture**: all rules in `js/logic.js` (DOM-free),
  presentation in `js/game.js`; 18 headless unit tests (`npm test`).
- **Bot-simulation calibration**: grade thresholds and difficulty were set
  from 200-run-per-level human-skill bot simulations, not vibes; the bot
  full-game E2E (headless Chromium) finishes a 75s run with zero page
  errors.
- **External model review**: on 2026-12-15 the game rules and logic
  structure were sent to `deepseek-v4.1-flash-1214` (via Alibaba Bailian,
  free-tier quota) for optimisation suggestions. Each was verified before
  adoption:
  - *Adopted*: directive windows 12s→13s so five full windows fill 75s
    exactly (no truncated finale); decoy-free 8s warm-up; overlap-aware
    spawn rejection; 8px touch hit-slop; frame-dt clamp 100→50ms;
    boundary tests.
  - *Rejected with reasons*: raising grade thresholds to bot percentiles
    (bot ≠ booth human; S stays reachable); directive-scoped combo system
    (complexity vs. booth clarity); pure-reducer refactor (risk vs. reward
    at this size).
- **Demo video narration** is AI-generated voiceover over real gameplay
  capture; the game itself contains no AI-generated assets — art is drawn
  in canvas code, sound is synthesised with WebAudio oscillators.

## What the entrant did

Chose the concept and category, set the free-only/no-card constraint,
approved scope and polish direction, playtested acceptance, and owns the
Devpost/YouTube submission steps.

## DeepSeek direct-code pass (2026-12-15, entrant-requested)

The entrant judged the first polished build "plain" and directed that
`deepseek-v4.1-flash-1214` (Alibaba Bailian, free-tier quota, auto-stop)
write code directly, not just suggestions. Five bounded calls (reasoning
disabled after the first batch burned its token budget on thinking):
visual rendering, gameplay logic, CSS, plus two continuations. Adopted
after verification:

- **Visuals (its code, ~700 lines)**: aurora ribbons, drifting clouds,
  shooting stars, nebula/vignette, rooftop antennas/spires/water towers
  with blinking beacons, street glow; object-like targets — quadcopter
  drone with spinning rotors, dart speeder with engine flame + trail,
  faceted crystal beacon with pulse rings, RGB-split glitch decoy,
  golden-variant halo.
- **Gameplay depth (its design + code)**: Fever combo tiers
  (streak 5/10/20 → ×1.25/×1.5/×2), PERFECT fast-reaction bonus
  (≤450 ms, +5), rare GOLDEN targets (6%, 1.4 s, double base),
  +25 first-priority-hit directive bonus; 5 new unit tests
  (`tests/depth.test.mjs`, 23 total green).
- **CSS (its full rewrite)**: glass HUD, gradient animated title,
  neon buttons, glowing legend, gradient-border skill card.

Fixes the integrating agent had to make to its code (honest record):
undefined `now` in `v2DrawRooftop` (killed the frame loop — caught by
headless E2E), five `REDUCED_MOTION` truthiness bugs (object vs
`.matches`), speeder trail trimmed (read as a light-saber), aurora
opacity halved, a redundant directive-bonus block it flagged itself was
dropped, grade thresholds recalibrated +~30% from 200-run bot sims
(score inflation +33%). Hit-feel layer (shockwaves, screen shake,
fever vignette, PERFECT/GOLDEN floaters) added by the integrating agent.
Verified: 23/23 tests, headless-Chromium full 75 s run, zero page errors.
