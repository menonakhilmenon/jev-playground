// Feedback + revise loop on the humanoid page (docs/feedback.md). After a run, the user types feedback (or clicks a
// chip), optionally attaches it to beats (click a beat header or a timeline segment), and gets a new VERSION from
// POST /api/humanoid/revise. Versions form a tree per session (one session per fresh run): click one to view it,
// feedback on an older version branches from it, A/B flips two versions in the same viewport at the same moment,
// and "what changed" lists the script diff + highlights changed decision cells. Sessions persist in localStorage
// (a reload keeps the history) and in the server's memory (re-seeded from the client when the server lost them).
//
// The top half is pure (tested in tests/humanoid/revise-history.test.ts); the DOM lives in FeedbackPanel.
import type { FeedbackRoute, HReviseRequest, RevisionChanges, RevisionInfo } from '../../humanoid/direct/revise';
import type { HJudge, HRunResponse, ScriptModeKind } from './api';
import type { SCLevel, SelfCorrectReport } from '../../humanoid/direct/selfcorrect';
import { planAnchor, type MoveReferenceResult, type PlanAnchor } from '../../humanoid/anchor/types';
import { actorCriticHtml, criticReportOf, type ActorCriticSetting } from './critic';

// ---------------- pure: version history ----------------
export interface ClientVersion {
  id: string;
  n: number;
  parentId?: string;
  kind: 'run' | 'feedback' | 'reprompt';
  feedback?: string;
  targetBeats?: number[];
  route?: FeedbackRoute;
  changes?: RevisionChanges;
  explanation?: string;
  applied?: string[];
  /** The run payload (judge attached once it arrives). */
  run: HRunResponse;
  ts: number;
  accepted?: boolean;
}
export interface ClientSession { id: string; createdAt: number; versions: ClientVersion[]; currentId: string; compareId?: string }
export interface FeedbackStore { v: 1; currentSession?: string; sessions: ClientSession[] }

export const STORE_KEY = 'motion-arbiter.feedback.v1';
export const MAX_SESSIONS = 8;
export const MAX_VERSIONS = 30;

/** Chip labels (same as revise.ts FEEDBACK_CHIPS; the server matches the text exactly and skips the routing call). */
export const CHIP_LABELS = ['bigger', 'smaller', 'faster', 'slower', 'more energetic', 'calmer', 'add a reaction', 'other hand', 'return to rest'];

export const versionIdFor = (run: HRunResponse) => `v_${run.clip.id}`.slice(0, 80);
export const newSessionId = (now = Date.now(), rnd = Math.random()) => `s_${now.toString(36)}${Math.floor(rnd * 1e6).toString(36)}`;

export function newSession(run: HRunResponse, id = newSessionId()): ClientSession {
  const v: ClientVersion = { id: versionIdFor(run), n: 1, kind: 'run', run, ts: run.ts ?? Date.now() };
  return { id, createdAt: Date.now(), versions: [v], currentId: v.id };
}

export function getVersion(s: ClientSession, id: string | undefined): ClientVersion | undefined {
  return id ? s.versions.find((v) => v.id === id) : undefined;
}
export const currentVersion = (s: ClientSession) => getVersion(s, s.currentId) ?? s.versions[s.versions.length - 1];

/** Add a version (n = next number) and make it current. Returns a new session object. */
export function addVersion(s: ClientSession, v: Omit<ClientVersion, 'n'>): ClientSession {
  const n = s.versions.reduce((a, x) => Math.max(a, x.n), 0) + 1;
  const versions = [...s.versions.filter((x) => x.id !== v.id), { ...v, n }];
  return { ...s, versions, currentId: v.id, compareId: v.parentId };
}

/** View a version: it becomes current (the next feedback revises it, i.e. branches when it is not the latest). */
export function setCurrent(s: ClientSession, id: string): ClientSession {
  if (!getVersion(s, id)) return s;
  return { ...s, currentId: id, compareId: s.compareId === id ? getVersion(s, id)?.parentId : s.compareId };
}
export function setCompare(s: ClientSession, id: string | undefined): ClientSession {
  return { ...s, compareId: id && id !== s.currentId && getVersion(s, id) ? id : undefined };
}

/** Root-first chain of versions down to `id`. */
export function lineage(s: ClientSession, id: string): ClientVersion[] {
  const out: ClientVersion[] = [];
  const seen = new Set<string>();
  let v = getVersion(s, id);
  while (v && !seen.has(v.id)) { seen.add(v.id); out.unshift(v); v = getVersion(s, v.parentId); }
  return out;
}
/** Feedback already applied along a version's lineage (root first): sent as history, carried over on a prompt edit. */
export const feedbackHistory = (s: ClientSession, id: string) => lineage(s, id).map((v) => v.feedback).filter((f): f is string => !!f);

/** True when the version is not the newest one: feedback on it starts a new branch. */
export const isBranchPoint = (s: ClientSession, id: string) => s.versions.some((v) => v.parentId === id);

export function findByClip(store: FeedbackStore, clipId: string): { session: ClientSession; version: ClientVersion } | undefined {
  for (const session of store.sessions) {
    const version = session.versions.find((v) => v.run.clip.id === clipId);
    if (version) return { session, version };
  }
  return undefined;
}

export function upsertSession(store: FeedbackStore, s: ClientSession): FeedbackStore {
  return { ...store, currentSession: s.id, sessions: [...store.sessions.filter((x) => x.id !== s.id), s] };
}

/** Keep the newest sessions and, per session, v1 + the newest versions (and whatever is current / compared). */
export function pruneStore(store: FeedbackStore, maxSessions = MAX_SESSIONS, maxVersions = MAX_VERSIONS): FeedbackStore {
  const sessions = store.sessions.slice(-maxSessions).map((s) => {
    if (s.versions.length <= maxVersions) return s;
    const keep = new Set([s.versions[0].id, s.currentId, ...(s.compareId ? [s.compareId] : []), ...s.versions.slice(-(maxVersions - 3)).map((v) => v.id)]);
    return { ...s, versions: s.versions.filter((v) => keep.has(v.id)) };
  });
  return { ...store, sessions, currentSession: sessions.some((s) => s.id === store.currentSession) ? store.currentSession : sessions[sessions.length - 1]?.id };
}

