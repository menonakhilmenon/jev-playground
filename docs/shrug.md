# Shrug

"shrug" came out weak on every seed: the forearms went out, but the shoulders never rose, so it read as a
"presenting" gesture. This pass found three causes and fixed all three.

## Root cause

1. **The rig cannot lift a shoulder.** Each shoulder ball sits at a fixed offset on the chest (`skeleton.ts`
   `OFFSETS`), and there is no clavicle joint. No joint angle in the pose library, a custom pose, or the self-correct
   solver can raise it. The shrug card's first "mistake" ("opening the arms without actually raising the shoulders")
   was built into the rig.
2. **The library `shrug` arm pose was a palm-in "presenting" arm.** It had the elbow tucked and the forearm forward
   and out, with the palm facing the other hand and the thumb up.
3. **Self-correct replaced the shrug in 5 of the 12 baseline runs.** The shrug card is detected and staged, and card
   staging kept the library `shrug` on purpose (`libraryIsTheMove`). But `cardStagedParts` only protected parts where
   the card had placed a *custom* pose. The still-frame verifier failed the shrug arms (part p ≈ 0.01), and
   self-correct then swapped in angle-bin customs ("angle the upper arm 30 degrees…") or re-picked `beckon` (s501).
   In one run the router itself picked `beckon` (idk s503).

The previous note (docs/custompose.md: "comes from the library pose, not from customs") was half right. The library
pose and the missing shoulder lift are the main cause, but customs and re-picks did replace the shrug in 5 of 12 runs.

## Changes

- **Shoulder elevation channel.** `PoseKey.shoulders` / `ClipSample.shoulders` hold `[left, right]` lift in
  meters. `rig.applyPose` moves the shoulder joint up the chest axis, plus 0.3 × the lift toward the neck
  (`skeleton.ts shoulderOffset`, capped at 7 cm). The channel only affects rendering: `fk()` and the Tier 1 checks
  keep the fixed offset.
- `LibraryPose.shoulderLift`: only the arm `shrug` sets it (6 cm). `compile.ts addShoulderLift` sets the lift on
  each key of a beat that plays the shrug. The lift is scaled by how close the key's arm is to the shrug pose: full
  within 25° of the shoulder and elbow, none past 60°. So the anticipation, the return to rest, clearance via keys
  and the final settle after a return get no lift without any special cases. The sampler interpolates the lift with
  the key easing, on the shoulder's overlap-lag timeline. Clips without a shrug are byte-identical.
- The personality `shrug` flourish/mannerism now also lifts both shoulders (3.5 cm × amp on its pulse). Before, it
  only moved the arms and head.
- **New library shrug.** Upper arm about 15° out and slightly back, elbow about 92° at the side, forearm out and
  forward, wrist supinated so the palm faces up and forward, hands at lower-chest height (with the lift).
  Description: "shoulder raised, elbow at the side, forearm out, palm up".
- **Card protection** (`anchor/stage.ts`):
  - `cardStagedParts` now also counts a library pick made for this move (`libraryIsTheMove`). Self-correct only
    offers script or keep for those parts.
  - `stageCard` switches a directed part to the move's own library pose (`moveLibraryPose`, e.g. beckon → shrug)
    when that pose is at least as close to the card's angles as the current pick.

## Before / after

