// Humanoid demo page: prompt -> LLM beat plan -> decision-model per-part decisions -> code-compiled clip -> Three.js -> async judge.
import type { DecisionSource, OptionProb } from '../../types';
import { BODY_PARTS, JOINTS, type AnimationScript, type BeatDecision, type BeatScript, type BodyPart, type Euler, type JointName, type SequenceDecision } from '../../humanoid/types';
import { resolvePoses } from '../../humanoid/poses';
import { PERSONALITY_PRESETS } from '../../humanoid/personality/profile';
import type { LivelyProfile, PersonalityProfile } from '../../humanoid/types';
import { clipBounds, craftViewYaw, mountViewYaw } from '../../humanoid/stage';
import { LineChart } from '../charts';
import { connectBackend, type HBackend, type HJudge, type HMetrics, type HRunResponse, type PerBeatScore, type PlannerKind, type RunMode, type ScriptModeKind } from './api';
import { beatSpans, partFromName, sampleClip, type BeatSpan } from './engine-adapter';
import { Timeline } from './timeline';
import { Lanes } from './lanes';
import { Viewport, type ViewName } from './viewport';
import { displayPose, loadRootMotion, loopSeamJumps, saveRootMotion } from './root-motion';
import type { HeldLike, SeatLike } from '../../humanoid/props';
import { fkFull } from '../../humanoid/skeleton';
import { FeedbackPanel, SELF_CORRECT_AUTO, loadSelfCorrect, saveSelfCorrect } from './feedback';
import { loadActorCritic, saveActorCritic, type ActorCriticSetting } from './critic';
import { RatingPanel } from './rating';
import { VIDEO_LIMITS_TEXT, VideoError, closeSource, openSource, personCrops, postVideoRun, trackSource, videoRequest, type TrackResult, type VideoRunResponse, type VideoSource } from './video';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const usd = (v: number) => `$${v < 1 ? v.toFixed(4) : v.toFixed(2)}`;
const ms = (v: number) => (v < 1 ? `${v.toFixed(2)} ms` : v < 10 ? `${v.toFixed(1)} ms` : v < 10000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`);
const sec = (v: number) => `${(v / 1000).toFixed(1)} s`;
const pretty = (s: string) => s.replace(/_/g, ' ');

const SOURCE: Record<DecisionSource, { label: string; cls: string; sys: string }> = {
  decisions_api: { label: 'Decisions API', cls: 'src-s1', sys: 'Decision model' },
  llm_escalation: { label: 'Escalated → LLM', cls: 'src-s2', sys: 'LLM' },
  rules: { label: 'Rules', cls: 'src-s0', sys: 'Code' },
  bandit_override: { label: 'Bandit override', cls: 'src-learn', sys: 'Learner' },
};
const PART_LABEL: Record<BodyPart, string> = { head: 'Head', spine: 'Spine', left_arm: 'Left arm', right_arm: 'Right arm', legs: 'Legs' };
type RowKey = BodyPart | 'root' | 'tempo' | 'easing' | 'hold';
const ROWS: { key: RowKey; label: string; get(b: BeatDecision): string }[] = [
  ...BODY_PARTS.map((p) => ({ key: p as RowKey, label: PART_LABEL[p], get: (b: BeatDecision) => b.poses[p] })),
  { key: 'root', label: 'Root move', get: (b) => b.root },
  { key: 'tempo', label: 'Tempo', get: (b) => b.tempo },
  { key: 'easing', label: 'Easing', get: (b) => b.easing },
  { key: 'hold', label: 'Hold', get: (b) => b.hold },
];

interface Focus { range: [number, number]; part: BodyPart | null; label: string }
interface State {
  backend: HBackend;
  mode: RunMode;
  planner: PlannerKind;
  scriptMode: ScriptModeKind;
  system2: boolean;
  run?: HRunResponse;
  spans: BeatSpan[];
  judges: Map<string, HJudge>;
  metrics?: HMetrics;
  localCost: number;
  seq: number;
  pendingSince?: number;
  t: number;
  playing: boolean;
  speed: number;
  loop: boolean;
  /** Root motion: travel in the world with a following camera (true) or in place (false). Persisted. */
  rootMotion: boolean;
  /** Real motion (docs/motionlib.md, docs/defaults.md): off | auto (default: whole-body acts only) | on. Off also shows a run's poses-only clip. Persisted. */
  realMotion: RealMotionMode;
  /** Layered per-part timeline (docs/timeline.md, docs/defaults.md): off | auto (default: simultaneous-action prompts) | on. Persisted. */
  timelineMode: TriMode;
  /** The run as the server returned it (showRun may display its poses-only clip instead). */
  baseRun?: HRunResponse;
  focus?: Focus;
  activeBeat: number;
  hoverPart: BodyPart | null;
}

let S: State;
const viewport = new Viewport($('#canvas'));
const timeline = new Timeline($('#timeline'));
const lanes = new Lanes($('#lanes'));
// feedback + revise loop (./feedback.ts): versions of the current run, shown through showRun
const selfCorrectOn = () => !!$<HTMLInputElement>('#selfcorrect')?.checked;
// actor-critic mode (./critic.ts, docs/critic.md): off / fast / quality, persisted
let actorCritic: ActorCriticSetting = loadActorCritic(globalThis.localStorage);
const feedback = new FeedbackPanel($('#feedback'), { show: (run, keepTime) => showRun(run, keepTime), isMock: () => !!S?.backend.mock, scriptMode: () => S?.scriptMode ?? 'fast', selfCorrect: selfCorrectOn, actorCritic: () => actorCritic });
{
  const sc = $<HTMLInputElement>('#selfcorrect');
  if (sc) { sc.checked = loadSelfCorrect(globalThis.localStorage); sc.addEventListener('change', () => saveSelfCorrect(globalThis.localStorage, sc.checked)); }
  const ac = document.querySelector<HTMLElement>('#actor-critic');
  const paint = () => ac?.querySelectorAll<HTMLElement>('[data-ac]').forEach((b) => b.classList.toggle('on', b.dataset.ac === actorCritic));
  paint();
  ac?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-ac]');
    if (!b) return;
    actorCritic = b.dataset.ac as ActorCriticSetting;
    saveActorCritic(globalThis.localStorage, actorCritic);
    paint();
  });
}
// decision structure (docs/tree.md): flat / tree, persisted
const DECISION_TREE_KEY = 'motion-arbiter.humanoid.decisionTree';
let decisionTree: 'flat' | 'tree' = globalThis.localStorage?.getItem(DECISION_TREE_KEY) === 'tree' ? 'tree' : 'flat';
{
  const dt = document.querySelector<HTMLElement>('#decision-tree');
  const paint = () => dt?.querySelectorAll<HTMLElement>('[data-dt]').forEach((b) => b.classList.toggle('on', b.dataset.dt === decisionTree));
  paint();
  dt?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-dt]');
    if (!b) return;
    decisionTree = b.dataset.dt === 'tree' ? 'tree' : 'flat';
    globalThis.localStorage?.setItem(DECISION_TREE_KEY, decisionTree);
    paint();
  });
}
// joint-angle coupling (docs/coupling.md): off / on, persisted
const COUPLING_KEY = 'motion-arbiter.humanoid.coupling';
let coupling: 'off' | 'on' = globalThis.localStorage?.getItem(COUPLING_KEY) === 'on' ? 'on' : 'off';
{
  const el = document.querySelector<HTMLElement>('#coupling');
  const paint = () => el?.querySelectorAll<HTMLElement>('[data-cp]').forEach((b) => b.classList.toggle('on', b.dataset.cp === coupling));
  paint();
  el?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-cp]');
    if (!b) return;
    coupling = b.dataset.cp === 'on' ? 'on' : 'off';
    globalThis.localStorage?.setItem(COUPLING_KEY, coupling);
    paint();
  });
}
// idle layer (docs/pipeline.md): normal / lively, persisted
const IDLE_KEY = 'motion-arbiter.humanoid.idle';
let idleMode: 'normal' | 'lively' = globalThis.localStorage?.getItem(IDLE_KEY) === 'lively' ? 'lively' : 'normal';
{
  const el = document.querySelector<HTMLElement>('#idle');
  const paint = () => el?.querySelectorAll<HTMLElement>('[data-idle]').forEach((b) => b.classList.toggle('on', b.dataset.idle === idleMode));
  paint();
  el?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-idle]');
    if (!b) return;
    idleMode = b.dataset.idle === 'lively' ? 'lively' : 'normal';
    globalThis.localStorage?.setItem(IDLE_KEY, idleMode);
    paint();
  });
}
// 100STYLE style idle (docs/gait-style.md): on (default) / off, persisted; off sends gaitStyle 'off'
const STYLE_IDLE_KEY = 'motion-arbiter.humanoid.styleIdle';
let styleIdle: 'on' | 'off' = globalThis.localStorage?.getItem(STYLE_IDLE_KEY) === 'off' ? 'off' : 'on';
{
  const el = document.querySelector<HTMLElement>('#style-idle');
  const paint = () => el?.querySelectorAll<HTMLElement>('[data-si]').forEach((b) => b.classList.toggle('on', b.dataset.si === styleIdle));
  paint();
  el?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-si]');
    if (!b) return;
    styleIdle = b.dataset.si === 'off' ? 'off' : 'on';
    globalThis.localStorage?.setItem(STYLE_IDLE_KEY, styleIdle);
    paint();
  });
}
// video input (./video.ts, docs/video-guided.md "Using it in the UI"): head fill off (A+L, default) / on (Bhd+L), persisted
const VIDEO_HEAD_FILL_KEY = 'motion-arbiter.humanoid.videoHeadFill';
let videoHeadFill: 'off' | 'on' = globalThis.localStorage?.getItem(VIDEO_HEAD_FILL_KEY) === 'on' ? 'on' : 'off';
{
  const el = document.querySelector<HTMLElement>('#video-headfill');
  const paint = () => el?.querySelectorAll<HTMLElement>('[data-hf]').forEach((b) => b.classList.toggle('on', b.dataset.hf === videoHeadFill));
  paint();
  el?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-hf]');
    if (!b) return;
    videoHeadFill = b.dataset.hf === 'on' ? 'on' : 'off';
    globalThis.localStorage?.setItem(VIDEO_HEAD_FILL_KEY, videoHeadFill);
    paint();
  });
}
/** The chosen video (absent = the text flow) and its landmarks once tracked (re-used when only the prompt changes). */
let video: { src: VideoSource; track?: TrackResult; abort?: AbortController } | undefined;
// human ratings (./rating.ts, docs/ratings.md): 👍/👎 (+ / −), axes, tags, note for whatever is in the viewport
const rating = new RatingPanel($('#rating'), {
  settings: () => ({ mode: S?.mode, planner: S?.planner, scriptMode: S?.scriptMode, system2: S?.system2, rootMotion: S?.rootMotion, personality: $<HTMLInputElement>('#personality').value.trim() || undefined }),
  isMock: () => !!S?.backend.mock,
});
const charts = {
  reward: new LineChart($('#charts'), { title: 'Rolling reward', color: 'var(--c-reward)' }),
  escalation: new LineChart($('#charts'), { title: 'Escalation rate (decision model → LLM)', color: 'var(--c-tau)', format: pct }),
};

// ---------------- run flow ----------------
async function generate(prompt: string): Promise<void> {
  prompt = prompt.trim();
  if (!prompt) return;
  return generateText(prompt);
}

/** Generate button / Enter: with a video chosen, follow the video (the prompt is optional); otherwise the text flow. */
function submit(prompt: string): void {
  if (video) void generateFromVideo(prompt.trim());
  else void generate(prompt);
}

async function generateText(prompt: string): Promise<void> {
  $<HTMLInputElement>('#prompt').value = prompt;
  document.querySelectorAll('.h-chip').forEach((c) => c.classList.toggle('on', (c as HTMLElement).dataset.prompt === prompt));
  const seq = ++S.seq;
  const scripted = S.system2 && S.planner === 'script' && S.mode !== 'rules';
  const label = S.mode === 'rules' ? 'Rules planner + rules (code)…' : S.mode === 'llm' ? `${scripted ? "Director's script → " : ''}LLM-only baseline deciding…`
    : !S.system2 ? 'Rules planner → decision model…'
    : scripted ? "LLM writes the director's script → decision model stages it…" : 'LLM planner → decision model…';
  $('#busy-text').textContent = label;
  $('#busy').hidden = false;
  $<HTMLButtonElement>('#generate').disabled = true;
  $('#s1').classList.add('stale');
  $('#judge').innerHTML = `<p class="muted">Waiting for the clip…</p>`;
  $('#judge-sum').innerHTML = '';
  try {
    const personality = $<HTMLInputElement>('#personality').value.trim();
    const sc = selfCorrectOn() && S.planner === 'script' && S.mode === 'decisions' && S.system2;
    if (sc) $('#busy-text').textContent = `${label} · then self-correct (render, check, correct)…`;
    const run = await S.backend.run({ prompt, mode: S.mode, system2: S.system2, planner: S.planner, ...(S.planner === 'script' ? { scriptMode: S.scriptMode } : {}), ...(personality ? { personality } : {}), ...(sc ? { selfCorrect: SELF_CORRECT_AUTO } : {}), ...(actorCritic !== 'off' && S.planner === 'script' && S.mode === 'decisions' && S.system2 ? { actorCritic: { mode: actorCritic } } : {}), realMotion: S.realMotion === 'on' ? true : S.realMotion === 'off' ? false : 'auto', ...(S.planner === 'script' ? { timeline: S.timelineMode === 'on' ? true : S.timelineMode === 'off' ? false : 'auto' } : {}), ...(decisionTree === 'tree' && S.mode === 'decisions' ? { decisionTree: 'tree' as const } : {}), ...(coupling === 'on' ? { coupling: 'on' as const } : {}), ...(idleMode === 'lively' ? { idle: 'lively' as const } : {}), ...(styleIdle === 'off' ? { gaitStyle: 'off' as const } : {}) });
    if (seq !== S.seq) return;
    S.localCost += (run.decision.costUsd ?? 0) + (run.decision.plan.costUsd ?? 0);
    feedback.onRun(run);
    showRun(run);
  } catch (err) {
    if (seq !== S.seq) return;
    $('#s1').innerHTML = `<p class="error-text">Run failed: ${esc(String(err))}</p>`;
  } finally {
    if (seq === S.seq) { $('#busy').hidden = true; $<HTMLButtonElement>('#generate').disabled = false; $('#s1').classList.remove('stale'); }
  }
}

/** Show a run (a fresh run or a feedback version). keepTime: stay at the same moment (A/B compare). */
function showRun(run: HRunResponse, keepTime = false): void {
  S.baseRun = run;
  // real motion off on a run that played segments: show the same decision compiled from poses only
  if (run.clipPoses && S.realMotion === 'off') run = { ...run, clip: run.clipPoses };
  S.run = run;
  renderRealMotion(S.baseRun);
  const vrun = (run as Partial<VideoRunResponse>).video ? (run as VideoRunResponse) : undefined;
  if (!vrun) $<HTMLInputElement>('#prompt').value = run.prompt; // a restored / reprompted / A-B version shows its own prompt
  syncPreview(vrun);
  S.pendingSince = performance.now();
  S.spans = beatSpans(run.clip);
  timeline.setClip(run.clip, S.spans, run.decision.plan.beats.map((b) => b.phrase));
  lanes.setRun(run);
  clearFocus();
  S.t = keepTime ? Math.min(S.t, run.clip.durationMs) : 0; S.playing = true; updatePlayBtn();
  { const b = clipBounds(run.clip); viewport.setFrame(b.top, b.bottom, b.width); }
  viewport.setSeats((run.clip as { seats?: SeatLike[] }).seats);
  { const c0 = run.clip; viewport.setHeld((run.clip as { held?: HeldLike[] }).held, (t) => { const s = sampleClip(c0, t); return fkFull(s.joints, s.root); }); }
  showPose(run.clip, S.t);
  viewport.snapFollow();
  if (vrun) {
    // a video run has no decisions to show, revise or rate: the lane shows how the clip was made
    $('#s1-title').textContent = 'Video → motion · how the clip was made';
    renderVideoPanel(vrun);
    $('#feedback').hidden = true;
    $('#rating').hidden = true;
  } else {
    $('#s1-title').textContent = 'Decision model · per-beat decisions';
    renderDecision();
    rating.show(run, S.judges.get(run.clip.id));
  }
  renderJudge();
  renderCost();
}

// ---------------- real motion (docs/motionlib.md) ----------------
const REAL_MOTION_KEY = 'motion-arbiter.humanoid.realMotion';
type TriMode = 'off' | 'auto' | 'on';
type RealMotionMode = TriMode;
/** Stored mode: 'off' | 'auto' | 'on'; the old checkboxes stored '1' (on) / '0' (their default, which is now Auto). */
function loadTri(v: string | null | undefined): TriMode {
  return v === 'off' || v === 'on' || v === 'auto' ? v : v === '1' ? 'on' : 'auto';
}
const TIMELINE_MODE_KEY = 'motion-arbiter.humanoid.timeline';
function renderRealMotion(run: HRunResponse): void {
  const strip = $('#rmstrip');
  const segs = run.decision.beats.filter((b) => b.segment).sort((a, b) => a.beatIndex - b.beatIndex);
  strip.hidden = !segs.length;
  if (!segs.length) { strip.innerHTML = ''; return; }
  const on = S.realMotion !== 'off';
  strip.innerHTML = `<span class="rm-title${on ? '' : ' off'}" title="${esc(on ? 'Showing the real-motion clip' : 'Real motion is off: showing the same decision from poses only')}">Real motion${on ? '' : ' (off)'}</span>` + segs.map((b) => {
    const g = b.segment!;
    const parts = g.parts === 'one_arm' ? `${g.arm ?? ''} arm` : g.parts.replace('_', ' ');
    const adapt = [parts, g.mirror ? 'mirrored' : '', g.speed !== 1 ? `×${g.speed}` : '', g.amplitude !== 1 ? `amp ${g.amplitude}` : ''].filter(Boolean).join(' · ');
    const tip = `${g.description}\nsource: ${g.clip} (${g.source}, ${g.license})\nadaptations: ${adapt}${g.notes?.length ? `\nrules: ${g.notes.join('; ')}` : ''}\nDecisions API p = ${g.p.toFixed(2)}`;
    return `<span class="rm-seg" data-beat="${b.beatIndex}" title="${esc(tip)}"><b>b${b.beatIndex + 1}</b> ${esc(g.label.replace(/[-_]/g, ' '))} <small>${esc(g.clip)} · ${esc(adapt)} · p ${g.p.toFixed(2)}</small></span>`;
  }).join('');
}

// ---------------- System 1 lane ----------------
interface PrimaryBeat { beatIndex: number; confidence?: number; probabilities?: Record<string, OptionProb[]>; poses?: Record<string, string> }
function s1View(d: SequenceDecision, b: BeatDecision, tau: number | undefined): { probs: Record<string, OptionProb[]>; conf: number; escalated: boolean; primary?: PrimaryBeat } {
  const raw = d.raw as { primary?: { beats?: PrimaryBeat[] }; escalatedBeats?: number[] } | undefined;
  const primary = d.escalated ? raw?.primary?.beats?.find((p) => p.beatIndex === b.beatIndex) : undefined;
  const conf = primary?.confidence ?? b.confidence;
  const escalated = !!d.escalated && (raw?.escalatedBeats ? raw.escalatedBeats.includes(b.beatIndex) : tau !== undefined && conf < tau);
  return { probs: primary?.probabilities ?? b.probabilities ?? {}, conf, escalated, primary };
}

function findDist(probs: Record<string, OptionProb[]>, q: string): OptionProb[] | undefined {
  if (probs[q]) return probs[q];
  const exact = Object.keys(probs).find((n) => n.endsWith(`__${q}`));
  if (exact) return probs[exact];
  const k = Object.keys(probs).find((n) => n.endsWith(`_${q}`) || n.endsWith(`:${q}`) || n.startsWith(`${q}_`) || n.includes(`__${q}`));
  return k ? probs[k] : undefined;
}

interface TipData { title: string; chosen: string; dist?: OptionProb[]; s1Top?: string; note?: string; mask?: string; script?: string; beatScript?: { bs: BeatScript; validation?: { stageable?: number; matchesPrompt?: number }; repaired?: boolean } }
const tipData = new Map<string, TipData>();

// ---------------- director's script ----------------
const PART_SHORT: Record<string, string> = { hips: 'hips', chest: 'chest', head: 'head', right_arm: 'R arm', left_arm: 'L arm' };
const isHold = (t: string) => /^\s*(hold|stays?|keeps?|unchanged|none|-)\b/i.test(t) || !t.trim();
const secs = (x: number) => `${x.toFixed(1)} s`;
interface ScriptRaw { validation?: Record<number, { stageable?: number; matchesPrompt?: number }>; repair?: { beats: number[]; accepted: boolean } }
function scriptLine(bs: BeatScript): string {
  return `${bs.startS.toFixed(1)}–${secs(bs.endS)} · hold ${secs(bs.holdS)} · lead ${PART_SHORT[bs.lead] ?? bs.lead}${bs.returnToRest ? ' · ↩ rest' : ''}`;
}
function scriptSummary(script: AnimationScript, sr: ScriptRaw | undefined): string {
  const c = script.character;
  const rep = sr?.repair;
  return `<span class="plan-pill script" title="${esc(`Director's script (written by the LLM): ${c.emotion}, energy ${c.energy.toFixed(2)}, ${c.style}. Hover a beat header for its directions. Decision model reads each part's direction when it picks that part's pose; Code takes the seconds (clamped to real-motion ranges), the lead part and return-to-rest.`)}">🎬 ${esc(c.emotion)}</span>${
    rep ? `<span class="plan-pill ${rep.accepted ? 's2' : 's0'}" title="${esc(`Decision model flagged beat(s) ${rep.beats.map((b) => b + 1).join(', ')} (not stageable, off-prompt or no clear pose); the script writer rewrote them and decision model re-decided. ${rep.accepted ? 'Rewrite kept.' : 'Rewrite rejected (no better).'}`)}">repair ${rep.beats.map((b) => b + 1).join(',')} ${rep.accepted ? '✓' : '✗'}</span>` : ''}`;
}

function renderDecision(): void {
  const run = S.run!;
  const d = run.decision;
  const tau = run.tau;
  const beats = d.beats;
  const plan = d.plan;
  const src = S.mode === 'llm' && d.source === 'llm_escalation' ? { label: 'LLM-only', cls: 'src-s2', sys: 'LLM' } : SOURCE[d.source] ?? { label: d.source, cls: 'src-s0', sys: '' };
  const script = plan.script;
  const sr = (d.raw as { script?: ScriptRaw } | undefined)?.script;
  const staged = (d.raw as { staged?: { module: string; kind?: string; reason: string } } | undefined)?.staged;
  $('#s1-sum').innerHTML = `
    <span class="im"><b>${ms(d.latencyMs)}</b>latency</span>
    <span class="im"><b>${d.inputTokens?.toLocaleString() ?? '–'}</b>tokens</span>
    <span class="im"><b>${d.costUsd !== undefined ? usd(d.costUsd) : '–'}</b>cost</span>
    <span class="plan-pill ${plan.source === 'llm' ? 's2' : 's0'}" title="Beat plan source (System ${plan.source === 'llm' ? '2' : '0'})">${script ? 'Script' : plan.source === 'llm' ? 'LLM planner' : 'Rules planner'} · ${ms(plan.latencyMs)}</span>
    ${script ? scriptSummary(script, sr) : ''}
    ${staged ? `<span class="plan-pill s0" title="${esc(staged.reason)}">Staged · ${esc(staged.module)}${staged.kind ? ` ${esc(staged.kind)}` : ''}</span>` : ''}
    ${tau !== undefined && d.source !== 'rules' ? `<span class="im tau">τ <b>${tau.toFixed(2)}</b></span>` : ''}
    <span class="badge ${src.cls}">${esc(src.label)}<small>${esc(src.sys)}</small></span>`;
  tipData.clear();
  const head: string[] = [];

  const cells: string[] = [`<div class="bt-corner">Beat</div>`];
  // Rendered poses: parts the beat's mask marks inactive hold their previous pose (engine: poses.ts resolvePoses).
  const ordered = [...beats].sort((x, y) => x.beatIndex - y.beatIndex);
  const effective = new Map(resolvePoses(ordered).map((e, i) => [ordered[i].beatIndex, e]));
  for (const b of beats) {
    const pb = plan.beats[b.beatIndex];
    const v = s1View(d, b, tau);
    const hasDist = Object.keys(v.probs).length > 0;
    const below = tau !== undefined && v.conf < tau;
    const bs = script?.beats[b.beatIndex];
    if (bs) tipData.set(`h${b.beatIndex}`, { title: `Beat ${b.beatIndex + 1} · director's script`, chosen: '', beatScript: { bs, validation: sr?.validation?.[b.beatIndex], repaired: !!sr?.repair?.accepted && sr.repair.beats.includes(b.beatIndex) } });
    cells.push(`<div class="bt-head ${v.escalated ? 'esc' : ''}" data-beat="${b.beatIndex}" ${bs ? `data-tip="h${b.beatIndex}" tabindex="0"` : ''}>
      <div class="bt-phrase"><b>${b.beatIndex + 1}</b><span>${esc(pb?.phrase ?? '')}</span></div>
      ${bs ? `<div class="bt-script">🎬 ${esc(scriptLine(bs))}</div>` : ''}
      ${b.flourish && b.flourish.kind !== 'none' ? `<span class="flourish" title="${esc(`Flourish (Decision model, b${b.beatIndex}__flourish): ${pretty(b.flourish.kind)} at P ${b.flourish.p.toFixed(2)}; Code plays it on arrival with that strength${b.flourish.p < 0.35 ? ' (below 0.35: skipped)' : ''}`)}">✦ ${esc(pretty(b.flourish.kind))} ${b.flourish.p.toFixed(2)}</span>` : ''}
      ${pb?.emotion || (b.hand && b.hand !== 'none') ? `<span class="emo">${pb?.emotion ? esc(pb.emotion) : ''}${b.hand && b.hand !== 'none' ? `<span class="hand" title="Hand(s) performing this beat's gesture">${b.hand === 'both' ? 'both hands' : `${b.hand} hand`}</span>` : ''}</span>` : ''}
      ${hasDist ? `<div class="bt-conf" title="Decision model confidence (min across choices)${tau !== undefined ? ` vs τ ${tau.toFixed(2)}` : ''}">
        <span class="conf-track"><span class="conf-fill ${below ? 'low' : ''}" style="width:${pct(v.conf)}"></span>${tau !== undefined ? `<span class="tau-mark" style="left:${pct(tau)}"></span>` : ''}</span>
        <b>${v.conf.toFixed(2)}</b></div>` : `<div class="bt-conf none">${d.source === 'rules' ? 'rule lookup' : 'single LLM answer'}</div>`}
      ${v.escalated ? `<div class="esc-tag">⚠ LLM re-decided this beat</div>` : ''}
    </div>`);
  }
  for (const row of ROWS) {
    const part = (BODY_PARTS as readonly string[]).includes(row.key) ? row.key : '';
    cells.push(`<div class="bt-label ${part ? 'part' : 'meta'}" ${part ? `data-part="${part}"` : ''}>${row.label}</div>`);
    for (const b of beats) {
      const v = s1View(d, b, tau);
      const chosen = row.get(b);
      const dist = findDist(v.probs, row.key);
      const sorted = dist ? [...dist].sort((x, y) => y.probability - x.probability) : undefined;
      const p = dist?.find((o) => o.value === chosen)?.probability;
      const s1Top = sorted?.[0]?.value;
      const changed = v.escalated && s1Top !== undefined && s1Top !== chosen;
      const id = `${b.beatIndex}:${row.key}`;
      const masked = !!part && b.active?.[part as BodyPart] === false;
      const shown = masked ? effective.get(b.beatIndex)?.[part as BodyPart] ?? chosen : chosen;
      const pMoves = part ? v.probs[`b${b.beatIndex}__moves_${part}`]?.find((o) => o.value === 'yes')?.probability : undefined;
      const maskNote = part && b.active ? `${masked ? `Not involved in this beat: holds ${pretty(shown)} (pick ${pretty(chosen)} not applied).` : 'Involved in this beat.'}${pMoves !== undefined ? ` P(moves) ${pMoves.toFixed(2)}.` : ''}` : undefined;
      const dir = part ? script?.beats[b.beatIndex]?.body[part as BodyPart] : undefined;
      const scriptNote = dir !== undefined ? (isHold(dir) ? 'Script: hold (not involved)' : `Script: “${dir}”`) : undefined;
      tipData.set(id, { title: `Beat ${b.beatIndex + 1} · ${row.label}`, chosen, dist: sorted, s1Top: changed ? s1Top : undefined, mask: maskNote, script: scriptNote,
        note: !dist ? (d.source === 'rules' ? 'Picked by rules (code) — no distribution.' : 'Picked by the LLM — no distribution.') : undefined });
      const isDefault = ['neutral', 'upright', 'rest', 'stand', 'stay', 'none', 'normal'].includes(shown);
      cells.push(`<div class="bt-cell ${v.escalated ? 'esc' : ''} ${changed ? 'changed' : ''} ${isDefault ? 'dflt' : ''} ${masked ? 'masked' : ''} ${part ? 'part' : 'meta'}" tabindex="0" data-tip="${id}" data-beat="${b.beatIndex}" ${part ? `data-part="${part}"` : ''}>
        <span class="bt-pick">${changed ? '<em class="s2mark" title="re-decided by the LLM">LLM</em>' : ''}${masked ? '<em class="heldmark">held</em>' : ''}${esc(pretty(shown))}</span>
        <span class="bt-p">${p !== undefined && !masked ? p.toFixed(2) : ''}</span>
        <span class="bt-bar"><i style="width:${p !== undefined ? (p * 100).toFixed(1) : 0}%"></i></span>
      </div>`);
    }
  }
  $('#s1').innerHTML = `${d.personality ? personaHtml(d.personality) : ''}${d.lively ? livelyHtml(d.lively, beats) : ''}${script ? scriptPanelHtml(script, plan) : ''}${head.join('')}<div class="bt-grid" style="--beats:${beats.length}">${cells.join('')}</div>`;
  setActiveBeat(S.activeBeat, true);
  feedback.decorate();
}