export function parseStore(text: string | null | undefined): FeedbackStore {
  try {
    const j = JSON.parse(text ?? '') as FeedbackStore;
    if (j?.v !== 1 || !Array.isArray(j.sessions)) throw new Error('bad');
    const sessions = j.sessions.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.versions) && s.versions.length && s.versions.every((v) => v?.run?.clip && v.run.decision));
    return { v: 1, sessions, ...(sessions.some((s) => s.id === j.currentSession) ? { currentSession: j.currentSession } : {}) };
  } catch {
    return { v: 1, sessions: [] };
  }
}

/** Serialize, dropping the oldest sessions until it fits (localStorage quota ~5 MB). */
export function saveStore(storage: Pick<Storage, 'setItem'> | undefined, store: FeedbackStore, maxBytes = 4_000_000): FeedbackStore {
  let s = pruneStore(store);
  for (;;) {
    const text = JSON.stringify(s);
    if (text.length <= maxBytes || s.sessions.length <= 1) {
      try { storage?.setItem(STORE_KEY, text); return s; } catch { if (s.sessions.length <= 1) return s; }
    }
    s = { ...s, sessions: s.sessions.slice(1) };
  }
}

// ---------------- pure: labels ----------------
const sec = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const ASPECT_LABEL: Record<string, string> = { timing: 'timing', amplitude: 'size', body_part: 'body part / hand', emotion: 'emotion / energy', root_motion: 'path / steps', structure: 'beats', gaze: 'gaze', other: 'other' };
const PATH_LABEL: Record<string, string> = { fast: 'fast path (no LLM)', llm: 'script reviser (LLM)', reprompt: 'new prompt', selfcorrect: 'visual self-correct', anchor: 're-anchored on the move card' };

/** "routed: timing → fast path (no LLM) · 0.4 s" */
export function routeLabel(r: FeedbackRoute): string {
  return `routed: ${ASPECT_LABEL[r.aspect] ?? r.aspect} → ${PATH_LABEL[r.path] ?? r.path} · ${sec(r.latencyMs.total)}`;
}
export function routeDetail(r: FeedbackRoute): string {
  const knobs = Object.entries(r.knobs).map(([k, v]) => `${k}: ${String(v).replace(/_/g, ' ')}`).join(', ');
  return [
    `via ${r.via === 'chip' ? 'chip (no routing call)' : r.via === 'decisions' ? 'Decisions API routing questions' : r.via === 'keywords' ? 'keyword fallback' : 'prompt edit'}`,
    `aspect ${r.aspect}${r.aspectProbs ? ` (${r.aspectProbs.slice().sort((a, b) => b.probability - a.probability).slice(0, 3).map((o) => `${o.value} ${o.probability.toFixed(2)}`).join(', ')})` : ''}`,
    ...(r.knobsOnly !== undefined ? [`P(knobs only) ${r.knobsOnly.toFixed(2)}`] : []),
    ...(knobs ? [`knobs: ${knobs}`] : []),
    `beats: ${r.targetBeats.map((i) => i + 1).join(', ')} (${r.targetSource})`,
    ...(r.reasked?.length ? [`re-asked: ${r.reasked.join(', ')}`] : []),
    `route ${sec(r.latencyMs.route)} + ${r.path === 'fast' ? 're-ask' : 'revise + re-stage'} ${sec(r.latencyMs.restage)} = ${sec(r.latencyMs.total)} · $${r.costUsd.toFixed(4)}`,
    ...r.reasons,
  ].join('\n');
}

const FIELD_LABEL: Record<string, string> = { left_arm: 'left arm', right_arm: 'right arm', holdS: 'hold', move: 'move', rest: 'return to rest', amplitude: 'amplitude', root: 'root move' };
const fl = (f: string) => FIELD_LABEL[f] ?? f.replace(/_/g, ' ');
const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One line per changed beat (+ style / removed / kept summary), for the "what changed" list. */
export function changeLines(c: RevisionChanges): { kind: 'new' | 'edited' | 'removed' | 'style' | 'kept'; text: string; beat?: number }[] {
  const out: { kind: 'new' | 'edited' | 'removed' | 'style' | 'kept'; text: string; beat?: number }[] = [];
  for (const b of c.beats) {
    if (b.status === 'new') { out.push({ kind: 'new', beat: b.beat, text: `beat ${b.beat + 1}: new` }); continue; }
    if (b.status === 'kept') continue;
    const moved = b.from !== null && b.from !== b.beat ? ` (was ${b.from + 1})` : '';
    // decision cells first (what System 1 changed), then script fields not already covered
    const cellFields = new Set(b.cells.map((x) => x.field));
    const parts = [
      ...b.cells.map((x) => `${fl(x.field)} ${x.from || '–'} → ${x.to || '–'}`),
      ...b.script.filter((x) => !(cellFields.has(x.field) || (x.field === 'hold' && cellFields.has('holdS')))).map((x) => `${fl(x.field)}: “${short(x.from)}” → “${short(x.to)}”`),
    ];
    out.push({ kind: 'edited', beat: b.beat, text: `beat ${b.beat + 1}${moved}: ${parts.join(' · ')}` });
  }
  for (const k of c.removedBeats) out.push({ kind: 'removed', text: `old beat ${k + 1} removed` });
  for (const s of c.style) out.push({ kind: 'style', text: `${s.field}: ${s.from} → ${s.to}` });
  const kept = c.beats.filter((b) => b.status === 'kept');
  if (kept.length) out.push({ kind: 'kept', text: `beat${kept.length > 1 ? 's' : ''} ${kept.map((b) => b.beat + 1).join(', ')} unchanged${c.untouched.length ? ` · ${c.identicalUntouched}/${c.untouched.length} untouched beats have identical decisions` : ''}` });
  return out;
}

