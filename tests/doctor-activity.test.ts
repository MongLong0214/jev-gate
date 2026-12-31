import { describe, expect, it } from 'vitest';

import { JEV_MODEL } from '../mods/router/hooks/client.ts';
import { activityChecks, activityStableUntil, WINDOW_STEP_MS, type ActivityCheck, type ActivityInput } from '../src/doctor-activity.js';

/** #279: every activity check against a fixture trace that breaks it and one that does not. Fake records only. */
type Rec = Record<string, unknown>;
const NOW = Date.parse('2026-10-20T03:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const rec = (phase: string, body: Rec = {}, minutes = 10): Rec => ({ phase, session_id: 's1', written_at: ago(minutes), ...body });
const router = (event: string, body: Rec = {}, minutes = 10): Rec => rec('mod_router', { event, ...body }, minutes);
const times = (n: number, make: (i: number) => Rec): Rec[] => Array.from({ length: n }, (_, i) => make(i));
const run = (claude: Rec[], over: Partial<ActivityInput> = {}): ActivityCheck[] => activityChecks({
  traces: { claude: { records: claude, unreadable: 0 } }, now: NOW, installed: '0.8.31', recording: true, keyPresent: true, codexOwner: null, liveness: null, ...over,
});
const check = (checks: ActivityCheck[], name: string): ActivityCheck => {
  const found = checks.find(c => c.message.startsWith(`${name}:`));
  expect(found, `${name} in ${checks.map(c => c.message).join('\n')}`).toBeDefined();
  return found!;
};
const level = (claude: Rec[], name: string, over: Partial<ActivityInput> = {}): string => check(run(claude, over), name).level;

describe('dashboard activity facts from doctor', () => {
  it.each(['claude', 'codex'] as const)('C3: never renders legacy cookie-bearing worker/background/failure reasons in %s doctor', host => {
    const canary = 'sessionid=canary123', reason = `check curl --cookie ${canary}: result malformed`;
    const records = [rec('post', { subagent_type: 'jev-gate:worker', verdict: 'invalid', verdict_reason: reason }),
      rec('background_terminal', { status: 'failed', verdict_reason: reason }), rec('failure', { verdict_reason: reason, failure_category: reason, error_first_line: reason })];
    const checks = run([], { traces: { [host]: { records, unreadable: 0 } } });
    expect(JSON.stringify(checks)).not.toContain(canary);
    expect(check(checks, 'worker').message).toContain('invalid_reply');
    expect(check(checks, 'failures').message).toContain('worker_result_unknown');
  });

  it('counts decisions, tier changes and owned terminal states without attributing native Agent calls', () => {
    const rows = [rec('admission_result', { decision: { shape: 'orchestrated' } }),
      rec('pre_result', { role: 'single_worker', called_tier: 'standard', decision: { tier: 'fast', reason: 'route_fast' } }),
      ...['accepted', 'rejected', 'waiting', 'cancelled'].map(tool_use_id => rec('dispatch', { role: 'single_worker', tool_use_id })),
      rec('post', { tool_use_id: 'accepted', subagent_type: 'jev-gate:worker', verdict: 'accept', reported_checks: { pass: 1 } }),
      rec('post', { tool_use_id: 'rejected', subagent_type: 'jev-gate:worker', verdict: 'incomplete' }),
      rec('failure', { tool_use_id: 'cancelled', failure_category: 'cancelled' }),
      rec('post', { tool_use_id: 'native', subagent_type: 'general-purpose' }),
      rec('failure', { tool_use_id: 'native-cancel', failure_category: 'cancelled' })];
    const checks = run(rows);
    expect(check(checks, 'gate_a').metrics).toMatchObject({ fired: 1, applied: 1, effect: null });
    expect(check(checks, 'gate_b').metrics).toMatchObject({ fired: 1, applied: 1 });
    expect(check(checks, 'gate_b').message).toContain('reasons route_fast 1');
    expect(check(checks, 'worker').metrics).toMatchObject({ fired: 4, accepted: 1, rejected: 1, pending: 1, cancelled: 1 });
  });

  it('settles expired reservations and counts post, failure and background cancellation receipts once per worker', () => {
    const rows = [
      ...['expired', 'claude', 'codex'].map(tool_use_id => rec('dispatch', { role: 'worker', tool_use_id }, 20)),
      rec('post', { tool_use_id: 'expired', subagent_type: 'jev-gate:worker', verdict: 'unknown', verdict_reason: 'worker_no_result' }),
      rec('post', { tool_use_id: 'claude', subagent_type: 'jev-gate:worker', verdict: 'unknown', verdict_reason: 'worker_cancelled' }),
      rec('background_terminal', { tool_use_id: 'claude', status: 'cancelled', verdict_reason: 'worker_cancelled' }),
      rec('failure', { tool_use_id: 'codex', failure_category: 'interrupted' }),
      rec('background_terminal', { tool_use_id: 'codex', status: 'interrupted', failure_category: 'interrupted' }),
    ];
    expect(check(run(rows), 'worker').metrics).toMatchObject({ fired: 3, pending: 0, cancelled: 2, rejected: 2 });
  });

  it('retains unknown effect and budget when the records do not measure them', () => {
    const checks = run([router('root', { sent: true }), rec('claude_compact', { stage: 'pre' }), rec('claude_compact', { stage: 'post', summary_chars: null, restored_chars: null, budget: 80000 })]);
    expect(check(checks, 'router_cost').metrics).toMatchObject({ fired: 1, effect: null });
    expect(check(checks, 'compact').metrics).toMatchObject({ fired: 1, applied: 1, budgetUsed: null, budget: 80000 });
    expect(run([], { recording: false }).some(c => c.metrics)).toBe(false);
  });

  it('counts submitted effort switches even without usage and never prices missing usage as zero', () => {
    const rows = [router('root', { sent: true, turn: 't1', from: { model: 'claude-opus-5-5', effort: 'high' }, patch: { effort: 'low' } }),
      router('prepared', { turn: 't1', index: 0, scope: 'root', routed: true }),
      router('root_result', { turn: 't1', index: 0, requested: 'claude-opus-5-5', observed: 'claude-opus-5-5', applied: { effort: 'low' }, usage: {} })];
    expect(check(run(rows), 'router_cost').metrics).toMatchObject({ fired: 1, applied: 1, effect: null });
    // 2026-12-31: one decision whose turn ran several routed requests counted once per request, 122 applied beside 82 fired.
    const more = [1, 2].map(index => router('prepared', { turn: 't1', index, scope: 'root', routed: true }));
    expect(check(run([...rows, ...more]), 'router_cost').metrics).toMatchObject({ fired: 1, applied: 1 });
    expect(check(run([...rows, ...more, router('prepared', { turn: 't1', index: 0, scope: 'child', agent_id: 'a1', routed: true }), router('prepared', { turn: 't1', index: 1, scope: 'child', agent_id: 'a1', routed: true })]), 'router_cost').metrics).toMatchObject({ applied: 2 });
  });

  it('refreshes Router checks after a record replacement or the 24-hour boundary', () => {
    const result = router('root_result', { requested: 'claude-sonnet-5-5', observed: 'claude-opus-5-5' }, 20);
    const gate = rec('admission_result', {}, 1);
    expect(check(run([result, gate]), 'router_applied').level).toBe('fail');
    expect(check(run([{ ...result, observed: 'claude-sonnet-5-5' }, gate]), 'router_applied').level).toBe('ok');
    expect(check(run([result, gate], { now: NOW + (24 * 60 - 10) * 60_000 }), 'router_applied')).toMatchObject({ level: 'info', message: expect.stringContaining('0 requests with an observed model') });
  });

  it('separates provider sends, cache reads, routing decisions, applications and skips', () => {
    const rows = [rec('codex_router_intent', { request_id: 'j' }),
      rec('codex_router_result', { request_id: 'j', jev: { usage: { input_tokens: 25, output_tokens: 4 } } }),
      rec('codex_router_skipped', { reason: 'pinned' }), rec('codex_router_skipped', { reason: 'sensitive-canary' }),
      rec('codex_model_request', { request_id: 'a' }), rec('codex_model_request', { request_id: 'retry' }),
      rec('codex_route_applied', { request_id: 'a', applied: true, effort_resolution: 'configuration_update' }),
      rec('codex_router_response', { request_id: 'a', provider_input_tokens: 51, usage: { read: 31, output: 3, coverage: 'partial' } }),
      rec('codex_router_response', { request_id: 'retry', usage: { input: 8, read: 40, write: 2, output: 5, coverage: 'complete' } })];
    const activity = run([], { traces: { codex: { records: rows, unreadable: 0 } } });
    expect(check(activity, 'codex_routing').message).toContain('Jev results 1, applied submissions 1 (1 with effort history), skips 2 (pinned 1)');
    expect(check(activity, 'codex_routing').message).not.toContain('sensitive-canary');
    expect(check(activity, 'codex_tokens')).toMatchObject({ level: 'info', message: expect.stringContaining('provider 109 (2/2 requests, includes 71 cache reads on 2 requests), Router Jev 29 (1/1 calls)') });
  });
  it('does not turn lost, contradictory or duplicate receipts into zero usage or estimated savings', () => {
    const result = rec('codex_router_response', { request_id: 'a', provider_input_tokens: 50, usage: { read: 31, output: 3, coverage: 'partial' } });
    const rows = [rec('codex_router_intent', { request_id: 'j' }),
      rec('codex_model_request', { request_id: 'a' }), result, result,
      rec('codex_model_request', { request_id: 'b' }), { ...result, request_id: 'b', provider_input_tokens: 12 },
      rec('codex_model_request', { request_id: 'c' }), rec('codex_model_failure', { request_id: 'c' }),
      rec('codex_model_request', { request_id: 'd' }), { ...result, request_id: 'd' }, rec('codex_model_cancelled', { request_id: 'd' })];
    const activity = run([], { traces: { codex: { records: rows, unreadable: 0 } } });
    expect(check(activity, 'codex_tokens')).toMatchObject({ level: 'warn', message: expect.stringContaining('provider unknown (0/4 requests, includes unknown cache reads on 0 requests), Router Jev unknown (0/1 calls)') });
  });
  it('counts Codex provider applications from their actual receipt, separately from selection', () => {
    const rows = [rec('codex_router_result', { selected_model: 'gpt-6-sol', selected_effort: 'low', applied: false }),
      rec('codex_route_applied', { request_id: 'sent', selected_model: 'gpt-6-sol', selected_effort: 'low', applied: true }),
      rec('codex_route_applied', { request_id: 'mismatch', selected_model: 'gpt-6-sol', selected_effort: 'low', applied: false })];
    expect(check(run([], { traces: { codex: { records: rows, unreadable: 0 } } }), 'router_cost').metrics).toMatchObject({ fired: 1, applied: 1, effect: null });
  });
});

describe('activity: untrackable (#279)', () => {
  it('warns 추적 불가 when there is no trace at all, and judges nothing else', () => {
    const checks = run([]);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ level: 'warn', message: expect.stringContaining('추적 불가') });
    expect(checks[0]!.action).toBeTruthy();
  });

  it('warns 추적 불가 when recording is off or every record is older than 24 h', () => {
    expect(run([rec('admission_result')], { recording: false })[0]).toMatchObject({ level: 'warn', message: expect.stringContaining('local recording is off') });
    expect(run([rec('admission_result', {}, 25 * 60)])[0]).toMatchObject({ level: 'warn', message: expect.stringContaining('no trace records in the last 24 h') });
  });
});

