// Human ratings: request parsing, sanitizing, the JSONL store, the record builder and the /rate + /summary routes.
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { humanScore, latestRatings, parseJsonl, parseRateRequest, sanitize, type RatingRecord } from '../../src/humanoid/calibrate/types';
import { buildRecord, RatingsStore } from '../../src/humanoid/calibrate/store';
import { applyRatingAction, isEmptyRating } from '../../src/app/humanoid/rating';
import { HumanoidRulesProvider, RulesPlanner } from '../../src/humanoid/direct';
import { compileClip, poseMeta } from '../../src/humanoid';
import { createArbiterServer } from '../../src/server/index';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const decision = new HumanoidRulesProvider().decideSync({ ...new RulesPlanner().planSync('wave hello, then take a bow'), seed: 42 }, POSES);
const clip = compileClip(decision);

const base = { ratingId: 'r_1', clipId: clip.id, prompt: 'wave hello, then take a bow' };

describe('parseRateRequest', () => {
  it('accepts a thumb and normalizes axes, tags, beats and note', () => {
    const r = parseRateRequest({ ...base, rating: { thumb: 'down', axes: { matches: 2, natural: null }, tags: ['stiff', 'stiff', 'bogus'], note: '  arms clip  ', beats: [2, 0, 0, -1, 1.5] } });
    expect(r.rating).toEqual({ thumb: 'down', axes: { matches: 2 }, tags: ['stiff'], note: 'arms clip', beats: [0, 2] });
    expect(r.settings).toEqual({});
  });
  it('rejects bad ids, empty ratings and out-of-range axes', () => {
    expect(() => parseRateRequest({ ...base, ratingId: '../x', rating: { thumb: 'up' } })).toThrow(/ratingId/);
    expect(() => parseRateRequest({ ...base, rating: {} })).toThrow(/empty/);
    expect(() => parseRateRequest({ ...base, rating: { axes: { natural: 6 } } })).toThrow(/1-5/);
    expect(() => parseRateRequest({ ...base, rating: { thumb: 'meh' } })).toThrow(/thumb/);
    expect(() => parseRateRequest({ ...base, prompt: ' ', rating: { thumb: 'up' } })).toThrow(/prompt/);
  });
  it('keeps version and settings fields it knows, drops the rest', () => {
    const r = parseRateRequest({ ...base, rating: { thumb: 'up' }, version: { sessionId: 's_1', versionId: 'v_x', n: 2, accepted: true, junk: 1 }, settings: { mode: 'decisions', system2: true, apiKey: 'sk-abc' } });
    expect(r.version).toEqual({ sessionId: 's_1', versionId: 'v_x', n: 2, accepted: true });
    expect(r.settings).toEqual({ mode: 'decisions', system2: true });
  });
});

describe('sanitize / jsonl / latest', () => {
  it('drops secret keys and redacts key-like strings', () => {
    const x = sanitize({ a: 1, apiKey: 'k', nested: { Authorization: 'Bearer abcdefghijklmnopqrstu', note: 'my key is sk-abcdefghijklmnopqrstuvwxyz ok', inputTokens: 12 } });
    expect(x).toEqual({ a: 1, nested: { note: 'my key is [redacted] ok', inputTokens: 12 } });
  });
  it('parses JSONL tolerantly and keeps the latest revision per ratingId', () => {
    const { rows, bad } = parseJsonl<RatingRecord>('{"v":1,"ratingId":"a","rev":1}\nnot json\n\n{"v":1,"ratingId":"b","rev":1}\n{"v":1,"ratingId":"a","rev":2}\n');
    expect(bad).toBe(1);
    expect(latestRatings(rows).map((r) => [r.ratingId, r.rev])).toEqual([['a', 2], ['b', 1]]);
  });
  it('humanScore averages the thumb and the mean axis', () => {
    expect(humanScore({ thumb: 'up' })).toBe(1);
    expect(humanScore({ thumb: 'down', axes: { matches: 5, natural: 5 } })).toBe(0.5);
    expect(humanScore({ note: 'x' })).toBeUndefined();
  });
});

