// Retrieval: a per-beat shortlist of real-motion segments by action / tag / style / body-part match. Pure and
// browser-safe; the library data comes from library.ts (Node) or any MotionLibIndex.
import type { BeatScript, BodyPart, RootMove } from '../types.js';
import type { SegmentMeta } from './types.js';

/** Same rule as direct/script.ts isHoldDirection (copied: that module is owned by the script writer). */
const HOLD_RE = /^\s*(?:-|n\/a|none|hold\b|holds\b|holding\b|stays?\b|keeps?\b|remains?\b|unchanged\b|no change\b|not involved\b|still\b|at rest\b|relaxed\b|as before\b)/i;
export const isHoldDirection = (t: string | undefined) => !t || !t.trim() || HOLD_RE.test(t);

/** Action categories: a query matching `re` wants a segment whose label is in `labels`. */
export const ACTIONS: Array<{ name: string; re: RegExp; labels: string[] }> = [
  { name: 'wave', re: /\b(wav(e|es|ing)|bye|goodbye|good-bye|farewell|hello|greet(s|ing)?|hi there|say(s)? hi)\b/i, labels: ['bye', 'byebye', 'wave', 'wave-right-hand', 'wave-left-hand', 'wave-both-hands', 'direct_traffic'] },
  { name: 'bow', re: /\b(bow(s|ing)?|curts(e)?y|curtsies|reverence)\b/i, labels: ['bow', 'curtsey'] },
  { name: 'guide', re: /\b(show(s|ing)? (someone |them |him |her )?the way|this way|guid(e|es|ing)|direct(s|ing)? (someone|them)|present(s|ing)?|gestur(e|es|ing) (to|toward)|usher)/i, labels: ['guide', 'give_directions', 'talk_gesture'] },
  { name: 'point', re: /\b(point(s|ing)?)\b/i, labels: ['give_directions', 'direct_traffic', 'guide', 'point', 'signal'] },
  { name: 'raise', re: /\b(rais(e|es|ing) (a |the |one |both |his |her |their )?(right |left )?(hand|hands|arm|arms)|hand(s)? up|answer(s|ing)?|volunteer)/i, labels: ['respond', 'raise-up-right-hand', 'raise-up-left-hand', 'raise-up-both-hands'] },
  { name: 'call', re: /\b(call(s|ing)? out|shout(s|ing)?|yell(s|ing)?|cup(s|ped)? (his |her |their )?hands)/i, labels: ['call'] },
  { name: 'kick', re: /\bkick(s|ing)?\b/i, labels: ['kick', 'punch'] },
  { name: 'punch', re: /\b(punch(es|ing)?|box(es|ing)?|jab(s)?|fight(s|ing)?|strike(s)?)\b/i, labels: ['punch', 'box'] },
  { name: 'walk', re: /\b(walk(s|ing)?|stroll(s|ing)?|stride(s)?|wander(s)?|strut(s)?)\b/i, labels: ['walk'] },
  { name: 'walk_back', re: /\b(walk(s|ing)? back(ward(s)?)?|step(s)? back(ward(s)?)?|backs? away|retreat)/i, labels: ['walk_back'] },
  { name: 'walk_side', re: /\b(side-?step(s|ping)?|step(s)? (to the )?(left|right|sideways)|walk(s)? sideways)/i, labels: ['walk_side', 'walk-left'] },
  { name: 'turn', re: /\b(turn(s|ing)? (around|left|right|away|to face|back)|spin(s)? around)/i, labels: ['turn', 'walk_turn'] },
  { name: 'march', re: /\bmarch(es|ing)?\b/i, labels: ['march'] },
  { name: 'run', re: /\b(run(s|ning)?|jog(s|ging)?|dash(es)?|sprint(s)?)\b/i, labels: ['run'] },
  { name: 'jump', re: /\b(jump(s|ing)?|hop(s|ping)?|leap(s)?|bounce(s)?)\b/i, labels: ['jump', 'hopscotch'] },
  { name: 'dance', re: /\b(danc(e|es|ing)|groove|boogie|macarena|twist)\b/i, labels: ['dance', 'dance-short'] },
  { name: 'sit', re: /\b(sit(s|ting)?( down)?|seat(s|ed)?|chair|stool)\b/i, labels: ['sit'] },
  { name: 'stand_up', re: /\b(stand(s)? up|get(s)? up|rise(s)? from)\b/i, labels: ['stand_up', 'sit'] },
  { name: 'pick_up', re: /\b(pick(s|ing)? (it |something |an object |a box )?up|bend(s)? down|reach(es)? (down|to the floor)|lift(s)? (a|the) box|grab(s)? (it|something) from)/i, labels: ['pick_up'] },
  { name: 'duck', re: /\b(duck(s|ing)?|dodg(e|es)|cower(s)?)\b/i, labels: ['duck'] },
  { name: 'stretch', re: /\b(stretch(es|ing)?|yawn(s|ing)?)\b/i, labels: ['stretch'] },
  { name: 'shrug', re: /\b(shrug(s|ging)?|don'?t know|dunno)\b/i, labels: ['shrug'] },
  { name: 'peekaboo', re: /\b(peek-?a-?boo|cover(s)? (the |his |her |their )?face|hide(s)? (the |his |her )?face)/i, labels: ['peekaboo'] },
  { name: 'idle', re: /\b(stand(s|ing)? (still|idle|around|there)|wait(s|ing)?|idle|shift(s|ing)? (the |his |her )?weight|bored|impatient|fidget(s)?|breath(e|es))\b/i, labels: ['idle', 'look_around'] },
  { name: 'look', re: /\b(look(s|ing)? (around|about|left|right|up)|scan(s)?|search(es)?)\b/i, labels: ['look_around'] },
  { name: 'laugh', re: /\blaugh(s|ing)?|giggl(e|es)\b/i, labels: ['laugh'] },
  { name: 'cry', re: /\b(cr(y|ies|ying)|weep(s|ing)?|sob(s|bing)?)\b/i, labels: ['cry'] },
  { name: 'cheer', re: /\b(cheer(s|ing)?|celebrat(e|es|ing)|rejoic(e|es)|victory|hooray|yay)\b/i, labels: ['emotion', 'high_five'] },
  { name: 'mope', re: /\b(mop(e|es|ing)|sulk(s|ing)?|dejected)\b/i, labels: ['mope', 'emotion'] },
  { name: 'scared', re: /\b(scared|afraid|frighten(ed)?|fear(ful)?|cower(s)?|tremble(s)?)\b/i, labels: ['emotion', 'duck'] },
  { name: 'cold', re: /\b(cold|shiver(s|ing)?|freez(e|es|ing))\b/i, labels: ['emotion'] },
  { name: 'argue', re: /\b(argu(e|es|ing)|quarrel(s)?|rant(s)?|angr(y|ily) (gestur|wav|shout))/i, labels: ['argue'] },
  { name: 'talk', re: /\b(talk(s|ing)?|explain(s|ing)?|tell(s|ing)?|chat(s|ting)?|discuss(es)?|speech|lectur(e|es))\b/i, labels: ['talk_gesture', 'argue'] },
  { name: 'shake_hands', re: /\b(shak(e|es|ing) hands|handshake)\b/i, labels: ['shake_hands'] },
  { name: 'high_five', re: /\bhigh[- ]?five\b/i, labels: ['high_five'] },
  { name: 'flex', re: /\b(flex(es|ing)?|muscle(s)?|show(s)? off)\b/i, labels: ['flex'] },
  { name: 'swat', re: /\b(swat(s|ting)?|shoo(s)?|wave(s)? off)\b/i, labels: ['swat'] },
  { name: 'drink', re: /\b(drink(s|ing)?|sip(s|ping)?|cup|mug)\b/i, labels: ['drink'] },
  { name: 'phone', re: /\b(phone|telephone)\b/i, labels: ['phone'] },
  { name: 'throw', re: /\b(throw(s|ing)?|toss(es|ing)?|pitch(es)?|catch(es)?)\b/i, labels: ['throw', 'throw_catch', 'basketball'] },
  { name: 'swing', re: /\b(swing(s)? (a |the )?(bat|club)|bat|golf)\b/i, labels: ['swing_bat', 'golf'] },
  // (not squats: the only exercise take is CMU 13_29, jumping jacks + side twists, which "lowers into the first squat"
  // played; squats are staged by exercise.ts / the pose path)
  { name: 'exercise', re: /\b(jumping jacks|exercis(e|es|ing)|work(s)? out)\b/i, labels: ['exercise'] },
  { name: 'pace', re: /\bpac(e|es|ing)\b/i, labels: ['pace'] },
  { name: 'reach', re: /\b(reach(es|ing)? (up|out|for|toward)|grab(s|bing)? (for|at)|tiptoe(s)? to reach)/i, labels: ['reach'] },
  { name: 'signal', re: /\b(signal(s|ling|ing)?|referee|flag(s)? down)\b/i, labels: ['signal', 'direct_traffic'] },
  { name: 'conduct', re: /\b(conduct(s|ing)?|orchestra|cast(s|ing)? a spell)\b/i, labels: ['conduct'] },
  { name: 'groom', re: /\b(comb(s|ing)?|brush(es|ing)?|hair|teeth)\b/i, labels: ['groom'] },
];

/** Style / emotion words and the segment styles they match. */
const STYLES: Array<{ re: RegExp; styles: string[] }> = [
  { re: /\b(happ(y|ily)|joy(ful)?|cheerful|excited|elated|delighted|glad|bright|playful|bubbly)\b/i, styles: ['happy', 'childish', 'friendly', 'active', 'youthful', 'excited'] },
  { re: /\b(sad(ly)?|sorrow|depressed|gloomy|down|mourn|grie(f|ving)|dejected|melanchol)/i, styles: ['sad'] },
  { re: /\b(tired|exhausted|weary|sleepy|drained|fatigued)\b/i, styles: ['tired', 'exhausted'] },
  { re: /\b(angr(y|ily)|furious|mad|irritated|annoyed|aggressive|rage)\b/i, styles: ['angry', 'aggressive', 'annoyed'] },
  { re: /\b(proud(ly)?|confident|bold|dignified|regal|swagger)/i, styles: ['proud', 'confident', 'cool', 'masculine'] },
  { re: /\b(old|elderly|frail|aged|grandp)/i, styles: ['old', 'elderly'] },
  { re: /\b(graceful|elegant|feminine|dainty|ballet)/i, styles: ['feminine', 'graceful'] },
  { re: /\b(child(ish)?|kid|young|little|childlike)\b/i, styles: ['childish', 'youthful'] },
  { re: /\b(scared|nervous|shy|timid|afraid|anxious)\b/i, styles: ['scared', 'nervous', 'sneaky'] },
  { re: /\b(friendly|warm|polite|welcoming|casual|relaxed)\b/i, styles: ['friendly', 'normal', 'relaxed'] },
];

const STOP = new Set('a an the and or of to in on at with his her their its this that is are be by for from as it into up down out over one both then while slightly gently'.split(' '));
export function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(ing|es|s|ed|ly)$/, ''));
}

