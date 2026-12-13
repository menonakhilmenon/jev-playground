// Build the motion library (docs/motionlib.md): retarget every library clip (scripts/motionlib-selection.ts), cut it
// into labelled segments at activity minima, describe each segment, and store the index plus compact per-clip tracks.
//
//   npx tsx scripts/motionlib-build.ts [--fetch] [--only=substr]
//
// --fetch: download missing CMU files into out/mocap-raw/cmu2/ with plain curl (no shell; untrusted data, parsed as
//          text only by parseBvh).
// Inputs : out/mocap-raw/<dir>/<file>
// Outputs: data/motionlib/index.json (segment metadata), data/motionlib/tracks.json.gz ({clip: ClipTrack}, 30 fps frames,
//          0.1 deg / mm),
//          out/motionlib/build.log.json (per-clip notes)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { deadJoints, parseBvh } from '../src/humanoid/mocap/bvh.js';
import { retargetBvh } from '../src/humanoid/mocap/retarget.js';
import { activity, atomicCuts, clipFrames, describeSegment, encodeFrame } from '../src/humanoid/motionlib/track.js';
import { TRACK_FPS, type ClipTrack, type MotionLibIndex, type SegmentMeta } from '../src/humanoid/motionlib/types.js';
import { LIB_CLIPS, LICENSES, cmuUrl } from './motionlib-selection.js';

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith('--only='))?.slice(7);
const RAW = 'out/mocap-raw';
const OUT = 'data/motionlib';
/** Long takes are cut here (seconds): the library wants variety, not hours of one take. */
const MAX_CLIP_S = 20;
/** Phrases: 2-3 consecutive atomic segments up to this long (a whole raise-wave-lower gesture). */
const PHRASE_MAX_S = 5;

function fetchMissing() {
  for (const c of LIB_CLIPS) {
    if (c.dir !== 'cmu2') continue;
    const dest = join(RAW, c.dir, c.file);
    if (existsSync(dest)) continue;
    mkdirSync(join(RAW, c.dir), { recursive: true });
    const r = spawnSync('curl', ['-sfL', '--max-time', '120', '-o', dest, cmuUrl(c.file)], { stdio: 'inherit' });
    console.log(`${r.status === 0 ? 'fetched' : 'FAILED '} ${c.file}`);
  }
}

