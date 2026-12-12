import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { BvhParseError, bvhFk, bvhRestFk, deadJoints, jointIndex, parseBvh, type Bvh } from '../../src/humanoid/mocap/bvh.js';
import {
  BANDAI_MAP, CMU_MAP, boneCorrespondence, detectSkeletonMap, retargetBvh, sourcePointOurs, type SkeletonMap,
} from '../../src/humanoid/mocap/retarget.js';
import { boneDirections, directionDistance, motionStats } from '../../src/humanoid/mocap/stats.js';
import { ANKLE_HEIGHT, contactPoints, fk, fkFull } from '../../src/humanoid/skeleton.js';
import { JOINTS, type HumanoidClip } from '../../src/humanoid/types.js';
import { sampleTrace } from '../../src/humanoid/sample.js';

// ---------------------------------------------------------------------------------------------------------------
// Tiny inline BVH
// ---------------------------------------------------------------------------------------------------------------

const TINY = `HIERARCHY
ROOT root
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT a
  {
    OFFSET 0 10 0
    CHANNELS 3 Xrotation Yrotation Zrotation
    End Site
    {
      OFFSET 0 5 0
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.5
1 2 3 0 0 0 0 0 0
0 0 0 90 0 0 0 0 0
`;

describe('parseBvh', () => {
  it('parses hierarchy, channels, end sites and frames', () => {
    const b = parseBvh(TINY);
    expect(b.joints.map((j) => j.name)).toEqual(['root', 'a']);
    expect(b.joints[1].parent).toBe(0);
    expect(b.joints[0].channels).toEqual(['Xposition', 'Yposition', 'Zposition', 'Zrotation', 'Xrotation', 'Yrotation']);
    expect(b.joints[1].channelStart).toBe(6);
    expect(b.joints[1].endSite).toEqual([0, 5, 0]);
    expect(b.channelCount).toBe(9);
    expect(b.frames).toHaveLength(2);
    expect(b.frameTime).toBe(0.5);
  });

  it('runs forward kinematics with root translation and rotation', () => {
    const b = parseBvh(TINY);
    const f0 = bvhFk(b, 0);
    expect(f0.pos[1].toArray()).toEqual([1, 12, 3]);
    expect(f0.end[1]!.toArray()).toEqual([1, 17, 3]);
    // Frame 1: root Zrotation 90 deg turns +Y into -X.
    const f1 = bvhFk(b, 1);
    expect(f1.pos[1].x).toBeCloseTo(-10, 6);
    expect(f1.pos[1].y).toBeCloseTo(0, 6);
    expect(f1.end[1]!.x).toBeCloseTo(-15, 6);
  });

  it('composes rotation channels in the listed order (intrinsic)', () => {
    const mk = (order: string, vals: string) => parseBvh(`HIERARCHY
ROOT r
{
  OFFSET 0 0 0
  CHANNELS 2 ${order}
  End Site
  {
    OFFSET 0 1 0
  }
}
MOTION
Frames: 1
Frame Time: 0.1
${vals}
`);
    // R = Rx(90) * Rz(90): (0,1,0) -Rz-> (-1,0,0) -Rx-> (-1,0,0)
    const xz = bvhFk(mk('Xrotation Zrotation', '90 90'), 0).end[0]!;
    expect(xz.x).toBeCloseTo(-1, 6);
    expect(xz.y).toBeCloseTo(0, 6);
    expect(xz.z).toBeCloseTo(0, 6);
    // R = Rz(90) * Rx(90): (0,1,0) -Rx-> (0,0,1) -Rz-> (0,0,1)
    const zx = bvhFk(mk('Zrotation Xrotation', '90 90'), 0).end[0]!;
    expect(zx.z).toBeCloseTo(1, 6);
  });

  it('detects replace vs additive position channels on child joints', () => {
    const mk = (childPos: string) => parseBvh(`HIERARCHY
ROOT r
{
  OFFSET 0 0 0
  CHANNELS 3 Xposition Yposition Zposition
  JOINT c
  {
    OFFSET 0 10 0
    CHANNELS 3 Xposition Yposition Zposition
    End Site
    {
      OFFSET 0 1 0
    }
  }
}
MOTION
Frames: 1
Frame Time: 0.1
0 0 0 ${childPos}
`);
    const rep = mk('0 10 0');
    expect(rep.positionMode).toBe('replace');
    expect(bvhFk(rep, 0).pos[1].y).toBeCloseTo(10, 6);
    const add = mk('0 0.5 0');
    expect(add.positionMode).toBe('add');
    expect(bvhFk(add, 0).pos[1].y).toBeCloseTo(10.5, 6);
  });

  it('rejects malformed input with a line number and never evaluates text', () => {
    expect(() => parseBvh('HIERARCHY\nROOT r\n{\n OFFSET 0 0 x\n}\nMOTION\nFrames: 0\nFrame Time: 1\n')).toThrow(BvhParseError);
    expect(() => parseBvh('HIERARCHY\nROOT r\n{\n OFFSET 0 0 0\n CHANNELS 1 Wrotation\n}\nMOTION\n')).toThrow(/unknown channel/);
    expect(() => parseBvh('nothing here')).toThrow(/MOTION/);
    expect(() => parseBvh(TINY.replace('1 2 3 0 0 0 0 0 0', '1 2 3'))).toThrow(/expected 9/);
    expect(() => parseBvh(TINY.replace('0 0 0 90 0 0 0 0 0', 'process.exit() 0 0 0 0 0 0 0 0'))).toThrow(/not a number/);
  });

  it('flags limbs whose channels are all zero', () => {
    const b = parseBvh(TINY.replace('0 0 0 90 0 0 0 0 0', '0 0 0 90 0 0 0 0 0\n0 0 0 45 0 0 0 0 0').replace('Frames: 2', 'Frames: 3'));
    expect(deadJoints(b)).toEqual(['a']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Synthetic human with our proportions (cm), CMU-like naming, configurable rest arm pose
// ---------------------------------------------------------------------------------------------------------------

const ORDER = 'Zrotation Xrotation Yrotation';

function humanBvh(arms: 'down' | 'tpose', frames: number[][]): string {
  const j = (name: string, off: number[], body: string, end?: number[]) =>
    `JOINT ${name}\n{\nOFFSET ${off.join(' ')}\nCHANNELS 3 ${ORDER}\n${body}${end ? `End Site\n{\nOFFSET ${end.join(' ')}\n}\n` : ''}}\n`;
  const arm = (s: 'L' | 'R', sx: number) =>
    arms === 'down'
      ? j(`${s}Arm`, [18.5 * sx, 18, -1], j(`${s}ForeArm`, [0, -29, 0], j(`${s}Hand`, [0, -25.5, 0], '', [0, -8, 0])))
      : j(`${s}Arm`, [18.5 * sx, 18, -1], j(`${s}ForeArm`, [29 * sx, 0, 0], j(`${s}Hand`, [25.5 * sx, 0, 0], '', [8 * sx, 0, 0])));
  const leg = (s: 'L' | 'R', sx: number) => j(`${s}UpLeg`, [9.5 * sx, -5, 0], j(`${s}Leg`, [0, -42, 0], j(`${s}Foot`, [0, -40, 0], j(`${s}Toe`, [0, -7, 12], '', [0, 0, 5]))));
  const hier =
    `HIERARCHY\nROOT Hips\n{\nOFFSET 0 0 0\nCHANNELS 6 Xposition Yposition Zposition ${ORDER}\n` +
    j('Spine', [0, 10, 0], j('Chest', [0, 20, 0], j('Neck', [0, 22, 0], j('Head', [0, 8, 0], '', [0, 20, 0])) + arm('L', 1) + arm('R', -1))) +
    leg('L', 1) + leg('R', -1) + '}\n';
  return `${hier}MOTION\nFrames: ${frames.length}\nFrame Time: 0.0333333\n${frames.map((f) => f.join(' ')).join('\n')}\n`;
}

const SYN_MAP: SkeletonMap = {
  name: 'synthetic',
  points: {
    pelvis: 'Hips', headTop: 'Head/end',
    lShoulder: 'LArm', lElbow: 'LForeArm', lWrist: 'LHand', lHand: 'LHand/end',
    rShoulder: 'RArm', rElbow: 'RForeArm', rWrist: 'RHand', rHand: 'RHand/end',
    lHip: 'LUpLeg', lKnee: 'LLeg', lAnkle: 'LFoot', lToe: 'LToe',
    rHip: 'RUpLeg', rKnee: 'RLeg', rAnkle: 'RFoot', rToe: 'RToe',
  },
  torso: { hips: ['Hips', 'Spine'], spine: ['Spine', 'Chest'], chest: ['Chest', 'Neck'], neck: ['Neck', 'Head'], head: ['Head', 'Head/end'] },
  headJoint: 'Head',
};

const N_CH = 6 + 3 * 18; // 18 non-root joints with 3 channels
function restRow(): number[] {
  const r = new Array(N_CH).fill(0);
  r[1] = 95; // hips height (cm): ankles 8 cm above the floor, toes on it
  return r;
}

/** Channel index of a joint's first rotation channel (Z, X, Y order). */
function chan(b: Bvh, name: string): number {
  const j = b.joints[jointIndex(b, name)];
  return j.channelStart + (j.parent < 0 ? 3 : 0);
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

describe('retargetBvh', () => {
  it('maps a source standing in our bind pose onto (near) identity rotations', () => {
    const bvh = parseBvh(humanBvh('down', [restRow(), restRow(), restRow()]));
    const { clip, info } = retargetBvh(bvh, { map: SYN_MAP });
    expect(info.scale).toBeCloseTo(0.0101, 4); // floor = toe end site 1 cm above the sole
    const k = clip.keys[0];
    for (const j of JOINTS) for (const v of k.joints[j]) expect(Math.abs(v), `${j} ${k.joints[j]}`).toBeLessThan(1.5);
    expect(k.root.x).toBeCloseTo(0, 4);
    expect(k.root.z).toBeCloseTo(0, 4);
    expect(k.root.yaw).toBeCloseTo(0, 3);
    expect(Math.abs(k.root.y)).toBeLessThan(0.01);
  });

  it('handles a T-pose rest: arms come out abducted ~90 deg, everything else at rest', () => {
    const bvh = parseBvh(humanBvh('tpose', [restRow(), restRow()]));
    const k = retargetBvh(bvh, { map: SYN_MAP }).clip.keys[0];
    const w = fk(k.joints, k.root);
    // Left arm points to the character's left (+X), right arm to -X, at shoulder height.
    expect(w.l_wrist[0] - w.l_shoulder[0]).toBeGreaterThan(0.5);
    expect(w.r_wrist[0] - w.r_shoulder[0]).toBeLessThan(-0.5);
    expect(Math.abs(w.l_wrist[1] - w.l_shoulder[1])).toBeLessThan(0.02);
    for (const j of ['hips', 'spine', 'chest', 'neck', 'head', 'l_hip', 'l_knee', 'r_hip', 'r_knee', 'l_ankle', 'r_ankle'] as const) {
      for (const v of k.joints[j]) expect(Math.abs(v), j).toBeLessThan(1.5);
    }
  });

  it('copies bone directions from random source frames within a few degrees', () => {
    const r = rng(7);
    const frames: number[][] = [restRow()];
    const b0 = parseBvh(humanBvh('down', [restRow()]));
    const rnd = (a: number) => (r() * 2 - 1) * a;
    for (let f = 0; f < 12; f++) {
      const row = restRow();
      row[0] = rnd(20);
      row[2] = rnd(20);
      row[1] = 95 + rnd(3);
      row[3] = rnd(10); row[4] = rnd(10); row[5] = rnd(180); // root Z X Y
      for (const name of ['Spine', 'Chest', 'Neck', 'Head']) [0, 1, 2].forEach((i) => (row[chan(b0, name) + i] = rnd(15)));
      for (const s of ['L', 'R']) {
        [0, 1, 2].forEach((i) => (row[chan(b0, `${s}Arm`) + i] = rnd(80)));
        row[chan(b0, `${s}ForeArm`) + 1] = -20 - r() * 100; // elbow flex about X
        [0, 1, 2].forEach((i) => (row[chan(b0, `${s}Hand`) + i] = rnd(30)));
        row[chan(b0, `${s}UpLeg`) + 1] = rnd(40);
        row[chan(b0, `${s}UpLeg`)] = rnd(15);
        row[chan(b0, `${s}Leg`) + 1] = 10 + r() * 80; // knee flex
        row[chan(b0, `${s}Foot`) + 1] = rnd(20);
      }
      frames.push(row);
    }
    const bvh = parseBvh(humanBvh('down', frames));
    const { clip, info } = retargetBvh(bvh, { map: SYN_MAP, refFrame: 0 });
    let worst = 0;
    for (let f = 1; f < frames.length; f++) {
      const key = clip.keys.find((k) => Math.abs(k.tMs - f * 33.3333) < 1)!;
      const w = fk(key.joints, key.root);
      for (const b of boneCorrespondence(SYN_MAP)) {
        const src = sourcePointOurs(bvh, info, b.to, f).sub(sourcePointOurs(bvh, info, b.from, f)).normalize();
        const ours = new Vector3(...w[b.child]).sub(new Vector3(...w[b.parent])).normalize();
        worst = Math.max(worst, (src.angleTo(ours) * 180) / Math.PI);
      }
      // Hips land on the source pelvis (horizontal) after scaling.
      const pel = sourcePointOurs(bvh, info, 'Hips', f);
      expect(Math.hypot(w.hips[0] - pel.x, w.hips[2] - pel.z)).toBeLessThan(1e-3);
    }
    expect(worst).toBeLessThan(3);
    // Elbows and knees stay pure hinges within the joint's sign convention.
    for (const k of clip.keys) {
      for (const s of ['l', 'r'] as const) {
        expect(k.joints[`${s}_elbow`][1]).toBe(0);
        expect(k.joints[`${s}_knee`][2]).toBe(0);
      }
    }
  });

  it('turns the source facing into root yaw and normalizes the start to yaw 0', () => {
    const rows = [0, 30, 60, 90].map((yaw) => {
      const r = restRow();
      r[5] = yaw; // root Y rotation
      return r;
    });
    const bvh = parseBvh(humanBvh('down', rows));
    const { clip } = retargetBvh(bvh, { map: SYN_MAP, fps: 30 });
    const yaws = clip.keys.map((k) => k.root.yaw);
    expect(yaws[0]).toBeCloseTo(0, 1);
    expect(yaws[yaws.length - 1]).toBeCloseTo(90, 0);
    const raw = retargetBvh(bvh, { map: SYN_MAP, normalize: false }).clip.keys;
    expect(raw[raw.length - 1].root.yaw).toBeCloseTo(90, 0);
  });

  it('keeps feet on the floor for a standing clip with sway, and lifts the root for a jump', () => {
    const rows: number[][] = [];
    for (let i = 0; i < 40; i++) {
      const r = restRow();
      r[0] = 2 * Math.sin(i / 5); // sway 2 cm
      r[5] = 5 * Math.sin(i / 7);
      rows.push(r);
    }
    for (let i = 0; i < 10; i++) {
      const r = restRow();
      r[1] = 95 + 30 * Math.sin((Math.PI * i) / 9); // 30 cm jump
      rows.push(r);
    }
    const bvh = parseBvh(humanBvh('down', rows));
    const { clip } = retargetBvh(bvh, { map: SYN_MAP });
    for (const k of clip.keys.filter((k) => k.tMs < 1300)) {
      const w = fk(k.joints, k.root);
      expect(Math.min(w.l_ankle[1], w.r_ankle[1])).toBeGreaterThan(ANKLE_HEIGHT - 0.02);
      expect(Math.min(w.l_ankle[1], w.r_ankle[1])).toBeLessThan(ANKLE_HEIGHT + 0.02);
      const low = Math.min(...contactPoints(fkFull(k.joints, k.root)).map((p) => p.y - p.minY));
      expect(Math.abs(low)).toBeLessThan(0.01);
    }
    const peak = Math.max(...clip.keys.map((k) => k.root.y));
    expect(peak).toBeGreaterThan(0.25); // 30 cm minus the noise deadband
  });

  it('beat indices follow segments or fixed windows', () => {
    const bvh = parseBvh(humanBvh('down', Array.from({ length: 61 }, restRow)));
    const seg = retargetBvh(bvh, { map: SYN_MAP, segments: [{ startMs: 0 }, { startMs: 1000 }] }).clip;
    expect(seg.keys.find((k) => k.tMs === 900)!.beatIndex).toBe(0);
    expect(seg.keys.find((k) => k.tMs === 1000)!.beatIndex).toBe(1);
    const win = retargetBvh(bvh, { map: SYN_MAP, segmentMs: 500 }).clip;
    expect(win.keys[win.keys.length - 1].beatIndex).toBe(4);
    expect(win.keys.every((k) => k.kind === 'pose' && k.easing === 'linear')).toBe(true);
  });

  it('detects the Bandai and CMU naming schemes', () => {
    const named = (map: SkeletonMap) => {
      const names = [...new Set([...Object.values(map.points), ...Object.values(map.torso).flat(), map.headJoint].map((p) => p.split('/')[0]))];
      return { joints: names.map((name) => ({ name })) } as unknown as Bvh;
    };
    expect(detectSkeletonMap(named(BANDAI_MAP))?.name).toBe('bandai');
    expect(detectSkeletonMap(named(CMU_MAP))?.name).toBe('cmu');
  });
});

describe('committed mocap examples', () => {
  for (const id of ['bandai_bye_happy', 'cmu_143_18_sit_getup']) {
    it(`${id}: feet on the floor at the start, no joint below it, valid clip`, () => {
      const clip = JSON.parse(readFileSync(`data/mocap/examples/${id}.json`, 'utf8')) as HumanoidClip;
      expect(clip.keys[0].tMs).toBe(0);
      expect(clip.durationMs).toBeLessThanOrEqual(6000);
      const w0 = fk(clip.keys[0].joints, clip.keys[0].root);
      expect(Math.min(w0.l_ankle[1], w0.r_ankle[1])).toBeCloseTo(ANKLE_HEIGHT, 1);
      const tr = sampleTrace(clip, 60);
      for (const s of tr.samples) for (const j of JOINTS) expect(s.world[j][1]).toBeGreaterThan(-0.02);
      const st = motionStats(tr);
      expect(st.limbSpeed.p95).toBeGreaterThan(0.2);
    });
  }
});

describe('stats', () => {
  it('bone-direction distance is yaw invariant and zero for identical poses', () => {
    const j = Object.fromEntries(JOINTS.map((n) => [n, [0, 0, 0]])) as Record<(typeof JOINTS)[number], [number, number, number]>;
    j.l_shoulder = [0, 0, 60];
    const a = boneDirections(fk(j, { x: 0, y: 0, z: 0, yaw: 0 }), 0);
    const b = boneDirections(fk(j, { x: 1, y: 0, z: 2, yaw: 70 }), 70);
    expect(directionDistance(a, b)).toBeLessThan(1e-6);
    j.l_shoulder = [0, 0, 0];
    const c = boneDirections(fk(j, { x: 0, y: 0, z: 0, yaw: 0 }), 0);
    expect(directionDistance(a, c)).toBeGreaterThan(1);
  });

  it('rest FK of a parsed file matches its offsets', () => {
    const bvh = parseBvh(humanBvh('down', [restRow()]));
    const p = bvhRestFk(bvh);
    expect(p.pos[jointIndex(bvh, 'LFoot')].y).toBeCloseTo(-5 - 42 - 40, 6);
  });
});
