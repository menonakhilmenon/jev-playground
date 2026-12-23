# Floor exercises and weight lifting (gym.ts)

`src/humanoid/gym.ts` stages these prompts for the whole clip:

- Floor work: "do push-ups", "do 10 push-ups", "do knee push-ups", "do sit-ups", "do crunches", "hold a plank" and
  "do burpees".
- Lifts: "lift weights", "do bicep curls", "do shoulder presses", "deadlift a barbell", "do barbell squats" and
  "bench press". The lifts carry a dumbbell or barbell prop (props.ts `GYM_PROPS`).

`HUMANOID_GYM=0` gives the old behaviour. With it set, the 48 before-runs recompile byte-identical to HEAD. No mocap
is used: every pose is solved from geometry on fall.ts's body model (`solveBody`).

## Why it broke (audit 2026-12-23f; UI-path runs seeds 4701-4706, `out/gym/before`)

The router has no floor-exercise or lifting poses, so it picked the nearest standing ones:

- **Push-ups:**
  - lean_forward or squat with reach_forward arms, or a card such as "performs three push-up-like presses".
  - A standing forward bend or a squat with the arms hanging. It never reaches a plank and does 0 reps.
  - "do 10 push-ups" gave 0/10.
- **Sit-ups:**
  - sit or lean_back with cross_chest arms.
  - It sits on the floor or stands leaning back. It never lies down, curls once at most, and goes into the floor in
    2/6 runs.
- **Plank:** kneel_left with reach_forward arms. A kneel with the arms out, never a plank.
- **Burpees:**
  - squat and jump_tuck beats. A squat and a hop, never a plank.
  - One run is anatomically impossible.
- **Lift weights:**
  - raise_overhead and crouch. One hooray with no load and no prop.
  - The curls were beckon arms: the elbow reached 89-115 deg, at most one cycle, no dumbbell.
- **Deadlift:** a crouch and a stand. No bar, and the hands drift 30-40 cm.

## What it does

### Words (`gymOf`, on the prompt)

- Push-ups:
  - "push-ups", "pushups" and "press-ups".
  - "push up" as two words only after "do", "a", a number or a similar word, and not before an object. So "push up
    the price" is left alone.
  - Knee push-ups: "knee push-ups", "push-ups on your knees" or "modified push-ups".
- Sit-ups and crunches:
  - "sit-ups" and "crunches".
  - "crossed" or "on your chest" gives the arms crossed on the chest. Otherwise the hands go behind the head.
- Plank: "hold / do / get into a (forearm) plank" or "planking".
- Burpees: "burpees".
- Curls: "bicep / dumbbell / hammer curls". "alternating" (in the prompt or the script) alternates the arms.
- Press: "shoulder / overhead / military press".
- Deadlift: "deadlift".
- Barbell squat: "barbell / back squats".
- Bench: "bench press".
- Plain lifting: "lift weights", "weightlifting", "pump iron", "lift dumbbells".
- Counts: the number before the noun ("10 push-ups", "five sit-ups", "3 reps").
- Left alone: "a weight off my shoulders", "push up the price", "lift someone's spirits", "walk the plank", "crunch
  the numbers", "sit up straight", "press the button", "curl your hair", "squat down to pick up a coin".

### Run and pipeline

- **Run.** Every beat of the clip, like the swim and the hop, starting from the standing rest after the lead-in.
- **Keys.** Dense keys are played raw in a real-motion window. The upper body blends in from the lead-in over 300 ms.
- **Beats.** The reps are shared out over the beats in order.
- **Self-correct.** Every part is kept (`gymPart`).
- **Judge.** The compile writes `clip.gym` (the floor and air windows, the reps, the bar line and the load). The judge
  uses it as follows:
  - `feet_grounded` and `foot_sliding` skip the floor windows (lying, plank, bench) and the burpee flights.
  - `balance` skips them too, along with the burpee and the deadlift's hinge down to the bar and back up.
  - `balance` counts a lifted barbell's mass (0.8 x the body's) at the hands.

### Movements

#### Push-ups

- **Get down.** Squat, hands to the floor, step back one foot at a time to a plank on the toes.
- **The plank.**
  - The body is one straight line from head to heel (deviation 0).
  - The toes take the pivot.
  - The hands are under the shoulders, a little wide and a little toward the feet, fingers turned out 25 deg.