// ---------------- personality profile ----------------
const KNOB_LABEL: Record<string, string> = { energy: 'energy', exaggeration: 'acting', tempo: 'tempo', posture: 'posture', symmetry: 'symmetry', arcs: 'arcs', settle: 'arrival', gesture_size: 'gestures', mannerism: 'habit' };
/** Character line + one chip per knob (chosen option and its probability; hover = full distribution, fixed order). */
function personaHtml(p: PersonalityProfile): string {
  const chips = Object.entries(p.knobs).map(([k, v]) => {
    const dist = p.probabilities[k as keyof typeof p.probabilities] ?? [];
    const pv = dist.find((o) => o.value === v)?.probability;
    const tip = `p__${k} (Decision model): ${dist.map((o) => `${pretty(o.value)} ${o.probability.toFixed(2)}`).join(' · ')}. Code applies the probability-weighted value.`;
    return `<span class="pk ${pv !== undefined && pv < 0.6 ? 'unsure' : ''}" title="${esc(tip)}"><small>${esc(KNOB_LABEL[k] ?? k)}</small> ${esc(pretty(v))}${pv !== undefined ? ` <i>${Math.round(pv * 100)}%</i>` : ''}</span>`;
  }).join('');
  return `<div class="persona-view"><span class="pv-who" title="Character cast by the script writer (LLM)">🎭 ${esc(p.archetype)}${p.adjectives.length ? ` <small>${esc(p.adjectives.join(', '))}</small>` : ''}</span>${chips}</div>`;
}

