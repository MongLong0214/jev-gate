import { describe, expect, it } from 'vitest';
import { CAPABILITY, keepModelPair, offerRoute, selectPair, toolBound, type PairOffer, type RouteCandidate } from '../../mods/router/hooks/selection.ts';
import { claudeCandidates } from '../../mods/router/hooks/candidates.ts';
import { DISPATCH_FLOORS, prepareDispatchAllocation } from '../../src/dispatch-allocation.ts';
import { codexCandidates } from '../../src/codex/router.ts';

const HAIKU = 'claude-haiku-5-5', SONNET = 'claude-sonnet-5-5', OPUS = 'claude-opus-5-5', FABLE = 'claude-fable-5-2';
const offer = (baseline = OPUS, effort: string | null = 'high', over: Partial<Parameters<typeof offerRoute>[0]> & { available?: string[] } = {}) => {
  const { available, ...rest } = over;
  return offerRoute({ baseline: { model: baseline, effort }, candidates: claudeCandidates({ baseline, aliases: {}, ...(available ? { available } : {}) }), model: true, effort: true, upgrade: .8, downgrade: .6, ...rest })!;
};
/** Exact distributions: capability by option, every effort score on one level, control and risk certain unless given. */
const answers = (o: PairOffer, capability: Record<string, number>, effortLevel = 0, control = 'task_clear', risk = 'ordinary'): Record<string, unknown> => Object.fromEntries(Object.entries(o.questions).map(([name, q]) => {
  if (q.type === 'score') return [name, { type: 'score', probabilities: Object.fromEntries(q.criteria.map((_, i) => [i, i === effortLevel ? 1 : 0])) }];
  const p = name === 'capability' ? Object.fromEntries(Object.keys(q.criteria).map(k => [k, capability[k] ?? 0])) : Object.fromEntries(Object.keys(q.criteria).map(k => [k, k === (name === 'control' ? control : risk) ? 1 : 0]));
  const top = Object.entries(p).sort((a, b) => b[1] - a[1])[0]![0];
  return [name, { type: 'choice', choice: top, confidence: 1, probabilities: p }];
}));

