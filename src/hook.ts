import { claudeAllocation } from './claude-allocation.js';
import { prepareDispatchAllocation, selectedDispatchPair, type DispatchAllocation } from './dispatch-allocation.js';
import { ISOLATION_NOTE, OWNED_AGENT_PROFILES } from './agents.js';
import type { PairOffer, PairPatch } from './router-selection.js';
import { integratedClaudePlugin } from './claude-setup.js';
import { backgroundTaskBriefs, backgroundWait, claudeTerminal, dispatchMarker, isStopNotice, killedLaunches, killedTarget, noticeClaim, taskNoticeVerdict, type NoticeBasis } from './claude-background.js';
import { observedDelegationPrices } from './delegation-prices.js';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  buildAdmissionRequest,
  buildAtomicAdmissionRequest,
  decideAdmission,
  decideAdmissionAtomic,
  delegationModel,
  delegationSaving,
  explicitlyForbidsDelegation,
  handoffBreakEven,
  handoffModel,
  type AdmissionDecision,
  type AdmissionEstimate,
  type AdmissionState,
} from './admission.js';
import {
  buildAtomicWorkerRouteRequest,
  buildWorkerRouteRequest,
  decideWorkerRoute,
  decideWorkerRouteAtomic,
  WORKER_FACT_QUESTIONS,
  type WorkerRouteDecision,
  type WorkerRouteState,
} from './allocation.js';
import {
  checkEligibility,
  dispatchBlocker,
  patchAgentInput,
  renderAdditionalContext,
  renderPreToolUseOutput,
  renderSystemMessage,
  type AgentInput,
  type Eligibility,
} from './brief.js';
import { DEFAULT_CONFIG, effectiveDepthFloor, hookDefaultMode, loadConfig, NATIVE_HOOK_TIMEOUT_MS, type Env } from './config.js';
import { readHostCompactWindow } from './host-window.js';
import { readSessionDepth, readTurnProgress, type DepthReading } from './depth.js';
import { looksSecret } from './outbound-text.js';
import {
  renderDispatchDeny,
  renderHandoff,
  renderSingleGuidance,
  renderWorkerDelivery,
  renderSingleRouteNote,
  renderRouteNote,
} from './coordinator.js';
import { callJev, MAX_REQUEST_BYTES, type JevOutcome, type JevRequest } from './jev.js';
import { pendingBackgroundPolicy, settleBackground } from './job.js';
import {
  activeWorkers,
  boundExhausted,
  REQUEST_MAX_BYTES,
  cleanupJobs,
  countAttempt,
  LOCK_DEADLINE_MS,
  newGeneration,
  own,
  readJob,
  release,
  reserve,
  sameGeneration,
  updateJob,
} from './job.js';
import { composeSingleWorkerPrompt, MAX_COMPOSED_BYTES, parseWorkerReply, reportedSingleVerdict, workerReceiptReply, SINGLE_TASK_ID } from './plan.js';
import { openTraceDir, type TraceWriter } from './trace.js';
import { appendLiveness, LIVENESS_WINDOW, readLiveness } from './liveness.js';
import { evidenceFormatOnly, readWorkerObservation, refusalReason, subagentTranscriptPath, verifyChecks } from './verify.js';
import type { BackgroundSettled, CheckVerification, CodexFailure, ConfigV5, DenyReason, ErrorCode, ExecutionShape, HookInput, JobGeneration, JobState, PlannedTask, Receipt, Reservation, RoutingMode, Tier } from './types.js';
import { agentForTier, CODEX_FAILURE_CATEGORIES, CODEX_FAILURE_STAGES, OWNED_AGENTS, TIERS } from './types.js';
import { MAX_PROMPT_BYTES } from './brief.js';
import { normalizeUsage } from './cost.js';

export const MAX_STDIN_BYTES = 256 * 1024;

export interface HookDeps {
  stdin: AsyncIterable<Uint8Array | string>;
  env: Env;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  openTrace?: typeof openTraceDir;
  /** When this hook process started, in epoch ms. The provider gets what is left of the host's hook timeout (L7). */
  startedAt?: number;
  /** Host facts supplied by an execution adapter. No policy is reimplemented here. */
  allocation?: DispatchAllocation;
  /** Observations supplied locally by the host adapter; never classifier-generated forecasts. */
  delegationPrices?: () => import('./admission.js').DelegationPrices | undefined;
  host?: {
    id: 'codex';
    config: ConfigV5;
    depth: () => DepthReading;
    compactWindow: number | null;
    observation: (agentId: string | null) => import('./verify.js').WorkerObservation | null;
    terminal?: (agentId: string) => boolean;
  };
}

/**
 * skip: nothing to do; preserve: a call was seen and left untouched; guidance/patch/deny/context: one JSON object on
 * stdout, read by the model. notice (#48 P2): one JSON object on stdout too, but a `systemMessage` the host shows the
 * user directly and never feeds into model context -- SessionStart's liveness warning is the only source of it.
 */
export type HookResult =
  | { kind: 'skip' | 'preserve'; code: ErrorCode | null; stdout: null }
  | { kind: 'guidance' | 'patch' | 'deny' | 'context' | 'notice'; code: ErrorCode | null; stdout: string };

/** #114: shown to the user (not the model) when Gate A was skipped because the session depth could not be read. */
export const DEPTH_UNKNOWN_NOTICE =
  'jev-gate: Gate A was not asked on this prompt because the session depth could not be read from the transcript (the first prompt of a session and every headless `claude -p` single turn look like this). Recorded as depth_unknown; the turn runs natively. Single-prompt automation therefore never reaches the gate.';
const CODEX_DEPTH_UNKNOWN_NOTICE =
  'jev-gate: Gate A was not asked on this prompt because native Codex token usage is unavailable. Recorded as depth_unknown; the turn runs natively. Router application is determined separately from actual model requests.';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const readAll = async (stdin: AsyncIterable<Uint8Array | string>): Promise<{ text: string } | { code: ErrorCode }> => {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stdin) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > MAX_STDIN_BYTES) return { code: 'stdin_too_large' };
      chunks.push(buf);
    }
  } catch {
    return { code: 'stdin_read_failed' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) };
  } catch {
    return { code: 'stdin_invalid_utf8' };
  }
};

const parseInput = (text: string): HookInput | { code: ErrorCode } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { code: 'stdin_invalid_json' };
  }
  if (!isRecord(parsed) || typeof parsed['hook_event_name'] !== 'string') return { code: 'stdin_invalid_json' };
  const out: HookInput = { hook_event_name: parsed['hook_event_name'] as string };
  for (const k of ['session_id', 'prompt_id', 'transcript_path', 'cwd', 'permission_mode', 'agent_id', 'agent_type', 'agent_transcript_path', 'last_assistant_message', 'prompt', 'tool_name', 'tool_use_id', 'error'] as const) {
    const v = str(parsed[k]);
    if (v !== null) out[k] = v;
  }
  if (typeof parsed['source'] === 'string' && ['user', 'sdk', 'system', 'loop_wakeup', 'schedule_wakeup', 'poll_event'].includes(parsed['source'])) out.source = parsed['source'] as NonNullable<HookInput['source']>;
  if ('tool_input' in parsed) out.tool_input = parsed['tool_input'];
  if ('tool_response' in parsed) out.tool_response = parsed['tool_response'];
  const tasks = backgroundTaskBriefs(parsed['background_tasks']);
  if (tasks !== null) out.background_tasks = tasks;
  // Host finding (v5-host-1): effort arrives as { level: "high" }, not a string; a string form is accepted too.
  const effort = parsed['effort'];
  if (typeof effort === 'string') out.effort = effort;
  else if (isRecord(effort) && typeof effort['level'] === 'string') out.effort = effort['level'];
  if (typeof parsed['is_interrupt'] === 'boolean') out.is_interrupt = parsed['is_interrupt'];
  const d = num(parsed['duration_ms']);
  if (d !== null) out.duration_ms = d;
  const f = parsed['codex_failure'];
  if (isRecord(f) && CODEX_FAILURE_CATEGORIES.some(c => c === f['category']) && CODEX_FAILURE_STAGES.some(c => c === f['stage']) && typeof f['not_executed'] === 'boolean') {
    out.codex_failure = { category: f['category'] as CodexFailure['category'], stage: f['stage'] as CodexFailure['stage'], not_executed: f['not_executed'] };
  }
  return out;
};

/** Only the documented Choice fields of the asked questions ever reach a trace; never free text from an answer. */
const whitelistAnswers = (answers: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const q of keys) {
    const a = answers[q];
    if (!isRecord(a)) {
      out[q] = null;
      continue;
    }
    const probs = isRecord(a['probabilities'])
      ? Object.fromEntries(Object.entries(a['probabilities']).filter(([, v]) => typeof v === 'number').slice(0, 8))
      : null;
    // Both atomic gates decide on `noul` and `score`, and neither is a choice, so a trace carrying only the choice
    // fields recorded the question and not the answer: the shipped Gate A was unauditable from its own observations.
    out[q] = { type: str(a['type']), choice: str(a['choice']), noul: num(a['noul']), score: num(a['score']), probabilities: probs, confidence: num(a['confidence']) };
  }
  return out;
};

const whitelistToolResponse = (r: unknown): Record<string, unknown> | null => {
  if (!isRecord(r)) return null;
  const usage = isRecord(r['usage']) ? r['usage'] : {};
  const accounting = normalizeUsage('claude', usage);
  const creation = isRecord(usage['cache_creation']) ? usage['cache_creation'] : {};
  return {
    accounting_scope: 'agent_aggregate', accounting,
    // Aggregate input cannot establish each request's price band or service tier.
    cost: { usd: null, basis: 'api_list_estimate', revision: null, reason: 'aggregate_request_prices_unknown' },
    provider_reported_cost: null, subscription_cost: 'unknown',
    status: str(r['status']),
    agentId: str(r['agentId']),
    resolvedModel: str(r['resolvedModel']),
    modelsUsed: Array.isArray(r['modelsUsed']) ? r['modelsUsed'].filter((m): m is string => typeof m === 'string').slice(0, 16) : null,
    totalDurationMs: num(r['totalDurationMs']),
    totalToolUseCount: num(r['totalToolUseCount']),
    totalTokens: num(r['totalTokens']),
    usage: {
      input_tokens: num(usage['input_tokens']),
      output_tokens: num(usage['output_tokens']),
      cache_creation_input_tokens: num(usage['cache_creation_input_tokens']),
      cache_read_input_tokens: num(usage['cache_read_input_tokens']),
      cache_creation: { ephemeral_5m_input_tokens: num(creation['ephemeral_5m_input_tokens']), ephemeral_1h_input_tokens: num(creation['ephemeral_1h_input_tokens']) },
      thinking_tokens: num(isRecord(usage['output_tokens_details']) ? usage['output_tokens_details']['thinking_tokens'] : null),
      service_tier: str(usage['service_tier']),
    },
  };
};

const summarizeToolInput = (input: unknown): Record<string, unknown> | null => {
  if (!isRecord(input)) return null;
  const prompt = str(input['prompt']);
  return {
    subagent_type: str(input['subagent_type']),
    has_model: Object.prototype.hasOwnProperty.call(input, 'model'),
    model: str(input['model']),
    run_in_background: typeof input['run_in_background'] === 'boolean' ? input['run_in_background'] : null,
    prompt_len: prompt === null ? null : prompt.length,
    prompt_sha256: prompt === null ? null : sha256(prompt),
    control_keys: Object.keys(input).filter((k) => ['resume', 'agentId', 'agent_id', 'name', 'team_name', 'isolation', 'fork'].includes(k)),
  };
};

/** The host delivers a child's final message as `content[].text`; nothing else in the response is parsed. */
const replyText = (toolResponse: unknown): string => {
  if (!isRecord(toolResponse)) return '';
  const content = toolResponse['content'];
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .map((c) => (typeof c['text'] === 'string' ? c['text'] : ''))
    .join('\n');
};

const responseStatus = (toolResponse: unknown): string | null => (isRecord(toolResponse) ? str(toolResponse['status']) : null);
const observedModel = (toolResponse: unknown): string | null => (isRecord(toolResponse) ? str(toolResponse['resolvedModel']) : null);

/**
 * #48 P0-2: what the dispatch asked for, read from the same fields doctor's `checkModelAuthority` reasons about --
 * an explicit pin if the call carried one (the model literally requested), else the owned agent's frontmatter model
 * (what the host runs an unpinned call on). `null` for a `subagent_type` this plugin does not own: there is no
 * expectation to compare against.
 */
const requestedModelFrom = (toolInput: unknown, models = DEFAULT_CONFIG.models): string | null => {
  if (!isRecord(toolInput)) return null;
  const pinned = str(toolInput['model']);
  if (pinned !== null) return pinned;
  const subagent = str(toolInput['subagent_type']);
  const owned = subagent !== null ? OWNED_AGENTS[subagent] : undefined;
  // #48 P0-2 review: a call the hook did not patch runs on the agent's frontmatter model, which gen-agents writes from
  // DEFAULT_CONFIG.models; the owner's configured table only reaches a call through a patch, which pins `model`.
  return owned ? models[owned.tier] : null;
};

const isSlashCommand = (prompt: string): boolean => prompt.trimStart().startsWith('/');

/** The worst-case route note: every tier name is short, so one bound covers whichever tier is chosen. */
const ROUTE_NOTE_MAX_BYTES = Math.max(...TIERS.flatMap((t) => [renderRouteNote(t), renderSingleRouteNote(t)].map((n) => Buffer.byteLength(n, 'utf8'))));

/** #417: a background worker's tool activity is recorded at most this often; a resume after a pause is always recorded. */
export const BACKGROUND_ACTIVITY_MS = 15_000;

/** L7: below this, a provider call cannot plausibly finish, so it is not started. */
const MIN_NETWORK_MS = 250;

/** What proved a background execution stopped: a native TaskStop, or the host's killed notice or its row (#427). */
type StopBasis = 'task_stop' | 'killed_notice' | 'notice_row';

