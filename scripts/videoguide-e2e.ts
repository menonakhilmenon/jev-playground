// Video-guided motion on PUBLIC videos, end to end (docs/video-guided.md). Sources: out/video-guided/SOURCES.md.
//
//   npx tsx scripts/videoguide-e2e.ts frames                 # ffmpeg -> out/video-guided/e2e/<name>/frames
//   npx tsx scripts/videoguide-e2e.ts detect                 # MediaPipe VIDEO mode -> dets.json
//   npx tsx scripts/videoguide-e2e.ts run --yes [--reps 1,2,3]   # A, B, C, D (+ E from the text prompt) clips
//   npx tsx scripts/videoguide-e2e.ts judge --yes [--reps 1,2,3]  # matches-video (VLM, both orders), astra pairwise, realism, Tier 1
//   npx tsx scripts/videoguide-e2e.ts report                 # -> out/video-guided/e2e/report.md + report.json
//   npx tsx scripts/videoguide-e2e.ts strips [--only a,b]    # side-by-side strips (video frame | renders)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { judgeRealismV2 } from '../src/humanoid/realism/v2.js';
import type { Capturer } from '../src/humanoid/capture.js';
import type { FrameDet } from '../src/humanoid/videoguide/track.js';
import { cropPerson, type VideoInput } from '../src/humanoid/videoguide/pipeline.js';
import { OUT, bootCI, fmt, fmtCI, loadCache, mean, runSequence } from './videoguide-lib.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
export const E2E = `${OUT}/e2e`;
mkdirSync(E2E, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16);

export interface VideoSpec { name: string; file: string; move: string; start?: number; dur?: number; facing?: 'camera' | 'auto' }
export const VIDEOS: VideoSpec[] = [
  { name: 'jjburpee', file: 'src.webm', start: 0, dur: 12, facing: 'camera', move: 'Does jumping jacks, then squats down with the hands to the floor, kicks the feet back and in, stands up, and does jumping jacks again' },
  { name: 'armysquat', file: 'src.webm', start: 36.5, dur: 12, facing: 'camera', move: 'Does slow staggered squat jumps: squats down with one foot ahead, touches the floor, jumps up and switches feet' },
  { name: 'armylunge', file: 'src.webm', start: 26, dur: 14, facing: 'camera', move: 'Holding kettlebells, steps forward into a lunge, then steps back to standing, alternating legs' },
  { name: 'farmerwalk', file: 'src.webm', start: 0, dur: 20, move: 'Picks up a kettlebell in one hand, walks away, turns around and walks back carrying it' },
  { name: 'sandwalk', file: 'src.webm', start: 0, dur: 17.8, move: 'Walks slowly along the beach' },
  { name: 'squat', file: 'src.webm', start: 0, dur: 7.1, move: 'Does slow barbell back squats, hands holding the bar on the shoulders' },
  { name: 'parasolturn', file: 'src.gif', move: 'Opens a parasol and turns around' },
  { name: 'dressdance', file: 'src.gif', move: 'Dances, twirling around while holding out her skirt' },
];
const only = val('--only')?.split(',');
const videos = () => VIDEOS.filter((v) => !only || only.includes(v.name));
const FPS = 25;

// ---------------- frames + detect ----------------
function frames() {
  for (const v of videos()) {
    const dir = `${E2E}/${v.name}/frames`;
    if (existsSync(`${E2E}/${v.name}/times.json`) && !has('--fresh')) continue;
    mkdirSync(dir, { recursive: true });
    const src = `${OUT}/raw/${v.name}/${v.file}`;
    let times: number[];
    if (v.file.endsWith('.gif')) {
      // keep the GIF's own frames and their (uneven) timestamps
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-fps_mode', 'passthrough', '-start_number', '0', join(dir, 'f%05d.png')], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      const p = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', src], { encoding: 'utf8' });
      times = p.stdout.trim().split('\n').map((s) => Math.round(Number(s) * 1000));
    } else {
      const args = ['-v', 'error', '-y', ...(v.start ? ['-ss', String(v.start)] : []), '-i', src, ...(v.dur ? ['-t', String(v.dur)] : []), '-vf', `fps=${FPS},scale=-2:'min(720,ih)'`, '-start_number', '0', join(dir, 'f%05d.png')];
      const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      const n = readdirSync(dir).filter((f) => f.endsWith('.png')).length;
      times = Array.from({ length: n }, (_, i) => Math.round((i * 1000) / FPS));
    }
    const n = readdirSync(dir).filter((f) => f.endsWith('.png')).length;
    times = times.slice(0, n);
    writeFileSync(`${E2E}/${v.name}/times.json`, JSON.stringify(times));
    console.log(`[frames] ${v.name}: ${n} frames, ${(times[n - 1] / 1000).toFixed(1)} s`);
  }
}

