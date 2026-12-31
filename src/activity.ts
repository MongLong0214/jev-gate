import { lstatSync, opendirSync, statSync } from 'node:fs';
import { codexFailureReason, verdictReason } from './worker-record.js';

import type { Env } from './config.js';
import { readTraceRecords, type TraceDirectoryReader, type TraceCache } from './explain.js';
import { readLiveness } from './liveness.js';
import { readEffectLedger } from './router-effect-store.js';
import { buildOperations, traceFeature, type ModRecord, type OperationStep, type OperationsView } from './operations.js';
import type { Host } from './host-support.js';
import { looksSecret } from './outbound-text.js';
import { memo, memoGeneration } from './memo.js';
import { activityChecks, type ActivityCheck, type ActivityInput } from './doctor-activity.js';
import { recordingStatus } from './recording.js';
import { resolveApiKey } from './credentials.js';

/**
 * A local view of calls the gate and the router already recorded. It whitelists short tokens from those records.
 * Prompt text, job files and anything that looks like a key never become a field of the snapshot.
 */

const MAX_EVENTS = 120;
const TOKEN = /^[A-Za-z0-9_.:/+@-]{1,80}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const REASON: Record<string, string> = {
  admission_context_unclear: '요청 문맥 불명확',
  admission_context_low_confidence: '독립 요청 근거 부족',
  route_not_fast: '빠른 등급 요건 불충족',

  admission_not_worth: '위임해도 계산상 이득이 없어 이 세션이 직접 처리합니다',
  admission_forbids_delegation: '요청이 위임을 금해서 직접 처리합니다',
  task_notification: '백그라운드 완료 알림이라 묻지 않습니다',
  same_turn: '진행 중인 턴에 들어온 입력이라 다시 묻지 않습니다',
  task_notification_without_request: '백그라운드 완료 알림 앞에 사용자 요청이 없어 묻지 않습니다',
  record_unread: '저장된 세션 기록을 읽지 못해 이번 턴은 원래 모델 그대로 둡니다',
  admission_external_tools: '이전 버전 규칙으로 커넥터 작업을 직접 처리했습니다',
  admission_needs_context: '요청만으로 범위를 정할 수 없어 직접 처리합니다',
  admission_abstain: 'Jev가 판단을 보류해서 직접 처리합니다',
  admission_low_confidence: '확신이 낮아서 더 강한 모델로 올리지 않고 직접 처리합니다',
  admission_invalid: '응답을 읽을 수 없어 직접 처리합니다',
  admission_tie: '답이 갈려서 직접 처리합니다',
  admission_forced: '벤치가 오케스트레이션을 강제했습니다',
  admission_answer_only: '예전 규칙으로 직접 처리했습니다',
  admission_too_small: '예전 규칙으로 일이 작아 직접 처리했습니다',
  depth_below_floor: '컨텍스트가 floor보다 얕아서 묻지 않고 직접 처리합니다',
  depth_unknown: '컨텍스트 깊이를 읽지 못해 묻지 않고 직접 처리합니다',
  key_missing: 'TypeSafe 키가 없어 묻지 않습니다',
  prompt_id_absent: '프롬프트 id가 없어 게이트가 동작하지 않습니다',
  host_unsupported: '이 호스트에서는 오케스트레이션을 시작하지 않습니다',
  mode_native: 'native 모드라 등급을 바꾸지 않습니다',
  mode_off: '게이트가 꺼져 있습니다',
  pinned: '모델이 고정되어 바꾸지 않습니다',
  model_pinned: '모델이 고정되어 바꾸지 않습니다',
  effort_pinned: 'effort가 고정되어 바꾸지 않습니다',
  incoming_divergence: '들어온 값이 예상과 달라 바꾸지 않습니다',
  no_task_text: '맡길 문장이 없어 묻지 않습니다',
  model_mismatch: '요청한 모델과 실제로 돈 모델이 다릅니다',
  model_unobserved: '끝난 뒤 모델을 확인하지 못했습니다',
  not_asked: '묻지 않았습니다',
  child_step_model_fixed: '자식 단계는 생성 때 정한 모델을 유지합니다',
  applied: '적용했습니다',
};

export interface ActivityEvent {
  at: string;
  kind: 'asked' | 'skipped' | 'follow';
  title: string;
  call: string;
  used: string;
}

