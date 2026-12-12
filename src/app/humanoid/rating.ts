// Human ratings on the humanoid page (docs/ratings.md). One compact row under the viewport for whatever run or
// feedback version is shown: 👍/👎 (keys + / −), optional 1-5 on three axes, quick tags, a note, and optionally the
// beats it is about (the beats selected for feedback: click a beat header or a timeline segment). Every change is
// saved to POST /api/humanoid/rate under one ratingId per clip (the server keeps the latest revision); drafts also
// live in localStorage so revisiting a version shows its rating. "your ratings: N" opens a small summary panel.
import { RATING_AXES, RATING_AXIS_LABEL, RATING_TAGS, RATING_TAG_LABEL, type HumanRating, type RateRequest, type RatingAxis, type RatingSettings, type RatingTag } from '../../humanoid/calibrate/types';
import type { HJudge, HRunResponse } from './api';
import { findByClip, parseStore, STORE_KEY } from './feedback';

export const RATINGS_KEY = 'motion-arbiter.ratings.v1';
const MAX_DRAFTS = 400;

interface Draft { ratingId: string; rating: HumanRating; ts: number; saved?: number; beatsLocked?: boolean }
type Drafts = Record<string, Draft>;

export interface RatingDeps {
  settings(): RatingSettings;
  isMock(): boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const AXIS_SHORT: Record<RatingAxis, string> = { matches: 'asked', natural: 'natural', character: 'character' };
const newId = () => `r_${Date.now().toString(36)}${Math.floor(Math.random() * 1e8).toString(36)}`;

/** Pure: has the person said anything? */
export const isEmptyRating = (r: HumanRating) => !r.thumb && !r.axes && !r.tags?.length && !r.note;

/** Pure: apply a UI action to a rating (toggle semantics for thumbs, axes and tags). */
export function applyRatingAction(r: HumanRating, a: { thumb?: 'up' | 'down'; axis?: RatingAxis; value?: number; tag?: RatingTag; note?: string; beats?: number[] | null; setThumb?: boolean }): HumanRating {
  const out: HumanRating = { ...r, ...(r.axes ? { axes: { ...r.axes } } : {}), ...(r.tags ? { tags: [...r.tags] } : {}) };
  if (a.thumb) {
    if (out.thumb === a.thumb && !a.setThumb) delete out.thumb; else out.thumb = a.thumb;
  }
  if (a.axis && a.value) {
    const axes = { ...(out.axes ?? {}) };
    if (axes[a.axis] === a.value) delete axes[a.axis]; else axes[a.axis] = a.value;
    if (Object.keys(axes).length) out.axes = axes; else delete out.axes;
  }
  if (a.tag) {
    const tags = new Set(out.tags ?? []);
    if (tags.has(a.tag)) tags.delete(a.tag); else tags.add(a.tag);
    if (tags.size) out.tags = RATING_TAGS.filter((t) => tags.has(t)); else delete out.tags;
  }
  if (a.note !== undefined) { const n = a.note.trim(); if (n) out.note = n.slice(0, 600); else delete out.note; }
  if (a.beats !== undefined) { if (a.beats && a.beats.length) out.beats = [...a.beats].sort((x, y) => x - y); else delete out.beats; }
  return out;
}

/** Beats currently selected for feedback (shared targeting: header / timeline clicks in ./feedback.ts). */
function selectedBeats(): number[] {
  const s = new Set<number>();
  document.querySelectorAll<HTMLElement>('#s1 .bt-head.fb-target[data-beat], #timeline .tl-beat.fb-target[data-beat]').forEach((n) => {
    const b = Number(n.dataset.beat);
    if (Number.isInteger(b)) s.add(b);
  });
  return [...s].sort((a, b) => a - b);
}

export class RatingPanel {
  private run?: HRunResponse;
  private judge?: HJudge;
  private drafts: Drafts = {};
  private count?: number;
  private status: { text: string; kind: 'ok' | 'busy' | 'err' | '' } = { text: '', kind: '' };
  private open = false;
  private summaryOpen = false;
  private summaryHtml = '';
  private timer?: ReturnType<typeof setTimeout>;
  private inflight = Promise.resolve();