export const framePath = (v: VideoSpec, i: number) => `${E2E}/${v.name}/frames/f${String(i).padStart(5, '0')}.png`;

async function detect() {
  const { createPoseLandmarker } = await import('../src/humanoid/imagekeys/mediapipe.js');
  const { detectFrames } = await import('../src/humanoid/videoguide/pipeline.js');
  const mp = await createPoseLandmarker({ mode: 'VIDEO' });
  try {
    for (const v of videos()) {
      const out = `${E2E}/${v.name}/dets.json`;
      if (existsSync(out) && !has('--fresh')) continue;
      const times = JSON.parse(readFileSync(`${E2E}/${v.name}/times.json`, 'utf8')) as number[];
      const t0 = performance.now();
      const dets = await detectFrames(mp, times.map((_, i) => framePath(v, i)), times);
      writeFileSync(out, JSON.stringify(dets));
      const ms = (performance.now() - t0) / dets.length;
      writeFileSync(`${E2E}/${v.name}/detect-timing.json`, JSON.stringify({ msPerFrame: ms, frames: dets.length }));
      console.log(`[detect] ${v.name}: ${dets.filter((d) => d.world).length}/${dets.length} frames with a pose, ${ms.toFixed(0)} ms/frame`);
    }
  } finally {
    await mp.close();
  }
}

export async function inputOf(v: VideoSpec): Promise<VideoInput> {
  const dets = JSON.parse(readFileSync(`${E2E}/${v.name}/dets.json`, 'utf8')) as FrameDet[];
  const meta = await sharp(framePath(v, 0)).metadata();
  return { move: v.move, dets, files: dets.map((_, i) => framePath(v, i)), aspect: (meta.width ?? 1) / (meta.height ?? 1), subject: 'person', track: { facing: v.facing ?? 'auto' } };
}

// ---------------- run ----------------
const SC_LIGHT = { rounds: 2, allowReference: false, allowScript: false };
const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: SC_LIGHT, realMotion: 'auto', timeline: 'auto' };
export const clipPath = (v: VideoSpec, variant: string, rep: number) => `${E2E}/${v.name}/clips/${variant}@${rep}.json`;
const IDX = `${E2E}/runs.json`;
type RunMeta = { costUsd: number; latencyMs: number; keys?: number };
const runIdx: Record<string, RunMeta> = existsSync(IDX) ? JSON.parse(readFileSync(IDX, 'utf8')) : {};
/** Per-clip meta (cost, latency) next to the clip, so parallel runs never overwrite each other. */
const metaPath = (v: VideoSpec, variant: string, rep: number) => clipPath(v, variant, rep).replace(/\.json$/, '.meta.json');
const metaOf = (v: VideoSpec, variant: string, rep: number): RunMeta | undefined => (existsSync(metaPath(v, variant, rep)) ? JSON.parse(readFileSync(metaPath(v, variant, rep), 'utf8')) : runIdx[`${v.name}|${variant}|${rep}`]);

