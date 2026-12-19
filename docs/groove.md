# Measured dance groove from AIST++

The dance footwork (`src/humanoid/anatomy/footwork.ts`) used to be shaped entirely by hand: a dip kernel that bottoms
out just after each event, and a weight shift that leaves 0.6 count before the next event and arrives on it. This pass
measures how real dancers bounce and shift their weight on the beat, from the AIST++ 3D keypoints, and lets a card's
footwork take the measured curves (`footwork.groove`). The hand path stays available for A/B.

Data: **AIST++** 3D keypoints (`keypoints3d_optim`, COCO-17, 60 fps), annotations **CC BY 4.0** (Google LLC).
Li, Yang, Ross, Kanazawa, *AI Choreographer: Music Conditioned 3D Dance Generation with AIST++*, ICCV 2021; AIST Dance
Video Database: Tsuchida, Fukayama, Hamasaki, Goto, ISMIR 2019. The keypoints stay in `out/mocap-raw/aistpp/` (not
committed; download in `scripts/critic-dance-stats.ts`) and are read with the non-executing pickle walker
(`src/humanoid/critic/pklarrays.ts`). Only phase-binned aggregate curves and percentiles are committed
(`data/dance/aist-groove.json`) plus the derived templates (`src/humanoid/anatomy/groove-data.ts`). AIST Dance DB terms
apply to the database itself: research and demo use; a commercial build needs an AIST licence.

## Extraction (`scripts/aist-groove.ts`)

    npx tsx scripts/aist-groove.ts [--aist out/mocap-raw/aistpp/x/keypoints3d] [--out data/dance/aist-groove.json]
         [--ts src/humanoid/anatomy/groove-data.ts]

- **Split by dancer.** Templates come from dancers d01-d15 only; d16-d30 are measured the same way and stored as the
  held-out reference. AIST++ gives every genre its own three dancers, so the split is also a genre split: the
  templates cover street jazz (JS), break (BR), ballet jazz (JB), pop (PO) and lock (LO); the held-out set covers LA
  hip-hop, house, middle hip-hop, waack and krump. 704 sequences on each side.
- **Tempo.** The music id encodes the BPM (`m<GG>k`: 80 + 10k; house 110 + 5k). Beat phase = t x BPM / 60 from the
  first frame (the music and the keypoints start together). Check: the bounce locks to that grid (the beat-frequency
  amplitude is 2-5x its value at a ±7 % detuned tempo), and the freestyle sequences of one genre bottom out at the same
  phase across six different tempos (house freestyle: circular R 0.95-0.99 within each of the six musics, bottom at 0.22-0.25 count after the beat in all six; house basic: 0.27-0.36), which a wrong tempo
  table or an offset start would scatter.
- **Measures** (`src/humanoid/critic/groovefeat.ts`, the same code measures our clips):
  - pelvis = hip midpoint; height minus its 2-count moving average, binned at 24 per count;
  - lateral shift = hip midpoint minus ankle midpoint along the dancer's left, minus a 4-count moving average, binned
    over 2 counts and rotated by whole counts so count 1 is the left side;
  - knee flexion (both knees, detrended); the free ankle's rise above its floor.
  Per sequence: the beat-locked depth (range of the binned curve), the phase where it bottoms, the median per-count
  range ("raw", includes the non-periodic motion), the lateral range, and the weight transfer's centre and 10-90 % rise.
- **Grooving sequences.** Basic moves of one genre bounce at different phases (down and up grooves), so plain means
  flatten. Templates use the sequences whose bounce locks to the grid (lock ratio >= 2: 377 of 704): each curve is
  normalised, aligned at its own bottom, the per-bin median taken, then placed at the genre's bottom phase (circular
  mean weighted by the locked amplitude). The drop shape is smoothed to 3 harmonics; the 2-count shift to odd harmonics
  1 and 3, from which the transfer's centre and length come.

## Templates and the held-out reference

Medians over the grooving sequences (AIST leg length ~0.71 m; ours 0.82 m, templates scale by leg length):

| set | dip (locked) | bottom (counts after beat) | lateral range (locked) | transfer centre | transfer 10-90 % | knee range |
|---|---|---|---|---|---|---|
| template d01-15, all five genres | 4.2 cm | +0.07 | 5.1 cm | +0.07 | 0.60 count | 16.6° |
| template lock (LO) | 3.6 cm | -0.02 | 3.8 cm | +0.12 | 0.41 | 16.7° |
| template pop (PO) | 1.5 cm | -0.26 | 2.7 cm | +0.06 | 0.62 | 14.5° |
| template break (BR) | 6.7 cm | +0.12 | 8.6 cm | +0.13 | 0.67 | 23.3° |
| **held-out d16-30, all** | 6.4 cm | +0.22 | 4.7 cm | -0.09 | 0.54 | 22.3° |
| held-out house | 8.9 cm | +0.31 | 5.5 cm | -0.18 | 0.47 | 28.9° |
| YMCA hand footwork (before) | 5.0 cm | +0.12 | 10.0 cm | **-0.29** | **0.41** | 29.2° |

