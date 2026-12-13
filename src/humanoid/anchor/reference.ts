// Reference images of a move card's key poses (docs/anchor.md, optional): the image model redraws OUR mannequin (a
// render of the rest pose) in the key pose described by the card (imagekeys/images.ts edit flow), the hybrid extractor
// (MediaPipe landmarks + angle bins) reads the joints back, and the result is offered as a custom pose (staging:
// stage.ts refJoints; self-correct: the reference level for an anchored beat). Cached by card + key + description
// hash in data/anchor/refs/, so the image is generated once per key pose.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Euler, JointName } from '../types.js';
import { keyPose } from './card.js';
import type { KeyPose, MoveCard } from './types.js';

export const DEFAULT_REF_DIR = fileURLToPath(new URL('../../../data/anchor/refs', import.meta.url));

export interface CardRef { cardId: string; key: string; description: string; joints: Record<JointName, Euler>; method: string; costUsd: number; png?: Buffer; pngPath: string; cached: boolean }

/** Edit-prompt description of a key pose (character's own left / right spelled out). Pure. */
export function keyPoseDescription(card: MoveCard, k: KeyPose): string {
  return `the "${k.name}" key pose of ${card.name}: ${k.summary} Head: ${k.body.head}. Torso: ${k.body.spine}. Its own LEFT arm: ${k.body.left_arm}. Its own RIGHT arm: ${k.body.right_arm}. Legs: ${k.body.legs}`;
}

const keyOf = (card: MoveCard, k: KeyPose) => `${card.id}__${k.id}__${createHash('sha1').update(keyPoseDescription(card, k)).digest('hex').slice(0, 8)}`;

export class CardReferences {
  constructor(readonly dir = DEFAULT_REF_DIR) {}

  paths(card: MoveCard, k: KeyPose) { const b = `${this.dir}/${keyOf(card, k)}`; return { json: `${b}.json`, png: `${b}.png`, name: keyOf(card, k) }; }

  /** Cached reference joints of a key pose, or undefined (no image call). */
  cached(card: MoveCard, keyId: string): CardRef | undefined {
    const k = keyPose(card, keyId);
    if (!k) return undefined;
    const p = this.paths(card, k);
    if (!existsSync(p.json)) return undefined;
    try {
      const j = JSON.parse(readFileSync(p.json, 'utf8')) as { joints: Record<JointName, Euler>; method: string; costUsd: number; description: string };
      return { cardId: card.id, key: k.id, description: j.description, joints: j.joints, method: j.method, costUsd: 0, pngPath: p.png, cached: true };
    } catch { return undefined; }
  }

  /** Generate (or read) the reference of a key pose. `base` = a render of our mannequin at rest (front 3/4). */
  async get(card: MoveCard, keyId: string, base: () => Promise<Buffer>, opts: { landmarker?: () => Promise<import('../imagekeys/mediapipe.js').PoseLandmarker | null>; model?: string } = {}): Promise<CardRef | undefined> {
    const hit = this.cached(card, keyId);
    if (hit) return hit;
    const k = keyPose(card, keyId);
    if (!k) return undefined;
    const description = keyPoseDescription(card, k);
    const { generateImage, editPrompt } = await import('../imagekeys/images.js');
    const img = await generateImage({ model: opts.model ?? process.env.IMAGE_MODEL ?? 'gpt-image-2.5-flare', prompt: editPrompt(description), images: [await base()], quality: 'low', size: '1024x1536' });
    const ex = await import('../imagekeys/extract.js');
    const mp = opts.landmarker ? await opts.landmarker().catch(() => null) : null;
    const got = mp ? await ex.extractPose('hybrid', img.png, { mp }) : await ex.extractBins(img.png);
    const p = this.paths(card, k);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(p.png, img.png);
    const costUsd = img.costUsd + got.costUsd;
    writeFileSync(p.json, JSON.stringify({ cardId: card.id, key: k.id, description, joints: got.joints, method: got.method, costUsd }, null, 1));
    return { cardId: card.id, key: k.id, description, joints: got.joints, method: got.method, costUsd, png: img.png, pngPath: p.png, cached: false };
  }
}
