# Greetings with an implied partner (greet.ts), and the throw's glove arm

"shake hands with someone" / "shake someone's hand" / "give someone a firm handshake" (a two-handed shake, "bow and
shake hands"), "high five", "fist bump" and "hug someone" are staged by `src/humanoid/greet.ts` for the whole clip, with
an invisible partner in front. `HUMANOID_GREET=0` gives the old behaviour (clips byte-identical to HEAD).

The throw's follow-through no longer puts the glove arm through the chest (`throw.ts clearArmsOfTorso`;
`HUMANOID_THROW_CLEAR=0` gives the old frames).

## Why it broke (audit 2026-12-23e; UI-path runs seeds 4501-4506, `out/greet/before`)

- There is no partner and no greeting cycle in the library, so each greeting was arm poses moved into and held.
- **"shake hands with someone"** extended one arm (point_forward / reach_forward) and held it, at 0.94-1.44 m, 40-62 cm
  ahead of the chest, with the palm anywhere from vertical to flat (1-82° tilt), 0-2 "pumps" (<1 /s, the arm drifting),
  and a forward trunk lean. The eyes were 6-13° off a partner's face.
- **"give someone a firm handshake"** was the same with 1-2 drifts (0.4-0.8 /s).
- **"high five"** raised an arm overhead and swung it down to point forward. The palm faced up or down (55-98° off
  forward) and the hand was at its height only on the way up (1.15-1.72 m).
- **"fist bump"** held a fist up at the chest, often with the arm straight out (55-68 cm), the eyes 23-39° off.
- **"hug someone"** spread the arms wide (a T) and then crossed them over the own chest: a self-hug. The arms were
  2.7-3.1 torso radii from where a partner would be.
- **"throw a ball"** failed Tier-1 `limb_through_body` on 5 of 6 seeds (and on all six of `out/ball/after`, with or
  without HUMANOID_BALL).

## What it does

- **Words** (`greetOf`, on the prompt): shake hands / shake someone's hand / handshake; high five; fist bump / bump
  fists / pound it; hug someone / give someone a hug / bear hug / embrace someone. "firm", "strong", "vigorous" make a
  firm shake; "both hands" / "two-handed" a two-handed one (also from the script's words); "bow" a bow first; "explode"
  a fist bump's explosion. Left alone: "shake it off", "shake your head", "shake with fear", "shake your hands out",
  "hug the wall", "hug yourself", "give me five minutes".
- **Run.** Every beat of the clip, like ball.ts; it takes the place of every later staging and of a move card (a
  `fist_bump` card can be written by the planner). Self-correct keeps every part (`greetPart`).
- **The partner** is not drawn. Their face is 0.95 m ahead of the start at 1.6 m. The eyes are on it (a clip.gaze window
  with a world point, handlook.ts `applyHandLookGaze`) and the head is aimed at it (handlook `aimHead`). clip.greet carries
  the partner's face, the meeting point / torso and the events for the judge and the metrics.
- **The solve.** Each frame (30 fps) runs on the fall pass's body model through ball.ts `solveFrame`: planted or
  stepping feet (`stepFoot`), the trunk lean / roll, the palms on goals (floorreach `solveArm` with one elbow swivel
  per phase, inside the joints' ranges), the head aimed, then head offsets (a nod, the hug's turn).
- **The judge** treats the run like a ball run (its steps in and out are a moving support).

### The greetings

- **Shake.** A step in (the right foot 26 cm, the left closing to ~20 cm), the right hand up from the side to just short
  of the clasp, then in: ~1.03 m high, 33 cm ahead of the pelvis, a little right of the middle, the palm vertical (thumb
  up, fingers forward), the elbow bent ~80° and down. A clasp with a squeeze, then 2-4 pumps (by seed) at 2.5 Hz,
  ±4.5 cm, the hand moving on a short arc about the elbow and the trunk joining a little; a nod on the first pump and a
  smaller one at the release. Release, the hand down, the feet back. **Firm**: 3-4 pumps at 2.3 Hz, ±6.5 cm, a harder
  squeeze and more trunk. **Two-handed**: the left palm comes over the clasped hands for the pumps. **Bow and shake**:
  a 28° bow (the eyes down) first, then the shake.
- **High five.** A step in, the open palm raised beside the head (palm forward, fingers up, the elbow out at shoulder
  height), a fast strike forward and up to the partner's palm at ~1.8 m (accelerating to the contact), a 7 cm rebound,
  then the celebration: the hand pulled down into a fist pump from 1.5 m to the shoulder with a knee bounce and a nod
  (both fists on a third of the seeds), the arm down, a step back. The eyes glance at the hands for the strike.
- **Fist bump.** A step in, the fist ready by the ribs, then forward to the partner's at ~1.24 m, the knuckles forward
  and the thumb up, a tap and a 4 cm recoil. On most seeds (p = 0.65; 2 of the 6 here) or when the words say so, an "explode": the hand flies
  back, up and out and opens, palm out, with a shake. Then down.
- **Hug.** Two steps in (30 cm and 25 cm). The partner's torso is an elliptic cylinder 32 x 22 cm, their chest against
  ours. The arms open wide at their sides, then wrap round it: one high round the upper back (1.32 m), one low round the
  waist (1.04 m), the palms on their back facing us, the elbows out at their sides. A squeeze (the hands 2 cm in, a lean),
  the trunk rocking ±4° at 0.67 Hz, three pats on the back with the high hand (6 cm lifts, 3 Hz), the head turned 34°
  and tilted over their shoulder on the high arm's side. Release through the open arms, the steps back.
- **The face.** The rig has no expression (face.ts is hand-to-face contact; the mouth is fixed), so there is no smile.

## The throw's limb_through_body (root cause and fix)

- The offender was the glove (left) wrist, 8-9 cm into the torso capsule for ~70 ms just after the release
  (1.8-2.1 s), on every seed. In the chest frame it reached x = -0.02 m (past the midline), 2 cm in front of the spine:
  the forearm folded straight through the chest (`out/greet/sheets/throw_before_s4401_win.png`). This is a real
  penetration, not a false positive.
- It is not the CMU 124_09 take: the decision carries that segment, but a throw beat is staged by throw.ts (no retrieved
  take). The overhand follow-through key authors the glove arm's tuck ("glove tucked": upper [-0.25, -0.92, -0.25], fore
  [0.7, 0.15, 0.7]) in the character frame, while the trunk has turned ~60° toward the glove side by then. So the
  forearm points across the chest instead of in front of it.