export interface BeatQuery {
  /** Beat action + phrase (the main text). */
  action: string;
  /** The user's prompt (weaker evidence than the beat's own action). */
  prompt?: string;
  /** Per-part directions (non-hold parts only) and intent. */
  detail: string;
  /** Emotion / style words (beat emotion, character emotion/style/adjectives). */
  style: string;
  /** Parts the beat moves (non-hold). */
  parts: BodyPart[];
  /** Root move the beat needs ('stay' for in-place beats). */
  root: RootMove;
  hand: 'left' | 'right' | 'both' | 'none';
  /** Beat time (move + hold, ms), for duration fit. */
  durationMs: number;
}

export interface ScoredSegment { seg: SegmentMeta; score: number; why: string[] }

/** Actions a text asks for (ACTIONS names). */
export function actionsOf(text: string): string[] {
  return ACTIONS.filter((a) => a.re.test(text)).map((a) => a.name);
}

/** Actions done with the arms (a walking recording would drop them). */
const ARM_ACTS = new Set(['wave', 'point', 'guide', 'raise', 'call', 'punch', 'talk', 'argue', 'cheer', 'shake_hands', 'high_five', 'flex', 'swat', 'drink', 'phone', 'throw', 'swing', 'groom', 'peekaboo', 'stretch', 'shrug']);
const LOCO_LABELS = new Set(['walk', 'walk_back', 'walk_side', 'walk-left', 'walk_turn', 'turn', 'run', 'march', 'pace', 'hopscotch']);
/** Segment travels across the floor (needs a step/turn root move to be played whole). */
export function travels(s: SegmentMeta): boolean {
  return s.contact === 'travel' || s.travelM > 0.35 || Math.abs(s.turnDeg) > 45;
}