describe('buildRecord + RatingsStore', () => {
  it('stores ids, seed, beats, settings, the server judge, and archives the clip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ratings-'));
    const store = new RatingsStore(dir);
    const req = parseRateRequest({ ...base, rating: { thumb: 'down', tags: ['weird_ending'] }, version: { sessionId: 's_1', versionId: 'v_a', n: 1 }, settings: { mode: 'rules' }, decision, clip, judge: { reward: 0.9 } });
    const clipRef = store.archive(clip.id, { prompt: req.prompt, decision, clip });
    const rec = buildRecord(req, { now: 1000, serverJudge: { reward: 0.4, tier1: [] }, clipRef });
    store.append(rec);
    expect(rec.ids).toMatchObject({ clipId: clip.id, sessionId: 's_1', versionId: 'v_a', versionN: 1 });
    expect(rec.ids.decisionId).toMatch(/^[0-9a-f]{16}$/);
    expect(rec.seed).toBe(42);
    expect(rec.judgeSource).toBe('server');
    expect((rec.judge as { reward: number }).reward).toBe(0.4);
    expect(rec.beats.map((b) => b.phrase).length).toBe(decision.plan.beats.length);
    expect(rec.settings.mode).toBe('rules');
    expect(rec.settings.plannerSource).toBe('rules');
    const arch = store.readArchive(clipRef!);
    expect((arch!.decision as typeof decision).beats.length).toBe(decision.beats.length);
    // an update keeps the archive / judge and bumps rev
    const upd = buildRecord(parseRateRequest({ ...base, rating: { thumb: 'up' } }), { now: 2000, prev: rec });
    store.append(upd);
    expect(upd.rev).toBe(2);
    expect(upd.clipRef).toBe(clipRef);
    expect(upd.judgeSource).toBe('server');
    expect(store.read()).toHaveLength(1);
    expect(store.read()[0].rating.thumb).toBe('up');
    expect(store.readArchive('../etc/passwd')).toBeUndefined();
  });
});

describe('rating UI actions (pure)', () => {
  it('toggles thumbs, axes and tags', () => {
    let r = applyRatingAction({}, { thumb: 'up' });
    expect(r.thumb).toBe('up');
    r = applyRatingAction(r, { thumb: 'up' });
    expect(r.thumb).toBeUndefined();
    r = applyRatingAction(r, { thumb: 'down', setThumb: true });
    r = applyRatingAction(r, { thumb: 'down', setThumb: true });
    expect(r.thumb).toBe('down');
    r = applyRatingAction(r, { axis: 'natural', value: 2 });
    r = applyRatingAction(r, { tag: 'too_much' });
    r = applyRatingAction(r, { tag: 'stiff' });
    expect(r).toMatchObject({ axes: { natural: 2 }, tags: ['stiff', 'too_much'] });
    r = applyRatingAction(r, { axis: 'natural', value: 2 });
    expect(r.axes).toBeUndefined();
    r = applyRatingAction(r, { beats: [3, 1] });
    expect(r.beats).toEqual([1, 3]);
    expect(isEmptyRating(applyRatingAction({ note: 'x' }, { note: ' ' }))).toBe(true);
  });
});

describe('POST /api/humanoid/rate, GET /api/humanoid/ratings/summary', () => {
  it('appends ratings, records the judge seen on SSE, and summarizes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ratings-srv-'));
    const { server, humanoid } = createArbiterServer({ hasApiKey: () => false, offlineJudge: true, log: () => {}, humanoid: { statePath: join(dir, 'state.json'), capturer: null, log: () => {} }, ratings: { dir } });
    await new Promise<void>((r) => server.listen(0, r));
    const url = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      const run = await (await fetch(`${url}/api/humanoid/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'wave hello', mode: 'rules', system2: false }) })).json();
      await humanoid.drain();
      const post = (body: unknown) => fetch(`${url}/api/humanoid/rate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const r1 = await post({ ratingId: 'r_a', clipId: run.clip.id, prompt: run.prompt, rating: { thumb: 'down', tags: ['stiff'] }, decision: run.decision, clip: run.clip, settings: { mode: 'rules' } });
      expect(r1.status).toBe(200);
      expect(await r1.json()).toMatchObject({ ok: true, rev: 1, n: 1, judgeSource: 'server' });
      const r2 = await post({ ratingId: 'r_a', clipId: run.clip.id, prompt: run.prompt, rating: { thumb: 'up', axes: { natural: 4 } } });
      expect(await r2.json()).toMatchObject({ rev: 2, n: 1 });
      expect((await post({ ratingId: 'r_b', clipId: run.clip.id, prompt: run.prompt, rating: {} })).status).toBe(400);
      const lines = readFileSync(join(dir, 'ratings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toHaveLength(2);
      expect(lines[0].realism.score).toBeGreaterThanOrEqual(0);
      expect(lines[0].judge.tier1.length).toBeGreaterThan(0);
      expect(lines[1].realism).toEqual(lines[0].realism);
      expect(existsSync(join(dir, lines[0].clipRef))).toBe(true);
      expect(JSON.stringify(lines)).not.toMatch(/sk-[A-Za-z0-9]{16}/);
      const sum = await (await fetch(`${url}/api/humanoid/ratings/summary`)).json();
      expect(sum).toMatchObject({ n: 1, thumbs: { up: 1, down: 0 }, humanReward: { minRatings: 30, active: false } });
      expect(sum.agreement.warnings.length).toBeGreaterThan(0);
      const imp = await (await fetch(`${url}/api/humanoid/ratings/import-feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versions: [{ sessionId: 's_1', id: 'v_1', n: 1, prompt: 'x', clipId: run.clip.id }, { sessionId: 's_1', id: 'v_1', n: 1, prompt: 'x', clipId: run.clip.id }, { id: 'bad' }] }) })).json();
      expect(imp).toEqual({ imported: 1, skipped: 2 });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await humanoid.close();
    }
  }, 30_000);
});
