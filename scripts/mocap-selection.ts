// Curated mocap clips for the humanoid evaluation: which raw BVH files to convert, how to trim them and how to
// describe them. Raw files live in out/mocap-raw/<source>/ (gitignored, downloaded by hand; see docs/mocap-eval.md).
export type MocapSource = 'bandai' | 'cmu';

export interface ClipSpec {
  id: string;
  source: MocapSource;
  file: string;              // relative to out/mocap-raw/<source>/
  label: string;             // content label
  style: string;             // style label ('normal' if none)
  description: string;       // what the clip shows (checked against the contact sheet)
  prompt: string;            // a natural-language prompt that describes it
  startS?: number;
  endS?: number;
}

export const LICENSES: Record<MocapSource, string> = {
  bandai: 'CC BY-NC 4.0 (Bandai Namco Research Inc.)',
  cmu: 'CMU Graphics Lab Motion Capture Database: free for research and commercial use (cgspeed BVH conversion)',
};

/** Style label -> adverbial phrase for prompts. */
const STYLE: Record<string, string> = {
  normal: '',
  tired: ' in a tired way',
  exhausted: ', exhausted',
  happy: ' happily',
  sad: ' sadly',
  angry: ' angrily',
  proud: ' proudly',
  old: ' like a frail elderly person',
  feminine: ' in a graceful, feminine way',
  childish: ' like an excited child',
  active: ' energetically',
};

const B1 = (content: string, style: string) => `dataset-1_${content}_${style}_001.bvh`;
const B2 = (content: string, style: string) => `dataset-2_${content}_${style}_001.bvh`;

function bandai(content: string, styles: string[], desc: string, verb: string, file = B1, endS?: number): ClipSpec[] {
  return styles.map((style) => ({
    id: `bandai_${content}_${style}`,
    source: 'bandai' as const,
    file: file(content, style),
    label: content,
    style,
    description: `${desc}${style === 'normal' ? '' : ` (${style} style)`}`,
    prompt: `${verb}${STYLE[style] ?? ` in a ${style} style`}`,
    ...(endS ? { endS } : {}),
  }));
}