describe('activity: hook_version', () => {
  it('warns about a session that recorded an older hook in the last 2 h', () => {
    const c = check(run([router('root', { hook_version: '0.8.29', session_id: 'stale-session' }, 30)]), 'hook_version');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('stale-se v0.8.29') });
    expect(c.action).toMatch(/Restart/);
  });

  it('is ok on the installed hook, and ignores sessions quiet for 2 h', () => {
    expect(level([router('root', { hook_version: '0.8.31' }, 30)], 'hook_version')).toBe('ok');
    expect(level([router('root', { hook_version: '0.8.29' }, 3 * 60)], 'hook_version')).toBe('info');
  });
});

describe('activity: gate_a', () => {
  const call = (shape = 'direct', code: string | null = null): Rec => rec('admission_result', { attempted: true, decision: { shape }, http: { status: code ? null : 200, code, duration_ms: 230 } });
  it('warns at 50+ calls with nothing orchestrated', () => {
    const c = check(run(times(50, () => call())), 'gate_a');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('50 Jev calls, 0 orchestrated') });
    expect(c.message).toMatch(/p50 230 ms \/ p90 230 ms/);
  });

  it('is ok once a call orchestrated', () => {
    expect(level([...times(49, () => call()), call('orchestrated')], 'gate_a')).toBe('ok');
  });

  it('fails above a 10% error rate over 20 calls', () => {
    const c = check(run([...times(17, () => call()), ...times(3, () => call('direct', 'timeout'))]), 'gate_a');
    expect(c).toMatchObject({ level: 'fail', message: expect.stringContaining('errors 3 (15.0%: timeout 3)') });
  });

  it('fails while the newest Jev calls all fail, whatever the 24 h rate', () => {
    const bad = (minutes: number): Rec => rec('admission_result', { attempted: true, decision: { shape: 'direct', reason: 'http_400' }, http: { status: 400, code: 'http', duration_ms: 90 } }, minutes);
    const sent = (assessment: string, minutes: number): Rec => router('root', { sent: true, assessment }, minutes);
    const c = check(run([...times(40, () => call()), bad(5), sent('rejected_input', 4), bad(3)]), 'gate_a');
    expect(c).toMatchObject({ level: 'fail', message: expect.stringContaining('the last 3 calls failed in a row since 2026-10-20T02:55:00.000Z (http_400 2, rejected_input 1)'), action: expect.stringMatching(/Jev API/) });
    expect(c.message).toContain('hooks keep native calls meanwhile');
    expect(level([...times(40, () => call()), bad(5), bad(4)], 'gate_a')).toBe('ok');
    expect(level([...times(40, () => call()), bad(5), sent('aborted', 4), bad(3)], 'gate_a')).toBe('ok');
    expect(level([...times(40, () => call()), bad(5), bad(4), bad(3), { ...call(), written_at: ago(1) }], 'gate_a')).toBe('ok');
  });

  it('warns about one outage that later calls answered after, and still fails on errors spread between answers', () => {
    const at = (minutes: number, code: string | null = null): Rec => rec('admission_result', { attempted: true, decision: { shape: 'direct', reason: code ?? 'admission_not_worth' }, http: { status: code ? null : 200, code, duration_ms: 17 } }, minutes);
    const outage = [...times(20, i => at(500 - i)), ...times(20, i => at(300 - i, 'network'))];
    const c = check(run([...outage, at(30), at(20), at(10)]), 'gate_a');
    expect(c).toMatchObject({ level: 'warn', action: expect.stringMatching(/^Nothing to fix now/) });
    expect(c.message).toContain('20 of them in a row from 2026-10-19T22:00:00.000Z to 2026-10-19T22:19:00.000Z (network 20) and answered since');
    expect(level([...outage, at(30), at(20)], 'gate_a')).toBe('fail');
    expect(level(times(43, i => at(500 - i, i % 2 ? 'network' : null)), 'gate_a')).toBe('fail');
    expect(level([...outage, ...times(12, i => at(200 - i, i % 3 === 1 ? 'timeout' : null))], 'gate_a')).toBe('fail');
  });

  it('leaves a caller cancellation out of the streak, and counts a Codex Router result in it', () => {
    const cancelled = (minutes: number): Rec => rec('admission_result', { attempted: true, decision: { shape: 'direct', reason: 'aborted' }, http: { status: null, code: 'aborted', duration_ms: 10 } }, minutes);
    const codex = (ok: boolean, reason: string | null, minutes: number): Rec => rec('codex_router_result', { attempted: true, ok, reason, http: { status: ok ? 200 : 400, code: ok ? null : 'http' } }, minutes);
    const sent = (assessment: string, minutes: number): Rec => router('root', { sent: true, assessment }, minutes);
    expect(level([...times(40, () => call()), cancelled(5), cancelled(4), cancelled(3)], 'gate_a')).toBe('ok');
    const failing = (rows: Rec[]): boolean => check(run(rows), 'gate_a').message.includes('Jev is failing now');
    const router3 = [sent('rejected_input', 5), sent('rejected_input', 4), sent('rejected_input', 3)];
    expect(failing(router3)).toBe(true);
    expect(failing([...router3, codex(true, null, 2)])).toBe(false);
    expect(failing([...router3, codex(true, 'aborted', 2)])).toBe(true);
    expect(failing([codex(false, 'http_400', 5), codex(false, 'http_400', 4), codex(true, 'model_mismatch', 3)])).toBe(true);
    expect(check(run([codex(false, 'http_400', 5), codex(false, 'http_400', 4), codex(false, 'http_400', 3)]), 'gate_a')).toMatchObject({ level: 'fail', message: expect.stringContaining('the last 3 calls failed in a row since 2026-10-20T02:55:00.000Z (http_400 3)') });
  });

  it('warns when the liveness ring shows a full window that never called Jev', () => {
    const liveness = { version: 1 as const, recent: Array.from({ length: 50 }, () => ({ at: ago(1), attempted: false, reason: 'depth_below_floor' })) };
    expect(check(run([rec('admission_result')], { liveness }), 'gate_a')).toMatchObject({ level: 'warn', message: expect.stringContaining('liveness 0/50'), action: expect.stringMatching(/never calls Jev/) });
  });
});

