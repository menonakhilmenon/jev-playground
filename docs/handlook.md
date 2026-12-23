# Looking at something held in the hand (handlook.ts)

"check your watch impatiently", "check the time", "look at your phone", "scroll through your phone", "read a book",
"look at your hands" are staged by `src/humanoid/handlook.ts`. `HUMANOID_HANDLOOK=0` gives the old behaviour.
Phone calls and selfies ("talk on the phone", "answer the phone", "take a selfie") are not staged here but by
`phone.ts` (docs/phone.md). It reuses this module's gaze windows (`clip.gaze` kinds `call` / `selfie`).

## Why it broke (audit 1223c, seeds 3201-3206, `out/handlook/before`)

- **No pose brings a hand up in front of the eyes.** For the watch the router picked `cross_chest` (arms crossed),
  `hand_on_hip`, `reach_forward` (s3204: the arm held straight out) or a custom "hand at the belly". For a phone it
  picked `reach_forward` (the hand out at waist height, ~60 cm from the eyes); for a book / the hands `cross_chest`,
  `reach_forward` or `clap`.
- **The head was a canned `look_down`.** Nothing aimed it at the hand, and the lively gaze layer moved it further. The
  smallest gaze error to the watch face in a whole clip was 31-65 deg, median 43 (phone 13-63, hands 33-56).
- **Impatience was only in the script's words.** There were no repeated glances, no sigh and no foot tap (0 taps in
  11/12 watch runs).

## What it does

- **Run.** The decision's standing beats on the spot, from the first beat to the first beat that steps or leaves the
  standing legs, are solved per frame and played raw, as a real-motion window like chair.ts / fall.ts. Each beat's
  words give it a role: it looks at the thing, it looks off (looks up / around, sighs, taps a foot), or it lowers
  the thing.
- **Hand targets** are set in the chest frame and solved with `floorreach.solveArm`. Each raised arm uses one swivel
  and one grip roll for the whole run, chosen by a search, so the elbow never flips and the palm faces where it
  should even with the wrist's ±60 deg roll limit.
  - **watch:** the wrist 3.5 cm to the watch side of the midline at lower-chest height (1.28 m), 30 cm in front. The
    forearm runs across the body, the elbow is forward of the chest and bent ~92 deg, and the back of the wrist
    points at the eyes.
  - **phone:** the palm at chest height, ~30 cm from the eyes, with the palm (the phone's back) toward the face.
  - **book:** both palms behind the outer edges of an open book 33 cm in front, the pages facing the eyes.
  - **hands:** both hands in front with the palms up. They turn over and back during the hold.
- **Gaze.** `aimHead` aims the neck and head (45/55 split) at the watch face, the phone screen, the page or the
  hands. The eyes take the last 30% of the pitch (max 15 deg). The sample-time pass (`applyHandLookGaze`,
  `clip.gaze`) puts the eyes exactly on the thing. Outside the looks, it centres the eyes so the lively layer does
  not roll them away.
- **Watch check.**
  - A plain check: the arm comes up and the head drops with it, arriving just before the hand. There is one brief
    hold (≥1 s), then the arm goes down.
  - An impatient check (impatient / annoyed / restless / waiting / late ...): at least three quick glances of
    ~0.5-0.65 s, with looks off to the side between them (head yaw 28-52 deg, slightly up; the arm stays up for a
    quick one).
  - Impatient checks also get one sigh (shoulders up 2.8 cm and the chest lifting, then sinking) and a forefoot tap
    (legcycle 'tap', 390 ms) from the first look off to the end.
  - "taps the watch (face / wrist)" brings the free index finger onto the watch face for two taps.
  - A watch check always ends with the arm down.
- **Book.** The gaze sweeps along the lines and jumps back for the next one. The right hand turns a page after
  every ~2.2 s of reading.
- **Props.** `clip.held` draws a phone in the palm (screen toward the face) and an open book between the palms
  (shown while it is up) through `props.ts heldLayer`, on both the render page and the dashboard.
- **Self-correct.** `handLookPart` protects every part of a run beat, so a re-picked `cross_chest` / `hand_on_hip` /
  custom arm or a `look_down` head is not tried.

## Measured (`scripts/handlook-metrics.ts`, 10 ms samples)

A frame "looks" when the gaze (head + eyes) is within 12 deg of the look point and the hand is up in front. `hand` is
the look point's height, `dist` is from the eyes, `fore` is the watch forearm elevation, `elb` is the elbow flexion,
`face` is the watch face to the eyes, `pitch` is the head below the horizontal, and `gerr` is the gaze error.

The fresh UI-path runs on the final engine are in `out/handlook/fresh`, one row per prompt, medians of seeds
3201-3206:

| prompt | hand cm | dist cm | fore deg | elbow deg | face deg | head pitch | gaze err | looks | hold ms | looks off | foot taps | sigh cm |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| check your watch impatiently | 127 | 31 | 9 | 92 | 5.5 | 50 | 0.1 | 3 (6/6) | 540 | 3 | 6-12 | 2.8 |
| check the time | 130 | 31 | 11 | 92 | 5.5 | 46 | 0.1 | 1 | 1490-2800 | 0-1 | 0 | 0 |
| look at your phone | 129 | 30 | – | 86 | – | 49 | 0 | 1 | 1850-2450 | 0 | 0 | 0 |
| scroll through your phone | 128 | 30 | – | 86 | – | 50 | 0 | 1 | 3350-5200 | 0 | 0 | 0 |
| read a book (`out/handlook/fresh2`) | 128 | 36 | – | 98 | – | 40 | 0.5 | 1 | 2280-4540 | 0 | 0 | 0 |
| look at your hands | 123 | 37 | – | 103 | – | 48 | 0 | 1 | 2220-4160 | 0 | 0 | 0 |

By eye (front and side sheets, `out/handlook/sheet-fresh-*.png`): all 36 runs are fine. Before (`sheet-before-*`), the
watch runs were 0 fine / 4 off / 2 broken (s3202 hand on hip, s3204 arm held straight out) and the phone runs 0 fine /
5 off (hand at arm's length near the waist) / 1 broken (s3203 just slumps). The before book and hands runs were 0/6
by the metrics (no looking frame); I did not grade their sheets one by one. The page turn and the palm turn-over are
subtle on 8-frame sheets.

The old engine on the same before decisions: 0 looking frames in 34/36 runs, smallest gaze error 31-65 deg for the
watch (median 43), 13-63 for the phone, 33-56 for the hands. The old phone hand was 55-77 cm from the eyes and the
old watch wrist was 94-122 cm high with no wrist turned up (face 72-117 deg). 0 sighs, 1 foot tap in 12 watch runs.

## Elsewhere

- Of 10,944 saved runs under `out/` (220 prompts), only the three audit "check your watch impatiently" runs match a
  hand-look. Nothing else is staged.
- The structural regression set is byte-identical with the staging on and off.
- The scorecard realism is unchanged at 0.541.
- Tests are in `tests/humanoid/handlook.test.ts`. No golden hashes changed.