async function run() {
  const reps = (val('--reps') ?? '1').split(',').map(Number);
  const paid = has('--yes');
  const variants = (val('--variants') ?? 'A,B,C,D,E').split(',');
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  try {
    for (const v of videos()) {
      mkdirSync(`${E2E}/${v.name}/clips`, { recursive: true });
      const input = await inputOf(v);
      const det = JSON.parse(readFileSync(`${E2E}/${v.name}/detect-timing.json`, 'utf8')) as { msPerFrame: number; frames: number };
      const detectMs = det.msPerFrame * det.frames;
      for (const rep of reps) {
        const t0 = performance.now();
        const vs = await runSequence(`e2e_${v.name}`, input, { paid: paid && variants.some((x) => 'BC'.includes(x)), rep, capturer: cap, policies: ['theory'] });
        const freeMs = performance.now() - t0;
        if (!variants.includes('A')) { /* E-only runs: skip re-saving the video variants */ }
        const save = (name: string, clip: HumanoidClip | undefined, meta: RunMeta) => { if (!clip) return; writeFileSync(clipPath(v, name, rep), JSON.stringify(clip)); writeFileSync(metaPath(v, name, rep), JSON.stringify(meta)); };
        const cache = loadCache(`e2e_${v.name}`);
        const bins = cache.bins[String(rep)] ?? {};
        const binsOf = (idx: number[]) => [...new Set(idx)].map((i) => bins[i]).filter(Boolean);
        const bB = binsOf(vs.keysA.map((k) => k.index));
        if (variants.includes('D')) save('D', vs.D, { costUsd: 0, latencyMs: detectMs + vs.timing.motionMs });
        if (variants.includes('A')) save('A', vs.A, { costUsd: 0, latencyMs: detectMs + vs.timing.motionMs, keys: vs.keysA.length });
        // DM calls run 6 in parallel: wall latency ~ sum / 6
        if (variants.includes('B')) save('B', vs.B, { costUsd: bB.reduce((a, r) => a + r.costUsd, 0), latencyMs: detectMs + vs.timing.motionMs + bB.reduce((a, r) => a + r.latencyMs, 0) / 6, keys: vs.keysA.length });
        // B-head: the fill-in restricted to the head (the only part that helped on the GT set); same readings as B
        if (variants.includes('B')) save('Bhd', vs.ablate?.['B:head'], { costUsd: bB.reduce((a, r) => a + r.costUsd, 0), latencyMs: detectMs + vs.timing.motionMs + bB.reduce((a, r) => a + r.latencyMs, 0) / 6, keys: vs.keysA.length });
        if (variants.includes('C') && vs.choose && vs.C) {
          const bC = binsOf(vs.choose.keep);
          save('C', vs.C, { costUsd: vs.choose.spend.reduce((a, s) => a + s.costUsd, 0) + bC.reduce((a, r) => a + r.costUsd, 0), latencyMs: detectMs + vs.timing.motionMs + vs.choose.spend.reduce((a, s) => a + s.latencyMs, 0) + bC.reduce((a, r) => a + r.latencyMs, 0) / 6, keys: vs.choose.keep.length });
        }
        if (variants.includes('E') && paid && !existsSync(clipPath(v, 'E', rep))) {
          const e = await runE(v.move, rep);
          save('E', e.clip, { costUsd: e.costUsd, latencyMs: e.ms });
        }
        console.log(`[run] ${v.name} r${rep}: keys A ${vs.keysA.length}${vs.choose ? ` C ${vs.choose.keep.length}` : ''}, free ${freeMs.toFixed(0)} ms${existsSync(clipPath(v, 'E', rep)) ? ', E ok' : ''}`);
      }
    }
  } finally {
    await cap.close();
  }
}

async function runE(prompt: string, rep: number): Promise<{ clip: HumanoidClip; costUsd: number; ms: number }> {
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'vg-e-'));
  const svc = new HumanoidService({ statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, log: () => {} });
  const t0 = performance.now();
  try {
    const seed = parseInt(hash(`${prompt}|${rep}`).slice(0, 8), 16) >>> 0;
    const r = (await svc.run({ prompt, seed, ...UI } as never)) as { decision: { costUsd?: number; plan: { costUsd?: number } }; clip: HumanoidClip; selfCorrect?: { costUsd?: number } };
    const costUsd = (r.decision.costUsd ?? 0) + (r.decision.plan.costUsd ?? 0) + (r.selfCorrect?.costUsd ?? 0);
    return { clip: r.clip, costUsd, ms: performance.now() - t0 };
  } finally {
    await svc.drain();
    await svc.close();
  }
}