describe('activity: gate_b', () => {
  const route = (tier: string): Rec => rec('pre_result', { role: 'worker', called_tier: 'standard', decision: { tier } });
  it('warns at 5 worker decisions that changed no called tier', () => {
    expect(check(run(times(5, () => route('standard'))), 'gate_b')).toMatchObject({ level: 'warn', message: 'gate_b: 5 routing decisions, 0 changed the called model, effort or tier; reasons none 5' });
  });
  it('counts a worker decision that changed the called model, effort or tier', () => {
    expect(check(run([...times(4, () => route('standard')), route('fast')]), 'gate_b')).toMatchObject({ level: 'ok', message: 'gate_b: 5 routing decisions, 1 changed the called model, effort or tier; reasons none 5' });
  });
  it('does not count an absent baseline as a tier change', () => {
    expect(check(run([rec('pre_result', { role: 'worker', decision: { tier: 'deep' } })]), 'gate_b').message).toContain('0 changed the called model, effort or tier');
  });
});

describe('activity: worker', () => {
  const worker = (verdict: string, checks: Rec | null, reason: string | null = null): Rec => rec('post', { subagent_type: 'jev-gate:worker', verdict, verdict_reason: reason, reported_checks: checks, changed_files_count: 1 });
  it('warns about an incomplete result and an accept with no checks, and counts native calls apart', () => {
    const c = check(run([worker('accept', { pass: 0, fail: 0, not_run: 0 }), worker('incomplete', { pass: 2, fail: 0, not_run: 0 }, 'no passing run'), rec('post', { subagent_type: 'general-purpose' })]), 'worker');
    expect(c.level).toBe('warn');
    expect(c.message).toMatch(/2 Gate worker results -- accept 1, incomplete 1; 1 accepted with no checks run; "worker_result_unknown"; 0 execution failures; 0 accepted results with unknown change\/check metadata; 1 native Agent calls \(예약 외 호출/);
  });

  it('is ok when every result was accepted with checks', () => expect(level([worker('accept', { pass: 2, fail: 0, not_run: 0 })], 'worker')).toBe('ok'));
});

describe('worker activity regressions (#298, #299)', () => {
  it.each(['claude', 'codex'] as const)('keeps zero-check read-only acceptance and historical unknowns separate on %s', host => {
    const post = (id: string, extra: Rec): Rec => rec('post', { tool_use_id: id, subagent_type: 'jev-gate:worker', verdict: 'accept', ...extra });
    const empty = { pass: 0, fail: 0, not_run: 0 };
    for (const [extra, unknown] of [
      [{ changed_files_count: 0, reported_checks: empty }, 0],
      [{ reported_checks: empty }, 1],
      [{ changed_files_count: 0 }, 1],
      [{ changed_files_count: 1, reported_checks: { pass: 1, fail: 0, not_run: 0 } }, 0],
    ] as const) {
      const c = check(run([], { traces: { [host]: { records: [post('t', extra)], unreadable: 0 } } }), 'worker');
      expect(c).toMatchObject({ level: 'ok', metrics: { accepted: 1, regression: 0, checksUnknown: unknown } });
    }
    const changed = check(run([post('t', { changed_files_count: 1, reported_checks: empty })]), 'worker');
    expect(changed).toMatchObject({ level: 'warn', metrics: { regression: 1 } });
    const rejected = check(run([post('t', { changed_files_count: 1, reported_checks: empty, verdict: 'incomplete', verdict_reason: 'worker_checks_missing' })]), 'worker');
    expect(rejected.metrics).toMatchObject({ rejected: 1, regression: 1 });
  });

  it.each(['claude', 'codex'] as const)('counts foreground/background execution failure once, separately from rejection on %s', host => {
    const base = { tool_use_id: 't', subagent_type: 'jev-gate:worker-fast' };
    const dispatch = rec('dispatch', { ...base, role: 'single_worker' }, 20);
    const failure = rec('failure', { ...base, verdict_reason: 'worker_failed', ...(host === 'codex' ? { failure_category: 'native_failed_turn', not_executed: false } : {}) });
    const background = rec('background_terminal', { ...base, status: 'failed' });
    for (const ends of [[failure], [background], [failure, background]]) {
      const records = [dispatch, ...ends, rec('post', { tool_use_id: 'ok', subagent_type: 'jev-gate:worker', verdict: 'accept', changed_files_count: 0, reported_checks: { pass: 0, fail: 0, not_run: 0 } })];
      const c = check(run([], { traces: { [host]: { records, unreadable: 0 } } }), 'worker');
      expect(c).toMatchObject({ level: 'warn', metrics: { failed: 1, rejected: 0, regression: 1, accepted: 1, pending: 0 } });
    }
    const c = check(run([dispatch, failure, background, rec('post', { ...base, verdict: 'unknown', verdict_reason: 'worker_failed' })]), 'worker');
    expect(c.metrics).toMatchObject({ failed: 1, rejected: 1, regression: 1 });
  });

  it('distinguishes interrupted, pre-execution and settlement-pending records', () => {
    for (const extra of [{ is_interrupt: true }, { failure_category: 'interrupted' }, { not_executed: true, failure_category: 'preflight_conflict' }, { release_unconfirmed: true, error_first_line: 'settlement_pending' }]) {
      const records = [rec('dispatch', { tool_use_id: 't', role: 'single_worker' }, 20), rec('failure', { tool_use_id: 't', verdict_reason: 'worker_failed', ...extra })];
      const c = check(run(records), 'worker');
      expect(c.metrics).toMatchObject({ failed: 0, regression: 0, pending: 'release_unconfirmed' in extra ? 1 : 0 });
    }
  });
});

describe('activity: background', () => {
  it('warns on a failed background worker', () => expect(level([rec('background_terminal', { status: 'failed' })], 'background')).toBe('warn'));
  it('is ok when every worker completed', () => expect(level([rec('background_terminal', { status: 'completed' })], 'background')).toBe('ok'));
});

describe('activity: router_applied', () => {
  it('fails when another family answered', () => {
    expect(check(run([router('root_result', { requested: 'claude-opus-5-5', observed: 'claude-sonnet-5-5' })]), 'router_applied')).toMatchObject({ level: 'fail', message: expect.stringContaining('opus->sonnet 1') });
  });
  it('is ok when the requested family answered', () => expect(level([router('child_result', { agent_id: 'a1', requested: 'claude-haiku-5-5', observed: 'claude-haiku-5-5' })], 'router_applied')).toBe('ok'));
});

describe('activity: router_effort_applied', () => {
  const sent = (requested_effort: unknown, observed_effort: unknown, effort_evidence = 'transcript_api_request') => router('root_result', { requested: 'claude-opus-5-5', observed: 'claude-opus-5-5', requested_effort, observed_effort, effort_evidence });
  it('warns when a request went out on another effort than its record names', () => {
    expect(check(run([sent('xhigh', 'low'), sent('xhigh', 'low'), sent('low', 'low')]), 'router_effort_applied')).toMatchObject({ level: 'warn', message: expect.stringContaining('3 requests with an observed effort, 2 sent on another effort than recorded (xhigh->low 2)') });
  });
  it('is ok when every observed effort is the recorded one', () => expect(level([sent('low', 'low')], 'router_effort_applied')).toBe('ok'));
  it('counts only an effort read from the sent request', () => {
    expect(check(run([sent('xhigh', 'unknown', 'unobserved'), sent(null, 'low'), sent(3, 'low')]), 'router_effort_applied')).toMatchObject({ level: 'info', message: expect.stringContaining('0 requests with an observed effort') });
  });
});

describe('activity: router_released', () => {
  const turn = (...after: Rec[]): Rec[] => [
    router('root', { scope: 'root', turn: 't1', patch: { model: 'claude-haiku-5-5' } }, 10),
    router('prepared', { scope: 'root', turn: 't1', index: 0, routed: true }, 10),
    ...after,
  ];
  const released = router('prepared', { scope: 'root', turn: 't1', index: 1, routed: false }, 8);
  it('fails when a patched turn goes unrouted mid-turn without a reason, even if the turn ends later', () => {
    expect(level(turn(released, router('turn_end', { scope: 'root', turn: 't1' }, 7)), 'router_released')).toBe('fail');
  });
  it('is ok when a root_stop or context_reset precedes it, or after a turn_end', () => {
    expect(level(turn(router('root_stop', { turn: 't1', index: 1 }, 8), released), 'router_released')).toBe('ok');
    expect(level(turn(router('context_reset', { scope: 'root', turn: 't1', index: 1 }, 8), released), 'router_released')).toBe('ok');
    expect(level(turn(router('turn_end', { scope: 'root', turn: 't1' }, 9), released), 'router_released')).toBe('ok');
  });
  // A reset puts a held (or reach-stopped) selection back on the turn; its resume is the decision from then on.
  const resumed = (...after: Rec[]): Rec[] => [
    router('root', { scope: 'root', turn: 't1', patch: {} }, 10),
    router('context_reset', { scope: 'root', turn: 't1', index: 5 }, 8),
    router('root_resume', { scope: 'root', turn: 't1', index: 5, reason: 'context_reset', from: { model: 'claude-opus-5-5' }, patch: { model: 'claude-haiku-5-5' } }, 8),
    router('prepared', { scope: 'root', turn: 't1', index: 5, routed: true }, 8),
    router('prepared', { scope: 'root', turn: 't1', index: 6, routed: true }, 7),
    ...after,
  ];
  const unrouted = router('prepared', { scope: 'root', turn: 't1', index: 7, routed: false }, 6);
  it('counts a resumed turn as patched: routed steps after the resume are fine, an unexplained unrouted one is not', () => {
    expect(check(run(resumed()), 'router_released')).toMatchObject({ level: 'ok', message: expect.stringContaining('0 of 1 patched root turns') });
    expect(level(resumed(unrouted), 'router_released')).toBe('fail');
    expect(level(resumed(router('root_stop', { turn: 't1', index: 7, reason: 'pair_invalid' }, 6), unrouted), 'router_released')).toBe('ok');
  });
  it('is ok for a pinned turn whose reset left nothing to resume: the stop before it still explains the native steps', () => {
    const rows = [
      router('root', { scope: 'root', turn: 't1', patch: { model: 'claude-opus-5-5', effort: 'xhigh' } }, 10),
      router('prepared', { scope: 'root', turn: 't1', index: 0, routed: true }, 10),
      router('root_stop', { turn: 't1', index: 1, reason: 'model_pinned' }, 9),
      router('prepared', { scope: 'root', turn: 't1', index: 1, routed: false }, 9),
      router('context_reset', { scope: 'root', turn: 't1', index: 2, continued: 1 }, 8),
      router('prepared', { scope: 'root', turn: 't1', index: 2, routed: false }, 8),
      router('prepared', { scope: 'root', turn: 't1', index: 3, routed: false }, 7),
    ];
    expect(check(run(rows), 'router_released')).toMatchObject({ level: 'ok', message: expect.stringContaining('0 of 1 patched root turns') });
  });
  it('does not let a reset or stop from before the resume explain a later unrouted step', () => {
    const before = [router('root', { scope: 'root', turn: 't1', patch: { model: 'claude-haiku-5-5' } }, 11), router('root_stop', { turn: 't1', index: 3, reason: 'baseline_reach' }, 9)];
    expect(level([...before, ...resumed(unrouted)], 'router_released')).toBe('fail');
  });
  it('ignores a child step and an unpatched turn', () => {
    expect(level([router('root', { scope: 'root', turn: 't2', patch: {} }), router('prepared', { scope: 'root', turn: 't2', index: 1, routed: false })], 'router_released')).toBe('info');
    expect(level(turn(router('prepared', { scope: 'child', agent_id: 'a1', turn: 't1', index: 1, routed: false }, 8)), 'router_released')).toBe('ok');
  });
});

describe('Router feature severity (#297)', () => {
  const feature = (rows: Rec[]) => run(rows).find(c => c.feature === 'router')!;
  it('retains model mismatch fail over unknown cost', () => {
    expect(feature([router('root_result', { requested: 'claude-sonnet-5-5', observed: 'claude-opus-5-5' })]).level).toBe('fail');
  });
  it('retains abnormal release fail and counts its cause', () => {
    const c = feature([router('root', { turn: 't', patch: { model: 'haiku' } }, 20), router('prepared', { turn: 't', index: 1, routed: false })]);
    expect(c).toMatchObject({ level: 'fail', metrics: { regression: 1 } });
  });
  it('preserves spawn coverage warnings with otherwise normal cost', () => {
    expect(feature([rec('post', { subagent_type: 'general-purpose' })]).level).toBe('warn');
    expect(feature([router('root', { sent: false })]).level).toBe('info');
  });
});

describe('activity: router_cost', () => {
  // A routed request carries its turn's decision (baseline Opus, patched to Haiku) and a routed `prepared` step.
  let index = 0;
  const result = (observed: string, usage: Rec, minutes: number, session = 's1'): Rec[] => {
    const at = { session_id: session, scope: 'root', turn: `t-${session}-${index++}`, index: 0 };
    return [
      ...(observed.includes('opus') ? [] : [router('root', { ...at, sent: false, from: { model: 'claude-opus-5-5' }, patch: { model: 'claude-haiku-5-5' } }, minutes), router('prepared', { ...at, routed: true }, minutes)]),
      router('root_result', { ...at, requested: observed, applied: { model: observed }, observed, usage, accounting: { write5m: 0, write1h: usage['cache_creation'] } }, minutes),
    ];
  };
  const losing = (): Rec[] => [
    ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 90_000, cache_creation: 1000 }, 30),
    ...result('claude-haiku-5-5', { input: 2, output: 100, cache_read: 0, cache_creation: 90_000 }, 29),
    ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 0, cache_creation: 90_000 }, 28),
  ];
  it('fails when the Opus rewrite on return outweighs a short switch at the observed TTL', () => {
    const c = check(run(losing()), 'router_cost');
    expect(c.level).toBe('fail');
    expect(c.message).toMatch(/1 routed root requests off their turn's baseline model over 1 switches; net -\$0\.\d\d at observed TTL/);
  });

  it.each(['input', 'cache_read', 'cache_creation', 'output'])('ACT-USAGE-01 keeps a losing return with missing %s unknown', (counter) => {
    const rows = losing(), returning = rows.at(-1)!;
    delete (returning['usage'] as Rec)[counter];
    const c = check(run(rows), 'router_cost');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('unknown/untracked') });
    expect(c.message).toContain('1 requests with incomplete usage; 1 sessions excluded');
    expect(c.message).not.toContain('net ');
    expect(c.metrics?.effect).toBeNull();
  });

  it('ACT-USAGE-01 computes explicit zero counters', () => {
    const c = check(run(result('claude-haiku-5-5', { input: 0, cache_read: 0, cache_creation: 0, output: 2000 }, 5)), 'router_cost');
    expect(c.level).toBe('ok');
    expect(c.message).toMatch(/net \+\$0\.04 at observed TTL/);
    expect(c.message).not.toContain('unknown');
    const zero = check(run(result('claude-haiku-5-5', { input: 0, cache_read: 0, cache_creation: 0, output: 0 }, 5)), 'router_cost');
    expect(zero.level).toBe('ok');
    expect(zero.message).toContain('net +$0.00 at observed TTL');
    expect(zero.metrics?.effect).toBe(0);
  });

  it.each(['input', 'cache_read', 'cache_creation', 'output'])('ACT-USAGE-01 distinguishes mixed zero and missing %s', (counter) => {
    const usage: Rec = { input: 0, cache_read: 0, cache_creation: 0, output: 2000 };
    delete usage[counter];
    const c = check(run(result('claude-haiku-5-5', usage, 5)), 'router_cost');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('unknown/untracked') });
    expect(c.message).not.toContain('net ');
  });

  it('ACT-USAGE-01 excludes partial accounting even with numeric counters', () => {
    const rows = losing();
    rows.at(-1)!['accounting'] = { coverage: 'partial' };
    const c = check(run(rows), 'router_cost');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('unknown/untracked') });
    expect(c.message).not.toContain('net ');
  });

  it('ACT-USAGE-01 prevents a positive verdict with partial accounting', () => {
    const positive = result('claude-haiku-5-5', { input: 0, cache_read: 0, cache_creation: 0, output: 2000 }, 5);
    positive.at(-1)!['accounting'] = { coverage: 'partial' };
    expect(check(run(positive), 'router_cost').level).toBe('warn');
  });

  it('gives native requests in another session no savings, so they cannot hide a loss', () => {
    const native = (minutes: number): Rec => router('root_result', { session_id: 's2', turn: 'n', index: minutes, requested: 'claude-haiku-5-5', observed: 'claude-haiku-5-5', usage: { input: 2, output: 2000, cache_read: 50_000, cache_creation: 1000 }, accounting: { write5m: 0, write1h: 1000 } }, minutes);
    const rows = losing(), alone = check(run(rows), 'router_cost');
    const c = check(run([...rows, router('root_result', { session_id: 's2', turn: 'n', index: 99, requested: 'claude-opus-5-5', observed: 'claude-opus-5-5', usage: { input: 2, output: 100, cache_read: 50_000, cache_creation: 1000 }, accounting: { write5m: 0, write1h: 1000 } }, 60), ...times(50, i => native(59 - i))]), 'router_cost');
    expect(c.level).toBe('fail');
    expect(c.message).toMatch(/^router_cost: 1 routed root requests off their turn's baseline model over 1 switches; net -\$0\.\d\d at observed TTL/);
    expect(c.message.match(/; net .*?write prices/)?.[0]).toBe(alone.message.match(/; net .*?write prices/)?.[0]);
  });

  it('joins a request after a context reset to the resume that carries its selection, not the held decision', () => {
    const rows = result('claude-haiku-5-5', { input: 0, cache_read: 0, cache_creation: 0, output: 2000 }, 5), held = rows.find(r => r['event'] === 'root')!;
    const resume = router('root_resume', { session_id: 's1', scope: 'root', turn: held['turn'], index: 0, reason: 'context_reset', from: held['from'], patch: held['patch'] }, 5);
    const heldRows = rows.map(r => r === held ? { ...r, patch: {} } : r);
    expect(check(run(heldRows), 'router_cost').message).toMatch(/no routed root model switch/);
    expect(check(run([...heldRows, resume]), 'router_cost').message).toMatch(/1 routed root requests off their turn's baseline model over 1 switches/);
  });

  it('prices a switch resumed after a context reset without the old model reading the new context from its earlier cache', () => {
    const rows = (reset: boolean): Rec[] => [
      ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 99_000, cache_creation: 1000 }, 30),
      ...(reset ? [router('context_reset', { scope: 'root', turn: 't-reset', index: 2 }, 29)] : []),
      ...[...result('claude-sonnet-5-5', { input: 2, output: 100, cache_read: 0, cache_creation: 20_000 }, 28), ...result('claude-sonnet-5-5', { input: 2, output: 100, cache_read: 20_000, cache_creation: 500 }, 27)]
        .map(r => r['event'] === 'root' ? { ...r, patch: { model: 'claude-sonnet-5-5' } } : r),
    ];
    expect(check(run(rows(false)), 'router_cost')).toMatchObject({ level: 'fail', message: expect.stringMatching(/; net -\$/) });
    // After the reset the old model's cache is cold too: it would have written the new context, as the switch did.
    expect(check(run(rows(true)), 'router_cost')).toMatchObject({ level: 'ok', message: expect.stringContaining('over 1 switches; net +$0.09') });
  });

  it('credits only the recorded model patch applied to the matching request and response', () => {
    const rows = result('claude-haiku-5-5', { input: 2, output: 2000, cache_read: 50_000, cache_creation: 1000 }, 5);
    const variants = [
      rows.filter(r => r['event'] !== 'root'),
      rows.map(r => r['event'] === 'prepared' ? { ...r, routed: false } : r),
      rows.map(r => r['event'] === 'prepared' ? { ...r, index: 1 } : r),
      rows.map(r => r['event'] === 'prepared' ? { ...r, session_id: 's2' } : r),
      rows.map(r => r['event'] === 'root' ? { ...r, patch: { effort: 'low' } } : r),
      rows.map(r => r['event'] === 'root_result' ? { ...r, applied: { model: 'claude-opus-5-5' } } : r),
      rows.map(r => r['event'] === 'root_result' ? { ...r, requested: 'claude-opus-5-5' } : r),
      rows.map(r => r['event'] === 'root_result' ? { ...r, observed: 'claude-sonnet-5-5' } : r),
    ];
    for (const records of variants) expect(check(run(records), 'router_cost').message).toMatch(/no routed root model switch/);
  });

  it('is ok when a long switch saves more than its rewrite', () => {
    const c = check(run([
      ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 50_000, cache_creation: 1000 }, 60),
      ...result('claude-haiku-5-5', { input: 2, output: 2000, cache_read: 0, cache_creation: 50_000 }, 59),
      ...Array.from({ length: 10 }, (_, i) => result('claude-haiku-5-5', { input: 2, output: 2000, cache_read: 50_000, cache_creation: 1000 }, 58 - i)).flat(),
    ]), 'router_cost');
    expect(c.level).toBe('ok');
    expect(c.message).toMatch(/11 routed root requests off their turn's baseline model over 1 switches; net \+\$\d+\.\d\d at observed TTL/);
  });

  it('charges no rewrite when the return comes after the cache would have expired anyway', () => {
    const rows = (gap: number): Rec[] => [
      ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 90_000, cache_creation: 1000 }, 200),
      ...result('claude-haiku-5-5', { input: 2, output: 100, cache_read: 0, cache_creation: 90_000 }, 199),
      ...result('claude-opus-5-5', { input: 2, output: 100, cache_read: 0, cache_creation: 90_000 }, 199 - gap),
    ];
    expect(check(run(rows(120)), 'router_cost').message).toMatch(/net \+\$0\.\d\d at observed TTL/);
    expect(check(run(rows(10)), 'router_cost').message).toMatch(/net -\$0\.\d\d at observed TTL/);
  });

  it('prices the actual prefix growth including the previous output, rather than a fixed new-content guess', () => {
    const rows = [
      ...result('claude-opus-5-5', { input: 0, output: 100, cache_read: 99_000, cache_creation: 1000 }, 30),
      ...result('claude-haiku-5-5', { input: 0, output: 20_000, cache_read: 0, cache_creation: 110_100 }, 29),
      ...result('claude-opus-5-5', { input: 0, output: 100, cache_read: 0, cache_creation: 130_100 }, 28),
    ];
    // New content is 10,000, then zero. Savings .33992 minus the return rewrite 1.01478 = -.67486.
    const c = check(run(rows), 'router_cost');
    expect(c).toMatchObject({ level: 'fail', message: expect.stringContaining('net -$0.67 at observed TTL') });
    expect(c.metrics?.effect).toBeCloseTo(-.67486);
  });

  it('uses the observed five-minute TTL on a return after ten minutes', () => {
    const rows = losing();
    for (const r of rows.filter(r => r['event'] === 'root_result')) r['accounting'] = { write5m: (r['usage'] as Rec)['cache_creation'], write1h: 0 };
    rows.at(-1)!['written_at'] = ago(19);
    expect(check(run(rows), 'router_cost')).toMatchObject({ level: 'ok', message: expect.stringContaining('net +$0.') });
  });

  it.each(['ttl', 'prefix'])('keeps missing %s evidence unknown', missing => {
    const rows = losing();
    if (missing === 'ttl') delete rows.at(-1)!['accounting'];
    else rows.splice(0, 1);
    const c = check(run(rows), 'router_cost');
    expect(c.level).toBe('warn'); expect(c.message).toContain('missing TTL, price or prefix evidence'); expect(c.message).not.toContain('net ');
  });

  it('reports the randomized measurement of lowered turns apart from the 24-hour figures, and calls it only once it is conclusive', () => {
    const rows = [router('root', { sent: true, turn: 't1', from: { model: 'claude-opus-5-5', effort: 'high' }, patch: { effort: 'low' } })];
    const sums = (turns: number, each: number, spread = 0.1) => ({ turns, requests: turns * 3, output: turns * 500, usd: turns * each, usdSquares: turns * (each * each + spread * spread) });
    const ledger = (applied: number, holdout: number, a: number, h: number, spread = 0.1) => ({ version: 1 as const, since: '2026-12-31T01:00:00.000Z', warmup: 10, strata: { 'claude-opus-5-5:xhigh>low': { applied: sums(applied, a, spread), holdout: sums(holdout, h, spread) } } });
    expect(run(rows).some(c => c.message.startsWith('router_effect'))).toBe(false);
    expect(check(run(rows), 'router_cost').metrics).not.toHaveProperty('measured');
    const early = check(run(rows, { effect: ledger(40, 4, 0.5, 1.5) }), 'router_effect');
    expect(early).toMatchObject({ level: 'info', message: expect.stringContaining('since 2026-12-31, 40 lowered root turns applied and 4 held out unrouted (1 in 10, by turn id)') });
    expect(early.message).toContain('40 applied turns cost $20.00 where the 4 held-out turns of the same efforts put them at $60.00 unrouted: +$40.00'); expect(early.message).toContain('Not conclusive yet');
    // The 24-hour switching estimate keeps its own figure: the measurement is another field with its start date and interval.
    const metrics = check(run(rows, { effect: ledger(40, 4, 0.5, 1.5) }), 'router_cost').metrics!;
    expect(metrics.effect).toBeNull();
    expect(metrics.measured).toMatchObject({ since: '2026-12-31T01:00:00.000Z', applied: 40, holdout: 4, conclusive: false }); expect(metrics.measured!.savedUsd).toBeCloseTo(40); expect(metrics.measured!.marginUsd).toBeGreaterThan(0);
    const proven = check(run(rows, { effect: ledger(300, 30, 0.5, 1.5) }), 'router_effect');
    expect(proven).toMatchObject({ level: 'ok', message: expect.stringContaining('Randomized comparison at list prices') }); expect(proven.message).toContain('66.7%');
    expect(check(run(rows, { effect: ledger(300, 30, 0.5, 1.5) }), 'router_cost').metrics!.measured).toMatchObject({ conclusive: true });
    expect(check(run(rows, { effect: ledger(300, 30, 1.5, 0.5) }), 'router_effect')).toMatchObject({ level: 'warn', action: expect.stringContaining('cost more') });
    expect(check(run(rows, { effect: ledger(3, 1, 0.5, 1.5) }), 'router_effect')).toMatchObject({ level: 'info', message: expect.stringContaining('nothing is compared') });
    // Equal costs in both groups are no loss, however the sums round.
    expect(check(run(rows, { effect: ledger(425, 51, 0.06604, 0.06604, 0) }), 'router_effect')).toMatchObject({ level: 'info', message: expect.stringContaining('Not conclusive yet') });
    const warming = check(run(rows, { effect: { version: 1, since: '2026-12-31T01:00:00.000Z', warmup: 4, strata: {} } }), 'router_effect');
    expect(warming).toMatchObject({ level: 'info', message: expect.stringContaining('4 of the 10 lowered root turns before holding out begins') });
    expect(check(run(rows, { effect: { version: 1, since: '2026-12-31T01:00:00.000Z', warmup: 4, strata: {} } }), 'router_cost').metrics).not.toHaveProperty('measured');
  });
  it('subtracts one recorded Jev charge, joining intent and duplicate late usage to the same root call', () => {
    const rows = result('claude-haiku-5-5', { input: 0, output: 2000, cache_read: 0, cache_creation: 0 }, 5);
    const call = rows[0]!; Object.assign(call, { sent: true, jev_model: JEV_MODEL, usage: { input: 2_000_000 } });
    const c = check(run([...rows, { ...call, event: 'request' }, { ...call, event: 'late' }]), 'router_cost');
    expect(c).toMatchObject({ level: 'fail', message: expect.stringContaining('minus Jev $0.0840') });
    expect(c.message).toContain('net -$0.05');
    expect(c.metrics).toMatchObject({ fired: 1, applied: 1, regression: 1 });
    expect(c.metrics?.effect).toBeCloseTo(-.048);
    const withChild = check(run([...rows, router('prepared', { scope: 'child', agent_id: 'child', routed: true })]), 'router_cost');
    expect(withChild.metrics).toMatchObject({ applied: 2, effect: c.metrics?.effect });
  });

  it('subtracts child-step and spawn Jev charges with the root ones, each joined to its own call', () => {
    const rows = result('claude-haiku-5-5', { input: 0, output: 2000, cache_read: 0, cache_creation: 0 }, 5);
    const child = { scope: 'child', agent_id: 'a1', turn: 'c1', index: 1 }, spawned = { scope: 'spawn', tool_use_id: 'u1' };
    const calls = [
      router('request', { ...child, sent: true }), router('child_route', { ...child, sent: true, jev_model: JEV_MODEL, usage: { input: 1_000_000 } }),
      router('late', { ...child, jev_model: JEV_MODEL, usage: { input: 1_000_000 } }),
      router('request', { ...spawned, sent: true }), router('spawn', { tool_use_id: 'u1', scope: 'subagent', sent: true, jev_model: JEV_MODEL, usage: { input: 1_000_000 } }),
    ];
    const c = check(run([...rows, ...calls]), 'router_cost');
    expect(c.message).toContain('minus Jev $0.0840');
    expect(c.metrics?.effect).toBeCloseTo(-.048);
    // A child call sent without a receipt is unknown, never free.
    expect(check(run([...rows, calls[0]!]), 'router_cost').message).toContain('1 Jev calls without recorded cost');
  });

  it.each(['usage', 'model', 'receipt'])('keeps Jev cost unknown without recorded %s', missing => {
    const rows = result('claude-haiku-5-5', { input: 0, output: 2000, cache_read: 0, cache_creation: 0 }, 5), call = rows[0]!;
    Object.assign(call, { sent: true, jev_model: JEV_MODEL, usage: { input: 0 } });
    if (missing === 'usage') call['usage'] = {};
    if (missing === 'model') delete call['jev_model'];
    if (missing === 'receipt') call['event'] = 'request';
    const c = check(run(rows), 'router_cost');
    expect(c.level).toBe('warn'); expect(c.message).toContain('1 Jev calls without recorded cost'); expect(c.message).not.toContain('net ');
  });

  it('is ok with no switch at all', () => expect(check(run(result('claude-opus-5-5', { input: 2, output: 1, cache_read: 1, cache_creation: 1 }, 5)), 'router_cost').message).toMatch(/no routed root model switch/));
  it('does not credit a native non-Opus session as a Router switch', () => {
    expect(check(run([router('root_result', { requested: 'claude-haiku-5-5', observed: 'claude-haiku-5-5', usage: { input: 2, output: 2000, cache_read: 50_000, cache_creation: 1000 }, accounting: { write5m: 0, write1h: 1000 } })]), 'router_cost').message).toMatch(/no routed root model switch/);
  });
});