/** Score one segment for a beat query. Excluded segments return score -Infinity. */
export function scoreSegment(q: BeatQuery, s: SegmentMeta): ScoredSegment {
  const why: string[] = [];
  const moving = q.root !== 'stay' && q.root !== 'hop';
  const acts = actionsOf(q.action);
  const actsPrompt = actionsOf(q.prompt ?? '').filter((a) => !acts.includes(a));
  const actsDetail = actionsOf(q.detail).filter((a) => !acts.includes(a) && !actsPrompt.includes(a));
  // an in-place beat cannot take a travelling segment; a quiet stretch only serves idle-ish beats
  if (!moving && travels(s)) return { seg: s, score: -Infinity, why: ['travels'] };
  if (s.label === 'idle' && !acts.includes('idle') && !acts.includes('look') && acts.length) return { seg: s, score: -Infinity, why: ['idle'] };
  let score = 0;
  const hit = acts.find((a) => ACTIONS.find((x) => x.name === a)!.labels.includes(s.label));
  const hitPrompt = actsPrompt.find((a) => ACTIONS.find((x) => x.name === a)!.labels.includes(s.label));
  const hitDetail = actsDetail.find((a) => ACTIONS.find((x) => x.name === a)!.labels.includes(s.label));
  if (hit) { score += 3; why.push(`action ${hit}`); }
  else if (hitPrompt) { score += 2.2; why.push(`prompt ${hitPrompt}`); }
  else if (hitDetail) { score += 1.5; why.push(`detail ${hitDetail}`); }
  else if (acts.length) score -= 1;
  // token overlap (label, tags, description vs action + detail)
  const qa = new Set(tokens(q.action)), qd = new Set(tokens(q.detail));
  const st = new Set(tokens(`${s.label.replace(/[-_]/g, ' ')} ${s.clipLabel.replace(/[-_]/g, ' ')} ${s.tags.join(' ').replace(/_/g, ' ')} ${s.description}`));
  let ov = 0;
  for (const w of qa) if (st.has(w)) ov += 0.5;
  for (const w of qd) if (st.has(w)) ov += 0.15;
  score += Math.min(1.5, ov);
  // style
  const want = STYLES.filter((x) => x.re.test(q.style)).flatMap((x) => x.styles);
  if (want.length) {
    if (want.includes(s.style) || s.tags.some((t) => want.includes(t))) { score += 1; why.push(`style ${s.style}`); }
    else if (s.style !== 'normal') score -= 0.3;
  } else if (s.style === 'normal') score += 0.3;
  // body parts: overlap of what moves
  if (q.parts.length) {
    const inter = q.parts.filter((p) => s.parts.includes(p)).length;
    const extra = s.parts.filter((p) => !q.parts.includes(p) && p !== 'head').length;
    score += 0.8 * (inter / q.parts.length) - 0.25 * extra;
  }
  // locomotion fit: a travelling beat prefers a travelling segment of the right kind
  if (moving) {
    // walking while doing something else (waving, talking, ...): a plain walk recording would drop the gesture, so
    // the gesture's recording wins and plays on the upper body / one arm over the engine's own walk
    const gesture = acts.some((a) => ARM_ACTS.has(a));
    if (LOCO_LABELS.has(s.label) && travels(s)) {
      if (gesture) { score -= 2.5; why.push('walk would drop the gesture'); }
      else { score += 1; why.push('travels'); }
    }
  }
  // duration fit
  const dur = Math.abs(Math.log(Math.max(300, s.durationMs) / Math.max(500, q.durationMs)));
  score -= 0.4 * dur;
  // prefer complete gestures (rest -> rest) and phrases for gestures
  // a gesture played from a mid-action piece starts or ends half-way (a wave that never comes down): prefer
  // pieces that contain the whole gesture
  if (s.startsRest && s.endsRest) score += 0.25;
  if (!LOCO_LABELS.has(s.label) && s.label !== 'idle') {
    if (!s.startsRest && !s.endsRest) score -= 0.4;
    else if (s.kind === 'phrase' && s.startsRest && s.endsRest) score += 0.25;
  }
  if (s.upperOnly && q.parts.includes('legs')) score -= 0.5;
  // hand fit: a one-handed beat prefers a one-handed recording (either side: the mirror fixes the side)
  if ((q.hand === 'left' || q.hand === 'right') && s.hand === 'both') score -= 0.4;
  return { seg: s, score: Math.round(score * 1000) / 1000, why };
}