// ---------------- liveliness (stance / gaze / wave / seed) ----------------
const LIVELY_Q: [string, string, (p: LivelyProfile) => string | undefined][] = [
  ['l__stance', 'stance', (p) => p.stance],
  ['l__head_tilt', 'head tilt', (p) => p.headTilt],
  ['l__intensity', 'emotion', (p) => p.intensity],
  ['l__wave_height', 'wave', (p) => p.wave?.height],
  ['l__wave_style', 'from', (p) => p.wave?.driver],
  ['l__wave_elbow', 'elbow', (p) => p.wave?.elbow],
];
/** One chip per liveliness pick (sampled ones marked 🎲), the per-beat gaze / weight, and the run's seed. */
function livelyHtml(p: LivelyProfile, beats: BeatDecision[]): string {
  const chips = LIVELY_Q.map(([q, label, get]) => {
    const v = get(p);
    if (!v) return '';
    const dist = p.probabilities[q] ?? [];
    const pv = dist.find((o) => o.value === v)?.probability;
    const sampled = p.sampled.includes(q);
    const tip = `${q} (Decision model): ${dist.map((o) => `${pretty(o.value)} ${o.probability.toFixed(2)}`).join(' · ')}.${sampled ? ` Sampled with this run's seed (${p.seed}): re-running the same prompt can pick another style.` : ' Most probable option.'}`;
    return `<span class="pk ${pv !== undefined && pv < 0.6 ? 'unsure' : ''}" title="${esc(tip)}"><small>${esc(label)}</small> ${sampled ? '🎲 ' : ''}${esc(pretty(v))}${pv !== undefined ? ` <i>${Math.round(pv * 100)}%</i>` : ''}</span>`;
  }).join('');
  const per = beats.filter((b) => b.gaze || b.weight).map((b) => {
    const g = b.gaze ? `👁 ${pretty(b.gaze)}` : '';
    const w = b.weight && b.weight !== 'none' ? ` ⚖ ${b.weight}` : '';
    const pg = b.probabilities[`b${b.beatIndex}__gaze`]?.find((o) => o.value === b.gaze)?.probability;
    return `<span class="pk beat" title="${esc(`Beat ${b.beatIndex + 1}: b${b.beatIndex}__gaze${pg !== undefined ? ` ${pg.toFixed(2)}` : ''} · b${b.beatIndex}__weight`)}"><small>${b.beatIndex + 1}</small> ${esc(g + w)}</span>`;
  }).join('');
  return `<div class="persona-view lively-view"><span class="pv-who" title="Liveliness layer: stance and weight, gaze, wave (Decision model picks, code motion)">✨ lively</span>${chips}${per}<span class="pk seed" title="Per-run seed: style picks marked 🎲 and the timing / glance / re-plant jitter come from it">seed ${p.seed}</span></div>`;
}