UI-path runs (`structural-runs.ts`, seeds 501-506 "shrug", 501-503 "shrugs, I don't know" and "shrug your
shoulders"):

| | before | after |
|---|---|---|
| arms that play the library shrug (12 runs) | 6/12 (4 self-correct custom pairs, 1 self-correct re-pick to beckon, 1 router beckon) | 12/12 |
| shoulders visibly raised at the peak | 0/12 | 12/12 |
| reads as a shrug (by eye, front34 + side) | 0/12 clearly. The 6 library ones look like palms-in "presenting" | 12/12 |

Sheets:
- `out/shrug/base-sheet.png` / `out/shrug/after-sheet.png`: "shrug" 501-506, front34 and side
- `out/shrug/base-peak.png` / `out/shrug/after-peak.png`: peak frame close-ups, front / front34 / side, 4 runs
- `out/shrug/after-phrasings-sheet.png`: the other two phrasings
- `out/shrug/real-sheet.png`: CMU 113_16 as retargeted. It barely moves, because the rig lost the real shoulder lift.

## Checks

- `tsc` is clean. `vitest`: 861 tests pass, including the new `tests/humanoid/shrug.test.ts`.
- Golden hashes changed only for `cmu_113_16_shrug`, which is intended. Every other eval decision (wave, clap,
  point, bow, cross arms, walks, dances, …) still compiles byte-identically.
- `structural-regress.ts` (out/structural/eval): 17/19 identical. The two that differ are `acting/shrug` (new shrug
  pose plus lift) and `acting/nervous`, whose beat 3 is a one-arm `shrug` (right shoulder lifts). No hard fails;
  anatomy 0 in both.
- Offline scorecard: realism 0.536 → 0.533 overall, and `cmu_113_16_shrug` 0.494 → 0.426. That eval take is a
  shoulders-only shrug, and the retarget shows it as almost no arm motion (the rig has no clavicle). Our shrug now
  opens the forearms as the card asks, so speed, frozen-frame and lockstep statistics move away from that take.
  The realism model does not see the shoulder lift. The by-eye count is the measure that matters here.

## Still open

- (Fixed in the routing pass below.) The router usually picks spine `slump` for the shrug: "round the upper back" in the script matches slump's
  "shoulders rounded". The 20° chest flexion hunches more than a real shrug, and the shrug reads anyway.
- The still-frame verifier still fails the shrug arms. They are protected now, but the verifier score is noisy for
  this pose.

## Routing pass: the hunch (spine pick) and the "I don't know" arms

UI-path runs (`structural-runs.ts`, seeds 1601–1606, `--pool 4`), judged by eye on peak frames (front + side, the
middle of the shoulder lift); chest pitch = the chest's forward axis below level at that frame (+ = hunched forward).

### Root causes

1. **The card asked for the hunch.** The shrug card's spine read "Mostly upright, upper back slightly rounded,
   shoulders elevated". The script writer copies it as "round the upper back slightly and lift both shoulders", and
   the router maps "rounded" to `slump` ("shoulders rounded and back hunched", p = 0.9). Router picks for "shrug" /
   "shrug your shoulders": `slump` in 10 of 12 runs. With the 20° chest flexion the trunk collapsed forward.
2. **Nothing guarded the trunk under a shrug.** Any path that picks `slump` / `lean_forward` / `bow` under shrug arms
   (router, rules, self-correct) hunched it. "I don't know" scripts write "lean back a little", and the full
   `lean_back` (plus the personality's loose posture) tipped the trunk back 17–27° at the peak.
3. **"I don't know" has no move card**, so the shrug arms were not card-protected. The still-frame verifier fails
   the palms-up shrug often, and self-correct swapped an arm to `beckon` / `arm_out_side` or a custom in 2–3 of 6 runs
   (accepted). The shoulder lift then drops on that arm.

### Changes

- `data/anchor/cards/shrug.json`: spine "Upright, chest level and not rounded forward; only the shoulders rise toward
  the ears." Added the mistake "Hunching or rounding the back forward instead of lifting the shoulders."
- `src/humanoid/shrug.ts` `uprightShrugDecision`, run at the start of `compileClipDetailed` (after `coherentAim`):
  - a beat whose arms play the shrug (both, or one with the other resting) on `slump` / `lean_forward` / `bow` gets
    `upright`, unless the beat's phrase, emotion, script action, intent or spine note asks for the hunch (sad, tired,
    nervous… or "slump", "hunch", "lean forward", "bow");
  - a `lean_back` under a shrug plays at intensity 0.2 (about 11° instead of 22°), unless the words ask for a big lean.
- `direct/selfcorrect.ts` `namedShrug`: a library shrug that the beat's words name outright ("shrug", "I don't know",
  "dunno", the rules.ts rule) is treated like a card-staged part. Self-correct offers only script or keep for it.

### Before / after (fine / off / broken, 6 seeds each, fresh runs)

| prompt | before | after |
|---|---|---|
| shrug | 1 / 5 / 0 (5 hunched) | 6 / 0 / 0 |
| shrug your shoulders | 2 / 4 / 0 (4 hunched) | 6 / 0 / 0 |
| I don't know | 3 / 3 / 0 (2 leaning back hard, 2 with a beckon / custom arm) | 6 / 0 / 0 |

- Router `slump` picks on the two "shrug" phrasings: 10/12 before, 0/24 after (two fresh after-sets, the card alone).
- Chest pitch at the peak: before 2–14° (median 10°), after −3 to 3°.
- "I don't know" trunk: before −17 to −27° in 4 of 6 runs, after −11 to −16° when the script leans back.
- Self-correct arm replacements on "I don't know" accepted: 2/6 before, 0/6 after.

Sheets (`out/routing/`): `base-shrug-peak.png` / `after3-shrug_s16-peak.png`, `base-shrugyours-peak.png` /
`after3-shrug_your-peak.png`, `base-idk-peak.png` / `after3-i_don-peak.png`.

### Checks

- `tsc` is clean. `vitest` passes (919 tests; 3 timeouts under load passed when re-run alone). New tests in
  `tests/humanoid/shrug.test.ts` fail on the old code.
- Golden hashes: only `decisions.json:cmu_113_16_shrug` changes (`personality-golden.json`; its slump becomes upright),
  which is intended.
- `structural-regress`: only `acting/shrug` differs (slump → upright). `acting/nervous` (a one-arm shrug on a slump
  whose spine note says "lean forward a little") is unchanged. Guard log identical.
- Offline scorecard: realism 0.541 before and after.