/** Table cells (beat:row as in main.ts data-tip) to highlight, with the old value; beats whose header to mark. */
const TABLE_ROWS = new Set(['head', 'spine', 'left_arm', 'right_arm', 'legs', 'root', 'tempo', 'easing', 'hold']);
export function highlightTargets(c: RevisionChanges): { cells: Map<string, string>; heads: Map<number, 'new' | 'edited'> } {
  const cells = new Map<string, string>();
  const heads = new Map<number, 'new' | 'edited'>();
  for (const b of c.beats) {
    if (b.status === 'kept') continue;
    heads.set(b.beat, b.status === 'new' ? 'new' : 'edited');
    for (const x of b.cells) if (TABLE_ROWS.has(x.field)) cells.set(`${b.beat}:${x.field}`, x.from);
  }
  return { cells, heads };
}

// ---------------- pure: self-correct report (docs/selfcorrect.md) ----------------
/** Self-correct after generation (the toggle): light settings (2 rounds, no reference images, no script rewrite) = eval20 p50 2.3 s. */
export const SELF_CORRECT_AUTO = { rounds: 2, allowReference: false, allowScript: false } as const;
/** Toggle default (docs/selfcorrect.md "Latency"): on. */
export const SELF_CORRECT_DEFAULT_ON = true;
export const SELF_CORRECT_KEY = 'motion-arbiter.selfcorrect.v1';
export function loadSelfCorrect(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  const v = storage?.getItem(SELF_CORRECT_KEY);
  return v === null || v === undefined ? SELF_CORRECT_DEFAULT_ON : v === '1';
}
export function saveSelfCorrect(storage: Pick<Storage, 'setItem'> | undefined, on: boolean): void {
  try { storage?.setItem(SELF_CORRECT_KEY, on ? '1' : '0'); } catch { /* quota */ }
}
/** The self-correct report attached to a version (run: after generation; revision: after the revise). */
export function reportOf(run: HRunResponse | undefined): SelfCorrectReport | undefined {
  const r = run as (HRunResponse & { revision?: RevisionInfo }) | undefined;
  return r?.selfCorrect ?? r?.revision?.selfCorrect;
}
export const LEVEL_LABEL: Record<SCLevel, string> = { repick: 're-pick', custom: 'custom pose', reference: 'reference image', cycle: 'pose-pair cycle', script: 'script', keep: 'keep', poses: 'real motion → poses' };
/** "0.53 -> 0.70 · 2 of 3 rounds kept · checks 12/28 -> 21/27 · 21 s · $0.050" */
export function selfCorrectHeadline(r: SelfCorrectReport): string {
  const kept = r.rounds.filter((x) => x.accepted === 'all' || x.accepted === 'partial').length;
  return `${r.initialScore.toFixed(2)} → ${r.finalScore.toFixed(2)} · ${kept} of ${r.rounds.length - 1} round${r.rounds.length === 2 ? '' : 's'} kept · checks ${r.checks.before.pass}/${r.checks.before.total} → ${r.checks.after.pass}/${r.checks.after.total} · ${sec(r.latencyMs)} · $${r.costUsd.toFixed(3)}${r.converged ? ' · all pass' : ''}`;
}
/** Score per round with the guard's verdict (mark: kept, partly kept, rejected, initial). */
export function scoreProgression(r: SelfCorrectReport): { n: number; score: number; mark: string }[] {
  return r.rounds.map((x) => ({ n: x.n, score: x.score, mark: x.accepted === 'initial' ? '•' : x.accepted === 'all' ? '✓' : x.accepted === 'partial' ? '½' : '✗' }));
}
/** Corrections by level, with how many the guard kept. */
export function levelCounts(r: SelfCorrectReport): { level: SCLevel; tried: number; kept: number }[] {
  return (Object.keys(r.levels) as SCLevel[]).filter((l) => r.levels[l] > 0).map((l) => ({ level: l, tried: r.levels[l], kept: r.acceptedLevels[l] ?? 0 }));
}

function selfCorrectHtml(r: SelfCorrectReport): string {
  const prog = scoreProgression(r).map((x) => `<span class="sc-step ${x.mark === '✗' ? 'rej' : x.mark === '•' ? 'init' : 'ok'}" title="round ${x.n}">r${x.n} <b>${x.score.toFixed(2)}</b> ${x.mark}</span>`).join('<span class="fb-arrow">→</span>');
  const levels = levelCounts(r).map((l) => `<span class="sc-lv ${l.level}">${esc(LEVEL_LABEL[l.level])} ${l.kept}/${l.tried}</span>`).join('');
  const rounds = r.rounds.map((rd) => {
    const beats = rd.beats.map((b) => {
      const checks = b.checks.map((c) => `<li class="${c.pass ? 'ok' : 'bad'}" title="${esc(`${c.kind}${c.detail ? `: ${c.detail}` : ''}`)}">${c.pass ? '✓' : '✗'} ${esc(short(c.label, 60))} <small>${c.p.toFixed(2)}</small></li>`).join('');
      const imgs = (b.frames ?? []).map((u, k) => `<img src="${esc(u)}" alt="beat ${b.beat + 1} ${k ? 'cycle phase B' : 'key pose'}" loading="lazy" />`).join('');
      return `<figure class="sc-beat${b.reused ? ' reused' : ''}">${imgs ? `<div class="sc-imgs">${imgs}</div>` : ''}<figcaption>beat ${b.beat + 1} · <b>${b.score.toFixed(2)}</b>${b.reused ? ' · unchanged' : ''}</figcaption><ul>${checks}</ul></figure>`;
    }).join('');
    const fixes = rd.corrections.map((c) => `<li class="${c.accepted ? 'ok' : c.level === 'keep' ? 'keep' : 'bad'}" title="${esc(c.reason)}"><span class="sc-lv ${c.level}">${esc(LEVEL_LABEL[c.level])}</span> beat ${c.beat + 1}${c.part ? ` ${esc(c.part.replace('_', ' '))}` : ''}${c.to ? `: ${esc(short(c.from ?? '', 28))} → ${esc(short(c.to, 60))}` : ''}${c.level !== 'keep' ? ` <small>${c.accepted ? '✓ kept' : '✗ rejected'}${c.scoreBefore !== undefined && c.scoreAfter !== undefined ? ` ${c.scoreBefore.toFixed(2)}→${c.scoreAfter.toFixed(2)}` : ''}</small>` : ''}${c.image ? ` <a href="${esc(c.image)}" target="_blank" rel="noopener">ref</a>` : ''}</li>`).join('');
    const global = rd.global.map((g) => `<span class="${g.pass ? 'ok' : 'bad'}">${g.pass ? '✓' : '✗'} ${esc(short(g.label, 50))} <small>${g.p.toFixed(2)}</small></span>`).join(' ');
    return `<details class="sc-round"><summary>${rd.n ? `Round ${rd.n}` : 'Verify (as generated)'} · score <b>${rd.score.toFixed(2)}</b> · ${rd.accepted === 'initial' ? 'input' : rd.accepted === 'none' ? 'rejected' : rd.accepted === 'partial' ? 'partly kept' : 'kept'} · ${sec(rd.latencyMs.total)}</summary>
      ${fixes ? `<ul class="sc-fixes">${fixes}</ul>` : ''}${global ? `<div class="sc-global">${global}</div>` : ''}<div class="sc-beats">${beats}</div></details>`;
  }).join('');
  return `<details class="sc" open><summary><span class="sc-title">Self-correct</span> ${esc(selfCorrectHeadline(r))}</summary>
    <div class="sc-prog">${prog}</div>${levels ? `<div class="sc-levels">${levels}</div>` : ''}<div class="sc-note">${esc(r.stopReason)}${r.feedback ? ` · checked against “${esc(short(r.feedback, 60))}”` : ''}</div>${rounds}</details>`;
}

