// BVH (Biovision Hierarchy) parser + forward kinematics in BVH space. Pure text parsing: nothing in the file is
// executed or evaluated, numbers go through Number() and malformed input throws a BvhParseError with a line number.
//
// Conventions (standard BVH):
// - HIERARCHY: ROOT/JOINT blocks with OFFSET (rest translation from the parent, file units) and CHANNELS
//   (any subset/order of X/Y/Zposition and X/Y/Zrotation). "End Site" blocks carry an OFFSET only.
// - MOTION: "Frames: n", "Frame Time: s", then n lines of floats, one value per channel in hierarchy order.
// - Rotation channels compose in the order listed (intrinsic): "Zrotation Xrotation Yrotation" => R = Rz * Rx * Ry,
//   degrees. Local transform = T(translation) * R; world = parentWorld * local.
// - Position channels: the root's are its translation. For non-root joints the meaning varies by exporter: some
//   write the full local translation (replace OFFSET, e.g. Bandai Namco), others a delta (three.js BVHLoader adds
//   them to OFFSET). positionMode 'auto' (default) decides per file from frame 0.
import { Quaternion, Vector3 } from 'three';

export type BvhChannel = 'Xposition' | 'Yposition' | 'Zposition' | 'Xrotation' | 'Yrotation' | 'Zrotation';
const CHANNELS = new Set<string>(['Xposition', 'Yposition', 'Zposition', 'Xrotation', 'Yrotation', 'Zrotation']);

export interface BvhJoint {
  name: string;
  /** Index of the parent joint in Bvh.joints, -1 for the root. */
  parent: number;
  offset: [number, number, number];
  channels: BvhChannel[];
  /** Index of this joint's first channel within a frame row. */
  channelStart: number;
  /** End Site offset, if the joint has one (leaf). */
  endSite?: [number, number, number];
}

export interface Bvh {
  joints: BvhJoint[];
  frames: Float64Array[];
  frameTime: number;
  channelCount: number;
  /** Resolved meaning of non-root position channels. */
  positionMode: 'replace' | 'add';
}

export class BvhParseError extends Error {
  constructor(msg: string, readonly line?: number) {
    super(line !== undefined ? `BVH line ${line}: ${msg}` : `BVH: ${msg}`);
  }
}

export interface ParseOptions {
  positionMode?: 'auto' | 'replace' | 'add';
  /** Refuse files with more frames than this (default 200k). */
  maxFrames?: number;
}

function num(tok: string | undefined, line: number): number {
  if (tok === undefined) throw new BvhParseError('unexpected end of line', line);
  const v = Number(tok);
  if (!Number.isFinite(v)) throw new BvhParseError(`not a number: ${JSON.stringify(tok.slice(0, 20))}`, line);
  return v;
}

