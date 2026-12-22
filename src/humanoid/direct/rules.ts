// System 0 baseline: keyword rules from beat phrase (+ emotion) to per-part poses. No network, confidence 1.
import type { BeatDecision, BeatEasing, BeatPlan, BodyPart, Hold, RootMove, SequenceDecision, Tempo } from '../types.js';
import { BODY_PARTS } from '../types.js';
import { buildOptionSets, defaultPose, SLOT_DEFAULTS, type OptionSets, type PoseOption } from './options.js';
import type { HumanoidDirector } from './director.js';
import { resolveMask } from './mask.js';
import { rulesSteps, rulesTurnDeg } from './locomotion.js';

interface Draft {
  poses: Record<BodyPart, string>;
  root: RootMove;
  tempo: Tempo;
  easing: BeatEasing;
  hold: Hold;
  energetic: boolean;
  /** Arm side(s) a manual gesture rule used (setArm), merged across rules. */
  hand?: Side;
}

type Side = 'left' | 'right' | 'both';

/** Which arm(s) a phrase refers to. Default: right. */
export function armSide(text: string, dflt: Side = 'right'): Side {
  if (/\bboth\b|\btwo hands\b|\bhands\b|\barms\b/.test(text)) return 'both';
  const l = /\bleft\b/.test(text);
  const r = /\bright\b/.test(text);
  if (l && !r) return 'left';
  if (r && !l) return 'right';
  return dflt;
}

function setArm(d: Draft, side: Side, pose: string) {
  if (side === 'left' || side === 'both') d.poses.left_arm = pose;
  if (side === 'right' || side === 'both') d.poses.right_arm = pose;
  d.hand = !d.hand || d.hand === side ? side : 'both';
}

type Rule = [RegExp, (d: Draft, t: string) => void];