/** Small bar for a part's script intensity (0-1; System 0 plays that fraction of the pose), empty when absent. */
function intensityBar(bs: BeatScript, p: BodyPart): string {
  const v = bs.intensity?.[p];
  return v === undefined ? '' : `<i class="int-bar" title="intensity ${v.toFixed(2)}: Code plays ${Math.round((0.4 + 0.6 * v) * 100)}% of the pose"><b style="width:${Math.round(v * 100)}%"></b></i>`;
}

/** Expandable director's script: character + one compact block per beat (directed parts only, gaze, timing). */
function scriptPanelHtml(script: AnimationScript, plan: { scriptWriter?: { mode: string; calls: number } }): string {
  const c = script.character;
  const beats = script.beats.map((bs, i) => {
    const dirs = BODY_PARTS.filter((p) => !isHold(bs.body[p])).map((p) => `<span class="sp-dir"><small>${PART_LABEL[p]}${intensityBar(bs, p)}</small>${esc(bs.body[p])}</span>`).join('');
    return `<li><div class="sp-head"><b>${i + 1}</b> ${esc(bs.action)}${bs.intent ? ` <i>— ${esc(bs.intent)}</i>` : ''}<span class="sp-time">${esc(scriptLine(bs))}</span></div>
      <div class="sp-dirs">${dirs || '<span class="sp-dir hold">every part holds</span>'}</div>
      <div class="sp-meta">👁 ${esc(bs.gaze)}${bs.gazeTarget ? ` <small>[${esc(pretty(bs.gazeTarget))}]</small>` : ''}${/^\s*none\s*$/i.test(bs.weightShift) ? '' : ` · ⚖ ${esc(bs.weightShift)}`}${bs.weight && bs.weight !== 'none' ? ` <small>[${esc(bs.weight)}]</small>` : ''}${bs.anticipation !== 'none' ? ` · anticipation ${esc(bs.anticipation)}` : ''} · ${esc(bs.accent)}${/^\s*none\s*$/i.test(bs.secondary) ? '' : ` · ↝ ${esc(bs.secondary)}`}</div></li>`;
  }).join('');
  const mode = plan.scriptWriter ? ` · ${esc(plan.scriptWriter.mode)} writer${plan.scriptWriter.calls > 1 ? ` (${plan.scriptWriter.calls} calls)` : ''}` : '';
  return `<details class="script-panel"><summary>🎬 Director's script <small>${esc(c.archetype ?? c.style)} · ${esc(c.emotion)} · energy ${c.energy.toFixed(2)} · ${script.beats.length} beat${script.beats.length === 1 ? '' : 's'}${mode}</small></summary><ol>${beats}</ol></details>`;
}

function scriptTipHtml(t: NonNullable<TipData['beatScript']>): string {
  const { bs, validation, repaired } = t;
  const parts = BODY_PARTS.map((p) => `<div class="tip-dir ${isHold(bs.body[p]) ? 'hold' : ''}"><span>${PART_LABEL[p]}${intensityBar(bs, p)}</span><span>${esc(isHold(bs.body[p]) ? 'hold' : bs.body[p])}</span></div>`).join('');
  const val = validation ? ` · stageable ${validation.stageable?.toFixed(2) ?? '–'} · on-prompt ${validation.matchesPrompt?.toFixed(2) ?? '–'}` : '';
  return `<div class="tip-script"><b>${esc(bs.action)}</b>${bs.intent ? ` <i>— ${esc(bs.intent)}</i>` : ''}</div>
    <div class="tip-foot">${esc(scriptLine(bs))} · hand ${esc(bs.dominantHand)} · anticipation ${esc(bs.anticipation)} · ${esc(bs.accent)}</div>
    ${parts}
    <div class="tip-foot">gaze: ${esc(bs.gaze)}${bs.gazeTarget ? ` [${esc(pretty(bs.gazeTarget))}]` : ''} · weight: ${esc(bs.weightShift)}${bs.weight ? ` [${esc(bs.weight)}]` : ''} · follow-through: ${esc(bs.secondary)}</div>
    <div class="tip-foot">Decision model check${val}${repaired ? ' · <b>rewritten by repair</b>' : ''}</div>`;
}

