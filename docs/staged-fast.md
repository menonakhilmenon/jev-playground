# The staged fast path

A prompt that a whole-clip staged module claims is staged by that module for the whole clip. The modules are swim,
flow, mlb, jugyoga, fencebowl, floorwall, hop, fishbow, swing, door, ball, greet, gym, table, chores, march, pray,
phone, handtool (with prep, stroll, walkstyle, outdoor and craft on its run), board / ride / mount and react. The
module overrides every beat.

Before this pass, the whole LLM pipeline ran first anyway: move-card detection, the script writer, the Decisions call,
escalation, script repair and self-correct. On the UI path that took about 9 s and cost $0.013 per request
(out/bench/tier3). Almost all of it decided beats that the module then threw away.

The fast path asks, before any API call, whether a module will claim the prompt. If one will, it skips those steps and
compiles the cheapest decision that the module stages the same way.

`HUMANOID_STAGED_FAST=0` restores the old path. So does the request field `stagedFast: false`.

## The claim

`stagedClaim(prompt, seed)` (`src/humanoid/staged-claim.ts`) runs locally and synchronously:

1. It builds the rules plan (`RulesPlanner.planSync`).
2. It builds the rules decision (`HumanoidRulesProvider.decideSync`).
3. It asks `stagedClaimOf` in `src/humanoid/compile.ts`.

`stagedClaimOf` first applies the decision passes that `compileClipDetailed` applies (coherent aim, upright shrug,
carry roots). It then calls `wholeClipRuns`. That is the same function `compileClipDetailed` now takes its robot ..
react runs from, with the same precedence order and the same `*RunOf` entry points. So the fast path cannot disagree
with the compile.

It declines in three cases:

- the robot run (it only takes the robot beats)
- a timeline decision that outdoor.ts does not take
- a run that does not take every beat

The decision the claim was made on is the one the fast path compiles.

Over all 3288 saved decisions under `out/*/{after,before,decisions}`, `stagedClaimOf` on the saved LLM decision and
`stagedClaim` on its prompt give the same module and kind every time.

Speed: warm, 0.1-0.6 ms per prompt (at most 5 ms). The first call in a process is 15-60 ms while the modules' regexes
and tables warm up.

## What a module reads from the decision, and how the fast path supplies it