export interface ActivitySnapshot {
  host: Host | 'mixed';
  at: string;
  traceDir: string | null;
  traceFiles: number;
  unreadable: number;
  liveness: { recorded: number; attempted: number; lastReason: string | null } | null;
  jevCalls: number;
  /** Jev answered 402 and nothing has succeeded since: the account is out of credit. */
  credit: { exhausted: boolean; at: string | null };
  direct: number;
  orchestrated: number;
  routerChanges: number;
  events: ActivityEvent[];
  operations: OperationsView;
  /** Doctor is the sole authority; no prose or free-form trace fields leave these checks. */
  activity24h: Record<Host | 'all', Array<Pick<ActivityCheck, 'feature' | 'level' | 'metrics'> & { current?: Pick<OperationStep, 'model' | 'receipt' | 'at'> & { host?: Host; runId: string } }>>;
  /** The turn on screen. An intent with no result yet is `working` until the result file appears. */
  live: LiveBoard;
  notes: string[];
}

export interface LiveStep {
  id: string;
  at: string;
  state: 'active' | 'done';
  title: string;
  line: string;
}

export interface LiveBoard {
  mode: 'working' | 'waiting';
  /** When `working`, the open step's timestamp. The page ticks elapsed time from this. */
  since: string | null;
  /** Newest step anywhere. The page ticks idle time from this while waiting. */
  lastAt: string | null;
  /** Which call is open, such as 게이트 A. Null while waiting. */
  stage: string | null;
  headline: string;
  detail: string;
  /** Chronological steps of the turn being shown. */
  steps: LiveStep[];
  earlier: Array<{ at: string; title: string; detail: string }>;
  sig: string;
}

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const sub = (r: Rec, k: string): Rec | null => (isRecord(r[k]) ? r[k] : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A recorded token. Spaces and long text stay out, so a prompt cannot ride along in a reason field. */
// Metadata identifiers reject even truncated/embedded sk- fragments. Prose screening keeps prefix mentions and task-id usable.
const safeToken = memo((v: string): string | null => TOKEN.test(v) && !looksSecret(v) && !v.toLowerCase().includes('sk-') ? v : null);
const token = (v: unknown): string | null => typeof v === 'string' ? safeToken(v) : null;

const iso = (v: unknown): string => (typeof v === 'string' && ISO.test(v) ? v : '');

const reasonText = (v: unknown): string | null => {
  const code = token(v);
  if (code === null) return null;
  return REASON[code] ?? code;
};

const thousands = (n: number): string => Math.round(n).toLocaleString('en-US');

const isSymlink = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

const readableDir = (path: string | null): boolean => {
  if (path === null || isSymlink(path)) return false;
  try {
    if (!statSync(path).isDirectory()) return false;
    // Opening is the readability check; listing a long history on every refresh is not.
    opendirSync(path).closeSync();
    return true;
  } catch {
    return false;
  }
};

const jevCall = (r: Rec): { kind: 'asked' | 'skipped'; call: string } => {
  if (r['known_not_sent'] === true || r['attempted'] === false) {
    const why = reasonText(sub(r, 'decision')?.['reason'] ?? r['skip_code']);
    return { kind: 'skipped', call: why ? `Jev에 보내지 않음. ${why}` : 'Jev에 보내지 않음' };
  }
  const http = sub(r, 'http');
  const jev = sub(r, 'jev');
  const usage = jev ? sub(jev, 'usage') : null;
  const model = jev ? token(jev['model']) : null;
  const status = http ? num(http['status']) : null;
  const ms = http ? num(http['duration_ms']) : null;
  const input = usage ? num(usage['input_tokens']) : null;
  const output = usage ? num(usage['output_tokens']) : null;
  const parts = ['Jev에 물어봄'];
  if (model) parts.push(model);
  if (status !== null) parts.push(`HTTP ${status}`);
  if (ms !== null) parts.push(`${Math.round(ms)}ms`);
  if (input !== null || output !== null) parts.push(`입력 ${input ?? '?'} / 출력 ${output ?? '?'}`);
  else if (r['attempted'] === true) parts.push('사용량은 기록되지 않음');
  return { kind: 'asked', call: parts.join(' · ') };
};

const priceText = (r: Rec): string | null => {
  const est = sub(r, 'estimate');
  if (!est) return null;
  const turns = num(est['turns']);
  const saving = num(est['saving_tokens']);
  if (turns === null || saving === null) return null;
  return `가격 계산 ${Number(turns.toFixed(1))}턴, ${thousands(saving)}토큰. 측정된 절감이 아닙니다`;
};

const gateEvent = (r: Rec): ActivityEvent | null => {
  const phase = token(r['phase']);
  const at = iso(r['written_at']);
  if (phase === 'admission_result') {
    const call = jevCall(r);
    const decision = sub(r, 'decision');
    const shape = decision ? token(decision['shape']) : null;
    const why = decision ? reasonText(decision['reason']) : null;
    const shapeText = shape === 'orchestrated' ? '워커에게 작업을 맡깁니다' : shape === 'direct' ? '이 세션이 이어서 처리합니다' : null;
    const price = priceText(r);
    // The skip line already carries the reason, so the second line only says what the session did.
    const used = call.kind === 'skipped' ? '원래 호출을 유지합니다' : [why ?? shapeText, why && shape === 'orchestrated' ? shapeText : null, price].filter((x): x is string => x !== null).join(' · ');
    return { at, kind: call.kind, title: '게이트 A', call: call.call, used: used || '기록된 결정이 없습니다' };
  }
  if (phase === 'pre_result') {
    const call = jevCall(r);
    const decision = sub(r, 'decision');
    const action = decision ? token(decision['action']) : null;
    const tier = decision ? token(decision['tier']) : null;
    const model = decision ? token(decision['model']) : null;
    const called = token(r['called_tier']);
    const role = `작업 ${token(r['task_id']) ?? '?'}`;
    const why = decision ? reasonText(decision['reason']) : null;
    let used: string;
    const allocation = sub(r, 'allocation');
    const selected = token(allocation?.['selected_model']);
    if (selected) {
      const edit = allocation ? sub(allocation, 'effort_edit') : null;
      used = `${role}: ${selected} 선택 · ${edit?.['kind'] === 'set' ? `effort ${token(edit['value']) ?? '미관측'}` : edit?.['kind'] === 'omit' ? 'effort 필드 생략' : 'effort 유지'} · 실행 확인은 별도`;
    }
    else if (action === 'preserve') used = `${role}: 호출된 ${called ?? tier ?? '?'} 등급을 유지합니다`;
    else if (action === 'patch' && tier && called && tier !== called) used = `${role}: ${called}에서 ${tier}로 바꿉니다${model ? ` (${model})` : ''}`;
    else if (action === 'patch') used = `${role}: ${tier ?? '?'} 등급으로 호출합니다${model ? ` (${model})` : ''}`;
    else used = `${role}: ${action ?? '결정 없음'} ${tier ?? ''}`.trim();
    if (why) used = `${used}. ${why}`;
    return { at, kind: call.kind, title: '워커 등급', call: call.call, used };
  }
  if (phase === 'post') {
    const verdict = token(r['verdict']) ?? '판정 없음';
    const why = verdictReason(verdict, r['verdict_reason'])?.[1];
    const resolved = token(r['resolved_model']);
    const v = sub(r, 'verification');
    const transcript = v ? token(v['transcript']) : null;
    const blocks = ['contradicted', 'unobserved', 'stale'].filter((k) => Array.isArray(v?.[k]) && (v[k] as unknown[]).length > 0);
    return {
      at,
      kind: 'follow',
      title: '워커 결과',
      call: 'Jev 호출이 아닙니다. 워커가 끝난 뒤의 기록입니다',
      used: `워커 보고 ${verdict}${why ? `. ${why}` : ''}${resolved ? `. 호스트 모델 ${resolved}` : ''}${transcript ? `. 검사 기록 ${transcript}` : ''}${blocks.length ? `. 막힌 검사 ${blocks.join(', ')}` : ''}`,
    };
  }
  if (phase === 'stop') {
    const outcome = token(r['outcome']);
    // A normal completion is one line per prompt and hides the decision above it. Keep only an ending that is not done.
    if (outcome === null || outcome === 'completed' || outcome === 'done') return null;
    return { at, kind: 'follow', title: '턴 종료', call: 'Jev 호출이 아닙니다', used: `게이트가 이 턴을 끝내지 못했습니다 (${outcome})` };
  }
  if (phase === 'failure') {
    const line = codexFailureReason(r) ?? verdictReason('', r['verdict_reason'])?.[1];
    return { at, kind: 'follow', title: '실패', call: 'Jev 호출이 아닙니다', used: line ? `호스트가 실패를 보고했습니다 (${line})` : '호스트가 실패를 보고했습니다' };
  }
  return null;
};

const ROUTER_TITLE: Record<string, string> = {
  router: '라우터 준비',
  prepared: '라우터 · 요청 전달 준비',
  budget_timeout: '라우터 · 준비 예산 종료',
  root: '라우터 · 루트 턴',
  root_result: '라우터 · 루트 턴 결과',
  root_stop: '라우터 · 루트 턴 유지',
  child: '라우터 · 서브에이전트',
  child_stop: '라우터 · 서브에이전트 유지',
  spawn: '라우터 · 스폰',
  spawn_stop: '라우터 · 스폰 유지',
  spawn_result: '라우터 · 스폰 결과',
  spawn_native_result: '라우터 · 기존 설정 생성 결과',
  child_result: '라우터 · 실제 서브에이전트 응답',
  late: '라우터 · 늦은 응답',
};

const routerEvent = (r: Rec, at: string): ActivityEvent | null => {
  const event = token(r['event']);
  if (event === null) return null;
  const usage = sub(r, 'usage');
  const input = usage ? num(usage['input'] ?? usage['input_tokens']) : null;
  const output = usage ? num(usage['output'] ?? usage['output_tokens']) : null;
  const spent = input !== null || output !== null ? `입력 ${input ?? '?'} / 출력 ${output ?? '?'}` : null;
  const skipped = token(r['skipped']);
  let kind: ActivityEvent['kind'] = 'follow';
  let call: string;
  if (r['sent'] === true) {
    kind = 'asked';
    call = spent ? `Jev에 물어봄 · ${spent}` : 'Jev에 물어봄 · 사용량은 기록되지 않음';
  } else if (r['sent'] === false || skipped) {
    kind = 'skipped';
    call = skipped ? `Jev에 보내지 않음 (${skipped})` : 'Jev에 보내지 않음';
  } else if (event === 'router') {
    const key = r['key'];
    const keyText = key === 'present' ? '키가 있습니다' : key === 'absent' || key === 'missing' || key === 'invalid' ? '키가 없습니다' : '키 상태는 기록되지 않았습니다';
    call = `호출 전 준비. ${keyText}`;
  } else {
    call = '이 줄은 호출이 아니라 그 다음 기록입니다';
  }
  const from = sub(r, 'from');
  const patch = sub(r, 'patch');
  const reasons = sub(r, 'reasons');
  const applied = isRecord(r['applied']) ? r['applied'] : null;
  const bits: string[] = [];
  if (event === 'prepared') bits.push('요청 전 점검 기록 · 실행 완료와 적용 성공은 아직 확인되지 않음');
  if (num(r['preparation_ms']) !== null) bits.push(`Router 준비 ${num(r['preparation_ms'])}ms · Jev 응답 시간과 별도`);
  const fromModel = from ? token(from['model']) : null;
  const fromEffort = from ? token(from['effort']) : null;
  if (fromModel || fromEffort) bits.push(`들어오기 전 ${[fromModel, fromEffort].filter((x): x is string => x !== null).join(' · ')}`);
  const patchEffort = patch ? token(patch['effort']) : token(r['patch']);
  if (patchEffort) bits.push(`effort를 ${patchEffort}로 바꿉니다`);
  const effortReason = reasons ? token(reasons['effort']) : null;
  const modelReason = reasons ? token(reasons['model']) : null;
  if (modelReason === 'not_asked') bits.push('모델은 묻지 않습니다');
  else if (modelReason) bits.push(reasonText(modelReason) ?? modelReason);
  if (effortReason && effortReason !== 'applied') bits.push(reasonText(effortReason) ?? effortReason);
  const appliedEffort = applied ? token(applied['effort']) : null;
  if (appliedEffort) bits.push(`적용된 effort ${appliedEffort}`);
  const observed = token(r['observed']);
  if (observed) bits.push(`호스트가 보고한 모델 ${observed}`);
  const why = reasonText(r['reason']);
  if (why) bits.push(why);
  return { at, kind, title: ROUTER_TITLE[event] ?? `라우터 · ${event}`, call, used: bits.join(' · ') || '기록된 변경이 없습니다' };
};

const routerChanged = (r: Rec): boolean => {
  const reasons = sub(r, 'reasons');
  if (reasons && (reasons['effort'] === 'applied' || reasons['model'] === 'applied')) return true;
  const patch = sub(r, 'patch');
  if (patch && token(patch['effort'])) return true;
  if (token(r['patch'])) return true;
  return false;
};

const NOTES = [
  '프롬프트 원문, API 키, 작업 파일은 읽지 않습니다.',
  '가격의 토큰 수는 게이트가 위임을 고를 때 쓴 계산이고, 측정된 절감이나 청구액이 아닙니다.',
  'Compact·Router는 기본 로컬 기록을 사용합니다.',
];

/** A result file is written after the HTTP call. Past this, an intent with no result is not still in flight. */
const OPEN_FOR_MS = 8_000;

const INTENT_RESULT: Record<string, string> = {
  admission_intent: 'admission_result',
  pre_intent: 'pre_result',
};

const ROUTER_OPEN = new Set(['root', 'child', 'spawn']);
const ROUTER_CLOSE = new Set(['root_result', 'root_stop', 'child_stop', 'spawn_result', 'spawn_stop', 'spawn_native_result', 'late']);

const turnKey = (r: Rec): string => {
  const session = token(r['session_id']);
  const prompt = token(r['prompt_id']);
  if (session && prompt) return `${session}/${prompt}`;
  const id = token(r['request_id']);
  if (id) return `request:${id}`;
  return `lone:${iso(r['written_at'])}:${token(r['phase']) ?? ''}`;
};

const phaseTitle = (r: Rec): string => {
  const phase = token(r['phase']);
  if (phase === 'admission_intent' || phase === 'admission_result') return '게이트 A';
  if (phase === 'pre_intent' || phase === 'pre_result') return '워커 등급';
  return phase ?? '기록';
};

const fresh = (at: string, now: number): boolean => {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return false;
  const age = now - t;
  return age < OPEN_FOR_MS && age > -2_000;
};

const stepLine = (ev: ActivityEvent): string => (ev.call ? `${ev.call}. ${ev.used}` : ev.used);

/**
 * One turn, as stages. An intent stays active until its result file arrives, which is the gap while Jev is in flight.
 * A result replaces that stage instead of adding a second card.
 */
const buildLive = (records: Rec[], routerRows: Array<{ at: string; rec: Rec }>, now: number): LiveBoard => {
  const resultByRequest = new Map<string, Rec>();
  for (const r of records) {
    const phase = token(r['phase']);
    const id = token(r['request_id']);
    if (phase && id && phase.endsWith('_result')) resultByRequest.set(`${id}:${phase}`, r);
  }
  const steps: Array<LiveStep & { turn: string }> = [];
  for (const r of records) {
    const phase = token(r['phase']);
    if (!phase || !traceFeature(phase) || INTENT_RESULT[phase]) continue;
    const ev = gateEvent(r);
    const at = ev?.at || iso(r['written_at']);
    if (ev) {
      steps.push({ id: token(r['request_id']) ?? token(r['invocation_id']) ?? `${phase}:${at}`, at, state: 'done', title: ev.title, line: stepLine(ev), turn: turnKey(r) });
    } else if (phase.endsWith('_result')) {
      const call = jevCall(r);
      steps.push({ id: token(r['request_id']) ?? `${phase}:${at}`, at, state: 'done', title: phaseTitle(r), line: call.call, turn: turnKey(r) });
    }
  }
  for (const r of records) {
    const phase = token(r['phase']);
    const expect = phase ? INTENT_RESULT[phase] : undefined;
    if (!phase || !expect) continue;
    const id = token(r['request_id']);
    const at = iso(r['written_at']);
    if (id && resultByRequest.has(`${id}:${expect}`)) continue;
    const open = fresh(at, now);
    steps.push({
      id: id ?? `intent:${phase}:${at}`,
      at,
      state: open ? 'active' : 'done',
      title: phaseTitle(r),
      line: open ? 'Jev에 보냈습니다. 응답을 기다리는 중입니다' : '응답 기록이 없습니다',
      turn: turnKey(r),
    });
  }
  const routerClosures = new Map<string, string>();
  const routerIdentity = (row: { rec: Rec }): string => JSON.stringify([row.rec['session_id'] ?? 'legacy', row.rec['turn']]);
  for (const row of routerRows) if (ROUTER_CLOSE.has(token(row.rec['event']) ?? '') && token(row.rec['turn'])) {
    const key = routerIdentity(row);
    if ((routerClosures.get(key) ?? '') < row.at) routerClosures.set(key, row.at);
  }
  for (const row of routerRows) {
    const event = token(row.rec['event']);
    const ev = event ? routerEvent(row.rec, row.at) : null;
    if (!event || !ev) continue;
    const turnToken = token(row.rec['turn']);
    const turnId = turnToken ?? row.at;
    const closed = turnToken !== null && ROUTER_OPEN.has(event) && (routerClosures.get(routerIdentity(row)) ?? '') >= row.at;
    const open = ROUTER_OPEN.has(event) && row.rec['sent'] === true && !closed && fresh(row.at, now);
    steps.push({
      id: `router:${turnId}:${event}:${row.at}`,
      at: row.at,
      state: open ? 'active' : 'done',
      title: ev.title,
      line: open ? 'Jev에 보냈습니다. 응답을 기다리는 중입니다' : stepLine(ev),
      turn: `router:${turnId}`,
    });
  }

  const idle = (detail: string): LiveBoard => ({
    mode: 'waiting',
    since: null,
    lastAt: null,
    stage: null,
    headline: '다음 호출을 기다리는 중',
    detail,
    steps: [],
    earlier: [],
    sig: `waiting\n${detail}`,
  });
  if (steps.length === 0) return idle('아직 기록이 없습니다');

  // The first of a stable newest-first sort, in one pass.
  const newest = steps.reduce((best, s) => (s.at.localeCompare(best.at) || s.id.localeCompare(best.id)) > 0 ? s : best, steps[0]!);
  const active = steps.filter((s) => s.state === 'active').sort((a, b) => b.at.localeCompare(a.at));
  const turn = active[0]?.turn ?? newest.turn;
  const mine = steps.filter((s) => s.turn === turn).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const working = mine.some((s) => s.state === 'active');
  const focus = [...mine].reverse().find((s) => s.state === 'active') ?? mine[mine.length - 1];
  const lastOf = new Map<string, LiveStep & { turn: string }>();
  for (const s of steps) {
    const prev = lastOf.get(s.turn);
    if (!prev || prev.at < s.at || (prev.at === s.at && prev.id < s.id)) lastOf.set(s.turn, s);
  }
  const earlier = [...lastOf.values()]
    .filter((s) => s.turn !== turn)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6)
    .map((s) => ({ at: s.at, title: s.title, detail: s.line }));
  const extra = new Set(active.map((s) => s.turn)).size - (working ? 1 : 0);
  const detail = `${focus?.line ?? ''}${extra > 0 ? ` 다른 호출 ${extra}건도 진행 중입니다` : ''}`;
  const boardSteps = mine.map(({ id, at, state, title, line }) => ({ id, at, state, title, line }));
  const sig = [working ? 'working' : 'waiting', ...boardSteps.map((s) => `${s.id}\t${s.state}\t${s.line}`), ...earlier.map((e) => `${e.at}\t${e.title}`)].join('\n');
  return {
    mode: working ? 'working' : 'waiting',
    since: working ? (focus?.at ?? null) : null,
    lastAt: newest.at || null,
    stage: working ? (focus?.title ?? null) : null,
    headline: working ? 'Jev에 묻는 중' : '다음 호출을 기다리는 중',
    detail,
    steps: boardSteps,
    earlier,
    sig,
  };
};

