// In-browser fake backend so the dashboard runs standalone (?mock=1 or server down).
import type {
  AnimationPlan, CheckResult, Decision, DecisionSource, ElementSpec, ElementTrack, EventKind,
  Intensity, JudgeResult, Keyframe, MotionEvent, OptionProb, Scene, Stagger, Tier2Result, Tier3Result,
} from '../types';
import type { Backend, CompareResponse, MetricsSnapshot, RunRequest, RunResponse, StreamHandlers } from './api';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)]!;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let idSeq = 0;
const nid = (p: string) => `${p}_${Date.now().toString(36)}${(idSeq++).toString(36)}`;

// ---------- scenes ----------
const el = (id: string, role: ElementSpec['role'], x: number, y: number, w: number, h: number, label?: string, extra: Partial<ElementSpec> = {}): ElementSpec =>
  ({ id, role, box: { x, y, w, h }, label, ...extra });

const SCENES: Scene[] = [
  {
    id: 'checkout', width: 960, height: 600, tone: 'professional', density: 0.45,
    elements: [
      el('title', 'heading', 48, 40, 420, 56, 'Checkout'),
      el('summary', 'card', 48, 124, 420, 300, 'Order summary'),
      el('total', 'text', 72, 360, 200, 36, 'Total  $48.00'),
      el('card_no', 'input', 512, 124, 400, 64, 'Card number'),
      el('expiry', 'input', 512, 208, 190, 64, 'MM / YY'),
      el('cvc', 'input', 722, 208, 190, 64, 'CVC'),
      el('pay', 'button', 512, 300, 400, 72, 'Pay $48.00', { important: true }),
      el('secure', 'badge', 512, 396, 170, 36, 'Secure'),
      el('toast', 'toast', 612, 500, 300, 64, 'Payment received'),
    ],
  },
  {
    id: 'onboarding', width: 960, height: 600, tone: 'playful', density: 0.25,
    elements: [
      el('hero', 'image', 330, 40, 300, 220, 'Mascot'),
      el('welcome', 'heading', 230, 290, 500, 60, 'Welcome aboard!'),
      el('blurb', 'text', 250, 364, 460, 40, 'Three quick steps and you are in.'),
      el('step1', 'icon', 330, 428, 72, 72, '1'),
      el('step2', 'icon', 444, 428, 72, 72, '2'),
      el('step3', 'icon', 558, 428, 72, 72, '3'),
      el('start', 'button', 380, 520, 200, 60, "Let's go", { important: true }),
    ],
  },
  {
    id: 'analytics', width: 960, height: 600, tone: 'professional', density: 0.85,
    elements: [
      el('dash_title', 'heading', 32, 24, 360, 48, 'Revenue'),
      el('kpi1', 'card', 32, 96, 210, 120, 'MRR $82k'),
      el('kpi2', 'card', 262, 96, 210, 120, 'Churn 2.1%'),
      el('kpi3', 'card', 492, 96, 210, 120, 'NPS 61'),
      el('kpi4', 'card', 722, 96, 206, 120, 'Seats 1,204'),
      el('chart', 'image', 32, 240, 640, 320, 'Trend chart'),
      el('alert', 'badge', 700, 240, 228, 40, '3 alerts'),
      el('search', 'input', 700, 300, 228, 56, 'Filter…'),
      el('export', 'button', 700, 380, 228, 60, 'Export', { important: true }),
      el('notice', 'toast', 700, 500, 228, 60, 'Sync complete'),
    ],
  },
  {
    id: 'meditate', width: 960, height: 600, tone: 'calm', density: 0.15,
    elements: [
      el('breathe', 'heading', 280, 60, 400, 64, 'Breathe in'),
      el('orb', 'image', 380, 160, 200, 200, 'Orb'),
      el('timer', 'text', 400, 390, 160, 40, '04:59'),
      el('begin', 'button', 380, 460, 200, 64, 'Begin', { important: true }),
      el('streak', 'badge', 790, 40, 130, 40, '7-day streak'),
    ],
  },
];