// ---------------- judge ----------------
const VAR = ['A', 'B', 'C', 'D', 'E', 'Bhd'] as const;
/** Bhd (head-only fill) is judged only against A, D and E, to keep the pair count down. */
const judgedPair = (a: string, b: string) => !(a === 'Bhd' || b === 'Bhd') || ['A', 'D', 'E'].includes(a === 'Bhd' ? b : a);
const JC = `${E2E}/judge-cache.json`;
const jc: Record<string, any> = existsSync(JC) ? JSON.parse(readFileSync(JC, 'utf8')) : {};
const saveJc = () => writeFileSync(JC, JSON.stringify(jc));
export const loadClip = (v: VideoSpec, variant: string, rep: number): HumanoidClip | undefined => (existsSync(clipPath(v, variant, rep)) ? JSON.parse(readFileSync(clipPath(v, variant, rep), 'utf8')) : undefined);

/** N evenly spaced times inside the video (ms from its start). */
export const stripTimes = (times: number[], n = 6) => Array.from({ length: n }, (_, i) => times[Math.round(((i + 0.5) * (times.length - 1)) / n)]);

export async function videoRow(v: VideoSpec, input: VideoInput, ts: number[], W: number, H: number): Promise<Buffer[]> {
  const times = input.dets.map((d) => d.tMs);
  return Promise.all(ts.map(async (t) => {
    const i = times.indexOf(t);
    const crop = await cropPerson(readFileSync(input.files[i]), input.dets[i].image, 0.25);
    return sharp(crop).resize(W, H, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
  }));
}

export async function renderRow(cap: Capturer, clip: HumanoidClip, ts: number[], W: number, H: number): Promise<Buffer[]> {
  const t = ts.map((x) => Math.min(x, clip.durationMs));
  return cap.frames(clip, t, { view: 'front', width: W, height: H, follow: true });
}

export async function grid(rows: Array<[string, Buffer[]]>, W: number, H: number): Promise<Buffer> {
  const LW = 110;
  const comps: { input: Buffer; left: number; top: number }[] = [];
  let top = 0;
  for (const [label, pngs] of rows) {
    comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${LW}" height="${H}"><text x="6" y="${H / 2}" font-family="Helvetica" font-size="15" font-weight="700">${label}</text></svg>`), left: 0, top });
    for (let i = 0; i < pngs.length; i++) comps.push({ input: await sharp(pngs[i]).resize(W, H, { fit: 'contain', background: '#f4f1ec' }).png().toBuffer(), left: LW + i * W, top });
    top += H + 6;
  }
  const n = Math.max(...rows.map((r) => r[1].length));
  return sharp({ create: { width: LW + n * W, height: top, channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
}

export const MATCH_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    observations: { type: 'string', description: 'Column by column, briefly: what the person does, and how each mannequin row compares.' },
    pose_match: { type: 'string', enum: ['1', '2', 'tie'], description: "Which mannequin row reproduces the person's body pose more closely across the columns (arms, legs, torso lean, head, level, facing)?" },
    timing_match: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which mannequin row is in step with the person over time (each column is the same instant)?' },
    overall_match: { type: 'string', enum: ['1', '2', 'tie'], description: 'Overall, which mannequin row better reproduces the motion in the video?' },
    reason: { type: 'string', description: 'One or two sentences.' },
  },
  required: ['observations', 'pose_match', 'timing_match', 'overall_match', 'reason'],
};
export const MATCH_SYSTEM = 'You compare two 3D mannequin animations with a reference video of a real person. Row "video" shows frames of the person; row 1 and row 2 show the two mannequins at exactly the same instants (columns). The mannequins may be framed differently and are seen from the camera position of the video. Judge only how faithfully each mannequin reproduces the person\'s motion; ignore rendering style, body shape, clothing, props and background. Answer "tie" only when they are genuinely equivalent.';

async function judge() {
  const reps = (val('--reps') ?? '1').split(',').map(Number);
  if (!has('--yes')) { console.log('judge: paid; add --yes'); return; }
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const cap = await createCapturer();
  const W = 150, H = 225;
  const jobs: Array<() => Promise<void>> = [];
  try {
    for (const v of videos()) {
      const input = await inputOf(v);
      const times = input.dets.map((d) => d.tMs);
      const ts = stripTimes(times, 6);
      const vrow = await videoRow(v, input, ts, W, H);
      for (const rep of reps) {
        const clips = Object.fromEntries(VAR.map((x) => [x, loadClip(v, x, rep)]).filter(([, c]) => c)) as Record<string, HumanoidClip>;
        // free judges
        for (const [name, c] of Object.entries(clips)) {
          const k = `free|${v.name}|${name}|${rep}|${c.id}`;
          if (jc[k]) continue;
          const tr = sampleTrace(c, recommendedSampleCount(c));
          const t1 = runHumanoidChecks(c, tr);
          const rz = judgeRealism(c);
          let v2: number | undefined;
          try { v2 = judgeRealismV2(c).score; } catch { v2 = undefined; }
          jc[k] = { tier1: t1.filter((x) => x.pass).length / t1.length, hardFails: t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length, fails: t1.filter((x) => !x.pass).map((x) => x.name), realism: rz.score, realismV2: v2, durationMs: c.durationMs };
        }
        saveJc();
        const rowsOf = new Map<string, Buffer[]>();
        for (const [name, c] of Object.entries(clips)) rowsOf.set(name, await renderRow(cap, c, ts, W, H));
        const boards = new Map<string, Buffer>();
        for (const [name, c] of Object.entries(clips)) {
          const bp = `${E2E}/${v.name}/boards/${name}@${rep}-${c.id}.png`;
          if (!existsSync(bp)) {
            mkdirSync(`${E2E}/${v.name}/boards`, { recursive: true });
            writeFileSync(bp, (await evidenceBoard(c, sampleTrace(c, Math.max(48, recommendedSampleCount(c))), { capturer: cap })).png);
          }
          boards.set(name, readFileSync(bp));
        }
        const names = Object.keys(clips);
        for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
          const a = names[i], b = names[j];
          if (!judgedPair(a, b)) continue;
          const ca = clips[a], cb = clips[b];
          // matches-video (both orders, blind)
          const mk = `match|${v.name}|${rep}|${ca.id}|${cb.id}`;
          if (!jc[mk]) jobs.push(async () => {
            const img = async (first: string, second: string) => grid([['video', vrow], ['1', rowsOf.get(first)!], ['2', rowsOf.get(second)!]], W, H);
            const call = async (first: string, second: string) => {
              for (let att = 0; att < 4; att++) {
                try {
                  const r = await callVision({ system: MATCH_SYSTEM, text: `The person in the video: ${JSON.stringify(v.move)}. Compare mannequin rows 1 and 2 with the video row.`, images: [await img(first, second)], schemaName: 'video_match', schema: MATCH_SCHEMA }, { model: 'gpt-6.3-astra', reasoningEffort: 'low', maxOutputTokens: 6000, timeoutMs: 180_000 });
                  return { json: r.json as Record<string, string>, costUsd: estimateCost('gpt-6.3-astra', r.inputTokens ?? 0, r.outputTokens ?? 0), latencyMs: r.latencyMs };
                } catch (e) { if (att === 3) throw e; await new Promise((res) => setTimeout(res, 3000 * (att + 1))); }
              }
              throw new Error('unreachable');
            };
            const [ab, ba] = await Promise.all([call(a, b), call(b, a)]);
            jc[mk] = { a, b, verdict: combineOrders(ab.json, ba.json, ['pose_match', 'timing_match', 'overall_match']), raw: [ab.json, ba.json], costUsd: ab.costUsd + ba.costUsd };
            saveJc();
          });
          // astra pairwise motion judge on evidence boards
          const pk = `astra|${v.name}|${rep}|${ca.id}|${cb.id}`;
          if (!jc[pk]) jobs.push(async () => {
            const A = boards.get(a)!, B = boards.get(b)!;
            const [ab, ba] = await Promise.all([videoPairOnce(v.move, A, B, { model: 'gpt-6.3-astra' }), videoPairOnce(v.move, B, A, { model: 'gpt-6.3-astra' })]);
            jc[pk] = { a, b, verdict: combineOrders(ab.json, ba.json, PAIR_KEYS), raw: [ab.json, ba.json], costUsd: ab.costUsd + ba.costUsd };
            saveJc();
          });
        }
      }
    }
    console.log(`[judge] ${jobs.length} paid pair jobs`);
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        try { await job(); } catch (e) { console.log(`  job failed: ${(e as Error).message.slice(0, 200)}`); }
        if (++done % 10 === 0) console.log(`  ${done}/${jobs.length}`);
      }
    }));
  } finally {
    await cap.close();
  }
}

