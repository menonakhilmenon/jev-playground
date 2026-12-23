// Catalog of named / signature moves the anchor knows by id (docs/anchor.md). Each has a seeded, hand-reviewed move
// card in data/anchor/cards/<id>.json; prompts naming a move outside the catalog get an LLM-written card on demand.
// The keyword matcher is a prefilter and the fallback when the Decisions API is unavailable; the decision model makes
// the call (detect.ts). Pure, browser-safe.
import type { MoveClass } from './types.js';

export interface CatalogMove {
  id: string;
  name: string;
  class: MoveClass;
  /** Prompt patterns that name this move (case-insensitive). Specific enough not to fire on generic actions. */
  patterns: RegExp[];
  /** One-line hint for the decision model's choice list. */
  hint: string;
  /** Prompts that use the move's words for something else: never this move (keyword or model). */
  excludes?: RegExp;
}

export const MOVE_CATALOG: CatalogMove[] = [
  { id: 'gangnam_style', name: 'Gangnam Style', class: 'dance', patterns: [/gang\s*nam/i, /\bhorse[- ]riding dance\b/i, /\bpsy\b/i], hint: 'PSY horse-riding dance: crossed wrists like reins, galloping hop, lasso arm' },
  { id: 'ymca', name: 'YMCA', class: 'dance', patterns: [/\by\.?\s*m\.?\s*c\.?\s*a\b/i], hint: 'Village People: arms spell Y (straight-arm V overhead), M (hands on the head, elbows out), C (both arms curved to one side), A (fingertips touching overhead), twice with claps on the beat between' },
  { id: 'macarena', name: 'Macarena', class: 'dance', patterns: [/macarena/i], hint: 'arm-by-arm sequence: palms down, palms up, hands to shoulders, head, hips, hip swivel' },
  { id: 'floss', name: 'The Floss', class: 'dance', patterns: [/\bfloss(ing)?\b/i], hint: 'straight arms swing side to side in front of and behind the hips while the hips swing the other way' },
  { id: 'dab', name: 'The Dab', class: 'dance', patterns: [/\bdab(bing|s)?\b/i], hint: 'face buried in the crook of one bent elbow, the other arm extended straight up and out' },
  { id: 'the_twist', name: 'The Twist', class: 'dance', patterns: [/\b(the|do (a|the)) twist\b/i, /\btwist dance\b/i, /\btwist(ing)? (again|and shout)\b/i, /chubby checker/i], hint: 'Chubby Checker: knees bent, hips and feet swivel one way while the shoulders and arms twist the other' },
  { id: 'moonwalk', name: 'Moonwalk', class: 'dance', patterns: [/moon\s*walk/i, /\bbackslide\b/i], hint: 'Michael Jackson backslide: glides backward while appearing to walk forward, heel up then slides' },
  { id: 'disco_point', name: 'Disco point', class: 'dance', patterns: [/disco/i, /saturday night fever/i, /\btravolta\b/i], hint: 'Saturday Night Fever: right arm points diagonally up across the body, then down to the opposite hip' },
  { id: 'chicken_dance', name: 'The Chicken Dance', class: 'dance', patterns: [/chicken dance/i, /chicken (wing|flap)/i, /\bbirdie dance\b/i], hint: 'beak hands, flapping bent-elbow wings, squat and wiggle, clap' },
  { id: 'salute', name: 'Military salute', class: 'gesture', patterns: [/\bsalut(e|es|ing)\b/i], hint: 'right hand flat, fingertips to the brow above the right eye, upper arm out to the side, standing at attention' },
  { id: 'superhero_landing', name: 'Superhero landing', class: 'iconic_pose', patterns: [/super\s*hero landing/i, /\bthree[- ]point landing\b/i, /\bhero landing\b/i], hint: 'drops to one knee from a jump, one fist on the ground, other arm back, head up' },
  { id: 'thinker', name: 'The Thinker', class: 'iconic_pose', patterns: [/\bthinker\b/i, /\brodin\b/i, /\ble penseur\b/i], hint: "Rodin's Thinker sculpture: SEATED, chin on the back of the right hand, right elbow on the left thigh, hunched forward" },
  { id: 'thinking_pose', name: 'Thinking pose', class: 'gesture', patterns: [/thinking pose/i, /\bhand on (the |his |her |their )?chin\b/i, /\bchin (in|on) (the |his |her |their )?hand\b/i, /\bponder(s|ing)?\b/i], hint: 'standing, one hand on the chin, the other forearm across the waist propping that elbow, head tilted' },
  { id: 'facepalm', name: 'Facepalm', class: 'gesture', patterns: [/face\s*-?\s*palm/i, /\bhead in (his|her|their|the) hands?\b/i], hint: 'one palm covering the face/forehead, head dropping into it' },
  { id: 'air_guitar', name: 'Air guitar', class: 'celebration', patterns: [/air[- ]guitar/i], hint: 'left hand fretting high on an imaginary neck, right hand strumming at the hip, lean back, head bang' },
  { id: 'jumping_jacks', name: 'Jumping jacks', class: 'sports', patterns: [/jumping[- ]jacks?/i, /star jumps?/i], hint: 'jump feet apart with arms overhead, jump feet together with arms at the sides, repeated' },
  { id: 'victory_v', name: 'Victory V', class: 'celebration', patterns: [/\bvictory\b/i, /\bv for victory\b/i, /\btouchdown (pose|celebration|arms)\b/i], hint: 'both arms raised straight up and out in a wide V above the head' },
  { id: 'bow_flourish', name: 'Bow with a flourish', class: 'gesture', patterns: [/\bbow\w* with (a )?flourish/i, /\bflourish(ed|ing)? bow\b/i, /\bcourtly bow\b/i, /\btheatrical bow\b/i, /\breverence\b/i], hint: 'courtly bow: one arm sweeps across the waist, the other out to the side, one foot back, bend from the hips' },
  { id: 'cheerleader_jump', name: 'Cheerleader jump', class: 'sports', patterns: [/cheer\s*leader/i, /\btoe[- ]touch\b/i, /\bherkie\b/i, /\bspread[- ]eagle jump\b/i], hint: 'jump with legs split wide to the sides and arms in a high V or reaching toward the toes' },
  { id: 'robot_dance', name: 'The Robot', class: 'dance', patterns: [/\brobot\b/i, /\brobotic dance\b/i], hint: 'stiff, jerky isolated moves: arms bent 90 degrees, forearms move in sharp stops, head ticks',
    // a robot WALK is a march, not the dance (robot.ts stages it; the card made the script write four on-the-spot dance beats)
    excludes: /\b(?:walk|march|strid|stroll|strut)\w*\b(?![^.]*\bdanc)/i },
  { id: 'shrug', name: 'Shrug', class: 'gesture', patterns: [/\bshrug\w*/i], hint: 'shoulders up, palms turned up and out at hip height, head tilted, "I don\'t know"' },
  { id: 'lightning_bolt', name: 'Lightning bolt', class: 'celebration', patterns: [/lightning bolt/i, /usain bolt/i, /\bto di world\b/i], hint: 'Usain Bolt: leans back, left arm points diagonally up to the sky, right arm bent back, archer-like' },
  { id: 'muscle_flex', name: 'Double biceps flex', class: 'celebration', patterns: [/\bflex(es|ing)? (the |his |her |their )?(muscles?|biceps?|arms?)\b/i, /\bdouble biceps\b/i, /\bbodybuilder pose\b/i, /\bstrongman pose\b/i], hint: 'both upper arms out to the sides at shoulder height, forearms up, fists clenched, biceps flexed' },
];

export const CATALOG_IDS = MOVE_CATALOG.map((m) => m.id);
export const catalogMove = (id: string) => MOVE_CATALOG.find((m) => m.id === id);

/** First catalog move whose pattern matches the prompt (the prefilter / API-failure fallback). Pure. */
export function keywordDetect(prompt: string): CatalogMove | undefined {
  return MOVE_CATALOG.find((m) => m.patterns.some((re) => re.test(prompt)) && !m.excludes?.test(prompt));
}

/** The catalog move `id` is ruled out for this prompt (CatalogMove.excludes). */
export function excludedMove(id: string, prompt: string): boolean {
  return !!MOVE_CATALOG.find((m) => m.id === id)?.excludes?.test(prompt);
}

/** Filename-safe slug for an uncatalogued move name ("The Worm" -> "the_worm"). Pure. */
export function slugify(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'move';
}