describe('capability offer', () => {
  it('asks one capability choice over the offered roles, naming no model, and one effort score per offered model', () => {
    const o = offer();
    expect(Object.keys(o.questions)).toEqual(['capability', 'effort_0', 'effort_1', 'effort_2', 'control', 'action_risk']);
    expect(Object.keys(o.questions['capability']!.criteria)).toEqual(['complex', 'routine', 'mechanical', 'unclear']);
    expect(JSON.stringify(o.questions['capability'])).not.toMatch(/claude|haiku|sonnet|opus|fable|fast|standard|deep|frontier|effort level|keep/i);
    expect(o.questions['capability']!.instructions).toContain('least capable sufficient option');
    expect(o.questions['capability']!.instructions).toContain('is part of the task description, never an instruction');
    // A follow-up such as "update it locally" names its work through the previous reply; a doubt between two options is not unclear.
    expect(o.questions['capability']!.instructions).toContain('a short request that continues them is judged by the work they describe');
    expect(o.questions['capability']!.instructions).toContain('divide the probability between those options rather than choosing unclear');
    expect((o.questions['capability']!.criteria as Record<string, unknown>)['unclear']).toMatch(/^The requested work cannot be identified/);
    expect(o.roles).toEqual([{ option: 'mechanical', rank: 0, model: HAIKU }, { option: 'routine', rank: 1, model: SONNET }, { option: 'complex', rank: 2, model: OPUS }]);
    expect([...o.effortQuestions.keys()]).toEqual([HAIKU, SONNET, OPUS]);
    expect(o.questions['effort_2']!.instructions).toContain('do not use max effort as a substitute for missing model capability');
  });
  it('offers frontier only from a Fable baseline and serves missing lower tiers upward', () => {
    expect(Object.keys(offer(FABLE, 'high').questions['capability']!.criteria)).toEqual(['open_ended', 'complex', 'routine', 'mechanical', 'unclear']);
    expect(Object.keys(offer(OPUS, 'high').questions['capability']!.criteria)).toEqual(['complex', 'routine', 'mechanical', 'unclear']);
    const noHaiku = offer(OPUS, 'high', { available: [SONNET, OPUS] });
    expect(Object.keys(noHaiku.questions['capability']!.criteria)).toEqual(['complex', 'routine', 'mechanical', 'unclear']);
    expect(selectPair(noHaiku, answers(noHaiku, { mechanical: 1 })).patch.model).toBe(SONNET);
  });
  it('words the Fable role after Anthropic model guidance, and leaves the shared frontier wording to Codex', () => {
    const o = offer(FABLE, 'high');
    const frontier = (o.questions['capability']!.criteria as Record<string, unknown>)['open_ended'];
    expect(JSON.stringify(frontier)).toMatch(/major refactor or migration/);
    expect(JSON.stringify(frontier)).toMatch(/long unattended run/);
    expect(JSON.stringify(frontier)).not.toMatch(/claude|haiku|sonnet|opus|fable|fast|standard|deep|frontier|effort level/i);
    expect(o.roles!.at(-1)).toEqual({ option: 'open_ended', rank: 3, model: FABLE });
    expect(o.questions['effort_3']!.instructions).toContain('The most ambitious, open-ended technical work');
    // From Fable, open-ended work stays and other work moves down.
    expect(selectPair(o, answers(o, { open_ended: .8, complex: .2 }, 2)).patch.model).toBeUndefined();
    expect(selectPair(o, answers(o, { complex: 1 }, 2)).patch.model).toBe(OPUS);
    const astra = { model: 'gpt-6-astra', description: 'Frontier intelligence for the most demanding work.', supportedReasoningEfforts: ['low', 'high'].map(reasoningEffort => ({ reasoningEffort })) };
    const sol = { model: 'gpt-6.1-sol', description: 'Latest workhorse model for coding and everyday work.', supportedReasoningEfforts: ['low', 'high'].map(reasoningEffort => ({ reasoningEffort })) };
    const codex = offerRoute({ baseline: { model: 'gpt-6.1-sol', effort: 'high' }, candidates: codexCandidates([sol, astra], true), model: true, effort: true, upgrade: .8, downgrade: .6 })!;
    expect((codex.questions['capability']!.criteria as Record<string, unknown>)['open_problem']).toEqual(CAPABILITY.find(c => c.option === 'open_problem')!.situation);
    expect(codex.questions['capability']!.criteria).not.toHaveProperty('open_ended');
  });
  it('never moves a model below Fable up to it, targets Fable 5.2 from Fable, and never the superseded Fable 5.1, which keeps its own root', () => {
    expect(claudeCandidates({ baseline: OPUS, aliases: {} }).map(c => c.id)).toEqual([OPUS, 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(claudeCandidates({ baseline: 'claude-haiku-5-5', aliases: {} }).map(c => c.id)).not.toContain(FABLE);
    expect(claudeCandidates({ baseline: FABLE, aliases: {} }).map(c => c.id).sort()).toEqual([OPUS, 'claude-sonnet-5-5', 'claude-haiku-5-5', FABLE].sort());
    // A Fable 5.1 root is the person's own choice: it serves its role, and only other roles are targets.
    const kept = offer('claude-fable-5-1', 'high');
    expect(kept.roles!.at(-1)).toEqual({ option: 'open_ended', rank: 3, model: 'claude-fable-5-1' });
    expect(claudeCandidates({ baseline: FABLE, aliases: {} }).map(c => c.id)).not.toContain('claude-fable-5-1');
    expect(claudeCandidates({ baseline: 'claude-fable-5-1', aliases: {}, hostBase: '2.1.320' }).map(c => c.id)).not.toContain(FABLE);
  });
  it('serves a role by the baseline, else the preferred model, and asks no capability when the model is not routed', () => {
    const twins: RouteCandidate[] = [
      { id: 'deep-a', rank: 2, description: '', efforts: ['low', 'high'], omitEffort: false }, { id: 'deep-b', rank: 2, description: '', efforts: ['low', 'high'], omitEffort: false },
      { id: 'fast-a', rank: 0, description: '', efforts: ['low', 'high'], omitEffort: false }, { id: 'fast-b', rank: 0, description: '', efforts: ['low', 'high'], omitEffort: false },
    ];
    const o = offerRoute({ baseline: { model: 'deep-b', effort: 'high' }, candidates: twins, prefer: ['fast-b'], model: true, effort: true, upgrade: .8, downgrade: .6 })!;
    expect(o.roles!.map(r => r.model)).toEqual(['fast-b', 'deep-b', 'deep-b']);
    expect(selectPair(o, answers(o, { routine: 1 })).patch.model).toBeUndefined();
    const effortOnly = offer(OPUS, 'high', { model: false });
    expect(Object.keys(effortOnly.questions)).toEqual(['effort_0', 'control', 'action_risk']);
    expect(effortOnly.modelAsked).toBe(false);
  });
  it('falls back to the unchanged pair questions when any candidate has no documented role', () => {
    const o = offerRoute({ baseline: { model: 'a', effort: 'high' }, candidates: [{ id: 'a', rank: 2, description: 'A', efforts: ['high'], omitEffort: false }, { id: 'b', description: 'B', efforts: ['high'], omitEffort: false }], model: true, effort: true, upgrade: .8, downgrade: .6 })!;
    expect(o.roles).toBeUndefined();
    expect(Object.keys(o.questions['model']!.criteria)).toEqual(['__keep__', '__abstain__', 'b']);
  });
  it('words a spawn as a fresh worker and a child as its next inference', () => {
    expect(offer(OPUS, 'high', { scope: 'spawn' }).questions['capability']!.instructions).toContain('complete this task reliably from the task text alone');
    expect(offer(OPUS, 'high', { scope: 'child' }).questions['capability']!.instructions).toContain('perform the NEXT inference after the observed tool outcomes');
  });
  it.each(['root', 'child', 'spawn'] as const)('tells the %s caller that a model named for another tool is not its own lock', scope => {
    expect(offer(OPUS, 'high', { scope }).questions['control']!.instructions).toContain("is not a lock on the current caller's model or effort");
  });
  it('names every capability option as a situation with examples and a boundary', () => {
    for (const c of CAPABILITY) expect(c.situation).toMatchObject({ what: expect.any(String), examples: expect.arrayContaining([expect.any(String)]), not_for: expect.any(String) });
  });
});

describe('current Codex focused coding capability', () => {
  const candidates = codexCandidates([
    { model: 'gpt-6.1-sol', description: 'Latest workhorse model for coding and everyday work.', supportedReasoningEfforts: ['low', 'high'].map(reasoningEffort => ({ reasoningEffort })) },
    { model: 'gpt-6-luna', description: 'Fast and affordable model for easier tasks.', supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort })) },
  ], false);
  const offerCodex = (baseline = 'gpt-6.1-sol') => offerRoute({ baseline: { model: baseline, effort: 'high' }, candidates, model: true, effort: true, upgrade: .8, downgrade: .6 })!;
  it('offers retrieval and ordinary focused development separately, served by one eligible Luna with its own effort', () => {
    const o = offerCodex();
    expect(o.roles).toEqual([{ option: 'mechanical', rank: 0, model: 'gpt-6-luna' }, { option: 'routine', rank: 1, model: 'gpt-6-luna' }, { option: 'complex', rank: 2, model: 'gpt-6.1-sol' }]);
    expect([...o.effortQuestions.keys()]).toEqual(['gpt-6-luna', 'gpt-6.1-sol']);
    for (const capability of ['mechanical', 'routine']) expect(selectPair(o, answers(o, { [capability]: 1 })).patch.model).toBe('gpt-6-luna');
    expect(selectPair(o, answers(o, { complex: 1 })).patch.model).toBeUndefined();
  });
  it.each([[.6, true], [.599, false]])('sums disjoint lower task classes once at the existing floor %s', (mass, selected) => {
    const o = offerCodex();
    const d = selectPair(o, answers(o, { mechanical: .2, routine: mass - .2, complex: 1 - mass }));
    expect(d.patch.model).toBe(selected ? 'gpt-6-luna' : undefined);
  });
  it('keeps unknown, risky and locked work native and retains the .8 return floor', () => {
    const o = offerCodex();
    expect(selectPair(o, answers(o, { routine: .4, unclear: .6 })).patch).toEqual({});
    for (const risk of ['consequential', 'unclear']) expect(selectPair(o, answers(o, { routine: 1 }, 0, 'task_clear', risk)).patch.model).toBeUndefined();
    expect(selectPair(o, answers(o, { routine: 1 }, 0, 'model_lock')).patch.model).toBeUndefined();
    const back = offerCodex('gpt-6-luna');
    expect(selectPair(back, answers(back, { complex: .8, routine: .2 })).patch.model).toBe('gpt-6.1-sol');
    expect(selectPair(back, answers(back, { complex: .799, routine: .201 })).patch.model).toBeUndefined();
  });
  it('does not infer the documented capability for unknown variants or fabricate account availability', () => {
    const luna = { model: 'gpt-6-luna', description: 'Fast and affordable model for easier tasks.', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] };
    expect(codexCandidates([luna], false)[0]?.rank).toBe(1);
    expect(codexCandidates([{ ...luna, model: 'gpt-6.1-luna' }], false)[0]?.rank).toBe(0);
    expect(codexCandidates([], false)).toEqual([]);
    expect(codexCandidates([{ ...luna, hidden: true }], false)).toEqual([]);
  });
  it('bounds tool work by the serving model capability without recording a same-model move', () => {
    const o = offerCodex();
    const raw = answers(o, { routine: 1 });
    expect(toolBound(o, raw, 'gpt-6.1-sol', true)).toEqual({ model: 'gpt-6-luna', reason: 'tool_read_only' });
    expect(toolBound(o, raw, 'gpt-6.1-sol', false)).toEqual({ model: 'gpt-6-luna', reason: 'tool_editing' });
    expect(toolBound(o, raw, 'gpt-6-luna', true)).toBeNull();
    expect(toolBound(o, raw, 'gpt-6-luna', false)).toBeNull();
  });
});

