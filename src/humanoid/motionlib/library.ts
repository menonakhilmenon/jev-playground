// Motion library loader (Node only: reads data/motionlib/index.json and tracks.json.gz) and the SegmentSource the
// Decisions provider uses to build per-beat shortlists and attach frames to the picked segments.
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { BeatPlan, RootMove } from '../types.js';
import type { ClipTrack, MotionLibIndex, SegmentMeta } from './types.js';
import { beatQuery, shortlist, type ScoredSegment, type ShortlistOptions } from './retrieve.js';
import { locomotionAsks } from '../direct/locomotion.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../');
export const MOTIONLIB_DIR = join(ROOT, 'data/motionlib');

/** What the Decisions provider needs from a motion library (see decisions.ts `motionlib`). */
export interface SegmentSource {
  /** Ranked candidates for a script beat (empty = no segment question for it). */
  candidates(plan: BeatPlan, beatIndex: number): ScoredSegment[];
  /** Raw stored frames of a segment (TRACK_FPS). */
  frames(seg: SegmentMeta): number[][];
  readonly fps: number;
}

export class MotionLibrary implements SegmentSource {
  readonly index: MotionLibIndex;
  private readonly tracks: Record<string, ClipTrack>;
  readonly byId: Map<string, SegmentMeta>;
  constructor(index: MotionLibIndex, tracks: Record<string, ClipTrack>, readonly opts: ShortlistOptions = {}) {
    this.index = index;
    this.tracks = tracks;
    this.byId = new Map(index.segments.map((s) => [s.id, s]));
  }

  get fps(): number { return this.index.fps; }
  get segments(): SegmentMeta[] { return this.index.segments; }

  /** A copy with other shortlist options (e.g. a leakage exclusion for one eval prompt). */
  withOptions(opts: ShortlistOptions): MotionLibrary {
    return new MotionLibrary(this.index, this.tracks, { ...this.opts, ...opts });
  }

  candidates(plan: BeatPlan, beatIndex: number): ScoredSegment[] {
    const bs = plan.script?.beats[beatIndex];
    if (!bs) return [];
    const beat = plan.beats.find((b) => b.index === beatIndex);
    const loco = locomotionAsks(`${beat?.phrase ?? ''} ${bs.action} ${bs.body.legs} ${bs.weightShift}`);
    const root: RootMove = loco.steps ? 'step_forward' : loco.turn ? 'turn_left' : 'stay';
    const q = beatQuery(bs, beat?.phrase ?? '', plan.script!.character, root, bs.dominantHand, plan.prompt);
    return shortlist(q, this.index.segments, this.opts);
  }

  frames(seg: SegmentMeta): number[][] {
    const t = this.tracks[seg.clip];
    if (!t) throw new Error(`motionlib: no track for ${seg.clip}`);
    return t.frames.slice(seg.startFrame - t.start, seg.endFrame - t.start + 1);
  }
}

let cached: MotionLibrary | null | undefined;
/** The library from data/motionlib (cached), or null when it has not been built. */
export function loadMotionLibrary(dir = MOTIONLIB_DIR): MotionLibrary | null {
  if (cached !== undefined && dir === MOTIONLIB_DIR) return cached;
  const ip = join(dir, 'index.json'), tp = join(dir, 'tracks.json.gz');
  const lib = existsSync(ip) && existsSync(tp)
    ? new MotionLibrary(JSON.parse(readFileSync(ip, 'utf8')) as MotionLibIndex, JSON.parse(gunzipSync(readFileSync(tp)).toString('utf8')) as Record<string, ClipTrack>)
    : null;
  if (dir === MOTIONLIB_DIR) cached = lib;
  return lib;
}

/** Leakage exclusion for evaluating a prompt against its real reference clip. */
export function leakageExclusion(refClipId: string, mode: 'take' | 'performer_action', index: MotionLibIndex): (s: SegmentMeta) => boolean {
  const ref = index.clips.find((c) => c.id === refClipId);
  if (!ref) return (s) => s.clip === refClipId;
  // Bandai: the content name without the style (bye, byebye, wave-right-hand, ...); CMU: the clip label
  const actionOf = (c: { id: string; label: string; source: string }) => (c.source === 'bandai' ? c.id.split('_')[1] : c.label);
  const refAction = actionOf(ref);
  return (s) => {
    if (s.clip === refClipId) return true;
    if (mode === 'take') return false;
    const c = index.clips.find((x) => x.id === s.clip);
    return !!c && c.performer === ref.performer && actionOf(c) === refAction;
  };
}
