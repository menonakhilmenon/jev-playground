import type { Decision, DecisionSource, ElementSpec, EventKind, JudgeResult, OptionProb, Scene } from '../types';
import { connectBackend, type Backend, type CompareRow, type MetricsSnapshot, type RunMode, type RunResponse } from './api';
import { LineChart } from './charts';
import { ROLE_EVENT, Stage } from './stage';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const usd = (v: number) => `$${v < 1 ? v.toFixed(4) : v.toFixed(2)}`;
const ms = (v: number) => (v < 10 ? `${v.toFixed(1)} ms` : v < 10000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`);

const SOURCE: Record<DecisionSource, { label: string; cls: string; sys: string }> = {
  decisions_api: { label: 'Decisions API', cls: 'src-s1', sys: 'System 1' },
  llm_escalation: { label: 'LLM', cls: 'src-s2', sys: 'System 2' },
  rules: { label: 'Rules', cls: 'src-s0', sys: 'System 0' },
  bandit_override: { label: 'Bandit override', cls: 'src-learn', sys: 'Learner' },
};

interface AppState {
  backend: Backend;
  scenes: Scene[];
  scene: Scene;
  mode: RunMode;
  system2: boolean;
  reduced: boolean;
  latest?: RunResponse;
  pendingSince?: number;
  judges: Map<string, JudgeResult>;
  metrics?: MetricsSnapshot;
  localCost: number;
  runSeq: number;
  errorInputs: Set<string>;
}

let S: AppState;
const stage = new Stage($('#stage'));
const charts = {
  reward: new LineChart($('#charts'), { title: 'Rolling reward', color: 'var(--c-reward)' }),
  agreement: new LineChart($('#charts'), { title: 'Decisions ↔ judge agreement', color: 'var(--c-agree)', format: pct }),
  tau: new LineChart($('#charts'), { title: 'Escalation threshold τ', color: 'var(--c-tau)' }),
};

// ---------------- run flow ----------------
async function fire(kind: EventKind, targetIds?: string[]): Promise<void> {
  const seq = ++S.runSeq;
  const targets = targetIds ?? [];
  stage.highlight(targets.length <= 3 ? targets : []);
  $('#event-line').innerHTML = `<b>${kind}</b> → ${targets.length ? targets.map((t) => `#${esc(t)}`).join(', ') : 'auto targets'} · mode <b>${S.mode}</b>${S.system2 ? '' : ' · <span class="warn">System 2 off</span>'}`;
  renderDeciding();
  try {
    const rec = await S.backend.run({ sceneId: S.scene.id, eventKind: kind, targetIds: targetIds, mode: S.mode, system2: S.system2, reducedMotion: S.reduced });
    if (seq !== S.runSeq) return; // superseded
    S.latest = rec;
    S.pendingSince = performance.now();
    S.localCost += rec.decision.costUsd ?? 0;
    if (rec.event.targetIds.length <= 3) stage.highlight(rec.event.targetIds);
    renderDecision(rec);
    renderJudge();
    renderCost();
    void stage.play(rec.plan);
  } catch (err) {
    if (seq !== S.runSeq) return;
    $('#s1').innerHTML = `<p class="error-text">Run failed: ${esc(String(err))}</p>`;
  }
}

function onElementClick(spec: ElementSpec): void {
  let kind = ROLE_EVENT[spec.role];
  if (spec.role === 'input') {
    // toggle: first click raises a validation error, second click clears it with "success"
    const on = S.errorInputs.has(spec.id);
    if (on) { S.errorInputs.delete(spec.id); kind = 'success'; } else S.errorInputs.add(spec.id);
    document.querySelectorAll('.el.role-input').forEach((n) => n.classList.remove('has-error'));
    for (const id of S.errorInputs) document.querySelector(`.el.role-input[data-id="${CSS.escape(id)}"]`)?.classList.add('has-error');
  }
  void fire(kind, [spec.id]);
}

function toolbarTargets(kind: EventKind): string[] | undefined {
  const els = S.scene.elements;
  switch (kind) {
    case 'enter': case 'exit': return els.map((e) => e.id);
    case 'success': { const imp = els.find((e) => e.important) ?? els.find((e) => e.role === 'button'); return imp ? [imp.id] : undefined; }
    case 'notify': { const t = els.filter((e) => e.role === 'toast' || e.role === 'badge').map((e) => e.id); return t.length ? t : undefined; }
    default: return undefined;
  }
}

// ---------------- System 1 lane ----------------
function renderDeciding(): void {
  const label = S.mode === 'rules' ? 'Rules (System 0)' : S.mode === 'llm' ? 'LLM-only baseline (System 2)' : 'Decisions API (System 1)';
  $('#s1').innerHTML = `<div class="deciding"><span class="spinner"></span> ${label} deciding…</div>`;
  $('#judge').innerHTML = `<p class="muted">Waiting for plan…</p>`;
}

/** Recipe questions are named `recipe__<sanitized element id>` by src/decide (mock uses the same). */
function elementForQuestion(q: string, ids: Iterable<string>): string | undefined {
  const m = /^recipe(?:__|:|_)(.+)$/.exec(q);
  if (!m) return undefined;
  for (const id of ids) if (id === m[1] || id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 56) === m[1]) return id;
  return undefined;
}

function chosenFor(q: string, d: Decision, opts: OptionProb[]): string | undefined {
  const el = elementForQuestion(q, Object.keys(d.recipeByElement));
  if (el) return d.recipeByElement[el];
  for (const [id, r] of Object.entries(d.recipeByElement)) if (q.endsWith(id) && opts.some((o) => o.value === r)) return r;
  if (/intensity/.test(q)) return d.intensity;
  if (/stagger/.test(q)) return d.stagger;
  if (/busy/.test(q)) return d.tooBusy >= 0.5 ? 'true' : 'false';
  return [...opts].sort((a, b) => b.probability - a.probability)[0]?.value;
}

function currentTau(rec?: RunResponse): number | undefined {
  if (rec?.tau !== undefined) return rec.tau;
  const t = S.metrics?.series.tau;
  return t?.length ? t[t.length - 1] : undefined;
}

function renderDecision(rec: RunResponse): void {
  const d = rec.decision;
  // When escalated, the confidence and distribution that triggered it belong to System 1 (kept in raw.primary).
  const primary = d.escalated ? (d.raw as { primary?: { confidence: number; probabilities: Decision['probabilities'] } } | undefined)?.primary : undefined;
  const s1Confidence = primary?.confidence ?? d.confidence;
  const s1Probabilities = primary?.probabilities ?? d.probabilities;
  const src = SOURCE[d.source] ?? { label: d.source, cls: 'src-s0', sys: '' };
  const tau = currentTau(rec);
  const below = tau !== undefined && s1Confidence < tau;
  const parts: string[] = [];

  parts.push(`<div class="s1-head">
    <span class="badge ${src.cls}" title="${esc(d.source)}">${esc(src.label)}<small>${esc(src.sys)}</small></span>
    <span class="big-metric"><b>${ms(d.latencyMs)}</b><small>latency</small></span>
    ${d.inputTokens ? `<span class="big-metric"><b>${d.inputTokens}</b><small>tokens</small></span>` : ''}
  </div>`);

  if (d.escalated) {
    parts.push(`<div class="escalated">⚠ ESCALATED to System 2 — System 1 confidence ${s1Confidence.toFixed(2)} &lt; τ ${tau?.toFixed(2) ?? '?'}</div>`);
  } else if (d.source === 'bandit_override') {
    parts.push(`<div class="override">↺ Learner overrode Decisions' top pick with its runner-up</div>`);
  } else if (below && !S.system2 && d.source === 'decisions_api') {
    parts.push(`<div class="note-warn">Below τ but System 2 is off — acting on System 1's answer</div>`);
  }

  // confidence vs tau
  parts.push(`<div class="conf">
    <div class="conf-label"><span>${primary ? 'System 1 confidence' : 'Confidence'}</span><b>${s1Confidence.toFixed(2)}</b>${tau !== undefined ? `<span class="tau-label">τ = ${tau.toFixed(2)}</span>` : ''}</div>
    <div class="conf-track"><div class="conf-fill ${below ? 'low' : ''}" style="width:${pct(s1Confidence)}"></div>${tau !== undefined ? `<div class="tau-mark" style="left:${pct(tau)}"></div>` : ''}</div>
  </div>`);

  // picks summary
  const picks = Object.entries(d.recipeByElement).map(([id, r]) => `<span class="pick"><span class="pick-id">#${esc(id)}</span>${esc(r)}</span>`).join('');
  parts.push(`<div class="picks">${picks || '<span class="muted">no elements animated</span>'}
    <span class="pick meta">intensity <b>${d.intensity}</b></span><span class="pick meta">stagger <b>${d.stagger}</b></span>
    <span class="pick meta">too busy <b>${pct(d.tooBusy)}</b></span></div>`);

  // probability bars
  const qs = Object.entries(s1Probabilities ?? {});
  if (primary && qs.length) parts.push(`<p class="muted">System 1 distribution that triggered the escalation; highlighted = System 2's final pick.</p>`);
  if (!qs.length) {
    parts.push(`<p class="muted">${d.source === 'llm_escalation' ? 'LLM returns one answer — no probability distribution.' : 'No distribution reported.'}</p>`);
  } else {
    const targets = new Set(rec.event.targetIds);
    qs.sort(([a], [b]) => rank(b, targets) - rank(a, targets));
    for (const [q, opts] of qs) {
      const chosen = chosenFor(q, d, opts);
      const top = [...opts].sort((a, b) => b.probability - a.probability).slice(0, 4);
      if (chosen && !top.some((o) => o.value === chosen)) { const c = opts.find((o) => o.value === chosen); if (c) top[top.length - 1] = c; }
      parts.push(`<div class="question"><div class="q-name">${esc(q)}</div>${top.map((o) => `
        <div class="prob ${o.value === chosen ? 'chosen' : ''}">
          <span class="prob-label">${esc(String(o.value))}</span>
          <span class="prob-track"><span class="prob-fill" style="width:${(o.probability * 100).toFixed(1)}%"></span></span>
          <span class="prob-val">${o.probability.toFixed(2)}</span>
        </div>`).join('')}</div>`);
    }
  }
  $('#s1').innerHTML = parts.join('');
}

