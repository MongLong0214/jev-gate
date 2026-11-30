# Installed plugin OFF versus ON on both hosts (deep session, three tasks)

2026-11-30. **Two predeclared pairs per host, 8/8 cells completed, 24/24 task results pass the frozen checker and `npm test`.** Each cell is one session: a priming turn that embeds four source files (about 76K input tokens on Codex and 92K on Claude Code, each with the host's own prompt), then three frozen fixture tasks (`interval-subtract`, `atomic-ledger`, `dependency-order`). OFF disables the plugin; ON is the plugin as installed on the machine (Gate auto, Router on, Compact on, Astra/Fable automatic targets off). Baselines: Codex 0.172.0 `gpt-6.2-sol` xhigh on a ChatGPT Pro login, Claude Code 2.1.332 `claude-opus-5-5` xhigh. Arm order off, on, on, off. No cell was dropped, retried or replaced.

Primary metric, fixed in each plan before any cell: the sum of the three task turns.

| Codex (standard credits) | OFF | ON | Change |
| --- | ---: | ---: | ---: |
| Pair 1 task turns | 7.654 | 3.883 | **−49.3%** |
| Pair 2 task turns | 7.575 | 4.838 | **−36.1%** |
| Both pairs | 15.229 | 8.721 | **−42.7%** |
| Tokens, provider + Jev, pair 1 | 1,333,474 | 893,942 | −33.0% |
| Tokens, provider + Jev, pair 2 | 1,249,436 | 1,265,117 | **+1.3%** |
| Whole session incl. priming turn, pair 1 / pair 2 | 11.927 / 11.759 | 8.062 / 8.959 | −32.4% / −23.8% |
| Task wall time, pair 1 / pair 2 | 300 s / 308 s | 160 s / 199 s | |
| Checker and npm test | 6/6 | 6/6 | |

| Claude Code (host-reported USD, Jev at list price added) | OFF | ON | Change |
| --- | ---: | ---: | ---: |
| Pair 1 task turns | 1.557 | 1.176 | **−24.5%** |
| Pair 2 task turns | 1.804 | 1.069 | **−40.7%** |
| Both pairs | 3.361 | 2.245 | **−33.2%** |
| Tokens, host + Jev, pair 1 | 1,782,223 | 1,382,583 | −22.4% |
| Tokens, host + Jev, pair 2 | 2,912,992 | 1,093,012 | −62.5% |
| Whole session incl. priming turn, pair 1 / pair 2 | 3.070 / 3.551 | 2.672 / 2.541 | −13.0% / −28.4% |
| Task wall time, pair 1 / pair 2 | 263 s / 270 s | 101 s / 84 s | |
| Checker and npm test | 6/6 | 6/6 | |

Codex credits are token counts priced at `CODEX_CREDIT_RATES` (`src/codex/route-cost.ts`): they are not an observed quota change and not API USD. OFF usage is the host's `thread/tokenUsage`; ON usage is the plugin's per-request record, which matched the host's root total on every task turn (0 requests with incomplete usage). Jev requests are billed by TypeSafe, not in credits: 13 and 17 calls per ON cell on Codex (60,379 and 83,565 tokens), 6 per ON cell on Claude Code (about 19,700 tokens), under 0.004 USD per cell at the `JEV_PRICING` list price.

## What moved

- **Codex.** The Router ran 23 of the 24 task-turn root requests on `gpt-6.1-terra` medium and one on `gpt-6-luna` high instead of `gpt-6.2-sol` xhigh. The first Terra request of a cell re-read about 63K tokens uncached, so the first task saved nothing (2.324 → 2.256 credits in pair 1, and 2.452 → 2.824, a loss, in pair 2) and the next two carried the saving (2.4–2.9 → 0.8–1.0). In pair 2 the ON arm made more requests and its raw token count is slightly above OFF; the credit total still fell because those tokens ran at Terra rates.
- **Claude Code.** The Router moved the first two task turns to Sonnet medium and kept Opus at medium effort on the third (`cost_hold`). The second Sonnet turn returned to Opus at its third request in both ON cells (`baseline_reach`, #274) and wrote about 47K tokens to the Opus cache (about 0.4 USD), which is most of that turn's cost.
- **Gate A** kept every task direct on both hosts (`admission_not_worth`: the cost model estimated a loss), so no worker ran and Gate B was not exercised.
- **The priming turn was not routed** on either host (prompt above the send cap: Router `input_too_large`, Gate A `admission_delivery_failed`) and costs the same in both arms, which is why the whole-session change is smaller than the task-turn change.

## Limits

Two pairs per host: a direction, not a size. The OFF arm itself varied between pairs (Claude Code OFF made 17 requests in pair 1 and 25 in pair 2), which is as large as the gap between the pairs' results. The fixtures are reused development tasks with long self-contained specifications (frozen 2026-10-28), not held-out work and not a sample of real sessions; the saving realized on everyday work is a separate measurement. Server cache was not cleared between cells. Claude Code ran headless with classic tools and no user memory, MCP servers or CLAUDE.md. The Codex ON arm ran the working tree of `fix/codex-latest-host` (base `bc6a456`, uncommitted) built over the installed 0.8.83; the changed worker-dispatch, check-observation, doctor and trace-path code did not run in these cells. The Claude Code ON arm is the released 0.8.83.

No cell reaches a host compaction, so these numbers say nothing about Compact. A separate functional check on Codex (the 16 tool-output fixture of `tests/codex/compact-runtime.test.ts`, injected into a live thread, n=1) showed the installed plugin applying Compact on the inference and native paths with the same answers before and after; the first request's input was 52,959 tokens with the plugin off and 39,736 with it on. The plugin's own serialized estimate for that request (50,191 tokens removed) was about 3.8 times the observed 13,223. That fixture is synthetic and built to contain duplicates.

## Follow-up: Claude Code root switch priced without an output forecast

The Sonnet switch above was allowed on the priming turn's 40,654-token output, taken as each later request's output (its turns then averaged about 840 output tokens per request). The branch now counts no output saving in a root switch's worst case (`src/route-cost.ts`); the provider's cache prices and TTLs were checked against the official pages first and the code's price table matched them. A plan recorded before any cell (`~/.jev-gate/bench/2026-11-30-claude-onoff-fix/plan.json`) re-ran only the ON arm, about an hour after the cells above, with the same fixtures, options and host, on that working tree (packed by `scripts/pack.mjs`). Both cells finished, 6/6 tasks pass.

| Claude Code, task turns, USD incl. Jev | cell 1 | cell 2 | pooled | vs OFF |
| --- | --- | --- | --- | --- |
| OFF (above) | 1.557 | 1.804 | 3.361 | |
| ON, released 0.8.83 (above) | 1.176 | 1.069 | 2.245 | −33.2% |
| ON, output not forecast | 1.021 | 0.915 | 1.936 | −42.4% |

Every turn of both new cells held the Sonnet switch (`cost_hold`) and ran Opus at a lower effort (medium, high, medium). No Opus cache rewrite followed: the second and third turns cost 0.220 to 0.229 USD each (released ON 0.188 to 0.534, OFF 0.413 to 0.777). The first turn stayed the dearest (0.565 and 0.467 USD; it writes the files it reads, 42K to 46K tokens, in both arms). Host tokens rose against the released ON arm (1.55M and 1.25M against 1.36M and 1.07M) while cost fell, because cache reads on Opus are cheap and a cold Sonnet write is not. Same limits as above, and OFF was not re-run beside these cells. Replaying the same rule over 1,120 root turns of this machine's transcripts (cold switch from Opus, actual later outputs, return to Opus) found the old forecast had allowed 10 Sonnet switches, all dearer than staying, and 32 of 229 Haiku switches dearer than staying; without it the 144 Haiku switches allowed all saved, and 7.2 USD of the old rule's net Haiku saving is given up.

[summary.json](summary.json) has every planned cell, per-task usage, the route and Gate A decisions and source hashes. Raw materials, frozen plans and the report scripts: `~/.jev-gate/bench/2026-11-30-codex-onoff/` and `~/.jev-gate/bench/2026-11-30-claude-onoff/`. No release or publish.
