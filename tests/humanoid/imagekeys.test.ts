import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { composePose } from '../../src/humanoid/compile.js';
import { JOINTS, type BodyPart } from '../../src/humanoid/types.js';
import { binsToAngle, answersToParams, jointsToParams, paramQuestions, paramsToJoints, NEUTRAL_PARAMS, armDir } from '../../src/humanoid/imagekeys/bins.js';
import { poseError } from '../../src/humanoid/imagekeys/accuracy.js';
import { faceCamera, fromMediaPipe, landmarksToPoses, ourLandmarks, swapSides, type MpLandmark } from '../../src/humanoid/imagekeys/landmarks.js';
import { assembleClip, heldTarget, type KeySpec } from '../../src/humanoid/imagekeys/assemble.js';
import { hybridJoints } from '../../src/humanoid/imagekeys/extract.js';
import { imageCostFromUsage, buildImageBody } from '../../src/humanoid/imagekeys/images.js';
import { PART_JOINTS } from '../../src/humanoid/poses.js';

const POSES: Partial<Record<BodyPart, string>>[] = [
  {},
  { right_arm: 'wave', spine: 'bow', head: 'look_left' },
  { legs: 'sit', left_arm: 'raise_overhead', right_arm: 'cross_chest' },
  { legs: 'kneel_left', spine: 'twist_left', head: 'look_down', left_arm: 'hand_on_hip' },
];

describe('imagekeys: angle bins -> angle', () => {
  const lin = { bins: [0, 30, 60, 90].map((a) => ({ value: `b${a}`, angle: a, description: '' })) };
  it('one-hot gives the bin angle with confidence 1', () => {
    const r = binsToAngle(lin, [{ value: 'b60', probability: 1 }]);
    expect(r.angle).toBe(60);
    expect(r.confidence).toBeCloseTo(1);
    expect(r.top).toBe('b60');
  });
  it('linear params use the expectation; spread lowers confidence', () => {
    const r = binsToAngle(lin, [{ value: 'b0', probability: 0.5 }, { value: 'b90', probability: 0.5 }]);
    expect(r.angle).toBeCloseTo(45);
    expect(r.confidence).toBeLessThan(0.1);
  });
  it('circular params average on the circle (back + across wraps through 180)', () => {
    const circ = { circular: true, bins: [{ value: 'back', angle: 180, description: '' }, { value: 'back_in', angle: -135, description: '' }] };
    const r = binsToAngle(circ, [{ value: 'back', probability: 0.5 }, { value: 'back_in', probability: 0.5 }]);
    expect(Math.abs(Math.abs(r.angle) - 157.5)).toBeLessThan(0.01);
    expect(r.confidence).toBeGreaterThan(0.9);
  });
  it('missing distribution -> zero confidence default', () => {
    expect(binsToAngle(lin, []).confidence).toBe(0);
  });
  it('answersToParams fills params by path and leaves unanswered ones neutral', () => {
    const { params, confidence } = answersToParams({ torso_lean: [{ value: 'fwd_45', probability: 1 }], left_upper_arm_elevation: [{ value: 'up_180', probability: 1 }] });
    expect(params.spine.lean).toBe(45);
    expect(params.leftArm.upperElev).toBe(180);
    expect(params.rightArm.upperElev).toBe(0);
    expect(confidence.head_yaw).toBe(0);
    expect(paramQuestions().length).toBe(19);
  });
});

describe('imagekeys: params <-> joints', () => {
  it('arm directions: elevation 0 = down, 180 = up, azimuth 90 = out to the own side', () => {
    expect(armDir(0, 0)[1]).toBeCloseTo(-1);
    expect(armDir(180, 0)[1]).toBeCloseTo(1);
    expect(armDir(90, 90)[0]).toBeCloseTo(1);
  });
  it('library poses round-trip through the parametrization within a few degrees', () => {
    for (const p of POSES) {
      const j = composePose(p).joints;
      expect(poseError({ joints: j }, { joints: paramsToJoints(jointsToParams(j)) }).mean).toBeLessThan(1);
    }
  });
  it('neutral params give a standing pose with arms down', () => {
    const e = poseError({ joints: composePose({}).joints }, { joints: paramsToJoints(NEUTRAL_PARAMS) });
    expect(e.mean).toBeLessThan(6);
  });
  it('hybrid keeps body-frame arm directions when the torso leans (arms hanging in a bow stay down)', () => {
    const stand = composePose({}).joints;
    const p = { ...NEUTRAL_PARAMS, spine: { lean: 60, side: 0, twist: 0 } };
    const j = hybridJoints(stand, p);
    const lp = jointsToParams(j);
    expect(lp.leftArm.upperElev).toBeLessThan(15); // still pointing down in the body frame
    expect(j.chest[0] + j.spine[0]).toBeCloseTo(60, 0);
  });
});

