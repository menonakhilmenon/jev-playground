# Hand tasks at a desk, a table or a counter (table.ts)

`src/humanoid/table.ts` stages these prompts for the whole clip:

- Typing: "type on a keyboard", "work at your computer" (with a mouse episode), "use the laptop", "answer emails".
- Cooking: "cook stirring a pot", "stir the soup", "cook on the stove".
- Eating: "eat with a fork", "have dinner"; soup with a spoon ("eat soup", "eat cereal with a spoon").
- Drinking: "drink from a cup", "sip a hot coffee" (a mug in both hands, blown on first), "drink a glass of water"
  (a glass, gulped).
- Writing: "write a letter", "write with a pen", "take notes", "sign the paper" (a signature).

The props are in props.ts. The furniture is `TABLE_PROPS`, drawn by `seatObject`: a desk with a keyboard, a mouse and
a monitor, a writing desk with paper, a dining table with a plate (and a bowl for soup), and a stove counter with a
pot. The things in the hand are `TABLE_HAND`: a fork, a knife, a spoon, a wooden ladle, a pen, a cup, a mug and a glass.

`HUMANOID_TABLE=0` gives the old behaviour. With it set, the 36 before-runs recompile byte-identical to HEAD. No mocap
is used: every pose is solved from geometry. Seated tasks use chair.ts's body model (`chairPose` / `seatedParams`).
Standing tasks use the rest legs with a spine / chest lean.

## Why it broke (audit 2026-12-23g; UI-path runs seeds 4801-4806, `out/table/before`)

The router has no desk, table or counter poses, so it picked the nearest standing ones:

- **Typing:** look_down and lean_forward with reach_forward arms. The figure stands bent forward, the arms held out at
  chest height, with no desk, no keyboard and no keystrokes (0% seated, 0.7-1.7 wrist reversals/s).
- **Stirring:** a custom reach card with cross_chest. One arm held out still, no pot, no spoon, 0.03-0.14 turns/s.
- **Eating:** a single custom "lift a forkful" card. Standing, no plate, no fork, 0 contacts at the mouth.
- **Drinking / coffee:** hand_to_mouth with look_down. The fingertips stop 2.4-25 cm from the lips (5-6 cm for the coffee). The head is down, not
  back. There is no cup, and in 1 of 12 runs only does the hand reach the mouth (head pitch 0.4 deg).

The clips are short, 3.2-7 s, and every run passed Tier-1: the checks ask whether a clip is possible, not whether it
reads as the task.

## What it does

### Words (`tableOf`, on the prompt)

- Typing:
  - "type" (not "type of", "blood type", "prototype"), "keyboard", "work / sit at the computer / desk / laptop", "use
    a computer", "code on", "answer / write emails".
  - "work", "computer", "browse", "mouse" or "click" adds a mouse episode.
- Writing:
  - "write a letter / a note / notes / on paper / in a notebook / down", "with a pen / pencil", "take notes".
  - "sign the paper / document / contract / form / check", "sign your name" (a signature).
  - "write an email" or "on the computer" types instead.
- Eating: "eat", "ate", "dine", "have dinner / lunch / breakfast", "fork". Soup, cereal, broth, stew, porridge or
  "with a spoon" is the spoon and the bowl.
- Drinking:
  - "drink", "sip", "gulp", "chug", "swig", "coffee", "tea".
  - The vessel: a glass for water, juice, milk, soda, beer or wine; a mug for hot, coffee, tea, cocoa or steaming;
    else a cup.
  - Gulps (a long drink): "a glass of water", gulp, chug, thirsty, "in one go".
- Stirring: "stir", "cook", "simmer", "sauté", "on the stove". "cook" alone with eating words is the meal.
- The hand: "left hand" or "with your left" works with the left. Otherwise the right.
- Left alone:
  - "type of person", "cook up a plan", "eat your words", "drink in the view", "stir up trouble", "cook the books",
    "what's eating you", "drink to that".
  - Moving or standing prompts (walk, run, jump, dance, stand up, "standing"). Standing typing is never staged.
  - A "sit down, then ..." sequence that chair.ts stages.

### Run and pipeline

- **Run.** Every beat of the clip, like the gym and the hop. The clip is played raw in a real window (joints 'all').
- **Compile.** compile.ts `tableSegment`:
  - pushes the keys;
  - adds a seat (the desk / table / stove prop) except for drinking;
  - adds the held things and a `table` record `{kind, side, t0, t1, taps?, mouth?}`.
  - Seated tasks start down (the clip starts in the chair); standing ones blend in from the rest over 550 ms.
- **Precedence.** After the robot / swim / hop / ball / greet / gym runs. It excludes the instrument, tool, chair,
  acro, fall, stair, groom, look, clap and box stagings and the dance.
- **Face windows.** The table beats' arms are set to 'rest' so that compile's hand_to_mouth face contact does not
  re-solve the arm at the end (the mug used to vanish).
- **Self-correct** keeps every part (`tablePart`).

