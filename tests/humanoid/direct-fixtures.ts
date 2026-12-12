// Local fake pose library with the canonical names (no joints needed by the director).
import type { BodyPart } from '../../src/humanoid/types.js';
import type { PoseOption } from '../../src/humanoid/direct/options.js';

export const CANONICAL: Record<BodyPart, string[]> = {
  head: ['neutral', 'look_up', 'look_down', 'look_left', 'look_right', 'tilt_left', 'tilt_right', 'nod', 'shake'],
  spine: ['upright', 'lean_forward', 'lean_back', 'slump', 'bow', 'twist_left', 'twist_right', 'side_bend_left', 'side_bend_right', 'proud_chest'],
  left_arm: [
    'rest', 'wave', 'raise_overhead', 'point_forward', 'reach_forward', 'hand_on_hip', 'cross_chest', 'cover_face', 'fist_pump',
    'shrug', 'salute', 'beckon', 'swing_forward', 'swing_back', 'arm_out_side', 'hand_to_ear', 'clap',
  ],
  right_arm: [],
  legs: [
    'stand', 'stand_wide', 'step_left_forward', 'step_right_forward', 'crouch', 'squat', 'kneel_left', 'kneel_right', 'sit',
    'jump_tuck', 'lunge_left', 'lunge_right', 'tiptoe', 'kick_right', 'march',
  ],
};
CANONICAL.right_arm = CANONICAL.left_arm;

export const FAKE_POSES: PoseOption[] = (Object.keys(CANONICAL) as BodyPart[]).flatMap((part) =>
  CANONICAL[part].map((name) => ({ name, part, description: `${part} ${name.replace(/_/g, ' ')}` })),
);

/** fetch mock returning queued JSON bodies and recording parsed request bodies. */
export function mockFetch(responses: { status?: number; body: unknown }[]) {
  const calls: any[] = [];
  const fn = (async (_url: any, init: any) => {
    calls.push(JSON.parse(init.body));
    const r = responses.length > 1 ? responses.shift()! : responses[0];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}

/**
 * Build a Decisions API response answering every choice question with a chosen value and confidence, and every
 * predicate question (no choices) with predFn's probability (default 0.9; undefined = no answer).
 */
export function decisionsResponse(
  questions: { name: string; type?: string; choices?: { value: string }[] }[],
  pickFn: (name: string, values: string[]) => { choice: string; confidence: number } | undefined,
  predFn: (name: string) => number | undefined = () => 0.9,
) {
  const answers = questions.flatMap((q): any[] => {
    if (!q.choices) {
      const pr = predFn(q.name);
      return pr === undefined ? [] : [{ type: 'predicate', name: q.name, probability: pr }];
    }
    const p = pickFn(q.name, q.choices.map((c) => c.value));
    if (!p) return [];
    return [{
      type: 'choice', name: q.name, choice: p.choice, confidence: p.confidence,
      probabilities: [{ value: p.choice, probability: p.confidence }],
    }];
  });
  return { model: 'gpt-6-luna', answers, usage: { input_tokens: 1000 } };
}

/** Responses API body with output_text JSON. */
export function responsesBody(obj: unknown, usage = { input_tokens: 500, output_tokens: 100 }) {
  return {
    model: 'gpt-5.5',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj) }] }],
    usage,
  };
}
