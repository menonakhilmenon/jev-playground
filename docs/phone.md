# Phone calls and selfies (phone.ts)

`src/humanoid/phone.ts` stages these prompts for the whole clip:

- Calls: "talk on the phone" (and "chat / speak on the phone", "on the phone"), "answer the phone" / "pick up the
  phone" (a ring first), "make a phone call" / "make a call" / "call someone" / "call your mom" / "phone a friend" /
  "dial a number" (dialling first).
- Selfies: "take a selfie" (any prompt with "selfie").

"with your left hand" / "left-handed" mirrors it. These are left alone: "phone it in", "call it a day", "call out",
"a close call", "selfie stick" ads, "call a dog" (a whistle), "talk to someone in person", "curtain call", "roll call",
"call a taxi", a thrown / dropped phone. Prompts that walk, run, dance, sit or drive go to the router.

Texting ("text someone", "send a text") is already staged by handlook.ts (the phone up in front, scrolling). It still
is: `handlook.ts` keeps its "call / talk / answer / selfie" exclusion, so the two stagings never overlap.

`HUMANOID_PHONE=0` gives the old behaviour. With it set, the 42 before-runs (including the 12 texting runs) recompile
byte-identical to HEAD. With it on, every other saved run checked (250: hand-look, chores, door, table, swing and the
audit set apart from its four phone runs) and the structural regression set are byte-identical too.

## Why it broke (audit 2026-12-23g; UI-path runs seeds 5401-5406, `out/phone/before`)

- **No phone and no phone pose.** For a call the router picked `hand_to_ear` (with `hand_on_hip`, `look_left`,
  `side_bend_*`). The face-contact settle put the bare palm flat on the side of the head over the ear's top, with the
  elbow straight up. It reads as scratching the head. The palm was 0.5-2.5 cm inside the head ellipsoid. It was held
  for about a second and then dropped. There was no talking hand, no weight shift and no ending.
- **A selfie was a point.** The router picked `point_forward` / `reach_forward`. The arm went out at 14-20 deg
  elevation for about a second. There was no phone, and the head never turned to the hand.
- `handlook.ts` brings a phone up to the eyes, but it excludes "talk", "call", "answer" and "selfie" on purpose.

## What it does

The body is solved per frame on door.ts's standing model (`solveDoorFrame`: fall.ts `solveBody`, the feet planted or
stepping). The hands use table.ts's grip solve (`solveGoal`, `bestGrip`). The run is every beat of the clip. compile.ts
`phoneSegment` pushes 'real' keys for all joints. It adds `clip.held` (the phone, object `phone`, kind `call` /
`selfie`; a `peace` sign), gaze windows (`clip.gaze` kind `call` / `selfie`: sample.ts puts the eyes on the screen) and
`clip.phone` (`{ kind, side, t0, t1, dyn, ear, screen, taps, shots, poses, gestures, nods, steps, ring }`). It is placed
in compile.ts's precedence right after the prayer staging. Self-correct keeps every part (`selfcorrect.ts phonePart`).
The judge treats the turn's steps as a moving support (`checks.ts hopAt`, `clip.phone dyn`).

Order per frame: the body, then the head (the aim plus the nod / tilt tracks), then the hands, then the screen look.
The phone at the ear is set in that head's frame, so it stays on the ear through the nods and the tilt. The arms are
solved in the root's own frame, with the goals turned into it. (floorreach's mirrored right-arm solve does not mirror
the root's yaw, so a turned body would otherwise pull the hand off the ear.)

### A call

1. **Ring** ("answer"): a startle (the shoulders and the head jerk back), then a look down at the pocket.
2. **Pocket:** the phone hand goes to the front trouser pocket and the phone appears.
3. **Screen:** for "answer" or "make a call" the phone comes up in front of the chest. The head and eyes go to the
   screen, and the free fingertip taps once (answer) or four times (dial). For "talk on the phone" the phone goes
   straight to the ear.
4. **Ear:** the phone goes to the ear by way of a point beside it, so it never sweeps through the face. The speaker
   sits on face.ts's ear point, with the screen 7 mm off the skin and its plane turned in 8 deg toward the cheek. The
   long axis is 44-56 deg forward of vertical (toward the mouth). The elbow swivel is searched for an elbow out to the
   side near shoulder height, with the screen's direction weighed as much as its place. The head rolls 7-10 deg into
   the phone.
5. **Dialling:** after dialling, the figure waits: a look up and away, then "hello" (a nod).
6. **Talking** (4.5-7.2 s): the free hand moves through hip / gesture / across the belly / gesture holds of 1.3-2.2 s
   each. The gesture is an open palm in front at the waist, beating every 0.45 s. The weight shifts 3.5 cm from foot
   to foot every 2-2.8 s, the trunk counter-rolling. The head nods every 1.6-3 s and turns a little as it listens.
   There is a 24-34 deg turn on the spot in two steps (and a turn back in a long call).
7. **End:** the phone comes down in front, with a glance at the screen and a tap (hang up). Then it goes back into the
   pocket, and the hand goes down.

### A selfie

1. **Pocket and screen:** the phone comes out of the pocket. A glance and a tap open the camera.
2. **Shot:** the arm goes up in front. The screen is ~46 cm from the eyes, 22-26 deg above their line and 18-25 deg
   out to the phone side, pulled in to the arm's reach. The arm's elevation is ~40 deg. The phone is held up in the
   fingers, portrait, its screen tipped 40 deg from the palm toward the wrist (`PHONE_HAND.selfie.tilt`). That is what
   lets the screen face back along the outstretched arm within the wrist's range. The grip's roll and the swivel are
   searched for the screen to the eyes, the phone upright, and the elbow under the arm's line.
