import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  BODY_PARTS, EASINGS, HOLDS, JOINTS, ROOT_MOVES, TEMPOS,
  type BodyPart, type Euler, type JointName, type SequenceDecision,
} from '../../src/humanoid/types.js';
import {
  ANKLE_HEIGHT, OFFSETS, PARENT, boneLength, contactPoints, fk, fkFull, withinLimits,
} from '../../src/humanoid/skeleton.js';
import { EXTRA_POSES, POSE_LIBRARY, VOCAB2_POSES, getPose, mirrorJoints, poseMeta, posesFor } from '../../src/humanoid/poses.js';
import { armIntrusion, compileClip, compileClipDetailed, holdMs, transitionMs, LEAD_IN_MS, TEMPO_MS, TEMPO_MS_PER_M, type CompiledClip } from '../../src/humanoid/compile.js';
import { OVERLAP_CHAIN, OVERLAP_LAG, SAMPLING, beatTimes, keyEasing, keyLifts, overlapDelays, sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { eulerToQuat, groundOffset, quatToEuler } from '../../src/humanoid/skeleton.js';
import { Quaternion } from 'three';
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
    // the extra vocabulary (docs/gen-bench.md "Vocabulary"): unique, short, offered unless HUMANOID_POSE_VOCAB=0
    for (const part of BODY_PARTS) {
      const all = [...posesFor(part), ...EXTRA_POSES.filter((p) => p.part === part), ...VOCAB2_POSES.filter((p) => p.part === part)];
      expect(new Set(all.map((p) => p.name)).size).toBe(all.length);
      expect(new Set(all.map((p) => p.description)).size).toBe(all.length);
      for (const p of all) expect(p.description.length).toBeLessThan(90);
    }
    expect(poseMeta().length).toBe(POSE_LIBRARY.length + EXTRA_POSES.length + VOCAB2_POSES.length);
    const prev = process.env.HUMANOID_POSE_VOCAB;
    process.env.HUMANOID_POSE_VOCAB = '0';
    try { expect(poseMeta().length).toBe(POSE_LIBRARY.length + VOCAB2_POSES.length); } finally { if (prev === undefined) delete process.env.HUMANOID_POSE_VOCAB; else process.env.HUMANOID_POSE_VOCAB = prev; }
    // the second extra vocabulary (docs/gen-bench.md "Held poses"): offered unless HUMANOID_VOCAB2=0
    const prev2 = process.env.HUMANOID_VOCAB2;
    process.env.HUMANOID_VOCAB2 = '0';
    try { expect(poseMeta().length).toBe(POSE_LIBRARY.length + EXTRA_POSES.length); } finally { if (prev2 === undefined) delete process.env.HUMANOID_VOCAB2; else process.env.HUMANOID_VOCAB2 = prev2; }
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
        // airborne keys float exactly their lift above the floor (a physically staged flight: small just after
        // take-off and before touch-down, the full height at the apex)
        if (k.lift) expect(Math.abs(minGap - k.lift), `${clip.prompt} @${k.tMs}`).toBeLessThan(0.002);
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
    expect(fast.keys[1]).toMatchObject({ tMs: LEAD_IN_MS, kind: 'rest' }); // neutral lead-in
    const tf = fast.keys.find((k) => k.kind === 'pose')!.tMs - LEAD_IN_MS;
    const ts = slow.keys.find((k) => k.kind === 'pose')!.tMs - LEAD_IN_MS;
    // same move (same amplitude): T = base + per-meter * D, so the slow/snappy difference is fixed by the constants
    const D = (tf - TEMPO_MS.snappy) / TEMPO_MS_PER_M.snappy;
    expect(D).toBeGreaterThan(0.3);
    expect(ts).toBeCloseTo(transitionMs('slow', D), -1);
    expect(slow.durationMs - fast.durationMs).toBe(ts - tf + holdMs('long', 'slow'));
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
  it('reproduces keys exactly at key times (no overlap)', () => {
    const clip = compileClipDetailed(Object.values(DEMO_DECISIONS)[0], { overlap: 0, idle: 0 }).clip;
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
  }, 60_000);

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

/** Verbatim copy of sampleClip before overlapping action was added (the lag-0 reference). */
function legacySample(clip: CompiledClip, tMs: number) {
  const keys = clip.keys;
  const t = Math.max(0, Math.min(tMs, keys[keys.length - 1].tMs));
  let i = 0, lo = 0, hi = keys.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (keys[mid].tMs <= t) { i = mid; lo = mid + 1; } else hi = mid - 1; }
  const a = keys[i];
  const b = keys[Math.min(i + 1, keys.length - 1)];
  if (a === b || b.tMs <= a.tMs) return { joints: Object.fromEntries(JOINTS.map((j) => [j, [...a.joints[j]]])), root: { ...a.root }, beatIndex: a.beatIndex };
  const e = keyEasing(a.easing)((t - a.tMs) / (b.tMs - a.tMs));
  const joints = {} as Record<JointName, Euler>;
  for (const j of JOINTS) {
    const qa = eulerToQuat(a.joints[j], new Quaternion());
    const qb = eulerToQuat(b.joints[j], new Quaternion());
    let [bx, by, bz, bw] = [qb.x, qb.y, qb.z, qb.w];
    let cos = qa.x * bx + qa.y * by + qa.z * bz + qa.w * bw;
    if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let wa: number, wb: number;
    if (cos > 0.9995) { wa = 1 - e; wb = e; } else { const th = Math.acos(Math.min(1, cos)); const sn = Math.sin(th); wa = Math.sin((1 - e) * th) / sn; wb = Math.sin(e * th) / sn; }
    joints[j] = quatToEuler(new Quaternion(qa.x * wa + bx * wb, qa.y * wa + by * wb, qa.z * wa + bz * wb, qa.w * wa + bw * wb).normalize());
  }
  const L = (x: number, y: number) => x + (y - x) * e;
  const lifts = keyLifts(keys);
  const y = groundOffset(joints, ROOT0) + L(lifts[i], lifts[Math.min(i + 1, keys.length - 1)]);
  return { joints, root: { x: L(a.root.x, b.root.x), y, z: L(a.root.z, b.root.z), yaw: L(a.root.yaw, b.root.yaw) }, beatIndex: b.beatIndex };
}

