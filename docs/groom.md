# Grooming near the body (groom.ts)

"brush your teeth", "comb your hair" / "brush your hair", "wash your hands", "wash your face", "scratch your head",
"put on a hat" / "take off your hat" and "tie your hair up" are staged by `src/humanoid/groom.ts`.
`HUMANOID_GROOM=0` gives the old behaviour.

## Why it broke (audit 1223e, UI-path runs seeds 4301-4306, `out/groom/before`)

- **The router can only pick a static pose near the head.** For the teeth it picked `hand_to_mouth`. For the hair and
  the head it picked `scratch_head`, for the face `hand_to_forehead` ×2, for a hat `salute`, and for the hands `clap`.
  Each one is a single key held for the beat, so nothing moves along the head and nothing is held in the hand.
- **The poses are not on the surface.** The `hand_to_mouth` palm stopped ~3 cm from the lips. `scratch_head` (used for
  combing) sat 1.7-2.6 cm inside the scalp for 34-45% of the clip. For a hat the hands were 34-84 cm from where a brim
  would be.
- **The rhythm was only in the script's words.** Brushing had 0-1 scrubs (0-0.8 /s), combing 0 strokes, and hand
  washing had 0-1 rubs in 0-0.9 s of the hands together. Face washing brought the hands to the face once, and the
  hands stayed at the brow (11-15 cm up the face).

## What it does

- **Words.** `groomOf` maps a prompt to a kind: teeth, comb, hairbrush, hands, face, scratch, hat_on, hat_off or tie.
  The earliest match wins. "left hand" / "right hand" picks the hand, otherwise the right. Look-alikes are left alone:
  "brush off the criticism", "brush past someone", "wash your hands of it", "comb through the data", "hats off to
  you", "scratch the surface", "wash the car" and "brush the dog".
- **Run.** The decision's standing beats on the spot, from one of the first two beats to the first beat that steps,
  sits or names something else, are solved per frame at 30 fps and played raw, as a real-motion window like hop.ts /
  handlook.ts. Words like "spit" / "rinse" in the script add a spit to brushing. The beats' arms are set to rest so
  the face-touch windows (face.ts) don't solve them again.
- **Hands on the head.** Every target is set in the head frame (face.ts: an ellipsoid with `HEAD_C` and `HEAD_R`) or the
  chest frame, and solved with `floorreach.solveArm` onto the palm, fingertips or the prop's effector, and
  `projectFeasible` keeps the joints in range. A grip search (roll × swivel) picks one arm configuration per phase. It
  scores reach, body clash, head penetration and palm alignment, plus a shape cost: the elbows go down and in front for
  the face and the hands, and to the side for the comb. Within a phase the wrist starts from the previous frame
  (`HandTarget.wrist0`), so the forearm doesn't flip between branches at the ±60 deg wrist limits. If a hand ends up in
  the head, the target is pushed out along the head normal and solved again.
- **Up and down.** The arm comes up over 800 ms and goes down over 750 ms by `anatomicalBlend`, from rest to the first
  full-weight frame and from the last one. A hand that ends above the shoulder in front of the face goes through a
  chest-height pose on the way, so it doesn't swing out round the side. A hand behind the head comes straight up at
  the side.
- **Per kind (`GROOM` holds the numbers).**
  - **teeth:** a toothbrush in the hand (props.ts `GROOM_PROPS`), with the bristles on the dental arch. The zones run
    front, then the far side, then the near side (36/32/32% of a 4.6-6.6 s span). On the sides the elbow is raised and
    the handle lies across the mouth. Scrubs go along the handle at 4.5 Hz, 7 mm. The head tilts slightly away from the
    side being brushed. The optional spit is a forward lean (spine 18, chest 10, head 20 deg) with a nod, and the brush
    hand goes down in front of the belly.
  - **comb / hairbrush:** strokes from the hairline over the crown and down the back (+55 to -92 deg on the scalp,
    1.15 s a stroke, 66% of it in contact). The strokes go over the top, then the own side, then the far side, and each
    lift clears the hair by 5.5 cm. The free hand smooths the other side, and the head tilts into each stroke.
  - **hands:** at the waist, 13 cm below and 36 cm in front of the chest. The sequence is palm over palm (each hand on
    top in turn), laced fingers, the backs of the hands at 3 Hz, then a 0.9 s shake-off. The head looks down at the
    hands.
  - **face:** 2-3 cycles of hands cupped at the chest, up to the face (the head bending to meet them), a rub over the
    cheeks and eyes, and back down. Then a wipe down the face. The palms sit 2.6 cm off the skin (half the palm's
    thickness plus a little).
  - **scratch:** the fingertips on a spot on the side or top of the scalp. Bursts of 5 Hz, 9 mm scratches (1.1 s) with
    340 ms gaps, while the head rolls and yaws in a puzzled tilt.
  - **hat on / off:** the hat is held at the chest, lifted above the head, set down and adjusted. Both hands are on the
    brim, 16.5 cm out. The hat is drawn on the head from the moment it is set down (hat_on), or from the start until it
    is lifted off (hat_off).
  - **tie:** both hands gather the hair behind the head. One hand holds the tail while the other loops it three times,
    then both pull it tight.
- **Props.** The clip has `clip.held` entries with object toothbrush / comb / hairbrush / hat and kind groom / hat_on /
  hat_off. `props.ts groomObject` / `groomPlacement` draw them on the render page and the dashboard: the hand props in
  the wrist frame, and the hat on the head or between the palms.