// Reader records stay the same objects until their file changes, so the rows derived from them can be reused. Almost every
// record names its host; only the others are copied, as a second copy of the history would be most of its memory.
const hosted = new WeakMap<Rec, Rec>();
const withHost = (original: Rec, host: Host): Rec => {
  if (original['host'] != null) return original;
  let r = hosted.get(original);
  if (r?.['host'] !== host) hosted.set(original, r = { ...original, host });
  return r;
};
const modRows = new WeakMap<Rec, ModRecord>();

/** One trace directory's share of a snapshot. A reader returns the same records while no file changed and extends them when
 * new files arrive (`TraceDirectoryReader.read`), so a rebuild derives rows only for records it has not seen. */
interface SourceRows {
  records: Rec[]; host: Host; only: Host | undefined; feed: boolean;
  gate: Rec[]; mods: ModRecord[]; gateEvents: ActivityEvent[]; routerEvents: ActivityEvent[];
  jevCalls: number; direct: number; orchestrated: number; routerChanges: number; assessed: ModRecord | null; hosts: Set<Host>;
}
const sourceRows = new WeakMap<TraceDirectoryReader, Map<string, SourceRows>>();
const deriveRows = (records: Rec[], host: Host, only: Host | undefined, feed: boolean, known: SourceRows | undefined): SourceRows => {
  let rows = known && known.host === host && known.only === only && known.feed === feed && known.records.length <= records.length ? known : undefined;
  if (rows && rows.records !== records) for (let i = 0; i < rows.records.length; i++) if (rows.records[i] !== records[i]) { rows = undefined; break; }
  rows ??= { records: [], host, only, feed, gate: [], mods: [], gateEvents: [], routerEvents: [], jevCalls: 0, direct: 0, orchestrated: 0, routerChanges: 0, assessed: null, hosts: new Set() };
  for (let i = rows.records.length; i < records.length; i++) {
    const r = withHost(records[i]!, host), shown = r['host'] === 'codex' ? 'codex' : 'claude';
    if (only && shown !== only) continue;
    rows.hosts.add(shown);
    const phase = token(r['phase']);
    if (phase && ['mod_router', 'mod_compact', 'claude_router', 'claude_compact'].includes(phase)) {
      let row = modRows.get(r);
      if (!row) {
        const { host: _host, session_id: _session, phase: _phase, version: _version, invocation_id: _id, written_at: _at, ...fields } = r;
        row = { component: phase.replace(/^(mod|claude)_/, '') as ModRecord['component'], at: token(r['written_at']) ?? String(r['written_at'] ?? ''), rec: { ...fields, session_id: r['session_id'] } };
        modRows.set(r, row);
      }
      rows.mods.push(row);
      if (row.component !== 'router') continue;
      if (row.rec['sent'] === true) rows.jevCalls++;
      if (routerChanged(row.rec)) rows.routerChanges++;
      // After a 402 the router refuses later calls locally (credential_refused), so exhaustion holds until a call succeeds.
      if (['ok', 'payment_required'].includes(String(row.rec['assessment'])) && (!rows.assessed || row.at.localeCompare(rows.assessed.at) > 0)) rows.assessed = row;
      const event = feed ? routerEvent(row.rec, row.at) : null;
      if (event) rows.routerEvents.push(event);
      continue;
    }
    // A Mod record is read as its row only. Passed on as a record too, it showed nothing and kept an empty build of its own.
    rows.gate.push(r);
    if (phase === 'admission_result') {
      if (r['attempted'] === true) rows.jevCalls++;
      const shape = token(sub(r, 'decision')?.['shape']);
      if (shape === 'direct') rows.direct++;
      else if (shape === 'orchestrated') rows.orchestrated++;
    } else if ((phase === 'pre_result' || phase === 'codex_compact' && r['stage'] === 'selection_result') && r['attempted'] === true) rows.jevCalls++;
    const event = feed ? gateEvent(r) : null;
    if (event) rows.gateEvents.push(event);
  }
  rows.records = records;
  return rows;
};