function showTip(cell: HTMLElement): void {
  const data = tipData.get(cell.dataset.tip ?? '');
  const tip = $('#tip');
  if (!data) { tip.classList.remove('on'); return; }
  if (data.beatScript) {
    tip.innerHTML = `<div class="tip-title">${esc(data.title)}</div>${scriptTipHtml(data.beatScript)}`;
    placeTip(cell);
    return;
  }
  const rows = (data.dist ?? []).slice(0, 4);
  if (data.dist && !rows.some((o) => o.value === data.chosen)) { const c = data.dist.find((o) => o.value === data.chosen); if (c) rows[rows.length - 1] = c; }
  tip.innerHTML = `<div class="tip-title">${esc(data.title)}</div>
    ${data.script ? `<div class="tip-script">${esc(data.script)}</div>` : ''}
    ${data.mask ? `<div class="tip-foot">${esc(data.mask)}</div>` : ''}
    ${data.s1Top ? `<div class="tip-esc">Decision model preferred <b>${esc(pretty(data.s1Top))}</b>; LLM chose <b>${esc(pretty(data.chosen))}</b></div>` : ''}
    ${rows.map((o) => `<div class="prob ${o.value === data.chosen ? 'chosen' : ''}"><span class="prob-label">${esc(pretty(o.value))}</span>
      <span class="prob-track"><span class="prob-fill" style="width:${(o.probability * 100).toFixed(1)}%"></span></span><span class="prob-val">${o.probability.toFixed(2)}</span></div>`).join('')}
    ${data.dist ? `<div class="tip-foot">top-4 of ${data.dist.length} options · Decision model distribution</div>` : `<div class="tip-foot">${esc(data.note ?? '')}</div>`}`;
  placeTip(cell);
}

function placeTip(cell: HTMLElement): void {
  const tip = $('#tip');
  const r = cell.getBoundingClientRect();
  tip.classList.add('on');
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = r.right + 8, y = r.top - 6;
  if (x + tw > innerWidth - 8) x = r.left - tw - 8;
  if (y + th > innerHeight - 8) y = innerHeight - th - 8;
  tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
}

// ---------------- Judge lane ----------------
const NEGATIVE = /intersect|off_balance|clip|unnatural|broken|penetrat|slid|float/;

function parseCritique(text: string): string[] {
  const lines = text.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  if (lines.length > 1) return lines;
  return text.split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);
}

/** Pull a time range and body part out of a critique bullet. */
function critiqueTarget(line: string): { range?: [number, number]; part: BodyPart | null } {
  let range: [number, number] | undefined;
  const m = /(\d+(?:\.\d+)?)\s*(ms|s)?\s*(?:–|—|-|to)\s*(\d+(?:\.\d+)?)\s*(ms|s)\b/.exec(line);
  if (m) { const unit = m[4] === 's' ? 1000 : 1; range = [parseFloat(m[1]!) * unit, parseFloat(m[3]!) * unit]; }
  else {
    const t = /t\s*=\s*(\d+(?:\.\d+)?)\s*(ms|s)/.exec(line);
    if (t) { const v = parseFloat(t[1]!) * (t[2] === 's' ? 1000 : 1); range = [Math.max(0, v - 250), v + 250]; }
  }
  const beat = /beat\s*(\d+)/i.exec(line);
  if (!range && beat) { const sp = S.spans.find((s) => s.beatIndex === parseInt(beat[1]!, 10) - 1); if (sp) range = [sp.startMs, sp.endMs]; }
  let part: BodyPart | null = null;
  for (const w of line.toLowerCase().match(/(left|right)[ _](arm|hand|forearm)|[lr]_(shoulder|elbow|wrist|hip|knee|ankle)|\b(legs?|knees?|feet|foot|head|neck|spine|torso|chest|hips)\b/g) ?? []) {
    part = partFromName(w.replace(/forearm/, 'arm')); if (part) break;
  }
  return { range, part };
}

function renderJudge(): void {
  const run = S.run;
  if (!run) return;
  const j = S.judges.get(run.clip.id) ?? (run.judge as HJudge | undefined);
  const beats = run.decision.plan.beats;
  if (!j) {
    $('#judge').innerHTML = `<div class="judging"><span class="spinner s2"></span> judging… <small>clip ${esc(run.clip.id)}</small></div>
      <p class="muted">Physics checks → realism model → video judge on the motion board → contact-sheet checks (per-beat “shows X”) → Tier 3 VLM rubric${S.system2 ? '' : ' <span class="warn">(Tier 3 off: LLM off)</span>'}</p>`;
    $('#judge-sum').innerHTML = '';
    return;
  }
  const waited = S.pendingSince !== undefined ? performance.now() - S.pendingSince : undefined;
  const rc = j.reward >= 0.7 ? 'good' : j.reward >= 0.5 ? 'warn' : 'bad';
  const sumTip = j.breakdown?.intent !== undefined && j.breakdown.motion !== undefined ? ` title="does what was asked ${j.breakdown.intent.toFixed(2)} · moves naturally ${j.breakdown.motion.toFixed(2)}"` : '';
  $('#judge-sum').innerHTML = `<span class="h-reward ${rc}"${sumTip}>reward <b>${j.reward.toFixed(2)}</b></span>${waited !== undefined ? `<small class="muted">arrived after ${ms(waited)}</small>` : ''}`;

  // per-beat "shows X", aligned with the beat columns above
  const perBeat: PerBeatScore[] = j.perBeat ?? (j.tier2 ?? []).flatMap((p) => { const m = /beat[_ ]?(\d+)/i.exec(p.name); return m ? [{ beat: parseInt(m[1]!, 10), score: p.probability }] : []; });
  const cells: string[] = [`<div class="bt-label">Shows beat?<small>Tier 2 · decision model</small></div>`];
  for (const b of run.decision.beats) {
    const pb = perBeat.find((x) => x.beat === b.beatIndex);
    if (!pb) { cells.push(`<div class="jb-cell none">–</div>`); continue; }
    const cls = pb.score >= 0.7 ? 'good' : pb.score >= 0.5 ? 'warn' : 'bad';
    const { part } = critiqueTarget(pb.issue ?? '');
    cells.push(`<div class="jb-cell ${cls} clickable" data-beat="${b.beatIndex}" data-focus-beat="${b.beatIndex}" ${part ? `data-part="${part}"` : ''} title="${esc(`shows “${beats[b.beatIndex]?.phrase ?? ''}”: ${pb.score.toFixed(2)}${pb.issue ? ` — ${pb.issue}` : ''}`)}">
      <span class="jb-top"><span class="prob-track"><span class="prob-fill" style="width:${pct(pb.score)}"></span></span><b>${pb.score.toFixed(2)}</b></span>
      <span class="jb-issue">${pb.issue ? `✗ ${esc(pb.issue)}` : '✓ reads clearly'}</span></div>`);
  }
  const parts: string[] = [`<div class="bt-grid jb-grid" style="--beats:${run.decision.beats.length}">${cells.join('')}</div>`];

  // Tier 1
  const t1 = j.tier1.map((c, i) => {
    const part = partFromName(c.elementId);
    return `<button class="chip ${c.pass ? 'pass' : 'fail'}" ${c.pass ? 'disabled' : `data-check="${i}"`} title="${esc(c.detail + (c.tRange ? ` [${sec(c.tRange[0])}–${sec(c.tRange[1])}]` : '') + (part ? ` · ${part}` : ''))}">${c.pass ? '✓' : '✗'} ${esc(pretty(c.name))}</button>`;
  }).join('');
  const fails = j.tier1.filter((c) => !c.pass);
  const col1 = `<div class="tier"><h4>Tier 1 · physics checks <small>Code · ${j.tier1.length - fails.length}/${j.tier1.length} pass</small></h4><div class="chips">${t1}</div>
    ${fails.length ? `<div class="muted fail-hint">click a ✗ check to seek + highlight</div>` : ''}</div>`;

  // Tier 2 non-beat predicates + Tier 3 rubric
  const preds = (j.tier2 ?? []).filter((p) => !/beat[_ ]?\d+/i.test(p.name));
  const t2 = preds.length ? `<div class="tier"><h4>Tier 2 · image predicates <small>Decisions API</small></h4>${preds.map((p) => {
    const neg = NEGATIVE.test(p.name);
    const bad = neg ? p.probability > 0.5 : p.probability < 0.5;
    return `<div class="prob ${bad ? 'bad' : ''}"><span class="prob-label">${esc(pretty(p.name))}</span><span class="prob-track"><span class="prob-fill ${neg ? 'neg' : 's1'}" style="width:${pct(p.probability)}"></span></span><span class="prob-val">${p.probability.toFixed(2)}</span></div>`;
  }).join('')}</div>` : '';
  const t3 = j.tier3 ? `<div class="tier"><h4>Tier 3 · VLM rubric <small>${esc(j.tier3.model)} · ${ms(j.tier3.latencyMs)}</small></h4>${Object.entries(j.tier3.scores).map(([k, v]) => `
    <div class="prob score5"><span class="prob-label">${esc(pretty(k))}</span><span class="prob-track"><span class="prob-fill s2" style="width:${(v / 5) * 100}%"></span></span><span class="prob-val">${v}/5</span></div>`).join('')}</div>`
    : `<div class="tier"><h4>Tier 3 · VLM rubric</h4><p class="muted">${S.system2 ? 'not sampled for this run' : 'LLM off — skipped'}</p></div>`;

  const crit = j.critique ?? j.tier3?.critique;
  const bullets = crit ? parseCritique(crit) : [];
  const col3 = `<div class="tier"><h4>Critique <small>LLM · click a line to inspect</small></h4>${bullets.length ? `<ul class="critique-list">${bullets.map((b) => {
    const tg = critiqueTarget(b);
    return `<li class="${tg.range || tg.part ? 'clickable' : ''}" ${tg.range ? `data-range="${tg.range[0]},${tg.range[1]}"` : ''} ${tg.part ? `data-part="${tg.part}"` : ''}>${esc(b)}</li>`;
  }).join('')}</ul>` : `<p class="muted">${S.system2 ? 'no critique' : 'LLM off — no critique'}</p>`}</div>`;

  parts.push(`${rewardBreakdownHtml(j)}<div class="j-cols"><div class="j-col">${col1}${t2}</div><div class="j-col">${t3}</div><div class="j-col">${col3}</div></div>`);
  $('#judge').innerHTML = parts.join('');
  setActiveBeat(S.activeBeat, true);
}

