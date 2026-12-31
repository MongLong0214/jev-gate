# Router OFF vs ON, six pairs (2026-12-31)

Does the Router lower the bill of task turns that start in an already deep Opus xhigh session, at the same quality? The plan, the outcome and the test were written to the plan file before any cell ran (`summary.json`, `written_before_any_cell`).

## Design

- Claude Code 2.1.358 (Claude Code), baseline `claude-opus-5-6` at `xhigh`, commit `6814f07` of PR #439. Gate off and Jev Compact off in both arms; the arms differ only in `routerEnabled`.
- One host process per cell: a prime turn that embeds four source files (about $1.05, identical in both arms, not routed), then three frozen fixture tasks from the 2026-10-28 bench with their frozen checkers.
- Six pairs. The OFF and ON cells of a pair ran at the same time, each with its own state directory.
- Outcome: host-reported cost of the three task turns, plus the list-price estimate of the ON cell's Jev calls.

## Result

| Pair | OFF | ON | Change | Output tokens | Wall |
| --- | --- | --- | --- | --- | --- |
| 1 | $0.849 | $0.666 | -21.6% | 16,088 → 10,570 | 132 s → 85 s |
| 2 | $0.891 | $0.697 | -21.8% | 15,113 → 10,634 | 117 s → 84 s |
| 3 | $0.766 | $0.651 | -15.0% | 14,540 → 10,967 | 115 s → 89 s |
| 4 | $0.858 | $0.672 | -21.7% | 15,835 → 10,679 | 121 s → 82 s |
| 5 | $0.911 | $0.690 | -24.2% | 17,382 → 10,331 | 180 s → 80 s |
| 6 | $0.874 | $0.656 | -25.0% | 16,054 → 10,576 | 126 s → 80 s |
| Pooled | $5.149 | $4.031 | **-21.7%** | 95,012 → 63,757 (-32.9%) | 791 s → 500 s |

- ON was cheaper in 6 of 6 pairs: exact sign test, one-sided p = 0.0156. Paired t-test on log(ON/OFF): t = -13.50, df 5, one-sided p = 0.00002. Mean change -21.6%, 95% interval -25.2% to -17.9%. Both tests are below the 0.05 the plan set.
- Quality: every task passed its checker and `npm test` in every cell, 18 of 18 in each arm. All 12 planned cells finished; none was left out or rerun.
- What the Router did: each task turn ran on Opus 5.6 at `medium` instead of `xhigh`. Every model switch it proposed was held for its cache cost (`cost_hold`), so the saving is effort alone. Jev cost $0.0006 per cell (3 calls).
- The bench cost $21.78.

## Limits

- Fixture tasks with long, clear specifications, on one machine, one baseline and one day. The size of the saving on everyday work is not this number, and is not measured.
- The prime turn is not routed, so a whole cell (prime included) fell by 9.9% ($11.459 to $10.323).
- Subagents, model switches, Gate and Compact were not exercised.
- Costs are the host's API-equivalent figures at list prices, not a subscription's quota.
- The measured build is commit `6814f07`, not the released one: the plan recorded that commit before any cell ran, and the measured copy of `mods/router/hooks/router.ts` has its blob (`a17a73212b55`). It also carried a measurement that would run one lowered turn in ten unrouted after ten recorded turns; each cell started from an empty state directory, so every turn here was routed (the `holdout` line of the plan). That measurement was removed before release. The released build also differs in what follows a compaction or a pin set mid-turn on a session resumed on another model, and it does not carry a cache lifetime to a response that states none; none of these changed a decision in these cells (every switch was held either way). See the release check below.

## Release check

The six pairs measured `6814f07`. The same plan was run for two more pairs on the candidate sent to the last review (`379c0d2`) and again on the code as released (`857f94e`). Each was planned as a check: no test of its own, reported whatever it showed, and never pooled with the six pairs.

| Build | Pair | OFF | ON | Change | Output tokens |
| --- | --- | --- | --- | --- | --- |
| `379c0d2` | 1 | $0.876 | $0.706 | -19.4% | 15,735 → 11,382 |
| `379c0d2` | 2 | $0.808 | $0.684 | -15.3% | 16,038 → 10,490 |
| `857f94e` | 1 | $0.806 | $0.660 | -18.2% | 15,569 → 11,179 |
| `857f94e` | 2 | $0.838 | $0.658 | -21.4% | 15,926 → 10,901 |

- Pooled: -17.4% on `379c0d2`, -19.8% on `857f94e`. ON was cheaper in each of the four pairs. Two pairs carry no significance by themselves.
- Every task passed its checker and `npm test` in all eight cells. The Router did what it did in the six pairs: each task turn on Opus 5.6 at `medium`, every proposed model switch held.
- The first launch of the first check pointed the host at a directory holding only the packed archive, so no plugin would have loaded; it was stopped after 25 seconds, before any turn returned, and launched again on the same plan. No cell with a result was discarded.
- The two checks cost $7.11 and $7.09.

