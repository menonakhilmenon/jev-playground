// Source clips for the motion library (docs/motionlib.md): every clip of the mocap evaluation (scripts/mocap-selection.ts)
// plus three unused Bandai files that were already downloaded and ~90 more CMU files for categories the evaluation set
// lacks (gestures, emotions, everyday actions, waiting/idle, dances, sports, walk styles, turns).
//
// Raw files: out/mocap-raw/<dir>/<file> (gitignored). New CMU files go to their own directory, out/mocap-raw/cmu2/, and
// are fetched by scripts/motionlib-build.ts --fetch with plain curl from the cgspeed BVH mirror. They are untrusted
// data: only parsed as text by parseBvh (numbers checked for finiteness), never executed.
import { CLIPS, LICENSES, type ClipSpec } from './mocap-selection.js';

export interface LibClipSpec {
  /** Library clip id (stable; the eval clips keep their catalog id). */
  id: string;
  source: 'bandai' | 'cmu';
  /** Directory under out/mocap-raw/. */
  dir: string;
  file: string;
  /** Action label (the segment's default label) and style/emotion tags. */
  label: string;
  style: string;
  description: string;
  /** Extra retrieval words (synonyms, what the motion looks like). */
  tags?: string[];
  /** Performer: Bandai dataset (actor unknown per file) or CMU subject number. Used for leakage exclusion. */
  performer: string;
  startS?: number;
  endS?: number;
  /** In the mocap evaluation catalog (data/mocap/catalog.json): its prompts are scorecard references. */
  inCatalog: boolean;
}

export const CMU_MIRROR = 'https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/master/data';
/** Remote path of a CMU BVH on the mirror: data/<subject, 3 digits>/<file>. */
export function cmuUrl(file: string): string {
  const subj = file.split('_')[0].padStart(3, '0');
  return `${CMU_MIRROR}/${subj}/${file}`;
}

function performerOf(c: ClipSpec): string {
  if (c.source === 'bandai') return c.file.startsWith('dataset-2') ? 'bandai-2' : 'bandai-1';
  return `cmu-${c.file.split('_')[0]}`;
}

const fromCatalog: LibClipSpec[] = CLIPS.map((c) => ({
  id: c.id, source: c.source, dir: c.source, file: c.file, label: c.label, style: c.style, description: c.description,
  performer: performerOf(c), inCatalog: true,
  ...(c.startS !== undefined ? { startS: c.startS } : {}), ...(c.endS !== undefined ? { endS: c.endS } : {}),
}));

const bandaiExtra: LibClipSpec[] = [
  { id: 'bandai_dash_normal', file: 'dataset-1_dash_normal_001.bvh', label: 'run', style: 'normal', description: 'Dashes forward', tags: ['sprint', 'dash'], endS: 6 },
  { id: 'bandai_run_normal', file: 'dataset-1_run_normal_001.bvh', label: 'run', style: 'normal', description: 'Runs forward', tags: ['jog'], endS: 6 },
  { id: 'bandai_walk-back_normal', file: 'dataset-1_walk-back_normal_001.bvh', label: 'walk_back', style: 'normal', description: 'Walks backwards', tags: ['step back', 'backwards'], endS: 6 },
].map((c) => ({ ...c, source: 'bandai' as const, dir: 'bandai', performer: 'bandai-1', inCatalog: false }));