export function parseBvh(text: string, opts: ParseOptions = {}): Bvh {
  const lines = text.split(/\r?\n/);
  let li = 0;
  // Tokenizer over the hierarchy section: yields [token, line] pairs; braces may share lines with other tokens.
  const toks: Array<[string, number]> = [];
  for (; li < lines.length; li++) {
    const l = lines[li].trim();
    if (/^MOTION\b/i.test(l)) break;
    for (const t of l.split(/\s+/)) if (t) toks.push([t, li + 1]);
  }
  if (li >= lines.length) throw new BvhParseError('no MOTION section');
  let ti = 0;
  const next = (): [string, number] => {
    const t = toks[ti++];
    if (!t) throw new BvhParseError('unexpected end of HIERARCHY');
    return t;
  };
  const expect = (want: string) => {
    const [t, l] = next();
    if (t.toUpperCase() !== want.toUpperCase()) throw new BvhParseError(`expected ${want}, got ${JSON.stringify(t.slice(0, 20))}`, l);
  };
  const vec3 = (): [number, number, number] => {
    const a = next();
    const b = next();
    const c = next();
    return [num(a[0], a[1]), num(b[0], b[1]), num(c[0], c[1])];
  };

  expect('HIERARCHY');
  const joints: BvhJoint[] = [];
  let channelCount = 0;
  const names = new Set<string>();

  function parseJoint(parent: number, nameTok: [string, number]): void {
    const name = nameTok[0];
    if (names.has(name)) throw new BvhParseError(`duplicate joint name ${JSON.stringify(name)}`, nameTok[1]);
    names.add(name);
    const joint: BvhJoint = { name, parent, offset: [0, 0, 0], channels: [], channelStart: channelCount };
    const idx = joints.length;
    joints.push(joint);
    expect('{');
    for (;;) {
      const [t, l] = next();
      const T = t.toUpperCase();
      if (T === '}') return;
      if (T === 'OFFSET') joint.offset = vec3();
      else if (T === 'CHANNELS') {
        const [nTok, nl] = next();
        const n = num(nTok, nl);
        if (!Number.isInteger(n) || n < 0 || n > 6) throw new BvhParseError(`bad channel count ${nTok}`, nl);
        for (let i = 0; i < n; i++) {
          const [c, cl] = next();
          if (!CHANNELS.has(c)) throw new BvhParseError(`unknown channel ${JSON.stringify(c.slice(0, 20))}`, cl);
          joint.channels.push(c as BvhChannel);
        }
        joint.channelStart = channelCount;
        channelCount += n;
      } else if (T === 'JOINT') parseJoint(idx, next());
      else if (T === 'END') {
        const [site, sl] = next();
        if (site.toUpperCase() !== 'SITE') throw new BvhParseError('expected End Site', sl);
        expect('{');
        expect('OFFSET');
        joint.endSite = vec3();
        expect('}');
      } else throw new BvhParseError(`unexpected token ${JSON.stringify(t.slice(0, 20))}`, l);
    }
  }

  expect('ROOT');
  parseJoint(-1, next());
  if (ti < toks.length) {
    const [t, l] = next();
    throw new BvhParseError(t.toUpperCase() === 'ROOT' ? 'multiple ROOT hierarchies are not supported' : `unexpected token after hierarchy ${JSON.stringify(t.slice(0, 20))}`, l);
  }

  // MOTION
  li++;
  let nFrames = -1;
  let frameTime = NaN;
  for (; li < lines.length && (nFrames < 0 || !Number.isFinite(frameTime)); li++) {
    const l = lines[li].trim();
    if (!l) continue;
    let m = /^Frames:\s*(\S+)/i.exec(l);
    if (m) {
      nFrames = num(m[1], li + 1);
      continue;
    }
    m = /^Frame\s+Time:\s*(\S+)/i.exec(l);
    if (m) {
      frameTime = num(m[1], li + 1);
      continue;
    }
    throw new BvhParseError(`expected Frames:/Frame Time:, got ${JSON.stringify(l.slice(0, 30))}`, li + 1);
  }
  if (!Number.isInteger(nFrames) || nFrames < 0) throw new BvhParseError('missing or bad Frames:');
  if (!(frameTime > 0)) throw new BvhParseError('missing or bad Frame Time:');
  if (nFrames > (opts.maxFrames ?? 200_000)) throw new BvhParseError(`too many frames (${nFrames})`);
  const frames: Float64Array[] = [];
  for (; li < lines.length && frames.length < nFrames; li++) {
    const l = lines[li].trim();
    if (!l) continue;
    const parts = l.split(/\s+/);
    if (parts.length < channelCount) throw new BvhParseError(`frame ${frames.length} has ${parts.length} values, expected ${channelCount}`, li + 1);
    const row = new Float64Array(channelCount);
    for (let i = 0; i < channelCount; i++) row[i] = num(parts[i], li + 1);
    frames.push(row);
  }
  if (frames.length < nFrames) {
    // Truncated file: keep what we have but require at least one frame.
    if (!frames.length) throw new BvhParseError(`expected ${nFrames} frames, found none`);
  }

  let positionMode: 'replace' | 'add' = opts.positionMode === 'add' ? 'add' : 'replace';
  if ((opts.positionMode ?? 'auto') === 'auto') positionMode = detectPositionMode(joints, frames[0]);
  return { joints, frames, frameTime, channelCount, positionMode };
}