// ---------- recipes (mock System 0) ----------
type R = { name: string; kinds: EventKind[]; kf: (k: number) => Keyframe[]; ms: number };
const RECIPES: R[] = [
  { name: 'fade_rise', kinds: ['enter', 'notify'], ms: 420, kf: (k) => [{ offset: 0, opacity: 0, translateY: 16 * k, easing: 'cubic-bezier(.2,.8,.2,1)' }, { offset: 1, opacity: 1, translateY: 0 }] },
  { name: 'scale_in', kinds: ['enter', 'success'], ms: 380, kf: (k) => [{ offset: 0, opacity: 0, scale: 1 - 0.2 * k, easing: 'cubic-bezier(.2,.8,.2,1)' }, { offset: 1, opacity: 1, scale: 1 }] },
  { name: 'slide_in', kinds: ['enter', 'notify'], ms: 450, kf: (k) => [{ offset: 0, opacity: 0, translateX: 48 * k, easing: 'cubic-bezier(.16,1,.3,1)' }, { offset: 1, opacity: 1, translateX: 0 }] },
  { name: 'spring_pop', kinds: ['click', 'success', 'enter'], ms: 520, kf: (k) => [{ offset: 0, scale: 1, easing: 'ease-out' }, { offset: 0.35, scale: 1 + 0.14 * k, easing: 'ease-in-out' }, { offset: 0.7, scale: 1 - 0.04 * k, easing: 'ease-out' }, { offset: 1, scale: 1 }] },
  { name: 'press_dip', kinds: ['click'], ms: 260, kf: (k) => [{ offset: 0, scale: 1, easing: 'ease-out' }, { offset: 0.4, scale: 1 - 0.06 * k, easing: 'ease-in' }, { offset: 1, scale: 1 }] },
  { name: 'lift', kinds: ['hover'], ms: 240, kf: (k) => [{ offset: 0, translateY: 0, scale: 1, easing: 'ease-out' }, { offset: 1, translateY: -8 * k, scale: 1 + 0.03 * k }] },
  { name: 'pulse', kinds: ['hover', 'notify', 'success'], ms: 600, kf: (k) => [{ offset: 0, scale: 1, easing: 'ease-in-out' }, { offset: 0.5, scale: 1 + 0.08 * k, easing: 'ease-in-out' }, { offset: 1, scale: 1 }] },
  { name: 'wiggle', kinds: ['notify', 'hover'], ms: 500, kf: (k) => [{ offset: 0, rotate: 0 }, { offset: 0.2, rotate: -7 * k }, { offset: 0.4, rotate: 6 * k }, { offset: 0.6, rotate: -4 * k }, { offset: 0.8, rotate: 2 * k }, { offset: 1, rotate: 0 }] },
  { name: 'shake', kinds: ['error'], ms: 420, kf: (k) => [{ offset: 0, translateX: 0 }, { offset: 0.15, translateX: -10 * k }, { offset: 0.35, translateX: 9 * k }, { offset: 0.55, translateX: -6 * k }, { offset: 0.75, translateX: 3 * k }, { offset: 1, translateX: 0 }] },
  { name: 'flash_dim', kinds: ['error'], ms: 360, kf: () => [{ offset: 0, opacity: 1 }, { offset: 0.3, opacity: 0.45 }, { offset: 1, opacity: 1 }] },
  { name: 'fade_out', kinds: ['exit'], ms: 320, kf: (k) => [{ offset: 0, opacity: 1, easing: 'ease-in' }, { offset: 1, opacity: 0, translateY: -8 * k }] },
  { name: 'slide_out', kinds: ['exit'], ms: 380, kf: (k) => [{ offset: 0, opacity: 1, translateX: 0, easing: 'cubic-bezier(.7,0,.84,0)' }, { offset: 1, opacity: 0, translateX: -60 * k }] },
  { name: 'shrink_out', kinds: ['exit'], ms: 300, kf: (k) => [{ offset: 0, opacity: 1, scale: 1, easing: 'ease-in' }, { offset: 1, opacity: 0, scale: 1 - 0.25 * k }] },
  { name: 'none', kinds: ['enter', 'click', 'hover', 'success', 'error', 'notify', 'exit'], ms: 0, kf: () => [] },
];
const K: Record<Intensity, number> = { subtle: 0.5, moderate: 1, bold: 1.6 };