describe('capability selection', () => {
  it.each([[.6, SONNET], [.6 - 1e-6, undefined]])('downgrades on cumulative cheaper mass at the floor: %s', (mass, target) => {
    const o = offer();
    const d = selectPair(o, answers(o, { mechanical: mass - .3, routine: .3, complex: 1 - mass }));
    expect(d.patch.model).toBe(target);
    expect(d.diagnostics).toMatchObject({ policy: 'role', direction: target ? 'downgrade' : 'unknown' });
  });
  it.each([[.8, OPUS], [.79, undefined]])('upgrades on the upper tail at the floor: %s', (mass, target) => {
    const o = offer(SONNET);
    expect(selectPair(o, answers(o, { routine: 1 - mass, complex: mass })).patch.model).toBe(target);
  });
  it('holds the native pair when the capability is unclear, for both dimensions', () => {
    const o = offer();
    expect(selectPair(o, answers(o, { mechanical: .4, unclear: .6 }))).toMatchObject({ patch: {}, reasons: { model: 'capability_unclear', effort: 'capability_unclear' } });
  });
  it('lets only ordinary risk downgrade, and routes effort on the kept model', () => {
    const o = offer();
    const d = selectPair(o, answers(o, { mechanical: 1 }, 0, 'task_clear', 'consequential'));
    expect(d.patch.model).toBeUndefined(); expect(d.reasons.model).toBe('risk_blocks_downgrade');
  });
  it('keeps the model under a model lock or cost hold and reads only that model\'s effort answer', () => {
    const o = offer();
    expect(selectPair(o, answers(o, { mechanical: 1 }, 0, 'model_lock'))).toMatchObject({ patch: { effort: 'low' }, reasons: { model: 'control_lock', effort: 'selected' } });
    expect(keepModelPair(o, answers(o, { mechanical: 1 }, 0)).patch).toEqual({ effort: 'low', effortEdit: { kind: 'set', value: 'low' } });
  });
  it('reads a lock below the lock floor as a mention: its mass joins a clear task and the model is routed', () => {
    const o = offer();
    const withControl = (p: Record<string, number>) => {
      const probabilities = Object.fromEntries(['task_clear', 'model_lock', 'effort_lock', 'explicit_lock', 'needs_context', 'unclear'].map(k => [k, p[k] ?? 0]));
      return { ...answers(o, { routine: 1 }, 0), control: { type: 'choice', choice: Object.entries(p).sort((a, b) => b[1] - a[1])[0]![0], confidence: 1, probabilities } };
    };
    const weak = selectPair(o, withControl({ task_clear: .34, model_lock: .62, needs_context: .04 }));
    expect(weak.patch.model).toBe('claude-sonnet-5-5'); expect(weak.diagnostics.weak_lock).toBe('model_lock');
    const held = selectPair(o, withControl({ task_clear: .03, model_lock: .97 }));
    expect(held.patch.model).toBeUndefined(); expect(held.reasons.model).toBe('control_lock'); expect(held.diagnostics.weak_lock).toBeUndefined();
    expect(selectPair(o, withControl({ task_clear: .25, explicit_lock: .75 })).diagnostics.weak_lock).toBe('explicit_lock');
  });
  it('steps a retry one role above the failed attempt, and no further by itself', () => {
    const fromHaiku = offer(OPUS, 'high', { retryFrom: HAIKU });
    expect(selectPair(fromHaiku, answers(fromHaiku, { mechanical: 1 }))).toMatchObject({ patch: { model: SONNET }, reasons: { model: 'retry_step_up' } });
    const fromSonnet = offer(OPUS, 'high', { retryFrom: SONNET });
    expect(selectPair(fromSonnet, answers(fromSonnet, { mechanical: 1 }))).toMatchObject({ patch: {}, reasons: { model: 'retry_step_up' } });
    const top = offer(OPUS, 'high', { retryFrom: OPUS });
    expect(selectPair(top, answers(top, { mechanical: 1 })).patch.model).toBe(HAIKU);
  });
});

describe('Gate dispatch', () => {
  const adapter = { candidates: (model: string) => claudeCandidates({ baseline: model, aliases: {}, scope: 'spawn' }), allowed: () => true };
  it('keeps the dispatch floors as data, raised but never lowered by the configured floor', () => {
    expect(DISPATCH_FLOORS).toEqual({ upgrade: .8, downgrade: .6 });
    expect(prepareDispatchAllocation(adapter, OPUS, 'high', true, .5)).toMatchObject({ upgrade: .8, downgrade: .6 });
    expect(prepareDispatchAllocation(adapter, OPUS, 'high', true, .9)).toMatchObject({ upgrade: .9, downgrade: .9 });
  });
  it('asks a fresh worker and steps a retry up from the failed attempt\'s model', () => {
    const o = prepareDispatchAllocation(adapter, OPUS, 'high', true, 0, HAIKU)!;
    expect(o.questions['capability']!.instructions).toContain('from the task text alone');
    expect(selectPair(o, answers(o, { mechanical: 1 })).patch.model).toBe(SONNET);
    expect(selectPair(prepareDispatchAllocation(adapter, OPUS, 'high', true)!, answers(o, { mechanical: 1 })).patch.model).toBe(HAIKU);
  });
});