/** A dashboard's day summary between rebuilds. `due` is when one reused over newer records is computed again; `edge`,
 * set by the caller, is when the records last read change the summary without a new one (a record leaves the day). */
export interface ChecksMemo { at: number; settings: string; checks: Partial<Record<Host | 'all', ActivityCheck[]>>; due: number; edge: number }
export const checksMemo = (): ChecksMemo => ({ at: -Infinity, settings: '', checks: {}, due: Infinity, edge: Infinity });
export const CHECKS_MS = 10_000;

export const loadActivity = (opts: { traceDir: string | null; traceDirs?: readonly { host: Host; dir: string }[] | undefined; env: Env; now?: Date; host?: Host; traceCache?: TraceCache; traceReader?: TraceDirectoryReader; feed?: boolean; checks?: ChecksMemo }): ActivitySnapshot => {
  memoGeneration();
  const notes = [...NOTES];
  // The dashboard draws neither the event list nor the live board, and both cost a pass over every record.
  const feed = opts.feed !== false;
  const sources: SourceRows[] = [];
  let traceFiles = 0;
  let unreadable = 0;
  const traces: ActivityInput['traces'] = {};
  const traceDirs = opts.traceDirs ?? (opts.traceDir ? [{ host: opts.host ?? 'claude', dir: opts.traceDir }] : []);
  const traceAvailable = traceDirs.some(source => readableDir(source.dir));

  for (const source of traceDirs) {
    if (isSymlink(source.dir)) { notes.push('추적 디렉터리가 심볼릭 링크라 읽지 않습니다.'); continue; }
    const read = opts.traceReader ? opts.traceReader.read(source.dir) : readTraceRecords(source.dir, opts.traceCache);
    traceFiles += read.records.length;
    unreadable += read.unreadable;
    if (read.unreadable > 0) notes.push(`추적 파일 ${read.unreadable}개는 읽지 못했습니다.`);
    let known = opts.traceReader && sourceRows.get(opts.traceReader);
    if (opts.traceReader && !known) sourceRows.set(opts.traceReader, known = new Map());
    const rows = deriveRows(read.records, source.host, opts.host, feed, known?.get(source.dir));
    known?.set(source.dir, rows);
    sources.push(rows);
    for (const r of read.records) {
      const host = r['host'] === 'codex' || r['host'] === 'claude' ? r['host'] : source.host;
      (traces[host] ??= { records: [], unreadable: 0 }).records.push(r);
    }
    (traces[source.host] ??= { records: [], unreadable: 0 }).unreadable += read.unreadable;
  }
  // concat sizes each list once; the history is copied on every rebuild.
  const gateRecords = ([] as Rec[]).concat(...sources.map(rows => rows.gate)), modRecords = ([] as ModRecord[]).concat(...sources.map(rows => rows.mods));
  const events = ([] as ActivityEvent[]).concat(...sources.map(rows => rows.gateEvents), ...sources.map(rows => rows.routerEvents));
  let jevCalls = 0, direct = 0, orchestrated = 0, routerChanges = 0, assessed: ModRecord | null = null;
  const hosts = new Set<Host>();
  for (const rows of sources) {
    jevCalls += rows.jevCalls; direct += rows.direct; orchestrated += rows.orchestrated; routerChanges += rows.routerChanges;
    for (const h of rows.hosts) hosts.add(h);
    // The newest assessed call decides; the first source keeps a tie, as one pass over every Router row would.
    if (rows.assessed && (!assessed || rows.assessed.at.localeCompare(assessed.at) > 0)) assessed = rows.assessed;
  }

  events.sort((a, b) => b.at.localeCompare(a.at));
  const now = opts.now ?? new Date();
  const liveness = opts.host === 'codex' ? null : readLiveness(opts.env);
  const effect = opts.host === 'codex' ? null : readEffectLedger(traceDirs.find(source => source.host === 'claude')?.dir);
  const host = opts.host ?? (hosts.size > 1 ? 'mixed' : hosts.has('codex') ? 'codex' : 'claude');
  let credit: ActivitySnapshot['credit'] = { exhausted: false, at: null };
  if (assessed?.rec['assessment'] === 'payment_required') credit = { exhausted: true, at: assessed.at };
  const operations = buildOperations(gateRecords, modRecords, now, {
    trace: traceAvailable,
    ...(host === 'codex' ? { host } : {}),
  });
  const recording = recordingStatus(opts.env).enabled, keyPresent = !!resolveApiKey(opts.env);
  const currentRouter = (only?: Host): NonNullable<ActivitySnapshot['activity24h']['all'][number]['current']> | undefined => {
    const step = operations.feed.find(s => s.feature === 'router' && s.routing?.scope === 'root' && (s.model || s.receipt?.choice) && (!only || s.host === only));
    return step ? { at: step.at, ...(step.host ? { host: step.host } : {}), runId: step.runId, ...(step.model ? { model: step.model } : {}), ...(step.receipt ? { receipt: step.receipt } : {}) } : undefined;
  };
  // The day summary rescans every record of the day: in a real 48 h history it was two thirds of each dashboard rebuild.
  // While records stream in, a dashboard reuses it for up to CHECKS_MS, then computes it once more (`due`).
  const memo = opts.checks, settings = `${recording}|${keyPresent}|${JSON.stringify(effect)}`;
  const fresh = !memo || memo.settings !== settings || now.getTime() - memo.at >= CHECKS_MS || now.getTime() >= memo.edge;
  if (memo) { if (fresh) Object.assign(memo, { at: now.getTime(), settings, checks: {}, due: Infinity }); else memo.due = memo.at + CHECKS_MS; }
  const checksOf = (only?: Host): ActivityCheck[] => {
    const kept = !fresh ? memo?.checks[only ?? 'all'] : undefined;
    if (kept) return kept;
    const value = activityChecks({ traces: only ? { [only]: traces[only] } : traces,
      now: now.getTime(), installed: null, recording, keyPresent, codexOwner: null, liveness: only === 'codex' ? null : liveness, effect: only === 'codex' ? null : effect });
    if (memo) memo.checks[only ?? 'all'] = value;
    return value;
  };
  const check = (only?: Host): ActivitySnapshot['activity24h']['all'] => checksOf(only)
    .filter(c => c.feature && c.metrics).map(c => {
      const current = c.feature === 'router' ? currentRouter(only) : undefined;
      return { feature: c.feature!, level: c.level, metrics: c.metrics!, ...(current ? { current } : {}) };
    });
  const claudeActivity = check('claude'), codexActivity = check('codex');
  return {
    host,
    at: now.toISOString(),
    traceDir: opts.traceDir,
    traceFiles,
    unreadable,
    liveness: liveness ? { recorded: liveness.recent.length, attempted: liveness.recent.filter((e) => e.attempted).length, lastReason: token(liveness.recent.at(-1)?.reason ?? null) } : null,
    jevCalls,
    credit,
    direct,
    orchestrated,
    routerChanges,
    events: events.slice(0, MAX_EVENTS),
    operations,
    activity24h: { all: !traces.codex?.records.length ? claudeActivity : !traces.claude?.records.length ? codexActivity : check(), claude: claudeActivity, codex: codexActivity },
    live: feed ? buildLive(gateRecords, modRecords.flatMap(row => row.component === 'router' ? [{ at: row.at, rec: row.rec }] : []), now.getTime()) : buildLive([], [], now.getTime()),
    notes,
  };
};