function softmaxProbs(values: string[], favored: string, sharp: number): OptionProb[] {
  const raw = values.map((v) => (v === favored ? sharp : 0) + rnd(0, 1.2));
  const ex = raw.map((x) => Math.exp(x));
  const s = ex.reduce((a, b) => a + b, 0);
  return values.map((v, i) => ({ value: v, probability: ex[i]! / s })).sort((a, b) => b.probability - a.probability);
}

function defaultTargets(scene: Scene, kind: EventKind): string[] {
  const els = scene.elements;
  const by = (roles: ElementSpec['role'][]) => els.filter((e) => roles.includes(e.role)).map((e) => e.id);
  switch (kind) {
    case 'enter': case 'exit': return els.map((e) => e.id);
    case 'click': case 'success': return [els.find((e) => e.important)?.id ?? els[0]!.id];
    case 'hover': return by(['card', 'image', 'icon']).slice(0, 1);
    case 'error': return by(['input']).slice(0, 1);
    case 'notify': return by(['toast', 'badge']).slice(0, 2);
  }
}

// ---------- mock learner state ----------
interface State {
  tau: number; reward: number[]; agreement: number[]; tauSeries: number[];
  escal: number[]; overrides: number[]; agree: number[]; cost: number;
  lat: Record<string, number[]>; quality: number; // quality ramps up with "learning"
  ff?: { done: number; total: number; running: boolean };
}