/**
 * Event dispatch (V5). UserPromptSubmit: Gate A and the job generation. PreToolUse: owned dispatch validation,
 * reservation and Gate B. PostToolUse: receipts, decided by code alone (T11). Stop: terminal outcome.
 * Exit code is always 0; a failure anywhere leaves the host's native behavior untouched.
 */
export const runHook = async (deps: HookDeps): Promise<HookResult> => {
  const startedAt = deps.startedAt ?? Date.now();
  const skip = (code: ErrorCode | null = null): HookResult => ({ kind: 'skip', code, stdout: null });
  const preserve = (code: ErrorCode | null): HookResult => ({ kind: 'preserve', code, stdout: null });

  const read = await readAll(deps.stdin);
  if ('code' in read) return skip(read.code);
  const input = parseInput(read.text);
  if ('code' in input) return skip(input.code);
  const isAgentPre = input.hook_event_name === 'PreToolUse' && input.tool_name === 'Agent';

  if (deps.env['JEV_GATE_MODE'] === 'off') return isAgentPre ? preserve('mode_off') : skip('mode_off');
  const loaded = deps.host ? { ok: true as const, config: deps.host.config, source: 'host' } : loadConfig(deps.env, undefined, hookDefaultMode(deps.env));
  if (!loaded.ok) return isAgentPre ? preserve('config_invalid') : skip('config_invalid');
  if (loaded.config.mode === 'off') return isAgentPre ? preserve('mode_off') : skip('mode_off');
  const config: ConfigV5 = loaded.config;
  const requestedModelFor = (tool: unknown): string | null => requestedModelFrom(tool, deps.host ? config.models : DEFAULT_CONFIG.models);
  const allocation = deps.allocation ?? (!deps.host ? claudeAllocation(deps.env) : undefined);
  const allocationActive = !!allocation && (!!deps.allocation || integratedClaudePlugin(deps.env));
  let allocationOffer: PairOffer | null = null;
  let allocationPatch: PairPatch | null = null;
  const rawMode = config.mode;
  if (rawMode === 'off') return isAgentPre ? preserve('mode_off') : skip('mode_off');
  let trace: TraceWriter | null = null;
  let traceError: string | null = null;
  const traceDir = deps.env['JEV_GATE_TRACE_DIR'];
  if (traceDir) {
    const opened = (deps.openTrace ?? openTraceDir)(traceDir, deps.env);
    if (opened.ok) { const writer = opened.writer; trace = { write: (phase, data) => { try { return writer.write(phase, data); } catch { return { ok: false, error: 'recording_failed' }; } } }; }
    else traceError = opened.error;
  }
  const caller = { agent_id: input.agent_id ?? null, agent_type: input.agent_type ?? null };
  const base: Record<string, unknown> = {
    ...(deps.host ? { host: deps.host.id } : {}),
    session_id: input.session_id ?? null,
    prompt_id: input.prompt_id ?? null,
    caller,
    tool_use_id: input.tool_use_id ?? null,
    mode: rawMode,
    worker_isolation: config.workerIsolation,
  };
  const apiKey = deps.env['TYPESAFE_API_KEY'];

  const emitContext = (event: 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse', text: string, code: ErrorCode | null, notice: string | null = null): HookResult => {
    const stdout = renderAdditionalContext(event, text, notice);
    if (stdout === null) return skip('output_too_large');
    return { kind: event === 'UserPromptSubmit' ? 'guidance' : 'context', code, stdout };
  };

  const emitDeny = (reason: DenyReason, text: string): HookResult => {
    const stdout = renderPreToolUseOutput({ kind: 'deny', reason: text });
    if (stdout === null) return skip('output_too_large');
    trace?.write('dispatch_denied', { ...base, reason, tool_name: input.tool_name ?? null });
    return { kind: 'deny', code: reason, stdout };
  };

  const emitPatch = (original: AgentInput, patch: Parameters<typeof patchAgentInput>[1], code: ErrorCode | null): HookResult => {
    const selectedModel = allocationPatch && allocationOffer ? allocationPatch.model ?? allocationOffer.baseline.model : patch.model;
    const toolModel = selectedModel === undefined ? undefined : allocation?.toolModel ? allocation.toolModel(selectedModel) : selectedModel;
    const { model: _model, ...rest } = patch;
    const applied = patchAgentInput(original, { ...rest, ...(toolModel ? { model: toolModel } : {}) });
    // Keep the actual ID for agent.spawn; putting it into Claude's Agent.model fails before that hook can run.
    const pairModel = allocationPatch && allocationOffer ? selectedModel :
      selectedModel !== undefined && toolModel !== null && selectedModel !== toolModel ? allocation?.canonical?.(selectedModel) ?? selectedModel : undefined;
    if (pairModel !== undefined && input.session_id && input.tool_use_id) {
      let owner = false;
      const saved = updateJob(deps.env, input.session_id, prev => {
        const r = prev ? own(prev.current.active, input.tool_use_id!) : undefined;
        if (!prev || !r) return null;
        owner = true;
        return { ...prev, current: { ...prev.current, active: { ...prev.current.active, [input.tool_use_id!]: { ...r, allocation_pair: {
          model: pairModel, effort_edit: allocationPatch?.effortEdit ?? { kind: 'keep' },
        } } } } };
      });
      if (owner && !saved.ok) return emitDeny('dispatch_ineligible', 'Allocation ownership could not be committed. No worker started; continue in the main session.');
    }
    const stdout = renderPreToolUseOutput({ kind: 'update', updatedInput: applied });
    if (stdout === null) return preserve('output_too_large');
    return { kind: 'patch', code, stdout };
  };

  /** One attempt, intent before the request, result after it. Optional recording failures do not block the call. */
  const callGate = async <S, Q>(
    request: JevRequest<S, Q>,
    intentPhase: 'admission_intent' | 'pre_intent',
    resultPhase: 'admission_result' | 'pre_result',
    intent: Record<string, unknown>,
    questionKeys: readonly string[],
    /** Applies the gate's policy and returns the closed decision fields to record (JG5-06 accounting). */
    decide: (outcome: JevOutcome) => Record<string, unknown>,
    /** L7: the epoch ms by which the call must have returned. The deadline is what is left then, not a fresh budget. */
    mustReturnBy?: number,
    currentAdmission?: () => boolean,
  ): Promise<{ outcome: JevOutcome } | { blocked: ErrorCode }> => {
    let sentRequest: JevRequest<unknown, unknown> = request;
    if (allocation && allocationActive && intentPhase === 'pre_intent' && intent['role'] === 'worker' && isRecord(input.tool_input)) {
      const model = requestedModelFor(input.tool_input);
      const profile = OWNED_AGENT_PROFILES.find(p => p.name === (input.tool_input as AgentInput)['subagent_type']);
      const ownerState = input.session_id ? readJob(deps.env, input.session_id) : null;
      const reservation = ownerState?.ok ? own(ownerState.value?.current.active ?? {}, input.tool_use_id ?? '') : undefined;
      // A retry of the same task is a fresh dispatch one role above the attempt that failed, never a transcript handoff.
      const failed = reservation && reservation.attempt > 1 && ownerState?.ok ? ownerState.value?.current.receipts.filter(r => r.task_id === reservation.task_id && r.attempt === reservation.attempt - 1).at(-1) : undefined;
      if (model) {
        allocationOffer = prepareDispatchAllocation(allocation, model, profile?.effort ?? null, !!reservation, config.routeConfidenceFloor, failed?.requested_model ?? undefined);
        if (allocationOffer) { sentRequest = { ...request, questions: { ...(request.questions as object), ...allocationOffer.questions } }; questionKeys = Object.keys(sentRequest.questions as object); }
      }
    }
    const requestBytes = Buffer.byteLength(JSON.stringify(sentRequest), 'utf8');
    // B2/T7: one id per gate call, written to both records, so accounting joins an intent to its own result. Gate A
    // has no tool_use_id and `invocation_id` is per record, so neither of those can carry the pairing.
    const requestId = randomUUID();
    if (requestBytes > MAX_REQUEST_BYTES) {
      trace?.write(resultPhase, { ...base, ...intent, request_id: requestId, attempted: false, known_not_sent: true, skip_code: 'request_too_large', request_bytes: requestBytes });
      return { blocked: 'request_too_large' };
    }
    if (deps.signal?.aborted || currentAdmission && !currentAdmission()) return { blocked: 'aborted' };
    // The floor guards only what the hook timeout leaves. A configured deadline passed validation and is the
    // operator's to set, however short.
    const hookLeft = (): number => (mustReturnBy === undefined ? Infinity : mustReturnBy - Date.now());
    const exhausted = (): { blocked: ErrorCode } => {
      trace?.write(resultPhase, { ...base, ...intent, request_id: requestId, attempted: false, known_not_sent: true, skip_code: 'deadline_exhausted', request_bytes: requestBytes });
      return { blocked: 'deadline_exhausted' };
    };
    if (hookLeft() < MIN_NETWORK_MS) return exhausted();
    try { trace?.write(intentPhase, { ...base, ...intent, request_id: requestId, request_bytes: requestBytes }); } catch { /* Recording is optional. */ }
    // Measured again after the intent write: that write is local work the budget has already paid for.
    const left = hookLeft();
    if (deps.signal?.aborted || currentAdmission && !currentAdmission()) return { blocked: 'aborted' };
    if (left < MIN_NETWORK_MS) return exhausted();
    const deadlineMs = Math.min(config.requestDeadlineMs, left);
    let outcome = await callJev(sentRequest, {
      apiKey: apiKey as string,
      deadlineMs,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    if (allocationOffer && outcome.ok && outcome.response.model !== sentRequest.model) outcome = {
      ok: false, code: 'response_invalid', status: outcome.status, durationMs: outcome.durationMs, requestBytes: outcome.requestBytes,
      model: outcome.response.model, usage: outcome.response.usage,
    };
    // Timers can be queued behind body decoding or local work. The clock and caller cancellation own admission.
    if (allocationOffer && outcome.ok && !deps.signal?.aborted && hookLeft() > 0) allocationPatch = selectedDispatchPair(allocationOffer, outcome.response.answers);
    const admissionExpired = intentPhase === 'admission_intent' && (deps.signal?.aborted || hookLeft() <= 0);
    const decided = admissionExpired
      ? { forced: false, decision: { shape: 'direct', decided: false, reason: deps.signal?.aborted ? 'aborted' : 'deadline_exhausted', changed_default: false } }
      : decide(outcome);
    trace?.write(resultPhase, {
      ...base,
      ...intent,
      request_id: requestId,
      attempted: true,
      http: { status: outcome.status, code: outcome.ok ? null : outcome.code, duration_ms: outcome.durationMs, request_bytes: requestBytes },
      // JGL-05: a rejected or unusable answer does not erase the usage that parsed beside it. Absent stays unknown.
      jev: outcome.ok
        ? { model: outcome.response.model, usage: outcome.response.usage, response_bytes: outcome.response.bytes }
        : { model: outcome.model ?? null, usage: outcome.usage ?? null, response_bytes: null },
      answers: outcome.ok ? whitelistAnswers(outcome.response.answers, questionKeys) : null,
      ...decided,
      ...(allocationOffer ? { allocation: { baseline_model: allocationOffer.baseline.model, baseline_effort: allocationOffer.baseline.effort, offered_count: allocationOffer.candidates.length, model_asked: allocationOffer.modelAsked, effort_asked: allocationOffer.effortQuestions.size > 0, selected_model: allocationPatch?.model ?? allocationOffer.baseline.model, effort_edit: allocationPatch?.effortEdit ?? { kind: 'keep' } } } : {}),
    });
    return admissionExpired ? { blocked: deps.signal?.aborted ? 'aborted' : 'deadline_exhausted' } : { outcome };
  };

  /** Read once: both the background path and Gate A ask it, and an older payload pays a transcript scan for it. */
  let taskNotice: { notice: boolean; basis: NoticeBasis } | undefined;
  const noticeVerdict = (): { notice: boolean; basis: NoticeBasis } => {
    const verdict = taskNoticeVerdict(input);
    const claim = noticeClaim(input.prompt ?? '');
    if (verdict.basis !== 'unproven' || verdict.delivered || !input.session_id || claim === null) return { notice: verdict.notice, basis: verdict.basis };
    // #281: before its row is written a notice is the host's only as exactly one envelope naming a launch receipt of this
    // session or an execution a native TaskStop here ended, and only once: the claim is taken under the lock, so a later
    // copy is a person's. 2.1.304 names no author until the row, so a person pasting such an envelope, with IDs only this
    // session shows, skips Gate A for that one input; it gains no permission or tool, and the host's notice after it is a person's.
    let taken = null as NoticeBasis | null;
    const saved = updateJob(deps.env, input.session_id, prev => {
      if (!prev) return null;
      const claims = [...new Set([prev.current, ...prev.history].flatMap(gen => gen.notices_taken ?? []))];
      // Never forget a consumed claim to make room: at capacity, unproven envelopes take the human/native path.
      if (claims.includes(claim) || claims.length >= 256) return null;
      const stopped = [prev.current, ...prev.history].some(gen => gen.background_stopped?.some(stop => isStopNotice(input.prompt ?? '', stop)));
      if (!stopped && !verdict.launched) return null;
      taken = stopped ? 'task_stop' : 'launch_receipt';
      return { ...prev, current: { ...prev.current, notices_taken: [...claims, claim] } };
    });
    // Only a committed claim is taken: an unsaved one would let the next copy skip Gate A too.
    return saved.ok && taken ? { notice: true, basis: taken } : { notice: false, basis: 'unproven' };
  };
  const isTaskNotice = (): boolean => (taskNotice ??= noticeVerdict()).notice;
  /** #281: every Gate A record says whether the prompt was taken as a person's and why, so notice inflow is countable. */
  const humanInput = (): { human_input: { verdict: 'human' | 'task_notification'; basis: NoticeBasis } } =>
    ({ human_input: { verdict: isTaskNotice() ? 'task_notification' : 'human', basis: taskNotice!.basis } });
  /**
   * The host re-sends the running turn's prompt_id with every prompt it delivers inside that turn: a person's queued
   * message and, in Code Mode, each script result (2.1.327). Gate A judged that turn once, at its first prompt, and a new
   * generation there would retire the turn's own job and its handoff claim, so such a delivery is not a boundary and
   * asks nothing. A background job answers a later prompt under `interactive_prompt_id`, and that turn is the same. A
   * host notice keeps its own path.
   */
  let midTurn: boolean | undefined;
  const sameTurn = (): boolean => midTurn ??= (() => {
    if (!input.session_id || !input.prompt_id || isTaskNotice()) return false;
    const state = readJob(deps.env, input.session_id);
    const current = state.ok ? state.value?.current : null;
    return !!current && (current.prompt_id === input.prompt_id || current.interactive_prompt_id === input.prompt_id);
  })();

  const interactivePrompt = (): HookResult | null => {
    if (caller.agent_id || caller.agent_type || !input.session_id || !input.prompt_id) return null;
    let gen: JobGeneration | null = null;
    const notification = isTaskNotice();
    const deliveredAt = new Date().toISOString();
    let delivered = false;
    const written = updateJob(deps.env, input.session_id, prev => {
      if (!prev || !prev.current.background_job || prev.current.outcome !== null && !notification) return null;
      const current = prev.current;
      const idle = Object.keys(current.active).length === 0;
      const result = createHash('sha256').update(JSON.stringify([current.receipts.length, null, current.background_context ?? ''])).digest('hex');
      // Repeated notifications are not new work. An ordinary prompt after delivery resumes Gate A/A2.
      if (idle && current.background_delivery?.result === result) { delivered = notification; return null; }
      gen = prev.current;
      return { ...prev, current: { ...current, interactive_prompt_id: input.prompt_id!, ...(idle ? { background_delivery: { result, prompt_id: input.prompt_id!, stalled_since: current.background_idle_since ?? deliveredAt } } : {}) } };
    });
    if (written.ok && delivered) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: false, reason: 'task_notification', changed_default: false } });
      return skip();
    }
    if (!written.ok || gen === null) return null;
    const current: JobGeneration = gen;
    const active = Object.keys(current.active).length;
    trace?.write('background_conversation', { ...base, ...humanInput(), active, execution_prompt_id: current.prompt_id });
    if (!active && current.outcome === null) trace?.write('background_policy_delivery', { ...base, ...humanInput(), execution_prompt_id: current.prompt_id, reason: 'policy_delivered_no_active_execution', stalled_since: current.background_idle_since ?? deliveredAt, stalled_since_basis: current.background_idle_since ? 'reservation_release' : 'first_policy_delivery', admission_blocked: false });
    if (current.outcome !== null) return emitContext('UserPromptSubmit', `Jev Gate: this background completion notice does not start or replace a job. The original job's recorded outcome is ${current.outcome}; use its stored policy result below. A notification is not new work or acceptance.\n${current.background_context ?? ''}`, null);
    return emitContext('UserPromptSubmit', `Jev Gate: answer the user's new message in the main session. The original background job and its contracts remain current; this message does not cancel or replace them. ${active ? `${active} owned execution(s) still have no terminal result. Do not wait synchronously, duplicate their work, or edit their files. Continue answering questions here; native permissions and explicit user cancellation remain authoritative.` : 'The previous execution has ended; use the policy result below before continuing the original job.'}\n${current.background_context ?? ''}`, null);
  };

  const allocationPre = (result: HookResult): HookResult => {
    if (!allocation || input.tool_name !== 'Agent' || !isRecord(input.tool_input) || !input.session_id || !input.tool_use_id || ['deny', 'skip'].includes(result.kind)) return result;
    if (result.kind === 'preserve' && allocationPatch && allocationOffer) result = emitPatch(input.tool_input, {}, result.code);
    const agent = input.tool_input['subagent_type'];
    if (typeof agent !== 'string' || !(agent in OWNED_AGENTS)) return result;
    const applied = result.stdout && result.kind === 'patch' ? JSON.parse(result.stdout)?.hookSpecificOutput?.updatedInput : input.tool_input;
    const model = allocationPatch && allocationOffer ? allocationPatch.model ?? allocationOffer.baseline.model : isRecord(applied) ? requestedModelFor(applied) : null;
    if (!model || allocation.allowed(model)) return result;
    const saved = updateJob(deps.env, input.session_id, prev => {
      if (!prev || prev.current.prompt_id !== input.prompt_id) return null;
      const r = own(prev.current.active, input.tool_use_id!);
      // This exact pre-dispatch boundary has not started a native child; never release older executions.
      if (r?.codex_execution || r?.background_execution) return null;
      return { ...prev, current: { ...release(prev.current, input.tool_use_id!), root_fallback: true, root_fallback_reason: 'delivery_failed', background_context: 'No eligible automatic child model. Continue the work in the main session; no child started.' } };
    });
    return emitDeny('dispatch_ineligible', saved.ok ? 'No eligible automatic child model. Continue in the main session; no child started.' : 'No child started. Ownership cleanup could not be committed; retry before continuing.');
  };
  const backgroundPre = (result: HookResult): HookResult => {
    if (deps.host || deps.env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] === '1' || (result.kind !== 'patch' && result.kind !== 'preserve') || !input.session_id || !input.tool_use_id || !isRecord(input.tool_input)) return result;
    const state = readJob(deps.env, input.session_id);
    const gen = state.ok ? state.value?.current : null;
    const r = gen ? own(gen.active, input.tool_use_id) : undefined;
    if (!gen || !r) return result;
    const patched = result.kind === 'patch' && result.stdout ? JSON.parse(result.stdout)?.hookSpecificOutput?.updatedInput : input.tool_input;
    if (!isRecord(patched) || typeof patched['prompt'] !== 'string' || typeof patched['subagent_type'] !== 'string') return result;
    const token = randomUUID();
    const prompt = patched['prompt'] + dispatchMarker(token);
    const stdout = renderPreToolUseOutput({ kind: 'update', updatedInput: { ...patched, prompt, run_in_background: true } });
    if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES || stdout === null) {
      updateJob(deps.env, input.session_id, prev => prev && sameGeneration(prev.current, gen) ? { ...prev, current: release(prev.current, input.tool_use_id!) } : null);
      return emitDeny('dispatch_ineligible', 'Background dispatch identity exceeds the prompt size bound; no worker started.');
    }
    let registered = false;
    const saved = updateJob(deps.env, input.session_id, prev => {
      const owner = prev && sameGeneration(prev.current, gen) ? own(prev.current.active, input.tool_use_id!) : undefined;
      if (!prev || !owner) return null;
      registered = true;
      return { ...prev, current: { ...pendingBackgroundPolicy(prev.current), background_job: true, active: { ...prev.current.active, [input.tool_use_id!]: { ...owner, background_execution: { token, agent_id: null, subagent_type: String(patched['subagent_type']), resolved_model: null } } } } };
    });
    if (!saved.ok || !registered) return emitDeny('dispatch_ineligible', 'Background execution reservation unavailable; no worker started.');
    trace?.write('background_dispatch', { ...base, execution_prompt_id: gen.prompt_id, role: r.role, task_id: r.task_id, subagent_type: agentForTier(r.role, r.tier ?? 'standard') });
    return { kind: 'patch', code: result.code, stdout };
  };

  const backgroundLaunch = (): HookResult | null => {
    if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== 'Agent' || !input.session_id || !input.tool_use_id || !isRecord(input.tool_response) || responseStatus(input.tool_response) !== 'async_launched') return null;
    const agentId = str(input.tool_response['agentId']);
    if (!agentId || !/^[A-Za-z0-9_-]{1,64}$/.test(agentId)) return skip();
    const state = readJob(deps.env, input.session_id);
    if (!state.ok || !state.value || ![state.value.current, ...state.value.history].some(g => own(g.active, input.tool_use_id!)?.background_execution)) return null;
    let executionPrompt: string | null = null;
    let requestedModel = requestedModelFor(input.tool_input);
    updateJob(deps.env, input.session_id, prev => {
      if (!prev) return null;
      const change = (gen: JobGeneration): JobGeneration => {
        const r = own(gen.active, input.tool_use_id!); if (!r?.background_execution || r.background_execution.agent_id && r.background_execution.agent_id !== agentId) return gen;
        executionPrompt = gen.prompt_id;
        requestedModel = r.allocation_pair?.model ?? requestedModel;
        return { ...gen, active: { ...gen.active, [input.tool_use_id!]: { ...r, background_execution: { ...r.background_execution, agent_id: agentId, resolved_model: observedModel(input.tool_response) } } } };
      };
      return { ...prev, current: change(prev.current), history: prev.history.map(change) };
    });
    trace?.write('background_launch', { ...base, execution_prompt_id: executionPrompt, agent_id: agentId, requested_model: requestedModel, status: 'running', resolved_model: observedModel(input.tool_response) });
    return skip();
  };

  const backgroundResult = async (owner: { gen: JobGeneration; id: string; r: Reservation }, observed: { completed: boolean; cancelled?: boolean; text: string; model: string | null }, agentId: string, stopBasis?: StopBasis): Promise<HookResult> => {
    const sessionId = input.session_id!;
    const status = observed.cancelled ? 'cancelled' : observed.completed ? 'completed' : 'failed';
    const verdict_reason = observed.cancelled ? 'worker_cancelled' : observed.completed ? null : 'worker_failed';
    const state = readJob(deps.env, sessionId);
    if (!state.ok || !state.value) return skip('no_state');
    const settled: BackgroundSettled = { agent_id: agentId, tool_use_id: owner.id, task_id: owner.r.task_id, status, at: new Date().toISOString() };
    if (!sameGeneration(owner.gen, state.value.current)) {
      updateJob(deps.env, sessionId, prev => prev ? { ...prev, history: prev.history.map(g => {
        const r = own(g.active, owner.id);
        if (!sameGeneration(g, owner.gen) || !r?.background_execution || r.background_execution.token !== owner.r.background_execution?.token) return g;
        const receipt: Receipt = { task_id: r.task_id ?? '', contract_hash: r.contract_hash ?? '', rev: r.rev ?? 0, attempt: r.attempt, tool_use_id: owner.id,
          provenance: 'worker_reported', reply: null, verdict: 'unknown', verdict_reason: 'generation_changed',
          requested_model: r.allocation_pair?.model ?? null, observed_model: observed.model, root_effort: null, recorded_at: new Date().toISOString() };
        return settleBackground({ ...release(g, owner.id), receipts: [...g.receipts, receipt] }, settled);
      }) } : null);
      trace?.write('background_terminal', { ...base, execution_prompt_id: owner.gen.prompt_id, tool_use_id: owner.id, agent_id: agentId, orphaned: true, accepted: false, status, verdict_reason, ...(stopBasis ? { stop_basis: stopBasis } : {}) });
      return skip();
    }
    const event: HookInput = { hook_event_name: 'PostToolUse', session_id: sessionId, ...(owner.gen.prompt_id === null ? {} : { prompt_id: owner.gen.prompt_id }), ...(input.transcript_path ? { transcript_path: input.transcript_path } : {}), ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      tool_name: 'Agent', tool_use_id: owner.id, tool_input: { subagent_type: owner.r.background_execution!.subagent_type },
      tool_response: { status, agentId, resolvedModel: observed.model, content: [{ type: 'text', text: observed.text }] } };
    const result = await runHook({ ...deps, stdin: (async function* () { yield JSON.stringify(event); })() });
    const context = result.stdout ? JSON.parse(result.stdout)?.hookSpecificOutput?.additionalContext : null;
    // #416: the verdict is final for this execution; a later resume or stop of it is recorded against this entry.
    updateJob(deps.env, sessionId, prev => {
      if (!prev || !sameGeneration(prev.current, owner.gen)) return null;
      let current = typeof context === 'string' ? { ...pendingBackgroundPolicy(prev.current), background_context: context } : prev.current;
      if (own(current.active, owner.id)?.background_execution?.token !== owner.r.background_execution?.token) current = settleBackground(current, settled);
      return current === prev.current ? null : { ...prev, current };
    });
    trace?.write('background_terminal', { ...base, execution_prompt_id: owner.gen.prompt_id, tool_use_id: owner.id, agent_id: agentId, task_id: owner.r.task_id, status, verdict_reason, ...(stopBasis ? { stop_basis: stopBasis } : {}) });
    return skip();
  };

  const backgroundStop = async (): Promise<HookResult> => {
    if (!input.session_id || !input.agent_id) return skip('missing_ids');
    // Claude can fire SubagentStop before its buffered final assistant row reaches
    // disk. Wait briefly for the exact native message; never accept the hook text
    // alone or substitute the preceding tool-use row as terminal evidence.
    let observed = claudeTerminal(input);
    for (let retry = 0; !observed && retry < 8; retry++) {
      if (deps.signal?.aborted) return skip('aborted');
      await new Promise(resolve => setTimeout(resolve, 50));
      observed = claudeTerminal(input);
    }
    const state = readJob(deps.env, input.session_id);
    if (!state.ok || !state.value) return skip('no_state');
    const found = [state.value.current, ...state.value.history].flatMap(gen => Object.entries(gen.active).flatMap(([id, r]) => r.background_execution && (r.background_execution.agent_id === input.agent_id || observed?.token === r.background_execution.token) ? [{ gen, id, r }] : []));
    if (found.length !== 1) {
      // #416: a turn that ends after its execution's verdict means the worker ran again without the gate.
      if (!found.length && observed?.at) resumedAfterTerminal(state.value, input.agent_id, observed.at, null);
      return skip();
    }
    const owner = found[0]!; const execution = owner.r.background_execution;
    if (!execution || execution.subagent_type !== input.agent_type || !observed || execution.agent_id !== null && execution.agent_id !== input.agent_id) return skip();
    // #416: a turn that ends while the worker's own background work runs is a pause. The host wakes the worker when that
    // work ends; the reservation, its write protection and the pending verdict stay, and nothing is said to the child.
    const wait = observed.completed ? backgroundWait(input, observed.text) : null;
    if (wait) {
      const at = new Date().toISOString();
      let paused = false;
      updateJob(deps.env, input.session_id, prev => {
        if (!prev) return null;
        const change = (gen: JobGeneration): JobGeneration => {
          const r = sameGeneration(gen, owner.gen) ? own(gen.active, owner.id) : undefined;
          if (!r?.background_execution || r.background_execution.token !== execution.token) return gen;
          paused = true;
          return { ...gen, active: { ...gen.active, [owner.id]: { ...r, background_wait: { at, tasks: wait.tasks } } } };
        };
        const current = change(prev.current), history = prev.history.map(change);
        return paused ? { ...prev, current, history } : null;
      });
      if (paused) {
        trace?.write('background_paused', { ...base, execution_prompt_id: owner.gen.prompt_id, tool_use_id: owner.id, task_id: owner.r.task_id, agent_id: input.agent_id, basis: wait.basis, tasks: wait.tasks });
        return skip();
      }
    }
    // SubagentStop context goes to the child. Root receives stored policy guidance on its native completion turn.
    return backgroundResult(owner, observed, input.agent_id);
  };

  /**
   * #416: activity of a worker whose execution already has its verdict: it was woken after that verdict and now runs
   * without reservation or verdict. Recorded once per execution; `after` is the time the activity must follow.
   */
  const resumedAfterTerminal = (state: JobState, agentId: string, after: string | null, tool: string | null): void => {
    const sessionId = input.session_id;
    if (!sessionId) return;
    const hit = [state.current, ...state.history].flatMap(gen => (gen.background_settled ?? []).filter(s => s.agent_id === agentId && !s.resumed && (after === null || after > s.at)).map(s => ({ gen, s })));
    if (hit.length !== 1) return;
    const { gen, s } = hit[0]!;
    let marked = false;
    updateJob(deps.env, sessionId, prev => {
      if (!prev) return null;
      const mark = (g: JobGeneration): JobGeneration => {
        if (!sameGeneration(g, gen) || !g.background_settled?.some(e => e.agent_id === agentId && e.at === s.at && !e.resumed)) return g;
        marked = true;
        return { ...g, background_settled: g.background_settled.map(e => e.agent_id === agentId && e.at === s.at ? { ...e, resumed: true as const } : e) };
      };
      const current = mark(prev.current), history = prev.history.map(mark);
      return marked ? { ...prev, current, history } : null;
    });
    if (marked) trace?.write('background_resumed_after_terminal', { ...base, execution_prompt_id: gen.prompt_id, tool_use_id: s.tool_use_id, task_id: s.task_id, agent_id: agentId, terminal_status: s.status, terminal_at: s.at, ...(tool ? { tool_name: tool } : {}) });
  };

  /**
   * #417: what a background worker is doing, from its own tool calls. The first call after a pause clears the pause and
   * is always recorded; otherwise at most one record per BACKGROUND_ACTIVITY_MS, with the tool name only, never its input.
   */
  const backgroundActivity = (): void => {
    const agentId = caller.agent_id, sessionId = input.session_id;
    if (input.hook_event_name !== 'PreToolUse' || deps.host || !agentId || !sessionId) return;
    const state = readJob(deps.env, sessionId);
    if (!state.ok || !state.value) return;
    const tool = typeof input.tool_name === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(input.tool_name) ? input.tool_name : null;
    const found = [state.value.current, ...state.value.history].flatMap(gen => Object.entries(gen.active).flatMap(([id, r]) => r.background_execution?.agent_id === agentId ? [{ gen, id, r }] : []));
    if (!found.length) { resumedAfterTerminal(state.value, agentId, null, tool); return; }
    if (found.length !== 1) return;
    const { gen, id, r } = found[0]!;
    const now = new Date(), due = (seen: string | undefined) => !seen || now.getTime() - Date.parse(seen) >= BACKGROUND_ACTIVITY_MS;
    if (!r.background_wait && !due(r.background_seen)) return;
    let wait: Reservation['background_wait'] | null = null, wrote = false;
    updateJob(deps.env, sessionId, prev => {
      if (!prev) return null;
      const change = (g: JobGeneration): JobGeneration => {
        const cur = sameGeneration(g, gen) ? own(g.active, id) : undefined;
        if (!cur?.background_execution || cur.background_execution.token !== r.background_execution!.token || !cur.background_wait && !due(cur.background_seen)) return g;
        const { background_wait: paused, ...rest } = cur;
        wait = paused ?? null; wrote = true;
        return { ...g, active: { ...g.active, [id]: { ...rest, background_seen: now.toISOString() } } };
      };
      const current = change(prev.current), history = prev.history.map(change);
      return wrote ? { ...prev, current, history } : null;
    });
    if (!wrote) return;
    const resumed = wait as Reservation['background_wait'] | null;
    trace?.write('background_activity', { ...base, execution_prompt_id: gen.prompt_id, tool_use_id: id, task_id: r.task_id, agent_id: agentId, ...(tool ? { tool_name: tool } : {}), ...(resumed ? { resumed: true, paused_at: resumed.at } : {}) });
  };

  const backgroundCancel = async (): Promise<HookResult> => {
    const response = isRecord(input.tool_response) ? input.tool_response : null;
    const taskId = response?.['task_id'];
    if (!input.session_id || typeof taskId !== 'string' || response?.['task_type'] !== 'local_agent' || typeof response['message'] !== 'string' || !response['message'].startsWith(`Successfully stopped task: ${taskId} (`) || !isRecord(input.tool_input) || input.tool_input['task_id'] !== taskId) return skip();
    return stopExecution(taskId, null, 'task_stop');
  };

  /**
   * A background execution the host stopped. Its SubagentStop reports no end, so the stop is the end: a native TaskStop
   * here (`task_stop`, naming only the task), or, for a worker stopped outside this session's tools such as on screen
   * (#427), the host's killed notice once proven the host's (`killed_notice`) or its host row in the transcript
   * (`notice_row`). A notice names the launching call as well, and only that launch is stopped.
   */
  const stopExecution = async (taskId: string, toolUseId: string | null, basis: StopBasis): Promise<HookResult> => {
    const sessionId = input.session_id!;
    const state = readJob(deps.env, sessionId);
    if (!state.ok || !state.value) return skip('no_state');
    const owners = [state.value.current, ...state.value.history].flatMap(gen => Object.entries(gen.active).flatMap(([id, r]) => r.background_execution?.agent_id === taskId && (toolUseId === null || id === toolUseId) ? [{ gen, id, r }] : []));
    if (!owners.length) return cancelAfterTerminal(state.value, taskId, toolUseId);
    if (owners.length !== 1) return skip();
    const owner = owners[0]!;
    const result = await backgroundResult(owner, { completed: false, cancelled: true, text: '', model: owner.r.background_execution!.resolved_model }, taskId, basis);
    // After a TaskStop the host queues a killed notice for this execution; its record lets that notice settle here, not open a new job.
    const stop = { agent_id: taskId, tool_use_id: owner.id };
    const mark = (gen: JobGeneration): JobGeneration => sameGeneration(gen, owner.gen) ? { ...gen, background_stopped: [...(gen.background_stopped ?? []), stop] } : gen;
    updateJob(deps.env, sessionId, prev => prev ? { ...prev, current: { ...mark(prev.current), ...(sameGeneration(prev.current, owner.gen) && Object.keys(prev.current.active).length === 0 ? { outcome: 'incomplete' as const } : {}) }, history: prev.history.map(mark) } : null);
    return result;
  };

  /**
   * #416: a stop of a worker whose execution already has its verdict (a native TaskStop, or #427 the killed notice of a
   * stop on screen). The verdict stands; the stop is recorded, and the host's killed notice for it is settled here rather
   * than taken as a person's prompt.
   */
  const cancelAfterTerminal = (state: JobState, taskId: string, toolUseId: string | null): HookResult => {
    const sessionId = input.session_id!;
    // A notice for a launch a stop already ended is that stop's own notice, not a second stop.
    const hit = [state.current, ...state.history].flatMap(gen => (gen.background_settled ?? []).filter(s => s.agent_id === taskId && (toolUseId === null || s.tool_use_id === toolUseId && s.status !== 'cancelled') && !s.stopped).map(s => ({ gen, s })));
    if (hit.length !== 1) return skip();
    const { gen, s } = hit[0]!;
    let marked = false;
    updateJob(deps.env, sessionId, prev => {
      if (!prev) return null;
      const mark = (g: JobGeneration): JobGeneration => {
        if (!sameGeneration(g, gen) || !g.background_settled?.some(e => e.agent_id === taskId && e.at === s.at && !e.stopped)) return g;
        marked = true;
        return { ...g, background_settled: g.background_settled.map(e => e.agent_id === taskId && e.at === s.at ? { ...e, stopped: true as const } : e),
          background_stopped: [...(g.background_stopped ?? []), { agent_id: taskId, tool_use_id: s.tool_use_id }] };
      };
      const current = mark(prev.current), history = prev.history.map(mark);
      return marked ? { ...prev, current, history } : null;
    });
    if (marked) trace?.write('background_cancel_after_terminal', { ...base, execution_prompt_id: gen.prompt_id, tool_use_id: s.tool_use_id, task_id: s.task_id, agent_id: taskId, terminal_status: s.status, terminal_at: s.at, resumed: s.resumed === true });
    return skip();
  };

  // #427: a worker stopped on screen ends with no SubagentStop and no TaskStop; the host's killed notice row is its end.
  // Read at the root's prompt, Stop and Agent calls -- the boundaries a stale reservation blocks -- not at every tool call.
  if (input.session_id && input.transcript_path && !caller.agent_id && !caller.agent_type && !deps.host &&
      (input.hook_event_name === 'UserPromptSubmit' || input.hook_event_name === 'Stop' || input.hook_event_name === 'PreToolUse' && input.tool_name === 'Agent')) {
    const state = readJob(deps.env, input.session_id);
    const launches = state.ok && state.value ? [state.value.current, ...state.value.history].flatMap(gen => Object.entries(gen.active).flatMap(([id, r]) => r.background_execution?.agent_id ? [{ agent_id: r.background_execution.agent_id, tool_use_id: id }] : [])) : [];
    for (const launch of killedLaunches(input, launches)) await stopExecution(launch.agent_id, launch.tool_use_id, 'notice_row');
  }
  // Some native models persist their final text without stop_reason. The later, host-authored
  // completion notification still proves termination; reconcile it before admission/dispatch.
  if (input.session_id && input.transcript_path && ['UserPromptSubmit', 'PreToolUse', 'Stop'].includes(input.hook_event_name)) {
    const state = readJob(deps.env, input.session_id);
    if (state.ok && state.value) for (const gen of [state.value.current, ...state.value.history]) {
      for (const [id, r] of Object.entries(gen.active)) {
        const execution = r.background_execution;
        if (!execution?.agent_id) continue;
        const observed = claudeTerminal({ ...input, agent_id: execution.agent_id }, true);
        if (observed?.token === execution.token) await backgroundResult({ gen, id, r }, observed, execution.agent_id);
      }
    }
  }
  // A prompt/Stop boundary closes reservations that never acquired a native execution identity.
  // Actual background/Codex executions retain protection until native terminal evidence arrives.
  if (input.session_id && !caller.agent_id && !caller.agent_type &&
      (input.hook_event_name === 'Stop' || input.hook_event_name === 'UserPromptSubmit' && typeof input.prompt === 'string' && input.prompt.trim() && !isSlashCommand(input.prompt) && !isTaskNotice() && !sameTurn())) {
    const expired: { prompt_id: string | null; tool_use_id: string; task_id: string | null; subagent_type: string }[] = [];
    const written = updateJob(deps.env, input.session_id, prev => {
      if (!prev) return null;
      const settle = (gen: JobGeneration): JobGeneration => {
        let next = gen;
        for (const [id, r] of Object.entries(gen.active)) {
          if (r.codex_execution || r.background_execution) continue;
          const receipt: Receipt = { task_id: r.task_id ?? '', contract_hash: r.contract_hash ?? '', rev: r.rev ?? 0,
            attempt: r.attempt, tool_use_id: id, provenance: 'worker_reported', reply: null, verdict: 'unknown',
            verdict_reason: 'worker_no_result', requested_model: r.allocation_pair?.model ?? null,
            observed_model: null, root_effort: null, recorded_at: new Date().toISOString() };
          next = { ...release(next, id), receipts: [...next.receipts, receipt] };
          expired.push({ prompt_id: gen.prompt_id, tool_use_id: id, task_id: r.task_id, subagent_type: agentForTier(r.role, r.tier ?? 'standard') });
        }
        return next;
      };
      const current = settle(prev.current), history = prev.history.map(settle);
      return expired.length ? { ...prev, current, history } : null;
    });
    if (written.ok) for (const item of expired) trace?.write('post', { ...base, ...item, owned: true, role: 'worker', verdict: 'unknown', verdict_reason: 'worker_no_result' });
  }
  if (input.hook_event_name === 'PreToolUse' && caller.agent_id) backgroundActivity();
  if (input.hook_event_name === 'SubagentStop') return backgroundStop();
  if (input.hook_event_name === 'PostToolUse' && input.tool_name === 'TaskStop') return backgroundCancel();
  if (input.hook_event_name === 'PostToolUse') { const launch = backgroundLaunch(); if (launch) return launch; }
  // #427: the killed notice of a worker stopped on screen is that worker's end, once proven the host's (#281). Its row is
  // written after this hook, so the notice itself settles it here; a TaskStop's notice was settled by the TaskStop. A
  // person's exact copy that arrives first is taken as the notice (JG-281-01) and so ends the launch it names.
  if (input.hook_event_name === 'UserPromptSubmit' && input.session_id && !caller.agent_id && !caller.agent_type && isTaskNotice() && taskNotice!.basis !== 'task_stop') {
    const target = killedTarget(input.prompt ?? '');
    if (target) await stopExecution(target.agent_id, target.tool_use_id, 'killed_notice');
  }
  if (input.hook_event_name === 'UserPromptSubmit' && !sameTurn()) { const response = interactivePrompt(); if (response) return response; }

  const mode: RoutingMode = rawMode;

  // ---------------------------------------------------------------- UserPromptSubmit (Gate A)

  const handleUserPrompt = async (): Promise<HookResult> => {
    if (deps.signal?.aborted) return skip('aborted');
    const hookDeadline = startedAt + NATIVE_HOOK_TIMEOUT_MS;
    const admissionDeadline = hookDeadline - LOCK_DEADLINE_MS - 300;
    const prompt = input.prompt;
    if (typeof prompt !== 'string' || prompt.trim().length === 0 || isSlashCommand(prompt) || caller.agent_id || caller.agent_type) return skip();
    const sessionId = input.session_id;
    if (!sessionId) return skip('missing_ids');
    cleanupJobs(deps.env);
    const promptId = input.prompt_id ?? null;
    // A2: without a prompt identity there is no generation to guard, so the turn stays native.
    if (promptId === null) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: false, reason: 'prompt_id_absent', changed_default: false } });
      // #48 P2: a host that never sends a prompt id would make Gate A unreachable on every turn, which is exactly
      // what liveness exists to catch, so this counts even though it is not the depth/admission branch below.
      if (mode === 'auto') appendLiveness(deps.env, { at: new Date().toISOString(), attempted: false, reason: 'prompt_id_absent' });
      return skip('prompt_id_absent');
    }
    // A host-authored completion notice is not a person's request: asking Gate A about it would spend a call on
    // machine text, and a new generation would push the job it reports on into history.
    if (isTaskNotice()) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: false, reason: 'task_notification', changed_default: false } });
      return skip('task_notification');
    }
    if (sameTurn()) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: false, reason: 'same_turn', changed_default: false } });
      return skip('same_turn');
    }

    let shape: ExecutionShape = 'direct';
    let reason: ErrorCode | null = null;
    let confidence: number | null = null;
    /**
     * #48: fixed at launch and read before anything that costs. Where no owned Agent call could reach a worker, an
     * orchestrated job would ask for a dispatch that can never start, so neither Gate A nor the forced arm may start
     * one there.
     */
    const blocker = deps.host ? null : dispatchBlocker(deps.env);
    const forcedRequested = deps.env['JEV_GATE_EXPERIMENT_ADMISSION'] === 'orchestrated';
    // A16: the forced control arm starts an orchestrated job in either mode without asking Gate A; B still runs.
    const forced = forcedRequested && blocker === null;

    /**
     * T2: this turn's identity is registered before any network call, and the shape is written back afterwards only
     * while it is still the current turn. A slow admission that finishes after a newer prompt arrived therefore has
     * nothing left to overwrite. Until it is written back the generation is direct, which owns nothing.
     */
    let superseded = false;
    let generationId: string | undefined;
    const registered = updateJob(deps.env, sessionId, (prev) => {
      const change = newGeneration(prev, sessionId, promptId, 'direct');
      superseded = change.superseded;
      generationId = change.state.current.generation_id;
      return forced ? { ...change.state, current: { ...change.state.current, forced: true as const } } : change.state;
    });
    // Without durable state there is no job, so the turn falls back to native behavior.
    if (!registered.ok) return skip(registered.code);
    const currentAdmission = (): boolean => {
      if (deps.signal?.aborted) return false;
      const state = readJob(deps.env, sessionId);
      return state.ok && state.value?.current.generation_id === generationId;
    };
    const nowIso = (): string => new Date().toISOString();

    /**
     * The refusals that need no depth come before the transcript read, so a turn that can never be admitted pays no
     * scan for it. Native without the forced arm is the control arm and keeps its depth record, so it is not refused.
     */
    if (explicitlyForbidsDelegation(prompt)) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: true, reason: 'admission_forbids_delegation', changed_default: false } });
      if (mode === 'auto') appendLiveness(deps.env, { at: nowIso(), attempted: false, reason: 'admission_forbids_delegation' });
      return skip('admission_forbids_delegation');
    }
    if (blocker !== null && (mode === 'auto' || forcedRequested)) {
      trace?.write('admission_result', {
        ...base,
        ...humanInput(),
        attempted: false,
        known_not_sent: true,
        forced: false,
        ...(forcedRequested ? { forced_requested: true } : {}),
        blocker,
        decision: { shape: 'direct', decided: false, reason: 'host_unsupported', changed_default: false },
      });
      // Like the forced arm itself, a refused forced request is a bench configuration, not an admission outage.
      if (!forcedRequested) appendLiveness(deps.env, { at: nowIso(), attempted: false, reason: 'host_unsupported' });
      return skip('host_unsupported');
    }
    if (mode === 'auto' && !forced && !apiKey) {
      trace?.write('admission_result', { ...base, ...humanInput(), attempted: false, known_not_sent: true, decision: { shape: 'direct', decided: false, reason: 'key_missing', changed_default: false } });
      appendLiveness(deps.env, { at: nowIso(), attempted: false, reason: 'key_missing' });
      return skip('key_missing');
    }

    const atomicAdmission = config.admissionQuestionShape === 'atomic';
    const dispatchRequest = prompt;
    const requiredAdmission = mode === 'auto' && !forced && atomicAdmission;
    const minimumSingleFits = Buffer.byteLength(composeSingleWorkerPrompt('', prompt, true), 'utf8') <= MAX_COMPOSED_BYTES;
    if (requiredAdmission && (Buffer.byteLength(prompt, 'utf8') > REQUEST_MAX_BYTES || !minimumSingleFits)) {
      trace?.write('admission_result', {
        ...base,
        ...humanInput(),
        attempted: false,
        known_not_sent: true,
        decision: { shape: 'direct', decided: false, reason: 'admission_delivery_failed', changed_default: false },
      });
      appendLiveness(deps.env, { at: nowIso(), attempted: false, reason: 'admission_delivery_failed' });
      return skip('admission_delivery_failed');
    }

    /**
     * Decision 1 of the depth gate: how deep the session already is is read from the host's transcript, never asked of
     * Jev, and it is read before Gate A rather than after, so a shallow prompt costs no request at all. The same
     * number is written to every admission_result record below, which is how a bench case proves it primed the
     * session before the job prompt.
     */
    const depth: DepthReading = deps.host ? deps.host.depth() : readSessionDepth(input.transcript_path);
    let selectedExecution: 'single' | null = null;
    let preferFastWorker = false;
    const contextTokens = depth.ok ? depth.tokens : null;
    const depthFacts = {
      context_tokens: contextTokens,
      context_depth_read: { bytes: depth.bytesRead, duration_ms: depth.durationMs },
      ...(depth.ok && depth.modelSwitched ? { model_switched: true } : {}),
    };

    if (forced) {
      // The forced arm is the bench control variable and is deliberately not floored: it is the only evidence that
      // exists for what orchestration costs at a given depth, and flooring it would erase the shallow half.
      shape = 'orchestrated';
      reason = mode === 'auto' ? 'admission_forced' : null;
      trace?.write('admission_result', {
        ...base,
        ...humanInput(),
        ...depthFacts,
        attempted: false,
        known_not_sent: true,
        forced: true,
        // A16: a forced generation is the bench control variable, not a Jev decision, so it never counts as influence.
        decision: { shape, decided: false, reason: mode === 'auto' ? 'admission_forced' : 'mode_native', changed_default: false },
      });
      // #48 P2: forced never asks Gate A on purpose (A16), so it must not count toward liveness -- that would flag a
      // running bench control arm as an outage.
    } else if (mode === 'native') {
      // A9: the control arm initializes the same state as auto; only the Jev calls differ.
      trace?.write('admission_result', { ...base, ...humanInput(), ...depthFacts, attempted: false, known_not_sent: true, forced: false, decision: { shape, decided: false, reason: 'mode_native', changed_default: false } });
      // Native is a deliberate configuration choice, not an auto-mode admission decision, so it is excluded too.
    } else {
      /**
       * #48 P0-1: the host's own auto-compaction window is read only here -- the one path (not forced, not native, key
       * present, dispatch possible) that actually applies the depth test at all, so every other branch pays nothing for it.
       */
      // The session's own model, from the same transcript line the depth came from: with no window configured, the
      // host compacts at the model's context limit, so a 200K model and a 1M model get different floors.
      const window = deps.host ? { tokens: deps.host.compactWindow, source: 'codex_usage' } : readHostCompactWindow(deps.env, input.cwd ?? null, { model: depth.ok ? depth.model : null, transcriptPath: input.transcript_path ?? null });
      const { floor, source: floorSource } = effectiveDepthFloor(config, window.tokens);
      const floorFacts = { depth_floor: floor, depth_floor_source: floorSource, host_window: window.tokens, host_window_source: window.source };
      // The forced arm never reaches this branch at all (see above), so unlike before, no `!forced` guard is needed.
      const belowFloor = floor > 0 && depth.ok && depth.tokens < floor;
      // Unreadable depth stays direct even with the floor off: `0` turns off the comparison, not the need for a number.
      const depthUnreadable = !depth.ok;

      if (depthUnreadable || belowFloor) {
        // Not knowing the depth is treated as being below it: without the number, the cheaper shape is the native one.
        reason = belowFloor ? 'depth_below_floor' : 'depth_unknown';
        trace?.write('admission_result', {
          ...base,
          ...humanInput(),
          ...depthFacts,
          attempted: false,
          known_not_sent: true,
          forced: false,
          ...floorFacts,
          decision: { shape: 'direct', decided: false, reason, changed_default: false },
        });
        appendLiveness(deps.env, { at: nowIso(), attempted: false, reason });
      } else {
        /**
         * Decision 2: the atomic shape asks read-offs and composes them here as vetoes. It never consults
         * `admissionConfidenceFloor`, as atomic Gate B never consults `routeConfidenceFloor`; the depth test it applies
         * is the same one the branch above already passed, so on this path it can only agree.
         */
        // The explicit return type is what lets one call site carry both shapes: callGate cannot infer Q from a union.
        const admissionRequest = (text: string): JevRequest<AdmissionState, Record<string, unknown>> =>
          atomicAdmission ? buildAtomicAdmissionRequest(text, config) : buildAdmissionRequest(text, config);
        let admitted: (AdmissionDecision & { estimate?: AdmissionEstimate | null; execution?: 'single' | null; preference?: 'bounded_tool_worker' }) | null = null;
        const suppliedPrices = deps.delegationPrices?.() ?? (!deps.host && depth.ok ? observedDelegationPrices('claude', depth.model, allocation?.canonical?.(config.models.standard) ?? config.models.standard, depth.tokens) : undefined);
        const askGateA = (text: string, facts: Record<string, unknown>): ReturnType<typeof callGate> => {
          if (!currentAdmission()) return Promise.resolve({ blocked: 'aborted' });
          const request = admissionRequest(text);
          return callGate(
          request,
          'admission_intent',
          'admission_result',
          { prompt_len: prompt.length, prompt_sha256: sha256(prompt), ...humanInput(), ...depthFacts, ...floorFacts, ...facts },
          Object.keys(request.questions),
          (outcome) => {
            if (!outcome.ok) return { forced: false, decision: { shape: 'direct', decided: false, reason: outcome.code, changed_default: false } };
            admitted = atomicAdmission
              ? decideAdmissionAtomic(outcome.response.answers, contextTokens, floor, { ...delegationModel(config), ...(suppliedPrices ? { prices: suppliedPrices } : {}) })
              : decideAdmission(outcome.response.answers, config.admissionConfidenceFloor);
            selectedExecution = admitted.execution ?? null;
            preferFastWorker = admitted.preference === 'bounded_tool_worker';
            // A17 item 7: without Jev this turn would have been one native conversation.
            return {
              forced: false,
              decision: {
                shape: admitted.shape,
                decided: admitted.decided,
                reason: admitted.reason,
                changed_default: admitted.decided && admitted.shape === 'orchestrated',
              },
              // The priced turn count and saving behind the decision, so a later run can compare them with what the
              // turn actually took.
              ...(admitted.estimate ? { estimate: admitted.estimate } : {}),
              // Selected policy is not application evidence; only the successful state write below installs it.
              ...(atomicAdmission ? { selected_execution: selectedExecution, policy_basis: preferFastWorker ? 'bounded_tool_worker' : 'cost_model', policy_revision: 'atomic-context-v1' } : {}),
            };
          },
          admissionDeadline,
          currentAdmission,
          );
        };
        const gate = await askGateA(prompt, {});
        if (!currentAdmission()) return skip(deps.signal?.aborted ? 'aborted' : 'generation_changed');
        // #48 P2: `'outcome' in gate` is the one place that tells whether a Gate A request was actually attempted --
        // `'blocked' in gate` means callGate itself declined to send it (bad request, byte cap, etc).
        const attempted = 'outcome' in gate;
        if ('blocked' in gate) reason = gate.blocked;
        else if (!gate.outcome.ok) reason = gate.outcome.code;
        else if (admitted !== null) {
          const decision: AdmissionDecision = admitted;
          shape = decision.shape;
          reason = decision.reason;
          confidence = decision.answer?.confidence ?? null;
        }
        appendLiveness(deps.env, { at: nowIso(), attempted, reason });
      }
    }

    // #114: an unreadable depth is the one direct reason the user cannot see coming -- the first prompt of a session
    // and every headless `claude -p` single turn have no transcript yet -- so it is the one that is said out loud.
    if (!currentAdmission()) return skip(deps.signal?.aborted ? 'aborted' : 'generation_changed');
    if (Date.now() >= hookDeadline) return skip('deadline_exhausted');
    if (shape === 'direct') {
      const stdout = reason === 'depth_unknown' ? renderSystemMessage(deps.host?.id === 'codex' ? CODEX_DEPTH_UNKNOWN_NOTICE : DEPTH_UNKNOWN_NOTICE) : null;
      return stdout === null ? skip(reason) : { kind: 'notice', code: reason, stdout };
    }
    // A17: an orchestrated turn keeps its request, because the worker receives it verbatim as the task. Stored whole or
    // not at all -- never truncated into a half-specification that reads as complete.
    const carriedRequest = Buffer.byteLength(dispatchRequest, 'utf8') <= REQUEST_MAX_BYTES ? dispatchRequest : null;
    let stale = false;
    const applied = updateJob(deps.env, sessionId, (prev) => {
      if (!prev || prev.current.generation_id !== generationId || deps.signal?.aborted || Date.now() >= hookDeadline) {
        stale = true;
        return null;
      }
      // A19: every admitted turn runs one worker (#289), recorded at admission so the job says what it is.
      return {
        ...prev,
        current: {
          ...prev.current,
          shape,
          request: carriedRequest,
          ...(requiredAdmission ? { admission_revision: 'atomic-context-v1' as const } : {}),
          execution: 'single' as const,
        },
      };
    });
    // A newer prompt owns the session now; this turn does not get to turn orchestration on behind it.
    if (stale) return currentAdmission() ? skip('deadline_exhausted') : skip(deps.signal?.aborted ? 'aborted' : 'generation_changed');
    if (!applied.ok) return skip(applied.code);
    return emitContext('UserPromptSubmit', renderSingleGuidance({ mode, confidence, superseded, preferFastWorker, workerIsolation: config.workerIsolation }), reason);
  };

  // ---------------------------------------------------------------- PreToolUse

  /**
   * T2: after an await, the turn and this call's own reservation are re-checked inside the lock. A read taken before
   * the network call proves nothing about the state that exists when the answer arrives, and a lock this process could
   * not take is not a confirmation either, so both fail closed.
   */
  const confirmOwnership = (sessionId: string, gen: JobGeneration, toolUseId: string): boolean => {
    let mine = false;
    updateJob(deps.env, sessionId, (prev) => {
      mine = prev !== null && prev.current.prompt_id === gen.prompt_id && own(prev.current.active, toolUseId) !== undefined;
      return null;
    });
    return mine;
  };

  /**
   * Gate B in whichever shape the config selects. `composite` is the shipped five-way choice; `atomic` fans the same
   * judgement into read-off questions and composes them in code. The answer keys the trace records differ with the
   * shape, so an observation says which questions were actually asked.
   */
  const atomicRoute = config.routeQuestionShape === 'atomic';
  const routeRequest = (
    task: PlannedTask,
    prompt: string,
    tier: Tier,
    request: string | 'omitted' | null,
    // Widened on purpose: the two shapes carry different question sets, and callGate is indifferent to which.
  ): JevRequest<WorkerRouteState, Record<string, unknown>> => {
    const build = (req: string | 'omitted' | null): JevRequest<WorkerRouteState, Record<string, unknown>> =>
      atomicRoute
        ? buildAtomicWorkerRouteRequest(task, [], [], prompt, tier, config, null, req)
        : buildWorkerRouteRequest(task, [], [], prompt, tier, config, null, req);
    const built = build(request);
    /**
     * A20/T9: carrying the request can push a dispatch over the gate's own bound, where `callGate` would refuse the
     * call outright and the dispatch would keep the coordinator's tier. Dropping the request with its marker leaves a
     * gate that still routes on the brief, and says that it is reading a packet the worker is not. The size that decides this is the gate's, not the worker's: the worker's
     * copy has already been composed under its own bound.
     */
    if (typeof request !== 'string' || Buffer.byteLength(JSON.stringify(built), 'utf8') <= MAX_REQUEST_BYTES) return built;
    return build('omitted');
  };
  const routeDecision = (answers: Record<string, unknown>, tier: Tier): WorkerRouteDecision =>
    atomicRoute ? decideWorkerRouteAtomic(answers, tier) : decideWorkerRoute(answers, config.routeConfidenceFloor, tier);

  /** A direct-shape owned worker call is an ad-hoc task: routed V4-style in auto, untouched in native. */
  const handleAdhocWorker = async (
    eligibility: Extract<Eligibility, { eligible: true }>,
    // A19: set only on the single-executor path, where the request is the task rather than the source of a contract.
    carriedRequest: string | 'omitted' | null = null,
    // A19: present on that same path, so the one dispatch this shape makes is reserved and leaves a receipt behind it.
    single: { sessionId: string; gen: JobGeneration } | null = null,
  ): Promise<HookResult> => {
    const lastSingle = single?.gen.receipts.filter((r) => r.task_id === SINGLE_TASK_ID).at(-1);
    const formatRetry = lastSingle?.evidence_format_only === true ? lastSingle : null;
    if (formatRetry?.requested_tier && eligibility.tier !== formatRetry.requested_tier) {
      return emitDeny('attempt_mismatch', renderDispatchDeny('attempt_mismatch', `evidence retry must use ${agentForTier('worker', formatRetry.requested_tier)}`));
    }
    if (formatRetry?.requested_model && eligibility.pinned && eligibility.input['model'] !== formatRetry.requested_model) {
      return emitDeny('attempt_mismatch', renderDispatchDeny('attempt_mismatch', 'evidence retry must keep the previous model'));
    }
    /**
     * A19/T9: the worker packet is prepared before anything on this path can return, so a routing outcome decides the
     * model and nothing else. `carriedRequest` is set exactly on the single-executor path, where the request is the
     * task rather than the source of a contract, and the coordinator is told the hook appends it verbatim. Composing
     * after the routing checks meant every preserve reason -- native mode, a pin, a missing key, a blocked or failed
     * gate, an unreadable answer -- dispatched a worker with the brief alone and no statement of the work.
     */
    let carried: string | 'omitted' | null = carriedRequest;
    const requiredRequest = single?.gen.admission_revision === 'atomic-context-v1';
    let composed = composeSingleWorkerPrompt(eligibility.prompt, carried, requiredRequest, single !== null && carried === single.gen.request);
    if (requiredRequest) {
      const fits =
        typeof single?.gen.request === 'string' &&
        TIERS.every((tier) => {
          const prompt = composed + renderSingleRouteNote(tier) + (config.workerIsolation === 'worktree' ? `\n\n${ISOLATION_NOTE}` : '');
          return (
            Buffer.byteLength(prompt, 'utf8') <= MAX_COMPOSED_BYTES &&
            renderPreToolUseOutput({ kind: 'update', updatedInput: patchAgentInput(eligibility.input, { prompt }) }) !== null &&
            renderPreToolUseOutput({
              kind: 'update',
              updatedInput: patchAgentInput(eligibility.input, {
                prompt,
                model: config.models[tier],
                subagent_type: agentForTier('worker', tier),
              }),
            }) !== null
          );
        });
      if (!fits && single) {
        let handedOff = false;
        let stale = false;
        let active = false;
        const saved = updateJob(deps.env, single.sessionId, (prev) => {
          if (!prev || prev.current.prompt_id !== single.gen.prompt_id || prev.current.execution !== 'single') {
            stale = true;
            return null;
          }
          if (Object.keys(prev.current.active).length) {
            active = true;
            return null;
          }
          handedOff = true;
          return { ...prev, current: { ...prev.current, root_fallback: true, root_fallback_reason: 'delivery_failed' } };
        });
        if (stale) return emitDeny('stale_generation', renderDispatchDeny('stale_generation'));
        if (active) return emitDeny('task_active', renderDispatchDeny('task_active'));
        return emitDeny(
          'dispatch_ineligible',
          saved.ok && handedOff
            ? 'The complete user request cannot fit this worker dispatch. No worker attempt or Gate B call was made. Continue this request in the main session.'
            : 'The complete user request cannot fit this worker dispatch and root handoff could not be saved. No worker was dispatched; inspect the current job.',
        );
      }
    }
    if (
      !requiredRequest &&
      Buffer.byteLength(composed, 'utf8') + ROUTE_NOTE_MAX_BYTES + (config.workerIsolation === 'worktree' ? Buffer.byteLength(`\n\n${ISOLATION_NOTE}`, 'utf8') : 0) > MAX_COMPOSED_BYTES &&
      carried !== null &&
      carried !== 'omitted'
    ) {
      // T9: a request that does not fit is dropped with a visible marker, never truncated into a half-specification.
      carried = 'omitted';
      composed = composeSingleWorkerPrompt(eligibility.prompt, carried);
    }
    // Only the single shape carries a request block for the note to rank.
    const note = (tier: Tier): string => (carriedRequest === null ? renderRouteNote(tier) : renderSingleRouteNote(tier));
    const emitWorkerPatch = (patch: Parameters<typeof patchAgentInput>[1], code: ErrorCode | null): HookResult =>
      emitPatch(eligibility.input, { ...patch, ...(config.workerIsolation === 'worktree' ? { isolation: 'worktree' as const, prompt: `${patch.prompt ?? eligibility.prompt}\n\n${ISOLATION_NOTE}` } : {}) }, code);
    /** A preserve leaves the model exactly as the coordinator called it. That is all it leaves alone. */
    const preserveAdhoc = (code: ErrorCode | null, tier: Tier = eligibility.tier): HookResult =>
      carriedRequest === null
        ? config.workerIsolation === 'worktree' ? emitWorkerPatch({}, code) : preserve(code)
        : emitWorkerPatch({ prompt: composed + note(tier) }, code);
    // Direct conversations may still delegate a bounded subtask. Track that dispatch without
    // converting the entire user request into an orchestrated job or a single-worker contract.
    let adhocTracked = false;
    const adhocState = single === null && input.session_id ? readJob(deps.env, input.session_id) : null;
    if (single === null && input.session_id && input.prompt_id && adhocState?.ok && adhocState.value?.current.shape === 'direct' && adhocState.value.current.prompt_id === input.prompt_id && adhocState.value.current.outcome === null) {
      let reserved = false;
      let conflict = false;
      const saved = updateJob(deps.env, input.session_id, prev => {
        if (!prev || prev.current.prompt_id !== input.prompt_id || prev.current.shape !== 'direct' || prev.current.outcome !== null) return null;
        if (Object.keys(prev.current.active).length) { conflict = true; return null; }
        reserved = true;
        return { ...prev, current: reserve(prev.current, eligibility.toolUseId, {
          role: 'worker', taskId: null, contractHash: '', rev: null, tier: eligibility.tier, attempt: 1, deliverables: [],
        }) };
      }, { refuseUnreadable: true });
      if (!saved.ok || !reserved) return emitDeny(conflict ? 'task_active' : 'stale_generation',
        conflict ? 'An owned execution is still active. Collect its result before starting another bounded worker.' : 'Direct worker ownership could not be committed. No worker started; continue in the main session.');
      adhocTracked = true;
    }
    if (single !== null) {
      // A4: reserved before any HTTP call, and before the routing outcome, so every single dispatch is recorded --
      // reserving only the patched dispatches was rejected: a preserved call still runs a worker, and would leave
      // the same gap this repairs for every preserve reason (native mode, a pinned call, a missing key, a failed gate).
      let stale = false;
      // A7/A19: the per-job task bound governs how many times the one task may be dispatched, so a reply this shape
      // could not parse is not retried without end. The attempt that repaired a discarded reply on 2026-09-19 is
      // still the second, which this admits.
      let exhausted = false;
      // A4/T2: the conflict is re-checked under the lock, so two Agent calls in one assistant message cannot both
      // reserve and both dispatch. The single shape has one task, so the conflict is a writer already running it.
      let conflict: { reason: DenyReason; detail: string } | null = null;
      const reserved = updateJob(deps.env, single.sessionId, (prev) => {
        if (!prev || prev.current.prompt_id !== single.gen.prompt_id || prev.current.execution !== 'single') {
          stale = true;
          return null;
        }
        if (boundExhausted(prev.current, SINGLE_TASK_ID)) {
          exhausted = true;
          return null;
        }
        // T2: deleting a reservation is bookkeeping, not a stopped process, so an unobserved writer blocks a second.
        if (activeWorkers(prev.current).some((r) => r.task_id === SINGLE_TASK_ID)) {
          conflict = { reason: 'task_active', detail: SINGLE_TASK_ID };
          return null;
        }
        const counted = countAttempt(prev.current, SINGLE_TASK_ID);
        return {
          ...prev,
          current: reserve(counted, eligibility.toolUseId, {
            role: 'worker',
            taskId: SINGLE_TASK_ID,
            // A19: this shape has no contract, so the key its receipt closes on is the empty one, fixed at dispatch.
            contractHash: '',
            rev: null,
            tier: eligibility.tier,
            attempt: (own(prev.current.attempts.tasks, SINGLE_TASK_ID) ?? 0) + 1,
            deliverables: [],
          }),
        };
      });
      if (!reserved.ok) return preserveAdhoc(reserved.code);
      if (stale) return emitDeny('stale_generation', renderDispatchDeny('stale_generation'));
      if (exhausted) return emitDeny('bounds_exhausted', renderDispatchDeny('bounds_exhausted', SINGLE_TASK_ID));
      if (conflict !== null) {
        const c: { reason: DenyReason; detail: string } = conflict;
        return emitDeny(c.reason, renderDispatchDeny(c.reason, c.detail));
      }
      trace?.write('dispatch', { ...base, role: 'single_worker', task_id: SINGLE_TASK_ID, requested_tier: eligibility.tier, requested_model: requestedModelFor(eligibility.input), pinned: eligibility.pinned, selection: formatRetry ? 'evidence_retry' : mode === 'native' ? 'native' : eligibility.pinned ? 'pinned' : !apiKey ? 'key_missing' : 'gate_b' });
    }
    if (formatRetry?.requested_tier) {
      const tier = formatRetry.requested_tier;
      return emitWorkerPatch({ subagent_type: agentForTier('worker', tier), model: formatRetry.requested_model ?? config.models[tier], prompt: composed + note(tier) }, null);
    }
    if (mode === 'native') return preserveAdhoc('mode_native');
    if (eligibility.pinned) return preserveAdhoc('pinned');
    if (!apiKey) return preserveAdhoc('key_missing');
    // An owned dispatch has no contract, so the task Gate B reads is empty apart from what it is called.
    const task: PlannedTask = {
      id: 'adhoc',
      outcome: eligibility.description || eligibility.prompt.slice(0, 200),
      depends_on: [],
      context: '',
      constraints: [],
      deliverables: [],
      checks: [],
      replan_if: [],
      contract_hash: '',
    };
    let routed: WorkerRouteDecision | null = null;
    // A19/A20: the brief is not the work on this shape -- the request is -- and the adhoc contract above is empty, so
    // without the request the gate classifies a covering note. It is sent as the field the worker receives it as
    // rather than in place of the brief: substituting one for the other hid half of the packet either way.
    const request = routeRequest(task, eligibility.prompt, eligibility.tier, carried);
    const gate = await callGate(
      request,
      'pre_intent',
      'pre_result',
      { role: 'worker', task_id: 'adhoc', called_tier: eligibility.tier, tool_input: summarizeToolInput(eligibility.input) },
      Object.keys(request.questions),
      (outcome) => {
        // A preserve keeps the model the coordinator called, which the hook never names, so the recorded model is
        // null there rather than the tier's model -- the two are not the same claim.
        if (!outcome.ok) return { decision: { action: 'preserve', tier: eligibility.tier, reason: outcome.code, changed_default: false, model: null } };
        routed = routeDecision(outcome.response.answers, eligibility.tier);
        return { decision: { action: routed.action, tier: routed.tier, reason: routed.reason, changed_default: routed.action === 'patch' && routed.tier !== eligibility.tier, model: routed.action === 'patch' ? config.models[routed.tier] : null } };
      },
    );
    // T2: the router failing is a valid call that keeps its profile; the turn moving on is a call that must not run.
    // The lock is not held across the HTTP call, so the generation this dispatch belongs to is re-confirmed here.
    if (single !== null && !confirmOwnership(single.sessionId, single.gen, eligibility.toolUseId)) {
      return emitDeny('stale_generation', renderDispatchDeny('stale_generation'));
    }
    if (adhocTracked && input.session_id && input.prompt_id) {
      const state = readJob(deps.env, input.session_id);
      if (deps.signal?.aborted || !state.ok || state.value?.current.prompt_id !== input.prompt_id || !own(state.value.current.active, eligibility.toolUseId)) {
        return emitDeny('stale_generation', renderDispatchDeny('stale_generation'));
      }
    }
    if ('blocked' in gate) return preserveAdhoc(gate.blocked);
    if (!gate.outcome.ok) return preserveAdhoc(gate.outcome.code);
    if (routed === null) return preserveAdhoc('route_invalid');
    const decision: WorkerRouteDecision = routed;
    if (decision.action === 'preserve') return preserveAdhoc(decision.reason, decision.tier);
    return emitWorkerPatch(
      { subagent_type: agentForTier('worker', decision.tier), model: config.models[decision.tier], prompt: composed + note(decision.tier) },
      null,
    );
  };

  /**
   * #356: a root turn of the current direct generation that has already made enough requests for the cost model to
   * price the same amount again cheaper in a worker is offered a handoff once. Nothing is blocked or rewritten: the tool
   * call runs, and the root decides. Turns already delegating, under a Gate job, or whose request forbids delegation
   * are left alone, and so is any turn the transcript cannot be read back to.
   */
  const offerHandoff = (): HookResult => {
    const sessionId = input.session_id;
    const promptId = input.prompt_id;
    if (mode !== 'auto' || deps.host || !sessionId || !promptId) return skip('not_agent_tool');
    const state = readJob(deps.env, sessionId);
    const gen = state.ok ? state.value?.current ?? null : null;
    if (!gen || gen.prompt_id !== promptId || gen.shape !== 'direct' || gen.outcome !== null || gen.handoff_offered || gen.background_job || gen.root_fallback || Object.keys(gen.active).length > 0) return skip('not_agent_tool');
    const turn = readTurnProgress(input.transcript_path, promptId);
    if (!turn.ok || turn.delegated || turn.prompt === null || explicitlyForbidsDelegation(turn.prompt)) return skip('not_agent_tool');
    const model = handoffModel(config);
    const breakEven = handoffBreakEven(turn.depth, model);
    if (breakEven === null || turn.requests < breakEven || dispatchBlocker(deps.env) !== null) return skip('not_agent_tool');
    let claimed = false;
    updateJob(deps.env, sessionId, (prev) => {
      if (!prev || !sameGeneration(prev.current, gen) || prev.current.handoff_offered) return null;
      claimed = true;
      return { ...prev, current: { ...prev.current, handoff_offered: true } };
    });
    if (!claimed) return skip('not_agent_tool');
    trace?.write('handoff', { ...base, requests: turn.requests, context_tokens: turn.depth, break_even: breakEven, saving_tokens: Math.round(delegationSaving(turn.requests, turn.depth, model)), read: { bytes: turn.bytesRead, duration_ms: turn.durationMs } });
    return emitContext('PreToolUse', renderHandoff(turn.requests, turn.depth, breakEven), null);
  };

  const handlePreToolUse = async (): Promise<HookResult> => {
    if (caller.agent_id) return skip('child_caller');
    // #289: the root tool guard was removed; a root call to any other tool is only ever offered the handoff (#356).
    if (input.tool_name !== 'Agent') return offerHandoff();
    const sessionId = input.session_id;
    if (!sessionId) return skip('missing_ids');
    const state = readJob(deps.env, sessionId);
    const gen: JobGeneration | null = state.ok ? state.value?.current ?? null : null;

    if (gen?.background_job) base['execution_prompt_id'] = gen.prompt_id;
    // State written by the removed planner path has no `execution` and is not a job this hook can run (#289).
    const orchestrated = gen !== null && gen.shape === 'orchestrated' && gen.execution === 'single' && gen.outcome === null && gen.root_fallback !== true;
    const ownedCall = isRecord(input.tool_input) && typeof input.tool_input['subagent_type'] === 'string' && input.tool_input['subagent_type'] in OWNED_AGENTS;

    if (!orchestrated) {
      if (gen?.root_fallback && ownedCall && gen.root_fallback_reason !== 'accepted')
        return emitDeny('bounds_exhausted', renderDispatchDeny('bounds_exhausted', 'root handoff is active; continue in the main session'));
      if (!ownedCall) return skip('role_not_owned');
      const checkedEligibility = checkEligibility(input, deps.env, config);
      const eligibility = checkedEligibility.eligible && allocationActive ? { ...checkedEligibility, pinned: false } : checkedEligibility;
      if (!eligibility.eligible) return preserve(eligibility.code);
      return handleAdhocWorker(eligibility);
    }

    const generation = gen as JobGeneration;
    if (!ownedCall) return skip('role_not_owned');
    const checkedEligibility = checkEligibility(input, deps.env, config);
    const eligibility = checkedEligibility.eligible && allocationActive ? { ...checkedEligibility, pinned: false } : checkedEligibility;
    // Inside an orchestrated job an owned call that cannot be validated is denied, never waved through unvalidated.
    if (!eligibility.eligible) return emitDeny('dispatch_ineligible', renderDispatchDeny('dispatch_ineligible', eligibility.code));
    // A19: the worker call is an ad-hoc dispatch carrying the request this turn was admitted with.
    return handleAdhocWorker(eligibility, generation.request ?? 'omitted', { sessionId, gen: generation });
  };

  // ---------------------------------------------------------------- PostToolUse

  /**
   * A4/T1: a receipt is closed under the contract hash its dispatch was reserved under, never one the closing path
   * picks. A reservation written before `contract_hash` existed carries none and closes under the empty one.
   */
  const closingHash = (reservation: Reservation): string => reservation.contract_hash ?? '';

  const handleWorkerResult = (sessionId: string, gen: JobGeneration, toolUseId: string, reservation: Reservation): HookResult => {
    const requestedModel = reservation.allocation_pair?.model ?? requestedModelFor(input.tool_input);
    const taskId = reservation.task_id ?? '';
    const rev = reservation.rev ?? 0;
    const attempt = reservation.attempt;
    // A19: the admitted single worker; any other owned dispatch is ad-hoc, including one reserved by the removed
    // planner path (#289), so a late result from old state is still closed.
    const isSingle = gen.execution === 'single';
    const status = responseStatus(input.tool_response);
    const parsed = status === 'completed' ? parseWorkerReply(replyText(input.tool_response)) : null;
    let finalVerdict: Receipt['verdict'] = 'unknown';
    let reason: string | null = null;
    if (parsed === null) reason = status === 'cancelled' ? 'worker_cancelled' : status === 'failed' ? 'worker_failed' : 'worker_no_result';
    else if (!parsed.ok) {
      finalVerdict = 'invalid';
      reason = parsed.error;
    } else {
      const reported = reportedSingleVerdict(parsed.value);
      finalVerdict = reported.verdict;
      reason = reported.reason;
    }
    // A reported pass is compared with the worker's own transcript (src/verify.ts). The same whole command's
    // observed failure, a pass that cannot be seen, or a pass that is not after the last observed edit turns an
    // accept into incomplete. Run the declared exact check in the foreground and report its actual result.
    let verification: CheckVerification | undefined;
    let formatOnly = false;
    if (!config.verifyWorkerChecks && parsed?.ok && parsed.value.checks.length > 0 && finalVerdict === 'accept') {
      finalVerdict = 'incomplete';
      reason = 'worker_checks_unverified';
    }
    if (config.verifyWorkerChecks && parsed !== null && parsed.ok) {
      const agentId = isRecord(input.tool_response) ? str(input.tool_response['agentId']) : null;
      const path = agentId !== null && input.transcript_path && input.session_id ? subagentTranscriptPath(input.transcript_path, input.session_id, agentId) : null;
      const passed = parsed.value.checks.filter((c) => c.result === 'pass');
      // The check_id is the command itself, which can carry anything a shell line can: it is matched but never
      // stored, and the trace and the reason name the check by its position in the reply instead.
      const claims = passed.map((c) => ({ id: `#${parsed.value.checks.indexOf(c) + 1}`, command: c.check_id }));
      const observation = deps.host ? deps.host.observation(agentId) : path === null ? null : readWorkerObservation(path);
      verification = verifyChecks(observation, claims);
      if (isSingle && finalVerdict === 'accept' && evidenceFormatOnly(observation, claims, verification)) {
        formatOnly = true;
      }
      // A single worker that changed files and reports no passing check has shown nothing but its word: the request
      // it carries asks it to run the checks the change implies. One that changed nothing (an answer, an analysis)
      // may have nothing to run.
      const changed = parsed.value.changed_files.length > 0 || (observation?.lastWrite ?? null) !== null;
      const refused =
        refusalReason(verification) ?? (claims.length === 0 && changed ? 'worker_checks_missing' : null);
      if (finalVerdict === 'accept' && refused !== null) {
        finalVerdict = 'incomplete';
        reason = refused;
      }
    }

    let context: string | null = null;
    const dispatchedType = str(isRecord(input.tool_input) ? input.tool_input['subagent_type'] : null);
    const written = updateJob(deps.env, sessionId, (prev) => {
      // A2: the generation and the reservation must still be the ones this result belongs to.
      if (!prev || prev.current.prompt_id !== gen.prompt_id || own(prev.current.active, toolUseId)?.attempt !== reservation.attempt) return null;
      let next = release(prev.current, toolUseId);
      const receipt: Receipt = {
        task_id: taskId,
        contract_hash: closingHash(reservation),
        rev,
        attempt,
        tool_use_id: toolUseId,
        provenance: 'worker_reported',
        reply: parsed && parsed.ok ? workerReceiptReply(parsed.value) : null,
        verdict: finalVerdict,
        verdict_reason: reason,
        observed_model: observedModel(input.tool_response),
        root_effort: input.effort ?? null,
        recorded_at: new Date().toISOString(),
        ...(verification ? { verification } : {}),
        ...(formatOnly ? { evidence_format_only: true as const } : {}),
        requested_tier: (dispatchedType ? OWNED_AGENTS[dispatchedType]?.tier : null) ?? reservation.tier,
        requested_model: requestedModel,
      };
      // T1: the receipt is appended, so the latest attempt is the one that decides; earlier ones stay in the array.
      next = { ...next, receipts: [...next.receipts.filter((r) => r.tool_use_id !== toolUseId), receipt] };
      const acceptedHandoff = isSingle && status === 'completed' && finalVerdict === 'accept' && Object.keys(next.active).length === 0;
      const rootFallback = acceptedHandoff || (isSingle && finalVerdict !== 'accept' && boundExhausted(next, SINGLE_TASK_ID));
      const rootFallbackReason = acceptedHandoff ? ('accepted' as const) : ('attempt_cap' as const);
      if (rootFallback) next = { ...next, root_fallback: true, root_fallback_reason: rootFallbackReason };
      context = renderWorkerDelivery(receipt, { single: isSingle, rootFallback, rootFallbackReason });
      trace?.write('post', {
        ...base,
        task_id: taskId,
        rev,
        attempt,
        verdict: finalVerdict,
        verdict_reason: reason,
        changed_files_count: parsed?.ok ? parsed.value.changed_files.length : null,
        reported_checks: parsed?.ok
          ? {
            pass: parsed.value.checks.filter((check) => check.result === 'pass').length,
            fail: parsed.value.checks.filter((check) => check.result === 'fail').length,
            not_run: parsed.value.checks.filter((check) => check.result === 'not_run').length,
          }
          : null,
        evidence_format_only: formatOnly,
        root_fallback: rootFallback,
        ...(rootFallback ? { root_fallback_reason: rootFallbackReason } : {}),
        // #48 P0-2: the same two fields the native no-job branch above records, so an orchestrated dispatch and an
        // unrecorded native one read the same way in `explain` -- what subagent_type ran, and what model it resolved
        // to. `subagent_type` here is the dispatched one (tool_input reflects the patched call), not the tier the
        // coordinator originally called.
        subagent_type: dispatchedType,
        requested_model: requestedModel,
        resolved_model: observedModel(input.tool_response),
        tool_response: whitelistToolResponse(input.tool_response),
        root_effort: input.effort ?? null,
        ...(verification ? { verification } : {}),
      });
      return { ...prev, current: next };
    });
    if (!written.ok) return skip(written.code);
    return context === null ? skip() : emitContext('PostToolUse', context, null);
  };

  // Retired Codex execution is recorded as stale, never accepted into the newer plan.
  const settleRetiredCodex = (sessionId: string, toolUseId: string): HookResult => {
    const written = updateJob(deps.env, sessionId, prev => {
      if (!prev) return null;
      let changed = false;
      const history = prev.history.map(gen => {
        const r = own(gen.active, toolUseId);
        if (gen.prompt_id !== input.prompt_id || !r?.codex_execution) return gen;
        changed = true;
        const next = release(gen, toolUseId);
        const receipt: Receipt = { task_id: r.task_id ?? '', contract_hash: r.contract_hash ?? '', rev: r.rev ?? 0, attempt: r.attempt, tool_use_id: toolUseId,
          provenance: 'worker_reported', reply: null, verdict: 'unknown', verdict_reason: 'generation_changed',
          observed_model: observedModel(input.tool_response), root_effort: input.effort ?? null, recorded_at: new Date().toISOString() };
        return { ...next, receipts: [...next.receipts, receipt] };
      });
      return changed ? { ...prev, history } : null;
    }, { refuseUnreadable: true });
    return skip(written.ok ? 'generation_changed' : written.code);
  };

  const handlePostToolUse = async (): Promise<HookResult> => {
    if (caller.agent_id) return skip('child_caller');
    if (input.tool_name !== 'Agent') return skip('not_agent_tool');
    const sessionId = input.session_id;
    const toolUseId = input.tool_use_id;
    if (!sessionId || !toolUseId) return skip('missing_ids');
    const state = readJob(deps.env, sessionId);
    if (!state.ok) return skip(state.code);
    const job = state.value;
    /**
     * #48 P0-2: this branch used to return with no trace write at all -- a native, unorchestrated Agent call (no job
     * state because orchestration never started for this session) left no record of which model it actually ran on.
     * That is exactly how the frontier runs in issue #48 went unobserved: nothing here depended on a job existing,
     * only on this being a root-caller Agent call, which was already confirmed above.
     */
    if (!job) {
      trace?.write('post', {
        ...base,
        matched: false,
        job_state: 'absent',
        subagent_type: str(isRecord(input.tool_input) ? input.tool_input['subagent_type'] : null),
        requested_model: requestedModelFor(input.tool_input),
        resolved_model: observedModel(input.tool_response),
        tool_response: whitelistToolResponse(input.tool_response),
      });
      return skip('no_state');
    }
    const reservation = input.prompt_id == null || job.current.prompt_id === input.prompt_id ? own(job.current.active, toolUseId) : undefined;
    if (!reservation) {
      // A2: a late result belongs to its own generation only; it is recorded and never advances the current plan.
      const retiredReservation = job.history.map(h => own(h.active, toolUseId)).find(r => r !== undefined);
      const orphaned = retiredReservation !== undefined;
      trace?.write('post', {
        ...base,
        matched: false,
        orphaned,
        job_state: 'present',
        subagent_type: str(isRecord(input.tool_input) ? input.tool_input['subagent_type'] : null),
        requested_model: retiredReservation?.allocation_pair?.model ?? requestedModelFor(input.tool_input),
        resolved_model: observedModel(input.tool_response),
        tool_response: whitelistToolResponse(input.tool_response),
      });
      return orphaned ? settleRetiredCodex(sessionId, toolUseId) : skip();
    }
    return handleWorkerResult(sessionId, job.current, toolUseId, reservation);
  };

  const handlePostToolUseFailure = (): HookResult => {
    if (caller.agent_id) return skip('child_caller');
    if (input.tool_name !== 'Agent') return skip('not_agent_tool');
    const sessionId = input.session_id;
    const toolUseId = input.tool_use_id;
    let requestedModel = requestedModelFor(input.tool_input);
    if (sessionId && toolUseId) {
      const old = readJob(deps.env, sessionId);
      if (old.ok && old.value) requestedModel = [old.value.current, ...old.value.history].map(g => own(g.active, toolUseId)?.allocation_pair?.model).find(Boolean) ?? requestedModel;
      if (old.ok && old.value && [old.value.current, ...old.value.history].some(g => own(g.active, toolUseId)?.background_execution)) {
        trace?.write('failure', { ...base, requested_model: requestedModel, resolved_model: observedModel(input.tool_response), release_unconfirmed: true, is_interrupt: input.is_interrupt ?? null });
        return skip();
      }
      if (input.prompt_id != null && old.ok && old.value && old.value.current.prompt_id !== input.prompt_id) return settleRetiredCodex(sessionId, toolUseId);
      const written = updateJob(deps.env, sessionId, (prev) => {
        const reservation = prev && (input.prompt_id == null || prev.current.prompt_id === input.prompt_id) ? own(prev.current.active, toolUseId) : undefined;
        if (!prev || !reservation) return null;
        const next = release(prev.current, toolUseId);
        const receipt: Receipt = {
          task_id: reservation.task_id ?? '',
          contract_hash: closingHash(reservation),
          rev: reservation.rev ?? 0,
          attempt: reservation.attempt,
          tool_use_id: toolUseId,
          provenance: 'worker_reported',
          reply: null,
          verdict: 'unknown',
          verdict_reason: input.is_interrupt ? 'worker_cancelled' : 'worker_failed',
          requested_model: reservation.allocation_pair?.model ?? requestedModel,
          observed_model: null,
          root_effort: input.effort ?? null,
          recorded_at: new Date().toISOString(),
        };
        return { ...prev, current: { ...next, receipts: [...next.receipts, receipt] } };
      });
      if (!written.ok) return skip(written.code);
    }
    trace?.write('failure', {
      ...base,
      tool_input: summarizeToolInput(input.tool_input),
      // #48 P0-2: same fields as the 'post' phase's no-job branch, for the same reason -- a native call that fails
      // is still a dispatch of some subagent_type, requested at some model, and this is the one record of it.
      subagent_type: str(isRecord(input.tool_input) ? input.tool_input['subagent_type'] : null),
      requested_model: requestedModel,
      resolved_model: observedModel(input.tool_response),
      // Native error prose may echo a command or credential. Persist only closed failure codes.
      error_first_line: input.codex_failure?.category ?? (input.is_interrupt ? 'worker_cancelled' : 'worker_failed'),
      verdict_reason: input.is_interrupt ? 'worker_cancelled' : 'worker_failed',
      is_interrupt: input.is_interrupt ?? null,
      duration_ms: input.duration_ms ?? null,
      ...(input.codex_failure ? { failure_category: input.codex_failure.category, failure_stage: input.codex_failure.stage, not_executed: input.codex_failure.not_executed } : {}),
    });
    return skip();
  };

  /**
   * #48 P2: SessionStart is the one moment the gate gets to speak to the user directly and not to the model. It never
   * blocks and never touches job state -- it only reads the liveness ring (`src/liveness.ts`) written by every
   * auto-mode admission decision, and says something only when a full window of 50 decisions never once attempted a
   * Gate A call, which is a stronger claim than a single unlucky run and worth a `doctor` visit. Off and native
   * modes never populate the ring with auto-mode decisions in the first place, so there is nothing to check there.
   * One condition needs no window: a session without a verified fresh owned Agent profile, where auto mode stays
   * native on every prompt (`host_unsupported`). That is read from this session's own environment and said at once,
   * since the ring would otherwise take 50 prompts to reach the same conclusion.
   */
  const handleSessionStart = (): HookResult => {
    if (mode !== 'auto') return skip();
    const blocker = deps.host ? null : dispatchBlocker(deps.env);
    if (blocker !== null) {
      const text =
        blocker === 'background_only'
          ? 'jev-gate: mode=auto, but this session has no verified fresh owned Agent profile, so no admitted job could reach a worker. Every prompt stays native and sends no Jev request. To use the gate, start Claude Code with CLAUDE_CODE_FORK_SUBAGENT=0; otherwise set mode to off.'
          : 'jev-gate: mode=auto, but CLAUDE_CODE_SUBAGENT_MODEL_FORCE pins every subagent\'s model, which each owned Agent call refuses, so no admitted job could reach a worker. Every prompt stays native and sends no Jev request. To use the gate, start Claude Code without that override; otherwise set mode to off.';
      const stdout = renderSystemMessage(text);
      return stdout === null ? skip('host_unsupported') : { kind: 'notice', code: 'host_unsupported', stdout };
    }
    const recent = readLiveness(deps.env)?.recent ?? [];
    if (recent.length < LIVENESS_WINDOW || recent.some((e) => e.attempted)) return skip();
    const text = `jev-gate: the last ${recent.length} auto-mode admission decisions never attempted a Gate A call. Run \`jev-gate doctor\` to check the key, the depth floor and the host window.`;
    const stdout = renderSystemMessage(text);
    return stdout === null ? skip() : { kind: 'notice', code: null, stdout };
  };

  /** A6/A7: Stop is observational. It records the terminal outcome and blocks nothing, so it cannot loop. */
  const handleStop = (): HookResult => {
    if (caller.agent_id) return skip('child_caller');
    const sessionId = input.session_id;
    if (!sessionId) return skip('missing_ids');
    let outcome: JobState['current']['outcome'] = null;
    let idleBackground = false;
    updateJob(deps.env, sessionId, (prev) => {
      if (!prev || prev.current.outcome !== null) return null;
      const gen = prev.current;
      if (gen.background_job && (Object.keys(gen.active).length > 0 || !gen.background_delivery)) return null;
      idleBackground = gen.background_job === true;
      // A19: completion is the latest receipt of the one dispatch the job makes, which records what it was decided from.
      const singleDone =
        gen.execution === 'single' &&
        activeWorkers(gen).length === 0 &&
        (gen.receipts.filter((r) => r.task_id === SINGLE_TASK_ID).at(-1)?.verdict ?? null) === 'accept';
      outcome = gen.shape === 'direct' || singleDone ? 'completed' : 'incomplete';
      return { ...prev, current: { ...gen, outcome } };
    });
    trace?.write('stop', { ...base, outcome, ...(idleBackground && outcome === 'incomplete' ? { closed_reason: 'no_active_execution_after_policy_delivery' } : {}) });
    return skip();
  };

  if (input.hook_event_name === 'UserPromptSubmit') return handleUserPrompt();
  if (input.hook_event_name === 'PreToolUse') return backgroundPre(allocationPre(await handlePreToolUse()));
  if (input.hook_event_name === 'PostToolUse') return handlePostToolUse();
  if (input.hook_event_name === 'PostToolUseFailure') return handlePostToolUseFailure();
  if (input.hook_event_name === 'Stop') return handleStop();
  if (input.hook_event_name === 'SessionStart') return handleSessionStart();
  return skip();
};