The clearest difference is the weight shift's timing: real dancers move the weight *through* the beat (the transfer
is centred within a tenth of a count of it and takes about 0.55-0.6 count), our hand footwork completes it *by* the
beat (centred 0.29 count early, 0.41 count long, then holds).

## The footwork option

`footwork.groove: '<key>'` (`all`, `LO`, `PO`, `BR`, `JS`, `JB`) in a card's dance block (`anchor/card.ts` keeps known
keys only), with `footwork.grooveParts: 'both' | 'bounce' | 'shift'` (default both):

- **bounce**: each event owns one count of the measured curve, from the top before it to the top after it
  (`grooveKernel`); the windows tile into the periodic curve and start and end at the top with zero slope, so accented,
  soft and final events change one window without a seam. Replaces `dipKernel`.
- **shift**: every change of weight side is a smoothstep of the template's length centred at the template's transfer
  centre after the event (the last one, back to centre, finishes by the end). Replaces the "arrive on the event" shift.
- Amplitudes: the card's `dip` / `shift` when set, else the template's (scaled to our legs).
- Heel pops stay procedural (COCO-17 has no toes or foot orientation). They still only rise as far as the pelvis is
  over the weight foot (`dance/run.ts`), so a shift that is still travelling trims them (YMCA ankle excursion
  3.7 -> 2.7 cm).

`scripts/groove-metrics.ts [--recompile] [--footwork '{json}'] [--save dir] [--ref LO] <run.json...>` measures our
clips with the same code and prints them next to the held-out and template rows.

## Which parts help (pilots: the same 8 YMCA decisions recompiled, astra after vs before)

Every variant was compiled from the same decisions (HEAD 6b6747f's UI runs, Critic off), so only the footwork differs:

| variant | astra W/T/L | ease | weight | not_stiff | combined |
|---|---|---|---|---|---|
| lock, template amplitudes (dip 4.1 cm, shift ±2.2 cm) | 0/0/8 | 7/1/0 | 0/0/8 | 0/0/8 | 0.465 -> 0.439 |
| all genres, template amplitudes (4.7 cm, ±3.0 cm) | 0/1/7 | 8/0/0 | 0/0/8 | 0/0/8 | 0.466 -> 0.457 |
| lock, card amplitudes (bounce + shift measured) | 0/2/6 | 0/4/4 | 0/1/7 | 0/1/7 | 0.465 -> 0.448 |
| all genres, measured bounce only | 0/0/8 | 0/0/8 | 0/1/7 | 0/3/5 | 0.462 -> 0.474 |
| break, template amplitudes (7.4 cm, card shift) + shift | 0/0/8 | 0/0/8 | 0/3/5 | 2/6/0 | 0.463 -> 0.473 |
| break, measured bounce (7.5 cm) | 0/0/8 | 0/0/8 | 0/0/8 | 0/8/0 | 0.466 -> 0.490 |
| lock, measured shift only | 5/2/1 | 7/1/0 | 0/7/1 | 0/6/2 | 0.466 -> 0.456 |
| **all genres, measured shift only** (shipped) | **4/3/1** | **8/0/0** | 0/6/2 | 0/4/4 | 0.464 -> 0.484 |

- **The real amplitudes lose.** Real dancers of these genres bounce and sway less than the YMCA card (beat-locked dip
  3.6-4.2 cm vs 5 cm; lateral 3.8-5.1 cm vs 10 cm). Smaller reads as more eased but loses weight and not_stiff on every
  pair. (Their *raw* per-count motion is larger, 7 cm and 14 cm, but it is not periodic.)
- **The measured bounce shape loses too.** With the card's depth, the real curve (bottom +0.06 count, top at the 'and',
  near-sinusoidal) raised the letter changes' peak wrist speed 2.7 -> 4.2 m/s (the hands, partly held against the
  bounce, take the pelvis's faster rise) and ease went to the hand profile on all 8.
- **The measured weight-shift timing wins.** Moving the weight through the beat (centred +0.07 count, 10-90 % in
  0.6 count) instead of completing it before the beat and holding wins ease on every pair, keeps the arms' peaks
  (2.8 m/s), and raises the combined judge.

So the cards take only the shift: `groove: "all", grooveParts: "shift"` with their own `dip` / `shift` amplitudes.

## Result (shipped: YMCA and floss)

