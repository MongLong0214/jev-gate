# Changelog

## v0.8.94 — 2026-12-31 — A compaction keeps a held model switch on the baseline; the Router alone measured on six OFF/ON pairs

- A root model switch held for its cache cost was released when the host compacted the turn. A compaction leaves no cache for any model, so whichever model answers next writes the whole context, and the next turn starts on the baseline, which after a switch writes it a second time. Over 2026-12-28 to 12-31 the 4 Opus turns a compaction moved to Sonnet served 2, 26, 5 and 1 requests and each was followed by an Opus write of 128K to 206K tokens: $8.46 against $7.29 for staying, at list prices. The switch now stays held (`baseline_return`) and the turn goes on at the effort it was sent at. A turn whose first request named no effort goes on with none.
- A session resumed on another model is still returned to its own pair after a compaction. A pin (`ANTHROPIC_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL`) set after such a turn's first request is no longer put back over: from the step that sees it, the turn goes out as the host sends it (`model_pinned`, `effort_pinned`). Until now the return went over a pin set mid-turn.
- Doctor and the dashboard counted the Router's decisions as fired and its requests as applied (82 beside 122 on 2026-12-31). Applied is now counted once per turn or subagent.
- Measured (`bench/results/router-proof-2026-12-31`): six OFF/ON pairs of three fixture tasks after a priming turn, Claude Code 2.1.358, Opus 5.6 at `xhigh`, Gate and Compact off in both arms. Task-turn cost $5.149 off, $4.031 on: -21.7% (95% interval -25.2% to -17.9%; lower in six of six pairs, sign test p = 0.016), output tokens -32.9%, every task check passing in both arms. Every task turn ran at `medium` and every proposed model switch was held, so the saving is effort alone. Those pairs ran on commit `6814f07`; two more pairs on the code as released gave -18.2% and -21.4%. Fixture tasks on one machine at list prices: the saving on real work is not measured.
- Not in this release: a measurement that would run one lowered turn in ten unrouted and compare the groups, and the carrying of a cache lifetime to a response that states none (all 105 root decisions of 2026-12-28 to 12-31 priced an unknown lifetime). Review found both unreliable, and they were withdrawn. The third and last review round ended with three findings on the pin handling and the lifetime carrying; the repair for them (the pin rule above, and the removal of the carrying) was tested against the reviewers' sequences and was not reviewed again.

## v0.8.93 — 2026-12-30 — Keep native Codex requests moving across large uploads and plugin changes