/** Plain-language labels of the reward components (docs/judges.md). */
const REWARD_PART_LABEL: Record<string, [string, string]> = {
  matchesPrompt: ['Contact sheet matches', 'Tier 2 image check on the 3x3 contact sheet (decision model)'],
  videoIntent: ['Motion board matches', 'Video judge on the evidence board: frames, trails and speed curves (decision model)'],
  moveReference: ['Looks like the named move', 'Reference check against the move card (named moves only)'],
  realism: ['Moves like real mocap', 'Realism model v2: motion statistics learned from real recordings vs generated clips'],
  videoMotion: ['Motion board: natural', 'Video judge on the evidence board: weight, overlap, ease, timing, foot contact'],
  tier1: ['Physics checks passed', 'Tier 1 code checks: pass fraction'],
};
/** Reward breakdown block (combined judge): intent and motion, each with its components. */
function rewardBreakdownHtml(j: HJudge): string {
  const b = j.breakdown;
  if (!b) return '';
  const bar = (label: string, tip: string, v: number | undefined, cls: string) => v === undefined ? '' :
    `<div class="prob" title="${esc(tip)}"><span class="prob-label">${esc(label)}</span><span class="prob-track"><span class="prob-fill ${cls}" style="width:${pct(v)}"></span></span><span class="prob-val">${v.toFixed(2)}</span></div>`;
  const comp = (keys: string[]) => keys.map((k) => { const [l, t] = REWARD_PART_LABEL[k] ?? [k, k]; return bar(`· ${l}`, t, b.parts[k as keyof typeof b.parts], 'sub'); }).join('');
  const notes = [b.gated ? 'capped at 0.40: it does not do what was asked' : '', b.capped ? 'capped at 0.50: a physics check failed hard' : ''].filter(Boolean);
  return `<div class="tier reward-breakdown"><h4>Reward breakdown <small>${b.mode === 'combined' ? '0.2 × does what was asked + 0.8 × moves naturally' : 'legacy reward'}</small></h4>
    <div class="rb-grid"><div>${bar('Does what was asked', 'Intent: weighted mean of the request checks below', b.intent, 's1')}${comp(['matchesPrompt', 'videoIntent', 'moveReference'])}</div>
    <div>${bar('Moves naturally', 'Motion: weighted mean of the motion measures below', b.motion, 's2')}${comp(['realism', 'videoMotion', 'tier1'])}</div></div>
    ${notes.length ? `<p class="warn">${esc(notes.join('; '))}</p>` : ''}
    ${b.legacy !== undefined && b.mode === 'combined' ? `<p class="muted" title="The old reward (Tier 1/2/3 mix) scored at chance on real-vs-generated motion (docs/judges.md); shown for comparison only">old reward ${b.legacy.toFixed(2)}</p>` : ''}</div>`;
}

// ---------------- focus (seek + highlight) ----------------
function setFocus(range: [number, number] | undefined, part: BodyPart | null, label: string): void {
  if (!S.run) return;
  const r: [number, number] = range ?? [0, S.run.clip.durationMs];
  S.focus = { range: r, part, label };
  S.t = r[0]; S.playing = true; updatePlayBtn();
  timeline.showRange(r);
  viewport.highlight(part);
  const f = $<HTMLButtonElement>('#focus');
  f.hidden = false;
  f.innerHTML = `<span class="dotp"></span>${part ? `<b>${esc(PART_LABEL[part])}</b> · ` : ''}${esc(label)} · ${sec(r[0])}–${sec(r[1])} <i>✕</i>`;
}
function clearFocus(): void {
  S.focus = undefined;
  timeline.showRange(null);
  viewport.highlight(S.hoverPart);
  $('#focus').hidden = true;
  document.querySelectorAll('.focused').forEach((n) => n.classList.remove('focused'));
}

function onJudgeClick(e: MouseEvent): void {
  const el = (e.target as HTMLElement).closest<HTMLElement>('.clickable, [data-check]');
  if (!el || !S.run) return;
  const j = S.judges.get(S.run.clip.id);
  document.querySelectorAll('.focused').forEach((n) => n.classList.remove('focused'));
  el.classList.add('focused');
  if (el.dataset.check !== undefined && j) {
    const c = j.tier1[parseInt(el.dataset.check, 10)]!;
    setFocus(c.tRange, partFromName(c.elementId), c.detail || pretty(c.name));
  } else if (el.dataset.focusBeat !== undefined) {
    const sp = S.spans.find((s) => s.beatIndex === parseInt(el.dataset.focusBeat!, 10));
    setFocus(sp ? [sp.startMs, sp.endMs] : undefined, (el.dataset.part as BodyPart) || null, `beat ${parseInt(el.dataset.focusBeat, 10) + 1}`);
  } else {
    const range = el.dataset.range?.split(',').map(Number) as [number, number] | undefined;
    setFocus(range, (el.dataset.part as BodyPart) || null, 'critique');
  }
}

// ---------------- playback ----------------
/** Pose the viewport at clip time t (root motion on / off), its seat props with it. */
function showPose(clip: Parameters<typeof sampleClip>[0], t: number): void {
  const s = sampleClip(clip, t);
  const shown = displayPose(s, S.rootMotion);
  viewport.pose(shown);
  viewport.seatsAt(t, shown.root.x - s.root.x, shown.root.z - s.root.z);
  // (a car: the views turn with its heading, stage.ts mountViewYaw; root motion off shows it in place, unturned)
  viewport.setViewYaw(S.rootMotion ? mountViewYaw(clip as Parameters<typeof mountViewYaw>[0], t) ?? craftViewYaw(clip as Parameters<typeof craftViewYaw>[0]) ?? 0 : 0);
}

const REST_POSE = { joints: Object.fromEntries(JOINTS.map((j) => [j, [0, 0, 0] as Euler])) as Record<JointName, Euler>, root: { x: 0, y: 0, z: 0, yaw: 0 } };
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(100, now - last);
  last = now;
  const run = S?.run;
  if (run) {
    const start = S.focus?.range[0] ?? 0, end = S.focus?.range[1] ?? run.clip.durationMs;
    let wrapped = false;
    if (S.playing && !timeline.scrubbing) {
      S.t += dt * S.speed;
      if (S.t >= end) {
        if (S.loop || S.focus) { S.t = start + ((S.t - end) % Math.max(1, end - start)); wrapped = true; }
        else { S.t = end; S.playing = false; updatePlayBtn(); }
      }
    }
    showPose(run.clip, S.t);
    if (wrapped) {
      // loop restart: the character snaps back to where the range starts; fade + snap the camera instead of
      // whipping it (and a turned character snapping its facing) across the screen
      viewport.snapFollow();
      if (loopSeamJumps(sampleClip(run.clip, start).root, sampleClip(run.clip, end).root, S.rootMotion)) viewport.fadeIn();
    }
    const beat = S.spans.find((s) => S.t >= s.startMs && S.t < s.endMs)?.beatIndex ?? -1;
    timeline.setTime(S.t, beat);
    lanes.setTime(S.t);
    setActiveBeat(beat);
  } else viewport.pose(REST_POSE);
  previewFrame();
  viewport.render(dt);
  requestAnimationFrame(frame);
}

function setActiveBeat(beat: number, force = false): void {
  if (!S || (!force && beat === S.activeBeat)) return;
  S.activeBeat = beat;
  document.querySelectorAll('[data-beat].active').forEach((n) => { if (!n.closest('.timeline')) n.classList.remove('active'); });
  if (beat >= 0) document.querySelectorAll(`.bt-grid [data-beat="${beat}"]`).forEach((n) => n.classList.add('active'));
  const run = S.run;
  const cap = $('#caption');
  if (!run) { cap.innerHTML = ''; return; }
  const b = run.decision.plan.beats[beat];
  const n = run.decision.plan.beats.length;
  cap.innerHTML = b ? `<span class="cap-idx">${beat + 1}/${n}</span><span class="cap-text">${esc(b.phrase)}</span>` : `<span class="cap-idx rest">rest</span>`;
}

function updatePlayBtn(): void { $('#play').textContent = S.playing ? '❚❚' : '▶'; }

// ---------------- metrics / bottom ----------------
function renderCost(): void { $('#cost').textContent = usd(Math.max(S.metrics?.cumulativeCostUsd ?? 0, S.localCost)); }

function renderMetrics(m: HMetrics): void {
  S.metrics = m;
  charts.reward.set(m.series.reward);
  charts.escalation.set(m.series.escalation);
  renderCost();
  const lat = Object.entries(m.latency ?? {}).map(([k, v]) => `<div class="kpi small"><span>${esc(SOURCE[k as DecisionSource]?.label ?? k)} p50 / p95</span><b>${ms(v.p50)} / ${ms(v.p95)}</b></div>`).join('');
  $('#kpis').innerHTML = `
    <div class="kpi"><span>Reward</span><b>${m.rollingReward.toFixed(2)}</b></div>
    <div class="kpi"><span>Escalation</span><b>${pct(m.escalationRate)}</b></div>
    <div class="kpi"><span>Agreement</span><b>${pct(m.agreementRate)}</b></div>
    <div class="kpi"><span>Spent</span><b>${usd(m.cumulativeCostUsd)}</b></div>${lat}`;
  if (performance.now() - lastCompare > 4000) void loadCompare();
}

let lastCompare = 0;
async function loadCompare(): Promise<void> {
  lastCompare = performance.now();
  try {
    const { rows } = await S.backend.getCompare();
    const label: Record<string, string> = { decisions: 'Decisions (decision model + LLM on escalation)', rules: 'Rules-only (code)', llm: 'LLM-only' };
    const best = Math.max(...rows.map((r) => r.meanReward));
    const bestGold = Math.max(...rows.map((r) => r.goldAgreement ?? -1));
    $('#compare tbody').innerHTML = rows.map((r) => `<tr class="${r.mode === S.mode ? 'cur' : ''}">
      <td>${esc(label[r.mode] ?? r.mode)}</td><td>${ms(r.p50LatencyMs)}</td><td>$${r.costPer1kUsd.toFixed(2)}</td>
      <td class="${r.meanReward === best ? 'best' : ''}">${r.meanReward.toFixed(2)}</td>
      <td class="${r.goldAgreement !== undefined && r.goldAgreement === bestGold ? 'best' : ''}">${r.goldAgreement !== undefined ? pct(r.goldAgreement) : '–'}</td></tr>`).join('');
  } catch (err) {
    $('#compare tbody').innerHTML = `<tr><td colspan="5" class="error-text">compare failed: ${esc(String(err))}</td></tr>`;
  }
}

