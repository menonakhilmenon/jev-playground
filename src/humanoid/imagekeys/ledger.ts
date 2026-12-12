// Spend ledger for the image-keys probe (out/imagekeys/spend.json): every paid call appends one row, so the total
// across scripts is known and capped. Node-only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip, JointName, Euler, RootTransform } from '../types.js';
import { groundOffset } from '../skeleton.js';

export const OUT_DIR = 'out/imagekeys';
const LEDGER = `${OUT_DIR}/spend.json`;

export interface SpendRow { ts: string; kind: string; model: string; costUsd: number; latencyMs: number; note?: string }

export function readLedger(): SpendRow[] {
  return existsSync(LEDGER) ? (JSON.parse(readFileSync(LEDGER, 'utf8')) as SpendRow[]) : [];
}

export function spend(row: Omit<SpendRow, 'ts'>): void {
  mkdirSync(OUT_DIR, { recursive: true });
  const rows = readLedger();
  rows.push({ ts: new Date().toISOString(), ...row, costUsd: Math.round(row.costUsd * 1e6) / 1e6, latencyMs: Math.round(row.latencyMs) });
  writeFileSync(LEDGER, JSON.stringify(rows, null, 1));
}

export function totalSpend(): number {
  return readLedger().reduce((a, r) => a + r.costUsd, 0);
}

export function imageCount(): number {
  return readLedger().filter((r) => r.kind.startsWith('image')).length;
}

/** Abort when the planned spend would cross the cap. */
export function guardBudget(plannedUsd: number, capUsd = 6): void {
  const t = totalSpend();
  console.log(`[budget] spent so far $${t.toFixed(3)} (${imageCount()} images); planned ~$${plannedUsd.toFixed(3)}; cap $${capUsd}`);
  if (t + plannedUsd > capUsd) throw new Error(`budget: $${t.toFixed(2)} + $${plannedUsd.toFixed(2)} > cap $${capUsd}`);
}

/** A one-key static clip (grounded) for rendering a single pose with the capturer. */
export function poseClip(id: string, joints: Record<JointName, Euler>, root: Partial<RootTransform> = {}): HumanoidClip {
  const r0: RootTransform = { x: 0, y: 0, z: 0, yaw: 0, ...root };
  const y = groundOffset(joints, { ...r0, y: 0 });
  const key = { tMs: 0, beatIndex: 0, joints, root: { ...r0, y }, easing: 'linear', kind: 'pose' as const };
  return { id, prompt: id, durationMs: 1, keys: [key, { ...key, tMs: 1 }] };
}
