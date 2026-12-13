// Card cache on disk (docs/anchor.md): data/anchor/cards/<id>.json, one card per move. Seeded cards (source 'seed')
// are hand-reviewed and never overwritten by the writer; LLM cards are written on the first miss and reused.
// Uncatalogued moves are found by name: data/anchor/cards/_names.json maps a normalized move name / prompt to an id.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeCard } from './card.js';
import type { MoveCard } from './types.js';

export const DEFAULT_CARD_DIR = fileURLToPath(new URL('../../../data/anchor/cards', import.meta.url));

const normKey = (s: string) => s.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();

export class CardStore {
  private readonly mem = new Map<string, MoveCard>();
  constructor(readonly dir = DEFAULT_CARD_DIR) {}

  private path(id: string) { return `${this.dir}/${id.replace(/[^\w-]/g, '_')}.json`; }

  get(id: string): MoveCard | undefined {
    const m = this.mem.get(id);
    if (m) return m;
    const p = this.path(id);
    if (!existsSync(p)) return undefined;
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8'));
      const card = normalizeCard(raw, { id, source: raw?.source === 'seed' ? 'seed' : 'llm' });
      this.mem.set(id, card);
      return card;
    } catch {
      return undefined;
    }
  }

  /** Write a card (a seed is only replaced when `force`). Returns the stored card. */
  put(card: MoveCard, force = false): MoveCard {
    const old = this.get(card.id);
    if (old?.source === 'seed' && card.source !== 'seed' && !force) return old;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.path(card.id), JSON.stringify(card, null, 2) + '\n');
    this.mem.set(card.id, card);
    return card;
  }

  private names(): Record<string, string> {
    const p = `${this.dir}/_names.json`;
    try { return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Record<string, string>) : {}; } catch { return {}; }
  }
  /** Id cached for an uncatalogued move name or prompt. */
  idFor(nameOrPrompt: string): string | undefined {
    return this.names()[normKey(nameOrPrompt)];
  }
  remember(nameOrPrompt: string, id: string): void {
    const n = this.names();
    n[normKey(nameOrPrompt)] = id;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.dir}/_names.json`, JSON.stringify(n, null, 1) + '\n');
  }

  list(): MoveCard[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => this.get(f.slice(0, -5))).filter((c): c is MoveCard => !!c);
  }
}