// ---------------- wiring ----------------
async function boot(): Promise<void> {
  const { backend, presets } = await connectBackend();
  S = { backend, mode: 'decisions', planner: 'script', scriptMode: 'fast', system2: true, spans: [], judges: new Map(), localCost: 0, seq: 0, t: 0, playing: true, speed: 1, loop: true, rootMotion: loadRootMotion(globalThis.localStorage), realMotion: 'auto', timelineMode: 'auto', activeBeat: -2, hoverPart: null };
  viewport.setFollow(S.rootMotion);
  const conn = $('#conn');
  conn.textContent = backend.mock ? 'MOCK DATA' : 'live · :8787';
  conn.classList.toggle('mock', backend.mock);
  const eng = viewport.mannequin.engine;
  $('#engine').textContent = eng.rig === 'real' && eng.sampler === 'real' ? 'engine: src/humanoid' : `rig: ${eng.rig} · sampler: ${eng.sampler}`;
  $('#engine').classList.toggle('placeholder', eng.rig !== 'real' || eng.sampler !== 'real');

  $('#presets').innerHTML = `<span class="ctl-label">Try</span>` + presets.map((p) => `<button type="button" class="h-chip" data-prompt="${esc(p)}">${esc(p)}</button>`).join('');
  $('#presets').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('.h-chip'); if (b) void generate(b.dataset.prompt!); });
  $('#persona-chips').innerHTML = PERSONALITY_PRESETS.map((p) => `<button type="button" class="h-chip persona" data-persona="${esc(p.text)}">${esc(p.label)}</button>`).join('');
  const syncPersona = () => document.querySelectorAll<HTMLElement>('#persona-chips .h-chip').forEach((c) => c.classList.toggle('on', c.dataset.persona === $<HTMLInputElement>('#personality').value.trim()));
  $('#persona-chips').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.h-chip');
    if (!b) return;
    const inp = $<HTMLInputElement>('#personality');
    inp.value = inp.value.trim() === b.dataset.persona ? '' : b.dataset.persona!;
    syncPersona();
    if ($<HTMLInputElement>('#prompt').value.trim()) void generate($<HTMLInputElement>('#prompt').value);
  });
  $('#personality').addEventListener('input', syncPersona);
  $('#prompt-form').addEventListener('submit', (e) => { e.preventDefault(); submit($<HTMLInputElement>('#prompt').value); });
  setupVideoInput();

  document.querySelectorAll<HTMLButtonElement>('#mode button').forEach((b) => b.addEventListener('click', () => {
    S.mode = b.dataset.mode as RunMode;
    document.querySelectorAll('#mode button').forEach((x) => x.classList.toggle('on', x === b));
    void loadCompare();
  }));
  document.querySelectorAll<HTMLButtonElement>('#planner button').forEach((b) => b.addEventListener('click', () => {
    S.planner = b.dataset.planner as PlannerKind;
    document.querySelectorAll('#planner button').forEach((x) => x.classList.toggle('on', x === b));
    $('#script-mode').classList.toggle('off', S.planner !== 'script');
  }));
  document.querySelectorAll<HTMLButtonElement>('#script-mode button').forEach((b) => b.addEventListener('click', () => {
    S.scriptMode = b.dataset.scriptMode as ScriptModeKind;
    document.querySelectorAll('#script-mode button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  $<HTMLInputElement>('#kill2').addEventListener('change', (e) => {
    S.system2 = !(e.target as HTMLInputElement).checked;
    document.body.classList.toggle('s2-killed', !S.system2);
  });
  document.querySelectorAll<HTMLButtonElement>('#views button').forEach((b) => b.addEventListener('click', () => {
    viewport.setView(b.dataset.view as ViewName);
    document.querySelectorAll('#views button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  document.querySelectorAll<HTMLButtonElement>('#speed button').forEach((b) => b.addEventListener('click', () => {
    S.speed = parseFloat(b.dataset.speed!);
    document.querySelectorAll('#speed button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  $('#play').addEventListener('click', () => {
    if (!S.playing && S.run && S.t >= (S.focus?.range[1] ?? S.run.clip.durationMs)) S.t = S.focus?.range[0] ?? 0;
    S.playing = !S.playing; updatePlayBtn();
  });
  $('#replay').addEventListener('click', () => { S.t = S.focus?.range[0] ?? 0; S.playing = true; updatePlayBtn(); });
  $<HTMLInputElement>('#loop').addEventListener('change', (e) => { S.loop = (e.target as HTMLInputElement).checked; });
  const rm = $<HTMLInputElement>('#rootmotion');
  rm.checked = S.rootMotion;
  rm.addEventListener('change', () => {
    S.rootMotion = rm.checked;
    saveRootMotion(globalThis.localStorage, S.rootMotion);
    if (S.run) showPose(S.run.clip, S.t);
    viewport.setFollow(S.rootMotion);
  });
  S.realMotion = loadTri(globalThis.localStorage?.getItem(REAL_MOTION_KEY));
  const syncRm = () => document.querySelectorAll<HTMLButtonElement>('#realmotion button').forEach((x) => x.classList.toggle('on', x.dataset.rm === S.realMotion));
  syncRm();
  document.querySelectorAll<HTMLButtonElement>('#realmotion button').forEach((b) => b.addEventListener('click', () => {
    S.realMotion = b.dataset.rm as RealMotionMode;
    globalThis.localStorage?.setItem(REAL_MOTION_KEY, S.realMotion);
    syncRm();
    if (S.baseRun?.clipPoses) showRun(S.baseRun, true);
  }));
  S.timelineMode = loadTri(globalThis.localStorage?.getItem(TIMELINE_MODE_KEY));
  const syncTl = () => document.querySelectorAll<HTMLButtonElement>('#tlmode button').forEach((x) => x.classList.toggle('on', x.dataset.tl === S.timelineMode));
  syncTl();
  document.querySelectorAll<HTMLButtonElement>('#tlmode button').forEach((b) => b.addEventListener('click', () => {
    S.timelineMode = b.dataset.tl as TriMode;
    globalThis.localStorage?.setItem(TIMELINE_MODE_KEY, S.timelineMode);
    syncTl();
  }));
  lanes.onPick = (id) => feedback.setTargetAction(id);
  lanes.onSeek = (t) => timeline.onSeek(t);
  $('#focus').addEventListener('click', clearFocus);
  timeline.onSeek = (t) => {
    if (S.focus && (t < S.focus.range[0] || t > S.focus.range[1])) clearFocus();
    S.t = t;
    if (S.run) { showPose(S.run.clip, t); viewport.snapFollow(); }
  };
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); $('#play').click(); }
    if (e.key === 'Escape') clearFocus();
  });

  // System 1 lane: distribution tooltip + hover-to-highlight body part
  const s1 = $('#s1');
  s1.addEventListener('pointerover', (e) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('.bt-cell, .bt-head[data-tip]');
    if (cell) showTip(cell); else $('#tip').classList.remove('on');
    const part = ((e.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part as BodyPart | undefined) ?? null;
    if (part !== S.hoverPart) { S.hoverPart = part; if (!S.focus) viewport.highlight(part); }
  });
  s1.addEventListener('pointerleave', () => { $('#tip').classList.remove('on'); S.hoverPart = null; if (!S.focus) viewport.highlight(null); });
  s1.addEventListener('focusin', (e) => { const c = (e.target as HTMLElement).closest<HTMLElement>('.bt-cell, .bt-head[data-tip]'); if (c) showTip(c); });
  s1.addEventListener('focusout', () => $('#tip').classList.remove('on'));
  s1.addEventListener('click', (e) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('.bt-cell, .bt-head');
    if (!cell || !S.run) return;
    const sp = S.spans.find((s) => s.beatIndex === parseInt(cell.dataset.beat ?? '-1', 10));
    if (sp) { S.t = sp.startMs; if (S.focus) clearFocus(); }
  });
  $('#judge').addEventListener('click', onJudgeClick);

  backend.stream({
    onJudge: ({ clipId, judge }) => {
      S.judges.set(clipId, judge);
      feedback.onJudge(clipId, judge);
      rating.onJudge(clipId, judge);
      if (S.judges.size > 200) S.judges.delete(S.judges.keys().next().value!);
      if (S.run?.clip.id === clipId) renderJudge();
    },
    onMetrics: renderMetrics,
    onStatus: (ok) => { if (!backend.mock) { conn.textContent = ok ? 'live · :8787' : 'stream reconnecting…'; conn.classList.toggle('down', !ok); } },
  });
  void loadCompare();
  const asked = new URLSearchParams(location.search).get('prompt');
  const first = asked ?? presets[0];
  // a reload keeps the feedback history: show the last session's current version instead of a fresh preset run
  if (!(asked === null && feedback.restore()) && first) void generate(first);
}

// ---------------- video input (./video.ts, docs/video-guided.md "Using it in the UI") ----------------
function videoStatus(text: string, cls: '' | 'error' | 'warn' = ''): void {
  const el = $('#video-status');
  el.textContent = text;
  el.className = `h-video-status${cls ? ` ${cls}` : ''}`;
}

async function chooseVideo(file: File): Promise<void> {
  video?.abort?.abort();
  clearVideo(false);
  $('#video-row').hidden = false;
  $('#video-name').textContent = file.name;
  videoStatus('opening…');
  try {
    const src = await openSource(file);
    video = { src };
    $('#video-pick').classList.add('on');
    const dur = `${src.durationS.toFixed(1)} s`;
    $('#video-name').textContent = `${file.name} · ${dur} · ${src.width}×${src.height}`;
    videoStatus(src.capped ? `longer than 30 s: only the first 30 s are used · ${VIDEO_LIMITS_TEXT}` : `${src.times.length} frames to track · ${VIDEO_LIMITS_TEXT}`, src.capped ? 'warn' : '');
    $<HTMLInputElement>('#prompt').placeholder = 'Optional with a video: name the move or its style (e.g. “tired”)';
    showPreviewSource(src);
  } catch (e) {
    video = undefined;
    $('#video-pick').classList.remove('on');
    videoStatus(e instanceof VideoError ? e.message : `Could not open the file: ${String(e)}`, 'error');
  }
}