- **The rep.**
  - Lower until the chest is 9 cm off the floor (found by bisection on the trunk's clearance).
  - At the bottom the elbows go up and back about 45 deg from the body. The swivel is searched for the elbow nearest
    that direction and blended from behind the straight arm at the top.
  - Timing: down 850 ms, a 120 ms pause, up 750 ms (1.2-2 s a rep).
- **The count.** The prompt's count is exact. Ten reps shorten the getting down and up to 0.72x and run about 16 s
  (see the rough edges).
- **Get up.** Step in, squat, stand.
- **Knee push-ups.** The knees are the pivot, with the shins raised 52 deg.

#### Sit-ups and crunches

- **Lie down.** Squat, sit down, lie back with the arms along the body.
- **The hands.** They come up through a goalpost (upper arms out, forearms toward the head), so they never swing
  through the body. They rest behind the head: palms on the head's sides, elbows wide. When crossed, they rest on the
  chest.
- **The curl.**
  - Lie supine, knees bent, feet flat.
  - The chest curls first (up to 40 deg), then the pelvis.
  - A sit-up curls to vertical (the trunk peaks at 84 deg over the floor); a crunch curls to about 30 deg.
  - Timing: up 900 ms, down 800 ms (crunch 700 / 650).
- **Get up.** Hands to the floor, rock forward into a squat, stand.

#### Plank

- A forearm plank on the toes, held 7-8.5 s.
- A 7.5 Hz shake of 3 mm, a slow 1.8 cm sag and recover, and a breath.

#### Burpees

- Squat, hands down, a jump back to a plank, and one push-up.
- Jump the feet in, then rise into a jump with the arms overhead (a ballistic flight) and land soft.
- 3-4 reps.

#### Lifts

- **Curls.**
  - A dumbbell in each hand, from the start of the clip.
  - The elbows stay pinned at the sides. The forearm flexes from 8 to 140 deg, supinating as it comes up (palm forward
    when hanging).
  - Timing: up 1150 ms (slower, with a grind), down 950 ms.
  - Both arms together, or alternating.
- **Press.**
  - Rack at the shoulders, then press to an overhead lockout (up 1300 ms, down 1050 ms).
  - A breath and a trunk brace before each rep.
- **Lift weights.** Three curls, then two presses, with a breath between.
- **Deadlift.**
  - A barbell (2 m, 45 cm plates) rests on the floor 7 cm in front of the shins.
  - Hinge down to it, grip it, take a breath and brace.
  - The bar travels a vertical line close to the shins and thighs. The hinge is the one nearest a preferred profile
    that keeps the bar clear of the legs, the feet planted and the hips under standing height.
  - Tall at lockout. Lower under control, 3-4 reps, then release.
- **Barbell squat.**
  - The bar sits on the upper back, taken from a rack. It is only drawn while held.
  - The elbows are down and back under it (searched swivel).
  - The squat is about 40 cm deep with the knees out, 3-4 reps.
- **Bench.**
  - Lie on chair.ts's bench, turned along the body.
  - The bar goes from the lower chest to a lockout over the shoulders. The arc starts slow at the bottom, the chest is
    braced, and there is a breath at the top.

## Numbers (`scripts/gym-metrics.ts`; UI-path runs seeds 4701-4706, `out/gym/before` vs `out/gym/after`)

The script defines each column in its header. "plank" is the time in a plank, "angle" the body-line angle over the
floor, "line" the deviation from straight, "chest" the chest-to-floor gap at the bottom, and "flare" the elbows'
angle from the body.

| prompt | before | after |
|---|---|---|
| do push-ups | 0 s plank, 0 reps, standing / squatting | 10.3-10.8 s plank, angle 9.5-9.7, line 0, chest 9 cm, flare 45, 6-7 reps |
| do 10 push-ups | 0/10 | 10/10 in 6/6, chest 9 cm, flare 45 (15.8-16.4 s) |
| do sit-ups | 0-1 curls, never lying, floor penetration in 2/6 | 5-6 reps, curl to 84 deg, hands behind the head |
| hold a plank | 0 s plank (a kneel) | 9.3-9.4 s forearm plank, angle 5.5, line 0.3-0.8 |
| do burpees | 0 planks, one run impossible | 3-4 reps, each squat > plank > push-up > jump |
| lift weights | one hooray, no prop | 3 curls + 2 presses, dumbbells held 96-98% |
| do bicep curls | 0-1 curls, elbow 89-115, no prop | 4-6 curls, elbow 6-139, dumbbells held 96-98% |
| deadlift a barbell | no bar, hands drift 30-40 cm | 3-4 reps, bar path spread 0.3 cm, grip drift 1.2 cm |

Tier 1: 45/48 before, 48/48 after.
