// Run one prompt through the layered timeline pipeline (docs/timeline.md) and print the timeline, the per-action
// picks, the overlap answers, latency and Tier 1.
//   npx tsx scripts/timeline-run.ts "Walks forward while waving with the right hand" [--mode fast|quality] [--seed 7] [--json out.json] [--from out.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { BeatPlan, SequenceDecision } from '../src/humanoid/types.js';
import { poseMeta, compileClipDetailed, sampleTrace } from '../src/humanoid/index.js';
import { runHumanoidChecks, recommendedSampleCount } from '../src/humanoid/judge/index.js';
import { TimelineWriter, formatTimeline } from '../src/humanoid/timeline/script.js';
import { TimelineDirector } from '../src/humanoid/timeline/decide.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--'))) ?? 'Walks forward while waving with the right hand';
const mode = (val('--mode') ?? 'fast') as 'fast' | 'quality';
const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));

const t0 = performance.now();
const from = val('--from') ? (JSON.parse(readFileSync(val('--from')!, 'utf8')) as { plan: BeatPlan; decision: SequenceDecision }) : undefined;
const plan = from?.plan ?? (await new TimelineWriter({ mode }).plan(prompt));
const tw = performance.now() - t0;
const seed = Number(val('--seed') ?? 7);
const d = from?.decision ?? (await new TimelineDirector().decide({ ...plan, seed }, POSES));
const td = performance.now() - t0 - tw;
const r = compileClipDetailed(d);
const ch = runHumanoidChecks(r.clip, sampleTrace(r.clip, recommendedSampleCount(r.clip)), d);
console.log(formatTimeline(d.plan.script!));
if (plan.script!.notes?.length) console.log('notes:', plan.script!.notes.join(' | '));
for (const a of d.timeline!.actions) console.log(`  ${a.id.padEnd(4)} ${String(a.startMs).padStart(5)}-${String(a.endMs).padEnd(5)} ${a.pose}${a.root && a.root !== 'stay' ? ` ${a.root}${a.steps ?? a.turnDeg ?? ''}` : ''} size ${a.size} ${a.easing} ${a.tempo}${a.cycles ? ` x${a.cycles}` : ''}${a.gaze ? ` gaze ${a.gaze}` : ''}${a.weight && a.weight !== 'none' ? ` weight ${a.weight}` : ''} conf ${a.confidence.toFixed(2)}`);
for (const o of d.timeline!.overlaps) console.log(`  overlap ${o.a}/${o.b}: together ${o.together} lead ${o.lead} order ${o.order}${o.shiftMs ? ` shift ${o.shiftMs} ms` : ''}`);
type TR = { questionCount: number; questionKinds: Record<string, number>; refusals: string[] };
const raw = ((d.raw as { primary?: { raw?: TR } })?.primary?.raw ?? d.raw ?? { questionCount: 0, questionKinds: {}, refusals: [] }) as TR;
console.log(`questions ${raw.questionCount} ${JSON.stringify(raw.questionKinds)} refusals ${raw.refusals?.length ?? 0}; input tokens ${d.inputTokens}; cost $${(d.costUsd ?? 0).toFixed(5)} + writer $${(plan.costUsd ?? 0).toFixed(5)}`);
console.log(`latency writer ${Math.round(tw)} ms, decisions ${Math.round(td)} ms; clip ${r.clip.durationMs} ms ${r.clip.keys.length} keys`);
console.log('Tier 1 fails:', ch.filter((c) => !c.pass).map((c) => `${c.name}${(c as { hard?: boolean }).hard ? '!' : ''} (${String((c as { detail?: string }).detail ?? '').slice(0, 140)})`).join('; ') || 'none');
if (val('--json')) writeFileSync(val('--json')!, JSON.stringify({ prompt, plan, decision: d }, null, 1));
