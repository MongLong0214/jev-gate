import { existsSync, statSync } from 'node:fs';
import { factsOf, sameModel } from './claude-models.js';
import { codexConnectionOwnerPath } from './codex-paths.js';
import type { Env } from './config.js';
import { readPrivateJson } from './credentials.js';
import { normalizeUsage, observedTtl, tokenCount, usageCost, type TokenUsage } from './cost.js';
import { dashboardSources } from './dashboard.js';
import { ownerAlive } from './dashboard-launch.js';
import type { DoctorLevel } from './doctor.js';
import { readTraceRecords, type TraceRead } from './explain.js';
import type { Host } from './host-support.js';
import { LIVENESS_WINDOW, type LivenessState } from './liveness.js';
import { EFFECT_MIN_HOLDOUT, HOLDOUT_AFTER, HOLDOUT_ONE_IN, effectConclusive, effectEstimate, type EffectLedger } from './router-effect.js';
import { providerPrice } from './provider-prices.js';
import { codexConnectionFailure, codexFailureReason, verdictReason } from './worker-record.js';
import { routerDecisionKey } from './operations.js';
import { estimateJevCostUsd } from './bench/usage.js';
import { OWNED_AGENT_NAMES } from './types.js';

/**
 * #279: doctor's activity group judges what each feature did in the last 24 h of trace records -- fired, applied,
 * effect, regression -- instead of checking install files alone. Pure over its input so fixtures can drive every
 * level; the readers below are the only part that touches the disk. No inference, no network, no transcripts.
 */

type Rec = Record<string, unknown>;
/** Machine-readable facts from the same checks used by doctor and the dashboard. Absent measurements stay null. */
export interface ActivityMetrics {
  fired: number; applied: number | null; regression: number; effect: number | [number, number] | null;
  accepted?: number; rejected?: number; pending?: number; cancelled?: number; failed?: number; checksUnknown?: number;
  restored?: number; budgetUsed?: number | null; budget?: number | null;
  codexAssessed?: number; codexSubmitted?: number; codexCompleted?: number;
  /** The Router's randomized comparison since its ledger began (not the 24 hours of the other figures); the saving is null until a pair is compared. */
  measured?: { since: string; applied: number; holdout: number; savedUsd: number | null; marginUsd: number | null; conclusive: boolean };
}
export interface ActivityCheck { level: DoctorLevel; message: string; action: string | null; feature?: 'admission' | 'allocation' | 'workers' | 'router' | 'compact'; metrics?: ActivityMetrics }
/** Read from the Codex connection owner record: its root and pid only, never its token; `since` is when it was written. */
export interface CodexOwner { root: string; rootExists: boolean; pidAlive: boolean; since: number }
export interface ActivityInput {
  traces: Partial<Record<Host, TraceRead>>; now: number; installed: string | null; recording: boolean; keyPresent: boolean;
  codexOwner: CodexOwner | null; liveness: LivenessState | null;
  /** The Router's randomized measurement of lowered root turns; kept beyond the trace window. */
  effect?: EffectLedger | null;
}

const DAY_MS = 86_400_000;
const HOOK_MS = 2 * 3_600_000;
/** A compaction's PostCompact lands 30-40 s after its PreCompact (2026-10 classic path); a younger pre is in flight. */
const COMPACT_GRACE_MS = 10 * 60_000;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const sub = (r: Rec, k: string): Rec => (isRecord(r[k]) ? r[k] as Rec : {});
// Trace readers retain immutable record objects between notifications. Parse each timestamp once.
const recordTimes = new WeakMap<Rec, { text: unknown; time: number }>();
const at = (r: Rec): number => { const known = recordTimes.get(r), text = r['written_at']; if (known && known.text === text) return known.time; const time = Date.parse(str(text) ?? ''); recordTimes.set(r, { text, time }); return time; };
/** Records leave the 24 h window together on this step: each one leaving alone rebuilt the whole history, every few
 * seconds over two days of busy traces. A count stays at most this long after its record left the window. */
