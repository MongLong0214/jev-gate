import type { HttpReply } from '../../mods/router/hooks/client.ts';
import { JEV_MODEL } from '../../mods/router/hooks/client.ts';
import { currentAliases, hostRelease } from '../../mods/router/hooks/candidates.ts';
import type { SymbolicEffort } from '../../mods/router/hooks/models.ts';
import type { ModelTier } from '../../mods/router/hooks/policy.ts';
import { TIER_LEVELS } from '../../mods/router/hooks/policy.ts';
import type { HostPins, Router, RouterEngine } from '../../mods/router/hooks/router.ts';

/** Shaped like a key and matching nothing real. */
export const FAKE_KEY = 'sk-router-testonlynotakey';

export interface SentRequest {
  url: string;
  headers: Record<string, string>;
  state: unknown;
  questions: Record<string, { type: string; criteria: Record<string, string> | readonly string[] }>;
}

export type Responder = (req: SentRequest) => HttpReply | Promise<HttpReply>;

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

export const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

export interface FakeEngineOptions {
  respond?: Responder;
  envKey?: string | undefined;
  pins?: Partial<HostPins>;
  availableModels?: readonly string[] | undefined;
  hostBase?: string | undefined;
}

/**
 * A fake `$`: HTTP answered by `respond`, and a clock whose waits never end on their own (`expire()` ends them), so a
 * test says exactly when an assessment times out.
 */
export const fakeEngine = (o: FakeEngineOptions = {}) => {
  const sent: SentRequest[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const timers: Array<{ ms: number; resolve: () => void }> = [];
  // Read on every call, so a test can set a pin between steps as another Mod could.
  const pins: Partial<HostPins> = { ...o.pins };
  const clock = { ms: 0 };
  // A test can hold a read open with `wait`, to change something while the Router is between reads.
  const allowed: { models: readonly string[] | undefined; reads: number; wait: Promise<unknown> | null } = { models: o.availableModels, reads: 0, wait: null };
  const engine: RouterEngine = {
    fetch: async (url, init) => {
      const body = JSON.parse(init.body) as { model: string; state: unknown; questions: SentRequest['questions'] };
      if (body.model !== JEV_MODEL) throw new Error('wrong model in request');
      const req: SentRequest = { url, headers: init.headers, state: body.state, questions: body.questions };
      sent.push(req);
      if (!o.respond) throw new Error('unexpected request');
      return o.respond(req);
    },
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        timers.push({ ms, resolve });
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    envKey: async () => ('envKey' in o ? o.envKey : FAKE_KEY),
    pins: async () => ({ mainModel: false, mainEffort: false, subagentModel: false, aliasRemap: false, ...pins }),
    availableModels: async () => {
      allowed.reads++;
      if (allowed.wait) await allowed.wait;
      return allowed.models;
    },
    currentEffort: async () => 'high',
    hostBase: async () => ('hostBase' in o ? o.hostBase : '2.1.321'),
    // As the real engine: the family versions this host runs.
    modelAliases: async () => { const { haiku, sonnet, opus } = currentAliases(hostRelease('hostBase' in o ? o.hostBase : '2.1.321')); return { haiku, sonnet, opus }; },
    now: () => clock.ms,
    log: (line) => {
      if (!line.startsWith('jev-router ')) throw new Error(`unprefixed log line: ${line}`);
      logs.push(JSON.parse(line.slice('jev-router '.length)) as Record<string, unknown>);
    },
  };
  return {
    engine,
    sent,
    logs,
    pins,
    clock,
    allowed,
    expire: (): void => {
      for (const t of timers.splice(0)) t.resolve();
    },
  };
};

type Pick = [choice: string, confidence: number];

/** A valid choice: the pick at 0.9, the rest sharing 0.1. */
export const choice = (keys: readonly string[], [pick, confidence]: Pick): Record<string, unknown> => ({
  type: 'choice',
  choice: pick,
  // The pick carries its stated confidence as its probability and the rest is spread evenly, so a low confidence is a
  // low mass on every side, as the decision reads it.
  probabilities: Object.fromEntries(keys.map((k) => [k, k === pick ? confidence : (1 - confidence) / (keys.length - 1)])),
  confidence,
});

const EFFORT_LEVEL: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 3 };

/**
 * A valid score picked by label: a tier by its level description, an effort by the level that asks for it (exceptional
 * reasoning for xhigh and above). The pick carries its confidence as mass and the rest is spread evenly; `preserve` spreads all of
 * it. A label the question does not offer gives an invalid answer, as an unoffered choice would.
 */
export const score = (name: string, criteria: readonly string[], [pick, confidence]: Pick): Record<string, unknown> => {
  const n = criteria.length;
  if (pick === 'preserve') return { type: 'score', probabilities: Object.fromEntries(criteria.map((_, i) => [String(i), 1 / n])) };
  const at = name === 'tier' ? criteria.indexOf(TIER_LEVELS[pick as ModelTier] ?? '') : (EFFORT_LEVEL[pick] ?? -1);
  if (at < 0 || at >= n) return { type: 'score', probabilities: {} };
  return { type: 'score', probabilities: Object.fromEntries(criteria.map((_, i) => [String(i), i === at ? confidence : (1 - confidence) / (n - 1)])) };
};