export const CLIPS: ClipSpec[] = [
  ...bandai('bow', ['normal', 'tired', 'happy', 'proud', 'sad', 'old', 'angry', 'feminine', 'childish'], 'Bows from the waist with a hand at the belly, then straightens up', 'Bows'),
  ...bandai('bye', ['normal', 'tired', 'happy', 'sad', 'angry', 'childish', 'feminine', 'old', 'proud'], 'Raises one hand and waves goodbye', 'Waves goodbye'),
  ...bandai('byebye', ['normal', 'happy', 'tired', 'sad'], 'Waves goodbye with both hands', 'Waves goodbye with both hands'),
  ...bandai('guide', ['normal', 'proud', 'tired'], 'Gestures with an open hand to show someone the way', 'Gestures to show someone the way'),
  ...bandai('respond', ['normal'], 'Raises the right arm high, as if answering a question', 'Raises a hand high to answer'),
  ...bandai('call', ['normal'], 'Leans forward with hands cupped at the mouth calling out, then opens the arms', 'Cups hands around the mouth and calls out to someone'),
  ...bandai('kick', ['normal'], 'Fighting stance, throws kicks', 'Kicks from a fighting stance', B1, 6),
  ...bandai('punch', ['normal'], 'Throws punches', 'Throws punches'),
  ...bandai('walk', ['normal', 'tired', 'happy', 'sad', 'old', 'proud'], 'Walks forward', 'Walks forward', B1, 6),
  ...bandai('walk-left', ['normal'], 'Side-steps to its left', 'Side-steps to the left', B1, 6),
  // The file opens with ~10 s of idle standing; the dance starts at ~10.5 s.
  ...bandai('dance-short', ['normal'], 'Dances', 'Dances', B1, 18.5).map((c) => ({ ...c, startS: 10.5 })),
  ...bandai('wave-right-hand', ['normal', 'exhausted'], 'Waves with the right hand', 'Waves with the right hand', B2),
  ...bandai('wave-left-hand', ['normal', 'exhausted'], 'Waves with the left hand', 'Waves with the left hand', B2),
  ...bandai('wave-both-hands', ['normal', 'exhausted'], 'Waves with both hands', 'Waves with both hands', B2),
  ...bandai('raise-up-right-hand', ['normal', 'exhausted'], 'Raises the right hand', 'Raises the right hand', B2),
  ...bandai('raise-up-both-hands', ['normal', 'exhausted'], 'Raises both hands', 'Raises both hands', B2),

  // CMU (descriptions from the CMU index; trims chosen from contact sheets)
  { id: 'cmu_113_02_bow', source: 'cmu', file: '113_02.bvh', label: 'bow', style: 'normal', description: 'Bow', prompt: 'Takes a deep theatrical bow' },
  { id: 'cmu_113_03_curtsey', source: 'cmu', file: '113_03.bvh', label: 'curtsey', style: 'normal', description: 'Curtsey', prompt: 'Curtsies' },
  { id: 'cmu_113_16_shrug', source: 'cmu', file: '113_16.bvh', label: 'shrug', style: 'normal', description: 'Shrug', prompt: 'Shrugs' },
  { id: 'cmu_113_23_stretch_yawn', source: 'cmu', file: '113_23.bvh', label: 'stretch', style: 'tired', description: 'Stretch and yawn', prompt: 'Stretches and yawns', endS: 8 },
  { id: 'cmu_143_30_stretch_yawn', source: 'cmu', file: '143_30.bvh', label: 'stretch', style: 'tired', description: 'Stretch and yawn', prompt: 'Stretches and yawns' },
  { id: 'cmu_143_25_waving', source: 'cmu', file: '143_25.bvh', label: 'wave', style: 'normal', description: 'Waving', prompt: 'Waves hello' },
  { id: 'cmu_113_15_sit_chair', source: 'cmu', file: '113_15.bvh', label: 'sit', style: 'normal', description: 'Sit in chair and get up', prompt: 'Sits down on a chair, then stands up', endS: 8 },
  { id: 'cmu_143_18_sit_getup', source: 'cmu', file: '143_18.bvh', label: 'sit', style: 'normal', description: 'Sit down and get up', prompt: 'Sits down, then gets up' },
  { id: 'cmu_143_19_sit_stool', source: 'cmu', file: '143_19.bvh', label: 'sit', style: 'normal', description: 'Sit on stool and get up', prompt: 'Sits on a stool, then stands up' },
  { id: 'cmu_75_20_low_sit', source: 'cmu', file: '75_20.bvh', label: 'sit', style: 'normal', description: 'Low sit', prompt: 'Sits down low' },
  { id: 'cmu_113_21_standing', source: 'cmu', file: '113_21.bvh', label: 'idle', style: 'normal', description: 'Standing still', prompt: 'Stands still', endS: 8 },
  { id: 'cmu_113_25_walk', source: 'cmu', file: '113_25.bvh', label: 'walk', style: 'normal', description: 'Walk', prompt: 'Walks forward' },
  { id: 'cmu_143_32_walk', source: 'cmu', file: '143_32.bvh', label: 'walk', style: 'normal', description: 'Walk', prompt: 'Walks forward' },
  { id: 'cmu_142_05_walk_depressed', source: 'cmu', file: '142_05.bvh', label: 'walk', style: 'sad', description: 'Stylized walk: depressed', prompt: 'Walks forward sadly, depressed', startS: 2, endS: 8 },
  { id: 'cmu_142_08_walk_happy', source: 'cmu', file: '142_08.bvh', label: 'walk', style: 'happy', description: 'Stylized walk: happy', prompt: 'Walks forward happily', startS: 1, endS: 7 },
  { id: 'cmu_142_19_walk_shy', source: 'cmu', file: '142_19.bvh', label: 'walk', style: 'nervous', description: 'Stylized walk: shy', prompt: 'Walks forward shyly', startS: 1, endS: 7 },
  { id: 'cmu_113_09_march', source: 'cmu', file: '113_09.bvh', label: 'march', style: 'normal', description: 'March', prompt: 'Marches', endS: 8 },
  { id: 'cmu_143_06_jump', source: 'cmu', file: '143_06.bvh', label: 'jump', style: 'normal', description: 'Jumping heights', prompt: 'Jumps straight up' },
  { id: 'cmu_16_01_jump', source: 'cmu', file: '16_01.bvh', label: 'jump', style: 'normal', description: 'Jump', prompt: 'Jumps' },
  { id: 'cmu_49_02_jump_hop', source: 'cmu', file: '49_02.bvh', label: 'jump', style: 'normal', description: 'Jump up and down, hop on one foot', prompt: 'Jumps up and down, then hops on one foot', endS: 8 },
  { id: 'cmu_13_29_jumping_jacks', source: 'cmu', file: '13_29.bvh', label: 'exercise', style: 'normal', description: 'Jumping jacks, side twists, bend over, squats', prompt: 'Does jumping jacks', endS: 8 },
  { id: 'cmu_111_17_pick_up', source: 'cmu', file: '111_17.bvh', label: 'pick_up', style: 'normal', description: 'Pick up', prompt: 'Bends down and picks something up from the floor' },
  { id: 'cmu_26_09_bend_pick_up', source: 'cmu', file: '26_09.bvh', label: 'pick_up', style: 'normal', description: 'Bend, pick up', prompt: 'Bends over and picks something up', endS: 8 },
  { id: 'cmu_69_70_squat_pick_up', source: 'cmu', file: '69_70.bvh', label: 'pick_up', style: 'normal', description: 'Walk up to object, squat, pick up object, set down in another place', prompt: 'Walks up to an object, squats and picks it up', endS: 8 },
  { id: 'cmu_143_11_pick_up_box', source: 'cmu', file: '143_11.bvh', label: 'pick_up', style: 'normal', description: 'Walk and pick up box', prompt: 'Walks over and picks up a box' },
  { id: 'cmu_77_09_duck', source: 'cmu', file: '77_09.bvh', label: 'duck', style: 'nervous', description: 'Duck to avoid flying object', prompt: 'Ducks to avoid a flying object', endS: 8 },
  { id: 'cmu_143_23_punch', source: 'cmu', file: '143_23.bvh', label: 'punch', style: 'angry', description: 'Punching', prompt: 'Throws punches' },
  { id: 'cmu_143_24_kick', source: 'cmu', file: '143_24.bvh', label: 'kick', style: 'normal', description: 'Kicking', prompt: 'Kicks', endS: 8 },
  { id: 'cmu_143_33_peekaboo', source: 'cmu', file: '143_33.bvh', label: 'peekaboo', style: 'happy', description: 'Peek a boo', prompt: 'Covers face with hands, then plays peekaboo' },
  { id: 'cmu_143_34_chicken_dance', source: 'cmu', file: '143_34.bvh', label: 'dance', style: 'happy', description: 'Chicken dance', prompt: 'Does the chicken dance' },
];
