// Feedback and visual self-correct on a layered timeline (docs/timeline.md). Both work on ONE track action at a time.
//
// TimelineReviser (feedback -> new version):
//   target  the action the user clicked (targetAction), else the track the feedback names ("left arm", "head") and
//           its action in the user's beats / the longest one, else every action (clip-level feedback).
//   fast    deterministic edits of the target action, no call: earlier / later / faster / slower / bigger / smaller /
//           longer / shorter / more or fewer repeats / hold / let go. The rest of the timeline stays byte-identical.
//   llm     anything else: the timeline writer's model edits the timeline JSON (only what the feedback asks for), the
//           result is normalized, the CHANGED actions are re-decided in one Decisions call and the unchanged actions
//           keep their decisions verbatim.
// TimelineSelfCorrector (render -> verify -> correct, one round):
//   one front-3/4 frame per visible action at its arrival time, one Decisions call with a predicate per action
//   ("does the right arm do <action>?"); an action under PASS gets its next-best pose from its own pose
//   distribution (no extra call), kept only when the re-render passes and Tier 1 adds no hard failure.
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import { callResponsesJson, type ResponsesOptions } from '../direct/responses.js';
import { SCRIPT_MODES, type ScriptMode } from '../direct/script.js';
import type { PoseOption } from '../direct/options.js';
import { checkFastOn, HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/index.js';
import { compileClip, compileClipDetailed } from '../compile.js';
import { sampleTrace } from '../sample.js';
import type { AnimationScript, HumanoidClip, SequenceDecision, Tempo } from '../types.js';
import type { SelfCorrectReport, SCBeatVerify, SCCorrection } from '../direct/selfcorrect.js';
import type { RenderView } from '../direct/selfcorrect.js';
import { TimelineDirector, withTimeline } from './decide.js';
import { TIMELINE_SCHEMA, formatTimeline, normalizeTimeline, timelineInstructions, timelineToScript } from './script.js';
import { ACTION_SIZES, SIZE_FACTOR, TRACKS, TRACK_LABEL, visibleActions, type ActionDecision, type TimelineAction, type TimelineDecision, type TimelineScript, type TrackName } from './types.js';
import type { TimelineTrackInfo } from './compile.js';

// ---------------- target ----------------
const TRACK_WORDS: [TrackName, RegExp][] = [
  ['left_arm', /\bleft (arm|hand|elbow|wrist)\b/i],
  ['right_arm', /\bright (arm|hand|elbow|wrist)\b/i],
  ['head', /\b(head|gaze|eyes?|look(s|ing)?|glance\w*|nod\w*|face)\b/i],
  ['spine', /\b(torso|spine|chest|back|lean\w*|bow\w*|hunch\w*|posture)\b/i],
  ['legs', /\b(legs?|feet|foot|walk\w*|step\w*|knees?|sit\w*|stand\w*|crouch\w*|squat\w*|weight)\b/i],
];

/** Actions a feedback is about: the clicked one, else the named track's action (in the user's beats if given), else none (= all). */
export function targetActions(tld: TimelineDecision, feedback: string, targetAction?: string, targetBeats?: number[]): ActionDecision[] {
  if (targetAction) {
    const a = tld.actions.find((x) => x.id === targetAction);
    if (a) return [a];
  }
  const tracks = TRACK_WORDS.filter(([, re]) => re.test(feedback)).map(([t]) => t);
  const arms = /\b(arms?|hands?)\b/i.test(feedback) && !tracks.some((t) => t.endsWith('_arm')) ? (['left_arm', 'right_arm'] as TrackName[]) : [];
  const want = [...new Set([...tracks, ...arms])];
  if (!want.length) return [];
  const out: ActionDecision[] = [];
  for (const t of want) {
    let mine = tld.actions.filter((a) => a.track === t);
    if (targetBeats?.length && mine.some((a) => targetBeats.includes(a.beat))) mine = mine.filter((a) => targetBeats.includes(a.beat));
    if (!mine.length) continue;
    out.push(mine.reduce((p, c) => (c.endMs - c.startMs > p.endMs - p.startMs ? c : p)));
  }
  return out;
}

// ---------------- fast path ----------------
export type FastEdit = 'earlier' | 'later' | 'faster' | 'slower' | 'bigger' | 'smaller' | 'longer' | 'shorter' | 'more_repeats' | 'fewer_repeats' | 'hold' | 'release';
const FAST_RULES: [FastEdit, RegExp][] = [
  ['earlier', /\b(earlier|sooner|start(s)? (too )?late|too late)\b/i],
  ['later', /\b(later|start(s)? (too )?(early|soon)|too (early|soon)|wait (a bit|longer) before)\b/i],
  ['more_repeats', /\b(more (times|waves?|nods?|repeats?|reps?)|keep (waving|nodding|going)|again)\b/i],
  ['fewer_repeats', /\b(fewer|less) (times|waves?|nods?|repeats?|reps?)|\bonly once\b/i],
  ['faster', /\b(faster|quicker|snappier|speed (it )?up|too slow|more quickly)\b/i],
  ['slower', /\b(slower|slow (it )?down|too fast|more slowly|gentler|calmer)\b/i],
  ['bigger', /\b(bigger|larger|more (exaggerated|emphatic|pronounced|dramatic)|higher|wider|too (small|subtle))\b/i],
  ['smaller', /\b(smaller|subtler|more subtle|less (exaggerated|dramatic)|tone (it )?down|too (big|much|large))\b/i],
  ['longer', /\b(longer|hold (it )?longer|linger|stay (there )?longer|too short)\b/i],
  ['shorter', /\b(shorter|too long|cut (it )?short|less time)\b/i],
  ['release', /\b(let (it )?go|relax (it )?after|drop (it|the arm) after|don'?t hold)\b/i],
  ['hold', /\b(keep (it|the pose)|hold (the pose|it there)|stay (in|there))\b/i],
];
/** Fast edits a feedback asks for (deterministic; empty = not a fast-path feedback). */
export function fastEdits(feedback: string): FastEdit[] {
  const f = feedback.trim();
  // anything asking for a different movement needs the writer
  if (/\b(instead|rather than|wrong|not (a|the)|should (be|do)|make (him|her|them|it) (do|look)|change (it )?to|replace|add|remove|also|then)\b/i.test(f)) return [];
  return FAST_RULES.filter(([, re]) => re.test(f)).map(([e]) => e);
}
export const FAST_SHIFT_MS = 300;
const TEMPI: Tempo[] = ['slow', 'normal', 'snappy'];
const step = <T>(xs: readonly T[], x: T, d: number): T => xs[Math.max(0, Math.min(xs.length - 1, xs.indexOf(x) + d))];

/** Apply fast edits to some actions of a timeline decision (and the matching script actions). Pure. */
export function applyFastEdits(tld: TimelineDecision, tl: TimelineScript, ids: string[], edits: FastEdit[]): { tld: TimelineDecision; tl: TimelineScript; applied: string[] } {
  const applied: string[] = [];
  const acts = tld.actions.map((a) => ({ ...a }));
  const sacts = tl.actions.map((a) => ({ ...a }));
  for (const id of ids) {
    const a = acts.find((x) => x.id === id);
    const s = sacts.find((x) => x.id === id);
    if (!a || !s) continue;
    const sameTrack = acts.filter((x) => x.track === a.track).sort((x, y) => x.startMs - y.startMs);
    const k = sameTrack.indexOf(a);
    const prevEnd = k > 0 ? sameTrack[k - 1].endMs : 0;
    const nextStart = k + 1 < sameTrack.length ? sameTrack[k + 1].startMs : Infinity;
    const shift = (d: number) => {
      const dd = Math.max(prevEnd - a.startMs, Math.min(d, nextStart - a.endMs));
      a.startMs += dd; a.endMs += dd;
      return dd;
    };
    for (const e of edits) {
      let note = '';
      if (e === 'earlier') note = `${a.id} ${shift(-FAST_SHIFT_MS)} ms`;
      else if (e === 'later') note = `${a.id} +${shift(FAST_SHIFT_MS)} ms`;
      else if (e === 'faster') { a.tempo = step(TEMPI, a.tempo, 1); note = `${a.id} tempo ${a.tempo}`; }
      else if (e === 'slower') { a.tempo = step(TEMPI, a.tempo, -1); note = `${a.id} tempo ${a.tempo}`; }
      else if (e === 'bigger' || e === 'smaller') {
        const sizes = ACTION_SIZES.map((x) => SIZE_FACTOR[x]);
        const i = sizes.reduce((bi, v, j) => (Math.abs(v - a.size) < Math.abs(sizes[bi] - a.size) ? j : bi), 0);
        const ni = Math.max(0, Math.min(sizes.length - 1, i + (e === 'bigger' ? 1 : -1)));
        a.size = ni === i ? (e === 'bigger' ? Math.min(1, a.size + 0.1) : Math.max(0.4, a.size - 0.15)) : sizes[ni];
        a.size = Math.round(a.size * 100) / 100;
        note = `${a.id} size ${a.size}`;
      } else if (e === 'longer') { a.endMs = Math.min(nextStart, a.endMs + 600); note = `${a.id} ends ${a.endMs} ms`; }
      else if (e === 'shorter') { a.endMs = Math.max(a.startMs + 400, a.endMs - 500); note = `${a.id} ends ${a.endMs} ms`; }
      else if (e === 'more_repeats') { a.cycles = Math.min(8, (a.cycles ?? 2) + 2); note = `${a.id} x${a.cycles}`; }
      else if (e === 'fewer_repeats') { a.cycles = Math.max(1, (a.cycles ?? 3) - 1); note = `${a.id} x${a.cycles}`; }
      else if (e === 'hold') { a.hold = true; note = `${a.id} holds`; }
      else if (e === 'release') { a.hold = false; note = `${a.id} releases`; }
      if (note) applied.push(note);
    }
    s.start = Math.round(a.startMs / 100) / 10;
    s.end = Math.round(a.endMs / 100) / 10;
    s.hold = a.hold;
    if (a.cycles !== undefined) s.cycles = a.cycles;
  }
  return { tld: { ...tld, actions: acts }, tl: { ...tl, actions: sacts }, applied };
}

// ---------------- LLM path ----------------
/** A timeline script back in the writer's JSON shape (the reviser edits it). */
export function timelineToRaw(script: AnimationScript): Record<string, unknown> {
  const tl = script.timeline!;
  const c = script.character;
  return {
    character: { emotion: c.emotion, energy: c.energy, style: c.style, archetype: c.archetype ?? '', adjectives: c.adjectives ?? [] },
    beats: tl.beats.map((b) => ({ label: b.label, intent: b.intent, emotion: b.emotion, start: b.start, end: b.end })),
    tracks: Object.fromEntries(TRACKS.map((t) => [t, tl.actions.filter((a) => a.track === t).map((a) => ({ start: a.start, end: a.end, action: a.action, intent: a.intent, size: a.size, easing: a.easing, cycles: a.cycles, hold: a.hold, beat: a.beat }))])),
  };
}

const sameAction = (a: TimelineAction, b: TimelineAction) => a.track === b.track && a.action === b.action && a.start === b.start && a.end === b.end && a.size === b.size && a.easing === b.easing && a.cycles === b.cycles && a.hold === b.hold;

export interface TimelineReviseInput {
  decision: SequenceDecision;
  feedback: string;
  targetAction?: string;
  targetBeats?: number[];
  history?: string[];
  mode?: ScriptMode;
  forcePath?: 'fast' | 'llm';
}
export interface TimelineReviseOutput {
  decision: SequenceDecision;
  path: 'fast' | 'llm';
  targets: string[];
  changed: string[];
  applied: string[];
  explanation?: string;
  costUsd: number;
  latencyMs: number;
}

export interface TimelineReviserOptions {
  poses: PoseOption[];
  callFn?: typeof callDecisions;
  call?: CallOptions;
  responses?: ResponsesOptions;
  /** Replace the LLM edit call (tests). */
  editFn?: (developer: string, user: string, mode: ScriptMode) => Promise<{ parsed: unknown; costUsd: number }>;
  log?: (m: string) => void;
}

export class TimelineReviser {
  constructor(readonly opts: TimelineReviserOptions) {}

  async revise(inp: TimelineReviseInput): Promise<TimelineReviseOutput> {
    const t0 = performance.now();
    const d = inp.decision;
    const tld = d.timeline!;
    const script = d.plan.script!;
    const tl = script.timeline!;
    const targets = targetActions(tld, inp.feedback, inp.targetAction, inp.targetBeats);
    const edits = fastEdits(inp.feedback);
    const fast = inp.forcePath === 'fast' || (inp.forcePath !== 'llm' && edits.length > 0);
    if (fast) {
      const ids = (targets.length ? targets : tld.actions.filter((a) => visibleActions(tld.actions).has(a.id))).map((a) => a.id);
      const r = applyFastEdits(tld, tl, ids, edits.length ? edits : ['bigger']);
      const sc: AnimationScript = { ...script, timeline: r.tl };
      return { decision: withTimeline(d, r.tld, sc), path: 'fast', targets: ids, changed: ids, applied: r.applied, costUsd: 0, latencyMs: performance.now() - t0 };
    }
    // LLM: edit the timeline JSON, then re-decide only the changed actions
    const mode = inp.mode ?? 'fast';
    const developer = `${timelineInstructions(false)}\n\nYou are REVISING an existing layered timeline after the user's feedback. Return the whole timeline in the same JSON shape. ` +
      'Change only what the feedback asks for (the targeted action(s) when given); copy every other action, beat and the character VERBATIM (same text, times, size, easing, cycles, hold).';
    const user = [
      `Prompt: ${JSON.stringify(d.prompt)}`,
      `Current timeline:\n${JSON.stringify(timelineToRaw(script))}`,
      ...(inp.history?.length ? [`Earlier feedback (already applied): ${inp.history.map((h) => JSON.stringify(h)).join('; ')}`] : []),
      targets.length ? `The feedback is about: ${targets.map((a) => `${TRACK_LABEL[a.track]} action "${tl.actions.find((x) => x.id === a.id)?.action}" (${(a.startMs / 1000).toFixed(1)}-${(a.endMs / 1000).toFixed(1)} s)`).join('; ')}` : 'The feedback is about the whole clip.',
      `Feedback: ${JSON.stringify(inp.feedback)}`,
    ].join('\n');
    const edit = this.opts.editFn ?? (async (dev: string, u: string, m: ScriptMode) => {
      const v = SCRIPT_MODES[m];
      const r = await callResponsesJson<unknown>({ developer: dev, user: u, schemaName: 'layered_timeline', schema: TIMELINE_SCHEMA as unknown as Record<string, unknown> }, { model: v.model, reasoningEffort: v.reasoningEffort, timeoutMs: 90_000, ...(this.opts.responses ?? {}) }, 'SCRIPT_MODEL');
      return { parsed: r.parsed, costUsd: r.costUsd };
    });
    const e = await edit(developer, user, mode);
    const tl2 = normalizeTimeline(e.parsed);
    if (!tl2.actions.length) throw new Error('timeline reviser returned no actions');
    const script2 = timelineToScript(e.parsed, tl2);
    const plan2 = { ...d.plan, ...{ beats: script2.beats.map((b, index) => ({ index, phrase: b.action })) }, script: script2 };
    const fresh = await new TimelineDirector({ ...(this.opts.callFn ? { callFn: this.opts.callFn } : {}), ...(this.opts.call ? { call: this.opts.call } : {}), log: this.opts.log }).decide(plan2, this.opts.poses);
    // unchanged actions keep their old decisions (ids follow the new script)
    const changed: string[] = [];
    const tlFresh = fresh.plan.script!.timeline!;
    const acts = fresh.timeline!.actions.map((na) => {
      const ns = tlFresh.actions.find((x) => x.id === na.id)!;
      const os = tl.actions.find((x) => sameAction(x, ns));
      const od = os && tld.actions.find((x) => x.id === os.id);
      if (od) return { ...od, id: na.id, beat: na.beat };
      changed.push(na.id);
      return na;
    });
    const out: SequenceDecision = {
      ...fresh,
      timeline: { ...fresh.timeline!, actions: acts },
      ...(d.personality ? { personality: d.personality } : {}),
      ...(d.lively ? { lively: d.lively } : {}),
      costUsd: (fresh.costUsd ?? 0) + e.costUsd,
    };
    return { decision: withTimeline(out, out.timeline!, out.plan.script), path: 'llm', targets: targets.map((a) => a.id), changed, applied: [], costUsd: e.costUsd + (fresh.costUsd ?? 0), latencyMs: performance.now() - t0 };
  }
}

// ---------------- self-correct ----------------
export const TL_SC_PASS = 0.5;
export interface TimelineSelfCorrectDeps {
  frames: (clip: HumanoidClip, times: number[], view: RenderView) => Promise<Buffer[]>;
  callFn?: typeof callDecisions;
  call?: CallOptions;
  saveFrame?: (name: string, png: Buffer) => string | undefined;
  log?: (m: string) => void;
}

/** Per visible action: the time its key pose is reached (ms on the clip clock). */
export function actionKeyTimes(d: SequenceDecision): { a: ActionDecision; t: number }[] {
  const info = (compileClipDetailed(d) as unknown as { tracks?: TimelineTrackInfo }).tracks;
  const vis = visibleActions(d.timeline!.actions);
  return d.timeline!.actions.filter((a) => vis.has(a.id) && info?.actions[a.id]).map((a) => {
    const w = info!.actions[a.id];
    return { a, t: Math.round(Math.min(w.sustainEnd, w.arrive + 0.25 * Math.max(0, w.sustainEnd - w.arrive))) };
  });
}

const PART_SAY: Record<TrackName, string> = { legs: 'legs and stance', spine: 'torso', head: 'head', left_arm: "left arm (the character's own left)", right_arm: "right arm (the character's own right)" };

export class TimelineSelfCorrector {
  constructor(readonly deps: TimelineSelfCorrectDeps) {}

  private hard(clip: HumanoidClip, d: SequenceDecision): number {
    try { return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d, checkFastOn() ? { only: HUMANOID_HARD_CHECKS } : {}).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).length; } catch { return 0; }
  }

  /** Verify each visible action at its key time (one call); returns P(pass) per action id. */
  async verify(d: SequenceDecision, clip: HumanoidClip, feedback?: string): Promise<{ p: Record<string, number>; times: Record<string, number>; frames: Record<string, string>; costUsd: number; ms: number }> {
    const t0 = performance.now();
    const keys = actionKeyTimes(d);
    const tl = d.plan.script!.timeline!;
    if (!keys.length) return { p: {}, times: {}, frames: {}, costUsd: 0, ms: 0 };
    const imgs = await this.deps.frames(clip, keys.map((k) => k.t), 'front34');
    const frames: Record<string, string> = {};
    keys.forEach((k, i) => { const u = this.deps.saveFrame?.(`tl_${clip.id}_${k.a.id}`, imgs[i]); if (u) frames[k.a.id] = u; });
    const questions: DecisionQuestion[] = keys.map((k, i) => ({
      type: 'predicate', name: `${k.a.id}__ok`,
      instructions: `Image ${i + 1} is the frame where the ${PART_SAY[k.a.track]} should have reached this direction: ${JSON.stringify(tl.actions.find((x) => x.id === k.a.id)?.action ?? k.a.pose)}. ` +
        `Judge ONLY the ${PART_SAY[k.a.track]}. Is the direction visibly carried out (roughly right is enough)?`,
    }));
    const call = this.deps.callFn ?? callDecisions;
    const r = await call({
      input: [{ role: 'developer', content: 'You check rendered frames of a humanoid animation (a plain wooden mannequin) against an animator\'s per-part directions. Left and right are the character\'s own.' },
        { role: 'user', content: `Prompt: ${JSON.stringify(d.prompt)}${feedback ? `\nUser feedback: ${JSON.stringify(feedback)}` : ''}\nOne image per direction, in order.` }],
      questions, images: imgs.map((data) => ({ data })),
    }, { timeoutMs: 45_000, ...(this.deps.call ?? {}) });
    const p: Record<string, number> = {};
    for (const k of keys) {
      const a: DecisionAnswer | undefined = r.byName[`${k.a.id}__ok`];
      p[k.a.id] = a && a.type === 'predicate' ? a.probability : 0.5;
    }
    return { p, times: Object.fromEntries(keys.map((k) => [k.a.id, k.t])), frames, costUsd: r.costUsd, ms: performance.now() - t0 };
  }

  /** One verify -> correct (next-best pose from the action's own distribution) -> re-verify round. */
  async run(d: SequenceDecision, opts: { feedback?: string } = {}): Promise<{ decision: SequenceDecision; report: SelfCorrectReport }> {
    const t0 = performance.now();
    const clip = compileClip(d);
    const v0 = await this.verify(d, clip, opts.feedback);
    let cost = v0.costUsd;
    const failing = Object.entries(v0.p).filter(([, p]) => p < TL_SC_PASS).map(([id]) => id);
    const corrections: SCCorrection[] = [];
    let tld = d.timeline!;
    for (const id of failing) {
      const a = tld.actions.find((x) => x.id === id)!;
      const dist = a.probabilities[`${id}__pose`] ?? [];
      const next = dist.filter((o) => o.value !== a.pose).sort((x, y) => y.probability - x.probability)[0];
      if (!next || next.probability < 0.05) continue;
      corrections.push({ round: 1, beat: a.beat, part: a.track, level: 'repick', from: a.pose, to: next.value, reason: `${id}: P(pass) ${v0.p[id].toFixed(2)}`, p: next.probability });
      tld = { ...tld, actions: tld.actions.map((x) => (x.id === id ? { ...x, pose: next.value } : x)) };
    }
    let out = d;
    let v1 = v0;
    if (corrections.length) {
      const cand = withTimeline(d, tld);
      const clip1 = compileClip(cand);
      if (this.hard(clip1, cand) <= this.hard(clip, d)) {
        v1 = await this.verify(cand, clip1, opts.feedback);
        cost += v1.costUsd;
        // keep each re-pick only when it verifies better than the original pose
        const keep = new Set(corrections.filter((c) => (v1.p[c.reason.split(':')[0]] ?? 0) > (v0.p[c.reason.split(':')[0]] ?? 0)).map((c) => c.reason.split(':')[0]));
        for (const c of corrections) c.accepted = keep.has(c.reason.split(':')[0]);
        if (keep.size) {
          const fin = { ...d.timeline!, actions: d.timeline!.actions.map((x) => (keep.has(x.id) ? tld.actions.find((y) => y.id === x.id)! : x)) };
          out = withTimeline(d, fin);
        }
      }
    }
    const score = (v: typeof v0) => { const ps = Object.values(v.p); return ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : 1; };
    const beatsOf = (v: typeof v0, dd: SequenceDecision): SCBeatVerify[] => Object.entries(v.p).map(([id, p]) => {
      const a = dd.timeline!.actions.find((x) => x.id === id)!;
      return { beat: a.beat, times: [v.times[id]], ...(v.frames[id] ? { frames: [v.frames[id]] } : {}), checks: [{ id: `${id}__ok`, kind: 'part', part: a.track, label: `${id} ${TRACK_LABEL[a.track]}: ${a.pose}`, p, pass: p >= TL_SC_PASS, weight: 1 }], score: p, fingerprint: `${id}:${a.pose}` };
    });
    const finalV = out === d ? v0 : v1;
    const levels = { repick: corrections.length, custom: 0, reference: 0, cycle: 0, script: 0, keep: 0, poses: 0 };
    const accepted = corrections.filter((c) => c.accepted).length;
    const pass = (v: typeof v0) => Object.values(v.p).filter((p) => p >= TL_SC_PASS).length;
    const ms = performance.now() - t0;
    const report: SelfCorrectReport = {
      rounds: [
        { n: 0, score: score(v0), beats: beatsOf(v0, d), global: [], corrections: [], accepted: 'initial', allPass: !failing.length, latencyMs: { correct: 0, capture: 0, verify: v0.ms, total: v0.ms }, costUsd: v0.costUsd },
        ...(corrections.length ? [{ n: 1, score: score(v1), beats: beatsOf(v1, out), global: [], corrections, accepted: (accepted === corrections.length ? 'all' : accepted ? 'partial' : 'none') as 'all' | 'partial' | 'none', allPass: pass(v1) === Object.keys(v1.p).length, latencyMs: { correct: 0, capture: 0, verify: v1.ms, total: v1.ms }, costUsd: v1.costUsd }] : []),
      ],
      initialScore: score(v0), finalScore: score(finalV), bestRound: out === d ? 0 : 1, converged: !failing.length,
      stopReason: !failing.length ? 'all actions pass' : !corrections.length ? 'no alternative pose' : accepted ? 'corrected' : 'no improvement',
      levels, acceptedLevels: { ...levels, repick: accepted }, latencyMs: ms, costUsd: cost,
      ...(opts.feedback ? { feedback: opts.feedback } : {}),
      checks: { before: { pass: pass(v0), total: Object.keys(v0.p).length }, after: { pass: pass(finalV), total: Object.keys(finalV.p).length } },
      final: { beats: beatsOf(finalV, out), global: [] },
    };
    this.deps.log?.(`timeline self-correct: ${report.initialScore.toFixed(2)} -> ${report.finalScore.toFixed(2)}, ${accepted}/${corrections.length} re-picks kept`);
    return { decision: out, report };
  }
}