function rank(q: string, targets: Set<string>): number {
  if (elementForQuestion(q, targets)) return 3;
  if (/intensity|stagger|busy/.test(q)) return 2;
  return 1;
}

// ---------------- Judge lane ----------------
function renderJudge(): void {
  const rec = S.latest;
  if (!rec) return;
  const j = S.judges.get(rec.plan.id) ?? rec.judge;
  if (!j) {
    $('#judge').innerHTML = `<div class="judging"><span class="spinner s2"></span> judging… <small>plan ${esc(rec.plan.id)}</small></div>
      <p class="muted">Tier 1 code checks → Tier 2 Decisions image predicates → Tier 3 VLM rubric${S.system2 ? '' : ' <span class="warn">(Tier 3 off: System 2 killed)</span>'}</p>`;
    return;
  }
  const waited = S.pendingSince !== undefined ? performance.now() - S.pendingSince : undefined;
  const parts: string[] = [];
  const rc = j.reward >= 0.7 ? 'good' : j.reward >= 0.5 ? 'warn' : 'bad';
  parts.push(`<div class="reward ${rc}"><span>Reward</span><b>${j.reward.toFixed(2)}</b>${waited !== undefined ? `<small>arrived after ${ms(waited)}</small>` : ''}</div>`);

  parts.push(`<div class="tier"><h4>Tier 1 · code checks <small>System 0</small></h4><div class="chips">${j.tier1.map((c) => `
    <span class="chip ${c.pass ? 'pass' : 'fail'}" title="${esc(c.detail + (c.tRange ? ` [${c.tRange[0]}–${c.tRange[1]} ms]` : ''))}">${c.pass ? '✓' : '✗'} ${esc(c.name)}</span>`).join('')}</div>
    ${j.tier1.filter((c) => !c.pass).map((c) => `<div class="fail-detail">✗ ${esc(c.detail)}</div>`).join('')}</div>`);

  if (j.tier2?.length) {
    parts.push(`<div class="tier"><h4>Tier 2 · image predicates <small>System 1</small></h4>${j.tier2.map((p) => `
      <div class="prob"><span class="prob-label">${esc(p.name)}</span><span class="prob-track"><span class="prob-fill s1" style="width:${(p.probability * 100).toFixed(1)}%"></span></span><span class="prob-val">${p.probability.toFixed(2)}</span></div>`).join('')}</div>`);
  } else parts.push(`<div class="tier"><h4>Tier 2 · image predicates</h4><p class="muted">skipped</p></div>`);

  if (j.tier3) {
    const t = j.tier3;
    parts.push(`<div class="tier"><h4>Tier 3 · rubric <small>System 2 · ${esc(t.model)} · ${ms(t.latencyMs)}</small></h4>${Object.entries(t.scores).map(([k, v]) => `
      <div class="score"><span class="prob-label">${esc(k)}</span><span class="pips">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= v ? 'on' : ''}"></i>`).join('')}</span><span class="prob-val">${v}/5</span></div>`).join('')}
      <blockquote class="critique">${esc(t.critique)}</blockquote></div>`);
  } else parts.push(`<div class="tier"><h4>Tier 3 · rubric</h4><p class="muted">${S.system2 ? 'not sampled for this run' : 'System 2 killed — skipped'}</p></div>`);

  $('#judge').innerHTML = parts.join('');
}

// ---------------- metrics / bottom ----------------
function renderCost(): void {
  const v = S.metrics ? S.metrics.cumulativeCostUsd : S.localCost;
  $('#cost').textContent = usd(v);
}

function renderMetrics(m: MetricsSnapshot): void {
  S.metrics = m;
  charts.reward.set(m.series.reward);
  charts.agreement.set(m.series.agreement);
  charts.tau.set(m.series.tau);
  renderCost();
  const lat = Object.entries(m.latency ?? {})
    .map(([k, v]) => `<div class="kpi small"><span>${esc(SOURCE[k as DecisionSource]?.label ?? k)} p50/p95</span><b>${ms(v.p50)} / ${ms(v.p95)}</b></div>`).join('');
  $('#kpis').innerHTML = `
    <div class="kpi"><span>Reward</span><b>${m.rollingReward.toFixed(2)}</b></div>
    <div class="kpi"><span>Agreement</span><b>${pct(m.agreementRate)}</b></div>
    <div class="kpi"><span>Escalation</span><b>${pct(m.escalationRate)}</b></div>
    <div class="kpi"><span>Override</span><b>${pct(m.overrideRate)}</b></div>${lat}`;
  const ff = m.fastForward;
  const bar = $('#ff-progress');
  if (ff) {
    bar.classList.toggle('active', ff.running);
    (bar.firstElementChild as HTMLElement).style.width = pct(ff.total ? ff.done / ff.total : 0);
    $<HTMLButtonElement>('#ff').disabled = ff.running;
    $('#ff').textContent = ff.running ? `⏩ ${ff.done} / ${ff.total}` : '⏩ Fast-forward 200 events';
    if (!ff.running && ffActive) { ffActive = false; void loadCompare(); }
  }
  throttledCompare();
}

let ffActive = false;
let lastCompare = 0;
function throttledCompare(): void {
  if (performance.now() - lastCompare > 4000) void loadCompare();
}

async function loadCompare(): Promise<void> {
  lastCompare = performance.now();
  try {
    const { rows } = await S.backend.getCompare();
    const label: Record<string, string> = { decisions: 'Decisions (S1 + S2 on escalation)', rules: 'Rules-only (S0)', llm: 'LLM-only (S2)' };
    const best = Math.max(...rows.map((r) => r.meanReward));
    $('#compare tbody').innerHTML = rows.map((r: CompareRow) => `<tr class="${r.mode === S.mode ? 'cur' : ''}">
      <td>${esc(label[r.mode] ?? r.mode)}</td><td>${ms(r.p50LatencyMs)}</td><td>$${r.costPer1kUsd.toFixed(2)}</td>
      <td class="${r.meanReward === best ? 'best' : ''}">${r.meanReward.toFixed(2)}</td></tr>`).join('');
  } catch (err) {
    $('#compare tbody').innerHTML = `<tr><td colspan="4" class="error-text">compare failed: ${esc(String(err))}</td></tr>`;
  }
}

// ---------------- wiring ----------------
function setScene(id: string): void {
  const sc = S.scenes.find((s) => s.id === id) ?? S.scenes[0]!;
  S.scene = sc;
  S.errorInputs.clear();
  stage.setScene(sc);
}

async function boot(): Promise<void> {
  const { backend, scenes } = await connectBackend();
  S = { backend, scenes, scene: scenes[0]!, mode: 'decisions', system2: true, reduced: false, judges: new Map(), localCost: 0, runSeq: 0, errorInputs: new Set() };
  const conn = $('#conn');
  conn.textContent = backend.mock ? 'MOCK DATA' : 'live · :8787';
  conn.classList.toggle('mock', backend.mock);

  const sel = $<HTMLSelectElement>('#scene');
  sel.innerHTML = scenes.map((s) => `<option value="${esc(s.id)}">${esc(s.id)} · ${s.tone}</option>`).join('');
  sel.addEventListener('change', () => setScene(sel.value));
  setScene(scenes[0]!.id);
  stage.onElementClick = onElementClick;

  document.querySelectorAll<HTMLButtonElement>('.toolbar button[data-kind]').forEach((b) =>
    b.addEventListener('click', () => { const k = b.dataset.kind as EventKind; void fire(k, toolbarTargets(k)); }));
  $('#replay').addEventListener('click', () => stage.replay());
  $<HTMLInputElement>('#reduced').addEventListener('change', (e) => { S.reduced = (e.target as HTMLInputElement).checked; });
  $<HTMLInputElement>('#kill2').addEventListener('change', (e) => {
    S.system2 = !(e.target as HTMLInputElement).checked;
    document.body.classList.toggle('s2-killed', !S.system2);
  });
  document.querySelectorAll<HTMLButtonElement>('#mode button').forEach((b) => b.addEventListener('click', () => {
    S.mode = b.dataset.mode as RunMode;
    document.querySelectorAll('#mode button').forEach((x) => x.classList.toggle('on', x === b));
    void loadCompare();
  }));
  $('#ff').addEventListener('click', async () => {
    ffActive = true;
    $<HTMLButtonElement>('#ff').disabled = true;
    try { await S.backend.fastForward(200); } catch (err) { console.error(err); $<HTMLButtonElement>('#ff').disabled = false; }
  });

  backend.stream({
    onJudge: ({ planId, judge }) => {
      S.judges.set(planId, judge);
      if (S.judges.size > 500) S.judges.delete(S.judges.keys().next().value!);
      if (S.latest?.plan.id === planId) renderJudge();
    },
    onMetrics: renderMetrics,
    onStatus: (ok) => { if (!backend.mock) { conn.textContent = ok ? 'live · :8787' : 'stream reconnecting…'; conn.classList.toggle('down', !ok); } },
  });
  void loadCompare();
  // open with an entrance so the stage is alive immediately
  void fire('enter', S.scene.elements.map((e) => e.id));
}

void boot();
