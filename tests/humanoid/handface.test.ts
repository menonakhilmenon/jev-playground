// Hand-to-face contact (docs/handface.md): face-touch poses land the hand ON the face of the beat's actual head pose
// (face-reach.ts touchFace / addFaceContact / applyFaceWindows), the head leans into the hand, and the routing knows the
// new face poses (hand_to_mouth, hand_on_chin, hand_to_forehead, scratch_head).
import { afterEach, describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { composePose } from '../../src/humanoid/compile.js';
import { FACE_TOUCH, measureTouch } from '../../src/humanoid/face.js';
import { FACE_CONTACT, touchFace } from '../../src/humanoid/face-reach.js';
import { maxViolation } from '../../src/humanoid/anatomy/feasible.js';
import { POSE_LIBRARY, getPose } from '../../src/humanoid/poses.js';
import { TOUCH_POSES } from '../../src/humanoid/judge/checks.js';
import { engineBinding } from '../../src/humanoid/engine-bound.js';
import { keepsContact } from '../../src/humanoid/anchor/stage.js';
import { buildOptionSets, rulesBeatDecision } from '../../src/humanoid/direct/index.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const Z = { x: 0, y: 0, z: 0, yaw: 0 };
const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 1, ...extra,
} as BeatDecision);
const decision = (beats: BeatDecision[]): SequenceDecision => ({
  prompt: 'hand to face', plan: { prompt: 'hand to face', beats: beats.map((b) => ({ index: b.beatIndex, phrase: 'x' })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

/** Hold of beat b's arm (its arrival key to its last key before the return), as [t0, t1]. */
function hold(clip: ReturnType<typeof compileClip>, b: number): [number, number] {
  const ks = clip.keys.filter((k) => k.beatIndex === b);
  const i0 = ks.findIndex((k) => k.kind === 'pose' && !k.role);
  let i1 = i0;
  while (i1 + 1 < ks.length && ks[i1 + 1].role !== 'return') i1++;
  const lag = Math.max(0, ...Object.values(clip.lagMs ?? {}));
  return [ks[i0].tMs + lag, ks[i1].tMs + lag];
}
function holdStats(clip: ReturnType<typeof compileClip>, b: number, side: 'l' | 'r', pose: string) {
  const [t0, t1] = hold(clip, b);
  const ds: number[] = [];
  let pen = -Infinity;
  for (let t = t0; t <= t1; t += 25) {
    const s = sampleClip(clip, t);
    const m = measureTouch(s.joints, s.root, side, FACE_TOUCH[pose]);
    ds.push(m.dist);
    pen = Math.max(pen, m.pen);
  }
  return { dist: Math.max(...ds), pen };
}

afterEach(() => { FACE_CONTACT.enabled = true; });

describe('face-touch solve (touchFace)', () => {
  const bodies: Partial<Record<BodyPart, string>>[] = [
    {},
    { spine: 'slump', head: 'look_down' },
    { spine: 'lean_back', head: 'look_up' },
    { spine: 'twist_left', head: 'tilt_right' },
  ];
  for (const pose of Object.keys(FACE_TOUCH)) {
    it(`${pose}: the hand lands on its face point for any head / trunk pose, both arms, feasibly`, () => {
      for (const body of bodies) {
        for (const side of ['l', 'r'] as const) {
          const { joints } = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...body, [side === 'l' ? 'left_arm' : 'right_arm']: pose });
          const r = touchFace(joints, side, pose)!;
          const m = measureTouch(r.joints, Z, side, FACE_TOUCH[pose]);
          expect(m.err, `${pose} ${side} ${JSON.stringify(body)}`).toBeLessThan(0.025); // ~0 except a far-side ear on a twisted, tilted head (2 cm)
          expect(m.pen, `${pose} ${side} ${JSON.stringify(body)}`).toBeLessThan(0.025); // the palm is 1.5 cm thick
          const arm = Object.fromEntries((['shoulder', 'elbow', 'wrist'] as const).map((j) => [`${side}_${j}`, r.joints[`${side}_${j}`]]));
          expect(maxViolation(arm)).toBeLessThan(1);
        }
      }
    });
  }

  it('the head leans into the hand (a facepalm drops the head; a hand on the chin tilts it toward the hand)', () => {
    const { joints } = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'hand_to_forehead', legs: 'stand' });
    const r = touchFace(joints, 'r', 'hand_to_forehead')!;
    expect(r.joints.head[0] + r.joints.neck[0]).toBeGreaterThan(10);
    const c = touchFace(composePose({ head: 'neutral', spine: 'upright', left_arm: 'hand_on_chin', right_arm: 'rest', legs: 'stand' }).joints, 'l', 'hand_on_chin')!;
    expect(c.joints.head[2] + c.joints.neck[2]).toBeLessThan(-3); // roll toward the left shoulder (tilt_left is -Z)
  });
});