declare const __JEV_HOOK_AUTORUN__: boolean;
const isMainModule = (): boolean => {
  if (typeof __JEV_HOOK_AUTORUN__ !== 'undefined' && !__JEV_HOOK_AUTORUN__) return false;
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/**
 * #48 P2: the process entrypoint, factored out so `entry.ts` can dynamically import this module and call it, instead
 * of every hook process paying this file's full static import graph (admission, allocation, plan, coordinator, ...)
 * on every invocation, including the vast majority that turn out to be `JEV_GATE_MODE=off` and do nothing at all.
 * Behavior is unchanged from the inline promise chain this replaces: a rejection from `runHook` itself (not a field
 * inside its result) is the one case treated as internal, everything else is a normal result.
 */
export const main = async (): Promise<void> => {
  const { withApiKey } = await import('./credentials.js');
  const { claudeTraceDir, claudeSetupNotice, integratedClaudePlugin, spawnTracePrune } = await import('./claude-setup.js');
  const read = await readAll(process.stdin);
  if ('code' in read) { process.stderr.write(`jev-gate: ${read.code}\n`); process.exitCode = 0; return; }
  const input = parseInput(read.text);
  const env = withApiKey(process.env);
  if (env['CLAUDE_PLUGIN_ROOT'] && !env['JEV_GATE_TRACE_DIR']) env['JEV_GATE_TRACE_DIR'] = claudeTraceDir(env);
  const notice = !('code' in input) && input.hook_event_name === 'SessionStart' && integratedClaudePlugin(env) ? claudeSetupNotice(env) : null;
  const opened = env['JEV_GATE_MODE'] !== 'off' && env['JEV_GATE_TRACE_DIR'] ? openTraceDir(env['JEV_GATE_TRACE_DIR'], env) : null;
  const result = await runHook({ stdin: (async function* () { yield read.text; })(), env, startedAt: performance.timeOrigin,
    ...(opened ? { openTrace: () => opened } : {}),
  }).catch(() => null);
  if (opened?.ok && !('code' in input)) opened.writer.finish?.({ producer: 'gate', session_id: input.session_id ?? null,
    hook_event_name: input.hook_event_name, tool_use_id: input.tool_use_id ?? null, caller: { agent_id: input.agent_id ?? null },
    internal_error: result === null,
  });
  if (result === null) {
    process.stderr.write('jev-gate: internal\n');
    process.exitCode = 0;
    return;
  }
  if (!('code' in input) && input.hook_event_name === 'SessionStart' && env['JEV_GATE_TRACE_DIR']) spawnTracePrune(env['JEV_GATE_TRACE_DIR']);
  if (notice) process.stdout.write(renderSystemMessage(notice) + '\n');
  else if (result.stdout !== null) process.stdout.write(result.stdout + '\n');
  if (result.code) process.stderr.write(`jev-gate: ${result.code}\n`);
  process.exitCode = 0;
};

if (isMainModule()) void main();
