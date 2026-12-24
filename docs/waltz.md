# The waltz (mlb.ts waltzProg)

"waltz with a partner", "dance a waltz", "waltz", "do the waltz", "a viennese waltz" and "ballroom dance" are
staged for the whole clip by `src/humanoid/mlb.ts` (kind `waltz`, the same plumbing as the macarena: compile.ts
`mlbSegment`, `clip.mlb`, checks.ts `hopAt`, selfcorrect.ts `mlbPart`). The dancer takes the leader's part; the
partner is implied (no second body, no prop).

Look-alikes are left alone: "waltz in late", "waltz through the exam", "waltz into the room" (and "waltz in / out /
past / off ..."), "waltzing matilda", "listen to a waltz", "play a waltz on the piano", "waltz music".

## Why

In audit 1223g the waltz was "mostly fine: a held partner frame with stepping and 0.3 m travel; no partner, turning
is hard to see". In the before runs (`out/waltz/before`, seeds 6301-6306, "waltz with a partner" and "dance a
waltz") the planner's beats gave 2-8 steps over 6-12 s at no steady tempo (16-214 BPM between landings), no box step
on any seed, the frame held 0-4.2 s (the left hand 10-14 cm under the eyes, the hands wobbling 5-6 cm in the chest's
frame when held), turns of 9-301 deg with no rhythm, and one seed failed smoothness.

## What is staged

The tempo is 85-90 BPM in 3/4, picked by seed (a bar is 2.0-2.1 s). Each step lands on its count; the foot is off
the floor for the half count before.

- **The frame** (from 0.3 s to the first count). The left hand is raised to about eye height (1 cm under the eyes),
  out to the side and a little forward, the palm forward and the fingers up, as if holding the partner's right hand.
  The right hand is in front of the chest at the height of the partner's left shoulder blade, the palm toward the
  chest and the fingers across. The elbow swivels are searched once on the rest body for the highest elbow (`swUp`),
  so both elbows stay at shoulder height and out. Both goals ride on the chest, so the frame does not wobble against
  the trunk (0 cm). The head turns 16 deg left and tips up a little, over the partner's right shoulder.
- **Bars 1-2, the box.** L forward, R side, L close; R back, L side, R close (0.30 m forward-back, 0.28 m across).
- **Bars 3-4, natural turns.** L back turning right, R side, L close; R forward turning right, L side, R close. Each
  step turns 45 deg (135 a bar) and the body travels along the line of dance (0.28 / 0.15 / 0.03 m a bar).
- **Bar 5, the underarm turn.** The left hand goes up over the head and circles once (the partner turning under it),
  the right hand comes off the back and opens to the side, and three steps in place turn the last 90 deg (360 over
  the clip, ending facing front). The right foot closes.
- **The bow.** The right hand to the waist, the left hand out low to the side, the trunk 30 deg over and back up; the
  hands down.

Rise and fall every bar: down on 1 (the pelvis 3.4 cm under standing, the knees flexed), rising through 2 to 3 onto
the balls of the feet (1.6 cm above standing: door.ts raises the heels when the hips are out of reach), lowering at the
end of 3 as the next step goes. The pelvis follows the weight foot (0.3 of the way to it) and the trunk sways 4 deg
to a side each bar. The heading is the mean of the feet's headings; a foot turns only in the air.

The clip runs 13.5-14.6 s. `clip.mlb` (kind `waltz`) carries the bpm, the counts, the bars' downbeats, the steps
`[foot, figure, t0, t1]`, the headings after each turning bar (-135, -270, -360) and the phases (hold, box, turn,
underarm, bow). Its one `dyn` window (the first step to the last) is a moving support for the judge: three steps a
bar, one foot in the air half of every count. Before and after it (taking the frame, the bow) the balance is judged.

## Switches

- `HUMANOID_WALTZ=0` gives the old clips, byte-identical. With it on, only waltz prompts change.

## Measuring

`scripts/waltz-metrics.ts` (all on the posed body, so the before runs read the same way):

- the steps (landings) and their median interval (BPM);
- box steps (6 landings with little turn, the feet back where they started, the pelvis covering 18 cm both ways);
- the 3/4 ratio (the pelvis's low points' spacing over the step interval: 3 = one low a bar);
- the rise and fall (the pelvis height's range per bar);
- the frame: the time held, the left palm against the eyes, the elbows against the shoulders, the hands' wobble in
  the chest's frame;
- the total and net turn, the pelvis's path;
- for the macarena: the length, the timing check and the palms' contact (mlb-metrics.ts);
- the judge's hard checks, smoothness and timing.

```
npx tsx scripts/waltz-metrics.ts out/waltz/{before,after}/*.json
```

## Rough edges

- No partner is drawn; the hands hold the shape of one.
- The natural turns are a simplified geometry: each foot lands in its rest stance under a centre moved along the line
  of dance and turned 45 deg, so the feet never cross or pivot on the floor (the judge would see a pivot as a slide).
- The underarm turn's raised arm is nearly straight.
- The step count reads 15 of 16: the last close for the bow moves under 8 cm.