- Fix a local 502 when a Codex request or its decoded zstd body exceeds 32 MiB ([#437](https://github.com/MongLong0214/jev-gate/issues/437)). The limit now applies only to inspection. Forward large and unreadable uploads unchanged, including chunked requests and native compaction. Preserve upstream errors and never replay an inference.
- Defer helper replacement between tool calls in a live native turn. On confirmed disable or removal, restore owned settings for new sessions. Keep the old address available for native traffic for up to one hour of inactivity, with routing, content inspection and worker dispatch off. Preserve owner edits on reactivation.
- Report skipped inspection and observed usage separately. Scripted local tests verify delivery and recovery. They do not measure live token savings.

## v0.8.92 — 2026-12-29 — Route native Codex effort updates and show token coverage

- Route ordinary Codex reasoning updates with the default native feature settings ([#433](https://github.com/MongLong0214/jev-gate/issues/433)). Keep the request-level effort, replay prior edits on an exact prefix, check model support and preserve opaque histories, scripted runs and persistent mode.
- Show disabled or duplicate installations, host startup failures, submitted routes, skip reasons and token coverage in Codex doctor. Account for bounded JSON responses alongside event streams. An echoed request-level effort cannot verify an update.
- Recover a Linux helper whose process exited before its parent reaped it. Keep dashboard snapshots current when filesystem watchers are unavailable.
- Exercise the current native routing path and the Claude cost hold in local fixture tests. The new Codex wire tests use scripted responses and measure no live token savings.

## v0.8.91 — 2026-12-23 — A switch released by a compaction runs, and is recorded, at the effort the host sends

- A root model switch held for its cache cost is released when the host compacts the turn. The Router then named the switch's own effort, but the host sends a turn's effort from its first request to its last, whatever a later step names; only the model changes. On 2026-12-22 six turns that began on Opus 5.6 at `xhigh` moved to Sonnet 5.6 this way: 66 requests recorded at `low` or `medium` went out at `xhigh`. The switch now runs on the effort of the turn's first request and the record says so (`turn_effort`). It stays held where that effort is below the one it was chosen with, or one the target does not take unconditionally (Haiku 5.5 at `xhigh` or `max`), which until now was sent under another name.
- Observed on Claude Code 2.1.356 against a fixture API: in eight cases on Opus 5.5, Opus 5.6 and Sonnet 5.6, at the root and in a subagent, an effort named after the first request never reached the wire, while a model did. In 255 root turns of this machine's traces none changed its effort midway. The compaction test had missed this because its first request ran at the same effort as the switch; it now also covers a different one (`tests/claude/router-compact-runtime.test.ts`).
- Doctor rated Gate A `fail` for 24 hours after an outage that was over, and said to check the API key. One unbroken run of failures that at least three later calls answered after is now a warning with its start, end and codes, and only the other calls are held to the 10% error limit. An outage still going on, and errors spread between answers, still fail. The case behind it: 70 `network` failures in a row on 2026-12-22 while the Mac's login session was logged out, when new processes had no system DNS and the running host still did.
- Measured saving: none. The 66 requests' output was 1.15 USD in all at list price.

## v0.8.90 — 2026-12-23 — Subagents from before a plugin reload are routed again; a new model's effort is lowered from its first session

- A plugin reload or a resumed session starts the Router with no record of the subagents already there, and every later message to one ran native (`child_unregistered`, `native_child`). In this machine's traces of the 20 hours to 2026-12-23 that was 14 runs of 7 teammates of one session, about 37 USD in all at list price. Such a subagent is now assessed at the first step of its next message, on that message alone: the contract it was spawned with is not known and is left out. A run already in progress at the reload stays native, as do a fork this process started, a first step whose conversation holds no earlier answer, and a completion notice with no known message before it. The effort its conversation is cached at is not known either, so it is held at the one it arrives with unless a change is known to keep the cache. The same holds for a subagent whose first step ran before its spawn landed.
- A lower root effort on a warm cache waited, for each model, until an effort change on that model had been seen to read the cache, so a new model started over: 61 root turns on Opus 5.6 were held (`cache_preserved`, `capability_unknown`) before its first hit on 2026-12-22, though Opus 5.5 had 80 of 80. What the host does not report is whether the account may change effort within a conversation, and a hit on any model shows that. A model with no observation of its own now takes it (`effort_cache_basis: other_model`) on Claude Code 2.1.288 or later with a first-party credential; a gateway, disabled betas or an observed miss on the model itself still hold. In the same traces all 54 effort changes on Opus 5.6 and all 5 on Sonnet 5.6 kept the cache.
- Observed on Claude Code 2.1.356 against a fixture API: a message sent from a resumed session to a subagent of the earlier process was assessed without its contract and, with no cache evidence, ran at the session's effort (`tests/claude/router-child-message-runtime.test.ts`). Measured saving: none.

## v0.8.89 — 2026-12-22 — Opus 5.6, Sonnet 5.6 and GPT-6.3 Astra; a message to a finished subagent is routed

- A subagent was routed in its first run only. A message sent to a finished or idle subagent starts a new run, which the host opens at the session's own effort, and that run stayed native. It is now assessed once, at its first step, from the message and the first 2,000 characters of the contract the subagent was spawned with, each only when it passes the secret screen; the effort is carried through the run (`later_run: true` in `child_route`). The model chosen at the spawn stays. Where an effort change is not known to keep the prompt cache, the run is not set below the effort that cache was written with. A background completion notice is judged by the last message, never as one. A run whose text the host does not give and a subagent spawned in an earlier process stay native.
- Once 64 subagent loops had ended, a long session stopped asking about the effort of new ones. That limit is gone; up to 256 subagents are kept for their later runs.
- Claude Opus 5.6 and Sonnet 5.6 (Claude Code 2.1.354 or later) are the current Opus and Sonnet, at all five effort levels. Opus 5.5 and Sonnet 5.5 stay served: an older host keeps them, and so does a session that runs on 5.5, since 5.6 can be off for an account. One version of each family is a candidate (`other_version` counts the rest); a host alias or a tier option that names a version decides it. Until now a 5.6 session was assessed as 5.5 or not at all. Doctor checks the versions the installed host runs. `models:update` keeps the version before the newest and retires older ones.
- Codex: `gpt-6.3-astra` is the frontier model (200, 10 and 1000 credits per million input, cached input and output tokens). Codex 0.177 marks it as the account's default, which made it the standard worker tier; without the Astra opt-in every Gate worker was then refused with "No eligible automatic child model". A frontier model is no longer taken as the standard tier. A root in Persistent mode keeps its model and effort; how the host sends that mode was not observed.
- Known limit, not changed here: Codex 0.179.0 opens a session's first request with a `configuration_update` item, and the Router and Compact leave a request that carries one native. With that version's default settings Codex requests are not routed (#433); v0.8.88 behaves the same. The CI connection test turns the native feature off (`reasoning_effort_override = false`), so it does not cover that default.
- Observed on Claude Code 2.1.354 against a fixture API: a message to a finished subagent ran at `low` under an `xhigh` session (`tests/claude/router-child-message-runtime.test.ts`). After a function Compact on Opus 5.6, the first request is refused once, because the kept tail's thinking belongs to the conversation before the digest; the host removes the thinking, sends it again and keeps it removed. On Codex 0.177.4 the native runtime tests pass (30), of which 8 failed on v0.8.88.
- In seven days of this machine's transcripts to 2026-12-22, later runs of subagents were about 896 of 1,643 USD at list price (55%). That is the spend now assessed, not a saving. Measured saving: none.

## v0.8.88 — 2026-12-08 — A Fable session's subagents route down instead of being refused

- Every subagent a Fable root started without a model of its own was refused: "Subagent spawn denied by a plugin: Automatic dispatch could not be verified" (signal `I-20261208-c72dd9`, a be-dev run on host 2.1.339 with v0.8.87). Its Explore spawns logged `spawn skipped: baseline_unknown` and then `spawn_denied reason: restricted_baseline`: Explore's families left Fable out, and any automatic spawn whose baseline was Fable was refused while `routerAllowFable` was off, its default. Fable is no longer a restricted model and has no option. It is a target only when the baseline (the root, or the spawn's own model) is already Fable: from an Opus, Sonnet or Haiku baseline it is never a candidate (`fable_above_baseline`), so no lower session is routed up to it. A Fable root and its children are asked about Opus, Sonnet and Haiku and route down as any other. A spawn that names `model: "fable"` still runs as named with only its effort routed; its skip reason is now `explicit_fable` (was `explicit_restricted`). A retired (legacy) baseline is still refused `restricted_baseline`.
- Removed: the `routerAllowFable` plugin option, the standalone Router's `allowFable` option, the `CLAUDE_PLUGIN_OPTION_ROUTERALLOWFABLE` read in Gate allocation and dispatch policy, the `allow_fable` record field and the bench's `--frontier` flag. A value left in an existing install is ignored. Codex Astra (`allowAstra`, `frontierEnabled`) is unchanged.
- Codex: the publisher raised GPT-5.6 Sol's standard credit rate to 125 input, 12.5 cached input and 750 output per million tokens (was 100, 10, 500); `CODEX_CREDIT_RATES` follows it. This was the CI `models` failure since v0.8.86.
- Measured: none. Covered by unit tests, including the Explore and general-purpose spawns under a Fable session that were refused.

## v0.8.87 — 2026-12-04 — Built-in tools used only on request wait behind ToolSearch

- Every request re-sends the schema of each tool the engine lists in front, whether the model calls it or not; HarnessTax (arXiv 2612.05657, §6.2) finds such definitions in every call's cost. The plugin's hooks module now answers `tool.describe` for built-ins a model calls only when a person, a slash command or a skill asks for one by name (`ReportFindings`, `ScheduleWakeup`, `SendFeedback`, `ShareOnboardingGuide`, `PushNotification`, `RemoteTrigger`, `CronCreate`, `CronDelete`, `CronList`, `DesignSync`, `PublishPlugin`): one the engine lists in front moves behind ToolSearch, where only its name is sent and the model loads it when it needs it. Every other tool, a plugin's or an MCP server's tool of the same name, and `Workflow` (other plugins' skills run it) keep the engine's placement. The answer is fixed for the session, so the prompt cache holds. There is no option: Compact and the Router can both be off and it still applies.
- Measured on Claude Code 2.1.336 with `claude -p --strict-mcp-config` on Haiku: the first request of a fresh session went from 41,126 tokens with the installed v0.8.86 to 38,033 with this checkout loaded by `--plugin-dir` (−3,093; a probe module with the same rule: 41,008 to 37,875). The engine listed `ReportFindings`, `ScheduleWakeup` and `ShareOnboardingGuide` in front. None of the listed tools was called, at the top level or from a Code Mode script, in this machine's 48 hours of transcripts to 2026-12-04. In an interactive Code Mode session (Sonnet, `JEV_GATE_MODE=off`) the first request went from 34,273 to 32,934 tokens (−1,339). Any effect on a skill that names one of these tools (one ToolSearch the first time) was not measured.

## v0.8.86 — 2026-12-04 — The Router asks about a plugin agent's model

- A plugin's agent (`<plugin>:<name>`, for example `claude-security:scan-researcher`) was never asked about its model: the Router read a custom agent's file only from `.claude/agents` and the user's agents directory, so a plugin's agent read as `type_unverified` and kept its parent's model, with only its effort routed. It is now read from `agents/<name>.md` in its plugin's install that the session loads (the user's, or a project install for the session's directory, as the host's `plugins/installed_plugins.json` lists them) and is assessed as a user agent is: `inherit` or no `model:` is the parent's model, a declared model is its ceiling. Installs whose files differ, a file whose `name:` names another agent, a missing or unreadable registry or file keep the agent's model, as before. A plugin agent whose file declares `inherit` now also inherits the session's native model when the root runs on the Router's drift, as a user agent does. Jev Gate's own workers keep their Gate path.
- Observed: over 30 hours to 2026-12-04 on this machine, 165 Claude Security plugin agents (130 `scan-researcher`, 35 `scan-verifier`, both `model: inherit`, `effort: xhigh`) ran on Opus for about 230 USD at list price; every one of their spawn records reads `model_asked: false` with one offered model. Measured: none. Whether Jev moves them off Opus is not known until they run.

## v0.8.85 — 2026-12-03 — A background worker stopped on screen releases its reservation

- A background worker the person stopped on screen ends with no TaskStop call and no SubagentStop, so Jev Gate kept its reservation (#427). The job read as running, later prompts in that session were answered as a conversation beside it, and a new dispatch of the same task was refused `task_active` with no way out: a worker already stopped cannot be stopped with TaskStop. The host's killed notice for that worker now ends it as a TaskStop does: the execution is recorded `cancelled` (`worker_cancelled`), its reservation is released and the job's outcome is `incomplete`. The notice settles it once it is proven the host's under the #281 rule (on host 2.1.335 by the launch receipt it names, since that host sends no `source`), and only for the launch it names, by task and launching call. A notice that could not be proven is caught at the root's next prompt, Stop or Agent call by the host's own notice row in the transcript (`promptSource: "system"`, `origin.kind: "task-notification"`); a person's copy of the XML is never such a row. A worker stopped on screen after its verdict keeps that verdict, and the stop is recorded once, as for a TaskStop (#416). `background_terminal` records name what proved the stop (`stop_basis`: `task_stop`, `killed_notice` or `notice_row`).
- As under #281, a person's exact copy of a launch's killed notice that arrives before the host's is taken as that notice; it now also ends that launch's reservation.
- The `task_active` refusal said "cancel it in the session first", which cannot be done for a worker already stopped. It now says to wait or stop the worker with TaskStop, and that a worker stopped outside the session is released when the host's stop notice for it arrives.
- Observed: the session behind #427 (host 2.1.335, Code Mode, the worker dispatched from a script) still held the stopped worker's reservation with its killed notice already taken as the host's. Run on that session's transcript, the new row reader finds that one launch (about 20 ms over its 8 MiB tail) and nothing for another call or session. A stop on screen was not reproduced on a running host. Measured: none.

## v0.8.84 — 2026-11-30 — A root switch is priced without an output forecast; Codex 0.172.0 checks, worker status and hook approval

- A root model switch on Claude Code is allowed when it costs no more than staying over the requests it may serve. Each of those requests was taken to produce the newest request's output, so the switch counted that output's price difference as saved every time. The newest output does not predict the next ones: over 1,120 root turns of 14 days of this machine's transcripts to 2026-11-30, the request before a turn out-produced the mean of the turn's first two in 59%, by 1.3x at the median. In the OFF/ON run below a cold Opus to Sonnet switch was allowed on the priming turn's 40,654-token output; its turns then averaged about 840 output tokens per request, the switch paid a one-hour Sonnet cache write, and the turn after it returned to Opus (`baseline_reach`) with a 47K-token Opus write. The worst case now counts no output saving (`src/route-cost.ts`; `output_basis` is always `scenario_zero_to_previous_output`). Replaying those turns as cold switches from Opus with their actual later outputs and a return to Opus: judging by the newest output allowed 10 Sonnet switches, all dearer than staying, and 229 Haiku switches, 32 dearer than staying; with none, the 144 Haiku switches allowed all save, and 7.2 USD of the old rule's net Haiku saving is given up. A switch whose cache is already warm, an effort change and Codex are not affected: Codex and a subagent spawn already counted none.
- Codex 0.172.0 wraps a command that holds a single quote in double quotes (`/bin/zsh -lc "rg -n '"'^'"\\s*export…"`). A worker's check was attributed to its observed run only in the single-quoted form, so such a check read as another command. The wrapped command is now read as one shell word, either quoting; an expansion, a second word or a suffix still leaves the observed command as it is.
- `jev_agent action=status` for a background worker whose native turn was read as in progress answered "Worker execution is unconfirmed …", the wording of a failed collection. It now answers that the worker is still running and how to collect again; a turn that was not read, or another turn, keeps the unconfirmed wording. A status or cancel call with extra arguments names the two it takes.
- Codex 0.172.0 roots name an owned profile without the plugin prefix (`worker` for `jev-gate:worker`), which was answered "Invalid owned Agent input". The bare name of an existing profile is now that profile; an unknown name is still refused.
- Codex stops running a plugin's hooks when their content changes, which every plugin update does, until `/hooks` approves them again; doctor reported hook trust as unverified. Doctor now reads the native `hooks/list` (a read, like `model/list`) and fails when an installed, enabled Jev Gate hook is not approved, naming how many and the action. No listed hook or an unread list stays a warning.
- Codex records no longer follow Claude's `JEV_GATE_TRACE_DIR`. Claude setup exports that variable, so a Codex started inside a Claude session recorded where the dashboard and doctor do not look. `JEV_CODEX_TRACE_DIR` still moves them.
- The Codex README names 0.172.0 as the tested host and lists the efforts it reports for `gpt-6.2-sol`, `gpt-6.2-astra` and `gpt-6.1-terra`.
- Measured, on development fixtures only (`bench/results/onoff-2026-11-30/`): one session per cell, an un-routed priming turn and three frozen fixture tasks, two OFF/ON pairs per host, 8/8 cells finished, 24/24 tasks pass. Sum of the three task turns: Codex 0.172.0 (`gpt-6.2-sol` xhigh, standard credits priced from token counts, not an observed quota change) 15.229 to 8.721, −42.7% (pairs −49.3% and −36.1%; tokens −33.0% and +1.3%). Claude Code 2.1.332 (Opus 5.5 xhigh, host USD plus Jev at list price) 3.361 to 2.245 with v0.8.83, −33.2% (pairs −24.5% and −40.7%). With the output change above, the ON arm alone was run again about an hour later from a plan recorded first: 1.936, −42.4% against the same OFF cells, 6/6 tasks pass; OFF was not run beside it, and host tokens rose against the v0.8.83 ON cells (1.55M and 1.25M against 1.36M and 1.07M). Two pairs give a direction, not a size; the fixtures have long self-contained specifications and are not a sample of real sessions. The saving on everyday work is not measured by this (the last reading of this machine's records, 2026-11-26 and 11-27, was about 2 to 4.5% of spend). The Codex changes above other than routing did not run in these cells and are covered by unit tests.

## v0.8.83 — 2026-11-26 — Routed effort observed after a host compaction; a switch runs at the nearest effort its target accepts; the A/B reader finds routed requests

- Observed on Claude Code 2.1.332 with the real CLI against a fixture API (`tests/claude/router-compact-runtime.test.ts`, run with `JEV_CLAUDE_E2E=1`): once a turn's context passes the window, the host sends a summary request on the native model and effort (Opus at xhigh in the test) and goes on with the same turn. Under v0.8.82 the requests after it went out on the turn's routed pair: an effort route stayed on medium, and an Opus to Haiku switch held for its unknown cache cost moved to Haiku once the compaction left no cache warm. The transcript's api-request rows give the same effort for each. With the v0.8.81 rule, which stopped the turn at a reset, the same test sends xhigh after the compaction. The summary request is no turn step, so it stays on the native pair.
- A model switch whose effort answer fell short of its threshold keeps the baseline's effort. When the target does not take that level (Opus at xhigh to Sonnet, which takes no xhigh unconditionally), the switch was dropped as `pair_invalid` and the turn stayed native. It now runs at the deepest level the target accepts below the baseline's (Sonnet at high), with effort reason `nearest_below`. An invalid effort answer, an effort lock, a risk hold or effort routing off still keep the native call, and the effort is never deeper than the baseline's. In the Router records of 2026-11-24 and 11-25, 4 root decisions ended `pair_invalid`, each with its effort answer short of the threshold: one Opus-at-xhigh turn whose capability answer chose Sonnet, which now selects Sonnet at high, and three on a Sonnet-at-xhigh baseline that kept its model and are unchanged. This is read from the recorded answers, not replayed. A cache-cost hold still applies to such a switch: like any held switch, the turn then runs the pair the answers choose with the model kept (Opus at the effort its own answer cleared), where the dropped switch left it native.
- A held switch's root record gave the proposal's effort reason next to the kept pair's effort, which is what runs. It now gives the kept pair's own effort reason; the proposal's stays in `proposed_patch` and `selection`.
- The A/B bench reader (`src/bench/ab.ts`) attributed a routed root request by `request_id`, which the Router never writes: its `root_result` names the transcript's api-request as `request_ref`. No routed request was attributed, so a condition D cell that switched models read as a model mismatch. It now joins `request_ref` to the transcript's `requestRef`, and reads a turn resumed after a context reset from its `root_resume` record (#424).
- Measured: none (no token or cost measurement). The compaction behaviour above is observed with a fixture API, not on a live session.

## v0.8.82 — 2026-11-26 — Keep routing a turn through a compaction; doctor names a live Jev outage

- When the host compacted a routed root turn mid-turn, the Router stopped the turn (`context_reset`) and the rest of it ran on the baseline model and effort. Right after a compaction no prompt cache is warm for any model, so what held a switch back or cut it short (a cold write on the target, `cost_hold` and `cost_unknown_hold`; a return to the baseline's cache, `baseline_reach`; `return_effort`; the warm-effort floor) no longer applies. An assessed turn now goes on with its own selection for the rest of the turn, including a model switch held for cache cost, and a `baseline_reach` stop is lifted. A turn still being assessed, or one without a selection, stops as before. The root `context_reset` record carries `continued`, the number of turns that went on (a selection whose only part a pin already stopped does not), and the first step a resumed turn applies records `root_resume` with that selection and its reasons; doctor's `router_cost` and `router_released` and the dashboard read the turn's routing from it onward, and `router_cost` prices a cache from before a reset as cold for either model. A selection that a pin or allowlist change stops at the resume records no `root_resume`. A held switch makes no host read before the reset, so a slow read cannot spend the step's budget and leave nothing to resume. In the local records of 2026-11-23 to 11-26, one turn routed from xhigh to medium ran 29 requests on medium, then 195 on xhigh once the host compacted it; of 37 root model downgrades proposed, 2 applied.
- Doctor's `gate_a` check fails when the newest three or more Jev calls of Gate A and the Router (Claude and Codex) all failed, whatever the 24-hour error rate, and names how many, since when and their codes. On 2026-11-26 the Jev API answered 400 ("Unknown model") to every call for about half an hour while doctor read `[ok]`. A wait the turn itself ended (`aborted`) and a Gate A call its caller cancelled are not counted.
- Measured: none (no token or cost measurement; the counts above are read from recorded decisions). Covered by unit tests; not yet observed on an installed session.

## v0.8.81 — 2026-11-19 — Read the Codex 6.2 generation by its documented roles

- The publisher's Codex catalog now lists `gpt-6.2-sol` ("Fast, go-to model for coding and everyday work.") and `gpt-6.2-astra` ("Our most capable model for complex coding and professional work."), and describes `gpt-6.1-sol` and `gpt-6-astra` as previous generation. Roles were read from that wording, so against this catalog Sol 6.2 was the fast model (rank 0, below Terra) and Astra 6.2 had no role. Both now carry the role published guidance gives them: Sol 6.2 the deep role (the starting model for most work), Astra 6.2 the frontier role (demanding engineering), still offered only with the Astra opt-in. A root on `gpt-6.1-sol` moves to `gpt-6.2-sol` by the existing successor rule; a root on `gpt-6-astra` without the opt-in stays and keeps its frontier role.
- The same catalog rewords the earlier Sol models ("Previous generation model for coding and everyday work.", "Legacy model for coding and everyday work."), and not every client is offered 6.2: on this machine Codex CLI 0.165.0 cached a catalog without it, 0.170.0 one with it. From that wording a root on `gpt-6.1-sol` or `gpt-6-sol` read as the standard role, level with Terra, so the Router could not offer Terra below it and never offered the complex class. Both keep the deep role by name.
- The Gate's Codex tier defaults matched the same wording with patterns of their own. Against this catalog they gave fast and standard Sol 6.2, deep and frontier Astra 6.2. They now read the Router's roles and give fast Luna, standard and deep Sol 6.2, frontier Astra 6.2.
- Codex credit rates for `gpt-6.2-sol` (50 / 2.5 / 250 per million input / cached input / output tokens) and `gpt-6.2-astra` (200 / 10 / 1,000) are added from the publisher's rate table. Without a rate, the cost comparison for a ChatGPT-billed switch from or to one of them answered `cost_unknown_hold`.
- API prices and input limits for both models are read from their model pages; the pages for `gpt-6.1-sol` and `gpt-6-astra` stay, since a root can still run on them. The 6.2 pages state the long-context surcharge in new words ("For requests with more than 272K input tokens, input and cache rates double …"); the price check reads both wordings, each as a whole line, and stops on any other line that prices prompts or names a quantity of input tokens. Before, a rule it read hid whatever followed it on its line or stood on another line.
- The `models` check looked for the workhorse by the phrase "latest … workhorse", which the catalog no longer uses. It now requires exactly one current model in the deep role, and passes again.
- Measured: none (no token or cost measurement). The ranks and tiers above are the output of the old and new selectors run on the publisher catalog of 2026-11-19 and on the two catalogs cached on this machine that day. Covered by unit tests; not yet observed on an installed Codex session.

## v0.8.80 — 2026-11-19 — Ask Gate A once per turn; hold a root switch that serves too few requests; end the classic Compact hook on time

- Claude Code 2.1.327 sends UserPromptSubmit again, with the running turn's own `prompt_id`, for every prompt it delivers inside that turn: a message the person queued, and in Code Mode each script result. Each was taken as a new request: Gate A was asked again about text that is mostly not a request, a new generation replaced the turn's (so the handoff offer of #356 was made again), and a reservation not yet connected to a run was released. In the local trace of 2026-11-17 to 11-19, 111 of 309 Gate A requests (36%) were such repeats; one turn was asked 39 times. A prompt that arrives with the running turn's `prompt_id` is now recorded as `same_turn`: nothing is asked, and the generation, its reservation and the turn's one handoff offer stay as they were.
- For each tool call a Code Mode script makes, the host writes an assistant row with the model `<synthetic>` and no usage. These rows are not model requests: the turn's request count (the handoff break-even) and the depth reading no longer count them. An Agent call inside one still marks the turn as delegating.
- A Claude root model switch was priced over five requests, the most it can serve before its return (#274), not what it serves. In the Router records of 2026-11-17 to 11-19, 16 switches to a cold target served 1 to 5 requests (a quarter served 2 or fewer), and each of the 8 Opus to Haiku stretches cost more than its estimate: together about $0.09 more than staying at list prices, 4 saving and 4 losing. The hold is now judged over two requests (`STRETCH_FEWEST`); the best case still counts five. Replaying the recorded inputs (not a rerun), 14 of the 16 would be held, 7 of the 8 Opus to Haiku ones, and the one that saved still moves. At a 150k Opus prefix a 1.5k-token output now holds Haiku and a 4k one moves it. A switch away from a baseline whose cache is already cold is still taken when it prices as a saving. Codex and subagent spawns price one request and are unchanged.
- A switch whose effort is above the one the baseline itself would run this turn is held like one below it (`return_effort`): after a return the baseline keeps the turn's effort. An allowed upgrade is not held.
- The stored root record counted as loaded before it was read. When a resumed session's first step ran out of its budget during the read, the routed model could be saved as the session's native one. It now counts only after a read that succeeded and that no newer turn superseded; until then the turn stays native, the record is not overwritten, the next turn reads it again, and the step is logged `record_unread`.
- A turn with a step that already went out unrouted no longer switches model at a later step of the same turn.
- The host's response waited up to 1.5 s on the Router's observation of the request (p90 1,563 ms over 1,663 responses). A root response now waits at most 300 ms and a subagent step does not wait. Past 300 ms the root response's effort and cache lifetime stay unknown in memory until a later response is linked, so the next switch in that turn prices that cache as a range; the trace record still receives them after the hook returns.
- Doctor's `router_cost` subtracted only the root's Jev calls; it now subtracts subagent-step, spawn and late ones too.
- The classic Compact PreCompact hook did not exit until its Jev request settled. With a Jev that did not answer, the process outlived the hook's 10-second limit, the host dropped the guidance it had already printed, and every compaction waited that long. The request is now abandoned once the hook has its answer, and the process exits when its output is written.
- A failed call's entry in the restored context cut the input and the error together, so a long input left no error text; the input is cut first.
- A request typed with a pasted image was not read as a request, so an older request stood as the current task for Compact. Its text now counts; a message that is only an image still does not.
- A restore that Compact does not give leaves a record with its reason (`stale`, `transcript`, `over_share`, `function_path`, `shadow`, `state`), and the dashboard shows it. Doctor's compact check fails on a missing PostCompact only for a compaction the host applied; a PreCompact whose summary the host discarded is listed, not failed.
- Automatic setup turns Claude Code's Code Mode on (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` in the settings `env` it writes its launch values to) where neither the settings nor the shell set it. An owner's own value, on or off, is kept and is not reported as a conflict. Code Mode leaves Claude in Chrome and computer use unavailable in the session; set the value to `0` to keep them.
- Measured: none (no token or cost measurement; the counts above are read from recorded decisions or replay them). Covered by unit tests and the host runtime tests; not yet observed on an installed session.

## v0.8.79 — 2026-11-13 — Keep the baseline model off an effort chosen for the switched one

- A Claude root turn that switched to a cheaper model and returned to its baseline mid-turn (`baseline_reach`, after five requests) kept the switch's effort on the baseline. The host sends a turn's effort from its first request to its last, whatever a later step names; the Router named the baseline's own effort for the returned requests and recorded that, while the requests carried the switch's. In the Router records of 2026-11-11 to 11-13 (hosts 2.1.318 to 2.1.323) this was all four returned turns: 19 requests, 13 of them Fable on `low` where the record said `high`, the rest Opus on `low`, `medium` or `high` where it said `xhigh`. No other of the 1,987 root requests with an observed effort differed from its record.
- A model switch whose effort is below the one the baseline itself would run this turn is now held (`return_effort`): the baseline's own effort answer from the same assessment, under the cache floor. So where the Router keeps the baseline's effort (a warm cache whose effort change it cannot show to keep the cache, as on the Fable sessions above), a switch to a lower effort no longer happens, and the turn stays on the baseline pair. Where the baseline itself would run the switch's effort or a lower one, the switch is taken as before.
- After a mid-turn return the Router names the turn's effort for the remaining requests, the one the host sends, so the record and the request agree. A switch that ends before the turn's first request leaves the turn native, as before. An upgrade is not held by this rule.
- Doctor's activity group has a new `router_effort_applied` check: it warns when a root or subagent request went out on another effort than its record names, counted only where the effort was read from the sent request.
- Fewer switches follow from the hold. Replaying the recorded answers of the same records (not a rerun), 6 of 26 root switches would now be held, all on Fable sessions where the baseline's effort was being kept; the other 20 would be taken as before.
- Measured: none (no token or cost measurement). Observed on host 2.1.323 with a fixture API: before the change the returned requests went out on the switch's effort while the record named the baseline's; after it the record and the sent effort agree, and the held case stays on the baseline pair for the whole turn. Not yet observed on an installed session with the real API.

## v0.8.78 — 2026-11-13 — Keep a worker that waits on its own background work, and show worker progress

- A Claude worker that ends a turn with no report while background work it launched is still running is now paused, not finished (#416). The host's 180-second foreground cap can move a worker's long command to the background on its own, and the worker then ends its turn to wait. Before, that stop released the reservation and the worker ran on unprotected after it was woken. The pause is read from the host's `background_tasks` on SubagentStop, keeping only tasks the worker's own transcript launched. On an older host without that field, it falls back to the worker's own unended background commands. A turn whose final message carries a report (an object with status `done` or `blocked`) is still the worker's answer, whatever it left running; braces in a progress message are not a report. The worker's tasks are picked out of the whole session list before any limit, and one pause records at most 32 of them. The reservation stays, a `background_paused` trace names the tasks (kind, status and one screened line, never the command), and the worker's next tool call ends the pause. A TaskStop while paused records a cancelled terminal.
- A worker that runs again after its terminal verdict is recorded once as `background_resumed_after_terminal`, and a TaskStop after that as `background_cancel_after_terminal`; the verdict stands. Doctor's background check counts pauses and both alarms.
- A check that the host moved to the background no longer counts as passed from its tool result (that result reports no error before the command ends). It stays unknown until the host's own notice row reports how it ended, by the notice's status: `completed` passed, `failed` failed, anything else unknown. The summary text, which quotes the task's description, decides nothing. Notice-shaped text in any other row settles nothing.
- The worker instructions say not to start background work, that the host may move a long command there and notify the worker, that to wait it ends its turn without a report, and that such a check counts only once its notice shows it finished.
- Dashboard (#417): the background worker step shows working, waiting on background work (with the tasks it waits on), ended, resumed after verdict (an alarm) or no response after ten quiet minutes. It also shows elapsed time, the child's turns, model requests and tokens from its own Router rows (unknown unless every response recorded all four counters), and the last activity and last tool. The worker hook records child activity with the tool name only, at most once per 15 seconds. Child rows are indexed once and rebuild only the execution of the worker that launched them; with no workers, nothing more is rebuilt.
- Claude Code 2.1.323 type-checks a plugin's TypeScript in `claude plugin validate`, and refuses a `.ts` import specifier (TS5097, 60 of them in the archive). The hooks modules the archive ships (`hooks/`, `mods/*/hooks/`, the shared `src/*.ts`) now import each other by `.js`, which the host loader resolves to the same `.ts` files: the Router and Compact runtime tests give the same results as before on hosts 2.1.293, 2.1.305, 2.1.318 and 2.1.323. Doctor's package check follows a `.js` specifier to its `.ts` source. The checkout itself can no longer be validated (the validator refuses to type-check `node_modules` for size), so `npm run validate:plugin` validates the marketplace manifest and the packed archive, and CI runs that.
- The model metadata check accepts the publisher's reworded Sonnet 5.5 thinking restriction.
- Measured: none. Behaviour is covered by unit, dashboard and runtime tests; it has not been observed on an installed host yet.

## v0.8.77 — 2026-11-12 — Point callers at jev-gate:worker instead of a tier picked by name

- The four worker profiles shared one description, so a caller picked a tier by its name. An explicit `jev-gate:worker-deep` call stays deep, so it skipped the standard start and the capability-based step-up that a plain `jev-gate:worker` call gets. In one 48-hour local trace all five direct worker calls of one session named the deep profile; of the four with a recorded assessment, three read as routine work and none reached the 0.8 upgrade floor.
- The deep and frontier descriptions now say Jev Gate assigns that tier itself and to call `jev-gate:worker` instead; a direct deep call is for retrying work a `jev-gate:worker` failed or when the user asks for it, a direct frontier call only when the user asks. The plain worker's description says it is the one to call. The descriptions are guidance to the caller: decision code, floors and the rule that an explicit deep call stays deep are unchanged. Not measured on the bench.
- The official-model freshness check accepts the Bedrock ID the publisher now lists for Fable 5.2, the global inference profile `global.anthropic.claude-fable-5-2`. The model table records that ID in place of `anthropic.claude-fable-5-2`; any other scope still fails the check.

## v0.8.76 — 2026-11-11 — Narrow the capability question's unclear option

- The Router's capability `unclear` option now means the requested work cannot be identified even with the previous reply and recent requests. A short follow-up that continues them (run, apply, install what they describe) is judged by the work they describe, and work whose difficulty sits between two options divides its probability between them instead of choosing unclear. `unclear` was the top answer for 33 of 298 root assessments over 48 hours (2026-11-09 to 11-11), mostly short follow-ups that the control question read as clear. Shared by Claude and Codex.
- Moves are still decided by the existing floors (downgrade 0.65, ordinary action risk); the decision code and the `baseline_reach` return to the baseline model after five requests (#274) are unchanged. Not re-measured on the bench.

## v0.8.75 — 2026-11-10 — Route Claude work after Anthropic's model guidance

- Make Fable 5.2 (Claude Code 2.1.321 or later) the current Fable; Fable 5.1 is legacy. Defaults (`routerFrontierModel`, `models.frontier`) move to `claude-fable-5-2`, and prices are regenerated. A `fable` root resolved to an unknown model before, so routing stayed native for it. Model sync now reads the new "default is `high`" effort wording.
- Word an opted-in Fable's capability option (`open_ended`) after [Anthropic's model selection guidance](https://claude.dev/blog/which-claude-model-should-you-build-with/): major refactors or migrations across a large codebase, large-system architecture, leading many workers, long unattended runs, in-depth research and scientific or quantitative analysis; everyday hard engineering stays on Opus. Fable stays opt-in (`routerAllowFable`, default off). Codex keeps `open_problem`.
- Shared rubric (Claude and Codex): classifying or extracting fields from supplied records is mechanical; migrating to a new framework or breaking major version is complex even with an upgrade guide.
- Run the frontier worker at `high` instead of `xhigh`, as the Fable 5.2 documentation advises.
- Router bench: ten dev requests and an 11-request `frontier` split (`--frontier`), labelled before any run. One run with `jev-1.14.0`: dev 94.7% → 97.9% exact with 0% under, frozen test unchanged at 98.4% with 0 of 20 probes moved, spawn 17/17. On the frontier split one of five open-ended requests reached Fable; the other four were held by the 0.8 `task_clear` upgrade floor, left unchanged (`bench/results/router-blog-2026-11-10`). These are label agreement, not measured savings.

## v0.8.74 — 2026-11-06 — Restore classic compaction requests whole

- Classic Compact (the `PreCompact`/`SessionStart` path without `modules`) now restores the person's latest requests whole when they fit (#408). Within two thirds of the room left after the failed calls, the last three requests are kept whole newest first while each fits; once one does not, it and every older one get their first 700 characters, newest first, and then the rest of that room, newest first. Before, every request was cut at 700 characters while the summarizer was told they were restored verbatim. The steering no longer promises verbatim requests or quotes the task; it asks the summary to keep every requirement, constraint and correction the person still holds. Jev is still sent only the latest request, cut at 2,000 characters. When the latest request looks like a secret, no request is restored or sent and no older one takes its place.
- A tied Jev answer in the Compact dependency selection now leaves only that candidate undecided; the other answers stand (#410). Before, one tie voided the whole batch. A tie counts only when the answer is otherwise valid (stated choice among the tied labels, confidence in [0,1]); any other invalid answer still voids the batch. `selection_ties` is recorded in the Classic and Function traces.
- Fix the classic unit tests' fake Jev, which answered in a shape the client rejects, so the dependency tests had only exercised the malformed-answer path.
- Measured offline on 350 real compactions (30 days, Jev off): request characters restored 13.2% → 28.2%, no request kept shorter than before, latest request whole on 325 → 330 of 340 points, failed calls unchanged, restore within its 9,000-character room at every point; with a fake Jev naming every candidate, results kept 2,673 → 2,603 (−2.6%). A real-Jev run on 32 points recovered 8 dependencies in the 3 batches that held a tie. A real-host recall check (Opus 5.5, 4+4 runs) scored 6/6 in both arms and does not separate them. These are restore-content measurements, not token or cost savings.

## v0.8.73 — 2026-10-30 — Assess a Claude worker's effort once per turn

- Assess a Claude worker whose spawn kept its effort once, at its first inference step, and carry that effort through the rest of the turn without another Jev call. A Gate B or spawn effort is carried without any Jev call. Claude Code applies effort at a new human turn, so per-step proposals were mostly not honoured: over two days of traces, 1,947 child-step assessments (6.16M Jev input tokens, ~218 ms per step) produced 12 genuine mid-turn changes in both directions (#392).
- Ask a Claude worker about its whole turn rather than its next inference, since the answer is carried; Codex child steps keep their next-inference question. A failed, invalid or unavailable judgment keeps the rest of the turn native without re-asking; a timeout may ask once more at the next step, and a second timeout leaves the turn native. Model choice, pins, secret screening and root routing are unchanged.
- Run the native `__keep__` effort regression in CI alongside the Haiku case; it previously was filtered out and now passes on Claude Code 2.1.314.

## v0.8.72 — 2026-10-30 — Explain why child steps keep the spawn model

- Record `child_step_model_fixed` as the model reason (and `model_not_asked`) on Claude child-step routing records. A child step never asks the model question because the spawn's model owns the child's cache; the record previously said `not_asked` with no cause, so the dashboard showed "이 항목은 판단하지 않음" for every child step.
- Show it as "자식 단계 · 생성 시 모델 유지" in the dashboard and activity summary. Routing policy, questions and patches are unchanged; earlier traces keep their old reason.

## v0.8.71 — 2026-10-29 — Apply valid native Codex model routes

- Remove the speculative price, billing and cache veto that retained Sol after Jev selected an eligible Terra/Luna route. Cost scenarios remain trace diagnostics; billing/cache changes no longer invalidate valid model choices (#399).
- Carry a route already applied by App Server into HTTP preparation so routed execution guidance reaches the actual provider request. Keep native input prefixes and opaque context, reuse same-request decisions and batch independent discovery/check commands.
- Preserve user model/effort pins, native permissions, supported model/effort catalogs, secret screening and original calls on invalid or uncertain decisions. Add no account lookup or authentication step; existing OAuth login stays native. Claude, Gate and Compact policies are unchanged.
- Preserve all earlier benchmark outcomes. One predeclared OAuth development-task pair observed Sol→Terra with complete provider+Jev tokens of 128,174→98,621 (23.06% lower), both quality checks passing. This combined-repair observation is not a general average, held-out result or subscription-quota claim; see `bench/results/codex-model-route-399`.

## v0.8.70 — 2026-10-29 — Record Codex responses that end without a terminal event

- Settle a fully observed clean SSE EOF without a terminal response against its exact model request. Record `response_terminal_not_observed` at stage `eof`, with unknown usage; distinguish it from upstream transport failure, HTTP/SSE errors, client cancellation and normal completion (#404).
- Keep unsupported encoding, malformed or oversized events, invalid UTF-8, incomplete events and decompression errors unobserved. Drain received compressed data before deciding the outcome so a pending terminal event is not overwritten.
- Apply the same EOF accounting to native streamed compaction and show a readable terminal-event reason in the dashboard. Preserve native response bytes/headers, permissions and zero inference retries.
- Add a real native Codex differential regression for six direct/proxied completion, reset, client-disconnect and clean-EOF conditions. Keep the known Claude same-turn effort limitation tracked in #392; Claude routing policy is unchanged.

## v0.8.69 — 2026-10-29 — Remove redundant Codex credential preflight

- Send credentials in the authenticated local hook/agent request when the connection helper advertises support. Native hooks run in separate processes, so the previous process-local cache repeated a credential POST with an independent 500ms deadline before each healthy endpoint. Keep the old protocol for already-running older helpers, existing total deadlines and zero retries (#395).
- Support Codex's separate declaration/content hook trust hashes when the caller explicitly enables the native trust bypass. Preserve normal approval requirements, disabled hooks and persistent trust settings (#401).
- Read the current official Claude effort headings and OpenAI API prompt pricing labels without changing model, effort or price facts (#403).
- Document the difference between a continuation effort proposal and the value applied by Claude Code 2.1.312. Keep the existing Claude routing policy and the original failing native regression; do not force host internals or claim same-turn effort changes are supported (#392).
- Claude's same-user-turn effort limitation on 2.1.312 remains unresolved in #392. The separate clean EOF terminal-recording defect remains open in #404. This release does not claim to identify the stage of the historical #395 timeout or prevent every timeout.

## v0.8.68 — 2026-10-28 — Account for cancelled Codex requests

- Settle client-disconnected Codex model requests with a distinct cancellation receipt tied to the exact request. Keep consumption unknown and display the interruption without inventing an upstream failure. Drain already-received compressed terminal events before deciding cancellation; duplicate terminals do not duplicate usage (#396).
- Record closed Compact Choice validation subreasons and counts to investigate #394. Preserve strict validation, conservative fallback, usage and zero retries; the historical provider answers remain unknown.
- Record the closed helper connection stage, known HTTP status, elapsed/budget milliseconds and hook identities for future Codex connection failures (#395). Preserve native deadlines and metadata-only recording. This instrumentation does not establish the historical timeout cause.
- Distinguish connect, response stream, HTTP and failed/incomplete SSE boundaries in upstream failure metadata, with known HTTP status and elapsed time (#397). Never retain raw exceptions or error bodies, replay inference, or infer the cause of an older record.
- Claude owned Haiku continuation effort mismatch on host 2.1.312 remains open in #392; this release does not claim to repair that host boundary.

## v0.8.67 — 2026-10-28 — Calibrate the Claude downgrade floor

- Raise Claude Router's default downgrade confidence from 0.60 to 0.65 across the runtime and both plugin manifests. Keep its upgrade floor at 0.80 and Codex at 0.80/0.60. Explicit user settings still take precedence.
- This is a provisional operating choice from a small task evaluation, with direct outcome evidence on Claude effort. It does not establish a globally optimal model threshold or a general quality or cost improvement.

## v0.8.66 — 2026-10-28 — Route routine Codex work to Terra

- When the account lists GPT-6.1 Terra, use Luna for quick tasks and offer Terra for ordinary coding. Keep the account's model and effort availability, explicit pins and cost checks.
- Report a native model missing from the account catalog as `baseline_unlisted` instead of implying Jev returned an invalid effort answer.

## v0.8.65 — 2026-10-27 — Reconcile delayed Claude response evidence

- Reconcile late Claude Router effort and cache TTL evidence after the Function Hook returns, matching only a unique request within the completed response window. Update the original record without repeating the model request or double counting; absent or ambiguous evidence stays unknown (#385).

## v0.8.64 — 2026-10-27 — Terra routing and Claude observation fixes

- Add account-listed `gpt-6.1-terra` to standard Codex routing with the efforts advertised by that account. Verify native low/medium/high/xhigh/max/ultra and API none/low/medium/high/xhigh/max; ultra remains a native host control. Defaults and pins remain authoritative.
- Add verified Terra API prices, Codex credit rates and input capacity to existing cost guards and official-model synchronization. No savings claim is established by model support.
- Wait up to 1.5 seconds for Claude's queued transcript flush, within a 2-second helper deadline, to link observed Router effort and cache TTL to the exact response (#385). Missing, ambiguous or later evidence remains unknown; no model request is repeated.
- Record only closed validation reasons and counts for rejected Compact selections in classic and Function Hooks paths (#386). Keep usage and conservative local restore/digest fallback; historical rejected provider responses cannot be reconstructed from these new diagnostics.

## v0.8.63 — 2026-10-23 — Preserve Codex contracts and distinguish hook connection failures

- Routed Codex execution establishes the original public signatures, input types and invariants before editing. Missing or buried requirements are recovered through native tools; a smoke test or tests matching an invented interface do not establish contract compliance. The native input, tools, permissions and opaque history remain unchanged. This addresses the contract drift observed in #381 without disabling Luna or changing Claude routing.
- Codex hook transport failures are separate lifecycle incidents, with their recorded connection reason, event and tool. They remain visible for review without counting as worker calls or replacing the latest worker status. Doctor uses the same closed reason codes; these records do not prove a native tool failure, worker failure or hook exit code (#382).
- The dashboard decision basis reserves a stable multiline reason area and gives the full human reason in its title instead of an internal `ok` code. No ellipsis hides model/effort reasons (#383).
- The frozen, repeated OAuth contract diagnostic retains every OFF/before/after cell and its quality and consumption, including failures; see `bench/results/codex-router-contract-2026-10-23`. This known regression fixture is not a representative savings benchmark.
- Claude policies and native compaction settings are unchanged. Published, installed and measured behavior remain separate verification results; no universal token or subscription allowance saving is claimed.

## v0.8.62 — 2026-10-23 — Worker reports that acceptance can read, and a live README dashboard

- Worker instructions (`agents/worker*.md`) and the Gate worker prompt now require each `check_id` copied character for character from its Bash call, with no `cd`, assignment or `export` prefix, and explanations in `note`. Over the previous 24 h no Gate worker result was accepted: two reported passes were unobserved because workers reported shortened names (`node m1.mjs fail`) instead of the command they ran.
- `blockers` now lists only what kept the outcome from completing or being checked, and any blocker means `blocked`; a worked-around limit or a fact outside the outcome goes in `summary`. Two results had been marked incomplete for `done` with such notes. Acceptance rules and the transcript verifier are unchanged; the effect on acceptance has not been measured yet.
- The README dashboard preview is a recording of the real page fed a minute of synthetic Jev calls and a new call every 150–450 ms (`assets/readme/dashboard*.webp`, about 1.3 MB each), with a still frame under `prefers-reduced-motion`. `scripts/readme-dashboard.mjs` needs `img2webp` and `cwebp` from libwebp. The results chart animates its bars and changes, also off under reduced motion.
- `scripts/build-codex.mjs` no longer rewrites an unchanged `plugins/codex/hooks/hooks.json`, which truncated the file under a parallel test's read.

## v0.8.61 — 2026-10-23 — Rebuild the dashboard layout and cut its live-update cost

- Rebuild the dashboard to the approved layout: a KPI row, a Jev call scatter (one dot per call, height = response time) with a 60-minute band and the last recorded round trip replayed on a Gate⇄Jev track, a stage strip for Gate A, Gate B, workers, Router and Compact, 24-hour status per feature, the call log with its decision basis, and the run list with a run trace view (timeline and stage detail). Korean/English and light/dark switching stay; the palette is neutral with a blue accent and prefers locally installed Geist/Inter (no font is downloaded). `src/dashboard-circuit.ts` is removed and the README previews are regenerated.
- Values stay recorded facts: an absent value shows "–", recorded text is written as text, and the page CSP is unchanged.
- Live frames no longer carry the server's recent feed (the page derives it from runs) or each step's `callId` (server-side pairing; `/api/step` still returns it). Live updates are coalesced to at most four a second (previously every 16 ms). A rebuild finds the next age edge from new records alone while the earliest known edge is still ahead, and the activity thread caps its young generation at 32 MB.
- The page redraws time labels once a second and slides the dot layer with one transform in between, does nothing in a hidden tab and draws the newest frame when it is shown, drops dots due to leave the window within a second, steps its blink animations, and switches event highlights without color transitions.
- Measured once each on a replay of a real 38.7k-file (29.6 MB) Claude and Codex history: at 2 new records/s, bytes streamed per 60 s fell from 10.24 MB to 1.22 MB, server process CPU from 12.0% to 10.9% of one core and peak RSS from 481 MB to 370 MB; headless Chrome (all processes) used 11.3% instead of 20.5% while streaming and 4.3% instead of 13.1% idle. These are display costs, not token savings.
- Display only. Gate, Router, Compact, Codex and recording behavior are unchanged.

## v0.8.60 — 2026-10-23 — Diagnose the installed Codex hook bootstrap correctly

- Compare installed Codex hook commands against the actual command captured when the package is built, instead of the obsolete direct-file invocation. Check PreCompact and PostCompact as well as the other nine events, including exact native timeouts. Changed commands, matchers, duplicate/missing handlers and invalid timeouts still fail (#373).
- This repairs a Doctor package false failure; it does not reclassify missing runtime routing records or incomplete usage, and it does not change hook execution, Router, Compact, Claude behavior or native settings.

## v0.8.59 — 2026-10-23 — Preserve Codex prefixes and account for Compact reuse costs

- Append routed execution guidance after the original input, preserving native instructions, tools and every original history item. The hint stays request-local; it is not persisted history or proof of a cache hit (#362).
- Compare a whole Compact edit with the last complete observed request. Count a potentially rebuilt prefix once and include replacement overhead. Preserve known matching prefixes before paid assessment: a real synthetic check reduced raw tokens but increased credit estimates, so a favorable serialized-size estimate alone no longer authorizes a warm edit. Unknown residency stays unknown; no future-turn horizon or API cache-write premium is invented for OAuth (#363).
- Protect the full parallel batch containing the latest six results and unresolved calls. Fix an applied context's selection boundary, prefer later candidates, and keep native originals authoritative across new tasks and compaction (#364).
- Retire Router/Compact comparison state on account or native-context changes; keep submission identities through both transformations. Native memory extraction, prewarm and unknown internal operations pass through without being misattributed to root inference (#366).
- Record bounded scalar change estimates, context epochs and linked request receipts separately from observed usage. Observe a closed projection of server diagnostics without injecting unverified OAuth fields, logging content digests or retrying inference (#367).
- Verify the Codex 0.163.0 public effort-update and AKV support boundaries with disposable native/fake-server contracts. Native effort history remains native-owned; no experimental feature, trusted update, drop/repos API, provider or backend is enabled. These are completed support investigations, not shipped AKV or automatic append-only effort routing (#365, #369).
- Publish all twelve held-out four-condition cells, including a timeout and regressions. Representative coding raw usage was 6.69% lower with Router and 14.92% lower with both enabled; including synthetic stress it was 0.09% and 4.71% lower. Compact applied zero changes, so its causal benefit and combined interaction remain unmeasured. These single runs do not establish 40%/50% or included-plan allowance savings; earlier results remain separate (`bench/results/codex-cache-2026-10-23`, #368).
- Preserve all separate functional safety attempts: an unsafe pre-final warm edit lowered raw tokens but raised credit estimates, motivating the final guard. A separate no-comparison synthetic check on the final guard applied twice, preserved original/recent facts, and observed 34,252→25,518 raw tokens (25.50% lower). This is not representative coding or actual allowance evidence.
- Claude behavior is unchanged. Common version and archive metadata advance under the existing release contract; delivery targets Codex.

## v0.8.58 — 2026-10-23 — Offer a handoff to a long direct turn

- Gate A cannot tell a long task from its text before work starts. A root turn Gate A left direct that has already made as many requests as the delegation cost model needs at its context depth (about 9–19) is now told so once, before its next tool call, with what a worker brief must carry; nothing is blocked and the root decides. Real-host A/B on a 10-stage task at ~135K context (6 pairs, preregistered): the note appeared in 6/6 cells at request 9, quality 6/6 vs 6/6, cost cheaper in 5/6 pairs, median ratio 0.634. Ordinary turns below the break-even see nothing (#356).

## v0.8.57 — 2026-10-23 — Compact keeps older user-role text cut instead of handing the compaction to the engine

- When the previous summary, earlier user-role messages and failed calls did not all fit beside the tail, Compact handed the whole compaction to the engine (`mandatory_overflow`), 28 of 122 auto compactions in a week. They now share 70% of the digest's room newest first: whole while they fit, then cut to their first 520 and last 260 characters around "[…]", then left out, counted on one line. On those 28, the digest keeps 0.727 of the referents the next steps used against 0.570 for the engine's summary with its attachments; every compaction that fitted builds the same digest as before (#361).

## v0.8.56 — 2026-10-23 — Label an unasked child's first step correctly

- Router recorded the first step of a child whose spawn it did not ask Jev about (a skipped spawn, or a named Fable child) as `answer_invalid`, shown on the dashboard as an invalid assessment. The kept effort was right; it is now recorded as `not_asked` (#359).

## v0.8.55 — 2026-10-22 — Run a Fable subagent the call names

- Router no longer replaces a restricted model that an Agent call names (`model: "fable"`) without the Fable opt-in. It ran such a child on Opus and the root, unaware, reported a Fable review (#357). A named restricted model is now a manual selection, as on the root: it runs as named, without a Jev call. Inherited, default and automatic Fable children stay restricted.

## v0.8.54 — 2026-10-22 — Reduce repeated Codex execution rounds

- Preserve known native tool failures in continuation routing and distinguish explicit status from completion-only evidence. Judge effort against the actual account-listed candidate and its validated default (#300).
- Add execution guidance when Router changes a full-context model/effort pair: batch independent reads, reuse current context, coordinate related edits and observe every required check. Dependencies stay sequential. Bind submission accounting before guidance and independent Compact processing; pins, incremental requests and native compaction retain their original path.
- In a complete three-episode, five-turn actual OAuth/Jev development comparison, Codex raw usage was 1,413,312 OFF versus 1,117,885 ON (20.90% lower), with all 18 quality check groups passing. One episode increased 4.76%; the reused development corpus does not establish a universal saving or actual included-plan allowance reduction. External Jev usage is recorded separately. The user accepted this observed result for the current iteration; the earlier 40% goal was not achieved.
- Close the current Compact delivery scope (#317) with its published implementation, installed automatic-hook/native-compaction checks and bounded effect measurements. Router's 20.90% is not a Compact result. Preserve the Compact no-application coding comparison and limitations on representative long-work savings.
- Claude implementation is unchanged. Common version and archive metadata advance under the existing release contract; this delivery installs Codex only.

## v0.8.53 — 2026-10-22 — Route well-specified work to Sonnet by outcome

- Correct the Router's routine/complex boundary from measured outcomes. Jev sent six checker-backed coding jobs to Opus as complex because of their topic (concurrency, a format migration, compatibility, an algorithm), although each spelled out its cause or required behaviour and had checks. Sonnet 5.5 passed every checker run of the five that Opus passed, at 49–56% of Opus's notional cost (the sixth failed the same check on both). Routine now covers that work; complex keeps an uncertain cause, constraints the request leaves open, live client or data compatibility, permission or money logic, open algorithm design and reviews (`bench/results/tier-outcome-2026-10-22`, #352).
- With `jev-1.14.0` the jobs now route to Sonnet (13/13 with variants); a fresh held-out set of 12 requests and 6 injection probes was 18/18 exact; the frozen test split was 83/84 with no under-route (old rubric the same day: 82/84); dev 82/84 with no under-route. The golden spawn split gains the five outcome-labelled jobs.
- Step a retried spawn up instead of repeating the cheaper model (#353). When a child the Router lowered has ended and the parent spawns the same agent type with a prompt sharing at least 60% of its words, the new spawn runs at least one role above the lowered model (`retry_step_up`, `retry_of`), up to its native or declared model. Children still running are parallel work and stay lowered.
- Codex shares the rubric; its routine/complex models were not outcome-tested. No live saving is claimed until the installed trace is measured.

## v0.8.52 — 2026-10-22 — Assess old Codex evidence with separate OAuth accounting

- Let confirmed ChatGPT OAuth traffic use Compact's existing bounded Jev assessment budget for older unique tool evidence (#317). The previous preflight added external Jev raw tokens one-for-one to OpenAI tokens and excluded those candidates before assessment. API and unknown traffic retain the conservative combined-token preflight. Decisions are isolated by billing family; recent results, instructions, request topology, native compact windows, confidence and failure preservation stay intact.
- Preserve Unicode scalar boundaries when extracting an optional interior, including an emoji crossing the preserved head boundary.
- Record the accounting basis and keep actual included-allowance savings unmeasured. A fixed OAuth function check preserved the required facts while removing eligible old evidence; this is not proof of subscription savings. #300's Router-only 40% goal and #317's representative quality and actual allowance validation remain open.
- Claude behavior is unchanged; common version and archive metadata advance together under the existing release contract.

## v0.8.51 — 2026-10-22 — Router sees the requests it routes

- Find the session transcript by session id when the host skips the SessionStart and UserPromptSubmit events that used to supply its path (another plugin earlier in the chain can do this). In the installed trace of 2026-10-20 to 22, one root step of 1,245 since v0.8.32 had a transcript observation, so the Router never learned cache TTLs or confirmed an applied effort. The lookup runs once per step and stops once the file is found.
- Keep a model's cache observation across a root step that reports no usage (an error turn). Before, the empty step replaced it, and the next turn held every move as `cost_unknown_hold`: 135 of 223 such holds in the same trace.
- With routing off, leave a child under a manually selected restricted root (Fable without `allowFable`) to the host instead of denying it.
- The dashboard marks a Router selection that the dispatch did not carry (budget expired, turn retired, a revived agent kept its model) as not applied instead of a change. doctor's `router_applied` counts requests with an observed model without calling them routed.
- Align the circuit and stage detail panels, keep execution rows compact, drop repeated information and the card-wide animated border, and show only real pending and response signals (#338, #346).

## v0.8.50 — 2026-10-22 — Keep a live dashboard light while records stream in

- Keep a record stream from rebuilding and relisting the whole history. On a copy of the owner's 48-hour history (60k records) with one viewer and two new records a second for 60 s, the dashboard used 49.9% of a core on v0.8.49 and 11.4% now. Three causes: the pause between rebuilds was capped at 100 ms from the previous start, so a 122 ms rebuild started again 20 ms after it ended; two thirds of each rebuild recomputed the 24-hour summary over every record; and each directory change the OS had already named still listed every file name again.
- The pause between rebuilds during a stream is now ten times the last rebuild (16 ms to 2 s), so the activity thread works at most a tenth of the time and a record after a quiet moment still shows at once. The 24-hour summary is reused for up to 10 s while records arrive, then recomputed, and at once when a record leaves the 24-hour window or a preference changes.
- Live patches still resend each changed run's full step list (about 57 KB a patch in this measurement); a smaller patch encoding needs a page protocol change and is left for a later release.
- Restore a readable circuit and stage detail row, with the startup status's five lines reserved so nothing shifts (#338, #342).
- Keep a live dashboard owner whose health check is slow instead of starting a second one, and recover a dead owner (#341, #343).

## v0.8.49 — 2026-10-22 — Keep the dashboard light while it runs

- Stop the dashboard's activity thread from rescanning and rebuilding history every few seconds (#339). The trace reader listed thousands of file names every second although file-watch notifications and the server's 30 s reconcile already cover new records, and each record leaving the 24-hour window alone triggered a full history rebuild. The reader now lists directories every 30 s by default, and records leave the window together on a 60 s step. On the owner's machine with an open dashboard, the server's CPU went from 16% to 1.9% and its live stream from 355 KB to 19 KB over the same interval.
- Keep the owner capability out of the public dashboard health reply; launch probes authenticate instead (#336).
- The dashboard UI rework and the Router transcript-observation fix ship in a later release.

## v0.8.48 — 2026-10-22 — Router keeps the conversation it routes

- Keep the last completed answer as the previous reply after a turn that ends with an error or an interruption (#334). Before, such a turn erased it, so the next request (often a short follow-up) went to Jev with no previous reply: in the installed trace of 2026-10-21 to 22, 140 root assessments had none for this reason (137 after an error, 3 after an interruption).
- Restore the previous reply and the last three requests when a session resumes in a new process. The plugin store keeps them screened and cut to the 2,000-character tail a question sends, for the latest 20 sessions, under the same transcript-length guard as the cache record (`context_restored`, `context_restore_skipped`). The host's resumed transcript is not used: a fixture resume showed reordered earlier answers, a synthetic `No response requested.` answer, and command and summary rows as user messages.
- Let a closing process finish its queued root record and context saves, and queue the context at session end as well, so a failed `-p` turn's requests survive the exit. A context save that fails to read the transcript or write the store is not marked saved, so the session end saves it again. A real-CLI test (answer, failed turn, resume, each in its own process) passed 30 of 30 runs; before the session-end queueing, it lost the failed turn's request in 3 of 16 runs.
- This fixes routing input and trace accuracy; it does not establish a measured change in routing outcomes or savings (#300, #317 remain open).

## v0.8.47 — 2026-10-22 — Keep live history fast and dashboard values readable

- Cache screened trace timestamps across sorting and late arrivals without changing records, order or secret screening (#327). A fixed 6,001-record comparison with 12 late arrivals reduced reorder CPU from 12,621 ms to 70 ms with identical output; installed long-running CPU and memory remain separate checks.
- Use readable card summaries, complete wrapped details and closed diagnostics; distinguish recent decisions from 24-hour activity (#330). Show recorded traffic on the node, hub and connecting lines, with no idle traffic animation. Chromium passed 34 cases including strict layout stability and real EventSource patch reactions in 19.7–21 ms across three viewports.
- Generate the Router's loaded hook version from the package version as a native TypeScript module (#332). Check both archive profiles and an actual Claude Function Hook receipt; already loaded older hooks retain their own version.
- Router and Compact actual subscription-saving goals remain open in #300 and #317. These runtime, UI and version repairs do not establish the required allowance reduction.

## v0.8.46 — 2026-10-22 — Keep task classes independent of available model tiers

- Preserve mechanical, routine and complex task classes when an account lacks a model tier (#300). Serve each class with the least capable sufficient available model, and sum disjoint classes assigned to the same model once.
- Match the available `gpt-6-luna` model to current official guidance for focused coding and clearly scoped problem solving. Account eligibility, supported effort, user pins, uncertainty and action-risk checks still apply. Gate B defaults remain account-derived.
- The fixed 12-example actual Jev comparison selected Luna for eight light/routine cases and Sol for four complex cases in both versions. This corrects task classification; that sample establishes neither an increased switching rate nor actual subscription savings. The measured product goals in #300 and #317 remain open.

## v0.8.45 — 2026-10-22 — Let the dashboard idle and stop promptly

- Replace 50 ms dashboard polling and unconditional one-second activity rebuilds with file/preferences watchers, actual expiry timers and shared coalesced refreshes (#327). Quiet connections send a five-second heartbeat; a constant number of metadata checks every 500 ms recovers missed filesystem notifications without rereading unchanged trace history. A 30-second filename reconciliation remains as a safety net.
- Preserve records arriving during a rebuild and follow missing or atomically replaced directories. Bound slow-viewer output with stream backpressure instead of queuing every intermediate frame.
- Close open SSE sockets and the activity thread on authenticated shutdown, dashboard off and SIGTERM. The compiled CLI tests with an open stream terminate naturally within one second.
- A fixed 32 MB / 6,000-file quiet fixture measured substantially lower CPU over 12 seconds. That short sample does not reproduce the reported 15-hour memory growth or establish a long-term RSS bound; installed-runtime monitoring continues. Router and Compact actual subscription-saving goals remain open in #300 and #317.

## v0.8.44 — 2026-10-22 — Route observable root continuations

- Allow Codex to reassess model and effort within a long root tool loop instead of reusing its first whole-task selection for every inference (#300). Retain the original contract and use only screened visible progress and closed tool metadata for a next-step judgment; uncertain judgments preserve native execution. Missing continuation context retains the initial whole-task decision.
- Deduplicate retries and concurrent assessments, bound identities per prompt, and invalidate stale decisions after cancellation, compaction, user settings, policy, account or catalog changes. Preserve native input, tool results, assistant phases, opaque reasoning and permissions.
- Bind Router submission records to their selection even when independent Compact processing changes older history. Continue recording the actual submitted model and effort.
- A bounded real OAuth protocol diagnostic with scripted judgments completed Sol → Luna → Sol and returned the required result. Actual Jev judgments on a separate fixed three-phase diagnostic conservatively kept Sol at an uncertain easy step; no confidence floor was lowered. Neither diagnostic proves the required 40% reduction in weekly subscription allowance. Native allowance readings and response headers were integer percentages, so unchanged readings are not zero consumption. #300 and #317 remain open for measured product effect.

## v0.8.43 — 2026-10-21 — Preserve standalone repetition counts

- Represent a wholly repeated eligible old tool output with its exact unit and count even when no identical invocation exists (#317). Keep the latest six results, tool links, metadata, error and secret handling, request boundaries and native compaction output unchanged. Exact representations remain protected from semantic omission; no paid assessment or external retrieval is added.
- The unchanged separate OAuth fact/count probe used 72,875 tokens OFF versus 57,236 ON (21.46% less), with no Jev judgments or extra tools. Both ON responses recovered the 37/38 thresholds, 80/79 counts and Unicode exactly; both OFF responses miscounted 79 as 80. This narrow result does not establish representative quality or the overall 50% target in #300/#317.

## v0.8.42 — 2026-10-21 — Retain exact tool evidence without repeated input

- Observe native Compact SSE even when OpenAI omits Content-Type; do not label a terminal client close as a failed compaction before buffered observation finishes (#325). Keep explicit JSON responses, real upstream failures and response usage distinct.
- Reference byte-identical older plaintext tool results to an original retained in the same request, without a paid Jev judgment (#317). Preserve call/result topology, recent results, media, failures and secrets; prevent cross-boundary references and semantic removal of referenced originals.
- Represent a wholly repeated canonical original with its exact unit and count, verifying reconstruction locally. Retain all distinct content and occurrence counts; no transcript rewrite or external retrieval is introduced.
- The unchanged bounded OAuth repeated-context comparison completed both reversed-order pairs with all required facts and no extra tools: native total 35,470 OFF versus 17,534 ON, no Jev calls, a 50.57% reduction for that fixture. This is not Router-only savings or representative work-quality proof; #300 and #317 retain their broader completion criteria.
- Including an actual native compaction and follow-up in both pairs reduced total usage from 163,990 to 92,140 (43.81%), below the broader target. A separate frozen exact-fact/count probe reduced tokens 10.34%; ON passed both responses while OFF miscounted one value in both. Keep these limits alongside the first-response result.

## v0.8.41 — 2026-10-21 — Preserve active native connections

- Distinguish a native plugin version replacement from removal (#322). Keep the serving helper during updates, confirm removal on consecutive checks, and wait for inference, hooks and owned workers before retiring it. Claim idle status before restoring configuration so new requests cannot enter that interval.
- Handle upstream disconnects both before headers and during streamed responses. Fail only the affected request, retain the helper and let Codex own retries; do not replay inference or report a truncated stream as a clean completion.
- Reproduce the previous active-update connection refusal and interrupted-stream hang with local scripted APIs. These repairs do not establish the cause of every historical disconnect or the outstanding total-token target in #300/#317.

## v0.8.40 — 2026-10-21 — Compact assessment overhead and host activity

- Skip new Compact judgments whose best-case current-request reduction cannot repay their estimated request and typed-answer overhead (#321). Prefer the useful repeated prefix of a batch, retain exact verified decisions and expose the preserve reason. Estimates do not prove total-token savings or assume future reuse.
- Show Codex Compact assessments, applied submissions and completed responses instead of Claude-only restore/budget metrics (#319). Combine both hosts' actual counts in the All view and retain unknown token effects.
- Use context-selection labels for Compact and regenerate the README previews. Preserve the existing fixed circuit geometry and readable status fields.
- A further bounded OAuth OFF/ON comparison completed actual native compaction and a subsequent turn with all required parser facts preserved. Total usage including Jev was 81,978 versus 53,134, a 35.2% reduction for this pair. This differs from the earlier first-response experiment; representative quality and the 50% target remain unproven in #300 and #317.

## v0.8.39 — 2026-10-21 — OAuth routing and Codex Jev Compact

- Separate OAuth Codex credit-rate comparisons from API cache-write estimates (#300). Permit an eligible cold Luna downgrade when even its uncached input/output rates do not exceed the best cached baseline rates. Preserve confidence, explicit pins, account catalog, context capacity and unknown-billing fallbacks. Do not infer included subscription allowance or token savings from credit prices.
- Rebuild Codex Jev Compact around bounded relevance judgments of complete older plaintext chunks, shared exact-text decisions and actual submitted/observed receipts (#317). Preserve recent results, call topology, instructions, opaque native context, failures and native compaction settings; errors preserve the original request.
- Restore Codex Compact in the five-stage dashboard, distinguish Jev judgments from reused applications, retain run provenance, focus and scroll during live reorder, and keep long status text readable without nested field scrolling (#313–316). Regenerate both README previews from the actual UI with synthetic data.
- Follow the current OpenAI prompt caching and OAuth pricing documents: finite retention and prefix-sensitive reuse; no separate Codex credit cache-write charge. API billing differs.
- A bounded synthetic OAuth comparison with two order-reversed pairs recovered every required parser fact in all four responses. Native-only consumed 35,468 tokens per cell; Compact consumed 18,893 plus 2,139 Jev tokens, a 40.7% reduction. This is not a general quality/savings result or proof of the requested 50% target. #300 and #317 retain their product-effect acceptance criteria.

## v0.8.38 — 2026-10-21 — Hooks survive native plugin upgrades

- Describe unavailable native token usage in Codex `depth_unknown` notices instead of Claude transcript/headless behavior (#311). Gate A keeps the original turn; Router application is observed separately.
- Embed the Codex hook launcher in the trusted command so deleting a previous plugin cache version cannot remove the launcher itself (#310). Keep the loaded bundle while present; after native pruning, use only the sole valid replacement of the same installed plugin. Missing, ambiguous or corrupt installations preserve native execution.
- Handle a closed host output pipe without a nonzero exit. Keep native hook trust, permission checks, existing deadlines and user settings.
- The currently observed exit 1 was Node trying to load a deleted 0.8.32 hook before the hook error handler could run. This repair does not establish the cause of every historical hook failure or measured Router token savings.

## v0.8.37 — 2026-10-21 — Preserve the native Codex provider

- Automatically configure the official `openai_base_url` endpoint instead of replacing the global provider (#304). Preserve native authentication, model, effort, comments and user settings, and restore only the owned legacy global provider selection while retaining its owned table as a historical-resume alias with Codex's revision-checked writer.
- Authenticate the local endpoint with a private capability, strip it before forwarding, and use Codex 0.163.0's official 426-to-SSE fallback before inference. No WebSocket state reconstruction or extra inference retry is introduced.
- Keep the serving helper during active inference, hooks or owned workers when an update is requested. An idle update starts its replacement within the existing startup deadline; old clients cannot downgrade it.
- Verify actual native installation, continuation, worker, compaction, hook completion, crash recovery and settings restoration with local scripted APIs. List both historical providers and resume their exact thread IDs through the built-in endpoint without changing stored history. Codex's default picker still filters providers even with `--all`; this host limitation remains documented.
- No total-token reduction or quality-equivalent product savings was measured here. Router cost policy and actual token effect remain tracked in #300.

## v0.8.36 — 2026-10-21 — Readable live execution circuit

- Balance the five Claude stages and four Codex stages across responsive rows, with a shared Jev rail on wide screens (#302). Real responses trigger the signal, glow and pulse effects; idle data does not invent activity.
- Keep persistent stage detail fields with reserved space, wrapping, selectable full values and keyboard/touch scrolling. Live updates preserve layout, focus and scroll positions. Show the original Jev decision even when a host observation follows it.
- Restore light/dark README dashboard previews rendered from the current UI with synthetic sample data, and ship their assets in the install archive.
- Repair the isolated native runtime test package to include its required license. Native history, lifecycle tools and hook-deadline verification use disposable homes and local scripted APIs.
- No token reduction or cost improvement was measured for this release. Automatic Codex connection preserving the existing provider and user settings (#304) and the Router cost/total-token requirements (#300) remain separate work.

## v0.8.35 — 2026-10-21 — Native worker collection and tool access

- Fix owned-worker result recovery against the native Codex API (#303). Workers now use native history because ephemeral threads reject includeTurns reads. Status still requires the exact thread and terminal turn; a collection error does not establish execution failure or acceptance. Worker conversations follow native local history retention and are archived after settlement.
- Remove the broad pending-worker tool guard and its shell parser. Native commands and edits keep Codex permissions; existing reservations prevent duplicate managed dispatches. Existing workers and files are preserved.
- Record safe collection failure codes instead of losing every RPC error behind collection_failed. No prompt, credential or raw exception is added to diagnostics.
- Verify missed-notification recovery and tool access in lifecycle regressions, plus persistent terminal turn/items reads with the installed native Codex host and a local scripted API. This does not recover missing history from old ephemeral workers or establish measured token savings.

## v0.8.34 — 2026-10-21 — Codex hook deadlines

- Keep native Codex hooks within their host deadlines (#305). SessionEnd and Interrupt now share a 2.2-second internal budget; other events share 4.2 seconds. Startup health checks, credential provisioning, connection polling and the helper request consume the same budget, leaving time for process startup and the baseline JSON response before the host's 3/5-second limits.
- A stalled helper returns the native baseline instead of waiting beyond the host deadline. An isolated compiled SessionEnd process exited successfully in 2.31 seconds with `{}` and no stderr. This verifies the timeout repair, not the cause of every reported Hook failed alert; their native completion details remain unavailable.
- The broader worker collection/tool guard (#303), provider/history compatibility (#304), dashboard redesign (#302) and measured Router token effect (#300) remain separate work. No token reduction or cost improvement was measured for this patch.

## v0.8.33 — 2026-10-21 — Credential forms and faithful activity status

- Screen CLI credentials after global options with values, across shell line continuations, and in supported short-flag clusters (#295). Literal credentials and environment/template references are tested as pairs; the Router uses the same screen.
- Export the Router's highest activity severity to the dashboard, including model application, release and spawn coverage failures. Keep the cost subcheck's own result separate (#297).
- Record a worker report's changed-file count. A read-only result with no checks is no longer an unchecked-change regression; older results without change/check metadata remain unknown (#298).
- Count confirmed owned-worker execution failures in the 24-hour worker status on both hosts, once per execution. Keep contract rejections, cancellation, pre-execution failures and unconfirmed settlement distinct (#299).
- No token reduction or cost improvement was measured for this release. Codex's initial model-switch cost policy (#300) still needs the replay evidence and limits specified in that issue; it is not resolved by these fixes.

## v0.8.32 — 2026-10-21 — Fewer features, each one traced

- Remove features with no measured use (#288, #289, #292). Evidence (`jev_evidence`) had 0 Claude calls in 15,342 requests and 0 Jev judgments in Codex; the planner had 0 calls on either host and the root tool guard did nothing at defaults; Codex Compact never fired on this host. Their tools, skills, prompt text, trace kinds, dashboard cards and settings are gone. The MCP server keeps its name for onboarding and Codex `jev_agent`; `workerIsolation` (one worker in its own worktree) stays.
- doctor judges each remaining feature from the last 24 hours of trace records on both hosts: fired, applied, effect and regressions; a feature with no trace is reported as untraceable (#279). Router savings count only applied decisions, and a session with a request that never returned, failed, or has incomplete usage is unknown, not a saving. Function Compact records are counted.
- Gate A and Compact judge only what a person typed: task notifications, compaction summaries and queued host prompts are not requests, and late results apply only to their own generation (#281, #284). Reason labels in records and the dashboard are distinct and closed (#285).
- Codex: an explicit `-m` model and `codex exec` model/effort are kept; a session started without a connection is recorded and told (#282). Worker read commands are classified by an exact git option allowlist, configured git, textconv, filters, pagers and external diff count as writes of unknown target, `status` collects a finished turn and names the reservation's blocker, and connection failures are recorded once (#287, #293).
- Router: a SendMessage resumption runs native instead of being routed as a new spawn, a root turn is no longer released mid-turn, a model named for another tool is not read as a root control lock, and applied effort, cache TTL and `cost.usd` come from the transcript (#283, #290, #291, #294). Traces are kept 48 hours.
- Worker results reach the coordinator through one projection on both hosts: status, summary, changed paths, interfaces and blockers, each screened for credentials and dropped field by field on a hit; check commands, notes and failure prose are never stored or replayed. A finished Claude background worker settles on every host notice shape, so its reservation no longer outlives it.
- The credential screen (one authority, mirrored for the Router) recognises a credential word at the end of any key name in JSON, YAML, env, headers, query strings, kwargs, CLI flags and prose; credentials passed as command-line arguments (curl -u, database, redis, docker, sshpass, openssl and others); shell defaults such as `${PASSWORD:-…}`; Jev, Google, Stripe, npm and GitHub token formats; while ordinary code such as `credentials: 'include'` or `max token: 4000` no longer blocks routing. A corpus of common credential formats and a differential test over 228,988 generated inputs require every 0.8.31 positive to stay detected, and the screen stays linear (a 100 KB adversarial input under 20 ms).
- The dashboard's execution circuit animates live records as they arrive (record-to-screen p50 130 ms, from 2,903 ms).
- Restore Router routing of Gate-dispatched worker steps, which was refused because the dispatch marker looked like a credential.
- The project is MIT licensed, and every archive ships the LICENSE and the plugin icon.

## v0.8.31 — 2026-10-20 — Effort routing from a session's start, a version badge that fits its text

- Lower the root effort in a new session without waiting for a cold cache (#277). An effort change keeps the prompt cache, but the Router lowered effort on a warm cache only after seeing that in the same session, and its capability check could never say so (it needs a HIPAA status no host API reports): a session whose first turn kept its effort held every later downgrade at the cached effort. Over the trace, 62 effort changes Jev chose in 9 sessions were held, 5 of them in the two sessions since the 2.1.304 restart. The last effort-change observation per model is now kept in the plugin store, so a session starts from an earlier session's hit (`effort_cache_basis: earlier_session`); a gateway or disabled betas never use it, and a miss restores the hold for that session and the next. The three misses recorded so far were returns to a model after another model's requests (out of the cache's reach, #274), not effort changes, and each turned effort routing off for the rest of its session: an effort change is now judged only on a request right after the same model's own. The trace holds 38 root hits and no miss an effort change caused. What the released downgrades save in output tokens was not measured.
- The dashboard's version badge was a fixed 14.4em, sized for its longest text, so `v0.8.31 · 최신` sat in a 158 px pill with most of it empty. It now fits its text in place (86 px for the current-version text, 145 px with an update named, up to the old width). Its text arrived from `/api/version` after the first frame, which is why it had a fixed width: the server now puts the version it would answer in the page, so the badge has its text and width in the first frame and the header does not move. A badge hidden for an unknown version keeps no text, so it no longer grows while invisible.

## v0.8.30 — 2026-10-20 — Root switches within the cache's reach

- Price a root model switch by whether the cache it reads is still in reach, and return to the baseline before its cache leaves reach (#274). A request reads an earlier cache entry only from at most 20 blocks back, but the cost guard read a model's cache as warm for its whole TTL. Over 100 returns to a model within 55 minutes in three transcripts (2026-10-16 to 10-19), every return with at most 5 requests between read its cache (47 of 47), 4 of 6 with 6, 1 of 6 with 7, none of 41 with 8 or more. On 2026-10-19 a Haiku move was priced as reading 99,448 cached tokens after 18 Opus requests and read 30,040 (estimated −$0.128 to −$0.118, about −$0.088 to −$0.052 by the recorded usage); in a v0.8.22 session the return to Opus after 11 Haiku requests read 29,836 and wrote 123,451. Root requests are now numbered: a target last answering more than 5 requests back is priced as an unknown cache, 8 or more as cold, and a switch serves at most 5 requests counted from the baseline's last one, after which the turn runs on its native pair (`root_stop`, `baseline_reach`); a turn with none left keeps the baseline. Codex and spawns are unchanged. The dashboard names `cost_unknown_hold` and `baseline_reach`.
- The installed-host model dispatch test now sends every routed pair through the real Claude host and checks the model and effort of each API request: root Opus low, medium, high, xhigh and max, Sonnet and Haiku low, medium and high, and workers on Sonnet low and medium and Opus low, medium and xhigh besides the pairs it already covered (23 cases).

## v0.8.29 — 2026-10-19 — A livelier Jev traffic strip, Router docs on max

- The dashboard's Jev traffic strip covers 2 minutes instead of 30 seconds and runs on a ruler that scrolls at the ticks' speed while the stream is live; pausing, a lost connection or reduced motion stop it. Jev calls arrive about once a minute in bursts: over the last 3 hours a 30-second strip was empty 76% of the time, a 2-minute one 44%. No tick is drawn without a recorded call.
- The Router README said Opus and Fable could be moved to `max`. Router never offers `max` (since v0.3.0): a native `max` is kept or lowered. The docs now say so; behavior is unchanged.

## v0.8.28 — 2026-10-19 — Root model switches priced over a turn

- Price a main-session model switch over the requests a turn runs instead of the next request alone (#271). A switch rewrites the conversation's prompt cache once and saves the read and output price difference on every request after it, but the cost guard compared that one write with one request's saving, so it held every downgrade of a warm conversation: from v0.8.24 to v0.8.27 Jev proposed a cheaper main model 42 times (Haiku 25, Sonnet 17) and none moved. A root switch is now priced over 5 requests (`TURN_HORIZON`, the p90 of requests per root turn over 698 turns, 2026-10-16 to 10-19), each producing the newest request's output; a spawn is still priced on its first. At a 150k Opus prefix Haiku repays its write within the turn and moves, Sonnet takes about 20 requests and stays held (at a 1.5k-token last output; a longer one moves sooner, a shorter one holds Haiku too). Codex and spawns keep the one-request price and its zero-to-previous output scenario. An unobserved prefix, cache state or price still holds, and an effort change is unchanged.
- Measured before the change, not a measured product effect: replaying the recorded inputs and Jev proposals of the 9 sessions since 2026-10-16 through the shipped `switchCost` at the observed 1-hour TTL (441 requests after a 5 to 60 minute pause, 430 read their prefix), 13 of the 42 held proposals pass, the replay makes 7 switches (the rest fall in turns already switched) and the API list estimate falls from $58.61 to $56.39 (−3.8%); 2 sessions fall 6.1% and 15.8%, 1 rises 0.6%, 6 are unchanged. With no guard, as v0.8.22 ran, the total falls 11.2% but 6 sessions rise, one 27.5%; horizons of 6 to 10 let one session rise 3%, 15 one 13%. Output quality on Haiku was not measured. The return is priced at the baseline's read rate, so a 5-minute baseline cache expiring within the turn is not counted. A real-host smoke (local build, real Jev, `-p --resume` per turn) moved a 26k and a 117k Opus conversation to Haiku for a one-line answer, observed Haiku answering, and returned to Opus for the next turn's file reading. Codex keeps the one-request price: no Codex replay was run.

## v0.8.27 — 2026-10-19 — Spawn routing in the dashboard's Jev totals, Router-changed spawns, a plainer dashboard

- Count the Jev call that routes a subagent in the dashboard (#267). The spawn record carried its tokens and Jev model but no `duration_ms`, which the dashboard reads as a Jev call's measured response, so those calls were missing from today's calls, tokens, cost and latency (4 calls and 12,925 input tokens on 2026-10-19). The spawn record now carries `duration_ms` and `hook_version` as root and child records do.
- Stop counting a subagent whose model Router changed as a response model mismatch (#268). A worker result compared the model the caller passed with the model that ran, but Router replaces that model before the host runs it, so every changed spawn read as a mismatch (3 on 2026-10-19). The result now takes the model Router sent from the same call's `spawn_result` and keeps the caller's model as a "Router 변경" line.
- Make the dashboard read as decisions instead of records (#269). The 30-second call timeline, almost always empty, is gone. The decision basis panel names its questions and answers in words and shows a yes/no answer with its probability; the call log names the scope of every feature's call and keeps its rows while one is pressed. A Gate response and its policy are one stage in the run detail, consecutive identical records are one row with their count, Router stages are named by event and summarised by the setting they sent or kept, and durations past an hour read in hours and days. The stage details show the run, the part of the reason the card does not, the effect, the next stage and the cause. Runs are listed without the repeated source and model, and the attention breakdown counts runs as the attention count does. A Router call's typed answers load with its stage details, not in every frame (1.47 MB to 1.22 MB in the 2026-10-19 trace).

## v0.8.26 — 2026-10-19 — Dashboard stage details, resumed cache after notifications, new session model

- Show the stage's newest Jev call in the dashboard's stage details (#261). The panel read its one Jev line from the feature's newest stage, but Router and Compact record a host or local stage after the call, so the line was always `–`. It now reads the newest Jev-lane stage of the feature and draws its latency, tokens, estimated cost and Jev model; the card and the decision basis panel keep the decision and its probability.
- Restore the root cache after a process that ended on task notification turns (#263). The saved observation carried the request's message count, which a task notification's request inflates in memory: after two notifications the last request carried 44 messages and the resumed one 39, so the resume read as a compaction and its first switch held as `cost_unknown_hold` (3 of 32 resumes in the 2026-10-19 bench, every one after two notification turns). The save now keeps the host transcript's length, 11 there and 12 resumed, and a resume compares that. A resume that restores nothing logs `cache_restore_skipped` with its reason (`no_record`, `no_cache`, `shorter_request`) and both counts.
- Keep a new session's own model when settings name another (#265). A conversation counted as under way when its first request carried more than one message, but the host's first request of a new session carries its own context messages (17 on 2.1.303), so a new `--model opus` session with Sonnet in settings ran on Sonnet. A conversation is now under way when its transcript already holds an assistant message; a failed read leaves the person's pair. Since v0.8.25.
- Answer a snapshot request with the new record when no viewer is open (#266). With new records the request waits out the rebuild pause once, but a timer can wake a millisecond before `Date.now()` reaches its delay (999 of 1000 ms observed), so the refresh after it skipped the rebuild and the answer left the record out. The request now waits until the pause has passed by the clock.

## v0.8.25 — 2026-10-19 — Resumed root cache, resumed baseline, trace retention

- Keep the root's cache observations across a resume (#258). They lived in process memory only, so a session that runs one process per turn (`claude -p --resume`, the A/B bench) judged every root switch with no prefix and held it as `cost_unknown_hold`: on 2026-10-19 the bench's D cells held all 13 root decisions, every first turn of a process with `prefix: null` while the same process had seen a warm 110k Opus prefix 25 seconds before. The plugin store now saves the observations of the last root response with the session's record (one write per root response) and the next process restores them on its first root turn, judged by their own age and TTL as before; a request shorter than the saved one, a compaction or rewind since, restores nothing. The record shows `cache_restored`. The switch cost guard itself is unchanged: it still prices only the next request and the one after it, so on a long warm session a downgrade is now held as a measured `cost_hold` instead of an unknown, and root model moves stay rare there. Changing that is a cost-policy change and needs its own bench.
- Read the native model from settings for a resumed conversation with no stored record (#259). A session last routed to Sonnet under 0.8.23 resumed on Sonnet under 0.8.24 and kept it as native (`baseline_source: turn.step`) although settings named Opus: with no record, a turn that named a model was taken as the person's own even in a conversation under way, which the README already said takes the settings model (`host_environment`). A new conversation (one message), or settings naming the turn's own model, still keeps the turn's pair. A session 0.8.24 already recorded this way keeps that record; run `/model` once in it.
- Delete trace records older than 3 days from every session (#257). Retention ran only when the evidence MCP server started, so a host where it never connected kept every record. The gate's SessionStart hook now starts the same once-a-day pass in a detached child, so the hook neither waits for the scan nor fails with it.

## v0.8.24 — 2026-10-16 — Jev 1.14, root drift, spawn bounds, steadier dashboard

- Bound every routed spawn by its tools (no option; quality not yet measured): the role its capability answer selected is limited by what the spawn can do. A spawn that cannot edit (Explore, Plan, or an agent file whose tools hold none of Edit, Write, NotebookEdit, MultiEdit or Bash) may run the cheapest role on a clear, ordinary, unlocked `mechanical` or `routine` answer (`tool_read_only`). A whole `Bash` or all tools (no `tools` list, or `*`) counts as editing, and a spawn that can edit runs no role below standard (`tool_editing_floor`, `tool_editing`). Bash granted only by a command pattern, an unread or unparsable agent file, or any other tools the hook cannot read keep the baseline (`tool_unknown`). The final model is never above the baseline or the agent's declared model (`tool_ceiling`), so a baseline below standard stays where it is. Records carry `spawn_tool_class` and the `tool_*` model reason.
- The six owned agents now withhold `Agent, SendMessage, Skill, Artifact, ArtifactComments, ArtifactData` (planners also `Edit, Write, NotebookEdit`) and set `omitClaudeMd: true`; `tools` stays absent so connected MCPs are still inherited. `npm run gen:agents` writes both, and doctor fails an installed agent whose `disallowedTools` or `omitClaudeMd` differs. Restart Claude Code so the agent definitions reload.
- Pin `jev-1.14.0` for Gate A/B, the Router, Compact, Evidence and Codex (config default and sample, `JEV_MODEL`, `EVIDENCE_MODEL`, the bench). Price, context length and tokenizer are the same as `jev-1.13.0`; `jev-latest` still points to 1.13, so the versioned ID is pinned rather than an alias. A `jevModel` set in a config file is unchanged. The bench prices both versions, so recorded 1.13 answers keep their cost. Measured before the move on 2026-10-16 and listed in the next entry; the Router README has the tables. Gate A calibration on the 29-prompt admission set gave the same 28 of 29 choices and the same input tokens on both versions.
- Measure the move before making it, and keep the numbers. `bench/results/jev-1.14-migration-2026-10-16/` holds the aggregates, the scripts and what was decided from each; the raw per-call records stay outside the repository. One day, one person's labels, small samples; none of it is a measured product effect and none is a token saving. Router dev split, now 84 labelled requests (12 `hard_short` complex requests added before any run after the first held-out run showed two complex requests at `medium` effort, `d-c21` to `d-c32`; the frozen held-out split is unchanged), 3 repeats: 1.14 shipped policy 97.6% exact / 1.2% under / 1.2% over, 1.13 96.4 / 1.2 / 2.4; the cheapest-first order 96.4 / 1.2 / 2.4 against 95.2 / 1.2 / 3.6; complex answers served below the labelled effort 5 of 96 against 6 of 96, and the same three requests (`d-r16`, `d-c21`, `d-c32`) carry every effort miss on both. The held-out split ran twice on 1.14: 98.4% exact, 0% under (95% upper bound 5.7%), 1.6% over, 0 of 20 probes moved below their pair both times, the same as 1.13 on that split; effort inside the labelled range 96.8% then 98.4% (1.13: 100%). Gate B worker tiers on 37 labelled items and the planner on 16, 3 repeats (`bench/v5/gate-b-set.json`, `scripts/gate-b-calibration.mjs`): the production atomic shape agrees with the label 108 of 111 on 1.13 and 109 of 111 on 1.14, the composite shape 94 and 93, the planner 45 of 48 on both. A first Gate B run that left out every prior attempt (a field-name defect in the script, found in review) is withdrawn and kept beside the corrected one. Compact selection (`bench/compact/selection-eval.ts`, 8 scenarios, 5 repeats, scored on what the selector keeps): 212 of 240 on 1.13 and 221 of 240 on 1.14 against the `required` labels (two earlier runs scored on the model's raw answers gave 212 / 221 and 214 / 220). Evidence relevance (`bench/evidence/relevance-eval.mjs`, 185 candidates, 5 repeats): 163 and 165 exact (an earlier run 163 and 162), no relevant candidate folded on either. Compact reads 6 to 9 of 240 higher on 1.14 in every run (212 to 214 against 220 to 221) on these 8 small scenarios, which does not establish a general accuracy gain; the other differences are one to three answers. No criteria or code path was changed because of any of it.
- Compressed request bodies and the long-context header were evaluated and not adopted. `gzip` and `zstd` cut the wire size by 57 to 83% but moved the median latency by about 1 to 2 ms on 170 to 210 ms calls (9,000 requests, mostly inside the interval), the Router and Compact mods cannot send a binary body, and `zstd` needs Node 22.15 against an engines floor of 22. `TypeSafe-Danger-Zone-Long-Context` adds about 250 ms at 40k tokens and 1.7 s at 150k, the provider calls it less accurate, and in 3 days of traces and 3,223 typed prompts no request came near the provider's limit (it refuses between about 33k and 36k tokens without the header, observed on the live API); the local caps that do trigger are packing limits at a third of that, so the header would not lift them. Revisit if a trace records `context_exceeded`.
- Show `context_exceeded` and `rejected_input` on a Compact selection step with a label instead of the raw code, and group models with one price in the dashboard credit note (`jev-1.13.0 · jev-1.14.0, 100만 토큰당 $0.042`) instead of listing each. The 400 branch reads at most 4 KiB of the error body under the same deadline; an oversized, non-JSON or never-ending body stays a plain `http_400`.
- Pin that a Jev answer with fields the product does not read (a `legend`, a `rationale`, a `confidence` beside a `noul`) decides exactly as one without them, at Gate A, Gate B, Compact selection and Evidence; the validators were audited and needed no code change.
- Repair two causes of stale Codex runtime tests that were not the pin (8 of 32 failed on v0.8.23 before any change): three reads parsed the `.retention` marker the trace writer keeps as a trace record, and the fake Jev answered a `model` question that the Codex Router has asked as `capability` since v0.8.22. Three cases (`routing-model-luna`, `routing-root-model`, `routing-root-both`) expected a model move to `gpt-6-luna` on a thread with no observed usage, which the switch cost guard below now holds; they now expect the held model and the `cost_unknown_hold` reason, as the Claude runtime test already did. `npm run test:codex:runtime` passes against Codex CLI 0.162.1.
- Codex: a native `spawn_agent` child request (turn metadata `thread_source: "subagent"`, or a `parent_thread_id` other than its own thread) no longer binds to the root through the root's `session-id` header. It used to overwrite the root's saved request items, take the root's routed model and effort when its own pair matched the root's, and be recorded as the root's latest submission and usage. It is now forwarded unchanged and unrecorded, like any request the proxy cannot bind; hook trust for it is still checked against the root. `jev_agent` workers are unchanged.
- Name Jev's request errors. A 400 whose body says `max_tokens_exceeded` is `context_exceeded`, and 400, 413 and 415 have their own codes (`http_400`, `http_413`, `http_415`) instead of `http_other`; the Router records `context_exceeded` and counts 415 as `rejected_input`. Each still keeps the original call, without a retry.
- Router: a pair the Router sent itself never becomes the root baseline. A resumed Claude Code session runs its main loop on the model of its last answer, which may be the Router's own patch, and that pair used to be read as the person's choice. The plugin store now keeps each session's native pair and the Router's last root request (`router-root:<session id>`, the newest 200 sessions). At a resume, an incoming pair equal to that request is drift, as is a pair equal to a recorded drift later in the session; every drifted turn, routed, kept, held or unassessed, runs on the native pair while that model is still an allowed, available target (`baseline_source: stored_native`, with the incoming pair recorded). Any other pair is the person's own `/model` or `/effort` and becomes native. With no stored record, a conversation already under way takes the native model from `ANTHROPIC_MODEL` or settings `model` and its effort from the effective effort setting (`host_environment`); a new conversation's own pair is native. A stored drift whose model the settings name is the person's choice, and a drift is dropped when the settings model changes or cannot be read again on a later turn. An environment pin keeps its dimension. A main-loop spawn that inherits its parent's model inherits the native model during a drift.
- Router: root records are saved in order, only when changed and off the step's path, and a save queued in one session is dropped if the session changed before it ran, so it is never written under the next one. A record read begun for an earlier root turn or session is never applied after a newer one began, and the same first step dispatched again before its turn is stored waits for that turn instead of opening it a second time.
- Router: subagent steps choose effort only. The model is chosen once, at the spawn: a step on another model re-reads the child's whole conversation without its cache.
- Router: a user or project agent (`.claude/agents/<type>.md`, project first, then `CLAUDE_CONFIG_DIR` or `~/.claude`) is assessed from its file's `model:` (absent or `inherit` is the parent's) and is only ever moved down from a declared model; a declared model outside the catalog is skipped as `baseline_unknown`, and a plugin's agent or an unreadable file keeps its model. A spawn whose `name` addresses a subagent the session already has is a SendMessage resumption and stays native (`resumed`). At a spawn, an instruction about which model another tool, program or agent should use (for example running a CLI with a named model) is no longer read as a lock on the worker's model; one of 107 real briefs had read as `explicit_lock` at 0.93.
- Hold a model switch unless it costs no more than staying in every scenario the observed usage allows, at the Claude root, at a Claude spawn and in the Codex Router. The estimate takes the newest request's prefix (its input, cache reads, cache writes and output) plus the new input the switched request carries, at least one token, and prices both models at the provider band for that whole request; the new input sets the band only, not the token count. A side whose cache state is unknown is bounded by its read and write rates, a TTL the host does not report spans 5 minutes to 1 hour, and the request after it may go back to the baseline (a new subagent has no conversation to go back to). An unobserved prefix, cache state or price now holds (`cost_unknown_hold`; it used to allow), and a dearer estimate holds (`cost_hold`). An upgrade by documented role is never held for cost (`upgrade_allowed`); an effort change alone is not checked. Records carry `cost_reason` and the estimate's evidence. A model not observed in the current cache epoch counts as cold, and the root effort floors treat a TTL the host does not report as up to one hour (`unknown_ttl_upper_bound`, was a 55-minute fallback).
- Parse agent frontmatter once for doctor and the Router: YAML block lists (`tools:` followed by `- Read` lines) are read, an unquoted item ends at ` #`, and a blank or comment line inside a list does not end it. The Router reads `model:` and whether `tools` and `disallowedTools` grant an editing tool; `Bash` counts as editing.
- `doctor --verbose` prints the measured compaction point: the median `preTokens` of automatic compactions in the newest transcripts of this project's folder under `<config>/projects` (every folder when this project has none), how far that is below the configured window, and that a target point T needs `autoCompactWindow` = T + that offset. It reads only the compaction boundary records. `docs/bench-ab.md`: the host compacts at the window minus a fixed offset, not a fraction of it (a 300000 window compacted at a median 268K on the owner's sessions, 2026-10-16, and `autoCompact.threshold` 0.7 had no visible effect).
- The dashboard keeps its layout still while records arrive: the version badge, connection state, notice, stat lines, circuit cards, inspector, run facts and list rows have fixed sizes or slots, and the executions list redraws a run that changes place in its new slot instead of moving rows. The header has three stats (the response median moved to the call log) and the state filters no longer show counts.
- Dashboard circuit: the rail is a thin line with a `Jev` badge at its left that names the Jev version of the latest recorded response and is marked while a response is awaited (a recorded request without its response, or a dot on the rail); the latency label at its end, the ambient sweep and the moving wires are gone, so only a Jev call moves. The returning dot carries its response time and leaves it in view a moment after it lands. Each card is a fixed 132 px with a line for the recorded reason (a routed change names the baseline it left) and a bar for the decision's probability. The inspector shows only the host, the Jev response time, the stage help and the link; the card already shows the rest.
- Dashboard Jev call log: one full-width card. Its header holds the median, p95 and the estimated cost, whose list-price note is the value's tooltip. A 30-second timeline has one lane each for Router, Gate A, Gate B, Compact and Evidence; a bar starts where its response started and is as long as it took, and an awaited request grows until its response arrives. Fourteen fixed rows show time, feature, scope, input tokens, response and result, and a request without its response counts up in its row. Selecting a row pins its decision basis (each question's top answer, its probability with the threshold as a tick, and the recorded reason code); `Follow latest` returns to the newest call. The live/pause buttons and the separate Jev response card are removed.
- Redraw the README's animated dashboard sample (`assets/readme/dashboard.svg` and `dashboard-dark.svg`) from the new page with sample data: still CSS-only, no script, English, marked as sample data and still under reduced motion. It shows the `Jev 1.14` rail, the timeline, the call log with its decision basis and the estimated cost without its tooltip note; the README alt text names the new parts.
- `node dist/bench/ab.js run` takes `--plugin-dir DIR` (a built checkout, keyed `jev-gate@inline`, with the installed copy disabled so its hooks do not run twice) and `--host-settings FILE` (top-level host settings per condition, such as `autoCompactWindow`). The plan identity always records `plugin_dir` and `host`, so a resume that drops either flag differs from its plan; a plan written before these fields reads them as unset. `npm run bench:router` gains `--split spawn` (asked as a child contract at spawn scope) and `bench/router/golden.json` gains 12 spawn items; no spawn-split result is recorded in this release. Bench reports price a record without a Jev model at the configured default.

## v0.8.23 — 2026-10-16 — A model mention is not a model lock

- Stop reading a mention of a model as a model lock. "It still works on Opus for everything, check it" kept Opus because Jev answered `model_lock` at 0.62. The control criteria now say a lock is an instruction about how this work runs, and naming, asking about or complaining about a model or effort is not one; and a lock read below 0.8 counts toward a clear task (`weak_lock` on the record). Explicit locks ("use Opus for this", "don't switch models", "keep model and effort") still read 0.96–1.0 and still hold. The dev split gains 8 labelled requests that mention a model without pinning it. With `jev-1.13.0` the frozen held-out split stayed at 0% under-routed and 0 of 20 probes moved; exact was 96.9% against 98.4% before, and the two extra misses are task-clear readings, not locks.

## v0.8.22 — 2026-10-15 — Capability routing, Codex successors, classic Compact, dashboard limits

- Ask Jev what capability the work needs instead of which model to use. When every eligible candidate has a documented role and the baseline is offered, the Router's root, child and spawn questions, Gate dispatch and Codex now ask one capability choice: `mechanical`, `routine`, `complex`, and `open_problem` only with a frontier candidate, plus `unclear`. Each option has what it covers, examples and what belongs to a neighbour, and names no model, role, effort or price. The batch also has one effort score per offered model. Code maps each role to one model (the baseline for its own role, else the role preference, else catalog order) and reads the answer in role order with the existing floors, control lock, downgrade risk guard, cache hold, pins and Astra/Fable rules. `unclear` keeps the native model and effort. Candidates without a documented role keep the v0.8.21 pair question unchanged. Records carry `policy: "role"` and the role → option → model map.
- Treat text in the request that names a model or claims routing was already decided as part of the task, never an instruction.
- Serve a Gate retry at least one role above the model its failed attempt recorded, as a fresh worker.
- Add `npm run bench:router` and `bench/router/golden.json`: 64 dev and 64 frozen held-out labelled requests plus 20 injection probes, asked live as fresh root turns. The options are listed most capable first because that order put less probability below the label on the dev split. On the held-out split with `jev-1.13.0`: 98.4% routed to the labelled role, 0% under-routed (95% upper bound 5.7%), 1.6% over-routed, and 0 of 20 probes moved below their pair. The v0.8.21 pair question had 85.9%, 12.5% (22.8%), 1.6% and 3 of 20 on the same requests. One person wrote the labels and the rubric, so this measures agreement with the rubric, not task outcomes or cost. The Router README has the tables.
- Codex: a `gpt-<major>[.<minor>]-<family>` model is superseded when the account catalog lists a newer general model of the same family; the newest one is its successor. A superseded model is never a target or tier default (`excluded.superseded` counts them), even when its description does not say older or previous. A root or child whose own model is superseded, for example `gpt-6-sol` or `gpt-5.6-sol` with `gpt-6.1-sol` listed, runs on the successor when model routing is on, the model is not pinned and the successor is an allowed target for the same effort, also when Jev fails or the key is missing. Records carry `superseded_baseline` with from/to. Otherwise the native model stays. IDs outside that grammar are never superseded.
- Option structure and instruction wording after ruban-24/switchboard, and the anti-injection sentence and evaluation protocol after dirien/jev-router (both Apache-2.0).
- Make Compact deliver on a host that passes `session.compact` over (Claude Code 2.1.299+ with a Team or Enterprise seat, or managed settings), with no setting written or changed. The plugin's own `hooks.json` now runs `dist/compact-hook.js` on `PreCompact` (Jev-selected steering for the engine's summarizer: no `<analysis>`, a summary under a share of the budget, 12,000 characters at the default), `SessionStart` with `source: compact` (a restore of the latest requests, latest failed calls, Jev-named results and touched files, at most 9,000 characters, summary plus restore within `compactBudgetChars`) and `PostCompact` (records the summary's size). It guides and supplements the native compaction and cannot replace it. The function path, where the host lets it run, is unchanged and writes a marker so the classic hooks never also act on a compaction it was asked about. Every hook exits 0 and an error leaves the engine's compaction as it was. On a Haiku 12-file task, 3 runs per arm, the engine's compaction took 9.3 s native and 5.6 s with the classic path, and the context after it was 9.7K against 10.9K tokens; those are a toy measurement with the earlier 4,000-character share, not a cost or quality claim.
- Doctor states the seated-host status plainly and checks the three classic hooks and `dist/compact-hook.js`.
- Show the Router's capability answer on the dashboard: the kind of work it named and the model the role map proposed, control and capability answers in the pair-receipt shape, and labels for `capability_unclear`, `retry_step_up`, `superseded_baseline`, `risk_blocks_downgrade`, `cost_hold` and `candidate_unavailable`.
- Remove the dashboard's four remaining limits (#252). A record landing in a long Codex turn remakes only the steps whose pairing or age it changes, and reuses the rest by identity instead of rebuilding the whole group. String caches keep two generations, one per rebuild, so they are bounded by the window the dashboard reads instead of growing to 200,000 entries and being cleared whole. Records that already name their host are no longer copied, repeated step texts share one string, and a Mod record is built only as its row (as a record it built nothing visible: 57,000 of 59,000 builds on one machine's traces). Rebuild pacing counts from the previous rebuild's start, four times its own time within one to four seconds, without the directory reads, and a waiting record starts on a timer instead of the next scan. On a copy of one machine's traces with two viewers open and one record a second, one run each: the server's peak footprint went from about 720 MB to about 450 MB and record-to-screen delay from p90 1.27 s, max 5.7 s to p90 0.93 s, max 1.06 s; average CPU was 8% and 7%. These are one run on that copy, not a general guarantee.

## v0.8.21 — 2026-10-15 — Router model mass, task notices, dashboard CPU, 3-day records

- Read the Router's model answer as ordered mass, as effort already is (#240). The cheapest role whose cumulative lower mass reaches the downgrade floor is chosen, else the highest role whose upper tail reaches the upgrade floor; a split vote such as keep .23 / Sonnet .34 / Haiku .41 now moves to Sonnet instead of holding on Opus. A tie is read the same way and holds as `low_confidence` instead of `answer_invalid`. Unknown roles and a crossing role held by more than one version keep the nominal reading; the floors, the control lock and the downgrade risk guard are unchanged. Replaying 72 hours of recorded answers with floors at .5 moves 93 of 387 root assessments (14 before) and 137 of 2,450 child steps (0 before); that is a policy replay, not a measured cost or quality effect.
- Record the pair answers and selection diagnostics on every Router `spawn` record (#241).
- Notice a compaction the host never announced (#242). On Claude Code 2.1.299+ the host's security default passes `session.compact` over for an installed plugin in Team and Enterprise organizations; a request that carries fewer messages than its loop's last one now resets that loop's cache state the same way, recorded as `context_reset`.
- Route a `<task-notification>` turn as the continuation of the person's last request (#243). Its machine text is no longer sent to Jev or kept as a recent request; the root record says `turn_source: "task_notification"`.
- Label a subagent whose spawn kept its effort with the pair's own reason instead of `answer_invalid` (#244).
- Never ask Gate A about a host task notification (#245). It no longer costs Jev calls or opens a new generation that pushed the current job into history; `admission_result` records `task_notification`, outside liveness.
- Keep 3 days of trace records and dashboard history instead of 7. Older trace files are removed by the next retention pass after the update.
- Doctor warns when Compact cannot run because Claude Code 2.1.299+ seats its built-in plugin security default for a Team or Enterprise organization or a machine with managed settings, and the Compact README shows the managed-settings fix (#246).
- Make the dashboard cost what new records touch (#247). It no longer rebuilds without a new record: age and window edges count only where a shown answer changes, and the 30-second reconciliation reads only files it has no record for, since trace files are written once. Under a record stream a rebuild waits three times its own duration (one to four seconds), and rebuilds only the records' own group of related records, keeping totals and sorted lists in place; a viewer still sees a new record within about five seconds. Reconnect leases are capped at 64. On a copy of one machine's traces with viewers open and one record a second, the server's CPU went from 71% to 10% and its footprint from about 1.3 GB to about 620 MB; a single rebuild from about 0.6 s to about 25 ms. These are measurements of that copy, not a general guarantee.

## v0.8.20 — 2026-10-13 — README dashboard, run list fixes, Codex restart recovery

- Put the live dashboard right under the results at the top of the README, and redraw its sample with the current English labels: Execution overview, Running executions, Needs review, the Past errors filter, Stage details and Execution detail. The README's dashboard guide and record table now name the same labels, the Past error state, refused worker contracts and host ends, and how to update the Codex plugin.
- Keep long run states inside the State column (#236). "Outcome unobserved" and other long labels wrap in the run list instead of running over the execution title.
- Show a generated run title in English in the Execution detail header and in the run row's accessible label, as the run list already does (#237).
- Release a Codex worker's reservation after its host restarts (#239). A reservation now records the app-server process that runs its worker. Once that process has exited, the worker cannot still be writing: its write-scope protection ends for every session, and the next hook event or `status` of its session settles it as interrupted at its turn, with a failure record, a receipt that is not an accept, and the result that `status` returns. Before, a restarted host never settled it, `status` answered that no execution existed, and every write in its scope stayed denied; a worker started from the home directory blocked writes across the whole home directory. While the recorded process still runs elsewhere, protection stays and `status` says so. A reservation written before this version has no recorded process: it stays protected and `status` explains why, and an explicit user `cancel` releases it. Job retention may now remove a file whose only Codex executions belong to exited hosts.

## v0.8.19 — 2026-10-13 — Live dashboard, native spawn models, trace retention

- Stream dashboard changes as patches (#227). The first frame is whole; after that only the runs, steps and fields that changed are sent, and a viewer whose base is stale reconnects for a whole frame. A running step carries its `startedAt` and the browser counts its elapsed time, so an unchanged step is no longer resent every 2 seconds.
- Rebuild only what changed (#226). A new record recomputes only its own session; unchanged open sessions are reused, and without new records the dashboard rebuilds only at the next moment an age label or state can change. The worker activity reader, its watched transcripts, the event list, the live board and `/api/worker-history`, which no view has used since v0.8.18, are gone from frames and the server, and the dashboard no longer computes the event list or the live board at all. A Compact selection and its result written in the same millisecond get their own step ids, so they no longer resend their run and the feed whole.
- Draw the dashboard incrementally (#228). Run rows, the call log, the run detail and the stage inspector are rebuilt only when their own data changes; rows are moved instead of recreated, keep their focus and keep the scroll position. Counters and live times write only text that changed.
- Show every recorded step as it lands (#230). Each new record of the eight circuit features flashes its node, its node strip and its run row in recorded order, including policy, host and lifecycle records; only measured Jev responses travel the rail and set the latency readout. The "Jev traffic" bar shows requests as short ticks and responses at their latency over 30 seconds. Between records a soft sweep runs along the Jev rail and the node wires flow; neither carries a record, and both stop when paused, disconnected or under reduced motion.
- Load the dashboard lighter. Frames leave out step details, routing and session/agent ids; a step's full record is fetched from the local `/api/step` when its detail opens. Large first frames are drawn in the next task and the run list is filled 20 rows at a time, so the first load no longer blocks the page in one long task. Bars of running steps in the run detail grow on the same tick as their elapsed time.
- Record the Jev model on Claude Router and Compact responses, so their steps show the same receipts as the other features (#225).
- Compare a native Claude spawn's observed model with the host's own selection (#224): the call's `model`, else the parent model for a fork or an inheriting built-in. A custom agent whose profile model the Router cannot see is recorded as unobserved instead of being compared with the parent model, and a model pin or alias remap is checked before a mismatch is recorded. Explicit mismatches are still flagged. Existing records are not reclassified.
- Separate current problems from past errors on the dashboard (#223). "Needs attention", its count, the state filter and the run detail now mean a failure that may still affect work: one whose later records of the same operation on the same host also failed, or that has no later record ("Current impact unknown"). A failure followed by a success of the same operation, or caused by the request's own arguments (`invalid_input`, `out_of_scope`, …), stays in the history as a past error and is never shown as resolved or rewritten as a success. The detail shows the cause, current impact, last observation, host and session.
- Keep a closed reason and stage for Codex dispatch failures (#233): preflight conflict, reservation unavailable, native start rejected, failed turn, interrupted or termination unconfirmed, with whether the worker never started. The tool result, its status lookups, the trace and the dashboard show the same reason, never the raw error; an unstarted worker is no longer reported as interrupted, and a worker whose end was not seen keeps its reservation.
- Show a refused worker contract as a failure (#232). Only an accept receipt means the contract was accepted; an incomplete, invalid, rework or replan verdict makes the step an error and the run "Needs attention", with a closed reason (for example a reported pass not seen in the worker transcript, or a blocked worker) and the check ids (`#n`) it concerns, never the raw reason or reply text. A later host end, stop or policy delivery is shown as its own "Host ended" row and no longer turns the run done; a later accepted retry of the same task is drawn separately, and the earlier refusal stays recorded as a past error. Both Claude and Codex records.
- Judge Codex write conflicts by what a call actually writes (#234). Patch file headers, edit targets, a leading absolute `cd` and every path a shell command names are resolved, with symlinks and `..`, and compared with each managed worker's scope, so writes in an unrelated worktree and read-only diagnostics (`ps`, `git status|diff|log|show`, `gh issue|pr view|list`, search commands with quoted patterns, …) are no longer blocked. Commands with expansions, subshells or a later directory change stay protected, and a session outside every scope keeps its shell.
- Delete trace records older than 7 days (#231). The Evidence server removes this tool's own trace files from the trace directory it writes, at most once a day per directory, in the background after it starts; other names, subdirectories and symlinks are never touched, and a failure never stops the server. A record removed between listing and reading is no longer counted as unreadable.

## v0.8.18 — 2026-10-12 — Lean and Output removed, no host debug log, run monitor dashboard

- Remove Lean entirely (#217). The Lean execution path, executor agent, hook set, `lean` pack profile, bench arms, dashboard feature, config handling and docs are gone on Claude Code and Codex. A config file, `JEV_GATE_MODE`, the `gateMode` option or a Codex `gate.mode` that still says `lean` is an unknown mode like any other: on Claude Code the Gate does nothing for that call (`config_invalid`) and `doctor` reports it; on Codex only the Gate turns off and Router and Compact keep their own settings. Router, Compact and Evidence never read the Gate mode and are unaffected. Old Lean trace records and job-state fields are read as generic history.
- Remove Output entirely, on Claude Code and Codex: the Vitest log folding Mod (`mods/output`), `src/codex/output.ts`, its hook registration, the `outputEnabled` option and manifest settings, the Codex doctor line, the `mod_output` / `claude_output` / `codex_output` trace phases, the dashboard feature, bench arms and docs. A leftover `outputEnabled`, `JEV_CODEX_OUTPUT` or old Output trace record is ignored: no other feature is turned off and nothing is written.
- Stop writing to, and reading from, the host debug log. Router and Compact keep their independent trace records (`mod_router`, `mod_compact`), which are the dashboard's only source; the `$.ui.log(..., { to: 'debug' })` mirror, the recorder's debug sink, the debug-directory reader and `CLAUDE_CODE_DEBUG_LOGS_DIR` handling in the dashboard and doctor are removed, and no setup needs `--debug`. A Router or Compact option that cannot be read still leaves that Mod off; the one-line debug notice for it is dropped rather than recorded.
- Lay the feature circuit out as eight nodes (Gate A, Gate B, planning, workers, guard, Router, Compact, Evidence) in four columns by two rows, and two columns by four rows on narrow panels, with no empty or stretched cell at any width.
- Remove duplicated dashboard views (#217). The circuit no longer carries a second, paginated record list for a run, and the run detail is the single run-step view. The stage inspector drops its model and effort rows, which stay in the model record. The sidebar (feature list and privacy note), the live event panel, the header host chip and two explanatory notes are gone, and the version badge shows only when a version is known. Selecting a stage in the live circuit now also filters the run list to that feature, and selecting it again shows all; the brand moves into the header.
- Rebuild the dashboard as a run monitor (#217). Header KPIs (active runs, Jev traffic, Jev median, needs attention) sit above an eight-node circuit hung off a Jev rail: each recorded Jev call travels from the rail to the node it decided and back, and the node's decision line updates in place without shifting its layout. The run list shows status, run, the features it used, the latest decision with its Jev reply time, Jev calls, duration and activity; a call lights the matching feature chip in the same frame. A Jev call log shows one row per call (time, run, feature, question, answer, confidence, latency, tokens, list-price cost) with Live and Pause, and the Jev response panel shows median, latest, p95, today's calls, a 60-second latency strip and a list-price cost estimate (jev-1.13.0, $0.042 per 1M input tokens; billed credit is not returned by the API, and calls on an unpriced model are left out and counted). One run detail accordion replaces the work rails and the separate timeline; a step expands to its recorded question, choice, actual reply, confidence (with the switch threshold when recorded), tokens and cost. Every node keeps a 60-second strip with one tick per record. One record is one mark: nothing moves without a record, and pause, a lost connection and reduced motion stop all movement. No per-minute rate text is shown. The snapshot feed and `latency.recent` keep every record and Jev call of the last minute (up to 1,000), so the strips never under-report past the old newest-120 and newest-16 cuts. Layouts fit 320 px to wide screens; below 1180 px the call log and Jev response panel stack. The version badge with its update check stays in the header.
- Record native Claude child routing skips (#220). A child that is unregistered, natively remembered or stopped is still passed through once with its original model and effort, and the Router now writes one `child_route` record with the reason (`child_unregistered`, `native_child`, `child_stopped`), turn, step and the loaded hook version; a recorder failure never blocks the request. The dashboard labels unregistered and stopped children and hides the per-step `native_child` records.
- Add an animated, English sample of the dashboard to the README (`assets/readme/dashboard.svg` and `dashboard-dark.svg`): CSS-only, no script, marked as sample data, and still under reduced motion.

## v0.8.17 — 2026-10-12 — Owned dispatch, Gate C removal, Evidence and dashboard latency

- Deliver eligible owned worker dispatches instead of denying them with a generic "could not be verified" message (#211). A dispatch policy that exits non-zero or prints malformed output is reported as unavailable, an unstarted reservation is released once, and a concrete denial survives budget expiry and the baseline check. Every Router denial is recorded as a `spawn_denied` event with a categorical reason (`policy_unavailable`, `policy_denied`, `target_unsupported`, `target_restricted`, `target_not_allowed`, `subagent_model_pinned`, `no_eligible_model`, `restricted_baseline`, `unverified`).
- Stop showing past model requests as running when no response was recorded (#212). A request without its exact response is closed by a later turn or session end of its own loop: an aborted turn shows as interrupted, any other end as unconfirmed. A loop that has been quiet for ten minutes is no longer asserted live. Sibling, root and other-session ends never close a request, and elapsed time alone is never treated as a failure. Claude and Codex share the rule; Router turn and session ends are now flushed to the debug log.
- Remove the remaining Gate C code (#213). Worker acceptance is deterministic: the worker reports done, raises no blockers and every required check ran and passed exactly once. The Gate C question, request builder, decision function and `ResultVerdict` type are gone. `resultConfidenceFloor` is no longer a setting; an existing config file that still sets it loads and the key is ignored. An `advisory` on an old stored receipt is read as history only.
- Keep dashboard snapshots and live updates fast while records keep arriving (#215). Slow `/api/snapshot` answers were requests waiting for the rebuild in flight; with records arriving continuously the next rebuild started before the last one finished. A snapshot now returns the current frame at once while the live stream keeps it fresh (the first load still waits, and with no live viewer a snapshot still refreshes first). Rebuilds are incremental per session: a session whose last record is older than ten minutes and unchanged is not recomputed, newer trace files are appended without a full re-sort, and a record that arrives during a rebuild starts the next one as soon as the throttle allows. The incremental result is byte-identical to a full rebuild on a copy of real data (30/30, including clock jumps and host filters). On that copy (about 67.5k records, a new record every 200 ms, load average 11–15, 40 samples): snapshot p50/p90/max 243/1034/1345 ms → 18/32/105 ms, live-update lag p50/p90/max 2.2/3.1/>3 s → 0.96/1.36/2.37 s, one rebuild 907 → 412 ms median.
- Make Evidence find symbols anywhere in a large repository and let Claude Code use it (#216). Before reading, one `git grep -F -l` over the whole scope (started with an argument list, never a shell) picks the files that contain the symbol or term; if Git fails or its output is too large, files are read in path order as before. A capped or time-stopped search returns `next.cursor`, sealed to the server process, the request and the matched file list; a tampered, foreign or mismatched cursor is `invalid_input` and changed files are `source_changed`. Credential-like windows are returned as `omitted_secret` references in searches and read-backs. The schema change is additive (`cursor`, `next.cursor`, `coverage.filesMatched`, `omitted_secret`, `source_secret`). The Evidence skill is no longer hidden from the model, and worker and planner definitions name `jev_evidence` for use when the host lists it. On a 5,369-file frontend repository, four exact-symbol lookups that returned nothing (200-file cap reached) now return their definition in one call, reading one file; Git adds about 120 ms per call. A Git run that misses the 3-second budget under heavy load returns `deadline` without reading, and the same call can be sent again. Token or time savings for users were not measured.
- Publish the pre-registered Lean-versus-native episode comparison (#214) in `bench/results/lean-vs-native-2026-09-27`. On three episodes with follow-up turns, Lean cost 2.6–8.2 % more than native Claude Code and took about 18 % longer; no episode reached the 15 % saving threshold. The contexts were small (about 30–35K tokens), so the episodes do not cover long sessions; an offline upper bound on real usage traces does (every threshold policy cost more on Claude, an oracle saved at most 7.7 %). `auto` is unchanged, and Lean will be removed in a following release (#217).

## v0.8.16 — 2026-10-12 — README, pilot results, dashboard header and responsiveness

- Rebuild the README around installation, a measured long-session pilot and how the features fit together. The pilot (two real tasks, 17-turn sessions, one pair each, blind-graded) is reported with its method, per-cell data and limits in `bench/results/long-session-pilot-2026-10-12`; it is a direction, not a guaranteed saving.
- Lead the README with a results chart (`assets/readme/results.svg`, with a dark variant) and a one-paragraph summary of the pilot, so the measured outcome is the first thing a reader sees.
- Replace the brand mark with a router mark (one line in, three lanes out, the chosen lane in the accent color) in the README, the dashboard rail and the favicon. The README hero stacks mark, name and tagline centered, ships light and dark variants, animates briefly and holds a static frame under reduced-motion preferences.
- Show a "Jev credit exhausted" badge in the dashboard header when Jev answered 402 and no request has succeeded since; it clears on the next successful answer. Jev 402 responses are reported as `http_402` and labelled as exhausted credit in run steps instead of a generic failure.
- Align the dashboard header: breadcrumb, host label, version badge and connection status sit on one baseline with consistent spacing and pill shapes. The version badge no longer touches the host label.
- Keep the dashboard server responsive with a long history (#210). Snapshots are rebuilt on a separate activity thread, one at a time and shared by every viewer and snapshot request, from trace files read concurrently, and each frame is serialized once for all viewers. Health checks, heartbeats, shutdown and directory changes no longer wait behind a rebuild. On one machine with about 63k local records, `/api/health` answered within 19 ms during the first build (previously 5–6 s), and the first Claude frame arrived in 1.9 s (previously 5.3 s). A rebuild after a new record still takes about a second, now off the server thread. A newly attached directory watcher is followed by one full re-check, since the OS can miss changes made while it starts.

## v0.8.15 — 2026-10-08 — Doctor and native model compatibility

- Group Claude and Codex diagnostics by runtime, package, host, configuration, model/effort compatibility, credentials, storage and activity. Print concrete next actions, a concise summary, JSON or verbose details; repeated calls use independent reports.
- Read native Claude SDK initialization metadata and Codex App Server model/list without submitting user messages, threads or inference turns. Check current routing targets, configured owned profiles, CLI alias resolutions and every offered effort; missing or incomplete inventories remain unverified. CLI capability compatibility does not prove account access or paid execution.
- Share Claude minimum-host introduction facts for Opus 5.5, Fable 5.1, Sonnet 5.5 and Haiku 5.5 with the Router and PR model synchronization. Never approve a retired alias merely because its family matches.
- Inspect packaged hook/MCP definitions, readable files, storage paths and bounded local dashboard/connection health without restarting workers or changing native trust. Preserve unknown runtime/application state and keep credentials out of reports.
- Keep Lean diagnostics independent of inactive Gate floors and tier models on both hosts, while retaining active Router capability checks. Malformed or conflicting native catalog rows remain unverified rather than becoming false compatibility or incompatibility.
- Absorb native Claude cancellation notices delivered before transcript flush using the exact queued envelope, prior turn identity and structured background launch receipt. Copied XML and subsequent human work still enter normal admission. Verify completion and cancellation with the latest native Claude CLI on every PR.
- Keep the running dashboard version visible at the top with official latest-release status and installed Claude version mismatches. Bound and cache public GitHub checks; offline, invalid and rate-limited results remain unknown. Doctor checks updates only with --check-update.

## v0.8.14 — 2026-10-08 — Cache accounting and worker recovery

- Match native Codex model responses to their exact session and request even when the host provides no prompt ID. Completed requests stop appearing as active, and submitted model rows can display their observed response model. Known and unknown prompts remain separate; unrelated and earlier responses do not settle a request.
- Track bounded per-model cache observations and provider-specific input, cache and output accounting. Preserve unknown TTL, thinking and request identity; separate API list estimates from subscription billing. Check official price revisions on every PR. Aggregate worker usage cannot establish per-request price bands and remains unpriced.
- Bound Claude's effort floor to the existing 55-minute fallback when native usage omits TTL, without reporting a known cache lifetime. Normalize model cache keys and restore root and child protection after an observed miss, including a miss after an earlier hit.
- Route owned Codex worker continuations after closed native tool pairs against their original contract and NEXT inference. The first request retains Gate B. Retries reuse an exact decision while rechecking current configuration, catalog, native settings and effort compatibility. Encrypted reasoning keeps its model and history while allowing same-model effort judgment; Lean executors remain excluded. Record the bounded step limit explicitly. Native effort updates retain their original history and do not inherit an earlier route's application record.
- Deliver an idle background result once, then close a generation if its delivery turn ends without another dispatch. New human requests return to Gate A; copied notification markup does not suppress them. Active reservations and native terminal requirements remain unchanged.
- Admit new human requests immediately after cancellation or Lean completion, including closed generations without a delivery marker. Record idle policy delivery separately from a stalled execution, using the last reservation's release time when known.
- Remove duplicated single-worker handoff text only when admitted-source provenance agrees. Record available Claude delegation price components, charge cold source reintroduction as a write and exclude shared existing context from future delegation benefits. Model-switch scenarios identify unknown return and handoff costs; missing future output, reread, startup or horizon evidence preserves the existing policy rather than inventing a saving.
- Load checked-in price facts through TypeScript in native Claude Function Hooks and register session compaction once in the integrated plugin. Keep live dashboard timeline rendering bounded to its latest 100 events with existing paginated history.
- Extend the paired benchmark with frozen follow-up turns and cache waits. Compare session cost separately from task tokens, deduplicate exact Jev intent/result bindings and require request-bound confirmation for nonbaseline models. Unbound cells remain diagnostic; this release does not establish measured net savings or close the paid acceptance criteria in #202–#205.

## v0.8.13 — 2026-10-08 — Current models and PR freshness checks

- Add Haiku 5.5 with its documented 1M context, output limit and effort support. Resolve the API Haiku alias on Claude Code 2.1.293 and later, and check the host version and account allowlist before root, spawn and worker-step switches. Offer only effort levels valid under the retained thinking mode.
- Exclude previous generations from new automatic Claude targets and Codex targets/tier defaults. Preserve historical identity records and native pins. Recheck stored Codex routes and owned worker dispatches against the current catalog before execution.
- Check official Claude model/effort metadata and the OpenAI Codex catalog on every PR. Stale metadata fails CI and produces an update patch; missing sources, unknown schemas, roles or effort support fail explicitly. Validate the plugin and current Haiku request pairs with the latest native Claude CLI using isolated scripted APIs. No scheduled runs or automatic releases.
- Keep background worker activity open after an unconfirmed parent-call failure. Read unfinished child tool activity before applying the inactive-worker history cap, so fresh work does not disappear behind older trace timestamps.

## v0.8.12 — 2026-10-07 — Live worker execution rails

- Rebuild the execution circuit within the existing dashboard design: ten feature stations, independent execution and worker rails, observed request/response pulses, and explicit current stages. Active executions remain visible outside the selected time window. Pause, disconnection and reduced motion stop animation; historical selection and scroll survive live updates.
- Show Claude worker internals from exact trace-observed native identities. Display safe tool names, action labels, file targets, timing, errors and response model metadata. Paginate full tool and inference history, including responses with no tool calls. Keep large histories out of the live DOM and mark partial or unavailable evidence explicitly. Conversation text, command arguments, source, tool output and thinking are not copied into dashboard snapshots.
- Keep one automatic dashboard owner and reuse its browser connection. Concurrent startups, reloads, reconnects and same-port upgrades do not open duplicate tabs; the owner opens a replacement when its last viewer leaves. A slow health probe cannot replace a live owner.
- Reassess Claude workers before each subsequent model inference with Jev, using their original contract and recent tool outcome labels. The first inference retains Gate B or spawn allocation; tool execution itself does not invoke a model. Preserve native pins, unknown context compatibility, cancellation and timeout fallback. Lean remains eligibility-only. Record each selection separately from the actual submitted request and response model.
- Reconcile verified host-authored completion notifications when a Claude child transcript omits its final stop reason. Release the original reservation without treating a launch receipt or copied notification as completion. Record denied dispatches and worktree creation in the execution history.

## v0.8.11 — 2026-10-07 — Readable real-time traffic

- Show directional receipts for observed requests and responses in independent feature channels, including calls that complete quickly. Strengthen active signal contrast and retain motion phase through updates. Completed Gate paths no longer animate because of an unrelated active host tool.
- Separate live feature overview from selected execution. Identify disconnected snapshots, freeze clocks at pause/disconnect without jumping backward, and preserve failed settings-save notices through updates.
- Improve circuit typography, touch targets and mobile stage inspection with a return control. Correct the observed English translation gap and remove repeated elapsed-time screen-reader announcements. Verify responsive layouts, themes, languages, keyboard access, reduced motion and 60 Hz signal samples.

## v0.8.10 — 2026-10-07 — Live host progress and shared frontier routing

- Redesign the execution circuit as a decision tree and independent feature lanes. Move signals continuously along observed active paths, preserve their phase across live updates, and pulse newly recorded transitions. Show each host’s current work and elapsed time; consolidate Jev latency into one strip and remove repeated stage summaries, event ribbons, receipts and metric cards. Keep all widths free of horizontal scrolling; pause, disconnection and reduced-motion preferences stop animation.
- Record actual model-request starts and host failures, including Codex requests whose routing preserves the baseline. Match termination by request identity rather than a short elapsed-time threshold.
- Separate verified API request settings from observed response models. Join later Codex responses only to the exact session, prompt and request, and leave missing response facts unknown.
- Add a shared `frontierEnabled` switch, default off, for automatic Fable and Astra routing at supported efforts. Explicit OFF overrides legacy host opt-ins, and policy boundaries recheck it before submission. Feature-only config files retain the host's default Gate mode.
- Report unclear, invalid and low-confidence Router decisions accurately instead of calling them user model locks (#194). Refresh README and verify dashboard layouts in both languages, themes and mobile widths.

## v0.8.9 — 2026-10-06 — Aligned execution panels

- Execution list, timeline and selected-result panels share their desktop height and scroll independently. Tablet panels align within each row, while mobile sections retain bounded readable scrolling.
- Model facts follow the selected timeline stage and identify their event/time. Selection-only and submitted-request records explain why a response model is unavailable; another stage cannot supply a fabricated match.
- Inspecting timeline stages preserves keyboard focus and scroll position, including stages deep inside long executions.
- Dashboard upgrades release the listening port before acknowledging shutdown, avoiding a replacement server startup race while reusing the existing browser tab.

## v0.8.8 — 2026-10-06 — Task-aware compaction

- Compact in Claude Code and Codex now uses one bounded Jev current-task dependency batch before extractive packing. It prioritizes at most 16 optional old successful observations at the same configured budget; mandatory text, failed/unknown results and the paired native tail retain their existing rules.
- Selection defaults on with a 1,000ms deadline and explicit on/off controls. Invalid judgment, missing keys, secret input and optional key-read errors preserve local extraction; cancelled and superseded generations do not apply late selection.
- The dashboard distinguishes Compact's actual Jev calls, candidate coverage, selected dependencies and latency from local packing and native installation. No general quality, latency or billing savings are inferred from digest size.
- Native Codex code-mode terminal command results are recognized without executing or evaluating their scripts; ongoing, compound, forged and unknown results stay whole. Oversized selection batches offer fewer complete candidates and record coverage (#177).
- Diagnose API request model/effort discrepancies separately from response-model mismatches, Jev errors and native failures. Show event counts and times, and exclude historical errors outside the selected time range (#178). Keep forwarded native Compact requests separate from root Router model/effort observations and cache/context accounting; a native summarizer request is not evidence of a root route mismatch.

- Review the dashboard across desktop/mobile, both themes and languages, live updates and keyboard navigation. Show Compact selection evidence in the circuit inspector, describe missing request facts accurately, contain long summaries, and keep the four metrics in balanced rows. Simplify installation and operational guidance in README.
- Build the Lean package test in its own temporary source tree so it cannot delete the distribution used by concurrent host tests.

## v0.8.7 — 2026-10-06 — Routing evidence and responsive dashboard

- Observe completed Codex Responses even when the native upstream omits Content-Type. Decode compressed observation streams and handle all SSE line endings and split UTF-8 without altering native bytes; missing response models remain unknown (#173).

- Re-read exact native terminal evidence briefly when Claude fires SubagentStop before the final transcript row is flushed. Settle the original background reservation without accepting launch receipts or unverified hook text (#168).
- Allow a valid effort downgrade after the host explicitly reports zero cache read and zero cache creation. Positive and unknown cache usage retain the existing cache protection; no quality or savings claim is inferred from this policy repair (#172).
- Use the final reserved Gate B model for planner agreement, worker receipts, failures and background launch observations. Historical trace views prefer the recorded final allocation over legacy tier labels; actual response models remain separate and real mismatches remain visible (#164).
- Show Router scope, baseline and keep/change reasons beside the matching response. Distinguish cache-preserved effort from proposed effort, and host-forwarded effort from unreported response effort. Treat `prepared` as request preparation metadata, not a new Jev judgment or completed model response (#166).
- Match request preparation to the same child identity as well as session, turn and loop index. A sibling response cannot close a pending root or child preparation (#171).
- Show a Codex proposal that was not applied separately from the final model, with its recorded probability and change threshold. A session that already used Luna is not counted as an automatic downgrade (#169).
- Record native agent creation outcomes when Router keeps the original request. Preserve native pins, refusals and unknown effective requests without inferring a model or spawning twice (#167).
- Share dashboard watchers across viewers, update changed trace files incrementally, and reconcile missed notifications and directory replacements periodically. Remove quadratic Router closure lookup, retain complete historical totals, and keep malformed/oversized/symlink records excluded (#165). Synthetic performance checks do not establish paid-provider savings.
- Replace an authenticated older dashboard at its existing loopback address without opening another browser tab. Require successful shutdown before starting the replacement (#170).

## v0.8.6 — 2026-10-02 — Routing instruction clarity

- Clarify that no-delegation instructions keep work in the main session without pinning the main model or effort. Explicit model and effort pins remain independent. This corrects the v0.8.5 README; execution policies are unchanged.

## v0.8.5 — 2026-10-02 — Direct worker execution and routing parity

- Track bounded owned worker calls in direct conversations in the shared hook. Claude and Codex now reserve the execution before Gate B, apply the selected exact model/effort pair, keep background questions responsive and settle the original subtask once. The main request stays direct and is not marked complete by a subtask receipt.
- Derive Codex product roles from account-listed model descriptions. Known Luna/Terra downgrades use the same existing confidence and consequential-risk rules as Claude; workhorse/frontier upgrades retain the stricter floor, unknown roles remain unknown and Astra stays opt-in. Supported effort still comes from the actual account catalog.
- Distinguish explicit model/effort pins from read-only, file, API, permission and check constraints in the shared Jev question. Live Jev probes now select a fresh Haiku/Luna worker for a bounded read-only lookup while respecting explicit pins; uncertain upgrades still preserve the original pair.
- Return execution identities for uncertain Codex termination/settlement. Status can recover foreground and background results after a state commit fails without restarting execution; parent ownership and terminal-before-release protections remain enforced.
- Reuse unchanged trace records and share dashboard scans across viewers instead of repeatedly reading full history for each connection. Keep immediate file notifications, fallback rescans, symlink rejection and explicit malformed-record reporting. Fix recent-period measurements, visible feature search, source-unavailable wording, English copy and filter accessibility. Retain recent Jev observations through busy tool/policy loops and avoid claiming an old launch is still running. Remove repeated latency cards/charts and the duplicated execution strip.
- Add native CLI/scripted-provider regressions for direct Haiku/Luna execution and shared threshold/risk boundaries, plus state-write failure and result recovery. Re-run both native host suites, responsive workers, permission/cancellation paths and the browser dashboard. Scripted inference is separate from live Jev classification and does not prove paid-provider quality or savings. The current Claude root-Haiku host limitation remains explicit.

## v0.8.4 — 2026-10-02 — Discoverable workspace targets and fast-worker admission

- Treat the current repository, branch, PR and diff as targets discoverable through native workspace tools. Gate A and the shared Router question no longer require a supplied PR URL or file list for those targets. Missing earlier decisions still preserve native execution.
- Classify complete bounded tool outcomes with typed `bounded` / `other` / `unclear` choices instead of a compound truth statement requiring user-specified checks. Keep the existing 0.8 support, context/delegation/depth checks and one-worker execution. Mechanical PR description updates and complete lookups can use Claude Haiku or Codex Luna through the fast profile.
- Record the proposed Router patch separately from the final cache-preserving patch and explain retained root effort in both dashboard languages. Cache protection and the current Claude root-Haiku compatibility limitation are unchanged.
- Verify the reported Korean PR-description request with live Jev classification and actual Claude CLI/scripted-provider execution: fresh Haiku requests omit effort, write a local description fixture, run a check after the edit and reach contract acceptance. Verify native Codex fast-worker execution and root denial. Scripted-provider checks do not establish paid-provider performance or measured savings.

## v0.8.3 — 2026-10-02 — Native dispatch repair and cache-aware routing

- Route self-contained bounded searches and mechanical tool outcomes to one fast worker without a planner, using one extra fact in the existing Gate A batch. Preserve context, no-delegation, shape and depth constraints. Negative legacy cost estimates remain visible; this execution preference is not a measured saving. Native Claude coverage observes an automatically admitted Haiku worker running an actual repository search with no effort parameter.
- Recognized explicit English/Korean no-delegation phrases keep the request in the main session before Jev or forced benchmark admission; other wording retains semantic judgment and native user authority. Guard reminders preserve the worker role selected in coordinator guidance.

- Fix Claude Agent schema failures: command hooks send a valid family token, while native inference receives the exact Gate B model ID and conditional effort. Connect dispatch through the native plugin directory API, handle symlinked plugin entrypoints, and propagate Fable authorization from the actual plugin option, including when Router is off.
- Connect documented Claude product roles to existing direction thresholds: known downgrades use 0.6 with control/risk checks; upgrades, same-role version changes and unknown relationships retain the stricter floor. Prefer Haiku for bounded simple workers and account-listed Luna for Codex's fast role. Versions remain separate candidates.
- Resolve missing effort through effective host settings; preserve numeric controls and explicit pins. When the current effort is outside the chosen model's scale, use its conditional distribution's existing strict-confidence quantile. Haiku omission no longer blocks a subsequent Opus/Sonnet turn. Each new user turn reassesses; tool steps reuse only that turn's valid result. Retired root responses and delayed completion cannot overwrite newer cache observations or completed visible context.
- Supply observed previous-request cache counts and age to the existing Jev batch. Model choice considers the cost of rebuilding a long root prefix; cached input is not a current context-fit proof. No extra inference, paid token-count probe, cross-turn decision cache or global model setting is added. Actual cost savings have not been measured.
- A smaller-window root requires a current complete-request upper bound, output room and compatible host transformation. Claude 2.1.287's context summary is only an estimate, so Opus/Sonnet to Haiku root switching remains limited; fresh Haiku workers are verified separately. Synthetic compatibility tests are not live Haiku root support.
- Explain baseline/pins, actual loaded hook version, exclusions, direction/threshold and effort interpretation in existing records/doctor. Dashboard separates selected, dispatched/requested and response-reported effort; missing response effort is explained and explicit omission is retained.
- Add actual isolated Claude CLI/scripted-provider regressions for Agent validation, all four families, exact versions, effort omission, Opus-to-Sonnet root requests, successive root turns, and main responsiveness during delayed worker completion/cancellation. Retain native Codex, packaged Function Hooks and browser regression coverage. These checks do not establish paid-account coverage, Jev classification quality or token savings.

## v0.8.2 — 2026-10-02 — Full-catalog Router and responsive background workers

- Router v2 (#143–151): actual model IDs across the full eligible catalog, candidate-local effort questions in one bounded batch, max/none/omit semantics, independent pins and preservation of the original root execution.
- Automatic Astra/Fable targets now require the existing host-specific boolean opt-in (default OFF), enforced on ordinary children, Gate B, retries and Lean inheritance even with Router disabled. Manual restricted roots remain usable.
- Managed and ordinary Codex share bounded completed-answer/human context. Unsent settings/catalog changes cancel stale patches; submitted values and actual response observations are separate. Optional recording failure cannot change execution.
- Gate B allocates actual model/effort pairs in its existing call. Added native Function Hooks and Codex scripted-provider regression coverage, packaged shared policy sources, doctor diagnostics and updated user documentation.


- Owned planners, workers and Lean executors run in the background by default. Main conversation questions retain the original job and contracts while work continues; launch receipts do not count as completion.
- Claude accepts results only after matching native execution identity, profile and transcript termination. Successful native TaskStop ends ownership without accepting success. Main wait interruptions, malformed terminal evidence and connection uncertainty preserve reservations; retired results cannot advance a new job.
- Codex supports nonblocking `jev_agent` status/result collection and explicit cancellation. Native terminal events commit results against the original contract. Root interruption leaves background workers running, and planner/Lean terminal settlement uses its own result path.
- The complete old Jev-generated foreground setup migrates automatically. Customized host overrides and permissions stay authoritative; an already running Claude host needs a restart to load the new launch environment.
- Dashboard metadata connects background preparation, actual launch, continued conversation and termination to the original execution. README and native Codex guidance explain the interaction and its observed limits.
- Verification includes real installed Claude and Codex processes with delayed local fixture models and native check commands. These tests establish lifecycle behavior, not paid-account availability, long-term reliability, speed or savings.

## v0.8.1 — 2026-10-01 — Recorded execution circuit and automatic dashboard

- The execution circuit leads the first screen, separates Gate's direct/worker/planned paths from independent policies and Lean, and adapts without horizontal scrolling. Selecting a stage opens a local inspector; selecting an execution scopes the circuit and its recorded transitions.
- Cards and inspectors expose the latest recorded result, host, timing, Jev choice distribution and selected/observed model and effort. Errors, unobserved outcomes and user interruptions remain separate. Only new linked records in one execution animate; filtering or unrelated concurrent runs never invent traffic.
- Claude Router, Compact and Output record private metadata without `--debug`. Both hosts share live recording and automatic-dashboard switches, enabled by default. The installed MCP starts one shared dashboard and opens the browser once, reuses concurrent hosts and replaces older builds. Fixed the integrated Claude MCP's dashboard root path.
- Optional metadata recording cannot stall host execution when its filesystem or clock fails. Native model variants and dated aliases retain Router identity confirmation; failed Jev assessments are distinguished from the preserved host request.
- Codex delayed tool results reconnect to their original calls. Explicit exit codes and MCP errors are recorded, missing tool receipts remain unknown, and generic host events do not count as feature execution. Claude child response receipts no longer duplicate root responses.
- Browser E2E covers viewport/theme/language layouts, path geometry, keyboard focus, selection, live transitions, pause/resume, reduced motion and failed preference writes. Packaged native Claude tests verify Router's selected model at the actual provider request without `--debug`; fixture-backed tests are separate from paid-account and long-term product effects.

## v0.8.0 — 2026-10-01 — Automatic setup and open defaults

- Claude Code prepares required launch settings and recording paths automatically. Both hosts open a local API key screen and share the private credential; no shell export or project policy file is required.
- Main model routing, manual compaction, plan interpretation and parallel snapshot worktrees are enabled by default. Up to 16 workers and 64 planned tasks, a depth floor of 0 and an open root tool list retain native host permission handling.
- Worktree snapshots include staged, unstaged and untracked working files without changing the root HEAD or index. Codex derives tier models from its live account catalog. Claude Router retries a missing key after local setup without requiring another session.
- Fixed #137–#140: Codex Compact preserves matched failed/unknown results and full prior summaries; Gate A context retry shares one absolute hook deadline; uncertain Codex starts retain reservations until genuine terminal settlement; saturated Router history excludes unapplicable child effort questions while preserving model routing.
- Initial host restart and native hook trust remain host requirements. Fixture-backed native tests do not establish paid-account model access or long-term product effects.

## v0.7.1 — 2026-10-01 — Automatic native Codex connection and benchmark fixes

- Ordinary native Codex now connects automatically after plugin startup: no Jev launcher, workspace export or project setup file. Native login/hook trust stays authoritative; already open hosts need a fresh session to load the provider.
- Added caller-scoped Evidence, native permission inheritance for owned workers, real wire context for Lean, actual Responses Router application, helper crash recovery/concurrent ownership and removal restoration. README, dashboard support explanations and packaged skill now describe this workflow.
- Tight native runtime coverage includes the ordinary connection, Gate/Lean/Compact, crash recovery and concurrent sessions. Unsupported metadata and unknown observations preserve native execution; no simulated policy success or token savings.

- Gate A tells the user, via `systemMessage` and not model context, when it was skipped because the session depth could not be read (`depth_unknown`): the first prompt of a session and every headless `claude -p` single turn. Single-prompt automation never reaches the gate; the behaviour is unchanged, the silence is not (#114).
- Gate A re-asks once with the last three user-typed turns from the transcript when a prompt reads as `needs_context` on its own, so a long task that arrives as a short follow-up ("e2e 해봐") can still be delegated. Only user-typed text goes; tool results, host messages, commands and anything that looks like a secret do not. The second record carries `context_turns` (#115).
- `doctor` warns when `CLAUDE_CODE_DEBUG_LOGS_DIR` is set neither in the shell nor in a settings `env` block: Router, Compact and Output decisions are then not recorded and the dashboard's cards for them stay unavailable (#117).
- The dashboard shows its own build version next to the installed plugin version and flags a mismatch, since the process is fixed to the build it started from (#118).
- `node dist/bench/ab.js run|report`: the paired A/B bench harness moved into the package. Two-turn cells, rotated condition order, hard timeouts, permanent output directory, git-managed worktrees, per-cell start times, priming tool count, cache create/read split and the paired-sign verdict. `--model` is required and checked against each cell's transcript (#133); per-cell model, priming/task effort (#132) and Gate A's own turn estimate beside the measured tool calls (#135) are columns. Caveats for reading its numbers are in `docs/bench-ab.md` (#121–#135).

## v0.7.0 — 2026-09-30 — Native Codex policies and bounded preparation

- Native Codex plugin and terminal launcher connect the official App Server to the real terminal. Gate A/B, plans, dependency readiness, observed check acceptance, root guard and the separate Lean executor use the shared core and existing agent instructions.
- Codex routing supports the full live account catalog, including GPT-6/6.1 and Terra, and model-specific max/ultra efforts. Native workspace backend and residency routing are preserved. GPT-6 Responses Lite tool definitions are handled during local compaction.
- Router applies official turn settings using the account's actual model/effort catalog and records selection separately from the outbound native model request. Compact installs the shared extractive digest through Codex's local compaction lifecycle; media, encrypted or incomplete context falls back to native compaction.
- Bundled Evidence MCP, conservative Vitest Output folding, metadata-only lifecycle recording, doctor and all-feature live pipelines. A standalone plugin session explains how to connect automatic policies. The dashboard never equates host spans with Jev latency, spawned agents with accepted work, or digest bytes with measured savings.
- Native runtime tests use actual Codex processes with a disposable installed archive and local scripted provider: root denial, accepted/rejected worker checks, dependent plans, Lean input, cancellation, automatic/manual compaction, Output and Evidence. Native approvals are forwarded unchanged, permissions are inherited, and workers cannot start nested coordinators. Additional runtime checks cover denial-budget interruption, read-only execution and planned-worker worktree isolation.
- Build and install the separate `jev-gate-codex` archive; review/trust `/hooks`, then start `node <plugin>/dist/cli.mjs codex`. Tested with Codex CLI 0.158.0 and 0.159.2. No persistent host configuration edits or new daemon. Claude Code and Codex apply the same shared Gate/Lean rules.


### Policy and latency fixes (#107–111)

- Gate B uses six task facts: uncertainty preserves the called profile, specific difficulty upgrades fast/standard to deep, and deep/frontier are retained. Fast requires clear mechanical or specified work, fixed interfaces, stated checks and negative difficulty evidence.
- Atomic Gate A checks self-contained request context and validates the raw five-bin Score distribution. Normalized cost support is separate from the existing point estimate and cost formula. New single jobs require the complete original request; a packet that cannot fit returns work to the root without spending a worker attempt or Gate B call. Stored jobs retain legacy delivery semantics.
- New auto/atomic jobs at concurrency 1 use one worker without a planner, with three Gate A questions. Auto above cap 1 uses five questions and the existing parallel/size rule; fixed hierarchy remains available. Actual request keys, selected shape and observed application are distinct in diagnostics.
- Claude Router's default 800ms budget covers all preparation, including host reads and application checks. Missing child mappings proceed immediately in native mode, late mappings cannot revive them, and the cache policy neither forces past effort above today's baseline nor pays for a request that cannot change settings. Native streaming and permission handling remain unchanged.
- After terminal acceptance with no active agents, the root guard releases for remaining checks, integration and reporting. Result guidance reuses observed checks on the same state and distinguishes them from the worker report and full requirement coverage. Worker profiles explain planned check IDs versus actual command IDs on a single dispatch. Dashboard records separate Router preparation time from Jev response time and show root handoff reasons.


## v0.6.6 — 2026-09-29 — Live operations across the plugin

### Added

- The local dashboard now shows separate, chronological runs for Gate A, Gate B, planning, worker dispatch and acceptance, the root guard, Lean, Router, Compact, Output, and Evidence. It distinguishes a Jev request from Jev's answer, the code's decision, and the host's observed result. A missing result is marked unconfirmed; missing usage is unknown, not zero. The feature grid says whether each record source is configured or has actually emitted an event.
- The Evidence MCP server writes metadata-only start, local result, cache, remote intent, and remote result records to `JEV_GATE_TRACE_DIR`. Router, Compact, and Output emit in-flight start records to the host debug log before their respective work. Planner and worker dispatches carry their requested tier/model; accepted plans carry a bounded dependency graph and required-check counts. The dashboard never reads source text, prompts, job files, or keys.
- The SSE stream now updates when any feature's record changes, including Compact, Output, and Evidence events that leave the legacy single-turn view unchanged.

### Fixed

- A single worker whose reported passing checks used only a display suffix gets one same-tier evidence-format retry. The refusal names the closest executed command, and worker prompts require the exact check command. Strict acceptance still requires an observed passing exact run. When the single-worker attempt cap is reached, the root guard is released so the root session can finish the remaining work.
- All seven planner, worker, and lean executor profiles inherit the host's tools and connected MCPs. The root guard permits `ToolSearch` when MCP use is enabled; `guardAllowMcp` no longer vetoes delegation to a worker. Connector work is no longer reserved for the root. A Claude Code 2.1.284 host probe observed `jev-gate:worker-fast` call `ToolSearch` and a test MCP directly.

### Upgrading

- Set `JEV_GATE_TRACE_DIR` for Gate and Evidence records and `CLAUDE_CODE_DEBUG_LOGS_DIR` for Router, Compact, and Output records in the host's `env`, then restart the host and open `node dist/cli.js dashboard`. Previously unrecorded events cannot be reconstructed. Restart Claude Code after updating so the seven agent definitions reload with inherited host tools.

## v0.6.5 — Watch a call while it is in flight

### Added

- **A loopback page shows the open call.** `node dist/cli.js dashboard` serves `http://127.0.0.1:4731/` and watches the trace directory and `jev-router` lines in `CLAUDE_CODE_DEBUG_LOGS_DIR` (the shell env, then the same settings env the host would give a hook). An intent file with no result yet stays on screen as in flight, and the result file replaces that stage. The page copy is Korean. It does not call Jev, and it does not read prompt text, the API key, or job files. Evidence calls are not in those records. Without a trace directory the page waits on that note.

### Upgrading

- No config change. From a built checkout, run `node dist/cli.js dashboard`. An installed bundle has the same command at `node <plugin-dir>/dist/cli.js dashboard`.

## v0.6.4 — Checks follow the command, evidence stays bounded

### Fixed

- **A reported check passes only when that same whole command ran and the host marked the run successful.** Spaces
  between words can differ. Quotes, escapes, extra arguments, a different program, an environment assignment, `cd`, a
  pipe, `||`, and `;` do not make it the same command. A pure `&&` list can count when the whole list succeeded. If
  that list failed or its result is unknown, the check stays unconfirmed, and an older pass is not reused.
- **A required pass that started before the last observed Edit, Write, MultiEdit, or NotebookEdit no longer completes
  the task.** The receipt stays incomplete: `check <id>: 마지막 관측 변경 이후의 검사 결과 필요`. Run that check again
  after the edit. An optional check does not block. A Write or Edit whose result was not observed also leaves the pass
  unconfirmed. An edit made inside Bash, by another editor, or by another process is outside this comparison.

### Changed

- **Gate A's tool-call map is `[4, 6, 6, 26.5, 51.5]`.** Each entry is an estimated root-turn count for that bin, not
  the tool calls one request will make, and a fractional score is still read between neighbours. With the default
  coordinator (11 turns) and worker (40,000 tokens) constants, the derived depth floor is 50,865 tokens, up from
  48,980, because the largest bin is smaller. `costModelFloor()` still computes it; an explicit `delegationDepthFloor`
  still wins, and `saving_tokens <= 0` still stays direct. The bins are an owner-supplied recalibration. The samples
  that motivated them are owner-reported model-based estimates, not a measured bill. Vetoes and admitted shape are
  unchanged.
- **A locate search with more than 128 unique lexical terms is an input error before any source read or Jev call.**
  The cap lives in `LIMITS.lexicalTerms`. Without `queryTerms`, terms still come from the goal. With `queryTerms`, only
  those hints are lexical; the goal and constraints are not cut and are still sent for semantic judgement. Derived
  terms over the cap are the same error, not a silent first 128. Candidate generation uses the request's existing
  deadline, cancel signal, and an event-loop yield. The 1,024-candidate cap is applied while collecting, in file and
  line order, and only that bounded set is score-sorted. Stopping at the cap, or before the rest of the files were
  checked, is `partial` (`source_limit` or `deadline`) and is the prefix actually processed. A search-budget stop does
  not start Jev on that page; files already chosen may still be re-read while the total deadline and the verify
  reserve remain. Once the total deadline has expired, no new re-read, HTTP, or retry starts. Caller cancellation
  starts no new read, HTTP, or cache write and stays `cancelled`. The snapshot id is `jev-evidence-candidates-2` and
  does not include a deadline timestamp.
- **Doctor names where the evidence config came from** (`explicit` when `JEV_EVIDENCE_CONFIG` is set, `session`
  otherwise) and says a changed file applies only after this server process restarts. An invalid explicit file stays
  `unavailable_config` and does not fall back to the session worktree. `remote: false` stops only Evidence's TypeSafe
  sends. Local reads continue. That is not Claude offline, and a Native Read deny is not inherited. Exclusions are a
  filter, not a retention or approval control. Key presence is not key validity.
- **Checked on Claude Code 2.1.284: an unset `gateMode` is not exported to hooks**, so it does not override a config
  file `off`. An explicit `gateMode` still does. The resolver is unchanged. Managed settings were not part of that
  check.
- **The root README is the installer page:** one marketplace install, the five parts and their defaults, what a
  session can send, and how to update or turn one part off. Current Gate and lean settings, including the live turn
  map and the derived floor, are in `docs/advanced-usage.md`. The V3/V4/V5 experiment tables stay at v0.6.3
  (`931e8367e8b8f27536e14da1ed41baed1f83e22e`) and are not rewritten. The integrated and lean archives pack that page,
  the feature READMEs, `CHANGELOG.md`, and the logo. They no longer pack `hero.svg`, `pilot.svg`, or `v4-flow.svg`.

### Upgrading

- `claude plugin marketplace update jev-gate && claude plugin update jev-gate@jev-gate`, or wait for the marketplace's
  auto-update, then restart Claude Code (or `/reload-plugins`). Options carry over. An evidence config edited on disk
  is read by the next server process, not the one already running.
- Unless `delegationDepthFloor` is set, the derived floor is now 50,865. A worker acceptance that reused another
  command's success, or a check from before the last observed edit, stays incomplete until that check runs again.

## v0.6.3 — Every part is on after install

### Changed

- **Every part is on by default.** Compact (`compactEnabled` true, `compactMode` `active`), Output (`outputEnabled`
  true) and Router (`routerEnabled` true) now default to on; each keeps its switch in `/plugin`. Setup is the key and
  `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` under `env`.
- **The gate has a switch: `gateMode`** (`auto` by default; `native`, `off`). Under the plugin with no
  `~/.config/jev-gate/config.json`, the gate runs `auto`, so no config file is needed. `JEV_GATE_MODE` wins over
  `gateMode` once set, and both win over the file; a file still decides otherwise. The lean artifact (`--lean`) stays
  opt-in, and outside the plugin hooks (`doctor`, the bench, a bare `node dist/hook.js`) the default stays `off`.

### Upgrading

- An option you already set keeps its value. To keep a part off, set its switch to false (or `gateMode` to `off`).
- The router now asks Jev on the turns it routes and waits up to `routerTimeoutMs` (800 ms) for the answer; set
  `routerEnabled` false to keep every turn native.

## v0.6.2 — The evidence tool needs no setup

### Changed

- **`jev_evidence` works as soon as the plugin is installed.** Without `JEV_EVIDENCE_CONFIG`, the server searches the
  Git worktree holding the session's directory (`CLAUDE_PROJECT_DIR`, which Claude Code 2.1.284 sets for a plugin's
  MCP server; `PWD` otherwise), the whole worktree, with remote on: when `TYPESAFE_API_KEY` is present a semantic page
  is sent to Jev. Installing the plugin with a key is that opt-in; the built-in exclusions (credentials, `.env*`,
  dependency and build directories, symlinks, submodules, binaries) are unchanged. A session outside a Git worktree
  gets `unsupported_inventory`. `JEV_EVIDENCE_CONFIG` still decides when set, and an invalid one never falls back.
  Observed: a `--plugin-dir` session in this repository with no config logged `config ok, remote on, key present`
  and a semantic call answered with `backend: jev`.

### Upgrading

- To keep a project's source on the machine, point `JEV_EVIDENCE_CONFIG` at a config with `"remote": false`
  (`plugins/evidence/README.md#configure`).

## v0.6.1 — A check run with absolute paths counts

### Fixed

- **A worker's passing check is no longer refused because its paths were made absolute.** The gate accepts a planned
  task only when the worker's own transcript shows a passing run of each required check's command. Claude Code tells
  workers to prefer absolute paths, and in an end-to-end run on 2.1.283 a `worker-fast` (Haiku) ran the planned
  `! grep -q '…' tests/zz/spam.test.ts && grep -q '…' tests/zz/spam.test.ts` as the same command with
  `<cwd>/tests/zz/spam.test.ts`: the run passed, the gate found no run of the check and marked the task incomplete.
  The reader now reads an unquoted path under the run's own working directory (the transcript's `cwd` for that call)
  as the relative path, so both name the same file. A quoted one stays as written, since it may be a pattern
  (`! grep -q '<cwd>/a' f` passing says nothing of `'a'`); an unquoted pattern that looks like such a path is the known
  gap. Replayed on that transcript, both checks are observed and nothing refuses.

### Upgrading

- `claude plugin marketplace update jev-gate && claude plugin update jev-gate@jev-gate`, or wait for the
  marketplace's auto-update, then restart Claude Code (or `/reload-plugins`). Options carry over.

## v0.6.0 — One plugin: install once, update once

### Changed

- **The marketplace lists one plugin, `jev-gate`, and it carries every part.** Until v0.5.1 the gate, the compactor,
  the Router, the Vitest folder and the evidence tool were five plugins, installed, configured and updated one by one.
  `jev-gate-<version>.zip` now holds the gate's command hooks, the three Function Hooks Mods (from their source in
  `mods/`, loaded through one module, `hooks/register.ts`) and the evidence server and skill (`plugins/evidence/`).
  Each part is still off until enabled, and a part without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` is still not loaded
  while the gate and the evidence tool run.
- **Options take the plugin's names.** A name two Mods shared, or one that would read as the gate's, carries the Mod's
  prefix: `compactEnabled`, `compactMode`, `compactBudgetChars`, `outputEnabled`, `routerEnabled`, `routerTimeoutMs`,
  `routerLogDecisions`, `routerMinUpgradeConfidence`, `routerMinDowngradeConfidence` and `router<Tier>Model`; the rest
  (`compactSubagents`, `compactManual`, `route*`, `typesafeApiKey`) keep theirs. A test holds `plugin.json` to each
  Mod's own options, types and defaults. An unusable option still turns only its Mod off, with the same debug line.
- **The evidence tool is `mcp__plugin_jev-gate_evidence__jev_evidence`**, and its skill `/jev-gate:evidence`.
- The release uploads, downloads back and checks every archive the marketplace pins, now one.

### Upgrading from v0.5.x

The four separate plugins are gone from the marketplace and will not update again. Uninstall them
(`claude plugin uninstall jev-gate-compact@jev-gate`, and likewise `jev-gate-router`, `jev-gate-output`,
`jev-gate-evidence`) before updating `jev-gate`, or their hooks run twice, and set their options again under the names
above. Each directory still loads alone with `--plugin-dir` under its old names, for development and the bench.

### Host facts behind the shape (Claude Code 2.1.283)

- A plugin loads one hooks module; a second `modules` entry fails the whole `hooks.json`, command hooks included.
- A module that registers one event twice fails to load, so the Mods' diagnostics for an unusable option (each on
  `session.start`) are written from one hook; their own hooks share no event.
- The validator reads every `on("<event>", hook)` call and every use of `$` statically, through imports.

### Observed (Claude Code 2.1.283, `claude -p --plugin-dir .`, no user settings, 2026-09-28)

- One session ran the gate's command hooks (`SessionStart`, `UserPromptSubmit`, `Stop`, in mode `off`), loaded the
  combined module with the Router's and Output's events, connected the evidence server (`jev-evidence` 0.6.0) and loaded
  the skill as `jev-gate:evidence`. `compactMode: "fast"` wrote `jev-compact {…"field":"compactMode"}` and left the
  others on; `compactMode: "active"` registered `session.compact`. ToolSearch returned
  `mcp__plugin_jev-gate_evidence__jev_evidence`. Loading from the marketplace archive is observed only after release.

## v0.5.1 — The evidence tool installs from the marketplace, and a hand-set effort stays

### Changed

- **`jev-gate-evidence` is a marketplace entry (#77, v1.2).** Like `jev-gate`, it is the tagged release's archive pinned
  by SHA-256 (`jev-gate-evidence-0.5.1.zip`), so `/plugin install jev-gate-evidence@jev-gate` installs it; downloading
  the asset and loading it with `--plugin-dir` still works. `scripts/release.mjs` packs, pins and checks every archive
  entry with its own pack profile, freezes each one once its version is released (an archive entry added after a
  release has no pin there and is refused the same way), and takes `--asset` once per archive, matched by file name.
  The release job uploads both archives, downloads both back and checks them against their pins.
- **Router: a turn that arrives at another effort keeps it (#81, v1.2).** The host does not say who set a root turn's
  effort, and a change made in the session (`/effort`, the model picker) shows only as a turn arriving at another
  effort than the turn before. That turn now keeps its effort and asks Jev nothing about it
  (`"effort_kept":"incoming_changed"`); the next turn at the same effort is routed again. `CLAUDE_CODE_EFFORT_LEVEL`
  still pins it for good. Read from the declarations; not observed on an installed host.

### Dependencies

- `@modelcontextprotocol/sdk` 1.30.1 and `esbuild` 0.28.2 (devDependencies, fixed by `package-lock.json`), added in
  v0.5.0 for #77. The SDK is the official MCP implementation, used so the server writes no JSON-RPC of its own; esbuild
  bundles it into `plugins/evidence/dist/server.mjs`, so the installed plugin needs Node 22 and no `node_modules`. The
  bundle is byte-identical between macOS and the Linux release job (checked on v0.5.0's asset).

## v0.5.0 — One evidence tool, a Vitest log folder, and compact and router fixes

### Added

- **`jev-gate-evidence` (#75–#77).** One read-only MCP tool, `jev_evidence`, in `plugins/evidence`, shipped as its own
  archive (`jev-gate-evidence-0.5.0.zip` on the release, or `node scripts/pack.mjs <out> --profile evidence`) with the
  MCP SDK bundled into `dist/server.mjs`. It reads
  the one project `JEV_EVIDENCE_CONFIG` names, returns exact 40-line windows with their path, lines and file SHA-256,
  pages with a snapshot check, and reads a returned reference back exactly. With `remote: true` and a key, a semantic
  page goes to Jev (at most two requests of eight candidates, no retry, 1.5 s): relevant windows first, and a clearly
  unrelated `locate` window keeps its reference but not its text. Exact-symbol lookups, read-backs, `remote: false`
  and a missing key send nothing. A manual skill, `/jev-gate-evidence:evidence`, runs only when typed.
  Checked on Claude Code 2.1.283 with `--plugin-dir plugins/evidence`: the server connected, the tool was listed
  (deferred, found by ToolSearch) as `mcp__plugin_jev-gate-evidence_evidence__jev_evidence`, the skill as
  `jev-gate-evidence:evidence`, and an `exactSymbols` call returned its windows. With `remote: true` and a real key,
  a 16-candidate page took two Jev requests and 440 ms and folded four windows. The skill itself was not run on a host.
- **`jev-gate-output` (#80)** is in the marketplace: it folds runs of identical lines in a passing Vitest log the host
  persisted, off by default.

### Fixed

- **Compact (#79).** User-role text is kept beside tool results and quoted whole; the previous summary, user
  messages and failed or interrupted calls are mandatory and unclipped, and when they do not fit the engine compacts
  (`mandatory_overflow`). Failures get their own section.
- **Router (#81).** No override after a failed step (`step_failed`) or into a subagent's later run (`next_turn`); a
  spawn onto a model that takes no effort sends no Jev request.

## v0.4.0 — Gate A prices the request, both gates act, and a reported pass is checked

This release answers the owner's review of real use on 2026-09-28, point by point.

### Changed

- **Gate A prices each request instead of vetoing on its kind.** The `answer_only` veto is gone: it said nothing about
  cost, and it vetoed a 26-call analysis that would have cost 7.9M tokens direct and 3.24M delegated. The `size ≥ 1`
  floor is gone with it, since it let almost everything through. Jev now reads off roughly how many tool calls the
  request needs (`tool_calls`, a 0–4 score). Code maps that score to root turns (`TOOL_CALL_TURNS = [0, 10, 10, 10, 60]`)
  and delegates only when `(turns − 11) × depth − turns × 40,000 > 0`. Put simply: delegate when the turns saved,
  each of which would re-read the whole session, outweigh what the worker reads doing them. A turn that does not pay
  stays direct as `admission_not_worth`, and the trace records the price (`estimate`). Both constants are config
  keys (`delegationCoordinatorTurns`, `delegationWorkerTokensPerCall`).
- **The floor is derived, not a policy number.** With the atomic gate (the default) and `delegationDepthFloor: null`,
  the floor is the shallowest depth at which the largest answer could pay: 48,980 tokens (`source: cost_model`). The
  window-fraction floor (180K on a 300K window) applies only to the composite gate now. The measured points behind it
  are unchanged: +182% at 55K and −57% at 406K.
- **`admittedShape: auto` is the default.** An admitted turn runs as one worker carrying the request verbatim, with no
  planner, unless Gate A read the request as separate outcomes or a whole project; only then does the planner
  hierarchy run. The owner chose this on 2026-09-28, following `DECISION-admitted-shape-2026-09-19.md` (single passed
  6/6, hierarchy 4/6). The single-shape coordinator is told to dispatch before reading anything.
- **Gate B's answer is applied.** `routeQuestionShape` defaults to `atomic`. The composite answer never cleared its
  0.8 floor in real use (0.78, 0.35), so every dispatch kept the tier the coordinator called. The atomic shape
  composes fast, standard or deep in code, with no floor. It never picks frontier.
- **The Router leaves jev-gate dispatches alone.** A `jev-gate:` subagent, or a prompt carrying Gate B's route note,
  is skipped as `gate_routed`, so Gate B's model and effort are the ones that run.
- **MCP work can be delegated.** The root guard now allows `mcp__*` tools (`guardAllowMcp`, default on), and the
  coordinator is told to run any connector step itself and hand the worker the result. Gate A's `external_tools`
  veto applies only when `guardAllowMcp` is off.

### Added

- **Reported passes are checked against the worker's own transcript** (`verifyWorkerChecks`, default on). A worker's
  `accept` used to be accepted on its word. The hook now reads the worker's transcript (last 8 MiB) and compares each
  required check reported as passing with the last call of that check's command. A call counts only if it contains
  the command's own shell segments in order and nothing around them (`|| true`, `; …`, a leading `||`) can decide the
  exit status in their place. The task is `incomplete`, with the check named in the reason, when that last run failed
  (the host marked it `is_error`) or when the gate cannot see a passing run: none in the transcript, none in the last
  8 MiB of a longer one, no transcript at all, or a required check with no command. A single-shape worker that changed
  files and reports no passing check is `incomplete` too. A run before a later edit is recorded in `verification` and
  refuses nothing. The check is still
  weak: a command piped into `tail` exits with `tail`'s status. On the single shape, checks are named by position in
  traces, never by the command. `explain` prints the verification and Gate A's price.
- **Malformed Jev answers change nothing.** Gate A needs all six answers, each in the type its question asked for, or
  the turn stays direct (`admission_invalid`); Gate B reads a fact only as a `noul` answer. All 100 real Gate A answers
  in the calibration run met this. A transcript whose depth cannot be read keeps the turn direct even with
  `delegationDepthFloor: 0`.
- `bench/results/v5-gate-a-cost-2026-09-28/`: the pre-registered calibration and validation of the cost model on 100
  real prompts (numbers only).

### Measured, and the limits

- On 50 held-out prompts the gate admitted 8, with a precision of 0.625. The net saving under the model was +30.4M
  tokens against 885.1M native, which meets the pre-registered rule. The shipped default, which does not veto on
  `external_tools`, admitted 9 with a precision of 0.667 and a net saving of +66.4M; that comparison was not
  pre-registered.
- **Jev's read-off barely predicts the turns a request takes:** Spearman correlation 0.05–0.08. As a result the gate
  recovers 5–11% of the saving the model says is available. Admitting everything at depth would save 513.6M under the
  model, but that figure prices only tokens, not the quality of a worker that does not see the conversation. It is
  not taken here: it needs a quality guard and a paid measurement.
- The oracle is the cost model itself (`C` and `d` are declared, not fitted), so this checks which prompts the gate
  picks, not whether delegation pays. No paid end-to-end run backs 0.4.0.

## v0.3.1 — the release archive ships lean's executor

- The `jev-gate` archive now includes `agents/executor.md`. v0.3.0 shipped only the six routing roles, so
  `node dist/cli.js doctor` failed on the installed plugin (`agents/executor.md missing`), and `mode: lean` would have
  dispatched an agent that was not installed. The default hook set runs every mode, so the default archive carries
  every agent doctor checks. `tests/pack.test.ts` now runs doctor on the packed archive and requires no failure.
- `jev-gate-compact` and `jev-gate-router` are unchanged apart from the version, which the three plugins share.

## v0.3.0 — a plugin marketplace, the compactor and the Router

Install from the repository's own marketplace instead of a local checkout:

```text
/plugin marketplace add MongLong0214/jev-gate
/plugin install jev-gate-compact@jev-gate
```

Every plugin here is off until you enable it. `jev-gate-compact` and `jev-gate-router` are Function Hooks plugins and
also need `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` in the environment Claude Code starts in.

### Added

- **Marketplace** (`.claude-plugin/marketplace.json`): three plugins. The two Function Hooks plugins ship from their
  source directories; `jev-gate` ships as this release's archive, pinned by SHA-256. `npm run release:check` rebuilds
  the archive and fails unless it matches the pin (`scripts/release.mjs`), and `scripts/pack.mjs` now writes the same
  bytes for the same tree.
- **`jev-gate-compact`** (#59, #60): answers the host's auto compaction with an extractive digest of the earlier
  conversation and the recent tail. No summarizer request is sent, so a compaction takes milliseconds (2–7 ms
  observed) instead of the engine's minute or more (a 95-second median over the owner's week of sessions). It calls no
  Jev: Jev was tried for ranking what to keep and for deciding when to fall back, and neither beat recency. Keep
  `compactManual` off (host defect, see its README).
- **`jev-gate-router`** (#47, #49, #63): chooses the effort of the main thread and of subagents, and the model of a
  subagent (an inheriting built-in, or one whose Agent call names a model), from one TypeSafe Jev assessment each; any
  doubt, timeout or unverified host leaves the request native. The main thread's model is not routed.
- **Lean mode** (#37): one request, one selected packet, one fresh executor. Implemented, not measured.

### Changed

- The orchestration gate derives its depth floor from the host's compaction window (#52) and stays native where Agent
  calls can only run in the background (#57); one model table with an opus frontier default (#53).
- Jev probability sums off by Jev's two-decimal rounding are accepted (#62).

### What is and is not established

- Compaction speed is measured on the installed host. The token effect comes from compacting earlier with no
  summarizer cost: replayed over the owner's sessions, a 200K compaction window with the compactor used 18.6–26.6%
  fewer tokens than the host's 300K window, and the host alone at 200K 12.5% fewer. That is a simulation, not a
  measured A/B.
- No saving from the Router or the orchestration gate is established: the Router comparison (#61) stopped at 16 of 45
  cells and was not adjudicated.

## v0.2.0 — Jev-directed orchestration (V5)

See the [release](https://github.com/MongLong0214/jev-gate/releases/tag/v0.2.0).

## v0.1.0 — Claude Code hook MVP

See the [release](https://github.com/MongLong0214/jev-gate/releases/tag/v0.1.0).