`data/anchor/cards/ymca.json` and `floss.json` (both `L R` weight shifts) get `groove: "all", grooveParts: "shift"`.
Gangnam (a hop-step gallop, nothing like it in the template genres), macarena, chicken and twist (`B` pulses, no weight
shift) are unchanged. Fresh UI-path runs (`structural-runs.ts`, before = HEAD 6b6747f, after = this tree; same seeds,
new scripts each side), astra after vs before:

| dance | Critic | astra W/T/L | combined before -> after |
|---|---|---|---|
| YMCA | off (8) | 4/3/1 | 0.466 -> 0.486 |
| YMCA | fast (3) | 2/1/0 | 0.464 -> 0.474 |
| floss | off (8) | 4/2/2 | 0.392 -> 0.413 |
| floss | fast (3) | 1/1/1 | 0.389 -> 0.415 |
| macarena (engine unchanged) | off / fast | 3/1/4, 1/0/2 | 0.359 -> 0.358, 0.360 -> 0.368 |
| Gangnam (engine unchanged) | off / fast | 0/7/1, 2/1/0 | 0.441 -> 0.436, 0.445 -> 0.439 |
| **all 44 pairs** | | **17/16/11 (+6)** | 0.415 -> 0.424 |

By criterion, the changed dances (22 pairs): ease 16/3/3 (YMCA 10/1/0; the bounce pass had lost it on 11 of 11),
not_mechanical 14/4/4, natural 10/7/5, weight 4/13/5, not_stiff 4/12/6, overlap 3/13/6. Macarena and Gangnam compile
their saved decisions to identical clips with either engine, so their pairs are script noise (weight 6/12/4, not_stiff
3/15/4 on those 22): the weight and not_stiff slips are within it. Tier 1 hard fails 0 on all 88 clips.

Groove measures (YMCA, 8 Critic-off runs, medians; held-out = AIST++ d16-d30, grooving sequences):

| measure | before | after | held-out d16-30 | template d01-15 (all) |
|---|---|---|---|---|
| pelvis dip, beat-locked | 5.0 cm | 5.0 cm | 6.4 cm | 4.2 cm |
| dip bottom (counts after the beat) | +0.12 | +0.12 | +0.22 | +0.07 |
| lateral shift, beat-locked range | 10.0 cm | 9.2 cm | 4.7 cm (raw 14.5) | 5.1 cm |
| weight transfer centre | -0.29 | **+0.08** | -0.09 | +0.07 |
| weight transfer 10-90 % | 0.41 count | **0.60** | 0.54 | 0.60 |
| knee flexion range | 29.2° | 27.9° | 22.3° | 16.6° |

Floss: transfer centre -0.33 -> 0.00, 10-90 % 0.42 -> 0.64 count, lateral range 5.5 -> 4.4 cm.

Guards: YMCA letters and claps unchanged (`ymca-metrics.ts`: Y V 66-67°, M tip 0.038 m, C same side, A tip gap
0.030 m, 4 claps with count gaps ≤ 0.01 m and 0.29 m open, no crossing; letter faults 0; `ymca-joints.ts` no
violations); `structural-regress.ts` 18/18 clips identical (acting and the saved dance decisions, which carry their own
card copy); eval20 realism 0.574 (unchanged: no eval20 prompt uses these cards); 759 tests pass.

## Known limits

- **Pops (fixed).** The measured shift raised YMCA's pops 15.1 -> 19.2 /s (heel pop landing mid-transfer, reach clamp
  at the top of the rise). The heel pop is now timed off the transfer and the reach limit is soft: 15.5 /s, free-leg
  pops 5.5 -> 3.0 /s (docs/dance.md "Heel pop on the measured shift"). The bounce's top in both legs is fixed with a
  smooth periodic dip (`smoothDipKernel`): 11.1 /s, weight-leg pops 5.1 -> 0.2 /s (docs/dance.md "Smooth top of the
  bounce"). Most of the rest is the heel landing in the free leg.
- **Only the shift timing is used.** The measured bounce shape and the real amplitudes lost (see the pilots). Most
  likely the bounce interacts with the hand-held letter poses; a version that decouples the arms from the pelvis's
  rise might let the measured curve through.
- **Template genres.** Dancers d01-d15 dance street jazz, break, ballet jazz, pop and lock; house and hip-hop, the
  bounciest grooves, are only in the held-out half. Bottom-phase consensus inside a genre is weak (circular R 0.1-0.5)
  because basic moves mix down and up grooves.
- **Critic overlap.** The motion critic's AIST++ statistics (`data/critic/dance-stats.json`, `scripts/critic-dance-stats.ts`)
  use all 30 dancers, including d01-d15. The critic does not score the groove features measured here (shift timing),
  but a strictly independent critic would rebuild those statistics from d16-d30 only (not done; judges frozen).
- Saved decisions carry their own card copy, so only new decisions get the groove.
