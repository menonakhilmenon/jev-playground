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

const cmuRow = (dir: string) => ([file, label, style, description, tags, startS, endS]: Row): LibClipSpec => ({
  id: `cmu_${file.replace('.bvh', '')}_${label}`,
  source: 'cmu', dir, file, label, style, description, performer: `cmu-${file.split('_')[0]}`, inCatalog: false,
  ...(tags ? { tags } : {}), ...(startS !== undefined ? { startS } : {}), ...(endS !== undefined ? { endS } : {}),
});
const cmuExtra: LibClipSpec[] = CMU_ROWS.map(cmuRow('cmu2'));

/** The library before the sources2 pass (174 takes): kept so the old build can be reproduced. */
export const LIB_CLIPS_V1: LibClipSpec[] = [...fromCatalog, ...bandaiExtra, ...cmuExtra];

// ---------------------------------------------------------------------------------------------------------------
// sources2 (docs/motionlib.md "Library v2"): acting coverage from the full CMU set (out/mocap-raw/cmu3/) and the rest
// of Bandai Namco Dataset 2 (out/mocap-raw/bandai2/). Fetched by motionlib-build --fetch; untrusted text, parsed only.
// ---------------------------------------------------------------------------------------------------------------
const CMU_ROWS_2: Row[] = [
  // ---- sources2 (2026-12-19): acting coverage — waves, signals and pointing, reaching, talking, idles, styled walks ----
  // waves and greetings
  ['111_37.bvh', 'wave', 'friendly', 'Wave', ['hello', 'greet', 'hi', 'bye']],
  ['113_27.bvh', 'wave', 'friendly', 'Wave', ['hello', 'greet', 'hi', 'bye']],
  ['13_27.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave, point', ['wave', 'point', 'signal', 'beckon', 'come here']],
  ['13_28.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave, point', ['wave', 'point', 'signal', 'beckon', 'come here']],
  ['14_25.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave, point', ['wave', 'point', 'signal', 'beckon', 'stop']],
  ['14_26.bvh', 'direct_traffic', 'normal', 'Direct traffic, wave, point', ['wave', 'point', 'signal', 'beckon', 'stop']],
  ['141_24.bvh', 'high_five', 'happy', 'Around the world high five, low five', ['slap hands', 'celebrate', 'raise hand']],
  ['141_28.bvh', 'high_five', 'happy', 'Slap hands, throw it back', ['slap hands', 'celebrate']],
  ['79_06.bvh', 'shake_hands', 'friendly', 'Hand shake', ['handshake', 'greet']],
  ['80_73.bvh', 'shake_hands', 'friendly', 'Shaking hands', ['handshake', 'greet']],
  ['111_02.bvh', 'bow', 'polite', 'Bow', ['bow', 'polite', 'respect']],
  ['113_03.bvh', 'curtsey', 'graceful', 'Curtsey', ['bow', 'polite']],
  // referee / hand signals: arms raised, pointing, held signals
  ['26_02.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['27_02.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['27_06.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['28_01.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['28_05.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['29_02.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['29_07.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['30_01.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['30_07.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['31_01.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['31_05.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['32_03.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['32_07.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['40_12.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['41_10.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['41_11.bvh', 'signal', 'normal', 'Basketball referee signals', ['referee', 'point', 'raise arm', 'arms up', 'signal', 'gesture']],
  ['15_08.bvh', 'signal', 'normal', 'Hand signals: revolve forearms', ['signal', 'gesture', 'roll arms']],
  ['22_21.bvh', 'point', 'angry', 'Conversation: pounds a stool, points at someone', ['point', 'accuse', 'angry', 'gesture']],
  ['23_21.bvh', 'point', 'angry', 'Conversation: pounds a stool, points at someone', ['point', 'accuse', 'angry', 'gesture']],
  ['120_04.bvh', 'conduct', 'happy', 'Conducting an orchestra', ['conduct', 'wave arms', 'gesture', 'music']],
  ['120_03.bvh', 'conduct', 'playful', 'Casting a spell', ['magic', 'point', 'wave arms', 'gesture']],
  ['120_15.bvh', 'emotion', 'surprised', 'Surprised', ['surprise', 'shock', 'startle', 'gasp']],
  ['120_16.bvh', 'emotion', 'surprised', 'Surprised', ['surprise', 'shock', 'startle', 'gasp']],
  // reaching
  ['13_10.bvh', 'reach', 'normal', 'Jump up to grab, reach for, tiptoe', ['reach up', 'grab', 'tiptoe', 'raise arm']],
  ['13_12.bvh', 'reach', 'normal', 'Jump up to grab, reach for, tiptoe', ['reach up', 'grab', 'tiptoe', 'raise arm']],
  ['14_07.bvh', 'reach', 'normal', 'Jump up to grab, reach for, tiptoe', ['reach up', 'grab', 'tiptoe', 'raise arm']],
  ['14_08.bvh', 'reach', 'normal', 'Jump up to grab, reach for, tiptoe', ['reach up', 'grab', 'tiptoe', 'raise arm']],
  ['15_06.bvh', 'reach', 'normal', 'Lean forward, reach for', ['reach', 'lean', 'grab', 'extend arm']],
  ['15_07.bvh', 'reach', 'normal', 'Lean forward, tiptoe, reach for', ['reach', 'lean', 'tiptoe', 'extend arm']],
  ['144_22.bvh', 'reach', 'normal', 'Reach left', ['reach', 'extend arm', 'grab']],
  ['144_24.bvh', 'reach', 'normal', 'Reach right', ['reach', 'extend arm', 'grab']],
  ['79_20.bvh', 'reach', 'normal', 'Hanging a picture', ['reach', 'hang', 'arms up', 'wall']],
  ['80_07.bvh', 'reach', 'normal', 'Hanging a picture', ['reach', 'hang', 'arms up', 'wall']],
  // talking with gestures
  ['18_09.bvh', 'talk_gesture', 'normal', 'Conversation: explains with hand gestures, walks', ['explain', 'talk', 'gesture', 'discuss']],
  ['19_08.bvh', 'talk_gesture', 'normal', 'Conversation: explains with hand gestures', ['explain', 'talk', 'gesture', 'discuss']],
  ['19_09.bvh', 'talk_gesture', 'normal', 'Conversation: explains with hand gestures, walks', ['explain', 'talk', 'gesture', 'discuss']],
  ['18_11.bvh', 'argue', 'angry', 'Quarrel: angry hand gestures', ['angry', 'gesture', 'shout', 'fight']],
  ['19_10.bvh', 'argue', 'angry', 'Quarrel: angry hand gestures', ['angry', 'gesture', 'shout', 'fight']],
  ['19_11.bvh', 'argue', 'angry', 'Quarrel: angry hand gestures', ['angry', 'gesture', 'shout', 'fight']],
  ['138_11.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_13.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_15.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_17.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_19.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_21.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_23.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_25.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_27.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_29.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_31.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_33.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_35.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_37.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_39.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_41.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_43.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_45.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_47.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_49.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_51.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_53.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['138_55.bvh', 'talk_gesture', 'normal', 'Telling a story with gestures', ['story', 'explain', 'talk', 'gesture', 'present']],
  ['86_15.bvh', 'talk_gesture', 'normal', 'Walking, sitting, hand motions', ['gesture', 'hand motions', 'explain']],
  ['79_16.bvh', 'pay', 'normal', 'Buying something', ['hand over', 'give', 'reach', 'pay']],
  // shrugs, emotions, everyday
  ['111_25.bvh', 'shrug', 'normal', 'Shrug', ['dunno', 'confused']],
  ['111_14.bvh', 'mope', 'sad', 'Mope', ['sad', 'dejected', 'sulk']],
  ['113_10.bvh', 'mope', 'sad', 'Walk, mope around', ['sad', 'dejected', 'sulk']],
  ['111_16.bvh', 'peekaboo', 'happy', 'Peekaboo', ['cover face', 'hide face', 'playful']],
  ['113_12.bvh', 'peekaboo', 'happy', 'Peekaboo', ['cover face', 'hide face', 'playful']],
  ['111_32.bvh', 'stretch', 'tired', 'Stretch and yawn', ['yawn', 'stretch', 'sleepy', 'arms up']],
  ['141_13.bvh', 'stretch', 'tired', 'Stretch and yawn', ['yawn', 'stretch', 'sleepy', 'arms up']],
  ['80_42.bvh', 'emotion', 'cold', 'Freezing', ['shiver', 'cold', 'hug self', 'rub arms']],
  ['80_45.bvh', 'cry', 'sad', 'Crying', ['cry', 'weep', 'sob', 'grief']],
  ['80_46.bvh', 'cry', 'sad', 'Crying', ['cry', 'weep', 'sob', 'grief']],
  ['13_15.bvh', 'laugh', 'happy', 'Laugh', ['laugh', 'giggle', 'funny']],
  ['13_16.bvh', 'laugh', 'happy', 'Laugh', ['laugh', 'giggle', 'funny']],
  ['14_17.bvh', 'laugh', 'happy', 'Laugh', ['laugh', 'giggle', 'funny']],
  ['14_18.bvh', 'laugh', 'happy', 'Laugh', ['laugh', 'giggle', 'funny']],
  ['74_12.bvh', 'emotion', 'thoughtful', 'The thinker', ['think', 'ponder', 'hand to chin']],
  ['74_10.bvh', 'look_around', 'curious', 'Peeping', ['peek', 'look', 'curious', 'spy']],
  ['80_25.bvh', 'phone', 'normal', 'Answering a phone', ['phone', 'call', 'hand to ear']],
  ['79_37.bvh', 'phone', 'normal', 'Dialing a phone', ['phone', 'dial']],
  ['79_39.bvh', 'drink', 'normal', 'Sipping a martini', ['drink', 'sip', 'glass']],
  ['79_40.bvh', 'drink', 'normal', 'Drinking a soda', ['drink', 'sip', 'can']],
  ['80_40.bvh', 'drink', 'normal', 'Drinking from a bottle', ['drink', 'sip', 'bottle']],
  ['13_09.bvh', 'drink', 'normal', 'Drink soda', ['drink', 'sip', 'can']],
  ['80_08.bvh', 'pick_up', 'normal', 'Picking up something', ['pick up', 'bend', 'reach down', 'grab']],
  ['137_02.bvh', 'pick_up', 'playful', 'Pick up (cat)', ['pick up', 'bend', 'reach down']],
  ['137_31.bvh', 'pick_up', 'old', 'Pick up (old man)', ['pick up', 'bend', 'reach down', 'elderly']],
  ['137_36.bvh', 'pick_up', 'confident', 'Pick up (sexy lady)', ['pick up', 'bend', 'reach down']],
  ['137_40.bvh', 'pick_up', 'proud', 'Pick up (strong man)', ['pick up', 'bend', 'reach down']],
  ['137_21.bvh', 'drink', 'graceful', 'Coffee mug (graceful lady)', ['drink', 'cup', 'coffee', 'sip']],
  ['137_30.bvh', 'drink', 'old', 'Coffee mug (old man)', ['drink', 'cup', 'coffee', 'sip', 'elderly']],
  ['137_13.bvh', 'drink', 'drunk', 'Coffee mug (drunk)', ['drink', 'cup', 'sway']],
  ['62_14.bvh', 'umbrella', 'normal', 'Opening an umbrella', ['umbrella', 'open']],
  ['76_05.bvh', 'swat', 'annoyed', 'Swatting at a pesky bug', ['swat', 'wave off', 'annoyed', 'shoo']],
  ['77_05.bvh', 'look_around', 'nervous', 'Look around with a flashlight', ['look', 'search', 'scan', 'careful']],
  ['77_01.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['77_04.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['139_04.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['139_26.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['139_27.bvh', 'look_around', 'curious', 'Looking around', ['look', 'search', 'scan', 'glance']],
  ['54_16.bvh', 'pose', 'proud', 'Superhero', ['hero', 'heroic', 'flex', 'proud', 'pose']],
  ['75_17.bvh', 'sit', 'normal', 'Medium sit', ['sit down', 'stand up', 'seat']],
  ['75_18.bvh', 'sit', 'normal', 'High sit', ['sit down', 'stand up', 'seat']],
  ['111_10.bvh', 'stand_up', 'normal', 'Get up from chair', ['stand up', 'rise', 'get up']],
  ['113_15.bvh', 'sit', 'normal', 'Sit in chair and get up', ['sit down', 'stand up', 'seat']],
  // idles and waiting
  ['111_28.bvh', 'idle', 'normal', 'Standing still', ['stand', 'wait', 'breathe']],
  ['140_07.bvh', 'idle', 'normal', 'Idle', ['stand', 'wait', 'breathe']],
  ['40_10.bvh', 'idle', 'bored', 'Wait for bus', ['wait', 'stand', 'bored', 'impatient', 'weight shift']],
  ['40_11.bvh', 'idle', 'bored', 'Wait for bus', ['wait', 'stand', 'bored', 'impatient', 'weight shift']],
  ['137_03.bvh', 'idle', 'playful', 'Waiting (cat)', ['wait', 'stand', 'playful']],
  ['137_11.bvh', 'idle', 'playful', 'Waiting (dinosaur)', ['wait', 'stand']],
  ['82_01.bvh', 'idle', 'normal', 'Static pose', ['stand', 'wait']],
  ['82_08.bvh', 'idle', 'normal', 'Stand still, casual walk forward', ['stand', 'wait', 'walk']],
  // walks (styled)
  ['82_09.bvh', 'walk', 'confident', 'Confident walk forward', ['confident', 'proud', 'strut'], 0, 8],
  ['82_10.bvh', 'walk', 'sad', 'Sad walk forward', ['slow', 'heavy', 'dejected'], 0, 8],
  ['82_11.bvh', 'walk', 'normal', 'Normal walk forward', ['stroll'], 0, 8],
  ['82_12.bvh', 'walk', 'happy', 'Happy, fast walk forward', ['bouncy', 'joy', 'brisk'], 0, 8],
  ['82_14.bvh', 'walk', 'normal', 'Walk forward and slow down', ['stroll', 'slow down', 'stop'], 0, 8],
  ['16_15.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  ['16_33.bvh', 'walk', 'slow', 'Slow walk, stop', ['slow', 'stop'], 0, 8],
  ['07_04.bvh', 'walk', 'slow', 'Slow walk', ['slow', 'stroll'], 0, 7],
  ['07_12.bvh', 'walk', 'brisk', 'Brisk walk', ['brisk', 'fast', 'hurry'], 0, 7],
  ['08_07.bvh', 'walk', 'proud', 'Walk, exaggerated stride', ['stride', 'march', 'confident'], 0, 7],
  ['35_01.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  ['17_01.bvh', 'walk', 'angry', 'Walk with anger, frustration', ['angry', 'stomp', 'frustrated'], 0, 8],
  ['17_02.bvh', 'walk', 'angry', 'Walk with anger, frustration', ['angry', 'stomp', 'frustrated'], 0, 8],
  ['17_03.bvh', 'walk', 'sneaky', 'Walk stealthily', ['sneak', 'tiptoe', 'creep', 'stealth'], 0, 8],
  ['17_05.bvh', 'walk', 'hurt', 'Walk, hobble', ['limp', 'hobble', 'hurt'], 0, 8],
  ['17_06.bvh', 'walk', 'happy', 'Whistle, walk jauntily', ['jaunty', 'carefree', 'bouncy'], 0, 8],
  ['17_08.bvh', 'walk', 'proud', 'Muscular, heavyset walk', ['macho', 'heavy', 'swagger'], 0, 8],
  ['104_11.bvh', 'walk', 'happy', 'Happy-go-lucky walk', ['carefree', 'bouncy', 'joy'], 0, 8],
  ['104_12.bvh', 'walk', 'excited', 'Excited walk', ['excited', 'bouncy', 'eager'], 0, 8],
  ['104_19.bvh', 'walk', 'relaxed', 'Casual walk', ['casual', 'stroll'], 0, 8],
  ['104_28.bvh', 'walk', 'stern', 'Stern walk', ['stern', 'serious', 'determined'], 0, 8],
  ['104_35.bvh', 'walk', 'slow', 'Slow walk', ['slow', 'stroll'], 0, 8],
  ['104_41.bvh', 'walk', 'zombie', 'Zombie walk', ['zombie', 'shamble', 'arms out'], 0, 8],
  ['104_44.bvh', 'walk', 'cool', 'Attitude walk', ['attitude', 'swagger', 'cool'], 0, 8],
  ['105_09.bvh', 'walk', 'drunk', 'Drunk walk', ['drunk', 'stagger', 'wobble'], 0, 8],
  ['105_11.bvh', 'walk', 'proud', 'Lavish walk', ['lavish', 'grand', 'proud'], 0, 8],
  ['105_12.bvh', 'walk', 'cool', 'Too-cool walk', ['cool', 'swagger', 'strut'], 0, 8],
  ['105_13.bvh', 'walk', 'sad', 'Sad walk', ['slow', 'heavy', 'dejected'], 0, 8],
  ['105_14.bvh', 'walk', 'sad', 'Depressed walk', ['depressed', 'slow', 'heavy'], 0, 8],
  ['105_15.bvh', 'walk', 'clumsy', 'Clumsy walk', ['clumsy', 'stumble'], 0, 8],
  ['105_17.bvh', 'walk', 'brisk', 'Quick walk', ['quick', 'brisk', 'hurry'], 0, 8],
  ['105_18.bvh', 'walk', 'nervous', 'Careful walk, looking around', ['careful', 'look around', 'cautious'], 0, 8],
  ['105_20.bvh', 'walk', 'shy', 'Shy walk', ['shy', 'timid', 'nervous'], 0, 8],
  ['105_21.bvh', 'walk', 'tired', 'Achey walk', ['achey', 'sore', 'tired'], 0, 8],
  ['105_23.bvh', 'walk', 'cool', 'Cool walk', ['cool', 'swagger', 'strut'], 0, 8],
  ['105_30.bvh', 'walk', 'confident', 'Sexy walk', ['sexy', 'strut', 'confident'], 0, 8],
  ['105_32.bvh', 'walk', 'scared', 'Scared walk', ['scared', 'afraid', 'nervous'], 0, 8],
  ['105_33.bvh', 'walk', 'proud', 'Macho walk', ['macho', 'swagger', 'confident'], 0, 8],
  ['91_10.bvh', 'walk', 'slow', 'Slow walk', ['slow', 'stroll'], 0, 8],
  ['91_16.bvh', 'walk', 'hurt', 'Limp', ['limp', 'hurt', 'injured'], 0, 8],
  ['91_20.bvh', 'walk', 'shy', 'Shy walk', ['shy', 'timid'], 0, 8],
  ['91_22.bvh', 'walk', 'brisk', 'Casual quick walk', ['quick', 'casual'], 0, 8],
  ['91_29.bvh', 'walk', 'normal', 'Normal walk', ['stroll'], 0, 8],
  ['91_33.bvh', 'walk', 'proud', 'Macho walk', ['macho', 'swagger'], 0, 8],
  ['142_02.bvh', 'walk', 'clumsy', 'Stylized walk: clumsy', ['clumsy', 'stumble'], 1, 7],
  ['142_09.bvh', 'walk', 'happy', 'Stylized walk: joy', ['joy', 'bouncy', 'excited'], 1, 7],
  ['142_10.bvh', 'walk', 'proud', 'Stylized walk: lavish', ['lavish', 'grand'], 1, 7],
  ['142_12.bvh', 'walk', 'hurt', 'Stylized walk: painful left knee', ['limp', 'hurt'], 1, 7],
  ['142_17.bvh', 'walk', 'scared', 'Stylized walk: scared', ['nervous', 'afraid'], 1, 7],
  ['142_18.bvh', 'walk', 'confident', 'Stylized walk: sexy', ['strut', 'confident'], 1, 7],
  ['137_16.bvh', 'walk', 'drunk', 'Walk (drunk)', ['drunk', 'stagger', 'wobble'], 0, 7],
  ['137_20.bvh', 'walk', 'teen', 'Walk (gangly teen)', ['gangly', 'slouch', 'teen'], 0, 7],
  ['137_29.bvh', 'walk', 'normal', 'Walk (normal)', ['stroll'], 0, 7],
  ['137_38.bvh', 'walk', 'confident', 'Walk (sexy lady)', ['strut', 'confident', 'sexy'], 0, 7],
  ['120_17.bvh', 'walk', 'playful', 'Cartoon walk', ['cartoon', 'bouncy', 'playful'], 0, 7],
  ['120_19.bvh', 'walk', 'slow', 'Walk slow', ['slow', 'stroll'], 0, 7],
  ['120_20.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  ['120_09.bvh', 'walk', 'sneaky', 'Cartoon sneaking walk', ['sneak', 'tiptoe', 'creep'], 0, 7],
  ['132_17.bvh', 'walk', 'brisk', 'Walk fast', ['fast', 'brisk', 'hurry'], 0, 7],
  ['132_29.bvh', 'walk', 'happy', 'Bouncy walk', ['bouncy', 'springy', 'happy'], 0, 7],
  ['132_45.bvh', 'walk', 'slow', 'Walk slow', ['slow', 'stroll'], 0, 7],
  ['132_42.bvh', 'walk', 'cool', 'Walk swinging shoulders', ['swagger', 'shoulders'], 0, 7],
  ['132_40.bvh', 'walk', 'stiff', 'Walk with stiff arms', ['stiff', 'robotic'], 0, 7],
  ['132_01.bvh', 'walk', 'careful', 'Walk with arms out, balancing', ['balance', 'arms out', 'careful'], 0, 7],
  ['136_20.bvh', 'walk', 'normal', 'Normal walk', ['stroll'], 0, 7],
  ['136_27.bvh', 'walk', 'sneaky', 'Walk on toes', ['tiptoe', 'sneak'], 0, 7],
  ['136_09.bvh', 'walk', 'sneaky', 'Walk crouched', ['crouch', 'sneak', 'creep'], 0, 7],
  ['133_11.bvh', 'walk', 'childish', 'Baby-styled walk, stop, walk', ['toddler', 'waddle', 'kid'], 0, 7],
  ['81_01.bvh', 'walk', 'normal', 'Fix hair and walk forward', ['hair', 'stroll'], 0, 8],
  ['81_04.bvh', 'walk', 'brisk', 'Walk at a brisk pace', ['brisk', 'fast', 'hurry'], 0, 8],
  ['77_28.bvh', 'walk', 'careful', 'Careful walk', ['careful', 'cautious', 'slow'], 0, 8],
  ['77_31.bvh', 'walk', 'sneaky', 'Silent walk', ['sneak', 'quiet', 'tiptoe'], 0, 8],
  ['77_19.bvh', 'walk', 'hurt', 'Limping, hurt right leg', ['limp', 'hurt', 'injured'], 0, 8],
  ['139_29.bvh', 'walk', 'sneaky', 'Sneaking', ['sneak', 'tiptoe', 'creep', 'stealth'], 0, 8],
  ['139_19.bvh', 'walk', 'hurt', 'Walk with a wounded leg', ['limp', 'hurt', 'injured'], 0, 8],
  ['139_28.bvh', 'walk', 'normal', 'Walking', ['stroll'], 0, 8],
  ['138_01.bvh', 'march', 'proud', 'Marching', ['march', 'parade', 'soldier'], 0, 8],
  ['111_13.bvh', 'march', 'proud', 'March', ['march', 'parade', 'soldier'], 0, 8],
  ['142_11.bvh', 'march', 'proud', 'Stylized: marching', ['march', 'parade', 'soldier'], 1, 7],
  ['20_06.bvh', 'march', 'proud', 'Soldiers march', ['march', 'parade', 'soldier'], 0, 8],
  ['16_17.bvh', 'walk_turn', 'normal', 'Walk, 90-degree left turn', ['turn left', 'walk']],
  ['16_19.bvh', 'walk_turn', 'normal', 'Walk, 90-degree right turn', ['turn right', 'walk']],
  ['69_28.bvh', 'walk_turn', 'normal', 'Walk forward, smooth 90 degree right turn', ['turn right', 'walk']],
  ['69_31.bvh', 'walk_turn', 'normal', 'Walk forward, smooth 90 degree left turn', ['turn left', 'walk']],
  ['111_01.bvh', 'walk_back', 'normal', 'Walk backwards', ['backwards', 'step back', 'retreat'], 0, 7],
  ['111_26.bvh', 'walk_side', 'normal', 'Walk sideways', ['sidestep', 'side step', 'shuffle'], 0, 7],
  ['141_19.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  ['141_29.bvh', 'walk', 'normal', 'Random walk', ['wander', 'stroll'], 0, 10],
  ['143_32.bvh', 'walk', 'normal', 'Walk', ['stroll'], 0, 7],
  // jumps and celebrations
  ['118_01.bvh', 'jump', 'happy', 'Jump', ['hop', 'leap', 'celebrate'], 0, 8],
  ['118_05.bvh', 'jump', 'happy', 'Jump', ['hop', 'leap', 'celebrate'], 0, 8],
  ['13_11.bvh', 'jump', 'normal', 'Forward jump', ['hop', 'leap'], 0, 8],
  ['141_06.bvh', 'jump', 'normal', 'Jump twist', ['hop', 'leap', 'twist'], 0, 8],
  ['111_05.bvh', 'dance', 'happy', 'Dance', ['groove', 'party']],
  ['113_04.bvh', 'dance', 'happy', 'Dance', ['groove', 'party']],
];

export const BANDAI_REPO = 'https://raw.githubusercontent.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset/master/dataset';
/** Remote path of a Bandai BVH: dataset/Bandai-Namco-Research-Motiondataset-<n>/data/<file>. */
export function bandaiUrl(file: string): string {
  const n = file.startsWith('dataset-2') ? 2 : 1;
  return `${BANDAI_REPO}/Bandai-Namco-Research-Motiondataset-${n}/data/${file}`;
}
/** Dataset 2 styles -> retrieval words (the style label itself is kept). */
const DS2_STYLE_TAGS: Record<string, string[]> = {
  active: ['energetic', 'excited', 'lively', 'eager'], elderly: ['old', 'frail', 'slow'], exhausted: ['tired', 'weary', 'drained'],
  feminine: ['graceful', 'elegant', 'soft'], masculine: ['proud', 'confident', 'strong', 'bold'], normal: [], youthful: ['young', 'childish', 'happy', 'bouncy'],
};
const DS2_CONTENT: Record<string, { n: number; description: string; tags: string[] }> = {
  'wave-right-hand': { n: 4, description: 'Waves with the right hand', tags: ['wave', 'hello', 'hi', 'bye', 'greet'] },
  'wave-left-hand': { n: 4, description: 'Waves with the left hand', tags: ['wave', 'hello', 'hi', 'bye', 'greet'] },
  'wave-both-hands': { n: 4, description: 'Waves with both hands', tags: ['wave', 'hello', 'bye', 'greet', 'both arms'] },
  'raise-up-right-hand': { n: 3, description: 'Raises the right hand', tags: ['raise hand', 'hand up', 'volunteer', 'answer', 'arm up'] },
  'raise-up-left-hand': { n: 3, description: 'Raises the left hand', tags: ['raise hand', 'hand up', 'volunteer', 'answer', 'arm up'] },
  'raise-up-both-hands': { n: 3, description: 'Raises both hands', tags: ['raise hands', 'hands up', 'cheer', 'celebrate', 'arms up', 'hooray'] },
  walk: { n: 2, description: 'Walks forward', tags: ['stroll'] },
  'walk-turn-left': { n: 1, description: 'Walks and turns left', tags: ['turn left', 'walk'] },
  'walk-turn-right': { n: 1, description: 'Walks and turns right', tags: ['turn right', 'walk'] },
};
const DS2_LABEL: Record<string, string> = { walk: 'walk', 'walk-turn-left': 'walk_turn', 'walk-turn-right': 'walk_turn' };
/** The first takes of each content x style that the catalog does not already use (deterministic). */
const bandaiDs2: LibClipSpec[] = Object.entries(DS2_CONTENT).flatMap(([content, c]) => Object.keys(DS2_STYLE_TAGS).flatMap((style) => {
  const out: LibClipSpec[] = [];
  for (let k = 1; out.length < c.n && k <= 9; k++) {
    const file = `dataset-2_${content}_${style}_${String(k).padStart(3, '0')}.bvh`;
    if (LIB_CLIPS_V1.some((x) => x.file === file)) continue;
    out.push({
      id: `bandai_${content}_${style}-${String(k).padStart(3, '0')}`, source: 'bandai', dir: 'bandai2', file, label: DS2_LABEL[content] ?? content, style,
      description: `${c.description}${style === 'normal' ? '' : ` (${style})`}`, tags: [...c.tags, ...DS2_STYLE_TAGS[style]],
      performer: 'bandai-2', inCatalog: false, endS: 12,
    });
  }
  return out;
}));
const usedV1 = new Set(LIB_CLIPS_V1.map((c) => `${c.source}/${c.file}`));
const cmuExtra2: LibClipSpec[] = CMU_ROWS_2.map(cmuRow('cmu3')).filter((c) => !usedV1.has(`cmu/${c.file}`));

/** Library v2 = v1 + the sources2 takes (appended, so every v1 segment id is unchanged). */
export const LIB_CLIPS_V2: LibClipSpec[] = [...LIB_CLIPS_V1, ...cmuExtra2, ...bandaiDs2];
export const LIB_CLIPS: LibClipSpec[] = LIB_CLIPS_V2;
export { LICENSES };