describe('imagekeys: landmarks -> pose (via the mocap retargeter)', () => {
  it('our own landmarks round-trip (any facing yaw)', () => {
    for (const p of POSES) {
      const j = composePose(p).joints;
      const root = { x: 0, y: 0, z: 0, yaw: 35 };
      const [est] = landmarksToPoses([ourLandmarks(j, root)]);
      const e = poseError({ joints: j, root }, est);
      expect(e.mean).toBeLessThan(2);
      expect(e.perGroup.upper_arm).toBeLessThan(1);
    }
  });
  it('MediaPipe axes: (x, -y, -z), hand = index/pinky midpoint', () => {
    const w: MpLandmark[] = Array.from({ length: 33 }, (_, i) => ({ x: i, y: 2 * i, z: 3 * i }));
    const l = fromMediaPipe(w);
    expect(l.lShoulder.toArray()).toEqual([11, -22, -33]);
    expect(l.lHand.x).toBeCloseTo((19 + 17) / 2);
    expect(l.rToe.x).toBe(32);
  });
  it('faceCamera flips depth and swaps labels for a back-facing reading, and is a no-op otherwise', () => {
    const j = composePose({ right_arm: 'wave' }).joints;
    const front = ourLandmarks(j);
    expect(faceCamera(front).flipped).toBe(false);
    // the ambiguous reading: mirrored depth with swapped labels (faces away)
    const mirrored = swapSides(Object.fromEntries(Object.entries(front).map(([k, v]) => [k, new Vector3(v.x, v.y, -v.z)])) as unknown as typeof front);
    const fixed = faceCamera(mirrored);
    expect(fixed.flipped).toBe(true);
    const [est] = landmarksToPoses([fixed.landmarks]);
    expect(poseError({ joints: j }, est).mean).toBeLessThan(2);
  });
});

describe('imagekeys: clip assembly', () => {
  const key = (p: Partial<Record<BodyPart, string>>, extra: Partial<KeySpec> = {}): KeySpec => ({ description: '', joints: composePose(p).joints, tempo: 'normal', easing: 'ease_in_out', hold: 'short', cycle: 'none', ...extra });
  it('parts with low change probability hold the previous joints', () => {
    const prev = composePose({ left_arm: 'raise_overhead' }).joints;
    const { joints, held } = heldTarget(prev, key({ right_arm: 'wave' }, { changes: { left_arm: 0.1, right_arm: 0.9 } }));
    expect(held).toEqual(['left_arm']);
    for (const j of PART_JOINTS.left_arm) expect(joints[j]).toEqual(prev[j]);
    expect(joints.r_shoulder).toEqual(composePose({ right_arm: 'wave' }).joints.r_shoulder);
  });
  it('builds a valid clip: rest start, increasing keys, each key pose reached, overlap lag and idle set', () => {
    const { clip, transitions } = assembleClip('test', [key({ spine: 'bow' }, { hold: 'long' }), key({})]);
    expect(clip.keys[0].kind).toBe('rest');
    for (let i = 1; i < clip.keys.length; i++) expect(clip.keys[i].tMs).toBeGreaterThan(clip.keys[i - 1].tMs);
    expect(clip.durationMs).toBe(clip.keys[clip.keys.length - 1].tMs);
    expect(transitions).toHaveLength(2);
    expect(clip.keys.some((k) => k.beatIndex === 0 && k.joints.spine[0] === composePose({ spine: 'bow' }).joints.spine[0])).toBe(true);
    expect(clip.lagMs && Object.keys(clip.lagMs).length).toBeGreaterThan(0);
    expect(clip.idle?.strength).toBeGreaterThan(0);
    for (const k of clip.keys) for (const j of JOINTS) expect(k.joints[j].every(Number.isFinite)).toBe(true);
  });
  it('a wave cycle adds oscillation keys on the right elbow; overshoot adds anticipation + overshoot keys', () => {
    const { clip } = assembleClip('wave', [key({ right_arm: 'wave' }, { cycle: 'wave_right_hand', hold: 'long' })]);
    const elbows = clip.keys.filter((k) => k.role === 'cycle').map((k) => k.joints.r_elbow[0]);
    expect(Math.max(...elbows) - Math.min(...elbows)).toBeGreaterThan(20);
    const { clip: c2 } = assembleClip('pop', [key({ left_arm: 'fist_pump' }, { easing: 'anticipate_overshoot' })]);
    expect(c2.keys.map((k) => k.kind)).toEqual(expect.arrayContaining(['anticipation', 'overshoot']));
  });
});

describe('imagekeys: images API helpers', () => {
  it('cost from usage splits text/image input and image output', () => {
    // measured: gpt-image-2.5-flare edit at low 1024x1536 -> 704 image + 106 text input, 158 image output = $0.0109
    const c = imageCostFromUsage({ input_tokens: 810, input_tokens_details: { image_tokens: 704, text_tokens: 106 }, output_tokens: 158, output_tokens_details: { image_tokens: 158, text_tokens: 0 } });
    expect(c).toBeCloseTo((106 * 5 + 704 * 8 + 158 * 30) / 1e6, 8);
  });
  it('edit bodies carry images as data URLs; generations do not', () => {
    expect(buildImageBody({ model: 'm', prompt: 'p' }).images).toBeUndefined();
    const b = buildImageBody({ model: 'm', prompt: 'p', images: [Buffer.from('x')] }) as { images: { image_url: string }[] };
    expect(b.images[0].image_url.startsWith('data:image/png;base64,')).toBe(true);
  });
});