describe('activity: spawn_coverage', () => {
  it('warns about a root Agent call outside routing and an unregistered child with its steps', () => {
    const c = check(run([
      rec('post', { caller: { agent_id: null }, subagent_type: 'general-purpose', tool_use_id: 'u1' }),
      router('child_route', { agent_id: 'fork', sent: false, skipped: 'child_unregistered' }),
      router('child_route', { agent_id: 'fork', sent: false, skipped: 'native_child' }),
      router('child_route', { agent_id: 'fork', sent: true, later_run: true }),
    ]), 'spawn_coverage');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('1 root Agent calls with neither a Router spawn record nor a Gate-owned type (general-purpose 1); 1 unregistered children ran 2 unrouted steps') });
  });

  it('is ok when every root Agent call was routed or Gate-owned', () => {
    expect(level([
      rec('post', { caller: { agent_id: null }, subagent_type: 'general-purpose', tool_use_id: 'u1' }), router('spawn', { tool_use_id: 'u1' }),
      rec('post', { caller: { agent_id: null }, subagent_type: 'jev-gate:worker', tool_use_id: 'u2' }),
    ], 'spawn_coverage')).toBe('ok');
  });
});

describe('activity: child_effect', () => {
  const step = (effort: string): Rec => router('child_route', { agent_id: 'a1', sent: true, from: { effort: 'high' }, patch: { effort } });
  it('warns at 50 sent steps that changed under 5%', () => expect(level([...times(48, () => step('high')), ...times(2, () => step('low'))], 'child_effect')).toBe('warn'));
  it('is ok when steps changed the effort', () => expect(level([...times(45, () => step('high')), ...times(5, () => step('low'))], 'child_effect')).toBe('ok'));
});