describe('face touches in compiled clips', () => {
  it('a hand over the mouth on a slumped, head-down beat stays on the mouth through the hold (all layers); the old FK pose hovered', () => {
    const d = decision([beat(0, { spine: 'slump', head: 'look_down', right_arm: 'hand_to_mouth' }), beat(1, { right_arm: 'rest' })]);
    const on = holdStats(compileClip(d), 0, 'r', 'hand_to_mouth');
    expect(on.dist).toBeLessThan(0.03);
    expect(on.pen).toBeLessThan(0.02);
    FACE_CONTACT.enabled = false;
    const off = holdStats(compileClip(d), 0, 'r', 'hand_to_mouth');
    expect(off.dist).toBeGreaterThan(0.04); // the joint-angle pose alone misses the face of a slumped, head-down body
  });

  it('cover_face on a head looking up (a yawn) still covers the face; salute meets the brow of a proud chest', () => {
    const a = holdStats(compileClip(decision([beat(0, { spine: 'lean_back', head: 'look_up', left_arm: 'cover_face' })])), 0, 'l', 'cover_face');
    expect(a.dist).toBeLessThan(0.03);
    const b = holdStats(compileClip(decision([beat(0, { spine: 'proud_chest', right_arm: 'salute' })])), 0, 'r', 'salute');
    expect(b.dist).toBeLessThan(0.03);
  });

  it('both hands over the face land side by side, not into each other', () => {
    const clip = compileClip(decision([beat(0, { head: 'look_down', left_arm: 'cover_face', right_arm: 'cover_face' })]));
    const [t0, t1] = hold(clip, 0);
    const s = sampleClip(clip, (t0 + t1) / 2);
    for (const side of ['l', 'r'] as const) expect(measureTouch(s.joints, s.root, side, FACE_TOUCH.cover_face).dist).toBeLessThan(0.06);
  });

  it('after a return to rest the arm stays down (the settle key is not pulled back to the face)', () => {
    const clip = compileClip(decision([beat(0, { right_arm: 'hand_to_mouth' }, { returnToRest: true } as Partial<BeatDecision>)]));
    const last = clip.keys[clip.keys.length - 1];
    const m = measureTouch(last.joints, last.root, 'r', FACE_TOUCH.hand_to_mouth);
    expect(m.dist).toBeGreaterThan(0.3);
    const end = sampleClip(clip, clip.durationMs);
    expect(measureTouch(end.joints, end.root, 'r', FACE_TOUCH.hand_to_mouth).dist).toBeGreaterThan(0.3);
  });

  it('scratch_head keeps the fingertips on the scalp while the hand rocks', () => {
    const clip = compileClip(decision([beat(0, { head: 'tilt_right', right_arm: 'scratch_head' })]));
    const st = holdStats(clip, 0, 'r', 'scratch_head');
    expect(st.dist).toBeLessThan(0.03);
    const [t0, t1] = hold(clip, 0);
    const w = [] as number[];
    for (let t = t0; t <= t1; t += 25) w.push(sampleClip(clip, t).joints.r_wrist[0]);
    expect(Math.max(...w) - Math.min(...w)).toBeGreaterThan(8);
  });
});

describe('face poses in the library and the routing', () => {
  it('the new face poses exist on both arms, are engine-bound (self-correct keeps them), and exempt from limb_through_body', () => {
    for (const n of ['hand_to_mouth', 'hand_on_chin', 'hand_to_forehead', 'scratch_head']) {
      expect(getPose('left_arm', n)).toBeDefined();
      expect(getPose('right_arm', n)).toBeDefined();
      expect((TOUCH_POSES as readonly string[]).includes(n)).toBe(true);
      expect(engineBinding(beat(0, { right_arm: n }), 'right_arm')).toBe(n === 'scratch_head' ? 'oscillation' : 'contact');
    }
  });

  it('rules route mouth / chin / forehead / scratch prompts to the matching face pose', () => {
    const sets = buildOptionSets(POSE_LIBRARY);
    const applyRules = (t: string) => rulesBeatDecision(t, 0, sets);
    expect(applyRules('yawns behind the right hand').poses.right_arm).toBe('hand_to_mouth');
    expect(applyRules('gasp and cover your mouth').poses.right_arm).toBe('hand_to_mouth');
    expect(applyRules('facepalm').poses.right_arm).toBe('hand_to_forehead');
    expect(applyRules('rests the chin on the left hand').poses.left_arm).toBe('hand_on_chin');
    expect(applyRules('scratches the head').poses.right_arm).toBe('scratch_head');
    // a raise on the way to a face touch does not override it (the LLM's beat phrases read "raises a hand to ...")
    expect(applyRules('raises a hand to the mouth and blows a kiss toward the viewer').poses.right_arm).toBe('hand_to_mouth');
    expect(applyRules('raises the right hand to the forehead and bows into the palm').poses.right_arm).toBe('hand_to_forehead');
    expect(applyRules('raises the right arm overhead').poses.right_arm).toBe('raise_overhead');
  });

  it('anchor cards keep a library face pose that matches the contact named in the direction', () => {
    expect(keepsContact('right hand pressed over the mouth', 'hand_to_mouth')).toBe(true);
    expect(keepsContact('chin resting on the hand', 'hand_on_chin')).toBe(true);
    expect(keepsContact('palm slapped onto the forehead', 'hand_to_forehead')).toBe(true);
  });
});