/** [file, label, style, description, tags?, startS?, endS?] */
type Row = [string, string, string, string, string[]?, number?, number?];
const CMU_ROWS: Row[] = [
  // gestures and communication
  ['141_16.bvh', 'wave', 'friendly', 'Wave hello', ['hello', 'greet', 'hi']],
  ['13_26.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave', ['wave', 'signal', 'beckon', 'stop']],
  ['14_24.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave, point', ['wave', 'point', 'signal', 'beckon']],
  ['141_21.bvh', 'shrug', 'normal', 'Shrug', ['dunno', 'I don\'t know', 'confused']],
  ['111_25.bvh', 'shrug', 'normal', 'Shrug', ['dunno', 'confused']],
  ['141_22.bvh', 'high_five', 'happy', 'High five', ['slap hands', 'celebrate']],
  ['141_23.bvh', 'shake_hands', 'friendly', 'Shake hands', ['handshake', 'greet']],
  ['80_01.bvh', 'shake_hands', 'friendly', 'Shaking hands', ['handshake', 'greet']],
  ['141_18.bvh', 'peekaboo', 'happy', 'Peek a boo', ['cover face', 'hide face', 'playful']],
  ['141_26.bvh', 'curtsey', 'graceful', 'Curtsey', ['bow', 'polite']],
  ['111_04.bvh', 'curtsey', 'graceful', 'Curtsey', ['bow', 'polite']],
  ['139_25.bvh', 'give_directions', 'normal', 'Giving directions', ['point', 'gesture', 'show the way', 'explain']],
  ['18_08.bvh', 'talk_gesture', 'normal', 'Conversation: explains with hand gestures', ['explain', 'talk', 'gesture', 'discuss']],
  ['18_10.bvh', 'argue', 'angry', 'Quarrel: angry hand gestures', ['angry', 'gesture', 'shout', 'fight']],
  ['80_48.bvh', 'argue', 'angry', 'Arguing', ['angry', 'gesture', 'shout']],
  ['80_14.bvh', 'talk_gesture', 'normal', 'Teaching', ['explain', 'lecture', 'gesture', 'present']],
  // emotions
  ['79_69.bvh', 'emotion', 'happy', 'Very happy', ['joy', 'cheer', 'celebrate', 'excited']],
  ['80_43.bvh', 'emotion', 'happy', 'Happy', ['joy', 'cheer', 'celebrate', 'excited']],
  ['79_70.bvh', 'laugh', 'happy', 'Laughing', ['laugh', 'giggle', 'funny']],
  ['80_44.bvh', 'laugh', 'happy', 'Laughing', ['laugh', 'giggle', 'funny']],
  ['13_14.bvh', 'laugh', 'happy', 'Laugh', ['laugh', 'giggle', 'funny']],
  ['79_71.bvh', 'emotion', 'sad', 'Sad', ['sorrow', 'mope', 'down', 'depressed']],
  ['79_72.bvh', 'cry', 'sad', 'Crying', ['cry', 'weep', 'sob', 'grief']],
  ['80_45.bvh', 'cry', 'sad', 'Crying', ['cry', 'weep', 'sob', 'grief']],
  ['79_73.bvh', 'emotion', 'scared', 'Scared', ['fear', 'afraid', 'frightened', 'cower']],
  ['79_74.bvh', 'emotion', 'angry', 'Upset', ['angry', 'frustrated', 'mad']],
  ['79_68.bvh', 'emotion', 'cold', 'Cold, shivering', ['shiver', 'freezing', 'hug self', 'rub arms']],
  ['80_41.bvh', 'emotion', 'cold', 'Freezing', ['shiver', 'cold', 'hug self', 'rub arms']],
  ['141_27.bvh', 'mope', 'sad', 'Mope', ['sad', 'dejected', 'sulk']],
  ['111_14.bvh', 'mope', 'sad', 'Mope', ['sad', 'dejected', 'sulk']],
  // waiting / idle / looking around
  ['141_20.bvh', 'idle', 'impatient', 'Waiting', ['wait', 'stand', 'bored', 'impatient', 'weight shift']],
  ['137_28.bvh', 'idle', 'normal', 'Waiting (normal)', ['wait', 'stand', 'weight shift']],
  ['137_19.bvh', 'idle', 'teen', 'Waiting (gangly teen)', ['wait', 'stand', 'bored', 'slouch']],
  ['137_32.bvh', 'idle', 'old', 'Waiting (old man)', ['wait', 'stand', 'elderly', 'frail']],
  ['137_23.bvh', 'idle', 'graceful', 'Waiting (graceful lady)', ['wait', 'stand', 'elegant']],
  ['137_15.bvh', 'idle', 'drunk', 'Waiting (drunk)', ['wait', 'stand', 'sway', 'wobble']],
  ['137_41.bvh', 'idle', 'proud', 'Waiting (strong man)', ['wait', 'stand', 'confident', 'macho']],
  ['137_37.bvh', 'idle', 'confident', 'Waiting (sexy lady)', ['wait', 'stand', 'pose', 'flirty']],
  ['139_02.bvh', 'idle', 'normal', 'Shifting weight', ['stand', 'weight shift', 'fidget']],
  ['139_01.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['139_03.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['140_06.bvh', 'idle', 'normal', 'Idle', ['stand', 'wait', 'breathe']],
  // everyday actions
  ['79_36.bvh', 'phone', 'normal', 'Answering the phone', ['phone', 'call', 'hand to ear']],
  ['79_38.bvh', 'drink', 'normal', 'Drinking water', ['drink', 'sip', 'glass']],
  ['79_41.bvh', 'drink', 'normal', 'Sipping coffee', ['drink', 'sip', 'cup', 'coffee']],
  ['137_26.bvh', 'drink', 'normal', 'Coffee mug', ['drink', 'cup', 'coffee', 'sip']],
  ['79_84.bvh', 'groom', 'normal', 'Combing hair', ['comb', 'hair', 'hand to head']],
  ['79_81.bvh', 'groom', 'normal', 'Brushing teeth', ['brush', 'teeth']],
  ['79_88.bvh', 'swat', 'annoyed', 'Swatting at a fly', ['swat', 'wave off', 'annoyed', 'shoo']],
  ['79_94.bvh', 'flex', 'proud', 'Flexing muscles', ['flex', 'strong', 'show off', 'muscles', 'pose']],
  ['79_31.bvh', 'write_board', 'normal', 'Writing on a chalkboard', ['write', 'draw', 'reach']],
  ['79_28.bvh', 'put_on_hat', 'normal', 'Putting on a ball cap', ['hat', 'cap', 'hand to head']],
  ['80_06.bvh', 'pay', 'normal', 'Paying for something', ['hand over', 'give', 'reach']],
  ['137_27.bvh', 'pick_up', 'normal', 'Pick up (normal)', ['pick up', 'bend', 'reach down', 'grab']],
  ['141_13.bvh', 'stretch', 'tired', 'Stretch and yawn', ['yawn', 'stretch', 'sleepy', 'arms up']],
  ['141_10.bvh', 'throw_catch', 'normal', 'Toss and catch', ['toss', 'catch', 'throw']],
  // dance
  ['141_12.bvh', 'dance', 'happy', 'Dance, twist', ['twist', 'groove', 'party']],
  ['143_35.bvh', 'dance', 'happy', 'Macarena dance', ['macarena', 'party', 'groove']],
  ['93_03.bvh', 'dance', 'happy', 'Charleston', ['charleston', 'swing dance', 'kick']],
  ['05_02.bvh', 'dance', 'graceful', 'Modern dance', ['ballet', 'modern', 'spin', 'arms']],
  // sports
  ['124_01.bvh', 'throw', 'normal', 'Baseball pitch', ['pitch', 'throw', 'baseball']],
  ['124_03.bvh', 'basketball', 'normal', 'Basketball shoot', ['shoot', 'basketball', 'throw up']],
  ['124_07.bvh', 'swing_bat', 'normal', 'Baseball swing', ['bat', 'swing', 'baseball', 'hit']],
  ['124_09.bvh', 'throw', 'normal', 'Frisbee throw', ['frisbee', 'throw', 'toss']],
  ['124_12.bvh', 'throw', 'normal', 'Underhand toss', ['toss', 'throw', 'underhand']],
  ['13_17.bvh', 'box', 'aggressive', 'Boxing', ['punch', 'fight', 'jab', 'boxing']],
  ['141_14.bvh', 'punch', 'aggressive', 'Punch and kick', ['punch', 'kick', 'fight', 'martial arts']],
  ['63_01.bvh', 'golf', 'normal', 'Golf swing', ['golf', 'swing', 'putt']],
  // locomotion styles, turns, sideways/backwards
  ['142_06.bvh', 'walk', 'happy', 'Stylized walk: elated', ['bouncy', 'joy', 'excited'], 1, 7],
  ['142_15.bvh', 'walk', 'sad', 'Stylized walk: sad', ['slow', 'heavy', 'dejected'], 1, 7],
  ['142_16.bvh', 'walk', 'scared', 'Stylized walk: scared', ['nervous', 'afraid', 'tiptoe'], 1, 7],
  ['142_04.bvh', 'walk', 'cool', 'Stylized walk: cool', ['swagger', 'confident', 'strut'], 1, 7],
  ['142_14.bvh', 'walk', 'rushed', 'Stylized walk: rushed', ['hurry', 'fast', 'brisk'], 1, 7],
  ['142_07.bvh', 'walk', 'old', 'Stylized walk: elderly man', ['elderly', 'frail', 'slow', 'shuffle'], 1, 7],
  ['142_13.bvh', 'walk', 'relaxed', 'Stylized walk: relaxed', ['casual', 'stroll', 'calm'], 1, 7],
  ['142_01.bvh', 'walk', 'childish', 'Stylized walk: childish', ['playful', 'skip', 'kid'], 1, 7],
  ['142_22.bvh', 'walk', 'sneaky', 'Stylized walk: sneaky', ['sneak', 'tiptoe', 'creep', 'stealth'], 1, 7],
  ['137_33.bvh', 'walk', 'old', 'Walk (old man)', ['elderly', 'frail', 'slow', 'shuffle'], 0, 7],
  ['137_24.bvh', 'walk', 'graceful', 'Walk (graceful lady)', ['elegant', 'graceful'], 0, 7],
  ['137_42.bvh', 'walk', 'proud', 'Walk (strong man)', ['macho', 'swagger', 'confident'], 0, 7],
  ['141_25.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  ['143_39.bvh', 'walk_back', 'normal', 'Walk backwards', ['backwards', 'step back', 'retreat'], 0, 7],
  ['143_40.bvh', 'walk_side', 'normal', 'Walk sideways', ['sidestep', 'side step', 'shuffle'], 0, 7],
  ['69_20.bvh', 'walk_turn', 'normal', 'Walk forward, 90 degree right turn', ['turn right', 'walk']],
  ['69_24.bvh', 'walk_turn', 'normal', 'Walk forward, 90 degree left turn', ['turn left', 'walk']],
  ['69_16.bvh', 'turn', 'normal', 'Turn in place', ['turn around', 'rotate', 'spin'], 0, 10],
  ['69_18.bvh', 'turn', 'normal', 'Turn in place (opposite direction)', ['turn around', 'rotate', 'spin'], 0, 10],
  ['143_31.bvh', 'hopscotch', 'happy', 'Hopscotch', ['hop', 'jump', 'play']],
  ['143_41.bvh', 'walk', 'sneaky', 'Sneak', ['sneak', 'tiptoe', 'creep', 'stealth'], 0, 7],
  ['143_29.bvh', 'pace', 'nervous', 'Pacing', ['pace', 'walk back and forth', 'anxious'], 0, 10],
  // sitting / getting up
  ['141_17.bvh', 'sit', 'normal', 'Sit on stool', ['sit down', 'stand up', 'seat']],
  ['111_09.bvh', 'stand_up', 'normal', 'Get up from chair', ['stand up', 'rise', 'get up']],
  // jumps
  ['141_05.bvh', 'jump', 'normal', 'Jump sideways', ['hop', 'leap'], 0, 8],
  ['118_10.bvh', 'jump', 'normal', 'Jumping', ['hop', 'leap', 'bounce'], 0, 8],
];

const cmuExtra: LibClipSpec[] = CMU_ROWS.map(([file, label, style, description, tags, startS, endS]) => ({
  id: `cmu_${file.replace('.bvh', '')}_${label}`,
  source: 'cmu', dir: 'cmu2', file, label, style, description, performer: `cmu-${file.split('_')[0]}`, inCatalog: false,
  ...(tags ? { tags } : {}), ...(startS !== undefined ? { startS } : {}), ...(endS !== undefined ? { endS } : {}),
}));

export const LIB_CLIPS: LibClipSpec[] = [...fromCatalog, ...bandaiExtra, ...cmuExtra];
export { LICENSES };