describe('overlapping action', () => {
  const DECISIONS = [...Object.values(DEMO_DECISIONS), ...Array.from({ length: 12 }, (_, i) => randomDecision(100 + i))];

  it('overlap 0 reproduces the previous sampling exactly', () => {
    // the reference below is the plain per-segment slerp; dense key chains are interpolated C1 (docs/jitter.md)
    SAMPLING.denseC1 = false;
    try {
    for (const d of DECISIONS) {
      // (the face-contact re-solve, docs/handface.md, is a separate sample-time pass: compared without it)
      const { face: _face, ...clip } = compileClipDetailed(d, { overlap: 0, idle: 0 }).clip as CompiledClip & { face?: unknown };
      expect(clip.lagMs).toBeUndefined();
      // (the shrug's shoulder elevation is a separate render channel, not part of the joint sampling compared here)
      const joints = (t: number) => { const { shoulders: _s, ...s } = sampleClip(clip, t); return s; };
      for (let t = 0; t <= clip.durationMs; t += 17) expect(joints(t)).toEqual(legacySample(clip, t));
    }
    // an empty / all-zero lag table is the same as none
    const c = compileClipDetailed(DECISIONS[0], { overlap: 0, idle: 0 }).clip;
    const z = { ...c, lagMs: { l_wrist: 0 } };
    for (let t = 0; t <= c.durationMs; t += 50) expect(sampleClip(z, t)).toEqual(legacySample(c, t));
    } finally {
      SAMPLING.denseC1 = true;
    }
  });

  it('only stretches the final settle; every other key is unchanged', () => {
    for (const d of DECISIONS) {
      const a = compileClipDetailed(d, { overlap: 0 }).clip;
      const b = compileClipDetailed(d).clip;
      expect(b.keys.slice(0, -1)).toEqual(a.keys.slice(0, -1));
      expect(b.durationMs).toBeGreaterThanOrEqual(a.durationMs);
      expect(b.lagMs).toBeDefined();
    }
  });

  it('delays grow down the chain from the hips; legs and hips are not delayed', () => {
    const lag = overlapDelays(500, OVERLAP_LAG);
    expect(lag.hips ?? 0).toBe(0);
    for (const j of ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const) expect(lag[j] ?? 0).toBe(0);
    expect(lag.spine!).toBeLessThan(lag.chest!);
    expect(lag.chest!).toBeLessThan(lag.neck!);
    expect(lag.neck!).toBeLessThan(lag.head!);
    expect(lag.l_shoulder!).toBeLessThan(lag.l_elbow!);
    expect(lag.l_elbow!).toBeLessThan(lag.l_wrist!);
    expect(lag.l_wrist).toBe(Math.round(OVERLAP_LAG * OVERLAP_CHAIN.l_wrist! * 500));
    expect(overlapDelays(500, 0)).toEqual({});
  });

  it('distal joints trail the driver and still land on the last pose', () => {
    const clip = compileClipDetailed(DEMO_DECISIONS['tired-look-up'], { idle: 0 }).clip;
    const plain = compileClipDetailed(DEMO_DECISIONS['tired-look-up'], { overlap: 0, idle: 0 }).clip;
    const lag = clip.lagMs!;
    expect(lag.head!).toBeGreaterThan(0);
    // the head reaches the lag-free head angle exactly lag.head ms later
    for (const t of [200, 600, 1000, 1500]) {
      expect(sampleClip(clip, t + lag.head!).joints.head).toEqual(sampleClip(plain, t).joints.head);
      expect(sampleClip(clip, t).joints.hips).toEqual(sampleClip(plain, t).joints.hips);
    }
    // follow-through finishes inside the clip: the end pose is the last key's pose
    const end = sampleClip(clip, clip.durationMs);
    const last = clip.keys[clip.keys.length - 1];
    for (const j of JOINTS) for (let k = 0; k < 3; k++) expect(end.joints[j][k]).toBeCloseTo(last.joints[j][k], 6);
  });

  it('lagged arms never cut through the torso/head deeper than the lag-free path', () => {
    const shrug = makeDecision('surprised', [
      { phrase: 'shrugs', left_arm: 'shrug', right_arm: 'shrug', head: 'look_up' },
      { phrase: 'raises arms', left_arm: 'raise_overhead', right_arm: 'raise_overhead', head: 'look_up', easing: 'anticipate_overshoot' },
      { phrase: 'drops arms', left_arm: 'rest', right_arm: 'rest', easing: 'anticipate_overshoot' },
    ]);
    for (const d of [shrug, ...DECISIONS]) {
      const clip = compileClipDetailed(d, { idle: 0 }).clip;
      const plain = compileClipDetailed(d, { overlap: 0, idle: 0 }).clip;
      for (let t = 0; t <= clip.durationMs; t += 20) {
        const tp = Math.min(t, plain.durationMs);
        for (const side of ['l', 'r'] as const) {
          expect(armIntrusion(sampleClip(clip, t).joints, side)).toBeLessThanOrEqual(Math.max(0.02, armIntrusion(sampleClip(plain, tp).joints, side) + 0.01) + 1e-9);
        }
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
