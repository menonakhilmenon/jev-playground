// Actor-critic panel (docs/critic.md): the mode toggle (persisted) and the rounds report of a version: what each
// critic said (time, body part, issue), the edits the actor tried, which were accepted / rejected and why, with
// before / after frames. Pure helpers (tested) + one HTML renderer used by feedback.ts.
import type { ActorCriticReport, CriticMode, CriticRound, TriedEdit } from '../../humanoid/critic/types';
import type { HRunResponse } from './api';

export type ActorCriticSetting = 'off' | CriticMode;
export const ACTOR_CRITIC_KEY = 'motion-arbiter.actorcritic.v1';
export function loadActorCritic(storage: Pick<Storage, 'getItem'> | undefined): ActorCriticSetting {
  const v = storage?.getItem(ACTOR_CRITIC_KEY);
  return v === 'fast' || v === 'quality' ? v : 'off';
}
export function saveActorCritic(storage: Pick<Storage, 'setItem'> | undefined, v: ActorCriticSetting): void {
  try { storage?.setItem(ACTOR_CRITIC_KEY, v); } catch { /* quota */ }
}

/** The actor-critic report attached to a version (generation or a revision). */
export function criticReportOf(run: HRunResponse | undefined): ActorCriticReport | undefined {
  return (run as (HRunResponse & { actorCritic?: ActorCriticReport }) | undefined)?.actorCritic;
}

const sec = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** "fast · 0.53 → 0.58 · 2 edits kept of 11 tried · 38 s · $0.008" */
export function criticHeadline(r: ActorCriticReport): string {
  const tried = r.rounds.reduce((a, x) => a + x.tried.length, 0);
  return `${r.mode} · ${r.initial.ensemble.toFixed(2)} → ${r.final.ensemble.toFixed(2)} · ${r.accepted.length} edit${r.accepted.length === 1 ? '' : 's'} kept of ${tried} tried · ${sec(r.latencyMs)} · $${r.costUsd.toFixed(3)}`;
}

/** One line per tried edit: label, scores, verdict. */
export function triedLine(t: TriedEdit): { text: string; verdict: 'kept' | 'rejected' | 'invalid'; detail: string } {
  if (t.invalid) return { text: t.proposal.label, verdict: 'invalid', detail: t.invalid };
  return { text: t.proposal.label, verdict: t.accepted ? 'kept' : 'rejected', detail: `${t.scores ? `ensemble ${t.scores.ensemble.toFixed(3)} (decision ${t.scores.decision?.toFixed(2) ?? '-'}, motion ${t.scores.motion?.toFixed(2) ?? '-'}) · ` : ''}${t.reason}` };
}

export const CRITIC_LABEL: Record<string, string> = { vision: 'vision', decision: 'decision', motion: 'reference', user: 'you' };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function roundHtml(rd: CriticRound & { diagnosis?: string }): string {
  const notes = rd.critiques.slice(0, 10).map((c) => `<li title="${esc(`${c.direction}\nseverity ${c.severity.toFixed(2)} · confidence ${c.confidence.toFixed(2)}`)}"><span class="ac-who ${c.critic}">${esc(CRITIC_LABEL[c.critic] ?? c.critic)}</span> <small>${(c.t0 / 1000).toFixed(1)}–${(c.t1 / 1000).toFixed(1)} s · ${esc(c.part.replace('_', ' '))}</small> ${esc(short(c.issue, 110))}</li>`).join('');
  const tried = rd.tried.map((t) => {
    const l = triedLine(t);
    const imgs = t.frames?.before && t.frames.after ? `<span class="ac-ba"><img src="${esc(t.frames.before)}" alt="before" loading="lazy" /><img src="${esc(t.frames.after)}" alt="after" loading="lazy" /></span>` : '';
    return `<li class="${l.verdict}" title="${esc(l.detail)}"><span class="ac-v">${l.verdict === 'kept' ? '✓ kept' : l.verdict === 'invalid' ? '– skipped' : '✗'}</span> ${esc(short(l.text, 120))} <small>${esc(short(l.detail, 120))}</small>${imgs}</li>`;
  }).join('');
  return `<details class="ac-round" ${rd.accepted ? 'open' : ''}><summary>Round ${rd.n} · ${rd.scoresBefore.ensemble.toFixed(2)} → ${rd.scoresAfter.ensemble.toFixed(2)} · ${rd.accepted ? 'edit kept' : 'nothing kept'} · ${sec(rd.latencyMs)}</summary>
    ${rd.diagnosis ? `<p class="ac-diag">${esc(short(rd.diagnosis, 600))}</p>` : ''}<h5>Critics</h5><ul class="ac-notes">${notes}</ul><h5>Edits tried</h5><ul class="ac-tried">${tried}</ul></details>`;
}

export function actorCriticHtml(r: ActorCriticReport): string {
  const learned = r.learned ? ` · ${r.learned.refinement ? `refined ${esc(r.learned.cardId ?? '')}` : 'priors updated'}` : '';
  const applied = r.applied?.length ? `<div class="sc-note">started from learned refinements: ${esc(r.applied.join(', '))}</div>` : '';
  return `<details class="ac" open><summary><span class="ac-title">Actor-critic</span> ${esc(criticHeadline(r))}</summary>
    <div class="sc-note">${esc(r.stopReason)}${learned} · accept rule: critics' ensemble up by more than 0.01, no critic down by more than 0.04, held-out judge not worse</div>${applied}
    ${r.rounds.map((x) => roundHtml(x)).join('')}</details>`;
}
