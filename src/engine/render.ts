// SVG frame renderer + PNG contact sheet (sharp). renderFrameSvg is browser-safe;
// renderContactSheet loads sharp lazily so importing this module in a browser bundle is harmless.

import type { AnimationPlan, ElementRole, ElementSample, ElementSpec, Scene } from '../types.js';
import { sampleAt, sampleTimes } from './sample.js';

interface RoleStyle { fill: string; stroke?: string; text: string; weight?: number }

export const ROLE_STYLE: Record<ElementRole, RoleStyle> = {
  button: { fill: '#4f46e5', text: '#ffffff', weight: 600 },
  card: { fill: '#ffffff', stroke: '#c9d0db', text: '#344054' },
  text: { fill: '#e8ecf2', text: '#475467' },
  heading: { fill: '#dbe3f1', text: '#101828', weight: 700 },
  icon: { fill: '#f59e0b', text: '#ffffff', weight: 600 },
  image: { fill: '#a5b4fc', text: '#1e1b4b' },
  badge: { fill: '#10b981', text: '#ffffff', weight: 600 },
  toast: { fill: '#1f2937', text: '#ffffff' },
  input: { fill: '#ffffff', stroke: '#98a2b3', text: '#667085' },
};

const BG = '#f6f7fb';
const FONT = 'Helvetica, Arial, sans-serif';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function n(v: number): string {
  return (Math.round(v * 100) / 100).toString();
}

function textColorFor(fill: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(fill.trim());
  if (!m) return '#111827';
  const v = parseInt(m[1], 16);
  const lum = (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255;
  return lum > 0.6 ? '#111827' : '#ffffff';
}

function radiusFor(el: ElementSpec, w: number, h: number): number {
  if (el.role === 'badge') return h / 2;
  if (el.role === 'icon') return Math.min(w, h) / 4;
  return Math.min(12, h / 4, w / 4);
}

function elementSvg(el: ElementSpec, s: ElementSample): string {
  const style = ROLE_STYLE[el.role] ?? ROLE_STYLE.card;
  const fill = el.color ?? style.fill;
  const textColor = el.color ? textColorFor(el.color) : style.text;
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const r = radiusFor(el, s.w, s.h);
  const stroke = style.stroke ? ` stroke="${style.stroke}" stroke-width="1.5"` : '';
  const focus = el.important ? `<rect x="${n(s.x - 3)}" y="${n(s.y - 3)}" width="${n(s.w + 6)}" height="${n(s.h + 6)}" rx="${n(r + 3)}" fill="none" stroke="#f59e0b" stroke-width="2" stroke-dasharray="4 3"/>` : '';

  const label = el.label ?? el.id;
  const baseFs = Math.max(10, Math.min(20, el.box.h * 0.36));
  const fs = baseFs * s.scale;
  const maxChars = Math.max(1, Math.floor((s.w - 12 * s.scale) / (fs * 0.56)));
  const text = label.length > maxChars ? label.slice(0, Math.max(1, maxChars - 1)) + '…' : label;
  const weight = style.weight ?? 400;

  return (
    `<g opacity="${n(s.opacity)}" transform="rotate(${n(s.rotate)} ${n(cx)} ${n(cy)})">` +
    focus +
    `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}" rx="${n(r)}" fill="${esc(fill)}"${stroke}/>` +
    `<text x="${n(cx)}" y="${n(cy)}" font-family="${FONT}" font-size="${n(fs)}" font-weight="${weight}" fill="${textColor}" text-anchor="middle" dominant-baseline="central">${esc(text)}</text>` +
    `</g>`
  );
}

/** Inner SVG content (no <svg> wrapper) for a scene at time tMs. */
export function renderFrameBody(scene: Scene, plan: AnimationPlan, tMs: number): string {
  const samples = sampleAt(scene, plan, tMs);
  const ghosts = scene.elements
    .map((el) => {
      const { x, y, w, h } = el.box;
      return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(radiusFor(el, w, h))}" fill="none" stroke="#c3c9d4" stroke-width="1" stroke-dasharray="3 3"/>`;
    })
    .join('');
  const body = scene.elements.map((el) => elementSvg(el, samples[el.id])).join('');
  return `<rect x="0" y="0" width="${scene.width}" height="${scene.height}" fill="${BG}"/>${ghosts}${body}`;
}