describe('activity: compact', () => {
  it('separates Codex assessment, applied submission and completed response facts', () => {
    const records = [
      rec('codex_compact', { stage: 'selection_result', reason: 'assessed' }),
      rec('codex_compact', { stage: 'selection_result', reason: 'timeout' }),
      rec('codex_compact', { stage: 'submitted', applied: true }),
      rec('codex_compact', { stage: 'submitted', applied: true }),
      rec('codex_compact', { stage: 'result', applied: true, outcome: 'completed' }),
      rec('codex_compact', { stage: 'result', applied: false, outcome: 'completed' }),
      rec('codex_compact', { stage: 'result', applied: true, outcome: 'failed' }),
    ];
    const c = check(run([], { traces: { codex: { records, unreadable: 0 } } }), 'compact');
    expect(c.metrics).toMatchObject({ fired: 2, applied: 2, effect: null, regression: 2, codexAssessed: 1, codexSubmitted: 2, codexCompleted: 1 });
    expect(c.message).toContain('1 assessed / 2 attempts');
    expect(c.metrics).not.toHaveProperty('restored');
  });

  it('reports Codex Compact as unmeasured before any selection', () => {
    const checks = run([], { traces: { codex: { records: [rec('codex_event', { host: 'codex', event: 'UserPromptSubmit' })], unreadable: 0 } } });
    expect(checks.find(c => c.message.startsWith('compact:'))).toMatchObject({level:'info',metrics:{fired:0,applied:0,effect:null}});
  });

  const pre = (body: Rec = {}, minutes = 30): Rec => rec('mod_compact', { stage: 'pre', mode: 'active', selection: 'selected', ...body }, minutes);
  it('fails on an applied compaction (its SessionStart recorded) with no post', () => {
    expect(check(run([pre(), rec('mod_compact', { stage: 'restore' }, 29)]), 'compact')).toMatchObject({ level: 'fail', message: expect.stringContaining('1 pre without post (sessions s1)') });
    expect(check(run([pre(), rec('mod_compact', { stage: 'restore', skipped: 'stale' }, 29)]), 'compact')).toMatchObject({ level: 'fail', message: expect.stringContaining('1 pre without post (sessions s1)') });
  });
  it('a PreCompact the host never applied (an ahead-of-time summary it discarded) is no failure', () => {
    const c = check(run([pre(), pre({}, 20), rec('mod_compact', { stage: 'restore' }, 19), rec('mod_compact', { stage: 'post' }, 19)]), 'compact');
    expect(c).toMatchObject({ level: 'ok', message: expect.stringContaining('1 pre the host never applied') });
    expect(c.message).not.toContain('without post');
    expect(check(run([pre()]), 'compact')).toMatchObject({ level: 'ok', message: expect.stringContaining('1 pre the host never applied') });
  });
  it('counts a skipped restore by its reason, not as a restore', () => {
    const c = check(run([pre(), rec('mod_compact', { stage: 'restore', skipped: 'stale', restore_chars: 0 }, 29), rec('mod_compact', { stage: 'post' }, 29)]), 'compact');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('1 pre / 0 restore / 1 post; 1 without restore (sessions s1); restore skipped stale 1') });
    expect(c.metrics).toMatchObject({ restored: 0 });
  });
  it('does not judge a compaction still in flight', () => expect(level([pre({}, 1)], 'compact')).toBe('ok'));
  it('is ok for a full pre / restore / post', () => expect(level([pre(), rec('mod_compact', { stage: 'restore' }, 29), rec('mod_compact', { stage: 'post' }, 29)], 'compact')).toBe('ok'));
  it('does not let a recent session restore hide an older missing restore', () => {
    const other = (stage: string, minutes: number): Rec => rec('mod_compact', { stage, session_id: 's2', ...(stage === 'pre' ? { mode: 'active', selection: 'selected' } : {}) }, minutes);
    const c = check(run([pre(), rec('mod_compact', { stage: 'post' }, 29), other('pre', 2), other('restore', 1), other('post', 1)]), 'compact');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('2 pre / 1 restore / 2 post; 1 without restore (sessions s1)') });
    expect(level([pre({ mode: 'shadow' }), rec('mod_compact', { stage: 'post' }, 29), other('pre', 2), other('restore', 1), other('post', 1)], 'compact')).toBe('ok');
  });
  it('matches restores with interleaved sessions', () => {
    const c = check(run([
      pre(), pre({ session_id: 's2' }, 29),
      rec('mod_compact', { stage: 'restore', session_id: 's2' }, 28),
      rec('mod_compact', { stage: 'post' }, 27), rec('mod_compact', { stage: 'post', session_id: 's2' }, 26),
    ]), 'compact');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('2 pre / 1 restore / 2 post; 1 without restore (sessions s1)') });
  });
  it('keeps successive compactions within one session separate', () => {
    const c = check(run([pre(), rec('mod_compact', { stage: 'post' }, 29), pre({}, 2), rec('mod_compact', { stage: 'restore' }, 1), rec('mod_compact', { stage: 'post' }, 1)]), 'compact');
    expect(c).toMatchObject({ level: 'warn', message: expect.stringContaining('1 without restore (sessions s1)') });
  });
  it('settles a young compaction when its post arrives, and still excludes shadow restores', () => {
    expect(check(run([pre({}, 2), rec('mod_compact', { stage: 'post', restored_chars: null }, 1)]), 'compact')).toMatchObject({ level: 'warn', message: expect.stringContaining('1 without restore (sessions s1)') });
    expect(level([pre({ mode: 'shadow' }, 2), rec('mod_compact', { stage: 'post' }, 1)], 'compact')).toBe('ok');
    expect(level([pre({}, 2), pre({ deferred: 'function_path' }, 1), rec('mod_compact', { stage: 'restore' }, 1), rec('mod_compact', { stage: 'post' }, 1)], 'compact')).toBe('ok');
  });
  it('warns when Jev was recorded disabled with a key present, or answered invalid', () => {
    expect(level([pre({ selection: 'disabled' }), rec('mod_compact', { stage: 'restore' }, 29), rec('mod_compact', { stage: 'post' }, 29)], 'compact')).toBe('warn');
    expect(level([pre(), rec('mod_compact', { stage: 'jev', selection: 'invalid_answers' }, 30), rec('mod_compact', { stage: 'restore' }, 29), rec('mod_compact', { stage: 'post' }, 29)], 'compact')).toBe('warn');
  });
  it.each(['no_current_task', 'no_prior_assistant', 'no_key', 'no_candidates', 'disabled'])('shows the recorded Compact selection reason %s', selection => {
    const c = check(run([pre({ selection }), rec('mod_compact', { stage: 'restore' }, 29), rec('mod_compact', { stage: 'post' }, 29)]), 'compact');
    expect(c.message).toContain(`selections ${selection} 1`);
    expect(c.level).toBe(selection === 'disabled' ? 'warn' : 'ok');
  });
  it('shows no_current_task on a deferred pre without inventing a missing restore', () => {
    expect(check(run([pre({ deferred: 'nothing_to_restore', selection: 'no_current_task' })]), 'compact')).toMatchObject({ level: 'info', message: expect.stringContaining('selections no_current_task 1') });
  });
});

