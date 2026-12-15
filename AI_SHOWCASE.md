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
  was found expired/lost on the build machine; re-authorisation was started
  the same day and is **pending the entrant's JetBrains sign-in** before
  further Junie tasks run. Bounded Junie tasks queued for that session:
  code review pass over `js/logic.js`, inspection run, and a feature task —
  their diffs will be appended here with commit hashes when they land.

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
