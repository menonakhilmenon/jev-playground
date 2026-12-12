import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  BODY_PARTS, EASINGS, HOLDS, JOINTS, ROOT_MOVES, TEMPOS,
  type BodyPart, type Euler, type JointName, type SequenceDecision,
} from '../../src/humanoid/types.js';
import {
  ANKLE_HEIGHT, OFFSETS, PARENT, boneLength, contactPoints, fk, fkFull, withinLimits,
} from '../../src/humanoid/skeleton.js';
import { POSE_LIBRARY, getPose, mirrorJoints, poseMeta, posesFor } from '../../src/humanoid/poses.js';
import { compileClip, compileClipDetailed, type CompiledClip } from '../../src/humanoid/compile.js';
import { beatTimes, sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { applyPose, buildMannequin } from '../../src/humanoid/rig.js';
import { DEMO_DECISIONS, makeDecision } from '../../src/humanoid/demo.js';

const CANONICAL: Record<BodyPart, string[]> = {
  head: ['neutral', 'look_up', 'look_down', 'look_left', 'look_right', 'tilt_left', 'tilt_right', 'nod', 'shake'],
  spine: ['upright', 'lean_forward', 'lean_back', 'slump', 'bow', 'twist_left', 'twist_right', 'side_bend_left', 'side_bend_right', 'proud_chest'],
  left_arm: ['rest', 'wave', 'raise_overhead', 'point_forward', 'reach_forward', 'hand_on_hip', 'cross_chest', 'cover_face', 'fist_pump', 'shrug', 'salute', 'beckon', 'swing_forward', 'swing_back', 'arm_out_side', 'hand_to_ear', 'clap'],
  right_arm: [],
  legs: ['stand', 'stand_wide', 'step_left_forward', 'step_right_forward', 'crouch', 'squat', 'kneel_left', 'kneel_right', 'sit', 'jump_tuck', 'lunge_left', 'lunge_right', 'tiptoe', 'kick_right', 'march'],
};
CANONICAL.right_arm = CANONICAL.left_arm;
const CYCLES: [BodyPart, string][] = [['left_arm', 'wave'], ['right_arm', 'wave'], ['left_arm', 'beckon'], ['head', 'nod'], ['head', 'shake'], ['legs', 'march']];

const ROOT0 = { x: 0, y: 0, z: 0, yaw: 0 };

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function randomDecision(seed: number, nBeats = 4): SequenceDecision {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  return makeDecision(`random ${seed}`, Array.from({ length: nBeats }, (_, i) => ({
    phrase: `beat ${i}`,
    head: pick(CANONICAL.head), spine: pick(CANONICAL.spine), left_arm: pick(CANONICAL.left_arm),
    right_arm: pick(CANONICAL.right_arm), legs: pick(CANONICAL.legs),
    root: pick(ROOT_MOVES), tempo: pick(TEMPOS), easing: pick(EASINGS), hold: pick(HOLDS),
  })));
}

const CLIPS: CompiledClip[] = [
  ...Object.values(DEMO_DECISIONS).map(compileClip),
  ...Array.from({ length: 40 }, (_, i) => compileClip(randomDecision(i + 1))),
  // every legs pose with every root move once
  ...CANONICAL.legs.map((legs, i) => compileClip(makeDecision(`legs ${legs}`, [{ phrase: legs, legs, root: ROOT_MOVES[i % ROOT_MOVES.length], easing: 'anticipate_overshoot', hold: 'long' }, { phrase: 'stand', legs: 'stand', root: ROOT_MOVES[(i + 3) % ROOT_MOVES.length] }]))),
];

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('pose library', () => {
  it('contains every canonical pose name per part', () => {
    for (const part of BODY_PARTS) {
      const names = posesFor(part).map((p) => p.name);
      for (const n of CANONICAL[part]) expect(names, `${part}:${n}`).toContain(n);
    }
  });

  it('names and descriptions are unique within a part, and short', () => {
    for (const part of BODY_PARTS) {
      const poses = posesFor(part);
      expect(new Set(poses.map((p) => p.name)).size).toBe(poses.length);
      expect(new Set(poses.map((p) => p.description)).size).toBe(poses.length);
      for (const p of poses) {
        expect(p.name).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(p.description.length).toBeGreaterThan(8);
        expect(p.description.length).toBeLessThan(90);
      }
    }
    expect(poseMeta().length).toBe(POSE_LIBRARY.length);
  });

  it('poses only touch joints their part owns', () => {
    const own: Record<BodyPart, RegExp> = { head: /^(neck|head)$/, spine: /^(spine|chest)$/, left_arm: /^l_(shoulder|elbow|wrist)$/, right_arm: /^r_(shoulder|elbow|wrist)$/, legs: /^(hips|[lr]_(hip|knee|ankle))$/ };
    for (const p of POSE_LIBRARY) for (const j of Object.keys(p.joints)) expect(j, `${p.part}:${p.name}`).toMatch(own[p.part]);
  });

  it('declares cycles for wave, beckon, nod, shake, march (starting at zero offset)', () => {
    for (const [part, name] of CYCLES) {
      const p = getPose(part, name)!;
      expect(p.cycle?.length, `${part}:${name}`).toBeGreaterThan(0);
      for (const c of p.cycle!) {
        const w = Math.sin(2 * Math.PI * (c.phase ?? 0));
        expect(Math.abs((c.bias ?? 0) + c.amplitude * (c.shape === 'half' ? Math.max(0, w) : w))).toBeLessThan(1e-9);
      }
    }
  });

  it('right arm poses mirror left arm poses (joints and world positions)', () => {
    for (const name of CANONICAL.left_arm) {
      const l = getPose('left_arm', name)!;
      const r = getPose('right_arm', name)!;
      const m = mirrorJoints(l.joints);
      for (const [j, e] of Object.entries(m) as [JointName, Euler][]) {
        e.forEach((v, i) => expect(r.joints[j]![i], `${name} ${j}`).toBeCloseTo(v, 6));
      }
      const wl = fk(l.joints, ROOT0);
      const wr = fk(r.joints, ROOT0);
      for (const [a, b] of [['l_wrist', 'r_wrist'], ['l_elbow', 'r_elbow']] as const) {
        expect(wr[b][0]).toBeCloseTo(-wl[a][0], 6);
        expect(wr[b][1]).toBeCloseTo(wl[a][1], 6);
        expect(wr[b][2]).toBeCloseTo(wl[a][2], 6);
      }
    }
  });

  it('left/right named pairs are mirror images', () => {
    const pairs: [BodyPart, string, string][] = [
      ['head', 'look_left', 'look_right'], ['head', 'tilt_left', 'tilt_right'],
      ['spine', 'twist_left', 'twist_right'], ['spine', 'side_bend_left', 'side_bend_right'],
      ['legs', 'step_left_forward', 'step_right_forward'], ['legs', 'kneel_left', 'kneel_right'], ['legs', 'lunge_left', 'lunge_right'],
    ];
    for (const [part, a, b] of pairs) {
      const wa = fk(getPose(part, a)!.joints, ROOT0);
      const wb = fk(getPose(part, b)!.joints, ROOT0);
      for (const j of JOINTS) {
        const mj = (j.startsWith('l_') ? 'r_' + j.slice(2) : j.startsWith('r_') ? 'l_' + j.slice(2) : j) as JointName;
        expect(wb[mj][0], `${a}/${b} ${j}`).toBeCloseTo(-wa[j][0], 6);
        expect(wb[mj][1]).toBeCloseTo(wa[j][1], 6);
      }
    }
  });

  it('axis conventions: look_left turns the face to +X, knee bends back, elbow bends forward', () => {
    const head = fkFull(getPose('head', 'look_left')!.joints, ROOT0);
    const face = new Vector3(0, 0, 1).applyQuaternion(head.rot.head);
    expect(face.x).toBeGreaterThan(0.5);
    const crouch = fk(getPose('legs', 'crouch')!.joints, ROOT0);
    expect(crouch.l_knee[2]).toBeGreaterThan(crouch.l_ankle[2]); // knee in front of ankle
    const shrug = fk(getPose('left_arm', 'shrug')!.joints, ROOT0);
    expect(shrug.l_wrist[2]).toBeGreaterThan(shrug.l_elbow[2]); // forearm forward
    const overhead = fk(getPose('left_arm', 'raise_overhead')!.joints, ROOT0);
    expect(overhead.l_wrist[1]).toBeGreaterThan(1.85);
  });
});

describe('compileClip', () => {
  it('keys are sorted, first at 0 (rest), duration = last key', () => {
    for (const clip of CLIPS) {
      expect(clip.keys[0].tMs).toBe(0);
      expect(clip.keys[0].kind).toBe('rest');
      expect(clip.keys[0].beatIndex).toBe(-1);
      for (let i = 1; i < clip.keys.length; i++) expect(clip.keys[i].tMs).toBeGreaterThan(clip.keys[i - 1].tMs);
      expect(clip.durationMs).toBe(clip.keys[clip.keys.length - 1].tMs);
      for (const k of clip.keys) for (const j of JOINTS) expect(k.joints[j]).toHaveLength(3);
    }
  });

  it('every beat lands on a pose key', () => {
    for (const clip of CLIPS) {
      const beats = new Set(clip.keys.filter((k) => k.kind === 'pose').map((k) => k.beatIndex));
      const all = new Set(clip.keys.filter((k) => k.beatIndex >= 0).map((k) => k.beatIndex));
      expect([...all].every((b) => beats.has(b))).toBe(true);
    }
  });

  it('respects joint limits on every key and every sample', () => {
    for (const clip of CLIPS) {
      for (const k of clip.keys) for (const j of JOINTS) expect(withinLimits(j, k.joints[j], 1e-3), `${clip.prompt} key ${k.tMs} ${j} ${k.joints[j]}`).toBe(true);
      for (let t = 0; t <= clip.durationMs; t += 37) {
        const s = sampleClip(clip, t);
        // hinge joints never hyperextend, even under overshoot easing
        for (const j of ['l_knee', 'r_knee'] as const) expect(s.joints[j][0]).toBeGreaterThanOrEqual(-0.5);
        for (const j of ['l_elbow', 'r_elbow'] as const) expect(s.joints[j][0]).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it('feet are grounded on every non-airborne key; airborne keys are off the floor', () => {
    for (const clip of CLIPS) {
      for (const k of clip.keys) {
        const pts = contactPoints(fkFull(k.joints, k.root));
        const minGap = Math.min(...pts.map((p) => p.y - p.minY));
        if (k.lift) expect(minGap, `${clip.prompt} @${k.tMs}`).toBeGreaterThan(0.1);
        else expect(Math.abs(minGap), `${clip.prompt} @${k.tMs} ${k.kind}`).toBeLessThan(0.002);
      }
    }
  });

  it('standing flat-footed puts the lowest ankle at ankle height', () => {
    for (const legs of ['stand', 'stand_wide', 'crouch', 'kick_right'] as const) {
      const clip = compileClip(makeDecision(legs, [{ phrase: legs, legs }]));
      const k = clip.keys.find((x) => x.kind === 'pose')!;
      const w = fk(k.joints, k.root);
      expect(Math.min(w.l_ankle[1], w.r_ankle[1]), legs).toBeCloseTo(ANKLE_HEIGHT, 2);
    }
  });

  it('jump_tuck and hop go airborne; root moves integrate across beats', () => {
    const jump = compileClip(makeDecision('jump', [{ phrase: 'jump', legs: 'jump_tuck' }]));
    const apex = jump.keys.find((k) => k.role === 'apex')!;
    expect(Math.min(...contactPoints(fkFull(apex.joints, apex.root)).map((p) => p.y))).toBeGreaterThan(0.3);
    expect(fk(apex.joints, apex.root).hips[1]).toBeGreaterThan(1.0);
    expect(jump.keys[jump.keys.length - 1].lift ?? 0).toBe(0); // lands
    const hop = compileClip(makeDecision('hop', [{ phrase: 'hop', root: 'hop' }]));
    expect(Math.max(...hop.keys.map((k) => k.root.y))).toBeCloseTo(0.25, 1);
    const walk = compileClip(makeDecision('walk', [
      { phrase: 'a', root: 'step_forward' }, { phrase: 'b', root: 'turn_left' }, { phrase: 'c', root: 'step_forward' },
    ]));
    const end = walk.keys[walk.keys.length - 1].root;
    expect(end.z).toBeCloseTo(0.35, 2);
    expect(end.x).toBeCloseTo(0.35, 2); // after turning left (+yaw), forward is +X
    expect(end.yaw).toBeCloseTo(90, 5);
  });

  it('tempo and hold change timing; ends on the last pose, not rest', () => {
    const d = (tempo: 'snappy' | 'slow', hold: 'none' | 'long') => compileClip(makeDecision('x', [{ phrase: 'x', right_arm: 'arm_out_side', tempo, hold, easing: 'linear' }]));
    const fast = d('snappy', 'none');
    const slow = d('slow', 'long');
    expect(fast.keys.find((k) => k.kind === 'pose')!.tMs).toBe(300);
    expect(slow.keys.find((k) => k.kind === 'pose')!.tMs).toBe(900);
    expect(slow.durationMs - fast.durationMs).toBe(600 + 800);
    const last = slow.keys[slow.keys.length - 1];
    expect(last.joints.r_shoulder).toEqual(slow.keys.find((k) => k.kind === 'pose')!.joints.r_shoulder);
  });

  it('anticipate_overshoot adds anticipation and overshoot keys', () => {
    const clip = compileClip(makeDecision('x', [{ phrase: 'x', right_arm: 'arm_out_side', easing: 'anticipate_overshoot' }]));
    const kinds = clip.keys.map((k) => k.kind);
    expect(kinds).toContain('anticipation');
    expect(kinds).toContain('overshoot');
    expect(kinds.indexOf('anticipation')).toBeLessThan(kinds.indexOf('overshoot'));
    expect(kinds.indexOf('overshoot')).toBeLessThan(kinds.lastIndexOf('pose'));
  });

  it('cyclic poses oscillate during the hold', () => {
    const clip = compileClip(makeDecision('wave', [{ phrase: 'wave', right_arm: 'wave', hold: 'none' }]));
    const cyc = clip.keys.filter((k) => k.role === 'cycle').map((k) => k.joints.r_elbow[0]);
    expect(cyc.length).toBeGreaterThan(8);
    expect(Math.max(...cyc) - Math.min(...cyc)).toBeGreaterThan(30);
  });

  it('is deterministic with content-hashed ids; unknown names fall back with a warning', () => {
    const a = compileClip(DEMO_DECISIONS['wave-then-sit']);
    const b = compileClip(structuredClone(DEMO_DECISIONS['wave-then-sit']));
    expect(a.id).toBe(b.id);
    expect(a).toEqual(b);
    expect(compileClip(DEMO_DECISIONS['polite-bow']).id).not.toBe(a.id);
    const { clip, warnings } = compileClipDetailed(makeDecision('bad', [{ phrase: 'x', left_arm: 'juggle' }]));
    expect(warnings.join()).toContain('juggle');
    expect(clip.keys.length).toBeGreaterThan(1);
  });
});

describe('sampling', () => {
  it('reproduces keys exactly at key times', () => {
    const clip = CLIPS[0];
    for (const k of clip.keys) {
      const s = sampleClip(clip, k.tMs);
      for (const j of JOINTS) {
        const a = fk(s.joints, s.root)[j];
        const b = fk(k.joints, k.root)[j];
        expect(dist(a, b)).toBeLessThan(1e-3);
      }
    }
  });

  it('is continuous (no joint teleports between 5 ms samples)', () => {
    for (const clip of CLIPS) {
      let prev = fk(sampleClip(clip, 0).joints, sampleClip(clip, 0).root);
      for (let t = 5; t <= clip.durationMs; t += 5) {
        const s = sampleClip(clip, t);
        const w = fk(s.joints, s.root);
        for (const j of JOINTS) expect(dist(w[j], prev[j]), `${clip.prompt} @${t} ${j}`).toBeLessThan(0.09);
        prev = w;
      }
    }
  });

  it('fk preserves bone lengths in traces', () => {
    for (const clip of CLIPS.slice(0, 10)) {
      const tr = sampleTrace(clip, 24);
      expect(tr.samples).toHaveLength(24);
      expect(tr.clipId).toBe(clip.id);
      for (const s of tr.samples) {
        for (const j of JOINTS) {
          const p = PARENT[j];
          if (!p) continue;
          expect(dist(s.world[j], s.world[p])).toBeCloseTo(boneLength(j), 6);
        }
      }
    }
  });

  it('beatTimes covers every beat in order', () => {
    for (const clip of CLIPS) {
      const spans = beatTimes(clip);
      const beats = [...new Set(clip.keys.filter((k) => k.beatIndex >= 0).map((k) => k.beatIndex))];
      expect(spans.map((s) => s.beatIndex)).toEqual(beats);
      for (let i = 0; i < spans.length; i++) {
        expect(spans[i].endMs).toBeGreaterThan(spans[i].startMs);
        if (i) expect(spans[i].startMs).toBe(spans[i - 1].endMs);
      }
    }
  });
});

describe('rig', () => {
  it('mannequin hierarchy matches skeleton fk exactly', () => {
    const rig = buildMannequin();
    for (const j of JOINTS) expect(rig.joints[j].position.toArray()).toEqual(OFFSETS[j]);
    const clip = CLIPS[1];
    for (const t of [0, clip.durationMs / 3, clip.durationMs]) {
      const s = sampleClip(clip, t);
      applyPose(rig, s.joints, s.root);
      const w = fk(s.joints, s.root);
      const v = new Vector3();
      for (const j of JOINTS) expect(dist(rig.joints[j].getWorldPosition(v).toArray(), w[j])).toBeLessThan(1e-6);
    }
  });
});