describe('activity: codex_connection', () => {
  const session = (id: string, minutes = 10): Rec[] => [rec('codex_event', { host: 'codex', event: 'SessionStart', session_id: id }, minutes), rec('codex_event', { host: 'codex', event: 'UserPromptSubmit', session_id: id }, minutes)];
  const prompt = session('c1');
  const codex = (records: Rec[], over: Partial<ActivityInput> = {}): ActivityCheck => check(activityChecks({
    traces: { codex: { records, unreadable: 0 } }, now: NOW, installed: '0.8.31', recording: true, keyPresent: true, codexOwner: null, liveness: null, ...over,
  }), 'codex_connection');
  it('fails when the owner points at a missing root', () => {
    expect(codex([...prompt, rec('codex_router_result', { host: 'codex' })], { codexOwner: { root: '/gone/0.8.29', rootExists: false, pidAlive: true, since: 0 } })).toMatchObject({ level: 'fail', message: expect.stringContaining('owner root /gone/0.8.29 missing') });
  });
  it('fails when Codex sessions ran with no router record', () => {
    expect(codex([...prompt], { codexOwner: { root: '/plugin/0.8.31', rootExists: true, pidAlive: true, since: 0 } })).toMatchObject({ level: 'fail', message: expect.stringContaining('1 Codex sessions prompted in the last 24 h, 1 with no codex_router record') });
  });
  it('fails a session started before the current connection and still prompting without routing, and says to restart it', () => {
    const live = { root: '/plugin/0.8.31', rootExists: true, pidAlive: true, since: NOW - 20 * 60_000 };
    const early = [rec('codex_event', { host: 'codex', event: 'SessionStart', session_id: 'c3' }, 30), rec('codex_event', { host: 'codex', event: 'UserPromptSubmit', session_id: 'c3' }, 1)];
    const c = codex(early, { codexOwner: live });
    expect(c).toMatchObject({ level: 'fail', message: expect.stringContaining('1 Codex sessions prompted in the last 24 h, 1 with no codex_router record (1 started before the connection was written)') });
    expect(c.action).toMatch(/restart them/);
  });
  it('counts a recently prompted session whose start fell outside the 24 h window', () => {
    const live = { root: '/plugin/0.8.31', rootExists: true, pidAlive: true, since: NOW - 20 * 60_000 };
    expect(codex([rec('codex_event', { host: 'codex', event: 'SessionStart', session_id: 'c4' }, 30 * 60), rec('codex_event', { host: 'codex', event: 'UserPromptSubmit', session_id: 'c4' }, 1)], { codexOwner: live }).level).toBe('fail');
  });
  it('counts a prompted session with no recorded start without claiming it predates the connection', () => {
    const c = codex([rec('codex_event', { host: 'codex', event: 'UserPromptSubmit', session_id: 'c5' }, 1)], { codexOwner: { root: '/plugin/0.8.31', rootExists: true, pidAlive: true, since: NOW - 20 * 60_000 } });
    expect(c.level).toBe('fail');
    expect(c.message).not.toContain('started before');
    expect(c.action).toMatch(/fresh Codex session/);
  });
  it('is ok with a live owner and routed sessions', () => {
    expect(codex([...prompt, rec('codex_router_result', { host: 'codex', session_id: 'c1' })], { codexOwner: { root: '/plugin/0.8.31', rootExists: true, pidAlive: true, since: 0 } }).level).toBe('ok');
  });
});