function main() {
  if (args.includes('--fetch')) fetchMissing();
  mkdirSync(OUT, { recursive: true });
  mkdirSync('out/motionlib', { recursive: true });
  const segments: SegmentMeta[] = [];
  const clips: MotionLibIndex['clips'] = [];
  const log: Record<string, string> = {};
  const specs = LIB_CLIPS.filter((c) => !only || c.id.includes(only));
  const tracks: Record<string, ClipTrack> = {};
  for (const spec of specs) {
    const path = join(RAW, spec.dir, spec.file);
    if (!existsSync(path)) { log[spec.id] = 'missing'; console.warn(`missing ${path}`); continue; }
    const bvh = parseBvh(readFileSync(path, 'utf8'));
    const dead = deadJoints(bvh);
    // a take whose only dead channels are one leg's is kept for upper-body use (its legs are never played)
    const upperOnly = dead.length > 0 && dead.every((j) => /UpLeg|Leg|Foot/.test(j));
    if (dead.length && !upperOnly) { log[spec.id] = `dead channels ${dead.join(',')}`; console.warn(`${spec.id}: dead channels, skipped`); continue; }
    const startS = spec.startS ?? 0;
    const endS = Math.min(spec.endS ?? Infinity, startS + MAX_CLIP_S);
    let clip;
    try {
      clip = retargetBvh(bvh, { id: spec.id, prompt: spec.description, startS, ...(Number.isFinite(endS) ? { endS } : {}) }).clip;
    } catch (e) {
      log[spec.id] = `retarget failed: ${(e as Error).message}`;
      console.warn(log[spec.id]);
      continue;
    }
    const frames = clipFrames(clip);
    const act = activity(frames);
    const atomic = atomicCuts(act);
    const license = LICENSES[spec.source];
    const metas: SegmentMeta[] = [];
    const make = (a: number, b: number, kind: SegmentMeta['kind']): SegmentMeta | undefined => {
      const st = describeSegment(frames, a, b, act, TRACK_FPS, upperOnly);
      const idle = st.tags.includes('idle');
      // a quiet stretch of a gesture clip is an idle segment, not the action
      const label = idle && !/^(idle|look_around|walk|walk_back|walk_side|walk_turn|turn|pace|mope)$/.test(spec.label) ? 'idle' : spec.label;
      const tags = [...new Set([spec.style, ...(spec.tags ?? []), ...st.tags])].filter((t) => t && t !== 'normal');
      return {
        id: `${spec.id}@${a}-${b}`, clip: spec.id, source: spec.source, performer: spec.performer, license,
        label, clipLabel: spec.label, style: spec.style, tags,
        description: `${spec.description}${label === 'idle' && spec.label !== 'idle' ? ' (quiet part)' : ''}: ${st.description}`,
        startFrame: a, endFrame: b, durationMs: Math.round(((b - a) * 1000) / TRACK_FPS),
        parts: st.parts, hand: st.hand, cyclic: st.cyclic, contact: st.contact, travelM: st.travelM, turnDeg: st.turnDeg,
        energy: st.energy, startsRest: st.startsRest, endsRest: st.endsRest, kind, inCatalog: spec.inCatalog, ...(upperOnly ? { upperOnly: true } : {}),
      };
    };
    for (const [a, b] of atomic) { const m = make(a, b, 'atomic'); if (m) metas.push(m); }
    // phrases: 2-3 consecutive atomic pieces (keeps whole gestures together), not all idle
    for (let i = 0; i < atomic.length; i++) {
      for (const n of [2, 3]) {
        if (i + n > atomic.length) continue;
        const a = atomic[i][0], b = atomic[i + n - 1][1];
        if ((b - a) / TRACK_FPS > PHRASE_MAX_S) continue;
        const pieces = metas.filter((m) => m.kind === 'atomic' && m.startFrame >= a && m.endFrame <= b);
        if (pieces.every((m) => m.label === 'idle')) continue;
        const m = make(a, b, 'phrase');
        if (m) metas.push(m);
      }
    }
    // the clip's frames once (segments index into it)
    const lo = Math.min(...metas.map((m) => m.startFrame)), hi = Math.max(...metas.map((m) => m.endFrame));
    const track: ClipTrack = { clip: spec.id, fps: TRACK_FPS, start: lo, frames: frames.slice(lo, hi + 1).map(encodeFrame) };
    tracks[spec.id] = track;
    segments.push(...metas);
    clips.push({ id: spec.id, source: spec.source, file: spec.file, label: spec.label, style: spec.style, description: spec.description, performer: spec.performer, license, durationMs: clip.durationMs, inCatalog: spec.inCatalog });
    log[spec.id] = `${upperOnly ? '[upper only] ' : ''}${(clip.durationMs / 1000).toFixed(1)} s, ${metas.filter((m) => m.kind === 'atomic').length} atomic + ${metas.filter((m) => m.kind === 'phrase').length} phrases`;
    console.log(`${spec.id.padEnd(40)} ${log[spec.id]}`);
  }
  const index: MotionLibIndex = { version: 1, builtAt: new Date().toISOString(), fps: TRACK_FPS, clips, segments };
  if (only) { console.log('--only: nothing written'); return; }
  writeFileSync(`${OUT}/index.json`, JSON.stringify(index, null, 0) + '\n');
  writeFileSync(`${OUT}/tracks.json.gz`, gzipSync(JSON.stringify(tracks), { level: 9 }));
  writeFileSync('out/motionlib/build.log.json', JSON.stringify(log, null, 1));
  const byLabel: Record<string, number> = {};
  for (const s of segments) byLabel[s.label] = (byLabel[s.label] ?? 0) + 1;
  console.log(`\n${clips.length} clips, ${segments.length} segments (${segments.filter((s) => s.kind === 'atomic').length} atomic)`);
  console.log(Object.entries(byLabel).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' '));
}

main();