/** 'replace' when non-root position channels at frame 0 look like the OFFSETs themselves, else 'add'. */
function detectPositionMode(joints: BvhJoint[], f0: Float64Array | undefined): 'replace' | 'add' {
  if (!f0) return 'replace';
  let replaceVotes = 0;
  let addVotes = 0;
  for (const j of joints) {
    if (j.parent < 0) continue;
    const p = positionChannels(j, f0);
    if (!p) continue;
    const off = Math.hypot(...j.offset);
    if (off < 1e-6) continue;
    const dReplace = Math.hypot(p[0] - j.offset[0], p[1] - j.offset[1], p[2] - j.offset[2]);
    const dAdd = Math.hypot(...p);
    if (dReplace < dAdd) replaceVotes++;
    else addVotes++;
  }
  return addVotes > replaceVotes ? 'add' : 'replace';
}

function positionChannels(j: BvhJoint, row: ArrayLike<number>): [number, number, number] | undefined {
  let has = false;
  const p: [number, number, number] = [0, 0, 0];
  j.channels.forEach((c, i) => {
    if (c === 'Xposition') (p[0] = row[j.channelStart + i]), (has = true);
    else if (c === 'Yposition') (p[1] = row[j.channelStart + i]), (has = true);
    else if (c === 'Zposition') (p[2] = row[j.channelStart + i]), (has = true);
  });
  return has ? p : undefined;
}

const AX = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1) } as const;
const DEG = Math.PI / 180;

/** Local translation + rotation of a joint for one frame row. */
export function localTransform(bvh: Bvh, j: BvhJoint, row: ArrayLike<number>, outQ = new Quaternion(), outT = new Vector3()): { q: Quaternion; t: Vector3 } {
  outQ.identity();
  const tmp = new Quaternion();
  const pos = positionChannels(j, row);
  if (pos && (j.parent < 0 || bvh.positionMode === 'replace')) outT.set(...pos);
  else if (pos) outT.set(j.offset[0] + pos[0], j.offset[1] + pos[1], j.offset[2] + pos[2]);
  else outT.set(...j.offset);
  // The root's position channels are its translation (its OFFSET is conventionally 0 and ignored).
  j.channels.forEach((c, i) => {
    if (c[1] !== 'r') return; // 'Xrotation' -> 'r' at index 1
    const axis = AX[c[0] as 'X' | 'Y' | 'Z'];
    outQ.multiply(tmp.setFromAxisAngle(axis, row[j.channelStart + i] * DEG));
  });
  return { q: outQ, t: outT };
}

export interface BvhPose {
  /** World position of each joint (file units), indexed like Bvh.joints. */
  pos: Vector3[];
  /** World rotation of each joint frame. */
  rot: Quaternion[];
  /** World position of End Sites by joint index (undefined if none). */
  end: Array<Vector3 | undefined>;
}

/** Forward kinematics for a frame row (or frame index). joints are ordered parents-first by construction. */
export function bvhFk(bvh: Bvh, frame: number | ArrayLike<number>): BvhPose {
  const row = typeof frame === 'number' ? bvh.frames[Math.max(0, Math.min(bvh.frames.length - 1, frame))] : frame;
  const pos: Vector3[] = [];
  const rot: Quaternion[] = [];
  const end: Array<Vector3 | undefined> = [];
  const lq = new Quaternion();
  const lt = new Vector3();
  bvh.joints.forEach((j, i) => {
    localTransform(bvh, j, row, lq, lt);
    if (j.parent < 0) {
      pos[i] = lt.clone();
      rot[i] = lq.clone();
    } else {
      pos[i] = lt.clone().applyQuaternion(rot[j.parent]).add(pos[j.parent]);
      rot[i] = rot[j.parent].clone().multiply(lq);
    }
    end[i] = j.endSite ? new Vector3(...j.endSite).applyQuaternion(rot[i]).add(pos[i]) : undefined;
  });
  return { pos, rot, end };
}