/** Back to the text-only flow. hideRow false: leave the video row visible (for the next file's status). */
function clearVideo(hideRow = true): void {
  video?.abort?.abort();
  closeSource(video?.src);
  video = undefined;
  $('#video-pick').classList.remove('on');
  $<HTMLInputElement>('#video-file').value = '';
  $<HTMLInputElement>('#prompt').placeholder = 'Describe a motion… e.g. “jump for joy, then take a proud bow”';
  if (hideRow) { $('#video-row').hidden = true; videoStatus(''); }
  showPreviewSource(undefined);
}

function showPreviewSource(src: VideoSource | undefined): void {
  const box = $('#vpreview');
  const v = $<HTMLVideoElement>('#vpreview-video');
  const img = $<HTMLImageElement>('#vpreview-img');
  v.pause();
  if (!src) { v.removeAttribute('src'); v.load(); img.removeAttribute('src'); box.hidden = true; return; }
  const gif = src.kind === 'gif';
  v.hidden = gif; img.hidden = !gif;
  if (gif) img.src = src.url; else { v.src = src.url; v.currentTime = 0; }
  box.hidden = false;
}

/** The preview follows the clip only while a run of the current video is shown. */
let previewRun: VideoRunResponse | undefined;
function syncPreview(run: VideoRunResponse | undefined): void {
  previewRun = run && video ? run : undefined;
  if (!video) $('#vpreview').hidden = true;
  else $('#vpreview').hidden = false;
}

function previewFrame(): void {
  const v = document.querySelector<HTMLVideoElement>('#vpreview-video');
  if (!v || !previewRun || !video || video.src.kind !== 'video' || !S?.run || S.run !== previewRun || v.readyState < 2) return;
  const target = Math.min(v.duration || Infinity, S.t / 1000 + (previewRun.video.keys[0]?.tMs ?? 0) / 1000);
  if (S.playing && !timeline.scrubbing) {
    if (v.playbackRate !== S.speed) v.playbackRate = S.speed;
    if (v.paused) void v.play().catch(() => undefined);
    if (!v.seeking && Math.abs(v.currentTime - target) > 0.2) v.currentTime = target;
  } else {
    if (!v.paused) v.pause();
    if (!v.seeking && Math.abs(v.currentTime - target) > 0.03) v.currentTime = target;
  }
}

function setupVideoInput(): void {
  const input = $<HTMLInputElement>('#video-file');
  input.addEventListener('change', () => { const f = input.files?.[0]; if (f) void chooseVideo(f); });
  $('#video-pick').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  $('#video-clear').addEventListener('click', () => clearVideo());
  const canvas = $('#canvas');
  const drop = $('#drop');
  let depth = 0;
  const hasFile = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  canvas.addEventListener('dragenter', (e) => { if (!hasFile(e)) return; e.preventDefault(); depth++; drop.hidden = false; });
  canvas.addEventListener('dragover', (e) => { if (hasFile(e)) e.preventDefault(); });
  canvas.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) drop.hidden = true; });
  canvas.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; drop.hidden = true;
    const f = e.dataTransfer?.files?.[0];
    if (f) void chooseVideo(f);
  });
}

async function generateFromVideo(prompt: string): Promise<void> {
  if (!video) return;
  if (S.backend.mock) { videoStatus('Video needs the server (this page is showing mock data).', 'error'); return; }
  const cur = video;
  const seq = ++S.seq;
  cur.abort?.abort();
  const abort = new AbortController();
  cur.abort = abort;
  const busy = (t: string) => { if (seq === S.seq) $('#busy-text').textContent = t; };
  $('#busy').hidden = false;
  $<HTMLButtonElement>('#generate').disabled = true;
  $('#s1').classList.add('stale');
  $('#judge').innerHTML = `<p class="muted">Waiting for the clip…</p>`;
  $('#judge-sum').innerHTML = '';
  document.querySelectorAll('.h-chip').forEach((c) => c.classList.remove('on'));
  try {
    if (!cur.track) {
      busy('Loading the pose tracker…');
      cur.track = await trackSource(cur.src, (d, n, phase) => {
        busy(phase === 'loading' ? 'Loading the pose tracker (MediaPipe, ~45 MB the first time)…' : `Tracking ${d}/${n} frames in your browser…`);
        if (phase === 'tracking') videoStatus(`tracking ${d}/${n} frames…`);
      }, abort.signal);
    }
    if (seq !== S.seq) return;
    const tr = cur.track;
    const found = tr.dets.filter((d) => d.world).length;
    videoStatus(`tracked ${tr.dets.length} frames in ${(tr.trackMs / 1000).toFixed(1)} s (${Math.round(tr.msPerFrame)} ms/frame) · person in ${found}`);
    busy('Building keys + realism layers (code)…');
    const req = videoRequest(cur.src, tr, prompt, styleIdle === 'on');
    const run = await postVideoRun(req);
    if (seq !== S.seq) return;
    S.judges.set(run.clip.id, run.judge as HJudge);
    showRun(run);
    if (videoHeadFill === 'on') {
      const frames = run.video.headFillFrames;
      busy(`Head fill: cropping the person at ${frames.length} key frames…`);
      const crops = await personCrops(cur.src, tr.dets, frames, (d, n) => busy(`Head fill: cropping ${d}/${n} key frames…`));
      if (seq !== S.seq) return;
      if (!crops.length) { videoStatus('Head fill skipped: no person box at the key frames (showing A+L).', 'warn'); return; }
      busy(`Head fill: the decision model reads the head at ${crops.length} key frames…`);
      try {
        const filled = await postVideoRun({ ...req, headFill: { crops } });
        if (seq !== S.seq) return;
        S.localCost += filled.video.headFill?.costUsd ?? 0;
        S.judges.set(filled.clip.id, filled.judge as HJudge);
        showRun(filled, true);
      } catch (e) {
        if (seq === S.seq) videoStatus(`Head fill failed, showing A+L: ${e instanceof Error ? e.message : String(e)}`, 'error');
      }
    }
  } catch (err) {
    if (seq !== S.seq || (err instanceof VideoError && err.message === 'cancelled')) return;
    const msg = err instanceof Error ? err.message : String(err);
    videoStatus(msg, 'error');
    $('#s1').innerHTML = `<p class="error-text">Video run failed: ${esc(msg)}</p>`;
    $('#s1-sum').innerHTML = '';
    $('#judge').innerHTML = `<p class="muted">No clip.</p>`;
  } finally {
    if (seq === S.seq) { $('#busy').hidden = true; $<HTMLButtonElement>('#generate').disabled = false; $('#s1').classList.remove('stale'); }
  }
}

function renderVideoPanel(run: VideoRunResponse): void {
  const v = run.video;
  const hf = v.headFill;
  $('#s1-sum').innerHTML = `
    <span class="im"><b>${v.keys.length}</b>keys</span>
    <span class="im"><b>${v.trackMs !== undefined ? sec(v.trackMs) : '–'}</b>tracking</span>
    <span class="im"><b>${usd(hf?.costUsd ?? 0)}</b>cost</span>
    <span class="badge ${hf ? 'src-s1' : 'src-s0'}">${v.variant}<small>${hf ? 'Code + decision model' : 'Code'}</small></span>`;
  const span = Math.max(1, run.clip.durationMs);
  const t0 = v.keys[0]?.tMs ?? 0;
  const ticks = v.keys.map((k) => `<i class="${k.kind === 'hold' ? 'hold' : ''}" style="left:${(((k.tMs - t0) / span) * 100).toFixed(2)}%" title="${k.kind} key at ${sec(k.tMs)}"></i>`).join('');
  const lines = [
    ['Source', `${esc(v.name ?? 'video')} · ${v.sourceS !== undefined ? `${v.sourceS.toFixed(1)} s` : ''}${v.sourceS !== undefined && v.sourceS > 30.05 ? ' (first 30 s used)' : ''}`],
    ['Tracking', `MediaPipe Pose in your browser${v.delegate ? ` (${esc(v.delegate)})` : ''} · ${v.frames} frames ${v.fps === 25 ? 'at 25 fps' : `(the GIF's own, ~${v.fps} fps)`} · person in ${v.detected}${v.trackMs !== undefined ? ` · ${sec(v.trackMs)} (${Math.round(v.trackMs / Math.max(1, v.frames))} ms/frame)` : ''}`],
    ['3D', v.lift ? `our rig lifter (ML, trained on CMU + 100STYLE mocap) from the 2D landmarks · ${ms(v.lift.ms)}` : "MediaPipe's own 3D landmarks"],
    ['Keys', `${v.keys.length} keys at the video's holds and motion peaks (code)`],
    ['Layers', `${v.layers.join(', ')} (realism layers, code)`],
    ['Head fill', hf ? `decision model read the head at ${hf.read} key frames · ${usd(hf.costUsd)} · ${sec(hf.latencyMs)}${hf.model ? ` · ${esc(hf.model)}` : ''}` : videoHeadFill === 'on' ? 'pending…' : 'off (A+L: free; turn on for Bhd+L)'],
    ['Server', `${ms(v.computeMs)} (motion, keys, layers, checks) · received landmarks only`],
  ];
  $('#s1').innerHTML = `<div class="vg-panel">${lines.map(([k, t]) => `<div class="vg-line"><b>${k}</b>${t}</div>`).join('')}
    <div class="vg-keys" title="Key times along the clip (yellow = hold)">${ticks}</div>
    ${v.warnings.map((w) => `<div class="vg-warn">⚠ ${esc(w)}</div>`).join('')}</div>`;
}

requestAnimationFrame(frame);
void boot();
