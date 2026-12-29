# Advanced usage

Install, the five parts, and what a normal session sends are in the [README](../README.md). This page is Gate configuration, background execution and worktree conditions, and a checkout. It is not a benchmark report. Older measurements are linked at the bottom and are not restated as current results.

Option names and defaults for Compact and the Router stay in their own pages: [Compact](../mods/compact/README.md), [Router](../mods/router/README.md). The manifest is [plugin.json](../.claude-plugin/plugin.json).

## Gate modes

`gateMode` does not turn Compact or the Router off.

| Mode | What runs | Gate request |
|---|---|---|
| `off` | No admission, no guidance, no Gate state or trace write. The host still starts the hook process. Agent definitions stay installed. | None |
| `native` | The same roles and acceptance if you start them. The session decides whether to dispatch and which worker profile to name. | None |
| `auto` | Gate A on an eligible root prompt. An admitted turn runs one worker, below. Gate B on an eligible worker dispatch. | At most one per eligible gate event. No retry |

`auto` is the manifest default and the call-path default of a legacy plugin hook with no config file. `off` is the call-path default for doctor and a bare `node`. A config file, `JEV_GATE_MODE` or `gateMode` with any other value is invalid config: the Gate does nothing for that call, `doctor` reports the value, and Router and Compact are unaffected.

An admitted turn dispatches the request once to a worker; Gate A calls it orchestrated. The root is told to coordinate until terminal acceptance with no active work, and its own tool calls are not judged. Then the root can do remaining checks, integration and reporting under its native permissions. Reuse the observed checks for the same state; new edits, merges and explicitly requested independent reviews still need their own checks. Command success does not prove all requirements were met. A direct admission does not start a job.

The planner and the root tool guard were removed in #289. A config file that still names `plannerDefaultTier`, `maxParallelWorkers`, `guardAllowTools`, `guardAllowMcp`, `maxTasksPerPlan`, `admittedShape` or `planInterpretation` loads; those keys are ignored and doctor lists them. Worker profiles inherit the connected tools the host provides. `workerIsolation` remains supported: `none` (the default when absent) or `worktree`, with no dependency on those withdrawn keys.

Acceptance is not a Jev call. A worker accept is an observed passing run of each declared check after the last observed Edit, Write, MultiEdit, or NotebookEdit in that worker's transcript. It does not certify an edit made inside Bash, by another editor, or by another process, and it does not certify that the check was the right one or that the current files are fully certified. The comparison is on by default (`verifyWorkerChecks`). Disabling observation does not accept unverified passing claims. Every reported check must appear exactly once and pass; `fail`, `not_run`, duplicate check IDs, and changed files with no reported checks refuse acceptance. A read-only result with no declared checks may still be accepted; there is no planner checklist to establish requirement coverage.

Uncertainty keeps the call that was already going to happen: a tie, low confidence, abstain, a missing key, a timeout, or an invalid response. A tier above standard needs a concrete upgrade basis on the task. Model names in config are aliases or exact IDs the patch proposes for a worker. They do not change the root session's model, and they do not grant account access. `routeMainModel` is a Router option and defaults to true. The fast tier asks for low effort; haiku was observed, on 2026-09-18, not to apply a requested effort. That is a host fact about that model, not a new measurement.

New automatic atomic jobs carry the user request verbatim. If the request or complete single-worker packet cannot fit the existing UTF-8 bounds, the request stays in the main session. A final packet failure consumes no worker reservation, attempt or Gate B call. Previously stored jobs without the policy revision keep their existing whole-or-omitted behaviour.

## When auto still sends nothing

A missing key, a missing Function Hooks flag, and an unsupported fork profile are different. The flag does not affect Gate.