- **Self-correct.** `groomPart` protects every part of a run beat, so a re-picked `scratch_head` / `hand_to_mouth` or a
  custom arm is not tried.
- **Judge.** Unchanged: a staged run passes every Tier-1 check as it is. The head sphere in `limb_through_body`
  matches the ellipsoid used here closely enough.

## Measured (`scripts/groom-metrics.ts`, 10 ms samples)

- `on` is the time a hand is on its target.
- `err` is the contact error, median (p90), in cm:
  - teeth: the bristles to the dental arch;
  - comb: the teeth of the comb to the scalp;
  - face: the palm to 2.6 cm off the face;
  - scratch: the fingertips to the scalp;
  - hat: the hands to the brim grips.
- `strokes` counts the strokes. For teeth, hands and scratch they are velocity reversals after at least 4 mm of
  travel. For the comb they are sweeps of at least 50 deg; for the face they are hands-at-the-face episodes.
- `cover` is what the strokes cover:
  - teeth: the zones reached (F front, L / R sides);
  - comb: the scalp angles swept;
  - hands: the contacts seen (P palm on palm, I interlaced, B palm on the back);
  - face: the heights on the face;
  - scratch: the head tilt.
- `pen` is the deepest any hand point goes into the head ellipsoid (cm; negative means never touching).

Fresh UI-path runs on the final engine are in `out/groom/after`; the table gives the range over seeds 4301-4306. The
before runs are in `out/groom/before`.

| prompt | | on s | err cm | strokes | rate /s | cover | pen cm | prop | Tier 1 |
|---|---|---|---|---|---|---|---|---|---|
| brush your teeth | before | 0-3.9 | 2.9-3.0 | 0-1 | 0-0.8 | F | 0.2-0.6 | – | 6/6 |
| | after | 5.0-5.6 | 0.4 (p90 1.1) | 19-23 | 3.8-4.1 | F+L+R | -4.7 | toothbrush | 6/6 |
| comb your hair | before | 1.3-2.5 | 0.2-0.3 (a held scratch_head) | 0 | 0 | R / TR | 1.7-2.6 (34-45% of frames) | – | 6/6 |
| | after | 4.0 | 0.3 (p90 2.3-2.7) | 4 | 1.0 | +77..-97 deg, T+L+R | 0.6-0.8 (≤1%) | comb | 6/6 |
| wash your hands | before | 0-0.9 | 0.8-1.1 | 0-1 | 0-2.2 | – | – | – | 6/6 |
| | after | 4.5-5.2 | 0.6 (p90 1.0) | 12-16 | 2.6-3.1 | P+I+B | – | – | 6/6 |
| wash your face | before | 0-2.4 | 0.3 | 0-1 | 0-0.9 | 11-15 cm up the face | ≤0.8 | – | 6/6 |
| | after | 2.9-3.0 | 1.0 (p90 1.9-2.0) | 2 | 0.68 | 4-13 cm | 0.9-2.0 (≤1%) | – | 6/6 |
| scratch your head | before | 1.3-2.8 | 0.2-0.3 | 1-9 (noise) | 0.4-5.6 | tilt 17-33 | 1.3-4.1 (29-41%) | – | 6/6 |
| | after | 3.2-3.3 | 0.1 (p90 0.3-0.4) | 12-13 | 3.7-4.1 | tilt 10-19 | ≤0.1 | – | 6/6 |
| put on a hat | before | 0 | 34-84 (no hat) | – | – | no hat | – | – | 6/6 |
| | after | 0.8 | 0.7 (p90 3.8-4.0) | – | – | on head | -5.6 | hat | 6/6 |

Every seed of a prompt gets almost the same routine. The staging is deterministic apart from the run's timing and the
side, so the six seeds show that the router's picks don't matter rather than six different takes.

By eye (front and side close-up sheets, `out/groom/sheets/after_*_s4302.png`, `after_*_s4305.png`, and
`out/groom/sheets/re_*.png` / `extra_*.png` for hairbrush, hat off and tie), every one reads as the action:
- **teeth:** the brush is in the mouth and the elbow comes up for the sides. The spit lean is visible.
- **comb:** strokes over the head and down the back, with the comb on the scalp and the free hand on the other side.
- **hands:** rubbing at the waist with the head down.
- **face:** both cupped hands come up to the face with the head bending in, the elbows down in front.
- **scratch:** the fingertips on the side of the scalp, the elbow out and the head tilted.
- **hat:** lifted with both hands on the brim, set on the head, and it stays there.

Before (`out/groom/sheets/before_brush_your_teeth_s4305.png`), brushing was a hand held still at the mouth with no
brush.

## Rough edges

- The face rub is a slow press-and-slide (0.68 episodes/s). There is no water and no visible splash, so it reads as
  "hands over the face" more than "splashing".
- The hand-washing close-up row crops the hands, so the front / side rows show it.
- The comb lift at the end of a stroke goes off the head to the side. On some frames the forearm is close to vertical
  above the head (inside the joint ranges, but a little stiff).
- The hat is a stylised top hat. The `put on a hat` run is short (0.8 s with both hands on the brim) because the
  router gives it one short beat.
- The tie has no hair tie or ponytail prop, so it reads as "hands behind the head, looping".

## Tests

`tests/humanoid/groom.test.ts` checks:
- the words and the look-alikes;
- that `groomRunOf` / `groomPart` cover the run and are off when the staging is off;
- per kind, the stroke count and rate, the coverage, the contact error, the penetration, the prop and that there are
  no Tier-1 hard fails.

It uses the router's picks from the before runs. With `HUMANOID_GROOM=0`, 8 of its 11 tests fail.
