# Throws

`src/humanoid/throw.ts` stages a throw as one physical move: a step, a cocked arm, a fast whip and a follow-through.
It follows the kick pass (docs/kick.md). `HUMANOID_THROW=0` turns it off and gives back the old behaviour.

## Root cause (before)

- The pose library has no throwing arm. The router picked `swing_back` / `point_back` / `reach_forward` and then
  `swing_forward` / `point_forward`, all at or under shoulder height, so the hand never went up behind the head.
- Motion retrieval offered the CMU frisbee (124_09, backhand) or the underhand (124_12) segment for "throw a ball"
  (the arm went across the chest).
- The compiler moved into each pick at a normal tempo and held it: no wind-up, no whip, no follow-through, no weight
  transfer. A peak hand speed of about 3 m/s, where a real throw is about 12 m/s.
- Self-correct only re-picked or solved still poses. A still frame of a whip failed the verifier and was swapped away.

## What it does

- **Detection** (`throwBeatsOf`): a beat whose words name a throw (throw / toss / hurl / pitch / lob / fling / a
  chest pass / a dart) is a *release* beat. In a throw prompt, a beat with a release word (releases, follows
  through, whips, flicks…) is one too. A pure wind-up beat ("winds up", "draws the arm back") right before a release
  is a *windup* beat. The beat right after a release is a *settle* beat, unless its words name their own leg action
  (lunge, crouch, step, jump…): it stands balanced. Before this, the router's lunge for "settles after the throw" was
  held to the end of the clip after the throw had already stepped through. These do not count as throws: throwing your hands up, throwing a punch (also "throws one sharp
  punch"), a head that darts, pitching a tent, tossing and turning, "the throw" used as a noun, and passive "arms
  thrown wide".
- **Kind**: `overhand` (the default; also pitch / baseball / football / as hard as / snowball), `underhand` (toss /
  lob / bowl / underhand), `chest_pass` (a basketball or two-hand pass), `dart`. Power runs from 0.5 (gentle / lob /
  underhand) to 1 (as hard as / fastball). The throwing hand is the left one when the words say so, otherwise the
  beat's hand, otherwise the right.
- **Staging** (`planThrow`, dense 30–60 fps frames, role `apex` at the release):

| kind | wind-up | release | follow-through | legs |
| --- | --- | --- | --- | --- |
| overhand | 520 ms in one go from the set to the cock: an L-shaped throwing arm (upper arm out and back at shoulder height, elbow ~90°, forearm up, the hand above and behind the head), hips 33° / trunk ~37° away, the glove arm reaching toward the target with the elbow bent ~35° | layback, then over the top, then release in 115–65 ms (by power) | arm across the body and down by the far hip, trunk flexed toward the target, glove tucked | the opposite foot strides (34–50 cm), the back heel rises, the back foot steps through beside the front one |
| underhand | 460 ms pendulum back-swing | hand passes the hip, releases forward at waist height | arm rises forward to shoulder height | short stride (22–32 cm) |
| chest pass | 380 ms, ball at the chest, elbows in | elbows out, then both arms push straight forward | thumbs-down finish, arms level | short step |
| dart | 420 ms, elbow up, forearm folded back by the face | the forearm extends (125 ms) | the hand points at the target | no step, no weight shift |

  A wind-up beat poses the *set* (`throwWindupPose`): the ball in both hands at the chest, the trunk barely turned.
  It takes at most 450 ms, has no overshoot and holds at most 120 ms. The release then winds up from the set to the cock
  in one go and passes through the cock without holding it. A dart's or a chest pass's wind-up beat poses its cock (the
  aim, the ball at the chest), and the release starts from there (220–300 ms). Earlier, the wind-up beat arrived cocked
  and held the cock for 0.3–0.6 s. With both arms straight along the target line, that read as a frozen T from every
  camera. The hold after a release is capped at 300 ms. The arms and trunk play the planned frames raw: the overlap lag held the
  elbows bent and lifted a chest pass up to the face. The parts a throw drives are kept by self-correct
  (`throwPart`, script or keep only).

## Calibration (CMU mocap, aggregate stats only)

Data from mocap.cs.cmu.edu, created with funding from NSF EIA-0196217. Measured with
`npx tsx scripts/throw-metrics.ts --mocap <clip>`:

| clip | peak wrist speed | hand behind the shoulder | hand over the shoulder before the peak | whip | follow-through | weight shift |
| --- | --- | --- | --- | --- | --- | --- |
| 124_01 baseball pitch | 11.7 m/s | 0.49 m | 0.36 m | 267 ms | 0.50 m | 0.66 m |
| 124_12 underhand toss | 3.8–4.3 m/s | — | −0.36 m | — | — | — |
| 141_10 toss and catch | 8.5 m/s | — | — | — | — | — |

## Results (6 prompts × 6 seeds, 1901–1906; medians)

| prompt | peak hand m/s before → after | over the shoulder before the peak, m | wind-up depth (hand behind), m | follow-through, m | weight shift, m |
| --- | --- | --- | --- | --- | --- |
| throw a ball | 3.5 → 9.5 | −0.01 → 0.41 | 0.15 → 0.41 | 0.32 → 0.50 | 0.33 → 0.39 |
| throw a baseball as hard as you can | 3.8 → 11.4 | 0.10 → 0.41 | 0.26 → 0.41 | 0.33 → 0.50 | 0.27 → 0.48 |
| toss a ball underhand | 5 of 6 had no throw → 5.1 | −0.41 (hand low) | 0.31 | 0.54 | 0.15 |
| throw a dart | 3.0 → 6.7 | −0.06 → 0.29 | (forearm folds back) | 0.13 | 0 (it stays planted) |
| pass a basketball to a friend | 3 of 6 had no throw → 6.5, both hands | — | — | 0.53 | 0.28 |
| throw then celebrate | 2.8 → 9.7 | −0.35 → 0.41 | 0 → 0.41 | 0.46 → 0.50 | 0.07 → 0.34 |

Over 1500 saved runs of other prompts, the compiled clips are identical with staging on and off, apart from the
throw prompts (point, wave, kick, punch and reach included).

## Cock, hold and recovery (the follow-up)

Before: the committed engine on fresh UI runs ("throw a ball" s1951–1953) and the 36 earlier decisions. After: fresh
UI runs on the final engine (out/throw/fresh8: "throw a ball" and the baseball s1961–1966, the other prompts
s1961–1963).

| | before | after |
| --- | --- | --- |
| cock held (wrist still and raised, in the 1.5 s before the release), throw a ball | 483–550 ms (fresh runs), up to 600 | 0 on all 12 overhand runs (a dart's aim: 133–167 ms) |
| throwing elbow bend at the cock key | 57° | 91° |
| the same at the most-cocked frame (the layback) | 50–57° | 67–71° |
| glove elbow bend there | 7–8° (straight) | 34–36° |
| glove arm vs the target line | 0–14° | 13–21° |
| recovery to a balanced stance after the release | 400–480 ms, but the baseball s1903 settle beat sank back into a lunge for 2.6 s | 400–480 ms, 0 s in a lunge after the finish |

The other fixes in this pass:
- A settle beat's router lunge / step / crouch stands.
- A wind-up beat's kneel stands unless its words name one.
- The back foot steps through early when the pelvis would have to sink more than 6 cm to keep it planted (a wide or
  staggered wind-up stance), and both feet land at most hip-width apart, side by side.
- More wordings are read correctly. Wind-ups: "coils into a … windup", "sights the dartboard", "… and winds up to
  throw". Throws: "mimes a throw", "throws the right arm forward" in a throw prompt. Not throws: "throws the bent
  right arm overhead".

The metrics are `holdMs`, `bend`, `glove`, `gBend`, `recMs` and `offMs` in `scripts/throw-metrics.ts`.

## Tools

- `npx tsx scripts/throw-metrics.ts <run.json>... [--recompile dir] [--mocap clipId...] [--json out]`
- `npx tsx scripts/run-sheet.ts out.png run.json... --apex 550` (frames around the release)
- Tests: `tests/humanoid/throw.test.ts`