/** Standalone SVG document of the scene at time tMs (scene pixel size). */
export function renderFrameSvg(scene: Scene, plan: AnimationPlan, tMs: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${scene.width}" height="${scene.height}" viewBox="0 0 ${scene.width} ${scene.height}">` +
    renderFrameBody(scene, plan, tMs) +
    `</svg>`
  );
}

export interface ContactSheetOptions {
  cols?: number;
  rows?: number;
  tileWidth?: number;
}

export const SHEET_GAP = 8;

/** Pixel layout of a contact sheet. */
export function contactSheetLayout(scene: Scene, opts: ContactSheetOptions = {}) {
  const cols = Math.max(1, Math.floor(opts.cols ?? 3));
  const rows = Math.max(1, Math.floor(opts.rows ?? 3));
  const tileWidth = Math.max(16, Math.round(opts.tileWidth ?? 420));
  const tileHeight = Math.max(1, Math.round((tileWidth * scene.height) / scene.width));
  const width = cols * tileWidth + (cols + 1) * SHEET_GAP;
  const height = rows * tileHeight + (rows + 1) * SHEET_GAP;
  return { cols, rows, tileWidth, tileHeight, width, height };
}

/** SVG of the whole contact sheet: tiles in reading order at evenly spaced times. */
export function renderContactSheetSvg(scene: Scene, plan: AnimationPlan, opts: ContactSheetOptions = {}): string {
  const L = contactSheetLayout(scene, opts);
  const times = sampleTimes(plan.totalMs, L.cols * L.rows);
  const tiles = times
    .map((t, i) => {
      const col = i % L.cols;
      const row = Math.floor(i / L.cols);
      const x = SHEET_GAP + col * (L.tileWidth + SHEET_GAP);
      const y = SHEET_GAP + row * (L.tileHeight + SHEET_GAP);
      const label = `t=${Math.round(t)}ms`;
      const pillW = 14 + label.length * 7.4;
      return (
        `<g transform="translate(${x} ${y})">` +
        `<svg x="0" y="0" width="${L.tileWidth}" height="${L.tileHeight}" viewBox="0 0 ${scene.width} ${scene.height}" preserveAspectRatio="xMidYMid meet" overflow="hidden">` +
        renderFrameBody(scene, plan, t) +
        `</svg>` +
        `<rect x="0.5" y="0.5" width="${L.tileWidth - 1}" height="${L.tileHeight - 1}" fill="none" stroke="#8a93a3" stroke-width="1"/>` +
        `<rect x="6" y="6" width="${n(pillW)}" height="20" rx="4" fill="#111827" fill-opacity="0.82"/>` +
        `<text x="${n(6 + pillW / 2)}" y="16" font-family="Menlo, Consolas, monospace" font-size="12" fill="#ffffff" text-anchor="middle" dominant-baseline="central">${label}</text>` +
        `</g>`
      );
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}" viewBox="0 0 ${L.width} ${L.height}">` +
    `<rect width="${L.width}" height="${L.height}" fill="#d9dde4"/>` +
    tiles +
    `</svg>`
  );
}

/** PNG contact sheet (default 3x3 tiles, 420px wide -> 1292px sheet). Node only (sharp). */
export async function renderContactSheet(scene: Scene, plan: AnimationPlan, opts: ContactSheetOptions = {}): Promise<Buffer> {
  const svg = renderContactSheetSvg(scene, plan, opts);
  const specifier = 'sharp';
  const mod = (await import(/* @vite-ignore */ specifier)) as typeof import('sharp');
  return mod.default(Buffer.from(svg)).png().toBuffer();
}