describe('activity: failures', () => {
  it.each(['timeout', 'http_error', 'invalid_reply'])('names Codex hook connection_%s without counting a worker failure (#382)', connection_failure => {
    const checks = run([], { traces: { codex: { records: [rec('failure', { host: 'codex', event: 'PreToolUse', tool_name: 'Bash', connection_failure })], unreadable: 0 } } });
    expect(check(checks, 'failures').message).toContain(`connection_${connection_failure} 1`);
    expect(check(checks, 'worker').metrics).toMatchObject({ fired: 0, failed: 0 });
  });
  it('warns on failure records by category', () => {
    expect(check(run([rec('failure', { failure_category: 'preflight_conflict' })]), 'failures')).toMatchObject({ level: 'warn', message: 'failures: 1 failure records (preflight_conflict 1)' });
  });
  it('is ok without failure records', () => {
    expect(level([rec('admission_result')], 'failures')).toBe('ok');
  });
});

describe('Gate cleanup reason fixtures', () => {
  it.each(['admission_needs_context', 'admission_context_unclear', 'admission_context_low_confidence', 'route_not_fast'])('displays %s', reason => {
    const gateB = reason === 'route_not_fast';
    const c = check(run([rec(gateB ? 'pre_result' : 'admission_result', { role: 'worker', decision: { shape: 'direct', tier: 'standard', reason } })]), gateB ? 'gate_b' : 'gate_a');
    expect(c.message).toContain(reason + ' 1');
  });
  it.each(['worker_check_duplicate', 'worker_check_failed', 'worker_check_not_run', 'worker_checks_missing', 'worker_checks_unverified', 'worker_no_result', 'worker_failed', 'worker_cancelled'])('displays worker reason %s', reason => {
    const c = check(run([rec('post', { subagent_type: 'jev-gate:worker', verdict: 'incomplete', verdict_reason: reason })]), 'worker');
    expect(c.message).toContain(reason);
  });
  it('counts native cancellation separately from failure', () => {
    const c = check(run([rec('background_terminal', { status: 'cancelled', verdict_reason: 'worker_cancelled' })]), 'background');
    expect(c.level).toBe('ok'); expect(c.message).toContain('cancelled 1'); expect(c.message).toContain('worker_cancelled');
  });
});

