# Kicks

A beat whose legs pose is a kick (one hip flexed > 50 deg, its foot 25 cm+ above the standing foot: `kickSide` in
`src/humanoid/compile.ts`) is now staged as a real kick (`planKick`), not a pose held in the air.

## Why the leg used to freeze

Audit 2026-12-22b ("kick a ball" s1101/s1103). The cause was in the engine, not in the decisions, self-correct or a
real-motion segment. `kick_right` was compiled like any other pose: move into it (a 4 deg "anticipation"), overshoot,
then hold it for the beat's hold (the script's `holdS`, here "long", ~500 ms+). A return to rest (`returnState`) only
relaxes the upper body ("legs never move"), and the final settle holds the last pose. So a kick in the last beat kept
the leg straight out to the end of the clip, 1.4-2.3 s. When another beat followed, the leg still hung for 0.4-1.9 s
before it slowly moved back. There was no back-swing, no follow-through and no step down.

## Staging (`planKick`, `KICK_PHASES`)

Times are ms after the wind-up's end (the back-swing peak). The wind-up is 50% of the beat's move time, clamped to
260-420 ms.

| phase | t | kicking leg | support leg / upper body |
|---|---|---|---|
| back-swing | 0 | hip +12 (extended), knee 50, toe pointed | support knee softens to 12-25; arms counter wind-up (-0.12) |
| chamber | 170 | thigh forward (-18), shank lags (knee 78) | upper body 55% to the kick pose |
| contact | 250 | foot low (hip -38, knee 28) | kick pose |
| peak | 360 | hip = pose - 8 (follow-through), knee straight | kick pose (the beat's key moment: role `apex`) |
| hang | 460 | hip = pose + 4 | |
| retract | 640 | hip half way down, knee folds back to 55 | upper body relaxes 35% of the way back |
| down | 860 | the stance's leg, foot planted | |

- The leg channels are monotone cubics (C1, no overshoot). Whole joints follow quaternion paths.
- The support foot stays flat on the floor. The kicking foot never drops below it, and it keeps 4 cm of clearance
  mid-kick (`KICK_CLEAR_M`).
- The hold after the foot is down is capped at 300 ms (`KICK_HOLD_MAX_MS`).
- A kick can start from a crouch or a custom stance (both feet down, pelvis ≥ 0.65 m: `canKickFrom`). It rises out of
  that stance and lands standing. Kicks are not staged from sitting, kneeling or a squat.
- `HUMANOID_KICK=0` (`KICK_STAGING.physical = false`) restores the old staging.

## Calibration (aggregate only)

The real kicks in the library:
- CMU 143_24, right and left front kicks (mocap.cs.cmu.edu; the database was created with funding from NSF
  EIA-0196217)
- Bandai kick_normal (CC BY-NC 4.0)

Measured with `scripts/kick-metrics.ts`, these show:
- **Wind-up:** hip back-swing +10-18 deg (or a knee chamber of +40-55 deg) 230-470 ms before the hip's peak.
- **Peak:** hip 61-136 deg.
- **Foot:** peak speed 7.4-10.6 m/s; up 420-730 ms; down 220-350 ms after the peak.

The staged kicks measure:
- **Wind-up:** +12 deg back-swing, knee 78, 370 ms lead.
- **Peak:** hip 86 deg.
- **Foot:** peak speed ~9.8 m/s; down ~220 ms after the peak.
- **Frozen in the air:** 0 ms.

## Tools

- `npx tsx scripts/kick-metrics.ts <run.json>... [--recompile <dir>]`: per kick, `airMs`, `frozenMs` (foot > 10 cm up
  and its ankle < 0.25 m/s), `endsUp`, `footV`, `hipPk`, `windup`, `kneeCk`, `leadMs`, `downMs`.
- `scripts/run-sheet.ts ... --apex 650` draws the frames around the first apex key (a jump's top, a kick's peak).