// ---------------- report ----------------
function report() {
  const reps = (val('--reps') ?? '1,2,3').split(',').map(Number);
  const lines: string[] = ['# Video-guided motion on public videos: end-to-end judges', ''];
  const vids = videos();
  // free judges
  const free = (v: VideoSpec, name: string, rep: number) => { const c = loadClip(v, name, rep); return c ? jc[`free|${v.name}|${name}|${rep}|${c.id}`] : undefined; };
  lines.push('## Per-variant (mean over videos x reps) [95% CI]', '', '| variant | n | realism v1 | realism v2 | Tier 1 pass | hard fails / clip | dur / video dur | $ / clip | latency s / clip |', '|---|---|---|---|---|---|---|---|---|');
  // only judgements of the clips as they are now (the cache keeps verdicts on older clip versions too)
  const isCurrent = (k: string, r: { a: string; b: string }) => {
    const [, vn, rep, ida, idb] = k.split('|');
    const v = vids.find((x) => x.name === vn);
    return !!v && loadClip(v, r.a, Number(rep))?.id === ida && loadClip(v, r.b, Number(rep))?.id === idb;
  };
  const videoDur = (v: VideoSpec) => { const t = JSON.parse(readFileSync(`${E2E}/${v.name}/times.json`, 'utf8')) as number[]; return t[t.length - 1]; };
  for (const name of VAR) {
    const fs = vids.flatMap((v) => reps.map((r) => ({ f: free(v, name, r), v, r, m: metaOf(v, name, r) }))).filter((x) => x.f);
    if (!fs.length) continue;
    const col = (g: (x: any) => number, d = 3) => `${fmt(mean(fs.map(g)), d)} ${fmtCI(bootCI(fs.map(g)), d)}`;
    lines.push(`| ${name} | ${fs.length} | ${col((x) => x.f.realism)} | ${col((x) => x.f.realismV2 ?? NaN)} | ${col((x) => x.f.tier1, 2)} | ${fmt(mean(fs.map((x) => x.f.hardFails)), 2)} | ${fmt(mean(fs.map((x) => x.f.durationMs / videoDur(x.v))), 2)} | ${fmt(mean(fs.map((x) => x.m?.costUsd ?? NaN)), 4)} | ${fmt(mean(fs.map((x) => (x.m?.latencyMs ?? NaN) / 1000)), 1)} |`);
  }
  // pairwise tallies
  for (const [kind, keys] of [['match', ['overall_match', 'pose_match', 'timing_match']], ['astra', ['natural', 'weight', 'timing', 'overall', 'matches_prompt']]] as const) {
    lines.push('', `## ${kind === 'match' ? 'Matches the video (astra VLM, video row vs two render rows, both orders; disagreement = tie)' : 'Astra pairwise motion judge (evidence boards, both orders)'}`, '', `| pair | ${keys.join(' | ')} |`, `|---|${keys.map(() => '---').join('|')}|`);
    const pairs = new Map<string, Record<string, [number, number, number]>>();
    for (const [k, r] of Object.entries(jc)) {
      if (!k.startsWith(kind + '|') || !isCurrent(k, r)) continue;
      const [, vn, rep] = k.split('|');
      if (!vids.some((v) => v.name === vn) || !reps.includes(Number(rep))) continue;
      const [a, b] = [r.a, r.b].sort();
      const flip = a !== r.a;
      const key = `${a} vs ${b}`;
      const t = pairs.get(key) ?? Object.fromEntries(keys.map((x) => [x, [0, 0, 0]]));
      for (const x of keys) {
        const vv = r.verdict[x];
        const w = vv === 'tie' ? 2 : (vv === 'a') !== flip ? 0 : 1;
        t[x][w]++;
      }
      pairs.set(key, t);
    }
    for (const [key, t] of [...pairs.entries()].sort()) lines.push(`| ${key} | ${keys.map((x) => `${t[x][0]}-${t[x][1]} (${t[x][2]})`).join(' | ')} |`);
  }
  // per-variant win rate on matches-video overall (Bradley-Terry-free: share of decisive wins, ties = 0.5)
  lines.push('', '## Matches-the-video score per variant (share of pairwise comparisons won, ties = 0.5) [CI over videos x reps]', '', '| variant | overall | pose | timing |', '|---|---|---|---|');
  for (const name of VAR) {
    const per = (x: string) => {
      const xs: number[] = [];
      for (const v of vids) for (const rep of reps) {
        const rs = Object.entries(jc).filter(([k, r]) => k.startsWith(`match|${v.name}|${rep}|`) && (r.a === name || r.b === name) && isCurrent(k, r)).map(([, r]) => r);
        if (!rs.length) continue;
        xs.push(mean(rs.map((r) => { const vv = r.verdict[x]; if (vv === 'tie') return 0.5; return (vv === 'a') === (r.a === name) ? 1 : 0; })));
      }
      return `${fmt(mean(xs), 2)} ${fmtCI(bootCI(xs), 2)}`;
    };
    lines.push(`| ${name} | ${per('overall_match')} | ${per('pose_match')} | ${per('timing_match')} |`);
  }
  const paid = Object.values(jc).reduce((a: number, r: any) => a + (r.costUsd ?? 0), 0);
  const cur = Object.entries(jc).filter(([k, r]) => (k.startsWith('match|') || k.startsWith('astra|')) && isCurrent(k, r));
  lines.push('', `Judge spend: $${cur.reduce((a, [, r]) => a + (r.costUsd ?? 0), 0).toFixed(2)} for these ${cur.length} pair judgements (2 calls each); $${paid.toFixed(2)} in all, counting earlier clip versions.`);
  writeFileSync(`${E2E}/report.md`, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

// ---------------- strips ----------------
async function strips() {
  const rep = Number(val('--rep', '1'));
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const W = 170, H = 255;
  try {
    mkdirSync(`${E2E}/strips`, { recursive: true });
    for (const v of videos()) {
      const input = await inputOf(v);
      const ts = stripTimes(input.dets.map((d) => d.tMs), 8);
      const rows: Array<[string, Buffer[]]> = [['video', await videoRow(v, input, ts, W, H)]];
      for (const name of VAR) {
        const c = loadClip(v, name, rep);
        if (c) rows.push([name, await renderRow(cap, c, ts, W, H)]);
      }
      writeFileSync(`${E2E}/strips/${v.name}.png`, await grid(rows, W, H));
      console.log(`[strips] ${E2E}/strips/${v.name}.png`);
    }
  } finally {
    await cap.close();
  }
}

// run only as a script (scripts/videoguide-layers.ts imports the helpers above)
const isMain = /videoguide-e2e\.ts$/.test(process.argv[1] ?? '');
const main = { frames: async () => frames(), detect, run, judge, report: async () => report(), strips }[cmd as 'run'];
if (isMain) {
  if (!main) { console.log('usage: frames | detect | run --yes | judge --yes | report | strips'); process.exit(1); }
  Promise.resolve().then(main).catch((e) => { console.error(e); process.exit(1); });
}