// ---------------- move card (docs/anchor.md) ----------------
/** "Looks like the real move" for a version: the judge's reference-aware check, else self-correct's g_move check. */
export function moveCheckOf(run: HRunResponse | undefined): { score: number; pass: boolean; source: 'judge' | 'self-correct'; features: { text: string; p: number }[] } | undefined {
  const j = (run?.judge as { moveReference?: MoveReferenceResult } | undefined)?.moveReference;
  if (j) return { score: j.score, pass: j.pass, source: 'judge', features: j.features };
  const g = reportOf(run)?.final.global.find((c) => c.id === 'g_move');
  return g ? { score: g.p, pass: g.pass, source: 'self-correct', features: [] } : undefined;
}

export function moveCardHtml(a: PlanAnchor, run: HRunResponse | undefined): string {
  const c = a.card;
  const check = moveCheckOf(run);
  const checkHtml = check
    ? `<span class="mv-check ${check.pass ? 'ok' : 'bad'}" title="${esc(`${check.source === 'judge' ? 'judge: reference-aware check vs the move card (contact sheet + key frames)' : 'self-correct: contact-sheet check vs the move card'}${check.features.length ? `\n${check.features.map((f) => `${f.p >= 0.5 ? '✓' : '✗'} ${f.text} (${f.p.toFixed(2)})`).join('\n')}` : ''}`)}">${check.pass ? '✓' : '✗'} looks like the real move <b>${check.score.toFixed(2)}</b></span>`
    : '<span class="mv-check pending" title="The judge checks the render against the move card once the contact sheet is rendered">looks like the real move: checking…</span>';
  const beatsHtml = a.beats.map((b, i) => `<li>beat ${i + 1}: ${b.key ? `<b>${esc(c.keyPoses.find((k) => k.id === b.key)?.name ?? b.key)}</b>` : '<i>setup / settle</i>'}${b.cycle ? ` ⇄ ${esc(c.keyPoses.find((k) => k.id === b.cycle)?.name ?? b.cycle)}` : ''}</li>`).join('');
  const keys = c.keyPoses.map((k) => `<li title="${esc(`head: ${k.body.head}\ntorso: ${k.body.spine}\nleft arm: ${k.body.left_arm}\nright arm: ${k.body.right_arm}\nlegs: ${k.body.legs}`)}"><b>${esc(k.name)}</b> <small>(${esc(k.id)})</small>: ${esc(k.summary)}</li>`).join('');
  const v = a.validation;
  const val = v ? `<span class="mv-val ${v.pass ? 'ok' : 'bad'}" title="${esc(['Script checked against the card (Decisions API on the script text):', ...v.features.map((f) => `${f.p >= 0.5 ? '✓' : '✗'} ${f.text} (${f.p.toFixed(2)})`), ...v.mistakes.filter((m) => m.p >= 0.5).map((m) => `mistake: ${m.text} (${m.p.toFixed(2)})`), ...v.problems].join('\n'))}">script vs card ${v.before && v.repaired ? `${v.before.score.toFixed(2)} → ` : ''}${v.score.toFixed(2)}${v.repaired ? ' (repaired)' : ''}</span>` : '';
  const lat = `${sec(a.latencyMs.total)}${a.cardCached ? ' · card cached' : ' · card written'}`;
  return `<details class="mv"><summary><span class="mv-title">Move card</span> <b>${esc(c.name)}</b> <small>${esc(c.class.replace('_', ' '))} · ${c.source === 'seed' ? 'reviewed' : 'LLM-written'}${a.reanchored ? ` · re-anchored ×${a.reanchored}` : ''}</small> ${checkHtml} ${val}</summary>
    <div class="mv-body">
      <p class="mv-sum">${esc(c.summary)}</p>
      <div class="mv-cols">
        <div><h5>Key poses</h5><ol class="mv-keys">${keys}</ol><p class="mv-seq">sequence: ${esc(c.sequence.join(' → '))}</p></div>
        <div><h5>Rhythm</h5><p>${c.rhythm.bpm ? `<b>${c.rhythm.bpm} BPM</b> · ` : ''}${esc(c.rhythm.counts)}</p>${c.cycles.length ? `<ul>${c.cycles.map((y) => `<li>${esc(y.a)} ⇄ ${esc(y.b)}: ${y.count}× ${y.periodMs} ms${y.bounce ? `, bounce ${y.bounce}°` : ''}</li>`).join('')}</ul>` : ''}<p><small>footwork: ${esc(c.footwork)}</small></p>
          <h5>Defining features</h5><ul class="mv-def">${c.defining.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>
        <div><h5>Staged</h5><ul class="mv-beats">${beatsHtml}</ul>${a.staged?.length ? `<ul class="mv-staged">${a.staged.map((x) => `<li>beat ${x.beat + 1}: ${esc(x.note)}</li>`).join('')}</ul>` : ''}
          <h5>Avoid</h5><ul class="mv-mis">${c.mistakes.map((d) => `<li>${esc(d)}</li>`).join('')}</ul></div>
      </div>
      <div class="sc-note">detected via ${esc(a.detection.via)} (P ${a.detection.pNamed.toFixed(2)}) · anchoring ${lat}${c.reviewNote ? ` · review: ${esc(short(c.reviewNote, 140))}` : ''}</div>
    </div></details>`;
}