### Hands and grips

- Each frame the working hand is solved first, then the other hand against it (the mug's second hand, the handle).
- `byDir` builds a goal from an effector point on the held thing (the fork's tines, the ladle's bowl, the cup's rim)
  and the direction the thing should point.
- `bestGrip` searches, once per hold, a roll about the thing's axis × the elbow's swivel, and for the mouth goals a
  cone of axis tilts (up to 30-40 deg). The cost:
  - the miss (also at the points the same grip has to reach later: the blow's grip has to reach the taste);
  - the wrist and elbow clear of the judge's torso capsule;
  - the elbow below the wrist and below the shoulder, not flared out or in.
- Holds that share a grip are named `move@grip` (the taste shares the blow's, the way back shares the way out), so a
  move never blends between two very different arm branches.
- The solved arm is clamped to the rig's joint boxes, as the compiled keys are.
- The wrist carries on from the previous frame (`wrist0`) unless a fresh solve lands clearly closer.

### The tasks

- **Typing.** Seated at the desk (lean 14 deg), the hands on the home rows, the forearms near horizontal.
  - Keystrokes at 6.2-8 /s in 1.2-2.8 s bursts with 0.35-1.1 s pauses, alternating hands, a 7 mm dip each.
  - The eyes on the monitor, glancing at the keys every 2.5-4.5 s for 0.5-0.8 s.
  - With the mouse: the right hand goes to the mouse for ~1.7 s and moves it.
- **Writing.** Seated, the pen on the paper, small loops at 4.2 Hz along 13 cm lines with a return. Signing is one
  bigger, faster flourish.
- **Eating.** Seated at the plate, 3-5 bites:
  - down to the plate, a cut with the knife in the other hand, a scoop, up to the mouth with the head coming forward
    a little, a bite, back down, a chew;
  - soup: the spoon dipped in the bowl and sipped.
- **Drinking.**
  - The cup from chest height to the lips, the head back (~21 deg measured), the cup tilting, 2-3 sips.
  - A hot mug: both hands, a blow first.
  - A glass of water: a long tilting gulp, the head back ~26 deg.
- **Stirring.** Standing at the stove (lean 11 deg), the other hand on the pot's handle, the ladle's bowl circling
  in the pot at 1 rev/s on a 5.5 cm circle, the eyes in the pot.
  - In a clip of 8 s or more, one taste: out of the pot, up in front of the chin, a blow, the bowl to the lips, a
    small nod, and back by the way it came.

## Results (fresh UI-path runs, seeds 4801-4806, `out/table/after`; `scripts/table-metrics.ts`)

| prompt | before | after |
|---|---|---|
| type on a keyboard | standing, arms out, 0% seated, no keyboard | 100% seated, hands 3.0 cm from the keys, 4.1-5.7 reversals/s over the clip (bursts at 6-8), eyes on the monitor 79-88% |
| work at your computer | the same | as typing, with the mouse; eyes on the monitor 92-94% |
| cook stirring a pot | one arm held out, 0.03-0.14 turns/s, no pot | the ladle in the pot 59-62% of the clip, radius 5.4-5.5 cm, 0.82-0.90 rev/s in the pot, one taste |
| eat with a fork | standing, 0 mouth contacts | 100% seated, 3-4 fork-to-mouth contacts and bites |
| drink from a cup | the fingertips 2.4-25 cm off the lips, head down, no cup | 2-3 sips, the rim 0.8 cm off the lips, head back 19.6-21.7 deg |
| sip a hot coffee | the same | the mug in both hands, 2 sips, rim 0.7-0.8 cm, head back 20.4-21.7 deg |

36/36 pass every Tier-1 hard check, before and after.

## Tests and tools

- `tests/humanoid/table.test.ts`: the words and look-alikes, the run, and per task (from the router's seed-4801
  picks) seated typing with the hands on the keys and taps, the ladle circling in the pot, the fork to the mouth, the
  sip with the head back, plus Tier-1. They fail with `HUMANOID_TABLE=0`.
- `scripts/table-metrics.ts <runs...> [--recompile <dir>] [--json]`: seated share, hand-to-keyboard distance, tap
  rate, gaze on the monitor, stir radius / rate / in the pot, mouth contacts and bites, head pitch at the sip, the
  rim at the lips, Tier-1.

The `game` kind (video games with a controller, seated on a gaming sofa facing a TV) is covered in docs/twohand.md.

## Rough edges

- The sip's raise from chest height swings the right elbow out to the side for a few frames in some seeds.
- At the sip the cup elbow is high and out, with the mug's second hand under it. It reads as drinking but is not the
  tucked elbow of a careful sip.
- The ladle's bowl stops ~2 cm short of the lips at the taste. The bowl's rim is at the lips; the bowl's centre is
  what is measured.
- The tap rate counts reversals over the whole clip, pauses and glances included, so it reads below the 6-8 /s of the
  bursts.
- Writing and soup are staged but were not part of the UI-path runs.
