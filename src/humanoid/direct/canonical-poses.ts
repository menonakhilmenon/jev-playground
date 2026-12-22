// Description-only copy of the canonical pose names (no joints) for scripts/probes when the real pose library is not
// wired in. The engine's library (src/humanoid/poses.ts) is the source of truth at runtime; pass its PartPose[] instead.
import type { BodyPart } from '../types.js';
import type { PoseOption } from './options.js';

const ARM = (side: 'left' | 'right'): [string, string][] => [
  ['rest', `${side} arm hangs relaxed at the side`],
  ['wave', `${side} hand raised beside the head, waving`],
  ['raise_overhead', `${side} arm stretched straight up overhead`],
  ['point_forward', `${side} arm extended forward, index finger pointing`],
  ['point_side', `${side} arm extended to the side, a bit forward, at shoulder height, pointing left / right`],
  ['point_back', `${side} arm swung behind the body at shoulder height, pointing backward (behind you)`],
  ['reach_forward', `${side} arm reaching forward at chest height, hand open (offer, grab, pick up)`],
  ['hand_on_hip', `${side} hand resting on the hip, elbow out`],
  ['cross_chest', `${side} forearm folded across the chest (crossed arms, hand on heart)`],
  ['cover_face', `${side} hand covering the face or eyes`],
  ['fist_pump', `${side} fist pumped up and back, celebrating`],
  ['shrug', `${side} elbow bent, palm up, shoulder raised (shrug)`],
  ['salute', `${side} hand at the brow in a military salute`],
  ['beckon', `${side} hand forward, palm up, curling fingers to call someone over`],
  ['swing_forward', `${side} arm swung forward as in walking`],
  ['swing_back', `${side} arm swung back as in walking`],
  ['arm_out_side', `${side} arm extended straight out to the side at shoulder height`],
  ['hand_to_ear', `${side} hand cupped behind the ear, listening`],
  ['clap', `${side} hand meets the other in front of the chest, clapping`],
  ['hand_to_mouth', `${side} hand over the mouth (yawn, gasp, oops, blowing a kiss)`],
  ['hand_on_chin', `${side} hand on the chin, thinking`],
  ['hand_to_forehead', `${side} palm on the forehead (facepalm, oh no)`],
  ['scratch_head', `${side} fingers scratching the head, confused`],
];

const TABLE: Record<BodyPart, [string, string][]> = {
  head: [
    ['neutral', 'head level, looking straight ahead'],
    ['look_up', 'head tipped back, looking up'],
    ['look_down', 'head lowered, looking down'],
    ['look_left', "head turned to the character's left"],
    ['look_right', "head turned to the character's right"],
    ['tilt_left', "head tilted toward the left shoulder (curious)"],
    ['tilt_right', "head tilted toward the right shoulder"],
    ['nod', 'head nods down and up (yes)'],
    ['shake', 'head shakes side to side (no)'],
  ],
  spine: [
    ['upright', 'torso straight and relaxed'],
    ['lean_forward', 'torso leans forward slightly, engaged or peering'],
    ['lean_back', 'torso leans back, surprised or laughing'],
    ['slump', 'shoulders and upper back rounded, deflated, tired or sad'],
    ['bow', 'deep forward bend from the hips (a bow)'],
    ['twist_left', "torso twisted to the character's left"],
    ['twist_right', "torso twisted to the character's right"],
    ['side_bend_left', "torso bent sideways to the left"],
    ['side_bend_right', "torso bent sideways to the right"],
    ['proud_chest', 'chest lifted, shoulders back, proud and confident'],
  ],
  left_arm: ARM('left'),
  right_arm: ARM('right'),
  legs: [
    ['stand', 'standing straight, feet under hips'],
    ['stand_wide', 'standing with feet wide apart, braced or ready'],
    ['step_left_forward', 'left foot stepped forward (walking step)'],
    ['step_right_forward', 'right foot stepped forward (walking step)'],
    ['crouch', 'knees bent low, hips dropped, ducking or reaching the floor'],
    ['squat', 'deep squat, thighs parallel to the floor, back straight'],
    ['kneel_left', 'kneeling on the left knee, right foot planted'],
    ['kneel_right', 'kneeling on the right knee, left foot planted'],
    ['sit', 'seated on an invisible chair, thighs horizontal'],
    ['jump_tuck', 'airborne jump with knees tucked up'],
    ['lunge_left', 'left leg forward in a deep lunge'],
    ['lunge_right', 'right leg forward in a deep lunge'],
    ['tiptoe', 'raised up on the toes'],
    ['kick_right', 'right leg kicking forward'],
    ['march', 'marching in place, one knee lifted high'],
  ],
};

export const CANONICAL_POSE_OPTIONS: PoseOption[] = (Object.keys(TABLE) as BodyPart[]).flatMap((part) =>
  TABLE[part].map(([name, description]) => ({ name, part, description })),
);