- No `prompt_id`, a slash command, a child caller, or blank input: no admission request.
- The session cannot run a fresh owned worker, or `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is on (`1`, `true`, `yes` or `on`, as Claude Code reads it): `auto` stays native (`host_unsupported`) and do not send. A concrete `CLAUDE_CODE_SUBAGENT_MODEL` alone is the default model of a child that names none; owned roles and routed spawns override it, so it blocks nothing. [Background execution](#background-execution-and-worktrees).
- Depth below the floor: the turn stays direct and Gate A is not asked. [Floor](#depth-floor).
- The composed answer says the turn is not worth delegating, forbids delegation, or is otherwise not admitted: direct, no worker.
- Invalid config, other than an explicit `off`: the hook reports the error and preserves the call. It is not treated as "no file".

## Mode precedence

Checked on Claude Code 2.1.284 only (native install). Not checked on any other version or install.

An unset `gateMode` is not exported. It does not override a config file. A valid explicit `JEV_GATE_MODE` wins, then an explicit `gateMode`, then a valid config file, then the call-path default (`auto` only for a legacy plugin hook with no file; `off` for doctor and a bare `node`).

`JEV_GATE_MODE=off` returns before the file is read. Doctor and a bare `node` still keep a valid file's mode when nothing overrides it. A bad or unreadable explicit config, with no `off` override, is an error (`missing file`, invalid JSON, or `EACCES`), not `auto`.

`pluginConfigs` are read from user settings, an explicit `--settings` file, and managed settings. The same key in project settings or in project `.claude/settings.local.json` is ignored. On 2.1.284 the explicit value was seen from user settings and from `--settings`. Managed settings are the same contract and were not part of that check. `env` in a project settings file is a different contract.

The Gate file, if you use one, is `$HOME/.config/jev-gate/config.json`, or the path in `JEV_GATE_CONFIG`. The plugin does not load a project's `.env`. An interactive shell file such as `~/.zshrc` is not enough for the key: the process that starts Claude Code has to see it. Doctor passing in a terminal is not evidence that the `claude` process has the key.

A V3 or V4 file is rejected with a sample. The plugin does not rewrite it. A key that is not in the object below is rejected. A key you omit takes the default shown. `mode` omitted from a file is `off`, the code default. That is not the plugin's call-path default: a legacy plugin hook with no file still runs `auto`. Copying this object into the file therefore sets `mode` to `off`. A `resultConfidenceFloor` or a key removed in #289 left in an older file still loads and is ignored. `requestDeadlineMs` must be in `(0, 3500]`.

```json
{
  "version": 5,
  "mode": "off",
  "jevModel": "jev-1.14.0",
  "requestDeadlineMs": 3000,
  "admissionConfidenceFloor": 0.8,
  "routeConfidenceFloor": 0.8,
  "delegationDepthFloor": 0,
  "delegationDepthFraction": 0.6,
  "admissionQuestionShape": "atomic",
  "routeQuestionShape": "atomic",
  "delegationCoordinatorTurns": 11,
  "delegationWorkerTokensPerCall": 40000,
  "verifyWorkerChecks": true,
  "models": {
    "fast": "haiku",
    "standard": "sonnet",
    "deep": "opus",
    "frontier": "claude-fable-5-2"
  }
}
```

`admissionQuestionShape` and `routeQuestionShape` default to `atomic`: the judgement is composed in this plugin, and the matching composite confidence floor is not consulted. Atomic Gate A requires a uniquely self-contained answer with at least .8 probability, a valid five-bin Score, positive rounded point saving and at least .8 normalized distribution support for positive-saving bins. This support is a policy heuristic, not a probability of actual savings. It asks four facts in one HTTP batch. Atomic Gate B asks six task facts, with candidate-local model/effort allocation questions added to the same bounded HTTP batch: yes is at least .6, no at most .4, and the middle preserves the called tier. Specific difficulty upgrades fast/standard to deep; deep/frontier are retained. Fast needs fully specified or repetitive work, fixed interfaces and stated checks, with both difficulty facts negative. `composite` is the single choice question.

On Claude Code, the frontier preference is `claude-fable-5-2`, but the Router targets Fable only when the baseline (the root session, or a spawn's own model) is already Fable: a session on a lower model is never routed up to it, and a Fable session routes down to Opus, Sonnet or Haiku as any other. There is no option for it. A role mapping does not change that. Codex derives its default frontier ID from the account's live model catalog. Gate tier configuration does not change the root session's model; the independent Router controls that.

## Depth floor

The depth floor defaults to `0`. With an explicit `delegationDepthFloor: null` and the atomic shape, that null does not use the host's compaction window. The floor is the shallowest depth at which the largest tool-call bin could still pay. The live map from that score to estimated root turns is `[4, 6, 6, 26.5, 51.5]`. At the defaults (`delegationCoordinatorTurns` 11, `delegationWorkerTokensPerCall` 40000) the floor is 50865. The formula is `floor(turns * delegationWorkerTokensPerCall / (turns - delegationCoordinatorTurns)) + 1` with `turns` the last bin. The bins are owner-reported estimates of root turns, not a count of tool calls and not a measured bill. Changing the two constants changes the floor. This is not a savings guarantee.

`delegationDepthFloor` set to an integer, including `0`, replaces that derivation. `0` turns the floor off. A transcript that cannot be read still keeps the turn direct.

`admissionQuestionShape: "composite"` has no price. Its floor, when `delegationDepthFloor` is null, is `min(300000, floor(delegationDepthFraction * window))` when the window is known, and 300000 when it is not. `delegationDepthFraction` defaults to 0.6, accepted from 0.25 to 0.95. It is a policy value, not a measured crossing.

The window is read from `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, then managed settings, then project-local, project, and user settings. A launch `--autocompact` or `--settings` flag, MDM, and server-managed settings are not visible to the hook. When nothing is configured, a composite floor uses the model window the hook can infer from the session, and 300000 when it cannot. The atomic floor does not read the window. Doctor prints the window, its source, and the effective floor. It fails when that floor is at or above a known window, and warns when the floor is within 15% of one. With no configured window and the composite fallback, it warns that the runtime window comes from the session's model.