| input | read by | old path | fast path |
|---|---|---|---|
| the prompt | every module (the claim and the spec: kind, side, count, the named variant) | the prompt | the same prompt |
| `plan.beats[].phrase` | handtool (a leash in the left hand); door, ball, greet, gym, hop, jugyoga, swing (variant words) | the LLM's phrases | the rules phrases, which are pieces of the prompt |
| `plan.script.beats[].action` | door (push / pull), greet (a bow, a two-handed shake), gym (alternating curls), ball (the foot), hop (the foot), jugyoga (the side) | the writer's words | none: the prompt's words, else the module's default or seeded pick |
| `beats[].hand` | handtool, ball, table, phone, chores, react, fishbow, floorwall (only when the prompt names "left") | the Decisions pick | the rules pick (`armSide` of the phrase, so "left" when the prompt says so) |
| `beats[0].tempo` | gym, hop, table, swing (the routine's pace) | the Decisions pick | the character request's `c__tempo` answer on every beat |
| `beats[].timing` (the beat's budget) | the length of swim, ball, gym, table, chores, march, pray, phone and hop, within each module's clamps; the per-beat windows of the rest | the script's seconds | absent: each module's default |
| `lively` (seed, stance, intensity, head tilt) | every routine's rng (`seed`), the lively layer over the staged window, the pre-roll and the run tempo | the Decisions clip questions, sampled with the run seed | the same clip questions in the character request, sampled with the same seed (`mapLively`) |
| `personality` (the knob distributions) | the rest pose every routine starts from (`restJ`) and the style tempo | the Decisions knob questions, read against the script's cast character | the same knob questions, read against a character cast by `ScriptWriter.cast` |
| the move card (`plan.anchor`) | no whole-clip module (they stage "a move card's too"); only the judge's move-reference part | detection + anchored script | not looked up |

The fast path makes two small calls in place of the pipeline:

1. **The cast** (`ScriptWriter.cast`). This is one Responses call on the script writer's model, with the script's
   character schema and the writer's casting rule. It returns emotion, energy, style, archetype and adjectives, and
   writes no beats. It costs about $0.00004 and takes 0.72 s at p50 (0.88 s at p90) on the 68 live runs.
2. **The character request** (`HumanoidDecisionsProvider.decideCharacter`). This is one Decisions request with:
   - the 9 personality knobs
   - the clip-level liveliness questions (stance, head tilt, intensity)
   - the pace (`c__tempo`)

   Each question reads the cast character's line (`characterLine`), as it would on the old path. It costs about
   $0.0003 and takes about 0.2-0.3 s.

The cast is needed. A first version asked the knob questions against a stand-in character ("emotion neutral, energy
0.50"). On the 68 live runs that version:

- gave medium energy on all 68 runs, where the old path gave medium on 42, low on 13 and high on 13
- gave neutral tempo on 58, where the old path gave neutral on 7
- agreed with the old path's knobs 72% of the time

Its clips read blander to the judge. On the 10 pairs that lost the most, P(matches_prompt) fell from 0.59 to 0.31,
re-judged twice each. The motion was the same; the personality was not.

A line that asked the model to cast the character itself (`castLine`) only reached 72% agreement. With the cast
call, the knobs agree with the old path's 81% of the time and the distributions match (energy 48 / 15 / 5 against
42 / 13 / 13; loose posture 19 against 9).

Fallbacks:

- If the cast fails, the knob questions read `castLine`.
- If the character request fails, or the director has no such method (the tests' fakes), the fast path uses local
  picks: `mapPersonality({})` gives the neutral knobs and `mapLively({})` gives the rules picks, with the same seed.

Offline check: 507 claimed saved after-run decisions (every other file of each out/*/after), recompiled with the
rules beats in place of the LLM's, keeping the run's own lively, personality and first-beat tempo. The clip length
moves 0.3% on average (|diff|). The movers were:

- door, -2.7%: the script's push / pull, against a seeded swing
- hop, +3.7%: the script's foot and hold
- ball, 0.6%
- table, 0.9%

The other 19 modules stay at 0.0%. A synthetic 3.4 s budget (the median script budget of those runs) changed nothing
beyond that (0.2%), so the fast path sets none.

So two things can differ from the old path: the character the cast and the character request pick, a different draw
of the same questions, and the variant words that only a script would have written. The live comparison below
measures both.

## What else the fast path does

- **Self-correct and escalation are skipped.** The decision has no script, and the module stages every beat whatever
  is corrected. On the old path, self-correct changed nothing on the 12 staged bench runs (docs/gen-bench.md).
- **The background judge runs as before** and is broadcast to the UI.
- **The bandit and tau learn nothing** from a fast-path clip. No beat's pose picks were rendered, which is the same
  reason masked-out parts are skipped. Metrics are still recorded.
- **Actor-critic and the subtree loop**, when the request asks for them, take the old path.
- **The response keeps its shape.** `decision.raw` is router-shaped, with empty escalation lists and `beatSources` set
  to `rules`. It also carries `staged: { module, kind, beats, reason: "staged fast path: ..." }` (`toClientRaw`
  passes it on). The UI shows a "Staged · module kind" pill with the reason as its tooltip.
- **Cost and latency.** `plan.costUsd` and `plan.latencyMs` are the cast's. `decision.costUsd` and `decision.latencyMs`
  are the character request's. The plan is the rules plan, and its source stays `rules`.

## Measurements

Live runs through the UI path: 34 prompts, one per module and per handtool sub-module, at seeds 8801 and 8802. Each
ran on the old path and on the fast path, and the background judge scored both. Run it with
`npx tsx scripts/staged-fast-compare.ts --label <l> [--old-from <label>]`.

| arm | runs | run p50 s | run mean s | $ run | $ run+judge | hard-fail runs | Tier 1 pass | quality | paired (fast - old) |
|---|---|---|---|---|---|---|---|---|---|
| old | 68 | 6.8 | 9.6 | 0.0109 | 0.0121 | 0 | 0.980 | 0.421 | |
| fast, no cast (out/stagedfast/compare) | 68 | 0.5 | 0.7 | 0.0003 | 0.0014 | 0 | 0.979 | 0.416 | -0.005 ± 0.002 |
| **fast, with the cast (out/stagedfast/compare2)** | 68 | 1.3 | 1.4 | 0.0004 | 0.0015 | 1 | 0.975 | 0.417 | **-0.004 ± 0.004** |

The bench (docs/gen-bench.md §"Staged fast path") gave these numbers for the staged runs:

- run p50 7.1 s → 1.3 s
- $0.0126 → $0.0004 per run
- quality 0.403 → 0.402 (paired -0.001 ± 0.005)

The generic runs took the old path, unchanged.

Contact sheets of old / fast pairs are in out/stagedfast/compare/sheets-pairs and out/stagedfast/compare2/sheets-pairs.
In both sets the same routine plays in the same order with the same props. The visible differences are these:

- the posture the personality gives (a looser stance on one side or the other)
- the door's handle (a knob or a lever, by seed)
- the pace of the volleyball spike (normal against snappy)

## Risks

- **Variant words.** The script's variant words are gone, so the module's default or seeded pick stands in. Examples:
  a door that opens by pulling, alternating curls, which foot hops, a bow during a greeting. A user who wants one names
  it in the prompt, and the prompt is still read.
- **The cast is a fresh draw.** It can land on a personality that exposes a module's latent issue. "drink from a cup"
  with a loose posture puts the elbow 4 cm into the torso, and "high five" with the same personality fails smoothness.
  Both fail on the old path's decisions too.
- **The judge sees a one-beat rules plan.** Its tile labels and beat predicates come from that plan, so a fast-path
  score is not strictly comparable to an old-path one on anchored prompts (no move-reference part). The bandit and
  tau ignore these clips.
- **Prompt look-alikes.** These are the compile's own: "high five dollars" is staged as a high five, and "ride the
  wave of success" as surfing. The old path's compile staged them the same way. The fast path only makes them cheaper.