3. **Pose:** the head turns up to the screen with a 9-13 deg tilt, and the trunk leans and turns a little toward it.
   The free hand makes a peace sign by the cheek (75%: two fingers drawn in a V, `PEACE_HAND`) or rests on the hip.
   The pose holds for 1.6-2 s, with the shutter tapped (a thumb nod of the wrist).
4. **Retake** (in most clips): a lower, wider angle (12-16 deg up, 34-40 deg out), the head tilted the other way, held
   for 1.3-1.6 s.
5. **Photo:** the phone comes down to the chest and the eyes stay on the photo for 1.5 s. Then it goes back into the
   pocket.

## Results (fresh UI-path runs, seeds 5401-5406, `out/phone/after`; `scripts/phone-metrics.ts`)

Per-prompt ranges over the 6 seeds. "ear" is the phone point to the ear point (cm, median while within 6 cm). The
phone point is the speaker after and the bare palm before (no phone). "atEar" is the share of the clip within 3 cm and
not inside the head. "pen" is the deepest point of the hand box + forearm (and, after, the phone's corners) inside the
head (cm; ≤ 0 = clear). "elev" is the selfie arm's elevation (shoulder to wrist, median at its top). "hi" is the
seconds above 30 deg. "gaze" is the gaze-to-phone angle (deg, median while the phone is up in front). "gest" is the
free-hand beats while the phone is at the ear (before: over the clip).

| prompt | before | after |
|---|---|---|
| talk on the phone | no phone; palm on the ear 3.0 cm, at ear 0%, 0.5-2.0 cm inside the head; gaze 39-95 deg; 1-4 beats; 2/6 fail Tier-1 (anatomically_impossible); 5.0-6.6 s | phone at the ear 0.7 cm, 43-46% of the clip, 0.1-0.2 cm clear; 7-11 beats; eyes on the screen (0 deg); 6/6 pass; 10.2-10.9 s |
| answer the phone | no phone; palm 2.9-3.0 cm, 0.8-2.4 cm inside; 0-3 beats; 1/6 fail | 0.6-0.7 cm, 34-36%, 0.2-0.4 cm clear; a ring, two glances + taps; 7-11 beats; 6/6 pass; 13.1-13.7 s |
| make a phone call | no phone; palm 3.0-3.1 cm, 0.6-1.7 cm inside; 0-2 beats; 4/6 fail | 0.6 cm, 40-43%, 0.4-0.5 cm clear; 4 dial taps + 1; 7-11 beats; 6/6 pass; 13.6-14.3 s |
| call someone | no phone; 1.0-2.5 cm inside; 0-3 beats; 1/6 fail | 0.6 cm, 41-43%, 0.4-0.5 cm clear; 7-11 beats; 6/6 pass; 13.6-14.2 s |
| take a selfie | no phone; arm out at -2-20 deg, 0 s above 30 deg; head never on the hand (gaze min 0.6-28 deg); 3.3-5.8 s | arm at 38-42 deg, 2.2-4.5 s above 30 deg; the screen facing the eyes (0.97-1.00 cos); gaze 0-0.1 deg; 1-2 shots; 6/6 pass; 10.0-12.5 s |

By eye (front and side sheets plus the head close-up rows, `out/phone/sheets/{before,after}_<prompt>.png`, seeds
5401-5403):

- **Before:** every call run is the scratch the audit saw. The hand is on top / side of the head with the elbow up and
  then drops, and there is never a phone. Every selfie is a short point forward.
- **After:** all 15 call runs read as a phone call. The phone is at the ear, the elbow is out, the free hand is on the
  hip or talking, and there is a turn on the spot. The selfie runs read as a selfie: arm up in front, the face turned
  up to the screen, a peace sign, then the photo looked at.

The scorecard realism is unchanged at 0.541. The structural regression set is byte-identical.

## Tests and tools

- `tests/humanoid/phone.test.ts`: the words and look-alikes, and that texting stays with handlook. The run and
  self-correct parts. A call: phone flat at the ear ≤ 1.2 cm, > 30% of the clip, out of the head, ≥ 4 beats, a turn,
  nods, the end glance and tap, Tier-1. Answering (ring, 2 taps, 2 glances) and dialling (≥ 5 taps). The left hand.
  A selfie: arm 33-52 deg, > 1.5 s above 30 deg, eyes on the screen, a shot, the photo looked at, Tier-1. The staging
  tests fail with `HUMANOID_PHONE=0`.
- `scripts/phone-metrics.ts <runs...> [--recompile <dir>] [--json out.json]`: the columns above.
- Sheets: `out/phone/sheets/{before,after}_<prompt>.png` (`scripts/run-sheet.ts --closeup`, seeds 5401-5403).

## Rough edges

- The clips are long (10-14.5 s against 3-7 s before). The length barely follows the beats' budget: the talk takes
  0.75 x the budget, clamped to 4.5-7.2 s.
- The routines vary little across seeds. Only the timing jitter, the free hand's order (two patterns), the turn's
  direction, the peace sign and the retake vary. The router's picks do not change the routine.
- With the head ellipsoid, the cheek curves away ahead of the ear, so from the front a gap shows between the phone and
  the cheek. The plane's 8 deg turn-in narrows it.
- The selfie's raise passes the phone across the face for a frame or two. The chest glance in a selfie holds the phone
  with the wrist turned (the tipped grip).
- There is no smile (the face has no expressions): the "smile" is the head tilt. The peace sign is two fingers drawn on
  the hand box (the rig has no fingers). The shutter tap is a small wrist nod, hard to see.
- "walk while talking on the phone" is left to the router (no walking call).