/** Answers each question that was actually asked, from `picks`; a question without a pick is left out. */
export const answering =
  (picks: Partial<Record<'control' | 'tier' | 'effort' | 'action_risk', Pick>>, usage = { input_tokens: 900, output_tokens: 40 }): Responder =>
  (req) => ({
    status: 200,
    text: JSON.stringify({
      model: JEV_MODEL,
      answers: Object.fromEntries(
        Object.entries(req.questions).flatMap(([name, q]) => {
          const pick: Pick | undefined = picks[(name.startsWith('effort_') ? 'effort' : name === 'model' || name === 'capability' ? 'tier' : name) as keyof typeof picks];
          if (!pick) return [];
          if (name === 'capability' && !Array.isArray(q.criteria)) {
            // A role the offer lacks reads as the least capable offered option above it, as a sufficient answer would.
            const rank = ({ fast: 0, standard: 1, deep: 2, frontier: 3 } as Record<string, number>)[pick[0]];
            // Options are offered from the cheapest role up, most capable first; a host may word the top one itself.
            const offered = Object.keys(q.criteria).filter(k => k !== 'unclear').reverse();
            const option = rank === undefined ? pick[0] : offered[Math.min(rank, offered.length - 1)]!;
            return [[name, choice(Object.keys(q.criteria), [option, pick[1]])]];
          }
          if (name === 'model' && !Array.isArray(q.criteria)) {
            const family = ({ fast: 'haiku', standard: 'sonnet', deep: 'opus', frontier: 'fable' } as Record<string, string>)[pick[0]];
            const preferred = ({ fast: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5', deep: 'claude-opus-5-5', frontier: 'claude-fable-5-2' } as Record<string, string>)[pick[0]];
            const id = preferred && preferred in q.criteria ? preferred : Object.keys(q.criteria).find(id => id.startsWith(preferred + '[')) ?? '__keep__';
            return [[name, choice(Object.keys(q.criteria), [id, pick[1]])]];
          }
          if (name.startsWith('effort_') && Array.isArray(q.criteria)) {
            const words: Record<string, RegExp> = { low: /^Light reasoning/, medium: /^Ordinary reasoning/, high: /^Strong reasoning/, xhigh: /^Exceptional reasoning/, max: /^Maximum sustained/ };
            const criteria = q.criteria;
            const at = words[pick[0]] ? criteria.findIndex(text => words[pick[0]]!.test(text)) : -1;
            return [[name, { type: 'score', probabilities: at < 0 ? {} : Object.fromEntries(criteria.map((_, i) => [i, i === at ? pick[1] : (1 - pick[1]) / (criteria.length - 1)])) }]];
          }
          return [[name, Array.isArray(q.criteria) ? score(name, q.criteria, pick) : choice(Object.keys(q.criteria), pick)]];
        }),
      ),
      usage,
    }),
  });

/** Clear, ordinary, and confident: every gate open, so only the dimension answers decide. */
export const CLEAR: Partial<Record<'control' | 'action_risk', Pick>> = { control: ['task_clear', 0.97], action_risk: ['ordinary', 0.97] };

/** A `next` for a streaming hook: records what it was called with, yields one chunk, returns a result. */
export const streamNext = <E extends { model: string }>(usageModel: ((e: E) => string | null) | null = (e) => e.model, counts: Record<string, unknown> = {}) => {
  const calls: E[] = [];
  const controller = new AbortController();
  const fn = Object.assign(
    async function* (e: E): AsyncGenerator<string, { usage: { model: string } | null }> {
      calls.push(e);
      yield 'chunk';
      const model = usageModel ? usageModel(e) : null;
      return { usage: model === null ? null : { ...counts, model } };
    },
    { signal: controller.signal },
  );
  return { next: fn, calls, controller };
};

export const drain = async <C, R>(gen: AsyncGenerator<C, R>): Promise<{ chunks: C[]; result: R }> => {
  const chunks: C[] = [];
  for (;;) {
    const r = await gen.next();
    if (r.done) return { chunks, result: r.value };
    chunks.push(r.value);
  }
};

/**
 * One unassessed native turn answered by `model`, with real counts: that model then holds this conversation's prefix,
 * which is what lets the switch cost guard allow a switch to it. Its records are dropped.
 */
export const warmRoot = async (router: Router, f: { engine: RouterEngine; logs: unknown[] }, model: string, effort?: SymbolicEffort, usage: Record<string, unknown> = {}): Promise<void> => {
  router.turnStart({ turnId: 'warm', text: '' });
  await drain(router.turnStep(f.engine, { turnId: 'warm', index: 0, model, ...(effort ? { effort } : {}) }, streamNext<{ model: string }>(undefined, { input_tokens: 900, output_tokens: 20, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 1000, ...usage }).next));
  router.turnComplete({ turnId: 'warm', reason: 'answer' });
  f.logs.length = 0;
};
