# Humanoid quality history

One row per scorecard run (scripts/quality-scorecard.ts). Realism score: 1 = indistinguishable from the real clip on every
sub-metric; "ceiling" = what a different real take of the same action scores. g/r = generated/real.
Definitions: docs/quality/README.md. Full reports: out/quality/<label>.md (not committed).

| label | date | git | realism | ceiling | dur ratio | frozen g/r | speed mean/peak | W1 rel | jerk ratio | onset spread g/r ms | pose mean/p90° | T1 pass g/r | hard fails g/r | T2 match | prefers real | cost $ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 2026-12-12 | f54fe4a | **0.420** | 0.588 | 0.37 | 0.45/0.15 | 0.88/1.34 | 1.02 | 1.00 | 13/58 | 9.4/11.2 | 0.94/0.98 | 0/0 | 0.48 | 45% (9/20) | 1.19 |
| overlap | 2026-12-12 | 71cc67d | **0.464** | 0.588 | 0.37 | 0.43/0.15 | 0.88/1.34 | 1.02 | 0.90 | 50/58 | 9.3/11.2 | 0.94/0.98 | 0/0 | – | – | 0.00 |
| timing | 2026-12-12 | ff7ea59 | **0.535** | 0.588 | 0.73 | 0.15/0.15 | 0.73/0.98 | 0.67 | 0.48 | 65/58 | 9.4/11.9 | 0.94/0.98 | 0/0 | – | – | 0.00 |
| timing-recheck | 2026-12-12 | 514a18a | **0.535** | 0.588 | 0.73 | 0.15/0.15 | 0.73/0.98 | 0.67 | 0.48 | 65/58 | 9.4/11.9 | 0.94/0.98 | 0/0 | 0.46 | – | 0.01 |
| bones | 2026-12-12 | 514a18a | **0.534** | 0.588 | 0.72 | 0.12/0.15 | 0.65/0.99 | 0.61 | 0.44 | 53/58 | 9.2/11.9 | 0.96/0.98 | 0/0 | 0.60 | – | 0.00 |
| script | 2026-12-12 | aab0e9a | **0.543** | 0.588 | 0.81 | 0.11/0.15 | 0.73/1.02 | 0.62 | 0.49 | 59/58 | 8.2/11.1 | 0.93/0.98 | 0/0 | 0.67 | – | 0.01 |
| script-easing | 2026-12-12 | aab0e9a | **0.549** | 0.588 | 0.80 | 0.11/0.15 | 0.74/1.04 | 0.61 | 0.49 | 59/58 | 8.3/11.1 | 0.96/0.98 | 0/0 | 0.67 | – | 0.00 |
| personality | 2026-12-12 | 62235ae | **0.545** | 0.588 | 0.86 | 0.12/0.15 | 0.69/0.96 | 0.62 | 0.51 | 55/58 | 8.2/11.2 | 0.94/0.98 | 0/0 | – | – | 0.00 |
| personality-rewrite | 2026-12-12 | 62235ae | **0.546** | 0.588 | 0.91 | 0.12/0.15 | 0.68/0.95 | 0.59 | 0.52 | 61/58 | 8.2/11.2 | 0.97/0.98 | 0/0 | – | – | 0.00 |