/** Rest (bind) pose: all rotations zero, root at the origin, bones at their OFFSETs. */
export function bvhRestFk(bvh: Bvh): BvhPose {
  const row = new Float64Array(bvh.channelCount);
  // In replace mode, zero position channels would collapse bones: put the OFFSETs into them.
  for (const j of bvh.joints) {
    if (j.parent < 0 || bvh.positionMode === 'add') continue;
    j.channels.forEach((c, i) => {
      if (c === 'Xposition') row[j.channelStart + i] = j.offset[0];
      if (c === 'Yposition') row[j.channelStart + i] = j.offset[1];
      if (c === 'Zposition') row[j.channelStart + i] = j.offset[2];
    });
  }
  return bvhFk(bvh, row);
}

/** FK at a fractional frame index: local rotations slerped and local translations lerped between neighbours. */
export function bvhFkAt(bvh: Bvh, f: number): BvhPose {
  const n = bvh.frames.length;
  const fc = Math.max(0, Math.min(n - 1, f));
  const i0 = Math.floor(fc);
  const i1 = Math.min(n - 1, i0 + 1);
  const u = fc - i0;
  if (u < 1e-6 || i0 === i1) return bvhFk(bvh, i0);
  const r0 = bvh.frames[i0];
  const r1 = bvh.frames[i1];
  const pos: Vector3[] = [];
  const rot: Quaternion[] = [];
  const end: Array<Vector3 | undefined> = [];
  const qa = new Quaternion();
  const qb = new Quaternion();
  const ta = new Vector3();
  const tb = new Vector3();
  bvh.joints.forEach((j, i) => {
    localTransform(bvh, j, r0, qa, ta);
    localTransform(bvh, j, r1, qb, tb);
    const lq = qa.clone().slerp(qb, u);
    const lt = ta.clone().lerp(tb, u);
    if (j.parent < 0) {
      pos[i] = lt;
      rot[i] = lq;
    } else {
      pos[i] = lt.applyQuaternion(rot[j.parent]).add(pos[j.parent]);
      rot[i] = rot[j.parent].clone().multiply(lq);
    }
    end[i] = j.endSite ? new Vector3(...j.endSite).applyQuaternion(rot[i]).add(pos[i]) : undefined;
  });
  return { pos, rot, end };
}

export function jointIndex(bvh: Bvh, name: string): number {
  return bvh.joints.findIndex((j) => j.name === name);
}

export function bvhDurationS(bvh: Bvh): number {
  return Math.max(0, bvh.frames.length - 1) * bvh.frameTime;
}

/**
 * Joints whose rotation channels are exactly zero in every frame after the first (a failed solve that leaves the
 * limb in its rest pose, e.g. some CMU subject 111/113 takes). `ignore` matches joints that are legitimately static.
 */
export function deadJoints(bvh: Bvh, ignore: RegExp = /HipJoint$|LowerBack|^Neck$|Shoulder$|FingerBase|Thumb|Index|Toe|^joint_Root$/): string[] {
  const rows = bvh.frames.length > 1 ? bvh.frames.slice(1) : bvh.frames;
  return bvh.joints
    .filter((j) => !ignore.test(j.name) && j.channels.some((c) => c.endsWith('rotation')))
    .filter((j) => rows.every((r) => j.channels.every((c, i) => !c.endsWith('rotation') || r[j.channelStart + i] === 0)))
    .map((j) => j.name);
}