The map this replaced, and the withdrawn savings claims attached to an earlier floor, are in the [v0.6.3 README](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/README.md#results) and the files under [Recorded runs](#recorded-runs). Those files are not edited to match the live map.

## Background execution and worktrees

Ordinary installation prepares `CLAUDE_CODE_FORK_SUBAGENT=0` and `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=0`. Owned worker reservations dispatch with `run_in_background: true`, preserving the complete patched input and native permissions. Explicit owner profiles stay authoritative: fork mode remains unsupported, and a manually disabled background setting remains foreground. The complete old Jev-generated foreground profile is migrated automatically; restart once when the initialization notice asks. No environment editing is needed for ordinary use.

A background job keeps its original prompt identity and contracts across subsequent main conversation questions. `async_launched` records a running worker and keeps ownership. Claude `SubagentStop` must match the native agent identity or private dispatch token, profile and bounded native transcript terminal before the original result is checked. An observed successful `TaskStop` releases that exact execution without accepting it. A main tool failure, unknown termination, or cancellation request alone keeps ownership. Late results from retired jobs are recorded as unknown and cannot advance a newer job.

Codex `jev_agent` defaults to background execution. `action: "status", agent_id: "<returned identity>"` collects its result without waiting; `action: "cancel"` requests explicit cancellation. Native worker `turn/completed` owns terminal settlement. Main interruption leaves background work running; ending the native session requests child interruption. Connection loss preserves unconfirmed reservations and prevents duplicate managed dispatches. Ordinary tools continue under native permissions. Native history is used to recover the exact worker and terminal turn; unavailable history stays unconfirmed. Old reservations without recoverable history are retained without blocking unrelated native tools. Advanced callers can explicitly request `run_in_background: false` for a synchronous execution.

With `workerIsolation: "none"` (including an absent setting), Gate leaves workers in the caller's working tree. With `workerIsolation: "worktree"`, the Claude Agent patch carries `isolation: "worktree"` and Codex starts the worker in a separate snapshot worktree. Codex creates it under the calling native permissions; creation failure refuses dispatch rather than silently sharing the checkout. The integrated Claude plugin's `WorktreeCreate` hook also handles worktrees the host asks for (`--worktree`, `EnterWorktree`, or an Agent call with `isolation: "worktree"`). Snapshots include staged, unstaged and untracked working files, not ignored files, under a private Git index that leaves the root HEAD, index and files intact. To bring changes back, apply only `git diff --binary <baseline> <branch>` with `git apply` in the root, where the baseline is the worktree's initial HEAD; do not merge the snapshot commit. Doctor and explain report the configured isolation.

## What Gate sends

In `auto`, the normal path sends two kinds of text to TypeSafe: the user request at admission, and the worker's task with the user request at each eligible worker dispatch. That text can include source excerpts, file names, and earlier constraints. The hook does not independently upload the repository, the transcript, or the environment. There is no secret scrubber and no zero-retention promise. Enable `auto` only for data you are allowed to send.

`native` and `off` send no Gate request. They do not stop the Router or Compact. Those switches are in the [README](../README.md#settings-and-data).

Optional traces (`JEV_GATE_TRACE_DIR`) are local per-phase JSON: lengths, hashes, decisions, Jev usage, and the reported model. The writer is not given the key. Current records store a prompt's length and hash, not its text. They are not uploaded. Job state is one file per session. The directory is `<stateRoot>/jev-gate/jobs/`, where `stateRoot` is `JEV_GATE_STATE_DIR` when that is set, otherwise `XDG_STATE_HOME`, otherwise `~/.local/state`. The file holds the job and the request. A file older than 7 days is removed only when cleanup can establish no retained executor identity or unsettled native execution. Background reservations remain protected across age and history limits until termination is observed. Trace records older than 48 hours are deleted automatically, at most once a day when the plugin's MCP server starts or a Claude session starts. This plugin has no command that deletes job files, traces, credentials, or transcripts.

`node dist/cli.js explain <trace-dir>` reads those records. A missing record means nothing was recorded, not that nothing happened. A worker verdict is what the worker reported. A model after `ran` is what the host reported, not a check that a patch took effect.

Agent failures persist closed reason codes, never native failure prose. Worker receipts and background replay contain only reported status, positional check IDs, results and verification metadata. Commands and report prose are used in memory for validation; the Codex result text needed for integration passes the shared secret screen before it can be retained or returned.

Gate A classifies only the current request, with no `needs_context` re-judgment or earlier-turn attachment. `needs_context`, unclear context, and insufficient self-contained support keep the turn direct with separate reasons. A direct admission adds no model context; admitted jobs receive the orchestration guidance. Compact and Router still use bounded, secret-filtered recent human requests where needed.

## Doctor and explain

From a built checkout, `node dist/cli.js doctor` reads this tree. From an installed bundle, `node <plugin-dir>/dist/cli.js doctor` reads that bundle. A passing doctor is not model access, not source accuracy, and not a performance guarantee.

Doctor reports the launch profile, key presence (not validity), the role files, a model-family mismatch between config and installed frontmatter, the compaction window, the effective floor, and liveness. Liveness is `<stateRoot>/jev-gate/liveness.json`, a ring of the last 50 auto-mode admission decisions. Doctor warns when all 50 never attempted Gate A. In `off`, doctor warns that the hook process still starts; `claude plugin disable jev-gate@jev-gate` is what stops that. On Claude Code 2.1.299+ in a Team or Enterprise organization, or on a machine with managed settings, doctor states that the function Compact is unavailable there because the host's built-in security default passes compaction over for an installed plugin, and that the classic path (PreCompact, SessionStart on `compact`, PostCompact hooks) is active: it guides and supplements the native compaction and cannot replace it. [Compact](../mods/compact/README.md#the-classic-path-team-enterprise-and-managed-machines) describes it; the managed-settings enablement for an administrator who can is in [Compact](../mods/compact/README.md#enable). Explain is `node dist/cli.js explain`. Neither command calls Jev.

Use `--json` for structured checks, `--verbose` for all local details, and `--check-update` to check the official GitHub release. Claude's SDK initialization and Codex's App Server model list check current routing models and efforts without inference. Complete inventories can identify unavailable targets; missing, conflicting or incomplete evidence remains unverified. The dashboard header shows running and latest versions; unavailable release checks stay unknown.

The installed plugin opens one shared dashboard automatically for Claude Code and Codex. Recording is on by default and Router and Compact write independent Jev metadata. The UI and `recording on|off|status` / `dashboard on|off|status` CLI commands control shared recording and automatic opening independently. The default directories are `$XDG_STATE_HOME/jev-gate/{claude,codex}/traces` or `~/.local/state/jev-gate/{claude,codex}/traces`. Explicit `JEV_GATE_TRACE_DIR`, and `JEV_CODEX_TRACE_DIR` are supported. `node dist/cli.js dashboard --port 4733` opens a manual development view; `--trace` overrides the source. Missing records mean unknown. Selected models, observed response models and observed effort are separate facts.

The page keeps concurrent runs separate and shows the decision path in time order: Gate A admission and context floor, Gate B tier choice, worker dispatch and reported checks. Router separates selected pairs, submitted request values and reported response models; missing observed effort remains unknown; Compact shows the bounded Jev dependency judgment (actual dispatch, candidate coverage, selected dependencies, latency and observed usage), local digest packing and native installation or fallback separately. Jev intent and result are separate. A sent request without a result becomes unconfirmed, and a missing usage counter stays unknown. The page reads only named metadata, not prompts, source bodies, job state, credentials, or transcript text. It makes no Jev request and grants no tool permission. Existing v0.6.5 trace records can appear where their fields suffice; events that version never wrote cannot be reconstructed.

## Checkout

Not required to install.

```sh
git clone https://github.com/MongLong0214/jev-gate.git
cd jev-gate
npm ci
npm run build
node dist/cli.js doctor
```

`npm run typecheck`, `npm test`, `npm run build` and `npm run validate:plugin` are the checks in [AGENTS.md](../AGENTS.md). Tests are offline. Do not put a key in the repository, an issue, or a chat log, and do not attach raw transcripts.

`npm run pack` writes `dist-pack/jev-gate-<version>.zip` for the integrated plugin. `--profile router` writes the single-part archive used for development. The bench is not part of that. `npm run release:check` rebuilds the integrated archive and compares it with the pin; it fails on a released version whose bytes changed, which is the point of the check. Do not publish from a documentation edit.

Releases normally use a `vX.Y.Z` tag on a commit already on main. The repository owner can also request the same release explicitly by merging with the exact commit subject `release: publish vX.Y.Z`. Only a push to main by the owner can use this path. CI must pass first. The release job checks that the subject matches the package version and that main still points to that commit before creating the tag. A tag is never moved. Both paths check the pinned package, upload both archives and download them again for verification.

Load the checkout with `claude --plugin-dir .` after the build. It performs the same automatic initialization as the installed archive; start a fresh host after a first-start notice.

## Recorded runs

The numbers in these files are the runs as published at v0.6.3 (`931e8367e8b8f27536e14da1ed41baed1f83e22e`). They are not rewritten to the live turn map. Unfavorable and withdrawn results stay. None of them is a general saving.

- [v0.6.3 README](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/README.md#results) — V3 pilot, V4 (the gate did not engage; forced delegation cost more on that sample), the stopped V5 cell (every task on one tier), and the withdrawn depth-ladder claim.
- [bench/results](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results) — the published aggregates. Raw transcripts are not in the repository.
- [V3 report](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/run-1-2026-09-17/report.md), [V4 run](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v4-run-1-2026-09-18), [V4 forced delegation](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v4-diag-delegate-1-2026-09-18), [partial V5 cell](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-run-1-partial-2026-09-18).
- [Gate A calibration](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/gate-a-calibration-2026-09-18.json), [cost-model fit on the old map](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-gate-a-cost-2026-09-28/RESULTS.md), [withdrawn depth ladder](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-depth-ladder-2026-09-19/RESULTS-WORK-RERUN-2026-09-20.md).
- [Host notes, V5](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-host-2026-09-18) and [V4](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v4-host-2026-09-18).
- [Single versus hierarchy on two jobs](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/DECISION-admitted-shape-2026-09-19.md), [why atomic shipped](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/DECISION-defaults-2026-09-19.md), [single-first](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/DECISION-defaults-2026-09-28.md), [depth gate](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/DECISION-depth-gate-2026-09-19.md).
- [Lean scope probe](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-lean-scope-probe-2026-09-25). The hierarchy failure that motivated `planInterpretation` is [v5-context-vs-decomposition-s1](https://github.com/MongLong0214/jev-gate/tree/931e8367e8b8f27536e14da1ed41baed1f83e22e/bench/results/v5-context-vs-decomposition-s1-2026-09-19).
- [HANDOFF.md](https://github.com/MongLong0214/jev-gate/blob/931e8367e8b8f27536e14da1ed41baed1f83e22e/HANDOFF.md) is a snapshot of remaining engineering notes at that commit, not a plan for this install.

Closed product issues are history. The list is in the [README](../README.md#development). The cancelled future-bench plan that used to sit under the V5 results is in that same v0.6.3 README section and is not revived here.