- The fix is a clearance projection (`clearArmsOfTorso`) on each planned throw frame. An arm whose elbow or wrist is
  inside the torso capsule (the check's: hips to 40% of chest-neck, r 0.13 m) swings out about its shoulder in small
  steps until both are 0.5 cm clear. Frames already clear are untouched. The wrist moves at most ~8 cm, and only in that
  window: the tuck now rests against the chest. The rest of the throw is the same (the sheets match), and the ball's
  release is unchanged (-1 to 6°, 9.5-9.9 m/s).

## Results (UI-path runs seeds 4501-4506, `scripts/greet-metrics.ts`; `out/greet/before`, `out/greet/after`)

| prompt | before | after |
|---|---|---|
| shake hands | hand 0.94-1.44 m, 40-62 cm out, palm 1-82° off vertical, 0-2 pumps (<1 /s), gaze 6-13° off | hand 1.02-1.04 m, 32 cm out, palm 0-1°, 2-4 pumps at 2.5 /s, 9 cm peak-to-peak, gaze 1.3° |
| firm handshake | hand 1.04-1.52 m, palm 4-26°, 1-2 drifts (0.4-0.8 /s) | hand 1.02-1.04 m, palm 1°, 3-4 pumps at 2.3 /s, 13 cm peak-to-peak, gaze 1.4° |
| high five | the palm at 1.15-1.72 m, 55-98° off forward | the palm at 1.78-1.81 m, 37-38 cm out, 9-11° off forward, gaze 1.1° |
| fist bump | fist 1.28-1.40 m, 55-68 cm out (arm straight), gaze 23-39° off | knuckles 1.23-1.24 m, 40-41 cm out, 4-5° off forward, gaze 1.1° |
| hug | a T then a self-hug: the arm points 2.7-3.1 torso radii out, ring radius 33-42 cm | both hands on the back 2.3 s, arm points 1.43-1.45 radii (min 1.07: never through), ring radius 21 cm, gaze 1.1° on the approach |
| throw a ball | Tier-1 1/6 (limb_through_body) | Tier-1 6/6; ball released as before |

- All 36 after-clips pass every Tier-1 hard check (31/36 before: the throws). They read as the greeting by eye
  (front / side sheets; a top view for the hug).
- Structural regress (`out/structural/eval/runs.json`): 19/19 clips are byte-identical to HEAD, with the staging on and
  with HUMANOID_GREET=0 (no regress clip has a throw that went into the torso; the acting/tired_walk slide FAIL
  predates this).
- The quality scorecard is unchanged (0.541).

## Rough edges

- No partner is drawn, so the hug reads best from the side and the top. From the front three-quarter camera the ring
  of arms is round empty air.
- No smile (no face rig), and no fingers: a fist and an open hand are the same box, so the fist bump's "explode" is an
  arm gesture only.
- The partner doesn't move. The hug assumes they step in too.
- One greeting per clip. "wave and then shake hands" stages only the shake. A kiss on the cheek, a bro hug and a
  dap aren't staged.
- In the hug the heads overlap the implied partner's head slightly (the head turns 34°, the body doesn't offset).