export interface ShortlistOptions {
  /** Max candidates (default 6). */
  k?: number;
  /** Minimum score to be offered (default 2.5: an action match plus a little more). */
  minScore?: number;
  /** At most this many candidates from one source clip (default 2). */
  perClip?: number;
  /** Segments to leave out (leakage exclusion in evaluation). */
  exclude?: (s: SegmentMeta) => boolean;
}

/** Ranked candidates for a beat (best first), diverse across clips. */
export function shortlist(q: BeatQuery, segments: SegmentMeta[], opts: ShortlistOptions = {}): ScoredSegment[] {
  const k = opts.k ?? 6, minScore = opts.minScore ?? 2.5, perClip = opts.perClip ?? 2;
  const scored = segments
    .filter((s) => !opts.exclude?.(s))
    .map((s) => scoreSegment(q, s))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score || a.seg.id.localeCompare(b.seg.id));
  const out: ScoredSegment[] = [];
  const per = new Map<string, number>();
  for (const x of scored) {
    const n = per.get(x.seg.clip) ?? 0;
    if (n >= perClip) continue;
    per.set(x.seg.clip, n + 1);
    out.push(x);
    if (out.length >= k) break;
  }
  return out;
}

/** Query for a script beat (plus the character). */
export function beatQuery(bs: BeatScript, phrase: string, character: { emotion?: string; style?: string; adjectives?: string[] } | undefined, root: RootMove, hand: BeatQuery['hand'], promptText = ''): BeatQuery {
  const parts = (Object.keys(bs.body) as BodyPart[]).filter((p) => !isHoldDirection(bs.body[p]));
  const detail = [bs.intent, ...parts.map((p) => bs.body[p]), bs.secondary].join('. ');
  const moveS = Math.max(0.2, bs.endS - bs.startS);
  return {
    action: `${bs.action}. ${phrase}`,
    prompt: promptText,
    detail,
    style: [bs.emotion ?? '', character?.emotion ?? '', character?.style ?? '', ...(character?.adjectives ?? []), promptText].join(' '),
    parts,
    root,
    hand,
    durationMs: Math.round((moveS + Math.max(0, bs.holdS)) * 1000),
  };
}