export const WINDOW_STEP_MS = 60_000;
/** Dashboard facts can change at a 24 h boundary or when an unfinished compaction leaves its grace period. */
export const activityStableUntil = (records: Rec[], now: number): number => {
  let next = Infinity;
  for (const r of records) {
    const time = at(r), boundary = time > now ? time : Math.ceil((time + DAY_MS) / WINDOW_STEP_MS) * WINDOW_STEP_MS;
    if (boundary > now) next = Math.min(next, boundary);
    if ((r['phase'] === 'mod_compact' || r['phase'] === 'claude_compact') && (r['stage'] === 'pre' || r['stage'] === 'started' && r['path'] !== 'classic') && !('deferred' in r)) {
      const settled = time + COMPACT_GRACE_MS + 1;
      if (settled > now) next = Math.min(next, settled);
    }
  }
  return next;
};
const usd = (n: number): string => `${n < 0 ? '-' : '+'}$${Math.abs(n).toFixed(2)}`;
const rate = (n: number, of: number): string => of ? `${(100 * n / of).toFixed(1)}%` : 'n/a';
const tally = (values: string[]): string => Object.entries(values.reduce<Record<string, number>>((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
const percentile = (sorted: number[], p: number): number | null => sorted.length ? sorted[Math.ceil(p * sorted.length) - 1]! : null;
const familyOf = (model: unknown): string | null => typeof model === 'string' ? factsOf(model)?.family ?? null : null;
const short = (id: unknown): string => String(id).slice(0, 8);
const group = (map: Map<string, Rec[]>, key: string, r: Rec): void => { (map.get(key) ?? map.set(key, []).get(key)!).push(r); };
const isRouter = (r: Rec): boolean => r['phase'] === 'mod_router' || r['phase'] === 'claude_router';
// Gate arrivals do not change Router's model/usage checks. Keep those results for each host view while its exact
// in-window Router/post records are unchanged; replacements, deletions and the 24 h boundary invalidate by identity.
const routerChecks = new Map<string, { records: Rec[]; effect: string; checks: ActivityCheck[] }>();

export const activityChecks = (input: ActivityInput): ActivityCheck[] => {
  const out: ActivityCheck[] = [];
  const say = (level: DoctorLevel, message: string, action: string, feature?: ActivityCheck['feature'], metrics?: ActivityMetrics): void => { out.push({ level, message, action: level === 'fail' || level === 'warn' ? action : null, ...(feature ? { feature } : {}), ...(metrics ? { metrics } : {}) }); };
  let previous = -Infinity, ordered = true;
  const inWindow = (r: Rec): boolean => {
    const time = at(r), keep = time > input.now - DAY_MS && time <= input.now;
    if (keep) { if (time < previous) ordered = false; previous = time; }
    return keep;
  };
  const recordHost = new WeakMap<Rec, string>();
  for (const host of ['claude', 'codex'] as const) for (const r of input.traces[host]?.records ?? []) recordHost.set(r, host);
  const byHost = { claude: (input.traces.claude?.records ?? []).filter(inWindow), codex: (input.traces.codex?.records ?? []).filter(inWindow) };
  const rs = [...byHost.claude, ...byHost.codex];
  // Readers already order a single host; only mixed or unsorted input needs another timestamp sort.
  if (!ordered) rs.sort((a, b) => at(a) - at(b));
  const unreadable = (input.traces.claude?.unreadable ?? 0) + (input.traces.codex?.unreadable ?? 0);
  // Without records doctor cannot tell a working feature from a broken one, so it never answers "ok" here.
  if (!input.recording || !rs.length) {
    say('warn', `activity: 추적 불가 (untrackable) -- ${input.recording ? 'no trace records in the last 24 h' : 'local recording is off'}${unreadable ? `; ${unreadable} unreadable trace files` : ''}; no feature can be judged working`,
      input.recording ? 'Use a session with Jev Gate loaded, then rerun doctor; check the trace directory path and its permissions.' : 'Turn recording on (`recording on`); doctor judges features only from local records.');
    return out;
  }
  // Index once: the checks ask for the same phases and Router events many times.
  const phases = new Map<string, Rec[]>(), routerEvents = new Map<string, Rec[]>();
  for (const r of rs) { group(phases, String(r['phase']), r); if (isRouter(r)) group(routerEvents, String(r['event']), r); }
  const phase = (name: string): Rec[] => phases.get(name) ?? [];
  const router = (...events: string[]): Rec[] => events.length === 1 ? routerEvents.get(events[0]!) ?? [] : events.flatMap(event => routerEvents.get(event) ?? []).sort((a, b) => at(a) - at(b));

  if (input.installed) {
    const latest = new Map<string, string>();
    for (const r of rs) if (at(r) > input.now - HOOK_MS && str(r['hook_version']) && str(r['session_id'])) latest.set(r['session_id'] as string, r['hook_version'] as string);
    const stale = [...latest].filter(([, v]) => v !== input.installed);
    say(!latest.size ? 'info' : stale.length ? 'warn' : 'ok', `hook_version: ${latest.size} sessions recorded in the last 2 h, ${stale.length} on a hook other than installed v${input.installed}${stale.length ? ` (${stale.map(([s, v]) => `${short(s)} v${v}`).join(', ')})` : ''}`,
      'Restart the named sessions (exit and resume) so they load the installed hooks.');
  }

  const admissions = phase('admission_result'), calls = admissions.filter(r => r['attempted'] === true);
  const orchestrated = admissions.filter(r => sub(r, 'decision')['shape'] === 'orchestrated').length;
  const errorOf = (r: Rec): string | null => ['admission_invalid', 'route_invalid'].includes(String(sub(r, 'decision')['reason'])) || sub(r, 'http')['code'] === 'response_invalid' ? 'invalid' : sub(r, 'http')['code'] === 'timeout' ? 'timeout' : str(sub(r, 'http')['code']) ? 'http' : null;
  const errors = calls.map(errorOf).filter((e): e is string => e !== null);
  const latency = calls.map(r => num(sub(r, 'http')['duration_ms'])).filter((n): n is number => n !== null).sort((a, b) => a - b);
  const ring = input.liveness?.recent ?? [], ringCalls = ring.filter(e => e.attempted).length, never = ring.length >= LIVENESS_WINDOW && ringCalls === 0;
  // 2026-11-26: the Jev API answered 400 to every call for hours while the rate over 24 h still read ok. The newest calls
  // of Gate A and Router, taken together, say whether Jev is failing now; hooks answer native meanwhile. A wait the turn
  // itself ended (aborted) says nothing about Jev, nor does a call Gate A's caller cancelled. Codex Router results count as the
  // Router calls of a Codex-only view; an ok result can still carry a reason (aborted, model_mismatch).
  const codeOf = (r: Rec): string | null => errorOf(r) ? [str(sub(r, 'decision')['reason']), str(sub(r, 'http')['code'])].find(v => v?.startsWith('http_')) ?? str(sub(r, 'http')['code']) ?? errorOf(r) : null;
  const recent = [...calls.filter(r => sub(r, 'http')['code'] !== 'aborted').map(r => ({ r, code: codeOf(r) })), ...router('root', 'spawn', 'child_route').filter(r => r['sent'] === true && r['assessment'] !== 'aborted').map(r => ({ r, code: r['assessment'] === 'ok' ? null : str(r['assessment']) ?? 'unknown' })),
    ...phase('codex_router_result').filter(r => r['attempted'] === true && r['reason'] !== 'aborted').map(r => ({ r, code: r['ok'] === true && str(r['reason']) === null ? null : str(r['reason']) ?? str(sub(r, 'http')['code']) ?? 'unknown' }))].sort((a, b) => at(a.r) - at(b.r));
  const down = recent.length - 1 - recent.findLastIndex(c => c.code === null), outage = down >= 3 ? recent.slice(-down) : [];
  // One unbroken run of failures that later calls answered after is an outage that is over (2026-12-22: 70 `network`
  // failures in a row while the Mac's login session was logged out). It is named with its time, and only the rest is rated.
  const inOrder = [...calls].sort((a, b) => at(a) - at(b)), runs = inOrder.reduce<Rec[][]>((all, r, i) => {
    if (errorOf(r)) { if (i > 0 && errorOf(inOrder[i - 1]!)) all.at(-1)!.push(r); else all.push([r]); }
    return all;
  }, []), longest = runs.reduce<Rec[]>((a, b) => b.length > a.length ? b : a, []), after = longest.length ? inOrder.length - 1 - inOrder.indexOf(longest.at(-1)!) : 0;
  const over = longest.length >= 3 && after >= 3 && !outage.length ? longest : [];
  const gateAFail = calls.length >= 20 && (errors.length - over.length) / (calls.length - over.length) > 0.1 || outage.length > 0, gateAPast = over.length > 0 && errors.length / calls.length > 0.1, gateAIdle = calls.length >= 50 && orchestrated === 0;
  say(gateAFail ? 'fail' : gateAPast || gateAIdle || never ? 'warn' : admissions.length ? 'ok' : 'info',
    `gate_a: ${outage.length ? `Jev is failing now: the last ${outage.length} calls failed in a row since ${new Date(at(outage[0]!.r)).toISOString()} (${tally(outage.map(c => c.code!))}), hooks keep native calls meanwhile; ` : ''}${admissions.length} decisions, ${calls.length} Jev calls, ${orchestrated} orchestrated; errors ${errors.length} (${rate(errors.length, calls.length)}${errors.length ? `: ${tally(errors)}` : ''})${gateAPast ? `, ${over.length} of them in a row from ${new Date(at(over[0]!)).toISOString()} to ${new Date(at(over.at(-1)!)).toISOString()} (${tally(over.map(r => codeOf(r)!))}) and answered since` : ''}; latency p50 ${percentile(latency, 0.5) ?? '-'} ms / p90 ${percentile(latency, 0.9) ?? '-'} ms; reasons ${tally(admissions.map(r => str(sub(r, 'decision')['reason']) ?? 'none'))}; liveness ${ringCalls}/${ring.length} recent auto-mode decisions called Jev`,
    outage.length ? 'Check that the Jev API answers and that the API key and model name are accepted; every call failed since the time named, and hooks stay native until it does.' : gateAFail ? 'Check Jev reachability and the API key; failed calls keep every prompt direct.' : gateAPast ? 'Nothing to fix now: Jev answered again after that time, and the failed calls kept their prompts direct. A network code means the hook process could not connect (offline, no DNS, or a logged-out Mac), not a rejected key.' : never ? 'Gate A never calls Jev: check mode=auto, the effective depth floor and the API key in configuration.' : 'Gate A pays a Jev call and its latency on every prompt but orchestrated nothing; review the admission policy, or set Gate mode off.',
    'admission', { fired: admissions.length, applied: orchestrated, effect: null, regression: errors.length });

  const routes = phase('pre_result').filter(r => ['worker', 'single_worker'].includes(String(r['role']))), reallocated = routes.filter(r => {
    // The host's actual pair allocation overrides the legacy tier decision in the same batch.
    if (isRecord(r['allocation'])) {
      const pair = sub(r, 'allocation'), edit = sub(pair, 'effort_edit');
      return str(pair['baseline_model']) && str(pair['selected_model']) && pair['selected_model'] !== pair['baseline_model'] ||
        'baseline_effort' in pair && (edit['kind'] === 'set' && str(edit['value']) && edit['value'] !== pair['baseline_effort'] || edit['kind'] === 'omit' && pair['baseline_effort'] !== null);
    }
    return str(r['called_tier']) && str(sub(r, 'decision')['tier']) && sub(r, 'decision')['tier'] !== r['called_tier'];
  }).length;
  say(routes.length >= 5 && !reallocated ? 'warn' : routes.length ? 'ok' : 'info', `gate_b: ${routes.length} routing decisions, ${reallocated} changed the called model, effort or tier; reasons ${tally(routes.map(r => str(sub(r, 'decision')['reason']) ?? 'none'))}`,
    'Gate B calls Jev on every owned dispatch and changed no model, effort or tier; review the routing policy.', 'allocation', { fired: routes.length, applied: reallocated, effect: null, regression: routes.filter(r => errorOf(r)).length });

  const posts = phase('post'), owned = posts.filter(r => OWNED_AGENT_NAMES.includes(str(r['subagent_type']) ?? '') && str(r['verdict']));
  const noChecks = (r: Rec): boolean => isRecord(r['reported_checks']) && ['pass', 'fail', 'not_run'].every(k => sub(r, 'reported_checks')[k] === 0);
  const unchecked = owned.filter(r => r['verdict'] === 'accept' && (num(r['changed_files_count']) ?? 0) > 0 && noChecks(r)).length;
  const checksUnknown = owned.filter(r => r['verdict'] === 'accept' && (num(r['changed_files_count']) === null || !isRecord(r['reported_checks']))).length;
  const rejected = owned.filter(r => r['verdict'] !== 'accept');
  const workerKey = (r: Rec): string => JSON.stringify([recordHost.get(r) ?? r['host'], r['session_id'], r['prompt_id'], r['tool_use_id'] ?? r['task_id']]);
  const dispatched = phase('dispatch').filter(r => ['worker', 'single_worker'].includes(String(r['role'])));
  const workerEnds = [...posts, ...phase('failure').filter(r => r['release_unconfirmed'] !== true), ...phase('background_terminal')];
  const dispatchedKeys = new Set(dispatched.map(workerKey)), endedAt = new Map<string, number>();
  for (const r of workerEnds) endedAt.set(workerKey(r), Math.max(endedAt.get(workerKey(r)) ?? -Infinity, at(r)));
  const pending = dispatched.filter(r => (endedAt.get(workerKey(r)) ?? -Infinity) < at(r)).length;
  const isOwnedEnd = (r: Rec): boolean => OWNED_AGENT_NAMES.includes(str(r['subagent_type']) ?? '') || dispatchedKeys.has(workerKey(r));
  const isCancelled = (r: Rec): boolean => r['is_interrupt'] === true || r['verdict_reason'] === 'worker_cancelled' || ['cancelled', 'interrupted'].includes(String(r['failure_category'] ?? r['status']));
  const cancelledKeys = new Set(workerEnds.filter(r => isOwnedEnd(r) && isCancelled(r)).map(workerKey));
  const cancelled = cancelledKeys.size;
  const failedKeys = new Set(workerEnds.filter(r => isOwnedEnd(r) && !isCancelled(r) && r['not_executed'] !== true && r['release_unconfirmed'] !== true &&
    (r['phase'] === 'background_terminal' && r['status'] === 'failed' || r['phase'] === 'failure' &&
      (r['not_executed'] === false || r['verdict_reason'] === 'worker_failed'))).map(workerKey));
  const executionFailed = failedKeys.size;
  const rejectedKeys = new Set(rejected.map(workerKey));
  const failedOnly = [...failedKeys].filter(k => !rejectedKeys.has(k)).length;
  say(rejected.length || unchecked || executionFailed ? 'warn' : owned.length ? 'ok' : 'info',
    `worker: ${owned.length} Gate worker results -- ${owned.length ? tally(owned.map(r => ['accept', 'incomplete', 'invalid', 'unknown', 'rework', 'replan'].includes(String(r['verdict'])) ? String(r['verdict']) : 'unknown')) : 'none'}${unchecked ? `; ${unchecked} accepted with no checks run` : ''}${rejected.length ? `; ${[...new Set(rejected.map(r => verdictReason(String(r['verdict']), r['verdict_reason'])?.[0] ?? 'no reason'))].map(v => `"${v}"`).join('; ')}` : ''}; ${executionFailed} execution failures; ${checksUnknown} accepted results with unknown change/check metadata; ${posts.length - owned.length} native Agent calls (예약 외 호출, not worker acceptances)`,
    'Open the named workers in the dashboard; an unverified or unchecked result was not proven done.', 'workers',
    { fired: dispatched.length + owned.filter(r => !dispatchedKeys.has(workerKey(r))).length, applied: owned.length - rejected.length, effect: null, regression: rejected.length + unchecked + failedOnly, failed: executionFailed, checksUnknown, accepted: owned.length - rejected.length, rejected: rejected.length, pending, cancelled });

  const terminals = phase('background_terminal'), failed = terminals.filter(r => r['status'] === 'failed').length;
  // #416: a pause is a worker waiting on its own background work, kept protected; a resume after the verdict ran unprotected.
  const paused = phase('background_paused').length, resumed = phase('background_resumed_after_terminal').length, stoppedAfter = phase('background_cancel_after_terminal').length;
  say(failed || resumed ? 'warn' : terminals.length || paused ? 'ok' : 'info', `background: ${terminals.length} background workers ended${terminals.length ? ` (${tally(terminals.map(r => ['completed', 'failed', 'cancelled', 'interrupted'].includes(String(r['status'])) ? String(r['status']) : 'unknown'))}; reasons ${tally(terminals.map(r => verdictReason('', r['verdict_reason'])?.[0] ?? 'none'))})` : ''}${paused ? `; ${paused} pauses waiting on the worker's own background work (reservation kept)` : ''}${resumed ? `; ${resumed} workers ran again after their verdict, without reservation or verdict` : ''}${stoppedAfter ? `; ${stoppedAfter} stopped after their verdict` : ''}`,
    resumed ? 'Open the workers marked "종료 판정 뒤 재개" in the dashboard and check the files they changed after their verdict.' : 'Open the failed background workers in the dashboard; user-stopped tasks are recorded as cancelled.');

  const routerRecords = rs.filter(r => isRouter(r) || String(r['phase']).startsWith('codex_router_') || r['phase'] === 'codex_route_applied' || r['phase'] === 'codex_model_request' || r['phase'] === 'codex_model_failure' || r['phase'] === 'codex_model_cancelled' || r['phase'] === 'post');
  const routerKey = [input.traces.claude ? 'claude' : '', input.traces.codex ? 'codex' : ''].join(':'), cachedRouter = routerChecks.get(routerKey);
  // The measurement ledger is no trace record: its own change recomputes the router checks.
  const effectKey = JSON.stringify(input.effect ?? null);
  if (cachedRouter && cachedRouter.effect === effectKey && cachedRouter.records.length === routerRecords.length && routerRecords.every((r, i) => r === cachedRouter.records[i])) out.push(...cachedRouter.checks);
  else {
    const firstRouter = out.length;
    const results = router('root_result', 'child_result', 'spawn_result', 'spawn_native_result'), compared = results.filter(r => familyOf(r['requested']) && familyOf(r['observed']));
    const codexObserved = phase('codex_router_response').filter(r => str(r['selected_model']) && str(r['observed_model']));
    const codexMismatch = codexObserved.filter(r => r['selected_model'] !== r['observed_model']);
    const mismatched = compared.filter(r => familyOf(r['requested']) !== familyOf(r['observed']));
    say(mismatched.length || codexMismatch.length ? 'fail' : compared.length + codexObserved.length ? 'ok' : 'info', `router_applied: ${compared.length + codexObserved.length} requests with an observed model, ${mismatched.length + codexMismatch.length} answered by another model family${mismatched.length ? ` (${tally(mismatched.map(r => `${familyOf(r['requested'])}->${familyOf(r['observed'])}`))})` : ''}`,
      'The host answered with a model the Router did not request; check the model restrictions and the host version.');

    // The effort is read from the request the host sent. A step sent on another effort than its record names ran on one
    // the Router did not choose for it: the 19 requests of 2026-11-11 to 11-13 that kept a switch's effort on the baseline.
    const efforts = router('root_result', 'child_result').filter(r => str(r['requested_effort']) && str(r['observed_effort']) && r['effort_evidence'] === 'transcript_api_request');
    const drifted = efforts.filter(r => r['requested_effort'] !== r['observed_effort']);
    say(drifted.length ? 'warn' : efforts.length ? 'ok' : 'info', `router_effort_applied: ${efforts.length} requests with an observed effort, ${drifted.length} sent on another effort than recorded${drifted.length ? ` (${tally(drifted.map(r => `${String(r['requested_effort'])}->${String(r['observed_effort'])}`))})` : ''}`,
      'The host sent these requests on an effort the Router did not name: it holds a turn\'s effort from its first request, and caps one a model does not take. Update Jev Gate and rerun doctor; report it if it stays.');

    // A root turn's routing ends only with a recorded reason; a later unrouted step without one is the #279 mid-turn release.
    const turns = new Map<string, Rec[]>();
    for (const r of rs) if (isRouter(r) && str(r['turn']) && !str(r['agent_id']) && (r['scope'] === undefined || r['scope'] === 'root')) group(turns, `${String(r['session_id'])}:${String(r['turn'])}`, r);
    let patched = 0; const released: string[] = [];
    for (const [key, steps] of turns) {
      // A held turn's reset puts its selection on it: the resume is its decision, as no root record carries that patch.
      const decision = steps.find(r => r['event'] === 'root' && Object.keys(sub(r, 'patch')).length || r['event'] === 'root_resume');
      if (!decision) continue;
      patched++;
      // A resume starts the turn's routing over: a stop or reset before it, or at its own step, ended nothing after it.
      const ended = (p: Rec): boolean => {
        const index = num(p['index']) ?? 0, resumed = Math.max(-1, ...steps.filter(r => r['event'] === 'root_resume' && (num(r['index']) ?? 0) <= index).map(r => num(r['index']) ?? 0));
        return steps.some(r => { const i = num(r['index']) ?? 0; return (r['event'] === 'root_stop' && i >= resumed || r['event'] === 'context_reset' && i > resumed) && i <= index || (r['event'] === 'turn_end' || r['event'] === 'budget_timeout') && at(r) <= at(p); });
      };
      if (steps.some(p => p['event'] === 'prepared' && p['routed'] === false && (num(p['index']) ?? 0) > 0 && at(p) >= at(decision) && !ended(p))) released.push(key.split(':')[1]!);
    }
    say(released.length ? 'fail' : patched ? 'ok' : 'info', `router_released: ${released.length} of ${patched} patched root turns went unrouted mid-turn with no root_stop, context_reset or turn_end record${released.length ? ` (turns ${released.map(short).join(', ')})` : ''}`,
      'The rest of these turns ran on the native model and effort; update Jev Gate once a fix ships and rerun doctor.');

    // Price observed usage once, with its observed TTL split. Counterfactual cache reads are bounded by the previous
    // request's input+output prefix; only its actual growth is new content. This remains a list-price estimate, not A/B.
    const step = (r: Rec, ...more: string[]): string => [r['session_id'], r['turn'], ...more.map(k => r[k])].map(String).join(':');
    const routedSteps = new Set(router('prepared').filter(r => r['routed'] === true && r['scope'] === 'root' && !str(r['agent_id'])).map(r => step(r, 'index')));
    const decisions = new Map(router('root').filter(r => str(sub(r, 'patch')['model'])).map(r => [step(r), r]));
    // A reset's resume carries the selection the turn ran from then on, which the held root record's patch does not.
    const resumes = new Map<string, Rec[]>();
    for (const r of router('root_resume')) group(resumes, step(r), r);
    const decisionOf = (r: Rec): Rec => resumes.get(step(r))?.findLast(d => (num(d['index']) ?? 0) <= (num(r['index']) ?? 0)) ?? decisions.get(step(r)) ?? {};
    const sessions = new Map<string, Rec[]>();
    for (const r of router('root_result')) group(sessions, String(r['session_id']), r);
    const resets = new Map<string, Rec[]>();
    for (const r of router('context_reset')) if (r['scope'] === 'root') group(resets, String(r['session_id']), r);
    const usage = (r: Rec): TokenUsage => {
      const u = sub(r, 'usage'), accounting = sub(r, 'accounting');
      const t = normalizeUsage('claude', { input_tokens: u['input'], cache_read_input_tokens: u['cache_read'], cache_creation_input_tokens: u['cache_creation'], output_tokens: u['output'],
        cache_creation: { ephemeral_5m_input_tokens: accounting['write5m'], ephemeral_1h_input_tokens: accounting['write1h'] } });
      const coverage = accounting['coverage'];
      return coverage === 'partial' || coverage === 'invalid' ? { ...t, coverage } : t;
    };
    // ACT-USAGE-01: a missing return can hide a loss after a saving. Exclude the entire session, never fill counters with zero.
    const incomplete = new Map<string, number>();
    // Function/classic Router identify a provider step by session, turn, index and agent (no provider request id).
    // Keep multiplicity: one successful retry must not cover two sends or erase an explicit failure.
    const providerKey = (r: Rec): string => step(r, 'index', 'agent_id');
    const providerSteps = new Map<string, Rec[]>();
    for (const r of router('model_request', 'model_failure', 'root_result', 'child_result')) group(providerSteps, providerKey({ ...r, agent_id: str(r['agent_id']) }), r);
    for (const rows of providerSteps.values()) {
      const requests = rows.filter(r => r['event'] === 'model_request').length, failures = rows.filter(r => r['event'] === 'model_failure').length;
      const results = rows.filter(r => r['event'] === 'root_result' || r['event'] === 'child_result');
      const missing = Math.max(failures, requests - results.length, 0) + results.filter(r => usage(r).coverage !== 'complete').length;
      if (missing) { const id = String(rows[0]!['session_id']); incomplete.set(id, (incomplete.get(id) ?? 0) + missing); }
    }
    // Codex uses a distinct request_id for every provider send, shared by its response/failure (not the Jev id).
    const codexSteps = new Map<string, Rec[]>();
    for (const r of [...phase('codex_model_request'), ...phase('codex_model_failure'), ...phase('codex_model_cancelled'), ...phase('codex_router_response')]) group(codexSteps, JSON.stringify([r['session_id'], r['request_id'] ?? r['invocation_id']]), r);
    for (const rows of codexSteps.values()) {
      const results = rows.filter(r => r['phase'] === 'codex_router_response');
      const complete = results.length === 1 && str(results[0]!['request_id']) !== null && sub(results[0]!, 'usage')['coverage'] === 'complete';
      if (!complete || rows.some(r => r['phase'] === 'codex_model_failure')) {
        const id = `codex:${String(rows[0]!['session_id'])}`; incomplete.set(id, (incomplete.get(id) ?? 0) + 1);
      }
    }
    const unknownUsage = [...incomplete.values()].reduce((sum, n) => sum + n, 0);
    const unknownEvidence = new Set<string>();
    let spend = 0, saved = 0, rewrite = 0, switched = 0, switches = 0, jev = 0;
    for (const [id, rows] of sessions) {
      if (incomplete.has(id)) continue;
      const context: { prev?: { family: string | null; prefix: number; at: number; ttl: number | null }; back?: { family: string; at: number; ttl: number | null } } = {};
      let ownSpend = 0, ownSaved = 0, ownRewrite = 0, ownSwitched = 0, ownSwitches = 0;
      const price = (model: string | null, t: TokenUsage) => usageCost(t, model ? providerPrice('claude', model, t.input! + t.read! + t.write!) : null).usd;
      for (const r of rows) {
        let { prev, back } = context;
        // A root reset leaves no prefix warm for any model, the Router's own premise: a cache from before it is cold, not unknown.
        const reset = (h: { at: number }): boolean => resets.get(id)?.some(x => at(x) > h.at && at(x) <= at(r)) ?? false;
        const t = usage(r), model = str(r['observed']), family = familyOf(model), total = t.input! + t.read! + t.write!;
        const actual = price(model, t);
        if (actual === null) unknownEvidence.add(id); else ownSpend += actual;
        const ttl: number | null = observedTtl(t) ?? (t.write === 0 ? prev?.ttl ?? null : null);
        const growth = prev ? Math.max(0, total - prev.prefix) : null;
        const rewritten = t.write === 0 ? 0 : growth === null ? null : Math.max(0, t.write! - growth);
        // Reclassify the rewritten part as a read, preserving each observed TTL's share of the remaining writes.
        const readInstead = (n: number): TokenUsage => ({ ...t, read: t.read! + n, write: t.write! - n,
          write5m: t.write5m === null ? null : t.write === 0 ? t.write5m : t.write5m * (t.write! - n) / t.write!,
          write1h: t.write1h === null ? null : t.write === 0 ? t.write1h : t.write1h * (t.write! - n) / t.write! });
        const decision = routedSteps.has(step(r, 'index')) ? decisionOf(r) : {}, target = str(sub(decision, 'patch')['model']);
        const applied = target && model && sameModel(target, str(r['requested']) ?? '') && sameModel(target, str(sub(r, 'applied')['model']) ?? '') && sameModel(target, model);
        const from = applied ? str(sub(decision, 'from')['model']) : null, fromFamily = familyOf(from);
        if (fromFamily && fromFamily !== family) {
          ownSwitched++; if (prev?.family !== family) ownSwitches++;
          const held = back?.family === fromFamily ? back : prev?.family === fromFamily ? prev : null;
          const warm = held && reset(held) ? false : held?.ttl != null ? at(r) - held.at < held.ttl : null;
          if (t.write! > 0 && (warm === null || warm && rewritten === null)) unknownEvidence.add(id);
          const counter = price(from, warm && rewritten !== null ? readInstead(rewritten) : t);
          if (counter === null || actual === null) unknownEvidence.add(id); else ownSaved += counter - actual;
          back = { family: fromFamily, at: at(r), ttl };
        } else {
          if (back?.family === family && t.write! > 0) {
            const warm = reset(back) ? false : back.ttl === null ? null : at(r) - back.at < back.ttl;
            if (warm === null || warm && rewritten === null) unknownEvidence.add(id);
            if (warm && rewritten !== null) {
              const counter = price(model, readInstead(rewritten));
              if (counter === null || actual === null) unknownEvidence.add(id); else ownRewrite += actual - counter;
            }
          }
          back = undefined;
        }
        context.prev = { family, prefix: total + t.output!, at: at(r), ttl };
        if (back) context.back = back; else delete context.back;
      }
      if (!unknownEvidence.has(id)) { spend += ownSpend; saved += ownSaved; rewrite += ownRewrite; switched += ownSwitched; switches += ownSwitches; }
    }
    // A sent intent without a priced result is unknown, including failures that could still have consumed service usage.
    // Join late usage to the same call; never add both the ordinary and late receipt. Child-step and spawn calls are paid
    // for the same routing, so they count against it with the root's, each joined by its own binding.
    const jevCalls = new Map<string, Rec[]>();
    for (const r of router('request', 'root', 'child_route', 'spawn', 'late').filter(r => r['sent'] === true || r['event'] === 'late' || r['event'] !== 'request' && !r['skipped'] && r['sent'] !== false)) group(jevCalls, routerDecisionKey(r), r);
    let unknownJev = 0;
    for (const rows of jevCalls.values()) {
      const priced = rows.filter(r => r['event'] !== 'request').map(r => estimateJevCostUsd(str(r['jev_model']) ?? str(rows.find(n => str(n['jev_model']))?.['jev_model']), tokenCount(sub(r, 'usage')['input']))).filter((n): n is number => n !== null);
      if (!priced.length) unknownJev++; else jev += priced.at(-1)!;
    }
    const codexJev = new Map<string, Rec[]>();
    for (const r of [...phase('codex_router_intent'), ...phase('codex_router_result')]) group(codexJev, JSON.stringify([r['session_id'], r['request_id'] ?? r['invocation_id']]), r);
    let codexJevCost = 0;
    for (const rows of codexJev.values()) {
      const result = rows.find(r => r['phase'] === 'codex_router_result'), receipt = result && sub(result, 'jev');
      const cost = receipt && estimateJevCostUsd(str(receipt['model']), tokenCount(sub(receipt, 'usage')['input_tokens']));
      if (cost == null) unknownJev++; else codexJevCost += cost;
    }
    // Applied counts what fired counts: a root turn or a subagent whose requests went out routed, effort-only and child
    // patches included, not each of its requests (82 fired beside 122 applied, 2026-12-31). Cost is the same priced root estimate as doctor's line.
    const claudeApplied = new Set(router('prepared').filter(r => r['routed'] === true).map(r => step(r, 'agent_id'))).size;
    const codexApplied = phase('codex_route_applied').filter(r => r['applied'] === true);
    if (codexSteps.size || codexJev.size || phase('codex_router_skipped').length) {
      // A decision can cover multiple sends. Count each provider request and each Jev call once,
      // on its own identity. A cache read is already included in OpenAI input_tokens.
      let counted = 0, provider = 0, reads = 0, readKnown = 0, calls = 0, routerTokens = 0;
      for (const rows of codexSteps.values()) {
        const requests = rows.filter(r => r['phase'] === 'codex_model_request');
        const responses = rows.filter(r => r['phase'] === 'codex_router_response');
        if (requests.length !== 1 || responses.length !== 1 || !str(requests[0]!['request_id']) ||
            !str(responses[0]!['request_id']) || rows.some(r => r['phase'] === 'codex_model_failure' || r['phase'] === 'codex_model_cancelled')) continue;
        const response = responses[0]!, usage = sub(response, 'usage');
        const fresh = tokenCount(usage['input']), read = tokenCount(usage['read']), write = tokenCount(usage['write']);
        const parts = fresh !== null && read !== null && write !== null ? tokenCount(fresh + read + write) : null;
        const total = response['provider_input_tokens'] === undefined ? parts : tokenCount(response['provider_input_tokens']);
        const output = tokenCount(usage['output']);
        if (usage['coverage'] === 'invalid' || total === null || output === null || (parts !== null && total !== parts) ||
            (read ?? 0) + (write ?? 0) > total || !Number.isSafeInteger(provider + total + output)) continue;
        provider += total + output; counted++;
        if (read !== null) { reads += read; readKnown++; }
      }
      for (const rows of codexJev.values()) {
        const results = rows.filter(r => r['phase'] === 'codex_router_result');
        if (results.length !== 1 || !str(results[0]!['request_id']) || rows.filter(r => r['phase'] === 'codex_router_intent').length > 1) continue;
        const usage = sub(sub(results[0]!, 'jev'), 'usage');
        const sent = tokenCount(usage['input_tokens']), received = tokenCount(usage['output_tokens']);
        if (sent === null || received === null || !Number.isSafeInteger(routerTokens + sent + received)) continue;
        routerTokens += sent + received; calls++;
      }
      const skipped = phase('codex_router_skipped');
      const reasons = ['pinned', 'disabled', 'router_disabled', 'key_missing', 'no_alternative', 'configuration_update_native_history',
        'configuration_update_unsupported_target', 'configuration_update_replay_unavailable', 'request_inspection_limit', 'request_unreadable', 'request_transform_failed'];
      const summary = reasons.map(reason => [reason, skipped.filter(r => r['reason'] === reason).length] as const)
        .filter(([, n]) => n > 0).map(([reason, n]) => `${reason} ${n}`).join(', ');
      const updates = codexApplied.filter(r => r['effort_resolution'] === 'configuration_update').length;
      say(phase('codex_route_applied').some(r => r['applied'] === false) ? 'warn' : codexApplied.length ? 'ok' : 'info',
        `codex_routing: Jev results ${phase('codex_router_result').length}, applied submissions ${codexApplied.length} (${updates} with effort history), skips ${skipped.length}${summary ? ' (' + summary + ')' : ''}. Server effort unverified.`,
        'Check the selected and submitted model and effort on the same request in the trace.');
      say(counted < codexSteps.size || calls < codexJev.size ? 'warn' : 'info',
        `codex_tokens: provider ${counted ? provider : 'unknown'} (${counted}/${codexSteps.size} requests, includes ${readKnown ? reads : 'unknown'} cache reads on ${readKnown} requests), Router Jev ${calls ? routerTokens : 'unknown'} (${calls}/${codexJev.size} calls). Observed tokens only. Savings require matched OFF/ON runs.`,
        'Resolve missing, duplicate or failed requests before comparing totals. Include separate Gate and Compact usage when enabled.');
    }
    const net = saved - rewrite - jev, unknown = unknownUsage > 0 || unknownEvidence.size > 0 || unknownJev > 0;
    // The one causal figure: lowered turns against the one in ten of them the Router left unrouted, chosen by turn id.
    // It covers every turn since the ledger began, not this check's 24 hours, so it is reported apart from them.
    const ledger = input.effect ?? null, measured = ledger ? effectEstimate(ledger) : null, conclusive = effectConclusive(measured);
    const groups = (arm: 'applied' | 'holdout'): number => ledger ? Object.values(ledger.strata).reduce((n, s) => n + s[arm].turns, 0) : 0;
    if (ledger) say(!conclusive ? 'info' : measured!.savedUsd > 0 ? 'ok' : 'warn',
      `router_effect: since ${ledger.since.slice(0, 10)}, ` + (ledger.warmup < HOLDOUT_AFTER ? `${ledger.warmup} of the ${HOLDOUT_AFTER} lowered root turns before holding out begins; nothing is compared yet.`
        : `${groups('applied')} lowered root turns applied and ${groups('holdout')} held out unrouted (1 in ${HOLDOUT_ONE_IN}, by turn id); ` + (measured
          ? `${measured.comparedApplied} applied turns cost $${measured.appliedUsd.toFixed(2)} where the ${measured.comparedHoldout} held-out turns of the same efforts put them at $${measured.wouldCostUsd.toFixed(2)} unrouted: ${usd(measured.savedUsd)} ± $${measured.marginUsd.toFixed(2)} (95%), ${rate(measured.savedUsd, measured.wouldCostUsd)}; output tokens ${Math.round(measured.appliedOutput)} against ${Math.round(measured.wouldOutput)}. ${conclusive ? 'Randomized comparison at list prices' : `Not conclusive yet: it takes ${EFFECT_MIN_HOLDOUT} held-out turns and an interval clear of zero`}.`
          : 'no effort pair has two turns in each group yet, so nothing is compared.')),
      'Lowered root turns cost more than the held-out ones at the same efforts; report this line before relying on root effort routing.');
    const measuredMetric = ledger && ledger.warmup >= HOLDOUT_AFTER ? { measured: { since: ledger.since, applied: groups('applied'), holdout: groups('holdout'), savedUsd: measured?.savedUsd ?? null, marginUsd: measured?.marginUsd ?? null, conclusive } } : {};
    say(unknown ? 'warn' : !switched ? sessions.size ? 'ok' : 'info' : net < 0 ? 'fail' : 'ok',
      (unknown ? `router_cost: unknown/untracked -- ${unknownUsage} requests with incomplete usage; ${incomplete.size} sessions excluded from savings and losses; ${unknownEvidence.size} sessions missing TTL, price or prefix evidence; ${unknownJev} Jev calls without recorded cost` : !switched ? `router_cost: no routed root model switch among ${router('root_result').length} root requests; Jev cost $${jev.toFixed(4)}` : `router_cost: ${switched} routed root requests off their turn's baseline model over ${switches} switches; net ${usd(net)} at observed TTL write prices, actual prefix growth, minus Jev $${jev.toFixed(4)} (${rate(net, spend)} of root spend $${spend.toFixed(2)}); list-price estimate, not A/B`) + (codexSteps.size ? `; ${codexSteps.size} Codex provider requests tracked, Jev cost $${codexJevCost.toFixed(4)}; Codex switching savings not estimated` : ''),
      unknown ? 'Record complete usage, TTL splits, adjacent request prefixes and Jev usage before judging root model switching costs.' : net < 0 ? 'Root model switching cost more than it saved at the observed TTL; report it with this line before relying on root model routing.' : 'This comparison uses observed counters at list prices; it does not measure a causal routing benefit.', 'router',
      { fired: new Set([...routerEvents.values()].flatMap(rows => rows.filter(r => r['sent'] === true).map(routerDecisionKey))).size + codexJev.size, applied: claudeApplied + codexApplied.length, effect: !unknown && switched ? net : null, ...measuredMetric, regression: mismatched.length + codexMismatch.length + released.length + (!unknown && switched && net < 0 ? 1 : 0) });

    const routedSpawns = new Set(rs.filter(r => isRouter(r) && String(r['event']).startsWith('spawn')).map(r => str(r['tool_use_id'])).filter(Boolean));
    const unrouted = posts.filter(r => !str(sub(r, 'caller')['agent_id']) && !OWNED_AGENT_NAMES.includes(str(r['subagent_type']) ?? '') && !routedSpawns.has(str(r['tool_use_id'])));
    // After its first step an unregistered child is remembered as native, so its later steps say `native_child`.
    const children = new Set(router('child_route').filter(r => r['skipped'] === 'child_unregistered').map(r => r['agent_id'])), unregistered = router('child_route').filter(r => children.has(r['agent_id']) && r['sent'] !== true);
    say(unrouted.length || children.size ? 'warn' : posts.length || router('child_route').length ? 'ok' : 'info', `spawn_coverage: ${unrouted.length} root Agent calls with neither a Router spawn record nor a Gate-owned type${unrouted.length ? ` (${tally(unrouted.map(r => String(r['subagent_type'])))})` : ''}; ${children.size} unregistered children ran ${unregistered.length} unrouted steps`,
      'These subagents (e.g. forked skills) ran on the native model and effort outside routing; update Jev Gate once spawn coverage ships.');

    const sent = [...router('child_route').filter(r => r['sent'] === true), ...phase('codex_router_result').filter(r => r['scope'] === 'child' && r['attempted'] === true).map(r => ({ ...r, from: { effort: r['baseline_effort'] }, patch: { effort: r['selected_effort'] } }))], moved = sent.filter(r => str(sub(r, 'patch')['effort']) && sub(r, 'patch')['effort'] !== sub(r, 'from')['effort']).length;
    say(sent.length >= 50 && moved / sent.length < 0.05 ? 'warn' : sent.length ? 'ok' : 'info', `child_effect: ${sent.length} child steps sent to Jev, ${moved} changed the effort (${rate(moved, sent.length)})`,
      'Each child step pays a Jev call and its latency for almost no change; review per-step child routing.');
    const routerFeature = out.slice(firstRouter).find(c => c.feature === 'router')!;
    const severity: Record<DoctorLevel, number> = { info: 0, ok: 1, warn: 2, fail: 3 };
    const worst = out.slice(firstRouter).reduce((a, c) => severity[c.level] > severity[a.level] ? c : a, routerFeature);
    // The cost check keeps its own verdict; only the feature summary combines the related checks.
    delete routerFeature.feature;
    out.push({ feature: 'router', metrics: routerFeature.metrics!, level: worst.level,
      message: `router_activity: ${worst.message}`, action: worst.action });
    routerChecks.set(routerKey, { records: routerRecords, effect: effectKey, checks: out.slice(firstRouter) });
  }

  if (input.traces.claude) {
    // Classic restore/post have no run_id: bind them to the session's pre. Function records share run_id
    // and finish with applied (not post); their complete replacement needs no separate restore callback.
    const compacts = byHost.claude.filter(r => ['mod_compact', 'claude_compact'].includes(String(r['phase'])));
    const classic = compacts.filter(r => r['path'] === 'classic' || ['pre', 'restore', 'post'].includes(String(r['stage'])));
    const started: Rec[] = [], missing: Rec[] = [], unrestored: Rec[] = [], unapplied: Rec[] = [];
    for (const [i, r] of classic.entries()) {
      if (r['stage'] !== 'pre' || 'deferred' in r) continue;
      started.push(r);
      const later = classic.slice(i + 1).filter(n => n['session_id'] === r['session_id']), end = later.findIndex(n => n['stage'] === 'pre' && !('deferred' in n));
      const own = end < 0 ? later : later.slice(0, end), posted = own.some(n => n['stage'] === 'post'), settled = posted || end >= 0 || input.now - at(r) > COMPACT_GRACE_MS;
      // SessionStart(compact) records its restore or why it gave none, so it shows the host applied the compaction. A
      // PreCompact with neither that nor PostCompact was never applied: the host ran it for an ahead-of-time summary it
      // then discarded, or the compaction was cancelled or failed. Only an applied one is missing its PostCompact.
      const applied = posted || own.some(n => n['stage'] === 'restore');
      if (settled && !applied) unapplied.push(r);
      if (settled && applied && !posted) missing.push(r);
      if (settled && applied && r['mode'] !== 'shadow' && !own.some(n => n['stage'] === 'restore' && !('skipped' in n))) unrestored.push(r);
    }
    const runs = new Map<string, Rec[]>();
    for (const r of compacts.filter(r => !classic.includes(r))) group(runs, JSON.stringify([r['session_id'], r['run_id'] ?? r['invocation_id']]), r);
    let functionFired = 0, functionApplied = 0, functionFailed = 0;
    for (const rows of runs.values()) {
      const start = rows.find(r => r['stage'] === 'started');
      if (!start) continue; // deferrals and precompute skips are not compaction runs
      functionFired++;
      const terminal = rows.find(r => typeof r['applied'] === 'boolean');
      if (terminal?.['applied'] === true) functionApplied++;
      if (terminal ? terminal['coreError'] === true || terminal['fallback'] === 'error' : input.now - at(start) > COMPACT_GRACE_MS) functionFailed++;
    }
    const restores = classic.filter(r => r['stage'] === 'restore' && !('skipped' in r)).length, posts = classic.filter(r => r['stage'] === 'post'), posted = posts.length;
    const restoreSkips = tally(classic.flatMap(r => r['stage'] === 'restore' && str(r['skipped']) ? [str(r['skipped'])!] : []));
    const skipped = input.keyPresent ? started.filter(r => r['selection'] === 'disabled').length : 0, invalid = compacts.filter(r => r['stage'] === 'jev' && ['invalid_answers', 'error'].includes(String(r['selection']))).length;
    const overBudget = compacts.filter(r => r['within_budget'] === false || r['applied'] === true && num(r['budget']) !== null && (num(r['digestChars']) ?? 0) + (num(r['tailChars']) ?? 0) > Number(r['budget'])).length;
    const selections = tally(compacts.filter(r => r['stage'] === 'pre' || r['stage'] === 'jev' && r['path'] !== 'classic').flatMap(r => str(r['selection']) ? [str(r['selection'])!] : []));
    const sessionsOf = (rows: Rec[]): string => [...new Set(rows.map(r => short(r['session_id'])))].join(', ');
    const last = compacts.filter(r => r['stage'] === 'post' || typeof r['applied'] === 'boolean').at(-1);
    const used = last && typeof last['applied'] === 'boolean' ? num(last['digestChars']) !== null && num(last['tailChars']) !== null ? Number(last['digestChars']) + Number(last['tailChars']) : null
      : last && num(last['summary_chars']) !== null && num(last['restored_chars']) !== null ? Number(last['summary_chars']) + Number(last['restored_chars']) : null;
    say(missing.length ? 'fail' : skipped || invalid || unrestored.length || functionFailed || overBudget ? 'warn' : started.length + functionFired ? 'ok' : 'info',
      `compact: ${started.length} pre / ${restores} restore / ${posted} post${missing.length ? `; ${missing.length} pre without post (sessions ${sessionsOf(missing)})` : ''}${unrestored.length ? `; ${unrestored.length} without restore (sessions ${sessionsOf(unrestored)})` : ''}${restoreSkips ? `; restore skipped ${restoreSkips}` : ''}${unapplied.length ? `; ${unapplied.length} pre the host never applied (summary discarded or compaction cancelled)` : ''}; Function ${functionFired} started / ${functionApplied} applied / ${functionFailed} failed; Jev recorded disabled with a key present ${skipped}; invalid_answers ${invalid}; over budget ${overBudget}${selections ? `; selections ${selections}` : ''}`,
      missing.length ? 'A compaction started but its PostCompact never recorded; check /hooks for the PostCompact entry and the host log.' : 'Some compactions failed, exceeded budget or ran without a restore or Jev selection; check the Compact records.', 'compact',
      { fired: started.length + functionFired, applied: posts.filter(r => {
        const pre = [...started].reverse().find(n => n['session_id'] === r['session_id'] && at(n) <= at(r));
        return !!pre && pre['mode'] !== 'shadow';
      }).length + functionApplied, effect: null, regression: missing.length + unrestored.length + invalid + functionFailed + overBudget, restored: restores,
        budgetUsed: used ?? null, budget: num(last?.['budget']) });
  }

  if (input.traces.codex) {
    const rows = byHost.codex.filter(r => r['phase'] === 'codex_compact');
    const selected = rows.filter(r => r['stage'] === 'selection_result');
    const assessed = selected.filter(r => r['reason'] === 'assessed');
    const sent = rows.filter(r => r['stage'] === 'submitted' && r['applied'] === true);
    const confirmed = rows.filter(r => r['stage'] === 'result' && r['applied'] === true && r['outcome'] === 'completed');
    const failed = selected.filter(r => !['assessed', 'stale'].includes(String(r['reason']))).length + rows.filter(r => r['stage'] === 'result' && r['outcome'] === 'failed').length;
    say(failed ? 'warn' : selected.length || sent.length ? 'ok' : 'info',
      `compact: Codex Jev ${assessed.length} assessed / ${selected.length} attempts / ${sent.length} applied submissions / ${confirmed.length} completed responses; ${failed} failures; native hooks ${byHost.codex.filter(r => r['phase'] === 'codex_event' && r['event'] === 'PreCompact').length}; total token savings unmeasured`,
      'Compare matched native-only tasks including Jev, retries and re-reads; removed characters are not total token savings.', 'compact',
      { fired: selected.length, applied: sent.length, effect: null, regression: failed,
        codexAssessed: assessed.length, codexSubmitted: sent.length, codexCompleted: confirmed.length });
  }

  // A session reads its provider when it starts, so one started before the current connection was written keeps the old
  // provider until restarted. That explains a silent session; it does not make it routed, so every prompted session counts.
  const owner = input.codexOwner, isEvent = (r: Rec, event: string): boolean => r['phase'] === 'codex_event' && r['event'] === event;
  const prompted = new Set(byHost.codex.filter(r => isEvent(r, 'UserPromptSubmit')).map(r => r['session_id']));
  const routedSessions = new Set(byHost.codex.filter(r => String(r['phase']).startsWith('codex_router_') || r['phase'] === 'codex_route_applied').map(r => r['session_id']));
  const silent = [...prompted].filter(id => !routedSessions.has(id)), broken = !!owner && (!owner.rootExists || !owner.pidAlive);
  // Starts are looked up past the 24 h window: a long-lived session started long before it.
  const stale = owner ? silent.filter(id => (input.traces.codex?.records ?? []).some(r => isEvent(r, 'SessionStart') && r['session_id'] === id && at(r) < owner.since)).length : 0;
  say(broken || silent.length ? 'fail' : owner || prompted.size ? 'ok' : 'info',
    `codex_connection: ${owner ? `owner root ${owner.root} ${owner.rootExists ? 'present' : 'missing'}, pid ${owner.pidAlive ? 'alive' : 'not running'}, written ${new Date(owner.since).toISOString()}` : 'no connection owner record'}; ${prompted.size} Codex sessions prompted in the last 24 h, ${silent.length} with no codex_router record${stale ? ` (${stale} started before the connection was written)` : ''}`,
    stale ? 'No Codex root routing was recorded: sessions started before the current connection keep the old provider; restart them (exit and resume), then rerun doctor.' : 'No Codex root routing was recorded; start a fresh Codex session so the installed plugin reconnects, then rerun doctor.');

  const failures = phase('failure');
  say(failures.length ? 'warn' : 'ok', `failures: ${failures.length} failure records${failures.length ? ` (${tally(failures.map(r => codexConnectionFailure(r)?.[0] ?? (codexFailureReason(r) ? String(r['failure_category']) : null) ?? verdictReason('', r['verdict_reason'])?.[0] ?? 'uncategorized'))})` : ''}`,
    'Open the failures in the dashboard; each names the stage that failed.');

  return out;
};

/** Both hosts' trace directories as the dashboard reads them; a record's own `host` wins over the directory's. */
export const activityTraces = (env: Env, only?: Host): Partial<Record<Host, TraceRead>> => {
  const traces: Partial<Record<Host, TraceRead>> = {};
  for (const source of new Map((dashboardSources(env).traceDirs ?? []).map(s => [s.dir, s])).values()) {
    const read = readTraceRecords(source.dir);
    for (const r of read.records) (traces[r['host'] === 'codex' || r['host'] === 'claude' ? r['host'] : source.host] ??= { records: [], unreadable: 0 }).records.push(r);
    (traces[source.host] ??= { records: [], unreadable: 0 }).unreadable += read.unreadable;
  }
  return only ? { [only]: traces[only] ?? { records: [], unreadable: 0 } } : traces;
};

/** Only `root` and `pid` are taken from the owner record; its token is never read out or printed. */
export const codexOwnerFacts = (env: Env): CodexOwner | null => {
  let owner: Rec | null; try { owner = readPrivateJson(codexConnectionOwnerPath(env), 64 * 1024); } catch { return null; }
  const root = str(owner?.['root']);
  return root ? { root, rootExists: existsSync(root), pidAlive: ownerAlive({ pid: owner!['pid'] }), since: statSync(codexConnectionOwnerPath(env)).mtimeMs } : null;
};