  constructor(private readonly host: HTMLElement, private readonly deps: RatingDeps) {
    try { this.drafts = JSON.parse(globalThis.localStorage?.getItem(RATINGS_KEY) ?? '{}') as Drafts; } catch { this.drafts = {}; }
    host.addEventListener('click', (e) => this.onClick(e));
    host.addEventListener('input', (e) => {
      const t = e.target as HTMLElement;
      if (t.id === 'rt-note') this.update({ note: (t as HTMLInputElement).value }, 900, false);
    });
    host.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).id === 'rt-note' && e.key === 'Enter') { e.preventDefault(); this.flush(); (e.target as HTMLElement).blur(); }
      if ((e.target as HTMLElement).id === 'rt-note' && e.key === 'Escape') (e.target as HTMLElement).blur();
    });
    document.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement | null;
      if (!this.run || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable)) return;
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') { e.preventDefault(); this.update({ thumb: 'up', setThumb: true }, 0); }
      else if (e.key === '-' || e.key === '−' || e.key === '_' || e.code === 'NumpadSubtract') { e.preventDefault(); this.update({ thumb: 'down', setThumb: true }, 0); }
    });
    // beat targeting changes (feedback panel toggles .fb-target): refresh the "about beat N" chip
    const refresh = () => setTimeout(() => this.render(), 0);
    document.querySelector('#s1')?.addEventListener('click', refresh);
    document.querySelector('#timeline')?.addEventListener('pointerup', refresh);
    document.querySelector('#feedback')?.addEventListener('click', refresh);
    void this.loadCount();
  }

  /** A run or feedback version is now in the viewport. */
  show(run: HRunResponse, judge?: HJudge): void {
    if (this.run && this.run.clip.id !== run.clip.id) this.flush();
    this.run = run;
    this.judge = judge ?? (run.judge as HJudge | undefined);
    this.status = this.draft()?.saved ? { text: 'saved', kind: 'ok' } : { text: '', kind: '' };
    this.render();
  }

  onJudge(clipId: string, judge: HJudge): void {
    if (this.run?.clip.id === clipId) this.judge = judge;
  }

  // ---------- state ----------
  private draft(): Draft | undefined { return this.run ? this.drafts[this.run.clip.id] : undefined; }

  private persistDrafts(): void {
    const keys = Object.keys(this.drafts);
    if (keys.length > MAX_DRAFTS) for (const k of keys.sort((a, b) => this.drafts[a].ts - this.drafts[b].ts).slice(0, keys.length - MAX_DRAFTS)) delete this.drafts[k];
    try { globalThis.localStorage?.setItem(RATINGS_KEY, JSON.stringify(this.drafts)); } catch { /* quota: drafts are a convenience */ }
  }

  private update(a: Parameters<typeof applyRatingAction>[1], delayMs = 400, rerender = true): void {
    if (!this.run) return;
    const id = this.run.clip.id;
    const d: Draft = this.drafts[id] ?? { ratingId: newId(), rating: {}, ts: Date.now() };
    let rating = applyRatingAction(d.rating, a);
    if (!d.beatsLocked && a.beats === undefined) {
      const sel = selectedBeats();
      rating = applyRatingAction(rating, { beats: sel.length ? sel : null });
    }
    this.drafts[id] = { ...d, rating, ts: Date.now() };
    if (a.thumb === 'down' && rating.thumb === 'down') this.open = true; // a 👎 invites a tag
    this.persistDrafts();
    this.schedule(delayMs);
    if (rerender) this.render(); else this.renderStatus();
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    this.status = { text: 'saving…', kind: 'busy' };
    this.timer = setTimeout(() => this.flush(), ms);
  }

  /** Save the current clip's draft now (if it changed). */
  flush(): void {
    clearTimeout(this.timer);
    const run = this.run;
    const d = run ? this.drafts[run.clip.id] : undefined;
    if (!run || !d || (d.saved && d.saved >= d.ts)) return;
    if (isEmptyRating(d.rating)) { this.status = { text: '', kind: '' }; this.renderStatus(); return; }
    const judge = this.judge ?? (run.judge as HJudge | undefined);
    const body = this.body(run, d, judge);
    const ts = d.ts;
    this.inflight = this.inflight.then(async () => {
      if (this.deps.isMock()) { d.saved = ts; this.persistDrafts(); this.setStatus('saved locally (mock mode: no server)', 'ok'); return; }
      try {
        const res = await fetch('/api/humanoid/rate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        if (!res.ok) throw new Error(`${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
        const j = (await res.json()) as { n: number; rev: number };
        d.saved = ts;
        this.count = j.n;
        this.persistDrafts();
        if (this.run?.clip.id === run.clip.id) this.setStatus(j.rev > 1 ? 'updated' : 'saved', 'ok');
        this.renderBadge();
      } catch (e) {
        this.setStatus(`not saved: ${(e as Error).message}`, 'err');
      }
    });
  }

  private body(run: HRunResponse, d: Draft, judge?: HJudge): RateRequest {
    const hit = findByClip(parseStore(globalThis.localStorage?.getItem(STORE_KEY)), run.clip.id);
    const v = hit?.version;
    const { revision: _r, ...rest } = run as HRunResponse & { revision?: unknown };
    return {
      ratingId: d.ratingId,
      clipId: run.clip.id,
      prompt: run.prompt,
      rating: d.rating,
      ...(hit && v ? { version: { sessionId: hit.session.id, versionId: v.id, ...(v.parentId ? { parentVersionId: v.parentId } : {}), n: v.n, kind: v.kind, ...(v.feedback ? { feedback: v.feedback } : {}), ...(v.accepted ? { accepted: true } : {}) } } : {}),
      settings: { ...this.deps.settings(), ...(rest.selfCorrect ? { selfCorrect: true } : {}) },
      decision: rest.decision,
      clip: rest.clip,
      ...(judge ? { judge } : {}),
    };
  }

  private setStatus(text: string, kind: 'ok' | 'busy' | 'err' | ''): void { this.status = { text, kind }; this.renderStatus(); }

  private async loadCount(): Promise<void> {
    try {
      const res = await fetch('/api/humanoid/ratings/summary');
      if (!res.ok) return;
      const j = (await res.json()) as { n: number };
      this.count = j.n;
      this.renderBadge();
    } catch { /* mock / offline */ }
  }

  // ---------- events ----------
  private onClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-rt]');
    if (!el) return;
    const act = el.dataset.rt!;
    if (act === 'up' || act === 'down') this.update({ thumb: act }, 0);
    else if (act === 'axis') this.update({ axis: el.dataset.axis as RatingAxis, value: Number(el.dataset.v) }, 350);
    else if (act === 'tag') this.update({ tag: el.dataset.tag as RatingTag }, 500);
    else if (act === 'more') { this.open = !this.open; this.render(); }
    else if (act === 'unbeat') {
      const d = this.draft();
      if (d) { d.beatsLocked = true; }
      this.update({ beats: null }, 300);
    } else if (act === 'summary') { e.preventDefault(); this.summaryOpen = !this.summaryOpen; if (this.summaryOpen) void this.loadSummary(); else this.render(); }
    else if (act === 'import') void this.importFeedback();
  }

  private async loadSummary(): Promise<void> {
    this.summaryHtml = '<p class="muted">loading…</p>';
    this.render();
    try {
      const res = await fetch('/api/humanoid/ratings/summary');
      if (!res.ok) throw new Error(String(res.status));
      const s = (await res.json()) as {
        n: number; thumbs: { up: number; down: number }; sessions: number; prompts: number; beatAttached: number; tags: Record<string, number>;
        agreement: { warnings: string[]; bestForThumb: { name: string; auc: number | null }[]; worstForThumb: { name: string; auc: number | null }[] };
        humanReward: { minRatings: number; flag: boolean; active: boolean; model?: { status: string; note: string } };
        feedbackImport: { versions: number; sessions: number };
      };
      this.count = s.n;
      const tags = Object.entries(s.tags).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${esc(RATING_TAG_LABEL[t as RatingTag] ?? t)} ${n}`).join(' · ');
      const aucs = (xs: { name: string; auc: number | null }[]) => xs.map((x) => `${esc(x.name)} <b>${x.auc === null ? '–' : x.auc.toFixed(2)}</b>`).join(', ') || '–';
      const fb = parseStore(globalThis.localStorage?.getItem(STORE_KEY));
      const nv = fb.sessions.reduce((a, x) => a + x.versions.length, 0);
      this.summaryHtml = `
        <div class="rt-sum-grid">
          <div><b>${s.n}</b> ratings · 👍 ${s.thumbs.up} / 👎 ${s.thumbs.down} · ${s.prompts} prompts · ${s.sessions} sessions · ${s.beatAttached} beat-attached</div>
          ${tags ? `<div>tags: ${tags}</div>` : ''}
          <div>judges that agree with your 👍/👎 most (AUC): ${aucs(s.agreement.bestForThumb)}</div>
          <div>least: ${aucs(s.agreement.worstForThumb)}</div>
          ${s.agreement.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}
          <div>human-aligned reward: ${s.humanReward.active ? '<b class="good">on</b>' : `off (needs ≥ ${s.humanReward.minRatings} ratings${s.humanReward.flag ? '' : ' and HUMAN_REWARD=1'})`}${s.humanReward.model ? ` · model ${esc(s.humanReward.model.status)}` : ''}</div>
          <div class="rt-sum-actions">
            <button type="button" class="fb-btn" data-rt="import" title="Send this browser's feedback history (prompts, feedback texts, kept versions, judges) to the server as bootstrap evidence for the calibration">import feedback history (${nv} version${nv === 1 ? '' : 's'} here${s.feedbackImport.versions ? `, ${s.feedbackImport.versions} imported` : ''})</button>
            <a href="/api/humanoid/ratings/summary" target="_blank" rel="noopener">full JSON ↗</a>
          </div>
        </div>`;
    } catch (e) {
      this.summaryHtml = `<p class="error-text">summary unavailable (${esc((e as Error).message)})${this.deps.isMock() ? ' · mock mode' : ''}</p>`;
    }
    this.render();
  }

  private async importFeedback(): Promise<void> {
    const fb = parseStore(globalThis.localStorage?.getItem(STORE_KEY));
    const versions = fb.sessions.flatMap((s) => s.versions.map((v) => ({
      sessionId: s.id, id: v.id, n: v.n, ...(v.parentId ? { parentId: v.parentId } : {}), kind: v.kind, ...(v.feedback ? { feedback: v.feedback } : {}),
      ...(v.accepted ? { accepted: true } : {}), prompt: v.run.prompt, clipId: v.run.clip.id, ...(v.run.judge ? { judge: v.run.judge } : {}), decision: v.run.decision,
    })));
    try {
      const res = await fetch('/api/humanoid/ratings/import-feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versions }) });
      if (!res.ok) throw new Error(`${res.status}`);
      const j = (await res.json()) as { imported: number; skipped: number };
      this.setStatus(`imported ${j.imported} feedback versions (${j.skipped} already there)`, 'ok');
    } catch (e) {
      this.setStatus(`import failed: ${(e as Error).message}`, 'err');
    }
    void this.loadSummary();
  }

  // ---------- render ----------
  private renderStatus(): void {
    const el = this.host.querySelector<HTMLElement>('.rt-status');
    if (el) { el.textContent = this.status.text; el.className = `rt-status ${this.status.kind}`; el.title = this.status.text; }
  }
  private renderBadge(): void {
    const el = this.host.querySelector<HTMLElement>('.rt-badge b');
    if (el) el.textContent = this.count === undefined ? '–' : String(this.count);
  }

  render(): void {
    const run = this.run;
    this.host.hidden = !run;
    if (!run) return;
    const d = this.draft();
    const r = d?.rating ?? {};
    const hit = findByClip(parseStore(globalThis.localStorage?.getItem(STORE_KEY)), run.clip.id);
    const vLabel = hit ? `v${hit.version.n}` : 'this run';
    const sel = d?.beatsLocked ? [] : selectedBeats();
    const beats = r.beats ?? (d?.beatsLocked ? [] : sel);
    const phrases = run.decision.plan.beats;
    const axes = RATING_AXES.map((a) => `<span class="rt-axis" title="${esc(RATING_AXIS_LABEL[a])} (1-5, optional; click again to clear)"><small>${AXIS_SHORT[a]}</small>${[1, 2, 3, 4, 5].map((v) => `<button type="button" class="rt-dot ${r.axes?.[a] !== undefined && v <= r.axes[a]! ? 'on' : ''} ${r.axes?.[a] === v ? 'cur' : ''}" data-rt="axis" data-axis="${a}" data-v="${v}" aria-label="${esc(RATING_AXIS_LABEL[a])} ${v}">${v}</button>`).join('')}</span>`).join('');
    const nDetail = (r.tags?.length ?? 0) + (r.note ? 1 : 0);
    const beatChip = beats.length
      ? `<button type="button" class="rt-beat" data-rt="unbeat" title="This rating is about these beats (from the beat selection). Click to rate the whole clip instead.">about beat${beats.length > 1 ? 's' : ''} ${beats.map((b) => `${b + 1}${phrases[b] ? ` <small>${esc(phrases[b].phrase.slice(0, 18))}</small>` : ''}`).join(', ')} ✕</button>`
      : '<span class="rt-hint">whole clip · select a beat (click its header or timeline segment) to rate just that beat</span>';
    const prevNote = this.host.querySelector<HTMLInputElement>('#rt-note');
    const focused = document.activeElement === prevNote;
    this.host.innerHTML = `
      <div class="rt-row">
        <span class="rt-title" title="Rate what is in the viewport. Keys: + good, − bad. Saved automatically; change it any time.">Rate <b>${vLabel}</b></span>
        <button type="button" class="rt-thumb up ${r.thumb === 'up' ? 'on' : ''}" data-rt="up" title="Good (key +)" aria-pressed="${r.thumb === 'up'}">👍</button>
        <button type="button" class="rt-thumb down ${r.thumb === 'down' ? 'on' : ''}" data-rt="down" title="Bad (key −)" aria-pressed="${r.thumb === 'down'}">👎</button>
        <span class="rt-axes">${axes}</span>
        <button type="button" class="rt-more ${this.open ? 'on' : ''}" data-rt="more" title="Tags, note, beat">${nDetail ? `tags · note <b>${nDetail}</b>` : 'tags · note'} ${this.open ? '▴' : '▾'}</button>
        <span class="rt-status ${this.status.kind}" title="${esc(this.status.text)}">${esc(this.status.text)}</span>
        <a class="rt-badge" href="/api/humanoid/ratings/summary" data-rt="summary" title="Your ratings so far and how well each automated judge agrees with them">your ratings: <b>${this.count === undefined ? '–' : this.count}</b></a>
      </div>
      ${this.open ? `<div class="rt-details">
        <div class="rt-tags">${RATING_TAGS.map((t) => `<button type="button" class="rt-tag ${r.tags?.includes(t) ? 'on' : ''}" data-rt="tag" data-tag="${t}">${esc(RATING_TAG_LABEL[t])}</button>`).join('')}</div>
        <div class="rt-row2"><input id="rt-note" type="text" maxlength="600" spellcheck="false" placeholder="note (optional): what looks off, or what you liked" />${beatChip}</div>
      </div>` : beats.length ? `<div class="rt-details slim">${beatChip}</div>` : ''}
      ${this.summaryOpen ? `<div class="rt-summary">${this.summaryHtml}</div>` : ''}`;
    const note = this.host.querySelector<HTMLInputElement>('#rt-note');
    if (note) {
      note.value = r.note ?? '';
      note.addEventListener('blur', () => this.flush());
      if (focused) note.focus();
    }
  }
}