describe('activity window edges', () => {
  // 1,000 records over an hour, a day old: each leaving the window alone rebuilt the dashboard every 3.6 s.
  it('lets records leave the 24 h window together, one step at a time', () => {
    const start = Date.parse('2026-10-21T01:00:00.000Z'), day = 86_400_000;
    const records = Array.from({ length: 1000 }, (_, i) => ({ phase: 'router', written_at: new Date(start + i * 3600).toISOString() }));
    let now = start + day, rebuilds = 0;
    while (now < start + day + 3_600_000) { const next = activityStableUntil(records, now); expect(next).toBeGreaterThan(now); now = next; rebuilds++; }
    expect(rebuilds).toBeLessThanOrEqual(3_600_000 / WINDOW_STEP_MS + 1);
    expect(activityStableUntil(records, start + day)).toBe(start + day + WINDOW_STEP_MS);
  });
  it('keeps a future record and an unfinished compaction exact', () => {
    const now = Date.parse('2026-10-21T01:00:00.000Z');
    expect(activityStableUntil([{ phase: 'router', written_at: new Date(now + 1234).toISOString() }], now)).toBe(now + 1234);
    expect(activityStableUntil([{ phase: 'mod_compact', stage: 'pre', written_at: new Date(now).toISOString() }], now)).toBe(now + 600_001);
  });
});