// Applied in order; later rules overwrite earlier ones for the same part.
const RULES: Rule[] = [
  // ---- emotions (broad, so first; specific actions below override) ----
  [/\b(tired|exhausted|sleepy|weary|drained|yawn\w*)\b/, (d) => { d.poses.spine = 'slump'; d.poses.head = 'look_down'; d.tempo = 'slow'; }],
  [/\b(sad|upset|depressed|defeated|disappointed|sigh\w*|gloomy|dejected)\b/, (d) => { d.poses.spine = 'slump'; d.poses.head = 'look_down'; d.tempo = 'slow'; }],
  [/\b(nervous|anxious|scared|afraid|worried|shy|timid)\b/, (d) => { d.poses.head = 'look_down'; d.poses.spine = 'slump'; d.poses.left_arm = 'cross_chest'; }],
  [/\b(angry|mad|furious|annoyed|frustrated|stomp\w*)\b/, (d) => { d.poses.spine = 'lean_forward'; d.tempo = 'snappy'; d.energetic = true; }],
  [/\b(proud|confident|heroic|triumphant|strong)\b/, (d) => { d.poses.spine = 'proud_chest'; d.poses.head = 'look_up'; }],
  [/\b(excited|joy\w*|happy|thrilled|ecstatic|overjoyed|elated)\b/, (d) => { d.poses.right_arm = 'fist_pump'; d.tempo = 'snappy'; d.energetic = true; }],
  [/\b(surprised|startled|shocked|gasp\w*)\b/, (d) => { d.poses.spine = 'lean_back'; d.poses.head = 'look_up'; d.tempo = 'snappy'; d.easing = 'ease_out'; }],
  [/\b(curious|confused|puzzled|wonder\w*)\b/, (d) => { d.poses.head = 'tilt_left'; }],

  // ---- head ----
  [/\blook\w* up\b|\bsky\b|\bstars\b|\bceiling\b/, (d) => { d.poses.head = 'look_up'; }],
  [/\blook\w* down\b|\bfloor\b|\bground\b|\bfeet\b(?! (?:still|planted))/, (d) => { d.poses.head = 'look_down'; }],
  [/\blook\w* (?:to the )?left\b/, (d) => { d.poses.head = 'look_left'; }],
  [/\blook\w* (?:to the )?right\b/, (d) => { d.poses.head = 'look_right'; }],
  [/\blook\w* around\b|\bsearch\w*\b|\bscan\w*\b/, (d) => { d.poses.head = 'look_left'; }],
  [/\btilt\w*\b/, (d, t) => { d.poses.head = /\bright\b/.test(t) ? 'tilt_right' : 'tilt_left'; }],
  [/\bnod\w*\b|\bagree\w*\b|\byes\b/, (d) => { d.poses.head = 'nod'; }],
  [/\bshak\w* (?:\w+ )?head\b|\bdisagree\w*\b|\bno\b/, (d) => { d.poses.head = 'shake'; }],

  // ---- spine ----
  [/\bbow\w*\b/, (d) => { d.poses.spine = 'bow'; d.poses.head = 'look_down'; }],
  [/\blean\w* (?:\w+ )?forward\b|\bpeer\w*\b/, (d) => { d.poses.spine = 'lean_forward'; }],
  [/\blean\w* (?:\w+ )?back\b|\blaugh\w*\b/, (d) => { d.poses.spine = 'lean_back'; }],
  [/\bslump\w*\b|\bslouch\w*\b/, (d) => { d.poses.spine = 'slump'; }],
  [/\btwist\w*\b/, (d, t) => { d.poses.spine = /\bright\b/.test(t) ? 'twist_right' : 'twist_left'; }],
  [/\bside bend\b|\bbends? (?:to the )?(?:left|right|sideways)\b/, (d, t) => { d.poses.spine = /\bright\b/.test(t) ? 'side_bend_right' : 'side_bend_left'; }],
  [/\bchest out\b|\bflex\w*\b|\bpuff\w*\b/, (d) => { d.poses.spine = 'proud_chest'; }],

  // ---- arms ----
  [/\bwav\w*\b|\bhello\b|\bhi\b|\bgreet\w*\b|\bgoodbye\b|\bbye\b/, (d, t) => { setArm(d, armSide(t), 'wave'); }],
  // a point names its direction (docs/point.md): behind -> point_back, to the left / right / side -> point_side
  [/\bpoint\w*\b/, (d, t) => {
    const pose = /\bbehind\b|\bbackwards?\b|\bpoint\w* back\b|\bover (?:\w+ )?shoulder\b/.test(t) ? 'point_back'
      : /\bto (?:[\w'’]+ ){0,2}(?:left|right|side)\b|\b(?:left|right)wards?\b|\bsideways\b|\bpoint\w* (?:left|right)\b/.test(t) ? 'point_side'
        : 'point_forward';
    setArm(d, armSide(t) === 'both' ? 'right' : armSide(t), pose);
  }],
  [/\breach\w*(?! up)\b|\bgrab\w*\b|\bpick\w* up\b|\bpicks?\b|\bshak\w* hands\b|\bhandshake\b|\boffer\w*\b/, (d, t) => { setArm(d, armSide(t) === 'both' ? 'right' : armSide(t), 'reach_forward'); }],
  [/\bhands? on (?:\w+ )?hips?\b|\bakimbo\b/, (d, t) => { setArm(d, /\bhands\b/.test(t) || /akimbo/.test(t) ? 'both' : armSide(t), 'hand_on_hip'); }],
  [/\bcross\w* (?:\w+ )?arms\b|\barms crossed\b|\bfold\w* (?:\w+ )?arms\b/, (d) => { setArm(d, 'both', 'cross_chest'); }],
  [/\bhand on (?:\w+ )?(?:heart|chest)\b/, (d, t) => { setArm(d, armSide(t), 'cross_chest'); }],
  [/\bfacepalm\w*\b|\bhand (?:on|to) (?:\w+ )?forehead\b|\bheadache\b/, (d, t) => { setArm(d, armSide(t), 'hand_to_forehead'); d.poses.head = 'look_down'; }],
  [/\bcover\w* (?:\w+ )?mouth\b|\bhand (?:over|to|on) (?:\w+ )?mouth\b|\byawn\w*\b|\bgasp\w*\b|\boops\b|\bblow\w* (?:\w+ )?kiss\b/, (d, t) => { setArm(d, armSide(t), 'hand_to_mouth'); }],
  [/\bchin\b|\bponder\w*\b/, (d, t) => { setArm(d, armSide(t), 'hand_on_chin'); d.poses.head = /\bleft\b/.test(t) ? 'tilt_left' : 'tilt_right'; }],
  [/\bscratch\w* (?:\w+ )?head\b|\bpuzzl\w*\b/, (d, t) => { setArm(d, armSide(t), 'scratch_head'); d.poses.head = 'tilt_right'; }],
  [/\bcover\w* (?:\w+ )?face\b|\bhid\w* (?:\w+ )?face\b|\bcr(?:y|ies|ying)\b|\bsob\w*\b/, (d, t) => { setArm(d, armSide(t), 'cover_face'); }],
  [/\bfist ?pump\w*\b|\bpump\w* (?:\w+ )?fists?\b|\bcelebrat\w*\b|\bcheer\w*\b|\bvictory\b|\bwin\w*\b|\bscor\w*\b|\bgoal\b/, (d, t) => { setArm(d, armSide(t), 'fist_pump'); d.tempo = 'snappy'; d.energetic = true; }],
  [/\bshrug\w*\b|\bdon'?t know\b|\bdunno\b/, (d) => { setArm(d, 'both', 'shrug'); }],
  [/\bsalut\w*\b/, (d, t) => { setArm(d, armSide(t), 'salute'); d.poses.spine = 'proud_chest'; }],
  [/\bbeckon\w*\b|\bcome here\b|\bcall\w* (?:\w+ )?over\b/, (d, t) => { setArm(d, armSide(t), 'beckon'); }],
  [/\braise\w*\b|\bhands? up\b|\barms? up\b|\boverhead\b|\breach\w* up\b|\bstretch\w*\b/, (d, t) => {
    // "raises a hand to the mouth / forehead": the raise is the way to a face touch an earlier rule already set
    if (!/\bstretch|\bhands up\b|\barms up\b|\boverhead\b/.test(t) && /\bto (?:\w+ ){0,2}(?:mouth|lips|chin|jaw|face|forehead|brow|ear|head|temple)s?\b/.test(t)) return;
    setArm(d, /\bstretch|\bhands up\b|\barms up\b/.test(t) ? 'both' : armSide(t), 'raise_overhead');
  }],
  [/\barms? out\b|\bspread\w* (?:\w+ )?arms\b|\bbalanc\w*\b|\bairplane\b|\bt-pose\b/, (d) => { setArm(d, 'both', 'arm_out_side'); }],
  [/\bhand to (?:\w+ )?ear\b|\blisten\w*\b|\bcan'?t hear\b/, (d, t) => { setArm(d, armSide(t), 'hand_to_ear'); d.poses.head = 'tilt_right'; }],
  [/\bclap\w*\b|\bapplau\w*\b/, (d) => { setArm(d, 'both', 'clap'); }],

  // ---- legs / root ----
  [/\bstand\w* up\b|\bgets? up\b|\brises?\b/, (d) => { d.poses.legs = 'stand'; }],
  [/\bwide stance\b|\bfeet apart\b|\bready\b|\bbrac\w*\b/, (d) => { d.poses.legs = 'stand_wide'; }],
  [/\bwalk\w*\b|\bsteps? forward\b|\bstep\w*\b|\bapproach\w*\b/, (d, t) => {
    d.poses.legs = /\bleft\b/.test(t) ? 'step_left_forward' : 'step_right_forward';
    d.root = 'step_forward';
    if (/\bwalk/.test(t)) { d.poses.left_arm = 'swing_forward'; d.poses.right_arm = 'swing_back'; }
  }],
  [/\bsteps? back\w*\b|\bbacks? (?:up|away)\b|\bretreat\w*\b/, (d) => { d.poses.legs = 'stand'; d.root = 'step_back'; }],
  [/\bsteps? (?:\w+ )?(?:to the |to one )?side\w*\b|\bsidesteps?\b|\bside-?steps?\b/, (d) => { d.poses.legs = 'stand'; d.root = 'step_right'; }],
  [/\bsteps? (?:to the )?left\b|\bsidesteps? left\b/, (d) => { d.poses.legs = 'stand'; d.root = 'step_left'; }],
  [/\bsteps? (?:to the )?right\b|\bsidesteps? right\b/, (d) => { d.poses.legs = 'stand'; d.root = 'step_right'; }],
  [/\bturn\w* (?:\w+ ){0,2}(?:left|around)\b|\bspin\w*\b/, (d) => { d.root = 'turn_left'; }],
  [/\bturn\w* (?:\w+ ){0,2}right\b/, (d) => { d.root = 'turn_right'; }],
  [/\bsit\w*\b|\bsat\b|\bchair\b|\bseat\w*\b/, (d) => { d.poses.legs = 'sit'; }],
  [/\bkneel\w*\b|\bknelt\b|\bone knee\b|\bpropos\w*\b/, (d, t) => { d.poses.legs = /\bright\b/.test(t) ? 'kneel_right' : 'kneel_left'; }],
  [/\bsquat\w*\b/, (d) => { d.poses.legs = 'squat'; }],
  [/\bcrouch\w*\b|\bduck\w*\b|\bpick\w* up\b|\bhid(?:e|es|ing)\b(?! (?:\w+ )?face)/, (d) => { d.poses.legs = 'crouch'; }],
  [/\bpick\w* up\b/, (d) => { d.poses.spine = 'lean_forward'; d.poses.head = 'look_down'; }],
  [/\blung\w*\b/, (d, t) => { d.poses.legs = /\bleft\b/.test(t) ? 'lunge_left' : 'lunge_right'; }],
  [/\btiptoe\w*\b|\bsneak\w*\b|\btip-toe\w*\b/, (d) => { d.poses.legs = 'tiptoe'; d.tempo = 'slow'; }],
  [/\bkick\w*\b/, (d) => { d.poses.legs = 'kick_right'; d.tempo = 'snappy'; d.energetic = true; }],
  [/\bmarch\w*\b/, (d) => { d.poses.legs = 'march'; d.poses.left_arm = 'swing_forward'; d.poses.right_arm = 'swing_back'; }],
  [/\bjump\w*\b|\bleap\w*\b|\bhop\w*\b|\bjoy\w*\b/, (d) => {
    d.poses.legs = 'jump_tuck';
    d.root = 'hop';
    if (d.poses.right_arm === 'rest') d.poses.right_arm = 'fist_pump';
    d.tempo = 'snappy';
    d.energetic = true;
  }],

  // ---- constraints and timing (last, they win) ----
  [/\bwithout moving (?:\w+ )?feet\b|\bfeet (?:still|planted)\b|\bin place\b|\bstay\w* put\b/, (d) => {
    d.root = 'stay';
    if (/^step_/.test(d.poses.legs)) d.poses.legs = 'stand';
  }],
  [/\bslow\w*\b|\bcareful\w*\b|\bgentl\w*\b|\bcalm\w*\b|\bsolemn\w*\b|\bgradual\w*\b/, (d) => { d.tempo = 'slow'; d.energetic = false; }],
  [/\bquick\w*\b|\bfast\b|\bsudden\w*\b|\brapid\w*\b|\bsnap\w*\b/, (d) => { d.tempo = 'snappy'; }],
  [/\bhold\w*\b|\bpaus\w*\b|\bfor a (?:moment|second|while)\b|\bfreez\w*\b|\bpos(?:e|es|ing)\b/, (d) => { d.hold = 'long'; }],
  [/\brobot\w*\b|\bmechanical\w*\b/, (d) => { d.easing = 'linear'; }],
];

function sanitize(d: Draft, sets: OptionSets): Record<BodyPart, string> {
  const out = {} as Record<BodyPart, string>;
  for (const p of BODY_PARTS) out[p] = sets[p].some((o) => o.value === d.poses[p]) ? d.poses[p] : defaultPose(sets, p);
  return out;
}

/** Pure: keyword rules for one beat. Unknown pose names (not in the library) fall back to the part's default. */
export function rulesBeatDecision(text: string, beatIndex: number, sets: OptionSets): BeatDecision {
  const t = text.toLowerCase();
  const d: Draft = {
    poses: Object.fromEntries(BODY_PARTS.map((p) => [p, defaultPose(sets, p)])) as Record<BodyPart, string>,
    ...SLOT_DEFAULTS,
    energetic: false,
  };
  for (const [re, fn] of RULES) if (re.test(t)) fn(d, t);
  if (d.easing === SLOT_DEFAULTS.easing && d.energetic && d.tempo === 'snappy') d.easing = 'anticipate_overshoot';
  const poses = sanitize(d, sets);
  // Mask: a part is involved when some rule moved it off its resting pose (or the phrase names it); same System 0
  // consistency rules as the model directors. The gesturing hand comes from the arm rules (default side: right).
  const pMoves = Object.fromEntries(BODY_PARTS.map((p) => [p, poses[p] !== defaultPose(sets, p) ? 1 : 0])) as Record<BodyPart, number>;
  const m = resolveMask(t, d.root, { pMoves, hand: d.hand ?? 'none' });
  // root motion amount from keywords ("takes a step" -> 1, "walks across the room" -> 8, "turns around" -> 180)
  const amount = d.root.startsWith('step_') ? { steps: rulesSteps(t) } : d.root.startsWith('turn_') ? { turnDeg: rulesTurnDeg(t) } : {};
  return {
    beatIndex,
    poses,
    root: d.root,
    ...amount,
    tempo: d.tempo,
    easing: d.easing,
    hold: d.hold,
    confidence: 1,
    probabilities: {},
    active: m.active,
    hand: m.hand,
  };
}

export class HumanoidRulesProvider implements HumanoidDirector {
  name = 'rules';

  decideSync(plan: BeatPlan, poses: PoseOption[]): SequenceDecision {
    const t0 = performance.now();
    const sets = buildOptionSets(poses);
    const beats = plan.beats.map((b) => rulesBeatDecision(`${b.phrase} ${b.emotion ?? ''}`, b.index, sets));
    // A trailing beat gets a long hold so the sequence ends on a readable pose.
    if (beats.length) {
      const last = beats[beats.length - 1];
      if (last.hold === 'short') last.hold = 'long';
    }
    return {
      prompt: plan.prompt,
      plan,
      beats,
      source: 'rules',
      confidence: 1,
      latencyMs: performance.now() - t0,
      costUsd: 0,
      inputTokens: 0,
    };
  }

  async decide(plan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    return this.decideSync(plan, poses);
  }
}
