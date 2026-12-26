// Dump the clips a commit compiles from saved bench decisions (docs/gen-bench.md "Measurement"), so a later judge can
// re-score a past pass on the clips that pass actually made, not on today's compile of its decisions.
//
//   git worktree add /tmp/wt-<commit> <commit> && ln -s $PWD/node_modules /tmp/wt-<commit>/node_modules
//   (cd /tmp/wt-<commit> && npx tsx $REPO/scripts/bench-clips.ts --root $REPO --labels l1,l2 --tag <commit>)
//   npx tsx scripts/gen-bench.ts --rejudge l1,l2 --clips-at <commit>
//   git worktree remove /tmp/wt-<commit>
//
// Runs with the current directory = the checkout whose engine compiles (its src/ is imported from there). Each label
// compiles with its own recorded env (meta.env). Writes <root>/out/bench/<label>/clips-<tag>.json.gz ({key: clip}) and
// prints how many reproduce the run's stored realism v2 logit (same clip as judged during the run, to 1e-6).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const root = val('--root')!;
const labels = val('--labels')!.split(',');
const tag = val('--tag')!;
const cwd = process.cwd();
const { compileWithEdits } = await import(join(cwd, 'src/humanoid/critic/edits.ts'));
const v2 = await import(join(cwd, 'src/humanoid/realism/v2.ts'));
for (const l of labels) {
  const res = JSON.parse(readFileSync(join(root, 'out/bench', l, 'results.json'), 'utf8')) as { meta: { env?: Record<string, string> }; runs: Array<{ key: string; judge?: { realismV2Logit?: number } }> };
  const env = Object.fromEntries(Object.entries(res.meta.env ?? {}).filter(([k]) => /^HUMANOID_|^REAL_MOTION$|^TIMELINE$/.test(k)));
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; process.env[k] = v; }
  const clips: Record<string, unknown> = {};
  let same = 0, n = 0;
  for (const r of res.runs) {
    const p = join(root, 'out/bench', l, 'decisions', `${r.key.replace(/[^\w@-]/g, '_')}.json`);
    if (!existsSync(p)) continue;
    try {
      const clip = compileWithEdits(JSON.parse(readFileSync(p, 'utf8')));
      clips[r.key] = clip;
      n++;
      // v2 as it was (root yaw, hard splits): older checkouts have no variant option and score that way already
      const lg = v2.judgeRealismV2(clip, undefined, { variant: 'v2' }).logit as number;
      if (r.judge?.realismV2Logit !== undefined && Math.abs(lg - r.judge.realismV2Logit) < 1e-6) same++;
    } catch (e) { console.log(`  ${l}:${r.key} ${(e as Error).message.slice(0, 120)}`); }
  }
  for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  writeFileSync(join(root, 'out/bench', l, `clips-${tag}.json.gz`), gzipSync(JSON.stringify(clips)));
  console.log(`${l}: ${n} clips at ${tag}, ${same}/${n} reproduce the run's realism logit (env ${JSON.stringify(env)})`);
}
process.exit(0);
