// Judge meta-benchmark CLI (docs/judges.md). See scripts/judge-bench-lib.ts for the commands and judges.
//   npx tsx scripts/judge-bench.ts build | render [--set s] | run <judges> [--set s] [--yes] [--conc n] | report | history-build | history-report
import { build, CLIP_JUDGES, PAIR_JUDGES, initSampler, initScorecard, loadSet, render, runClipJudge, runPairJudge, cmd, argv, val } from './judge-bench-lib.js';
if (cmd !== 'build' && cmd) await initSampler().catch((e) => console.warn(`[judge-bench] sample.ts unavailable (${(e as Error).message}); tier1/tier3 need it`));
if (cmd === 'build') await build();
else if (cmd === 'render') await render(loadSet());
else if (cmd === 'run') {
  const L = loadSet();
  const conc = Number(val('--conc') ?? 8);
  const which = (argv[1] ?? '').split(',').filter(Boolean);
  if (which.includes('scorecard')) await initScorecard();
  for (const j of which) {
    if ((CLIP_JUDGES as string[]).includes(j)) await runClipJudge(L, j as never, conc);
    else if ((PAIR_JUDGES as string[]).includes(j)) await runPairJudge(L, j as never, conc);
    else console.log(`unknown judge ${j}`);
  }
} else if (cmd === 'report') {
  const { benchReport } = await import('./judge-bench-report.js');
  await benchReport(loadSet('bench'));
} else if (cmd === 'history-build') {
  const { historyBuild } = await import('./judge-bench-history.js');
  await historyBuild();
} else if (cmd === 'history-report') {
  const { historyReport } = await import('./judge-bench-history.js');
  await historyReport(loadSet('history'));
} else if (cmd) console.log('usage: judge-bench.ts build | render | run <judges> [--yes] | report | history-build | history-report');


