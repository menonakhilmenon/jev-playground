// Pose calibration (docs/gen-bench.md "Pose calibration"): the library's trunk and head poses re-split between their
// joints the way real people carry them, fitted to aggregate posture statistics of the motionlib takes (174 retargeted
// CMU / Bandai takes, standing frames only). No mocap frames are stored here: only the fitted coefficients below.
//
// The library authors a forward bend in the spine and chest joints only, over a level pelvis (bow: spine 42 / chest
// 12, the pelvis 0): it folds at the waist above straight, vertical legs. Real standing bends carry about half of the
// trunk's pitch in the pelvis (median pelvis / spine / chest by the trunk's summed pitch: 20-30 deg 11 / 6 / 6, 30-45 deg
// 21 / 8 / 8, past 45 deg 30 / 12 / 18; the 'bows' segments' deepest tenth 34 / 12 / 14). Chest-led curls ('tired',
// 'sad': pelvis 0-6, spine 11-12, chest 17-25) carry little in the pelvis, and so does the proud chest ('proud',
// 'confident': -3 to -8, the pelvis level). The head's flexion, tilt and turn sit more in the neck than the library
// puts them (real neck share 0.54-0.65 looking down, 0.6-0.67 tilting, 0.54-0.6 turning; library 0.39, 0.36, 0.46).
//
// The calibration is linear in the keyed joint values and keeps their sum (the trunk's summed pitch, i.e. the chest's
// and head's orientation, and how deep a bow goes, stay as authored): it applies the same to a library pose, a
// self-correct custom pose, an in-between and a cycle, with no corners. The coefficients are a least-squares fit to
// per-pose targets set from the real statistics above (weights 3 bow / lean_forward / hunch, 2 slump, 1 lean_back /
// proud_chest; jut_forward kept as authored):
//
//   pose          authored spine / chest   target pelvis / spine / chest   fit
//   bow           42 / 12                  28 / 12 / 14                    28.2 / 12.4 / 13.4
//   lean_forward  14 / 10                  11 /  6 /  7                     8.4 /  5.9 /  9.7
//   hunch         24 / 29                  12 / 15 / 26                    12.4 / 13.7 / 26.9
//   slump          5 / 20                   0 /  5 / 20                     0.2 /  7.0 / 17.8
//   lean_back    -12 / -10                -11 / -6 / -5                    -6.9 / -5.5 / -9.5
//   proud_chest   -5 / -14                  0 / -5 / -14                   -1.2 / -5.2 / -12.5

/** Trunk pitch: pelvis = PELVIS[0] spine + PELVIS[1] chest; spine' = SPINE[0] spine + SPINE[1] chest; chest' = the rest. */
export const TRUNK_CAL = { pelvis: [0.72, -0.17], spine: [0.21, 0.3] } as const;
/** Head, per Euler axis (0 pitch, 1 turn, 2 tilt): neck' = (1 - g) neck + b head, head' = g neck + (1 - b) head. */
export const HEAD_CAL: Record<0 | 1 | 2, { g: number; b: number }> = {
  0: { g: -0.185, b: 0.228 }, // look_down 14 / 22 -> 21.6 / 14.4, look_up -15 / -25 -> -23.5 / -16.5, jut_forward 26 / -22 kept
  1: { g: 0, b: 0.17 }, // look_left 30 / 35 -> 36 / 29
  2: { g: 0, b: 0.39 }, // tilt_right 10 / 18 -> 17 / 11
};

/** Hips travel back (m) per radian of calibrated pelvis pitch (real standing takes: the hips stay over the feet to a
 *  pelvis pitch of ~40 deg, -0.025 m/rad over all frames; 0.05 keeps a little counterweight). */
export const POSE_CAL_BACK_M = 0.05;

/** Calibrated [pelvis, spine, chest] pitch for a keyed [spine, chest] pitch (deg); the sum is kept. */
export function calTrunk(spine: number, chest: number): [number, number, number] {
  const p = TRUNK_CAL.pelvis[0] * spine + TRUNK_CAL.pelvis[1] * chest;
  const s = TRUNK_CAL.spine[0] * spine + TRUNK_CAL.spine[1] * chest;
  return [p, s, spine + chest - p - s];
}

/** Calibrated [neck, head] on one Euler axis for a keyed [neck, head] (deg); the sum is kept. */
export function calHead(axis: 0 | 1 | 2, neck: number, head: number): [number, number] {
  const { g, b } = HEAD_CAL[axis];
  const n = (1 - g) * neck + b * head;
  return [n, neck + head - n];
}

export type PoseCalMode = 1 | 'trunk' | 'head';
/** HUMANOID_POSE_CAL (read when the clip is compiled): '1' trunk and head, 'trunk' / 'head' one of them, '0' or unset off. */
export function poseCalMode(): PoseCalMode | undefined {
  const v = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_POSE_CAL;
  return v === '1' ? 1 : v === 'trunk' || v === 'head' ? v : undefined;
}
export const calTrunkOn = (m: PoseCalMode | undefined): boolean => m === 1 || m === 'trunk';
export const calHeadOn = (m: PoseCalMode | undefined): boolean => m === 1 || m === 'head';