export function createMockBackend(): Backend {
  const s: State = { tau: 0.66, reward: [], agreement: [], tauSeries: [0.66], escal: [], overrides: [], agree: [1, 0, 1, 0, 1, 0], cost: 0, lat: {}, quality: 0 };
  const subs = new Set<StreamHandlers>();
  const lastN = (xs: number[], n = 30) => xs.slice(-n);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]!; };

  function snapshot(): MetricsSnapshot {
    const latency: MetricsSnapshot['latency'] = {};
    for (const [k, v] of Object.entries(s.lat)) latency[k] = { p50: pct(v, 0.5), p95: pct(v, 0.95) };
    return {
      rollingReward: mean(lastN(s.reward)), escalationRate: mean(lastN(s.escal)), overrideRate: mean(lastN(s.overrides)),
      agreementRate: mean(lastN(s.agree)), cumulativeCostUsd: s.cost, latency,
      series: { reward: smooth(s.reward), agreement: s.agreement.slice(), tau: s.tauSeries.slice() },
      fastForward: s.ff,
    };
  }
  function smooth(xs: number[]): number[] {
    const out: number[] = []; let acc = xs[0] ?? 0;
    for (const x of xs) { acc = acc * 0.85 + x * 0.15; out.push(acc); }
    return out;
  }
  const emitMetrics = () => { const m = snapshot(); subs.forEach((h) => h.onMetrics(m)); };

  function record(source: DecisionSource, latencyMs: number, escalated: boolean, override: boolean, reward: number, agreed: boolean, cost: number) {
    (s.lat[source] ??= []).push(latencyMs);
    s.escal.push(escalated ? 1 : 0); s.overrides.push(override ? 1 : 0);
    s.reward.push(reward); s.agree.push(agreed ? 1 : 0); s.agreement.push(mean(lastN(s.agree)));
    s.cost += cost;
    // tau tuner: drift toward a level where escalations are rarer as quality rises
    s.tau = Math.max(0.5, Math.min(0.8, s.tau + (agreed ? -0.0025 : 0.0015)));
    s.tauSeries.push(s.tau);
  }

  function decide(scene: Scene, ev: MotionEvent, req: RunRequest): Decision {
    const intensities: Intensity[] = ['subtle', 'moderate', 'bold'];
    const staggers: Stagger[] = ['none', 'sequential', 'center_out'];
    const prefInt: Intensity = ev.reducedMotion ? 'subtle' : scene.tone === 'playful' || scene.tone === 'energetic' ? 'bold' : scene.tone === 'calm' ? 'subtle' : 'moderate';
    const recipeByElement: Record<string, string> = {};
    const probabilities: Record<string, OptionProb[]> = {};
    const sharp = 2.9 + s.quality * 1.1 - scene.density * 0.8;
    let minConf = 1;
    for (const id of ev.targetIds) {
      const opts = RECIPES.filter((r) => r.kinds.includes(ev.kind)).map((r) => r.name);
      const nonNone = opts.filter((o) => o !== 'none');
      const fav = ev.reducedMotion ? (nonNone.find((o) => o.startsWith('fade')) ?? 'none') : pick(nonNone);
      const dist = softmaxProbs(opts, fav, sharp + rnd(-0.8, 0.8));
      probabilities[`recipe__${id}`] = dist;
      recipeByElement[id] = dist[0]!.value;
      minConf = Math.min(minConf, dist[0]!.probability);
    }
    const ip = softmaxProbs(intensities, prefInt, 2.2);
    probabilities['intensity'] = ip;
    if (ev.targetIds.length > 1) probabilities['stagger'] = softmaxProbs(staggers, 'sequential', 1.8);
    const tooBusy = clamp01(scene.density * 0.7 + rnd(-0.15, 0.15));
    probabilities['too_busy'] = [{ value: 'true', probability: tooBusy }, { value: 'false', probability: 1 - tooBusy }].sort((a, b) => b.probability - a.probability);

    const base: Decision = {
      eventId: ev.id, recipeByElement, intensity: ip[0]!.value as Intensity,
      stagger: (probabilities['stagger']?.[0]?.value as Stagger) ?? 'none', tooBusy,
      confidence: minConf, probabilities, source: 'decisions_api', latencyMs: Math.round(rnd(105, 210)),
      inputTokens: Math.round(400 + ev.targetIds.length * 160), escalated: false,
    };
    base.costUsd = (base.inputTokens! / 1e6) * 0.1;

    if (req.mode === 'rules') {
      const rules: Record<string, OptionProb[]> = {};
      for (const id of ev.targetIds) {
        const r = RECIPES.find((x) => x.kinds.includes(ev.kind) && x.name !== 'none')!.name;
        recipeByElement[id] = r; rules[`recipe__${id}`] = [{ value: r, probability: 1 }];
      }
      return { ...base, recipeByElement, probabilities: rules, intensity: 'moderate', stagger: ev.targetIds.length > 1 ? 'sequential' : 'none', confidence: 1, source: 'rules', latencyMs: +rnd(0.1, 0.6).toFixed(2), inputTokens: 0, costUsd: 0 };
    }
    if (req.mode === 'llm') {
      return { ...base, probabilities: {}, confidence: 1, source: 'llm_escalation', latencyMs: Math.round(rnd(1800, 3800)), inputTokens: 2400, costUsd: 0.0072 + rnd(0, 0.004), escalated: false };
    }
    if (base.confidence < s.tau && req.system2) {
      return { ...base, source: 'llm_escalation', escalated: true, latencyMs: base.latencyMs + Math.round(rnd(1400, 2600)), costUsd: base.costUsd! + 0.006 };
    }
    if (Math.random() < 0.12 - s.quality * 0.05) {
      const [firstId] = ev.targetIds;
      const alt = firstId ? probabilities[`recipe__${firstId}`]?.[1]?.value : undefined;
      if (firstId && alt) return { ...base, recipeByElement: { ...recipeByElement, [firstId]: alt }, source: 'bandit_override' };
    }
    return base;
  }

  function compile(scene: Scene, ev: MotionEvent, d: Decision): AnimationPlan {
    const k = K[d.intensity] * (ev.reducedMotion ? 0.3 : 1);
    const ids = ev.targetIds;
    const center = (ids.length - 1) / 2;
    const tracks: ElementTrack[] = [];
    ids.forEach((id, i) => {
      const r = RECIPES.find((x) => x.name === d.recipeByElement[id]);
      if (!r || r.name === 'none') return;
      const order = d.stagger === 'sequential' ? i : d.stagger === 'center_out' ? Math.abs(i - center) : 0;
      tracks.push({ elementId: id, delayMs: Math.round(order * 60), durationMs: ev.reducedMotion ? Math.min(r.ms, 200) : r.ms, keyframes: r.kf(k) });
    });
    const totalMs = tracks.reduce((m, t) => Math.max(m, t.delayMs + t.durationMs), 0);
    void scene;
    return { id: nid('plan'), eventId: ev.id, sceneId: ev.sceneId, tracks, totalMs };
  }

  function judge(scene: Scene, ev: MotionEvent, d: Decision, plan: AnimationPlan, system2: boolean): JudgeResult {
    const q = s.quality;
    const failP = 0.25 - q * 0.18 + (d.source === 'rules' ? 0.05 : 0);
    const first = plan.tracks[0];
    const t0 = first?.delayMs ?? 0, t1 = t0 + (first?.durationMs ?? 0);
    const checks: [string, string][] = [
      ['end_matches_layout', 'every element ends at its resting box (±1px)'],
      ['within_bounds', 'no element leaves the scene viewport'],
      ['no_text_overlap', 'animated boxes never cover text elements'],
      ['duration_guardrail', `longest track ${plan.totalMs}ms ≤ 600ms`],
      ['stagger_order', `stagger "${d.stagger}" respected`],
    ];
    const tier1: CheckResult[] = checks.map(([name, ok]) => {
      const pass = name === 'duration_guardrail' ? plan.totalMs <= 600 || Math.random() > failP : Math.random() > failP * 0.6;
      const elementId = first?.elementId;
      return pass ? { name, pass, detail: ok } : { name, pass, detail: `${elementId ?? 'element'}: ${name.replace(/_/g, ' ')} violated at t=${t0}–${t1}ms`, elementId, tRange: [t0, t1] };
    });
    const tier2: Tier2Result[] = [
      { name: 'element_clipped', probability: clamp01(rnd(0.02, 0.3) - q * 0.1), latencyMs: Math.round(rnd(140, 260)) },
      { name: 'text_unreadable_mid_animation', probability: clamp01(rnd(0.05, 0.4) - q * 0.15), latencyMs: Math.round(rnd(140, 260)) },
      { name: `reads_as_${scene.tone}`, probability: clamp01(rnd(0.45, 0.85) + q * 0.12), latencyMs: Math.round(rnd(140, 260)) },
    ];
    const passFrac = tier1.filter((c) => c.pass).length / tier1.length;
    let tier3: Tier3Result | undefined;
    const score = () => Math.max(1, Math.min(5, Math.round(rnd(2.4, 4.3) + q * 1.1)));
    if (system2) {
      const scores = { easing_naturalness: score(), single_focal_point: score(), tone_match: score(), intent_match: score() };
      const target = first?.elementId ?? ev.targetIds[0] ?? 'scene';
      const recipe = d.recipeByElement[target] ?? 'none';
      const critiques = [
        `#${target} ${recipe} overshoots: scale peaks too high around t=${Math.round(t0 + (t1 - t0) * 0.35)}ms; reads ${scene.tone === 'professional' ? 'too bouncy for a professional tone' : 'fine but slightly loud'}.`,
        `#${target} opacity reaches 1.0 only at t=${t1}ms — the ${ev.kind} feedback lands late; shorten to ~${Math.max(180, (t1 - t0) - 120)}ms.`,
        `Good focal hierarchy: #${target} moves first (t=${t0}–${t1}ms) and nothing else competes. translateY travel is subtle and legible.`,
        `#${target} rotate wobble between t=${t0}–${t1}ms distracts from the primary action on a ${scene.density > 0.6 ? 'busy' : 'calm'} screen.`,
      ];
      tier3 = { scores, critique: pick(critiques), model: 'claude-sonnet (mock)', latencyMs: Math.round(rnd(2200, 5200)), costUsd: 0.004 + rnd(0, 0.004) };
    }
    const t3 = tier3 ? (Object.values(tier3.scores).reduce((a, b) => a + b, 0) / 4 - 1) / 4 : 0.6 + q * 0.2;
    const t2 = 1 - (tier2[0]!.probability + tier2[1]!.probability) / 2;
    const reward = clamp01(0.35 * passFrac + 0.2 * t2 + 0.45 * t3);
    return { planId: plan.id, tier1, tier2, tier3, reward };
  }

  async function runOnce(req: RunRequest, opts: { sleep: boolean; emit: boolean }): Promise<RunResponse> {
    const scene = SCENES.find((x) => x.id === req.sceneId) ?? SCENES[0]!;
    const kind: EventKind = req.eventKind ?? pick(['enter', 'click', 'hover', 'success', 'error', 'notify'] as EventKind[]);
    const targetIds = req.targetIds?.length ? req.targetIds : defaultTargets(scene, kind);
    const ev: MotionEvent = { id: nid('ev'), sceneId: scene.id, kind, targetIds, reducedMotion: req.reducedMotion };
    const decision = decide(scene, ev, req);
    const tau = s.tau;
    if (opts.sleep) await sleep(Math.min(decision.latencyMs, 4000));
    const plan = compile(scene, ev, decision);
    const j = judge(scene, ev, decision, plan, req.system2);
    const agreed = Math.random() < Math.min(0.88, 0.5 + s.quality * 0.35 + (j.reward - 0.6));
    const cost = (decision.costUsd ?? 0) + (j.tier3?.costUsd ?? 0) + 0.0001;
    const finish = () => {
      record(decision.source, decision.latencyMs, !!decision.escalated, decision.source === 'bandit_override', j.reward, agreed, cost);
      if (opts.emit) { subs.forEach((h) => h.onJudge({ planId: plan.id, judge: j })); emitMetrics(); }
    };
    if (opts.sleep) setTimeout(finish, (j.tier3?.latencyMs ?? 900) * 0.5 + rnd(300, 900));
    else finish();
    return { scene, event: ev, decision, plan, ts: Date.now(), tau };
  }

  // seed a little history so charts aren't empty
  for (let i = 0; i < 24; i++) void runOnce({ sceneId: pick(SCENES).id, mode: 'decisions', system2: true }, { sleep: false, emit: false });

  return {
    mock: true,
    async getScenes() { return structuredClone(SCENES); },
    run: (req) => runOnce(req, { sleep: true, emit: true }),
    stream(h) {
      subs.add(h); h.onStatus?.(true);
      setTimeout(() => h.onMetrics(snapshot()), 50);
      return () => subs.delete(h);
    },
    async fastForward(steps) {
      if (s.ff?.running) return;
      s.ff = { done: 0, total: steps, running: true };
      const tick = async () => {
        for (let i = 0; i < steps; i++) {
          s.quality = Math.min(1, s.quality + 1 / steps * 0.9);
          await runOnce({ sceneId: pick(SCENES).id, mode: 'decisions', system2: true }, { sleep: false, emit: false });
          s.ff!.done = i + 1;
          if (i % 5 === 4 || i === steps - 1) { if (i === steps - 1) s.ff!.running = false; emitMetrics(); await sleep(60); }
        }
      };
      void tick();
    },
    async getCompare(): Promise<CompareResponse> {
      const q = s.quality;
      return {
        rows: [
          { mode: 'decisions', p50LatencyMs: Math.round(pct(s.lat['decisions_api'] ?? [150], 0.5)), costPer1kUsd: +(0.06 + (mean(lastN(s.escal)) * 6)).toFixed(2), meanReward: +(0.68 + q * 0.14).toFixed(3) },
          { mode: 'rules', p50LatencyMs: 0.4, costPer1kUsd: 0, meanReward: 0.58 },
          { mode: 'llm', p50LatencyMs: 2650, costPer1kUsd: 9.2, meanReward: 0.74 },
        ],
      };
    },
  };
}