// ---------------- DOM ----------------
export interface FeedbackDeps {
  /** Display a run in the viewport / lanes; keepTime = stay at the current moment (A/B). */
  show(run: HRunResponse, keepTime?: boolean): void;
  isMock(): boolean;
  scriptMode(): ScriptModeKind;
  /** The "Self-correct" toggle: also run the visual self-correct loop after every revise. */
  selfCorrect?(): boolean;
  /** The actor-critic setting (./critic.ts): the ◎ Critic button uses its mode (off = fast). */
  actorCritic?(): ActorCriticSetting;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export class FeedbackPanel {
  private store: FeedbackStore = { v: 1, sessions: [] };
  private session?: ClientSession;
  private targets = new Set<number>();
  /** Layered timeline: the clicked track action (docs/timeline.md). */
  private targetAct: string | null = null;
  /** A/B: which version is in the viewport ('A' = current, 'B' = compare). */
  private showing: 'A' | 'B' = 'A';
  private busy = false;
  private error = '';
  private showSheets = false;
  private tlDown?: { beat: number; x: number; t: number };

  constructor(private readonly host: HTMLElement, private readonly deps: FeedbackDeps) {
    this.store = parseStore(globalThis.localStorage?.getItem(STORE_KEY));
    host.addEventListener('click', (e) => this.onClick(e));
    host.addEventListener('submit', (e) => { e.preventDefault(); void this.submit(); });
    host.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target as HTMLElement).id === 'fb-text' && !e.shiftKey) { e.preventDefault(); void this.submit(); }
      if (e.key === 'Enter' && (e.target as HTMLElement).id === 'fb-prompt') { e.preventDefault(); void this.reprompt(); }
    });
    // beat targeting: a click on a beat header (System 1 table) or a click (not a drag) on a timeline segment
    document.querySelector('#s1')?.addEventListener('click', (e) => {
      const h = (e.target as HTMLElement).closest<HTMLElement>('.bt-head');
      if (h && this.session && h.dataset.beat !== undefined) this.toggleTarget(Number(h.dataset.beat));
    });
    const tl = document.querySelector('#timeline');
    tl?.addEventListener('pointerdown', (e) => {
      const seg = (e.target as HTMLElement).closest<HTMLElement>('.tl-beat');
      this.tlDown = seg?.dataset.beat !== undefined ? { beat: Number(seg.dataset.beat), x: (e as PointerEvent).clientX, t: performance.now() } : undefined;
    }, true);
    window.addEventListener('pointerup', (e) => {
      const d = this.tlDown;
      this.tlDown = undefined;
      if (d && this.session && Math.abs(e.clientX - d.x) < 5 && performance.now() - d.t < 400) this.toggleTarget(d.beat);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'b' || e.key === 'B') && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && this.compare()) this.flipAB();
    });
  }

  // ---------- hooks from main.ts ----------
  /** A fresh run starts a new session (v1). */
  onRun(run: HRunResponse): void {
    this.session = newSession(run);
    this.targets.clear();
    this.targetAct = null;
    this.showing = 'A';
    this.error = '';
    this.persist();
    this.render();
  }

  /** Judge results arrive later (SSE): keep them with the version so a reload / revisit shows them. */
  onJudge(clipId: string, judge: HJudge): void {
    const hit = findByClip(this.store, clipId);
    if (!hit) return;
    hit.version.run = { ...hit.version.run, judge } as HRunResponse;
    if (this.session?.id === hit.session.id) this.session = hit.session;
    this.persist();
    if (this.session?.id === hit.session.id) this.render();
  }

  /** Reload: show the last session's current version. False when there is nothing to restore. */
  restore(): boolean {
    const s = this.store.sessions.find((x) => x.id === this.store.currentSession) ?? this.store.sessions[this.store.sessions.length - 1];
    if (!s) return false;
    this.session = s;
    this.showing = 'A';
    this.deps.show(currentVersion(s).run);
    this.render();
    return true;
  }

  /** After the System 1 table is rendered: highlight what the displayed version changed and the targeted beats. */
  decorate(): void {
    const s1 = document.querySelector('#s1');
    if (!s1 || !this.session) return;
    const shown = this.shownVersion();
    const c = this.showing === 'A' ? shown?.changes : undefined;
    if (c) {
      const { cells, heads } = highlightTargets(c);
      for (const [id, from] of cells) {
        const el = s1.querySelector<HTMLElement>(`.bt-cell[data-tip="${id}"]`);
        if (el) { el.classList.add('fb-changed'); el.dataset.was = `was ${from.replace(/_/g, ' ')}`; }
      }
      for (const [beat, kind] of heads) s1.querySelector(`.bt-head[data-beat="${beat}"]`)?.classList.add(kind === 'new' ? 'fb-new' : 'fb-edited');
    }
    for (const i of this.targets) {
      s1.querySelector(`.bt-head[data-beat="${i}"]`)?.classList.add('fb-target');
    }
    document.querySelectorAll('#timeline .tl-beat').forEach((n) => n.classList.toggle('fb-target', this.targets.has(Number((n as HTMLElement).dataset.beat))));
  }

  // ---------- state helpers ----------
  private persist(): void {
    if (this.session) this.store = upsertSession(this.store, this.session);
    this.store = saveStore(globalThis.localStorage, this.store);
    if (this.session) this.session = this.store.sessions.find((s) => s.id === this.session!.id) ?? this.session;
  }
  private current(): ClientVersion | undefined { return this.session ? currentVersion(this.session) : undefined; }
  private compare(): ClientVersion | undefined { return this.session ? getVersion(this.session, this.session.compareId) : undefined; }
  private shownVersion(): ClientVersion | undefined { return this.showing === 'B' ? this.compare() ?? this.current() : this.current(); }

  /** Lanes click: aim the next feedback at one track action (null clears). */
  setTargetAction(id: string | null): void {
    this.targetAct = id;
    this.render();
    const box = this.host.querySelector<HTMLInputElement>('#fb-text');
    if (id && box) { box.placeholder = `Feedback on action ${id} (e.g. "later", "bigger", "wave with the other hand")`; box.focus(); }
  }

  private toggleTarget(beat: number): void {
    if (this.targets.has(beat)) this.targets.delete(beat); else this.targets.add(beat);
    this.render();
    this.decorate();
  }

  private view(id: string): void {
    if (!this.session) return;
    this.session = setCurrent(this.session, id);
    this.targets.clear();
    this.showing = 'A';
    this.persist();
    this.deps.show(currentVersion(this.session).run);
    this.render();
  }

  private flipAB(): void {
    const b = this.compare();
    const a = this.current();
    if (!a || !b) return;
    this.showing = this.showing === 'A' ? 'B' : 'A';
    this.deps.show((this.showing === 'A' ? a : b).run, true);
    this.render();
  }

  // ---------- server calls ----------
  private async post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
    return (await res.json()) as T;
  }

  private setBusy(label: string | null): void {
    this.busy = !!label;
    const b = document.querySelector<HTMLElement>('#busy');
    const t = document.querySelector<HTMLElement>('#busy-text');
    if (b && t) { b.hidden = !label; if (label) t.textContent = label; }
    this.render();
  }

  private async revise(req: Omit<HReviseRequest, 'sessionId' | 'baseVersionId' | 'base' | 'history' | 'scriptMode'> & { selfCorrectOnly?: boolean; criticOnly?: boolean; allowReference?: boolean; rounds?: number }, label: string): Promise<void> {
    const s = this.session;
    const cur = this.current();
    if (!s || !cur || this.busy) return;
    if (this.deps.isMock()) { this.error = 'Feedback revisions need the live server (mock mode).'; this.render(); return; }
    this.error = '';
    if (this.showing === 'B') { this.showing = 'A'; this.deps.show(cur.run, true); }
    this.setBusy(label);
    try {
      const { revision: _r, ...base } = cur.run as HRunResponse & { revision?: unknown };
      const { selfCorrectOnly, criticOnly, ...rest } = req;
      const ac = this.deps.actorCritic?.() ?? 'off';
      const body: HReviseRequest & { rounds?: number; allowReference?: boolean; mode?: string; actorCritic?: { mode: string } } = { sessionId: s.id, baseVersionId: cur.id, base, history: feedbackHistory(s, cur.id), scriptMode: this.deps.scriptMode(), ...(this.deps.selfCorrect?.() && req.kind !== 'reprompt' && !selfCorrectOnly && !criticOnly ? { selfCorrect: { rounds: 3 } } : {}), ...(criticOnly ? { mode: ac === 'quality' ? 'quality' : 'fast' } : ac !== 'off' && req.kind !== 'reprompt' && !selfCorrectOnly ? { actorCritic: { mode: ac } } : {}), ...rest };
      const res = await this.post<HRunResponse & { revision: RevisionInfo }>(criticOnly ? '/api/humanoid/critic' : selfCorrectOnly ? '/api/humanoid/selfcorrect' : '/api/humanoid/revise', body);
      const rv = res.revision;
      this.session = addVersion(this.session!, {
        id: rv.versionId, parentId: cur.id, kind: rv.kind, feedback: rv.feedback, ...(rv.targetBeats ? { targetBeats: rv.targetBeats } : {}),
        route: rv.route, changes: rv.changes, ...(rv.explanation ? { explanation: rv.explanation } : {}), ...(rv.applied ? { applied: rv.applied } : {}),
        run: res, ts: res.ts,
      });
      this.targets.clear();
      this.showing = 'A';
      this.persist();
      this.deps.show(res);
      const input = this.host.querySelector<HTMLInputElement>('#fb-text');
      if (input) input.value = '';
    } catch (e) {
      this.error = `Revise failed: ${(e as Error).message}`;
    } finally {
      this.setBusy(null);
    }
  }

  private async submit(text?: string): Promise<void> {
    const feedback = (text ?? this.host.querySelector<HTMLInputElement>('#fb-text')?.value ?? '').trim();
    if (!feedback) return;
    const targetBeats = [...this.targets].sort((a, b) => a - b);
    const targetAction = this.targetAct ?? undefined;
    this.targetAct = null;
    await this.revise({ feedback, ...(targetBeats.length ? { targetBeats } : {}), ...(targetAction ? { targetAction } : {}) }, `Routing feedback “${feedback.slice(0, 60)}” (Decision model) → revising…`);
  }

  private async reprompt(): Promise<void> {
    const prompt = this.host.querySelector<HTMLInputElement>('#fb-prompt')?.value.trim();
    const cur = this.current();
    if (!prompt || !cur) return;
    const carry = this.host.querySelector<HTMLInputElement>('#fb-carry')?.checked ?? true;
    await this.revise({ kind: 'reprompt', prompt, feedback: '', carryFeedback: carry }, carry ? 'Revising the script for the edited prompt, keeping the earlier feedback…' : 'Re-running the edited prompt…');
  }

  /** Self-correct the current version: verify the render against the script (+ any typed feedback), correct, re-verify. */
  private async selfCorrectNow(): Promise<void> {
    const feedback = (this.host.querySelector<HTMLInputElement>('#fb-text')?.value ?? '').trim();
    await this.revise({ feedback, selfCorrectOnly: true, rounds: 3, allowReference: true }, `Self-correct: rendering frames, checking them against the script${feedback ? ' and your feedback' : ''}, correcting (up to 3 rounds)…`);
  }

  /** Actor-critic on the current version; text in the box = the user's critique (another critic). */
  private async criticNow(): Promise<void> {
    const feedback = (this.host.querySelector<HTMLInputElement>('#fb-text')?.value ?? '').trim();
    const mode = this.deps.actorCritic?.() === 'quality' ? 'quality' : 'fast';
    await this.revise({ feedback, criticOnly: true }, `Actor-critic (${mode}): critics review the render${feedback ? ' and your note' : ''}, the actor tries small edits, a held-out judge checks each kept one…`);
  }

  private async accept(): Promise<void> {
    const s = this.session, cur = this.current();
    if (!s || !cur || cur.accepted || !cur.parentId) return;
    try {
      const r = await this.post<{ updated: number }>('/api/humanoid/accept', { sessionId: s.id, versionId: cur.id });
      cur.accepted = true;
      this.error = r.updated ? '' : 'Kept (no pose picks changed, so the learner got no new evidence).';
      this.persist();
    } catch (e) {
      this.error = `Accept failed: ${(e as Error).message}`;
    }
    this.render();
  }

  private onClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-fb]');
    if (!el || !this.session) return;
    const act = el.dataset.fb!;
    if (act === 'version') {
      if (e.shiftKey || e.altKey) { this.session = setCompare(this.session, el.dataset.id); this.persist(); this.render(); }
      else this.view(el.dataset.id!);
    } else if (act === 'chip') {
      const input = this.host.querySelector<HTMLInputElement>('#fb-text')!;
      const label = el.dataset.chip!;
      if (!input.value.trim()) void this.submit(label);
      else { input.value = `${input.value.trim().replace(/[,.]$/, '')}, ${label}`; input.focus(); }
    } else if (act === 'untarget') { this.targets.delete(Number(el.dataset.beat)); this.render(); this.decorate(); }
    else if (act === 'untarget-act') { this.targetAct = null; this.render(); document.querySelectorAll('#lanes .ln-act.sel').forEach((n) => n.classList.remove('sel')); }
    else if (act === 'ab') this.flipAB();
    else if (act === 'compare-parent') { const cur = this.current(); this.session = setCompare(this.session, cur?.parentId); this.persist(); this.render(); }
    else if (act === 'compare-off') { if (this.showing === 'B') this.flipAB(); this.session = setCompare(this.session, undefined); this.persist(); this.render(); }
    else if (act === 'sheets') { this.showSheets = !this.showSheets; this.render(); }
    else if (act === 'accept') void this.accept();
    else if (act === 'selfcorrect') void this.selfCorrectNow();
    else if (act === 'critic') void this.criticNow();
    else if (act === 'reprompt') void this.reprompt();
    else if (act === 'revise') void this.submit();
  }

  // ---------- render ----------
  render(): void {
    const s = this.session;
    this.host.hidden = !s;
    if (!s) return;
    const cur = currentVersion(s);
    const cmp = this.compare();
    const shown = this.shownVersion()!;
    const beats = cur.run.decision.plan.beats;
    const versions = s.versions.map((v, i) => {
      const prev = s.versions[i - 1];
      const branch = v.parentId && prev && v.parentId !== prev.id ? `<small class="fb-branch" title="branched from v${getVersion(s, v.parentId)?.n}">↰v${getVersion(s, v.parentId)?.n}</small>` : '';
      const label = v.kind === 'run' ? 'original' : v.feedback ?? '';
      const tip = `v${v.n}${v.kind === 'run' ? ' · original run' : ` · “${v.feedback}”`}${v.route ? `\n${routeLabel(v.route)}` : ''}\nclick: view (feedback then revises this version) · shift-click: compare with the current version`;
      return `${i ? '<span class="fb-arrow">→</span>' : ''}<button type="button" class="fb-ver ${v.id === cur.id ? 'cur' : ''} ${cmp?.id === v.id ? 'cmp' : ''} ${shown.id === v.id ? 'shown' : ''}" data-fb="version" data-id="${esc(v.id)}" title="${esc(tip)}">${branch}<b>v${v.n}</b><span>${esc(short(label, 26))}</span>${v.accepted ? '<i>👍</i>' : ''}</button>`;
    }).join('');
    const branchHint = isBranchPoint(s, cur.id) ? `<span class="fb-hint">viewing v${cur.n}: new feedback branches from here</span>` : '';
    const ab = cmp
      ? `<button type="button" class="fb-btn ab ${this.showing === 'B' ? 'on' : ''}" data-fb="ab" title="Flip the viewport between the two versions at the same moment (key B)">A/B <b>${this.showing === 'A' ? `v${cur.n}` : `v${cmp.n}`}</b> ⇄ v${this.showing === 'A' ? cmp.n : cur.n}</button>
         <button type="button" class="fb-btn" data-fb="sheets" title="Contact sheets of both versions side by side (once judged)">${this.showSheets ? 'hide sheets' : 'sheets'}</button>
         <button type="button" class="fb-btn ghost" data-fb="compare-off" title="Stop comparing">✕</button>`
      : cur.parentId ? `<button type="button" class="fb-btn" data-fb="compare-parent" title="Compare with the version this one revised">compare with v${getVersion(s, cur.parentId)?.n}</button>` : '';
    const scBtn = `<button type="button" class="fb-btn sc-btn" data-fb="selfcorrect" ${this.busy ? 'disabled' : ''} title="Render this version, let the decision model check every beat against the script (and the text in the box, if any), correct what fails (re-pick, custom pose, reference image, pose-pair cycle, script) and re-check; keeps the best version">⟳ Self-correct</button>`;
    const acBtn = `<button type="button" class="fb-btn sc-btn" data-fb="critic" ${this.busy ? 'disabled' : ''} title="Actor-critic (docs/critic.md) on this version, in the Critic mode of the top bar (Off = Fast): critics (decision model, measurements against real dancers / mocap; Quality: + vision model and LLM director) propose small edits; one is kept only when the critics improve and a held-out judge is not worse. Text in the box is your critique.">◎ Critic</button>`;
    const accept = cur.parentId ? `<button type="button" class="fb-btn ${cur.accepted ? 'on' : ''}" data-fb="accept" ${cur.accepted ? 'disabled' : ''} title="Keep this version: the pose picks it changed get a positive learner update">${cur.accepted ? '👍 kept' : '👍 keep'}</button>` : '';

    const route = cur.route ? `<div class="fb-route" title="${esc(routeDetail(cur.route) + (cur.applied?.length ? `\n\napplied:\n${cur.applied.join('\n')}` : ''))}">
        <span class="fb-path ${cur.route.path}">${esc(routeLabel(cur.route))}</span>
        <small>${cur.route.via === 'chip' ? 'chip' : cur.route.via === 'decisions' ? 'Decision model routed' : esc(cur.route.via)} · beats ${cur.route.targetBeats.map((i) => i + 1).join(', ')}${cur.route.reasked?.length ? ` · re-asked ${cur.route.reasked.length}` : ''}</small>
        ${cur.explanation ? `<span class="fb-expl">“${esc(cur.explanation)}”</span>` : ''}</div>` : '';
    const lines = cur.changes ? changeLines(cur.changes) : [];
    const changes = lines.length ? `<details class="fb-changes" ${lines.length <= 6 ? 'open' : ''}><summary>What changed vs v${getVersion(s, cur.parentId)?.n ?? '?'} <small>(${lines.filter((l) => l.kind !== 'kept').length})</small></summary><ul>${lines.map((l) => `<li class="${l.kind}">${esc(l.text)}</li>`).join('')}</ul></details>` : '';
    const sheets = this.showSheets && cmp ? `<div class="fb-sheets">${[cur, cmp].map((v) => {
      const url = (v.run.judge as { sheetUrl?: string } | undefined)?.sheetUrl;
      return `<figure><figcaption>v${v.n}${v.feedback ? ` · ${esc(short(v.feedback, 30))}` : ''}</figcaption>${url ? `<img src="${esc(url)}" alt="contact sheet v${v.n}" />` : '<p class="muted">sheet appears once judged</p>'}</figure>`;
    }).join('')}</div>` : '';
    const targets = [...this.targets].sort((a, b) => a - b);
    const actHtml = this.targetAct ? `<button type="button" class="fb-tchip" data-fb="untarget-act" title="Remove">→ action ${esc(this.targetAct)} ✕</button>` : '';
    const targetHtml = actHtml + (targets.length
      ? targets.map((i) => `<button type="button" class="fb-tchip" data-fb="untarget" data-beat="${i}" title="Remove">→ beat ${i + 1} <small>${esc(short(beats[i]?.phrase ?? '', 22))}</small> ✕</button>`).join('')
      : actHtml ? '' : '<span class="fb-hint">all beats · click a beat header or timeline segment (or a lane action) to target one</span>');
    const history = feedbackHistory(s, cur.id);
    const focusOk = document.activeElement?.id;
    const prevText = this.host.querySelector<HTMLInputElement>('#fb-text')?.value ?? '';
    const prevInput = this.host.querySelector<HTMLInputElement>('#fb-prompt');
    // keep a half-typed edit only while it belongs to the same session; a new run starts from its own prompt
    const prevPrompt = prevInput && prevInput.dataset.session === String(cur.run.prompt) ? prevInput.value : undefined;
    this.host.innerHTML = `
      <div class="fb-head">
        <span class="fb-title">Feedback</span>
        <div class="fb-versions">${versions}</div>
        <div class="fb-actions">${ab}${scBtn}${acBtn}${accept}</div>
      </div>
      ${branchHint ? `<div class="fb-sub">${branchHint}</div>` : ''}
      ${route}${changes}${(() => { const a = planAnchor(cur.run.decision.plan); return a ? moveCardHtml(a, cur.run) : ''; })()}${(() => { const r = reportOf(cur.run); return r ? selfCorrectHtml(r) : ''; })()}${(() => { const r = criticReportOf(cur.run); return r ? actorCriticHtml(r) : ''; })()}${sheets}
      <form class="fb-form" autocomplete="off">
        <div class="fb-row">
          <input id="fb-text" type="text" maxlength="400" spellcheck="false" placeholder="What should change? e.g. “make the wave bigger and slower”, “less sad, more annoyed”, “end by walking away”" ${this.busy ? 'disabled' : ''} />
          <button type="submit" class="primary fb-go" ${this.busy ? 'disabled' : ''}>Revise ▶</button>
        </div>
        <div class="fb-chips">${CHIP_LABELS.map((c) => `<button type="button" class="h-chip fb-chip" data-fb="chip" data-chip="${esc(c)}" title="${esc(`“${c}”: click to revise now (or append to the text above)`)}" ${this.busy ? 'disabled' : ''}>${esc(c)}</button>`).join('')}<span class="fb-targets">${targetHtml}</span></div>
      </form>
      <details class="fb-reprompt" ${prevPrompt !== undefined && prevPrompt !== cur.run.prompt ? 'open' : ''}>
        <summary>✎ Edit the prompt and re-run (keeps this history)</summary>
        <div class="fb-row">
          <input id="fb-prompt" data-session="${esc(cur.run.prompt)}" type="text" maxlength="400" spellcheck="false" value="${esc(prevPrompt ?? cur.run.prompt)}" />
          <label class="check" title="Revise the current script for the new prompt and keep honouring the earlier feedback (${history.length}); off = a fresh run"><input type="checkbox" id="fb-carry" ${history.length ? 'checked' : ''} /> carry feedback (${history.length})</label>
          <button type="button" class="fb-btn" data-fb="reprompt" ${this.busy ? 'disabled' : ''}>Re-run ▶</button>
        </div>
      </details>
      ${this.error ? `<div class="fb-error">${esc(this.error)}</div>` : ''}
      ${this.deps.isMock() ? '<div class="fb-hint">mock mode: revisions need the live server</div>' : ''}`;
    const input = this.host.querySelector<HTMLInputElement>('#fb-text');
    if (input) { input.value = prevText; if (focusOk === 'fb-text') input.focus(); }
  }
}
